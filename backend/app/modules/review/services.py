"""用例评审域 @service（D194）。

口径（D194 计划，逐条对应 MS 取证 §C）：
- 评审状态/通过率**读时聚合**，库里没有第二份 status/pass_rate/case_count。
- 每条用例的当前结论存关联行 `result`，提交结论的同一事务重算；不是 MS 的 @Async 增量。
- 评审人只有 per-case 一张表；编辑评审人显式 replace/append 并重算受影响用例。
- 结论历史 append-only；重审把旧结论 active=False + 关联行 re_review=True。
- 评审模块删除非空拒绝（MS 会级联删评审）。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import column, func, select, table
from sqlalchemy import delete as sa_delete
from sqlalchemy import update as sa_update

from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.permissions import match_perm
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.review import schemas
from app.modules.review.models import (
    REVIEW_STAGE_DEFAULT,
    REVIEW_STAGES,
    STATUS_NORMAL,
    STATUS_RECYCLED,
    CaseReview,
    CaseReviewCase,
    CaseReviewComment,
    CaseReviewFollower,
    CaseReviewModule,
    CaseReviewResult,
    CaseReviewReviewer,
)
from app.modules.review.queries import my_todo_review_ids
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.tags import join_tags, split_tags

FUNCTIONAL_CASE = table("functional_case", column("id"), column("project_id"),
                        column("name"), column("status"), column("module_id"),
                        column("num"), column("priority"), column("tags"),
                        column("owner_id"), column("created_at"))
# D342：评审脑图要画「本评审用到的模块子树」，模块走表名反射（零跨模块 import）。
FUNCTIONAL_MODULE = table("functional_module", column("id"), column("project_id"),
                          column("parent_id"), column("name"), column("sort"), column("status"))
APP_USER = table("app_user", column("id"), column("name"), column("account"))
# D880：评审详情主表要的「所属项目」列——项目名只读反射，不跨模块 import。
PROJECT = table("project", column("id"), column("name"))

# D221：评审列表的可筛面（D47-a 三件套铺到评审页）。字段全是 case_review 上真实存在的列，
# 白名单外 400 带本页清单。这些轴刻意不进条件组：
# - `module_id` / `unfiled_only` 是左树取数轴，与条件组并行 AND 而不是互相替代；
# - `keyword` 是快捷搜索框（同名字段由它表达，进条件组会出现两套「名称含」写法）；
# - `status`（未开始/评审中/已完成）与 `pass_rate`/`case_count` 一样是**读时聚合**出来的，
#   库里没有这一列，进白名单就是假筛选项；
# - `created_by_me` / `reviewing_me` / `my_todo` 是「我」的视图开关（同一列配上当前用户，
#   不是任意值筛选）；`current`/`size` 是取数机制参数。
CASE_REVIEW_LIST_FILTER = ListViewFilter(
    view_type="case_review",
    label="用例评审",
    fields={
        "num": FieldDecl(CaseReview.num, "number", "编号", nullable=False),
        "name": FieldDecl(CaseReview.name, "text", "评审名称", nullable=False),
        "description": FieldDecl(CaseReview.description, "text", "描述"),
        "pass_rule": FieldDecl(CaseReview.pass_rule, "enum", "通过规则", nullable=False),
        "started": FieldDecl(CaseReview.started, "bool", "已开始", nullable=False),
        "start_at": FieldDecl(CaseReview.start_at, "time", "开始时间"),
        "end_at": FieldDecl(CaseReview.end_at, "time", "结束时间"),
        "created_by": FieldDecl(CaseReview.created_by, "id", "创建人"),
        "updated_by": FieldDecl(CaseReview.updated_by, "id", "更新人"),
        "created_at": FieldDecl(CaseReview.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(CaseReview.updated_at, "time", "更新时间", nullable=False),
    },
)
register(CASE_REVIEW_LIST_FILTER)


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _next_num(ctx, project_id: str) -> int:
    spec = REGISTRY.get("project_num_next")
    assert spec is not None
    out = await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "case_review",
    }), ctx)
    return int(out.num)


async def _module(db, project_id: str, module_id: str, *, include_recycled: bool = False) -> CaseReviewModule:
    row = (await db.execute(select(CaseReviewModule).where(
        CaseReviewModule.id == module_id,
        CaseReviewModule.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评审模块不存在", 404, {"module_id": module_id})
    if row.status == STATUS_RECYCLED and not include_recycled:
        raise ApiError("not_found", "评审模块不存在（在回收站）", 404, {"module_id": module_id})
    return row


async def _review(db, project_id: str, review_id: str) -> CaseReview:
    row = (await db.execute(select(CaseReview).where(
        CaseReview.id == review_id, CaseReview.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评审不存在", 404, {"review_id": review_id})
    return row


async def _link(db, project_id: str, review_id: str, case_id: str) -> CaseReviewCase:
    row = (await db.execute(select(CaseReviewCase).where(
        CaseReviewCase.project_id == project_id,
        CaseReviewCase.review_id == review_id,
        CaseReviewCase.case_id == case_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "用例不在该评审里", 404, {"case_id": case_id})
    return row


async def _case_names(db, project_id: str, case_ids: set[str]) -> dict[str, str]:
    if not case_ids:
        return {}
    rows = (await db.execute(select(FUNCTIONAL_CASE.c.id, FUNCTIONAL_CASE.c.name).where(
        FUNCTIONAL_CASE.c.project_id == project_id,
        FUNCTIONAL_CASE.c.id.in_(case_ids)))).all()
    return {r.id: r.name for r in rows}


async def _case_extras(db, project_id: str, case_ids: set[str]) -> dict[str, dict]:
    """D880：评审详情主表按 MS 对齐的只读列（等级/标签/所属模块/所属项目/责任人/创建时间）。

    一次批量查，行数 = 本页用例数；module_path 与 MS 一致是「从项目根到叶」的模块全路径，
    前端在它前面拼 "/{项目名}"（同 caseReviews.tsx 的 modulePathMap 口径）。
    用例被物理删的行不出现（调用方照 case_exists=False 兜底）。
    """
    if not case_ids:
        return {}
    rows = (await db.execute(select(
        FUNCTIONAL_CASE.c.id, FUNCTIONAL_CASE.c.num, FUNCTIONAL_CASE.c.priority,
        FUNCTIONAL_CASE.c.tags, FUNCTIONAL_CASE.c.owner_id, FUNCTIONAL_CASE.c.created_at,
        FUNCTIONAL_CASE.c.module_id).where(
        FUNCTIONAL_CASE.c.project_id == project_id,
        FUNCTIONAL_CASE.c.id.in_(case_ids)))).all()
    owners = await _user_names(db, {r.owner_id for r in rows})
    mod_rows = (await db.execute(select(
        FUNCTIONAL_MODULE.c.id, FUNCTIONAL_MODULE.c.parent_id,
        FUNCTIONAL_MODULE.c.name).where(
        FUNCTIONAL_MODULE.c.project_id == project_id))).all()
    by_id = {str(m.id): m for m in mod_rows}
    pname = (await db.execute(select(PROJECT.c.name).where(PROJECT.c.id == project_id))).scalar_one_or_none()

    def _module_path(mid: str | None) -> str | None:
        if not mid:
            return None
        parts: list[str] = []
        cur = by_id.get(mid)
        seen: set[str] = set()
        while cur is not None and str(cur.id) not in seen:
            seen.add(str(cur.id))
            parts.append(cur.name)
            cur = by_id.get(str(cur.parent_id)) if cur.parent_id else None
        return "/".join(reversed(parts)) or None

    out: dict[str, dict] = {}
    for r in rows:
        out[r.id] = {
            "num": r.num, "priority": r.priority,
            "tags": split_tags(r.tags), "owner_id": r.owner_id,
            "owner_name": owners.get(r.owner_id) if r.owner_id else None,
            "module_id": r.module_id, "module_path": _module_path(r.module_id),
            "project_name": pname, "created_at": schemas.iso(r.created_at),
        }
    return out


async def _validate_cases(db, project_id: str, case_ids: list[str]) -> list[str]:
    uniq = list(dict.fromkeys(case_ids))
    if not uniq:
        return []
    rows = (await db.execute(select(FUNCTIONAL_CASE.c.id).where(
        FUNCTIONAL_CASE.c.project_id == project_id,
        FUNCTIONAL_CASE.c.id.in_(uniq),
        FUNCTIONAL_CASE.c.status == STATUS_NORMAL))).scalars().all()
    found = set(rows)
    missing = [c for c in uniq if c not in found]
    if missing:
        raise ApiError("unknown_case", "有 " + str(len(missing)) + " 条用例不存在、在回收站或不属于本项目",
                       422, {"missing": missing})
    return uniq


async def _validate_users(db, user_ids: list[str]) -> list[str]:
    uniq = list(dict.fromkeys(user_ids))
    if not uniq:
        return []
    rows = (await db.execute(select(APP_USER.c.id).where(APP_USER.c.id.in_(uniq)))).scalars().all()
    found = set(rows)
    missing = [u for u in uniq if u not in found]
    if missing:
        raise ApiError("unknown_user", "有评审人不存在", 422, {"missing": missing})
    return uniq


async def _reviewers_map(db, review_id: str, case_ids: list[str]) -> dict[str, list[schemas.ReviewerOut]]:
    if not case_ids:
        return {}
    rows = (await db.execute(select(CaseReviewReviewer).where(
        CaseReviewReviewer.review_id == review_id,
        CaseReviewReviewer.case_id.in_(case_ids)))).scalars().all()
    names = await _user_names(db, {r.user_id for r in rows})
    out: dict[str, list[schemas.ReviewerOut]] = {c: [] for c in case_ids}
    for r in rows:
        out.setdefault(r.case_id, []).append(
            schemas.ReviewerOut(user_id=r.user_id, name=names.get(r.user_id)))
    return out


async def _reviewer_ids(db, review_id: str, case_id: str) -> set[str]:
    rows = (await db.execute(select(CaseReviewReviewer.user_id).where(
        CaseReviewReviewer.review_id == review_id,
        CaseReviewReviewer.case_id == case_id))).scalars().all()
    return set(rows)


async def _latest_active(db, review_id: str, case_id: str) -> dict[str, CaseReviewResult]:
    rows = (await db.execute(select(CaseReviewResult).where(
        CaseReviewResult.review_id == review_id,
        CaseReviewResult.case_id == case_id,
        CaseReviewResult.active.is_(True)).order_by(
        CaseReviewResult.created_at.desc(), CaseReviewResult.id.desc()))).scalars().all()
    out: dict[str, CaseReviewResult] = {}
    for r in rows:
        out.setdefault(r.user_id, r)
    return out


def _case_result(pass_rule: str, reviewers: set[str], latest: dict[str, CaseReviewResult]) -> str:
    """由每位评审人的最新 active 结论算用例当前结论。"""
    if pass_rule == "multiple":
        required = reviewers or set(latest)
        if any(r.action == "fail" for r in latest.values() if (not required or r.user_id in required)):
            return "fail"
        if required and all(latest.get(u) is not None and latest[u].action == "pass" for u in required):
            return "pass"
        return "pending"
    # single：最新一条非建议结论说了算（suggestion 不定结论）
    decisive = [r for u, r in latest.items()
                if (not reviewers or u in reviewers) and r.action in ("pass", "fail")]
    if not decisive:
        return "pending"
    decisive.sort(key=lambda r: (r.created_at, r.id), reverse=True)
    return decisive[0].action


async def _recompute_case(db, link: CaseReviewCase, pass_rule: str) -> None:
    reviewers = await _reviewer_ids(db, link.review_id, link.case_id)
    latest = await _latest_active(db, link.review_id, link.case_id)
    link.result = _case_result(pass_rule, reviewers, latest)
    if link.result in ("pass", "fail"):
        link.re_review = False


def _summary(started: bool, links: list[CaseReviewCase]) -> dict:
    total = len(links)
    passed = sum(1 for x in links if x.result == "pass")
    resolved = sum(1 for x in links if x.result in ("pass", "fail"))
    if not started:
        status = "not_started"
    elif total > 0 and resolved == total:
        status = "completed"
    else:
        status = "in_review"
    rate = round(passed * 100.0 / total, 2) if total else 0.0
    return {"status": status, "case_count": total, "pass_count": passed,
            "resolved_count": resolved, "pass_rate": rate}


def _stage_of(review: CaseReview, status: str) -> str:
    """0125：生命周期阶段——显式存了就用存的，存量 NULL 按派生 status 回退。"""
    if review.stage in REVIEW_STAGES:
        return review.stage
    return {"not_started": "prepare", "in_review": "underway",
            "completed": "completed"}.get(status, REVIEW_STAGE_DEFAULT)


def _apply_stage(review: CaseReview, target: str) -> None:
    current = _stage_of(review, _summary(review.started, []).get("status", "not_started"))
    if current == "archived" and target != "archived":
        raise ApiError("archived_terminal", "已归档的评审不能再改状态", 409,
                       {"stage": current})
    review.stage = target
    if target in ("underway", "completed", "finished", "archived"):
        review.started = True


async def _review_fields(db, review: CaseReview) -> dict:
    """ReviewOut 的共用出参装配。抽成 dict 是为了让详情/列表两种扩展形状共用同一份取数。"""
    links = (await db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id == review.id))).scalars().all()
    s = _summary(review.started, list(links))
    reviewer_ids_rows = (await db.execute(
        select(func.distinct(CaseReviewReviewer.user_id)).where(
            CaseReviewReviewer.review_id == review.id))).scalars().all()
    reviewer_names_map = await _user_names(db, set(reviewer_ids_rows))
    reviewer_count = len(reviewer_ids_rows)
    names = await _user_names(db, {review.created_by})
    return dict(
        id=review.id, num=review.num, project_id=review.project_id,
        module_id=review.module_id, name=review.name, description=review.description,
        pass_rule=review.pass_rule, tags=split_tags(review.tags),
        start_at=schemas.iso(review.start_at),
        end_at=schemas.iso(review.end_at), started=review.started,
        status=s["status"], stage=_stage_of(review, s["status"]),
        case_count=s["case_count"], pass_count=s["pass_count"],
        resolved_count=s["resolved_count"], pass_rate=s["pass_rate"],
        reviewer_count=reviewer_count,
        reviewer_names=sorted((reviewer_names_map.get(u) or u) for u in reviewer_ids_rows),
        created_by=review.created_by,
        created_by_name=names.get(review.created_by or ""),
        created_at=schemas.iso(review.created_at), updated_at=schemas.iso(review.updated_at),
    )


async def _review_out(db, review: CaseReview) -> schemas.ReviewOut:
    return schemas.ReviewOut(**await _review_fields(db, review))


async def _review_detail_out(db, review: CaseReview,
                             user_id: str) -> schemas.ReviewDetailOut:
    """D334：详情多两样——我关注了没、一共几人关注。都是现查，不存冗余列。"""
    return schemas.ReviewDetailOut(
        followed=bool(await _followed_review_ids(db, [review.id], user_id)),
        follower_count=await _follower_count(db, review.id),
        **(await _review_fields(db, review)))


async def _followed_review_ids(db, review_ids: list[str], user_id: str) -> set[str]:
    """D334：一页一条 IN 查完「我关注了哪几个评审」，不逐行问（同 D234/D333 口径）。"""
    if not review_ids or not user_id:
        return set()
    rows = (await db.execute(select(CaseReviewFollower.review_id).where(
        CaseReviewFollower.review_id.in_(review_ids),
        CaseReviewFollower.user_id == user_id))).scalars().all()
    return set(rows)


async def _follower_count(db, review_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(CaseReviewFollower).where(
        CaseReviewFollower.review_id == review_id))).scalar_one())


# ══════════ 评审模块树 ══════════
def _build_tree(nodes: list[CaseReviewModule], counts: dict[str, int]) -> list[schemas.ReviewModuleNode]:
    by_id = {n.id: schemas.ReviewModuleNode(id=n.id, parent_id=n.parent_id, name=n.name,
                                            sort=n.sort, status=n.status,
                                            review_count=counts.get(n.id, 0)) for n in nodes}
    roots: list[schemas.ReviewModuleNode] = []
    for n in sorted(nodes, key=lambda x: (x.sort, x.name, x.id)):
        node = by_id[n.id]
        if n.parent_id and n.parent_id in by_id:
            by_id[n.parent_id].children.append(node)
        else:
            roots.append(node)
    return roots


@service(
    perm="review:module:read", effect="read", name="review_module_tree",
    description="评审模块树（含每个模块的评审数；回收站另列）",
    http={"method": "GET", "path": "/case-review-modules/tree", "tags": ["review"]},
)
async def review_module_tree(payload: schemas.ReviewModuleTreeIn, ctx) -> schemas.ReviewModuleTreeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(CaseReviewModule).where(
        CaseReviewModule.project_id == payload.project_id))).scalars().all()
    normal = [m for m in rows if m.status == STATUS_NORMAL]
    recycled = [m for m in rows if m.status == STATUS_RECYCLED]
    counts: dict[str, int] = {}
    if normal:
        cr = (await ctx.db.execute(select(CaseReview.module_id, func.count()).where(
            CaseReview.project_id == payload.project_id,
            CaseReview.module_id.is_not(None)).group_by(CaseReview.module_id))).all()
        counts = {mid: int(n) for mid, n in cr}
    return schemas.ReviewModuleTreeOut(
        tree=_build_tree(normal, counts),
        recycled=[schemas.ReviewModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                                           sort=m.sort, status=m.status) for m in recycled]
        if payload.include_recycled else [],
    )


async def _sibling_taken(db, project_id: str, parent_id: str | None, name: str,
                         exclude: str | None = None) -> bool:
    stmt = select(CaseReviewModule.id).where(
        CaseReviewModule.project_id == project_id, CaseReviewModule.name == name,
        CaseReviewModule.status == STATUS_NORMAL)
    stmt = stmt.where(CaseReviewModule.parent_id.is_(None)) if parent_id is None \
        else stmt.where(CaseReviewModule.parent_id == parent_id)
    if exclude:
        stmt = stmt.where(CaseReviewModule.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="review:module:create", effect="write", name="review_module_create",
    description="新建评审模块（同父重名 409）",
    http={"method": "POST", "path": "/case-review-modules", "tags": ["review"], "status": 201},
)
async def review_module_create(payload: schemas.ReviewModuleCreateIn,
                               ctx) -> schemas.ReviewModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:create")
    assert ctx.db is not None
    if payload.parent_id:
        await _module(ctx.db, payload.project_id, payload.parent_id)
    if await _sibling_taken(ctx.db, payload.project_id, payload.parent_id, payload.name):
        raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": payload.name})
    m = CaseReviewModule(project_id=payload.project_id, parent_id=payload.parent_id,
                         name=payload.name, sort=payload.sort)
    ctx.db.add(m)
    await ctx.db.commit()
    return schemas.ReviewModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                                    sort=m.sort, status=m.status)


async def _would_cycle(db, project_id: str, module_id: str, new_parent: str | None) -> bool:
    cur, guard = new_parent, 0
    while cur:
        if cur == module_id:
            return True
        row = (await db.execute(select(CaseReviewModule.parent_id).where(
            CaseReviewModule.id == cur, CaseReviewModule.project_id == project_id))).first()
        cur = row[0] if row else None
        guard += 1
        if guard > 10000:
            return True
    return False


@service(
    perm="review:module:update", effect="write", name="review_module_update",
    description="更新/移动评审模块（防环、同父重名 409）",
    http={"method": "PATCH", "path": "/case-review-modules/{module_id}", "tags": ["review"]},
)
async def review_module_update(payload: schemas.ReviewModuleUpdateIn,
                               ctx) -> schemas.ReviewModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:update")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    parent_id = m.parent_id
    if payload.parent_set:
        parent_id = payload.parent_id
        if parent_id:
            await _module(ctx.db, payload.project_id, parent_id)
            if await _would_cycle(ctx.db, payload.project_id, m.id, parent_id):
                raise ApiError("cycle", "不能把模块移动到自己的子树里", 422, {"module_id": m.id})
    name = payload.name if payload.name is not None else m.name
    if (payload.name is not None and payload.name != m.name) or payload.parent_set:
        if await _sibling_taken(ctx.db, payload.project_id, parent_id, name, exclude=m.id):
            raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": name})
    m.name, m.parent_id = name, parent_id
    if payload.sort is not None:
        m.sort = payload.sort
    await ctx.db.commit()
    return schemas.ReviewModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                                    sort=m.sort, status=m.status)


@service(
    perm="review:module:delete", effect="destructive", name="review_module_delete",
    description="评审模块放入回收站（有子模块或评审 → 409）",
    http={"method": "POST", "path": "/case-review-modules/{module_id}/delete", "tags": ["review"]},
)
async def review_module_delete(payload: schemas.ReviewModuleGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:delete")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    kids = int((await ctx.db.execute(select(func.count()).select_from(CaseReviewModule).where(
        CaseReviewModule.parent_id == m.id,
        CaseReviewModule.status == STATUS_NORMAL))).scalar_one())
    reviews = int((await ctx.db.execute(select(func.count()).select_from(CaseReview).where(
        CaseReview.module_id == m.id))).scalar_one())
    if kids or reviews:
        raise ApiError("module_not_empty",
                       "模块下还有 " + str(kids) + " 个子模块、" + str(reviews) + " 个评审，不能回收",
                       409, {"module_id": m.id, "children": kids, "reviews": reviews})
    m.status = STATUS_RECYCLED
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="review:module:update", effect="write", name="review_module_restore",
    description="从回收站恢复评审模块（父在回收站/同级重名 → 409）",
    http={"method": "POST", "path": "/case-review-modules/{module_id}/restore", "tags": ["review"]},
)
async def review_module_restore(payload: schemas.ReviewModuleGetIn,
                                ctx) -> schemas.ReviewModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:update")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id, include_recycled=True)
    if m.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "模块不在回收站", 404, {"module_id": m.id})
    if m.parent_id:
        parent = await _module(ctx.db, payload.project_id, m.parent_id, include_recycled=True)
        if parent.status == STATUS_RECYCLED:
            raise ApiError("parent_recycled", "父模块在回收站：先恢复父模块", 409, {"module_id": m.id})
    if await _sibling_taken(ctx.db, payload.project_id, m.parent_id, m.name, exclude=m.id):
        raise ApiError("conflict", "回收期间同级出现了同名模块：先处理它再恢复", 409, {"name": m.name})
    m.status = STATUS_NORMAL
    await ctx.db.commit()
    return schemas.ReviewModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                                    sort=m.sort, status=m.status)


@service(
    perm="review:module:delete", effect="destructive", name="review_module_purge",
    description="彻底删除评审模块（必须已回收且无子模块/评审；逐字确认名称）",
    http={"method": "POST", "path": "/case-review-modules/{module_id}/purge", "tags": ["review"]},
    tool=False,
)
async def review_module_purge(payload: schemas.ReviewModulePurgeIn,
                              ctx) -> schemas.ReviewModulePurgeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:module:delete")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id, include_recycled=True)
    if m.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的模块", 409, {"module_id": m.id})
    if payload.confirm_name != m.name:
        raise ApiError("name_mismatch", "确认名称与模块名不一致，未删除", 409, {"module_id": m.id})
    kids = int((await ctx.db.execute(select(func.count()).select_from(CaseReviewModule).where(
        CaseReviewModule.parent_id == m.id))).scalar_one())
    reviews = int((await ctx.db.execute(select(func.count()).select_from(CaseReview).where(
        CaseReview.module_id == m.id))).scalar_one())
    if kids or reviews:
        raise ApiError("module_not_empty", "模块下仍有子模块或评审，不能彻底删除", 409,
                       {"module_id": m.id, "children": kids, "reviews": reviews})
    await ctx.db.delete(m)
    await ctx.db.commit()
    return schemas.ReviewModulePurgeOut(ok=True, purged_modules=1)


# ══════════ 评审本体 ══════════
@service(
    perm="review:review:read", effect="read", name="review_list",
    description="评审列表（模块/关键词/状态/我创建/我评审/我的待办；页码分页）",
    http={"method": "GET", "path": "/case-reviews", "tags": ["review"]},
)
async def review_list(payload: schemas.ReviewListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    stmt = select(CaseReview).where(CaseReview.project_id == payload.project_id)
    if payload.unfiled_only:
        stmt = stmt.where(CaseReview.module_id.is_(None))
    elif payload.module_id:
        stmt = stmt.where(CaseReview.module_id == payload.module_id)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(CaseReview.name.like(kw) | CaseReview.description.like(kw))
    # D291：标签精确匹配（FIND_IN_SET，不用 LIKE——bug1 不命中 bug10）
    if payload.tag and payload.tag.strip():
        stmt = stmt.where(func.find_in_set(payload.tag.strip(), CaseReview.tags) > 0)
    if payload.created_by_me:
        stmt = stmt.where(CaseReview.created_by == ctx.user_id)
    # D334：「只看我关注的」是视图轴，与 created_by_me / reviewing_me 同族——它问的是
    # 「我和这一行的关系」，所以刻意不进 CASE_REVIEW_LIST_FILTER 白名单（理由见该处注释）。
    if payload.followed_by_me:
        stmt = stmt.where(CaseReview.id.in_(
            select(CaseReviewFollower.review_id).where(
                CaseReviewFollower.project_id == payload.project_id,
                CaseReviewFollower.user_id == ctx.user_id)))
    if payload.reviewing_me or payload.my_todo:
        mine = select(CaseReviewReviewer.review_id).where(
            CaseReviewReviewer.user_id == ctx.user_id).distinct()
        stmt = stmt.where(CaseReview.id.in_(mine))
        if payload.my_todo:
            # D227：谓词抽到 review/queries.py，与工作台「待我评审」共用一份实现。
            stmt = stmt.where(CaseReview.id.in_(my_todo_review_ids(ctx.user_id)))
    if payload.status:
        cc = select(func.count()).select_from(CaseReviewCase).where(
            CaseReviewCase.review_id == CaseReview.id).scalar_subquery()
        rc = select(func.count()).select_from(CaseReviewCase).where(
            CaseReviewCase.review_id == CaseReview.id,
            CaseReviewCase.result.in_(("pass", "fail"))).scalar_subquery()
        if payload.status == "not_started":
            stmt = stmt.where(CaseReview.started.is_(False))
        elif payload.status == "completed":
            stmt = stmt.where(CaseReview.started.is_(True), cc > 0, rc == cc)
        else:
            stmt = stmt.where(CaseReview.started.is_(True), (cc == 0) | (rc < cc))
    # D221：高级搜索条件组进同一个 WHERE（OR 组自带括号，吃不掉项目/模块/我相关谓词）。
    # 谓词写在 order_by 与 paginate_page 之前——total 与 items 吃同一份条件。
    stmt = stmt.where(CASE_REVIEW_LIST_FILTER.parse(payload.filter))
    stmt = stmt.order_by(CaseReview.created_at.desc(), CaseReview.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    rows = page.items
    if not rows:
        return Page(items=[], next_cursor=None, total=page.total)
    ids = [r.id for r in rows]
    links = (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id.in_(ids)))).scalars().all()
    by_review: dict[str, list[CaseReviewCase]] = {i: [] for i in ids}
    for lnk in links:
        by_review.setdefault(lnk.review_id, []).append(lnk)
    rev_counts = dict((await ctx.db.execute(
        select(CaseReviewReviewer.review_id, func.count(func.distinct(CaseReviewReviewer.user_id)))
        .where(CaseReviewReviewer.review_id.in_(ids)).group_by(CaseReviewReviewer.review_id))).all())
    rev_user_rows = (await ctx.db.execute(
        select(CaseReviewReviewer.review_id, CaseReviewReviewer.user_id)
        .where(CaseReviewReviewer.review_id.in_(ids)).distinct())).all()
    rev_users: dict[str, set[str]] = {}
    for rid, uid in rev_user_rows:
        rev_users.setdefault(rid, set()).add(uid)
    rev_names_map = await _user_names(ctx.db, set().union(*rev_users.values()) if rev_users else set())
    names = await _user_names(ctx.db, {r.created_by for r in rows})
    # D334：一页一次 IN 取「我关注了哪几个」，逐行问就是 N+1（同 D234/D333 口径）。
    followed_ids = await _followed_review_ids(ctx.db, ids, ctx.user_id)
    items = []
    for r in rows:
        s = _summary(r.started, by_review.get(r.id, []))
        items.append(schemas.ReviewListRowOut(
            followed=r.id in followed_ids,
            id=r.id, num=r.num, project_id=r.project_id, module_id=r.module_id, name=r.name,
            description=r.description, pass_rule=r.pass_rule, tags=split_tags(r.tags),
            start_at=schemas.iso(r.start_at),
            end_at=schemas.iso(r.end_at), started=r.started, status=s["status"],
            stage=_stage_of(r, s["status"]),
            case_count=s["case_count"], pass_count=s["pass_count"],
            resolved_count=s["resolved_count"], pass_rate=s["pass_rate"],
            reviewer_count=int(rev_counts.get(r.id, 0)),
            reviewer_names=sorted((rev_names_map.get(u) or u) for u in rev_users.get(r.id, set())),
            created_by=r.created_by,
            created_by_name=names.get(r.created_by or ""),
            created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at),
        ))
    return Page(items=items, next_cursor=None, total=page.total)


@service(
    perm="review:review:create", effect="write", name="review_create",
    description="新建评审（可带用例与评审人；评审人按用例笛卡尔分派；num 项目内唯一）",
    http={"method": "POST", "path": "/case-reviews", "tags": ["review"], "status": 201},
)
async def review_create(payload: schemas.ReviewCreateIn, ctx) -> schemas.ReviewOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:create")
    assert ctx.db is not None
    if payload.module_id:
        await _module(ctx.db, payload.project_id, payload.module_id)
    if payload.start_at and payload.end_at and payload.end_at < payload.start_at:
        raise ApiError("bad_time_range", "结束时间不能早于开始时间", 422, {})
    case_ids = await _validate_cases(ctx.db, payload.project_id, payload.case_ids)
    reviewer_ids = await _validate_users(ctx.db, payload.reviewer_ids)
    num = await _next_num(ctx, payload.project_id)
    r = CaseReview(project_id=payload.project_id, num=num, module_id=payload.module_id,
                   name=payload.name, description=payload.description,
                   pass_rule=payload.pass_rule, tags=join_tags(payload.tags),
                   start_at=payload.start_at, end_at=payload.end_at,
                   started=False, created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(r)
    await ctx.db.flush()
    for i, cid in enumerate(case_ids):
        ctx.db.add(CaseReviewCase(project_id=payload.project_id, review_id=r.id, case_id=cid,
                                  sort=i, result="pending", re_review=False, created_by=ctx.user_id))
        for uid in reviewer_ids:
            ctx.db.add(CaseReviewReviewer(review_id=r.id, case_id=cid, user_id=uid,
                                          project_id=payload.project_id))
    await ctx.db.commit()
    return await _review_out(ctx.db, r)


@service(
    perm="review:review:read", effect="read", name="review_get",
    description="评审详情（头信息 + 读时聚合的状态/通过率）",
    http={"method": "GET", "path": "/case-reviews/{review_id}", "tags": ["review"]},
)
async def review_get(payload: schemas.ReviewGetIn, ctx) -> schemas.ReviewDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    return await _review_detail_out(ctx.db, r, ctx.user_id)


@service(
    perm="review:review:update", effect="write", name="review_update",
    description="编辑评审（通过规则不可改；模块/时间窗/名称/描述）",
    http={"method": "PATCH", "path": "/case-reviews/{review_id}", "tags": ["review"]},
)
async def review_update(payload: schemas.ReviewUpdateIn, ctx) -> schemas.ReviewOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    if payload.pass_rule is not None and payload.pass_rule != r.pass_rule:
        raise ApiError("pass_rule_immutable", "通过规则创建后不可修改", 422,
                       {"pass_rule": r.pass_rule})
    if payload.name is not None:
        r.name = payload.name
    if payload.description is not None:
        r.description = payload.description
    if payload.tags is not None:
        r.tags = join_tags(payload.tags)
    if payload.module_set:
        if payload.module_id:
            await _module(ctx.db, payload.project_id, payload.module_id)
        r.module_id = payload.module_id
    if payload.start_at_set:
        r.start_at = payload.start_at
    if payload.end_at_set:
        r.end_at = payload.end_at
    if r.start_at and r.end_at and r.end_at < r.start_at:
        raise ApiError("bad_time_range", "结束时间不能早于开始时间", 422, {})
    # 0125：编辑态可改生命周期阶段（MS TestCaseReviewEdit statusChange）与评审人。
    if payload.stage is not None:
        _apply_stage(r, payload.stage)
    if payload.reviewer_ids is not None:
        reviewer_ids = await _validate_users(ctx.db, payload.reviewer_ids)
        links = (await ctx.db.execute(select(CaseReviewCase).where(
            CaseReviewCase.review_id == r.id))).scalars().all()
        for lnk in links:
            await ctx.db.execute(sa_delete(CaseReviewReviewer).where(
                CaseReviewReviewer.review_id == r.id,
                CaseReviewReviewer.case_id == lnk.case_id))
            for uid in reviewer_ids:
                ctx.db.add(CaseReviewReviewer(review_id=r.id, case_id=lnk.case_id,
                                              user_id=uid, project_id=r.project_id))
            await ctx.db.flush()
            await _recompute_case(ctx.db, lnk, r.pass_rule)
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _review_out(ctx.db, r)


@service(
    perm="review:review:update", effect="write", name="review_stage_update",
    description="评审生命周期流转（prepare/underway/completed/finished/archived）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/stage", "tags": ["review"]},
    tool=False,
)
async def review_stage_update(payload: schemas.ReviewStageIn, ctx) -> schemas.ReviewOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    _apply_stage(r, payload.stage)
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _review_out(ctx.db, r)


@service(
    perm="review:review:delete", effect="destructive", name="review_delete",
    description="删除评审（硬删关联/评审人/结论；逐字确认名称）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/delete", "tags": ["review"]},
    tool=False,
)
async def review_delete(payload: schemas.ReviewDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:delete")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    if payload.confirm_name != r.name:
        raise ApiError("name_mismatch", "确认名称与评审名不一致，未删除", 409, {"review_id": r.id})
    await ctx.db.execute(sa_delete(CaseReviewResult).where(CaseReviewResult.review_id == r.id))
    await ctx.db.execute(sa_delete(CaseReviewReviewer).where(CaseReviewReviewer.review_id == r.id))
    await ctx.db.execute(sa_delete(CaseReviewCase).where(CaseReviewCase.review_id == r.id))
    # D334：全库无外键，级联必须写出来。评审是硬删（没有回收站这条路），所以关注行必须
    # 跟着走：留下的行没有任何入口读得到（列表 join 的是活评审），只能占库。
    await ctx.db.execute(sa_delete(CaseReviewFollower).where(
        CaseReviewFollower.review_id == r.id))
    # D675：评论随评审硬删（同上，无外键 ⇒ 级联必须写出来）。它排在关联行之前之后都行，
    # 但必须在 `delete(r)` 之前同事务，否则中途报错会留下「评审没了、评论还在」的行。
    await _purge_comments(ctx.db, review_id=r.id)
    await ctx.db.delete(r)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ D334：评审关注人 + 批量移模块（审计 A7）══════════
@service(
    perm="review:review:update", effect="write", name="review_follow",
    description="关注评审（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/follow", "tags": ["review"]},
    tool=False,
)
async def review_follow(payload: schemas.ReviewFollowIn,
                        ctx) -> schemas.ReviewFollowOut:
    """D334：关注是个人行为，但写副作用一律走写位（`review:review:update`），不借 read——
    与 defect/functional/api 三类同一条口径（只读角色不该改动关注行）。

    幂等靠「先查在不在、不在才插」而不是靠 DB 报错兜：复合主键撞了会抛 IntegrityError
    变成 500，而重复点星是正常操作，不是服务端错误。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    existing = (await ctx.db.execute(select(CaseReviewFollower).where(
        CaseReviewFollower.review_id == r.id,
        CaseReviewFollower.user_id == ctx.user_id))).scalar_one_or_none()
    if existing is None:
        ctx.db.add(CaseReviewFollower(review_id=r.id, user_id=ctx.user_id,
                                      project_id=r.project_id,
                                      created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.ReviewFollowOut(
        following=True, follower_count=await _follower_count(ctx.db, r.id))


@service(
    perm="review:review:update", effect="write", name="review_unfollow",
    description="取消关注评审（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/unfollow", "tags": ["review"]},
    tool=False,
)
async def review_unfollow(payload: schemas.ReviewFollowIn,
                          ctx) -> schemas.ReviewFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    await ctx.db.execute(sa_delete(CaseReviewFollower).where(
        CaseReviewFollower.review_id == r.id,
        CaseReviewFollower.user_id == ctx.user_id))
    await ctx.db.commit()
    return schemas.ReviewFollowOut(
        following=False, follower_count=await _follower_count(ctx.db, r.id))


@service(
    perm="review:review:update", effect="write", name="review_batch_move",
    description="批量把评审移动到模块（module_id=null = 移到未分类；全有或全无："
                "任一不存在 → 404 整批不动）",
    http={"method": "POST", "path": "/case-reviews/batch-move", "tags": ["review"]},
    tool=False,
)
async def review_batch_move(payload: schemas.ReviewBatchMoveIn,
                           ctx) -> schemas.ReviewBatchMoveOut:
    """D334：MS `TestCaseReviewController.java:170 /batch/move` 的等价面。

    动的是**评审本体挂在哪个模块节点**（MS 那句 SQL 是
    `update test_case_review set node_id=?, node_path=?`，见
    `ExtTestCaseReviewMapper.xml:225`），不是「评审里的用例换评审」——后者本仓已有
    `review_case_batch_disassociate` + `review_case_associate` 两条腿，不是缺的东西。

    目标模块用 `_module` 验（存在 + 项目归属），**不给回收模块**：单条 `review_update`
    也是这个口径（`module_set` 那一段），两处不许分叉。跨项目的模块 id 在这里必须 404，
    否则「批量移动」成了往别人项目塞评审的后门。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.review_ids))
    if len(uniq) != len(payload.review_ids):
        raise ApiError("validation_failed", "review_ids 不能重复", 422,
                       {"review_ids": payload.review_ids})
    if payload.module_id:
        await _module(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(CaseReview).where(
        CaseReview.project_id == payload.project_id,
        CaseReview.id.in_(uniq)).order_by(CaseReview.id))).scalars().all()
    found = {r.id for r in rows}
    missing = [i for i in uniq if i not in found]
    if missing:
        raise ApiError("not_found", "评审不存在", 404, {"review_ids": missing})
    for r in rows:
        r.module_id = payload.module_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.ReviewBatchMoveOut(moved=len(rows))


# ══════════ 评审内的用例 ══════════
async def _case_out(db, link: CaseReviewCase, names: dict[str, str],
                    reviewers: list[schemas.ReviewerOut],
                    extras: dict[str, dict] | None = None) -> schemas.ReviewCaseOut:
    # D880：extras 由 _case_extras 批量取好传入（list 一次取整页；submit/re-review 单条取）。
    # 不传时退回缺省 None——老调用方 / 旧测试不因此 500。
    ex = (extras or {}).get(link.case_id) or {}
    return schemas.ReviewCaseOut(
        id=link.id, review_id=link.review_id, case_id=link.case_id,
        case_name=names.get(link.case_id), case_exists=link.case_id in names,
        result=link.result, re_review=link.re_review, reviewers=reviewers,
        updated_at=schemas.iso(link.updated_at),
        num=ex.get("num"), priority=ex.get("priority"),
        tags=ex.get("tags", []), owner_id=ex.get("owner_id"),
        owner_name=ex.get("owner_name"), module_id=ex.get("module_id"),
        module_path=ex.get("module_path"), project_name=ex.get("project_name"),
        created_at=ex.get("created_at"),
    )


@service(
    perm="review:review:read", effect="read", name="review_case_list",
    description="评审内用例列表（结论/我待办/关键词筛选；页码分页）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/cases", "tags": ["review"]},
)
async def review_case_list(payload: schemas.ReviewCaseListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    await _review(ctx.db, payload.project_id, payload.review_id)
    stmt = select(CaseReviewCase).where(
        CaseReviewCase.project_id == payload.project_id,
        CaseReviewCase.review_id == payload.review_id)
    if payload.result:
        stmt = stmt.where(CaseReviewCase.result == payload.result)
    if payload.reviewer_id:
        sub = select(CaseReviewReviewer.case_id).where(
            CaseReviewReviewer.review_id == payload.review_id,
            CaseReviewReviewer.user_id == payload.reviewer_id)
        stmt = stmt.where(CaseReviewCase.case_id.in_(sub))
    if payload.todo_only:
        sub = select(CaseReviewReviewer.case_id).where(
            CaseReviewReviewer.review_id == payload.review_id,
            CaseReviewReviewer.user_id == ctx.user_id)
        stmt = stmt.where(CaseReviewCase.result == "pending", CaseReviewCase.case_id.in_(sub))
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        sub = select(FUNCTIONAL_CASE.c.id).where(
            FUNCTIONAL_CASE.c.project_id == payload.project_id,
            FUNCTIONAL_CASE.c.name.like(kw))
        stmt = stmt.where(CaseReviewCase.case_id.in_(sub))
    # 0125：模块树筛选（含子树；未分类 = module_id 为空）；与 MS TestReviewFunction 左树对齐。
    if payload.unfiled_only:
        stmt = stmt.where(CaseReviewCase.case_id.in_(select(FUNCTIONAL_CASE.c.id).where(
            FUNCTIONAL_CASE.c.project_id == payload.project_id,
            FUNCTIONAL_CASE.c.module_id.is_(None))))
    elif payload.module_id:
        mods = (await ctx.db.execute(select(FUNCTIONAL_MODULE).where(
            FUNCTIONAL_MODULE.c.project_id == payload.project_id,
            FUNCTIONAL_MODULE.c.status == "normal"))).all()
        children: dict[str, list[str]] = {}
        for m in mods:
            if m[2]:
                children.setdefault(str(m[2]), []).append(str(m[0]))
        subtree: set[str] = set()
        stack = [payload.module_id]
        while stack:
            cur = stack.pop()
            if cur in subtree:
                continue
            subtree.add(cur)
            stack.extend(children.get(cur, []))
        stmt = stmt.where(CaseReviewCase.case_id.in_(select(FUNCTIONAL_CASE.c.id).where(
            FUNCTIONAL_CASE.c.project_id == payload.project_id,
            FUNCTIONAL_CASE.c.module_id.in_(subtree))))
    # 0125：排序（默认 sort 列；其余按关联用例列子查询，与 MS 表头排序对齐）。
    dir_fn = (lambda col: col.desc()) if payload.sort_order == "desc" else (lambda col: col.asc())
    if payload.sort_by == "num":
        order_col = select(FUNCTIONAL_CASE.c.num).where(
            FUNCTIONAL_CASE.c.id == CaseReviewCase.case_id).scalar_subquery()
        stmt = stmt.order_by(dir_fn(order_col), CaseReviewCase.id)
    elif payload.sort_by == "name":
        order_col = select(FUNCTIONAL_CASE.c.name).where(
            FUNCTIONAL_CASE.c.id == CaseReviewCase.case_id).scalar_subquery()
        stmt = stmt.order_by(dir_fn(order_col), CaseReviewCase.id)
    elif payload.sort_by == "updated_at":
        stmt = stmt.order_by(dir_fn(CaseReviewCase.updated_at), CaseReviewCase.id)
    elif payload.sort_by == "result":
        stmt = stmt.order_by(dir_fn(CaseReviewCase.result), CaseReviewCase.id)
    else:
        stmt = stmt.order_by(dir_fn(CaseReviewCase.sort), CaseReviewCase.id)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    links = page.items
    names = await _case_names(ctx.db, payload.project_id, {lnk.case_id for lnk in links})
    extras = await _case_extras(ctx.db, payload.project_id, {lnk.case_id for lnk in links})
    rmap = await _reviewers_map(ctx.db, payload.review_id, [lnk.case_id for lnk in links])
    items = [await _case_out(ctx.db, lnk, names, rmap.get(lnk.case_id, []), extras)
             for lnk in links]
    return Page(items=items, next_cursor=None, total=page.total)


async def _minder_case_rows(db, project_id: str, case_ids: set[str]) -> dict[str, tuple]:
    """画脑图要用的用例列（num/name/priority/module_id）；行序 = 表反射声明序。

    用例被物理删的行缺席——返回缺键，调用方落「未分类」并按 num=0/空名兜底（快照语义，
    同功能用例列表 `_functional_out` 对 case_row=None 的处理）。
    """
    if not case_ids:
        return {}
    rows = (await db.execute(
        select(
            FUNCTIONAL_CASE.c.id,
            FUNCTIONAL_CASE.c.num,
            FUNCTIONAL_CASE.c.name,
            FUNCTIONAL_CASE.c.priority,
            FUNCTIONAL_CASE.c.module_id,
        ).where(
            FUNCTIONAL_CASE.c.project_id == project_id,
            FUNCTIONAL_CASE.c.id.in_(case_ids),
        ))).all()
    return {str(r[0]): (r[1], r[2], r[3], r[4]) for r in rows}


@service(
    perm="review:review:read",
    effect="read",
    name="review_minder_tree",
    description="评审脑图：本评审挂进的功能用例 + 用到的模块子树（服务端一次给整棵树，只读投影）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/minder", "tags": ["review"], "status": 200},
)
async def review_minder_tree(payload: schemas.ReviewMinderIn, ctx) -> schemas.ReviewMinderTreeOut:
    """D342（A6）：评审视角的作用域树。

    只读投影，不新开结构写端点：树上能改的只有「这条用例的评审结论 + 意见」，走已有的
    `review_case_submit` / `review_case_re_review`（按 review_id + case_id 定位）；模块与
    用例的结构写一律回功能用例页做（MS 的评审脑图同样 `editTestCaseForMinder` 只批状态
    + 意见，不建不移不删——§134.1 取证）。树比功能脑图「瘦」：只画本评审真正挂进来的
    模块（含祖先链），没挂进来的裁掉；没有便签层。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    await _review(ctx.db, payload.project_id, payload.review_id)
    links = (await ctx.db.execute(
        select(CaseReviewCase).where(
            CaseReviewCase.review_id == payload.review_id,
            CaseReviewCase.project_id == payload.project_id,
        ).order_by(CaseReviewCase.sort, CaseReviewCase.id))).scalars().all()
    case_rows = await _minder_case_rows(ctx.db, payload.project_id, {lnk.case_id for lnk in links})

    def case_dto(lnk: CaseReviewCase) -> schemas.ReviewMinderCaseOut:
        row = case_rows.get(lnk.case_id)
        return schemas.ReviewMinderCaseOut(
            id=lnk.case_id,
            num=int(row[0]) if row is not None else 0,
            name=str(row[1]) if row is not None else "",
            priority=str(row[2]) if row is not None else "P2",
            module_id=(str(row[3]) if row is not None and row[3] is not None else None),
            result=lnk.result,
            re_review=lnk.re_review,
        )

    module_of_link: dict[str, str | None] = {}
    used_modules: set[str] = set()
    for lnk in links:
        row = case_rows.get(lnk.case_id)
        mid = str(row[3]) if row is not None and row[3] is not None else None
        module_of_link[lnk.id] = mid
        if mid:
            used_modules.add(mid)

    all_mods = (await ctx.db.execute(
        select(FUNCTIONAL_MODULE).where(
            FUNCTIONAL_MODULE.c.project_id == payload.project_id,
            FUNCTIONAL_MODULE.c.status == "normal",
        ))).all()
    by_id: dict[str, tuple] = {str(r[0]): r for r in all_mods}
    keep: set[str] = set()
    for mid in used_modules:
        cur: str | None = mid
        while cur in by_id:
            if cur in keep:
                break
            keep.add(cur)
            p = by_id[cur][2]
            cur = str(p) if p is not None else None
    mods = [by_id[m] for m in keep]

    by_module: dict[str, list[CaseReviewCase]] = {}
    unfiled: list[CaseReviewCase] = []
    for lnk in links:
        mid = module_of_link[lnk.id]
        if mid and mid in keep:
            by_module.setdefault(mid, []).append(lnk)
        else:
            unfiled.append(lnk)

    def sort_key(mid: str) -> tuple[int, str, str]:
        r = by_id[mid]
        return (int(r[4]), str(r[3]), mid)

    def make_node(mid: str) -> schemas.ReviewMinderNodeOut:
        r = by_id[mid]
        parent = str(r[2]) if r[2] is not None else None
        kids = sorted(
            (str(m[0]) for m in mods if (str(m[2]) if m[2] is not None else None) == mid),
            key=sort_key,
        )
        cs = [case_dto(lnk) for lnk in by_module.get(mid, [])]
        return schemas.ReviewMinderNodeOut(
            id=mid, name=str(r[3]), parent_id=parent, sort=int(r[4]),
            case_count=len(cs), cases=cs, children=[make_node(k) for k in kids],
        )

    root_ids = sorted(
        (str(m[0]) for m in mods if (str(m[2]) if m[2] is not None else None) not in keep),
        key=sort_key,
    )
    return schemas.ReviewMinderTreeOut(
        project_id=payload.project_id,
        review_id=payload.review_id,
        nodes=[make_node(k) for k in root_ids],
        unfiled_cases=[case_dto(lnk) for lnk in unfiled],
        total_cases=len(links),
    )


@service(
    perm="review:review:update", effect="write", name="review_case_associate",
    description="把用例加入评审（重复跳过；评审人按用例分派，缺省沿用已有评审人）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases", "tags": ["review"]},
)
async def review_case_associate(payload: schemas.ReviewCaseAssociateIn,
                                ctx) -> schemas.ReviewCaseAssociateOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    case_ids = await _validate_cases(ctx.db, payload.project_id, payload.case_ids)
    if payload.reviewer_ids is None:
        existing = (await ctx.db.execute(select(CaseReviewReviewer.user_id).where(
            CaseReviewReviewer.review_id == r.id).distinct())).scalars().all()
        reviewer_ids = list(existing)
    else:
        reviewer_ids = await _validate_users(ctx.db, payload.reviewer_ids)
    existing_links = set((await ctx.db.execute(select(CaseReviewCase.case_id).where(
        CaseReviewCase.review_id == r.id,
        CaseReviewCase.case_id.in_(case_ids)))).scalars().all())
    created = 0
    for i, cid in enumerate(case_ids):
        if cid in existing_links:
            continue
        ctx.db.add(CaseReviewCase(project_id=payload.project_id, review_id=r.id, case_id=cid,
                                  sort=i, result="pending", re_review=False, created_by=ctx.user_id))
        for uid in reviewer_ids:
            ctx.db.add(CaseReviewReviewer(review_id=r.id, case_id=cid, user_id=uid,
                                          project_id=payload.project_id))
        created += 1
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.ReviewCaseAssociateOut(created=created,
                                          skipped=len(payload.case_ids) - created)


