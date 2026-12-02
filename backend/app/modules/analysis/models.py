"""分析域模型（D343 / 审计 A2）：只有 saved-reports 一张表 `analysis_report`。

MS `report-stat` 的「报表存档」对位——存的是**查询配置 + 展示配置**（两份 JSON），
不是数据本身：列表页点开一份存档时按存下的配置**实时重查**（对齐 MS
`ReportStatisticsService` 存配置不存数据的语义）。存档因此**没有结果快照列**——
存一张算出来的数等于造一份会随用例/计划演化的腐数据（§140.3 口径）。

不发邮件（MS 企业版特性，审计 §2 已排除）；企业版报表（ENTERPRISE_REPORT 权限位
0 条）同样不做。
"""
from __future__ import annotations

from sqlalchemy import JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id


class AnalysisReport(ProjectScopedMixin, TimestampMixin, Base):
    """一份「查询+展示」配置存档（D343）。删存档只删配置，不碰它引用的领域数据。"""

    __tablename__ = "analysis_report"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # 存的是「画哪一族图 + 它的关键轴参数」，不是数据。形状是开放 dict（select_option）：
    # {chart: "case-trend"|"case-count"|"plan-trend", days, dim, ...}——前端把当前选择整包存下，
    # 重查时原样发回对应端点。字段本身由前端约定，后端不解析其内层（解析＝重查调用方职责）。
    select_option: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    # 展示配置（图表样式/可见序列），同样存不解析。
    display_option: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
