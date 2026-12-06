"""主机侧 ADB 读数的**唯一**探活构造点（D410 / 计划 §5 的「两道闸门」里主机那一侧）。

为什么要有这个文件：`connect_plan(transport, serial, sdk, pt_gte_30=…, mdns_ok=…)` 是纯决策
函数（它不发子进程，所以能零 mock 逐格断言）。但总得有人去把这两枚三态读数**取回来**。
如果每个调用点自己 `await adb_mdns_check()` 再自己判 rc，就会出现：

- 自检页说「mDNS 可用」、建档却说「mDNS 不可用」（两处对 timed_out 的归一不同）；
- 一台设备建档时顺手探一次 mDNS，30 台设备心跳一轮发 30 次组播探活。

所以这里给一个函数 + 一个短 TTL 缓存：**同一次动作里的多个计划共享同一份读数**，
超时归一成 `None`（未知）而不是 `False`（不可用）——把「没答上来」判成「坏了」会指挥运维
去重装 platform-tools（`platform_services` 里同样的话已经说过一次，两处手抄迟早漂移）。

三态口径（与 D401 自检页逐字一致）：
  rc==0 → True｜超时 → None｜明确失败 → False｜adb 缺位/起不来 → None

缓存只在「探到确定结论」时写：`None` 不缓存，下一位调用方值得再探一次。
"""
from __future__ import annotations

import time
from dataclasses import dataclass

from app.modules.execution.adb_cli import adb_mdns_check, adb_version
from app.shared.adb_flavor import parse_adb_version

# 一次探活的时间成本（本机实测 version 瞬时、mdns check 毫秒级）不是重点，重点是**重复**：
# 设备建档、心跳、自检页都可能在同一段时间里要同一份读数。90s 比心跳周期（15s）宽、
# 比人的排错动作窄——「刚插好 USB 网卡再试一次」不该还要等两分钟。
_DEFAULT_TTL_S = 90.0

_VERSION_TIMEOUT_S = 5.0
_MDNS_TIMEOUT_S = 8.0


@dataclass(frozen=True)
class HostReadings:
    """主机侧闸门读数。三态：None = 没读到，**不是** False。

    `pt_gte_37` 是 D415 排错抽屉加的第二枚**能力**读数（§2.8 PT 37.0.0 的 adb Wi-Fi 2.0）。
    它**不是闸门**——没有任何一格 connect_plan 因它而放行或拒绝，所以：
    - `adb_ensure.resolve_readings()` 不填它（那条路只补闸门，填了反而暗示它是门）；
    - 它的来源与 `pt_gte_30` 同一次 `adb version` 解析，**不多发一次子进程**。
    放在同一份缓存里正是为了这个：一次 version、多处共用，且各读数的时间戳天然同代。
    """

    pt_gte_30: bool | None
    mdns_ok: bool | None
    pt_gte_37: bool | None = None


_cache: tuple[HostReadings, float] | None = None


def reset_cache() -> None:
    """测试夹具用：拨回空缓存（同进程多测互不串读数的唯一方式）。"""
    global _cache
    _cache = None


def cached_readings(*, ttl_s: float = _DEFAULT_TTL_S) -> HostReadings | None:
    """**只看缓存，绝不探活**（D415 排错抽屉的成本闸）。None = 这一代读数过期或还没有。

    为什么要有这一枚而不是让调用方直接 `await host_readings()`：后者在缓存冷的时候**会**
    起子进程（version 5s + mdns check 8s）。排错抽屉打开一屏信息不该付这 13s，而"默认不探"
    这句话只有在这个函数上才是真的——否则注释写的是不探、代码走的是必探。
    拿不到读数的正确处置是按未知渲染（说「先去自检页跑一次」），不是猜一个。

    TTL 在这里**照样判**：缓存只在写入时写过，没人读它就没人清理，若这里不看时间戳，
    一次自检留下的读数会永远算「新鲜」——那比不缓存更糟（界面长期显示一台早已换掉的机器的
    版本号，还说自己是读数）。过期就返回 None，让调用方去说「读数过期了，点一下重新检测」。
    """
    if _cache is None:
        return None
    readings, at = _cache
    return readings if time.monotonic() - at < ttl_s else None


def _mdns_verdict(res) -> bool | None:
    """rc=0 → 可用；超时 → 未知；其它失败 → 不可用。超时不许判成不可用（见模块 docstring）。"""
    if res.ok:
        return True
    return None if res.timed_out else False


async def host_readings(*, ttl_s: float = _DEFAULT_TTL_S,
                        fresh: bool = False) -> HostReadings:
    """取主机侧闸门读数（带 TTL 缓存）。`fresh=True` 强制重探（自检页点「重新检测」用）。"""
    global _cache
    now = time.monotonic()
    if not fresh and _cache is not None and now - _cache[1] < ttl_s:
        return _cache[0]

    try:
        ver = await adb_version(timeout=_VERSION_TIMEOUT_S)
        parsed = parse_adb_version(ver.text)
        pt30 = parsed.pt_gte_30
        # 同一次 version 解析顺手取第二枚（§2.8 PT 37.0.0）：多一枚读数的成本是 0 次子进程。
        # 派生方式与自检页 `platform_services` 逐字相同（`pt_gte(37)`），两处不会漂。
        pt37 = parsed.pt_gte(37)
    except Exception:  # noqa: BLE001  adb 缺位/起不来在这条路上是「读不出」，不是「太老」
        pt30 = None
        pt37 = None

    try:
        mdns_ok = _mdns_verdict(await adb_mdns_check(timeout=_MDNS_TIMEOUT_S))
    except Exception:  # noqa: BLE001  同上：探不到就是未知，闸门按未知处理（说「先跑自检」）
        mdns_ok = None

    out = HostReadings(pt_gte_30=pt30, mdns_ok=mdns_ok, pt_gte_37=pt37)
    if pt30 is not None and mdns_ok is not None:
        # 含未知就不缓存：缓存一个「不知道」会让后面 90s 全按不知道走。
        # 条件里不必再问 pt37：它与 pt30 出自同一次解析，pt30 有值它必有值（不会缓存出
        # 「闸门已知、能力未知」的半吊子世代）。
        _cache = (out, now)
    return out


__all__ = ["HostReadings", "cached_readings", "host_readings", "reset_cache"]
