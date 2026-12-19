"""0139：接口测试环境对齐补齐（类型化变量 / HTTP 条件表 / useErrorCode 兼容 / 数据库连接校验）。

本迁移**无 DDL**（upgrade/downgrade 均为 pass），原因是 0139 的全部环境扩展都住在
`environment.config` 这一 JSON 自由结构里，不需要新列或新表：

1. 变量类型化（CSV / LIST / COUNTER / RANDOM / 常量）：`config.var_defs` 列表；
   存量 `config.vars`（[[k, v], ...] 常量对）原样保留、零回填——旧环境没有 `var_defs`
   时解析结果逐字不变。
2. HTTP 条件表（按 path/url 匹配请求切换 headers / HTTP 开关）：`config.http.conditions`；
   旧环境无该键 ⇒ 行为与上线前一致。
3. `useErrorCode` / `higherThanError` / `higherThanSuccess` 兼容字段：读侧映射到既有
   `config.fake_error`，不落新列。
4. 数据库连接校验：读取既有 `config.databases`，无新增持久化字段。
5. 环境组解析（env_resolve 支持 env_group_id）只读既有 `environment_group` /
   `environment_group_item` 两表，不建新表。

因此这里不创建任何结构；保留空迁移文件把 0138 → 0139 的谱系钉住，方便后续迁移接续。
注意：本文件按派发约定挂载在 `0138` 之下（0138 由并行车道交付，若其尚未进树，
alembic 会在解析 down_revision 时报错，等 0138 落库后再升级）。

## downgrade

无需回滚结构；新配置只是 `environment.config` 里多出的键，旧代码忽略未知键。

Revision ID: 0139
"""
from __future__ import annotations

from collections.abc import Sequence

revision: str = "0139"
down_revision: str | None = "0138"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """无 DDL：全部扩展住在 environment.config JSON，存量数据零变更。"""
    pass


def downgrade() -> None:
    """无 DDL 可回滚；新键对旧代码是未知 JSON 键，不读即无影响。"""
    pass
