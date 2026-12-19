"""0140 DB 腿：场景版本检出/回滚与批量引用导入端到端（走真实服务/快照表）。"""
from __future__ import annotations

_BASE = "/api/v1"


def _graph(val: str = "1") -> dict:
    return {"version": 1, "nodes": [
        {"key": "s1", "kind": "set_var", "name": "s1", "ref": None,
         "config": {"vars": {"a": val}}, "children": []}]}


async def _setup(client, make_user, tag: str):
    _, h = await make_user("s0140" + tag, admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "p0140" + tag},
                             headers=h)).json()["id"]
    return h, pid


async def test_checkout_restores_snapshot_and_optimistic_lock(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "v")
    r1 = await client.post(_BASE + "/scenarios", json={
        "project_id": pid, "name": "v1 名称", "step_graph": _graph("1")}, headers=h)
    assert r1.status_code == 201, r1.text
    sid = r1.json()["id"]
    r2 = await client.patch(_BASE + f"/scenarios/{sid}", json={
        "project_id": pid, "version": 1, "name": "v2 名称", "step_graph": _graph("2")},
        headers=h)
    assert r2.status_code == 200, r2.text
    assert r2.json()["version"] == 2

    # 旧 current_version → 409
    stale = await client.post(_BASE + f"/scenarios/{sid}/version-checkout", json={
        "project_id": pid, "scenario_id": sid, "version": 1, "current_version": 1}, headers=h)
    assert stale.status_code == 409, stale.text

    # 恢复 v1 → 新版本 v3，内容回到 v1
    ok = await client.post(_BASE + f"/scenarios/{sid}/version-checkout", json={
        "project_id": pid, "scenario_id": sid, "version": 1, "current_version": 2}, headers=h)
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["version"] == 3 and body["name"] == "v1 名称", body
    nodes = body["step_graph"]["nodes"]
    assert nodes[0]["config"]["vars"]["a"] == "1", nodes

    # 恢复后再检出 v3 被拒（目标版本必须早于当前）
    bad = await client.post(_BASE + f"/scenarios/{sid}/version-checkout", json={
        "project_id": pid, "scenario_id": sid, "version": 3, "current_version": 3}, headers=h)
    assert bad.status_code == 422, bad.text


async def test_ref_import_appends_and_skips_duplicate(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "r")
    src = (await client.post(_BASE + "/scenarios", json={
        "project_id": pid, "name": "被引用场景", "step_graph": _graph("9")}, headers=h)).json()
    tgt = (await client.post(_BASE + "/scenarios", json={
        "project_id": pid, "name": "目标场景", "step_graph": {"version": 1, "nodes": []}},
        headers=h)).json()
    r = await client.post(_BASE + "/scenario-ref-import", json={
        "project_id": pid, "target_ids": [tgt["id"]],
        "sources": [{"kind": "scenario", "id": src["id"]}]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["added_total"] == 1, body
    res = body["results"][0]
    assert res["ok"] is True and res["added"] == 1 and res["version"] == 2, res

    got = await client.get(_BASE + f"/scenarios/{tgt['id']}",
                           params={"project_id": pid}, headers=h)
    assert got.status_code == 200, got.text
    kinds = [n["kind"] for n in got.json()["step_graph"]["nodes"]]
    assert "scenario" in kinds, kinds

    # 重复导入同一引用 → 跳过不新增，目标版本不涨
    again = await client.post(_BASE + "/scenario-ref-import", json={
        "project_id": pid, "target_ids": [tgt["id"]],
        "sources": [{"kind": "scenario", "id": src["id"]}]}, headers=h)
    assert again.status_code == 200, again.text
    ab = again.json()
    assert ab["added_total"] == 0 and ab["skipped_total"] == 1, ab
    assert ab["results"][0]["version"] is None, ab
