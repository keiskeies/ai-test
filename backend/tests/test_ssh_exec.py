"""SSH 执行器单测（D402）：命令/stdout/stderr/退出码、read_until、PTY、超时、认证与主机键。

靶子是本机 `asyncssh` server（随机端口，`process_factory` 跑命令）：真握手、真通道、真退出码。
「认证失败要报成人话」「strict 缺 known_hosts 必须报错」这些结论只有真握手才成立。
"""
from __future__ import annotations

import asyncio
import pathlib

import asyncssh
import pytest
import pytest_asyncio

from app.shared.ssh_exec import SshExecError, ssh_run


async def _handle(process: asyncssh.SSHServerProcess) -> None:
    """按命令回不同结果：覆盖 stdout/stderr/退出码/慢命令/分块输出。"""
    cmd = process.command
    if cmd == "fail":
        process.stderr.write("boom\n")
        process.exit(3)
    elif cmd == "slow":
        await asyncio.sleep(5)
        process.exit(0)
    elif cmd.startswith("echo "):
        process.stdout.write(cmd[5:] + "\n")
        process.exit(0)
    elif cmd == "seq":
        for line in ("alpha", "beta", "gamma"):
            process.stdout.write(line + "\n")
        process.exit(0)
    elif cmd == "batch":
        # 分块写 + 间隔：read_until 才有机会在中途命中（整块写会一次读全）
        process.stdout.write("进度: 10%\n")
        await asyncio.sleep(0.05)
        process.stdout.write("进度: 50%\n")
        await asyncio.sleep(0.5)
        process.stdout.write("进度: 100%\n")
        process.exit(0)
    elif cmd == "pty":
        pty = getattr(process, "term_type", None)
        process.stdout.write("term=" + str(pty) + " size="
                             + str(getattr(process, "term_size", None)) + "\n")
        process.exit(0)
    else:
        process.stdout.write("unknown:" + str(cmd) + "\n")
        process.exit(127)


class _Server(asyncssh.SSHServer):
    """无认证服务端（begin_auth=False）：只测协议，不测口令。"""

    def begin_auth(self, username: str) -> bool:
        return False


class _AuthServer(asyncssh.SSHServer):
    """要求口令的服务端：用于「认证失败要报成人话」。"""

    def __init__(self, password: str) -> None:
        self.password = password
        self.seen: list[tuple[str, str]] = []

    def begin_auth(self, username: str) -> bool:
        return True

    def password_auth_supported(self) -> bool:
        return True

    def validate_password(self, username: str, password: str) -> bool:
        self.seen.append((username, password))
        return password == self.password


async def _start(factory) -> tuple[asyncssh.SSHServer, int]:
    key = asyncssh.generate_private_key("ssh-ed25519")
    server = await asyncssh.create_server(
        factory, "127.0.0.1", 0, server_host_keys=[key], process_factory=_handle)
    port = server.sockets[0].getsockname()[1]
    return server, port


@pytest_asyncio.fixture
async def ssh_server():
    server, port = await _start(_Server)
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


@pytest_asyncio.fixture
async def auth_server():
    holder = _AuthServer("s3cret")
    server, port = await _start(lambda: holder)
    try:
        yield port, holder
    finally:
        server.close()
        await server.wait_closed()


def _conn(port: int, **over) -> dict:
    base = {"id": "itest", "host": "127.0.0.1", "port": port, "username": "tester",
            "password": "any", "known_hosts": "ignore"}
    base.update(over)
    return base


async def test_echo_returns_stdout_and_zero_exit(ssh_server) -> None:
    out = await ssh_run(_conn(ssh_server), command="echo hello", timeout_ms=5000)
    assert out.stdout == "hello\n"
    assert out.exit_status == 0
    assert out.host_key_verified is False          # ignore → 报告里必须留证
    assert out.remote == "127.0.0.1:" + str(ssh_server)
    assert out.truncated is False


async def test_non_zero_exit_keeps_status_and_stderr(ssh_server) -> None:
    """远端返回 3 不是「平台坏了」：exit code 与 stderr 都要原样带出。"""
    out = await ssh_run(_conn(ssh_server), command="fail", timeout_ms=5000)
    assert out.exit_status == 3
    assert out.stdout == ""
    assert "boom" in out.stderr


async def test_read_until_stops_at_pattern(ssh_server) -> None:
    out = await ssh_run(_conn(ssh_server), command="batch", timeout_ms=5000,
                        read_until="50%")
    assert out.truncated is True
    assert "50%" in out.stdout
    assert "100%" not in out.stdout      # 命中即停：后面的块不再读


async def test_read_all_when_no_read_until(ssh_server) -> None:
    out = await ssh_run(_conn(ssh_server), command="seq", timeout_ms=5000)
    assert out.stdout.splitlines() == ["alpha", "beta", "gamma"]


async def test_pty_term_reaches_the_server(ssh_server) -> None:
    """PTY 开关要真的发出去（term/尺寸），不能只存在配置里。"""
    out = await ssh_run(_conn(ssh_server), command="pty", timeout_ms=5000,
                        pty={"enabled": True, "term": "vt100", "cols": 100, "rows": 40})
    assert out.exit_status == 0
    assert "term=vt100" in out.stdout and "100" in out.stdout


async def test_timeout_is_error(ssh_server) -> None:
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(ssh_server), command="slow", timeout_ms=300)
    assert "超时" in str(exc.value)


async def test_wrong_password_is_human_error(auth_server) -> None:
    port, holder = auth_server
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(port, password="wrong"), command="echo x", timeout_ms=5000)
    msg = str(exc.value)
    assert "认证失败" in msg
    assert holder.seen and holder.seen[-1][0] == "tester"


async def test_correct_password_ok(auth_server) -> None:
    port, _holder = auth_server
    out = await ssh_run(_conn(port, password="s3cret"), command="echo ok", timeout_ms=5000)
    assert out.exit_status == 0 and out.stdout == "ok\n"


async def test_strict_without_known_hosts_file_is_error(ssh_server) -> None:
    """strict 但文件不存在 → 明确报错，不许静默降级成不校验。"""
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(ssh_server, known_hosts="strict",
                            known_hosts_path="Z:/definitely/not/here"), command="echo x")
    assert "known_hosts" in str(exc.value)


async def test_strict_with_unknown_host_is_error(ssh_server, tmp_path: pathlib.Path) -> None:
    """strict + 空 known_hosts：主机不在里面必须拒绝（HostKeyNotVerifiable → 人话）。"""
    kh = tmp_path / "known_hosts"
    kh.write_text("", encoding="utf-8")
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(ssh_server, known_hosts="strict", known_hosts_path=str(kh)),
                      command="echo x", timeout_ms=5000)
    assert "主机键" in str(exc.value) or "known_hosts" in str(exc.value)


async def test_no_credential_is_error(ssh_server) -> None:
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(ssh_server, password=""), command="echo x")
    assert "既没有口令也没有私钥" in str(exc.value)


async def test_bad_private_key_is_error(ssh_server) -> None:
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(ssh_server, password="", private_key="not a key"),
                      command="echo x")
    assert "私钥无法解析" in str(exc.value)


async def test_connect_refused_is_error() -> None:
    with pytest.raises(SshExecError) as exc:
        await ssh_run(_conn(1), command="echo x", timeout_ms=1000)
    assert "连接失败" in str(exc.value)
