"""工作台「我的仪表盘 / 我创建」聚合的取数层（0137）。

拆出来的理由与 todo_queries / follow_queries 同一条：`/workbench-stats` 的计数卡与
创建分布、以及 `/workbench-created` 的创建人覆盖说明，必须吃**同一份谓词定义**；
把口径写在两处就会漂。

口径逐条钉死（数字会被当真读）：

- **本周**：展示时区 Asia/Shanghai 的「本周一 00:00（含）」→ 现在。周一为一周之始
  （MS `WorkstationService.getStartDayOfWeek` 用 `WeekFields.of(MONDAY, 1)`），
  起点先在上海本地算好再换回 UTC naive，**不在 UTC 上切周**（同 daywindow 的日界纪律）。
- **我创建的**：只看 `created_by == 当前用户`，不拿 owner_id / 负责人冒充（audit 已点名）。
- **接口定义 / 接口用例 / UI 用例**：表在 0137 迁移里补了可空 `created_by`。这三张表的
  ORM 模型不在本次改动范围内（写入点归各域），所以这里用表名反射读该列：
  - 有值的行按真实 created_by 汇总；
  - NULL 的行单列为 `unrecorded`（当时没记过创建人）——**不算进任何人**，也不冒充成 0。
- **非回收**：七类都排除回收态（与 stats 资产计数同一把尺）。

`created_by` 列的反射只读；SQLAlchemy `table()` 与 panels/model_usage 的表名 join 同款，
不 import 其他领域模块（契约 1）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import DateTime, String, column, func, select, table

from app.modules.defect.models import Defect
from app.modules.functional.models import FunctionalCase
from app.modules.performance.models import PerfCase
from app.modules.scenario.models import Scenario
from app.shared.daywindow import DISPLAY_TZ

# 三张表没有可用的 ORM created_by 属性（模型不在本刀所有权内）：表名反射读迁移 0137 加的列。
API_DEFINITION_RAW = table(
    "api_definition", column("id", String(36)), column("project_id", String(36)),
    column("status", String(16)), column("created_by", String(36)),
    column("created_at", DateTime()),
)
API_CASE_RAW = table(
    "api_case", column("id", String(36)), column("project_id", String(36)),
    column("status", String(16)), column("created_by", String(36)),
    column("created_at", DateTime()),
)
UI_CASE_RAW = table(
    "ui_case", column("id", String(36)), column("project_id", String(36)),
    column("status", String(16)), column("created_by", String(36)),
    column("created_at", DateTime()),
)


class CreatedTypeCount(BaseModel):
    """一类资产的创建覆盖度：各自 count 分开说，不许压成一个「共」。"""

    key: str
    label: str
    total: int = 0          # 项目内该类型非回收总数
    mine: int = 0           # created_by == 我
    mine_week: int = 0      # created_by == 我 且在本周（+created_at >= week_start）
    unrecorded: int = 0     # created_by IS NULL：没记过创建人，不归任何人


def week_start_utc(now_utc: datetime) -> datetime:
    """本周起点：上海日历周一 00:00 → naive UTC。

    与 daywindow.window_start_utc 同一顺序：先换到上海本地、再归零到周一零点、再换回 UTC。
    在 UTC 上切周会把东八区周一 00:00~08:00 创建的资产划进上周。
    """
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    today_local = now_utc.astimezone(DISPLAY_TZ).date()
    monday_local = today_local - timedelta(days=today_local.weekday())
    start_local = datetime.combine(monday_local, datetime.min.time(), tzinfo=DISPLAY_TZ)
    return start_local.astimezone(UTC).replace(tzinfo=None)


def _cols(tbl, model_cls):
    """返回 (project_id, created_by, created_at) 三个列引用（非回收谓词由 _non_recycled 另给）。

    ORM 类与反射 Table 的列访问方式不同（Model.attr vs tbl.c.attr），这里归一一次，
    下面的聚合只写一份算式。
    """
    if model_cls is not None:
        return (model_cls.project_id, getattr(model_cls, "created_by"),
                getattr(model_cls, "created_at"))
    return (tbl.c.project_id, tbl.c.created_by, tbl.c.created_at)


# (key, label, 模型或 None, 反射表或 None, 非回收谓词)
_TYPE_DEFS = (
    ("functional_case", "功能用例", FunctionalCase, None),
    ("defect", "缺陷", Defect, None),
    ("scenario", "场景", Scenario, None),
    ("perf_case", "压测用例", PerfCase, None),
    ("api_definition", "接口定义", None, API_DEFINITION_RAW),
    ("api_case", "接口用例", None, API_CASE_RAW),
    ("ui_case", "UI 用例", None, UI_CASE_RAW),
)


def _non_recycled(model_cls, tbl):
    if model_cls is Defect:
        return Defect.recycled.is_(False)
    if model_cls is not None:
        return model_cls.status != "recycled"
    return tbl.c.status != "recycled"


async def created_type_counts(db, project_id: str, user_id: str, week_start: datetime
                              ) -> list[CreatedTypeCount]:
    """七类资产的 totaled / mine / mine_week / unrecorded 一次汇总。"""
    out: list[CreatedTypeCount] = []
    for key, label, model_cls, tbl in _TYPE_DEFS:
        src = model_cls if model_cls is not None else tbl
        pid_col, by_col, at_col = _cols(tbl, model_cls)
        base = [pid_col == project_id, _non_recycled(model_cls, tbl)]

        async def _count(*extra) -> int:
            stmt = select(func.count()).select_from(src).where(*base, *extra)
            return int((await db.execute(stmt)).scalar_one())

        out.append(CreatedTypeCount(
            key=key, label=label,
            total=await _count(),
            mine=await _count(by_col == user_id),
            mine_week=await _count(by_col == user_id, at_col >= week_start),
            unrecorded=await _count(by_col.is_(None)),
        ))
    return out


async def my_defect_status_counts(db, project_id: str, user_id: str) -> dict[str, int]:
    """我创建的非回收缺陷按 status 分组计数（创建饼图的数据源；词表外的值原样保留）。"""
    rows = (await db.execute(
        select(Defect.status, func.count())
        .where(Defect.project_id == project_id, Defect.recycled.is_(False),
               Defect.created_by == user_id)
        .group_by(Defect.status)
    )).all()
    return {s: int(n) for s, n in rows}


__all__ = [
    "CreatedTypeCount", "week_start_utc", "created_type_counts",
    "my_defect_status_counts",
]
