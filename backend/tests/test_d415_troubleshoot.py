"""D415：排错抽屉的读端（计划 §8「排错抽屉」那一行 + §9 四条规则）。

这轮钉住的是五件**只有测试能证明**的事，它们各自对应一种"看着能用其实会说谎"的实现：

1. **只读**。抽屉读的是 `last_state` 那一帧历史读数，复算通路计划用的是纯函数
   `connect_plan`。一旦有人图省事改调 `ensure_transport`，用户点开一张卡就会发出
   connect/disconnect——排错动作改变了被排错的对象，还会把一次在跑的 run 挤掉。
   这条有两半证据：子进程侧（假 adb 的调用留痕必须**一条都没有**）与库侧（行的
   status/serial/transport/last_state/updated_at 在抽屉前后一字不动）。
2. **原文不翻译**。§9 规则 1：抽屉里那句"adb 说的原话"必须就是 adb 说的。命中知识库时
   `text` 与帧里的 `last_error` 一字不差，人话只另占 `message`/`action` 两格。
3. **没原话就说没有**。`unauthorized` 在 `adb devices` 里是裸一个词，没有错误原文
   （§4.2）。这时 `error` 整格是 None，而 `auth_state`/`auth_hint` 照常给——把状态词
   翻成"adb 说：请点允许"就是伪造原话。
4. **一次动作只认一代主机读数**（见 E3 的构造：把两代读数错开才测得出来）。
5. **缺读数不许塌缩**（与 D414 同源的安全侧红线）：`auth_state` 缺省落 `unknown` 而不是
   `offline`；冷缓存时 `host_caps` 三枚全 None + `host_readings_fresh=False`，
   而不是拿 `False` 冒充"探过了，不支持"。

夹具口径：库上的行与帧都是**手写**的（不走建连端点、不调 `_state_frame`）。
否则就成了「用被测代码造夹具再验被测代码」——键名一改夹具跟着改，
"抽屉读错键"这条洞测不出来。负向断言全部配了**同命名空间的阳性对照**（规则 121）：
同一个端点带 `host_probe=true` 必须真的发出 `version` 与 `mdns check`，
老板自己看私有行必须 200——否则"0 次调用"与"404"都只证明计数器/路由挂了。
"""
from __future__ import annotations

import os
from typing import Any

import pytest
from sqlalchemy import select


@pytest.fixture()
def fake_adb():
    """默认**空清单**的假 adb（照 test_d412_usb_device 的口径）。

    本卡只有 `host_probe=true` 那几条腿会真起子进程（`adb version` / `adb mdns check`），
    其余腿要的是「留痕为空」这个证据，所以夹具开箱把设备清单清空、把 TTL 缓存清干净。
    换假 adb 二进制必须 `reset_cache()`：那份读数比一条腿长，留着就会把上一枚二进制的
    健康度喂给下一条腿（conftest 的 autouse 只清不填，二进制路径却是在这里换的）。
    """
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.config import get_settings
    from app.core.eventbus import init_bus
    from app.modules.execution.adb_probe import reset_cache
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.set_state({"devices": []})
    s = get_settings()
    saved = (s.adb_path, s.adb_server_host, s.adb_server_port)
    s.adb_path = str(mgr.adb())
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    reset_cache()
    try:
        yield mgr
    finally:
        mgr.kill_streams()
        reset_cache()
        os.environ.pop("FAKE_ADB_STATE", None)
        s.adb_path, s.adb_server_host, s.adb_server_port = saved


async def _setup(client, make_user, tag: str):
    boss, hb = await make_user("d415boss" + tag)
    pr = await client.post("/api/v1/projects", json={"name": "d415p" + tag}, headers=hb)
    assert pr.status_code == 201, pr.text
    return boss, hb, pr.json()["id"]


# ── 库上的行与帧 ───────────────────────────────────────────────────────────────

FRAME_KEYS = ("model", "os", "online", "battery_level", "last_check_at",
              "auth_state", "raw_state", "error_kind", "last_error", "auth_hint",
              "sdk", "hw_serial", "transport_id")


async def _device_row(session, pid: str, *, name: str, serial: str, transport: str,
                      frame: dict[str, Any] | None, owner_id: str | None = None,
                      project_public: bool = True, status: str = "normal") -> str:
    """直接落一行 AdbDevice（不走建连端点：那会真发 adb，而且帧由产品代码现造）。"""
    from app.modules.adb_test.models import AdbDevice

    d = AdbDevice(project_id=pid, name=name, serial=serial, transport=transport,
                  last_state=frame, owner_id=owner_id, project_public=project_public,
                  status=status)
    session.add(d)
    await session.commit()
    return d.id


def _frame(**over) -> dict[str, Any]:
    """一帧**手写**的心跳读数：键照 `_state_frame` 的形状齐全，值全是本卡自己的。"""
    fr: dict[str, Any] = {
        "model": "Pixel d415", "os": "13", "online": False, "battery_level": 61,
        "last_check_at": "2026-12-06T02:03:04+00:00",
        "auth_state": "unauthorized", "raw_state": "unauthorized",
        "error_kind": "auth", "last_error": None, "auth_hint": None,
        "sdk": 33, "hw_serial": "HW-D415", "transport_id": "41",
    }
    fr.update(over)
    return fr


