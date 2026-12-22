"""step_graph 协议与保存期校验（设计 §7.4）：纯函数、无 DB、无 IO。

画布保存与 Agent 建场景都调 validate()，所以「界面能保存的图」与「引擎能跑的图」
是同一份口径，不存在第二套校验。对外唯一契约：**任何输入都返回 issue 列表，绝不抛
异常** —— step_graph 是前端自由 JSON，畸形图必须是 422 里的可读问题，不是 500。

两套深度口径刻意不同：树深度按执行递归算（if 的分支容器也占一层，因为「进 if → 选
分支 → 跑 children」确实多走一层）；key 的点号段数由画布命名决定，另设上限。两者都
不是随便取的数字，各自的理由写在对应的 issue 文案里。
"""
from __future__ import annotations

import copy
import re
from collections.abc import Callable, Iterator
from typing import Any, TypeGuard

from app.shared.amqp_exec import AMQP_EXCHANGE_TYPES, AMQP_OPERATIONS
from app.shared.dubbo_exec import DUBBO_SERIALIZATIONS
from app.shared.extract import EXTRACT_EXPR_TYPES
from app.shared.mqtt_exec import MQTT_OPERATIONS
from app.shared.pairs import pair_problems
from app.shared.tcp_exec import ENCODINGS, READ_MODES
from app.shared.ws_exec import RECEIVE_MODES as WS_RECEIVE_MODES

KINDS = frozenset({
    "api_case", "ui_case", "adb_case", "http_direct", "sleep", "loop", "if", "foreach",
    "break", "continue", "script", "extract", "assert", "set_var", "group", "scenario",
    "sql_request", "tcp_request", "ws_request", "ssh_request",
    "mqtt_request", "amqp_request", "dubbo_request",
    # W1（MeterSphere 全功能复刻）：事务控制器 / 自定义请求 / JDBC 前后置 / JSR223 前后置。
    "transaction", "customize",
    "jdbc_pre", "jdbc_post", "jsr223_pre", "jsr223_post",
})
# D338：scenario 是「叶子形状的容器」——它不占 CONTAINER_KINDS（children 照样非法，
# 子步骤在子场景自己的图里），但它的执行深度、步骤键、展开量都要跨图才算得清，
# 所以口径全在 check_scenario_refs()，见该函数文案。
# R48：一期 kind 白名单=全集，缺执行器的 kind 保存期就拦，别让场景跑到第 7 步才告诉
# 用户这一步没人执行。1C T10 摘掉 ui_case、1D T8 摘掉 adb_case（两侧执行器都已注册），
# 字典清空但机制保留：这一处与 engine/handlers.py 的 PENDING_KINDS、handlers 注册表
# 三处成对，未来批次再拦新 kind 时三处一起写。
BLOCKED_1B: dict[str, str] = {}
MAX_DEPTH = 10
MAX_KEY_LENGTH = 64  # = run_step_result.step_key 列宽
MAX_KEY_SEGMENTS = 10
MAX_KEY_SEGMENT_LENGTH = 40
MAX_EXPANSION = 500  # §8.6 数据集行数 × 外层循环次数

# W1：transaction（事务）与 customize（自定义请求）都是子步骤走 children 的容器，
# 与 group 同款串行执行；区别在语义与报告聚合（transaction 聚合时长/成功率）。
CONTAINER_KINDS = frozenset({"loop", "foreach", "if", "group", "transaction", "customize"})
# api/ui/adb 三类资产引用。刻意**不含** scenario：这条轴的含义是「资产 → 谁引用了它」
# 的反查（export/import 的 _REF_KINDS、scenario_references 都按它分桶），子场景的反查
# 走 check_scenario_refs 与 D338 ③ 的场景级反查，不混进资产轴。
REF_KINDS = frozenset({"api_case", "ui_case", "adb_case"})
SCENARIO_KIND = "scenario"
# scenario 与 REF_KINDS 一样「缺 ref 就没得跑」，但反查轴不同（见上一行），所以单独成表，
# missing_ref 口径两处共用。
REF_REQUIRED_KINDS = REF_KINDS | {SCENARIO_KIND}
MAX_SUB_SCENARIO_DEPTH = 3  # D338：A 调 B 调 C 允许，第四层拦下（理由见 check_scenario_refs）
Issue = dict[str, Any]

_KEY_RE = re.compile(
    r"^[A-Za-z0-9_-]{1," + str(MAX_KEY_SEGMENT_LENGTH) + r"}"
    r"(\.[A-Za-z0-9_-]{1," + str(MAX_KEY_SEGMENT_LENGTH) + "})*$"
)


def _is_int(x: Any) -> TypeGuard[int]:
    """TypeGuard 而不是 bool：调用点写完 `if _is_int(rows) and rows > 0` 还得
    拿 rows 做乘法，返回 bool 的话 mypy 依旧当它是 Any|None（数据集行数来自
    JSON，None 是常态），报「None 不能参与运算」。判定语义一字未改。"""
    return isinstance(x, int) and not isinstance(x, bool)


def _text(x: Any) -> bool:
    return isinstance(x, str) and x.strip() != ""


def _str_field(node: dict, name: str) -> str:
    v = node.get(name)
    return v if isinstance(v, str) else ""


def _key_problem(key: str) -> str | None:
    if not _text(key):
        return "步骤 key 不能为空：报告、SSE 高亮、单步重跑都以 key 为主键"
    if not _KEY_RE.match(key):
        return ("步骤 key " + repr(key) + " 不合法：只允许字母数字下划线短横线，点号分层，段长 1-"
                + str(MAX_KEY_SEGMENT_LENGTH) + "，且不能含 #（数据集行键要用 #rN 后缀）")
    segs = key.split(".")
    if len(segs) > MAX_KEY_SEGMENTS:
        return ("步骤 key " + repr(key) + " 有 " + str(len(segs)) + " 段，超过 "
                + str(MAX_KEY_SEGMENTS) + " 段上限（点号层级就是嵌套深度）")
    if len(key) > MAX_KEY_LENGTH:
        return ("步骤 key 长度 " + str(len(key)) + " 超过 " + str(MAX_KEY_LENGTH)
                + "，写不进 run_step_result.step_key")
    return None


