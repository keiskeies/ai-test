"""Dubbo 编解码单测（D406）——**不联网、不需要 Java**，任何机器都能跑。

钉的是三件最容易悄悄坏掉的事：

1. 帧头 16 字节（magic / flag / requestId / bodyLen）与请求体各字段的顺序；
2. 响应体是 `[flag, 值?, attachments?]` 三个 hessian 值（不是「裸字节 + 值」）——
   spike 报告 §4.3 的坑，谁按老写法切第 1 字节这里就红；
3. 写侧词表：注册中心/描述符/参数个数这些「填错就等着 provider 报天书」的形态。

端到端（真 Java provider）在 `test_dubbo_exec.py`，这里只做纯函数。
"""
from __future__ import annotations

import struct

import hessian2
import pytest
from pydantic import ValidationError

from app.modules.api_test.protocol_schemas import (
    DubboRequest,
    normalize_overlay,
    normalize_request,
)
from app.shared.dubbo_exec import (
    FLAG_REQUEST,
    FLAG_TWOWAY,
    MAGIC,
    SER_HESSIAN2,
    DubboExecError,
    build_frame,
    error_body_text,
    exception_text,
    format_value,
    one_line,
    parse_address,
    parse_response_body,
)
from app.shared.protocol_specs import derive_identity, require_enabled

REQ_ID = 0x0102030405060708


def _frame(**over) -> bytes:
    kw = {"path": "com.example.DemoService", "version": "1.0.0", "group": "spike",
          "method": "sayHello", "param_types": (), "args": ["sayHello", ["java.lang.String"],
                                                             ["world"]],
          "request_id": REQ_ID, "timeout_ms": 5000, "attachments": None, "generic": True}
    kw.update(over)
    return build_frame(**kw)


# —— 帧头与请求体 ——————————————————————————————————————————


def test_header_is_sixteen_bytes_and_flag_says_hessian2_twoway() -> None:
    frame = _frame()
    assert frame[:2] == MAGIC == b"\xda\xbb"
    flag, status = frame[2], frame[3]
    assert status == 0
    assert flag == (FLAG_REQUEST | FLAG_TWOWAY | SER_HESSIAN2) == 0xC2
    assert struct.unpack(">Q", frame[4:12])[0] == REQ_ID
    assert struct.unpack(">I", frame[12:16])[0] == len(frame) - 16


def test_body_order_and_generic_descriptors() -> None:
    """body = 协议版本 | path | version | method | 描述符 | 各参数 | attachments。"""
    body = _frame()[16:]
    items = hessian2.loads_many(body)
    assert items[0] == "2.0.2"
    assert items[1] == "com.example.DemoService"
    assert items[2] == "1.0.0"
    # 泛化调用：method 恒 $invoke，描述符是「String, String[], Object[]」拼起来的
    assert items[3] == "$invoke"
    assert items[4] == "Ljava/lang/String;[Ljava/lang/String;[Ljava/lang/Object;"
    # 三个 $invoke 参数：目标方法名 / 类型名数组 / 参数数组
    assert items[5] == "sayHello"
    assert items[6] == ["java.lang.String"]
    assert items[7] == ["world"]
    assert isinstance(items[8], dict)


def test_attachments_carry_routing_keys_and_builtins_win() -> None:
    """内置键覆盖用户值：让用户改 path 只会把「服务找不到」变成一句难归因的错。"""
    body = _frame(attachments={"path": "evil.Path", "interface": "evil.Path",
                               "tenant": "t1"})[16:]
    att = hessian2.loads_many(body)[-1]
    assert att["path"] == "com.example.DemoService"
    assert att["interface"] == "com.example.DemoService"
    assert att["group"] == "spike"
    assert att["version"] == "1.0.0"
    assert att["timeout"] == "5000"
    assert att["generic"] == "true"
    assert att["tenant"] == "t1"  # 用户自己的键保留


def test_non_generic_frame_uses_real_method_and_descriptors() -> None:
    """强类型调用（本批产品路径不用，但编解码要能说清两者差别）。"""
    body = _frame(generic=False, method="add", param_types=["I", "I"], args=[20, 22])[16:]
    items = hessian2.loads_many(body)
    assert items[3] == "add"
    assert items[4] == "II"
    assert items[5:7] == [20, 22]
    # review 发现：帧体是强类型时 attachment 也必须说 generic=false，否则 provider
    # 会拿泛化解码器来解强类型 body。与 test_generic_frame 的 generic=true 成对。
    assert items[-1]["generic"] == "false"