@service(
    perm="review:review:update", effect="write", name="review_case_disassociate",
    description="从评审移除一条用例（连同评审人与结论历史硬删）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/{case_id}/delete", "tags": ["review"]},
)
async def review_case_disassociate(payload: schemas.ReviewCaseDisassociateIn,
                                   ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    link = await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    await ctx.db.execute(sa_delete(CaseReviewResult).where(
        CaseReviewResult.review_id == payload.review_id,
        CaseReviewResult.case_id == payload.case_id))
    await ctx.db.execute(sa_delete(CaseReviewReviewer).where(
        CaseReviewReviewer.review_id == payload.review_id,
        CaseReviewReviewer.case_id == payload.case_id))
    # D675：连同这条用例在本评审里的评论一起删（MS 同语义，见 `_purge_comments`）。
    # 只删关联行会留下读不到的评论行，而它们数的还是「这条用例有 3 条评审评论」。
    await _purge_comments(ctx.db, review_id=payload.review_id, case_id=payload.case_id)
    await ctx.db.delete(link)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="review:review:update", effect="write", name="review_case_batch_disassociate",
    description="批量从评审移除用例",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/batch-delete", "tags": ["review"]},
    tool=False,
)
async def review_case_batch_disassociate(payload: schemas.ReviewCaseBatchDisassociateIn,
                                         ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    await _review(ctx.db, payload.project_id, payload.review_id)
    for cid in dict.fromkeys(payload.case_ids):
        await ctx.db.execute(sa_delete(CaseReviewResult).where(
            CaseReviewResult.review_id == payload.review_id,
            CaseReviewResult.case_id == cid))
        await ctx.db.execute(sa_delete(CaseReviewReviewer).where(
            CaseReviewReviewer.review_id == payload.review_id,
            CaseReviewReviewer.case_id == cid))
        await ctx.db.execute(sa_delete(CaseReviewCase).where(
            CaseReviewCase.review_id == payload.review_id,
            CaseReviewCase.case_id == cid))
        # D675：批量腿与单条腿（`review_case_disassociate`）必须同口径删评论，
        # 否则「单条移除清干净、批量移除留一堆读不到的行」。
        await _purge_comments(ctx.db, review_id=payload.review_id, case_id=cid)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="review:review:update", effect="write", name="review_case_reviewers",
    description="批量改评审人（replace/append），并重算受影响用例的当前结论",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/reviewers", "tags": ["review"]},
)
async def review_case_reviewers(payload: schemas.ReviewCaseReviewersIn,
                                ctx) -> schemas.ReviewCaseReviewersOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    case_ids = await _validate_cases(ctx.db, payload.project_id, payload.case_ids)
    reviewer_ids = await _validate_users(ctx.db, payload.reviewer_ids)
    links = {lnk.case_id: lnk for lnk in (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id == r.id,
        CaseReviewCase.case_id.in_(case_ids)))).scalars().all()}
    missing = [c for c in case_ids if c not in links]
    if missing:
        raise ApiError("not_found", "有用例不在该评审里", 404, {"missing": missing})
    for cid in case_ids:
        if payload.mode == "replace":
            await ctx.db.execute(sa_delete(CaseReviewReviewer).where(
                CaseReviewReviewer.review_id == r.id,
                CaseReviewReviewer.case_id == cid))
        existing = set((await ctx.db.execute(select(CaseReviewReviewer.user_id).where(
            CaseReviewReviewer.review_id == r.id,
            CaseReviewReviewer.case_id == cid))).scalars().all())
        for uid in reviewer_ids:
            if uid not in existing:
                ctx.db.add(CaseReviewReviewer(review_id=r.id, case_id=cid, user_id=uid,
                                              project_id=payload.project_id))
        await ctx.db.flush()
        await _recompute_case(ctx.db, links[cid], r.pass_rule)
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.ReviewCaseReviewersOut(affected=len(case_ids))


