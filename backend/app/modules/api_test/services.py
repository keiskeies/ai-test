"""api_definition @service 四件套（金线全形：HTTP+工具+权限+审计）。"""
from __future__ import annotations

import copy
import json
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, ValidationError
from sqlalchemy import delete, func, or_, select
from sqlalchemy.sql import column, table

from app.core.db import new_id
from app.core.errors import ApiError, Page, paginate, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service
from app.core.versioning import assert_version, resolve_version_id, version_names
from app.modules.api_test import protocol_schemas, schemas
from app.modules.api_test.domains import module_chain
from app.modules.api_test.models import (
    ApiCase,
    ApiCaseFollower,
    ApiDefinition,
    ApiDefinitionFollower,
    DataSet,
)
from app.modules.api_test.module_services import _mod
from app.modules.execution.core import run_api
from app.modules.execution.protocols import run_protocol
from app.modules.execution.services import save_run
from app.shared.assertions import ResponseView, evaluate
from app.shared.env_domains import DomainMissing, apply_domain
from app.shared.env_scripts import run_phase
from app.shared.extract import apply_extractors
from app.shared.fake_error import (
    MATCH_TYPE_LABELS,
    SUBJECT_LABELS,
    config_flags,
    decide,
    response_view,
    rules_from_dicts,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.filters import _like
from app.shared.object_change import ObjectChange, record_change
from app.shared.pairs import pair_enabled, pair_kv
from app.shared.project_gate import ensure_project_writable
from app.shared.protocol_specs import ProtocolSpecError, derive_identity, normalize_protocol, require_enabled
from app.shared.quota_gate import quota_gate
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.tags import join_tags, split_tags
from app.shared.tls_material import TlsMaterialError, build_client_ssl_context
from app.shared.vars import MissingVar, merge_vars
from app.shared.visibility import assert_row_visible, visible_clause

# D47-a §11.5.1 高级搜索：本页可筛字段的白名单。登记在 shared.filter_registry，
# 于是 filter_meta 与前端表单都从同一份里取，页面模块不必被 search 反向 import。
# 每个字段都是 api_definition 上真实存在的一列——**没列的列就是筛不了**（不在白名单
# → 400 带清单），比默默忽略一条条件诚实得多。
# 刻意不可筛的两项，都写在 filter_registry 模块 docstring 里：project_id（越权正门，
# 由 ensure_project_access + visible_clause 管）与 recycled（回收站是页面开关，不是属性）。
API_LIST_FILTER = ListViewFilter(
    view_type="api",
    label="接口管理",
    fields={
        "name": FieldDecl(ApiDefinition.name, "text", "接口名称"),
        "path": FieldDecl(ApiDefinition.path, "text", "路径"),
        # D282：说明（包含匹配）。标签不进条件组：逗号串上 LIKE 会复刻 D190 明令避免的
        # 「bug1 命中 bug10」；精确标签筛选留给标签体系（P1-4）一起做。
        "description": FieldDecl(ApiDefinition.description, "text", "描述"),
        # method/status 在库里 NOT NULL：FieldDecl 因此自动拿不到「为空/不为空」，
        # 非空列上摆「为空」是点了没反应的假筛选项。
        "method": FieldDecl(ApiDefinition.method, "enum", "请求方法", nullable=False),
        # D399：协议筛选（enum 的值表由前端从 /api-protocols 取，与后端同一份常量）
        "protocol": FieldDecl(ApiDefinition.protocol, "enum", "协议", nullable=False),
        "status": FieldDecl(ApiDefinition.status, "enum", "定义状态", nullable=False),
        "module_id": FieldDecl(ApiDefinition.module_id, "id", "所属模块"),
        "owner_id": FieldDecl(ApiDefinition.owner_id, "id", "负责人"),
        "created_at": FieldDecl(ApiDefinition.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(ApiDefinition.updated_at, "time", "更新时间", nullable=False),
    },
    # 快捷搜索只打名称与路径（本页实际走的是 payload.keyword，同样是这几列 + tags）。
    # 说明/描述不进：它是自由文本，搜出来的命中率低、噪声大。
    keyword_fields=("name", "path"),
)
register(API_LIST_FILTER)


# D282：标签以逗号串存储（与 defect 同一存法）；D283 起读写助手收在
# `app/shared/tags.py`（去空白/去重保序/空 = None/超长 422），这里不再各写一份。

# 契约 1：api_test 不 import iam → 人名解析走表名 join（adb_test/case_services 同形状）。
# 前端换名字那条路（拉 /projects/{pid}/members）在权限上就是错的：该端点要 ensure_member，
# 而ReadOnly 之外的人也要能看见「负责人」列——id→名必须在后端 join 掉。
_APP_USER = table("app_user", column("id"), column("name"))


async def _user_names(db, user_ids: set[str]) -> dict[str, str]:
    """批量 id→人名：一页一次 IN 查询，不是逐行 N 次（adb_test._user_names 同款手法 B）。

    查不到的人（账号已删）留在 dict 外 → owner_name=None，前端照实说，不画空名字。
    """
    if not user_ids:
        return {}
    return {
        r[0]: r[1] for r in (await db.execute(
            select(_APP_USER.c.id, _APP_USER.c.name).where(_APP_USER.c.id.in_(sorted(user_ids)))
        )).all()
    }


_PROJECT_MEMBER = table("project_member", column("id"), column("project_id"), column("user_id"))


async def _assignee(db, project_id: str, wanted: str | None, fallback: str | None) -> str | None:
    """D400：责任人要落到**本项目成员**上，否则「负责人」这一列会画出一个搜不到的人。

    `functional._check_member` 同码（422 `invalid_owner`）。创建时不传就是创建人自己
    （fallback）——那是既有行为，老客户端一个键都不发也照旧。
    """
    if wanted is None:
        return fallback
    hit = (await db.execute(select(_PROJECT_MEMBER.c.id).where(
        _PROJECT_MEMBER.c.project_id == project_id,
        _PROJECT_MEMBER.c.user_id == wanted).limit(1))).first()
    if hit is None:
        raise ApiError("invalid_owner", "责任人不是本项目成员", 422, {"owner_id": wanted})
    return wanted


# 接口定义变更流水：request 里可能躺着**明文凭据**——basic/digest 的 `auth.config.password`、
# bearer 的 `auth.config.token`（shared/request_auth.py:67-73 就是按这两个键取的），以及
# 手写的 `Authorization` / `Cookie` 头。object_change 是项目成员都能读的表（读面只要
# api:def:read），照抄进流水等于把「只有能编辑这条接口的人知道」的口令，降级成
# 「本项目任何能看列表的人都能读到」。所以进流水前先脱敏（env/advanced_config.py
# sanitize_config 同一思路：留结构、去秘密）。
# 口径是**改名不改用**：键名照留、值换成「已设置」——「有没有配过 token」是时间线上
# 有价值的信息，token 本身没有。
_SECRET_AUTH_KEYS = frozenset({"password", "token", "secret", "access_key", "secret_key"})
_SECRET_HEADER_KEYS = frozenset({"authorization", "proxy-authorization", "cookie", "set-cookie",
                                 "x-api-key", "api-key", "apikey", "x-auth-token"})


def _redact_pairs(pairs: Any) -> Any:
    """键值对列表里把凭据头的值换成占位；其余原样。非列表原样返回（防御，不抛）。"""
    if not isinstance(pairs, list):
        return pairs
    out = []
    for it in pairs:
        if isinstance(it, list) and len(it) >= 2 and str(it[0]).strip().lower() in _SECRET_HEADER_KEYS:
            row = list(it)
            row[1] = "已设置" if it[1] else ""
            out.append(row)
        else:
            out.append(it)
    return out


def _request_view(req: Any) -> Any:
    """变更流水用的 request 投影：结构与库内一致，凭据换成占位。

    只改两类位置：`auth.config` 里的口令/token 键、凭据类请求头的值。断言的期望值
    原样留——那是文档内容，不是凭据投递点。
    """
    if not isinstance(req, dict):
        return req
    out = copy.deepcopy(req)
    auth = out.get("auth")
    if isinstance(auth, dict):
        cfg = auth.get("config")
        if isinstance(cfg, dict):
            for k in list(cfg):
                if k.lower() in _SECRET_AUTH_KEYS and cfg[k]:
                    cfg[k] = "已设置"
    for key in ("headers", "params", "path_params"):
        if key in out:
            out[key] = _redact_pairs(out[key])
    resp = out.get("response")
    if isinstance(resp, dict):
        resp["headers"] = _redact_pairs(resp.get("headers"))
        exs = resp.get("examples")
        if isinstance(exs, list):
            for ex in exs:
                if isinstance(ex, dict) and "headers" in ex:
                    ex["headers"] = _redact_pairs(ex["headers"])
    return out


_MODULE_NAME = table("api_module", column("id"), column("name"))

# object_change 表的 object_type 值：D344 家族一律小写域码（defect / env / functional_case），
# 读面按 (object_type, object_id) 过滤，写读两侧必须一字不差。
CHANGE_OBJECT_TYPE = "api_definition"

# 进流水的标量列。**request 不在里面**——它是 JSON 结构体，单独按整体记（见 update 里那句
# 注释）。version 也不在：那是乐观锁计数器，每次保存必 +1，记进时间线等于每行都刷一条
# 「version: 3→4」的噪声，把真改动埋掉。method/path 同样不在：HTTP 侧它们是 request 的投影
# （request 变了自然记 request），非 HTTP 侧是后端派生，用户改不动。
_CHANGE_FIELDS = ("name", "status", "module_id", "project_public", "owner_id",
                  "description", "tags", "version_id")


async def _module_names(db, module_ids: set[str]) -> dict[str, str]:
    """模块 id→名（一次 IN 查，同 `_APP_USER` 的 table() 手法——契约 1 不许 import 别家 ORM）。

    查不到的（模块已删）留在 dict 外，由 `_label` 回落成「已删除 xxxxxxxx」：模块查不到
    名字和「没分到模块」是两件事，都画「—」就是把前者伪装成后者。
    """
    wanted = sorted({str(i) for i in module_ids if i})
    if not wanted:
        return {}
    return {
        str(r[0]): str(r[1]) for r in (await db.execute(
            select(_MODULE_NAME.c.id, _MODULE_NAME.c.name).where(_MODULE_NAME.c.id.in_(wanted))
        )).all()
    }


# changes 里存 id 的三个字段 → 用哪本名字表换。存 id 不存名（名字会变，三个先例读面
# 全是现查），但**裸 id 在时间线上没人读得懂**，所以读出时统一换名。
_ID_FIELD_KIND = {"owner_id": "user", "module_id": "module", "version_id": "version"}


def _label(names: dict[str, str], raw: Any) -> Any:
    if not raw:
        return None
    return names.get(str(raw)) or f"已删除 {str(raw)[:8]}"


def _change_row(row: ObjectChange, names: dict[str, dict[str, str]]) -> schemas.ApiDefChangeOut:
    """流水行 → 出参：把 changes 里的 id 换成人读名，键名与其余字段一个不动。

    `names` 是 {"user": …, "module": …, "version": …} 三本现查的表（读面一次批量查齐，
    不逐行问）。脱敏写在写入侧（`_request_view`），换名写在读出侧——后者跟着改名走，
    前者是不可变事实的一部分，不能今天读一个值明天读另一个。
    """
    changes = None
    if row.changes:
        changes = []
        for c in row.changes:
            kind = _ID_FIELD_KIND.get(str(c.get("field")))
            if kind is None:
                changes.append(c)
                continue
            changes.append({**c, "from": _label(names[kind], c.get("from")),
                            "to": _label(names[kind], c.get("to"))})
    return schemas.ApiDefChangeOut(
        id=row.id, seq=row.seq, action=row.action, entry=row.entry,
        actor_id=row.actor_id, actor_name=names["user"].get(row.actor_id or ""),
        ts=schemas.iso(row.ts), changes=changes,
    )


def _ids_by_kind(changes: list[dict]) -> dict[str, set[str]]:
    """一批 changes 里需要换名的 id，按名字表分桶（读面据此一次批量查齐三本表）。"""
    out: dict[str, set[str]] = {"user": set(), "module": set(), "version": set()}
    for c in changes:
        kind = _ID_FIELD_KIND.get(str(c.get("field")))
        if kind is None:
            continue
        for key in ("from", "to"):
            v = c.get(key)
            if v:
                out[kind].add(str(v))
    return out


def _produced(e: ApiDefinition) -> list[schemas.ProducedRef]:
    # ProducedRef 而不是同形 dict：ApiDefOut.produced 声明的就是 list[ProducedRef]。
    # dict 也能被 pydantic 校验过，但类型检查器只能报「dict 不是 ProducedRef」，
    # 而字段声明本身就在说这件事——按声明构造才对（序列化出来一字不差）。
    return [schemas.ProducedRef(kind="api_definition", id=e.id, name=e.name,
                              link="/api/definition/" + e.id)]


def _out(e: ApiDefinition, produced: bool = False, owner_name: str | None = None,
         version_name: str | None = None) -> schemas.ApiDefOut:
    return schemas.ApiDefOut(
        id=e.id, project_id=e.project_id, module_id=e.module_id, name=e.name, protocol=e.protocol,
        method=e.method, path=e.path,
        request=e.request, status=e.status, version=e.version,
        owner_id=e.owner_id, owner_name=owner_name, project_public=e.project_public,
        description=e.description, tags=split_tags(e.tags),
        version_id=e.version_id, version_name=version_name,
        updated_at=schemas.iso(e.updated_at),
        created_at=schemas.iso(e.created_at),
        produced=(_produced(e) if produced else []),
    )


async def _followed_def_ids(db, def_ids: list[str], user_id: str) -> set[str]:
    """D333：一页一条 IN 查完「我关注了哪几个接口」，不逐行问（同 functional D234 口径）。"""
    if not def_ids or not user_id:
        return set()
    rows = (await db.execute(select(ApiDefinitionFollower.definition_id).where(
        ApiDefinitionFollower.definition_id.in_(def_ids),
        ApiDefinitionFollower.user_id == user_id))).scalars().all()
    return set(rows)


async def _def_follower_count(db, definition_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(ApiDefinitionFollower).where(
        ApiDefinitionFollower.definition_id == definition_id))).scalar_one())


