"""D331 判据：回复评论 → 被回复者的盒子（只进盒子，不进订阅面）。

一句话判据：**回复一个人不是一次项目事件**。所以这条路一行订阅都不读，接收人由发射点在
事件现场解出来（= 父评论创建人），投递方式只有盒子一种。各组钉住的口径：

1. 回复送达**被回复者一人**——不是缺陷创建人、不是操作人自己、也不是顶层评论者。
   外加「一行订阅都不建也照样送达」（第二个钩子存在的全部理由）与「路径不写订阅表」。
2. 顶层评论仍**只发 COMMENT**，回复不喂订阅（反向对照：同一接收端随后真的收到了）。
3. 订阅面**订不出** REPLY（422 且列出该类对象可订的事件）——订了却收不到是这套订阅面
   最坏的失效（D323 立的尺），所以选项必须在保存时就消失，而不是留一行永不触发的配置。
4. 被回复者已被移出项目 ⇒ 零行（口径 ①；跟 MS v3 的 `AbstractNoticeSender:200-204`，
   v2.10 反而没判）。
5. 自回复零行（口径 ⑥）：发射点**没有**「reply_user != operator」这种分支，排除落在
   `emit_inbox`。4/5 两条都带反向对照（同一场景换个人回复就有一行），否则那个 0
   只是「钩子没挂上」。
6. `on_inbox_event` 拿到可订阅事件 ⇒ 422：`emit_inbox` 自己不校验词表，拼错事件名会
   **静默**落盒子，而那条事件本该由订阅决定发不发。
7. 钩子炸了不许把回复带崩（吞在 `core.inbox_event` 唯一一处，这条是摘掉那层 try 的变异靶）。
8. 词表门：REPLY 绝不能溜进订阅面的任何一份真值；后端盒子展示词 ↔ 前端手抄逐字相等
   （第 11 道差集：这次新加的是**第四处**手抄，没人比对迟早分叉）。
9. 两条路互不打扰：REPLY 走 `inbox_event`，所以 `object_event` 的发射点分母（缺陷 7 /
   用例 7）与「事件字面量不得出现在源码」那条断言都不许因本次改动而变。

**为什么处处三个角色**（third 建缺陷、boss 评顶层、mate 回复）：口径 ⑥ 把操作人剔出收件人，
两角场景（boss 评论 + boss 回复）里「排除自己」与「根本没发」两种实现都绿。空断言最常见的
成因不是断言写松了，是场景里没有可断的正例（test_d329 的同一条教训）。
"""
from __future__ import annotations

import asyncio
import json
import pathlib
import re

import pytest
from sqlalchemy import select

from app.core import service as core_service
from app.core.errors import ApiError
from app.modules.defect import routes as defect_routes
from app.modules.defect import services as defect_svc
from app.modules.defect.services import DEFECT_EVENT_REPLY
from app.modules.functional import services as case_svc
from app.modules.functional.services import CASE_EVENT_REPLY
from app.modules.notify import inbox_hooks, inbox_services, template
from app.modules.notify.models import (
    INBOX_ONLY_EVENTS,
    SUBSCRIPTION_EVENTS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    NotifyInbox,
    NotifySubscription,
)
from tests.test_d320_defect_events import (
    _BASE,
    _chan,
    _defect,
    _last,
    _member,
    _n_msgs,
    _proj,
    _quiet,
    _sub,
)
from tests.test_d322_object_axis import _case
from tests.test_notify import FakeReceiver

_SUBS = _BASE + "/notify-subscriptions"
_INBOX = _BASE + "/notify-inbox"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
# 前端的两份手抄：订阅页的选项表（必须**没有** REPLY）与盒子的展示词表（必须**有**且同词）
_FE_SUBS = _ROOT / "web" / "src" / "api" / "notifySubscription.ts"
_FE_INBOX = _ROOT / "web" / "src" / "api" / "notifyInbox.ts"


# ——————————————————————— 小工具 ———————————————————————

