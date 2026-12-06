"""adb 二进制薄壳（1D T4/T6）：stdlib subprocess 的 list-form 封装，执行核与设备服务共用。

契约 4：execution 零 `app.modules.*` import——本文件只碰 stdlib + app.core.config（adb_path
在 execution 内部，同包允许）。adb 是 subprocess 真二进制，所以：

- **list-form 铁律（前置取证 ⑤）**：设备路径/参数一律进 argv，绝不经 shell 字符串——
  git-bash 会把 `/sdcard/...` 改写成宿主路径，列表形式不会有这个问题。
- **bytes 通道（前置取证 ④）**：`exec-out screencap` 必须 bytes 读，`text=True` 直接炸
  UnicodeDecodeError。文本类命令（devices/shell getprop）才走文本。
- **超时**：每个 subprocess 有硬超时（默认 10s，screencap 给 15s），asyncio 桥接，
  不阻塞事件循环。超时/非 0 → 收进结果 dict，**绝不抛穿给服务**（设备服务的「先 connect
  验证」要的是人话失败提示，不是栈）。
- **adb 缺位 → 响亮**：`resolve_adb_path()` 返回 None 时抛（带 ADB_INSTALL_HINT），
  因为走到设备服务这里就意味着「这台机器要连设备」，缺 adb 是配置故障不是可跳过状态。

假设备 fixture 注入就发生在 `adb_executable()` 这一层：`settings.adb_path` 指向
FakeDeviceManager 的可执行，同一份代码打真设备与打假设备一样。
"""
from __future__ import annotations

import asyncio
from collections.abc import Sequence
from typing import Any

from app.modules.execution.adb_path import (
    ADB_INSTALL_HINT,
    adb_server_flags,
    resolve_adb_path,
)

# 单次 adb 子进程硬超时（秒）。screencap 取证量到 545ms，给足余量；心跳的 getprop 目测
# 24–30ms，5s 对「本机 adb 在自己服务器上」足够宽。
_DEFAULT_TIMEOUT_S = 10
_SCREENCAP_TIMEOUT_S = 15


def adb_executable() -> str:
    """adb 路径；缺位 → RuntimeError 带安装指引（响亮，不装死不假在线）。"""
    exe = resolve_adb_path()
    if exe is None:
        raise RuntimeError(ADB_INSTALL_HINT)
    return exe


async def _run(argv: Sequence[str], *, timeout: float, binary: bool) -> dict[str, Any]:
    """跑一个 list-form adb 子进程，返回 {rc, out_bytes, err_bytes, timed_out}。绝不抛。"""
    try:
        proc = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        return {"rc": -1, "out": b"", "err": (adb_executable() + " 不存在").encode(), "timed_out": False}
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        rc = proc.returncode if proc.returncode is not None else -1
        return {"rc": rc, "out": out_b, "err": err_b, "timed_out": False}
    except TimeoutError:
        proc.kill()
        await proc.wait()
        return {"rc": -1, "out": b"", "err": ("adb 命令超时(>" + str(timeout) + "s)").encode(), "timed_out": True}


def _text(x: bytes) -> str:
    try:
        return x.decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001 解码失败按原文退回二进制描述
        return repr(x)


# `adb connect` 的**失败**原文（本机 PT 37.0.0 二进制字面量 + 实测各一枚）。
# 为什么必须有这张表：**`adb connect` 失败也返回 rc=0**（2026-12-06 实测两形态全如此：
# 端口拒绝 `cannot connect to <a>: …(10061)`、串号当主机名解析 `cannot resolve host '<s>'
# and port 5555: …(11001)`，两枚都在 **stdout** 且 rc=0）。所以「进程没报错」在这条命令上
# 从来不等于「连上了」——只看退出码就是假绿：建档会把连不上的地址写进库，执行核会把
# 「根本没连上」那一步判成 pass。
# 为什么列**失败**词而不是成功词（成功是 `connected to <addr>` / `already connected to`）：
# 反着列的两种错法代价不对称——成功文案换个说法被误判成失败 = 把一台好设备挡在门外；
# 失败文案新增一档没进表 = 这一格退化成"rc 0 当成功"，而 verbs 里 connect 之后**必跟
# get-state**（`adb_connect.VERBS`），假成功当场被状态读数纠正。宁可漏判、不可错挡。
_CONNECT_FAIL_MARKERS = ("cannot connect to", "failed to connect to",
                         "cannot resolve host", "unable to connect")

