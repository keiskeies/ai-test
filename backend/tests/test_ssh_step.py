"""SSH 协议全链（D402）：写侧校验 → 环境连接（加密/解密）→ 执行核 → 场景步骤 → 接口链路。

靶子复用 test_ssh_exec.py 的本地 asyncssh 服务端（真握手）。这里多钉三件事：
- 凭据只存在环境段：请求 JSON 与 `sent_request` 快照里**不许出现**口令/私钥；
- 环境写侧把明文加密、读侧只回 `*_set`，执行侧才解密；
- 场景 ssh_request 与接口调试走同一个执行核（`run_protocol("ssh", …)`）。
"""
from __future__ import annotations

import asyncssh
import pytest
import pytest_asyncio
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError

from app.core.eventbus import EventBus
from app.modules.api_test.protocol_schemas import (
    SshRequest,
    normalize_overlay,
    normalize_request,
)
from app.modules.env import advanced_config as adv
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner
from app.shared.protocol_specs import derive_identity, require_enabled

BASE = "/api/v1"


# 本地 SSH 靶子：与 test_ssh_exec.py 同款（asyncssh 的 process_factory）。
# 刻意不复用那边的模块：pytest 的 import 模式让 `tests/` 不是包，跨文件 import 会
# 因 rootdir 差异时灵时不灵——测试之间隐式耦合比这 20 行重复更贵。
async def _handle(process) -> None:
    cmd = process.command
    if cmd == "fail":
        process.stderr.write("boom\n")
        process.exit(3)
    elif cmd.startswith("echo "):
        process.stdout.write(cmd[5:] + "\n")
        process.exit(0)
    else:
        process.stdout.write("unknown:" + str(cmd) + "\n")
        process.exit(127)


class _Server(asyncssh.SSHServer):
    def begin_auth(self, username: str) -> bool:
        return False


async def _start(factory):
    key = asyncssh.generate_private_key("ssh-ed25519")
    server = await asyncssh.create_server(
        factory, "127.0.0.1", 0, server_host_keys=[key], process_factory=_handle)
    return server, server.sockets[0].getsockname()[1]


@pytest_asyncio.fixture
async def ssh_server():
    server, port = await _start(_Server)
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


def _conn(port: int) -> dict:
    return {"id": "itest", "name": "本机", "host": "127.0.0.1", "port": port,
            "username": "tester", "password": "any", "known_hosts": "ignore"}


def _ssh_options(port: int) -> dict:
    """执行侧形状：已解密（env_resolve 的产物）。"""
    return {"connections": [_conn(port)]}


# —— 写侧模型 ——————————————————————————————————————————————


def test_ssh_request_requires_connection_and_command() -> None:
    with pytest.raises(ValidationError) as exc:
        SshRequest.model_validate({"command": "ls"})
    assert "connection" in str(exc.value)
    with pytest.raises(ValidationError) as exc:
        SshRequest.model_validate({"connection": "c1"})
    assert "command" in str(exc.value)


def test_ssh_request_rejects_credentials_and_http_keys() -> None:
    """凭据必须留在环境段：写进请求当场 422（它会被复制到用例/导出/报告）。"""
    with pytest.raises(ValidationError):
        SshRequest.model_validate({"connection": "c1", "command": "ls", "password": "p"})
    with pytest.raises(ValidationError):
        SshRequest.model_validate({"connection": "c1", "command": "ls", "method": "GET"})


def test_ssh_pty_bounds() -> None:
    with pytest.raises(ValidationError):
        SshRequest.model_validate({"connection": "c1", "command": "ls",
                                   "pty": {"enabled": True, "cols": 0}})
    ok = SshRequest.model_validate({"connection": "c1", "command": "ls",
                                    "pty": {"enabled": True, "term": "vt100"}})
    assert ok.pty.enabled is True and ok.pty.term == "vt100" and ok.pty.cols == 80


def test_normalize_request_and_overlay() -> None:
    req = normalize_request("ssh", {"connection": "c1", "command": "uptime"})
    assert req is not None and req["connection"] == "c1" and req["timeout_ms"] == 30000
    assert normalize_overlay("ssh", {}) is None
    assert normalize_overlay("ssh", {"command": "df -h"}) == {"command": "df -h"}
    with pytest.raises(ValidationError):
        normalize_overlay("ssh", {"host": "x"})


def test_identity_and_enabled() -> None:
    assert derive_identity("ssh", {"connection": "prod-db"}) == ("SSH", "prod-db")
    require_enabled("ssh")          # 不抛 = 已上线


# —— 环境段：加密 / 脱敏 / 解密 ——————————————————————————————


