"""ADB 设备心跳（§6.4 每 15s 入库 + D15 默认 15s）：周期任务刷新 last_state 帧。

纪律（计划 T4 点名，三条都能被测）：
- **无 adb 二进制 / 无设备 = 静默跳过本轮 + 一次性 warning 日志**（CI 形状，不炸）。
  心跳是周期任务，它不能因为「这台机器没 adb 或没设备」就在日志里持续刷错——那不是
  CI 的样子。缺位先在**首次**记一笔 warning，之后静默；什么时候好了什么时候恢复记录
  （不假设、不重置）。fake 注入点走 adb_executable()→settings.adb_path，与建连同层。
- **帧形状与建连首帧同一**（device_services._state_frame / _frame_of）：机型/系统/电量/
  在线+时间戳，D410 起再加 auth_state/raw_state/error_kind/last_error/auth_hint/sdk/hw_serial。
- **D410（§2.2/§4.2）：状态一律过 `adb_state` 的解析器，不许自己数 `\t`**。
  旧口径「出现在 `adb devices` 的 device 行就算在线」有两处说谎：
  ① 把 `unauthorized`/`authorizing`/`offline` 之外的 8 种 state（bootloader、recovery、
     Linux 的 `no permissions (...)`…）一律当离线，用户看不出「其实连着，只差点允许」；
  ② 枚举里没这台 = 直接判离线，可「not found」与「设备坏了」是两种病历（§2.3）。
  现在：枚举命中 → `classify_state(原文)`；没命中 → 补一次 `get-state` 单台探活拿原文，
  再 `parse_get_state`。`online` 由 auth_state 派生，不在这里手算。
- 在线才拉读数（机型/系统/电量）；sdk 与 hw_serial **只在上一帧没有时读**——它们对一台物理
  设备近乎不变（`ro.serialno` 恒定，SDK 只在系统升级时变），每 15s 重读会把 20 台设备的心跳
  变成每轮 100 个子进程。升级后的旧值由「测试连接/重连」端点当场重读覆盖；D411 的采样节流
  管全部读数的频率。
- 周期任务**永不向外抛**：坏一条设备继续下一条，全局兜底只 warning。
"""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import select

from app.core.db import get_sessionmaker
from app.modules.adb_test.device_services import _frame_of, _read_hw_serial, _read_sdk
from app.modules.adb_test.models import STATUS_NORMAL, AdbDevice
from app.modules.execution.adb_cli import (
    adb_devices,
    adb_executable,
    adb_get_state,
    adb_getprop,
    adb_shell,
)
from app.modules.execution.adb_state import classify_state, parse_devices, parse_get_state

logger = logging.getLogger("testpilot")

_warned_missing_adb = False
_warned_no_devices = False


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
    """测试夹具用：把「已 warning」旗标拨回初值（同进程多次跑心跳互不污染）。"""
    global _warned_missing_adb, _warned_no_devices
    _warned_missing_adb = False
    _warned_no_devices = False


async def _enumeration() -> tuple[dict[str, str] | None, str | None]:
    """`adb devices` → `({serial: 原文 state}, None)`；读不到 = `(None, 人话原因)`。

    「读不到宿主枚举」与「枚举里没这台」必须是两个形状：前者整轮跳过、库里保持上一帧
    （宿主的 adb 挂了不代表 20 台设备同时坏了），后者才是这台设备的离线证据。
    原因文本由调用方**一次性**打（周期任务不许每 15s 刷同一条 warning）。
    """
    r = await adb_devices()
    if not r.ok:
        return None, f"adb devices 非 0（rc={r.rc} {r.error}）"
    out: dict[str, str] = {}
    for serial, raw in parse_devices(r.text):
        # 同 serial 出现两次（同一物理机同时有 USB 与网络 transport）留第一条：
        # 两行只差 transport_id，而 `devices` 短格式不给它——D403 的 `adb_devices_detailed`
        # 按 -l 的 transport_id 逐条建模后，这里才会变成「一台设备多条 transport」。
        out.setdefault(serial, raw)
    return out, None


