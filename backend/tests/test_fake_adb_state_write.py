"""假 adb 状态文件的**并发写**门：两个写者不许互相踩（2026-12-06）。

## 撞出来的现场

`tests/test_d411_heartbeat.py::test_absent_wireless_device_is_replayed_and_recovers`
偶发红在夹具第二次 `_state(...)` 上：

    PermissionError: [WinError 5] 拒绝访问。
      '...\\tp_fake_adb_xxx\\state.json.tmp' -> '...\\state.json'

不是逻辑错，是**写者冲突**。状态文件有**两个进程**在写：

| 写者 | 入口 | 什么时候写 |
|---|---|---|
| 测试进程 | `FakeDeviceManager.set_state` | 每次 `_state(...)` 布设备形状 |
| 活的假 adb 子进程 | `fake_adb._attach_online` / `_detach_offline` → `write_state` | `connect` / `disconnect` 回写清单 |

旧写法两边都写同一个临时名 `state.json.tmp`（`p.with_suffix(".json.tmp")` 算出来必然是
`state.json.tmp`）。于是：

* 后写的临时把先写的临时**整份覆盖**——`os.replace` 的"原子"只保证目标读到完整文件，
  **保证不了两份内容里哪一份赢**；
* 先写的那位随后 `os.replace` 时源文件已经不在了（Linux 抛 `FileNotFoundError`），
  或被别的进程正持有（Windows 抛 `WinError 5`，就是上面那条）。

修法见 `fake_adb.atomic_write`：临时名按进程唯一（`tempfile.mkstemp`）。本文件钉两件事：
**① 真实交错下两个写者都不许炸、后放行那位的内容要赢；② 复刻旧形状必须炸**
（否则 ① 只是对尺子的信仰）。

第 ② 条不是形式主义：本仓规则"「0 发现」在植入正对照打红之前只是对尺子的假设"。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

from scripts.fake_device.fake_adb import atomic_write, write_state
from scripts.fake_device.manager import FakeDeviceManager

BACKEND = Path(__file__).resolve().parents[1]
CHILD = Path(__file__).resolve().parent / "fake_adb_write_child.py"

_PAYLOAD_A = json.dumps({"devices": [{"serial": "192.168.1.65:5555", "state": "device"}], "n": 0})
_PAYLOAD_B = json.dumps({"devices": [{"serial": "192.168.1.77:5555", "state": "device"}], "n": 0})


def _child(state: Path, payload_file: Path, flags: Path, mode: str) -> subprocess.Popen:
    return subprocess.Popen(
        [sys.executable, str(CHILD), str(state), str(payload_file), str(flags), mode],
        cwd=str(BACKEND),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={**os.environ, "PYTHONPATH": str(BACKEND)},
    )


def _wait_flag(flags: Path, name: str, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while not (flags / name).exists():
        if time.time() > deadline:
            raise TimeoutError(f"等 {name} 超时")
        time.sleep(0.01)


# ① 真交错：子进程举着临时文件不 replace，父进程这期间完整写一次，再放行子进程。
def test_two_writers_do_not_clobber_each_other(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    flags_a = tmp_path / "flags_a"
    flags_a.mkdir()
    payload_a = tmp_path / "a.json"
    payload_a.write_text(_PAYLOAD_A, encoding="utf-8")

    child = _child(state, payload_a, flags_a, "hold")
    try:
        _wait_flag(flags_a, "temp_written")          # A 的临时已落盘，还没 replace

        atomic_write(state, _PAYLOAD_B)              # B 在 A 手里举着临时的时候完整写一次
        assert json.loads(state.read_text(encoding="utf-8"))["devices"][0]["serial"] == "192.168.1.77:5555"

        (flags_a / "go").write_text("1", encoding="utf-8")
        out, err = child.communicate(timeout=40)
        assert child.returncode == 0, f"A 被 B 踩了：rc={child.returncode}\n{err}"
        # A 是**最后** replace 的那位 ⇒ 内容必须是 A。旧写法在这里要么 A 抛 FileNotFoundError，
        # 要么 B 的内容被 A 那份"凭空的旧内存快照"覆盖掉。
        final = json.loads(state.read_text(encoding="utf-8"))
        assert final["devices"][0]["serial"] == "192.168.1.65:5555", f"后放行的写者输了：{final}"
        assert out.strip() == "ok"
    finally:
        if child.poll() is None:
            (flags_a / "go").write_text("1", encoding="utf-8")
            child.kill()


# ② 正对照：把**旧形状**（两边共用 `state.json.tmp`）原样复刻一遍，同一条交错必须出事。
def test_old_shared_temp_shape_really_clobbers(tmp_path: Path) -> None:
    def old_style_write(dst: Path, text: str) -> None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_suffix(".json.tmp")           # 旧写法：与邻居共用同一个名字
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, dst)

    state = tmp_path / "state.json"
    a_done = threading.Event()
    boom: list[BaseException] = []

    def writer_a() -> None:
        state.parent.mkdir(parents=True, exist_ok=True)
        tmp = state.with_suffix(".json.tmp")
        tmp.write_text(_PAYLOAD_A, encoding="utf-8")
        a_done.set()
        time.sleep(0.35)                             # 让 B 在这窗口里把同一枚临时名覆盖掉
        try:
            os.replace(tmp, state)
        except BaseException as exc:                 # noqa: BLE001 - 正对照就是要接住它
            boom.append(exc)

    t = threading.Thread(target=writer_a)
    t.start()
    a_done.wait(timeout=10)
    old_style_write(state, _PAYLOAD_B)               # B 抢在 A 的 replace 之前完成
    t.join(timeout=20)

    assert boom, (
        "旧形状在共用临时名的交错下**没有**出错 ⇒ 本文件的因果假设站不住，"
        "① 的绿不能算证据（先重新理解竞争，再谈修好了）"
    )
    assert isinstance(boom[0], (FileNotFoundError, PermissionError)), f"撞出来的不是预期形状：{boom[0]!r}"


# ③ 并发压力：多进程连写 + 读者紧循环 ⇒ 任何一次写失败或读到半截 JSON 都算红。
def test_concurrent_writers_always_leave_readable_state(tmp_path: Path) -> None:
    state = tmp_path / "state.json"
    atomic_write(state, _PAYLOAD_A)                  # 先有底，避免"还没文件"混进分母
    flags = tmp_path / "flags"
    flags.mkdir()
    payload = tmp_path / "p.json"
    payload.write_text(_PAYLOAD_A, encoding="utf-8")

    kids = [_child(state, payload, flags, "loop:150") for _ in range(3)]
    stop = threading.Event()
    bad: list[str] = []
    reads = [0]
    busy = [0]

    def reader() -> None:
        # 紧循环，不 sleep：Windows 的 sleep 粒度约 15.6ms，一 sleep 就读不了几次，
        # 分母会退化成运气（首版就是这样只读到 13 次）。实测紧循环能读到上千次。
        #
        # 两类失败**不是一回事**，别混：
        #   PermissionError = 换名的那一瞬目标不可打开（Windows 语义，允许重试）⇒ 记 busy；
        #   ValueError      = 真读到半截 JSON ⇒ 原子性没保住，这才是本门要判红的。
        while not stop.is_set():
            try:
                json.loads(state.read_bytes())
                reads[0] += 1
            except PermissionError:
                busy[0] += 1
            except (OSError, ValueError) as exc:
                bad.append(f"{type(exc).__name__}: {exc}")

    r = threading.Thread(target=reader)
    r.start()
    try:
        for i in range(150):                         # 父进程也是写者之一
            atomic_write(state, _PAYLOAD_A.replace('"n": 0', f'"n": {i}'))
    finally:
        stop.set()
        r.join(timeout=10)

    for k in kids:
        _, err = k.communicate(timeout=60)
        assert k.returncode == 0, f"并发写炸了：{err}"

    # 分母核对：本门数的是"成功读到的每一次"，reader 一次没跑就等于恒绿。
    assert reads[0] > 1000, f"reader 只跑了 {reads[0]} 次，本门没读到东西，绿得没有意义"
    assert not bad, f"读到过半截/坏掉的 state.json（原子性没保住）：{bad[:3]}，共 {len(bad)} 次"
    print(f"[reader] ok={reads[0]} busy(换名窗口)={busy[0]} bad={len(bad)}")


# ③b 正对照：**唯一临时名但无重试**的写法，在读者压力下必须炸；带重试的要能等到读者松手。
def test_retry_is_what_survives_a_reader_holding_the_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """证明"重试"这一半不是装饰，并且它**有限**、不是无限等。

    Windows 语义（本机 2026-12-06 实测，探针 `.tmp/probe_hold.py`）：目标文件正被另一个
    句柄打开时，rename 需要目标的删除权限，Python 的 `open()` 不留 `FILE_SHARE_DELETE`
    ⇒ **持有句柄期间 50/50 次 replace 全失败**（不是概率，是恒失败）。所以压力用
    "攥着句柄不放"来造，比抢 GIL 的紧循环读者确定得多。

    三段各钉一件事：
      a) 唯一名 + 一次 replace ⇒ 攥着句柄时**必炸**（没有这条，b 的绿说明不了什么）；
      b) 同样攥着 ⇒ `atomic_write` 在预算内**响亮抛出**，不许无限挂（挂住的测试比红的更糟）；
      c) 句柄一松 ⇒ `atomic_write` 成功且内容落盘（重试真正救回来的那一面）。
    """
    from scripts.fake_device import fake_adb

    state = tmp_path / "state.json"
    state.write_text(_PAYLOAD_A, encoding="utf-8")

    def bare_replace(payload: str) -> None:          # 只修"临时名"这一半的写法
        fd, name = tempfile.mkstemp(prefix="state.json.", suffix=".tmp", dir=str(tmp_path))
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        try:
            os.replace(Path(name), state)
        except BaseException:
            Path(name).unlink(missing_ok=True)
            raise

    with open(state, "rb") as held:                  # 读者攥住目标文件（held 是被测试的对象本身）
        assert held is not None
        fails = 0
        for i in range(20):
            try:
                bare_replace(_PAYLOAD_A.replace('"n": 0', f'"n": {i}'))
            except PermissionError:
                fails += 1
        assert fails == 20, f"攥着句柄只让 {fails}/20 次 replace 失败 ⇒ Windows 语义变了，见 docstring"

        monkeypatch.setattr(fake_adb, "_REPLACE_DEADLINE_S", 0.2)   # 别真等 2 秒
        t0 = time.monotonic()
        with pytest.raises(PermissionError):
            atomic_write(state, _PAYLOAD_B)
        waited = time.monotonic() - t0
        assert 0.15 <= waited < 1.5, f"预算没起作用：等了 {waited:.2f}s"

    # 句柄已释放：同一枚 atomic_write 现在应当直接成功（重试真正起作用的那一面）
    atomic_write(state, _PAYLOAD_B)
    assert json.loads(state.read_text(encoding="utf-8"))["devices"][0]["serial"] == "192.168.1.77:5555"
    assert [p.name for p in tmp_path.iterdir()] == [state.name], "换名后留下了临时尸体"


# ③c 读侧重试：写者在途（有临时兄弟文件）时读失败**不许**当成"没有设备"。
def test_load_state_retries_while_a_writer_is_in_flight(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`_load_state` 的 `{}` 有双重含义，必须分开。

    旧写法 `except OSError: return {}` 把两件事混成一件：
      * 状态文件真的不存在 ⇒ `{}` 是正确答案（夹具还没布设备）；
      * 换名窗口打不开 ⇒ `{}` 会被产品读成"一台设备都没有"，心跳那轮直接按无设备跳过
        ——**测试偶发红、代码没毛病**的那种。

    确定性构造：手工放一枚写者在途的临时兄弟文件 + 状态文件此刻读不到（这里用"先读走
    再删掉"模拟窗口）。断言"等过预算才认输"，即重试真的跑了，而不是碰运气。
    """
    from scripts.fake_device import fake_adb

    state = tmp_path / "state.json"
    state.write_text(_PAYLOAD_A, encoding="utf-8")
    (tmp_path / "state.json.abc123.tmp").write_text("{}", encoding="utf-8")   # 写者在途的痕迹
    monkeypatch.setattr(fake_adb, "_REPLACE_DEADLINE_S", 0.3)
    monkeypatch.setenv("FAKE_ADB_STATE", str(state))

    state.unlink()                                   # 此刻读不到，且有在途写者 ⇒ 应重试
    t0 = time.monotonic()
    assert fake_adb._load_state() == {}              # noqa: SLF001 - 门就是钉这枚私有读法
    waited = time.monotonic() - t0
    assert waited >= 0.25, f"没等就认输（{waited:.3f}s）⇒ 读侧重试没起作用"

    # 反面：没有在途痕迹 ⇒ 立刻返回，不许白等（夹具没布设备的正常形状）。
    (tmp_path / "state.json.abc123.tmp").unlink()
    t0 = time.monotonic()
    assert fake_adb._load_state() == {}              # noqa: SLF001
    assert time.monotonic() - t0 < 0.1, "没有写者在途也白等预算 ⇒ 会把每次 adb 调用拖慢"

    # 正面：状态文件在 ⇒ 正常解析（重试逻辑没把可读的情况也搅坏）。
    state.write_text(_PAYLOAD_A, encoding="utf-8")
    got = fake_adb._load_state()                     # noqa: SLF001
    assert got["devices"][0]["serial"] == "192.168.1.65:5555"


