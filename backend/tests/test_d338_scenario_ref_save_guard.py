"""D338 ③：跨图校验接进**保存面**（HTTP 门的落库后果，连本机 MySQL）。

三层分工（口径同 test_d338_scenario_ref_db.py 的模块头）：
  - `test_d338_scenario_ref_graph.py` = 四条跨图守卫的纯函数语义；
  - `test_d338_scenario_engine.py` / `_ref_db.py` = 执行期（handler 与真解析）；
  - 本文件 = 保存、调试、回收、彻底删除、批量、反查这六个出口各自的口径。

为什么这些判据必须走 HTTP：`check_scenario_refs` 是纯函数，纯函数层只能证明「它算得出
issue」。真正会坏掉的是接线：校验挂在哪一行（赋值之前还是之后）、回收站里的子场景算不算
引用、批量给不给 force、没有 scenario:read 的人能不能说清被谁引用——这四件事纯函数层看不见，
只有从 HTTP 打进去才量得到。

正对照口径（记忆 第 9/21/26 条）：每个 422/409 旁边都有一次同端点的成功调用，每个
「明细为空」旁边都有一道证明权限位真的缺席的 403。缺席断言只证明「这一路没跑到」，
不证明「规则生效」。
"""
from __future__ import annotations

import asyncio
import time

import pytest
from fakeredis import FakeAsyncRedis

from app.core.eventbus import init_bus
from app.modules.execution.models import RunRecord
from app.modules.iam.models import RoleTemplate
from app.modules.scenario.graph import MAX_EXPANSION, MAX_KEY_LENGTH
from app.modules.scenario.models import Scenario


@pytest.fixture()
def fake_bus():
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


# —— 脚手架 ——————————————————————————————————————————


def node(key, kind, *, config=None, ref=None, children=None, **extra) -> dict:
    n = {"key": key, "kind": kind, "name": key, "ref": ref,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


def graph(*nodes) -> dict:
    return {"version": 1, "nodes": list(nodes)}


def leaf(key="c.ping"):
    """子场景里最省事的一步：不联网、config 齐全，validate 不会顺手报缺配置。"""
    return graph(node(key, "sleep", config={"ms": 1}))


def refs(key, ref):
    """只有一步「引用某场景」的图。"""
    return graph(node(key, "scenario", ref=ref))


async def _proj(client, h, name) -> str:
    return (await client.post("/api/v1/projects", json={"name": name}, headers=h)).json()["id"]


async def _scene(client, h, pid, name, g, **kw) -> str:
    r = await client.post("/api/v1/scenarios", headers=h,
                          json={"project_id": pid, "name": name, "step_graph": g, **kw})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _row(client, h, pid, sid) -> dict:
    r = await client.get(f"/api/v1/scenarios/{sid}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _recycled_ids(client, h, pid) -> set[str]:
    r = await client.get("/api/v1/scenarios", headers=h,
                         params={"project_id": pid, "recycled": True})
    assert r.status_code == 200, r.text
    return {i["id"] for i in r.json()["items"]}


async def _status(client, h, pid, sid) -> str:
    return "recycled" if sid in await _recycled_ids(client, h, pid) else "normal"


async def _recycle(client, h, pid, sid, **kw) -> None:
    r = await client.post(f"/api/v1/scenarios/{sid}/delete", headers=h,
                          json={"project_id": pid, **kw})
    assert r.status_code == 200, r.text


async def _wait_run(session, run_id, timeout=20.0) -> str:
    """调试正对照真入队（inline 起协程），不等它就等于把一条在跑的 run 留给下一条用例。"""
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        rec = await session.get(RunRecord, run_id)
        await session.refresh(rec)
        if rec.status in ("passed", "failed", "error", "cancelled", "fake_error"):
            return rec.status
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("run 未在 " + str(timeout) + "s 内进入终态：" + rec.status)
        await asyncio.sleep(0.05)


async def _legacy_pair(session, pid, *, tag="legacy") -> tuple[str, str]:
    """绕开保存面直接落一对互相引用的行（模拟护栏上线之前存下的老数据）。

    必须 ORM 直插：HTTP 建不出环（第二刀就被 422 拦），而「老数据里的环」正是保存期跨图
    校验唯一还能在**新建**时看到环的场合——也是运行时那套第三道尺存在的理由。
    """
    a, b = tag + "-a", tag + "-b"
    session.add(Scenario(id=a, project_id=pid, name=tag + "甲", status="normal",
                         step_graph=refs("n.a", b), step_count=1, version=1))
    session.add(Scenario(id=b, project_id=pid, name=tag + "乙", status="normal",
                         step_graph=refs("n.b", a), step_count=1, version=1))
    await session.commit()
    return a, b


# ────────────── ① 保存期把跨图四条接上 ──────────────


async def test_create_referencing_a_legacy_cycle_is_422(client, make_user, session) -> None:
    """新建场景引用「库里已有的环」→ 422 点名 scenario_ref_cycle。

    这是 create 路径唯一能看到环的形状（self_id 为空，草稿里指不回自己）。它证明的是接线
    本身生效：`_validate_for_save` 真拿到了别的场景的图。正对照同端点引用一条无环叶子——
    同一个 hook、同一段代码，那条必须 201。
    """
    _u, h = await make_user("d338c1", admin=True)
    pid = await _proj(client, h, "d338c1")
    a, _b = await _legacy_pair(session, pid, tag="cyc")

    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "踩进环里", "step_graph": refs("s.go", a)})
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "validation_error", body
    issues = body["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_cycle"], issues
    assert a in issues[0]["message"], "文案要给出环路径，用户才有的可解"
    assert "子场景必须是 DAG" in issues[0]["message"]

    ok = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "引用干净叶子",
        "step_graph": refs("s.go", await _scene(client, h, pid, "干净叶子", leaf()))})
    assert ok.status_code == 201, ok.text


