"""D679 刀：UI 用例导出 / 导入（预览 + 提交两段式）。

钉的契约（逐条对应 case_services.ui_case_export / _import_plan / ui_case_import_preview /
ui_case_import_commit）：

1. **导出是只读快照**：steps 逐字（含嵌套 `inline_locator`）+ 保存期同口径的 `validation`
   判定 + `element_ids` 原样 id 指针；函数体零写库（导出前后行数一致）。围栏 =
   project_id + 可见性 + 非回收：别人的私有用例与回收站里的都进不了文件。
2. **勾选缺失即整批 404**（`details.case_ids` 点名），重复 id 422——「勾了 3 条只回来 2 条
   还回 200」会把半份备份当成全份带走（api_export / scenario_export 同一裁定）。
3. **导入是预览 + 提交两段**：预览**永不抛 422**，不合法也是要在点「导入」之前读到的事实；
   同一份入参发两次（preview → commit），所以「预览说会改名的那几条」与「提交真的改了名」
   不可能分叉。
4. **两类判定刻意分开**：文件自身的错（命令序列 / 场景变量）= `invalid` + 提交整批拒绝；
   本项目的资产缺口（element_id 指不到）= `warnings` + **照常导入**并把话说明。后者若也硬拦，
   UI 用例就永远无法跨项目搬——而 steps 里的 id 属于源项目，这不是文件的错。
5. **撞名自动加「 (导入)」后缀并点名**（`renamed`），不覆盖、不合并；回收站里的同名同样占位
   （`exists_recycled`）；同一份文件里两条同名也在批内互让。
6. **归属指针不悬空**：模块/套件/环境在本项目不存在 → `*_cleared` + 提交时清空并回
   `cleared_*` 清单；整批落点（顶层 `module_id` / `suite_id`）给了不存在的东西同样被清并点名。
7. **导入生成新 id**：这是新增资产，不是恢复旧 id 的备份；`variables` 的「从未配过」（null）
   与「配过且清空」（`{}`）两态在文件、API 回包与库里三种读法下都可分辨（见 ⑤ 的读法说明）。
8. **提交任一条不合法 = 422 且一条不写**（整批一事务）。
9. **权限**：导出 `ui:case:read`（只读角色导得出），预览与提交都 `ui:case:create`
   （吃一个导入文件本身就是「打算建东西」，位与提交同尺才不会「能预览但不能导入」）。

harness 形状（不是被测行为，别按它改代码）：本目录一整场测试共用**一个** AsyncSession，绑在
`conn` 的外层事务上（conftest.py:234）。app 在请求结尾打的 `commit()` 因此只是**挂在**那个外层
事务里的提交，而某条**失败**请求（403 / 404 / 422）在 `core/service.py` 的异常分支里
`db.rollback()`，退的就是那个共用事务——同一测试里前面请求「已提交」的写会被整体撤回（建出的行
消失、回收掉的行复活）。生产每请求各自开会话（core/db.py:87），没有这形状。

对策写在下面的夹具里：**成功请求之后立刻 `conn.commit()`**，把已发生的写落到自己的事务，之后
任何失败请求的 rollback 都撤不回它。这一步必须在失败请求**之前**做（rollback 之后已经晚了，
被撤的行回不来），所以把它收进夹具、而不是散在各测试里手写——手写漏一处就是一条假红。
方向是**假红**（把 harness 的撤回读成「预览写行了」或「422 没守住整批」），不是假绿：commit
既不凭空造行也不藏行，只是把「已确认的过去」与「这一次动作的后果」切开，故不放宽任何断言。
"""
from __future__ import annotations

from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

_BASE = "/api/v1"


async def _settled(conn, r):
    """成功请求之后把它的写落到自己的事务；失败请求原样返回（app 已自行 rollback）。"""
    if r.status_code < 300:
        await conn.commit()
    return r


