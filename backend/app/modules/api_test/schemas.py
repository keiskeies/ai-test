"""api_definition schemas（§7.1 请求对象 S0 子集）。"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# D539：JSONPath 值断言的比较符词表（唯一真值在 shared/assertions.py，前端同源由契约测试钉）。
from app.shared.assertions import ASSERT_COMPARATORS

# 脚本正文长度上限与环境脚本同源（D496）：两处各写一个数，迟早一边改另一边没改。
from app.shared.env_scripts import MAX_CODE_CHARS

# 提取来源词表的唯一真值在这里（D356 从 scenario/engine/handlers.py 搬过来：api_test 与
# scenario 都在 import-linter 的 independence 清单里，横向 import 会把那条契约判破）。
from app.shared.extract import EXTRACT_EXPR_TYPES, EXTRACT_SOURCES

# 键值对词表的唯一权威（D379）：两份 check_pairs 手抄并成这里的一份 + 各端一处宽度声明。
from app.shared.pairs import pair_problems

# D399：用例覆盖层的键集按协议分表登记在 shared/protocol_specs（HTTP 一行与原 OVERLAY_KEYS
# 逐字相同）。schema 层只能拿到「全部协议键的并集」——具体协议在 service 里按定义行判定。
from app.shared.protocol_specs import OVERLAY_KEYS as PROTOCOL_OVERLAY_KEYS

# 变量词法与写侧门的唯一权威在 app/shared/vars.py（§206.4 第 2 项）：这里不再手写第二份
# 形状——`Extractor.var` 与请求子树两处都从那里导，D353 改词法时只有一处可改。
from app.shared.vars import check_placeholders, check_var_name

# 请求键值对宽度按**来源**分区（D382 订正：旧句「一律两元」三处并不同宽）：
# - 接口参数（请求 / 历史快照）可宽到五元 ["k","v","1|0","描述","1|0"]：第四位描述是 D288，
#   第五位启用开关是 D491（只在关掉时才写）。执行层只取前两位、按第五位决定发不发
#   （统一走 app/shared/pairs.py 的 pair_rows；只读名值的口用 pair_kv）。本文件 check_pairs 的
#   allow_meta=True 即这份宽口径。注意 params 与 headers 共用这一条宽校验 ⇒ 带描述的请求头
#   **存得进来**，所以每个发送口都必须走 pair_kv（D490）。
# - 导入只产两元：importers.py 固定 append [str(k), str(v)]（:158/:252/:259），从不造第四位。
# - 环境 vars/headers 曾无宽度门——本卡 D382 在 env/services.py _validate_config 补两元窄
#   口径（app/shared/pairs.py pair_problems(allow_meta=False)），写侧先拦、读侧不再硬解包。
Pair = list[str]


def check_pairs(v: list[Pair]) -> list[Pair]:
    """键值对词表的薄包装：口径在 `app/shared/pairs.py`，这里只做 pydantic 的 raise 转换。

    宽度是 `allow_meta=True`（2 / 4 / 5 元）：接口参数的「必填/描述」两位是 D288 的契约，
    第五位是 D491 的启用开关（只在关掉时才写），执行层 `app/shared/pairs.py` 的 `pair_kv`
    取前两位、`pair_rows` 按第五位决定这一行发不发 ⇒ 宽端都用得着。**函数体不许出现 `len(`**——
    自己判宽度就是第二份词表，那份手抄正是本卡登记的洞（`.tmp/d379_pre/test_d379_pairs_vocab.py`
    的 W1 腿用 AST 钉这一点）。
    """
    for it in v:
        problems = pair_problems(it, allow_meta=True)
        if problems:
            raise ValueError(problems[0])
    return v


def check_placeholders_deep(node: Any, *, where: str, exclude: tuple[str, ...] = ()) -> None:
    """把执行期 `render_deep` 走得到的子树里每个字符串都过一遍写侧门（§206.4 第 1/4 项）。

    范围按「渲染器走得到」算，不按手挑的字段表算：`execution/core.py:115` 对整棵 request
    做渲染，门只挑 url/params/headers/body 的话，断言里写的 `${a-b}` 照样存得进来、跑起来
    照旧原样发出——那条「静默通过」就没被消灭，只是换了个字段活着。

    字典的**键**不进门：`render_deep` 只替换值，键里的 `${…}` 是字面量而不是变量引用。

    `exclude` 摘掉一整枝（D400 用它在 http 上摘 `response`，D496 摘 `scripts`）。摘的理由与
    执行核里那句一样：响应契约是文档面、脚本正文是 Python，两者执行核都在渲染前摘掉，
    而渲染器压根不碰它们——示例正文里粘一段带 `${id}` 的样例 JSON、脚本里写一段
    `"abc"[1:4]`，都不该 422。门与渲染器的范围必须同步收窄，否则门会拦下渲染器
    压根不碰的东西，那是假失败。
    """
    if isinstance(node, str):
        check_placeholders(node, where=where)
    elif isinstance(node, dict):
        for k, v in node.items():
            if k in exclude:
                continue
            check_placeholders_deep(v, where=f"{where}.{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            check_placeholders_deep(v, where=f"{where}[{i}]")


def iso(dt: datetime | None) -> str | None:
    """datetime → 带时区偏移的 ISO；None 透传（adb_test/ui_test/notify 的 iso 同款）。

    补 `+00:00` 而不是裸串：库里存的是 naive UTC，前端拿到裸串只能按本地时区猜，
    列表的「更新时间」就会和审计日志差一个时区（同 §11.6 的「同一时间只有一个画法」）。
    """
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


ASSERTION_TYPES = {"status_code", "json_path_equals", "body_contains", "header_exists", "response_time_lt", "script", "regex", "xpath"}
# body 类型**没有**这里的集合常量：真的闸是下面 `RequestBody.type` 的 Literal。
# 原先这里抄过一份 `{"none","json","text","form"}`，无人 import、且已经和 Literal 对不上
# （缺 xml）——两份手抄迟早漂移，D400 的契约门因此只认 Literal（见 web 的 bodyTypes.contract.test.ts）。


class Assertion(BaseModel):
    type: str
    path: str | None = None          # json_path_equals 用；regex 可选（先取字段再匹配）
    expected: Any = None
    timeout_ms: int | None = None    # response_time_lt 用 / script 单条超时
    code: str | None = None          # script 用：脚本正文（1B §8.5）
    comparator: str | None = None    # D539：json_path_equals 的比较符，缺省 = equals
    # D78 启用开关：缺省 None = 启用（老数据不带这个键必须照旧执行）；只有显式 False 才跳过。
    # exclude_none 落库（case_services）保证 None 不占存储位，缺省语义与历史逐字一致。
    enabled: bool | None = None

    @model_validator(mode="after")
    def _script_needs_code(self) -> Assertion:
        # 字段级 after 校验器对「缺省值」不运行（pydantic v2），script 漏填 code 会静默过关，
        # 所以必须在 model 级判：缺正文要在 422 拦住，而不是跑起来才说「没有脚本」。
        if self.type == "script" and not (self.code and self.code.strip()):
            raise ValueError("script 断言必须填 code 脚本正文")
        return self

    @field_validator("type")
    @classmethod
    def _t(cls, v: str) -> str:
        if v not in ASSERTION_TYPES:
            raise ValueError("断言类型必须是 " + "/".join(sorted(ASSERTION_TYPES)))
        return v

    @field_validator("comparator")
    @classmethod
    def _comparator(cls, v: str | None) -> str | None:
        if v is None:
            return v
        if v not in ASSERT_COMPARATORS:
            raise ValueError("比较符必须是 " + "/".join(ASSERT_COMPARATORS))
        return v


class Extractor(BaseModel):
    """接口用例的声明式提取器（D356）：`{var, expr, from}`，执行期从响应里取变量。

    行形状与场景 extract 步骤的规则逐字相同（`shared/extract.py` 一份实现两侧共用），
    所以「在场景里插一条提取步骤」与「在用例上配提取器」不存在两种写法。

    校验放在存的一边而不是跑的一边，理由与 `Assertion._script_needs_code` 同源：
    变量名写错（`a-b`）的请求存进去，症状是后面每一步拿着空值跑、错报在第三步——
    存的时候 422 一句人话，比跑完再猜便宜得多。
    `from` 用 alias：它是 SQL 保留字，但词表口径（前后端契约测试钉的那份）用的是 `from`，
    不为了 ORM 方便改用户看得见的字段名。
    """

    var: str
    expr: Any = None
    # 缺省 None = last_response（与 extract_value 的口径一致：None/"" 同路）
    from_: str | None = Field(default=None, alias="from")
    # D540：last_response 时的表达式类型（jsonpath / regex / xpath）。
    # 缺省 None 不落存储 = jsonpath（老数据没有这个键，同形）。
    expr_type: str | None = None

    model_config = ConfigDict(populate_by_name=True)

    @field_validator("var")
    @classmethod
    def _var_name(cls, v: str) -> str:
        # 判据不在这里：权威 `_PAT` 的捕获组派生的 `_VAR_NAME_PAT`（vars.py）
        return check_var_name(v, where="提取器变量名")

    @field_validator("from_")
    @classmethod
    def _src(cls, v: str | None) -> str | None:
        if v in (None, ""):
            return v
        if v not in EXTRACT_SOURCES:
            raise ValueError("提取来源必须是 " + "/".join(EXTRACT_SOURCES))
        return v

    @field_validator("expr_type")
    @classmethod
    def _expr_type(cls, v: str | None) -> str | None:
        if v in (None, ""):
            return v
        if v not in EXTRACT_EXPR_TYPES:
            raise ValueError("提取表达式类型必须是 " + "/".join(EXTRACT_EXPR_TYPES))
        return v


class RequestBody(BaseModel):
    # xml 自 D400：执行层早就认 text/raw 两条（execution/core.py 的 bt in ("text","raw")），
    # 但 xml 要的是 Content-Type: application/xml——text 不发 Content-Type，服务端按 JSON
    # 猜就废了。xml 与 text 的差别只有这一条头，所以是两个类型而不是一个「加个头」开关。
    # form-data 自 D489：执行核 `_multipart_fields` 已能发**文本字段**的 multipart。
    # 文件段仍未开（要文件上传控件 + 存储，另一张卡），所以 UI 这一档只有字段表、没有选文件。
    type: Literal["none", "json", "text", "xml", "form", "form-data"] = "none"
    content: str | None = None

    @field_validator("content")
    @classmethod
    def _json_must_parse(cls, v: str | None, info):
        if info.data.get("type") == "json" and v:
            try:
                json.loads(v)
            except json.JSONDecodeError as e:
                raise ValueError("body.type=json 时 content 必须是合法 JSON：" + e.msg) from e
        return v


class RequestAuth(BaseModel):
    """§7.1 auth 子集（1A 只实现 basic/bearer）。

    type 在写入层就收紧：apikey 等未实现值存不进来（422 里看得见可选值），
    比「存得下、跑起来才炸」诚实；执行层 request_auth.py 仍对每个收到的值
    点名拒绝——它同时服务无 schema 的自由 JSON 通道（场景 http_direct）。
    type 必填（无缺省）：{"config": {...}} 漏 type 若默认 none 会静默吞掉 config。
    """

    type: Literal["none", "basic", "bearer"]
    config: dict[str, Any] = {}


class Timeouts(BaseModel):
    """D397 环境级拆分的请求侧对偶：连接超时与响应超时分开。

    这一档之前**只存在于执行层**——`execution/core.py:_build_kwargs` 读 `req["timeouts"]`，
    但本模型没这个字段，于是 pydantic 把客户端发来的 `timeouts` 当额外键静默丢掉：
    「字段能发、能跑、存不下」。补在模型上才让那条已存在的执行路径真正可用。
    两个值必须同时给（执行层的判定就是 `and`），半个超时不如没有。
    """

    connect_ms: int = Field(ge=1, le=120000)
    response_ms: int = Field(ge=1, le=120000)


class ResponseExample(BaseModel):
    """某个状态码下的响应示例（D400 的「响应内容」）。

    与 Mock 期望（mock_expectation）不是一回事，别混：那份是「按条件返回什么」的可执行
    配置，会被 mock 服务真读；这一份是**契约文档**——写清楚这个状态码意味着什么、正文长
    什么样，供文档视图与写断言时参考。两者存两张表、各有各的读侧。
    """

    status: int = Field(ge=100, le=599)
    headers: list[Pair] = []
    body: str | None = None
    description: str | None = Field(default=None, max_length=500)

    @field_validator("headers", mode="after")
    @classmethod
    def _headers(cls, v: list[Pair]) -> list[Pair]:
        return check_pairs(v)


class ResponseContract(BaseModel):
    """接口声明的响应契约（D400）。挂在 request.response 下。

    后端不消费它（响应由服务端决定），但**必须在模型上声明**：pydantic 默认丢未声明键，
    只在前端加这个编辑器 = 用户填完点保存、内容静默消失。
    """

    headers: list[Pair] = []
    examples: list[ResponseExample] = []

    @field_validator("headers", mode="after")
    @classmethod
    def _headers(cls, v: list[Pair]) -> list[Pair]:
        return check_pairs(v)


class SqlOp(BaseModel):
    """请求级前置/后置 SQL 操作（D503，对齐 MS 前置/后置操作的 JDBC 处理器）。

    数据源是**环境的**数据源（env.databases 的 id），不是请求自带连接串——凭据仍然只存
    在环境里，请求只引用 id；执行核本身不碰 DB 配置，由调用方把环境 databases 递进来。
    `variable_names` / `result_variable` 与 MS 同形状：前者取首行按列名逐个写回变量，
    后者把行集整体以 JSON 文本落到一个变量。
    """

    data_source: str = Field(min_length=1, max_length=128)
    sql: str = Field(min_length=1, max_length=200_000)
    params: dict[str, Any] = {}
    commit: bool = True
    max_rows: int = Field(default=1000, ge=1, le=100000)
    timeout_ms: int = Field(default=10000, ge=1, le=600000)
    result_variable: str | None = Field(default=None, max_length=128)
    variable_names: list[str] = []


class RequestScriptOne(BaseModel):
    """请求级单段脚本（D496）：**只收内联正文**，形状与环境脚本同词表。

    `script_id` 是为「点名拒绝」才声明的：不声明的话 pydantic 静默丢掉这个键，用户勾了
    一条公共脚本、执行核（纯引擎无 DB）解析不了，于是**一个字都不跑**——正是 D378 登记的
    「填了、被丢掉、结果照报成功」。存的时候 422 比跑的时候静默诚实。
    """

    enabled: bool = False
    code: str = ""
    language: str = "python"
    script_id: str | None = None

    @model_validator(mode="after")
    def _inline_python_only(self) -> RequestScriptOne:
        if self.language != "python":
            raise ValueError("请求级脚本语言只支持 python（沙箱就是 CPython）")
        if isinstance(self.script_id, str) and self.script_id.strip():
            raise ValueError("请求级脚本不支持公共脚本引用（script_id）：执行核不碰 DB，"
                             "引用解析不了就是「勾了却不跑」，请把正文直接写进脚本框")
        if self.enabled and not self.code.strip():
            raise ValueError("请求级脚本启用时需正文：脚本框里一个字都没有")
        if len(self.code) > MAX_CODE_CHARS:
            raise ValueError("脚本正文超过 " + str(MAX_CODE_CHARS) + " 字符上限（当前 "
                             + str(len(self.code)) + "）")
        return self


class RequestScripts(BaseModel):
    """请求级前置/后置操作里「脚本」这一档（D496，对齐 MS 的 pane-preOperate/postOperate）。

    词表与环境脚本同一个 `{setup, teardown}`：同一语义只存一种形状，归一化与护栏
    （`app/shared/env_scripts`）才能共用一份。环境侧多出来的引用位这里刻意不开，见
    `RequestScriptOne`。
    """

    setup: RequestScriptOne = RequestScriptOne()
    teardown: RequestScriptOne = RequestScriptOne()


class RequestObject(BaseModel):
    """§7.1 请求对象（S0：执行在 1A，存储与校验在 S0）。"""

    method: Literal["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]
    url: str = Field(min_length=1, max_length=2000)
    params: list[Pair] = []
    headers: list[Pair] = []
    # D400：REST 路径参数（`/order/{id}` 里的 id）。词表与 params 同宽（必填/描述有文档价值）。
    # 执行层真消费：`execution/core._expand_path` 在 `${var}` 渲染之后把 URL 里的 `{名称}`
    # 换成这里填的值。存一个没人读的字段是本仓反复登记过的洞（「填了、被丢掉、结果照报成功」），
    # 所以这一档要么接执行器、要么不进编辑器——这里选择接。
    path_params: list[Pair] = []
    auth: RequestAuth | None = None
    body: RequestBody = RequestBody()
    timeout_ms: int = Field(default=10000, ge=1, le=120000)
    timeouts: Timeouts | None = None
    # D400：请求级跟随重定向。**只有 True 才覆盖**环境档：环境的 http_options 默认 False，
    # 请求写 false 既等于默认值、又会在「环境开了跟随」时静默反转环境配置——那是个看不见的
    # 反向开关。三态（不写=跟随环境）才是诚实形状。
    follow_redirects: bool | None = None
    # D506：请求级「自动重定向」（对齐 MS「其他设置」里与「跟随重定向」并列的第二档）。
    # MS 那两档喂 JMeter 的两个不同开关（`setFollowRedirects` / `setAutoRedirects`）：跟随
    # 只给最终响应，自动额外把每一跳画成子结果。我方取这个差别作为语义——auto = 跟随 +
    # 每一跳留一条 `type=redirect` 证据行（排障问「它是怎么跳到登录页的」，只看最终 200
    # 答不出来）。两档同时为真按 auto 走：auto 是 follow 的超集，没有哪一档被丢掉。
    auto_redirects: bool | None = None
    # D499：连接失败补发次数。**必须在模型上声明**——执行核读 req["connect_retries"]，
    # 但请求过这里才落库；pydantic 丢未声明键 = 界面填了、调试也发了、保存后跑就没（D397
    # Timeouts 同款病）。ge=1：0 不是「不重试」的写法，不写才是不重试；le 与执行核
    # MAX_CONNECT_RETRIES 同值——写入侧就拒 99，比存进去再悄悄夹到 5 诚实（回显会变）。
    connect_retries: int | None = Field(default=None, ge=1, le=5)
    # D499：重定向跳数上限。le 与前端输入框同值；超限不静默夹——回显变了就是配置悄悄变了。
    max_redirects: int | None = Field(default=None, ge=1, le=50)
    # D502：请求级等待（对齐 MS 前置/后置操作的「等待控制器」）。le 与执行核 MAX_WAIT_MS
    # 同值——单条请求把 worker 挂住是定时队列的天敌；0 有语义（等于不等），故 ge=0。
    pre_delay_ms: int | None = Field(default=None, ge=0, le=30000)
    post_delay_ms: int | None = Field(default=None, ge=0, le=30000)
    # D503：请求级前置/后置 SQL（对齐 MS 的 JDBC 处理器）。数据源指向环境 databases。
    pre_sql: SqlOp | None = None
    post_sql: SqlOp | None = None
    assertions: list[Assertion] = []
    # D496：请求级前置/后置脚本。执行层真消费（`execution/core.run_api` 在渲染前跑 setup、
    # 拿到响应后跑 teardown），三条语义与环境脚本同尺（同一沙箱、同一把护栏）。
    scripts: RequestScripts | None = None
    # D400：响应契约（文档面）。声明在模型上才存得下，执行层不读它。
    response: ResponseContract = ResponseContract()

    @field_validator("params", "headers", "path_params", mode="after")
    @classmethod
    def _pairs(cls, v: list[Pair]) -> list[Pair]:
        return check_pairs(v)

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> RequestObject:
        # D367：存进来的每个 `${…}` 必须是渲染器替换得了的形状（宽窄两尺同命中才放行）
        # D400：`response` 那一枝不进这道门——执行核在渲染前就把它摘了（见 execution/core.run_api）。
        # D496：`scripts` 同理摘掉——脚本正文是 Python 不是模板，渲染器也不碰它。
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True),
                                where="request", exclude=("response", "scripts"))
        return self


class OkOut(BaseModel):
    ok: bool = True


class ProducedRef(BaseModel):
    kind: str
    id: str
    name: str
    link: str


class ApiDefCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    # D399：协议行级真相；method/path 对非 HTTP 是后端派生投影，客户端传值忽略。
    protocol: str = "http"
    method: str = ""
    path: str = ""
    # D399：request 按 protocol 在 service 里校验（HTTP 仍落 RequestObject，形状不变）
    request: dict[str, Any] | None = None
    module_id: str | None = None
    project_public: bool = True
    # D282：接口说明与标签（标签存逗号串，去重保序；空列表 = 无标签）
    description: str | None = None
    tags: list[str] = Field(default_factory=list)
    # D400：创建时可指派责任人（MS 的基础信息里责任人默认创建人，但允许换人）。
    # status 也可指定，但**只收 draft/complete**，且 complete 仍要真的有请求配置
    # （见 services.api_definition_create 的守卫）：写 complete 而不给 request 就是凭空
    # 造一个「完整但没有请求」的接口——那是假状态，比少个字段更糟。
    # 反过来「填了请求但标 draft」是真需求（这版还没写完），不放开就会亮一颗骗人的绿点。
    status: Literal["draft", "complete"] | None = None
    owner_id: str | None = None

    version_id: str | None = None


class ApiDefListIn(BaseModel):
    project_id: str
    recycled: bool = False  # True=回收站视图
    # D399：协议筛选（None = 全部协议；非法值 422）
    protocol: str | None = Field(default=None, description="协议筛选；None=全部")
    cursor: str | None = None
    # current（D47-b 步 4b）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # None = 键集/游标路径（形状逐字节不变）；与 cursor 互斥，两者同时到场在 handler 里 400。
    # 这一路的存在前提：筛选（module_ids/keyword/filter）已全部下推到 SQL，页码才画得出
    # 真 total——本地过滤时代挂页脚会得到「第 3 页显示 2 行而脚注说共 300 条」那种谎。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)
    # D47-a §11.5.1 高级搜索：JSON 串（GET query 装不下嵌套对象，见 filter_registry
    # .parse_filter_json 的注释）。字段白名单在 services.py 的 API_LIST_FILTER 里登记，
    # 不在这里列——入参模型只负责「收下一个条件」，能收哪些条件是页面的事。
    filter: str | None = None
    # D47-b 步 4a：模块子树筛选与关键字搜索下推到 SQL（此前是前端拉一页回浏览器内存过滤）。
    # 调用方（前端）把**选中节点 + 其全部子孙**的 id 一起发来——MS 语义「点模块看整棵子树」，
    # owner 裁定推翻 T23/R120 的直属旧口径；模块树徽标（module_services.api_module_tree）
    # 同步翻成子树计数，两边口径必须一致，否则「徽标写 3、列表出 7」那个谎只是换了方向。
    # None = 不加这一路；**空列表 = 谁都不匹配**，不是「没筛选」——把 [] 读成不过滤，
    # 「清空选择」和「选了个恰好没有接口的子树」两种意图就永远分不开。库里没有可点选的
    # 「未分类」树节点，所以这里不为 module_id IS NULL 造线协议哨兵（那是假功能）。
    module_ids: list[str] | None = Field(
        default=None, description="模块子树 id 集（选中节点+全部子孙，由前端从树上算好）；[]=不匹配任何行"
    )
    # 关键字 = name/path/tags 三列的 OR 包含（「搜得到」语义）。MS 还匹配 num，**本库的
    # api_definition 没有编号列**（列集见 models.py），只匹配这三列，不为此造列。
    # tags 自 D282 起是真列（逗号串）；D286 起另有顶层 `tag` 做精确筛选（FIND_IN_SET，
    # 「就这一档」语义），两者并存：关键字负责搜，tag 负责筛。
    # 全空白 = 没筛选（清空输入框和敲了空格是同一件事）。
    # 大小写不敏感来自 utf8mb4_0900_ai_ci 排序规则（前轮已验证）；但 `_ci` 同时是
    # **重音不敏感**的（é 与 e 判等），这比它替代的浏览器端 `.toLowerCase().includes()`
    # **更宽**——搜 "cafe" 能命中 "Café"。这是 shipped 语义，test_d47b_api_pushdown
    # 钉的是它本身，不是旧的浏览器行为。
    keyword: str | None = Field(default=None, description="名称/路径/标签关键字（大小写与重音不敏感）；全空白=不过滤")
    # D286：标签精确筛选（与 keyword 并行 AND；全空白 = 不过滤）。
    tag: str | None = Field(default=None, max_length=200, description="标签精确筛选；全空白=不过滤")

    # D295：按项目版本筛（None = 不筛；空串显式无效，前端"全部版本"发 None）。

    version_id: str | None = Field(default=None, description="项目版本筛选；None=全部版本")
    # D333：只看我关注的（视图轴）。与 functional 的 followed_by_me 同口径——**故意不进**
    # API_LIST_FILTER 高级搜索白名单：它是「谁在看」而不是「这条资产是什么」，塞进 filter
    # 白名单就等于对外承诺一个高级搜索字段，而那个字段筛出来的是查的人自己，不是资产。
    followed_by_me: bool = False


class ApiDefDocPageIn(BaseModel):
    """D341/A18（§137.2 裁定）：站内「文档」视图的页码入参。

    与 ApiDefListIn 的区别：只保留文档浏览需要的两路过滤（模块子树 + 指定接口 id 集），
    丢掉 keyword/tag/版本/关注/高级搜索——文档视图是「阅读」视角，不是「检索运营」视角，
    把整套运营筛选塞进来会造出一个和列表页共享同一套真相源却各自演化的第二套 UI。
    分页与 api_definition_list 的 current 口径逐字相同（LIMIT/OFFSET + 真 total，D47-b）。
    """

    project_id: str
    module_ids: list[str] | None = Field(default=None, description="模块子树 id 集；[]=不匹配任何行")
    definition_ids: list[str] | None = Field(default=None, description="指定接口 id 集；[]=不匹配任何行")
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class ApiDefGetIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefCopyIn(BaseModel):
    """D670 接口定义复制。name 留空=「源名 - 副本」（与 perf_case_copy 同口径）。

    **只复制定义，不带用例**，这不是省事而是语义正确：接口用例是「在定义之上叠一层覆盖」
    （§7.5：request=null 全继承，否则按键浅覆盖），覆盖层是按源定义当时的字段值写的；
    把它平搬到一份会被改动的副本上，那层覆盖就成了对着已不存在的旧值写的补丁——
    「看着带过来了、执行时行为诡异」。MS 的复制同样是定义级（其 COPY_API 权限守的是
    `/api/definition/update`，界面是「另存为」）。要基于现成接口铺一批新用例，
    走用例自己的新建/复制，而不是让定义复制偷偷捎带。
    """

    project_id: str
    definition_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    # 目标模块。复制比「移动」多一个状态，所以必须有一枚声明位：
    #   跟随源所在模块 / 落到指定模块 / 落到未分类 —— 三种。
    # 光靠 `module_id: str | None` 只能表达两种：null 已经被「跟随源」占了，
    # 于是界面上的「未分类」在物理上发不出去（发 null = 跟随源，副本留在原模块）。
    # 四套 batch-move 不需要这一位，因为它们的语义里没有第三态——那是「移动」，
    # null 就是未分类。别把那里的「不要声明位」结论抄到复制上来。
    # 口径与本仓既有的 `dataset_set` / `version_set` / `owner_set` 同一条线。
    module_id: str | None = None
    module_set: bool = False  # 显式指定落点（module_id=null 即「未分类」）；False = 跟随源


class ApiDefBatchCopyIn(BaseModel):
    """D698 接口定义批量复制（对位 MS ApiDefinitionController.batchCopy）。

    `definition_ids` 1-100 条（与 api_case_batch_run 同上限）；`module_id`/`module_set` 是
    **批次级**的：整批副本落到同一目标模块（MS batchCopy 的 moduleId/modulePath 同语义），
    不存在「每条复制到自己的模块」——留 per-item 字段只会让人以为有。
    """

    project_id: str
    definition_ids: list[str] = Field(min_length=1, max_length=100)
    module_id: str | None = None
    module_set: bool = False  # 同 ApiDefCopyIn：True 时 module_id=null 即「未分类」；False = 各跟随源模块


class ApiDefBatchCopyFailed(BaseModel):
    definition_id: str
    code: str
    message: str


class ApiDefBatchCopyOut(BaseModel):
    """`copied` 与 `failed` 之和 = 请求的 definition_ids 去重后的条数（D332 批量同尺，测试钉这条不变式）。"""

    copied: list[ApiDefOut] = []
    failed: list[ApiDefBatchCopyFailed] = []
    ok: bool = True


class ApiDefChangeListIn(BaseModel):
    project_id: str
    definition_id: str
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class ApiDefChangeOut(BaseModel):
    """一行变更流水（`object_change` 表，append-only），口径与缺陷/环境/用例时间线同源。

    `changes` 是 [{field, from, to}] 字段级前后值。`actor_name` 现查（流水表只存
    actor_id，名字不是不可变事实）。
    """

    id: str
    seq: int
    action: str
    entry: str
    actor_id: str | None = None
    actor_name: str | None = None
    ts: str | None = None
    changes: list[dict[str, Any]] | None = None


class ApiDefChangeListOut(BaseModel):
    items: list[ApiDefChangeOut] = Field(default_factory=list)
    total: int = 0


class ApiDefDeleteIn(BaseModel):
    """回收接口定义。force 与 CaseDeleteIn 同款语义，是「已经看见引用清单、确认要连带
    断掉那些场景步骤」的第二段：第一段不带 force 只会 409 并列出引用者，误触不了。"""

    project_id: str
    definition_id: str
    force: bool = False


class ApiDefBatchDeleteIn(BaseModel):
    """D251：批量放入回收站（MS `/delete/batch`）。

    全有或全无：任一 id 不存在/已回收 → 404 整批不动；任一被未回收场景引用 → 409
    整批不动（不提供批量 force——强删必须逐个确认，见 services 同名函数注释）。
    """

    project_id: str
    # D398：上限 500 与前端「选择所有数据」同尺。
    definition_ids: list[str] = Field(min_length=1, max_length=500)


class ApiDefBatchRestoreIn(BaseModel):
    """D252：批量从回收站恢复（与批量回收对称）。

    全有或全无：任一 id 不存在/不在回收站 → 404 整批不动。恢复后的状态由
    request 是否存在决定（complete / draft），与单条 restore 同一条规则。
    """

    project_id: str
    # D398：上限 500 与前端「选择所有数据」同尺。
    definition_ids: list[str] = Field(min_length=1, max_length=500)


class DefinitionRelationIn(BaseModel):
    """建一条接口依赖边（D505）：source 是「我」，target 是「我的前置接口」。"""

    project_id: str
    source_id: str = Field(min_length=1, max_length=36)
    target_id: str = Field(min_length=1, max_length=36)


class DefinitionRelationListIn(BaseModel):
    """查依赖列表：direction=PRE（我的前置）/ POST（把我当前置的）。"""

    project_id: str
    definition_id: str
    direction: Literal["PRE", "POST"] = "PRE"


class DefinitionRelationCountIn(BaseModel):
    project_id: str
    definition_id: str


class DefinitionRelationDeleteIn(BaseModel):
    project_id: str
    definition_id: str
    target_id: str


class RelationOut(BaseModel):
    """依赖列表里那一行：对方的 id / 名字 / 方法 / 路径（够画一行，不必二次拉详情）。"""

    id: str
    name: str
    method: str = ""
    path: str = ""


class RelationListOut(BaseModel):
    items: list[RelationOut] = []


class RelationCountOut(BaseModel):
    count: int = 0


class ApiDefPurgeIn(BaseModel):
    """彻底删除（§11.4.18）：confirm_name 必须与接口名逐字相等。

    不可逆操作只给一次反悔机会——界面上要求手输名称，服务端同样硬校验，
    不指望前端已经拦过。
    """

    project_id: str
    definition_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ApiProtocolItem(BaseModel):
    """D399：一个协议的可选状态。enabled=false 的项前端置灰并显示批次。"""

    value: str
    label: str
    enabled: bool
    batch: str


class ApiProtocolListIn(BaseModel):
    project_id: str


class ApiProtocolListOut(BaseModel):
    items: list[ApiProtocolItem] = []
    # 当前交付批次（协议地基 + HTTP/TCP/SQL），前端在提示里引用，不在前端抄批次名
    batch: str = "D399"


class ApiDefUpdateIn(BaseModel):
    project_id: str
    definition_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    path: str | None = Field(default=None, min_length=1, max_length=500)
    # D399：传了且与库内不一致 → 409（协议不可改）；request 按库内协议校验
    protocol: str | None = None
    request: dict[str, Any] | None = None
    module_id: str | None = None
    project_public: bool | None = None
    version: int = Field(ge=1)  # 乐观锁
    # D282：`description_set` 三态（不带 = 不改、带 null = 清空、带值 = 改）；
    # tags 用 None/[] 区分（None = 不改，[] = 清空），与 defect 同款。
    description: str | None = None
    description_set: bool = False
    tags: list[str] | None = None
    # D400：状态与责任人照 MS 的基础信息可写。
    # status 用 Literal 而不是 str：`recycled` 也落在这同一列，放开成 str 就等于
    # 给编辑接口开了一条「不走走回收服务就进回收站」的旁路（那条要级联用例、要出账）。
    status: Literal["draft", "complete"] | None = None
    # owner 三态与 functional D281 同款：不带 = 不改、带 null = 清空、带值 = 改且必须是成员。
    owner_id: str | None = None
    owner_set: bool = False

    version_id: str | None = None

    version_set: bool = False


class ApiDefOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    # D399：HTTP 行新增该键（唯一出参增量）；非 HTTP 行是 tcp/sql/dubbo/…
    protocol: str = "http"
    method: str
    path: str
    request: dict[str, Any] | None = None
    status: str = "draft"
    version: int = 1
    owner_id: str | None = None
    # D282：说明与标签（标签出参是列表，库里存逗号串——split 在 service 一处做）
    description: str | None = None
    tags: list[str] = []

    version_id: str | None = None

    version_name: str | None = None
    # 蓝图 :1376 列表列「负责人」：owner_id 是 UUID，画给人看就是骗人。名字由后端 join
    # app_user 回填（adb_test updated_by_name 同款手法）——前端拉成员表换名字在权限
    # （GET /members 要 ensure_member）和性能上都不对。null 有两种：没填负责人，
    # 或负责人账号已删；前端画法不同，不许混成「没有负责人」。
    owner_name: str | None = None
    project_public: bool = True
    produced: list[ProducedRef] = []
    # 蓝图 :1376 列表列「更新时间」：列一直在 TimestampMixin 里躺着，出参没给过，
    # 前端因此画不出这列（D79 登记时误记成「Mixin 自带所以已有」——库里有条 ≠ 接口给了）。
    updated_at: str | None = None
    # D276 列表列「创建时间」：同一笔账，created_at 也在 TimestampMixin 里但没出参。
    created_at: str | None = None


# ══════════ D333：接口定义关注人（审计 A23） ══════════
# 出参拆三张的理由与 functional 的 CaseOut/CaseListRowOut/CaseDetailOut 逐字相同：
# `followed` 是「当前登录人」的属性，不是接口的属性。挂在共用的 ApiDefOut 上，创建/更新/
# 回收/恢复那五个回执就都得给它个值——而那一路根本没人查过关注表，只能默认 False，
# 于是「我刚点完关注，改个名字回执告诉我没关注」。拆开后写路径仍是 ApiDefOut，一个字不多。


class ApiDefListRowOut(ApiDefOut):
    """列表行：带「我关注了没」。只在读路径出现。"""

    followed: bool = False


# ══════════ D341/A18（§137.2）：站内「文档」视图的页码投影 ══════════
# 行复用 ApiDefListRowOut（含 request 字段——文档卡片要渲染它）；followed 键在文档视图里
# 恒为 False（这一路不查关注表），不为此拆一张新投影，多出来的一键前端不读即可。


class ApiDefDocPageOut(BaseModel):
    """文档视图一页：行 + 真 total（LIMIT/OFFSET 页码口径，D47-b）。"""

    items: list[ApiDefListRowOut]
    total: int
    current: int
    size: int


class ApiDefDetailOut(ApiDefOut):
    """详情：现查关注态与关注人数（不存冗余列，真相是 follower 行在不在）。"""

    followed: bool = False
    follower_count: int = 0


class ApiDefFollowIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefFollowOut(BaseModel):
    following: bool
    follower_count: int = 0

# ══════════ 0124 缺口 P2-9：接口定义发布版本（ref_id 血缘 + 跨版本复制） ══════════
# 两个写服务都挂在 ref_id 血缘上：create_version 给一条版本线插一行新版本（继承 ref_id），
# copy_by_version 把某版本的用例按名搬到另一版本已存在的同血缘定义上。出参复用 ApiDefOut/
# CaseOut，不另造形状。


class ApiDefCreateVersionIn(BaseModel):
    """给一条已有接口线（ref_id）插入「某版本」的新定义行（对位 MS 编辑插新行 :829-846）。

    语义：在 version_id 版本下为 definition_id 所属血缘建一份新定义。新行继承源行的
    全部定义字段（protocol/method/path/request/status/module/owner/tags/description），
    **继承 ref_id**（同 MS :841 test.setRefId(oldApi.getRefId())），但 id 是新的。
    若该血缘在 version_id 下已有行，则**覆盖**那一行（同 MS :831 updateByExampleSelective
    命中即 update 的语义）——不重复插行。
    """

    project_id: str
    definition_id: str
    version_id: str
    # 0127 P0-3：保存并同步 / 新建版本时同步 CASE、MOCK、依赖关系（默认 False = 只拉定义）。
    sync_case: bool = False
    sync_mock: bool = False
    sync_relations: bool = False


class ApiDefCopyByVersionIn(BaseModel):
    """把 version_id 版本的用例，按名复制到 definition_ids 选中的目标定义上
    （严格对位 MS copyCaseByVersion:2464）。

    方向（对 MS ApiList.vue:1289-1291 + batchCopyCaseOrMockByVersion:2344-2356 核实）：
    version_id 是**源**版本，definition_ids 是**目标**行。源 = 该血缘在 version_id
    版本下的那行定义（status != recycled）；目标 = 选中的定义行。用例从源定义按 **trim 名**
    匹配目标定义下的用例：目标没有同名 → insert 新行；目标有同名 → **覆盖**（保留目标行
    的 id 与 sort，updateTime 刷新）。**只搬用例，不搬定义**（定义行是用户自己选中/建好的）。

    回收站行不参与：源定义回收 → 跳过；目标定义回收 → 跳过（对 MS status != Trash 过滤）。
    """

    project_id: str
    version_id: str
    # 目标定义 1-100 条（与 api_definition_batch_copy 同上限，D698 口径）
    definition_ids: list[str] = Field(min_length=1, max_length=100)
    # 0127 P0-3：复制内容勾选（对齐 MS VersionSelector 的 selectCase + selectMock）。
    # copy_case 默认 True 保持 0124 的既有行为（只搬用例）；copy_mock 默认 False。
    copy_case: bool = True
    copy_mock: bool = False


class ApiDefCopyByVersionOut(BaseModel):
    """按目标定义逐条回报：moved=搬动/覆盖的用例数，skipped=因回收/不可见跳过的目标定义。

    copied 与 skipped 之和 = 请求 definition_ids 去重后的条数（D332 批量同尺，
    测试钉这条不变式）。copied 每项是被搬入的目标定义 id 与其用例数。
    """

    copied: list[dict[str, Any]] = []  # [{definition_id, moved}]
    skipped: list[dict[str, Any]] = []  # [{definition_id, reason}]
    ok: bool = True


# ══════════ D276：接口列表的用例规模批量投影（一页一次，不逐接口 N+1） ══════════


class ApiDefCaseSummaryIn(BaseModel):
    """当前页的接口 id 一批（上限 200 与列表 size 同尺）。"""

    project_id: str
    definition_ids: list[str] = Field(min_length=1, max_length=200)


class ApiDefCaseSummaryOut(BaseModel):
    """一个接口下的用例规模。result 是**聚合态**，词表与判据写在 services 的实现注释里：
    none（无已执行用例）/ running（有执行中且无失败）/ failed（有失败用例）/

    partial（部分用例执行且全过）/ passed（全部用例执行且全过）/
    fake_error（D325：跑到终态但无一条通过，或全跑完且其余是误报）/
    cancelled（D370：活动全是取消、无任何终态结论；与「从没跑过」none 可分）。
    cancelled 不进 _TERMINAL ⇒ 不算已执行，只单独占 result 一格，与 fake_error 并列不复用。

    误报条数 = executed - passed - failed（不另立字段，避免第二份真值）。"""

    definition_id: str
    case_count: int = 0
    executed: int = 0
    passed: int = 0
    failed: int = 0
    running: int = 0
    cancelled: int = 0
    case_pass_rate: float = 0.0
    result: str = "none"


class ApiDefCaseSummaryBatchOut(BaseModel):
    """只回仍存在且对调用者可见的接口（页面上被删/被私有化的行不回摘要，前端画「—」）。"""

    items: list[ApiDefCaseSummaryOut] = Field(default_factory=list)
    total: int = 0


class ApiDebugIn(BaseModel):
    """调试入参：definition_id / request 二选一；variables 为调试临时最高优先级层。"""

    project_id: str
    definition_id: str | None = None
    # D399：inline 请求的协议（缺省 http）；按定义/用例调试时以库内协议为准
    protocol: str = "http"
    request: dict[str, Any] | None = None
    case_id: str | None = None
    env_id: str | None = None
    env_group_id: str | None = None
    variables: dict[str, str] = {}
    # 草稿调试归属：编辑器里改着没保存的请求，运行记录仍挂在该接口名下（列表徽标靠它）
    subject_definition_id: str | None = None


class DebugOut(BaseModel):
    run_id: str
    ok: bool
    passed: bool
    status: int | None = None
    headers: dict[str, str] = {}
    body_text: str | None = None
    truncated: bool = False
    body_size: int = 0
    elapsed_ms: int = 0
    error: str | None = None
    assertions: list[dict] = []
    # D356：提取到的变量（None = 这次执行没有提取器）。「提取到了什么」必须在响应里
    # 看得见——看不见等于没执行（台账 §165.2：回显是底线证据）。
    extracted: dict[str, str] | None = None
    env_name: str | None = None

    # D325：调试台也要能立刻看见「这一跑被判成误报」——否则同一份响应在调试台显示

    # 断言失败、在运行历史显示误报，用户只会认为其中一处是错的。

    run_status: str | None = None

    fake_error: dict | None = None

    # ── 0127 P0-4：调试结果的请求体 / 大小 / 控制台 ──
    # request：执行核真正发出去的请求快照（渲染后）；request_size：该快照序列化字节数；
    # console：脚本日志（请求级前置/后置脚本 + 环境前后置脚本）按发生顺序。
    request: dict | None = None
    request_size: int = 0
    console: list[str] = []


# ── 0127 P0-3：接口定义版本历史 / 对比 / 设为最新 / 删除版本 ──
class ApiDefVersionRowOut(BaseModel):
    id: str
    project_id: str
    ref_id: str | None = None
    name: str
    protocol: str = "http"
    method: str
    path: str
    status: str
    version: int = 1
    version_id: str | None = None
    version_name: str | None = None
    is_latest: bool = False
    description: str | None = None
    tags: list[str] = []
    created_at: str | None = None
    updated_at: str | None = None


class ApiDefVersionsIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefVersionsOut(BaseModel):
    items: list[ApiDefVersionRowOut] = []
    ref_id: str | None = None
    current_id: str | None = None


class ApiDefVersionDiffIn(BaseModel):
    project_id: str
    left_id: str
    right_id: str


class ApiDefVersionDiffOut(BaseModel):
    left: ApiDefVersionRowOut | None = None
    right: ApiDefVersionRowOut | None = None
    fields: list[dict[str, Any]] = []
    request_changed: bool = False
    request_diff: list[dict[str, Any]] = []


class ApiDefVersionDeleteIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefSetLatestIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefSetLatestOut(BaseModel):
    ok: bool = True
    version_id: str | None = None
    version_name: str | None = None


# —— 执行接口用例（D228）——
class ApiCaseRunIn(BaseModel):
    """执行一条接口用例（区别于调试：trigger 按入口记 manual/schedule，不是 debug）。"""
    project_id: str
    case_id: str
    env_id: str | None = None
    env_group_id: str | None = None


class ApiCaseRunOut(BaseModel):
    run_id: str
    ok: bool
    passed: bool
    status: int | None = None
    # D356：与 DebugOut 同源的一格。「运行用例」与「调试」对同一条用例必须给同一个
    # 提取结论，两侧各给各的会让人只在一面上看得见变量、另一面以为是随机失败。
    extracted: dict[str, str] | None = None

    # D325：与 DebugOut 同源的两格。「执行完立刻同步用例状态」与「立刻回给用户结论」必须

    # 读同一个值——若只让运行历史知道误报，用例列表会显示「未通过」而历史显示「误报」。

    # run_status 取 run_record.status 原值（决策只在 execution.save_run 一处做）。

    run_status: str | None = None

    fake_error: dict | None = None

class ApiDefBatchUpdateIn(BaseModel):

    """D332：接口定义批量编辑（MS `/api/definition/batch/edit` 的等价面）。

    **只收单条 PATCH 已经能写的列**。刻意排除的两项，都在 services 同名函数里写了理由：

    `module_id` 走 `api_definition_batch_move`（全有或全无），批量编辑不许另开一条

    「静默跳过缺行」的移模块路；`owner_id` 在本仓**任何**单条写入口都写不了（只有创建时

    落一次），批量口不能凭空地变成唯一能改承办人的地方。

    """

    project_id: str

    # D398：上限 500 与前端「选择所有数据」同尺。
    definition_ids: list[str] = Field(min_length=1, max_length=500)

    # 可见性：None = 不动（bool 没有「空值」可当哨兵，故用 None 本身）

    project_public: bool | None = None

    # 版本三态：与 ApiDefUpdateIn 同形（不带 = 不改、带 null = 解绑、带值 = 改）

    version_id: str | None = None

    version_set: bool = False

    # 标签只做增删，不做覆盖：tags=["回归"] 的「覆盖」语义会静默清掉 N 行各自的标签，

    # 那是覆盖不是编辑（同 functional_case_batch_update 拒绝批量覆盖内容的口径）。

    # 空列表按「没给」处理：tags_add=[] 加不了任何东西，因此也不足以单独通过

    # empty_update 判据（否则「什么都没改」会回 affected=N，那是假话）。

    tags_add: list[str] | None = None

    tags_remove: list[str] | None = None

class ApiDefBatchUpdateOut(BaseModel):

    ok: bool

    affected: int

class ApiDefBatchMoveIn(BaseModel):

    """D332：接口定义批量移模块（MS `ApiList.vue handleBatchMove` 的等价面）。

    全有或全无：任一 id 不存在/已回收/对当前用户不可见 → 404 整批不动（勾的是「这一批」，

    不是「能移的那几条」）。`module_id=null` = 移到未分类，与单条 PATCH 同口径。

    """

    project_id: str

    # D398：上限 500 与前端「选择所有数据」同尺。
    definition_ids: list[str] = Field(min_length=1, max_length=500)

    module_id: str | None = None

class ApiDefBatchMoveOut(BaseModel):

    ok: bool

    moved: int

class ApiCaseBatchUpdateIn(BaseModel):

    """W2：接口用例批量编辑（P1②，MS ApiTestCaseService.editApiBathByParam 的等价面）。

    字段集对齐 MS 批量编辑真实可改的列：priority（MS 有）+ 本仓批量编辑既有口径
    （project_public / 版本三态，镜像 ApiDefBatchUpdateIn）。刻意排除的：

    - `tags`：ApiCase 没有 tags 列（models.py:87-103 实测），不编造字段；
    - `request` / `assertions` / `extractors`：内容字段，批量覆盖是「覆盖」不是「编辑」
      （同 functional_case_batch_update 拒绝批量覆盖内容的口径）；
    - `dataset_id`：改绑数据集影响执行数据源，逐条改才可控（批量绑同一数据集的需求
      出现时再开 dataset_set 哨兵，与单条 CaseUpdateIn 同形）。

    """

    project_id: str

    # W2：上限 500 与接口定义批量同尺（D398 的「选择所有数据」口径）；批量执行是 100
    # （ApiCaseBatchRunIn），编辑没有执行那种投递成本，取更宽的 500。
    case_ids: list[str] = Field(min_length=1, max_length=500)

    # 优先级：None = 不改；给值必在 PRIORITIES（P0-P3，同 CaseUpdateIn 的校验）
    priority: str | None = None

    # 可见性：None = 不动（bool 没有「空值」可当哨兵，故用 None 本身）
    project_public: bool | None = None

    # 版本三态：与 CaseUpdateIn 同形（不带 = 不改、带 null = 解绑、带值 = 改）
    version_id: str | None = None
    version_set: bool = False

    # 0127 P0-2：用例状态 / 标签增删（同 api_definition_batch_update 的 tags_add/tags_remove 口径）
    case_status: str | None = None
    tags_add: list[str] | None = None
    tags_remove: list[str] | None = None

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str | None) -> str | None:
        if v is not None and v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v

    @field_validator("case_status")
    @classmethod
    def _cs(cls, v: str | None) -> str | None:
        if v is not None and v not in CASE_STATUSES:
            raise ValueError("用例状态只能是 " + "/".join(sorted(CASE_STATUSES)))
        return v


class ApiCaseBatchUpdateOut(BaseModel):
    ok: bool
    affected: int


# ══════════ 0127 P0-2：用例执行历史 / 批量同步到版本 ══════════


class ApiCaseExecHistoryIn(BaseModel):
    """单用例执行历史（MS ApiCaseItem 的 execute history 入口）。"""

    project_id: str
    case_id: str
    limit: int = Field(default=20, ge=1, le=100)


class ApiCaseExecRowOut(BaseModel):
    id: str
    status: str
    trigger: str | None = None
    env_id: str | None = None
    env_name: str | None = None
    elapsed_ms: int | None = None
    error: str | None = None
    created_at: str | None = None
    created_by_name: str | None = None


class ApiCaseExecHistoryOut(BaseModel):
    items: list[ApiCaseExecRowOut] = []
    total: int = 0


class ApiCaseBatchSyncIn(BaseModel):
    """批量同步用例到目标版本（MS xpack batch sync 的等价面）。

    逐条：找该用例所属定义的血缘（ref_id）在目标版本下的定义行；有 → 按 trim 名
    insert/overwrite 一条用例（口径同 copy_by_version）；没有 → 进 skipped 点名
    「目标版本没有对应接口定义」（不替用户建定义版本，那要走「创建版本」）。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=100)
    target_version_id: str


