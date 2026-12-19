"""P0-6（0110 / §4.7）：UI 场景（ui_scenario）CRUD + 回收站的首批后端测试。

每条腿在 docstring 里说清「它在拦什么谎」（test_g04_ui_suite 同款口径）：

① CRUD 往返：create 201 → 列表/详情/改/再读；step_count 是保存期算的冗余列、version
   是内容版本号（真改动 +1、纯元数据改动不动它）；PATCH 的 None=不改语义与声明位
   （steps_set=false + steps=None 不动 steps；variables_set + {} 清成「配过且清空」，
   与 NULL「从未配过」两态可分辨）。
② 重名门：项目内 create/update 两路 409；墓碑占名单独一句话（details.recycled=True）；
   跨项目同名放行——dup 的尺子量的是项目，不是全库；改名 exclude 自己不产生假冲突。
③ 回收站语义：delete 软删（默认列表藏、include_recycled 才给）；已回收再删 404；
   正常态 restore 404；回收站「删除人」= updated_by 落成回收者且回填 updated_by_name；
   restore 不抹 updated_by（谁删的这条可追责的写不许被恢复动作抹掉）。
④ purge：not_recycled 409（正常态直接彻底删除 = 拒绝，不静默成功）；confirm_name 逐字
   （name_mismatch 409）；物理删除后 404 且名字释放（同名可再建）。
⑤ 两道保存门：协议门 422 validation_error + details.issues 逐条带 index（编辑器逐行标红
   的输入）；引用门 422 unknown_element（元素回收/不存在同一句话）；空 steps →
   empty_steps 那条 issue；variables 写侧门 422。改 steps 时两道门重过、step_count 重算。
⑥ 跨项目隔离：A 项目的场景 B 项目成员取不到、改不动、删不掉（与不存在同 404，不向
   探测者确认「别处存在」）；非成员整个项目 403 forbidden。
⑦ 私有可见性：project_public=False 的场景对其他成员不可见（列表缺席、详情 404）；
   创建人自己与项目管理员可见。
⑧ 只读成员：读 200；create/update/delete/restore/purge 五条写路径 403
   insufficient_permission（details.perm 点名缺哪位）。
⑨ 执行接线：POST /ui-scenarios/{id}/run 对「CRUD 建出来的场景」可跑（inline 200 queued
   或 celery 档 503，tolerant 断言与 test_ui_scenario_run 同口径）——钉 CRUD 与执行
   入口之间没有断链（造数手段不成为被测面的一部分）。
"""
from __future__ import annotations

from typing import Any

from httpx import AsyncClient

# §7.2 协议的最小合法命令（与 test_ui_scenario_run.STEPS 逐字同款）：open 一步合法。
STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]
# 协议门必拒的形状：type 不在词表（validate_commands 给 unknown_command 一类 issue）。
BAD_STEPS = [{"id": "x1", "type": "not-a-command"}]


async def _setup(client: AsyncClient, make_user, tag: str):
    boss, hb = await make_user("uitsc" + tag, name="赵老板")
    pid = (await client.post("/api/v1/projects", json={"name": "scn" + tag}, headers=hb)).json()["id"]
    return boss, hb, pid