async def _proj(client: AsyncClient, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client: AsyncClient, conn, h: dict, pid: str, uid: str, role: str) -> None:
    """角色行由 set_member 自行 commit；不在这里再 conn.commit()。

    set_member 是手写路由（非 @service 包装），它 commit 后还有一次 project_group_refs 查询，
    会在共用 session 上留下一个活动事务；此时再直接提交底层 conn 会把 session 的事务解绑，
    下一个写请求/commit 会炸 "This transaction is inactive"。
    """
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _mod(client: AsyncClient, conn, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _suite(client: AsyncClient, conn, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-suites", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _el(client: AsyncClient, conn, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-elements",
                          json={"project_id": pid, "name": name,
                                "locator_type": "css", "locator": "#submit"}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _mk(client: AsyncClient, conn, h: dict, pid: str, name: str, **kw: Any) -> dict:
    steps = kw.pop("steps", None) or [
        {"id": "open1", "type": "open", "input": "/ui/login"},
        {"id": "clk1", "type": "click", "inline_locator": {"type": "css", "value": "#go"}},
    ]
    body: dict[str, Any] = {"project_id": pid, "name": name, "steps": steps, **kw}
    r = await _settled(conn, await client.post(_BASE + "/ui-cases", json=body, headers=h))
    assert r.status_code == 201, r.text
    return r.json()


async def _recycle(client: AsyncClient, conn, h: dict, pid: str, cid: str) -> None:
    """放进回收站 = 「前置删除」，必须落一次事务：不落的话后面某个失败请求的 rollback
    会把这次删除一起撤回，表现成「回收站里的用例又回到了正常态」。"""
    r = await client.post(_BASE + f"/ui-cases/{cid}/delete", headers=h, json={"project_id": pid})
    assert r.status_code == 200, r.text
    await conn.commit()


async def _export(client: AsyncClient, conn, h: dict, pid: str, **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-case-export",
                                                  json={"project_id": pid, **kw}, headers=h))


async def _preview(client: AsyncClient, conn, h: dict, pid: str, cases: list[dict], **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-case-import-preview",
                                                  json={"project_id": pid, "cases": cases, **kw},
                                                  headers=h))


async def _commit(client: AsyncClient, conn, h: dict, pid: str, cases: list[dict], **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-case-import-commit",
                                                  json={"project_id": pid, "cases": cases, **kw},
                                                  headers=h))


async def _count(conn, pid: str, name: str | None = None) -> int:
    """直查库数行数（含回收站墓碑）：断「预览零写入」「422 时一条不写」不能靠列表。

    先 commit 再 SELECT：本函数常常紧跟在一次**预期失败**的请求之后，而那次失败已经把共用的
    外层事务 rollback 掉了——不先落一次自己的事务，读回来的是被撤回的过去（少几行），
    红起来长得像「零写入没守住」。commit 只切分事务，不会造行也不会藏行。
    """
    await conn.commit()
    if name is None:
        return int((await conn.execute(
            text("SELECT COUNT(*) FROM ui_case WHERE project_id=:p"), {"p": pid})).scalar_one())
    return int((await conn.execute(
        text("SELECT COUNT(*) FROM ui_case WHERE project_id=:p AND name=:n"),
        {"p": pid, "n": name})).scalar_one())


async def test_export_is_a_read_only_verbatim_snapshot(client, conn, make_user) -> None:
    """① 契约 1：steps 逐字 + validation + element_ids，且导出前后库里行数一根毫毛不动。

    `element_ids` 只放 id 指针、不内嵌定位器——元素是另一张表的资产，抄一份进文件就有
    第二份真相（元素改了定位器之后这份文件说的是旧话）。这条断言顺手把它钉住。
    """
    _, h = await make_user("d679a", admin=True)
    pid = await _proj(client, h, "D679导出")
    eid = await _el(client, conn, h, pid, "登录按钮")
    steps = [{"id": "open1", "type": "open", "input": "/ui/login"},
             {"id": "in1", "type": "input", "element_id": eid, "input": "admin"},
             {"id": "clk1", "type": "click", "element_id": eid},
             {"id": "get1", "type": "get_text", "inline_locator": {"type": "xpath",
                                                                   "value": "//h1"},
              "save_var": "txt"}]
    c = await _mk(client, conn, h, pid, "导出的用例", steps=steps, priority="P1",
                  variables={"acct": "a1"}, browser="chrome")
    before = await _count(conn, pid)

    r = await _export(client, conn, h, pid, case_ids=[c["id"]])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["exported"] == 1 and len(j["cases"]) == 1
    e = j["cases"][0]
    assert e["case_id"] == c["id"] and e["name"] == "导出的用例" and e["priority"] == "P1"
    assert e["steps"] == steps, "steps 必须逐字段往返（嵌套 inline_locator / save_var 都在）"
    assert e["step_count"] == 4
    assert e["validation"] == [], "合法序列的 validation 是空清单（与 ui_case_get 的 issues 同口径）"
    assert e["element_ids"] == [eid], "同一元素被两步用到，id 清单去重（3 条 issue ≠ 3 个坏元素）"
    assert e["variables"] == {"acct": "a1"} and e["browser"] == "chrome"
    assert "#submit" not in str(e["element_ids"]) and eid in e["element_ids"], \
        "文件里只放 id 指针、不抄定位器（抄了就有第二份真相：元素改了定位器后文件说的是旧话）"
    assert any("id 指针" in n for n in j["notes"]), "跨项目会指不到元素这件事要在导出时就说出口"
    assert await _count(conn, pid) == before, "导出是读类动作，一行都不许多"


