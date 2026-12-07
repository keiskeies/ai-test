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
import os
import subprocess
import time
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from app.modules.execution.adb_path import (
    ADB_INSTALL_HINT,
    adb_server_flags,
    resolve_adb_path,
)
from app.modules.execution.adb_state import DeviceRow, parse_track_read

# 单次 adb 子进程硬超时（秒）。screencap 取证量到 545ms，给足余量；心跳的 getprop 目测
# 24–30ms，5s 对「本机 adb 在自己服务器上」足够宽。
_DEFAULT_TIMEOUT_S = 10
_SCREENCAP_TIMEOUT_S = 15
# `adb pair` 的硬超时。为什么比默认宽，又为什么不抄 install 的 120s：
# 2026-12-06 本机私有 server（`-P 5039`）实测失败的**上界**——端口无人监听 2073ms
# （Windows 连不上要等一档）、对端是活的非 adb 端口 45ms、**冷启动那一次再 +2s**（4115ms，
# daemon 自己被顺手拉起来）。也就是说失败最慢约 4s，10s 的默认值本来够用；
# 但**成功**从未在本机测过（§13 第 2 条待实机：与真机的 TLS 握手 + 它自带的那次自动 connect），
# 目标还是局域网里一台随时可能关掉配对对话框的设备，所以留到 30s。120s 那种"等大文件"的
# 量级用不上——配对不是传输，多等的 90s 只会让表单看起来挂死。
_PAIR_TIMEOUT_S = 30


def adb_executable() -> str:
    """adb 路径；缺位 → RuntimeError 带安装指引（响亮，不装死不假在线）。"""
    exe = resolve_adb_path()
    if exe is None:
        raise RuntimeError(ADB_INSTALL_HINT)
    return exe


async def _run(argv: Sequence[str], *, timeout: float, binary: bool) -> dict[str, Any]:
    """跑一个 list-form adb 子进程，返回 {rc, out_bytes, err_bytes, timed_out}。绝不抛。"""
    try:
        proc = await _spawn_subprocess(argv)
    except FileNotFoundError:
        return {"rc": -1, "out": b"", "err": (adb_executable() + " 不存在").encode(), "timed_out": False}
    # 超时杀进程：kill 是**同步**的（asyncio.subprocess.Process 同款形态），再 await wait 收尸。
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        rc = proc.returncode if proc.returncode is not None else -1
        return {"rc": rc, "out": out_b, "err": err_b, "timed_out": False}
    except TimeoutError:
        proc.kill()
        await proc.wait()
        return {"rc": -1, "out": b"", "err": ("adb 命令超时(>" + str(timeout) + "s)").encode(), "timed_out": True}


async def _spawn_subprocess(argv: Sequence[str],
                            *, stdin=asyncio.subprocess.PIPE,
                            stdout=asyncio.subprocess.PIPE,
                            stderr=asyncio.subprocess.PIPE) -> Any:
    """按当前 loop 类型起一个 adb 子进程，返回统一 asyncio 进程句柄。

    **为什么不能只写 `asyncio.create_subprocess_exec`**（2026-12-07 根因）：
    uvicorn 在 Windows + `--reload` 时 `use_subprocess=True`，`asyncio_loop_factory` 因此
    返回 **SelectorEventLoop**（见 uvicorn loops/asyncio.py）。而 `create_subprocess_exec`
    在 Selector loop 上是 stub（base_events `_make_subprocess_transport` 直接
    `raise NotImplementedError`）——于是 dev 模式下 Discover/connect/心跳的 adb 全部炸
    「服务内部错误」。pytest-asyncio 默认 Proactor，所以只有真实 uvicorn --reload 形态才红。

    Proactor 走原生（返回真 Process，保持既有语义与测试）；Selector 用 `to_thread` 包
    同步 `subprocess.Popen`（仓库先例：adb_core / notify 的阻塞调用都这么包），并包一层
    `_PopenAdapter` 最小 asyncio 进程句柄（communicate / kill / wait / returncode）。
    """
    loop = asyncio.get_running_loop()
    if isinstance(loop, asyncio.ProactorEventLoop):
        return await asyncio.create_subprocess_exec(
            *argv, stdin=stdin, stdout=stdout, stderr=stderr)

    # Selector：Popen 起真进程，管道常量与 asyncio 同值（PIPE=-1/DEVNULL=-3），直接透传。
    popen = subprocess.Popen(list(argv), stdin=stdin, stdout=stdout, stderr=stderr)
    return _PopenAdapter(popen)


