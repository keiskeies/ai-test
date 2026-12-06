"""FakeDeviceManager —— 测试/e2e 装配假设备的一站式入口（1D T1）。

生产代码只认 `settings.adb_path` 指向的一个**可执行**。Windows 不能把 .py 直接当
subprocess 二进制（实测 WinError 193），CI 是 Ubuntu（POSIX shebang 本体可执行），
所以管理器按平台生成一致的可执行入口：

  - POSIX（CI/本地）：写一个 `fake-adb` 可执行（无扩展名，chmod +x），内容 = 指向
    本文件的 shebang。可直接当 adb 二进制喂给 subprocess。
  - Windows（业主机器）：写 `fake-adb.cmd`（`@py -3 fake_adb.py %*`）。subprocess 调
    .cmd 会经 CreateProcess 走 cmd.exe，argv 能过。

两者共用一个状态文件（`FAKE_ADB_STATE` → 默认 `fake_device.state_path()`）。管理器
每次 `install()` 返回可执行路径 + 状态文件路径 + 文件根；测试自选想要的设备形状写进
状态文件，fake 每次调用实时读——e2e 里后端 webServer 进程跑着产品代码，spec 改状态
文件就能改它看到的设备，跨进程可控。
"""
from __future__ import annotations

import json
import os
import stat
import tempfile
from pathlib import Path

from scripts.fake_device.fake_adb import clear_calls, read_calls

_THIS = (Path(__file__).resolve().parent / "fake_adb.py")
_WINDOWS = os.name == "nt"

# 路径插 f-string 是安全的：_THIS 是 Windows/Linux 绝对路径，不含可疑字符。
POSIX_WRAPPER = f"#!/usr/bin/env python3\nimport sys, runpy\nrunpy.run_path(r\"{_THIS}\", run_name=\"__main__\")\n"
# .cmd 里的 %* 表示「透传全部调用参数」，原样转义地活在生成的 wrapper 里。
WINDOWS_WRAPPER_CMD = f'@py -3 "{_THIS}" %*\r\n'


