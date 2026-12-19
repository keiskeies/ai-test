"""0142：系统用户/用户组/组织前端对齐（无新增 DDL）。

本域 0130 后端迁移（`0130_system_platform_parity.py`）已落齐本次前端接入所需的全部
表与列：`user.phone`、`user_group` / `user_group_member`（SYSTEM/WORKSPACE/PROJECT
三类组与成员关系）、组织层 `org_*` 表。本轮工作只把前端接上这些既有接口：
- 用户管理：删除（POST /system/users/{id}/delete）、手机号展示与编辑、用户组多选归属
  （GET/POST /system/users/{id}/groups）、批量加入用户组、导入模板与逐行回执；
- 用户组管理：统一口 /system/user-groups*（类型/作用域/权限位目录/成员/全局保护）；
- 组织用户组抽屉：校验失败不泄漏未处理 rejection、提交防重复。

没有任何列/表/索引变更，故 upgrade/downgrade 都是空操作（pass）。保留一个显式
revision 节点锁住链位，避免后续迁移撞号。

Revision ID: 0142
"""
from __future__ import annotations

from collections.abc import Sequence

revision: str = "0142"
down_revision: str | None = "0141"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 无 DDL：0130 已建齐用户手机号 / 用户组与成员 / 组织相关表列。
    pass


def downgrade() -> None:
    # 无 DDL 可逆操作。
    pass