async def _comment(client, h, pid: str, defect_id: str, content: str,
                   parent_id: str | None = None) -> dict:
    body: dict = {"project_id": pid, "defect_id": defect_id, "content": content}
    if parent_id:
        body["parent_id"] = parent_id
    r = await client.post(f"{_BASE}/defects/{defect_id}/comments", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _rows(session, uid: str) -> list[NotifyInbox]:
    """某个人的盒子行。不 rollback / 不 expunge——理由见 test_d329_inbox._rows 的整段取证
    （`get_db` 被覆盖成同一个 session，自己事务里已提交的写本来就读得到，而 rollback 会把
    身份图里的实例过期成 MissingGreenlet）。"""
    return list((await session.execute(
        select(NotifyInbox).where(NotifyInbox.receiver_id == uid)
        .order_by(NotifyInbox.created_at, NotifyInbox.id))).scalars().all())


async def _n_rows(session, uid: str, want: int) -> list[NotifyInbox]:
    """等「盒子里至少 want 行」。当前实现下第一圈就返回（`inbox_event` 内联 await 钩子）；
    留着轮询是当哨：真绕圈说明发射点被挪成了后台任务，那时「响应回来时行已在库里」这类
    时序结论的前提就变了。"""
    for _ in range(50):
        rows = await _rows(session, uid)
        if len(rows) >= want:
            return rows
        await asyncio.sleep(0.01)
    return await _rows(session, uid)


async def _quiet_rows(session, uid: str, want: int) -> None:
    """「不该有行」的写法：先让出 200ms 再比（与 test_d320 的 `_quiet` 同尺）。
    不等一下时间的缺席断言测的是「读得早」，不是「没发生」。"""
    await asyncio.sleep(0.2)
    got = await _rows(session, uid)
    assert len(got) == want, "盒子里有 " + str(len(got)) + " 行（应为 " + str(want) + "）：" \
        + json.dumps([(r.event, r.object_type) for r in got], ensure_ascii=False)


async def _mine(client, h, **q) -> list[dict]:
    r = await client.get(_INBOX, params=q or None, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _scene(client, session, make_user, tag: str, *,
                 chan_url: str | None = None) -> dict:
    """项目 + 三个成员 + 一个缺陷（third 建缺陷、boss 评顶层、mate 回复）。

    成员一律 admin=True：收件人不需要任何权限（盒子只按 receiver_id 过滤），而
    「普通成员的 role 里有没有 defect:defect:comment」是权限面那道门的事，混进来会让
    本文件的红变成「角色种子变了」。权限面在 iam 的测试里钉。
    """
    third, ht = await make_user(f"r{tag}third", admin=True)
    boss, hb = await make_user(f"r{tag}boss", admin=True)
    mate, hm = await make_user(f"r{tag}mate", admin=True)
    pid = await _proj(client, ht, f"D331{tag}")
    for uid in (third.id, boss.id, mate.id):
        await _member(client, ht, pid, uid)
    d = await _defect(client, ht, pid, "被回复的缺陷")
    out = {"third": (third, ht), "boss": (boss, hb), "mate": (mate, hm),
           "pid": pid, "defect": d}
    if chan_url:
        out["cid"] = await _chan(session, "c-r" + tag, ctype="WEBHOOK",
                                 config={"url": chan_url})
    return out


# ══════════════ 1. 回复送达被回复者一人，且不需要任何订阅 ══════════════
async def test_reply_reaches_only_the_replied_to_person(
    client, session, make_user
) -> None:
    """third 建缺陷、boss 评顶层、mate 回复 ⇒ 只有 boss 的盒子里有一行 REPLY。

    反面形状各有其害：解成「缺陷创建人」= 把回复当成又一次对象变更；解成「所有评论参与者」
    = 顶层评论者被自己评论的那条打扰；不解 = 回复永远安静，而回复的人以为对方知道了。
    """
    scene = await _scene(client, session, make_user, "a1")
    pid, d = scene["pid"], scene["defect"]
    boss, mate, third = scene["boss"][0], scene["mate"][0], scene["third"][0]

    top = await _comment(client, scene["boss"][1], pid, d["id"], "复现步骤缺一条")
    await _quiet_rows(session, boss.id, 0)   # 顶层评论不进盒子（它走订阅那条路）

    await _comment(client, scene["mate"][1], pid, d["id"], "已补", parent_id=top["id"])

    rows = await _n_rows(session, boss.id, 1)
    assert len(rows) == 1, "被回复者应该只有一行"
    row = rows[0]
    assert row.event == DEFECT_EVENT_REPLY == "REPLY"
    assert row.object_type == defect_svc.OBJECT_TYPE
    assert row.project_id == pid
    assert row.operator_id == mate.id and row.operator_name == mate.name, \
        "操作人姓名要一起存（盒子行不显裸 id）：" + str(row.operator_name)
    assert row.status == "UNREAD"
    # 快照只到对象、不到评论：正文由 object_type + event + name 现拼（D329 的取向）
    assert [(o["id"], o["name"]) for o in row.objects] == [(d["id"], "被回复的缺陷")]

    await _quiet_rows(session, mate.id, 0)    # 操作人自己（口径 ⑥）
    await _quiet_rows(session, third.id, 0)   # 缺陷创建人不因为「有人被回复」而被打扰

    # HTTP 面：只看得到自己那条；别人的盒子是空的（不是 403，是本来就没有）
    items = await _mine(client, scene["boss"][1], project_id=pid)
    assert [i["event"] for i in items] == [DEFECT_EVENT_REPLY]
    assert items[0]["operator_name"] == mate.name
    assert items[0]["objects"][0]["id"] == d["id"]
    assert await _mine(client, scene["mate"][1], project_id=pid) == []


async def test_reply_needs_no_subscription_and_writes_no_subscription_row(
    client, session, make_user
) -> None:
    """一行订阅都不建，回复照样进盒子，且这条路径**不往订阅表里写东西**。

    两半各钉一件事：
    - 「不建订阅也送达」：如果实现把 REPLY 挂回 object_event（那是一条订阅 × 一个渠道的循环），
      这里就是零行。「因为没订阅所以零行」不是辩解——本例的正例（有行）与前提（无订阅）
      在同一条用例里同时成立，才叫第二个钩子真的存在。
    - 「不写订阅表」：有人为了让订阅面看起来自洽而顺手 insert 一行 REPLY，第 3 组会红而
      这一半也会红。
    """
    scene = await _scene(client, session, make_user, "a2")
    pid, d = scene["pid"], scene["defect"]
    assert (await session.execute(
        select(NotifySubscription))).scalars().all() == []

    top = await _comment(client, scene["boss"][1], pid, d["id"], "顶层")
    await _comment(client, scene["mate"][1], pid, d["id"], "收到", parent_id=top["id"])

    assert len(await _n_rows(session, scene["boss"][0].id, 1)) == 1
    subs = (await session.execute(
        select(NotifySubscription).where(NotifySubscription.project_id == pid)
    )).scalars().all()
    assert list(subs) == [], "回复路径写了订阅行：" + str([s.event for s in subs])


# ══════════════ 2. 顶层评论仍只发 COMMENT，回复不喂订阅 ══════════════
async def test_reply_does_not_feed_the_comment_subscription(
    client, session, make_user
) -> None:
    """订阅了 COMMENT 的人：顶层收到 1 条，回复之后仍是 1 条，再补一条顶层变 2 条。

    中间那个「不变」必须被后面的 2 兜住，否则它只是接收端坏了。这条同时把盒子那一边钉住：
    同一次回复让盒子 +1 而渠道不加——两条投递面各走各的。
    """
    rec = FakeReceiver()
    try:
        scene = await _scene(client, session, make_user, "b1", chan_url=rec.url)
        pid, d = scene["pid"], scene["defect"]
        await _sub(client, scene["third"][1], pid, "COMMENT", [scene["cid"]], ["CREATE_USER"])

        top = await _comment(client, scene["boss"][1], pid, d["id"], "复现步骤缺一条")
        assert await _n_msgs(rec, 1) == 1
        assert "新增评论" in _last(rec), _last(rec)

        await _comment(client, scene["mate"][1], pid, d["id"], "已补", parent_id=top["id"])
        await _quiet(rec, 1)
        assert len(await _n_rows(session, scene["boss"][0].id, 1)) == 1, \
            "盒子那一半：回复要让被回复者收到"

        await _comment(client, scene["mate"][1], pid, d["id"], "又一条顶层")
        assert await _n_msgs(rec, 2) == 2, "接收端是活的——上面那个不变才是判定生效"
    finally:
        rec.stop()


# ══════════════ 3. REPLY 订不出来 ══════════════
async def test_reply_is_not_a_subscribable_event(client, make_user) -> None:
    """订阅页建不出 REPLY：422 且把该类对象可订的事件列出来（不含 REPLY）。

    钉的是「选项面」而不是「盒子面」。`_check_enum` 按对象读
    SUBSCRIPTION_EVENTS_BY_OBJECT，REPLY 不在任何一类的允许值里 ⇒ 保存时就红。
    少了这道门，用户会以为自己订上了回复提醒（D323：订了却收不到是最坏的失效）。
    """
    third, ht = await make_user("r7third", admin=True)
    pid = await _proj(client, ht, "D331订不出")
    for obj in ("DEFECT", "FUNCTIONAL_CASE", "TEST_PLAN"):
        r = await client.post(_SUBS, json={
            "project_id": pid, "object_type": obj, "event": DEFECT_EVENT_REPLY,
            "channel_ids": ["c-none"], "receivers": ["CREATE_USER"]}, headers=ht)
        assert r.status_code == 422, obj + " 上竟然订出了 REPLY：" + r.text
        body = r.json()
        assert body["code"] == "validation_failed", body
        assert DEFECT_EVENT_REPLY not in body["details"]["allowed"], \
            "错误信息把 REPLY 列为合法值：" + str(body["details"])
        # 这一行同时排除「422 来自别的校验器」：只有 _check_enum 会带 object_type 与 allowed
        assert body["details"]["object_type"] == obj, body["details"]
        assert set(body["details"]["allowed"]) == set(SUBSCRIPTION_EVENTS_BY_OBJECT[obj])


# ══════════════ 4. 被回复者已不是成员 ⇒ 零行（口径 ①） ══════════════
async def test_reply_skips_a_receiver_who_left_the_project(
    client, session, make_user
) -> None:
    """移出项目之后被回复 ⇒ 零行。与 subscription_hooks 口径 ② 同一个理由：同一个人不该被
    两套规则对待（收得到回复提醒，却收不到同一条评论的订阅通知），而盒子行里带着对象标题，
    把非成员项目的标题持续推给他不是「历史消息」，是漏。

    MS v3 也这么判（`AbstractNoticeSender:200-204` 把每个接收人过一遍项目成员），
    v2.10 反而没判——这一格跟 v3，不跟基线。
    """
    scene = await _scene(client, session, make_user, "c1")
    pid, d = scene["pid"], scene["defect"]
    boss_id = scene["boss"][0].id
    top = await _comment(client, scene["boss"][1], pid, d["id"], "顶层")
    r = await client.delete(f"{_BASE}/projects/{pid}/members/{boss_id}",
                            headers=scene["third"][1])
    assert r.status_code == 200, r.text

    await _comment(client, scene["mate"][1], pid, d["id"], "已补", parent_id=top["id"])
    await _quiet_rows(session, boss_id, 0)

    # 反向对照：把成员位加回去，同一对父子关系就有一行 ⇒ 上面那个 0 是判定生效不是路径坏了
    await _member(client, scene["third"][1], pid, boss_id)
    top2 = await _comment(client, scene["boss"][1], pid, d["id"], "回来了再评一条")
    await _comment(client, scene["mate"][1], pid, d["id"], "欢迎", parent_id=top2["id"])
    assert len(await _n_rows(session, boss_id, 1)) == 1


# ══════════════ 5. 自回复零行（口径 ⑥，不写专用分支） ══════════════
async def test_self_reply_writes_no_row_without_a_dedicated_branch(
    client, session, make_user
) -> None:
    """我回复我自己的评论 ⇒ 零行。发射点**没有**「被回复人是不是操作人」这种判断，
    排除落在 `emit_inbox` 的口径 ⑥（那里同时服务订阅路径的盒子，只有一份）。

    这条的意义在于**少一处分支**：如果发射点自己判了一次，emit_inbox 那次判定就成了
    第二把尺，将来谁改哪一把都说不清。所以反向对照必须在这里——换个人回复就有一行。
    """
    scene = await _scene(client, session, make_user, "c2")
    pid, d = scene["pid"], scene["defect"]
    top = await _comment(client, scene["boss"][1], pid, d["id"], "我自己的评论")
    await _comment(client, scene["boss"][1], pid, d["id"], "自己回自己", parent_id=top["id"])
    await _quiet_rows(session, scene["boss"][0].id, 0)

    await _comment(client, scene["mate"][1], pid, d["id"], "换人来回", parent_id=top["id"])
    assert len(await _n_rows(session, scene["boss"][0].id, 1)) == 1


async def test_reply_to_a_reply_is_rejected_before_any_emission(
    client, session, make_user
) -> None:
    """两级评论的限制先挡住：回复挂在回复上 ⇒ 422，一条盒子都不多写。

    这条与本域的关系是「发射点在 422 之后」：哪天放开两级限制，`reply_user` 取的是父评论
    创建人而不是根评论创建人，语义会跟着变——届时这条红是对那个改动的提醒。

    `boss_id` 必须在那次 422 **之前**取成标量：422 会让 service 派发层 `await db.rollback()`
    （`core/service.py:506`），rollback 总会过期身份图里的实例，之后再碰 `User.id` 就是同步
    IO → MissingGreenlet（test_d329_inbox._rows 里那条实测炸点同一个形状）。
    """
    scene = await _scene(client, session, make_user, "c3")
    pid, d = scene["pid"], scene["defect"]
    boss_id = scene["boss"][0].id
    top = await _comment(client, scene["boss"][1], pid, d["id"], "顶层")
    one = await _comment(client, scene["mate"][1], pid, d["id"], "回复", parent_id=top["id"])
    await _n_rows(session, boss_id, 1)

    r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
        "project_id": pid, "defect_id": d["id"], "content": "再挂一层",
        "parent_id": one["id"]}, headers=scene["boss"][1])
    assert r.status_code == 422, r.text
    await _quiet_rows(session, boss_id, 1)   # 只有 mate 那次回复的一行


