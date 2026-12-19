"""环境 CRUD：金线上第一个真实 @service（HTTP 路由与 Agent 工具同源）。"""
from __future__ import annotations

import copy
import time
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel
from sqlalchemy import column, func, select, table, text

from app.core.errors import ApiError, OkOut, Page, paginate
from app.core.permissions import match_perm
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.env import advanced_config as adv
from app.modules.env import http_conditions, schemas, variables as env_variables
from app.modules.env.models import (
    Environment,
    EnvironmentGroup,
    EnvironmentGroupItem,
    GlobalConfig,
)
from app.modules.execution.core import reset_env_var_state, resolve_env_variables
from app.shared.env_scripts import check_scripts, scripts_config
from app.shared.fake_error import FAKE_ERROR_DEFAULTS, config_flags
from app.shared.object_change import ObjectChange, record_change
from app.shared.pairs import pair_problems

# 删环境前要数引用的三张表：(表名, 读该域的权限位, 给人看的域名)。
# adb_case 不在此列——§4.5 明确没有 env_id（ui_case 那个 env_id 是 §4.4 的，不同表不同契约）。
_ENV_REF_DOMAINS: tuple[tuple[str, str, str], ...] = (
    ("scenario", "scenario:read", "场景"),
    ("ui_case", "ui:case:read", "UI 用例"),
    ("schedule_task", "schedule:read", "定时任务"),
)
# 明细上限照 notify 的 REF_DETAIL_CAP（同一条 in_use 语义不该有两把尺）。
REF_DETAIL_CAP = 20


@dataclass
class EnvRef:
    """一个域对某环境的引用。表名兼作 details 的键；perm 决定明细给不给看。

    三个数是三件事，不许互相合并（notify 的 details_hidden / details_truncated 分开同尺）：
    count = 全部引用（含本项目之外的）；own = 本项目内的（明细只从这里取）；
    foreign = 本项目之外的条数（拦得住这次删除，但不在这屏点名）。
    """
    table: str
    perm: str
    label: str
    count: int
    own: int
    foreign: int
    items: list[dict[str, str]]


async def _env_refs(db, project_id: str, env_id: str) -> list[EnvRef]:
    """谁在引用这个环境，逐域一条。

    四条这里特有的口径，前三条都照 notify 删除引用检测（notify/service.py:_schedule_refs）：
    - **表名 SQL 而非 import scenario/ui_test/schedule.models**：契约 1「modules 之间只经
      service/事件总线互调」由 lint-imports 守着，env import 领域模块会直接红（R28 先例）。
    - **回收站里的行也数**：scenario/ui_case 的 status=recycled 能恢复，放过它等于给
      复活的行留一个悬空 env_id——那正是 D139 要拦的形状。
    - **run_record.env_id 故意不数**：那是出生快照（execution/services.py 落 run 时同时
      写 env_name），报告页自包含、不靠环境行活着。把它算进来的后果是「任何跑过的环境
      永远删不掉」，那是比 D139 更糟的可用性倒退。
    - **count 数全域，明细只列本项目**：跨项目的引用行今天经 API 就造得出来——
      scenario_update 落 env_id 前不校验归属（scenario/services.py 的 `s.env_id = payload.env_id`
      只跟着 payload 走，ensure_project_access 认的是场景自己的项目），执行期才 404。
      这种行删门必须照数：看不见 ≠ 没有。明细按删除动作所在项目取，跨项目的行计入
      count、以 foreign 报条数、永不点名（这屏是本项目视角，列个够不着的名字只会让人
      在本项目里找它）。跨项目改绑本身是另一条缺陷，已单独报主线，不在本门里顺手修。
    """
    out: list[EnvRef] = []
    for table, perm, label in _ENV_REF_DOMAINS:
        # SUM(project_id=:p)：MySQL 布尔即 1/0，一条查询同时拿回总数与本项目数
        total, own_cnt = (await db.execute(
            text("SELECT COUNT(*), COALESCE(SUM(project_id=:p),0) FROM " + table +
                 " WHERE env_id=:e"),
            {"e": env_id, "p": project_id})).one()
        total, own_cnt = int(total), int(own_cnt)
        if not total:
            out.append(EnvRef(table, perm, label, 0, 0, 0, []))
            continue
        items = [{"id": r[0], "name": r[1]} for r in (await db.execute(
            text("SELECT id, name FROM " + table + " WHERE env_id=:e AND project_id=:p "
                 "ORDER BY id LIMIT :lim"),
            {"e": env_id, "p": project_id, "lim": REF_DETAIL_CAP})).all()]
        out.append(EnvRef(table, perm, label, total, own_cnt, total - own_cnt, items))
    return out


def _out(e: Environment) -> schemas.EnvOut:
    return schemas.EnvOut(id=e.id, project_id=e.project_id, name=e.name, position=e.position,
                          config=adv.sanitize_config(e.config))


# —— 环境配置扩展面（对齐 MeterSphere：域名设置 / HTTP 配置 / 前后置脚本） ——
# 三段都住在 config JSON 里，不新增列：环境配置天生是自由结构（schemas.EnvCreateIn.config
# 就是 dict），加列意味着每个新选项都要一次迁移，而它们没有独立的查询需求。
HTTP_DEFAULTS: dict[str, bool] = {
    "follow_redirects": False,   # 此前执行核写死 False
    "verify_ssl": True,          # httpx 默认
    "http2": False,              # 需要 h2 依赖，默认关闭
    "cookie_share": False,       # 此前每次请求新 client，Cookie 不跨步骤
}
MAX_DOMAINS = 200