def test_env_ssh_secrets_are_sealed_and_masked() -> None:
    cfg = {"ssh": {"connections": [dict(_conn(22), password="p@ss", private_key="KEY")]}}
    sealed = adv.seal_config(cfg, None)
    row = sealed["ssh"]["connections"][0]
    assert "password" not in row and row["password_enc"]
    assert "private_key" not in row and row["private_key_enc"]
    # 反序列化/出参：只有 *_set，没有密文也没有明文
    masked = adv.sanitize_config(sealed)["ssh"]["connections"][0]
    assert masked["password_set"] is True and masked["private_key_set"] is True
    assert "password_enc" not in masked
    # 执行侧解密回明文
    resolved = adv.resolve_ssh(sealed["ssh"])["connections"][0]
    assert resolved["password"] == "p@ss" and resolved["private_key"] == "KEY"


def test_env_ssh_keeps_old_ciphertext_when_field_omitted() -> None:
    """编辑连接时不重填口令 = 保留原密文（同 databases 口径），不是把它清空。"""
    first = adv.seal_config({"ssh": {"connections": [dict(_conn(22), password="p@ss")]}}, None)
    second = adv.seal_config(
        {"ssh": {"connections": [{"id": "itest", "host": "127.0.0.1", "port": 22,
                                  "username": "tester", "known_hosts": "ignore"}]}},
        first)
    row = second["ssh"]["connections"][0]
    assert row["password_enc"] == first["ssh"]["connections"][0]["password_enc"]
    assert adv.resolve_ssh(second["ssh"])["connections"][0]["password"] == "p@ss"


def test_env_ssh_validation_rejects_bad_shapes() -> None:
    def bad(ssh: dict) -> str:
        with pytest.raises(Exception) as exc:      # ApiError(422)
            adv.validate_config({"ssh": ssh})
        return str(exc.value)

    assert "id 不能为空" in bad({"connections": [{"host": "h", "username": "u",
                                                 "password_enc": "x"}]})
    assert "port 必须在 1..65535" in bad({"connections": [{"id": "a", "host": "h", "username": "u",
                                          "password_enc": "x", "port": 70000}]})
    assert "known_hosts" in bad({"connections": [{"id": "a", "host": "h", "username": "u",
                                                 "password_enc": "x", "known_hosts": "lax"}]})
    assert "至少配一种认证方式" in bad({"connections": [{"id": "a", "host": "h",
                                                      "username": "u"}]})
    # *_enc 的拒绝在写侧（seal_config），不在入库校验里——两者分工不同
    with pytest.raises(Exception) as exc:
        adv.seal_config({"ssh": {"connections": [{"id": "a", "host": "h", "username": "u",
                                                 "password_enc": "x"}]}}, None)
    assert "不允许提交" in str(exc.value)


# —— 执行核 ——————————————————————————————————————————————


async def test_run_protocol_round_trip(ssh_server) -> None:
    req = {"connection": "itest", "command": "echo hello",
           "assertions": [{"type": "status_code", "expected": 200},
                          {"type": "body_contains", "expected": "hello"}]}
    out = await run_protocol("ssh", req, ssh_options=_ssh_options(ssh_server))
    assert out.ok, out.error
    assert out.passed(), out.assertions
    assert out.status == 200 and out.body_text == "hello\n"
    assert out.headers["x-ssh-exit-code"] == "0"
    assert out.headers["x-ssh-host-key-verified"] == "false"
    assert out.headers["x-ssh-remote"] == "127.0.0.1:" + str(ssh_server)
    # 凭据不许出现在快照里（报告/导出都吃这一份）
    snapshot = out.sent_request or {}
    assert "password" not in snapshot and "private_key" not in snapshot
    assert snapshot["connection"] == "itest"


async def test_non_zero_exit_is_still_a_completed_request(ssh_server) -> None:
    """远端 exit 3 = 请求跑完了、业务失败；不能折成「平台请求失败」。"""
    req = {"connection": "itest", "command": "fail"}
    out = await run_protocol("ssh", req, ssh_options=_ssh_options(ssh_server))
    assert out.ok is True and out.status == 200
    assert out.headers["x-ssh-exit-code"] == "3"
    assert out.body_text == ""
    # stderr 用 base64 放头里（换行会破坏 header），解回来后是原话
    import base64
    assert base64.b64decode(out.headers["x-ssh-stderr-b64"]).decode() == "boom\n"


async def test_missing_connection_points_at_env_not_auth(ssh_server) -> None:
    out = await run_protocol("ssh", {"connection": "nope", "command": "ls"},
                             ssh_options=_ssh_options(ssh_server))
    assert out.ok is False
    assert "环境未配置 SSH 连接" in (out.error or "")


