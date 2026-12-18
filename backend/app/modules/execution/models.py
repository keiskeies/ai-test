"""运行记录 run_record（§4.6）。1A 承载单接口调试；1B 起作为报告主体：

started_at/finished_at 是执行真实窗口，stats 是统计口径，summary_graph 是「步骤树 +
每步结果」快照——报告页因此不依赖场景/用例是否仍存在（§14 自包含条款）。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, DateTime, Integer, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id


class RunRecord(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "run_record"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    subject_type: Mapped[str] = mapped_column(String(24), nullable=False)  # api_definition/api_case/scenario(1B)/ui_case(1C)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_name: Mapped[str] = mapped_column(String(200), nullable=False)  # 快照名：对象删除后仍可读
    # D384：env_id/env_name 是**出生时请求的环境**快照（§4:210 出生列），不是「本次执行
    # 用的环境」。scenario 主体的执行以场景行当前绑定为准（orchestration.py 读 scen.env_id
    # 交 run_graph），本列**不参与执行**；报告自包含读的是这里的 env_name 快照（env/services.py
    # 的删除引用检测明写「run_record.env_id 故意不数：那是出生快照」）。覆写请求的环境真去
    # 驱动执行＝口径决定，已另订 D326（未裁），不是本列的承诺。
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    env_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    trigger: Mapped[str] = mapped_column(String(16), nullable=False)  # debug/manual/schedule/agent/webhook
    # D374：这次 run 属于哪条计划（plan_execute 投递时盖进 run 行出生那一刻）；非计划入口＝NULL。
    # 不建索引：全仓按 plan 维过滤 run_record 的读查询 0 条（§204.4），索引只付写代价无读收益。
    plan_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # R-1 T1（0104）：这次 run 属于哪份**报告**（plan_report.id，无外键——与 0101「边的两端
    # 不建 FK、删侧主动清」同一判断）。可空 + **不回填**：历史 run 不知道自己是哪一份报告的
    # 成员，NULL = 「未纳入执行容器」，猜一个就是把历史折进今天的账（0092 同款纪律）。
    # 与上面 plan_id 的分工：plan_id 答「为谁跑的」，report_id 答「属于哪一次投递」。
    # 一次计划投递一份报告，所以同一批 run 这两格会同时有值且 report_id 全等；报告被删时
    # 由计划侧置回 NULL（T3 的活，本刀零写入方）。
    # 带索引：T4 的「runs 按报告筛选」与报告详情按 report_id 取成员是这条列唯一的读路径，
    # 且 run_record 是全仓最大的一张表 —— 同 0092（failure_kind）的判法。
    report_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # passed/failed/error
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    elapsed_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    request_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # D368：这一格的语义由出生点决定，读不出来（`('scenario','schedule')` 同时是
    # 路由元数据与蓝本缺失，台账 §186.3）。所以等级在出生时盖，不在读取时猜。
    # 有值 ⇔ request_snapshot 有内容 ⇒ 不设 `absent`：同一个事实写两遍必分叉（§186.4）。
    # 老行为 NULL 且**不回填**——它们不知道自己是哪一等，前端对 NULL 不渲染这张卡。
    request_snapshot_grade: Mapped[str | None] = mapped_column(String(16), nullable=True)
    response_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    assertions: Mapped[list | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # D422：失败类型归因（词表唯一真源 app/shared/failure_kind.py）。与 error 同刻写、
    # 由同一份信号判——classifier 判不了就不写（None = 「未判定」，不是「无失败」，
    # 更不是「没失败所以不用判」：passed 行同样是 NULL，两种 NULL 靠 status 区分）。
    # 迁移 0092 不回填存量：老行不知道自己是哪一等（D368 同款纪律），分布端点把
    # NULL 单列成「未分类」桶。带索引：分布聚合按 (project_id, failure_kind) 数行。
    failure_kind: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # ---- 1B（迁移 0014）：报告主体与执行编排字段；全部可空，1A 老记录读出来是 None ----
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    stats: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {total,pass,fail,skip,rows_total}
    summary_graph: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # step_graph + 每 key 结果
    lease_owner: Mapped[str | None] = mapped_column(String(64), nullable=True)  # 领取该 run 的 worker
    cancel_requested: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    max_runtime_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)  # §8.2；空=用全局默认
    # ---- W1（MeterSphere 复刻，迁移 0113）：报告中心的「重命名 / 删除=隐藏投影」存储位 ----
    # 设计 §29/§38 的 P1「报告重命名/删除」是**跨域**功能（接口/场景/UI/ADB/性能报告统一
    # 报告中心），所以存储位落在统一的 run_record 上，而不是某个域的私有表。
    # title：用户给这次执行起的报告名（MS 报告中心的重命名语义）。可空——空=用 subject_name
    #   快照名兜底（run 记录本体不可变，title 是叠在上面的展示层）。
    # hidden：删除=从报告列表隐藏的投影，run_record 永不物理删（裁定 D）。0=可见，1=隐藏。
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    hidden: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
# ---- 1B T2：一次执行的三张明细表（§4.6 + 计划 R47）----


class RunStepResult(TimestampMixin, Base):
    """步骤结果：报告详情的数据源，也是失败单步重跑的重建依据（§8.3）。

    (run_id, step_key, row_no) 唯一 —— row_no 用 0 表示「非数据集展开的那一行」，
    而不是 NULL：MySQL 唯一键不判等 NULL，用 NULL 会让「重跑覆盖同一行」退化成
    「每次重跑多一行脏数据」（1A 已在 api_module 根层同名上踩过同一坑）。
    parent_step_key 表达容器 → 子步骤，让报告页脱离 step_graph 也能重建步骤树。
    """

    __tablename__ = "run_step_result"
    __table_args__ = (UniqueConstraint("run_id", "step_key", "row_no", name="uq_step_run_key_row"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    step_key: Mapped[str] = mapped_column(String(64), nullable=False)  # step_graph 的 node.key
    row_no: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")  # 0=非数据集行
    kind: Mapped[str] = mapped_column(String(24), nullable=False)  # §7.4 的 kind
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # running/pass/fail/skip/error/cancelled
    parent_step_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    subject_name: Mapped[str | None] = mapped_column(String(200), nullable=True)  # 用例/接口名快照
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    elapsed_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    row_total: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 数据集总行数（报告节点显示 3/10）
    detail: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {request,response,assertions,logs}，超限外置（§8.8）
    vars_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # §8.3 单步重跑重建 ctx


class RunEvent(Base):
    """进度事件真相（R47）：重放与直播共用同一信封，断线重连不丢步。

    publish 顺序固定为「先写本表 commit → 再 Redis 广播」：Web 侧一旦收到事件，
    就一定能在库里重放到它，不存在「收到了但重放不出来」的窗口。
    """

    __tablename__ = "run_event"
    __table_args__ = (UniqueConstraint("run_id", "seq", name="uq_event_run_seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)  # run 内单调递增，即 SSE 的 Last-Event-ID
    type: Mapped[str] = mapped_column(String(24), nullable=False)  # step/run_end/log…
    payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    ts: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=lambda: datetime.now(UTC))


class RunArtifact(Base):
    """制品（§4.6/§8.8）：DB 只存相对 ref，字节落 data/artifacts/{run_id}/。"""

    __tablename__ = "run_artifact"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    step_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)  # SCREENSHOT/VIDEO/HAR/LOG/RESPONSE
    ref: Mapped[str] = mapped_column(String(500), nullable=False)  # artifacts 根下相对路径（禁 ..）
    bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=lambda: datetime.now(UTC))


class RunArchive(Base):
    """报告保留期冷表（蓝图 §8.8 ①）：镜像 run_step_result 的步骤引用面，body 随保留期 shed。

    读腿＝execution 自己的两个报告读者（report_get / report_step_detail）热表查空时回落查本表；
    写腿＝taskcenter 的 retention_cleanup 走表名反射 insert（不 import 本模型，守独立性契约）。
    复合 PK (run_id, step_key, row_no) 兼作幂等/去重撞键面（同一步骤同 run 只能归档一次）。
    """

    __tablename__ = "run_archive"
    # 复合 PK (run_id, step_key, row_no) 即唯一约束（与迁移 0087 DDL 逐列对齐：3 列 primary_key=True，
    # 不再叠一份同名 UniqueConstraint——PK 已保证同键唯一，多一份只会造出 ORM 有、DDL 没有的
    # 漂移面，被 ORM-vs-迁移的建表形状门判成多余索引）。幂等靠写腿的 run_id NOT IN run_archive
    # 子查询，不靠 DB 约束。
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, primary_key=True)
    step_key: Mapped[str] = mapped_column(String(64), nullable=False, primary_key=True)
    row_no: Mapped[int] = mapped_column(Integer, nullable=False, primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    parent_step_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    subject_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    elapsed_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    row_total: Mapped[int | None] = mapped_column(Integer, nullable=True)


class RunStepKnownIssue(Base):
    """步骤级「已知问题」标记（S-1 / D682 ⑤）：这一次、这一步的失败，人已经认过了。

    一行 = 当前处于标记状态，**撤销 = 删行**。不用 `cleared_at` 那种两态列：它把「有没有标」
    变成每个读腿都要背的一条 `WHERE cleared_at IS NULL`，漏背一处的后果是已撤销的标记在某个
    界面上悄悄复活 —— 比多写一次删除严重得多（漏删只是少一次刷新，肉眼可见）。
    谁标的、什么时候、撤销过几次由 `@service` 的审计腿记（`core/service.py` 的 `_audit_writer`），
    这里不再抄第二份历史。

    **为什么不挂 `run_step_result` 的三列**（业主裁的是「加新列、不改口径」，落成真表而不是
    热表上的三列，差别只在寿命）：那张表会被保留期清理整批 DELETE
    （`taskcenter/services.py:472-473`，搬冷只带 `run_archive` 那 10 列镜像列，标记不在其中），
    标在热表上等于给这句人话配一个到期自动失效的寿命。人标它的动机正是「这事我们知道、
    别再查了」，而报告页在保留期之后仍然读得到（`run_archive` 回落那条腿）—— 到时候显示
    「没人标过」，而它其实标过，那是**假阴性**，比不记更坏。所以引用面独立存，与热表行在不在无关。

    **这个列族不改任何通过率**（业主 2026-12-15 裁定「新列不改口径」）：不写 `fake_error`、
    不动 `run_record.status`、五个模块各自的终态/分母谓词一个字不碰。它只是一句挂在那一步上的
    人话，读的人自己决定要不要因此少查一层。

    复合 PK (run_id, step_key, row_no) 与 `run_step_result` / `run_archive` 同键同义，
    同样**不叠同名 UniqueConstraint**（理由见 `RunArchive` 上方那段：会造出 ORM 有、DDL 没有的
    多余索引漂移面）。`row_no` 沿用「0 = 非数据集展开的那一行，不是 NULL」那条 MySQL 教训。
    """

    __tablename__ = "run_step_known_issue"

    run_id: Mapped[str] = mapped_column(String(36), nullable=False, primary_key=True)
    step_key: Mapped[str] = mapped_column(String(64), nullable=False, primary_key=True)
    row_no: Mapped[int] = mapped_column(Integer, nullable=False, primary_key=True)
    # 可空的只有这句备注：标记这个动作本身已经说完主事实（「这一步的失败我们认了」），
    # 备注是补充，不该逼人写一段话才准标记。Text 而非定长 String —— 判据是仓内自由文本的
    # 既有选型（functional/models.py:74 与 publiccase/models.py:55 的 remark 都是 Text）。
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 这两样 NOT NULL：任务卡原话是「并留操作人」，可空就是允许这个功能把自己最要紧的那半
    # 丢掉（界面上就会出现「已知问题 · 标记人 —」）。唯一的写腿是那个 @service，它手里恒有
    # ctx.user_id 与当前时刻，所以 NOT NULL 不是约束使用方，只是把要求写成约束。
    marked_by: Mapped[str] = mapped_column(String(36), nullable=False)
    # 裸 DateTime（naive UTC）同 run_event.ts（:115）：读腿走 iso_dt，它与本载荷里同为裸列的
    # started_at / finished_at 出**同一种形状**（裸串，无偏移）。反过来挂 UtcDateTime 才是那
    # 个坑 —— 同一个响应里一半带 `+00:00` 一半不带，正是 web/src/shared/timefmt.ts 表头记过
    # 的 R68 事故源（那一族只挂在 TimestampMixin 的 created_at/updated_at 上）。
    marked_at: Mapped[datetime] = mapped_column(DateTime, nullable=False,
                                                default=lambda: datetime.now(UTC))
