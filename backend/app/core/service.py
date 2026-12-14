"""@service 装饰器：一次标注 → HTTP 路由 / OpenAPI / 工具 schema / 权限位 / 审计。"""
from __future__ import annotations

import inspect
import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal, get_args, get_origin, get_type_hints

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, Page
from app.core.registry import REGISTRY, ToolSpec

Effect = Literal["read", "write", "destructive"]

# 入口词表（§4 audit_log.entry）：写进审计表、前端按它上色与筛选。
# "schedule" 自 1E T1 起有真写入者（worker 的 schedule.fire：entry=schedule、
# user_id NULL，R144——旧注释「二期定时任务才会写入」过期，同批摘除）。词表比
# 当前写入者宽是安全的，窄了会让未来的写入变成界面上的裸字符串。
Entry = Literal["http", "agent", "schedule"]
_ENTRIES: tuple[str, ...] = ("http", "agent", "schedule")

# service 的合法返回：一个响应模型，或一页响应模型。
# 以前列表类 service 全标注成 `-> BaseModel` 然后 return Page(...)——Page 是 dataclass
# 不是 BaseModel，mypy 逮到 13 处。写 BaseModel 的人是在**照抄邻居**，不是以为 Page 是
# 模型；标错的成本比不标更低，所以这里给出一个能照抄的对的名字，而不是把 13 处各
# 自 cast 一下。_add_route 只对 isinstance(ret, type) 且是 BaseModel 子类的答案挂
# response_model，所以本联合类型进 OpenAPI 的结果与之前完全一致（列表仍是裸 dict 形状）。
ServiceResult = BaseModel | Page[Any]


@dataclass
class ServiceCtx:
    """service 执行上下文：入口、当前用户、会话、项目权限集合。"""

    # db 排在带默认值的字段之前 = 必填：构造点散在 app/ scripts/ tests/ 三处、数量会变
    # （不写死数字：上一版写「14 处（含 tests）」，实测 tests/ 自己就 36 处，那条注释
    # 从写下那天起就是错的），但**没有一处构造点不带 db**。把它标成
    # AsyncSession | None 会让**每一个**读 ctx.db 的 service 都要先
    # `assert ctx.db is not None`（agent/routes.py 因此 17 处报 union-attr）。
    # 没有一处依赖 db=None 这个状态，它就是被「可能没有库」的想象写出来的。
    entry: Entry
    user_id: str
    db: AsyncSession
    user_name: str = ""
    is_system_admin: bool = False
    perms: set[str] = field(default_factory=set)
    # D374：仅 plan_execute 投递期间设（逐条设、跑完清），把「属于哪条计划」盖进 run 行；
    # build_ctx / ctx_from_actor 都不设 ⇒ HTTP 与 worker 重建的 ctx 恒 None，注入面为零。
    plan_id: str | None = None
    # R-1 T2：与 plan_id 同一条管道，答的是「属于哪一次投递」（plan_report.id）。赋值时机在
    # T3（投递前先建报告再盖 id）——本刀只铺管道，所以除各域把 ctx.report_id 透传进 run 行
    # 之外没有任何写入方。同样**不**由 build_ctx / ctx_from_actor 设：它不许从 HTTP 入参或
    # worker 的 actor 快照里进来（plan_id 那条注入面论证逐字适用），恒 None 才是安全侧。
    report_id: str | None = None
    session_id: str | None = None  # agent 入口时的会话 id（审计关联）

    def require(self, perm: str) -> None:
        from app.core.permissions import match_perm

        if not match_perm(self.perms, perm):
            # D38 还债：缺的位名进 details.perm（契约字段），不许再靠正则匹配中文 message。
            # 注册表路由的权限拒绝全部汇到这一个抛错点，所以字段只在这里塞一次。
            raise ApiError("insufficient_permission", "缺少权限：" + perm, 403, {"perm": perm})


