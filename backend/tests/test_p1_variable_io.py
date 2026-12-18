"""P1④ 判据刀：场景变量导入导出（场景级 JSON，对齐 MS ScenarioVariable 的最小实现）。

业主裁定（2026-12-17）的三条不撒谎口径，一条判断一条用例：
1. 导出形状 = [{type,name,value,description}]：type 取 var_types 映射大写 MS 词（缺省 CONSTANT）、
   value 原样（COUNTER/RANDOM 打包串不拆）、description 如实空串。
2. 敏感值降级：键名命中敏感词表（token/secret/password/...）→ 导出 value = "***"，不导真值。
3. CSV 不导：var_types 标 csv 的键跳过（值在 tree_dataset 数据集，不是变量值）。
4. 导入合并：同 name 覆写、新 name 追加；敏感键已存在保留旧值（不把 *** 或旧密文导进去）；
   新敏感键值恰是 *** 也拒绝写入。带 version 乐观锁（不匹配 409）。坏输入整批 422 零写入。

本仓变量是 variables(name→value) + var_types(name→类型串) 两列 dict，类型特有配置打包进 value
（shared/vars.py），不是 MS 独立字段——所以导出每项只有 type/name/value/description 四个键。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _scen(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "name": kw.pop("name", "变量场景")}
    body.update(kw)
    r = await client.post(_BASE + "/scenarios", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _export(client, h, pid: str, sid: str):
    return await client.post(_BASE + "/scenario-variable-export",
                            json={"project_id": pid, "scenario_id": sid}, headers=h)


async def _import(client, h, pid: str, sid: str, version: int, variables: list):
    return await client.post(_BASE + "/scenario-variable-import",
                            json={"project_id": pid, "scenario_id": sid,
                                 "version": version, "variables": variables}, headers=h)


# ══════════════════ 导出：形状 + 敏感降级 + CSV 不导 ══════════════════


async def test_export_shape_and_types(client, make_user) -> None:
    """导出每项 = {type,name,value,description}；type 取 var_types 映射大写词，缺省 CONSTANT。"""
    _, h = await make_user("v1a", admin=True)
    pid = await _proj(client, h, "P1变量导出")
    s = await _scen(client, h, pid,
                    variables={"baseUrl": "https://x", "tag": "a,b,c",
                               "orderNo": "1:100:1:NUM"},
                    var_types={"tag": "list", "orderNo": "counter"})
    r = await _export(client, h, pid, s["id"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["exported"] == 3, body
    by_name = {v["name"]: v for v in body["variables"]}
    assert set(by_name) == {"baseUrl", "tag", "orderNo"}, by_name
    for v in body["variables"]:
        assert set(v) == {"type", "name", "value", "description"}, v
        assert v["description"] == "", v
    assert by_name["baseUrl"]["type"] == "CONSTANT"
    assert by_name["baseUrl"]["value"] == "https://x"
    assert by_name["tag"]["type"] == "LIST"
    assert by_name["tag"]["value"] == "a,b,c"
    assert by_name["orderNo"]["type"] == "COUNTER"
    assert by_name["orderNo"]["value"] == "1:100:1:NUM"


async def test_export_masks_sensitive(client, make_user) -> None:
    """敏感键（token/secret/password/...）的 value 降级成 ***，不导真值。"""
    _, h = await make_user("v1b", admin=True)
    pid = await _proj(client, h, "P1变量敏感")
    s = await _scen(client, h, pid,
                    variables={"api_token": "real-secret-value", "host": "h1",
                               "user_password": "pw123"})
    r = await _export(client, h, pid, s["id"])
    assert r.status_code == 200, r.text
    by_name = {v["name"]: v for v in r.json()["variables"]}
    assert by_name["api_token"]["value"] == "***", by_name["api_token"]
    assert by_name["user_password"]["value"] == "***", by_name["user_password"]
    assert by_name["host"]["value"] == "h1"
    assert any("敏感" in n for n in r.json()["notes"]), r.json()["notes"]


async def test_export_skips_csv(client, make_user) -> None:
    """CSV 变量的值在 tree_dataset（数据集），④ 不导；notes 点名跳过数。"""
    _, h = await make_user("v1c", admin=True)
    pid = await _proj(client, h, "P1变量CSV")
    s = await _scen(client, h, pid,
                    variables={"rows": "ignored", "baseUrl": "https://x"},
                    var_types={"rows": "csv"})
    r = await _export(client, h, pid, s["id"])
    assert r.status_code == 200, r.text
    names = {v["name"] for v in r.json()["variables"]}
    assert names == {"baseUrl"}, names
    assert r.json()["exported"] == 1
    assert any("CSV" in n for n in r.json()["notes"]), r.json()["notes"]


# ══════════════════ 导入：合并 + 敏感不覆写 + 乐观锁 + 坏输入 ══════════════════


async def test_import_merge_overwrite_and_append(client, make_user) -> None:
    """同 name 覆写、新 name 追加；var_types 同步（type→小写词）。"""
    _, h = await make_user("v2a", admin=True)
    pid = await _proj(client, h, "P1变量导入")
    s = await _scen(client, h, pid, variables={"keep": "old", "dup": "v1"})
    r = await _import(client, h, pid, s["id"], s["version"], [
        {"type": "CONSTANT", "name": "dup", "value": "v2", "description": ""},
        {"type": "LIST", "name": "tags", "value": "a,b", "description": ""},
    ])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["merged"] == 2, body
    vs = body["updated"]["variables"]
    assert vs["dup"] == "v2", vs
    assert vs["tags"] == "a,b", vs
    assert vs["keep"] == "old", vs
    assert body["updated"]["var_types"].get("tags") == "list", body["updated"]


async def test_import_keeps_existing_sensitive(client, make_user) -> None:
    """敏感键已存在 → 保留旧值，不把导出文件里的 *** 导进去。"""
    _, h = await make_user("v2b", admin=True)
    pid = await _proj(client, h, "P1变量敏感导入")
    s = await _scen(client, h, pid, variables={"api_token": "real-old-value"})
    # 导入一个**非 *** 的真值**给已存在敏感键：只有「已存在→保留旧值」这条守卫能拦下它
    # （值不是 ***，所以「新敏感键拒 ***」那条守卫不会触发）——uniquely 验证保留旧值逻辑。
    r = await _import(client, h, pid, s["id"], s["version"], [
        {"type": "CONSTANT", "name": "api_token", "value": "attacker-injected-value",
         "description": ""},
    ])
    assert r.status_code == 200, r.text
    vs = r.json()["updated"]["variables"]
    assert vs["api_token"] == "real-old-value", vs
    assert r.json()["merged"] == 0, r.json()
    assert any("敏感" in n for n in r.json()["notes"]), r.json()["notes"]


async def test_import_rejects_new_sensitive_mask(client, make_user) -> None:
    """新敏感键但值恰是 *** 占位 → 拒绝写入（*** 不是真值）。"""
    _, h = await make_user("v2c", admin=True)
    pid = await _proj(client, h, "P1变量敏感新键")
    s = await _scen(client, h, pid)
    r = await _import(client, h, pid, s["id"], s["version"], [
        {"type": "CONSTANT", "name": "new_token", "value": "***", "description": ""},
    ])
    assert r.status_code == 200, r.text
    vs = r.json()["updated"]["variables"]
    assert "new_token" not in vs, vs
    assert r.json()["merged"] == 0, r.json()


async def test_import_version_conflict_409(client, make_user) -> None:
    """version 不匹配 → 409 conflict + current_version（与 scenario_update 同款）。"""
    _, h = await make_user("v2d", admin=True)
    pid = await _proj(client, h, "P1变量冲突")
    s = await _scen(client, h, pid)
    r = await _import(client, h, pid, s["id"], s["version"] + 99, [
        {"type": "CONSTANT", "name": "x", "value": "1", "description": ""},
    ])
    assert r.status_code == 409, r.text
    assert r.json()["details"]["current_version"] == s["version"], r.json()


async def test_import_bad_input_422_zero_write(client, make_user) -> None:
    """坏输入（name 空 / 未知类型）→ 整批 422、一条都不写。"""
    _, h = await make_user("v2e", admin=True)
    pid = await _proj(client, h, "P1变量坏输入")
    s = await _scen(client, h, pid, variables={"keep": "old"})
    r = await _import(client, h, pid, s["id"], s["version"], [
        {"type": "CONSTANT", "name": "", "value": "1", "description": ""},
        {"type": "UNKNOWN", "name": "x", "value": "1", "description": ""},
    ])
    assert r.status_code == 422, r.text
    r2 = await _export(client, h, pid, s["id"])
    names = {v["name"] for v in r2.json()["variables"]}
    assert names == {"keep"}, names


async def test_import_csv_rejected(client, make_user) -> None:
    """CSV 类型在导入侧也拒绝（值在数据集不在变量，④ 不碰 tree_dataset）。"""
    _, h = await make_user("v2f", admin=True)
    pid = await _proj(client, h, "P1变量CSV拒")
    s = await _scen(client, h, pid)
    r = await _import(client, h, pid, s["id"], s["version"], [
        {"type": "CSV", "name": "rows", "value": "x", "description": ""},
    ])
    assert r.status_code == 422, r.text
    assert any("CSV" in str(it) for it in r.json()["details"]["items"]), r.json()


async def test_export_then_import_roundtrip(client, make_user) -> None:
    """导出 → 导入回同一个场景：非敏感变量往返无损（同 name 同 value 同 type）。"""
    _, h = await make_user("v2g", admin=True)
    pid = await _proj(client, h, "P1变量往返")
    s = await _scen(client, h, pid,
                    variables={"baseUrl": "https://x", "tag": "a,b",
                               "orderNo": "1:10:1:N"},
                    var_types={"tag": "list", "orderNo": "counter"})
    exp = await _export(client, h, pid, s["id"])
    assert exp.status_code == 200, exp.text
    exported = exp.json()["variables"]
    imp = await _import(client, h, pid, s["id"], s["version"], exported)
    assert imp.status_code == 200, imp.text
    vs = imp.json()["updated"]["variables"]
    assert vs["baseUrl"] == "https://x", vs
    assert vs["tag"] == "a,b", vs
    assert vs["orderNo"] == "1:10:1:N", vs
    assert imp.json()["updated"]["var_types"].get("orderNo") == "counter", imp.json()