def _pairs_problems(cfg: dict) -> list[str]:
    """http_direct 的 headers/params 必须是键值对表，返回「字段名 + 原因」供 bad_node 文案用。

    为什么不塞进 `_required_config` 的 miss 表：那条表在 `:214` 一律渲染成「缺少必填配置 …」，
    而这里的用户明明填了、只是填成 dict——文案会当场撒谎。结构不对走 `bad_node`
    （既有同类是 `:232`「config.branches 必须是数组」）。

    为什么修在写入门而不是读侧（裁定，勿改）：`handlers._apply_headers` 兼容 dict 等于把
    词汇表加宽成四种形状，而词表已经有两份手抄在漂（D379）；加宽只会让第三端更难对齐。

    宽度按**字段**声明，不是一套宽度盖住整个模块：
    - `headers` 窄（只认 2 元）：场景端没有 headers 编辑器，更没有「必填/描述」列 ⇒ 宽端在这里
      没有消费方。D490 之前这条还有第二条理由（`handlers._apply_headers` 把整对解包成两位，
      4 元当场 `ValueError`），那句话随着读侧统一走 `pairs.pair_kv` 一起过期了；现在挡四元的
      只有这一行声明。**别因为读侧变宽容就放宽它**——没有消费方的宽度不放行，
      D378 登记的路线正是「先放行再发现没人读」。
    - `params` 宽（2 / 4 / 5 元）：场景参数与接口参数共用同一条执行路径，D288 的必填/描述
      两位就落在这一路，D491 的启用开关第五位也落在同一处（执行侧 `pairs.pair_rows` 按它决定
      这一行发不发，名值由 `pair_kv` 取前两位）。在写入门挡 4 元
      = 把 D288 已交付的参数元信息在场景端判死。

    勘误（勿再抄回）：我此前在 `SHARED_SRC` 与本段写的「`scenario` 窄（按模块）」引用的是
    `handlers.py:237`，那行只在 headers 一侧合并，从来没看过 params，撑不起「按模块」这个结论。
    接口域（`api_test/schemas.py:171`）对 params 与 headers 用同一个 `check_pairs`（宽），
    那是执行层读法造成的（同一函数取前两位），不是另一端说了算的模块口径。
    `web/src/scene/` 里没有 headers 编辑器（15:15:36 实测零命中），窄门不冲击 UI 能产出的形状。
    """
    out: list[str] = []
    for field, allow_meta in (("headers", False), ("params", True)):
        v = cfg.get(field)
        if v is None:
            continue                      # 不填合法：不带自定义头/参数是最常见的形状
        if not isinstance(v, list):
            out.append('config.' + field + " 必须是 [[key,value],…] 数组，实际是 "
                       + type(v).__name__ + "（写成对象会被执行层拆成垃圾头）")
            continue
        for i, item in enumerate(v):
            for why in pair_problems(item, allow_meta=allow_meta):
                out.append("config." + field + "[" + str(i) + "] " + why)
    return out


def _sql_problems(cfg: dict) -> list[str]:
    """sql_request 的形状问题（必填之外）；文案给「字段名 + 原因」，走 bad_node。"""
    out: list[str] = []
    params = cfg.get("params")
    if params is not None and not isinstance(params, dict):
        out.append("config.params 必须是对象（命名参数 :name），实际是 "
                   + type(params).__name__)
    for name in ("max_rows", "timeout_ms"):
        if name in cfg and not (_is_int(cfg[name]) and cfg[name] > 0):
            out.append("config." + name + " 必须是正整数，收到 " + repr(cfg[name]))
    if "commit" in cfg and not isinstance(cfg["commit"], bool):
        out.append("config.commit 必须是布尔值，收到 " + repr(cfg["commit"]))
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _tcp_problems(cfg: dict) -> list[str]:
    """tcp_request 的形状问题（必填之外）；词表直接取 shared.tcp_exec，避免两份手抄漂移。"""
    out: list[str] = []
    encoding = cfg.get("encoding", "utf-8")
    if encoding not in ENCODINGS:
        out.append("config.encoding 不支持：" + repr(encoding) + "（可选：" + " / ".join(ENCODINGS) + "）")
    read_mode = cfg.get("read_mode", "one")
    if read_mode not in READ_MODES:
        out.append("config.read_mode 不支持：" + repr(read_mode) + "（可选："
                   + " / ".join(READ_MODES) + "）")
    if read_mode == "bytes" and not (_is_int(cfg.get("read_bytes")) and cfg["read_bytes"] > 0):
        out.append("config.read_bytes（read_mode=bytes 时必须是正整数）")
    for name in ("max_bytes", "connect_timeout_ms", "read_timeout_ms"):
        if name in cfg and not (_is_int(cfg[name]) and cfg[name] > 0):
            out.append("config." + name + " 必须是正整数，收到 " + repr(cfg[name]))
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _ws_problems(cfg: dict) -> list[str]:
    """ws_request 的形状问题（必填之外）；收帧词表直接取 shared.ws_exec，避免两份手抄漂移。"""
    out: list[str] = []
    url = cfg.get("url")
    if _text(url) and not str(url).startswith(("ws://", "wss://")):
        out.append("config.url 必须以 ws:// 或 wss:// 开头，收到 " + repr(url))
    for field in ("headers", "subprotocols"):
        if field in cfg and not isinstance(cfg[field], list):
            out.append("config." + field + " 必须是数组")
    for m in _pairs_problems(cfg) if isinstance(cfg.get("headers"), list) else []:
        out.append(m)
    receive = cfg.get("receive")
    if receive is not None and not isinstance(receive, dict):
        out.append("config.receive 必须是对象（mode / count / timeout_ms）")
    elif isinstance(receive, dict):
        mode = receive.get("mode", "first")
        if mode not in WS_RECEIVE_MODES:
            out.append("config.receive.mode 不支持：" + repr(mode) + "（可选："
                       + " / ".join(WS_RECEIVE_MODES) + "）")
        if mode == "count" and not (_is_int(receive.get("count")) and receive["count"] > 0):
            out.append("config.receive.count（mode=count 时必须是正整数）")
        if "timeout_ms" in receive and not (_is_int(receive["timeout_ms"])
                                            and receive["timeout_ms"] > 0):
            out.append("config.receive.timeout_ms 必须是正整数，收到 "
                       + repr(receive["timeout_ms"]))
    if "send" in cfg and not isinstance(cfg["send"], str):
        out.append("config.send 必须是字符串")
    if "close_after" in cfg and not isinstance(cfg["close_after"], bool):
        out.append("config.close_after 必须是布尔值")
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _wait_problems(wait: Any) -> list[str]:
    """wait 段（MQTT/AMQP 同形）：只判 timeout_ms 是否正整数。"""
    if wait is None:
        return []
    if not isinstance(wait, dict):
        return ["config.wait 必须是对象（timeout_ms）"]
    if "timeout_ms" in wait and not (_is_int(wait["timeout_ms"]) and wait["timeout_ms"] > 0):
        return ["config.wait.timeout_ms 必须是正整数，收到 " + repr(wait["timeout_ms"])]
    return []