def service(
    *,
    perm: str,
    effect: Effect,
    name: str,
    description: str,
    http: dict[str, Any] | None | object = ...,
    tool: bool = True,
    resident: bool = False,
    dynamic_perm: bool = False,
) -> Callable:
    """装饰 service 函数：函数签名必须是 (payload: BaseModel, ctx: ServiceCtx) -> BaseModel。

    http 省略 → 默认 POST /{name}；http=None → 不生成 HTTP 路由（仅工具/内部）。
    dynamic_perm（D164）→ 静态 perm 仅投影占位，路由/工具派发跳过静态门，鉴权唯一体内 ctx.require。
    """
    if ":" not in perm:
        raise ValueError(f"perm 必须是 module:action 形式：{perm}")

    def deco(fn: Callable[..., Awaitable[Any]]):
        sig = inspect.signature(fn)
        params = list(sig.parameters.values())
        if len(params) < 2:
            raise ValueError(f"service 函数必须声明 (payload, ctx)：{name}")
        try:
            hints = get_type_hints(fn)
        except Exception:  # pragma: no cover
            hints = {}
        model = hints.get(params[0].name, params[0].annotation)
        if not (isinstance(model, type) and issubclass(model, BaseModel)):
            raise ValueError(f"service payload 必须是 Pydantic 模型：{name}")
        http_conf: dict[str, Any] | None
        if http is ...:
            http_conf = {"method": "POST", "path": "/" + name, "tags": [perm.split(":")[0]], "status": 200}
        else:
            http_conf = http  # type: ignore[assignment]
        schema = model.model_json_schema()
        spec = ToolSpec(
            name=name,
            description=description,
            json_schema=schema,
            perm=perm,
            effect=effect,
            handler=fn,
            model=model,
            tool=tool,
            resident=resident,
            http=http_conf,
            dynamic_perm=dynamic_perm,
        )
        REGISTRY.register(spec)
        fn.__service__ = spec  # type: ignore[attr-defined]
        return fn

    return deco


# —— 权限解析钩子：core 不 import modules（import-linter），由组装层注入 ——
PermsResolver = Callable[[AsyncSession, str, bool, str], Awaitable[set[str] | None]]
_perms_resolver: PermsResolver | None = None


def set_perms_resolver(fn: PermsResolver) -> None:
    """组装层（main/bootstrap）注入：(db, user_id, is_system_admin, project_id) -> perms|None。

    返回 None 表示「不可见」（非成员或项目不存在，调用方统一 403 forbidden）。
    """
    global _perms_resolver
    _perms_resolver = fn


_audit_writer = None


def set_audit_writer(fn) -> None:
    """审计写入口注入（core 不 import modules；组装层接 audit.services.record）。"""
    global _audit_writer
    _audit_writer = fn


async def _http_audit(db, *, user_id, action, target, ok, diff=None, entry: Entry = "http") -> None:
    if _audit_writer is None:  # pragma: no cover
        return
    await _audit_writer(db, user_id=user_id, entry=entry, action=action, target=target, ok=ok, diff=diff)


async def write_audit(db, *, user_id, action, target, ok=True, diff=None, entry: Entry = "http") -> None:
    """service 体内补记审计的公开口（1E T4 导入覆盖 diff 用）。

    为什么要有：模块间不许 import audit（契约 1 白纸黑字），而有些 diff（如批量导入
    逐条 before/after）只在 service 体内凑得齐，装饰器层的 produced 摘要装不下。
    走的仍是 set_audit_writer 注入的同一个写入口——core 不认识 audit，只调钩子。
    entry 参数（1E T1 / R144）：定时触发（schedule.fire）是机器动作，落 entry=schedule、
    user_id NULL——审计记人，机器流水另说，但「到点投了什么」必须在审计里可查。
    """
    await _http_audit(db, user_id=user_id, action=action, target=target, ok=ok, diff=diff, entry=entry)


# —— run 终态钩子（1E T3）：core 不认识 notify，形状与 set_audit_writer 完全同款 ——
_run_finalized_hook = None


def set_run_finalized_hook(fn) -> None:
    """run 终态钩子注入（1E T3；组装层 main.create_app 接 notify.hooks.on_run_finalized）。

    挂载点唯一：scenario.engine.runner.run_graph 的终态回写之后（run 行已 commit——
    「通知炸不许把 run 收尾带崩」的前提就是先后次序，不是 try 的侥幸）。
    """
    global _run_finalized_hook
    _run_finalized_hook = fn