@service(
    perm="review:result:create", effect="write", name="review_case_submit",
    description="提交评审结论（suggestion/pass/fail；fail 必须带意见；仅分派评审人或系统管理员）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/{case_id}/results", "tags": ["review"], "status": 201},
)
async def review_case_submit(payload: schemas.ReviewSubmitIn, ctx) -> schemas.ReviewCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:result:create")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    link = await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    if payload.action == "fail" and not (payload.comment or "").strip():
        raise ApiError("comment_required", "不通过必须填写评审意见", 422, {"case_id": payload.case_id})
    reviewers = await _reviewer_ids(ctx.db, r.id, payload.case_id)
    if reviewers and ctx.user_id not in reviewers and not ctx.is_system_admin:
        raise ApiError("forbidden", "只有分派评审人或系统管理员可以提交结论", 403,
                       {"case_id": payload.case_id})
    await _submit_one(ctx.db, r, link, ctx.user_id, payload.action, payload.comment)
    await ctx.db.commit()
    names = await _case_names(ctx.db, payload.project_id, {link.case_id})
    extras = await _case_extras(ctx.db, payload.project_id, {link.case_id})
    rmap = await _reviewers_map(ctx.db, r.id, [link.case_id])
    return await _case_out(ctx.db, link, names, rmap.get(link.case_id, []), extras)


