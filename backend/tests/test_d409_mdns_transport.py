"""D409 发现寻址（计划 §4.1/§4.3）：`wireless_mdns` 存实例名 + 「同一台」的两判据冲突门。

计划 §11 的测试归属表把两件事点名放在本文件：

1. `wireless_mdns` 建档**存 dns-sd 实例名**，`connect` 收到的是实例名而非 `ip:port`；
   `mdns check` 不通 → 422，**不静默降级**成 tcpip。
2. §4.3 的冲突检测「按 `hw_serial` **且**按字面两判据各一例」。

第 2 条为什么必须两判据各一例，而不是一条：serial 字面会漂（§2.5 无线端口每次重启即变），
只看字面会放同一台物理设备过、在项目里堆出第二行，**两行去抢同一枚按 serial 命名的执行锁**
（`adb_lock.py` 的键就是 serial）——抢锁是真故障。但反过来只看 hw_serial 也不行：
`ro.serialno` 读不到时 adb 打的是占位原文 `????????????`，两台都读不到的机器硬件键
一模一样，照它判等第二台永远建不了档。所以两条判据 + 一条**占位读数不参与比对**，
三条缺一不可，本文件三条各有一腿。

形状上的三条纪律：

- **假 adb 的硬件键按 serial 派生**（`FAKE` + sha1 前 8 位），所以「两台设备」在假机上
  天然有两个身份键。要让 A′ 的硬件键等于 A 的，必须**显式**把 `ro.serialno` 钉成
  `_hw(A.serial)` —— 期望值一律重算而不抄字面量，哈希一改抄的字面量就悄悄过期。
- **每腿起断言前 `clear_calls()`**：假 adb 的调用留痕是按夹具文件累积的，不清就会把
  上一条断言的 connect 算进「这条没发 connect」的分母（反之「发了 connect」也可能只是
  上一条留下的）。阴性断言配阳性对照是同一条红线的两面。
- **同主机 ≠ 同设备**：两判据都不命中时**不许**拦。两台真机走同一个 NAT、或一台机器同时
  开着网络 adb 与无线调试，主机名就撞了；按主机名拦会把第二台真设备挡在门外。
  §7 里"同主机"是发现层的一个**提示字段**（`likely_same_host`），不是冲突判据。
"""
from __future__ import annotations

import hashlib
import json
import os

import pytest
from httpx import AsyncClient

from app.core.config import get_settings


def _hw(serial: str) -> str:
    """假 adb 的 `ro.serialno`：按 serial 派生，与 fake_adb._hw_serial_of 同式**重算**。"""
    return "FAKE" + hashlib.sha1(serial.encode("utf-8")).hexdigest()[:8].upper()


# adb 读不到序列号时打的占位原文（§2.5）。**12 个问号**，不是随手敲的一串：
# 判据里排除的就是这一串字面量，改长度而这里没改，阴性腿立刻变成假绿。
_HW_PLACEHOLDER = "?" * 12


@pytest.fixture()
def fake_adb():
    """假 adb：默认**空清单**，每条腿自己摆；锁总线换 fakeredis，闸门缓存每条腿清一次。

    与 test_d403_discover 那枚夹具同形（建档腿与发现腿共用同一套起点口径）：
    - 空清单：起点必须是「一台都没有」，否则「建了档」到底是产品自己连上的还是夹具送的分不清；
    - `s.adb_path` 指过去 + `FAKE_ADB_STATE` 环境变量：产品侧只认这两样；
    - `reset_cache()`：`adb_probe` 那份「本机 PT 版本 + mDNS 可用性」的 TTL 缓存有 90s，
      比一条腿长；每条腿换的是**另一个假 adb 二进制**，留着上一轮读数就是拿别人的健康度
      判今天的闸门（mDNS 那两腿尤其依赖这一点）。
    """
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.set_state({"devices": []})
    s = get_settings()
    saved = (s.adb_path, s.adb_server_host, s.adb_server_port)
    s.adb_path = str(mgr.adb())
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.eventbus import init_bus
    from app.modules.execution.adb_probe import reset_cache

    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    reset_cache()
    try:
        yield mgr
    finally:
        mgr.kill_streams()
        reset_cache()
        os.environ.pop("FAKE_ADB_STATE", None)
        s.adb_path, s.adb_server_host, s.adb_server_port = saved


