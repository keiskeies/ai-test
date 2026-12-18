"""项目设置 @service（D199）：应用开关 + 误报库。"""
from __future__ import annotations

import asyncio
import re
from datetime import UTC, datetime

from sqlalchemy import or_, select

from app.core.errors import ApiError, OkOut
from app.core.service import ensure_project_access, service
from app.modules.project_settings import schemas
from app.modules.project_settings.models import (
    APP_BY_KEY,
    APPLICATIONS,
    FakeError,
    ProjectApplication,
    PublicScript,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.project_gate import ensure_project_writable
from app.shared.sandbox import run_script
from app.shared.tags import join_tags, split_tags

# D250：公共脚本高级搜索白名单。只收**表格里看得见**的标量列：
# 名称 / 语言 / 版本 / 启用 / 说明。
# - `content` 是脚本正文（大文本），按它做子串搜会把 loader 压垮，也不是「列」的用法；
# - `created_by` / `updated_by` 存的是 id，界面按姓名展示（要联表），不在这把尺上；
# - `created_at` / `updated_at` 不在表格里显示（列表就按 updated_at 倒序），
#   摆进筛选面会让用户以为能按它排序/定位，先不收。
# 关键词与「只看启用」两条快捷轴保留，filter 叠加在其后。
PUBLIC_SCRIPT_LIST_FILTER = ListViewFilter(
    view_type="public_script",
    label="公共脚本",
    fields={
        "name": FieldDecl(PublicScript.name, "text", "脚本名", nullable=False),
        "language": FieldDecl(PublicScript.language, "enum", "语言", nullable=False),
        "version": FieldDecl(PublicScript.version, "number", "版本", nullable=False),
        "enabled": FieldDecl(PublicScript.enabled, "bool", "启用", nullable=False),
        "description": FieldDecl(PublicScript.description, "text", "说明"),
    },
)
register(PUBLIC_SCRIPT_LIST_FILTER)


async def _overrides(db, project_id: str) -> dict[str, bool]:
    rows = (await db.execute(select(ProjectApplication).where(
        ProjectApplication.project_id == project_id))).scalars().all()
    return {r.key: r.enabled for r in rows}


@service(
    perm="project:application:read", effect="read", name="project_application_list",
    description="项目应用开关（代码默认 + 项目覆盖；含分组/标签/说明）",
    http={"method": "GET", "path": "/project-applications", "tags": ["project_settings"]},
)
async def project_application_list(payload: schemas.ApplicationListIn,
                                   ctx) -> schemas.ApplicationListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:application:read")
    assert ctx.db is not None
    over = await _overrides(ctx.db, payload.project_id)
    return schemas.ApplicationListOut(items=[schemas.ApplicationItem(
        key=a["key"], group=a["group"], label=a["label"], description=a["description"],
        default=bool(a["default"]), enabled=over.get(a["key"], bool(a["default"])),
    ) for a in APPLICATIONS])


@service(
    perm="project:application:update", effect="write", name="project_application_update",
    description="切换项目应用开关（未知 key 422；upsert 覆盖行）",
    http={"method": "PATCH", "path": "/project-applications/{key}", "tags": ["project_settings"]},
)
async def project_application_update(payload: schemas.ApplicationUpdateIn,
                                     ctx) -> schemas.ApplicationItem:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:application:update")
    assert ctx.db is not None
    meta = APP_BY_KEY.get(payload.key)
    if meta is None:
        raise ApiError("unknown_application", "未知的项目应用开关", 422, {"key": payload.key})
    row = (await ctx.db.execute(select(ProjectApplication).where(
        ProjectApplication.project_id == payload.project_id,
        ProjectApplication.key == payload.key))).scalar_one_or_none()
    if row is None:
        row = ProjectApplication(project_id=payload.project_id, key=payload.key,
                                 enabled=payload.enabled, updated_by=ctx.user_id,
                                 updated_at=datetime.now(UTC))
        ctx.db.add(row)
    else:
        row.enabled = payload.enabled
        row.updated_by = ctx.user_id
        row.updated_at = datetime.now(UTC)
    await ctx.db.commit()
    return schemas.ApplicationItem(
        key=meta["key"], group=meta["group"], label=meta["label"],
        description=meta["description"], default=bool(meta["default"]),
        enabled=payload.enabled,
    )


@service(
    perm="project:application:read", effect="read", name="project_application_enabled",
    description="内部读取：某项目某开关是否开启（无覆盖行 = 代码默认）",
    http=None, tool=False, dynamic_perm=True,
)
async def project_application_enabled(payload: schemas.ApplicationEnabledIn,
                                      ctx) -> schemas.ApplicationEnabledOut:
    assert ctx.db is not None
    meta = APP_BY_KEY.get(payload.key)
    if meta is None:
        raise ApiError("unknown_application", "未知的项目应用开关", 422, {"key": payload.key})
    row = (await ctx.db.execute(select(ProjectApplication.enabled).where(
        ProjectApplication.project_id == payload.project_id,
        ProjectApplication.key == payload.key))).first()
    return schemas.ApplicationEnabledOut(
        key=payload.key, enabled=bool(row[0]) if row is not None else bool(meta["default"]))


# ══════════ 误报规则 ══════════
def _out(r: FakeError) -> schemas.FakeErrorOut:
    return schemas.FakeErrorOut(
        id=r.id, project_id=r.project_id, name=r.name, pattern=r.pattern,
        subject=r.subject, match_type=r.match_type, description=r.description,
        enabled=r.enabled,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at))