async def test_export_fence_and_missing_ids(client, conn, make_user) -> None:
    """② 契约 1 的围栏 + 契约 2：全量导出排除回收站与**别人的**私有；勾选缺失整批 404。

    可见性谓词是 `project_public IS TRUE OR owner_id = 我`（shared/visibility.visible_clause），
    所以「私有的」与「我看不见」不是同一件事：自己的私有对自己完全可见。这条测试因此要三个
    普通成员位——**导出方**、**私有行的所有者**（两者必须是不同的人，否则测的是围栏的反面）、
    外加一个系统管理员（`_is_project_admin` 恒真，拿他当「看不见的人」测不出任何东西）。
    """
    boss, hb = await make_user("d679b", admin=True)
    pid = await _proj(client, hb, "D679围栏")
    peer, hp = await make_user("d679bpeer")     # 全程当导出方（非管理员）
    other, ho = await make_user("d679bother")   # 私有行的所有者，对 peer 不可见
    await _member(client, conn, hb, pid, peer.id, "MEMBER")
    await _member(client, conn, hb, pid, other.id, "MEMBER")
    pub = await _mk(client, conn, hb, pid, "公开用例")
    hidden = await _mk(client, conn, ho, pid, "别人的私有用例", project_public=False)
    mine = await _mk(client, conn, hp, pid, "我自己的私有用例", project_public=False)
    gone = await _mk(client, conn, hb, pid, "回收站里的用例")
    await _recycle(client, conn, hb, pid, gone["id"])

    # 全量（不带 case_ids）：拿到的正是「公开的 + 我自己的私有」，别人的私有与回收站都不进文件。
    # 比集合不比列表：导出按 `ORDER BY UiCase.id`（uuid），中文名顺序与它无关。
    as_peer = await _export(client, conn, hp, pid)
    assert as_peer.status_code == 200, as_peer.text
    names = [x["name"] for x in as_peer.json()["cases"]]
    assert sorted(names) == sorted(["公开用例", "我自己的私有用例"]), \
        "别人的私有与回收站的都进不了文件——它们会随文件离开平台：" + str(names)
    # 反面：所有者自己导得到自己那行（围栏挡的是别人，不是把用户和自己隔开）
    own = await _export(client, conn, hp, pid, case_ids=[mine["id"]])
    assert own.status_code == 200 and own.json()["exported"] == 1, own.text
    # 管理员侧：全见（同一条 visible_clause 的管理员腿），所以「导不到」只可能是围栏误伤
    all_rows = await _export(client, conn, hb, pid)
    assert sorted(x["name"] for x in all_rows.json()["cases"]) == \
        sorted(["公开用例", "别人的私有用例", "我自己的私有用例"]), \
        "回收站那行连管理员也不该拿到（status != recycled 与可见性是两道独立的门）：" \
        + str(all_rows.json()["cases"])

    # 勾选一个不存在/已回收/不可见的 id → 整批 404 并点名（不是「跳过 + 200」）
    for bad, what in (("ghost-id", "不存在"), (gone["id"], "已回收")):
        r = await _export(client, conn, hp, pid, case_ids=[pub["id"], bad])
        assert r.status_code == 404, f"{what} 的 id 应整批 404：{r.text}"
        assert r.json()["details"]["case_ids"] == [bad]
    r = await _export(client, conn, hp, pid, case_ids=[pub["id"], hidden["id"]])
    assert r.status_code == 404, "勾到别人的私有用例同样是整批 404 并点名：" + r.text
    assert r.json()["details"]["case_ids"] == [hidden["id"]]

    dup = await _export(client, conn, hb, pid, case_ids=[pub["id"], pub["id"]])
    assert dup.status_code == 422, dup.text