class ApiCaseBatchSyncOut(BaseModel):
    ok: bool = True
    created: int = 0
    updated: int = 0
    skipped: list[dict[str, Any]] = []

class ApiCaseBatchRunIn(BaseModel):

    """批量执行接口用例（MS `/api/case/run` 批量入口的等价面）。

    `env_id` 是**批次级**的：接口用例自身没有 env_id 列（只有 `ApiCase.dataset_id`），

    所以不存在「每条跑自己的环境」这种语义——留 per-item 字段只会让人以为有。

    不给 = 每条走各自模块链解析出的默认环境（与单条 `POST /api-cases/{id}/run` 同口径）。

    """

    project_id: str

    case_ids: list[str] = Field(min_length=1, max_length=100)

    env_id: str | None = None
    env_group_id: str | None = None

class ApiCaseBatchRunFailed(BaseModel):

    case_id: str

    code: str

    message: str

class ApiCaseBatchRunOut(BaseModel):

    """`runs` 与 `failed` 之和 = 请求的 case_ids 数（D258 场景批量同尺，测试钉这条不变式）。"""

    runs: list[dict] = []

    failed: list[ApiCaseBatchRunFailed] = []

    ok: bool = True


# —— 模块树（T9） ——
class ModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    count: int = 0  # 直属未回收接口数（含私有可见性过滤）
    children: list[ModuleNode] = []


class ModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False
    # D399：徽标计数按协议筛（None = 全部协议）；前端切协议时树上的数字跟着变，
    # 不筛会让「树写 5、列表只出 2 条 TCP」再次变成谎言。
    protocol: str | None = None


class ModuleTreeOut(BaseModel):
    tree: list[ModuleNode] = []
    recycled: list[ModuleNode] = []


class ModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class ModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None  # 显式传入（含 null）即移动；缺省=不动父级（model_fields_set 判定）


class ModulePurgeIn(BaseModel):
    """彻底删除模块（§11.4.18）：confirm_name 与模块名逐字相等才动手。"""

    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ModulePurgeOut(BaseModel):
    """回执要说清动了什么：删了几层模块、有多少接口因此变成未分类。"""

    ok: bool = True
    purged_modules: int = 0
    detached_definitions: int = 0


class ModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str


# —— 接口用例 + 数据集（T10） ——
PRIORITIES = {"P0", "P1", "P2", "P3"}
# 0127（P0-2）：用例状态词表（对齐 MeterSphere API_STATUS：Prepare/Underway/Completed）。
# 与回收站轴 status（normal/recycled）无关；默认 Prepare（存量回填同值）。
CASE_STATUSES = {"Prepare", "Underway", "Completed"}


