"""操作日志：写入（同事务落 audit_log，唯一写入口）+ 系统/工作空间/项目三级查询（T16 + 0130）。

写入不设权限位（由调用方的写入口触发）。查询分三层，各自一把门：
- 系统级 `GET /audit`、`GET /audit/system`：仅系统管理员（D23 身份门，不随角色模板漂移）。
- 工作空间级 `GET /audit/workspace`：系统管理员 / 该空间成员 / 持
  `system:workspace:audit:read` 的工作空间用户组成员。
- 项目级 `GET /audit/project`：项目成员（build_ctx 项目门）+ `project:audit:read`
  （READONLY 的 `*:read` 命中；非成员在 build_ctx 就 403）。

作用域/对象信息（0130）：
- `record()` 从 `diff` 里**提取**保留键（workspace_id/project_id/object_type/object_id/
  object_name/module/title/changes/request）落到独立列，`diff` 本身保持干净；业务模块
  想记项目级结构化日志，只需继续走 core 的 `write_audit`（或 `record_project_log`），
  在 diff 里带这些键即可——不需要改 core，也不需要各业务模块 import audit。
  例：`diff={"object_type":"env","object_id":eid,"object_name":"预发","title":"更新环境",
  "changes":{"before":{...},"after":{...}}}`。
- 未显式给出的字段：`target` 命中 project 表时自动回填 project_id/workspace_id；
  object_type/module 按 action 前缀派生；存量行（0130 之前）读时同样派生，不写库。
- 契约 1：audit 不 import iam → 用户名/项目/工作空间/成员/用户组一律 SQL 表名读取。
"""
from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import String, and_, cast, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import column, table

from app.core.errors import ApiError, Page, paginate_desc
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.audit.models import AuditLog
from app.shared.filter_registry import FieldDecl, ListViewFilter, register

# ── 写入 ─────────────────────────────────────────────────────────────────────
_RESERVED_DIFF_KEYS = (
    "workspace_id", "project_id", "object_type", "object_id", "object_name",
    "module", "title", "changes", "request",
)

# 只读表名（契约 1：audit 不 import iam / 其他领域模块）。
_APP_USER = table("app_user", column("id"), column("name"))
_PROJECT_T = table("project", column("id"), column("name"), column("workspace_id"))
_WORKSPACE_T = table("workspace", column("id"), column("name"))
_WORKSPACE_MEMBER_T = table("workspace_member", column("workspace_id"), column("user_id"),
                            column("role_code"))
_USER_GROUP_T = table("user_group", column("id"), column("type"), column("scope_id"),
                      column("perms"))
_USER_GROUP_MEMBER_T = table("user_group_member", column("group_id"), column("user_id"))
# 工作空间日志的组授权位（与 iam.models / ACCESS 同一字面值；不 import iam 的常量）。
_WORKSPACE_AUDIT_PERM = "system:workspace:audit:read"

