"""分析域模型（D343 / 审计 A2）：只有 saved-reports 一张表 `analysis_report`。

MS `report-stat` 的「报表存档」对位——存的是**查询配置 + 展示配置**（两份 JSON），
不是数据本身：列表页点开一份存档时按存下的配置**实时重查**（对齐 MS
`ReportStatisticsService` 存配置不存数据的语义）。存档因此**没有结果快照列**——
存一张算出来的数等于造一份会随用例/计划演化的腐数据（§140.3 口径）。

不发邮件（MS 企业版特性，审计 §2 已排除）；企业版报表（ENTERPRISE_REPORT 权限位
0 条）同样不做。
"""
from __future__ import annotations

from sqlalchemy import JSON, Index, String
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


class ReportDefinition(TimestampMixin, Base):
    """报表定义（0096，计划 D6 / 6.5，G09）：报表构建器存下来的一份查询意图。

    与同文件 `AnalysisReport` 的分工（两张表都做「存配置不存数据」，为什么还要分开）：

    - `AnalysisReport`（D343）存的是**固定图种的选项包**——`{chart, days, dim}` 整包存、
      后端不解析内层，图种是代码里那三族。它是「我把这个看板调到这样了，存一下」。
    - `ReportDefinition` 存的是**轴本身**：dataset + dimensions + measures + filters。
      后端必须解析这些字段才能生成 SQL，它们是契约而不是选项包。
    合并的后果：同一个 JSON 列有时是「不透明选项」、有时是「要被解析的查询契约」，
    校验规则只能取两者的并集（等于都不校验）。所以两表并存，各管各的严格度。

    `project_id` 可空 + `scope` 显式化：平台级报表（企业级看板）不属于任何项目，
    project_id = NULL。为什么还要一个 scope 列而不是靠 NULL 判：NULL 是「没归属」，
    scope 是「有意做成企业级」——前者可能是数据缺陷，后者是产品语义；列表按 scope
    分栏、权限按 scope 分档（企业级要 system 权限），都问的是意图而不是缺失。
    服务层把关一致性（scope=project ⇒ project_id 必填）。
    """

    __tablename__ = "report_definition"
    __table_args__ = (Index("ix_report_definition_project_scope", "project_id", "scope"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="project", server_default="project")
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # 数据集 = 从哪一族事实表取数（case/plan/run/defect 词表在 analysis/report_builder.py）。
    # 存字符串而不是枚举外键：以后加一族数据集是加代码，不是改数据。
    dataset: Mapped[str] = mapped_column(String(32), nullable=False)
    # 轴：[{field, label?, granularity?}]。NULL 不允许——空轴=「不按任何东西分组」=标量，
    # 那是合法的图种（一个大数字），所以空数组是真话，NULL 才是缺失。
    dimensions: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    measures: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # 图种默认折线：MS 报表构建器的初始态同款（有时间轴的数据第一眼看趋势）。
    chart_type: Mapped[str] = mapped_column(String(16), nullable=False, default="line", server_default="line")
    filters: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # owner_id = 「谁做的这张报表」，个人视图与默认删除权限判定用它；
    # created_by 是审计（谁插的这行）。两者今天常等值，但「转交所有权」只动 owner。
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ReportSnapshot(TimestampMixin, Base):
    """报表快照（0096，计划 6.5）：某次渲染出图的完整数据定格。

    与 ReportDefinition 的关系是「配置 vs 证据」：定义可以一直改，快照是「某月某日
    那次导出长这样」的凭据。所以 `payload` 存的是**生成时刻的完整渲染数据**
    （坐标轴 + 序列 + 表格行 + 用到的筛选口径），前端拿到它不需要再查库就能重画。
    源数据后来怎么变都不许回写这坨——快照的用处恰恰是「和今天的数不一样也不许改」。

    `definition_id` 可空且不做级联：定义被删了，历史导出仍要能打开（证据链不因删配置而断）。
    NULL 也可能是「导出后从没关联过定义」（一次性导出不存定义），两者在这一格里不区分——
    要区分得加一列「曾经关联过」，那是没人问的问题。
    """

    __tablename__ = "report_snapshot"
    __table_args__ = (
        Index("ix_report_snapshot_project_created", "project_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    definition_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 名字抄自定义（生成时刻的副本）：定义改名不许改历史，删定义后这一格是唯一的标题来源。
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
