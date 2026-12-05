"""TLS 材料规范化单测：PEM/PKCS12/CA/错误口令/mTLS 上下文与临时文件清理（D397）。"""
from __future__ import annotations

import datetime as dt
import ssl
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from app.shared.tls_material import (
    TlsMaterialError,
    build_client_ssl_context,
    normalize_tls_material,
)


def _cert_and_key(passphrase: bytes | None = None):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "client.test")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(dt.datetime.now(dt.UTC) - dt.timedelta(days=1))
        .not_valid_after(dt.datetime.now(dt.UTC) + dt.timedelta(days=2))
        .sign(key, hashes.SHA256())
    )
    algo = (
        serialization.BestAvailableEncryption(passphrase)
        if passphrase
        else serialization.NoEncryption()
    )
    key_pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, algo
    )
    return key, cert, cert.public_bytes(serialization.Encoding.PEM), key_pem


def test_normalize_pem_pair_ok():
    _, _, cert_pem, key_pem = _cert_and_key()
    out = normalize_tls_material(cert_pem=cert_pem, key_pem=key_pem)
    assert "BEGIN CERTIFICATE" in out.cert_pem
    assert "BEGIN PRIVATE KEY" in out.key_pem
    assert out.ca_pem is None


def test_normalize_pem_with_passphrase():
    _, _, cert_pem, key_pem = _cert_and_key(b"secret")
    out = normalize_tls_material(cert_pem=cert_pem, key_pem=key_pem, password="secret")
    assert out.key_password == "secret"


def test_normalize_pem_bad_passphrase():
    _, _, cert_pem, key_pem = _cert_and_key(b"secret")
    with pytest.raises(TlsMaterialError, match="私钥无法解析"):
        normalize_tls_material(cert_pem=cert_pem, key_pem=key_pem, password="wrong")


def test_normalize_pem_mismatched_key():
    _, _, cert_pem, _ = _cert_and_key()
    _, _, _, other_key = _cert_and_key()
    with pytest.raises(TlsMaterialError, match="不匹配"):
        normalize_tls_material(cert_pem=cert_pem, key_pem=other_key)


def test_normalize_requires_both_cert_and_key():
    _, _, cert_pem, _ = _cert_and_key()
    with pytest.raises(TlsMaterialError, match="必须同时上传"):
        normalize_tls_material(cert_pem=cert_pem)


def test_normalize_pkcs12_ok():
    key, cert, _, _ = _cert_and_key()
    p12 = pkcs12.serialize_key_and_certificates(
        name=b"client",
        key=key,
        cert=cert,
        cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(b"p12pass"),
    )
    out = normalize_tls_material(pkcs12_bytes=p12, password="p12pass")
    assert "BEGIN CERTIFICATE" in out.cert_pem
    assert "BEGIN PRIVATE KEY" in out.key_pem


def test_normalize_pkcs12_wrong_password():
    key, cert, _, _ = _cert_and_key()
    p12 = pkcs12.serialize_key_and_certificates(
        name=b"client",
        key=key,
        cert=cert,
        cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(b"p12pass"),
    )
    with pytest.raises(TlsMaterialError, match="PKCS12 无法解析"):
        normalize_tls_material(pkcs12_bytes=p12, password="wrong")


def test_normalize_ca_only():
    _, cert, _, _ = _cert_and_key()
    ca_pem = cert.public_bytes(serialization.Encoding.PEM)
    out = normalize_tls_material(ca_pem=ca_pem)
    assert out.ca_pem is not None and "BEGIN CERTIFICATE" in out.ca_pem
    assert out.cert_pem == ""


def test_normalize_empty_raises():
    with pytest.raises(TlsMaterialError, match="至少需要客户端证书或自定义 CA"):
        normalize_tls_material()


def test_build_context_without_client_cert():
    ctx = build_client_ssl_context(verify=False, http2=True)
    assert isinstance(ctx, ssl.SSLContext)
    assert ctx.verify_mode == ssl.CERT_NONE
    assert not ctx.check_hostname


def test_build_context_with_client_cert_cleans_temp_files(monkeypatch, tmp_path: Path):
    _, _, cert_pem, key_pem = _cert_and_key()
    seen: list[str] = []
    real_mkstemp = __import__("tempfile").mkstemp

    def spy(prefix=None, suffix=None, dir=None):
        fd, path = real_mkstemp(prefix=prefix, suffix=suffix, dir=str(tmp_path))
        seen.append(path)
        return fd, path

    monkeypatch.setattr("app.shared.tls_material.tempfile.mkstemp", spy)
    build_client_ssl_context(
        verify=True,
        cert_pem=cert_pem.decode(),
        key_pem=key_pem.decode(),
        http2=False,
    )
    assert len(seen) == 2
    assert all(not Path(p).exists() for p in seen)


def test_build_context_rejects_half_pair():
    with pytest.raises(TlsMaterialError, match="必须同时提供"):
        build_client_ssl_context(cert_pem="x", key_pem=None)
