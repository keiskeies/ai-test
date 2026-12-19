"""MeterSphere 对齐批：环境导入 / 性能用例复制与恢复 / 性能报告删除 / 系统参数。

钉的契约（一条判断一条用例）：

1. **环境导入**（POST /environment-import，对齐 MS 项目环境页「导入」）：
   - reject（默认）：与库内任一同名 → 409 且**零写入**（整批预校验、一次提交）；
   - skip：同名跳过、其余照常建，回执给 created/skipped；
   - 文件内重名 409；config 非法 422 且零写入。
2. **性能用例复制**（POST /performance-cases/{id}/copy）：深拷贝请求头/体/断言/负载/环境/标签/
   版本/公开性；同项目正常用例重名 409；不复制历史报告。
3. **回收站恢复**（POST .../restore）：只有 recycled 的能恢复；恢复后历史报告仍可读。
4. **性能报告删除**（POST /performance-reports/{run_id}/delete）：真删 perf_run + perf_run_sample，
   用例本体不动；跨项目 404。
5. **系统参数**（GET/PUT /system-parameters，对齐 MS「系统参数设置 / 基本配置」）：
   - 四个键恰好齐全；空串 = 清除；
   - 非 http(s) / site_url 带路径 → 422 且**零写入**（不落半截值）；
   - 非系统管理员：读 403、写 403，details.perm 指名；
   - 表形状 = 迁移 0068（system_parameter 的列都在）。
"""

from __future__ import annotations

import asyncio
import time

import httpx
import pytest
from sqlalchemy import select, text

from app.modules.performance.models import PerfRun, PerfRunSample
from app.modules.performance.services import set_transport  # noqa: F401  顶层触发注册

_BASE = "/api/v1"


@pytest.fixture(autouse=True)
def _mock_http():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"ok": True}, headers={"content-type": "application/json"})

    set_transport(httpx.MockTransport(handler))
    yield
    set_transport(None)


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **over) -> dict:
    body = {"project_id": pid, "name": name, "method": "GET", "url": "http://perf.test/ping"}
    body.update(over)
    r = await client.post(_BASE + "/performance-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _env_names(client, h, pid: str) -> list[str]:
    r = await client.get(_BASE + "/envs", params={"project_id": pid, "size": 200}, headers=h)
    assert r.status_code == 200, r.text
    return [e["name"] for e in r.json()["items"]]


async def _wait_perf_terminal(session, run_id, timeout=20.0):
    """异步化后轮询到终态（与 test_d293 同法）。inline 兜底任务用独立连接提交终态，
    测试会话的 RR 快照看不见——每轮先 rollback 再 get+refresh。终态=passed/failed/error。"""
    t0 = time.perf_counter()
    rec = None
    while True:
        await session.rollback()
        rec = await session.get(PerfRun, run_id)
        if rec is not None:
            await session.refresh(rec)
            if rec.status in ("passed", "failed", "error"):
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("perf run 未在 " + str(timeout) + "s 内进入终态："
                                 + (rec.status if rec is not None else "缺行"))
        await asyncio.sleep(0.05)


def _import_body(pid: str, envs: list[dict], on_duplicate: str = "reject") -> dict:
    return {"project_id": pid, "environments": envs, "on_duplicate": on_duplicate}


# ══════════ 环境导入 ══════════
async def test_env_import_creates_and_binds_to_current_project(client, make_user) -> None:
    _, h = await make_user("msenvimp1", admin=True)
    pid = await _project(client, h, "MS环境导入A")
    payload = _import_body(pid, [
        {"name": "测试环境", "position": 0, "config": {"variables": [{"name": "host", "value": "a.test"}]}},
        {"name": "预发", "position": 1, "config": None},
    ])
    r = await client.post(_BASE + "/environment-import", json=payload, headers=h)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["created"] == 2 and out["skipped"] == 0
    assert [e["name"] for e in out["items"]] == ["测试环境", "预发"]
    # 新建的环境归属当前项目（导出文件里没有 project_id，导入时重新绑定）
    assert all(e["project_id"] == pid for e in out["items"])
    assert sorted(await _env_names(client, h, pid)) == sorted(["测试环境", "预发"])
    got = (await client.get(_BASE + "/envs", params={"project_id": pid, "size": 200}, headers=h)).json()["items"]
    hit = [e for e in got if e["name"] == "测试环境"][0]
    assert hit["config"]["variables"][0]["value"] == "a.test"


async def test_env_import_reject_is_all_or_nothing(client, make_user) -> None:
    _, h = await make_user("msenvimp2", admin=True)
    pid = await _project(client, h, "MS环境导入B")
    assert (await client.post(_BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "已存在", "config": {}})).status_code == 201

    r = await client.post(_BASE + "/environment-import", headers=h, json=_import_body(pid, [
        {"name": "新的", "position": 0},
        {"name": "已存在", "position": 1},
    ]))
    assert r.status_code == 409, r.text
    assert r.json()["details"]["names"] == ["已存在"]
    # 「新的」也不能落库：整批预校验、一次提交
    assert await _env_names(client, h, pid) == ["已存在"]


