"""环境高级配置（§7.5）：证书 / 数据库 / TCP / 全局认证 / 全局断言提取 / 双超时。

全部住在 `environment.config` JSON 里，不新增列、不新增迁移。本模块负责四件事：

1. 读侧取值（缺省即旧行为，脏行跳过而不是 500）；
2. 写侧校验（422，口径与执行侧同源）；
3. 敏感字段加解密与脱敏（GET 永不回明文/密文，更新缺键=保留旧密文）；
4. 执行侧解析（解密明文、经 REGISTRY 取证书 blob、PKCS12→PEM），仅供 http=None 的 env_resolve。

分段的「未知键」一律 422（拼错不能静默吞掉）；顶层其余键继续放行，保持 config 自由 JSON 的向前兼容。
"""
from __future__ import annotations

import base64
import copy
from typing import Any

from app.core.errors import ApiError
from app.core.registry import REGISTRY
from app.core.security import dec_key, enc_key
from app.shared.assertions import assertion_config_problems, prune_rows
from app.shared.extract import EXTRACT_EXPR_TYPES, EXTRACT_SOURCES
from app.shared.tls_material import TlsMaterialError, normalize_tls_material

AUTH_TYPES: tuple[str, ...] = ("none", "basic", "bearer", "digest")
CERT_MODES: tuple[str, ...] = ("none", "pem", "pkcs12")
DB_TYPES: tuple[str, ...] = ("mysql", "postgresql", "sqlserver", "oracle")
DB_DEFAULT_PORTS: dict[str, int] = {
    "mysql": 3306, "postgresql": 5432, "sqlserver": 1433, "oracle": 1521,
}
DB_OPTION_KEYS: dict[str, set[str]] = {
    "mysql": {"charset"},
    "postgresql": {"sslmode"},
    "sqlserver": {"driver", "TrustServerCertificate"},
    "oracle": {"service_name"},
}
TCP_DEFAULTS: dict[str, Any] = {
    "classname": "TCPClientImpl",
    "re_use_connection": True,
    "nodelay": False,
    "close_connection": False,
}
# D400：WebSocket 环境段。只放「信任策略 + 建连超时」——认证走请求头，
# 不在环境里再存一份 token（同 HTTP：凭据只在 auth 段，头里写 ${token}）。
WS_DEFAULTS: dict[str, Any] = {
    "verify_tls": True,
    "open_timeout_ms": 5000,
}
MAX_DATABASES = 50
MAX_ENV_ASSERTIONS = 100
MAX_ENV_EXTRACTORS = 100
MAX_CERT_BYTES = 1024 * 1024
MAX_TIMEOUT_MS = 600000

_ASSERTION_KEYS = {"type", "path", "expected", "code", "timeout_ms", "enabled", "comparator"}
_EXTRACTOR_KEYS = {"var", "from", "expr", "expr_type"}  # D540：表达式类型三档
_DB_KEYS = {"id", "name", "type", "host", "port", "database", "username",
            "password", "password_enc", "connect_timeout_ms", "options"}
_TCP_KEYS = set(TCP_DEFAULTS)
_WS_KEYS = set(WS_DEFAULTS)
# D402：SSH 连接段。凭据三件套（口令/私钥/私钥口令）与 databases.password 同一套加密路径。
_SSH_CONN_KEYS = {"id", "name", "host", "port", "username", "password", "password_enc",
                  "private_key", "private_key_enc", "passphrase", "passphrase_enc",
                  "known_hosts", "known_hosts_path"}
_SSH_SECRETS = ("password", "private_key", "passphrase")
MAX_SSH_CONNECTIONS = 50
# D404/D405：MQTT / AMQP 连接段。凭据只有口令一件，与 databases.password 同一套加密路径；
# broker 地址与凭据都留在环境里，请求只写连接 id（同 SSH）。
_MQTT_CONN_KEYS = {"id", "name", "host", "port", "username", "password", "password_enc",
                   "tls", "tls_verify", "client_id", "keepalive_s"}
_AMQP_CONN_KEYS = {"id", "name", "host", "port", "vhost", "username", "password", "password_enc",
                   "tls", "tls_verify"}
_BROKER_SECRETS = ("password",)
MAX_BROKER_CONNECTIONS = 50
MQTT_DEFAULT_PORT = 1883
AMQP_DEFAULT_PORT = 5672
# D406：Dubbo 直连段。凭据只有 token 一件（Dubbo 的 TokenFilter 读 attachments.token）；
# 地址/分组/版本留在环境里，请求只写连接 id（同 SSH/MQTT/AMQP 口径）。
_DUBBO_CONN_KEYS = {"id", "name", "host", "port", "group", "version",
                    "token", "token_enc"}
_DUBBO_SECRETS = ("token",)
DUBBO_DEFAULT_PORT = 20880
_TIMEOUT_KEYS = {"connect_ms", "response_ms"}
_AUTH_KEYS = {"type", "config"}
_AUTH_CONFIG_KEYS = {"username", "password", "password_enc", "token", "token_enc"}
_CERT_KEYS = {"mode", "client_cert_blob_id", "client_key_blob_id", "pkcs12_blob_id",
              "ca_blob_id", "password", "password_enc"}


