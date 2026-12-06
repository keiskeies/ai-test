"""Dubbo 直连 + hessian2 的技术验证（spike，不进产品代码）。

只回答一个问题：**Python 能不能直接跟一个 Java Dubbo provider 说话**——不引注册中心、
不引 JVM 客户端、不引 sidecar。说通了才谈「Dubbo 协议要不要立项」。

协议帧（dubbo 协议 v2）：
    16 字节头：magic(2) flag(1) status(1) requestId(8) bodyLen(4)
    flag：bit7=request、bit6=twoway、低 5 位=序列化 id（hessian2 = 2）
    body：dubboVersion / path / version / method / 参数类型描述符 / 各参数 / attachments

参数类型描述符是 JVM 那套：`Ljava/lang/String;`、`I`、`Ljava/util/Map;`，多个直接拼接。
"""
from __future__ import annotations

import socket
import struct
import sys
import time

import hessian2

MAGIC = b"\xda\xbb"
SER_HESSIAN2 = 2
FLAG_REQUEST = 0x80
FLAG_TWOWAY = 0x40
STATUS_OK = 20

# 响应体：Dubbo 的 Hessian2ObjectOutput.writeByte 实际写的是 **hessian int**（0x94 = 4），
# 所以整个 body 是 [flag, 值?, attachments?] 三个 hessian 值，不能按「裸字节 + 值」切。
RESPONSE_WITH_EXCEPTION = 0
RESPONSE_VALUE = 1
RESPONSE_NULL = 2
RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS = 3
RESPONSE_VALUE_WITH_ATTACHMENTS = 4
RESPONSE_NULL_WITH_ATTACHMENTS = 5


class DubboError(RuntimeError):
    pass


def _header(flag: int, status: int, request_id: int, length: int) -> bytes:
    return (MAGIC + bytes([flag, status])
            + struct.pack(">Q", request_id) + struct.pack(">I", length))


def build_request(*, path: str, version: str, group: str, method: str,
                  param_types: list[str], args: list[object],
                  request_id: int, timeout_ms: int = 5000) -> bytes:
    parts = [
        hessian2.dumps("2.0.2"),        # dubbo protocol version
        hessian2.dumps(path),
        hessian2.dumps(version),
        hessian2.dumps(method),
        hessian2.dumps("".join(param_types)),
    ]
    for arg in args:
        parts.append(hessian2.dumps(arg))
    attachments = {
        "path": path,
        "interface": path,
        "version": version,
        "group": group,
        "timeout": str(timeout_ms),
        "generic": "false",
        "dubbo": "2.0.2",
    }
    parts.append(hessian2.dumps(attachments))
    body = b"".join(parts)
    return _header(FLAG_REQUEST | FLAG_TWOWAY | SER_HESSIAN2, 0, request_id, len(body)) + body


def _recv_exact(sock: socket.socket, size: int) -> bytes:
    buf = b""
    while len(buf) < size:
        chunk = sock.recv(size - len(buf))
        if not chunk:
            raise DubboError("连接被对端关闭（期望再收 " + str(size - len(buf)) + " 字节）")
        buf += chunk
    return buf


def call(host: str, port: int, *, path: str, version: str, group: str, method: str,
         param_types: list[str], args: list[object], timeout_s: float = 5.0):
    request_id = int(time.time() * 1000) & 0x7FFFFFFFFFFFFFFF
    payload = build_request(path=path, version=version, group=group, method=method,
                            param_types=param_types, args=args, request_id=request_id,
                            timeout_ms=int(timeout_s * 1000))
    started = time.monotonic()
    with socket.create_connection((host, port), timeout=timeout_s) as sock:
        sock.settimeout(timeout_s)
        sock.sendall(payload)
        head = _recv_exact(sock, 16)
        if head[:2] != MAGIC:
            raise DubboError("响应头 magic 不对：" + head[:2].hex())
        flag, status = head[2], head[3]
        resp_id = struct.unpack(">Q", head[4:12])[0]
        length = struct.unpack(">I", head[12:16])[0]
        body = _recv_exact(sock, length) if length else b""
    elapsed_ms = int((time.monotonic() - started) * 1000)
    if resp_id != request_id:
        raise DubboError("requestId 不匹配：" + str(resp_id) + " != " + str(request_id))
    if flag & 0x20:
        raise DubboError("收到事件帧（不是响应）")
    if status != STATUS_OK:
        raise DubboError("provider 返回状态 " + str(status) + "，body=" + body[:200].hex())
    if not body:
        raise DubboError("响应 body 为空")
    items = hessian2.loads_many(body)
    kind = items[0]
    if kind in (RESPONSE_WITH_EXCEPTION, RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS):
        raise DubboError("provider 抛异常：" + repr(items[1] if len(items) > 1 else None))
    if kind in (RESPONSE_NULL, RESPONSE_NULL_WITH_ATTACHMENTS):
        return None, elapsed_ms
    if kind not in (RESPONSE_VALUE, RESPONSE_VALUE_WITH_ATTACHMENTS):
        raise DubboError("未知的响应类型：" + repr(kind))
    return items[1], elapsed_ms