async def _submit_one(db, review: CaseReview, link: CaseReviewCase, user_id: str,
                      action: str, comment: str | None) -> None:
    await db.execute(sa_update(CaseReviewResult).where(
        CaseReviewResult.review_id == review.id,
        CaseReviewResult.case_id == link.case_id,
        CaseReviewResult.user_id == user_id,
        CaseReviewResult.active.is_(True),
    ).values(active=False))
    db.add(CaseReviewResult(project_id=review.project_id, review_id=review.id,
                            case_id=link.case_id, user_id=user_id, action=action,
                            comment=comment, active=True, created_at=datetime.now(UTC)))
    review.started = True
    await db.flush()
    await _recompute_case(db, link, review.pass_rule)


@service(
    perm="review:result:create", effect="write", name="review_case_batch_submit",
    description="批量提交评审结论（未分派给当前用户的用例跳过并回报）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/batch-review", "tags": ["review"]},
    tool=False,
)
async def review_case_batch_submit(payload: schemas.ReviewBatchSubmitIn,
                                   ctx) -> schemas.ReviewBatchSubmitOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:result:create")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    if payload.action == "fail" and not (payload.comment or "").strip():
        raise ApiError("comment_required", "不通过必须填写评审意见", 422, {})
    links = {lnk.case_id: lnk for lnk in (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id == r.id,
        CaseReviewCase.case_id.in_(payload.case_ids)))).scalars().all()}
    affected, skipped = 0, []
    for cid in dict.fromkeys(payload.case_ids):
        link = links.get(cid)
        if link is None:
            skipped.append(cid)
            continue
        reviewers = await _reviewer_ids(ctx.db, r.id, cid)
        if reviewers and ctx.user_id not in reviewers and not ctx.is_system_admin:
            skipped.append(cid)
            continue
        await _submit_one(ctx.db, r, link, ctx.user_id, payload.action, payload.comment)
        affected += 1
    await ctx.db.commit()
    return schemas.ReviewBatchSubmitOut(affected=affected, skipped=skipped)


