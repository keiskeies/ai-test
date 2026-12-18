"""0111：perf 异步化与报告补齐的纯加列（D590/D592/D605，设计 §48 一期）。

性能测试从「请求内同步跑完才回」改为「投递 Celery 异步跑、前端轮询终态」（设计 §48 一期：
复用 scenario.run 的异步骨架，执行仍单机 local）。这条迁移只为两件事加列，全部纯加、
零 UPDATE 回填、零索引、零外键——列的存在由 tests/performance/test_perf_async_columns.py
对 head 库 information_schema 的真反射判，down 能跑由 scripts/check_migration_down.py 0111 判。

## 1. perf_run 三列：报告从「按秒」补到「按请求 / 按错误原因 / 配置快照」

现报告只有按秒桶（perf_run_sample），缺三样东西（台账 D590/D592/D605）：

- request_stats（JSON，可空）：**按请求（label）聚合**的统计数组
  [{label, method, url, total, success, failed, error, error_rate, avg_ms,
   min_ms, max_ms, p50_ms, p90_ms, p95_ms, p99_ms, throughput, req_bytes,
   resp_bytes}]。一条压测用例本就允许挂多个采样器（thread_groups[].samplers），
   混在一起只看得出总体慢，看不出**哪个接口**慢。报告「请求统计」页签读它。
- error_log（JSON，可空）：**失败原因聚合** {groups: [...], top: [...],
   details: [{no, kind, reason, label, method, url, status, sample}]},
   groups 按错误文本/状态码分类计数、top 取前 5、details 是 #1–#5 明细（MS ErrorLog
   的 7 段结构）。现表只有 failed/error 两个计数，没有「错误原因」维度。
- config_snapshot（JSON，可空）：**本次执行的配置快照**。改过用例再回看旧报告，
   对不上当时的并发/时长/线程组——PerfRun 没存脚本快照，需这一列。报告「测试配置」
   页签读它（D605）。存的是**生成时刻的副本**，用例后来改了不回头动历史报告的说法。

三列全可空、不回填：存量 run 行是加列前跑的，这三样当时根本不存在——拿今天的读法
反填一个值 = 编造历史（0104/0109 同款纪律）。NULL 是有实际读法的一档：
「这次执行没产出请求级/错误级明细」与「按秒桶照常画」两件事分开说。

## 2. perf_case.executor_kind：执行器词表预留（设计 §54）

一期只实现 local（本机 asyncio 引擎）；二期接 remote_node / k8s。列先建、只写 local，
是把「执行器种类」从「执行代码里隐含的一档」变成「数据里显式的一格」，将来加分发
不用回头改存量行的形状。NOT NULL + server_default "local"：存量行全是 local 建的，
这个词是它们的真话（同 0095 的 source 回填 "request" 的理由——不是编造默认值）。

down 直接 drop：报告明细随列消失（结构没了，不是数据丢了——run 的按秒桶在
perf_run_sample，不归本迁移管，也不许它顺手删）。

Revision ID: 0111
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0111"
down_revision: str | None = "0110"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 列名一律字面量、不用变量，注释里不出现可被判定正则匹配的示例片段
    # （读迁移源码文本的判定会把示例名当成真列，0106/0107/0108 同款）。
    # perf_run 三列都是 JSON、可空、无默认：报告页签按 NULL=「这次没产出」分流。
    op.add_column("perf_run", sa.Column("request_stats", sa.JSON(), nullable=True))
    op.add_column("perf_run", sa.Column("error_log", sa.JSON(), nullable=True))
    op.add_column("perf_run", sa.Column("config_snapshot", sa.JSON(), nullable=True))
    # perf_case.executor_kind：词表 local/remote_node/k8s，一期只写 local。
    # NOT NULL + server_default "local"：存量行全出自 local，这不是编造默认值
    # （同 0095 的 source 回填 "request"）。宽度 16 = 词表最长词 remote_node 的长度。
    op.add_column("perf_case", sa.Column("executor_kind", sa.String(length=16),
                                          nullable=False, server_default="local"))


def downgrade() -> None:
    # 纯加四列、零索引零外键，按列名直接还原即可（先加的先脱，顺序与 up 相反）。
    op.drop_column("perf_case", "executor_kind")
    op.drop_column("perf_run", "config_snapshot")
    op.drop_column("perf_run", "error_log")
    op.drop_column("perf_run", "request_stats")