# $invoke 自身的参数描述符（不是目标方法的）：String, String[], Object[]
GENERIC_PARAM_TYPES = ["Ljava/lang/String;", "[Ljava/lang/String;", "[Ljava/lang/Object;"]


def generic_call(host: str, port: int, *, path: str, version: str, group: str,
                 method: str, java_types: list[str], args: list[object],
                 timeout_s: float = 5.0):
    """泛化调用：method=$invoke，参数是 (方法名, 类型名数组, 参数数组)。

    用 3 参重载而不是 4 参（带 attachments 的那个）——实测 4 参会 decode 失败
    （provider 报 `parameterTypes=null`），3 参稳定。attachments 仍走帧尾那份 map。
    """
    request_id = int(time.time() * 1000) & 0x7FFFFFFFFFFFFFFF
    payload = build_request(path=path, version=version, group=group, method="$invoke",
                            param_types=GENERIC_PARAM_TYPES,
                            args=[method, java_types, args], request_id=request_id,
                            timeout_ms=int(timeout_s * 1000))
    with socket.create_connection((host, port), timeout=timeout_s) as sock:
        sock.settimeout(timeout_s)
        sock.sendall(payload)
        head = _recv_exact(sock, 16)
        status = head[3]
        length = struct.unpack(">I", head[12:16])[0]
        body = _recv_exact(sock, length) if length else b""
    if status != STATUS_OK:
        raise DubboError("provider 返回状态 " + str(status) + "：" + body[:160].decode("utf-8", "replace"))
    items = hessian2.loads_many(body)
    if items[0] in (RESPONSE_WITH_EXCEPTION, RESPONSE_WITH_EXCEPTION_AND_ATTACHMENTS):
        raise DubboError("provider 抛异常：" + repr(items[1] if len(items) > 1 else None))
    return items[1]


def main() -> int:
    host, port = "127.0.0.1", 20880
    path, version, group = "com.example.spike.DemoService", "1.0.0", "spike"
    cases = [
        ("sayHello", ["Ljava/lang/String;"], ["world"]),
        ("add", ["I", "I"], [20, 22]),
        ("echoMap", ["Ljava/util/Map;"], [{"a": "1", "b": "2"}]),
    ]
    failures = 0
    for method, types, args in cases:
        try:
            value, ms = call(host, port, path=path, version=version, group=group,
                             method=method, param_types=types, args=args)
            print("OK   " + method + "(" + ", ".join(map(str, args)) + ") -> "
                  + repr(value) + "  [" + str(ms) + " ms]")
        except Exception as exc:                      # noqa: BLE001 - spike 只求把原因打全
            failures += 1
            print("FAIL " + method + "：" + type(exc).__name__ + ": " + str(exc))
    print("-- 泛化调用（$invoke，用户只给 java 类型名，不需要 JVM 描述符）--")
    for method, java_types, args in [
        ("sayHello", ["java.lang.String"], ["generic"]),
        ("add", ["int", "int"], [20, 22]),
        ("echoMap", ["java.util.Map"], [{"k": "v"}]),
    ]:
        try:
            value = generic_call(host, port, path=path, version=version, group=group,
                                 method=method, java_types=java_types, args=args)
            print("OK   $invoke " + method + "(" + ", ".join(map(str, args)) + ") -> " + repr(value))
        except Exception as exc:                      # noqa: BLE001
            failures += 1
            print("FAIL $invoke " + method + "：" + type(exc).__name__ + ": " + str(exc))
    print("RESULT " + ("ALL_OK" if failures == 0 else str(failures) + "_FAILED"))
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
