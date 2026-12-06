"""Dubbo 直连执行器（D406）：一次 `$invoke` 泛化调用。

为什么自己写协议帧：Python 侧没有成熟稳定的 Dubbo 客户端（计划 §4.3 的原始风险），
而 spike 已证明「帧 + hessian2」约 150 行就够用（见 `docs/2026-12-06-dubbo-spike-report.md`）。
不引注册中心、不引 JVM、不引 sidecar。

本批口径（与 spike 结论逐条对齐）：

- **只做直连**：`dubbo://host:port`。zookeeper / nacos 未验证，遇到即报「本批不支持」。
- **只做泛化调用**：`method=$invoke`，参数是 `[方法名, 类型名数组, 参数数组]`，用户只写
  java 类型名（`java.lang.String` / `int` / `java.util.Map`），不需要 JVM 描述符。
  **必须 3 参**：4 参重载（末尾带 attachments）实测被 provider 以 `status=40` 拒绝
  （`parameterTypes=null`），attachments 仍走帧尾那份 map。
- **只做 hessian2**：其他序列化 id 未验证，写侧就 422。
- 一次调用一次连接（与 WS/SSH/TCP 的「一次往返」同口径），不做连接池。

响应体是最容易踩的坑：`DubboCodec.encodeResponseData` 用 `writeByte` 写响应类型，而它在
Dubbo 里映射到 **hessian int**，所以 body 是 `[flag, 值?, attachments?]` 三个 hessian 值，
不能按「第 1 字节 = 类型，其余 = 值」切（那样会 `trailing data`）。

错误分类（决定报告里是「网络失败」还是「业务结果」）：

- 连不上 / 读超时 / magic 不对 / requestId 不匹配 / status≠20 / body 解不开 → `DubboExecError`
  （执行核折成 ok=False）；
- provider 抛业务异常 → **不是**传输失败：返回 `response_kind="exception"` 的正常结果，
  文本进 body 与 `x-dubbo-exception` 头，让断言自己去判（与 HTTP 500 是「响应」同一道理）。
"""
from __future__ import annotations

import asyncio
import json
import random
import struct
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

DUBBO_DEFAULT_PORT = 20880
DUBBO_PROTOCOL_VERSION = "2.0.2"
# 写侧只接受这一种：spike 只验证过 hessian2，别的值等于没测过的线格式。
DUBBO_SERIALIZATIONS = ("hessian2",)
SER_HESSIAN2 = 2

MAGIC = b"\xda\xbb"
FLAG_REQUEST = 0x80
FLAG_TWOWAY = 0x40
FLAG_EVENT = 0x20
STATUS_OK = 20
STATUS_NAMES: dict[int, str] = {
    20: "OK", 30: "CLIENT_TIMEOUT", 31: "SERVER_TIMEOUT", 40: "BAD_REQUEST",
    50: "BAD_RESPONSE", 60: "SERVICE_NOT_FOUND", 70: "SERVICE_ERROR",
    80: "SERVER_ERROR", 90: "CLIENT_ERROR", 100: "SERVER_THREADPOOL_EXHAUSTED_ERROR",
}

# 响应类型（Dubbo Response 常量）。3/4/5 是「带 attachments」的变体，3.2 默认走 4。
RESPONSE_WITH_EXCEPTION = 0
RESPONSE_VALUE = 1
RESPONSE_NULL = 2
RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS = 3
RESPONSE_VALUE_WITH_ATTACHMENTS = 4
RESPONSE_NULL_WITH_ATTACHMENTS = 5

# `$invoke` 自身的三个参数描述符（不是目标方法的）：String, String[], Object[]
GENERIC_PARAM_DESCRIPTORS = (
    "Ljava/lang/String;", "[Ljava/lang/String;", "[Ljava/lang/Object;",
)

# 帧长字段是 4 字节（上限 2GB），但 hessian 解码是全量进内存：给一个诚实的硬上限，
# 超了报错而不是把进程拖死。64MB 对「调一个 RPC」足够宽。
MAX_RESPONSE_BYTES = 64 * 1024 * 1024
# 异常文本进 body 与响应头的截断长度：够定位，不把一条头撑成一篇堆栈。
MAX_EXCEPTION_CHARS = 2000
HEADER_TEXT_LIMIT = 300