def http_config(config: dict | None) -> dict[str, Any]:
    """取 HTTP 配置：只认布尔值，缺省/坏值一律落回默认（旧环境行为不变）。

    0139：有 conditions 时一并带出（HTTP 条件表）；无条件时出参仍只有四个布尔键，
    存量调用方与测试的等值断言逐字不变。
    """
    raw = (config or {}).get("http")
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {k: (bool(raw[k]) if isinstance(raw.get(k), bool) else default)
                           for k, default in HTTP_DEFAULTS.items()}
    conds = http_conditions.http_conditions_config(config)
    if conds:
        out["conditions"] = conds
    return out


# useErrorCode / higherThan* 的 MS 原字段名兼容映射：值 → fake_error 的规范键。
# 优先级：fake_error 里显式给过的键赢；缺键时才用顶层别名（对齐 MS EnvironmentConfig
# 的 useErrorCode/higherThanError/higherThanSuccess，导入/存量 JSON 可直接生效）。
_FE_ALIASES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("enabled", ("use_error_code", "useErrorCode")),
    ("higher_than_error", ("higher_than_error", "higherThanError")),
    ("higher_than_success", ("higher_than_success", "higherThanSuccess")),
)
_FE_ALIAS_KEYS: tuple[str, ...] = tuple(k for _, names in _FE_ALIASES for k in names)


def fake_error_config(config: dict | None) -> dict[str, bool]:
    """取误报判定开关（D325）：`config.fake_error = {enabled, higher_than_error, higher_than_success}`。

    与 http 分段而不并入：`http_config` 的产物会直接喂给 `run_api(http_options=...)`，
    误报开关塞进去等于把「判定口径」当成「传输参数」传进执行核（MS 也把 FakeError
    与 HttpConfig 分作两处）。默认 enabled=False＝误报库上线前的行为：规则在、不判定。

    0139：兼容 MS 顶层字段名 useErrorCode / higherThanError / higherThanSuccess（snake 亦可）；
    `fake_error` 显式键优先，别名只在缺键时补齐，不覆盖新字段。
    """
    cfg = config or {}
    raw_fe = cfg.get("fake_error")
    flags = config_flags(raw_fe)
    fe_dict = raw_fe if isinstance(raw_fe, dict) else {}
    for key, names in _FE_ALIASES:
        if key in fe_dict and isinstance(fe_dict.get(key), bool):
            continue
        for alias in names:
            if isinstance(cfg.get(alias), bool):
                flags[key] = cfg[alias]
                break
    return flags


def domain_config(config: dict | None) -> list[list[str]]:
    """取域名设置：只保留 [模块 id 或空串, url] 两元组，空 url 的占位行丢掉。

    顺序即界面顺序（同名模块取第一条由执行侧 `pick_domain` 保证），不在这里去重——
    去重会让「同一模块我改过一次」在保存后少一行，用户以为没存上。
    """
    raw = (config or {}).get("domains")
    if not isinstance(raw, list):
        return []
    out: list[list[str]] = []
    for item in raw:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        module_id, url = item[0], item[1]
        if not isinstance(url, str) or not url.strip():
            continue
        out.append([str(module_id or ""), url.strip()])
    return out[:MAX_DOMAINS]


def hosts_config(config: dict | None) -> dict[str, str]:
    """取 hosts 域名→IP 绑定（D358）：`config.hosts = [[域名, 目标 ip 或 ip:port], ...]`。

    与 domains 同段而不同义（见 schemas.EnvResolveOut.hosts 的注释）：domains 按模块重写
    base URL，hosts 只换解析目标、Host 头保持原域名。同域名重复出现保留第一条（与
    domain_config 的「顺序即界面顺序」同口径）；非两元组/空白行的占位直接丢。产物喂给
    `app.shared.hosts_transport.build_hosts_transport`（执行侧读点）。
    """
    raw = (config or {}).get("hosts")
    if not isinstance(raw, list):
        return {}
    out: dict[str, str] = {}
    for item in raw:
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            continue
        host, target = str(item[0]).strip(), str(item[1]).strip()
        if not host or not target:
            continue
        if host not in out:
            out[host] = target
    return out