# —— 响应体三种形态 ————————————————————————————————————————


def test_parse_value_with_attachments() -> None:
    body = hessian2.dumps_many([4, "hello world", {"dubbo": "2.0.2"}])
    kind, value, att = parse_response_body(body)
    assert (kind, value, att) == ("value", "hello world", {"dubbo": "2.0.2"})


def test_parse_null_without_attachments() -> None:
    kind, value, att = parse_response_body(hessian2.dumps_many([2]))
    assert kind == "null" and value is None and att == {}


def test_parse_exception_variants() -> None:
    body = hessian2.dumps_many([0, {"detailMessage": "boom"}])
    assert parse_response_body(body)[0] == "exception"
    body3 = hessian2.dumps_many([3, {"detailMessage": "boom"}, {"dubbo": "2.0.2"}])
    kind, value, att = parse_response_body(body3)
    assert kind == "exception" and value["detailMessage"] == "boom"
    assert att == {"dubbo": "2.0.2"}


def test_parse_rejects_unknown_kind_and_garbage() -> None:
    with pytest.raises(DubboExecError) as exc:
        parse_response_body(hessian2.dumps_many([9, "x"]))
    assert "未知的响应类型" in str(exc.value)
    with pytest.raises(DubboExecError) as exc:
        parse_response_body(b"\xff\xff\xff")
    assert "不是合法的 hessian2" in str(exc.value)
    with pytest.raises(DubboExecError) as exc:
        parse_response_body(b"")
    assert "body 为空" in str(exc.value)


def test_parse_does_not_treat_first_byte_as_kind() -> None:
    """回归钉子：`0x94` 是 hessian int 4，不是「类型字节 0x94」。

    按「第 1 字节 = 类型，剩下 = 值」解析会在这一条上 trailing data——这正是 spike
    报告 §4.3 记录的坑，钉住它免得有人「顺手优化」回去。
    """
    body = hessian2.dumps_many([4, "hi"])
    assert body[0] == 0x94
    assert parse_response_body(body)[1] == "hi"


# —— 文本化 ————————————————————————————————————————————————


def test_format_value() -> None:
    assert format_value("hello") == "hello"          # 字符串不加 JSON 引号
    assert format_value(42) == "42"
    assert format_value(None) == "null"
    assert format_value({"a": 1}) == '{"a": 1}'
    assert format_value(["a", 2]) == '["a", 2]'


def test_exception_text_prefers_generic_exception_fields() -> None:
    """Dubbo 的 GenericException 带 exceptionClass/exceptionMessage：比 detailMessage 干净。"""
    value = {"exceptionClass": "java.lang.IllegalStateException",
             "exceptionMessage": "boom: x",
             "detailMessage": "java.lang.IllegalStateException: boom: x\r\n\tat A.b(A.java:1)"}
    assert exception_text(value) == "java.lang.IllegalStateException: boom: x"


def test_exception_text_cuts_stack_and_falls_back() -> None:
    text = exception_text({"detailMessage": "java.lang.RuntimeException: x\r\n\tat A.b(A.java:1)"})
    assert text == "java.lang.RuntimeException: x"
    assert exception_text(None) == "provider 抛异常（无详情）"
    assert exception_text("plain") == "plain"


def test_error_body_text_handles_three_shapes() -> None:
    """失败响应 body 不统一：hessian 字符串 / 异常对象 / 裸文本，三种都要能读。"""
    assert error_body_text(hessian2.dumps("Fail to decode request")) == "Fail to decode request"
    assert "boom" in error_body_text(hessian2.dumps_many([3, {"detailMessage": "boom"}, {}]))
    assert error_body_text(b"plain text failure") == "plain text failure"
    assert "hex" in error_body_text(b"\xff\xfe\x00\x01")
    assert error_body_text(b"") == ""


def test_one_line_flattens_and_truncates() -> None:
    assert one_line("a\nb\tc") == "a b c"
    assert one_line("x" * 400).endswith("…")
    assert len(one_line("x" * 400)) == 301


# —— 地址解析 ——————————————————————————————————————————————


def test_parse_address_accepts_direct_forms() -> None:
    assert parse_address("dubbo://10.0.0.1:20880") == ("10.0.0.1", 20880)
    assert parse_address("dubbo://host") == ("host", 20880)
    assert parse_address("dubbo://host:20880/com.foo.Bar") == ("host", 20880)
    assert parse_address("dubbo://[::1]:20880") == ("::1", 20880)