async def run_finalized(db, *, run_id, project_id, trigger, ok, summary) -> None:
    """run 落终态后调已注册的钩子；**钩子异常一律吞掉**（记日志，不重抛）。

    通知是旁路：旁路失败不许把 run（真相已在库里 commit）或 beat/worker 带崩——
    run_graph 抛出异常时，调用方（orchestration._run_claimed）会把刚 commit 的终态
    改判成 error，那才是「旁路炸穿主路」的真实形状，所以兜底必须在调用点。
    失败明细（哪个渠道、为什么）归钩子实现自己落账（last_run/last_send），这里的日志
    是「钩子自己炸了、连账都没落成」时的最后一道可观察证据。
    """
    if _run_finalized_hook is None:
        return
    try:
        await _run_finalized_hook(db, run_id=run_id, project_id=project_id,
                                  trigger=trigger, ok=ok, summary=summary)
    except Exception:  # noqa: BLE001  旁路兜底：吞一切，重抛就是返工
        import logging

        logging.getLogger("testpilot").exception(
            "run 终态钩子异常（已吞，不影响 run 落库）：run=%s project=%s", run_id, project_id)


# —— 报告通知钩子（D229）：形状与 run 终态钩子完全同款（core 不认识 notify） ——
_report_notify_hook = None


def set_report_notify_hook(fn) -> None:
    """报告通知钩子注入（D229；组装层 main.create_app 接 notify.hooks.on_report_notified）。

    挂载点唯一：schedule.service._fire_report 在**报告行已生成（commit）之后**调它——
    先有报告、再谈通知；通知炸了也不许把已经成立的报告说成没生成（次序即前提，同
    set_run_finalized_hook 的注释）。
    """
    global _report_notify_hook
    _report_notify_hook = fn


async def notify_report(db, *, project_id: str, report: dict, channel_ids: list[str]) -> list[dict]:
    """把一份报告摘要发往给定渠道；**钩子异常一律吞掉**（通知是旁路），返回 [] 表示没发成。

    返回值是逐渠道回执 [{channel_id, name?, ok, error?}]：schedule 的 last_run 要把
    「发给了谁、谁失败」如实落到回执里——这正是 run 终态钩子**没有**返回值的差别（那边
    回执由 notify 自己写进 last_send/last_run）。吞异常后返回 [] 是**第三种形状**：
    绑了渠道却一条回执都没有 = 钩子自身炸了；调用方（`_fire_report`）据此写
    「通知发送异常」而不是冒充「未绑定通知渠道」。
    """
    if _report_notify_hook is None:
        return []
    try:
        out = await _report_notify_hook(db, project_id=project_id, report=report,
                                        channel_ids=channel_ids)
        return list(out or [])
    except Exception:  # noqa: BLE001  旁路兜底：吞一切，重抛会让定时 fire 记红账
        import logging

        logging.getLogger("testpilot").exception(
            "报告通知钩子异常（已吞，报告已生成）：project=%s report=%s", project_id,
            report.get("id"))
        return []


# —— 对象事件钩子：形状与前两个钩子完全同款（core 不认识 notify / defect / functional） ——
# D322 打开对象轴：这里只认「object_type 是个字符串」，具体有哪些对象、每类叫什么，
# 真值在 notify/models.SUBSCRIPTION_OBJECT_TYPES 与 notify/subscription_hooks 的分叉表里。
# core 侧不建对象词表——它只做一次转发，建了就是第四份手抄。
_object_event_hook = None


def set_object_event_hook(fn) -> None:
    """对象事件钩子注入（D320 起，D322 打开对象轴；组装层 main.create_app 接 notify.subscription_hooks.on_object_event）。

    挂载点语义一处：**一律在该 service 的 commit 之后**。缺陷侧六处（defect_create /
    defect_update 仅状态真变 / defect_delete / defect_batch_delete / defect_update 仅处理人
    真换人 / defect_comment_add 仅顶层评论），功能用例侧另有一批（见 functional/services.py）——
    「通知炸不许把业务带崩」的前提是先后次序（行已在库里），不是 try 的侥幸。
    回收站恢复、彻底删除、批量改标签**不发**：恢复与彻底删除对应的事件
    （RESTORED / PURGED）词表里还没有，「批量改标签」一旦叫「更新」就退化成「任何改动都发」。
    回复评论**不走这条路**（D331）：它天生不该可订阅，走 inbox_event 只发被回复者一个人的盒子。
    """
    global _object_event_hook
    _object_event_hook = fn


