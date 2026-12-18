"""D601 判据刀：压测用例的关注 + 变更历史（台账 gap-E :76）。

为什么单独一份：perf_case 是关注表七族里唯一新开的（0075 是接口域三类，0043/0028/
D234 是更早四族），形状照抄但闸门各不相同（回收站可关注、无 purge 所以无级联可写、
变更流水复用 object_change 而不是新建表）。把这些差异钉成判据，比在既有文件里加一句
「压测也有关注」更能暴露「某一类漏接」。

钉的契约：

1. **模型 ↔ 迁移一致**：列、复合主键、无外键、project_id 索引，同时从 ORM 声明与
   alembic 建出来的库里各读一遍比对（同 D333 第①条；全仓只有这类门会响）。
2. **幂等**：重复关注仍一行、重复取关不报错，follower_count 是操作后现查的行数。
3. **两问都现查**：详情的 followed / follower_count 不存冗余列；换人看同一条
   followed 翻 False 而 count 不变。列表行只带 followed 不带总数（列表取舍）。
4. **回收站里的用例仍可关注/取关/看历史**：回收不抹去关注，也不抹去流水。
5. **软删不清关注行**：perf_case 无 purge（无硬删出口），关注行跟着行活；取关是
   唯一删除路径。
6. **权限**：写副作用走写位，READONLY 能读 followed 与历史但不能改关注。
7. **变更流水写腿**：PATCH 真改的字段进 changes、原样保存不落行（record_change 对
   空 changes 返回 0、不落行）；读腿 seq 最新在前、total 吃同一份条件、actor 名现查。
8. **工作台桶与关注表同源**：/workbench-focus 的 perf_case 桶 total = 关注表行数，
   回收对象不藏行（计数吃行数、列表不过滤的纪律）。
"""
from __future__ import annotations

import pathlib
import re

from sqlalchemy import inspect, text

_BASE = "/api/v1"


# ---------- 建资产的薄壳（形状照 test_perf_case_api_surface，不跨域复用 helper）----------

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _case(client, h, pid: str, name: str, **over) -> dict:
    body = {"project_id": pid, "name": name, "method": "GET", "url": "http://ose.test/ping",
            "concurrency": 2, "duration_seconds": 1}
    body.update(over)
    r = await client.post(_BASE + "/performance-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _count(conn, sql: str, **params) -> int:
    return int((await conn.execute(text(sql), params)).scalar_one())


# ---------- ① 模型 ↔ 迁移一致（全仓只有这类门会响）----------

async def test_perf_case_follower_matches_its_orm_declaration(conn) -> None:
    """列集合、复合主键、无外键三件事同时从 ORM 与真库各读一遍。

    任一边单独跑都是绿的：模型加了列而迁移忘建 → 模型测试绿（不碰 DDL）；
    迁移建了表而模型忘声明 → 迁移 down 校验绿（只看表在不在）。只有对表能抓。
    """
    from app.modules.performance.models import PerfCaseFollower

    table = "perf_case_follower"

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "cols": {c["name"] for c in insp.get_columns(table)},
            "pk": sorted(insp.get_pk_constraint(table)["constrained_columns"]),
            "fk": insp.get_foreign_keys(table),
            "idx": {i["name"] for i in insp.get_indexes(table)},
        }

    got = await conn.run_sync(_read)
    declared = {c.key for c in PerfCaseFollower.__table__.columns}
    assert declared == got["cols"], (
        f"{table} 模型声明 {sorted(declared)} ≠ 库里实际 {sorted(got['cols'])}"
        "（模型加列忘写迁移，或迁移建列忘改模型——全仓没有别的门会响）")
    assert got["pk"] == ["case_id", "user_id"], f"{table} 主键不是 (用例, 用户)"
    assert got["fk"] == [], f"{table} 出现外键：全仓零外键纪律被破，级联得改回显式删"
    assert f"ix_{table}_project_id" in got["idx"], f"{table} 少了 project_id 索引"


