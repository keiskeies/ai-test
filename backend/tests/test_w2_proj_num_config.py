"""D640 P1：项目内编号配置（前缀/起始/步长）的读写。

钉的契约：
1. get 无配置行 = 回默认（prefix=None, start_num=100001, step=1）。
2. set upsert：首次插行，再 set 改同一行（不重复插）。
3. prefix 空串/空白 = 无前缀（None）。
4. 步长/起始的边界：step>=1、start_num>=1（pydantic ge 拦）。
5. 权限：get 走 read 位，set 走 create 位；只读成员 set 403。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_get_default_when_no_config(client, make_user) -> None:
    """无配置行 = 默认规则。"""
    _, h = await make_user("d640def", admin=True)
    pid = await _proj(client, h, "D640默认")
    r = await client.get(_BASE + "/num-config",
                         params={"project_id": pid, "scene": "functional"}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["prefix"] is None
    assert body["start_num"] == 100001
    assert body["step"] == 1


async def test_set_then_get_roundtrip(client, make_user) -> None:
    """set 后 get 回显；再 set 改同一行（upsert 不重复插）。"""
    _, h = await make_user("d640rt", admin=True)
    pid = await _proj(client, h, "D640回环")
    r = await client.post(_BASE + "/num-config/set",
                          json={"project_id": pid, "scene": "functional",
                                "prefix": "QC-", "start_num": 200001, "step": 5}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["prefix"] == "QC-"
    g = await client.get(_BASE + "/num-config",
                         params={"project_id": pid, "scene": "functional"}, headers=h)
    assert g.json()["prefix"] == "QC-"
    assert g.json()["start_num"] == 200001
    assert g.json()["step"] == 5
    await client.post(_BASE + "/num-config/set",
                      json={"project_id": pid, "scene": "functional",
                            "prefix": "QC-", "start_num": 200001, "step": 10}, headers=h)
    g2 = await client.get(_BASE + "/num-config",
                          params={"project_id": pid, "scene": "functional"}, headers=h)
    assert g2.json()["step"] == 10


async def test_set_empty_prefix_means_none(client, make_user) -> None:
    """prefix 空白 = 无前缀（None）。"""
    _, h = await make_user("d640empty", admin=True)
    pid = await _proj(client, h, "D640空前缀")
    r = await client.post(_BASE + "/num-config/set",
                          json={"project_id": pid, "scene": "bug", "prefix": "   "}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["prefix"] is None


async def test_set_step_zero_rejected(client, make_user) -> None:
    """step=0 被 pydantic ge=1 拦下（422）。"""
    _, h = await make_user("d640zero", admin=True)
    pid = await _proj(client, h, "D640零步长")
    r = await client.post(_BASE + "/num-config/set",
                          json={"project_id": pid, "scene": "functional", "step": 0}, headers=h)
    assert r.status_code == 422, r.text


async def test_set_requires_create_perm(client, make_user) -> None:
    """READONLY 成员 set 403（set 走 create 位）；get 走 read 位照常。"""
    _, h = await make_user("d640admin", admin=True)
    pid = await _proj(client, h, "D640权限")
    member, hm = await make_user("d640readonly")
    uid = member.id
    r = await client.put(_BASE + "/projects/" + pid + "/members/" + uid,
                         json={"role_code": "READONLY"}, headers=h)
    assert r.status_code == 200, r.text
    g = await client.get(_BASE + "/num-config",
                         params={"project_id": pid, "scene": "functional"}, headers=hm)
    assert g.status_code == 200, g.text
    s = await client.post(_BASE + "/num-config/set",
                          json={"project_id": pid, "scene": "functional", "step": 2}, headers=hm)
    assert s.status_code == 403, s.text