async def _rule(db, project_id: str, rule_id: str) -> FakeError:
    row = (await db.execute(select(FakeError).where(
        FakeError.id == rule_id, FakeError.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "误报规则不存在", 404, {"rule_id": rule_id})
    return row


def _check_regex(match_type: str | None, pattern: str | None) -> None:
    if match_type == "regex" and pattern:
        try:
            re.compile(pattern)
        except re.error as e:
            raise ApiError("bad_regex", "正则表达式非法：" + str(e), 422, {"pattern": pattern}) from e


async def _name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(FakeError.id).where(FakeError.project_id == project_id, FakeError.name == name)
    if exclude:
        stmt = stmt.where(FakeError.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="project:fake_error:read", effect="read", name="fake_error_list",
    description="误报规则列表（关键词/只看启用）",
    http={"method": "GET", "path": "/fake-errors", "tags": ["project_settings"]},
)
async def fake_error_list(payload: schemas.FakeErrorListIn,
                          ctx) -> schemas.FakeErrorListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:fake_error:read")
    assert ctx.db is not None
    stmt = select(FakeError).where(FakeError.project_id == payload.project_id)
    if payload.enabled_only:
        stmt = stmt.where(FakeError.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(or_(
            FakeError.name.contains(payload.keyword, autoescape=True),
            FakeError.pattern.contains(payload.keyword, autoescape=True),
        ))
    rows = (await ctx.db.execute(stmt.order_by(FakeError.created_at, FakeError.id))).scalars().all()
    return schemas.FakeErrorListOut(items=[_out(r) for r in rows])


@service(
    perm="project:fake_error:read", effect="read", name="fake_error_get",
    description="误报规则详情",
    http={"method": "GET", "path": "/fake-errors/{rule_id}", "tags": ["project_settings"]},
)
async def fake_error_get(payload: schemas.FakeErrorGetIn, ctx) -> schemas.FakeErrorOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:fake_error:read")
    assert ctx.db is not None
    return _out(await _rule(ctx.db, payload.project_id, payload.rule_id))


@service(
    perm="project:fake_error:create", effect="write", name="fake_error_create",
    description="新增误报规则（名称项目内唯一；regex 先编译校验）",
    http={"method": "POST", "path": "/fake-errors", "tags": ["project_settings"], "status": 201},
)
async def fake_error_create(payload: schemas.FakeErrorCreateIn,
                            ctx) -> schemas.FakeErrorOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:fake_error:create")
    assert ctx.db is not None
    if await _name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "误报规则名已存在", 409, {"name": payload.name})
    _check_regex(payload.match_type, payload.pattern)
    row = FakeError(project_id=payload.project_id, name=payload.name, pattern=payload.pattern,
                    subject=payload.subject, match_type=payload.match_type,
                    description=payload.description,
                    enabled=payload.enabled, created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _out(row)


@service(
    perm="project:fake_error:update", effect="write", name="fake_error_update",
    description="更新误报规则",
    http={"method": "PATCH", "path": "/fake-errors/{rule_id}", "tags": ["project_settings"]},
)
async def fake_error_update(payload: schemas.FakeErrorUpdateIn,
                            ctx) -> schemas.FakeErrorOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:fake_error:update")
    assert ctx.db is not None
    row = await _rule(ctx.db, payload.project_id, payload.rule_id)
    if payload.name is not None and payload.name != row.name:
        if await _name_taken(ctx.db, payload.project_id, payload.name, exclude=row.id):
            raise ApiError("conflict", "误报规则名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.pattern is not None:
        row.pattern = payload.pattern
    if payload.subject is not None:
        row.subject = payload.subject
    if payload.match_type is not None:
        row.match_type = payload.match_type
    _check_regex(row.match_type, row.pattern)
    if payload.description is not None:
        row.description = payload.description
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(row)


@service(
    perm="project:fake_error:delete", effect="destructive", name="fake_error_delete",
    description="删除误报规则",
    http={"method": "POST", "path": "/fake-errors/{rule_id}/delete", "tags": ["project_settings"]},
)
async def fake_error_delete(payload: schemas.FakeErrorDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:fake_error:delete")
    assert ctx.db is not None
    row = await _rule(ctx.db, payload.project_id, payload.rule_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="project:fake_error:read", effect="read", name="fake_error_rules",
    description="内部读取：项目内启用中的误报规则（执行期匹配用；无 HTTP 路由、不进工具表）",
    http=None, tool=False, dynamic_perm=True,
)
async def fake_error_rules(payload: schemas.FakeErrorRulesIn,
                           ctx) -> schemas.FakeErrorRulesOut:
    """执行链路的规则取数口（D325）。

    同 `project_application_enabled` 的形状：`http=None` + `tool=False` + `dynamic_perm`，
    调用方是执行核（api_test / 场景引擎）而不是用户，权限位是投影占位。
    只取 `enabled` 行（口径同 MS `ApiFakeErrorUtil.andStatusEqualTo(true)`）：
    关掉的规则继续参与匹配＝用户点了关闭但线上还在免罪，是最难查的一种假绿。
    """
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(FakeError)
        .where(FakeError.project_id == payload.project_id, FakeError.enabled.is_(True))
        .order_by(FakeError.created_at, FakeError.id))).scalars().all()
    return schemas.FakeErrorRulesOut(items=[
        schemas.FakeErrorRuleItem(rule_id=r.id, name=r.name, subject=r.subject,
                                  match_type=r.match_type, pattern=r.pattern)
        for r in rows])


# ══════════ 公共脚本 ══════════
def _script_out(r: PublicScript) -> schemas.ScriptOut:
    return schemas.ScriptOut(
        id=r.id, project_id=r.project_id, name=r.name, description=r.description,
        language=r.language, content=r.content, enabled=r.enabled, version=r.version,
        tags=split_tags(r.tags),
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at))


async def _script(db, project_id: str, script_id: str) -> PublicScript:
    row = (await db.execute(select(PublicScript).where(
        PublicScript.id == script_id,
        PublicScript.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "公共脚本不存在", 404, {"script_id": script_id})
    return row


async def _script_name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(PublicScript.id).where(PublicScript.project_id == project_id,
                                         PublicScript.name == name)
    if exclude:
        stmt = stmt.where(PublicScript.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="project:script:read", effect="read", name="public_script_list",
    description="公共脚本列表（关键词/只看启用）",
    http={"method": "GET", "path": "/public-scripts", "tags": ["project_settings"]},
)
async def public_script_list(payload: schemas.ScriptListIn, ctx) -> schemas.ScriptListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:read")
    assert ctx.db is not None
    stmt = select(PublicScript).where(PublicScript.project_id == payload.project_id)
    if payload.enabled_only:
        stmt = stmt.where(PublicScript.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(or_(
            PublicScript.name.contains(payload.keyword, autoescape=True),
            PublicScript.description.contains(payload.keyword, autoescape=True),
        ))
    stmt = stmt.where(PUBLIC_SCRIPT_LIST_FILTER.parse(payload.filter))
    rows = (await ctx.db.execute(stmt.order_by(PublicScript.updated_at.desc(),
                                              PublicScript.id))).scalars().all()
    return schemas.ScriptListOut(items=[_script_out(r) for r in rows])


@service(
    perm="project:script:read", effect="read", name="public_script_get",
    description="公共脚本详情",
    http={"method": "GET", "path": "/public-scripts/{script_id}", "tags": ["project_settings"]},
)
async def public_script_get(payload: schemas.ScriptGetIn, ctx) -> schemas.ScriptOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:read")
    assert ctx.db is not None
    return _script_out(await _script(ctx.db, payload.project_id, payload.script_id))


@service(
    perm="project:script:read", effect="read", name="public_script_resolve",
    description="把公共脚本 id 解析成可执行正文（供场景 script 步骤 / 环境前后置脚本执行链内部调用；"
                "http=None＝仅注册表分发，不开 HTTP 面）",
    http=None, tool=False, resident=False,
)
async def public_script_resolve(payload: schemas.ScriptResolveIn, ctx) -> schemas.ScriptResolveOut:
    """D351 的 script_id→content 桥：跨模块只经 REGISTRY（契约 1，调用方不 import 本模型）。

    取数走 `_script`（本项目内，否则 404）；正文/语言/启用位原样带回，**不**替调用方判
    「该不该跑」——那是调用方语义（步骤判该步 error、环境脚本报「不支持」）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:read")
    assert ctx.db is not None
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    return schemas.ScriptResolveOut(
        script_id=row.id, name=row.name, language=row.language,
        content=row.content, enabled=row.enabled)


@service(
    perm="project:script:create", effect="write", name="public_script_create",
    description="新建公共脚本（名称项目内唯一）",
    http={"method": "POST", "path": "/public-scripts", "tags": ["project_settings"], "status": 201},
)
async def public_script_create(payload: schemas.ScriptCreateIn, ctx) -> schemas.ScriptOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:create")
    assert ctx.db is not None
    if await _script_name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "脚本名已存在", 409, {"name": payload.name})
    row = PublicScript(project_id=payload.project_id, name=payload.name,
                       description=payload.description, language=payload.language,
                       content=payload.content, enabled=payload.enabled, version=1,
                       tags=join_tags(payload.tags, label="脚本标签", max_len=500),
                       created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _script_out(row)


@service(
    perm="project:script:create", effect="write", name="public_script_copy",
    description="复制公共脚本（副本进本项目；正文与语言逐字随行；可指定新名称，默认「源名 - 副本」）",
    http={"method": "POST", "path": "/public-scripts/{script_id}/copy", "tags": ["project_settings"],
          "status": 201},
    tool=False,
)
async def public_script_copy(payload: schemas.ScriptCopyIn, ctx) -> schemas.ScriptOut:
    """D673：公共脚本复制。形状照 api_definition_copy（同一把尺，别另起一套）。

    三道门顺序与创建侧逐字相同，一道不少：`ensure_project_access`（能不能看这个项目）
    → `ctx.require`（有没有造资产的位）→ `ensure_project_writable`（这个项目还在收资产吗）
    → 再答「这一条行不行」（源不存在 404 / 名字空白 422 / 重名 409）。
    漏掉 `ensure_project_writable` 的后果很具体：**归档项目拦得住新建、拦不住复制**，
    而复制在界面上就是比新建更快的那条造资产路径 —— 归档「只读」这个承诺当场作废。
    配额门这里确实没有：`quota_services.QUOTA_KEYS` 只有 member/project/api/performance/
    resource_pool 五格（`app/modules/iam/quota_services.py:41-43`），公共脚本没有配额格。
    造一个 `"script"` 键传进去是凭空的魔数（`quota_gate` 对不认识的 kind 直接放行，
    传了等于没传，还留下一条「看起来有配额门」的假线索），所以不调用并写明原因。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    name = (payload.name if payload.name is not None else f"{row.name} - 副本").strip()
    if not name:
        raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
    if await _script_name_taken(ctx.db, payload.project_id, name):
        raise ApiError("conflict", "脚本名已存在", 409, {"name": name})
    cp = PublicScript(project_id=payload.project_id, name=name,
                      description=row.description, language=row.language,
                      # content 是 Text 列，赋的是不可变的 str——同名字段天然不共享可变对象，
                      # 这里不需要 deepcopy（对照 api_definition_copy 里的 request JSON 列：
                      # 那里是 dict，不 deepcopy 副本与源会共享同一个对象）。
                      content=row.content,
                      # **跟随源的启用位**。业主的倾向与我的核对结论一致，但 MS 侧查不到依据：
                      # MeterSphere 2.10 没有「公共脚本」这个对象，最接近的是「自定义代码片段」
                      # （表 `custom_function`），它**连启用位都没有**——
                      # `framework/sdk-parent/domain/.../base/domain/CustomFunction.java:9-25`
                      # 的列是 id/name/tags/description/type/createUser/createTime/updateTime/
                      # projectId，加 BLOB 列 params/script/result，没有任何 status/enabled/version；
                      # 从 `system-setting/backend/src/main/resources/db/migration/
                      # V95__v1.13_release.sql:49-63` 建表至今没有一条 alter 加过它。
                      # 它的 copy（`project-management/backend/.../code/snippet/service/
                      # CustomFunctionService.java:113-130`）是 BeanUtils 整行照搬 + 换 id/名/
                      # 创建人/时间，所以「复制出来是启用还是停用」这个问题在 MS 无从回答。
                      # 我方按自己的语义定：跟随源。理由是**这个位今天根本不参与执行判定**，
                      # 所以「复制出停用态以防误触发」这个常见顾虑在这里是空的——
                      # 引用公共脚本的两条链都只按显式 script_id 取正文、不读 enabled：
                      # `app/modules/env/services.py:654` 解析完直接 `one["enabled"] = True`，
                      # 场景 script 步骤（`scenario/engine/handlers.py:852-861`）拿 content 就跑。
                      # 既然停用态与启用态在执行上完全等价，把它压成停用就只剩副作用：
                      # 用户复制一份启用的脚本，副本在列表里显示成「已停用」，他要手动打开——
                      # 一个改变了被复制对象语义、且没有任何保护收益的默认值。
                      # 复制的用途本来就是「拿去改完并行用」，源是启用的就跟着启用。
                      enabled=row.enabled, version=1,
                      # version=1：它是「内容改过几次」的计数（public_script_update 里内容变化才
                      # +1），副本一条变更记录都没有，照搬源的 7 就是假历史。
                      # D639 P1：标签跟随源（与 description/language 同口径——副本是「拿去改完
                      # 并行用」，标签是分拣维度，副本没理由一出生就没标签）。
                      tags=row.tags,
                      created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(cp)
    await ctx.db.commit()
    return _script_out(cp)


@service(
    perm="project:script:update", effect="write", name="public_script_update",
    description="更新公共脚本（内容变化时 version+1）",
    http={"method": "PATCH", "path": "/public-scripts/{script_id}", "tags": ["project_settings"]},
)
async def public_script_update(payload: schemas.ScriptUpdateIn, ctx) -> schemas.ScriptOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:update")
    assert ctx.db is not None
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    if payload.name is not None and payload.name != row.name:
        if await _script_name_taken(ctx.db, payload.project_id, payload.name, exclude=row.id):
            raise ApiError("conflict", "脚本名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.description is not None:
        row.description = payload.description
    if payload.language is not None:
        row.language = payload.language
    if payload.enabled is not None:
        row.enabled = payload.enabled
    if payload.content is not None and payload.content != row.content:
        row.content = payload.content
        row.version += 1
    if payload.tags is not None:
        row.tags = join_tags(payload.tags, label="脚本标签", max_len=500)
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _script_out(row)


@service(
    perm="project:script:delete", effect="destructive", name="public_script_delete",
    description="删除公共脚本",
    http={"method": "POST", "path": "/public-scripts/{script_id}/delete", "tags": ["project_settings"]},
)
async def public_script_delete(payload: schemas.ScriptDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:delete")
    assert ctx.db is not None
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="project:script:update", effect="write", name="public_script_status",
    description="启用/停用公共脚本",
    http={"method": "POST", "path": "/public-scripts/{script_id}/status", "tags": ["project_settings"]},
)
async def public_script_status(payload: schemas.ScriptStatusIn, ctx) -> schemas.ScriptOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:update")
    assert ctx.db is not None
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _script_out(row)


@service(
    perm="project:script:read", effect="read", name="public_script_debug",
    description="调试运行公共脚本（受限沙箱 exec；返回变量增量/日志/错误，不落库）",
    http={"method": "POST", "path": "/public-scripts/{script_id}/debug",
          "tags": ["project_settings"]},
)
async def public_script_debug(payload: schemas.ScriptDebugIn,
                              ctx) -> schemas.ScriptDebugOut:
    """D639 P1：公共脚本调试。对齐 MS 脚本调试的「喂输入→看输出」语义。

    跑的是 `app/shared/sandbox.run_script`（与场景 script 步骤同一个受限沙箱：AST 预检、
    超时、输出截断、禁网络/禁文件系统），**不落库**——调试是只读观察，脚本内容一字不改。
    perm 用 read 位：能看脚本就能调试它（调试不产生持久副作用）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:script:read")
    assert ctx.db is not None
    row = await _script(ctx.db, payload.project_id, payload.script_id)
    # run_script 是同步阻塞的受限 exec（内部线程 + 超时），放线程池跑避免堵事件循环。
    res = await asyncio.to_thread(
        run_script, row.content, ctx_vars=payload.ctx_vars, mode="script")
    return schemas.ScriptDebugOut(
        ok=res.ok, vars=res.vars, logs=res.logs, error=res.error, truncated=res.truncated)
