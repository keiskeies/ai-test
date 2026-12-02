"""D320 腿 3（发射侧）判据：缺陷事件 → 项目订阅 → 真发一条。

fake 接收端复用 tests/test_notify.py 的 stdlib http.server / 手搓 SMTP（零新依赖口径），
本文件只加「怎么把渠道与订阅摆好」的脚手架。九组断言各钉一条松了没人会发现的口径：

1. **一条订阅 × 一个渠道 = 一次外呼**，接收人写在正文里。webhook/钉钉/企微/飞书的收件
   对象是那个群：按接收人循环发会让群里出现 N 条一模一样的消息——窄事件词表省下的
   量不能在这一层乘回去。
2. **只有状态真的变了才发**。请求带了 status 但值没变很常见（表单原样送回，状态图还放行
   from==to 的自环）；按「带了就发」写，一次只改标题的保存会顺带发一条状态通知。
3. **回收 = DELETED；恢复/彻底删除/批量改标签不发**。词表里没有的事件不能硬套，
   批量折叠成一条摘要（200 条发 200 封会把人当场劝退）。
4. **接收人是解出来的**：占位符按上下文解、非成员在发送时再判一次（保存后会被人移出项目）、
   解不出人就不发并把原因说清。
5. **EMAIL 的地址只来自 app_user.email**：解出的地址进 RCPT，渠道 config["to_addr"] 不作为
   订阅的兜底（那是渠道页「测试发送」的对象）；请求体没有任何字段能把地址递到 SMTP。
6. **发送结果落 last_send**（D28），回执不回传业务。
7. **钩子炸了不许把缺陷保存带崩**（吞在 core.object_event 唯一一处）。
8. **三份事件词表相等**（后端表列 / 发射点常量 / 前端 EVENTS + 模板 label）。
9. 模板纯函数：批量计数与截断要说清「还有几条」。
10. **D321 两条新腿**：评论只有顶层发（回复不发，与 MS 同裁）；处理人真的换了人才发
    ASSIGN，同一人原样送回不发，清空处理人发但解不出人 → 按口径③不发。
"""
from __future__ import annotations

import asyncio
import email
import email.policy
import pathlib
import re

from app.modules.defect import routes as defect_routes
from app.modules.defect import services as defect_svc
from app.modules.defect.services import (
    DEFECT_EVENT_ASSIGN,
    DEFECT_EVENT_COMMENT,
    DEFECT_EVENT_CREATE,
    DEFECT_EVENT_DELETED,
    DEFECT_EVENT_STATUS_CHANGED,
)
from app.modules.notify import senders, subscription_hooks, template
from app.modules.notify.models import SUBSCRIPTION_EVENTS, NotifyChannel
from tests.test_notify import FakeReceiver, FakeSmtp

_BASE = "/api/v1"
_SUBS = _BASE + "/notify-subscriptions"
_FE_FILE = (pathlib.Path(__file__).resolve().parents[2] / "web" / "src" / "api"
            / "notifySubscription.ts")
_SENDERS_FILE = (pathlib.Path(__file__).resolve().parents[1] / "app" / "modules"
                 / "notify" / "senders.py")


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _set_email(client, h, uid: str, email_addr: str) -> None:
    r = await client.patch(_BASE + f"/system/users/{uid}",
                           json={"email": email_addr}, headers=h)
    assert r.status_code == 200, r.text


async def _chan(session, cid: str, *, ctype: str, config: dict, name: str = "研发群") -> str:
    """渠道直接落库（渠道自己的权限位与本域无关，混着走 API 会让断言语义不清）。
    config 按**落库态**给：本文件的 url/smtp_host 都不含 D24 的敏感子串，明文即落库态。"""
    from datetime import UTC, datetime

    now = datetime.now(UTC).replace(microsecond=0)
    session.add(NotifyChannel(id=cid, name=name, type=ctype, config=config,
                              created_at=now, updated_at=now))
    await session.commit()
    return cid