# action 前缀 → (对象类型, 中文模块名)。按前缀长度降序匹配（project_quota_ 先于 project_）。
_ACTION_PREFIXES: tuple[tuple[str, str, str], ...] = tuple(sorted((
    ("project_quota_", "quota", "项目配额"),
    ("workspace_quota_", "quota", "工作空间配额"),
    ("quota_default_", "quota", "配额管理"),
    ("project_version_", "version", "版本管理"),
    ("project_member_", "project", "项目管理"),
    ("project_group_", "user_group", "用户组"),
    ("project_user_group_", "user_group", "用户组"),
    ("project_", "project", "项目管理"),
    ("workspace_member_", "workspace", "工作空间"),
    ("workspace_project_", "workspace", "工作空间"),
    ("workspace_", "workspace", "工作空间"),
    ("auth_provider_", "auth_provider", "认证源"),
    ("user_group_", "user_group", "用户组"),
    ("user_", "user", "用户管理"),
    ("role_", "role", "角色权限"),
    ("org_group_", "org", "组织管理"),
    ("org_", "org", "组织管理"),
    ("personal_", "personal", "个人中心"),
    ("smtp_config_", "system", "系统设置"),
    ("system_", "system", "系统设置"),
    ("integration_", "integration", "服务集成"),
    ("service_integration_", "integration", "服务集成"),
    ("resource_pool_", "resource_pool", "资源池"),
    ("plugin_", "plugin", "插件管理"),
    ("file_folder_", "file", "文件管理"),
    ("file_entry_", "file", "文件管理"),
    ("file_", "file", "文件管理"),
    ("version_", "version", "版本管理"),
    ("env_", "env", "环境配置"),
    ("functional_", "functional_case", "功能用例"),
    ("review_", "review", "用例评审"),
    ("defect_org_", "defect", "缺陷管理"),
    ("defect_", "defect", "缺陷管理"),
    ("api_", "api", "接口测试"),
    ("scenario_", "scenario", "场景测试"),
    ("ui_", "ui_case", "UI 测试"),
    ("adb_", "adb_case", "ADB 测试"),
    ("performance_", "performance", "性能测试"),
    ("testplan_", "testplan", "测试计划"),
    ("plan_", "testplan", "测试计划"),
    ("schedule_", "schedule", "定时任务"),
    ("notify_", "notify", "通知设置"),
    ("mock_", "mock", "Mock 规则"),
    ("share_", "share", "分享管理"),
    ("model_cfg_", "model", "模型配置"),
    ("skill_", "agent", "智能助手"),
    ("mcp_", "agent", "智能助手"),
    ("agent_", "agent", "智能助手"),
    ("task_", "agent", "智能助手"),
    ("analysis_", "analysis", "分析统计"),
    ("track_", "track", "测试跟踪"),
    ("workbench_", "workbench", "工作台"),
    ("publiccase_", "publiccase", "公共用例库"),
    ("search_", "search", "全局搜索"),
    ("audit_", "audit", "操作日志"),
    ("object_change_", "objectchange", "对象变更"),
), key=lambda x: -len(x[0])))

# object_type → 其可能出现的 action 前缀（存量行无 object_type 列值时按前缀过滤用）。
_OBJECT_TYPE_PREFIXES: dict[str, list[str]] = {}
_OBJECT_TYPE_LABELS: dict[str, str] = {}
for _pfx, _otype, _label in _ACTION_PREFIXES:
    _OBJECT_TYPE_PREFIXES.setdefault(_otype, []).append(_pfx)
    _OBJECT_TYPE_LABELS.setdefault(_otype, _label)
# 模块名 → 对象类型集合（按 module 过滤存量 null 行用）。
_MODULE_TO_OBJECT_TYPES: dict[str, list[str]] = {}
for _otype, _label in _OBJECT_TYPE_LABELS.items():
    _MODULE_TO_OBJECT_TYPES.setdefault(_label, []).append(_otype)

# 对象可跳转的前端相对路径（只收 App.tsx 里真实存在的路由；需要 id 的模板要求 object_id 在场）。
_OBJECT_LINKS: dict[str, str] = {
    "defect": "/defects/{id}",
    "functional_case": "/functional/cases/{id}",
    "ui_case": "/ui/cases/{id}",
    "adb_case": "/adb/cases/{id}",
    "testplan": "/plans/{id}",
    "scenario": "/scene/{id}",
    "review": "/reviews/{id}",
    "report": "/reports/{id}",
    "env": "/environments",
    "file": "/files",
    "version": "/project-versions",
    "performance": "/performance-cases",
    "user_group": "/user-groups",
    "project": "/projects",
}


def _derive_action(action: str) -> tuple[str | None, str | None]:
    """按 action 前缀派生 (object_type, 模块中文名)；认不出返回 (None, None)。"""
    for pfx, otype, label in _ACTION_PREFIXES:
        if action.startswith(pfx):
            return otype, label
    return None, None