def _v(config: dict | None, key: str) -> Any:
    return (config or {}).get(key)


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _bad(message: str) -> ApiError:
    return ApiError("validation_error", message, 422)


def _unknown_keys(obj: dict, allowed: set[str], label: str) -> None:
    extra = sorted(set(obj) - allowed)
    if extra:
        raise _bad(label + " 不支持的字段：" + "、".join(extra))


def _positive_int(value: Any, label: str, *, maximum: int = MAX_TIMEOUT_MS) -> int:
    if not _is_int(value):
        raise _bad(label + " 必须是整数")
    if value < 1 or value > maximum:
        raise _bad(label + " 必须在 1.." + str(maximum) + " 之间")
    return int(value)


# ══════════ 读侧取值（脏行跳过，缺省即旧行为） ══════════
def timeouts_config(config: dict | None) -> dict[str, int]:
    raw = _v(config, "timeouts")
    if not isinstance(raw, dict):
        return {}
    out: dict[str, int] = {}
    for key in ("connect_ms", "response_ms"):
        val = raw.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and 0 < val <= MAX_TIMEOUT_MS:
            out[key] = val
    return out


def auth_config(config: dict | None) -> dict[str, Any]:
    raw = _v(config, "auth")
    return copy.deepcopy(raw) if isinstance(raw, dict) else {}


def assertions_config(config: dict | None) -> list[dict[str, Any]]:
    raw = _v(config, "assertions")
    if not isinstance(raw, list):
        return []
    return [copy.deepcopy(row) for row in raw if isinstance(row, dict)]


def extractors_config(config: dict | None) -> list[dict[str, Any]]:
    raw = _v(config, "extractors")
    if not isinstance(raw, list):
        return []
    return [copy.deepcopy(row) for row in raw if isinstance(row, dict)]


def certificate_config(config: dict | None) -> dict[str, Any]:
    raw = _v(config, "certificate")
    return copy.deepcopy(raw) if isinstance(raw, dict) else {}


def databases_config(config: dict | None) -> list[dict[str, Any]]:
    raw = _v(config, "databases")
    if not isinstance(raw, list):
        return []
    return [copy.deepcopy(row) for row in raw if isinstance(row, dict)]


def tcp_config(config: dict | None) -> dict[str, Any]:
    raw = _v(config, "tcp")
    if not isinstance(raw, dict):
        return {}
    out = dict(TCP_DEFAULTS)
    for key, default in TCP_DEFAULTS.items():
        val = raw.get(key)
        if isinstance(default, bool):
            out[key] = val if isinstance(val, bool) else default
        elif isinstance(val, str) and val.strip():
            out[key] = val.strip()
    return out


def ssh_config(config: dict | None) -> dict[str, Any]:
    """环境 `ssh` 段读侧：只回 connections（密文原样，解密在 resolve_ssh）。"""
    raw = _v(config, "ssh")
    if not isinstance(raw, dict):
        return {"connections": []}
    rows = raw.get("connections")
    if not isinstance(rows, list):
        return {"connections": []}
    return {"connections": [copy.deepcopy(r) for r in rows if isinstance(r, dict)]}


def _conns_config(config: dict | None, segment: str) -> dict[str, Any]:
    """连接段读侧（ssh/mqtt/amqp 同形）：只回 connections（密文原样，解密在 resolve_*）。"""
    raw = _v(config, segment)
    if not isinstance(raw, dict):
        return {"connections": []}
    rows = raw.get("connections")
    if not isinstance(rows, list):
        return {"connections": []}
    return {"connections": [copy.deepcopy(r) for r in rows if isinstance(r, dict)]}


def mqtt_config(config: dict | None) -> dict[str, Any]:
    return _conns_config(config, "mqtt")


def amqp_config(config: dict | None) -> dict[str, Any]:
    return _conns_config(config, "amqp")


def dubbo_config(config: dict | None) -> dict[str, Any]:
    return _conns_config(config, "dubbo")


def ws_config(config: dict | None) -> dict[str, Any]:
    """环境 `ws` 段读侧：脏值跳过、缺省即旧行为（verify_tls=True / 5000ms）。"""
    raw = _v(config, "ws")
    if not isinstance(raw, dict):
        return {}
    out = dict(WS_DEFAULTS)
    verify = raw.get("verify_tls")
    if isinstance(verify, bool):
        out["verify_tls"] = verify
    open_ms = raw.get("open_timeout_ms")
    # isinstance 而不是 _is_int：后者返回 bool（非 TypeGuard），mypy 不会据此收窄 Any|None
    if isinstance(open_ms, int) and not isinstance(open_ms, bool) \
            and 0 < open_ms <= MAX_TIMEOUT_MS:
        out["open_timeout_ms"] = open_ms
    return out


