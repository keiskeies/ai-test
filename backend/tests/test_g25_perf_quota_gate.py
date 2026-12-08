"""G25 配额门 / G10 归档门在性能域**五个建入口**的接线（api 域的姊妹文件）。

`test_g25_quota_gate.py` 钉的是 api 域两个插入点。性能域的形状不一样：配额数的是
`perf_case` 行数（`iam/quota_services.py:133`），而**长出这一行的路有五条**
（create / copy / convert / import-jmx / from-scenario），五条全吃
`performance:case:create`。只钉 create 等于把门做成摆设——用户和脚本很快就会改用
「复制一条」或「从场景转一个」，那两条路一行都不拦。

所以这里把五条路摆在同一张表里逐个撞门：任何一条漏接，那一行就红。
建口的顺序门（归档 → 配额 → 逐条判断）另有专钉：copy 腿用「配额已满 + 副本重名」
同时撞上两道判断，报的必须是配额而不是重名——那才证明门在校验之前。
"""
from __future__ import annotations

# 一条最小可执行 JMX：单线程组（启用调度器）+ 一个 HTTP 取样器。
# 之所以要有真文件：import-jmx 是五条腿里唯一在门之后还要读文件库的，软模式那半程
# 必须真建出一行，否则"门放行了"与"门后面根本走不通"分不开。
JMX_OK = b"""<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.5">
  <hashTree>
    <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Plan" enabled="true"/>
    <hashTree>
      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="TG1" enabled="true">
        <stringProp name="ThreadGroup.num_threads">2</stringProp>
        <stringProp name="ThreadGroup.ramp_time">1</stringProp>
        <stringProp name="ThreadGroup.scheduler">true</stringProp>
        <stringProp name="ThreadGroup.duration">3</stringProp>
        <elementProp name="ThreadGroup.main_controller" elementType="LoopController"
                     guiclass="LoopControlPanel" testclass="LoopController" testname="LC">
          <boolProp name="LoopController.continue_forever">false</boolProp>
          <stringProp name="LoopController.loops">-1</stringProp>
        </elementProp>
      </ThreadGroup>
      <hashTree>
        <HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy"
                          testname="GET /a" enabled="true">
          <stringProp name="HTTPSampler.domain">example.com</stringProp>
          <stringProp name="HTTPSampler.protocol">https</stringProp>
          <stringProp name="HTTPSampler.path">/a</stringProp>
          <stringProp name="HTTPSampler.method">GET</stringProp>
        </HTTPSamplerProxy>
        <hashTree/>
      </hashTree>
    </hashTree>
  </hashTree>
</jmeterTestPlan>
"""

_B = "/api/v1"


async def _mk_user(make_user, name, admin=False):
    return await make_user(name, admin=admin)