async def object_event(db, *, project_id: str, object_type: str, event: str,
                       objects: list[dict], operator_id: str | None = None) -> list[dict]:
    """对象事件发生→调订阅钩子；**钩子异常一律吞掉**，返回 [] 表示没发成。

    返回逐订阅×渠道回执 [{subscription_id, channel_id, ok, error?, ...}]，语义与
    notify_report 的返回值同形：**[] 是三种不同真相叠在一起**（没订阅 / 订阅全关 /
    钩子自己炸了），调用方分不出来——所以调用方**不许**据返回值改写业务响应或另记
    「通知失败」。发送明细（哪个渠道、为什么失败）由钩子自己落 notify_channel.last_send
    （D28），这里的日志只是「钩子连账都没落成」时的最后一道可观察证据。
    """
    if _object_event_hook is None:
        return []
    try:
        out = await _object_event_hook(db, project_id=project_id, object_type=object_type,
                                       event=event, objects=objects, operator_id=operator_id)
        return list(out or [])
    except Exception:  # noqa: BLE001  旁路兜底：吞一切，重抛会让已 commit 的写操作记红
        import logging

        logging.getLogger("testpilot").exception(
            "对象事件钩子异常（已吞，数据已落库）：project=%s object=%s event=%s count=%s",
            project_id, object_type, event, len(objects))
        return []


# —— 站内信专用事件钩子（D329 的盒子 + D331 的 REPLY）：与 object_event 同形状、不同一条路 ——
# 为什么要第二个钩子而不是复用 object_event：object_event 的语义是「按项目订阅往渠道发」，
# 事件的**存在性**由 notify/models.SUBSCRIPTION_EVENTS 校验（订不出来的事件 422）。而有一类
# 事件天生不该可订阅却仍然要落到某个人的盒子（REPLY 是这种：回复某个人，是点对点的事实，
# 不是「项目里谁订了这条」。MS v3 把它做成 BUG_TASK_REPLY 但仍绕开订阅只发被回复者，
# v2.10 则根本没有这个 event——取证与两份差异见 notify/models.py 的 INBOX_ONLY_EVENTS）。
# 塞进 object_event 只有两条路，两条都是错的：把 REPLY 加进订阅词表 = 订阅页多一个建不出的
# 选项；或者让钩子按 event 名分叉出「不发渠道只写盒子」= 一个函数两套口径，比多一个钩子难读得多。
_inbox_event_hook = None


def set_inbox_event_hook(fn) -> None:
    """站内信事件钩子注入（D331；组装层 main.create_app 接 notify.inbox_hooks.on_inbox_event）。

    与 object_event 相同的挂载点语义：**一律在该 service 的 commit 之后**（行已在库里，
    通知炸了不许把业务带崩）。不同的只有投递面：本钩子只写 notify_inbox，一条渠道都不碰，
    因此它**不读** notify_subscription——被通知的人由调用方在事件现场解出来（回复 = 父评论
    创建人），而不是由某个项目级订阅决定。
    """
    global _inbox_event_hook
    _inbox_event_hook = fn


async def inbox_event(db, *, project_id: str, object_type: str, event: str,
                      objects: list[dict], receiver_ids: list[str],
                      operator_id: str | None = None) -> int:
    """只落盒子的事件发生→调站内信钩子，返回写入库的条数；**钩子异常一律吞掉**返回 0。

    返回值**不许**用于改写业务响应：0 是「接收人本就该收到但一条没落」与「钩子自己炸了」
    两种真相叠在一起（object_event 的 [] 同病，理由见其 docstring）。要验证送达请在测试里
    直接读 notify_inbox，别在业务代码里据返回值加分支。
    """
    if _inbox_event_hook is None:
        return 0
    try:
        return int(await _inbox_event_hook(
            db, project_id=project_id, object_type=object_type, event=event,
            objects=objects, receiver_ids=receiver_ids, operator_id=operator_id) or 0)
    except Exception:  # noqa: BLE001  旁路兜底：吞一切，重抛会让已 commit 的写操作记红
        import logging

        logging.getLogger("testpilot").exception(
            "站内信钩子异常（已吞，数据已落库）：project=%s object=%s event=%s count=%s",
            project_id, object_type, event, len(objects))
        return 0


async def resolve_project_perms(db: AsyncSession, user_id: str, is_admin: bool, project_id: str) -> set[str] | None:
    if _perms_resolver is None:  # pragma: no cover
        raise RuntimeError("perms resolver 未注入")
    return await _perms_resolver(db, user_id, is_admin, project_id)