# 用例可对定义做的覆盖键（合并、校验、取消覆盖三处共用同一份口径）
# D501：「其他设置」四档（分档超时/跟随重定向/连接重试/重定向上限）也进覆盖层——用例编辑
# 弹窗早就画了这几页签，但白名单只有 7 键 ⇒ 填了保存时静默丢掉。执行腿（run_api 直接读
# req 里的这些键）已通，这里补齐「存得下」那半条链。
OVERLAY_KEYS = ("method", "url", "params", "headers", "auth", "body", "timeout_ms",
                "timeouts", "follow_redirects", "auto_redirects", "connect_retries",
                "max_redirects", "pre_delay_ms", "post_delay_ms", "pre_sql", "post_sql")

class CaseOverlay(BaseModel):

    """用例对定义的按键覆盖层：缺省键 = 继承定义。"""

    method: Literal["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] | None = None
    url: str | None = Field(default=None, min_length=1, max_length=2000)
    params: list[Pair] | None = None
    headers: list[Pair] | None = None
    auth: RequestAuth | None = None
    body: RequestBody | None = None
    timeout_ms: int | None = Field(default=None, ge=1, le=120000)
    # D501：其他设置四档。取值口径与 RequestObject 同名段逐字一致（同 API、同错误文案）。
    timeouts: Timeouts | None = None
    follow_redirects: bool | None = None
    # D506：自动重定向同样可覆盖——用例编辑弹窗的「其他设置」与定义是同一张面板。
    auto_redirects: bool | None = None
    connect_retries: int | None = Field(default=None, ge=1, le=5)
    max_redirects: int | None = Field(default=None, ge=1, le=50)
    # D502：请求级等待（前置/后置）。口径与 RequestObject 同名段逐字一致。
    pre_delay_ms: int | None = Field(default=None, ge=0, le=30000)
    post_delay_ms: int | None = Field(default=None, ge=0, le=30000)
    # D503：请求级前置/后置 SQL。形状与 RequestObject 同名段同一个 SqlOp。
    pre_sql: SqlOp | None = None
    post_sql: SqlOp | None = None

    @field_validator("params", "headers", mode="after")
    @classmethod
    def _pairs(cls, v):
        return v if v is None else check_pairs(v)

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> CaseOverlay:
        # 覆盖层按键合并进定义后走的是同一条执行链 ⇒ 同一把门，不因为它是「半份请求」而松
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class CaseOut(BaseModel):
    id: str
    project_id: str
    definition_id: str
    name: str
    priority: str
    # 0127 P0-2：用例状态（Prepare/Underway/Completed）、标签、用例级默认环境
    case_status: str = "Prepare"
    tags: list[str] = []
    env_id: str | None = None
    request: dict | None = None
    assertions: list[dict] = []
    # D356：提取器原样回显（与 assertions 同为 list[dict]：存的形状就是读的形状，
    # 不在出参层再做一次 alias 映射，否则「保存→GET 原样」那条资产往返门会因键名而红）
    extractors: list[dict] = []
    dataset_id: str | None = None
    sort: int = 0
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"

    version_id: str | None = None

    version_name: str | None = None
    # D504：MS 用例列表的「创建人 / 创建时间 / 更新时间」三列。owner_name 由后端 join
    # app_user 回填（与定义侧同手法）：查不到人 = None，前端照实说，不画空名字。
    owner_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    effective_request: dict | None = None  # 定义←覆盖 合并结果（可执行形态）
    produced: list[ProducedRef] = []


class CaseCreateIn(BaseModel):
    project_id: str
    definition_id: str
    name: str = Field(min_length=1, max_length=200)
    priority: str = "P2"
    # D399：覆盖层按定义协议校验（HTTP 仍走 CaseOverlay；TCP/SQL 走 protocol_schemas），
    # schema 层只收形状，协议相关判定在 service。
    request: dict[str, Any] | None = None
    assertions: list[Assertion] = []
    extractors: list[Extractor] = []
    dataset_id: str | None = None
    sort: int = 0
    project_public: bool = True

    version_id: str | None = None
    # 0127 P0-2：用例状态 / 标签 / 用例级默认环境
    case_status: str = "Prepare"
    tags: list[str] = []
    env_id: str | None = None

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str) -> str:
        if v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v

    @field_validator("case_status")
    @classmethod
    def _cs(cls, v: str) -> str:
        if v not in CASE_STATUSES:
            raise ValueError("用例状态只能是 " + "/".join(sorted(CASE_STATUSES)))
        return v

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        out = [str(t).strip() for t in v if str(t).strip()]
        return list(dict.fromkeys(out))


