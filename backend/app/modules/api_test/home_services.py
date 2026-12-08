"""接口测试首页只读聚合 @service（Phase 2.1 / 差距 G14，MS「接口测试→概览」的诚实投影）。

composition 读面（与 track/analysis/workbench 同族）：正向读 api_test 的**模型**（同模块
直接 import）；scenario 与 execution 的 run_record 走**表名反射**——契约 1（import-linter
independence）禁止 api_test import scenario/execution 的模型，反射只借表名与列名，
零横向 import 领域模块、也不碰它们的 @service 函数——复用函数会把
"页脚翻页 / 徽标子树"这类调用方上下文错误地继承进首页（设计异议已写进交付报告）。

**同源红线（本任务最容易被做假的一条）**：首页每格数字的取数谓词，与对应列表页在
「默认无筛选」时的谓词逐字同一把尺，登记在下面 `_COUNT_NOTES`，`tests/test_c1_api_home.py`
用"造隐藏行/回收行后首页数字不动"钉住。注意口径**不是**「调同一个函数」：
api_definition_list 默认视图 = 非回收 + 可见性（`API_FILTER` 缺席时列表 SQL 只有这两路，
api.tsx 首屏不带任何筛选）；api_case_list = status=="normal" + 可见性（**不是** !=recycled，
那是 summary_batch 的尺，比用例列表宽——这里跟列表对齐）；场景数与场景列表
scenario_list 默认行集 = status=="normal" + 可见性 同尺。刻意收紧于 summary_batch 是
选择而不是漏改。

**权限两层**（track.services 同形）：进门位 `api:def:read`（缺位整页 403）；内容位逐段
`match_perm`——缺 scenario:read / api:case:read / api:run:read 时该段
**降级为空 + 点名**（200，state.ok=False），不拖垮整页。

**失败率口径（必须写在页面文案上）**：时间窗（默认 7 天，日历日 UTC 起点，复用
workbench 的一份尺）内、非 debug、subject_type=api_case 的运行记录里
failed+error ÷ passed+failed+error。分母为 0 → 页面画「—」不画 0%（passRate.ts 同族口径）；
fake_error/cancelled/非终态不进分子也不进分母（fake_error 剔法与 scenario `_pass_rates`
同一裁定：误报是「这次不追究」，算进分母就是拿已知故障压低失败率）。debug 腿剔除有实测
依据：api_test/services.py:1359 调试 run 写 trigger="debug"，它是「在试」不是「在跑」。
"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace

from pydantic import BaseModel, Field
from sqlalchemy import column as sa_column
from sqlalchemy import func, select
from sqlalchemy import table as sa_table

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.workbench.services import window_start_utc
from app.shared.visibility import visible_clause as _vis

# 跨模块 run_record：表名反射（api_test services._RUN_RECORD / testplan _link_results 同法，
# 契约 1：mock/scenario/home 都不 import execution 的模型）。
_RUN_RECORD = sa_table("run_record", sa_column("id"), sa_column("project_id"),
                       sa_column("subject_type"), sa_column("subject_id"),
                       sa_column("status"), sa_column("trigger"), sa_column("created_at"))


# 跨模块 scenario 计数：同样走表名反射。契约 1（pyproject import-linter）把 api_test 与
# scenario 一起列进 independence——从 scenario.models import Scenario 会直接把契约跑红，
# 而这里只需要一条 COUNT，反射五列即可。
_SCENARIO = sa_table("scenario", sa_column("id"), sa_column("project_id"),
                     sa_column("status"), sa_column("project_public"), sa_column("owner_id"))


def _scn_vis(ctx):
    """可见性谓词仍然吃 shared/visibility.visible_clause 同一个函数（同源红线的一部分：
    谓词是别人的，不许手抄一份同名表达式）。visible_clause 只摸 model.project_public /
    model.owner_id 两个属性，不依赖 ORM 映射；反射 Table 的属性访问不可用（TableClause
    没有列属性），所以拿 SimpleNamespace 把反射列递进去——函数还是那一个，只是喂法不同。"""
    return _vis(SimpleNamespace(project_public=_SCENARIO.c.project_public,
                                owner_id=_SCENARIO.c.owner_id), ctx)

# 失败率词表：分子/分母各是什么，与页面文案一字对应（词表真源在此一处，前端不重抄）。
_FAIL_STATUSES = ("failed", "error")
_RATE_DENOM_STATUSES = ("passed", "failed", "error")
# 最近更新清单的上限（total 按全量报、items 裁到这条线，track FAILED_ITEM_LIMIT 同纪律）。
_RECENT_LIMIT = 50


def _no_perm(perm: str) -> HomeSectionState:
    return HomeSectionState(ok=False, reason="no_perm", detail="缺 " + perm)


# 每格数字的同源登记（报告 §六 同一段话的代码内副本——改列表谓词的人在这里能被叫醒）。
_COUNT_NOTES = {
    "definitions": "与 GET /api-definitions（api_definition_list）默认视图同源："
                   "project + 非回收(status!=recycled) + 可见性(visible_clause)",
    "cases": "与 GET /api-cases（api_case_list）默认视图同源："
             "project + status==normal + 可见性；刻意严于 api_def_case_summary_batch 的 !=recycled",
    "scenarios": "与 GET /scenarios（scenario_list）默认视图同源："
                 "project + status==normal + 可见性",
}


class HomeSectionState(BaseModel):
    """一段取数状态（track SectionState 形状，本文件自带一份不跨模块 import）：ok=False 画说明条。"""

    ok: bool = True
    reason: str | None = None       # 稳定码：no_perm
    detail: str | None = None       # 人话说明（点名缺哪一位）


class HomeIn(BaseModel):
    project_id: str
    # 失败率时间窗（自然日，UTC 日界）：前端默认传 7；范围与页面档位表一致。
    days: int = Field(default=7, ge=1, le=90)


class HomeRecentItem(BaseModel):
    kind: str                 # "api_definition"（词表 = run_record.subject_type 既有值）
    id: str
    name: str
    method: str
    path: str
    updated_at: str | None = None


class HomeRecentBlock(BaseModel):
    state: HomeSectionState = HomeSectionState()
    items: list[HomeRecentItem] = []
    total: int = 0            # 窗口内（非回收+可见）更新的接口定义数；items 裁到 _RECENT_LIMIT
    days: int = 0


class HomeFailRateBlock(BaseModel):
    state: HomeSectionState = HomeSectionState()
    window_days: int = 0
    # 三格全 None = 「本窗没有可计的运行」——None 不是 0（分母 0 画「—」，不画 0%）。
    failed: int | None = None
    total: int | None = None
    rate: float | None = None
    note: str = ("分母＝窗口内 passed+failed+error（非 debug）；fake_error/cancelled 不计入分子分母")


class ApiHomeOut(BaseModel):
    state: HomeSectionState = HomeSectionState()      # counts 段（api:case:read 缺位时点名）
    definitions: int = 0
    cases: int | None = None
    scenarios: int | None = None
    cases_note: str = _COUNT_NOTES["cases"]
    definitions_note: str = _COUNT_NOTES["definitions"]
    scenarios_note: str = _COUNT_NOTES["scenarios"]
    recent: HomeRecentBlock = HomeRecentBlock()
    fail_rate: HomeFailRateBlock = HomeFailRateBlock()


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


@service(
    perm="api:def:read", effect="read", name="api_home_summary",
    description="接口测试首页只读聚合（G14/2.1）：定义/用例/场景计数 + 最近更新 + 时间窗失败率。"
                "数字与对应列表默认视图同源（口径写在 *_note 出参与本模块 docstring）。"
                "缺 scenario:read / api:case:read / api:run:read 的段降级为空+点名，不 403。",
    http={"method": "GET", "path": "/api-home", "tags": ["api_test"], "status": 200},
)
async def api_home_summary(payload: HomeIn, ctx) -> ApiHomeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")   # 进门位：定义数画不出来的首页没有意义，整页拒
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    out = ApiHomeOut()

    # ── counts：定义数只吃进门位；用例/场景各吃自己的读位（缺位=None + 点名，不是 0）──
    # 每格 where 与对应列表服务的默认谓词逐字同列（同源红线，见文件头 _COUNT_NOTES）。
    # visible_clause 是列表用的同一个函数，不是手抄的同名表达式。
    out.definitions = int((await db.execute(
        select(func.count()).select_from(ApiDefinition).where(
            ApiDefinition.project_id == pid,
            ApiDefinition.status != "recycled",
            _vis(ApiDefinition, ctx),
        )
    )).scalar_one())
    if match_perm(ctx.perms, "api:case:read"):
        out.cases = int((await db.execute(
            select(func.count()).select_from(ApiCase).where(
                ApiCase.project_id == pid, ApiCase.status == "normal",
                _vis(ApiCase, ctx),
            )
        )).scalar_one())
    else:
        out.state = _no_perm("api:case:read")
    if match_perm(ctx.perms, "scenario:read"):
        out.scenarios = int((await db.execute(
            select(func.count()).select_from(_SCENARIO).where(
                _SCENARIO.c.project_id == pid, _SCENARIO.c.status == "normal",
                _scn_vis(ctx),
            )
        )).scalar_one())
    else:
        out.scenarios_note = _no_perm("scenario:read").detail or "缺 scenario:read"

    # ── recent：更新时间↓（更新时间是列表可筛列 API_LIST_FILTER，排序真相是 id——
    #    UUID 无时间序，所以这里用时间降序是「最近更新」这一格的专属尺，注明于此）──
    if not match_perm(ctx.perms, "api:def:read"):   # 理论不可达（进门位已含），防御式保留
        out.recent.state = _no_perm("api:def:read")
    else:
        since = window_start_utc(datetime.now(UTC), days=payload.days)
        rows = (await db.execute(
            select(ApiDefinition)
            .where(ApiDefinition.project_id == pid,
                   ApiDefinition.status != "recycled",
                   _vis(ApiDefinition, ctx),
                   ApiDefinition.updated_at >= since)
            .order_by(ApiDefinition.updated_at.desc(), ApiDefinition.id.desc())
            .limit(_RECENT_LIMIT)
        )).scalars().all()
        out.recent.items = [HomeRecentItem(
            kind="api_definition", id=r.id, name=r.name, method=r.method,
            path=r.path, updated_at=_iso(r.updated_at)) for r in rows]
        out.recent.total = int((await db.execute(
            select(func.count()).select_from(ApiDefinition).where(
                ApiDefinition.project_id == pid,
                ApiDefinition.status != "recycled",
                _vis(ApiDefinition, ctx),
                ApiDefinition.updated_at >= since)
        )).scalar_one())
        out.recent.days = payload.days

    # ── fail rate：时间窗内 api_case 非 debug 运行（口径见文件头，页面文案必须带分母）──
    out.fail_rate.window_days = payload.days
    if not match_perm(ctx.perms, "api:run:read"):
        out.fail_rate.state = _no_perm("api:run:read")
        return out
    since = window_start_utc(datetime.now(UTC), days=payload.days)
    rows = (await db.execute(
        select(_RUN_RECORD.c.status, func.count())
        .where(_RUN_RECORD.c.project_id == pid,
               _RUN_RECORD.c.subject_type == "api_case",
               _RUN_RECORD.c.trigger != "debug",
               _RUN_RECORD.c.created_at >= since,
               _RUN_RECORD.c.status.in_(_RATE_DENOM_STATUSES))
        .group_by(_RUN_RECORD.c.status)
    )).all()
    by = {str(st): int(n) for st, n in rows}   # 谓词已限定三值，键必落在词表内
    denom = sum(by.values())
    if denom == 0:
        return out                              # 三格保持 None：页面画「—」，不画 0%
    out.fail_rate.failed = sum(by.get(s, 0) for s in _FAIL_STATUSES)
    out.fail_rate.total = denom
    out.fail_rate.rate = out.fail_rate.failed / denom
    return out
