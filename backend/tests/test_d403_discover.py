"""D403 发现层（计划 §7）：`GET /adb-devices/discover` + `POST /adb-devices/import`。

七件事各有一条钉，都是真机上最容易骗人的形状：

1. **「这条路没探」与「这台没设备」必须是两个形状**（§2.9 反复点名的假阴性）。所以
   mDNS 不可用时断言的是 `mdns_probed=true` + `mdns_ok=false` + 一条 hint，而不是
   "items 为空"——空数组配上"发现层根本没起"就是骗人。
2. **两路合并要去重**：同一台既在 `devices -l` 又在 `mdns services` 里只能有一条。
3. **不自动 connect、不美化状态**：unauthorized 原样报 unauthorized（阳性对照，
   证明前面每一条 `connectable=true` 不是"实现把状态全涂绿了"）。
4. **配对口不是连接口**：`_adb-tls-pairing._tcp` 只报数量、不列候选（§2.9 骂的
   `ADB_MDNS_AUTO_CONNECT=all` 就是把配对口当设备连），而 `_adb-tls-connect._tcp`
   必须照常列出来——过滤规则两个方向都要钉。
5. **§4.3 冲突门在 import 里照样拦**，且逐条不整批回滚——发现到 5 台、1 台没授权是
   常态，回滚掉已连上的 4 台会让人重做 4 次 connect。
6. **路由顺序**：Starlette 先注册先匹配，`/adb-devices/discover` 必须排在
   `/adb-devices/{device_id}` 之前，否则"发现层没起"会被说成"设备不存在"。
7. **解析层**：`mdns services` 的列形比想象中野（实例名可空、可带空格、host:port
   可能并成一列、制表符与空白两种分列），解析只在 `adb_state` 一处（唯一解析点纪律）。
"""
from __future__ import annotations

import os

import pytest
from httpx import AsyncClient

from app.core.config import get_settings


