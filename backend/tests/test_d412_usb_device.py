"""D412 USB 写入口（计划 §3 裁定 D412-a/b，验收在 §11 批次 C 那一行）。

验收原话两条：**USB 假设备端到端建档 + 跑通一步 shell**，且 **`connect` 全程未被调用
（断言在案）**。"断言在案"四个字是关键——静态读 `connect_plan` 的 usb 格只能证明那一格
没有 connect，证不了建档、测试连接、执行核三条消费链没有各自偷偷补一发。所以本文件的
阴性断言全部数假 adb 的调用留痕（`fake_adb.calls()`），并且每一条都配**同命名空间**的
阳性对照（同一批假设备、同一组计数器，网络通路必须数到 connect）——否则 0 只证明计数器
没在工作。

本卡同时改掉一列两义：`connect_type` 从今往后是 `transport` 的**投影**（D410-a 定的
「人说的是通路，粗分类是它的投影」）。四格映射 + 两种表态分开处理：

- **没发表态**（请求里没有 connect_type）→ 静默派生。老客户端零改动同义。
- **明发了且与派生值矛盾** → 422 响亮拒。这是 D14 那句"不静默改写成 WIFI"里唯一还成立
  的纪律；翻案翻掉的是"整格封锁"，不是这条诚实纪律。

`wifi_addr` 跟着改口径：只有**地址型通路**（tcpip / wireless_tls）才有地址可提，usb 与
wireless_mdns 落 None。老写法 `wifi_addr or _wifi_addr_from_serial(serial)` 对不含冒号的
值回退成整串原值 ⇒ USB 行会躺一个设备串号在"地址"列里，消费方（卡片回落显示、端口漂移
的同主机认领）拿它当地址用就是说谎。

`_connect_type_of` 的 usb 格在改之前恒回 `"wifi"`（`create_device_row` 硬写），所以本文件
第一条投影腿在改前必然红——它不是"顺便补的覆盖"，而是本卡口径变更的正对照。
"""
from __future__ import annotations

import hashlib
import os

import pytest
from httpx import AsyncClient

from app.core.config import get_settings


# 与 scripts/fake_device/fake_adb.py 的 _hw_serial_of 同源：期望值在这里**重算**，
# 不抄测试作者算出来的字面量（哈希一改，抄的字面量就悄悄过期）。
def _hw(serial: str) -> str:
    return "FAKE" + hashlib.sha1(serial.encode("utf-8")).hexdigest()[:8].upper()