async def _ts(client, h, pid, device_id, **query):
    return await client.get(f"/api/v1/adb-devices/{device_id}/troubleshoot",
                            params={"project_id": pid, **query}, headers=h)


def _adb_state(pt: str = "35.0.2-12147458", *, mdns_ok: bool = True) -> dict[str, Any]:
    """宿主机读数基线：一台 PT 35（能 pair、没有 Wi-Fi 2.0）、mDNS 可通的执行机。

    `devices` 恒空——本卡的腿没有一台设备需要出现在 transport 表里（不发动词），
    空清单同时是"抽屉不该 connect 任何东西"的隐性前提：真发了 connect 也不会假装成功。
    """
    return {"devices": [], "mdns": {"check_ok": mdns_ok},
            "version": {"platform_tools": pt}}


def _kinds(mgr) -> list[str]:
    return [c["cmd"] for c in mgr.calls()]


# ── 一、身份 + 帧：抽屉读的是这一帧，不是它自己现取的 ──────────────────────────


async def test_drawer_reads_the_stored_frame(client, make_user, session) -> None:
    """设备身份与每一格读数都来自 last_state/sdk，逐格对得上手写的那一帧。"""
    _boss, h, pid = await _setup(client, make_user, "A1")
    did = await _device_row(session, pid, name="抽屉一号", serial="192.168.1.77:5555",
                            transport="tcpip", frame=_frame())

    r = await _ts(client, h, pid, did)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["device_id"] == did and out["name"] == "抽屉一号"
    assert out["serial"] == "192.168.1.77:5555" and out["transport"] == "tcpip"
    assert out["auth_state"] == "unauthorized" and out["raw_state"] == "unauthorized"
    assert out["sdk"] == 33 and out["os_version"] == "13" and out["model"] == "Pixel d415"
    assert out["hw_serial"] == "HW-D415"
    # 诚实口径：这一句的出处时刻原样带出去（前端据此说"这是 X 前读到的"，不说"现在"）
    assert out["last_check_at"] == "2026-12-06T02:03:04+00:00"


async def test_legacy_frame_missing_keys_degrades_not_500(client, make_user, session) -> None:
    """§4.2 铁律的抽屉侧：只有老键的帧（甚至整列 NULL）不许 500，也不许把缺的键编出来。

    卡片能读老帧不代表抽屉能——抽屉多读 sdk / last_error / error_kind 三格，
    任何一处 `frame["sdk"]` 就是 KeyError → 500，而用户看到的是"一点排错就报错"。
    """
    _boss, h, pid = await _setup(client, make_user, "A2")
    legacy = await _device_row(
        session, pid, name="老帧设备", serial="192.168.1.78:5555", transport="tcpip",
        frame={"model": "老机型", "os": "11", "online": True, "battery_level": 42,
               "last_check_at": "2026-11-01T00:00:00+00:00"})
    null_col = await _device_row(
        session, pid, name="整列NULL", serial="192.168.1.79:5555", transport="tcpip",
        frame=None)

    for did, name in ((legacy, "老帧设备"), (null_col, "整列NULL")):
        r = await _ts(client, h, pid, did)
        assert r.status_code == 200, f"{name}: {r.text}"
        out = r.json()
        # 缺 sdk ⇒ 设备侧能力位全 None（"不知道"），不是全 False（"确认不支持"）
        assert out["sdk"] is None
        assert set(out["device_caps"]) == {"wireless_tls", "tv_wear_wireless"}
        assert set(out["device_caps"].values()) == {None}, f"{name}: 未知 SDK 塌成了不支持"
        # 缺 auth_state ⇒ 兜 `unknown`（"这次没读到"），**不兜 offline**（那是一句结论）
        assert out["auth_state"] == "unknown", f"{name}: {out['auth_state']}"
        # 没原话就没有分诊格，而不是拿状态词凑一句
        assert out["error"] is None, f"{name}: {out['error']}"


async def test_bad_frame_types_are_unknown_not_cast(client, make_user, session) -> None:
    """帧里的值类型不对（别的工具写的/手工改的）：按没读到处理，不强转。

    `sdk: "33"` 强转成 33 会让能力位与 CVE 读数都"看着对"，但那台机器的 SDK
    其实是我们从没读到的。只有一串空白的 last_error 也不算原话。
    """
    _boss, h, pid = await _setup(client, make_user, "A3")
    did = await _device_row(session, pid, name="脏帧", serial="192.168.1.80:5555",
                            transport="tcpip",
                            frame=_frame(sdk="33", model=99, last_error="   "))

    out = (await _ts(client, h, pid, did)).json()
    assert out["sdk"] is None
    assert out["model"] is None
    assert out["error"] is None


async def test_hw_serial_falls_back_to_column(client, make_user, session) -> None:
    """帧里没有 hw_serial 时退回行上的列（列是建档时落过的历史凭据，比说"不知道"有用）。"""
    from app.modules.adb_test.models import AdbDevice

    _boss, h, pid = await _setup(client, make_user, "A4")
    did = await _device_row(session, pid, name="列回退", serial="192.168.1.81:5555",
                            transport="tcpip", frame=_frame(hw_serial=None))
    row = (await session.execute(select(AdbDevice).where(AdbDevice.id == did))).scalar_one()
    row.hw_serial = "COL-D415"
    await session.commit()

    assert (await _ts(client, h, pid, did)).json()["hw_serial"] == "COL-D415"


