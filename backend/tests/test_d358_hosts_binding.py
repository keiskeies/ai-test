"""D358：环境 hosts 域名→IP 绑定（保 Host 头，与既有 domains 不等价）。

门禁腿：
- M1（机制，13 道「字段被写入→被读取」的真证明）：本地回环起一个**回显 Host 头**的 HTTP
  server，把 `fake.local` 绑到它，经 `run_api`（真实执行核）+ `build_hosts_transport` 发
  `http://fake.local/`——断言 (1) 请求成功、(2) server 收到的 Host 头仍是原域名。
  fake.local 不解析（正对照当场断言），能拿到响应只可能是重定向生效。
- M2（负对照，同批）：不配 hosts 时 `build_hosts_transport` 返回 None，执行核走默认路径
  逐字不变（不建重定向池）。
- D1/D2（派发，12/13 道「能力被派发」腿）：静态证明两条执行缝**真的**调用
  `build_hosts_transport` 并喂 hosts——api_test/services.py 读 `env.get("hosts")`、scenario
  context 在 `transport is None` 时按 hosts 建池。
- R1（DB 往返）：config.hosts 落库 → resolve_env_layers 出 dict → env_resolve 出 list。
"""
from __future__ import annotations

import http.server
import socket
import socketserver
import threading
from pathlib import Path

from app.modules.execution.core import run_api
from app.shared.hosts_transport import build_hosts_transport

BACKEND = Path(__file__).resolve().parent.parent


# —— M1/M2 共用：回环靶场（端口 0 自动分配，无 DNS、无端口碰撞，deterministic） ——


class _EchoHost(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"  # keep-alive：池化连接读响应不提前断开

    def do_GET(self) -> None:  # noqa: N802
        self.server.seen_host = self.headers.get("Host")
        b = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, *a) -> None:  # 静默
        pass


class _Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    seen_host: str | None = None


async def test_hosts_redirects_connect_but_keeps_host_header() -> None:
    """M1：fake.local 不解析，绑到回环靶后请求成功且 server 收到的 Host 头保持原域名。"""
    # 正对照：若哪天 fake.local 被解析，本腿判别力消失 ⇒ 当场红（不误绿）
    try:
        socket.getaddrinfo("fake.local", 80)
        raise AssertionError("fake.local 竟然可解析，M1 判别前提被破坏")
    except socket.gaierror:
        pass
    # 先起回环靶（端口 0 自动分配）拿到它的真实端口，再把 fake.local 指过去
    srv = _Server(("127.0.0.1", 0), _EchoHost)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        tr = build_hosts_transport({"fake.local": "127.0.0.1:" + str(port)}, verify=True, http2=False)
        result = await run_api({"method": "GET", "url": "http://fake.local/", "assertions": []},
                               transport=tr)
    finally:
        srv.shutdown()
    assert result.ok and result.status == 200, (result.ok, result.status, result.error)
    assert result.body_text == '{"ok":true}', result.body_text
    assert srv.seen_host == "fake.local", "Host 头必须仍是原域名，不是被换掉的 IP"


async def test_no_hosts_is_identity_not_redirect() -> None:
    """M2：hosts 为空/None ⇒ build_hosts_transport 返回 None（执行核沿用默认，逐字不变）。"""
    assert build_hosts_transport(None) is None
    assert build_hosts_transport({}) is None
    assert build_hosts_transport({"": "1.2.3.4"}) is None  # 域名空被读侧丢 ⇒ 视作无
    assert build_hosts_transport({"a.b": "1.2.3.4"}) is not None


# —— D 腿：静态派发证明（12/13 道「能力被派发」）——


