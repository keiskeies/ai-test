"""环境「证书配置」的材料规范化与 SSLContext 构建（§7.5，环境高级配置补齐）。

两种输入形态：
- PEM：证书链 + 私钥（可选口令），分别来自 file_blob；
- PKCS12：.p12/.pfx + 口令，服务端解析成 PEM 再使用（对齐 MS 的 keystore 习惯）。

安全口径：
- 私钥只在执行期短暂落盘（mkstemp，POSIX 下 0600），`finally` 必删；
- 不写项目目录、不进日志、不进报告 request 快照；
- 解析失败一律抛 TlsMaterialError（调用方转 422 或步骤 error），绝不静默降级为「不校验证书」。
"""
from __future__ import annotations

import os
import ssl
import tempfile
from dataclasses import dataclass

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs12


class TlsMaterialError(ValueError):
    """证书/私钥/口令非法或不受支持。"""


@dataclass(frozen=True)
class TlsMaterial:
    """执行层真正需要的 PEM 材料；由 env_resolve 产出、可 model_dump 序列化。"""

    cert_pem: str
    key_pem: str
    ca_pem: str | None = None
    key_password: str | None = None


def _password_bytes(password: str | None) -> bytes | None:
    return password.encode("utf-8") if password else None


def _read_pem(data: bytes, label: str) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise TlsMaterialError(label + " 不是 UTF-8 文本（PEM 需为文本格式）") from exc


def _validate_pem_pair(cert_pem: str, key_pem: str, password: str | None) -> None:
    try:
        cert = x509.load_pem_x509_certificate(cert_pem.encode("utf-8"))
    except ValueError as exc:
        raise TlsMaterialError("客户端证书不是合法的 PEM 证书：" + str(exc)[:160]) from exc
    try:
        key = serialization.load_pem_private_key(
            key_pem.encode("utf-8"), password=_password_bytes(password)
        )
    except (ValueError, TypeError) as exc:
        raise TlsMaterialError(
            "私钥无法解析（口令错误或不是合法 PEM 私钥）：" + str(exc)[:160]
        ) from exc
    key_pub = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    cert_pub = cert.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    if key_pub != cert_pub:
        raise TlsMaterialError("客户端证书与私钥不匹配")


def _normalize_pkcs12(data: bytes, password: str | None) -> tuple[str, str]:
    try:
        key, cert, extras = pkcs12.load_key_and_certificates(data, _password_bytes(password))
    except (ValueError, TypeError) as exc:
        raise TlsMaterialError("PKCS12 无法解析（口令错误或文件损坏）：" + str(exc)[:160]) from exc
    if key is None or cert is None:
        raise TlsMaterialError("PKCS12 中缺少私钥或客户端证书")
    chain = [cert, *(extras or [])]
    cert_pem = "".join(c.public_bytes(serialization.Encoding.PEM).decode("utf-8") for c in chain)
    key_pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")
    return cert_pem, key_pem


def _validate_ca_pem(ca_pem: str) -> str:
    try:
        certs = x509.load_pem_x509_certificates(ca_pem.encode("utf-8"))
    except ValueError as exc:
        raise TlsMaterialError("CA 证书不是合法的 PEM：" + str(exc)[:160]) from exc
    if not certs:
        raise TlsMaterialError("CA 证书为空")
    return ca_pem


def normalize_tls_material(
    *,
    cert_pem: bytes | None = None,
    key_pem: bytes | None = None,
    pkcs12_bytes: bytes | None = None,
    ca_pem: bytes | None = None,
    password: str | None = None,
) -> TlsMaterial:
    """把 PEM / PKCS12 统一成 TlsMaterial；CA 可独立于客户端证书存在。"""
    if pkcs12_bytes:
        cert_text, key_text = _normalize_pkcs12(pkcs12_bytes, password)
        _validate_pem_pair(cert_text, key_text, None)
    elif cert_pem and key_pem:
        cert_text = _read_pem(cert_pem, "客户端证书")
        key_text = _read_pem(key_pem, "私钥")
        _validate_pem_pair(cert_text, key_text, password)
    elif cert_pem or key_pem:
        raise TlsMaterialError("客户端证书与私钥必须同时上传")
    else:
        cert_text = ""
        key_text = ""

    ca_text = None
    if ca_pem:
        ca_text = _validate_ca_pem(_read_pem(ca_pem, "CA 证书"))

    if not cert_text and not ca_text:
        raise TlsMaterialError("证书配置为空：至少需要客户端证书或自定义 CA")
    return TlsMaterial(cert_pem=cert_text, key_pem=key_text, ca_pem=ca_text,
                       key_password=password if cert_text else None)


def build_client_ssl_context(
    *,
    verify: bool = True,
    ca_pem: str | None = None,
    cert_pem: str | None = None,
    key_pem: str | None = None,
    key_password: str | None = None,
    http2: bool = False,
) -> ssl.SSLContext:
    """按环境证书配置构建 SSLContext；有客户端证书时做 mTLS。"""
    try:
        ctx = ssl.create_default_context(cadata=ca_pem) if ca_pem else ssl.create_default_context()
    except (ssl.SSLError, ValueError) as exc:
        raise TlsMaterialError("CA 证书无法载入 SSLContext：" + str(exc)[:160]) from exc
    ctx.check_hostname = verify
    ctx.verify_mode = ssl.CERT_REQUIRED if verify else ssl.CERT_NONE
    ctx.set_alpn_protocols(["h2", "http/1.1"] if http2 else ["http/1.1"])

    if cert_pem or key_pem:
        if not (cert_pem and key_pem):
            raise TlsMaterialError("客户端证书与私钥必须同时提供")
        cert_fd, cert_path = tempfile.mkstemp(prefix="tp-mtls-cert-", suffix=".pem")
        key_fd, key_path = tempfile.mkstemp(prefix="tp-mtls-key-", suffix=".pem")
        try:
            with os.fdopen(cert_fd, "w", encoding="utf-8") as fh:
                fh.write(cert_pem)
            with os.fdopen(key_fd, "w", encoding="utf-8") as fh:
                fh.write(key_pem)
            try:
                ctx.load_cert_chain(certfile=cert_path, keyfile=key_path,
                                    password=key_password or None)
            except (ssl.SSLError, OSError, ValueError) as exc:
                raise TlsMaterialError("客户端证书无法载入：" + str(exc)[:160]) from exc
        finally:
            for path in (cert_path, key_path):
                try:
                    os.unlink(path)
                except OSError:
                    pass
    return ctx
