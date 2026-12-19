"""P0-1 刀：UI 元素库导出 / 导入（预览 + 提交两段式）。

钉的契约（逐条对应 element_services.ui_element_export / _element_import_plan /
ui_element_import_preview / ui_element_import_commit，形状整体镜像 D679 的 ui_case 那组）：

1. **导出是只读快照**：locator / locator_type / comment / module_id / project_public 逐字；
   函数体零写库（导出前后行数一致）。围栏 = project_id + 可见性 + 非回收：别人的私有元素
   与回收站里的都进不了文件。
2. **勾选缺失即整批 404**（`details.element_ids` 点名），重复 id 422——「勾了 3 条只回来 2 条
   还回 200」会把半份备份当成全份带走（ui_case_export / scenario_export 同一裁定）。
3. **导入是预览 + 提交两段**：预览**永不抛 422**（元素没有「文件自身不合法」的逐条判定，
   定位器词表在入口 _LOCATOR_PATTERN 就挡了）；同一份入参发两次（preview → commit），
   所以「预览说会改名的那几条」与「提交真的改了名」不可能分叉。
4. **撞名自动加「 (导入)」后缀并点名**（`renamed`），不覆盖、不合并；回收站里的同名同样占位
   （`exists_recycled`）；同一份文件里两条同名也在批内互让。
5. **归属指针不悬空**：模块在本项目不存在 → `module_cleared` + 提交时清空并回
   `cleared_modules` 清单；整批落点（顶层 `module_id` + `module_set`）给了不存在的东西
   同样被清并点名。
6. **导入生成新 id**：这是新增资产，不是恢复旧 id 的备份；同一份文件再灌一次靠后缀区分，
   不覆盖第一次导入的副本。
7. **权限**：导出 `ui:element:read`（只读角色导得出），预览与提交都 `ui:element:create`
   （吃一个导入文件本身就是「打算建东西」，位与提交同尺才不会「能预览但不能导入」）。

harness 形状（不是被测行为，别按它改代码）：本目录一整场测试共用**一个** AsyncSession，绑在
`conn` 的外层事务上（conftest.py:234）。app 在请求结尾打的 `commit()` 因此只是**挂在**那个外层
事务里的提交，而某条**失败**请求（403 / 404 / 422）在 `core/service.py` 的异常分支里
`db.rollback()`，退的就是那个共用事务。对策：成功请求之后立刻 `conn.commit()`（见 `_settled`），
这一步必须在失败请求**之前**做。方向是**假红**（把 harness 的撤回读成「预览写行了」），
commit 既不凭空造行也不藏行，故不放宽任何断言。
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
    """set_member 自行 commit 后再查分组，共用 session 上留有活动事务；
    再直接 conn.commit() 会解绑 session 事务，导致后续写请求 inactive。"""
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _mod(client: AsyncClient, conn, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": name},
                          headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _el(client: AsyncClient, conn, h: dict, pid: str, name: str,
              locator_type: str = "css", locator: str = "#submit",
              module_id: str | None = None, comment: str | None = None,
              project_public: bool = True) -> dict:
    body: dict[str, Any] = {"project_id": pid, "name": name, "locator_type": locator_type,
                            "locator": locator}
    if module_id is not None:
        body["module_id"] = module_id
    if comment is not None:
        body["comment"] = comment
    body["project_public"] = project_public
    r = await client.post(_BASE + "/ui-elements", json=body, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()


async def _recycle(client: AsyncClient, conn, h: dict, pid: str, eid: str) -> None:
    r = await client.post(_BASE + f"/ui-elements/{eid}/delete",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()


async def _export(client: AsyncClient, conn, h: dict, pid: str, **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-element-export",
                                                  json={"project_id": pid, **kw},
                                                  headers=h))


async def _preview(client: AsyncClient, conn, h: dict, pid: str, elements: list[dict],
                   **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-element-import-preview",
                                                  json={"project_id": pid, "elements": elements,
                                                    **kw},
                                                  headers=h))


async def _commit(client: AsyncClient, conn, h: dict, pid: str, elements: list[dict],
                  **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-element-import-commit",
                                                  json={"project_id": pid, "elements": elements,
                                                    **kw},
                                                  headers=h))


async def _count(conn, pid: str, name: str | None = None) -> int:
    """直查库数行数（含回收站墓碑）：断「预览零写入」「404 时一条不写」不能靠列表。

    先 commit 再 SELECT：本函数常常紧跟在一次**预期失败**的请求之后，而那次失败已经把共用的
    外层事务 rollback 掉了——不先落一次自己的事务，读回来的是被撤回的过去。commit 只切分
    事务，不会造行也不会藏行。
    """
    await conn.commit()
    if name is None:
        return int((await conn.execute(
            text("SELECT COUNT(*) FROM ui_element WHERE project_id=:p"), {"p": pid})).scalar_one())
    return int((await conn.execute(
        text("SELECT COUNT(*) FROM ui_element WHERE project_id=:p AND name=:n"),
        {"p": pid, "n": name})).scalar_one())


async def test_export_is_a_read_only_verbatim_snapshot(client, conn, make_user) -> None:
    """① 契约 1：locator/locator_type/comment/module_id/project_public 逐字，且导出前后
    库里行数一根毫毛不动（导出是读类动作）。"""
    _, h = await make_user("p01a", admin=True)
    pid = await _proj(client, h, "P01导出")
    mid = await _mod(client, conn, h, pid, "登录模块")
    e = await _el(client, conn, h, pid, "登录按钮", locator_type="css", locator="#submit",
                  module_id=mid, comment="点它登录", project_public=False)
    before = await _count(conn, pid)

    r = await _export(client, conn, h, pid, element_ids=[e["id"]])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["exported"] == 1 and len(j["elements"]) == 1
    snap = j["elements"][0]
    assert snap["element_id"] == e["id"] and snap["name"] == "登录按钮"
    assert snap["locator_type"] == "css" and snap["locator"] == "#submit"
    assert snap["comment"] == "点它登录" and snap["module_id"] == mid
    assert snap["project_public"] is False, "可见性原样进快照（不悄悄把私有改公开）"
    assert any("回灌" in n for n in j["notes"]), "「可在元素库回灌成新元素」要在导出时就说出口"
    assert await _count(conn, pid) == before, "导出是读类动作，一行都不许多"


async def test_export_fence_and_missing_ids(client, conn, make_user) -> None:
    """② 契约 1 的围栏 + 契约 2：全量导出排除回收站与**别人的**私有；勾选缺失整批 404。

    可见性谓词是 `project_public IS TRUE OR owner_id = 我`（shared/visibility.visible_clause），
    所以「私有的」与「我看不见」不是同一件事：自己的私有对自己完全可见。这条测试因此要三个
    普通成员位——**导出方**、**私有行的所有者**（两者必须是不同的人）、外加一个系统管理员。
    """
    boss, hb = await make_user("p01b", admin=True)
    pid = await _proj(client, hb, "P01围栏")
    peer, hp = await make_user("p01bpeer")     # 全程当导出方（非管理员）
    other, ho = await make_user("p01bother")   # 私有行的所有者，对 peer 不可见
    await _member(client, conn, hb, pid, peer.id, "MEMBER")
    await _member(client, conn, hb, pid, other.id, "MEMBER")
    pub = await _el(client, conn, hb, pid, "公开元素")
    hidden = await _el(client, conn, ho, pid, "别人的私有元素", project_public=False)
    mine = await _el(client, conn, hp, pid, "我自己的私有元素", project_public=False)
    gone = await _el(client, conn, hb, pid, "回收站里的元素")
    await _recycle(client, conn, hb, pid, gone["id"])

    # 全量（不带 element_ids）：拿到的正是「公开的 + 我自己的私有」，别人的私有与回收站都不进文件。
    # 比集合不比列表：导出按 `ORDER BY UiElement.id`（uuid），中文名顺序与它无关。
    as_peer = await _export(client, conn, hp, pid)
    assert as_peer.status_code == 200, as_peer.text
    names = [x["name"] for x in as_peer.json()["elements"]]
    assert sorted(names) == sorted(["公开元素", "我自己的私有元素"]), \
        "别人的私有与回收站的都进不了文件——它们会随文件离开平台：" + str(names)
    # 反面：所有者自己导得到自己那行（围栏挡的是别人，不是把用户和自己隔开）
    own = await _export(client, conn, hp, pid, element_ids=[mine["id"]])
    assert own.status_code == 200 and own.json()["exported"] == 1, own.text
    # 管理员侧：全见（同一条 visible_clause 的管理员腿），所以「导不到」只可能是围栏误伤
    all_rows = await _export(client, conn, hb, pid)
    assert sorted(x["name"] for x in all_rows.json()["elements"]) == \
        sorted(["公开元素", "别人的私有元素", "我自己的私有元素"]), \
        "回收站那行连管理员也不该拿到（status != recycled 与可见性是两道独立的门）：" \
        + str(all_rows.json()["elements"])

    # 勾选一个不存在/已回收/不可见的 id → 整批 404 并点名（不是「跳过 + 200」）
    for bad, what in (("ghost-id", "不存在"), (gone["id"], "已回收")):
        r = await _export(client, conn, hp, pid, element_ids=[pub["id"], bad])
        assert r.status_code == 404, f"{what} 的 id 应整批 404：{r.text}"
        assert r.json()["details"]["element_ids"] == [bad]
    r = await _export(client, conn, hp, pid, element_ids=[pub["id"], hidden["id"]])
    assert r.status_code == 404, "勾到别人的私有元素同样是整批 404 并点名：" + r.text
    assert r.json()["details"]["element_ids"] == [hidden["id"]]

    dup = await _export(client, conn, hb, pid, element_ids=[pub["id"], pub["id"]])
    assert dup.status_code == 422, dup.text


async def test_import_preview_never_throws_and_writes_nothing(client, conn, make_user) -> None:
    """③ 契约 3：预览永不抛 422（元素没有「文件自身不合法」的逐条判定），且零写入。

    元素导入没有 invalid/issues 那对键（定位器词表在入口 _LOCATOR_PATTERN 就挡了，那是 422
    不是逐条判定），所以这里只钉「会改名」与「归属会被清空」两类会被改写的后果，且断它们
    落在 items[] 的字段上、不是混成一份读不出该动哪一个的清单。
    """
    _, h = await make_user("p01c", admin=True)
    pid = await _proj(client, h, "P01预览")
    before = await _count(conn, pid)
    elements = [
        {"name": "全新元素", "locator_type": "css", "locator": "#a"},
        {"name": "挂着不存在的模块", "locator_type": "css", "locator": "#b",
         "module_id": "no-such-module"},
    ]
    r = await _preview(client, conn, h, pid, elements)
    assert r.status_code == 200, "预览不许把任何输入做成 422：" + r.text
    j = r.json()
    assert [x["index"] for x in j["items"]] == [0, 1], "index 就是文件里的行号，逐条对得上"
    assert j["new_count"] == 2 and j["conflict_count"] == 0
    fresh, mod = j["items"]
    assert fresh["target_name"] == "全新元素" and not fresh["exists"] and not fresh["module_cleared"]
    assert mod["target_name"] == "挂着不存在的模块" and mod["module_cleared"] is True, \
        "模块对不到是「会被改写」，不是错误"
    assert await _count(conn, pid) == before, "预览一行都不许写"
    assert any("新的元素 id" in n for n in j["notes"]), "「导入生成新 id」必须在点导入之前读到"


async def test_import_preview_renames_on_collision_including_tombstones(client, conn, make_user) -> None:
    """④ 契约 4：撞名自动加「 (导入)」并点名；回收站墓碑同样占位；批内两条同名也互让。

    自动改名而不是整批失败：导入文件的常见来源就是「把同一份文件再灌一次」，重名是这条路的常态。
    """
    _, h = await make_user("p01d", admin=True)
    pid = await _proj(client, h, "P01撞名")
    await _el(client, conn, h, pid, "已存在的元素")
    tomb = await _el(client, conn, h, pid, "墓碑元素")
    await _recycle(client, conn, h, pid, tomb["id"])
    one = {"name": "文件内重名", "locator_type": "css", "locator": "#c"}

    r = await _preview(client, conn, h, pid, [
        {"name": "已存在的元素", "locator_type": "css", "locator": "#c"},
        {"name": "墓碑元素", "locator_type": "css", "locator": "#c"},
        dict(one), dict(one),
    ])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["conflict_count"] == 2 and j["new_count"] == 2
    live_it, tomb_it, dup1, dup2 = j["items"]
    assert live_it["exists"] is True and live_it["exists_recycled"] is False
    assert live_it["target_name"] == "已存在的元素 (导入)"
    # 墓碑占名的另一侧：撞的是墓碑时话说清楚（那条只是被回收了，处理动作完全不同）
    assert tomb_it["exists"] is True and tomb_it["exists_recycled"] is True
    assert tomb_it["target_name"] == "墓碑元素 (导入)"
    assert dup1["target_name"] == "文件内重名" and dup2["target_name"] == "文件内重名 (导入)", \
        "同一份文件里的两条同名也必须在批内互让，否则第二条撞唯一键"
    # 自动改名不许顶掉行号：index 是文件行号，前端逐行标红读它。
    assert [x["index"] for x in j["items"]] == [0, 1, 2, 3], \
        "改名的那几条行号必须还是自己的行号：" + str([(x["index"], x["target_name"]) for x in j["items"]])
    assert await _count(conn, pid) == 2, "预览只说会怎么改名，不改任何东西"


async def test_import_commit_writes_new_rows_and_names_the_changes(client, conn, make_user) -> None:
    """⑤ 契约 4/5/6：提交真的做了预览说的那几件事，且生成的是新 id；同一份文件再灌一次
    靠后缀区分，不覆盖第一次导入的副本。

    预览是**建议**、提交才是**事实**：这一条把两段的结论对上——预览说会改名/清空归属的，
    提交后必须落库成那个样子并在 `renamed` / `cleared_modules` 里逐条点名（不是静默改写）。
    """
    _, h = await make_user("p01e", admin=True)
    pid = await _proj(client, h, "P01提交")
    mid = await _mod(client, conn, h, pid, "结算域")
    await _el(client, conn, h, pid, "重名的元素")
    elements = [
        {"name": "重名的元素", "locator_type": "css", "locator": "#d"},
        {"name": "归属要清空的元素", "locator_type": "css", "locator": "#e",
         "module_id": "ghost-module"},
        # 本项目里真实存在的模块：用来证明「清空」判的是归属，而不是「项目里一个模块都没有」
        {"name": "配过模块的元素", "locator_type": "css", "locator": "#f", "module_id": mid,
         "comment": "备注要原样带过去"},
    ]
    prev = (await _preview(client, conn, h, pid, elements)).json()
    assert [x["target_name"] for x in prev["items"]] == [
        "重名的元素 (导入)", "归属要清空的元素", "配过模块的元素"]
    assert prev["items"][1]["module_cleared"] is True
    assert prev["items"][2]["module_cleared"] is False, \
        "存在就不该被清：否则这条门是在清所有东西，不是在验归属"

    r = await _commit(client, conn, h, pid, elements)
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["imported"] == 3 and len(j["element_ids"]) == 3 and len(set(j["element_ids"])) == 3
    assert "ghost" not in str(j["element_ids"]), "导入生成新 id，不沿用文件里的任何东西"
    assert sorted(j["names"]) == sorted(["重名的元素 (导入)", "归属要清空的元素", "配过模块的元素"])
    assert j["renamed"] == [{"from": "重名的元素", "to": "重名的元素 (导入)"}], "改名必须点名"
    assert j["cleared_modules"] == ["归属要清空的元素"]
    assert "ok" not in j, "摆一个恒为 True 的 ok 只会换来前端一条永远走不到的分支"

    got = (await client.get(_BASE + "/ui-elements/" + j["element_ids"][0],
                            params={"project_id": pid}, headers=h)).json()
    assert got["name"] == "重名的元素 (导入)" and got["locator"] == "#d"
    assert got["module_id"] is None, "归属被清空的元素落到未分类"
    kept = (await client.get(_BASE + "/ui-elements/" + j["element_ids"][2],
                             params={"project_id": pid}, headers=h)).json()
    assert kept["module_id"] == mid and kept["comment"] == "备注要原样带过去", \
        "存在就不该被清，备注也不该被导入改写"

    # 同一份文件再灌一次：三条全部撞名 → 全部自动改名，不覆盖第一次导入的那三条。
    # 「重名的元素」第二次落到 (导入) 2：后缀是往后找下一个可用位，不是覆盖已有副本。
    again = await _commit(client, conn, h, pid, elements)
    assert again.status_code == 201, again.text
    assert again.json()["imported"] == 3
    assert sorted(again.json()["names"]) == sorted([
        "重名的元素 (导入) 2", "归属要清空的元素 (导入)", "配过模块的元素 (导入)"]), \
        "同一份文件灌两次是常态：靠后缀区分，而不是整批失败或覆盖：" + str(again.json()["names"])
    assert len(again.json()["renamed"]) == 3
    assert await _count(conn, pid, "重名的元素") == 1, "原有的那条不许被导入改掉"
    assert await _count(conn, pid, "重名的元素 (导入)") == 1, "第一次导入的副本也不许被第二次改掉"
    assert await _count(conn, pid) == 7, "库里 = 原有 1 条 + 两次各 3 条，一条不多：" \
        + str(await _count(conn, pid))


async def test_whole_batch_landing_point_is_applied_then_can_say_unfiled(client, conn, make_user) -> None:
    """⑥ 契约 5：顶层 `module_id` + `module_set` 是整批落点，先换落点**再**验存在性。

    三态与 UiCaseImportIn 逐字同一条：声明位 + 真 id（换落点）/ 声明位 + null（落到未分类）/
    不发（按文件里写的落）。这条补「声明位 + null」那一档：`None` 本来就是「不发」，所以
    「清空归属」不能也长成 `module_id=null` —— 两句话共用一个形状，界面就只能实现其中一句。
    """
    _, h = await make_user("p01f", admin=True)
    pid = await _proj(client, h, "P01落点")
    mid = await _mod(client, conn, h, pid, "落地模块")
    old_mid = await _mod(client, conn, h, pid, "文件里写的旧模块")
    elements = [{"name": "落点覆盖甲", "locator_type": "css", "locator": "#g", "module_id": old_mid},
                {"name": "落点覆盖乙", "locator_type": "css", "locator": "#h"}]

    ok = await _commit(client, conn, h, pid, elements, module_id=mid, module_set=True)
    assert ok.status_code == 201, ok.text
    for eid in ok.json()["element_ids"]:
        got = (await client.get(_BASE + f"/ui-elements/{eid}",
                                params={"project_id": pid}, headers=h)).json()
        assert got["module_id"] == mid, "整批落点赢过文件里写的归属（用户在下拉框里选的就是他想要的）"
    assert ok.json()["cleared_modules"] == [], "文件里的旧模块本来就存在，被覆盖不算「清空」"

    # 声明位 + null = 落到未分类（文件里明明写了模块，也必须被声明位压过去）。
    pv = await _preview(client, conn, h, pid, elements, module_set=True)
    assert pv.status_code == 200, pv.text
    unfiled = await _commit(client, conn, h, pid, elements, module_set=True)
    assert unfiled.status_code == 201, unfiled.text
    got_u = (await client.get(_BASE + "/ui-elements/" + unfiled.json()["element_ids"][0],
                              params={"project_id": pid}, headers=h)).json()
    assert got_u["module_id"] is None, "声明位 + 不发 module_id = 落到未分类，赢过文件里写的模块"

    # 反面对照：没有声明位时 null 仍等于「不发」，文件里的归属必须原样保留。
    # 少了这一条对照，「一律按 null 清空」也能让上面几行变绿，而那会静默改掉老调用方的语义。
    keep = await _commit(client, conn, h, pid, elements, module_id=None)
    assert keep.status_code == 201, keep.text
    kept = (await client.get(_BASE + "/ui-elements/" + keep.json()["element_ids"][0],
                             params={"project_id": pid}, headers=h)).json()
    assert kept["module_id"] == old_mid, "无声明位的 null 仍是「按文件里写的落」——那是本端点既有的默认档"
    assert keep.json()["cleared_modules"] == []


async def test_export_is_read_perm_but_import_needs_create(client, conn, make_user) -> None:
    """⑦ 契约 7：只读角色导得出、预览与提交都 403，且 `details.perm` 点名缺哪一位。

    预览走 `ui:element:create` 而不是 `:read`（G01 口径，与 ui_case_import_preview 同）：
    吃一个导入文件本身就是「打算建东西」的动作，位与提交同尺才不会「能预览但不能导入」。
    不接归档门/配额门同样在这里钉：预览不落新行，问了就是把一道只读浏览挡在 403 后面。
    """
    boss, hb = await make_user("p01g", admin=True)
    pid = await _proj(client, hb, "P01权限")
    await _el(client, conn, hb, pid, "只读要导出的元素")
    ro, hro = await make_user("p01gro")
    await _member(client, conn, hb, pid, ro.id, "READONLY")

    r = await _export(client, conn, hro, pid)
    assert r.status_code == 200 and r.json()["exported"] == 1, r.text

    one = {"name": "只读想导入", "locator_type": "css", "locator": "#i"}
    p = await _preview(client, conn, hro, pid, [dict(one)])
    assert p.status_code == 403, p.text
    assert p.json()["details"]["perm"] == "ui:element:create"
    c = await _commit(client, conn, hro, pid, [dict(one)])
    assert c.status_code == 403, c.text
    assert c.json()["details"]["perm"] == "ui:element:create"
    assert await _count(conn, pid, "只读想导入") == 0, "被权限拦下的两次不许留下行"

    # 归档项目：导出（读）照旧给，提交（写）403。这是 ensure_project_writable 在这里的真作用。
    # 归档标记本身也要落到自己的事务：否则后面那次预期 403 的 rollback 会把它一起撤掉。
    arch = await client.patch(_BASE + f"/projects/{pid}", json={"archived": True}, headers=hb)
    assert arch.status_code == 200, arch.text
    await conn.commit()
    assert (await _export(client, conn, hb, pid)).status_code == 200, "归档不让读消失"
    w = await _commit(client, conn, hb, pid, [{"name": "归档后想导入", "locator_type": "css", "locator": "#j"}])
    assert w.status_code == 403, w.text
    assert w.json()["code"] == "project_archived"
    assert await _count(conn, pid, "归档后想导入") == 0
