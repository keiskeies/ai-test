"""D422 失败可解释性：失败类型词表的**唯一真源**（失败类型 key + 中文标签 + 下一步建议）。

为什么住在 `app/shared/`（同 `shared/adb_errors.py`、`shared/fake_error.py` 的裁定）：
失败归因的读者横跨 execution（save_run / 报告 / 列表）、scenario（runner/orchestration）、
ui_test、adb_test 四个模块。契约 4（`pyproject.toml:249`）禁的是 `app.modules.*` 互引，
`app.shared` 不在其列——放任何一个业务模块都会逼其他三个破契约或各自抄一份，
抄的那份必然漂（本仓「同一枚举多端镜像」轴的教训）。

判定纪律（这是本模块的全部主张）：

- **只认执行侧真实存在的信号**（run 终态 status、定论时写进 `run_record.error` 的
  句子、断言结果行）。每条规则的判定依据都写成注释并能在源码里找到出处；
  信号不足时返回 `None`（未判定），**绝不硬猜**。
- 规则是**有序表**，第一条命中即结论（同 `adb_errors._RULES` 的形状）。顺序即优先级：
  资产/配置缺失先于网络失败——「环境未配置数据源」的句子哪怕裹着连接字样，
  根因也是配置；崩溃前缀先于断言字样——引擎炸穿的消息可能顺带提到断言；
  执行机缺依赖先于配置缺失——「未安装 X 依赖，无法执行 …」的「无法执行」说的是
  机器缺件，不是用例缺配置。
- `None` 不是「无失败」：`run_record.failure_kind` 为 NULL 的行 = 「未判定」
  （含词表落地前的全部存量行，迁移 0092 不回填）。分布端点把 NULL 单列成
  「未分类」桶，不并入任何具名类型。
- `FAILURE_KIND_PATTERN` 是给前端与测试的锚（同 `fake_error.SUBJECT_PATTERN` 的用法）：
  `web/src/shared/failureVocab.ts` 从后端源码抠这个 pattern 对表，词表改动必红测试。
"""
from __future__ import annotations

from collections.abc import Callable

# 词表键的唯一写法在此钉死；迁移 0092 的列宽 String(32) 必须容得下最长键。
# 「哪些状态会写值」：failed / error（判定表）与 cancelled（状态事实直写），
# passed / fake_error / queued / running 永远 NULL——fake_error 有自己的状态，
# 不是「失败的子类」（D325 口径：它既不计通过也不计失败）。
FAILURE_KIND_PATTERN = ("^(timeout|network_error|http_status|assertion_failed"
                        "|selector_not_found|script_error|env_unavailable"
                        "|config_missing|interrupted|cancelled)$")

# 键的枚举序 = 分布桶展示的固定序（前端不排序，两端口径同一份表）。
FAILURE_KINDS: tuple[str, ...] = (
    "timeout", "network_error", "http_status", "assertion_failed",
    "selector_not_found", "script_error", "env_unavailable", "config_missing",
    "interrupted", "cancelled",
)

# NULL（未判定）在分布桶里的展示名——不是词表键（不进 pattern），只用于聚合展示。
UNCLASSIFIED_KEY = "unknown"
UNCLASSIFIED_LABEL = "未分类（存量未判定或信号不足）"

FAILURE_KIND_LABELS: dict[str, str] = {
    "timeout": "超时",
    "network_error": "网络/连接失败",
    "http_status": "HTTP 状态码不符",
    "assertion_failed": "断言未通过",
    "selector_not_found": "页面元素定位失败",
    "script_error": "脚本执行失败",
    "env_unavailable": "执行环境不可用",
    "config_missing": "配置或依赖缺失",
    "interrupted": "执行中断/引擎异常",
    "cancelled": "已取消",
}

# 「下一步建议」：只说**这一类**失败的处置动作，不复读错误原文。
FAILURE_KIND_SUGGESTIONS: dict[str, str] = {
    "timeout": "确认被测服务响应是否变慢或网络拥塞；确属慢接口可上调步骤/运行的超时上限。",
    "network_error": "确认目标地址、端口与防火墙；服务未起或地址写错时先修可达性，再重跑。",
    "http_status": "对比期望与实际状态码：是被测行为变了（更新断言）还是接口真坏了（提缺陷）。",
    "assertion_failed": "逐条看未通过的断言（期望 vs 实际），判定是断言过期还是功能回归。",
    "selector_not_found": "页面结构可能改版：用元素库/录制重新核对定位器，再重跑该步。",
    "script_error": "看脚本原文与报错行；沙箱内异常或环境脚本语法错都在这里。",
    "env_unavailable": "检查执行机自身：浏览器/chromium、协议驱动、Python 依赖、环境绑定是否就绪。",
    "config_missing": "按错误原文补齐缺失项：环境连接、变量、脚本正文、用例本体。",
    "interrupted": "执行进程被杀或引擎抛穿：查看是否超时被回收/服务重启，必要时重跑。",
    "cancelled": "有人取消了这次运行；如需结论请重新执行。",
}