async def test_env_import_skip_duplicates(client, make_user) -> None:
    _, h = await make_user("msenvimp3", admin=True)
    pid = await _project(client, h, "MS环境导入C")
    assert (await client.post(_BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "已存在", "config": {}})).status_code == 201

    r = await client.post(_BASE + "/environment-import", headers=h, json=_import_body(pid, [
        {"name": "已存在", "position": 0},
        {"name": "新的", "position": 5},
    ], on_duplicate="skip"))
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["created"] == 1 and out["skipped"] == 1
    assert [e["name"] for e in out["items"]] == ["新的"]
    assert out["items"][0]["position"] == 5
    assert sorted(await _env_names(client, h, pid)) == sorted(["已存在", "新的"])


async def test_env_import_validates_before_writing(client, make_user) -> None:
    _, h = await make_user("msenvimp4", admin=True)
    pid = await _project(client, h, "MS环境导入D")

    # 文件内重名
    r = await client.post(_BASE + "/environment-import", headers=h, json=_import_body(pid, [
        {"name": "重复"}, {"name": "重复"}]))
    assert r.status_code == 409, r.text
    # 空白名
    r = await client.post(_BASE + "/environment-import", headers=h, json=_import_body(pid, [
        {"name": "   "}]))
    assert r.status_code == 422, r.text
    # config 非法（domains 必须是 [[模块, 域名], ...]）：第一条合法也不落库
    r = await client.post(_BASE + "/environment-import", headers=h, json=_import_body(pid, [
        {"name": "合法的", "position": 0},
        {"name": "坏的", "position": 1, "config": {"domains": "not-a-list"}},
    ]))
    assert r.status_code == 422, r.text
    # 非法 on_duplicate
    r = await client.post(_BASE + "/environment-import", headers=h,
                          json=_import_body(pid, [{"name": "x"}], on_duplicate="overwrite"))
    assert r.status_code == 422, r.text
    assert await _env_names(client, h, pid) == []


# ══════════ 性能用例：复制 / 恢复 / 报告删除 ══════════
async def test_perf_case_copy_deep_copies_everything_but_runs(client, make_user, session) -> None:
    _, h = await make_user("msperfcopy", admin=True)
    pid = await _project(client, h, "MS性能复制")
    # 环境必须是真行：执行链现在会按 env_id 解析环境（env_resolve），
    # 拿一个虚构 id 跑用例会 404，测的就不再是"复制"这件事。
    env = (await client.post(_BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "复制环境", "config": {}})).json()
    # 版本要**非默认**才测得出「继承」这件事：`version_create` 的 latest 默认 False，
    # 所以 v9.9.9 不是 open+latest 那一行。源挂它，副本若走「落默认版本」就会拿到另一个 id
    # —— 这条断言正是 `perf_case_copy` 那个 `or` 的对面：源有版本时「版本完整复制」照旧。
    ver = (await client.post(_BASE + "/project-versions", headers=h,
                             json={"project_id": pid, "name": "v9.9.9"})).json()
    src = await _case(
        client, h, pid, "压测首页", method="POST", url="http://perf.test/api",
        headers=[["Authorization", "Bearer t"]], body={"type": "json", "content": '{"a":1}'},
        assertions=[{"type": "status_code", "expected": 200}],
        concurrency=7, duration_seconds=2, ramp_up_seconds=1, think_time_seconds=0.2,
        timeout_ms=4000, env_id=env["id"], tags=["冒烟"], description="原描述",
        project_public=False, version_id=ver["id"],
    )
    assert src["version_id"] == ver["id"], src  # 基准自身得成立，否则下面那条是空断言
    # 原用例跑一次，确认副本不带入历史报告（异步化：受理→轮询到终态→读真表）
    run = (await client.post(_BASE + f"/performance-cases/{src['id']}/run",
                             json={"project_id": pid, "case_id": src["id"]}, headers=h)).json()
    assert run["status"] == "queued"
    src_run = await _wait_perf_terminal(session, run["run_id"])
    assert src_run.total_requests > 0

    r = await client.post(_BASE + f"/performance-cases/{src['id']}/copy",
                          json={"project_id": pid, "case_id": src["id"], "name": "压测首页 - 副本"}, headers=h)
    assert r.status_code == 201, r.text
    cp = r.json()
    assert cp["id"] != src["id"] and cp["name"] == "压测首页 - 副本" and cp["status"] == "normal"
    for k in ("method", "url", "headers", "body", "assertions", "concurrency", "duration_seconds",
              "ramp_up_seconds", "think_time_seconds", "timeout_ms", "env_id", "tags",
              "description", "project_public", "version_id"):
        assert cp[k] == src[k], k
    assert cp["last_run_id"] is None and cp["last_run_status"] is None
    # 深拷贝：改副本的请求头不影响原用例
    assert (await client.patch(_BASE + f"/performance-cases/{cp['id']}", headers=h, json={
        "project_id": pid, "case_id": cp["id"], "headers": [["X", "1"]],
    })).status_code == 200
    again = (await client.get(_BASE + f"/performance-cases/{src['id']}",
                              params={"project_id": pid}, headers=h)).json()
    assert again["headers"] == [["Authorization", "Bearer t"]]


