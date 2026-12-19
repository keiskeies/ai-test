"""0141：UI 场景加入计划 / 引用检查 / 附件与性能对比路由收尾（无新增 DDL）。

本轮改动全部复用既有表与列，不新增表/列/索引，因此 upgrade / downgrade 都是空操作（pass）。
保留显式 revision 节点锁住 0140 → 0141 → 0142 链位，避免后续迁移撞号。

逐项说明「为什么不需要 DDL」：

1. UI 场景进测试计划：`plan_case_link.subject_type` 是 String 列（非数据库枚举），
   词表 `PLAN_LINK_SUBJECT_TYPES` 是 Python 层常量；`plan_case_link` 表结构不变。
   计划状态/统计按 `run_record (subject_type, subject_id)` 现算，`ui_scenario` 的 run 行
   早已存在（0110 起 `subject_type='ui_scenario'`）。
2. UI 场景引用保护：复用 `plan_case_link` 的既有行与 `plan_refs` 桥（内部服务
   `plan_case_refs`），只加删除/批量删除服务层 guard 与 `ui_scenario_batch_delete` 端点，
   无表结构变化。
3. UI 场景附件：复用 `file_blob` / `file_link`（`target_type` 为 String(24)，
   取值 `ui_scenario` 由 filelib `TARGET_TYPES` 延伸到 Python 层，无 CHECK 约束需改），
   上传/关联/移除/下载与权限/审计沿用既有 `file_attachment_*` 服务。
4. 性能独立对比页：纯前端复用既有性能报告接口与 CompareCharts，无后端存储变化。

回滚：无 DDL 可逆；服务层新增的引用拦截与词表扩展随代码回滚即恢复旧行为。

Revision ID: 0141
"""
from __future__ import annotations

from collections.abc import Sequence

revision: str = "0141"
down_revision: str | None = "0140"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 无 DDL：复用 plan_case_link / file_link / run_record 既有表列与服务层词表。
    pass


def downgrade() -> None:
    # 无 DDL 可逆操作。
    pass