# ④ 重构没改语义：`set_state` / `write_state` 的既有契约仍然成立。
def test_manager_and_write_state_contracts_unchanged(tmp_path: Path) -> None:
    mgr = FakeDeviceManager(workdir=tmp_path / "sb")
    mgr.set_state({"devices": [{"serial": "s1", "state": "device"}]})
    got = json.loads(mgr.state_path.read_text(encoding="utf-8"))
    assert got["devices"][0]["serial"] == "s1"
    assert got["file_root"] == str(mgr.file_root), "set_state 仍要替调用方钉住 file_root"
    assert mgr._last["devices"][0]["serial"] == "s1"          # noqa: SLF001 - 夹具自己的字段

    # set_state 不许留下临时文件（只数临时：同目录还有 fake-adb.cmd 包装与 files/ 设备文件根）
    leftovers = [
        p.name
        for p in mgr.state_path.parent.iterdir()
        if p.name != mgr.state_path.name and p.name.startswith(mgr.state_path.name)
    ]
    assert leftovers == [], f"state 目录留下临时垃圾：{leftovers}"

    with pytest.MonkeyPatch.context() as mp:
        target = tmp_path / "child" / "state.json"
        mp.setenv("FAKE_ADB_STATE", str(target))
        p = write_state({"devices": []})
        assert p == target and json.loads(target.read_text(encoding="utf-8")) == {"devices": []}


