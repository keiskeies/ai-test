"""D318：项目应用开关必须有真消费方（本轮兑现 share.enable）。

第 9 刀（D199）落地 8 个开关时台账就写着「仍缺：bug.sync/mock/share/minder 等开关的消费者」，
于是设置页上那行「允许生成报告/文档分享链接」从 D199 挂到 D318 都没人兑现——
这就是本仓一直钉的假控件：文案承诺，无人兑现。本轮把承诺接上，并把兑现不了的键删掉。

钉的五件事（每条都对应一个「去掉实现必红」的靶）：
① share.enable 默认关 → POST /share-links 409 application_disabled，且**库里没多出链接**
   （拒绝必须发生在写库之前，否则回执 409 而链接已生成 = 更坏）。
② 开开关后能建（正反两面都实测，别只测拦截那一面）。
③ 只拦新建：关掉开关后，已建好的链接必须可读、可列、可吊销——
   关开关 ≠ 批量吊销别人已经发出去的链接。
④ 菜单读取口对所有项目角色可用（壳每次进项目都要读，读不到就静默全开 = 悄悄失效）；
   已删的 bug.sync 再 PATCH 必须 422 unknown_application（证明是真删，不是前端藏起来）。
⑤ 开关拦在目标解析之后：项目关掉分享时，拿别的项目的报告 id 来建仍然 404
   （越界哨兵不能被 409 盖掉——两个轴各答各的问题）。
"""
from __future__ import annotations

from app.core.permissions import match_perm
from app.modules.execution.models import RunRecord
from app.modules.iam.roles import BUILTIN_ROLES

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _set(client, h, pid: str, key: str, enabled: bool) -> None:
    r = await client.patch(_BASE + "/project-applications/" + key,
                           json={"project_id": pid, "key": key, "enabled": enabled}, headers=h)
    assert r.status_code == 200, r.text


def _run(session, pid: str, uid: str, rid: str) -> None:
    session.add(RunRecord(
        id=rid, project_id=pid, subject_type="scenario", subject_id="s-d318",
        subject_name="D318 场景", trigger="manual", status="passed", elapsed_ms=10,
        stats={"total": 1, "pass": 1}, created_by=uid,
        summary_graph={"version": 1, "nodes": []}))


async def _link_count(client, h, pid: str) -> int:
    r = await client.get(_BASE + "/share-links", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return len(r.json()["items"])


async def test_share_disabled_rejects_before_writing(client, session, make_user) -> None:
    boss, h = await make_user("d318a", admin=True)
    pid = await _proj(client, h, "D318默认关")
    _run(session, pid, boss.id, "r-d318-a")
    await session.commit()

    # 默认关（代码默认，没建覆盖行也要拦）
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-d318-a",
    }, headers=h)
    assert c.status_code == 409, c.text
    assert c.json()["code"] == "application_disabled"
    assert c.json()["details"] == {"key": "share.enable"}
    assert "分享链接" in c.json()["message"], c.json()   # 人话说清是哪个开关
    assert await _link_count(client, h, pid) == 0        # 拒绝发生在写库之前

    # 开开关 → 同一条请求就该成功（反面对照：不许把「关」修成「谁都建不了」）
    await _set(client, h, pid, "share.enable", True)
    ok = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-d318-a",
    }, headers=h)
    assert ok.status_code == 201, ok.text
    assert await _link_count(client, h, pid) == 1