async def test_create_referencing_recycled_child_is_unresolved(client, make_user) -> None:
    """引用回收站里的场景在**保存期**就报 unresolved，不等运行时替它兜。

    `_sub_graph_hook` 只捞 status=normal，所以回收的子场景折成非 dict →
    scenario_ref_unresolved，与运行时 `scenario_resolve` 的 not_found 同一口径。正对照是同一次
    恢复之后再存一次：同一个 ref、同一份图，恢复之后必须 201——否则上一条只证明了
    「这个 ref 一律存不进去」。
    """
    _u, h = await make_user("d338c2", admin=True)
    pid = await _proj(client, h, "d338c2")
    kid = await _scene(client, h, pid, "会被回收的子场景", leaf())

    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·回收前", "step_graph": refs("s.kid", kid)})
    assert r.status_code == 201, r.text

    await _recycle(client, h, pid, kid, force=True)  # 已被上面那个父引用 → 只能 force
    r2 = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·回收后", "step_graph": refs("s.kid", kid)})
    assert r2.status_code == 422, r2.text
    issues = r2.json()["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_unresolved"], issues
    assert "s.kid" in issues[0]["message"]

    assert (await client.post(f"/api/v1/scenarios/{kid}/restore",
                              json={"project_id": pid}, headers=h)).status_code == 200
    ok = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·恢复后", "step_graph": refs("s.kid", kid)})
    assert ok.status_code == 201, ok.text


async def test_create_referencing_another_project_is_unresolved(client, make_user) -> None:
    """别项目的场景 id 也是「取不到」：跨项目引用不是一种合法引用。

    hook 按 project_id 过滤，所以这格落 None → unresolved。为什么单独一条而不并入回收站那条：
    两条走的是同一个 None，但**用户看到的成因不同**（一个能靠恢复解决、一个永远解决不了），
    口径必须分别钉住；否则以后有人「顺手」放宽 hook 的项目过滤，只有这条会红。
    """
    _u, h = await make_user("d338c3", admin=True)
    pid_a = await _proj(client, h, "d338c3-a")
    pid_b = await _proj(client, h, "d338c3-b")
    foreign = await _scene(client, h, pid_b, "别项目的子场景", leaf())

    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid_a, "name": "跨项目引用", "step_graph": refs("s.f", foreign)})
    assert r.status_code == 422, r.text
    assert [i["code"] for i in r.json()["details"]["issues"]] == ["scenario_ref_unresolved"]

    ok = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid_b, "name": "同项目引用", "step_graph": refs("s.f", foreign)})
    assert ok.status_code == 201, ok.text


async def test_create_over_expansion_is_422(client, make_user) -> None:
    """外层循环 × 子场景内部最坏 > 上限拦下；少一档必须存得下（分母正对照）。

    25×30=750 越界、16×30=480 合法——同一个子场景 B，只改父里的 max_iter，两个结论互为
    对照。这条也钉住「只用 max_iter 算」：保存期没有任何调用点提供 dataset_rows（图里没有
    数据集步骤），若哪天有人拿行数当因子，16×30 那一半会先红。
    """
    _u, h = await make_user("d338c4", admin=True)
    pid = await _proj(client, h, "d338c4")
    kid = await _scene(client, h, pid, "内含循环的子场景", graph(
        node("cl", "loop", config={"mode": "count", "max_iter": 30},
             children=[node("cl.s", "sleep", config={"ms": 1})])))

    async def _mk(name: str, iters: int):
        return await client.post("/api/v1/scenarios", headers=h, json={
            "project_id": pid, "name": name,
            "step_graph": graph(node("lp", "loop",
                                     config={"mode": "count", "max_iter": iters},
                                     children=[node("lp.kid", "scenario", ref=kid)]))})

    bad = await _mk("外层太大", MAX_EXPANSION // 20)
    assert bad.status_code == 422, bad.text
    issues = bad.json()["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_expansion"], issues
    assert str(MAX_EXPANSION) in issues[0]["message"]
    good = await _mk("外层刚好", MAX_EXPANSION // 30)
    assert good.status_code == 201, good.text


async def test_create_with_composed_key_overflow_is_422(client, make_user) -> None:
    """组合键超长 / 超段数各拦一次，且各自有「刚好合法」的对照。

    单图里两个 key 都合规（子 key 63 字符 2 段、父 key 1 段），拼起来才溢出——这一条只有
    跨图才存在，validate 一辈子看不见。两侧都用「刚好 / 差一个」夹边界：把上限写成 `>=`
    会让刚好那半红，写松一档会让越界那半红。
    """
    _u, h = await make_user("d338c5", admin=True)
    pid = await _proj(client, h, "d338c5")

    kid_over = await _scene(client, h, pid, "长 key 子场景", leaf("a" * 32 + "." + "b" * 30))
    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·组合超长", "step_graph": refs("p", kid_over)})
    assert r.status_code == 422, r.text
    issues = r.json()["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_key_overflow"], issues
    assert str(MAX_KEY_LENGTH) in issues[0]["message"]

    kid_ok = await _scene(client, h, pid, "刚好不超长子场景", leaf("a" * 32 + "." + "b" * 29))
    ok = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·组合刚好", "step_graph": refs("p", kid_ok)})
    assert ok.status_code == 201, ok.text

    kid_deep = await _scene(client, h, pid, "十段 key 子场景",
                            leaf("k1.k2.k3.k4.k5.k6.k7.k8.k9.k10"))
    r2 = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·组合超段", "step_graph": refs("p", kid_deep)})
    assert r2.status_code == 422, r2.text
    assert "段" in r2.json()["details"]["issues"][0]["message"], r2.text

    kid_ok2 = await _scene(client, h, pid, "九段 key 子场景", leaf("k1.k2.k3.k4.k5.k6.k7.k8.k9"))
    ok2 = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "父·组合十段", "step_graph": refs("p", kid_ok2)})
    assert ok2.status_code == 201, ok2.text