@pytest.fixture()
def fake_adb():
    """默认**空清单**的假 adb：每台设备由腿自己摆上电。

    建档的腿不能开箱带一台——否则"这台是被建出来的"和"这台是夹具送的"分不清。
    换假 adb 二进制必须清 adb_probe 的 TTL 缓存（那份读数是上一枚二进制的健康度，
    90s TTL 比一条腿长），照抄 test_d403_discover 的口径。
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


async def _setup(client: AsyncClient, make_user, tag: str):
    boss, hb = await make_user("d412boss" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "d412p" + tag},
                             headers=hb)).json()["id"]
    return boss, hb, pid


def _kinds(mgr) -> list[str]:
    return [c["cmd"] for c in mgr.calls()]


async def _mk_case(client, h, pid, name, serial, steps=None) -> str:
    mod = await client.post("/api/v1/adb-modules", json={"project_id": pid, "name": "m" + name},
                            headers=h)
    assert mod.status_code == 201, mod.text
    case = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "module_id": mod.json()["id"], "name": name,
        "steps": steps or [{"id": "s1", "type": "home", "pre_wait_ms": 0}],
        "default_device": serial}, headers=h)
    assert case.status_code == 201, case.text
    return case.json()["id"]


# ══════════ 一、投影表：connect_type 是 transport 的函数（纯函数）══════════
def test_connect_type_is_a_projection_of_every_transport() -> None:
    """四格全钉。`("usb","usb")` 那格是本卡的正对照：改之前服务层硬写 wifi，必红。

    钉的是**四格全表**而不是"usb 变了"：只钉 usb 一格，`return "usb" if t=="usb" else "wifi"`
    写反成 `!=` 也能绿两条（tcpip 照样 wifi）。逐格取样才让三格网络通路真的被检查过。
    """
    from app.modules.adb_test.device_services import _connect_type_of

    assert [(t, _connect_type_of(t)) for t in ("tcpip", "wireless_tls", "wireless_mdns", "usb")] \
        == [("tcpip", "wifi"), ("wireless_tls", "wifi"),
            ("wireless_mdns", "wifi"), ("usb", "usb")]


def test_connect_type_projection_covers_the_whole_word_table() -> None:
    """词表防漂移：投影必须对 `CONNECT_TYPES`/`TRANSPORTS` 的**每一个**值都有定义。

    手写四格清单数的是"我想到的通路"，这条数的是"代码里存在的通路"。将来加第五条通路
    （比如未来某版的 mDNS over USB 之类）而忘了想它的粗分类，这条会红着提醒，而不是
    让新通路的行悄悄落在 wifi 上。
    """
    from app.modules.adb_test.device_services import _connect_type_of
    from app.modules.adb_test.models import CONNECT_TYPES, TRANSPORTS

    assert set(CONNECT_TYPES) == {_connect_type_of(t) for t in TRANSPORTS}


def test_wifi_addr_only_exists_for_address_shaped_transports() -> None:
    """serial 的取值域跟着 transport 变（§4.1），所以只有两格提得出地址。

    三件事各钉一次：
    - **派生**：tcpip/wireless_tls 从 `ip:port` 提主机；usb/mdns 落 None，
      而不是把串号或实例名当地址塞进去（那正是改前的行为）。
    - **显式值优先**：调用方给了 wifi_addr 就原样收（§4.5 允许手填），
      但**非地址型通路给了显式值也不在这里拦**——那是客户端的明确表态，
      本卡的口径是"不替用户编地址"，不是"审用户的地址"。
    - **`Pixel-3a:_adb-tls-connect._tcp` 这种带冒号的实例名**：按冒号切会切出个
      假主机名 `Pixel-3a`，这条样本就是钉住它不发生的。
    """
    from app.modules.adb_test.device_services import _wifi_addr_of

    assert _wifi_addr_of("tcpip", "192.168.1.50:5555", None) == "192.168.1.50"
    assert _wifi_addr_of("wireless_tls", "192.168.1.61:43127", None) == "192.168.1.61"
    assert _wifi_addr_of("usb", "R58N123ABC", None) is None
    assert _wifi_addr_of("wireless_mdns", "Pixel-3a:_adb-tls-connect._tcp", None) is None
    assert _wifi_addr_of("wireless_mdns", "192.168.1.99:43000", None) is None
    # 显式值优先于派生（两条通路同一份显式值，证明"优先"与通路无关）
    assert _wifi_addr_of("tcpip", "192.168.1.50:5555", "10.0.0.9") == "10.0.0.9"
    assert _wifi_addr_of("usb", "R58N123ABC", "10.0.0.9") == "10.0.0.9"


# ══════════ 二、建档：USB 假设备端到端 + connect 计数 == 0 ══════════
async def test_usb_device_creates_with_zero_connect_calls(client, make_user,
                                                          fake_adb) -> None:
    """§11 C 批验收的主腿：建档一台 USB 假设备，201，且全程一个 connect 都没发。

    建档走的是 ensure_transport 发 usb 格的 verbs（get_state），所以 get-state 必须 ≥1——
    这条同时证明"没 connect"不是因为"什么都没发就当成功"。枚举命中 + 状态 ready 即已验证
    （D412-a），不需要 connect 那一步。
    """
    _, h, pid = await _setup(client, make_user, "A")
    serial = "R58N123ABC"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device",
                                     "usb": "1-2", "transport_id": "7"}]})

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "插线上的真机", "serial": serial, "transport": "usb"},
        headers=h)
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["transport"] == "usb"
    assert d["connect_type"] == "usb", "D412-a：投影落 usb（改前这里是硬写的 wifi）"
    assert d["wifi_addr"] is None, "USB 行没有地址这一说，别拿串号冒充"
    assert d["hw_serial"] == _hw(serial)
    assert d["last_state"]["online"] is True
    assert d["last_state"]["model"] == "Pixel 3a (fake)"

    kinds = _kinds(fake_adb)
    assert kinds.count("connect") == 0, f"USB 建档里出现 connect（adb 会把串号当主机名）：{kinds}"
    assert kinds.count("disconnect") == 0, f"USB 建档没有 transport 可拆：{kinds}"
    assert kinds.count("get-state") >= 1, f"没读过状态就 201 = 假绿：{kinds}"


async def test_usb_write_gate_still_demands_a_real_transport(client, make_user,
                                                             fake_adb) -> None:
    """「枚举命中 + ready 才允许入库」的否定面：设备不在清单里 → 422，不是 201。

    D412-a 把验证动作从 connect 换成枚举命中，不等于取消验证。这条也是 D412-b 的
    阳性对照：它证明上一条的 201 来自真读到的 get-state，而不是 usb 格被实现成"直接放行"。
    """
    _, h, pid = await _setup(client, make_user, "B")
    fake_adb.set_state({"devices": []})

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "没插线", "serial": "R58NNOPE", "transport": "usb"},
        headers=h)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "connect_failed", body
    assert body["details"]["transport"] == "usb", body
    # 病历要落在状态档上（不是笼统的"连不上"），排错抽屉按它出「拔插一次线」那类指引
    assert body["details"]["auth_state"] in ("offline", "unknown"), body
    assert _kinds(fake_adb).count("connect") == 0, "连不上的 USB 也绝不许拿 connect 碰运气"


async def test_unauthorized_usb_device_is_rejected_with_the_auth_hint(client, make_user,
                                                                      fake_adb) -> None:
    """授权没点的 USB：422 把「去设备上点允许」递出去，而不是静默建成一台离线设备。

    D14 时代 USB 走不到这里（一期 422 挡在门口），所以这一格的病历质量是本卡新账。
    unauthorized 与"连不上"是两种处置，合成一句"连接失败"就白做了 D403 的六档。
    """
    _, h, pid = await _setup(client, make_user, "C")
    serial = "R58NAUTH01"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "unauthorized", "usb": "1-3"}]})

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "没授权", "serial": serial, "transport": "usb"}, headers=h)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["details"]["auth_state"] == "unauthorized", body
    assert body["details"]["error_kind"] == "auth", body
    assert "允许 USB 调试" in body["message"], body["message"]


# ══════════ 三、矛盾表态：明发的 connect_type 与派生值不一致 → 422 ══════════
async def test_explicit_connect_type_contradicting_transport_is_rejected(
        client, make_user, fake_adb) -> None:
    """`connect_type=usb` + 默认 transport=tcpip：422 且把派生值说出口。

    为什么不是"静默按 transport 派生"：D14 注释当年点名禁止的就是静默改写成 WIFI。
    details 三枚键（发的值 / 通路 / 派生值）是让调用方一眼看见该改哪一列，
    只回一句"参数不合法"等于让人猜。
    """
    _, h, pid = await _setup(client, make_user, "D")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.70:5555", "state": "device"}]})

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "自相矛盾", "serial": "192.168.1.70:5555",
        "connect_type": "usb"}, headers=h)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "validation_failed", body
    assert body["details"] == {"connect_type": "usb", "transport": "tcpip",
                               "connect_type_derived": "wifi"}, body


async def test_explicit_connect_type_agreeing_with_transport_is_accepted(
        client, make_user, fake_adb) -> None:
    """正向半边：明发且**与派生值一致**照常 201（USB 与网络各一次）。

    少了这条，上一条的 422 可以靠"凡是明发 connect_type 一律拒"实现——那是把
    老客户端（老界面今天就明发 `connect_type: "wifi"`）一起打死。
    """
    _, h, pid = await _setup(client, make_user, "E")
    fake_adb.set_state({"devices": [
        {"serial": "192.168.1.71:5555", "state": "device"},
        {"serial": "R58NOK0001", "state": "device", "usb": "1-4"}]})

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "明说无线", "serial": "192.168.1.71:5555",
        "connect_type": "wifi"}, headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["connect_type"] == "wifi"

    r2 = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "明说USB", "serial": "R58NOK0001",
        "connect_type": "usb", "transport": "usb"}, headers=h)
    assert r2.status_code == 201, r2.text
    assert r2.json()["connect_type"] == "usb"
    # 门只在 HTTP 层：import 走 create_device_row，投影照样落对（D403 的批量入口没有
    # "明发 connect_type"这回事，所以它只验投影、不验门）
    assert r2.json()["wifi_addr"] is None


async def test_discovered_usb_row_imports_as_usb_without_connect(
        client, make_user, fake_adb) -> None:
    """发现层把带 `usb:` 列的那一行建议成 usb，import 后落库也是 usb——且不 connect。

    判据是 adb 自己给的证据（`-l` 的 `usb:` 列只在 USB transport 出现，§2.2），不是串号
    形状猜测。同一次枚举里配一条**没有** `usb:` 列的网络行做同命名空间阳性对照：
    两行都建议成 usb 说明读的是列，两行都建议成 tcpip 说明压根没读列。
    """
    _, h, pid = await _setup(client, make_user, "F")
    usb_serial = "R58NFOUND1"
    net_serial = "192.168.1.72:5555"
    fake_adb.set_state({"devices": [
        {"serial": usb_serial, "state": "device", "usb": "1-1.2", "transport_id": "11"},
        {"serial": net_serial, "state": "device", "transport_id": "12"}]})

    disc = await client.get("/api/v1/adb-devices/discover",
                            params={"project_id": pid, "include_mdns": "false"}, headers=h)
    assert disc.status_code == 200, disc.text
    items = {i["serial"]: i for i in disc.json()["items"]}
    assert items[usb_serial]["suggested_transport"] == "usb", disc.json()["items"]
    assert items[net_serial]["suggested_transport"] == "tcpip", disc.json()["items"]

    fake_adb.clear_calls()
    imp = await client.post("/api/v1/adb-devices/import", json={
        "project_id": pid,
        "items": [{"serial": usb_serial, "transport": items[usb_serial]["suggested_transport"]},
                  {"serial": net_serial, "transport": items[net_serial]["suggested_transport"]}]},
        headers=h)
    assert imp.status_code == 201, imp.text
    body = imp.json()
    assert body["failed"] == 0, body
    rows = {x["serial"]: x for x in body["results"]}
    assert rows[usb_serial]["device"]["connect_type"] == "usb"
    assert rows[usb_serial]["device"]["wifi_addr"] is None
    assert rows[net_serial]["device"]["connect_type"] == "wifi"
    assert rows[net_serial]["device"]["wifi_addr"] == "192.168.1.72"

    kinds = _kinds(fake_adb)
    assert kinds.count("connect") == 1, f"这批里只有网络那一行该 connect：{kinds}"


# ══════════ 四、消费链：跑通一步 shell + 测试连接 + 重连 ══════════
async def test_usb_case_runs_a_shell_step_without_any_connect(client, make_user,
                                                              fake_adb) -> None:
    """§11 C 批验收的第二半：USB 行跑通一步 shell，全链 connect == 0。

    建档绿不代表执行核读了行上的 transport（第十三道"能力被派发"）。shell 步骤是刻意选的：
    它真发 `adb -s <serial> shell getprop …`，能同时证明建连段没把设备弄坏、命令真的到了
    那台 USB 假设备（stdout 里能看到假机型的回显）。
    """
    _, h, pid = await _setup(client, make_user, "G")
    serial = "R58NSHELL01"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device", "usb": "1-5"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "跑 shell 的 USB 机", "serial": serial, "transport": "usb"},
        headers=h)
    assert d.status_code == 201, d.text
    cid = await _mk_case(client, h, pid, "读一次机型", serial, steps=[
        {"id": "sh1", "type": "shell", "config": {"cmd": "getprop ro.product.model"}}])

    fake_adb.clear_calls()
    run = await client.post(f"/api/v1/adb-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert run.status_code == 200, run.text
    body = run.json()
    assert body["ok"] is True, f"USB 用例执行应成功：{body.get('error')}"
    assert body["passed"] is True, body
    rows = {c["id"]: c for c in body["commands"]}
    assert rows["sh1"]["status"] == "pass", rows["sh1"]
    assert "Pixel 3a (fake)" in str(rows["sh1"]["detail"]["stdout"]), rows["sh1"]

    kinds = _kinds(fake_adb)
    assert kinds.count("connect") == 0, f"USB 用例执行里出现 connect：{kinds}"
    # 留痕的 `cmd` 是 shell **之后**的第一个词（getprop），分诊靠 `mode`：
    # 数 `cmd == "shell"` 会恒得 0，那条断言就变成对尺子的信仰（fake_adb 的 mode 分派）。
    shells = [c for c in fake_adb.calls() if c["mode"] == "shell"]
    assert [c["cmd"] for c in shells][:1] == ["getprop"], f"shell 步骤根本没发出去：{shells}"
    assert shells[0]["serial"] == serial, f"shell 发给了别的设备：{shells[0]}"


async def test_device_test_endpoint_for_usb_row_never_connects(client, make_user,
                                                                fake_adb) -> None:
    """卡片「测试连接」按行上的通路验证：USB 行 ok=True 且 connect == 0。

    这条是三条消费链里最容易被忘的一条——它复用的就是 `_connect_verify`，改 usb 格的
    verbs 时它自动受益，但"自动受益"和"有人保证了"是两件事：将来谁在这里补一句
    `await adb_connect(...)` 兜底，只有这条腿会红。
    """
    _, h, pid = await _setup(client, make_user, "H")
    serial = "R58NTEST0001"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device", "usb": "1-6"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "测试连接的 USB 机", "serial": serial, "transport": "usb"},
        headers=h)
    assert d.status_code == 201, d.text

    fake_adb.clear_calls()
    r = await client.post(f"/api/v1/adb-devices/{d.json()['id']}/test",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["connected"] is True, body
    assert body["transport"] == "usb"
    assert body["auth_state"] == "ready"
    kinds = _kinds(fake_adb)
    assert kinds.count("connect") == 0, f"USB 的测试连接里出现 connect：{kinds}"


# ══════════ 五、重连不许把地址列写谎 ══════════
async def test_reconnect_clears_wifi_addr_on_a_non_address_transport(client, make_user,
                                                                     fake_adb) -> None:
    """重连时 `wifi_addr` 按通路**显式清空**，而不是靠"新 serial 里没冒号所以不会覆盖"。

    老写法是 `if ":" in serial: d.wifi_addr = _wifi_addr_from_serial(serial)`。两个洞：
    ① dns-sd 实例名**可以**带冒号（`Pixel-3a:_adb-tls-connect._tcp`），那条式子会拿冒号
       左边编出一个假主机名存进地址列；
    ② 反过来，非地址型通路本来躺着的历史值不会被清掉——列里留一个过期地址比留 None 更难查。
    所以本卡把 usb 行的这一列先改成 None，再对**带冒号的 mdns 实例名**跑一次重连，
    两次读数都必须是 None。
    """
    _, h, pid = await _setup(client, make_user, "I")
    usb_serial = "R58NCLEAR001"
    fake_adb.set_state({"devices": [{"serial": usb_serial, "state": "device", "usb": "1-7"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "地址列该空的机", "serial": usb_serial, "transport": "usb"},
        headers=h)
    assert d.status_code == 201, d.text
    assert d.json()["wifi_addr"] is None
    # 手工在库里补一个"历史遗留地址"（模拟改口径之前建的那行），重连必须把它抹掉
    from app.core.db import get_sessionmaker
    from app.modules.adb_test.models import AdbDevice

    async with get_sessionmaker()() as s:
        row = await s.get(AdbDevice, d.json()["id"])
        assert row is not None
        row.wifi_addr = "10.9.9.9"
        await s.commit()

    fake_adb.clear_calls()
    r = await client.post(f"/api/v1/adb-devices/{d.json()['id']}/reconnect",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["wifi_addr"] is None, "非地址型通路重连后地址列必须回到 None"
    kinds = _kinds(fake_adb)
    assert kinds.count("connect") == 0, f"USB 重连里出现 connect：{kinds}"


async def test_reconnect_does_not_mint_a_hostname_from_a_mdns_instance(client, make_user,
                                                                       fake_adb) -> None:
    """带冒号的 dns-sd 实例名重连：地址列不能被切出 `Pixel-3a` 这种编造主机名。

    这是上一条的另一半（同一处代码的第二个洞），单独一条腿是因为它要的是**输入形状**
    而不是"通路是非地址型"——冒号还在，老式子的 if 分支会照常进。
    """
    from app.modules.adb_test.device_services import _wifi_addr_from_serial

    instance = "Pixel-3a:_adb-tls-connect._tcp"
    # 先证明冒号切分器本身确实会切出东西（阳性对照）：否则下面那条 None 什么也没钉住
    assert _wifi_addr_from_serial(instance) == "Pixel-3a"

    _, h, pid = await _setup(client, make_user, "J")
    fake_adb.set_state({
        "devices": [{"serial": instance, "state": "device"}],
        "mdns": {"check_ok": True, "services": [
            {"service": "_adb-tls-connect._tcp", "instance": instance,
             "host": "192.168.1.77", "port": 43100}]},
    })
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "实例名机", "serial": instance,
        "transport": "wireless_mdns"}, headers=h)
    assert d.status_code == 201, d.text
    assert d.json()["wifi_addr"] is None

    r = await client.post(f"/api/v1/adb-devices/{d.json()['id']}/reconnect",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["wifi_addr"] is None, "拿实例名左边当主机名是编出来的地址"


# ══════════ 六、状态解析：`usb:` 列归属（D412 的判据来源）══════════
def test_device_row_usb_flag_comes_from_the_usb_column_not_the_serial() -> None:
    """`DeviceRow.usb` 认的是 `-l` 给了 `usb:` 列，不认串号形状。

    三条同批样本：① USB（有列，无冒号串号）→ True；② tcpip（无列，有冒号串号）→ False；
    ③ **带冒号的实例名且无 `usb:` 列** → False。少了 ③，"serial 里有冒号就算 USB"
    这种写法也能绿前两条，而它会把无线调试的机器全登记成插线上的。
    """
    from app.modules.execution.adb_state import parse_device_row

    usb = parse_device_row("R58N123ABC         device usb:1-2 product:redfin "
                           "model:Pixel_4a device:redfin transport_id:21")
    net = parse_device_row("192.168.1.50:5555    device product:redfin "
                           "model:Pixel_4a device:redfin transport_id:22")
    inst = parse_device_row("Pixel-3a:_adb-tls-connect._tcp device transport_id:23")

    assert usb is not None and usb.usb is True and usb.transport_id == "21"
    assert net is not None and net.usb is False
    assert inst is not None and inst.usb is False, "实例名里的冒号不是 USB 证据"


def test_usb_column_is_read_by_key_not_by_position() -> None:
    """`usb:` 放在 model 之前也要读得出来：本机没有真 USB transport，列位**没取到证**。

    fake 的列序是自己定的（product/model/device/usb，见 fake_adb._row_extras 的注释），
    真机若把 usb 放在别处，按列序解析的读法会静默读错——而那条腿今天会是绿的，因为
    夹具就是按那个顺序打的。所以这条刻意把 usb 摆在 model 前面，钉住"按 key:value 词读"。
    """
    from app.modules.execution.adb_state import parse_devices_detailed

    rows = {r.serial: r for r in parse_devices_detailed(
        "List of devices attached\n"
        "R58NCOL00001         device usb:2-1 model:Pixel_4a transport_id:31\n"
        "R58NCOL00002         device model:Pixel_4a transport_id:32\n"
        "R58NCOL00003\tdevice\n"
        "\n")}
    assert rows["R58NCOL00001"].usb is True
    assert rows["R58NCOL00001"].model == "Pixel_4a"
    assert rows["R58NCOL00001"].transport_id == "31"
    # 阳性对照就在同一批：没有 usb: 那两行必须 False（窄格式那行也不能因为"读不到"而 KeyError）
    assert rows["R58NCOL00002"].usb is False
    assert rows["R58NCOL00003"].usb is False
