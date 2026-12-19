"""JMX 解析（G07）：JMeter .jmx（XML）→ 内部执行模型，纯函数、不出路由、不碰数据库。

@services 在 services.py（perf_case_import_preview / perf_case_import_commit），
文件字节由 services.py 经 REGISTRY 的 filelib 内部服务读好后传进来——本模块只吃
`bytes` + `dict[文件名, bytes]`，方便单测直接喂夹具字节，不需要数据库和网络。

**XML 安全（XXE / 实体膨胀）**：本仓没装 defusedxml（requirements.txt 无此依赖，
加依赖动的是共享文件，不在本轮授权内）。所以用 stdlib `xml.etree.ElementTree` +
**解析前字节预扫描**：原始字节里出现 `<!DOCTYPE` 或 `<!ENTITY`（大小写不敏感、允许
其间空白）就整包拒绝，不进入解析器。依据与口径：
- ElementTree 的 expat 后端默认不外部取实体（没有 XXE 外带通道），但**内部实体展开
  生效**——"billion laughs" 这类膨胀攻击正是靠内部实体叠套，预扫描把这扇门一劳永逸
  关死。JMeter 导出 JMX 用 XStream，产物永远不带 DOCTYPE/ENTITY 声明，合法文件零误伤。
- 这与 defusedxml 的 forbid_dtd + forbid_entities 策略等价，区别只在检查发生在解析前
  （字节级）而不是解析中（回调级）——对我们的输入形态（整包字节已在手）更简单。
- 预扫描之外再加两道：字节上限 JMX_MAX_BYTES、解析后节点数上限 JMX_MAX_NODES。

**节点清单的口径**：JMeter XML 是"测试元素 + 紧随其后的 hashTree"交替的树。清单只收
**测试元素**（带 testclass 属性的元素，外加 ThreadGroup 族标签兜底）；hashTree、
elementProp、stringProp/boolProp/intProp/collectionProp 是**结构包装**，不是用户眼里的
"节点"，不进清单——它们没有支持/忽略/拒绝的语义（父元素读取时信息已被消费）。这不算
静默丢：口径写死在这里，单测钉住"每个带 testclass 的 hashTree 兄弟都恰有一条判定"。

**三张清单的归类规则（白名单制）**：
- supported：映射进了内部模型（maps_to 说明去向）。
- ignored：不改变流量形状（监听器/缓存/禁用件），或语义有偏移但不谎报流量
  （如 CookieManager 无态执行、映射不了的断言不参与判定——偏移逐条写进 reason）。
- rejected：映射不了**且会改变流量结论**（集合点、吞吐量控制器、非常规线程组、
  随机定时器、未识别元素）。预览仍完整列出，提交被阻断，用户改 JMX 后重试。
未识别的测试元素一律 rejected——宁可让用户改文件，不许我们猜语义。

JMeter 元素语义参照 MS v2.10 源码（G:/meterspher，GPLv3）performance-test 的
JmeterDocumentParser.java **读语义**（元素名、ThreadGroup.main_controller、
HTTPSampler.domain/path、请求默认值合并等属性口径），**零行代码拷贝**。
"""
from __future__ import annotations

import csv
import io
import re
from typing import Any

from app.core.errors import ApiError
from app.modules.performance.jmx_schemas import (
    CSV_MAX_BYTES,
    JMX_MAX_BYTES,
    JMX_MAX_NODES,
    ON_SAMPLE_ERRORS,
    JmxAssertion,
    JmxCsvDataset,
    JmxNode,
    JmxPreview,
    JmxSampler,
    JmxThreadGroup,
)

# ── JMeter 元素词表（概念口径来自 MS 源码，代码是自己写的） ──────────────────
THREAD_GROUP_TAGS = {"ThreadGroup", "SetupThreadGroup", "PostThreadGroup"}
HTTP_SAMPLERS = {"HTTPSamplerProxy", "HTTPSamplerBase"}
_TIMER = "ConstantTimer"
_CSV_DATASET = "CSVDataSet"        # 旧版元素（testclass=CSVDataSet）；新版 CSVDataSource 走拒绝
_HTTP_DEFAULTS = "ConfigTestElement"  # guiclass=HttpDefaultsGui 的那个