# ══════════════ 6. 钩子拿到可订阅事件 ⇒ 422 ══════════════
async def test_inbox_hook_rejects_a_subscribable_event(session) -> None:
    """`on_inbox_event` 只认 `INBOX_ONLY_EVENTS`；收到 COMMENT 直接 422 并列出合法值。

    为什么这不是装饰：`emit_inbox` 自己不校验词表，拼错事件名会**静默**落盒子，而那条
    事件本该由订阅决定发不发——「绕过订阅发通知」正是这套流水线要防的事。
    空对象/空接收人则不是错，是「没这个人可发」：零行而不是 422。
    """
    with pytest.raises(ApiError) as exc:
        await inbox_hooks.on_inbox_event(
            session, project_id="p1", object_type="DEFECT", event="COMMENT",
            objects=[{"id": "d1", "title": "标题"}], receiver_ids=["u1"], operator_id="u2")
    assert exc.value.http_status == 422
    assert set(exc.value.details["allowed"]) == set(INBOX_ONLY_EVENTS)
    assert exc.value.details["event"] == "COMMENT"

    for empty in ({"objects": [], "receiver_ids": ["u1"]},
                  {"objects": [{"id": "d1", "title": "标题"}], "receiver_ids": []}):
        assert await inbox_hooks.on_inbox_event(
            session, project_id="p1", object_type="DEFECT",
            event=DEFECT_EVENT_REPLY, operator_id="u2", **empty) == 0