async def record(
    db: AsyncSession,
    *,
    user_id: str | None,
    entry: str,
    action: str,
    target: str | None = None,
    ok: bool = True,
    diff: dict[str, Any] | None = None,
    ip: str | None = None,
    workspace_id: str | None = None,
    project_id: str | None = None,
    object_type: str | None = None,
    object_id: str | None = None,
    object_name: str | None = None,
    module: str | None = None,
    title: str | None = None,
    changes: dict[str, Any] | list[Any] | None = None,
    request: dict[str, Any] | None = None,
) -> AuditLog:
    # 从 diff 里提取结构化保留键（不破坏调用方原有 produced/error 形状）。
    clean_diff = diff
    meta: dict[str, Any] = {
        "workspace_id": workspace_id, "project_id": project_id,
        "object_type": object_type, "object_id": object_id,
        "object_name": object_name, "module": module, "title": title,
        "changes": changes, "request": request,
    }
    if isinstance(diff, dict):
        copy = dict(diff)
        for key in _RESERVED_DIFF_KEYS:
            if key in copy:
                val = copy.pop(key)
                if meta.get(key) is None:
                    meta[key] = val
        clean_diff = copy if copy else None
    # 作用域回填：target 命中 project 表 → 自动带出 project_id/workspace_id（不写进 diff）。
    if target and (meta["project_id"] is None or meta["workspace_id"] is None):
        prow = (await db.execute(select(_PROJECT_T.c.id, _PROJECT_T.c.workspace_id).where(
            _PROJECT_T.c.id == target))).first()
        if prow is not None:
            if meta["project_id"] is None:
                meta["project_id"] = prow[0]
            if meta["workspace_id"] is None:
                meta["workspace_id"] = prow[1]
    otype, label = _derive_action(action)
    if meta["object_type"] is None:
        meta["object_type"] = otype
    if meta["module"] is None:
        meta["module"] = label
    row = AuditLog(
        ts=datetime.now(UTC), user_id=user_id, entry=entry, action=action,
        target=target, ok=ok, diff=clean_diff, ip=ip,
        workspace_id=meta["workspace_id"], project_id=meta["project_id"],
        object_type=meta["object_type"],
        object_id=str(meta["object_id"]) if meta["object_id"] is not None else None,
        object_name=meta["object_name"], module=meta["module"], title=meta["title"],
        changes=meta["changes"], request=meta["request"],
    )
    db.add(row)
    return row


async def record_project_log(
    db: AsyncSession, *, user_id: str | None, project_id: str, action: str,
    target: str | None = None, ok: bool = True, entry: str = "http",
    object_type: str | None = None, object_id: str | None = None,
    object_name: str | None = None, module: str | None = None,
    title: str | None = None, changes: dict[str, Any] | list[Any] | None = None,
    request: dict[str, Any] | None = None,
    diff: dict[str, Any] | None = None,
) -> AuditLog:
    """项目级日志写入通道（0130）：业务模块在既有写路径后补一条结构化项目日志时用它。

    复用同一条 audit_log 写入（不建第二套日志表）；`project_id` 必给，`target` 省略时
    落 project_id（保持「project 作用域行 target=project_id」的旧读口径一致）。
    """
    return await record(
        db, user_id=user_id, entry=entry, action=action, target=target or project_id,
        ok=ok, diff=diff, workspace_id=None, project_id=project_id,
        object_type=object_type, object_id=object_id, object_name=object_name,
        module=module, title=title, changes=changes, request=request,
    )


# —————————————————————————— 查询面（T16） ——————————————————————————
# 契约 1：audit 不 import iam → user_name 用表名 join（与 execution 同手法）。
# 展示时区（§3.4-6）：正身在 shared/daywindow.py，此处同值重述——audit 只用常量、
# 不用那套窗口算术，为一行常量的 import 不值得牵一条依赖边。同值由测试钉住。
DISPLAY_TZ = ZoneInfo("Asia/Shanghai")