def test_parse_address_rejects_registry_and_bad_ports() -> None:
    with pytest.raises(DubboExecError) as exc:
        parse_address("zookeeper://h:2181")
    assert "只支持直连" in str(exc.value)
    with pytest.raises(DubboExecError):
        parse_address("nacos://h:8848")
    with pytest.raises(DubboExecError):
        parse_address("dubbo://")
    with pytest.raises(DubboExecError):
        parse_address("dubbo://host:abc")
    with pytest.raises(DubboExecError):
        parse_address("dubbo://host:0")
    with pytest.raises(DubboExecError):
        parse_address("host:20880")  # 少 scheme


# —— 写侧模型 ——————————————————————————————————————————————


def _req(**over) -> dict:
    base = {"registry": "dubbo://127.0.0.1:20880",
            "interface": "com.example.spike.DemoService", "method": "sayHello",
            "parameter_types": ["java.lang.String"], "args": ["world"]}
    base.update(over)
    return base


def test_request_defaults_and_normalize() -> None:
    req = normalize_request("dubbo", _req())
    assert req is not None
    assert req["serialization"] == "hessian2"
    assert req["timeout_ms"] == 5000
    assert req["group"] == "" and req["service_version"] == ""
    assert req["attachments"] == {}


def test_request_rejects_registry_center() -> None:
    with pytest.raises(ValidationError) as exc:
        DubboRequest.model_validate(_req(registry="zookeeper://h:2181"))
    assert "只支持直连" in str(exc.value)


def test_request_rejects_url_as_interface_and_descriptor_as_type() -> None:
    with pytest.raises(ValidationError) as exc:
        DubboRequest.model_validate(_req(interface="dubbo://h:1/com.foo.Bar"))
    assert "不是地址" in str(exc.value)
    with pytest.raises(ValidationError) as exc:
        DubboRequest.model_validate(_req(interface="DemoService"))
    assert "带包名的全名" in str(exc.value)
    with pytest.raises(ValidationError) as exc:
        DubboRequest.model_validate(
            _req(parameter_types=["Ljava/lang/String;"], args=["x"]))
    assert "不是 JVM 描述符" in str(exc.value)
    with pytest.raises(ValidationError):
        DubboRequest.model_validate(_req(parameter_types=["[Ljava/lang/String;"], args=[["x"]]))


def test_request_requires_args_to_match_types() -> None:
    with pytest.raises(ValidationError) as exc:
        DubboRequest.model_validate(_req(args=["a", "b"]))
    assert "一一对应" in str(exc.value)
    # 无参方法：两个都空是合法的
    ok = DubboRequest.model_validate(_req(parameter_types=[], args=[]))
    assert ok.args == []


def test_request_rejects_credentials_and_unknown_keys() -> None:
    with pytest.raises(ValidationError):
        DubboRequest.model_validate(_req(token="t"))
    with pytest.raises(ValidationError):
        DubboRequest.model_validate(_req(password="p"))
    with pytest.raises(ValidationError):
        DubboRequest.model_validate(_req(serialization="fastjson"))
    with pytest.raises(ValidationError):
        DubboRequest.model_validate(_req(attachments={"n": 1}))


def test_request_allows_placeholders_everywhere() -> None:
    req = DubboRequest.model_validate(_req(
        registry="${dubbo_addr}", interface="${iface}", method="${m}",
        parameter_types=["${t}"], args=["${v}"], group="${g}"))
    assert req.registry == "${dubbo_addr}"


def test_overlay_partial_and_strict() -> None:
    assert normalize_overlay("dubbo", {}) is None
    assert normalize_overlay("dubbo", {"method": "add"}) == {"method": "add"}
    assert normalize_overlay("dubbo", {"args": [1, 2]}) == {"args": [1, 2]}
    # 覆盖层只改方法名时不判 args 与类型个数（那一半来自定义）
    assert normalize_overlay("dubbo", {"parameter_types": ["int"]}) == {"parameter_types": ["int"]}
    with pytest.raises(ValidationError):
        normalize_overlay("dubbo", {"topic": "x"})
    with pytest.raises(ValidationError):
        normalize_overlay("dubbo", {"registry": "nacos://h:8848"})


def test_identity_and_enabled() -> None:
    assert derive_identity("dubbo", {"interface": "com.foo.Bar", "method": "m"}) == (
        "DUBBO", "com.foo.Bar#m")
    require_enabled("dubbo")  # 不抛 = 已开放