def test_dispatch_api_test_seam() -> None:
    """api_test 执行缝真的按 env.hosts 建池，且只在调用方没自带 transport 时建。"""
    src = (BACKEND / "app" / "modules" / "api_test" / "services.py").read_text(encoding="utf-8-sig")
    assert "build_hosts_transport" in src, "api_test 缝未接 build_hosts_transport（死字段）"
    assert "env.get(\"hosts\")" in src, "api_test 缝未读 env.hosts（字段没被消费）"
    assert "effective_transport is None" in src, "未做「调用方没自带 transport」守卫（会覆盖测试双打）"


def test_dispatch_scenario_seam() -> None:
    """场景缝：ExecutionContext 在 transport is None 时按 hosts 建池；runner 把 env.hosts 传进来。"""
    ctx_src = (BACKEND / "app" / "modules" / "scenario" / "engine" / "context.py").read_text(encoding="utf-8-sig")
    assert "build_hosts_transport" in ctx_src, "场景 context 未接 build_hosts_transport（死字段）"
    # 守卫形状随 D406 长了 ssl_context 一档（没自带 transport 时，配了 hosts 或证书才建池），
    # 2026-12-07 本腿红的就是这条字面量停在 `transport is None and self.hosts`——语义没变（仍是
    # 「调用方没自带 transport」守卫），把钉的字面量跟到现势那行。
    assert "transport is None and (self.hosts or self.ssl_context is not None)" in ctx_src, "场景 context 缺「没自带 transport」守卫"
    runner_src = (BACKEND / "app" / "modules" / "scenario" / "engine" / "runner.py").read_text(encoding="utf-8-sig")
    assert "hosts=env.get(\"hosts\")" in runner_src, "runner 未把 env.hosts 传进 ExecutionContext"


# —— R 腿：DB 往返（写侧校验 + 读侧分层 + env_resolve 出参）——


async def test_hosts_round_trip(client, session, make_user) -> None:
    user, h = await make_user("d358r1")
    pid = (await client.post("/api/v1/projects", json={"name": "d358p"}, headers=h)).json()["id"]
    eid = (await client.post("/api/v1/envs", headers=h, json={
        "project_id": pid, "name": "hostsw",
        "config": {"hosts": [["api.local", "10.0.0.5"], ["gw.local", "10.0.0.9:8080"]]}})).json()["id"]

    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.env.services import resolve_env_layers
    layers = await resolve_env_layers(session, project_id=pid, env_id=eid)
    assert layers.hosts == {"api.local": "10.0.0.5", "gw.local": "10.0.0.9:8080"}, layers.hosts

    # env_resolve（注册表服务，非 HTTP 路由）出参是 list-of-pairs（跨模块契约）
    spec = REGISTRY.get("env_resolve")
    assert spec is not None, "env_resolve 未注册"
    ctx = ServiceCtx(entry="agent", user_id=user.id, user_name=user.name,
                     is_system_admin=user.is_system_admin,
                     perms={"env:config:read"}, db=session)
    out = await spec.handler(spec.model.model_validate({"project_id": pid, "env_id": eid}), ctx)
    assert sorted(out.hosts) == [["api.local", "10.0.0.5"], ["gw.local", "10.0.0.9:8080"]], out.hosts


async def test_hosts_write_side_rejects_bad_rows(client, make_user) -> None:
    _, h = await make_user("d358r2")
    pid = (await client.post("/api/v1/projects", json={"name": "d358p2"}, headers=h)).json()["id"]
    bad = [
        {"config": {"hosts": "not-a-list"}},                 # 非 list
        {"config": {"hosts": [["api.local"]]}}               # 缺目标（单元素）
    ]
    for payload in bad:
        r = await client.post("/api/v1/envs", headers=h, json={"project_id": pid, "name": "x", **payload})
        assert r.status_code == 422, (payload, r.status_code, r.text)
    # 空域名 / 空目标也被拦（宽度过了但语义空）
    r = await client.post("/api/v1/envs", headers=h, json={
        "project_id": pid, "name": "x", "config": {"hosts": [["", "10.0.0.1"]]}})
    assert r.status_code == 422, r.text