# ── 二、§9 规则 1/2/3：原文、不装懂、归属 ──────────────────────────────────────


async def test_error_text_is_verbatim_and_knowledge_is_separate(client, make_user,
                                                                session) -> None:
    """命中知识库：`text` 与帧里的原话一字不差，人话只在 message/action 两格。

    判别点在"分开"：如果实现把 message 塞进 text（或反过来拿 message 顶替原文），
    §9 规则 1 就废了——用户抄下来去搜的那句不再是 adb 说的。
    """
    _boss, h, pid = await _setup(client, make_user, "B1")
    raw = "error: device unauthorized."
    did = await _device_row(session, pid, name="未授权", serial="192.168.1.82:5555",
                            transport="tcpip", frame=_frame(last_error=raw, error_kind="auth"))

    err = (await _ts(client, h, pid, did)).json()["error"]
    assert err is not None
    assert err["text"] == raw
    assert err["kind"] == "auth" and err["where"] == "device_ui"
    assert err["message"] and err["action"]
    assert err["message"] != err["text"] and err["action"] != err["text"]
    # marker 是"你凭什么这么说"的答案：知识库命中的那把键
    assert err["marker"] and err["marker"] in raw.lower()
    assert err["state_error_kind"] == "auth"


async def test_unrecognized_error_stays_unknown_with_text(client, make_user, session) -> None:
    """§9 规则 2：没命中知识库就 kind=unknown、message/action 为 None，但原文照抄。

    这条是"不装懂"的正身：实现最容易顺手补一句"请检查连接"——那不是知识库说的，是我们编的。
    """
    _boss, h, pid = await _setup(client, make_user, "B2")
    raw = "error: totally new wording from adb 99.9"
    did = await _device_row(session, pid, name="没见过的原话", serial="192.168.1.83:5555",
                            transport="tcpip", frame=_frame(last_error=raw, error_kind="other"))

    err = (await _ts(client, h, pid, did)).json()["error"]
    assert err["kind"] == "unknown"
    assert err["message"] is None and err["action"] is None and err["marker"] is None
    assert err["text"] == raw
    # 未命中时归属只能给最保守的一档（不加免责句）
    assert err["where"] == "device_ui" and err["ownership_note"] is None
    # `other` 只可能出现在状态表那一格：分诊表的九值词表里根本没有它
    assert err["state_error_kind"] == "other"


async def test_state_word_without_error_text_gives_no_fake_diagnosis(
    client, make_user, session,
) -> None:
    """§9 规则 1 的反面：状态词在场、原话缺席 ⇒ `error` 整格 None，auth 那两格照常。

    `unauthorized` 在 `adb devices` 里就是裸一个词（§4.2 明写没有错误原文）。
    如果这里"贴心地"造一条 kind=auth 的分诊，`text` 只能填状态词，抽屉就会把
    "unauthorized" 显示成"adb 说的原话"——用户拿它去搜，搜回来的是我们编的那句。
    """
    _boss, h, pid = await _setup(client, make_user, "B3")
    did = await _device_row(session, pid, name="裸状态词", serial="192.168.1.84:5555",
                            transport="usb",
                            frame=_frame(last_error=None, auth_hint="点设备上的「允许 USB 调试」"))

    out = (await _ts(client, h, pid, did)).json()
    assert out["error"] is None
    # 知道的就是这些：状态 + 一句我们自己署名的人话（auth_hint 不与 adb 原文混写）
    assert out["auth_state"] == "unauthorized"
    assert out["auth_hint"] == "点设备上的「允许 USB 调试」"


async def test_host_side_error_carries_ownership_note(client, make_user, session) -> None:
    """§9 规则 3：归到宿主机的病历必须带那句「不是你的设备的问题」。

    取的是 `protocol fault (couldn't read status` 那条——它长得最像设备故障，
    没有免责句时用户会去拔插设备，而真正要动的是这台执行机上的 adb。
    """
    _boss, h, pid = await _setup(client, make_user, "B4")
    raw = "error: protocol fault (couldn't read status): Success"
    did = await _device_row(session, pid, name="宿主机病历", serial="192.168.1.85:5555",
                            transport="tcpip", frame=_frame(last_error=raw, error_kind="host"))

    err = (await _ts(client, h, pid, did)).json()["error"]
    assert err["kind"] == "host" and err["where"] == "host"
    assert err["ownership_note"] and "设备" in err["ownership_note"]


async def test_long_error_is_clipped_not_reworded(client, make_user, session) -> None:
    """超长原文（libusb 权限提示那种几百字节）只裁长度、不改措辞、截尾不截头。"""
    from app.modules.execution.adb_state import _ERROR_CLIP

    _boss, h, pid = await _setup(client, make_user, "B5")
    raw = "error: more than one device/emulator " + "x" * 900
    did = await _device_row(session, pid, name="超长原话", serial="192.168.1.86:5555",
                            transport="tcpip", frame=_frame(last_error=raw))

    text = (await _ts(client, h, pid, did)).json()["error"]["text"]
    assert text.endswith("…") and len(text) == _ERROR_CLIP + 1
    assert text.startswith("error: more than one device/emulator")


