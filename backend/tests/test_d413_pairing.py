"""D413：无线调试「配对」建档 + 「刷新地址」端口漂移救星（计划 §7 第 528/529 行，§10 配对那一行）。

这轮钉住四件文档里承诺、但只有测试能证明的事：

1. **pair ≠ connect，且顺序可见**。`adb pair` 吃的是设备「使用配对码配对设备」里那一行
   IP:端口（配对口），和下面那行连接口不是同一个东西，两行抄反是最高频的错误。配对成功
   之后平台才拿连接口去 connect。顺序与参数只有一处能证明：假 adb 记下的 argv 序列。
2. **失败必须把 adb 原话带回来**。配对失败的原因全在 adb 的 stderr 里（wrong password、
   protocol fault…），平台替用户「翻译成一句概括」等于把唯一的线索丢掉。所以 422 的
   message 是原文，分诊只作为附加字段。
3. **配对码不落盘**。它会过期，而且是设备当前会话的凭据。这里用「全库扫 + Redis 扫 +
   审计扫」证明它不在任何地方，再用 argv 证明它确实递给了 adb —— 否则「没落盘」可能只是
   「根本没调用」。
4. **「刷新地址」不许把锁搬丢**。执行锁的键就是串号；端口一漂移，不搬锁等于旧锁永久泄漏、
   新地址上没人守。`lock_migrated` 不是装饰字段，是这条不变量的可观测面。

假 adb 的两条缺省必须记住，否则腿会红得莫名其妙：**pair 默认失败**（忘配就得到「配不上」，
不会假绿），**connect 成功也不会把设备挂上清单**（所以建档腿要自己写 `connect_online`）。
"""
from __future__ import annotations

import hashlib
import json
import os
import uuid
from typing import Any

import pytest
from sqlalchemy import select


def _hw(serial: str) -> str:
    """与 scripts/fake_device/fake_adb.py 的 _hw_serial_of 同源：期望值在这里**重算**。

    抄测试作者算出来的字面量，哈希一改它就悄悄过期；重算则一改就红。
    """
    return "FAKE" + hashlib.sha1(serial.encode("utf-8")).hexdigest()[:8].upper()


PAIR_ADDR = "192.168.1.55:37123"
CONNECT_ADDR = "192.168.1.55:40123"
CODE = "246813"
MODEL = "Pixel 8 (d413)"


