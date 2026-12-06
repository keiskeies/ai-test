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
    devices:  [{serial, state, product?, model?, device?, usb?, transport_id?}]
                                 「adb devices」的列（默认: 无）。state 支持 §2.2 的 11 档
                                 与任意未知词（D403 的兜底腿要的就是"词表外的词"）；
                                 后四枚只在 `devices -l` 的长格式里出现，缺就不打那一列
    track_frames: [[{serial, state, …}] | "@__exit__" | "@__raw:<hex>"]
                                 `adb track-devices` 逐帧吐的清单快照（每帧 = 一次**完整**
                                 清单，不是增量）。未配时是**派生流**：attach 先交一份**恒空**
                                 的初始快照（真机口径），之后每 `track_interval_s` 轮询一次
                                 状态文件、**只在清单变了才发**（2026-12-06 对齐真机：这条流
                                 变化驱动、无 keepalive，无事时一直沉默，见 _track_devices
                                 的实测段）。
                                 配了就按顺序播；**播完之后沉默、进程不退**——2026-12-06
                                 对齐真机：这条流变化驱动、无 keepalive，"播完重复最后一帧"
                                 正是被实测证伪的那条（空闲 server 连测 6s/16s 除开场帧外
                                 0 帧）。重复吐同一帧会让消费侧的"沉默是正常"这条腿测不成，
                                 还会把"错位后靠夹具再吐一次才恢复"洗成绿灯。
                                 要造流断用 `"@__exit__"`；要让错帧之后留出一段真实沉默用
                                 `"@__gap__"`（消费侧一批字节读完后还会宽等 50ms 攒突发，
                                 没有它，紧跟其后的好帧会被同一轮读走并随错位一起丢掉）。
                                 `"@__exit__"` = 在这一帧处让进程退出＝制造流断。它是
                                 **假设备侧的测试构造**，不是 adb 真会发的帧内容：PT 37.0.0 的
                                 adb.exe 里 `__exit__` **0 命中**（2026-12-06 扫串），真机流断
                                 就是 EOF/进程结束。
                                 `"@__raw:<hex>"` = **原样写这批字节、不加分帧**，用来喂分帧
                                 错位的坏字节，以及把真机逐帧取证的字节当金样本回放。
                                 `[]`（显式空序列）= attach 后**永远沉默**的流。真机**没有**
                                 这种形状（空闲只是没变化，attach 帧照发），它只测消费侧
                                 "建流后 0 帧 ⇒ timed_out"这一条；"0 台设备"是 `[[]]`，别混
    track_interval_s: float      默认 1.0。**语义是夹具的轮询周期，不是"帧间隔"**：真机的
                                 推送是事件驱动的、没有周期（清单不变就一直沉默），所以
                                 派生流只能"每这么久看一眼状态、变了才发"。测试里
                                 set_state 之后最迟一个周期能收到推送。
                                 （早先这里写的"真机无变化时每 1.25s 重发"是误读：那是一台
                                 `offline` 模拟器在 1.25s 周期反复掉线/回来。据此写出来的
                                 "每轮都该有新帧"判据会在空闲期天天误报流死。）
    connect_fail: [serial...]   connect 这些串行必须失败（默认: 全成功）
    connect_online: [serial...]  **opt-in**：connect 成功时把该 serial 写进 devices（state=device）
                                 并派生一个新 transport_id；缺省**不改清单**（历史形状）。
                                 真机口径是「connect 成功 ⇒ 清单里多出这台」，默认不改是为了
                                 不动既有 8 个只把 fake 当**回显替身**的文件（建档/执行核只断言
                                 stdout 原文）。要测「重放把设备捞回来」这类**跨轮因果**
                                 （心跳 D411）必须开它，否则测的是 connect 发没发，不是捞没捞回。
    disconnect_drops: bool       同上 opt-in：disconnect 命中 devices 里一条 `host:port` 形态的
                                 serial 时把它从清单里去掉（真机断开远程 transport 的形状）。
                                 开它之后，wireless_tls 那套 disconnect→connect 在**同一轮里**
                                 也是自洽的：清单先少这台、connect 再把它加回来。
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
    pair:      {ok: bool, fail_text?, fail_rc?, ok_text?}
                                 `adb pair <host:port> <code>` 的**成功/失败**与失败原文
                                 （D413）。**默认 ok=false + 失败原文「端口无人监听」那一格**
                                 （与 `mdns.check_ok` 同一条保守缺省口径：忘配就得到"配不上"，
                                 不会假绿）。`fail_rc` 默认 1、`fail_text` 默认走 stderr——
                                 这两枚可配的理由是**产品不许按回显文本判 pair 成败**
                                 （见 `_pair` 的实测段）。形状相关的三格（不给 code、空 code、
                                 参数多于两个）**先于**本键判定**且不可配**：那是 adb 自己在
                                 解析阶段拒绝的，与对端设备无关，让它可配就等于把"产品绕过了
                                 adb 的参数校验"这类缺陷藏起来
    pair_online: [配对地址...]    **opt-in**：pair 成功时把该地址写进 devices（state=device）
                                 并派生 transport_id——真机配对成功后 adb 会自己 connect 一次
                                 （§2.1）。与 `connect_online` 同理默认不开（不动既有测试的
                                 分母），要测「配对 → 自动 connect → 建档」这条链才开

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
import time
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