async def _org(client, admin, code) -> str:
    r = await client.post(_B + "/system/orgs", headers=admin, json={"name": "性能配额组织", "code": code})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _ws(client, admin, org_id) -> str:
    r = await client.post(_B + "/system/workspaces", headers=admin,
                          json={"org_id": org_id, "name": "性能配额空间"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _project_in_ws(client, admin, owner, ws_id, name) -> str:
    """项目由普通用户自己建（当场成为 PROJECT_ADMIN），再归档进受配额约束的空间。

    与 api 域同款：`ensure_project_access` 对系统管理员直接放行，配额按项目所属空间定位——
    用 admin 建项目会同时测错授权路径与错的配额定位。
    """
    r = await client.post(_B + "/projects", headers=owner, json={"name": name})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = await client.post(_B + "/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws_id, "target_project_id": pid})
    assert r.status_code == 200, r.text
    return pid


async def _quota(client, admin, ws_id, body) -> None:
    r = await client.post(_B + "/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws_id, **body})
    assert r.status_code == 200, r.text


async def _setup(make_user, client, tag: str, code: str) -> tuple[dict, dict, str, str]:
    """一个测试一套 组织+空间+项目（配额用量是按空间数的，共用会互相污染）。"""
    _, admin = await _mk_user(make_user, tag + "root", admin=True)
    _, h = await _mk_user(make_user, tag + "boss")
    ws = await _ws(client, admin, await _org(client, admin, code))
    pid = await _project_in_ws(client, admin, h, ws, "性能配额下的项目")
    return admin, h, ws, pid


async def _mk_perf(client, h, pid, name, **over) -> tuple[int, dict]:
    body = {"project_id": pid, "name": name, "method": "GET", "url": "https://example.com/x",
            "concurrency": 1, "duration_seconds": 1}
    body.update(over)
    r = await client.post(_B + "/performance-cases", headers=h, json=body)
    return r.status_code, r.json()


async def _mk_case_and_scenario(client, h, pid) -> tuple[str, str]:
    """convert / from-scenario 两条腿的源：一条接口用例 + 一个含 HTTP 步骤的场景。"""
    req = {"method": "GET", "url": "/q", "headers": [], "params": [],
           "body": {"type": "none"}, "timeout_ms": 5000, "assertions": []}
    r = await client.post(_B + "/api-definitions", headers=h,
                          json={"project_id": pid, "name": "压测源接口", "method": "GET",
                                "path": "/q", "request": req})
    assert r.status_code == 201, r.text
    r = await client.post(_B + "/api-cases", headers=h,
                          json={"project_id": pid, "definition_id": r.json()["id"], "name": "正常"})
    assert r.status_code in (200, 201), r.text
    cid = r.json()["id"]
    node = {"key": "n1", "kind": "http_direct",
            "config": {"method": "GET", "url": "https://example.com/s", "params": []}}
    r = await client.post(_B + "/scenarios", headers=h,
                          json={"project_id": pid, "name": "压测源场景",
                                "step_graph": {"version": 1, "nodes": [node]}})
    assert r.status_code in (200, 201), r.text
    return cid, r.json()["id"]


async def _jmx_file_id(client, h, pid) -> str:
    r = await client.post(_B + "/files/upload", data={"project_id": pid, "name": "load.jmx"},
                          files={"file": ("load.jmx", JMX_OK, "application/xml")}, headers=h)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


async def _jmx_preview(client, h, pid, file_id) -> dict:
    r = await client.post(_B + "/performance-cases/import-jmx/preview", headers=h,
                          json={"project_id": pid, "file_id": file_id})
    assert r.status_code == 200, r.text
    return r.json()


def _five_legs(client, h, pid, cid, sid, jmx_id, preview, src_id, prefix):
    """五个建入口 → 一个返回 Response 的闭包。表驱动 = 漏接一条就红一行。

    名字按腿拼（`{prefix}-{leg}`）：五条腿若共用一个名字，未过门的那条会先撞自己的
    重名校验，于是「409」到底是门给的还是重名给的分不开——每条腿用自己的名字，
    返回的 status/code 才只可能由门决定。
    """
    def name(leg: str) -> str:
        return f"{prefix}-{leg}"[:200]

    return {
        "create": lambda: client.post(_B + "/performance-cases", headers=h, json={
            "project_id": pid, "name": name("create"), "method": "GET",
            "url": "https://example.com/x", "concurrency": 1, "duration_seconds": 1}),
        "copy": lambda: client.post(f"{_B}/performance-cases/{src_id}/copy", headers=h,
                                    json={"project_id": pid, "name": name("copy")}),
        "convert": lambda: client.post(_B + "/performance-cases/convert", headers=h,
                                       json={"project_id": pid, "source_type": "api_case",
                                             "source_id": cid, "name": name("convert")}),
        "from-scenario": lambda: client.post(_B + "/performance-cases/from-scenario", headers=h,
                                             json={"project_id": pid, "scenario_id": sid,
                                                   "name": name("from-scenario")}),
        "import-jmx": lambda: client.post(_B + "/performance-cases/import-jmx", headers=h,
                                          json={"project_id": pid, "name": name("import-jmx"),
                                                "jmx_file_id": jmx_id, "preview": preview}),
    }


async def test_all_five_perf_create_legs_blocked_when_over_quota(client, make_user) -> None:
    """主句：五条建口一条都不能绕——限额 0 + 硬拦截，每条都撞 409 quota_exceeded。

    限额取 0 而不是 1：这样"这一条建不出来"与源准备步骤无关（copy 腿的源由正路预先
    建好），四条纯新增腿在 usage=0 时 0+1>0 就已成立。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25p1", "g25po1")
    cid, sid = await _mk_case_and_scenario(client, h, pid)
    jmx_id = await _jmx_file_id(client, h, pid)
    preview = await _jmx_preview(client, h, pid, jmx_id)

    # 软模式先证明五条腿本身都走得通（否则「409」可能只是端点坏了的假绿）。
    # copy 腿的源也由这一步真落库建出来，不许 mock。
    await _quota(client, admin, ws, {"limits": {"performance": 0}})
    code, seed = await _mk_perf(client, h, pid, "种子用例")
    assert code == 201, f"软模式建种子失败：{code} {seed}"
    for leg, fire in _five_legs(client, h, pid, cid, sid, jmx_id, preview,
                                seed["id"], "软模式").items():
        r = await fire()
        assert r.status_code == 201, f"软模式 {leg} 腿不该被拦，却回了 {r.status_code}：{r.text}"

    await _quota(client, admin, ws, {"hard_enforce": True})
    for leg, fire in _five_legs(client, h, pid, cid, sid, jmx_id, preview,
                                seed["id"], "硬拦").items():
        r = await fire()
        assert r.status_code == 409, f"{leg} 腿超限必须 409，实际 {r.status_code}：{r.text}"
        body = r.json()
        assert body["code"] == "quota_exceeded", f"{leg} 腿报错口径不对：{body}"
        assert "性能用例数" in body["message"], f"{leg} 腿文案没说是哪格配额超限：{body['message']}"

    # 关掉硬拦截 → 五条腿立刻恢复（开关逐空间、即时生效）
    await _quota(client, admin, ws, {"hard_enforce": False})
    code, body = await _mk_perf(client, h, pid, "关掉硬拦截后")
    assert code == 201, f"关掉硬拦截后仍被拦：{code} {body}"


async def test_copy_leg_gate_runs_before_its_own_name_check(client, make_user) -> None:
    """顺序专钉：配额门抢在「副本名已存在」之前——两道都该撞时先答「能不能长」。

    copy 腿自己有一道重名 409。把限额压满 + 故意用一个已存在的名字，若门在校验之后，
    用户会先被告知"改个名"，改完再撞 409——白跑一趟还会以为 409 是改名改出来的。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25p2", "g25po2")
    await _quota(client, admin, ws, {"limits": {"performance": 1}, "hard_enforce": True})
    code, body = await _mk_perf(client, h, pid, "占住限额")
    assert code == 201, body

    r = await client.post(f"{_B}/performance-cases/{body['id']}/copy", headers=h,
                          json={"project_id": pid, "name": "占住限额"})  # 与源同名
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", \
        f"门必须在校验前：{r.status_code} {r.json()}"
    assert "重名" not in r.json()["message"] and "已存在" not in r.json()["message"]


async def test_perf_quota_limit_counts_exactly_one_per_case(client, make_user) -> None:
    """`adding` 必须是 1：限额 1 时第一条建得出来（1 条 ≤ 1），第二条建不出来。

    钉两头：写死 0 就永远不拦，写死 2 会让第一条就撞墙——两个方向的错都要能红。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25p3", "g25po3")
    await _quota(client, admin, ws, {"limits": {"performance": 1}, "hard_enforce": True})
    code, body = await _mk_perf(client, h, pid, "第一条")
    assert code == 201, f"限额 1 时第一条不该被拦：{code} {body}"
    code, body = await _mk_perf(client, h, pid, "第二条")
    assert code == 409 and "上限 1" in body["message"], f"{code} {body}"


async def test_perf_module_switch_blocks_all_legs(client, make_user) -> None:
    """模块开关与计数配额是两道不同的东西：停用「性能测试」也要拦得住，且五条腿一致。"""
    admin, h, ws, pid = await _setup(make_user, client, "g25p4", "g25po4")
    cid, sid = await _mk_case_and_scenario(client, h, pid)
    jmx_id = await _jmx_file_id(client, h, pid)
    preview = await _jmx_preview(client, h, pid, jmx_id)

    await _quota(client, admin, ws, {"enabled_modules": {"performance": False}})
    code, body = await _mk_perf(client, h, pid, "停用后建")
    assert code == 201, f"软模式停用模块不该阻断：{code} {body}"

    await _quota(client, admin, ws, {"hard_enforce": True})
    for leg, fire in _five_legs(client, h, pid, cid, sid, jmx_id, preview,
                                body["id"], "停用").items():
        r = await fire()
        assert r.status_code == 409 and r.json()["code"] == "module_disabled", \
            f"{leg} 腿应撞模块停用门：{r.status_code} {r.json()}"
        assert "性能测试" in r.json()["message"], f"{leg} 腿文案没点模块名：{r.json()['message']}"


async def test_perf_archive_gate_beats_quota_gate(client, make_user) -> None:
    """归档门在性能域同样成对生效，且两道门同时热时归档优先、解除后配额接管。

    限额 0 + 硬拦截让配额从头超限（`_count_in_workspace` 只按 workspace_id 数 perf_case，
    不看 archived/deleted_at——归档不会让用量回落），所以"同时撞上"是能构造的真状态。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25p5", "g25po5")
    await _quota(client, admin, ws, {"limits": {"performance": 0}, "hard_enforce": True})

    r = await client.patch(f"{_B}/projects/{pid}", headers=h, json={"archived": True})
    assert r.status_code == 200 and r.json()["archived"] is True, r.text

    # quota/check 在硬模式本来就抛 409——那一声 409 就是"配额门也热"的当场证据
    r = await client.post(_B + "/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "performance"})
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", r.text

    code, body = await _mk_perf(client, h, pid, "归档里建压测")
    assert code == 403 and body["code"] == "project_archived", \
        f"归档门必须抢在配额门前：{code} {body}"

    # 读路径照旧（归档 = 只读浏览可以）
    r = await client.get(_B + "/performance-cases", params={"project_id": pid}, headers=h)
    assert r.status_code == 200

    r = await client.patch(f"{_B}/projects/{pid}", headers=h, json={"archived": False})
    assert r.status_code == 200
    code, body = await _mk_perf(client, h, pid, "解除归档后建")
    assert code == 409 and body["code"] == "quota_exceeded", \
        f"解除归档后配额门要接管（否则说明配额腿从没接上）：{code} {body}"
