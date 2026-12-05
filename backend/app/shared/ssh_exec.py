"""SSH 执行器（环境「SSH 连接」+ 场景 ssh_request 步骤 + 接口协议 ssh）。

一次往返：建连（密钥/口令/known_hosts 按连接配置）→ 跑一条命令 → 收 stdout/stderr →
拿退出码 → 断开。连接的**凭据不进请求**：请求里只写连接 id，明文/密文都留在环境段
（`env.ssh.connections[]`，写侧 encrypt、执行侧 decrypt），与 SQL 的 `data_source` 同一套分工。

口径：
- 传输成功 = `status=200`；**命令退出码放 `x-ssh-exit-code`**，不用 HTTP 状态码去表达
  （远端返回 127 不是「HTTP 500」，把它折成 5xx 会让人以为是平台坏了）。
- `known_hosts="strict"` 时必须有可用的 known_hosts 文件；文件不存在/主机不在里面一律
  报错（不静默降级成 ignore）。`ignore` 需显式配置，并在响应头 `x-ssh-host-key-verified=false`
  留证——报告里能看见「这次没验主机」。
- `read_until` 命中即返回（标记 truncated），用于交互式命令；没配就读到 EOF。

`asyncssh` 的 import 是惰性的：没装它后端照常启动，只有执行 SSH 请求时报依赖缺失。
"""
from __future__ import annotations

import asyncio
import pathlib
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


class SshExecError(ValueError):
    """连接配置非法 / 认证失败 / 主机键不可验证 / 超时 / 远端异常。"""


@dataclass(frozen=True)
class SshOutcome:
    stdout: str
    stderr: str
    exit_status: int | None
    elapsed_ms: int
    host_key_verified: bool
    remote: str
    truncated: bool


def _known_hosts_arg(conn: Mapping[str, Any]) -> str | None:
    """strict → 返回 known_hosts 文件路径（缺文件就报错）；ignore → None（不校验）。

    asyncssh 的 `known_hosts=None` 表示**关闭**校验，所以这里不能把「没配」当默认 strict：
    默认值由环境写侧决定（缺省 strict），运行时只认写进来的那个值。
    """
    policy = str(conn.get("known_hosts") or "strict")
    if policy == "ignore":
        return None
    if policy != "strict":
        raise SshExecError("known_hosts 只支持 strict / ignore，收到 " + repr(policy))
    raw_path = conn.get("known_hosts_path")
    path = pathlib.Path(str(raw_path)).expanduser() if raw_path else pathlib.Path.home() / ".ssh" / "known_hosts"
    if not path.is_file():
        raise SshExecError(
            "strict 模式需要 known_hosts 文件，当前找不到：" + str(path)
            + "（可在连接配置里填 known_hosts_path，或显式改成 ignore）")
    return str(path)


def _client_keys(conn: Mapping[str, Any]) -> list[Any] | None:
    key_text = conn.get("private_key")
    if not isinstance(key_text, str) or not key_text.strip():
        return None
    import asyncssh  # 惰性：没装依赖时只在执行到这一步才报错

    passphrase = conn.get("passphrase")
    try:
        return [asyncssh.import_private_key(
            key_text, passphrase=str(passphrase) if isinstance(passphrase, str) and passphrase else None)]
    except Exception as exc:  # noqa: BLE001 - 密钥/口令错误统一转人话
        raise SshExecError("私钥无法解析（口令错或格式不是 OpenSSH/PEM）：" + str(exc)[:200]) from exc