async def test_perf_case_copy_of_unbound_source_lands_on_default(client, make_user) -> None:
    """源用例没版本时，副本落项目默认版本 —— 与「新建」同一个落法。

    复制是全模块唯一绕过 `resolve_version_id` 的创建路径（本文件外那四条创建路径都走它）。
    绕过之后的形状是：项目明明有默认版本，副本却带 NULL 落库 → 顶栏按默认版本筛时
    它不出现，用户看到的是「复制出来的用例凭空不见了」。这条断言的就是「复制 = 新资产」，
    而「版本完整复制」（端点说明里那句话）只在源**有**版本时成立。

    断言写法：拿一条**同期新建**的普通用例的版本当基准比，不去问版本管理那几个端点 ——
    要守的口径是「两条路落同一个版本」，读别人的出口会把别人的口径混进来。
    """
    _, h = await make_user("msperfcopy3", admin=True)
    pid = await _project(client, h, "MS性能复制3")
    src = await _case(client, h, pid, "老压测")
    # 把源解绑（版本三态：version_set=true + version_id 缺省 = 清空），造出「源是 NULL」
    r = await client.patch(_BASE + f"/performance-cases/{src['id']}", headers=h,
                           json={"project_id": pid, "case_id": src["id"], "version_set": True})
    assert r.status_code == 200, r.text
    assert r.json()["version_id"] is None, r.json()

    cp = (await client.post(_BASE + f"/performance-cases/{src['id']}/copy",
                            json={"project_id": pid, "case_id": src["id"], "name": "副本"},
                            headers=h)).json()
    fresh = await _case(client, h, pid, "同期新建的压测")
    # 基准自身得有版本，否则「两个都是 NULL」也能把下面这条骗绿
    assert fresh["version_id"] is not None, "项目没有默认版本，这条断言不成立"
    assert cp["version_id"] == fresh["version_id"], (cp["version_id"], fresh["version_id"])
    # 源保持解绑：修的是副本的落点，不许顺手把源也挂回去
    again = (await client.get(_BASE + f"/performance-cases/{src['id']}",
                              params={"project_id": pid}, headers=h)).json()
    assert again["version_id"] is None, again


async def test_perf_case_copy_name_conflicts_only_against_live_cases(client, make_user) -> None:
    _, h = await make_user("msperfcopy2", admin=True)
    pid = await _project(client, h, "MS性能复制2")
    src = await _case(client, h, pid, "压测A")
    r = await client.post(_BASE + f"/performance-cases/{src['id']}/copy",
                          json={"project_id": pid, "case_id": src["id"], "name": "压测A"}, headers=h)
    assert r.status_code == 409, r.text
    # 与已回收用例重名不算冲突
    dead = await _case(client, h, pid, "旧名")
    assert (await client.post(_BASE + f"/performance-cases/{dead['id']}/delete",
                              json={"project_id": pid, "case_id": dead["id"]}, headers=h)).status_code == 200
    r = await client.post(_BASE + f"/performance-cases/{src['id']}/copy",
                          json={"project_id": pid, "case_id": src["id"], "name": "旧名"}, headers=h)
    assert r.status_code == 201, r.text
    # 跨项目拿不到：404
    pid2 = await _project(client, h, "MS性能复制2-另一个项目")
    r = await client.post(_BASE + f"/performance-cases/{src['id']}/copy",
                          json={"project_id": pid2, "case_id": src["id"]}, headers=h)
    assert r.status_code == 404, r.text