async def test_inbox_event_returns_zero_when_hook_is_unwired(
    session, monkeypatch
) -> None:
    """钩子没挂 ⇒ `inbox_event` 回 0 且不抛（组装层没跑到的进程也要能用）。

    这条同时钉住返回值语义：**不许**据它改业务响应（0 是「本该没人」与「钩子炸了」叠加）。
    """
    monkeypatch.setattr(core_service, "_inbox_event_hook", None, raising=False)
    n = await core_service.inbox_event(
        session, project_id="p1", object_type="DEFECT", event=DEFECT_EVENT_REPLY,
        objects=[{"id": "d1", "title": "x"}], receiver_ids=["u1"], operator_id="u2")
    assert n == 0


# ══════════════ 7. 钩子炸了不许把回复带崩 ══════════════
async def test_broken_inbox_hook_does_not_break_the_reply(
    client, session, make_user, monkeypatch
) -> None:
    """吞异常点必须在 core：`emit_inbox` 真抛 ⇒ 回复照样 201，主路不受影响。

    打桩位置选 `inbox_services.emit_inbox` 而不是钩子函数本身：main 在 create_app 时把
    函数对象存进了 core 的钩子位，猴补丁换模块属性换不掉那个已绑定的引用——那样这条用例
    会绿得毫无意义（回复其实正常落库）。而 `inbox_hooks` 是**在调用点**取
    `inbox_services.emit_inbox`，所以这一层换得掉。

    反向对照必须在打桩**之前**跑完并断言：桩生效之前路是通的，桩生效之后那条数不变。
    先打桩再建场景的话，那条「对照」根本就没机会落库，`== 1` 会退化成 `== 0` 的误判。
    """
    scene = await _scene(client, session, make_user, "d1")
    pid, d = scene["pid"], scene["defect"]
    top = await _comment(client, scene["boss"][1], pid, d["id"], "顶层")
    await _comment(client, scene["mate"][1], pid, d["id"], "桩生效之前的对照",
                   parent_id=top["id"])
    assert len(await _n_rows(session, scene["boss"][0].id, 1)) == 1, "先确认路是通的"

    async def _boom(*_a, **_kw):
        raise RuntimeError("盒子写不进去")

    monkeypatch.setattr(inbox_services, "emit_inbox", _boom)
    r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
        "project_id": pid, "defect_id": d["id"], "content": "回复但钩子坏了",
        "parent_id": top["id"]}, headers=scene["mate"][1])
    assert r.status_code == 201, r.text
    assert r.json()["content"] == "回复但钩子坏了"
    assert r.json()["reply_user_id"] == scene["boss"][0].id, "被回复人仍要如实回显"
    # 通知坏了不在业务响应里留痕，也不该在盒子里留半行
    assert not [k for k in r.json() if "notif" in k], r.json()
    await _quiet_rows(session, scene["boss"][0].id, 1)
    # 会话被钩子洗清了：同一个 client 紧接着还能正常读（脏会话会在这里炸成 500）
    rc = await client.get(f"{_BASE}/defects/{d['id']}/comments",
                          params={"project_id": pid}, headers=scene["mate"][1])
    assert rc.status_code == 200, rc.text
    assert rc.json()["total"] == 3