# —— 执行引擎出口（1B T3）：内部服务，不出 HTTP、不进工具箱 ——
class CaseResolveIn(BaseModel):
    project_id: str
    case_id: str


class CaseResolveOut(BaseModel):
    """用例的**有效**执行形态：定义←覆盖层合并 + 断言 + 全量数据集行。

    与 api_debug 的有意分歧：不可执行时返回 executable=False + reason，而不是 422
    —— 引擎需要可判定的标记把步骤标 error 并写进报告，而不是中断整场执行。
    """

    case_id: str
    case_name: str
    definition_id: str
    definition_name: str
    # D399：引擎据此分发执行（http 走原路径；tcp/sql 走 run_protocol）
    protocol: str = "http"
    priority: str = "P2"
    request: dict | None = None
    assertions: list[dict] = []
    # D356 腿 B：提取器随有效形态交给引擎，引擎在响应之后作用它一次并把变量回传 ctx.vars。
    # 只走**场景**这条路（h_api_case 不跑环境前置/后置脚本，见 handlers._send 的口径）。
    extractors: list[dict] = []
    dataset: dict | None = None  # {id, columns, rows}；引擎按行展开（§8.6）

    # 接口所属模块链（叶子 → 根）：场景执行时据此从环境「域名设置」里就近取域名。

    # 引擎跨模块拿不到模块树，只能由这里随有效请求一起交出去。

    module_chain: list[str] = []
    timeout_explicit: bool = True  # False = 用例没写 timeout_ms，可被环境超时覆盖（与 api_debug 同口径）
    executable: bool = True
    reason: str | None = None

