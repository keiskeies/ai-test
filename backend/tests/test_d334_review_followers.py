"""D334 判据刀：评审关注人 + 评审批量移模块（审计 A7 两腿）。

为什么单独一份：形状与 D333 同源（关注表 = 复合主键 + 冗余 project_id + 零外键），
但评审域有两条**别处没有**的差别，值得逐条钉而不是「D333 测过了」：

1. 评审**没有回收站**，`review_delete` 是硬删 → 关注行必须跟着走，不存在 D333 那条
   「软删不清、恢复后关注还在」的分叉。
2. `review_batch_move` 动的是**评审挂哪个模块节点**（MS 那句 SQL 是
   `update test_case_review set node_id=?, node_path=?`，
   `ExtTestCaseReviewMapper.xml:225`），不是「把用例在评审之间搬」——后者本仓早已由
   `review_case_associate` + `review_case_batch_disassociate` 覆盖，不是缺口。这条
   口径写进测试，免得下一位（含下一轮的我）把它当成「A7 没做完」。

钉的契约：

1. **模型 ↔ 迁移一致**：列集合、复合主键、无外键、project_id 索引，从 ORM 与真库各读一遍。
2. **幂等 + 现查计数**：重复关注仍一行；取关未关注不是错误。
3. **详情两问现查**：`followed` 随人翻、`follower_count` 不因人而异；写路径回执
   （create/update）**不带** followed——它没查关注表，给了值就是假话。
4. **列表标志位 + `followed_by_me` 是项目内的视图轴**：`total` 吃同一份条件。
5. **级联**：硬删清净关注行；**别的评审的关注行不许被牵连**。
6. **权限**：写副作用走 `review:review:update`，READONLY 能读 followed 但不能改。
7. **批量移动**：全有或全无（任一不存在 → 404 整批不动）、重复 id 422、
   `module_id=null` = 移到未分类、跨项目模块 404、回收中的模块 404、
   批次内不存在的 id 与合法 id 混在一起时**一行都不动**。

`CASE_REVIEW` **不进** `SUBSCRIPTION_OBJECT_TYPES` 这条裁定（§125.4 同款）不在此重复钉：
词表内容已由 `test_d320_subscription_models.py` 逐字钉死，再写一条「没往词表里加」只是
同一件事的第二份手抄。
"""
from __future__ import annotations

import pathlib
import re

from sqlalchemy import inspect, text

_BASE = "/api/v1"

_TABLE = "case_review_follower"


# ---------- 建资产的薄壳（形状照 test_d194_case_review.py，不跨域复用 helper）----------

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _module(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/case-review-modules",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _review(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/case-reviews",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _get(client, h, pid: str, rid: str):
    return await client.get(_BASE + f"/case-reviews/{rid}",
                            params={"project_id": pid}, headers=h)


async def _follow(client, h, pid: str, rid: str, *, off: bool = False):
    return await client.post(_BASE + f"/case-reviews/{rid}/{'unfollow' if off else 'follow'}",
                             json={"project_id": pid, "review_id": rid}, headers=h)


async def _count(conn, sql: str, **params) -> int:
    return int((await conn.execute(text(sql), params)).scalar_one())


async def _updated_by(conn, rid: str) -> str | None:
    return (await conn.execute(
        text("SELECT updated_by FROM case_review WHERE id=:i"), {"i": rid})).scalar_one()


# ---------- ① 模型 ↔ 迁移一致 ----------

async def test_follower_table_matches_orm_declaration(conn) -> None:
    """列集合、复合主键、无外键、project_id 索引四件事从 ORM 与真库各读一遍。

    任一边单独跑都是绿的：模型加列而迁移忘建 → 模型测试绿（不碰 DDL）；迁移建表而
    模型忘声明 → 迁移 down 校验绿（只看表在不在）。只有对表会响。
    """
    from app.modules.review.models import CaseReviewFollower

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "cols": {c["name"] for c in insp.get_columns(_TABLE)},
            "pk": sorted(insp.get_pk_constraint(_TABLE)["constrained_columns"]),
            "fk": insp.get_foreign_keys(_TABLE),
            "idx": {i["name"] for i in insp.get_indexes(_TABLE)},
        }

    got = await conn.run_sync(_read)
    declared = {c.key for c in CaseReviewFollower.__table__.columns}
    assert declared == got["cols"], (
        f"{_TABLE} 模型声明 {sorted(declared)} ≠ 库里实际 {sorted(got['cols'])}")
    assert got["pk"] == ["review_id", "user_id"], f"{_TABLE} 主键不是 (评审, 用户)"
    assert got["fk"] == [], f"{_TABLE} 出现外键：全仓零外键纪律被破，级联得改回显式删"
    assert f"ix_{_TABLE}_project_id" in got["idx"], f"{_TABLE} 少了 project_id 索引"


