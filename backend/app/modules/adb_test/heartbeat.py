"""ADB 设备心跳（§6.4 每 15s + D15 默认 15s + D411 六步状态机）。

## 六步（计划 §6 逐条落点）

1. **枚举改推送**（§6 步 1 / D409-c）：一路**常驻** `adb track-devices -l`（`_StreamOwner`），
   代替每轮一次 `adb devices`。稳态清单不变 ⇒ **一个枚举 subprocess 都不起**；只在
   「清单变了」或「流刚重启」那一轮跑一次 `adb devices -l` 取 `product/model/device/usb/
   transport_id`（§2.2 的分工），`stale` 那一轮跑一次交叉核对并拨回新鲜度时钟。
   **流断只由 EOF/进程退出判定**；任何情况下都不由「沉默」导出掉线（这条流无 keepalive，
   2026-12-06 实测空闲 server 8s 窗口只有开场 5 字节）。
2. **认领**（`_claim_migrations`）：`hw_serial` 相同的新 `ip:port` 认领回既有行并搬 serial。
   认领身份键**只能是 hw_serial**（§4.1：一台设备多 transport 时跨 transport 比 serial
   本身就不成立），而清单与推送流都不给 hw_serial ⇒ 对**新出现的 serial** 补一次
   `getprop ro.serialno` 实测（只在有未知 serial 的那几轮付，稳态 0 次）。
   **执行锁按 serial 命名**（`adb_lock.py:38-40` 的明文警告），所以 serial 与
   `adb.dev.<serial>` / `adb.dev.q.<serial>` 必须一起搬（`adb_lock.migrate_keys` 一把事务）。
   被占中的设备**本轮不搬**（锁分裂比 serial 旧更糟），`transport=wireless_mdns` 完全不参与
   （serial 是 dns-sd 实例名，地址由 adb 自己跟，§2.9）。
3. **二次确认**（`_is_suspicious`）：只有「上一帧 online、这一帧不在或掉 offline」才补一次
   `adb get-state`（最廉价的单台探活），确认后才降级。防的是枚举与推送流的**瞬时错位**；
   上一轮就离线/未授权的设备**不重复探**——那是已确诊的病历，每 15s 再探就是把 30 台
   设备的 `get-state` 做成本态轮询（现状 91 次 subprocess/轮的一半来源）。
4. **重放**（§2.4）：`transport ∈ {tcpip, wireless_tls, wireless_mdns}` 且**确认缺席** →
   `ensure_transport`（与建档、执行核**同一个** verbs 循环，不手抄 disconnect→connect）。
   退避窗口内连命令都不发。`wireless_tls` 重放失败时只记 `last_error`，**不许瞎猜端口**——
   取新端口是 D406 `refresh-addr` 的职责（§7 表），心跳没有可写端点。
5. **分类**：每台落 `auth_state`/`raw_state`/`error_kind`/`last_error`，判定只走 `adb_state`
   的解析器（唯一解析点），本模块一个字都不自己数。
6. **采样降频 + 退避**：`model/os/battery` 与缺位的 `sdk`/`hw_serial` 每
   `SAMPLE_EVERY_ROUNDS`（4）轮一次；同一台连续失败按 `_BACKOFF_S` 逐档退避（30/60/120s
   封顶），本轮有任何一台连着 ⇒ 整表复位（§6 步 6「成功即复位」）。

## 三条既有纪律一个字不动

- **缺 adb / 无设备 = 一次性 warning 后静默**（CI 形状，不炸、不刷屏）。
- **帧形状与建连首帧同一**（`device_services._state_frame` / `_frame_of`，唯一构造点）。
- **周期任务永不向外抛**：坏一条继续下一条，全局兜底只 warning。

## 为什么流挂在**后台线程**而不是心跳的 loop 上

任务体是 `worker.py:156` 的 `asyncio.run(_go())` —— **每轮一个事件循环，跑完就关**，而 asyncio
子进程 transport 绑死它首次使用的那个 loop。把常驻流放进这个 loop，下一轮心跳拿到的是一路
属于已关闭 loop 的僵尸进程；让这个 loop 常驻，`app.core.db` 里按 loop 缓存的
engine/sessionmaker 又会跨 loop 复用（本仓「每循环重 init」注释同款坑）。
所以：**持有者线程只持有子进程与字节，永不碰 DB / Redis / settings**；心跳每轮隔着
`run_coroutine_threadsafe` 问它要一份清单，起流/读流/收尸全在持有者 loop 里。
（2026-12-06 探针实测：私有 loop 里 attach + 两次读取 + `close()` 全通，假设备进程数收口回 0。）

`TrackSnapshot` 的四个出口（`rows` / `timed_out` / `stale` / `ended`）在这里**各走各路**，
只有 `ended`（EOF/进程退出）与 `ok=False`（分帧错位）判流重启。
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from typing import Any

from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.modules.adb_test.device_services import _read_hw_serial, _read_sdk, _state_frame
from app.modules.adb_test.models import STATUS_NORMAL, AdbDevice
from app.modules.execution import adb_lock
from app.modules.execution.adb_cli import (
    TrackStream,
    adb_devices_detailed,
    adb_executable,
    adb_get_state,
    adb_getprop,
    adb_shell,
    adb_track_devices,
)
from app.modules.execution.adb_ensure import ensure_transport
from app.modules.execution.adb_state import (
    DeviceRow,
    DeviceState,
    classify_state,
    clip_error,
    parse_devices_detailed,
    parse_get_state,
)

logger = logging.getLogger("testpilot")

# 四条**互相独立**的一次性提醒旗标（§6「缺 adb / 无设备 = 一次性 warning 后静默」）。
# 分成四枚而不是共用一枚，是因为它们各自的「病因消失」时刻不同：共用一枚会让
# 「流断了」先提醒过一次，把后面真正更要命的「adb 读不出清单」一起静音掉，
# 而 tests/test_adb_heartbeat.py 数的正是按病因分类的那一句。
_warned_missing_adb = False   # adb 缺位/指错 ⇒ 整轮跳过（adb 可用时复位）
_warned_no_devices = False    # 库里没有启用设备 ⇒ 整轮跳过（有设备时复位）
_warned_stream_down = False   # 常驻流起不来/断了（读到一份可用清单时复位）
_warned_read_failed = False   # adb 在但整轮清单读不出（读成功时复位）

# §6 步 6「每 4 轮（≈60s）」：15s × 4。其余轮只更状态，读数沿用上一帧。
SAMPLE_EVERY_ROUNDS = 4
# §6 步 6 的退避档位（秒）：第 n 次连续失败后至少隔 `_BACKOFF_S[min(n-1, 2)]` 才再动手。
_BACKOFF_S: tuple[int, ...] = (30, 60, 120)
# 一轮最多探几枚未知 serial 的 hw_serial（认领代价的硬闸）：新 serial 只可能出现在
# 「端口漂移 / 有人插了台新机器」的轮次，稳态为 0，所以这不是常态成本，是防风暴的闸。
_CLAIM_PROBE_LIMIT = 5
# 向常驻流要一份清单的等待宽（秒）。稳态时 `read_snapshot` 只为探针付 `_PROBE_S`（50ms），
# 这个值**只在还没有稳定读数时**是等待窗（adb_cli:406-411）。必须大于假设备默认的 1s
# 轮询周期（夹具的派生流每 `track_interval_s` 才推第一份真清单），否则首轮是掷硬币。
_STREAM_READ_WAIT_S = 2.0
# 等持有者线程把事件循环立起来的宽（秒）：建一个 loop 是微秒级，等满 5s 只可能是线程
# 根本起不来（线程资源耗尽、解释器正在退出）。这个值是「起不来就响亮报错」的闸，不是性能参数。
_OWNER_START_WAIT_S = 5.0
# 这三条通路的 transport 表不持久化，缺席就得重放（§2.4）。usb 不在内：拔掉就是拔掉，
# 重放不出第二条 transport（USB 的重连路是 `adb reconnect`，那是重连端点的事，§5）。
_REPLAY_TRANSPORTS = ("tcpip", "wireless_tls", "wireless_mdns")
# mDNS 通路的 serial 是实例名、地址由 adb 自己跟（§2.9）⇒ 不参与 serial 认领。
_NO_CLAIM_TRANSPORTS = ("wireless_mdns",)


def _parse_battery(text: str) -> int | None:
    """dumpsys battery 文本 → level；取不到返回 None（额度/充电态不明时不说谎）。"""
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("level:"):
            try:
                return int(line.split(":", 1)[1].strip())
            except ValueError:
                return None
    return None


def reset_warning_flags() -> None:
    """测试夹具用：把「已 warning」旗标拨回初值（同进程多次跑心跳互不污染）。

    顺带清掉**常驻流、轮次计数与退避表**：这三样和旗标一样是跨调用状态。特别是流——
    上一测留下的流带着上一测的清单和上一测的 adb 路径，会让下一测「看到一台根本不存在的
    设备」或「永远读不到本测新布的设备」。（`_read` 里另有一道 adb 路径变了就换流的闸，
    那是给「运维改了 TP_ADB_PATH 而进程还活着」用的，不能替代这里的清理。）
    """
    global _warned_missing_adb, _warned_no_devices, _warned_stream_down, _warned_read_failed
    global _round_no, _owner, _failure_count, _cooling_until
    _warned_missing_adb = False
    _warned_no_devices = False
    _warned_stream_down = False
    _warned_read_failed = False
    _round_no = 0
    _failure_count = {}
    _cooling_until = {}
    with _owner_guard:
        owner, _owner = _owner, None
    if owner is not None:
        owner.shutdown()


# ————————————————————— 常驻流的所有者（§6 步 1 的宿主，零 DB / 零 Redis）—————————————————————


class _StreamOwner:
    """在私有线程 + 私有事件循环里持有**一路** `adb track-devices -l`。

    三条硬边界：
    - **不做 I/O 以外的依赖**：不 import DB、不碰 Redis。起进程的二进制路径由 `adb_cli`
      自己从 settings 取（那是它的职责），本类只在**起流那一刻**读一次 `adb_executable()`
      当作这路流的身份，路径变了就换流。
    - **每个公开方法都是同步外观**：调用方（心跳那个每轮即死的 loop）用 `asyncio.to_thread`
      包一层；内部一律 `run_coroutine_threadsafe(...).result()`。
    - **只有 `ended`/分帧错位才重启**：空闲沉默是这条流的常态。
    """

    def __init__(self) -> None:
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._stream: TrackStream | None = None
        self._binary: str | None = None
        self._lock = threading.Lock()
        self._closed = False
        self._ready = threading.Event()

    # —— 生命周期 ——
    def start(self) -> None:
        with self._lock:
            if self._closed or self._thread is not None:
                return
            self._thread = threading.Thread(target=self._run, name="adb-track-owner", daemon=True)
            self._thread.start()
        # 必须**等**到 loop 就位再返回：`self._loop` 是子线程里赋的值，不等就是让第一个
        # `read()` 掷硬币——赢的人拿到清单，输的人白丢一整轮心跳（实测首帧因此不稳）。
        if not self._ready.wait(_OWNER_START_WAIT_S) or self._loop is None:
            raise RuntimeError("ADB 常驻流持有线程未能启动事件循环")

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        self._ready.set()  # 必须在 run_forever 之前：start() 等的是「loop 已有」不是「loop 在转」
        try:
            loop.run_forever()
        finally:
            pending = asyncio.all_tasks(loop)
            for t in pending:
                t.cancel()
            if pending:
                loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            loop.run_until_complete(self._aclose())
            loop.close()

    async def _aclose(self) -> None:
        if self._stream is not None:
            try:
                await self._stream.close()
            except Exception:  # noqa: BLE001  收尸失败也不许挡住 loop 关闭
                logger.warning("ADB 心跳：常驻流收尸失败", exc_info=True)
            self._stream = None
            self._binary = None

    def shutdown(self, *, timeout: float = 5.0) -> None:
        """停线程并杀流。幂等；`reset_warning_flags()` 与测试夹具靠它收口假设备进程数。"""
        with self._lock:
            self._closed = True
            loop, th = self._loop, self._thread
            self._loop, self._thread = None, None
        if loop is None or th is None:
            return

        async def _stop() -> None:
            await self._aclose()
            loop.call_soon_threadsafe(loop.stop)

        try:
            asyncio.run_coroutine_threadsafe(_stop(), loop).result(timeout)
        except Exception:  # noqa: BLE001
            logger.warning("ADB 心跳：常驻流停止超时，按已停处理", exc_info=True)
        th.join(timeout)

    # —— 调用桥 ——
    def _call(self, factory, *, timeout: float = 30.0):
        loop = self._loop
        if loop is None:
            raise RuntimeError("ADB 常驻流尚未启动")
        return asyncio.run_coroutine_threadsafe(factory(), loop).result(timeout)

    # —— 心跳每轮的唯一入口 ——
    def read(self, *, wait_s: float = _STREAM_READ_WAIT_S) -> dict[str, Any]:
        """取当前清单，必要时先（重）建流。

        返回**扁平 dict**而不是 `TrackSnapshot`：跨线程交出去的是纯数据，不是一路绑在持有者
        loop 上的活对象的把手。
        """
        return self._call(lambda: self._read(wait_s))

    async def _read(self, wait_s: float) -> dict[str, Any]:
        started = False
        want = adb_executable()
        if self._stream is not None and self._binary != want:
            # adb 二进制换了（改了 TP_ADB_PATH，或测试夹具换了假设备）：这路流吃的是旧
            # 二进制的字节，继续用就是拿上一份配置的清单答本轮的问题。换流，别复用。
            await self._aclose()
        if self._stream is None:
            self._stream = await adb_track_devices()
            self._binary = want
            started = True
        snap = await self._stream.read_snapshot(timeout=wait_s)
        if snap.ok and not snap.ended:
            return self._flat(snap, restarted=started, reason=None)
        # 只有两种形状走到这里：EOF/进程退出（ended）与分帧错位（ok=False）。
        # 空闲沉默**不会**走到这里——read_snapshot 在无事时返回 ok=True、changed=False 的
        # 一份沿用读数（adb_cli:479-480「探针到点：无事发生是正常」）。
        reason = snap.error or "track-devices 进程退出（EOF）"
        await self._aclose()
        # 断流这一轮的清单**仍然交回**（adb_cli 在 EOF 分支里已把尾巴能凑齐的快照吐干净）：
        # 「流断了」是运维事件，不是「设备全掉了」的证据。本轮照常分类，下一轮换流。
        return self._flat(snap, restarted=True, reason=reason)

    def _flat(self, snap, *, restarted: bool, reason: str | None) -> dict[str, Any]:
        return {
            "rows": tuple(snap.rows),
            "changed": bool(snap.changed),
            "stale": bool(snap.stale),
            "ended": bool(snap.ended),
            "timed_out": bool(snap.timed_out),
            "ok": bool(snap.ok),
            # 新建流也算「需要交叉核对」：新流的第一份快照是它的**初始快照**，与上一路的
            # 基准无关，照 changed=False 处理就会让交叉核对缺席整轮（§14 看门狗口径）。
            "needs_full": bool(snap.changed or restarted),
            "restart_reason": reason,
        }

    def note_cross_check(self, rows: tuple[DeviceRow, ...]) -> None:
        """把一次全量 `devices -l` 的读数交回流：拨回新鲜度时钟 + 立新的比较基准。

        不拨时钟 `stale` 会永真 ⇒ 每轮都白跑一条 `devices -l`，把兜底做成常态轮询，
        正好破本卡「稳态一轮 0 个枚举 subprocess」的验收口径。
        """
        try:
            self._call(lambda: self._note(rows))
        except RuntimeError:
            # 流还没起来：本轮的 rows 已经是权威读数，没什么可拨的。
            return

    async def _note(self, rows: tuple[DeviceRow, ...]) -> None:
        if self._stream is not None:
            self._stream.note_cross_check(rows)


_owner: _StreamOwner | None = None
_owner_guard = threading.Lock()


def get_stream_owner() -> _StreamOwner:
    """进程内唯一持有者（懒起线程）。"""
    global _owner
    with _owner_guard:
        if _owner is None:
            _owner = _StreamOwner()
            _owner.start()
        return _owner


# ————————————————————— 枚举：推送为主，`devices -l` 只做变化/兜底 —————————————————————


async def _track_reading() -> tuple[dict[str, Any] | None, str | None]:
    """常驻流的一次读数 → `(读数表, None)` 或 `(None, 人话原因)`。

    `None` **只有一种来源：这路流压根起不来**（adb 缺位、二进制坏了、持有者线程死了）。
    它与「清单为空」是两个形状——后者是 `rows=()`，是 adb 明说的「0 台设备」，必须继续
    往下走分类（判离线前还要过二次确认），不能被当成「宿主枚举读不到 ⇒ 整轮跳过」。
    """
    try:
        owner = await asyncio.to_thread(get_stream_owner)
        return await asyncio.to_thread(owner.read), None
    except Exception as e:  # noqa: BLE001  周期任务：任何形状都不许炸穿 beat
        return None, f"track-devices 读取异常：{type(e).__name__}: {e}"


async def _enumeration_detailed() -> tuple[dict[str, DeviceRow] | None, str | None]:
    """`adb devices -l` → `({serial: DeviceRow}, None)`；读不到 = `(None, 原因)`。

    它是**变化/兜底/交叉核对**来源，不是每轮的常态（常态是推送流）。
    「读不到宿主枚举」与「枚举里没这台」必须是两个形状：前者整轮保留上一帧，
    后者才是这台设备的缺席证据（§2.3：`not found` ≠ 设备坏了）。
    """
    r = await adb_devices_detailed()
    if not r.ok:
        return None, f"adb devices -l 非 0（rc={r.rc} {r.error}）"
    out: dict[str, DeviceRow] = {}
    for row in parse_devices_detailed(r.text):
        # 同 serial 两条 transport（同一物理机既插着 USB 又开着无线）留第一条：认领与分类
        # 都按物理机说话，两条 transport 不是两台设备。
        out.setdefault(row.serial, row)
    return out, None


def _is_suspicious(prev_online: bool, st: DeviceState) -> bool:
    """步 3 的谓词：**只有**「上一轮在、这一轮不在（raw_state 为 None）或掉 offline」。"""
    return bool(prev_online) and (st.raw_state is None or st.raw_state == "offline")


def _host_of(serial: str) -> str:
    """`host:port` → host；不带端口的（USB 串号、dns-sd 实例名）原样返回。"""
    return serial.rsplit(":", 1)[0] if ":" in serial else serial


# ————————————————————— 认领（§6 步 2）—————————————————————


async def _claim_migrations(devices: list[AdbDevice],
                            rows: dict[str, DeviceRow]) -> list[tuple[str, str]]:
    """把清单里新出现的 serial 认领回 hw_serial 相同的既有行 → `[(行 id, 新 serial)]`。

    只**返回配对**；改 serial 与搬锁在调用方的同一个事务里做。口径按顺序：

      1. 没有未知 serial ⇒ 直接返回（稳态：一轮 0 个认领 subprocess，这是验收口径的一部分）；
      2. `wireless_mdns` 的行不参与认领（§2.9）；
      3. 只对**有候选**的未知 serial 付一次 `getprop ro.serialno`——候选 = 同主机且掉了的那行
         （§2.5 端口漂移的原始形状），或有已掉且带身份键的行时任意新 serial（跨网段换 IP）。
         不设这道闸的话，「别人插了台我们没登记的机器」会让它每轮白吃一次 getprop；
      4. hw_serial 读不到 ⇒ 不认领。**绝不按型号/主机名猜**「大概是同一台」；
      5. 同一 hw_serial 命中多行 ⇒ 谁也不搬（搬错一台 = 把两条执行队列并成一条）；
      6. **被占用中本轮不搬**（§6 步 2 原文）：锁键宿主是 serial，搬走会让持锁者的
         `release(token)` 打在新键上——锁分裂比 serial 旧更糟。
    """
    known = {d.serial for d in devices}
    unknown = [s for s in rows if s not in known]
    if not unknown:
        return []
    missing = [d for d in devices
               if d.serial not in rows and d.transport not in _NO_CLAIM_TRANSPORTS]
    if not missing:
        # 一台我们登记的设备都没掉 ⇒ 新 serial 是「没登记过的机器」，不是漂移。
        return []
    moved: list[tuple[str, str]] = []
    probed = 0
    for serial in sorted(unknown):
        if probed >= _CLAIM_PROBE_LIMIT or len(moved) >= _CLAIM_PROBE_LIMIT:
            break
        same_host = [d for d in missing if _host_of(d.serial) == _host_of(serial)]
        if not same_host and not any(d.hw_serial for d in missing):
            continue
        probed += 1
        hw = await _read_hw_serial(serial)
        if not hw:
            continue
        cands = [d for d in missing if d.hw_serial == hw and d.transport not in _NO_CLAIM_TRANSPORTS]
        if len(cands) != 1:
            if len(cands) > 1:
                logger.warning("ADB 心跳：%s 的 hw_serial=%s 同时命中 %s 行设备，"
                               "不认领（搬错会把两条执行队列并成一条）",
                               serial, hw, len(cands))
            continue
        d = cands[0]
        if any(m[0] == d.id for m in moved):
            continue
        if (await adb_lock.occupied(d.serial))["holder"] is not None:
            logger.info("ADB 心跳：%s 的 transport 漂到 %s，但旧 serial 上有执行锁——"
                        "本轮不搬 serial 与锁键，留到下轮空闲再搬（避免锁分裂）", d.serial, serial)
            continue
        moved.append((d.id, serial))
    return moved


# ————————————————————— 退避（§6 步 6）—————————————————————

_round_no = 0
_failure_count: dict[str, int] = {}
_cooling_until: dict[str, float] = {}


def _failure_cooling(serial: str) -> bool:
    """这台设备还在退避窗口里 ⇒ True（本轮连 connect 都不发）。"""
    return _cooling_until.get(serial, 0.0) > time.monotonic()


def _register_failure(serial: str) -> int:
    """记一次连续失败并落到对应退避档，返回记完之后的次数。"""
    n = _failure_count.get(serial, 0) + 1
    _failure_count[serial] = n
    _cooling_until[serial] = time.monotonic() + _BACKOFF_S[min(n - 1, len(_BACKOFF_S) - 1)]
    return n


def backoff_state() -> dict[str, Any]:
    """退避读数（§7 表里 reconnect 端点要回显的「连续失败退避」）。只读，不改状态。"""
    now = time.monotonic()
    live = {k: v for k, v in _cooling_until.items() if v > now}
    return {"cooling": len(live),
            "max_failures": max((_failure_count.get(k, 0) for k in live), default=0),
            "cap_s": _BACKOFF_S[-1]}


# ————————————————————— 主循环 —————————————————————


async def heartbeat_once() -> int:
    """跑一轮心跳，返回本次处理的设备数（仅状态断言用；任务体不发异常）。

    一轮的形状：取清单（推送，稳态 0 子进程）→ 变化/流重启/stale 时一次 `devices -l` →
    认领搬锁 → 逐台（可疑才二次确认 → 缺席才重放 → 分类 → 采样轮才拉读数）→ 一次 commit。

    「库里有没有启用的设备」在**枚举之前**判：没有设备就没有任何可做的事，连推送流都不该起
    （CI 与刚装好的空库是这个形状，白起一路常驻子进程是纯粹的浪费）。
    """
    # 四枚旗标**全部**要在这句里：漏一枚，那一枚就编译成**本函数的局部名**（判据是
    # `heartbeat_once.__code__.co_varnames`，不是源码文本——这次正是分两行写的，数字符的尺子会假红）。
    # 局部化之后四枚都会在**自己那条 warning 路径**上「先 `if not` 读 → UnboundLocalError」，
    # 而成功轮只写不读 ⇒ 心跳正常时看不出来，症状只落在「adb 缺位 / 无设备 / 流断 / 读不出」
    # 这四格——也就是只有出毛病的时候崩，而崩掉的正是本函数唯一会说话的排障提示。
    # mypy 之外没人会替你发现：tests/test_d411_flag_globals.py 把整类形状做成静态门
    # （co_varnames + 全 app/ AST 扫描 + 植入正对照），红在测试而不是红在某个人的 beat log 里。
    global _warned_missing_adb, _warned_no_devices, _warned_stream_down, _warned_read_failed
    global _round_no, _failure_count, _cooling_until
    try:
        adb_executable()
        _warned_missing_adb = False  # adb 回来了，下次再缺位要重新提醒
    except RuntimeError as e:
        if not _warned_missing_adb:
            logger.warning("ADB 心跳跳过本轮：%s（首次提醒，之后静默直到 adb 可用）", e)
            _warned_missing_adb = True
        return 0

    async with get_sessionmaker()() as db:
        devices = list((await db.execute(select(AdbDevice).where(
            AdbDevice.status == STATUS_NORMAL, AdbDevice.enabled == 1))).scalars().all())
        if not devices:
            if not _warned_no_devices:
                logger.info("ADB 心跳：当前无启用的设备，跳过本轮（首次提醒）")
                _warned_no_devices = True
            return 0
        _warned_no_devices = False

        _round_no += 1
        rnd = _round_no
        # 第 1/5/9… 轮拉读数：**首轮就采**，否则新建的设备要等满 60s 才有机型与电量。
        sampling = rnd % SAMPLE_EVERY_ROUNDS == 1

        reading, why = await _track_reading()
        if reading is None:
            # 流起不来 ⇒ 本轮**用一次全量枚举兜底**，而不是整轮跳过：流断是这一路 stream 的
            # 事，「adb 还在、设备还在」时心跳不许因为一条推送流断了就天天不上班（§14 看门狗）。
            if not _warned_stream_down:
                logger.warning("ADB 心跳本轮改用 adb devices -l 兜底：%s（首次提醒，之后静默）", why)
                _warned_stream_down = True
            rows, why2 = await _enumeration_detailed()
            if rows is None:
                if not _warned_read_failed:
                    logger.warning("ADB 心跳跳过本轮：%s（首次提醒，之后静默直到读取恢复）", why2)
                    _warned_read_failed = True
                return 0
            _warned_read_failed = False
        else:
            if not reading["ok"] or reading["ended"]:
                if not _warned_stream_down:
                    logger.warning("ADB 心跳：常驻流断了（%s）——已重启并补一次全量枚举，"
                                   "本轮清单用断流前最后读到的那份（首次提醒，之后静默）",
                                   reading["restart_reason"])
                    _warned_stream_down = True
            else:
                # 读到一份可用清单 ⇒ 流是健康的，下次再断要重新提醒一次。
                _warned_stream_down = False
            rows = {r.serial: r for r in reading["rows"]}
            if reading["needs_full"] or reading["stale"]:
                # 两条路都要一次 `devices -l`，且**一轮至多一次**（验收口径：变化那一轮只多 1 次）：
                # ① 清单变了/流刚起 ⇒ 取 product/model/device/usb 这些流里不全的宽列；
                # ② stale ⇒ 交叉核对（这条流无 keepalive，沉默无法区分「server 卡住」与
                #    「今天没人动设备」），核对完必须拨回新鲜度时钟。
                detailed, why3 = await _enumeration_detailed()
                if detailed is not None:
                    rows = detailed
                    _warned_read_failed = False
                    if reading["stale"]:
                        await asyncio.to_thread(get_stream_owner().note_cross_check,
                                                tuple(detailed.values()))
                elif not _warned_read_failed:
                    logger.warning("ADB 心跳：需要全量枚举但 devices -l 失败：%s（首次提醒）", why3)
                    _warned_read_failed = True

        # 步 2：认领。serial 改与锁键搬在同一个事务窗口里，锁搬不动就**连 serial 一起回退**
        # （「serial 已改、锁还在旧键」正是本步要避免的锁分裂，不能只成一半）。
        by_id = {d.id: d for d in devices}
        for dev_id, new_serial in await _claim_migrations(devices, rows):
            d = by_id[dev_id]
            old = d.serial
            d.serial = new_serial
            await db.flush()
            res = await adb_lock.migrate_keys(old, new_serial)
            if res.migrated:
                logger.info("ADB 心跳：认领 %s → %s（hw_serial=%s），锁键%s",
                            old, new_serial, d.hw_serial,
                            "与队列一起搬走 " + "/".join(res.moved) if res.moved else "无需搬（旧键没人）")
            else:
                d.serial = old
                await db.flush()
                logger.warning("ADB 心跳：%s → %s 认领**作废**：新 serial 上已有锁或队列"
                               "（%s）——serial 与锁键必须同批搬，谁也不许先走", old, new_serial,
                               res.reason)

        processed = 0
        for d in devices:
            try:
                frame = await _one_device(d, rows, sampling=sampling)
            except Exception:  # noqa: BLE001  坏一条继续下一条：周期任务没有炸穿的理由
                logger.warning("ADB 心跳：设备 %s 本轮处理异常，继续下一台", d.serial, exc_info=True)
                # 异常也算这一台的失败：只把「重放返回了但没连上」计入退避的话，一台
                # 每轮抛异常的设备就永远躲在退避网外，每 15s 白烧一次子进程（§12 的重放风暴）。
                _register_failure(d.serial)
                continue
            d.last_state = frame
            processed += 1
        await db.commit()
        return processed


async def _one_device(d: AdbDevice, rows: dict[str, DeviceRow], *,
                      sampling: bool) -> dict[str, Any]:
    """一台设备的一轮（步 3→6）：返回要落进 `last_state` 的帧。

    退避的计数与复位都住在这一处（§6 步 6「**同一设备**连续失败计数…成功即复位」）——
    不在 `heartbeat_once` 里做「本轮有任一台成功就整表清零」：那样一台在线设备会把 29 台
    连不上的设备的退避一起抹掉，正是 §12 点名的「30 台全离线 → 一轮 30 次 connect」风暴。
    """
    prev = d.last_state or {}
    prev_online = bool(prev.get("online"))
    row = rows.get(d.serial)
    st = classify_state(row.raw_state if row is not None else None)

    # 步 3：只有「上一轮在、这一轮不在或掉 offline」才付一次单台探活。
    if _is_suspicious(prev_online, st):
        st = parse_get_state(await adb_get_state(d.serial))
        if st.online:
            # 探活证明这是枚举与推送流的**瞬时错位**：设备其实好好连着，是本帧清单缺了它。
            row = row or DeviceRow(serial=d.serial, raw_state=st.raw_state or "device")
    online = st.online

    # 步 4：确认缺席（清单里没有它）且是无线通路 ⇒ 重放（§2.4：server 不持久化远程清单）。
    if not online and row is None:
        if d.transport in _REPLAY_TRANSPORTS:
            if _failure_cooling(d.serial):
                st = _annotated(st, "重放退避中（连续失败，本轮不再试）")
            else:
                ens = await ensure_transport(d.serial, d.transport, sdk=prev.get("sdk"))
                st = ens.state
                if st.online:
                    row = DeviceRow(serial=d.serial, raw_state=st.raw_state or "device")
                    online = True
                else:
                    n = _register_failure(d.serial)
                    if ens.connect_error:
                        # 覆盖而不是补空：`get-state` 只会说 `not found`，而 connect_error 是
                        # 端口拒绝/DNS 解析失败那种**能照着修**的原话（§2.3 要的就是这句）。
                        # wireless_tls 重放失败后取新端口是 D406 refresh-addr 的职责：心跳
                        # 没有可写端点，也不许自己猜端口。
                        st = _override_error(st, ens.connect_error)
                    logger.info("ADB 心跳：%s 重放未成功（第 %s 次连续失败，退避 %ss）：%s",
                                d.serial, n, _BACKOFF_S[min(n - 1, len(_BACKOFF_S) - 1)],
                                st.last_error)
    elif online:
        _failure_count.pop(d.serial, None)
        _cooling_until.pop(d.serial, None)

    # 步 5 + 步 6：分类落帧；读数只在采样轮拉，其余轮沿用上一帧。
    if online and sampling:
        model: str | None = (await adb_getprop(d.serial, "ro.product.model")).text.strip()
        osver: str | None = (await adb_getprop(d.serial, "ro.build.version.release")).text.strip()
        battery: int | None = _parse_battery((await adb_shell(d.serial, ["dumpsys", "battery"])).text)
    else:
        # 离线帧 / 非采样轮：机型与电量保留上一帧（卡片墙灰态要的是「最后一次看到的样子」）
        model, osver, battery = prev.get("model"), prev.get("os"), prev.get("battery_level")

    sdk: int | None = prev.get("sdk")
    hw: str | None = prev.get("hw_serial") or d.hw_serial
    if online and sampling and (sdk is None or hw is None):
        # 旧口径「只在上一帧没有时读」有一次自锁：一次抖动读空 ⇒ 这台设备**永久**没有
        # hw_serial，而它是步 2 的认领身份键。改成「采样轮缺就再读」，成本被
        # SAMPLE_EVERY_ROUNDS 摊薄，身份键不再靠一次运气。
        if sdk is None:
            sdk = await _read_sdk(d.serial)
        if hw is None:
            hw = await _read_hw_serial(d.serial)
            if hw:
                # 只补空、不覆盖：列上的 hw_serial 是 §2.5/§4.1 的认领身份键，建连时读到过
                # 就不许被一次抖动读数改掉；读到 None 也留空——「这次没读到」≠「这台没有序列号」。
                d.hw_serial = hw

    frame = _state_frame(model=model or None, os_version=osver or None, online=st.online,
                         battery_level=battery, st=st, sdk=sdk, hw_serial=hw,
                         transport_id=row.transport_id if row is not None else None)
    return frame


def _annotated(st: DeviceState, text: str) -> DeviceState:
    """给一份状态补一句「本轮我们做了什么/为什么没做」，只动病历那一格。

    改 online、auth_state、raw_state 都不许：这一句是**说明**，不是新的读数——退避轮
    设备照样是离线，把它标成别的状态就是把「没试」伪装成「试了且知道结果」。
    `error_kind` 保留上一份读数里的种类（`unauthorized` 比 `connection` 更指得出修法），
    只在没有种类时兜底。

    `last_error` 则**覆盖**而不是补空。补空在这条路径上等于永远不生效：
    `parse_get_state` 对不在清单里的设备必然写一句 `error: device '<s>' not found`，
    于是「补空」永远撞在已有值上 ⇒ 卡片显示「设备不存在」，而真话是
    「连续失败 N 次，这轮我们没试」。口径与 `_override_error` 同源：**病历上
    最靠后一次动作的原话才算病历**，否则用户会照着「不存在」去查端口，而该查的是退避。
    """
    return DeviceState(auth_state=st.auth_state, raw_state=st.raw_state, online=st.online,
                       error_kind=st.error_kind or "connection", last_error=clip_error(text))


def _override_error(st: DeviceState, text: str) -> DeviceState:
    """用 adb 原话**覆盖**病历并把种类定成 `connection`：`clip_error` 顺手裁长度、空串归 None。

    与 `_annotated` 差在 `error_kind`：这里的 text 是 connect 的真失败原文
    （`cannot connect to …(10061)`），它本身就说明了种类，所以覆盖上一帧的种类；
    `_annotated` 只写「我们这轮没试」，种类仍是上一帧读数给出的那枚。
    两者都覆盖 `last_error` 的理由见 `_annotated`。
    """
    return DeviceState(auth_state=st.auth_state, raw_state=st.raw_state, online=st.online,
                       error_kind="connection", last_error=clip_error(text))


def run_heartbeat() -> int:
    """celery 任务体由 asyncio.run 桥接的同款同步入口（worker 复用）。"""
    return asyncio.run(heartbeat_once())


__all__ = ["SAMPLE_EVERY_ROUNDS", "backoff_state", "get_stream_owner", "heartbeat_once",
           "reset_warning_flags", "run_heartbeat"]