# ══════════════ 8. 词表门 ══════════════
def test_reply_never_enters_the_subscription_vocabulary() -> None:
    """REPLY 只许待在 INBOX_ONLY_EVENTS，绝不能出现在订阅面的任何一份真值里。

    三个位置逐个判（少判一个就会有一种「只补了一处」的半落地）：
    - 全局事件元组（前端类型别名的对表真值）
    - 每类对象的事件表（`_check_enum` 实际读的那份）
    - 订阅页展示词表 EVENT_LABEL（test_d320 第 8 组拿 `set(EVENT_LABEL[obj]) == 订阅事件`
      钉它，REPLY 混进去会让那道门红——而那道门是对的，盒子词表才归盒子）

    ⚠ 第一行的期望值 S-7 起从 `("REPLY",)` 变成两值：那一行钉的从来不是「盒子侧只有一个事件」
    这条业务规则（那种规则没人立，也不该由一道 D331 的门来立），而是**盒子侧的值必须在这里
    逐个报备**。等号左边仍是全等而不是包含，所以哪天有人再塞第三个值（比如把 REVIEW_INVITED
    也做成盒子专有）而没同步这里，本例照红——门的强度没变，变的只是它认的当前真相。
    真正防漂移的是后面那四条（订阅面零交集、按对象事件表零交集、词表/事件集相等），
    它们一行没动、本次照样绿。
    """
    assert INBOX_ONLY_EVENTS == ("REPLY", "RUN_FINISHED")
    assert DEFECT_EVENT_REPLY == CASE_EVENT_REPLY == "REPLY"
    assert set(INBOX_ONLY_EVENTS) & set(SUBSCRIPTION_EVENTS) == set(), \
        "REPLY 混进了可订阅事件：订阅页会多一个建不出来的选项"
    for obj, evs in SUBSCRIPTION_EVENTS_BY_OBJECT.items():
        assert set(INBOX_ONLY_EVENTS) & set(evs) == set(), obj + " 的事件表里混进了 REPLY"
        assert set(evs) == set(template.EVENT_LABEL[obj]), obj + " 的事件表与订阅展示词分叉"
    assert set(template.INBOX_ONLY_EVENT_LABEL) == set(INBOX_ONLY_EVENTS), \
        "盒子专有事件与展示词表分叉：" + str(
            set(INBOX_ONLY_EVENTS) ^ set(template.INBOX_ONLY_EVENT_LABEL))