async def test_import_preview_never_throws_and_writes_nothing(client, conn, make_user) -> None:
    """③ 契约 3/4：预览把不合法摊开而不抛 422，且零写入。

    把不合法做成 422 等于让人换个方式再猜，而预览存在的全部理由就是替人把后果摊开。
    夹具里三种后果同时到场：空命令序列（文件自身的错，invalid）、指不到的元素（本项目的
    资产缺口，warnings）、不存在的模块（会被改写，module_cleared）——三者必须落在不同字段，
    混进一份清单用户就读不出该动哪一个。
    """
    _, h = await make_user("d679c", admin=True)
    pid = await _proj(client, h, "D679预览")
    before = await _count(conn, pid)
    cases = [
        {"name": "空命令序列", "steps": []},
        {"name": "引用别的项目的元素", "steps": [
            {"id": "open1", "type": "open", "input": "/ui/login"},
            {"id": "clk1", "type": "click", "element_id": "el-from-elsewhere"}]},
        {"name": "挂着不存在的模块", "steps": [
            {"id": "open1", "type": "open", "input": "/ui/login"}], "module_id": "no-such-module"},
    ]
    r = await _preview(client, conn, h, pid, cases)
    assert r.status_code == 200, "预览不许把不合法做成 422：" + r.text
    j = r.json()
    assert [x["index"] for x in j["items"]] == [0, 1, 2], "index 就是文件里的行号，逐条对得上"
    assert j["new_count"] == 3 and j["conflict_count"] == 0 and j["invalid_count"] == 1

    empty, ghost, mod = j["items"]
    assert empty["invalid"] is True
    assert empty["issues"][0]["code"] == "empty_steps", "空用例跑起来零步全绿是假绿，与新建同口径"
    assert empty["warnings"] == []

    assert ghost["invalid"] is False, "元素指不到是目标项目的资产缺口，不是文件的错——硬拦=永远搬不动"
    assert ghost["warnings"] and ghost["warnings"][0]["code"] == "unknown_element"
    assert ghost["warnings"][0]["index"] == 1, "告警也到步级：编辑期要知道标红哪一行"
    assert ghost["unknown_element_ids"] == ["el-from-elsewhere"]

    assert mod["invalid"] is False and mod["module_cleared"] is True, \
        "模块对不到是「会被改写」，不是错误"
    assert mod["target_name"] == "挂着不存在的模块"
    assert await _count(conn, pid) == before, "预览一行都不许写"
    assert any("整批拒绝" in n for n in j["notes"]), "提交会整批拒这件事必须在点导入之前读到"
    assert any("元素" in n for n in j["notes"])


async def test_import_preview_renames_on_collision_including_tombstones(client, conn, make_user) -> None:
    """④ 契约 5：撞名自动加「 (导入)」并点名；回收站墓碑同样占位；批内两条同名也互让。

    自动改名而不是整批失败（此处与 api_import_commit 分道、与 scenario_import 同路）：
    导入文件的常见来源就是「把同一份文件再灌一次」，重名是这条路的常态。
    """
    _, h = await make_user("d679d", admin=True)
    pid = await _proj(client, h, "D679撞名")
    await _mk(client, conn, h, pid, "已存在的用例")
    tomb = await _mk(client, conn, h, pid, "墓碑用例")
    await _recycle(client, conn, h, pid, tomb["id"])
    good = [{"id": "open1", "type": "open", "input": "/ui/login"}]

    r = await _preview(client, conn, h, pid, [
        {"name": "已存在的用例", "steps": good},
        {"name": "墓碑用例", "steps": good},
        {"name": "文件内重名", "steps": good},
        {"name": "文件内重名", "steps": good},
    ])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["conflict_count"] == 2 and j["new_count"] == 2
    live_it, tomb_it, dup1, dup2 = j["items"]
    assert live_it["exists"] is True and live_it["exists_recycled"] is False
    assert live_it["target_name"] == "已存在的用例 (导入)"
    # 墓碑占名的另一侧：撞的是墓碑时话说清楚（那条只是被回收了，处理动作完全不同）
    assert tomb_it["exists"] is True and tomb_it["exists_recycled"] is True
    assert tomb_it["target_name"] == "墓碑用例 (导入)"
    assert dup1["target_name"] == "文件内重名" and dup2["target_name"] == "文件内重名 (导入)", \
        "同一份文件里的两条同名也必须在批内互让，否则第二条撞唯一键"
    # 自动改名不许顶掉行号：`index` 是文件行号，前端逐行标红与提交侧 422 的 details.items[].index
    # 都读它。后缀计数器早先复用了这个变量，撞名的那几条会报成「第 2 行」。
    assert [x["index"] for x in j["items"]] == [0, 1, 2, 3], \
        "改名的那几条行号必须还是自己的行号：" + str([(x["index"], x["target_name"]) for x in j["items"]])
    assert await _count(conn, pid) == 2, "预览只说会怎么改名，不改任何东西"


