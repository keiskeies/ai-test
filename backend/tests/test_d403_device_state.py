"""D403-a/D409-c 的解析层门：state 原文 → 六档，以及 track 字节 → 清单快照。

为什么先钉解析层：这两处是**唯一解析点**（心跳、建连首帧、执行核、排错抽屉都读它们）。
唯一解析点出错的特点是"全仓一起错而且很安静"——判定与展示同源，界面与日志不会互相矛盾，
所以没有任何别的测试会替我发现。这里全部是纯函数零 IO，不碰库、不碰 adb server。

四条反直觉口径：
- **未知 state 归 error 且原文必须留在 raw_state**。归 unknown 会把「adb 加了新档」
  和「我一行都没读到」混成同一份病历，而这两件事的运维动作完全相反（前者要升级解析表，
  后者要查线）。
- **阴性断言配同命名空间的阳性对照**：断言"`usb` 缺省时是 None 不是空串"之前，
  先断言同一张表上 `model` 能读出来——否则可能只是解析器整个没工作。
- **`rest` 的语义是"从最后一枚已产出边界算起"**，不是"最后没读完的字节"。这条专门有
  一刀（切在行完整、边界未到）：切错会得到"设备明明在、清单显示 0 台"的假绿。
- **分帧错位的四种字节形状逐个喂**（负号、下划线、前导空格、超上限），因为 Python 的
  `int(x,16)` 对前三者都"接受"，只看会不会抛异常的话这四条会绿三条。
"""
from __future__ import annotations

from app.modules.execution import adb_state as S


def _frame(payload: bytes) -> bytes:
    """按实测语法造一帧：4 位十六进制长度 + payload（含自己的 `\\r`）+ 一枚 `\\n`。"""
    return b"%04x" % len(payload) + payload + b"\n"


# ── classify_state：§2.2 的 11 档 + 词表外兜底 ──────────────────────────

def test_state_table_covers_all_eleven_raw_states() -> None:
    """11 档原文各有归属，且**只有 device 算在线**。

    分母是 adb 自己的 state 词表（§2.2），不是"我们想支持的几档"：漏一档的表会在
    那一档出现时静默走 error 兜底，界面显示"异常"，而它其实只是 recovery 模式。
    """
    online: list[str] = []
    for raw in ("device", "unauthorized", "authorizing", "connecting", "offline",
                "bootloader", "recovery", "rescue", "sideload", "detached", "host"):
        st = S.classify_state(raw)
        assert st.raw_state == raw, raw
        assert st.auth_state in S.AUTH_STATES, (raw, st.auth_state)
        if st.online:
            online.append(raw)
    assert online == ["device"], f"online 只允许 device 一档，实测 {online}"


def test_unauthorized_and_authorizing_are_distinct_and_not_online() -> None:
    """差一点授权 ≠ 离线，但也不算在线：两档都带 auth 病历 + 能照着做的话。

    这条是"用户看得懂"的底座：把 authorizing 当 offline 会催用户拔插线，
    而正确答案是等 2–5 秒。
    """
    una = S.classify_state("unauthorized")
    auth = S.classify_state("authorizing")
    assert (una.auth_state, una.error_kind) == ("unauthorized", "auth")
    assert (auth.auth_state, auth.error_kind) == ("authorizing", "auth")
    assert una.online is False and auth.online is False
    assert S.auth_hint("unauthorized") and "USB 调试" in S.auth_hint("unauthorized")
    assert S.auth_hint("authorizing") and "等" in S.auth_hint("authorizing")
    # ready / unknown 没有"你该做点什么"，不许编一句出来
    assert S.auth_hint("ready") is None and S.auth_hint("unknown") is None


def test_unknown_raw_state_is_error_not_unknown_and_keeps_text() -> None:
    """词表外的新档 → error + 原文留存；unknown 只留给"一行都没读到"。"""
    weird = S.classify_state("some-new-adb-state")
    assert weird.auth_state == "error"
    assert weird.error_kind == "other"
    assert weird.raw_state == "some-new-adb-state", "兜底档不许丢原文"
    assert weird.online is False

    none_read = S.classify_state(None)
    assert none_read.auth_state == "unknown"
    assert none_read.raw_state is None
    assert none_read.error_kind is None