async def test_graph_without_scenario_refs_skips_the_cross_check(client, make_user) -> None:
    """`_refs_sub_scenario` 那道分母哨不许把普通图也拖进跨图口径。

    纯函数层看不见这个哨（它直接调 check_scenario_refs），所以它的两种失败都得在这儿拦：
    ① 把 `sub_graph_of` 改成无条件调用 → 每次保存多扫一遍全项目 JSON 列（慢，但看不出来）；
    ② 反过来把哨写宽（例如 `kind == scenario or ref`）→ 一个带 ref 的 sleep 步骤会撞进跨图
       口径报 unresolved，普通场景反而存不进去；更坏的是它还会混进引用清单让删除保护拦错东西。
    ② 是会让用户骂人的那种，所以这里正面钉：**带 ref 的非 scenario 步骤既存得下、也不算引用**。
    """
    _u, h = await make_user("d338c6", admin=True)
    pid = await _proj(client, h, "d338c6")
    kid = await _scene(client, h, pid, "只是 id 撞上了", leaf())

    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "带野 ref 的 sleep",
        "step_graph": graph(node("s1", "sleep", config={"ms": 1}, ref=kid),
                            node("s2", "set_var", config={"vars": {"k": "1"}}))})
    assert r.status_code == 201, r.text

    ref = await client.get("/api/v1/scenario-references", headers=h,
                           params={"project_id": pid, "sub_scenario_id": kid})
    assert ref.status_code == 200, ref.text
    assert ref.json()["items"] == [], "sleep 步骤的 ref 不是引用，否则删除保护会拦错东西"

    await _recycle(client, h, pid, kid)  # 没被真引用 → 不需要 force


# ────────────── ② 更新面：一次失败的保存必须「什么都没改」 ──────────────


async def test_update_draft_adding_a_back_edge_is_a_cycle(client, make_user) -> None:
    """库里 B→A，把 A 的草稿改成 A→B → 422 scenario_ref_cycle（更新面的环腿）。

    这条钉的是「按 id 比 chain」这件事：`check_scenario_refs` 用 self_id 起步，草稿里新增那条
    A→B 走到 B 的存量图时撞上 chain 里的 A 就报环，点名的是 B 里那一跳（node_key=n.b）。
    所以 hook **不需要**拿草稿顶替库里的 A 那一格（顶替也读不到：环分支在 `sub_graph_of`
    之前 continue）。把 `self_id=s.id` 改成 `self_id=""` 会让这条红——那等于「更新时的草稿不
    参与环检测」，一份存不进去的图却能在画布上画出来。
    """
    _u, h = await make_user("d338u1", admin=True)
    pid = await _proj(client, h, "d338u1")
    a = await _scene(client, h, pid, "环甲", leaf())
    b = await _scene(client, h, pid, "环乙", refs("n.b", a))

    ver = (await _row(client, h, pid, a))["version"]
    r = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": ver, "step_graph": refs("n.a", b)})
    assert r.status_code == 422, r.text
    issues = r.json()["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_cycle"], issues
    assert issues[0]["node_key"] == "n.b", "指回去的那一步才是环的闭合点"
    assert b in issues[0]["message"] and a in issues[0]["message"], issues[0]["message"]

    # 正对照：草稿改成引用一个不指回来的场景，同一次 PATCH 形状必须存得下
    c = await _scene(client, h, pid, "环丙", leaf())
    ok = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": ver, "step_graph": refs("n.a", c)})
    assert ok.status_code == 200, ok.text
    assert ok.json()["step_graph"]["nodes"][0]["ref"] == c


async def test_failed_save_changes_nothing_not_even_the_name(client, make_user) -> None:
    """422 之后不许留下「名字改了、图没改」的半行——后续成功保存也不许把它带进库。

    位置判据：图校验必须在**所有赋值之前**。旧写法跟在 name/priority/tags 赋值后面，那次 422
    只在 ORM 对象上留脏（没 commit），但同一个 session 的下一次 commit 会把它 flush 出去——
    于是「一次失败的保存」隔了几次请求真的改了名字。所以除了当场读数，还追加一次只改优先级
    的成功保存再回读：名字与图仍是旧值才证明脏对象根本不存在。

    历史那一腿同理，且配了正对照：一次**成功**的保存在同端点必须留下一行、changed 里只有
    priority。少了这条对照，前面那句「失败不留历史」也可能只是「这个端点从来不写历史」。
    """
    _u, h = await make_user("d338u2", admin=True)
    pid = await _proj(client, h, "d338u2")
    kid = await _scene(client, h, pid, "原子性子场景", leaf())
    a = await _scene(client, h, pid, "原子性父场景", refs("n.a", kid))
    before = await _row(client, h, pid, a)

    r = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": before["version"], "name": "改名会被一起吃掉",
        "priority": "P0", "tags": ["脏"], "step_graph": graph(node("x", "sleep"))})
    assert r.status_code == 422, r.text
    assert [i["code"] for i in r.json()["details"]["issues"]] == ["missing_config"], r.text

    mid = await _row(client, h, pid, a)
    assert mid["name"] == "原子性父场景", mid
    assert mid["priority"] == "P2", mid
    assert (mid.get("tags") or []) == [], mid
    assert mid["version"] == before["version"], "422 不许推乐观锁版本"
    assert mid["step_graph"] == before["step_graph"], mid

    revs = await client.get(f"/api/v1/scenarios/{a}/revisions", headers=h,
                            params={"project_id": pid})
    assert revs.status_code == 200, revs.text
    assert revs.json()["items"] == [], "一次失败的保存不配留变更历史"

    # 下一次只改优先级的保存会 commit 整条 session——脏对象若还在就被它带进库
    ok = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": before["version"], "priority": "P1"})
    assert ok.status_code == 200, ok.text
    after = await _row(client, h, pid, a)
    assert after["name"] == "原子性父场景", "半行被后续保存 flush 进库：" + str(after)
    assert after["step_graph"] == before["step_graph"], after
    assert after["version"] == before["version"] + 1, after

    revs2 = await client.get(f"/api/v1/scenarios/{a}/revisions", headers=h,
                             params={"project_id": pid})
    items = revs2.json()["items"]
    assert len(items) == 1, revs2.text
    assert {c["field"] for c in items[0]["changed"]} == {"priority"}, items[0]