# 会写归因值的运行状态（fake_error 不在此列：它不是失败子类，见上）。
# 与 workbench 的 FAIL_STATUSES=("failed","error") 权威**不冲突**：那条管「什么算失败」，
# 本表管「失败/取消的行怎么归因」；cancelled 有值只为分布桶说得清「取消不是失败」。
WRITTEN_STATUSES: tuple[str, ...] = ("failed", "error", "cancelled")

# flaky 判定的「既过又败」两桶（同 workbench/services.py FAIL_STATUSES 口径）：
# fake_error 与 cancelled **两桶都不进**（D325：误报不计通过也不计失败；
# 取消没给出质量结论）。它们占窗口样本位，但不会把一条链路推成「疑似不稳定」。
FLAKY_PASS_STATUSES: tuple[str, ...] = ("passed",)
FLAKY_FAIL_STATUSES: tuple[str, ...] = ("failed", "error")
# 窗口内算「一次已完成样本」的状态（queued/running 不算）。
FLAKY_SAMPLE_STATUSES: tuple[str, ...] = (
    "passed", "failed", "error", "fake_error", "cancelled")

# flaky 窗口的样本地板：少于这个数，一次「配置改坏了又改回来」的抖动就会冒充
# 随机不稳定，判定没有统计资格（推导见 failure_services 的 N 注释）。
FLAKY_MIN_SAMPLES = 5


def _has(*frags: str) -> Callable[[str], bool]:
    def check(msg: str) -> bool:
        return any(f in msg for f in frags)
    return check


def _starts(*prefixes: str) -> Callable[[str], bool]:
    def check(msg: str) -> bool:
        return any(msg.startswith(p) for p in prefixes)
    return check


# 有序规则表：(key, 谓词)，第一条命中即结论。谓词只吃「定论句」——各执行链在
# 状态被定论的那一刻写进 run_record.error 的那句话（或 RunResult.error）。
# 每条注释标出信号句子的源码出处；改句子措辞的 PR 必须同批改这里（测试
# test_d422_failure_kind 用逐字信号样本钉住每条规则）。
_RULES: tuple[tuple[str, Callable[[str], bool]], ...] = (
    # —— 引擎/进程级炸穿。这些消息可能顺带提到断言/超时字样，但根因是「没跑完」，
    #    所以排在最前。出处：runner.py「运行异常：」、orchestration.py「执行异常：」、
    #    runner.run_single_step「重跑异常：」、execution.services.settle_dead_run
    #    「执行进程中断」、handlers.py「步骤执行异常：」（handler 抛被引擎吸收后，
    #    消息经 _top_status 原样成为 run 定论句——不配前缀的话这类引擎抛全落未分类，
    #    而标签「执行中断/引擎异常」说的正是它）。
    ("interrupted", _starts("运行异常：", "执行异常：", "重跑异常：", "执行进程中断",
                            "步骤执行异常：")),
    # —— 设备等待超时：必须抢在 config_missing 之前。adb 的这条定论句从 _finish_error
    #    出去、前缀恰好是「用例不可执行：等待(空闲)设备超时…」——前缀形似配置缺失，
    #    事实是 max_runtime_ms 到点，与 runner 的「运行超时」同一件事，归 timeout 才一致。
    ("timeout", _has("等待设备超时", "等待空闲设备超时")),
    # —— 设备被别的 run 瞬时占用（adb debug「调试不排队」腿同走 _finish_error，前缀
    #    也是「用例不可执行：」）：等它空闲再跑是事实，「补配置」不是——归环境不可用。
    ("env_unavailable", _has("正被占用")),
    # —— 执行机自身坏了（不是被测系统、也不是配置项）：「环境不可用：」（runner 环境解析腿）、
    #    「浏览器启动失败（检查 chromium…）」（ui_core）、「缺少数据库驱动」（sql_exec.py）、
    #    「未安装 X 依赖，无法执行 … 请求」（ssh_exec.py / ws_exec.py / mqtt_exec.py 等）。
    #    必须抢在 config_missing 之前：「未安装 asyncssh 依赖，无法执行 SSH 请求」句子带
    #    「无法执行」字样，按配置腿判会把「执行机没装依赖」说成「用例缺配置」——
    #    处置动作完全不同（pip install vs 改用例），归 env 才是那句话的事实。
    ("env_unavailable", _has(
        "环境不可用：", "浏览器启动失败", "缺少数据库驱动", "未安装")),
    # —— 配置/资产缺失：跑之前就知道缺东西。出处：ui/adb debug_services
    #    「用例不可执行：」「UI/ADB 用例不存在或已被回收」「场景不存在或已被删除」
    #    「debug 运行缺少入队时的图快照」；handlers.py「缺少变量：${」「脚本步骤缺少正文」；
    #    protocols.py「环境未配置 … 连接/数据源」「… 缺少 host/connection」；
    #    「既没有口令也没有私钥」（认证配置缺）；case_services「接口定义缺少请求配置，无法执行」
    #    （「无法执行」腿在协议依赖腿之后：同一句里先排掉「未安装 … 依赖」的执行机口径）。
    ("config_missing", _has(
        "用例不可执行：", "环境未配置", "缺少变量：${", "脚本步骤缺少正文",
        "缺少入队时的图快照", "不存在或已被回收", "场景不存在或已被删除",
        "缺少 host", "缺少 connection", "缺少连接", "没有口令也没有私钥",
        "SQL 语句不能为空", "无法执行")),
    # —— UI 定位失败：ui_core「定位器 … 没找到，超时 Ns」——句子带「超时」字样但
    #    根因是定位器失效，必须抢在 timeout 规则之前。
    ("selector_not_found", _has("定位器 ", "没找到")),
    # —— 脚本报错：handlers.py「脚本执行失败：」「环境前置/后置脚本失败：」；
    #    沙箱断言腿「断言不成立：」是**业务结论**不是脚本崩，不进这条（归 assertion 族）。
    ("script_error", _starts("脚本执行失败：", "环境前置脚本失败：", "环境后置脚本失败：")),
    # —— 超时：runner「运行超时」、ui_core「已达 max_runtime_ms 上限」、adb「等待(空闲)设备超时」、
    #    tcp「TCP 连接/读取/发送超时」、dubbo「连接超时/等待响应超时」、ws「建连超时」、
    #    httpx 异常类名（execution.core 以 type(e).__name__ + ": " 落进 error）。
    #    抢在 network_error 前：「TCP 连接超时」带「连接」字样，事实是超时不是拒连。
    ("timeout", _has(
        "运行超时", "连接超时", "读取超时",
        "发送超时", "响应超时", "超时上限", "ConnectTimeout", "ReadTimeout",
        "WriteTimeout", "PoolTimeout")),
    # —— 网络/传输失败：execution.core 以「ConnectError: …」落 httpx 拒连；handlers
    #    error_prefix「请求失败：」；ssh/mqtt/amqp/tcp/ws/dubbo 执行器的「连接失败」
    #    「握手失败」「未收到任何数据」。ConnectError 类名先于通用前缀（更具体的信号）。
    ("network_error", _has(
        "ConnectError", "ConnectionReset", "连接失败", "握手失败", "请求失败",
        "未收到任何数据")),
    # —— HTTP 状态码不符：handlers._describe_assertions 的定论句带断言类型
    #    （「N/M 条断言未通过：status_code 期望 X 实际 Y」）。这是消息里**唯一**
    #    能区分断言子类的真实信号；其余类型统一归 assertion_failed。
    ("http_status", _has("未通过：status_code")),
    # —— 断言族兜底（消息腿）：「N/M 条断言未通过」「断言不成立：」（沙箱断言腿）。
    ("assertion_failed", _has("断言未通过", "断言不成立")),
)