def _mqtt_problems(cfg: dict) -> list[str]:
    """mqtt_request 的形状问题（必填之外）；词表直接取 shared.mqtt_exec，避免两份手抄漂移。"""
    out: list[str] = []
    operation = cfg.get("operation")
    if operation is not None and operation not in MQTT_OPERATIONS:
        out.append("config.operation 不支持：" + repr(operation)
                   + "（可选：" + " / ".join(MQTT_OPERATIONS) + "）")
    topic = cfg.get("topic")
    if _text(topic) and operation == "publish" and ("+" in str(topic) or "#" in str(topic)):
        out.append("config.topic：publish 不能含通配符 + / #（只有订阅允许）")
    if "qos" in cfg and not (_is_int(cfg["qos"]) and 0 <= cfg["qos"] <= 2):
        out.append("config.qos 只能是 0 / 1 / 2，收到 " + repr(cfg["qos"]))
    if "retain" in cfg and not isinstance(cfg["retain"], bool):
        out.append("config.retain 必须是布尔值")
    if "payload" in cfg and not isinstance(cfg["payload"], str):
        out.append("config.payload 必须是字符串")
    encoding = cfg.get("payload_encoding", "utf-8")
    if encoding not in ENCODINGS:
        out.append("config.payload_encoding 不支持：" + repr(encoding)
                   + "（可选：" + " / ".join(ENCODINGS) + "）")
    out.extend(_wait_problems(cfg.get("wait")))
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _amqp_problems(cfg: dict) -> list[str]:
    """amqp_request 的形状问题：declare/properties 的对象形状与词表、wait、文本字段类型。"""
    out: list[str] = []
    operation = cfg.get("operation")
    if operation is not None and operation not in AMQP_OPERATIONS:
        out.append("config.operation 不支持：" + repr(operation)
                   + "（可选：" + " / ".join(AMQP_OPERATIONS) + "）")
    for key in ("exchange", "routing_key", "queue", "payload"):
        if key in cfg and not isinstance(cfg[key], str):
            out.append("config." + key + " 必须是字符串")
    declare = cfg.get("declare")
    if declare is not None and not isinstance(declare, dict):
        out.append("config.declare 必须是对象（enabled / exchange_type / …）")
    elif isinstance(declare, dict):
        if "enabled" in declare and not isinstance(declare["enabled"], bool):
            out.append("config.declare.enabled 必须是布尔值")
        ex_type = declare.get("exchange_type")
        if ex_type is not None and ex_type not in AMQP_EXCHANGE_TYPES:
            out.append("config.declare.exchange_type 不支持：" + repr(ex_type)
                       + "（可选：" + " / ".join(AMQP_EXCHANGE_TYPES) + "）")
        for key in ("exchange_durable", "queue_durable", "bind"):
            if key in declare and not isinstance(declare[key], bool):
                out.append("config.declare." + key + " 必须是布尔值")
    props = cfg.get("properties")
    if props is not None and not isinstance(props, dict):
        out.append("config.properties 必须是对象（content_type / headers / …）")
    elif isinstance(props, dict):
        headers = props.get("headers")
        if headers is not None and not isinstance(headers, dict):
            out.append("config.properties.headers 必须是对象（名→值）")
        elif isinstance(headers, dict) and any(
                not isinstance(k, str) or not isinstance(v, str) for k, v in headers.items()):
            out.append("config.properties.headers 的键和值都必须是字符串")
    out.extend(_wait_problems(cfg.get("wait")))
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _dubbo_problems(cfg: dict) -> list[str]:
    """dubbo_request 的形状问题：registry 形态、参数类型词表、args/attachments 形状。

    与写侧 `DubboRequest` 同一口径，但**不重复实现** registry 的 host:port 解析——
    保存期只要「是不是 dubbo:// 或像不像连接 id」这一层，端口细节留给执行期（那里有
    `parse_address` 唯一实现）。这里多判一条「JVM 描述符混进 parameter_types」，
    因为那是最常见的手误，且执行期只会在 provider 侧报一句难懂的错。
    """
    out: list[str] = []
    registry = cfg.get("registry")
    if isinstance(registry, str) and registry.strip() and "${" not in registry:
        text = registry.strip()
        if "://" in text and not text.lower().startswith("dubbo://"):
            out.append("config.registry 只支持直连 dubbo://host:port 或环境「Dubbo 连接」的 id"
                       "（本批不支持 zookeeper / nacos 注册中心），收到 " + repr(text))
    for key in ("interface", "method", "service_version", "group"):
        if key in cfg and not isinstance(cfg[key], str):
            out.append("config." + key + " 必须是字符串")
    types = cfg.get("parameter_types")
    if types is not None and not isinstance(types, list):
        out.append("config.parameter_types 必须是数组（Java 类型名）")
    elif isinstance(types, list):
        for item in types:
            if not isinstance(item, str) or not item.strip():
                out.append("config.parameter_types 里不能有空项或非字符串：" + repr(item))
                break
            if "${" in item:
                continue
            if item.strip().startswith("[") or (item.strip().startswith("L")
                                               and item.strip().endswith(";")):
                out.append("config.parameter_types 要填 Java 类型名（java.lang.String / int），"
                           "不是 JVM 描述符（" + item + "）")
                break
    args = cfg.get("args")
    if args is not None and not isinstance(args, list):
        out.append("config.args 必须是数组（按 parameter_types 顺序）")
    elif isinstance(args, list) and isinstance(types, list) and len(args) != len(types):
        out.append("config.args 有 " + str(len(args)) + " 个，parameter_types 有 "
                   + str(len(types)) + " 个，两者必须一一对应")
    attachments = cfg.get("attachments")
    if attachments is not None and not isinstance(attachments, dict):
        out.append("config.attachments 必须是字符串键值对象")
    elif isinstance(attachments, dict) and any(
            not isinstance(k, str) or not isinstance(v, str) for k, v in attachments.items()):
        out.append("config.attachments 的键和值都必须是字符串")
    if "timeout_ms" in cfg and not (_is_int(cfg["timeout_ms"]) and cfg["timeout_ms"] > 0):
        out.append("config.timeout_ms 必须是正整数，收到 " + repr(cfg["timeout_ms"]))
    serialization = cfg.get("serialization")
    if serialization is not None and serialization not in DUBBO_SERIALIZATIONS:
        out.append("config.serialization 只支持 " + " / ".join(DUBBO_SERIALIZATIONS)
                   + "，收到 " + repr(serialization))
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _ssh_problems(cfg: dict) -> list[str]:
    """ssh_request 的形状问题（必填之外）：pty 词表与数值、超时、read_until 类型。"""
    out: list[str] = []
    pty = cfg.get("pty")
    if pty is not None and not isinstance(pty, dict):
        out.append("config.pty 必须是对象（enabled / term / cols / rows）")
    elif isinstance(pty, dict):
        if "enabled" in pty and not isinstance(pty["enabled"], bool):
            out.append("config.pty.enabled 必须是布尔值")
        if "term" in pty and not (_text(pty["term"])):
            out.append("config.pty.term 不能为空")
        for name in ("cols", "rows"):
            if name in pty and not (_is_int(pty[name]) and pty[name] > 0):
                out.append("config.pty." + name + " 必须是正整数，收到 " + repr(pty[name]))
    if "timeout_ms" in cfg and not (_is_int(cfg["timeout_ms"]) and cfg["timeout_ms"] > 0):
        out.append("config.timeout_ms 必须是正整数，收到 " + repr(cfg["timeout_ms"]))
    if "read_until" in cfg and cfg["read_until"] is not None \
            and not isinstance(cfg["read_until"], str):
        out.append("config.read_until 必须是字符串")
    if "assertions" in cfg and not isinstance(cfg["assertions"], list):
        out.append("config.assertions 必须是数组")
    return out


