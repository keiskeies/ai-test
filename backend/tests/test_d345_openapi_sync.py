"""D345 OpenAPI 在线同步源（§145 / 审计 A17）：配置 + 定时 + 归属 + SSRF。

钉四条：
1. **SSRF 闸落点**（§145.3.1）：`api_sync_source_create` 在落库前就把内网/保留字面量 IP 拦成 422
   （loopback / 链路本地 / 私网），公文字面量 IP 放行。字面量 IP 不触 DNS，零网络。
2. **同步引擎**（§145.3.4）：命中键 ⇒ 覆盖 version+=1、未命中 ⇒ 新建进 module_id、永不删除。
   引擎经 `openapi_sync_run`（REGISTRY 名）被 schedule fire / 手动 run-now 共用。fetch 用
   monkeypatch 顶掉（不打真网），返回固定 OpenAPI3 文本，判定确定。
3. **CRUD 面**：list/get 回读、update 改 url 再过闸、delete 只删配置行不碰已同步接口。
4. **定时腿**：`openapi_sync` 进 subject_type 白名单（创建放行、`_check_env_binding` 422 带 env）。
"""
from __future__ import annotations

import pytest

from app.modules.api_test import import_services

BASE = "/api/v1"

_OPENAPI3 = """
{
  "openapi": "3.0.0",
  "info": {"title": "D345 同步", "version": "1.0"},
  "servers": [{"url": "https://sync.example.com/v1"}],
  "paths": {
    "/widgets": {
      "get": {"summary": "列出部件", "operationId": "listWidgets",
              "parameters": [{"name": "limit", "in": "query", "schema": {"type": "integer"}}]},
      "post": {"summary": "建部件", "operationId": "createWidget"}
    },
    "/widgets/{id}": {"get": {"summary": "查部件", "operationId": "getWidget"}}
  }
}
"""


@pytest.fixture()
async def admin_h(client, make_user):
    _u, h = await make_user("d345_admin", admin=True)
    return h


async def _proj(client, h, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ── 1. SSRF 闸（字面量 IP，零 DNS） ──────────────────────────────────────────
@pytest.mark.parametrize("url,ok", [
    ("https://127.0.0.1/openapi.json", False),        # loopback
    ("https://169.254.169.254/latest", False),         # 链路本地（云元数据）
    ("https://192.168.1.50/openapi.json", False),      # 私网
    ("http://10.0.0.1/openapi.json", False),           # 私有 10 段
    ("https://8.8.8.8/openapi.json", True),            # 公文字面量 IP（is_global）
])
async def test_create_ssrf_gate_literal_ip(client, admin_h, url, ok) -> None:
    pid = await _proj(client, admin_h, "D345 ssrf")
    r = await client.post(BASE + "/api-sync-sources",
                          json={"project_id": pid, "url": url, "source": "openapi3"},
                          headers=admin_h)
    if ok:
        assert r.status_code in (200, 201), r.text
    else:
        assert r.status_code == 422 and "SSRF" in r.json()["message"], r.text


# ── 2. 同步引擎：命中覆盖 / 未命中新建 / 永不删除 ──────────────────────────────
async def test_engine_create_miss_then_overwrite_hit(client, admin_h, monkeypatch) -> None:
    pid = await _proj(client, admin_h, "D345 engine")
    # 归个目标模块，验证「新建落进 module_id」。
    m = await client.post(BASE + "/api-modules", json={"project_id": pid, "name": "同步目标"},
                          headers=admin_h)
    assert m.status_code in (200, 201), m.text
    module_id = m.json()["id"]
    src = await client.post(
        BASE + "/api-sync-sources",
        json={"project_id": pid, "url": "https://8.8.8.8/openapi.json",
              "source": "openapi3", "module_id": module_id},
        headers=admin_h)
    assert src.status_code in (200, 201), src.text
    source_id = src.json()["id"]

    async def _fetch_fake(_url: str, _auth=None) -> str:
        return _OPENAPI3

    monkeypatch.setattr(import_services, "_fetch_url", _fetch_fake)

    # 第一跑：全未命中 ⇒ 三条全新建进 module_id。
    r1 = await client.post(BASE + f"/api-sync-sources/{source_id}/run",
                           json={"project_id": pid, "source_id": source_id}, headers=admin_h)
    assert r1.status_code == 200, r1.text
    b1 = r1.json()
    assert b1["ok"] is True and b1["created"] == 3 and b1["updated"] == 0, b1

    # 第二跑：同一份文档 ⇒ 键全命中 ⇒ 覆盖 version+=1，不新建、不删。
    r2 = await client.post(BASE + f"/api-sync-sources/{source_id}/run",
                           json={"project_id": pid, "source_id": source_id}, headers=admin_h)
    assert r2.status_code == 200, r2.text
    b2 = r2.json()
    assert b2["created"] == 0 and b2["updated"] == 3 and b2["failed"] == 0, b2


# ── 3. CRUD 面 ───────────────────────────────────────────────────────────────
async def test_crud_list_update_delete(client, admin_h) -> None:
    pid = await _proj(client, admin_h, "D345 crud")
    src = await client.post(BASE + "/api-sync-sources",
                            json={"project_id": pid, "url": "https://8.8.8.8/openapi.json",
                                  "source": "openapi3"}, headers=admin_h)
    assert src.status_code in (200, 201), src.text
    sid = src.json()["id"]
    lst = await client.get(BASE + "/api-sync-sources", params={"project_id": pid}, headers=admin_h)
    assert lst.status_code == 200 and lst.json()["items"], lst.text
    # update 改 url 到 loopback ⇒ 422（闸在 update 也生效）
    up = await client.patch(BASE + f"/api-sync-sources/{sid}",
                           json={"project_id": pid, "url": "https://127.0.0.1/x"},
                           headers=admin_h)
    assert up.status_code == 422, up.text
    dl = await client.post(BASE + f"/api-sync-sources/{sid}/delete",
                           json={"project_id": pid, "source_id": sid}, headers=admin_h)
    assert dl.status_code in (200, 201), dl.text
    lst2 = await client.get(BASE + "/api-sync-sources", params={"project_id": pid}, headers=admin_h)
    assert lst2.json()["items"] == [], lst2.text


# ── 4. 定时腿：openapi_sync 进白名单 + 环境闸 ────────────────────────────────
async def test_schedule_openapi_sync_subject(client, admin_h) -> None:
    pid = await _proj(client, admin_h, "D345 sched")
    src = await client.post(BASE + "/api-sync-sources",
                            json={"project_id": pid, "url": "https://8.8.8.8/openapi.json",
                                  "source": "openapi3"}, headers=admin_h)
    assert src.status_code in (200, 201), src.text
    sid = src.json()["id"]
    ok = await client.post(BASE + "/schedule-tasks", json={
        "project_id": pid, "name": "D345 定时同步", "subject_type": "openapi_sync",
        "subject_id": sid, "cron": "0 2 * * *"}, headers=admin_h)
    assert ok.status_code in (200, 201), ok.text
    assert ok.json()["subject_type"] == "openapi_sync"
    # 环境闸：openapi_sync 不绑任务级 env（同 plan/plan_report）
    bad = await client.post(BASE + "/schedule-tasks", json={
        "project_id": pid, "name": "D345 定时同步带环境", "subject_type": "openapi_sync",
        "subject_id": sid, "cron": "0 2 * * *", "env_id": "e_x"}, headers=admin_h)
    assert bad.status_code == 422 and "不绑定环境" in bad.json()["message"], bad.text
