"""D333 判据刀：接口域关注人三类（`api_definition` / `api_case` / `scenario`）。

为什么单独一份而不是并进 D234 那套：三类对象共用同一张表的**形状**，但每张表的
可达性闸门各不相同（定义看 `assert_row_visible`、用例还跟着定义的死活、场景的详情
拒绝回收站而关注端点刻意不拒）。把这些差异摊在一张文件里逐类钉，比在三份文件里
各写一遍「幂等」更能暴露「某一类漏接」。

钉的契约：

1. **模型 ↔ 迁移一致**（§126 记的洞：全仓没有任何门比对 `Base.metadata` 与真库）。
   三张表的列、复合主键、无外键，同时从 ORM 声明与 alembic 建出来的库里各读一遍比对。
   这条一红就是「模型加了列而迁移忘了」或反之——正是那条静默失效的形状。
2. **幂等**：重复关注仍一行、重复取关不报错，`follower_count` 是操作后现查的行数。
3. **两问都现查**：详情的 followed / follower_count 不存冗余列；换人看同一条
   followed 翻 False 而 count 不变。
4. **列表行 followed 如实 + `followed_by_me` 是项目内的视图轴**：子查询带 project_id，
   我在 A 项目关注的行不会漏进 B 项目的列表；`total` 吃同一份条件。
5. **跨项目与不存在同码**：三处 404 文案一致，不泄露存在性。
6. **级联**：三类彻底删除各自清净关注行；**定义 purge 连带清掉随它一起物理删的用例
   关注行**（漏了就是无人可读的孤儿行）；软删不清（恢复后关注还在）。
7. **回收站里的三类对象仍可关注/取关**：回收站列表照样带 followed，那枚星必须摘得掉
   （前端 api.tsx / CaseList.tsx / scenes.tsx 的回收站视图都画了星，靠的就是这条）。
8. **权限**：写副作用走写位，READONLY 能读 followed 但不能改关注。

§125.4 的裁定（三类关注对象**不进** `SUBSCRIPTION_OBJECT_TYPES`）不在这里重复钉：
词表内容已由 `test_d320_subscription_models.py:88` 逐字钉死，再加一条「没往词表里加」
的门只是同一件事的第二份手抄。
"""
from __future__ import annotations

import pathlib
import re

from sqlalchemy import inspect, text

_BASE = "/api/v1"

_GRAPHS = {"version": 1, "nodes": [{"key": "n1", "kind": "sleep", "config": {"ms": 1}, "name": "停"}]}

# (表名, 对象列, ORM 声明处)
_TABLES: tuple[tuple[str, str], ...] = (
    ("api_definition_follower", "definition_id"),
    ("api_case_follower", "case_id"),
    ("scenario_follower", "scenario_id"),
)


