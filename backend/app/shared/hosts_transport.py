"""环境 hosts 域名→IP 绑定的传输层（§7.5，D358，对齐 MeterSphere 的 hosts 配置）。

为什么要有这一层：MeterSphere 的 hosts 是「URL/Host 不动、只换**解析目标**并保住 Host 头」，
与本仓既有的 `domains`（按模块重写 base URL，见 shared/env_domains.py）**不等价**——后者会改
发出去的地址本身。联调里常用的「把内网域名指到本机/某台机器、但请求头仍写域名」这个语义，
domains 表达不出来。

机制（活证明彩排在 tests，本模块只承载已证可行的那套）：httpx 0.28 / httpcore 1.0.9 没有
resolver 钩子，唯一能「连接目标换成 IP、Host/SNI 保持域名」的落点是 httpcore 网络后端的
`connect_tcp(host, port)`。这里包一层 `AsyncNetworkBackend`：connect_tcp 的 host 命中 hosts
表就换 (ip, port)，其余原样委托给 AnyIOBackend。Host 头与 TLS SNI 都在 httpcore 上层按 URL
的 origin 算、不经这个函数的参数，所以换成 IP 连、证书与 Host 仍是原域名。

不动执行核：本模块产出的 transport 从 `run_api(transport=...)` 那个既有接缝喂进去（
api_test/services.py、scenario/engine/runner.py 各在「调用方没自带 transport」时才建），
`app/modules/execution/core.py` 一字不改。默认路径（hosts 为空 / 调用方自带 transport）行为
逐字不变。
"""
from __future__ import annotations

import ssl
from collections.abc import Iterable, Mapping

import httpcore
import httpx
from httpcore._backends.anyio import AnyIOBackend
from httpcore._backends.base import AsyncNetworkBackend, AsyncNetworkStream


class _RedirectBackend(AsyncNetworkBackend):
    """包 AnyIOBackend：connect_tcp 的 host 命中 hosts 表就换 (ip, port)，其余原样委托。"""

    def __init__(self, inner: AsyncNetworkBackend, hosts: Mapping[str, str]) -> None:
        self._inner = inner
        self._hosts = hosts

    async def connect_tcp(self, host, port, timeout=None, local_address=None,
                          socket_options=None) -> AsyncNetworkStream:
        ip, p = self._split(self._hosts.get(host), host, port)
        return await self._inner.connect_tcp(ip, p, timeout=timeout,
                                              local_address=local_address,
                                              socket_options=socket_options)

    async def connect_unix_socket(self, path, timeout=None, socket_options=None) -> AsyncNetworkStream:
        return await self._inner.connect_unix_socket(path, timeout=timeout,
                                                     socket_options=socket_options)

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)

    @staticmethod
    def _split(val: str | None, host: str, port: int) -> tuple[str, int]:
        """`hosts` 值形如 `10.0.0.5` 或 `10.0.0.5:8080`：IP 必取，端口缺省沿用 URL 原端口。

        端口可省是 hosts 的真实语义（一条绑定只换解析目标，不改目标端口）；写端口才覆盖。
        """
        if val is None:
            return host, port
        if ":" in val:
            ip, port_s = val.rsplit(":", 1)
            return ip, int(port_s)
        return val, port


class HostsTransport(httpx.AsyncBaseTransport):
    """httpx 侧承载：池用 _RedirectBackend。verify/http2 由调用方按环境 HTTP 配置传进来，
    与执行核里 `run_api` 自建 client 时的默认口径一致（旧环境 verify=True、http2=False）。
    环境证书配置（mTLS / 自定义 CA）以现成 SSLContext 传入 `tls`；给了 tls 就以它为准。"""

    def __init__(self, hosts: Mapping[str, str], *,
                 verify: ssl.SSLContext | str | bool = True,
                 http2: bool = False,
                 tls: ssl.SSLContext | None = None) -> None:
        from httpx._config import create_ssl_context
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=tls if tls is not None else create_ssl_context(verify=verify, trust_env=False),
            http1=True,
            http2=http2,
            network_backend=_RedirectBackend(AnyIOBackend(), hosts),
        )

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        u = request.url
        # 剥掉 httpx 已按 URL 算好的 host / content-length / transfer-encoding：host 与 SNI
        # 交由 httpcore 按下面的 URL origin 重算（这样 Host 头保持原域名、只换连接目标），
        # content-length 由 httpcore 按 body 重算。
        headers: Iterable[tuple[bytes, bytes]] = [
            (k, v) for k, v in request.headers.raw
            if k.lower() not in (b"host", b"content-length", b"transfer-encoding")
        ]
        hc_resp = await self._pool.request(
            request.method,
            httpcore.URL(scheme=u.scheme, host=u.host, port=u.port, target=u.raw_path),
            headers=list(headers),
            content=request.content,
        )
        await hc_resp.aread()
        await hc_resp.aclose()
        return httpx.Response(
            status_code=hc_resp.status,
            headers=[(k, v) for k, v in hc_resp.headers],
            stream=httpx._content.ByteStream(hc_resp.content),
            request=request,
        )

    async def aclose(self) -> None:
        await self._pool.aclose()


def build_hosts_transport(hosts: Mapping[str, str] | None, *,
                          verify: bool = True, http2: bool = False,
                          tls: ssl.SSLContext | None = None) -> httpx.AsyncBaseTransport | None:
    """无有效 hosts 且无 tls 时返回 None——调用方沿用既有 transport，行为逐字不变。
    空白域名键的条目在这里丢掉（与读侧 hosts_config 同口径），剩下为空 ⇒ 无绑定；
    但环境配了证书时仍要建 transport（否则 mTLS/自定义 CA 无处生效）。"""
    clean = {k: str(v) for k, v in (hosts or {}).items() if str(k).strip()}
    if not clean and tls is None:
        return None
    return HostsTransport(clean, verify=verify, http2=http2, tls=tls)