async def build_ctx(
    db: AsyncSession,
    user,
    payload: BaseModel | dict[str, Any],
    *,
    entry: Entry,
) -> ServiceCtx:
    """由 HTTP 请求构造 ctx；payload 带 project_id 时执行数据权限门。"""
    data = payload if isinstance(payload, dict) else payload.model_dump()
    project_id = data.get("project_id")
    if project_id:
        perms = await resolve_project_perms(db, user.id, user.is_system_admin, project_id)
        if perms is None:
            raise ApiError("forbidden", "无此项目权限", 403)
    else:
        # R30：平台级动作的基础位。任何认证用户都有 auth:*（自助改密这类"只作用于自己"的动作）；
        # 系统管理员全局 *。项目级权限位必须带 project_id 走 resolver —— 平台级与项目级不互相渗漏。
        perms = {"*"} if user.is_system_admin else {"auth:*"}
    return ServiceCtx(
        entry=entry,
        user_id=user.id,
        db=db,
        user_name=user.name,
        is_system_admin=user.is_system_admin,
        perms=perms,
    )


def normalize_entry(value: object) -> Entry:
    """把 actor 身份快照里的入口收敛回词表；认不出一律按 "http"。

    执行引擎重建 ServiceCtx 时读的是 actor.get("entry")——那是**别的进程/别的时间点**
    存的字符串（worker 档下 run_record 里的 JSON 快照），类型上只是 Any。以前这里写
    `str(actor.get("entry") or "web")`："web" 不在词表里（词表是 http/agent/schedule，
    审计筛选下拉与 run_record.trigger 都按它认），所以它永远不会命中任何分支——
    一个永远不会被读到的第三个词，读代码的人却要花时间想它在哪生效。
    认不出按 "http" 是安全侧：entry 只影响审计标注与 trigger 派生（只有 =="agent"
    才改变分支），把未知当 agent 反而会伪造"Pilot 干的"。
    """
    return value if isinstance(value, str) and value in _ENTRIES else "http"  # type: ignore[return-value]


def ctx_from_actor(actor: Mapping[str, Any] | None, db: AsyncSession) -> ServiceCtx:
    """执行引擎/驱动器由 actor 身份快照重建 ServiceCtx（T9：不回查 IAM，见 engine/context）。

    四处同款构造（handlers 两处、runner 一处、ui debug 一处）合成一处：entry 走
    normalize_entry，词表外的一致按 http 处理，不再各写各的兜底字面量。
    """
    a = actor or {}
    return ServiceCtx(
        entry=normalize_entry(a.get("entry")),
        user_id=str(a.get("user_id") or ""),
        db=db,
        user_name=str(a.get("user_name") or ""),
        is_system_admin=bool(a.get("is_system_admin")),
        perms=set(a.get("perms") or set()),
    )


async def ensure_project_access(ctx: ServiceCtx, project_id: str) -> None:
    """service 体内的数据权限门（agent 入口同样生效）；非成员与不存在同 403。"""
    if ctx.is_system_admin:
        return
    assert ctx.db is not None
    perms = await resolve_project_perms(ctx.db, ctx.user_id, ctx.is_system_admin, project_id)
    if perms is None:
        raise ApiError("forbidden", "无此项目权限", 403)
    ctx.perms = perms


def trigger_from_entry(entry: str) -> str:
    """run_record.trigger 的事实口径：入口是什么就写什么（scenario_run 裁定⑥的推广）。

    取值词表见 execution/models.py:25：debug/manual/schedule/agent/webhook。
    **schedule 是第三种真实入口**：计划定时执行（schedule.fire → plan_execute →
    各域 *_run）重建的 ctx entry="schedule"，若继续按「非 agent 即 manual」落值，
    定时跑出来的用例会在运行记录里显示成「手动」——把一件真实发生过的事记错。
    """
    return entry if entry in ("agent", "schedule") else "manual"


def _route_specificity(spec: ToolSpec) -> int:
    """路由排序键：路径参数个数。同 method 下**静态段先于 `{param}`**。

    只用这一个键、且靠 `sorted` 的**稳定性**保留同计数路由的注册顺序：两条都带参数的
    路由可以匹配同一个 URL（`/a/{b}` 与 `/{a}/b` 都吃 `/a/x`），它们之间谁先命中是
    业务口径，不由投影来重排；这条排序只解决"静态段被参数段吃掉"这一类。
    """
    http = spec.http
    assert http is not None, "http=None 的 service 不参与路由排序（build_router 已过滤）"
    return http["path"].count("{")