# ── 三、能力位与 CVE 黄条 ───────────────────────────────────────────────────────


async def test_device_caps_from_sdk_host_caps_from_readings(client, make_user, fake_adb,
                                                            session) -> None:
    """设备侧按 SDK、主机侧按主机读数，两侧分主语（§5 版本→能力表上方那段理由）。

    主机那三枚的阳性对照就在本腿：宿主机配成 PT 37 + mDNS 通 ⇒ 三枚全 True。
    实现若把主机能力位写死 None（"反正默认不探"），本腿第一个红。
    """
    fake_adb.set_state(_adb_state("37.0.0-12345678"))
    _boss, h, pid = await _setup(client, make_user, "C1")
    did = await _device_row(session, pid, name="能力位", serial="192.168.1.87:41000",
                            transport="wireless_tls", frame=_frame(sdk=34))

    # 先显式探一次把缓存喂上（生产里这一步就是自检页或抽屉上的「重新检测」按钮）
    warm = await _ts(client, h, pid, did, host_probe="true")
    assert warm.status_code == 200, warm.text
    assert warm.json()["host_caps"] == {"pair_cli": True, "mdns": True,
                                        "adb_wifi2_auto_reconnect": True}
    assert warm.json()["host_readings_fresh"] is True

    out = (await _ts(client, h, pid, did)).json()
    assert out["device_caps"] == {"tv_wear_wireless": True, "wireless_tls": True}
    # 缓存里现成就有 ⇒ 第二次不发子进程，且如实标 fresh=False
    assert out["host_caps"] == {"pair_cli": True, "mdns": True,
                                "adb_wifi2_auto_reconnect": True}
    assert out["host_readings_fresh"] is False


async def test_cold_cache_is_unknown_not_unsupported(client, make_user, fake_adb,
                                                     session) -> None:
    """冷缓存 + 默认不探 ⇒ 主机三枚全 None、fresh=False，计划落"没探过"的未知档。

    这是本卡最容易被"顺手兜个默认值"做坏的一格：把 None 写成 False，界面会对一台
    从没跑过自检的执行机说"不支持 adb pair / mDNS 不可用"——用户照那句话去升级 platform-tools。
    """
    fake_adb.set_state(_adb_state())
    _boss, h, pid = await _setup(client, make_user, "C2")
    did = await _device_row(session, pid, name="冷缓存", serial="192.168.1.88:41000",
                            transport="wireless_mdns", frame=_frame(sdk=34))

    fake_adb.clear_calls()
    out = (await _ts(client, h, pid, did)).json()
    assert set(out["host_caps"].values()) == {None}
    assert out["host_readings_fresh"] is False
    # 计划复算必须与能力位同一代读数：未知就一起未知
    assert out["plan"]["ok"] is False and out["plan"]["gate"] == "mdns_unprobed"
    assert _kinds(fake_adb) == []


async def test_cve_banner_matches_risk_on_same_row(client, make_user, session) -> None:
    """§9 规则 4：抽屉里的黄条与卡片列表上的是同一个读数。

    断言方式是拿抽屉的 `risk` 整格对 `/adb-devices` 列表行的 `risk`——两处各算一份
    （§3 说卡片、§9 说抽屉）迟早一个改了一个没改，这条让"改一边"立刻分叉报错。
    """
    _boss, h, pid = await _setup(client, make_user, "C3")
    did = await _device_row(session, pid, name="A14 走 5555", serial="192.168.1.89:5555",
                            transport="tcpip", frame=_frame(sdk=34))

    drawer = (await _ts(client, h, pid, did)).json()
    lst = await client.get("/api/v1/adb-devices", params={"project_id": pid}, headers=h)
    assert lst.status_code == 200, lst.text
    row = next(i for i in lst.json()["items"] if i["id"] == did)

    assert drawer["risk"]["triggered"] is True
    assert drawer["risk"] == row["risk"]
    assert drawer["risk"]["text"] and "CVE-2026-0073" in drawer["risk"]["text"]
    assert drawer["risk"]["port"] == 5555 and drawer["risk"]["sdk"] == 34


async def test_non_risky_row_says_why_not_silence(client, make_user, session) -> None:
    """不触发时 triggered=False（**读到了且不成立**），三枚 *_ok 各自说明是哪一条挡住的。

    False 与 None 在 UI 上是两句话：前者可以理直气壮不画黄条，后者连"这台没风险"都不该说。
    """
    _boss, h, pid = await _setup(client, make_user, "C4")
    did = await _device_row(session, pid, name="A10 老设备", serial="192.168.1.90:5555",
                            transport="tcpip", frame=_frame(sdk=29))

    risk = (await _ts(client, h, pid, did)).json()["risk"]
    assert risk["triggered"] is False and risk["text"] is None
    # 端口成立、transport 成立、SDK 不成立 ⇒ 一句话就能解释"为什么没提示"
    assert risk["port_ok"] is True and risk["transport_ok"] is True and risk["sdk_ok"] is False