class CaseListIn(BaseModel):
    project_id: str
    definition_id: str | None = None
    recycled: bool = False
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)

    version_id: str | None = None  # D295：按版本筛（None = 全部版本）
    # D333：只看我关注的（视图轴，理由同 ApiDefListIn.followed_by_me——不进 filter 白名单）。
    followed_by_me: bool = False
    # 0127 P0-2：按用例状态 / 标签筛（None = 不筛）
    case_status: str | None = None
    tag: str | None = None

    @field_validator("case_status")
    @classmethod
    def _cs(cls, v: str | None) -> str | None:
        if v is not None and v not in CASE_STATUSES:
            raise ValueError("用例状态只能是 " + "/".join(sorted(CASE_STATUSES)))
        return v


class CaseListRowOut(CaseOut):
    """D333：列表行带「我关注了没」。创建/更新/恢复回执仍是 CaseOut（没查关注表就不许说）。

    D509 追加「执行结果 / 通过率」字段（对齐 MS 用例列表 execResult / passRate）：
    - last_run_status/last_run_id/last_run_at 是**最近一次** run_record 的结果、run id
      与时刻，没跑过 = None（前端画「—」；None ≠ 失败）。last_run_id 让结果徽标能像
      MS 那样点开最近一份报告。
    - pass_total/pass_passed/pass_rate 是**历史全量**口径：pass_rate = passed 次数 ÷ 全部 run
      次数，没跑过 = None（0.0 是「跑过且一次没过」，两个都得画得出来）。分子单独给一格：
      「50%（1/2）」里的那个 1 用 rate×total 反推会抖，而 SQL 本来就数出来了。
    其余写回执（CaseOut）不查 run_record，也就一个都不许说。
    """

    followed: bool = False
    last_run_status: str | None = None
    last_run_id: str | None = None
    last_run_at: str | None = None
    pass_total: int = 0
    pass_passed: int = 0
    pass_rate: float | None = None