class _PopenAdapter:
    """Selector loop 下把同步 Popen 包成 asyncio.subprocess.Process 的薄壳。

    只实现 adb_cli 用到的最小面：communicate / kill / wait / returncode / pid /
    stdin / stdout / stderr。Popen 的 communicate 与 terminate 是阻塞的，统一经
    `asyncio.to_thread` 跑，不卡事件循环。
    """

    def __init__(self, popen: subprocess.Popen[bytes]) -> None:
        self._p = popen

    @property
    def returncode(self) -> int | None:
        return self._p.poll()

    @property
    def pid(self) -> int:
        return self._p.pid

    @property
    def stdin(self) -> Any:
        return self._p.stdin

    @property
    def stdout(self) -> Any:
        return self._p.stdout

    @property
    def stderr(self) -> Any:
        return self._p.stderr

    async def communicate(self) -> tuple[bytes, bytes]:
        out, err = await asyncio.to_thread(self._p.communicate, None)
        return out or b"", err or b""

    def kill(self) -> None:
        # 与 asyncio.subprocess.Process 同形态：kill 是**同步**的（发信号不阻塞）。
        self._p.kill()

    async def wait(self) -> int:
        return await asyncio.to_thread(self._p.wait)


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


async def adb_devices_detailed(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb devices -l`：带 `product/model/device/transport_id` 的宽清单（D403）。

    与 `adb_devices` 的分工不是"要不要扩展列"，而是**窄命令压根不给 transport_id**：
    §6 的端口找回要用它判断"这条 transport 是不是刚重建的"，只有 `-l` 给得出。
    解析在 `adb_state.parse_devices_detailed`（唯一解析点），本函数不解释结果。

    输出仍是**人类可读的窄文本表**，不是分帧格式——本机实测 `devices` 与 `devices -l` 的
    stdout 只差在列，长度前缀一个字节都没有；分帧只有 `track-devices` 才用（见 adb_track_devices）。
    """
    return AdbResult(await _run(_global(["devices", "-l"]), timeout=timeout, binary=False))


# ————————————————————————————— 推送式枚举（D409-c）—————————————————————————————

# `adb track-devices` 是 adb 自己的设备清单推送协议：`adb devices` 本质上就是
# 「开一条 track 流读一帧再关」（§2.2）。轮询它是退化用法，所以心跳改吃这条流。
TRACK_CMD = "track-devices"

# 建流后等**第一份**快照的兜底（秒）。本机实测 attach 帧 16ms 内就到（2026-12-06），
# 5s 是留给"server 刚启动/正忙"的宽。稳态读**不要用这个默认值**：见 read_snapshot 正文
# ——这条流只在清单变化时发帧，无事时永远沉默，每轮心跳白等 5s 会把 15s 的心跳拖成 20s。
_TRACK_WAIT_S = 5.0
# 一次 read 拿到字节后，再给这么宽的时间把同一批帧攒齐。它**不是**"等多久算流断"
# （见 TrackStream._read_more：只有 read() 自己返回 b"" 才是 EOF）。
_BATCH_GRACE_S = 0.05
# 已有读数时每轮心跳向管道探针的宽度（秒）。见 read_snapshot：这一下不能省（否则
# 死掉的流永远读不到 EOF），但也绝不能是 `timeout`——空闲期它是常态路径，
# 0.05s 相对 15s 心跳可以忽略。
_PROBE_S = 0.05
# 距上次读数超过这么宽就打 `stale`（秒）。**这不是"流死了"的证据**：真机实测
# track-devices 没有任何 keepalive，空闲 server 可以合法地沉默任意久（2026-12-06 连测
# 6s/16s 两个窗口，0 设备时只有 attach 那一枚 `0000`）。所以本字段是**提示**：
# 调用方据此补一次全量 `devices -l` 交叉核对，而不是据此判设备掉线。
_TRACK_STALE_S = 120.0


@dataclass(frozen=True)
class TrackSnapshot:
    """一次「读到当前清单」的结果（`TrackStream.read_snapshot` 的出参）。

    **先摆实测事实（2026-12-06，真 adb PT 37.0.0，私有 `-P` 端口逐帧量）**：
    `track-devices` 是**变化驱动**的推送流，没有 keepalive——

      - attach 后**立刻**发一枚**恒空**的初始快照（裸 `0000`，实测 16ms 内到）；插着设备时
        它**也**是空的——设备随后由 server 自己枚举到，作为**第一次变化**再推一份
        （本机插 1 台实测第二帧在 +91ms）；
      - 之后**只在清单变化时**再发一份快照，**清单不变就一直沉默**（空闲 server 连测
        6s / 16s 两个窗口，除开场那枚外 0 帧）。

    早先记录的"每约 1.25s 重发同一份快照"是**误读**：那是本机一台 `offline` 模拟器在
    以 1.25s 周期反复掉线/回来，server 每次都如实广播——它证的是"变化就发"，不是"定时重发"。
    把这个误读留在口径里会导出两个错结论：① 拿"每轮都该有新帧"当流的存活判据 ⇒ 空闲时
    天天误报假死；② 拿"流会自己重发"当清单新鲜度 ⇒ 永远不需要 `devices -l` 交叉核对。

    八个字段各管一件事，**不许合并**：
      ok=False + error → 分帧错位（流读坏了，内容不可信）
      ended=True       → 进程自己退了/EOF（流断了）
      timed_out=True   → **建流后**到点连 attach 那份快照都没读到（这条流没建立起来）
      stale=True       → 有读数但太久没新帧（见 `_TRACK_STALE_S`：是"去交叉核对"，不是"设备掉了"）
      rows             → 最新一份**完整**清单（不是增量）；`()` 是 adb 明说的"0 台设备"
      changed          → 与上一次交给调用方的清单相比是否不同（稳态恒假，这是正常）
      snapshots        → 本次消费掉几份快照（看门狗与可观测性）

    `rows == ()`、`timed_out`、`stale` 三者两两不能互推，因为盘上真有三种对应形状：
    0 台设备（一份空快照，`ok`、不 `timed_out`、不 `stale`）、空闲（沿用上一份读数，
    三者全假）、server 卡住（建流后 0 帧 ⇒ `timed_out`）。把它们并成一个 `bool`
    就没法区分"adb 说没有设备"和"我没听见 adb 说话"——后者恰恰是最常见的那种假绿
    （设备静静掉线，界面还亮着）。
    """

    ok: bool = True
    rows: tuple[DeviceRow, ...] = ()
    changed: bool = False
    snapshots: int = 0
    error: str | None = None
    ended: bool = False
    timed_out: bool = False
    stale: bool = False


class TrackStream:
    """一路常驻 `adb track-devices -l` 子进程 + 增量分帧解析（D409-c 的唯一持有者）。

    **为什么要常驻**：`adb devices` 每跑一次 = 开一条 track 流读一帧再关。30 台设备每 15s
    轮询一次就是每轮白起一个 subprocess + 一次 server 往返；这条流挂在心跳上，清单一变
    下一轮心跳就看得见，不需要为了"发现变化"而反复开关子进程。

    **但常驻不等于它能自己报平安**：本机实测这条流是**变化驱动、无 keepalive**
    （2026-12-06，见 `TrackSnapshot` 的实测段——空闲 server 连测 6s/16s 除 attach 帧外 0 帧）。
    所以"这一轮没新帧"是完全正常的，**不能**当流死；反过来"流活着"也不能当清单新鲜。
    本类把这两件事拆成 `stale`（读数太旧，建议交叉核对）与 `timed_out`（建流后 0 帧，
    流真没建立）两个字段交回调用方，语义差别见 `TrackSnapshot`。

    生命周期口径（与 `adb_shell_spawn` 同一族）：起进程不是跑命令，所以
    **stderr 走 DEVNULL**（开了 PIPE 又没人读，管道塞满会把 adb 自己堵死），
    `close()` 必须**杀整棵进程树**——Windows 上 `settings.adb_path` 指向假设备时是真
    `.cmd` 包装，只杀包装会让 python 子进程变孤儿继续占着管道。
    """

    def __init__(self, proc: asyncio.subprocess.Process) -> None:
        self._proc = proc
        self._buf = b""
        self._last: tuple[DeviceRow, ...] | None = None
        # 空清单是否已经"定档"（见 read_snapshot：开场那份 `0000` 是恒空的初始快照，
        # 必须等过 server 自己的枚举窗口才能确定"真的 0 台"）。未定档前不许把空清单交出去。
        self._empty_finalized = False
        self.snapshots_seen = 0
        # 最近一次"管道里真来了字节"的时刻。它与 `last_snapshot_at`（最近一次拿到完整清单）
        # 是两回事：前者只说进程还在吐字节，后者才是可用读数。两者都**不能**当"清单新鲜"
        # 的唯一依据，也不能当"流死了"的唯一依据——这条流空闲时合法地两者都不动。
        self.last_byte_at: float | None = None
        self.last_snapshot_at: float | None = None

    @property
    def pid(self) -> int | None:
        return self._proc.pid

    def alive(self) -> bool:
        return self._proc.returncode is None

    def _drain(self) -> tuple[tuple[DeviceRow, ...] | None, bool, bool, int]:
        """消费缓冲里能凑齐的所有帧 → `(最新完整快照, 是否产出过快照, 中途是否变过, 快照份数)`。

        第二个出参 `got` 与第一个**必须分开**：`rows=()` 是"adb 说现在 0 台设备"这个事实，
        而"这一轮一份快照都没产出"是"我还没听见 adb 说话"。用 `rows is not None` 一个判断
        同时表达两件事，就把拔光设备读成了沉默——心跳会把最后一批设备永远标成在线，
        这正是 adb_state.parse_track_read 里花一整段推演要避免的那种假绿（解析器已经
        老实交出空快照，消费侧不许又把它吃掉）。

        **attach 那枚裸 `0000` 就是合法读数，不跳过**（2026-12-06 实测推翻早先口径）：
        0 台设备的 server 建流时只发这一枚帧，之后一直沉默。曾把它当"纯同步帧"丢掉，
        于是"一台设备都没插"与"这条流没建立"在盘上字节相同、消费侧却给出两种结论——
        前者被误判成 `timed_out`。要区分这两种形状，靠的是**是否收到过任何快照**
        （`got`/`timed_out`），而不是靠"扔掉第一枚"这种猜测。

        排空而非只取一份：变化成簇来时（插拔 hubs、批量 connect）一次 `read()` 能攒好几份，
        中间那些对"现在有哪些设备"没有额外信息。**逐份比较**而不是只比首末——
        「掉线又回来」的净结果与上一份相同，但中途确实变过，只比首末会漏掉它。

        切帧本身在 `adb_state.parse_track_read`（唯一解析点）：这里若再切一遍长度前缀，
        两处就会在"帧尾那枚 `\\n` 算不算 payload"这种细节上分叉。
        """
        res = parse_track_read(self._buf)
        if not res.ok:
            # 错位后**丢掉整个缓冲**：留着半截歪字节下一轮还是歪，等于把一次瞬时错位
            # 变成永久卡死。调用方按"分帧错位"重启流，从干净字节重新开始。
            self._buf = b""
            raise TrackFrameError(res.error or "未知分帧错位")
        self._buf = res.rest
        rows: tuple[DeviceRow, ...] | None = None
        got = False
        changed = False
        for snap in res.snapshots:
            self.snapshots_seen += 1
            if self._last is None or snap != self._last:
                changed = True
            rows = snap
            got = True
        if got:
            self._last = rows
        return rows, got, changed, len(res.snapshots)

    async def _read_more(self, deadline: float) -> bytes:
        """向管道要一批字节。返回 `b""` 当且仅当**只有 `read()` 自己说 EOF**。

        第二次的宽读超时**不是**流断的证据（那只是"这一瞬间没有更多字节"），它只用来把
        adb 一次突发写来的多个帧攒成一轮，绝不参与流断判定——把宽读超时当 EOF 就是把
        "设备清单这一秒没变"读成"adb 退出了"，然后每秒重启一次流。
        """
        stdout = self._proc.stdout
        if stdout is None:
            return b""
        left = deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError
        try:
            first = await asyncio.wait_for(stdout.read(4096), left)
        except TimeoutError:
            raise TimeoutError from None
        if first == b"":
            return b""
        try:
            more = await asyncio.wait_for(stdout.read(262144), _BATCH_GRACE_S)
        except TimeoutError:
            return first
        return first + more

    async def read_snapshot(
        self,
        *,
        timeout: float = _TRACK_WAIT_S,
        stale_after: float = _TRACK_STALE_S,
    ) -> TrackSnapshot:
        """取当前清单。**手里已有稳定读数时只为"也许已经到"付一个探针宽的等待**。

        为什么必须这样：这条流是变化驱动的（见 `TrackSnapshot` 实测段），清单不变时它
        **永远不发帧**。若按"每轮都要读出一帧"来写，空闲时段每次心跳都会白等满 `timeout`
        再报 `timed_out`，把 15s 心跳拖成 20s 并且天天误报流死。所以 `timeout` 只在
        **还没有稳定读数**时才是等待窗口；已有稳定读数时只等 `_PROBE_S`。

        但**探针这一下不能省**（2026-12-06 由 `test_stream_break_reports_ended_*` 逼出来）：
        若"有读数就直接返回、压根不 read"，一路死掉的流永远读不到 EOF——心跳会拿着
        一份永远不再更新的清单一直报"在线"，`ended` 这条腿形同不存在。探针到点没字节
        是正常（无事），读出 `b""` 才是流断。

        **开场那份空快照是临时的，不能立刻交出去**（2026-12-06 逐毫秒取证）：server 建流
        时先交一份**恒空**的初始快照（实测 16ms），设备是随后它自己枚举到时作为**第一次变化**
        才推来的（插着 1 台时实测第二帧在 +91ms；第二帧起才是清单真相）。所以判"拿到稳定读数"
        的条件是 `self._last is not None`（**含**"确实收到过一份非空快照"或"已定档的空清单"），
        而不是"这次循环里产出了快照"。据此有三格，互不合并：
          插着设备   → 两份快照（`0000` → 清单），几毫秒内返回真清单，`rows` 非空；
          0 台且流正常 → 在 `timeout` 宽内一直只有 `0000` ⇒ 到点后这份空清单**定档**
                        （`_empty_finalized`），此后走探针宽，不再每轮白等；
          server 卡住 → 连 `0000` 都没有 ⇒ `timed_out`（与上一格字节不同，必须分开）。
        把第一格与第二格合并（"收到快照就立刻返回"），建档与首屏会在插着设备时看到
        "0 台"，症状是「设备明明在，界面说没有」——而且它只在快的时候出现，最难复现。

        出口互不合并（见 `TrackSnapshot` 的口径）：EOF → `ended`、建流后一份快照都没读到 →
        `timed_out`（此时"0 台设备"已被排除，0 台的 server 也发 attach 帧）、读数太旧 →
        `stale`、分帧错位 → `ok=False`。
        """
        deadline = time.monotonic() + timeout
        rows: tuple[DeviceRow, ...] = ()
        changed = False
        snaps = 0
        got_any = False
        probed = False
        try:
            while True:
                snap_rows, got, snap_changed, n_snap = self._drain()
                snaps += n_snap
                if got:
                    rows = snap_rows or ()
                    got_any = True
                    self.last_snapshot_at = time.time()
                    if rows and not self._empty_finalized:
                        # 第一份非空快照落地 ⇒ 初始空快照已被"变化"顶替，清单定档。
                        self._empty_finalized = True
                changed = changed or snap_changed
                # `_last is not None` = 手里有一份**可交出去**的清单：非空，或是**已定档**的空。
                # 未定档的空必须继续等（见正文：开场那枚 `0000` 是恒空的初始快照，
                # 插着设备时也一样，立刻交出去就是"设备明明在，界面说 0 台"）。
                settled = self._last is not None and (bool(self._last) or self._empty_finalized)
                if settled:
                    if probed:
                        # **定档之后每轮至多付一次探针**（2026-12-06 由
                        # `test_zero_device_is_a_reading_not_a_timeout` 的第二段量出来）：
                        # 早先这里只看"缓冲干不干净"决定要不要再探针，于是**发送方一发得比
                        # 探针窗（50ms）还快**就永远不干净——每轮探针都恰好捞到一帧、攒完
                        # 又空、再探针……白等满整个 `timeout`（实测 5.03s）。真机对应
                        # 「插一个带 N 台设备的 hub」那种连发：心跳会把 15s 拖成 20s。
                        # 探针的用途只是"也许已经有帧躺在管道里"，捞到一次就够了；
                        # 还没攒齐的半帧留在 `_buf`，下一轮开头 `_drain` 立刻接着用，不丢。
                        break
                    read_deadline = min(deadline, time.monotonic() + _PROBE_S)
                else:
                    read_deadline = deadline
                # **已定档时也必须先探针一下**（2026-12-06 由
                # `test_stream_break_reports_ended_*` + `test_change_is_pushed_*` 逼出来）：
                # 早先在定档时直接 `break`，于是"流在两轮心跳之间死了"和"清单这一秒没变"
                # 在盘上完全一样——`ended` 那条腿永远不会 fire，心跳拿着一份陈旧清单
                # 天天报"在线"；同理，已经躺在管道里的新帧会被当成"下一轮再说"，
                # 插拔延迟从 1 帧变成 2 帧。探针到点没字节才是"无事发生"。
                try:
                    chunk = await self._read_more(read_deadline)
                except TimeoutError:
                    if settled:
                        break  # 探针到点：无事发生是正常，现有读数照给
                    if got_any:
                        # 建流窗口到点、只收到过空快照 ⇒ 这份空清单就是答案（0 台设备）。
                        self._empty_finalized = True
                        self._last = ()
                        return TrackSnapshot(rows=(), changed=changed, snapshots=snaps,
                                             stale=self._is_stale(stale_after))
                    return TrackSnapshot(rows=(), changed=changed, snapshots=snaps,
                                         timed_out=True)
                if chunk == b"":
                    # EOF：先把最后几字节能凑齐的快照吃掉，再报"流断了"。丢了这一步，
                    # 「adb 在最后一帧中途退出」会被读成"那一帧从来没发生过"。
                    snap_rows, got, snap_changed, n_snap = self._drain()
                    snaps += n_snap
                    if got:
                        rows = snap_rows or ()
                        self.last_snapshot_at = time.time()
                        if rows:
                            self._empty_finalized = True
                    changed = changed or snap_changed
                    return TrackSnapshot(rows=rows if got_any else (self._last or ()),
                                         changed=changed, snapshots=snaps, ended=True)
                self._buf += chunk
                self.last_byte_at = time.time()
                probed = probed or settled
        except TrackFrameError as exc:
            return TrackSnapshot(ok=False, rows=rows, changed=changed, snapshots=snaps,
                                 error="track-devices 分帧错位：" + str(exc))
        return TrackSnapshot(rows=rows if got_any else self._last or (),
                             changed=changed, snapshots=snaps,
                             stale=self._is_stale(stale_after))

    def _is_stale(self, stale_after: float) -> bool:
        if self.last_snapshot_at is None:
            return False
        return (time.time() - self.last_snapshot_at) > stale_after

    def note_cross_check(self, rows: tuple[DeviceRow, ...]) -> None:
        """用一次全量 `devices -l` 的读数刷新本地基准与新鲜度时钟。

        为什么需要它：这条流没有 keepalive，**"沉默"在物理上无法区分"server 卡住"和
        "今天没人动设备"**（2026-12-06 实测空闲 server 16s 零帧）。所以 `stale` 只能解释成
        "该去交叉核对一次"，而不是"设备掉了"。核对完必须把时钟拨回来，否则一次空闲过后
        `stale` 永远为真，每次心跳都白跑一条 `devices -l`——把一次兜底变成新的常态轮询，
        恰好违背本卡"稳态 0 次枚举 subprocess"的验收口径。

        同时更新 `_last`：核对读到的就是当前事实，之后 track 帧要与它比才能给出正确的
        `changed`（否则"核对时已看到的设备"会在下一帧被误报成"新出现的设备"）。
        """
        self._last = tuple(rows)
        self.last_snapshot_at = time.time()

    async def close(self, *, kill_wait: float = 2.0) -> None:
        """结束这路流：**杀整棵树**，不是 `proc.kill()`。

        Windows 上 `settings.adb_path` 可以指向 `.cmd` 包装（假设备就是），`proc.kill()` 只
        杀 cmd.exe，`py -3 fake_adb.py` 子进程会变成孤儿继续占着 stdout 管道——表现为
        「测试永远等不到 EOF」而不是变红。真机 adb.exe 是单进程，这条对它只是多一次空 taskkill。
        """
        if self._proc.returncode is not None:
            return
        await _kill_tree(self._proc, kill_wait=kill_wait)


class TrackFrameError(Exception):
    """track-devices 的分帧读歪了（长度前缀非十六进制 / 声明长度离谱）。

    错位的**判定在 `adb_state.parse_track_read`**（唯一解析点），本模块不定义第二枚长度上限：
    两侧各一枚常量时，改一侧漏一侧会得到「解析器说这帧合法、CLI 却愿意为它等到超时」。
    谁要把长度/帧尾判断搬回这一层，`test_stream_layer_does_not_reframe` 会先红。
    """


async def adb_track_devices(*, detailed: bool = True) -> TrackStream:
    """起一路常驻 `adb track-devices[-l]`（§6 步骤 1 的推送式枚举来源）。

    返回**未读**的句柄：第一条快照由 `read_snapshot()` 取。为什么不在这里读第一帧：
    起进程与读流是两件事，建档/自检那些一次性调用不该为"顺便看一眼"付一次等帧的代价。

    **不适用硬超时**（与 `adb_shell_spawn` 同一例外，§10 口径）：它是常驻读流，
    超时属于 `read_snapshot()` 那一步，不属于"起进程"。adb 缺位时抛 RuntimeError
    （adb_executable 带安装指引），由调用方转成"枚举不可用"的病历。
    """
    argv = _global([TRACK_CMD] + (["-l"] if detailed else []))
    proc = await asyncio.create_subprocess_exec(
        *argv,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    return TrackStream(proc)


async def _kill_tree(proc: asyncio.subprocess.Process, *, kill_wait: float) -> None:
    """杀掉进程**及其子进程**，然后收尸。永不抛。

    Windows 用 `taskkill /F /T`（/T 连子树）；POSIX 上 adb 是单进程，直接 kill 再 wait。
    `taskkill` 自己起 subprocess 而不是 shell 字符串——本仓的 list-form 铁律对所有子进程成立。
    """
    if os.name == "nt":
        try:
            killer = await asyncio.create_subprocess_exec(
                "taskkill", "/F", "/T", "/PID", str(proc.pid),
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            await asyncio.wait_for(killer.wait(), timeout=kill_wait)
        except (OSError, TimeoutError):
            pass
    try:
        proc.kill()
    except (ProcessLookupError, OSError):
        pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=kill_wait)
    except TimeoutError:
        pass


async def adb_version(*, timeout: float = _DEFAULT_TIMEOUT_S) -> AdbResult:
    """`adb version`：客户端与 platform-tools 版本（D401 自检、D413/D407 的版本闸门读数）。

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


async def adb_pair(addr: str, code: str, *, timeout: float = _PAIR_TIMEOUT_S) -> AdbResult:
    """`adb pair <host:port> <code>`：Android 11+ 无线调试的**配对**（D413）。

    argv 形状（§2.1，本机 PT 37.0.0 `adb help` 把 pair 归在 networking 组）：
    **两个位置参数、全局发（不经 `-s`）**，usage 原文只有一句
    `adb.exe: usage: adb pair HOST[:PORT] [PAIRING CODE]`，没有 `--connect-target` 这类选项。
    code 省略时 adb 会转成**交互式 stdin 提示** `Enter pairing code: `（实测 stdout 上那 20B、
    无换行）然后等输入。`_run` 没有接 stdin ⇒ 子进程继承服务进程自己的 stdin：开发机上可能是个
    真终端，但绝不会有运维在旁边敲六位码，所以它只会挂到 `_PAIR_TIMEOUT_S` 被杀。
    结论是**服务面必须把 code 带上，且先自己校验格式**：实测
    `pair 127.0.0.1:59999 abc` / `… 12` / `… 1234567890123456` 全部照发不误
    （adb **完全不校验六位码**，直接拿去握手然后吃 `protocol fault`）。

    **判定用 `.ok`，不要给它加失败词矫正表**——这是与 `connect`/`reconnect` 相反的一格，
    2026-12-06 在本机 PT 37.0.0 私有 server（`-P 5039`）逐形实测：

    | 形态 | rc | 原文落在 | 原文 |
    |---|---|---|---|
    | 端口无人监听 | 1 | stderr | `error: protocol fault (couldn't read status message): No error`（~2.1s） |
    | 对端是别的进程（HTTP/后端） | 1 | stderr | 同上（~45ms） |
    | 不给 code（stdin=/dev/null） | 1 | stderr | `adb.exe: No pairing code provided`（stdout 另有 20B 的 `Enter pairing code: ` 提示，无换行） |
    | code 格式随意（`abc`/`12`/16 位） | 1 | stderr | 同第一行（**没有本地格式校验**） |
    | 空 code | 1 | stderr | `error: protocol fault (couldn't read status length): connection reset` |
    | 参数多给一个 | 1 | stderr | usage 那句 |

    即：**可观测的失败全是 rc=1 且原文在 stderr**，`ok`（rc==0 且未超时）在这里就是说真话的。
    反过来 `connect` 的失败是 rc=0 + stdout，所以它有 `_CONNECT_FAIL_MARKERS`。给 pair 也
    补一张矫正表看似"更保险"，实际是把「connect 会撒谎」这个从别处学来的错误前提续到这条
    命令上（§2.3.1 记的正是这类账）。唯一的未知是**成功**那一格：没有真机可测
    （§13 第 2 条待验），所以超时给 `_PAIR_TIMEOUT_S=30` 而不是默认 10s——多出来的额度是留给
    没测过的 TLS 握手，失败侧实测最慢约 2s（无人监听要等一档）、最快 45ms，见 `_PAIR_TIMEOUT_S`。

    成功句以 `Successfully paired to ` 开头（2026-12-06 在 adb.exe 二进制里扫到的字面量；
    同族还有 `Successfully paired but server returned unknown response=`，光看字面判不出它
    算成功还是失败，**所以本产品不许按 pair 的回显文本判成败**——rc 是唯一依据，
    在线与否另有状态读数。这条也还没在真机上验过，后缀格式未实测）。adb 配对成功后会
    **自动 connect** 一次（§2.1）——所以 D413 的建档把 pair 的 rc 当作"可以再探一次"的许可，
    在线判定永远走 `_connect_verify` 的状态读数，不靠这句回显。
    """
    return AdbResult(await _run(_global(["pair", addr, code]), timeout=timeout, binary=False))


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
    "adb_executable", "adb_connect", "adb_disconnect", "adb_devices", "adb_devices_detailed",
    "adb_version", "adb_mdns_check", "adb_mdns_services", "adb_get_state", "adb_reconnect",
    "adb_pair",
    "adb_getprop", "adb_screencap", "adb_shell", "adb_push", "adb_pull", "adb_install",
    "adb_shell_spawn", "adb_track_devices",
    "AdbResult", "TrackStream", "TrackSnapshot", "TrackFrameError",
]