# 容器类：不改变"有哪些请求、各发多快"，子请求并入所属线程组顺序执行
_MERGE_CONTROLLERS = {
    "TestPlan": "测试计划根节点：结构容器，子节点直接参与解析",
    "TestFragmentController": "测试片段容器：结构容器，子节点直接参与解析",
    "GenericController": "简单控制器：结构容器，子请求并入线程组顺序执行",
    "LoopController": "循环控制器：引擎按线程组持续窗口驱动，控制器自身不改变流量，子请求并入顺序执行",
    "IfController": "if 控制器：引擎无变量求值层，条件不生效；子请求并入线程组顺序执行（与 JMeter 条件语义有偏移）",
    "WhileController": "while 控制器：同 if，无条件求值；子请求并入顺序执行（有偏移）",
    "TransactionController": "事务控制器：事务级聚合指标本引擎的按秒桶模型不出；子请求照常执行（偏移）",
}
_IGNORED = {
    "ResultCollector": "监听器/查看结果树：只影响 JMeter 本地展示，不改变请求流量",
    "BackendListener": "后端监听器：JMeter 侧指标外送，我们的指标自己算",
    "CookieManager": "Cookie 管理器：JMeter 会话内自动带 Cookie；本引擎每请求独立、不跨请求共享 Cookie（语义偏移，无态压测通常等价）",
    "CacheManager": "缓存管理器：JMeter 侧 HTTP 缓存模拟，本引擎不模拟缓存",
    "Arguments": "用户定义变量：静态变量表，本引擎无变量池；${var} 引用不到时按空串处理（偏移）",
    "CounterConfig": "计数器配置：无变量池，忽略；引用处按空",
    "RandomVariableConfig": "随机变量配置：同上",
    "UserParameters": "用户参数：按线程分派的参数表，无变量池，忽略",
    "JSR223PreProcessor": "JSR223 前置处理器：不执行 Groovy/JS（无脚本沙箱）。它若参与签名/鉴权会体现在执行失败里，不静默吞",
    "JSR223PostProcessor": "JSR223 后置处理器：同上，不执行脚本",
    "JSR223Sampler": "JSR223 采样器：不是 HTTP 请求，跳过（其不产流量）",
    "JDBCDataSource": "JDBC 数据源配置：压测引擎只发 HTTP，不建数据库连接",
    "Summariser": "汇总器输出配置：本地展示",
    "WorkBench": "工作台：临时容器（其子节点里的测试元素仍会被判定）",
    "ProxyControl": "HTTP 镜像/代理 recorder：录制器，不是回放元素",
}
# 白名单外的一切测试元素 → rejected；常见者给专门的可操作理由，其余走兜底
_REJECT_REASONS = {
    "CSVDataSource": "新版 CSV Data Source 暂未支持（旧版 CSVDataSet 支持），请在 JMeter 里换回旧元素",
    "UniformRandomTimer": "随机定时器只有抖动语义，引擎只有固定思考时间；请改用 ConstantTimer",
    "GaussianRandomTimer": "同 UniformRandomTimer：请改用 ConstantTimer",
    "SyncTimer": "集合点（同步计时器）：引擎无跨 worker 会合语义，映射会谎报压力形状",
    "ThroughputController": "吞吐量控制器：按比例分流映射不进并发池模型，会改变各请求的实际占比",
    "ConstantThroughputTimer": "常数吞吐量定时器：目标 RPS 驱动与固定并发驱动是两种压力模型",
    "SteppingThreadGroup": "bzm 步进线程组：分阶段加压与单一线性爬坡不同构，请改用标准 ThreadGroup",
    "ConcurrencyThreadGroup": "bzm 并发线程组：同上",
    "UltimateThreadGroup": "bzm 终极线程组：同上",
    "OnceOnlyController": "仅一次控制器：与「每 worker 在窗口内循环发请求」的语义混接会产生说不清的流量",
    "ForEachController": "foreach 控制器：依赖变量按键遍历数据集，本引擎数据集按轮次分派不按键遍历",
    "RandomController": "随机控制器：随机选分支执行，流量占比不可复现",
    "SwitchController": "切换控制器：按变量选样本，无变量求值层",
    "IncludeController": "include 控制器：跨文件引用解析不了",
    "ModuleController": "模块控制器：引用测试片段，我们的扁平模型不做引用展开",
}

_ASSERTION_CLASSES = {"ResponseAssertion", "DurationAssertion", "SizeAssertion", "JMeterAssertionElement"}


def _err(msg: str, detail: dict | None = None) -> ApiError:
    return ApiError("validation_error", msg, 422, detail or {})


# ── 安全解析 ─────────────────────────────────────────────────────────────────

_DTD_SCAN = re.compile(rb"<!\s*(?:DOCTYPE|ENTITY)", re.IGNORECASE)


def parse_xml_safe(data: bytes) -> Any:
    """安全解析：字节上限 → DTD/实体预扫描 → 解析 → 节点数上限。"""
    if len(data) > JMX_MAX_BYTES:
        raise _err(f"JMX 文件超过 {JMX_MAX_BYTES // (1024 * 1024)}MB 解析上限（实际 {len(data)} 字节）")
    if _DTD_SCAN.search(data):
        raise _err("JMX 含 DOCTYPE/ENTITY 声明，出于 XXE/实体膨胀防护整包拒绝（JMeter 导出的合法 JMX 不会带 DTD）")
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(data)
    except ET.ParseError as exc:
        raise _err("JMX 不是合法 XML：" + str(exc)[:200]) from exc
    counted = sum(1 for _ in root.iter())
    if counted > JMX_MAX_NODES:
        raise _err(f"JMX 元素数 {counted} 超过上限 {JMX_MAX_NODES}（推导口径见 jmx_schemas 模块头）")
    return root


# ── 树工具：元素与其 hashTree 子树配对 ───────────────────────────────────────

Pair = tuple[Any, list["Pair"]]


def _testclass(el: Any) -> str | None:
    return el.get("testclass") or (el.tag if el.tag in THREAD_GROUP_TAGS else None)


def _is_test_element(el: Any) -> bool:
    return _testclass(el) is not None


def _pairs(container: Any) -> list[Pair]:
    """hashTree（或 jmeterTestPlan 根）→ [(测试元素, 其子 Pair 列表)]，保持文档顺序。
    非测试元素且非 hashTree 的孩子是噪声，跳过（不是用户语义节点）。"""
    out: list[Pair] = []
    kids = list(container)
    i = 0
    while i < len(kids):
        el = kids[i]
        if _is_test_element(el):
            sub: list[Pair] = []
            if i + 1 < len(kids) and kids[i + 1].tag == "hashTree":
                sub = _pairs(kids[i + 1])
                i += 1
            out.append((el, sub))
        i += 1
    return out


def _root_pairs(root: Any) -> list[Pair]:
    if root.tag == "jmeterTestPlan":
        for child in root:
            if child.tag == "hashTree":
                return _pairs(child)
        return []
    if _is_test_element(root):
        return [(root, [])]
    return []


# ── 属性取值 ─────────────────────────────────────────────────────────────────

def _prop(el: Any, name: str, default: str = "") -> str:
    for child in el:
        if child.tag.endswith("Prop") and child.get("name") == name:
            return (child.text or "").strip()
    return default


def _num(raw: Any, default: float) -> float:
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        return default


_VAR_RE = re.compile(r"\$\{([^{}]+)\}")