def test_migration_0076_builds_exactly_this_table() -> None:
    """迁移、模型、测试三处各写一遍同一个表名字符串——漂移就是只在运行期炸的错。"""
    versions = pathlib.Path(__file__).resolve().parents[1] / "migrations" / "versions"
    src = (versions / "0076_review_follower.py").read_text(encoding="utf-8")
    built = set(re.findall(r'"(case_[a-z_]*follower)"', src))
    assert built == {_TABLE}, f"0076 建的是 {sorted(built)}"
    assert 'down_revision: str | None = "0075"' in src, "0076 必须接在 0075 之后"


# ---------- ② 幂等 + 现查计数 ----------

async def test_follow_is_idempotent_and_count_is_live(client, conn, make_user) -> None:
    _, h = await make_user("d334a", admin=True)
    pid = await _proj(client, h, "D334幂等")
    r = await _review(client, h, pid, "幂等评审")
    rid = r["id"]

    res = await _follow(client, h, pid, rid)
    assert res.status_code == 200, res.text
    assert res.json() == {"following": True, "follower_count": 1}
    res = await _follow(client, h, pid, rid)
    assert res.json() == {"following": True, "follower_count": 1}, "重复关注不是再插一行"
    assert await _count(conn, f"SELECT COUNT(*) FROM {_TABLE} WHERE review_id=:o", o=rid) == 1

    res = await _follow(client, h, pid, rid, off=True)
    assert res.json() == {"following": False, "follower_count": 0}
    res = await _follow(client, h, pid, rid, off=True)
    assert res.json() == {"following": False, "follower_count": 0}, "未关注不是错误状态"


# ---------- ③ 详情现查 + 写路径回执不撒谎 ----------

async def test_detail_followed_is_per_user_and_write_receipt_stays_silent(
    client, make_user,
) -> None:
    """`followed` 是「当前登录人」的属性：换人看要翻 False，而 count 不因人而异。

    顺带钉另一头：create/update 的回执**没有** followed 键。出参拆两张就是为了让写路径
    拿不到这个字段——若哪天有人把它塞回共用的 ReviewOut，那一路没人查关注表、只能默认
    False，于是「我刚点完关注，改个描述回执告诉我没关注」。
    """
    _, h = await make_user("d334b", admin=True)
    other, oh = await make_user("d334b2")
    pid = await _proj(client, h, "D334现查")
    await _member(client, h, pid, other.id, "READONLY")
    rid = (await _review(client, h, pid, "现查评审"))["id"]
    assert (await _follow(client, h, pid, rid)).status_code == 200

    mine = (await _get(client, h, pid, rid)).json()
    theirs = (await _get(client, oh, pid, rid)).json()
    assert (mine["followed"], mine["follower_count"]) == (True, 1)
    assert (theirs["followed"], theirs["follower_count"]) == (False, 1), "count 不因人而异"

    created = await client.post(_BASE + "/case-reviews",
                                json={"project_id": pid, "name": "写路径回执"}, headers=h)
    assert created.status_code == 201, created.text
    assert "followed" not in created.json(), "写路径回执不许带它没查过的字段"
    patched = await client.patch(_BASE + f"/case-reviews/{rid}",
                                 json={"project_id": pid, "review_id": rid,
                                       "description": "改个描述"}, headers=h)
    assert patched.status_code == 200, patched.text
    assert "followed" not in patched.json()
    # 但详情仍要说真话：改名不该把关注洗掉。
    assert (await _get(client, h, pid, rid)).json()["followed"] is True


# ---------- ④ 列表标志位 + followed_by_me 是项目内的视图轴 ----------

