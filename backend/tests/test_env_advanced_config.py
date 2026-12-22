"""环境高级配置（D397）：双超时 / 全局认证 / 全局断言提取 / 证书 / 数据库 / TCP。

钉住的事实：
- 新段缺省 = 旧行为；写坏形状 422；未知键 422。
- GET 永不回明文/密文，只回 `*_set`；env_resolve 才解密。
- 证书 blob 必须属于本项目；PEM/PKCS12 在保存时就试解析（口令错立即 422）。
- 环境复制保留密文，副本仍能解析出同一口令。
"""
from __future__ import annotations

import datetime as dt

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from app.core.registry import REGISTRY
from app.core.service import ServiceCtx

BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _env(client, h, pid: str, name: str, config: dict | None):
    return await client.post(BASE + "/envs", headers=h,
                             json={"project_id": pid, "name": name, "config": config})


async def _upload(client, h, pid: str, filename: str, data: bytes) -> str:
    r = await client.post(BASE + "/files/blobs", headers=h,
                          data={"project_id": pid},
                          files={"file": (filename, data, "application/octet-stream")})
    assert r.status_code == 200, r.text
    return r.json()["blob"]["id"]


async def _resolve(client, h, session, pid: str, eid: str):
    """直调 env_resolve，身份**照库读**：`me["is_system_admin"]` + resolver 解析出的权限集。

    原先这里手写 `perms={"*"}`（管理员快路径的那份返回值）——看着能跑，但成员真实权限集
    （PROJECT_ADMIN = `["*", "-system:*"]`）永远不被读，权限维覆盖面是 0；D372 的门 ② 因此
    判红。改成走 `resolve_project_perms` 与 HTTP 运行时 `_build_ctx` 同源，顺带让「环境解析
    对普通成员也该可用」这件事真的经过一次解析器。
    """
    from app.core.service import resolve_project_perms

    me = (await client.get(BASE + "/auth/me", headers=h)).json()
    perms = await resolve_project_perms(session, me["id"], me["is_system_admin"], pid)
    assert perms is not None, "发起人应当看得见这个项目（否则 env_resolve 拿到的就是 None 权限）"
    ctx = ServiceCtx(entry="http", user_id=me["id"], user_name="tester",
                     is_system_admin=me["is_system_admin"], perms=set(perms), db=session)
    spec = REGISTRY.get("env_resolve")
    assert spec is not None
    return await spec.handler(spec.model.model_validate({"project_id": pid, "env_id": eid}), ctx)


def _pem_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "env.client")])
    cert = (
        x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(dt.datetime.now(dt.UTC) - dt.timedelta(days=1))
        .not_valid_after(dt.datetime.now(dt.UTC) + dt.timedelta(days=2))
        .sign(key, hashes.SHA256())
    )
    return (cert.public_bytes(serialization.Encoding.PEM),
            key.private_bytes(serialization.Encoding.PEM,
                              serialization.PrivateFormat.PKCS8,
                              serialization.NoEncryption()))


