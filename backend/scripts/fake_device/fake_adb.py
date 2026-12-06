#!/usr/bin/env python3
"""假 adb 可执行（1D T1，蓝图 §14「假设备 fixture 供 CI」，plan 2026-11-16-1d T1）。

给 CI / 单测 / e2e 一台**没有真设备也能跑通全链**的设备：它替的是 `execution/adb_cli.py`
那一层 subprocess 真二进制，不改产品分支逻辑（fixture 是白盒替身，不是产品里藏测试分支）。

用法：把这个脚本（Windows 上是 `fake_adb.cmd`；POSIX 上是它自己，带 shebang）作为
`settings.adb_path` 喂给产品代码。产品代码永远用 list-form 调它（取证 ⑤ MSYS 路径坑），
fake 也是 list-form 解析，两边夹好再也不碰 shell 字符串。

跨进程可控：每次调用读**状态文件**（JSON，`FAKE_ADB_STATE` 环境变量指定；未设则用
`fake_device.state_path()` 的默认值）。test/e2e 往状态文件写想要的形状（哪个设备上线、
`connect` 要不要失败、`uiautomator dump` 输出哪棵 XML、文件系统落在哪个目录），fake
每次都读最新——所以后端 webServer 进程里跑着产品代码，e2e spec 却能实时改它看到的设备。

状态文件 JSON 形状（全部可选，缺省即默认行为）：
    devices:  [{serial, state: "device"|"offline"}]   「adb devices」的列（默认: 无）
    connect_fail: [serial...]   connect 这些串行必须失败（默认: 全成功）
    getprops: {prop: value}     getprop / shell getprop 的返回值（默认给机型/系统/序列号）
    dump_xml:  <hierarchy>      uiautomator dump 写入的 XML（默认内置一棵可命中文本的树）
    dump_rc:   0 | 137          模拟 u2 占用时的 137（取证 ③ 的互斥）
    file_root: 目录             push 落地的「设备文件系统」根（默认 <temp>/fake_adb_files）
    screenrecord_size: int      screenrecord 产出的字节数（默认 46650，取证 ⑥ 量到的量级）
    battery:   {level, status}  dumpsys battery 的返回（默认 level=87 status=2）
    shell_rc:  dict             {"cmd": rc} 覆盖特定 shell 命令的退出码（默认全 0）
    install_fail: [apk名...]    这些包名的 `adb install` 退出码 1 + 失败文案（默认全 Success）
    install_no_success: [apk名..] 退出码 0 但**不打 Success**（测「只认 rc 就报成功」的假绿）
    version:   {client, platform_tools}  `adb version` 的两行（默认 1.0.41 / 35.0.2-12147458）
    mdns:      {check_ok: bool, services: [{service, instance, host, port}]}
                                 `adb mdns check|services`（默认 check_ok=false：假设备没有
                                 组播，**保守方向缺省**——忘了配就得到"不可用"，不会假绿）
    get_state: {serial: state|null}      `adb -s <serial> get-state` 的**显式覆盖**；缺省从
                                 devices 派生（同一份真相）。覆盖存在的唯一理由：造 D411
                                 「枚举里还在、单台探活已拿不到」的瞬时错位那一格
    reconnect_ok: bool                   `adb reconnect` 是否成功（默认 true；false 时打
                                 `adb: unable to reconnect <serial>` + rc 1）

调用留痕（D409-b 的 argv 断言靠它，不是靠真 server）：每次调用往 `<状态文件>.calls.jsonl`
追加一行 JSON（`{"argv": [...], "server": {host,port}|null, "cmd": "devices", "serial": ...}`）。
单独一个文件而不是往状态 JSON 里塞：状态文件是**测试写给 fake 读**的输入，测试随时整体
原子替换；调用记录是 **fake 写给测试读**的输出，两者同一文件会互相覆盖（set_state 的
os.replace 会抹掉留痕，留痕的追加会读到半截状态）。`FAKE_ADB_CALLS` 可显式指定路径。

"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import struct
import sys
import tempfile
import zlib
from pathlib import Path

DEFAULT_DUMP_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<hierarchy rotation="0">'
    '  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" '
    'package="com.example.demo" content-desc="" checkable="false" checked="false" '
    'clickable="false" enabled="true" focusable="false" focused="false" '
    'scrollable="false" long-clickable="false" password="false" selected="false" '
    'bounds="[0,0][1080,2220]">'
    '    <node index="1" text="登录" resource-id="com.example.demo:id/btn_login" '
    'class="android.widget.Button" package="com.example.demo" content-desc="" '
    'checkable="false" checked="false" clickable="true" enabled="true" '
    'focusable="true" focused="false" scrollable="false" long-clickable="false" '
    'password="false" selected="false" bounds="[400,1000][680,1160]"/>'
    '    <node index="2" text="订单工作台" resource-id="com.example.demo:id/title" '
    'class="android.widget.TextView" package="com.example.demo" content-desc="" '
    'checkable="false" checked="false" clickable="false" enabled="true" '
    'focusable="false" focused="false" scrollable="false" long-clickable="false" '
    'password="false" selected="false" bounds="[300,300][780,420]"/>'
    '  </node>'
    '</hierarchy>'
)


def _png_bytes(w: int = 320, h: int = 180, rgb: tuple[int, int, int] = (76, 175, 80)) -> bytes:
    """纯 stdlib 的真 PNG（不是文本）：给截图/缩略图做字节往返，PIL/浏览器都能打开。"""
    def _chunk(tag: bytes, data: bytes) -> bytes:
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    row = b"\x00" + bytes(rgb) * w
    idat = _chunk(b"IDAT", zlib.compress(row * h))
    return b"\x89PNG\r\n\x1a\n" + ihdr + idat + _chunk(b"IEND", b"")


def _state_path() -> Path:
    p = os.environ.get("FAKE_ADB_STATE")
    if p:
        return Path(p)
    return Path(tempfile.gettempdir()) / "tp_fake_adb_state.json"


def state_path() -> Path:
    """给测试/夹具用的公开入口：同一个解析，Windows .cmd 也是这枚。"""
    return _state_path()


def write_state(data: dict) -> Path:
    """测试把想要的设备形状写进状态文件（原子写，避免与读竞争）。"""
    p = _state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, p)
    return p


def _load_state() -> dict:
    try:
        raw = _state_path().read_bytes()
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _calls_path(state_file: Path | None = None) -> Path:
    """留痕文件路径的唯一解析（fake 写、测试读，两边不许各拼一遍）。

    显式 `FAKE_ADB_CALLS` 优先；否则挂在状态文件旁边 `<state>.calls.jsonl`——跟着状态文件
    走是关键：FakeDeviceManager 每次新建一个 temp 根，状态文件在根里，留痕若落在固定的
    全局 temp 位置就会把不同夹具的调用混成一份，「这条测试看到 0 次 connect」立刻失真。
    """
    env = os.environ.get("FAKE_ADB_CALLS")
    if env:
        return Path(env)
    base = state_file or _state_path()
    return base.with_name(base.name + ".calls.jsonl")


def _record_call(argv: list[str], *, server: dict | None, serial: str | None,
                 cmd: str, mode: str) -> None:
    """把这次调用的 argv 原样落一行 JSONL（D409-b 用它钉「每个动词都带了端点参数」）。

    写失败**不许影响命令本身**：fake 首先是一个 adb 替身，留痕是附赠。真 adb 不会因为
    日志盘满而不执行命令，这里也不许——测试若依赖留痕，它会在读不到时给出可诊断的空集，
    而不是让被测代码换一条行为路径（那才是把测试脚手架长进产品替身里）。
    """
    try:
        rec = {"argv": list(argv), "server": server, "serial": serial, "cmd": cmd, "mode": mode}
        p = _calls_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except OSError:
        pass


def read_calls(state_file: Path | None = None) -> list[dict]:
    """测试侧读取留痕。缺文件 = 空列表（调用方自己判「空＝没调过」还是「空＝没配留痕」）。"""
    try:
        lines = _calls_path(state_file).read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out: list[dict] = []
    for ln in lines:
        ln = ln.strip()
        if not ln:
            continue
        try:
            out.append(json.loads(ln))
        except ValueError:
            continue  # 并发追加的半行：跳过比炸掉整份读数更有用
    return out


def clear_calls(state_file: Path | None = None) -> None:
    """清空白板（同一份解析；文件不存在＝已清空）。"""
    try:
        _calls_path(state_file).unlink()
    except FileNotFoundError:
        pass


def _file_root(state: dict) -> Path:
    r = Path(state.get("file_root") or (Path(tempfile.gettempdir()) / "tp_fake_adb_files"))
    r.mkdir(parents=True, exist_ok=True)
    return r


def _device_path(state: dict, remote: str) -> Path:
    """远端路径 /sdcard/x.mp4 → 设备文件系统的宿主等价路径（fake 的「设备侧存储」）。"""
    clean = remote.replace("\\", "/").lstrip("/")
    p = _file_root(state) / clean
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _print(s: str) -> None:
    # 所有文本输出走 stdout（adb_cli 收了 text 的走 text，收了 bytes 的走 bytes）；stderr 留空
    sys.stdout.write(s + "\n")


def _devices(state: dict) -> None:
    _print("List of devices attached")
    for d in state.get("devices", []):
        _print(f"{d['serial']}\t{d.get('state', 'device')}")
    _print("")


def _connect(state: dict, serial: str) -> None:
    # 实测口径（本机 PT 37.0.0，2026-12-06，用私有的 -P 5039 server 量，不碰 IDE 的 5037）：
    # 失败**也是 rc=0**，失败原文在 **stdout**——`cannot connect to <a>: …(10061)`（端口拒绝）、
    # `cannot resolve host '<s>' and port 5555: …(11001)`（串号被当主机名）。fake 原先
    # 「失败就 exit(1)」是把真机最坑的一条行为兜掉了：产品据此写 `if r.ok: 连上了`，
    # 打假设备全绿，打真设备就把连不上的地址写进库。所以现在失败也 rc=0。
    # 原文形态取二进制字面量 `failed to connect to ` / `cannot connect to `（都在 adb.exe 里），
    # 不自造措辞——排错抽屉要原样回显它。
    if serial in state.get("connect_fail", []):
        _print("cannot connect to " + serial + ": 由于目标计算机积极拒绝，无法连接。 (10061)")
        return
    _print(f"connected to {serial}")


def _getprop(state: dict, prop: str, serial: str | None = None) -> None:
    props = {
        "ro.product.model": "Pixel 3a (fake)",
        "ro.build.version.release": "12",
        "ro.product.manufacturer": "Google (fake)",
    }
    # 序列号**按设备派生**，不是一个常量：`ro.serialno` 是 D410 的 `hw_serial` 身份键，
    # 全部假设备共用一枚常量会让任何两台看起来像同一台物理机，§4.3 的冲突门与 D411 的
    # 「按 hw_serial 认领漂移地址」就永远测不到真东西。显式 getprops 仍可覆盖。
    props["ro.serialno"] = _hw_serial_of(serial)
    props.update(state.get("getprops", {}))
    _print(props.get(prop, ""))


def _hw_serial_of(serial: str | None) -> str:
    """serial → 稳定的假硬件序列号（同一 serial 每次调用同值，不同 serial 不同值）。"""
    if not serial:
        return "FAKEADB001"
    digest = hashlib.sha1(serial.encode("utf-8")).hexdigest()[:8].upper()
    return "FAKE" + digest


def _lookup(state: dict, serial: str | None) -> dict | None:
    for d in state.get("devices", []):
        if d.get("serial") == serial:
            return d
    return None


def _get_state(state: dict, serial: str | None) -> None:
    """`adb -s <serial> get-state`：单台最廉价探活（D411 步骤 3 的二次确认）。

    原文照 PT 37.0.0 实测与二进制字面量，不自造措辞——排错抽屉要原样回显它：
      在线   stdout `device`、rc 0
      不在   stderr `error: device '<serial>' not found`、rc 1（本机实测原文）
      授权/离线/其它 state：stderr `error: device <state>.`（二进制里的同族文案
      `device unauthorized.` / `device still authorizing` / `device offline`）

    **默认从 `devices` 派生**（同一份真相，不会出现"清单说在线、get-state 说没有"这种
    自己造出来的矛盾）。`get_state: {serial: state|null}` 是**显式覆盖**，专门用来造
    D411 步骤 3 要防的那一格：枚举与推送流瞬时错位（清单里还在、单台探活已经拿不到）。
    没有这个覆盖，「二次确认」这条分支就只能靠改产品代码触发——那是假绿。
    """
    override = state.get("get_state")
    if isinstance(override, dict) and serial in override:
        st = override[serial]
        if st is None:
            sys.stderr.write("error: device '" + (serial or "") + "' not found\n")
            sys.exit(1)
        if st == "device":
            _print("device")
            return
        sys.stderr.write("error: device " + str(st) + ".\n")
        sys.exit(1)
    dev = _lookup(state, serial)
    if dev is None:
        sys.stderr.write("error: device '" + (serial or "") + "' not found\n")
        sys.exit(1)
    st = dev.get("state", "device")
    if st == "device":
        _print("device")
        return
    sys.stderr.write("error: device " + str(st) + ".\n")
    sys.exit(1)


def _reconnect(state: dict, serial: str | None, target: str) -> None:
    """`adb [-s <serial>] reconnect [device|offline]`（§5：USB 唯一的重连路）。

    真机原文（PT 37.0.0 二进制字面量 `reconnecting ` + ` [` + `]`）：
    `reconnecting <serial> [<state>]`。**关键陷阱**：本机对一台不存在的 serial 实测
    rc=0 且**零输出**——所以调用方绝不可能只靠退出码判断重连成功，必须发完再 get-state
    确认。fake 若替产品把这个坑兜住（比如缺设备就报错），这条真机行为就永远测不出来。
    """
    if target not in ("", "device", "offline"):
        _print("usage: adb reconnect [device|offline]")
        sys.exit(1)
    if serial is None:
        _print("adb reconnect: need a device")
        sys.exit(1)
    if target == "offline":
        # 无 -s 的批量形态在本仓不用；带 serial 时真机同样按这台走，保持一致输出
        target = ""
    dev = _lookup(state, serial)
    if dev is None:
        return  # 实测：rc 0、无输出（见 docstring）
    if state.get("reconnect_ok", True) is False:
        # 原文取 adb.exe 的二进制字面量 `attempting to reconnect %s failed`（2026-12-06 扫串
        # 确认存在）。原先那句 `adb: unable to reconnect <s>` 在二进制里 **0 命中**——是编的，
        # 而配套测试还把它当"实测原文"钉住，等于用假原文校准排错文案。
        # **rc 保持 0**：真机这条命令的失败不改退出码（实测对不存在的 serial 是 rc=0 + 零输出），
        # 所以产品只能靠输出里的词 + 发完再 get-state 收口。fake 若在这里 exit(1)，
        # 产品写 `if rc.ok: 已重连` 就能打假设备全绿、打真设备报假成功。
        _print("attempting to reconnect " + str(serial) + " failed")
        return
    _print(f"reconnecting {serial} [{dev.get('state', 'device')}]")



def _dumpsys_battery(state: dict) -> None:
    b = state.get("battery", {"level": 87, "status": 2})
    _print("Current Battery Service state:")
    _print(f"  level: {b.get('level', 87)}")
    _print(f"  status: {b.get('status', 2)}")


def _dump_command(state: dict, out_path: str) -> None:
    """uiautomator dump：写 XML 到设备路径 + Android 那行人话。dump_rc=137 模拟取证 ③。"""
    if int(state.get("dump_rc", 0)) != 0:
        _print("")
        sys.exit(int(state["dump_rc"]))
    xml = state.get("dump_xml")
    if isinstance(xml, str):
        payload = xml.encode("utf-8")
    elif isinstance(xml, bytes):
        payload = xml
    else:
        payload = DEFAULT_DUMP_XML.encode("utf-8")
    _device_path(state, out_path).write_bytes(payload)
    raw_path = ("/sdcard/" + out_path.split("/")[-1]) if not out_path.startswith("/sdcard") else out_path
    _print(f"UI hierchary dumped to: {raw_path}")


def _push(state: dict, local_src: str, remote_dst: str) -> None:
    p = _device_path(state, remote_dst)
    p.write_bytes(Path(local_src).read_bytes())
    _print(f"{local_src}: 1 file pushed. 14.0 MB/s")


def _pull(state: dict, remote_src: str, local_dst: str) -> None:
    shutil.copyfile(_device_path(state, remote_src), local_dst)
    _print(f"{local_dst}: 1 file pulled. 14.0 MB/s")


def _screenrecord(state: dict, remote_path: str) -> None:
    # 取证 ⑥：录屏 = 起 screenrecord + 收尾 pkill -2 + pull。fake 立即产出定长字节。
    n = int(state.get("screenrecord_size", 46650))
    _device_path(state, remote_path).write_bytes(b"\x00\x00\x00\x18ftypmp42" + (b"R" * (n - 8)))
    _print("")


def _shell(state: dict, args: list[str], serial: str | None = None) -> None:
    """shell 子命令派发。args = shell 之后的词。"""
    if not args:
        return
    cmd = args[0]
    joined = " ".join(args)
    rc = state.get("shell_rc", {}).get(joined, 0)
    if cmd == "dumpsys" and len(args) >= 2 and args[1] == "battery":
        _dumpsys_battery(state)
    elif cmd == "getprop" and len(args) >= 2:
        _getprop(state, args[1], serial)
    elif cmd == "uiautomator" and len(args) >= 3 and args[1] == "dump" and len(args) >= 3:
        _dump_command(state, args[2])
    elif cmd == "screenrecord":
        if "--time-limit" in args and len(args) >= 3:
            _screenrecord(state, args[-1])
        # 不带 time-limit 的长录屏：http 分离执行的那个形态，fake 也立即产字节
        else:
            _screenrecord(state, args[-1])
    elif cmd == "pkill":
        pass  # 收尾杀 screenrecord：无事发生（fake 早已产完字节）
    elif cmd == "cat" and len(args) >= 2:
        p = _device_path(state, args[1])
        if p.exists():
            blob = p.read_bytes()
            # 文本内容走文本，字节内容原样落 stdout.buffer（cat 语义就是透传）
            try:
                _print(blob.decode("utf-8"))
            except UnicodeDecodeError:
                sys.stdout.buffer.write(blob)
        else:
            sys.exit(1)
    elif cmd in ("input", "am", "monkey", "pm", "sleep", "cmd"):
        pass
    else:
        # 未知 shell 命令：rc 由 shell_rc 决定（默认 0），stdout 空——不许瞎编输出
        pass
    if rc:
        sys.exit(int(rc))


def _exec_screencap() -> None:
    # 字节通道：绝不走文本（取证 ④）。用 sys.stdout.buffer 写原生字节。
    try:
        sys.stdout.buffer.write(_png_bytes())
        sys.stdout.buffer.flush()
    except AttributeError:  # stdout 被测试替换成 StringIO 时的退路（正常路径不触发）
        sys.stdout.write("<binary-sc-byte-stream>")


def _install(state: dict, args: list[str]) -> None:
    """`adb install [-r] <apk>`：认 -r、把包字节落进设备侧（T6 的 install 步骤要能跑通）。

    真 adb 的成功标志就是 stdout 那行 `Success`——执行核按它判安装成没成，fake 必须给
    同一行，否则「装成功了却报失败」会是一个假红。两种坏形状分开造：
      - `install_fail: [包名]` 退出码 1 + 失败文案（设备明确拒装）；
      - `install_no_success: [包名]` **退出码 0 却不打 Success**：真机上什么成因没在这台
        假设备上取证，但这一型必须能造出来——产品若只认退出码，就会在「没成功标志」时
        报「已安装」的假绿。
    """
    apk = Path(args[-1]) if args else Path("")
    if not apk.is_file():
        _print("adb: failed to stat " + str(apk) + ": No such file or directory")
        sys.exit(1)
    if apk.name in state.get("install_fail", []):
        _print("adb: failed to install " + str(apk) + ": INSTALL_FAILED_INVALID_APK")
        sys.exit(1)
    if apk.name in state.get("install_no_success", []):
        _print("")  # rc=0、无 Success、也没落包：产品不许说「已安装」
        return
    _device_path(state, "/data/app/" + apk.name).write_bytes(apk.read_bytes())
    _print("Success")


def _version(state: dict) -> None:
    """`adb version`：两行真值形态，版本号可被状态文件驱动（版本闸门测试的前提）。

    默认沿用本机取证到的老组合（1.0.41 / 35.0.2-12147458）。为什么默认不是最新的 37：
    默认值落在"能用 pair 但没有 adb Wi-Fi 2.0"这一格，测试要 newer 能力必须显式配
    `version`——写不出"忘了配所以恰好全绿"的测试。
    """
    v = state.get("version") or {}
    client = v.get("client", "1.0.41")
    if "platform_tools" in v and v["platform_tools"] is None:
        # 显式 null = 只给第一行（老 adb / 输出被裁过）。这条形状必须能造出来：
        # 产品侧「版本读不出」的分支否则只能靠改产品代码去触发。
        _print(f"Android Debug Bridge version {client}")
        return
    pt = v.get("platform_tools", "35.0.2-12147458")
    _print(f"Android Debug Bridge version {client}\nVersion {pt}")


def _mdns(state: dict, sub: str) -> None:
    """`adb mdns check` / `adb mdns services`（§2.9：真实命令只有这两条）。

    check 的措辞照本机实测原文（`mdns daemon version [adb discovery 0.0.0]`），失败态给
    rc=1 + 空输出：产品侧只该认 rc，但原文照抄进排错抽屉，措辞自造就等于自证假绿。
    services 首行恒为 `List of discovered mdns services`（真机空清单也只有这一行 + 空行）。
    """
    m = state.get("mdns") or {}
    if sub == "check":
        if m.get("check_ok", False):
            _print("mdns daemon version [adb discovery 0.0.0]")
            return
        sys.exit(1)
    if sub == "services":
        _print("List of discovered mdns services")
        for s in m.get("services", []):
            # 真机一行：`_adb-tls-connect._tcp    Pixel-7    192.168.1.23    42611`
            _print(f"{s.get('service', '_adb-tls-connect._tcp')}\t"
                   f"{s.get('instance', '')}\t{s.get('host', '')}\t{s.get('port', '')}")
        _print("")
        return
    _print(f"adb: unknown mdns subcommand {sub}")
    sys.exit(1)


def _main(argv: list[str]) -> int:
    state = _load_state()
    # 解析全局前缀：`adb [-H host] [-P port] [-s SERIAL|-d|-e] <子命令>`。真 adb 的全局选项
    # 必须在子命令**之前**，fake 若不在这里消费它们，`-H` 就会被当成未知顶层命令报错——
    # 于是 D409-b 的测试在假机上永远红，而那恰恰是它要钉的行为。
    rest: list[str] = list(argv)
    server: dict | None = None
    serial: str | None = None
    while rest and rest[0] in ("-H", "-P", "-L", "-s", "-d", "-e"):
        flag = rest[0]
        if flag in ("-d", "-e"):
            rest = rest[1:]
            continue
        if len(rest) < 2:
            _print(f"adb: {flag} requires an argument")
            return 1
        val = rest[1]
        rest = rest[2:]
        if flag == "-s":
            serial = val
        elif flag == "-H":
            server = {"host": val, "port": (server or {}).get("port")}
        elif flag == "-P":
            # 端口按字符串原样留痕：真 adb 对 `-P 0` / `-P abc` 是**报错**的，fake 若替它
            # 兜住就测不出"我们把非法值发出去了"这类缺陷。
            server = {"host": (server or {}).get("host"), "port": val}
        else:  # -L：本地 server 监听地址，fake 同样只留痕不解释
            server = {"listen": val}
    if server is not None and all(v is None for v in server.values()):
        server = None
    if server is not None and server.get("port") == "0":
        # 实测：`$ANDROID_ADB_SERVER_PORT must be a positive number less than 65535: got "0"`
        _print('adb: $ANDROID_ADB_SERVER_PORT must be a positive number less than 65535: got "0"')
        return 1
    if rest and rest[0] == "exec-out":
        rest = rest[1:]
        mode = "exec-out"
    elif rest and rest[0] == "shell":
        rest = rest[1:]
        mode = "shell"
    else:
        mode = "direct"
    cmd = rest[0] if rest else ""
    _record_call(argv, server=server, serial=serial, cmd=cmd, mode=mode)

    if mode == "exec-out" and cmd == "screencap":
        _exec_screencap()
        return 0
    if mode == "shell":
        _shell(state, rest, serial)
        return 0

    if cmd == "devices":
        _devices(state)
    elif cmd == "connect":
        _connect(state, rest[1] if len(rest) > 1 else "")
    elif cmd == "disconnect":
        _print("disconnected " + (rest[1] if len(rest) > 1 else ""))
    elif cmd == "get-state":
        _get_state(state, serial)
    elif cmd == "getprop":
        _getprop(state, rest[1] if len(rest) > 1 else "", serial)
    elif cmd == "reconnect":
        _reconnect(state, serial, rest[1] if len(rest) > 1 else "")
    elif cmd == "push":
        _push(state, rest[1], rest[2])
    elif cmd == "pull":
        _pull(state, rest[1], rest[2])
    elif cmd == "install":
        _install(state, rest[1:])
    elif cmd == "version":
        _version(state)
    elif cmd == "mdns":
        _mdns(state, rest[1] if len(rest) > 1 else "")
    elif cmd:
        bool_cmds = ("kill-server", "start-server", "wait-for-device", "reverse", "forward")
        if cmd in bool_cmds:
            pass
        else:
            # 未知顶层命令：让人看见「fake 不认识它」，不要静默当成功
            _print(f"adb: unknown command {cmd}")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
