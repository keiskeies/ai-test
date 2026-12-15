"""D677 刀：元素复制。

钉的契约（逐条对应 element_services.ui_element_copy）：

1. **复制带走定位本身**：locator_type / locator / comment / 可见性随源；副本是新 id、
   责任人是操作者、`sort=0`（排到用户手排序列的末尾，见 shared/reorder.sort_key）、
   `used_by=0`——引用说的是源那一行，抄过来就是给一条谁也没用的副本挂上别人的账。
2. **默认名「源名 - 副本」**，可显式改名；纯空白名 422；重名 409，且回收站占位时换文案
   （`details.recycled`，与 ui_element_create 撞墓碑是同一段话）。
3. **目标模块三态**（`module_set` 声明位，与 D670 `ApiDefCopyIn` 同一条裁定）：不声明=跟随源
   模块；声明+给 id=落到该模块；声明+给 null=落到「未分类」；不存在的模块 404 **且零新行**
   （不产出「模块树画不出来、按模块筛选又筛不到」的悬空副本）。
4. **回收站的源复制不出来**：404。从回收站复制等于用复制绕过恢复，而恢复那条路有重名检查。
5. **私有元素复制出来仍是私有**：可见性随源而不是默认公开。
6. **权限**：走 `ui:element:create`；只读角色 403（`details.perm` 是契约字段）。

harness 形状（不是被测行为，别按它改代码）：本目录一整场测试共用**一个**绑在 `conn` 上的
AsyncSession，某条**失败**请求在 `core/service.py` 的异常分支里 `db.rollback()`，退的是整场
测试的事务——同一测试里前面请求「已提交」的写会被整体撤回（建出的行消失、删掉的行复活）。
生产每请求各自开会话，没有这形状。所以凡「先成功写、再触发一次失败请求、然后数行」的测试，
数行前都先 `_settle(conn)` 一次。这个陷阱的方向是**假红**（把 harness 的撤回读成零写没守住），
不是假绿，因此不放宽任何断言。
"""
from __future__ import annotations

from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

_BASE = "/api/v1"


async def _settle(conn) -> None:
    await conn.commit()