async def _sub(client, h, pid: str, event: str, channel_ids: list[str],
               receivers: list[str]) -> dict:
    r = await client.post(_SUBS, json={
        "project_id": pid, "event": event, "channel_ids": channel_ids,
        "receivers": receivers}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _defect(client, h, pid: str, title: str, **kw) -> dict:
    r = await client.post(_BASE + "/defects",
                          json={"project_id": pid, "title": title, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _n_msgs(receiver: FakeReceiver, want: int) -> int:
    """等到收够 want 条或 1s 超时，返回**条数**（不是那个活列表——`received` 是同一个
    list 对象，拿它跟自己比恒等，那种断言永远绿）。"""
    for _ in range(100):
        if len(receiver.received) >= want:
            break
        await asyncio.sleep(0.01)
    return len(receiver.received)


async def _quiet(receiver: FakeReceiver, expected: int) -> None:
    """「不该再发」的写法：先让出 200ms（发送是 await 在主路上，本应早已落账），再比条数。"""
    await asyncio.sleep(0.2)
    assert len(receiver.received) == expected, \
        "多出 " + str(len(receiver.received) - expected) + " 条：" + _last(receiver)[:120]


def _texts(receiver: FakeReceiver) -> list[str]:
    return [r["json"]["text"] for r in receiver.received]


def _last(receiver: FakeReceiver) -> str:
    return _texts(receiver)[-1]


async def _drain_smtp(srv: FakeSmtp, want: int) -> list[tuple[bytes, bytes, bytes]]:
    for _ in range(100):
        if len(srv.messages) >= want:
            break
        await asyncio.sleep(0.01)
    return list(srv.messages)


def _email_config(srv: FakeSmtp) -> dict:
    return {"smtp_host": "127.0.0.1", "smtp_port": srv.port, "use_ssl": False,
            "use_tls": False, "from_addr": "pilot@tp.local", "to_addr": "ops@tp.local"}


def _body(raw: bytes) -> str:
    """假 SMTP 收到的是整封信（头 + 体）；中文正文按 base64 编码，**必须解码后再比对**。

    两道坑：① 直接在 raw 上比中文字面量永远红——正文是 base64；② `message_from_bytes`
    默认返回老式 `Message`，**没有** `get_content()`，要 `policy=default` 才拿到 EmailMessage。
    有人为了让它绿而改成断言「Subject 里有中文」，那就再没读过正文一个字。
    """
    return email.message_from_bytes(raw, policy=email.policy.default).get_content()


# ══════════════ 1. 一次事件 = 一次外呼（不按接收人乘回去） ══════════════
async def test_create_fires_exactly_one_message_per_channel(
    client, session, make_user
) -> None:
    """订阅 CREATE × 一个 webhook = 一条 POST，哪怕解出三个人。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d320e1boss", admin=True)
        pid = await _proj(client, hb, "D320发射")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-wh", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "CREATE", [cid], ["CREATE_USER", "OPERATOR"])

        d = await _defect(client, hb, pid, "登录超时")
        assert await _n_msgs(rec, 1) == 1, "三个人也只发一条：收件对象是那个群，不是每个人"
        text = _last(rec)
        assert "新建缺陷" in text, text
        assert "#" + str(d["num"]) in text and "登录超时" in text
        assert "（[打开](/defects/" + d["id"] + ")）" in text, "只给前端相对路径，不拼绝对 URL"
        assert "新建" in text, "状态显示名来自发射点已握着的那份状态图"
        seg = text.split("通知给：", 1)[1].splitlines()[0]
        assert seg == boss.name, "CREATE_USER 与 OPERATOR 是同一个人：解一次、念一次：" + seg
        assert text.count("- 通知给：") == 1
        assert rec.url not in text, "正文不带渠道配置（本例的 url 就在接收端手里，比对可行）"
    finally:
        rec.stop()


# ══════════════ 2. 状态真变才发 ══════════════
async def test_only_a_real_status_change_fires(client, session, make_user) -> None:
    """三条腿：改标题不发 → 带同一个 status 不发（自环）→ 真换状态发且带「旧 → 新」。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d320e2boss", admin=True)
        pid = await _proj(client, hb, "D320状态")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-st", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "STATUS_CHANGED", [cid], ["OPERATOR"])

        d = await _defect(client, hb, pid, "支付回调丢失")
        await _quiet(rec, 0)   # 新建走的是 CREATE 事件，与这条订阅互不相干

        r = await client.patch(f"{_BASE}/defects/{d['id']}",
                               json={"project_id": pid, "title": "支付回调丢失（改题）"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 0)   # 改标题不发——窄事件词表存在的全部理由

        r = await client.patch(f"{_BASE}/defects/{d['id']}",
                               json={"project_id": pid, "status": "new"}, headers=hb)
        assert r.status_code == 200 and r.json()["status"] == "new", r.text
        await _quiet(rec, 0)   # 状态值没变（自环）不发

        r = await client.patch(f"{_BASE}/defects/{d['id']}",
                               json={"project_id": pid, "status": "in_process"}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1, "状态真的换了必须发一条"
        text = _last(rec)
        assert "状态变化" in text and "新建 → 处理中" in text, text
        # 反向对照：前三次 0 条不是「接收端根本没收到东西」
        assert "支付回调丢失（改题）" in text, "正文用的是改题之后的标题（commit 之后才发）"
    finally:
        rec.stop()


# ══════════════ 3. 回收发一条；恢复/彻底删除/评论/批量改标签不发 ══════════
async def test_recycle_events_and_the_silent_four(
    client, session, make_user
) -> None:
    """DELETED 只对应「移入回收站」；其余写路径一个都不发。

    反向对照放在倒数第二步：同一批 fake 真删一次并断言收到了，前面那几个 0 才是判定生效，
    而不是接收端根本没工作。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d320e3boss", admin=True)
        pid = await _proj(client, hb, "D320回收")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-del", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "DELETED", [cid], ["OPERATOR"])

        a = await _defect(client, hb, pid, "待回收甲")
        b = await _defect(client, hb, pid, "待回收乙")
        c = await _defect(client, hb, pid, "待回收丙")
        await _quiet(rec, 0)

        # 批量改标签（update 域）不发
        r = await client.post(_BASE + "/defects/batch-update", json={
            "project_id": pid, "defect_ids": [a["id"], b["id"]], "action": "add_tags",
            "tags": ["prod-live"]}, headers=hb)
        assert r.status_code == 200 and r.json()["affected"] == 2, r.text
        # 评论发的是 COMMENT 事件，本例只订阅了 DELETED → 这里仍须是 0 条（分域不串台）
        r = await client.post(f"{_BASE}/defects/{a['id']}/comments", json={
            "project_id": pid, "defect_id": a["id"], "content": "补充复现步骤"}, headers=hb)
        assert r.status_code == 201, r.text
        await _quiet(rec, 0)

        # 批量回收 = **一条**摘要列出三条
        r = await client.post(_BASE + "/defects/batch-delete", json={
            "project_id": pid, "defect_ids": [a["id"], b["id"], c["id"]]}, headers=hb)
        assert r.status_code == 200 and r.json()["affected"] == 3, r.text
        assert await _n_msgs(rec, 1) == 1, "三条缺陷发一封，不是三封"
        text = _last(rec)
        assert "移入回收站（共 3 条）" in text, text
        for t in ("待回收甲", "待回收乙", "待回收丙"):
            assert t in text, "整行列出，不做「只列第一条 + 还有两条」的漏报形状：" + text

        # 同一批再删一次：命中 0 行 = 什么都没发生变化 → 不发。
        # 这条钉的是 `if rows:`——少了它，空载荷会走到模板并画出一条「移入回收站（共 0 条）」。
        r = await client.post(_BASE + "/defects/batch-delete", json={
            "project_id": pid, "defect_ids": [a["id"], b["id"], c["id"]]}, headers=hb)
        assert r.status_code == 200 and r.json()["affected"] == 0, r.text
        await _quiet(rec, 1)

        # 恢复不发
        r = await client.post(f"{_BASE}/defects/{a['id']}/restore",
                              json={"project_id": pid, "defect_id": a["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)

        # 单删发一条（反向对照：接收端是活的）
        r = await client.post(f"{_BASE}/defects/{a['id']}/delete",
                              json={"project_id": pid, "defect_id": a["id"]}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 2) == 2, "单条回收要发得出——否则上面那几个 0 只是接收端坏了"
        assert "移入回收站" in _last(rec) and "（共" not in _last(rec), "单条不写「共 1 条」"

        # 彻底删除不发（回收站里的清库动作，订阅者已被「进回收站」通知过一次）
        r = await client.post(f"{_BASE}/defects/{a['id']}/purge", json={
            "project_id": pid, "defect_id": a["id"], "confirm_title": "待回收甲"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 2)
    finally:
        rec.stop()


# ══════════════ 4. 接收人解析 ══════════════
async def test_followers_resolve_to_their_union_and_tokens_dedupe(
    client, session, make_user
) -> None:
    """FOLLOW_PEOPLE 解成关注人的并集；与 CREATE_USER 重叠的人不重复念。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d320e4boss", admin=True)
        watcher, hw = await make_user("d320e4watch")
        pid = await _proj(client, hb, "D320关注")
        await _member(client, hb, pid, boss.id)
        await _member(client, hb, pid, watcher.id)
        d = await _defect(client, hb, pid, "被关注的缺陷")
        r = await client.post(f"{_BASE}/defects/{d['id']}/follow",
                              json={"project_id": pid, "defect_id": d["id"]}, headers=hw)
        assert r.status_code == 200, r.text

        cid = await _chan(session, "c-hook-fl", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "STATUS_CHANGED", [cid],
                   ["FOLLOW_PEOPLE", "CREATE_USER", "PROCESSOR"])

        r = await client.patch(f"{_BASE}/defects/{d['id']}",
                               json={"project_id": pid, "status": "in_process"}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_msgs(rec, 1) == 1
        seg = _last(rec).split("通知给：", 1)[1].splitlines()[0]
        names = seg.split("、")
        assert watcher.name in names, "关注人解出来了：" + seg
        assert boss.name in names
        assert len(names) == len(set(names)), "三个占位符指向同一个人时不重复念：" + seg
    finally:
        rec.stop()


async def test_receiver_removed_from_project_is_skipped_and_named(
    client, session, make_user
) -> None:
    """保存时校验过成员位，但人会事后被移出项目——发送时再判一次，并在回执点名。

    直接调钩子（不绕 client）：要的是**回执**这个形状，而缺陷域一处都不读回执（口径⑤），
    绕 HTTP 就看不到它了。第三段（c）钉「全员都不是成员」= 一条都不发。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d320e5boss", admin=True)
        guest, _hg = await make_user("d320e5guest")
        pid = await _proj(client, hb, "D320移除成员")
        await _member(client, hb, pid, boss.id)
        await _member(client, hb, pid, guest.id)
        # 两条订阅都在**移除之前**建（保存时校验成员位是腿 1 的判据，不在本例重复）
        await _chan(session, "c-hook-gone", ctype="WEBHOOK", config={"url": rec.url})
        await _chan(session, "c-hook-all", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "CREATE", ["c-hook-gone"], ["OPERATOR", guest.id])
        await _sub(client, hb, pid, "STATUS_CHANGED", ["c-hook-all"], [guest.id])
        d = await _defect(client, hb, pid, "成员变动时的缺陷")
        row = {"id": d["id"], "num": d["num"], "title": d["title"], "status": "new",
               "from_status": None, "handle_user_id": None, "created_by": boss.id}
        # 上面那次 POST 自己就发过一条（发射点在响应返回前 await 完，
        # 所以这里的计数是确定的）。后面各段一律比 n0 之上的**增量**——硬编码 1/2 会把
        # 这条算成钩子那次的份，于是永远差一条。
        n0 = len(rec.received)
        assert n0 == 1, "创建本身就应发一条，且此刻已全部落地：" + str(n0)

        # (a) 两人都还在：正文念两个名字
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="DEFECT", event="CREATE", objects=[row],
            operator_id=boss.id)
        assert out and out[0]["ok"] is True, out
        assert out[0]["skipped_not_member"] == []
        assert sorted(out[0]["receivers"]) == sorted([boss.name, guest.name]), out
        assert await _n_msgs(rec, n0 + 1) == n0 + 1

        # (b) 移出 guest：同一条订阅少一个人，且回执点名
        r = await client.delete(f"{_BASE}/projects/{pid}/members/{guest.id}", headers=hb)
        assert r.status_code == 200, r.text
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="DEFECT", event="CREATE", objects=[row],
            operator_id=boss.id)
        assert out[0]["receivers"] == [boss.name], out
        assert out[0]["skipped_not_member"] == [guest.id], "跳过的人必须点名，不能静默少发"
        assert await _n_msgs(rec, n0 + 2) == n0 + 2
        seg = _last(rec).split("通知给：", 1)[1].splitlines()[0]
        assert guest.name not in seg and boss.name in seg, "正文里也不许念被跳过的人：" + seg

        # (c) 全员都不是成员 → 一条都不发，reason 说清为什么
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="DEFECT", event="STATUS_CHANGED",
            objects=[{**row, "from_status": "in_process"}], operator_id=guest.id)
        assert len(out) == 1 and out[0]["sent"] is False, out
        assert "接收人均已不是本项目成员" in out[0]["reason"], out
        assert len(rec.received) == n0 + 2, "解不出人就不发：不打扰 + 回执说清"
    finally:
        rec.stop()


# ══════════════ 5. EMAIL：地址只来自 IAM ══════════════
async def test_email_carries_iam_addresses_not_the_channel_default(
    client, session, make_user
) -> None:
    """解出的接收人邮箱进 RCPT；渠道 config["to_addr"] 不作为订阅的兜底。

    「渠道默认收件人没收到」必须钉：把它当兜底等于把通知发给订阅里没点过的人——与 D319
    那条凭据外送是同一类错误（方向相反，都是把平台当成别人的中继）。
    """
    srv = FakeSmtp()
    try:
        boss, hb = await make_user("d320e6boss", admin=True)
        dev, _hd = await make_user("d320e6dev")
        pid = await _proj(client, hb, "D320邮箱")
        await _member(client, hb, pid, boss.id)
        await _member(client, hb, pid, dev.id)
        await _set_email(client, hb, boss.id, "boss@tp.local")
        await _set_email(client, hb, dev.id, "dev@tp.local")
        cid = await _chan(session, "c-hook-mail", ctype="EMAIL",
                          config=_email_config(srv), name="邮件组")
        await _sub(client, hb, pid, "CREATE", [cid], ["CREATE_USER", "PROCESSOR"])

        await _defect(client, hb, pid, "邮件通知的缺陷", handle_user_id=dev.id)
        msgs = await _drain_smtp(srv, 1)
        assert len(msgs) == 1, "一次事件 = 一次 SMTP（多收件人在同一个 To 里）"
        _from, rcpt, raw = msgs[0]
        assert b"boss@tp.local" in rcpt and b"dev@tp.local" in rcpt, rcpt
        assert b"ops@tp.local" not in rcpt, "config['to_addr'] 是渠道页测试发送的对象，不是兜底"
        body = _body(raw)
        assert "新建缺陷" in body and "邮件通知的缺陷" in body
        assert "通知给：" in body and dev.name in body
        assert "@tp.local" not in body, "正文不带邮箱：webhook 会原样打印，IAM 地址不外送"
    finally:
        srv.stop()


async def test_email_channel_without_any_email_never_opens_smtp(
    client, session, make_user
) -> None:
    """接收人一个邮箱都没有 → 不发，且**一条 SMTP 连接都不发起**。

    connections==0 是唯一不留死连接、也不靠超时节奏的证法（test_notify D140 (b) 同法）。
    回执要说清是「接收人均无邮箱」，不能冒充「渠道不存在」。
    """
    srv = FakeSmtp()
    try:
        boss, hb = await make_user("d320e7boss", admin=True)
        pid = await _proj(client, hb, "D320无邮箱")
        await _member(client, hb, pid, boss.id)   # 有成员位，但 profile 没有 email
        cid = await _chan(session, "c-hook-noemail", ctype="EMAIL",
                          config=_email_config(srv), name="邮件组")
        await _sub(client, hb, pid, "CREATE", [cid], ["CREATE_USER"])
        d = await _defect(client, hb, pid, "无邮箱接收人")
        assert srv.connections == 0, "接收人不合格必须拦在打开 SMTP 之前"
        assert srv.messages == []
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="DEFECT", event="CREATE",
            objects=[{"id": d["id"], "num": d["num"], "title": d["title"], "status": "new",
                      "from_status": None, "handle_user_id": None, "created_by": boss.id}],
            operator_id=boss.id)
        assert len(out) == 1 and out[0]["ok"] is False, out
        assert "接收人均无邮箱地址" in out[0]["error"], out
        assert out[0]["skipped_no_email"] == [boss.id], "无邮箱的人也要点名"
    finally:
        srv.stop()


# ══════════════ 6/7. D28 落账 + 吞异常点 ══════════
async def test_last_send_records_the_outcome_and_receipt_does_not_leak(
    client, session, make_user
) -> None:
    """发送结果逐渠道落 notify_channel.last_send（D28）；缺陷响应里没有任何通知痕迹。"""
    rec = FakeReceiver(status=500, body="boom")
    try:
        boss, hb = await make_user("d320e8boss", admin=True)
        pid = await _proj(client, hb, "D320落账")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-bad", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "CREATE", [cid], ["CREATE_USER"])

        d = await _defect(client, hb, pid, "接收端 500")
        assert await _n_msgs(rec, 1) == 1
        chan = await session.get(NotifyChannel, cid)
        await session.refresh(chan)
        assert chan.last_send is not None and chan.last_send["ok"] is False, chan.last_send
        assert chan.last_send["error"] == "HTTP 500", chan.last_send
        assert chan.last_send["raw"] == "boom"
        assert chan.last_send["checked_at"], "落账要带时间（渠道列表那一列读它）"
        # 缺陷域不读回执：通知失败不许在业务响应里留痕
        assert not [k for k in d if "notif" in k], d
        assert d["title"] == "接收端 500"
    finally:
        rec.stop()


async def test_broken_sender_does_not_break_the_defect_save(
    client, session, make_user, monkeypatch
) -> None:
    """吞异常点必须在 core：senders.send 真抛 → 缺陷照样 201，主路不受影响。

    这条同时是「摘掉 core.object_event 那层 try/except 变异必红」的靶。
    last_send 仍要如实落账（钩子先 commit 再上抛）——「通知坏了」是可查的事实，不是幽灵。
    """
    async def _boom(*_a, **_kw):
        raise RuntimeError("发送器坏了")

    monkeypatch.setattr(senders, "send", _boom)
    boss, hb = await make_user("d320e9boss", admin=True)
    pid = await _proj(client, hb, "D320吞异常")
    await _member(client, hb, pid, boss.id)
    cid = await _chan(session, "c-hook-boom", ctype="WEBHOOK",
                      config={"url": "http://127.0.0.1:9/hook"})
    await _sub(client, hb, pid, "CREATE", [cid], ["CREATE_USER"])

    r = await client.post(_BASE + "/defects",
                          json={"project_id": pid, "title": "通知炸了也要建起来"}, headers=hb)
    assert r.status_code == 201, r.text
    assert r.json()["title"] == "通知炸了也要建起来"
    chan = await session.get(NotifyChannel, cid)
    await session.refresh(chan)
    assert chan.last_send is not None and chan.last_send["ok"] is False, chan.last_send
    assert "RuntimeError" in chan.last_send["error"], chan.last_send
    # 会话被钩子洗清了：同一个 client 紧接着还能正常读写（脏会话会在这里炸）
    r = await client.get(_BASE + "/defects", params={"project_id": pid}, headers=hb)
    assert r.status_code == 200 and r.json()["total"] == 1, r.text


# ══════════════ 8. 三份词表相等（第 11 道差集：同一枚举两端手写） ══════════
def test_event_vocabulary_is_the_same_in_all_three_places() -> None:
    """后端表列 / 发射点常量 / 前端 EVENTS + 后端模板 label 必须逐字一致。

    defect 与 notify 互不 import（契约 1），词表**必然**是手抄的三份——手抄不比对迟早分叉，
    而分叉的表现是「订阅建得出来但永不通知」，没有任何人会报错。
    """
    emit = {DEFECT_EVENT_CREATE, DEFECT_EVENT_STATUS_CHANGED, DEFECT_EVENT_DELETED,
            DEFECT_EVENT_COMMENT, DEFECT_EVENT_ASSIGN}
    assert emit == set(SUBSCRIPTION_EVENTS), \
        "发射点与订阅词表分叉：" + str(emit ^ set(SUBSCRIPTION_EVENTS))
    # 发射点用的就是这五个常量（防止有人现场写字符串绕过比对）。分母是实测出来的：
    # CREATE 2 处（defect_create + D327 批量导入 routes.py）、COMMENT/ASSIGN 各 1 处、
    # STATUS_CHANGED 1 处、DELETED 2 处（单删 + 批量删），合计 7 个发射点。
    # ⚠ 分母跨两个文件：routes.py 是 multipart 独立 router，不并进 services.py（见其模块
    #   docstring），只看 services.py 会让导入那条发射点对本门不可见 = 新增事件形状静默漂移。
    src = pathlib.Path(defect_svc.__file__).read_text(encoding="utf-8")
    src += pathlib.Path(defect_routes.__file__).read_text(encoding="utf-8")
    for const, want in (("DEFECT_EVENT_CREATE", 2),
                        ("DEFECT_EVENT_STATUS_CHANGED", 1),
                        ("DEFECT_EVENT_DELETED", 2),
                        ("DEFECT_EVENT_COMMENT", 1),
                        ("DEFECT_EVENT_ASSIGN", 1)):
        got = src.count("event=" + const)
        assert got == want, const + " 发射点数 = " + str(got) + "（应为 " + str(want) + "）"
    assert src.count("await object_event(") == 7, "发射点总数变了，上面的分母要一起改"
    assert 'event="' not in src, "有发射点现场写事件字面量，绕过了常量比对"

    fe = _FE_FILE.read_text(encoding="utf-8")
    fe_events = set(re.findall(r'"([A-Z_]+)"',
                               fe.split("export type NotifyEvent =", 1)[1].split(";", 1)[0]))
    assert fe_events == set(SUBSCRIPTION_EVENTS), "前端类型与后端词表分叉：" + str(fe_events)
    assert len(fe_events) == 5, "类型别名少了成员 = 本例分母被架空"

    # 展示词：订阅页与通知正文两处必须同一个词（用户看到的「状态变化」不能变「状态变更」）
    for ev, label in template.EVENT_LABEL["DEFECT"].items():
        assert ev in fe_events, "模板认得的事件不在词表里：" + ev
        assert '"' + ev + '", label: "' + label + '"' in fe, \
            "事件 " + ev + " 的展示词两边不一致：后端=" + label
    assert set(template.EVENT_LABEL["DEFECT"]) == set(SUBSCRIPTION_EVENTS), "模板漏了一个事件"


# ══════════════ 9. 模板纯函数：批量计数与截断 ══════════
def test_template_counts_the_whole_batch_but_lists_a_cap() -> None:
    """截断必须说清「还有几条」——否则「正文里没有」会被读成「没发生」。"""
    many = [{"id": "d" + str(i), "num": 100000 + i, "title": "标题" + str(i), "status": "new",
             "from_status": None, "handle_user_id": None, "created_by": "u1"}
            for i in range(template.OBJECT_LIST_CAP + 5)]
    md = template.render_object_event({"object_type": "DEFECT", "event": "DELETED",
                                       "objects": many,
                                       "operator_name": "张三",
                                       "receiver_names": ["张三", "李四"]})
    assert "移入回收站（共 " + str(len(many)) + " 条）" in md, "计数永远是全量"
    assert md.count("\n- #") == template.OBJECT_LIST_CAP, "正文只列前若干条"
    assert "另有 5 条" in md and "正文只列前 " + str(template.OBJECT_LIST_CAP) + " 条" in md
    assert "标题" + str(len(many) - 1) not in md, "最后一条确实没列出来（否则截断是假的）"
    assert "标题" + str(template.OBJECT_LIST_CAP - 1) in md, "截断点之前的一条要在（证明不是没列）"
    assert "操作人：张三" in md and "通知给：张三、李四" in md

    # 缺什么不显什么：没有操作人/状态名就不画空壳，也不抛
    md2 = template.render_object_event({"object_type": "DEFECT", "event": "STATUS_CHANGED",
                                        "objects": [{"id": "x", "num": 1, "title": "只有标题"}]})
    assert "操作人" not in md2 and "通知给" not in md2
    assert "状态变化" in md2 and "- #1 只有标题（[打开](/defects/x)）" in md2
    # 词表外的 event 渲染原文，不编友好话（与 REPORT_STATUS_LABEL 同纪律）
    assert "ASSIGNED" in template.render_object_event({"object_type": "DEFECT", "event": "ASSIGNED", "objects": []})


# ══════════════ 10. D321 腿：评论与分配处理人 ══════════════
async def test_comment_fires_on_top_level_only(client, session, make_user) -> None:
    """顶层评论发一条，**回复不发**；最后再补一条顶层的当反向对照。

    「回复不发」是与 MS 同裁的口径（MS 的 REPLY 不进订阅面，且回复也不会喂给 COMMENT 订阅者），
    所以中间那个 0 必须有一次「同一接收端随后真的收到了」兜住，否则它只是接收端坏了。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d321c1boss", admin=True)
        pid = await _proj(client, hb, "D321评论")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-cmt", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "COMMENT", [cid], ["CREATE_USER"])

        d = await _defect(client, hb, pid, "评论通知的缺陷")
        await _quiet(rec, 0)   # 只订阅了 COMMENT：新建不发

        r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
            "project_id": pid, "defect_id": d["id"], "content": "补充复现步骤"}, headers=hb)
        assert r.status_code == 201, r.text
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        assert "新增评论" in text, text
        assert "评论：补充复现步骤" in text, "正文要说清这次到底是什么事：" + text
        assert "#" + str(d["num"]) in text and "评论通知的缺陷" in text

        r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
            "project_id": pid, "defect_id": d["id"], "content": "同意",
            "parent_id": r.json()["id"]}, headers=hb)
        assert r.status_code == 201, r.text
        await _quiet(rec, 1)   # 回复不发

        r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
            "project_id": pid, "defect_id": d["id"], "content": "再来一条顶层的"}, headers=hb)
        assert r.status_code == 201, r.text
        assert await _n_msgs(rec, 2) == 2, "接收端是活的——上面那个 0 才是判定生效"
    finally:
        rec.stop()