#: 换名重试预算。Windows 上 `os.replace` 失败是**瞬时**的（见 atomic_write 正文的实测），
#: 重试即可；真被杀软长期占住时仍然要响亮失败，所以是"有限重试 + 原样抛出"而不是无限吞。
_REPLACE_DEADLINE_S = 2.0
_REPLACE_RETRY_S = 0.002


def atomic_write(dst: Path, text: str) -> None:
    """原子写：临时名按进程唯一 **＋** 换名有界重试。两个都必要，各挡一半真实故障。

    状态文件有**两个写者**（测试进程的 `FakeDeviceManager.set_state`、活的假 adb 子进程
    在 `connect`/`disconnect` 里的回写）加**一个读者**（假 adb 每次调用 `_load_state`）：

    1. **临时名必须唯一**。旧写法两边都写 `state.json.tmp`
       （`p.with_suffix(".json.tmp")` 算出来必然是这个名字）⇒ 后写的把先写的临时整份
       覆盖掉。`os.replace` 的"原子"只保证目标读到一份**完整**文件，**保证不了两份内容
       哪一份赢**；先写那位随后换名时源已不存在（POSIX `FileNotFoundError`）或正被持有
       （Windows `WinError 5`）。用 `tempfile.mkstemp` 各写各的。
    2. **换名要重试**。Windows 不允许把文件改名/替换成**正被别人打开**的目标：读者一个
       普通 `open(dst,"rb")` 不留 `FILE_SHARE_DELETE`（Python 不给），写者的 rename 需要
       目标的删除权限，于是拿到 `ERROR_ACCESS_DENIED`。本机实测（同一 temp 目录，
       300 次换名）：**无并发读者 0/300 失败，配一个紧循环读者 139/300 失败**。
       这不是"原子写写错了"，是 Windows 语义；读者是无时的，让写者等一小会儿即可。

    症状长这样（2026-12-06 实测到偶发红）：
    `PermissionError: [WinError 5] 拒绝访问。: '…\\state.json' -> '…\\state.json'`
    出现在心跳把 tcpip 设备重放 `connect` 之后、测试侧下一次 `_state(...)`。
    回归门与正对照：`tests/test_fake_adb_state_write.py`。
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=dst.name + ".", suffix=".tmp", dir=str(dst.parent))
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        deadline = time.monotonic() + _REPLACE_DEADLINE_S
        while True:
            try:
                os.replace(tmp, dst)
                return
            except PermissionError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(_REPLACE_RETRY_S)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_state(data: dict) -> Path:
    """测试把想要的设备形状写进状态文件（原子写，避免与读竞争）。"""
    p = _state_path()
    atomic_write(p, json.dumps(data))
    return p


def _load_state() -> dict:
    p = _state_path()
    deadline = time.monotonic() + _REPLACE_DEADLINE_S
    while True:
        try:
            data = json.loads(p.read_bytes())
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            # 读到半截 JSON 不可能（写侧是"临时文件 + 换名"），但**打开失败**在 Windows 上是
            # 常态：换名的瞬间目标不可打开（实测并发下 reader 一千多次读里 649 次吃到
            # Errno 13）。这里必须重试而不是立刻返回 {}——返回 {} 等于骗产品说"一台设备都没有"，
            # 心跳那一轮就会当成"无设备"跳过，测试偶发红且查不出原因。
            # 只有"确实没有写者在途"才认输：临时兄弟文件是写者唯一的在途痕迹；
            # 状态文件从没建过时（夹具还没 set_state）走这条直接返回 {}，不许白等。
            if time.monotonic() >= deadline or not any(p.parent.glob(p.name + ".*.tmp")):
                return {}
            time.sleep(_REPLACE_RETRY_S)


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


def _row_extras(row: dict) -> str:
    """`devices -l` / `track-devices -l` 行尾的扩展列，按 `key:value` 词拼。

    列序按真机 `adb devices -l` 的观测（product/model/device 然后 transport_id），
    `usb:` 由夹具显式给才打（本机当时没有真 USB transport，未取证到它的确切位置——
    **消费侧不许按列序解析**，见 adb_state.parse_devices_detailed）。
    """
    parts: list[str] = []
    for key in ("product", "model", "device", "usb"):
        val = row.get(key)
        if val:
            parts.append(f"{key}:{val}")
    tid = row.get("transport_id")
    if tid:
        parts.append(f"transport_id:{tid}")
    return (" " + " ".join(parts)) if parts else ""


def _row_payload(row: dict, *, detailed: bool) -> bytes:
    """一行的**线上字节**（不含 4 位长度前缀，含行尾 `\\r`）。

    本机 PT 37.0.0 实测（2026-12-06，私有 `-P 5039` server）：
      窄 `devices` 行  `emulator-5580\\toffline\\r`                      → 22 = 0x16
      宽 `devices -l`  `emulator-5580          offline transport_id:299\\r` → 48 = 0x30
    串号占 **22 宽字段 + 一个分隔空格**（实测 13 字符的串号后面恰好 10 个空格），窄格式用制表符。
    """
    serial = str(row.get("serial", ""))
    state = str(row.get("state", "device"))
    if detailed:
        body = f"{serial:<22} {state}{_row_extras(row)}\r"
    else:
        body = f"{serial}\t{state}\r"
    return body.encode("utf-8", "replace")


def _write_frames(rows: list[dict], *, detailed: bool) -> None:
    """把一份**完整清单**按 adb 的 DDPMSVC 分帧写进 stdout 并立即冲刷。

    线上形态（本机逐字节实测，`track-devices` 与 `devices -l` 的 writer 同源）：
        `0000` `0016`<payload>`\\n` `0000` `0030`<payload>`\\n` `0000` …
    - 每帧 = 4 位 ASCII **十六进制**长度 + payload（长度含 payload 自己的 `\\r`）+ 一个 `\\n`；
    - 一份清单以一枚零长帧 `0000` 收尾，而**同一枚既是上一份的结束也是下一份的开始**——
      所以消费侧只能把 `0000` 当"清单边界"。
    - **边界两侧都可能是空清单**：0 台设备时一份快照就只剩那枚 `0000`（2026-12-06 实测
      空闲 server 只有 attach 那一枚）。所以"攒到的行非空才产出一份"是错的——空边界
      必须产出空读数，否则"拔光设备"会被消费侧读成"adb 没说话"。
    """
    out = sys.stdout.buffer
    for row in rows:
        payload = _row_payload(row, detailed=detailed)
        out.write(b"%04x" % len(payload) + payload + b"\n")
    out.write(b"0000")
    out.flush()


def _devices(state: dict, *, detailed: bool = False) -> None:
    """`adb devices[-l]`：人类看的窄格式（制表符 + 换行，**不是**分帧格式）。

    只有 `track-devices` 才走分帧——这是 2026-12-06 实测出来的分工：`devices` 的 stdout 是
    `List of devices attached\\r\\n` + 每行 `serial\\tstate\\r\\n`，长度前缀一个字节都没有。
    假设备若在这里也发分帧，`parse_devices` 就会在一台真机上从没见过的形状上全绿。
    """
    _print("List of devices attached")
    for d in state.get("devices", []):
        serial = str(d.get("serial", ""))
        st = str(d.get("state", "device"))
        _print(f"{serial:<22} {st}{_row_extras(d)}" if detailed else f"{serial}\t{st}")
    _print("")


def _track_frames(state: dict) -> tuple[list[object], float]:
    """解析 `track_frames` / `track_interval_s`（未配则由 `_track_devices` 走派生流分支）。"""
    raw = state.get("track_frames")
    interval_s = float(state.get("track_interval_s", 1.0))
    if not isinstance(raw, list):
        return [], interval_s
    return raw, interval_s


def _track_devices(state: dict, *, detailed: bool) -> None:
    """`adb track-devices[-l]`：**常驻推送流**（D409-c 的枚举来源）。

    本机 PT 37.0.0 逐帧实测（2026-12-06，各自全新的私有 `-P` 端口），四条事实：

    1. **变化驱动、没有 keepalive**。attach 后**立刻**发一份当前快照，之后**只在清单变化时**
       再发一份；清单不变就一直沉默。实测：0 设备的空闲 server 在 6s 与 16s 两个观察窗口里
       都只有 attach 那一枚裸 `0000`，之后 0 帧。
       （早先两处记录都是错的：① "PT 37 发完首帧就退出"——把管道读法当命令结束条件；
         ② "清单不变也每约 1.25s 重发"——那台机器上正有一台 `offline` 模拟器以 1.25s
         周期反复掉线/回来，server 每次都如实广播。它证的是"变化就发"，不是"定时重发"。
         误读会导出两个错结论：拿"每轮都该有新帧"当流存活判据 ⇒ 空闲天天误报假死；
         拿"流会自己重发"当清单新鲜度 ⇒ 永远不想到要用 `devices -l` 交叉核对。）
    2. **开场恒为一枚裸 `0000`（server 的"初始快照"，恒空）**，不是"当前清单"。两条取证合
       起来才读出这条：0 设备的 server 整场只有这一枚（实测 16ms 内到）；有设备的 server
       也是先 `0000`、约 90ms 后才来 `0031<行>\r\n0000`（server 自己枚举到设备＝第一次"变化"）。
       所以消费侧不许"扔掉第一帧"，也不许把开场帧当清单真相：前者让"一台都没插"与"流没建立"
       字节相同、给不出两种结论；后者会在设备其实存在时先判一次 0 台。
    3. **`-l` 的帧里带 `transport_id`**：推送流自己就能给宽列，不必"窄流 + 变化时再
       `devices -l`"两段拼（§6 步骤 1 的取法据此定）。
    4. **写帧语法**：每台设备一帧 `四位十六进制长度 + payload`（长度含 payload 自己的 `\\r`），
       一份快照以一枚 `0000` 收尾。这份快照为空时就只剩那枚 `0000`。

    假设备按上面的形状做，但**把节奏压到测试可用**：

      - **未配 `track_frames`（派生流）**：attach 先交一份**恒空**的初始快照，之后每
        `track_interval_s` **轮询一次状态文件、只在清单与上一帧不同时才发**（2026-12-06
        对齐真机：早先是 attach 直接发当前清单 + 无条件持续重发，前者把"开场帧恒空"这个
        事实抹掉了，后者会把"稳态 `changed` 恒假""变化那一轮只多一次枚举"这两条腿测成
        永真）。`track_interval_s` 因此是**夹具的轮询周期**、不是"帧间隔"——真机的推送是
        事件驱动的、压根没有周期，测试里 set_state 后最迟一个轮询周期就能收到推送。
      - **配了 `track_frames`**：**顺序播放**脚本，**播完之后沉默、进程不退**（2026-12-06
        改：原先"播完重复最后一帧"把已被实测证伪的 keepalive 写进了夹具——它让"稳态沉默"
        这条腿在显式脚本下根本测不成，而且会把"错位后其实没恢复"洗成绿灯：下一轮夹具又
        吐一次好帧，消费侧就"恢复"了，测的是夹具的循环而不是产品）。
        只有 `"@__exit__"` 让进程退出。显式序列不被状态文件拽回去，
        否则「第 3 帧之后掉线」这种时序脚本无法成立。

    一帧的四种形状：
      - `list[dict]` → 按实测语法分帧写出（含 `0000` 收尾）；`[]` = 只写 `0000` = 0 台设备。
      - `"@__exit__"` → 在这一帧处退出＝制造流断（真机流断是 EOF/进程退，见状态键注释）。
      - `"@__gap__"` → **什么都不写、睡一个 `track_interval_s`**，在两份内容之间留出一段真实
        沉默。为什么需要它：消费侧一批字节读完后还要宽等 `_BATCH_GRACE_S`（50ms）攒 adb
        一次突发写来的多帧，所以"坏字节"与"紧随其后的好帧"若贴着写，会落进**同一轮**读、
        好帧跟着错位一起被丢掉——那是真的产品行为，不是 bug。想测"错位这一轮判错、下一轮
        恢复"就必须自己把这一秒的沉默造出来。
      - `"@__raw:<hex>"` → **原样写这批字节，不加分帧**。用来喂"分帧错位"的坏字节，
        以及把**真机逐帧取证的字节序列**当金样本回放（字节保真的阳性对照：假设备发的
        字节与真 adb 一字节不差，消费侧才可能"打假设备绿、打真机红"）。
      `track_frames: []`（显式空序列）= attach 后**永远沉默、进程不退**的流。
      真机**没有**这种形状（空闲只是"没变化"，attach 帧照发），所以它只代表一件事：
      **消费侧在"建流后一帧都没收到"时必须给 `timed_out`**，即"server 卡住但进程还活着"。
      不要拿它当"0 台设备"的用例——那形状是 `track_frames: [[]]`。
    """
    frames, interval_s = _track_frames(state)
    explicit = isinstance(state.get("track_frames"), list)
    if not explicit:
        # 派生流按真机的**两帧开场**来（2026-12-06 两次取证合起来读出的语法）：
        # attach 先交一份**空清单快照**（裸 `0000`），随后每次轮询**只在清单与上次已发的
        # 不同时**再发一份。这样两条真机取证都能逐字节复现——
        #   0 台设备：只有 attach 那一枚 `0000`（清单从没"变"过）；
        #   有设备 ：`0000` → ~90ms 后 `0031<行>\r\n0000`（server 枚举到设备＝第一次变化）。
        # 早先的实现是 attach 直接发当前清单 + 无条件持续重发：前者把"attach 帧是空的"
        # 这个真机事实抹掉了（消费侧就学不到"空快照是正常开场"），后者会造出真机不存在的
        # 周期性帧，把"稳态 changed 恒假"这类腿测成永真。
        _write_snapshot([], detailed=detailed)
        last: tuple = ()
        while True:
            time.sleep(interval_s)
            # **睡完再读**（不是发完再读）：读得晚一整周期，测试里 set_state 之后
            # read_snapshot 会先拿到旧清单，那条腿就变成"赌时序"而不是"断言变化被推送"。
            cur = _current_snapshot(_load_state())
            key = _snapshot_key(cur)
            if key == last:
                continue  # 真机口径：没变化就不说话
            _write_snapshot(cur, detailed=detailed)
            last = key
    _play_track_script(frames, interval_s=interval_s, detailed=detailed)


def _stay_silent(interval_s: float) -> None:
    """永远沉默、进程不退（脚本播完之后的稳态，或 `track_frames: []` 的整条流）。

    真机**没有**"`track_frames: []` 那种 attach 后一帧不发"的形状（空闲只是"没变化"，
    开场帧照发），它只代表消费侧的一条腿：建流后一帧都没收到时必须给 `timed_out`
    （"server 卡住但进程还活着"）。
    必须一直循环、**绝不能返回**：返回就等于假 adb 退进程＝EOF，于是"超时""稳态"这些腿
    全被测成"流断"（2026-12-06 把"播完重复最后一帧"改成"播完沉默"时就这样自己踩过一次——
    `test_zero_device_is_a_reading_not_a_timeout` 当场报 `ended=True`）。
    也不能靠播放循环兜：空列表会让它 `frames[idx]` 抛 IndexError 退进程，
    于是"超时"被测成"流断"，两种坏形状在测试里就分不开了。
    """
    while True:
        time.sleep(interval_s)


def _current_snapshot(state: dict) -> list[dict]:
    """状态文件里 `devices` 的快照形状（与派生流每帧比较用的键一致）。"""
    return [r for r in (state or {}).get("devices", []) if isinstance(r, dict)]


def _snapshot_key(rows: list[dict]) -> tuple:
    """清单的"变没变"指纹：只看 serial + state。

    只比这两列：`extras`（product/model/usb/transport_id）在真机上是同一台设备重建
    transport 时才变的，把它算进"变没变"会让"重连但清单没变"多推一帧——本夹具要推的是
    "清单变化"，不是"transport 重建"。直接比 dict 也会有同一个毛病（多写一个 extras 键
    就"变了"），所以指纹显式取两列。
    """
    return tuple((str(r.get("serial", "")), str(r.get("state", "device"))) for r in rows)


def _write_snapshot(rows: list[dict], *, detailed: bool) -> None:
    """写一份完整快照（每台一帧 + `0000` 收尾）。空清单就只写 `0000`。"""
    _write_frames(rows, detailed=detailed)  # _write_frames 自己 flush：一份快照一次冲刷


def _play_track_script(frames: list, *, interval_s: float, detailed: bool) -> None:
    """显式 `track_frames` 顺序播放（含 `@__exit__` / `@__gap__` / `@__raw:` 三种特殊帧）。

    播完就永远沉默、进程不退——这是真机的形状（变化驱动、无 keepalive）。
    原先"播完重复最后一帧"是被实测证伪的假设，它会让"稳态沉默"在显式脚本下测不成，
    并把"错位后其实没恢复"洗成绿灯（夹具替产品把坏字节后面又补了一遍）。
    """
    out = sys.stdout.buffer
    if not frames:
        _stay_silent(interval_s)
    idx = 0
    while idx < len(frames):
        frame = frames[idx]
        if frame == "@__exit__":
            return
        if frame == "@__gap__":
            # 0.25s 是**对着 `_BATCH_GRACE_S = 0.05` 定的**（adb_cli 里攒突发的那次宽等）：
            # 沉默必须明显长过它，否则"下一份内容"仍会被同一轮读走。改那边要回来看这里。
            time.sleep(max(interval_s, 0.25))
            idx += 1
            continue
        if isinstance(frame, str):
            # hex 写错（奇数长度/非十六进制）会在这里抛 ValueError 让假 adb 响亮退进程——
            # 悄悄发一批"看着像坏字节其实是对的"字节更糟：那会把错位门测成绿。
            out.write(bytes.fromhex(frame[len("@__raw:"):]))
            out.flush()
        else:
            _write_snapshot([r for r in frame if isinstance(r, dict)], detailed=detailed)
        idx += 1
        time.sleep(interval_s)
    # 播完之后**留在原地沉默**：真机的推送流不会因为"脚本放完了"就结束。
    # 少了这一句，假 adb 退进程＝EOF，"稳态沉默"会被读成"流断了"（ended=True）。
    _stay_silent(interval_s)


def _next_transport_id(rows: list[dict]) -> int:
    """清单里最大的 transport_id + 1（真机每次新建 transport 都发一枚新的）。

    认领与重放那两条腿要断言「回来的设备带 transport_id」，所以假设备必须自己会发号；
    从 1 起，和真机新建 server 后第一台是 `transport_id:1` 一致。
    """
    hi = 0
    for r in rows:
        try:
            hi = max(hi, int(r.get("transport_id") or 0))
        except (TypeError, ValueError):
            continue
    return hi + 1


def _transport_row(serial: str) -> dict:
    """connect 成功后写进清单的那一行：state=device，型号列按假设备默认值给。"""
    return {"serial": serial, "state": "device", "model": "fake",
            "transport_id": 0}


def _attach_online(state: dict, serial: str) -> None:
    """把 serial 变成「清单里一台在线设备」并落盘（`connect_online` 开了才调）。

    已经在清单里就只把 state 拨回 device（真机对已连地址再 connect 一次是 no-op，
    不会凭空多一行），transport_id 保持不动——transport 只有重建才换号。
    """
    rows = [r for r in (state.get("devices") or []) if isinstance(r, dict)]
    hit = next((r for r in rows if str(r.get("serial", "")) == serial), None)
    if hit is None:
        row = _transport_row(serial)
        row["transport_id"] = _next_transport_id(rows)
        rows.append(row)
    else:
        hit["state"] = "device"
    state["devices"] = rows
    write_state(state)


def _detach_offline(state: dict, serial: str) -> None:
    """从清单里去掉这条远程 transport（`disconnect_drops` 开了且 serial 是 host:port 才调）。

    只认 `host:port` 形态：真机 `adb disconnect` 只管 TCP/IP 与无线调试的 transport，
    USB serial 是拔线掉的，不是 disconnect 掉的——把 USB 也删掉会让「USB 掉线」的夹具形状失真。
    """
    if ":" not in serial:
        return
    rows = [r for r in (state.get("devices") or []) if isinstance(r, dict)]
    kept = [r for r in rows if str(r.get("serial", "")) != serial]
    if len(kept) == len(rows):
        return
    state["devices"] = kept
    write_state(state)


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
    if serial in state.get("connect_online", []):
        _attach_online(state, serial)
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


def _pair(state: dict, args: list[str]) -> int:
    """`adb pair <host:port> <code>`（D413）：回显与 rc 全由 `pair` 状态键驱动。

    位置参数、**不经 `-s`**（§2.1：usage 只有 `adb pair HOST[:PORT] [PAIRING CODE]`
    一句，没有任何选项）。形状相关的三种输入照 PT 37.0.0 本机实测（2026-12-06，私有
    `-P 5039` server，见计划 §2.3.1）原样给，**先于**状态键判定——这三格是 adb 自己在
    解析阶段就拒绝的，与对端设备无关，所以状态文件改不动它们：

      参数多于两个 → rc 1 + `adb.exe: usage: adb pair HOST[:PORT] [PAIRING CODE]`（stderr）
      不给 code   → **stdout** 上 20 字节 `Enter pairing code: `（无换行）+ rc 1，
                    stderr 另给 `adb.exe: No pairing code provided`
                    （stdin 真接上时 adb 会等输入；本假设备不读 stdin，直接按"没人敲码"结）
      code 为空串 → rc 1 + `error: protocol fault (couldn't read status length): connection reset`

    其余（含成功）由 `pair` 状态键决定。**默认是失败**，且默认失败原文就是"那个端口上没人
    监听"那一格——没设备时打真 adb 得到的正是这句。把默认设在失败一侧才符合本文件的
    保守缺省口径（与 `mdns.check_ok=false` 同一个理由）：忘配就得到"配不上"，不会假绿。

    失败原文**落在哪条流、退出码是几**都可配（`fail_stream` / `fail_rc`），默认 stderr + rc 1。
    这不是把选择权推给测试，而是**产品不许依赖这两件事**：2026-12-06 实测本机所有可观测的
    pair 失败确实都是 stderr + rc 1，但成功侧从未在真机上取到过证（§13 第 2 条待验），
    所以判定只许用 `.ok`（rc==0 且未超时）+ 之后的状态读数，不许按回显文本判成败
    （`adb_pair` 的 docstring 记了这条口径，`tests/test_adb_cli_verbs.py` 钉住它）。

    成功句默认 `Successfully paired to <addr>`：前缀 `Successfully paired to ` 是 2026-12-06
    在 adb.exe 里扫到的字面量；真机在这句后面还跟了什么**没取到证**（同族另一句
    `Successfully paired but server returned unknown response=` 的极性也判不出来），
    所以默认只发到已证实的前缀为止，多余的字节宁可不写——写了就会有人拿它做断言，
    而那半句是我编的。要造带尾巴的形状用 `ok_text` 自己给。产品代码不许匹配这句的任何部分。
    """
    usage = "adb.exe: usage: adb pair HOST[:PORT] [PAIRING CODE]"
    addr = args[0] if len(args) > 0 else ""
    if len(args) == 0 or len(args) > 2:
        # 一个参数都不给也是 usage（2026-12-06 本机实测：裸 `adb pair` 只有这一行、rc 1，
        # **不**进交互式提示）。只有恰好给了地址、缺码时才转 stdin 提示。
        sys.stderr.write(usage + "\n")
        return 1
    if len(args) < 2:
        sys.stdout.write("Enter pairing code: ")
        sys.stderr.write("adb.exe: No pairing code provided\n")
        return 1
    code = args[1]
    if code == "":
        sys.stderr.write("error: protocol fault (couldn't read status length): connection reset\n")
        return 1

    cfg = state.get("pair")
    if isinstance(cfg, bool):
        cfg = {"ok": cfg}
    cfg = cfg if isinstance(cfg, dict) else {}
    ok = bool(cfg.get("ok", False))
    if ok:
        _print(cfg.get("ok_text") or ("Successfully paired to " + addr))
        # 真机配对成功后 adb 会**自己** connect 一次（§2.1）。这一格是跨进程可观测的
        # 「配对真的把 transport 建起来了」，但默认不开：与 `connect_online` 同一个理由——
        # 既有测试把 fake 当回显替身，凭空多出设备会把它们的分母改掉。要测
        # 「pair → 自动 connect → 建档」这条链就把配对地址列进 `pair_online`。
        if addr in state.get("pair_online", []):
            _attach_online(state, addr)
        return 0
    sys.stderr.write((cfg.get("fail_text")
                      or "error: protocol fault (couldn't read status message): No error") + "\n")
    return int(cfg.get("fail_rc", 1))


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
        _devices(state, detailed="-l" in rest[1:])
    elif cmd == "track-devices":
        _track_devices(state, detailed="-l" in rest[1:])
    elif cmd == "connect":
        _connect(state, rest[1] if len(rest) > 1 else "")
    elif cmd == "disconnect":
        target = rest[1] if len(rest) > 1 else ""
        if state.get("disconnect_drops"):
            _detach_offline(state, target)
        _print("disconnected " + target)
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
    elif cmd == "pair":
        return _pair(state, rest[1:])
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
