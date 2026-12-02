"""性能测试用例 / 执行 / 每秒采样三张真表（D293）。

列全部有写入方（新建/编辑弹窗 + 执行服务）与读方（列表/报告），不是死列：
- perf_case：用例定义（请求形态 + 压测参数 + 归档标记）。
- perf_run：一次执行的汇总指标（真发请求后现算，不编造）。
- perf_run_sample：按秒桶的 rps / avg_ms / error_count（报告的每秒表与图的唯一数据源）。

全仓零外键（见 testplan/models.py 的同一纪律），级联在应用层显式编码：
删用例时按 case_id 删净该用例的 run，run 再按 run_id 删净 sample。
"""
from __future__ import annotations

from sqlalchemy import JSON, Boolean, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id


class PerfCase(ProjectScopedMixin, TimestampMixin, Base):
    """性能用例：一个可执行的 HTTP 请求 + 一组负载参数。

    status 只有 normal / recycled 两态（软删可恢复，无硬删出口——与 api_case 同款）。
    created_by_name 是创建时刻的人名快照：列表「创建人」列要画人话，而模块不许 import
    iam（import-linter 契约），快照比跨模块 join 更诚实（改名后旧记录仍记当时执行人）。
    """

    __tablename__ = "perf_case"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    method: Mapped[str] = mapped_column(String(10), nullable=False, default="GET")
    url: Mapped[str] = mapped_column(String(2000), nullable=False)
    headers: Mapped[list | None] = mapped_column(JSON, nullable=True)     # [[k, v], ...]
    body: Mapped[dict | None] = mapped_column(JSON, nullable=True)        # {type, content}
    assertions: Mapped[list | None] = mapped_column(JSON, nullable=True)  # [{type, path, expected}]
    concurrency: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    duration_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    ramp_up_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    think_time_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    timeout_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=10000)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)  # 逗号串，同 defect.tags
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    created_by_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # D295：所属项目版本（可空；新建取项目默认版本，旧数据不回填假版本）
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)


class PerfRun(ProjectScopedMixin, TimestampMixin, Base):
    """一次压测的汇总。所有指标由执行服务在真发请求后现算；status 是结论不是目标。

    status: passed（全部成功）/ failed（有断言失败或请求异常）/ error（一条都没成功）。
    success/failed/error 是互斥的请求计数，三者和 == total_requests。
    错误率 = (failed + error) / total_requests，与 success/total 互补。
    """

    __tablename__ = "perf_run"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_name: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="passed")
    total_requests: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    success: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avg_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    min_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    max_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    p50_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    p90_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    p95_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    p99_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    rps: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    error_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    duration_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    actual_seconds: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    concurrency: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)


class PerfRunSample(ProjectScopedMixin, TimestampMixin, Base):
    """每秒桶。run 的每秒表/图只读这里；桶从 0 开始，含空桶（0 请求也要画在轴上）。"""

    __tablename__ = "perf_run_sample"
    __table_args__ = (UniqueConstraint("run_id", "second", name="uq_perf_sample_run_second"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    second: Mapped[int] = mapped_column(Integer, nullable=False)
    requests: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    success: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rps: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    avg_ms: Mapped[float] = mapped_column(Float, nullable=False, default=0)
