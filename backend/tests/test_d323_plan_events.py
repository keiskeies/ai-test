"""D323 判据刀：对象轴第三类 TEST_PLAN 接上同一条订阅流水线。

动手前先读的四条口径（每条都在下面有一腿，指不到实现的就不该写进这份文件）：

1. **事件面按对象给**（本刀唯一的口径改动）。TEST_PLAN 只有 CREATE / ASSIGN / DELETED：
   计划状态是每请求现算的（plan_record 无 status 列），没有落库的状态改变就没有
   STATUS_CHANGED；计划评论这张表本仓不存在。所以 `TEST_PLAN + COMMENT` 必须在**保存时**
   422 —— 存下来就是一行「订了却永远安静」的配置，那是这套订阅面最坏的失效。
   D320/D322 时三类都是全五事件，拿全局元组判与按对象判等价；D323 起不再等价，
   判据必须换成 SUBSCRIPTION_EVENTS_BY_OBJECT（词汇门的相等断言钉词表，这里钉行为）。

2. **物理删 → 正文说「已删除」**。plan_delete 没有回收站（_purge_plan 同事务删净关联/
   报告/关注行），沿用前两类的「移入回收站」会把不可逆说成还能找回。

3. **删除事件的接收人只能来自删除前的快照**（本刀唯一的新机制）。通知按口径发在业务
   commit **之后**，而 plan_follower 与计划行在同一条事务里消失——钩子若按 id 现查关注表，
   「删除时通知关注人」这条最自然的订阅**永不触发**。所以 plan_delete 把关注人 id 带进
   载荷，hooks._follower_ids 取「快照 ∪ 现查」。载荷里只有用户 id（没有地址），成员位与
   邮箱仍在发送侧按库现判，D319 那条「地址不被调用方递进来」不受影响。
   → 下面 test_delete_notifies_followers_from_the_pre_delete_snapshot 用「删完之后库里
     关注行确实是 0」做正向对照：证明送达靠的是快照，不是恰好还能查到。

4. **复制不发 CREATE**（与用例侧 batch-copy 同裁），批量删折叠成**一条**摘要。

前端的三处手抄（OBJECT_TYPES / EVENTS.TEST_PLAN / PLACEHOLDERS_BY_OBJECT.TEST_PLAN）与后端
词表的相等性由 tests/test_d322_object_axis.py 的词汇门钉（含子集对象的正对照），这里不重复。
"""
from __future__ import annotations

import asyncio

from sqlalchemy import text

from app.modules.notify import subscription_hooks
from app.modules.notify.models import SUBSCRIPTION_EVENTS_BY_OBJECT, NotifyChannel
from tests.test_notify import FakeReceiver

_BASE = "/api/v1"
_SUBS = _BASE + "/notify-subscriptions"
OBJ_PLAN = "TEST_PLAN"


# ══════════════ 通用小工具（与 test_d322_object_axis.py 同形，各文件自带） ══════════════
async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _chan(session, cid: str, url: str) -> str:
    from datetime import UTC, datetime

    session.add(NotifyChannel(id=cid, name="研发群", type="WEBHOOK", config={"url": url},
                              created_at=datetime.now(UTC), updated_at=datetime.now(UTC)))
    await session.commit()
    return cid


async def _sub(client, h, pid: str, object_type: str, event: str, receivers: list[str],
               cid: str):
    return await client.post(_SUBS, json={"project_id": pid, "object_type": object_type,
                                          "event": event, "channel_ids": [cid],
                                          "receivers": receivers}, headers=h)


