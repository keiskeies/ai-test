"""JMX 导入的线格式模型（G07 / 计划 D5、6.4）。

**预览与落库同一份解析结果**：`perf_case_import_preview` 返回 `JmxPreview`，
`perf_case_import_commit` 原样接收同一结构（前端把预览响应整体回传）并把它序列化进
`perf_case.thread_groups`——预览里看到的线程组/采样器就是落库与执行读的，没有第二套
解析、没有第二次翻译。唯一的合法变形是 `load_overrides`（用户在压力页签显式改并发/
时长/爬坡，等价 MS 的压力配置页），覆盖在 commit 内写回后才落库，改了什么预览里可见。

上限口径（业主纪律：数字必须有出处，没实测就写未实测）：
- `JMX_MAX_BYTES = 2MB`：与 `api_test/import_services._FETCH_MAX_BYTES`（外部导入内容
  2MB 上限）同口径——JMX 与 OpenAPI/Postman 文档同属"外部喂进来的描述文件"，一类东西
  一把尺。filelib 的 50MB 是全库落盘口径，不拿来当解析口径。
- `JMX_MAX_NODES = 2000`：预览清单与节点数线性相关（每节点一条判定），推导口径：预览
  JSON 与请求体都按 ~200B/节点估，2000 节点 ≈ 400KB 级，与本页其它 POST 体同量级。
  MS 真实 JMX 样本的节点规模未实测，此为推导值不是测量值。
- `CSV_MAX_BYTES = 1MB / 件`：执行期整个数据集驻留内存（asyncio 引擎不流式读行），
  1MB ≈ 2 万行级，对 200 并发 × 60s 的窗口是充裕上界；同是推导口径，未实测。
- `THREADS_MAX = 200` / `DURATION_MAX_SECONDS = 60`：沿用本仓既有执行口径
  `performance/schemas.py` 的 concurrency 1..200、duration 1..60（单进程 asyncio
  协程池），JMX 线程组不许超过单请求形态已经承诺的引擎能力。
- `CSV_FILES_MAX = 50`：MS v2.10 源码
  `performance-test/frontend/src/business/test/components/PerformanceBasicConfig.vue:169`
  `fileNumLimit: 50`（场景配置页资源文件件数上限）。已查证，这是 MS 的真实上限。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

JMX_MAX_BYTES = 2 * 1024 * 1024
JMX_MAX_NODES = 2000
CSV_MAX_BYTES = 1024 * 1024
THREADS_MAX = 200
DURATION_MAX_SECONDS = 60
CSV_FILES_MAX = 50
# 失败样本明细的存储上限：perf_run_sample 是按秒桶的表（唯一键 run_id+second），
# 没有逐采样器列；本轮禁改表，所以明细走 perf_run.error_message（Text），条数设上限
# 防 Text 无限膨胀。50 条 = 够定位最常见的集中故障，又不至于塞爆详情接口。
FAILURE_DETAIL_MAX = 50

Verdict = Literal["supported", "ignored", "rejected"]

# `ThreadGroup.on_sample_error` 的五值词表（唯一定义点；models.py 列注释、schemas.py、
# executor_map.py、前端下拉都以这一处为准）。词表与 JMeter 线程组 UI 逐字一致，MeterSphere
# v2.10（GPLv3，仅核对语义未抄代码）的下拉默认同样是 continue——没有第六值。
# 五值语义与两条执行路径的行为差异见 executor_map.py 的 worker 循环注释。
ON_SAMPLE_ERRORS = ("continue", "startnextloop", "stopthread", "stoptest", "stoptestnow")
OnSampleError = Literal["continue", "startnextloop", "stopthread", "stoptest", "stoptestnow"]


class JmxNode(BaseModel):
    """一条节点判定：JMX 里每个测试元素都有一条，逐条显示，不许静默丢。

    - supported：映射进了内部模型（maps_to 说明映射到什么）；
    - ignored：不改变流量形状的节点（容器/监听器/会话缓存类），显式忽略并说明为什么
      无害；语义有偏移的忽略项在 reason 里明说偏移（如 CookieManager）。
    - rejected：映射不了且会影响流量结论的节点——预览仍完整列出，但提交被阻断，
      用户改 JMX（或走覆盖）后重试。
    结构性包装标签（hashTree/stringProp/boolProp 等）不是测试元素，不在清单里，
    理由见 jmx.py 模块头。
    """

    tag: str                      # XML 标签（JMeter 元素类名）
    testclass: str | None = None  # testclass 属性（多数与 tag 同值）
    name: str = ""                # testname 属性（人起的名字）
    verdict: Verdict
    reason: str                   # 为什么映射/忽略/拒绝（中文，逐条给用户看）
    maps_to: str | None = None    # supported 时说明映射去向


class JmxAssertion(BaseModel):
    """映射后的断言，形状与 performance/schemas.Assertion 对齐（执行器直接消费）。"""

    type: str
    path: str | None = None
    expected: Any = None


class JmxSampler(BaseModel):
    name: str
    method: str = "GET"
    url: str = ""
    headers: list[list[str]] = Field(default_factory=list)
    body: dict[str, Any] = Field(default_factory=lambda: {"type": "none", "content": None})
    think_ms: int = 0             # ConstantTimer 映射成的固定思考时间
    assertions: list[JmxAssertion] = Field(default_factory=list)
    variables: list[str] = Field(default_factory=list)  # ${col} 引用的变量名（数据集列校验用）


class JmxThreadGroup(BaseModel):
    """线程组。注意：threads/duration 这里**不设**上限校验——JMX 里 threads=500 是
    合法文件，预览必须原样显示 500（不许悄悄夹到 200），由 commit 在合并
    load_overrides 之后按 THREADS_MAX/DURATION_MAX_SECONDS 校验并给出可操作的报错。
    """

    name: str
    threads: int = Field(ge=1)
    ramp_seconds: float = Field(ge=0)
    loops: int = -1               # -1 = 无限循环（JMeter continue_forever 语义）
    duration_seconds: int = Field(ge=1)
    # 组级失败样本策略：随 thread_groups 快照走（models.py 纪律——jmx/scenario 形态
    # 执行读快照里的这一项，不读 perf_case.on_sample_error 列）。词表见上方 ON_SAMPLE_ERRORS。
    on_sample_error: OnSampleError = "continue"
    # 0129 压力配置（老快照缺键落到默认，执行行为不变）：运行模式/迭代次数/阶梯爬坡/
    # 迭代爬坡/RPS 限额。mode=ITERATION 时 iterations 为每 worker 轮数。
    mode: Literal["DURATION", "ITERATION"] = "DURATION"
    iterations: int | None = Field(default=None, ge=1, le=9999999)
    step_seconds: float = Field(default=0, ge=0, le=60)
    iterate_ramp_up_seconds: float = Field(default=0, ge=0, le=60)
    rps_limit_enable: bool = False
    rps_limit: int | None = Field(default=None, ge=1, le=99999)
    samplers: list[JmxSampler] = Field(default_factory=list, max_length=200)


class JmxCsvDataset(BaseModel):
    """JMX 里的 CSVDataSet 配置。columns 在预览/提交时按 basename 匹配随请求提供的
    CSV 资源文件读首行回填；没提供就留空（提交时若采样器引用了它的列会 409）。"""

    name: str
    filename: str = ""            # JMX 里写的原始路径（可能带目录）
    basename: str = ""            # 匹配上传件用的文件名
    has_header: bool = True       # ignoreFirstLine
    recycle: bool = True          # 读完是否回卷（JMeter 默认 True）
    columns: list[str] = Field(default_factory=list)


class JmxPreview(BaseModel):
    """解析结果 = 预览响应 = commit 的入参（同一模型，同一份数据）。"""

    source_file: str = ""
    thread_groups: list[JmxThreadGroup] = Field(default_factory=list, max_length=50)
    csv_datasets: list[JmxCsvDataset] = Field(default_factory=list, max_length=CSV_FILES_MAX)
    nodes: list[JmxNode] = Field(default_factory=list)
    counts: dict[str, int] = Field(default_factory=dict)  # supported/ignored/rejected 三计数
    has_rejects: bool = False     # true = 存在拒绝节点，前端必须阻断提交


class JmxCsvFileIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    file_id: str = Field(min_length=1, max_length=36)


class ImportPreviewIn(BaseModel):
    project_id: str
    file_id: str = Field(min_length=1, max_length=36)  # filelib 仓库文件 id（JMX 本体）
    csv_files: list[JmxCsvFileIn] = Field(default_factory=list, max_length=CSV_FILES_MAX)

    @field_validator("csv_files")
    @classmethod
    def _uniq(cls, v: list[JmxCsvFileIn]) -> list[JmxCsvFileIn]:
        names = [f.name.lower() for f in v]
        if len(names) != len(set(names)):
            raise ValueError("CSV 资源文件名重复")
        return v


class LoadOverrideIn(BaseModel):
    """压力页签的逐组覆盖（按线程组名匹配；未覆盖字段保持 JMX 原值）。"""

    name: str = Field(min_length=1, max_length=255)
    threads: int | None = Field(default=None, ge=1, le=THREADS_MAX)
    ramp_seconds: float | None = Field(default=None, ge=0)
    duration_seconds: int | None = Field(default=None, ge=1, le=DURATION_MAX_SECONDS)
    # 组级失败样本策略也可覆盖：JMX 里写死 stoptestnow、这一轮只想让它 continue 跑完看
    # 全量失败分布，是改 JMX 之外的正当诉求。与 threads 同口径——None = 不改、保持原值，
    # 所以这一栏**不是**"清空"而是"未覆盖"（词表里没有 null 这个值，见 ON_SAMPLE_ERRORS）。
    on_sample_error: OnSampleError | None = None
    # 0129 压力页签扩展覆盖（None = 不改，保持 JMX/快照原值）
    mode: Literal["DURATION", "ITERATION"] | None = None
    iterations: int | None = Field(default=None, ge=1, le=9999999)
    step_seconds: float | None = Field(default=None, ge=0, le=60)
    iterate_ramp_up_seconds: float | None = Field(default=None, ge=0, le=60)
    rps_limit_enable: bool | None = None
    rps_limit: int | None = Field(default=None, ge=1, le=99999)


class ImportCommitIn(BaseModel):
    """提交：preview 原样回传（前端把预览响应整体带上），线程组可带逐组覆盖。

    `load_overrides` 覆盖后写回 thread_groups 再落库并再校验上限，所以
    "预览（覆盖后）即落库"仍成立——落的就是用户确认过的那份。
    """

    project_id: str
    name: str = Field(min_length=1, max_length=200)
    jmx_file_id: str = Field(min_length=1, max_length=36)
    preview: JmxPreview
    csv_files: list[JmxCsvFileIn] = Field(default_factory=list, max_length=CSV_FILES_MAX)
    load_overrides: list[LoadOverrideIn] = Field(default_factory=list, max_length=50)
    timeout_ms: int = Field(default=10000, ge=1, le=120000)
    env_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    description: str | None = None
    project_public: bool = True
    version_id: str | None = None


class FromScenarioIn(BaseModel):
    """引用接口场景建压测用例（source=scenario，source_scenario_id 落这一条）。"""

    project_id: str
    scenario_id: str = Field(min_length=1, max_length=36)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    threads: int = Field(default=10, ge=1, le=THREADS_MAX)
    duration_seconds: int = Field(default=5, ge=1, le=DURATION_MAX_SECONDS)
    ramp_seconds: float = Field(default=0, ge=0, le=DURATION_MAX_SECONDS)
    think_time_seconds: float = Field(default=0, ge=0, le=60)
    timeout_ms: int = Field(default=10000, ge=1, le=120000)
    # 组级失败样本策略：场景形态只有一个合成线程组，策略落进那份快照（services 建组处）。
    # 词表五值全认——不在这替用户砍成三值（台账 L9 裁定）。
    on_sample_error: OnSampleError = "continue"
    env_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    description: str | None = None
    project_public: bool = True
    version_id: str | None = None

    @model_validator(mode="after")
    def _ramp(self) -> FromScenarioIn:
        if self.ramp_seconds > self.duration_seconds:
            raise ValueError("爬坡秒数不能大于持续时间")
        return self
