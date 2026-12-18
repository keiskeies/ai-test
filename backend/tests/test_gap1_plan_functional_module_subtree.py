"""缺口①（2026-12-17）判据刀：计划内功能用例列表按**功能模块整棵子树**过滤。

钉的契约（lead 裁定的负向证明）：

1. **点父模块 ⇒ 含该模块及整棵子树的用例**。root 下有 child1、child1 下有 gc1；
   筛 module_id=root 必须同时拿到 root / child1 / gc1 三条，**不是**只拿 root 一条。
   变异靶：把 services 里的子树过滤改回单模块精确匹配（module_id ==）⇒ 子模块用例
   （child1/gc1）从结果里消失 ⇒ 本用例红。
2. **点叶子模块 ⇒ 只看到自己**。筛 module_id=gc1 只拿到 gc1 一条（root/child1 不在）。
3. **别的分支与未分组不受牵连**。筛 root 不拿到 other 分支、也不拿到未分组（module_id=None）。
4. **树空间正确**：functional_case.module_id 指向 functional_module 表；本刀**不得**复用
   _module_subtree_ids（那把 walk 的是 plan_module，id 空间不相交，套上去子树恒空=永远空列表）。
   本用例若绿，即证明走的是 functional_module 的 parent_id 链。
"""

from __future__ import annotations

from app.modules.functional.models import FunctionalCase, FunctionalModule

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _module(session, pid: str, *, mid: str, parent: str | None, name: str) -> None:
    session.add(FunctionalModule(id=mid, project_id=pid, parent_id=parent, name=name))
    await session.commit()


async def _case(session, pid: str, *, case_id: str, num: int, name: str,
                module_id: str | None) -> None:
    session.add(
        FunctionalCase(
            id=case_id, project_id=pid, num=num, name=name, template_id="tpl-gap1",
            module_id=module_id,
        )
    )
    await session.commit()


async def _link(client, h, pid: str, plan_id: str, subject_id: str):
    return await client.post(
        _BASE + f"/plans/{plan_id}/case-links",
        json={"project_id": pid, "subject_type": "functional_case", "subject_id": subject_id},
        headers=h,
    )


