"""接口定义的变更记录（对齐 MS 编辑页右侧的「变更记录」页签）。

`object_change` 的机制在 D344 就有了，但写腿只接了 defect / env，功能用例另开了本地读面
（`functional_case_change_list`）。接口定义是第三家：它是全站被改得最频繁的资产，却只有
audit_log 那种「谁调过这个接口」的流水，答不了「谁把 URL 从 A 换成 B」。

钉的四条，每条都能在实现里指到：

1. **写腿只在真变时落行**：原样送回当前值的保存不落流水（`record_change` 对空 changes
   返回 0、不 add）。一次改三个字段落**一行**、含三项——流水的单位是"一次操作"，不是字段。
2. **request 整体记，且两侧都脱敏**。这是本文件和 D344 最大的不同：request 里躺着
   basic 口令、bearer token、手写 Authorization 头，而 `object_change` 只要 `api:def:read`
   就能读。照抄等于把「能编辑这条接口的人才知道」的口令降级成「项目里任何能看列表的人
   都能读到」。判据是**读回来读不到原值**，不是"代码里看起来脱敏了"。
3. **id 型字段读出时换成人读名**（负责人 / 模块 / 版本）。库里存 id（名字会变，三个先例
   读面全是现查），但裸 UUID 在时间线上没人读得懂。
4. **读面权限是 `api:def:read`**，且**创建不落行**（与 D344 ①同口径：流水记的是"改动"，
   不是"存在过"）。
"""
from __future__ import annotations

from app.shared.object_change import ObjectChange

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _def(client, h, pid: str, name: str, **kw):
    body = {"project_id": pid, "name": name, "method": "GET", "path": "/x", **kw}
    return await client.post(_BASE + "/api-definitions", json=body, headers=h)


async def _patch(client, h, pid: str, did: str, version: int, **kw):
    return await client.patch(_BASE + f"/api-definitions/{did}",
                              json={"project_id": pid, "definition_id": did,
                                    "version": version, **kw}, headers=h)


async def _changes(client, h, pid: str, did: str, **kw):
    return await client.get(_BASE + f"/api-definitions/{did}/changes",
                            params={"project_id": pid, **kw}, headers=h)


async def _rows(session, oid: str) -> list[ObjectChange]:
    res = await session.execute(
        ObjectChange.__table__.select()
        .where(ObjectChange.object_type == "api_definition", ObjectChange.object_id == oid))
    return sorted(res.all(), key=lambda r: r.seq)


# ═══════════ ① 写腿：真变才落行，且一次操作一行 ═══════════
async def test_write_leg_only_on_real_change(client, session, make_user) -> None:
    _, h = await make_user("d489a", admin=True)
    pid = await _proj(client, h, "D489写腿")
    d = await _def(client, h, pid, "登录接口", request={"method": "GET", "url": "http://svc/x"})
    did, ver = d.json()["id"], d.json()["version"]
    assert await _rows(session, did) == [], "创建不落 object_change 行"

    # 原样送回（版本号是新的，但每个字段都和库里一样）⇒ 零行
    r = await _patch(client, h, pid, did, ver, name="登录接口")
    assert r.status_code == 200, r.text
    ver = r.json()["version"]
    assert await _rows(session, did) == [], "什么都没改的保存不该往时间线上塞空流水"

    # 一次改三项 ⇒ 落**一**行、changes 三项
    r = await _patch(client, h, pid, did, ver, name="登录 v2", description="改过了",
                     description_set=True, tags=["回归"])
    assert r.status_code == 200, r.text
    rows = await _rows(session, did)
    assert len(rows) == 1, "一次保存落多行 = 时间线按字段膨胀，读的人找不到那次操作"
    assert rows[0].seq == 1 and rows[0].action == "api_definition_update"
    got = {c["field"]: (c["from"], c["to"]) for c in rows[0].changes}
    assert got["name"] == ("登录接口", "登录 v2")
    assert got["description"] == (None, "改过了")
    assert got["tags"] == (None, "回归")

    # 再改一次 ⇒ seq 自增到 2，倒序读面第一行是最新
    r = await _patch(client, h, pid, did, r.json()["version"], name="登录 v3")
    rows = await _rows(session, did)
    assert [x.seq for x in rows] == [1, 2]

    out = await _changes(client, h, pid, did)
    assert out.status_code == 200, out.text
    body = out.json()
    assert body["total"] == 2 and [i["seq"] for i in body["items"]] == [2, 1]