# ══════════ 脱敏（GET / 列表 / 复制 / 审计快照） ══════════
def sanitize_config(config: dict | None) -> dict[str, Any] | None:
    """删掉所有密文与明文，只留 `*_set` 布尔；其它键原样保留。"""
    if config is None:
        return None
    if not isinstance(config, dict):
        return {}
    out = copy.deepcopy(config)
    auth = out.get("auth")
    if isinstance(auth, dict):
        cfg = auth.get("config")
        if isinstance(cfg, dict):
            had_pwd = isinstance(cfg.pop("password_enc", None), str)
            had_token = isinstance(cfg.pop("token_enc", None), str)
            cfg.pop("password", None)
            cfg.pop("token", None)
            cfg["password_set"] = had_pwd
            cfg["token_set"] = had_token
    dbs = out.get("databases")
    if isinstance(dbs, list):
        for row in dbs:
            if isinstance(row, dict):
                row["password_set"] = isinstance(row.pop("password_enc", None), str)
                row.pop("password", None)
    cert = out.get("certificate")
    if isinstance(cert, dict):
        cert["password_set"] = isinstance(cert.pop("password_enc", None), str)
        cert.pop("password", None)
    # 四个连接段同规矩：密文一律换成「已设置」布尔，明文键即使混进来也删掉。
    for segment, secrets in (("ssh", _SSH_SECRETS), ("mqtt", _BROKER_SECRETS),
                             ("amqp", _BROKER_SECRETS), ("dubbo", _DUBBO_SECRETS)):
        block = out.get(segment)
        if not isinstance(block, dict):
            continue
        for row in block.get("connections") or []:
            if isinstance(row, dict):
                for name in secrets:
                    row[name + "_set"] = isinstance(row.pop(name + "_enc", None), str)
                    row.pop(name, None)
    return out


# ══════════ 写侧封装（加密 + 保留旧密文） ══════════
def _reject_enc(value: Any, label: str) -> None:
    if isinstance(value, dict) and ("password_enc" in value or "token_enc" in value):
        raise _bad(label + " 不允许提交 *_enc 字段；请改传 password/token 明文，由服务端加密")


def _seal_auth(new: Any, old: Any) -> Any:
    if new is None:
        return None
    if not isinstance(new, dict):
        return new
    auth = copy.deepcopy(new)
    auth.pop("password_set", None)
    auth.pop("token_set", None)
    cfg = auth.get("config")
    if cfg is None:
        cfg = {}
    if not isinstance(cfg, dict):
        return auth
    _reject_enc(cfg, "auth.config")
    old_cfg = ((old or {}).get("config") if isinstance(old, dict) else {}) or {}
    old_cfg = old_cfg if isinstance(old_cfg, dict) else {}
    old_type = old.get("type") if isinstance(old, dict) else None
    auth_type = auth.get("type")
    sealed: dict[str, Any] = {}
    if "username" in cfg:
        sealed["username"] = cfg["username"]
    if auth_type in ("basic", "digest"):
        if "password" in cfg:
            pwd = cfg.get("password")
            if not isinstance(pwd, str):
                raise _bad("auth.config.password 必须是字符串")
            if pwd:
                sealed["password_enc"] = enc_key(pwd)
        elif old_type == auth_type and isinstance(old_cfg.get("password_enc"), str):
            sealed["password_enc"] = old_cfg["password_enc"]
    elif auth_type == "bearer":
        if "token" in cfg:
            token = cfg.get("token")
            if not isinstance(token, str):
                raise _bad("auth.config.token 必须是字符串")
            if token:
                sealed["token_enc"] = enc_key(token)
        elif old_type == "bearer" and isinstance(old_cfg.get("token_enc"), str):
            sealed["token_enc"] = old_cfg["token_enc"]
    auth["config"] = sealed
    return auth


def _seal_databases(new: Any, old: Any) -> Any:
    if new is None:
        return None
    if not isinstance(new, list):
        return new
    old_by_id = {
        row.get("id"): row for row in (old or [])
        if isinstance(row, dict) and isinstance(row.get("id"), str)
    }
    out: list[Any] = []
    for row in new:
        if not isinstance(row, dict):
            out.append(row)
            continue
        db = copy.deepcopy(row)
        db.pop("password_set", None)
        _reject_enc(db, "databases")
        if "password" in db:
            pwd = db.pop("password")
            if not isinstance(pwd, str):
                raise _bad("databases.password 必须是字符串")
            if pwd:
                db["password_enc"] = enc_key(pwd)
        else:
            prev = old_by_id.get(db.get("id"))
            if isinstance(prev, dict) and isinstance(prev.get("password_enc"), str):
                db["password_enc"] = prev["password_enc"]
        out.append(db)
    return out