async def test_failed_save_does_not_touch_the_step_count(client, make_user) -> None:
    """step_count 与 step_graph 必须同源落库：422 时两者都不动，成功时两者一起动。

    `_validate_for_save` 现在返回计数、赋值那段只落库。若有人删掉「先算」那段却留着
    `s.step_count = step_count`，step_count 会是 None → 保存 500；若反过来只在赋值段算，就越界
    的图先把 step_count 改掉再被 422 打断。这里读的是列表/详情那两列的一致性。
    """
    _u, h = await make_user("d338u3", admin=True)
    pid = await _proj(client, h, "d338u3")
    kid = await _scene(client, h, pid, "计数子场景", leaf())
    a = await _scene(client, h, pid, "计数父场景", refs("n.a", kid))
    assert (await _row(client, h, pid, a))["step_count"] == 1

    ok = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": 1, "step_graph": graph(
            node("g", "group", children=[node("g.s", "sleep", config={"ms": 1})]),
            node("n.a", "scenario", ref=kid))})
    assert ok.status_code == 200, ok.text
    row = await _row(client, h, pid, a)
    assert row["step_count"] == 3, row
    assert row["version"] == 2, row

    bad = await client.patch("/api/v1/scenarios/" + a, headers=h, json={
        "project_id": pid, "version": row["version"],
        "step_graph": graph(node("n.a", "scenario", ref="不存在的那个 id"),
                            node("g2", "group", children=[
                                node("g2.s", "sleep", config={"ms": 1})]))})
    assert bad.status_code == 422, bad.text
    assert [i["code"] for i in bad.json()["details"]["issues"]] == ["scenario_ref_unresolved"]
    after = await _row(client, h, pid, a)
    assert after["step_count"] == 3, "被拒的草稿不许改动步骤数：" + str(after)
    assert after["version"] == 2, after


# ────────────── ③ 调试面与保存面同一把尺 ──────────────


async def test_debug_rejects_the_draft_the_save_rejects(client, make_user, session,
                                                        fake_bus) -> None:
    """同一份草稿：保存 422、调试也必须 422，且话术是「调试图校验未通过」。

    两条 422 文案刻意不同（保存面那句已被 test_scenario_crud 钉住）：用户在调试抽屉里撞到的
    错误不该长得像保存失败。正对照给一份不指回去的草稿 → 200 且真建出 run 行，否则上一条只
    证明了「这个端点一律 422」。
    """
    _u, h = await make_user("d338d1", admin=True)
    pid = await _proj(client, h, "d338d1")
    a = await _scene(client, h, pid, "调试环甲", leaf())
    b = await _scene(client, h, pid, "调试环乙", refs("n.b", a))

    r = await client.post(f"/api/v1/scenarios/{a}/debug", headers=h, json={
        "project_id": pid, "graph": refs("n.a", b)})
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "validation_error", body
    assert "调试图校验未通过" in body["message"], body
    assert [i["code"] for i in body["details"]["issues"]] == ["scenario_ref_cycle"]
    assert await session_row_count(client, h, pid) == 0, "422 的调试不许留下 run 记录"

    ok = await client.post(f"/api/v1/scenarios/{a}/debug", headers=h, json={
        "project_id": pid, "graph": leaf("s.sleep")})
    assert ok.status_code == 200, ok.text
    assert await _wait_run(session, ok.json()["run_id"]) == "passed"


async def session_row_count(client, h, pid) -> int:
    r = await client.get("/api/v1/runs", headers=h, params={"project_id": pid})
    assert r.status_code == 200, r.text
    return len(r.json()["items"])


async def test_debug_does_not_validate_a_graph_it_will_not_run(client, make_user, session,
                                                               fake_bus) -> None:
    """调试跑的是**传入**的图：校验对象必须与执行对象同源。

    库里 A 正常引用子场景（存得下），草稿换成一张不含任何 scenario 步骤的图 → 200。
    若哪天有人拿库里的 `s.step_graph` 去校验、却跑传入的图（两个字段名很像），这条会红——
    那是「保存不了的图不报错、跑出来的却是另一张图」的反向错法。
    """
    _u, h = await make_user("d338d2", admin=True)
    pid = await _proj(client, h, "d338d2")
    kid = await _scene(client, h, pid, "调试正常子场景", leaf())
    a = await _scene(client, h, pid, "调试正常父场景", refs("n.a", kid))

    r = await client.post(f"/api/v1/scenarios/{a}/debug", headers=h, json={
        "project_id": pid, "graph": graph(node("z", "set_var", config={"vars": {"k": "1"}}))})
    assert r.status_code == 200, r.text
    assert await _wait_run(session, r.json()["run_id"]) == "passed"


# ────────────── ④ 反查轴：谁把这个场景当一步 ──────────────