def _validate_config(config: dict | None) -> None:
    """写入口校验新增三段；其余键原样放行（向前兼容，config 一直是自由 JSON）。"""
    if config is None:
        return
    if not isinstance(config, dict):
        raise ApiError("validation_error", "config 必须是对象", 422)
    bad_scripts = check_scripts(config)
    if bad_scripts:
        raise ApiError("validation_error", bad_scripts, 422)
    hosts = config.get("hosts")
    if hosts is not None:
        # D358：与 domains 同款两元组 [[域名, 目标 ip 或 ip:port], ...]。宽度/形状判定复用
        # 权威 pair_problems(allow_meta=False)，本处**不许再写 len( 判宽度**（第二份词表）。
        # 域名非空才留（空域名的绑定没意义）；目标 ip 必是非空串（端口可省，读侧 _split 兜底）。
        if not isinstance(hosts, list):
            raise ApiError("validation_error", "hosts 必须是 [[域名, ip 或 ip:port], ...]", 422)
        if len(hosts) > MAX_DOMAINS:
            raise ApiError("validation_error", "hosts 最多 " + str(MAX_DOMAINS) + " 条", 422)
        for item in hosts:
            problems = pair_problems(item, allow_meta=False)
            if problems:
                raise ApiError("validation_error", "hosts 每行 " + problems[0], 422)
            if not str(item[0]).strip():
                raise ApiError("validation_error", "hosts 每行域名不能为空", 422)
            if not str(item[1]).strip():
                raise ApiError("validation_error", "hosts 每行目标 ip 不能为空", 422)
    domains = config.get("domains")
    if domains is not None:
        if not isinstance(domains, list):
            raise ApiError("validation_error", "domains 必须是 [[模块 id 或空串, 域名], ...]", 422)
        if len(domains) > MAX_DOMAINS:
            raise ApiError("validation_error", "域名最多 " + str(MAX_DOMAINS) + " 条", 422)
        for item in domains:
            if not isinstance(item, (list, tuple)) or len(item) < 2:
                raise ApiError("validation_error", "domains 每行必须是 [模块 id 或空串, 域名]", 422)
            if not isinstance(item[1], str):
                raise ApiError("validation_error", "域名必须是字符串", 422)
    http = config.get("http")
    if http is not None:
        if not isinstance(http, dict):
            raise ApiError("validation_error", "http 必须是对象", 422)
        for k in HTTP_DEFAULTS:
            if k in http and not isinstance(http[k], bool):
                raise ApiError("validation_error", "http." + k + " 必须是布尔值", 422)
        if "conditions" in http:
            http_conditions.validate_http_conditions(http.get("conditions"))
    fe = config.get("fake_error")
    if fe is not None:
        if not isinstance(fe, dict):
            raise ApiError("validation_error", "fake_error 必须是对象", 422)
        for k in FAKE_ERROR_DEFAULTS:
            if k in fe and not isinstance(fe[k], bool):
                raise ApiError("validation_error", "fake_error." + k + " 必须是布尔值", 422)
    # 0139：MS 原字段名别名（useErrorCode/higherThanError/higherThanSuccess）只认布尔；
    # 写错类型当场 422，不静默忽略。
    for alias in _FE_ALIAS_KEYS:
        if alias in config and not isinstance(config[alias], bool):
            raise ApiError("validation_error", alias + " 必须是布尔值", 422)
    # 0139：环境变量类型化定义（config.var_defs）；存量 vars 常量表沿用上面的两元校验。
    env_variables.validate_var_defs(config.get("var_defs"))
    # D382：vars/headers 曾无宽度门——自由 dict 让三/一元、dict、str 行原样落库，读侧
    # （resolve_env_layers 的 for k, v 硬解包）当场 ValueError ⇒ 整个环境 500。这里补窄口径
    # （两元 [k, v]）：宽度判定复用权威 pair_problems(allow_meta=False)，本处**不许再写 len(
    # 判宽度**——那是第二份词表。坏条目报人话（字段名 + 该行第一个问题），不进静默放行。
    for fld in ("vars", "headers"):
        raw = config.get(fld)
        if raw is None:
            continue
        if not isinstance(raw, list):
            raise ApiError("validation_error", fld + " 必须是 [[键, 值], ...]", 422)
        for item in raw:
            problems = pair_problems(item, allow_meta=False)
            if problems:
                raise ApiError("validation_error", fld + " 每行 " + problems[0], 422)
    # D397：证书/数据库/TCP/全局认证/全局断言提取/双超时（客户端提交的 *_enc 在 seal 前已拦）。
    adv.validate_config(config)


def _copy_name(src: str, taken: set[str]) -> str:
    """复制命名：`源名_副本`，重名依次 `_副本2`、`_副本3`…（200 是列宽硬上限）。"""
    base = src + "_副本"
    if base not in taken:
        return base[:200]
    i = 2
    while True:
        suffix = str(i)
        cand = base[: 200 - len(suffix)] + suffix
        if cand not in taken:
            return cand
        i += 1



@service(
    perm="env:config:create",
    effect="write",
    name="env_create",
    description="在项目中创建测试环境（含 base_url 等变量，S0 仅存储）",
    http={"method": "POST", "path": "/envs", "tags": ["env"], "status": 201},
    resident=False,
)
async def env_create(payload: schemas.EnvCreateIn, ctx) -> schemas.EnvOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:create")
    assert ctx.db is not None
    sealed = adv.seal_config(payload.config, None)
    _validate_config(sealed)
    await adv.validate_config_refs(ctx, payload.project_id, sealed)
    dup = (
        await ctx.db.execute(select(Environment).where(Environment.project_id == payload.project_id, Environment.name == payload.name))
    ).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "环境名已存在", 409, {"name": payload.name})
    e = Environment(project_id=payload.project_id, name=payload.name, position=payload.position, config=sealed)
    ctx.db.add(e)
    await ctx.db.commit()
    return _out(e)