@service(
    perm="review:review:update", effect="write", name="review_case_re_review",
    description="重新提审：作废该用例全部有效结论，关联行回到 pending + re_review",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/{case_id}/re-review", "tags": ["review"]},
)
async def review_case_re_review(payload: schemas.ReviewCaseReReviewIn,
                                ctx) -> schemas.ReviewCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    link = await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    await _re_review_one(ctx.db, r, link)
    await ctx.db.commit()
    names = await _case_names(ctx.db, payload.project_id, {link.case_id})
    extras = await _case_extras(ctx.db, payload.project_id, {link.case_id})
    rmap = await _reviewers_map(ctx.db, r.id, [link.case_id])
    return await _case_out(ctx.db, link, names, rmap.get(link.case_id, []), extras)


async def _re_review_one(db, review: CaseReview, link: CaseReviewCase) -> None:
    await db.execute(sa_update(CaseReviewResult).where(
        CaseReviewResult.review_id == review.id,
        CaseReviewResult.case_id == link.case_id,
        CaseReviewResult.active.is_(True),
    ).values(active=False))
    link.result = "pending"
    link.re_review = True
    review.started = True
    await db.flush()


@service(
    perm="review:review:update", effect="write", name="review_case_batch_re_review",
    description="批量重新提审",
    http={"method": "POST", "path": "/case-reviews/{review_id}/batch-re-review", "tags": ["review"]},
    tool=False,
)
async def review_case_batch_re_review(payload: schemas.ReviewCaseBatchReReviewIn,
                                      ctx) -> schemas.ReviewBatchSubmitOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    links = {lnk.case_id: lnk for lnk in (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id == r.id,
        CaseReviewCase.case_id.in_(payload.case_ids)))).scalars().all()}
    affected, skipped = 0, []
    for cid in dict.fromkeys(payload.case_ids):
        link = links.get(cid)
        if link is None:
            skipped.append(cid)
            continue
        await _re_review_one(ctx.db, r, link)
        affected += 1
    await ctx.db.commit()
    return schemas.ReviewBatchSubmitOut(affected=affected, skipped=skipped)