async def test_share_switch_only_gates_new_links(client, session, make_user) -> None:
    """关开关 ≠ 吊销已发出去的链接：公开解析、列表、吊销三条路都不受影响。"""
    boss, h = await make_user("d318b", admin=True)
    pid = await _proj(client, h, "D318只拦新建")
    _run(session, pid, boss.id, "r-d318-b")
    await session.commit()
    await _set(client, h, pid, "share.enable", True)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-d318-b",
    }, headers=h)
    assert c.status_code == 201, c.text
    sid, token = c.json()["id"], c.json()["token"]

    await _set(client, h, pid, "share.enable", False)
    pub = await client.get(_BASE + "/share/" + token)   # 不带 Authorization
    assert pub.status_code == 200, pub.text
    assert pub.json()["title"] == "D318 场景"
    assert await _link_count(client, h, pid) == 1
    again = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-d318-b",
    }, headers=h)
    assert again.status_code == 409                     # 新建仍拦
    assert await _link_count(client, h, pid) == 1       # 但没顺手多建，也没顺手删
    rv = await client.post(_BASE + f"/share-links/{sid}/revoke",
                           json={"project_id": pid}, headers=h)
    assert rv.status_code == 200, rv.text               # 吊销是清理动作，不许被开关挡住


async def test_switch_disabled_keeps_cross_project_404(client, session, make_user) -> None:
    """开关（409）不许盖掉越界哨兵（404）：两个轴各答各的问题。

    A 项目关掉分享后，拿 B 项目的报告 id 到 A 项目建链——若开关先于目标解析，
    这里会回 409「项目没开分享」，D202 那条跨项目断言就永远是绿的假绿。
    """
    boss, h = await make_user("d318e", admin=True)
    pid = await _proj(client, h, "D318关分享")
    pid2 = await _proj(client, h, "D318另一项目")
    _run(session, pid2, boss.id, "r-d318-e")
    await session.commit()   # 报告属于 pid2，pid 的 share.enable 保持默认关
    r = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-d318-e",
    }, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found", r.json()


async def test_switch_read_available_to_every_project_role(client, make_user) -> None:
    """壳每次进项目都读一次开关来决定菜单——某个角色读不到就是那条腿静默失效。"""
    _, h = await make_user("d318c", admin=True)
    pid = await _proj(client, h, "D318读取口")
    for role in BUILTIN_ROLES:
        assert match_perm(set(role["perms"]), "project:application:read"), role["code"]
    who, uh = await make_user("d318m")
    r = await client.put(_BASE + f"/projects/{pid}/members/{who.id}",
                         json={"role_code": "READONLY"}, headers=h)
    assert r.status_code == 200, r.text
    got = await client.get(_BASE + "/project-applications", params={"project_id": pid}, headers=uh)
    assert got.status_code == 200, got.text
    items = {x["key"]: x for x in got.json()["items"]}
    # 菜单筛子要的七个键一个都不能少（少一个 = 那一类页面在前端恒按「开」渲染）
    for key in ("api.test", "ui.test", "testplan.enable", "mock.enable",
                "share.enable", "minder.enable", "functional.re_review"):
        assert key in items, key
    # 只读角色读得到，但改不动（写口仍是 update 位，别把菜单读取顺手做成后门）
    assert (await client.patch(_BASE + "/project-applications/mock.enable",
                               json={"project_id": pid, "key": "mock.enable", "enabled": True},
                               headers=uh)).status_code == 403


async def test_bug_sync_switch_is_gone(client, make_user) -> None:
    """缺陷三方同步：本平台没有 Jira/禅道 同步器，开关打开也没人读 → 删掉。

    2026-11-24 已裁过「没有第三方同步就没有写入方，不做死列」（缺陷平台列同口径），
    开关同理。这条钉的是「真删」：列表里没有，再 PATCH 也必须 422——
    只在前端藏起来而键还在，就是换个地方继续作承诺。
    """
    _, h = await make_user("d318d", admin=True)
    pid = await _proj(client, h, "D318删键")
    items = await client.get(_BASE + "/project-applications", params={"project_id": pid}, headers=h)
    keys = [x["key"] for x in items.json()["items"]]
    assert "bug.sync" not in keys, keys
    assert all("Jira" not in x["description"] for x in items.json()["items"]), keys
    bad = await client.patch(_BASE + "/project-applications/bug.sync",
                             json={"project_id": pid, "key": "bug.sync", "enabled": True}, headers=h)
    assert bad.status_code == 422 and bad.json()["code"] == "unknown_application", bad.text
