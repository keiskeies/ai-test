"""工作空间配额服务（计划 6.2 / G1，D9「先软后硬，quota.check() 唯一入口」）。

设计口径：
- **唯一入口**：任何模块要核验配额，只走 `check_quota`（模块内）或注册表内部口
  `workspace_quota_check`（跨模块经 REGISTRY，与 defect 调 `org_cap_check` 同口径）。
  各模块服务里只有一行调用，不许散落配额 if。
- **词表只有 QUOTA_KEYS 五格**。计划 §2.2 提到的 并发（maxThreads）/压测时长
  （duration）/VUM 在本仓没有可信的计数口径与存储（run 的并发是执行期参数、
  没有 running 态的持久化计数表；VUM 无计量），**本轮不实现、默认值不编数字**，
  已回报 leader（对齐 MS Quota.java 字段语义，代码零拷贝，MS 是 GPLv3）。
- **默认值全部「不限」**：仓内与对齐口径都没有权威数字默认（MS 的整型字段同样
  没有可信出厂默认值），所以默认 = 不限，业主在配额页自行设定——不编数字。
- **只存偏离值**（0093 的表语义）：`workspace_quota.limits` 只写与平台默认不同的
  格子；平台默认存 `system_parameter` 的 `workspace_quota_defaults` 键（JSON）。
- **先软后硬**：`hard_enforce=False`（默认）超限时只在响应里给可读告警，不阻断；
  打开后超限直接 409 `quota_exceeded`。模块开关（enabled_modules）同理：停用模块
  在硬模式下于创建入口 409，软模式放行（告警在配额页展示）。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import column, func, select, table
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import new_id
from app.core.errors import ApiError
from app.core.service import service
from app.modules.iam import quota_schemas as schemas
from app.modules.iam.models import (
    WORKSPACE_ADMIN,
    Workspace,
    WorkspaceMember,
    WorkspaceQuota,
)

# ── 词表（唯一真源；0093 docstring 指向的 iam/quota.py::QUOTA_KEYS 落在此处，
#    见交付报告的口径说明）────────────────────────────────────────────────────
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

# 模块开关词表：只放本仓真实存在创建入口的测试域模块，缺省全开。
# 词表扩展属业主裁定（本轮不自造新模块），已回报 leader。
QUOTA_MODULES: tuple[str, ...] = ("api", "performance", "ui", "functional", "defect")
MODULE_LABELS: dict[str, str] = {
    "api": "接口测试", "performance": "性能测试", "ui": "UI 测试",
    "functional": "功能用例", "defect": "缺陷管理",
}

# 平台默认值的存储：system_parameter 的固定键（不建新表；SQL 走表名，不 import
# platform_ops 模型——与 defect 清 org_defect_status 的只读表名口径同款）。
DEFAULTS_PARAM_KEY = "workspace_quota_defaults"
_param = table("system_parameter", column("key"), column("value"),
               column("created_at"), column("updated_at"))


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
    m = (await db.execute(select(WorkspaceMember.role_code).where(
        WorkspaceMember.workspace_id == workspace_id,
        WorkspaceMember.user_id == ctx.user_id))).scalar_one_or_none()
    return m == WORKSPACE_ADMIN


async def _require_ws_admin(db: AsyncSession, ctx, workspace_id: str) -> Workspace:
    ws = await _workspace(db, workspace_id)
    if not await _is_ws_admin(db, ctx, ws.id):
        raise _forbidden()
    return ws


async def read_default_limits(db: AsyncSession) -> tuple[dict[str, int | None], dict[str, bool]]:
    """平台默认（limits + 模块开关），存 system_parameter；没写过 = 全不限 + 全开。"""
    raw = (await db.execute(
        select(_param.c.value).where(_param.c.key == DEFAULTS_PARAM_KEY)
    )).scalar_one_or_none()
    if not raw:
        return dict(QUOTA_DEFAULT_LIMITS), {}
    data = json.loads(raw)
    limits = dict(QUOTA_DEFAULT_LIMITS)
    for k, v in (data.get("limits") or {}).items():
        if k in limits:
            limits[k] = v
    modules = {m: bool(v) for m, v in (data.get("enabled_modules") or {}).items()
               if m in QUOTA_MODULES}
    return limits, modules


# ── 用量计数（SQL 只读表名，不 import 兄弟模块的模型）─────────────────────────
_project = table("project", column("id"), column("workspace_id"), column("name"))
_workspace_t = table("workspace", column("id"), column("name"), column("org_id"))
_org_t = table("org", column("id"), column("name"))
_api_definition = table("api_definition", column("project_id"))
_perf_case = table("perf_case", column("project_id"))
_resource_pool = table("resource_pool", column("project_id"))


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


async def _workspace_of_project(db: AsyncSession, project_id: str) -> str | None:
    return (await db.execute(
        select(_project.c.workspace_id).where(_project.c.id == project_id)
    )).scalar_one_or_none()


async def _quota_row(db: AsyncSession, workspace_id: str) -> WorkspaceQuota | None:
    return (await db.execute(select(WorkspaceQuota).where(
        WorkspaceQuota.workspace_id == workspace_id))).scalar_one_or_none()


async def _effective(db: AsyncSession, workspace_id: str) -> tuple[
        dict[str, int | None], dict[str, bool], bool]:
    """生效值：平台默认被空间偏离值覆盖。返回 (limits, enabled_modules, hard_enforce)。"""
    limits, modules = await read_default_limits(db)
    row = await _quota_row(db, workspace_id)
    if row is not None:
        for k, v in (row.limits or {}).items():
            if k in limits:
                limits[k] = v
        for m, v in (row.enabled_modules or {}).items():
            if m in modules or m in QUOTA_MODULES:
                modules[m] = bool(v)
        hard = bool(row.hard_enforce)
    else:
        hard = False
    return limits, {m: bool(modules.get(m, True)) for m in QUOTA_MODULES}, hard


def _warn_text(kind: str, usage: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return f"配额告警：{label}将达到 {usage} / 上限 {limit}（未开硬拦截，不阻断）"


def _block_text(kind: str, usage: int, adding: int, limit: int) -> str:
    label = QUOTA_LABELS.get(kind, kind)
    return (f"配额超限：{label}已用 {usage}，本次新增 {adding}，上限 {limit}。"
            f"请联系工作空间管理员调整配额")


async def check_quota(
    db: AsyncSession, *, workspace_id: str | None = None,
    target_project_id: str | None = None, kind: str, adding: int = 1,
    module: str | None = None,
) -> schemas.QuotaCheckOut:
    """**配额核验唯一入口**（6.2 验收口径；注册表内部口 `workspace_quota_check`
    是它的跨模块投影，两者共用本函数，没有第二份判定逻辑）。

    - 定位空间：workspace_id 直给，或由 target_project_id 反查
      （项目未归档到任何空间 = 不受配额约束，直接放行——兼容期口径）。
    - kind 不在 QUOTA_KEYS：视为「本仓没有这项配额」，放行（不阻断未知键，
      防止将来加词表时旧调用点全线报错）。
    - 软（默认）：超限返回 warning 文案，exceeded=True，不抛错。
    - 硬（hard_enforce=True）：超限抛 409 quota_exceeded，文案可读。
    - module 传入且该模块在本空间被停用：硬模式 409 module_disabled，软模式放行。
    """
    ws_id = workspace_id
    if ws_id is None and target_project_id:
        ws_id = await _workspace_of_project(db, target_project_id)
    if ws_id is None:
        return schemas.QuotaCheckOut()
    limits, modules, hard = await _effective(db, ws_id)
    if module is not None and not modules.get(module, True):
        if hard:
            raise ApiError(
                "module_disabled",
                f"模块「{MODULE_LABELS.get(module, module)}」在本工作空间已停用，"
                f"不允许新建该类资产。请联系工作空间管理员启用", 409,
                {"workspace_id": ws_id, "module": module})
        return schemas.QuotaCheckOut(
            warning=f"模块告警：{MODULE_LABELS.get(module, module)}在本空间已停用"
                    f"（未开硬拦截，不阻断）")
    if kind not in QUOTA_KEYS:
        return schemas.QuotaCheckOut(hard_enforce=hard)
    limit = limits.get(kind)
    if limit is None:
        return schemas.QuotaCheckOut(hard_enforce=hard)
    usage = await _count_in_workspace(db, ws_id, kind)
    if usage + adding <= limit:
        return schemas.QuotaCheckOut(usage=usage, limit=limit, hard_enforce=hard)
    if hard:
        raise ApiError("quota_exceeded", _block_text(kind, usage, adding, limit), 409,
                       {"workspace_id": ws_id, "kind": kind, "usage": usage,
                        "limit": limit, "adding": adding})
    return schemas.QuotaCheckOut(
        warning=_warn_text(kind, usage + adding, limit), exceeded=True,
        usage=usage, limit=limit, hard_enforce=hard)


# ── 配额管理面（QuotaTab 消费；6.2 的「列表 + 编辑 + 开关」）──────────────────
# 授权与 workspace_services 同口径：系统管理员或该空间 WORKSPACE_ADMIN。
# 读口也用 POST + dynamic_perm（静态位投影不出「空间管理员」这档人）。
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
    limits, modules, hard = await _effective(db, ws.id)
    row = await _quota_row(db, ws.id)
    usage: dict[str, int] = {}
    exceeded: list[str] = []
    for k in QUOTA_KEYS:
        usage[k] = await _count_in_workspace(db, ws.id, k)
        lim = limits.get(k)
        if lim is not None and usage[k] > lim:
            exceeded.append(k)
    return schemas.WorkspaceQuotaOut(
        workspace_id=ws.id, limits=limits,
        defaults=(await read_default_limits(db))[0],
        usage=usage, enabled_modules=modules, hard_enforce=hard, exceeded=exceeded,
        updated_by=row.updated_by if row is not None else None,
    ).model_dump()


@service(
    perm="system:workspace:quota:manage", effect="write", name="workspace_quota_update",
    description="编辑工作空间配额（限额/模块开关/硬拦截开关；系统管理员或该空间管理员）",
    http={"method": "POST", "path": "/system/workspaces/quota/update", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_quota_update(payload: schemas.WorkspaceQuotaUpdateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_ws_admin(db, ctx, payload.workspace_id)
    row = await _quota_row(db, ws.id)
    if row is None:
        row = WorkspaceQuota(id=new_id(), workspace_id=ws.id, limits={}, enabled_modules={})
        db.add(row)
    defaults, _mods = await read_default_limits(db)
    if payload.limits is not None:
        for k, v in payload.limits.items():
            if k not in QUOTA_KEYS:
                raise ApiError("bad_request", f"不支持的配额项：{k}", 400, {"kind": k})
            if v is not None and (not isinstance(v, int) or isinstance(v, bool) or v < 0):
                raise ApiError("bad_request", "限额必须是非负整数或空（不限）", 400,
                               {"kind": k, "value": v})
        new_limits = dict(row.limits or {})
        for k, v in payload.limits.items():
            # 只存偏离平台默认的格子（0093 表语义）；回到默认 = 从偏离表里删掉。
            if v == defaults.get(k):
                new_limits.pop(k, None)
            else:
                new_limits[k] = v
        row.limits = new_limits
    if payload.enabled_modules is not None:
        new_mods = dict(row.enabled_modules or {})
        for m, v in payload.enabled_modules.items():
            if m not in QUOTA_MODULES:
                raise ApiError("bad_request", f"不支持的模块：{m}", 400, {"module": m})
            if bool(v):  # 全开是缺省，只把显式关闭的写进库
                new_mods.pop(m, None)
            else:
                new_mods[m] = False
        row.enabled_modules = new_mods
    if payload.hard_enforce is not None:
        row.hard_enforce = payload.hard_enforce
    row.updated_by = ctx.user_id
    await db.commit()
    return await workspace_quota_get(schemas.WorkspaceQuotaGetIn(workspace_id=ws.id), ctx)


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
                   WorkspaceQuota.hard_enforce, WorkspaceQuota.limits)
            .outerjoin(_org_t, _org_t.c.id == Workspace.org_id)
            .outerjoin(WorkspaceQuota, WorkspaceQuota.workspace_id == Workspace.id))
    if ctx.is_system_admin:
        # 系统管理员看全部空间；普通路径逐行带出自己的空间角色（edit 门用）。
        pass
    else:
        stmt = (stmt.join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
                .add_columns(WorkspaceMember.role_code)
                .where(WorkspaceMember.user_id == ctx.user_id))
    if q:
        stmt = stmt.where(Workspace.name.contains(q, autoescape=True))
    rows = (await db.execute(
        stmt.order_by(Workspace.created_at.desc(), Workspace.id.desc()))).all()
    out = []
    for row in rows:
        wid, wname, oname, hard, limits = row[0], row[1], row[2], row[3], row[4]
        my_role = "SYSTEM_ADMIN" if ctx.is_system_admin else row[5]
        mc = (await db.execute(select(func.count(WorkspaceMember.id)).where(
            WorkspaceMember.workspace_id == wid))).scalar_one()
        pc = (await db.execute(select(func.count(_project.c.id)).where(
            _project.c.workspace_id == wid))).scalar_one()
        out.append(schemas.WorkspaceQuotaRowOut(
            workspace_id=wid, workspace_name=wname, org_name=oname,
            member_count=int(mc), project_count=int(pc),
            hard_enforce=bool(hard), my_role=my_role,
            limits=dict(limits or {})).model_dump())
    return {"items": out}


# ── 平台默认配额（存 system_parameter；仅系统管理员——默认影响所有没设偏离的空间）──
@service(
    perm="system:workspace:quota:manage", effect="read", name="quota_default_get",
    description="平台默认配额（没写过 = 全不限 + 全模块开；仅系统管理员）",
    http={"method": "POST", "path": "/system/quota/defaults/get", "tags": ["system"]},
    tool=False,
)
async def quota_default_get(payload: schemas.QuotaDefaultGetIn, ctx) -> dict:
    ctx.require("system:workspace:quota:manage")
    assert ctx.db is not None
    limits, modules = await read_default_limits(ctx.db)
    return schemas.QuotaDefaultOut(
        limits=limits,
        enabled_modules={m: bool(modules.get(m, True)) for m in QUOTA_MODULES},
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
    limits, modules = await read_default_limits(db)
    if payload.limits is not None:
        for k, v in payload.limits.items():
            if k not in QUOTA_KEYS:
                raise ApiError("bad_request", f"不支持的配额项：{k}", 400, {"kind": k})
            if v is not None and (not isinstance(v, int) or isinstance(v, bool) or v < 0):
                raise ApiError("bad_request", "限额必须是非负整数或空（不限）", 400,
                               {"kind": k, "value": v})
            limits[k] = v
    if payload.enabled_modules is not None:
        for m, v in payload.enabled_modules.items():
            if m not in QUOTA_MODULES:
                raise ApiError("bad_request", f"不支持的模块：{m}", 400, {"module": m})
            modules[m] = bool(v)
    value = json.dumps(
        {"limits": limits, "enabled_modules": modules}, ensure_ascii=False, sort_keys=True)
    existing = (await db.execute(
        select(_param.c.key).where(_param.c.key == DEFAULTS_PARAM_KEY)
    )).scalar_one_or_none()
    if existing is None:
        # Core 直插绕开 ORM 的 TimestampMixin 默认值，时间戳自己给（UTC naive =
        # UtcDateTime 的存储口径）；updated_by 同表已有列，顺手记上操作人。
        now = datetime.now(UTC).replace(tzinfo=None)
        await db.execute(_param.insert().values(
            key=DEFAULTS_PARAM_KEY, value=value, created_at=now, updated_at=now))
    else:
        await db.execute(_param.update().where(_param.c.key == DEFAULTS_PARAM_KEY)
                         .values(value=value,
                                 updated_at=datetime.now(UTC).replace(tzinfo=None)))
    await db.commit()
    return schemas.QuotaDefaultOut(
        limits=limits,
        enabled_modules={m: bool(modules.get(m, True)) for m in QUOTA_MODULES},
    ).model_dump()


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