def _on_sample_error(raw: Any) -> tuple[str, str | None]:
    """`ThreadGroup.on_sample_error` → (归一化词表值, 偏移说明或 None)。

    词表见 jmx_schemas.ON_SAMPLE_ERRORS（五值，MeterSphere/JMeter 都没有第六值）。三档口径：
    - 属性缺失/空串 → continue，不记偏移。JMeter 自己保存的文件会写这一项，但第三方
      导出件常省略；JMeter 缺省即 continue，MS 的下拉默认也是 continue——省略不是错误。
    - 五值之一 → 原样收。先转小写再比对：JMeter UI 写的就是全小写，大小写差异按
      JMeter 运行期同口径收编（归一化后入库），偏移说明里如实记录原值。
    - 词表外的值（第六值）→ 按 continue 执行 + 在审计 reason 里显式说明偏移，**不 reject**。
      理由：① combo 驱动的 JMeter 不会写出第六值，出现它只能来自手改/第三方生成，
      不是"JMeter 合法产物被拒"；② JMeter 运行期对不认识的失败策略值就是落到 continue
      分支（只对五个常量做特判），照 continue 跑 + 把偏移写进清单，比拒绝一个流量形状
      完全可执行的文件更符合"逐条判定、不许静默丢"的审计纪律；③ 静默 continue 才是罪，
      所以偏移必须进 reason 让用户看得见。
    """
    raw_s = ("" if raw is None else str(raw)).strip()
    if not raw_s:
        return "continue", None
    low = raw_s.lower()
    if low in ON_SAMPLE_ERRORS:
        if low != raw_s:
            return low, f"on_sample_error 原值「{raw_s}」按大小写归一化收编为「{low}」"
        return low, None
    return "continue", (f"on_sample_error 原值「{raw_s}」不在五值词表"
                        f"（{ '/'.join(ON_SAMPLE_ERRORS) }），按 JMeter 运行期兜底行为视作 continue")



def _vars_in(*texts: str) -> list[str]:
    found: list[str] = []
    for t in texts:
        for m in _VAR_RE.finditer(t or ""):
            v = m.group(1).strip()
            if v and v not in found:
                found.append(v)
    return found


def _group_schedule(el: Any) -> dict[str, Any]:
    """线程组的调度属性 + 可执行性判定（审计与抽取共用一份，保证清单与模型不打架）。

    JMeter 把循环参数放在 ThreadGroup 的子 elementProp `ThreadGroup.main_controller`
    里（LoopController.loops / LoopController.continue_forever），读 MS 源码
    JmeterDocumentParser 的线程组模板核实过这个形状；这里把两层属性合成一张表再取。
    """
    props = {c.get("name"): (c.text or "").strip() for c in el if c.tag.endswith("Prop")}
    for child in el:
        if child.tag == "elementProp" and (child.get("name") or "").startswith("ThreadGroup.main_controller"):
            for c in child:
                if c.tag.endswith("Prop") and c.get("name") is not None:
                    props.setdefault(c.get("name"), (c.text or "").strip())
    threads = int(_num(props.get("ThreadGroup.num_threads"), 1))
    ramp = _num(props.get("ThreadGroup.ramp_time"), 0)
    scheduler_on = props.get("ThreadGroup.scheduler") == "true"
    duration = int(_num(props.get("ThreadGroup.duration"), 0))
    loops = -1 if props.get("LoopController.continue_forever") == "true" else int(_num(props.get("LoopController.loops"), -1))
    on_sample_error, ose_shift = _on_sample_error(props.get("ThreadGroup.on_sample_error"))
    problems: list[str] = []
    name = el.get("testname") or "线程组"
    if threads < 1:
        problems.append(f"线程组「{name}」并发数 {threads} 非法（须 ≥1）")
    if ramp < 0:
        problems.append(f"线程组「{name}」爬坡秒数为负")
    if not scheduler_on:
        problems.append(
            f"线程组「{name}」未启用调度器（只按循环次数跑完即停）：本引擎按持续时间窗驱动，"
            "请在 JMeter 勾选「调度器」并填持续时间后重试")
    elif duration <= 0:
        problems.append(f"线程组「{name}」调度器已开但持续时间未填或为 0")
    return {"threads": max(threads, 1), "ramp": max(ramp, 0.0), "loops": loops,
            "on_sample_error": on_sample_error, "ose_shift": ose_shift,
            "duration": duration, "scheduler_on": scheduler_on, "problems": problems, "name": name}


# ── 断言翻译 ─────────────────────────────────────────────────────────────────

def _assertion_strings(el: Any) -> list[str]:
    out: list[str] = []
    for child in el.iter("collectionProp"):
        for s in child:
            if s.tag == "stringProp" and s.text and s.text.strip():
                out.append(s.text.strip())
    return out


def _assertion_translate(el: Any) -> tuple[JmxAssertion | None, str]:
    """能翻 → (断言, maps_to)；不能翻 → (None, 偏移说明)。"""
    cls = _testclass(el)
    if cls == "DurationAssertion":
        ms = _num(_prop(el, "Duration.duration"), 0)
        if ms <= 0:
            return None, "时长断言未填阈值，不参与判定"
        return JmxAssertion(type="response_time_lt", expected=ms), "response_time_lt 断言"
    if cls == "ResponseAssertion":
        strings = _assertion_strings(el)
        field = _prop(el, "Assertion.test_field")
        pat = _prop(el, "Asserion.test_strings")  # JMeter  historic 拼写（就是少个 t），照它读
        # 0129：JMeter 5.x 把匹配模式放在 Assertion.test_type（intProp，2=contains）；
        # 旧代码只读上面那个历史拼写的 Prop，永远读不到 —— 补读 test_type（不删旧路径）。
        if not pat:
            pat = _prop(el, "Assertion.test_type")
        if len(strings) != 1:
            return None, f"响应断言含 {len(strings)} 个匹配串（JMeter 是 OR 集合），本引擎单值断言翻不过去，不参与判定"
        s = strings[0]
        # 0129：JMeter 5.x 写 Assertion.response_code（小写下划线），旧代码只认驼峰
        # ResponseCode；两边都认（去下划线后小写比较，不改变旧文件的判定）。
        field_norm = field.lower().replace("_", "")
        if "responsecode" in field_norm:
            return JmxAssertion(type="status_code", expected=int(_num(s, 200))), "status_code 断言"
        contains = "2" in pat  # test_string 模式位：2=contains（读 MS 源码 JmeterDocumentParser 的口径）
        if contains and "responsedata" in field_norm:
            return JmxAssertion(type="body_contains", expected=s), "body_contains 断言"
        return None, f"响应断言字段「{field or '未知'}」/模式不在映射词表（状态码相等、响应体包含），不参与判定"
    return None, f"断言类型 {cls} 不在映射词表（状态码/响应体包含/时长），不参与判定"


