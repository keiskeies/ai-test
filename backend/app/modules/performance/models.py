"""性能测试用例 / 执行 / 每秒采样三张真表（D293）。

列全部有写入方（新建/编辑弹窗 + 执行服务）与读方（列表/报告），不是死列：
- perf_case：用例定义（请求形态 + 压测参数 + 归档标记）。
- perf_run：一次执行的汇总指标（真发请求后现算，不编造）。
- perf_run_sample：按秒桶的 rps / avg_ms / error_count（报告的每秒表与图的唯一数据源）。

全仓零外键（见 testplan/models.py 的同一纪律），级联在应用层显式编码：
删用例时按 case_id 删净该用例的 run，run 再按 run_id 删净 sample。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, Float, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id


class PerfCase(ProjectScopedMixin, TimestampMixin, Base):
    """性能用例：一个可执行的 HTTP 请求 + 一组负载参数。

    0095 起 `source` 决定负载形状由谁定义（request 自建 / jmx 导入 / 抄自场景），
    见下面 source 一族列的注释。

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
    # D295：所属项目版本（可空；新建取项目默认版本。存量 NULL 由迁移 0103 回填到本项目
    # 默认版本 —— 0065 那句「旧数据不回填」已被业主 2026-12-13 裁定推翻；这里的 NULL 因此
    # 只剩两种来路：版本管理开关关着时建的，或用户自己解绑的。）
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # ── 0095 场景化增列（计划 D5 / 6.4，G07/G08）─────────────────────────
    # 来源三态，决定「谁定义了这个用例的负载形状」：
    #   request  = 本表单的 method/url/headers/body + 下面四个负载参数（既有形态）
    #   jmx      = 形状在 jmx_file_id 指向的 JMX 里，thread_groups 是解析出的线程组预览
    #   scenario = 形状抄自 source_scenario_id 指向的功能场景（抄一次，之后各自演化）
    # 回填取 "request"：存量 perf_case 全部是单请求表单建的，这个词是它们的真话。
    # 执行路径按 source 分派；source != request 时上面那几列是占位快照，不参与执行
    # （method/url 是 NOT NULL 的既有列，JMX 形态没有单条 url 可填——执行侧不许读它们，
    # 这条纪律由 Phase 4.3 的执行映射用例钉住，不在这里假称「它们仍然有效」）。
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="request", server_default="request")
    # file_entry.id（文件库内容寻址那套），NULL = 不是 JMX 来源。
    jmx_file_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 预览与执行都读这份解析结果，而不是每次重新解析 XML：解析器升版不许让存量用例的
    # 负载形状悄悄变化（同 plan_report 的快照口径——存的是生成时刻的副本）。
    # 形状：[{name, threads, ramp_seconds, loops, duration_seconds, on_sample_error, samplers: [...]}]
    # （on_sample_error 是组级失败策略；老快照没这一键，执行侧按 continue 兜底。）
    thread_groups: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # CSV 参数化文件：[{name, file_id, columns: [...]}]，执行时映射成数据集。
    csv_files: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # 只有 source == "scenario" 才有值；不做级联（源场景后来改了/删了，压测用例不动）。
    source_scenario_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 取样器出错后的动作（JMeter 的 ThreadGroup.on_sample_error），五值词表见
    # jmx_schemas.ON_SAMPLE_ERRORS，默认 continue = JMeter 自己的默认值。
    # **只有 source == "request" 读这一列**：jmx/scenario 形态的每个线程组各有自己的
    # on_sample_error，存在上面那份 thread_groups 快照里——两个线程组一个 stopthread
    # 一个 continue 在 JMX 里是合法的，压成用例级一列会丢信息，所以两处不是冗余。
    # 迁移 0099；资源池那列**故意没建**，理由写在 0099 的迁移文档串与调度台账 L9。
    on_sample_error: Mapped[str] = mapped_column(String(16), nullable=False,
                                                 default="continue", server_default="continue")
    # ── 0111 异步化预留（设计 §54）：执行器词表 local/remote_node/k8s，一期只实现 local。
    # 列先建、只写 local——把「执行器种类」从「执行代码里隐含的一档」变成数据里显式的一格。
    # NOT NULL + server_default "local"：存量行全出自 local，这个词是它们的真话（同 source
    # 回填 "request" 的理由，不是编造默认值）。二期接 remote_node/k8s 分发时不改存量行形状。
    executor_kind: Mapped[str] = mapped_column(String(16), nullable=False,
                                               default="local", server_default="local")
    # ── 0129 负载/高级配置（对齐 MS PerformancePressureConfig / PerformanceAdvancedConfig）──
    # 两列全可空：NULL = 存量用例没配过（负载形状沿用上面那批既有列；高级配置走默认），
    # 与「显式保存了一份空配置」区分。形状与校验在 schemas.LoadConfigIn / AdvancedConfigIn。
    # load_config：{serialize_threadgroups, autostop_threadgroups, reaches_duration,
    #               resource_pool_id, resource_strategy, nodes: [...],
    #               groups: [{name, threads, mode, duration_seconds, ramp_seconds,
    #                         step_seconds, iterations, iterate_ramp_up_seconds,
    #                         rps_limit_enable, rps_limit, on_sample_error}]}
    load_config: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # advanced_config：{connect_timeout_ms, response_timeout_ms, granularity,
    #                   custom_http_codes: [int], cache_script, domain_bind: [...],
    #                   csv_configs: {name: {...}}, params: [{name,value,enable}],
    #                   properties: [...], system_properties: [...],
    #                   monitors: [{name, ip, port, description, metrics: [{label, promql}]}]}
    advanced_config: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 列表行拖拽排序位（0129，与 shared/reorder 的 sort 列口径一致）。0 = 未排过：
    # sort_key 把 0 排最后、全 0 时列表按 id 升序（既有行为不变）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0",
                                      index=True)