@pytest.fixture()
def fake_adb():
    """发现层用的假 adb：默认**一台都没有**，每条腿自己摆清单。

    与 test_adb_device.py 那枚夹具的差别只在默认形状——建档的腿要"开箱即有一台在线"，
    而发现层每条断言问的都是"这台是怎么被认出来的"，起点必须是空清单，否则
    "发现层报出一台"到底是夹具送的还是它自己探到的就分不清了。

    另外两件事：
    - 锁总线照抄 test_adb_device：心跳与建连都用 get_bus()，不换 fakeredis 会串台。
    - 清 `adb_probe` 的 TTL 缓存：那份读数是「这台执行机的 adb 版本 + mDNS 可用性」，
      每条腿换一个假 adb 二进制，留着上一轮的读数就是让产品拿**另一个二进制**的
      健康度做今天的闸门判定（90s TTL 比一条腿长）。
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
    boss, hb = await make_user("d403boss" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "d403p" + tag},
                             headers=hb)).json()["id"]
    return boss, hb, pid


def _mdns(svc: str = "_adb._tcp", inst: str = "Pixel-7",
          host: str = "192.168.1.99", port: int = 43000) -> dict:
    """一条能连的 mDNS 记录（默认值就是取证到的 PT 37 形态）。"""
    return {"check_ok": True,
            "services": [{"service": svc, "instance": inst, "host": host, "port": port}]}


_MDNS_DOWN = {"check_ok": False, "services": []}


async def _mk(client, h, pid, name, serial, **kw) -> dict:
    """建档一条腿（假设备要先"允许 connect 把它接上"，否则 get-state 说没有这台）。"""
    body = {"project_id": pid, "name": name, "serial": serial}
    body.update(kw)
    r = await client.post("/api/v1/adb-devices", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _discover(client, h, pid, **params) -> dict:
    r = await client.get("/api/v1/adb-devices/discover",
                         params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _item(body: dict, serial: str) -> dict:
    for it in body["items"]:
        if it["serial"] == serial:
            return it
    raise AssertionError("发现层没报出 " + serial + "，实际："
                         + repr([(i["serial"], i["source"]) for i in body["items"]]))


# —— ① 解析层：`adb mdns services` 的野列形 ——————————————————————————

def test_mdns_parser_tab_columns_keeps_empty_instance():
    """制表符分列保留空字段：第二行的 instance 是**真·空列**，不是解析漏了。

    阳性对照（第一行有实例名）与阴性样本（第二行没有）在同一批里——只看第二行拿到
    None 什么也证明不了，那也可能只是解析器压根不读 instance 这一列。
    """
    from app.modules.execution.adb_state import parse_mdns_services

    rows = parse_mdns_services(
        "List of discovered mdns services\n"
        "_adb._tcp\tPixel-7\t192.168.1.23\t42611\n"
        "_adb._tcp\t\t192.168.1.24\t5555\n"
        "\n"
        "adb server version (41) doesn't match this client\n")
    assert [r.service for r in rows] == ["_adb._tcp", "_adb._tcp"]
    assert (rows[0].instance, rows[0].host, rows[0].port) == ("Pixel-7", "192.168.1.23", 42611)
    assert (rows[1].instance, rows[1].host, rows[1].port) == (None, "192.168.1.24", 5555)


def test_mdns_parser_instance_with_space_and_merged_host_port():
    """实例名可以带空格（`Pixel 7`）；有的版本把 host 与 port 并成一列。"""
    from app.modules.execution.adb_state import parse_mdns_services

    rows = parse_mdns_services(
        "_adb._tcp\tPixel 7\t192.168.1.30\t41000\n"
        "_adb._tcp\tPixel 8\t192.168.1.31:41001\n")
    assert (rows[0].instance, rows[0].host, rows[0].port) == ("Pixel 7", "192.168.1.30", 41000)
    assert (rows[1].instance, rows[1].host, rows[1].port) == ("Pixel 8", "192.168.1.31", 41001)


def test_mdns_parser_whitespace_columns_and_empty_shapes():
    """空白分列（3 列 = 无实例名）也要读得动；空清单/None/只有表头都给空表。"""
    from app.modules.execution.adb_state import parse_mdns_services

    rows = parse_mdns_services("_adb._tcp 192.168.1.35 5555\n")
    assert [(r.instance, r.host, r.port) for r in rows] == [(None, "192.168.1.35", 5555)]
    assert parse_mdns_services("") == []
    assert parse_mdns_services(None) == []
    # 真机空清单也只有表头 + 空行：直接数非空行会恒得 1，这正是 D401 计数改走解析器的理由
    assert parse_mdns_services("List of discovered mdns services\n\n") == []


# —— ② 路由顺序：静态段不许被 {device_id} 吃掉 ————————————————————————

def test_discover_route_precedes_device_id_param(app) -> None:
    """`/adb-devices/discover` 必须排在 `/adb-devices/{device_id}` 之前。

    Starlette 先匹配先赢。顺序倒过来时 discover 落进 `{device_id}`，用户看到 404
    「设备不存在」——把"发现层没起"说成"你没这台设备"。

    为什么读 `flatten_routes` 而不是 `app.routes`（我第一版写的就是后者）：fastapi 0.162 把
    `include_router` 包成 `_IncludedRouter`，`app.routes` 只剩 16 条外壳，一条 APIRoute
    都不在里面——那句 `assert "/adb-devices/discover" in paths` 当时是**恒假断言**，
    文件却整份绿。`flatten_routes` 走的是框架自己匹配时读的 `effective_candidates()`，
    顺序即优先级、path 已含 include 前缀。全仓口径的扫描在
    `tests/test_registry.py::test_no_static_route_shadowed_by_param_route`，这里只钉本卡这一组。
    """
    from tests.routing_probe import flatten_routes

    paths = [c.path for c in flatten_routes(app.routes)]
    assert "/api/v1/adb-devices/discover" in paths
    assert "/api/v1/adb-devices/import" in paths
    assert paths.index("/api/v1/adb-devices/discover") < paths.index("/api/v1/adb-devices/{device_id}")
    assert paths.index("/api/v1/adb-devices/import") < paths.index("/api/v1/adb-devices/{device_id}")


# —— ③ 枚举路 ——————————————————————————————————————————

async def test_discover_reports_unregistered_with_ready_to_import(client, make_user,
                                                                  fake_adb) -> None:
    """看得见但没登记 → 一条候选，带 suggested_name / suggested_transport / 硬件键。"""
    _, h, pid = await _setup(client, make_user, "A")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.60:5555", "state": "device",
                                     "model": "Pixel_7", "transport_id": "7"}]})

    body = await _discover(client, h, pid, include_mdns="false")
    assert body["enumeration_ok"] is True
    assert "fake-adb" in body["adb_path"]      # 结果归属于哪台执行机（§12 多机时是唯一线索）
    assert body["mdns_probed"] is False        # 按参数跳过 ≠ 探过失败
    assert body["mdns_ok"] is None             # 没探的那一格保持 None（三态）
    assert [x["code"] for x in body["hints"]] == ["mdns_skipped"]
    it = _item(body, "192.168.1.60:5555")
    assert it["source"] == "enumerated"
    assert it["auth_state"] == "ready"
    assert it["connectable"] is True
    assert it["registered_device_id"] is None
    assert it["likely_same_host_device_id"] is None
    assert it["suggested_transport"] == "tcpip"
    assert it["model"] == "Pixel_7"
    assert it["suggested_name"] == "Pixel_7"   # 机型名优先于 serial
    assert str(it["transport_id"]) == "7"
    # D410 起 ro.serialno 按设备派生：发现层就把硬件键读出来，§4.3 冲突门才有依据
    assert it["hw_serial"] and it["hw_serial"].startswith("FAKE")


async def test_discover_unauthorized_is_loud_not_grounded(client, make_user,
                                                          fake_adb) -> None:
    """阳性对照：假设备挂 unauthorized，发现层必须如实报"未授权 + 该做什么"。

    少了这条，上面所有 connectable=true 的断言都可能只是实现把状态全涂绿了。
    """
    from app.modules.execution.adb_state import AUTH_HINTS

    _, h, pid = await _setup(client, make_user, "B")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.61:5555",
                                     "state": "unauthorized"}]})

    it = _item(await _discover(client, h, pid, include_mdns="false"), "192.168.1.61:5555")
    assert it["auth_state"] == "unauthorized"
    assert it["raw_state"] == "unauthorized"
    assert it["connectable"] is False
    assert it["hw_serial"] is None             # 没在线就不去读硬件键（读了也是必失败的子进程）
    # note 给的是「能照着做的那句话」，与 AUTH_HINTS 同源（不是状态词的复读）
    assert it["note"] == AUTH_HINTS["unauthorized"]


async def test_discover_marks_registered_device(client, make_user, fake_adb) -> None:
    """已登记的行回填 registered_device_id：前端才不会给"已登记"再放一个入库按钮。"""
    _, h, pid = await _setup(client, make_user, "C")
    fake_adb.set_state({"devices": [], "connect_online": ["192.168.1.62:5555"]})
    created = await _mk(client, h, pid, "已登记的那台", serial="192.168.1.62:5555")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.62:5555", "state": "device"}]})

    it = _item(await _discover(client, h, pid, include_mdns="false"), "192.168.1.62:5555")
    assert it["registered_device_id"] == created["id"]
    assert it["registered_recycled"] is False
    # 命中"已登记"就不该再给一个"可能是同一台"——两个字段同时非空会让前端
    # 在"已登记"与"可能是旧地址"之间画出两句互相矛盾的话
    assert it["likely_same_host_device_id"] is None


async def test_discover_recycled_row_still_counts_as_registered(client, make_user,
                                                                fake_adb) -> None:
    """回收站里的行照样占 serial 与锁键（§4.3）：registered_recycled=true 而不是"没登记"。"""
    _, h, pid = await _setup(client, make_user, "C2")
    fake_adb.set_state({"devices": [], "connect_online": ["192.168.1.67:5555"]})
    created = await _mk(client, h, pid, "回收了但还插着", serial="192.168.1.67:5555")
    assert (await client.post("/api/v1/adb-devices/" + created["id"] + "/delete",
                              json={"project_id": pid}, headers=h)).status_code == 200
    fake_adb.set_state({"devices": [{"serial": "192.168.1.67:5555", "state": "device"}]})

    it = _item(await _discover(client, h, pid, include_mdns="false"), "192.168.1.67:5555")
    assert it["registered_recycled"] is True
    assert it["registered_device_id"] == created["id"]


async def test_discover_likely_same_host_on_drifted_port(client, make_user,
                                                         fake_adb) -> None:
    """端口漂了 → 另开一格 likely_same_host_*，**不**冒充 registered_device_id。

    同主机 ≠ 同设备（两台共用一个 NAT、或一台同时开着 tcpip 与无线调试），
    所以文案只能说"可能是同一台的旧地址"。这也是 `wireless_tls` 存地址那条路
    每天会发生的事（§2.5：连接端口每次重启即变）。
    """
    _, h, pid = await _setup(client, make_user, "D")
    fake_adb.set_state({"devices": [], "connect_online": ["192.168.1.63:40001"]})
    created = await _mk(client, h, pid, "旧的地址", serial="192.168.1.63:40001")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.63:40002", "state": "device"}]})

    it = _item(await _discover(client, h, pid, include_mdns="false"), "192.168.1.63:40002")
    assert it["registered_device_id"] is None
    assert it["likely_same_host_device_id"] == created["id"]
    assert it["likely_same_host_serial"] == "192.168.1.63:40001"


async def test_discover_is_scoped_to_project(client, make_user, fake_adb) -> None:
    """项目隔离：同一台在 A 项目登记过，在 B 项目仍是没登记的候选。

    登记关系是项目内的资产，跨项目回填会把 A 的设备 id 漏给 B 的成员；
    同理 B 也拿不到 likely_same_host——那条判据比的是**库里的行**，行不外借。
    """
    _, h_a, pid_a = await _setup(client, make_user, "E1")
    _, h_b, pid_b = await _setup(client, make_user, "E2")
    fake_adb.set_state({"devices": [], "connect_online": ["192.168.1.68:5555"]})
    created = await _mk(client, h_a, pid_a, "A 项目的设备", serial="192.168.1.68:5555")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.68:5555", "state": "device"}]})

    mine = _item(await _discover(client, h_a, pid_a, include_mdns="false"), "192.168.1.68:5555")
    theirs = _item(await _discover(client, h_b, pid_b, include_mdns="false"), "192.168.1.68:5555")
    assert mine["registered_device_id"] == created["id"]
    assert theirs["registered_device_id"] is None
    assert theirs["likely_same_host_device_id"] is None


# —— ④ mDNS 路 —————————————————————————————————————————

async def test_discover_mdns_only_candidate_uses_instance_name(client, make_user,
                                                               fake_adb) -> None:
    """mDNS-only（还没建 transport）→ 可入库，通路建议 wireless_mdns（存实例名）。"""
    _, h, pid = await _setup(client, make_user, "F")
    fake_adb.set_state({"devices": [], "mdns": _mdns()})

    body = await _discover(client, h, pid)
    assert body["mdns_probed"] is True and body["mdns_ok"] is True
    assert body["mdns_error"] is None
    it = _item(body, "Pixel-7")
    assert it["source"] == "mdns"
    assert it["auth_state"] == "unknown"       # 没建 transport 就没有 auth 读数
    assert it["connectable"] is True
    assert it["suggested_transport"] == "wireless_mdns"
    assert it["mdns_service"] == "_adb._tcp"
    assert it["host"] == "192.168.1.99" and it["port"] == 43000
    assert it["suggested_name"] == "Pixel-7"
    assert "adb connect" in it["note"] and "端口会随重启变化" not in it["note"]


async def test_discover_mdns_without_instance_falls_back_to_addr(client, make_user,
                                                                 fake_adb) -> None:
    """没有实例名的记录只能存 host:port ⇒ 建议 tcpip，并明说端口会漂。"""
    _, h, pid = await _setup(client, make_user, "G")
    fake_adb.set_state({"devices": [], "mdns": _mdns(inst="")})

    it = _item(await _discover(client, h, pid), "192.168.1.99:43000")
    assert it["suggested_transport"] == "tcpip"
    assert "端口会随重启变化" in it["note"]


async def test_discover_dedupes_enumeration_and_mdns(client, make_user,
                                                     fake_adb) -> None:
    """同一台两路都看得见 → 只有一条，source=both，采纳实例名那条的通路建议。"""
    _, h, pid = await _setup(client, make_user, "H")
    fake_adb.set_state({
        "devices": [{"serial": "192.168.1.64:5555", "state": "device"}],
        "mdns": _mdns(inst="192.168.1.64:5555"),
    })

    body = await _discover(client, h, pid)
    hits = [i for i in body["items"] if i["serial"] == "192.168.1.64:5555"]
    assert len(hits) == 1, body["items"]
    assert hits[0]["source"] == "both"
    assert hits[0]["suggested_transport"] == "wireless_mdns"
    # 枚举那一半的读数不许被 mDNS 那半覆盖掉（auth_state 只有枚举路给得出）
    assert hits[0]["auth_state"] == "ready" and hits[0]["connectable"] is True


async def test_discover_pairing_port_counted_not_listed(client, make_user,
                                                        fake_adb) -> None:
    """配对口只报数量：把它列成候选＝邀请用户点一个必失败的按钮（§2.9）。"""
    from app.modules.execution.adb_state import MDNS_SERVICE_TYPES

    _, h, pid = await _setup(client, make_user, "I")
    fake_adb.set_state({
        "devices": [],
        "mdns": {"check_ok": True, "services": [
            {"service": MDNS_SERVICE_TYPES[2], "instance": "Pair-Me",
             "host": "192.168.1.98", "port": 37000},
            {"service": "_adb._tcp", "instance": "Pixel-7",
             "host": "192.168.1.99", "port": 43000}]},
    })

    body = await _discover(client, h, pid)
    assert [i["serial"] for i in body["items"]] == ["Pixel-7"]
    hints = [x for x in body["hints"] if x["code"] == "mdns_pairing_visible"]
    assert len(hints) == 1, body["hints"]
    assert "配对口" in hints[0]["text"] and "六位码" in hints[0]["text"]


async def test_discover_tls_connect_service_is_listed(client, make_user,
                                                      fake_adb) -> None:
    """另一头：`_adb-tls-connect._tcp` 是**连接口**，必须照常列成候选（过滤规则不许过头）。

    上一条钉"不该列的没列"，这一条钉"该列的列了"——只钉前者时，
    把 `_CONNECTABLE_MDNS_TYPES` 写成空元组也能全绿。
    """
    _, h, pid = await _setup(client, make_user, "I2")
    fake_adb.set_state({"devices": [], "mdns": _mdns(svc="_adb-tls-connect._tcp",
                                                     inst="Pixel-9")})

    it = _item(await _discover(client, h, pid), "Pixel-9")
    assert it["mdns_service"] == "_adb-tls-connect._tcp"
    assert it["suggested_transport"] == "wireless_mdns"


async def test_discover_mdns_down_is_probed_false_not_empty(client, make_user,
                                                            fake_adb) -> None:
    """mDNS 不可用 ≠ 没有设备：健康度 + hint，且枚举那一半照常给。"""
    _, h, pid = await _setup(client, make_user, "J")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.65:5555", "state": "device"}],
                        "mdns": dict(_MDNS_DOWN)})

    body = await _discover(client, h, pid)
    assert body["mdns_probed"] is True
    assert body["mdns_ok"] is False
    assert body["mdns_error"]
    assert body["enumeration_ok"] is True
    assert [i["serial"] for i in body["items"]] == ["192.168.1.65:5555"]
    hints = [x for x in body["hints"] if x["code"] == "mdns_unavailable"]
    assert len(hints) == 1
    assert "枚举" in hints[0]["text"]          # 要指路：这种环境该用哪一栏


# —— ⑤ 这台机器压根没 adb / 枚举这一路自己挂了 ————————————————————————

async def test_discover_without_adb_binary_is_loud(client, make_user,
                                                   monkeypatch) -> None:
    """adb 没配：一条子进程都不发，报 adb_missing 而不是 500，也不是"空列表一切正常"。"""
    import shutil

    _, h, pid = await _setup(client, make_user, "K")
    s = get_settings()
    monkeypatch.setattr(s, "adb_path", "")
    for var in ("ANDROID_HOME", "ANDROID_SDK_ROOT", "LOCALAPPDATA", "ProgramFiles",
                "FAKE_ADB_STATE"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(shutil, "which", lambda name: None)

    body = await _discover(client, h, pid)
    assert body["enumeration_ok"] is False and body["enumeration_error"]
    assert body["mdns_probed"] is False        # 连"这条路没探"都没资格说探过
    assert body["items"] == []
    assert body["adb_path"] is None
    assert [x["code"] for x in body["hints"]] == ["adb_missing"]


async def test_discover_bad_adb_path_is_same_error_face(client, make_user,
                                                        monkeypatch) -> None:
    """`TP_ADB_PATH` 指错 = 同一个「缺 adb」错误面（D158 口径），不是全局 500。

    这条盯 `discover` 里 catch 的异常类型：resolver 在这条路上抛 FileNotFoundError
    就会穿门变 500，手册承诺的"响亮提示"没了。
    """
    _, h, pid = await _setup(client, make_user, "L")
    s = get_settings()
    monkeypatch.setattr(s, "adb_path", "C:/definitely/not/a/real/adb.exe")
    monkeypatch.delenv("FAKE_ADB_STATE", raising=False)

    body = await _discover(client, h, pid)
    assert body["enumeration_ok"] is False
    assert "TP_ADB_PATH" in body["enumeration_error"], body["enumeration_error"]
    assert [x["code"] for x in body["hints"]] == ["adb_missing"]


async def test_discover_enumeration_failure_keeps_mdns_half(client, make_user, fake_adb,
                                                            monkeypatch) -> None:
    """二进制定位成功但 `devices` 这一步自己失败 → enumeration_failed，mDNS 那半不受牵连。

    与上一条是**对偶**：那条是"adb 根本没找到"（子进程一条都不发），这一条是
    "adb 在、但这条命令没跑通"——两枚 hint code 必须不同，否则运维看到同一句话，
    分不清该装 platform-tools 还是该查 adb server。
    """
    import app.modules.adb_test.discover_services as disc

    _, h, pid = await _setup(client, make_user, "L2")
    fake_adb.set_state({"devices": [], "mdns": _mdns()})

    class _Broken:
        ok = False
        timed_out = False
        verbatim = "adb: device offline while listing"
        error = ""
        text = ""

    async def _fail(*_a, **_kw):
        return _Broken()

    # 打**消费方命名空间**：discover_services 是 `from … import adb_devices_detailed`，
    # 改 adb_cli 那份属性对它毫无影响（那样这条腿会假绿）。
    monkeypatch.setattr(disc, "adb_devices_detailed", _fail)
    body = await _discover(client, h, pid)
    assert body["enumeration_ok"] is False
    assert "device offline" in body["enumeration_error"]
    assert [x["code"] for x in body["hints"]] == ["enumeration_failed"]
    assert body["mdns_ok"] is True                     # 另一半没被连坐
    assert [i["serial"] for i in body["items"]] == ["Pixel-7"]


# —— ⑥ import：逐条入库 ————————————————————————————————

async def test_import_creates_with_generated_name(client, make_user, fake_adb) -> None:
    """名字留空 → 按 serial 生成并在响应里原样回显（前端弹窗预填的是同一份回显）。"""
    _, h, pid = await _setup(client, make_user, "M")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.70:5555", "state": "device"}],
                        "connect_online": ["192.168.1.70:5555"]})

    r = await client.post("/api/v1/adb-devices/import", headers=h, json={
        "project_id": pid, "items": [{"serial": "192.168.1.70:5555", "transport": "tcpip"}]})
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["created"], body["failed"]) == (1, 0)
    one = body["results"][0]
    assert one["ok"] is True and one["error_code"] is None
    assert one["device"]["name"] == "192.168.1.70:5555"


async def test_import_partial_failure_keeps_the_wins(client, make_user,
                                                     fake_adb) -> None:
    """逐条而不是整批回滚：连不上的那条红，已连上的那条留在库里。"""
    _, h, pid = await _setup(client, make_user, "N")
    fake_adb.set_state({
        "devices": [{"serial": "192.168.1.71:5555", "state": "device"}],
        "connect_fail": ["192.168.1.72:5555"], "connect_online": ["192.168.1.71:5555"]})

    r = await client.post("/api/v1/adb-devices/import", headers=h, json={
        "project_id": pid,
        "items": [{"serial": "192.168.1.71:5555", "transport": "tcpip"},
                  {"serial": "192.168.1.72:5555", "transport": "tcpip"}]})
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["created"], body["failed"]) == (1, 1)
    ok, bad = body["results"][0], body["results"][1]
    assert ok["ok"] is True and ok["device"]["serial"] == "192.168.1.71:5555"
    assert bad["ok"] is False and bad["error_code"] == "connect_failed", bad
    assert bad["device"] is None and bad["error_message"]
    # 批量端点不许自造错误词表：同一批 code 与单个 create 的 422 一致
    assert bad["error_details"]["serial"] == "192.168.1.72:5555"

    listed = (await client.get("/api/v1/adb-devices", params={"project_id": pid},
                               headers=h)).json()
    assert [d["serial"] for d in listed["items"]] == ["192.168.1.71:5555"], "失败的必须真没落库"


async def test_import_same_batch_duplicate_serial_is_caught(client, make_user,
                                                            fake_adb) -> None:
    """同一批里重复的两条：第二条撞 §4.3 冲突门——这就是"不循环调 create"的理由。

    循环调 `POST /adb-devices` 时每条各开一次事务，第 2 条看不见第 1 条刚落库的行，
    冲突检测在同一批重复项上直接失效。这里必须红。
    """
    _, h, pid = await _setup(client, make_user, "O")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.73:5555", "state": "device"}],
                        "connect_online": ["192.168.1.73:5555"]})

    body = (await client.post("/api/v1/adb-devices/import", headers=h, json={
        "project_id": pid,
        "items": [{"serial": "192.168.1.73:5555", "transport": "tcpip", "name": "第一条"},
                  {"serial": "192.168.1.73:5555", "transport": "tcpip",
                   "name": "第二条"}]})).json()
    assert (body["created"], body["failed"]) == (1, 1)
    bad = body["results"][1]
    assert bad["ok"] is False
    assert bad["error_code"] == "conflict", bad
    assert bad["error_details"]["matched_by"] in ("serial", "hw_serial")

    listed = (await client.get("/api/v1/adb-devices", params={"project_id": pid},
                               headers=h)).json()
    assert [d["name"] for d in listed["items"]] == ["第一条"]


async def test_import_generated_name_dedupe_when_taken(client, make_user,
                                                       fake_adb) -> None:
    """缺省名撞上库里已有名字 → 补序号，而不是 409 让用户白等一次 connect。

    可达形状：先有一台**名字**正好叫那串地址的设备（人手动起的名字），
    再一键入库那台地址与它相同的设备。`taken` 是全部行的名字集合（含回收站）。
    """
    _, h, pid = await _setup(client, make_user, "P")
    fake_adb.set_state({"devices": [],
                        "connect_online": ["10.9.9.9:5555", "192.168.1.76:5555"]})
    await _mk(client, h, pid, "192.168.1.76:5555", serial="10.9.9.9:5555")

    body = (await client.post("/api/v1/adb-devices/import", headers=h, json={
        "project_id": pid,
        "items": [{"serial": "192.168.1.76:5555", "transport": "tcpip"}]})).json()
    assert (body["created"], body["failed"]) == (1, 0), body
    assert body["results"][0]["device"]["name"] == "192.168.1.76:5555 (2)"


async def test_import_empty_items_is_422(client, make_user, fake_adb) -> None:
    """空数组是调用方把选中项传丢了，静默 200 会把 bug 藏起来。"""
    _, h, pid = await _setup(client, make_user, "Q")
    r = await client.post("/api/v1/adb-devices/import", headers=h,
                          json={"project_id": pid, "items": []})
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "validation_failed" and body["details"] == {"count": 0}


async def test_import_unknown_transport_is_422(client, make_user, fake_adb) -> None:
    """transport 词表在 schema 边界就挡（与 create 同一套口径，不在服务层再抄一遍）。"""
    _, h, pid = await _setup(client, make_user, "R")
    r = await client.post("/api/v1/adb-devices/import", headers=h, json={
        "project_id": pid,
        "items": [{"serial": "192.168.1.74:5555", "transport": "bluetooth"}]})
    assert r.status_code == 422, r.text


# —— ⑦ 权限面：discover 是 read，import 是 create —————————————————

async def test_readonly_can_discover_but_not_import(client, make_user,
                                                    fake_adb) -> None:
    """只读成员 discover 200、import 403，且两枚新服务在工具面的 effect/perm 正确。"""
    _, hb, pid = await _setup(client, make_user, "S")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.78:5555", "state": "device"}]})
    ro, hro = await make_user("d403ro" + pid[:4])
    await client.put(f"/api/v1/projects/{pid}/members/{ro.id}",
                     json={"role_code": "READONLY"}, headers=hb)

    assert (await client.get("/api/v1/adb-devices/discover",
                             params={"project_id": pid, "include_mdns": "false"},
                             headers=hro)).status_code == 200
    denied = await client.post("/api/v1/adb-devices/import", headers=hro, json={
        "project_id": pid, "items": [{"serial": "192.168.1.78:5555", "transport": "tcpip"}]})
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "insufficient_permission"
    assert denied.json()["details"]["perm"] == "adb:device:create"

    tools = (await client.get("/api/v1/agent/tools", params={"project_id": pid},
                              headers=hb)).json()["items"]
    by_name = {t["name"]: t for t in tools}
    assert by_name["adb_device_discover"]["effect"] == "read"
    assert by_name["adb_device_discover"]["perm"] == "adb:device:read"
    assert by_name["adb_device_import"]["effect"] == "write"
    assert by_name["adb_device_import"]["perm"] == "adb:device:create"