# `adb reconnect` 的失败原文（本机 PT 37.0.0 adb.exe 二进制字面量：
# `attempting to reconnect %s failed`、`reconnection to %s succeeded`）。
# **fake 原先那句 `adb: unable to reconnect <s>` 在二进制里 0 命中**——是编的，
# 已按实测词表换掉（2026-12-06）。
# 与 connect 不同，这里的词表是**锦上添花**而不是必需：真正判定在线永远是发完之后的
# get-state（`device_services.adb_device_reconnect` 靠 `_connect_verify` 收口）。
# 之所以仍然认它：实测对一台不存在的 serial，reconnect 是 rc=0 + **零输出**，
# 而"回显里写着 failed"与"回显什么都没有"是两种不同的病，前者是 adb 明说做不到、
# 后者是这台根本不在 transport 表里——排错抽屉要分得开。
_RECONNECT_FAIL_MARKERS = (" failed", "not found", "no such device")


class AdbResult:
    """一次 adb 调用的结构化结果（ok = 进程启动且 rc==0）。

    `ok` 只回答「adb 进程自己有没有报错」。**它不等于「这件事做到了」**：
    `connect` 与 `reconnect` 实测都是失败也 rc=0（见 `_CONNECT_FAIL_MARKERS` 与
    `adb_reconnect` 的 docstring）。所以判断动作成就用 `action_succeeded`，判断设备在不在线
    用 `adb_state.parse_get_state` —— 三者混为一谈是本仓 adb 侧假绿的总根。
    """

    __slots__ = ("rc", "out", "err", "timed_out", "ok", "verb")

    def __init__(self, raw: dict[str, Any], verb: str = "") -> None:
        self.rc: int = raw["rc"]
        self.out: bytes = raw["out"]
        self.err: bytes = raw["err"]
        self.timed_out: bool = raw["timed_out"]
        self.ok: bool = self.rc == 0 and not self.timed_out
        # 只有需要「rc 不说真话」矫正的动词会传（现在是 connect）。空 = 按 rc 判。
        self.verb: str = verb

    @property
    def text(self) -> str:
        return _text(self.out)

    @property
    def error(self) -> str:
        return _text(self.err) or ("adb 命令退出码 " + str(self.rc)) if not self.ok else ""

    @property
    def verbatim(self) -> str:
        """adb 自己说的话：stderr → stdout → 退出码兜底，**顺序即口径**。

        两条实测理由（本机 PT 37.0.0，2026-12-06）：

        1. **失败原文常在 stdout，不在 stderr**。`connect` 被拒 `cannot connect to
           127.0.0.1:59999: …(10061)`、`reconnect` 的 `device '<s>' not found` 都是
           stdout 有字、stderr **0 字节**。所以 `error or text` 那种写法里 `text` 那一半是
           **死代码**：`error` 在 rc≠0 时永远非空（空 stderr 被兜底成「adb 命令退出码 N」），
           于是排错抽屉与 422 显示的是我们自己编的那句，adb 的原话一个字都看不见。
        2. **不看 rc**：`connect`/`reconnect` 失败也是 rc=0，只在失败时取原话会把它们漏光。

        两路都空且 rc=0 就是**真·零输出**，如实给空串——reconnect 成功时正是这个形状，
        编一句「退出码 0」给运维看是噪音。判定不在这上面（用 `ok` 与 adb_state 的词表），
        这里只负责"把 adb 的原话原样递出去"。
        """
        txt = _text(self.err) or _text(self.out)
        if txt:
            return txt
        return ("adb 命令退出码 " + str(self.rc)) if self.rc != 0 else ""

    @property
    def state(self) -> str | None:
        """`get-state` 口径的状态**原文**：进程成功且 stdout 有词才给词，否则 None。

        这不是判定。判定在 `adb_state.parse_get_state`：unauthorized / offline 的原文在
        **stderr 且 rc≠0**，只看这里会一律读成 None，于是把「没点允许」的机器判成「没状态」
        ——那正是 §4.2 要消灭的假绿。本属性只是给「adb 明说了哪个词」一个便宜读法。
        """
        if not self.ok:
            return None
        stripped = self.text.strip()
        if not stripped:
            return None
        return stripped.splitlines()[0].strip() or None

    @property
    def action_succeeded(self) -> bool:
        """「这件事做到了吗」——比 `ok` 严：rc 之外还认 adb 的**原话**。

        `connect` 必须矫正（失败 rc 也是 0，见 `_CONNECT_FAIL_MARKERS`）；`reconnect` 只认得
        adb **明说**失败的那几种输出（见 `_RECONNECT_FAIL_MARKERS`）。其他动词 rc≠0 就是真
        失败，本属性退化成 `ok`，语义不变。

        **它给不出「肯定成功」**：`reconnect` 成功是 rc=0 + 零输出，对一台不存在的 serial
        同样是 rc=0 + 零输出（本机实测），两种结局在输出上不可区分。所以在线判定永远只能靠
        发完之后再读一次状态（`adb_state.parse_get_state`），这里只负责把「adb 自己说失败了」
        这件事如实抬上来，别让调用方拿 `.ok` 当成功回执。
        """
        if not self.ok:
            return False
        if self.verb in ("connect", "reconnect"):
            lowered = self.text.lower()
            markers = _CONNECT_FAIL_MARKERS if self.verb == "connect" else _RECONNECT_FAIL_MARKERS
            return not any(m in lowered for m in markers)
        return True


