"""本地后端唯一启动入口：一个端口只允许一个 uvicorn。

为什么需要它（2026-12-03 的教训）：
    `python -m uvicorn app.server:app --port 8000 --reload` 会起**两个进程**——reloader 父进程
    + spawn 出来的 worker。父进程被杀（关终端、IDE 点停止、任务被终止）时，worker 不会跟着死，
    它会带着已经 bind 好的 socket 变成孤儿继续服务**旧代码**。此时再起一个新实例，Windows 的
    SO_REUSEADDR 语义允许第二个进程绑同一个端口——于是两个后端同时对外服务，请求被随机分发。
    症状是「改了后端不生效 / 接口时好时坏 / 前端像没更新」，而且 `netstat` 里两个 PID 都在
    LISTENING，极难看出谁是旧的。

这个脚本做三件事，缺一不可：
    1. 启动前**清场**：把占着目标端口的进程连同它的子进程一起杀掉（孤儿 worker 就是这样清的）；
    2. 子进程放进 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）：本脚本一退出
       （含被强杀、Ctrl+C、终端关闭），整个进程树跟着消失，**不再可能留下孤儿**；
    3. 启动后**验数**：等端口就绪后数监听者，多于一个就报错并把多出来的杀掉——宁可启动失败，
       也不让两个后端同时服务。

用法：
    .venv/Scripts/python.exe scripts/dev_backend.py            # 8000 + --reload（默认）
    .venv/Scripts/python.exe scripts/dev_backend.py --port 8320 --no-reload
"""

from __future__ import annotations

import argparse
import os
import platform
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

IS_WIN = platform.system() == "Windows"
BACKEND_DIR = Path(__file__).resolve().parent.parent


# ── 端口占用 ──────────────────────────────────────────────────────────────────

def _listeners(port: int) -> list[int]:
    """返回正在 LISTEN 这个端口的 PID（Windows 走 netstat，类 Unix 走 lsof）。

    不用 psutil：它不在本项目的依赖里，为了这条启动脚本再加一个运行时依赖不值。
    """
    pids: set[int] = set()
    if IS_WIN:
        try:
            out = subprocess.run(["netstat", "-ano", "-p", "tcp"], capture_output=True,
                                 text=True, encoding="mbcs", errors="replace", timeout=20).stdout
        except (OSError, subprocess.SubprocessError):
            return []
        for line in out.splitlines():
            # TCP    127.0.0.1:8000    0.0.0.0:0    LISTENING    32120
            m = re.match(r"\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$", line)
            if m and int(m.group(1)) == port:
                pids.add(int(m.group(2)))
    else:
        for cmd in (["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
                    ["fuser", "-n", "tcp", str(port)]):
            try:
                out = subprocess.run(cmd, capture_output=True, text=True, timeout=20).stdout
            except (OSError, subprocess.SubprocessError):
                continue
            pids.update(int(x) for x in re.findall(r"\d+", out))
            if pids:
                break
    pids.discard(os.getpid())
    return sorted(pids)


def _kill_tree(pid: int) -> None:
    """杀掉 pid 及其整棵子树。孤儿 worker 的父进程已经不在，所以必须按 PID 直接杀。"""
    if IS_WIN:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)],
                       capture_output=True, text=True, timeout=30)
    else:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


def free_port(port: int, *, wait_s: float = 8.0) -> list[int]:
    """清场：反复杀到端口没人监听（杀完要等一下，句柄释放有延迟）。"""
    killed: list[int] = []
    deadline = time.time() + wait_s
    while time.time() < deadline:
        pids = _listeners(port)
        if not pids:
            return killed
        for pid in pids:
            if pid in killed:
                continue
            print(f"[dev] 端口 {port} 被 PID {pid} 占着 → 结束它（含子进程）", flush=True)
            _kill_tree(pid)
            killed.append(pid)
        time.sleep(0.4)
    left = _listeners(port)
    if left:
        print(f"[dev] 端口 {port} 仍被 {left} 占用，无法启动。手工确认后再试。", file=sys.stderr)
        sys.exit(2)
    return killed


# ── Job Object：让子进程树跟本脚本同生共死 ─────────────────────────────────────

def _kill_on_close_job() -> int | None:
    """建一个「最后一个句柄关闭即杀掉所有成员」的 Job Object，返回其句柄。"""
    if not IS_WIN:
        return None
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return None

    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
    JobObjectExtendedLimitInformation = 9

    class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class IO_COUNTERS(ctypes.Structure):
        _fields_ = [("ReadOperationCount", ctypes.c_uint64),
                    ("WriteOperationCount", ctypes.c_uint64),
                    ("OtherOperationCount", ctypes.c_uint64),
                    ("ReadTransferCount", ctypes.c_uint64),
                    ("WriteTransferCount", ctypes.c_uint64),
                    ("OtherTransferCount", ctypes.c_uint64)]

    class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
                    ("IoInfo", IO_COUNTERS),
                    ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t)]

    info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    kernel32.SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                                     ctypes.byref(info), ctypes.sizeof(info))
    return int(job)


def _join_job(job: int | None, pid: int) -> None:
    if job is None:
        return
    import ctypes
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    PROCESS_SET_QUOTA, PROCESS_TERMINATE = 0x0100, 0x0001
    h = kernel32.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, False, pid)
    if h:
        kernel32.AssignProcessToJobObject(job, h)


# ── 主流程 ────────────────────────────────────────────────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description="启动本地后端（保证一个端口只有一个实例）")
    ap.add_argument("--port", type=int, default=int(os.environ.get("TP_PORT", "8000")))
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--no-reload", action="store_true", help="不改代码时用：省掉 reloader 那一层")
    args = ap.parse_args()

    free_port(args.port)

    cmd = [sys.executable, "-u", "-m", "uvicorn", "app.server:app",
           "--host", args.host, "--port", str(args.port)]
    if not args.no_reload:
        cmd += ["--reload", "--reload-dir", "app"]

    print(f"[dev] {' '.join(cmd)}", flush=True)
    job = _kill_on_close_job()
    proc = subprocess.Popen(cmd, cwd=str(BACKEND_DIR))
    _join_job(job, proc.pid)

    try:
        # 等端口就绪，然后**数监听者**：>1 说明又有人抢了同一个端口，直接报错
        for _ in range(60):
            time.sleep(0.5)
            pids = _listeners(args.port)
            if pids:
                break
        else:
            print("[dev] 15 秒内没监听上端口，看上面的报错。", file=sys.stderr)

        pids = _listeners(args.port)
        if len(pids) > 1:
            print(f"[dev] 严重：端口 {args.port} 有 {len(pids)} 个监听者 {pids}；"
                  f"保留 {proc.pid} 的进程树，其余全部结束。", file=sys.stderr)
            for pid in pids:
                if pid != proc.pid:
                    _kill_tree(pid)

        # 守着子进程直到它自己退出（Ctrl+C / uvicorn 崩溃）：不 wait 就会走到 finally 里
        # 把刚起来的服务杀掉——第一版就栽在这，启动完立刻退出。
        proc.wait()
    except KeyboardInterrupt:
        print("[dev] 收到 Ctrl+C，正在结束后端进程树…", flush=True)
    finally:
        if proc.poll() is None:
            _kill_tree(proc.pid)
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            _kill_tree(proc.pid)
    return proc.returncode or 0


if __name__ == "__main__":
    sys.exit(main())