def classify_failure(*, status: str, message: str | None = None,
                     assertions: list[dict] | None = None) -> str | None:
    """按执行侧**已有**信号归因失败类型；判不了返回 None（未判定，不许硬猜）。

    - `status`：run 终态。只有 failed/error 走判定表，cancelled 是状态事实直写
      `cancelled`，其余状态（passed/fake_error/queued/running）返回 None。
    - `message`：定论那一刻写进 run_record.error 的句子（各链路的终态消息，
      截断与否无关——规则全部用 contains/startswith 匹配前缀段）。
    - `assertions`：断言结果行（execution.core.RunResult.assertions 的形状：
      [{type, passed, …}]）。仅当消息腿全部落空时启用：api 调试的 failed 常常
      没有 error 消息（ok=True、纯断言不过），此时未通过行的 type 是唯一信号；
      首条未通过行 status_code ⇒ http_status，其余类型 ⇒ assertion_failed。
      误报行（passed=True）不参与——它不是未通过行。

    信号全部落空 ⇒ None：宁可显示「未分类」，也不给一个说不出依据的标签。
    """
    if status == "cancelled":
        return "cancelled"
    if status not in ("failed", "error"):
        return None
    msg = message or ""
    if msg:
        for key, pred in _RULES:
            if pred(msg):
                return key
    if assertions:
        for row in assertions:
            if isinstance(row, dict) and not row.get("passed"):
                return "http_status" if str(row.get("type")) == "status_code" \
                    else "assertion_failed"
    return None


__all__ = [
    "FAILURE_KINDS", "FAILURE_KIND_LABELS", "FAILURE_KIND_PATTERN",
    "FAILURE_KIND_SUGGESTIONS", "FLAKY_FAIL_STATUSES", "FLAKY_MIN_SAMPLES",
    "FLAKY_PASS_STATUSES", "FLAKY_SAMPLE_STATUSES", "UNCLASSIFIED_KEY",
    "UNCLASSIFIED_LABEL", "WRITTEN_STATUSES", "classify_failure",
]