# D246：审计日志页高级搜索（D47-a 三件套铺到设置页「审计」Tab）。白名单只收表格里
# 看得见的标量列：时间 / 操作人 / 入口 / 动作 / 目标 / 结果。
# - `diff` 是 before/after 快照 JSON，比较它没有稳定语义；`id` 是定位键；
#   `user_id` 不单列——操作人已经在表里以姓名展示，且按 id 筛是给机器用的口径
#   （快捷筛选仍保留 user_id 参数，那是既有行为，不在白名单里重复一份）。
# - `target` 在项目级列表里恒等于 project_id（写入口统一口径），但仍然是人看得懂的
#   对象标识，保留为可筛列。
AUDIT_LIST_FILTER = ListViewFilter(
    view_type="audit",
    label="审计日志",
    fields={
        "ts": FieldDecl(AuditLog.ts, "time", "时间", nullable=False),
        "user_name": FieldDecl(_APP_USER.c.name, "text", "操作人"),
        "entry": FieldDecl(AuditLog.entry, "enum", "入口", nullable=False),
        "action": FieldDecl(AuditLog.action, "text", "动作", nullable=False),
        "target": FieldDecl(AuditLog.target, "text", "目标"),
        "ok": FieldDecl(AuditLog.ok, "bool", "结果", nullable=False),
    },
)
register(AUDIT_LIST_FILTER)


def _day_start_utc(d: date) -> datetime:
    """Shanghai 日历日 00:00 → 库内 naive UTC（口径同 workbench.window_start_utc：
    先落 Shanghai 日历、归零、再回 UTC——顺序反了会把东八区 00:00~08:00 划给前一天）。"""
    local = datetime.combine(d, datetime.min.time(), tzinfo=DISPLAY_TZ)
    return local.astimezone(UTC).replace(tzinfo=None)


def _parse_bound(value: str | None, *, end: bool) -> tuple[datetime, bool] | None:
    """区间端点 → (库内 naive UTC, 是否开区间)。空 → None（不设这一侧边界）。

    - 纯日期 YYYY-MM-DD（前端 RangePicker 的主形状）：Shanghai 日历日边界。
      end=False → 当日 00:00 含；end=True → **次日** 00:00 不含（「到某天」画一整天，
      MySQL DATETIME 秒级，减 1 微秒会撞上边界，用开区间最干净）。
    - 完整 ISO（手搓/API 兜底）：aware 按其自身偏移；naive 视为 Shanghai 本地
      （这就是「与 workbench 窗口同尺」的含义：用户手里的钟是东八区）。
      end=True 含到该时刻本身。
    - 认不出 → bad_request 400：静默忽略筛选条件 = 假装查了整段历史。
    """
    if not value:
        return None
    s = value.strip()
    if len(s) == 10:
        try:
            d = date.fromisoformat(s)
        except ValueError as e:
            raise ApiError("bad_request", "时间筛选格式应为 YYYY-MM-DD 或 ISO 8601", 400, {"value": value}) from e
        return (_day_start_utc(d + timedelta(days=1)) if end else _day_start_utc(d), end)
    try:
        dt = datetime.fromisoformat(s)
    except ValueError as e:
        raise ApiError("bad_request", "时间筛选格式应为 YYYY-MM-DD 或 ISO 8601", 400, {"value": value}) from e
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=DISPLAY_TZ)
    return (dt.astimezone(UTC).replace(tzinfo=None), False)


class _AuditQueryIn(BaseModel):
    """三级日志查询共用的筛选面（0130）。空 filter/未传字段 = 不加该条件。"""

    # D246：高级搜索条件（JSON 串，形状同 shared/filters.py）；空/缺省 = 全量。
    filter: str | None = None
    entry: str | None = Field(default=None, pattern="^(http|agent|schedule)$")
    action: str | None = Field(default=None, max_length=128)
    user_id: str | None = None
    ok: bool | None = None
    # 1E T7（§11.4.27）：时间区间筛选。纯日期 YYYY-MM-DD = Shanghai 日历日边界；
    # 完整 ISO：aware 按其偏移，naive 视为 Shanghai 本地（展示口径 §3.4-6 的同一把尺）。
    ts_from: str | None = Field(default=None, max_length=40)
    ts_to: str | None = Field(default=None, max_length=40)
    # 0130：对象类型/对象 id/模块/关键字（系统日志页级联筛选）。
    object_type: str | None = Field(default=None, max_length=64)
    object_id: str | None = Field(default=None, max_length=64)
    module: str | None = Field(default=None, max_length=64)
    keyword: str | None = Field(default=None, max_length=128)
    cursor: str | None = None
    size: int = Field(default=20, ge=1, le=200)