async def ssh_run(
    conn: Mapping[str, Any],
    *,
    command: str,
    pty: Mapping[str, Any] | None = None,
    timeout_ms: int = 30000,
    read_until: str | None = None,
) -> SshOutcome:
    """执行一条 SSH 命令。任何失败抛 SshExecError（调用方折成 ok=False，不向上抛）。"""
    try:
        import asyncssh
    except ImportError as exc:  # pragma: no cover - 依赖缺失时的人话
        raise SshExecError("未安装 asyncssh 依赖，无法执行 SSH 请求") from exc

    host = str(conn.get("host") or "").strip()
    username = str(conn.get("username") or "").strip()
    if not host or not username:
        raise SshExecError("SSH 连接缺少 host/username")
    port_raw = conn.get("port", 22)
    try:
        port = int(port_raw)
    except (TypeError, ValueError) as exc:
        raise SshExecError("SSH 端口必须是整数，收到 " + repr(port_raw)) from exc
    if not 1 <= port <= 65535:
        raise SshExecError("SSH 端口必须在 1..65535 之间，收到 " + str(port))

    known_hosts = _known_hosts_arg(conn)
    keys = _client_keys(conn)
    password = conn.get("password")
    password_arg = str(password) if isinstance(password, str) and password else None
    if password_arg is None and keys is None:
        raise SshExecError("SSH 连接既没有口令也没有私钥，无法认证")

    pty_cfg: Mapping[str, Any] = pty or {}
    term_type = str(pty_cfg.get("term") or "xterm") if pty_cfg.get("enabled") else None
    cols = int(pty_cfg.get("cols") or 80)
    rows = int(pty_cfg.get("rows") or 24)
    started = time.monotonic()

    try:
        async with asyncssh.connect(
            host, port=port, username=username, password=password_arg,
            client_keys=keys, known_hosts=known_hosts,
            login_timeout=max(1.0, timeout_ms / 1000),
        ) as connection:
            remote = host + ":" + str(port)
            proc = await connection.create_process(
                command,
                term_type=term_type,
                term_size=(cols, rows) if term_type else None,
                encoding="utf-8",
                errors="replace",
            )
            async with asyncio.timeout(max(0.05, timeout_ms / 1000)):
                truncated = False
                if read_until:
                    stdout, truncated = await _read_until(proc.stdout, read_until)
                    stderr = await _read_rest(proc.stderr)
                else:
                    stdout, stderr = await asyncio.gather(
                        _read_rest(proc.stdout), _read_rest(proc.stderr))
                await proc.wait()
    except TimeoutError as exc:
        raise SshExecError("SSH 命令执行超时（" + str(timeout_ms) + " ms）") from exc
    except SshExecError:
        raise
    except asyncssh.PermissionDenied as exc:
        raise SshExecError("SSH 认证失败（用户名/口令/私钥不匹配）：" + str(exc)[:200]) from exc
    except asyncssh.HostKeyNotVerifiable as exc:
        raise SshExecError(
            "SSH 主机键不可验证：" + str(exc)[:200]
            + "（把该主机写进 known_hosts，或把连接改成 ignore）") from exc
    except (asyncssh.ConnectionLost, asyncssh.DisconnectError, OSError) as exc:
        # asyncssh 2.24 里「连不上/被断开」是 ConnectionLost / DisconnectError 两个类
        # （旧文档写的 Disconnected 已不存在——按名字抄会得到 AttributeError）。
        raise SshExecError("SSH 连接失败（" + host + ":" + str(port) + "）：" + str(exc)[:200]) from exc
    except asyncssh.Error as exc:
        raise SshExecError("SSH 执行失败：" + str(exc)[:200]) from exc

    elapsed = int((time.monotonic() - started) * 1000)
    return SshOutcome(
        stdout=stdout, stderr=stderr,
        exit_status=getattr(proc, "exit_status", None),
        elapsed_ms=elapsed,
        host_key_verified=known_hosts is not None,
        remote=remote,
        truncated=truncated,
    )


async def _read_rest(stream: Any) -> str:
    """读到 EOF。PTY 模式下 asyncssh 把 stderr 并进 stdout，stderr 可能是 None。"""
    if stream is None:
        return ""
    data = await stream.read()
    return data if isinstance(data, str) else str(data)


async def _read_until(stream: Any, pattern: str) -> tuple[str, bool]:
    """读到出现 pattern 为止（含 pattern）；EOF 前没出现则返回全部并标 truncated=False。"""
    if stream is None:
        return "", False
    buf = ""
    while True:
        chunk = await stream.read(4096)
        if not chunk:
            return buf, False
        buf += chunk if isinstance(chunk, str) else str(chunk)
        if pattern in buf:
            return buf, True