# ── 四、§5 通路计划复算（只读）────────────────────────────────────────────────


async def test_plan_recomputed_from_stored_readings(client, make_user, fake_adb,
                                                    session) -> None:
    """计划是**复算**出来的：同一条腿里 sdk（库）+ PT（宿主机）两个输入拼出 ok 格。

    wireless_tls + SDK 34 + PT 35 ⇒ ok，verbs 说明"将会发什么"，advisory=False。
    用 host_probe=true 是为了让本腿不依赖上一条腿留下的缓存（用例顺序不该改变结论）。
    """
    fake_adb.set_state(_adb_state())
    _boss, h, pid = await _setup(client, make_user, "D1")
    did = await _device_row(session, pid, name="无线调试可用", serial="192.168.1.91:40123",
                            transport="wireless_tls", frame=_frame(sdk=34))

    plan = (await _ts(client, h, pid, did, host_probe="true")).json()["plan"]
    assert plan["ok"] is True and plan["gate"] is None
    assert plan["verbs"] == ["disconnect", "connect", "get_state"]
    assert plan["reconnect_via"] == "disconnect_connect_refresh_addr"
    assert plan["advisory"] is False and plan["reason"]


async def test_old_platform_tools_is_a_hard_gate(client, make_user, fake_adb,
                                                 session) -> None:
    """主机侧实读到 PT 29 ⇒ `platform_tools_too_old`，且 advisory=False（当场可修的硬门）。

    与 D2 成对——两格都是拒绝，但归属与处置不同。少了这条，实现把 advisory 写成
    `gate` 里含 "unknown"/"too_old" 之类的偷懒判定也能过其中一条腿。
    """
    fake_adb.set_state(_adb_state("29.0.0-1"))
    _boss, h, pid = await _setup(client, make_user, "D1b")
    did = await _device_row(session, pid, name="PT太老", serial="192.168.1.91:40124",
                            transport="wireless_tls", frame=_frame(sdk=34))

    plan = (await _ts(client, h, pid, did, host_probe="true")).json()["plan"]
    assert plan["ok"] is False and plan["gate"] == "platform_tools_too_old"
    assert plan["advisory"] is False and plan["verbs"] == []


async def test_advisory_gate_is_labelled_as_advisory(client, make_user, fake_adb,
                                                     session) -> None:
    """缺设备侧读数（sdk_unknown）的拒绝必须标 advisory=True：它说的是"我现在读不到"。

    为什么单独钉一格：把 sdk_unknown 与 platform_tools_too_old 混成一句"这台不行"，
    用户会去升级 platform-tools，而真正要做的是先插一次 USB 让它上线跑心跳。
    """
    fake_adb.set_state(_adb_state())
    _boss, h, pid = await _setup(client, make_user, "D2")
    did = await _device_row(session, pid, name="没读到SDK", serial="192.168.1.92:40123",
                            transport="wireless_tls", frame=_frame(sdk=None))

    plan = (await _ts(client, h, pid, did, host_probe="true")).json()["plan"]
    assert plan["ok"] is False and plan["gate"] == "sdk_unknown"
    assert plan["advisory"] is True and plan["verbs"] == []


async def test_unprobed_mdns_is_never_advisory(client, make_user, session) -> None:
    """宿主机侧的"读不出来"（mdns_unprobed）advisory=False：它是当场可修的硬门。

    与 D2 成对——两格都是"没读到"，但归属不同（设备 vs 宿主机）、处置不同。
    这条走默认（不探）那条路，所以不需要假 adb：冷缓存天然就是没探过。
    """
    _boss, h, pid = await _setup(client, make_user, "D3")
    did = await _device_row(session, pid, name="mDNS没探过", serial="inst._adb-tls-connect._tcp",
                            transport="wireless_mdns", frame=_frame(sdk=34))

    plan = (await _ts(client, h, pid, did)).json()["plan"]
    assert plan["ok"] is False and plan["gate"] == "mdns_unprobed"
    assert plan["advisory"] is False


async def test_usb_plan_is_ok_without_connect_verb(client, make_user, session) -> None:
    """USB 那一格：ok，但 verbs 里没有 connect（线插着就有 transport）。

    这条看着像 connect_plan 既有测试的重复，实际钉的是抽屉**没把 verbs 吞掉或改写**：
    抽屉是这几句话面向用户的唯一出口，复算对了但出参丢掉就等于没算（第十三道口诀）。
    """
    _boss, h, pid = await _setup(client, make_user, "D4")
    did = await _device_row(session, pid, name="USB 直连", serial="R58D415USB",
                            transport="usb", frame=_frame(sdk=34))

    plan = (await _ts(client, h, pid, did)).json()["plan"]
    assert plan["ok"] is True and "connect" not in plan["verbs"]
    assert plan["reconnect_via"] == "adb_reconnect_device"


# ── 五、只读性与读数世代（本卡最难的两条）─────────────────────────────────────