def _norm_method(m: str) -> str:
    m = m.upper()
    if m not in {"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"}:
        raise ApiError("validation_failed", "不支持的 HTTP 方法：" + m, 422, {"method": m})
    return m


def _write_protocol(value: str | None) -> str:
    """写入口的协议归一：非法值/未上线协议都是 422 人话（不落一个跑不了的库行）。"""
    try:
        protocol = normalize_protocol(value)
        require_enabled(protocol)
    except ProtocolSpecError as exc:
        raise ApiError("validation_failed", str(exc), 422, {"protocol": value}) from exc
    return protocol


def _validation_text(exc: Exception) -> str:
    """Pydantic 的 loc/msg 压成一句人话；非 Pydantic 异常原样带出。"""
    if isinstance(exc, ValidationError):
        parts = []
        for err in exc.errors():
            loc = ".".join(str(p) for p in err.get("loc", ()))
            parts.append((loc + "：" if loc else "") + str(err.get("msg", "")))
        return "；".join(parts) or str(exc)
    return str(exc)


def _normalize_request(protocol: str, raw: dict[str, Any] | None) -> dict[str, Any] | None:
    try:
        return protocol_schemas.normalize_request(protocol, raw)
    except ValueError as exc:
        raise ApiError("validation_failed", "请求配置不合法：" + _validation_text(exc), 422,
                       {"protocol": protocol}) from exc


def _identity(protocol: str, request: dict[str, Any] | None) -> tuple[str, str]:
    """非 HTTP 的展示投影；缺关键配置（没有 host/数据源）时 422，不造空投影行。"""
    try:
        return derive_identity(protocol, request)
    except ProtocolSpecError as exc:
        raise ApiError("validation_failed", str(exc), 422, {"protocol": protocol}) from exc


def _created_status(wanted: str | None, req: dict[str, Any] | None) -> str:
    """D400：创建的 status——不指定就按「有没有请求配置」推导（既有行为，老客户端零变化）。

    指定 `complete` 但没请求配置 → 422：这条判据与 update 侧同一条，两边都拦的是同一件事
    （绿色状态点在骗人）。指定 `draft` 则有请求也照收：MS 的「完整」是人的结论，不是
    「附件齐了」的推论——请求配好了但这版还没写完，是真意图。
    """
    if wanted is None:
        return "complete" if req else "draft"
    if wanted == "complete" and not req:
        raise ApiError("validation_failed", "没有请求配置的接口不能标记为完整", 422,
                       {"status": wanted})
    return wanted


