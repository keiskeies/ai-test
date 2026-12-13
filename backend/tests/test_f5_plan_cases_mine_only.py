"""F-5 判据刀：GET /plans/{plan_id}/cases 的 `mine_only`（只看指派给我的）。

计划原文写的是「前端按 executor_id/owner_id = me 筛选」，业主裁定改成**服务端谓词**，
理由就在下面第 ② 条用例钉的那件事里：这一页是服务端页码分页的，前端只能在已加载的
那一页里筛，于是必然出现两种谎——「共 N 条」说全量而表格画子集，以及「指派给我的在第 2
页 → 筛完是空表，用户读成我没被指派任何东西」。

只按 `executor_id` 一个字段筛：关联行（plan_case_link）没有 owner_id 列，「计划负责人」
是另一张表的另一个概念，参与 OR 会把「计划是某甲的」说成「这条由某甲执行」。

钉的契约：
1. **①只回指派给我的行**：三条关联（指派给我 / 指派给别人 / 未指派）→ `mine_only=true`
   只回第一条。未指派**不算**我的（「没指派给任何人」与「指派给我」是两件事）。
2. **②total 与 items 同一条尺子**（本条是这条端点的存在理由）：筛后 total=1，不是 3；
   size=1 时第 1 页 total 也是 1，越界页空 items + total=1。
3. **③回归钉**：不带 `mine_only` 与 `mine_only=false` 两条的 id 集合逐字等于改前的全量
   （默认值不许悄悄把默认视图改成「只看自己」）。
4. **身份只有 `ctx.user_id` 一个出处**：换一个人拿同一个 `mine_only=true` 拿到的是**他自己**
   那一条；而请求里塞 `user_id=<别人>` 不改变答案（入参没有这个字段，FastAPI 直接忽略——
   「能查别人的待办」这条攻击面必须由「参数不存在」堵住，不是由前端不拼这个参数堵住）。
5. **与 keyword / type 叠加**：三个条件同时生效，且叠加后 total 仍是三者交集的基数。

种子形状复用 test_plan_case_types 的直插法（被挂对象不是本刀的写入方；conftest 每用例
TRUNCATE 全表），指派走正牌写入口 plan_link_assign（本刀只动读侧，不直插 executor_id——
写入口的成员校验顺带当一次正对照：它认的人就是读面认的人）。
"""

from __future__ import annotations

from app.modules.api_test.models import ApiCase
from app.modules.ui_test.models import UiCase

_BASE = "/api/v1"


async def _admin(make_user, account: str) -> dict:
    """造数据的头：项目/计划/关联都用系统管理员，权限矩阵不归本刀（test_d183 gates 刀）。"""
    _, h = await make_user(account, admin=True)
    return h


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}", json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _seed_case(session, pid: str, row_id: str, name: str) -> None:
    session.add(ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name=name))
    await session.commit()