def test_inbox_label_matches_the_frontend_copy() -> None:
    """后端 INBOX_ONLY_EVENT_LABEL ↔ 前端同名手抄逐字相等，且类型别名是「订阅事件 + 盒子专有的那些」。

    这是 D331 新加的**第四处**手抄（后端订阅词表 / 前端订阅选项 / 后端盒子词表 / 前端盒子
    词表）。前三处已有门，新加的这处没人比对就是「迟早分叉」的那一处——分叉的表现是消息中心
    念出「REPLY」而没人报错。

    别名那一条 S-7 起改成与后端的 `INBOX_ONLY_EVENTS` **对表**（原来是硬写 `== {"REPLY"}`）：
    硬写那一份是「今天只有一个值」的快照，加第二个盒子专有事件时它必然红一次，而红的原因
    不是分叉。换成对表之后它反而更严——前端漏一个、多一个、拼错一个都红，且不必再跟着
    业务改动改期望值。订阅页那一侧（`NotifyEvent` 恒 5 个、选项表里没有 REPLY）一字未动。
    """
    fe = _FE_INBOX.read_text(encoding="utf-8")
    seg = fe.split("const INBOX_ONLY_EVENT_LABEL", 1)[1].split("};", 1)[0]
    fe_labels = dict(re.findall(r'^\s*([A-Z_]+)\s*:\s*"([^"]+)"', seg, re.M))
    assert fe_labels == dict(template.INBOX_ONLY_EVENT_LABEL), \
        "盒子展示词两边不一致：后端=" + str(dict(template.INBOX_ONLY_EVENT_LABEL)) \
        + " 前端=" + str(fe_labels)
    assert fe_labels, "解析器没解析出任何东西 = 本例是永绿断言（正对照缺失）"

    sub = _FE_SUBS.read_text(encoding="utf-8")
    sub_events = set(re.findall(
        r'"([A-Z_]+)"', sub.split("export type NotifyEvent =", 1)[1].split(";", 1)[0]))
    assert len(sub_events) == 5 and DEFECT_EVENT_REPLY not in sub_events, \
        "订阅页的类型里出现了 REPLY（或成员数变了）：" + str(sorted(sub_events))

    alias = fe.split("export type InboxEvent =", 1)[1].split(";", 1)[0]
    assert "NotifyEvent" in alias, \
        "盒子类型必须建立在订阅事件别名之上，否则订阅面改名时这边静默滞旧"
    assert set(re.findall(r'"([A-Z_]+)"', alias)) == set(INBOX_ONLY_EVENTS), \
        "盒子类型的自有部分与后端 INBOX_ONLY_EVENTS 分叉：" + alias

    events_seg = sub.split("export const EVENTS", 1)[1] \
        .split("\nconst PLACEHOLDERS_BY_OBJECT", 1)[0]
    assert DEFECT_EVENT_REPLY not in events_seg, "订阅页选项表里出现了 REPLY 选项"
    assert sub_events <= set(re.findall(r'value: "([A-Z_]+)"', events_seg)), \
        "类型别名与选项表分叉（订得到的事没有对应选项）"


