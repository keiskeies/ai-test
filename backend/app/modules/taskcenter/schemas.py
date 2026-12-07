"""任务中心 schemas（D196）：运行/排队观测与停止、重跑。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

# D325：fake_error 是第七个 run 状态，且**必须**进 TERMINAL——否则任务中心的「已结束」列表
# 里永远看不到一条判成误报的 run（它会既不在 active 也不在 finished 两栏里凭空消失）。
# D386：全状态权威只留 execution/services.py:RUN_STATUS_PATTERN 一份。这里原 `RUN_STATUSES`
# 连同它唯一的消费点 `_STATUS_PATTERN` 一起删——全仓零消费（词边界 grep 只命中定义行，
# 阳性对照 functional/schemas.py 的 `_CASE_STATUS_PATTERN` 是被两处 Field 消费的真活体）。
# taskcenter 实际只按 ACTIVE / TERMINAL 两个归属桶分流 run（ACTIVE 在 services.py:59），
# 它们由 tests/test_d386_run_status_vocab.py 钉「并集 == 权威、桶间不重叠」，不再各抄一份全词表。
TERMINAL = ("passed", "failed", "error", "cancelled", "fake_error")


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class TaskSummaryIn(BaseModel):
    project_id: str


class TaskSummaryOut(BaseModel):
    total: int = 0
    queued: int = 0
    running: int = 0
    passed: int = 0
    failed: int = 0
    error: int = 0
    cancelled: int = 0
    # D325：误报单独一格——它既不是 passed 也不是 failed/error，混进任一栏都是假账
    # （混进 failed 会让规则库白配，混进 passed 会抬高通过率）。
    fake_error: int = 0
    active: int = 0
    # D420：通过率的分母**随回执一起发**，前端不许自己拼桶求和（拼错一次就是永久的假账）。
    # 定义与 services.task_summary 里 executed 变量同源：已执行终态条数
    # = passed + failed + error + fake_error（口径同 MS executedCount，**不含 cancelled**）。
    # 0 是合法读数＝「还没有已执行的终态」，此时 pass_rate 无分母；
    # 显示层按《交互规范》§7.3 决定画 0 还是「没取到」哨兵，后端不掺假。
    executed: int = 0
    pass_rate: float = 0
    avg_elapsed_ms: int | None = None


class TaskListIn(BaseModel):
    project_id: str
    state: Literal["active", "finished"] | None = None
    subject_type: str | None = Field(default=None, max_length=24)
    trigger: str | None = Field(default=None, max_length=16)
    keyword: str | None = Field(default=None, max_length=200)
    # D239：高级搜索条件组（JSON 串，形状见 shared/filters.py）。与上面各快捷筛选并行 AND；
    # 条件在分页之前生效（翻页接着筛出来的集合走），不是页内过滤。
    filter: str | None = None
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class TaskOut(BaseModel):
    id: str
    project_id: str
    subject_type: str
    subject_id: str
    subject_name: str
    env_name: str | None = None
    trigger: str
    status: str
    elapsed_ms: int | None = None
    error: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    cancel_requested: bool = False
    queue_position: int | None = None
    can_stop: bool = False
    can_rerun: bool = False


class TaskListOut(BaseModel):
    items: list[TaskOut] = []


class TaskQueueIn(BaseModel):
    project_id: str


class TaskQueueOut(BaseModel):
    available: bool = True
    queue_length: int = 0
    items: list[TaskOut] = []


class TaskGetIn(BaseModel):
    project_id: str
    run_id: str


class TaskDetailOut(TaskOut):
    stats: dict[str, Any] | None = None
    step_counts: dict[str, int] = {}


class TaskStopIn(BaseModel):
    project_id: str
    run_id: str


class TaskStopOut(BaseModel):
    ok: bool = True
    status: str


class TaskRerunIn(BaseModel):
    project_id: str
    run_id: str


class TaskRerunOut(BaseModel):
    run_id: str
    status: str = "queued"


class TaskBatchStopIn(BaseModel):
    """D237：批量停止（对齐 MS `/task/center/stop/batch`）。
    D398：上限 500 与前端「选择所有数据」同尺（停止只是置取消旗，不是删数据）。"""

    project_id: str
    run_ids: list[str] = Field(min_length=1, max_length=500)


class TaskBatchFailure(BaseModel):
    run_id: str
    code: str
    message: str


class TaskBatchStopOut(BaseModel):
    """逐条结果如实分账：stopped / skipped / failed 三桶之和 = 去重后的请求条数。

    `skipped` = 已结束或已在取消中（无事可做，不是错误）；`failed` = 该条没有域执行权限
    或 run_cancel 判了别的错（整批不因此回滚——每条 cancel 自己 commit，回滚是假承诺）。
    """

    ok: bool = True
    stopped: int = 0
    skipped: int = 0
    stopped_ids: list[str] = Field(default_factory=list)
    skipped_ids: list[str] = Field(default_factory=list)
    failed: list[TaskBatchFailure] = Field(default_factory=list)


class RetentionPreviewIn(BaseModel):
    """D381 首刀：报告保留期 dry-run 入参（只做预览，不删任何东西）。

    蓝图 §8.8 承诺「终态 run 超保留期（默认 90 天，kv_setting）→ 明细转冷表 run_archive、
    明细删」。本刀只兑现「预览将清理多少」这一读侧：`retention_days` 缺省走 90 天，
    传进来则预览那个窗口。保留期**存进 kv_setting** 与真正的删除动作是同一第二刀的活，
    这里不碰 kv_setting（读不到就按默认），删 run_archive 也不在本刀。
    """

    project_id: str
    # 缺省 None = 用默认保留期；显式给正整数 = 预览那个窗口。le 防住「传个 10^9 天
    # 把 cutoff 推到 1970 年之前」这种让整份历史都进「将清理」的静默假绿。
    retention_days: int | None = Field(default=None, ge=1, le=36500)


class RetentionPreviewOut(BaseModel):
    """保留期 dry-run 回执：只报「按当前窗口，有多少会进冷表」，不落任何删除。

    `would_archive` 是 run 行计数（终态且 finished_at 早过 cutoff）；明细/制品两条腿各自
    给数（蓝图 §8.8 的删除面是「明细转冷表＋制品随保留期任务清」），调用方一眼看清代价。
    `note` 把「这是 dry-run、真正删除要二次确认」写进回执本身，不靠前端记得。
    """

    retention_days: int
    cutoff: str | None
    terminal_total: int = 0
    would_archive: int = 0
    would_archive_steps: int = 0
    would_archive_artifacts: int = 0
    note: str


class RetentionCleanupIn(BaseModel):
    """D389 第二刀真清理入参：某项目终态 run 超保留期 → 明细转冷表＋删热表＋提交后删盘。

    `confirm_retention_days` 是二次确认值，必须等于本端点实际解析出的保留期天数（不符 409，
    前端把「保留期预览」的回执回填到执行钮上），防「无差别删」。`retention_days` 缺省 None＝
    读全局 kv_setting（缺行/非 int 回落 90），显式给正整数＝清那个窗。`le=36500` 照抄首刀防
    「传 10^9 天把 cutoff 推到 1970 前、静默把整份历史扫进清理」的假绿守卫。
    """

    project_id: str
    retention_days: int | None = Field(default=None, ge=1, le=36500)
    confirm_retention_days: int = Field(ge=1, le=36500)


class RetentionCleanupOut(BaseModel):
    """真清理回执：三张热表影响行数各报各（不笼统 N）＋盘上真删了几个字节文件/跳过了几个越界 ref。

    `archived_runs`＝搬进冷表的 run 行数（= insert run_archive 影响行数）；`archived_steps`/
    `archived_artifacts`＝两张热表删的行数（DB 影响行数）；`archived_artifact_files`＝提交后
    盘上**真 unlink** 的字节文件数（与 DB run_artifact 行数可能不等＝如实报「盘上删了几个」）；
    `skipped_bad_ref`＝越界守卫拒掉的坏 ref 数（这些字节没删、也不该删，如实回显防一条 ../ 行
    拖垮整批或悄悄删到根外）。`note` 把口径写进回执本身，不靠前端记得。
    """

    retention_days: int
    cutoff: str | None
    archived_runs: int = 0
    archived_steps: int = 0
    archived_artifacts: int = 0
    archived_artifact_files: int = 0
    skipped_bad_ref: int = 0
    note: str


class RetentionSetIn(BaseModel):
    """D389 全局保留期写入（系统级 kv_setting 单值）——**无 project_id**（kv_setting 无项目列，
    §210.61.7 勘误：把项目键写进无项目列的表＝结构错）。门复用既有 system:info:update（平台
    运维系统参数写位），不新增位。"""

    retention_days: int = Field(ge=1, le=36500)


class RetentionSetOut(BaseModel):
    """全局保留期写回执：落库值＋来源标记（源＝kv_setting）＋口径说明。"""

    retention_days: int
    source: str
    note: str


