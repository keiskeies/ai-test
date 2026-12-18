"""D294：跨项目公共用例库——库 / 快照条目 / 授权 / 复制回项目 全链路。

真实语义守卫：
- 可见范围：public 全项目可读；restricted 仅授权项目可读；写/授权只归归属项目。
- 条目是快照：源 functional_case 被彻底删除后条目内容不变。
- 复制是真写：在项目里产生一条新 functional_case（新 num/id、来源写进描述末尾）。
"""
from __future__ import annotations

# 本模块由 @service 注册路由；测试导入即 registration（main.py 的共享接线不在本文件职责内）。
import app.modules.publiccase.services  # noqa: F401

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _lib(client, h, pid: str, name: str, visibility: str = "public") -> dict:
    r = await client.post(_BASE + "/public-libraries", json={
        "project_id": pid, "name": name, "description": "跨项目复用", "visibility": visibility,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _add(client, h, pid: str, lib_id: str, case_id: str) -> dict:
    r = await client.post(_BASE + f"/public-libraries/{lib_id}/items",
                          json={"project_id": pid, "library_id": lib_id, "case_id": case_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 迁移形状 ══════════
async def test_public_case_tables_shape(conn) -> None:
    from sqlalchemy import inspect

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "lib_cols": {c["name"] for c in insp.get_columns("public_case_library")},
            "item_cols": {c["name"] for c in insp.get_columns("public_case_item")},
            "grant_uq": {u["name"] for u in insp.get_unique_constraints("public_case_grant")},
        }

    got = await conn.run_sync(_read)
    assert {"public_case_library", "public_case_item", "public_case_grant"} <= got["tables"]
    assert {"visibility", "created_by"}.issubset(got["lib_cols"])
    # item_count 是列表投影算出来的，不落列。
    assert "item_count" not in got["lib_cols"]
    # 快照列齐（不是活引用：没有 case_id FK 列，source_case_id 只是字符串追踪）
    assert {"case_name", "source_project_id", "source_case_id", "added_by", "steps"} <= got["item_cols"]
    assert "uq_public_case_grant" in got["grant_uq"]


# ══════════ 2. 建库 / 可见范围 / 授权 / 更新删除 ══════════
async def test_library_visibility_grant_and_owner_guard(client, make_user) -> None:
    _, h = await make_user("d294lib", admin=True)
    p1 = await _proj(client, h, "D294归属")
    p2 = await _proj(client, h, "D294授权")
    p3 = await _proj(client, h, "D294外人")

    pub = await _lib(client, h, p1, "公共快照库", "public")
    res = await _lib(client, h, p1, "受限快照库", "restricted")

    # public 所有项目可见；restricted 只有归属项目可见。
    l1 = await client.get(_BASE + "/public-libraries", params={"project_id": p1}, headers=h)
    l2 = await client.get(_BASE + "/public-libraries", params={"project_id": p2}, headers=h)
    assert l1.status_code == 200 and l1.json()["total"] == 2
    assert [x["id"] for x in l2.json()["items"]] == [pub["id"]]
    assert l2.json()["items"][0]["can_write"] is False

    # 未在授权名单 → 详情按「不存在」处理，不泄露存在性。
    denied = await client.get(_BASE + f"/public-libraries/{res['id']}",
                              params={"project_id": p3}, headers=h)
    assert denied.status_code == 404 and denied.json()["code"] == "not_found"
    # 授权后可见，且详情带回授权名单。
    gr = await client.post(_BASE + f"/public-libraries/{res['id']}/grant", json={
        "project_id": p1, "library_id": res["id"], "project_ids": [p2],
    }, headers=h)
    assert gr.status_code == 200 and gr.json()["granted_project_ids"] == [p2]
    ok = await client.get(_BASE + f"/public-libraries/{res['id']}",
                          params={"project_id": p2}, headers=h)
    assert ok.status_code == 200 and ok.json()["granted_project_ids"] == [p2]
    assert ok.json()["can_write"] is False
    l2b = await client.get(_BASE + "/public-libraries", params={"project_id": p2}, headers=h)
    assert len(l2b.json()["items"]) == 2

    # 授权项目不存在 → 422，整批不落。
    bad = await client.post(_BASE + f"/public-libraries/{res['id']}/grant", json={
        "project_id": p1, "library_id": res["id"], "project_ids": ["ghost"],
    }, headers=h)
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_project"

    # 写/授权只归归属项目：p2 是读到库的项目，改/删/授权全 403。
    for method, path, body in (
        ("PATCH", f"/public-libraries/{res['id']}", {"project_id": p2, "name": "偷改"}),
        ("DELETE", f"/public-libraries/{res['id']}", {"project_id": p2}),
        ("POST", f"/public-libraries/{res['id']}/grant", {"project_id": p2, "project_ids": [p3]}),
    ):
        r = await client.request(method, _BASE + path, json=body, headers=h)
        assert r.status_code == 403 and r.json()["code"] == "forbidden", (method, r.text)

    upd = await client.patch(_BASE + f"/public-libraries/{res['id']}", json={
        "project_id": p1, "name": "受限快照库（改）", "description": "", "description_set": True,
    }, headers=h)
    assert upd.status_code == 200 and upd.json()["name"] == "受限快照库（改）"
    assert upd.json()["description"] == ""

    deleted = await client.request("DELETE", _BASE + f"/public-libraries/{pub['id']}",
                                   json={"project_id": p1}, headers=h)
    assert deleted.status_code == 200 and deleted.json()["ok"] is True
    l3 = await client.get(_BASE + "/public-libraries", params={"project_id": p2}, headers=h)
    assert [x["id"] for x in l3.json()["items"]] == [res["id"]]


# ══════════ 3. 快照语义 + 复制真写 ══════════
async def test_snapshot_survives_source_purge_and_copy_writes_real_case(client, make_user) -> None:
    _, h = await make_user("d294copy", admin=True)
    src_p = await _proj(client, h, "D294源项目")
    dst_p = await _proj(client, h, "D294目标项目")

    src = await _case(client, h, src_p, "登录成功", priority="P0",
                      description="原始描述", precondition="已有账号",
                      steps=[{"desc": "点登录", "expected": "进首页"}],
                      remark="冒烟", case_status="underway", tags=["回归", "核心"])
    lib = await _lib(client, h, src_p, "回归公共库")
    item = await _add(client, h, src_p, lib["id"], src["id"])
    assert item["case_name"] == "登录成功" and item["priority"] == "P0"
    assert item["case_status"] == "underway" and item["tags"] == ["回归", "核心"]
    assert item["steps"][0] == {"desc": "点登录", "expected": "进首页"}
    assert item["source_project_id"] == src_p and item["source_case_id"] == src["id"]

    # 条目数真实随加入变化。
    detail = await client.get(_BASE + f"/public-libraries/{lib['id']}",
                              params={"project_id": dst_p}, headers=h)
    assert detail.json()["item_count"] == 1

    # 源用例彻底删除：先回收再 purge；快照仍在且内容不变（不持活引用）。
    recycled = await client.post(_BASE + f"/functional-cases/{src['id']}/delete", json={
        "project_id": src_p, "case_id": src["id"],
    }, headers=h)
    assert recycled.status_code == 200, recycled.text
    purged = await client.post(_BASE + f"/functional-cases/{src['id']}/purge", json={
        "project_id": src_p, "case_id": src["id"], "confirm_name": "登录成功",
    }, headers=h)
    assert purged.status_code == 200, purged.text
    items = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                             params={"project_id": dst_p}, headers=h)
    assert items.status_code == 200 and items.json()["total"] == 1
    again = items.json()["items"][0]
    assert again["case_name"] == "登录成功" and again["description"] == "原始描述"
    assert again["source_case_id"] == src["id"]

    # 复制到目标项目 = 真写一条 functional_case：新 id / 新 num / 来源追踪文本。
    cp = await client.post(_BASE + f"/public-cases/{item['id']}/copy",
                           json={"project_id": dst_p, "item_id": item["id"]}, headers=h)
    assert cp.status_code == 201, cp.text
    out = cp.json()
    assert out["case_id"] != src["id"] and out["num"] == 100001
    got = await client.get(_BASE + f"/functional-cases/{out['case_id']}",
                           params={"project_id": dst_p}, headers=h)
    assert got.status_code == 200, got.text
    copied = got.json()
    assert copied["name"] == "登录成功" and copied["priority"] == "P0"
    assert copied["case_status"] == "underway" and copied["tags"] == ["回归", "核心"]
    assert copied["steps"] == [{"desc": "点登录", "expected": "进首页"}]
    assert copied["description"].startswith("原始描述")
    assert "来源：公共用例库「回归公共库」" in copied["description"]
    assert src["id"] in copied["description"]
    # 目标项目里真多了这一条；源项目仍是空的（源已被 purge）。
    dst_list = await client.get(_BASE + "/functional-cases", params={"project_id": dst_p}, headers=h)
    src_list = await client.get(_BASE + "/functional-cases", params={"project_id": src_p}, headers=h)
    assert dst_list.json()["total"] == 1 and src_list.json()["total"] == 0


# ══════════ 4. 未授权读 / 未授权复制 ══════════
async def test_restricted_library_copy_requires_grant(client, make_user) -> None:
    _, h = await make_user("d294grant", admin=True)
    p1 = await _proj(client, h, "D294授权归属")
    p2 = await _proj(client, h, "D294授权外人")
    src = await _case(client, h, p1, "受限用例")
    lib = await _lib(client, h, p1, "受限库", "restricted")
    item = await _add(client, h, p1, lib["id"], src["id"])

    # 未授权：条目列表和复制都按不可见处理。
    items = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                             params={"project_id": p2}, headers=h)
    assert items.status_code == 404
    cp = await client.post(_BASE + f"/public-cases/{item['id']}/copy",
                           json={"project_id": p2, "item_id": item["id"]}, headers=h)
    assert cp.status_code == 404 and cp.json()["code"] == "not_found"

    await client.post(_BASE + f"/public-libraries/{lib['id']}/grant", json={
        "project_id": p1, "library_id": lib["id"], "project_ids": [p2],
    }, headers=h)
    items2 = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                              params={"project_id": p2}, headers=h)
    assert items2.status_code == 200 and items2.json()["total"] == 1
    cp2 = await client.post(_BASE + f"/public-cases/{item['id']}/copy",
                            json={"project_id": p2, "item_id": item["id"]}, headers=h)
    assert cp2.status_code == 201 and cp2.json()["num"] == 100001

    # 清空授权 → 立刻回到不可见（授权名单是真的门，不是摆设）。
    await client.post(_BASE + f"/public-libraries/{lib['id']}/grant", json={
        "project_id": p1, "library_id": lib["id"], "project_ids": [],
    }, headers=h)
    items3 = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                              params={"project_id": p2}, headers=h)
    assert items3.status_code == 404

