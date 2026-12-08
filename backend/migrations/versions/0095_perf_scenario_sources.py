"""0095：perf_case 场景化增列（对齐计划 D5/6.4，G07/G08）。

现模型是「单请求 + 一组负载参数」；MS 的性能测试主体是 JMX 场景（线程组/CSV/资源文件）
或引用接口自动化场景。D5 的路子是 JMX → 内部模型 → 现有 asyncio 引擎，
所以列存的是**解析后的内部模型**，不是 JMX 原文（原文进文件库，这里只留指针）：

- `source`：来源词表 request/jmx/scenario——每行性能用例从哪条路来，决定编辑面
  画什么（request 编辑请求表单；jmx 重新上传/改线程组；scenario 只读引用）。
  **回填 'request'**：存量行的确全出自请求表单，这不是编造默认值。
- `jmx_file_id`：文件库 file_entry.id 指针。NULL = 非 JMX 来源。存文件而不是
  解析结果之外的原文副本，是为了「重新解析/换线程组重传」有唯一真身。
- `thread_groups`（JSON 列表）：解析出的线程组内部模型
  [{name, threads, ramp_seconds, loops, duration_seconds, enabled,
    samplers:[…], csv_datasets:[…], assertions:[…]}]——执行映射（4.3）读它，
  预览（4.1）画它。NULL = 无（request 来源）。
- `csv_files`（JSON 列表）：随场景上传的资源文件
  [{file_id, name, alias}]，「最多 50 个」是服务层校验（上限依据见 services 注释），
  列本身不设长度门。
- `source_scenario_id`：引用接口自动化场景时的场景 id（scenario 来源的回头指针）。

全部新列零 UPDATE 回填，source 之外的列 NULL 即「不适用」——request 行的
thread_groups 永远不会有值，读侧按 source 分流，列不跨来源撒谎。

downgrade 直接 drop：JMX 场景数据随列消失（原文仍在文件库，属「结构没了」
而非「数据丢了」——file_entry 行不归本迁移管，也不许它顺手删）。

Revision ID: 0095
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0095"
down_revision: str | None = "0094"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("perf_case", sa.Column("source", sa.String(16),
                                         nullable=False, server_default="request"))
    op.add_column("perf_case", sa.Column("jmx_file_id", sa.String(36), nullable=True))
    op.add_column("perf_case", sa.Column("thread_groups", sa.JSON(), nullable=True))
    op.add_column("perf_case", sa.Column("csv_files", sa.JSON(), nullable=True))
    op.add_column("perf_case", sa.Column("source_scenario_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("perf_case", "source_scenario_id")
    op.drop_column("perf_case", "csv_files")
    op.drop_column("perf_case", "thread_groups")
    op.drop_column("perf_case", "jmx_file_id")
    op.drop_column("perf_case", "source")