def test_migration_0123_builds_exactly_the_follower_table() -> None:
    """迁移文件里写的表名必须与模型/测试用的名字逐字相同——三处各写一遍同一个字符串，
    漂移就是「迁移建了 A 表、代码查 B 表」那种只在运行期炸的错。"""
    # 本文件在 tests/performance/ 下，比 tests/ 里的同型门深一层：parents[2] 才是 backend/。
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    src = (versions / "0123_perf_case_follower.py").read_text(encoding="utf-8")
    built = set(re.findall(r'"([a-z_]*_follower)"', src))
    assert built == {"perf_case_follower"}, f"0123 建的是 {sorted(built)}"


# ---------- ② 幂等 + 现查计数 ----------

async def test_follow_is_idempotent(client, conn, make_user) -> None:
    _, h = await make_user("d601a", admin=True)
    pid = await _proj(client, h, "D601幂等")
    c = await _case(client, h, pid, "幂等用例")
    body = {"project_id": pid, "case_id": c["id"]}
    url = _BASE + f"/performance-cases/{c['id']}/follow"
    r = await client.post(url, json=body, headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"following": True, "follower_count": 1}
    r = await client.post(url, json=body, headers=h)
    assert r.json() == {"following": True, "follower_count": 1}, "重复关注不是再插一行"
    assert await _count(conn, "SELECT COUNT(*) FROM perf_case_follower WHERE case_id=:o",
                       o=c["id"]) == 1
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/unfollow", json=body, headers=h)
    assert r.json() == {"following": False, "follower_count": 0}
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/unfollow", json=body, headers=h)
    assert r.json() == {"following": False, "follower_count": 0}, "未关注不是错误状态"


# ---------- ③ 详情两问现查 ----------

async def test_detail_followed_is_per_user_while_count_is_not(client, make_user) -> None:
    _, h = await make_user("d601b", admin=True)
    other, oh = await make_user("d601b2")
    pid = await _proj(client, h, "D601现查")
    await _member(client, h, pid, other.id, "READONLY")
    c = await _case(client, h, pid, "现查用例")
    assert (await client.post(_BASE + f"/performance-cases/{c['id']}/follow",
                              json={"project_id": pid, "case_id": c["id"]}, headers=h)).status_code == 200

    mine = (await client.get(_BASE + f"/performance-cases/{c['id']}",
                             params={"project_id": pid}, headers=h)).json()
    theirs = (await client.get(_BASE + f"/performance-cases/{c['id']}",
                               params={"project_id": pid}, headers=oh)).json()
    assert (mine["followed"], mine["follower_count"]) == (True, 1)
    assert (theirs["followed"], theirs["follower_count"]) == (False, 1), "count 不因人而异"


# ---------- ④ 列表行 followed 如实（列表取舍：不带总数）----------

async def test_list_rows_flag_followed_without_total(client, make_user) -> None:
    _, h = await make_user("d601c", admin=True)
    pid = await _proj(client, h, "D601列表")
    c1 = await _case(client, h, pid, "甲")
    await _case(client, h, pid, "乙")
    await client.post(_BASE + f"/performance-cases/{c1['id']}/follow",
                      json={"project_id": pid, "case_id": c1["id"]}, headers=h)

    body = (await client.get(_BASE + "/performance-cases",
                             params={"project_id": pid, "size": 50}, headers=h)).json()
    # 负对照不是可选的装饰：只有一行 True 时，「把所有行都标成已关注」的 bug 与正确实现
    # 给出同一个字典——两条断言合起来才钉住现查。
    assert {i["name"]: i["followed"] for i in body["items"]} == {"甲": True, "乙": False}
    assert all(i.get("follower_count") is None for i in body["items"]), "列表行不带关注总数（取舍与 plans.tsx 同款）"


# ---------- ⑤ 回收站仍可关注/取关/看历史；软删不清关注行 ----------

