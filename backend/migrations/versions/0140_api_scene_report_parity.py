"""0140：接口测试剩余 P1/P2（场景版本生命周期/批量引用导入、首页深度仪表盘、报告导出逐步骤明细）。

## 本迁移无 DDL（pass 说明）

本单三项能力全部复用既有表与既有 JSON 列，不新增列/表/索引，因此 upgrade/downgrade 均为
空操作；保留本文件是为了维持链路占位（`down_revision="0139"`，由后续迁移接续）并写清
「为什么不建新表」的已核事实：

1. **场景版本生命周期（检出/回滚/恢复为当前）+ 批量引用导入**
   - 完整版本快照落迁移 0119 已建的 `asset_version_snapshot`（docstring 明写
     `asset_type="api_scenario"`、`content_json=step_graph 全量`，唯一键
     `(project_id, asset_type, ref_id, version_no)` 已存在）。本单把此前「只落表未接线」的
     读写端接上：场景 create/update/duplicate/batch_update/batch_copy/checkout/ref_import
     写快照，checkout/ref_import 读快照恢复；purge 显式级联删快照行（全库无外键纪律）。
   - 审计继续落既有 `scenario_revision`（D262 append-only）；变更摘要形状不变，历史响应
     不暴露快照原文（D262「历史不是密钥副本」口径不破）。
   - 批量引用导入只在既有 `scenario.step_graph` JSON 里追加 `scenario`/`api_case` 引用步骤，
     不新增关系表。
2. **接口首页深度仪表盘**
   - 周执行次数/执行率/通过率/场景定时任务统计全部从既有 `run_record` / `schedule_task`
     现聚合；状态/协议分布从既有 `api_definition.protocol/status` 现分组。首页出参只是
     只读聚合响应字段，无需落库列。
3. **报告导出逐步骤明细字段**
   - 请求摘要/请求大小/响应状态/响应大小/断言计数由既有 `run_step_result.detail`（JSON）
     现算/现读，作为 `ReportStepSummary` 的**兼容可选字段**返回；存量报告/归档报告缺
     detail 时字段为 null，导出画「—」。不新增列。

## downgrade

无 DDL 可回退。

Revision ID: 0140
"""
from __future__ import annotations

from collections.abc import Sequence

revision: str = "0140"
down_revision: str | None = "0139"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """无 DDL：三项能力复用 0119 asset_version_snapshot 与既有 JSON 列/聚合表。"""


def downgrade() -> None:
    """无 DDL：本迁移未改动库结构。"""
