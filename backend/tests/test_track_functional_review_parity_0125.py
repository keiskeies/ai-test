"""0125 测试跟踪-功能用例与评审对齐：关键字段 / 版本写操作 / 依赖图 / 评审编辑与生命周期 / 报告 / 列表筛选排序。"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _version(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _review(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/case-reviews",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 功能用例新字段 + 列表筛选 + 批量关联需求 ══════════
async def test_functional_case_ms_fields_roundtrip_and_filters(client, make_user) -> None:
    _, h = await make_user("tp125f")
    pid = await _proj(client, h, "TP125字段")
    c = await _case(
        client, h, pid, "字段完整用例",
        case_type="functional", method="manual",
        test_id="other", other_test_name="自研测试",
        step_model="TEXT", step_description="打开页面并提交", expected_result="提交成功",
        demand_platform="jira", demand_name="JIRA-12",
    )
    assert c["case_type"] == "functional" and c["method"] == "manual"
    assert c["test_id"] == "other" and c["other_test_name"] == "自研测试"
    assert c["step_model"] == "TEXT" and c["step_description"] == "打开页面并提交"
    assert c["expected_result"] == "提交成功"
    assert c["demand_platform"] == "jira" and c["demand_name"] == "JIRA-12"

    # 更新：三态哨兵清空 + 改关键字段
    out = await client.patch(_BASE + f"/functional-cases/{c['id']}", json={
        "project_id": pid, "case_type": "api", "method": "auto",
        "test_id": None, "test_id_set": True,
        "other_test_name": None, "other_test_name_set": True,
        "step_model": "STEP", "step_description": None, "step_description_set": True,
        "expected_result": None, "expected_result_set": True,
        "demand_platform": None, "demand_platform_set": True,
        "demand_name": None, "demand_name_set": True,
    }, headers=h)
    assert out.status_code == 200, out.text
    body = out.json()
    assert body["case_type"] == "api" and body["method"] == "auto"
    assert body["test_id"] is None and body["other_test_name"] is None
    assert body["step_description"] is None and body["expected_result"] is None
    assert body["demand_platform"] is None and body["demand_name"] is None

    # 列表筛选：case_type + method
    await _case(client, h, pid, "另一条", case_type="performance", method="manual")
    listed = await client.get(_BASE + "/functional-cases", params={
        "project_id": pid, "current": 1, "size": 50,
        "case_type": "api", "method": "auto",
    }, headers=h)
    assert listed.status_code == 200, listed.text
    names = [x["name"] for x in listed.json()["items"]]
    assert names == ["字段完整用例"]

    # 批量关联需求：demand_id 与平台/名称一并写
    c2 = await _case(client, h, pid, "批量需求用例")
    bat = await client.post(_BASE + "/functional-cases/batch-update", json={
        "project_id": pid, "case_ids": [c2["id"]],
        "demand_id": "REQ-9", "demand_id_set": True,
        "demand_platform": "tapd", "demand_name": "需求九",
    }, headers=h)
    assert bat.status_code == 200, bat.text
    got = await client.get(_BASE + f"/functional-cases/{c2['id']}",
                           params={"project_id": pid}, headers=h)
    assert got.json()["demand_id"] == "REQ-9"
    assert got.json()["demand_platform"] == "tapd"
    assert got.json()["demand_name"] == "需求九"


# ══════════ 2. 版本写操作：创建 / 检出 / 置为最新 / 删除 / 对比 ══════════
async def test_functional_case_version_writes(client, make_user) -> None:
    _, h = await make_user("tp125v")
    pid = await _proj(client, h, "TP125版本")
    v1 = await _version(client, h, pid, "v1.0")
    v2 = await _version(client, h, pid, "v2.0")
    c = await _case(client, h, pid, "版本用例", version_id=v1,
                    case_type="functional", step_model="TEXT", step_description="步骤一")

    # 创建版本：以当前最新为快照，绑定 v2
    created = await client.post(_BASE + f"/functional-cases/{c['id']}/versions",
                                json={"project_id": pid, "case_id": c["id"], "version_id": v2},
                                headers=h)
    assert created.status_code == 200, created.text
    new_row = created.json()
    assert new_row["id"] != c["id"]
    assert new_row["version_id"] == v2
    assert new_row["step_model"] == "TEXT" and new_row["step_description"] == "步骤一"
    chain0 = await client.get(_BASE + f"/functional-cases/{c['id']}/versions",
                              params={"project_id": pid}, headers=h)
    assert chain0.status_code == 200, chain0.text
    assert {x["id"]: x["is_latest"] for x in chain0.json()["items"]} == {
        c["id"]: False, new_row["id"]: True,
    }

    # 同血缘重复绑定同一项目版本 → 409
    dup = await client.post(_BASE + f"/functional-cases/{c['id']}/versions",
                            json={"project_id": pid, "case_id": c["id"], "version_id": v2},
                            headers=h)
    assert dup.status_code == 409 and dup.json()["code"] == "version_exists"

    chain = await client.get(_BASE + f"/functional-cases/{c['id']}/versions",
                             params={"project_id": pid}, headers=h)
    assert chain.status_code == 200, chain.text
    items = chain.json()["items"]
    assert len(items) == 2
    assert {x["id"]: x["is_latest"] for x in items} == {c["id"]: False, new_row["id"]: True}

    # 改新版本内容后与旧版本对比：新字段进入 diff 字段表
    patched = await client.patch(_BASE + f"/functional-cases/{new_row['id']}", json={
        "project_id": pid, "step_model": "STEP", "step_description": "步骤二",
        "step_description_set": True, "case_type": "api",
    }, headers=h)
    assert patched.status_code == 200, patched.text
    diff = await client.post(_BASE + "/functional-cases/diff", json={
        "project_id": pid, "ref_id": chain.json()["ref_id"],
        "left_id": c["id"], "right_id": new_row["id"],
    }, headers=h)
    assert diff.status_code == 200, diff.text
    fields = {f["field"]: f for f in diff.json()["fields"]}
    assert fields["case_type"]["changed"] is True
    assert fields["step_model"]["changed"] is True
    assert fields["step_description"]["left"] == "步骤一"
    assert fields["step_description"]["right"] == "步骤二"

    # 置为最新：把旧行置为当前版本
    latest = await client.post(_BASE + "/functional-cases/versions/set-latest",
                               json={"project_id": pid, "case_id": new_row["id"],
                                     "version_id": c["id"]}, headers=h)
    assert latest.status_code == 200, latest.text
    m = {x["id"]: x["is_latest"] for x in latest.json()["items"]}
    assert m[c["id"]] is True and m[new_row["id"]] is False

    # 检出：以旧版本行快照插新行（新 id、当前最新）
    checked = await client.post(_BASE + "/functional-cases/checkout", json={
        "project_id": pid, "case_id": c["id"], "version_id": new_row["id"],
    }, headers=h)
    assert checked.status_code == 200, checked.text
    checked_row = checked.json()
    assert checked_row["id"] not in (c["id"], new_row["id"])
    assert checked_row["step_model"] == "STEP"
    chain1 = await client.get(_BASE + f"/functional-cases/{checked_row['id']}/versions",
                              params={"project_id": pid}, headers=h)
    assert chain1.status_code == 200, chain1.text
    latest_ids = [x["id"] for x in chain1.json()["items"] if x["is_latest"]]
    assert latest_ids == [checked_row["id"]]

    # 删除：不能删当前最新；删历史行可以；删到只剩一版后拒绝
    del_latest = await client.post(_BASE + "/functional-cases/versions/delete", json={
        "project_id": pid, "case_id": checked_row["id"], "version_id": checked_row["id"],
    }, headers=h)
    assert del_latest.status_code == 409 and del_latest.json()["code"] == "latest_version"
    del_old = await client.post(_BASE + "/functional-cases/versions/delete", json={
        "project_id": pid, "case_id": checked_row["id"], "version_id": c["id"],
    }, headers=h)
    assert del_old.status_code == 200, del_old.text
    del_old2 = await client.post(_BASE + "/functional-cases/versions/delete", json={
        "project_id": pid, "case_id": checked_row["id"], "version_id": new_row["id"],
    }, headers=h)
    assert del_old2.status_code == 200, del_old2.text
    last = await client.post(_BASE + "/functional-cases/versions/delete", json={
        "project_id": pid, "case_id": checked_row["id"], "version_id": checked_row["id"],
    }, headers=h)
    assert last.status_code in (409, 404)
    assert last.json()["code"] in ("last_version", "latest_version")


# ══════════ 3. 批量生成依赖图 + 所选脑图 ids 校验 ══════════
async def test_functional_case_graph_and_xmind_ids(client, make_user) -> None:
    _, h = await make_user("tp125g")
    pid = await _proj(client, h, "TP125图")
    a = await _case(client, h, pid, "前置用例")
    b = await _case(client, h, pid, "后置用例")
    c = await _case(client, h, pid, "无关用例")
    rel = await client.post(_BASE + f"/functional-cases/{b['id']}/relations", json={
        "project_id": pid, "case_id": b["id"], "target_case_id": a["id"],
        "relation_type": "predecessor",
    }, headers=h)
    assert rel.status_code == 201, rel.text
    g = await client.post(_BASE + "/functional-cases/graph", json={
        "project_id": pid, "case_ids": [b["id"]],
    }, headers=h)
    assert g.status_code == 200, g.text
    body = g.json()
    node_ids = {x["id"] for x in body["nodes"]}
    assert {a["id"], b["id"]} <= node_ids and c["id"] not in node_ids
    assert any(e["source"] == a["id"] and e["target"] == b["id"] for e in body["edges"])

    missing = await client.post(_BASE + "/functional-cases/graph", json={
        "project_id": pid, "case_ids": ["nope"],
    }, headers=h)
    assert missing.status_code == 404

    too_many = await client.get(_BASE + "/functional-cases/xmind-export", params={
        "project_id": pid, "ids": ",".join(str(i) for i in range(501)),
    }, headers=h)
    assert too_many.status_code == 422 and too_many.json()["code"] == "too_many_ids"
    empty_ids = await client.get(_BASE + "/functional-cases/xmind-export", params={
        "project_id": pid, "ids": " , ",
    }, headers=h)
    assert empty_ids.status_code == 422 and empty_ids.json()["code"] == "empty_ids"


# ══════════ 4. 评审编辑 / 生命周期 / 报告 ══════════
async def test_review_edit_stage_and_report(client, make_user) -> None:
    boss, hb = await make_user("tp125rb", admin=True)
    r1, hr1 = await make_user("tp125r1")
    r2, hr2 = await make_user("tp125r2")
    pid = await _proj(client, hb, "TP125评审")
    for uid in (r1.id, r2.id):
        rr = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                              json={"role_code": "MEMBER"}, headers=hb)
        assert rr.status_code == 200, rr.text
    case = await _case(client, hb, pid, "评审用例")
    rv = await _review(client, hb, pid, "生命周期评审",
                       case_ids=[case["id"]], reviewer_ids=[r1.id])
    rid = rv["id"]
    assert rv["stage"] == "prepare"
    assert rv["reviewer_names"] == [r1.name or "tp125r1"]

    # 编辑：名称/标签/模块/时间窗 + 整体替换评审人
    up = await client.patch(_BASE + f"/case-reviews/{rid}", json={
        "project_id": pid, "review_id": rid, "name": "生命周期评审（改）",
        "tags": ["冒烟"], "reviewer_ids": [r2.id],
    }, headers=hb)
    assert up.status_code == 200, up.text
    ub = up.json()
    assert ub["name"] == "生命周期评审（改）"
    assert ub["tags"] == ["冒烟"]
    assert ub["reviewer_names"] == [r2.name or "tp125r2"]

    # 阶段流转：prepare → underway → completed → finished → archived
    for st in ("underway", "completed", "finished", "archived"):
        r = await client.post(_BASE + f"/case-reviews/{rid}/stage", json={
            "project_id": pid, "review_id": rid, "stage": st,
        }, headers=hb)
        assert r.status_code == 200, r.text
        assert r.json()["stage"] == st
    assert r.json()["started"] is True
    # archived 为终态：不能再改回
    back = await client.post(_BASE + f"/case-reviews/{rid}/stage", json={
        "project_id": pid, "review_id": rid, "stage": "prepare",
    }, headers=hb)
    assert back.status_code == 409 and back.json()["code"] == "archived_terminal"

    # 评审报告：汇总、评审人分布、逐条结论同源
    submit = await client.post(_BASE + f"/case-reviews/{rid}/cases/{case['id']}/results", json={
        "project_id": pid, "review_id": rid, "case_id": case["id"],
        "action": "pass", "comment": "通过",
    }, headers=hr2)
    assert submit.status_code == 201, submit.text
    rep = await client.get(_BASE + f"/case-reviews/{rid}/report",
                           params={"project_id": pid}, headers=hb)
    assert rep.status_code == 200, rep.text
    rb = rep.json()
    assert rb["review_id"] == rid and rb["review_name"] == "生命周期评审（改）"
    assert rb["stage"] == "archived"
    assert rb["case_count"] == 1 and rb["pass_count"] == 1
    assert rb["fail_count"] == 0 and rb["pending_count"] == 0
    assert rb["pass_rate"] == 100
    assert len(rb["reviewer_results"]) == 1
    assert rb["reviewer_results"][0]["user_id"] == r2.id
    assert rb["cases"][0]["case_id"] == case["id"]
    assert rb["cases"][0]["results"][0]["action"] == "pass"

    # 空评审报告：分母为 0 的通过率是 0（前端显示为「—」），不能崩
    empty = await _review(client, hb, pid, "空评审")
    erep = await client.get(_BASE + f"/case-reviews/{empty['id']}/report",
                            params={"project_id": pid}, headers=hb)
    assert erep.status_code == 200, erep.text
    assert erep.json()["case_count"] == 0 and erep.json()["cases"] == []


# ══════════ 5. 评审用例列表：模块树筛选 / 未分类 / 排序 ══════════
async def test_review_case_list_filters_and_sort(client, make_user) -> None:
    _, h = await make_user("tp125l")
    pid = await _proj(client, h, "TP125列表")
    m_root = await client.post(_BASE + "/functional-modules",
                               json={"project_id": pid, "name": "根模块"}, headers=h)
    assert m_root.status_code == 201, m_root.text
    m_root_id = m_root.json()["id"]
    m_child = await client.post(_BASE + "/functional-modules",
                                json={"project_id": pid, "name": "子模块",
                                      "parent_id": m_root_id}, headers=h)
    assert m_child.status_code == 201, m_child.text
    m_child_id = m_child.json()["id"]
    c1 = await _case(client, h, pid, "乙用例", module_id=m_root_id)
    c2 = await _case(client, h, pid, "甲用例", module_id=m_child_id)
    c3 = await _case(client, h, pid, "未分类用例")
    rv = await _review(client, h, pid, "列表评审",
                       case_ids=[c1["id"], c2["id"], c3["id"]])
    rid = rv["id"]

    def ids(resp) -> set[str]:
        assert resp.status_code == 200, resp.text
        return {x["case_id"] for x in resp.json()["items"]}

    # 模块筛选含子树：选根模块应同时命中根下与子模块用例
    sub = await client.get(_BASE + f"/case-reviews/{rid}/cases", params={
        "project_id": pid, "module_id": m_root_id, "current": 1, "size": 20,
    }, headers=h)
    assert ids(sub) == {c1["id"], c2["id"]}

    unfiled = await client.get(_BASE + f"/case-reviews/{rid}/cases", params={
        "project_id": pid, "unfiled_only": True, "current": 1, "size": 20,
    }, headers=h)
    assert ids(unfiled) == {c3["id"]}

    kw = await client.get(_BASE + f"/case-reviews/{rid}/cases", params={
        "project_id": pid, "keyword": "甲", "current": 1, "size": 20,
    }, headers=h)
    assert ids(kw) == {c2["id"]}

    # 按名称降序：乙 > 未 > 甲（按 Unicode 码点降序；只断言首尾方向，不押 locale）
    desc = await client.get(_BASE + f"/case-reviews/{rid}/cases", params={
        "project_id": pid, "sort_by": "name", "sort_order": "desc",
        "current": 1, "size": 20,
    }, headers=h)
    assert desc.status_code == 200, desc.text
    got = [x["case_id"] for x in desc.json()["items"]]
    asc = await client.get(_BASE + f"/case-reviews/{rid}/cases", params={
        "project_id": pid, "sort_by": "name", "sort_order": "asc",
        "current": 1, "size": 20,
    }, headers=h)
    assert asc.status_code == 200, asc.text
    assert got == list(reversed([x["case_id"] for x in asc.json()["items"]]))
