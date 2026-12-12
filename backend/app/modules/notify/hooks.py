"""run 终态钩子的 notify 侧实现（1E T3）：定时 run 落终态 → 按渠道真发 + 落账。

装配（main.create_app）：`set_run_finalized_hook(notify.hooks.on_run_finalized)`——
core 只调钩子不认识 notify（set_audit_writer 同款形状，契约 1 由 lint-imports 守着，
本模块对 schedule 也只走**表名 SQL**，R28 先例）。

两条互不相干的投递路，共用这一个入口（S-7 之前只有一条）：

- **`trigger == "schedule"` → `_handle`**（1E T3 原样，一行没改）：读 run 出生快照里的
  `schedule_task_id` 回 `schedule_task` 表，按任务绑的渠道真发 + 维护 `consecutive_failures`
  + 落 `last_run`。账在**任务**上。
- **其余 trigger → `_notify_plan_watchers`**（S-7）：这条 run 若属于某个计划
  （`run_record.plan_id`，D374 出生时盖的权威列），按计划自己的 `notify_event` 三值档
  给「计划关注人 + 这次执行人」各落一行站内信。账只在**盒子行**上，一条渠道都不碰。

两条不许合并成一个函数：定时的账落在 `schedule_task.last_run`、外呼走渠道，非定时的账只有
盒子行、读的是计划列——两套形状混写必然互相污染（下面 `_handle` 那段五条口径注释就是为此而写）。

定时那一条的五条口径：
- **只认 trigger="schedule" 的终态 run**（计划 T3 原文「手动 run 终态不通知」）；
  一期只有定时挂渠道，没有「所有执行都通知」的全局开关——不造。
  ⚠ S-7 把这句的适用范围限定在**渠道外呼**：非定时 run 现在会进盒子，但**仍然一条渠道都不发**。
  「手工 run 零通知」这句旧话从此只对外呼成立（`test_schedule_notify_hook` 的 ② 钉的是
  `rx.received == []`，量的就是外呼，所以它仍然绿——不是它没看见这条腿）。
- **一条都不假发**：没绑渠道 / 渠道行已删 → 如实不发，`last_run` 里「没发」
  （reason=未绑定通知渠道 / 渠道不存在）与「发了失败」（channels[].ok=False + error）
  是两种不同形状；发送结果逐渠道落 notify_channel.last_send（D28，测试发送同形）。
- **consecutive_failures 由本钩子统一维护**（全仓唯一写入方）：run 通过归零、
  未通过 +1；**发送失败不碰计数**——通知坏了 ≠ 执行坏了（计划 T3 测试口径）。
- **告警阈值 = 常量 3**（§11.4.17「连续失败[3]次后通知」）：T1 落地时表上没落
  阈值列（T0「一列不多」纪律），每任务可配阈值待业主裁——按计划补记裁定按常量 3
  实现并如实记账；计数**恰好到达** 3 时向同渠道追加一条告警摘要，之后逐次只发摘要
  不重复告警。
- 异常语义：本模块**不吞**异常（吞在 core.run_finalized 那唯一一处，保证「摘掉
  try/except 变异必红」）；只在自己的 commit 失败时 rollback 洗清会话再上抛，
  不把脏事务留给 run 收尾的后续 publish。**两条腿共用这一条纪律**（同一个 try 包住
  分发 = 同一份语义，非定时那条不因是新写的就私自吞）。
"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import bindparam, select, text

from app.modules.notify import inbox_services, senders, template
from app.modules.notify.models import (
    INBOX_ONLY_EVENTS,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifyChannel,
    NotifyInbox,
)
from app.shared.utcnow import utc_now_iso

# §11.4.17「连续失败[3]次后通知」：阈值列未落库（待业主裁），按计划补记按常量实现。
ALERT_THRESHOLD = 3

# S-7：非定时那条腿上的两个词，就地写死而**不 import 别的模块的常量**（契约 1：
# notify 不许认识 testplan）。
# - 事件名必须是 notify/models.INBOX_ONLY_EVENTS 里的值（:156 那份元组）：盒子侧的展示词、
#   筛选词表与前端的类型别名都按它对齐。这里重复一份字面量换来的是「notify 不认识 testplan」，
#   而「重复一份」的代价由下面那道导入期断言兜住（assert 是本仓既有的跨常量对齐手法，
#   先例 defect/services.py:74、schedule/service.py:91、testplan/services.py:325）。
_PLAN_RUN_EVENT = "RUN_FINISHED"
# - 对象类型 = notify/models.py:78 SUBSCRIPTION_OBJECT_TYPES 的第三类；template.OBJECT_LABEL
#   里有「测试计划」、template.DETAIL_PATH 里有 /plans/，所以盒子能渲染也能深链。
_PLAN_OBJECT_TYPE = "TEST_PLAN"

# 导入期对齐（拼错一个字母的代价必须可见）：
# - 事件名不在 INBOX_ONLY_EVENTS ⇒ 它既不在盒子的筛选词表（inbox_services.INBOX_EVENTS）
#   也没有展示词 ⇒ 消息中心念出「张三 · RUN_FINISHED · 结算回归」，而**这不算报错**。
# - 对象类型不在订阅对象轴 / template 的两张表里 ⇒ 盒子标题缺一段、深链拼不出来
#   （template.render_object_event 的「表里没有的对象不拼链接」那条口径就是为它写的）。
assert _PLAN_RUN_EVENT in INBOX_ONLY_EVENTS, \
    "RUN_FINISHED 不在 INBOX_ONLY_EVENTS：盒子侧没有它的筛选词与展示词，用户会看到枚举生码"
assert _PLAN_OBJECT_TYPE in SUBSCRIPTION_OBJECT_TYPES, \
    "对象类型不在 SUBSCRIPTION_OBJECT_TYPES：" + _PLAN_OBJECT_TYPE
assert template.OBJECT_LABEL.get(_PLAN_OBJECT_TYPE) and template.DETAIL_PATH.get(_PLAN_OBJECT_TYPE), \
    "对象类型缺展示词或深链前缀：" + _PLAN_OBJECT_TYPE
assert template.INBOX_ONLY_EVENT_LABEL.get(_PLAN_RUN_EVENT), \
    "事件缺展示词：" + _PLAN_RUN_EVENT

# 成员位判据：与 inbox_hooks._SQL_MEMBERS（notify/inbox_hooks.py:43-46）**同一条查询形状**。
# 两份 SQL 各写一遍是这仓的既有做法（那旁边的注释解释过为什么不复用）：把「谁能收到」
# 寄在另一个钩子的私有常量上，等于让改那条路的人顺手改了这条。
_SQL_MEMBERS = text(
    "SELECT user_id FROM project_member "
    "WHERE project_id = :pid AND user_id IN :uids").bindparams(
    bindparam("uids", expanding=True))
# run → 计划：认 run_record.plan_id（execution/models.py:33），**不读 request_snapshot**——
# 那个键只承载定时任务身份（schedule/service.py:854 是唯一写入方），非定时 run 里它本来就没值。
_SQL_RUN_PLAN = text("SELECT plan_id FROM run_record WHERE id=:r")
# 带 project_id 是防线而不是冗余：run 行与计划行同项目是写入方的不变式（plan_execute 按
# ctx.plan_id 出生盖章），但一条能跨项目发通知的漏网写入不该被这条钩子放行。
_SQL_PLAN_NOTIFY = text(
    "SELECT name, notify_event FROM plan_record WHERE id=:p AND project_id=:pid LIMIT 1")
# 关注人：只按 plan_id 取（plan_follower 的复合主键就是这两列，testplan/models.py:116-117）。
# 不 join 项目：成员位由下面的 _SQL_MEMBERS 统一判，两处各判一遍会给出两种「不是本项目人」。
_SQL_PLAN_FOLLOWERS = text("SELECT user_id FROM plan_follower WHERE plan_id=:p")


def _merged_receipt(prior: Any, final: dict[str, Any]) -> str:
    """last_run 合并：保留 fire 回执（ok/run_id/fired_at），追加 run_final 段——
    形状沿用 schedule.service.update_last_run 的字段，不另发明一套顶层键。"""
    base = prior if isinstance(prior, dict) else {}
    return json.dumps({**base, "run_final": final}, ensure_ascii=False)


async def _send_one(db, chan: NotifyChannel, markdown: str,
                    failures: list[Exception]) -> senders.SendResult:
    """单渠道发送 + D28 落账。**发送器抛异常**（senders.send 的契约是永不抛，真抛
    = 实现坏了）：先如实落 last_send/回执，再收集起来在钩子末尾上抛——唯一吞异常点
    在 core.run_finalized，保留「旁路炸了」的日志与变异自证的靶。"""
    try:
        res = await senders.send({"type": chan.type, "config": dict(chan.config or {})}, markdown)
    except Exception as e:  # noqa: BLE001  记账后交唯一吞点，不在这里私自吞
        failures.append(e)
        res = senders.SendResult(ok=False, error=type(e).__name__ + ": " + str(e)[:180])
    chan.last_send = {"ok": res.ok, "latency_ms": res.latency_ms, "error": res.error,
                      "raw": res.raw, "checked_at": utc_now_iso()}
    return res


async def on_run_finalized(db, *, run_id: str, project_id: str, trigger: str,
                           ok: bool, summary: dict[str, Any]) -> None:
    """core 钩子实现：定时走 `_handle`（原样），其余走 `_notify_plan_watchers`（S-7）。

    定位「这个 run 属于哪个定时任务」：读 run 出生快照 request_snapshot.schedule_task_id
    （fire 建 run 时随写）——last_run.$.run_id 会被下一次 fire 覆盖，重叠时拿它回表丢通知（D162）。
    非定时那条**不问定时任务**，问的是 run 行的 plan_id（见 `_notify_plan_watchers`）。

    分发写成 `if/else` 而不是「先判非定时再 return」：定时那条必须在**第一行**就被认出来，
    将来有人加第三种 trigger（webhook/debug/agent…）时，它会自动落到非定时那条去按计划列
    判定——那条的每个出口都是「不满足就不发」，多一个入口不会多发一条通知。反过来写
    （非定时在前）就会让新 trigger 静默绕过渠道那条腿。
    """
    try:
        if trigger == "schedule":
            await _handle(db, run_id, project_id, ok, summary)
        else:
            await _notify_plan_watchers(db, run_id=run_id, project_id=project_id,
                                        ok=ok, summary=summary)
    except Exception:
        # 只洗会话，不吞语义——上抛给 core.run_finalized（唯一吞异常点），
        # 换 run 收尾的后续 publish 还能用这个 session。
        try:
            await db.rollback()
        except Exception:  # pragma: no cover  会话彻底坏了也没别的办法，异常照上抛
            pass
        raise


async def _notify_plan_watchers(db, *, run_id: str, project_id: str,
                                ok: bool, summary: dict[str, Any]) -> None:
    """非定时 run 落终态 → 按 `plan_record.notify_event` 给关注人与执行人各一条站内信。

    四条口径（逐条都是「不满足就零行」，所以这条路对非计划 run、没开开关的计划是**零影响**）：

    ① **属于计划才发**：`run_record.plan_id` 为空 = 这条 run 不来自任何计划 ⇒ 不发不记账
       不造假（`_handle` 对没有 schedule_task_id 的 run 就是这么处置的，同一取向）。
    ② **计划自己决定发不发**：`notify_event` 三值（testplan/models.PLAN_NOTIFY_EVENTS）——
       `none` 零行、`on_failure` 只在未通过时发、`always` 每次发。列默认 `none`，
       所以**存量计划逐字保持旧行为**（这是验收「关闭时零通知」与「定时行为不变」的落点）。
    ③ **收件人 = 关注人 ∪ 这次执行人，且必须仍是本项目成员**。
       为什么并执行人、而**不并** `plan_record.owner_id`：owner 是 D279 的「排期责任人」，
       不是订阅人——把没订过的人静默拉进通知面是产品事故（他会以为是自己手滑订的）。
       而执行人**正是最需要事后知道的人**：他点「执行计划」投了 30 条场景就走开了，
       第 17 条五分钟后失败，那是后台长任务的事后结果，不是即时自我提醒。
       成员判据与 inbox_hooks 口径 ① / subscription_hooks 口径 ② 同一把尺：移出项目后
       继续收该项目的消息是漏，不是「历史消息」。
    ④ **只写盒子，一条渠道都不碰**：不 import senders、不读 notify_channel。
       验收原文要的就是「站内消息」；非定时 run 也没有 `schedule_task.notify_channel_ids`
       可依据（那条 run 根本不来自定时任务），要发外呼得先发明「计划绑渠道」——计划正文没要，不造。
    """
    plan_id = (await db.execute(_SQL_RUN_PLAN, {"r": run_id})).scalar()
    if not plan_id:
        return  # ① 不属于任何计划：没有「该告诉谁」这个问题可答
    plan_id = str(plan_id)
    row = (await db.execute(_SQL_PLAN_NOTIFY,
                            {"p": plan_id, "pid": project_id})).first()
    if row is None:
        return  # 计划已删/跨项目：不发不记账不造假（与 _handle 的 `row is None` 同处置）
    plan_name, mode = str(row[0]), str(row[1] or "none")
    if mode == "none" or (mode == "on_failure" and ok):
        return  # ② 这一档没说要发。词表外的值也落在这里（等同 none）：读侧不猜、不报错，
                # 因为写侧已 422 拦过，能进库的只可能是直接写库的历史值（同 models.py:46 的纪律）
    # ③ 收件人：关注人 + 执行人。执行人直接取 summary["created_by"]——钩子签名里没带它，
    # 但 _handle 早就在用同一个键（`_executor_name(db, summary.get("created_by"))`），
    # 所以不必为它回表。dict.fromkeys 保序去重：执行人往往也是关注人，一人一行。
    follower_ids = [str(r[0]) for r in
                    (await db.execute(_SQL_PLAN_FOLLOWERS, {"p": plan_id})).all()]
    actor_id = str(summary.get("created_by") or "") or None
    candidates = [u for u in dict.fromkeys(follower_ids + ([actor_id] if actor_id else [])) if u]
    if not candidates:
        return
    kept = [u for u in candidates if u in {
        str(r[0]) for r in (await db.execute(
            _SQL_MEMBERS, {"pid": project_id, "uids": candidates})).all()}]
    if not kept:
        return  # 关注人全被移出项目、执行人也不是成员：一条都不写（inbox_hooks 口径 ① 同尺）

    # 操作人 = 这次执行人。查不到名字给 None：盒子行不显名字，不拿裸 id 塞进去
    # （与 `_executor_name` / inbox_hooks 的 `operator_name` 同口径）。
    operator_name = await _executor_name(db, actor_id)
    # 正文复用 snapshot_of（`[{id, name}]` 薄快照的唯一拼装口），不另写一份：
    # 盒子的文案在读的时候由 object_type + event + name 现拼（inbox_services.snapshot_of 的
    # docstring 整段在讲「为什么不存整段 Markdown」），这里只负责给出那两列。
    snapshot = inbox_services.snapshot_of(
        [{"id": plan_id, "name": plan_name or ""}])
    if not snapshot:
        return  # 计划行没 id 就深链都给不了，念个空名字不如不念（snapshot_of 同判据）
    # **刻意不继承 emit_inbox 的口径 ⑥（剔掉操作人）** —— 这是一处有意的口径分歧，不是漏。
    # 那一条的理由是「我回复了我自己的评论 = 噪音」：动作与反馈几乎同时发生，自己刚做的事
    # 不必在铃铛上再点自己一下。本处恰好相反：触发人点的是一次**异步的批量投递**，反馈在
    # 几分钟之后、且他多半已经离开那个页面（口径 ③ 的那 30 条场景）。把口径 ⑥ 搬过来，
    # 结果就是「唯一确实跑了这批人里最该知道结果的那位」收不到——所以这里直接 add 行。
    # 也正因为不能复用 emit_inbox（它会 `rows = [... if r != op]`），本函数不 import 那个
    # 函数的写库半段，只复用它的纯函数 snapshot_of。
    for rid in kept:
        db.add(NotifyInbox(
            project_id=project_id, object_type=_PLAN_OBJECT_TYPE, event=_PLAN_RUN_EVENT,
            receiver_id=rid, operator_id=actor_id, operator_name=operator_name,
            objects=snapshot))
    await db.commit()  # 独立落账：与非定时那条无关的后续旁路失败不该把这批行一起回滚



async def _handle(db, run_id: str, project_id: str, ok: bool, summary: dict[str, Any]) -> None:
    snap = (await db.execute(
        text("SELECT request_snapshot FROM run_record WHERE id=:r"), {"r": run_id})).scalar()
    snap = json.loads(snap) if isinstance(snap, str) else snap  # 驱动对 JSON 回读形状不保证
    tid = str(snap.get("schedule_task_id") or "") if isinstance(snap, dict) else ""
    row = (await db.execute(
        text("SELECT id, name, notify_channel_ids, consecutive_failures, last_run "
             "FROM schedule_task WHERE id=:t AND project_id=:p LIMIT 1"),
        {"t": tid, "p": project_id})).first() if tid else None
    if row is None:
        return  # 旧 run/非定时 run 无快照键、或任务已删：不发不记账，不造假
    task_id, task_name = str(row[0]), str(row[1])
    channel_ids = row[2]
    if isinstance(channel_ids, str):  # 驱动对 JSON 列的回读形状不保证（str/dict/list）
        channel_ids = json.loads(channel_ids)
    channel_ids = [str(c) for c in (channel_ids or [])]
    prev_fail = int(row[3] or 0)
    prior = row[4]
    if isinstance(prior, str):
        prior = json.loads(prior)

    # 计数唯一写入点：run 结果定生死，发送成败绝不碰它（通知坏了 ≠ 执行坏了）
    new_fail = 0 if ok else prev_fail + 1

    channels_out: list[dict[str, Any]] = []
    send_failures: list[Exception] = []
    reason: str | None = None
    if not channel_ids:
        reason = "未绑定通知渠道"
    else:
        render_summary = {**summary, "task_name": task_name,
                          "executor_name": await _executor_name(db, summary.get("created_by"))}
        markdown = template.render(render_summary)
        for cid in channel_ids:
            chan = (await db.execute(
                select(NotifyChannel).where(NotifyChannel.id == cid))).scalar_one_or_none()
            if chan is None:
                channels_out.append({"channel_id": cid, "ok": False, "error": "渠道不存在"})
                continue
            res = await _send_one(db, chan, markdown, send_failures)
            channels_out.append({"channel_id": cid, "name": chan.name,
                                 "ok": res.ok, "error": res.error})

    alarmed = False
    if new_fail == ALERT_THRESHOLD:  # 恰好越限那一次追加告警（4/5 次不重复轰炸）
        alarmed = await _send_alert(db, channel_ids, task_name, new_fail, channels_out,
                                    send_failures)

    final = {"run_id": run_id, "status": summary.get("status"), "ok": ok,
             "finished_at": summary.get("finished_at"),
             "notified": bool(channels_out) and any(c["ok"] for c in channels_out),
             "channels": channels_out, "reason": reason,
             "alert_fired": alarmed, "consecutive_failures": new_fail}
    await db.execute(
        text("UPDATE schedule_task SET last_run=:v, consecutive_failures=:n WHERE id=:i"),
        {"v": _merged_receipt(prior, final), "n": new_fail, "i": task_id})
    await db.commit()
    if send_failures:
        # 账已落库，这里把「发送器抛穿」的异常交给唯一吞点（core.run_finalized）：
        # 日志留痕 + 摘掉那层 try/except 的变异自证有靶可打。
        raise send_failures[0]


async def _executor_name(db, created_by: Any) -> str | None:
    """执行人显示名（表名 SQL 读 app_user，R28）；查不到就 None——模板缺行不显，不造。"""
    if not created_by:
        return None
    row = (await db.execute(
        text("SELECT name FROM app_user WHERE id=:u"), {"u": str(created_by)})).first()
    return str(row[0]) if row is not None else None


async def _send_alert(db, channel_ids: list[str], task_name: str, failures: int,
                      channels_out: list[dict[str, Any]],
                      send_failures: list[Exception]) -> bool:
    """达阈告警摘要发同渠道（§11.4.17）：告警对象=渠道（D28 裁定，不发「管理员」私信）。"""
    md = ("### TestPilot 告警 · 定时任务连续失败 " + str(failures) + " 次\n"
          "- 任务：" + task_name + "\n"
          "- 请检查场景执行与通知渠道（最近一次结果已随各次摘要发出）")
    any_ok = False
    for cid in channel_ids:
        chan = (await db.execute(
            select(NotifyChannel).where(NotifyChannel.id == cid))).scalar_one_or_none()
        if chan is None:
            continue
        res = await _send_one(db, chan, md, send_failures)
        any_ok = any_ok or res.ok
        channels_out.append({"channel_id": cid, "name": chan.name, "alert": True,
                             "ok": res.ok, "error": res.error})
    return any_ok


# ── D229：定时计划报告 → 通知渠道（core.set_report_notify_hook 的唯一实现） ─────────


async def on_report_notified(db, *, project_id: str, report: dict[str, Any],
                             channel_ids: list[str]) -> list[dict[str, Any]]:
    """把一份计划报告摘要发往任务绑定的渠道，逐渠道落 last_send 并返回回执。

    四条口径：
    - **空 channel_ids → []**：任务没绑渠道就是没发——回执 channels=[] 与「绑了但全失败」
      （逐条 ok=False）是两种形状，前端分得清。
    - **渠道行已删 → ok=False「渠道不存在」**：不编名字、不静默跳过（与 _handle 同款）。
    - **发送失败照实回**：senders.send 的契约是永不抛；真抛按 _send_one 的纪律先落账、
      收集后在末尾上抛——唯一吞点在 core.notify_report，本模块不私自吞。
    - project_id 目前只进日志（渠道表是平台级的，没有 project_id 列）：留着是为了让
      钩子签名与 run 终态钩子同形，将来按项目限渠道时不用改调用方。
    """
    del project_id  # 见 docstring 第 4 条
    md = template.render_report(report or {})
    out: list[dict[str, Any]] = []
    failures: list[Exception] = []
    for raw in channel_ids or []:
        cid = str(raw)
        chan = (await db.execute(
            select(NotifyChannel).where(NotifyChannel.id == cid))).scalar_one_or_none()
        if chan is None:
            out.append({"channel_id": cid, "ok": False, "error": "渠道不存在"})
            continue
        res = await _send_one(db, chan, md, failures)
        out.append({"channel_id": cid, "name": chan.name, "ok": res.ok, "error": res.error})
    if failures:
        # 账（last_send）已落会话，交唯一吞点：那里返回 [] 之前调用方已按顺序拿不到回执，
        # 但 last_send 仍在 fire 的同一个事务里提交——「发了但回执丢了」比「假装成功」诚实。
        raise failures[0]
    return out
