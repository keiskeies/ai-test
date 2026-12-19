"""企业邮件报告 @service（G30，2026-12-17 设计 §2.1：以 stub 形态落地）。

定位（设计 §2.1 逐字）：G30 恢复做，**以 stub 形态落地，真实 SMTP 发送可一键关闭**；
邮件合规由部署方 SMTP 配置承担（§2.1 第 19 行）——收件人不是 IAM 用户，而是部署方在
渠道 config 里写死的 to_addr。schedule 任务只存 channel_ids，没有「接收人」一栏，
所以发送时 to_addrs=None，让 senders._smtp_send 回落到 config["to_addr"]（部署方配置）。
这不构成开放中继：地址来自渠道配置，不是请求体递进来的。

**stub 诚实口径（本文件的红线）**：默认 stub 开启（TP_REPORT_EMAIL_STUB 缺省 = "1"）。
stub 下发送动作**不真发**，每条渠道回执 sent=False + error=「stub 模式未真实发送」；
只有显式把开关关掉（值 ≠ "1"）才走真发路径。「发送成功」四个字必须有真凭据，stub 下
不许出现——同 notify 订阅测试发送 D319 的同族判断。开关在 fire 时现读（_is_stub），
不在 import 时固化，测试才能 monkeypatch.setenv 翻它。

为什么 analysis 可以 import notify（契约合法性，别在评审里重新发现一遍）：pyproject.toml
把 app.modules.analysis 登记为 **composition** 模块（D343），不在契约 1 的 independence
清单里；契约 3 只禁任何模块 import agent，没禁 analysis→notify。notify 不反向 import
analysis（实测零命中），无环。schedule 在契约 1 清单里，**只许经 REGISTRY.get(name) 派发**，
不许 import analysis——这是本文件提供 analysis_report_email_send（http=None）的原因。

权限零新增（R158/D337 同口径）：进门 analysis:read / 写位 analysis:update，内容位按
数据集逐段 match_perm。**取数与外发是生成类动作**：缺内容位直接 403（同本目录导出/快照
的裁定，report_definition_services.py:339/427）——不发「空得像没数据」的邮件，那是拿缺权限
冒充空集，比 403 更坏。
"""
from __future__ import annotations

import os
import re as _re
from datetime import UTC, datetime

from sqlalchemy import JSON, column, insert, select, table, update

from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.analysis import report_email_schemas as re_schemas

# analysis 是 composition 模块（D343）：正向读 notify 的发送器与模型是合法的（见模块头）。
from app.modules.analysis.datasets import CALIBER_VERSION, DATASETS, CatalogError, compute_report
from app.modules.analysis.models import EnterpriseReport, ReportDefinition
from app.modules.notify import senders
from app.modules.notify.models import NotifyChannel
from app.shared.daywindow import window_start_utc, window_until_naive
from app.shared.utcnow import utc_now_iso

# 真实发送的总开关：缺省 = stub 开启（值 "1"）。只有显式设成别的值才真发 SMTP。
# 读在 fire 时（_is_stub），不在 import 时固化——测试要能 monkeypatch.setenv 翻它。
STUB_ENV = "TP_REPORT_EMAIL_STUB"
STUB_RECEIPT = "stub 模式未真实发送"

# D693（缺口 A7）：按报告收件人/抄送的存储。kv_setting 是 schedule 的表（契约 1：
# analysis 不 import schedule 的 ORM），这里用表名反射，与 defect/services.py:1708 同款。
KV_SETTING = table(
    "kv_setting", column("key"), column("value", JSON),
    column("id"), column("created_at"), column("updated_at"),
)


def _recipients_key(definition_id: str) -> str:
    return "report_email_recipients:" + definition_id


async def _load_recipients(db, definition_id: str) -> dict:
    """读某定义配置的收件人/抄送（缺行 = 没配过，返回空 dict）。"""
    return (await db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == _recipients_key(definition_id))
    )).scalar_one_or_none() or {}