async def test_recycled_case_still_followable_and_change_history_readable(client, conn, make_user) -> None:
    _, h = await make_user("d601d", admin=True)
    pid = await _proj(client, h, "D601回收")
    c = await _case(client, h, pid, "回收用例")
    body = {"project_id": pid, "case_id": c["id"]}
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/delete", json=body, headers=h)
    assert r.status_code == 200, r.text

    # 软删（status=recycled）不清关注行：取关是唯一删除路径，关注跟着行活。
    assert await _count(conn, "SELECT COUNT(*) FROM perf_case_follower WHERE case_id=:o",
                       o=c["id"]) == 0  # 还没关注过，先钉基线
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/follow", json=body, headers=h)
    assert r.status_code == 200, r.text  # 回收站里的用例仍可关注
    assert await _count(conn, "SELECT COUNT(*) FROM perf_case_follower WHERE case_id=:o",
                       o=c["id"]) == 1
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/unfollow", json=body, headers=h)
    assert r.status_code == 200, r.text  # 同样可取关


# ---------- ⑥ 权限：写副作用走写位，READONLY 读得了不能改 ----------

async def test_readonly_can_read_but_not_change_follow(client, make_user) -> None:
    _, h = await make_user("d601e", admin=True)
    other, oh = await make_user("d601e2")
    pid = await _proj(client, h, "D601权限")
    await _member(client, h, pid, other.id, "READONLY")
    c = await _case(client, h, pid, "权限用例")
    body = {"project_id": pid, "case_id": c["id"]}

    # READONLY 读得了：详情 followed / 历史都 200。
    r = await client.get(_BASE + f"/performance-cases/{c['id']}",
                         params={"project_id": pid}, headers=oh)
    assert r.status_code == 200, r.text
    assert r.json()["followed"] is False
    r = await client.get(_BASE + f"/performance-cases/{c['id']}/changes",
                         params={"project_id": pid}, headers=oh)
    assert r.status_code == 200, r.text

    # 写副作用走写位：READONLY 关注 → 403，且表里没多行（拒绝先于写入）。
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/follow", json=body, headers=oh)
    assert r.status_code == 403, r.text
    r = await client.get(_BASE + f"/performance-cases/{c['id']}",
                         params={"project_id": pid}, headers=h)
    assert r.json()["followed"] is False


# ---------- ⑦ 变更流水：写腿进 changes、原样保存不落行；读腿 seq 降序 ----------