async def test_default_path_touches_no_adb_process(client, make_user, fake_adb,
                                                   session) -> None:
    """§8「只读」：默认那条路一个 adb 子进程都不发（四种通路各试一遍）。

    证据是假 adb 的调用留痕为空。夹具的 `devices` 是空清单，所以万一实现真发了
    connect/get-state，除了留痕会多出条目，出参也会跟着变味——两重暴露。
    """
    fake_adb.set_state(_adb_state())
    _boss, h, pid = await _setup(client, make_user, "E1")
    for transport, serial in (("tcpip", "192.168.1.93:5555"),
                              ("wireless_tls", "192.168.1.93:40123"),
                              ("wireless_mdns", "inst._adb-tls-connect._tcp"),
                              ("usb", "R58D415E1")):
        did = await _device_row(session, pid, name="只读" + transport, serial=serial,
                                transport=transport, frame=_frame())
        assert (await _ts(client, h, pid, did)).status_code == 200
    assert _kinds(fake_adb) == []


async def test_host_probe_positive_control_actually_probes(client, make_user, fake_adb,
                                                           session) -> None:
    """上一节的阳性对照：`host_probe=true` 必须真的发出 `adb version` + `adb mdns check`。

    没有这条，「默认 0 次调用」只证明计数器坏了（规则 121）。同时它钉的是**功能**：
    抽屉那个「重新检测」按钮如果点了其实没探，界面就永远显示同一份旧读数——
    那是比不发请求更糟的欺骗，因为它给了"我刚刚刷新过"的错觉。
    """
    fake_adb.set_state(_adb_state())
    _boss, h, pid = await _setup(client, make_user, "E2")
    did = await _device_row(session, pid, name="显式重探", serial="192.168.1.94:5555",
                            transport="tcpip", frame=_frame(sdk=34))

    fake_adb.clear_calls()
    out = (await _ts(client, h, pid, did, host_probe="true")).json()
    kinds = _kinds(fake_adb)
    assert "version" in kinds and "mdns" in kinds
    # 只读纪律在这条路上同样成立：探的是宿主机，不碰任何 transport
    assert "connect" not in kinds and "disconnect" not in kinds and "get-state" not in kinds
    assert out["host_readings_fresh"] is True
    assert out["host_caps"] == {"pair_cli": True, "mdns": True,
                                "adb_wifi2_auto_reconnect": False}


async def test_one_action_uses_one_readings_generation(client, make_user, session,
                                                       monkeypatch) -> None:
    """一次动作只认**一代**主机读数：计划与能力位必须来自同一次取数。

    这条没法靠"等 90 秒让 TTL 过期"来测（慢且受时钟抖动影响），所以直接把取数函数换成
    「每次调用换一个世代」的假读数源：一代 PT 37 + mDNS 通，另一代 PT 29 + mDNS 不通。
    实现只取一代 ⇒ 出参内部自洽（pair_cli=True 且 plan 不报 PT 太老）；
    若分两次现取（一次喂 plan、一次喂 host_caps）就会拿到两代，给出
    「这条通路能连」+「本机没有 adb pair」这种自相矛盾的一屏。

    断言两条一起看：`calls == 1` 是不变量本体，一致性是它破掉时用户看得见的症状。
    两条通路各跑一遍，因为 `host_probe` 的两条分支（现取 / 只吃缓存）是两个调用点。

    取的**方式**也要钉：probe 分支必须是 `host_readings(fresh=True)`。丢掉 `fresh=True`
    在冷缓存下（其余腿都这样）看起来完全正常——缓存没命中照样会探——所以只有把 fake 的
    实参记下来才抓得住：那个按钮的语义就是"缓存里那份不算，重新探"，静默变成"读缓存"
    等于用户点了「重新检测」却看到同一组旧数字（实测：去掉该实参本文件全绿）。
    """
    from app.modules.execution.adb_probe import HostReadings
    from app.modules.adb_test import troubleshoot_services as ts_mod

    g1 = HostReadings(pt_gte_30=True, mdns_ok=True, pt_gte_37=True)
    g2 = HostReadings(pt_gte_30=False, mdns_ok=False, pt_gte_37=False)
    gens = [g1, g2]
    calls: list[tuple[str, bool | None]] = []

    async def _fresh(*, ttl_s: float = 90.0, fresh: bool = False) -> HostReadings:  # noqa: ARG001
        calls.append(("host_readings", fresh))
        return gens[min(len(calls) - 1, 1)]

    def _cached(*, ttl_s: float = 90.0) -> HostReadings | None:  # noqa: ARG001
        calls.append(("cached_readings", None))
        return gens[min(len(calls) - 1, 1)]

    monkeypatch.setattr(ts_mod, "host_readings", _fresh)
    monkeypatch.setattr(ts_mod, "cached_readings", _cached)

    _boss, h, pid = await _setup(client, make_user, "E3")
    did = await _device_row(session, pid, name="换代设备", serial="192.168.1.95:41000",
                            transport="wireless_tls", frame=_frame(sdk=34))

    for probe, label in ((True, "host_probe=true"), (False, "默认吃缓存")):
        calls.clear()
        query = {"host_probe": "true"} if probe else {}
        out = (await _ts(client, h, pid, did, **query)).json()
        # 一次动作只取一次，而且取的必须是那一条分支该取的函数与实参：
        # 默认分支若偷偷走 host_readings，len 仍是 1、内容照样自洽，只有函数名能揭穿它，
        # 而「默认不发子进程」这句话恰恰挂在函数名上（cached_readings 才不发）。
        expected = [("host_readings", True)] if probe else [("cached_readings", None)]
        assert calls == expected, f"{label}: 取数走了 {calls}"
        # 两格必须来自同一代：这代 PT 够 ⇒ pair_cli True 且没有 PT 类闸门
        assert out["host_caps"]["pair_cli"] is True, label
        assert out["plan"]["ok"] is True and out["plan"]["gate"] is None, label
        # mDNS 同理（本代通）：wireless_tls 那一格不看它，但能力位必须说"通"
        assert out["host_caps"]["mdns"] is True, label
        assert out["host_caps"]["adb_wifi2_auto_reconnect"] is True, label


