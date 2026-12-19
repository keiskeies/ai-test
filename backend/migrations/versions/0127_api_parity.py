"""0127：接口测试核心 P0 对齐（Mock 规则扩展 / 用例状态标签环境 / 同步源配置）。

缺口来源：`.tmp/fresh-audit/api.md` §9 P0-1 ~ P0-5。

变更列（全部可空或带默认值，存量行零回填、旧接口向后兼容）：
1. mock_rule（P0-1）：
   - match_rules JSON NULL：多位置条件链（header/query/rest/body + 匹配范围）
   - match_all BOOL NOT NULL DEFAULT 1：条件链 AND/OR 组合（1=AND）
   - request_body_schema JSON NULL：请求体 JSON Schema
   - body_type VARCHAR(16) NOT NULL DEFAULT 'raw'：响应体格式（raw/json/xml/from_api/json_schema）
   - body_schema JSON NULL：响应体 JSON Schema（body_type=json_schema 时渲染）
   - from_api_id VARCHAR(36) NULL：from_api 模式的来源接口定义
   - rsp_encode VARCHAR(16) NOT NULL DEFAULT 'utf-8'：响应编码（utf-8/base64）
   - variables JSON NULL：响应变量表
   - script TEXT NULL：后置脚本（Python 沙箱）
2. api_case（P0-2）：
   - case_status VARCHAR(16) NOT NULL DEFAULT 'Prepare'：用例状态（Prepare/Underway/Completed）
   - tags VARCHAR(1000) NULL：标签（逗号串，同 api_definition.tags）
   - env_id VARCHAR(36) NULL：用例级默认环境
3. api_sync_source（P0-5）：
   - auth JSON NULL：URL 认证配置（headers/query/auth_type/...）
   - import_mode VARCHAR(32) NOT NULL DEFAULT 'incrementalMerge'
   - cover_module BOOL NOT NULL DEFAULT 0
   - update_version_id VARCHAR(36) NULL：覆盖既有接口时更新到的版本

**本迁移未跑在任何库上**（规则：迁移文件由 leader 找业主确认后统一 upgrade）。

## downgrade
逐列反向 drop（先 drop 索引为无，本次未新建索引）。MySQL 支持 drop column；
`api_case.env_id` 等新增列都不参与唯一约束，降级不触及约束。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0127"
down_revision: str | None = "0126"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ── 1. mock_rule（P0-1） ──
    op.add_column("mock_rule", sa.Column("match_rules", sa.JSON(), nullable=True))
    op.add_column("mock_rule", sa.Column(
        "match_all", sa.Boolean(), nullable=False, server_default=sa.text("1")))
    op.add_column("mock_rule", sa.Column("request_body_schema", sa.JSON(), nullable=True))
    op.add_column("mock_rule", sa.Column(
        "body_type", sa.String(16), nullable=False, server_default="raw"))
    op.add_column("mock_rule", sa.Column("body_schema", sa.JSON(), nullable=True))
    op.add_column("mock_rule", sa.Column("from_api_id", sa.String(36), nullable=True))
    op.add_column("mock_rule", sa.Column(
        "rsp_encode", sa.String(16), nullable=False, server_default="utf-8"))
    op.add_column("mock_rule", sa.Column("variables", sa.JSON(), nullable=True))
    op.add_column("mock_rule", sa.Column("script", sa.Text(), nullable=True))

    # ── 2. api_case（P0-2） ──
    op.add_column("api_case", sa.Column(
        "case_status", sa.String(16), nullable=False, server_default="Prepare"))
    op.add_column("api_case", sa.Column("tags", sa.String(1000), nullable=True))
    op.add_column("api_case", sa.Column("env_id", sa.String(36), nullable=True))

    # ── 3. api_sync_source（P0-5） ──
    op.add_column("api_sync_source", sa.Column("auth", sa.JSON(), nullable=True))
    op.add_column("api_sync_source", sa.Column(
        "import_mode", sa.String(32), nullable=False, server_default="incrementalMerge"))
    op.add_column("api_sync_source", sa.Column(
        "cover_module", sa.Boolean(), nullable=False, server_default=sa.text("0")))
    op.add_column("api_sync_source", sa.Column("update_version_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("api_sync_source", "update_version_id")
    op.drop_column("api_sync_source", "cover_module")
    op.drop_column("api_sync_source", "import_mode")
    op.drop_column("api_sync_source", "auth")

    op.drop_column("api_case", "env_id")
    op.drop_column("api_case", "tags")
    op.drop_column("api_case", "case_status")

    op.drop_column("mock_rule", "script")
    op.drop_column("mock_rule", "variables")
    op.drop_column("mock_rule", "rsp_encode")
    op.drop_column("mock_rule", "from_api_id")
    op.drop_column("mock_rule", "body_schema")
    op.drop_column("mock_rule", "body_type")
    op.drop_column("mock_rule", "request_body_schema")
    op.drop_column("mock_rule", "match_all")
    op.drop_column("mock_rule", "match_rules")