async def test_perf_case_restore_from_recycle_bin(client, make_user, session) -> None:
    _, h = await make_user("msperfrestore", admin=True)
    pid = await _project(client, h, "MS性能恢复")
    c = await _case(client, h, pid, "待回收")
    run = (await client.post(_BASE + f"/performance-cases/{c['id']}/run",
                             json={"project_id": pid, "case_id": c["id"]}, headers=h)).json()
    assert run["status"] == "queued"
    await _wait_perf_terminal(session, run["run_id"])
    assert (await client.post(_BASE + f"/performance-cases/{c['id']}/delete",
                              json={"project_id": pid, "case_id": c["id"]}, headers=h)).status_code == 200

    r = await client.post(_BASE + f"/performance-cases/{c['id']}/restore",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "normal"
    live = (await client.get(_BASE + "/performance-cases", params={"project_id": pid}, headers=h)).json()["items"]
    assert [x["id"] for x in live] == [c["id"]]
    # 本体与历史报告都还在
    rep = await client.get(_BASE + f"/performance-reports/{run['run_id']}",
                           params={"project_id": pid}, headers=h)
    assert rep.status_code == 200 and rep.json()["case_id"] == c["id"]
    assert live[0]["last_run_id"] == run["run_id"]

    # 正常用例不能再「恢复」一次
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/restore",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 409, r.text


async def test_perf_report_delete_removes_run_and_samples_keeps_case(client, make_user, session) -> None:
    _, h = await make_user("msperfrdel", admin=True)
    pid = await _project(client, h, "MS报告删除")
    c = await _case(client, h, pid, "有报告的用例")
    run = (await client.post(_BASE + f"/performance-cases/{c['id']}/run",
                             json={"project_id": pid, "case_id": c["id"]}, headers=h)).json()
    run_id = run["run_id"]
    await _wait_perf_terminal(session, run_id)  # 等终态：样本要 worker 写完才在
    assert (await session.execute(select(PerfRun).where(PerfRun.id == run_id))).scalar_one()
    assert (await session.execute(select(PerfRunSample).where(PerfRunSample.run_id == run_id))).scalars().all()

    r = await client.post(_BASE + f"/performance-reports/{run_id}/delete",
                          json={"project_id": pid, "run_id": run_id}, headers=h)
    assert r.status_code == 200 and r.json()["ok"] is True

    assert (await session.execute(select(PerfRun).where(PerfRun.id == run_id))).scalar_one_or_none() is None
    assert (await session.execute(select(PerfRunSample).where(PerfRunSample.run_id == run_id))).scalars().all() == []
    # 报告读不到了，用例还在且「最近结果」清空
    assert (await client.get(_BASE + f"/performance-reports/{run_id}",
                             params={"project_id": pid}, headers=h)).status_code == 404
    row = (await client.get(_BASE + "/performance-cases", params={"project_id": pid}, headers=h)).json()["items"][0]
    assert row["id"] == c["id"] and row["status"] == "normal"
    assert row["last_run_id"] is None

    # 再删一次 404；跨项目 404
    assert (await client.post(_BASE + f"/performance-reports/{run_id}/delete",
                              json={"project_id": pid, "run_id": run_id}, headers=h)).status_code == 404
    pid2 = await _project(client, h, "MS报告删除-另一个项目")
    c2 = await _case(client, h, pid2, "另一个项目的用例")
    r2 = (await client.post(_BASE + f"/performance-cases/{c2['id']}/run",
                            json={"project_id": pid2, "case_id": c2["id"]}, headers=h)).json()
    assert r2["status"] == "queued"
    assert (await client.post(_BASE + f"/performance-reports/{r2['run_id']}/delete",
                              json={"project_id": pid, "run_id": r2["run_id"]}, headers=h)).status_code == 404


# ══════════ 系统参数 ══════════
# D692（缺口 A3）：site_name 是文本键（系统显示名），不参与 URL 校验。
_KEYS = ("site_name", "site_url", "prometheus_url", "selenium_grid_url", "help_url")
_GOOD = {"site_name": "我的测试平台", "site_url": "https://tp.example.com", "prometheus_url": "http://p:9090/prometheus",
         "selenium_grid_url": "http://grid:4444", "help_url": "https://docs.example.com/tp"}


async def test_system_parameters_round_trip(client, make_user) -> None:
    _, h = await make_user("mssysparam", admin=True)
    r = await client.get(_BASE + "/system-parameters", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["values"] == {k: "" for k in _KEYS}
    assert r.json()["updated_at"] is None

    r = await client.put(_BASE + "/system-parameters", json={"values": _GOOD}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["values"] == _GOOD
    assert r.json()["updated_at"]

    again = (await client.get(_BASE + "/system-parameters", headers=h)).json()
    assert again["values"] == _GOOD

    # 空串 = 清除；只清一个，其余保留
    r = await client.put(_BASE + "/system-parameters",
                         json={"values": {**_GOOD, "help_url": ""}}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["values"]["help_url"] == ""
    assert r.json()["values"]["site_url"] == _GOOD["site_url"]
    # 首尾空白会被裁掉
    r = await client.put(_BASE + "/system-parameters",
                         json={"values": {**_GOOD, "site_url": "  https://x.example.com  "}}, headers=h)
    assert r.json()["values"]["site_url"] == "https://x.example.com"


@pytest.mark.parametrize("tag,bad,field", [
    ("path", {"site_url": "https://tp.example.com/testpilot"}, "site_url"),
    ("query", {"site_url": "https://tp.example.com/?a=1"}, "site_url"),
    ("frag", {"site_url": "https://tp.example.com/#/x"}, "site_url"),
    ("noscheme", {"site_url": "tp.example.com"}, "site_url"),
    ("ftp", {"prometheus_url": "ftp://p:9090"}, "prometheus_url"),
    ("nohost", {"selenium_grid_url": "localhost:4444"}, "selenium_grid_url"),
    ("js", {"help_url": "javascript:alert(1)"}, "help_url"),
])
async def test_system_parameters_reject_bad_url_without_partial_write(client, make_user, tag, bad, field) -> None:
    _, h = await make_user("mssysbad" + tag, admin=True)
    assert (await client.put(_BASE + "/system-parameters", json={"values": _GOOD}, headers=h)).status_code == 200
    r = await client.put(_BASE + "/system-parameters", json={"values": {**_GOOD, **bad}}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["details"]["key"] == field
    # 整批拒绝：连同一批里合法的改动也不落
    assert (await client.get(_BASE + "/system-parameters", headers=h)).json()["values"] == _GOOD


async def test_system_parameters_require_exact_keys(client, make_user) -> None:
    _, h = await make_user("mssyskeys", admin=True)
    partial = {"values": {"site_url": "https://tp.example.com"}}
    assert (await client.put(_BASE + "/system-parameters", json=partial, headers=h)).status_code == 422
    extra = {"values": {**_GOOD, "smtp_password": "hunter2"}}
    assert (await client.put(_BASE + "/system-parameters", json=extra, headers=h)).status_code == 422


async def test_system_parameters_admin_only(client, make_user) -> None:
    _, ha = await make_user("mssysadmin", admin=True)
    assert (await client.put(_BASE + "/system-parameters", json={"values": _GOOD}, headers=ha)).status_code == 200
    _, hm = await make_user("mssysmember")
    r = await client.get(_BASE + "/system-parameters", headers=hm)
    assert r.status_code == 403 and r.json()["details"]["perm"] == "system:info:read"
    r = await client.put(_BASE + "/system-parameters",
                         json={"values": {**_GOOD, "site_url": "https://evil.example.com"}}, headers=hm)
    assert r.status_code == 403 and r.json()["details"]["perm"] == "system:info:update"
    assert (await client.get(_BASE + "/system-parameters", headers=ha)).json()["values"]["site_url"] == _GOOD["site_url"]


async def test_system_parameter_table_matches_migration(session) -> None:
    cols = {r[0] for r in (await session.execute(text(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'system_parameter'"))).all()}
    assert {"key", "value", "updated_by", "created_at", "updated_at"} <= cols, cols