async def _setup(client: AsyncClient, make_user, tag: str) -> tuple[object, dict, str]:
    boss, hb = await make_user("d409boss" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "d409p" + tag},
                             headers=hb)).json()["id"]
    return boss, hb, pid


async def _mk(client: AsyncClient, h: dict, pid: str, name: str, serial: str,
              **kw) -> dict:
    """建档并断言 201（正向腿共用；失败时把响应原文带进断言消息，别只给个 4xx）。"""
    body = {"project_id": pid, "name": name, "serial": serial}
    body.update(kw)
    r = await client.post("/api/v1/adb-devices", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _try_mk(client: AsyncClient, h: dict, pid: str, name: str, serial: str,
                  **kw) -> tuple[int, dict]:
    body = {"project_id": pid, "name": name, "serial": serial}
    body.update(kw)
    r = await client.post("/api/v1/adb-devices", json=body, headers=h)
    return r.status_code, r.json()


def _online(*serials: str, **extra) -> dict:
    """「这几台此刻有 transport」的状态文件（get-state 从 devices 派生，不另摆一套真相）。"""
    return dict({"devices": [{"serial": s, "state": "device"} for s in serials]}, **extra)


def _verbs(mgr) -> list[str]:
    return [c["cmd"] for c in mgr.calls()]


def _argv_of(mgr, cmd: str) -> list[list[str]]:
    return [c["argv"] for c in mgr.calls() if c["cmd"] == cmd]


# ── ① §4.3 两判据：先硬件键，后字面 ——————————————————————————————————

async def test_drifted_serial_is_caught_by_hw_serial_not_literal(client, make_user,
                                                                 fake_adb) -> None:
    """§4.3 主判据：serial 字面全新、硬件键相同 → 409 `matched_by="hw_serial"`。

    A 用无线调试（存地址）建在 `:40001`，设备重启后端口漂到 `:40003`。字面判据放它过
    （这正是 §2.5 的漂移），**只有硬件键能把它认领回 A**。断言里同时钉
    `device_id == A.id`：§4.3 要的是「前端能给一个『改已有的』入口」，只报「重复」不给
    id 等于让人重新找一遍那台设备在哪。
    """
    _, h, pid = await _setup(client, make_user, "HW")
    fake_adb.set_state(_online("192.168.1.60:40001", "192.168.1.60:40003",
                              getprops={"ro.build.version.sdk": "34"}))
    a = await _mk(client, h, pid, "漂移机 A", "192.168.1.60:40001", transport="wireless_tls")
    assert a["hw_serial"] == _hw("192.168.1.60:40001")

    fake_adb.set_state(_online("192.168.1.60:40001", "192.168.1.60:40003",
                              getprops={"ro.build.version.sdk": "34",
                                        "ro.serialno": _hw("192.168.1.60:40001")}))
    code, body = await _try_mk(client, h, pid, "漂移机 A 新端口", "192.168.1.60:40003",
                               transport="wireless_tls")
    assert code == 409, body
    assert body["code"] == "conflict", body
    det = body["details"]
    assert det["matched_by"] == "hw_serial", det
    assert det["device_id"] == a["id"], det
    assert det["device_name"] == "漂移机 A" and det["serial"] == "192.168.1.60:40001", det
    assert det["recycled"] is False, det
    # 「我这明明是_new_端口」这句疑问的答案必须在**消息**里，不能只埋在 details：
    # 前端原样弹这句话时，人看得懂的判据才是那句话。
    assert "硬件序列号相同" in body["message"], body


async def test_conflict_after_verify_disconnects_the_transport_we_built(
        client, make_user, fake_adb) -> None:
    """权威一遍命中后必须撤掉**刚建好**的 transport——而且 tcpip 这条最常见通路也要撤。

    撤销的判据是「这一趟真发过 connect」（ensure 实发的动词表），不是通路的静态建连表：
    `adb_connect.VERBS["tcpip"]` 是 `(connect, get_state)`，**里面没有 disconnect**。
    拿它当"该不该撤销"的准绳，恰好让最常见的通路漏掉清理——留一条没人认领的活 transport
    （§2.4：半开/无主连接是最难查的脏状态）。而 disconnect 对 tcpip 是正当撤销：
    tcpip 自己的 `reconnect_via` 就是 `disconnect_connect`。唯一发不得的是 USB，
    而 USB 的 verbs 里根本没有 connect，用「发没发过 connect」判它自动不会发。

    `disconnect_drops` 是假 adb 建模「disconnect 真的把这条远程 transport 拆掉」的开关
    （默认不开，因为真机 USB 序列号 disconnect 不掉）——本腿量的是拆没拆，所以要开它。
    """
    _, h, pid = await _setup(client, make_user, "GC")
    fake_adb.set_state(_online("192.168.1.61:5555", "192.168.1.61:5556",
                              getprops={"ro.build.version.sdk": "34",
                                        "ro.serialno": _hw("192.168.1.61:5555")}))
    await _mk(client, h, pid, "清理机", "192.168.1.61:5555")

    fake_adb.set_state({"devices": [{"serial": "192.168.1.61:5555", "state": "device"},
                                    {"serial": "192.168.1.61:5556", "state": "device"}],
                        "getprops": {"ro.build.version.sdk": "34",
                                     "ro.serialno": _hw("192.168.1.61:5555")},
                        "disconnect_drops": True})
    fake_adb.clear_calls()
    code, body = await _try_mk(client, h, pid, "清理机 新端口", "192.168.1.61:5556")
    assert code == 409, body
    assert body["details"]["matched_by"] == "hw_serial", body

    calls = fake_adb.calls()
    kinds = [c["cmd"] for c in calls]
    # 阳性对照：先证明这一趟**确实**为这台发过 connect，否则下一条「拆掉了」的
    # 「拆」字毫无分量（没建过自然不用拆，那种绿是计数器的绿）。
    assert _argv_of(fake_adb, "connect") == [["connect", "192.168.1.61:5556"]], calls
    assert kinds.count("connect") == 1, kinds
    assert _argv_of(fake_adb, "disconnect") == [["disconnect", "192.168.1.61:5556"]], calls

    from sqlalchemy import text

    from app.core.db import get_sessionmaker

    async with get_sessionmaker()() as s:
        rows = (await s.execute(text(
            "SELECT serial FROM adb_device WHERE project_id = :p ORDER BY serial"),
            {"p": pid})).all()
    assert [r[0] for r in rows] == ["192.168.1.61:5555"], "冲突项一行都不许落库"
    # 清理真的生效了：假设备清单里那条 transport 已被拆掉（读盘，不碰夹具私有属性）。
    after = json.loads(fake_adb.state_path.read_text(encoding="utf-8"))
    assert [d["serial"] for d in after["devices"]] == ["192.168.1.61:5555"], \
        "无主 transport 留在了机器上"


async def test_same_batch_transport_is_untouched_when_only_serial_shares_host(
        client, make_user, fake_adb) -> None:
    """冲突的**反方向**：字面不同、硬件键也不同 → 两行都要建得了（同主机不算冲突）。

    没有这条，前面每一条 409 都只是「实现见地址就拦」的证据。两台设备走同一个 NAT、
    或一台机器同时开着网络 adb 与无线调试，主机名相同而硬件键必然不同——那是两台设备。
    """
    _, h, pid = await _setup(client, make_user, "HOST")
    fake_adb.set_state(_online("192.168.1.62:5555", "192.168.1.62:5556",
                              getprops={"ro.build.version.sdk": "34"}))
    one = await _mk(client, h, pid, "同主机甲", "192.168.1.62:5555")
    two = await _mk(client, h, pid, "同主机乙", "192.168.1.62:5556")
    assert one["hw_serial"] != two["hw_serial"]
    assert one["id"] != two["id"]


async def test_literal_serial_conflict_short_circuits_before_connect(
        client, make_user, fake_adb) -> None:
    """字面判据的一例：同 serial 再来一次 → 409 `matched_by="serial"`，且**一次 connect 都不发**。

    前置那遍廉价查重的职责就是「别为一台重复设备白等一次 connect」（默认超时 10s）。
    它命中时给不出硬件键（还没连，拿不到 ro.serialno），所以 matched_by 只能是 serial——
    这不是精度不够，是**如实**：这一趟确实只凭字面判的。
    """
    _, h, pid = await _setup(client, make_user, "LIT")
    fake_adb.set_state(_online("192.168.1.63:5555", getprops={"ro.build.version.sdk": "34"}))
    a = await _mk(client, h, pid, "字面机", "192.168.1.63:5555")

    fake_adb.clear_calls()
    # 名字换一个：撞名会先命中「设备名已存在」那枚 409，两条 409 混在一起就等于没测。
    code, body = await _try_mk(client, h, pid, "字面机 二号", "192.168.1.63:5555")
    assert code == 409, body
    assert body["code"] == "conflict", body
    # 消息必须是「这台设备已经登记过」而不是「设备名已存在」：同为 409 conflict，
    # 只有文案能区分是**哪把尺子**量的（details.matched_by 也钉，但它是给程序读的）。
    assert "已经登记过" in body["message"], body
    det = body["details"]
    assert det["matched_by"] == "serial", det
    assert det["device_id"] == a["id"], det
    assert "连接地址一字不差" in body["message"], body
    assert fake_adb.calls() == [], "字面命中不该发任何 adb 子进程：" + repr(fake_adb.calls())


async def test_recycled_row_still_occupies_the_identity(client, make_user,
                                                        fake_adb) -> None:
    """回收站行照样占身份：409 且 `recycled=true`，让人先恢复而不是再建一台抢锁。"""
    _, h, pid = await _setup(client, make_user, "RCY")
    fake_adb.set_state(_online("192.168.1.64:5555", getprops={"ro.build.version.sdk": "34"}))
    a = await _mk(client, h, pid, "回收机", "192.168.1.64:5555")
    r = await client.post("/api/v1/adb-devices/" + a["id"] + "/delete",
                          json={"project_id": pid, "device_id": a["id"]}, headers=h)
    assert r.status_code == 200, r.text

    code, body = await _try_mk(client, h, pid, "回收机 重登记", "192.168.1.64:5555")
    assert code == 409, body
    assert body["details"]["recycled"] is True, body
    assert body["details"]["device_id"] == a["id"], body
    assert "回收站" in body["message"], body


async def test_placeholder_hw_serial_is_not_an_identity(client, make_user,
                                                        fake_adb) -> None:
    """两台都读不出 `ro.serialno` 时必须**判不出**同一台——占位原文不参与比对。

    `????????????` 是 adb 拿不到序列号时打的原话（§2.5），不是某台设备的身份。照它判等，
    第二台读不出序列号的真设备永远建不了档，而这正是本检测要防止的
    「把不同的东西当成同一个」。

    结尾那步是**阳性对照**（同命名空间）：拿第一台**已经落库**的 serial 字面再建一次，
    必须照样 409。少了它，这一串 `?` 造成的放行与「查重代码整段没跑」在盘上是同一个形状。
    """
    _, h, pid = await _setup(client, make_user, "PH")
    fake_adb.set_state(_online("192.168.1.65:30001", "192.168.1.65:30002",
                              getprops={"ro.build.version.sdk": "34",
                                        "ro.serialno": _HW_PLACEHOLDER}))
    one = await _mk(client, h, pid, "读不出甲", "192.168.1.65:30001")
    two = await _mk(client, h, pid, "读不出乙", "192.168.1.65:30002")
    assert one["hw_serial"] == _HW_PLACEHOLDER and two["hw_serial"] == _HW_PLACEHOLDER
    assert one["id"] != two["id"]

    code, body = await _try_mk(client, h, pid, "读不出甲 又一遍", "192.168.1.65:30001")
    assert code == 409, body
    assert body["details"]["matched_by"] == "serial", body


# ── ② §4.1 静态读侧：三处"同一台"的口径不许分叉 ——————————————————————

def test_identity_rule_is_one_function_two_rules_and_placeholder_blind():
    """`_same_device` 的三条规则钉在**唯一实现**上（发现层与建档共用同一个函数）。

    为什么要单独钉函数而不是只钉 HTTP 行为：§7 的「已登记」与 §4.3 的「冲突」是同一个问题的
    两张脸，两边各写一份判据必然长歪（这套码里吃过三次）。函数级腿负责把
    「哪条优先、什么不算身份」这几点钉死，HTTP 腿负责证明它们真被接上了。
    """
    from app.modules.adb_test.device_services import _hw_identity, _same_device

    # 两判顺序：硬件键优先（决定 409 details 给人看哪一句）。
    assert _same_device("1.1.1.1:40003", "ABC", "1.1.1.1:40001", "ABC") == "hw_serial"
    # 硬件键缺失（从没读过）→ 只剩字面这一条。
    assert _same_device("1.1.1.1:5555", None, "1.1.1.1:5555", None) == "serial"
    assert _same_device("1.1.1.1:5555", None, "1.1.1.1:5556", None) is None
    # 占位读数不是身份：两台都读不出的机器判不出同一台。
    assert _same_device("1.1.1.1:5555", _HW_PLACEHOLDER,
                        "1.1.1.1:5556", _HW_PLACEHOLDER) is None
    assert _hw_identity(_HW_PLACEHOLDER) is None and _hw_identity("  ") is None
    # 同字面不同硬件键**照样**冲突：一台机器上不可能有两个 transport 共用同一个 `-s` 目标，
    # 「硬件键不一样」不是放行理由（设备被换过、或库里两行同址）。
    assert _same_device("1.1.1.1:5555", "AAA", "1.1.1.1:5555", "BBB") == "serial"
    # 阴性对照：同主机不同端口且各自有身份键 → 两台设备。
    assert _same_device("1.1.1.1:5555", "AAA", "1.1.1.1:5556", "BBB") is None


# ── ③ §4.1 wireless_mdns：存实例名、连实例名、探不通不降级 ——————————————

_MDNS_INSTANCE = "Pixel-7-_adb-tls-connect._tcp._local."


async def test_wireless_mdns_stores_instance_name(client, make_user, fake_adb) -> None:
    """§4.1：`wireless_mdns` 的 serial 取值域是 **dns-sd 实例名**，不是 `ip:port`。

    这不是"另一种写法"而是端口漂移的官方解：`socket_spec.cpp` 认实例名并在重连时跟随地址，
    存死 `ip:port` 每次设备重启都要人工刷新。所以库里那一列存什么，决定了这台设备
    三个月后还能不能用。
    """
    _, h, pid = await _setup(client, make_user, "MD1")
    fake_adb.set_state(_online(_MDNS_INSTANCE,
                              mdns={"check_ok": True,
                                    "services": [{"service": "_adb-tls-connect._tcp",
                                                  "instance": _MDNS_INSTANCE,
                                                  "host": "192.168.1.70",
                                                  "port": 42611}]},
                              getprops={"ro.build.version.sdk": "34"}))
    fake_adb.clear_calls()
    d = await _mk(client, h, pid, "自动发现机", _MDNS_INSTANCE, transport="wireless_mdns")

    assert d["serial"] == _MDNS_INSTANCE
    assert ":" not in d["serial"], "存成 ip:port 就等于回到会漂的那条老路"
    assert d["hw_serial"] == _hw(_MDNS_INSTANCE)
    assert d["connect_type"] == "wifi", "D410-a：connect_type 一列两义，本卡不碰它"
    # connect 收到的是实例名（不是解析后的 host:port）：跟随地址这件事交给 adb 自己做。
    assert _argv_of(fake_adb, "connect") == [["connect", _MDNS_INSTANCE]], fake_adb.calls()


async def test_wireless_mdns_refuses_when_probe_says_unavailable(client, make_user,
                                                                 fake_adb) -> None:
    """`mdns check` 不通 → 422 且**不静默降级**成别的通路。

    容器 NAT / 云 VPC 下组播全瞎是静态版本号判不出来的（§2.9），只能运行时探活。
    降级成 tcpip 看着"更可用"，实际是把一台连不上的设备写进库、并把「请改用无线调试
    （存地址）」这句该由界面说的话吞掉。
    """
    _, h, pid = await _setup(client, make_user, "MD2")
    fake_adb.set_state(_online(_MDNS_INSTANCE, mdns={"check_ok": False, "services": []},
                              getprops={"ro.build.version.sdk": "34"}))
    fake_adb.clear_calls()
    code, body = await _try_mk(client, h, pid, "组播瞎机", _MDNS_INSTANCE,
                               transport="wireless_mdns")
    assert code == 422, body
    assert body["code"] == "connect_failed", body
    assert body["details"]["gate"] == "mdns_unavailable", body
    assert "无线调试（存地址）" in body["message"], body
    # 一个动词都不发：闸门在宿主侧，设备连不上照样读得到，那是当场可修的运维问题。
    assert fake_adb.calls() == [] or \
        set(c["cmd"] for c in fake_adb.calls()) <= {"version", "mdns"}, fake_adb.calls()


async def test_mdns_gate_uses_runtime_probe_not_sdk(client, make_user, fake_adb) -> None:
    """§5 矩阵：`wireless_mdns` 那一格**不看版本号**——读数只来自 `mdns check`。

    阳性对照方向与上一腿相反：同一台设备、同一个低 SDK 读数，只要 `mdns check` 通就放行。
    如果实现按 §5 版本表那一段的直觉去加一道 SDK 闸门，这条会红。
    """
    _, h, pid = await _setup(client, make_user, "MD3")
    fake_adb.set_state(_online(_MDNS_INSTANCE,
                              mdns={"check_ok": True,
                                    "services": [{"service": "_adb._tcp",
                                                  "instance": _MDNS_INSTANCE,
                                                  "host": "192.168.1.71", "port": 5555}]},
                              getprops={"ro.build.version.sdk": "28"}))
    d = await _mk(client, h, pid, "低版本但能发现", _MDNS_INSTANCE, transport="wireless_mdns")
    assert d["transport"] == "wireless_mdns"
    assert d["last_state"]["sdk"] == 28, "读数照常入库，闸门不消费它"


async def test_mdns_unprobed_this_round_is_its_own_message(client, make_user,
                                                           fake_adb) -> None:
    """`mdns check` **超时** = 未知（None），不是"不可用"（False）：两句话必须分开。

    判成不可用会让运维去装 platform-tools，而真凶是组播拥塞/防火墙。假 adb 没有
    「让 mdns check 卡住」的开关，所以这一格只能在纯决策层钉（`connect_plan`），
    与 test_d410_connect_plan 的三态腿同口径：这里钉的是「None 落到 gate=mdns_unprobed」，
    那里钉的是「超时 → None」。两层各自钉自己那一格，合起来才是那句话。
    """
    from app.modules.execution.adb_connect import connect_plan

    gated = connect_plan("wireless_mdns", _MDNS_INSTANCE, None, pt_gte_30=True, mdns_ok=None)
    assert gated.ok is False and gated.gate == "mdns_unprobed", gated
    assert "自检" in (gated.reason or ""), gated
    assert connect_plan("wireless_mdns", _MDNS_INSTANCE, None, pt_gte_30=True,
                        mdns_ok=False).gate == "mdns_unavailable"
    assert connect_plan("wireless_mdns", _MDNS_INSTANCE, None, pt_gte_30=True,
                        mdns_ok=True).ok is True
    # 阴性对照：这条通路压根不看 sdk——给一个必被判死的低读数也照样 ok。
    assert connect_plan("wireless_mdns", _MDNS_INSTANCE, 22, pt_gte_30=True,
                        mdns_ok=True).ok is True
    # 阳性对照（同命名空间）：隔壁那格 wireless_tls 就**必须**看版本，
    # 否则上面那句"这条通路不看版本"只是尺子瞎了。
    assert connect_plan("wireless_tls", "192.168.1.72:40001", 22, pt_gte_30=True,
                        mdns_ok=True).gate == "device_sdk_unsupported"


async def test_import_path_uses_the_same_identity_rule(client, make_user,
                                                       fake_adb) -> None:
    """§4.3 说 `create` / `import` / `pair` 三个写入口同一套检测——这里钉 import 那一格。

    钉由而不是钉相似：import 走的是 `create_device_row` 同一个函数，所以两判据在批量入口
    里**构造上**不可能与单条入口分叉。这一腿证明的是接线没断（发现层报「未登记」、
    入库却 409 时，人看到的是自相矛盾的两句话）。
    """
    from app.modules.adb_test.device_services import _same_device

    _, h, pid = await _setup(client, make_user, "IMP")
    fake_adb.set_state(_online("192.168.1.66:5555", getprops={"ro.build.version.sdk": "34"}))
    a = await _mk(client, h, pid, "批量共用机", "192.168.1.66:5555")

    r = await client.post("/api/v1/adb-devices/import", json={
        "project_id": pid,
        "items": [{"serial": "192.168.1.66:5555", "transport": "tcpip"}]}, headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] == 0 and body["failed"] == 1, body
    one = body["results"][0]
    assert one["ok"] is False and one["error_code"] == "conflict", one
    assert one["error_details"]["device_id"] == a["id"], one
    # 判据本身来自同一个函数，不是这里另写一遍：
    assert _same_device(one["serial"], None, a["serial"], a["hw_serial"]) == "serial"
