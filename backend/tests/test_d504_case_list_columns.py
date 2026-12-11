"""D504 用例列表补 MS 的三列：创建人 / 创建时间 / 更新时间。

MS 的用例列表有「创建人 / 创建时间 / 更新时间」三列（`19_80`/`19_81`/`19_82` 实测），
我方 CaseOut 只有 owner_id（UUID）与版本，没有名字和两个时间——列表因此画不出这三列。

钉三条：
1. **创建人给人名不是 UUID**：owner_name 由后端 join app_user 回填（与接口定义侧
   `_user_names` 同手法）。查不到人（账号已删）时留 None，前端照实说，不画空名字。
2. **两个时间真的带出来**：created_at / updated_at 来自 TimestampMixin，出参此前
   一个都没给（「库里有 ≠ 接口给了」）。
3. **列表一次查询不是逐行**：owner_name 用一页一次 IN 查（与定义列表同尺），
   N 条用例不许 N 次问人名。
"""
from __future__ import annotations

from app.modules.api_test.schemas import CaseListRowOut, CaseOut


async def _setup(client, make_user, tag):
    boss, hb = await make_user("c504boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "p504" + tag}, headers=hb)
    pid = r.json()["id"]
    return boss, hb, pid


async def _mkdef(client, h, pid):
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "查询订单", "method": "GET", "path": "/order",
        "request": {"method": "GET", "url": "http://target/order"}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mkcase(client, h, pid, did, name):
    r = await client.post("/api/v1/api-cases", json={
        "project_id": pid, "definition_id": did, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_case_out_declares_the_three_columns():
    """出参模型必须声明三个字段——没声明就是「库里有、接口不给」（D79 同款账）。"""
    fields = CaseOut.model_fields
    for k in ("owner_name", "created_at", "updated_at"):
        assert k in fields, k
    # 列表行是 CaseOut 的扩展，三列同样要露
    for k in ("owner_name", "created_at", "updated_at"):
        assert k in CaseListRowOut.model_fields, k


async def test_create_returns_owner_name_and_timestamps(client, make_user) -> None:
    boss, h, pid = await _setup(client, make_user, "A")
    d = await _mkdef(client, h, pid)
    c = await _mkcase(client, h, pid, d["id"], "创建人显名")
    # 责任人默认创建人（MS 同口径），且给的是人名不是 UUID
    assert c["owner_id"] == boss.id
    assert c["owner_name"] == boss.name
    assert c["created_at"] and "T" in c["created_at"]
    assert c["updated_at"] and "T" in c["updated_at"]


async def test_list_rows_carry_the_three_columns_after_reload(client, make_user) -> None:
    boss, h, pid = await _setup(client, make_user, "B")
    d = await _mkdef(client, h, pid)
    await _mkcase(client, h, pid, d["id"], "甲")
    await _mkcase(client, h, pid, d["id"], "乙")
    r = await client.get("/api/v1/api-cases",
                         params={"project_id": pid, "definition_id": d["id"]}, headers=h)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 2
    for it in items:
        assert it["owner_name"] == boss.name
        assert it["created_at"] and it["updated_at"]


async def test_owner_name_is_batched_not_per_row(client, make_user, monkeypatch) -> None:
    """一页 3 条用例，人名只许一次 IN 查询（逐行问 = N+1）。"""
    boss, h, pid = await _setup(client, make_user, "C")
    d = await _mkdef(client, h, pid)
    for n in ("甲", "乙", "丙"):
        await _mkcase(client, h, pid, d["id"], n)

    from app.modules.api_test import services as api_services

    calls = {"n": 0}
    orig = api_services._user_names

    async def counting(db, ids):
        calls["n"] += 1
        return await orig(db, ids)

    # 列表侧的 _user_names 是函数内局部导入（services ← case_services 有环），
    # 所以补丁要打在 services 模块属性上——局部 import 每次都会取到新值。
    monkeypatch.setattr(api_services, "_user_names", counting)
    r = await client.get("/api/v1/api-cases",
                         params={"project_id": pid, "definition_id": d["id"]}, headers=h)
    assert r.status_code == 200
    assert calls["n"] == 1, f"人名查询跑了 {calls['n']} 次（应为 1 次批量）"