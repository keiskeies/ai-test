"""对象变更时间线（D344 / 审计 A12 + B14，台账 §141）。

「谁在什么时候把什么从 A 改成 B」的机制本体——一张 append-only 表 + 一条
`record_change` 写入口 + 一条按对象的读面。住 shared（基座层）：defect / env 等
领域模块彼此在契约 1 里互相独立，谁都不许 import 谁，但都能 import shared——
把机制放 shared，两条写腿（defect_update / env_update）各调一次就够，不造
横向依赖。

为什么不在 audit_log 上加列/加过滤（§141.1，三条都读码得到）：
① audit 的 `diff` 成功侧只写 `{"produced": ...}`，没有字段级前后值；
② `target` 恒等于 project_id（core/service.py:497），不是被改对象的 id，按行反查不出；
③ audit 是 D23 身份硬门（非系统管理员直接 403 + `system:audit:read`），是业主核查
   Pilot 的镜子，不该改成给项目成员看的对象历史。⇒ 另开一张表，审计表一行不动。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Index, Integer, String, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UtcDateTime, new_id


class ObjectChange(Base):
    """单条实体的变更流水（append-only，行不可变——没有 update/delete 服务）。

    照抄本仓唯一一张 append-only 先例 `plan_functional_exec_history` 的纪律（§141.3）：
    - 排序用 `seq`（对象内 1,2,3…）不用 `ts`：MySQL DATETIME 秒级精度，同一秒内两次
      改分不出先后（D204 已付过学费），序号才是确定事实。
    - `changes` 用 JSON 不摊平成列一字段：读侧是「按对象取全部」，不需要按字段查；
      真要算状态趋势就在 Python 里过滤，不预先建没人查的可查询列。
    - 行不可变：与 plan_functional_exec_history 同口径，没有写侧 update/delete。
    """

    __tablename__ = "object_change"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    object_type: Mapped[str] = mapped_column(String(32), nullable=False)  # defect / env / …
    object_id: Mapped[str] = mapped_column(String(36), nullable=False)
    seq: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    action: Mapped[str] = mapped_column(String(128), nullable=False)  # service 名（写入口）
    entry: Mapped[str] = mapped_column(String(16), nullable=False, default="http")  # http / agent / schedule
    # [{field, from, to}]：字段级前后值。from/to 可为任意标量或 JSON（config 等记 key 集合）。
    changes: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    ts: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)

    __table_args__ = (
        # 读面「按对象取全部」的主查询走 (object_type, object_id, seq)——seq 降序翻页。
        Index("ix_object_change_object_seq", "object_type", "object_id", "seq"),
    )


async def record_change(
    db: AsyncSession,
    *,
    project_id: str,
    object_type: str,
    object_id: str,
    action: str,
    changes: list[dict[str, Any]] | None = None,
    actor_id: str | None = None,
    entry: str = "http",
) -> int:
    """同事务给某对象追加一行变更流水（§141.2：写入口落 handler 里，既有操作人又有旧值）。

    与调用方的写操作在**同一事务**里 add（调用方 commit 时一并落库）。`changes` 为空
    （None / 空列表）不记行——一次没改任何东西的保存不该往时间线上塞一条空流水。
    返回该行的 seq。
    """
    if not changes:
        return 0
    # seq 对象内自增：max(seq)+1（§141.5 把并发分配留给写第一条并发测试再裁，现在不加唯一约束）。
    cur = await db.execute(
        select(func.max(ObjectChange.seq))
        .where(ObjectChange.object_type == object_type, ObjectChange.object_id == object_id)
    )
    last = cur.scalar()
    seq = (last or 0) + 1
    row = ObjectChange(
        project_id=project_id, object_type=object_type, object_id=object_id, seq=seq,
        actor_id=actor_id, action=action, entry=entry, changes=changes,
        ts=datetime.now(UTC),
    )
    db.add(row)
    return seq
