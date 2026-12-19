"""性能模块请求/响应模型（D293）。

入参收紧在写入层：duration 1..60、concurrency 1..200、ramp_up <= duration，
错误在 422 就拦住，而不是跑起来才炸。出参的 iso() 与 api_test/schemas.py 同款
（带 +00:00 偏移，列表「更新时间」不会差一个时区）。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.modules.performance.jmx_schemas import OnSampleError
from app.shared.pairs import pair_problems

ASSERTION_TYPES = {"status_code", "body_contains", "json_path_equals", "response_time_lt", "header_exists"}
Pair = list[str]


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def check_pairs(v: list[Pair]) -> list[Pair]:
    """键值对词表的薄包装，宽度 `allow_meta=False`：**只认 2 元，这是刻意的窄**。

    窄的理由（台账 §210.15.1）：perf 的词表只承诺「名与值」，jmx 与执行层都只消费这两位。
    D490 之前这里还挂着第二条理由——`services.py` 的 `if len(h) == 2` 会把四元**静默丢掉**
    而压测照报成功（D378 那个洞的形状）。那条现在不成立了：执行层统一走 `pairs.pair_kv`
    取前两位，读侧对宽度失明。窄仍然是窄，但守住它的是这一行声明，外加转压测那一头
    把宽端**整理成两元并说出来**（`_perf_from_request` 的 `ConvertDiscard`），而不是靠读侧丢。
    词表本身与 api_test 共用同一份 `app/shared/pairs.py`，变的只是宽度参数
    ⇒ 「两份手抄」收回成「一份词表 + 两处声明」。

    与 D378 的场景侧同一条口径：`graph.validate` 也是 `allow_meta=False`，理由是场景端
    没有 headers 的元信息列（没有消费方的宽度不放行）。
    """
    for it in v:
        problems = pair_problems(it, allow_meta=False)
        if problems:
            raise ValueError(problems[0])
    return v


class Assertion(BaseModel):
    """性能断言。expected 的类型随 type：status_code→int、response_time_lt→ms(int)、
    其余→str。执行服务读同一份词表，词表外的值在写入层就 422。"""

    type: str
    path: str | None = None       # json_path_equals 的点分路径 / header_exists 的头名
    expected: Any = None
    enabled: bool = True

    @field_validator("type")
    @classmethod
    def _t(cls, v: str) -> str:
        if v not in ASSERTION_TYPES:
            raise ValueError("断言类型必须是 " + "/".join(sorted(ASSERTION_TYPES)))
        return v


class RequestBody(BaseModel):
    type: Literal["none", "json", "text", "form"] = "none"
    content: str | None = None


# ── 0129 负载配置 / 高级配置（对齐 MeterSphere PerformancePressureConfig /
#    PerformanceAdvancedConfig 的字段与取值域；每项上限都注出处，不凭空写数） ──

# 运行模式：MS threadGroup 的 threadType（DURATION / ITERATION）。
RUN_MODES = ("DURATION", "ITERATION")
RunMode = Literal["DURATION", "ITERATION"]

# 统计粒度可选值：MS PerformanceAdvancedConfig.vue:517-527 granularityData 的 9 档
# （1/5/10/30/60/300/600/1800/3600 秒），逐项照抄。单位秒（本仓采样桶是秒桶）。
GRANULARITIES = (1, 5, 10, 30, 60, 300, 600, 1800, 3600)

# 节点资源策略：MS PerformancePressureConfig.vue:207-214 的 auto/specify/custom 三档。
RESOURCE_STRATEGIES = ("auto", "specify", "custom")
ResourceStrategy = Literal["auto", "specify", "custom"]

# CSV 共享模式：MS PerformanceAdvancedConfig.vue:201-207 的 shareMode.all/group/thread。
CSV_SHARE_MODES = ("all", "group", "thread")
CsvShareMode = Literal["all", "group", "thread"]

# 迭代次数上限：MS PerformancePressureConfig.vue:147 `:max="9999999"`。
ITERATIONS_MAX = 9_999_999
# RPS 上限：MS PerformancePressureConfig.vue:202 `:max="99999"`。
RPS_LIMIT_MAX = 99_999
# 自动停止延迟上限：MS PerformancePressureConfig.vue:33 `:max="9999"`（单位秒）。
AUTOSTOP_DELAY_MAX = 9_999
# 单用例负载线程组数量上限：沿用 jmx_schemas.JmxPreview.thread_groups max_length=50。
LOAD_GROUPS_MAX = 50


class LoadGroupIn(BaseModel):
    """一个线程组的压力配置（MS PerformancePressureConfig 单组卡片字段）。

    mode=DURATION 时按 duration_seconds 窗口跑（ramp_seconds 必须 ≤ duration_seconds，
    与既有 perf 口径一致）；mode=ITERATION 时按 iterations 轮迭代跑，duration_seconds
    仍是引擎的安全窗口上限（它同时决定报告秒桶铺设长度，不参与迭代数计算）。
    rps_limit 只在 rps_limit_enable=true 时生效（组级总请求速率上限）。
    """

    name: str = Field(default="线程组", min_length=1, max_length=255)
    threads: int = Field(default=10, ge=1, le=200)
    mode: RunMode = "DURATION"
    duration_seconds: int = Field(default=5, ge=1, le=60)
    ramp_seconds: float = Field(default=0, ge=0, le=60)
    step_seconds: float = Field(default=0, ge=0, le=60)
    iterations: int | None = Field(default=None, ge=1, le=ITERATIONS_MAX)
    iterate_ramp_up_seconds: float = Field(default=0, ge=0, le=60)
    rps_limit_enable: bool = False
    rps_limit: int | None = Field(default=None, ge=1, le=RPS_LIMIT_MAX)
    on_sample_error: OnSampleError = "continue"

    @model_validator(mode="after")
    def _rules(self) -> LoadGroupIn:
        if self.mode == "DURATION" and self.ramp_seconds > self.duration_seconds:
            raise ValueError("爬坡秒数不能大于持续时间")
        if self.mode == "ITERATION" and self.iterations is None:
            raise ValueError("ITERATION 模式必须填迭代次数")
        if self.mode == "ITERATION" and self.iterate_ramp_up_seconds > self.duration_seconds:
            raise ValueError("迭代爬坡秒数不能大于持续时间")
        if self.rps_limit_enable and self.rps_limit is None:
            raise ValueError("开启 RPS 限额必须填 rps_limit")
        return self


class LoadNodeIn(BaseModel):
    """节点比例表的一行（MS custom 策略的 maxConcurrency / ratio 两列 + 节点 IP）。"""

    ip: str = Field(min_length=1, max_length=64)
    max_concurrency: int | None = Field(default=None, ge=1, le=200)
    ratio: float = Field(default=0, ge=0, le=1)


class LoadConfigIn(BaseModel):
    """负载配置（压力页签）：全局选项 + 线程组数组。

    资源池字段如实保存：本仓没有资源池/节点数据源（services 文件头：进程内协程执行），
    所以 resource_pool_id / resource_strategy / nodes 只做配置记录与报告快照展示，
    执行仍在本进程；报告里资源池段如实说「未采集」，不画假节点。
    """

    serialize_threadgroups: bool = False
    autostop_threadgroups: bool = False
    reaches_duration: int = Field(default=1, ge=1, le=AUTOSTOP_DELAY_MAX)
    resource_pool_id: str | None = Field(default=None, max_length=36)
    resource_strategy: ResourceStrategy = "auto"
    nodes: list[LoadNodeIn] = Field(default_factory=list, max_length=200)
    groups: list[LoadGroupIn] = Field(default_factory=list, max_length=LOAD_GROUPS_MAX)


class DomainBindIn(BaseModel):
    domain: str = Field(min_length=1, max_length=255)
    ip: str = Field(min_length=1, max_length=64)
    enable: bool = True


class CsvConfigIn(BaseModel):
    """CSV 数据集高级选项（MS PerformanceAdvancedConfig.vue:171-211 五列）。"""

    csv_split: bool = False
    csv_has_header: bool = True
    recycle: bool = True
    stop_thread: bool = False
    share_mode: CsvShareMode = "thread"


class KeyValueIn(BaseModel):
    """params / properties / system_properties 共用的一行（MS name/value/enable）。"""

    name: str = Field(min_length=1, max_length=255)
    value: str = Field(default="", max_length=4000)
    enable: bool = True


class MonitorMetricIn(BaseModel):
    """监控器的一条 PromQL 指标模板（MS MonitorKeyValue）。"""

    label: str = Field(min_length=1, max_length=255)
    promql: str = Field(default="", max_length=4000)


class MonitorIn(BaseModel):
    """监控器（MS EditMonitor：名称 / IP / Port / 描述 + 指标模板）。"""

    name: str = Field(min_length=1, max_length=255)
    ip: str = Field(min_length=1, max_length=255)
    port: int = Field(ge=1, le=65535)
    description: str = Field(default="", max_length=500)
    metrics: list[MonitorMetricIn] = Field(default_factory=list, max_length=50)


class AdvancedConfigIn(BaseModel):
    """高级配置（高级页签）。执行侧真正生效的字段：connect/response 超时、统计粒度、
    自定义响应码、DNS 绑定、CSV 选项、params（变量表）。properties/system_properties/
    cache_script 只保存与导出——本引擎不跑 JMeter JVM，没有属性注入与脚本缓存这一层，
    报告配置页签会如实标注，不假装生效。
    """

    connect_timeout_ms: int | None = Field(default=None, ge=0, le=120000)
    response_timeout_ms: int | None = Field(default=None, ge=0, le=120000)
    # 统计粒度（秒）：只认 MS 的 9 档；None = 默认 1 秒（既有口径）。
    granularity: int | None = None
    custom_http_codes: list[int] = Field(default_factory=list, max_length=100)
    cache_script: bool = False
    domain_bind: list[DomainBindIn] = Field(default_factory=list, max_length=200)
    csv_configs: dict[str, CsvConfigIn] = Field(default_factory=dict)
    params: list[KeyValueIn] = Field(default_factory=list, max_length=200)
    properties: list[KeyValueIn] = Field(default_factory=list, max_length=200)
    system_properties: list[KeyValueIn] = Field(default_factory=list, max_length=200)
    monitors: list[MonitorIn] = Field(default_factory=list, max_length=100)

    @field_validator("granularity")
    @classmethod
    def _granularity(cls, v: int | None) -> int | None:
        if v is not None and v not in GRANULARITIES:
            raise ValueError("统计粒度只支持：" + "/".join(str(x) for x in GRANULARITIES))
        return v

    @field_validator("custom_http_codes")
    @classmethod
    def _codes(cls, v: list[int]) -> list[int]:
        for c in v:
            if c < 100 or c > 599:
                raise ValueError("自定义响应码必须是 100..599 的整数")
        if len(set(v)) != len(v):
            raise ValueError("自定义响应码不能重复")
        return v

    @model_validator(mode="after")
    def _unique_names(self) -> AdvancedConfigIn:
        # MS 的 validConfig（PerformanceAdvancedConfig.vue:662-692）逐表拒绝重名/空值：
        # 同名两行会让执行期变量/绑定取谁变成不确定。
        for label, rows in (("DNS 域名绑定", self.domain_bind), ("参数", self.params),
                            ("JMeter 属性", self.properties), ("系统属性", self.system_properties)):
            names = [r.domain if label.startswith("DNS") else r.name for r in rows]
            if len(names) != len(set(names)):
                raise ValueError(label + "不能重名")
        monitor_names = [m.name for m in self.monitors]
        if len(monitor_names) != len(set(monitor_names)):
            raise ValueError("监控器名称不能重复")
        return self


class PerfCaseCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    method: str = Field(min_length=2, max_length=10)
    url: str = Field(min_length=1, max_length=2000)
    headers: list[Pair] = Field(default_factory=list)
    body: RequestBody = RequestBody()
    assertions: list[Assertion] = Field(default_factory=list)
    concurrency: int = Field(default=10, ge=1, le=200)
    duration_seconds: int = Field(default=5, ge=1, le=60)
    ramp_up_seconds: float = Field(default=0, ge=0, le=60)
    think_time_seconds: float = Field(default=0, ge=0, le=60)
    timeout_ms: int = Field(default=10000, ge=1, le=120000)
    # 失败样本策略（词表 jmx_schemas.ON_SAMPLE_ERRORS，五值；默认 continue）。
    # 只有 source=request 的用例真正读它执行；jmx/scenario 用快照里的组级策略（models.py 口径）。
    on_sample_error: OnSampleError = "continue"
    # 0129：压力配置 / 高级配置（可选；不传 = 走上面既有单组字段与引擎默认）。
    load_config: LoadConfigIn | None = None
    advanced_config: AdvancedConfigIn | None = None
    env_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    description: str | None = None
    project_public: bool = True
    version_id: str | None = None  # D295：不传则落到项目最新版本

    @field_validator("method")
    @classmethod
    def _m(cls, v: str) -> str:
        if v.upper() not in {"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"}:
            raise ValueError("method 必须是 HTTP 方法")
        return v.upper()

    @field_validator("headers")
    @classmethod
    def _h(cls, v: list[Pair]) -> list[Pair]:
        return check_pairs(v)

    @model_validator(mode="after")
    def _ramp(self) -> PerfCaseCreateIn:
        if self.ramp_up_seconds > self.duration_seconds:
            raise ValueError("爬坡秒数不能大于持续时间")
        return self


class PerfCaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    method: str | None = None
    url: str | None = Field(default=None, min_length=1, max_length=2000)
    headers: list[Pair] | None = None
    body: RequestBody | None = None
    assertions: list[Assertion] | None = None
    concurrency: int | None = Field(default=None, ge=1, le=200)
    duration_seconds: int | None = Field(default=None, ge=1, le=60)
    ramp_up_seconds: float | None = Field(default=None, ge=0, le=60)
    think_time_seconds: float | None = Field(default=None, ge=0, le=60)
    timeout_ms: int | None = Field(default=None, ge=1, le=120000)
    # None = 不改。不需要 *_set 声明位：词表里没有 null 这个值，"改回默认"就显式传
    # "continue"，与"不改"（不传/null）天然可区分——给一个永远用不上的清空位只会撒谎。
    on_sample_error: OnSampleError | None = None
    # 0129：三态（*_set=true 才认，含 null=清空）；不传 = 不改。
    load_config: LoadConfigIn | None = None
    load_config_set: bool = False
    advanced_config: AdvancedConfigIn | None = None
    advanced_config_set: bool = False
    env_id: str | None = None
    env_id_set: bool = False        # true 才认 env_id（含 null=清空）
    tags: list[str] | None = None   # None=不改；[]=清空
    description: str | None = None
    description_set: bool = False
    project_public: bool | None = None
    version_id: str | None = None   # D295：版本三态（version_set=true 才认，含 null=清空）
    version_set: bool = False

    @field_validator("headers")
    @classmethod
    def _h(cls, v: list[Pair] | None) -> list[Pair] | None:
        return None if v is None else check_pairs(v)

    @model_validator(mode="after")
    def _ramp(self) -> PerfCaseUpdateIn:
        if self.ramp_up_seconds is not None and self.duration_seconds is not None \
                and self.ramp_up_seconds > self.duration_seconds:
            raise ValueError("爬坡秒数不能大于持续时间")
        return self


class PerfCaseOut(BaseModel):
    id: str
    project_id: str
    name: str
    method: str
    url: str
    headers: list[Pair] = []
    body: dict[str, Any] = {}
    assertions: list[dict[str, Any]] = []
    concurrency: int = 10
    duration_seconds: int = 5
    ramp_up_seconds: float = 0
    think_time_seconds: float = 0
    timeout_ms: int = 10000
    on_sample_error: str = "continue"
    env_id: str | None = None
    env_name: str | None = None
    tags: list[str] = []
    description: str | None = None
    status: str = "normal"
    project_public: bool = True
    created_by: str | None = None
    created_by_name: str | None = None
    version_id: str | None = None
    version_name: str | None = None
    updated_at: str | None = None
    last_run_id: str | None = None
    last_run_status: str | None = None
    last_run_at: str | None = None
    # F-16 列表「报告数」列。**三态，不是 int**：
    #   > 0 —— 有报告，数字是 perf_run 的真行数；
    #   0   —— 查过，确实一份都没有（合法的零，不是缺数据；画 `0`）；
    #   None —— 这一份读面没算过它，含两种情形：
    #           ① 调用方缺 `performance:report:read`（列表门是 `performance:case:read`，
    #              两枚位可以一个有一个无，见 services.perf_case_list 的 match_perm 分支）；
    #           ② 调用方不是列表端点 —— perf_case_get / create / update / copy / convert
    #              等复用 `_case_out` 的读面都不填这一项。
    # 缺权限**不许**塌成 0：那是把「看不见」说成「没有」，正是三态口径禁止的混淆
    # （CLAUDE.md「拿不到总数不画数字」）；前端按 null 画 NO_DATA、按 0 画 0。
    run_count: int | None = None
    # 0095 场景化一族（G07/G08）：source 决定负载形状由谁定义；source != request 时
    # 上面的 method/url/headers/body 是占位快照，前端不许当"请求内容"展示（models.py 同口径）。
    source: str = "request"
    jmx_file_id: str | None = None
    thread_groups: list[dict[str, Any]] = []
    csv_files: list[dict[str, Any]] = []
    source_scenario_id: str | None = None
    # 0129：负载配置 / 高级配置原样 JSON（NULL = 存量没配过）。前端编辑弹窗读它回填。
    load_config: dict[str, Any] | None = None
    advanced_config: dict[str, Any] | None = None
    # 0129：列表排序位（0 = 未排过）。
    sort: int = 0
    # D601（台账 gap-E :76）：关注两枚。followed 是**现查**的（真相在 perf_case_follower
    # 表里这一行在不在，无冗余列），所以它是按读端 user_id 算的——同一行换人看翻 False。
    # 默认 False：create/update/copy/convert/restore 这些复用 _case_out 的写侧读面不查关注
    # （它们不是「这一页要不要画星」的场景），保持缺省不编造。follower_count 只有详情
    # （perf_case_get）填：列表行只带 followed 不带总数（plans.tsx:212 同款取舍），
    # 详情的关注回执要可验证，故与 PlanDetailOut.follower_count 同形。
    followed: bool = False
    follower_count: int | None = None


class PerfCaseFollowIn(BaseModel):
    project_id: str
    case_id: str


class PerfCaseFollowOut(BaseModel):
    following: bool
    follower_count: int = 0


class PerfCaseChangeListIn(BaseModel):
    project_id: str
    case_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class PerfCaseChangeOut(BaseModel):
    """一行变更流水（`object_change` 表，append-only；D601 复用，台账 :76）。

    `changes` 是 [{field, from, to}] 字段级前后值，口径与功能用例/缺陷时间线（D344）
    逐字同源；`actor_name` 现查（流水表只存 actor_id，名字不是不可变事实）。
    """

    id: str
    seq: int
    action: str
    entry: str
    actor_id: str | None = None
    actor_name: str | None = None
    ts: str | None = None
    changes: list[dict[str, Any]] | None = None


class PerfCaseChangeListOut(BaseModel):
    items: list[PerfCaseChangeOut] = Field(default_factory=list)
    total: int = 0


class PerfCaseListIn(BaseModel):
    project_id: str
    recycled: bool = False
    cursor: str | None = None
    # current（对齐 D47-b 步 5a，adb_test/schemas.py AdbCaseListIn 同口径）：页码分页入口，
    # MS 页脚的 {current, pageSize, total} 口径。None = 键集/游标路径（形状逐字节不变）；
    # 与 cursor 互斥，两者同时到场在 handler 里 400。前提天然满足：本页的筛选
    # （project/可见性/recycled/version/keyword）本来就全在 SQL WHERE 里，
    # total 与 items 吃同一份条件。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)
    version_id: str | None = None  # D295：按版本筛（None = 全部版本）
    # 快捷搜索：名称 / 请求地址 / 标签三列 OR 包含（与接口页同一口径：人找用例时敲的是
    # 名字或 url 片段，没人按并发数或超时去搜）。全空白 = 不过滤。
    keyword: str | None = Field(default=None, max_length=200)
    # D600：用例列表筛选下推（台账 2026-12-15-gap-E-perf-report.md:71「用例列表筛选项补全」）。
    # 三个新轴（创建人 / 更新时间区间 / 环境）全部下推 SQL，与 keyword/version 同一张 SELECT——
    # 筛选与分页落在一处，页脚 total 就是「当前筛选条件下的真数」（core/errors.py:222 页码模式
    # 必数）。口径照抄 PerfRunListIn（同文件 :372）：created_by 是用户 id（不是用户名，列表行
    # 本来就带 created_by）；since/until 是 [since, until) 半开区间，用 ISO 串传，解析失败由
    # pydantic 挡成 422，不在服务层再写一份日期解析。
    created_by: str | None = None
    since: datetime | None = None
    until: datetime | None = None
    # 环境筛选：env_id 精确匹配（PerfCase.env_id 有索引，models.py:46）。None = 不筛。
    # 不做「未配环境」这一档：NULL 是「没填环境」不是可选筛选值，塞进任何一档都是编造
    # （同 PerfRunListIn.trigger_source 对 NULL 的口径）。
    env_id: str | None = None


class PerfCaseGetIn(BaseModel):
    project_id: str
    case_id: str


class PerfCaseDeleteIn(BaseModel):
    project_id: str
    case_id: str


class PerfCaseRunIn(BaseModel):
    project_id: str
    case_id: str


class PerfCaseCopyIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)


# —— D365：接口/场景一键转压测 ——
class PerfCaseConvertIn(BaseModel):
    """从一条接口用例或一个场景转出一个性能用例（请求形态搬过来，负载参数走默认）。

    只搬「能 1:1 落进 PerfCase 的请求面」：method/url/headers/body/timeout_ms。
    源请求里性能域没有槽位的（params/auth/assertions/提取器/数据集）与场景图里被
    跳过的那些，全部进 `discarded` 如实回显——不静默丢、不假装搬全了。
    """

    project_id: str
    source_type: Literal["api_case", "scenario"]
    source_id: str
    # 副本名缺省＝源名＋「（压测）」；显式传则用传进来的。
    name: str | None = Field(default=None, min_length=1, max_length=200)


class ConvertDiscard(BaseModel):
    """丢弃清单里的一条：哪个字段没搬、为什么（性能域没槽位 / 场景图多步只取首请求）。"""

    field: str
    reason: str


class PerfCaseConvertOut(BaseModel):
    """转出结果：新建的性能用例 + 源对象 + 如实丢弃清单（调用方一眼看清代价）。"""

    perf_case: PerfCaseOut
    source: dict[str, Any]          # {kind, id, name}
    discarded: list[ConvertDiscard] = []


class PerfRunDeleteIn(BaseModel):
    project_id: str
    run_id: str


class PerfRunStopIn(BaseModel):
    """D590 运行中停止：按 run_id 请求一次正在执行的压测收口。

    mode 词表沿用失败样本策略的停法（jmx_schemas.ON_SAMPLE_ERRORS 的 stoptest/stoptestnow）：
    stoptest = 优雅停（在途请求照常记录）；stoptestnow = 立即停（置位后完成的在途结果
    不进报表）。默认 stoptest——停止指令的默认语义是「别再发新请求」，不是「把在途的
    也作废」；立即停是显式选择。
    """

    project_id: str
    run_id: str
    mode: Literal["stoptest", "stoptestnow"] = "stoptest"


class PerfRunStopOut(BaseModel):
    """停止受理回执。ok 只表示「旗标已写」；执行侧在下一个轮询点（≤0.5s）收口，
    最终状态（含在途请求的真实记录）以 run 详情为准——这里不预支结论。"""

    ok: bool = True
    run_id: str
    mode: str


class PerfCaseRunOut(BaseModel):
    """异步执行受理回执（W1 异步化）：点「运行」即返回，指标由前端轮询报告读取。

    与 scenario 单跑同款——POST /performance-cases/{id}/run 只表示「已受理/已入队」，
    status 是受理态（queued=已入队等待执行 / inline=inline 模式下已就地执行完），
    **不是**最终结论（passed/failed/error）。最终指标与采样一律走 GET /performance-reports/{run_id}。
    """

    run_id: str
    status: str


class PerfSampleOut(BaseModel):
    id: str
    run_id: str
    second: int
    requests: int
    success: int
    failed: int
    error: int
    rps: float
    avg_ms: float
    # 0129 采样器维度（存量 run 为 NULL = 当时没采该维度，不画 0）。
    p90_ms: float | None = None
    response_bytes: int | None = None
    active_threads: int | None = None


class PerfRunOut(BaseModel):
    id: str
    project_id: str
    case_id: str
    case_name: str
    # D593：报告自有名称。NULL = 没改过名（前端显示 case_name）。
    name: str | None = None
    status: str
    total_requests: int
    success: int
    failed: int
    error: int
    passed: int = 0     # 成功请求数（与 success 同值，出参别名，对齐「passed/failed/error」词表）
    avg_ms: float
    min_ms: float
    max_ms: float
    p50_ms: float
    p90_ms: float
    p95_ms: float
    p99_ms: float
    rps: float
    error_rate: float
    duration_seconds: int
    actual_seconds: float
    concurrency: int
    env_id: str | None = None
    error_message: str | None = None
    created_by: str | None = None
    created_at: str | None = None
    # D604：起止时刻（0121 迁移）。NULL = 加列前跑的，推不出来 —— 前端画哨兵，
    # 不拿 created_at 兜底（那是排队时刻，含排队时长，与真开跑时刻不是一回事）。
    started_at: str | None = None
    ended_at: str | None = None
    # D593 前置：触发方式 manual/schedule。NULL = 触发方式未知（0122 加列前跑的），
    # 前端画哨兵不猜——「定时跑的报告」与「人手点的报告」在排查时是两条路。
    trigger_source: str | None = None
    # 0134：执行时的用例版本快照（0154 迁移加列）。NULL = 存量 run 当时没记过，
    # 不冒充某个版本；version_name 是列表/详情补的人话（查不到或 NULL → None）。
    version_id: str | None = None
    version_name: str | None = None
    samples: list[PerfSampleOut] = []


class PerfRunGetIn(BaseModel):
    project_id: str
    run_id: str


class PerfReportRenameIn(BaseModel):
    """D593 报告改名入参：name ≤255，空串 = 清除自有名（回落 case_name）。"""

    project_id: str
    run_id: str
    name: str = Field(max_length=255)


class PerfRunListIn(BaseModel):
    project_id: str
    case_id: str | None = None
    # D602：报告列表筛选下推服务端（台账 2026-12-15-gap-E-perf-report.md:129）。原先前端
    # 一次拉全量再客户端过滤，报告一多就是「先全搬回来再扔」；筛选条件下推后，分页与
    # 筛选在同一张 SQL 上，口径也只剩一处。created_by 是用户 id（不是用户名——列表行
    # 本来就带 created_by，前端拿它比对即可）；since/until 是 [since, until) 半开区间，
    # 用 ISO 串传，解析失败由 pydantic 挡成 422，不在服务层再写一份日期解析。
    created_by: str | None = None
    since: datetime | None = None
    until: datetime | None = None
    # D593 前置：触发方式筛选（MS 报告列表六项筛选里的「触发方式」）。只认 manual/schedule
    # 两个值；别的一律 422 不在服务层静默当没传——「筛了个不存在的值却返回全部」是
    # 最容易被当成「筛选没生效」的假象。NULL（加列前跑的）不参与这两个值的筛选，
    # 因为把它们塞进 manual 或 schedule 任何一档都是编造；要单独看未知那一档得另给值，
    # 本批不做（MS 也没这个档位）。
    trigger_source: str | None = None
    # 0134：按报告版本筛（version_id 精确匹配；存量 NULL 行不参与版本筛选）。
    version_id: str | None = None
    # D602b：要不要在键集分页里一并回 total。默认 False —— 键集路径原本刻意不数
    # （core/errors.paginate_page:217「键集路径维持不数」），因为数一次就多一条
    # COUNT(*)；但本页要在页脚说「共 N 条」，而筛选改成服务端做之后前端手里
    # 只剩当页的行，自己数出来的「共 N 条」就是**当页条数**冒充总数——那是假数字。
    # 所以由调用方显式要，不默认给：不需要的列表页维持零 COUNT。
    with_total: bool = False
    # D604：排序下推。sort_field 缺省 = 沿用既有默认序（id 升序），前端不传就逐字不变；
    # 给了 field 必须同时给合法 order，非法值由服务层挡 422（白名单见 services.PERF_RUN_SORTS）。
    # **order 不是自由串**：只认 antd sorter 的 ascend/descend 两值，避免再造一套方向词表。
    sort_field: str | None = None
    sort_order: str = "ascend"
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class PerfReportExportOut(BaseModel):
    """D591：单份性能报告导出的 JSON 载体（content 是自包含 HTML 文本，前端落地为 .html 文件）。

    为什么不是 FileResponse：本仓所有端点都经 @service 注册表（权限矩阵/审计/OpenAPI
    同一张网），raw 路由会漏一张；plan_report_export（D230）与 defect_export 的 CSV 文本
    载体是同一条先例。media_type 由后端给死（text/html; charset=utf-8）：前端只负责
    Blob 落地，不猜类型。sample_count 是**本次实际导出的逐秒采样桶数**（含空桶）。
    """

    filename: str
    media_type: str
    content: str
    sample_count: int


class OkOut(BaseModel):
    ok: bool = True


# ── 0129：列表拖拽排序 / 版本历史 / 报告批量删除与文件导出 ──
class PerfCaseVersionOut(BaseModel):
    id: str
    case_id: str
    version_no: int
    created_at: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    snapshot: dict[str, Any] = {}


class PerfCaseVersionListIn(BaseModel):
    project_id: str
    case_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=50, ge=1, le=200)


class PerfCaseVersionListOut(BaseModel):
    items: list[PerfCaseVersionOut] = Field(default_factory=list)
    total: int = 0


class PerfCaseVersionGetIn(BaseModel):
    project_id: str
    case_id: str
    version_no: int = Field(ge=1)


class PerfCaseVersionDeleteIn(BaseModel):
    project_id: str
    case_id: str
    version_no: int = Field(ge=1)


class PerfCaseSyncScenarioIn(BaseModel):
    project_id: str
    case_id: str


class PerfReportBatchDeleteIn(BaseModel):
    project_id: str
    run_ids: list[str] = Field(min_length=1, max_length=200)

    @field_validator("run_ids")
    @classmethod
    def _uniq(cls, v: list[str]) -> list[str]:
        if len(set(v)) != len(v):
            raise ValueError("run_ids 不能重复")
        return v


class PerfReportBatchDeleteOut(BaseModel):
    deleted: int = 0
    missing: list[str] = Field(default_factory=list)


class PerfFileOut(BaseModel):
    """文本/二进制文件导出载体（本仓端点都在 @service 网内，不走 raw FileResponse）。"""

    filename: str
    media_type: str
    content: str
    content_b64: str | None = None