async def test_list_rows_flag_followed_and_view_axis_is_project_scoped(client, make_user) -> None:
    """两类行都要有（一 True 一 False）：单行夹具下「把所有行标成已关注」与正确实现同解。"""
    _, h = await make_user("d334c", admin=True)
    pid = await _proj(client, h, "D334列表甲")
    other = await _proj(client, h, "D334列表乙")
    a = await _review(client, h, pid, "甲")
    await _review(client, h, pid, "乙")
    c = await _review(client, h, pid, "丙")
    await _review(client, h, other, "别项目的评审")
    for rid in (a["id"], c["id"]):
        assert (await _follow(client, h, pid, rid)).status_code == 200

    body = (await client.get(_BASE + "/case-reviews",
                             params={"project_id": pid, "size": 50}, headers=h)).json()
    assert {i["name"]: i["followed"] for i in body["items"]} == {"甲": True, "乙": False, "丙": True}

    # 走页码路径才断 total：键集路径故意不数全表、total 键整个摘掉（errors.Page 的 D47-b 口径）。
    view = (await client.get(_BASE + "/case-reviews",
                             params={"project_id": pid, "followed_by_me": "true",
                                     "current": 1, "size": 50}, headers=h)).json()
    assert sorted(i["name"] for i in view["items"]) == ["丙", "甲"]
    assert view["total"] == 2, "total 吃同一份条件，不是筛后本地截断"

    # 视图轴按项目收：同一个人在甲项目关注的行不该漏进乙项目的列表。
    cross = (await client.get(_BASE + "/case-reviews",
                              params={"project_id": other, "followed_by_me": "true",
                                      "size": 50}, headers=h)).json()
    assert cross["items"] == [], "子查询漏了 project_id 就会把别项目的关注也算进来"

    # 与其他「我」轴并行 AND，而不是互相替代。
    combo = (await client.get(_BASE + "/case-reviews",
                              params={"project_id": pid, "followed_by_me": "true",
                                      "created_by_me": "true"}, headers=h)).json()
    assert len(combo["items"]) == 2
    none = (await client.get(_BASE + "/case-reviews",
                             params={"project_id": pid, "followed_by_me": "true",
                                     "created_by_me": "false", "reviewing_me": "true"},
                             headers=h)).json()
    assert none["items"] == [], "我不是任何一条的评审人，叠加后应为空"

    bad = await client.get(_BASE + "/case-reviews",
                           params={"project_id": pid, "followed_by_me": "maybe"}, headers=h)
    assert bad.status_code == 422, "布尔参数写错格式由框架拒，不静默当 False"


# ---------- ⑤ 级联：硬删清净，且只清自己那条 ----------

async def test_delete_cascades_followers_without_touching_others(client, conn, make_user) -> None:
    """评审是硬删（没有回收站这条路），所以关注行必须跟着走。

    另一半判据同样重要：**别条评审的关注行不许被牵连**。只断言「删完是 0」的话，
    「把所有关注行都删掉」这种实现照样绿。
    """
    _, h = await make_user("d334d", admin=True)
    pid = await _proj(client, h, "D334级联")
    doomed = await _review(client, h, pid, "待删评审")
    keeper = await _review(client, h, pid, "留下评审")
    for r in (doomed, keeper):
        assert (await _follow(client, h, pid, r["id"])).status_code == 200
    assert await _count(conn, f"SELECT COUNT(*) FROM {_TABLE}") == 2

    res = await client.post(_BASE + f"/case-reviews/{doomed['id']}/delete",
                            json={"project_id": pid, "review_id": doomed["id"],
                                  "confirm_name": "待删评审"}, headers=h)
    assert res.status_code == 200, res.text
    assert await _count(conn, f"SELECT COUNT(*) FROM {_TABLE} WHERE review_id=:o",
                        o=doomed["id"]) == 0, "硬删评审留下无人可读的孤儿关注行"
    assert await _count(conn, f"SELECT COUNT(*) FROM {_TABLE} WHERE review_id=:o",
                        o=keeper["id"]) == 1, "级联删过界：别人的关注行被一起清了"
    assert (await _get(client, h, pid, keeper["id"])).json()["followed"] is True


# ---------- ⑥ 权限：写副作用不借读位 ----------