class AuditListIn(_AuditQueryIn):
    project_id: str | None = None


class AuditSystemListIn(_AuditQueryIn):
    workspace_id: str | None = None
    # 故意不叫 project_id：系统级日志筛选是管理员治理口，不是项目作用域口（R157）。
    target_project_id: str | None = None


class AuditWorkspaceListIn(_AuditQueryIn):
    workspace_id: str
    target_project_id: str | None = None


class AuditProjectListIn(_AuditQueryIn):
    project_id: str


class AuditMetaIn(BaseModel):
    pass


class AuditOut(BaseModel):
    id: str
    ts: str | None = None
    user_id: str | None = None
    user_name: str | None = None
    entry: str
    action: str
    target: str | None = None
    ok: bool
    diff: dict[str, Any] | None = None
    # 0130：作用域/对象/详情（老字段语义不变，只增不删）。
    ip: str | None = None
    workspace_id: str | None = None
    workspace_name: str | None = None
    project_id: str | None = None
    project_name: str | None = None
    object_type: str | None = None
    object_id: str | None = None
    object_name: str | None = None
    module: str | None = None
    title: str | None = None
    changes: dict[str, Any] | list[Any] | None = None
    request: dict[str, Any] | None = None
    object_link: str | None = None


def _base_stmt():
    return (
        select(AuditLog, _APP_USER.c.name)
        .outerjoin(_APP_USER, AuditLog.user_id == cast(_APP_USER.c.id, String(36)))
    )


def _object_type_cond(object_type: str):
    """object_type 过滤：命中新列，或（存量行 null）按该类型的 action 前缀匹配。"""
    prefixes = _OBJECT_TYPE_PREFIXES.get(object_type, [])
    conds = [AuditLog.object_type == object_type]
    if prefixes:
        conds.append(and_(
            AuditLog.object_type.is_(None),
            or_(*[AuditLog.action.like(p + "%") for p in prefixes]),
        ))
    return or_(*conds)


def _module_cond(module: str):
    """module 过滤：命中新列，或（存量行 null）按该模块对应对象类型的 action 前缀匹配。"""
    types = _MODULE_TO_OBJECT_TYPES.get(module, [])
    prefixes = [p for t in types for p in _OBJECT_TYPE_PREFIXES.get(t, [])]
    conds = [AuditLog.module == module]
    if prefixes:
        conds.append(and_(
            AuditLog.module.is_(None),
            or_(*[AuditLog.action.like(p + "%") for p in prefixes]),
        ))
    return or_(*conds)


def _apply_common_filters(stmt, payload: _AuditQueryIn):
    lo = _parse_bound(payload.ts_from, end=False)
    hi = _parse_bound(payload.ts_to, end=True)
    if lo is not None:
        stmt = stmt.where(AuditLog.ts >= lo[0])
    if hi is not None:
        stmt = stmt.where(AuditLog.ts < hi[0] if hi[1] else AuditLog.ts <= hi[0])
    if payload.entry:
        stmt = stmt.where(AuditLog.entry == payload.entry)
    if payload.action:
        stmt = stmt.where(AuditLog.action == payload.action)
    if payload.user_id:
        stmt = stmt.where(AuditLog.user_id == payload.user_id)
    if payload.ok is not None:
        stmt = stmt.where(AuditLog.ok.is_(payload.ok))
    if payload.object_type:
        stmt = stmt.where(_object_type_cond(payload.object_type))
    if payload.object_id:
        stmt = stmt.where(AuditLog.object_id == payload.object_id)
    if payload.module:
        stmt = stmt.where(_module_cond(payload.module))
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()
        stmt = stmt.where(or_(
            AuditLog.action.contains(kw, autoescape=True),
            AuditLog.target.contains(kw, autoescape=True),
            AuditLog.object_name.contains(kw, autoescape=True),
            AuditLog.object_id.contains(kw, autoescape=True),
            AuditLog.title.contains(kw, autoescape=True),
            AuditLog.module.contains(kw, autoescape=True),
        ))
    # D246：条件进 SQL，且始终叠加在作用域之后（只收窄不扩权）；
    # 写在 order_by / 分页之前，游标页与总数口径同一条。
    return stmt.where(AUDIT_LIST_FILTER.parse(payload.filter))