def _seal_conns(new: Any, old: Any, *, label: str, secrets: tuple[str, ...]) -> Any:
    """连接段写侧（ssh/mqtt/amqp 共用）：逐个凭据字段加密，没传的沿用旧密文。

    三处连接表的语义完全一致（按 id 对齐、留空保留、点清除发空串），差别只有
    「哪几个键是凭据」。抽成一份，避免第三个协议再抄一遍同样的 30 行。
    """
    if new is None:
        return None
    if not isinstance(new, dict):
        return new
    out = copy.deepcopy(new)
    rows = out.get("connections")
    if not isinstance(rows, list):
        return out
    old_by_id = {
        row.get("id"): row for row in ((old or {}).get("connections") or [])
        if isinstance(row, dict) and isinstance(row.get("id"), str)
    }
    sealed: list[Any] = []
    for row in rows:
        if not isinstance(row, dict):
            sealed.append(row)
            continue
        conn = copy.deepcopy(row)
        for name in secrets:
            conn.pop(name + "_set", None)
        _reject_enc(conn, label + ".connections")
        prev = old_by_id.get(conn.get("id"))
        for name in secrets:
            key = name + "_enc"
            if name in conn:
                plain = conn.pop(name)
                if not isinstance(plain, str):
                    raise _bad(label + ".connections." + name + " 必须是字符串")
                if plain:
                    conn[key] = enc_key(plain)
            elif isinstance(prev, dict) and isinstance(prev.get(key), str):
                conn[key] = prev[key]
        sealed.append(conn)
    out["connections"] = sealed
    return out


def _seal_ssh(new: Any, old: Any) -> Any:
    """ssh 段写侧：三个凭据字段各自加密；没传的沿用旧密文（同 databases 口径）。"""
    return _seal_conns(new, old, label="ssh", secrets=_SSH_SECRETS)


def _seal_certificate(new: Any, old: Any) -> Any:
    if new is None:
        return None
    if not isinstance(new, dict):
        return new
    cert = copy.deepcopy(new)
    cert.pop("password_set", None)
    if "password_enc" in cert:
        raise _bad("certificate 不允许提交 password_enc；请改传 password 明文，由服务端加密")
    if cert.get("mode", "none") == "none":
        return {"mode": "none"}
    if "password" in cert:
        pwd = cert.pop("password")
        if not isinstance(pwd, str):
            raise _bad("certificate.password 必须是字符串")
        if pwd:
            cert["password_enc"] = enc_key(pwd)
    elif isinstance(old, dict) and isinstance(old.get("password_enc"), str):
        cert["password_enc"] = old["password_enc"]
    return cert


def seal_config(new: dict | None, old: dict | None) -> dict | None:
    """写入口统一封装：脱敏键剥掉、明文加密、缺省密码沿用旧密文。"""
    if new is None:
        return None
    if not isinstance(new, dict):
        raise _bad("config 必须是对象")
    out = copy.deepcopy(new)
    if "auth" in out:
        out["auth"] = _seal_auth(out.get("auth"), (old or {}).get("auth"))
    if "databases" in out:
        out["databases"] = _seal_databases(out.get("databases"), (old or {}).get("databases"))
    if "certificate" in out:
        out["certificate"] = _seal_certificate(
            out.get("certificate"), (old or {}).get("certificate"))
    if "ssh" in out:
        out["ssh"] = _seal_ssh(out.get("ssh"), (old or {}).get("ssh"))
    if "mqtt" in out:
        out["mqtt"] = _seal_conns(out.get("mqtt"), (old or {}).get("mqtt"),
                                  label="mqtt", secrets=_BROKER_SECRETS)
    if "amqp" in out:
        out["amqp"] = _seal_conns(out.get("amqp"), (old or {}).get("amqp"),
                                  label="amqp", secrets=_BROKER_SECRETS)
    if "dubbo" in out:
        out["dubbo"] = _seal_conns(out.get("dubbo"), (old or {}).get("dubbo"),
                                   label="dubbo", secrets=_DUBBO_SECRETS)
    if isinstance(out.get("assertions"), list):
        out["assertions"] = prune_rows([r for r in out["assertions"] if isinstance(r, dict)])
    if isinstance(out.get("extractors"), list):
        out["extractors"] = prune_rows([r for r in out["extractors"] if isinstance(r, dict)])
    return out