async def test_comment_excerpt_is_flattened_and_capped(client, session, make_user) -> None:
    """长评论进通知要压平 + 截断 + **留记号**：不写记号，「通知里没后半句」会被读成「评论里没有」。"""
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d321c2boss", admin=True)
        pid = await _proj(client, hb, "D321长评论")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-cmtlong", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "COMMENT", [cid], ["CREATE_USER"])
        d = await _defect(client, hb, pid, "长评论")

        long_text = ("第一段日志\n第二段日志 " + "甲" * template.COMMENT_EXCERPT_CAP + " 结尾标记")
        r = await client.post(f"{_BASE}/defects/{d['id']}/comments", json={
            "project_id": pid, "defect_id": d["id"], "content": long_text}, headers=hb)
        assert r.status_code == 201, r.text
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        line = [ln for ln in text.splitlines() if ln.startswith("- #")][0]
        assert "第一段日志 第二段日志 " in line, "换行压成空格：不压时这一行到第一段日志就断了"
        assert "甲" * 100 in line, "正文确实带了评论内容（不是截没了）"
        assert "评论已截断" in text, "截断必须留记号：" + text[-60:]
        assert "结尾标记" not in text, "上限之后的内容确实没进正文"
    finally:
        rec.stop()


async def test_assign_fires_only_when_the_handler_really_changes(
    client, session, make_user
) -> None:
    """三条腿：换成某人发一条并带**新处理人的名字** → 同一个人原样送回不发 → 清空算一次。

    正文必须有名字：ASSIGN 的全部信息就是那个人，写用户 id 等于没说。
    清空这一腿同时是模板「处理人已清空」那行的唯一读者（载荷里没有 handler_name）。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d321a1boss", admin=True)
        pid = await _proj(client, hb, "D321分配")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-assign", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "ASSIGN", [cid], ["OPERATOR"])

        d = await _defect(client, hb, pid, "分配通知的缺陷")
        await _quiet(rec, 0)   # 新建时没有处理人这件事，与 ASSIGN 无关

        r = await client.patch(f"{_BASE}/defects/{d['id']}", json={
            "project_id": pid, "handle_user_id": boss.id,
            "handle_user_set": True}, headers=hb)
        assert r.status_code == 200 and r.json()["handle_user_id"] == boss.id, r.text
        assert await _n_msgs(rec, 1) == 1
        text = _last(rec)
        assert "分配处理人" in text and "处理人：" + boss.name in text, text

        r = await client.patch(f"{_BASE}/defects/{d['id']}", json={
            "project_id": pid, "handle_user_id": boss.id,
            "handle_user_set": True}, headers=hb)
        assert r.status_code == 200 and r.json()["handle_user_id"] == boss.id, r.text
        await _quiet(rec, 1)   # 表单原样送回同一个人 = 什么都没发生

        r = await client.patch(f"{_BASE}/defects/{d['id']}", json={
            "project_id": pid, "title": "分配通知的缺陷（改题）"}, headers=hb)
        assert r.status_code == 200, r.text
        await _quiet(rec, 1)   # 改题不动处理人

        r = await client.patch(f"{_BASE}/defects/{d['id']}", json={
            "project_id": pid, "handle_user_id": None, "handle_user_set": True}, headers=hb)
        assert r.status_code == 200 and r.json()["handle_user_id"] is None, r.text
        assert await _n_msgs(rec, 2) == 2, "接手的人没了，创建人需要知道"
        line = [ln for ln in _last(rec).splitlines() if ln.startswith("- #")][0]
        assert "处理人已清空" in line, line
        assert "未知" not in line, "没有新处理人就说「已清空」，不画「未知」：" + line
    finally:
        rec.stop()


async def test_assign_with_only_handle_user_receivers_sends_nothing_when_cleared(
    client, session, make_user
) -> None:
    """只挂 PROCESSOR 的订阅遇上「清空处理人」：发射点发了，但解不出人 → 一条都不发。

    这条钉的是发射点注释里承诺的那句「不为本事件另开兜底路径」：正确反应是不打扰 +
    回执说清，而不是回落到渠道 config 里那个人（那是渠道页测试发送的对象）。
    """
    rec = FakeReceiver()
    try:
        boss, hb = await make_user("d321a2boss", admin=True)
        pid = await _proj(client, hb, "D321分配无人")
        await _member(client, hb, pid, boss.id)
        cid = await _chan(session, "c-hook-assign-none", ctype="WEBHOOK", config={"url": rec.url})
        await _sub(client, hb, pid, "ASSIGN", [cid], ["PROCESSOR"])
        out = await subscription_hooks.on_object_event(
            session, project_id=pid, object_type="DEFECT", event="ASSIGN",
            objects=[{"id": "d-clear", "num": 1, "title": "清空处理人", "status": "new",
                      "from_status": None, "handle_user_id": None, "created_by": boss.id}],
            operator_id=boss.id)
        assert len(out) == 1 and out[0]["sent"] is False, out
        assert "没有可通知的接收人" in out[0]["reason"], out
        await _quiet(rec, 0)
    finally:
        rec.stop()


def test_senders_to_addrs_only_affects_email() -> None:
    """to_addrs 只对 EMAIL 有意义：其余四类的「发给谁」在 config 的 url 里。

    不静默收下这个参数是刻意的——那会让调用方以为自己在控制收件人。
    """
    src = _SENDERS_FILE.read_text(encoding="utf-8")
    body = src.split("async def send(", 1)[1]
    assert "_send_email(config, markdown, to_addrs)" in body, "EMAIL 腿没把 to_addrs 传下去"
    assert "_send_http(ctype, config, markdown)" in body, "HTTP 腿不该收到 to_addrs"
    smtp = src.split("def _smtp_send(", 1)[1].split("async def", 1)[0]
    assert "dict.fromkeys" in smtp, "同一地址解到两次要在 RCPT 前去重"
    assert "resolved" in smtp and "to_addr" in smtp, "没传解析结果时仍回落渠道自己的配置"
