"""D296：版本 id 存在性校验 + 评审「零用例入场」。

D295 让五类资产能带 `version_id`，但只校验了「不传时取默认」——**传了脏 id 直接落库**。
后果不是报错，而是一个看得见但对不上的界面：出参 `version_name` 永远是空，列表里那条
资产的版本列一直画「—」，而查原因得翻库比对 project_version。所以建/改两个入口都挡：

- 建：给了版本就校验「真实存在且属于本项目」，没给才落 open+latest；
- 改：`version_set=true` 且给了值才校验；显式传 null 是**解绑**，不该要求它存在。

评审侧同批修的是一处「形态差异」：MS 的评审是「创建（只填名称/范围/规则）→ 详情页
规划&执行（挑用例、分派评审人、提交结论）」两步入场，而本仓创建弹窗强制凑齐用例与
评审人——等于把第二步的门槛搬到第一步。后端 `_validate_cases` 本来就允许空，所以
补齐点在放开前端硬拦（前端由 caseReviews.test.tsx 钉），后端这里钉住「空评审可建、
建完能加用例」这条链路真的通。
"""
from __future__ import annotations

import app.modules.versioning.services  # noqa: F401

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _version(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 建资产带未知版本 → 422，且不落库 ══════════
async def test_unknown_version_rejected_on_every_asset_create(client, make_user) -> None:
    _, h = await make_user("d296bad", admin=True)
    pid = await _proj(client, h, "D296未知版本")
    ghost = "00000000-0000-4000-8000-000000000000"

    cases = [
        ("功能用例", "/functional-cases", {"name": "脏版本用例"}),
        ("场景", "/scenarios", {"name": "脏版本场景"}),
        ("接口定义", "/api-definitions",
         {"name": "脏版本接口", "method": "GET", "path": "/v",
          "request": {"method": "GET", "url": "/v"}}),
        ("性能用例", "/performance-cases",
         {"name": "脏版本压测", "method": "GET", "url": "/v"}),
    ]
    for label, path, body in cases:
        r = await client.post(_BASE + path, json={**body, "project_id": pid, "version_id": ghost},
                              headers=h)
        assert r.status_code == 422, (label, r.status_code, r.text)
        err = r.json()
        assert err["code"] == "unknown_version", (label, err)
        assert err["details"]["version_id"] == ghost, (label, err)

    # 反假绿：一处都没写成（校验必须在 add 之前，不能「先落库再报错」）
    r = await client.get(_BASE + "/functional-cases", params={"project_id": pid}, headers=h)
    assert r.json()["items"] == [], r.text
    r = await client.get(_BASE + "/scenarios", params={"project_id": pid}, headers=h)
    assert r.json()["items"] == [], r.text


# ══════════ 2. 不能借用别的项目的版本 ══════════
async def test_version_must_belong_to_the_same_project(client, make_user) -> None:
    _, h = await make_user("d296cross", admin=True)
    pa = await _proj(client, h, "D296甲项目")
    pb = await _proj(client, h, "D296乙项目")
    va = await _version(client, h, pa, "甲的版本")

    # 乙项目用甲的版本 id → 422（不是「查得到就认」）
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pb, "name": "借版用例", "version_id": va["id"]},
                          headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "unknown_version", r.text

    # 同项目内正常
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pa, "name": "本版用例", "version_id": va["id"]},
                          headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_name"] == "甲的版本", r.json()


# ══════════ 3. 更新：给值要校验、给 null 是解绑 ══════════
async def test_update_validates_value_but_null_means_unbind(client, make_user) -> None:
    _, h = await make_user("d296upd", admin=True)
    pid = await _proj(client, h, "D296解绑")
    v = await _version(client, h, pid, "v1.0.0")

    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "绑定用例", "version_id": v["id"]},
                          headers=h)
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    assert r.json()["version_id"] == v["id"]

    # 给脏 id（version_set=true）→ 422
    r = await client.patch(_BASE + f"/functional-cases/{cid}",
                           json={"project_id": pid, "version_id": "nope", "version_set": True},
                           headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "unknown_version", r.text

    # 显式传 null → 解绑成功（这里不该报「版本不存在」）
    r = await client.patch(_BASE + f"/functional-cases/{cid}",
                           json={"project_id": pid, "version_id": None, "version_set": True},
                           headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["version_id"] is None and r.json()["version_name"] is None, r.json()

    # version_set=false 时 version_id 不生效（三态语义不被这次改动破坏）
    r = await client.patch(_BASE + f"/functional-cases/{cid}",
                           json={"project_id": pid, "version_id": v["id"]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["version_id"] is None, r.json()


# ══════════ 4. 评审：空用例空评审人可建，建完能加用例 ══════════
async def test_review_created_empty_then_planned_in_detail(client, make_user) -> None:
    _, h = await make_user("d296rev", admin=True)
    pid = await _proj(client, h, "D296评审规划")

    r = await client.post(_BASE + "/case-reviews",
                          json={"project_id": pid, "name": "先建后规划"}, headers=h)
    assert r.status_code == 201, r.text
    rev = r.json()
    assert rev["case_count"] == 0 and rev["reviewer_count"] == 0, rev

    # 详情页「规划」那一步：挑一条用例加进来
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "待评审用例"}, headers=h)
    case_id = r.json()["id"]
    r = await client.post(_BASE + f"/case-reviews/{rev['id']}/cases",
                          json={"project_id": pid, "review_id": rev["id"],
                                "case_ids": [case_id]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["created"] == 1, r.text

    r = await client.get(_BASE + f"/case-reviews/{rev['id']}", params={"project_id": pid},
                         headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["case_count"] == 1, r.json()


# ══════════ 5. 版本视图聚合：两个口径分开 ══════════
async def test_version_overview_counts_live_and_total(client, make_user) -> None:
    _, h = await make_user("d296ov", admin=True)
    pid = await _proj(client, h, "D296版本视图")
    v = await _version(client, h, pid, "v1.0.0", latest=True)

    ids = []
    for n in ("在用用例", "待回收用例"):
        r = await client.post(_BASE + "/functional-cases",
                              json={"project_id": pid, "name": n, "version_id": v["id"]},
                              headers=h)
        assert r.status_code == 201, r.text
        ids.append(r.json()["id"])
    r = await client.post(_BASE + f"/functional-cases/{ids[1]}/delete",
                          json={"project_id": pid, "case_id": ids[1]}, headers=h)
    assert r.status_code == 200, r.text

    r = await client.get(_BASE + f"/project-versions/{v['id']}/overview",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()

    # 顺序与 label 固定（前端按这个顺序画卡，别让后端顺序随机）
    assert [a["label"] for a in out["assets"]] == ["功能用例", "场景", "接口定义", "接口用例", "性能用例"]
    fc = out["assets"][0]
    assert fc["count"] == 2, fc          # 含回收站：与删除拦截同一口径
    assert fc["live_count"] == 1, fc     # 在库：回收站里的不算「这个版本的内容」
    assert fc["route"] == "/functional/cases", fc
    # 接口用例没有独立列表页 → 不给跳转链接（不画一个跳到空处的入口）
    assert out["assets"][3]["route"] is None, out["assets"][3]
    assert out["total"] == 2 and out["live_total"] == 1, out
    assert out["version"]["id"] == v["id"] and out["version"]["name"] == "v1.0.0", out

    # 别的项目的版本 id → 404（这是「版本不存在」，不是权限问题）
    other = await _proj(client, h, "D296别的项目")
    r = await client.get(_BASE + f"/project-versions/{v['id']}/overview",
                         params={"project_id": other}, headers=h)
    assert r.status_code == 404, r.text