@service(
    perm="env:config:read",
    effect="read",
    name="env_list",
    description="列出项目下的测试环境",
    http={"method": "GET", "path": "/envs", "tags": ["env"], "status": 200},
)
async def env_list(payload: schemas.EnvListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    stmt = (
        select(Environment)
        .where(Environment.project_id == payload.project_id)
        .order_by(Environment.id)  # 游标列单键；position 由前端排序
    )
    page = await paginate(ctx.db, stmt, cursor_col=Environment.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(e) for e in page.items], next_cursor=page.next_cursor)


@service(
    perm="env:config:read", effect="read", name="env_history_list",
    description="环境变更历史（0133）：按 seq 倒序返回 object_change 里该环境的流水（最新在前，上限 100 条并如实标 truncated）",
    http={"method": "GET", "path": "/envs/{env_id}/history", "tags": ["env"]},
    resident=False,
)
async def env_history_list(payload: schemas.EnvHistoryListIn, ctx) -> schemas.EnvHistoryListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    # 环境不存在/跨项目 → 404（与 env_update 同尺，不泄露存在性）
    exists = (await ctx.db.execute(select(Environment.id).where(
        Environment.id == payload.env_id,
        Environment.project_id == payload.project_id))).first()
    if exists is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    # 表名反射取操作人名（零横向 import iam.models；查不到人给 None，前端画「—」不拿 id 冒充）
    APP_USER = table("app_user", column("id"), column("name"))
    cap = 100
    rows = (await ctx.db.execute(
        select(ObjectChange).where(
            ObjectChange.project_id == payload.project_id,
            ObjectChange.object_type == "env",
            ObjectChange.object_id == payload.env_id,
        ).order_by(ObjectChange.seq.desc(), ObjectChange.id.desc()).limit(cap + 1)
    )).scalars().all()
    truncated = len(rows) > cap
    rows = rows[:cap]
    actor_ids = {r.actor_id for r in rows if r.actor_id}
    names: dict[str, str] = {}
    if actor_ids:
        names = {str(r[0]): str(r[1]) for r in (await ctx.db.execute(
            select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(sorted(actor_ids)))
        )).all()}
    return schemas.EnvHistoryListOut(
        truncated=truncated,
        items=[schemas.EnvHistoryRow(
            id=r.id, seq=r.seq, action=r.action, entry=r.entry, actor_id=r.actor_id,
            actor_name=names.get(r.actor_id) if r.actor_id else None,
            changes=list(r.changes or []),
            ts=(r.ts.isoformat() if r.ts is not None else None),
        ) for r in rows],
    )


