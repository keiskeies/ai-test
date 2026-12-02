"""D346 项目模板跨项目复制（审计 A11，台账 §146）。

钉四条裁定 + 一条可见性：
1. **字段按 field_key 复用**：目标项目同 scene 下已有同 field_key 字段 ⇒ 复用那一行（cloned=0/reused=1），
   模板-字段 join 行的 field_id 指向目标既有字段。
2. **field_key 不撞但 name 撞 ⇒ 422 报清单，不改字段名**（§146.1.2）。
3. **克隆体 internal/is_default 一律 False**（§146.1.3，避免目标项目出现第二条默认）。
4. **default_value 按目标字段选项重校验**（§146.1.4 的死值洞）：源默认值指向源选项、目标同键
   字段选项不含该 value ⇒ 复制当场 422 报字段名，不静默落死值。
另：源模板不存在 404；跨项目复制把模板落到 target_project_id、名撞加后缀。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _field(client, h, pid: str, name: str, key: str, ftype: str = "input",
                 options: list[dict] | None = None) -> dict:
    r = await client.post(_BASE + "/custom-fields", json={
        "project_id": pid, "scene": "bug", "name": name, "field_key": key,
        "type": ftype, "options": options or []}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _template(client, h, pid: str, name: str, fields: list[dict]) -> dict:
    r = await client.post(_BASE + "/templates", json={
        "project_id": pid, "scene": "bug", "name": name, "fields": fields}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _copy(client, h, src_pid: str, src_tid: str, tgt_pid: str) -> tuple[int, dict]:
    r = await client.post(_BASE + "/templates/copy", json={
        "source_project_id": src_pid, "source_template_id": src_tid,
        "target_project_id": tgt_pid}, headers=h)
    return r.status_code, r.json()


async def _detail(client, h, pid: str, tid: str) -> dict:
    r = await client.get(_BASE + f"/templates/{tid}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_clone_field_copies_options_and_flags(client, make_user) -> None:
    """§146.1.1/.3：目标没有同键字段 ⇒ 克隆（连选项），克隆体 internal/is_default 置 False。"""
    u, h = await make_user("d346_a", admin=True)
    src = await _proj(client, h, "D346 源")
    tgt = await _proj(client, h, "D346 目标")
    sf = await _field(client, h, src, "优先级", "priority", "select",
                      options=[{"value": "P0", "label": "致命"}, {"value": "P1", "label": "高"}])
    st = await _template(client, h, src, "源缺陷模板",
                         [{"field_id": sf["id"], "required": True, "default_value": "P0"}])

    code, out = await _copy(client, h, src, st["id"], tgt)
    assert code == 201, out
    assert out["target_project_id"] == tgt and out["scene"] == "bug"
    assert out["cloned_fields"] == 1 and out["reused_fields"] == 0, out

    d = await _detail(client, h, tgt, out["template_id"])
    assert d["internal"] is False and d["is_default"] is False
    f0 = next(f for f in d["fields"] if f["field_key"] == "priority")
    assert f0["required"] is True and f0["default_value"] == "P0"
    assert {o["value"] for o in f0["options"]} == {"P0", "P1"}, f0


async def test_reuse_field_by_key(client, make_user) -> None:
    """§146.1.1：目标已有同 field_key 字段 ⇒ 复用（cloned=0/reused=1），join 行指目标既有字段。"""
    _, h = await make_user("d346_b", admin=True)
    src = await _proj(client, h, "D346 源2")
    tgt = await _proj(client, h, "D346 目标2")
    sf = await _field(client, h, src, "严重度", "severity", "select",
                      options=[{"value": "S1", "label": "致命"}])
    st = await _template(client, h, src, "源模板B", [{"field_id": sf["id"]}])
    # 目标已有同键（同名字段）：
    tf = await _field(client, h, tgt, "严重度", "severity", "select",
                      options=[{"value": "S1", "label": "致命"}])

    code, out = await _copy(client, h, src, st["id"], tgt)
    assert code == 201, out
    assert out["reused_fields"] == 1 and out["cloned_fields"] == 0, out

    d = await _detail(client, h, tgt, out["template_id"])
    assert [f["field_id"] for f in d["fields"]] == [tf["id"]]


async def test_field_name_collision_422(client, make_user) -> None:
    """§146.1.2：field_key 不撞、name 撞 ⇒ 422 报清单，绝不静默改字段名。"""
    _, h = await make_user("d346_c", admin=True)
    src = await _proj(client, h, "D346 源3")
    tgt = await _proj(client, h, "D346 目标3")
    sf = await _field(client, h, src, "环境", "env_from_src", "input")
    st = await _template(client, h, src, "源模板C", [{"field_id": sf["id"]}])
    # 目标已有同名「环境」但不同键（key 撞不上，name 撞上）：
    await _field(client, h, tgt, "环境", "env_target_own", "input")

    code, out = await _copy(client, h, src, st["id"], tgt)
    assert code == 422, out
    assert out["code"] == "field_name_collision"
    assert out["details"]["field_name"] == "环境"


async def test_default_value_revalidated_against_target(client, make_user) -> None:
    """§146.1.4 死值洞：源默认 P0；目标同键字段选项没有 P0 ⇒ 复制当场 422 bad_default。"""
    _, h = await make_user("d346_d", admin=True)
    src = await _proj(client, h, "D346 源4")
    tgt = await _proj(client, h, "D346 目标4")
    sf = await _field(client, h, src, "级别", "level", "select",
                      options=[{"value": "P0", "label": "致命"}])
    st = await _template(client, h, src, "源模板D", [{"field_id": sf["id"], "default_value": "P0"}])
    # 目标同键字段，但选项集合不同（没有 P0）⇒ 逐字搬来的 P0 就是死值：
    await _field(client, h, tgt, "级别", "level", "select",
                 options=[{"value": "L1", "label": "一级"}])

    code, out = await _copy(client, h, src, st["id"], tgt)
    assert code == 422, out
    assert out["code"] == "bad_default"
    assert out["details"]["field_name"] == "级别"
    # 死值没落库：目标项目没建成任何「源模板D_副本」
    r = await client.get(_BASE + "/templates", params={"project_id": tgt, "scene": "bug"}, headers=h)
    assert all(t["name"] != "源模板D_副本" for t in r.json()["items"]), r.text


async def test_source_template_missing_404(client, make_user) -> None:
    _, h = await make_user("d346_e", admin=True)
    src = await _proj(client, h, "D346 源5")
    tgt = await _proj(client, h, "D346 目标5")
    code, out = await _copy(client, h, src, "no-such-template", tgt)
    assert code == 404 and out["code"] == "not_found"


async def test_template_name_collision_gets_suffix(client, make_user) -> None:
    """模板名撞 ⇒ 加 `_副本` 后缀（模板是容器，改名无害，§146.2）。"""
    _, h = await make_user("d346_f", admin=True)
    src = await _proj(client, h, "D346 源6")
    tgt = await _proj(client, h, "D346 目标6")
    st = await _template(client, h, src, "通用模板", [])
    # 目标已存在同名模板
    await _template(client, h, tgt, "通用模板", [])

    code, out = await _copy(client, h, src, st["id"], tgt)
    assert code == 201, out
    assert out["name"] == "通用模板_副本", out