# ══════════════ 9. 两条路互不打扰：分母门 ══════════════
def test_reply_uses_the_second_hook_not_the_subscription_one() -> None:
    """发射点必须调 `inbox_event`，不许把 REPLY 塞进 `object_event`。

    判据是**分母**而不是「REPLY 这个词出现过」：
    - `await object_event(` 在缺陷侧（services + routes 两个文件，routes 是 multipart 独立
      router）与用例侧各 7 处——与 test_d320 第 8 组 / test_d322 第 248 行同一个数。REPLY
      一旦改走那条路，总数变 8 而当场红。
    - `await inbox_event(` 各 1 处，正好是两条评论腿；多一处就说明有人拿它发别的事。
    - 事件字面量不得出现在源码（那两个文件同尺）。这条会被**解释性注释**打红，所以本文件
      与两个 services.py 的注释都不许拼出那个 token（台账「第 25 条」的教训）。
    """
    defect_src = (pathlib.Path(defect_svc.__file__).read_text(encoding="utf-8")
                  + pathlib.Path(defect_routes.__file__).read_text(encoding="utf-8"))
    case_src = pathlib.Path(case_svc.__file__).read_text(encoding="utf-8")
    for name, src in (("defect", defect_src), ("functional", case_src)):
        assert src.count("await object_event(") == 7, \
            name + " 的订阅发射点总数变了（REPLY 不该走这条路）"
        assert src.count("await inbox_event(") == 1, \
            name + " 的盒子发射点不是 1 处（两条评论腿共用一个 else）"
        assert 'event="' not in src, name + " 有发射点现场写事件字面量"


