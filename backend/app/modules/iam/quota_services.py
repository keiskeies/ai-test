"""工作空间 / 项目配额服务（计划 6.2 / G1 + 0130 对齐 MS Quota.java）。

设计口径：
- **唯一入口**：任何模块要核验配额，只走 `check_quota`（模块内）或注册表内部口
  `workspace_quota_check`（跨模块经 REGISTRY，与 defect 调 `org_cap_check` 同口径）。
  各模块服务里只有一行调用，不许散落配额 if。
- **计数格词表 QUOTA_KEYS 五格**（member/project/api/performance/resource_pool），默认全
  「不限」（None）——不编数字。0130 补齐的并发（max_threads）/压测时长（duration）/
  VUM（vum_total/vum_used）是**配置上限**（对齐 MS Quota.java），不属计数格词表。
- **模块开关词表对齐 MS**：workstation/track/api/ui/performance/report，缺省全开，
  只存显式 False；旧词（functional/defect）按别名映射到 track 读，避免存量行失声。
- **默认值全部「不限」**：仓内与对齐口径都没有权威数字默认（MS 整数配额同样无可信出厂
  默认值），所以默认 = 不限，业主在配额页自行设定。
- **只存偏离值**（0093 的表语义）：`workspace_quota.limits` 只写与平台默认不同的格子；
  平台默认存 `system_parameter` 的 `workspace_quota_defaults` 键（JSON，0130 起同键
  还带 max_threads/duration/vum_total/resource_pool 四项扩展）。
- **先软后硬**：`hard_enforce=False`（默认）超限只在响应里给可读告警，不阻断；打开后
  超限 409 `quota_exceeded`、停用模块 409 `module_disabled`。
- **项目配额（0130）**：一枚项目最多一行 `project_quota`；`use_default=true` 时生效值来自
  该工作空间的 `project_quota_default`；无行 = 不受项目级配额约束（只受空间配额约束）。
  项目配额与项目默认配额由系统管理员或项目所属空间管理员管理（`target_project_id` 定位，
  不是项目成员制）。VUM 总量上限 99999999.00（MS QuotaManagementService 校验原文，注释依据）。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import column, func, select, table
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import new_id
from app.core.errors import ApiError
from app.core.service import service
from app.modules.iam import quota_schemas as schemas
from app.modules.iam.access import workspace_caps, workspace_role
from app.modules.iam.models import (
    WORKSPACE_ADMIN,
    Project,
    ProjectMember,
    ProjectQuota,
    ProjectQuotaDefault,
    Workspace,
    WorkspaceMember,
    WorkspaceQuota,
)

# ── 词表（唯一真源；0093 docstring 指向的 iam/quota.py::QUOTA_KEYS 落在此处）──
# 键名对齐 MS Quota.java 的字段语义（api/performance/member/project/resourcePool）。
QUOTA_KEYS: tuple[str, ...] = (
    "member", "project", "api", "performance", "resource_pool",
)
QUOTA_LABELS: dict[str, str] = {
    "member": "成员数", "project": "项目数", "api": "接口数",
    "performance": "性能用例数", "resource_pool": "资源池数",
}
# 默认 = 不限（None）。依据：本仓没有权威出厂数字，MS 整型字段同样无可信默认值；
# 编造数字会把「没设过配额」伪装成「限额就是它」，违反诚实口径。业主在页面设定。
QUOTA_DEFAULT_LIMITS: dict[str, int | None] = {k: None for k in QUOTA_KEYS}

# 模块开关词表（0130 对齐 MS MsModule/MxWorkspaceQuota 的六个模块，缺省全开）。
QUOTA_MODULES: tuple[str, ...] = (
    "workstation", "track", "api", "ui", "performance", "report",
)
MODULE_LABELS: dict[str, str] = {
    "workstation": "工作台", "track": "测试跟踪", "api": "接口测试",
    "ui": "UI 测试", "performance": "性能测试", "report": "报表统计",
}
# 存量/旧调用名 → 新模块词表：旧 enabled_modules 里写过的 functional/defect 归入测试跟踪。
LEGACY_MODULE_ALIASES: dict[str, str] = {"functional": "track", "defect": "track"}

# MS QuotaManagementService.saveQuota 的 VUM 总量硬上限（"总vum数量不能超过99999999！"）。
VUM_TOTAL_MAX = 99999999.0

# 平台默认值的存储：system_parameter 的固定键（不建新表；SQL 走表名，不 import
# platform_ops 模型——与 defect 清 org_defect_status 的只读表名口径同款）。
DEFAULTS_PARAM_KEY = "workspace_quota_defaults"
_param = table("system_parameter", column("key"), column("value"),
               column("created_at"), column("updated_at"))
# 计数用的只读表名（不 import 兄弟模块的模型）。
_project = table("project", column("id"), column("workspace_id"), column("name"))
_workspace_t = table("workspace", column("id"), column("name"), column("org_id"))
_org_t = table("org", column("id"), column("name"))
_api_definition = table("api_definition", column("project_id"))
_perf_case = table("perf_case", column("project_id"))
_resource_pool = table("resource_pool", column("project_id"))
# 项目配额命中判定用的表名（resource_pool 已在上面）。
_project_t = _project


def _normalize_module(name: str) -> str:
    return LEGACY_MODULE_ALIASES.get(name, name)


def _forbidden() -> ApiError:
    return ApiError("forbidden", "无此工作空间权限", 403)


async def _workspace(db: AsyncSession, workspace_id: str) -> Workspace:
    ws = (await db.execute(
        select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    if ws is None:
        raise _forbidden()
    return ws


async def _is_ws_admin(db: AsyncSession, ctx, workspace_id: str) -> bool:
    if ctx.is_system_admin:
        return True
    role = await workspace_role(db, workspace_id, ctx.user_id)
    if role == WORKSPACE_ADMIN:
        return True
    caps = await workspace_caps(db, ctx, workspace_id) or set()
    return "system:workspace:quota:manage" in caps


async def _require_ws_admin(db: AsyncSession, ctx, workspace_id: str) -> Workspace:
    ws = await _workspace(db, workspace_id)
    if not await _is_ws_admin(db, ctx, ws.id):
        raise _forbidden()
    return ws


# ── 字段校验 ────────────────────────────────────────────────────────────────
def _bad(msg: str, details: dict[str, Any] | None = None) -> ApiError:
    return ApiError("bad_request", msg, 400, details or {})


def _check_nonneg_int(name: str, v: Any) -> int | None:
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        raise _bad(name + " 必须是非负整数或空", {name: v})
    return v


def _check_vum(name: str, v: Any) -> float | None:
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
        raise _bad(name + " 必须是非负数或空", {name: v})
    if float(v) > VUM_TOTAL_MAX:
        raise _bad(name + " 不能超过 " + str(int(VUM_TOTAL_MAX)), {name: v})
    return float(v)


def _split_pools(raw: Any) -> list[str]:
    if not raw or not isinstance(raw, str):
        return []
    return [p.strip() for p in raw.split(",") if p.strip()]


def _join_pools(v: list[str] | None) -> str | None:
    if v is None:
        return None
    if len(v) > 200:
        raise _bad("资源池绑定数量不能超过 200")
    out: list[str] = []
    for item in v:
        if not isinstance(item, str) or not item.strip():
            raise _bad("资源池标识必须是非空字符串", {"resource_pool": v})
        item = item.strip()
        if len(item) > 128:
            raise _bad("资源池标识长度不能超过 128", {"resource_pool": item})
        if item not in out:
            out.append(item)
    return ",".join(out) if out else None


def _validate_limits(limits: dict[str, Any]) -> None:
    for k, v in limits.items():
        if k not in QUOTA_KEYS:
            raise _bad(f"不支持的配额项：{k}", {"kind": k})
        if v is not None and (not isinstance(v, int) or isinstance(v, bool) or v < 0):
            raise _bad("限额必须是非负整数或空（不限）", {"kind": k, "value": v})


def _validate_modules(mods: dict[str, Any]) -> None:
    for m in mods:
        if _normalize_module(m) not in QUOTA_MODULES:
            raise _bad(f"不支持的模块：{m}", {"module": m})


def _store_modules(cur: dict[str, Any], incoming: dict[str, bool]) -> dict[str, Any]:
    """模块开关只存显式关闭的项（缺省全开），键统一成新词表。"""
    out = dict(cur or {})
    for m, v in incoming.items():
        nm = _normalize_module(m)
        if bool(v):
            out.pop(nm, None)
        else:
            out[nm] = False
    return out


# ── 平台默认（system_parameter JSON） ────────────────────────────────────────
def _default_from_json(data: dict[str, Any]) -> dict[str, Any]:
    limits = dict(QUOTA_DEFAULT_LIMITS)
    for k, v in (data.get("limits") or {}).items():
        if k in limits:
            limits[k] = v
    modules: dict[str, bool] = {}
    for m, v in (data.get("enabled_modules") or {}).items():
        nm = _normalize_module(m)
        if nm in QUOTA_MODULES:
            modules[nm] = bool(v)
    return {
        "limits": limits,
        "enabled_modules": modules,
        "max_threads": data.get("max_threads"),
        "duration": data.get("duration"),
        "vum_total": data.get("vum_total"),
        "resource_pool": _split_pools(data.get("resource_pool")
                                      if isinstance(data.get("resource_pool"), str)
                                      else ",".join(data.get("resource_pool") or [])),
    }


async def read_default_config(db: AsyncSession) -> dict[str, Any]:
    """平台默认（limits + 模块开关 + 并发/时长/VUM/资源池），存 system_parameter。"""
    raw = (await db.execute(
        select(_param.c.value).where(_param.c.key == DEFAULTS_PARAM_KEY)
    )).scalar_one_or_none()
    if not raw:
        return _default_from_json({})
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        data = {}
    return _default_from_json(data if isinstance(data, dict) else {})


async def read_default_limits(db: AsyncSession) -> tuple[dict[str, int | None], dict[str, bool]]:
    """兼容包装：返回 (limits, enabled_modules 偏离表)。"""
    cfg = await read_default_config(db)
    return cfg["limits"], cfg["enabled_modules"]


def _full_modules(mods: dict[str, bool]) -> dict[str, bool]:
    return {m: bool(mods.get(m, True)) for m in QUOTA_MODULES}


def _extra_view(cfg: dict[str, Any]) -> dict[str, Any]:
    return {
        "max_threads": cfg.get("max_threads"),
        "duration": cfg.get("duration"),
        "vum_total": cfg.get("vum_total"),
        "resource_pool": list(cfg.get("resource_pool") or []),
    }


# ── 用量计数（SQL 只读表名，不 import 兄弟模块的模型）─────────────────────────
async def _count_in_workspace(db: AsyncSession, ws_id: str, kind: str) -> int:
    """本空间某一计数格的当前用量。计数口径 = 空间名下项目内的全部行（兼容期：
    不按项目成员过滤——配额是治理口径，不是数据可见性口径）。"""
    if kind == "member":
        n = (await db.execute(select(func.count(WorkspaceMember.id)).where(
            WorkspaceMember.workspace_id == ws_id))).scalar_one()
        return int(n)
    if kind == "project":
        n = (await db.execute(select(func.count(_project.c.id)).where(
            _project.c.workspace_id == ws_id))).scalar_one()
        return int(n)
    src = {
        "api": _api_definition, "performance": _perf_case, "resource_pool": _resource_pool,
    }.get(kind)
    if src is None:
        raise ApiError("bad_request", f"不支持的配额项：{kind}", 400, {"kind": kind})
    n = (await db.execute(
        select(func.count()).select_from(src).join(
            _project, _project.c.id == src.c.project_id
        ).where(_project.c.workspace_id == ws_id)
    )).scalar_one()
    return int(n)


async def _count_in_project(db: AsyncSession, project_id: str, kind: str) -> int:
    """项目级用量：只数本项目内的行（对齐 MS 按项目维度核验）。"""
    if kind == "project":
        return 1
    if kind == "member":
        n = (await db.execute(select(func.count(ProjectMember.id)).where(
            ProjectMember.project_id == project_id))).scalar_one()
        return int(n)
    src = {
        "api": _api_definition, "performance": _perf_case, "resource_pool": _resource_pool,
    }.get(kind)
    if src is None:
        raise ApiError("bad_request", f"不支持的配额项：{kind}", 400, {"kind": kind})
    n = (await db.execute(select(func.count()).select_from(src).where(
        src.c.project_id == project_id))).scalar_one()
    return int(n)


async def _workspace_of_project(db: AsyncSession, project_id: str) -> str | None:
    return (await db.execute(
        select(_project.c.workspace_id).where(_project.c.id == project_id)
    )).scalar_one_or_none()


async def _project_once(db: AsyncSession, project_id: str) -> Project | None:
    return (await db.execute(select(Project).where(Project.id == project_id))).scalar_one_or_none()


async def _quota_row(db: AsyncSession, workspace_id: str) -> WorkspaceQuota | None:
    return (await db.execute(select(WorkspaceQuota).where(
        WorkspaceQuota.workspace_id == workspace_id))).scalar_one_or_none()


async def _project_quota_row(db: AsyncSession, project_id: str) -> ProjectQuota | None:
    return (await db.execute(select(ProjectQuota).where(
        ProjectQuota.project_id == project_id))).scalar_one_or_none()


async def _project_default_row(db: AsyncSession, workspace_id: str) -> ProjectQuotaDefault | None:
    return (await db.execute(select(ProjectQuotaDefault).where(
        ProjectQuotaDefault.workspace_id == workspace_id))).scalar_one_or_none()


async def _effective(db: AsyncSession, workspace_id: str) -> dict[str, Any]:
    """生效值：平台默认被空间偏离值覆盖（use_default=True 时直接用平台默认）。"""
    defaults = await read_default_config(db)
    row = await _quota_row(db, workspace_id)
    limits = dict(defaults["limits"])
    modules = dict(defaults["enabled_modules"])
    extras = _extra_view(defaults)
    use_default = bool(row.use_default) if row is not None else False
    if row is not None and not use_default:
        for k, v in (row.limits or {}).items():
            if k in limits:
                limits[k] = v
        for m, v in (row.enabled_modules or {}).items():
            nm = _normalize_module(m)
            if nm in QUOTA_MODULES:
                modules[nm] = bool(v)
        if row.max_threads is not None:
            extras["max_threads"] = row.max_threads
        if row.duration is not None:
            extras["duration"] = row.duration
        if row.vum_total is not None:
            extras["vum_total"] = row.vum_total
        if row.resource_pool is not None:
            extras["resource_pool"] = _split_pools(row.resource_pool)
    hard = bool(row.hard_enforce) if row is not None else False
    return {
        "limits": limits,
        "modules": _full_modules(modules),
        "hard_enforce": hard,
        "use_default": use_default,
        "vum_used": row.vum_used if row is not None else None,
        **extras,
    }


def _warn_text(kind: str, usage: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return f"配额告警：{label}将达到 {usage} / 上限 {limit}（未开硬拦截，不阻断）"


def _block_text(kind: str, usage: int, adding: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return (f"配额超限：{label}已用 {usage}，本次新增 {adding}，上限 {limit}。"
            f"请联系工作空间管理员调整配额")


def _warn_text_project(kind: str, usage: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return f"项目配额告警：{label}将达到 {usage} / 上限 {limit}（未开硬拦截，不阻断）"


def _block_text_project(kind: str, usage: int, adding: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return (f"项目配额超限：{label}已用 {usage}，本次新增 {adding}，上限 {limit}。"
            f"请联系工作空间管理员调整项目配额")


def _module_warn(module: str, scope: str) -> str:
    return (f"模块告警：{MODULE_LABELS.get(module, module)}在{scope}已停用"
            f"（未开硬拦截，不阻断）")


def _module_block(module: str, scope: str, details: dict[str, Any]) -> ApiError:
    return ApiError(
        "module_disabled",
        f"模块「{MODULE_LABELS.get(module, module)}」在{scope}已停用，"
        f"不允许新建该类资产。请联系工作空间管理员启用", 409, details)


async def _check_project_scope(
    db: AsyncSession, project_id: str, kind: str, adding: int,
    module: str | None, hard: bool,
) -> tuple[list[str], bool, int | None, int | None]:
    """项目级配额核验（仅当项目存在配额行）：返回 (告警列表, 是否超限, usage, limit)。"""
    row = await _project_quota_row(db, project_id)
    if row is None:
        return [], False, None, None
    ws_id = await _workspace_of_project(db, project_id)
    default_out = _project_default_out(await _project_default_row(db, ws_id)) if ws_id else _empty_project_default()
    if bool(row.use_default):
        limits = default_out["limits"]
        modules = default_out["enabled_modules"]
    else:
        limits = dict(QUOTA_DEFAULT_LIMITS)
        for k, v in (row.limits or {}).items():
            if k in limits:
                limits[k] = v
        modules = _full_modules({_normalize_module(m): bool(v)
                                 for m, v in (row.enabled_modules or {}).items()})
    warnings: list[str] = []
    if module is not None and module in QUOTA_MODULES and not modules.get(module, True):
        if hard:
            raise _module_block(module, "项目配额中",
                                {"project_id": project_id, "module": module})
        warnings.append(_module_warn(module, "项目配额中"))
    if kind not in QUOTA_KEYS:
        return warnings, False, None, None
    limit = limits.get(kind)
    if limit is None:
        return warnings, False, None, None
    usage = await _count_in_project(db, project_id, kind)
    if usage + adding <= limit:
        return warnings, False, usage, limit
    if hard:
        raise ApiError("quota_exceeded", _block_text_project(kind, usage, adding, limit), 409,
                       {"project_id": project_id, "kind": kind, "usage": usage,
                        "limit": limit, "adding": adding, "scope": "project"})
    warnings.append(_warn_text_project(kind, usage + adding, limit))
    return warnings, True, usage, limit


async def check_quota(
    db: AsyncSession, *, workspace_id: str | None = None,
    target_project_id: str | None = None, kind: str, adding: int = 1,
    module: str | None = None,
) -> schemas.QuotaCheckOut:
    """**配额核验唯一入口**（6.2 验收口径；注册表内部口 `workspace_quota_check`
    是它的跨模块投影，两者共用本函数，没有第二份判定逻辑）。

    - 定位空间：workspace_id 直给，或由 target_project_id 反查
      （项目未归档到任何空间 = 不受配额约束，直接放行——兼容期口径）。
    - kind 不在 QUOTA_KEYS：视为「本仓没有这项配额」，放行。
    - 软（默认）：超限返回 warning 文案，exceeded=True，不抛错。
    - 硬（hard_enforce=True）：超限抛 409 quota_exceeded，文案可读。
    - module 传入且该模块在该空间/项目被停用：硬模式 409 module_disabled，软模式告警。
    - 0130：若 target_project_id 对应项目存在项目配额行，再叠一层项目级核验
      （项目配额优先于空间口径单独判定，任一命中即可阻断/告警）。
    """
    ws_id = workspace_id
    if ws_id is None and target_project_id:
        ws_id = await _workspace_of_project(db, target_project_id)
    if ws_id is None:
        return schemas.QuotaCheckOut()
    eff = await _effective(db, ws_id)
    modules = eff["modules"]
    hard = eff["hard_enforce"]
    mod = _normalize_module(module) if module else None
    warnings: list[str] = []
    exceeded = False
    usage_out: int | None = None
    limit_out: int | None = None
    if module is not None and mod in QUOTA_MODULES and not modules.get(mod, True):
        if hard:
            raise _module_block(mod, "本工作空间",
                                {"workspace_id": ws_id, "module": module})
        warnings.append(_module_warn(mod, "本空间"))
    if kind in QUOTA_KEYS:
        limit = eff["limits"].get(kind)
        if limit is not None:
            usage = await _count_in_workspace(db, ws_id, kind)
            usage_out, limit_out = usage, limit
            if usage + adding > limit:
                if hard:
                    raise ApiError("quota_exceeded", _block_text(kind, usage, adding, limit),
                                   409, {"workspace_id": ws_id, "kind": kind, "usage": usage,
                                         "limit": limit, "adding": adding})
                warnings.append(_warn_text(kind, usage + adding, limit))
                exceeded = True
    if target_project_id:
        p_warns, p_exc, p_usage, p_limit = await _check_project_scope(
            db, target_project_id, kind, adding, mod, hard)
        for w in p_warns:
            if w not in warnings:
                warnings.append(w)
        if p_exc:
            exceeded = True
            if usage_out is None:
                usage_out, limit_out = p_usage, p_limit
    return schemas.QuotaCheckOut(
        warning="；".join(warnings) if warnings else None, exceeded=exceeded,
        usage=usage_out, limit=limit_out, hard_enforce=hard)


# ── 平台默认配额（存 system_parameter；仅系统管理员）────────────────────────
@service(
    perm="system:workspace:quota:manage", effect="read", name="quota_default_get",
    description="平台默认配额（没写过 = 全不限 + 全模块开；仅系统管理员）",
    http={"method": "POST", "path": "/system/quota/defaults/get", "tags": ["system"]},
    tool=False,
)
async def quota_default_get(payload: schemas.QuotaDefaultGetIn, ctx) -> dict:
    ctx.require("system:workspace:quota:manage")
    assert ctx.db is not None
    cfg = await read_default_config(ctx.db)
    return schemas.QuotaDefaultOut(
        limits=cfg["limits"], enabled_modules=_full_modules(cfg["enabled_modules"]),
        max_threads=cfg["max_threads"], duration=cfg["duration"],
        vum_total=cfg["vum_total"], resource_pool=cfg["resource_pool"],
    ).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="quota_default_update",
    description="改平台默认配额（仅系统管理员；只影响没有空间偏离值的格子）",
    http={"method": "POST", "path": "/system/quota/defaults/update", "tags": ["system"]},
    tool=False,
)
async def quota_default_update(payload: schemas.QuotaDefaultUpdateIn, ctx) -> dict:
    ctx.require("system:workspace:quota:manage")
    assert ctx.db is not None
    db = ctx.db
    cfg = await read_default_config(db)
    limits = dict(cfg["limits"])
    modules = dict(cfg["enabled_modules"])
    if payload.limits is not None:
        _validate_limits(payload.limits)
        limits.update(payload.limits)
    if payload.enabled_modules is not None:
        _validate_modules(payload.enabled_modules)
        for m, v in payload.enabled_modules.items():
            modules[_normalize_module(m)] = bool(v)
    # HTTP 包装层把 body 过一遍 dict(model) 再 validate，model_fields_set 恒含全字段：
    # 一律按值判定，None = 不改（resource_pool=[] 表示清空绑定）。
    extras = _extra_view(cfg)
    if payload.max_threads is not None:
        extras["max_threads"] = _check_nonneg_int("max_threads", payload.max_threads)
    if payload.duration is not None:
        extras["duration"] = _check_nonneg_int("duration", payload.duration)
    if payload.vum_total is not None:
        extras["vum_total"] = _check_vum("vum_total", payload.vum_total)
    if payload.resource_pool is not None:
        extras["resource_pool"] = _split_pools(_join_pools(payload.resource_pool))
    # enabled_modules 只存显式关闭的项（缺省全开）：把刚合并后的全量状态折成偏离表。
    stored_modules = {m: v for m, v in modules.items() if not v}
    value = json.dumps({
        "limits": limits, "enabled_modules": stored_modules,
        "max_threads": extras["max_threads"], "duration": extras["duration"],
        "vum_total": extras["vum_total"], "resource_pool": ",".join(extras["resource_pool"]),
    }, ensure_ascii=False, sort_keys=True)
    existing = (await db.execute(
        select(_param.c.key).where(_param.c.key == DEFAULTS_PARAM_KEY)
    )).scalar_one_or_none()
    if existing is None:
        now = datetime.now(UTC).replace(tzinfo=None)
        await db.execute(_param.insert().values(
            key=DEFAULTS_PARAM_KEY, value=value, created_at=now, updated_at=now))
    else:
        await db.execute(_param.update().where(_param.c.key == DEFAULTS_PARAM_KEY)
                         .values(value=value,
                                 updated_at=datetime.now(UTC).replace(tzinfo=None)))
    await db.commit()
    return schemas.QuotaDefaultOut(
        limits=limits, enabled_modules=_full_modules(modules),
        max_threads=extras["max_threads"], duration=extras["duration"],
        vum_total=extras["vum_total"], resource_pool=extras["resource_pool"],
    ).model_dump()


# ── 工作空间配额管理面（QuotaTab 消费；6.2 的「列表 + 编辑 + 开关」）──────────
@service(
    perm="system:workspace:quota:manage", effect="read", name="workspace_quota_get",
    description="工作空间配额详情（生效值 + 用量 + 超限清单；系统管理员或该空间管理员）",
    http={"method": "POST", "path": "/system/workspaces/quota/get", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_get(payload: schemas.WorkspaceQuotaGetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    eff = await _effective(db, ws.id)
    row = await _quota_row(db, ws.id)
    defaults = await read_default_config(db)
    usage: dict[str, int] = {}
    exceeded: list[str] = []
    for k in QUOTA_KEYS:
        usage[k] = await _count_in_workspace(db, ws.id, k)
        lim = eff["limits"].get(k)
        if lim is not None and usage[k] > lim:
            exceeded.append(k)
    return schemas.WorkspaceQuotaOut(
        workspace_id=ws.id, limits=eff["limits"],
        defaults=defaults["limits"],
        usage=usage, enabled_modules=eff["modules"], hard_enforce=eff["hard_enforce"],
        exceeded=exceeded,
        updated_by=row.updated_by if row is not None else None,
        max_threads=eff["max_threads"], duration=eff["duration"],
        vum_total=eff["vum_total"], vum_used=eff["vum_used"],
        use_default=eff["use_default"], resource_pool=eff["resource_pool"],
        defaults_extra=_extra_view(defaults),
    ).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="workspace_quota_update",
    description="编辑工作空间配额（限额/模块开关/硬拦截/并发/时长/VUM/资源池；系统管理员或该空间管理员）",
    http={"method": "POST", "path": "/system/workspaces/quota/update", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_update(payload: schemas.WorkspaceQuotaUpdateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    row = await _quota_row(db, ws.id)
    if row is None:
        row = WorkspaceQuota(id=new_id(), workspace_id=ws.id, limits={}, enabled_modules={},
                             use_default=False)
        db.add(row)
    defaults = await read_default_config(db)
    if payload.limits is not None:
        _validate_limits(payload.limits)
        new_limits = dict(row.limits or {})
        for k, v in payload.limits.items():
            # 只存偏离平台默认的格子（0093 表语义）；回到默认 = 从偏离表里删掉。
            if v == defaults["limits"].get(k):
                new_limits.pop(k, None)
            else:
                new_limits[k] = v
        row.limits = new_limits
    if payload.enabled_modules is not None:
        _validate_modules(payload.enabled_modules)
        row.enabled_modules = _store_modules(row.enabled_modules or {}, payload.enabled_modules)
    if payload.hard_enforce is not None:
        row.hard_enforce = payload.hard_enforce
    # 按值判定（HTTP 包装下 model_fields_set 恒含全字段）：None = 不改；
    # resource_pool=[] 清空绑定；limits 字典里某格给 null 表示该格回落到不限。
    touched_extra = False
    if payload.max_threads is not None:
        row.max_threads = _check_nonneg_int("max_threads", payload.max_threads)
        touched_extra = True
    if payload.duration is not None:
        row.duration = _check_nonneg_int("duration", payload.duration)
        touched_extra = True
    new_vum_total = (_check_vum("vum_total", payload.vum_total)
                     if payload.vum_total is not None else row.vum_total)
    new_vum_used = (_check_vum("vum_used", payload.vum_used)
                    if payload.vum_used is not None else row.vum_used)
    if new_vum_total is not None and new_vum_used is not None and new_vum_used > new_vum_total:
        raise _bad("VUM 已用量不能大于 VUM 总量",
                   {"vum_total": new_vum_total, "vum_used": new_vum_used})
    if payload.vum_total is not None:
        row.vum_total = new_vum_total
        touched_extra = True
    if payload.vum_used is not None:
        row.vum_used = new_vum_used
    if payload.resource_pool is not None:
        row.resource_pool = _join_pools(payload.resource_pool)
        touched_extra = True
    if payload.use_default is not None:
        row.use_default = bool(payload.use_default)
        if payload.use_default:
            # 使用平台默认：清偏离（保留 vum_used 与硬拦截开关——MS deleteQuota 同口径）。
            row.limits = {}
            row.enabled_modules = {}
            row.max_threads = None
            row.duration = None
            row.vum_total = None
            row.resource_pool = None
    elif touched_extra:
        row.use_default = False
    elif row.use_default is None:
        row.use_default = False
    row.updated_by = ctx.user_id
    await db.commit()
    return await workspace_quota_get(schemas.WorkspaceQuotaGetIn(workspace_id=ws.id), ctx)


@service(
    perm="system:workspace:quota:manage", effect="write", name="workspace_quota_reset",
    description="工作空间配额恢复默认（清偏离与扩展项，保留 vum_used 与硬拦截开关）",
    http={"method": "POST", "path": "/system/workspaces/quota/reset", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_reset(payload: schemas.WorkspaceQuotaResetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    row = await _quota_row(db, ws.id)
    if row is None:
        row = WorkspaceQuota(id=new_id(), workspace_id=ws.id, limits={}, enabled_modules={})
        db.add(row)
    row.use_default = True
    row.limits = {}
    row.enabled_modules = {}
    row.max_threads = None
    row.duration = None
    row.vum_total = None
    row.resource_pool = None
    row.updated_by = ctx.user_id
    await db.commit()
    return await workspace_quota_get(schemas.WorkspaceQuotaGetIn(workspace_id=ws.id), ctx)


@service(
    perm="system:workspace:quota:manage", effect="destructive", name="workspace_quota_delete",
    description="删除工作空间配额配置（按 MS 语义保留 vum_used 并回落使用默认）",
    http={"method": "POST", "path": "/system/workspaces/quota/delete", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_delete(payload: schemas.WorkspaceQuotaDeleteIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    row = await _quota_row(db, ws.id)
    if row is not None:
        kept_vum_used = row.vum_used
        await db.delete(row)
        await db.commit()
        if kept_vum_used is not None:
            # MS deleteQuota：保留 vumUsed 重新插一行 useDefault=true（已用 VUM 是历史事实）。
            db.add(WorkspaceQuota(
                id=new_id(), workspace_id=ws.id, limits={}, enabled_modules={},
                hard_enforce=False, use_default=True, vum_used=kept_vum_used,
                updated_by=ctx.user_id))
            await db.commit()
    return {"ok": True}


@service(
    perm="system:workspace:quota:manage", effect="read", name="workspace_quota_list",
    description="配额概览列表（系统管理员看全部空间；空间管理员看自己的空间）",
    http={"method": "POST", "path": "/system/workspaces/quota/query", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_list(payload: schemas.WorkspaceQuotaListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    q = payload.q.strip()
    stmt = (select(Workspace.id, Workspace.name, _org_t.c.name,
                   WorkspaceQuota.hard_enforce, WorkspaceQuota.limits,
                   WorkspaceQuota.max_threads, WorkspaceQuota.duration,
                   WorkspaceQuota.vum_total, WorkspaceQuota.vum_used,
                   WorkspaceQuota.use_default, WorkspaceQuota.resource_pool)
            .outerjoin(_org_t, _org_t.c.id == Workspace.org_id)
            .outerjoin(WorkspaceQuota, WorkspaceQuota.workspace_id == Workspace.id))
    if ctx.is_system_admin:
        pass
    else:
        stmt = (stmt.join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
                .add_columns(WorkspaceMember.role_code)
                .where(WorkspaceMember.user_id == ctx.user_id))
    if q:
        stmt = stmt.where(Workspace.name.contains(q, autoescape=True))
    rows = (await db.execute(
        stmt.order_by(Workspace.created_at.desc(), Workspace.id.desc()))).all()
    defaults = await read_default_config(db)
    out = []
    for row in rows:
        wid, wname, oname, hard, limits = row[0], row[1], row[2], row[3], row[4]
        mx, dur, vt, vu, use_def, pool = (row[5], row[6], row[7], row[8],
                                          bool(row[9]) if row[9] is not None else False, row[10])
        my_role = "SYSTEM_ADMIN" if ctx.is_system_admin else row[11]
        mc = (await db.execute(select(func.count(WorkspaceMember.id)).where(
            WorkspaceMember.workspace_id == wid))).scalar_one()
        pc = (await db.execute(select(func.count(_project.c.id)).where(
            _project.c.workspace_id == wid))).scalar_one()
        out.append(schemas.WorkspaceQuotaRowOut(
            workspace_id=wid, workspace_name=wname, org_name=oname,
            member_count=int(mc), project_count=int(pc),
            hard_enforce=bool(hard), my_role=my_role,
            limits=dict(limits or {}),
            max_threads=mx if (mx is not None and not use_def) else defaults["max_threads"],
            duration=dur if (dur is not None and not use_def) else defaults["duration"],
            vum_total=vt if (vt is not None and not use_def) else defaults["vum_total"],
            vum_used=vu if vu is not None else None,
            use_default=use_def,
            resource_pool=(_split_pools(pool) if (pool is not None and not use_def)
                           else list(defaults["resource_pool"])),
        ).model_dump())
    return {"items": out}


# ── 项目配额 / 项目默认配额（0130，对齐 MS MxProjectQuota）──────────────────
def _empty_project_default() -> dict[str, Any]:
    return {
        "limits": dict(QUOTA_DEFAULT_LIMITS),
        "enabled_modules": {m: True for m in QUOTA_MODULES},
        "max_threads": None, "duration": None, "vum_total": None, "resource_pool": [],
    }


def _project_default_out(row: ProjectQuotaDefault | None) -> dict[str, Any]:
    if row is None:
        return _empty_project_default()
    limits = dict(QUOTA_DEFAULT_LIMITS)
    for k, v in (row.limits or {}).items():
        if k in limits:
            limits[k] = v
    mods: dict[str, bool] = {}
    for m, v in (row.enabled_modules or {}).items():
        nm = _normalize_module(m)
        if nm in QUOTA_MODULES:
            mods[nm] = bool(v)
    return {
        "limits": limits,
        "enabled_modules": _full_modules(mods),
        "max_threads": row.max_threads, "duration": row.duration,
        "vum_total": row.vum_total, "resource_pool": _split_pools(row.resource_pool),
    }


async def _project_for_quota(db: AsyncSession, ctx, target_project_id: str) -> tuple[Project, Workspace | None]:
    """定位项目并校验管理授权：系统管理员，或项目所属工作空间的管理员/持 quota:manage cap。"""
    proj = await _project_once(db, target_project_id)
    if proj is None or proj.deleted_at is not None:
        raise ApiError("not_found", "项目不存在", 404, {"project_id": target_project_id})
    if ctx.is_system_admin:
        return proj, None
    if proj.workspace_id is None:
        raise _forbidden()
    ws = await _workspace(db, proj.workspace_id)
    role = await workspace_role(db, ws.id, ctx.user_id)
    caps = await workspace_caps(db, ctx, ws.id) or set()
    if role == WORKSPACE_ADMIN or "system:workspace:quota:manage" in caps:
        return proj, ws
    raise _forbidden()


async def _project_quota_view(db: AsyncSession, proj: Project) -> schemas.ProjectQuotaOut:
    row = await _project_quota_row(db, proj.id)
    ws_id = proj.workspace_id
    default_out = (_project_default_out(await _project_default_row(db, ws_id))
                   if ws_id else _empty_project_default())
    hard = False
    if ws_id:
        hard = (await _effective(db, ws_id))["hard_enforce"]
    configured = row is not None
    use_default = True if row is None else bool(row.use_default)
    if row is None:
        limits = dict(QUOTA_DEFAULT_LIMITS)
        modules = {m: True for m in QUOTA_MODULES}
        max_threads = duration = vum_total = vum_used = None
        pools: list[str] = []
    elif use_default:
        limits = default_out["limits"]
        modules = default_out["enabled_modules"]
        max_threads = default_out["max_threads"]
        duration = default_out["duration"]
        vum_total = default_out["vum_total"]
        vum_used = row.vum_used
        pools = default_out["resource_pool"]
    else:
        limits = dict(QUOTA_DEFAULT_LIMITS)
        for k, v in (row.limits or {}).items():
            if k in limits:
                limits[k] = v
        modules = _full_modules({_normalize_module(m): bool(v)
                                 for m, v in (row.enabled_modules or {}).items()})
        max_threads, duration = row.max_threads, row.duration
        vum_total, vum_used = row.vum_total, row.vum_used
        pools = _split_pools(row.resource_pool)
    usage = {k: await _count_in_project(db, proj.id, k) for k in QUOTA_KEYS}
    exceeded = [k for k in QUOTA_KEYS if limits.get(k) is not None and usage[k] > limits[k]]
    return schemas.ProjectQuotaOut(
        project_id=proj.id, project_name=proj.name, workspace_id=ws_id,
        configured=configured, use_default=use_default, limits=limits,
        enabled_modules=modules, max_threads=max_threads, duration=duration,
        vum_total=vum_total, vum_used=vum_used, resource_pool=pools,
        hard_enforce=hard, defaults=default_out, usage=usage, exceeded=exceeded,
        updated_by=row.updated_by if row is not None else None,
        updated_at=(row.updated_at.isoformat() if row is not None and row.updated_at else None),
    )


async def _project_default_view(db: AsyncSession, workspace_id: str) -> schemas.ProjectQuotaDefaultOut:
    row = await _project_default_row(db, workspace_id)
    data = _project_default_out(row)
    return schemas.ProjectQuotaDefaultOut(
        workspace_id=workspace_id, limits=data["limits"],
        enabled_modules=data["enabled_modules"], max_threads=data["max_threads"],
        duration=data["duration"], vum_total=data["vum_total"],
        resource_pool=data["resource_pool"],
        updated_by=row.updated_by if row is not None else None,
        updated_at=(row.updated_at.isoformat() if row is not None and row.updated_at else None),
    )


@service(
    perm="system:workspace:quota:manage", effect="read", name="project_quota_get",
    description="项目配额详情（系统管理员或项目所属工作空间管理员；含项目默认与用量）",
    http={"method": "GET", "path": "/system/projects/quota", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_get(payload: schemas.ProjectQuotaGetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    proj, _ws = await _project_for_quota(db, ctx, payload.target_project_id)
    return (await _project_quota_view(db, proj)).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="project_quota_update",
    description="设置项目配额（use_default=true 时回落项目默认；仅系统管理员或所属空间管理员）",
    http={"method": "POST", "path": "/system/projects/quota/update", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_update(payload: schemas.ProjectQuotaUpdateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    proj, _ws = await _project_for_quota(db, ctx, payload.target_project_id)
    row = await _project_quota_row(db, proj.id)
    if row is None:
        row = ProjectQuota(id=new_id(), project_id=proj.id, limits={}, enabled_modules={},
                           use_default=False)
        db.add(row)
    if payload.limits is not None:
        _validate_limits(payload.limits)
        merged = dict(row.limits or {})
        for k, v in payload.limits.items():
            if v is None:
                merged.pop(k, None)
            else:
                merged[k] = v
        row.limits = merged
    if payload.enabled_modules is not None:
        _validate_modules(payload.enabled_modules)
        row.enabled_modules = _store_modules(row.enabled_modules or {}, payload.enabled_modules)
    # 按值判定（同 workspace_quota_update）：None = 不改，resource_pool=[] 清空绑定。
    touched_extra = False
    if payload.max_threads is not None:
        row.max_threads = _check_nonneg_int("max_threads", payload.max_threads)
        touched_extra = True
    if payload.duration is not None:
        row.duration = _check_nonneg_int("duration", payload.duration)
        touched_extra = True
    new_vum_total = (_check_vum("vum_total", payload.vum_total)
                     if payload.vum_total is not None else row.vum_total)
    new_vum_used = (_check_vum("vum_used", payload.vum_used)
                    if payload.vum_used is not None else row.vum_used)
    if new_vum_total is not None and new_vum_used is not None and new_vum_used > new_vum_total:
        raise _bad("VUM 已用量不能大于 VUM 总量",
                   {"vum_total": new_vum_total, "vum_used": new_vum_used})
    if payload.vum_total is not None:
        row.vum_total = new_vum_total
        touched_extra = True
    if payload.vum_used is not None:
        row.vum_used = new_vum_used
    if payload.resource_pool is not None:
        row.resource_pool = _join_pools(payload.resource_pool)
        touched_extra = True
    if payload.use_default is not None:
        row.use_default = bool(payload.use_default)
        if payload.use_default:
            # 使用项目默认：清项目自身偏离，保留 vum_used 与已用历史。
            row.limits = {}
            row.enabled_modules = {}
            row.max_threads = None
            row.duration = None
            row.vum_total = None
            row.resource_pool = None
    elif touched_extra:
        row.use_default = False
    elif row.use_default is None:
        row.use_default = False
    row.updated_by = ctx.user_id
    await db.commit()
    return (await _project_quota_view(db, proj)).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="project_quota_reset",
    description="项目配额重置为使用项目默认（保留 vum_used）",
    http={"method": "POST", "path": "/system/projects/quota/reset", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_reset(payload: schemas.ProjectQuotaResetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    proj, _ws = await _project_for_quota(db, ctx, payload.target_project_id)
    row = await _project_quota_row(db, proj.id)
    if row is None:
        row = ProjectQuota(id=new_id(), project_id=proj.id, limits={}, enabled_modules={})
        db.add(row)
    row.use_default = True
    row.limits = {}
    row.enabled_modules = {}
    row.max_threads = None
    row.duration = None
    row.vum_total = None
    row.resource_pool = None
    row.updated_by = ctx.user_id
    await db.commit()
    return (await _project_quota_view(db, proj)).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="destructive", name="project_quota_delete",
    description="删除项目配额行（按 MS 语义保留 vum_used 并留一行使用默认）",
    http={"method": "POST", "path": "/system/projects/quota/delete", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_delete(payload: schemas.ProjectQuotaDeleteIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    proj, _ws = await _project_for_quota(db, ctx, payload.target_project_id)
    row = await _project_quota_row(db, proj.id)
    if row is not None:
        kept = row.vum_used
        await db.delete(row)
        await db.commit()
        if kept is not None:
            db.add(ProjectQuota(
                id=new_id(), project_id=proj.id, limits={}, enabled_modules={},
                use_default=True, vum_used=kept, updated_by=ctx.user_id))
            await db.commit()
    return {"ok": True}


@service(
    perm="system:workspace:quota:manage", effect="read", name="project_quota_list",
    description="项目配额列表（系统管理员可按空间筛；空间管理员只看自己的空间）",
    http={"method": "GET", "path": "/system/projects/quota/list", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_list(payload: schemas.ProjectQuotaListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    q = payload.q.strip()
    stmt = (select(Project)
            .where(Project.deleted_at.is_(None))
            .order_by(Project.created_at.desc(), Project.id.desc()))
    if payload.workspace_id:
        if not ctx.is_system_admin:
            if await workspace_role(db, payload.workspace_id, ctx.user_id) is None:
                raise _forbidden()
            caps = await workspace_caps(db, ctx, payload.workspace_id) or set()
            if "system:workspace:quota:manage" not in caps:
                raise _forbidden()
        stmt = stmt.where(Project.workspace_id == payload.workspace_id)
    elif not ctx.is_system_admin:
        # 空间管理员：只看自己是成员的空间下的项目。
        ws_ids = (await db.execute(select(WorkspaceMember.workspace_id).where(
            WorkspaceMember.user_id == ctx.user_id))).scalars().all()
        stmt = stmt.where(Project.workspace_id.in_(list(ws_ids)))
    if q:
        stmt = stmt.where(Project.name.contains(q, autoescape=True))
    projects = (await db.execute(stmt)).scalars().all()
    ws_names: dict[str, str] = {}
    ws_ids_all = [p.workspace_id for p in projects if p.workspace_id]
    if ws_ids_all:
        rows = (await db.execute(select(Workspace.id, Workspace.name).where(
            Workspace.id.in_(list(set(ws_ids_all)))))).all()
        ws_names = {wid: name for wid, name in rows}
    out: list[schemas.ProjectQuotaRowOut] = []
    for p in projects:
        if payload.only_configured and await _project_quota_row(db, p.id) is None:
            continue
        view = await _project_quota_view(db, p)
        out.append(schemas.ProjectQuotaRowOut(
            project_id=p.id, project_name=p.name, workspace_id=p.workspace_id,
            workspace_name=ws_names.get(p.workspace_id or ""), configured=view.configured,
            use_default=view.use_default, limits=view.limits,
            enabled_modules=view.enabled_modules, max_threads=view.max_threads,
            duration=view.duration, vum_total=view.vum_total, vum_used=view.vum_used,
            resource_pool=view.resource_pool, hard_enforce=view.hard_enforce,
            usage=view.usage, exceeded=view.exceeded, updated_by=view.updated_by,
        ))
    return schemas.ProjectQuotaListOut(items=out).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="read", name="project_quota_default_get",
    description="工作空间的项目默认配额（系统管理员或该空间管理员）",
    http={"method": "GET", "path": "/system/projects/quota/default", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_default_get(payload: schemas.ProjectQuotaDefaultGetIn,
                                    ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    return (await _project_default_view(db, ws.id)).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="project_quota_default_update",
    description="保存工作空间的项目默认配额（系统管理员或该空间管理员）",
    http={"method": "POST", "path": "/system/projects/quota/default/update",
          "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def project_quota_default_update(payload: schemas.ProjectQuotaDefaultUpdateIn,
                                       ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    row = await _project_default_row(db, ws.id)
    if row is None:
        row = ProjectQuotaDefault(id=new_id(), workspace_id=ws.id, limits={}, enabled_modules={})
        db.add(row)
    if payload.limits is not None:
        _validate_limits(payload.limits)
        merged = dict(row.limits or {})
        for k, v in payload.limits.items():
            if v is None:
                merged.pop(k, None)
            else:
                merged[k] = v
        row.limits = merged
    if payload.enabled_modules is not None:
        _validate_modules(payload.enabled_modules)
        row.enabled_modules = _store_modules(row.enabled_modules or {}, payload.enabled_modules)
    # 按值判定（HTTP 包装下 model_fields_set 恒含全字段）：None = 不改，resource_pool=[] 清空。
    if payload.max_threads is not None:
        row.max_threads = _check_nonneg_int("max_threads", payload.max_threads)
    if payload.duration is not None:
        row.duration = _check_nonneg_int("duration", payload.duration)
    if payload.vum_total is not None:
        row.vum_total = _check_vum("vum_total", payload.vum_total)
    if payload.resource_pool is not None:
        row.resource_pool = _join_pools(payload.resource_pool)
    row.updated_by = ctx.user_id
    await db.commit()
    return (await _project_default_view(db, ws.id)).model_dump()


# ── 跨模块内部口（与 org_cap_check 同款：REGISTRY.get，不 import iam）─────────
@service(
    perm="system:workspace:read", effect="read", name="workspace_quota_check",
    description="配额核验唯一入口的注册表投影（跨模块内部口；软=告警不阻断，硬=409）",
    http={"method": "POST", "path": "/system/workspaces/quota/check", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_check(payload: schemas.QuotaCheckIn, ctx) -> dict:
    assert ctx.db is not None
    if not payload.workspace_id and not payload.target_project_id:
        raise ApiError("bad_request", "workspace_id 与 target_project_id 至少给一个", 400)
    r = await check_quota(
        ctx.db, workspace_id=payload.workspace_id,
        target_project_id=payload.target_project_id,
        kind=payload.kind, adding=payload.adding, module=payload.module,
    )
    return r.model_dump()
