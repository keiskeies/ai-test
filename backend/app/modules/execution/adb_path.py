"""adb 二进制定位（1D T1，settings.adb_path 的落地解析）。

口径（config.py 的 adb_path 注释 + 计划 T1）：
  - `settings.adb_path` 非空 → 用它（绝对路径原样；相对路径按仓库根解析，同行 resolve_repo_path）。
    找不到这个路径 = 显式配置失效 → **响亮报错**，绝不静默回落到 PATH「好像能用」。
  - 留空 → 依次找：PATH 里的 `adb`（事实上的标准）/ Android SDK 常见路径。
  - 都找不到 → 返回 None。调用方（设备服务）必须给**人话错误**（含安装指引），
    不许装死、不许假在线、不许悄悄当成功。

契约 4：execution 是执行核，零 app.modules.* import；本模块只碰 stdlib。
假设备 fixture 注入就发生在 resolver 这一层：测试把 `settings.adb_path` 指向
`FakeDeviceManager().adb()`，产品其余代码零改动地打到假设备。
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path

from app.core.config import get_settings, resolve_repo_path

# Android SDK 的常见落点（Windows / macOS / Linux）。RLOCALAPPDATA\Android\Sdk
# 是本机实测路径（前置取证 4：真实 adb 不在 PATH）。
_SDK_PLATFORM_TOOLS = [
    "platform-tools/adb",
    "platform-tools/adb.exe",
]


def _find_on_path() -> str | None:
    exe = shutil.which("adb")
    return exe if exe else None


def _find_sdk() -> Path | None:
    env_candidates = []
    for var in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.environ.get(var):
            env_candidates.append(Path(os.environ[var]))
    roots: list[Path] = list(env_candidates)
    if os.name == "nt":
        local = os.environ.get("LOCALAPPDATA")
        if local:
            roots.append(Path(local) / "Android" / "Sdk")
        program_files = os.environ.get("ProgramFiles")
        if program_files:
            roots.append(Path(program_files) / "Android" / "Sdk")
    roots.append(Path.home() / "Android" / "Sdk")
    for root in roots:
        if not root.is_dir():
            continue
        for rel in _SDK_PLATFORM_TOOLS:
            p = root / rel
            if p.is_file():
                return p
    return None


def _explicit_path(value: str) -> Path:
    p = resolve_repo_path(value)
    if not p.is_file():
        # D158：抛 RuntimeError 而不是 FileNotFoundError——「adb 不在」是同一个错误面，
        # 只许一种异常：没配置时 adb_executable() 抛的就是 RuntimeError，设备服务与心跳
        # 两个调用方也只 catch 它；指错路径若是 FileNotFoundError 就穿门变全局 500。
        raise RuntimeError(
            f"settings.adb_path 指向的 adb 不存在：{p}\n"
            "把 TP_ADB_PATH 改到真实 adb，或清空它用 PATH/SDK 自动查找。")
    return p


def resolve_adb_path() -> str | None:
    """返回可执行的 adb 路径；找不到返回 None（调用方负责说人话）。"""
    exe, _ = resolve_adb_source()
    return exe


def resolve_adb_source() -> tuple[str | None, str]:
    """同 resolve_adb_path，额外回「这条路径是从哪条规则来的」。

    自检页（D401）要说这句：`TP_ADB_PATH` 指错时用户看到"吃的是 SDK 那份"就知道自己的
    配置根本没生效；只报路径不报来源，排查会停在「我明明配了路径」这一步。
    来源词表与上面的分支一一对应，别处不许另起同义词。
    """
    s = get_settings()
    if s.adb_path:
        return str(_explicit_path(s.adb_path)), "settings.adb_path"
    on_path = _find_on_path()
    if on_path:
        return on_path, "PATH"
    sdk = _find_sdk()
    if sdk is not None:
        return str(sdk), "Android SDK"
    return None, ""


# adb 自己的默认值，仅在"配了另一半"时用来补全（不参与"未配置"的判定）。
_DEFAULT_ADB_SERVER_HOST = "127.0.0.1"
_DEFAULT_ADB_SERVER_PORT = 5037


def adb_server_endpoint() -> tuple[str, int] | None:
    """D409-b：平台专属 adb **server** 端点 → `(host, port)`；未配置返回 None。

    返回 None 时 adb_cli **一个端点参数都不加**，让 adb 走它自己的默认解析链
    （`ADB_SERVER_SOCKET` > `ANDROID_ADB_SERVER_ADDRESS/PORT` > localhost:5037）。
    为什么留空要"什么都不发"而不是"发默认的 127.0.0.1:5037"：那串参数会把这条链
    **短路**掉——运维用 `ADB_SERVER_SOCKET` 把 worker 指到第二台设备机的 server 会静默失效，
    表现是"配了没用"，比报错更难查。**未配置 ＝ 不表态，不是表态成默认值。**
    """
    s = get_settings()
    port = int(s.adb_server_port or 0)
    host = (s.adb_server_host or "").strip()
    if port == 0 and not host:
        return None
    # 端口必须 > 0：真 adb 直接拒 `-P 0`（实测 `$ANDROID_ADB_SERVER_PORT must be a
    # positive number less than 65535: got "0"`），所以 0 只能当"没配端口"的哨兵，绝不能进 argv。
    effective_port = port or _DEFAULT_ADB_SERVER_PORT
    if not 0 < effective_port < 65536:
        # 越界是**配错了**：静默退回默认等于把用户的显式配置吞掉（adb_path 指错路径必须响亮报错，同一条口径）
        raise RuntimeError(
            f"TP_ADB_SERVER_PORT={port} 不是合法端口（需 1–65535；留空或 0 表示沿用 adb 默认端点）。")
    return (host or _DEFAULT_ADB_SERVER_HOST, effective_port)


def adb_server_endpoint_display() -> str:
    """给自检页/日志的人话端点串：未配置时如实说"用 adb 默认"，不假称 127.0.0.1:5037。"""
    ep = adb_server_endpoint()
    if ep is None:
        return "adb 默认（未配置 TP_ADB_SERVER_HOST/PORT）"
    return f"{ep[0]}:{ep[1]}"


def adb_server_flags() -> list[str]:
    """`["-H", host, "-P", port]` 或 `[]`——adb_cli 每个子进程 argv 的唯一端点前缀来源。"""
    ep = adb_server_endpoint()
    if ep is None:
        return []
    return ["-H", ep[0], "-P", str(ep[1])]




ADB_INSTALL_HINT = (
    "没找到 adb 可执行。安装：Android SDK Platform-Tools（或用 Android Studio 的 SDK），"
    "然后把路径填进 settings.adb_path（TP_ADB_PATH）——平台桌面版 adb 通常不在 PATH。"
)