@pytest.fixture()
async def fake_adb(tmp_path):
    """默认**什么都没接**的假 adb + 内存 Redis + 每次清零的宿主读数缓存。

    建档的腿不能开箱带一台设备——否则「这台是被建出来的」和「这台是夹具送的」分不清。
    `adb_probe` 那份 90s TTL 缓存比一条腿长，换夹具必须 `reset_cache()`（照 d403/d412 口径）。
    """
    import fakeredis

    from app.core.eventbus import init_bus
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager(tmp_path / "fake")
    mgr.set_state({"devices": []})
    s = _settings()
    saved = (s.adb_path, s.adb_server_host, s.adb_server_port)
    s.adb_path = str(mgr.adb())
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    init_bus(client=fakeredis.aioredis.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    _reset_probe()
    try:
        yield mgr
    finally:
        mgr.kill_streams()
        _reset_probe()
        os.environ.pop("FAKE_ADB_STATE", None)
        s.adb_path, s.adb_server_host, s.adb_server_port = saved


def _settings():
    from app.core.config import get_settings

    return get_settings()


def _reset_probe():
    from app.modules.execution.adb_probe import reset_cache

    reset_cache()


async def _setup(client, make_user, tag: str):
    boss, hb = await make_user("d413boss" + tag)
    pr = await client.post("/api/v1/projects", json={"name": "d413p" + tag}, headers=hb)
    assert pr.status_code == 201, pr.text
    return boss, hb, pr.json()["id"]


async def _rows(session) -> list:
    from app.modules.adb_test.models import AdbDevice

    return list((await session.execute(select(AdbDevice).order_by(AdbDevice.name))).scalars().all())


async def _set_row(session, device_id: str, **cols):
    """直写库上的列：PATCH 明确拒绝改 serial/transport，而这几条腿要的就是「库里已经躺着
    一台别的形状的机器」这种状态，不是「用户能不能发这个请求」。"""
    from app.modules.adb_test.models import AdbDevice

    row = (await session.execute(select(AdbDevice).where(AdbDevice.id == device_id))).scalar_one()
    for k, v in cols.items():
        setattr(row, k, v)
    await session.commit()


# ── 假 adb 状态：set_state 是**整份替换**，所以每次改一维都要带上其余维度 ──────────


def _st(mgr, **over) -> dict:
    """建档能过的基线：mdns 可用、设备报型号与 SDK 30。"""
    st: dict[str, Any] = {
        "devices": [],
        "mdns": {"check_ok": True},
        "getprops": {"ro.product.model": MODEL, "ro.build.version.sdk": "30"},
    }
    st.update(over)
    return st


def _state(mgr, **over) -> None:
    mgr.set_state(_st(mgr, **over))


def _bump(mgr, **over) -> dict:
    """在**当前**状态上改几维再整份写回（等价于 set_state 但不用重抄全部维度）。"""
    with open(mgr.state_path, encoding="utf-8") as f:
        st = json.load(f)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(st.get(k), dict):
            st[k] = {**st[k], **v}
        else:
            st[k] = v
    mgr.set_state(st)
    _reset_probe()
    return st


def _kinds(mgr) -> list[str]:
    return [c["cmd"] for c in mgr.calls()]


def _argv(mgr, cmd: str) -> list[list]:
    return [c["argv"] for c in mgr.calls() if c["cmd"] == cmd]


def _serials(mgr, cmd: str) -> set:
    return {c.get("serial") for c in mgr.calls() if c["cmd"] == cmd}


def _bus():
    from app.core.eventbus import get_bus

    return get_bus()


async def _redis_dump() -> str:
    """把 Redis 里所有键名 + TTL + 可读到的值拼成一坨文本，供「码不落盘」整坨扫。

    全走 `await`：EventBus 的 keys/get_key/ttl_key 三个都是协程（RedisBus 底下是
    aioredis），漏掉一个 await 就把一个 `<coroutine object>` 字符串扫进了「不含配对码」
    的分母——那种扫法永远绿，且绿得毫无意义。
    """
    bus = _bus()
    out: list[str] = []
    for key in sorted(await bus.client.keys("tp.*")):
        k = str(key)
        out.append(k)
        bare = k.removeprefix("tp.")
        out.append(str(await bus.ttl_key(bare)))
        val = await bus.get_key(bare)
        if isinstance(val, str):
            out.append(val)
    return "\n".join(out)


async def _pair(client, hb, pid, **over):
    payload: dict[str, Any] = {"project_id": pid, "pair_addr": PAIR_ADDR, "pair_code": CODE}
    payload.update(over)
    return await client.post("/api/v1/adb-devices/pair", json=payload, headers=hb)


async def _refresh(client, hb, pid, device_id, **over):
    payload: dict[str, Any] = {"project_id": pid}
    payload.update(over)
    return await client.post(f"/api/v1/adb-devices/{device_id}/refresh-addr", json=payload, headers=hb)


async def _pair_ok(client, hb, pid, mgr, name, **over) -> dict:
    """把一台 wireless_tls 设备正常建出来：每条腿重复四步前置只会把噪声放大。

    刻意**显式带 connect_addr**：不填时平台缺省连的是 `<配对地址主机>:5555`，而假 adb 的
    `connect_online` 是逐台 opt-in 的 opt-in 白名单——不写它就连不上，写错地址同样连不上。
    要让「建档成功」这条前置只取决于配对本身，就得让这三处（请求、白名单、期望值）同源。
    """
    connect_addr = over.get("connect_addr") or CONNECT_ADDR
    over.pop("connect_addr", None)
    _state(mgr, connect_online=[connect_addr], pair={"ok": True, "ok_text": f"Successfully paired to {PAIR_ADDR}"})
    payload: dict[str, Any] = {"transport": "wireless_tls", "connect_addr": connect_addr}
    if name is not None:
        payload["name"] = name
    payload.update(over)
    pr = await _pair(client, hb, pid, **payload)
    assert pr.status_code == 201, pr.text
    return pr.json()


# ══════════ 一、形状门：宁可 422，也不把明显抄错的输入发去 adb ══════════


async def test_pair_shape_gates_before_any_subprocess(client, make_user, fake_adb) -> None:
    """四种「人抄错」的形态逐个拦住，且一次 adb 都不许发。

    分母是 adb 的调用留痕，不是返回值：形状门放在子进程之前这条承诺，只有数得出 0 次调用
    才算兑现——否则拦在 adb 之后与拦在门口在响应上看起来一模一样。
    """
    _boss, hb, pid = await _setup(client, make_user, "a")
    _state(fake_adb, pair={"ok": True})

    # 五位码：schema 的 pattern 与端点自己的兜底都算守住，但必须明确指向 pair_code
    pr = await _pair(client, hb, pid, pair_code="12345")
    assert pr.status_code == 422, pr.text
    det = pr.json()["details"]
    assert any("pair_code" in str(e.get("loc", "")) for e in det.get("errors", [])), det

    # 裸 IP：十有八九抄的是上面那行设备名，或漏了端口
    pr = await _pair(client, hb, pid, pair_addr="192.168.1.55")
    assert pr.status_code == 422, pr.text
    assert pr.json()["code"] == "validation_failed"
    assert pr.json()["details"]["pair_addr"] == "192.168.1.55"

    pr = await _pair(client, hb, pid, connect_addr="192.168.1.55")
    assert pr.status_code == 422, pr.text
    assert pr.json()["details"]["connect_addr"] == "192.168.1.55"

    # 端口越界：形状门就该挡住，别浪费一次 30s 握手超时
    pr = await _pair(client, hb, pid, pair_addr="192.168.1.55:0")
    assert pr.status_code == 422, pr.text

    # wireless_mdns 没实例名＝无从下手（§4.1：那一格的 serial 存的是 dns-sd 实例名）
    pr = await _pair(client, hb, pid, transport="wireless_mdns")
    assert pr.status_code == 422, pr.text
    assert pr.json()["details"]["transport"] == "wireless_mdns"

    # usb / tcpip 根本没有「配对」这件事，词表外进不了这个端点
    for bad in ("usb", "tcpip", "bluetooth"):
        pr = await _pair(client, hb, pid, transport=bad)
        assert pr.status_code == 422, pr.text
        assert "errors" in pr.json()["details"]

    # 正对照的阴性半边：以上全部一次 adb 都没发
    assert _kinds(fake_adb) == []


async def test_pair_positive_control_reaches_adb(client, make_user, fake_adb) -> None:
    """阴性断言的阳性对照：同一台假 adb 在合法输入下必须收到调用。

    没有这一条，上一条腿的「0 次调用」只证明计数器没在工作（规则 121：对照同命名空间）。
    """
    _boss, hb, pid = await _setup(client, make_user, "b")
    out = await _pair_ok(client, hb, pid, fake_adb, "d413b1")
    assert out["device"]["serial"] == CONNECT_ADDR
    assert "pair" in _kinds(fake_adb) and "connect" in _kinds(fake_adb)


async def test_pair_permission_outsider_and_readonly(client, make_user, fake_adb) -> None:
    """路人 403 forbidden；只读成员 403 insufficient_permission 且报出缺的那枚 perm。"""
    _boss, hb, pid = await _setup(client, make_user, "c")
    _state(fake_adb, pair={"ok": True})

    stranger, hs = await make_user("d413stranger")
    pr = await _pair(client, hs, pid)
    assert pr.status_code == 403, pr.text
    assert pr.json()["code"] == "forbidden"

    ro, hro = await make_user("d413ro" + pid[:4])
    add = await client.put(f"/api/v1/projects/{pid}/members/{ro.id}",
                           json={"role_code": "READONLY"}, headers=hb)
    assert add.status_code == 200, add.text
    pr = await _pair(client, hro, pid)
    assert pr.status_code == 403, pr.text
    assert pr.json()["code"] == "insufficient_permission"
    assert pr.json()["details"]["perm"] == "adb:device:create"
    assert _kinds(fake_adb) == []


async def test_pair_tool_surface_is_write(client, make_user, fake_adb) -> None:
    """两枚新服务在工具面的 effect/perm 正确：写能力挂成 read 等于给 agent 开了后门。"""
    _boss, hb, pid = await _setup(client, make_user, "d")
    out = await _pair_ok(client, hb, pid, fake_adb, "d413d1")
    tools = (await client.get("/api/v1/agent/tools", params={"project_id": pid}, headers=hb)).json()["items"]
    by_name = {t["name"]: t for t in tools}
    assert by_name["adb_device_pair"]["effect"] == "write"
    assert by_name["adb_device_pair"]["perm"] == "adb:device:create"
    assert by_name["adb_device_refresh_addr"]["effect"] == "write"
    assert by_name["adb_device_refresh_addr"]["perm"] == "adb:device:update"
    assert by_name["adb_device_pair"]["description"]
    assert out["session_saved"] is True


# ══════════ 二、成功路径：顺序、argv 形状、落表字段 ══════════


async def test_pair_success_then_connect_order(client, make_user, fake_adb, session) -> None:
    """pair → connect → get-state → getprop 的顺序与落表字段一次钉全。

    钉顺序而不是只钉「最后落表」：配对与连接是两个端口、两个动作，顺序颠倒（先 connect
    再 pair）在结果上也能落表，但那是在连一台还没建立 trust 的设备，第一次必然失败。
    """
    _boss, hb, pid = await _setup(client, make_user, "e")
    out = await _pair_ok(client, hb, pid, fake_adb, "d413e1")

    kinds = _kinds(fake_adb)
    assert kinds[0] == "version", kinds
    assert kinds[1] == "mdns", kinds
    assert kinds.index("pair") < kinds.index("connect"), kinds
    # 假 adb 记的 cmd 字面是 `get-state`（带连字符，照它自己的 argv）——写错一格的等值
    # 断言永假，会把「顺序没钉住」读成「顺序钉过了」。
    assert kinds[kinds.index("connect") + 1] == "get-state", kinds
    assert kinds[kinds.index("get-state") + 1] == "getprop", kinds
    # wireless_tls 的 verbs 是 disconnect→connect→get-state：先断再连（幂等）
    assert _argv(fake_adb, "disconnect") == [["disconnect", CONNECT_ADDR]]

    dev = out["device"]
    assert out["paired_addr"] == PAIR_ADDR
    assert out["connect_addr"] == CONNECT_ADDR
    assert out["pair_text"] == f"Successfully paired to {PAIR_ADDR}"
    assert out["session_saved"] is True
    assert dev["project_id"] == pid
    assert dev["serial"] == CONNECT_ADDR
    assert dev["transport"] == "wireless_tls"
    assert dev["connect_type"] == "wifi"
    # wifi_addr 只存主机：端口是这一代会话的，写进档案就是教下一个人抄过期端口
    assert dev["wifi_addr"] == "192.168.1.55"
    assert dev["hw_serial"] == _hw(CONNECT_ADDR)
    assert dev["status"] == "normal"
    assert dev["owner_id"] == _boss.id
    assert dev["updated_by"] == _boss.id
    assert dev["project_public"] is True
    # 建档响应里的 occupation 是 **None（本轮没读）**，不是 `occupied=False`：本模块的口径是
    # 只有列表端点做批量读锁（D47-b 顶掉前端 N+1），单条响应一律 None，前端据此画「读数缺失」。
    # 把「没读」写成「空闲」正是 §13 纪律 1 禁止的塌缩，所以这一格钉的是 None。
    assert dev["occupation"] is None
    # 「确实空闲」由专门的占用端点回答（读的是真锁键），这才是要的那句事实
    occ = await client.get(f"/api/v1/adb-devices/{dev['id']}/occupation",
                           params={"project_id": pid}, headers=hb)
    assert occ.status_code == 200, occ.text
    assert occ.json()["occupied"] is False
    assert occ.json()["queued"] == 0
    st = dev["last_state"]
    assert st["model"] == MODEL
    assert st["online"] is True
    assert st["auth_state"] == "ready"
    assert st["raw_state"] == "device"
    assert st["sdk"] == 30
    assert st["hw_serial"] == _hw(CONNECT_ADDR)
    assert st["error_kind"] is None
    assert st["last_check_at"]

    rows = await _rows(session)
    assert [r.id for r in rows] == [dev["id"]]
    assert rows[0].last_state["model"] == MODEL


async def test_pair_argv_shape_has_no_serial_flag(client, make_user, fake_adb) -> None:
    """`adb pair` 是位置参数、没有 `-s`：这一刻设备在 adb 眼里还不存在，串号无从给起。

    顺带钉 timeout=30s 这个常数（配对要人在手机上点确认，比一条 getprop 慢两个数量级），
    以及 getprop 是挂在 serial 上的 shell 调用（命名读机型走的是同一条路）。
    """
    from app.modules.execution import adb_cli

    _boss, hb, pid = await _setup(client, make_user, "f")
    await _pair_ok(client, hb, pid, fake_adb, "d413f1")

    pair_calls = [c for c in fake_adb.calls() if c["cmd"] == "pair"]
    assert len(pair_calls) == 1
    assert pair_calls[0]["argv"] == ["pair", PAIR_ADDR, CODE]
    assert pair_calls[0]["serial"] is None
    assert pair_calls[0]["server"] is None

    assert _argv(fake_adb, "connect") == [["connect", CONNECT_ADDR]]
    assert [c for c in fake_adb.calls() if c["cmd"] == "connect"][0]["serial"] is None

    props = [c for c in fake_adb.calls() if c["cmd"] == "getprop"]
    assert props and {c["mode"] for c in props} == {"shell"}
    assert {c["serial"] for c in props} == {CONNECT_ADDR}
    # 记下来的 argv 是**整条命令行**，含 `-s <串号>` 前缀：只盯尾部三段的话，
    # 一条不带 `-s` 的 getprop（会被 adb 判成 ambiguous 的那条错命令）也能过这一格。
    assert ["-s", CONNECT_ADDR, "shell", "getprop", "ro.build.version.sdk"] in [c["argv"] for c in props]

    assert adb_cli._PAIR_TIMEOUT_S == 30


async def test_pair_host_probe_precedes_pair(client, make_user, fake_adb) -> None:
    """配对前先量宿主机（version + mdns check）：闸门不能凭信仰放行。

    同时钉住「wireless_tls 建档不读 mDNS 清单」——那一列是 discover / 刷新地址用的，
    配对时端口就在设备屏幕上，多发一次 services 只是把一个慢命令塞进用户等待里。
    """
    _boss, hb, pid = await _setup(client, make_user, "g")
    await _pair_ok(client, hb, pid, fake_adb, "d413g1")
    mdns = [c for c in fake_adb.calls() if c["cmd"] == "mdns"]
    assert mdns[0]["argv"] == ["mdns", "check"]
    assert mdns[0]["serial"] is None
    assert ["mdns", "services"] not in _argv(fake_adb, "mdns")


async def test_pair_ipv6_and_hostname_addresses_pass_shape_gate(client, make_user, fake_adb) -> None:
    """IPv6 与 mDNS 主机名放行：按 IPv4 正则收窄会把合法写法判成非法。

    可达性由实发的 adb 判，形状门只拦「根本没读端口」。同时钉 `_host_port` 给裸 IPv6
    补方括号——`fe80::1:5555` 不成立，adb 会当主机名解析。
    """
    from app.modules.adb_test.pair_services import _host_port, _split_addr

    assert _split_addr("192.168.1.55:37123") == ("192.168.1.55", 37123)
    assert _split_addr("pixel-8.local:37123") == ("pixel-8.local", 37123)
    assert _split_addr("[fe80::1]:37123") == ("[fe80::1]", 37123)
    assert _split_addr("192.168.1.55") is None
    assert _split_addr("192.168.1.55:0") is None
    assert _split_addr("192.168.1.55:70000") is None
    assert _host_port("fe80::1", 5555) == "[fe80::1]:5555"
    assert _host_port("192.168.1.55", 5555) == "192.168.1.55:5555"

    _boss, hb, pid = await _setup(client, make_user, "h")
    v6_pair = "[fe80::1]:37123"
    v6_conn = "[fe80::1]:40123"
    _state(fake_adb, connect_online=[v6_conn], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413h1", transport="wireless_tls",
                     pair_addr=v6_pair, connect_addr=v6_conn)
    assert pr.status_code == 201, pr.text
    assert pr.json()["device"]["wifi_addr"] == "[fe80::1]"
    assert _argv(fake_adb, "pair") == [["pair", v6_pair, CODE]]


def test_host_normalization_matches_only_where_a_string_bridge_exists() -> None:
    """归一化的三条边界逐个钉：回环折叠、`.local` 前后缀、非回环 IP↔主机名**不**搭桥。

    为什么单独一条纯函数腿（HTTP 腿之外）：`_mdns_host_matches` 的两个失败方向症状相同
    （都报「没找到地址」），但一个是筛错（该匹配没匹配）、一个是编故事（不该匹配硬匹配），
    只有把两侧都钉死才分得开。阳性与阴性同函数、同命名空间，任何一侧写反立刻红。
    """
    from app.modules.adb_test.pair_services import _ip_literal, _mdns_host_matches

    # 回环：RFC 6761 把 localhost 固定解析到 127.0.0.1，这是唯一不问 DNS 就能判的一段
    assert _ip_literal("localhost") == "127.0.0.1"
    assert _ip_literal("LOCALHOST.") == "127.0.0.1"
    assert _ip_literal("127.0.0.9") == "127.0.0.1", "整段 127/8 都是回环，不只 .1"
    assert _ip_literal("::1") == "127.0.0.1"
    assert _ip_literal("[::1]") == "127.0.0.1"
    # 不是 IP 也不是 localhost ⇒ None（把裁决权交回字符串比较，不做 DNS 反查）
    assert _ip_literal("pixel-8-ac.local") is None
    assert _ip_literal("") is None

    assert _mdns_host_matches("192.168.1.55", "192.168.1.55") is True
    assert _mdns_host_matches("192.168.1.55.", "192.168.1.55") is True, "末尾根点"
    assert _mdns_host_matches("PIXEL-8.local", "pixel-8") is True, ".local 后缀 + 大小写"
    assert _mdns_host_matches("pixel-8ac.local", "pixel-8") is False, "前缀不是子串"
    assert _mdns_host_matches("localhost", "127.0.0.1") is True
    # 非回环的 IP ↔ 主机名之间没有字符串桥梁：硬猜等于替用户编故事，交给调用方如实报 unmapped
    assert _mdns_host_matches("pixel-8-ac.local", "192.168.1.55") is False
    assert _mdns_host_matches(None, "192.168.1.55") is False
    # 链路本地带 zone：zone 不是地址的一部分（解析器读不出带 % 的字面量），
    # _ip_literal 先摘 zone 再解析、回来再拼上——不摘的话这条两侧都成 None，
    # 会掉进"主机名不搭桥"那一格被判 False，同 zone 明明同机却找不到。
    assert _ip_literal("fe80::1%wlan0") == "fe80::1%wlan0"
    assert _mdns_host_matches("FE80::1%wlan0", "fe80::1%wlan0") is True


async def test_pair_default_connect_addr_is_5555_on_same_host(client, make_user, fake_adb) -> None:
    """没填连接口时的缺省：配对地址的主机 + 5555，**读不出主机就报错而不是猜**。

    缺省是便利不是猜想：真机这里通常是随机高位端口，连不上就 422 指路，
    而不是静默建一台永远连不上的档案。
    """
    from app.modules.adb_test.pair_services import DEFAULT_CONNECT_PORT, _default_connect_addr

    assert DEFAULT_CONNECT_PORT == 5555
    assert _default_connect_addr("192.168.1.55:37123") == "192.168.1.55:5555"
    assert _default_connect_addr("[fe80::1]:37123") == "[fe80::1]:5555"

    _boss, hb, pid = await _setup(client, make_user, "i")
    _state(fake_adb, connect_online=["192.168.1.55:5555"], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413i1", transport="wireless_tls")
    assert pr.status_code == 201, pr.text
    out = pr.json()
    assert out["connect_addr"] == "192.168.1.55:5555"
    assert out["device"]["serial"] == "192.168.1.55:5555"


async def test_pair_default_name_from_model_with_dedup(client, make_user, fake_adb, session) -> None:
    """不填名字就用设备自己报的型号，重名自动 (2)(3)；显式重名 409；回收站里的名字也占位。

    钉三件事：缺省名取自 `ro.product.model`（不是地址、不是 serial）；避让分母**含回收站**
    （与 create_device_row 的查重分母同宽，否则系统自己起的名字会在落库那一刀撞 409）；
    显式撞名不自作主张改名。
    """
    _boss, hb, pid = await _setup(client, make_user, "j")
    first = await _pair_ok(client, hb, pid, fake_adb, None)
    assert first["device"]["name"] == MODEL

    _state(fake_adb, connect_online=["192.168.1.55:40124"], pair={"ok": True})
    pr = await _pair(client, hb, pid, transport="wireless_tls", connect_addr="192.168.1.55:40124")
    assert pr.status_code == 201, pr.text
    assert pr.json()["device"]["name"] == f"{MODEL} (2)"

    # 型号读不到时回落 serial，而不是留空或编一个
    from app.modules.adb_test.discover_services import _name_seed, _uniq_name

    assert _name_seed("") == "ADB 设备"
    assert _name_seed("SM-S9110") == "SM-S9110"
    assert _uniq_name("SM-S9110", ["SM-S9110"]) == "SM-S9110 (2)"
    assert _uniq_name("SM-S9110", []) == "SM-S9110"

    # 显式撞名 → 409，报出撞的那个名字
    pr = await _pair(client, hb, pid, name=MODEL, transport="wireless_tls",
                     connect_addr="192.168.1.55:40125")
    assert pr.status_code == 409, pr.text
    assert pr.json()["details"]["name"] == MODEL

    # 丢进回收站之后，缺省名照样避开它，显式用它则 409 且说「回收站」
    recycle = await client.post(f"/api/v1/adb-devices/{first['device']['id']}/delete",
                                json={"project_id": pid}, headers=hb)
    assert recycle.status_code == 200, recycle.text
    _state(fake_adb, connect_online=["192.168.1.55:40126"], pair={"ok": True})
    pr = await _pair(client, hb, pid, transport="wireless_tls", connect_addr="192.168.1.55:40126")
    assert pr.status_code == 201, pr.text
    # 编号是 (3) 不是 (2)：40124 那一行已经把 `(2)` 占了。**判别点不是编号而是没退回
    # 裸 MODEL**——若避让分母漏掉回收站，这一行会直接叫 MODEL，与上面那条 409 自相矛盾。
    assert pr.json()["device"]["name"] == f"{MODEL} (3)"

    pr = await _pair(client, hb, pid, name=MODEL, transport="wireless_tls",
                     connect_addr="192.168.1.55:40127")
    assert pr.status_code == 409, pr.text
    assert "回收站" in pr.json()["message"]
    assert len(await _rows(session)) == 3


# ══════════ 三、失败路径：原话回来，分诊只是附加 ══════════


async def test_pair_wrong_password_verbatim_and_triage(client, make_user, fake_adb, session) -> None:
    """adb 自己说 wrong password：message 是原文，error_kind 把锅指回设备侧，且不落半行档案。"""
    _boss, hb, pid = await _setup(client, make_user, "k")
    raw = "error: failed: wrong password or connection was dropped."
    _state(fake_adb, pair={"ok": False, "fail_rc": 1, "fail_stream": "stderr", "fail_text": raw})
    pr = await _pair(client, hb, pid, name="d413k1", transport="wireless_tls")
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "pair_failed"
    assert body["message"] == raw
    det = body["details"]
    assert det["error_kind"] == "pairing"
    assert det["error_where"] == "device_ui"
    assert det["raw"] == raw
    assert det["matched_marker"] == "failed: wrong password or connection was dropped."
    assert det["pair_addr"] == PAIR_ADDR
    assert det["transport"] == "wireless_tls"
    assert det["timed_out"] is False
    assert det["rc"] == 1
    assert det["hint"]
    # device_ui 的归属不许出现「宿主机/平台的锅」这两句免责话
    assert "ownership_note" not in det
    # 配对没过就绝不能去 connect，也不许留半行档案
    assert "connect" not in _kinds(fake_adb)
    assert await _rows(session) == []


async def test_pair_host_error_carries_ownership_note(client, make_user, fake_adb) -> None:
    """宿主机侧的配对失败要把「这不是你的设备的问题」一起给，否则用户会去折腾手机。"""
    from app.shared.adb_errors import OWNERSHIP_NOT_HOST

    _boss, hb, pid = await _setup(client, make_user, "l")
    _state(fake_adb, pair={"ok": False, "fail_text": "error: unable to create pairing client."})
    pr = await _pair(client, hb, pid, name="d413l1", transport="wireless_tls")
    assert pr.status_code == 422, pr.text
    det = pr.json()["details"]
    assert det["error_kind"] == "pairing"
    assert det["error_where"] == "host"
    assert det["ownership_note"] == OWNERSHIP_NOT_HOST


async def test_pair_unmatched_error_is_raw_passthrough(client, make_user, fake_adb) -> None:
    """词表外的失败也必须原文回来：宁可没分类，也不许编一句解释。"""
    _boss, hb, pid = await _setup(client, make_user, "m")
    raw = "error: something we have never seen in the wild"
    _state(fake_adb, pair={"ok": False, "fail_text": raw})
    pr = await _pair(client, hb, pid, name="d413m1", transport="wireless_tls")
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["message"] == raw
    det = body["details"]
    assert det["error_kind"] == "unknown"
    assert det["matched_marker"] is None
    assert det["raw"] == raw
    assert det["error_where"] == "host"


async def test_pair_platform_tools_too_old_blocked_before_pair(client, make_user, fake_adb) -> None:
    """platform-tools < 30 根本没有 `adb pair`：在宿主侧拦，比让人等一次握手超时诚实。"""
    from app.modules.execution.adb_connect import PT_PAIR_MIN

    _boss, hb, pid = await _setup(client, make_user, "n")
    _state(fake_adb, version={"client": "1.0.41", "platform_tools": "29.0.0"}, pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413n1", transport="wireless_tls")
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "validation_failed"
    det = body["details"]
    assert det["gate"] == "platform_tools_too_old"
    assert det["pt_gte_30"] is False
    assert det["need_host"] == f"platform-tools >= {PT_PAIR_MIN}"
    assert det["pair_addr"] == PAIR_ADDR
    assert det["transport"] == "wireless_tls"
    assert "pair" not in _kinds(fake_adb)


async def test_pair_platform_tools_unreadable_blocked(client, make_user, fake_adb) -> None:
    """版本读不出＝判不了：如实说「不知道」，而不是放行后换来一句含义不明的连不上。

    `version.platform_tools = null` 造的是「假 adb 只打印第一行」这个真实形状
    （老 adb 或被裁过的输出），产品侧只能从「读不到第二行」得出 unknown。
    """
    _boss, hb, pid = await _setup(client, make_user, "o")
    _state(fake_adb, version={"client": "1.0.41", "platform_tools": None}, pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413o1", transport="wireless_tls")
    assert pr.status_code == 422, pr.text
    det = pr.json()["details"]
    assert det["gate"] == "platform_tools_unknown"
    assert det["pt_gte_30"] is None
    assert "pair" not in _kinds(fake_adb)


async def test_pair_sdk_unknown_is_advisory_and_passes(client, make_user, fake_adb) -> None:
    """设备侧 SDK 还没读到（sdk_unknown）必须放行：配对正是**产生**这个读数的动作。

    反过来说，这条腿是 sdk_unknown 在 ADVISORY_GATES 里的唯一可执行证明——把它改成硬门
    会让所有配对请求在配对之前被「连不上所以读不到」这个自我拆台的循环挡死。
    """
    from app.modules.execution.adb_connect import ADVISORY_GATES

    assert "sdk_unknown" in ADVISORY_GATES
    _boss, hb, pid = await _setup(client, make_user, "p")
    out = await _pair_ok(client, hb, pid, fake_adb, "d413p1")
    assert out["device"]["transport"] == "wireless_tls"


async def test_pair_paired_but_unreached_hints_reroll_not_repair(client, make_user,
                                                                 fake_adb, session) -> None:
    """配上却没连上：明说「不必重新配对」，并且**不建档案**——与「配对本身失败」分得开。

    假 adb 的 connect 失败是 rc=0 + stdout 原文（真机同款），所以这条腿同时钉住了
    `action_succeeded` 的矫正确实生效——只看 rc 会把它当连接成功。

    不建档案是**裁定而不疏漏**（留痕）：建档函数是「验证通过才 commit」，绕开这道门去
    留一行连不上的档案，会把「档案＝验过」这条全模块共用的口径开个洞；而刷新地址结构性
    上用不上——它要求库里已有一行，且候选地址与库里字面一致时直接回「无需刷新」。
    真正省掉的是**重配**：凭据已落执行机的 adb_known_hosts.pb，改对端口再提交一次即可。
    """
    _boss, hb, pid = await _setup(client, make_user, "q")
    # connect_fail 是**串号白名单**而不是布尔开关（fake_adb:608 `serial in state[...]`）：
    # 塞 True 会让假 adb 自己抛 TypeError，422 里裹的是测试脚本的栈，不是 adb 的原话。
    # connect_addr 也必须**显式发**：不填走 5555 缺省口，那一口不在白名单里 = 假 adb 会
    # 「连上一个不存在的东西」，报回来的是 get-state 的 offline 而不是 connect 的原话，
    # 本腿要钉的那句 `cannot connect` 与 rc=0 撒谎的矫正就都没了。
    _state(fake_adb, pair={"ok": True}, connect_fail=[CONNECT_ADDR])
    pr = await _pair(client, hb, pid, name="d413q1", transport="wireless_tls",
                     connect_addr=CONNECT_ADDR)
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "connect_failed"
    assert "cannot connect" in body["message"]
    det = body["details"]
    assert det["paired"] is True
    assert det["serial"] == CONNECT_ADDR
    assert det["transport"] == "wireless_tls"
    assert det["pair_addr"] == PAIR_ADDR
    assert det["pair_text"] == f"Successfully paired to {PAIR_ADDR}"
    assert "不必重新配对" in det["refresh_hint"]
    assert "刷新地址" in det["refresh_hint"]
    # 指路必须可达：此刻没档案，所以主推的是「改对连接地址再提交一次」，
    # 「刷新地址」只能作为建档之后的说法出现。
    assert "再提交一次" in det["refresh_hint"]

    rows = await _rows(session)
    assert rows == []

    # 阳性对照：同一台只是端口换了，第二次提交直接建档成功（证明「不必重新配对」不是空话）
    _bump(fake_adb, connect_online=["192.168.1.55:40123"], connect_fail=[])
    pr = await _pair(client, hb, pid, name="d413q1", transport="wireless_tls",
                     connect_addr=CONNECT_ADDR)
    assert pr.status_code == 201, pr.text
    assert [r.serial for r in await _rows(session)] == [CONNECT_ADDR]


async def test_pair_missing_adb_binary_says_how_to_fix(client, make_user, fake_adb) -> None:
    """没装 platform-tools：说的是「怎么装」而不是栈回溯，且一次 adb 都不发。

    这条腿刻意放在**配对之前**：配对是要用户在手机上操作的长流程，等他点完确认才告知
    「这台执行机没装 adb」是最坏的一种失败。
    """
    _boss, hb, pid = await _setup(client, make_user, "r")
    _state(fake_adb, pair={"ok": True})
    real = fake_adb.adb()
    _settings().adb_path = real + ".missing"
    try:
        pr = await _pair(client, hb, pid, name="d413r1", transport="wireless_tls")
        assert pr.status_code == 422, pr.text
        body = pr.json()
        assert body["code"] == "validation_failed"
        assert "adb" in body["message"]
        assert "Traceback" not in json.dumps(body, ensure_ascii=False)
        assert _kinds(fake_adb) == []
    finally:
        _settings().adb_path = real


# ══════════ 四、会话态：TTL、项目隔离、码不落盘 ══════════


async def test_pair_session_key_ttl_and_no_code(client, make_user, fake_adb) -> None:
    """会话键：按项目+配对口归档、TTL 与文档一致、值里没有六位码、过期即自愈。"""
    from app.modules.adb_test.pair_services import PAIR_SESSION_TTL_S

    assert PAIR_SESSION_TTL_S == 900
    _boss, hb, pid = await _setup(client, make_user, "s")
    await _pair_ok(client, hb, pid, fake_adb, "d413s1")

    bus = _bus()
    key = "adb.pair." + pid + "." + PAIR_ADDR
    assert await bus.get_key(key) == PAIR_ADDR
    ttl = await bus.ttl_key(key)
    assert 0 < ttl <= PAIR_SESSION_TTL_S

    # 值里就是地址：会话键只回答「这台刚刚配成过、别重复配对」
    assert CODE not in str(await bus.get_key(key))
    assert await bus.ttl_key("adb.pair.nope.nope") == -2


async def test_pair_session_is_project_scoped(client, make_user, fake_adb) -> None:
    """A 项目的配对会话不漂进 B 项目：键里带项目，跨项目连设备也是各查各的。"""
    tag = uuid.uuid4().hex[:5]
    _boss_a, hb_a, pid_a = await _setup(client, make_user, "t" + tag)
    _boss_b, hb_b, pid_b = await _setup(client, make_user, "u" + tag)
    out = await _pair_ok(client, hb_a, pid_a, fake_adb, "d413t1")

    bus = _bus()
    assert await bus.get_key("adb.pair." + pid_a + "." + PAIR_ADDR) is not None
    assert await bus.get_key("adb.pair." + pid_b + "." + PAIR_ADDR) is None

    # B 项目拿 A 的 device_id 刷地址：404，且不会顺手把 B 的会话键写出来
    pr = await _refresh(client, hb_b, pid_b, out["device"]["id"])
    assert pr.status_code == 404, pr.text
    assert "adb.pair." + pid_b not in await _redis_dump()


async def test_pair_session_saved_is_none_when_bus_broken(client, make_user, fake_adb,
                                                          monkeypatch) -> None:
    """Redis 挂了不许把一次成功的配对判成失败：谎报失败会让人重配一次，而重配可能被拒。

    `session_saved` 的三态（True 存了 / False 明确没存 / None 没读到）在这里逐格兑现——
    塌缩成 False 就是把「不知道」说成「知道没存」。
    """
    import app.modules.adb_test.pair_services as ps

    _boss, hb, pid = await _setup(client, make_user, "v")
    _state(fake_adb, connect_online=[CONNECT_ADDR], pair={"ok": True})

    class _DeadBus:
        async def set_key(self, *_a, **_k):
            raise RuntimeError("redis down")

    monkeypatch.setattr(ps, "get_bus", lambda: _DeadBus())
    payload = {"name": "d413v1", "transport": "wireless_tls", "connect_addr": CONNECT_ADDR}
    pr = await _pair(client, hb, pid, **payload)
    assert pr.status_code == 201, pr.text
    out = pr.json()
    assert out["device"]["serial"] == CONNECT_ADDR
    assert out["session_saved"] is None


async def test_pair_code_never_persisted_anywhere(client, make_user, fake_adb, session) -> None:
    """六位码不落任何介质：库、审计、Redis 三处扫净，同时 argv 证明它确实发给了 adb。

    审计那一处是真风险而不是形式主义——失败审计把 `ApiError.message` 原文写进
    `audit_log.diff.error`，所以任何 message 都不许插值这六位。本腿刻意让**成功与失败各来一次**
    （失败那次的 message 里若有人手滑拼上码，只有这条腿会红），并用同一份扫描器在
    「本该在盘上」的型号上做出阳性对照，否则 0 命中只证明扫了个空。
    """
    from app.modules.adb_test.models import AdbDevice
    from app.modules.audit.models import AuditLog

    _boss, hb, pid = await _setup(client, make_user, "w")
    assert CODE not in pid and CODE not in _boss.account

    # 失败一次（审计里会躺 message 原文）+ 成功一次（库与 Redis 各留痕）
    _state(fake_adb, pair={"ok": False, "fail_text": "error: failed: wrong password or connection was dropped."})
    assert (await _pair(client, hb, pid, name="d413w-fail", transport="wireless_tls")).status_code == 422
    await _pair_ok(client, hb, pid, fake_adb, "d413w-ok")

    hits: list[str] = []
    for row in await _rows(session):
        for col in AdbDevice.__table__.columns:
            val = getattr(row, col.name)
            if val is not None and CODE in str(val):
                hits.append(f"adb_device.{col.name} col={row.id}")
    for log in (await session.execute(select(AuditLog))).scalars().all():
        blob = json.dumps({"action": log.action, "target": log.target, "diff": log.diff},
                          ensure_ascii=False, default=str)
        if CODE in blob:
            hits.append(f"audit.{log.id}")
    dump = await _redis_dump()
    if CODE in dump:
        hits.append("redis")
    assert hits == []

    # 阳性对照：同一套扫描器必须能在同一批数据上抓到确实落盘的东西。
    # 库与 Redis 各要一格——只对照库的那份证明不了 Redis 那一坨文本非空（keys 拼错、
    # 协程没 await 掉，都会让 Redis 这一格永远 0 命中）。
    model_hits = [r.id for r in await _rows(session) if MODEL in str(r.last_state)]
    assert model_hits, "扫描器抓不到本该在盘上的型号 ⇒ 上面的 0 命中没有意义"
    assert PAIR_ADDR in dump, "Redis 扫描读到空 ⇒ 上面「码不在 Redis」这一格没有意义"
    assert CODE in json.dumps(_argv(fake_adb, "pair"), ensure_ascii=False)


# ══════════ 五、通路语义：wireless_mdns 建档 ══════════


async def test_pair_mdns_transport_stores_instance_name(client, make_user, fake_adb) -> None:
    """wireless_mdns：serial 存 dns-sd 实例名、wifi_addr 留 None（端口由 adb 自己跟随）。

    这一格是 D409 那套「实例名不漂」口径的建档半边：把实例名换成一把会漂的 ip:port
    等于**主动**把这台设备退回老路，所以建档形状必须先钉住。
    """
    _boss, hb, pid = await _setup(client, make_user, "x")
    instance = "Pixel-8-x"
    _state(fake_adb, pair={"ok": True},
           mdns={"check_ok": True, "services": [{"service": "_adb-tls-connect._tcp",
                                                 "instance": instance,
                                                 "host": "192.168.1.55", "port": 41000}]},
           connect_online=[instance])
    pr = await _pair(client, hb, pid, name="d413x1", transport="wireless_mdns", mdns_instance=instance)
    assert pr.status_code == 201, pr.text
    out = pr.json()
    assert out["device"]["serial"] == instance
    assert out["device"]["transport"] == "wireless_mdns"
    assert out["device"]["connect_type"] == "wifi"
    assert out["device"]["wifi_addr"] is None
    assert out["device"]["hw_serial"] == _hw(instance)
    assert out["connect_addr"] == "192.168.1.55:5555"
    # 配对地址那行回显保留：它不是 serial，但用户排错时要对得上设备上那行数字
    assert out["paired_addr"] == PAIR_ADDR

    # 实例名行不许人回填地址
    pr = await _refresh(client, hb, pid, out["device"]["id"])
    assert pr.status_code == 422, pr.text
    assert pr.json()["details"]["transport"] == "wireless_mdns"
    assert "adb" in pr.json()["message"]


async def test_pair_mdns_transport_blocked_when_host_mdns_off(client, make_user, fake_adb) -> None:
    """宿主机关了 mDNS 发现：建 wireless_mdns 档案等于建一台永远连不上的设备。

    与 sdk_unknown 相反，mdns_ok 是宿主侧事实、探一次就有答案，所以那一格**不**放行。
    """
    _boss, hb, pid = await _setup(client, make_user, "y")
    _state(fake_adb, pair={"ok": True}, mdns={"check_ok": False})
    pr = await _pair(client, hb, pid, name="d413y1", transport="wireless_mdns", mdns_instance="Pixel-8-y")
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "validation_failed"
    assert body["details"]["gate"] == "mdns_unavailable"
    assert body["details"]["mdns_ok"] is False
    assert "pair" not in _kinds(fake_adb)


# ══════════ 六、刷新地址：找回 → 重验 → serial 与锁同批搬 ══════════


async def _drift(mgr, port: int, *, host: str = "192.168.1.55", services: Any = "same",
                 hw: str = _hw(CONNECT_ADDR)) -> None:
    """把假设备改成「只在新端口上在线」——这就是设备重启后的真实样子。

    `ro.serialno` 必须**显式钉住**：假 adb 按「当前被问到的那个 serial」派生硬件键
    （`_hw_serial_of`，故意如此，好让 §4.3 的冲突门有真东西可测），所以端口一漂，硬件键
    跟着变了——那不是「端口漂移」，那是另一台机器。漂移的定义是**端口变、设备不变**，
    于是这一格正好是「同一台」的定义本身，必须由测试显式表达（D409 文件里同一条纪律）。
    """
    rows = [{"service": "_adb-tls-connect._tcp", "instance": f"Pixel-8-{port}",
             "host": host, "port": port}] if services == "same" else services
    new_serial = f"{host}:{port}"
    _bump(mgr, devices=[{"serial": new_serial, "state": "device",
                         "model": "fake", "transport_id": "1"}],
          connect_online=[new_serial],
          mdns={"check_ok": True, "services": rows},
          getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30", "ro.serialno": hw},
          pair={"ok": True})


async def _seed_drifted(client, make_user, fake_adb, tag: str, port: int = 41000) -> tuple:
    """建一台 wireless_tls，然后把世界推到「端口已经漂走」。"""
    _boss, hb, pid = await _setup(client, make_user, tag)
    out = await _pair_ok(client, hb, pid, fake_adb, f"d413{tag}")
    await _drift(fake_adb, port)
    return _boss, hb, pid, out["device"]


async def test_refresh_addr_mdns_success_moves_lock(client, make_user, fake_adb, session) -> None:
    """端口漂移后一键回填：mDNS 找回 → 重验 → 改 serial → 锁键跟着搬。

    锁那一段是本卡的核心不变量：`lock_key` 就是串号，所以「serial 改了、锁没搬」=
    正在跑的 run 释放时去删一把不存在的键，而新 serial 上没人认领。断言分三刀：
    旧键真空了、新键真由同一枚 token 持有、队列键也没留下残渣。
    """
    from app.modules.execution import adb_lock

    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "z")
    assert dev["serial"] == CONNECT_ADDR

    await adb_lock.acquire(CONNECT_ADDR, "tok-d413")
    assert (await adb_lock.occupied(CONNECT_ADDR))["holder"] == "tok-d413"
    fake_adb.clear_calls()

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["changed"] is True
    assert body["lock_migrated"] is True
    assert body["source"] == "mdns"
    assert body["old_serial"] == CONNECT_ADDR
    assert body["new_serial"] == "192.168.1.55:41000"
    assert body["candidates"] == ["192.168.1.55:41000"]
    assert body["device"]["serial"] == "192.168.1.55:41000"
    assert body["device"]["last_state"]["model"] == MODEL
    assert body["device"]["last_state"]["online"] is True
    assert body["device"]["wifi_addr"] == "192.168.1.55"

    assert (await adb_lock.occupied(CONNECT_ADDR))["holder"] is None
    assert (await adb_lock.occupied("192.168.1.55:41000"))["holder"] == "tok-d413"
    assert await _bus().exists_key("adb.dev.q.192.168.1.55:41000") is False
    # 旧键上那个 token 已经什么都不是了：续期必须失败，否则「搬锁」只是复制锁
    assert await adb_lock.renew(CONNECT_ADDR, "tok-d413") is False
    assert await adb_lock.release("192.168.1.55:41000", "tok-d413") is True

    kinds = _kinds(fake_adb)
    assert "pair" not in kinds, "刷新地址绝不能顺手重配一次"
    assert kinds.index("mdns") < kinds.index("connect"), kinds
    assert _argv(fake_adb, "connect") == [["connect", "192.168.1.55:41000"]]
    assert "192.168.1.55:41000" in _serials(fake_adb, "getprop")
    rows = await _rows(session)
    assert rows[0].serial == "192.168.1.55:41000"
    # 硬件键**没跟着端口变**：这才是"端口漂移"这四个字的意思（`_drift` 里显式钉住了
    # `ro.serialno`，否则假 adb 会按新 serial 派生出另一个键，这条腿就在测另一台机器）
    assert rows[0].hw_serial == _hw(CONNECT_ADDR)


async def test_refresh_addr_local_host_broadcast_matches_ip(client, make_user, fake_adb) -> None:
    """库里存的是 localhost、广播打的是解析后的回环 IP：归一化之后要认得出是同一台。

    这条腿存在的理由：`connect localhost:40123` 建档时 wifi_addr 会**原样留** `localhost`
    （不解析、不猜测），而 mDNS 那一列是解析后的地址。不归一化的话，这台明明能连的机器
    会被报成「没有广播」——一句听起来像设备不在线、实际是我们自己筛错的话。

    改回来时**仍用库里那一种写法**（`localhost:41000` 而不是 `127.0.0.1:41000`）：与 `.local`
    那一腿同一条规则——库里这个写法在用户手上是可达的，平台不替人换一种写法。
    归一化只用于**认人**，不用于**改写**。
    """
    _boss, hb, pid = await _setup(client, make_user, "aa")
    _state(fake_adb, connect_online=["localhost:40123"], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413aa1", transport="wireless_tls",
                     pair_addr="localhost:37123", connect_addr="localhost:40123")
    assert pr.status_code == 201, pr.text
    dev = pr.json()["device"]
    assert dev["wifi_addr"] == "localhost"

    _bump(fake_adb, devices=[{"serial": "localhost:41000", "state": "device",
                              "model": "fake", "transport_id": "1"}],
          connect_online=["localhost:41000"],
          getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                    "ro.serialno": _hw("localhost:40123")},
          mdns={"check_ok": True, "services": [{"service": "_adb-tls-connect._tcp",
                                                "instance": "Pixel-8-aa",
                                                "host": "127.0.0.1", "port": 41000}]})
    got = await _refresh(client, hb, pid, dev["id"])
    assert got.status_code == 200, got.text
    body = got.json()
    assert body["source"] == "mdns"
    assert body["new_serial"] == "localhost:41000"
    assert body["lock_migrated"] is True


async def test_refresh_addr_localname_broadcast_reports_unmapped(client, make_user, fake_adb) -> None:
    """广播的主机列是 `.local` 名、库里是 IP：如实报「N 条广播主机列对不上」，不说「没有广播」。

    `_adb-tls-connect._tcp` 的**配对口**那一行必须被忽略——把正在配对的端口登记成连接口，
    正是 adb 自己 `ADB_MDNS_AUTO_CONNECT=all` 犯的那个错。本腿故意把配对口塞进清单里，
    它连 unmapped 都不该数进去。
    """
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ab")
    _bump(fake_adb, mdns={"check_ok": True, "services": [
        {"service": "_adb-tls-connect._tcp", "instance": "pixel-8-ab.local",
         "host": "pixel-8-ab.local", "port": 41000},
        {"service": "_adb-tls-pairing._tcp", "instance": "pixel-8-ab",
         "host": "pixel-8-ab.local", "port": 37123},
    ]})
    fake_adb.clear_calls()

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "not_found"
    assert "对不上" in body["message"]
    assert body["details"]["mdns_unmapped"] == 1
    assert body["details"]["host"] == "192.168.1.55"
    assert body["details"]["device_id"] == dev["id"]
    assert "connect" not in _kinds(fake_adb)


async def test_refresh_addr_localname_without_ip_is_adopted(client, make_user, fake_adb) -> None:
    """库里那把 serial 本身就是 `.local` 名时，广播的主机列是解析后的 IP：反向也要认。

    与上一条腿成对：归一化只认「同一个主机名的两种写法」，两个方向都得放行，
    否则「用 mDNS 名建档的人」恰好是享受不到漂移修复的那批。
    """
    _boss, hb, pid = await _setup(client, make_user, "ac")
    name_serial = "pixel-8-ac.local"
    _state(fake_adb, connect_online=[f"{name_serial}:40123"], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413ac1", transport="wireless_tls",
                     pair_addr=f"{name_serial}:37123", connect_addr=f"{name_serial}:40123")
    assert pr.status_code == 201, pr.text
    dev = pr.json()["device"]
    assert dev["wifi_addr"] == name_serial

    _bump(fake_adb, devices=[{"serial": f"{name_serial}:41000", "state": "device",
                              "model": "fake", "transport_id": "1"}],
          connect_online=[f"{name_serial}:41000"],
          getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                    "ro.serialno": _hw(f"{name_serial}:40123")},
          mdns={"check_ok": True, "services": [{"service": "_adb-tls-connect._tcp",
                                                "instance": "pixel-8-ac",
                                                "host": "pixel-8-ac.local", "port": 41000}]})
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["source"] == "mdns"
    # 命中的是 .local 名时**仍用库里那一列**拼地址：这台在用户手上就是这个名字可达，
    # .local 在 Windows 上能不能解析取决于机型与解析器，平台不该赌
    assert body["new_serial"] == "pixel-8-ac.local:41000"


async def test_refresh_addr_no_broadcast(client, make_user, fake_adb) -> None:
    """没广播、也没 USB 通道：说的是「未广播 / 组播不可达 / 不在线」，处置是去设备上读端口。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ad")
    _bump(fake_adb, mdns={"check_ok": True, "services": []}, devices=[])
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "not_found"
    assert "mDNS" in body["message"]
    assert body["details"]["mdns_unmapped"] == 0


async def test_refresh_addr_usb_tls_port_fallback(client, make_user, fake_adb) -> None:
    """没广播但还插着 USB：从 USB 侧读 `service.adb.tls.port` 也能回填。

    钉三件事：取的是 **tls.port** 而不是 `service.adb.port`（后者是 tcpip 那一格，
    取错键等于读一个永远为空的属性）；主机位沿用库里那把 serial 的主机（这条属性只给端口）；
    读属性走的是 **USB transport**（`-s ZY223VLPQA`），不是库里那把已经漂走的无线串号——
    后者在设备上已经没人监听了，拿它读属性就是这条兜底最初 dead code 的形状。
    USB transport 还要认领得起：硬件键必须和档案一致（`ro.serialno` 钉 `_hw(CONNECT_ADDR)`），
    否则「插着的那台凭什么是档案里这台」这个问题没有答案。
    """
    from app.modules.adb_test.pair_services import PROP_TLS_PORT

    assert PROP_TLS_PORT == "service.adb.tls.port"
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ae")
    usb_serial = "ZY223VLPQA"
    _bump(fake_adb, mdns={"check_ok": True, "services": []},
          devices=[{"serial": usb_serial, "state": "device", "model": "fake",
                    "usb": "usb:1-2", "transport_id": "2"},
                   {"serial": "192.168.1.55:41000", "state": "device",
                    "model": "fake", "transport_id": "1"}],
          connect_online=["192.168.1.55:41000"],
          getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                    PROP_TLS_PORT: "41000", "ro.serialno": _hw(CONNECT_ADDR)})
    fake_adb.clear_calls()

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["source"] == "usb_tls_port"
    assert body["new_serial"] == "192.168.1.55:41000"
    assert body["lock_migrated"] is True
    props = {tuple(c["argv"]) for c in fake_adb.calls() if c["cmd"] == "getprop"}
    assert ("-s", usb_serial, "shell", "getprop", PROP_TLS_PORT) in props
    assert usb_serial in _serials(fake_adb, "getprop")


async def test_refresh_addr_usb_non_numeric_port_is_not_read(client, make_user, fake_adb) -> None:
    """USB 读数不是纯数字就当我没读到：没把握的读数不配去改 serial。"""
    from app.modules.adb_test.pair_services import PROP_TLS_PORT

    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "af")
    _bump(fake_adb, mdns={"check_ok": True, "services": []},
          devices=[{"serial": "ZY223VLPQA", "state": "device", "model": "fake",
                    "usb": "usb:1-2", "transport_id": "2"}],
          getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                    PROP_TLS_PORT: "41000/tcp", "ro.serialno": _hw(CONNECT_ADDR)})
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    assert pr.json()["code"] == "not_found"
    assert pr.json()["details"]["mdns_unmapped"] == 0


async def test_refresh_addr_ambiguous_lists_candidates(client, make_user, fake_adb) -> None:
    """同一主机两个无线口：绝不替用户挑，把名单原样回出来让人用 new_addr 指定。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ag")
    _bump(fake_adb, mdns={"check_ok": True, "services": [
        {"service": "_adb-tls-connect._tcp", "instance": "Pixel-A", "host": "192.168.1.55", "port": 41000},
        {"service": "_adb-tls-connect._tcp", "instance": "Pixel-B", "host": "192.168.1.55", "port": 41001},
    ]}, connect_online=["192.168.1.55:41000", "192.168.1.55:41001"])
    fake_adb.clear_calls()
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "ambiguous"
    assert sorted(body["details"]["candidates"]) == ["192.168.1.55:41000", "192.168.1.55:41001"]
    assert body["details"]["source"] == "mdns"
    assert body["details"]["host"] == "192.168.1.55"
    assert "connect" not in _kinds(fake_adb)

    pr = await _refresh(client, hb, pid, dev["id"], new_addr="192.168.1.55:41001")
    assert pr.status_code == 200, pr.text
    assert pr.json()["new_serial"] == "192.168.1.55:41001"
    assert pr.json()["source"] == "manual"


async def test_refresh_addr_unchanged_short_circuits(client, make_user, fake_adb) -> None:
    """找到的地址与库里一致：不 connect、不改表、不动锁，changed=False 且给一句原因。

    这是**正常响应**（幂等重跑的正当形状），所以断言的是 200 + changed=False，
    而不是任何错误码；`lock_migrated` 留 None 说「本轮没搬过」，不是 False 说「搬失败」。
    """
    _boss, hb, pid = await _setup(client, make_user, "ah")
    out = await _pair_ok(client, hb, pid, fake_adb, "d413ah1")
    _bump(fake_adb, mdns={"check_ok": True, "services": [
        {"service": "_adb-tls-connect._tcp", "instance": "Pixel-8", "host": "192.168.1.55", "port": 40123}]})
    fake_adb.clear_calls()

    pr = await _refresh(client, hb, pid, out["device"]["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["changed"] is False
    assert body["lock_migrated"] is None
    assert body["source"] == "mdns"
    assert body["new_serial"] == CONNECT_ADDR
    assert "无需刷新" in body["note"]
    assert "connect" not in _kinds(fake_adb)


async def test_refresh_addr_manual_shape_gate(client, make_user, fake_adb) -> None:
    """手填也要形状门；非法地址一次 adb 都不许发。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ai")
    fake_adb.clear_calls()
    pr = await _refresh(client, hb, pid, dev["id"], new_addr="192.168.1.55")
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "validation_failed"
    assert body["details"]["new_addr"] == "192.168.1.55"
    assert body["details"]["device_id"] == dev["id"]
    assert _kinds(fake_adb) == []


async def test_refresh_addr_rejects_non_address_transport(client, make_user, fake_adb, session) -> None:
    """usb / wireless_mdns 没有「人工回填地址」这件事，且两条的理由各不相同。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "aj")
    fake_adb.clear_calls()

    await _set_row(session, dev["id"], transport="usb")
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    assert pr.json()["details"]["transport"] == "usb"
    assert "USB" in pr.json()["message"]

    await _set_row(session, dev["id"], transport="wireless_mdns")
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    assert pr.json()["details"]["transport"] == "wireless_mdns"
    assert "adb 自己跟随" in pr.json()["message"]
    assert _kinds(fake_adb) == []


async def test_refresh_addr_target_exists_reverts(client, make_user, fake_adb, session) -> None:
    """新地址上正挂着别人的执行锁：本轮不改，serial 原样留在旧值，旧状态也不动。"""
    from app.modules.execution import adb_lock

    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ak")
    assert (await adb_lock.acquire("192.168.1.55:41000", "tok-other"))["acquired"] is True

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["changed"] is False
    assert body["lock_migrated"] is False
    assert "target_exists" in body["note"]
    assert body["device"]["serial"] == CONNECT_ADDR
    assert body["new_serial"] == CONNECT_ADDR
    # 旧锁原封不动：回填失败不能把在途执行的互斥一起弄丢
    assert (await adb_lock.occupied(CONNECT_ADDR))["holder"] is None
    assert (await adb_lock.renew("192.168.1.55:41000", "tok-other")) is True
    rows = await _rows(session)
    assert rows[0].serial == CONNECT_ADDR


async def test_refresh_addr_hw_identity_mismatch_conflicts(client, make_user, fake_adb, session) -> None:
    """端口漂移只改端口不改设备：新地址上报出别的硬件序列号＝那个口上是另一台机器。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "al")
    assert dev["hw_serial"] == _hw(CONNECT_ADDR)
    _bump(fake_adb, getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                              "ro.serialno": "FAKEOTHER000"})

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "conflict"
    det = body["details"]
    assert det["old_hw_serial"] == _hw(CONNECT_ADDR)
    assert det["new_hw_serial"] == "FAKEOTHER000"
    assert det["source"] == "mdns"
    assert det["candidates"] == ["192.168.1.55:41000"]
    assert "端口漂移只改端口不改设备" in body["message"]
    rows = await _rows(session)
    assert rows[0].serial == CONNECT_ADDR
    assert rows[0].hw_serial == _hw(CONNECT_ADDR)


async def test_refresh_addr_placeholder_hw_is_not_a_mismatch(client, make_user, fake_adb) -> None:
    """`????????????` 是 adb 对「此刻读不到硬件键」的固定输出：读不到 ≠ 不是同一台。

    把占位读数当不匹配，会让每次正常漂移刷新都撞上假冲突——那条纪律的代价比它能防的
    错误更大，所以这一格必须放行，且与 `_hw_identity` 排除占位的口径同源。
    """
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "am")
    _bump(fake_adb, getprops={"ro.product.model": MODEL, "ro.build.version.sdk": "30",
                              "ro.serialno": "?" * 12})
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["changed"] is True
    # 读不到就保留旧键，不许把占位串写进档案冒充硬件身份
    assert body["device"]["hw_serial"] == _hw(CONNECT_ADDR)


async def test_refresh_addr_serial_already_claimed_is_idempotent(client, make_user, fake_adb) -> None:
    """新地址已被项目里另一行认领：不改动本行，并把那一行原样回出去。

    两行抢同一枚按 serial 命名的执行锁是必炸的（并发跑同一台设备）。这一格同时是
    「上一轮已经搬完」的幂等重跑形状：前端据此直接跳到那台设备，而不是再点一次刷新。
    """
    _boss, hb, pid = await _setup(client, make_user, "an")
    a = await _pair_ok(client, hb, pid, fake_adb, "d413an-a")
    _state(fake_adb, connect_online=["192.168.1.55:41000"], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413an-b", transport="wireless_tls",
                     connect_addr="192.168.1.55:41000")
    assert pr.status_code == 201, pr.text
    b = pr.json()["device"]
    assert b["serial"] == "192.168.1.55:41000"

    await _drift(fake_adb, 41000)
    pr = await _refresh(client, hb, pid, a["device"]["id"])
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["changed"] is False
    assert body["lock_migrated"] is None
    assert body["device"]["id"] == b["id"]
    assert "两行会抢同一把执行锁" in body["note"]
    # note 报的是**认领那一行**的名字（hit），不是本行——前端据此让用户跳到那台设备
    assert b["name"] in body["note"]
    assert a["device"]["name"] not in body["note"]


async def test_refresh_addr_connect_failure_keeps_everything(client, make_user, fake_adb, session) -> None:
    """新地址连不上：serial 保持原值、锁键不动、库一行不写，并把候选/来源并回错误详情。

    「改 serial 之前先重验」这条纪律的可执行证明就是这条腿：如果实现把赋值挪到验证之前，
    这里的库上串号会变成新地址。details 里并回的四格是下一步判断的全部依据。
    """
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ao")
    _bump(fake_adb, connect_fail=["192.168.1.55:41000"], devices=[])

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 422, pr.text
    body = pr.json()
    assert body["code"] == "connect_failed"
    det = body["details"]
    assert det["source"] == "mdns"
    assert det["candidates"] == ["192.168.1.55:41000"]
    assert det["old_serial"] == CONNECT_ADDR
    assert det["device_id"] == dev["id"]
    rows = await _rows(session)
    assert rows[0].serial == CONNECT_ADDR
    assert rows[0].last_state["model"] == MODEL


async def test_refresh_addr_recycled_row_needs_restore(client, make_user, fake_adb) -> None:
    """回收站里的行要先恢复：报的是「在回收站，请先恢复」而不是裸「不存在」。"""
    _boss, hb, pid, dev = await _seed_drifted(client, make_user, fake_adb, "ap")
    recycle = await client.post(f"/api/v1/adb-devices/{dev['id']}/delete",
                                json={"project_id": pid}, headers=hb)
    assert recycle.status_code == 200, recycle.text

    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 404, pr.text
    assert pr.json()["code"] == "not_found"
    assert "回收站" in pr.json()["message"]

    restore = await client.post(f"/api/v1/adb-devices/{dev['id']}/restore",
                                json={"project_id": pid}, headers=hb)
    assert restore.status_code == 200, restore.text
    pr = await _refresh(client, hb, pid, dev["id"])
    assert pr.status_code == 200, pr.text
    assert pr.json()["changed"] is True


async def test_refresh_addr_unknown_device_and_cross_project(client, make_user, fake_adb) -> None:
    """不存在的 id 与别的项目的 id 同码同文案：不泄露这行存在。"""
    _boss_a, hb_a, pid_a = await _setup(client, make_user, "aq")
    _boss_b, hb_b, pid_b = await _setup(client, make_user, "ar")
    out = await _pair_ok(client, hb_a, pid_a, fake_adb, "d413aq1")

    for hb, pid in ((hb_a, pid_a), (hb_b, pid_b)):
        pr = await _refresh(client, hb, pid, "no-such-device")
        assert pr.status_code == 404, pr.text
        assert pr.json()["code"] == "not_found"
        assert pr.json()["message"] == "ADB 设备不存在"

    fake_adb.clear_calls()
    pr = await _refresh(client, hb_b, pid_b, out["device"]["id"])
    assert pr.status_code == 404, pr.text
    assert fake_adb.calls() == [], "404 的-device 一条 adb 都不该发"


async def test_refresh_addr_private_row_invisible_to_plain_member(client, make_user, fake_adb) -> None:
    """私有行 + 非项目管理员：可见性门把它判成「不存在」，列表与详情口径一致。

    钉两刀是因为只钉详情会漏：列表用 `visible_clause`、详情用 `assert_row_visible`，
    两份实现一旦分叉，用户就能从列表点进一条「不存在」的记录。
    """
    boss, hb, pid = await _setup(client, make_user, "as")
    _state(fake_adb, connect_online=[CONNECT_ADDR], pair={"ok": True})
    pr = await _pair(client, hb, pid, name="d413as1", transport="wireless_tls",
                     connect_addr=CONNECT_ADDR, project_public=False)
    assert pr.status_code == 201, pr.text
    dev = pr.json()["device"]
    assert dev["project_public"] is False
    assert dev["owner_id"] == boss.id

    peer, hp = await make_user("d413as-peer" + pid[:4])
    add = await client.put(f"/api/v1/projects/{pid}/members/{peer.id}",
                           json={"role_code": "MEMBER"}, headers=hb)
    assert add.status_code == 200, add.text

    lst = await client.get("/api/v1/adb-devices", params={"project_id": pid}, headers=hp)
    assert lst.status_code == 200, lst.text
    assert dev["id"] not in [i["id"] for i in lst.json()["items"]]
    pr = await _refresh(client, hp, pid, dev["id"])
    assert pr.status_code == 404, pr.text
    # 反面对照：同一行放成公共之后，同一位成员就能走到业务门（不再是 404）
    patch = await client.patch(f"/api/v1/adb-devices/{dev['id']}",
                               json={"project_id": pid, "project_public": True}, headers=hb)
    assert patch.status_code == 200, patch.text
    pr = await _refresh(client, hp, pid, dev["id"])
    assert pr.status_code != 404, pr.text