# ── 采样器 ───────────────────────────────────────────────────────────────────

def _http_defaults(el: Any) -> dict[str, str]:
    """HTTP 请求默认值（ConfigTestElement/HttpDefaultsGui）→ 默认 domain/protocol/port/path。"""
    return {
        "domain": _prop(el, "HTTPSampler.domain"),
        "protocol": _prop(el, "HTTPSampler.protocol"),
        "port": _prop(el, "HTTPSampler.port"),
        "path": _prop(el, "HTTPSampler.path"),
    }


def _sampler_url(s: dict[str, str], defaults: dict[str, str]) -> str:
    domain = s["domain"] or defaults.get("domain", "")
    if not domain:
        return s["path"]  # 相对路径：执行期报"缺域名"或留给 env base_url（本轮不做 env 拼接，executor_map 里明确报错）
    protocol = s["protocol"] or defaults.get("protocol") or "http"
    port = s["port"] or defaults.get("port", "")
    path = s["path"] or defaults.get("path", "")
    if path and not path.startswith("/"):
        path = "/" + path
    return f"{protocol}://{domain}" + (f":{port}" if port else "") + path


def _build_sampler(el: Any, kids: list[Pair], headers: list[list[str]], defaults: dict[str, str]) -> JmxSampler:
    props = {c.get("name"): (c.text or "").strip() for c in el if c.tag.endswith("Prop")}
    hdrs: list[list[str]] = [list(h) for h in headers]

    def _header_rows(node: Any) -> None:
        """递归找 Header.name/Header.value 对（0129：兼容 JMeter 真实的两层 collectionProp 嵌套）。"""
        for c in list(node):
            hp = {p.get("name"): (p.text or "").strip()
                  for p in c if p.tag.endswith("Prop") and p.get("name")}
            if hp.get("Header.name"):
                hdrs[:] = [h for h in hdrs if h[0].lower() != hp["Header.name"].lower()]
                hdrs.append([hp["Header.name"], hp.get("Header.value", "")])
            _header_rows(c)

    for child in el:  # 采样器自带的 header elementProp（优先级高于作用域管理器：同名后者覆盖）
        if child.tag == "elementProp" and child.get("name") == "HTTPSampler.headers":
            _header_rows(child)
    body_type, body_content = "none", None
    if props.get("HTTPSampler.postBodyRaw") == "true":
        parts = []
        def _collect_values(node: Any) -> None:
            for item in list(node):
                v = _prop(item, "Argument.value")
                if v:
                    parts.append(v)
                _collect_values(item)

        for child in el:
            if child.tag == "elementProp" and child.get("name") == "HTTPSampler.args":
                # 0129：同样递归读（原一层读法读不到 collectionProp 里的 Argument.value）。
                _collect_values(child)
        body_content = "".join(parts)
        ctype = next((h[1] for h in hdrs if h[0].lower() == "content-type"), "")
        body_type = "json" if "json" in ctype.lower() else "text"
    else:
        # 非 raw：args 是 name/value 表单参数；GET 时 JMeter 把 args 拼进 URL——
        # 这里显式拼回查询串，执行期拿到的 url 就是 JMeter 会打的 url。
        args: dict[str, str] = {}
        def _walk_args(node: Any) -> None:
            for item in list(node):
                ap = {c.get("name"): (c.text or "").strip()
                      for c in item if c.tag.endswith("Prop") and c.get("name")}
                if ap.get("Argument.name"):
                    args[ap["Argument.name"]] = ap.get("Argument.value", "")
                _walk_args(item)

        for child in el:
            if child.tag == "elementProp" and child.get("name") == "HTTPSampler.args":
                # 0129：JMeter 真实结构是 elementProp → collectionProp → elementProp → stringProp，
                # 原实现只看一层会读空；递归读（单层结构同样命中）。
                _walk_args(child)
        if args and props.get("HTTPSampler.method", "GET").upper() in ("GET", "HEAD", "DELETE", "OPTIONS"):
            from urllib.parse import urlencode
            sep = "&" if "?" in (props.get("HTTPSampler.path") or "") else "?"
            props["HTTPSampler.path"] = (props.get("HTTPSampler.path") or "") + sep + urlencode(args)
        elif args:
            import json as _json
            body_type, body_content = "form", _json.dumps(args, ensure_ascii=False)
    think = 0
    for sub, _ in kids:
        if _testclass(sub) == _TIMER:
            think = int(_num(_prop(sub, "timer.delay"), 0))
            break
    assertions: list[JmxAssertion] = []
    for sub, _ in kids:
        if _testclass(sub) in _ASSERTION_CLASSES:
            mapped, _reason = _assertion_translate(sub)
            if mapped is not None:
                assertions.append(mapped)
    url = _sampler_url({"domain": props.get("HTTPSampler.domain", ""),
                        "protocol": props.get("HTTPSampler.protocol", ""),
                        "port": props.get("HTTPSampler.port", ""),
                        "path": props.get("HTTPSampler.path", "")}, defaults)
    return JmxSampler(
        name=el.get("testname") or el.tag,
        method=(props.get("HTTPSampler.method") or "GET").upper(),
        url=url, headers=hdrs,
        body={"type": body_type, "content": body_content},
        think_ms=max(think, 0), assertions=assertions,
        variables=_vars_in(url, body_content or "", *[h[1] for h in hdrs]),
    )