class DubboExecError(RuntimeError):
    """配置 / 网络 / 协议 / 解码错误（执行核折成 ok=False 的人话）。"""


@dataclass(frozen=True)
class DubboOutcome:
    body_text: str
    address: str
    interface: str
    method: str
    group: str
    version: str
    # value / null / exception：null 与「空字符串返回值」在 body 上都是 ""，靠这个分开。
    response_kind: str
    exception: str
    attachments: dict[str, str]
    payload_bytes: int
    elapsed_ms: int


def _hessian() -> Any:
    """惰性 import：没装 hessian2 的部署里，其他协议照常工作，只有 Dubbo 报一句人话。"""
    try:
        import hessian2
    except ImportError as exc:  # pragma: no cover - 依赖缺失时才有
        raise DubboExecError(
            "未安装 hessian2：Dubbo 执行需要 `pip install hessian2`") from exc
    return hessian2


def parse_address(registry: str) -> tuple[str, int]:
    """`dubbo://host:port` → (host, port)。端口缺省 20880；别的 scheme 直接拒。"""
    text = (registry or "").strip()
    if not text:
        raise DubboExecError("Dubbo 地址不能为空")
    if "://" not in text:
        raise DubboExecError(
            "Dubbo 地址必须写成 dubbo://host:port，收到 " + repr(text))
    scheme, rest = text.split("://", 1)
    if scheme.lower() != "dubbo":
        raise DubboExecError(
            "本批只支持直连 dubbo://host:port，不支持 " + scheme + ":// 注册中心"
            "（zookeeper / nacos 需要注册中心客户端，尚未验证）")
    rest = rest.split("/", 1)[0]  # 容错：dubbo://host:port/com.foo.Bar 只取地址
    if not rest:
        raise DubboExecError("Dubbo 地址缺少 host：" + repr(registry))
    if rest.startswith("["):  # IPv6 字面量 [::1]:20880
        host, _, tail = rest[1:].partition("]")
        port_text = tail[1:] if tail.startswith(":") else ""
    else:
        host, _, port_text = rest.partition(":")
    if not host:
        raise DubboExecError("Dubbo 地址缺少 host：" + repr(registry))
    if not port_text:
        return host, DUBBO_DEFAULT_PORT
    try:
        port = int(port_text)
    except ValueError as exc:
        raise DubboExecError("Dubbo 地址里的端口不是整数：" + repr(port_text)) from exc
    if not 1 <= port <= 65535:
        raise DubboExecError("Dubbo 端口必须在 1..65535 之间，收到 " + str(port))
    return host, port


def build_frame(*, path: str, version: str, group: str, method: str,
                param_types: Sequence[str], args: Sequence[Any],
                request_id: int, timeout_ms: int,
                attachments: Mapping[str, str] | None = None,
                generic: bool = True) -> bytes:
    """拼一帧请求（头 + body）。纯函数，不碰网络——单测直接解回来比对。

    `generic=True` 时 method 固定 `$invoke`、param_types 固定三个描述符、args 是
    `[目标方法名, 类型名数组, 参数数组]`；`generic=False` 走强类型调用（本批产品路径
    不用，留着给单测钉「描述符直连也能通」）。
    """
    h = _hessian()
    if generic:
        method = "$invoke"
        param_types = GENERIC_PARAM_DESCRIPTORS
    parts = [
        h.dumps(DUBBO_PROTOCOL_VERSION),
        h.dumps(path),
        h.dumps(version),
        h.dumps(method),
        h.dumps("".join(param_types)),
    ]
    parts.extend(h.dumps(a) for a in args)
    parts.append(h.dumps(_merge_attachments(path, version, group, timeout_ms,
                                            attachments, generic=generic)))
    body = b"".join(parts)
    flag = FLAG_REQUEST | FLAG_TWOWAY | SER_HESSIAN2
    return (MAGIC + bytes([flag, 0]) + struct.pack(">Q", request_id)
            + struct.pack(">I", len(body)) + body)