def _project_scope_cond(project_id: str):
    """项目作用域行：新列 project_id 命中，或存量行 project_id IS NULL 且 target=project_id。"""
    return or_(
        AuditLog.project_id == project_id,
        and_(AuditLog.project_id.is_(None), AuditLog.target == project_id),
    )


def _project_ids_of_workspace(workspace_id: str):
    return select(_PROJECT_T.c.id).where(_PROJECT_T.c.workspace_id == workspace_id)


def _workspace_scope_cond(workspace_id: str):
    proj_ids = _project_ids_of_workspace(workspace_id)
    return or_(
        AuditLog.workspace_id == workspace_id,
        AuditLog.project_id.in_(proj_ids),
        and_(AuditLog.project_id.is_(None), AuditLog.target.in_(proj_ids)),
    )


async def _paginate_rows(db: AsyncSession, stmt, payload: _AuditQueryIn) -> list[tuple[AuditLog, str | None]]:
    stmt = stmt.order_by(AuditLog.ts.desc(), AuditLog.id.desc())
    page = await paginate_desc(
        db, stmt, key_cols=[AuditLog.ts, AuditLog.id],
        row_key=lambda row: [row[0].ts.isoformat(), row[0].id],
        decode_key=lambda parts: [datetime.fromisoformat(str(parts[0])), str(parts[1])],
        cursor=payload.cursor, size=payload.size,
    )
    return page


def _object_link(object_type: str | None, object_id: str | None) -> str | None:
    if not object_type:
        return None
    tpl = _OBJECT_LINKS.get(object_type)
    if not tpl:
        return None
    if "{id}" in tpl:
        return tpl.format(id=object_id) if object_id else None
    return tpl


async def _enrich(db: AsyncSession, rows: list) -> list[AuditOut]:
    """批量补齐项目/工作空间名称与对象类型/模块/链接（不做 N+1 与不写库）。"""
    cand_ids: set[str] = set()
    for a, _n in rows:
        if a.project_id:
            cand_ids.add(a.project_id)
        elif a.target:
            cand_ids.add(a.target)
    proj_map: dict[str, tuple[str, str | None]] = {}
    if cand_ids:
        for pid, pname, pws in (await db.execute(select(
                _PROJECT_T.c.id, _PROJECT_T.c.name, _PROJECT_T.c.workspace_id).where(
                _PROJECT_T.c.id.in_(list(cand_ids))))).all():
            proj_map[pid] = (pname, pws)
    ws_ids: set[str] = {a.workspace_id for a, _n in rows if a.workspace_id}
    for _pname, pws in proj_map.values():
        if pws:
            ws_ids.add(pws)
    ws_names: dict[str, str] = {}
    if ws_ids:
        for wid, wname in (await db.execute(select(
                _WORKSPACE_T.c.id, _WORKSPACE_T.c.name).where(
                _WORKSPACE_T.c.id.in_(list(ws_ids))))).all():
            ws_names[wid] = wname
    out: list[AuditOut] = []
    for a, uname in rows:
        otype = a.object_type or _derive_action(a.action)[0]
        module = a.module or _derive_action(a.action)[1] or _OBJECT_TYPE_LABELS.get(otype or "")
        pid = a.project_id or (a.target if a.target in proj_map else None)
        pname, pws = proj_map.get(pid, (None, None)) if pid else (None, None)
        wid = a.workspace_id or pws
        out.append(AuditOut(
            id=a.id, ts=a.ts.isoformat() if a.ts else None, user_id=a.user_id,
            user_name=uname, entry=a.entry, action=a.action, target=a.target,
            ok=a.ok, diff=a.diff, ip=a.ip, workspace_id=wid,
            workspace_name=ws_names.get(wid or "") if wid else None,
            project_id=pid, project_name=pname, object_type=otype,
            object_id=a.object_id, object_name=a.object_name, module=module,
            title=a.title, changes=a.changes, request=a.request,
            object_link=_object_link(otype, a.object_id),
        ))
    return out