# ══════════ 5. D554 批量加入公共库（全有或全无） ══════════
async def test_batch_add_items_all_or_nothing(client, make_user) -> None:
    _, h = await make_user("d294batch", admin=True)
    pid = await _proj(client, h, "D294批量")
    c1 = await _case(client, h, pid, "批量一", priority="P0")
    c2 = await _case(client, h, pid, "批量二", priority="P1")
    lib = await _lib(client, h, pid, "批量库")

    # 正常批量：两条都进库，回执 added=2。
    r = await client.post(_BASE + f"/public-libraries/{lib['id']}/items/batch", json={
        "project_id": pid, "library_id": lib["id"], "case_ids": [c1["id"], c2["id"]],
    }, headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "added": 2}
    items = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                             params={"project_id": pid}, headers=h)
    assert items.json()["total"] == 2

    # 全有或全无：混进一条不存在的 id，整批 404，且库里条目数不变（不写半截）。
    r2 = await client.post(_BASE + f"/public-libraries/{lib['id']}/items/batch", json={
        "project_id": pid, "library_id": lib["id"],
        "case_ids": [c1["id"], "no-such-case"],
    }, headers=h)
    assert r2.status_code == 404 and r2.json()["code"] == "not_found"
    assert r2.json()["details"]["missing"] == ["no-such-case"]
    items2 = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                              params={"project_id": pid}, headers=h)
    assert items2.json()["total"] == 2  # 还是那两条，没多也没少

    # 空 case_ids：422（不拿空数组去问后端）。
    r3 = await client.post(_BASE + f"/public-libraries/{lib['id']}/items/batch", json={
        "project_id": pid, "library_id": lib["id"], "case_ids": [],
    }, headers=h)
    assert r3.status_code == 422


# ══════════ 5. 角色权限门 ══════════
async def test_role_perm_guard(client, make_user) -> None:
    boss, hb = await make_user("d294boss", admin=True)
    ro, hr = await make_user("d294ro")
    pid = await _proj(client, hb, "D294角色")
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=hb)
    assert r.status_code == 200, r.text

    await _lib(client, hb, pid, "只读可见库")
    read = await client.get(_BASE + "/public-libraries", params={"project_id": pid}, headers=hr)
    assert read.status_code == 200 and read.json()["total"] == 1
    denied = await client.post(_BASE + "/public-libraries", json={
        "project_id": pid, "name": "只读不该建",
    }, headers=hr)
    assert denied.status_code == 403
    assert denied.json()["details"]["perm"] == "publiccase:library:create"