def _base(serial: str | None) -> list[str]:
    """全局选项必须在子命令**之前**（真 adb 的规矩，实测 `-H/-P` 放子命令后直接
    `adb: unknown command`）：`adb [-H h -P p] [-s serial] <子命令> …`。

    D409-b：端点前缀来自 adb_path.adb_server_flags()，未配置时是空列表——
    「没配」与「配成默认值」在 argv 上必须可区分，否则运维的 ADB_SERVER_SOCKET 会被我们短路。
    """
    return [adb_executable()] + adb_server_flags() + (["-s", serial] if serial else [])


def _global(argv: list[str]) -> list[str]:
    """不带 -s 的顶层命令（devices/connect/mdns/version…）也要带端点前缀。

    端点参数漏在一句上，那句话就会打到**默认 5037 那台 server**：专属端口配了却只生效一半，
    `mdns check`/`version` 报的是 IDE 那台 server 的状态——正是本卡要消除的"互踢"假象。
    """
    return [adb_executable()] + adb_server_flags() + argv


async def adb_devices(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb devices`：在线设备列表（解析由调用方做——服务层想怎么展示自己定）。"""
    return AdbResult(await _run(_global(["devices"]), timeout=timeout, binary=False))


async def adb_version(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb version`：客户端与 platform-tools 版本（D401 自检、D406/D407 的版本闸门读数）。

    真机两行（本机 37.0.0 实测）：
        Android Debug Bridge version 1.0.41
        Version 37.0.0-14910828
    解析在 shared/adb_flavor.py（**唯一**解析点）：闸门判定与自检页必须读同一个解析结果，
    两处各解析一次就会在「一处认得第三行、一处不认」时分叉。
    """
    return AdbResult(await _run(_global(["version"]), timeout=timeout, binary=False))


async def adb_mdns_check(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb mdns check`：本机 mDNS 发现层是否可用（§2.9 组播可达性的运行时探活）。

    实测本机成功输出 `mdns daemon version [adb discovery 0.0.0]`、rc=0。**这是唯一能判
    「容器/云 VPC 下 mDNS 全瞎」的办法**，静态版本号判不出来，所以 wireless_mdns 通路
    不设版本闸门、只设这道探活（§5 矩阵那一格）。
    """
    return AdbResult(await _run(_global(["mdns", "check"]), timeout=timeout, binary=False))


async def adb_mdns_services(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb mdns services`：已发现的 dns-sd 服务清单（首行恒为 `List of discovered mdns services`）。

    真实命令**只有** `mdns services` 与 `mdns check`——`adb discover -s` 是中文博客讹传，
    源码与文档都不存在（§2.9），所以本模块不许出现 discover 这个动词。
    """
    return AdbResult(await _run(_global(["mdns", "services"]), timeout=timeout, binary=False))


async def adb_connect(serial: str, *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb connect <serial>`：WiFi 设备建连验证（先 connect 再入库的那一步）。

    **判定用 `.action_succeeded`，不要用 `.ok`**：本机实测两枚失败形态（端口拒绝、串号被当
    主机名解析）都是 rc=0 + 失败原文在 stdout，`ok` 会说「成功」。
    """
    return AdbResult(await _run(_global(["connect", serial]), timeout=timeout,
                                binary=False), verb="connect")


async def adb_disconnect(serial: str, *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    return AdbResult(await _run(_global(["disconnect", serial]), timeout=timeout, binary=False))


async def adb_get_state(serial: str, *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb -s <serial> get-state`：单台最廉价探活（§6 步骤 3 的二次确认）。

    与 `adb devices` 的分工：后者一次看全部但每轮一个 subprocess，前者只问一台、代价最小，
    所以只对「上一轮在、这一轮不在」或落 offline 的那几台发它。
    **本函数不解释结果**——三态判定在 adb_state.parse_get_state（唯一解析点）：
    rc=0 只说"这台 server 认识它"，unauthorized/offline 都是 rc≠0，看 rc 判在线就是假绿。
    """
    return AdbResult(await _run(_base(serial) + ["get-state"], timeout=timeout, binary=False))


async def adb_reconnect(serial: str, target: str = "device",
                        *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb -s <serial> reconnect device`：USB 通路**唯一**的重连手段（§5 矩阵 usb 格）。

    `target` 只有 `device` / `offline` 两种（真机 usage 原文 `usage: adb reconnect
    [device|offline]`）；默认 `device` = 从设备侧重踢。

    **发完必须再 get-state 确认**：本机 PT 37.0.0 对一台不存在的 serial 实测 rc=0 且零输出
    ——退出码在这条命令上不携带任何信息。谁写成 `if (await adb_reconnect(...)).ok: 成功`
    谁就在报假成功，所以本函数的 ok 只说"adb 进程没报错"，不写进任何在线判定。
    `action_succeeded` 只用来把 adb **明说**失败的那几种输出如实抬上来（rc 仍是 0）。
    """
    argv = _base(serial) + ["reconnect"] + ([target] if target else [])
    return AdbResult(await _run(argv, timeout=timeout, binary=False), verb="reconnect")


async def adb_getprop(serial: str, prop: str, *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb -s <serial> shell getprop <prop>` → 机型/系统版本等（心跳 + 测试即拍）。"""
    return AdbResult(await _run(_base(serial) + ["shell", "getprop", prop], timeout=timeout, binary=False))


async def adb_screencap(serial: str, *, timeout: float = _SCREENCAP_TIMEOUT_S) -> AdbResult:
    """`adb -s <serial> exec-out screencap`：**bytes 通道**（取证 ④），返回真 PNG。"""
    return AdbResult(await _run(_base(serial) + ["exec-out", "screencap"], timeout=timeout, binary=True))


async def adb_shell(serial: str, args: list[str], *, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb -s <serial> shell <args...>`：argv list-form，绝不组 shell 字符串（取证 ⑤）。"""
    return AdbResult(await _run(_base(serial) + ["shell", *args], timeout=timeout, binary=False))


async def adb_push(serial: str, local: str, remote: str, *, timeout: float = 30) -> AdbResult:
    return AdbResult(await _run(_base(serial) + ["push", local, remote], timeout=timeout, binary=False))


async def adb_pull(serial: str, remote: str, local: str, *, timeout: float = 30) -> AdbResult:
    return AdbResult(await _run(_base(serial) + ["pull", remote, local], timeout=timeout, binary=False))


async def adb_install(serial: str, local_apk: str, *, reinstall: bool = False,
                      timeout: float = 120) -> AdbResult:
    """`adb install [-r] <apk>`：装 PC 上的包（取证⑥同款大文件超时口径，给 120s）。"""
    argv = _base(serial) + ["install"] + (["-r"] if reinstall else []) + [local_apk]
    return AdbResult(await _run(argv, timeout=timeout, binary=False))


async def adb_shell_spawn(serial: str, args: list[str]) -> asyncio.subprocess.Process:
    """分离执行（取证⑥的录屏起点）：起 `shell screenrecord …` 不等待、不收管道。

    调用方收尾三件套缺一不可：`pkill -2` 让 mp4 finalize → `proc.wait()` 收尸 →
    pull 文件。**stdout/stderr 必须 DEVNULL**：录屏进程偶尔往 stderr 吐进度行，
    开了 PIPE 又没人读，管道塞满会把录屏自己堵死——这是「起进程」不是「跑命令」。
    adb 缺位时抛 RuntimeError/FileNotFoundError（adb_executable 带安装指引），由执行核转 error 行。
    """
    return await asyncio.create_subprocess_exec(
        *_base(serial) + ["shell", *args],
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL,
    )


__all__ = [
    "adb_executable", "adb_connect", "adb_disconnect", "adb_devices", "adb_version",
    "adb_mdns_check", "adb_mdns_services", "adb_get_state", "adb_reconnect", "adb_getprop",
    "adb_screencap", "adb_shell", "adb_push", "adb_pull", "adb_install", "adb_shell_spawn",
    "AdbResult",
]
