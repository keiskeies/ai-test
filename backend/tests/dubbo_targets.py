"""测试用的**真** Dubbo provider 靶子（D406）。

为什么不起一个 Python 假 server：那等于拿自己的编码器验自己的解码器，协议对不对根本
证明不了（计划 §4.3 与 AMQP 的「不假 mock」是同一条纪律）。这里直接起
`spike/dubbo-spike` 的 Java provider，随机端口，跑完关掉。

两种起法，按可用性自动选（`_pick_backend`），对测试只暴露同一张脸
（`.port` / `.log_text()` / `.stop()`，后端差异不外泄）：

1. **容器**（优先）：`eclipse-temurin:21-jre-jammy` 里跑**同一个** `Provider` 主类、
   同一份 `cp.txt`、同一对 `--add-opens`，`-p 127.0.0.1:PORT:PORT` 发到宿主。
   为什么要有这条路：本机 Windows 上 JDK 的 selector 自管道是坏的 ——
   `.tmp/sdd/SelectorProbe.java` 实测 `Selector.open()` / `Pipe.open()` 在 JDK 17 与 21
   都 `Invalid argument: connect`，而同进程纯 TCP v4/v6 回环通、winsock 无第三方 LSP、
   关掉沙箱与把 java.exe 改名跑都照旧，Netty 因此建不起 event loop，provider 永不 READY。
   **同一个 classpath、同一个主类，换 Linux 立刻就好**：实测宿主 Python 打容器里的 provider
   `sayHello -> 'hello generic'`、`add(20,22) -> 42`、`echoMap -> {..., 'echoed': 'true'}`，
   随机端口 21437 也通（375ms，`.tmp/sdd/probe_container_dubbo.py`）。
   靶子的「真」没打折 —— 真 JVM、真 Dubbo 3.2.10、真 hessian2，只是宿主换成容器。
2. **本机 java**（回退）：没有 Docker 的机器（典型是 CI）走这条，行为与历史一致。

两个后端都不可用时**显式 skip**，原因里写清缺的是哪一路、怎么补。

JDK 17+ 必须带两个 `--add-opens`（两条路都带）：
- `java.base/java.lang=ALL-UNNAMED`：hessian 的 `ThrowableSerializer` 要反射
  `Throwable.detailMessage`，模块系统默认不许，provider 侧会以
  `status=50 BAD_RESPONSE`（"Failed to send response"）失败——这是本批实测到的坑。
- `java.base/java.math=ALL-UNNAMED`：`SerializerFactory` 静态初始化会构造
  `BigIntegerDeserializer`，缺省会打一屏 `InaccessibleObjectException` 栈。它不致命
  （hessian 会兜底），但日志噪音会淹没真正的失败，一并打开。
容器里也带着它们，`test_provider_log_has_no_jdk_module_reflection_warning` 才有意义：
它问的是「这两条到底生效没有」，后端换成容器不改变问题本身。

镜像为什么钉 21：靶子 class 是 major 65（`javap -v` 量的），换 17 会得到
`UnsupportedClassVersionError`（本机改跑别的 JRE 时实测撞过）。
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

IMAGE = "eclipse-temurin:21-jre-jammy"
MAVEN_MOUNT = "/maven"           # 容器里看到的 maven 本地仓库根
SPIKE_MOUNT = "/spike"           # 容器里看到的 spike 目录
DOCKER_LABEL = "tp.dubbo-spike=1"
# 就绪上限：本机 JVM 冷启动实测 ~10s，容器 ~15–20s（镜像已在本地时）。60s 是两者余量；
# 进程已死会**当场**失败（见 `_wait_ready`），不会白等满。
READY_TIMEOUT = 60.0


def _free_port() -> int:
    sock = socket.socket()
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def _docker(*args: str, timeout: float = 60.0) -> tuple[int, str]:
    """跑一条 docker 子命令，返回 (退出码, stdout+stderr)。CLI 不在 = 127。"""
    exe = shutil.which("docker")
    if exe is None:
        return 127, "docker CLI 不在 PATH"
    try:
        r = subprocess.run([exe, *args], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, f"docker {' '.join(args)} 超时 {timeout}s"
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def _missing_spike_sources() -> str | None:
    """靶子本体缺什么（两个后端都依赖这两样）。"""
    if not (CLASSES_DIR / "com" / "example" / "spike" / "Provider.class").exists():
        return ("缺少编译产物 " + str(CLASSES_DIR) + "：先跑 `cd spike/dubbo-spike && "
                "javac -cp \"$(cat cp.txt)\" -d target/classes "
                "src/main/java/com/example/spike/*.java`")
    if not CP_FILE.exists():
        return ("缺少依赖清单 " + str(CP_FILE) + "：先跑 `mvn -q dependency:build-classpath "
                "-Dmdep.outputFile=cp.txt`")
    return None


def _maven_root() -> str:
    """`cp.txt` 里 48 个 jar 的公共根（实测 `D:\\maven_file`）。

    取**公共前缀**而不是第一个 jar 的目录：那是 maven 深层版本目录
    （`D:\\maven_file\\org\\apache\\dubbo\\dubbo\\3.2.10`），挂上去只有 1 个 jar 看得见，
    表现为起来后 ClassNotFound —— 48 个 jar 实测散在 45 个不同目录里，逐 jar 取 dirname
    也永远得不到唯一根。任一条 jar 跑到公共根外面就当场报错，不挂半套进去。
    """
    jars = _host_jars()
    try:
        root = os.path.commonpath(jars)
    except ValueError as exc:  # 不同盘符 / 绝对与相对混用 —— commonpath 直接抛，不许冒到收集期
        raise RuntimeError("cp.txt 里的 jar 路径无法求公共根（" + str(exc) + "）") from exc
    outside = [j for j in jars if not j.lower().startswith(root.lower() + os.sep)]
    if outside:
        raise RuntimeError("cp.txt 里有 jar 落在公共根 " + root + " 之外（例：" + outside[0] +
                           "），容器挂载点要按各自根分别挂")
    return root


def _host_jars() -> list[str]:
    """`cp.txt` 的原始 jar 列表（**宿主写法**，反斜杠保留）。"""
    raw = CP_FILE.read_text(encoding="utf-8").strip()
    return [j.strip() for j in raw.split(";") if j.strip()]


def _container_classpath() -> str:
    """把宿主 `cp.txt` 改写成容器内的 classpath。

    实测过的前提（48 个 jar、公共根唯一、含空格 0 个、最长 131 字符）：全部 jar 同根 +
    路径无空格 ⇒ 整串前缀替换即可。任一条不成立就**当场报错**，不挂半条 classpath 进去
    （半条 = 起来后 ClassNotFound，又是一条看不出根因的失败）。
    """
    jars = _host_jars()
    if any(" " in j for j in jars):
        raise RuntimeError("cp.txt 里有带空格的路径，容器内 -cp 的传法要另想（当前实现假设无空格）")
    root = _maven_root().replace("\\", "/")
    linux = [MAVEN_MOUNT + j.replace("\\", "/")[len(root):] for j in jars]
    return SPIKE_MOUNT + "/target/classes:" + ":".join(linux)


class DubboProvider:
    """一个跑在随机端口上的真 provider；`start()` 等到 READY 行才返回。"""

    def __init__(self, backend: str = "local") -> None:
        self.port = _free_port()
        self.backend = backend
        self._proc: subprocess.Popen[str] | None = None
        self._container = ""
        self._lines: list[str] = []
        self._ready = threading.Event()
        self._reader: threading.Thread | None = None

    # ── 启动 ────────────────────────────────────────────────────────────
    def start(self, timeout: float = READY_TIMEOUT) -> DubboProvider:
        if self.backend == "container":
            self._start_container()
        else:
            self._start_local()
        self._wait_ready(timeout)
        return self

    def _start_local(self) -> None:
        self.backend = "local"
        classpath = str(CLASSES_DIR) + os.pathsep + CP_FILE.read_text(encoding="utf-8").strip()
        argv = ["java", *(x for pkg in ADD_OPENS for x in ("--add-opens", pkg)),
                "-cp", classpath, "com.example.spike.Provider", str(self.port)]
        self._proc = subprocess.Popen(
            argv, cwd=str(SPIKE_DIR), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace", bufsize=1)
        self._reader = threading.Thread(target=self._pump, args=(self._proc,),
                                        name="dubbo-provider-log", daemon=True)
        self._reader.start()

    def _start_container(self) -> None:
        self.backend = "container"
        self._container = f"tp-dubbo-{os.getpid()}-{self.port}"
        # classpath 走 **`docker run -e NAME=value`**，不走命令行、不落临时文件：
        # - 命令行那串 -cp 有 4110 字符（48 jar 实测），Windows 的 CreateProcess 命令行
        #   上限 32767，再叠镜像名与挂载参数就是贴着天花板走；
        # - 临时文件要在 finally 里收尾，硬退出就留垃圾。
        # 两个必须照抄的细节，都是量出来的：
        # ① `-e` 整串（`名字=值`）作为一个 argv 传，不拆 —— 值里有 `:`、可能还有 `=`。
        # ② 容器里的 java 在 `sh -c` 里跑，`"$TP_DUBBO_CP"` 才展开。直跑 java（argv 形如
        #    `-cp "$TP_DUBBO_CP"`）会把字面量 `$TP_DUBBO_CP` 当 classpath —— 没有 shell
        #    就没有展开。且 `env=` 给 docker CLI 的变量**不会**进容器，必须显式 `-e`。
        # 实测：宿主送 4110，容器内 `GOT_LEN=4110`、`HEAD=/spike/target/classes:/maven/...`、
        # READY、`sayHello -> 'hello via-env'`（390ms，`.tmp/sdd/probe_env_cp.py`）。
        # ⚠ 别拿 Git Bash 复现这条 —— MSYS 会把 `-e CP=D:\\...` 里的路径整串重写
        #（实测容器内收到 5090 字符、开头成了 `C:\\Program Files\\Git\\spike\arget`）。
        # 这里是 subprocess 直发、不过 shell，没有那一层。
        opens = " ".join("--add-opens " + pkg for pkg in ADD_OPENS)
        inner = f'exec java {opens} -cp "$TP_DUBBO_CP" com.example.spike.Provider {self.port}'
        # **先同步等 `docker run -d` 回来，再开 `docker logs -f`**。并发开日志会抢在容器
        # 创建之前 attach，实测得到 `Error response from daemon: No such container`，
        # 日志泵当场退出 —— 于是 provider 其实起得来，测试却永远等不到 READY（60s 空等）。
        code, out = _docker("run", "-d", "--name", self._container, "--label", DOCKER_LABEL,
                            "--rm",
                            "-e", "TP_DUBBO_CP=" + _container_classpath(),
                            "-v", _maven_root() + ":" + MAVEN_MOUNT + ":ro",
                            "-v", str(SPIKE_DIR) + ":" + SPIKE_MOUNT + ":ro",
                            "-p", f"127.0.0.1:{self.port}:{self.port}", IMAGE,
                            "sh", "-c", inner, timeout=120)
        if code != 0:
            raise RuntimeError("docker run 失败 exit=" + str(code) + "：" + out.strip()[:1500])
        # `docker run -d` 只回容器 id，JVM 的日志要另外 `docker logs -f` 拉。
        # 用子进程 tail 而不是轮询 `docker logs`：轮询要么切掉半行要么每轮全量重读。
        # 不带 `--tail` 是刻意的：默认等价于 `--tail=all`，所以即使 JVM 在这一行之前
        # 就打了 PROVIDER_READY，attach 后也会从第一行重放 —— 就绪行不会被时序吃掉。
        # 同理 InaccessibleObjectException 只在**第一次序列化**时才可能打
        # （SerializerFactory 静态初始化），那必然晚于 READY，更不会被漏。
        exe = shutil.which("docker")
        assert exe is not None, "起容器后端前必须先确认 docker 在 PATH（_pick_backend 负责）"
        logs = subprocess.Popen([exe, "logs", "-f", self._container],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding="utf-8", errors="replace")
        self._proc = logs
        self._reader = threading.Thread(target=self._pump, args=(logs,),
                                        name="dubbo-provider-log", daemon=True)
        self._reader.start()

    # ── 日志 ────────────────────────────────────────────────────────────
    def _pump(self, proc: subprocess.Popen[str]) -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            text = line.rstrip("\n")
            self._lines.append(text)
            if "PROVIDER_READY" in text:
                self._ready.set()

    # ── 等待与失败信息 ──────────────────────────────────────────────────
    def _container_state(self) -> str:
        """容器状态（`running` / `exited` / `dead` …），取不到就返回空串（不抛）。"""
        code, out = _docker("inspect", "--format",
                            "{{.State.Status}} exit={{.State.ExitCode}}",
                            self._container, timeout=25)
        return out.strip() if code == 0 else ""

    def _wait_ready(self, timeout: float) -> None:
        """等 READY；**证据表明起不来就当场失败**，不干等满 60s。

        这一条是历史事故：旧实现 `self.stop()` 在 `raise` **之前**执行，JVM 的
        DubboShutdownHook 会打一二十行 INFO，把真正的启动异常挤出 `_lines[-20:]` ——
        于是「本机 JVM 的 selector 坏了」这么明确的一件事，15 条测试报出来的全是
        没信息量的「60s 内没就绪」。所以 ① 先取日志再停，② 取**异常起的一段**而不是尾部，
        ③ 能早判就早判。

        `_proc` 是什么，两个后端不一样，判据也必须分开：
        - local：`_proc` 就是 JVM 本体，它退出即失败。
        - container：`_proc` 是 `docker logs -f`，**不是** provider 本体。JVM 的生死只能问
          `docker inspect`，所以这里每秒查一次容器状态；日志泵自己退出只说明「容器已被移除」
          （`--rm` 下容器消失它才结束），那同样是终态。两者都用 1s 粒度而不是 0.2s：
          inspect 是一次真实的 API 往返，没必要每 200ms 打一次。
        """
        deadline = time.monotonic() + timeout
        next_state_check = 0.0
        while time.monotonic() < deadline:
            if self._ready.wait(0.2):
                return
            if self.backend == "local":
                if self._proc is not None and self._proc.poll() is not None:
                    self._fail("本机 JVM 已退出 exit=" + str(self._proc.returncode))
                continue
            if time.monotonic() >= next_state_check:
                next_state_check = time.monotonic() + 1.0
                state = self._container_state()
                if state.startswith("exited") or state.startswith("dead"):
                    self._fail("容器已退出 " + state)
                if not state and self._proc is not None and self._proc.poll() is not None:
                    self._fail("容器已不存在，且日志流已结束（多半是被 docker 清理或创建失败）")

        self._fail(str(timeout) + "s 内没就绪")

    def _fail(self, why: str) -> None:
        """统一的失败出口：**先取日志再停**（顺序错了就只剩 shutdown 噪音）。"""
        log = self._startup_log()
        self.stop()
        raise RuntimeError("Dubbo provider（" + self.backend + "）" + why +
                           "，且没等到 PROVIDER_READY：\n" + log)

    def _startup_log(self, *, window: int = 30) -> str:
        """**没被 shutdown 噪音污染**的启动日志。

        取「第一条像异常的行之后的 window 行」，取不到就给首 40 行 —— 启动失败的证据在
        **前面**，尾部永远是 DubboShutdownHook / Docker 清理输出（本机实测尾部 20 行
        全是 `has stopped` 这类 INFO，一条线索都没有）。
        """
        lines = self._lines
        marks = ("Exception", "Error:", "ERROR", "Caused by", "Unable to establish",
                 "UnsupportedClassVersion", "Cannot find", "ClassNotFoundException")
        for i, ln in enumerate(lines):
            if any(m in ln for m in marks):
                return "\n".join(lines[i:i + window])
        return "\n".join(lines[:40]) or "（一行日志都没读到 —— 容器/进程根本没起来或被杀）"

    def log_text(self) -> str:
        """已读到的 provider 日志（给「JDK 模块反射噪音不许淹没失败」那条测试用）。"""
        return "\n".join(self._lines)

    def stop(self) -> None:
        # 容器后端：**先 rm 再收尾日志流**。顺序反了的话 `docker logs -f` 会一直挂着
        # （它在容器活着时永不退出），terminate 也只是为了不等它自己反应过来。
        proc = self._proc
        self._proc = None
        if self.backend == "container" and self._container:
            _docker("rm", "-f", self._container, timeout=60)
            self._container = ""
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:  # pragma: no cover - 卡死的只能强杀
                proc.kill()
                proc.wait(timeout=10)


# ── 后端选择（整进程一次；探一遍要起 docker，不该每模块重来）────────────────
_BACKEND: tuple[str, str] | None = None


def _container_usable() -> str | None:
    """容器这条路能不能用；None = 能用，否则是不适用的原因。"""
    if shutil.which("docker") is None:
        return "docker CLI 不在 PATH"
    code, out = _docker("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}", timeout=25)
    if code != 0:
        return "docker 引擎不可达（Docker Desktop 没起或在重启？）：" + out.strip()[:150]
    # 引擎「半死不活」时 CLI 会退 0 但字段留空（本机 restart 期间实测 `docker info` 输出
    # `OK  ` —— 格式串打了、值全空），所以必须验值而不是只验退出码。
    if not out.strip():
        return "docker CLI 退 0 但读不到引擎信息（引擎正在启停，等它就绪后重跑）"
    if "linux" not in out:
        return "docker 引擎不是 linux 容器（" + out.strip()[:40] + "）"
    missing = _missing_spike_sources()
    if missing:
        return missing
    code, out = _docker("image", "inspect", IMAGE, "--format", "{{.Id}}", timeout=30)
    if code != 0:
        return ("本地没有镜像 " + IMAGE + "：`docker pull " + IMAGE + "`（约 287MB）；"
                + out.strip()[:110])
    try:
        _container_classpath()
    except RuntimeError as exc:
        return str(exc)
    return None


def _local_usable() -> str | None:
    if shutil.which("java") is None:
        return "需要 JDK 21+（`java -version` 找不到 java）"
    return _missing_spike_sources()


def _pick_backend() -> tuple[str, str]:
    """返回 (后端名, 两路都不行时的原因)。容器优先，其次本机 java。

    容器优先**不是**偏好问题：本机 Windows JVM 的 selector 自管道是坏的（模块 docstring
    里那段实测），provider 永远不 READY；同一个靶子在容器里正常。次要理由是**可复现**：
    镜像把 JRE 钉死了，宿主 java 是什么版本没人保证（本机就撞过宿主 JRE 偏低导致
    `UnsupportedClassVersionError`）。没有 Docker 的机器自动回退本机 java，那条路在 CI
    上仍是主路。

    `TP_DUBBO_BACKEND=local|container` 可强制指定（口径同 `TP_TEST_SCHEMA`：测试行为可用
    环境变量覆盖，但默认值必须自己站得住）。强制指定的那一路**不可用就直接 skip**，
    不悄悄换到另一路 —— 否则「我用 local 验过」这句话会变成不可信证词。
    """
    global _BACKEND
    if _BACKEND is not None:
        return _BACKEND
    forced = os.environ.get("TP_DUBBO_BACKEND", "").strip().lower()
    if forced in ("local", "container"):
        why = _container_usable() if forced == "container" else _local_usable()
        if why is None:
            _BACKEND = (forced, "")
        else:
            _BACKEND = ("", "TP_DUBBO_BACKEND=" + forced + " 指定了那一路，但它不可用（" + why + "）")
        return _BACKEND
    if forced:
        _BACKEND = ("", "TP_DUBBO_BACKEND 只认 local / container，收到 " + repr(forced))
        return _BACKEND
    why_container = _container_usable()
    if why_container is None:
        _BACKEND = ("container", "")
        return _BACKEND
    why_local = _local_usable()
    if why_local is None:
        _BACKEND = ("local", "")
        return _BACKEND
    _BACKEND = ("", "容器不可用（" + why_container + "）；本机 java 也不可用（" + why_local + "）")
    return _BACKEND


def skip_reason() -> str | None:
    """两路都不行才 skip（None = 能起）。"""
    backend, why = _pick_backend()
    return None if backend else why


def start_provider_or_skip() -> DubboProvider:
    """缺依赖就 skip（原因写清缺的是容器还是本机 java），否则起一个真 provider。

    刻意不做成「导入即注册的 fixture」：`from tests.dubbo_targets import dubbo_provider`
    会被 ruff 当成未使用导入，fixture 的可见性靠导入副作用也不直观。各测试文件自己写
    5 行 fixture 包一层，谁起的谁关。
    """
    reason = skip_reason()
    if reason is not None:
        pytest.skip(reason)
    backend, _ = _pick_backend()
    return DubboProvider(backend).start()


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