async def _save_recipients(db, definition_id: str, recipients: list[str], cc: list[str]) -> None:
    """upsert 收件人配置（kv_setting 无项目列，作用域编在 key 里，D389/defect 同款）。"""
    from app.core.db import new_id  # 局部 import：与 defect 同款，避免动文件头 import 区

    now = datetime.now(UTC).replace(tzinfo=None)
    key = _recipients_key(definition_id)
    value = {"recipients": recipients, "cc": cc}
    existing = (await db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == key))).scalar()
    if existing is not None:
        await db.execute(update(KV_SETTING).where(KV_SETTING.c.key == key)
                         .values(value=value, updated_at=now))
    else:
        await db.execute(insert(KV_SETTING).values(id=new_id(), key=key, value=value,
                                                    created_at=now, updated_at=now))


def _is_stub() -> bool:
    """当前是否 stub 模式。缺省/值 "1" = stub（不真发）；显式设成 "0" 才真发。"""
    return (os.environ.get(STUB_ENV) or "1").strip().lower() != "0"


def _bad_request(msg: str) -> ApiError:
    return ApiError("invalid_param", msg, 422)


async def _get_def(db, project_id: str, definition_id: str) -> ReportDefinition:
    """按项目 + id 取报表定义；不存在 404（与 report_definition_services._get_def 同口径）。

    本目录内不复用那个私有函数：它带着同模块其它职责，单独 import 一个下划线名会显得
    像拆家。这里按同一张表、同一条 where、同一句 404 文案重写，行为逐字一致。
    """
    row = (await db.execute(
        select(ReportDefinition).where(
            ReportDefinition.id == definition_id,
            ReportDefinition.project_id == project_id,
        )
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "报表定义不存在", 404, {"definition_id": definition_id})
    return row


# D693（缺口 A7）：邮箱形状校验。设计依据：收件人是对外 SMTP 的 to/cc，格式坏的值
# 会让 send_message 在打开 SMTP 后才报错（senders.py:224 的「打开 SMTP 之前」防线），
# 所以在写入口先拦。用宽松形状（本地部分@域名.顶级域），不 RFC 全严格——够用且不拒合法值。
_EMAIL_RE = _re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _clean_emails(items: list[str], field: str) -> list[str]:
    """裁空白、去重（保序）、校验形状。坏值 422（带字段名与坏值，便于用户定位）。"""
    out: list[str] = []
    seen: set[str] = set()
    for raw in items:
        v = str(raw or "").strip()
        if not v:
            continue
        if not _EMAIL_RE.match(v):
            raise _bad_request(field + " 含非法邮箱：" + v)
        if v not in seen:
            seen.add(v)
            out.append(v)
    return out


def _split_days(filters: list) -> tuple[int, list]:
    """把时间窗条目 {"field":"time","op":"days","value":N} 从 filters 里摘出来。

    与 report_definition_services._split_days 同口径：时间窗是一条筛选，不是定义的新列；
    缺省 30 天（与那里 DEFAULT_DAYS 同值，不另发明数字）。
    """
    days = 30
    rest: list = []
    for f in filters or []:
        if isinstance(f, dict) and f.get("field") == "time" and f.get("op") == "days":
            try:
                v = int(f.get("value"))
            except (TypeError, ValueError):
                raise _bad_request("时间窗天数不是整数") from None
            if not 1 <= v <= 366:
                raise _bad_request("时间窗天数须在 1..366")
            days = v
        else:
            rest.append(f)
    return days, rest


async def _compute_for(ctx, *, dataset: str, dimensions: list,
                       measures: list, filters: list, days: int, project_id: str) -> dict:
    """按定义取数（与 report_definition_services._compute_for 同口径）：目录演化后的旧定义
    422 说清是哪条轴，不是 500——配置错，不是服务坏。
    """
    now = datetime.now(UTC)
    try:
        return await compute_report(
            ctx.db, dataset_key=dataset, project_id=project_id,
            dimensions=dimensions, measures=measures, filters=filters,
            since_utc=window_start_utc(now, days), until_utc=window_until_naive(now),
        )
    except CatalogError as e:
        raise _bad_request(str(e)) from None


def _fmt_rate(rate: object) -> str:
    """0..1 的比率 → 百分数；非数值（含 None=分母 0）→「算不出」。

    与 notify/template._fmt_ratio 逐字同尺：分母 0 是 None（compute_report 的空值语义），
    画「算不出」而不是 0%——0 冒充实测值是 D343 诚实条款的红线。
    """
    if not isinstance(rate, (int, float)):
        return "算不出"
    return f"{float(rate) * 100:.1f}%"


def _fmt_count(v: object) -> str:
    """计数值：整数原样，浮点去尾；拿不到就不显（键控纪律：缺什么不显什么）。"""
    if isinstance(v, bool):
        return str(int(v))
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return str(int(v)) if v == int(v) else f"{v:.1f}"
    return ""


# 邮件正文的行数护栏：一桶一行，报表桶多时正文会撑爆邮箱。超出截断并如实报数
# （不静默丢行），与 ReportExportOut.max_rows 的「响应体护栏」同族判断。
MAX_DIGEST_ROWS = 50


def render_email_digest(data: dict, *, definition_name: str, days: int,
                        caliber_version: str = CALIBER_VERSION) -> str:
    """把 compute_report 的出参渲染成邮件 Markdown 正文。键控、永不抛、相对路径。

    与 notify/template.render_report 同纪律：绝对 URL 不拼（平台没有外部 base_url），
    只给前端相对路径 /analysis（路由真值 web/src/app.tsx:225）；缺什么不显什么；
    率的分母 0 → 「算不出」，不画 0%；「共 N 行」只在 N 来自服务端 scanned 时出现。
    """
    name = str(definition_name or "报表")
    lines = ["### TestPilot 报表 · " + name]
    lines.append("- 统计窗口：近 " + str(days) + " 天")
    scanned = data.get("scanned")
    if isinstance(scanned, int):
        lines.append("- 共 " + str(scanned) + " 行")
    # 指标口径条：率指标的分母人话口径跟着值走（datasets 纪律：不藏 tooltip）。
    for m in data.get("measures") or []:
        if not isinstance(m, dict):
            continue
        label = str(m.get("label") or m.get("key") or "指标")
        den_label = str(m.get("denominator_label") or "")
        if str(m.get("kind")) == "rate" and den_label:
            lines.append("- 指标：" + label + "（分母口径：" + den_label + "）")
    # 逐桶值：一行一个桶。率指标显百分数（分母 0 → 算不出），计数指标显整数。
    rows = data.get("rows") or []
    measures = data.get("measures") or []
    shown = rows[:MAX_DIGEST_ROWS]
    for row in shown:
        if not isinstance(row, dict):
            continue
        label = str(row.get("label") or row.get("key") or "")
        values = row.get("values") or {}
        parts: list[str] = []
        for m in measures:
            if not isinstance(m, dict):
                continue
            key = str(m.get("key") or "")
            mlabel = str(m.get("label") or key)
            v = values.get(key)
            if str(m.get("kind")) == "rate":
                parts.append(mlabel + " " + _fmt_rate(v))
            else:
                c = _fmt_count(v)
                if c:
                    parts.append(mlabel + " " + c)
        if parts:
            lines.append("- " + (label or "合计") + "：" + " · ".join(parts))
    if len(rows) > MAX_DIGEST_ROWS:
        lines.append("- （仅展示前 " + str(MAX_DIGEST_ROWS) + " 桶，共 " + str(len(rows))
                     + " 桶，完整数据见平台）")
    lines.append("[打开分析](/analysis)")
    if caliber_version:
        lines.append("- 口径版本：" + str(caliber_version))
    return chr(10).join(lines)


# 测试发送的正体横幅：真发到群里的内容必须自带「这是测试」，否则示例内容会以真实
# 报表的相貌出现在别人面前。预览（不发出）不加这条。与 notify TEST_BANNER 同族。
TEST_BANNER = "> 测试发送：以下是示例报表内容，不是真实事件。" + chr(10) * 2


async def _load_channels(ctx, channel_ids: list[str]) -> list:
    """按 id 顺序取存在的渠道行；取不到的 id 不在这份列表里（调用方给「渠道不存在」回执）。

    渠道是平台级（NotifyChannel 无 project_id），报表是项目级的——发送前先过
    ensure_project_access，渠道本身不再做项目门（它本就不属于某个项目）。
    """
    assert ctx.db is not None
    if not channel_ids:
        return []
    stmt = select(NotifyChannel).where(NotifyChannel.id.in_(channel_ids))
    rows = (await ctx.db.execute(stmt)).scalars().all()
    by_id = {r.id: r for r in rows}
    return [by_id[cid] for cid in channel_ids if cid in by_id]


async def _require_content_perm(ctx, dataset: str) -> None:
    """缺内容位直接 403：取数外发是生成类动作（同本目录导出/快照的裁定）。

    读端点缺位降级 200+note，但邮件是要发到别人面前的一份对外文件——发一份「空得
    像没数据」的报表 = 拿缺权限冒充空集，比 403 更坏。文案与导出/快照逐字同族。
    """
    ds = DATASETS.get(dataset)
    if ds is None:
        raise _bad_request("未知数据集：" + str(dataset))
    if not match_perm(ctx.perms, ds.content_perm):
        raise ApiError("forbidden", "缺 " + ds.content_perm + "，无法外发该数据集", 403)


async def _prepare_digest(ctx, definition: ReportDefinition) -> tuple[str, int, dict]:
    """取数 + 渲染邮件正文：(markdown, days, data)。轴坏 → 422；缺内容位不在此拦。

    定义自带 dataset/dimensions/measures/filters（0096 存的就是查询契约），这里只按
    定义现算现渲染，调用方递不进正文——预览/测试发送/定时发送三条路共用这一份，
    保证「预览看到的」与「真发出去的」逐字同源。

    缺内容位的 403 由调用方按动作类型决定（读类降级、外发类 403），所以这道门不在这里：
    预览要看「真发出去那份长啥样」，但它是只读的，降级口径与 /data 一致；真发/测试发才 403。
    """
    days, rest = _split_days(list(definition.filters or []))
    data = await _compute_for(
        ctx, dataset=definition.dataset, dimensions=list(definition.dimensions or []),
        measures=list(definition.measures or []), filters=rest, days=days,
        project_id=definition.project_id or "",
    )
    md = render_email_digest(
        data, definition_name=definition.name, days=days,
        caliber_version=str(data.get("caliber_version") or CALIBER_VERSION),
    )
    return md, days, data


@service(
    perm="analysis:read", effect="read", name="analysis_report_email_preview",
    description="预览某报表定义将来会发出的邮件正文（按定义现算现渲染，不发任何东西）",
    http={"method": "GET", "path": "/analysis/report-definitions/{definition_id}/email-preview",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_report_email_preview(
        payload: re_schemas.ReportEmailPreviewIn, ctx) -> re_schemas.ReportEmailPreviewOut:
    """预览 = 发送的镜像：同一份 render_email_digest，只是不发出。

    正文只能由服务端按已存定义拼（调用方递不进正文），否则这个接口就成了「往报表
    邮件里塞任意话」的口子。

    缺内容位：预览是只读动作，降级口径与 /data 逐字一致（200 + note「该报表未出数（非 0）」），
    不 403——真正外发（测试发送/定时发送）才 403。预览看得到「真发那份长啥样」，
    但它是镜子不是嘴：降级不会让正文溜出去，只有 403 的外发腿拦得住。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    definition = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    out = re_schemas.ReportEmailPreviewOut(
        project_id=payload.project_id, definition_id=payload.definition_id)
    ds = DATASETS.get(definition.dataset)
    if ds is not None and not match_perm(ctx.perms, ds.content_perm):
        # 缺内容位 → 不出数，诚实降级（同 report_definition_services /data 的 note 逐字）。
        out.note = "缺 " + ds.content_perm + "，该报表未出数（非 0）"
        return out
    md, days, data = await _prepare_digest(ctx, definition)
    out.markdown = md
    out.days = days
    out.scanned = int(data.get("scanned") or 0)
    out.caliber_version = str(data.get("caliber_version") or CALIBER_VERSION)
    return out


async def _send_one(ctx, chan, markdown: str, stub: bool,
                    to_addrs: list[str] | None = None) -> re_schemas.ChannelSendResult:
    """单渠道发送 + D28 落账（last_send）。stub 下不真发，回执 sent=False 如实说。

    senders.send 的契约是永不抛（一切失败回 SendResult.ok=False）；真抛 = 实现坏了，
    这里兜住成一条 ok=False 的回执，绝不把异常冒进 schedule 的 fire 路径（worker 不许炸红）。

    D693（缺口 A7）：to_addrs 非空时覆盖渠道 config 的 to_addr（D320 已支持）——
    按报告配置的收件人优先；空/没配回落渠道 config（既有行为不变）。
    """
    assert ctx.db is not None
    if stub:
        res = senders.SendResult(ok=False, error=STUB_RECEIPT)
    else:
        try:
            res = await senders.send({"type": chan.type, "config": dict(chan.config or {})}, markdown,
                                     to_addrs=to_addrs)
        except Exception as e:  # noqa: BLE001  send 契约不抛；真抛兜成回执，不上抛炸 worker
            res = senders.SendResult(ok=False, error=type(e).__name__ + ": " + str(e)[:180])
    # last_send 落账（与 notify/hooks._send_one 同形）：渠道行的健康状态是这份回执的落账处。
    # stub 也落账——checked_at 证明「这条渠道被这份报表碰过」，但 ok=False + stub 文案，不谎称发了。
    chan.last_send = {"ok": res.ok, "latency_ms": res.latency_ms, "error": res.error,
                      "raw": res.raw, "checked_at": utc_now_iso(), "stub": stub}
    return re_schemas.ChannelSendResult(
        channel_id=chan.id, name=chan.name, type=chan.type, sent=(not stub),
        ok=res.ok, latency_ms=res.latency_ms, error=res.error, raw=res.raw)


@service(
    perm="analysis:update", effect="write", name="analysis_report_email_test_send",
    description="测试发送：按点名的渠道真发一次报表邮件正文（stub 开启时不真发，如实回执）",
    http={"method": "POST", "path": "/analysis/report-definitions/{definition_id}/email-test-send",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_report_email_test_send(
        payload: re_schemas.ReportEmailTestSendIn, ctx) -> re_schemas.ReportEmailTestSendOut:
    """真发一次，回执逐渠道如实返回——「发送成功」四个字必须有真凭据（D319 同族判断）。

    - 权限取 :update 而不是新增动词：外发是副作用，能改报表的人本来就能让它真发出去。
    - **不 emit_inbox**：站内信是真事件的留痕，测试内容进盒子就是污染别人的未读数。
    - 只发显式点名的渠道；为空给一条如实回执（未点名渠道），不发「通知给谁」的空消息。
    - stub 开启（缺省）时不真发，每条回执 sent=False + STUB_RECEIPT，stub=True。
    - 发送后逐渠道写 last_send 并 commit；failures 不回抛——回执已逐渠道如实。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    definition = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    stub = _is_stub()
    out = re_schemas.ReportEmailTestSendOut(
        project_id=payload.project_id, definition_id=payload.definition_id, stub=stub)
    if not payload.channel_ids:
        out.results = [re_schemas.ChannelSendResult(
            channel_id="", sent=False, error="未点名任何渠道，未发送")]
        return out
    # 外发是生成类动作：缺内容位直接 403（同本目录导出/快照），不发「空得像没数据」的报表。
    await _require_content_perm(ctx, definition.dataset)
    md = TEST_BANNER + (await _prepare_digest(ctx, definition))[0]
    # D693（缺口 A7）：按报告配置的收件人优先（收件人+抄送），没配回落渠道 config 的 to_addr。
    rcpt = await _load_recipients(ctx.db, payload.definition_id)
    to_addrs = list(rcpt.get("recipients") or []) + list(rcpt.get("cc") or [])
    found = await _load_channels(ctx, payload.channel_ids)
    found_ids = {c.id for c in found}
    for cid in payload.channel_ids:
        if cid not in found_ids:
            out.results.append(re_schemas.ChannelSendResult(
                channel_id=cid, sent=False, error="渠道不存在"))
            continue
        chan = next(c for c in found if c.id == cid)
        out.results.append(await _send_one(ctx, chan, md, stub, to_addrs=to_addrs or None))
    # last_send 落账要 commit（与 notify 订阅测试发送同法）；失败不回抛——回执已逐渠道如实。
    await ctx.db.commit()
    return out


@service(
    perm="analysis:update", effect="write", name="analysis_report_email_send",
    description="定时到点把某报表定义按渠道发成邮件（schedule 经 REGISTRY 派发；stub 默认不真发）",
    http=None, tool=True, resident=False,
)
async def analysis_report_email_send(
        payload: re_schemas.ReportEmailSendIn, ctx) -> re_schemas.ReportEmailSendOut:
    """定时发送的正体。http=None：只给 schedule 经 REGISTRY.get(name) 派发，不开 HTTP 路由。

    回执口径（与 schedule._fire_report 同族）：
    - 定义算出来了就说算出来了（definition_name/days/scanned 进回执）；
    - 渠道发没发如实逐条报（results），未绑定渠道用 reason 说明「未绑定通知渠道」；
    - **stub 下 sent 恒 False**，回执带 stub=True + error=STUB_RECEIPT，绝不谎称发了；
    - 缺内容位/轴坏会抛 ApiError，由 schedule 的 try/except 收成 reason——本函数不吞，
      让它「大声失败」，与 plan_report_create 的事务边界同口径；
    - 不写 consecutive_failures（那是 notify/hooks 的账，stub 不能拿它惩罚任务）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    try:
        definition = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    except ApiError as e:
        # 0129/0131：schedule 的 report_email 调度主体既可能是报表定义，也可能是企业报表
        # （`enterprise_report`）。这里先按报表定义找；找不到（404）再看是不是企业报表 id，
        # 两者都没有则原样抛 404（保住既有「定义不存在」语义）。
        if e.code != "not_found":
            raise
        enterprise = (await ctx.db.execute(
            select(EnterpriseReport).where(
                EnterpriseReport.id == payload.definition_id,
                EnterpriseReport.project_id == payload.project_id,
            )
        )).scalar_one_or_none()
        if enterprise is None:
            raise
        from app.modules.analysis.enterprise_report_services import (
            send_scheduled_enterprise_report,
        )
        return await send_scheduled_enterprise_report(
            ctx, enterprise, list(payload.channel_ids or []))
    stub = _is_stub()
    fired_at = utc_now_iso()
    # 外发是生成类动作：缺内容位直接抛 ApiError，由 schedule 的 try/except 收成 reason
    # （与 plan_report_create 的「大声失败」事务边界同口径），不吞、不降级。
    await _require_content_perm(ctx, definition.dataset)
    md, days, data = await _prepare_digest(ctx, definition)
    out = re_schemas.ReportEmailSendOut(
        project_id=payload.project_id, definition_id=payload.definition_id,
        definition_name=definition.name, days=days,
        scanned=int(data.get("scanned") or 0),
        caliber_version=str(data.get("caliber_version") or CALIBER_VERSION),
        stub=stub, fired_at=fired_at)
    if not payload.channel_ids:
        out.reason = "未绑定通知渠道"
        return out
    # D693（缺口 A7）：按报告配置的收件人优先（收件人+抄送），没配回落渠道 config 的 to_addr。
    rcpt = await _load_recipients(ctx.db, payload.definition_id)
    to_addrs = list(rcpt.get("recipients") or []) + list(rcpt.get("cc") or [])
    found = await _load_channels(ctx, payload.channel_ids)
    found_ids = {c.id for c in found}
    for cid in payload.channel_ids:
        if cid not in found_ids:
            out.results.append(re_schemas.ChannelSendResult(
                channel_id=cid, sent=False, error="渠道不存在"))
            continue
        chan = next(c for c in found if c.id == cid)
        out.results.append(await _send_one(ctx, chan, md, stub, to_addrs=to_addrs or None))
    # 渠道健康状态落账（last_send）要 commit；发送失败不回抛——回执已逐渠道如实。
    await ctx.db.commit()
    if stub:
        # stub 是干跑：正文算好、渠道碰过、回执如实（sent 恒 False）。top-line ok=True 只表示
        # 「这次到点发送动作跑完了」，发没发全在 stub 标志与逐渠道 sent 里，此处不谎称发了。
        out.ok = True
    else:
        # 真发模式：ok = 至少有一条渠道真发出去了（与 schedule._fire_report 的 notified=any 同口径）。
        out.ok = any(r.sent and r.ok for r in out.results)
        if not out.ok and not out.reason:
            out.reason = "无渠道发送成功"
    return out


# ── D693（缺口 A7）：按报告配置收件人/抄送 ──────────────────────────────────


@service(
    perm="analysis:read", effect="read", name="analysis_report_email_recipients_get",
    description="读某报表定义配置的收件人/抄送（未配置返回空列表，发送回落渠道 to_addr）",
    http={"method": "GET", "path": "/analysis/report-definitions/{definition_id}/email-recipients",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_report_email_recipients_get(
        payload: re_schemas.ReportEmailRecipientsGetIn, ctx) -> re_schemas.ReportEmailRecipientsOut:
    """读收件人配置。只读，缺内容位也返回（配置本身不是外发，不 403）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    await _get_def(ctx.db, payload.project_id, payload.definition_id)
    cfg = await _load_recipients(ctx.db, payload.definition_id)
    return re_schemas.ReportEmailRecipientsOut(
        project_id=payload.project_id, definition_id=payload.definition_id,
        recipients=list(cfg.get("recipients") or []), cc=list(cfg.get("cc") or []))


@service(
    perm="analysis:update", effect="write", name="analysis_report_email_recipients_set",
    description="配置某报表定义的收件人/抄送（空列表 = 清除，发送回落渠道 to_addr）",
    http={"method": "PUT", "path": "/analysis/report-definitions/{definition_id}/email-recipients",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_report_email_recipients_set(
        payload: re_schemas.ReportEmailRecipientsIn, ctx) -> re_schemas.ReportEmailRecipientsOut:
    """写收件人配置。写位 = analysis:update（与测试发送/定时发送同口径）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    await _get_def(ctx.db, payload.project_id, payload.definition_id)
    recipients = _clean_emails(payload.recipients, "收件人")
    cc = _clean_emails(payload.cc, "抄送")
    await _save_recipients(ctx.db, payload.definition_id, recipients, cc)
    await ctx.db.commit()
    return re_schemas.ReportEmailRecipientsOut(
        project_id=payload.project_id, definition_id=payload.definition_id,
        recipients=recipients, cc=cc)


# ── 0129/0131：企业报表服务随本已登记模块一起注册（main.py 的 _SERVICE_MODULES 不可改，
# 也不新增模块条目；import 在文件末尾，确保上面被复用的 STUB_RECEIPT/_clean_emails/
# _is_stub/TEST_BANNER 已定义，且无循环 import——enterprise_report_services 反向只做函数内
# 局部 import）。 ────────────────────────────────────────────────────────────────
from app.modules.analysis import enterprise_report_services  # noqa: E402,F401