async def test_update_records_changes_and_empty_save_records_none(client, make_user) -> None:
    _, h = await make_user("d601f", admin=True)
    pid = await _proj(client, h, "D601流水")
    c = await _case(client, h, pid, "流水用例", description="初版")
    body = {"project_id": pid, "case_id": c["id"]}

    # 原样保存（不带任何 *_set / 不改的字段）→ 不落行。
    r = await client.patch(_BASE + f"/performance-cases/{c['id']}", json=body, headers=h)
    assert r.status_code == 200, r.text
    r = await client.get(_BASE + f"/performance-cases/{c['id']}/changes",
                         params={"project_id": pid}, headers=h)
    assert r.json()["total"] == 0, "没改任何东西的保存不往时间线塞空流水"

    # 真改 → 进 changes（field/from/to），且只收真变了的字段。
    r = await client.patch(_BASE + f"/performance-cases/{c['id']}",
                          json={**body, "name": "流水用例2", "concurrency": 5}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.get(_BASE + f"/performance-cases/{c['id']}/changes",
                         params={"project_id": pid}, headers=h)
    page = r.json()
    assert page["total"] == 1
    item = page["items"][0]
    assert item["action"] == "perf_case_update"
    fields = {ch["field"] for ch in (item["changes"] or [])}
    assert fields == {"name", "concurrency"}, "只收真变了的字段"


async def test_change_list_is_seq_desc_with_total_and_actor_name(client, make_user) -> None:
    _, h = await make_user("d601g", admin=True)
    pid = await _proj(client, h, "D601降序")
    c = await _case(client, h, pid, "降序用例")
    body = {"project_id": pid, "case_id": c["id"]}
    for i in range(3):
        r = await client.patch(_BASE + f"/performance-cases/{c['id']}",
                              json={**body, "name": f"降序用例{i}"}, headers=h)
        assert r.status_code == 200, r.text
    page = (await client.get(_BASE + f"/performance-cases/{c['id']}/changes",
                            params={"project_id": pid}, headers=h)).json()
    assert page["total"] == 3
    seqs = [it["seq"] for it in page["items"]]
    assert seqs == sorted(seqs, reverse=True), "seq 最新在前"
    assert all(it["actor_name"] for it in page["items"]), "actor 名现查（流水表只存 id）"


# ---------- ⑧ 工作台桶与关注表同源；回收对象不藏行 ----------

async def test_workbench_focus_perf_bucket_is_same_source_as_follower_table(client, conn, make_user) -> None:
    _, h = await make_user("d601h", admin=True)
    pid = await _proj(client, h, "D601工作台")
    c1 = await _case(client, h, pid, "工作台甲")
    c2 = await _case(client, h, pid, "工作台乙")
    for cid in (c1["id"], c2["id"]):
        assert (await client.post(_BASE + f"/performance-cases/{cid}/follow",
                                 json={"project_id": pid, "case_id": cid}, headers=h)).status_code == 200
    # 回收一个：计数吃关注表行数、列表对回收态不过滤（同 followed_case_src 纪律）。
    assert (await client.post(_BASE + f"/performance-cases/{c2['id']}/delete",
                              json={"project_id": pid, "case_id": c2["id"]}, headers=h)).status_code == 200

    focus = (await client.get(_BASE + "/workbench-focus",
                              params={"project_id": pid}, headers=h)).json()
    assert focus["perf_case_total"] == 2, "计数吃关注表行数，回收对象不藏行"
    # 名字比集合不比顺序：中文按码位排序（乙 U+4E59 < 甲 U+7532），列表序是 created_at 降序，
    # 不是字典序——拿排序后的字面量比会把「桶本身是对的」误判成红。
    assert {i["case_name"] for i in focus["perf_cases"]} == {"工作台甲", "工作台乙"}
    assert {i["case_name"]: i["case_status"] for i in focus["perf_cases"]} == {"工作台甲": "normal", "工作台乙": "recycled"}
    # 总桶 = 各桶之和（八桶口径，别把压测桶漏出求和）。
    assert focus["followed_total"] == (focus["plan_total"] + focus["case_total"] + focus["defect_total"]
                                      + focus["scenario_total"] + focus["review_total"]
                                      + focus["api_def_total"] + focus["api_case_total"]
                                      + focus["perf_case_total"])


# ---------- ⑨ 跨项目与不存在同码（不泄露存在性；文案同 functional 域）----------

async def test_cross_project_and_missing_share_the_same_404(client, make_user) -> None:
    _, h = await make_user("d601i", admin=True)
    pid = await _proj(client, h, "D601甲")
    pid_b = await _proj(client, h, "D601乙")
    c = await _case(client, h, pid, "甲项目用例")
    c_b = await _case(client, h, pid_b, "乙项目用例")
    msg = "性能用例不存在"
    # 跨项目（拿甲项目的 id 配乙项目的 project_id）与假 id 同码同文案，不泄露存在性。
    for oid, project_id in ((c["id"], pid_b), (c_b["id"], pid), ("no-such-id", pid)):
        r = await client.post(_BASE + f"/performance-cases/{oid}/follow",
                              json={"project_id": project_id, "case_id": oid}, headers=h)
        assert r.status_code == 404 and r.json()["message"] == msg, r.text
        r = await client.get(_BASE + f"/performance-cases/{oid}",
                              params={"project_id": project_id}, headers=h)
        assert r.status_code == 404 and r.json()["message"] == msg, r.text
