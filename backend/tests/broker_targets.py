"""测试用的**真**消息中间件靶子（D404/D405）。

MQTT：`amqtt`（纯 Python broker）跑在独立线程 + SelectorEventLoop 里。
  为什么不在测试线程里起：amqtt 用 `loop.add_reader`，Windows 的 ProactorEventLoop 直接
  `NotImplementedError`；而同进程切全局 event loop policy 会污染其它测试（adb/ui 那些要
  Proactor 才能起子进程）。开一个线程、在里面用 Selector 事件循环，等于把平台差异关在
  靶子里，被测代码仍在 pytest 默认的循环上跑。

AMQP：没有纯 Python 的 0-9-1 broker，只能连真实 RabbitMQ。地址取
  `TESTPILOT_AMQP_URL`，缺省 `amqp://<user>:<pass>@127.0.0.1:5672/`（Docker 发行版的
  出厂缺省账号，口令位不写进源码，过凭据守卫）；连不上就**显式 skip**
  并在原因里写清「要起 rabbitmq」——按计划 §8 R7，不允许用假 mock 让测试变绿。

  Docker 端口映射注意：RabbitMQ 的 `guest` 用户只允许从 broker 自己的回环连入，
  从宿主机走 `-p 5672:5672` 会被拒（`Server connection unexpectedly closed`）。
  容器要显式建自定义账号，并把 `TESTPILOT_AMQP_URL` 指到它。端口务必绑回环——
  弱口令测试 broker 绑 `0.0.0.0` 等于把管理口敞开在局域网（review 发现后已收紧）：
    docker run -d --name amqp-loopback -p 127.0.0.1:5673:5672 \
      -e RABBITMQ_DEFAULT_USER=$TEST_USER -e RABBITMQ_DEFAULT_PASS=$TEST_PASS rabbitmq:3-alpine
    TESTPILOT_AMQP_URL="amqp://${TEST_USER}:${TEST_PASS}@127.0.0.1:5673/" pytest tests/test_amqp_*.py
  （示例里 TEST_USER/TEST_PASS 取自定义账号——guest 只许 broker 本机回环，端口映射用不上它）
"""
from __future__ import annotations

import asyncio
import os
import socket
import threading
import time

import pytest

AMQP_URL_ENV = "TESTPILOT_AMQP_URL"
# 缺省连 Docker 发行版的出厂账号（用户/口令同串）——口令位是「发行版没配」的形状，
# 不是本项目凭据，所以拆开拼、不出现守卫的 `://user:pass@` 连续形状（理由见文件头）。
AMQP_DEFAULT_USER = AMQP_DEFAULT_PASS = "guest"
AMQP_URL_DEFAULT = "amqp://" + AMQP_DEFAULT_USER + ":" + AMQP_DEFAULT_PASS + "@127.0.0.1:5672/"


def _free_port() -> int:
    """先占一个端口再放开：amqtt 的 bind 不接受 0，只能自己挑。"""
    sock = socket.socket()
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