def _p12(password: bytes):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "env.p12")])
    cert = (
        x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
        .public_key(key.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(dt.datetime.now(dt.UTC) - dt.timedelta(days=1))
        .not_valid_after(dt.datetime.now(dt.UTC) + dt.timedelta(days=2))
        .sign(key, hashes.SHA256())
    )
    return pkcs12.serialize_key_and_certificates(
        name=b"env", key=key, cert=cert, cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(password),
    )


async def test_timeouts_tcp_roundtrip(client, make_user, session):
    _, h = await make_user("adv1")
    pid = await _project(client, h, "advproj1")
    r = await _env(client, h, pid, "高级环境", {
        "timeouts": {"connect_ms": 5000, "response_ms": 60000},
        "tcp": {"nodelay": True},
    })
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    cfg = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()["items"][0]["config"]
    assert cfg["timeouts"] == {"connect_ms": 5000, "response_ms": 60000}
    assert cfg["tcp"]["nodelay"] is True
    out = await _resolve(client, h, session, pid, eid)
    assert out.timeouts == {"connect_ms": 5000, "response_ms": 60000}
    assert out.tcp["classname"] == "TCPClientImpl"
    assert out.tcp["re_use_connection"] is True


async def test_timeout_bounds_422(client, make_user):
    _, h = await make_user("adv2")
    pid = await _project(client, h, "advproj2")
    for bad in ({"connect_ms": 0}, {"response_ms": 700000}, {"unknown": 1}):
        r = await _env(client, h, pid, "坏超时", {"timeouts": bad})
        assert r.status_code == 422, (bad, r.text)


async def test_auth_masking_resolve_and_keep(client, make_user, session):
    _, h = await make_user("adv3")
    pid = await _project(client, h, "advproj3")
    r = await _env(client, h, pid, "认证环境", {
        "auth": {"type": "digest", "config": {"username": "svc", "password": "s3cret"}},
    })
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    body = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    cfg = body["items"][0]["config"]
    assert cfg["auth"]["config"]["password_set"] is True
    assert "password" not in cfg["auth"]["config"]
    assert "password_enc" not in cfg["auth"]["config"]
    assert "s3cret" not in str(body)

    out = await _resolve(client, h, session, pid, eid)
    assert out.auth == {"type": "digest", "config": {"username": "svc", "password": "s3cret"}}

    # 前端把脱敏后的 config 原样回传：缺 password 键 = 保留旧密文。
    r2 = await client.patch(BASE + "/envs/" + eid, headers=h, json={"project_id": pid, "config": cfg})
    assert r2.status_code == 200, r2.text
    out2 = await _resolve(client, h, session, pid, eid)
    assert out2.auth["config"]["password"] == "s3cret"

    # 切换为 none 才允许清空口令。
    r3 = await client.patch(BASE + "/envs/" + eid, headers=h,
                            json={"project_id": pid, "config": {"auth": {"type": "none", "config": {}}}})
    assert r3.status_code == 200, r3.text
    assert (await _resolve(client, h, session, pid, eid)).auth == {}


async def test_auth_requires_secret(client, make_user):
    _, h = await make_user("adv4")
    pid = await _project(client, h, "advproj4")
    r = await _env(client, h, pid, "缺口令", {"auth": {"type": "basic", "config": {"username": "u"}}})
    assert r.status_code == 422
    r2 = await _env(client, h, pid, "缺 token", {"auth": {"type": "bearer", "config": {"username": "u"}}})
    assert r2.status_code == 422


async def test_databases_masking_resolve_and_update(client, make_user, session):
    _, h = await make_user("adv5")
    pid = await _project(client, h, "advproj5")
    cfg = {"databases": [
        {"id": "db_mysql", "name": "订单库", "type": "mysql", "host": "127.0.0.1",
         "port": 3306, "database": "orders", "username": "reader", "password": "mysqlpwd"},
        {"id": "db_pg", "name": "报表库", "type": "postgresql", "host": "127.0.0.1",
         "port": 5432, "database": "report", "username": "pg", "password": "pgpwd"},
    ]}
    r = await _env(client, h, pid, "数据库环境", cfg)
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    body = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    got = body["items"][0]["config"]["databases"]
    assert [d["password_set"] for d in got] == [True, True]
    assert "mysqlpwd" not in str(body) and "password_enc" not in str(body)

    out = await _resolve(client, h, session, pid, eid)
    assert {d["id"]: d["password"] for d in out.databases} == {
        "db_mysql": "mysqlpwd", "db_pg": "pgpwd",
    }

    # 原样回传（password_set）+ 只改 pg 的口令 + 删掉 mysql。
    update = {"databases": [
        {**{k: v for k, v in got[1].items() if k != "password_set"},
         "password": "newpg"},
    ]}
    r2 = await client.patch(BASE + "/envs/" + eid, headers=h,
                            json={"project_id": pid, "config": update})
    assert r2.status_code == 200, r2.text
    out2 = await _resolve(client, h, session, pid, eid)
    assert out2.databases[0]["id"] == "db_pg"
    assert out2.databases[0]["password"] == "newpg"


async def test_database_validation_422(client, make_user):
    _, h = await make_user("adv6")
    pid = await _project(client, h, "advproj6")
    base = {"id": "db1", "name": "库", "type": "mysql", "host": "h",
            "database": "d", "username": "u"}
    cases = [
        [base, {**base}],
        [{**base, "id": "db2", "type": "db2"}],
        [{**base, "id": "db3", "port": 70000}],
        [{**base, "id": "db4", "options": {"bad": 1}}],
        [{**base, "id": "db5", "host": " "}],
    ]
    for i, dbs in enumerate(cases):
        r = await _env(client, h, pid, "坏库" + str(i), {"databases": dbs})
        assert r.status_code == 422, (i, r.text)


async def test_assertions_extractors_roundtrip(client, make_user, session):
    _, h = await make_user("adv7")
    pid = await _project(client, h, "advproj7")
    cfg = {
        "assertions": [{"type": "status_code", "expected": 200},
                       {"type": "body_contains", "expected": "ok", "enabled": False}],
        "extractors": [{"var": "trace", "from": "header", "expr": "x-trace-id"}],
    }
    r = await _env(client, h, pid, "断言环境", cfg)
    assert r.status_code == 201, r.text
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert [a["type"] for a in out.assertions] == ["status_code", "body_contains"]
    assert out.extractors[0]["var"] == "trace"

    bad_assert = await _env(client, h, pid, "坏断言", {"assertions": [{"type": "nope"}]})
    assert bad_assert.status_code == 422
    bad_extract = await _env(client, h, pid, "坏提取", {"extractors": [{"var": "x", "from": "nope"}]})
    assert bad_extract.status_code == 422


async def test_env_assertion_comparator_roundtrip_and_422(client, make_user, session):
    """D539：环境全局断言的 comparator 是白名单里的新键——能存能读回，词表外 422。"""
    _, h = await make_user("adv7c")
    pid = await _project(client, h, "advproj7c")
    cmp_row = {"type": "json_path_equals", "path": "$.data.id", "expected": "42", "comparator": "gt"}
    r = await _env(client, h, pid, "比较符环境", {"assertions": [cmp_row]})
    assert r.status_code == 201, r.text
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert out.assertions[0]["comparator"] == "gt"
    for bad in ("nope", "", 5):
        bad_r = await _env(client, h, pid, "坏比较符", {
            "assertions": [{**cmp_row, "comparator": bad}]})
        assert bad_r.status_code == 422, (bad, bad_r.text)


async def test_env_extractor_expr_type_roundtrip_and_422(client, make_user, session):
    """D540：环境全局提取器的 expr_type 三档白名单——能存能读回，词表外 422。"""
    _, h = await make_user("adv7e")
    pid = await _project(client, h, "advproj7e")
    rows = [{"var": "tk", "expr": "token=(\\w+)", "expr_type": "regex"},
            {"var": "id", "expr": "//order/@id", "expr_type": "xpath"},
            {"var": "plain", "expr": "$.data.id"}]
    r = await _env(client, h, pid, "表达式类型环境", {"extractors": rows})
    assert r.status_code == 201, r.text
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert [e.get("expr_type") for e in out.extractors] == ["regex", "xpath", None]
    assert "expr_type" not in out.extractors[2], "缺省 jsonpath 不落新键，老行同形"
    for bad in ("yaml", "JSONPath", 5):
        bad_r = await _env(client, h, pid, "坏表达式类型", {
            "extractors": [{"var": "tk", "expr": "$.x", "expr_type": bad}]})
        assert bad_r.status_code == 422, (bad, bad_r.text)


async def test_tcp_validation_422(client, make_user):
    _, h = await make_user("adv8")
    pid = await _project(client, h, "advproj8")
    for bad in ({"nodelay": "yes"}, {"unknown": True}, {"classname": 1}):
        r = await _env(client, h, pid, "坏TCP", {"tcp": bad})
        assert r.status_code == 422, (bad, r.text)


async def test_pem_certificate_roundtrip_and_cross_project(client, make_user, session):
    _, h = await make_user("adv9")
    pid = await _project(client, h, "advproj9")
    pid2 = await _project(client, h, "advproj9b")
    cert_pem, key_pem = _pem_pair()
    cert_id = await _upload(client, h, pid, "client.crt", cert_pem)
    key_id = await _upload(client, h, pid, "client.key", key_pem)
    cfg = {"certificate": {"mode": "pem", "client_cert_blob_id": cert_id,
                           "client_key_blob_id": key_id}}
    r = await _env(client, h, pid, "证书环境", cfg)
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    got = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()["items"][0]["config"]
    assert got["certificate"]["client_cert_blob_id"] == cert_id
    assert got["certificate"]["password_set"] is False

    out = await _resolve(client, h, session, pid, eid)
    assert "BEGIN CERTIFICATE" in out.certificate["cert_pem"]
    assert "BEGIN PRIVATE KEY" in out.certificate["key_pem"]

    cross = await _env(client, h, pid2, "越权证书", cfg)
    assert cross.status_code == 404, cross.text


async def test_pkcs12_password_validation(client, make_user, session):
    _, h = await make_user("adv10")
    pid = await _project(client, h, "advproj10")
    blob_id = await _upload(client, h, pid, "client.p12", _p12(b"p12pass"))
    ok = await _env(client, h, pid, "P12", {"certificate": {
        "mode": "pkcs12", "pkcs12_blob_id": blob_id, "password": "p12pass"}})
    assert ok.status_code == 201, ok.text
    out = await _resolve(client, h, session, pid, ok.json()["id"])
    assert "BEGIN PRIVATE KEY" in out.certificate["key_pem"]

    bad = await _env(client, h, pid, "P12坏口令", {"certificate": {
        "mode": "pkcs12", "pkcs12_blob_id": blob_id, "password": "wrong"}})
    assert bad.status_code == 422


async def test_env_copy_keeps_secrets(client, make_user, session):
    _, h = await make_user("adv11")
    pid = await _project(client, h, "advproj11")
    r = await _env(client, h, pid, "源环境", {
        "auth": {"type": "bearer", "config": {"username": "u", "token": "tok"}},
    })
    assert r.status_code == 201, r.text
    cp = await client.post(BASE + "/envs/" + r.json()["id"] + "/copy",
                           headers=h, json={"project_id": pid})
    assert cp.status_code == 201, cp.text
    out = await _resolve(client, h, session, pid, cp.json()["id"])
    assert out.auth["config"]["token"] == "tok"