async def test_two_generations_would_actually_contradict(client, make_user, session,
                                                         monkeypatch) -> None:
    """上一条腿的判别自证：两代读数之间**确有**可观测差别，否则一致性断言只是装饰。

    `calls == 1` 是结构断言；那三条内容一致性只有在两代结论不同时才真的在防什么。
    这里不靠"相信 fake 会不同"，而是直接把两代喂给同一段判定与同一份能力位函数，
    证明「plan 一边、caps 一边」如果各拿一代，界面就会拿到一对矛盾的结论。
    """
    from app.modules.adb_test import troubleshoot_services as ts_mod
    from app.modules.execution.adb_connect import advisory_only, connect_plan
    from app.modules.execution.adb_probe import HostReadings
    from app.shared.adb_flavor import host_capabilities

    g1 = HostReadings(pt_gte_30=True, mdns_ok=True, pt_gte_37=True)
    g2 = HostReadings(pt_gte_30=False, mdns_ok=False, pt_gte_37=False)

    _boss, h, pid = await _setup(client, make_user, "E3b")
    did = await _device_row(session, pid, name="判别对照", serial="192.168.1.96:41000",
                            transport="wireless_tls", frame=_frame(sdk=34))

    def _plan(r: HostReadings):
        return connect_plan("wireless_tls", "192.168.1.96:41000", 34,
                            pt_gte_30=r.pt_gte_30, mdns_ok=r.mdns_ok)

    p1, p2 = _plan(g1), _plan(g2)
    assert p1.ok is True, "两代等价 ⇒ 上一条腿的一致性断言测不出东西"
    assert p2.ok is False and p2.gate == "platform_tools_too_old"
    assert advisory_only(p2) is None, "PT 类闸门不是 advisory，混进 advisory 就是另一条口径"
    c1 = host_capabilities(g1.pt_gte_30, g1.pt_gte_37, g1.mdns_ok)
    c2 = host_capabilities(g2.pt_gte_30, g2.pt_gte_37, g2.mdns_ok)
    assert c1 == {"pair_cli": True, "mdns": True, "adb_wifi2_auto_reconnect": True}
    assert c2 == {"pair_cli": False, "mdns": False, "adb_wifi2_auto_reconnect": False}
    # 「plan 用 g1、caps 用 g2」就是那条自相矛盾的一屏：通路说能连，能力位说本机没 adb pair
    assert p1.ok is True and c2["pair_cli"] is False
    # 顺带钉住 monkeypatch 的目标名真的存在（改名会让上一条腿静默失效 = 假绿）
    assert callable(ts_mod.host_readings) and callable(ts_mod.cached_readings)


async def test_drawer_does_not_mutate_the_device_row(client, make_user, session) -> None:
    """抽屉打开前后，库上的行一字不动（status/last_state/serial 都不许被"顺手修一下"）。

    这条是"只读"的库侧证据，与 E1 的子进程侧证据是两回事：不发 adb 也可能写库
    （比如"打开抽屉就记一次最近查看时间"这类看着无害的动作）。
    """
    from app.modules.adb_test.models import AdbDevice

    _boss, h, pid = await _setup(client, make_user, "E4")
    did = await _device_row(session, pid, name="不许动我", serial="192.168.1.97:5555",
                            transport="tcpip", frame=_frame())

    def _snap(row) -> tuple:
        return (row.status, row.serial, row.transport, row.updated_at,
                str(row.last_state))

    before = (await session.execute(select(AdbDevice).where(AdbDevice.id == did))).scalar_one()
    snapshot = _snap(before)

    assert (await _ts(client, h, pid, did)).status_code == 200

    after = (await session.execute(select(AdbDevice).where(AdbDevice.id == did))).scalar_one()
    assert _snap(after) == snapshot


# ── 六、鉴权、可见性与回收站 ───────────────────────────────────────────────────