def build_router(*, get_db_dep, get_user_dep, user_model) -> APIRouter:
    """由注册表生成全部 HTTP 路由（金线：路由=注册表的投影）。

    依赖（get_db / get_current_user / User 模型）由组装层注入，
    core 不 import modules（import-linter 契约）。

    这里排的是**注册表内**的顺序（跨 router 的 include 顺序由装配层 main.py 决定，
    投影不动它）。为什么不照 `REGISTRY.all()` 的插入顺序直接建：Starlette 先到先得，
    而插入顺序由「哪个模块先被 import」决定——D403 的 `GET /adb-devices/discover`
    就是这么死的：discover_services 为了复用建档逻辑 import 了 device_services，
    于是 `{device_id}` 先注册，把 discover 吃成「取 id=discover 的设备」并回 404
    「设备不存在」。main.py 把 discover 排在 device 前面救不了它——import 一个模块
    会连带执行它 import 的模块。静态段先于路径参数是路由的通用规矩，
    在这里兑现一次，就别再要求每个模块的注册顺序恰好凑对。
    """
    router = APIRouter()
    http_specs = [spec for spec in REGISTRY.all() if spec.http is not None]
    for spec in sorted(http_specs, key=_route_specificity):
        _add_route(router, spec, get_db_dep, get_user_dep, user_model)
    return router


_BODY_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _is_sequence_annotation(annotation: Any) -> bool:
    """注解（含 `| None` 这类联合）里是否含 list/set/frozenset/tuple。

    只为 GET 投影 service 层的那一个分支服务（见 _add_route 里的 Query 说明）：
    标量字段一律返回 False，所以现有 47 个 GET 端点的参数 schema 不受影响。
    取 typing.get_origin 而不是 isinstance(list)：`list[str] | None` 的 origin 是
    types.UnionType，本体既不是 list 也不能直接比 origin，必须把联合的分支拆开逐个看。
    """
    stack = [annotation]
    while stack:
        cur = stack.pop()
        if get_origin(cur) in (list, set, frozenset, tuple):
            return True
        stack.extend(get_args(cur))
    return False


def _set_signature(fn: Any, sig: Any) -> None:
    """给动态端点函数挂 __signature__（FastAPI 靠它读参数与依赖）。

    为什么要有这个函数而不是就地 `endpoint.__signature__ = ...`：被装饰出来的 endpoint
    在类型上是 `async def (**kw: Any) -> Coroutine`，函数对象没有 __signature__ 这个
    属性，mypy 两处各报一次 attr-defined。就地 setattr 能过，但 ruff 的 B010 立刻回来
    （「常量属性名别用 setattr」）。参数标成 Any、赋值照写：把「我们确实在改函数签名」
    这件本该显眼的事集中到一个有名字的点上，两道门禁都不必被绕。
    """
    fn.__signature__ = sig


