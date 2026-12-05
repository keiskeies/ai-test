"""证书配置真实执行（D397）：自定义 CA + mTLS 回环，hosts 与证书共用一条 transport。"""
from __future__ import annotations

import asyncio
import datetime as dt
import ssl
from pathlib import Path

import httpcore
import httpx
import pytest
import pytest_asyncio
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from app.shared.hosts_transport import build_hosts_transport
from app.shared.tls_material import build_client_ssl_context


def _key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _cert(cn: str, key, issuer_cert, issuer_key, *, ca: bool = False):
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
    builder = (
        x509.CertificateBuilder().subject_name(subject)
        .issuer_name(issuer_cert.subject if issuer_cert else subject)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(dt.datetime.now(dt.UTC) - dt.timedelta(days=1))
        .not_valid_after(dt.datetime.now(dt.UTC) + dt.timedelta(days=2))
    )
    if ca:
        builder = builder.add_extension(x509.BasicConstraints(ca=True, path_length=0),
                                        critical=True)
    else:
        builder = builder.add_extension(
            x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
        builder = builder.add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH,
                                   ExtendedKeyUsageOID.CLIENT_AUTH]), critical=False)
    return builder.sign(issuer_key, hashes.SHA256())


def _pem_cert(cert) -> bytes:
    return cert.public_bytes(serialization.Encoding.PEM)


def _pem_key(key, password: bytes | None = None) -> bytes:
    algo = (serialization.BestAvailableEncryption(password) if password
            else serialization.NoEncryption())
    return key.private_bytes(serialization.Encoding.PEM,
                             serialization.PrivateFormat.PKCS8, algo)


async def _serve(port_out: dict, server_ctx: ssl.SSLContext):
    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            await reader.read(4096)
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n"
                         b"Connection: close\r\n\r\nok")
            await writer.drain()
        finally:
            writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0, ssl=server_ctx)
    port_out["port"] = server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    port_out["server"] = server
    return server


def _server_ctx(cert_pem: bytes, key_pem: bytes, ca_pem: bytes, *,
                require_client: bool, tmp: Path) -> ssl.SSLContext:
    cert_file = tmp / "server.crt"
    key_file = tmp / "server.key"
    cert_file.write_bytes(cert_pem)
    key_file.write_bytes(key_pem)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=str(cert_file), keyfile=str(key_file))
    ctx.load_verify_locations(cadata=ca_pem.decode())
    ctx.verify_mode = ssl.CERT_REQUIRED if require_client else ssl.CERT_NONE
    return ctx


@pytest.fixture
def pki():
    ca_key = _key()
    ca_cert = _cert("Test CA", ca_key, None, ca_key, ca=True)
    server_key = _key()
    server_cert = _cert("localhost", server_key, ca_cert, ca_key)
    client_key = _key()
    client_cert = _cert("client", client_key, ca_cert, ca_key)
    return {
        "ca_pem": _pem_cert(ca_cert),
        "server_cert": _pem_cert(server_cert), "server_key": _pem_key(server_key),
        "client_cert": _pem_cert(client_cert), "client_key": _pem_key(client_key),
    }


@pytest_asyncio.fixture
async def tls_server_factory(pki, tmp_path: Path):
    servers = []

    async def start(*, require_client: bool):
        out: dict = {}
        ctx = _server_ctx(pki["server_cert"], pki["server_key"], pki["ca_pem"],
                          require_client=require_client, tmp=tmp_path)
        await _serve(out, ctx)
        servers.append(out["server"])
        return out["port"]

    yield start
    for server in servers:
        server.close()
        await server.wait_closed()


def test_build_transport_needs_hosts_or_tls():
    assert build_hosts_transport(None) is None
    ctx = build_client_ssl_context(verify=False)
    assert build_hosts_transport(None, tls=ctx) is not None
    assert build_hosts_transport({"a": "1.2.3.4"}, tls=ctx) is not None


@pytest.mark.asyncio
async def test_custom_ca_trusted(pki, tls_server_factory):
    port = await tls_server_factory(require_client=False)
    client_ctx = build_client_ssl_context(verify=True, ca_pem=pki["ca_pem"].decode())
    transport = build_hosts_transport({"localhost": "127.0.0.1"}, tls=client_ctx)
    assert transport is not None
    try:
        async with httpx.AsyncClient(transport=transport, trust_env=False, timeout=5) as client:
            resp = await client.get("https://localhost:" + str(port) + "/")
            assert resp.status_code == 200 and resp.text == "ok"
    finally:
        await transport.aclose()


@pytest.mark.asyncio
async def test_mtls_with_client_cert(pki, tls_server_factory):
    port = await tls_server_factory(require_client=True)
    client_ctx = build_client_ssl_context(
        verify=True, ca_pem=pki["ca_pem"].decode(),
        cert_pem=pki["client_cert"].decode(), key_pem=pki["client_key"].decode())
    transport = build_hosts_transport({"localhost": "127.0.0.1"}, tls=client_ctx)
    assert transport is not None
    try:
        async with httpx.AsyncClient(transport=transport, trust_env=False, timeout=5) as client:
            resp = await client.get("https://localhost:" + str(port) + "/")
            assert resp.status_code == 200 and resp.text == "ok"
    finally:
        await transport.aclose()


@pytest.mark.asyncio
async def test_mtls_without_client_cert_fails(pki, tls_server_factory):
    port = await tls_server_factory(require_client=True)
    client_ctx = build_client_ssl_context(verify=True, ca_pem=pki["ca_pem"].decode())
    transport = build_hosts_transport({"localhost": "127.0.0.1"}, tls=client_ctx)
    assert transport is not None
    try:
        async with httpx.AsyncClient(transport=transport, trust_env=False, timeout=5) as client:
            with pytest.raises((httpx.HTTPError, httpcore.ReadError)):
                await client.get("https://localhost:" + str(port) + "/")
    finally:
        await transport.aclose()