async def test_follow_needs_write_perm_and_readonly_can_still_read(client, make_user) -> None:
    """READONLY 能读 followed（详情要告诉他「你没关注」），但不能改关注。

    这条腿也是形状哨兵 `test_d110_read_perm_write_sentinel.py` 的队友：follow 的装饰器
    perm 若是 `:read`，那边按「POST + perm 以 :read 结尾 ⇒ 必须写理由」直接红。
    """
    _, h = await make_user("d334e", admin=True)
    ro, rh = await make_user("d334e2")
    pid = await _proj(client, h, "D334权限")
    await _member(client, h, pid, ro.id, "READONLY")
    rid = (await _review(client, h, pid, "权限评审"))["id"]

    deny = await _follow(client, rh, pid, rid)
    assert deny.status_code == 403, deny.text
    assert deny.json()["details"]["perm"] == "review:review:update"
    deny = await _follow(client, rh, pid, rid, off=True)
    assert deny.status_code == 403, deny.text
    assert deny.json()["details"]["perm"] == "review:review:update"

    # 读侧不拦：只读角色也要看得见关注态（不然那一枚星只能盲画）。
    assert (await _get(client, rh, pid, rid)).json()["followed"] is False
    assert (await _follow(client, h, pid, rid)).status_code == 200
    assert (await _get(client, rh, pid, rid)).json()["follower_count"] == 1

    # 批量移动同理走写位。
    move = await client.post(_BASE + "/case-reviews/batch-move",
                             json={"project_id": pid, "review_ids": [rid], "module_id": None},
                             headers=rh)
    assert move.status_code == 403, move.text
    assert move.json()["details"]["perm"] == "review:review:update"


# ---------- ⑦ 批量移模块 ----------

async def test_batch_move_requires_at_least_one_id(client, make_user) -> None:
    _, h = await make_user("d334f", admin=True)
    pid = await _proj(client, h, "D334批量入参")
    for body, why in [
        ({"project_id": pid, "review_ids": []}, "空批次没有可移动的东西，422 比静默 moved=0 诚实"),
        ({"project_id": pid}, "缺 review_ids"),
    ]:
        res = await client.post(_BASE + "/case-reviews/batch-move", json=body, headers=h)
        assert res.status_code == 422, f"{why}：{res.status_code} {res.text}"
    rid = (await _review(client, h, pid, "重复id评审"))["id"]
    dup = await client.post(_BASE + "/case-reviews/batch-move",
                            json={"project_id": pid, "review_ids": [rid, rid],
                                  "module_id": None}, headers=h)
    assert dup.status_code == 422, "重复 id 整批拒，而不是悄悄去重"
    assert dup.json()["code"] == "validation_failed"


async def test_batch_move_is_all_or_nothing(client, conn, make_user) -> None:
    """批次里混一条不存在的 id ⇒ 整批一行不动。

    反向也要钉：真存在的两条要真的移动成功，否则「404 然后什么都不做」可以由
    「根本没接数据库」实现。
    """
    admin, h = await make_user("d334g", admin=True)
    peer, ph = await make_user("d334g2", admin=True)  # 第二个人只用于「换人改名」这一步
    pid = await _proj(client, h, "D334批量原子")
    mid = await _module(client, h, pid, "目标模块")
    a = await _review(client, h, pid, "甲")
    b = await _review(client, h, pid, "乙")

    res = await client.post(_BASE + "/case-reviews/batch-move",
                            json={"project_id": pid, "review_ids": [a["id"], "不存在的id",
                                                                    b["id"]],
                                  "module_id": mid}, headers=h)
    assert res.status_code == 404, res.text
    assert res.json()["code"] == "not_found"
    assert res.json()["details"]["review_ids"] == ["不存在的id"]
    for r in (a, b):
        assert (await _get(client, h, pid, r["id"])).json()["module_id"] is None, \
            "404 的批次不许留下半批已移动"

    ok = await client.post(_BASE + "/case-reviews/batch-move",
                           json={"project_id": pid, "review_ids": [a["id"], b["id"]],
                                 "module_id": mid}, headers=h)
    assert ok.status_code == 200, ok.text
    assert ok.json() == {"moved": 2}
    for r in (a, b):
        assert (await _get(client, h, pid, r["id"])).json()["module_id"] == mid

    # 移到未分类：module_id=null（与单条 PATCH 的 module_set + null 同口径）。
    back = await client.post(_BASE + "/case-reviews/batch-move",
                             json={"project_id": pid, "review_ids": [a["id"]],
                                   "module_id": None}, headers=h)
    assert back.status_code == 200 and back.json() == {"moved": 1}
    assert (await _get(client, h, pid, a["id"])).json()["module_id"] is None
    assert (await _get(client, h, pid, b["id"])).json()["module_id"] == mid, "只动勾的那条"

    # 左树取数轴要能真的按新模块筛出来，否则「移动」只是改了个没人读的字段。
    rows = (await client.get(_BASE + "/case-reviews",
                             params={"project_id": pid, "module_id": mid}, headers=h)).json()
    assert [i["name"] for i in rows["items"]] == ["乙"]
    unfiled = (await client.get(_BASE + "/case-reviews",
                                params={"project_id": pid, "unfiled_only": "true"},
                                headers=h)).json()
    assert [i["name"] for i in unfiled["items"]] == ["甲"]
    # updated_by 要跟着动：批量写路径不写审计字段的话，列表「更新人」会一直停在创建人，
    # 而「谁最后动的这条」在评审页是唯一可观测的追责入口。
    #
    # 两段各钉一个方向，缺一就恒绿：这两条评审本来就是 admin 建的，updated_by 从建好
    # 起就等于 admin.id —— 只断言「等于 admin」的话，删掉 `r.updated_by = ctx.user_id`
    # 照样满足（变异驱动 N12 实测 APPLIED_GREEN 才照出来）。所以先让**别人**动一次。
    by_peer = await client.post(_BASE + "/case-reviews/batch-move",
                                json={"project_id": pid, "review_ids": [a["id"]],
                                      "module_id": mid}, headers=ph)
    assert by_peer.status_code == 200 and by_peer.json() == {"moved": 1}
    assert await _updated_by(conn, a["id"]) == peer.id, "换人批量移动后 updated_by 还是创建人"

    by_admin = await client.post(_BASE + "/case-reviews/batch-move",
                                 json={"project_id": pid, "review_ids": [a["id"]],
                                       "module_id": None}, headers=h)
    assert by_admin.status_code == 200 and by_admin.json() == {"moved": 1}
    assert await _updated_by(conn, a["id"]) == admin.id, "自己批量移动后 updated_by 没落到自己"
    assert await _updated_by(conn, b["id"]) == admin.id, "只有被点的 a 换了人，b 停在上一批"


