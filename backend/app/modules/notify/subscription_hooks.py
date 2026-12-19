"""对象事件 → 项目订阅的钩子实现（D320 腿 3，core.set_object_event_hook 的唯一实现）。

装配（main.create_app）：`set_object_event_hook(subscription_hooks.on_object_event)`——
core 只调钩子不认识 notify / defect / functional（契约 1 由 lint-imports 守着），本模块读
别的域只走**表名 SQL**（R28 先例），读自己的 notify_subscription/notify_channel 才用 ORM。

D322 打开对象轴之后，本模块里**按对象分叉的只有三处**（其余一律与对象无关）：
①关注人表（_FOLLOWER_SQL）、②承办人列（_ASSIGNEE_KEY）、③正文文案（在 template 里）。
加第三类对象时漏改前两处 = 该类订阅建得出来却**永不解出人**（③漏了 = 用例的正文喊「处理人」）。
五条口径（每条都在 tests/test_d320_defect_events.py / tests/test_d322_object_axis.py 有钉它的用例）：

① **一条订阅 × 一个渠道 = 一次外呼**，接收人写在正文里，不按人循环发。
   webhook/钉钉/企微/飞书的「收件人」是那个群，不是某个人：5 个接收人 × 2 个渠道发 10 条
   只会让群里出现 10 条一模一样的消息——D320 立「三条事件」就是为了少发，不能在这一层
   把省下来的量乘回去。EMAIL 是唯一按人投递的渠道：解出的地址进同一次 SMTP 的 To 列表。

② **接收人是解出来的，不是发出来的**（D319 同族）。占位符按事件上下文解成用户 id，
   非占位符 token 只在**仍是本项目成员**时才算数（保存后被人移出项目是会发生的）；
   邮箱只从 app_user.email 来，非成员/无邮箱的人**跳过并写进回执点名**。
   本模块没有任何一条路径能让请求体把一个地址递到 SMTP 里。

③ **解不出人就不发**。 EMAIL 没有地址 = 发给自己也不知道发给谁；webhook 一个名字都没有
   = 往群里喊一句与本项目无关的话。「订阅里的人都不在了」的正确反应是不打扰 + 回执说清，
   不是换个对象硬发。这与 senders 的测试发送口径**故意不同**：那边 config["to_addr"] 是
   渠道自己的配置（渠道页的「测试发送」发给谁），不归订阅管。

④ **异常不在这里吞**（吞在 core.object_event 那唯一一处，保证「摘掉那层 try/except
   变异必红」）；只在自己的 commit 失败时 rollback 洗清会话再上抛——发射点在业务
   commit 之后、响应返回之前，脏会话留给下一次请求会是别人的 bug。

⑤ 发送结果逐渠道落 notify_channel.last_send（D28，与测试发送同形），回执**不回传业务**：
   core.object_event 返回的 list 在业务域一处都不读——通知失败不改写「已保存」这个事实。
"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import bindparam, select, text

from app.modules.notify import inbox_services, senders, template
from app.modules.notify.models import (
    RECEIVER_PLACEHOLDERS,
    NotifyChannel,
    NotifySubscription,
    NotifySubscriptionTemplate,
)
from app.shared.utcnow import utc_now_iso

# 接收人 token 认不出来的那些（非占位符且已不是成员）在回执里的点名键名。
SKIPPED_NOT_MEMBER = "not_member"
SKIPPED_NO_EMAIL = "no_email"

# ASSIGN 要额外解一次新承办人的显示名（见 _with_assignee_names）。词表真值在
# models.SUBSCRIPTION_EVENTS；这里只把「需要额外补读」的那个事件挑出来，
# 相等性由 tests/test_d320_defect_events.py 钉住（拼错就是一条永不命中的分支）。
EVENT_ASSIGN = "ASSIGN"

# ── 对象轴的分叉点（全模块只有这两个字典认识「有哪些对象」）────────────────────
# 关注人表：各对象域自己的表，字段名同为 (subject_id 列名, user_id)。表名 SQL，不 import 域模型。
_FOLLOWER_SQL: dict[str, Any] = {
    "DEFECT": text("SELECT user_id FROM defect_follower WHERE defect_id IN :ids"),
    "FUNCTIONAL_CASE": text(
        "SELECT user_id FROM functional_case_follower WHERE case_id IN :ids"),
    "TEST_PLAN": text("SELECT user_id FROM plan_follower WHERE plan_id IN :ids"),
}
# 承办人列：MS 的接收人词表只有 HANDLE_USER 一个 token（取证 NoticeConstants.java:197-207，
# 没有「责任人」），而它指的是「这件事的承办人」——缺陷是处理人、用例是责任人（
# functional/models.py:49 的原话）。所以同一个 token 按对象解成不同列，不新增第五个词。
# （本仓那个 token 现在叫 `PROCESSOR`，见 models.RECEIVER_PLACEHOLDERS 的改名理由；
#   这里保留 MS 的原词是因为这句是在说 MS 的词表长什么样。）
# TEST_PLAN 复用 owner_id：plan_record.owner_id 与用例的 owner_id 是同一语义（D279 补的
# 责任人展示位），称呼也同词（template.ASSIGNEE_ROLE），所以这里只是把列名接上。
_ASSIGNEE_KEY: dict[str, str] = {"DEFECT": "handle_user_id", "FUNCTIONAL_CASE": "owner_id",
                                 "TEST_PLAN": "owner_id"}

# 成员位 + 邮箱：项目内成员才配收到本项目的事；邮箱只有 IAM 里这一个来源。
_SQL_MEMBERS = text(
    "SELECT user_id FROM project_member "
    "WHERE project_id = :pid AND user_id IN :uids").bindparams(
    bindparam("uids", expanding=True))
_SQL_USERS = text("SELECT id, name, email FROM app_user WHERE id IN :ids").bindparams(
    bindparam("ids", expanding=True))


def _as_list(val: Any) -> list[str]:
    """JSON 列的驱动回读形状不保证（list / str）——hooks._handle 同款归一。"""
    if isinstance(val, str):
        val = json.loads(val)
    return [str(v) for v in (val or [])]


def _build_payload(object_type: str, event: str, items: list[dict[str, Any]],
                   operator_name: str | None, receiver_names: list[str]) -> dict[str, Any]:
    """模板入参白名单：对象 + 事件 + 对象行 + 两个显示名。没有 config、没有密钥、没有邮箱。

    receiver_names 进正文（「通知给：张三、李四」）是①的另一半：群渠道只有这一处能把
    「这条是给谁的」说清楚。邮箱**不进**载荷——正文会被 webhook 原样打印，把 IAM 里的
    地址推到第三方端点上就是 D319 那条凭据外送的同一类错误。
    """
    return {"object_type": object_type, "event": event, "objects": items,
            "operator_name": operator_name, "receiver_names": receiver_names}


async def _names(db, user_ids: list[str]) -> dict[str, tuple[str, str | None]]:
    """{user_id: (显示名, 邮箱或 None)}；查不到的人不在字典里（调用方按「不认识」处理）。"""
    if not user_ids:
        return {}
    rows = (await db.execute(_SQL_USERS, {"ids": user_ids})).all()
    return {str(r[0]): (str(r[1] or ""), (str(r[2]) if r[2] else None)) for r in rows}


async def _followers(db, object_type: str, object_ids: list[str]) -> list[str]:
    """FOLLOW_PEOPLE 的解集。表里没有这个对象 = 一类没关注人可解（不是查全表、更不是抛）。"""
    stmt = _FOLLOWER_SQL.get(object_type)
    if stmt is None or not object_ids:
        return []
    rows = (await db.execute(stmt.bindparams(bindparam("ids", expanding=True)),
                             {"ids": object_ids})).all()
    return [str(r[0]) for r in rows]


async def _follower_ids(db, object_type: str, items: list[dict[str, Any]]) -> list[str]:
    """关注人解集 = 载荷快照 ∪ 现查关注表（按首次出现保序，同 _resolve 的纪律）。

    为什么允许载荷带快照：物理删的那一类对象（TEST_PLAN 的 DELETED）在通知发出时**行已经没了**，
    关注关系也在同一条事务里删净——只认现查就等于「删除时通知关注人」这条订阅永不触发。
    载荷里没有快照的（全部 UPDATE 类事件）行为与以前逐字相同：只查表。
    快照只是**用户 id**，不是地址：成员位与邮箱仍在下面按库现判，所以 D319 那条
    「地址不能被调用方递进来」不受影响——伪造的 id 要么不是本项目成员（跳过并点名），
    要么本来就有收本事件通知的资格。
    """
    out: list[str] = []

    def _add(uid: str) -> None:
        if uid and uid not in out:
            out.append(uid)

    for d in items:
        for uid in _as_list(d.get("follower_ids")):
            _add(uid)
    for uid in await _followers(db, object_type,
                                [str(d.get("id") or "") for d in items if d.get("id")]):
        _add(uid)
    return out


async def _with_assignee_names(db, object_type: str,
                               rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """ASSIGN 专用：把新承办人的 **id + 显示名** 并进载荷，返回浅拷贝列表。

    为什么在这里补读一次 app_user（而不是让发射点带上）：业务域发的是 id，跨模块传显示名
    要么 import 要么把名字塞进事件契约——都不值。而「承办人变成 5f3a…9c」这种正文等于没
    说：ASSIGN 的全部信息就是那个人。读的正是解接收人用的同一张表、同一条 SQL。

    assignee_id 也在这里归一（不是让模板去读 handle_user_id / owner_id）：那两列名是**对象
    私有的**，模板一旦认识它们就再不是对象无关的。有了 id，模板才分得清两种「名字是空」——
    id 也空 = 承办人**已清空**（渲染「已清空」），id 有名字空 = 这个人查不到了（不编称呼）。
    """
    key = _ASSIGNEE_KEY.get(object_type)
    if key is None:
        return rows
    ids = [str(r.get(key) or "") for r in rows]
    info = await _names(db, [i for i in ids if i])
    out: list[dict[str, Any]] = []
    for r in rows:
        uid = str(r.get(key) or "")
        out.append({**r, "assignee_id": uid or None,
                    "assignee_name": (info.get(uid, ("", None))[0] or None) if uid else None})
    return out


async def _resolve(db, project_id: str, object_type: str, tokens: list[str],
                   items: list[dict[str, Any]],
                   operator_id: str | None) -> tuple[list[str], dict[str, list[str]]]:
    """接收人 token → 有序去重的用户 id + 各类跳过点名。

    去重按**首次出现**保序：CREATE 事件里 CREATE_USER 与 OPERATOR 是同一个人，
    不解成一个人两次的话 EMAIL 的 To 会重复、正文会重复念名字。
    """
    skipped: dict[str, list[str]] = {SKIPPED_NOT_MEMBER: [], SKIPPED_NO_EMAIL: []}
    created_by = str(items[0].get("created_by") or "") if items else ""
    assignee_key = _ASSIGNEE_KEY.get(object_type)
    handles = [str(i.get(assignee_key) or "") for i in items] if assignee_key else []
    follower_ids = await _follower_ids(db, object_type, items)
    out: list[str] = []

    def _add(uid: str | None) -> None:
        if uid and uid not in out:
            out.append(uid)

    for tok in tokens:
        if tok in RECEIVER_PLACEHOLDERS:
            if tok == "CREATE_USER":
                _add(created_by or None)
            elif tok == "OPERATOR":
                _add(operator_id)
            elif tok == "PROCESSOR":
                for h in handles:
                    _add(h or None)
            else:  # FOLLOW_PEOPLE：一批对象取关注人的并集（谁关注了哪条，正文不区分到人）
                for f in follower_ids:
                    _add(f)
        else:
            _add(tok)
    if not out:
        return [], skipped
    # 成员位在**发送时**再判一次：保存时校验过，但人可以事后被移出项目。
    members = {str(r[0]) for r in (await db.execute(
        _SQL_MEMBERS, {"pid": project_id, "uids": out})).all()}
    keep: list[str] = []
    for uid in out:
        if uid in members:
            keep.append(uid)
        else:
            skipped[SKIPPED_NOT_MEMBER].append(uid)
    return keep, skipped


async def _send_one(db, chan: NotifyChannel, markdown: str, to_addrs: list[str] | None,
                    failures: list[Exception]) -> senders.SendResult:
    """单渠道发送 + D28 落账。语义与 hooks._send_one 一致：senders.send 永不抛，
    真抛 = 实现坏了 → 先如实落账再收集，末尾交唯一吞点，不在这里私自吞。"""
    try:
        res = await senders.send({"type": chan.type, "config": dict(chan.config or {})},
                                 markdown, to_addrs=to_addrs)
    except Exception as e:  # noqa: BLE001
        failures.append(e)
        res = senders.SendResult(ok=False, error=type(e).__name__ + ": " + str(e)[:180])
    chan.last_send = {"ok": res.ok, "latency_ms": res.latency_ms, "error": res.error,
                      "raw": res.raw, "checked_at": utc_now_iso()}
    return res


async def on_object_event(db, *, project_id: str, object_type: str, event: str,
                          objects: list[dict[str, Any]],
                          operator_id: str | None = None) -> list[dict[str, Any]]:
    """core 钩子实现：本项目的本事件订阅逐条解接收人、逐渠道发一条，返回逐渠道回执。

    返回 [] 有三种真相（没订阅 / 订阅全 disabled / 钩子自己炸了被 core 吞），调用方
    分不出来也**不需要**分——见 core.object_event 的返回值口径。
    """
    try:
        return await _handle(db, project_id, object_type, event, objects, operator_id)
    except Exception:
        # 只洗会话，不吞语义——上抛给 core.object_event（唯一吞异常点）。发射点在业务
        # commit 之后，脏会话不清会把故障传染给复用同一连接的下一个请求。
        try:
            await db.rollback()
        except Exception:  # pragma: no cover  会话彻底坏了也没别的办法，异常照上抛
            pass
        raise


async def _handle(db, project_id: str, object_type: str, event: str,
                  items: list[dict[str, Any]], operator_id: str | None) -> list[dict[str, Any]]:
    subs = (await db.execute(
        select(NotifySubscription)
        .where(NotifySubscription.project_id == project_id,
               NotifySubscription.object_type == object_type,
               NotifySubscription.event == event,
               NotifySubscription.enabled == 1)
        .order_by(NotifySubscription.id))).scalars().all()
    if not subs:
        return []
    rows = [d for d in items if isinstance(d, dict)]
    if event == EVENT_ASSIGN:
        # 换承办人的通知里必须有新承办人的**名字**，id 不算信息（见 _with_assignee_names）。
        rows = await _with_assignee_names(db, object_type, rows)
    operator_name = None
    if operator_id:
        # 查不到的操作人 → None：模板缺行不显，不拿裸 id 塞进正文（也不抛 KeyError）。
        operator_name = (await _names(db, [operator_id])).get(operator_id, ("", None))[0] or None

    out: list[dict[str, Any]] = []
    failures: list[Exception] = []
    for sub in subs:
        tokens = _as_list(sub.receivers)
        user_ids, skipped = await _resolve(db, project_id, object_type, tokens, rows, operator_id)
        info = await _names(db, user_ids)
        addrs: list[str] = [mail for u in user_ids if (mail := (info.get(u) or ("", None))[1])]
        names = [info[u][0] or u for u in user_ids if u in info]
        # 认不出的人（不在 app_user）与没有邮箱的人都要点名，不能静默少发一个人。
        unknown = [u for u in user_ids if u not in info]
        no_email = [u for u in user_ids if u in info and not info[u][1]]
        skipped[SKIPPED_NO_EMAIL] = no_email
        base: dict[str, Any] = {"subscription_id": sub.id, "object_type": object_type,
                                "event": event, "receivers": names, "receiver_ids": user_ids,
                                "unknown_users": unknown,
                                "skipped_not_member": skipped[SKIPPED_NOT_MEMBER],
                                "skipped_no_email": no_email}
        if not user_ids:
            # ③：一个人都解不出来 → 一条都不发，reason 说清为什么没发。
            out.append({**base, "sent": False,
                        "reason": "接收人均已不是本项目成员，未发送"
                        if skipped[SKIPPED_NOT_MEMBER] else "没有可通知的接收人，未发送"})
            continue
        if not names:
            # 解出的 id 在 app_user 里全查不到（用户被物理删除）：没有名字就没有正文里的
            # 「通知给」，也不发——发一条谁都不认识的编号没有任何用处。
            out.append({**base, "sent": False, "reason": "接收人在用户表里查不到，未发送"})
            continue
        # D329 站内信：**逐人落一行快照，在渠道循环之前、只调一次**。位置是有讲究的：
        # - 在 `if not user_ids` / `if not names` 之后 → 解不出人就不写盒子，与渠道同一个判据
        #   （写一条「通知给：〈空〉」的消息等于制造一条读不出来的未读）。
        # - 在 `render_object_event` 之前 → 正文模板坏了也不影响站内信落账。收件箱要存的只是
        #   id+name 快照，把「盒子有没有这行」绑在「Markdown 拼不拼得出来」上是没有必要的耦合。
        # - 在 `for cid` 之前 → 多渠道不多发（三个渠道三次循环会写三行）；而一条 webhook 挂了
        #   （`failures` 非空、末尾上抛）也不该把已经写进盒子的事回滚掉——emit_inbox 自己 commit。
        await inbox_services.emit_inbox(
            db, project_id=project_id, object_type=object_type, event=event, items=rows,
            receiver_ids=user_ids, operator_id=operator_id, operator_name=operator_name)
        custom = (await db.execute(select(NotifySubscriptionTemplate).where(
            NotifySubscriptionTemplate.project_id == project_id,
            NotifySubscriptionTemplate.object_type == object_type,
            NotifySubscriptionTemplate.event == event))).scalar_one_or_none()
        md = template.render_custom(custom.title, custom.content, _build_payload(
            object_type, event, rows, operator_name, names)) if custom is not None \
            else template.render_object_event(_build_payload(
                object_type, event, rows, operator_name, names))
        for cid in _as_list(sub.channel_ids):
            receipt = {**base, "channel_id": cid}
            chan = (await db.execute(
                select(NotifyChannel).where(NotifyChannel.id == cid))).scalar_one_or_none()
            if chan is None:
                out.append({**receipt, "ok": False, "error": "渠道不存在"})
                continue
            if chan.type == "EMAIL" and not addrs:
                # ③：邮箱渠道一个地址都没有 → 不发。不回落到 config["to_addr"]：那是渠道页
                # 「测试发送」的对象，把它当订阅的兜底等于把通知发给订阅没点过的人。
                out.append({**receipt, "name": chan.name, "ok": False,
                            "error": "接收人均无邮箱地址，未发送"})
                continue
            res = await _send_one(db, chan, md, addrs if chan.type == "EMAIL" else None,
                                  failures)
            out.append({**receipt, "name": chan.name, "ok": res.ok, "error": res.error,
                        "addresses": addrs if chan.type == "EMAIL" else None})
    await db.commit()
    if failures:
        raise failures[0]
    return out