class PerfCaseVersion(Base):
    """性能用例版本快照（0129，对齐 MS 用例版本历史/对比/回滚）。

    每次用例写入（create/update）生成一条 version_no 递增的快照；snapshot 是当时
    可编辑字段的副本（不含运行/统计派生字段）。无外键（全仓纪律）；删用例不连删版本
    ——版本是历史事实，用例回收后仍可按 case_id 查历史。
    """

    __tablename__ = "perf_case_version"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    version_no: Mapped[int] = mapped_column(Integer, nullable=False)
    snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


class PerfCaseFollower(Base):
    """性能用例关注人（D601，台账 gap-E :76）：与 `scenario_follower`（0075）逐字同构。

    真相是「这一行在不在」，不建 followed 冗余列；`project_id` 冗余带索引供
    「只看我关注的」按项目过滤。**无外键**（全仓纪律）；软删（回收站）**不清**关注行
    ——与功能用例/场景同款：回收再恢复，关注还在。perf_case 无 purge（无硬删出口），
    取关（perf_case_unfollow）是唯一删除路径。
    """

    __tablename__ = "perf_case_follower"

    case_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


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
    # D593：报告自有名称。NULL = 没改过名（列表显示 case_name 快照）——「没改名」与
    # 「改成了某个名字」分开说，零回填（0120 迁移）。改名端点 perf_report_rename 写它。
    name: Mapped[str | None] = mapped_column(String(255), nullable=True)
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
    # ── 0111 报告补齐三列（D590/D592/D605）：按请求 / 按错误原因 / 配置快照。
    # 全可空、零回填：存量 run 是加列前跑的，这三样当时不存在——NULL 是有读法的一档
    # 「这次执行没产出该维度明细」，与「按秒桶照常画」分开说。写方/读方都在异步阶段落地。
    # 形状见 tests/performance/test_perf_async_columns.py 与 0111 迁移文档串。
    # 按请求（label）聚合的统计数组 [{label, method, url, total, success, failed, error,
    # error_rate, avg_ms, min_ms, max_ms, p50_ms, p90_ms, p95_ms, p99_ms, throughput,
    # req_bytes, resp_bytes}]；报告「请求统计」页签读它。
    request_stats: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # 失败原因聚合 {groups: [...], top: [...], details: [{no, kind, reason, label, method,
    # url, status, sample}]}；MS ErrorLog 的 7 段结构，报告「失败原因」页签读它。
    error_log: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 本次执行的配置快照（并发/时长/线程组…生成时刻的副本）。改过用例回看旧报告对不上
    # 当时的参数——报告「测试配置」页签读它（D605），用例后来改了不回头动历史报告的说法。
    config_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # ── 0121 起止时刻两列（D604）：真发第一个请求的时刻 / 落终态的时刻。
    # 为什么 created_at 顶不上：run 行是**预建**的（services.py:_enqueue_perf_case 先落 queued 行
    # 再投递），created_at 是**排队时刻**——worker 忙时能差出几分钟到几小时，跨天跑与定时跑
    # 的时序靠它核不出来。actual_seconds 也顶不上：那是发请求的净时长，不含排队。
    # 全可空、零回填：存量 run 是加列前跑的，这两格当时不存在——NULL 是有读法的一档
    # 「加列前跑的，推不出来」，与「算出来是空跑」分开说（同上面 0111 三列的口径）。
    started_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # ── 0122 触发方式（D593 前置）：manual=界面上点的 / schedule=定时任务到点投的。
    # 两个投递点在建 queued 行时各写自己那一档（performance.services._enqueue_perf_case 写
    # manual，schedule.service._precreate_perf_run 写 schedule）——来源在那一刻是确定的，
    # 不让 worker 事后反查 schedule 表（契约 1 禁跨模块 join，且反查也是猜）。
    # 可空零回填：存量 run 的触发来源当时没记过，给默认 'manual' 就是把「不知道」写成
    # 「手动跑的」——定时夜跑报告和人手点的报告，出异常时第一反应不一样，两句话不许合并。
    # 列名不叫 trigger：那是 MySQL 保留字（见 0122 迁移注释）。
    trigger_source: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # ── 0134 报告版本快照（性能报告列表的版本列/版本筛选）：执行时抄用例的 version_id。
    # 可空零回填：存量 run 当时没记过（NULL 是「不知道」，不冒充某个版本）。
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)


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
    # ── 0129 采样器维度补齐（可空、零回填）：存量 run 是 NULL = 当时没采该维度。 ──
    # p90_ms = 该桶 P90 耗时；response_bytes = 该桶响应体字节总量；
    # active_threads = 该桶内真实发出过请求的 worker 数（不是配置并发数）。
    p90_ms: Mapped[float | None] = mapped_column(Float, nullable=True)
    response_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    active_threads: Mapped[int | None] = mapped_column(Integer, nullable=True)