async def test_references_by_sub_scenario_names_every_parent(client, make_user) -> None:
    """反查按场景一行、step_keys 取并集、回收站里的父不算。

    一个父里两处引用同一个子 → 只出一行两个 key（引用表按场景读才读得懂）；藏在 group 里的
    引用也算引用（否则删掉子场景后画布第 6 步才炸）；父被回收后从清单消失。清单与删除保护
    用的是同一次扫描（`_scan_refs` 只捞 normal），所以「父进了回收站」在两面是同一个结论：
    清单里没有它，也不再拦删除——那条由 `test_recycling_the_parent_releases_the_child` 钉住。
    """
    _u, h = await make_user("d338r1", admin=True)
    pid = await _proj(client, h, "d338r1")
    kid = await _scene(client, h, pid, "被引用的子", leaf())
    p1 = await _scene(client, h, pid, "父一", graph(
        node("p1.a", "scenario", ref=kid), node("p1.b", "scenario", ref=kid)))
    p2 = await _scene(client, h, pid, "父二", graph(
        node("flow", "group", children=[node("flow.kid", "scenario", ref=kid)])))

    async def _items() -> dict[str, list[str]]:
        r = await client.get("/api/v1/scenario-references", headers=h,
                             params={"project_id": pid, "sub_scenario_id": kid})
        assert r.status_code == 200, r.text
        return {i["scenario_id"]: i["step_keys"] for i in r.json()["items"]}

    got = await _items()
    assert set(got) == {p1, p2}, got
    assert got[p1] == ["p1.a", "p1.b"], "同一场景多处引用只出一行，key 取并集"
    assert got[p2] == ["flow.kid"], "藏在容器里的引用也必须算引用"

    await _recycle(client, h, pid, p2)
    assert set(await _items()) == {p1}, "回收站里的父不算引用（清单口径）"


async def test_references_merges_buckets_across_axes(client, make_user) -> None:
    """同一次查询给 case_id + sub_scenario_id：两个桶按场景合并成一行的 step_keys。

    这条盯的是 `scenario_references` 里那段 merged 逻辑。两类失败都得拦：
    ① 不合并 → 同一场景出现两行（Tab 上「谁引用了它」读成两个人）；
    ② 合并时只留第一个桶 → 另一条轴的命中步骤静默消失。
    所以先分别读两条轴各自的结果，再读一次双轴：行数必须是 1，step_keys 必须等于并集。
    """
    _u, h = await make_user("d338r2", admin=True)
    pid = await _proj(client, h, "d338r2")
    d = (await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "下单", "method": "POST", "path": "/order",
        "request": {"method": "POST", "url": "http://t/order"}})).json()
    case = (await client.post("/api/v1/api-cases", headers=h, json={
        "project_id": pid, "definition_id": d["id"], "name": "下单成功"})).json()
    kid = await _scene(client, h, pid, "双轴子场景", leaf())
    parent = await _scene(client, h, pid, "双轴父场景", graph(
        node("p.case", "api_case", ref=case["id"]),
        node("p.kid", "scenario", ref=kid),
        node("p.kid2", "scenario", ref=kid)))

    async def _get(**kw) -> list[dict]:
        r = await client.get("/api/v1/scenario-references", headers=h,
                             params={"project_id": pid, **kw})
        assert r.status_code == 200, r.text
        return r.json()["items"]

    by_case = await _get(case_id=case["id"])
    assert [i["scenario_id"] for i in by_case] == [parent]
    assert by_case[0]["step_keys"] == ["p.case"], by_case
    by_sub = await _get(sub_scenario_id=kid)
    assert [i["scenario_id"] for i in by_sub] == [parent]
    assert by_sub[0]["step_keys"] == ["p.kid", "p.kid2"], by_sub

    both = await _get(case_id=case["id"], sub_scenario_id=kid)
    assert [i["scenario_id"] for i in both] == [parent], "两个桶不许出现两行同场景"
    assert both[0]["step_keys"] == ["p.case", "p.kid", "p.kid2"], both


async def test_definition_id_expands_to_its_cases(client, make_user) -> None:
    """拿**接口定义** id 查引用要能命中引用它下面用例的场景——否则 Tab 永远显示「暂无引用」。

    `step_graph` 里 api_case 步骤的 ref 是用例 id，不是定义 id（`_ref_hit` 的口径）。所以
    `scenario_references` 得先把定义展开成它下面的未回收用例再比。删掉那段展开，这条会从
    「列出父场景」变成「空清单」——空清单不是错误态，看板会据此认为「没人引用，放心删」，
    比 500 更坏。

    同一处代码的另外两条腿各有一句话：
    - `definition_id` 还要原样喂 `hit_def_ids`：ui_case 步骤的 ref 走的就是这个桶
      （`ui_test/case_services.py:_scenario_refs` 明说它把 UI **用例** id 塞进 definition_ids）。
      所以这里查的就是「UI 用例 id 当 definition_id 传进来要命中」——桶名与内容不一致是 1B
      留下的形状，`test_ui_case.py` 从 ui 侧钉了同一条，这条从场景侧钉，两边任何一边换通道都会红。
    - 展开只算**未回收**用例：用例回收后它那份引用不该再出现在清单里（否则 Tab 为一个已经
      不存在的目标拦删除）。回收这条用例要带 force——`api_case_delete` 正被这个场景拦着，
      而 force 的语义就是「我已经看见引用清单」。
    """
    _u, h = await make_user("d338r4", admin=True)
    pid = await _proj(client, h, "d338r4")
    d = (await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "查询", "method": "GET", "path": "/q",
        "request": {"method": "GET", "url": "http://t/q"}})).json()
    c1 = (await client.post("/api/v1/api-cases", headers=h, json={
        "project_id": pid, "definition_id": d["id"], "name": "用例一"})).json()
    c2 = (await client.post("/api/v1/api-cases", headers=h, json={
        "project_id": pid, "definition_id": d["id"], "name": "用例二"})).json()
    ui = (await client.post("/api/v1/ui-cases", headers=h, json={
        "project_id": pid, "name": "登录成功", "steps": [
            {"id": "open1", "type": "open", "input": "/ui/login"},
            {"id": "clk1", "type": "click",
             "inline_locator": {"type": "css", "value": "#go"}}]})).json()
    parent = await _scene(client, h, pid, "按定义反查的父", graph(
        node("p.c1", "api_case", ref=c1["id"]),
        node("p.c2", "api_case", ref=c2["id"]),
        node("p.ui", "ui_case", ref=ui["id"])))

    async def _get(**kw) -> list[dict]:
        r = await client.get("/api/v1/scenario-references", headers=h,
                             params={"project_id": pid, **kw})
        assert r.status_code == 200, r.text
        return r.json()["items"]

    got = await _get(definition_id=d["id"])
    assert [i["scenario_id"] for i in got] == [parent], "定义 id 必须命中它名下用例的引用"
    assert got[0]["step_keys"] == ["p.c1", "p.c2"], got

    by_ui = await _get(definition_id=ui["id"])
    assert [i["scenario_id"] for i in by_ui] == [parent], "definition_id 还要原样喂 hit_def_ids"
    assert by_ui[0]["step_keys"] == ["p.ui"], by_ui

    assert (await client.post(f"/api/v1/api-cases/{c2['id']}/delete", headers=h,
                              json={"project_id": pid, "force": True})).status_code == 200
    got2 = await _get(definition_id=d["id"])
    assert [i["scenario_id"] for i in got2] == [parent], "另一条用例还在引用"
    assert got2[0]["step_keys"] == ["p.c1"], got2