# ── CSV 数据集 ───────────────────────────────────────────────────────────────

def csv_columns(data: bytes, has_header: bool) -> list[str]:
    """公开入口（services 提交时重读列名用）。"""
    return _csv_columns(data, has_header)


def _csv_columns(data: bytes, has_header: bool) -> list[str]:
    """读字节首行当列名（has_header=True 时）。编码：utf-8-sig 失败退 gbk（Excel 中文
    导出的常见编码）；再失败按无列名返回空，让引用校验去拦。"""
    if not has_header:
        return []
    head = data[:64 * 1024]
    for enc in ("utf-8-sig", "gbk"):
        try:
            text = head.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        return []
    try:
        row = next(csv.reader(io.StringIO(text.splitlines()[0] if text.splitlines() else "")))
    except (csv.Error, StopIteration):
        return []
    return [c.strip() for c in row if c.strip()]


def _csv_dataset(el: Any, csv_bytes: dict[str, bytes]) -> JmxCsvDataset:
    props = {c.get("name"): (c.text or "").strip() for c in el if c.tag.endswith("Prop")}
    filename = props.get("filename", "")
    # JMeter 按文件名取数据集（不带目录路径）：匹配键就是 basename，不做子串猜测
    # （"login.csv" 的数据集不许吃 "user_login.csv" 的上传件）。
    basename = filename.replace("\\", "/").rsplit("/", 1)[-1]
    has_header = props.get("ignoreFirstLine", "false") == "true"
    variable_names = [v.strip() for v in props.get("variableNames", "").split(",") if v.strip()]
    data = csv_bytes.get(basename.lower())
    if data is not None and len(data) > CSV_MAX_BYTES:
        raise _err(f"CSV 资源「{basename}」超过 {CSV_MAX_BYTES // (1024 * 1024)}MB 数据集上限（实际 {len(data)} 字节）")
    columns = variable_names or _csv_columns(data or b"", has_header)
    return JmxCsvDataset(
        name=el.get("testname") or basename or "数据集", filename=filename, basename=basename,
        has_header=has_header, recycle=props.get("recycling", "true") == "true", columns=columns)


# ── 审计（三张清单） ─────────────────────────────────────────────────────────

def _audit(pairs: list[Pair], in_group: bool, nodes: list[JmxNode]) -> None:
    # 记账口写在循环外：三个逐轮字段从参数拿，不闭包捕获 for 的循环变量（B023）。
    # 元素 → 审计行的字段口径只在这里一份。
    def push(el: Any, verdict: str, reason: str, maps_to: str | None = None) -> None:
        nodes.append(JmxNode(tag=el.tag, testclass=el.get("testclass"),
                             name=el.get("testname") or "",
                             verdict=verdict, reason=reason, maps_to=maps_to))

    for el, kids in pairs:
        cls = _testclass(el) or el.tag

        if el.get("enabled") == "false":
            # JMeter 对禁用元素：采样器/线程组整块跳过；容器的孩子是否照跑各版本有出入，
            # 我们按"禁用即整块跳过"定义（口径钉在单测，不猜 JMeter 内部行为）。
            push(el, "ignored", "元素在 JMX 里已禁用（enabled=false），不产生流量；其子节点一并跳过")
            continue
        if cls in THREAD_GROUP_TAGS:
            if in_group:
                push(el, "rejected", "线程组嵌套在线程组内部：并发池模型不认嵌套，请把内层组移出")
                continue
            info = _group_schedule(el)
            if info["problems"]:
                push(el, "rejected", "；".join(info["problems"]))
            else:
                reason = (f"{info['threads']} 并发 × {info['duration']}s（爬坡 {info['ramp']}s）→ 并发池压测窗口"
                          f"；失败样本策略按「{info['on_sample_error']}」执行")
                if info["ose_shift"]:
                    reason += f"（{info['ose_shift']}）"
                push(el, "supported", reason, "thread_groups[]")
            _audit(kids, True, nodes)
            continue
        if cls in HTTP_SAMPLERS:
            if not in_group:
                push(el, "rejected", "HTTP 请求在线程组之外：没有线程组驱动它，不会发流量")
            else:
                push(el, "supported", "映射为线程组内的压测请求（method/url/headers/body/断言）", "samplers[]")
            _audit(kids, True, nodes)
            continue
        if cls == _CSV_DATASET:
            push(el, "supported", "映射为执行期数据集（按线程轮次分派行）", "csv_files[]")
            continue
        if cls == _TIMER:
            if in_group:
                push(el, "supported", "映射为所属请求的固定思考时间", "samplers[].think_ms")
            else:
                push(el, "ignored", "线程组外的定时器无请求可附着")
            continue
        if cls == _HTTP_DEFAULTS:
            push(el, "supported", "HTTP 请求默认值：域名/协议/端口/路径合并进引用它的采样器 URL", "samplers[].url")
            continue
        if cls == "HeaderManager":
            push(el, "supported", "信息头管理器：并入所属线程组内采样器的请求头", "samplers[].headers")
            _audit(kids, in_group, nodes)
            continue
        if cls in _ASSERTION_CLASSES:
            if not in_group:
                push(el, "ignored", "线程组外的断言不附着任何请求")
            else:
                mapped, maps_or_shift = _assertion_translate(el)
                if mapped is not None:
                    push(el, "supported", "翻译成执行期断言", maps_or_shift)
                else:
                    push(el, "ignored", maps_or_shift)
            continue
        if cls in _MERGE_CONTROLLERS:
            push(el, "ignored", _MERGE_CONTROLLERS[cls])
            _audit(kids, in_group, nodes)
            continue
        if cls in _IGNORED:
            push(el, "ignored", _IGNORED[cls])
            _audit(kids, in_group, nodes)
            continue
        if cls in _REJECT_REASONS:
            push(el, "rejected", _REJECT_REASONS[cls])
            _audit(kids, in_group, nodes)
            continue
        push(el, "rejected", f"未识别的测试元素 {cls}（白名单制：不猜语义，请移除或替换后重试）")
        _audit(kids, in_group, nodes)