# ═══════════ ② request 脱敏：读回来读不到原值 ═══════════
async def test_request_redacted_in_timeline(client, session, make_user) -> None:
    """口令进不了这张人人都能读的表——判据是**流水里取不到原值**。"""
    _, h = await make_user("d489b", admin=True)
    pid = await _proj(client, h, "D489脱敏")
    d = await _def(client, h, pid, "带鉴权", request={"method": "GET", "url": "http://svc/x"})
    did, ver = d.json()["id"], d.json()["version"]

    secret = "P@ssw0rd-DO-NOT-LOG"
    token = "eyJhbGciOiJI.eyJzdWIiOiIx.TkNOTkNOTK"
    r = await _patch(client, h, pid, did, ver, request={
        "method": "POST", "url": "http://svc/login",
        "auth": {"type": "basic", "config": {"username": "svc", "password": secret}},
        "headers": [["Authorization", f"Bearer {token}"], ["X-Trace", "keep-me"]],
    })
    assert r.status_code == 200, r.text

    # 库里那份照旧是真口令（脱敏只发生在进流水的投影上，不是把用户的凭据改了）
    got = await client.get(_BASE + f"/api-definitions/{did}",
                           params={"project_id": pid}, headers=h)
    assert got.json()["request"]["auth"]["config"]["password"] == secret, "脱敏改到本体上了"

    row = (await _rows(session, did))[-1]
    entry = next(c for c in row.changes if c["field"] == "request")
    blob = str(entry)
    assert secret not in blob and token not in blob, "口令/ token 明文进了流水"
    # 但结构留着：「配过 basic、用户名是 svc、有一条 Authorization 头」是时间线上有价值的信息
    assert entry["to"]["auth"]["config"]["password"] == "已设置"
    assert entry["to"]["auth"]["config"]["username"] == "svc"
    heads = {k: v for k, v, *_ in entry["to"]["headers"]}
    assert heads["Authorization"] == "已设置" and heads["X-Trace"] == "keep-me"
    # from 侧同样不能漏：改之前的旧口令同样只留占位
    assert entry["from"] is None or secret not in str(entry["from"])


async def test_redaction_also_on_read_side_of_old_rows(client, session, make_user) -> None:
    """脱敏在写入侧 ⇒ 老行不会因为改了读侧代码而重新吐出旧值。这条钉"读面不再脱敏"是安全的。"""
    _, h = await make_user("d489c", admin=True)
    pid = await _proj(client, h, "D489写侧")
    d = await _def(client, h, pid, "一条", request={"method": "GET", "url": "http://svc/x"})
    did, ver = d.json()["id"], d.json()["version"]
    await _patch(client, h, pid, did, ver, request={
        "method": "GET", "url": "http://svc/y",
        "headers": [["Cookie", "session=abc123"]],
    })
    raw = str((await _rows(session, did))[-1].changes)
    assert "abc123" not in raw, "写侧没拦住（读侧兜住也不算过：表里已经有了）"


# ═══════════ ③ id 型字段读出换人读名 ═══════════
async def test_id_fields_render_as_names(client, session, make_user) -> None:
    """负责人 / 模块在流水里是人话，不是 UUID。"""
    boss, h = await make_user("d489d", admin=True)
    other, _ = await make_user("d489d_o")
    boss_name, other_id, other_name = boss.name, other.id, other.name
    pid = await _proj(client, h, "D489换名")
    await _member(client, h, pid, other_id)
    mod = await client.post(_BASE + "/api-modules",
                            json={"project_id": pid, "name": "登录域"}, headers=h)
    assert mod.status_code == 201, mod.text
    mid = mod.json()["id"]

    d = await _def(client, h, pid, "换名样本")
    did, ver = d.json()["id"], d.json()["version"]
    r = await _patch(client, h, pid, did, ver, owner_id=other_id, owner_set=True, module_id=mid)
    assert r.status_code == 200, r.text

    items = (await _changes(client, h, pid, did)).json()["items"]
    got = {c["field"]: (c["from"], c["to"]) for c in items[0]["changes"]}
    assert got["owner_id"][1] == other_name, "流水里画的是裸 UUID"
    assert got["module_id"][1] == "登录域"
    # 操作人也是名字
    assert items[0]["actor_name"] == boss_name

    # 模块彻底删除之后不画空：查不到名字 ≠ 没分到模块
    dr = await client.post(_BASE + f"/api-modules/{mid}/delete",
                           json={"project_id": pid, "module_id": mid}, headers=h)
    assert dr.status_code == 200, dr.text
    dr = await client.post(_BASE + f"/api-modules/{mid}/purge",
                           json={"project_id": pid, "module_id": mid,
                                 "confirm_name": "登录域"}, headers=h)
    assert dr.status_code == 200, dr.text
    items = (await _changes(client, h, pid, did)).json()["items"]
    got = {c["field"]: (c["from"], c["to"]) for c in items[0]["changes"]}
    assert str(got["module_id"][1]).startswith("已删除")


# ═══════════ ④ 读面权限与归属 ═══════════
async def test_read_face_project_scoped(client, session, make_user) -> None:
    """流水不跨项目外泄；非成员读不到。"""
    boss, h = await make_user("d489e", admin=True)
    pid = await _proj(client, h, "D489甲项目")
    other = await _proj(client, h, "D489乙项目")
    d = await _def(client, h, pid, "甲项目一条")
    did, ver = d.json()["id"], d.json()["version"]
    await _patch(client, h, pid, did, ver, name="甲改了名")
    assert (await _changes(client, h, pid, did)).json()["total"] == 1

    # 拿乙项目的壳去问甲的流水：定义不在乙 ⇒ 404，一行都不给
    r = await _changes(client, h, other, did)
    assert r.status_code == 404, r.text

    stranger, sh = await make_user("d489e_stranger")
    r = await _changes(client, sh, pid, did)
    assert r.status_code == 403, r.text

    # 只读成员能读（读面就是 `api:def:read`，不该把流水抬到比定义本体更高的门槛）
    viewer, vh = await make_user("d489e_viewer")
    await _member(client, h, pid, viewer.id, role="READONLY")
    r = await _changes(client, vh, pid, did)
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1
