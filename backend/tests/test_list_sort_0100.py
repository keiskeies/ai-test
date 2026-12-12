"""0100：列表拖拽排序（各列表页的 `sort` 列 + `/sort` 端点 + 事务口径的一条用例束）。

判据（每条都对着 shared/reorder.py 的口径）：
1. 迁移形状：九张列表表都有 `sort`（NOT NULL、默认 0），不是只改了模型声明；
2. 拖拽后列表按新顺序返回；只传子集时，子集在完整有序列表里的位置槽位被重填，
   其余行的相对顺序不动；
3. 重复 id → 422 validation_failed（不静默去重）；
4. 项目外的 id → 404 not_found（不冒充参数格式问题）；
5. 写门：没有 update 位的成员 403（READONLY 不能重排别人的列表）。
"""
from __future__ import annotations

from sqlalchemy import inspect

_BASE = "/api/v1"
_TABLES = ("api_definition", "ui_case", "ui_element", "functional_case", "scenario",
           "defect", "adb_case", "file_entry", "plan_record")


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/ui-suites", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _names(client, h, pid: str) -> list[str]:
    r = await client.get(_BASE + "/ui-suites", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return [x["name"] for x in r.json()["items"]]


async def test_migration_adds_sort_to_every_list_table(conn) -> None:
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {t: {c["name"]: c for c in insp.get_columns(t)} for t in _TABLES}

    got = await conn.run_sync(_read)
    for table in _TABLES:
        col = got[table].get("sort")
        assert col is not None, f"{table} 缺 sort 列（迁移没跑到 0100？）"
        assert col["nullable"] is False, f"{table}.sort 必须 NOT NULL（0 = 从未排过）"


async def test_every_sort_route_is_registered(client, make_user) -> None:
    """九条 `/sort` 路由都真的挂上了（没被 `/xxx/{id}` 之类吃掉）。

    空 ids 在 pydantic 层就是 422（min_length=1），所以这条只证明「路由存在且
    走到了模型校验」——不依赖任何业务数据，也不替服务层口径背书。
    """
    _boss, h = await make_user("d0100route", admin=True)
    paths = ("/api-definitions/sort", "/ui-suites/sort", "/ui-cases/sort",
             "/ui-elements/sort", "/functional-cases/sort", "/scenarios/sort", "/defects/sort",
             "/adb-cases/sort", "/files/sort", "/plans/sort")
    for path in paths:
        r = await client.post(_BASE + path, json={"project_id": "p", "ids": []}, headers=h)
        assert r.status_code == 422, f"{path} 没注册或被别的路由吃掉：{r.status_code} {r.text}"


async def test_reorder_subset_and_guards(client, session, make_user) -> None:
    _boss, hb = await make_user("d0100boss", admin=True)
    pid = await _proj(client, hb, "0100 排序")
    a = await _create(client, hb, pid, "A")
    b = await _create(client, hb, pid, "B")
    c = await _create(client, hb, pid, "C")
    assert await _names(client, hb, pid) == ["A", "B", "C"], "未排过的行按原序（名称升序）"

    # 拖拽：把 C 放到最前（前端只传当前可见的三行）
    r = await client.post(_BASE + "/ui-suites/sort",
                          json={"project_id": pid, "ids": [c, a, b]}, headers=hb)
    assert r.status_code == 200, r.text
    assert r.json()["updated"] == 3
    assert await _names(client, hb, pid) == ["C", "A", "B"]

    # 只传子集：B、C 互换，A 的相对位置不动（槽位重填，不是把 A 挤到最后）
    r = await client.post(_BASE + "/ui-suites/sort",
                          json={"project_id": pid, "ids": [b, c]}, headers=hb)
    assert r.status_code == 200, r.text
    assert await _names(client, hb, pid) == ["B", "A", "C"]

    # 重复 id → 422
    dup = await client.post(_BASE + "/ui-suites/sort",
                            json={"project_id": pid, "ids": [a, a]}, headers=hb)
    assert dup.status_code == 422 and dup.json()["code"] == "validation_failed"

    # 项目外/不存在的 id → 404
    miss = await client.post(_BASE + "/ui-suites/sort",
                             json={"project_id": pid, "ids": [a, "nope"]}, headers=hb)
    assert miss.status_code == 404 and miss.json()["code"] == "not_found"

    # 新行（sort=0）落在排过的行之后：新建 D 应排在 B/A/C 之后
    await _create(client, hb, pid, "D")
    assert await _names(client, hb, pid) == ["B", "A", "C", "D"]

    # 写门：READONLY 成员不能重排
    ro, hro = await make_user("d0100ro")
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=hb)
    assert r.status_code == 200, r.text
    denied = await client.post(_BASE + "/ui-suites/sort",
                               json={"project_id": pid, "ids": [a, b]}, headers=hro)
    assert denied.status_code == 403, denied.text