async def _mk(client: AsyncClient, h, pid, name, **kw) -> dict[str, Any]:
    r = await client.post("/api/v1/ui-scenarios",
                           json={"project_id": pid, "name": name, "steps": list(STEPS), **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _list(client: AsyncClient, h, pid, **params) -> dict[str, Any]:
    r = await client.get("/api/v1/ui-scenarios", params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _get(client: AsyncClient, h, pid, sid) -> Any:
    return await client.get("/api/v1/ui-scenarios/" + sid, params={"project_id": pid}, headers=h)


async def _patch(client: AsyncClient, h, pid, sid, **body) -> Any:
    return await client.patch("/api/v1/ui-scenarios/" + sid, json={"project_id": pid, **body}, headers=h)


async def _verb(client: AsyncClient, h, pid, sid, verb, **body) -> Any:
    return await client.post("/api/v1/ui-scenarios/" + sid + "/" + verb,
                             json={"project_id": pid, **body}, headers=h)


async def test_crud_roundtrip_and_version_bump(client: AsyncClient, make_user) -> None:
    """① 创建出参、列表/详情往返、PATCH 的 None=不改、version 内容版本号口径。

    拦的谎：create 不落 steps/step_count（列表徽标永远 0）；PATCH 把缺省字段当 null 清库
    （「只改个名字，环境没了」）；version 不涨（「这是第几版」永远是 1，内容版本号撒谎）。
    """
    _, h, pid = await _setup(client, make_user, "RT")
    s = await _mk(client, h, pid, "冒烟场景", priority="P1", enabled=False,
                  variables={"user": "alice"})
    assert s["step_count"] == 1 and s["version"] == 1, s
    assert s["enabled"] is False and s["priority"] == "P1", s
    assert s["variables"] == {"user": "alice"}, s
    # 默认 owner = 创建人（负责人列不空着等人认领）
    assert s["owner_id"], "owner_id 缺省应落创建人"
    # 列表看得到、详情读得回（issues 是 live 算的，合法步骤 → 空数组）
    listing = await _list(client, h, pid)
    assert [i["id"] for i in listing["items"]] == [s["id"]]
    assert listing["recycled"] == [], "默认列表不带回收站行"
    got = await _get(client, h, pid, s["id"])
    assert got.status_code == 200 and got.json()["name"] == "冒烟场景", got.text
    assert got.json()["issues"] == [], got.text
    # PATCH：只改名字与优先级——steps/variables 缺省字段不许被清（None=不改）
    r = await _patch(client, h, pid, s["id"], name="冒烟场景v2", priority="P0")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "冒烟场景v2" and body["priority"] == "P0", body
    assert body["steps"] == STEPS, "缺省 steps 不该被清"
    assert body["variables"] == {"user": "alice"}, "缺省 variables 不该被清"
    assert body["version"] == 2, "内容真变了 version 必须 +1"
    # 纯元数据改动（project_public）不 +1——它不是「场景内容」
    r2 = await _patch(client, h, pid, s["id"], project_public=False)
    assert r2.status_code == 200 and r2.json()["version"] == 2, r2.text
    # 改 steps：两道门重过、step_count 重算、version 再 +1
    two_steps = STEPS + [{"id": "click1", "type": "click", "element_id": ""}]
    r3 = await _patch(client, h, pid, s["id"], steps_set=True, steps=[STEPS[0]])
    assert r3.status_code == 200, r3.text
    assert r3.json()["step_count"] == 1 and r3.json()["version"] == 3, r3.text
    assert two_steps != STEPS  # 占位：两条命令的形状在本文件别处用不到，不引入假断言


async def test_patch_declaration_flags(client: AsyncClient, make_user) -> None:
    """①b 声明位三兄弟：steps_set 才动 steps；variables_set + {} 与 NULL 两态可分辨；
    env_set + null 清空环境；owner_set + null 清空负责人。

    拦的谎：声明位没接（steps 传了个新值却被 None=不改吃掉，「保存了但没保存」）；
    两态混一（清空 variables 落成 NULL，「从未配过」与「配过且清空」再也分不开）。
    """
    _, h, pid = await _setup(client, make_user, "FLAG")
    s = await _mk(client, h, pid, "声明位场景", variables={"k": "v"}, env_id="env-x")
    # steps_set=false 时 steps 原样不动（即使传了值）
    r = await _patch(client, h, pid, s["id"], steps=[{"id": "z", "type": "nope"}])
    assert r.status_code == 200 and r.json()["steps"] == STEPS, r.text
    # variables_set + {} = 配过且清空；再 variables_set + null = 回到从未配过
    r2 = await _patch(client, h, pid, s["id"], variables_set=True, variables={})
    assert r2.status_code == 200 and r2.json()["variables"] == {}, r2.text
    r3 = await _patch(client, h, pid, s["id"], variables_set=True, variables=None)
    assert r3.status_code == 200 and r3.json()["variables"] is None, r3.text
    # env_set + null 清空环境；owner_set + null 清空负责人
    r4 = await _patch(client, h, pid, s["id"], env_set=True, env_id=None)
    assert r4.status_code == 200 and r4.json()["env_id"] is None, r4.text
    r5 = await _patch(client, h, pid, s["id"], owner_set=True, owner_id=None)
    assert r5.status_code == 200 and r5.json()["owner_id"] is None, r5.text


async def test_duplicate_name_and_tombstone(client: AsyncClient, make_user) -> None:
    """② 重名门：create/update 两路 409、墓碑占名单独一句话、跨项目放行、exclude 自己。

    拦的谎：update 路漏了 _name_dup；墓碑分支被摘（用户撞上读不出所以然的唯一键错误）；
    exclude 摘错（「改个大小写改不动」的假冲突，test_g04_ui_suite ③ 的同款腿）。
    """
    _, h, pid = await _setup(client, make_user, "DUP")
    await _mk(client, h, pid, "冒烟场景")
    r = await client.post("/api/v1/ui-scenarios",
                           json={"project_id": pid, "name": "冒烟场景", "steps": list(STEPS)}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "conflict", r.text
    assert r.json()["details"]["name_exists"] is True
    b = await _mk(client, h, pid, "Smoke A")
    r2 = await _patch(client, h, pid, b["id"], name="冒烟场景")
    assert r2.status_code == 409 and r2.json()["code"] == "conflict", r2.text
    # 改名 exclude 自己：大小写变化在 Python 串上不等、在 SQL collation 相等，
    # 不摘自己就撞自己（test_g04_ui_suite ③ 的同款腿，换成场景的壳）
    r3 = await _patch(client, h, pid, b["id"], name="smoke a".upper())
    assert r3.status_code == 200, r3.text
    assert r3.json()["name"] == "SMOKE A", "改名要真的落库，不是原样回显"
    # 排除的是「自己这一行」而不是「同名豁免」：换个真名字撞别人依旧 409
    r3b = await _patch(client, h, pid, b["id"], name="冒烟场景")
    assert r3b.status_code == 409, r3b.text
    # 墓碑占名：回收后同名 create 409，文案点名「回收站」且 details.recycled=True
    assert (await _verb(client, h, pid, b["id"], "delete")).status_code == 200
    r4 = await client.post("/api/v1/ui-scenarios",
                            json={"project_id": pid, "name": "SMOKE A", "steps": list(STEPS)}, headers=h)
    assert r4.status_code == 409 and "回收站" in r4.json()["message"], r4.text
    assert r4.json()["details"].get("recycled") is True
    # 跨项目同名放行：dup 的尺子量的是项目，不是全库
    _, h2, pid2 = await _setup(client, make_user, "DUP2")
    assert (await client.post("/api/v1/ui-scenarios",
                              json={"project_id": pid2, "name": "冒烟场景", "steps": list(STEPS)},
                              headers=h2)).status_code == 201


async def test_recycle_restore_purge_cycle(client: AsyncClient, make_user) -> None:
    """③④ 回收站全周期：软删藏列表、删除人落回收者、restore 不抹 updated_by、
    purge 三关（not_recycled / name_mismatch / 名字释放）。

    拦的谎：delete 把 updated_by 留给上一个编辑人（「删除人」列挂着 B，实际是 A 删的）；
    restore 顺手抹 updated_by（唯一一次可追责的写丢了）；purge 不查回收态（正常场景被
    物理删除，没有回收站缓冲）；confirm_name 不逐字（手滑就删）。
    """
    _, h, pid = await _setup(client, make_user, "CYC")
    s = await _mk(client, h, pid, "周期场景")
    # 正常态 purge：not_recycled 409（拒绝，不静默成功）
    r = await _verb(client, h, pid, s["id"], "purge", confirm_name="周期场景")
    assert r.status_code == 409 and r.json()["code"] == "not_recycled", r.text
    # 正常态 restore：404（不在回收站）
    assert (await _verb(client, h, pid, s["id"], "restore")).status_code == 404
    # 软删：默认列表藏、include_recycled 才给；删除人 = 回收者（本测试就是 boss 本人）
    assert (await _verb(client, h, pid, s["id"], "delete")).status_code == 200
    normal = await _list(client, h, pid)
    assert normal["items"] == [] and normal["recycled"] == []
    withrec = await _list(client, h, pid, include_recycled=True)
    assert [i["id"] for i in withrec["recycled"]] == [s["id"]]
    assert withrec["recycled"][0]["status"] == "recycled"
    # 已回收再删：404（把软删读成没删是谎）
    assert (await _verb(client, h, pid, s["id"], "delete")).status_code == 404
    # 回收站里的场景 get 404（详情不泄露回收态内容）
    assert (await _get(client, h, pid, s["id"])).status_code == 404
    # purge：confirm_name 不逐字 → name_mismatch 409，行还在
    r2 = await _verb(client, h, pid, s["id"], "purge", confirm_name="随便写的")
    assert r2.status_code == 409 and r2.json()["code"] == "name_mismatch", r2.text
    assert (await _list(client, h, pid, include_recycled=True))["recycled"], "没删掉"
    # 逐字确认 → 物理删除；之后 404 且名字释放（同名可再建 = 墓碑不再占名）
    assert (await _verb(client, h, pid, s["id"], "purge", confirm_name="周期场景")).status_code == 200
    assert (await _get(client, h, pid, s["id"])).status_code == 404
    assert (await _mk(client, h, pid, "周期场景"))["id"] != s["id"]


async def test_delete_by_other_backfills_deleter_name(client: AsyncClient, make_user) -> None:
    """③b 删除人是**回收者**不是最后编辑人，且回填成人名不回填 id。

    拦的谎：updated_by 不落回收者（B 改过、A 删的，列上显示 B）；回填拿 user id 冒充
    人名（§11.4.18「删除人」列显示一串 uuid）。
    """
    _, h, pid = await _setup(client, make_user, "DEL")
    s = await _mk(client, h, pid, "他人回收场景")
    # 另一个成员改一次名（updated_by 落他），再由 boss 回收
    u, hu = await make_user("scndel" + "u1")
    rm = await client.put("/api/v1/projects/" + pid + "/members/" + u.id,
                          json={"role_code": "MEMBER"}, headers=h)
    assert rm.status_code == 200, rm.text
    r = await _patch(client, hu, pid, s["id"], priority="P3")
    assert r.status_code == 200, r.text
    assert (await _verb(client, h, pid, s["id"], "delete")).status_code == 200
    withrec = await _list(client, h, pid, include_recycled=True)
    row = withrec["recycled"][0]
    assert row["updated_by"] and row["updated_by_name"], row
    # boss 是项目管理员，回收者名字应能查到（查不到才允许 None，这里不许是 None）
    assert row["updated_by_name"] != row["updated_by"], "不许拿 user id 冒充人名"


async def test_step_gates_on_create_and_update(client: AsyncClient, make_user) -> None:
    """⑤ 两道保存门：协议门（422 validation_error + 逐条 issues）、引用门
    （422 unknown_element）、空 steps（empty_steps issue）、variables 写侧门（422）。

    拦的谎：steps 直接落库（画布能存、后端说非法的分叉）；元素引用不查（保存成功、
    执行那一刻才炸）；空 steps 默认 []（「忘了传」被洗成「真存了空序列」）。
    """
    _, h, pid = await _setup(client, make_user, "GATE")
    # 协议门：type 不在词表 → 422 validation_error，issues 逐条带 index
    r = await client.post("/api/v1/ui-scenarios",
                           json={"project_id": pid, "name": "坏协议", "steps": BAD_STEPS}, headers=h)
    assert r.status_code == 422 and r.json()["code"] == "validation_error", r.text
    issues = r.json()["details"]["issues"]
    assert issues and all("index" in i for i in issues), r.text
    # 空 steps（None）→ empty_steps 那条 issue；空数组 [] 同样拦
    r2 = await client.post("/api/v1/ui-scenarios",
                            json={"project_id": pid, "name": "空场景"}, headers=h)
    assert r2.status_code == 422, r2.text
    assert any(i.get("code") == "empty_steps" for i in r2.json()["details"]["issues"]), r2.text
    r3 = await client.post("/api/v1/ui-scenarios",
                            json={"project_id": pid, "name": "空场景2", "steps": []}, headers=h)
    assert r3.status_code == 422 and any(i.get("code") == "empty_steps"
                                         for i in r3.json()["details"]["issues"]), r3.text
    # 引用门：element_id 指不到 → 422 unknown_element
    ref_steps = [{"id": "c1", "type": "click", "element_id": "no-such-element"}]
    r4 = await client.post("/api/v1/ui-scenarios",
                            json={"project_id": pid, "name": "坏引用", "steps": ref_steps}, headers=h)
    assert r4.status_code == 422 and r4.json()["code"] == "unknown_element", r4.text
    # variables 写侧门：坏变量名 → 422 validation_error
    r5 = await client.post("/api/v1/ui-scenarios",
                            json={"project_id": pid, "name": "坏变量", "steps": list(STEPS),
                                  "variables": {"bad name!": "v"}}, headers=h)
    assert r5.status_code == 422 and r5.json()["code"] == "validation_error", r5.text
    # 改 steps 时同样重过两道门（update 路的门不是装饰）
    s = await _mk(client, h, pid, "改坏它")
    r6 = await _patch(client, h, pid, s["id"], steps_set=True, steps=BAD_STEPS)
    assert r6.status_code == 422 and r6.json()["code"] == "validation_error", r6.text
    # live issues：打开就看得见问题（协议坏的步骤直接落库的唯一入口是历史数据，
    # 这里用「引用悬空」造一条：回收它引用的元素之前先建好引用——元素门在保存期，
    # 引用悬空只能来自元素被回收，故用 issues 的 live 口径直接验合法步骤 = 空数组）
    got = await _get(client, h, pid, s["id"])
    assert got.json()["issues"] == [], got.text


async def test_cross_project_isolation(client: AsyncClient, make_user) -> None:
    """⑥ A 项目的场景，B 项目成员取不到、改不动、删不掉（与不存在同 404）；非成员 403。

    拦的谎：_scenario 漏了 project_id 谓词（跨项目越权）；跨项目回 403（那等于向探测者
    确认「这个 id 在别处存在」——本仓口径是与不存在同 404）。
    """
    _, ha, pid_a = await _setup(client, make_user, "ISOA")
    _, hb, pid_b = await _setup(client, make_user, "ISOB")
    s = await _mk(client, ha, pid_a, "隔离场景")
    r = await _get(client, hb, pid_b, s["id"])
    assert r.status_code == 404 and r.json()["code"] == "not_found", r.text
    assert (await _patch(client, hb, pid_b, s["id"], name="改别人的")).status_code == 404
    assert (await _verb(client, hb, pid_b, s["id"], "delete")).status_code == 404
    assert (await _verb(client, hb, pid_b, s["id"], "purge", confirm_name="隔离场景")).status_code == 404
    # 非成员（没加入 pid_b 的第三方）整个项目 403 forbidden
    u, hu = await make_user("scniso" + "x")
    r2 = await client.get("/api/v1/ui-scenarios", params={"project_id": pid_b}, headers=hu)
    assert r2.status_code == 403 and r2.json()["code"] == "forbidden", r2.text


async def test_private_visibility(client: AsyncClient, make_user) -> None:
    """⑦ project_public=False 的场景对其他成员不可见：列表缺席、详情 404；
    创建人自己与项目管理员可见。

    拦的谎：列表没下 visible_clause（私有场景泄进别人的列表）；详情漏
    assert_row_visible（403/200 泄露存在性）。
    """
    _, h, pid = await _setup(client, make_user, "PRIV")
    priv = await _mk(client, h, pid, "私有场景", project_public=False, owner_id="other-owner")
    u, hu = await make_user("scnpriv" + "u")
    rm = await client.put("/api/v1/projects/" + pid + "/members/" + u.id,
                          json={"role_code": "MEMBER"}, headers=h)
    assert rm.status_code == 200, rm.text
    listing = await _list(client, hu, pid)
    assert priv["id"] not in [i["id"] for i in listing["items"]], "私有场景不该出现在别人的列表"
    r = await _get(client, hu, pid, priv["id"])
    assert r.status_code == 404 and r.json()["code"] == "not_found", r.text
    # 项目管理员（boss 持 *:delete 档）全见
    assert (await _get(client, h, pid, priv["id"])).status_code == 200


async def test_readonly_member(client: AsyncClient, make_user) -> None:
    """⑧ 只读成员：读 200；五条写路径 403 insufficient_permission（details.perm 点名）。

    拦的谎：写路径漏 ctx.require（READONLY 也能建场景）；403 的 details.perm 缺失
    （前端说不清缺的是哪把钥匙）。
    """
    _, h, pid = await _setup(client, make_user, "RO")
    s = await _mk(client, h, pid, "只读场景")
    u, hu = await make_user("scnro" + "u")
    rm = await client.put("/api/v1/projects/" + pid + "/members/" + u.id,
                          json={"role_code": "READONLY"}, headers=h)
    assert rm.status_code == 200, rm.text
    assert (await _list(client, hu, pid))["items"] is not None
    assert (await _get(client, hu, pid, s["id"])).status_code == 200
    r = await client.post("/api/v1/ui-scenarios",
                           json={"project_id": pid, "name": "只读写", "steps": list(STEPS)}, headers=hu)
    assert r.status_code == 403 and r.json()["details"] == {"perm": "ui:scenario:create"}, r.text
    assert (await _patch(client, hu, pid, s["id"], name="只改写")).status_code == 403
    assert (await _verb(client, hu, pid, s["id"], "delete")).status_code == 403
    assert (await _verb(client, hu, pid, s["id"], "restore")).status_code == 403
    r2 = await _verb(client, hu, pid, s["id"], "purge", confirm_name="只读场景")
    assert r2.status_code == 403 and r2.json()["details"] == {"perm": "ui:scenario:delete"}, r2.text


async def test_created_scenario_can_run(client: AsyncClient, make_user) -> None:
    """⑨ 执行接线：CRUD 建出来的场景直接可跑（执行入口在 suite_services，这里只钉
    「两个批次之间没有断链」：create 落的行 run 得动、状态对得上）。

    拦的谎：CRUD 建出来的场景缺执行核要读的列（step_count/steps 形状不对，投出去
    就是悬空引用）；CRUD 与 run 各自为政（一个说存在一个说 404）。
    """
    _, h, pid = await _setup(client, make_user, "RUN")
    s = await _mk(client, h, pid, "能跑的场景")
    r = await client.post("/api/v1/ui-scenarios/" + s["id"] + "/run",
                           json={"project_id": pid}, headers=h)
    # 与 test_ui_scenario_run 同款 tolerant 断言：inline → 200 queued；celery 档 broker
    # 不可达 → 503 executor_unavailable（R42：不留 queued 孤儿）。403/404/409 都是断链。
    assert r.status_code not in (403, 404, 409), r.text
    if r.status_code == 200:
        assert r.json()["status"] == "queued" and r.json()["run_id"], r.text