def _add_route(router: APIRouter, spec: ToolSpec, get_db_dep, get_user_dep, user_model) -> None:
    """路由 = 注册表投影：
    - body 方法（POST/PUT/PATCH/DELETE）→ payload 走 request body
    - GET → 路径参数 {xxx}（与 payload 字段同名）+ 其余标量字段走 query
    """
    import inspect as _i

    # http=None 的 service 由 build_router 在调用前挡掉；这里把它收进局部变量并断言，
    # 否则 ToolSpec.http 的 `| None` 会让下面 6 处下标/取值各报一次——那个 None 不是
    # 本函数能遇到的状态，写出来只为让类型检查器满意，但也不许它悄悄变成 None 分支。
    http = spec.http
    assert http is not None, "http=None 的 service 不该进路由投影（build_router 已过滤）"

    method = http["method"].upper()
    status = http.get("status", 200)
    hints = get_type_hints(spec.handler)
    ret = hints.get("return", inspect.signature(spec.handler).return_annotation)
    response_model = (
        ret
        if isinstance(ret, type) and issubclass(ret, BaseModel) and ret not in (BaseModel,) and ret.__name__ != "Page"
        else None
    )

    path_params = re.findall(r"\{(\w+)\}", http["path"])
    model_fields = spec.model.model_fields
    db_p = _i.Parameter("db", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=AsyncSession, default=Depends(get_db_dep))
    user_p = _i.Parameter("user", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=user_model, default=Depends(get_user_dep))

    if method in _BODY_METHODS:
        inj = [pp for pp in path_params if pp in model_fields]

        async def endpoint(**kw):
            db = kw.pop("db")
            user = kw.pop("user")
            uid = user.id  # 先取标量：commit/rollback 会过期 ORM 实例，之后再触属性 = 同步 IO
            body = kw.pop("payload", None) or {}
            merged = dict(body)
            merged.update(kw)  # 路径参数覆盖 body（path 为准）
            target = str(merged.get("project_id") or "")
            try:
                payload = spec.model.model_validate(merged)
                ctx = await build_ctx(db, user, merged, entry="http")
                # D164：dynamic_perm 服务的静态 perm 只是投影占位，门在体内按执行时定得的位。
                if not spec.dynamic_perm:
                    ctx.require(spec.perm)
                out = _dump(await spec.handler(payload, ctx))
            except Exception as exc:  # 写入口全审计：失败也落（ok=False + 原因）
                await db.rollback()
                msg = getattr(exc, "message", None) or str(exc)
                await _http_audit(db, user_id=uid, action=spec.name, target=target,
                                  ok=False, diff={"error": str(msg)[:500]})
                await db.commit()
                raise
            diff = {"produced": out["produced"]} if isinstance(out, dict) and out.get("produced") else None
            await _http_audit(db, user_id=uid, action=spec.name, target=target, ok=True, diff=diff)
            await db.commit()
            return out
        endpoint.__name__ = method.lower() + "_" + spec.name
        body_model = spec.model
        if inj:  # 路径参数注入的字段从 body schema 中剔除（path 为准）
            from pydantic import create_model

            # 显式 dict[str, Any]：create_model 的重载要求字段定义是 (类型, 默认/FieldInfo)，
            # 而 fi.annotation 的形状是 Any|None，动态推导会让重载匹配不上。字段来自
            # 真实模型的 model_fields，运行期本就满足重载，缺的只是声明。
            field_defs: dict[str, Any] = {k: (fi.annotation, fi)
                                          for k, fi in model_fields.items() if k not in inj}
            body_model = create_model(spec.name + "_body", **field_defs)
        if inj:
            params = [_i.Parameter(pp, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=str) for pp in inj]
            params.append(_i.Parameter("payload", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=body_model | None, default=None))
        else:
            params = [_i.Parameter("payload", _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=body_model, default=...)]
        _set_signature(endpoint, _i.Signature(params + [db_p, user_p], return_annotation=dict))
    else:  # GET：路径参数 + query 合并为 payload
        async def endpoint(**kw):
            db = kw.pop("db")
            user = kw.pop("user")
            ctx = await build_ctx(db, user, kw, entry="http")
            # D164 的豁免此前只落在 body 方法那一支（上面 `if not spec.dynamic_perm`），
            # GET 这支漏了：装饰器 docstring 写的是「dynamic_perm → 路由/工具派发跳过静态门」，
            # 不分方法。真正逼出这条的是后来这类「count 照报、明细按读位给不给」的 GET 反查面
            # （defect_case_references / review_case_references）：静态位是**域读位**，
            # 缺位的项目成员会在这一行整请求 403，连「有 3 个缺陷挂着它」都报不出来，
            # 删除保护从「有引用但说不出」变形为「查询被拒」—— 与 plan_case_refs
            # （testplan/services.py:1743-1752）定死的口径正好相反。
            #
            # 这条豁免会改掉两条既有路由的答案，被改到的是两条收件箱路由：
            # GET + dynamic_perm 共 9 条（REGISTRY 实测），其中入参顶层带 project_id 的既有路由
            # 只有 notify_inbox_list（GET /notify-inbox）与 notify_inbox_count
            # （GET /notify-inbox/unread-count）。原因是 build_ctx 的 `perms = {"auth:*"}`
            # 只在**payload 不带 project_id** 的 else 支（:349-352 的 R30）；带 project_id 时走
            # :346 的 resolve_project_perms，拿到的是项目作用域集合 = 该成员角色的位集并上
            # `-system:*`（iam/project_services.py:55-57 与 :398-411，非成员在那里已经是 None
            # ⇒ :348 先 403，走不到这一行）。而角色位集命中 `auth:self` 的条件很窄：
            # 只有含 `*` / `auth:*` 那类前缀通配才命中，`*:read` 按尾词匹配（core/permissions.py
            # :20-21 要 perm 以 `:read` 结尾）而 auth:self 不以它结尾 ⇒ 内置 READONLY
            # （iam/roles.py:15 = `["*:read"]`）不命中，自定义角色只要没写 `*` 或 `auth:*`
            # 也一律不命中（`["*:read","-defect:*"]` 这种形状就不命中）。于是下面这两行让
            # 「项目成员 + 角色位集不含 auth:* + 请求带 project_id」这一格
            # **从 403 insufficient_permission 变成 200**。
            #
            # 这个变化是有意的放行，理由三条：① 两条 handler 体内只按 `receiver_id ==
            # ctx.user_id` 收行（list 与 count 共用出处 _base_conds，
            # modules/notify/inbox_services.py:97，list 在 :122、count 经 _unread 在 :106），
            # 放行拿到的是自己的盒子，跨租户做不到；② 那个 403 本来就是错的答案 —— 收件箱的
            # 归属人是 receiver 而不是项目（inbox_schemas 口径 ③），R157 白名单里这三条的
            # 逐字理由就在 tests/test_r157_project_scope_coverage.py:89-105（理由注释 + 三条
            # 条目），那里甚至论证了
            # 「补项目门会把退群用户读自己的历史消息打成 403」；③ 其余 5 条（personal_* ×4 +
            # project_recycle_list）入参没有 project_id，恒走 :349-352 的 else 支，
            # perms 必含 auth:*（管理员是 `*`），所以这两行删不删，那 5 条一条请求的答案都不变。
            # 新行为由 tests/test_f10_defect_review_refs.py 的
            # test_inbox_self_scoped_routes_pass_for_project_role_without_auth_perm 钉住：
            # 有人觉得这里该回 403，必须显式改那条测试。
            #
            # 安全性没有放宽：认证依赖（get_user_dep）与 build_ctx 的项目归属门
            # （带 project_id 时非成员 403）都不在这一行里，摘掉的只是那条静态位比对。
            if not spec.dynamic_perm:
                ctx.require(spec.perm)
            return _dump(await spec.handler(spec.model.model_validate(kw), ctx))

        endpoint.__name__ = "get_" + spec.name
        required, optional = [], []
        for pp in path_params:
            required.append(_i.Parameter(pp, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=str))
        for qname, f_ in model_fields.items():
            if qname in path_params:
                continue
            if f_.is_required():
                required.append(_i.Parameter(qname, _i.Parameter.POSITIONAL_OR_KEYWORD, annotation=f_.annotation))
            else:
                # 序列型 query 字段必须显式包 Query()（D47-b 步 4b 的传输层前提）。
                # FastAPI 的判定规则：注解是序列且默认值不是 Query/Body 实例时，它把这一项
                # 当**请求体**处理——GET 没有体，于是既不登记 query 参数、也不报错，
                # 值静默停在默认值上。实测（fastapi 0.162.7）：手写
                # `async def f(project_id: str, ids: list[str] | None = None)` 的
                # openapi 参数表里没有 ids，且带 requestBody=true。
                # 我们的 GET 分支原来只填 pydantic 的裸默认值，因此撞同一条规则：
                # module_ids 到不了 handler（不是投影写错，是 FastAPI 的规矩）。
                # 为什么只包序列型：**不是**因为给标量包 Query 会改契约——实测两种写法
                # 的整份 OpenAPI 逐字节相同（给全部可选字段包 Query，参数表漂移仍是 1 处、
                # requestBody 差异也只是那条 GET 的幽灵体消失），标量包不包在契约上等价。
                # 选窄的那版只是理由：不需要同步改的东西就别改，47 条 GET 端点的取数路径
                # 因此一行代码都没换过，评审面与回归面都按「只动了序列字段」算。
                default: Any = f_.default
                if _is_sequence_annotation(f_.annotation):
                    default = Query(default=default)
                optional.append(_i.Parameter(qname, _i.Parameter.POSITIONAL_OR_KEYWORD,
                                             annotation=f_.annotation, default=default))
        _set_signature(endpoint, _i.Signature(required + [db_p, user_p] + optional, return_annotation=dict))

    router.add_api_route(
        http["path"],
        endpoint,
        methods=[method],
        tags=http.get("tags", [spec.domain]),
        status_code=status,
        response_model=response_model,
        summary=spec.description,
    )


def _dump(result: Any) -> Any:
    from app.core.errors import Page as _Page

    if isinstance(result, _Page):
        out: dict[str, Any] = {"items": [_dump(x) for x in result.items], "next_cursor": result.next_cursor}
        # total 只在页码分页时出现（D47-b）：None 就整个不写这个键，而不是写 null——
        # 凭空多出 "total":null 会把 20+ 个没人评审过的列表接口的响应形状改掉，
        # 前端若在用 `in` 判分页方式更会被它骗。键集一页永远不带这个键。
        if result.total is not None:
            out["total"] = result.total
        return out
    return result.model_dump() if isinstance(result, BaseModel) else result