def test_host_markers_from_state_column_are_host_kind() -> None:
    """Linux 的 `no permissions (...)` 出现在 state 列 → host 病历（运维问题，不是设备坏了）。"""
    st = S.classify_state("no permissions (user in plugdev group; are your udev rules wrong?)")
    assert (st.auth_state, st.error_kind) == ("error", "host")
    assert st.raw_state and st.raw_state.startswith("no permissions (")


# ── parse_get_state：rc≠0 时读原文，不读退出码 ──────────────────────────

class _Res:
    """鸭子类型的 AdbResult 替身（adb_state 必须零依赖，不许 import adb_cli）。"""

    def __init__(self, *, ok: bool, text: str = "", error: str = "", verbatim: str = "") -> None:
        self.ok = ok
        self.text = text
        self.error = error
        self.verbatim = verbatim or error


def test_get_state_failure_uses_verbatim_not_our_own_sentence() -> None:
    """失败原文走 `verbatim`：走 `error` 会拿到我们编的「adb 命令退出码 N」，永远撞不中 marker。

    这条是本模块最容易静默退化的地方：所有失败都退化成 unknown，而 §2.3 那张表
    本来能把 unauthorized / still authorizing / not found 各归各档。
    """
    st = S.parse_get_state(_Res(ok=False, error="adb 命令退出码 1",
                                verbatim="error: device unauthorized"))
    assert st.auth_state == "unauthorized", st
    st2 = S.parse_get_state(_Res(ok=False, verbatim="error: device still authorizing"))
    assert st2.auth_state == "authorizing", st2
    st3 = S.parse_get_state(_Res(ok=False, verbatim="error: device 'x:5555' not found"))
    assert st3.auth_state == "offline" and st3.error_kind == "connection", st3
    # 「not found」≠「设备坏了」：不许对用户说设备不存在，也不许归 error（error 不走重放）


def test_get_state_success_reads_text() -> None:
    st = S.parse_get_state(_Res(ok=True, text="device\n"))
    assert (st.auth_state, st.online) == ("ready", True)


# ── parse_device_row / parse_devices_detailed：列归属只判一次 ───────────

def test_row_parser_narrow_and_detailed_share_one_entry() -> None:
    """窄格式（制表符）与 `-l`（22 宽补齐 + 扩展列）都走同一个入口，raw_state 同源。"""
    narrow = S.parse_device_row("emulator-5580\toffline")
    assert narrow is not None
    assert (narrow.serial, narrow.raw_state, narrow.extras) == ("emulator-5580", "offline", {})

    # 本机 PT 37.0.0 实测的 `-l` 一行（13 字符串号后补到 22 宽，再一个空格）
    det = S.parse_device_row("emulator-5580          offline transport_id:299")
    assert det is not None
    assert (det.serial, det.raw_state) == ("emulator-5580", "offline")
    assert det.transport_id == "299"
    assert det.model is None


def test_row_parser_extras_absent_is_none_not_empty_string() -> None:
    """缺的 key 是 None 而不是 ""：`usb` 在网络通路上就没有，编个空串会显示假的"USB 口：无"。

    阳性对照同命名空间：同一张表上 `model` 读得出来，才说明"读不出来"不是因为解析器整个没跑。
    """
    row = S.parse_device_row("Pixel-7-a1b2   device product:panther model:Pixel_7 device:panther "
                             "transport_id:12 usb:1-3")
    assert row is not None
    assert row.model == "Pixel_7", "阳性对照：解析器在工作"
    assert row.transport_id == "12"
    assert row.extras["usb"] == "1-3"
    assert row.extras.get("usb") is not None
    net = S.parse_device_row("192.168.1.50:5555   device product:panther model:Pixel_7 "
                             "transport_id:13")
    assert net is not None
    assert net.model == "Pixel_7"          # 同一行里读得到的字段仍然读得到
    assert net.extras.get("usb") is None   # 网络通路没有 usb 列 → None
    assert "usb" not in net.extras, "不许把缺列写成空串"


def test_row_parser_survives_serial_with_spaces() -> None:
    """serial 可以带空格（§4.1 的 dns-sd 实例名）：扫 key 定列，不按空格序切。

    按"第 2 个空格"切列会把 `Pixel` 当 serial、`7:45123` 当 state——那是把一台好设备
    登记成一台不存在的机器。
    """
    row = S.parse_device_row("Pixel 7:45123        device product:panther model:Pixel_7 "
                             "transport_id:44")
    assert row is not None
    assert row.serial == "Pixel 7:45123", row.serial
    assert row.raw_state == "device"
    assert row.transport_id == "44"