async def _list(client, h, pid: str, plan_id: str, **params):
    r = await client.get(
        _BASE + f"/plans/{plan_id}/functional-cases",
        params=[("project_id", pid)] + [(k, str(v)) for k, v in params.items()],
        headers=h,
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _seed_tree(client, session, make_user):
    """建 root → child1 → gc1 三层 + other 分支 + 未分组，各挂一条功能用例进计划。"""
    boss, hb = await make_user("gap1", admin=True)
    pid = await _proj(client, hb, "缺口①子树")
    await _module(session, pid, mid="root", parent=None, name="根模块")
    await _module(session, pid, mid="child1", parent="root", name="子模块")
    await _module(session, pid, mid="gc1", parent="child1", name="孙模块")
    await _module(session, pid, mid="other", parent=None, name="别的分支")
    await _case(session, pid, case_id="c-root", num=1, name="根用例", module_id="root")
    await _case(session, pid, case_id="c-child", num=2, name="子用例", module_id="child1")
    await _case(session, pid, case_id="c-gc", num=3, name="孙用例", module_id="gc1")
    await _case(session, pid, case_id="c-other", num=4, name="旁支用例", module_id="other")
    await _case(session, pid, case_id="c-unfiled", num=5, name="未分组用例", module_id=None)
    plan = await _plan(client, hb, pid, "缺口①计划")
    for cid in ("c-root", "c-child", "c-gc", "c-other", "c-unfiled"):
        r = await _link(client, hb, pid, plan["id"], cid)
        assert r.status_code in (200, 201), r.text
    return hb, pid, plan["id"]


async def test_parent_module_filter_includes_whole_subtree(client, session, make_user) -> None:
    """点 root ⇒ root/child1/gc1 三条都在（子树），不是只 root 一条。变异靶在这。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _list(client, hb, pid, plan_id, module_id="root")
    ids = {it["case_id"] for it in out["items"]}
    assert ids == {"c-root", "c-child", "c-gc"}, (
        "点父模块应含整棵子树（root+child1+gc1），实得 " + str(ids)
    )
    assert out["total"] == 3


async def test_leaf_module_filter_only_self(client, session, make_user) -> None:
    """点叶子 gc1 ⇒ 只 gc1 一条（root/child1 不在子树里）。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _list(client, hb, pid, plan_id, module_id="gc1")
    ids = {it["case_id"] for it in out["items"]}
    assert ids == {"c-gc"}, "叶子模块只应看到自己，实得 " + str(ids)
    assert out["total"] == 1


async def test_sibling_branch_and_unassigned_excluded(client, session, make_user) -> None:
    """点 root 不拿到 other 分支、也不拿到未分组（module_id=None）。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _list(client, hb, pid, plan_id, module_id="root")
    ids = {it["case_id"] for it in out["items"]}
    assert "c-other" not in ids, "别的分支不该进 root 子树"
    assert "c-unfiled" not in ids, "未分组不该进任何模块子树"


async def test_mid_module_filter_partial_subtree(client, session, make_user) -> None:
    """点中间层 child1 ⇒ child1+gc1，**不含** root（子树向下不含祖先）。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _list(client, hb, pid, plan_id, module_id="child1")
    ids = {it["case_id"] for it in out["items"]}
    assert ids == {"c-child", "c-gc"}, "中间层应含自己+后代、不含祖先，实得 " + str(ids)


# ─────────────────────────────────────────────────────────────────────────────
# 缺口① 第二步：主表（GET /plans/{id}/cases → plan_cases_by_type）按模块子树过滤。
# 这是功能用例页签**表格行**的真实读面（caseTabs.tsx:89 主表读 casesByType，
# :111 listFunctional 只建结论映射）。第一步的子树过滤在 plan_functional_case_list
# 上潜伏（前端零消费），第二步把同一把子树尺接到主表，才产生用户可见效果。
# ─────────────────────────────────────────────────────────────────────────────

async def _cases(client, h, pid: str, plan_id: str, **params):
    r = await client.get(
        _BASE + f"/plans/{plan_id}/cases",
        params=[("project_id", pid), ("type", "functional")]
        + [(k, str(v)) for k, v in params.items()],
        headers=h,
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_cases_by_type_parent_module_includes_subtree(client, session, make_user) -> None:
    """主表筛 root ⇒ 主表行含 root/child1/gc1（子树）。变异靶：不传 module_id ⇒ 不过滤红。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _cases(client, hb, pid, plan_id, module_id="root")
    ids = {it["subject_id"] for it in out["items"]}
    assert ids == {"c-root", "c-child", "c-gc"}, (
        "主表点父模块应含整棵子树，实得 " + str(ids)
    )
    assert out["total"] == 3


async def test_cases_by_type_leaf_module_only_self(client, session, make_user) -> None:
    """主表筛叶子 gc1 ⇒ 只 c-gc 一条。"""
    hb, pid, plan_id = await _seed_tree(client, session, make_user)
    out = await _cases(client, hb, pid, plan_id, module_id="gc1")
    ids = {it["subject_id"] for it in out["items"]}
    assert ids == {"c-gc"}, "主表叶子模块只应看到自己，实得 " + str(ids)
    assert out["total"] == 1


async def test_cases_by_type_module_filter_ignored_for_non_functional(client, session, make_user) -> None:
    """诚实口径：module_id 对非功能类型**忽略**（不静默撒谎）。接口页签传 module_id
    仍回全量接口用例——前端只在功能页签渲染模块入口，用户看不到矛盾态。"""
    from app.modules.api_test.models import ApiCase

    boss, hb = await make_user("gap1api", admin=True)
    pid = await _proj(client, hb, "缺口①非功能忽略")
    session.add(ApiCase(id="api-1", project_id=pid, definition_id="seed-def", name="接口用例"))
    await session.commit()
    plan = await _plan(client, hb, pid, "缺口①接口计划")
    r = await client.post(
        _BASE + f"/plans/{plan['id']}/case-links",
        json={"project_id": pid, "subject_type": "api_case", "subject_id": "api-1"},
        headers=hb,
    )
    assert r.status_code == 201, r.text
    # 接口页签 + 一个根本不存在的 module_id ⇒ 仍回全量（module_id 被忽略，不 404 不过滤）
    r = await client.get(
        _BASE + f"/plans/{plan['id']}/cases",
        params={"project_id": pid, "type": "api", "module_id": "no-such-module"},
        headers=hb,
    )
    assert r.status_code == 200, r.text
    out = r.json()
    ids = {it["subject_id"] for it in out["items"]}
    assert ids == {"api-1"}, "非功能类型应忽略 module_id 回全量，实得 " + str(ids)

