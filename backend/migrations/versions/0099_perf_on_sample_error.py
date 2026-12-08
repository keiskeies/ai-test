"""0099：perf_case 增 `on_sample_error`（对齐计划 4.2「高级配置」，G08 的真实那一半）。

## 为什么只有这一列

计划 §4.1 G08 把 MS 的「高级配置」写成三项：资源池 / 超时 / 失败策略。逐条对 MS 源码核过之后
只有这一列值得落（裁定全文见 `docs/2026-12-08-p0-parallel-dispatch.md` 的 L9）：

- **资源池**：MS 的池选择器在**压力配置**页签而非高级配置
  （`PerformancePressureConfig.vue:7-9` → `test.testResourcePoolId`），且池对 MS 是必填
  （`EngineFactory.java:41-63` 在 poolId 为空时直接抛 `test_resource_pool_id_is_null`），
  类型只有 NODE/K8S——它的含义是「把 JMX 发到哪台 Docker/K8s 上跑 JMeter」
  （`DockerTestEngine.java:66` POST `/jmeter/container/start`）。本仓压测是**后端进程内
  asyncio 协程**（见 `report_services.py:75-81` 的 `PerfReportPoolOut`，`state` 恒为
  `not_collected`，注释原话「画一栏『0 台 / 空闲』才是撒谎」）。没有远程执行器这个进程，
  `pool_id` 存下来零消费方 ⇒ **不加这一列**。加了就是一栏为演示而存在的字段，与刚在
  `web/src/pages/systemParameters.tsx` 修掉的 `selenium_grid_url` 同一种病（计划 D10）。
- **超时**：MS 高级配置里的 `timeout` + `responseTimeout` 是「整个测试级」的两个数
  （`PerformanceAdvancedConfig.vue:8-30`，写进 JMX 每个 HTTPSampler）。本仓
  `perf_case.timeout_ms` 已是同一含义的等价物，0095 之前就在。**不重复建列**。
- **失败策略**：MS 全模块搜 `failFast/stopOnFailure/errorRate/tolerance/failurePolicy`
  零命中——计划里这个名字是意译。真字段是线程组的「取样器错误后的动作」
  `ThreadGroup.on_sample_error`，五值 `continue` / `startnextloop` / `stopthread` /
  `stoptest` / `stoptestnow`（选项表 `PerformancePressureConfig.vue:403-410`，
  默认 `continue` 见同文件 616 行；MS 消费于 `JmeterDocumentParser.java:877-885`）。
  它是真字段、真语义，且本仓 worker 循环能真执行 ⇒ **只落这一列**。

## 类型选型

- **String(16) NOT NULL + server_default 'continue'**，不是 Boolean、不是 JSON：
  五值枚举，长度 16 装得下最长那个 `stoptestnow`（11 字节）且给将来留一档余地；
  词表由 `jmx_schemas.ON_SAMPLE_ERRORS` 单一来源钉住（Pydantic `pattern` 校验），
  不在数据库里再建一张枚举表——本仓同类五值词表（`ui_case.browser`、`perf_case.source`）
  都是 String + schema 层 pattern，口径一致。
- **NOT NULL + 默认 `continue`**，而不是可空：`continue` 是 JMeter 自己的默认值，也是
  存量数据的真话（今天所有用例的行为就是"出错继续跑"，`services.py:147` `run_load` 与
  `executor_map.py:334` 两处 worker 循环对所有异常一律「记 error，不中断整场」）。
  可空会造出「NULL 到底是什么行为」这一格悬空，与 0095 给 `source` 填 `request`
  「因为那是存量用例的真话」是同一个判断。
- **零回填**：`server_default` 对存量行同样生效，不需要 DML。

## 两种来源共用这一列

`source == "request"` 的用例（单请求表单建的）读这一列，走 `run_load`；
`source in ("jmx","scenario")` 的每个线程组各有自己的 `on_sample_error`，存在
`thread_groups` JSON 快照里（0095 那批列），**不读这一列**——JMX 里两个线程组一个
`stopthread` 一个 `continue` 是合法的，压成用例级一列会丢信息。两种来源在界面上同栏同名，
但各自的存储层不同，这一点写进 `models.py` 的列注释，别让下一个人以为是冗余。

## 谁读它

本轮 Phase 4.2/4.3：`run_load` 与 `executor_map.execute_plan` 的 worker 循环按五值分支；
`jmx.py` 解析 `ThreadGroup.on_sample_error` 进 `thread_groups` 快照；
`performanceCases.tsx` 压力配置页签给一栏下拉。校验与执行同源由
`backend/tests/performance/` 的用例钉住。

"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0099"
down_revision: str | None = "0098"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("perf_case", sa.Column("on_sample_error", sa.String(16),
                                         nullable=False, server_default="continue"))


def downgrade() -> None:
    op.drop_column("perf_case", "on_sample_error")