# ── 抽取（与审计同一棵树、同一套词表——预览即落库） ──────────────────────────

def _extract(pairs: list[Pair], csv_bytes: dict[str, bytes], groups: list[JmxThreadGroup],
             datasets: list[JmxCsvDataset], defaults: dict[str, str],
             headers: list[list[str]]) -> None:
    for el, kids in pairs:
        cls = _testclass(el) or el.tag
        if el.get("enabled") == "false":
            continue  # 与 _audit 同口径：禁用即整块跳过
        if cls in THREAD_GROUP_TAGS:
            info = _group_schedule(el)
            samplers, local_datasets = _extract_group(kids, csv_bytes, defaults, headers)
            groups.append(JmxThreadGroup(
                name=info["name"], threads=info["threads"], ramp_seconds=info["ramp"],
                loops=info["loops"], duration_seconds=info["duration"] or 1,
                on_sample_error=info["on_sample_error"], samplers=samplers))
            for d in local_datasets:
                if not any(x.name == d.name for x in datasets):
                    datasets.append(d)
            continue
        if cls == _HTTP_DEFAULTS:
            merged = dict(defaults)
            merged.update({k: v for k, v in _http_defaults(el).items() if v})
            _extract(kids, csv_bytes, groups, datasets, merged, headers)
            continue
        if cls == "HeaderManager":
            extra = list(headers)
            for item in el:
                if item.tag == "elementProp":
                    hp = {c.get("name"): (c.text or "").strip() for c in item if c.tag.endswith("Prop")}
                    if hp.get("Header.name"):
                        extra = [h for h in extra if h[0].lower() != hp["Header.name"].lower()]
                        extra.append([hp["Header.name"], hp.get("Header.value", "")])
            _extract(kids, csv_bytes, groups, datasets, defaults, extra)
            continue
        _extract(kids, csv_bytes, groups, datasets, defaults, headers)


def _extract_group(kids: list[Pair], csv_bytes: dict[str, bytes], defaults: dict[str, str],
                   headers: list[list[str]]) -> tuple[list[JmxSampler], list[JmxCsvDataset]]:
    samplers: list[JmxSampler] = []
    datasets: list[JmxCsvDataset] = []

    def walk(pairs: list[Pair], sc_headers: list[list[str]], sc_defaults: dict[str, str]) -> None:
        for el, sub in pairs:
            cls = _testclass(el) or el.tag
            if el.get("enabled") == "false":
                continue
            if cls in HTTP_SAMPLERS:
                samplers.append(_build_sampler(el, sub, sc_headers, sc_defaults))
                walk(sub, sc_headers, sc_defaults)
            elif cls == _CSV_DATASET:
                datasets.append(_csv_dataset(el, csv_bytes))
            elif cls == "HeaderManager":
                extra = list(sc_headers)
                for item in el:
                    if item.tag == "elementProp":
                        hp = {c.get("name"): (c.text or "").strip() for c in item if c.tag.endswith("Prop")}
                        if hp.get("Header.name"):
                            extra = [h for h in extra if h[0].lower() != hp["Header.name"].lower()]
                            extra.append([hp["Header.name"], hp.get("Header.value", "")])
                walk(sub, extra, sc_defaults)
            elif cls == _HTTP_DEFAULTS:
                merged = dict(sc_defaults)
                merged.update({k: v for k, v in _http_defaults(el).items() if v})
                walk(sub, sc_headers, merged)
            else:
                walk(sub, sc_headers, sc_defaults)

    walk(kids, headers, defaults)
    return samplers, datasets


# ── 入口 ─────────────────────────────────────────────────────────────────────

def parse_jmx(data: bytes, *, source_file: str = "",
              csv_bytes: dict[str, bytes] | None = None) -> JmxPreview:
    """JMX 字节 → JmxPreview（预览响应 = commit 入参，同一模型同一份数据）。

    csv_bytes：{文件名（不分大小写）→ 原始字节}，由 services.py 经 filelib 读好传入；
    用于按 CSVDataSet.filename 的 basename 回填列名。缺文件不报错——列留空，
    提交时若采样器引用了对应变量会被 executor_map 的列校验拦住。
    """
    root = parse_xml_safe(data)
    pairs = _root_pairs(root)
    nodes: list[JmxNode] = []
    _audit(pairs, False, nodes)
    groups: list[JmxThreadGroup] = []
    datasets: list[JmxCsvDataset] = []
    _extract(pairs, {k.lower(): v for k, v in (csv_bytes or {}).items()}, groups, datasets, {}, [])
    if not groups:
        raise _err("JMX 里没有可执行的线程组（至少需要一个启用调度器的 ThreadGroup）",
                   {"nodes": [n.model_dump() for n in nodes[:200]]})
    counts = {"supported": 0, "ignored": 0, "rejected": 0}
    for n in nodes:
        counts[n.verdict] += 1
    return JmxPreview(
        source_file=source_file, thread_groups=groups, csv_datasets=datasets, nodes=nodes,
        counts=counts, has_rejects=counts["rejected"] > 0)


# ── 导出 JMX（0129，对齐 MS get-jmx-content / export/jmx）──────────────────────

def _xml_attr(v: object) -> str:
    from xml.sax.saxutils import quoteattr
    return quoteattr("" if v is None else str(v))