async def _link(client, h, pid: str, plan_id: str, subject_id: str,
                subject_type: str = "api_case") -> str:
    r = await client.post(_BASE + f"/plans/{plan_id}/case-links",
                          json={"project_id": pid, "subject_type": subject_type,
                                "subject_id": subject_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _assign(client, h, pid: str, plan_id: str, ids: list[str], executor: str | None) -> None:
    r = await client.post(_BASE + f"/plans/{plan_id}/case-links/assign",
                          json={"project_id": pid, "link_ids": ids, "executor_id": executor},
                          headers=h)
    assert r.status_code == 200, r.text


async def _cases(client, h, pid: str, plan_id: str, **params):
    """query 逐项传（GET 端点的标量都在 query 上；bool 走 str() → "True"/"False"，
    Pydantic 的宽松 bool 认这两种拼法，与前端 qs() 的 String(true)="true" 同解）。"""
    return await client.get(_BASE + f"/plans/{plan_id}/cases",
                            params=[("project_id", pid), ("type", "api")]
                            + [(k, str(v)) for k, v in params.items()],
                            headers=h)


async def _seed_three(client, h, session, pid: str, plan_id: str, me: str, other: str) -> dict[str, str]:
    """三条接口关联：mine / theirs / none（第三条刻意不指派——它是「未指派不算我的」的形状）。

    返回 {别名: link_id}。指派走 plan_link_assign（正牌写入口），未指派那条一次都不调它。
    """
    ids: dict[str, str] = {}
    for alias, sid, nm in (("mine", "f5-c1", "指派给我的接口"),
                           ("theirs", "f5-c2", "指派给别人的接口"),
                           ("none", "f5-c3", "还没指派的接口")):
        await _seed_case(session, pid, sid, nm)
        ids[alias] = await _link(client, h, pid, plan_id, sid)
    await _assign(client, h, pid, plan_id, [ids["mine"]], me)
    await _assign(client, h, pid, plan_id, [ids["theirs"]], other)
    return ids


async def test_mine_only_returns_only_rows_assigned_to_me(client, session, make_user) -> None:
    """① 三条关联里只回指派给我的那一条；② total 同步缩到 1（不是全集 3）。"""
    h = await _admin(make_user, "f50001")
    me, me_h = await make_user("f5_me")
    other, _oh = await make_user("f5_other")
    pid = await _proj(client, h, "F-5 只看我的")
    plan = await _plan(client, h, pid, "计划A")
    await _member(client, h, pid, me.id, "MEMBER")
    await _member(client, h, pid, other.id, "MEMBER")
    ids = await _seed_three(client, h, session, pid, plan["id"], me.id, other.id)

    r = await _cases(client, me_h, pid, plan["id"], mine_only="True")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["id"] for i in body["items"]] == [ids["mine"]], \
        "未指派（none）与指派给别人（theirs）都不许算「我的」"
    # ② 就是这一句：这一端点的存在意义。total 若是筛前的 3，分页脚按 3 页发下一跳，
    #    「共 3 条」与表里那一行对不上——正是裁定要避免的那句谎。
    assert body["total"] == 1, f"total 必须是筛选后的分母，实际 {body['total']}"
    assert body["items"][0]["executor_id"] == me.id, "回的行要自己就能自证是谁的"


async def test_mine_only_total_survives_paging(client, session, make_user) -> None:
    """②（续）筛后翻页：每页 total 恒为 1，越界页空 items + 真 total=1（不是 0、不是 3）。"""
    h = await _admin(make_user, "f50002")
    me, me_h = await make_user("f5_me2")
    other, _oh = await make_user("f5_other2")
    pid = await _proj(client, h, "F-5 筛后翻页")
    plan = await _plan(client, h, pid, "计划B")
    await _member(client, h, pid, me.id, "MEMBER")
    await _member(client, h, pid, other.id, "MEMBER")
    ids = await _seed_three(client, h, session, pid, plan["id"], me.id, other.id)

    p1 = await _cases(client, me_h, pid, plan["id"], mine_only="True", size="1", current="1")
    assert p1.status_code == 200, p1.text
    assert [i["id"] for i in p1.json()["items"]] == [ids["mine"]]
    assert p1.json()["total"] == 1, "size=1 的第 1 页 total 也要是筛后的 1"

    p2 = await _cases(client, me_h, pid, plan["id"], mine_only="True", size="1", current="2")
    assert p2.json()["items"] == [] and p2.json()["total"] == 1, \
        "越界页 = 空 items + 筛后真分母（D47-b 口径在筛选下同样成立）"


async def test_default_and_false_are_the_unfiltered_page(client, session, make_user) -> None:
    """③ 回归钉：不带 mine_only 与 mine_only=False 两条的 id 集合逐字 = 全量三条。

    断 id 集合而不是断条数：条数 3 可以由「三条都在」以外的形状凑出来（少一条 + 重复一条）。
    """
    h = await _admin(make_user, "f50003")
    me, me_h = await make_user("f5_me3")
    other, _oh = await make_user("f5_other3")
    pid = await _proj(client, h, "F-5 默认全量")
    plan = await _plan(client, h, pid, "计划C")
    await _member(client, h, pid, me.id, "MEMBER")
    await _member(client, h, pid, other.id, "MEMBER")
    ids = await _seed_three(client, h, session, pid, plan["id"], me.id, other.id)
    want = {ids["mine"], ids["theirs"], ids["none"]}

    omitted = await _cases(client, me_h, pid, plan["id"])
    assert omitted.status_code == 200, omitted.text
    assert {i["id"] for i in omitted.json()["items"]} == want, "默认视图不许偷偷只看自己"
    assert omitted.json()["total"] == 3

    # 显式 false：与缺省逐字同答案（两条拼法都测，False/false 都会被 Pydantic 折成布尔）
    for spelling in ("False", "false"):
        off = await _cases(client, me_h, pid, plan["id"], mine_only=spelling)
        assert off.status_code == 200, off.text
        assert {i["id"] for i in off.json()["items"]} == want, f"mine_only={spelling} 改了答案"
        assert off.json()["total"] == 3
        assert off.json() == omitted.json(), f"mine_only={spelling} 与缺省不同答案（含 total）"


async def test_identity_comes_from_ctx_not_from_query(client, session, make_user) -> None:
    """④ 身份唯一出处是 ctx.user_id：换人拿到的是他自己的那条；自报 user_id 不生效。

    「任何人可查别人的待办」这条攻击面的堵法是**入参里根本没有 user_id 这个字段**，
    不是前端恰好没拼它。所以这里用真 HTTP 请求把 user_id 塞进 query 试一次。
    """
    h = await _admin(make_user, "f50004")
    me, me_h = await make_user("f5_me4")
    other, other_h = await make_user("f5_other4")
    pid = await _proj(client, h, "F-5 身份")
    plan = await _plan(client, h, pid, "计划D")
    await _member(client, h, pid, me.id, "MEMBER")
    await _member(client, h, pid, other.id, "MEMBER")
    ids = await _seed_three(client, h, session, pid, plan["id"], me.id, other.id)

    mine = await _cases(client, me_h, pid, plan["id"], mine_only="True")
    theirs = await _cases(client, other_h, pid, plan["id"], mine_only="True")
    assert [i["id"] for i in mine.json()["items"]] == [ids["mine"]]
    assert [i["id"] for i in theirs.json()["items"]] == [ids["theirs"]], \
        "同一条 mine_only=true 必须按调用者各自折叠——常量化的谓词是假的「只看我的」"

    # 自报身份：me 声称自己是 other。字段不在 PlanCasesByTypeIn 上 ⇒ FastAPI 忽略它，
    # 答案仍按认证身份给（这一条变红意味着有人把 user_id 加进了入参模型）。
    forged = await client.get(_BASE + f"/plans/{plan['id']}/cases",
                              params={"project_id": pid, "type": "api",
                                      "mine_only": "True", "user_id": other.id},
                              headers=me_h)
    assert forged.status_code == 200, forged.text
    assert [i["id"] for i in forged.json()["items"]] == [ids["mine"]], \
        "query 里的 user_id 若被采信 = 任何人可查别人的待办"
    assert forged.json()["total"] == 1


async def test_mine_only_stacks_with_keyword_and_type(client, session, make_user) -> None:
    """⑤ 三个谓词同时生效且 total = 交集基数：mine_only ∧ keyword ∧ type。

    造法：我的两条（名字都带「支付」之一）、别人的两条、UI 类一条我的。
    mine_only=true + keyword=支付 只该剩 1 条，total=1；单开任一条件都是更大的集合，
    所以这一条同时排除「mine_only 被 keyword 吞掉」和「keyword 被 mine_only 吞掉」。
    """
    h = await _admin(make_user, "f50005")
    me, me_h = await make_user("f5_me5")
    other, _oh = await make_user("f5_other5")
    pid = await _proj(client, h, "F-5 叠加")
    plan = await _plan(client, h, pid, "计划E")
    await _member(client, h, pid, me.id, "MEMBER")
    await _member(client, h, pid, other.id, "MEMBER")

    async def one(sid: str, name: str, executor: str | None) -> str:
        await _seed_case(session, pid, sid, name)
        lk = await _link(client, h, pid, plan["id"], sid)
        if executor is not None:
            await _assign(client, h, pid, plan["id"], [lk], executor)
        return lk

    mine_pay = await one("f5-s1", "支付下单", me.id)
    mine_login = await one("f5-s2", "登录校验", me.id)
    theirs_pay = await one("f5-s3", "支付退款", other.id)

    both = await _cases(client, me_h, pid, plan["id"], mine_only="True", keyword="支付")
    assert both.status_code == 200, both.text
    assert [i["id"] for i in both.json()["items"]] == [mine_pay], "两个条件都得生效"
    assert both.json()["total"] == 1, "total = 交集基数（不是 mine_only 的 2、不是 keyword 的 2）"

    # 正对照：单开任一条都更大，证明上面那条不是「某一条谓词恒真」蒙对的。
    only_mine = await _cases(client, me_h, pid, plan["id"], mine_only="True")
    only_kw = await _cases(client, me_h, pid, plan["id"], keyword="支付")
    assert {i["id"] for i in only_mine.json()["items"]} == {mine_pay, mine_login}
    assert only_mine.json()["total"] == 2
    assert {i["id"] for i in only_kw.json()["items"]} == {mine_pay, theirs_pay}
    assert only_kw.json()["total"] == 2

    # type 也在同一条 stmt 上：再挂一条**我的** UI 用例。它只在 ui 页签现身，
    # api 页签（上面三条断言走的那条）一条都不多——三个谓词是同一条 stmt 上的三个 where。
    session.add(UiCase(id="f5-ui1", project_id=pid, name="支付页面", steps=[]))
    await session.commit()
    ui_lk = await _link(client, h, pid, plan["id"], "f5-ui1", "ui_case")
    await _assign(client, h, pid, plan["id"], [ui_lk], me.id)

    ui_page = await client.get(_BASE + f"/plans/{plan['id']}/cases",
                               params={"project_id": pid, "type": "ui", "mine_only": "True"},
                               headers=me_h)
    assert ui_page.status_code == 200, ui_page.text
    assert [i["id"] for i in ui_page.json()["items"]] == [ui_lk]
    assert ui_page.json()["total"] == 1

    api_page = await _cases(client, me_h, pid, plan["id"], mine_only="True")
    assert api_page.json()["total"] == 2, "type=api 的分母不许被 UI 那条顶上去（三个 where 同一条 stmt）"