async def _proj(client: AsyncClient, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client: AsyncClient, h: dict, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _el(client: AsyncClient, h: dict, pid: str, name: str, **kw: Any) -> dict:
    body: dict[str, Any] = {"project_id": pid, "name": name,
                            "locator_type": "css", "locator": "#submit", **kw}
    r = await client.post(_BASE + "/ui-elements", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _copy(client: AsyncClient, h: dict, pid: str, eid: str, **kw: Any):
    return await client.post(_BASE + f"/ui-elements/{eid}/copy",
                             json={"project_id": pid, **kw}, headers=h)


async def _get(client: AsyncClient, h: dict, pid: str, eid: str):
    return await client.get(_BASE + f"/ui-elements/{eid}", params={"project_id": pid}, headers=h)


async def _count(conn, pid: str, name: str) -> int:
    """直查库数行数：断「404/409 时零新行」不能靠列表——列表本身可能把它筛掉。"""
    return int((await conn.execute(
        text("SELECT COUNT(*) FROM ui_element WHERE project_id=:p AND name=:n"),
        {"p": pid, "n": name})).scalar_one())


async def test_copy_carries_locator_and_resets_owner_sort_used_by(client, conn, make_user) -> None:
    u, h = await make_user("d677a", admin=True)
    pid = await _proj(client, h, "D677复制")
    src = await _el(client, h, pid, "登录按钮", comment="登录页那个主按钮")

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 201, r.text
    cp = r.json()

    assert cp["id"] != src["id"]
    assert cp["name"] == "登录按钮 - 副本"
    assert cp["locator_type"] == src["locator_type"] and cp["locator"] == "#submit"
    assert cp["comment"] == "登录页那个主按钮"
    assert cp["module_id"] == src["module_id"]
    assert cp["owner_id"] == u.id  # 谁复制谁负责，同新建默认责任人
    assert cp["used_by"] == 0, "引用说的是源那一行，抄给副本就是给副本挂别人的账"

    # 副本与源是两条独立的行：改副本的定位器不得牵动源
    patched = await client.patch(_BASE + f"/ui-elements/{cp['id']}", headers=h,
                                 json={"project_id": pid, "locator": "#submit2"})
    assert patched.status_code == 200, patched.text
    assert (await _get(client, h, pid, src["id"])).json()["locator"] == "#submit"
    assert (await _get(client, h, pid, cp["id"])).json()["locator"] == "#submit2"


async def test_copy_name_default_blank_and_conflict(client, conn, make_user) -> None:
    _, h = await make_user("d677b", admin=True)
    pid = await _proj(client, h, "D677名")
    src = await _el(client, h, pid, "下单按钮")

    ok = await _copy(client, h, pid, src["id"], name="下单按钮V2")
    assert ok.status_code == 201, ok.text
    assert ok.json()["name"] == "下单按钮V2"

    # 默认副本名第一次能用、第二次撞自己
    first = await _copy(client, h, pid, src["id"])
    assert first.status_code == 201, first.text
    assert first.json()["name"] == "下单按钮 - 副本"
    second = await _copy(client, h, pid, src["id"])
    assert second.status_code == 409, second.text
    assert second.json()["details"]["name"] == "下单按钮 - 副本"
    assert second.json()["details"]["name_exists"] is True

    # 纯空白名 422：用户确实改了名，只是改成了一串看不见字的字符。落库会得到一列画不出
    # 名字的资产；静默退回默认名则是替他改口。两条都不许，所以是 422。
    blank = await _copy(client, h, pid, src["id"], name="   ")
    assert blank.status_code == 422, blank.text
    assert blank.json()["details"]["name"] == "   "
    await _settle(conn)  # 见文件头 harness 形状：先落一次，别让失败请求的 rollback 假红
    assert await _count(conn, pid, "下单按钮 - 副本") == 1, "422 那次不该悄悄用默认名落一行"


async def test_copy_name_conflict_with_recycled_tombstone(client, conn, make_user) -> None:
    """撞回收站墓碑 → 409 + 回收站专属文案（与 ui_element_create 同一段话，不分叉）。"""
    _, h = await make_user("d677c", admin=True)
    pid = await _proj(client, h, "D677墓碑")
    src = await _el(client, h, pid, "来源元素")
    gone = await _el(client, h, pid, "占位元素")
    d = await client.post(_BASE + f"/ui-elements/{gone['id']}/delete", headers=h,
                          json={"project_id": pid})
    assert d.status_code == 200, d.text
    await _settle(conn)  # 回收是「前置删除」：不落到自己的事务，下面的失败请求会把它撤回

    r = await _copy(client, h, pid, src["id"], name="占位元素")
    assert r.status_code == 409, r.text
    assert r.json()["details"]["recycled"] is True
    assert "回收站" in r.json()["message"]
    assert await _count(conn, pid, "占位元素") == 1, "409 时不许多出一行"


async def test_target_module_states(client, conn, make_user) -> None:
    """落点三态（`module_set` 声明位）+ 悬空落点 404 零行 + 落点判定早于重名判定。"""
    _, h = await make_user("d677d", admin=True)
    pid = await _proj(client, h, "D677模块")
    m = await client.post(_BASE + "/ui-modules", headers=h,
                          json={"project_id": pid, "name": "交易域"})
    assert m.status_code == 201, m.text
    mid = m.json()["id"]
    src = await _el(client, h, pid, "要换模块的元素", module_id=None)
    assert src["module_id"] is None
    inside = await _el(client, h, pid, "域内元素", module_id=mid)
    assert inside["module_id"] == mid

    # 不声明 = 跟随源（源在域内 → 副本也在域内；这一支不看 module_id）
    follow = await _copy(client, h, pid, inside["id"], name="跟着源")
    assert follow.status_code == 201, follow.text
    assert follow.json()["module_id"] == mid
    follow2 = await _copy(client, h, pid, src["id"], name="跟着根")
    assert follow2.status_code == 201, follow2.text
    assert follow2.json()["module_id"] is None

    # 声明 + 给 id = 落到该模块
    moved = await _copy(client, h, pid, src["id"], name="搬走的", module_id=mid, module_set=True)
    assert moved.status_code == 201, moved.text
    assert moved.json()["module_id"] == mid

    # 声明 + null = 落到「未分类」。这是 D670 补过的 bug 形状：少了声明位时发 null 会被读成
    # 「跟随源」，于是左树「未分类」这个节点在复制弹窗里物理上选不出来。
    unfiled = await _copy(client, h, pid, inside["id"], name="归零的",
                          module_id=None, module_set=True)
    assert unfiled.status_code == 201, unfiled.text
    assert unfiled.json()["module_id"] is None, "声明 + null 必须落未分类，不许留在源模块"

    dangling = await _copy(client, h, pid, src["id"], name="悬空",
                           module_id="no-such-module", module_set=True)
    assert dangling.status_code == 404, dangling.text
    assert dangling.json()["details"]["module_id"] == "no-such-module"
    both = await _copy(client, h, pid, src["id"], name="跟着根",
                       module_id="no-such-module", module_set=True)
    assert both.status_code == 404, "两个都该撞时先答落点：" + both.text
    await _settle(conn)
    # 目标模块不存在时零新行：不产出「模块树画不出来、按模块筛选又筛不到」的悬空副本
    assert await _count(conn, pid, "悬空") == 0
    assert await _count(conn, pid, "跟着根") == 1, "落点 404 的那次不许退化成默认落点落一行"


async def test_recycled_source_not_copyable(client, conn, make_user) -> None:
    """回收站的源复制不出来：从回收站复制 = 用复制绕过恢复，绕过的正是恢复那里的重名检查。"""
    _, h = await make_user("d677e", admin=True)
    pid = await _proj(client, h, "D677回收")
    src = await _el(client, h, pid, "要回收的元素")
    d = await client.post(_BASE + f"/ui-elements/{src['id']}/delete", headers=h,
                          json={"project_id": pid})
    assert d.status_code == 200, d.text
    await _settle(conn)  # 前置删除落到自己的事务，否则下面 404 的 rollback 会把它撤回

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 404, r.text
    assert await _count(conn, pid, "要回收的元素 - 副本") == 0


async def test_private_element_copy_stays_private(client, conn, make_user) -> None:
    """可见性随源而不是默认 True：私有元素复制出一份公开的 = 顺手摊给全项目。"""
    boss, hb = await make_user("d677f", admin=True)
    pid = await _proj(client, hb, "D677可见性")
    peer, hp = await make_user("d677fpeer")
    await _member(client, hb, pid, peer.id, "MEMBER")
    src = await _el(client, hp, pid, "我的私有元素", project_public=False)

    r = await _copy(client, hp, pid, src["id"])
    assert r.status_code == 201, r.text
    assert r.json()["project_public"] is False, "副本继承了私有，别人才看不见"
    # 别人的私有元素既看不见也复制不出来（404 与不存在同码同文案，不泄露存在性）
    other = await _el(client, hb, pid, "老板的私有元素", project_public=False)
    got = await _copy(client, hp, pid, other["id"])
    assert got.status_code == 404, got.text


async def test_readonly_cannot_copy(client, conn, make_user) -> None:
    _, hb = await make_user("d677g", admin=True)
    pid = await _proj(client, hb, "D677权限")
    ro, hro = await make_user("d677gro")
    await _member(client, hb, pid, ro.id, "READONLY")
    src = await _el(client, hb, pid, "只读看得到")
    assert (await _get(client, hro, pid, src["id"])).status_code == 200
    r = await _copy(client, hro, pid, src["id"])
    assert r.status_code == 403, r.text
    assert r.json()["details"]["perm"] == "ui:element:create"
    await _settle(conn)
    assert await _count(conn, pid, "只读看得到 - 副本") == 0