# ══════════════ 10. 用例轴同一条腿（同尺复刻，不是顺手加） ══════════════
async def test_case_side_reply_mirrors_the_defect_side(
    client, session, make_user
) -> None:
    """功能用例的回复走同一条盒子路：接收人是父评论创建人，对象类型是 FUNCTIONAL_CASE。

    为什么不复用缺陷那条用例：两个域是**两份代码**（契约 1 让它们互不认识），发射点各写一遍，
    只钉一边等于允许另一边的 else 腿被删掉而全绿。快照名字取的是用例的 name（`_event_row`
    里 `title=c.name`），这一格也顺手钉住——写错了用户会在铃铛里看到一条空标题。
    """
    third, ht = await make_user("r10third", admin=True)
    boss, hb = await make_user("r10boss", admin=True)
    mate, hm = await make_user("r10mate", admin=True)
    pid = await _proj(client, ht, "D331用例轴")
    for uid in (third.id, boss.id, mate.id):
        await _member(client, ht, pid, uid)
    c = await _case(client, ht, pid, "被回复的用例")

    r = await client.post(f"{_BASE}/functional-cases/{c['id']}/comments", json={
        "project_id": pid, "case_id": c["id"], "content": "步骤 3 少了预期结果"}, headers=hb)
    assert r.status_code == 201, r.text
    top = r.json()
    await _quiet_rows(session, boss.id, 0)

    r = await client.post(f"{_BASE}/functional-cases/{c['id']}/comments", json={
        "project_id": pid, "case_id": c["id"], "content": "已补",
        "parent_id": top["id"]}, headers=hm)
    assert r.status_code == 201, r.text

    rows = await _n_rows(session, boss.id, 1)
    assert len(rows) == 1
    row = rows[0]
    assert row.event == CASE_EVENT_REPLY
    assert row.object_type == case_svc.OBJECT_TYPE == "FUNCTIONAL_CASE"
    assert row.operator_id == mate.id and row.operator_name == mate.name
    assert [(o["id"], o["name"]) for o in row.objects] == [(c["id"], "被回复的用例")]
    await _quiet_rows(session, mate.id, 0)
    await _quiet_rows(session, third.id, 0)
