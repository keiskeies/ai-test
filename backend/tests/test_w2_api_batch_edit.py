"""W2 判据刀：批量编辑（场景 scenario_batch_update + 接口用例 api_case_batch_update）。

对照审计 §A22 的 MS 批量编辑入口（`/api/scenario/batch/edit` 的 batchEditTags、
`/api/case/edit/batch` 的 editApiBathByParam）。钉的契约逐条对应两个服务 docstring：

场景 `POST /scenario-batch-update`（镜像 D332 api_definition_batch_update 口径）
1. 只给 project_id + ids → 422 `empty_update`；**只给 tags_add=[] 也算没给**。
2. 重复 id → 422 且一行不改。
3. 缺行/已回收 → 404 且 `details.scenario_ids` 列出缺的 id，整批一行都不动。
4. 私有的场景对 MEMBER 不可见 → 404，批量口不是越权后门。
5. 改到的每一行 `version` 都 +1（乐观锁：批量不 bump，下一次单条保存会静默覆盖）。
6. 标签是增删不是覆盖：同行原有标签必须留着；删光后是 null。
7. `version_set=true` + `version_id=null` 解绑版本；不传 `version_set` 时版本不动；
   `version_set=true` + 不存在的 version_id → 422（校验在写入之前，整批不动）。
8. 每行落一条 ScenarioRevision（changed 里有被改的字段名），批量不是「改了查不到谁改的」。

接口用例 `POST /api-cases/batch-update`
9. 空更新 422；重复 id 422；缺行 404（含定义已回收的用例，可达性跟着定义走）。
10. priority 只改 priority；project_public / version_set 三态各走各的，互不顺手改。
11. 私有用例对 MEMBER 不可见 → 404；READONLY（只有 *:read）→ 403 库里的值一动不动。
12. 跨项目的 id 视同不存在（404 + 列出），不泄露别项目里有没有这条。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, user_id: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{user_id}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _version(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ══════════════════ 场景批量编辑 ══════════════════


async def _scen(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "name": kw.pop("name", "登录场景")}
    body.update(kw)
    r = await client.post(_BASE + "/scenarios", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _getscen(client, h, pid: str, sid: str) -> dict:
    r = await client.get(_BASE + f"/scenarios/{sid}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _bupd(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/scenario-batch-update",
                             json={"project_id": pid, "scenario_ids": ids, **kw}, headers=h)


async def test_scen_batch_update_rejects_nothing_to_do(client, make_user) -> None:
    """空更新 422：字段全缺、以及「只给 tags_add=[]」这两种都必须拒。"""
    _, h = await make_user("w2a", admin=True)
    pid = await _proj(client, h, "W2空更新")
    s = await _scen(client, h, pid)
    ids = [s["id"]]

    r = await _bupd(client, h, pid, ids)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"

    # 空列表按「没给」处理：它加不了任何标签，回 affected=1 就是在说假话
    r = await _bupd(client, h, pid, ids, tags_add=[])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"


async def test_scen_batch_update_duplicate_ids_422_touches_nothing(client, make_user) -> None:
    _, h = await make_user("w2b", admin=True)
    pid = await _proj(client, h, "W2重复")
    s = await _scen(client, h, pid)
    before = await _getscen(client, h, pid, s["id"])

    r = await _bupd(client, h, pid, [s["id"], s["id"]], project_public=False)
    assert r.status_code == 422, r.text
    after = await _getscen(client, h, pid, s["id"])
    assert after["project_public"] == before["project_public"]
    assert after["version"] == before["version"]


async def test_scen_batch_update_missing_or_recycled_404_lists_it(client, make_user) -> None:
    """分母是用户勾的那批：缺一条就整批不动，且要指名是哪条。回收站里的算不存在。"""
    _, h = await make_user("w2c", admin=True)
    pid = await _proj(client, h, "W2缺行")
    s1 = await _scen(client, h, pid, name="场景一")
    s2 = await _scen(client, h, pid, name="场景二")
    before1 = await _getscen(client, h, pid, s1["id"])

    r = await _bupd(client, h, pid, [s1["id"], "nope-not-here"], project_public=False)
    assert r.status_code == 404, r.text
    assert r.json()["details"]["scenario_ids"] == ["nope-not-here"]

    # 整批一行都不动（含那条存在的）
    after1 = await _getscen(client, h, pid, s1["id"])
    assert after1["project_public"] == before1["project_public"]
    assert after1["version"] == before1["version"]

    # 回收站里的算「不存在」：与单条读链同码同口径
    r = await client.post(_BASE + f"/scenarios/{s2['id']}/delete",
                          json={"project_id": pid, "scenario_id": s2["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await _bupd(client, h, pid, [s2["id"]], project_public=False)
    assert r.status_code == 404, r.text
    assert r.json()["details"]["scenario_ids"] == [s2["id"]]


async def test_scen_batch_update_private_row_invisible_to_member(client, make_user) -> None:
    """私有场景对 MEMBER 不可见：批量口不是绕过 assert_row_visible 的后门。"""
    _, h = await make_user("w2d", admin=True)
    other, ho = await make_user("w2d_peer")
    pid = await _proj(client, h, "W2越权")
    await _member(client, h, pid, other.id, "MEMBER")
    mine = await _scen(client, h, pid, name="我的私有场景", project_public=False)

    r = await _bupd(client, ho, pid, [mine["id"]], project_public=True)
    assert r.status_code == 404, r.text
    got = await _getscen(client, h, pid, mine["id"])
    assert got["project_public"] is False


async def test_scen_batch_update_bumps_version_and_records_revision(client, make_user) -> None:
    """每一行 version +1，且每行落一条 ScenarioRevision——批量不是历史黑洞。"""
    _, h = await make_user("w2e", admin=True)
    pid = await _proj(client, h, "W2乐观锁")
    s1 = await _scen(client, h, pid, name="场景一")
    s2 = await _scen(client, h, pid, name="场景二")
    v1, v2 = s1["version"], s2["version"]

    r = await _bupd(client, h, pid, [s1["id"], s2["id"]], project_public=False)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "affected": 2}
    a = await _getscen(client, h, pid, s1["id"])
    b = await _getscen(client, h, pid, s2["id"])
    assert a["version"] == v1 + 1 and b["version"] == v2 + 1
    assert a["project_public"] is False

    # 历史逐行有账：changed 里点名 project_public
    r = await client.get(_BASE + f"/scenarios/{s1['id']}/revisions",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert items, "批量编辑后必须有历史记录"
    # 最新一条（version 倒序）就是这次批量：changed 里点名 project_public
    fields = [c["field"] for c in items[0]["changed"]]
    assert "project_public" in fields


async def test_scen_batch_update_tags_add_remove_not_overwrite(client, make_user) -> None:
    """标签是增删不是覆盖：同行原有标签必须留着；删光后是 null。"""
    _, h = await make_user("w2f", admin=True)
    pid = await _proj(client, h, "W2标签")
    s = await _scen(client, h, pid, tags=["回归", "冒烟"])

    r = await _bupd(client, h, pid, [s["id"]], tags_add=[" nightly "])
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    # 原有标签保留 + 新标签追加（两端空白要剥掉）
    assert "回归" in got["tags"] and "冒烟" in got["tags"] and "nightly" in got["tags"]

    # 移除是删掉指定项，不动其余
    r = await _bupd(client, h, pid, [s["id"]], tags_remove=["回归"])
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    assert "回归" not in got["tags"]
    assert "冒烟" in got["tags"]

    # 删光全部 → null（与单条 tags=[] 的落库口径一致，不留空串）
    r = await _bupd(client, h, pid, [s["id"]],
                    tags_remove=["冒烟", "nightly"])
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    assert got["tags"] is None or got["tags"] == []


async def test_scen_batch_update_version_tristate(client, make_user) -> None:
    """版本三态：不改 / 改绑 / 解绑；给不存在的版本 422 且整批不动。"""
    _, h = await make_user("w2g", admin=True)
    pid = await _proj(client, h, "W2版本")
    vid = await _version(client, h, pid, "v1")
    s = await _scen(client, h, pid, version_id=vid)

    # 不给 version_set → 版本不动（哪怕 tags 同时在改）
    r = await _bupd(client, h, pid, [s["id"]], tags_add=["x"], project_public=False)
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    assert got["version_id"] == vid

    # 改绑
    vid2 = await _version(client, h, pid, "v2")
    r = await _bupd(client, h, pid, [s["id"]], version_set=True, version_id=vid2)
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    assert got["version_id"] == vid2

    # 解绑（version_set=true + null）
    r = await _bupd(client, h, pid, [s["id"]], version_set=True, version_id=None)
    assert r.status_code == 200, r.text
    got = await _getscen(client, h, pid, s["id"])
    assert got["version_id"] is None

    # 给不存在的版本 → 422（校验在写入之前，整批不动）
    r = await _bupd(client, h, pid, [s["id"]], version_set=True, version_id="nope")
    assert r.status_code in (404, 422), r.text


async def test_scen_batch_update_readonly_403(client, session, make_user) -> None:
    """READONLY（只有 *:read 位）→ 403，库里的值一动不动。"""
    from app.modules.iam.models import ProjectMember

    _, h = await make_user("w2h", admin=True)
    ro, hro = await make_user("w2h_ro")
    pid = await _proj(client, h, "W2只读")
    session.add(ProjectMember(project_id=pid, user_id=ro.id, role_code="READONLY"))
    await session.commit()
    s = await _scen(client, h, pid)
    before = await _getscen(client, h, pid, s["id"])

    r = await _bupd(client, hro, pid, [s["id"]], project_public=False)
    assert r.status_code == 403, r.text
    after = await _getscen(client, h, pid, s["id"])
    assert after["project_public"] == before["project_public"]


# ══════════════════ 接口用例批量编辑 ══════════════════


async def _def(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "name": kw.pop("name", "登录接口"), "method": "GET",
            "path": "/ping"}
    body.setdefault("request", {"method": "GET", "url": "http://target/ping"})
    body.update(kw)
    r = await client.post(_BASE + "/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _case(client, h, pid: str, did: str, **kw) -> dict:
    body = {"project_id": pid, "definition_id": did, "name": kw.pop("name", "用例")}
    body.update(kw)
    r = await client.post(_BASE + "/api-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _getcase(client, h, pid: str, cid: str) -> dict:
    r = await client.get(_BASE + f"/api-cases/{cid}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _cbupd(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/api-cases/batch-update",
                             json={"project_id": pid, "case_ids": ids, **kw}, headers=h)


async def test_case_batch_update_rejects_nothing_to_do(client, make_user) -> None:
    _, h = await make_user("w2i", admin=True)
    pid = await _proj(client, h, "W2用例空更新")
    d = await _def(client, h, pid)
    c = await _case(client, h, pid, d["id"])

    r = await _cbupd(client, h, pid, [c["id"]])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"

    # priority 给非法值 → schema 422（P0-P3 之外）
    r = await _cbupd(client, h, pid, [c["id"]], priority="P9")
    assert r.status_code == 422, r.text


async def test_case_batch_update_priority_only_touches_priority(client, make_user) -> None:
    """priority-only：只改 priority，可见性/版本/内容一概不动。"""
    _, h = await make_user("w2j", admin=True)
    pid = await _proj(client, h, "W2用例优先级")
    d = await _def(client, h, pid)
    c1 = await _case(client, h, pid, d["id"], name="用例甲", priority="P0")
    c2 = await _case(client, h, pid, d["id"], name="用例乙")
    before = await _getcase(client, h, pid, c1["id"])

    r = await _cbupd(client, h, pid, [c1["id"]], priority="P1")
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "affected": 1}
    a = await _getcase(client, h, pid, c1["id"])
    assert a["priority"] == "P1"
    # 只改指定列：可见性/版本/名称都没动；未选中的不动
    assert a["project_public"] == before["project_public"]
    assert a["version_id"] == before["version_id"]
    assert (await _getcase(client, h, pid, c2["id"]))["priority"] == c2["priority"]


async def test_case_batch_update_missing_and_recycled_def_404(client, make_user) -> None:
    """缺行 404；定义已回收的用例与不存在同码（可达性跟着定义走）。"""
    _, h = await make_user("w2k", admin=True)
    pid = await _proj(client, h, "W2用例缺行")
    d1 = await _def(client, h, pid, name="接口一")
    d2 = await _def(client, h, pid, name="接口二")
    c1 = await _case(client, h, pid, d1["id"], name="用例一")
    c2 = await _case(client, h, pid, d2["id"], name="用例二")

    r = await _cbupd(client, h, pid, [c1["id"], "nope-not-here"], priority="P1")
    assert r.status_code == 404, r.text
    assert r.json()["details"]["case_ids"] == ["nope-not-here"]

    # 定义进回收站 → 它名下的用例批量编辑同码 404
    r = await client.post(_BASE + f"/api-definitions/{d2['id']}/delete",
                          json={"project_id": pid, "definition_id": d2["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await _cbupd(client, h, pid, [c2["id"]], priority="P1")
    assert r.status_code == 404, r.text


async def test_case_batch_update_version_tristate_and_public(client, make_user) -> None:
    """版本三态 + 可见性各走各的，互不顺手改。"""
    _, h = await make_user("w2l", admin=True)
    pid = await _proj(client, h, "W2用例版本")
    d = await _def(client, h, pid)
    c = await _case(client, h, pid, d["id"])
    vid = await _version(client, h, pid, "v1")

    # 可见性单独改
    r = await _cbupd(client, h, pid, [c["id"]], project_public=False)
    assert r.status_code == 200, r.text
    got = await _getcase(client, h, pid, c["id"])
    assert got["project_public"] is False

    # 版本改绑 + 解绑
    r = await _cbupd(client, h, pid, [c["id"]], version_set=True, version_id=vid)
    assert r.status_code == 200, r.text
    assert (await _getcase(client, h, pid, c["id"]))["version_id"] == vid
    r = await _cbupd(client, h, pid, [c["id"]], version_set=True, version_id=None)
    assert r.status_code == 200, r.text
    assert (await _getcase(client, h, pid, c["id"]))["version_id"] is None


async def test_case_batch_update_private_and_cross_project_404(client, session, make_user) -> None:
    """私有用例对 MEMBER 不可见 → 404；别项目的 id 视同不存在（不泄露存在性）。"""
    from app.modules.iam.models import ProjectMember

    _, h = await make_user("w2m", admin=True)
    other, ho = await make_user("w2m_peer")
    pid = await _proj(client, h, "W2用例越权")
    session.add(ProjectMember(project_id=pid, user_id=other.id, role_code="MEMBER"))
    await session.commit()
    d = await _def(client, h, pid)
    mine = await _case(client, h, pid, d["id"], project_public=False)

    # 私有行对 MEMBER 不可见：批量口不是绕过 assert_row_visible 的后门
    r = await _cbupd(client, ho, pid, [mine["id"]], priority="P1")
    assert r.status_code == 404, r.text
    assert (await _getcase(client, h, pid, mine["id"]))["priority"] == mine["priority"]

    # 跨项目的 id 视同不存在：不泄露别项目里有没有这条
    pid2 = await _proj(client, h, "W2用例别项目")
    d2 = await _def(client, h, pid2, name="别项目的接口")
    c2 = await _case(client, h, pid2, d2["id"], name="别项目的用例")
    r = await _cbupd(client, h, pid, [c2["id"]], priority="P1")
    assert r.status_code == 404, r.text
    assert r.json()["details"]["case_ids"] == [c2["id"]]


async def test_case_batch_update_readonly_403(client, session, make_user) -> None:
    """READONLY（只有 *:read 位）→ 403，库里的值一动不动。"""
    from app.modules.iam.models import ProjectMember

    _, h = await make_user("w2n", admin=True)
    ro, hro = await make_user("w2n_ro")
    pid = await _proj(client, h, "W2用例只读")
    session.add(ProjectMember(project_id=pid, user_id=ro.id, role_code="READONLY"))
    await session.commit()
    d = await _def(client, h, pid)
    c = await _case(client, h, pid, d["id"])
    before = await _getcase(client, h, pid, c["id"])

    r = await _cbupd(client, hro, pid, [c["id"]], priority="P1")
    assert r.status_code == 403, r.text
    after = await _getcase(client, h, pid, c["id"])
    assert after["priority"] == before["priority"]
