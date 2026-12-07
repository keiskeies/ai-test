"""uvicorn `--reload` 的 Selector loop 下 adb 子进程不炸（本会话根因回归钉）。

**为什么要有这个文件**：2026-12-07 用户实测「扫描本机 ADB 设备」500「服务内部错误」，
根因查到是 uvicorn 在 Windows + `--reload` 时故意把事件循环切成 SelectorEventLoop
（`config.use_subprocess = reload or workers>1` → `asyncio_loop_factory` 返回
`SelectorEventLoop`），而 `asyncio.create_subprocess_exec` 在 Selector 上是
`NotImplementedError`（base_events 的 `_make_subprocess_transport` stub）。pytest-asyncio
默认用 Proactor，所以普通测试永远绿，**只有 uvicorn --reload 的真实运行形态才会炸**。

本文件专门在 Selector loop 里跑等退命令族的 adb 动词，防止回退。
"""
from __future__ import annotations

import pytest

from app.core.config import get_settings


@pytest.fixture()
def fake_adb_selector(request):
    """同 test_adb_cli_verbs 的做法：假 adb 指给 settings，用完还原。"""
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial="192.168.1.50:5555")
    # with_device 写的是 device+file_root；set_state 是**整包替换**，所以补 version 必须带着 devices
    base = {
        "devices": [{"serial": "192.168.1.50:5555", "state": "device"}],
        "version": {"client": "1.0.41", "platform_tools": "37.0.0-14910828"},
    }
    mgr.set_state(base)
    s = get_settings()
    old_path, old_host, old_port = s.adb_path, s.adb_server_host, s.adb_server_port
    s.adb_path = str(mgr.adb())
    import os

    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    try:
        yield mgr
    finally:
        s.adb_path, s.adb_server_host, s.adb_server_port = old_path, old_host, old_port


def _selector_run(coro):
    """在 uvicorn `--reload` 同款 SelectorEventLoop 里跑完一个协程。"""
    from uvicorn.loops.asyncio import asyncio_loop_factory

    loop = asyncio_loop_factory(use_subprocess=True)()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def test_selector_loop_devices_detailed_does_not_raise(fake_adb_selector) -> None:
    """枚举路（discover 的 500 直接来源）在 Selector 下必须正常出清单，不许 NotImplementedError。"""
    from app.modules.execution.adb_cli import adb_devices_detailed

    res = _selector_run(adb_devices_detailed())
    assert res.ok, res.error
    assert "192.168.1.50:5555" in res.text


def test_selector_loop_connect_and_getprop(fake_adb_selector) -> None:
    """connect 验证 + 取数这类等退命令同样不炸（覆盖「测试连接并添加」与心跳的 getprop）。"""
    from app.modules.execution.adb_cli import adb_connect, adb_getprop

    c = _selector_run(adb_connect("192.168.1.50:5555"))
    assert c.rc == 0, c.error
    g = _selector_run(adb_getprop("192.168.1.50:5555", "ro.serialno"))
    assert g.ok, g.error


def test_selector_loop_run_timeout_kills_proc(fake_adb_selector) -> None:
    """`_run` 的超时杀分支：Selector 的 Popen adapter 被 wait_for 超时后 kill+wait 必须能收尸。

    钉的是修复的收尾点——超时分支在两条 loop 路径上都要拿到确定退出码（rc=-1 + 超时字），
    不许挂死也不许把进程漏成孤儿。fake 的 `track_interval_s` 管不了单条命令卡住，
    所以把 settings.adb_path 临时指到一个「跑 5s 才退」的包装进程，等价 adb 卡住。
    """
    from pathlib import Path

    settings = get_settings()
    # Windows 不能把 .py 直接当 Popen 可执行，复刻 fake 的 .cmd wrapper 手法
    script = Path(fake_adb_selector.root) / "slow.py"
    script.write_text('import time\nprint("start", flush=True)\ntime.sleep(12)\n',
                      encoding="utf-8")
    cmd = Path(fake_adb_selector.root) / "slow-adb.cmd"
    cmd.write_text(f'@py -3 "{script}" %*\r\n', encoding="utf-8")

    from app.modules.execution.adb_cli import adb_devices

    orig = settings.adb_path
    settings.adb_path = str(cmd)
    try:
        # timeout=1：slow 睡 12s，必触发超时杀；断言「超时字 + rc=-1」而不是挂死
        res = _selector_run(adb_devices(timeout=1))
        assert not res.ok
        assert res.rc == -1
        assert "超时" in res.error
    finally:
        settings.adb_path = orig