# ---------- 建资产的薄壳（形状照各域自己的测试，不跨域复用 helper）----------

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _mkdef(client, h, pid, name="查询订单") -> dict:
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": name, "method": "GET", "path": "/order",
        "request": {"method": "GET", "url": "http://t/order"}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mkcase(client, h, pid, did, name="默认用例") -> dict:
    r = await client.post(_BASE + "/api-cases",
                          json={"project_id": pid, "definition_id": did, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mksce(client, h, pid, name="登录场景") -> dict:
    r = await client.post(_BASE + "/scenarios",
                          json={"project_id": pid, "name": name, "step_graph": _GRAPHS}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _count(conn, sql: str, **params) -> int:
    return int((await conn.execute(text(sql), params)).scalar_one())


# ---------- ① 模型 ↔ 迁移一致（全仓没有这道门，只有这里钉）----------

async def test_three_tables_match_their_orm_declarations(conn) -> None:
    """列集合、复合主键、无外键三件事同时从 ORM 与真库各读一遍。

    任一边单独跑都是绿的：模型加了列而迁移忘建 → 模型测试绿（不碰 DDL）；
    迁移建了表而模型忘声明 → 迁移 down 校验绿（只看表在不在）。只有对表能抓。
    """
    from app.modules.api_test.models import ApiCaseFollower, ApiDefinitionFollower
    from app.modules.scenario.models import ScenarioFollower

    models = {
        "api_definition_follower": ApiDefinitionFollower,
        "api_case_follower": ApiCaseFollower,
        "scenario_follower": ScenarioFollower,
    }

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        out = {}
        for t in models:
            out[t] = {
                "cols": {c["name"] for c in insp.get_columns(t)},
                "pk": sorted(insp.get_pk_constraint(t)["constrained_columns"]),
                "fk": insp.get_foreign_keys(t),
                "idx": {i["name"] for i in insp.get_indexes(t)},
            }
        return out

    got = await conn.run_sync(_read)
    for table, obj_col in _TABLES:
        declared = {c.key for c in models[table].__table__.columns}
        assert declared == got[table]["cols"], (
            f"{table} 模型声明 {sorted(declared)} ≠ 库里实际 {sorted(got[table]['cols'])}"
            "（模型加列忘写迁移，或迁移建列忘改模型——全仓没有别的门会响）")
        assert got[table]["pk"] == sorted([obj_col, "user_id"]), f"{table} 主键不是 (对象, 用户)"
        assert got[table]["fk"] == [], f"{table} 出现外键：全仓零外键纪律被破，级联得改回显式删"
        assert f"ix_{table}_project_id" in got[table]["idx"], f"{table} 少了 project_id 索引"


def test_migration_0075_builds_exactly_these_three_tables() -> None:
    """迁移文件里写的表名必须与模型/测试用的三个名字逐字相同——三处各写一遍同一个字符串，
    漂移就是「迁移建了 A 表、代码查 B 表」那种只在运行期炸的错。"""
    versions = pathlib.Path(__file__).resolve().parents[1] / "migrations" / "versions"
    src = (versions / "0075_api_follower.py").read_text(encoding="utf-8")
    built = set(re.findall(r'"([a-z_]*_follower)"', src))
    assert built == {t for t, _ in _TABLES}, f"0075 建的是 {sorted(built)}"


# ---------- ② 幂等 + 现查计数 ----------

async def test_follow_is_idempotent_for_all_three_kinds(client, conn, make_user) -> None:
    _, h = await make_user("d333a", admin=True)
    pid = await _proj(client, h, "D333幂等")
    d = await _mkdef(client, h, pid)
    c = await _mkcase(client, h, pid, d["id"])
    s = await _mksce(client, h, pid)
    targets = [(d["id"], "api-definitions", "definition_id", "api_definition_follower"),
               (c["id"], "api-cases", "case_id", "api_case_follower"),
               (s["id"], "scenarios", "scenario_id", "scenario_follower")]
    for obj_id, seg, field, table in targets:
        body = {"project_id": pid, field: obj_id}
        r = await client.post(_BASE + f"/{seg}/{obj_id}/follow", json=body, headers=h)
        assert r.status_code == 200, r.text
        assert r.json() == {"following": True, "follower_count": 1}
        r = await client.post(_BASE + f"/{seg}/{obj_id}/follow", json=body, headers=h)
        assert r.json() == {"following": True, "follower_count": 1}, "重复关注不是再插一行"
        assert await _count(conn, f"SELECT COUNT(*) FROM {table} WHERE {field}=:o", o=obj_id) == 1
        r = await client.post(_BASE + f"/{seg}/{obj_id}/unfollow", json=body, headers=h)
        assert r.json() == {"following": False, "follower_count": 0}
        r = await client.post(_BASE + f"/{seg}/{obj_id}/unfollow", json=body, headers=h)
        assert r.json() == {"following": False, "follower_count": 0}, "未关注不是错误状态"


# ---------- ③ 详情两问现查 ----------

async def test_detail_followed_is_per_user_while_count_is_not(client, make_user) -> None:
    _, h = await make_user("d333b", admin=True)
    other, oh = await make_user("d333b2")
    pid = await _proj(client, h, "D333现查")
    await _member(client, h, pid, other.id, "READONLY")
    d = await _mkdef(client, h, pid)
    c = await _mkcase(client, h, pid, d["id"])
    s = await _mksce(client, h, pid)
    for oid, seg, body in [(d["id"], "api-definitions", {"project_id": pid, "definition_id": d["id"]}),
                           (c["id"], "api-cases", {"project_id": pid, "case_id": c["id"]}),
                           (s["id"], "scenarios", {"project_id": pid, "scenario_id": s["id"]})]:
        assert (await client.post(_BASE + f"/{seg}/{oid}/follow", json=body, headers=h)).status_code == 200

    mine = (await client.get(_BASE + f"/api-definitions/{d['id']}",
                             params={"project_id": pid}, headers=h)).json()
    theirs = (await client.get(_BASE + f"/api-definitions/{d['id']}",
                               params={"project_id": pid}, headers=oh)).json()
    assert (mine["followed"], mine["follower_count"]) == (True, 1)
    assert (theirs["followed"], theirs["follower_count"]) == (False, 1), "count 不因人而异"

    mine = (await client.get(_BASE + f"/api-cases/{c['id']}",
                             params={"project_id": pid}, headers=h)).json()
    theirs = (await client.get(_BASE + f"/api-cases/{c['id']}",
                               params={"project_id": pid}, headers=oh)).json()
    assert (mine["followed"], mine["follower_count"]) == (True, 1)
    assert (theirs["followed"], theirs["follower_count"]) == (False, 1)

    mine = (await client.get(_BASE + f"/scenarios/{s['id']}",
                             params={"project_id": pid}, headers=h)).json()
    theirs = (await client.get(_BASE + f"/scenarios/{s['id']}",
                               params={"project_id": pid}, headers=oh)).json()
    assert (mine["followed"], mine["follower_count"]) == (True, 1)
    assert (theirs["followed"], theirs["follower_count"]) == (False, 1)


# ---------- ④ 列表标志位 + followed_by_me 是项目内的视图轴 ----------

async def test_list_rows_flag_followed_and_view_axis_is_project_scoped(client, make_user) -> None:
    _, h = await make_user("d333c", admin=True)
    pid = await _proj(client, h, "D333列表甲")
    other = await _proj(client, h, "D333列表乙")
    d1 = await _mkdef(client, h, pid, "甲")
    await _mkdef(client, h, pid, "乙")
    d3 = await _mkdef(client, h, pid, "丙")
    for oid in (d1["id"], d3["id"]):
        await client.post(_BASE + f"/api-definitions/{oid}/follow",
                          json={"project_id": pid, "definition_id": oid}, headers=h)

    body = (await client.get(_BASE + "/api-definitions",
                             params={"project_id": pid, "size": 50}, headers=h)).json()
    assert {i["name"]: i["followed"] for i in body["items"]} == {"甲": True, "乙": False, "丙": True}

    view = (await client.get(_BASE + "/api-definitions",
                             params={"project_id": pid, "followed_by_me": "true", "current": 1,
                                     "size": 50},
                             headers=h)).json()
    assert sorted(i["name"] for i in view["items"]) == ["丙", "甲"]
    # 走页码路径才断 total：键集路径故意不数全表、total 键整个摘掉（errors.Page 的 D47-b 口径）。
    # 在这里用 current=1 不是绕路，而是「total 吃同一份筛选条件」这条判据唯一可观测的入口。
    assert view["total"] == 2, "total 吃同一份条件，不是筛后本地截断"

    # 视图轴按项目收：同一个人、另一个项目，一条都不该出现（我在甲项目关注的行不是乙项目的）。
    cross = (await client.get(_BASE + "/api-definitions",
                              params={"project_id": other, "followed_by_me": "true", "size": 50},
                              headers=h)).json()
    assert cross["items"] == []

    # 用例列表同一条视图轴。**两类都要有**：只有一行 followed=True 时，「把所有行都标成
    # 已关注」这种 bug 与正确实现给出同一个字典——负对照不是可选的装饰。
    c1 = await _mkcase(client, h, pid, d1["id"], "用例甲")
    await _mkcase(client, h, pid, d1["id"], "用例乙")
    await client.post(_BASE + f"/api-cases/{c1['id']}/follow",
                      json={"project_id": pid, "case_id": c1["id"]}, headers=h)
    rows = (await client.get(_BASE + "/api-cases",
                             params={"project_id": pid, "size": 50}, headers=h)).json()["items"]
    assert {i["name"]: i["followed"] for i in rows} == {"用例甲": True, "用例乙": False}
    only = (await client.get(_BASE + "/api-cases",
                             params={"project_id": pid, "followed_by_me": "true"},
                             headers=h)).json()["items"]
    assert [i["name"] for i in only] == ["用例甲"]

    s1 = await _mksce(client, h, pid, "场景甲")
    await _mksce(client, h, pid, "场景乙")
    await client.post(_BASE + f"/scenarios/{s1['id']}/follow",
                      json={"project_id": pid, "scenario_id": s1["id"]}, headers=h)
    rows = (await client.get(_BASE + "/scenarios",
                             params={"project_id": pid, "size": 50}, headers=h)).json()
    assert {i["name"]: i["followed"] for i in rows["items"]} == {"场景甲": True, "场景乙": False}
    view = (await client.get(_BASE + "/scenarios",
                             params={"project_id": pid, "followed_by_me": "true", "current": 1},
                             headers=h)).json()
    assert [i["name"] for i in view["items"]] == ["场景甲"] and view["total"] == 1

    bad = await client.get(_BASE + "/scenarios",
                           params={"project_id": pid, "followed_by_me": "maybe"}, headers=h)
    assert bad.status_code == 422, "布尔参数写错格式由框架拒，不静默当 False"


# ---------- ⑤ 跨项目与不存在同码 ----------

async def test_cross_project_and_missing_share_the_same_404(client, make_user) -> None:
    _, h = await make_user("d333d", admin=True)
    pid = await _proj(client, h, "D333甲")
    pid_b = await _proj(client, h, "D333乙")
    fd = await _mkdef(client, h, pid_b, "别项目定义")
    fc = await _mkcase(client, h, pid_b, fd["id"], "别项目用例")
    fs = await _mksce(client, h, pid_b, "别项目场景")
    cases = [("api-definitions", fd["id"], "definition_id", "接口定义不存在"),
             ("api-cases", fc["id"], "case_id", "用例不存在"),
             ("scenarios", fs["id"], "scenario_id", "场景不存在")]
    for seg, oid, field, msg in cases:
        body = {"project_id": pid, field: oid}
        for verb in ("follow", "unfollow"):
            r = await client.post(_BASE + f"/{seg}/{oid}/{verb}", json=body, headers=h)
            assert r.status_code == 404 and r.json()["message"] == msg, f"{seg}/{verb}: {r.text}"
        r = await client.post(_BASE + f"/{seg}/no-such-id/{verb}",
                              json={**body, field: "no-such-id"}, headers=h)
        assert r.status_code == 404 and r.json()["message"] == msg, f"{seg} 假 id: {r.text}"


# ---------- ⑥ 级联：彻底删除清关注行，软删不清 ----------

async def test_purge_cascades_followers_for_all_three(client, conn, make_user) -> None:
    _, h = await make_user("d333e", admin=True)
    pid = await _proj(client, h, "D333级联")

    # 场景：软删不清，彻底删才清。
    s = await _mksce(client, h, pid, "待删场景")
    await client.post(_BASE + f"/scenarios/{s['id']}/follow",
                      json={"project_id": pid, "scenario_id": s["id"]}, headers=h)
    r = await client.post(_BASE + f"/scenarios/{s['id']}/delete",
                          json={"project_id": pid, "scenario_id": s["id"]}, headers=h)
    assert r.status_code == 200, r.text
    assert await _count(conn, "SELECT COUNT(*) FROM scenario_follower WHERE scenario_id=:o",
                        o=s["id"]) == 1, "回收 ≠ 解绑：恢复后关注还在"
    r = await client.post(_BASE + f"/scenarios/{s['id']}/purge",
                          json={"project_id": pid, "scenario_id": s["id"],
                                "confirm_name": s["name"]}, headers=h)
    assert r.status_code == 200, r.text
    assert await _count(conn, "SELECT COUNT(*) FROM scenario_follower WHERE scenario_id=:o",
                        o=s["id"]) == 0

    # 用例：单条彻底删除清自己的关注行。
    d = await _mkdef(client, h, pid, "待删宿主")
    c = await _mkcase(client, h, pid, d["id"], "待删用例")
    await client.post(_BASE + f"/api-cases/{c['id']}/follow",
                      json={"project_id": pid, "case_id": c["id"]}, headers=h)
    r = await client.post(_BASE + f"/api-cases/{c['id']}/delete",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + f"/api-cases/{c['id']}/purge",
                          json={"project_id": pid, "case_id": c["id"],
                                "confirm_name": c["name"]}, headers=h)
    assert r.status_code == 200, r.text
    assert await _count(conn, "SELECT COUNT(*) FROM api_case_follower WHERE case_id=:o",
                        o=c["id"]) == 0

    # 定义：清自己的关注行 **和** 随它一起物理删的用例关注行。
    d2 = await _mkdef(client, h, pid, "带用例的定义")
    c2 = await _mkcase(client, h, pid, d2["id"], "跟着一起删的用例")
    await client.post(_BASE + f"/api-definitions/{d2['id']}/follow",
                      json={"project_id": pid, "definition_id": d2["id"]}, headers=h)
    await client.post(_BASE + f"/api-cases/{c2['id']}/follow",
                      json={"project_id": pid, "case_id": c2["id"]}, headers=h)
    r = await client.post(_BASE + f"/api-definitions/{d2['id']}/delete",
                          json={"project_id": pid, "definition_id": d2["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + f"/api-definitions/{d2['id']}/purge",
                          json={"project_id": pid, "definition_id": d2["id"],
                                "confirm_name": d2["name"]}, headers=h)
    assert r.status_code == 200, r.text
    assert await _count(conn,
                        "SELECT COUNT(*) FROM api_definition_follower WHERE definition_id=:o",
                        o=d2["id"]) == 0
    assert await _count(conn, "SELECT COUNT(*) FROM api_case_follower WHERE case_id=:o",
                        o=c2["id"]) == 0, (
        "定义彻底删除会连带物理删它的用例；漏清用例关注行就留下一批指向不存在用例的孤儿，"
        "而 api_case_follower 没有任何入口读得到它们")


# ---------- ⑦ 回收站里那枚星摘得掉（三类都要）----------

async def test_recycled_scenario_is_still_followable(client, make_user) -> None:
    """回收站列表也带 followed，所以关注/取关端点不能沿用详情的「回收站 404」——
    否则用户在回收站页看到一颗星却永远点不动。"""
    _, h = await make_user("d333f", admin=True)
    pid = await _proj(client, h, "D333回收站")
    s = await _mksce(client, h, pid, "回收中的场景")
    assert (await client.post(_BASE + f"/scenarios/{s['id']}/follow",
                              json={"project_id": pid, "scenario_id": s["id"]},
                              headers=h)).status_code == 200
    r = await client.post(_BASE + f"/scenarios/{s['id']}/delete",
                          json={"project_id": pid, "scenario_id": s["id"]}, headers=h)
    assert r.status_code == 200, r.text

    rows = (await client.get(_BASE + "/scenarios",
                             params={"project_id": pid, "recycled": "true"}, headers=h)).json()
    assert [i["name"] for i in rows["items"]] == ["回收中的场景"]
    assert rows["items"][0]["followed"] is True, "回收站列表也要如实标出关注态"

    r = await client.post(_BASE + f"/scenarios/{s['id']}/unfollow",
                          json={"project_id": pid, "scenario_id": s["id"]}, headers=h)
    assert r.status_code == 200 and r.json() == {"following": False, "follower_count": 0}
    r = await client.post(_BASE + f"/scenarios/{s['id']}/follow",
                          json={"project_id": pid, "scenario_id": s["id"]}, headers=h)
    assert r.status_code == 200 and r.json() == {"following": True, "follower_count": 1}


async def test_recycled_definition_and_case_are_still_followable(client, make_user) -> None:
    """同一件事在接口域两类上也成立，而且**前端就靠它**：api.tsx 与 CaseList.tsx 在回收站视图
    照样画那枚星。这条一旦变红，那两页回收站里的星就是点不动的死把手（D234 对功能用例
    钉的是同一件事，见 test_d234_functional_case_follow.test_recycled_still_followable）。

    用例这条有个前置：回收的是**用例自己**，它的定义必须还活着——`_visible_case` 里
    assert_def_alive 会把「定义回收 → 用例整体不可达」判 404，那是另一条既有口径，
    不是关注这一刀引入的。所以两类各用一个定义：定义那腿回收它自己，用例那腿的定义留着。
    （第一版把两者挂在同一个定义上、先回收定义，用例那条腿就成了一条测「定义回收后
    用例不可达」的测试——名字在说关注，红的却是别的东西。）
    """
    _, h = await make_user("d333f2", admin=True)
    pid = await _proj(client, h, "D333回收站乙")
    d = await _mkdef(client, h, pid, "回收中的接口")
    keep = await _mkdef(client, h, pid, "活着的接口")
    c = await _mkcase(client, h, pid, keep["id"], "回收中的用例")
    for oid, seg, body in [(d["id"], "api-definitions",
                            {"project_id": pid, "definition_id": d["id"]}),
                           (c["id"], "api-cases", {"project_id": pid, "case_id": c["id"]})]:
        assert (await client.post(_BASE + f"/{seg}/{oid}/follow", json=body,
                                  headers=h)).status_code == 200

    r = await client.post(_BASE + f"/api-definitions/{d['id']}/delete",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + f"/api-cases/{c['id']}/delete",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200, r.text

    # 回收站列表两页都如实带 followed——前端那枚星的颜色就来自这里
    rows = (await client.get(_BASE + "/api-definitions",
                             params={"project_id": pid, "recycled": "true"}, headers=h)).json()
    assert [i["name"] for i in rows["items"]] == ["回收中的接口"]
    assert rows["items"][0]["followed"] is True
    rows = (await client.get(_BASE + "/api-cases",
                             params={"project_id": pid, "recycled": "true"}, headers=h)).json()
    assert [i["name"] for i in rows["items"]] == ["回收中的用例"]
    assert rows["items"][0]["followed"] is True

    # 摘得掉，也重新点得亮
    r = await client.post(_BASE + f"/api-definitions/{d['id']}/unfollow",
                          json={"project_id": pid, "definition_id": d["id"]}, headers=h)
    assert r.status_code == 200 and r.json() == {"following": False, "follower_count": 0}
    r = await client.post(_BASE + f"/api-cases/{c['id']}/unfollow",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200 and r.json() == {"following": False, "follower_count": 0}


# ---------- ⑧ 写副作用走写位 ----------

async def test_readonly_may_read_followed_but_not_change_it(client, make_user) -> None:
    _, h = await make_user("d333g", admin=True)
    pid = await _proj(client, h, "D333权限")
    d = await _mkdef(client, h, pid)
    c = await _mkcase(client, h, pid, d["id"])
    s = await _mksce(client, h, pid)
    ro, roh = await make_user("d333g_ro")
    await _member(client, h, pid, ro.id, "READONLY")

    assert (await client.post(_BASE + f"/api-definitions/{d['id']}/follow",
                              json={"project_id": pid, "definition_id": d["id"]},
                              headers=h)).status_code == 200
    for seg, oid, body, perm in [
        ("api-definitions", d["id"], {"project_id": pid, "definition_id": d["id"]}, "api:def:update"),
        ("api-cases", c["id"], {"project_id": pid, "case_id": c["id"]}, "api:case:update"),
        ("scenarios", s["id"], {"project_id": pid, "scenario_id": s["id"]}, "scenario:update"),
    ]:
        r = await client.post(_BASE + f"/{seg}/{oid}/follow", json=body, headers=roh)
        assert r.status_code == 403, r.text
        assert r.json()["details"]["perm"] == perm, "写副作用借了读位 = 只读角色能改关注行"
        r = await client.post(_BASE + f"/{seg}/{oid}/unfollow", json=body, headers=roh)
        assert r.status_code == 403, r.text

    # 只读角色照样读得到关注态（读详情不该被关注面挡）
    det = await client.get(_BASE + f"/api-definitions/{d['id']}",
                           params={"project_id": pid}, headers=roh)
    assert det.status_code == 200 and det.json()["followed"] is False

    _, stranger_h = await make_user("d333g_out")
    r = await client.post(_BASE + f"/api-definitions/{d['id']}/follow",
                          json={"project_id": pid, "definition_id": d["id"]}, headers=stranger_h)
    assert r.status_code == 403, r.text
