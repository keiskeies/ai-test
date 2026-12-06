"""测试用的**真** Dubbo provider 靶子（D406）。

为什么不起一个 Python 假 server：那等于拿自己的编码器验自己的解码器，协议对不对根本
证明不了（计划 §4.3 与 AMQP 的「不假 mock」是同一条纪律）。这里直接起
`spike/dubbo-spike` 的 Java provider，随机端口，跑完关掉。

缺 `java` / 缺编译产物 / 缺依赖 jar 清单时**显式 skip**，并在原因里写清怎么补：
`cd spike/dubbo-spike && javac -cp "$(cat cp.txt)" -d target/classes src/main/java/com/example/spike/*.java`

JDK 17+ 必须带两个 `--add-opens`：
- `java.base/java.lang=ALL-UNNAMED`：hessian 的 `ThrowableSerializer` 要反射
  `Throwable.detailMessage`，模块系统默认不许，provider 侧会以
  `status=50 BAD_RESPONSE`（"Failed to send response"）失败——这是本批实测到的坑。
- `java.base/java.math=ALL-UNNAMED`：`SerializerFactory` 静态初始化会构造
  `BigIntegerDeserializer`，缺省会打一屏 `InaccessibleObjectException` 栈。它不致命
  （hessian 会兜底），但日志噪音会淹没真正的失败，一并打开。

测试里固定带上，免得换台机器又变成一条难懂的假红。
"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import threading
import time
from pathlib import Path

import pytest

# backend/tests/dubbo_targets.py → backend/tests → backend → 仓库根
REPO_ROOT = Path(__file__).resolve().parents[2]
SPIKE_DIR = REPO_ROOT / "spike" / "dubbo-spike"
CLASSES_DIR = SPIKE_DIR / "target" / "classes"
CP_FILE = SPIKE_DIR / "cp.txt"

INTERFACE = "com.example.spike.DemoService"
GROUP = "spike"
VERSION = "1.0.0"
ADD_OPENS = (
    "java.base/java.lang=ALL-UNNAMED",
    "java.base/java.math=ALL-UNNAMED",
)


def _free_port() -> int:
    sock = socket.socket()
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def skip_reason() -> str | None:
    """缺什么就说什么（None = 可以起）。"""
    if shutil.which("java") is None:
        return "需要 JDK 17+（`java -version` 找不到 java）"
    if not (CLASSES_DIR / "com" / "example" / "spike" / "Provider.class").exists():
        return ("缺少编译产物 " + str(CLASSES_DIR) + "：先跑 `cd spike/dubbo-spike && "
                "javac -cp \"$(cat cp.txt)\" -d target/classes "
                "src/main/java/com/example/spike/*.java`")
    if not CP_FILE.exists():
        return ("缺少依赖清单 " + str(CP_FILE) + "：先跑 `mvn -q dependency:build-classpath "
                "-Dmdep.outputFile=cp.txt`")
    return None


class DubboProvider:
    """一个跑在随机端口上的真 provider；`start()` 等到 READY 行才返回。"""

    def __init__(self) -> None:
        self.port = _free_port()
        self._proc: subprocess.Popen[str] | None = None
        self._lines: list[str] = []
        self._ready = threading.Event()
        self._reader: threading.Thread | None = None

    def start(self, timeout: float = 60.0) -> DubboProvider:
        classpath = str(CLASSES_DIR) + os.pathsep + CP_FILE.read_text(encoding="utf-8").strip()
        self._proc = subprocess.Popen(
            ["java", *[opt for pkg in ADD_OPENS for opt in ("--add-opens", pkg)],
             "-cp", classpath, "com.example.spike.Provider", str(self.port)],
            cwd=str(SPIKE_DIR), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace", bufsize=1)
        self._reader = threading.Thread(target=self._pump, name="dubbo-provider-log", daemon=True)
        self._reader.start()
        if not self._ready.wait(timeout):
            self.stop()
            raise RuntimeError("Dubbo provider " + str(timeout) + "s 内没就绪：\n"
                               + "\n".join(self._lines[-20:]))
        if self._proc.poll() is not None:
            raise RuntimeError("Dubbo provider 启动即退出（exit "
                               + str(self._proc.returncode) + "）：\n"
                               + "\n".join(self._lines[-20:]))
        return self

    def _pump(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        for line in self._proc.stdout:
            self._lines.append(line.rstrip("\n"))
            if "PROVIDER_READY" in line:
                self._ready.set()

    def log_text(self) -> str:
        """已读到的 provider 日志（给「JDK 模块反射噪音不许淹没失败」那条测试用）。"""
        return "\n".join(self._lines)

    def stop(self) -> None:
        proc = self._proc
        if proc is None:
            return
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:  # pragma: no cover - 卡死的 JVM 只能强杀
                proc.kill()
                proc.wait(timeout=10)
        self._proc = None

    @property
    def log(self) -> str:
        return "\n".join(self._lines[-40:])


def start_provider_or_skip() -> DubboProvider:
    """缺依赖就 skip（原因写清怎么补），否则起一个真 provider。

    刻意不做成「导入即注册的 fixture」：`from tests.dubbo_targets import dubbo_provider`
    会被 ruff 当成未使用导入，fixture 的可见性靠导入副作用也不直观。各测试文件自己写
    5 行 fixture 包一层，谁起的谁关。
    """
    reason = skip_reason()
    if reason is not None:
        pytest.skip(reason)
    return DubboProvider().start()


def dubbo_conn(port: int) -> dict:
    """执行侧连接形状（与 env_resolve 的产物同形：token 已解密或不存在）。"""
    return {"id": "itest", "host": "127.0.0.1", "port": port,
            "group": GROUP, "version": VERSION}


def dubbo_options(port: int) -> dict:
    return {"connections": [dubbo_conn(port)]}


def wait_until(predicate, timeout: float = 5.0, interval: float = 0.05) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False
