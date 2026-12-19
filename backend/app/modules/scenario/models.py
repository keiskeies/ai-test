"""场景资产模型（§4.6 scenario / §11.4.8）：Scenario + ScenarioModule。"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, DateTime, Index, Integer, SmallInteger, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

PRIORITIES = ("P0", "P1", "P2", "P3")

# 软删只有两态（R53）：场景/模块回收站语义与接口/用例同族。
STATUS_NORMAL = "normal"
STATUS_RECYCLED = "recycled"


class Scenario(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "scenario"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_scenario_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # module_id 不设外键（全库无外键，级联显式编码）：模块回收不删场景（列表仍按未分类可见），
    # 模块彻底删除后场景的 module_id 置 None（module_services 里显式写）。
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # 0133：场景描述（编辑器基础信息表单；NULL = 未填，前端画占位不画假值）。
    description: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    step_graph: Mapped[dict] = mapped_column(JSON, nullable=False)  # §7.4 协议快照
    variables: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 场景变量层（四层之一）
    # D352：参数化变量类型层（§178 裁定的「存哪」＝新列，值仍存 variables、不改变量层形状）。
    # key→"list"（D352）/ "counter"（D391）/ "random"（D393）/ "csv"（D392，落 tree_dataset）。
    # NULL＝全常量＝既有行为（零 422 陷阱、零回填迁移）；只标了类型的键才在 run 装配期展开
    # （list→expand_list_vars、counter→expand_ctr_vars、random→expand_random_vars；见 shared/vars）。
    var_types: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # D392（D352 CSV 场景级数据驱动）：整棵 step_graph 包一层「N 行循环」（一行＝一趟、
    # 整图每行跑一次，行与行共享游标 shareMode=group）。形状 {"columns": [...], "rows": [[...]]}，
    # 逐行逐趟注入变量。可空：NULL＝无数据集＝既有场景零行为变化（零回填、零 422 陷阱），
    # 与 var_types（本刀前）同层同读点；不建独立表＝行×列就是 scenario 的一份配置快照。
    # N 趟循环消费在 run 装配期（orchestration 两路装配点传 run_graph 的 tree_dataset 入参），
    # 本列只在 run 装配期按 scenario.id 主键读一次，无「按数据集列过滤场景」的读查询。
    tree_dataset: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # D394：COUNTER 全局持久游标（比 MS 宽的自研扩展）：跨 run 的活值指针 {name: int}，
    # 每个 counter_global 变量一格。引擎独占写（装配期认领窗 reserve-on-claim），非用户可设
    # 配置；NULL＝旧场景/没跑过＝首 run 从 start 起、既有零行为变化。只按 scenario.id 主键
    # 在 run 装配期读一次，无独立读查询。
    ctr_state: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    fail_fast: Mapped[bool] = mapped_column(SmallInteger, nullable=False, default=True)
    max_runtime_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 空=全局默认（§8.2）
    # T20b 公共断言（场景级质量门）：执行期对**每一个发出请求的步骤**逐条求值（R88 语义修正，
    # 原先做成了「拓扑跑完对末步判一次」）。列本身与语义无关，故不需要新迁移。
    # 可空：NULL 与 [] 等价 = 不启用（老场景零行为变化）。
    common_assertions: Mapped[list | None] = mapped_column(JSON, nullable=True)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 0133：场景级公共请求头（{name: value}；NULL = 未配置）与共享 Cookie 开关
    # （默认 false = 旧场景行为逐字不变）。headers 不设类型层：请求头只有常量语义。
    headers: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    share_cookie: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # 0133：场景绑定的环境组（对齐 MS 场景环境组选择；NULL = 未绑定）。无外键（全仓纪律），
    # 环境组删除后残留 id 由读侧回落为空名，不丢场景本体。
    env_group_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # D284：标签（逗号串，与功能用例/接口定义同存法；`shared/tags.py` 统一读写）。
    # 空 = 无标签；列表顶层 `tag` 精确筛选用 FIND_IN_SET（不用 LIKE，bug1 不命中 bug10）。
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # D295：所属项目版本（可空；新建取默认版本）
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)  # 乐观锁（Review Focus 5）
    step_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # 冗余计数，列表不 N+1
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_run_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # D292：创建人（列是写方 scenario_create + 读方列表「创建人」；旧行回填 None，前端画「—」）。
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ScenarioModule(ProjectScopedMixin, TimestampMixin, Base):
    """场景模块树节点（R45：独立于 api_module 的第二棵树，权限与引用完整性不共享）。"""

    __tablename__ = "scenario_module"
    __table_args__ = (UniqueConstraint("project_id", "parent_id", "name", name="uq_scenario_module_parent_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)


class ScenarioRevision(ProjectScopedMixin, Base):
    """场景变更历史（D262）：append-only 流水，一次成功的 update 落一行。

    `version` = 变更后的版本号（与 Scenario.version 同口径）；查询按 (version, id) 倒序，
    所以历史永远是「最新在前」，且同一版本不会重复（订单号式游标）。
    `changed` = 变更字段摘要列表（[{field, before, after}]），**只记非敏感摘要**：
    variables 只留键名、step_graph 只留步骤数——节点 config 与变量值里可能有 token/密码。
    行不可变：没有 update/delete 服务，级联只随场景彻底删除（purge）显式删净。
    """

    __tablename__ = "scenario_revision"
    __table_args__ = (Index("ix_scenario_revision_scenario_version", "scenario_id", "version"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    scenario_id: Mapped[str] = mapped_column(String(36), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    changed: Mapped[list | None] = mapped_column(JSON, nullable=True)


class ScenarioFollower(Base):
    """场景关注人（D333，审计 A23）：与 `plan_follower`（D231）逐字同构。

    真相是「这一行在不在」，不建 followed 冗余列；`project_id` 冗余带索引供
    「只看我关注的」按项目过滤。**无外键**，级联写在 `scenario_purge` 里显式删；
    软删（回收站）与模块彻底删除都不清关注——模块 purge 只把场景的 module_id 置
    None，场景本身还活着，关注行自然跟着活。
    """

    __tablename__ = "scenario_follower"

    scenario_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


def sc_now() -> datetime:
    """naive UTC（与 run_event.ts 同一口径：MySQL DATETIME 无时区，绑定 aware 值会被驱动截片）。"""
    return datetime.now(UTC).replace(tzinfo=None)