async def _page_out(db: AsyncSession, stmt, payload: _AuditQueryIn) -> Page:
    page = await _paginate_rows(db, stmt, payload)
    items = await _enrich(db, page.items)
    return Page(items=items, next_cursor=page.next_cursor)


async def _project_row(db: AsyncSession, project_id: str) -> tuple[str, str | None] | None:
    row = (await db.execute(select(
        _PROJECT_T.c.name, _PROJECT_T.c.workspace_id).where(
        _PROJECT_T.c.id == project_id))).first()
    return (row[0], row[1]) if row is not None else None


async def _workspace_exists(db: AsyncSession, workspace_id: str) -> bool:
    return (await db.execute(select(_WORKSPACE_T.c.id).where(
        _WORKSPACE_T.c.id == workspace_id))).first() is not None


async def _can_view_workspace_logs(db: AsyncSession, ctx, workspace_id: str) -> bool:
    """系统管理员 / 该空间成员 / 持 system:workspace:audit:read 的工作空间组组员。"""
    if ctx.is_system_admin:
        return True
    m = (await db.execute(select(_WORKSPACE_MEMBER_T.c.role_code).where(
        _WORKSPACE_MEMBER_T.c.workspace_id == workspace_id,
        _WORKSPACE_MEMBER_T.c.user_id == ctx.user_id))).first()
    if m is not None:
        return True
    perms_rows = (await db.execute(
        select(_USER_GROUP_T.c.perms)
        .join(_USER_GROUP_MEMBER_T, _USER_GROUP_MEMBER_T.c.group_id == _USER_GROUP_T.c.id)
        .where(_USER_GROUP_T.c.type == "WORKSPACE",
               _USER_GROUP_T.c.scope_id == workspace_id,
               _USER_GROUP_MEMBER_T.c.user_id == ctx.user_id)
    )).scalars().all()
    for perms in perms_rows:
        if isinstance(perms, list) and _WORKSPACE_AUDIT_PERM in perms:
            return True
    return False


# ══════════ 系统级旧口（保持 D23 硬门不变）══════════
@service(
    perm="system:audit:read", effect="read", name="audit_list",
    description="查询审计日志（入口 http/agent/schedule + 动作 + 成败 + 时间区间筛选；最新在前）",
    http={"method": "GET", "path": "/audit", "tags": ["system"]},
    # D29（1E T7）：审计是业主核查 Pilot 的镜子，不该出现在 Pilot 自己的工具面里。
    tool=False, resident=False,
)
async def audit_list(payload: AuditListIn, ctx) -> ServiceResult:
    """审计只读口：业主在此核查人与 Pilot 各自做了什么（§11.4.27、§11.4.37）。"""
    # D23 硬门（1E T7）：审计只给系统管理员。perm 位本身已挡住（项目角色的 `*:read`
    # 被 _project_scoped 的 -system:* 显式拒绝），这一行是把判定从「权限集合恰好
    # 不含」升级成「身份必须是系统管理员」——角色模板可编辑，glob/位集合会漂移，
    # 身份检查不会。
    if not ctx.is_system_admin:
        raise ApiError("insufficient_permission", "审计日志仅系统管理员可查", 403,
                       {"perm": "system:audit:read"})
    if payload.project_id:
        await ensure_project_access(ctx, payload.project_id)
    ctx.require("system:audit:read")
    assert ctx.db is not None
    stmt = _base_stmt()
    if payload.project_id:
        # target 就是 project_id（写入口统一以项目为对象落审计，见 core.service._http_audit）；
        # 0130 起新行 project_id 列也有值，两者口径取并集（存量行仍落在 target 上）。
        stmt = stmt.where(_project_scope_cond(payload.project_id))
    stmt = _apply_common_filters(stmt, payload)
    return await _page_out(ctx.db, stmt, payload)