def _xml_text(v: object) -> str:
    from xml.sax.saxutils import escape
    return escape("" if v is None else str(v))


def _split_url(url: str) -> tuple[str, str, str, str]:
    """URL → (protocol, domain, port, path)，供 JMeter HTTPSamplerProxy 的四个字段。"""
    from urllib.parse import urlsplit
    try:
        p = urlsplit(url or "")
    except ValueError:
        return "http", "", "", url or ""
    return (p.scheme or "http", p.hostname or "", str(p.port or ""),
            (p.path or "/") + (("?" + p.query) if p.query else ""))


def export_jmx(case: dict) -> str:
    """用例配置 → JMeter .jmx（XML 文本）。纯函数，无 IO/DB。

    覆盖：TestPlan、ThreadGroup（并发/爬坡/调度窗口或迭代次数/失败策略）、
    HTTPSamplerProxy（method/url/headers/body）、ConstantTimer、ResponseAssertion /
    DurationAssertion、CSVDataSet（文件名取 file_id 或 basename）。
    **不覆盖**：MeterSphere 私有的监控器/资源池/JMeter properties/System properties
    —— JMeter 没有对应标准元素；它们保留在高级配置里（导出文件不为不可表达的东西
    伪造假节点）。导出产物可被本仓 parse_jmx 回读（DURATION 模式的组带调度器）。
    """
    lc = case.get("load_config") or {}
    adv = case.get("advanced_config") or {}
    source = (case.get("source") or "request").lower()
    overrides = {str(g.get("name")): g for g in (lc.get("groups") or []) if isinstance(g, dict)}

    def render_sampler(smp: dict) -> list[str]:
        proto, domain, port, path = _split_url(str(smp.get("url") or ""))
        lines = [
            '<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" '
            'testname=' + _xml_attr(smp.get("name") or "HTTP请求") + ' enabled="true">',
            '<stringProp name="HTTPSampler.domain">' + _xml_text(domain) + '</stringProp>',
            '<stringProp name="HTTPSampler.port">' + _xml_text(port) + '</stringProp>',
            '<stringProp name="HTTPSampler.protocol">' + _xml_text(proto) + '</stringProp>',
            '<stringProp name="HTTPSampler.path">' + _xml_text(path) + '</stringProp>',
            '<stringProp name="HTTPSampler.method">'
            + _xml_text((smp.get("method") or "GET").upper()) + '</stringProp>',
        ]
        headers = smp.get("headers") or []
        if headers:
            lines.append('<elementProp name="HTTPSampler.headers" elementType="HeaderManager">')
            lines.append('<collectionProp name="HeaderManager.headers">')
            for h in headers:
                if not isinstance(h, (list, tuple)) or len(h) < 2:
                    continue
                lines.append('<elementProp name="" elementType="Header">')
                lines.append('<stringProp name="Header.name">' + _xml_text(h[0]) + '</stringProp>')
                lines.append('<stringProp name="Header.value">' + _xml_text(h[1]) + '</stringProp>')
                lines.append('</elementProp>')
            lines.append('</collectionProp></elementProp>')
        body = smp.get("body") or {}
        btype, content = body.get("type"), body.get("content")
        if content and btype != "none":
            lines += [
                '<boolProp name="HTTPSampler.postBodyRaw">true</boolProp>',
                '<elementProp name="HTTPSampler.args" elementType="Arguments">',
                '<collectionProp name="Arguments.arguments">',
                '<elementProp name="" elementType="HTTPArgument">',
                '<stringProp name="Argument.value">' + _xml_text(content) + '</stringProp>',
                '</elementProp></collectionProp></elementProp>',
            ]
        else:
            lines += ['<boolProp name="HTTPSampler.postBodyRaw">false</boolProp>',
                      '<elementProp name="HTTPSampler.args" elementType="Arguments" />']
        lines.append('</HTTPSamplerProxy>')
        return lines

    def render_assertion(a: dict) -> str:
        typ = a.get("type")
        if typ == "response_time_lt":
            return ('<DurationAssertion guiclass="DurationAssertionGui" '
                    'testclass="DurationAssertion" testname="时长断言" enabled="true">'
                    '<stringProp name="Duration.duration">' + _xml_text(a.get("expected"))
                    + '</stringProp>'
                    '</DurationAssertion>')
        if typ == "status_code":
            return ('<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" '
                    'testname="响应码断言" enabled="true">'
                    '<collectionProp name="Asserion.test_strings">'
                    '<stringProp name="' + _xml_text(a.get("expected")) + '">'
                    + _xml_text(a.get("expected")) + '</stringProp></collectionProp>'
                    '<stringProp name="Assertion.test_field">Assertion.response_code</stringProp>'
                    '</ResponseAssertion>')
        if typ == "body_contains":
            return ('<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" '
                    'testname="响应体断言" enabled="true">'
                    '<collectionProp name="Asserion.test_strings">'
                    '<stringProp name="' + _xml_text(a.get("expected")) + '">'
                    + _xml_text(a.get("expected")) + '</stringProp></collectionProp>'
                    '<stringProp name="Assertion.test_field">Assertion.response_data</stringProp>'
                    '<intProp name="Assertion.test_type">2</intProp>'
                    '</ResponseAssertion>')
        return ''

    def group_block(name: str, g: dict, samplers: list[dict]) -> tuple[str, str]:
        """返回 (ThreadGroup 标签与属性, hashTree 子内容块)。"""
        mode = str(g.get("mode") or "DURATION").upper()
        threads = int(g.get("threads") or 1)
        ramp = float(g.get("ramp_seconds") or 0)
        duration = int(g.get("duration_seconds") or 1)
        iterations = g.get("iterations")
        ose = str(g.get("on_sample_error") or "continue")
        if mode == "ITERATION" and iterations:
            sched, loops, forever = "false", int(iterations), "false"
        else:
            sched, loops, forever = "true", -1, "true"
        head = (
            '<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" '
            'testname=' + _xml_attr(name) + ' enabled="true">'
            '<stringProp name="ThreadGroup.on_sample_error">' + _xml_text(ose) + '</stringProp>'
            '<elementProp name="ThreadGroup.main_controller" elementType="LoopController" '
            'guiclass="LoopControlPanel" testclass="LoopController" testname="Loop Controller">'
            '<boolProp name="LoopController.continue_forever">' + forever + '</boolProp>'
            '<stringProp name="LoopController.loops">' + str(loops) + '</stringProp>'
            '</elementProp>'
            '<stringProp name="ThreadGroup.num_threads">' + str(threads) + '</stringProp>'
            '<stringProp name="ThreadGroup.ramp_time">' + _xml_text(ramp) + '</stringProp>'
            '<boolProp name="ThreadGroup.scheduler">' + sched + '</boolProp>'
            '<stringProp name="ThreadGroup.duration">' + str(duration) + '</stringProp>'
            '<stringProp name="ThreadGroup.delay">0</stringProp>'
            '</ThreadGroup>'
        )
        inner: list[str] = []
        for smp in samplers:
            # 采样器子树：ConstantTimer / 断言挂在采样器的 hashTree 里（本仓 parse_jmx 的读取口径，
            # 也是 JMeter 采样器下挂定时器/断言的形态）。
            sub: list[str] = []
            think = int(smp.get("think_ms") or 0)
            if think > 0:
                sub.append('<ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" '
                           'testname="思考时间" enabled="true">'
                           '<stringProp name="timer.delay">' + str(think) + '</stringProp>'
                           '</ConstantTimer>')
            for a in (smp.get("assertions") or []):
                rendered = render_assertion(a)
                if rendered:
                    sub.append(rendered)
            inner.append(''.join(render_sampler(smp))
                         + '<hashTree>' + ''.join(x + '<hashTree />' for x in sub) + '</hashTree>')
        inner_xml = ''.join(el + '<hashTree />' for el in inner)
        return head, inner_xml

    groups: list[tuple[str, dict, list[dict]]] = []
    if source == "request":
        base_sampler = {
            "name": (case.get("name") or "请求"), "method": case.get("method") or "GET",
            "url": case.get("url") or "", "headers": case.get("headers") or [],
            "body": case.get("body") or {"type": "none", "content": None},
            "think_ms": int(float(case.get("think_time_seconds") or 0) * 1000),
            "assertions": case.get("assertions") or [],
        }
        lc_groups = [g for g in (lc.get("groups") or []) if isinstance(g, dict)]
        if lc_groups:
            for g in lc_groups:
                groups.append((str(g.get("name") or "线程组"), g, [base_sampler]))
        else:
            g = {"mode": "DURATION", "threads": case.get("concurrency") or 1,
                 "ramp_seconds": case.get("ramp_up_seconds") or 0,
                 "duration_seconds": case.get("duration_seconds") or 1,
                 "on_sample_error": case.get("on_sample_error") or "continue"}
            groups.append(("线程组", g, [base_sampler]))
    else:
        for raw in (case.get("thread_groups") or []):
            if not isinstance(raw, dict):
                continue
            g = dict(raw)
            ov = overrides.get(str(g.get("name") or ""), {})
            for k, v in ov.items():
                if v is not None and k != "name":
                    g[k] = v
            groups.append((str(g.get("name") or "线程组"), g,
                           [s for s in (g.get("samplers") or []) if isinstance(s, dict)]))

    parts: list[str] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">',
        '<hashTree>',
        '<TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname='
        + _xml_attr(case.get("name") or "测试计划") + ' enabled="true">',
        '<elementProp name="TestPlan.user_defined_variables" elementType="Arguments" '
        'guiclass="ArgumentsPanel" testclass="Arguments" testname="用户定义的变量">',
        '<collectionProp name="Arguments.arguments">',
    ]
    for row in (adv.get("params") or []):
        if isinstance(row, dict) and row.get("name") and row.get("enable", True) is not False:
            parts.append('<elementProp name=' + _xml_attr(row["name"]) + ' elementType="Argument">'
                         '<stringProp name="Argument.name">' + _xml_text(row["name"]) + '</stringProp>'
                         '<stringProp name="Argument.value">' + _xml_text(row.get("value") or "")
                         + '</stringProp></elementProp>')
    parts += ['</collectionProp></elementProp>', '</TestPlan>', '<hashTree>']
    for name, g, samplers in groups:
        head, inner_xml = group_block(name, g, samplers)
        parts += [head, '<hashTree>', inner_xml, '</hashTree>']
    csv_cfgs = adv.get("csv_configs") or {}
    for entry in (case.get("csv_files") or []):
        if not isinstance(entry, dict):
            continue
        fname = str(entry.get("basename") or entry.get("name") or "")
        if not fname:
            continue
        cfg = csv_cfgs.get(entry.get("name") or "") or {}
        has_header = cfg.get("csv_has_header", entry.get("has_header", True))
        recycle = cfg.get("recycle", entry.get("recycle", True))
        cols = entry.get("columns") or []
        parts += [
            '<CSVDataSet guiclass="TestBeanGUI" testclass="CSVDataSet" testname='
            + _xml_attr(entry.get("name") or fname) + ' enabled="true">',
            '<stringProp name="filename">' + _xml_text(fname) + '</stringProp>',
            '<stringProp name="variableNames">' + _xml_text(",".join(str(c) for c in cols))
            + '</stringProp>',
            '<stringProp name="ignoreFirstLine">' + ("true" if has_header else "false")
            + '</stringProp>',
            '<stringProp name="recycling">' + ("true" if recycle else "false") + '</stringProp>',
            '</CSVDataSet>', '<hashTree />',
        ]
    parts += ['</hashTree>', '</hashTree>', '</jmeterTestPlan>']
    return "\n".join(parts)