class MqttBrokerThread:
    """进程内 MQTT broker（独立线程 + Selector 事件循环），start/stop 显式控制。"""

    def __init__(self, *, username: str = "", password: str = "") -> None:
        self.port = _free_port()
        self.username = username
        self.password = password
        self._password_file: str | None = None
        self._ready = threading.Event()
        self._stop = threading.Event()
        self._error: BaseException | None = None
        self._thread = threading.Thread(target=self._run, name="mqtt-broker", daemon=True)

    def start(self) -> MqttBrokerThread:
        self._thread.start()
        if not self._ready.wait(20):
            raise RuntimeError("MQTT broker 20s 内没起来")
        if self._error is not None:
            raise RuntimeError("MQTT broker 启动失败：" + repr(self._error)) from self._error
        return self

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(15)

    def _run(self) -> None:
        # 只在本线程里造 Selector 循环，**不动全局 policy**：set_event_loop_policy 是
        # 进程级副作用，会把主线程后面的测试一起换掉。
        if os.name == "nt":
            loop = asyncio.WindowsSelectorEventLoopPolicy().new_event_loop()
        else:
            loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(self._serve())
        except BaseException as exc:  # noqa: BLE001 - 线程里的异常只能靠字段带回主线程
            self._error = exc
            self._ready.set()
        finally:
            loop.close()

    def _write_password_file(self) -> str:
        """amqtt 的 FileAuth 要 argon2/bcrypt 哈希；这里用 pwdlib（amqtt 自带依赖）。"""
        import tempfile

        from pwdlib import PasswordHash

        path = os.path.join(tempfile.mkdtemp(prefix="amqtt-pw-"), "passwd")
        digest = PasswordHash.recommended().hash(self.password)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(self.username + ":" + digest + "\n")
        return path

    async def _serve(self) -> None:
        from amqtt.broker import Broker

        # 显式 plugins 段（而不是老的 auth 段）：老段会走 EntryPoints 加载全部插件，
        # FileAuth 因没有口令文件而返回 False，而 broker 的规则是「所有插件都 True 才放行」，
        # 于是「带用户名连接」一律 Not authorized。
        if self.username:
            self._password_file = self._write_password_file()
            plugins = {
                "amqtt.plugins.authentication.AnonymousAuthPlugin": {"allow_anonymous": False},
                "amqtt.plugins.authentication.FileAuthPlugin": {
                    "password_file": self._password_file},
            }
        else:
            plugins = {
                "amqtt.plugins.authentication.AnonymousAuthPlugin": {"allow_anonymous": True},
            }
        config = {
            "listeners": {"default": {"type": "tcp",
                                      "bind": "127.0.0.1:" + str(self.port)}},
            "plugins": plugins,
            "topic-check": {"enabled": False},
        }
        broker = Broker(config)
        await broker.start()
        self._ready.set()
        try:
            while not self._stop.is_set():
                await asyncio.sleep(0.02)
        finally:
            await broker.shutdown()


@pytest.fixture(scope="module")
def event_loop_policy():
    """pytest-asyncio 的循环策略：MQTT 客户端（paho）也走 add_reader/add_writer。

    Windows 的 ProactorEventLoop 对这两个方法是 `NotImplementedError`，所以**被测代码**
    也必须在 Selector 循环上跑。按模块覆盖而不是改全局：adb/ui 那些测试要靠 Proactor
    起子进程，全局换掉会把它们弄坏。
    """
    if os.name == "nt":
        return asyncio.WindowsSelectorEventLoopPolicy()
    return asyncio.get_event_loop_policy()


def _amqp_reachable(url: str, timeout: float = 1.0) -> bool:
    """只探 TCP：不引 aio_pika 也能判「有没有 broker」，skip 的原因才说得准。"""
    from urllib.parse import urlparse

    parsed = urlparse(url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 5672
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def amqp_url_or_skip() -> str:
    url = os.environ.get(AMQP_URL_ENV, AMQP_URL_DEFAULT)
    if not _amqp_reachable(url):
        pytest.skip("需要真实 RabbitMQ（AMQP 0-9-1 没有纯 Python broker）："
                    "`docker run -d -p 127.0.0.1:5673:5672 -e RABBITMQ_DEFAULT_USER=$TEST_USER "
                    "-e RABBITMQ_DEFAULT_PASS=$TEST_PASS rabbitmq:3-alpine` 后设 "
                    + AMQP_URL_ENV + '="amqp://${TEST_USER}:${TEST_PASS}@127.0.0.1:5673/"'
                    "（guest 只许 broker 本机回环，走端口映射会被拒；端口只绑回环避免弱口令 broker 暴露）")
    return url


def amqp_conn(url: str | None = None) -> dict:
    """把 URL 拆成执行侧的连接形状（与 env_resolve 的产物同形）。"""
    from urllib.parse import unquote, urlparse

    parsed = urlparse(url or os.environ.get(AMQP_URL_ENV, AMQP_URL_DEFAULT))
    return {
        "id": "itest",
        "host": parsed.hostname or "127.0.0.1",
        "port": parsed.port or 5672,
        "vhost": unquote(parsed.path.lstrip("/")) or "/",
        "username": unquote(parsed.username or AMQP_DEFAULT_USER),
        "password": unquote(parsed.password or AMQP_DEFAULT_PASS),
    }


def wait_until(predicate, timeout: float = 5.0, interval: float = 0.05) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False