def _required_config(kind: str, cfg: dict) -> list[str]:
    """kind 必填 config 表：保存期校验、画布表单、handler 共用这一份口径。"""
    miss: list[str] = []
    if kind == "http_direct":
        if not _text(cfg.get("url")):
            miss.append("config.url")
    elif kind == "sleep":
        if not (_is_int(cfg.get("ms")) and cfg["ms"] > 0):
            miss.append("config.ms（正整数毫秒）")
    elif kind == "loop":
        if not (_is_int(cfg.get("max_iter")) and cfg["max_iter"] > 0):
            miss.append("config.max_iter（正整数，防死循环的硬上限）")
        mode = cfg.get("mode")
        if not isinstance(mode, str) or mode == "" or mode == "while":
            if not _text(cfg.get("cond")):
                miss.append("config.cond（while 模式必须有条件表达式）")
    elif kind == "foreach":
        if not _text(cfg.get("list_var")):
            miss.append("config.list_var")
        if not _text(cfg.get("item_var")):
            miss.append("config.item_var")
    elif kind == "script":
        # D351：正文二选一——内联 code 或公共脚本引用 script_id；都缺才算缺正文。
        if not (_text(cfg.get("code")) or _text(cfg.get("script_id"))):
            miss.append("config.code 或 config.script_id（二选一：内联脚本 / 公共脚本引用）")
    elif kind == "extract":
        rules = cfg.get("rules")
        if not isinstance(rules, list) or not rules:
            miss.append("config.rules（至少一条提取规则）")
        elif any(not (isinstance(r, dict) and _text(r.get("var")) and _text(r.get("expr"))) for r in rules):
            miss.append("config.rules（每条规则都要有 var 与 expr）")
        elif any(isinstance(r.get("expr_type"), str) and r.get("expr_type") != ""
                 and r.get("expr_type") not in EXTRACT_EXPR_TYPES for r in rules):
            # D540：expr_type 词表外 = 存进去后跑起来才报错，保存期先拦（与用例/环境同一个白名单）。
            miss.append("config.rules（expr_type 必须是 " + "/".join(EXTRACT_EXPR_TYPES) + "）")
    elif kind == "assert":
        items = cfg.get("assertions")
        if not isinstance(items, list) or not items:
            miss.append("config.assertions（至少一条断言）")
    elif kind == "set_var":
        vs = cfg.get("vars")
        if not isinstance(vs, dict) or not vs:
            miss.append("config.vars（至少一个变量）")
    elif kind == "adb_case":
        # 设备策略（§11.4.12）：点了「指定设备」却没选设备 = 配置残缺，保存期就说。
        # 缺省（不填 device_policy）合法——那是不覆盖，跑用例自己的默认设备。
        policy = cfg.get("device_policy")
        if policy is not None and not isinstance(policy, str):
            miss.append("config.device_policy（any_idle / specified）")
        elif policy == "specified" and not _text(cfg.get("device_serial")):
            miss.append("config.device_serial（指定了「指定设备」就要选一台设备）")
    elif kind == "sql_request":
        if not _text(cfg.get("data_source")):
            miss.append("config.data_source（环境「数据库配置」里的数据源 id）")
        if not _text(cfg.get("sql")):
            miss.append("config.sql")
    elif kind == "tcp_request":
        if not _text(cfg.get("host")):
            miss.append("config.host")
        if not (_is_int(cfg.get("port")) and 1 <= cfg["port"] <= 65535):
            miss.append("config.port（1..65535 的整数）")
        if not isinstance(cfg.get("payload"), str):
            miss.append("config.payload（要发送的内容）")
    elif kind == "ws_request":
        # url 必填；scheme 的合法性在 _ws_problems（「填了但填错」与「没填」是两句话）
        if not _text(cfg.get("url")):
            miss.append("config.url（WebSocket 地址，需以 ws 或 wss 开头）")
    elif kind == "ssh_request":
        if not _text(cfg.get("connection")):
            miss.append("config.connection（环境「SSH 连接」里的 id）")
        if not _text(cfg.get("command")):
            miss.append("config.command")
    elif kind == "mqtt_request":
        if not _text(cfg.get("connection")):
            miss.append("config.connection（环境「MQTT 连接」里的 id）")
        if not _text(cfg.get("topic")):
            miss.append("config.topic")
    elif kind == "amqp_request":
        if not _text(cfg.get("connection")):
            miss.append("config.connection（环境「AMQP 连接」里的 id）")
        operation = cfg.get("operation")
        declare = cfg.get("declare")
        fanout = (isinstance(declare, dict) and declare.get("enabled") is True
                  and _text(cfg.get("exchange"))
                  and declare.get("exchange_type") == "fanout")
        if operation == "get":
            if not _text(cfg.get("queue")):
                miss.append("config.queue（get 要消费的队列名）")
        elif operation == "publish":
            if not _text(cfg.get("routing_key")) and not fanout:
                miss.append("config.routing_key（默认交换机按队列名路由；fanout 可留空）")
        else:
            miss.append("config.operation（publish / get）")
    elif kind == "dubbo_request":
        if not _text(cfg.get("registry")):
            miss.append("config.registry（dubbo 直连地址 host:port 或环境「Dubbo 连接」里的 id）")
        if not _text(cfg.get("interface")):
            miss.append("config.interface（Java 接口全名，如 com.example.DemoService）")
        if not _text(cfg.get("method")):
            miss.append("config.method")
    elif kind in ("jdbc_pre", "jdbc_post"):
        # JDBC 处理器：数据源 + SQL 必填（与 sql_request 同尺）；回写变量可选。
        if not _text(cfg.get("data_source")):
            miss.append("config.data_source（环境「数据库配置」里的数据源 id）")
        if not _text(cfg.get("sql")):
            miss.append("config.sql")
    elif kind in ("jsr223_pre", "jsr223_post"):
        # JSR223 处理器：正文二选一（与 script 同尺）——内联 code 或公共脚本引用。
        if not (_text(cfg.get("code")) or _text(cfg.get("script_id"))):
            miss.append("config.code 或 config.script_id（二选一：内联脚本 / 公共脚本引用）")
    elif kind == "customize":
        # 自定义请求：config.request 必须是一段带 url 的请求描述（容器语义由 CONTAINER_KINDS
        # 管，这里只管请求体）。⚠ 两句文案与 web/src/scene/graphOps.ts:652-660 逐字对齐——
        # 那是目标侧（有 graphOps.test.ts:524-538 钉着），此前 PY 只有「url 缺失」一句，
        # 「request 根本不是对象」会被误报成「url 缺失」，用户照着改半天找不到地方。
        # TS 侧那条 `Array.isArray` 判排在 isinstance 之前是有必要的（JS 里数组也是
        # object）；PY 里 list 过不了 isinstance(dict) 这一关，不必重复判。
        req = cfg.get("request")
        if not isinstance(req, dict):
            miss.append("config.request（请求描述对象）")
        elif not _text(req.get("url")):
            miss.append("config.request.url")
    return miss