def _merge_attachments(path: str, version: str, group: str, timeout_ms: int,
                       extra: Mapping[str, str] | None, *, generic: bool) -> dict[str, str]:
    """用户 attachments 打底，内置键**覆盖**它们。

    内置键（path/interface/version/group）是 provider 找 exporter 的依据：让用户覆盖
    只会把「服务找不到」变成一句难以归因的错，所以这里静默以内置为准（计划 §4.3）。

    `generic` 必须跟着帧体走：泛化调用写 `$invoke` + 描述符，attachment 才是
    `generic=true`；强类型帧写真实方法 + 描述符时写 `true` 会让 provider 用泛化
    解码器去解强类型 body，两边对不上。产品路径只用泛化，这条靠单测钉住。
    """
    out: dict[str, str] = {}
    if extra:
        for key, value in extra.items():
            out[str(key)] = str(value)
    out.update({
        "path": path,
        "interface": path,
        "version": version,
        "group": group,
        "timeout": str(timeout_ms),
        "generic": "true" if generic else "false",
        "dubbo": DUBBO_PROTOCOL_VERSION,
    })
    return out


def parse_response_body(body: bytes) -> tuple[str, Any, dict[str, str]]:
    """响应体 → (kind, value, attachments)。kind ∈ value / null / exception。

    这里必须 `loads_many`：body 是 `[flag, 值?, attachments?]` 三个 hessian 值
    （见模块 docstring 与 spike 报告 §4.3）。
    """
    h = _hessian()
    if not body:
        raise DubboExecError("响应 body 为空（provider 没回数据）")
    try:
        # unknown_class="dict"：Java 侧的 Pojo / 异常对象按「类名 + 字段」解成字典，
        # 而不是 DecodeError。本批不做 nativejava（没有 Java 类元数据可还原），但
        # 「解成字段字典再转 JSON」已经能让断言与报告用起来；报错说「解不出」才是撒谎。
        items = h.loads_many(body, unknown_class="dict")
    except Exception as exc:  # noqa: BLE001 - hessian 库的异常族不稳定，统一折成一句
        raise DubboExecError(
            "响应体不是合法的 hessian2（前 64 字节：" + body[:64].hex() + "）："
            + str(exc)[:160]) from exc
    if not items:
        raise DubboExecError("响应体解码后为空")
    kind = items[0]
    if not isinstance(kind, int) or isinstance(kind, bool):
        raise DubboExecError("响应类型字段不是整数：" + repr(kind)[:80])
    value = items[1] if len(items) > 1 else None
    attachments_raw = items[2] if len(items) > 2 else None
    attachments = ({str(k): str(v) for k, v in attachments_raw.items()}
                   if isinstance(attachments_raw, Mapping) else {})
    if kind in (RESPONSE_WITH_EXCEPTION, RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS):
        return "exception", value, attachments
    if kind in (RESPONSE_NULL, RESPONSE_NULL_WITH_ATTACHMENTS):
        return "null", None, attachments
    if kind in (RESPONSE_VALUE, RESPONSE_VALUE_WITH_ATTACHMENTS):
        return "value", value, attachments
    raise DubboExecError("未知的响应类型：" + str(kind)
                         + "（只认识 0..5，provider 与本实现协议版本不一致？）")


def format_value(value: Any) -> str:
    """返回值 → 响应体文本：字符串就是它本身，其余转 JSON。

    字符串不做 JSON 引号包裹是刻意的：`body_contains` 这类断言对着 `hello world`
    写最自然，套一层引号会让所有既有断言写法在这一个协议上突然失效。
    """
    if isinstance(value, str):
        return value
    if value is None:
        return "null"
    try:
        return json.dumps(value, ensure_ascii=False, default=str)
    except (TypeError, ValueError):  # pragma: no cover - default=str 已经兜住绝大多数
        return str(value)


def _strip_stack(text: str) -> str:
    """砍掉堆栈帧：从第一行 "at …" 起整段丢弃。

    异常串本身往往重复一遍（Dubbo 的 detailMessage 就是「异常 + 堆栈」），留着只会把
    报告第一行撑成一屏；报告该给的是「哪个异常、说了什么」，不是别人的栈。
    """
    kept: list[str] = []
    for line in text.splitlines():
        if line.strip().startswith("at ") and kept:
            break
        kept.append(line)
    return " ".join(" ".join(kept).split())