async def _plan(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name, **kw},
                          headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _follow(client, h, pid: str, plan_id: str) -> None:
    r = await client.post(_BASE + f"/plans/{plan_id}/follow",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text


async def _n_msgs(rec: FakeReceiver, want: int) -> int:
    for _ in range(100):
        if len(rec.received) >= want:
            break
        await asyncio.sleep(0.01)
    return len(rec.received)


async def _quiet(rec: FakeReceiver, expected: int) -> None:
    await asyncio.sleep(0.2)
    assert len(rec.received) == expected, \
        "多出 " + str(len(rec.received) - expected) + " 条：" + _last(rec)[:160]


def _last(rec: FakeReceiver) -> str:
    return rec.received[-1]["json"]["text"]


async def _follower_rows(session, plan_id: str) -> list[str]:
    """库里的直接读数：绕过 ORM 会话缓存，看的就是 plan_follower 这张表**此刻**的行。

    先 rollback 是必需的，不是打扫：本文件的用法是「删之前读一次、删之后再读一次」，而
    第一次读会在 session 上开一个事务并一直挂着——MySQL 默认 REPEATABLE READ 下，第二次读
    会拿到删除前的快照，于是「级联删净了关注行」这条正向对照会**假红**（而假红会被读成
    「实现有 bug」，实际是量具读的是旧快照）。
    """
    await session.rollback()
    r = await session.execute(text("SELECT user_id FROM plan_follower WHERE plan_id = :p"),
                              {"p": plan_id})
    return sorted(str(x[0]) for x in r.all())


# ══════════════ 1. 口径改动：事件面按对象判 ══════════════
async def test_plan_event_axis_rejects_the_two_it_does_not_emit(
    client, session, make_user
) -> None:
    """TEST_PLAN 只订得出三个事件；COMMENT / STATUS_CHANGED 保存时就 422 且给出可填清单。

    这四条 422 的全部价值在「**存进去就没人发**」：发射点只有三个（词汇门静态钉着），
    而订阅行一旦存在就永远静默，用户看着一条亮着开关的订阅以为订上了。
    拒绝必须点名 allowed，否则调用方只能猜词表（与 D320 的 UPDATE 那条腿同尺）。
    末尾的反向对照（换成真词就 201）是这一腿的判据来源：没有它，「四条全被拒」可能只是
    渠道/成员没配好导致的 422 串。
    """
    _u, h = await make_user("d323a1", admin=True)
    pid = await _proj(client, h, "D323事件面")
    await _chan(session, "c-d323-a1", "http://127.0.0.1:1/none")
    for bad in ("COMMENT", "STATUS_CHANGED"):
        r = await _sub(client, h, pid, OBJ_PLAN, bad, ["OPERATOR"], "c-d323-a1")
        assert r.status_code == 422, f"{OBJ_PLAN}+{bad} 竟被接受：" + r.text
        assert sorted(r.json()["details"]["allowed"]) == \
            sorted(SUBSCRIPTION_EVENTS_BY_OBJECT[OBJ_PLAN]), \
            "拒绝要给出这一类真能订的清单：" + r.text
        assert "COMMENT" not in r.json()["details"]["allowed"]
    assert len((await client.get(_SUBS, params={"project_id": pid}, headers=h))
               .json()["items"]) == 0, "被拒的两条不许留下一行"

    # 反向对照：同一套渠道与接收人，换成三个真词就都建得出来
    for ok in SUBSCRIPTION_EVENTS_BY_OBJECT[OBJ_PLAN]:
        r = await _sub(client, h, pid, OBJ_PLAN, ok, ["OPERATOR"], "c-d323-a1")
        assert r.status_code == 201, f"{ok} 在词表内却建不出来：" + r.text
        assert r.json()["object_type"] == OBJ_PLAN and r.json()["event"] == ok
    assert len((await client.get(_SUBS, params={"project_id": pid}, headers=h))
               .json()["items"]) == 3


async def test_the_other_two_objects_still_take_all_five_events(
    client, session, make_user
) -> None:
    """按对象判不许把前两类收紧：DEFECT / FUNCTIONAL_CASE 仍五事件全通。

    D323 换的是判据的形状（全局元组 → 按对象表），风险正好在「顺手把谁判窄了」。
    这一腿与上一腿成对：一类变窄 + 两类不变窄，才说明窄的是**这一类**而不是判据本身。
    """
    _u, h = await make_user("d323a2", admin=True)
    await _chan(session, "c-d323-a2", "http://127.0.0.1:1/none")
    for obj in ("DEFECT", "FUNCTIONAL_CASE"):
        pid = await _proj(client, h, "D323旧类" + obj)
        for ev in SUBSCRIPTION_EVENTS_BY_OBJECT[obj]:
            r = await _sub(client, h, pid, obj, ev, ["OPERATOR"], "c-d323-a2")
            assert r.status_code == 201, obj + "+" + ev + " 被误拒：" + r.text
        assert len((await client.get(_SUBS, params={"project_id": pid}, headers=h))
                   .json()["items"]) == 5


# ══════════════ 2. 正文分叉：计划味的词 + /plans/ 真路由 ══════════════
async def test_plan_create_body_uses_plan_flavoured_copy(
    client, session, make_user
) -> None:
    """新建计划：「测试计划通知 · 新建计划」+ /plans/<id>，且一条别类对象的词都不许出现。

    「新建计划」与「测试计划」都是 template 里手抄的第三份，漏改 = 正文喊「缺陷通知」，
    不报错。计划没有 num 列，所以正文里**不该**有 `#编号`——这条也在这里钉：编一个假编号
    会造出一个哪儿都查不到的号。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323b1boss", admin=True)
        pid = await _proj(client, hb, "D323正文")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d323-b1", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "CREATE", ["CREATE_USER", "OPERATOR"], cid)

        p = await _plan(client, hb, pid, "回归一轮支付链路")
        assert await _n_msgs(rec, 1) == 1
        text_ = _last(rec)
        assert "### TestPilot 测试计划通知 · 新建计划" in text_, text_
        for other in ("缺陷", "用例", "新建缺陷", "移入回收站"):
            assert other not in text_, "正文里不许出现别类对象的词：" + other + "\n" + text_
        assert "（[打开](/plans/" + p["id"] + ")）" in text_, text_
        assert "回归一轮支付链路" in text_
        # 计划表上没有 num 列（testplan/models.py 的 PlanRecord），所以标题行**之外**的任何一行
        # 都不该出现 `#编号`——那会造出一个哪儿都查不到的号。标题行自己有 `###`，所以只比正文行。
        assert not [ln for ln in text_.splitlines()[1:] if "#" in ln], \
            "计划没有 num 列，正文不该出现编号：" + text_
        seg = text_.split("通知给：", 1)[1].splitlines()[0]
        assert seg == boss.name, "CREATE_USER 与 OPERATOR 是同一人：解一次念一次"
    finally:
        rec.stop()


async def test_defect_subscribers_never_receive_plan_events(
    client, session, make_user
) -> None:
    """对象轴隔离：订了缺陷新建的人，建三个计划也不该收到一条（末尾真订计划做反向对照）。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323b2boss", admin=True)
        pid = await _proj(client, hb, "D323隔离")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d323-b2", rec.url)
        await _sub(client, hb, pid, "DEFECT", "CREATE", ["OPERATOR"], cid)
        for i in range(3):
            await _plan(client, hb, pid, "计划" + str(i))
        await _quiet(rec, 0)

        await _sub(client, hb, pid, OBJ_PLAN, "CREATE", ["OPERATOR"], cid)
        await _plan(client, hb, pid, "该发的那一个")
        assert await _n_msgs(rec, 1) == 1, "接收端是活的，上面的 0 才是过滤生效"
        assert "测试计划通知" in _last(rec)
    finally:
        rec.stop()


# ══════════════ 3. ASSIGN：旧值快照 + 责任人称呼 ══════════════
async def test_plan_assign_fires_only_when_the_owner_actually_moves(
    client, session, make_user
) -> None:
    """改标题不发 → 原样送回同一责任人不发 → 真换人发「责任人：某某」→ 清空发「已清空」。

    第二腿是这条判据的全部价值：表单把当前责任人原样送回是常态，按「请求带了 owner_set
    就发」写会让一次只改描述的保存顺带发一条分配通知（与用例轴同裁）。
    第四腿的「责任人已清空」还钉住一件事：ASSIGN 清空时 PROCESSOR 解不出人，正文仍要发得
    出去（接收人用的是 OPERATOR），而称呼取的是 TEST_PLAN 那份 ASSIGNEE_ROLE = 责任人，
    不是缺陷的「处理人」。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323c1boss", admin=True)
        owner, _ho = await make_user("d323c1owner")
        pid = await _proj(client, hb, "D323指派")
        for u in (boss, owner):
            await _member(client, hb, pid, u.id)
        cid = await _chan(session, "c-d323-c1", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "ASSIGN", ["OPERATOR"], cid)
        p = await _plan(client, hb, pid, "待指派的双十一回归")
        await _quiet(rec, 0)

        # 只改标题：一个字段都没牵扯到责任人
        r = await client.patch(_BASE + "/plans/" + p["id"],
                               json={"project_id": pid, "name": "双十一回归（改题）"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 0)

        # 把当前责任人原样送回（owner_set 哨兵也带上）：值没变 → 什么都没发生
        r = await client.patch(_BASE + "/plans/" + p["id"],
                               json={"project_id": pid, "owner_id": owner.id,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200 and r.json()["owner_id"] == owner.id, r.text
        assert await _n_msgs(rec, 1) == 1
        assert "责任人：" + owner.name in _last(rec), _last(rec)
        assert "处理人" not in _last(rec), "计划的承办人叫责任人：" + _last(rec)
        assert "双十一回归（改题）" in _last(rec), "正文用的是改题之后的标题（commit 之后才发）"
        assert "/plans/" + p["id"] in _last(rec)

        # 同一个人再送一次：这次必须安静（判据是值变了，不是请求带了字段）
        r = await client.patch(_BASE + "/plans/" + p["id"],
                               json={"project_id": pid, "owner_id": owner.id,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)

        r = await client.patch(_BASE + "/plans/" + p["id"],
                               json={"project_id": pid, "owner_id": None,
                                     "owner_set": True}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 2) == 2
        assert "责任人已清空" in _last(rec), _last(rec)
    finally:
        rec.stop()


# ══════════════ 4. 本刀的新机制：删除事件的关注人来自删除前快照 ══════════════
async def test_delete_notifies_followers_from_the_pre_delete_snapshot(
    client, session, make_user
) -> None:
    """删计划要通知到关注人——而此刻 plan_follower 里一行都不剩（快照是唯一可能的来源）。

    这条腿是 D323 唯一真正的新机制，所以它自带正向对照：删除之后**直接查库**确认关注行
    确实是 0 行。没有这一步，「收到了一条」也可能只是现查关注表恰好还查得到（口径若被
    改成「发在 commit 之前」就正是那样，而那会破坏「通知炸不许把业务带崩」的前提）。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323d1boss", admin=True)
        watcher, hw = await make_user("d323d1watch")
        pid = await _proj(client, hb, "D323删除快照")
        for u in (boss, watcher):
            await _member(client, hb, pid, u.id)
        p = await _plan(client, hb, pid, "要被删掉的计划")
        await _follow(client, hw, pid, p["id"])
        assert await _follower_rows(session, p["id"]) == [watcher.id], "关注行没落库"

        cid = await _chan(session, "c-d323-d1", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "DELETED",
                   ["FOLLOW_PEOPLE", "CREATE_USER"], cid)
        await _quiet(rec, 0)

        r = await client.request("DELETE", _BASE + "/plans/" + p["id"],
                                 json={"project_id": pid}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1
        text_ = _last(rec)
        assert "### TestPilot 测试计划通知 · 已删除" in text_, text_
        assert "移入回收站" not in text_, "计划是物理删，说「移入回收站」= 谎称还能找回：" + text_
        assert "（[打开](/plans/" + p["id"] + ")）" in text_, "链接仍给原 id（前端会显示计划已不存在）"

        # 正向对照：送达的那一刻，库里的关注行已经没了 → 只能来自删除前的快照
        assert await _follower_rows(session, p["id"]) == [], \
            "级联没删净关注行（那上面那条送达就证明不了快照在起作用）"
        names = text_.split("通知给：", 1)[1].splitlines()[0].split("、")
        assert watcher.name in names, "关注人从删除前快照解出：" + str(names)
        assert boss.name in names, "CREATE_USER 解的是已删除行上的 created_by 快照：" + str(names)
    finally:
        rec.stop()


async def test_hook_still_resolves_live_followers_for_a_live_plan(
    client, session, make_user
) -> None:
    """快照的并集不许把前两类（和计划的非删除事件）带偏：现查照旧生效。

    直接调钩子，载荷里**不带** follower_ids 快照、也不带 owner_id：如果实现把「载荷没带
    快照」当成「这类对象没有关注人」，这条就会一个人都解不出来（正是 _follower_ids 重写
    最可能写坏的地方）。反向对照在末尾：同一份载荷换个不存在的对象 → 一条都不发。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323d2boss", admin=True)
        watcher, hw = await make_user("d323d2watch")
        pid = await _proj(client, hb, "D323现查")
        for u in (boss, watcher):
            await _member(client, hb, pid, u.id)
        p = await _plan(client, hb, pid, "还活着的计划")
        await _follow(client, hw, pid, p["id"])
        cid = await _chan(session, "c-d323-d2", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "ASSIGN", ["FOLLOW_PEOPLE"], cid)

        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type=OBJ_PLAN, event="ASSIGN",
            objects=[{"id": p["id"], "title": "还活着的计划", "owner_id": boss.id,
                      "created_by": boss.id}],
            operator_id=boss.id)
        # 发出去的分支才有 ok（没发出的分支只有 sent: False，见 subscription_hooks._handle），
        # 所以这里断 ok：它同时说明「解出了人」与「渠道真收下了」。
        assert out and out[0]["ok"] is True, str(out)
        assert await _n_msgs(rec, 1) == 1
        assert watcher.name in _last(rec), "现查 plan_follower 必须仍然生效：" + _last(rec)

        # 反向对照：对象换成词表外的 → 一条都不发（也说明上面的送达不是无条件放行）
        n_before = len(rec.received)
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="PLAN", event="ASSIGN",
            objects=[{"id": p["id"], "title": "还活着的计划", "owner_id": boss.id,
                      "created_by": boss.id}],
            operator_id=boss.id)
        assert out == [], "对象不匹配却发出去了（订阅行是 TEST_PLAN）：" + str(out)
        await _quiet(rec, n_before)
    finally:
        rec.stop()


# ══════════════ 5. 批量删 = 一封摘要；复制与归档不发 ══════════════
async def test_batch_delete_collapses_into_one_summary(
    client, session, make_user
) -> None:
    """批量删三个计划 = 一封正文列出三行（一个事件一次外呼，三个计划发三封会把人劝退）。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323e1boss", admin=True)
        pid = await _proj(client, hb, "D323批量删")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d323-e1", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "DELETED", ["OPERATOR"], cid)
        plans = [await _plan(client, hb, pid, "待删" + x) for x in ("甲", "乙", "丙")]
        await _quiet(rec, 0)

        r = await client.post(_BASE + "/plans/batch-delete", json={
            "project_id": pid, "plan_ids": [p["id"] for p in plans]}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1, "三个计划发一封，不是三封"
        text_ = _last(rec)
        assert "已删除（共 3 条）" in text_, text_
        for x in ("甲", "乙", "丙"):
            assert "待删" + x in text_, "整行列出：" + text_

        # 单删不写「共 1 条」
        one = await _plan(client, hb, pid, "单独删的那一个")
        await _quiet(rec, 1)
        r = await client.request("DELETE", _BASE + "/plans/" + one["id"],
                                 json={"project_id": pid}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 2) == 2
        assert "（共" not in _last(rec), "单条不写「共 1 条」：" + _last(rec)
    finally:
        rec.stop()


async def test_copy_and_archive_stay_silent(client, session, make_user) -> None:
    """复制与归档都不发：复制一次 = 一份新计划（与用例侧 batch-copy 同裁）；归档不是事件词。

    末尾「新建一个计划 → 收到」是这一腿的正向对照：否则两个 0 只是接收端坏了。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d323e2boss", admin=True)
        pid = await _proj(client, hb, "D323静默")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-d323-e2", rec.url)
        await _sub(client, hb, pid, OBJ_PLAN, "CREATE", ["OPERATOR"], cid)
        src = await _plan(client, hb, pid, "被复制的计划")
        assert await _n_msgs(rec, 1) == 1, "对照先行：建计划发得出，下面的 0 才是判定生效"

        r = await client.post(_BASE + "/plans/" + src["id"] + "/copy",
                              json={"project_id": pid}, headers=hb)
        assert r.status_code == 201, r.text
        await _quiet(rec, 1)

        r = await client.post(_BASE + "/plans/" + r.json()["id"] + "/archive",
                              json={"project_id": pid}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)

        await _plan(client, hb, pid, "反向对照的计划")
        assert await _n_msgs(rec, 2) == 2
    finally:
        rec.stop()