async def heartbeat_once() -> int:
    """跑一轮心跳，返回本次处理的设备数（仅状态断言用；任务体不发异常）。

    任一步失败都不向外抛——它是周期任务，抛了也只会让 beat 下一轮再叫一次。
    缺位警告是「一次性」：消失时记一笔，恢复后旗标复位，再断再记（不假设幂等）。
    """
    global _warned_missing_adb, _warned_no_devices
    try:
        adb_executable()
        _warned_missing_adb = False  # adb 回来了，下次再缺位要重新提醒
    except RuntimeError as e:
        if not _warned_missing_adb:
            logger.warning("ADB 心跳跳过本轮：%s（首次提醒，之后静默直到 adb 可用）", e)
            _warned_missing_adb = True
        return 0

    try:
        states, why = await _enumeration()
    except Exception:  # noqa: BLE001  二进制层理念上不抛，但心跳不能因此炸
        logger.warning("ADB 心跳跳过本轮：adb devices 读取异常", exc_info=True)
        return 0
    if states is None:
        if not _warned_missing_adb:
            logger.warning("ADB 心跳跳过本轮：%s（首次提醒，之后静默直到读取恢复）", why)
            _warned_missing_adb = True
        return 0

    async with get_sessionmaker()() as db:
        devices = (await db.execute(select(AdbDevice).where(
            AdbDevice.status == STATUS_NORMAL, AdbDevice.enabled == 1))).scalars().all()
        if not devices:
            if not _warned_no_devices:
                logger.info("ADB 心跳：当前无启用的设备，跳过本轮（首次提醒）")
                _warned_no_devices = True
            return 0
        _warned_no_devices = False

        processed = 0
        for d in devices:
            prev = d.last_state or {}
            raw = states.get(d.serial)
            if raw is None:
                # 枚举里没这台：补一次单台探活拿**原文**再归类。fake 与真机同源给
                # `error: device '<s>' not found` → parse_get_state 归 offline/connection，
                # 于是「没在建连表里」走重放而不是被判成设备坏了（§2.3）。
                st = parse_get_state(await adb_get_state(d.serial))
            else:
                st = classify_state(raw)
            if st.online:
                # 标注 str | None：离线分支要从上一帧取这两个，而上一帧**可能没有**这两个键
                # （老帧只有 model/os）。不标注的话 mypy 把在线分支的 .strip() 当声明类型，
                # 于是「取不到就是 None」这一格报成类型不符。
                model: str | None = (await adb_getprop(d.serial, "ro.product.model")).text.strip()
                osver: str | None = (await adb_getprop(d.serial, "ro.build.version.release")).text.strip()
                battery = _parse_battery((await adb_shell(d.serial, ["dumpsys", "battery"])).text)
            else:
                # 离线帧：机型/电量保留最后一帧（卡片墙灰态要的是「最后一次看到的样子」）
                model = prev.get("model")
                osver = prev.get("os")
                battery = prev.get("battery_level")
            sdk = prev.get("sdk")
            hw = prev.get("hw_serial") or d.hw_serial
            if st.online and sdk is None:
                sdk = await _read_sdk(d.serial)
            if st.online and hw is None:
                hw = await _read_hw_serial(d.serial)
                if hw:
                    # 只补空、不覆盖：列上的 hw_serial 是 §2.5 的认领身份键，建连时读到过就不许
                    # 被一次抖动读数改掉；读到 None 也留空——「这次没读到」≠「这台没有序列号」。
                    d.hw_serial = hw
            d.last_state = _frame_of(model or None, osver or None, st,
                                     battery_level=battery, sdk=sdk, hw_serial=hw)
            processed += 1
        await db.commit()
        return processed


def run_heartbeat() -> int:
    """celery 任务体由 asyncio.run 桥接的同款同步入口（worker 复用）。"""
    return asyncio.run(heartbeat_once())