# ══════════ 0130：系统 / 工作空间 / 项目三级作用域日志 ══════════
@service(
    perm="system:audit:read", effect="read", name="audit_system_list",
    description="系统级操作日志（仅系统管理员；可按工作空间/项目/对象类型/模块/关键字/时间筛）",
    http={"method": "GET", "path": "/audit/system", "tags": ["system"]},
    tool=False, resident=False,
)
async def audit_system_list(payload: AuditSystemListIn, ctx) -> ServiceResult:
    if not ctx.is_system_admin:
        raise ApiError("insufficient_permission", "系统级操作日志仅系统管理员可查", 403,
                       {"perm": "system:audit:read"})
    ctx.require("system:audit:read")
    assert ctx.db is not None
    db = ctx.db
    stmt = _base_stmt()
    if payload.workspace_id:
        if not await _workspace_exists(db, payload.workspace_id):
            raise ApiError("not_found", "工作空间不存在", 404,
                           {"workspace_id": payload.workspace_id})
        stmt = stmt.where(_workspace_scope_cond(payload.workspace_id))
    if payload.target_project_id:
        if await _project_row(db, payload.target_project_id) is None:
            raise ApiError("not_found", "项目不存在", 404,
                           {"project_id": payload.target_project_id})
        stmt = stmt.where(_project_scope_cond(payload.target_project_id))
    stmt = _apply_common_filters(stmt, payload)
    return await _page_out(db, stmt, payload)


@service(
    perm="system:workspace:audit:read", effect="read", name="audit_workspace_list",
    description="工作空间级操作日志（系统管理员/空间成员/持 audit:read 的组员；可按项目/对象/模块筛）",
    http={"method": "GET", "path": "/audit/workspace", "tags": ["system"]},
    tool=False, dynamic_perm=True, resident=False,
)
async def audit_workspace_list(payload: AuditWorkspaceListIn, ctx) -> ServiceResult:
    assert ctx.db is not None
    db = ctx.db
    if not await _workspace_exists(db, payload.workspace_id):
        raise ApiError("forbidden", "无此工作空间权限", 403)
    if not await _can_view_workspace_logs(db, ctx, payload.workspace_id):
        raise ApiError("insufficient_permission", "缺少权限：" + _WORKSPACE_AUDIT_PERM, 403,
                       {"perm": _WORKSPACE_AUDIT_PERM})
    stmt = _base_stmt().where(_workspace_scope_cond(payload.workspace_id))
    if payload.target_project_id:
        proj = await _project_row(db, payload.target_project_id)
        if proj is None or proj[1] != payload.workspace_id:
            raise ApiError("forbidden", "无此工作空间权限", 403)
        stmt = stmt.where(_project_scope_cond(payload.target_project_id))
    stmt = _apply_common_filters(stmt, payload)
    return await _page_out(db, stmt, payload)


@service(
    perm="project:audit:read", effect="read", name="audit_project_list",
    description="项目级操作日志（项目成员可读；仅本项目行；可按对象/模块/关键字/时间筛）",
    http={"method": "GET", "path": "/audit/project", "tags": ["iam"]},
    tool=False, resident=False,
)
async def audit_project_list(payload: AuditProjectListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:audit:read")
    assert ctx.db is not None
    stmt = _base_stmt().where(_project_scope_cond(payload.project_id))
    stmt = _apply_common_filters(stmt, payload)
    return await _page_out(ctx.db, stmt, payload)


@service(
    perm="system:audit:read", effect="read", name="audit_meta",
    description="操作日志筛选词表（入口/对象类型/模块；任何登录用户可取，非业务数据）",
    http={"method": "GET", "path": "/audit/meta", "tags": ["system"]},
    tool=False, dynamic_perm=True, resident=False,
)
async def audit_meta(payload: AuditMetaIn, ctx) -> dict:
    assert ctx.db is not None
    return {
        "entries": [
            {"value": "http", "label": "Web 请求"},
            {"value": "agent", "label": "智能助手"},
            {"value": "schedule", "label": "定时任务"},
        ],
        "object_types": [
            {"value": t, "label": _OBJECT_TYPE_LABELS[t]}
            for t in sorted(_OBJECT_TYPE_LABELS)
        ],
        "modules": [{"value": label, "label": label}
                    for label in sorted(set(_OBJECT_TYPE_LABELS.values()))],
    }