class _State:
    def __init__(self, depth_limit: Any, expansion_limit: Any, dataset_rows: Any,
                 self_id: str = "") -> None:
        self.depth_limit = depth_limit if _is_int(depth_limit) and depth_limit > 0 else MAX_DEPTH
        self.expansion_limit = (expansion_limit if _is_int(expansion_limit) and expansion_limit > 0
                                else MAX_EXPANSION)
        self.dataset_rows = dataset_rows if isinstance(dataset_rows, dict) else {}
        self.self_id = self_id if isinstance(self_id, str) else ""
        self.seen: set[str] = set()
        self.issues: list[Issue] = []
        # 每个可执行节点的 (key, kind, ref, 路径, 最坏循环因子)——与 _walk 同一套因子规则。
        # 跨图守卫（check_scenario_refs）靠它拿「子图里最坏要跑几轮」，不再另写一遍口径。
        self.nodes: list[tuple[str, str, str, str, int]] = []

    def issue(self, node_key: str, code: str, message: str, path: str) -> None:
        self.issues.append({"node_key": node_key, "code": code, "message": message, "path": path})


def _check_expansion(node_key: str, path: str, factor: int, st: _State) -> None:
    """disable 只是跳过不是删除：步骤还带着 N 行数据集，展开量必须照样算。"""
    rows = st.dataset_rows.get(node_key)
    if not (_is_int(rows) and rows > 0):
        return
    total = rows * factor
    if total > st.expansion_limit:
        st.issue(node_key, "expansion_overflow",
                 "该步骤数据集 " + str(rows) + " 行 × 外层循环 " + str(factor) + " 次 = "
                 + str(total) + " 次执行，超过上限 " + str(st.expansion_limit)
                 + "（§8.6）；请精简数据集或调低循环次数", path)