class CaseDetailOut(CaseOut):
    """D333：详情现查关注态与关注人数。"""

    followed: bool = False
    follower_count: int = 0


class CaseFollowIn(BaseModel):
    project_id: str
    case_id: str


class CaseFollowOut(BaseModel):
    following: bool
    follower_count: int = 0


class CaseGetIn(BaseModel):
    project_id: str
    case_id: str


class CaseDeleteIn(BaseModel):
    """回收用例。force 是给「已经看见引用清单、确认要连带断掉场景步骤」的人用的第二段：
    第一段不带 force 只会 409 并把引用者列出来，所以 force 永远不可能被误触。"""

    project_id: str
    case_id: str
    force: bool = False


class CasePurgeIn(BaseModel):
    """彻底删除用例（§11.4.18）：confirm_name 与用例名逐字相等。用例名无唯一约束，
    这里要的是「你真的看清了要删哪条」，不是防重名。"""

    project_id: str
    case_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class CaseBatchDeleteIn(BaseModel):
    """批量放入回收站（对齐 D251 接口定义批删，补 §73 顺延的审计缺口）。

    全有或全无：任一 id 不存在/已回收/定义已回收 → 404 整批不动；任一被未回收场景
    引用 → 409 整批不动（不提供批量 force——强删必须逐个确认，见 services 同名注释）。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class CaseBatchRestoreIn(BaseModel):
    """批量从回收站恢复（与批量回收对称）。

    全有或全无：任一 id 不存在/不在回收站 → 404 整批不动；任一绑定的数据集已不存在
    （恢复后无法执行，与单条 restore 的 R82 口径同源）→ 409 整批不动。
    """

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)

class CaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    priority: str | None = None
    # D399：同 CaseCreateIn.request，协议相关判定在 service。
    request: dict[str, Any] | None = None
    assertions: list[Assertion] | None = None
    # None = 不改这批提取器；[] = 清空（与 assertions 同口径，缺省值不能当「清空」用）
    extractors: list[Extractor] | None = None
    request_unset: list[str] = []  # 显式取消覆盖的键（恢复继承）；空 = 只加不减
    dataset_id: str | None = None
    dataset_set: bool = False  # 显式声明改绑/解绑数据集（dataset_id 可为 null）
    sort: int | None = None
    project_public: bool | None = None

    # D295：版本三态（version_set=true 时 version_id 可为 null 清空）

    version_id: str | None = None

    version_set: bool = False

    # 0127 P0-2：用例状态 / 标签（None=不改，[]=清空）/ 用例级默认环境（env_set 三态）
    case_status: str | None = None
    tags: list[str] | None = None
    env_id: str | None = None
    env_set: bool = False

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str | None) -> str | None:
        if v is not None and v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v

    @field_validator("case_status")
    @classmethod
    def _cs(cls, v: str | None) -> str | None:
        if v is not None and v not in CASE_STATUSES:
            raise ValueError("用例状态只能是 " + "/".join(sorted(CASE_STATUSES)))
        return v

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        return list(dict.fromkeys(str(t).strip() for t in v if str(t).strip()))

    @field_validator("request_unset")
    @classmethod
    def _unset(cls, v: list[str]) -> list[str]:
        # 打错的键名必须当场拒：静默忽略会让用户以为已恢复继承，实际还在覆盖。
        # D399：schema 层不知道定义协议，按**全部协议键的并集**拦拼写错误；
        # 「这个键不属于该协议的覆盖层」由 case_services 按定义行再判一次（422）。
        all_keys = {k for keys in PROTOCOL_OVERLAY_KEYS.values() for k in keys}
        bad = [k for k in v if k not in all_keys]
        if bad:
            raise ValueError("request_unset 只能是覆盖层键，收到：" + ", ".join(bad))
        return v


class CaseCopyIn(BaseModel):
    """D671 接口用例复制。name 留空=「源名 - 副本」（与 api_definition_copy / perf_case_copy 同口径）。

    **副本是「源用例那一层覆盖」的副本，不是「合并后的请求」的副本**——这是本刀唯一一条
    会影响执行结果的裁定，其余都是搬运细节。接口用例在库里只存覆盖层（§7.5：
    `request=null` 完全继承定义，否则整键浅覆盖，见 case_services.merge_request），
    所以逐键随抄已覆盖的键、未覆盖的键继续不写，副本与源在**今天这份定义**上跑出同一个
    有效请求。把 `effective_request`（合并结果）拍平成副本自己的全量覆盖层是另一种做法，
    但那样定义一改，源会跟着变、副本纹丝不动：两条看起来一样的用例从此分叉，
    而分叉的原因在界面上完全看不出来。「看着一样、跑起来不一样」正是覆盖层这层抽象
    唯一不能出的错，所以复制必须复制这一层本身。

    **刻意没有 `module_set` / 目标模块**（这不是漏了第三态，别当分叉修掉）：
    `api_case` 根本没有 `module_id` 列（列集见 models.py::ApiCase，迁移 0013 建表至今
    没加过），用例的模块归属是它所属**定义**的属性，列表页的模块筛选也是 join 定义算的。
    「复制到哪个模块」因此等价于「把源定义搬到别的模块」——那动的是别人的资产，
    归 `api_definition_update` / 批量移动管，不归复制。
    D670 的 `ApiDefCopyIn.module_set` 三态只属于有 module 列的对象（定义 / UI 用例 /
    功能用例），这里没有那一列，就没有那三态。
    副本能换的落点只有一个：**换定义**（definition_id），用途是「同一条用例搬到
    形状相同的另一个接口下」；不给就是留在源定义下（界面行内复制发不出去的第二态）。

    不随抄的三样（`ApiCase` 上真实存在、刻意不搬的只有这三列，逐条理由写在服务里）：
    责任人（`owner_id` = 操作者）、`sort`（与新建同一条落法，取 `CaseCreateIn` 的缺省 0，
    不去占源在人工序列里的那一格）、`status`（回收站里的源直接 404，副本恒 normal）。
    执行历史与通过率**本来就不在 `api_case` 上**（`last_run_*` / `pass_*` 是
    `api_case_run_record` 聚合出来的，见 CaseListRowOut 的注释），所以这里没有「不复制
    历史」的代码要写，也就没有那条豁免要开——副本没跑过，那些字段自然是 `—`。
    """

    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    # 目标定义：省略 = 留在源定义下；给了 = 副本挂到那个定义上（重过定义侧的可见性 +
    # 回收 + 协议门，见服务里的注释）。刻意**没有** module_set 那种声明位：JSON 里
    # null 只有一枚，但这里只有两态（不给 = 跟随源定义 / 给了 = 去那个定义），
    # 因为「未分类的定义」不是一个用例落点（用例必须有定义，`definition_id` NOT NULL）。
    definition_id: str | None = None


class DatasetIn(BaseModel):
    project_id: str
    dataset_id: str


class DatasetListIn(BaseModel):
    project_id: str
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)
    # D223：高级搜索条件组（JSON 串，形状见 shared/filter_registry）。None / 空串 = 没筛选。
    filter: str | None = None


class DatasetCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    columns: list[str]
    rows: list[list[str]]


class DatasetUpdateIn(BaseModel):
    project_id: str
    dataset_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    columns: list[str] | None = None
    rows: list[list[str]] | None = None


class DatasetOut(BaseModel):
    id: str
    project_id: str
    name: str
    columns: list[str]
    rows: list[list[str]]
    row_count: int = 0
    # 被多少条未回收用例引用：删除是 destructive，用户得在点之前就知道后果
    used_by: int = 0
    # 绑定它的用例（含回收站里的）是否还被未回收场景扣着 → 删除必 409。
    # 与 used_by 是两个数，不能合并：徽标说 0 条用例引用而删除却 409，
    # 是 1B 加了「回收站用例仍被场景引用」这道拦截后必然出现的缺口（RF9）。
    scenario_held: bool = False
    produced: list[ProducedRef] = []


# —— 导入向导（1E T4，§11.4.6）——
# 六源（P0 Phase 2.4 / G05）：前三源是最早的文档/集合导入，har 是 D347 的浏览器录制，
# jmeter/metersphere 是从别的测试平台搬家的路（本项目要做的是"能接手存量资产"，不是"只认自己的格式"）。
# 白名单与 import_services._PARSERS 是同一件事的两面：这里管 HTTP 层收哪些 source 值
# （不收 → 422，永远不到解析器），那里管每个 source 由哪个 parse 处理。**两边必须同时改**，
# 只改一边会出现「422 说支持 / 支持但 500」这类最难查的红。
IMPORT_SOURCES = {"openapi3", "swagger2", "postman", "har", "jmeter", "metersphere"}
# D26：一期只有 跳过/覆盖 两策略——「新版本」与版本历史二期打架，按钮都不出现。
IMPORT_STRATEGIES = {"skip", "overwrite"}


class UrlAuth(BaseModel):
    """0127 P0-5：从 URL 拉取文档时的认证配置（对齐 MS ApiImport 的 authEnable + headers/query/auth）。

    - headers / query：附加到拉取请求上的头与查询参数（可空）；
    - auth_type：none / basic / bearer；basic 用 username/password，bearer 用 token。
    只用于后端代拉的 ImportPreview/同步引擎，不回显到任何出参（SyncSourceOut 只回布尔形状）。
    """

    headers: dict[str, str] | None = None
    query: dict[str, str] | None = None
    auth_type: Literal["none", "basic", "bearer"] = "none"
    username: str | None = None
    password: str | None = None
    token: str | None = None

    @model_validator(mode="after")
    def _check(self) -> UrlAuth:
        if self.auth_type == "basic" and not (self.username and self.password):
            raise ValueError("basic 认证需要 username 与 password")
        if self.auth_type == "bearer" and not self.token:
            raise ValueError("bearer 认证需要 token")
        return self


class ImportPreviewIn(BaseModel):
    """步骤①：三选一的源 + 文本/URL 二选一（URL 由后端代拉：trust_env=False/5s/2MB）。"""

    project_id: str
    source: str
    text: str | None = None
    url: str | None = None
    # 0127 P0-5：URL 认证配置（可空 = 无认证）
    url_auth: UrlAuth | None = None

    @field_validator("source")
    @classmethod
    def _s(cls, v: str) -> str:
        if v not in IMPORT_SOURCES:
            raise ValueError("source 只能是 " + "/".join(sorted(IMPORT_SOURCES)))
        return v

    @model_validator(mode="after")
    def _one_source(self) -> ImportPreviewIn:
        if bool(self.text) == bool(self.url):
            raise ValueError("text 与 url 必须二选一（粘贴文本或给 URL）")
        return self


class ImportPreviewItem(BaseModel):
    name: str
    method: str
    path: str
    request: dict[str, Any]
    source_ref: str = ""
    exists: bool = False           # 冲突（method+归一路径 撞上现有接口）
    definition_id: str | None = None


class ImportPreviewOut(BaseModel):
    new_count: int = 0
    conflict_count: int = 0
    items: list[ImportPreviewItem] = []
    errors: list[str] = []         # 解析人话列表——「下载错误报告」的数据源


class ImportCommitItem(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    method: str
    path: str = Field(min_length=1, max_length=500)
    request: dict[str, Any]
    strategy: str = "overwrite"    # skip / overwrite（仅对冲突条目有意义）
    definition_id: str | None = None  # 冲突时前端回传预览给的现有 id


class ImportCommitIn(BaseModel):
    """步骤③的载荷：整批一事务——失败条目只记账，不污染事务；崩了整体不 commit。"""

    project_id: str
    items: list[ImportCommitItem] = Field(min_length=1, max_length=500)
    # D345（§145.4）：可选归属模块。唯一写入点：手动向导与 OpenAPI 定时同步共用，
    # 新建接口落到 module_id（不填＝根节点）；覆盖既有接口不碰 module（归属由 batch_move 管）。
    # 同步腿**必须**带归属——定时没有人替你事后搬。
    module_id: str | None = None
    # D295：可选归属版本。与 module_id 同一套语义：新建接口落到它（不填＝项目默认版本
    # open+latest，实测口径见 core/versioning.resolve_version_id），覆盖既有接口不动版本。
    # 不填不等于「无版本」——导入不是「先建一批无归属的孤儿再让用户事后挂」。
    version_id: str | None = None
    # 0127 P0-5（对齐 MS ApiImport 导入模式）：
    # - mode=incrementalMerge：既有逐条策略（skip/overwrite），默认保持旧行为；
    #   mode=fullCoverage：忽略逐条 skip，命中键一律覆盖（全量覆盖语义）。
    # - cover_module：全量模式下把目标模块（payload.module_id，空=根/未分类）里本次
    #   未出现的接口移入回收站，回执 removed 报数。
    # - update_version_id：覆盖既有接口时把行更新到该版本（不填 = 保持原版本）。
    mode: Literal["incrementalMerge", "fullCoverage"] = "incrementalMerge"
    cover_module: bool = False
    update_version_id: str | None = None


class ImportFailure(BaseModel):
    name: str
    reason: str


class ImportCommitOut(BaseModel):
    ok: bool = True
    created: int = 0
    updated: int = 0
    skipped: int = 0
    failed: int = 0
    # 0127 P0-5：cover_module 全量覆盖时被移入回收站的接口数
    removed: int = 0
    failures: list[ImportFailure] = []
    produced: list[ProducedRef] = []


# —— D345 OpenAPI 在线同步源（§145）——
class SyncSourceIn(BaseModel):
    """同步源配置：url + 来源（openapi3|swagger2）+ 归属模块。

    源表刻意不存 enabled（启停唯一真相在 schedule_task.enabled，§145 记账于 models）。
    """

    project_id: str
    url: str = Field(min_length=1, max_length=500)
    source: str = "openapi3"
    module_id: str | None = None
    # 0127 P0-5：认证配置 / 导入模式 / 覆盖模块 / 覆盖更新版本（均可空，存量零回填）
    auth: UrlAuth | None = None
    import_mode: Literal["incrementalMerge", "fullCoverage"] = "incrementalMerge"
    cover_module: bool = False
    update_version_id: str | None = None

    @field_validator("source")
    @classmethod
    def _src(cls, v: str) -> str:
        if v not in ("openapi3", "swagger2"):
            raise ValueError("同步源 source 只能是 openapi3 / swagger2")
        return v


class SyncSourceOut(BaseModel):
    project_id: str
    url: str
    source: str
    module_id: str | None
    last_result: dict[str, Any] | None
    created_at: str
    updated_at: str
    id: str
    auth: dict[str, Any] | None = None
    import_mode: str = "incrementalMerge"
    cover_module: bool = False
    update_version_id: str | None = None


class SyncSourceUpdateIn(BaseModel):
    project_id: str
    source_id: str
    url: str | None = Field(default=None, min_length=1, max_length=500)
    source: str | None = None
    module_id: str | None = None
    auth: UrlAuth | None = None
    auth_set: bool = False
    import_mode: Literal["incrementalMerge", "fullCoverage"] | None = None
    cover_module: bool | None = None
    update_version_id: str | None = None
    update_version_set: bool = False


class SyncSourceDeleteIn(BaseModel):
    project_id: str
    source_id: str


class SyncRunIn(BaseModel):
    """手动「立即同步一次」（§145.2 缺口 1）：走与到点触发同一条引擎。"""

    project_id: str
    source_id: str


class SyncRunOut(BaseModel):
    ok: bool
    created: int = 0
    updated: int = 0
    failed: int = 0
    errors: list[str] = []
    reason: str | None = None


class SyncSourceListIn(BaseModel):
    project_id: str


class SyncSourceListOut(BaseModel):
    items: list[SyncSourceOut]


# —— 导出备份（1E T5）——
class ApiExportIn(BaseModel):
    """勾选（definition_ids）或全量（缺省 = 项目内全部非回收接口）。"""

    project_id: str
    definition_ids: list[str] | None = Field(default=None, max_length=500)


class ApiExportOut(BaseModel):
    """openapi 是完整 OpenAPI3 文档（前端 blob 下载）；notes = 未导出/改写的人话如实报。"""

    openapi: dict[str, Any]
    exported: int = 0
    notes: list[str] = []


# —— 接口 JMX 导出（P1⑤，2026-12-17）——
class ApiJmxExportIn(BaseModel):
    """勾选（definition_ids）或全量（缺省 = 项目内全部非回收 HTTP 接口）。与 ApiExportIn 同口径。"""

    project_id: str
    definition_ids: list[str] | None = Field(default=None, max_length=500)


class ApiJmxExportOut(BaseModel):
    """jmx 是完整 JMeter JMX 文档**文本**（XML 串，前端直接 blob 下载成 .jmx）；
    notes = 未导出/降级的人话如实报。往返自证：这份 JMX 能被 importer_jmeter.parse 原样吃回。"""

    jmx: str
    exported: int = 0
    notes: list[str] = []


class ApiTestDataGenerateIn(BaseModel):
    """P1⑦ 测试数据生成：入参一段 JSON Schema 文本（对齐 MS POST /api/test/data/generator）。
    生成是纯函数不碰库，但本平台权限是项目级的（api:def:read 是项目内权限位），故带 project_id
    做归属校验——与 ⑤ 同口径，前端调用时本来就有当前项目上下文。"""

    project_id: str
    json_schema: str = Field(min_length=1, description="JSON Schema 文本（根节点必须是对象）")


class ApiTestDataGenerateOut(BaseModel):
    """data = 按 schema 生成的测试数据（dict，前端直接展示/下载）；
    notes = 生成不了的字段逐条点名（oneOf/anyOf/非法 pattern/不支持 type 等），不谎称全部生成。"""

    data: dict = {}
    notes: list[str] = []