# ══════════ 写侧校验（422） ══════════
def _validate_timeouts(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("timeouts 必须是对象")
    _unknown_keys(raw, _TIMEOUT_KEYS, "timeouts")
    for key in _TIMEOUT_KEYS:
        if key in raw:
            _positive_int(raw[key], "timeouts." + key)


def _validate_auth(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("auth 必须是对象")
    _unknown_keys(raw, _AUTH_KEYS, "auth")
    auth_type = raw.get("type", "none")
    if auth_type not in AUTH_TYPES:
        raise _bad("auth.type 不支持：" + repr(auth_type))
    cfg = raw.get("config")
    if cfg is None:
        cfg = {}
    if not isinstance(cfg, dict):
        raise _bad("auth.config 必须是对象")
    _unknown_keys(cfg, _AUTH_CONFIG_KEYS, "auth.config")
    if auth_type == "none":
        if cfg:
            raise _bad("auth.type=none 时 config 必须为空")
        return
    username = cfg.get("username")
    if not isinstance(username, str) or not username.strip():
        raise _bad("auth.type=" + str(auth_type) + " 缺 username")
    if auth_type in ("basic", "digest"):
        if not isinstance(cfg.get("password_enc"), str) or not cfg["password_enc"]:
            raise _bad("auth.type=" + str(auth_type) + " 缺 password")
    if auth_type == "bearer":
        if not isinstance(cfg.get("token_enc"), str) or not cfg["token_enc"]:
            raise _bad("auth.type=bearer 缺 token")


def _validate_assertions(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, list):
        raise _bad("assertions 必须是数组")
    if len(raw) > MAX_ENV_ASSERTIONS:
        raise _bad("assertions 最多 " + str(MAX_ENV_ASSERTIONS) + " 条")
    problems = assertion_config_problems(raw)
    if problems:
        raise _bad(problems[0])
    for i, row in enumerate(raw):
        if not isinstance(row, dict):
            continue
        _unknown_keys(row, _ASSERTION_KEYS, "assertions[" + str(i) + "]")


def _validate_extractors(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, list):
        raise _bad("extractors 必须是数组")
    if len(raw) > MAX_ENV_EXTRACTORS:
        raise _bad("extractors 最多 " + str(MAX_ENV_EXTRACTORS) + " 条")
    for i, row in enumerate(raw):
        if not isinstance(row, dict):
            raise _bad("extractors[" + str(i) + "] 必须是对象")
        _unknown_keys(row, _EXTRACTOR_KEYS, "extractors[" + str(i) + "]")
        var = row.get("var")
        if not isinstance(var, str) or not var.strip():
            raise _bad("extractors[" + str(i) + "].var 不能为空")
        src = row.get("from", "last_response")
        if src not in EXTRACT_SOURCES:
            raise _bad("extractors[" + str(i) + "].from 不支持：" + repr(src))
        if src != "status" and (not isinstance(row.get("expr"), str) or not row["expr"].strip()):
            raise _bad("extractors[" + str(i) + "].expr 不能为空")
        # D540：expr_type 缺省/空 = jsonpath（老行同形）；给了就必须是三档之一。
        # 只在 last_response 时生效，header/status 给了也不报错（与 extract_value 的读法一致）。
        expr_type = row.get("expr_type")
        if expr_type not in (None, "") and expr_type not in EXTRACT_EXPR_TYPES:
            raise _bad("extractors[" + str(i) + "].expr_type 不支持：" + repr(expr_type))


def _validate_certificate(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("certificate 必须是对象")
    _unknown_keys(raw, _CERT_KEYS, "certificate")
    mode = raw.get("mode", "none")
    if mode not in CERT_MODES:
        raise _bad("certificate.mode 不支持：" + repr(mode))
    if mode == "none":
        return
    def _blob_id(key: str, required: bool) -> None:
        val = raw.get(key)
        if val is None and not required:
            return
        if not isinstance(val, str) or not val.strip():
            raise _bad("certificate." + key + " 不能为空")
    if mode == "pem":
        _blob_id("client_cert_blob_id", True)
        _blob_id("client_key_blob_id", True)
    else:
        _blob_id("pkcs12_blob_id", True)
    _blob_id("ca_blob_id", False)


def _validate_databases(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, list):
        raise _bad("databases 必须是数组")
    if len(raw) > MAX_DATABASES:
        raise _bad("databases 最多 " + str(MAX_DATABASES) + " 条")
    seen: set[str] = set()
    for i, row in enumerate(raw):
        label = "databases[" + str(i) + "]"
        if not isinstance(row, dict):
            raise _bad(label + " 必须是对象")
        _unknown_keys(row, _DB_KEYS, label)
        db_id = row.get("id")
        if not isinstance(db_id, str) or not db_id.strip():
            raise _bad(label + ".id 不能为空")
        if db_id in seen:
            raise _bad("databases.id 重复：" + db_id)
        seen.add(db_id)
        db_type = row.get("type")
        if db_type not in DB_TYPES:
            raise _bad(label + ".type 不支持：" + repr(db_type))
        for key in ("name", "host", "database", "username"):
            val = row.get(key)
            if not isinstance(val, str) or not val.strip():
                raise _bad(label + "." + key + " 不能为空")
        port = row.get("port")
        if port is not None:
            if not _is_int(port) or not 1 <= port <= 65535:
                raise _bad(label + ".port 必须在 1..65535 之间")
        ct = row.get("connect_timeout_ms")
        if ct is not None:
            _positive_int(ct, label + ".connect_timeout_ms")
        options = row.get("options", {})
        if not isinstance(options, dict):
            raise _bad(label + ".options 必须是对象")
        allowed = DB_OPTION_KEYS[str(db_type)]
        unknown = sorted(set(options) - allowed)
        if unknown:
            raise _bad(label + ".options 不支持：" + "、".join(unknown))


def _validate_tcp(raw: Any) -> None:
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("tcp 必须是对象")
    _unknown_keys(raw, _TCP_KEYS, "tcp")
    if "classname" in raw and not isinstance(raw["classname"], str):
        raise _bad("tcp.classname 必须是字符串")
    for key in ("re_use_connection", "nodelay", "close_connection"):
        if key in raw and not isinstance(raw[key], bool):
            raise _bad("tcp." + key + " 必须是布尔值")


def _validate_ws(raw: Any) -> None:
    """ws 段：两个键都弱校验——写错键名当场 422，写错类型也当场 422。"""
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("ws 必须是对象")
    _unknown_keys(raw, _WS_KEYS, "ws")
    if "verify_tls" in raw and not isinstance(raw["verify_tls"], bool):
        raise _bad("ws.verify_tls 必须是布尔值")
    if "open_timeout_ms" in raw:
        _positive_int(raw["open_timeout_ms"], "ws.open_timeout_ms")


def _validate_ssh(raw: Any) -> None:
    """ssh 段：对象且只含 connections；每条连接必填 id/host/username，凭据至少一种。"""
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad("ssh 必须是对象（connections 数组）")
    _unknown_keys(raw, {"connections"}, "ssh")
    rows = raw.get("connections")
    if rows is None:
        return
    if not isinstance(rows, list):
        raise _bad("ssh.connections 必须是数组")
    if len(rows) > MAX_SSH_CONNECTIONS:
        raise _bad("ssh.connections 最多 " + str(MAX_SSH_CONNECTIONS) + " 条")
    seen: set[str] = set()
    for i, row in enumerate(rows):
        label = "ssh.connections[" + str(i) + "]"
        if not isinstance(row, dict):
            raise _bad(label + " 必须是对象")
        _unknown_keys(row, _SSH_CONN_KEYS, label)
        conn_id = row.get("id")
        if not isinstance(conn_id, str) or not conn_id.strip():
            raise _bad(label + ".id 不能为空")
        if conn_id in seen:
            raise _bad("ssh.connections.id 重复：" + conn_id)
        seen.add(conn_id)
        for key in ("host", "username"):
            val = row.get(key)
            if not isinstance(val, str) or not val.strip():
                raise _bad(label + "." + key + " 不能为空")
        if "name" in row and not isinstance(row["name"], str):
            raise _bad(label + ".name 必须是字符串")
        port = row.get("port", 22)
        if port is not None and (not _is_int(port) or not 1 <= port <= 65535):
            raise _bad(label + ".port 必须在 1..65535 之间")
        policy = row.get("known_hosts", "strict")
        if policy not in ("strict", "ignore"):
            raise _bad(label + ".known_hosts 只支持 strict / ignore，收到 " + repr(policy))
        if "known_hosts_path" in row and not isinstance(row["known_hosts_path"], str):
            raise _bad(label + ".known_hosts_path 必须是字符串")
        for key in _SSH_SECRETS:
            if key in row and not isinstance(row[key], str):
                raise _bad(label + "." + key + " 必须是字符串")
        has_pwd = isinstance(row.get("password_enc"), str) and row["password_enc"]
        has_key = isinstance(row.get("private_key_enc"), str) and row["private_key_enc"]
        if not has_pwd and not has_key:
            raise _bad(label + " 既没有口令也没有私钥：至少配一种认证方式")


def _validate_broker_conns(raw: Any, *, label: str, allowed: set[str],
                           default_port: int) -> None:
    """MQTT / AMQP 连接段校验：id/host 必填、id 唯一、端口与布尔/字符串类型逐项判。"""
    if raw is None:
        return
    if not isinstance(raw, dict):
        raise _bad(label + " 必须是对象（connections 数组）")
    _unknown_keys(raw, {"connections"}, label)
    rows = raw.get("connections")
    if rows is None:
        return
    if not isinstance(rows, list):
        raise _bad(label + ".connections 必须是数组")
    if len(rows) > MAX_BROKER_CONNECTIONS:
        raise _bad(label + ".connections 最多 " + str(MAX_BROKER_CONNECTIONS) + " 条")
    seen: set[str] = set()
    for i, row in enumerate(rows):
        where = label + ".connections[" + str(i) + "]"
        if not isinstance(row, dict):
            raise _bad(where + " 必须是对象")
        _unknown_keys(row, allowed, where)
        conn_id = row.get("id")
        if not isinstance(conn_id, str) or not conn_id.strip():
            raise _bad(where + ".id 不能为空")
        if conn_id in seen:
            raise _bad(label + ".connections.id 重复：" + conn_id)
        seen.add(conn_id)
        host = row.get("host")
        if not isinstance(host, str) or not host.strip():
            raise _bad(where + ".host 不能为空")
        if "name" in row and not isinstance(row["name"], str):
            raise _bad(where + ".name 必须是字符串")
        port = row.get("port", default_port)
        if port is not None and (not _is_int(port) or not 1 <= port <= 65535):
            raise _bad(where + ".port 必须在 1..65535 之间")
        for key in ("username", "password", "client_id", "vhost"):
            if key in row and not isinstance(row[key], str):
                raise _bad(where + "." + key + " 必须是字符串")
        for key in ("tls", "tls_verify"):
            if key in row and not isinstance(row[key], bool):
                raise _bad(where + "." + key + " 必须是布尔值")
        if "keepalive_s" in row:
            _positive_int(row["keepalive_s"], where + ".keepalive_s", maximum=3600)


def _validate_mqtt(raw: Any) -> None:
    _validate_broker_conns(raw, label="mqtt", allowed=_MQTT_CONN_KEYS,
                           default_port=MQTT_DEFAULT_PORT)


def _validate_amqp(raw: Any) -> None:
    _validate_broker_conns(raw, label="amqp", allowed=_AMQP_CONN_KEYS,
                           default_port=AMQP_DEFAULT_PORT)


def _validate_dubbo(raw: Any) -> None:
    """Dubbo 连接段：复用 broker 那套（id/host 必填、id 唯一、端口范围），再补自己的键。"""
    _validate_broker_conns(raw, label="dubbo", allowed=_DUBBO_CONN_KEYS,
                           default_port=DUBBO_DEFAULT_PORT)
    if not isinstance(raw, dict):
        return
    for i, row in enumerate(raw.get("connections") or []):
        if not isinstance(row, dict):
            continue
        where = "dubbo.connections[" + str(i) + "]"
        for key in ("group", "version", "token"):
            if key in row and not isinstance(row[key], str):
                raise _bad(where + "." + key + " 必须是字符串")


def validate_config(config: dict | None) -> None:
    """新增段的入库校验（旧段校验仍由 services._validate_config 负责）。"""
    if config is None:
        return
    if not isinstance(config, dict):
        raise _bad("config 必须是对象")
    _validate_timeouts(config.get("timeouts"))
    _validate_auth(config.get("auth"))
    _validate_assertions(config.get("assertions"))
    _validate_extractors(config.get("extractors"))
    _validate_certificate(config.get("certificate"))
    _validate_databases(config.get("databases"))
    _validate_tcp(config.get("tcp"))
    _validate_ws(config.get("ws"))
    _validate_ssh(config.get("ssh"))
    _validate_mqtt(config.get("mqtt"))
    _validate_amqp(config.get("amqp"))
    _validate_dubbo(config.get("dubbo"))


# ══════════ 引用校验（证书 blob 归属/大小/可解析） ══════════
async def _registry_call(name: str, payload: dict, ctx) -> Any:
    spec = REGISTRY.get(name)
    if spec is None:
        raise ApiError("internal_error", name + " 未注册（服务尚未初始化完成）", 500)
    return await spec.handler(spec.model.model_validate(payload), ctx)


def _cert_blob_ids(cert: dict) -> list[str]:
    mode = cert.get("mode", "none")
    ids: list[str] = []
    if mode == "pem":
        ids.extend([cert["client_cert_blob_id"], cert["client_key_blob_id"]])
    if mode == "pkcs12":
        ids.append(cert["pkcs12_blob_id"])
    if isinstance(cert.get("ca_blob_id"), str) and cert["ca_blob_id"].strip():
        ids.append(cert["ca_blob_id"])
    return ids


async def validate_config_refs(ctx, project_id: str, config: dict | None) -> None:
    """证书 blob 必须属于本项目、存在、≤1MB；并当场试解析一次（口令错立即 422）。"""
    cert = certificate_config(config)
    mode = cert.get("mode", "none")
    if mode not in ("pem", "pkcs12"):
        return
    contents: dict[str, bytes] = {}
    for blob_id in _cert_blob_ids(cert):
        meta = await _registry_call("file_blob_meta",
                                    {"project_id": project_id, "blob_id": blob_id}, ctx)
        if int(meta.size) > MAX_CERT_BYTES:
            raise _bad("证书文件不能超过 1MB：" + str(meta.size) + " bytes")
        out = await _registry_call("file_blob_resolve",
                                   {"project_id": project_id, "blob_id": blob_id}, ctx)
        try:
            contents[blob_id] = base64.b64decode(out.content_b64)
        except (ValueError, TypeError) as exc:
            raise _bad("证书文件内容读取失败：" + str(exc)[:120]) from exc
    password = None
    enc = cert.get("password_enc")
    if isinstance(enc, str) and enc:
        password = dec_key(enc)
    try:
        normalize_tls_material(
            cert_pem=contents.get(cert.get("client_cert_blob_id", "")) if mode == "pem" else None,
            key_pem=contents.get(cert.get("client_key_blob_id", "")) if mode == "pem" else None,
            pkcs12_bytes=contents.get(cert.get("pkcs12_blob_id", "")) if mode == "pkcs12" else None,
            ca_pem=contents.get(cert.get("ca_blob_id", "")),
            password=password,
        )
    except TlsMaterialError as exc:
        raise _bad(str(exc)) from exc


# ══════════ 执行侧解析（仅 env_resolve，http=None 内部服务） ══════════
def resolve_auth(auth: dict | None) -> dict[str, Any]:
    if not isinstance(auth, dict) or auth.get("type") in (None, "none"):
        return {}
    cfg = auth.get("config")
    if not isinstance(cfg, dict):
        cfg = {}
    out: dict[str, Any] = {"type": auth.get("type"), "config": {}}
    if isinstance(cfg.get("username"), str):
        out["config"]["username"] = cfg["username"]
    for plain, enc in (("password", "password_enc"), ("token", "token_enc")):
        val = cfg.get(enc)
        if isinstance(val, str) and val:
            out["config"][plain] = dec_key(val)
    return out


def resolve_databases(databases: list[dict] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for row in databases or []:
        if not isinstance(row, dict):
            continue
        db = copy.deepcopy(row)
        enc = db.pop("password_enc", None)
        db.pop("password_set", None)
        db["password"] = dec_key(enc) if isinstance(enc, str) and enc else ""
        db.setdefault("port", DB_DEFAULT_PORTS.get(str(db.get("type")), None))
        out.append(db)
    return out


def resolve_ssh(ssh: dict | None) -> dict[str, Any]:
    """执行侧解密：三件套密文 → 明文（只进执行链路，绝不回 HTTP 出参）。"""
    rows = []
    for row in ((ssh or {}).get("connections") or []):
        if not isinstance(row, dict):
            continue
        conn = {k: v for k, v in row.items()
                if k in {"id", "name", "host", "port", "username", "known_hosts", "known_hosts_path"}}
        for name in _SSH_SECRETS:
            enc = row.get(name + "_enc")
            if isinstance(enc, str) and enc:
                conn[name] = dec_key(enc)
        rows.append(conn)
    return {"connections": rows}


def _resolve_brokers(block: dict | None, default_port: int) -> dict[str, Any]:
    """MQTT / AMQP 执行侧解密：口令密文 → 明文（只进执行链路，绝不回 HTTP 出参）。"""
    rows = []
    for row in ((block or {}).get("connections") or []):
        if not isinstance(row, dict):
            continue
        conn = {k: v for k, v in row.items()
                if not k.endswith("_enc") and not k.endswith("_set")}
        enc = row.get("password_enc")
        if isinstance(enc, str) and enc:
            conn["password"] = dec_key(enc)
        if not isinstance(conn.get("port"), int) or isinstance(conn.get("port"), bool):
            conn["port"] = default_port
        rows.append(conn)
    return {"connections": rows}


def resolve_mqtt(mqtt: dict | None) -> dict[str, Any]:
    return _resolve_brokers(mqtt, MQTT_DEFAULT_PORT)


def resolve_amqp(amqp: dict | None) -> dict[str, Any]:
    return _resolve_brokers(amqp, AMQP_DEFAULT_PORT)


def resolve_dubbo(dubbo: dict | None) -> dict[str, Any]:
    """Dubbo 执行侧解密：token 密文 → 明文（只进执行链路，绝不回 HTTP 出参）。"""
    rows = []
    for row in ((dubbo or {}).get("connections") or []):
        if not isinstance(row, dict):
            continue
        conn = {k: v for k, v in row.items()
                if not k.endswith("_enc") and not k.endswith("_set")}
        enc = row.get("token_enc")
        if isinstance(enc, str) and enc:
            conn["token"] = dec_key(enc)
        if not isinstance(conn.get("port"), int) or isinstance(conn.get("port"), bool):
            conn["port"] = DUBBO_DEFAULT_PORT
        rows.append(conn)
    return {"connections": rows}


async def resolve_certificate(ctx, project_id: str, certificate: dict | None) -> dict[str, Any]:
    cert = certificate or {}
    mode = cert.get("mode", "none")
    if mode not in ("pem", "pkcs12"):
        return {}

    async def blob_bytes(blob_id: str) -> bytes | None:
        if not isinstance(blob_id, str) or not blob_id.strip():
            return None
        out = await _registry_call("file_blob_resolve",
                                   {"project_id": project_id, "blob_id": blob_id}, ctx)
        return base64.b64decode(out.content_b64)

    password = None
    enc = cert.get("password_enc")
    if isinstance(enc, str) and enc:
        password = dec_key(enc)
    try:
        material = normalize_tls_material(
            cert_pem=await blob_bytes(cert.get("client_cert_blob_id", "")),
            key_pem=await blob_bytes(cert.get("client_key_blob_id", "")),
            pkcs12_bytes=await blob_bytes(cert.get("pkcs12_blob_id", "")),
            ca_pem=await blob_bytes(cert.get("ca_blob_id", "")),
            password=password,
        )
    except TlsMaterialError as exc:
        raise ApiError("validation_error", str(exc), 422) from exc
    return {
        "cert_pem": material.cert_pem,
        "key_pem": material.key_pem,
        "ca_pem": material.ca_pem,
        "key_password": material.key_password,
    }