def test_atomic_write_leaves_no_temp_on_failure(tmp_path: Path) -> None:
    """写或换名中途抛异常 ⇒ 不许在目录里留下临时尸体（跑几百次才看得见的那种垃圾）。

    实测（2026-12-06 探针）：surrogate 文本在 `fh.write` 那一步就抛 `UnicodeEncodeError`
    ——`encoding="utf-8"` 的文本模式写不进 lone surrogate（不是"缓冲里能活、flush 才炸"）。
    临时文件此时已经建好（`mkstemp` 建的），所以这条断言数的是"清理路径真的跑了"。
    """
    dst = tmp_path / "deep" / "state.json"
    parent = tmp_path / "deep"
    with pytest.raises(UnicodeEncodeError):
        atomic_write(dst, "\ud800")
    assert parent.exists() and list(parent.iterdir()) == [], f"临时尸体没清：{[p.name for p in parent.iterdir()]}"


def test_cleanup_runs_when_the_rename_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`os.replace` 失败这条分支也要清临时——而且先证明**临时真的存在过**。

    上一条只断"目录空"，可"根本没建临时"也会让目录空 ⇒ 那是恒绿的假断言。这里把
    `os.replace` 换成"记下 src 再抛"，分母（src 那枚路径当时确实在盘上）就有了，
    随后"目录空"才真的是清理路径跑过的证据。
    """
    from scripts.fake_device import fake_adb

    dst = tmp_path / "state.json"
    seen: list[str] = []

    def boom(src, target, **kw):  # noqa: ANN001 - 只转发形状
        seen.append(str(src))
        assert Path(src).exists(), "临时文件在 replace 之前就不在了，本门没数到东西"
        raise OSError("模拟换名失败")

    monkeypatch.setattr(fake_adb.os, "replace", boom)
    with pytest.raises(OSError):
        atomic_write(dst, _PAYLOAD_A)
    assert len(seen) == 1
    assert not dst.exists()
    assert [p.name for p in tmp_path.iterdir()] == [], "replace 失败的临时尸体没清掉"