def _walk(nodes: list, path: str, parent_key: str | None, depth: int, factor: int,
          in_loop: bool, st: _State) -> None:
    for i, node in enumerate(nodes):
        p = path + "[" + str(i) + "]"
        if not isinstance(node, dict):
            st.issue("", "bad_node", "步骤必须是 JSON 对象，实际是 " + type(node).__name__, p)
            continue
        key = _str_field(node, "key")
        kind = _str_field(node, "kind")
        raw_cfg = node.get("config")
        cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
        children = node.get("children")

        if depth > st.depth_limit:
            st.issue(key, "depth_exceeded",
                     "步骤嵌套到第 " + str(depth) + " 层，超过上限 " + str(st.depth_limit)
                     + "（§7.4）；请拆成子场景或减少嵌套", p)

        problem = _key_problem(key)
        if problem is not None:
            st.issue(key, "bad_key", problem, p)
        elif key in st.seen:
            st.issue(key, "dup_key", "步骤 key " + repr(key) + " 重复；同一场景内必须唯一"
                     + "（run_step_result 以 run_id + step_key 为行键）", p)
        else:
            st.seen.add(key)

        if kind not in KINDS:
            st.issue(key, "unknown_kind", "未知步骤类型 " + repr(kind or "(未填)")
                     + "；一期支持：" + ", ".join(sorted(KINDS)), p)
            continue
        if kind in BLOCKED_1B:
            # 1D T8 起 BLOCKED_1B 为空（ui_case/adb_case 都已开放）——本分支是留给未来
            # 批次的机制，文案不能再点名 UI/手机（那是旧的被拦名单，留着就是假叙事）。
            st.issue(key, "kind_not_available",
                     kind + " 步骤要到 " + BLOCKED_1B[kind] + " 批次才开放，"
                     "现在保存会失败；可先用 http_direct 或 script 占位", p)
            continue

        if kind in ("break", "continue") and not in_loop:
            st.issue(key, "break_outside_loop",
                     kind + " 只能出现在 loop / foreach 内部，否则执行时没有任何循环可以跳出", p)

        if kind in REF_REQUIRED_KINDS and not _text(node.get("ref")):
            st.issue(key, "missing_ref", kind + " 缺少 ref：要知道这一步到底跑"
                     + ("哪个子场景" if kind == SCENARIO_KIND else "哪个用例"), p)

        for m in _required_config(kind, cfg):
            st.issue(key, "missing_config", kind + " 缺少必填配置 " + m, p)

        if kind == "http_direct":
            # 只有 http_direct 的 handler 会读 config 上的 headers/params（scenario/engine/
            # handlers.py `_build_request`），别的 kind 填了也没人读，校它纯属制造假红。
            # 这条挂载条件由 tests/test_d378… 的「非 http_direct 不误伤」腿钉着。
            for m in _pairs_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "sql_request":
            for m in _sql_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "tcp_request":
            for m in _tcp_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "ws_request":
            for m in _ws_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "ssh_request":
            for m in _ssh_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "mqtt_request":
            for m in _mqtt_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "amqp_request":
            for m in _amqp_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")
        elif kind == "dubbo_request":
            for m in _dubbo_problems(cfg):
                st.issue(key, "bad_node", kind + " 的 " + m, p + ".config")

        if kind not in CONTAINER_KINDS:
            if isinstance(children, list) and children:
                st.issue(key, "children_not_allowed",
                         kind + " 是叶子步骤，不能有 children（要串子步骤请用 group）", p)
            st.nodes.append((key, kind, _str_field(node, "ref"), p, factor))
            _check_expansion(key, p, factor, st)
            continue

        # ---- 容器：children 数组顺序即执行顺序 ----
        if kind == "if":
            has_branches = "branches" in cfg
            branches = cfg.get("branches")
            if not has_branches:
                st.issue(key, "missing_config", "if 缺少必填配置 config.branches（至少一个分支）", p)
                continue
            if not isinstance(branches, list):
                st.issue(key, "bad_node", "if 的 config.branches 必须是数组", p + ".config.branches")
                continue
            if not branches:
                st.issue(key, "missing_config", "if 缺少必填配置 config.branches（至少一个分支）", p)
                continue
            if _is_true(cfg.get("parallel_branches")):
                st.issue(key, "not_supported_yet", "if 分支并发执行为二期能力", p)
            for bi, br in enumerate(branches):
                bp = p + ".config.branches[" + str(bi) + "]"
                if not isinstance(br, dict):
                    st.issue(key, "bad_node", "if 分支必须是 JSON 对象", bp)
                    continue
                if not _text(br.get("cond")):
                    st.issue(key, "empty_cond", "if 的第 " + str(bi + 1)
                             + " 个分支没有条件；无条件分支请在画布上选「否则(else)」", bp)
                bc = br.get("children")
                if bc is None:
                    continue
                if not isinstance(bc, list):
                    st.issue(key, "bad_node", "if 分支的 children 必须是数组", bp + ".children")
                    continue
                # 分支容器占一层：执行递归确实多走一层，深度上限要按真实递归深度算
                _walk(bc, bp + ".children", key, depth + 2, factor, in_loop, st)
            continue

        if kind == "group" and _is_true(cfg.get("parallel")):
            st.issue(key, "not_supported_yet",
                     "group 并发执行（.parallel）为二期能力（§7.4）；一期 group 只作串行容器", p)

        if not isinstance(children, list):
            if children is not None:
                st.issue(key, "bad_node", kind + " 的 children 必须是数组", p + ".children")
            continue
        child_factor = factor
        child_in_loop = in_loop
        if kind == "loop":
            child_in_loop = True
            if _is_int(cfg.get("max_iter")) and cfg["max_iter"] > 0:
                child_factor = factor * cfg["max_iter"]  # while 模式按 max_iter 取最坏情况
        elif kind == "foreach":
            child_in_loop = True  # 列表长度只有运行时知道；保存期按 ×1 估，运行时有第二道闸门
        _walk(children, p + ".children", key, depth + 1, child_factor, child_in_loop, st)


def _is_true(x: Any) -> bool:
    return x is True or (isinstance(x, str) and x.strip().lower() in ("1", "true", "yes"))


def scan_nodes(graph: Any) -> list[tuple[str, str, str, str, int]]:
    """图的叶子节点清单 (key, kind, ref, 路径, 最坏循环因子)。

    与 validate() 同一套遍历与因子规则（复用 _walk，issue 丢弃），所以「画布上这一步
    最坏跑几轮」在图里只有一份算法。check_scenario_refs 用它算跨图的最坏情况；
    引擎要另算时也应引这里，别再写第三份。
    """
    st = _State(MAX_DEPTH, MAX_EXPANSION, None)
    if isinstance(graph, dict):
        nodes = graph.get("nodes")
        if isinstance(nodes, list):
            _walk(nodes, "$.nodes", None, 1, 1, False, st)
    return st.nodes


