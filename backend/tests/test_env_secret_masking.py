"""环境敏感字段口径（D397）：GET 脱敏、更新保留旧密文、空串清除、拒绝客户端 *_enc。"""
from __future__ import annotations

import pytest

from app.core.errors import ApiError
from app.modules.env.advanced_config import sanitize_config, seal_config

BASE = "/api/v1"


def _secret_config() -> dict:
    return {
        "auth": {"type": "basic", "config": {"username": "svc", "password_enc": "enc-pwd"}},
        "databases": [{
            "id": "db1", "name": "库", "type": "mysql", "host": "h", "port": 3306,
            "database": "d", "username": "u", "password_enc": "enc-db",
        }],
        "certificate": {"mode": "none", "password_enc": "enc-cert"},
    }


def test_sanitize_strips_every_secret():
    out = sanitize_config(_secret_config())
    text = str(out)
    assert "enc-pwd" not in text and "enc-db" not in text and "enc-cert" not in text
    assert out["auth"]["config"]["password_set"] is True
    assert out["databases"][0]["password_set"] is True
    assert out["certificate"]["password_set"] is True


def test_sanitize_keeps_none():
    assert sanitize_config(None) is None


def test_seal_rejects_client_enc_fields():
    with pytest.raises(ApiError) as ei:
        seal_config(_secret_config(), None)
    assert ei.value.http_status == 422
    assert "不允许提交" in ei.value.message


def test_seal_encrypts_plaintext_and_preserves_by_id():
    old = {
        "auth": {"type": "basic", "config": {"username": "svc", "password_enc": "old-auth"}},
        "databases": [{"id": "db1", "name": "库", "type": "mysql", "host": "h",
                       "database": "d", "username": "u", "password_enc": "old-db"}],
    }
    new = {
        "auth": {"type": "basic", "config": {"username": "svc", "password_set": True}},
        "databases": [
            {"id": "db1", "name": "库", "type": "mysql", "host": "h", "database": "d",
             "username": "u", "password_set": True},
            {"id": "db2", "name": "新库", "type": "postgresql", "host": "h2",
             "database": "d2", "username": "u2", "password": "new-db"},
        ],
    }
    sealed = seal_config(new, old)
    assert sealed is not None
    assert sealed["auth"]["config"]["password_enc"] == "old-auth"
    assert "password_set" not in sealed["auth"]["config"]
    assert sealed["databases"][0]["password_enc"] == "old-db"
    assert sealed["databases"][1]["password_enc"] != "new-db"
    assert "password" not in sealed["databases"][1]


def test_seal_clears_secret_with_empty_string():
    old = {"auth": {"type": "basic", "config": {"username": "u", "password_enc": "old"}}}
    sealed = seal_config({"auth": {"type": "none", "config": {}}}, old)
    assert sealed is not None
    assert sealed["auth"] == {"type": "none", "config": {}}


def test_seal_certificate_none_drops_refs_and_password():
    old = {"certificate": {"mode": "pem", "client_cert_blob_id": "c",
                           "client_key_blob_id": "k", "password_enc": "p"}}
    sealed = seal_config({"certificate": {"mode": "none"}}, old)
    assert sealed is not None
    assert sealed["certificate"] == {"mode": "none"}


async def test_get_env_never_leaks_secret(client, make_user):
    _, h = await make_user("mask1")
    pid = (await client.post(BASE + "/projects", json={"name": "maskproj"}, headers=h)).json()["id"]
    r = await client.post(BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "脱敏环境",
        "config": {
            "auth": {"type": "basic", "config": {"username": "svc", "password": "plain-pwd"}},
            "databases": [{"id": "db1", "name": "库", "type": "mysql", "host": "h",
                           "database": "d", "username": "u", "password": "plain-db"}],
        },
    })
    assert r.status_code == 201, r.text
    assert "password_enc" not in str(r.json())
    assert "plain-pwd" not in str(r.json()) and "plain-db" not in str(r.json())
    body = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    assert "password_enc" not in str(body)
    assert "password_set" in str(body)


async def test_update_without_config_keeps_secrets(client, make_user, session):
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx, resolve_project_perms

    _, h = await make_user("mask2")
    pid = (await client.post(BASE + "/projects", json={"name": "maskproj2"}, headers=h)).json()["id"]
    r = await client.post(BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "环境",
        "config": {"auth": {"type": "bearer", "config": {"username": "u", "token": "tok"}}},
    })
    eid = r.json()["id"]
    r2 = await client.patch(BASE + "/envs/" + eid, headers=h,
                            json={"project_id": pid, "name": "改名"})
    assert r2.status_code == 200, r2.text
    me = (await client.get(BASE + "/auth/me", headers=h)).json()
    # 权限集照 resolver 取，不手写 `{"*"}`：写死就是把「权限位够用」编进夹具，
    # 成员的集合（`["*", "-system:*"]`）永远读不到（D372 门 ②）。
    perms = await resolve_project_perms(session, me["id"], me["is_system_admin"], pid)
    assert perms is not None
    ctx = ServiceCtx(entry="http", user_id=me["id"], user_name="t",
                     is_system_admin=me["is_system_admin"], perms=set(perms), db=session)
    spec = REGISTRY.get("env_resolve")
    out = await spec.handler(spec.model.model_validate({"project_id": pid, "env_id": eid}), ctx)
    assert out.auth["config"]["token"] == "tok"
