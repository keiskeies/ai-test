"""D332 判据刀：接口域批量运营（批量编辑 / 批量移模块 / 批量执行）。

对照审计 §A22/A23（MeterSphere v2.10 的 `/api/definition/batch/edit`、`batch/move`、
`/api/case/run` 批量入口）。钉的契约分三组：

批量编辑 `POST /api-definitions/batch-update`
1. 只给 project_id + ids → 422 `empty_update`；**只给 tags_add=[] 也算没给**（它什么都
   改不了，此时回 affected=N 是说假话）。
2. 重复 id → 422 且一行不改。
3. 缺行/已回收 → 404 且 `details.definition_ids` 列出缺的 id，**整批一行都不动**。
4. 私有的定义对 MEMBER 不可见 → 404，批量口不是越权后门。
5. 改成的每一行 `version` 都 +1（乐观锁：批量不 bump，下一次单条保存会静默覆盖这次批量）。
6. 标签是增删不是覆盖：同行原有标签必须留着；`tags_remove` 把全部标签删光后是 null。
7. `version_set=true` + `version_id=null` 解绑版本；不传 `version_set` 时版本不动。

批量移模块 `POST /api-definitions/batch-move`
8. 目标模块不属于本项目 → 404（否则批量移动是往别人项目塞东西的后门）。
9. 正常移动后 `version` 同样 +1；`module_id=null` = 移到未分类。

批量执行 `POST /api-cases/batch-run`
10. 预检全有或全无：重复 id 422；含不存在/已回收 404 且**一条 run 都不落**；
    统一环境解析不出 404。
11. 逐条进行 + `len(runs) + len(failed) == 请求条数`：勾 2 条就跑 2 条，每条各自有 run_id。
12. 执行期失败逐条回报：某条引用了未定义变量 → 那条进 `failed`（code=validation_error），
    **另一条的 run 仍留在库里**（同步执行、真实发过请求，回滚库会得到「外部有副作用而
    库里查无此次」，比半批更糟）。
13. trigger 走入口口径（manual），与单条 `api_case_run` 同一条执行链。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI

_BASE = "/api/v1"


def _make_target():
    app = FastAPI()

    @app.get("/ping")
    async def ping(q: str = ""):
        return {"pong": True, "q": q}

    return app


TARGET = _make_target()


def _inject() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: httpx.ASGITransport(app=TARGET))


def _reset() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, user_id: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{user_id}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _def(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "name": kw.pop("name", "登录接口"), "method": "GET",
            "path": "/ping"}
    body.setdefault("request", {"method": "GET", "url": "http://target/ping",
                                "params": [["q", "hi"]],
                                "assertions": [{"type": "status_code", "expected": 200}]})
    body.update(kw)
    r = await client.post(_BASE + "/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _getdef(client, h, pid: str, did: str) -> dict:
    r = await client.get(_BASE + f"/api-definitions/{did}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _module(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/api-modules", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, did: str, **kw) -> str:
    body = {"project_id": pid, "definition_id": did, "name": kw.pop("name", "用例")}
    body.update(kw)
    r = await client.post(_BASE + "/api-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _committed_run_ids(engine, pid: str) -> set[str]:
    """从**另一条连接**数已落库的 api_case run。

    为什么不能只用 client/session 数：conftest 把 `get_db` 覆盖成测试自己的 session，
    而那条 session 与断言用的是同一条——flush 而未 commit 的行在同一条连接上照样读得到。
    于是「更早那条的 run 必须已落库」这条断言对「有没有 commit」完全瞎（我实测把
    `_run_case_once` 的 commit 摘掉，四条批量执行用例全绿）。换一条连接数就只剩
    **已提交**的行：READ COMMITTED 下未提交的东西对新连接不可见，这条腿才有判据。
    """
    from sqlalchemy import text

    async with engine.connect() as c:
        rows = (await c.execute(
            text("SELECT id FROM run_record WHERE subject_type='api_case' AND project_id=:p"),
            {"p": pid})).fetchall()
    return {r[0] for r in rows}


async def _version(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ══════════════════ 批量编辑 ══════════════════


async def test_batch_update_rejects_nothing_to_do(client, make_user) -> None:
    """空更新 422：字段全缺、以及「只给 tags_add=[]」这两种都必须拒。"""
    _, h = await make_user("d332a", admin=True)
    pid = await _proj(client, h, "D332空更新")
    d = await _def(client, h, pid)
    ids = [d["id"]]

    r = await client.post(_BASE + "/api-definitions/batch-update",
                          json={"project_id": pid, "definition_ids": ids}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"

    # 空列表按「没给」处理：它加不了任何标签，回 affected=1 就是在说假话
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "tags_add": []}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"


async def test_batch_update_duplicate_ids_422_and_touches_nothing(client, make_user) -> None:
    _, h = await make_user("d332b", admin=True)
    pid = await _proj(client, h, "D332重复")
    d = await _def(client, h, pid)
    before = await _getdef(client, h, pid, d["id"])

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d["id"], d["id"]], "project_public": False},
        headers=h)
    assert r.status_code == 422, r.text
    after = await _getdef(client, h, pid, d["id"])
    assert after["project_public"] == before["project_public"]
    assert after["version"] == before["version"]


async def test_batch_update_missing_id_404_lists_it_and_writes_nothing(client, make_user) -> None:
    """分母是用户勾的那批：缺一条就整批不动，且要指名是哪条。"""
    _, h = await make_user("d332c", admin=True)
    pid = await _proj(client, h, "D332缺行")
    d1 = await _def(client, h, pid, name="接口一")
    d2 = await _def(client, h, pid, name="接口二")
    before1 = await _getdef(client, h, pid, d1["id"])

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d1["id"], "nope-not-here"],
        "project_public": False}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["details"]["definition_ids"] == ["nope-not-here"]

    # 整批一行都不动（含那条存在的）
    after1 = await _getdef(client, h, pid, d1["id"])
    assert after1["project_public"] == before1["project_public"]
    assert after1["version"] == before1["version"]
    assert (await _getdef(client, h, pid, d2["id"]))["project_public"] is True

    # 回收站里的算「不存在」：与单条读链同码同口径
    r = await client.post(_BASE + f"/api-definitions/{d2['id']}/delete",
                          json={"project_id": pid, "definition_id": d2["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d2["id"]], "project_public": False}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["details"]["definition_ids"] == [d2["id"]]


async def test_batch_update_private_row_invisible_to_member(client, make_user) -> None:
    """私有定义对 MEMBER 不可见：批量口不是绕过 assert_row_visible 的后门。"""
    _, h = await make_user("d332d", admin=True)
    other, ho = await make_user("d332d_peer")
    pid = await _proj(client, h, "D332越权")
    await _member(client, h, pid, other.id, "MEMBER")
    mine = await _def(client, h, pid, name="我的私有接口", project_public=False)

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [mine["id"]], "project_public": True}, headers=ho)
    assert r.status_code == 404, r.text
    assert await _getdef(client, h, pid, mine["id"]) is not None
    assert (await _getdef(client, h, pid, mine["id"]))["project_public"] is False


async def test_batch_update_bumps_optimistic_version(client, make_user) -> None:
    """每一行 version +1：批量不 bump，下一次单条保存会静默覆盖这次批量。"""
    _, h = await make_user("d332e", admin=True)
    pid = await _proj(client, h, "D332乐观锁")
    d1 = await _def(client, h, pid, name="接口一")
    d2 = await _def(client, h, pid, name="接口二")
    v1, v2 = d1["version"], d2["version"]

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d1["id"], d2["id"]], "project_public": False},
        headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "affected": 2}
    assert (await _getdef(client, h, pid, d1["id"]))["version"] == v1 + 1
    assert (await _getdef(client, h, pid, d2["id"]))["version"] == v2 + 1
    assert (await _getdef(client, h, pid, d1["id"]))["project_public"] is False


async def test_batch_update_tags_are_add_remove_not_overwrite(client, make_user) -> None:
    """标签增删：原有标签必须留着；删光后是 null；版本号也 bump。"""
    _, h = await make_user("d332f", admin=True)
    pid = await _proj(client, h, "D332标签")
    d1 = await _def(client, h, pid, name="带标签接口", tags=["回归", "冒烟"])
    d2 = await _def(client, h, pid, name="另一个接口")
    assert (await _getdef(client, h, pid, d1["id"]))["tags"] == ["回归", "冒烟"]

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d1["id"], d2["id"]], "tags_add": ["核心"]},
        headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d1["id"]))["tags"] == ["回归", "冒烟", "核心"]
    assert (await _getdef(client, h, pid, d2["id"]))["tags"] == ["核心"]

    # 只删「回归」：另一条标签不许被顺手清掉（覆盖写法的失败形状）
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d1["id"]], "tags_remove": ["回归"]}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d1["id"]))["tags"] == ["冒烟", "核心"]

    # 删光 = null（不是空串），与 split/join_tags 口径一致
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": [d2["id"]], "tags_remove": ["核心"]}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d2["id"]))["tags"] == []


async def test_batch_update_version_tristate(client, make_user) -> None:
    """版本三态与单条 PATCH 同尺：`version_set` 才是哨兵，裸 version_id 等于「没给」。

    第一条断言钉的是我自己最容易写歪的地方：若把 empty_update 判据写成「给了 version_id
    就算有改动」，`{version_id: v}`（没带 version_set）会回 affected=1 却什么都没改——
    单条 PATCH 在这种入参下同样不动版本（services.py 只认 version_set），两处不许分叉。"""
    _, h = await make_user("d332g", admin=True)
    pid = await _proj(client, h, "D332版本三态")
    v = await _version(client, h, pid, "v1.0")
    d = await _def(client, h, pid, name="接口")
    ids = [d["id"]]

    # 裸 version_id = 没给：单独到场时仍是空更新（认它＝回 affected=1 却什么都没改）
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "version_id": v}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"

    # 改公开性不能顺手把版本清掉
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "project_public": False}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d["id"]))["version_id"] is None

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "version_set": True,
        "version_id": v}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d["id"]))["version_id"] == v

    # 别的项目的版本 id 必须被挡：批量口不能把别人的版本绑上来（assert_version 的 422 口径）
    other_pid = await _proj(client, h, "D332版本三态-另一项目")
    other_v = await _version(client, h, other_pid, "别人的版本")
    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "version_set": True,
        "version_id": other_v}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "unknown_version"
    assert (await _getdef(client, h, pid, d["id"]))["version_id"] == v

    r = await client.post(_BASE + "/api-definitions/batch-update", json={
        "project_id": pid, "definition_ids": ids, "version_id": None, "version_set": True},
        headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d["id"]))["version_id"] is None


# ══════════════════ 批量移模块 ══════════════════


async def test_batch_move_happy_path_bumps_version(client, make_user) -> None:
    _, h = await make_user("d332h", admin=True)
    pid = await _proj(client, h, "D332移模块")
    mid = await _module(client, h, pid, "订单")
    d1 = await _def(client, h, pid, name="接口一")
    d2 = await _def(client, h, pid, name="接口二")

    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": [d1["id"], d2["id"]], "module_id": mid}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "moved": 2}
    a1 = await _getdef(client, h, pid, d1["id"])
    assert a1["module_id"] == mid and a1["version"] == d1["version"] + 1
    assert (await _getdef(client, h, pid, d2["id"]))["module_id"] == mid

    # module_id=null = 移到未分类（与单条 PATCH 同口径）
    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": [d1["id"]], "module_id": None}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _getdef(client, h, pid, d1["id"]))["module_id"] is None


async def test_batch_move_rejects_foreign_module_and_bad_ids(client, make_user) -> None:
    """跨项目模块 404（否则批量移动是往别人项目塞东西的后门）；缺行/重复同尺。"""
    _, h = await make_user("d332i", admin=True)
    pid = await _proj(client, h, "D332移模块越权")
    other_pid = await _proj(client, h, "D332移模块另一项目")
    other_mid = await _module(client, h, other_pid, "别人的模块")
    d = await _def(client, h, pid, name="接口")

    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": [d["id"]], "module_id": other_mid}, headers=h)
    assert r.status_code == 404, r.text
    assert (await _getdef(client, h, pid, d["id"]))["module_id"] is None

    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": [d["id"], d["id"]], "module_id": None}, headers=h)
    assert r.status_code == 422, r.text

    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": ["nope"], "module_id": None}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["details"]["definition_ids"] == ["nope"]


async def test_batch_move_private_row_invisible_to_member(client, make_user) -> None:
    _, h = await make_user("d332j", admin=True)
    other, ho = await make_user("d332j_peer")
    pid = await _proj(client, h, "D332移模块越权2")
    await _member(client, h, pid, other.id, "MEMBER")
    mid = await _module(client, h, pid, "订单")
    mine = await _def(client, h, pid, name="私有接口", project_public=False)

    r = await client.post(_BASE + "/api-definitions/batch-move", json={
        "project_id": pid, "definition_ids": [mine["id"]], "module_id": mid}, headers=ho)
    assert r.status_code == 404, r.text
    assert (await _getdef(client, h, pid, mine["id"]))["module_id"] is None


# ══════════════════ 批量执行 ══════════════════


async def test_batch_run_executes_every_case(client, make_user) -> None:
    """勾 2 条跑 2 条：每条各自有 run、runs+failed 等于请求条数、trigger=manual。"""
    _inject()
    try:
        _, h = await make_user("d332k", admin=True)
        pid = await _proj(client, h, "D332批量跑")
        d1 = await _def(client, h, pid, name="接口一")
        d2 = await _def(client, h, pid, name="接口二")
        c1 = await _case(client, h, pid, d1["id"], name="用例一")
        c2 = await _case(client, h, pid, d2["id"], name="用例二")

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [c1, c2]}, headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["failed"] == []
        assert len(body["runs"]) == 2
        assert {x["case_id"] for x in body["runs"]} == {c1, c2}
        for one in body["runs"]:
            assert one["ok"] and one["passed"] and one["status"] == 200
            assert one["run_status"] == "passed"
        assert len({x["run_id"] for x in body["runs"]}) == 2, "每条各自一个 run"

        rows = (await client.get(_BASE + "/runs", params={
            "project_id": pid, "subject_type": "api_case"}, headers=h)).json()["items"]
        assert len(rows) == 2
        assert {r_["trigger"] for r_ in rows} == {"manual"}
        assert {r_["subject_name"] for r_ in rows} == {"用例一", "用例二"}
    finally:
        _reset()


async def test_batch_run_precheck_is_all_or_nothing(client, make_user) -> None:
    """预检段拒的批次一条 run 都不落：重复 422、缺行 404（列名）、环境 404。"""
    _inject()
    try:
        _, h = await make_user("d332l", admin=True)
        pid = await _proj(client, h, "D332批量预检")
        d = await _def(client, h, pid)
        cid = await _case(client, h, pid, d["id"])

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [cid, cid]}, headers=h)
        assert r.status_code == 422, r.text

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [cid, "nope"]}, headers=h)
        assert r.status_code == 404, r.text
        assert r.json()["details"]["case_ids"] == ["nope"]

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [cid], "env_id": "nope-env"}, headers=h)
        assert r.status_code == 404, r.text

        rows = (await client.get(_BASE + "/runs", params={
            "project_id": pid, "subject_type": "api_case"}, headers=h)).json()["items"]
        assert rows == [], "被预检拦下的批次不许留 run_record"
    finally:
        _reset()


async def test_batch_run_reports_per_item_failure_without_losing_earlier_runs(
    client, engine, make_user) -> None:
    """执行期失败逐条回报，且更早那条的 run 必须留在库里（同步执行已真实发过请求）。"""
    _inject()
    try:
        _, h = await make_user("d332m", admin=True)
        pid = await _proj(client, h, "D332逐条失败")
        d1 = await _def(client, h, pid, name="能跑的")
        d2 = await _def(client, h, pid, name="引用未定义变量的")
        c1 = await _case(client, h, pid, d1["id"], name="能跑的用例")
        # 覆盖层引用了没有定义的变量：这类事实只有渲染变量那一刻才知道 → 执行期失败。
        # 变量名必须 ASCII——shared/vars.py 的 _PAT 只认 [A-Za-z_][A-Za-z0-9_]*，
        # 写成中文占位符不会被识别，整条用例会「意外跑通」而这一腿变成死断言。
        # （另一条设想「定义没 request 所以不可执行」在这条腿上走不通：
        #   api_case_create 对那种定义当场 422，根本建不出用例。）
        c2 = await _case(client, h, pid, d2["id"], name="缺变量的用例",
                         request={"params": [["q", "${d332_not_defined}"]]})

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [c1, c2]}, headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        assert len(body["runs"]) + len(body["failed"]) == 2
        assert body["runs"][0]["case_id"] == c1 and body["runs"][0]["passed"] is True
        assert [f["case_id"] for f in body["failed"]] == [c2]
        assert body["failed"][0]["code"] == "validation_error"
        assert "缺少变量" in body["failed"][0]["message"]

        # 判定走第二条连接：只认已提交的行（见 _committed_run_ids 的实测记录）
        committed = await _committed_run_ids(engine, pid)
        assert committed == {body["runs"][0]["run_id"]},             "逐条执行必须在每条跑完就 commit：失败条之前的 run 不许还悬在未提交事务里"
    finally:
        _reset()


async def test_batch_run_respects_visibility_and_permission(client, session, make_user) -> None:
    """READONLY 403；私有用例对 MEMBER 不可见 → 整批 404 且不落 run。"""
    from app.modules.iam.models import ProjectMember

    _inject()
    try:
        _, hroot = await make_user("d332n_root", admin=True)
        ro, hro = await make_user("d332n_ro")
        mem, hmem = await make_user("d332n_mem")
        pid = await _proj(client, hroot, "D332批量权限")
        session.add_all([
            ProjectMember(project_id=pid, user_id=ro.id, role_code="READONLY"),
            ProjectMember(project_id=pid, user_id=mem.id, role_code="MEMBER"),
        ])
        await session.commit()
        d = await _def(client, hroot, pid)
        cid = await _case(client, hroot, pid, d["id"], name="用例", project_public=False)

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [cid]}, headers=hro)
        assert r.status_code == 403, r.text

        r = await client.post(_BASE + "/api-cases/batch-run", json={
            "project_id": pid, "case_ids": [cid]}, headers=hmem)
        assert r.status_code == 404, r.text

        rows = (await client.get(_BASE + "/runs", params={
            "project_id": pid, "subject_type": "api_case"}, headers=hroot)).json()["items"]
        assert rows == []
    finally:
        _reset()