async def test_batch_move_rejects_foreign_and_recycled_modules(client, make_user) -> None:
    """目标模块必须存在、属于本项目、且不在回收站。

    跨项目那条最要紧：不验项目归属，「批量移动」就成了往别人项目塞评审的后门。
    回收模块那条与单条 `review_update` 同口径——移到一棵看不见的树里不是移动而是丢弃。
    """
    _, h = await make_user("d334h", admin=True)
    pid = await _proj(client, h, "D334甲项目")
    pid_b = await _proj(client, h, "D334乙项目")
    foreign = await _module(client, h, pid_b, "别项目模块")
    rid = (await _review(client, h, pid, "被移动的评审"))["id"]

    res = await client.post(_BASE + "/case-reviews/batch-move",
                            json={"project_id": pid, "review_ids": [rid],
                                  "module_id": foreign}, headers=h)
    assert res.status_code == 404, res.text
    assert res.json()["details"] == {"module_id": foreign}
    assert (await _get(client, h, pid, rid)).json()["module_id"] is None

    # 回收站里的模块：先建一个空的直接回收（模块非空回收是 review_module_delete 自己的
    # 判据，d194 已钉），再试着往这棵看不见的树里塞评审。
    tmp = await _module(client, h, pid, "将被回收的模块")
    rec = await client.post(_BASE + f"/case-review-modules/{tmp}/delete",
                            json={"project_id": pid, "module_id": tmp}, headers=h)
    assert rec.status_code == 200, rec.text

    res = await client.post(_BASE + "/case-reviews/batch-move",
                            json={"project_id": pid, "review_ids": [rid], "module_id": tmp},
                            headers=h)
    assert res.status_code == 404, "移到回收模块必须拒：那等于把评审藏进看不见的树里"
    assert (await _get(client, h, pid, rid)).json()["module_id"] is None


async def test_batch_move_across_projects_cannot_reach_other_reviews(client, make_user) -> None:
    """带别人的评审 id ⇒ 404 且整批不动（否则批量口成了跨项目写入口）。"""
    _, h = await make_user("d334i", admin=True)
    pid = await _proj(client, h, "D334本方")
    pid_b = await _proj(client, h, "D334对方")
    mid = await _module(client, h, pid, "本方模块")
    mine = await _review(client, h, pid, "本方评审")
    theirs = await _review(client, h, pid_b, "对方评审")

    res = await client.post(_BASE + "/case-reviews/batch-move",
                            json={"project_id": pid, "review_ids": [mine["id"], theirs["id"]],
                                  "module_id": mid}, headers=h)
    assert res.status_code == 404, res.text
    assert res.json()["details"]["review_ids"] == [theirs["id"]]
    assert (await _get(client, h, pid, mine["id"])).json()["module_id"] is None
    assert (await _get(client, h, pid_b, theirs["id"])).json()["module_id"] is None