def test_row_parser_rejects_header_and_daemon_noise() -> None:
    """表头/daemon 提示/`error:` 行不是设备：混进返回值＝凭空多一台机器。"""
    for noise in ("List of devices attached", "* daemon not running; starting now on port 5037",
                  "* daemon started successfully", "error: no devices/emulators found",
                  "", "   "):
        assert S.parse_device_row(noise) is None, noise


def test_parse_devices_detailed_filters_noise_but_keeps_every_real_row() -> None:
    text = ("List of devices attached\r\n"
            "emulator-5580          offline transport_id:299\r\n"
            "192.168.1.50:5555      device product:panther model:Pixel_7 transport_id:300\r\n"
            "\r\n")
    rows = S.parse_devices_detailed(text)
    assert [r.serial for r in rows] == ["emulator-5580", "192.168.1.50:5555"], rows
    assert [r.transport_id for r in rows] == ["299", "300"]


def test_parse_devices_narrow_table_still_works() -> None:
    """窄表口径不变（D410 的端口找回在读它）：加 `-l` 解析不许动坏窄解析。"""
    rows = S.parse_devices("List of devices attached\n192.168.1.50:5555\tdevice\n\n")
    assert rows == [("192.168.1.50:5555", "device")]


# ── parse_track_read：字节语法逐形状 ───────────────────────────────────

def test_track_read_matches_measured_byte_sequence() -> None:
    """本机实测形状（裸 `0000` 开场，随后同一份快照连着来两份）产出「空 + 两份相同」。

    "两份相同"是这条的重点：清单没变时 server **一般**不说话（变化驱动、无 keepalive），
    但同一份清单连着来两份是真实发生过的——取证那台机器上一台 `offline` 模拟器反复掉线/
    回来，server 每次都如实广播：`-l` 的帧能看出它其实每次都换了 transport_id
    （1362→1366 一路在变），而窄格式的帧字节完全相同。所以消费侧不能把"来了一帧"
    当"清单变了"（那是 D411 的 changed 字段要解决的）。
    早先这里把同一批取证写成"adb 在清单没变时也每 1.25s 重发"，是误读：那条流是
    事件驱动的，把"应该每轮都有新帧"当存活判据会在空闲期天天误报流死（见 adb_cli 实测段）。
    """
    one = _frame(b"emulator-5580\toffline\r")
    res = S.parse_track_read(b"0000" + one + b"0000" + one + b"0000")
    assert res.ok and res.rest == b"", res.error
    assert [tuple((r.serial, r.raw_state) for r in s) for s in res.snapshots] == [
        (), (("emulator-5580", "offline"),), (("emulator-5580", "offline"),)
    ]


def test_track_read_detailed_frames_carry_transport_id() -> None:
    """`-l` 的推送帧自己带 transport_id ⇒ 不必"窄流 + 变化时再 devices -l"两段拼。"""
    one = _frame(b"emulator-5580          offline transport_id:299\r")
    res = S.parse_track_read(b"0000" + one + b"0000")
    assert res.ok, res.error
    # 先数份数再取第二份：直接 snapshots[1][0] 在实现退化时会抛 IndexError，
    # 报"下标越界"而不说"少了一份快照"——红要红在断言上，不要红在栈里。
    assert len(res.snapshots) == 2, [len(s) for s in res.snapshots]
    row = res.snapshots[1][0]
    assert (row.serial, row.raw_state, row.transport_id) == ("emulator-5580", "offline", "299")


def test_track_read_empty_list_is_an_empty_snapshot_not_absence() -> None:
    """拔光设备时 adb 只发裸 `0000`：必须产空快照，否则心跳会把最后一批设备永远标成在线。

    判别句「这条在什么输入下会红？」——如果实现改成"空清单不产快照"，这条立刻红。
    """
    res = S.parse_track_read(b"0000" * 3)
    assert res.ok and [len(s) for s in res.snapshots] == [0, 0, 0], res


