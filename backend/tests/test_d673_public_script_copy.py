"""D673 刀：公共脚本复制。

钉的契约（逐条对应 services.public_script_copy）：

1. **正文逐字随行**：`content` / `language` / `description` 与源完全一致。复制的用途是
   「拿这份改一改」，正文是副本唯一可改的东西——它变了或缺了，副本就是个空壳。
2. **默认名「源名 - 副本」**，可显式改名；`""` 与 `"   "` 两种空白同 422；重名 409（同 create 的码与文案）。
3. **`version` 回到 1、created_by/updated_by 是操作者**：version 是「内容改过几次」的计数，
   照搬源的 N 就是没有变更记录支撑的假历史。
4. **启用位跟随源**（启用与停用两种源各钉一条）。这条是本轮的判断题，理由与 MS 侧查到的
   事实一起写在服务注释里；测试只钉结论：副本的 enabled 恒等于源的 enabled，
   复制不偷偷改用户没要求改的那一轴。
5. **源不存在 / 源在别的项目 → 404 且零新行**：跨项目的 id 与不存在的 id 同码，不泄露存在性。
6. **归档项目复制不出来**：`ensure_project_writable` 在位。漏它的后果是
   「归档拦得住新建、拦不住复制」，而复制在界面上就是更快的那条新建路径。
7. **权限走 `project:script:create`**：只读成员 403 且 `details.perm` 是这一位。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, hb, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}", json={"role_code": role}, headers=hb)
    assert r.status_code == 200, r.text


async def _script(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name,
            "content": "def helper(v):\n    return v * 2\n", **kw}
    r = await client.post(_BASE + "/public-scripts", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _copy(client, h, pid: str, sid: str, **kw):
    return await client.post(_BASE + f"/public-scripts/{sid}/copy",
                             json={"project_id": pid, **kw}, headers=h)


async def _count(client, h, pid: str, name: str) -> int:
    r = await client.get(_BASE + "/public-scripts", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return sum(1 for x in r.json()["items"] if x["name"] == name)


async def test_copy_carries_body_verbatim_and_resets_version(client, conn, make_user) -> None:
    u, h = await make_user("d673a", admin=True)
    pid = await _proj(client, h, "D673正文")
    src = await _script(client, h, pid, "签名工具", description="给鉴权用",
                        language="python")
    # 把源的 version 抬到 3：只改内容才涨版本（见 public_script_update 与 D200 的
    # 「内容没变不涨版本」），所以两次正文都必须与上一版**不同**——用 3、4 而不是 2、3，
    # 因为 _script 建的正文本来就是 `v * 2`，第一下会打在空处。
    for i in (3, 4):
        p = await client.patch(_BASE + f"/public-scripts/{src['id']}", headers=h, json={
            "project_id": pid, "script_id": src["id"], "content": f"def helper(v):\n    return v * {i}\n"})
        assert p.status_code == 200, p.text
    src = (await client.get(_BASE + f"/public-scripts/{src['id']}",
                            params={"project_id": pid}, headers=h)).json()
    assert src["version"] == 3

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 201, r.text
    cp = r.json()

    assert cp["id"] != src["id"]
    assert cp["project_id"] == pid
    assert cp["name"] == "签名工具 - 副本"
    # 正文逐字相同：这是本条契约的全部
    assert cp["content"] == src["content"]
    assert cp["language"] == src["language"] == "python"
    assert cp["description"] == "给鉴权用"
    # version 是内容修订计数、不是发布版本：副本一条变更记录都没有，必须从 1 起
    assert cp["version"] == 1
    assert cp["created_by"] == u.id  # 谁复制谁负责，同新建默认责任人
    # updated_by 不在 ScriptOut 里（列表/详情只展示创建人），所以这条只能查库
    owner = (await conn.execute(text(
        "SELECT created_by, updated_by FROM public_script WHERE id=:i"),
        {"i": cp["id"]})).one()
    assert owner.created_by == u.id and owner.updated_by == u.id


async def test_copy_name_default_explicit_blank_and_conflict(client, conn, make_user) -> None:
    _, h = await make_user("d673b", admin=True)
    pid = await _proj(client, h, "D673名")
    src = await _script(client, h, pid, "重试封装")

    ok = await _copy(client, h, pid, src["id"], name="重试封装V2")
    assert ok.status_code == 201, ok.text
    assert ok.json()["name"] == "重试封装V2"

    first = await _copy(client, h, pid, src["id"])
    assert first.status_code == 201, first.text
    assert first.json()["name"] == "重试封装 - 副本"
    second = await _copy(client, h, pid, src["id"])
    assert second.status_code == 409, second.text
    assert second.json()["code"] == "conflict"
    assert second.json()["details"]["name"] == "重试封装 - 副本"
    # 409 那一次不许留下半行
    assert await _count(client, h, pid, "重试封装 - 副本") == 1

    # 两种空白形状同一个码：显式 "" 与纯空格都算空白名
    for blank in ("", "   "):
        r = await _copy(client, h, pid, src["id"], name=blank)
        assert r.status_code == 422, (blank, r.text)
        assert r.json()["code"] == "validation_failed", r.text


async def test_copy_enabled_follows_source(client, conn, make_user) -> None:
    """启用位的结论：副本恒等于源（两种源各钉一条）。

    MS 侧无从对齐——2.10 没有「公共脚本」这个对象，最接近的 custom_function 连启用位
    都没有（CustomFunction.java 的列里没有 status/enabled/version），详见服务注释。
    """
    _, h = await make_user("d673c", admin=True)
    pid = await _proj(client, h, "D673启用位")
    on = await _script(client, h, pid, "在用的脚本")
    off = await _script(client, h, pid, "停用的脚本", enabled=False)
    assert on["enabled"] is True and off["enabled"] is False

    cp_on = await _copy(client, h, pid, on["id"])
    assert cp_on.status_code == 201, cp_on.text
    assert cp_on.json()["enabled"] is True
    cp_off = await _copy(client, h, pid, off["id"])
    assert cp_off.status_code == 201, cp_off.text
    assert cp_off.json()["enabled"] is False


async def test_missing_or_cross_project_source_is_404_with_zero_rows(client, conn, make_user) -> None:
    _, h = await make_user("d673d", admin=True)
    pid_a = await _proj(client, h, "D673甲项目")
    pid_b = await _proj(client, h, "D673乙项目")
    src = await _script(client, h, pid_a, "只在甲项目")

    missing = await _copy(client, h, pid_a, "no-such-script")
    assert missing.status_code == 404, missing.text
    assert missing.json()["code"] == "not_found", missing.text

    cross = await _copy(client, h, pid_b, src["id"])
    assert cross.status_code == 404, cross.text
    assert cross.json()["code"] == "not_found", cross.text
    # 跨项目那一次既不写进乙项目、也不在甲项目里多长一行
    n = (await conn.execute(text(
        "SELECT COUNT(*) FROM public_script WHERE project_id=:p OR name LIKE :n"),
        {"p": pid_b, "n": "% - 副本"})).scalar_one()
    assert n == 0


async def test_archived_project_cannot_grow_scripts(client, conn, make_user) -> None:
    _, h = await make_user("d673e", admin=True)
    pid = await _proj(client, h, "D673归档")
    src = await _script(client, h, pid, "归档前的脚本")

    a = await client.patch(_BASE + f"/projects/{pid}", json={"archived": True}, headers=h)
    assert a.status_code == 200, a.text

    r = await _copy(client, h, pid, src["id"])
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "project_archived", r.text
    assert await _count(client, h, pid, "归档前的脚本 - 副本") == 0


async def test_readonly_member_denied_with_create_perm(client, conn, make_user) -> None:
    boss, hb = await make_user("d673f", admin=True)
    ro, hr = await make_user("d673f2")
    pid = await _proj(client, hb, "D673权限")
    await _member(client, hb, pid, ro.id, "READONLY")
    src = await _script(client, hb, pid, "只读看见的脚本")

    r = await _copy(client, hr, pid, src["id"])
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "insufficient_permission", r.text
    assert r.json()["details"]["perm"] == "project:script:create", r.text
    assert await _count(client, hb, pid, "只读看见的脚本 - 副本") == 0