@service(
    perm="review:review:read", effect="read", name="review_case_history",
    description="某条用例在该评审里的结论历史（含已作废的旧结论）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/cases/{case_id}/results", "tags": ["review"]},
)
async def review_case_history(payload: schemas.ReviewCaseDisassociateIn,
                              ctx) -> schemas.ReviewResultHistoryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    rows = (await ctx.db.execute(select(CaseReviewResult).where(
        CaseReviewResult.review_id == payload.review_id,
        CaseReviewResult.case_id == payload.case_id).order_by(
        CaseReviewResult.created_at.desc(), CaseReviewResult.id.desc()))).scalars().all()
    names = await _user_names(ctx.db, {r.user_id for r in rows})
    return schemas.ReviewResultHistoryOut(items=[schemas.ReviewResultOut(
        id=r.id, user_id=r.user_id, user_name=names.get(r.user_id), action=r.action,
        comment=r.comment, active=r.active, created_at=schemas.iso(r.created_at)) for r in rows])


@service(
    perm="review:review:read", effect="read", name="review_case_reviews",
    description="用例视角反查它所在的评审（含各自当前结论）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/reviews", "tags": ["review"]},
)
async def review_case_reviews(payload: schemas.ReviewCaseReviewsIn,
                              ctx) -> schemas.ReviewCaseReviewsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    links = (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.project_id == payload.project_id,
        CaseReviewCase.case_id == payload.case_id))).scalars().all()
    if not links:
        return schemas.ReviewCaseReviewsOut(items=[])
    review_ids = [lnk.review_id for lnk in links]
    reviews = {r.id: r for r in (await ctx.db.execute(select(CaseReview).where(
        CaseReview.id.in_(review_ids)))).scalars().all()}
    all_links = (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id.in_(review_ids)))).scalars().all()
    by_review: dict[str, list[CaseReviewCase]] = {i: [] for i in review_ids}
    for lnk in all_links:
        by_review.setdefault(lnk.review_id, []).append(lnk)
    items = []
    for lnk in links:
        r = reviews.get(lnk.review_id)
        if r is None:
            continue
        s = _summary(r.started, by_review.get(r.id, []))
        items.append(schemas.CaseReviewLinkOut(
            review_id=r.id, review_num=r.num, review_name=r.name, status=s["status"],
            result=lnk.result, re_review=lnk.re_review, case_count=s["case_count"],
            pass_rate=s["pass_rate"],
        ))
    return schemas.ReviewCaseReviewsOut(items=items)


@service(
    perm="review:review:update", effect="write", name="review_case_auto_re_review",
    description="内部服务：用例内容变化触发全部相关评审重新提审（项目开关 CASE_RE_REVIEW 打开时由用例域调用）",
    http=None, tool=False, dynamic_perm=True,
)
async def review_case_auto_re_review(payload: schemas.AutoReReviewIn,
                                     ctx) -> schemas.AutoReReviewOut:
    assert ctx.db is not None
    links = (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.project_id == payload.project_id,
        CaseReviewCase.case_id == payload.case_id))).scalars().all()
    review_ids = {lnk.review_id for lnk in links}
    for lnk in links:
        await _re_review_one(ctx.db, await _review(ctx.db, payload.project_id, lnk.review_id), lnk)
    _ = review_ids
    return schemas.AutoReReviewOut(affected=len(links))


# ══════════════════ 1.6 评审流程化（2026-12-08 对齐波 B1） ══════════════════


@service(
    perm="review:review:update", effect="write", name="review_start",
    description="开始评审（幂等；把评审从「存在」变成「在跑」）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/start", "tags": ["review"]},
    tool=False,
)
async def review_start(payload: schemas.ReviewStartIn, ctx) -> schemas.ReviewDetailOut:
    """MS 详情页「开始评审」的等价面：显式把 started 翻成 True。

    此前 `started` 只有第一条结论提交时才顺带翻真（_submit_one），评审从头到尾没有
    一个「让评审跑起来」的动作。这个入口是幂等的：已开始的再点是 no-op，回执照常是
    详情（前端据此刷新状态徽章，不本地乐观翻转——与关注回执同一口径，服务端现查）。

    刻意**没有**「结束评审」：库里没有可写的完成位（status 是读时聚合，库里只有
    started 一个布尔；resolved==total 才叫 completed，见 _summary），硬造一个「结束」
    要么加列（本轮禁迁移）要么造第二份真相（对齐计划 D 系列明令禁止）。完成态的出口
    就是把最后一条用例出完结论，已登记给 leader 的设计异议见交付报告。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:update")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    if not r.started:
        r.started = True
        r.updated_by = ctx.user_id
        await ctx.db.commit()
    return await _review_detail_out(ctx.db, r, ctx.user_id)


@service(
    perm="review:review:read", effect="read", name="review_distribution",
    description="评审详情 + 评审人结果分布（用例级合计与列表同源，前端不做二次聚合）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/distribution", "tags": ["review"]},
)
async def review_distribution(payload: schemas.ReviewGetIn,
                              ctx) -> schemas.ReviewDistributionOut:
    """详情页一枪取回「合计 + 每人分布 + 关注态」。

    同源保证写死在代码形状里：合计字段来自 `_review_detail_out` → `_review_fields` →
    `_summary` ——与列表页每一行是同一个函数；人员分布的 pass/fail 读的是每位评审人
    最新 active 结论（`_latest_active`），与 `_case_result` 判定用例结论用的是同一批
    行。前端只渲染，不再扫列表自己加总。

    每人口径：assigned = 分派行（CaseReviewReviewer）里还在评审里的用例数；
    pass/fail = 该评审人 active 结论的 action 计数；pending = assigned − pass − fail。
    已出结论但从未分派（或已被摘掉评审人）的结论不进任何人的行——归属看分派行，
    与「谁能提交」的判定（_submit_one 的 reviewers 门槛）同一事实来源。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    detail = await _review_detail_out(ctx.db, r, ctx.user_id)
    live_case_ids = {lnk.case_id for lnk in (await ctx.db.execute(
        select(CaseReviewCase).where(CaseReviewCase.review_id == r.id))).scalars().all()}
    assigned: dict[str, set[str]] = {}
    for row in (await ctx.db.execute(select(CaseReviewReviewer.user_id, CaseReviewReviewer.case_id)
                                     .where(CaseReviewReviewer.review_id == r.id))).all():
        if row.case_id in live_case_ids:
            assigned.setdefault(row.user_id, set()).add(row.case_id)
    # 每个评审人在每条用例上的最新 active 结论：先按 (case, user) 摊开再逐人计数。
    counts: dict[str, dict[str, int]] = {u: {"pass": 0, "fail": 0} for u in assigned}
    for case_id in live_case_ids:
        latest = await _latest_active(ctx.db, r.id, case_id)
        for user_id, res in latest.items():
            bucket = counts.get(user_id)
            if bucket is not None and res.action in ("pass", "fail"):
                bucket[res.action] += 1
    names = await _user_names(ctx.db, set(assigned))
    rows = [schemas.ReviewReviewerResultOut(
        user_id=u, name=names.get(u), assigned=len(cids),
        pass_count=counts[u]["pass"], fail_count=counts[u]["fail"],
        pending_count=len(cids) - counts[u]["pass"] - counts[u]["fail"],
    ) for u, cids in assigned.items()]
    # 承担多的在前，同量按名字排；没分派过的人不出现（分布说的是「谁干了多少」）。
    rows.sort(key=lambda x: (-x.assigned, x.name or x.user_id))
    return schemas.ReviewDistributionOut(reviewer_results=rows, **detail.model_dump())