def check_scenario_refs(graph: Any, *, self_id: str = "",
                        sub_graph_of: Callable[[str], Any] | None = None,
                        depth_limit: int = MAX_SUB_SCENARIO_DEPTH,
                        expansion_limit: int = MAX_EXPANSION) -> list[Issue]:
    """跨图校验 scenario 步骤（D338）：环、层数、组合键长、组合展开量。

    为什么 validate() 管不到这些：它一次只看一张图，而 scenario 步骤的执行语义在**被引用
    场景的图**里。A 保存时 A 自己无环、无超限；A→B→C→B 要走到 B、C 才看得见，A 里
    `s.b1` 这一步套 B 里的 loop(max_iter=30) 再套 C 里的 loop 才是真实迭代数。

    子图从哪来：调用方给 `sub_graph_of(ref) -> 子场景的 step_graph`（非 dict = 取不到）。
    本函数不碰 DB——与 validate 同为纯函数，取不到就报 issue，取到就往下钻。
    取子图时自己抛异常（DB 挂了）请调用方在**外面**兜：那是 IO 故障，不是图有问题。
    不传 `sub_graph_of` 则整条跨图口径跳过（导出/导入按文件自洽校验时用）。

    四条口径：
    - `scenario_ref_cycle`：可达引用图里出现环就报（含自引用），文案给出环路径。
      裁定：环**不必经过本场景**也要拦——A→B→C→B 里 A 存下来就是存了一个跑不完的东西，
      放行只是把爆炸推到运行时。
    - `scenario_ref_depth`：引用层数（本场景算第 1 层）超过 MAX_SUB_SCENARIO_DEPTH 就拦，
      并且不再下钻——超限那一格继续往里看只会产出重复的 issue。
      为什么是 3：单图深度上限是 10（§7.4），而跨图每一层都是**独立的一整套 10 层**，
      递归深度是乘算的；3 层 × 10 层已经够表达「登录 → 业务流 → 收尾」这类编排。
    - `scenario_ref_key_overflow`：子步骤落 run_step_result.step_key 时的**组合键**
      （引擎给子场景的每个 key 加 `父key.` 前缀）必须仍是 64 字符 / 10 段以内。
      单图里每个 key 各自合规，拼起来才溢出——这一条只有跨图才存在。
    - `scenario_ref_expansion`：外层循环因子 × 子场景内部最坏因子 > 上限就拦。
      只用循环 max_iter 算：保存期没有任何调用点提供 dataset_rows（2026-11-28 实测
      validate 的全部生产调用点都不传），所以行数在这里是未知的，装作知道就是假精确。

    disable 的 scenario 步骤照样算：与 _check_expansion 同口径，disable 是跳过不是删除。
    """
    issues: list[Issue] = []
    if not callable(sub_graph_of):
        return issues
    depth_max = depth_limit if _is_int(depth_limit) and depth_limit > 0 else MAX_SUB_SCENARIO_DEPTH
    exp_max = (expansion_limit if _is_int(expansion_limit) and expansion_limit > 0
               else MAX_EXPANSION)
    nodes_cache: dict[str, list[tuple[str, str, str, str, int]]] = {}

    def walk(nodes: list[tuple[str, str, str, str, int]], prefix: str, chain: tuple[str, ...],
             trail: tuple[str, ...], layer: int, scale: int) -> None:
        for key, kind, ref, p, factor in nodes:
            if kind != SCENARIO_KIND or ref == "":
                continue  # 缺 ref 归 validate 的 missing_ref 管
            composed_scale = scale * factor
            if ref in chain:
                issues.append({
                    "node_key": key, "code": "scenario_ref_cycle",
                    "message": "场景引用成环：" + " → ".join(trail + (ref + "（步骤 " + key + "）",))
                               + "；子场景必须是 DAG，请把公共步骤抽成 group 或另建一个被双方引用的场景",
                    "path": p})
                continue
            if layer + 1 > depth_max:
                issues.append({
                    "node_key": key, "code": "scenario_ref_depth",
                    "message": "子场景引用到第 " + str(layer + 1) + " 层（"
                               + " → ".join(trail + (ref,)) + "），超过上限 " + str(depth_max)
                               + "；跨图每层都带自己的一整套步骤，请改成同层复用",
                    "path": p})
                continue
            child = sub_graph_of(ref)
            if not isinstance(child, dict):
                issues.append({
                    "node_key": key, "code": "scenario_ref_unresolved",
                    "message": "scenario 步骤 " + repr(key) + " 引用的子场景 " + repr(ref)
                               + " 取不到（已删除、不在本项目，或图还没保存）；这一步运行时必然失败",
                    "path": p})
                continue
            child_prefix = prefix + key + "."
            if ref in nodes_cache:
                child_nodes = nodes_cache[ref]
            else:
                child_nodes = scan_nodes(child)
                nodes_cache[ref] = child_nodes
            for ck, _ckind, _cref, cp, _cfactor in child_nodes:
                composed = child_prefix + ck
                if len(composed) > MAX_KEY_LENGTH:
                    issues.append({
                        "node_key": key, "code": "scenario_ref_key_overflow",
                        "message": "子场景步骤 " + repr(ck) + " 加上引用前缀后是 "
                                   + repr(composed) + "，长度 " + str(len(composed)) + " 超过 "
                                   + str(MAX_KEY_LENGTH) + "（run_step_result.step_key 列宽）；"
                                   "请缩短本场景这一步的 key 或子场景里的步骤 key",
                        "path": cp})
                if composed.count(".") + 1 > MAX_KEY_SEGMENTS:
                    issues.append({
                        "node_key": key, "code": "scenario_ref_key_overflow",
                        "message": "子场景步骤 " + repr(ck) + " 加上引用前缀后有 "
                                   + str(composed.count(".") + 1) + " 段，超过 "
                                   + str(MAX_KEY_SEGMENTS) + " 段上限（点号层级就是嵌套深度）",
                        "path": cp})
            worst = max((composed_scale * cf for _, _k, _r, _p, cf in child_nodes),
                        default=composed_scale)
            if worst > exp_max:
                issues.append({
                    "node_key": key, "code": "scenario_ref_expansion",
                    "message": "这一步外层循环 " + str(composed_scale) + " 次 × 子场景内部最坏 "
                               + str(max((cf for _, _k, _r, _p, cf in child_nodes), default=1))
                               + " 次 = " + str(worst) + " 次执行，超过上限 " + str(exp_max)
                               + "（§8.6）；请调低外层或子场景里的循环次数",
                    "path": p})
            walk(child_nodes, child_prefix, chain + (ref,), trail + (ref + "（步骤 " + key + "）",),
                 layer + 1, composed_scale)

    root_trail = self_id if _text(self_id) else "本场景"
    # cur_layer = 正在扫的这张图处在第几层（本场景是第 1 层），所以它引用的子场景是第
    # cur_layer+1 层——上限卡的是「引用链上最多几张图」，不是「最多下钻几次」。
    walk(scan_nodes(graph), "", (self_id,) if _text(self_id) else (), (root_trail,), 1, 1)
    return issues


