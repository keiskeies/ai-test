"""接口定义「发布版本」相关 @service（缺口 P2-9，迁移 0124）：
create_version 给一条血缘插/改一个版本行；copy_by_version 跨版本按名搬用例。

两个服务都挂在 ref_id 血缘上（models.ApiDefinition.ref_id，0124 加列+回填）：
- api_definition_create_version：在目标版本下为源定义所属血缘落一行「该版本的定义」。
  该血缘在目标版本已有行 → 覆盖那一行（同 MS ApiDefinitionService.java:831
  updateByExampleSelective 命中即 update）；没有 → 插新行（同 MS :833-845 编辑插新行）。
- api_definition_copy_by_version：把**源版本**（version_id）里的用例按 trim 名搬到
  **目标定义**（definition_ids）上：目标没有同名 → insert；有 → 覆盖（同 MS
  copyCaseByVersion:2464-2540）。**只搬用例，不搬定义**（定义行是用户选中/建好的）。

方向核实（MS ApiList.vue:1289-1291 + batchCopyCaseOrMockByVersion:2344-2356）：
version_id 是**源**版本，definition_ids 是**目标**行——不是「目标版本」。源 = 目标血缘
在源版本下的那行（status != recycled）；目标 = 选中的定义行。

latest 纯派生（lead 裁定）：不加 is_latest 列。一个 ref_id 在「项目 latest=true 版本」下
最多一行定义，读取时按 (ref_id, latest 版本) 现算。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import column as sa_column
from sqlalchemy import delete as sa_delete
from sqlalchemy import or_, select
from sqlalchemy import table as sa_table

from app.core.db import new_id
from app.core.errors import ApiError, OkOut
from app.core.service import ensure_project_access, service
from app.core.versioning import assert_version
from app.modules.api_test import schemas
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.api_test.services import _fetch, _out, _user_names, version_names
from app.shared.project_gate import ensure_project_writable
from app.shared.tags import split_tags
from app.shared.visibility import assert_row_visible

# 跨模块表名反射（契约 1：api_test 不 import mock 模型；versioning 不 import）。
# P0-3「保存并同步 / 复制版本数据」要搬 MOCK 规则与依赖关系，只读/插这两张表。
_MOCK_RULE = sa_table(
    "mock_rule",
    sa_column("id"), sa_column("project_id"), sa_column("service_id"), sa_column("name"),
    sa_column("method"), sa_column("path"), sa_column("match_type"), sa_column("status_code"),
    sa_column("headers"), sa_column("body"), sa_column("match_req"), sa_column("match_rules"),
    sa_column("match_all"), sa_column("request_body_schema"), sa_column("body_type"),
    sa_column("body_schema"), sa_column("from_api_id"), sa_column("rsp_encode"),
    sa_column("variables"), sa_column("script"), sa_column("delay_ms"), sa_column("priority"),
    sa_column("enabled"), sa_column("api_definition_id"), sa_column("created_by"),
    sa_column("updated_by"), sa_column("created_at"), sa_column("updated_at"),
)
_API_RELATION = sa_table("api_definition_relation", sa_column("id"), sa_column("project_id"),
                         sa_column("source_id"), sa_column("target_id"))
_PROJECT_VERSION = sa_table("project_version", sa_column("id"), sa_column("project_id"),
                            sa_column("name"), sa_column("latest"), sa_column("status"))

# mock_rule 拷到目标绑定时要原样搬的配置列（身份/归属/时间列另行处理）
_MOCK_COPY_COLS = (
    "name", "method", "path", "match_type", "status_code", "headers", "body", "match_req",
    "match_rules", "match_all", "request_body_schema", "body_type", "body_schema",
    "from_api_id", "rsp_encode", "variables", "script", "delay_ms", "priority", "enabled",
)


def _now() -> datetime:
    """naive UTC（与 TimestampMixin/UtcDateTime 的落库口径一致，反射表上没有 Python 默认值）。"""
    return datetime.now(UTC).replace(tzinfo=None)


async def _copy_cases_into(ctx, project_id: str, src: ApiDefinition,
                           tgt: ApiDefinition) -> int:
    """把 src 的非回收用例按 trim 名 upsert 到 tgt（保留目标 id/sort，新建新 id）。

    口径与 copy_by_version 原实现逐字一致（0127 抽出复用，多搬 case_status/tags/env_id 三列）。
    """
    if src.id == tgt.id:
        return 0
    src_cases = (await ctx.db.execute(select(ApiCase).where(
        ApiCase.definition_id == src.id, ApiCase.status != "recycled"))).scalars().all()
    tgt_cases = (await ctx.db.execute(select(ApiCase).where(
        ApiCase.definition_id == tgt.id, ApiCase.status != "recycled"))).scalars().all()
    index = {(c.name or "").strip(): c for c in tgt_cases}
    moved = 0
    for c in src_cases:
        key = (c.name or "").strip()
        existing = index.get(key)
        if existing is not None:
            existing.priority = c.priority
            existing.case_status = c.case_status
            existing.tags = c.tags
            existing.env_id = c.env_id
            existing.request = c.request
            existing.assertions = c.assertions
            existing.extractors = c.extractors
            existing.dataset_id = c.dataset_id
            existing.project_public = c.project_public
            existing.version_id = tgt.version_id
        else:
            new_case = ApiCase(
                project_id=project_id, definition_id=tgt.id, name=c.name,
                priority=c.priority, case_status=c.case_status, tags=c.tags, env_id=c.env_id,
                request=c.request, assertions=c.assertions, extractors=c.extractors,
                dataset_id=c.dataset_id, sort=c.sort, owner_id=c.owner_id,
                project_public=c.project_public, status="normal",
                version_id=tgt.version_id,
            )
            ctx.db.add(new_case)
            index[key] = new_case
        moved += 1
    return moved


async def _copy_mocks_into(ctx, project_id: str, src: ApiDefinition, tgt: ApiDefinition) -> int:
    """把绑定在 src 上的 Mock 规则复制到 tgt（按 name+method+path upsert；服务归属不变）。

    绑定轴是 api_definition_id（0097）：源规则挪到目标定义名下，名称/路径相同的既有绑定
    规则原地覆盖（不建第二条同形规则造成两条抢命中）。
    """
    if src.id == tgt.id:
        return 0
    src_rules = (await ctx.db.execute(select(_MOCK_RULE).where(
        _MOCK_RULE.c.project_id == project_id,
        _MOCK_RULE.c.api_definition_id == src.id))).mappings().all()
    if not src_rules:
        return 0
    tgt_rules = (await ctx.db.execute(select(_MOCK_RULE).where(
        _MOCK_RULE.c.project_id == project_id,
        _MOCK_RULE.c.api_definition_id == tgt.id))).mappings().all()
    index = {(r["name"], r["method"], r["path"]): r for r in tgt_rules}
    now = _now()
    moved = 0
    for r in src_rules:
        key = (r["name"], r["method"], r["path"])
        vals = {c: r[c] for c in _MOCK_COPY_COLS}
        hit = index.get(key)
        if hit is not None:
            await ctx.db.execute(_MOCK_RULE.update().where(
                _MOCK_RULE.c.id == hit["id"]).values(**vals, updated_by=ctx.user_id,
                                                     updated_at=now))
        else:
            await ctx.db.execute(_MOCK_RULE.insert().values(
                id=new_id(), project_id=project_id, service_id=r["service_id"],
                api_definition_id=tgt.id, **vals, created_by=ctx.user_id,
                updated_by=ctx.user_id, created_at=now, updated_at=now))
        moved += 1
    return moved


async def _copy_relations_into(ctx, project_id: str, src: ApiDefinition,
                               tgt: ApiDefinition) -> int:
    """把以 src 为 source 的依赖边复制到 tgt（目标边相同，去重；不复制入边）。

    方向口径：api_definition_relation 的 source=「我的前置」——版本同步时跟着走的
    是「这条接口声明自己依赖谁」，入边属于别人对它的声明，不替别人改。
    """
    if src.id == tgt.id:
        return 0
    src_edges = (await ctx.db.execute(select(_API_RELATION.c.target_id).where(
        _API_RELATION.c.project_id == project_id,
        _API_RELATION.c.source_id == src.id))).scalars().all()
    if not src_edges:
        return 0
    have = set((await ctx.db.execute(select(_API_RELATION.c.target_id).where(
        _API_RELATION.c.project_id == project_id,
        _API_RELATION.c.source_id == tgt.id))).scalars().all())
    moved = 0
    for tid in src_edges:
        if tid in have or tid == tgt.id:
            continue
        await ctx.db.execute(_API_RELATION.insert().values(
            id=new_id(), project_id=project_id, source_id=tgt.id, target_id=tid))
        have.add(tid)
        moved += 1
    return moved


async def _version_row_out(db, row: ApiDefinition, *, vnames: dict[str, str],
                           latest_vid: str | None) -> schemas.ApiDefVersionRowOut:
    return schemas.ApiDefVersionRowOut(
        id=row.id, project_id=row.project_id, ref_id=row.ref_id or row.id, name=row.name,
        protocol=getattr(row, "protocol", "http") or "http", method=row.method, path=row.path,
        status=row.status, version=row.version, version_id=row.version_id,
        version_name=vnames.get(row.version_id or ""),
        is_latest=bool(latest_vid and row.version_id == latest_vid),
        description=row.description, tags=split_tags(row.tags),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_create_version",
    description=("给一条接口血缘在指定版本下插入/更新一个版本行（0124 缺口 P2-9，对位 MS 编辑插新行）。"
                 "新行继承源定义的 ref_id 与全部定义字段；该血缘在此版本已有行则覆盖那一行。"),
    http={"method": "POST", "path": "/api-definitions/create-version", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_create_version(payload: schemas.ApiDefCreateVersionIn,
                                        ctx) -> schemas.ApiDefOut:
    """在目标版本下为源定义所属血缘落一行「该版本的定义」。

    对位 MS ApiDefinitionService.java:829-846（编辑命中 0 行 → 插新行，继承 ref_id:841）：
    这里不依赖「编辑」触发，而是一个显式的「把这条接口拉进某版本」动作。

    - 该血缘在目标版本已有行 → **覆盖**那一行（同 MS updateByExampleSelective 命中即 update，
      :830-831）。不重复插行。
    - 没有 → 插新行：新 id、继承 ref_id（:841）、继承源行的全部定义字段、version_id=目标版本。

    刻意不做的事：
    - **不走 quota_gate**（lead 裁定）：版本行不是新资产，是同一条接口在另一个版本里的形态，
      占的是同一条接口的位置，不该再吃一次「接口数量」配额。
    - **owner 用源行 owner**（同 MS :839 只改 createUser=操作者，owner/userId 沿用源）：
      「谁建谁负责」在版本线层面保持连续，不因拉了个新版本就换责任人。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    await assert_version(ctx.db, payload.project_id, payload.version_id)

    src = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(src, ctx, what="接口定义不存在")
    if src.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站，请先恢复）", 404,
                       {"definition_id": src.id})
    # 血缘键：旧行可能 ref_id 为 NULL（回填前的存量），此时以 id 作血缘起点
    # （同 MS createNewVersionOrNot 首版语义：ref_id 缺省用 id 自己）。
    ref_id = src.ref_id or src.id

    # 该血缘在目标版本已有行 → 覆盖（同 MS :830-831 命中即 update，不重复插行）。
    existing = (
        await ctx.db.execute(select(ApiDefinition).where(
            ApiDefinition.project_id == payload.project_id,
            ApiDefinition.ref_id == ref_id,
            ApiDefinition.version_id == payload.version_id,
            ApiDefinition.status != "recycled").limit(1))
    ).scalar_one_or_none()
    if existing is not None:
        e = existing
        # 覆盖 = 把源行的定义字段同步到这条版本行；id/ref_id/version_id/created_at 不动。
        e.module_id = src.module_id
        e.name = src.name
        e.protocol = src.protocol
        e.method = src.method
        e.path = src.path
        e.request = src.request
        e.status = src.status
        e.project_public = src.project_public
        e.description = src.description
        e.tags = src.tags
        e.sort = src.sort
        e.version += 1  # 乐观锁整数照旧递增（这是修订计数，不是发布版本）
    else:
        # 插新行：新 id、继承 ref_id 与全部定义字段、version_id=目标版本（同 MS :833-845）。
        e = ApiDefinition(
            project_id=payload.project_id, module_id=src.module_id, name=src.name,
            protocol=src.protocol, method=src.method, path=src.path, request=src.request,
            status=src.status, version=1,
            owner_id=src.owner_id,  # owner 沿用源行（同 MS :839 只改 createUser）
            project_public=src.project_public, description=src.description, tags=src.tags,
            version_id=payload.version_id, ref_id=ref_id, sort=src.sort,
        )
        ctx.db.add(e)
    await ctx.db.flush()
    # 0127 P0-3：保存并同步 / 新建版本时同步 CASE、MOCK、依赖关系
    if payload.sync_case:
        await _copy_cases_into(ctx, payload.project_id, src, e)
    if payload.sync_mock:
        await _copy_mocks_into(ctx, payload.project_id, src, e)
    if payload.sync_relations:
        await _copy_relations_into(ctx, payload.project_id, src, e)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {e.owner_id} if e.owner_id else set())
    vnames = await version_names(ctx.db, e.project_id, {e.version_id})
    return _out(e, produced=True, owner_name=names.get(e.owner_id or ""),
                version_name=vnames.get(e.version_id or ""))


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_copy_by_version",
    description=("把源版本的用例按名复制到选中的目标定义上（0124 缺口 P2-9，对位 MS copyCaseByVersion）。"
                 "只搬用例不搬定义；目标无同名 → 插入，有 → 覆盖。"),
    http={"method": "POST", "path": "/api-definitions/copy-by-version", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_copy_by_version(payload: schemas.ApiDefCopyByVersionIn,
                                         ctx) -> schemas.ApiDefCopyByVersionOut:
    """把 version_id（源版本）的用例按 trim 名搬到 definition_ids（目标定义）上。

    方向（对 MS ApiList.vue:1289-1291 + batchCopyCaseOrMockByVersion:2344-2356 核实）：
    version_id 是**源**版本，definition_ids 是**目标**行。不是「目标版本」——早前笔记方向错了，
    以 MS 代码为准。

    对位 MS copyCaseByVersion:2464-2540：
    - 源 = 每个目标定义的 ref_id 血缘在 version_id 版本下的那行（status != recycled，:2352-2353）。
    - 从源行读用例（:2466），按 trim 名匹配目标行下的用例（:2494-2495）。
    - 目标无同名 → insert 新行（新 id、versionId=目标行版本，:2501-2515）。
    - 目标有同名 → **覆盖**：保留目标行的 id 与 sort，刷新 updated_at（:2516-2521）。
    - 新行/覆盖行的 apiDefinitionId=目标行.id、versionId=目标行.versionId（:2499-2500）。

    本仓 ApiCase 无 num 列（models.py:96-112），MS 的 getNextNum 无处落——新行 sort 沿用源行
    sort（列表序尽量贴近源），覆盖行保留目标行 sort（:2518 保留 oldCase 的 num/sort 同口径）。
    用例 owner 继承源行（同 MS BeanUtils.copyBean 全抄语义，:2498）。

    权限 api:def:update：对位 MS controller POST /api/definition/copy/by/version =
    PROJECT_API_DEFINITION_READ_EDIT_API（ApiDefinitionController.java:146-152）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    await assert_version(ctx.db, payload.project_id, payload.version_id)

    # 去重（同 batch_copy 口径：重复 id 不重复搬）
    uniq = list(dict.fromkeys(payload.definition_ids))
    out = schemas.ApiDefCopyByVersionOut()

    # 目标行逐条取 + 可见性 + 非回收（同 batch_copy 预检口径）
    targets: list[ApiDefinition] = []
    for did in uniq:
        try:
            t = await _fetch(ctx.db, payload.project_id, did)
            assert_row_visible(t, ctx, what="接口定义不存在")
            if t.status == "recycled":
                out.skipped.append({"definition_id": did, "reason": "回收站"})
                continue
            targets.append(t)
        except ApiError as exc:
            out.skipped.append({"definition_id": did, "reason": exc.message})
    if not targets:
        return out

    # 源行：每个目标血缘在 version_id 版本下的那行（status != recycled）。
    # 用 ref_id 串血缘；目标行 ref_id 为 NULL 时以 id 作血缘起点（同 create_version）。
    ref_ids = {t.ref_id or t.id for t in targets}
    src_rows = (
        await ctx.db.execute(select(ApiDefinition).where(
            ApiDefinition.project_id == payload.project_id,
            ApiDefinition.version_id == payload.version_id,
            ApiDefinition.status != "recycled",
            ApiDefinition.ref_id.in_(ref_ids)))
    ).scalars().all()
    src_by_ref = {r.ref_id or r.id: r for r in src_rows}

    # 源用例：一次 IN 查完（只取非回收），按源定义 id 分组。
    src_def_ids = [r.id for r in src_rows]
    src_cases: list[ApiCase] = []
    if src_def_ids:
        src_cases = (
            await ctx.db.execute(select(ApiCase).where(
                ApiCase.definition_id.in_(src_def_ids),
                ApiCase.status != "recycled"))
        ).scalars().all()
    src_cases_by_def: dict[str, list[ApiCase]] = {}
    for c in src_cases:
        src_cases_by_def.setdefault(c.definition_id, []).append(c)

    # 目标用例：一次 IN 查完（只取非回收），按目标定义 id + trim 名建索引（对 MS :2469-2480）。
    tgt_def_ids = [t.id for t in targets]
    tgt_cases = (
        await ctx.db.execute(select(ApiCase).where(
            ApiCase.definition_id.in_(tgt_def_ids),
            ApiCase.status != "recycled"))
    ).scalars().all()
    tgt_case_index: dict[tuple[str, str], ApiCase] = {}
    for c in tgt_cases:
        tgt_case_index[(c.definition_id, (c.name or "").strip())] = c

    for t in targets:
        ref = t.ref_id or t.id
        src = src_by_ref.get(ref)
        if src is None:
            # 目标血缘在源版本下没有行：没有用例/规则可搬，记 0（不是失败，是「源版本没这条」）。
            out.copied.append({"definition_id": t.id, "moved": 0, "mock_moved": 0})
            continue
        moved = 0
        mock_moved = 0
        if payload.copy_case:
            for c in src_cases_by_def.get(src.id, []):
                moved += await _upsert_one_case(ctx, payload.project_id, t, c,
                                                tgt_case_index)
        if payload.copy_mock:
            mock_moved = await _copy_mocks_into(ctx, payload.project_id, src, t)
        out.copied.append({"definition_id": t.id, "moved": moved, "mock_moved": mock_moved})

    await ctx.db.commit()
    return out


async def _upsert_one_case(ctx, project_id: str, t: ApiDefinition, c: ApiCase,
                           tgt_case_index: dict[tuple[str, str], ApiCase]) -> int:
    """copy_by_version 的单条用例 upsert（按 trim 名；口径同原内联实现 + 0127 三列）。"""
    key = (t.id, (c.name or "").strip())
    existing = tgt_case_index.get(key)
    if existing is not None:
        existing.priority = c.priority
        existing.case_status = c.case_status
        existing.tags = c.tags
        existing.env_id = c.env_id
        existing.request = c.request
        existing.assertions = c.assertions
        existing.extractors = c.extractors
        existing.dataset_id = c.dataset_id
        existing.project_public = c.project_public
        existing.version_id = t.version_id
        return 1
    new_case = ApiCase(
        project_id=project_id, definition_id=t.id, name=c.name,
        priority=c.priority, case_status=c.case_status, tags=c.tags, env_id=c.env_id,
        request=c.request, assertions=c.assertions, extractors=c.extractors,
        dataset_id=c.dataset_id, sort=c.sort, owner_id=c.owner_id,
        project_public=c.project_public, status="normal",
        version_id=t.version_id,
    )
    ctx.db.add(new_case)
    tgt_case_index[key] = new_case
    return 1


# ══════════ 0127 P0-3：版本历史 / 对比 / 设为最新 / 删除版本 ══════════


async def _latest_version_id(db, project_id: str) -> str | None:
    """项目当前 latest=true 的版本 id（is_latest 由它派生，不存冗余列）。"""
    row = (await db.execute(select(_PROJECT_VERSION.c.id).where(
        _PROJECT_VERSION.c.project_id == project_id,
        _PROJECT_VERSION.c.latest.is_(True)).limit(1))).first()
    return str(row[0]) if row else None


@service(
    perm="api:def:read", effect="read", name="api_definition_versions",
    description="列出一条接口血缘在各版本下的定义行（版本历史：版本名、状态、是否项目最新）",
    http={"method": "GET", "path": "/api-definitions/{definition_id}/versions",
          "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_versions(payload: schemas.ApiDefVersionsIn,
                                  ctx) -> schemas.ApiDefVersionsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    cur = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(cur, ctx, what="接口定义不存在")
    ref = cur.ref_id or cur.id
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        or_(ApiDefinition.ref_id == ref, ApiDefinition.id == ref),
        ApiDefinition.status != "recycled",
    ).order_by(ApiDefinition.updated_at.desc(), ApiDefinition.id))).scalars().all()
    vnames = await version_names(ctx.db, payload.project_id, {r.version_id for r in rows})
    latest_vid = await _latest_version_id(ctx.db, payload.project_id)
    items = [await _version_row_out(ctx.db, r, vnames=vnames, latest_vid=latest_vid)
             for r in rows]
    return schemas.ApiDefVersionsOut(items=items, ref_id=ref, current_id=cur.id)


@service(
    perm="api:def:read", effect="read", name="api_definition_version_diff",
    description="对比两条版本行的字段级差异与请求对象顶层键差异",
    http={"method": "POST", "path": "/api-definitions/version-diff",
          "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_version_diff(payload: schemas.ApiDefVersionDiffIn,
                                      ctx) -> schemas.ApiDefVersionDiffOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    left = await _fetch(ctx.db, payload.project_id, payload.left_id)
    right = await _fetch(ctx.db, payload.project_id, payload.right_id)
    assert_row_visible(left, ctx, what="接口定义不存在")
    assert_row_visible(right, ctx, what="接口定义不存在")
    vnames = await version_names(ctx.db, payload.project_id,
                                 {left.version_id, right.version_id})
    latest_vid = await _latest_version_id(ctx.db, payload.project_id)
    scalar_fields = (
        ("name", "名称"), ("protocol", "协议"), ("method", "方法"), ("path", "路径"),
        ("status", "状态"), ("module_id", "所属模块"), ("project_public", "可见性"),
        ("description", "描述"), ("version_id", "所属版本"),
    )
    fields: list[dict] = []
    for key, label in scalar_fields:
        lv = getattr(left, key, None)
        rv = getattr(right, key, None)
        if key == "version_id":
            lv = vnames.get(lv or "", lv)
            rv = vnames.get(rv or "", rv)
        if lv != rv:
            fields.append({"field": key, "label": label, "left": lv, "right": rv})
    if split_tags(left.tags) != split_tags(right.tags):
        fields.append({"field": "tags", "label": "标签",
                       "left": split_tags(left.tags), "right": split_tags(right.tags)})
    lreq = left.request or {}
    rreq = right.request or {}
    req_diff: list[dict] = []
    for key in sorted(set(lreq) | set(rreq)):
        lv = lreq.get(key)
        rv = rreq.get(key)
        if json.dumps(lv, sort_keys=True, ensure_ascii=False) == \
                json.dumps(rv, sort_keys=True, ensure_ascii=False):
            continue
        req_diff.append({"field": key, "left": lv, "right": rv})
    return schemas.ApiDefVersionDiffOut(
        left=await _version_row_out(ctx.db, left, vnames=vnames, latest_vid=latest_vid),
        right=await _version_row_out(ctx.db, right, vnames=vnames, latest_vid=latest_vid),
        fields=fields, request_changed=bool(req_diff), request_diff=req_diff,
    )


@service(
    perm="api:def:update", effect="write", name="api_definition_set_latest",
    description="把该接口行所属的项目版本设为项目最新（委托 version_set_latest，许可位同源）",
    http={"method": "POST", "path": "/api-definitions/set-latest",
          "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_set_latest(payload: schemas.ApiDefSetLatestIn,
                                    ctx) -> schemas.ApiDefSetLatestOut:
    await ensure_project_access(ctx, payload.project_id)
    assert ctx.db is not None
    row = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(row, ctx, what="接口定义不存在")
    if not row.version_id:
        raise ApiError("validation_failed", "该接口未绑定项目版本，无法设为最新", 422,
                       {"definition_id": row.id})
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("version_set_latest")
    if spec is None:
        raise ApiError("internal_error", "version_set_latest 未注册", 500)
    await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "version_id": row.version_id}), ctx)
    vnames = await version_names(ctx.db, payload.project_id, {row.version_id})
    return schemas.ApiDefSetLatestOut(ok=True, version_id=row.version_id,
                                      version_name=vnames.get(row.version_id or ""))


@service(
    perm="api:def:delete", effect="destructive", name="api_definition_version_delete",
    description="删除接口定义的一个版本行（最后一条版本行、或仍有用例绑定的版本行 409）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/version-delete",
          "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_definition_version_delete(payload: schemas.ApiDefVersionDeleteIn,
                                        ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    row = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(row, ctx, what="接口定义不存在")
    ref = row.ref_id or row.id
    lineage = (await ctx.db.execute(select(ApiDefinition.id).where(
        ApiDefinition.project_id == payload.project_id,
        or_(ApiDefinition.ref_id == ref, ApiDefinition.id == ref),
        ApiDefinition.status != "recycled",
    ))).scalars().all()
    if len(lineage) <= 1:
        raise ApiError("conflict", "这是该接口最后一条版本行，不能删除", 409,
                       {"definition_id": row.id})
    case_count = int((await ctx.db.execute(
        select(ApiCase.id).where(ApiCase.definition_id == row.id,
                                 ApiCase.status != "recycled").limit(1))).first() is not None)
    # 仍有用例绑定的版本行不静默级联（用例是按这个版本的请求写的覆盖层，删定义会悬空）
    if case_count:
        raise ApiError("conflict", "该版本行下仍有未回收用例，请先处理用例再删除版本", 409,
                       {"definition_id": row.id})
    await ctx.db.execute(sa_delete(ApiCase).where(
        ApiCase.definition_id == row.id, ApiCase.status == "recycled"))
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)