async def _dup_in_version(db, project_id: str, name: str,
                          version_id: str | None) -> ApiDefinition | None:
    """0124 约束 replace 后的重名检查：作用域从「项目内」收窄到「同版本内」。

    旧约束 (project_id, name) 换成 (project_id, name, version_id) 后，跨版本同名是合法的
    （MS 语义：同一条接口的多个版本行），重名只在**同一版本内**才算冲突。
    ⚠ MySQL 唯一索引对 NULL 放行：version_id=NULL 的行彼此不受 DB 约束保护，
    这里用 version_id IS NULL 单独查一把兜底（同版本 NULL 同名照样拦）。
    多行命中取 .first()：约束 replace 前可能已有多版本同名行存量，scalar_one_or_none
    会 MultipleResultsFound → 500，这里必须容忍多行。
    """
    conds = [ApiDefinition.project_id == project_id, ApiDefinition.name == name]
    conds.append(ApiDefinition.version_id.is_(None) if version_id is None
                 else ApiDefinition.version_id == version_id)
    return (await db.execute(select(ApiDefinition).where(*conds).limit(1))).scalar_one_or_none()


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_create",
    description="创建 API 接口定义（request 为 §7.1 请求对象；name+project 唯一）",
    http={"method": "POST", "path": "/api-definitions", "tags": ["api_test"], "status": 201},
)
async def api_definition_create(payload: schemas.ApiDefCreateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    # 两道门成对、同序（归档 → 配额），且都抢在逐条校验（重名）之前：先答「这个地方
    # 能不能长新资产」，再答「这一条行不行」。反过来的话，配额已满的项目里用户会先被
    # 告知「接口名已存在，请改名」，改完再撞 409——白跑一趟，而且那趟白跑会让他以为
    # 409 是改名改出来的。抢在前面的每一条文案都指向唯一能解开的动作（解除归档 / 找
    # 管理员调配额）。位置口径全仓同一个形状（紧接 ensure_project_access、每个创建入口
    # 一行），便于逐点对审——见 shared/project_gate 与 shared/quota_gate 的文件头。
    await quota_gate(ctx, payload.project_id, kind="api", module="api")
    # 0124：重名检查作用域收窄到「同版本内」（跨版本同名合法）。先解析版本再查重，
    # 否则查重的作用域和落库的版本对不上。
    vid = await resolve_version_id(ctx.db, payload.project_id, payload.version_id)
    dup = await _dup_in_version(ctx.db, payload.project_id, payload.name, vid)
    if dup is not None:
        msg = "接口名在回收站占位，请先恢复或改名" if dup.status == "recycled" else "接口名已存在"
        raise ApiError("conflict", msg, 409, {"name": payload.name})
    protocol = _write_protocol(payload.protocol)
    if protocol == "http":
        method = _norm_method(payload.method)
        path = payload.path
        req = _normalize_request(protocol, payload.request)
    else:
        # 非 HTTP 不支持草稿：没有请求配置就没有可展示/可执行的接口。
        if payload.request is None:
            raise ApiError("validation_failed", "非 HTTP 接口必须填写请求配置（不支持草稿）", 422,
                           {"protocol": protocol})
        req = _normalize_request(protocol, payload.request)
        # method/path 是后端派生投影：客户端传来的值不参与（TCP→host:port，SQL→数据源）
        method, path = _identity(protocol, req)
    e = ApiDefinition(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                      protocol=protocol, method=method, path=path, request=req,
                      status=_created_status(payload.status, req),
                      owner_id=await _assignee(ctx.db, payload.project_id, payload.owner_id,
                                               ctx.user_id), project_public=payload.project_public,
                      version_id=vid,
                      # 0124：首版行 ref_id=id（同 MS createNewVersionOrNot 首版语义）
                      ref_id=new_id(),
                      description=payload.description, tags=join_tags(payload.tags))
    ctx.db.add(e)
    await ctx.db.commit()
    # 出参与列表/单查同形：owner_name 当场查一次（创建人就是 ctx.user_id，一条带 =d 的 SELECT）。
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    return _out(e, produced=True, owner_name=names.get(e.owner_id or ""),
                version_name=vnames.get(e.version_id or ""))


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_copy",
    description="复制 API 接口定义（副本进本项目；可指定新名称与目标模块；只复制定义不带用例）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/copy", "tags": ["api_test"],
          "status": 201},
    tool=False,
)
async def api_definition_copy(payload: schemas.ApiDefCopyIn,
                              ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    # 复制是**造新资产**，所以创建侧的三道门一道都不能少（归档 / 配额 / 重名），
    # 顺序也照 api_definition_create：先答「这个地方能不能长新资产」，再答「这一条行不行」。
    # 漏掉 quota_gate 的后果很具体：配额已满的项目里复制会静默长出一行，
    # 于是「配额拦得住新建、拦不住复制」，而复制在界面上就是更快的那条新建路径。
    await quota_gate(ctx, payload.project_id, kind="api", module="api")
    src = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(src, ctx, what="接口定义不存在")
    if src.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": src.id})
    name = (payload.name or f"{src.name} - 副本").strip()
    if not name:
        raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
    # 0124：副本落库的版本先定下来，重名检查才能作用域到「同版本内」（跨版本同名合法）。
    target_vid = src.version_id or await resolve_version_id(ctx.db, payload.project_id, None)
    dup = await _dup_in_version(ctx.db, payload.project_id, name, target_vid)
    if dup is not None:
        # 与 create 同一段文案与同一种 409：回收站里占着同名行的情况下，
        # 只说「已存在」会让人去改一个并不存在冲突的名字。
        msg = "接口名在回收站占位，请先恢复或改名" if dup.status == "recycled" else "接口名已存在"
        raise ApiError("conflict", msg, 409, {"name": name})
    # 三态落点：没声明 module_set 就跟随源所在模块；声明了就用 module_id，**包括 null**
    # （null 在这里是「未分类」这个真实落点，不是「没填」）。写成
    # `src.module_id if payload.module_id is None else payload.module_id` 的话，
    # 「复制到未分类」这条路径物理上发不出去——见 schemas.ApiDefCopyIn 的注释。
    module_id = payload.module_id if payload.module_set else src.module_id
    if module_id is not None:
        # 目标模块必须是本项目模块树上的节点（_mod 自带 404/422），否则副本会挂在一个
        # 模块树画不出来、按模块筛选又筛不到的悬空 id 上。
        await _mod(ctx.db, payload.project_id, module_id)
    e = ApiDefinition(
        project_id=payload.project_id, module_id=module_id, name=name,
        # protocol/method/path 逐字照搬：method/path 对非 HTTP 是**后端派生投影**（D399），
        # 源行存的已经是派生结果；这里再跑一遍派生只会让「协议已下线」的老行复制不出来，
        # 而用户手里的源是真实存在的，那种拒绝没有可解开的动作。
        protocol=src.protocol, method=src.method, path=src.path,
        # request 是 JSON 列：不 deepcopy 的话副本与源**共享同一个 dict**，
        # 之后编辑其一会通过 ORM 的脏检查改动另一行。
        request=copy.deepcopy(src.request),
        status=src.status,
        # version 是**乐观锁整数**、不是发布版本（见 models.py 的类注释）：它是这一行的修订计数，
        # 副本是全新的第 1 版。照搬源行的 7 等于宣称「这份副本已经改过 7 次」，
        # 变更记录（api_definition_change_list）里却一条都没有——那是假历史。
        version=1,
        owner_id=ctx.user_id,  # 谁复制谁负责，与新建的默认责任人同口径
        project_public=src.project_public,
        description=src.description, tags=src.tags,
        # 版本归属：源有版本就跟着源（同一批资产待在同一版本下是用户预期）；
        # 源是 NULL（老数据/版本开关关着时建的）才落项目默认版本 —— 与 perf_case_copy 同判据。
        version_id=target_vid,
        # 0124：副本是独立的新版本线，ref_id=新 id（不继承源——那是 create_version 的语义，
        # 见 version_services.api_definition_create_version；复制=另起一条线，同 MS batchCopy 的「另存为」）
        ref_id=new_id(),
        sort=0,  # 0 = 从未排过序，列表 ORDER BY 把副本排到最后（不插进用户手工排好的序列里）
    )
    ctx.db.add(e)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    return _out(e, produced=True, owner_name=names.get(e.owner_id or ""),
                version_name=vnames.get(e.version_id or ""))


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_batch_copy",
    description=("批量复制 API 接口定义（对位 MS ApiDefinitionController.batchCopy）：预检全有或全无，"
                  "复制逐条进行并逐条回报失败；只复制定义不带用例（与单条 api_definition_copy 同语义）。"),
    http={"method": "POST", "path": "/api-definitions/batch-copy", "tags": ["api_test"]},
    tool=False,
)
async def api_definition_batch_copy(payload: schemas.ApiDefBatchCopyIn,
                                    ctx) -> schemas.ApiDefBatchCopyOut:
    """D698：替代前端 N 次单复制（对照 api_case_batch_run 的两段式）。

    - **预检全有或全无**：重复 id、不存在/已回收、当前用户不可见 → 当场整批拒，一条都不复制。
      这几类全是「点开批次就能知道」的事实，没有理由留到执行期（api_case_batch_run 同一条理由）。

    - **复制阶段逐条 commit**：与单条 api_definition_copy 同口径——每条都是独立造新资产，
      第 3 条撞重名/配额满时前 2 条已落库，回滚只会得到「界面说复制了、库里查无」的半批。
      失败的用 `failed` 逐条说明，不假装整批成功。

    - **`len(copied) + len(failed) == 去重后请求条数`** 是被测试钉住的不变式。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)

    # 预检①：重复 id 整批拒（与 api_case_batch_run 同款）
    uniq = list(dict.fromkeys(payload.definition_ids))
    if len(uniq) != len(payload.definition_ids):
        raise ApiError("validation_failed", "definition_ids 不能重复", 422,
                      {"duplicates": [i for i in set(payload.definition_ids)
                                       if payload.definition_ids.count(i) > 1]})

    # 预检②：逐条取行 + 可见性 + 非回收，任一不过整批拒（_fetch 自带 404，回收态点名）
    srcs: list[ApiDefinition] = []
    for did in uniq:
        src = await _fetch(ctx.db, payload.project_id, did)
        assert_row_visible(src, ctx, what="接口定义不存在")
        if src.status == "recycled":
            raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": did})
        srcs.append(src)

    # 目标模块声明位（批次级）：先校验一次，避免每条都重复校验同一悬空 id
    if payload.module_set and payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)

    out = schemas.ApiDefBatchCopyOut()
    for src in srcs:
        try:
            # 复制是造新资产，创建侧三道门一道都不能少（与单条同口径）：配额 / 重名。
            await quota_gate(ctx, payload.project_id, kind="api", module="api")
            name = f"{src.name} - 副本".strip()
            if not name:
                raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": name})
            # 0124：与单条 copy 同口径——重名作用域收窄到「同版本内」（跨版本同名合法）
            target_vid = src.version_id or await resolve_version_id(ctx.db, payload.project_id, None)
            dup = await _dup_in_version(ctx.db, payload.project_id, name, target_vid)
            if dup is not None:
                msg = "接口名在回收站占位，请先恢复或改名" if dup.status == "recycled" else "接口名已存在"
                raise ApiError("conflict", msg, 409, {"name": name})
            module_id = payload.module_id if payload.module_set else src.module_id
            e = ApiDefinition(
                project_id=payload.project_id, module_id=module_id, name=name,
                protocol=src.protocol, method=src.method, path=src.path,
                request=copy.deepcopy(src.request),
                status=src.status,
                version=1,
                owner_id=ctx.user_id,
                project_public=src.project_public,
                description=src.description, tags=src.tags,
                version_id=target_vid,
                # 0124：副本是独立的新版本线（与单条 copy 同口径），ref_id=新 id
                ref_id=new_id(),
                sort=0,
            )
            ctx.db.add(e)
            await ctx.db.commit()
            names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
            vnames = await version_names(ctx.db, e.project_id, {e.version_id})
            out.copied.append(_out(e, produced=True, owner_name=names.get(e.owner_id or ""),
                                   version_name=vnames.get(e.version_id or "")))
        except ApiError as exc:
            # 只 catch ApiError：别的异常（传输层炸、ORM bug）必须原样抛，不掩盖故障。
            out.failed.append(schemas.ApiDefBatchCopyFailed(
                definition_id=src.id, code=exc.code, message=str(exc)))
    return out


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_list",
    description="列出项目下的 API 接口定义（filter 传高级搜索条件 JSON："
                "{search_mode: AND|OR, conditions: [{field, operator, value}]}，"
                "可筛字段与操作符见 /filter-meta?view_type=api）",
    http={"method": "GET", "path": "/api-definitions", "tags": ["api_test"], "status": 200},
)
async def api_definition_list(payload: schemas.ApiDefListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    # 定义 status = draft/complete/recycled 三态：正常视图 = 非回收（draft/complete 都算），回收视图 = recycled
    #
    # 高级搜索（D47-a）：`parse` 回**单个**谓词，与可见性谓词并排在同一个 where 里
    # （SQLAlchemy 的多个 where 参数是 AND，OR 条件组因此关在自己的括号里）。
    # tests/test_d47a_list_filters.py 的 test_or_does_not_leak_invisible_rows 用别人的
    # 私有行做靶子钉这一行：结果里多出一行私有数据，它就红。
    #
    # D47-b 步 4a 的两路新谓词同样只是往同一个 where 里追加，口径逐字继承上面那段：
    # - module_ids：前端把「选中节点 + 全部子孙」（MS 语义：点模块看整棵子树，owner 裁定
    #   推翻 T23/R120 的直属旧口径）算好后发来。None = 不加这一路；[] = `IN (NULL)`，
    #   对任何行都不成立——**含 module_id 为 NULL 的未分类行**，空集就是空集。
    # - keyword：name/path/tags/description 四列的 OR 包含，`self_group()` 自己把 OR 关进
    #   括号（与 filters.build_conditions 同一条纪律：单独 compile 的 or_ 不带括号，括号必须
    #   是我们能自己钉住的性质）。转义复用 filters._like + ESCAPE '\`：用户敲的 %/_ 是字面量。
    #   **没有「编号」列可搜**：MS 匹配的 num 在本库的 api_definition 里不存在
    #   （列集见 models.py），而 id 是 36 位 uuid——按它做子串搜索只会搜出零行，不造这个假能力。
    clauses: list[Any] = [
        ApiDefinition.project_id == payload.project_id, visible_clause(ApiDefinition, ctx),
        ApiDefinition.status == "recycled" if payload.recycled else ApiDefinition.status != "recycled",
        API_LIST_FILTER.parse(payload.filter),
    ]
    if payload.module_ids is not None:
        clauses.append(ApiDefinition.module_id.in_(payload.module_ids))
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()  # 全空白 = 没筛选；两端空白不进入匹配（用户看不见也删不掉的空格）
        clauses.append(or_(
            ApiDefinition.name.like(f"%{_like(kw)}%", escape="\\"),
            ApiDefinition.path.like(f"%{_like(kw)}%", escape="\\"),
            ApiDefinition.tags.like(f"%{_like(kw)}%", escape="\\"),
            ApiDefinition.description.like(f"%{_like(kw)}%", escape="\\"),
        ).self_group())
    # D286：标签精确筛选（FIND_IN_SET，不是 LIKE——「bug1」不被「bug」命中）；
    # 全空白 = 不过滤。与 keyword 并行 AND：关键字是「找一找」，tag 是「就这一档」。
    if payload.tag and payload.tag.strip():
        clauses.append(func.find_in_set(payload.tag.strip(), ApiDefinition.tags) > 0)
    # D295：版本筛选（None = 全部版本，含未绑版本的存量行）
    if payload.version_id:
        clauses.append(ApiDefinition.version_id == payload.version_id)
    # D399：协议筛选（None = 全部协议）。只做词表校验，不要求 enabled——
    # 筛一个未上线协议得到空列表是诚实的，拒绝筛选反而是假限制。
    if payload.protocol:
        try:
            clauses.append(ApiDefinition.protocol == normalize_protocol(payload.protocol))
        except ProtocolSpecError as exc:
            raise ApiError("validation_failed", str(exc), 422, {"protocol": payload.protocol}) from exc
    # D333：只看我关注的（视图轴）。子查询按 (user, project) 收，所以「我在 A 项目关注的」
    # 不会漏进 B 项目的列表——project_id 冗余列在这条 SQL 上就是干这个的。
    if payload.followed_by_me:
        clauses.append(ApiDefinition.id.in_(
            select(ApiDefinitionFollower.definition_id).where(
                ApiDefinitionFollower.user_id == ctx.user_id,
                ApiDefinitionFollower.project_id == payload.project_id)))
    stmt = (
        select(ApiDefinition)
        .where(*clauses)
        # 2026-12-11：页码模式按手工顺序（sort=0 排最后）；键集模式仍按 id——
        # 游标谓词是 `id > cursor`，ORDER BY 不是 id 会跳行（前端列表用页码模式）。
        .order_by(*((*sort_key(ApiDefinition), ApiDefinition.id)
                    if payload.current is not None else (ApiDefinition.id,)))
    )
    # D47-b 步 4b：cursor 与 current 二选一（同 report_list/run_record_list）。
    # 「我在哪」的两套真相一起到场是调用方的 bug，静默择一会把错位藏进翻页里，所以大声 400。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        # 页码模式在**同一条已排序 stmt** 上 OFFSET：ORDER BY 与键集逐字同一条（判据 5），
        # 且 total 与 items 用的是同一份 clauses——筛选在前、数数在后，MS 的 PageHelper 同构。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=ApiDefinition.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    # 「负责人」列的名字：分页出结果后按页内 owner_id 去重一次 IN 查（手法 B，
    # 同 adb_case_list 的 updated_by_name），不改 paginate 的 join 形状。
    names = await _user_names(ctx.db, {e.owner_id for e in page.items if e.owner_id})
    vnames = await version_names(ctx.db, payload.project_id, {e.version_id for e in page.items})
    # D333：「我关注了没」一页一次 IN 查完（不逐行 N+1），再按行贴到出参上。
    followed = await _followed_def_ids(ctx.db, [e.id for e in page.items], ctx.user_id)
    return Page(items=[schemas.ApiDefListRowOut(
                            **_out(e, owner_name=names.get(e.owner_id or ""),
                                   version_name=vnames.get(e.version_id or "")).model_dump(),
                            followed=e.id in followed) for e in page.items],
                next_cursor=page.next_cursor, total=page.total)


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_doc_page",
    description="D341/A18（§137.2）站内「文档」视图：页码分页 + module_ids/definition_ids 过滤，"
                "每行是文档卡片投影（复用列表行 ApiDefListRowOut，含 request 供前端渲染）。"
                "读类动作故 perm 以 :read 结尾；不新增数据模型，也不做服务端 HTML 导出"
                "（那是 api_doc 分享链接的活，两个出口＝两个真相源）。",
    http={"method": "GET", "path": "/api-definitions/doc-page", "tags": ["api_test"], "status": 200},
)
async def api_definition_doc_page(payload: schemas.ApiDefDocPageIn, ctx) -> schemas.ApiDefDocPageOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    # 谓词与 api_definition_list 的「非回收 + 可见性」两路逐字相同（同一把尺，文档视图不能
    # 把回收行/别人私有行漏进阅读面）；但**不带** API_LIST_FILTER.parse——高级搜索是运营检索轴，
    # 文档阅读面不接受（§137.2 裁定 (b) 的边界）。
    clauses: list[Any] = [
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.status != "recycled",
        visible_clause(ApiDefinition, ctx),
    ]
    if payload.module_ids is not None:
        clauses.append(ApiDefinition.module_id.in_(payload.module_ids))
    if payload.definition_ids is not None:
        clauses.append(ApiDefinition.id.in_(payload.definition_ids))
    stmt = select(ApiDefinition).where(*clauses).order_by(ApiDefinition.id)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    # 页码模式的 paginate_page 必给 total（页脚就是它）；键集路径才留 None。这里断言守住
    # 「文档视图是页码口径」——不拿 `or 0` 把缺失 total 悄悄读成「库里 0 条」。
    assert page.total is not None
    total = page.total
    # 行投影与列表行同一套（_out + owner/version 名回填）：文档卡片要渲染 request，
    # 且「负责人/版本名」在列表与文档两页必须说同一句话（同一真相源）。
    names = await _user_names(ctx.db, {e.owner_id for e in page.items if e.owner_id})
    vnames = await version_names(ctx.db, payload.project_id, {e.version_id for e in page.items})
    items = [schemas.ApiDefListRowOut(
        **_out(e, owner_name=names.get(e.owner_id or ""),
               version_name=vnames.get(e.version_id or "")).model_dump(),
        followed=False) for e in page.items]
    return schemas.ApiDefDocPageOut(
        items=items, total=total, current=payload.current, size=payload.size)


# D276：接口列表的用例规模批量投影。run_record 用表名反射（不 import execution 的模型，
# 跨域零横向 import 的既有纪律；testplan 的 _link_results 同款）。
_RUN_RECORD = table("run_record", column("project_id"), column("subject_type"),
                    column("subject_id"), column("status"))
# D325：fake_error 计入「已执行」但不计入通过（口径同 MeterSphere 的
# executedCount = 未通过 + 误报 + 通过）；也不进 _FAILING——误报不是失败。
_TERMINAL = ("passed", "failed", "error", "fake_error")
_FAILING = ("failed", "error")
_INFLIGHT = ("queued", "running")
# D370：cancelled **单独**成一格，与 _TERMINAL 并列而不并入——并入会让「全取消」的用例
# 落进结论链的 `elif executed → fake_error`（把「没跑成」谎报成「误报」，§177.5 第 5 条
# 明令禁止）。这里只在 WHERE 里多取一行让 `seen` 认得 cancelled，计数与结论各走各的：
# 不喂 executed、不喂 passed/failed，只喂出参 `cancelled` 格 + 结论链新增的 cancelled 值。
_CANCELLED = ("cancelled",)


@service(
    perm="api:def:read",
    effect="read",
    name="api_def_case_summary_batch",
    description="接口列表的用例规模批量投影（当前页一次：用例数/已执行/通过/失败/通过率/聚合结果；"
    "只回仍存在且可见的接口，total 供对账）",
    http={"method": "POST", "path": "/api-def-case-summary-batch",
          "tags": ["api_test"], "status": 200},
)
async def api_def_case_summary_batch(
    payload: schemas.ApiDefCaseSummaryIn, ctx,
) -> schemas.ApiDefCaseSummaryBatchOut:
    """批量算「每个接口下有多少用例、跑到哪了」。

    判据（与计划状态同一条保守口径）：
    - 一个用例只要出现过 failed/error 就算失败（不看最后一次，历史失败不被后一次通过抹掉）；
    - 有任一执行中且无失败 → running；没有终态也没有执行中 → none；
    - 全部用例执行过且全过 → passed；部分执行过且全过 → partial（比把部分当全部诚实）；
    - D325：跑过但没通过（全被误报规则吃掉），或全跑完且其余是误报 → fake_error。
      误报既不是失败也不是通过，借用 none/partial 都是新造的谎。
    `case_count` 只数**非回收**用例（回收站里的用例不算这个接口的可执行规模）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.definition_ids))
    def_ids = set((await ctx.db.execute(select(ApiDefinition.id).where(
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.id.in_(ids),
        visible_clause(ApiDefinition, ctx),
    ))).scalars().all())
    cases = (await ctx.db.execute(select(ApiCase.id, ApiCase.definition_id).where(
        ApiCase.project_id == payload.project_id,
        ApiCase.definition_id.in_(sorted(def_ids)),
        ApiCase.status != "recycled",
    ))).all() if def_ids else []
    by_def: dict[str, list[str]] = {}
    for case_id, def_id in cases:
        by_def.setdefault(def_id, []).append(case_id)
    # 每个用例的「出现过哪些终态/执行中」——distinct 把历史多次运行压成 ≤5 行/用例。
    case_ids = [case_id for case_id, _def_id in cases]
    seen: dict[str, set[str]] = {}
    for i in range(0, len(case_ids), 300):  # SQLite 999 参数上限（同 testplan _link_results）
        chunk = case_ids[i:i + 300]
        for sid, st in (await ctx.db.execute(
            select(_RUN_RECORD.c.subject_id, _RUN_RECORD.c.status)
            .where(_RUN_RECORD.c.project_id == payload.project_id,
                   _RUN_RECORD.c.subject_type == "api_case",
                   _RUN_RECORD.c.subject_id.in_(chunk),
                   _RUN_RECORD.c.status.in_(_TERMINAL + _INFLIGHT + _CANCELLED))
            .distinct()
        )).all():
            seen.setdefault(str(sid), set()).add(str(st))
    items: list[schemas.ApiDefCaseSummaryOut] = []
    for def_id in ids:
        if def_id not in def_ids:
            continue  # 被删/不可见：不回摘要，前端画「—」
        cids = by_def.get(def_id, [])
        passed = failed = running = executed = cancelled = 0
        for cid in cids:
            sts = seen.get(cid, set())
            if sts & set(_FAILING):
                failed += 1
            elif sts & set(_INFLIGHT):
                running += 1
            if sts & set(_TERMINAL):
                executed += 1
                # 「执行过」不等于「通过」：D325 前 terminal 里除去失败只剩通过，
                # 「非失败即通过」等价于「有 passed」；加入 fake_error 后不再等价——
                # 一条只跑出误报的用例会被算进通过率分子。所以两条都问：有 passed
                # 且从没 failed/error（保守口径不变：历史失败不被后一次通过抹掉）。
                if "passed" in sts and not (sts & set(_FAILING)):
                    passed += 1
            elif sts & set(_CANCELLED):
                # D370：有取消记录且没有一条终态结论 ⇒ 这条用例「跑过但被取消」。
                # 与「从没跑过」（sts 为空）分开：它不进 executed（cancelled 不在
                # _TERMINAL），只单独占 cancelled 格，让列表画得出「取消过」。
                cancelled += 1
        n = len(cids)
        if n == 0:
            result = "none"
        elif failed:
            result = "failed"
        elif running:
            result = "running"
        elif passed == n:
            result = "passed"
        elif passed and executed < n:
            result = "partial"
        elif executed:
            # 跑到终态但没有一条通过（全被误报规则吃掉），或全跑完且其余是误报。
            # D325 前 terminal 里除去失败只剩通过，这两条腿不存在；若这里仍回落 "none"
            # 会把「跑过且全是已知问题」演成「未执行」，若回落 "partial" 会把全跑完演成
            # 「部分执行」——两条都是新造的谎，所以给它自己的值。
            result = "fake_error"
        elif cancelled:
            # D370：本定义没有任何终态结论、也没有执行中，但有用例被取消过。
            # 与 fake_error 并列而不复用它（§177.5 第 5 条：cancelled 不许进 _TERMINAL，
            # 否则全取消的用例会落进 `elif executed → fake_error` 谎报成误报）。
            # 只有这条（全取消、无结论）才到 cancelled；「没跑过」仍回落 none。
            result = "cancelled"
        else:
            result = "none"
        items.append(schemas.ApiDefCaseSummaryOut(
            definition_id=def_id, case_count=n, executed=executed, passed=passed,
            failed=failed, running=running, cancelled=cancelled,
            case_pass_rate=(passed / n if n else 0.0), result=result,
        ))
    return schemas.ApiDefCaseSummaryBatchOut(items=items, total=len(items))


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_get",
    description="获取单个 API 接口定义",
    http={"method": "GET", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_get(payload: schemas.ApiDefGetIn,
                             ctx) -> schemas.ApiDefDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": e.id})
    # 单查同样把 id→名换掉（一次带 =d 的 SELECT，不是 N+1）：
    # 出参形状与列表一致，前端详情/其它消费方不用各自再想办法认人。
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    # D333：详情回答「我关注了没 / 几个人关注」——这两问列表里算过一半（followed），
    # 人数只在详情算，因为列表画不出这列，一页一次 COUNT 是纯浪费。
    followed = await _followed_def_ids(ctx.db, [e.id], ctx.user_id)
    return schemas.ApiDefDetailOut(
        **_out(e, owner_name=names.get(e.owner_id or ""),
               version_name=vnames.get(e.version_id or "")).model_dump(),
        followed=e.id in followed, follower_count=await _def_follower_count(ctx.db, e.id))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_sort",
    description="接口列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/api-definitions/sort", "tags": ["api_test"], "status": 200},
)
async def api_definition_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, ApiDefinition,
        (ApiDefinition.project_id == payload.project_id,
         visible_clause(ApiDefinition, ctx),
         ApiDefinition.status != "recycled"),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_update",
    description="更新 API 接口定义（乐观锁：version 不匹配 → 409 conflict）",
    http={"method": "PATCH", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_update(payload: schemas.ApiDefUpdateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站，请先恢复）", 404, {"definition_id": e.id})
    if e.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": e.version, "your_version": payload.version})
    # 变更流水的旧值快照：必须在动手**之前**取（口径逐字同 env_update / functional_case_update）。
    # 下面不逐条 append，而是全部改完后按列比「现在和刚才一样吗」——只收真变了的，
    # 一次什么都没改的保存不往时间线上塞空流水（record_change 对空 changes 返回 0、不落行）。
    old = {f: getattr(e, f) for f in _CHANGE_FIELDS}
    old_request_view = _request_view(e.request)
    if payload.name is not None:
        e.name = payload.name
    # D399：协议创建后不可改（改协议 = 换一种资产，请新建）；显式传同值不算冲突。
    if payload.protocol is not None:
        wanted = _write_protocol(payload.protocol)
        if wanted != e.protocol:
            raise ApiError("conflict", "协议创建后不可修改（请新建接口）", 409,
                           {"protocol": e.protocol, "requested": wanted})
    # 非 HTTP 的 path 是后端派生投影：客户端传值不参与（HTTP 路径照旧可改）
    if payload.path is not None and e.protocol == "http":
        e.path = payload.path
    if payload.request is not None:
        req = _normalize_request(e.protocol, payload.request)
        assert req is not None  # raw 非 None ⇒ normalize 必给 dict
        e.request = req
        if e.protocol == "http":
            e.method = req["method"]
        else:
            e.method, e.path = _identity(e.protocol, req)
        e.status = "complete"
    # D400：状态显式覆盖放在 request 之后——「完整」的含义是**有请求配置**，所以
    # 没请求的接口写 complete 直接 422，而不是让它带着空 request 亮起绿色状态点。
    # 反过来（有 request 但标 draft）是合法意图：这版还没写完。
    if payload.status is not None:
        if payload.status == "complete" and not e.request:
            raise ApiError("validation_failed", "没有请求配置的接口不能标记为完整", 422,
                           {"status": payload.status})
        e.status = payload.status
    if payload.module_id is not None:
        e.module_id = payload.module_id
    if payload.project_public is not None:
        e.project_public = payload.project_public
    # D400：责任人三态（与 functional D281 同款），非空才校验成员资格——null 是「取消指派」。
    if payload.owner_set:
        e.owner_id = await _assignee(ctx.db, e.project_id, payload.owner_id, None)
    # D282：说明三态 + 标签 None=不改 / []=清空
    if payload.description_set:
        e.description = payload.description
    if payload.tags is not None:
        e.tags = join_tags(payload.tags)
    # D295：版本三态（version_set=true 时 version_id 可为 null 清空）
    # D296：非空才校验存在性——null 是「解绑」，不需要一个存在的版本。
    if payload.version_set:
        if payload.version_id:
            await assert_version(ctx.db, e.project_id, payload.version_id)
        e.version_id = payload.version_id
    e.version += 1
    # 变更流水与定义本体**同事务**落库（下面这一次 commit 一并提交）。逐字段只收真变了的：
    # payload 原样送回当前值太常见（表单没动就点保存），按「请求带了就记」写会让一次
    # 只改标题的保存顺带记上「状态没变、负责人没变」——那是噪声，不是历史。
    changes: list[dict[str, Any]] = [
        {"field": f, "from": old[f], "to": getattr(e, f)}
        for f in _CHANGE_FIELDS if old[f] != getattr(e, f)
    ]
    to_request_view = _request_view(e.request)
    if to_request_view != old_request_view:
        # 请求配置是 JSON 结构体：整体记 from/to（摊平成字段级没有稳定 key——参数行可增删
        # 可重排，整体才是事实），与 functional 记 steps 同口径。两侧都过 `_request_view`
        # 脱敏，口令/token 不进这张人人都能读的表。
        changes.append({"field": "request", "from": old_request_view, "to": to_request_view})
    await record_change(
        ctx.db, project_id=e.project_id, object_type=CHANGE_OBJECT_TYPE, object_id=e.id,
        action="api_definition_update", changes=changes or None, actor_id=ctx.user_id,
    )
    await ctx.db.commit()
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    return _out(e, produced=True, owner_name=names.get(e.owner_id or ""),
                version_name=vnames.get(e.version_id or ""))


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_change_list",
    description="接口定义变更历史（object_change 流水，seq 最新在前；含回收站里的定义）",
    http={"method": "GET", "path": "/api-definitions/{definition_id}/changes",
          "tags": ["api_test"], "status": 200},
)
async def api_definition_change_list(payload: schemas.ApiDefChangeListIn,
                                     ctx) -> schemas.ApiDefChangeListOut:
    """接口定义的变更时间线读面（MeterSphere 的「变更记录」页签）。

    为什么不复用 `POST /object-changes`：那张读面的 `_TYPE_READ_PERM` 只认 defect / env，
    未知类型 400，而 objectchange 模块在只读名单里不许我动——功能用例的
    `functional_case_change_list` 就是为同一条理由开的本地读面。查询形状逐字同源：
    同一张表、同样按 (object_type, object_id) 过滤 + seq 降序 + paginate_page 翻页，
    只是权限位换成接口域的读位。

    与那两个读面多出的一层：changes 里的 owner/module/version 存的是 id，这里一次批量
    查齐三本名字表再换成人读名（缺陷/环境流水没有 id 型字段，所以没这层）。

    诚实边界：流水自 api_definition_update 接入 record_change 那天起才有，此前改过多少轮
    没有可考记录——空列表就渲染空态，不编历史。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    # 先确认这条定义在本项目存在（含回收站——回收站里的接口也要能看它自己的历史）。
    # 可见性同单条读：私有定义的时间线不是给项目里随便谁的后门。
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    stmt = (
        select(ObjectChange)
        .where(
            ObjectChange.project_id == payload.project_id,
            ObjectChange.object_type == CHANGE_OBJECT_TYPE,
            ObjectChange.object_id == payload.definition_id,
        )
        .order_by(ObjectChange.seq.desc())
    )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    buckets = _ids_by_kind([c for r in page.items for c in (r.changes or [])])
    for r in page.items:
        if r.actor_id:
            buckets["user"].add(r.actor_id)
    names = {
        "user": await _user_names(ctx.db, buckets["user"]),
        "module": await _module_names(ctx.db, buckets["module"]),
        "version": await version_names(ctx.db, payload.project_id, buckets["version"]),
    }
    return schemas.ApiDefChangeListOut(
        items=[_change_row(r, names) for r in page.items], total=page.total)


async def _fetch(db, project_id: str, definition_id: str) -> ApiDefinition:
    e = (
        await db.execute(select(ApiDefinition).where(ApiDefinition.id == definition_id,
                                                      ApiDefinition.project_id == project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_id": definition_id})
    return e


async def _definition_scenario_refs(ctx, project_id: str, definition_id: str) -> dict | None:
    """定义级的场景引用：场景步骤的 ref 存的是 **case_id**（scenario `_scan_refs` 的
    api_case 分支按 case_ids 匹配，definition_ids 只喂 ui_case/adb_case 步骤），
    所以「场景指着这条接口」在数据上等价于「场景指着它的某条用例」——没有直接指着
    定义的 api 步骤可数，把定义 id 塞进 definition_ids 会是一扇恒为 0 的假门。

    只数未回收用例：已回收用例的步骤本来就跑不动（api_case_resolve 先判用例状态），
    回收定义不会让它坏第二次，拦这种引用只会把人训练成无脑 force；定义软删 +
    restore 全有全无，也不存在数据集 purge 那种「恢复后永久悬空」。

    跨模块口径照旧经注册表（契约 1），这里只是复用同包的 _scenario_refs 壳子。
    """
    # 与 api_debug 里 _visible_case/merge_request 同款延迟导入：不在顶层把两文件的
    # import 图焊死，私有件复用留在调用点。
    from app.modules.api_test.case_services import _scenario_refs

    assert ctx.db is not None
    case_ids = list((await ctx.db.execute(
        select(ApiCase.id).where(ApiCase.project_id == project_id,
                                 ApiCase.definition_id == definition_id,
                                 ApiCase.status == "normal"))).scalars().all())
    refs = await _scenario_refs(ctx, project_id, case_ids)
    if not refs:
        return None
    hidden = any(bool(r["hidden"]) for r in refs.values())
    merged: dict[str, dict] = {}
    for r in refs.values():
        for s in r["scenarios"]:
            m = merged.setdefault(s["scenario_id"], {"scenario_name": s["scenario_name"],
                                                     "step_keys": set(s["step_keys"])})
            m["step_keys"].update(s["step_keys"])
    scenarios = [{"scenario_id": sid, "scenario_name": m["scenario_name"],
                  "step_keys": sorted(m["step_keys"])} for sid, m in sorted(merged.items())]
    if hidden:
        # 明细被 scenario_case_refs 抹平后跨用例去重无从谈起：count 取各用例引用数之和，
        # 一个场景引用两条用例时会多算——方向是宁多报不少报，少报会骗人按下删除键。
        return {"count": sum(r["count"] for r in refs.values()), "scenarios": [], "hidden": True}
    return {"count": len(scenarios), "scenarios": scenarios, "hidden": False}


def _blocked_definition(ref: dict, *, definition_id: str) -> ApiError:
    """定义级「被场景引用」409：错误码与 details 键式与用例侧 _blocked 同一套词汇，
    但措辞必须说清这里断的是什么——回收不删用例，坏的是指向其用例的场景步骤，
    且一切随 restore 原样回来。"""
    details: dict = {"definition_id": definition_id, "count": ref["count"],
                     "scenarios": ref["scenarios"]}
    if ref["hidden"]:
        # 数量照报、明细隐瞒：查不到是谁必须说出口，退化成「没人引用」会骗人按下删除键
        return ApiError("referenced_by_scenario",
                        "该接口的用例被 " + str(ref["count"]) + " 个未回收场景引用，不能回收；"
                        "引用明细需要 scenario:read 权限，请联系有该权限的成员在场景里先解绑",
                        409, {**details, "reason": "missing_scenario_read"})
    names = "、".join("「" + s["scenario_name"] + "」步骤 " + "、".join(s["step_keys"])
                      for s in ref["scenarios"][:5])
    more = " 等 " + str(ref["count"]) + " 个场景" if ref["count"] > 5 else ""
    return ApiError("referenced_by_scenario",
                    "该接口的用例被 " + str(ref["count"]) + " 个未回收场景引用：" + names + more
                    + "；回收不会删除用例，但用例随接口整体不可达，这些步骤会当场解析失败"
                    "（restore 后原样回来）；先在场景里改引用，或确认要连带断掉这些步骤后带 force=true 重试",
                    409, details)


@service(
    perm="api:def:delete",
    effect="destructive",
    name="api_definition_delete",
    description="接口定义放入回收站（软删；用例不删，随定义整体不可达，restore 原样回归；"
                "其未回收用例被未回收场景引用时 409 并列出引用者，确认要连带断掉这些步骤才带 force）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/delete", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_delete(payload: schemas.ApiDefDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_id": e.id})
    # 先查引用再改状态：409 必须是一条什么都没改的失败（否则重试看到的就是「已回收」）
    ref = await _definition_scenario_refs(ctx, payload.project_id, e.id)
    # force 只放行「已经看见引用清单」的人：明细被隐瞒时 force 同样拦下——
    # 他不知道该断的是谁的步骤，一键下去坏的是别人的场景。
    if ref and (not payload.force or ref["hidden"]):
        raise _blocked_definition(ref, definition_id=e.id)
    e.status = "recycled"
    # D505：回收时清掉它的出入依赖边——关系指向一个已回收的接口就是悬空引用，
    # 恢复回来也不会自动回填（依赖本该在回收前被看见，留残影比清干净更会骗人）。
    from app.modules.api_test.relation_services import clear_relations_for
    await clear_relations_for(ctx.db, [e.id])
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:delete",
    effect="destructive",
    name="api_definition_batch_delete",
    description="批量放入回收站（全有或全无：任一不存在/已回收 → 404 整批不动；"
                "任一被未回收场景引用 → 409 整批不动，不提供批量 force）",
    http={"method": "POST", "path": "/api-definitions/batch-delete", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_batch_delete(payload: schemas.ApiDefBatchDeleteIn, ctx) -> BaseModel:
    """MS `/api/definition/delete/batch` 的等价面，纪律与 plan_batch_delete 同款。

    - 重复 id → 422：同一接口删两次没有第二种语义，说明调用方拼错了列表。
    - 任一不存在/已回收 → 404 + 列出缺的 ids，**整批一行都不动**；「删一半再报错」
      是最坏的一种成功（调用方以为失败，数据已经少了一块）。
    - 引用检查先全查完再改状态：任一被引用 → 409 + blocked 清单，仍是零写入。
    - **不提供批量 force**：单删的 force 建立在「你已看见这一个接口的引用清单」之上；
      批量里 N 份清单叠在一起，一键连带断掉的可能是 N 个别人的场景步骤——
      要强删就逐个删，每个都过一遍那段确认。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.definition_ids))
    if len(uniq) != len(payload.definition_ids):
        raise ApiError("validation_failed", "definition_ids 不能重复", 422,
                       {"definition_ids": payload.definition_ids})
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.id.in_(uniq),
    ).order_by(ApiDefinition.id))).scalars().all()
    found = {r.id: r for r in rows}
    # 已回收与不存在同码：单删（api_definition_delete）的口径，批量不许另开一种
    missing = [i for i in uniq if i not in found or found[i].status == "recycled"]
    if missing:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="接口定义不存在")
    blocked: list[dict] = []
    for r in rows:
        ref = await _definition_scenario_refs(ctx, payload.project_id, r.id)
        if ref:
            item: dict = {"definition_id": r.id, "name": r.name,
                          "count": ref["count"], "scenarios": ref["scenarios"]}
            if ref["hidden"]:
                item["hidden"] = True
            blocked.append(item)
    if blocked:
        names = "、".join("「" + b["name"] + "」" for b in blocked[:5])
        more = " 等 " + str(len(blocked)) + " 个接口" if len(blocked) > 5 else ""
        details: dict = {"blocked": blocked}
        if any(b.get("hidden") for b in blocked):
            details["reason"] = "missing_scenario_read"
        raise ApiError(
            "referenced_by_scenario",
            "有 " + str(len(blocked)) + " 个接口的用例被未回收场景引用：" + names + more
            + "；整批一行未动。批量不提供 force——确认要连带断掉场景步骤请逐个回收",
            409, details)
    for r in rows:
        r.status = "recycled"
    # D505：与单删同口径，整批的出入依赖边一起清掉。
    from app.modules.api_test.relation_services import clear_relations_for
    await clear_relations_for(ctx.db, [r.id for r in rows])
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:delete",
    effect="destructive",
    name="api_definition_purge",
    description="彻底删除回收站中的接口定义（物理删除，连带其用例；接口名随之释放，不可恢复）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/purge", "tags": ["api_test"]},
    tool=False,
    resident=False,
)
async def api_definition_purge(payload: schemas.ApiDefPurgeIn, ctx) -> BaseModel:
    """回收站的出口。只有软删过的东西能走到这里，且必须逐字确认名称。

    为什么非做不可：uq_apidef_project_name 把名字连同软删行一起占住，
    没有彻底删除，回收站就是一扇单向门——删错的名字永远腾不出来。
    运行记录不追删：subject_name 是冗余快照，历史调试仍要能查（§6.7）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status != "recycled":
        raise ApiError("not_recycled", "只能彻底删除回收站里的接口：请先放入回收站", 409,
                       {"definition_id": e.id})
    if payload.confirm_name != e.name:
        raise ApiError("name_mismatch", "确认名称与接口名不一致，未删除", 409,
                       {"definition_id": e.id})
    cases = (
        await ctx.db.execute(select(ApiCase).where(ApiCase.definition_id == e.id))
    ).scalars().all()
    # D333：关注行随对象彻底删除删净（全库无外键，级联必须写出来）。两张表都要清——定义自己的
    # 关注行，加上那些**一起被物理删掉**的用例的关注行：漏掉后者就留下一批指向不存在用例的
    # 关注行，而 api_case_follower 没有任何入口读得到它们（列表 join 的是活用例），孤儿行
    # 只能占库。软删（回收）不清：恢复后关注还在。
    if cases:
        await ctx.db.execute(delete(ApiCaseFollower).where(
            ApiCaseFollower.case_id.in_([c.id for c in cases])))
    await ctx.db.execute(delete(ApiDefinitionFollower).where(
        ApiDefinitionFollower.definition_id == e.id))
    # D505：彻底删除同样清边（回收时已清过一次；恢复再删的路径靠这里兜底，不留悬空行）。
    from app.modules.api_test.relation_services import clear_relations_for
    await clear_relations_for(ctx.db, [e.id])
    for c in cases:
        await ctx.db.delete(c)
    await ctx.db.delete(e)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_follow",
    description="关注接口定义（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/follow", "tags": ["api_test"]},
    tool=False,
)
async def api_definition_follow(payload: schemas.ApiDefFollowIn,
                                ctx) -> schemas.ApiDefFollowOut:
    """D333：关注是个人行为，但写副作用一律走写位（`api:def:update`），不借 read——
    只读角色不该改动关注行（functional D234 同一条口径）。

    回收站里的定义也能关注：用户可能就是「先盯着，等它恢复」，这与 functional 的
    `include_recycled=True` 同款。幂等靠「先查在不在、不在才插」而不是靠 DB 报错兜——
    复合主键撞了会抛 IntegrityError 变成 500，而重复点星是正常操作，不是服务端错误。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    existing = (await ctx.db.execute(select(ApiDefinitionFollower).where(
        ApiDefinitionFollower.definition_id == e.id,
        ApiDefinitionFollower.user_id == ctx.user_id))).scalar_one_or_none()
    if existing is None:
        ctx.db.add(ApiDefinitionFollower(definition_id=e.id, user_id=ctx.user_id,
                                         project_id=e.project_id,
                                         created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.ApiDefFollowOut(
        following=True, follower_count=await _def_follower_count(ctx.db, e.id))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_unfollow",
    description="取消关注接口定义（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/unfollow", "tags": ["api_test"]},
    tool=False,
)
async def api_definition_unfollow(payload: schemas.ApiDefFollowIn,
                                  ctx) -> schemas.ApiDefFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    await ctx.db.execute(delete(ApiDefinitionFollower).where(
        ApiDefinitionFollower.definition_id == e.id,
        ApiDefinitionFollower.user_id == ctx.user_id))
    await ctx.db.commit()
    return schemas.ApiDefFollowOut(
        following=False, follower_count=await _def_follower_count(ctx.db, e.id))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_restore",
    description="从回收站恢复接口定义",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/restore", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_restore(payload: schemas.ApiDefGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status != "recycled":
        raise ApiError("not_found", "接口定义不在回收站", 404, {"definition_id": e.id})
    e.status = "complete" if e.request else "draft"
    await ctx.db.commit()
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    return _out(e, owner_name=names.get(e.owner_id or ""),
                version_name=vnames.get(e.version_id or ""))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_batch_restore",
    description="批量从回收站恢复接口定义（全有或全无：任一不在回收站 → 404 整批不动）",
    http={"method": "POST", "path": "/api-definitions/batch-restore", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_batch_restore(payload: schemas.ApiDefBatchRestoreIn, ctx) -> BaseModel:
    """与批量回收对称的出口。

    - 重复 id → 422；任一不存在或**不在回收站** → 404 + 列 ids，整批一行不动。
      单条 restore 对「不在回收站」也是 404 not_found，这里沿用同码同文案。
    - 恢复状态逐行按「有没有 request」定 complete/draft——不是一律 complete。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.definition_ids))
    if len(uniq) != len(payload.definition_ids):
        raise ApiError("validation_failed", "definition_ids 不能重复", 422,
                       {"definition_ids": payload.definition_ids})
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.id.in_(uniq),
    ).order_by(ApiDefinition.id))).scalars().all()
    found = {r.id: r for r in rows}
    bad = [i for i in uniq if i not in found or found[i].status != "recycled"]
    if bad:
        raise ApiError("not_found", "有接口不存在或不在回收站", 404, {"definition_ids": bad})
    for r in rows:
        assert_row_visible(r, ctx, what="接口定义不存在")
    for r in rows:
        r.status = "complete" if r.request else "draft"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_batch_update",
    description="批量编辑接口定义（公开性 / 版本 / 标签增删；只影响本项目正常且可见的定义，"
                "移模块走 api_definition_batch_move，改内容不算批量编辑）",
    http={"method": "POST", "path": "/api-definitions/batch-update", "tags": ["api_test"]},
    tool=False,
)
async def api_definition_batch_update(payload: schemas.ApiDefBatchUpdateIn,
                                      ctx) -> schemas.ApiDefBatchUpdateOut:
    """D332：一条 UPDATE 覆盖选中的正常接口定义（MS `/definition/batch/edit` 等价面）。

    口径逐条都有测试（`tests/test_d332_api_def_batch_ops.py`）：
    - **至少给一个字段**：`project_public` / `version_set` / `tags_add` / `tags_remove`
      全缺 → 422。空列表按「没给」算，所以「只给了 tags_add=[]」也是 422——它什么都改不了，
      此时回 affected=N 是在说假话（D232 那条 `empty_update` 的同一条理由）。
    - **重复 id → 422 整批不动**（D251 批量回收同尺：同一接口改两次没有第二种语义）。
    - **缺行/已回收 → 404 且列出缺的 ids**：分母用「用户勾的那批」，不许悄悄缩成
      「能改的那几条」。可见性逐行走 `assert_row_visible`——私有定义对非管理员不可见时，
      批量口不是绕过它的后门（与批量回收同一条）。「整批一行都不动」由 `get_db` 的
      `async with` 兜：抛错时未 commit 的改动一律作废，所以验与写并成一个循环
      并不削弱这条保证（分两轮只是看着像有前置校验，实际多出来的那一轮什么也没多挡）。
    - **version 逐行 +1**：`version` 是乐观锁整数，单条 PATCH 每次 +1；批量不改就等于
      让「刚被批量改过」在别人的编辑请求里看不出来，下一次单条保存会覆盖掉这次批量。
    - **标签是增删不是覆盖**：`tags=["回归"]` 这种覆盖写法会静默清掉 N 行各自的标签。
      增删走 shared.tags 的口径（去空白、去重保序、空 = None），超长同样 422。
    - **一次循环一次 commit**：批量编辑是纯改列，没有「前一半成功也有意义」这种中间态，
      所以不许逐行 commit（半批改完再报错最难收拾）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    tags_add = [t for t in (payload.tags_add or []) if (t or "").strip()]
    tags_remove = [t for t in (payload.tags_remove or []) if (t or "").strip()]
    if (payload.project_public is None and not payload.version_set
            and not tags_add and not tags_remove):
        raise ApiError("empty_update", "至少指定公开性、所属版本或标签增删", 422, {})
    uniq = list(dict.fromkeys(payload.definition_ids))
    if len(uniq) != len(payload.definition_ids):
        raise ApiError("validation_failed", "definition_ids 不能重复", 422,
                       {"definition_ids": payload.definition_ids})
    # 版本只验「给的那个」：null 是解绑，不需要一个存在的版本（同单条 D296 那句）
    if payload.version_set and payload.version_id:
        await assert_version(ctx.db, payload.project_id, payload.version_id)
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.id.in_(uniq),
    ).order_by(ApiDefinition.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status == "recycled"]
    if missing:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_ids": missing})
    for r in rows:
        # 可见性在写入之前逐行走：批量口不是私有条目的后门
        assert_row_visible(r, ctx, what="接口定义不存在")
        if payload.project_public is not None:
            r.project_public = payload.project_public
        if payload.version_set:
            r.version_id = payload.version_id
        if tags_add or tags_remove:
            cur = split_tags(r.tags)
            drop = {(t or "").strip() for t in tags_remove}
            merged = [t for t in cur if t not in drop]
            for t in tags_add:
                v = t.strip()
                if v not in merged:
                    merged.append(v)
            r.tags = join_tags(merged)
        r.version += 1
    await ctx.db.commit()
    return schemas.ApiDefBatchUpdateOut(ok=True, affected=len(rows))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_batch_move",
    description="批量把接口定义移动到模块（module_id=null = 移到未分类；全有或全无："
                "任一不存在/已回收/不可见 → 404 整批不动）",
    http={"method": "POST", "path": "/api-definitions/batch-move", "tags": ["api_test"]},
    tool=False,
)
async def api_definition_batch_move(payload: schemas.ApiDefBatchMoveIn,
                                    ctx) -> schemas.ApiDefBatchMoveOut:
    """D332：模块维度的「移动」这一半（对照 ui_case_batch_move / adb_case_batch_move）。

    与单条 PATCH 的 module_id 同口径：目标模块只验**存在与项目归属**（`_mod`），
    不额外禁「回收站里的模块」——单条移动今天也不禁，两处口径不许分叉（ui 那条同名理由）。
    跨项目的模块 id 在这里必须 404：否则「批量移动」成了往别人项目塞东西的后门。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.definition_ids))
    if len(uniq) != len(payload.definition_ids):
        raise ApiError("validation_failed", "definition_ids 不能重复", 422,
                       {"definition_ids": payload.definition_ids})
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        ApiDefinition.id.in_(uniq),
    ).order_by(ApiDefinition.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status == "recycled"]
    if missing:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="接口定义不存在")
        r.module_id = payload.module_id
        r.version += 1
    await ctx.db.commit()
    return schemas.ApiDefBatchMoveOut(ok=True, moved=len(rows))


# —— 调试执行（T8）：传输钩子仅供测试注入（与 tasks.set_gateway_factory 同款） ——
_transport_factory: Callable[[], Any] | None = None


def set_debug_transport(factory) -> None:
    global _transport_factory
    _transport_factory = factory


async def _resolve_via_registry(ctx, project_id: str, env_id: str | None,
                                env_group_id: str | None = None):
    """跨模块取环境数据：只经注册表调 env_resolve（契约 1：模块间不 import）。"""
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("env_resolve")
    if spec is None:  # 与 engine/handlers._resolve_case 同款：未注册是装配错，大声 500
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    body = {"project_id": project_id, "env_id": env_id}
    if env_group_id:
        body["env_group_id"] = env_group_id
    out = await spec.handler(spec.model.model_validate(body), ctx)
    return dict(out.model_dump())


def _resp_view(result) -> dict:
    """后置脚本看的响应快照：与场景 assert/extract 的 last_response 同形。"""
    return {"status": result.status, "headers": result.headers, "body": result.body_text,
            "elapsed_ms": result.elapsed_ms}


async def _fake_error_rules(ctx, project_id: str, env: dict) -> list:
    """取本项目启用中的误报规则（D325）；环境没开判定就一条都不查。

    「没开就不查」不是省事的借口，是要钉住的口径：误报判定默认关闭，若每条规则都
    预取，等于让 100% 的执行替一个没人用的功能付一趟库往返（净退化）。
    """

    flags = config_flags(env.get("fake_error"))
    if not flags["enabled"]:
        return []
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("fake_error_rules")
    if spec is None:  # 装配错，与 env_resolve 同款：大声 500，不静默降级成「没有规则」
        raise ApiError("internal_error", "fake_error_rules 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate({"project_id": project_id}), ctx)
    return rules_from_dicts(out.items)


def _apply_env_timeouts(req: dict, env: dict, explicit: bool) -> None:
    """D397：环境双超时只在请求自身没显式超时时生效；缺省回退旧的单超时。"""
    if explicit:
        return
    timeouts = env.get("timeouts") or {}
    if isinstance(timeouts, dict) and timeouts:
        req["timeouts"] = dict(timeouts)
    elif env.get("timeout_ms"):
        req["timeout_ms"] = env["timeout_ms"]


async def _run_protocol_request(req: dict, *, protocol: str, env: dict,
                                variables: dict[str, str], extractors: list | None):
    """非 HTTP 的请求形状（D399）：域名/请求头/环境脚本/误报免罪都是 HTTP 钩子，不套用；
    保留环境级提取器与环境断言，顺序与 HTTP 相同（提取先、环境断言后）。"""
    result = await run_protocol(protocol, req, variables=variables,
                                databases=env.get("databases") or [],
                                tcp_options=env.get("tcp") or {},
                                ws_options=env.get("ws") or {},
                                ssh_options=env.get("ssh") or {},
                                mqtt_options=env.get("mqtt") or {},
                                amqp_options=env.get("amqp") or {},
                                dubbo_options=env.get("dubbo") or {})
    extract_vars: dict[str, str] = {}
    all_extractors = list(env.get("extractors") or []) + list(extractors or [])
    if result.ok and all_extractors:
        extract_vars = apply_extractors(result, all_extractors)
    env_assertions = list(env.get("assertions") or [])
    if result.ok and env_assertions:
        assert result.status is not None
        view = ResponseView(status=result.status, headers=result.headers,
                            body_text=result.body_text, elapsed_ms=result.elapsed_ms)
        env_rows = evaluate(env_assertions, view, variables={**variables, **extract_vars})
        for row in env_rows:
            row["scope"] = "env"
        result.assertions = list(result.assertions or []) + env_rows
    # 快照用执行核真正发出去的那一份（渲染后、去掉断言），与 HTTP 的报告口径一致
    snapshot = dict(result.sent_request or req)
    return result, snapshot, {**variables, **extract_vars}


async def _run_env_request(req: dict, *, env: dict, variables: dict[str, str],
                           chain: list[str], transport, fe_rules: list | None = None,
                           extractors: list | None = None, protocol: str = "http"):
    """环境层 → 一次真实请求（域名 / 前置脚本 / HTTP 配置 / 后置脚本 / 用例提取器）。

    这一处是「单接口调试」与「用例运行」共用的唯一执行形状：两套各写一遍的话，
    域名或脚本在一条路上生效、另一条路上不生效，报告会给出两种自相矛盾的结论。

    D399：`protocol != "http"` 时走 `_run_protocol_request`——非 HTTP 没有域名/请求头/
    环境前后置脚本/误报这些 HTTP 概念，只保留环境变量、提取器、环境断言与超时配置。

    失败口径：
    - 相对路径但没有域名 → 422（配置缺失，明确说哪一层没配）；
    - 前置脚本失败 → 422 且**不发请求**（拿半个模板打目标系统，坏了也算它头上）；
    - 后置脚本失败 → 请求已成功，但追加一条 `scope=env` 的失败断言行，run 判失败
      （响应证据仍完整保留，不是把请求判成网络失败）。
    - 误报判定（D325）在后置脚本之前做：规则免罪的是**目标系统的响应**，环境后置
      脚本失败是本平台自己的执行失败，不该由一条响应正则一起免掉。所以脚本一旦失败，
      已得出的误报结论作废。
    - 提取器（D356）在 `run_api` 之后、**误报判定之前**作用，且只在**真的收到响应**时作用
      （没有响应就没有「从响应里取」）：它写 `result.extracted` + 追加 `scope=extract`
      证据行，取到的变量并进返回的变量表（返回值在最后一刻才合并，后置脚本读到的变量表
      与本次改动前逐字相同）。
      为什么必须在判定之前：`decide()` 用 `passed=result.passed()` 选门，而 `passed()` 读
      的就是 assertions 里的行——提取失败行晚追加一步，「断言全过 + 提取失败」就会被
      `higher_than_success` 免罪，而那条门的前提是「本来通过」。与引擎侧 `_send`
      （提取行先进 rows 再判定）同一口径。
      它读的是 status/headers/body_text 三个原始字段，后置脚本改不到（脚本只写变量），
      所以提前一步不改变提取依据。
    """
    if protocol != "http":
        return await _run_protocol_request(req, protocol=protocol, env=env,
                                           variables=variables, extractors=extractors)
    try:
        req["url"] = apply_domain(req.get("url") or "", env.get("domains"), chain)
    except DomainMissing as e:
        raise ApiError("validation_error", str(e), 422) from e
    http_opts = env.get("http") or {}
    # D397：环境证书配置（mTLS / 自定义 CA）→ SSLContext；没有配时保持 None，旧行为不变。
    ssl_ctx = None
    cert_material = env.get("certificate") or {}
    if cert_material.get("cert_pem") or cert_material.get("ca_pem"):
        try:
            ssl_ctx = build_client_ssl_context(
                verify=bool(http_opts.get("verify_ssl", True)),
                ca_pem=cert_material.get("ca_pem"),
                cert_pem=cert_material.get("cert_pem"),
                key_pem=cert_material.get("key_pem"),
                key_password=cert_material.get("key_password"),
                http2=bool(http_opts.get("http2", False)),
            )
        except TlsMaterialError as e:
            raise ApiError("validation_error", "环境证书配置无效：" + str(e), 422) from e
    variables, setup_logs, setup_err = run_phase(
        {"scripts": env.get("scripts") or {}}, "setup", variables=dict(variables))
    if setup_err:
        detail = "；脚本日志：" + " / ".join(setup_logs[-5:]) if setup_logs else ""
        raise ApiError("validation_error", "环境前置脚本执行失败：" + setup_err + detail, 422)
    # D358：hosts 域名→IP 绑定。只在调用方**没自带 transport**（生产路径，transport=None）时
    # 建——测试双打（MockTransport）/ 性能腿的既有注入优先，不被环境 hosts 覆盖。verify/http2
    # 取环境 HTTP 配置，与执行核自建 client 的口径一致；hosts 为空时 build_hosts_transport
    # 返回 None，逐字沿用旧行为；但配了证书时必须建（让 mTLS/自定义 CA 有地方生效）。
    effective_transport = transport
    if effective_transport is None:
        from app.shared.hosts_transport import build_hosts_transport
        hosts_map = {str(h): str(t) for h, t in (env.get("hosts") or []) if h and t}
        effective_transport = build_hosts_transport(
            hosts_map or None,
            verify=bool(http_opts.get("verify_ssl", True)),
            http2=bool(http_opts.get("http2", False)),
            tls=ssl_ctx)
    result = await run_api(req, variables=variables, transport=effective_transport,
                           http_options=http_opts, env_auth=env.get("auth") or None,
                           ssl_context=ssl_ctx,
                           # D503：请求级前置/后置 SQL 的数据源来自**环境** databases。
                           databases=env.get("databases") or [])
    # 0127 P0-4：环境前置脚本日志排在请求级脚本日志之前（时间顺序）
    result.console = list(setup_logs or []) + list(getattr(result, "console", []) or [])
    # 提取器（D356 + D397 环境级）：网络失败时不作用——没有响应就没有「从响应里取」，而
    # ok=False 已经把这次执行判负了，再补一条「提取失败」只会把「靶场没起」说成「提取器写错」。
    #
    # **位置关键：必须在误报判定之前。** `decide(passed=result.passed())` 读的正是
    # assertions 里的每一行，而提取失败行就追加在 assertions 里；放在判定之后会得到
    # 「断言全过、提取失败」的运行被 `higher_than_success` 免罪——那条门的口径是
    # 「本来通过」，而带一条失败提取的运行**不通过**。引擎侧（handlers._send）本来就是
    # 「提取行先进 rows、再判定」，两边同一口径。环境级提取排在用例提取之前，用例/步骤
    # 同名变量后写覆盖前者（请求级优先于环境级）。
    #
    # 变量则**留到最后**再合并：后置脚本看到的变量表与本次改动前逐字相同（只有 setup 层），
    # 提取结果不参与它自己的清理脚本——那是另一件事，不在这一刀里顺手改执行语义。
    extract_vars: dict[str, str] = {}
    all_extractors = list(env.get("extractors") or []) + list(extractors or [])
    if result.ok and all_extractors:
        extract_vars = apply_extractors(result, all_extractors)
    # D397：环境级全局断言，对每次响应求值；失败使本次执行判 fail（不是 error），
    # 且不让误报规则把环境配置错误免罪。
    env_assert_failed = False
    env_assertions = list(env.get("assertions") or [])
    if result.ok and env_assertions:
        assert result.status is not None
        view = ResponseView(status=result.status, headers=result.headers,
                            body_text=result.body_text, elapsed_ms=result.elapsed_ms)
        env_rows = evaluate(env_assertions, view, variables={**variables, **extract_vars})
        for row in env_rows:
            row["scope"] = "env"
            if not row.get("passed"):
                env_assert_failed = True
        result.assertions = list(result.assertions or []) + env_rows
    report = None
    if result.ok and fe_rules and not env_assert_failed:
        report = decide(fe_rules, response_view(result),
                        flags=config_flags(env.get("fake_error")), passed=result.passed())
    if result.ok:
        variables, teardown_logs, teardown_err = run_phase(
            {"scripts": env.get("scripts") or {}}, "teardown", variables=variables,
            last_response=_resp_view(result))
        # 0127 P0-4：环境后置脚本日志追加到控制台（时间顺序在请求级脚本之后）
        result.console = list(getattr(result, "console", []) or []) + \
            [str(x) for x in (teardown_logs or [])]
        if teardown_err:
            result.assertions = list(result.assertions or []) + [{
                "type": "env_script", "path": "teardown", "passed": False,
                "expected": "环境后置脚本执行成功",
                "actual": teardown_err + ("；日志：" + " / ".join(teardown_logs[-5:])
                                          if teardown_logs else ""),
                "error": None, "scope": "env",
            }]
        elif report is not None and report.ok_to_mark:
            result.fake_error = report.as_record()
            # 证据行进断言表（同 env_script 行的先例）：误报必须可解释，光一个状态字
            # 回答不了「凭哪条规则、比的是哪一段」。passed=True 是刻意的——这条不是
            # 断言门，置 False 会把「误报但断言本来通过」那种运行改判成失败。
            result.assertions = list(result.assertions or []) + [{
                "type": "fake_error", "path": "误报规则", "passed": True,
                "expected": "命中已知误报规则：" + "、".join(report.hit_names),
                "actual": "、".join(sorted({SUBJECT_LABELS.get(h.subject, h.subject)
                                            + "（" + MATCH_TYPE_LABELS.get(h.match_type, h.match_type)
                                            + "）" for h in report.hits})),
                "error": None, "scope": "fake_error",
            }]
    # 提取到的变量在最后合并（见上面那段：脚本先、提取后，且失败时 extract_vars 是空字典）
    return result, req, {**variables, **extract_vars}


async def _execute_case(ctx, project_id: str, case_id: str, env_id: str | None,
                        extra_vars: dict[str, str] | None = None,
                        env_group_id: str | None = None):
    """用例 → 一次真实执行（调试与「运行用例」共用，D228）。

    返回 (result, 请求快照, 环境名, 用例名)。步骤与 api_debug(case_id) 原本逐行相同：
    可见性 → 定义回收检查 → 分层合并 → 数据集首行 → 环境变量/请求头/超时 → 发送。
    抽出来是为了让 **api_case_run** 与调试用同一条执行链——两套「用例怎么跑」的实现
    会在变量层或超时默认值上各自漂移，而 DEBUG 面已被大量用例钉住，抄一份必然走样。
    """
    from app.modules.api_test.case_services import _visible_case, merge_request
    from app.modules.api_test.models import ApiDefinition as _AD

    assert ctx.db is not None
    cs = await _visible_case(ctx.db, ctx, project_id, case_id)
    if cs.status != "normal":
        raise ApiError("not_found", "用例不存在", 404, {"case_id": cs.id})
    defn = await ctx.db.get(_AD, cs.definition_id)
    if defn is None or defn.status == "recycled":
        raise ApiError("not_found", "用例所属接口在回收站", 404, {"case_id": cs.id})
    protocol = getattr(defn, "protocol", "http") or "http"
    eff = merge_request(defn, cs)
    if eff is None:
        raise ApiError("validation_failed",
                       "用例不可执行：定义无请求对象且用例未覆盖 url" if protocol == "http"
                       else "用例不可执行：接口定义缺少请求配置", 422)
    req = eff
    explicit_timeout = "timeout_ms" in req
    dataset_row: dict[str, str] = {}
    if cs.dataset_id:
        ds = await ctx.db.get(DataSet, cs.dataset_id)
        if ds is not None and ds.rows:
            # 数据驱动首行层：高于环境、低于调用方临时变量（1B 场景循环时全行驱动）
            dataset_row = {str(k): str(v) for k, v in zip(ds.columns, ds.rows[0], strict=False)}
    env = await _resolve_via_registry(ctx, project_id, env_id, env_group_id)
    variables = merge_vars(dict((k, v) for k, v in env["vars"]), dataset_row, extra_vars or {})
    if protocol == "http":
        # headers 可能是 2/4/5 元（D288 的必填/描述 + D491 的启用开关）。这里**只补 str、不裁
        # 宽度**：裁成两位就是把用户填的描述丢掉、把关掉的头复活（变更记录还会多一条假 diff）。
        own_keys = {pair_kv(p)[0].lower()
                    for p in (req.get("headers") or []) if pair_enabled(p)}
        own = [[str(x) for x in p] for p in (req.get("headers") or [])]
        req["headers"] = [h for h in env["headers"] if h[0].lower() not in own_keys] + own
        _apply_env_timeouts(req, env, explicit_timeout)
        transport = _transport_factory() if _transport_factory else None
        chain = await module_chain(ctx.db, project_id, defn.module_id)
        fe_rules = await _fake_error_rules(ctx, project_id, env)
    else:
        # D399：非 HTTP 不套域名/环境头/环境超时，也不参与误报免罪（没有 HTTP 响应主体）
        transport = None
        chain = []
        fe_rules = None
    try:
        # 第三值是**终态变量表**（含 D356 提取器取到的值）。单用例这条路上没有「下一步」
        # 可喂，所以这里刻意丢弃——提取结论的消费点是 result.extracted 与断言表证据行
        # （报告回显），场景那条路（腿 B）才把变量回传给 ctx.vars。
        result, req, _vars = await _run_env_request(
            req, env=env, variables=variables, chain=chain, transport=transport,
            fe_rules=fe_rules, extractors=list(cs.extractors or []), protocol=protocol)
    except MissingVar as e:
        raise ApiError("validation_error", "缺少变量：" + e.name, 422, {"var": e.name}) from e
    except ValueError as e:
        # D172 form 垃圾 body 与 RequestAuthError（ValueError 子类）同路：执行核抛的
        # 已是人话（D157 纪律），原样转 422，不落裸 500。MissingVar 非 ValueError，顺序无碍。
        raise ApiError("validation_error", str(e), 422) from e
    return result, req, env["env_name"], cs.name


@service(
    perm="api:debug:run", effect="write", name="api_debug",
    description="单接口调试：真实发送请求并评估断言（对目标系统有外部副作用；返回全量响应与断言明细）",
    http={"method": "POST", "path": "/api-debug", "tags": ["api_test"]},
)
async def api_debug(payload: schemas.ApiDebugIn, ctx) -> schemas.DebugOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:debug:run")
    assert ctx.db is not None
    given = [payload.definition_id, payload.request, payload.case_id].count(None)
    if given != 2:
        raise ApiError("validation_failed", "definition_id / request / case_id 必须三选一", 422)
    if payload.subject_definition_id is not None and (payload.definition_id or payload.case_id):
        raise ApiError("validation_failed", "subject_definition_id 只在用 request 调试草稿时使用", 422,
                       {"subject_definition_id": payload.subject_definition_id})
    dataset_row: dict[str, str] = {}
    if payload.definition_id is not None:
        e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
        assert_row_visible(e, ctx, what="接口定义不存在")
        if e.status == "recycled":
            raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": e.id})
        protocol = getattr(e, "protocol", "http") or "http"
        req = dict(e.request or {})
        if protocol == "http":
            req.setdefault("method", e.method)
            req.setdefault("url", e.path)
        explicit_timeout = True  # 定义内 request 已含显式 timeout 默认值
        subject_type, subject_id, subject_name = "api_definition", e.id, e.name
        chain = await module_chain(ctx.db, payload.project_id, e.module_id)
    elif payload.case_id is not None:
        # D228：用例执行链抽成 _execute_case，与 api_case_run 共用（一次真实发送 + 落 run）
        result, req, env_name, subject_name = await _execute_case(
            ctx, payload.project_id, payload.case_id, payload.env_id, payload.variables,
            payload.env_group_id)
        assert ctx.db is not None
        rec = await save_run(
            ctx.db, project_id=payload.project_id, subject_type="api_case",
            subject_id=payload.case_id, subject_name=subject_name,
            env_id=payload.env_id, env_name=env_name,
            trigger="agent" if ctx.entry == "agent" else "debug",
            result=result, request_snapshot=req, request_snapshot_grade="half",
            created_by=ctx.user_id,
            # R-1 T2：调试腿今天恒拿到 None（ctx.report_id 只由 T3 在计划投递前填），
            # 但这一格与 api_case_run 共用同一个 save_run 构造点，管道要两处都铺满。
            report_id=ctx.report_id)
        await ctx.db.commit()
        req_size = len(json.dumps(req, ensure_ascii=False, default=str).encode("utf-8"))
        return schemas.DebugOut(run_id=rec.id, ok=result.ok, passed=result.passed(),
                                status=result.status, headers=result.headers,
                                body_text=result.body_text, truncated=result.truncated,
                                body_size=result.body_size, elapsed_ms=result.elapsed_ms,
                                error=result.error, assertions=result.assertions,
                                env_name=env_name, run_status=rec.status,
                                fake_error=result.fake_error, extracted=result.extracted,
                                request=req, request_size=req_size,
                                console=list(getattr(result, "console", []) or []))
    else:
        protocol = _write_protocol(payload.protocol)
        raw = payload.request
        assert raw is not None
        # D399：inline 请求按 protocol 校验（HTTP 仍是 RequestObject，形状不变）
        req = _normalize_request(protocol, raw) or {}
        explicit_timeout = "timeout_ms" in raw
        subject_type, subject_id, subject_name = "inline", "inline", "临时请求"
        # 临时请求没有自己的模块；若归属到某个定义（草稿调试）就借它的模块链取域名
        chain = []
        if payload.subject_definition_id is not None:
            # 草稿调试也要出现在接口行的「最近结果」里：归属到定义，但跑的仍是编辑器里的请求
            owner = await _fetch(ctx.db, payload.project_id, payload.subject_definition_id)
            assert_row_visible(owner, ctx, what="接口定义不存在")
            if owner.status == "recycled":
                raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": owner.id})
            owner_protocol = getattr(owner, "protocol", "http") or "http"
            if owner_protocol != protocol:
                # 草稿调试不能偷偷换协议：跑出来的结果仍要归到该接口名下，协议必须一致
                raise ApiError("validation_failed", "草稿请求的协议与接口定义的协议不一致", 422,
                               {"protocol": protocol, "definition_protocol": owner_protocol})
            subject_type, subject_id, subject_name = "api_definition", owner.id, owner.name
            chain = await module_chain(ctx.db, payload.project_id, owner.module_id)
    env = await _resolve_via_registry(ctx, payload.project_id, payload.env_id,
                                      payload.env_group_id)
    # 变量分层：全局⊕环境（env_resolve 已合并）→ 调试临时覆盖（§7.5 最高优先级）
    variables = merge_vars(dict((k, v) for k, v in env["vars"]), dataset_row, payload.variables)
    if protocol == "http":
        # 请求头：环境层为底，请求自身同名（大小写不敏感）覆盖
        # headers 可能是 2/4/5 元（D288 的必填/描述 + D491 的启用开关）。这里**只补 str、不裁
        # 宽度**：裁成两位就是把用户填的描述丢掉、把关掉的头复活（变更记录还会多一条假 diff）。
        own_keys = {pair_kv(p)[0].lower()
                    for p in (req.get("headers") or []) if pair_enabled(p)}
        own = [[str(x) for x in p] for p in (req.get("headers") or [])]
        req["headers"] = [h for h in env["headers"] if h[0].lower() not in own_keys] + own
        _apply_env_timeouts(req, env, explicit_timeout)
        transport = _transport_factory() if _transport_factory else None
        fe_rules = await _fake_error_rules(ctx, payload.project_id, env)
    else:
        # D399：非 HTTP 不套域名/环境头/环境超时/误报（那些是 HTTP 请求的钩子）
        transport = None
        fe_rules = None
    try:
        result, req, _vars = await _run_env_request(
            req, env=env, variables=variables, chain=chain, transport=transport,
            fe_rules=fe_rules, protocol=protocol)
    except MissingVar as e:
        raise ApiError("validation_error", "缺少变量：" + e.name, 422, {"var": e.name}) from e
    except ValueError as e:
        # D172 form 垃圾 body 与 RequestAuthError（ValueError 子类）同路：执行核抛的
        # 已是人话（D157 纪律），原样转 422，不落裸 500。MissingVar 非 ValueError，顺序无碍。
        raise ApiError("validation_error", str(e), 422) from e
    rec = await save_run(ctx.db, project_id=payload.project_id, subject_type=subject_type,
                         subject_id=subject_id, subject_name=subject_name,
                         env_id=payload.env_id, env_name=env["env_name"],
                         trigger="agent" if ctx.entry == "agent" else "debug",
                         result=result, request_snapshot=req, request_snapshot_grade="half",
            created_by=ctx.user_id,
            # R-1 T2：这条腿的 subject_type 是 api_definition / inline（连定义草稿调试都算），
            # 永远不是计划成员，但构造点共用就共用同一格管道：拿 ctx 的值，不在这儿写死 None。
            report_id=ctx.report_id)
    await ctx.db.commit()
    req_size = len(json.dumps(req, ensure_ascii=False, default=str).encode("utf-8"))
    return schemas.DebugOut(run_id=rec.id, ok=result.ok, passed=result.passed(),
                             status=result.status, headers=result.headers,
                             body_text=result.body_text, truncated=result.truncated,
                             body_size=result.body_size, elapsed_ms=result.elapsed_ms,
                             error=result.error, assertions=result.assertions,
                             env_name=env["env_name"], run_status=rec.status,
                             fake_error=result.fake_error, extracted=result.extracted,
                             request=req, request_size=req_size,
                             console=list(getattr(result, "console", []) or []))

