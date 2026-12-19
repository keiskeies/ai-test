"""D698 刀：接口定义批量复制。

钉的契约（逐条对应 services.api_definition_batch_copy）：

1. **预检全有或全无**：重复 id、不存在/已回收、当前用户不可见 → 当场整批拒（4xx），一个副本都不建。
   这几类全是「点开批次就能知道」的事实，没有理由留到执行期（api_case_batch_run 同一条理由）。
2. **复制逐条 commit + failed 逐条报**：撞名（409）/配额满这类「只有合并完才知道」的事实进 failed，
   不假装整批成功；`len(copied) + len(failed) == 去重后请求条数` 是被钉住的不变式。
3. **只复制定义不带用例**：与单条 api_definition_copy 同语义。
4. **落点批次级**：module_set 声明位整批统一；不声明=各跟随源模块。
5. **权限**：走 api:def:create；只读角色 403。

设计差异说明：接口定义单条复制撞名是 409（不自动避让），批量版保持同口径（撞名进 failed），
与场景批量复制（test_d257 的名称避让策略）不同——这里对齐的是本仓接口定义单条复制的诚实口径。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _req(raw: str = '{"a":1}') -> dict:
    return {"method": "POST", "url": "http://svc/login",
            "headers": [["X-T", "1"]], "body": {"type": "json", "content": raw}}


async def _def(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name, "method": "POST", "path": "/login",
            "request": _req(), **kw}
    r = await client.post(_BASE + "/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _names(client, h, pid: str) -> set[str]:
    r = await client.get(_BASE + "/api-definitions", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return {x["name"] for x in r.json()["items"]}


async def _batch(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/api-definitions/batch-copy",
                             json={"project_id": pid, "definition_ids": ids, **kw}, headers=h)


# ══════════ 1. 正常批量复制 + 不变式 ══════════
async def test_batch_copy_carries_definitions(client, make_user) -> None:
    _, h = await make_user("d698a", admin=True)
    pid = await _proj(client, h, "D698批量")
    a = await _def(client, h, pid, "登录接口")
    b = await _def(client, h, pid, "下单接口")

    r = await _batch(client, h, pid, [a["id"], b["id"]])
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["copied"]) == 2, body
    assert body["failed"] == [], body
    # 不变式：copied + failed == 去重后请求条数
    assert len(body["copied"]) + len(body["failed"]) == 2, body
    # 副本名 = 源名 - 副本；源不动
    assert {c["name"] for c in body["copied"]} == {"登录接口 - 副本", "下单接口 - 副本"}, body
    assert await _names(client, h, pid) == {"登录接口", "下单接口", "登录接口 - 副本", "下单接口 - 副本"}
    # 副本 version 回到 1（乐观锁整数，全新资产）
    assert all(c["version"] == 1 for c in body["copied"]), body


# ══════════ 2. 预检全有或全无：回收站源整批拒，零新行 ══════════
async def test_batch_copy_rejects_recycled_source_wholesale(client, make_user) -> None:
    _, h = await make_user("d698b", admin=True)
    pid = await _proj(client, h, "D698回收")
    a = await _def(client, h, pid, "甲")
    b = await _def(client, h, pid, "乙")
    # 回收 b（删除端点＝POST /api-definitions/{id}/delete，带 project_id body）
    bid = b["id"]
    rr = await client.post(_BASE + f"/api-definitions/{bid}/delete",
                           json={"project_id": pid}, headers=h)
    assert rr.status_code == 200, rr.text

    r = await _batch(client, h, pid, [a["id"], b["id"]])
    assert r.status_code == 404, r.text
    # 一个副本都不许建（整批拒）
    assert await _names(client, h, pid) == {"甲"}


# ══════════ 3. 预检：不存在 id 整批拒 ══════════
async def test_batch_copy_rejects_missing_id_wholesale(client, make_user) -> None:
    _, h = await make_user("d698c", admin=True)
    pid = await _proj(client, h, "D698缺失")
    a = await _def(client, h, pid, "甲")
    r = await _batch(client, h, pid, [a["id"], "no-such-id"])
    assert r.status_code == 404, r.text
    assert await _names(client, h, pid) == {"甲"}


# ══════════ 4. 预检：重复 id 整批拒 ══════════
async def test_batch_copy_rejects_duplicate_ids(client, make_user) -> None:
    _, h = await make_user("d698d", admin=True)
    pid = await _proj(client, h, "D698重复")
    a = await _def(client, h, pid, "甲")
    r = await _batch(client, h, pid, [a["id"], a["id"]])
    assert r.status_code == 422, r.text
    assert await _names(client, h, pid) == {"甲"}


# ══════════ 5. 撞名进 failed（不假装整批成功） ══════════
async def test_batch_copy_name_conflict_goes_to_failed(client, make_user) -> None:
    _, h = await make_user("d698e", admin=True)
    pid = await _proj(client, h, "D698撞名")
    a = await _def(client, h, pid, "甲")
    b = await _def(client, h, pid, "乙")
    # 先占掉「甲 - 副本」
    await _def(client, h, pid, "甲 - 副本")

    r = await _batch(client, h, pid, [a["id"], b["id"]])
    assert r.status_code == 200, r.text
    body = r.json()
    # 乙 成功，甲 撞名进 failed；不变式仍成立
    assert len(body["copied"]) == 1 and len(body["failed"]) == 1, body
    assert len(body["copied"]) + len(body["failed"]) == 2, body
    assert body["copied"][0]["name"] == "乙 - 副本", body
    assert body["failed"][0]["definition_id"] == a["id"], body
    assert body["failed"][0]["code"] == "conflict", body


# ══════════ 6. 目标模块（批次级） ══════════
async def test_batch_copy_into_module(client, make_user) -> None:
    _, h = await make_user("d698f", admin=True)
    pid = await _proj(client, h, "D698模块")
    a = await _def(client, h, pid, "甲")
    b = await _def(client, h, pid, "乙")
    mod = (await client.post(_BASE + "/api-modules",
                             json={"project_id": pid, "name": "副本区"}, headers=h)).json()

    r = await _batch(client, h, pid, [a["id"], b["id"]], module_id=mod["id"], module_set=True)
    assert r.status_code == 200, r.text
    assert all(c["module_id"] == mod["id"] for c in r.json()["copied"]), r.text
    # 源模块不变
    src = await client.get(_BASE + "/api-definitions/" + a["id"], params={"project_id": pid}, headers=h)
    assert src.json()["module_id"] in (None, "")


# ══════════ 7. 只复制定义不带用例 ══════════
async def test_batch_copy_carries_no_cases(client, make_user) -> None:
    _, h = await make_user("d698g", admin=True)
    pid = await _proj(client, h, "D698无用例")
    a = await _def(client, h, pid, "甲")
    # 给源挂一条用例
    cr = await client.post(_BASE + "/api-cases",
                           json={"project_id": pid, "definition_id": a["id"], "name": "用例1"},
                           headers=h)
    assert cr.status_code == 201, cr.text

    r = await _batch(client, h, pid, [a["id"]])
    assert r.status_code == 200, r.text
    copy_id = r.json()["copied"][0]["id"]
    # 副本用例数为 0（只复制定义）
    lc = await client.get(_BASE + "/api-cases", params={"project_id": pid, "definition_id": copy_id}, headers=h)
    assert len(lc.json().get("items", [])) == 0, lc.text


# ══════════ 8. 权限：只读角色 403 ══════════
async def test_batch_copy_requires_create_perm(client, make_user) -> None:
    _, h = await make_user("d698h", admin=True)
    pid = await _proj(client, h, "D698权限")
    a = await _def(client, h, pid, "甲")
    ro, rh = await make_user("d698hro", admin=False)
    # 只读用户加入项目（PUT /projects/{pid}/members/{uid} + role_code=READONLY）但无 create 位
    assert (await client.put(_BASE + "/projects/" + pid + "/members/" + ro.id,
                             json={"role_code": "READONLY"}, headers=h)).status_code == 200
    r = await _batch(client, rh, pid, [a["id"]])
    assert r.status_code == 403, r.text