async def test_permission_outsider_and_member_without_adb_read(client, make_user,
                                                               session) -> None:
    """路人 403 forbidden；有成员身份但没有 adb:device:read 的成员 403 并报出缺的那枚 perm。

    第二半用 `test_adb_device.py` 同款做法（自定义角色只给 adb:case:read）——内置 READONLY
    的 glob 是 `*:read`，恰好覆盖本端点，用它测不出 perm 门有没有生效。
    """
    _boss, hb, pid = await _setup(client, make_user, "F1")
    did = await _device_row(session, pid, name="权限设备", serial="192.168.1.98:5555",
                            transport="tcpip", frame=_frame())

    stranger, hs = await make_user("d415stranger")
    r = await _ts(client, hs, pid, did)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "forbidden"

    role = await client.post("/api/v1/custom-roles", json={
        "project_id": pid, "name": "只读用例" + pid[:4], "template_code": "READONLY",
        "perms": ["adb:case:read"]}, headers=hb)
    assert role.status_code == 201, role.text
    mate, hm = await make_user("d415mate" + pid[:4])
    put = await client.put(f"/api/v1/projects/{pid}/members/{mate.id}",
                           json={"role_code": role.json()["code"]}, headers=hb)
    assert put.status_code == 200, put.text

    r = await _ts(client, hm, pid, did)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "insufficient_permission"
    assert r.json()["details"]["perm"] == "adb:device:read"


async def test_private_row_invisible_to_other_member(client, make_user, session) -> None:
    """别人的私有设备（project_public=False）对同项目成员是 404，与不存在同码同文案。

    排错抽屉比详情端点更该守这条：它把宿主机信息与知识库结论一起端出去，
    泄露的不只是"有这台"，还有"这台现在怎么了"。
    """
    boss, hb, pid = await _setup(client, make_user, "F2")
    did = await _device_row(session, pid, name="老板的私有机", serial="192.168.1.99:5555",
                            transport="tcpip", frame=_frame(),
                            owner_id=boss.id, project_public=False)

    mate, hm = await make_user("d415mate2" + pid[:4])
    assert (await client.put(f"/api/v1/projects/{pid}/members/{mate.id}",
                             json={"role_code": "MEMBER"}, headers=hb)).status_code == 200

    r = await _ts(client, hm, pid, did)
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"
    assert "ADB 设备不存在" in r.json()["message"]
    # 正对照：老板自己看同一行是 200（否则上面的 404 只证明路由挂了）
    assert (await _ts(client, hb, pid, did)).status_code == 200


async def test_recycled_row_is_not_diagnosable(client, make_user, session) -> None:
    """回收站里的行不给排错读数（与 adb_device_get 同款拦截）。

    理由不是"看不到"，而是"别去修"：回收站意味着 purge 流程走了一半，
    给它一屏能力位与处置建议，等于鼓励用户去救一个正在被清除的对象。
    """
    _boss, h, pid = await _setup(client, make_user, "F3")
    did = await _device_row(session, pid, name="回收站里的", serial="192.168.1.100:5555",
                            transport="tcpip", frame=_frame(), status="recycled")

    r = await _ts(client, h, pid, did)
    assert r.status_code == 404, r.text
    assert "回收站" in r.json()["message"]


async def test_missing_device_is_404(client, make_user) -> None:
    _boss, h, pid = await _setup(client, make_user, "F4")
    r = await _ts(client, h, pid, "no-such-device")
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"


# ── 七、工具面与帧词表 ─────────────────────────────────────────────────────────


async def test_tool_surface_is_read_effect(client, make_user, session) -> None:
    """服务在工具面上的 effect/perm 正确：只读能力挂成 write 等于给 agent 一个假写门。

    顺带钉住"这张抽屉对 agent 也是同一个端点"——不是只挂了 HTTP 而工具面漏登记。
    """
    _boss, h, pid = await _setup(client, make_user, "G1")
    did = await _device_row(session, pid, name="工具面", serial="192.168.1.101:5555",
                            transport="tcpip", frame=_frame())
    assert (await _ts(client, h, pid, did)).status_code == 200

    tools = (await client.get("/api/v1/agent/tools", params={"project_id": pid},
                              headers=h)).json()["items"]
    by_name = {t["name"]: t for t in tools}
    assert "adb_device_troubleshoot" in by_name
    assert by_name["adb_device_troubleshoot"]["effect"] == "read"
    assert by_name["adb_device_troubleshoot"]["perm"] == "adb:device:read"


async def test_drawer_frame_keys_are_the_shared_vocabulary(client, make_user, session) -> None:
    """帧的读法只有一套：抽屉能读的键 = `_state_frame` 会写的键。

    卡片与抽屉各写一套读法，就会出现「卡片正常、抽屉 500」或更糟的「抽屉多读一个
    永远不存在的键，那一格永远未知」。这里拿生产构造器的键集合当分母比对。
    """
    from app.modules.adb_test.device_services import _state_frame

    produced = set(_state_frame(model=None, os_version=None, online=False,
                                battery_level=None).keys())
    assert produced == set(FRAME_KEYS), f"帧词表漂移：{produced ^ set(FRAME_KEYS)}"

    _boss, h, pid = await _setup(client, make_user, "G2")
    did = await _device_row(session, pid, name="键集合", serial="192.168.1.102:5555",
                            transport="tcpip",
                            frame=_frame(**{k: None for k in FRAME_KEYS}))
    # 全键齐全但全 None：形状门不许 500（值未知与键缺失在出参上必须是同一副面孔）
    r = await _ts(client, h, pid, did)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["auth_state"] == "unknown" and out["error"] is None and out["sdk"] is None