async def test_unknown_protocol_still_returns_error_not_raise() -> None:
    out = await run_protocol("gopher", {"x": 1})
    assert out.ok is False and "暂不支持执行" in (out.error or "")


async def test_variables_render_into_command(ssh_server) -> None:
    req = {"connection": "itest", "command": "echo ${who}"}
    out = await run_protocol("ssh", req, variables={"who": "世界"},
                             ssh_options=_ssh_options(ssh_server))
    assert out.ok, out.error
    assert out.body_text == "世界\n"


# —— 场景步骤 ——————————————————————————————————————————————


def _ctx(session, user, ssh_options=None) -> ExecutionContext:
    return ExecutionContext(
        session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d402", "p-d402",
        {}, {}, 10000,
        actor={"user_id": user.id, "user_name": user.name, "is_system_admin": user.is_system_admin,
               "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
        databases=[], tcp={}, ws={}, ssh=ssh_options or {})


async def test_scenario_ssh_step_passes(session, make_user, ssh_server) -> None:
    u, _h = await make_user("d402ssh")
    ctx = _ctx(session, u, _ssh_options(ssh_server))
    node = {"key": "s1", "kind": "ssh_request", "name": "看负载",
            "config": {"connection": "itest", "command": "echo hi",
                       "assertions": [{"type": "body_contains", "expected": "hi"}]},
            "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.detail["response"]["status"] == 200
    assert out.detail["response"]["body"] == "hi\n"
    assert out.detail["assertions"][0]["passed"] is True


async def test_scenario_ssh_step_missing_connection_is_error(session, make_user) -> None:
    u, _h = await make_user("d402ssh2")
    ctx = _ctx(session, u)
    out = await dispatch({"key": "s1", "kind": "ssh_request", "name": "没连接",
                          "config": {"command": "ls"}, "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少连接" in out.message


async def test_scenario_ssh_step_runtime_missing_connection_is_error(session, make_user,
                                                                    ssh_server) -> None:
    u, _h = await make_user("d402ssh3")
    ctx = _ctx(session, u, {"connections": []})
    out = await dispatch({"key": "s1", "kind": "ssh_request", "name": "环境里没有",
                          "config": {"connection": "itest", "command": "ls"}, "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "环境未配置 SSH 连接" in out.message


async def test_scenario_ssh_step_missing_variable_is_error(session, make_user) -> None:
    u, _h = await make_user("d402ssh4")
    ctx = _ctx(session, u, {"connections": []})
    out = await dispatch({"key": "s1", "kind": "ssh_request", "name": "变量缺失",
                          "config": {"connection": "itest", "command": "echo ${nope}"},
                          "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少变量" in out.message


# —— 接口链路（写入口 + 投影 + 调试） ——————————————————————————


async def test_create_ssh_definition_and_identity(client, make_user) -> None:
    _u, h = await make_user("d402api")
    pid = (await client.post(BASE + "/projects", json={"name": "d402_api"}, headers=h)).json()["id"]
    r = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "SSH 查负载", "protocol": "ssh",
        "method": "IGNORED", "path": "/ignored",
        "request": {"connection": "prod-web", "command": "uptime"}}, headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["protocol"] == "ssh"
    assert body["method"] == "SSH"
    assert body["path"] == "prod-web"          # 投影 = 环境连接 id（不含凭据）
    assert body["status"] == "complete"

    r_bad = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "带口令", "protocol": "ssh",
        "request": {"connection": "c1", "command": "ls", "password": "p"}}, headers=h)
    assert r_bad.status_code == 422


async def test_ssh_debug_with_env_connection(client, make_user, ssh_server) -> None:
    """端到端：环境里配一条连接（口令加密落库）→ 调试真的连上并回 stdout。"""
    _u, h = await make_user("d402dbg")
    pid = (await client.post(BASE + "/projects", json={"name": "d402_dbg"}, headers=h)).json()["id"]
    cfg = {"ssh": {"connections": [dict(_conn(ssh_server), name="本机回显")]}}
    r_env = await client.post(BASE + "/envs", headers=h,
                              json={"project_id": pid, "name": "SSH 环境", "config": cfg})
    assert r_env.status_code in (200, 201), r_env.text
    env_id = r_env.json()["id"]
    # 落库后是密文：GET 只回 *_set
    listed = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    row = next(e for e in listed["items"] if e["id"] == env_id)
    conn = row["config"]["ssh"]["connections"][0]
    assert "password_enc" not in conn and "password" not in conn
    assert conn["password_set"] is True

    r = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "ssh", "env_id": env_id,
        "request": {"connection": "itest", "command": "echo debug-ok",
                    "assertions": [{"type": "body_contains", "expected": "debug-ok"}]}},
        headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is True
    assert body["body_text"] == "debug-ok\n"
    assert body["run_id"]
