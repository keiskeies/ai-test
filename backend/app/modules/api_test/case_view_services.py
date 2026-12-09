"""跨定义平铺 CASE 视图 @service（Phase 2.2 / 差距 G14）。

一条项目级平铺列表：ID / 名称 / 所属接口 / 优先级 / 最近一次运行结果 / 负责人 / 环境。
页码分页（current/size + 真 total）——任务卡要求「总数」，页脚画得出真数才配页码
（paginate_page 的 D47-b 纪律；键集路给不出跳到第 N 页的前提）。

行集口径（与相关面的关系写死在这里）：
- 用例行本身 = project + status=="normal" + visible_clause(ApiCase) —— 与
  api_case_list 默认视图同尺（api_test/home_services 首页用例数同一把尺）；
- 所属接口必须**存活**（status != "recycled"）：case_services.assert_def_alive 定了
  「用例可达性跟着定义走」，回收站定义下的用例任何行操作都 404，平铺列表把它们摆出来
  再逐行点炸是更难的谎。所以这里 INNER JOIN 定义并排除回收——与首页 counts 的差值
  只出现在「正常用例挂在回收接口上」这一角，两格口径都写在各自的 *_note 里。

「最近一次运行结果 / 环境」的取数：run_record 表名反射（契约 1 跨模块纪律，
api_test services._RUN_RECORD 同法）。取该用例**最近一条**运行（created_at↓, id↓，
含 debug 与在途 queued/running——「最近一次」是事实陈述不是统计，与首页失败率那条
统计口径是两个问题，两处都注明）。环境列：用例模型没有 env_id 列
（ApiCaseBatchRunIn docstring 的原话「不存在每条跑自己的环境」），所以环境真相只能
是最近那次运行的 env_name 快照；没跑过 = null，前端画「—」。
"""
from __future__ import annotations

from datetime import UTC
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import column as sa_column
from sqlalchemy import or_, select
from sqlalchemy import table as sa_table

from app.core.errors import ApiError, Page, paginate_page
from app.core.service import ensure_project_access, service
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.api_test.schemas import PRIORITIES
from app.modules.api_test.services import _like, _user_names
from app.shared.visibility import visible_clause

# 跨模块 run_record：表名反射（api_test services._RUN_RECORD 同款；env_name/created_at
# 都在 execution/models.py 的 run_record 上，反射列名跟着真表走）。
_RUN_RECORD = sa_table("run_record", sa_column("id"), sa_column("project_id"),
                       sa_column("subject_type"),
                       sa_column("subject_id"), sa_column("status"),
                       sa_column("env_name"), sa_column("created_at"))

# 与 api_test services 同款分块：一页 ≤200 行，300 的 chunk 实际只走一趟，但上限纪律
# （SQLite 999 参数坑，testplan _link_results 同源）照抄不商量。
_CHUNK = 300


class CaseViewListIn(BaseModel):
    project_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)
    keyword: str | None = None        # 用例名 OR 所属接口名（两列的 OR 包含）
    priority: str | None = None       # P0-P3（词表 = schemas.PRIORITIES）
    definition_id: str | None = None  # 收窄到单个接口（跳去接口页前的就地过滤）


class CaseViewRow(BaseModel):
    id: str
    name: str
    priority: str
    definition_id: str
    definition_name: str
    definition_method: str
    definition_path: str
    owner_id: str | None = None
    owner_name: str | None = None     # 账号已删 → null，前端画「—」，不画空名字
    last_run_status: str | None = None  # run_record.status 原值；null = 从没跑过
    last_run_at: str | None = None
    env_name: str | None = None       # 最近一次运行的环境快照（见文件头，非用例行上的列）
    updated_at: str | None = None


def _iso(dt: Any) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


@service(
    perm="api:case:read", effect="read", name="api_case_view_list",
    description="跨接口平铺的用例列表（G14/2.2）：页码分页 + 真 total，行集 = 用例列表默认"
                "视图（normal+可见性）∩ 所属接口存活；最近结果/环境取最近一条 run_record。"
                "批量执行走既有 POST /api-cases/batch-run，本模块不开执行面。",
    http={"method": "GET", "path": "/api-case-view", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_case_view_list(payload: CaseViewListIn, ctx) -> Page:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:case:read")
    assert ctx.db is not None
    db = ctx.db
    clauses: list[Any] = [
        ApiCase.project_id == payload.project_id,
        visible_clause(ApiCase, ctx),
        ApiCase.status == "normal",
        ApiDefinition.status != "recycled",   # 存活接口过滤，理由见文件头
    ]
    if payload.definition_id:
        clauses.append(ApiCase.definition_id == payload.definition_id)
    if payload.priority:
        if payload.priority not in PRIORITIES:
            raise ApiError("validation_failed", "优先级必须是 P0-P3", 422,
                           {"priority": payload.priority})
        clauses.append(ApiCase.priority == payload.priority)
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()  # 全空白 = 没筛选（api_definition_list 同纪律）
        clauses.append(or_(
            ApiCase.name.like(f"%{_like(kw)}%", escape="\\"),
            ApiDefinition.name.like(f"%{_like(kw)}%", escape="\\"),
        ).self_group())
    stmt = (select(ApiCase, ApiDefinition)
            .join(ApiDefinition, ApiCase.definition_id == ApiDefinition.id)
            .where(*clauses)
            # 平铺视图的 sort 列是「接口内排序」，跨接口没有全局语义；改按更新时间↓
            # （id 做 tiebreaker 保证页与页之间确定序）。
            .order_by(ApiCase.updated_at.desc(), ApiCase.id.desc()))
    page = await paginate_page(db, stmt, current=payload.current, size=payload.size)
    rows = list(page.items)  # [(case, definition)]

    # 最近一条运行：本页一次 IN（分块 ≤300），Python 侧取每用例 created_at↓ 的首行。
    case_ids = [c.id for c, _d in rows]
    latest: dict[str, tuple] = {}
    for i in range(0, len(case_ids), _CHUNK):
        chunk = case_ids[i:i + _CHUNK]
        runs = (await db.execute(
            select(_RUN_RECORD.c.subject_id, _RUN_RECORD.c.status,
                   _RUN_RECORD.c.env_name, _RUN_RECORD.c.created_at)
            .where(_RUN_RECORD.c.project_id == payload.project_id,
                   _RUN_RECORD.c.subject_type == "api_case",
                   _RUN_RECORD.c.subject_id.in_(chunk))
            .order_by(_RUN_RECORD.c.created_at.desc(), _RUN_RECORD.c.subject_id)
        )).all()
        for sid, st, env, at in runs:
            latest.setdefault(str(sid), (str(st), env, at))  # 首见即最新（已按时间倒序）
    names = await _user_names(db, {c.owner_id for c, _d in rows if c.owner_id})
    items = [CaseViewRow(
        id=c.id, name=c.name, priority=c.priority,
        definition_id=d.id, definition_name=d.name,
        definition_method=d.method, definition_path=d.path,
        owner_id=c.owner_id, owner_name=names.get(c.owner_id or ""),
        last_run_status=latest.get(c.id, (None, None, None))[0],
        env_name=latest.get(c.id, (None, None, None))[1],
        last_run_at=_iso(latest.get(c.id, (None, None, None))[2]),
        updated_at=_iso(c.updated_at)) for c, d in rows]
    return Page(items=items, next_cursor=None, total=page.total)