def test_track_read_split_between_row_and_boundary_keeps_rows() -> None:
    """切在"行已完整、收尾 0000 未到"：这一轮**不产快照**，行留在 rest 里下一轮重算。

    这是最容易写错也最难查的一刀：若解析器就地消费行帧再等边界，下一轮会得到一份
    空清单——设备明明连着，界面说拔光了。假绿里最贵的那种。
    """
    one = _frame(b"emulator-5580\toffline\r")
    first = S.parse_track_read(b"0000" + one)
    assert first.ok and first.snapshots == ((),), first.snapshots
    assert first.rest == one, first.rest
    second = S.parse_track_read(first.rest + b"0000")
    assert second.ok and second.rest == b"", second
    assert [tuple(r.serial for r in s) for s in second.snapshots] == [("emulator-5580",)]


def test_track_read_split_inside_a_frame_is_restored() -> None:
    """切在帧中间（半截长度前缀/半截 payload）：等下一批字节后仍能读回完整一份。"""
    one = _frame(b"emulator-5580\toffline\r")
    cut = 6
    first = S.parse_track_read(b"0000" + one[:cut])
    assert first.ok and first.snapshots == ((),) and first.rest == one[:cut]
    second = S.parse_track_read(first.rest + one[cut:] + b"0000")
    assert second.ok and second.rest == b""
    assert [tuple((r.serial, r.raw_state) for r in s) for s in second.snapshots] == [
        (("emulator-5580", "offline"),)
    ]


def test_track_read_misframing_is_error_not_wait_more() -> None:
    """四种"看着能读"的坏字节逐个判红。

    只断言"会抛异常"的话这四条会绿三条：Python 的 `int(b'-001',16)`、`int(b'0_16',16)`、
    `int(b' 016',16)` 全都成功（分别给 -1、16、16）。前三种一旦"成功"就会让偏移歪一位，
    之后仍能凑出合法前缀 ⇒ 得到一份看起来正常、其实整份读歪的清单。
    """
    for bad in (b"-001", b"0_16", b" 016", b"zzzz", b"ffff"):
        res = S.parse_track_read(b"0000" + bad)
        assert res.ok is False, f"{bad!r} 被当成合法前缀：{res}"
        assert res.error, bad
        assert "0000" not in (res.error or "")  # 报错报的是坏的那一枚，不是上一枚边界

    # 合法但离谱的声明长度（65535 > 上限）：等下去是假的，判流断重启才诚实
    big = S.parse_track_read(b"0000fffe" + b"x" * 20)
    assert big.ok is False and "上限" in (big.error or ""), big.error


def test_track_read_complete_payload_without_tail_newline_waits() -> None:
    """payload 齐了但帧尾 `\\n` 还没到（TCP 可以切在任意字节）：**等**，不许报错位。

    这条专门钉"短读判据是 `size + 1` 而不是 `size`"。写成 `< size` 时，这里会把缺帧尾
    读成"帧尾 b'' 不是换行"——一次完全正常的分片投递变成一次流重启；真机的推送是一串
    连续帧（插一排设备时 server 连发），每切在这一位就白重启一次，心跳永远在重启、
    永远补一次全量枚举，把 D409-c 要省的 subprocess 又加回来了。与下一条（帧尾真的是坏字节）互为阴阳。
    """
    one = _frame(b"emulator-5580\toffline\r")
    first = S.parse_track_read(b"0000" + one[:-1])   # 只差最后一枚 `\n`
    assert first.ok is True, f"完整的 payload 被当成错位：{first.error}"
    assert first.snapshots == ((),) and first.rest == one[:-1], first
    second = S.parse_track_read(first.rest + b"\n" + b"0000")
    assert second.ok and second.rest == b""
    assert [tuple(r.serial for r in s) for s in second.snapshots] == [("emulator-5580",)]


def test_track_read_bad_frame_tail_is_error() -> None:
    """帧尾不是换行 = 错位。继续按"下一枚四位是前缀"读会整份歪掉，宁可红。"""
    good = _frame(b"x\ty\r")
    assert good.endswith(b"\n")
    res = S.parse_track_read(b"0000" + good[:-1] + b"X")
    assert res.ok is False and "帧尾" in (res.error or ""), res.error


def test_track_error_text_mentions_track_devices() -> None:
    """病历里要点名是哪条命令：排错抽屉（D415）只展示原文，读者得知道是谁在报错。"""
    res = S.parse_track_read(b"0000zzzz")
    assert "track-devices" in (res.error or ""), res.error
