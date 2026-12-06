"""Dubbo 端到端（D406）：**真 Java provider**，没有 Java 就整组 skip（不假绿）。

靶子见 `tests/dubbo_targets.py`（`spike/dubbo-spike` 的 provider，随机端口）。
这里钉的是执行核对外承诺的四条路：

1. 正常值 → `status=200` + body 是返回值（字符串就是它本身，Map 转 JSON）；
2. provider 抛业务异常 → **仍是 200**，异常文本进 body 与 `x-dubbo-exception` 头；
3. RPC 层失败（服务/方法不存在）→ `ok=False`，错误句点名 provider 状态码；
4. 连不上 / 注册中心 / 连接 id 不存在 → `ok=False`，文案能区分「配置错」与「网络错」。
"""
from __future__ import annotations

import pytest

from app.modules.execution.protocols import run_protocol
from tests.dubbo_targets import (
    GROUP,
    INTERFACE,
    VERSION,
    dubbo_options,
    start_provider_or_skip,
)


@pytest.fixture(scope="module")
def provider():
    p = start_provider_or_skip()
    try:
        yield p
    finally:
        p.stop()


def _req(port: int, **over) -> dict:
    base = {"registry": "dubbo://127.0.0.1:" + str(port), "interface": INTERFACE,
            "method": "sayHello", "parameter_types": ["java.lang.String"],
            "args": ["world"], "group": GROUP, "service_version": VERSION}
    base.update(over)
    return base


# —— 正常值 ————————————————————————————————————————————————


async def test_say_hello_returns_value_and_headers(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, assertions=[
        {"type": "status_code", "expected": 200},
        {"type": "body_contains", "expected": "hello world"},
        {"type": "header_exists", "expected": "x-dubbo-address"},
    ]))
    assert out.ok, out.error
    assert out.status == 200
    assert out.body_text == "hello world"
    assert out.passed(), out.assertions
    assert out.headers["x-dubbo-address"] == "127.0.0.1:" + str(provider.port)
    assert out.headers["x-dubbo-interface"] == INTERFACE
    assert out.headers["x-dubbo-method"] == "sayHello"
    assert out.headers["x-dubbo-group"] == GROUP
    assert out.headers["x-dubbo-version"] == VERSION
    assert out.headers["x-dubbo-exception"] == ""
    assert out.headers["content-type"] == "application/json"
    # 快照里不出现任何凭据（token 只在环境连接段）
    assert "token" not in (out.sent_request or {})


async def test_provider_log_has_no_jdk_module_reflection_warning(provider) -> None:
    """两个 --add-opens 必须真生效：hessian 静态初始化不许往日志里倒反射栈。

    这不是「日志洁癖」：真失败时同一个 stdout/stop 会只留最后 20 行，一屏
    InaccessibleObjectException 会把 provider 侧的真实原因冲掉。
    """
    out = await run_protocol("dubbo", _req(provider.port))
    assert out.ok, out.error
    assert "InaccessibleObjectException" not in provider.log_text(), provider.log_text()[-2000:]


async def test_primitive_and_map_arguments(provider) -> None:
    add = await run_protocol("dubbo", _req(provider.port, method="add",
                                           parameter_types=["int", "int"], args=[20, 22]))
    assert add.ok, add.error
    assert add.body_text == "42"

    echo = await run_protocol("dubbo", _req(
        provider.port, method="echoMap", parameter_types=["java.util.Map"],
        args=[{"a": "1"}],
        assertions=[{"type": "json_path_equals", "path": "$.echoed", "expected": "true"}]))
    assert echo.ok, echo.error
    assert echo.passed(), echo.assertions
    assert '"a": "1"' in echo.body_text


async def test_variables_render_into_args(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, args=["${who}"]),
                             variables={"who": "bob"})
    assert out.ok, out.error
    assert out.body_text == "hello bob"


async def test_group_and_version_inherit_from_env_connection(provider) -> None:
    """请求里留空 → 用环境连接上的 group/version（连接段配的就是默认值）。

    只在 `registry` 写连接 id 时成立：写死 `dubbo://host:port` 时没有连接可继承。
    """
    req = _req(provider.port, registry="itest")
    req.pop("group")
    req.pop("service_version")
    out = await run_protocol("dubbo", req, dubbo_options=dubbo_options(provider.port))
    assert out.ok, out.error
    assert out.body_text == "hello world"
    assert out.headers["x-dubbo-group"] == GROUP


async def test_empty_version_says_why_it_failed(provider) -> None:
    """空 version 会让 provider 报 `parameterTypes=null`——错误句要把发出的值摊开。"""
    out = await run_protocol("dubbo", _req(provider.port, registry="itest",
                                           service_version=""),
                             dubbo_options={"connections": [
                                 {"id": "itest", "host": "127.0.0.1", "port": provider.port,
                                  "group": GROUP, "version": ""}]})
    assert out.ok is False
    assert "provider 返回状态" in (out.error or "")
    assert "version=''" in (out.error or "")


# —— provider 抛业务异常：是响应，不是传输失败 ————————————————


async def test_provider_exception_is_a_response_not_a_failure(provider) -> None:
    out = await run_protocol("dubbo", _req(
        provider.port, method="boom", args=["x"],
        assertions=[{"type": "status_code", "expected": 200},
                    {"type": "body_contains", "expected": "IllegalStateException"}]))
    assert out.ok is True, out.error          # 传输成功
    assert out.status == 200
    assert "IllegalStateException" in out.body_text
    assert "IllegalStateException" in out.headers["x-dubbo-exception"]
    assert out.headers["content-type"] == "text/plain"
    assert out.passed(), out.assertions
    # 堆栈不该原样进报告（只留「类名: 消息」）
    assert "\tat " not in out.body_text


# —— RPC 层失败：ok=False，文案点名状态码 ————————————————————


async def test_unknown_method_is_error_with_provider_status(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, method="nope",
                                           parameter_types=[], args=[]))
    assert out.ok is False
    assert "provider 返回状态" in (out.error or "")
    assert "SERVICE_ERROR" in (out.error or "")


async def test_wrong_version_is_error(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, service_version="9.9.9"))
    assert out.ok is False
    assert "provider 返回状态" in (out.error or "")


# —— 配置 / 网络错误 ————————————————————————————————————————


async def test_unreachable_port_says_connect_failed(provider) -> None:
    out = await run_protocol("dubbo", _req(1))  # 1 号端口不会有人监听
    assert out.ok is False
    assert "连接失败" in (out.error or "") or "连接超时" in (out.error or "")


async def test_missing_connection_id_points_at_env(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, registry="nope"),
                             dubbo_options=dubbo_options(provider.port))
    assert out.ok is False
    assert "环境未配置 Dubbo 连接「nope」" in (out.error or "")


async def test_registry_center_is_rejected_before_connecting(provider) -> None:
    out = await run_protocol("dubbo", _req(provider.port, registry="zookeeper://h:2181"))
    assert out.ok is False
    assert "只支持直连" in (out.error or "")


async def test_non_dubbo_port_reports_magic_mismatch() -> None:
    """对着一个不是 Dubbo 的端口说话：报「magic 不对」，而不是超时或空 body。"""
    import asyncio

    async def sink(reader, writer):
        writer.write(b"HTTP/1.1 400 Bad Request\r\n\r\n")
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(sink, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        out = await run_protocol("dubbo", _req(port))
    finally:
        server.close()
        await server.wait_closed()
    assert out.ok is False
    assert "magic" in (out.error or "")
