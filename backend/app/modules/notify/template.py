"""执行结果摘要 Markdown 模板（1E T3 / §6.7「执行结果摘要」）：纯函数、可单测。

三条口径（计划 T3 原文）：
- **不拼绝对 URL**：平台没有外部 base_url 配置，「打开报告」只给前端相对路径
  （/reports/<run_id>）——拼了就是假链接。
- **run_record 里没有的字段不显示**（workbench docstring 的诚实口径同尺）：
  键缺失或 None 的行整行省略，不画「未知」也不造假。
- **正文零密钥**：入参只有渲染要用的白名单字段（本模块连 config 的形状都不认识），
  模板测试钉「关键字段齐全 + 无 token/密钥字样」两条。

通过率口径与 report_services._pass_rate / workbench._rate 同一把尺：
pass / (total − skip)，分母 ≤ 0 → None（渲染成「算不出」，不画 0%）。
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

# D325：fake_error = 「命中误报规则的已知问题」。下面那条「失败原因」谓词刻意不含它——
# 已知问题不该在通知里长得像新故障，但结果行必须有文案，否则用户看到原码 fake_error。
STATUS_LABEL = {"passed": "通过", "failed": "未通过", "error": "异常", "cancelled": "已取消",
                "fake_error": "误报"}
TRIGGER_LABEL = {"schedule": "定时", "manual": "手动", "debug": "调试",
                 "agent": "Pilot", "webhook": "Webhook"}


def pass_rate(stats: Mapping[str, Any] | None) -> float | None:
    """pass / (total − skip)；分母 ≤ 0 或 stats 缺 → None（同 report/workbench 的尺）。"""
    if not stats:
        return None
    denom = int(stats.get("total") or 0) - int(stats.get("skip") or 0)
    if denom <= 0:
        return None
    return float(int(stats.get("pass") or 0)) / denom


def _fmt_rate(rate: float | None) -> str:
    return "算不出（无有效步骤）" if rate is None else f"{rate * 100:.1f}%"


def _fmt_elapsed(ms: Any) -> str:
    if ms is None:
        return ""
    v = int(ms)
    return f"{v}ms" if v < 1000 else f"{v / 1000:.1f}s"


def render(summary: Mapping[str, Any]) -> str:
    """summary（终态钩子的入参形状，见 core.service.run_finalized）→ Markdown 正文。

    键控渲染：缺什么不显什么，永不抛——模板炸了就该是钩子的事，不是它的事。
    """
    status = str(summary.get("status") or "")
    label = STATUS_LABEL.get(status, status or "未知")
    trigger = TRIGGER_LABEL.get(str(summary.get("trigger") or ""), str(summary.get("trigger") or ""))
    lines = ["### TestPilot 执行结果摘要 · " + label]
    task_name = summary.get("task_name")
    if task_name:
        lines.append("- 定时任务：" + str(task_name))
    if summary.get("subject_name"):
        lines.append("- 场景：" + str(summary["subject_name"]))
    if trigger:
        lines.append("- 触发方式：" + trigger)
    lines.append("- 结果：" + label)
    lines.append("- 通过率：" + _fmt_rate(pass_rate(summary.get("stats") if isinstance(
        summary.get("stats"), Mapping) else None)))
    elapsed = _fmt_elapsed(summary.get("elapsed_ms"))
    if elapsed:
        lines.append("- 耗时：" + elapsed)
    if summary.get("env_name"):
        lines.append("- 环境：" + str(summary["env_name"]))
    if summary.get("executor_name"):
        lines.append("- 执行人：" + str(summary["executor_name"]))
    if status in ("failed", "error", "cancelled"):
        reason = str(summary.get("error") or summary.get("message") or label)
        lines.append("- 失败原因：" + reason[:200])
    run_id = summary.get("run_id")
    if run_id:
        lines.append("[打开报告](/reports/" + str(run_id) + ")")
    return "\n".join(lines)


# 计划报告展示态（D229）：与 testplan/schemas.PLAN_DISPLAY_STATUSES 同源，词表外渲染原文
# （同 runVocab 的纪律：陌生值宁可生码，不编友好话）。
REPORT_STATUS_LABEL = {"archived": "已归档", "not_started": "未开始",
                       "completed": "已完成", "in_progress": "进行中"}


def _fmt_ratio(rate: Any) -> str:
    """0..1 的比率 → 百分数；None → 「算不出」（同 _fmt_rate 的尺，用于计划报告）。"""
    if not isinstance(rate, (int, float)):
        return "算不出"
    return f"{float(rate) * 100:.1f}%"


def render_report(report: Mapping[str, Any]) -> str:
    """计划报告摘要（D229 定时报告）：键控渲染，缺什么不显什么，永不抛。

    入参字段 = schedule._fire_report 从 PlanReportOut 抄出来的**白名单**（id/plan_name/
    name/status/total/passed/failed/executed/not_executed/pass_rate/execute_rate）。
    绝对 URL 不拼（平台没有外部 base_url，同 render 的口径）：只给前端相对路径。
    """
    name = str(report.get("name") or "计划报告")
    status = str(report.get("status") or "")
    lines = ["### TestPilot 计划报告 · " + name]
    if report.get("plan_name"):
        lines.append("- 计划：" + str(report["plan_name"]))
    if status:
        lines.append("- 状态：" + REPORT_STATUS_LABEL.get(status, status))
    counts = []
    for key, label in (("total", "总数"), ("passed", "通过"), ("failed", "未通过"),
                       ("not_executed", "未执行")):
        if isinstance(report.get(key), int):
            counts.append(f"{label} {report[key]}")
    if counts:
        lines.append("- 用例：" + " · ".join(counts))
    lines.append("- 通过率：" + _fmt_ratio(report.get("pass_rate"))
                 + " · 执行率：" + _fmt_ratio(report.get("execute_rate")))
    rid = report.get("id")
    if rid:
        lines.append("[打开报告](/plan-reports/" + str(rid) + ")")
    return "\n".join(lines)


# D320 事件展示词表，D322 起**按对象分叉**：「新建缺陷」描述不了一次用例，而拼串
# （「新建」+ 对象名）会造出「新建功能用例」这种没人写的句子，所以一个对象一套文案。
# 用户在订阅页看到的词与正文里的词必须同词（D320 立的口径），因此这份手抄有**三份对表**：
# 后端词表 / 前端每对象的 EVENTS / 本对象的事件集合是否齐全——三条都由
# tests/test_d322_object_axis.py 做相等断言钉住（漏一个对象或漏一个事件就红）。
# 词表外的 event 渲染原文（同 REPORT_STATUS_LABEL 的纪律：陌生值宁可生码，不编友好话）。
EVENT_LABEL: dict[str, dict[str, str]] = {
    "DEFECT": {"CREATE": "新建缺陷", "STATUS_CHANGED": "状态变化", "DELETED": "移入回收站",
               "COMMENT": "新增评论", "ASSIGN": "分配处理人"},
    "FUNCTIONAL_CASE": {"CREATE": "新建用例", "STATUS_CHANGED": "状态变化",
                        "DELETED": "移入回收站", "COMMENT": "新增评论", "ASSIGN": "指派责任人"},
    # D323：计划**只有三个事件**（models.SUBSCRIPTION_EVENTS_BY_OBJECT 是校验侧真值）。
    # DELETED 这里叫「已删除」而不是沿用「移入回收站」：plan_delete 是物理删（_purge_plan
    # 同事务删净关联/报告/关注行，无回收站），沿用前两类的词会把不可逆说成还能找回。
    "TEST_PLAN": {"CREATE": "新建计划", "DELETED": "已删除", "ASSIGN": "指派责任人"},
}

# D331：只进盒子的事件的展示词（models.INBOX_ONLY_EVENTS）。为什么单开一份而并进上面那张：
# test_d320_defect_events 第 8 组拿 `set(EVENT_LABEL[obj]) == set(SUBSCRIPTION_EVENTS)` 钉
# 「订阅页 / 正文 / 词表三处同一个词」，并进 EVENT_LABEL 会让 REPLY 把那道门判红——而那道门
# 是对的，REPLY 本来就不该出现在订阅页。盒子侧的词由 inbox_services.message_text() 读，
# 渠道正文永远走不到这里（inbox_hooks 不调 render_object_event）。
#
# S-7 的 RUN_FINISHED：一句「执行完成」而不是「执行结果」——这条站内信只在开关允许发时才发
# （on_failure 时压根不发通过的那次），所以看到它的人需要知道的是「这件事结束了、去报告看」，
# 而不是在这里被断言「成功了」。**动词不写失败**：同一份词要盖住 on_failure 与 always 两种配置，
# 写「执行失败」会在 always 计划的通过那次上说谎，写「执行成功」在失败时说谎，
# 「执行完成」两边都真。详情归正文与深链（/plans/<id>）。
INBOX_ONLY_EVENT_LABEL = {"REPLY": "回复了你的评论", "RUN_FINISHED": "执行完成"}

# 对象在正文标题里的名字（`TestPilot 缺陷通知 · 新建缺陷` 中间那一段）。
OBJECT_LABEL = {"DEFECT": "缺陷", "FUNCTIONAL_CASE": "功能用例", "TEST_PLAN": "测试计划"}

# 详情页的**前端相对路径前缀**（路由真值：web/src/app.tsx 的 defects/:id、
# functional/cases/:id、plans/:id）。表里没有的对象**不拼链接**——拼错路由的链接比没有链接更坏，
# 它会让人以为平台里没有这个页面。
DETAIL_PATH = {"DEFECT": "/defects/", "FUNCTIONAL_CASE": "/functional/cases/",
               "TEST_PLAN": "/plans/"}

# ASSIGN 正文里那个角色的称呼：占位符 PROCESSOR 在各对象上解的不是同一个人
# （缺陷 = handle_user_id 处理人，用例与计划 = owner_id 责任人），正文用错了称呼等于说错事实。
ASSIGNEE_ROLE = {"DEFECT": "处理人", "FUNCTIONAL_CASE": "责任人", "TEST_PLAN": "责任人"}

# 评论正文进通知时截到这里（与 render 的失败原因 200 同一把尺）：评论可能是整段日志，
# 全文进 webhook 载荷会把正文撑成没人读的东西。**截断必须留记号**，否则「通知里没有
# 后半句」会被读成「评论里没有后半句」。
COMMENT_EXCERPT_CAP = 200

# 批量事件的正文最多列这么多条（与 notify/service.py 的 REF_DETAIL_CAP 同一把尺）：
# 全列会把 webhook 载荷与邮件正文撑到没人读完，只列前若干条则**必须说清还有几条**，
# 否则「正文里没有」会被读成「没发生」——计数永远是全量。
OBJECT_LIST_CAP = 20


def _fmt_excerpt(text: str) -> str:
    """评论正文进通知：压掉换行（Markdown 列表项里的裸换行会把后几行甩出这一条）、截到上限。"""
    flat = " ".join(text.split())
    if len(flat) <= COMMENT_EXCERPT_CAP:
        return flat
    return flat[:COMMENT_EXCERPT_CAP] + "…（评论已截断）"


def render_object_event(payload: Mapping[str, Any]) -> str:
    """对象事件通知（D320 起，D322 打开对象轴）：一条事件一段正文，批量 = 一段里列出多条。

    入参形状见 notify/subscription_hooks._build_payload（白名单字段，没有 config/密钥）。
    四条口径与 render 同源：
    - **不拼绝对 URL**：只给 DETAIL_PATH 里的前端相对路径（路由真值 web/src/app.tsx）；
      **表里没有的对象不拼链接**——拼错路由比没有链接更坏，它会让人以为平台没这个页面。
    - **缺什么不显什么**：`status_name`/`operator_name` 缺失就整段省略，不画「未知」，
      也不为渲染去别处补读（回收站事件的载荷就没有状态名）。对象词表缺项时标题也不硬凑。
    - **文案按对象分叉**：事件标签与 ASSIGNEE_ROLE 都取不到「一套通吃」的写法（见
      EVENT_LABEL 上方注释），所以这里只查表、不拼句、不在分支里写死任何一类的称呼。
    - **永不抛**：模板炸了是钩子的事，不是它的事。
    """
    object_type = str(payload.get("object_type") or "")
    obj_label = OBJECT_LABEL.get(object_type) or ""
    event = str(payload.get("event") or "")
    label = (EVENT_LABEL.get(object_type) or {}).get(event) or event or (obj_label + "变更" if obj_label else "变更")
    items = [d for d in (payload.get("objects") or []) if isinstance(d, Mapping)]
    head_title = "### TestPilot " + (obj_label + "通知 · " if obj_label else "") + label
    lines = [head_title]
    if len(items) > 1:
        lines[0] += "（共 " + str(len(items)) + " 条）"
    if payload.get("operator_name"):
        lines.append("- 操作人：" + str(payload["operator_name"]))
    # 「通知给谁」必须在正文里：webhook/钉钉/企微/飞书的收件对象是**那个群**，一条订阅 ×
    # 一个渠道只发一次（不按接收人循环发，见 subscription_hooks 口径①），所以解出的人
    # 只能靠这一行说出口——否则群里一条消息谁也看不出本来是发给谁的。
    names = [str(n) for n in (payload.get("receiver_names") or []) if n]
    if names:
        lines.append("- 通知给：" + "、".join(names[:OBJECT_LIST_CAP])
                     + ("…等 " + str(len(names)) + " 人" if len(names) > OBJECT_LIST_CAP else ""))
    role = ASSIGNEE_ROLE.get(object_type) or "经办人"
    path = DETAIL_PATH.get(object_type)
    for d in items[:OBJECT_LIST_CAP]:
        num = d.get("num")
        head = ("#" + str(num) + " " if num is not None else "") + (str(d.get("title") or "") or "（无标题）")
        status = str(d.get("status_name") or "")
        frm = str(d.get("from_status_name") or "")
        if event == "STATUS_CHANGED" and status and frm:
            body = frm + " → " + status
        else:
            body = status
        # COMMENT / ASSIGN 各带一件「这次到底是什么事」：不带的话这两类正文与「对象变更」
        # 没差别（订阅者看不出谁评了什么、活儿派给了谁）。仍守「缺什么不显什么」——
        # 载荷没带就不编，模板不为渲染去别处补读。
        if event == "COMMENT" and d.get("comment"):
            body = ("评论：" + _fmt_excerpt(str(d["comment"]))) + (" ｜" + body if body else "")
        if event == "ASSIGN":
            assignee = str(d.get("assignee_name") or "")
            if assignee:
                body = role + "：" + assignee
            elif not d.get("assignee_id"):
                # 事件能发出来就说明换了人，新值是空 → 只剩「清空」这一个真相。
                body = role + "已清空"
        text = "- " + head
        if body:
            text += " —— " + body
        if path and d.get("id"):
            text += "（[打开](" + path + str(d["id"]) + ")）"
        lines.append(text)
    if len(items) > OBJECT_LIST_CAP:
        lines.append("- …另有 " + str(len(items) - OBJECT_LIST_CAP) + " 条（正文只列前 "
                     + str(OBJECT_LIST_CAP) + " 条）")
    return "\n".join(lines)


# ══════════ 自定义消息模板（0132）══════════
# 可用占位符清单：界面「插入变量」与渲染上下文共用这一份；新增一个键必须同时改
# custom_context 与前端 notifySubscription.ts 的 CUSTOM_TEMPLATE_VARIABLES（测试对表）。
CUSTOM_VARIABLES: tuple[dict[str, str], ...] = (
    {"key": "object_label", "label": "对象名称（缺陷/功能用例/测试计划）"},
    {"key": "event_label", "label": "事件名称"},
    {"key": "operator_name", "label": "操作人"},
    {"key": "receiver_names", "label": "通知给（接收人列表）"},
    {"key": "count", "label": "对象条数"},
    {"key": "num", "label": "首个对象编号"},
    {"key": "title", "label": "首个对象标题"},
    {"key": "status", "label": "首个对象当前状态"},
    {"key": "from_status", "label": "状态变更前"},
    {"key": "comment", "label": "评论摘要"},
    {"key": "assignee", "label": "承办人"},
    {"key": "detail_path", "label": "详情相对路径"},
)


def custom_context(payload: Mapping[str, Any]) -> dict[str, str]:
    """自定义模板渲染上下文：只用 payload 白名单字段拼，不补读、不编值。"""
    object_type = str(payload.get("object_type") or "")
    event = str(payload.get("event") or "")
    items = [d for d in (payload.get("objects") or []) if isinstance(d, Mapping)]
    first = items[0] if items else {}
    names = [str(n) for n in (payload.get("receiver_names") or []) if n]
    path = DETAIL_PATH.get(object_type) or ""
    item_id = str(first.get("id") or "")
    return {
        "object_label": OBJECT_LABEL.get(object_type, object_type),
        "event_label": (EVENT_LABEL.get(object_type) or {}).get(event, event),
        "operator_name": str(payload.get("operator_name") or ""),
        "receiver_names": "、".join(names),
        "count": str(len(items)),
        "num": "" if first.get("num") is None else str(first.get("num")),
        "title": str(first.get("title") or ""),
        "status": str(first.get("status_name") or ""),
        "from_status": str(first.get("from_status_name") or ""),
        "comment": _fmt_excerpt(str(first.get("comment") or "")) if first.get("comment") else "",
        "assignee": str(first.get("assignee_name") or ""),
        "detail_path": (path + item_id) if (path and item_id) else "",
    }


def custom_template_name_ok(title: str | None, content: str) -> str | None:
    """校验自定义模板必填项；返回 None = 通过，否则返回错误文案。"""
    if not (content or "").strip():
        return "模板正文不能为空"
    if title is not None and len(title) > 200:
        return "模板标题最长 200 字符"
    if len(content) > 5000:
        return "模板正文最长 5000 字符"
    return None


def _fill_custom(text: str, ctx: Mapping[str, str]) -> str:
    out = text
    for k, v in ctx.items():
        out = out.replace("{" + k + "}", v)
    return out


def render_custom(title: str | None, content: str, payload: Mapping[str, Any]) -> str:
    """自定义模板渲染：标题 + 正文，占位符纯替换，未知占位符原样保留。"""
    ctx = custom_context(payload)
    parts: list[str] = []
    if title and title.strip():
        parts.append(_fill_custom(title, ctx))
    parts.append(_fill_custom(content, ctx))
    return "\n\n".join(p for p in parts if p)