# ══════════════════ F-10：反查轴「这条用例被哪些评审覆盖」 ══════════════════


@service(
    perm="review:review:read", effect="read", name="review_case_references",
    description="对象反查：这条功能用例被哪些评审覆盖（含各自当前结论；供「查看引用」抽屉与删除确认）。"
                "无 review:review:read 时数量照报、明细隐瞒",
    # dynamic_perm=True：静态 perm 只作 OpenAPI 投影占位，路由层不再 ctx.require。契约是
    # 「任何项目成员 count 照报、只有评审读位看得到明细」，静态门会把没有读位的成员整请求
    # 403 掉，连「有 2 个评审覆盖它」都报不出来，删除保护从「有引用但说不出」变形为
    # 「查询被拒」。鉴权唯一体内：ensure_project_access（成员位）+ match_perm（明细位）。
    # 与计划轴 plan_case_refs 同一判断（`testplan/services.py` 的 plan_case_refs 装饰器旁
    # 有同一段理由）；GET 分支过去漏了这一豁免，由本批的 core/service.py 改动补齐。
    # tool/resident 保持 False：这条面只管删除保护与抽屉，不进常驻 agent 工具箱
    # （plan_case_refs 同口径 —— 它答的是「删它会不会牵连」，不是「帮我找个评审」）。
    http={"method": "GET", "path": "/review-case-references", "tags": ["review"], "status": 200},
    tool=False, resident=False, dynamic_perm=True,
)
async def review_case_references(payload: schemas.ReviewCaseReferencesIn,
                                 ctx) -> schemas.ReviewCaseReferencesOut:
    """F-10 评审轴反查：单条功能用例 → 覆盖它的评审（`num` 升序 + `review_id` 次键）。

    口径逐字照抄计划轴 `plan_case_refs`：count 永远照报、明细按读位给不给、有引用但看不见
    名字时 `details_hidden=True`，三态互不相同（见下）。不新发明。

    1. **明细位取 `review:review:read`，不是 `review:module:read`**。派发简报第 2 发按
       `review/services.py:296` 提名了后者，但那一行是 `review_module_tree`，它守的是
       **评审模块树**（`CaseReviewModule`，另一张表、另一种对象）。本面明细行是评审头
       （num/name），仓内「说出一个评审的名字」的门是 `review:review:read` ——
       `review_list` / `review_get` / `review_case_list` / `review_case_history` 四条读面
       逐字都用它（本文件内 grep 可查），`review:module:read` 全仓只出现在模块树那一族。
       内置四枚角色下两者对任何用户同真同假（READONLY 的 `*:read` 都命中），差别只在自定义
       角色：按被否掉的那个写，会把「列表页看不到的评审名」从这条反查面漏出去 ——
       那是拿一条更窄的门去放行一份更宽的数据。静态 perm 也必须是同一个位：
       计划轴的静态位 == 明细位，这条口径不在这里破例。
    2. **这里没有「排除回收站」那一步 —— 不是漏了**。评审没有回收站：`review_delete` 是硬删，
       且同事务显式删净 `CaseReviewResult` / `CaseReviewReviewer` / `CaseReviewCase` /
       `CaseReviewFollower`（本文件内可查，全仓无外键，级联全靠写出来）。于是 join 出来的
       评审行**必然是活的**，写一个 `recycled` 谓词只能是对不存在的列写 SQL。
       `CaseReview.status` 那种「未开始/评审中/已完成」也不在这行上 —— 它是读时聚合、
       库里没有这一列（`review/models.py` 表头），而且「已完成的评审」不是终态到可以忽略：
       它照样挂着这条用例，删了用例，历史评审里的结论行就指向空（与计划轴的「归档不执行所以
       不拦」判据不同，那条判据的依据是**不再执行**，评审没有这个性质）。
    3. 与 `review_case_reviews`（`GET /functional-cases/{case_id}/reviews`，本文件内早于本刀
       存在的同轴反查面）的分工：那条回的是详情卡形状（聚合 status / case_count / pass_rate，
       无 total、无 details_hidden），位是 `ctx.require` —— 缺位整请求 403，所以它当不了删除
       保护与「查看引用」抽屉的腿（那里要的正是「数得清但说不出」）。本面只回引用行 +
       三态，不算聚合。**两条并存是有意的**，别把前者当重复实现「收敛」掉：它多出的
       pass_rate 是详情页要的，本面缺 total 会谎报「没评审覆盖」。
    4. 排序 `num` 升序 + `review_id` 次键：人读编号即「越早开的评审越靠前」，与评审列表默认
       序同向；次键让同 num（uq_case_review_project_num 让这不可能）也保持序确定。

    三态互不相同是本刀的立身之本：查过且为零 = `items=[]`/`total=0`/`details_hidden=false`；
    有引用但看不见名字 = `items=[]`/`total=真数`/`details_hidden=true`；
    非项目成员 = 403「无此项目权限」，连 count 都没有。

    那条 403 在**本路由上由 `build_ctx` 出**（`core/service.py:346-348`，进 handler 之前），
    本函数第一行那次归属检查对这个调用方走不到：它是**不经 `build_ctx` 的入口**的第二道防线
    （agent 面的 `get_agent_ctx` 直接构造 ctx、`ToolDispatcher.call` 直调 handler，那条腿只有
    这一道门）。两处抛的是同一个 code 与同一句话，从响应上永远分不出「这一格是谁拦的」，
    所以不要在 HTTP 响应上加「一定是体内拦的」那种断言（要钉得走 ToolDispatcher 直调腿，
    仓内先例 `test_d164_run_cancel_domain_perm.py`）；本刀只靠 R157 的源码扫描钉它的**存在性**。
    **这段说明里刻意不写「函数名 + 左括号」的调用形状**：R157 扫的是整个函数源码（含 docstring），
    这里写出括号会让「docstring 提一嘴」被当成「带了门」——正是它自己要防的那种假绿。
    """
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require 明细权限
    assert ctx.db is not None
    # 一趟查完覆盖这条用例的关联行 + 评审头。project_id 谓词两侧都要有：关联行与评审头各自
    # 都带 project_id，只筛一边时「A 项目的关联行 + B 项目的评审」这种跨项目脏行会进桶
    # （库里没外键拦不住，见 review/models.py 表头）。
    links = (await ctx.db.execute(
        select(CaseReviewCase).where(
            CaseReviewCase.project_id == payload.project_id,
            CaseReviewCase.case_id == payload.case_id,
        )
    )).scalars().all()
    if not links:
        return schemas.ReviewCaseReferencesOut(items=[], total=0, details_hidden=False)
    reviews = {r.id: r for r in (await ctx.db.execute(
        select(CaseReview).where(
            CaseReview.id.in_([lnk.review_id for lnk in links]),
            CaseReview.project_id == payload.project_id,
        )
    )).scalars().all()}
    # join 不到的评审 = 已被硬删而关联行没跟干净（`review_delete` 之外还有别的删除入口时
    # 就会留下这种行）。它不构成「删这条用例会牵连到谁」：点开就 404 的评审不是牵连，
    # 列出来才是噪音。与缺陷轴 `defect_case_references` 的第 2 条口径同一判断。
    found: list[tuple[int, str, str, str]] = []
    for lnk in links:
        r = reviews.get(lnk.review_id)
        if r is not None:
            found.append((r.num, r.id, r.name, lnk.result))
    rows = sorted(found)
    total = len(rows)
    may_see = match_perm(ctx.perms, "review:review:read")
    # 隐瞒时 items 必须是空列表而不是 None：调用方按「有行就画表」渲染，None 与 [] 在
    # JSON 里是两种形状，前端会把它读成「请求坏了」。
    items = ([schemas.ReviewCaseRefItem(review_id=rid, num=num, name=name, result=result)
              for num, rid, name, result in rows] if may_see else [])
    return schemas.ReviewCaseReferencesOut(
        items=items, total=total,
        details_hidden=not may_see and total > 0,
    )