def exception_text(value: Any) -> str:
    """Java 异常对象 → 一行可读文本。

    不假装能还原堆栈：hessian 里的 Throwable 是个字段字典，取「类名 + 消息」这一段
    最有用。Dubbo 的 `GenericException` 会额外带 `exceptionClass` / `exceptionMessage`
    （干净的原异常），优先用它；否则退回 `detailMessage` 的第一行（后面全是堆栈）。
    """
    if value is None:
        text = "provider 抛异常（无详情）"
    elif isinstance(value, str):
        text = value
    elif isinstance(value, Mapping):
        cls = value.get("exceptionClass") or value.get("class") \
            or value.get("@class") or value.get("javaClassName")
        msg = value.get("exceptionMessage")
        if msg is None:
            detail = value.get("detailMessage") or value.get("message")
            if isinstance(detail, str):
                # detailMessage 常常是「异常串 + 换行 + 堆栈」：只留第一段
                msg = detail.splitlines()[0] if detail.strip() else detail
            else:
                msg = detail
        if cls or msg:
            text = (str(cls) + ": " if cls else "") + str(msg or "")
        else:
            text = repr(value)
    else:
        text = repr(value)
    return _strip_stack(text)[:MAX_EXCEPTION_CHARS]


def one_line(text: str, limit: int = HEADER_TEXT_LIMIT) -> str:
    """响应头只放单行短文本：换行/回车会把一条头撑成两行，过长的截断并标省略号。"""
    flat = " ".join(str(text).split())
    return flat if len(flat) <= limit else flat[:limit] + "…"


def error_body_text(body: bytes, limit: int = 500) -> str:
    """status≠20 时的 body → 一句能定位的文本。

    Dubbo 的失败响应 body 不统一：`BAD_REQUEST` 是「一个 hessian 字符串」，`SERVICE_ERROR`
    是「异常对象」，还有些实现直接写裸文本。三种都试一遍，实在解不出就报 hex 前缀——
    绝不把二进制原样拼进错误句（那会把报告里的第一行变成乱码）。
    """
    if not body:
        return ""
    h = _hessian()
    try:
        items = h.loads_many(body, unknown_class="dict")
    except Exception:  # noqa: BLE001 - 不是 hessian 就当裸文本处理
        items = []
    if len(items) == 1 and isinstance(items[0], str):
        return one_line(_strip_stack(items[0]), limit)
    if len(items) >= 2 and items[0] in (RESPONSE_WITH_EXCEPTION,
                                        RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS):
        return one_line(exception_text(items[1]), limit)
    try:
        return one_line(body[:limit].decode("utf-8"), limit)
    except UnicodeDecodeError:
        return "（body 前 64 字节 hex：" + body[:64].hex() + "）"


async def _read_exactly(reader: asyncio.StreamReader, size: int, *, timeout_s: float,
                        address: str) -> bytes:
    try:
        return await asyncio.wait_for(reader.readexactly(size), timeout_s)
    except TimeoutError as exc:
        raise DubboExecError(
            "等待 Dubbo 响应超时（" + address + "）：" + str(int(timeout_s * 1000))
            + " ms 内没收到完整响应") from exc
    except asyncio.IncompleteReadError as exc:
        raise DubboExecError(
            "Dubbo 连接被对端关闭（" + address + "）：期望再收 "
            + str(size - len(exc.partial)) + " 字节") from exc