@service(
    perm="env:config:update",
    effect="write",
    name="env_update",
    description="修改测试环境（名称/顺序/变量）",
    http={"method": "PATCH", "path": "/envs/{env_id}", "tags": ["env"], "status": 200},
)
async def env_update(payload: schemas.EnvUpdateIn, ctx) -> schemas.EnvOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:update")
    assert ctx.db is not None
    e = (
        await ctx.db.execute(select(Environment).where(Environment.id == payload.env_id, Environment.project_id == payload.project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    # D344：对象变更时间线（台账 §141）——旧值动手前快照，只收真变的进 changes。
    from_name, from_position, from_config = e.name, e.position, e.config
    sealed = None
    if payload.config is not None:
        sealed = adv.seal_config(payload.config, from_config)
        _validate_config(sealed)
        await adv.validate_config_refs(ctx, payload.project_id, sealed)
    changes: list[dict] = []
    if payload.name is not None and payload.name != from_name:
        changes.append({"field": "name", "from": from_name, "to": payload.name})
    if payload.position is not None and payload.position != from_position:
        changes.append({"field": "position", "from": from_position, "to": payload.position})
    if sealed is not None and sealed != from_config:
        # 审计快照脱敏：密文/明文一律不进 object_change；仅密码变化时只留一条标记。
        old_view = adv.sanitize_config(from_config)
        new_view = adv.sanitize_config(sealed)
        if new_view != old_view:
            changes.append({"field": "config", "from": old_view, "to": new_view})
        else:
            changes.append({"field": "secrets", "from": "已设置", "to": "已设置"})
    if payload.name is not None:
        e.name = payload.name
    if payload.position is not None:
        e.position = payload.position
    if sealed is not None:
        e.config = sealed
    # D344：变更流水与环境本体同事务落库（调用方 commit 一并提交）；actor 记当前操作人。
    await record_change(
        ctx.db, project_id=payload.project_id, object_type="env", object_id=e.id,
        action="env_update", changes=changes or None, actor_id=ctx.user_id,
    )
    await ctx.db.commit()
    # 0139：环境定义改了，该环境的 COUNTER 游标 / LIST 轮询位从头开始（不沿用旧进度）。
    reset_env_var_state(str(payload.project_id) + ":" + str(payload.env_id))
    return _out(e)


@service(
    perm="env:config:create",
    effect="write",
    name="env_copy",
    description="复制环境（含变量/请求头/域名/HTTP 配置/前后置脚本；名称自动加「_副本」）",
    http={"method": "POST", "path": "/envs/{env_id}/copy", "tags": ["env"], "status": 201},
    resident=False,
)
async def env_copy(payload: schemas.EnvCopyIn, ctx) -> schemas.EnvOut:
    """复制一个环境到本项目。

    为什么单独一个端点而不是前端「读→拼 config→新建」：那会把「深拷贝 + 名称去重 +
    序号取末位」三条规则搬到前端，第二条路径（Agent/自动化）再抄一遍就必然漂移。
    权限用 create 而不是 read：复制的产物是一个**新增**的环境，与新建同权。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:create")
    assert ctx.db is not None
    src = (
        await ctx.db.execute(select(Environment).where(
            Environment.id == payload.env_id, Environment.project_id == payload.project_id))
    ).scalar_one_or_none()
    if src is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    taken = {str(x) for x in (await ctx.db.execute(select(Environment.name).where(
        Environment.project_id == payload.project_id))).scalars().all()}
    max_pos = (await ctx.db.execute(select(func.max(Environment.position)).where(
        Environment.project_id == payload.project_id))).scalar()
    e = Environment(
        project_id=payload.project_id,
        name=_copy_name(src.name, taken),
        position=int(max_pos or 0) + 1,
        # 深拷贝：JSON 列在 ORM 里是同一个结构，直接赋值会让两个环境共享嵌套 list，
        # 改副本的变量表会顺手改掉源环境（且 commit 前毫无征兆）。
        config=copy.deepcopy(src.config),
    )
    ctx.db.add(e)
    await ctx.db.commit()
    return _out(e)


@service(
    perm="env:config:create", effect="write", name="env_import",
    description="批量导入环境（整批校验、一次提交；重名默认 409，可选择跳过）",
    http={"method": "POST", "path": "/environment-import", "tags": ["env"], "status": 201},
)
async def env_import(payload: schemas.EnvImportIn, ctx) -> schemas.EnvImportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:create")
    assert ctx.db is not None
    seen: set[str] = set()
    prepared: list[tuple[str, int, dict | None]] = []
    for item in payload.environments:
        sealed = adv.seal_config(item.config, None)
        _validate_config(sealed)
        await adv.validate_config_refs(ctx, payload.project_id, sealed)
        name = item.name.strip()
        if not name:
            raise ApiError("validation_error", "环境名不能为空白", 422)
        if name in seen:
            raise ApiError("conflict", "导入文件内环境名重复：" + name, 409, {"name": name})
        seen.add(name)
        prepared.append((name, item.position, sealed))
    existing = {str(x) for x in (await ctx.db.execute(select(Environment.name).where(
        Environment.project_id == payload.project_id))).scalars().all()}
    duplicates = seen & existing
    if duplicates and payload.on_duplicate == "reject":
        raise ApiError("conflict", "环境名已存在：" + "、".join(sorted(duplicates)),
                       409, {"names": sorted(duplicates)})
    rows: list[Environment] = []
    skipped = 0
    for name, position, sealed in prepared:
        if name in existing:
            skipped += 1
            continue
        row = Environment(project_id=payload.project_id, name=name,
                          position=position, config=sealed)
        ctx.db.add(row)
        rows.append(row)
        existing.add(name)
    # 任一 ORM 约束失败也整批回滚，不留下「导入一半」的环境。
    await ctx.db.commit()
    return schemas.EnvImportOut(created=len(rows), skipped=skipped, items=[_out(r) for r in rows])


@service(
    perm="env:config:delete",
    effect="destructive",
    name="env_delete",
    description="删除测试环境（不可逆；被场景/UI 用例/定时任务引用时 409 列出引用）",
    http={"method": "DELETE", "path": "/envs/{env_id}", "tags": ["env"], "status": 200},
)
async def env_delete(payload: schemas.EnvDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:delete")
    assert ctx.db is not None
    e = (
        await ctx.db.execute(select(Environment).where(Environment.id == payload.env_id, Environment.project_id == payload.project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    # D139：硬删此前不留任何引用检测，被引用的环境删掉后只在**执行时**以 404 现形——
    # 报错的现场离病因隔了几小时（一次定时触发），排查方向还被 env_name 的出生快照带偏。
    # 拦在删除这一刻：count 由数据决定，不由权限决定（缺读权限的人不该能绕开保护直接删），
    # 明细按各自域的 :read 隐藏，且「查不到是谁」要说出口（details_hidden/truncated 分开）。
    refs = await _env_refs(ctx.db, payload.project_id, payload.env_id)
    hit = [r for r in refs if r.count > 0]
    if hit:
        total = sum(r.count for r in hit)
        named = "、".join(r.label + " " + str(r.count) + " 条" for r in hit)
        details: dict[str, object] = {"env_id": payload.env_id, "count": total}
        for r in hit:
            # 四个数必须能相互核对：count = own + foreign，len(items) ≤ own。
            # 三个旗标各说一件事，不许互相裹（notify 的 details_hidden/details_truncated 同尺）：
            # details_hidden=权限拦了明细；details_truncated=CAP 截了明细；foreign=本项目之外
            # 还有几条（计入拦截、永不点名，与权限无关——跨项目报名字是另一道门的事）。
            may_see = match_perm(ctx.perms, r.perm)
            shown = r.items if may_see else []
            details[r.table] = {"label": r.label, "count": r.count, "own": r.own,
                                "foreign": r.foreign, "items": shown,
                                "details_hidden": not may_see,
                                "details_truncated": r.own > len(shown)}
        raise ApiError("in_use", "该环境被 " + named + " 引用，先解绑再删", 409, details)
    await ctx.db.delete(e)
    await ctx.db.commit()
    reset_env_var_state(str(payload.project_id) + ":" + str(payload.env_id))
    return OkOut(ok=True)


SCOPES = ("VAR", "HEADER", "ASSERT", "EXTRACT")


@service(
    perm="env:config:read", effect="read", name="global_config_get",
    description="读取项目级全局配置（变量/请求头/断言/提取四类作用域）",
    http={"method": "GET", "path": "/envs/global-config", "tags": ["env"]},
    resident=False,
)
async def global_config_get(payload: schemas.GlobalConfigGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    rows = (
        await ctx.db.execute(select(GlobalConfig).where(GlobalConfig.project_id == payload.project_id))
    ).scalars().all()
    found = {r.scope_type: (r.items or []) for r in rows}
    return schemas.GlobalConfigOut(scopes={sc: found.get(sc, []) for sc in SCOPES})


@service(
    perm="env:config:update", effect="write", name="global_config_update",
    description="覆盖式保存某一作用域的全局配置（整段提交，不做增量合并）",
    http={"method": "POST", "path": "/envs/global-config", "tags": ["env"]},
    resident=False,
)
async def global_config_update(payload: schemas.GlobalConfigUpdateIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:update")
    assert ctx.db is not None
    for pair in payload.items:
        if len(pair) != 2 or not all(isinstance(x, str) for x in pair):
            raise ApiError("validation_error", "配置项必须是 [key, value] 二元组", 422)
    row = (
        await ctx.db.execute(select(GlobalConfig).where(
            GlobalConfig.project_id == payload.project_id, GlobalConfig.scope_type == payload.scope_type))
    ).scalar_one_or_none()
    if row is None:
        ctx.db.add(GlobalConfig(project_id=payload.project_id, scope_type=payload.scope_type,
                               items=[list(p) for p in payload.items]))
    else:
        row.items = [list(p) for p in payload.items]
    await ctx.db.commit()
    return OkOut(ok=True)


@dataclass
class EnvLayers:
    """一次解析得到的完整环境层。执行链路按需取段，不各自重查库。"""

    vars: dict[str, str] = field(default_factory=dict)
    headers: list[list[str]] = field(default_factory=list)
    timeout_ms: int | None = None
    domains: list[list[str]] = field(default_factory=list)
    hosts: dict[str, str] = field(default_factory=dict)
    http: dict[str, Any] = field(default_factory=lambda: dict(HTTP_DEFAULTS))
    fake_error: dict[str, bool] = field(default_factory=lambda: dict(FAKE_ERROR_DEFAULTS))
    scripts: dict[str, dict] = field(default_factory=dict)
    env_name: str | None = None
    # D397：环境高级配置（读侧原样，密文在 env_resolve 内才解密）。
    timeouts: dict[str, int] = field(default_factory=dict)
    auth: dict = field(default_factory=dict)
    assertions: list[dict] = field(default_factory=list)
    extractors: list[dict] = field(default_factory=list)
    certificate: dict = field(default_factory=dict)
    databases: list[dict] = field(default_factory=list)
    tcp: dict = field(default_factory=dict)
    # D400：WebSocket 环境段（verify_tls / open_timeout_ms）。空 = 旧环境行为逐字不变。
    ws: dict = field(default_factory=dict)
    # D402：SSH 连接段（读侧密文，env_resolve 才解密）。
    ssh: dict = field(default_factory=dict)
    # D404/D405：MQTT / AMQP 连接段（读侧密文，env_resolve 才解密）。
    mqtt: dict = field(default_factory=dict)
    amqp: dict = field(default_factory=dict)
    # D406：Dubbo 直连段（读侧密文，env_resolve 才解密）。
    dubbo: dict = field(default_factory=dict)


def _clean_pairs(raw: object) -> list[list[str]]:
    """把存下来的 vars/headers 行收成两元 [k, v]（D382 读侧不再硬解包）。

    写侧（_validate_config）已按同一把权威拦宽度；这里只为**存量脏行**兜底——一条坏行
    （三/一元、dict、str）不许让整个环境解析 500（resolve_env_layers 挂在 env_resolve 与
    调试/执行链上，一处脏就全红）。形状判定复用 pair_problems(allow_meta=False)，本处
    **不再手写 len( 判宽度**（那会是第二份词表）；过不了权威的行跳过、不抛。
    """
    out: list[list[str]] = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if pair_problems(item, allow_meta=False):
            continue
        out.append([str(item[0]), str(item[1])])
    return out


async def resolve_env_layers(db, *, project_id: str, env_id: str | None) -> EnvLayers:
    """分层合并（§7.5 优先级链的全局/环境两层）+ 环境扩展配置。

    vars = 全局 VAR ∪ 环境 vars（环境覆盖同名）；headers 同理且大小写不敏感去重；
    domains/http/scripts 只来自环境（全局配置没有这三段——它们是「这个环境怎么连」，
    不是跨环境复用的值；把默认域名放全局会让两个环境互相干扰）。
    env_id 指定但不在本项目 → 404（与不存在同码，不泄露存在性）。
    """
    assert db is not None, "resolve_env 需要 session"
    g = (
        await db.execute(select(GlobalConfig).where(GlobalConfig.project_id == project_id))
    ).scalars().all()
    by_scope = {r.scope_type: (r.items or []) for r in g}
    pairs: dict[str, str] = {}
    for kv in _clean_pairs(by_scope.get("VAR")):
        pairs[kv[0]] = kv[1]
    headers = _clean_pairs(by_scope.get("HEADER"))
    layers = EnvLayers(vars=pairs, headers=headers)
    if env_id:
        env = (
            await db.execute(select(Environment).where(
                Environment.id == env_id, Environment.project_id == project_id))
        ).scalar_one_or_none()
        if env is None:
            raise ApiError("not_found", "环境不存在", 404, {"env_id": env_id})
        layers.env_name = env.name
        cfg = env.config or {}
        for kv in _clean_pairs(cfg.get("vars")):
            layers.vars[kv[0]] = kv[1]
        env_hdrs = _clean_pairs(cfg.get("headers"))
        env_keys = {kv[0].lower() for kv in env_hdrs}
        layers.headers = [h for h in headers if h[0].lower() not in env_keys] + env_hdrs
        t = cfg.get("timeout_ms")
        if isinstance(t, int) and t > 0:
            layers.timeout_ms = t
        layers.domains = domain_config(cfg)
        layers.hosts = hosts_config(cfg)
        layers.http = http_config(cfg)
        layers.fake_error = fake_error_config(cfg)
        layers.scripts = scripts_config(cfg)
        # 0139：环境变量类型化——var_defs 在常量层（全局 VAR ⊕ 环境 vars）之上解析，
        # 同名类型定义覆盖常量。解析实现在执行核 resolve_env_variables（唯一渲染口），
        # scope 取 项目:环境，供 COUNTER 游标 / LIST 轮询位在两处保持隔离。
        defs = env_variables.var_defs_config(cfg)
        if defs:
            try:
                layers.vars = resolve_env_variables(
                    layers.vars, defs, scope=str(project_id) + ":" + str(env_id))
            except ValueError as exc:
                raise ApiError("validation_error", str(exc), 422) from exc
        layers.timeouts = adv.timeouts_config(cfg)
        layers.auth = adv.auth_config(cfg)
        layers.assertions = adv.assertions_config(cfg)
        layers.extractors = adv.extractors_config(cfg)
        layers.certificate = adv.certificate_config(cfg)
        layers.databases = adv.databases_config(cfg)
        layers.tcp = adv.tcp_config(cfg)
        layers.ws = adv.ws_config(cfg)
        layers.ssh = adv.ssh_config(cfg)
        layers.mqtt = adv.mqtt_config(cfg)
        layers.amqp = adv.amqp_config(cfg)
        layers.dubbo = adv.dubbo_config(cfg)
    return layers


async def resolve_env(db, *, project_id: str, env_id: str | None) -> tuple[dict, list, int | None]:
    """`resolve_env_layers` 的三元组视图（旧调用方/测试的稳定签名，勿删）。"""
    layers = await resolve_env_layers(db, project_id=project_id, env_id=env_id)
    return layers.vars, layers.headers, layers.timeout_ms


async def _resolve_env_script_refs(ctx, project_id: str, scripts: dict) -> dict:
    """D351：把环境前后置脚本的 `script_id` 引用解析成正文，写回 code+language。

    只有当某段确实存了 `script_id` 才走 REGISTRY 的 public_script_resolve（契约 1：env 域不
    import project_settings）；纯内联 code 的段一个都不动（行为与 D351 前逐字相同）。
    引用解析失败（脚本不存在/跨项目/未装配）→ 抛 404，让调用方（场景 runner 记 state_error、
    单接口调试透传）把它当「环境不可用」显式暴露，**不**静默降级成「这段没跑」——一个失效的
    前后置脚本引用静默跳过，等于替环境少跑了一段钩子，报告查不出原因。
    """
    for _phase, one in (scripts or {}).items():
        sid = one.get("script_id")
        if not (isinstance(sid, str) and sid.strip()):
            continue
        spec = REGISTRY.get("public_script_resolve")
        if spec is None:
            raise ApiError("internal_error", "public_script_resolve 未注册（服务尚未初始化完成）", 500)
        out = await spec.handler(spec.model.model_validate(
            {"project_id": project_id, "script_id": sid}), ctx)
        # 解析成功：正文回填到 code（run_phase 认 code，无需改），language 一并带出；
        # 引用位清掉，避免同一段既有内联又有引用时的歧义。
        one["code"] = out.content
        one["language"] = out.language
        one["enabled"] = True
        one.pop("script_id", None)
    return scripts


async def _group_first_env_id(db, project_id: str, group_id: str) -> str:
    """环境组 → 组内首个仍存在的环境 id（按 sort, env_id 定序，与 testplan 同序）。

    组不存在/跨项目 → 404（不泄露存在性）；组内没有可用环境 → 422（不说成「没有环境」）。
    """
    g = (await db.execute(select(EnvironmentGroup).where(
        EnvironmentGroup.id == group_id,
        EnvironmentGroup.project_id == project_id))).scalar_one_or_none()
    if g is None:
        raise ApiError("not_found", "环境组不存在", 404, {"env_group_id": group_id})
    rows = (await db.execute(
        select(EnvironmentGroupItem.env_id)
        .join(Environment, Environment.id == EnvironmentGroupItem.env_id)
        .where(EnvironmentGroupItem.group_id == group_id,
               EnvironmentGroupItem.project_id == project_id,
               Environment.project_id == project_id)
        .order_by(EnvironmentGroupItem.sort, EnvironmentGroupItem.env_id))).all()
    for (env_id,) in rows:
        return str(env_id)
    raise ApiError("validation_error", "环境组里没有可用环境", 422,
                   {"env_group_id": group_id})


# 0139：数据库连接校验（环境「数据库配置」的测试连接入口）。
# 超时与执行核查询默认值同源：execution/core._run_sql_op 的 timeout_ms/connect_timeout_ms
# 缺省 10000ms；这里不另造数字，数据源自己配了 connect_timeout_ms 时以它为准。
DB_CHECK_TIMEOUT_MS = 10_000
# 测试注入点：单测不想真的连远端库，用 set_db_check_executor 替换（同 _transport_factory）。
_db_check_executor: Any = None


def set_db_check_executor(fn: Any) -> None:
    global _db_check_executor
    _db_check_executor = fn


def _db_probe_sql(db_type: str) -> str:
    """最小连接探测 SQL：Oracle 需要 FROM DUAL，其余三家 `SELECT 1` 即可（标准探活句）。"""
    return "SELECT 1 FROM DUAL" if db_type == "oracle" else "SELECT 1"


async def _default_db_check(cfg: dict, sql: str, timeout_ms: int) -> Any:
    from app.shared.sql_exec import execute_sql

    return await execute_sql(cfg, sql, {}, max_rows=1, timeout_ms=timeout_ms,
                             connect_timeout_ms=timeout_ms, commit=False)


@service(
    perm="env:config:update", effect="write", name="env_database_check",
    description="测试环境数据库连接：用环境里已保存的数据源配置跑一次 SELECT 1 探活（密码仅进程内解密，结论 ok=false 时给脱敏原因）",
    http={"method": "POST", "path": "/envs/{env_id}/database-check", "tags": ["env"]},
    resident=False,
)
async def env_database_check(payload: schemas.EnvDbCheckIn, ctx) -> schemas.EnvDbCheckOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:update")
    assert ctx.db is not None
    e = (await ctx.db.execute(select(Environment).where(
        Environment.id == payload.env_id,
        Environment.project_id == payload.project_id))).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": payload.env_id})
    rows = adv.databases_config(e.config or {})
    row = next((r for r in rows if str(r.get("id")) == payload.db_id), None)
    if row is None:
        raise ApiError("validation_error", "数据源「" + payload.db_id + "」不在该环境配置里", 422,
                       {"db_id": payload.db_id})
    resolved = adv.resolve_databases([row])[0]
    timeout_ms = DB_CHECK_TIMEOUT_MS
    ct = resolved.get("connect_timeout_ms")
    if isinstance(ct, int) and not isinstance(ct, bool) and ct > 0:
        timeout_ms = ct
    runner = _db_check_executor or _default_db_check
    started = time.perf_counter()
    try:
        await runner(resolved, _db_probe_sql(str(resolved.get("type"))), timeout_ms)
    except Exception as exc:  # noqa: BLE001 连接失败是结论不是 500（sql_exec 已脱敏密码）
        elapsed = int((time.perf_counter() - started) * 1000)
        return schemas.EnvDbCheckOut(ok=False, elapsed_ms=elapsed,
                                     message=(str(exc) or type(exc).__name__)[:300])
    elapsed = int((time.perf_counter() - started) * 1000)
    return schemas.EnvDbCheckOut(ok=True, elapsed_ms=elapsed, message=None)


@service(
    perm="env:config:read", effect="read", name="env_resolve",
    description="解析生效的变量/请求头/超时/域名/HTTP 配置/环境脚本（全局⊕环境合并结果；供执行链路内部调用）",
    http=None, tool=False, resident=False,
)
async def env_resolve(payload: schemas.EnvResolveIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("env:config:read")
    assert ctx.db is not None
    env_id = payload.env_id
    # 0139：选了环境组且没显式给环境 → 取组内首个可用环境（组不存在 404、组空 422）。
    if env_id is None and payload.env_group_id:
        env_id = await _group_first_env_id(ctx.db, payload.project_id, payload.env_group_id)
    layers = await resolve_env_layers(ctx.db, project_id=payload.project_id, env_id=env_id)
    layers.scripts = await _resolve_env_script_refs(ctx, payload.project_id, layers.scripts)
    certificate = await adv.resolve_certificate(ctx, payload.project_id, layers.certificate)
    return schemas.EnvResolveOut(
        vars=[[k, v] for k, v in layers.vars.items()],
        headers=layers.headers, timeout_ms=layers.timeout_ms, env_name=layers.env_name,
        domains=layers.domains, http=layers.http, scripts=layers.scripts,
        hosts=[[k, v] for k, v in layers.hosts.items()],
        fake_error=layers.fake_error,
        timeouts=layers.timeouts, auth=adv.resolve_auth(layers.auth),
        assertions=layers.assertions, extractors=layers.extractors,
        certificate=certificate, databases=adv.resolve_databases(layers.databases),
        tcp=layers.tcp, ws=layers.ws, ssh=adv.resolve_ssh(layers.ssh),
        mqtt=adv.resolve_mqtt(layers.mqtt), amqp=adv.resolve_amqp(layers.amqp),
        dubbo=adv.resolve_dubbo(layers.dubbo))