class FakeDeviceManager:
    """一个假「adb 可执行 + 状态」对。默认布到 temp 下；测试可用 fixture_dir 指定。"""

    def __init__(self, workdir: Path | None = None) -> None:
        self.root = (workdir or Path(tempfile.mkdtemp(prefix="tp_fake_adb_"))).resolve()
        self.state_path = self.root / "state.json"
        self.file_root = self.root / "files"
        self.file_root.mkdir(parents=True, exist_ok=True)
        self._install_launchers()

    def _install_launchers(self) -> None:
        if _WINDOWS:
            cmd = self.root / "fake-adb.cmd"
            cmd.write_text(WINDOWS_WRAPPER_CMD, encoding="utf-8")
            self.executable = cmd
        else:
            exe = self.root / "fake-adb"
            exe.write_text(POSIX_WRAPPER, encoding="utf-8")
            exe.chmod(exe.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
            self.executable = exe

    def install_env(self, env: dict | None = None) -> dict:
        """把 FAKE_ADB_STATE 与文件根塞进进程环境，返回（副本）。"""
        out = dict(env or {})
        out["FAKE_ADB_STATE"] = str(self.state_path)
        return out

    def with_device(self, serial: str = "192.168.1.50:5555", state: dict | None = None) -> FakeDeviceManager:
        """开箱即用的默认设备形状（一台 online 的 WiFi 真控设备）。"""
        base = {
            "devices": [{"serial": serial, "state": "device"}],
            # 文件往返不落在共享 temp：一律进本管理器的 sandbox，pull/push 可预测。
            "file_root": str(self.file_root),
        }
        if state:
            base.update(state)
        self.set_state(base)
        return self

    def set_state(self, data: dict) -> FakeDeviceManager:
        # 每次写入都钉上 file_root：fake 的「设备文件系统」永远是这个 sandbox，
        # 即便调用方 set_state 时忘了带（文件往返的路径契约不能靠记忆）。
        data = dict(data)
        data.setdefault("file_root", str(self.file_root))
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        os.replace(tmp, self.state_path)  # 原子写：fake 进程读到的一定是完整形状
        self._last = data
        return self

    # —— 便捷：喂给 product 的 adb_cli/DeviceService 的路径 ——
    def adb(self) -> str:
        return str(self.executable)

    # —— 调用留痕（D409-b：argv 断言的唯一证据源）——
    def calls(self) -> list[dict]:
        """本管理器这段时间收到的每一次 adb 调用（含 argv 原文与解析出的 server 端点）。

        路径挂在 `self.state_path` 旁边，所以多夹具天然隔离；测一段新断言前应先
        `clear_calls()`，否则上一条断言的调用会算进这一条的分母。
        """
        return read_calls(self.state_path)

    def clear_calls(self) -> None:
        clear_calls(self.state_path)

    def kill_streams(self) -> int:
        """杀掉本夹具**仍在跑的假 adb 进程树**，返回成功发出的 taskkill 棵数。

        为什么必须有这个（2026-12-06 实测）：`track-devices` 是常驻流，而 Windows 上
        `subprocess.kill()` 杀的是 `fake-adb.cmd` 那个 cmd.exe 包装，**它的
        `py -3 fake_adb.py` 子进程会变成孤儿继续服务**——继续占着 stdout 管道（读端永远等不到
        EOF，测试挂死而不是变红）并继续往 `.calls.jsonl` 里写。产品侧的 `TrackStream.close`
        同样按"杀整棵树"实现，所以测试夹具与产品代码收口的是同一个真实形状。

        **归属只能看命令行里的夹具根，不能和 `fake_adb.py` 取交集**（2026-12-06 实测，
        拿到真进程表才看清）：一条流是三代，根的归属与脚本名**分处两代**——

            cmd.exe   /c C:\\...\\Temp\\tp_fake_adb_xxx\\fake-adb.cmd track-devices -l   ← 有根，没 fake_adb.py
            py.exe    -3 D:\\item\\...\\fake_adb.py track-devices -l                      ← 有 fake_adb.py，没根
            python.exe ...\\Python312\\python.exe D:\\item\\...\\fake_adb.py ...          ← 同上

        旧实现要求同一条命令行**同时**含根与 `fake_adb.py`，实测命中 0 个：一个都没杀，
        却安静地返回 0——"以为清理过了"比报错更糟（`live_streams()` 那一层就是为了让这种
        安静可见）。POSIX 更隐蔽：包装脚本被内核 exec 成单个 python 进程，命令行里有根
        但压根没有 `fake_adb.py`，同一个交集条件照样全空。
        现在只按根归属，子代交给 `taskkill /T` 的树杀；根为空时**整条过滤直接不成立**，
        因为 `Contains("")` 在 PowerShell 里恒真——那会把全机进程当候选。

        自己与自己的祖先从不在候选里（按父代链排除）：`taskkill /T` 打在自己或某个
        祖先上就是自杀，而测试进程的命令行**可能**含夹具根（把路径当参数传进来时）。
        """
        return self._kill_matching(self._tree_kill_windows if os.name == "nt" else self._kill_tree_posix)

    def live_streams(self) -> int:
        """当前仍活着的、属于本夹具的假 adb 进程数（含各代）。

        这是 `kill_streams()` 返回 0 时的对照读数：**0 个被杀**只有配上**0 个还活着**
        才等于"清理干净"。没有这一层，"命中 0"这种过滤器失灵与"本来就没起流"读起来一模一样。
        """
        rows = self._proc_rows()
        return sum(1 for pid, _parent, has_root in rows if has_root and pid != os.getpid())

    def _tree_kill_windows(self, roots: list[int]) -> int:
        import subprocess

        killed = 0
        for pid in roots:
            r = subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)],
                               capture_output=True, check=False)
            if r.returncode == 0:
                killed += 1
        return killed

    def _kill_tree_posix(self, roots: list[int]) -> int:
        killed = 0
        for pid in roots:
            try:
                os.kill(pid, 9)
            except OSError:
                continue
            killed += 1
        return killed

    def _kill_matching(self, killer) -> int:
        me = os.getpid()
        rows = self._proc_rows()
        # 自己的整条祖先链：杀它们＝自杀（父代链在 windows 与 posix 都拿得到）
        parent = {pid: p for pid, p, _ in rows}
        lineage = {me}
        cur = parent.get(me)
        while cur is not None and cur not in lineage:
            lineage.add(cur)
            cur = parent.get(cur)
        roots = [pid for pid, _p, has_root in rows if has_root and pid not in lineage]
        if not roots:
            return 0
        return killer(roots)

    def _proc_rows(self) -> list[tuple[int, int, bool]]:
        """`(pid, ppid, 命令行是否含本夹具根)` 三列表。

        只回这三列**不回命令行原文**：全表命令行会把别的工具/IDE 的进程参数（可能含口令）
        读进测试进程，而归属判断只需要"含不含根"这一个布尔。
        """
        root = str(self.root).lower()
        if os.name == "nt":
            import subprocess

            # 路径**不拼进 PowerShell 源码**，走环境变量：夹具根是 temp 目录，谁也不能保证它
            # 不含 `'`（会把字符串截断）或 `[`（`-like` 把方括号当字符类，会静默匹配不到）。
            # Contains() 是纯字面量比较。`$r -and` 是空串护栏，见 kill_streams 正文。
            ps = ("$r = $env:TP_FAKE_ROOT; "
                  "Get-CimInstance Win32_Process | ForEach-Object { "
                  "$h = 0; if ($r -and $_.CommandLine -and $_.CommandLine.ToLower().Contains($r)) { $h = 1 }; "
                  "$_.ProcessId.ToString() + '|' + $_.ParentProcessId.ToString() + '|' + $h }")
            out = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                                 capture_output=True, text=True, check=False,
                                 env={**os.environ, "TP_FAKE_ROOT": root})
            rows: list[tuple[int, int, bool]] = []
            for line in (out.stdout or "").splitlines():
                parts = line.strip().split("|")
                if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit():
                    rows.append((int(parts[0]), int(parts[1]), parts[2] == "1"))
            return rows
        rows = []
        for proc in Path("/proc").glob("[0-9]*/cmdline"):
            try:
                pid = int(proc.parent.name)
                cmd = proc.read_bytes().replace(b"\x00", b" ").decode("utf-8", "replace").lower()
                stat = (proc.parent / "stat").read_text(encoding="utf-8", errors="replace")
                ppid = int(stat.rsplit(") ", 1)[1].split()[1]) if ") " in stat else 0
            except (OSError, ValueError, IndexError):
                continue
            rows.append((pid, ppid, root in cmd))
        return rows
