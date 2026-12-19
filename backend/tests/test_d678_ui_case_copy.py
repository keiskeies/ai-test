"""D678 刀：UI 用例复制（单条 + 批量）。

钉的契约（逐条对应 case_services.ui_case_copy / ui_case_batch_copy / _clone_case）：

1. **命令序列整条带走**，且是深拷贝：副本改一步不许牵动源。这条与 D670
   「接口定义复制不带用例」是**相反**的结论，不是没抄到位——UI 用例的 steps 就是它自己的
   全部内容，不带 steps 的复制产出空用例，而空用例连保存门都过不了
   （`empty_steps` 422：零步跑起来「全绿」是假绿），见 schemas.UiCaseCopyIn 的类注释。
2. **不随抄的是源那一行的历史与身份**：`last_run_at` / `last_run_status`（抄过去等于宣称
   副本跑过一次并给出了结论）、`owner_id`（谁复制谁负责）、`sort`（0 = 排到手序列末尾）。
   列表页「最近结果只记正式执行」那句口径就是靠这三列不被抄袭才说得出真话。
3. **副本重过创建期两道门**：源里若藏着历史遗留的坏命令，复制不许把它繁殖成第二行。
4. **默认名「源名 - 副本」**，可显式改名；纯空白 422；重名 409（回收站占位换文案）。
5. **落点三态**（`module_set` 声明位，与 D670 `ApiDefCopyIn` 同一条裁定）：不声明=跟随源模块；
   声明+给 id=落到该模块；声明+给 null=落到未分类；不存在的模块 404 **且零新行**；
   落点判定早于重名判定。
6. **回收站的源复制不出来**：单条 404；批量 404 且 `details.case_ids` 点名、**整批一条不写**
   （不存在 / 已回收 / 跨项目 / 别人的私有，同码同文案，不向别处确认存在性）。
7. **批量的两条专属裁定**（判据抄 D257 scenario_batch_copy）：重复 id **去重保序**而不是 422
   （复制重复一次会多出一条资产，去重才是「他勾的是这一条」的正确解释）；
   默认名撞车**自动加数字后缀**而不是整批 409，但显式给了 `name` 时只允许勾一条。
8. **权限**：走 `ui:case:create`（不新造 `:copy` 位，R158 要求写权限尾在 web 词表在册）；
   只读角色 403，`details.perm` 是契约字段；别人的私有用例 404。

harness 形状（不是被测行为，别按它改代码）：本目录一整场测试共用**一个** AsyncSession，绑在
`conn` 的外层事务上（conftest.py:234）。app 在请求结尾打的 `commit()` 因此只是**挂在**那个外层
事务里的提交，而某条**失败**请求在 `core/service.py` 的异常分支里 `db.rollback()`，退的就是那个
共用事务——同一测试里前面请求「已提交」的写会被整体撤回（建出的行消失、回收掉的行复活）。
生产每请求各自开会话（core/db.py:87），没有这形状。

对策写在下面的写类夹具里：**成功请求之后立刻 `conn.commit()`**，把已发生的写落到自己的事务，
之后任何失败请求的 rollback 都撤不回它。这一步必须在失败请求**之前**做（rollback 之后已经晚了，
被撤的行回不来），所以把它收进夹具而不是散在各测试里手写——手写漏一处就是一条假红。
方向是**假红**（把 harness 的撤回读成「零写没守住」或「级联漏了」），不是假绿：commit 既不凭空
造行也不藏行，只是把「已确认的过去」与「这一次动作的后果」切开，故不放宽任何断言。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import text

_BASE = "/api/v1"


async def _settled(conn, r):
    """成功请求之后把它的写落到自己的事务；失败请求原样返回（app 已自行 rollback）。"""
    if r.status_code < 300:
        await conn.commit()
    return r


async def _proj(client, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, conn, h: dict, pid: str, uid: str, role: str) -> None:
    """同 d679：set_member 自行 commit 后在共用 session 留活动事务，不能再裸 conn.commit()。"""
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _mod(client, conn, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _el(client, conn, h: dict, pid: str, name: str = "登录按钮") -> str:
    r = await client.post(_BASE + "/ui-elements",
                          json={"project_id": pid, "name": name,
                                "locator_type": "css", "locator": "#submit"}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()["id"]


async def _mk(client, conn, h: dict, pid: str, name: str, **kw: Any) -> dict:
    """建一条用例。默认 steps 是**不引用元素库**的两步合法序列（点击走就地定位），
    这样复制的夹具不会被元素可见性牵连；要测引用时调用方自己传 steps。"""
    steps = kw.pop("steps", None) or [
        {"id": "open1", "type": "open", "input": "/ui/login"},
        {"id": "clk1", "type": "click",
         "inline_locator": {"type": "css", "value": "#go"}},
    ]
    body: dict[str, Any] = {"project_id": pid, "name": name, "steps": steps, **kw}
    r = await _settled(conn, await client.post(_BASE + "/ui-cases", json=body, headers=h))
    assert r.status_code == 201, r.text
    return r.json()


async def _get(client, h: dict, pid: str, cid: str):
    return await client.get(_BASE + f"/ui-cases/{cid}", params={"project_id": pid}, headers=h)


async def _patch(client, conn, h: dict, pid: str, cid: str, **body: Any):
    return await _settled(conn, await client.patch(_BASE + f"/ui-cases/{cid}",
                                                   json={"project_id": pid, **body}, headers=h))


async def _copy(client, conn, h: dict, pid: str, cid: str, **kw: Any):
    return await _settled(conn, await client.post(_BASE + f"/ui-cases/{cid}/copy",
                                                  json={"project_id": pid, **kw}, headers=h))


async def _batch_copy(client, conn, h: dict, pid: str, ids: list[str], **kw: Any):
    return await _settled(conn, await client.post(_BASE + "/ui-cases/batch-copy",
                                                  json={"project_id": pid, "case_ids": ids, **kw},
                                                  headers=h))


async def _recycle(client, conn, h: dict, pid: str, cid: str) -> None:
    """把用例放进回收站。**必须**落一次事务：这是「前置删除」，不落的话后面任何失败请求的
    rollback 都会把它撤回，表现成「删掉的行又回来了」（今天 D675 就是被这个形状红了半天）。"""
    r = await client.post(_BASE + f"/ui-cases/{cid}/delete", headers=h, json={"project_id": pid})
    assert r.status_code == 200, r.text
    await conn.commit()


async def _names(conn, pid: str) -> list[str]:
    """直查库取全名（含回收站墓碑）：断「零新行」不能靠列表——列表有可见性/回收/排序三层
    筛子，拿它断言会把筛子的行为误读成复制的行为。"""
    return sorted((await conn.execute(
        text("SELECT name FROM ui_case WHERE project_id=:p"), {"p": pid})).scalars())


async def _count(conn, pid: str, name: str | None = None) -> int:
    if name is None:
        return int((await conn.execute(
            text("SELECT COUNT(*) FROM ui_case WHERE project_id=:p"),
            {"p": pid})).scalar_one())
    return int((await conn.execute(
        text("SELECT COUNT(*) FROM ui_case WHERE project_id=:p AND name=:n"),
        {"p": pid, "n": name})).scalar_one())


async def test_copy_carries_whole_command_sequence(client, conn, make_user) -> None:
    """① 契约 1/2：内容随抄、身份与历史不随抄，且 steps 是深拷贝。

    这条要防的两种坏实现：漏抄 steps（副本是空用例，界面提示「复制成功」而 step_count=0）；
    浅拷贝 steps（副本改一步把源也改了，两条用例从此绑死在一起）。
    """
    u, h = await make_user("d678a", admin=True)
    pid = await _proj(client, h, "D678携带")
    eid = await _el(client, conn, h, pid)
    src = await _mk(client, conn, h, pid, "登录成功",
                    steps=[{"id": "open1", "type": "open", "input": "/ui/login"},
                           {"id": "in1", "type": "input", "element_id": eid, "input": "admin",
                            "timeout_ms": 8000},
                           {"id": "in2", "type": "input",
                            "inline_locator": {"type": "xpath", "value": "//input[@name='p']"},
                            "input": "secret"},
                           {"id": "as1", "type": "assert_text", "element_id": eid,
                            "input": "欢迎", "optional": True}],
                    priority="P1", enabled=False, variables={"acct": "a1"}, browser="chrome",
                    performance_mode=True, project_public=False)

    r = await _copy(client, conn, h, pid, src["id"])
    assert r.status_code == 201, r.text
    cp = r.json()

    assert cp["id"] != src["id"]
    assert cp["name"] == "登录成功 - 副本"
    assert cp["steps"] == src["steps"], "命令序列必须逐字段带走（嵌套 inline_locator / optional 都在）"
    assert cp["step_count"] == src["step_count"] == 4
    assert cp["priority"] == "P1" and cp["enabled"] is False
    assert cp["variables"] == {"acct": "a1"}, "场景变量也要带走（执行器 render 吃的就是这份 dict）"
    assert cp["browser"] == "chrome" and cp["performance_mode"] is True
    assert cp["project_public"] is False, "私有用例复制出公开的一份 = 复制动作没被授权过的可见性变更"
    assert cp["owner_id"] == u.id, "谁复制谁负责，同新建默认责任人"
    assert cp["last_run_at"] is None and cp["last_run_status"] is None, \
        "抄执行历史等于宣称副本跑过一次并给出了结论"
    # sort 不在 UiCaseOut 上（列表按 sort_key 排、不把这一列回给前端），所以只能直查库
    got_sort = (await conn.execute(
        text("SELECT sort FROM ui_case WHERE id=:i"), {"i": cp["id"]})).scalar_one()
    assert got_sort == 0, "sort=0 = 排到手排序列末尾（shared/reorder.sort_key），不许插进用户排好的序列"

    # 深拷贝验证：改副本第二步，源必须一个字不动
    new_steps = [dict(s) for s in src["steps"]]
    new_steps[1]["input"] = "changed"
    patched = await _patch(client, conn, h, pid, cp["id"], steps_set=True, steps=new_steps)
    assert patched.status_code == 200, patched.text
    src_again = (await _get(client, h, pid, src["id"])).json()
    assert src_again["steps"][1]["input"] == "admin", "副本改了输入框的值，不许把源也改了"
    assert (await _get(client, h, pid, cp["id"])).json()["steps"][1]["input"] == "changed"


async def test_copy_name_default_blank_and_conflict(client, conn, make_user) -> None:
    """② 契约 4：默认名、纯空白 422、重名 409（含回收站墓碑换文案）。"""
    _, h = await make_user("d678b", admin=True)
    pid = await _proj(client, h, "D678名")
    src = await _mk(client, conn, h, pid, "下单流程")

    ok = await _copy(client, conn, h, pid, src["id"], name="下单流程V2")
    assert ok.status_code == 201, ok.text
    assert ok.json()["name"] == "下单流程V2"

    first = await _copy(client, conn, h, pid, src["id"])
    assert first.status_code == 201, first.text
    assert first.json()["name"] == "下单流程 - 副本"
    second = await _copy(client, conn, h, pid, src["id"])
    assert second.status_code == 409, second.text
    assert second.json()["code"] == "conflict", "重名冲突全库都是 conflict，不新造码（同 _name_dup）"
    assert second.json()["details"]["name_exists"] is True

    # 纯空白：用户确实改了名，只是改成一串看不见字的字符。落库会得到一列画不出名字的资产，
    # 静默退回默认名则是替他改口——两条都不许，所以 422。
    blank = await _copy(client, conn, h, pid, src["id"], name="   ")
    assert blank.status_code == 422, blank.text
    assert blank.json()["details"]["name"] == "   "
    assert await _count(conn, pid, "下单流程 - 副本") == 1, "422 那次不许悄悄用默认名落一行"

    # 撞回收站墓碑：另一句话（先恢复它/彻底删除它），与「名字已存在」不是同一个处理动作
    gone = await _mk(client, conn, h, pid, "占位用例")
    await _recycle(client, conn, h, pid, gone["id"])
    r = await _copy(client, conn, h, pid, src["id"], name="占位用例")
    assert r.status_code == 409, r.text
    assert r.json()["details"]["recycled"] is True
    assert "回收站" in r.json()["message"]
    assert await _count(conn, pid, "占位用例") == 1, "墓碑自己那行之外不许多出一行"


async def test_copy_target_module_states(client, conn, make_user) -> None:
    """③ 契约 5：落点三态（`module_set` 声明位）+ 悬空落点 404 零行 + 落点判定早于重名判定。

    第三态是 D670 补过的 bug 形状：少了声明位时发 null 会被读成「跟随源」，于是左树那个
    「未分类」节点（`UiCaseListIn.unfiled_only`）在复制弹窗里物理上选不出来。
    """
    _, h = await make_user("d678c", admin=True)
    pid = await _proj(client, h, "D678模块")
    mid = await _mod(client, conn, h, pid, "交易域")
    src = await _mk(client, conn, h, pid, "要换模块的用例")
    assert src["module_id"] is None
    inside = await _mk(client, conn, h, pid, "域内用例", module_id=mid)

    # 不声明 = 跟随源（源在域内 → 副本也在域内；这一支压根不看 module_id）
    follow = await _copy(client, conn, h, pid, inside["id"], name="跟着源")
    assert follow.status_code == 201, follow.text
    assert follow.json()["module_id"] == mid, "不声明时必须跟着源走，而不是默默落未分类"
    follow2 = await _copy(client, conn, h, pid, src["id"], name="跟着根")
    assert follow2.status_code == 201, follow2.text
    assert follow2.json()["module_id"] is None

    # 声明 + 给 id = 落到该模块
    moved = await _copy(client, conn, h, pid, src["id"], name="搬走的",
                        module_id=mid, module_set=True)
    assert moved.status_code == 201, moved.text
    assert moved.json()["module_id"] == mid

    # 声明 + 给 null = 落未分类
    unfiled = await _copy(client, conn, h, pid, inside["id"], name="归零的",
                          module_id=None, module_set=True)
    assert unfiled.status_code == 201, unfiled.text
    assert unfiled.json()["module_id"] is None, "声明 + null 必须落未分类，不许留在源模块"

    dangling = await _copy(client, conn, h, pid, src["id"], name="悬空",
                           module_id="no-such-module", module_set=True)
    assert dangling.status_code == 404, dangling.text
    assert dangling.json()["details"]["module_id"] == "no-such-module"
    both = await _copy(client, conn, h, pid, src["id"], name="跟着根",
                       module_id="no-such-module", module_set=True)
    assert both.status_code == 404, "两个都该撞时先答落点（409 会把人支去改一个没用的名字）：" + both.text
    assert await _count(conn, pid, "悬空") == 0, \
        "不许产出「模块树画不出来、按模块筛选又筛不到」的悬空副本"
    assert await _count(conn, pid, "跟着根") == 1, "落点 404 的那次不许退化成默认落点偷偷落一行"


async def test_copy_recycled_source_and_cross_project(client, conn, make_user) -> None:
    """④ 契约 6：回收站的源复制不出来；跨项目的 id 与「不存在」同码同文案。"""
    _, hb = await make_user("d678d", admin=True)
    pid = await _proj(client, hb, "D678回收")
    src = await _mk(client, conn, hb, pid, "要回收的用例")
    await _recycle(client, conn, hb, pid, src["id"])

    r = await _copy(client, conn, hb, pid, src["id"])
    assert r.status_code == 404, r.text
    assert "回收站" in r.json()["message"], "从回收站复制=绕过恢复那条路的重名检查，要说清为什么不给"
    assert await _count(conn, pid, "要回收的用例 - 副本") == 0

    pid2 = await _proj(client, hb, "D678别项目")
    r2 = await _copy(client, conn, hb, pid2, src["id"])
    assert r2.status_code == 404, r2.text
    assert "回收站" not in r2.json()["message"], \
        "跨项目不泄露「它在别的项目里、且在回收站」——与不存在同文案"
    assert await _count(conn, pid2, "要回收的用例 - 副本") == 0


async def test_copy_rejects_case_that_could_not_be_created(client, conn, make_user) -> None:
    """⑤ 契约 3：复制是创建路径，创建路径不许绕过保存门。

    夹具用裸 SQL 造一行「今天存不进来」的用例（第 2 步缺定位器），模拟历史遗留或直接改库。
    复制必须照样 422，而不是把坏命令繁殖成第二行——否则「这条用例存不进来」多出一条侧门。
    """
    _, h = await make_user("d678e", admin=True)
    pid = await _proj(client, h, "D678门")
    good = await _mk(client, conn, h, pid, "好用例")
    await conn.execute(text(
        "INSERT INTO ui_case (id, project_id, name, sort, priority, enabled, steps, "
        "project_public, status, step_count, performance_mode, created_at, updated_at) "
        "VALUES (:id,:p,:n,0,'P2',1,CAST(:s AS JSON),1,'normal',2,0,NOW(),NOW())"),
        {"id": "d678-bad-steps", "p": pid, "n": "历史坏用例",
         "s": '[{"id":"open1","type":"open","input":"/ui/login"},{"id":"clk1","type":"click"}]'})
    # 夹具自建的行必须自己提交：app 的 session 与这里的 conn 是同一个，但下一个失败请求的
    # rollback 会把没落到自己事务的这行一起带走，红起来长得像「复制的 404 不对」。
    await conn.commit()
    assert await _count(conn, pid, "历史坏用例") == 1

    # 夹具自验：这行内容今天确实存不进来，否则本条测不到门
    same = await client.post(_BASE + "/ui-cases", headers=h, json={
        "project_id": pid, "name": "同样的内容新建",
        "steps": [{"id": "open1", "type": "open", "input": "/ui/login"},
                  {"id": "clk1", "type": "click"}]})
    assert same.status_code == 422, "夹具失效：这份 steps 今天存得进来：" + same.text

    r = await _copy(client, conn, h, pid, "d678-bad-steps")
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "validation_error"
    assert await _count(conn, pid, "历史坏用例 - 副本") == 0

    ok = await _copy(client, conn, h, pid, good["id"])
    assert ok.status_code == 201, "上一次 422 不许把事务搞坏：" + ok.text


async def test_batch_copy_carries_steps_and_dedupes_ids(client, conn, make_user) -> None:
    """⑥ 契约 7 前半：批量整条带走 + 重复 id 去重保序（不是 422）。

    与本页 batch-move / batch-delete 的「重复 id → 422」刻意相反：那两个动作重复一次不改变
    结果，复制重复一次会多出一条资产——去重才是「他勾的是这一条」的正确解释
    （判据同 functional_case_batch_copy）。`case_ids` 回执按**去重后的请求顺序**，
    前端才敢把回执逐行贴回勾选清单。
    """
    _, h = await make_user("d678f", admin=True)
    pid = await _proj(client, h, "D678批量")
    m = await _mod(client, conn, h, pid, "结算域")
    a = await _mk(client, conn, h, pid, "批量甲",
                  steps=[{"id": "open1", "type": "open", "input": "/ui/a"}], module_id=m)
    b = await _mk(client, conn, h, pid, "批量乙", priority="P0")

    r = await _batch_copy(client, conn, h, pid, [b["id"], a["id"], b["id"]])
    assert r.status_code == 201, r.text
    j = r.json()
    assert j["copied"] == 2, "重复勾选的那条只长一份：" + str(j)
    assert len(set(j["case_ids"])) == 2
    cp_b, cp_a = j["case_ids"]
    got_b = (await _get(client, h, pid, cp_b)).json()
    got_a = (await _get(client, h, pid, cp_a)).json()
    assert got_b["name"] == "批量乙 - 副本" and got_b["priority"] == "P0", \
        "回执顺序 = 去重后的请求顺序，不是数据库返回顺序"
    assert got_a["name"] == "批量甲 - 副本"
    assert got_a["steps"] == [{"id": "open1", "type": "open", "input": "/ui/a"}], "批量也整条带走"
    assert got_a["module_id"] == m, "未声明 module_set = 各副本留在源自己的模块"

    # 集合 + 条数两条一起断：不断顺序（中文名按码位排，'乙' < '甲'，拿顺序当结论是给自己
    # 埋一条与功能无关的红），但「一条不多」这件事必须由总数兜住。
    got_names = await _names(conn, pid)
    assert set(got_names) == {"批量甲", "批量乙", "批量甲 - 副本", "批量乙 - 副本"}
    assert len(got_names) == 4, "库里就该是这四行，一条不多：" + str(got_names)


async def test_batch_copy_default_names_get_numeric_suffix(client, conn, make_user) -> None:
    """⑦ 契约 7 后半：默认名撞车自动找下一个可用后缀，而不是整批 409。

    勾 20 条里有一条撞名就整批失败不可接受——「副本」这名字本来就是机器起的。
    改名是**点名**的（详情里读得到最终名），不是静默改名，也不许动已有那行。
    """
    _, h = await make_user("d678g", admin=True)
    pid = await _proj(client, h, "D678后缀")
    a = await _mk(client, conn, h, pid, "同一名字撞两次")
    await _copy(client, conn, h, pid, a["id"])  # 先手占掉「…- 副本」，批量复制只能找到 2
    assert await _count(conn, pid, "同一名字撞两次 - 副本") == 1

    r = await _batch_copy(client, conn, h, pid, [a["id"]])
    assert r.status_code == 201, r.text
    new = (await _get(client, h, pid, r.json()["case_ids"][0])).json()
    assert new["name"] == "同一名字撞两次 - 副本 2", \
        "找下一个可用后缀，而不是覆盖、也不是整批失败：" + str(new["name"])
    assert await _count(conn, pid, "同一名字撞两次 - 副本") == 1, "自动改名不许动到已有的那一条"


async def test_batch_copy_name_only_for_single_selection(client, conn, make_user) -> None:
    """⑧ 用户显式给了 name：只允许勾一条，且撞名照样 409、空白照样 422。

    批量共用一个名字必然撞 uq_ui_case_project_name；与其在落库时撞唯一键报一个不点名的错，
    不如在门口说清楚。显式名不许被自动加后缀——那等于替他改口。
    """
    _, h = await make_user("d678h", admin=True)
    pid = await _proj(client, h, "D678显式名")
    a = await _mk(client, conn, h, pid, "甲")
    b = await _mk(client, conn, h, pid, "乙")

    two = await _batch_copy(client, conn, h, pid, [a["id"], b["id"]], name="统一新名")
    assert two.status_code == 422, two.text
    assert two.json()["details"]["case_ids"] == [a["id"], b["id"]]
    assert await _count(conn, pid, "统一新名") == 0

    ok = await _batch_copy(client, conn, h, pid, [a["id"]], name="就这一条")
    assert ok.status_code == 201, ok.text
    assert await _count(conn, pid, "就这一条") == 1

    dup = await _batch_copy(client, conn, h, pid, [b["id"]], name="就这一条")
    assert dup.status_code == 409, dup.text
    assert dup.json()["details"]["name_exists"] is True
    assert await _count(conn, pid, "就这一条") == 1, "显式名撞车时不许退化成加后缀"

    blank = await _batch_copy(client, conn, h, pid, [b["id"]], name="  ")
    assert blank.status_code == 422, blank.text
    assert await _count(conn, pid, "乙 - 副本") == 0, "422 的那次不许改用默认名落一行"
    assert await _count(conn, pid, "就这一条") == 1, "两次失败都不许动已有那行"


async def test_batch_copy_missing_or_recycled_writes_nothing(client, conn, make_user) -> None:
    """⑨ 契约 6 后半：任一 id 不在「本项目的正常且可见」集合 → 404 且整批一条不写。

    半批复制回来 201 是最坏的形状：用户以为整组都复制好了。`details.case_ids` 必须点名是哪
    几条，否则人只能一条条试。跨项目与不存在同码同文案（不确认别项目的存在性）。
    """
    _, hb = await make_user("d678i", admin=True)
    pid = await _proj(client, hb, "D678整批")
    a = await _mk(client, conn, hb, pid, "健康的一条")
    b = await _mk(client, conn, hb, pid, "被回收的一条")
    await _recycle(client, conn, hb, pid, b["id"])
    assert await _count(conn, pid, "健康的一条") == 1, "夹具自验：健康的那条得真的在库里"

    r = await _batch_copy(client, conn, hb, pid, [a["id"], b["id"], "ghost-id"])
    assert r.status_code == 404, r.text
    assert r.json()["details"]["case_ids"] == [b["id"], "ghost-id"], \
        "点名 = 请求顺序里那几条有问题的（健康的那条不在名单里），前端才知道要处理谁"
    assert r.json()["message"] == "用例不存在", "已回收/不存在/跨项目同一句话，不泄露别处的存在性"
    assert await _count(conn, pid, "健康的一条 - 副本") == 0, "整批一条不写"
    assert await _count(conn, pid, "被回收的一条 - 副本") == 0

    pid2 = await _proj(client, hb, "D678跨项目")
    r2 = await _batch_copy(client, conn, hb, pid2, [a["id"]])
    assert r2.status_code == 404, r2.text
    assert r2.json()["details"]["case_ids"] == [a["id"]]
    assert await _count(conn, pid2, "健康的一条 - 副本") == 0


async def test_batch_copy_module_set_sentinel_three_states(client, conn, make_user) -> None:
    """⑩ 批量的 `module_set` 三态（缺省跟随源 / 声明+id 落到该模块 / 声明+null 落未分类）。

    单条复制的同一件事见 ③：两处的形状必须一致，否则前端要为单条和批量各写一份 payload。
    """
    _, h = await make_user("d678j", admin=True)
    pid = await _proj(client, h, "D678哨兵")
    m = await _mod(client, conn, h, pid, "风控域")
    src = await _mk(client, conn, h, pid, "根层用例")
    inside = await _mk(client, conn, h, pid, "域内用例", module_id=m)
    solo = await _mk(client, conn, h, pid, "只用于悬空测试")

    to_mod = await _batch_copy(client, conn, h, pid, [src["id"], inside["id"]],
                               module_id=m, module_set=True)
    assert to_mod.status_code == 201, to_mod.text
    # await 不能写在生成器表达式里（那会造出 async_generator，all() 直接 TypeError），
    # 所以先把两条副本取回来再判。
    landed = [(await _get(client, h, pid, x)).json()["module_id"] for x in to_mod.json()["case_ids"]]
    assert landed == [m, m], "声明后两条都落到指定模块，且副本顺序 = 请求顺序"

    # 声明 + null = 整批落未分类（少声明位时这一发会被读成「跟随源」，动作发不出去）
    to_none = await _batch_copy(client, conn, h, pid, [inside["id"]],
                                module_id=None, module_set=True)
    assert to_none.status_code == 201, to_none.text
    assert (await _get(client, h, pid, to_none.json()["case_ids"][0])).json()["module_id"] is None

    # 不声明 = 各留原模块（一条在根、一条在域内，副本应各自跟随）
    follow = await _batch_copy(client, conn, h, pid, [src["id"], inside["id"]])
    assert follow.status_code == 201, follow.text
    followed = [(await _get(client, h, pid, x)).json()["module_id"] for x in follow.json()["case_ids"]]
    assert followed == [None, m], "不声明时两条各自跟随源，而不是被统一搬到某一处"

    bad = await _batch_copy(client, conn, h, pid, [solo["id"]],
                            module_id="no-such-module", module_set=True)
    assert bad.status_code == 404, bad.text
    assert await _count(conn, pid, "只用于悬空测试 - 副本") == 0


async def test_readonly_and_private_cannot_copy(client, conn, make_user) -> None:
    """⑪ 契约 8：权限走 `ui:case:create`；只读角色 403；别人的私有用例 404、自己的私有随源。

    权限位复用 `:create` 而不新造 `:copy`：R158 要求每个后端写权限尾都在
    `web/src/auth/perms.ts` 的 WRITE_TAIL 在册，新造一位要连着动前端词表与角色模板，
    而「能建用例就能复制用例」本来就没有第二种读法。
    """
    boss, hb = await make_user("d678k", admin=True)
    pid = await _proj(client, hb, "D678权限")
    peer, hp = await make_user("d678kpeer")
    await _member(client, conn, hb, pid, peer.id, "MEMBER")
    stranger, hs = await make_user("d678kstranger")
    await _member(client, conn, hb, pid, stranger.id, "MEMBER")
    visible = await _mk(client, conn, hb, pid, "公开用例")
    mine = await _mk(client, conn, hp, pid, "我的私有用例", project_public=False)

    # 只读角色：单条与批量都 403，且 details.perm 点名缺哪一位（契约字段）
    for tag, (path, body) in enumerate((
        (f"/ui-cases/{visible['id']}/copy", {"project_id": pid, "case_id": visible["id"]}),
        ("/ui-cases/batch-copy", {"project_id": pid, "case_ids": [visible["id"]]}),
    )):
        ro, hro = await make_user(f"d678kro{tag}")
        await _member(client, conn, hb, pid, ro.id, "READONLY")
        assert (await _get(client, hro, pid, visible["id"])).status_code == 200, "读得到才谈得上被拒"
        r = await client.post(_BASE + path, json=body, headers=hro)
        assert r.status_code == 403, f"{path} 只读角色应 403：{r.text}"
        assert r.json()["details"]["perm"] == "ui:case:create"
    assert await _count(conn, pid, "公开用例 - 副本") == 0, "被权限拦下的两次不许留下行"

    ok = await _copy(client, conn, hp, pid, visible["id"])
    assert ok.status_code == 201, ok.text
    assert await _count(conn, pid, "公开用例 - 副本") == 1, "夹具自验：MEMBER 复制公开用例该成功"
    # 别人的私有用例复制不出来——用的是**普通成员**而不是系统管理员：
    # `visible_clause` 对项目管理员恒真（shared/visibility._is_project_admin），
    # 拿管理员当「看不见的人」测不出可见性这条腿。
    other = await _copy(client, conn, hs, pid, mine["id"])
    assert other.status_code == 404, "别人的私有用例不确认存在性（与不存在同码同文案）"
    batch = await _batch_copy(client, conn, hs, pid, [visible["id"], mine["id"]])
    assert batch.status_code == 404, batch.text
    assert batch.json()["details"]["case_ids"] == [mine["id"]], (
        "「不可见」那条腿也必须进 details：回执形状不能取决于「为什么被拒」")
    assert await _count(conn, pid, "公开用例 - 副本") == 1, \
        "整批 404 时那条健康的勾选也不许多出一份副本"
    private_copy = await _copy(client, conn, hp, pid, mine["id"])
    assert private_copy.status_code == 201, private_copy.text
    assert private_copy.json()["project_public"] is False, "私有用例复制出来仍是私有"
