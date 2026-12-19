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

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.core.versioning import assert_version
from app.modules.api_test import schemas
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.api_test.services import _fetch, _out, _user_names, version_names
from app.shared.project_gate import ensure_project_writable
from app.shared.visibility import assert_row_visible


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
            # 目标血缘在源版本下没有行：没有用例可搬，记 0（不算失败，是「源版本没这条」）。
            out.copied.append({"definition_id": t.id, "moved": 0})
            continue
        moved = 0
        for c in src_cases_by_def.get(src.id, []):
            key = (t.id, (c.name or "").strip())
            existing = tgt_case_index.get(key)
            if existing is not None:
                # 覆盖：保留目标行 id 与 sort，刷新 updated_at（同 MS :2516-2521）。
                existing.priority = c.priority
                existing.request = c.request
                existing.assertions = c.assertions
                existing.extractors = c.extractors
                existing.dataset_id = c.dataset_id
                existing.project_public = c.project_public
                existing.version_id = t.version_id
                moved += 1
            else:
                # 插入：新行，owner 继承源行（同 MS BeanUtils.copyBean 全抄语义）。
                new_case = ApiCase(
                    project_id=payload.project_id, definition_id=t.id, name=c.name,
                    priority=c.priority, request=c.request, assertions=c.assertions,
                    extractors=c.extractors, dataset_id=c.dataset_id,
                    sort=c.sort,  # 本仓无 num 列；沿用源 sort 贴近源序（见函数 docstring）
                    owner_id=c.owner_id,  # 继承源行 owner（同 MS BeanUtils 全抄）
                    project_public=c.project_public, status="normal",
                    version_id=t.version_id,  # 目标行版本（同 MS :2500）
                )
                ctx.db.add(new_case)
                tgt_case_index[key] = new_case  # 同一目标下重复源名也走覆盖分支
                moved += 1
        out.copied.append({"definition_id": t.id, "moved": moved})

    await ctx.db.commit()
    return out
