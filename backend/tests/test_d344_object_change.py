"""D344（审计 A12 + B14）：对象变更时间线 DB 腿。

钉的契约（每条都能在实现里指到）：

1. **写腿**：`defect_update` 改了字段就在同事务落一行 `object_change`；只改真变的
   （请求原样送回没变的东西不落行——`record_change` 对空 changes 返回 0、不 add）。
2. **seq 自增**：同一对象内 1,2,3… 倒序翻页（不用 ts——MySQL 秒级分不出同秒先后）。
3. **changes 记字段级前后值**（`[{field, from, to}]`），from 是动手前的旧值。
4. **读面 dynamic_perm**：按 object_type 定权限位（defect→`defect:defect:read`、
   env→`env:config:read`），项目成员能看、非成员 403、不认的 object_type 400。
5. **不碰审计表**：`object_change` 是新表，`audit_log` 一行不动。
"""
from __future__ import annotations

from app.shared.object_change import ObjectChange

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create_defect(client, h, pid: str, title: str, **kw) -> dict:
    r = await client.post(_BASE + "/defects",
                          json={"project_id": pid, "title": title, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _update_defect(client, h, did: str, pid: str, **kw) -> None:
    r = await client.patch(_BASE + "/defects/" + did,
                           json={"project_id": pid, **kw}, headers=h)
    assert r.status_code == 200, r.text


async def _change_list(client, h, pid: str, otype: str, oid: str, current=1, size=20):
    return await client.post(_BASE + "/object-changes", json={
        "project_id": pid, "object_type": otype, "object_id": oid,
        "current": current, "size": size}, headers=h)


async def _count(session, otype: str, oid: str) -> int:
    res = await session.execute(
        ObjectChange.__table__.select()
        .where(ObjectChange.object_type == otype, ObjectChange.object_id == oid))
    return len(res.all())


# ═══════════ ① 写腿：改字段才落行，原样送回不落行 ═══════════
async def test_write_leg_only_on_real_change(client, session, make_user) -> None:
    _, h = await make_user("d344a", admin=True)
    pid = await _proj(client, h, "D344甲")
    d = await _create_defect(client, h, pid, "登录失败")
    assert await _count(session, "defect", d["id"]) == 0, "创建不落 object_change 行"

    # 改标题（真变）⇒ 落一行，changes 只含 title
    await _update_defect(client, h, d["id"], pid, title="登录超时")
    n = await _count(session, "defect", d["id"])
    assert n == 1, n
    res = await session.execute(ObjectChange.__table__.select()
                                .where(ObjectChange.object_type == "defect",
                                       ObjectChange.object_id == d["id"]))
    row = res.all()[0]
    assert row.seq == 1, row
    fields = [c["field"] for c in row.changes]
    assert fields == ["title"], row.changes  # 只有真变了的字段进
    assert row.changes[0]["from"] == "登录失败" and row.changes[0]["to"] == "登录超时"
    assert row.action == "defect_update"

    # 把新值原样送回（没改任何东西）⇒ 不落行
    await _update_defect(client, h, d["id"], pid, title="登录超时")
    assert await _count(session, "defect", d["id"]) == 1


# ═══════════ ② seq 自增 + 倒序 ═══════════
async def test_seq_increments_and_orders_desc(client, session, make_user) -> None:
    _, h = await make_user("d344b", admin=True)
    pid = await _proj(client, h, "D344乙")
    d = await _create_defect(client, h, pid, "初始")
    await _update_defect(client, h, d["id"], pid, title="第二次")
    await _update_defect(client, h, d["id"], pid, title="第三次", priority="P0")
    assert await _count(session, "defect", d["id"]) == 2

    body = (await _change_list(client, h, pid, "defect", d["id"])).json()
    assert [i["seq"] for i in body["items"]] == [2, 1], body["items"]  # 最新在前
    assert body["total"] == 2
    # seq=2 那行改了两字段（title + priority），from 是 seq=1 之后的值
    assert [c["field"] for c in body["items"][0]["changes"]] == ["title", "priority"]


# ═══════════ ④ 读面 dynamic_perm：非成员 403、不认 type 400 ═══════════
async def test_read_face_perm_and_type(client, session, make_user) -> None:
    _, h = await make_user("d344c", admin=True)
    pid = await _proj(client, h, "D344丙")
    d = await _create_defect(client, h, pid, "某缺陷")
    await _update_defect(client, h, d["id"], pid, title="改过")

    # 管理员能读（`*` 覆盖 defect:defect:read）
    ok = await _change_list(client, h, pid, "defect", d["id"])
    assert ok.status_code == 200, ok.text
    assert ok.json()["total"] == 1

    # 不认的 object_type ⇒ 400（不静默放行成「全类型可读」）
    bad = await _change_list(client, h, pid, "galaxy", "x1")
    assert bad.status_code == 400, bad.text

    # 非成员（没进任何项目）⇒ 403
    _, out_h = await make_user("d344c_out")
    deny = await _change_list(client, out_h, pid, "defect", d["id"])
    assert deny.status_code == 403, deny.text


# ═══════════ 写腿对称：环境 update 也落 object_change ═══════════
async def test_env_write_leg(client, session, make_user) -> None:
    _, h = await make_user("d344d", admin=True)
    pid = await _proj(client, h, "D344环境")
    r = await client.post(_BASE + "/envs",
                          json={"project_id": pid, "name": "dev", "config": {"base_url": "http://a"}},
                          headers=h)
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    assert await _count(session, "env", eid) == 0, "创建不落行"

    r2 = await client.patch(_BASE + "/envs/" + eid,
                            json={"project_id": pid, "name": "dev2"}, headers=h)
    assert r2.status_code == 200, r2.text
    assert await _count(session, "env", eid) == 1
    res = await session.execute(ObjectChange.__table__.select()
                                .where(ObjectChange.object_type == "env",
                                       ObjectChange.object_id == eid))
    row = res.all()[0]
    assert [c["field"] for c in row.changes] == ["name"], row.changes
    assert row.action == "env_update"