async def dubbo_invoke(conn: Mapping[str, Any], *, interface: str, method: str,
                       parameter_types: Sequence[str], args: Sequence[Any],
                       group: str = "", version: str = "", timeout_ms: int = 5000,
                       attachments: Mapping[str, str] | None = None) -> DubboOutcome:
    """一次泛化调用。配置/网络/协议/解码错误一律 `DubboExecError`。"""
    _hessian()  # 早失败：没装依赖时不该先花一次 TCP 握手
    host = str(conn.get("host") or "").strip()
    if not host:
        raise DubboExecError("Dubbo 连接缺少 host")
    port_raw = conn.get("port")
    port = port_raw if isinstance(port_raw, int) and not isinstance(port_raw, bool) \
        else DUBBO_DEFAULT_PORT
    if not 1 <= port <= 65535:
        raise DubboExecError("Dubbo 端口必须在 1..65535 之间，收到 " + str(port))
    address = host + ":" + str(port)
    interface = interface.strip()
    method = method.strip()
    if not interface:
        raise DubboExecError("Dubbo 请求缺少 interface（接口全名）")
    if not method:
        raise DubboExecError("Dubbo 请求缺少 method")

    extra = dict(attachments or {})
    token = conn.get("token")
    if isinstance(token, str) and token:
        # Dubbo 的 TokenFilter 读 attachments.token（URL 上的 token 在直连时没有 URL 可挂）
        extra["token"] = token

    request_id = random.getrandbits(63)
    frame = build_frame(path=interface, version=version, group=group, method=method,
                        param_types=(), args=[method, list(parameter_types), list(args)],
                        request_id=request_id, timeout_ms=timeout_ms,
                        attachments=extra, generic=True)

    timeout_s = max(timeout_ms, 1) / 1000
    started = time.monotonic()
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port), timeout_s)
    except TimeoutError as exc:
        raise DubboExecError(
            "Dubbo 连接超时（" + address + "）：" + str(timeout_ms) + " ms 内没连上"
            "（检查 host/port 与 provider 是否在运行）") from exc
    except OSError as exc:
        raise DubboExecError("Dubbo 连接失败（" + address + "）：" + str(exc)[:200]) from exc

    try:
        writer.write(frame)
        try:
            await asyncio.wait_for(writer.drain(), timeout_s)
        except TimeoutError as exc:
            raise DubboExecError("发送 Dubbo 请求超时（" + address + "）") from exc

        head = await _read_exactly(reader, 16, timeout_s=timeout_s, address=address)
        if head[:2] != MAGIC:
            raise DubboExecError(
                "响应头 magic 不对（" + address + "）：" + head[:2].hex()
                + "，这个端口上跑的可能不是 Dubbo provider")
        flag, status = head[2], head[3]
        resp_id = struct.unpack(">Q", head[4:12])[0]
        length = struct.unpack(">I", head[12:16])[0]
        if length > MAX_RESPONSE_BYTES:
            raise DubboExecError(
                "响应体声明 " + str(length) + " 字节，超过上限 "
                + str(MAX_RESPONSE_BYTES) + "（拒收以免把进程内存打满）")
        body = await _read_exactly(reader, length, timeout_s=timeout_s,
                                   address=address) if length else b""
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:  # noqa: BLE001 - 关闭失败不影响已拿到的结果
            pass

    elapsed_ms = int((time.monotonic() - started) * 1000)
    if flag & FLAG_EVENT:
        raise DubboExecError("收到事件帧而不是响应（" + address + "）")
    if resp_id != request_id:
        raise DubboExecError(
            "响应 requestId 不匹配（" + address + "）：期望 " + str(request_id)
            + "，收到 " + str(resp_id) + "（可能有别的连接复用了这个 socket）")
    if status != STATUS_OK:
        # 状态码之外把 body 折成一句人话：BAD_REQUEST 的 body 就是
        # "Fail to decode request due to: ..." 这种一眼能定位的说明。
        detail = error_body_text(body)
        # 40 是最容易误导人的一格：provider 侧报的是「parameterTypes=null」，真实原因
        # 往往是 group/version 与服务端 ServiceConfig 不一致（**留空也算不一致**，
        # 实测 Dubbo 3.2.10 空 version 就走到这里）。把这次发出去的两个值摊开，
        # 免得用户对着 "null" 猜半天。
        hint = ""
        if status == 40:
            hint = ("（本次发送 group=" + repr(group) + " version=" + repr(version)
                    + "；与服务端导出的 group/version 不一致、或留空，都会让 provider 解码失败）")
        raise DubboExecError(
            "provider 返回状态 " + str(status)
            + "（" + STATUS_NAMES.get(status, "UNKNOWN") + "）："
            + (detail or "（body 为空）") + hint)

    kind, value, resp_attachments = parse_response_body(body)
    if kind == "exception":
        text = exception_text(value)
        return DubboOutcome(text, address, interface, method, group, version,
                            kind, text, resp_attachments, len(body), elapsed_ms)
    return DubboOutcome(format_value(value), address, interface, method, group, version,
                        kind, "", resp_attachments, len(body), elapsed_ms)