async def test_import_commit_writes_new_rows_and_names_the_changes(client, conn, make_user) -> None:
    """⑤ 契约 5/6/7：提交真的做了预览说的那几件事，且生成的是新 id。

    预览是**建议**、提交才是**事实**：这一条把两段的结论对上——预览说会改名/清空归属的，
    提交后必须落库成那个样子并在 `renamed` / `cleared_*` 里逐条点名（不是静默改写）。
    """
    _, h = await make_user("d679e", admin=True)
    pid = await _proj(client, h, "D679提交")
    mid = await _mod(client, conn, h, pid, "结算域")
    sid = await _suite(client, conn, h, pid, "冒烟组")
    await _mk(client, conn, h, pid, "重名的用例")
    steps = [{"id": "open1", "type": "open", "input": "/ui/login"},
             {"id": "in1", "type": "input", "inline_locator": {"type": "xpath",
                                                               "value": "//input"},
              "input": "admin", "timeout_ms": 8000}]
    cases = [
        {"name": "重名的用例", "steps": steps, "priority": "P1"},
        {"name": "归属要清空的用例", "steps": steps, "module_id": "ghost-module",
         "suite_id": "ghost-suite", "env_id": "ghost-env", "variables": None},
        # 本项目里真实存在的模块/套件：用来证明「清空」判的是归属，而不是「项目里一个模块都没有」
        {"name": "配过但清空的变量", "steps": steps, "variables": {},
         "module_id": mid, "suite_id": sid},
    ]
    prev = (await _preview(client, conn, h, pid, cases)).json()
    assert [x["target_name"] for x in prev["items"]] == [
        "重名的用例 (导入)", "归属要清空的用例", "配过但清空的变量"]
    assert prev["items"][1]["module_cleared"] and prev["items"][1]["suite_cleared"] \
        and prev["items"][1]["env_cleared"]
    assert not prev["items"][2]["module_cleared"] and not prev["items"][2]["suite_cleared"], \
        "存在就不该被清：否则这条门是在清所有东西，不是在验归属"

    r = await _commit(client, conn, h, pid, cases)
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["imported"] == 3 and len(j["case_ids"]) == 3
    assert len(set(j["case_ids"])) == 3
    assert "ghost" not in str(j["case_ids"]), "导入生成新 id，不沿用文件里的任何东西"
    assert sorted(j["names"]) == sorted(["重名的用例 (导入)", "归属要清空的用例",
                                        "配过但清空的变量"])
    assert j["renamed"] == [{"from": "重名的用例", "to": "重名的用例 (导入)"}], "改名必须点名"
    assert j["cleared_modules"] == ["归属要清空的用例"]
    assert j["cleared_suites"] == ["归属要清空的用例"]
    assert j["cleared_envs"] == ["归属要清空的用例"]
    assert "ok" not in j, "摆一个恒为 True 的 ok 只会换来前端一条永远走不到的分支"

    got = (await client.get(_BASE + f"/ui-cases/{j['case_ids'][0]}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["steps"] == steps, "steps 落库逐字（嵌套 inline_locator / timeout_ms 都在）"
    assert got["priority"] == "P1" and got["step_count"] == 2
    assert got["module_id"] is None and got["suite_id"] is None
    # 「从未配过变量」与「配过且清空」是两个可分辨的状态（models.py 在 variables 列上写的
    # 就是这条口径），导入这条链路不许把它们抹平。
    # 读法取 **API 层**（`variables` 回来是 null 还是 {}）而不是库里的 `variables IS NULL`：
    # SQLAlchemy 的 JSON 类型把 Python None 序列化成 **JSON 字面量 null**（要 SQL NULL 得显式
    # 传 `JSON.NULL` 哨兵），而 `ui_case_create` 同样是直传 `payload.variables`
    # （case_services.py:547）——整条创建链路里这一列压根不存在 SQL NULL，拿 IS NULL 断言
    # 量的是一把本仓没人用过的尺子。JSON_TYPE 把那两种存法分开，顺手钉住存的是什么。
    null_row, empty_row = j["case_ids"][1], j["case_ids"][2]

    async def _vars(cid: str) -> Any:
        got = await client.get(_BASE + f"/ui-cases/{cid}",
                               params={"project_id": pid}, headers=h)
        assert got.status_code == 200, got.text
        return got.json()["variables"]

    assert await _vars(null_row) is None, "文件里 variables=null 的，回来还得是 null（从未配过）"
    assert await _vars(empty_row) == {}, "文件里 variables={} 的，不许被并成 null（配过且清空）"
    stored = {cid: (await conn.execute(text(
        "SELECT JSON_TYPE(variables) FROM ui_case WHERE id=:i"),
        {"i": cid})).scalar_one() for cid in (null_row, empty_row)}
    assert stored == {null_row: "NULL", empty_row: "OBJECT"}, \
        "两态在库里也确实存成了两种东西（json null / 空对象），不是同一行写两遍：" + str(stored)

    # 同一份文件再灌一次：三条全部撞名 → 全部自动改名，不覆盖第一次导入的那三条。
    # 「重名的用例」第二次落到 (导入) 2：后缀是往后找下一个可用位，不是覆盖已有副本。
    again = await _commit(client, conn, h, pid, cases)
    assert again.status_code == 201, again.text
    assert again.json()["imported"] == 3
    assert sorted(again.json()["names"]) == sorted([
        "重名的用例 (导入) 2", "归属要清空的用例 (导入)", "配过但清空的变量 (导入)"]), \
        "同一份文件灌两次是常态：靠后缀区分，而不是整批失败或覆盖：" + str(again.json()["names"])
    assert len(again.json()["renamed"]) == 3
    assert await _count(conn, pid, "重名的用例") == 1, "原有的那条不许被导入改掉"
    assert await _count(conn, pid, "重名的用例 (导入)") == 1, "第一次导入的副本也不许被第二次改掉"
    assert await _count(conn, pid) == 7, "库里 = 原有 1 条 + 两次各 3 条，一条不多：" \
        + str(await _count(conn, pid))


async def test_import_commit_rejects_whole_batch_when_any_entry_is_invalid(client, conn,
                                                                          make_user) -> None:
    """⑥ 契约 8：任一条不合法 = 422 且**一条都不写**（整批一事务）。

    半批导入是最坏的形状：用户以为整组都进来了。`details.items` 点名是哪几条、坏在哪。
    """
    _, h = await make_user("d679f", admin=True)
    pid = await _proj(client, h, "D679整批拒")
    good = [{"id": "open1", "type": "open", "input": "/ui/login"}]
    before = await _count(conn, pid)

    r = await _commit(client, conn, h, pid, [
        {"name": "合法的一条", "steps": good},
        {"name": "坏命令的一条", "steps": [{"id": "open1", "type": "open", "input": "/ui/login"},
                                          {"id": "clk1", "type": "click"}]},
    ])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "validation_error"
    bad = r.json()["details"]["items"]
    assert [x["name"] for x in bad] == ["坏命令的一条"] and bad[0]["index"] == 1
    assert await _count(conn, pid) == before, "合法的同伴也不能先落库——整批一事务"

    # 变量门与创建路径同一个函数：`${}` 这类形状今天也存不进来
    r2 = await _commit(client, conn, h, pid, [{"name": "变量坏的一条", "steps": good,
                                        "variables": {"bad name": "x"}}])
    assert r2.status_code == 422, r2.text
    assert r2.json()["details"]["items"][0]["issues"][0]["code"] == "bad_var_name"
    assert await _count(conn, pid) == before


async def test_roundtrip_export_then_import_into_another_project(client, conn, make_user) -> None:
    """⑦ 契约 1/4/7：导出 → 原样喂进导入（含文件里那些只读键）→ 新项目里得到同样的用例。

    这条是整条链路的验收：`UiCaseImportEntry` 不声明 `case_id` / `validation` /
    `element_ids` / `step_count`（pydantic 忽略未知键），所以**旧文件照样能吃**——断言里
    故意把导出的 dict 原样发回去，一个键都不剥。
    跨项目时 steps 里的元素 id 天然指不到：必须**导入成功 + 说清执行会失败**，
    而不是硬拦（硬拦 = UI 用例永远无法跨项目搬）。
    """
    boss, hb = await make_user("d679g", admin=True)
    src_pid = await _proj(client, hb, "D679源项目")
    dst_pid = await _proj(client, hb, "D679目标项目")
    eid = await _el(client, conn, hb, src_pid, "源项目的元素")
    steps = [{"id": "open1", "type": "open", "input": "/ui/login"},
             {"id": "clk1", "type": "click", "element_id": eid}]
    src = await _mk(client, conn, hb, src_pid, "跨项目的用例", steps=steps, priority="P3",
                    variables={"k": "v"})
    exported = (await _export(client, conn, hb, src_pid, case_ids=[src["id"]])).json()["cases"]
    assert exported[0]["element_ids"] == [eid]

    prev = await _preview(client, conn, hb, dst_pid, exported)
    assert prev.status_code == 200, prev.text
    it = prev.json()["items"][0]
    assert it["invalid"] is False and it["warnings"], "源项目的元素 id 在目标项目天然对不到 → 软报"
    assert it["unknown_element_ids"] == [eid]

    r = await _commit(client, conn, hb, dst_pid, exported)
    assert r.status_code == 201, "元素指不到不许拦跨项目导入：" + r.text
    new_id = r.json()["case_ids"][0]
    assert new_id != src["id"]
    got = (await client.get(_BASE + f"/ui-cases/{new_id}",
                            params={"project_id": dst_pid}, headers=hb)).json()
    assert got["name"] == "跨项目的用例" and got["priority"] == "P3"
    assert got["steps"] == steps, "steps 原样落库（导入不改写元素引用，也不该改写）"
    assert got["variables"] == {"k": "v"}
    # 如实钉住今天的事实：`ui_case_get.issues` 是**协议轴**（validate_commands），
    # 元素引用判定只住在保存门的 422 与导入预览的 warnings 里。所以这一步现在跑不起来，
    # 但用例详情页的 issues 是空的 —— 「软报」的代价就落在这里（要让人事后也看得见，
    # 得由业主裁定把元素判定并进 live issues，那会连着改 test_ui_case.py 里钉住的形状）。
    assert got["issues"] == []
    assert any("执行" in n for n in r.json()["notes"]), \
        "正因为详情页看不见它，直连 API 的调用方（会跳过预览）必须在导入回包里读到这句话"


async def test_whole_batch_landing_point_is_applied_then_validated(client, conn, make_user) -> None:
    """⑧ 契约 6：顶层 `module_id` / `suite_id` 是整批落点，先换落点**再**验存在性。

    所以一个不存在的落点会被如实清成未分类并点名，而不是落进一个树画不出来的悬空指针。
    """
    _, h = await make_user("d679h", admin=True)
    pid = await _proj(client, h, "D679落点")
    mid = await _mod(client, conn, h, pid, "落地模块")
    sid = await _suite(client, conn, h, pid, "落地套件")
    old_mid = await _mod(client, conn, h, pid, "文件里写的旧模块")
    good = [{"id": "open1", "type": "open", "input": "/ui/login"}]
    cases = [{"name": "落点覆盖甲", "steps": good, "module_id": old_mid},
             {"name": "落点覆盖乙", "steps": good}]

    ok = await _commit(client, conn, h, pid, cases, module_id=mid, suite_id=sid)
    assert ok.status_code == 201, ok.text
    for cid in ok.json()["case_ids"]:
        got = (await client.get(_BASE + f"/ui-cases/{cid}",
                                params={"project_id": pid}, headers=h)).json()
        assert got["module_id"] == mid and got["suite_id"] == sid, \
            "整批落点赢过文件里写的归属（用户在下拉框里选的就是他想要的）"
    assert ok.json()["cleared_modules"] == [], "文件里的旧模块本来就存在，被覆盖不算「清空」"

    bad = await _preview(client, conn, h, pid, [{"name": "落点不存在", "steps": good}],
                         module_id="ghost-module")
    assert bad.status_code == 200, bad.text
    assert bad.json()["items"][0]["module_cleared"] is True
    bad_commit = await _commit(client, conn, h, pid, [{"name": "落点不存在", "steps": good}],
                              module_id="ghost-module")
    assert bad_commit.status_code == 201, bad_commit.text
    assert bad_commit.json()["cleared_modules"] == ["落点不存在"]
    got = (await client.get(_BASE + f"/ui-cases/{bad_commit.json()['case_ids'][0]}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["module_id"] is None


async def test_whole_batch_landing_point_can_say_unfiled(client, conn, make_user) -> None:
    """⑧b 契约 6b：整批落点必须能表达「落到未分类 / 未编组」，靠 `module_set` / `suite_set`。

    这条补 ⑧ 漏掉的那一档。`UiCaseImportIn` 里 `None` **本来**就是「不发 = 按文件里写的落」，
    所以「清空归属」不能也长成 `module_id=null` —— 两句话共用一个形状，界面就只能实现其中一句。
    而导入弹窗的模块下拉确实摆了「未分类」，于是在补声明位之前它是个**假门**：选了它，发出去的
    null 被 `is not None` 读成「没选」，用例照样落在文件里写的那个模块，而人以为自己选了未分类。
    判「假门」的口径见 CLAUDE.md 三态纪律：按钮不许置灰、选项不许发不出去。

    声明位是既有的手法，不是新造的：`UiCaseMoveIn.module_set/suite_set`
    （schemas.py:394/:405）、`UiCaseCopyIn.module_set`（:707）都是同一对。
    量法：`grep -rn "^ *module_set: bool" app/modules/*/schemas.py | wc -l` = 13 处声明，
    分布在 adb_test / api_test / functional / review / scenario / testplan / ui_test 七个模块。

    **刻意不钉的**：`module_cleared` 在「主动选未分类」时为假。那是既有口径（⑧ 里
    `cleared_modules == []` 就是这么钉的：主动覆盖 ≠ 「你文件里的指针被丢了」），
    且前端把 `cleared_*` 用来喊「这条被改写了」（`uiCases.tsx:842`）——
    把主动选择也计进去，每次正常导入都会哭一场狼。
    """
    _, h = await make_user("d679i", admin=True)
    pid = await _proj(client, h, "D679未分类落点")
    mid = await _mod(client, conn, h, pid, "文件里写的模块")
    sid = await _suite(client, conn, h, pid, "文件里写的套件")
    good = [{"id": "open1", "type": "open", "input": "/ui/login"}]
    cases = [{"name": "声明未分类", "steps": good, "module_id": mid, "suite_id": sid}]

    # 预览与提交共用同一份入参，所以预览必须先跑得通这一档（两段式不许分叉）。
    pv = await _preview(client, conn, h, pid, cases, module_set=True, suite_set=True)
    assert pv.status_code == 200, pv.text
    assert pv.json()["items"][0]["invalid"] is False, "声明位不是文件错误，不许进 invalid"

    ok = await _commit(client, conn, h, pid, cases, module_set=True, suite_set=True)
    assert ok.status_code == 201, ok.text
    got = (await client.get(_BASE + f"/ui-cases/{ok.json()['case_ids'][0]}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["module_id"] is None, "声明位 + null = 落到未分类，赢过文件里写的模块"
    assert got["suite_id"] is None, "套件同理：这条正是同级会话判「后端发不出去」的那一档"

    # 反面对照：没有声明位时 null 仍等于「不发」，文件里的归属必须原样保留。
    # 少了这一条对照，「一律按 null 清空」也能让上面几行变绿，而那会静默改掉老调用方的语义。
    keep = await _commit(client, conn, h, pid,
                         [{"name": "不给声明位", "steps": good, "module_id": mid, "suite_id": sid}],
                         module_id=None, suite_id=None)
    assert keep.status_code == 201, keep.text
    kept = (await client.get(_BASE + f"/ui-cases/{keep.json()['case_ids'][0]}",
                             params={"project_id": pid}, headers=h)).json()
    assert kept["module_id"] == mid and kept["suite_id"] == sid, \
        "无声明位的 null 仍是「按文件里写的落」——那是本端点既有的默认档"
    assert keep.json()["cleared_modules"] == []

    # 只声明模块、不声明套件：两条轴各自独立，不许互相带出来。
    one = await _commit(client, conn, h, pid,
                        [{"name": "只声明模块", "steps": good, "module_id": mid, "suite_id": sid}],
                        module_set=True)
    assert one.status_code == 201, one.text
    got_one = (await client.get(_BASE + f"/ui-cases/{one.json()['case_ids'][0]}",
                                params={"project_id": pid}, headers=h)).json()
    assert got_one["module_id"] is None and got_one["suite_id"] == sid, \
        "module_set 单独生效时套件仍按文件里写的落（两轴各判各的）"


async def test_export_is_read_perm_but_import_needs_create(client, conn, make_user) -> None:
    """⑨ 契约 9：只读角色导得出、预览与提交都 403，且 `details.perm` 点名缺哪一位。

    预览走 `ui:case:create` 而不是 `:read`（G01 口径）：吃一个导入文件本身就是「打算建东西」
    的动作，位与提交同尺才不会「能预览但不能导入」。也因为它是 `:create`，它不进 D110 的
    「:read 位 + 写形状」名单——它压根不是 :read 位。
    不接归档门/配额门同样在这里钉：预览不落新行，问了就是把一道只读浏览挡在 403 后面。
    """
    boss, hb = await make_user("d679i", admin=True)
    pid = await _proj(client, hb, "D679权限")
    await _mk(client, conn, hb, pid, "只读要导出的用例")
    ro, hro = await make_user("d679iro")
    await _member(client, conn, hb, pid, ro.id, "READONLY")

    r = await _export(client, conn, hro, pid)
    assert r.status_code == 200 and r.json()["exported"] == 1, r.text

    good = [{"id": "open1", "type": "open", "input": "/ui/login"}]
    p = await _preview(client, conn, hro, pid, [{"name": "只读想导入", "steps": good}])
    assert p.status_code == 403, p.text
    assert p.json()["details"]["perm"] == "ui:case:create"
    c = await _commit(client, conn, hro, pid, [{"name": "只读想导入", "steps": good}])
    assert c.status_code == 403, c.text
    assert c.json()["details"]["perm"] == "ui:case:create"
    assert await _count(conn, pid, "只读想导入") == 0, "被权限拦下的两次不许留下行"

    # 归档项目：导出（读）照旧给，提交（写）403。这是 ensure_project_writable 在这里的真作用。
    # 归档标记本身也要落到自己的事务：否则后面那次预期 403 的 rollback 会把它一起撤掉，
    # 于是「归档后想导入」其实是在往一个没归档的项目里写，最后一条断言红得像门没接上。
    arch = await client.patch(_BASE + f"/projects/{pid}", json={"archived": True}, headers=hb)
    assert arch.status_code == 200, arch.text
    await conn.commit()
    assert (await _export(client, conn, hb, pid)).status_code == 200, "归档不让读消失"
    w = await _commit(client, conn, hb, pid, [{"name": "归档后想导入", "steps": good}])
    assert w.status_code == 403, w.text
    assert w.json()["code"] == "project_archived"
    assert await _count(conn, pid, "归档后想导入") == 0