class KeyPrefixOverflow(ValueError):
    """加前缀后有 key 超限。调用方应在保存期用 check_scenario_refs 的
    scenario_ref_key_overflow 先拦住；运行时撞上这里说明数据是绕开保存改的。"""


def prefix_graph_keys(graph: Any, prefix: str) -> dict:
    """给一张图的所有步骤 key 加上引用前缀（D338，引擎执行子场景前调用）。

    为什么必须加前缀：`run_step_result` 的唯一键是 (run_id, step_key, row_no)，一次 run
    只有一个 run_id，而 `events.write_step` 按那个键 **upsert**。同一个子场景在一次运行里
    被调两次（两个 scenario 步骤，或它本身在一个 loop 里）时，不加前缀的第二趟会与第一趟
    落进同一行：后一趟直接覆盖前一趟的明细，还把 attempts 加成 2——报告里看起来像
    「这一步重跑过一次」，其实是两个不同的步骤被写成了同一个。前缀用引用方那一步的 key，
    所以「哪个步骤调的子场景」在报告里可见。

    if 的 children 藏在 config.branches[i].children，与容器的 children 是两处，
    两处都要改（iter_nodes 同法）：漏一处等于 if 里的子步骤不隔离，还会让 detail 的
    变量桶与 key 对不上。

    返回深拷贝，绝不改入参——引擎拿到的子图来自 resolve，改了它等于改了缓存。
    前缀本身要留余量（MAX_KEY_LENGTH - len(child_key)），所以判定按拼接后的长度算，
    与 check_scenario_refs 的 scenario_ref_key_overflow 同一把尺。
    """
    if not isinstance(graph, dict):
        raise KeyPrefixOverflow("子场景的 step_graph 不是 JSON 对象，无法加引用前缀")
    out = copy.deepcopy(graph)
    nodes = out.get("nodes")
    if not isinstance(nodes, list):
        raise KeyPrefixOverflow("子场景的 step_graph 没有 nodes 数组，无法加引用前缀")

    def rekey(node: Any) -> None:
        if not isinstance(node, dict):
            return
        key = node.get("key")
        if isinstance(key, str) and key:
            composed = prefix + key
            if len(composed) > MAX_KEY_LENGTH:
                raise KeyPrefixOverflow(
                    "子场景步骤 " + repr(key) + " 加上引用前缀后是 " + repr(composed)
                    + "，长度 " + str(len(composed)) + " 超过 " + str(MAX_KEY_LENGTH)
                    + "（run_step_result.step_key 列宽）")
            if composed.count(".") + 1 > MAX_KEY_SEGMENTS:
                raise KeyPrefixOverflow(
                    "子场景步骤 " + repr(key) + " 加上引用前缀后有 "
                    + str(composed.count(".") + 1) + " 段，超过 " + str(MAX_KEY_SEGMENTS)
                    + " 段上限")
            node["key"] = composed
        kids = node.get("children")
        if isinstance(kids, list):
            for kid in kids:
                rekey(kid)
        cfg = node.get("config")
        if isinstance(cfg, dict):
            branches = cfg.get("branches")
            if isinstance(branches, list):
                for br in branches:
                    bc = br.get("children") if isinstance(br, dict) else None
                    if isinstance(bc, list):
                        for kid in bc:
                            rekey(kid)

    for node in nodes:
        rekey(node)
    return out


def iter_nodes(graph: Any) -> Iterator[tuple[dict, str | None, int]]:
    """深度优先遍历，产出 (节点, 父 key, 深度)。if 的子节点在 config.branches[i].children，
    与容器的 children 两处都覆盖。畸形输入静默跳过——遍历器不产 issue，issue 归 validate。"""
    if not isinstance(graph, dict):
        return
    nodes = graph.get("nodes")
    if not isinstance(nodes, list):
        return
    yield from _iter(nodes, None, 1)


def _iter(nodes: list, parent_key: str | None, depth: int) -> Iterator[tuple[dict, str | None, int]]:
    for node in nodes:
        if not isinstance(node, dict):
            continue
        yield node, parent_key, depth
        key = _str_field(node, "key") or None
        kind = _str_field(node, "kind")
        if kind not in CONTAINER_KINDS:
            continue
        if kind == "if":
            cfg = node.get("config")
            branches = cfg.get("branches") if isinstance(cfg, dict) else None
            if not isinstance(branches, list):
                continue
            for br in branches:
                if not isinstance(br, dict):
                    continue
                bc = br.get("children")
                if isinstance(bc, list):
                    yield from _iter(bc, key, depth + 2)
            continue
        kids = node.get("children")
        if isinstance(kids, list):
            yield from _iter(kids, key, depth + 1)


def validate(graph: Any, *, depth_limit: int = MAX_DEPTH, expansion_limit: int = MAX_EXPANSION,
             dataset_rows: dict[str, int] | None = None) -> list[Issue]:
    """保存期校验：返回 issue 列表（空 = 可保存）。对任何输入都不抛异常、不改入参。"""
    st = _State(depth_limit, expansion_limit, dataset_rows)
    if not isinstance(graph, dict):
        st.issue("", "bad_version",
                 "step_graph 必须是 JSON 对象，实际是 " + type(graph).__name__, "$")
        return st.issues
    version = graph.get("version")
    if not (_is_int(version) and version == 1):
        st.issue("", "bad_version",
                 "step_graph.version 必须是整数 1（当前协议版本），实际是 " + repr(version)
                 + "；协议升级走迁移，不让前端猜", "$.version")
    nodes = graph.get("nodes")
    if nodes is None:
        st.issue("", "bad_node", "step_graph 缺少 nodes 数组", "$.nodes")
    elif not isinstance(nodes, list):
        st.issue("", "bad_node", "step_graph.nodes 必须是数组，实际是 " + type(nodes).__name__, "$.nodes")
    else:
        _walk(nodes, "$.nodes", None, 1, 1, False, st)
    return st.issues