# ══════════ 评论（D675）══════════
# 形状金线：`defect/services.py:1014-1151` 与 `functional/services.py:1201-1319`。
# 两处刻意不同的地方只有「被评论对象怎么定位」（这里要 review_id + case_id 两根）与
# 级联入口（评审没有回收站，见 `_purge_comments`）。其余口径逐字同源，别再分叉。
async def _comment_row(db, project_id: str, comment_id: str) -> CaseReviewComment:
    """按 id 取评论。**按 project_id 收，不按 review_id**——与 defect/functional 同口径：
    改/删那条面的入参只有 comment_id（REST 上评论自成资源），项目域是它唯一的租户边界；
    跨项目拿别人的 comment_id 在这里就是 404，不是「找到了但不给你」。"""
    row = (await db.execute(select(CaseReviewComment).where(
        CaseReviewComment.id == comment_id,
        CaseReviewComment.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评论不存在", 404, {"comment_id": comment_id})
    return row


def _comment_out(row: CaseReviewComment, names: dict[str, str]) -> schemas.ReviewCaseCommentOut:
    return schemas.ReviewCaseCommentOut(
        id=row.id, review_id=row.review_id, case_id=row.case_id, parent_id=row.parent_id,
        content=row.content, reply_user_id=row.reply_user_id,
        reply_user_name=names.get(row.reply_user_id or ""),
        created_by=row.created_by, created_by_name=names.get(row.created_by),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


def _comment_tree(rows: list[CaseReviewComment],
                  names: dict[str, str]) -> schemas.ReviewCaseCommentListOut:
    """两层嵌套（父不在本次结果里就升为顶层）——两份金线的这段完全相同，此处不另起口径。"""
    nodes = {r.id: _comment_out(r, names) for r in rows}
    roots: list[schemas.ReviewCaseCommentOut] = []
    for r in rows:
        node = nodes[r.id]
        if r.parent_id and r.parent_id in nodes:
            nodes[r.parent_id].children.append(node)
        else:
            roots.append(node)
    return schemas.ReviewCaseCommentListOut(items=roots, total=len(rows))


async def _purge_comments(db, *, review_id: str, case_id: str | None = None) -> None:
    """评论随被评论对象走。**全库无外键**，所以这三条级联必须写出来（`review_delete` /
    `review_case_disassociate` / `review_case_batch_disassociate` 各调一次）。

    MS 同语义：移除用例时 `deleteByBelongIdAndCaseId(caseId, reviewId)`
    （`TestReviewTestCaseService.java:156`），删评审时随评审的关联行一起清。留下的行没有
    任何入口读得到（列表按 review_id + case_id 取，两个父都在才读得出），只能占库，
    而且会让「这条用例还剩几条评论」这类计数永远偏大。
    """
    cond = [CaseReviewComment.review_id == review_id]
    if case_id is not None:
        cond.append(CaseReviewComment.case_id == case_id)
    await db.execute(sa_delete(CaseReviewComment).where(*cond))


@service(
    perm="review:review:read", effect="read", name="review_case_comment_list",
    description="评审内某条用例的评论（两层嵌套：顶层带 children）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/cases/{case_id}/comments",
          "tags": ["review"]},
)
async def review_case_comment_list(payload: schemas.ReviewCaseCommentListIn,
                                   ctx) -> schemas.ReviewCaseCommentListOut:
    """权限取**读位** `review:review:read`：与缺陷/功能用例的评论列表同尺（那边是各自的
    `*:read`），也与本域既有的同类只读面 `review_case_history`（结论历史）逐字同位——
    「看得到这条用例在评审里、看得到它的结论历史」的人必然也该看得到评论，
    给同一个读位另开一把钥匙只会让只读角色在自己的页面上少一个页签。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    # 两道门都要走：`_review` 判评审在本项目存在（跨项目/已删 → 404，不许在死对象上留言），
    # `_link` 判这条用例确实在该评审里（否则 comment_id 随便配一个 review_id 就能读别人
    # 评审里的评论流）。两份金线各有一根这样的父对象门，这里是两根。
    await _review(ctx.db, payload.project_id, payload.review_id)
    await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    rows = (await ctx.db.execute(select(CaseReviewComment).where(
        CaseReviewComment.project_id == payload.project_id,
        CaseReviewComment.review_id == payload.review_id,
        CaseReviewComment.case_id == payload.case_id)
        .order_by(CaseReviewComment.created_at, CaseReviewComment.id))).scalars().all()
    names = await _user_names(ctx.db, {r.created_by for r in rows} | {r.reply_user_id for r in rows})
    return _comment_tree(rows, names)


@service(
    perm="review:review:comment", effect="write", name="review_case_comment_add",
    description="新增评审评论（parent_id 指向顶层评论时成为回复）",
    http={"method": "POST", "path": "/case-reviews/{review_id}/cases/{case_id}/comments",
          "tags": ["review"], "status": 201},
    tool=False,
)
async def review_case_comment_add(payload: schemas.ReviewCaseCommentAddIn,
                                  ctx) -> schemas.ReviewCaseCommentOut:
    """**新开 `review:review:comment` 写位**，不复用 `review:review:update`。三条理由：

    1. 两份金线都用独立的 `:comment` 位（`defect:defect:comment` /
       `functional:case:comment`），三套评论的权限口径不一致就是债。
    2. `review:review:update` 在本域守的是**评审本体**（改名/换模块/换评审人/移除用例/
       重新提审），借给它就等于「能改评审的人自动能在别人评审里的每条用例下发言」，
       而只想放开讨论的项目只能整包开出评审编辑权。
    3. 新开位**不需要迁移**：权限位不是库表列，`REGISTRY.perm_points()` 由装饰器投影
       （`core/registry.py`），角色编辑器的权限树读它（`iam/role_services.role_perm_tree`），
       启动时 `registry_sync` 落 `perm_point` 表（先例见 `test_d102_full_mode_gate::
       test_sync_perm_points_lands_full_bit`）。内置角色靠通配吃到它（MEMBER/PROJECT_ADMIN
       的 `*`），READONLY 的 `*:read` 不吃 ⇒ 只读角色评论 403，正是要的。

    `tool=False`：写操作不进 Pilot 工具箱，与本域 `review_delete` / `review_follow` /
    `review_case_batch_*` 同口径（`functional_case_comment_add` 是例外，不在这里仿）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:comment")
    assert ctx.db is not None
    await _review(ctx.db, payload.project_id, payload.review_id)
    await _link(ctx.db, payload.project_id, payload.review_id, payload.case_id)
    reply_user: str | None = None
    if payload.parent_id:
        parent = await _comment_row(ctx.db, payload.project_id, payload.parent_id)
        # 父评论必须挂在**同一个 (评审, 用例)** 上：只校 review_id 会让 A 用例的评论 id
        # 拼到 B 用例的请求里，落库后两条用例的评论流互相串（读的时候按 case_id 过滤，
        # 于是那条回复在两个页签里都能看见，父子却分家）。
        if parent.review_id != payload.review_id or parent.case_id != payload.case_id:
            raise ApiError("not_found", "父评论不属于该评审的这条用例", 404,
                           {"parent_id": payload.parent_id})
        if parent.parent_id:
            raise ApiError("bad_request", "只支持两级评论：回复不能挂在回复上", 422,
                           {"parent_id": payload.parent_id})
        reply_user = parent.created_by
    row = CaseReviewComment(project_id=payload.project_id, review_id=payload.review_id,
                            case_id=payload.case_id, parent_id=payload.parent_id,
                            content=payload.content, reply_user_id=reply_user,
                            created_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    # 通知**不发**（本刀不发，与两份金线的差距是有意的、不是漏）：object_event 的订阅词表
    # 由 notify/models.SUBSCRIPTION_OBJECT_TYPES 校验，而 §125.4 已裁定 CASE_REVIEW 不进那张
    # 表（`test_d320_subscription_models.py` 逐字钉着）；往评审发 COMMENT 要么改那张词表、
    # 要么让钩子按对象分叉，两者都不属于「加评论区」这一刀。回复走 inbox_event 那条同理：
    # 它的 object_type 也得先在 INBOX_ONLY_EVENTS 里有 CASE_REVIEW。留作后续刀的缺口，
    # 记在这里免得下一轮读成「D675 做完了包含通知」。
    names = await _user_names(ctx.db, {ctx.user_id, reply_user})
    return _comment_out(row, names)


@service(
    perm="review:review:comment", effect="write", name="review_case_comment_update",
    description="编辑评审评论（仅创建人可编辑）",
    http={"method": "PATCH", "path": "/case-review-comments/{comment_id}", "tags": ["review"]},
    tool=False,
)
async def review_case_comment_update(payload: schemas.ReviewCaseCommentUpdateIn,
                                     ctx) -> schemas.ReviewCaseCommentOut:
    """**改别人的评论 = 403 `forbidden`，与 defect/functional 逐字同口径**（两份金线的
    `if row.created_by != ctx.user_id: ApiError("forbidden", …, 403)`）。
    不给管理员开后门、也不让持 `:comment` 位的人互改——`test_d331_reply_inbox.py:128`
    把这条边界写得很白：能不能评论（`:comment` 位）与这条评论是不是我写的（所有权）
    是两道独立的门，混起来会让「有评论权的人」以为自己能收拾别人的话。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:comment")
    assert ctx.db is not None
    row = await _comment_row(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以编辑", 403, {"comment_id": row.id})
    row.content = payload.content
    await ctx.db.commit()
    names = await _user_names(ctx.db, {row.created_by, row.reply_user_id})
    return _comment_out(row, names)


@service(
    perm="review:review:comment", effect="destructive", name="review_case_comment_delete",
    description="删除评审评论（仅创建人；父评论连同子回复一起删）",
    http={"method": "POST", "path": "/case-review-comments/{comment_id}/delete",
          "tags": ["review"]},
    tool=False,
)
async def review_case_comment_delete(payload: schemas.ReviewCaseCommentDeleteIn,
                                     ctx) -> schemas.ReviewCaseCommentBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:comment")
    assert ctx.db is not None
    row = await _comment_row(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以删除", 403, {"comment_id": row.id})
    # 父删连子删（两份金线同语义）：只删父会让子回复变成孤儿，而 `_comment_tree` 的
    # 「父不在结果里就升为顶层」会把它们画成一堆没有上文的顶层评论。
    await ctx.db.execute(sa_delete(CaseReviewComment).where(
        CaseReviewComment.parent_id == row.id))
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.ReviewCaseCommentBatchOut(ok=True, affected=1)


# ══════════ 0125：评审报告（读时聚合，复用 distribution 的同源口径）══════════


@service(
    perm="review:review:read", effect="read", name="review_report",
    description="评审报告（概览 + 评审人分布 + 逐用例结论与最新意见；读时聚合）",
    http={"method": "GET", "path": "/case-reviews/{review_id}/report", "tags": ["review"]},
    tool=False,
)
async def review_report(payload: schemas.ReviewGetIn, ctx) -> schemas.ReviewReportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("review:review:read")
    assert ctx.db is not None
    r = await _review(ctx.db, payload.project_id, payload.review_id)
    dist = await review_distribution(schemas.ReviewGetIn(
        project_id=payload.project_id, review_id=payload.review_id), ctx)
    links = (await ctx.db.execute(select(CaseReviewCase).where(
        CaseReviewCase.review_id == r.id).order_by(CaseReviewCase.sort, CaseReviewCase.id)
    )).scalars().all()
    case_rows = await _minder_case_rows(ctx.db, payload.project_id, {l.case_id for l in links})
    rmap = await _reviewers_map(ctx.db, r.id, [l.case_id for l in links])
    results = (await ctx.db.execute(select(CaseReviewResult).where(
        CaseReviewResult.review_id == r.id,
        CaseReviewResult.active.is_(True)).order_by(CaseReviewResult.created_at.asc())
    )).scalars().all()
    res_names = await _user_names(ctx.db, {x.user_id for x in results})
    by_case: dict[str, list[dict]] = {}
    for x in results:
        by_case.setdefault(x.case_id, []).append({
            "user_id": x.user_id, "user_name": res_names.get(x.user_id),
            "action": x.action, "comment": x.comment,
            "created_at": schemas.iso(x.created_at),
        })
    cases: list[dict] = []
    for lnk in links:
        row = case_rows.get(lnk.case_id)
        cases.append({
            "case_id": lnk.case_id,
            "num": int(row[0]) if row else 0,
            "name": str(row[1]) if row else "",
            "priority": str(row[2]) if row else "P2",
            "result": lnk.result,
            "re_review": lnk.re_review,
            "reviewers": [x.model_dump() for x in rmap.get(lnk.case_id, [])],
            "results": by_case.get(lnk.case_id, []),
        })
    fail_count = sum(1 for l in links if l.result == "fail")
    pending_count = sum(1 for l in links if l.result == "pending")
    return schemas.ReviewReportOut(
        review_id=r.id, review_name=r.name, num=r.num, status=dist.status,
        stage=dist.stage, pass_rule=dist.pass_rule, pass_rate=dist.pass_rate,
        case_count=dist.case_count, pass_count=dist.pass_count,
        fail_count=fail_count, pending_count=pending_count,
        resolved_count=dist.resolved_count,
        start_at=dist.start_at, end_at=dist.end_at,
        created_by_name=dist.created_by_name,
        generated_at=schemas.iso(datetime.now(UTC)) or "",
        reviewer_results=[x.model_dump() for x in dist.reviewer_results],
        cases=cases,
    )