async def test_references_needs_one_target_id(client, make_user) -> None:
    """三个 id 都不给 → 422，而不是「返回空清单」这种看起来像结论的空态。

    正对照是同端点补一个 sub_scenario_id → 200，证明那条 422 来自入参校验而非路由挂了。
    """
    _u, h = await make_user("d338r3", admin=True)
    pid = await _proj(client, h, "d338r3")
    kid = await _scene(client, h, pid, "反查入参子场景", leaf())

    r = await client.get("/api/v1/scenario-references", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 422, r.text
    ok = await client.get("/api/v1/scenario-references", headers=h,
                          params={"project_id": pid, "sub_scenario_id": kid})
    assert ok.status_code == 200, ok.text
    assert ok.json()["items"] == []


# ────────────── ⑤ 回收 / 彻底删除：引用保护 ──────────────


async def test_recycle_sub_scenario_is_two_stage(client, make_user) -> None:
    """回收被引用的子场景：第一段 409 点名父与步骤，第二段 force 才真回收。

    与 api_case_delete 同手感。三处细节各有对照：
    - 409 之后子场景必须还是 normal（不许顺手改掉状态）；
    - 同端点对**没被引用的兄弟**回收必须 200——否则上一条只证明「这个端点恒 409」；
    - count 按**场景数**不按引用点数（一个父两处引用 = 1 个要解绑的地方）。
    """
    _u, h = await make_user("d338s1", admin=True)
    pid = await _proj(client, h, "d338s1")
    kid = await _scene(client, h, pid, "被回收的子", leaf())
    parent = await _scene(client, h, pid, "拦住回收的父", graph(
        node("p.kid", "scenario", ref=kid), node("p.other", "scenario", ref=kid)))
    sibling = await _scene(client, h, pid, "没人引用的兄弟", leaf())

    r = await client.post(f"/api/v1/scenarios/{kid}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["code"] == "referenced_by_scenario", body
    assert body["details"]["count"] == 1, "两个引用点在同一场景 → 按场景数"
    got = body["details"]["scenarios"][0]
    assert got["scenario_id"] == parent
    assert got["step_keys"] == ["p.kid", "p.other"], got
    assert "p.kid" in body["message"] and "拦住回收的父" in body["message"]
    assert "force=true" in body["message"], "软删要给出口，用户才知道有 force 这条路"
    assert await _status(client, h, pid, kid) == "normal"

    assert await _status(client, h, pid, sibling) == "normal"
    await _recycle(client, h, pid, sibling)
    assert await _status(client, h, pid, sibling) == "recycled"

    f = await client.post(f"/api/v1/scenarios/{kid}/delete", headers=h,
                          json={"project_id": pid, "force": True})
    assert f.status_code == 200, f.text
    assert await _status(client, h, pid, kid) == "recycled"


async def test_recycling_the_parent_releases_the_child(client, make_user) -> None:
    """父先进回收站 → 子的回收不再需要 force：保护量的是「未回收的引用者」。

    这条是上一条的成因对照。若 `_scan_refs` 漏掉 status=normal 过滤，两个结论会同时变成
    「永远拦」，用户在回收站里解不开自己的死结。顺带钉恢复：父恢复后保护又生效。
    """
    _u, h = await make_user("d338s2", admin=True)
    pid = await _proj(client, h, "d338s2")
    kid = await _scene(client, h, pid, "等父回收的子", leaf())
    parent = await _scene(client, h, pid, "先走的父", refs("p.kid", kid))

    await _recycle(client, h, pid, parent)
    await _recycle(client, h, pid, kid)
    assert await _status(client, h, pid, kid) == "recycled"

    assert (await client.post(f"/api/v1/scenarios/{parent}/restore",
                              json={"project_id": pid}, headers=h)).status_code == 200
    assert (await client.post(f"/api/v1/scenarios/{kid}/restore",
                              json={"project_id": pid}, headers=h)).status_code == 200
    r = await client.post(f"/api/v1/scenarios/{kid}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 409, r.text


async def test_legacy_self_reference_does_not_make_a_scenario_undeletable(
        client, make_user, session) -> None:
    """护栏上线前存下的「自己指自己」不该让这个场景永远删不掉（`exclude_ids` 那条判据）。

    `_sub_refs_of` 把被删集合自己排掉：回收 X 时「X 指着 X」不算「别人还指着 X」。删掉
    `exclude_ids=set(ids)` 这一句，X 就永久卡在库里——回收 409，而 force 之后 purge 又 409，
    用户既解不开也删不掉（自引用在保存期本就被 scenario_ref_cycle 拦住，只有老数据会有这形状）。
    正对照同一次调用里给一对**外部**引用（Y→Z）：Z 必须照样 409，否则这条只证明了「守卫全关」。
    """
    _u, h = await make_user("d338s4", admin=True)
    pid = await _proj(client, h, "d338s4")
    selfy = "selfy"
    session.add(Scenario(id=selfy, project_id=pid, name="自己指自己", status="normal",
                         step_graph=refs("s.me", selfy), step_count=1, version=1))
    await session.commit()
    z = await _scene(client, h, pid, "被别人指着的", leaf())
    await _scene(client, h, pid, "指着 Z 的", refs("y.z", z))

    await _recycle(client, h, pid, selfy)
    assert await _status(client, h, pid, selfy) == "recycled"
    r = await client.post(f"/api/v1/scenarios/{selfy}/purge", headers=h,
                          json={"project_id": pid, "confirm_name": "自己指自己"})
    assert r.status_code == 200, r.text
    assert selfy not in await _recycled_ids(client, h, pid)

    blocked = await client.post(f"/api/v1/scenarios/{z}/delete", headers=h,
                                json={"project_id": pid})
    assert blocked.status_code == 409, blocked.text


async def test_purge_refuses_a_referenced_child_and_gives_no_force(client, make_user) -> None:
    """彻底删除不给 force：回收 ≠ 解绑，硬删之前必须真的没人指着它。

    请求体里照带 force=true（前端复用同一个弹窗状态很容易这么发）——字段被 schema 忽略，
    仍然 409。正对照：先把父改掉（不再引用），同一条 purge 必须 200 且行真的消失。
    """
    _u, h = await make_user("d338s3", admin=True)
    pid = await _proj(client, h, "d338s3")
    kid = await _scene(client, h, pid, "删不掉的子", leaf())
    parent = await _scene(client, h, pid, "还指着的父", refs("p.kid", kid))
    await _recycle(client, h, pid, kid, force=True)

    r = await client.post(f"/api/v1/scenarios/{kid}/purge", headers=h, json={
        "project_id": pid, "confirm_name": "删不掉的子", "force": True})
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["code"] == "referenced_by_scenario", body
    assert "回收 ≠ 解绑" in body["message"], body
    assert kid in await _recycled_ids(client, h, pid), "被拦的 purge 不许删行"

    assert (await client.patch("/api/v1/scenarios/" + parent, headers=h, json={
        "project_id": pid, "version": 1,
        "step_graph": leaf("p.slept")})).status_code == 200
    ok = await client.post(f"/api/v1/scenarios/{kid}/purge", headers=h, json={
        "project_id": pid, "confirm_name": "删不掉的子"})
    assert ok.status_code == 200, ok.text
    assert kid not in await _recycled_ids(client, h, pid)


async def test_batch_recycle_is_all_or_nothing_and_names_the_blockers(client,
                                                                      make_user) -> None:
    """批量回收：任一行被批外场景引用 → 409 且整批零写入，清单只点被拦的那几个。

    正对照是同端点提交「没人引用的那行」→ 200 并进回收站。
    这条也钉 details.blocked 的形状：整批一份错误必须一次说清（逐个抛会修完一个撞下一个）。
    """
    _u, h = await make_user("d338s4", admin=True)
    pid = await _proj(client, h, "d338s4")
    kid = await _scene(client, h, pid, "批量里的子", leaf())
    other = await _scene(client, h, pid, "批量里的兄弟", leaf())
    await _scene(client, h, pid, "批外的父", refs("p.kid", kid))

    r = await client.post("/api/v1/scenario-batch-delete", headers=h, json={
        "project_id": pid, "scenario_ids": [kid, other]})
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["code"] == "referenced_by_scenario", body
    blocked = body["details"]["blocked"]
    assert [d["scenario_id"] for d in blocked] == [kid], "没人引用的那行不该出现在清单里"
    assert blocked[0]["count"] == 1
    assert blocked[0]["scenarios"][0]["step_keys"] == ["p.kid"], blocked
    assert "整批未执行任何回收" in body["message"]
    for sid in (kid, other):
        assert await _status(client, h, pid, sid) == "normal", "409 之后一行都不许已回收"

    ok = await client.post("/api/v1/scenario-batch-delete", headers=h, json={
        "project_id": pid, "scenario_ids": [other]})
    assert ok.status_code == 200, ok.text
    assert await _status(client, h, pid, other) == "recycled"


async def test_batch_recycle_allows_references_inside_the_batch(client, make_user,
                                                                session) -> None:
    """批内互指不拦：A、B 一起进回收站正好是「这段编排整体停用」的语义。

    裁定理由写在 scenario_batch_delete 的 docstring 里。这条腿必须配「只提其中一个 → 409」的
    对照，否则「批量放行了」与「批量根本没查引用」在数据上无法区分（记忆 第 21 条）。
    """
    _u, h = await make_user("d338s5", admin=True)
    pid = await _proj(client, h, "d338s5")
    a, b = await _legacy_pair(session, pid, tag="batchmut")

    one = await client.post("/api/v1/scenario-batch-delete", headers=h, json={
        "project_id": pid, "scenario_ids": [a]})
    assert one.status_code == 409, one.text
    assert [d["scenario_id"] for d in one.json()["details"]["blocked"]] == [a]

    both = await client.post("/api/v1/scenario-batch-delete", headers=h, json={
        "project_id": pid, "scenario_ids": [a, b]})
    assert both.status_code == 200, both.text
    assert await _status(client, h, pid, a) == "recycled"
    assert await _status(client, h, pid, b) == "recycled"


async def test_batch_purge_refuses_referenced_rows(client, make_user) -> None:
    """批量彻底删除同样不给 force，且清单形状与批量回收一致。

    正对照：解绑后同一条批量 purge 必须 200、两行都从回收站消失。
    """
    _u, h = await make_user("d338s6", admin=True)
    pid = await _proj(client, h, "d338s6")
    kid = await _scene(client, h, pid, "批量删不掉的子", leaf())
    spare = await _scene(client, h, pid, "顺手一起删的", leaf())
    parent = await _scene(client, h, pid, "批量purge的父", refs("p.kid", kid))
    await _recycle(client, h, pid, kid, force=True)
    await _recycle(client, h, pid, spare)

    r = await client.post("/api/v1/scenario-batch-purge", headers=h, json={
        "project_id": pid, "scenario_ids": [kid, spare], "confirm_word": "彻底删除"})
    assert r.status_code == 409, r.text
    body = r.json()
    assert [d["scenario_id"] for d in body["details"]["blocked"]] == [kid], body
    assert kid in await _recycled_ids(client, h, pid)
    assert spare in await _recycled_ids(client, h, pid), "整批零写入"

    assert (await client.patch("/api/v1/scenarios/" + parent, headers=h, json={
        "project_id": pid, "version": 1,
        "step_graph": leaf("p.slept")})).status_code == 200
    ok = await client.post("/api/v1/scenario-batch-purge", headers=h, json={
        "project_id": pid, "scenario_ids": [kid, spare], "confirm_word": "彻底删除"})
    assert ok.status_code == 200, ok.text
    assert kid not in await _recycled_ids(client, h, pid)
    assert spare not in await _recycled_ids(client, h, pid)


# ────────────── ⑥ 权限：看不见明细的人照拦，但说不清是谁 ──────────────


async def _del_only_member(client, make_user, session, hb, pid, tag):
    """造一个「能回收场景、但读不到场景」的成员：内置角色做不到，必须自定义 role_template。

    自定义模板经 ORM 落（注册表里只有 GET /role-templates，没有写入口）。
    """
    outsider, ho = await make_user(tag + "_outsider")
    session.add(RoleTemplate(code="SCEN_DEL_ONLY_" + tag, name="只能回收场景" + tag,
                             builtin=False,
                             perms=["project:read", "scenario:delete", "scenario:update"]))
    await session.commit()
    r = await client.put("/api/v1/projects/" + pid + "/members/" + outsider.id,
                         json={"role_code": "SCEN_DEL_ONLY_" + tag}, headers=hb)
    assert r.status_code == 200, r.text
    return outsider, ho


async def test_recycle_blocked_without_scenario_read(client, make_user, session) -> None:
    """只有 scenario:delete 的人：数量照报、明细隐瞒、force 也放行不了。

    三处正对照，都是为了让「明细为空」这条缺席断言不是假的：
    ① 同一个人读引用表 → 403（证明 scenario:read 位**真的**不在他身上）；
    ② 同一个人回收一个没人引用的场景 → 200（证明拦他的是引用，不是他权限不够）；
    ③ 同一个人带 force 重试仍 409（证明「隐瞒时不给 force」这条生效，而不是 force 被忽略）。
    裁定：他不知道该断谁的步骤，一键下去坏的是别人的场景。
    """
    _boss, hb = await make_user("d338p_boss", admin=True)
    pid = await _proj(client, hb, "d338p")
    _outsider, ho = await _del_only_member(client, make_user, session, hb, pid, "a")

    kid = await _scene(client, hb, pid, "外人要回收的子", leaf())
    await _scene(client, hb, pid, "外人看不见的父", refs("p.kid", kid))
    spare = await _scene(client, hb, pid, "外人可回收的兄弟", leaf())

    forbidden = await client.get("/api/v1/scenario-references", headers=ho,
                                 params={"project_id": pid, "sub_scenario_id": kid})
    assert forbidden.status_code == 403, forbidden.text

    r = await client.post(f"/api/v1/scenarios/{kid}/delete", headers=ho,
                          json={"project_id": pid})
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["details"]["count"] == 1, "拦不拦由数据决定，不由查看引用所需的权限决定"
    assert body["details"]["scenarios"] == [], "无 scenario:read 不许泄露场景名"
    assert body["details"]["reason"] == "missing_scenario_read", body
    assert "scenario:read" in body["message"], body

    f = await client.post(f"/api/v1/scenarios/{kid}/delete", headers=ho,
                          json={"project_id": pid, "force": True})
    assert f.status_code == 409, "明细被隐瞒时 force 必须照样拦下：" + f.text
    assert f.json()["details"]["reason"] == "missing_scenario_read"
    assert await _status(client, hb, pid, kid) == "normal"

    assert (await client.post(f"/api/v1/scenarios/{spare}/delete", headers=ho,
                              json={"project_id": pid})).status_code == 200


async def test_batch_recycle_blocked_without_scenario_read(client, make_user,
                                                           session) -> None:
    """批量面的隐瞒与单删同口径：blocked 里标 hidden、明细空、reason 说原因。

    正对照是同一个人批量回收一个没人引用的场景 → 200（证明 409 来自引用而非身份）。
    """
    _boss, hb = await make_user("d338p2_boss", admin=True)
    pid = await _proj(client, hb, "d338p2")
    _outsider, ho = await _del_only_member(client, make_user, session, hb, pid, "b")

    kid = await _scene(client, hb, pid, "批量外人子", leaf())
    spare = await _scene(client, hb, pid, "批量外人兄弟", leaf())
    await _scene(client, hb, pid, "批量外人父", refs("p.kid", kid))

    r = await client.post("/api/v1/scenario-batch-delete", headers=ho, json={
        "project_id": pid, "scenario_ids": [kid]})
    assert r.status_code == 409, r.text
    body = r.json()
    blocked = body["details"]["blocked"][0]
    assert blocked["count"] == 1 and blocked["scenarios"] == [], body
    assert blocked.get("hidden") is True, body
    assert body["details"]["reason"] == "missing_scenario_read", body

    ok = await client.post("/api/v1/scenario-batch-delete", headers=ho, json={
        "project_id": pid, "scenario_ids": [spare]})
    assert ok.status_code == 200, ok.text
