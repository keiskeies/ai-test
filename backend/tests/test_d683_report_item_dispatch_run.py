"""S-2（D683）判据刀：报告明细落到「具体那一次执行」（`plan_report_item.dispatch_run_id`）。

被验的三处写入方（都在 `testplan/services.py`）：
- `plan_execute` 段 1 建队列行时填 `link_id`（显式关联身份）；
- `plan_execute` 投递循环翻 running 的那条 UPDATE 同时写 `run_id`（`item.run_id` 已到手）；
- `_finalize_report` 收尾时把 `plan_execution_queue` 的 (link_id, run_id) 抄进明细的
  `dispatch_run_id`。

六组判据（每条钉一件「不改这里就会有人悄悄改掉」的事）：

  腿  钉的事
  A   容器报告：投出去的关联拿到指针，投不出去的（功能 / 压测）恒 NULL
  B   **两条关联同一个 subject**（repeat_case 开着）⇒ 各指自己那条 run，不串行指错
  C   事后快照报告（plan_report_create）整列 NULL，且新列没把两份口径捏到一起
  D   指针与队列盖章**同步**：队列没盖章 ⇒ 明细不许凭空有指针；两份容器各盖各的行、互不覆盖
  E   收尾幂等含新列：两次收尾指针逐字相同（不刷成 NULL、不换成别的 run）
  F   口径没被改动：通过率 / executed / result 与加列前同一份算法（owner 裁定
      「新列不改口径」），以及 `dispatch_run_id` 不在 D183 那张反面清单的射程里
  G   **真执行链**（不桩任何执行服务）：真 handler + 真终态桥 + 真 run 行 ⇒ 指针是真
      uuid4 且落库、分页窗口也带这一格 —— A–F 全绿时这条抓到过整列 NULL（见其 docstring）

**手法**（与 `test_r1_t3_plan_report_container.py` 同一套，理由在那份文件头逐字写着，这里
只重述本文件真用到的一部分）：
- **投递侧走真 HTTP** `POST /plans/{plan_id}/execute`，四条执行服务按 REGISTRY 上的
  `spec.handler` 换成桩（真投要 worker / 浏览器 / 真机）。桩各回**不同**的 run id，
  且那些 id 在 `run_record` 里**不存在** ⇒ 收尾按 report_id 查不到在跑的 run ⇒ 整批落 done。
  ⚠ **桩的边界（腿 G 的来历）**：桩不碰终态桥，所以「handler 内部就把 run 跑到终态」这一跳
  A–F 全都不知道 —— 那正是真链上指针恒 NULL 而 A–F 全绿的原因。凡被验代码的写入条件依赖
  别人的状态（这里：`status == "queued"`），桩测就不算证据，必须有一条不桩的腿。
- **库里读回一律另开连接**（`_db_all`）：HTTP 侧在共用连接上留悬挂只读事务，同连接读写
  会把「已 commit」与「还停在事务里」抹成同一个形状。
- **关联行 / run 行直插 ORM**：它们不是本刀被验代码的写入方，直插才造得出「同一 subject
  挂两次」这类真 HTTP 一时造不出的形状（腿 B 走真 HTTP 建关联，是因为那条腿要证的正是
  「真入口 + 真投递」这条链，见其 docstring）。

变异自检。**每条都是真跑过的**（`.tmp/d683_mut_split.py` 与 `.tmp/d683_mut_rest.py`，
两轮各带 rc=0 的空跑基线，还原后逐字比对），结果分三类写，不把逃掉的抹进「⇒ 某腿」：

  ① 实测能红（4 条）
    M1 建队列行时不填 link_id                     ⇒ 红 7 条（A1/A2/B1/D2/E1/F1/G1）
    M2 盖章那条不写 run_id                        ⇒ 红 7 条（同上）
    M3 收尾改成按 run_record 反查（report_id+subject_id）⇒ 红 6 条（G1 不红：它不断两行同
       subject 的取舍，B1 才是那条判据）
    M5 事后快照那条构造点也填指针                  ⇒ 红 1 条（C1）

  ② 实测**逃掉**（2 条）—— 原因查清了，两条同源：`plan_execution_queue.run_id` 现在
     **只有一个写入方**（`services.py` 投递循环那条 `values(run_id=item.run_id)`），它从不
     清空这一格，且全仓没有任何 `delete(PlanExecutionQueue)`（现核：级联只删 `PlanReportItem`）。
     一行一个写入方 ⇒ 下面这两条「防别人」的守卫在测试里不可观测。**别据此删守卫**：
     它们防的是尚未存在的那个第二写入方（`PLAN_QUEUE_STATUSES` 上方那句注释明写 T8 的超时
     收敛要动这张表的残留行，并把三值归零后才标 `abandoned` —— 那就是下一任写入方）。
    M4 收尾无条件写（`it.dispatch_run_id = run_by_link.get(...)` 不判 None）
       为什么测不出：A–F 里每条关联都恰好投一次（`plan_execute` 的 links 快照与队列行
       一号一行），所以永远不存在「这次没投出去、但指针已经有值」那格 ⇒ 判 None 与否同形。
       E1 测的是「投出去的行第二次收尾不许换指针」，M4 伤不到它。
    M6 翻 running 的 where 去掉 `status == "queued"`
       为什么测不出：报告的执行中/完成状态由 `_finalize_report` 第④件按 `run_record` 里
       还在跑的 run **现算覆盖**、队列残留由第⑤件现算归 done —— 两处都以 run 表为真相，
       所以「谁先把 status 翻走」这条竞态两边都收敛到同一末态，测试量不到差别。

  ③ 结论：**要钉「指针不许被清空」这条纪律，不能靠上面任何一条** —— 它需要一条
     「已经有值、这次没盖章」的用例，而那形状在现有种子里造不出来。留作 T8 落地时的活
     （那时确有第二写入方）。在那之前，`services.py` 里那句「不写 None、只写取到的值」
     靠的是它的紧邻注释 + M4 这条已记录的逃单，不靠测试。
"""
from __future__ import annotations

import pathlib
import re
from types import SimpleNamespace

_BASE = "/api/v1"
_BACKEND = pathlib.Path(__file__).resolve().parents[1]

# 明细出参的键集（出参形状变了要同时改这里与 test_d183_plan_reports.py 的十三键那条：
# 两份清单不是重复劳动 —— 那份钉「快照报告的明细形状」，这份钉「容器报告的明细形状」，
# 同一个键集在两种报告上都得成立）。
ITEM_KEYS = {"id", "report_id", "link_id", "subject_type", "subject_id", "subject_name",
             "env_id", "executed", "executing", "result", "dispatch_run_id",
             "created_at", "updated_at"}


# ───────────────────────── 库里读回（另开连接）─────────────────────────

async def _db_all(sql: str, **params) -> list[tuple]:
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core.config import get_settings

    eng = create_async_engine(get_settings().db_url, poolclass=NullPool)
    try:
        async with eng.connect() as c:
            return list((await c.execute(text(sql), params)).all())
    finally:
        await eng.dispose()


async def _item_map(rid: str) -> dict[str, str | None]:
    """link_id → dispatch_run_id（库里已提交的值，不是 ORM 事务里的）。"""
    rows = await _db_all(
        "SELECT link_id, dispatch_run_id FROM plan_report_item WHERE report_id = :r "
        "ORDER BY link_id", r=rid)
    return {str(r[0]): (None if r[1] is None else str(r[1])) for r in rows}


async def _queue_map(rid: str) -> dict[str, str | None]:
    """link_id → run_id（队列行自己盖的章）。"""
    rows = await _db_all(
        "SELECT link_id, run_id FROM plan_execution_queue WHERE report_id = :r ORDER BY num",
        r=rid)
    return {str(r[0]): (None if r[1] is None else str(r[1])) for r in rows}


# ───────────────────────── 种子 ─────────────────────────

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan_create(client, h, pid: str, name: str, *, repeat_case: bool = False) -> str:
    r = await client.post(_BASE + "/plans",
                          json={"project_id": pid, "name": name, "repeat_case": repeat_case},
                          headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _link_http(client, h, pid: str, plan_id: str, subject_type: str, subject_id: str) -> str:
    r = await client.post(_BASE + f"/plans/{plan_id}/case-links", json={
        "project_id": pid, "subject_type": subject_type, "subject_id": subject_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_link(session, pid: str, plan_id: str, *, link_id: str, subject_type: str,
                     subject_id: str, seq: int = 0) -> None:
    """关联行直插（直插的理由见文件头「手法」第三条）。"""
    from app.modules.testplan.models import PlanCaseLink

    session.add(PlanCaseLink(id=link_id, project_id=pid, plan_id=plan_id, seq=seq,
                             subject_type=subject_type, subject_id=subject_id,
                             subject_name="名" + link_id))
    await session.commit()


async def _seed_api_case(session, pid: str, user_id: str, case_id: str) -> None:
    from app.modules.api_test.models import ApiCase

    session.add(ApiCase(id=case_id, project_id=pid, definition_id="def-x", name="登录接口",
                        priority="P2", project_public=True, status="normal", owner_id=user_id))
    await session.commit()


def _stub_runs(monkeypatch, *, prefix: str) -> list[str]:
    """api_case_run 换成桩，回 `run_id = prefix + 第 n 次调用`。

    桩必须**每次调用回不同的 id**：腿 B 要测的就是「同 subject 两条 run 各归各的」，
    两条都回同一个 id 的话 M3 那种错法（按 subject 反查）也是绿的。
    """
    from app.core.registry import REGISTRY

    calls: list[str] = []

    async def handler(payload, ctx):
        calls.append(str(payload.case_id))
        return SimpleNamespace(run_id=f"{prefix}-run-{len(calls)}")

    spec = REGISTRY.get("api_case_run")
    assert spec is not None, "api_case_run 未注册（_SERVICE_MODULES 漏登记）"
    monkeypatch.setattr(spec, "handler", handler)
    return calls


def _stub_runs_writing_rows(monkeypatch) -> list[str]:
    """桩 handler **顺手造一条真 run 行**（形状照 `orchestration.new_run`：出生就带
    report_id / plan_id / status），返回被调用的 case_id 列表。**只有腿 B 用这一份。**

    为什么腿 B 不能沿用「只回一个不存在的 id」那种桩（T3 文件的口径）：腿 B 要证的是
    「两条 run 都满足 `WHERE report_id=R AND subject_id=S` 时，按 subject 反查选不出正确
    答案」。那种桩下 run_record 里查不到任何行 ⇒ 被禁的写法也给出 NULL ⇒ 腿 B 会红在
    「桩没建行」而不是红在「它选不出」，整条失去判别力。这里必须让两条 run 真存在、
    真撞在同一个 subject 上。落库靠的是 plan_execute 每条投递后那次 commit（同一条 session）。
    """
    from app.core.registry import REGISTRY
    from app.modules.execution.models import RunRecord

    calls: list[str] = []

    async def handler(payload, ctx):
        rid = f"b1-run-{len(calls) + 1}"
        calls.append(str(payload.case_id))
        assert ctx.db is not None and ctx.report_id is not None, "前置：ctx 没带 report_id"
        ctx.db.add(RunRecord(id=rid, project_id=payload.project_id, subject_type="api_case",
                             subject_id=str(payload.case_id), subject_name="run " + rid,
                             trigger="manual", status="running", plan_id=ctx.plan_id,
                             report_id=ctx.report_id))
        return SimpleNamespace(run_id=rid)

    spec = REGISTRY.get("api_case_run")
    assert spec is not None, "api_case_run 未注册（_SERVICE_MODULES 漏登记）"
    monkeypatch.setattr(spec, "handler", handler)
    return calls


async def _execute(client, h, pid: str, plan_id: str) -> dict:
    r = await client.post(_BASE + f"/plans/{plan_id}/execute",
                          json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _detail(client, h, pid: str, report_id: str) -> dict:
    r = await client.get(_BASE + f"/plan-reports/{report_id}",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _scene(client, make_user, session, tag: str, *, repeat_case: bool = False) -> dict:
    boss, hb = await make_user(f"d683{tag}", admin=True)
    pid = await _proj(client, hb, "D683" + tag)
    plan_id = await _plan_create(client, hb, pid, "S2计划" + tag, repeat_case=repeat_case)
    return {"h": hb, "pid": pid, "plan_id": plan_id, "user": boss.id}


# ═══════════════ A 组：容器报告 —— 投出去的有指针，投不出去的 NULL ═══════════════

async def test_a1_dispatched_links_get_their_run_pointer(client, session, make_user,
                                                         monkeypatch) -> None:
    """投出去的关联 ⇒ 明细的 dispatch_run_id == 那条 run；出参也带得上这一格。

    这一条同时是「三处写入方都通了」的最短路径证明：`link_id` 没填 ⇒ 抄不到（M1）；
    `run_id` 没盖 ⇒ 抄到 NULL（M2）；`_item_out` 漏传 ⇒ 库里对、出参 null（前端画 undefined）。
    """
    sc = await _scene(client, make_user, session, "a1")
    await _seed_api_case(session, sc["pid"], sc["user"], "a1-ap")
    l1 = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "a1-ap")

    calls = _stub_runs(monkeypatch, prefix="a1")
    body = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    rid = body["report_id"]
    assert calls == ["a1-ap"], f"前置：投递没打到桩（{calls}）"
    assert body["items"][0]["run_id"] == "a1-run-1", str(body)

    # 队列行：两格都盖上了
    q = await _queue_map(rid)
    assert set(q) == {l1}, f"队列行的 link 身份不对：{q}"
    assert q[l1] == "a1-run-1", f"队列行没盖 run_id（M2）：{q}"

    # 明细：从队列行抄到了
    assert await _item_map(rid) == {l1: "a1-run-1"}, "明细的 dispatch_run_id 没落库（M1/M2）"

    # 出参：键在、值在
    d = await _detail(client, sc["h"], sc["pid"], rid)
    assert set(d["items"][0]) == ITEM_KEYS, "明细出参键集变了：" + str(sorted(d["items"][0]))
    assert d["items"][0]["link_id"] == l1
    assert d["items"][0]["dispatch_run_id"] == "a1-run-1", \
        "库里对、出参没带（`_item_out` 漏传这一格 = 前端永远画『没投出去』）"


async def test_a2_links_that_never_dispatched_stay_null(client, session, make_user,
                                                        monkeypatch) -> None:
    """投不出去的那两条（功能人工执行 / 压测不随计划投）：队列行有、run_id NULL、明细 NULL。

    这是 `PlanExecutionQueue` 类注释第 ② 条真理由在 0108 之后的形状：NULL 读得出话
    （「这条没投出去」），不是缺数据。把 NULL 当成脏数据填掉，这条红。
    """
    sc = await _scene(client, make_user, session, "a2")
    await _seed_api_case(session, sc["pid"], sc["user"], "a2-ap")
    l_run = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "a2-ap")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a2-fn",
                     subject_type="functional_case", subject_id="fn-a2")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a2-pf",
                     subject_type="perf_case", subject_id="pf-a2")

    _stub_runs(monkeypatch, prefix="a2")
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]

    q = await _queue_map(rid)
    assert set(q) == {l_run, "a2-fn", "a2-pf"}, f"三条关联都要有队列行：{q}"
    assert q[l_run] == "a2-run-1"
    assert q["a2-fn"] is None and q["a2-pf"] is None, \
        f"没投出去的关联不该被盖上 run：{q}"

    m = await _item_map(rid)
    assert m == {l_run: "a2-run-1", "a2-fn": None, "a2-pf": None}, \
        f"明细指针要与队列盖章一致（投不出去的=NULL）：{m}"


# ═══════════════ B 组：同一 subject 挂两次（repeat_case）⇒ 各指各的 run ═══════════════

async def test_b1_repeat_case_two_links_two_runs(client, session, make_user,
                                                 monkeypatch) -> None:
    """开 repeat_case 时同一个用例挂两条 ⇒ 两条明细各指自己那次执行，不分叉、不串行。

    这一条是 owner 裁定「给队列表补身份」的全部内容（2026-12-16 三选一）。它要证的不是
    「功能能用」，而是**另一种实现选不出正确答案**：若收尾按
    `run_record WHERE report_id=R AND subject_id=S` 反查（变异 M3），两条 link 会命中同两行
    run、按任一条排序规则挑一条 ⇒ 两条明细指向同一个 run id，本条红在这里。
    队列行按 link 记账，所以「link→run」是从数据里读出来的，不含任何选择规则。
    """
    sc = await _scene(client, make_user, session, "b1", repeat_case=True)
    await _seed_api_case(session, sc["pid"], sc["user"], "b1-ap")
    la = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "b1-ap")
    lb = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "b1-ap")
    assert la != lb, f"前置：repeat_case 没生效（两条 link 同 id）：{la} {lb}"
    # 前置自证：两条关联确实同一个 subject —— 否则本条测的只是 A 组的重复。
    subs = await _db_all("SELECT id, subject_id, seq FROM plan_case_link WHERE plan_id = :p "
                         "ORDER BY id", p=sc["plan_id"])
    assert len(subs) == 2 and subs[0][1] == subs[1][1] == "b1-ap", f"前置不成立：{subs}"
    assert sorted(int(s[2]) for s in subs) == [0, 1], f"seq 没拿 max+1：{subs}"

    calls = _stub_runs_writing_rows(monkeypatch)
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]
    assert calls == ["b1-ap", "b1-ap"], f"前置：两次投递没各打一次桩：{calls}"
    # 前置自证（这条判据的判别力全靠它）：库里确实有**两条** run 同时满足
    # 「report_id = 这份报告」且「subject_id = b1-ap」⇒ 按 subject 反查必选错。
    clash = await _db_all("SELECT id FROM run_record WHERE report_id = :r AND subject_id = :s",
                          r=rid, s="b1-ap")
    assert sorted(x[0] for x in clash) == ["b1-run-1", "b1-run-2"], \
        f"前置：两条 run 没有真撞在同一个 subject 上（{clash}）⇒ 本条测不出选不出"

    m = await _item_map(rid)
    assert set(m) == {la, lb}, f"两条关联都要有明细行：{m}"
    assert m[la] is not None and m[lb] is not None, f"两条都没拿到指针：{m}"
    assert m[la] != m[lb], (
        f"两条关联指向同一个 run ⇒ 收尾在按 subject 反查而不是按 link 记账（M3）："
        f"la={m[la]} lb={m[lb]}")
    # 具体是哪条也不能含糊：指针必须等于队列行自己盖的那个章。
    q = await _queue_map(rid)
    assert m[la] == q[la] and m[lb] == q[lb], f"明细与队列盖章分叉：明细{m} 队列{q}"
    assert sorted([m[la], m[lb]]) == ["b1-run-1", "b1-run-2"], \
        f"两条 run 都被指到了才对：{m}"


# ═══════════════ C 组：事后快照报告整列 NULL ═══════════════

async def test_c1_snapshot_report_has_no_pointer(client, session, make_user) -> None:
    """plan_report_create 建的报告不是任何一次投递的容器 ⇒ 这一列全 NULL，一条都不许多。

    同一份历史结论（passed run）在两类报告上的形状差是本刀的口径分界：快照报告答
    「截至生成这一刻这个 subject 的结论」（历史全折叠，没有「它那一次」），
    容器报告答「我这一次为这条关联投的是哪条 run」。给快照填指针 = 让一份没投过东西的
    报告谎称自己投过一次（变异 M5）。
    """
    from app.modules.execution.models import RunRecord
    from app.modules.testplan.models import PlanCaseLink

    sc = await _scene(client, make_user, session, "c1")
    session.add(PlanCaseLink(id="c1-l", project_id=sc["pid"], plan_id=sc["plan_id"],
                             subject_type="api_case", subject_id="c1-ap", subject_name="名c1-l"))
    session.add(RunRecord(id="c1-run", project_id=sc["pid"], subject_type="api_case",
                          subject_id="c1-ap", subject_name="run c1", trigger="manual",
                          status="passed", plan_id=sc["plan_id"], report_id=None))
    await session.commit()

    r = await client.post(_BASE + f"/plans/{sc['plan_id']}/reports",
                          json={"project_id": sc["pid"]}, headers=sc["h"])
    assert r.status_code == 201, r.text
    rid = r.json()["id"]

    assert await _item_map(rid) == {"c1-l": None}, \
        "事后快照报告带着 run 指针 = 谎称它投过一次执行（M5）"
    d = await _detail(client, sc["h"], sc["pid"], rid)
    assert d["items"][0]["dispatch_run_id"] is None
    # 结论照旧算得出来 —— NULL 指针不是「这条没数据」：历史折叠与指针是两条正交的轴。
    assert (d["items"][0]["executed"], d["items"][0]["result"]) == (True, "passed"), \
        f"结论被新列带歪了：{d['items'][0]}"
    # 快照报告一条队列行都没有（它不是投递的产物）—— 这条是 A/C 两组不串味的前提。
    assert await _db_all("SELECT COUNT(*) FROM plan_execution_queue WHERE report_id = :r",
                         r=rid) == [(0,)]


# ═══════════════ D 组：指针与队列盖章同步 ═══════════════

async def test_d1_finalize_copies_only_what_the_queue_stamped(client, session,
                                                              make_user) -> None:
    """队列行没盖章（link_id / run_id 为 NULL）⇒ 收尾不许给明细造一个指针。

    这条测的是「读侧不猜」：收尾只认队列行里已有的 (link_id, run_id)。造的场景就是
    存量形状 —— 0108 之前入队的行两格都是 NULL（开发库现查 0 条，但形状永远在）。
    """
    from app.modules.testplan.models import PlanExecutionQueue, PlanReport

    sc = await _scene(client, make_user, session, "d1")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="d1-l",
                     subject_type="api_case", subject_id="ap-d1")
    session.add(PlanReport(id="d1-r", project_id=sc["pid"], plan_id=sc["plan_id"],
                           name="容器d1", status="not_started", total=1, passed=0, failed=0,
                           fake_error=0, cancelled=0, executed=0, executing=0,
                           created_by="seeder", run_info={"mode": "serial"}))
    # 无 link_id / 无 run_id 的队列行（存量形状）+ 一条正常盖了章的行做阳性对照
    session.add(PlanExecutionQueue(id="d1-q-old", plan_id=sc["plan_id"], report_id="d1-r",
                                   resource_id="ap-d1", run_mode="serial", num=1,
                                   status="running"))
    await session.commit()

    from app.modules.testplan.services import _finalize_report

    await _finalize_report(session, sc["pid"], sc["plan_id"], "d1-r")
    await session.commit()

    assert await _item_map("d1-r") == {"d1-l": None}, \
        "队列没盖章时收尾凭空造了个指针（读侧在猜而不是抄）"


async def test_d2_each_container_stamps_only_its_own_queue_row(client, session, make_user,
                                                               monkeypatch) -> None:
    """同一份计划投两次 ⇒ 两份容器各自的队列行/明细各记自己那一次，互不覆盖。

    这一条把「dispatch 语义」与「最近一次语义」分开钉：如果盖章是按 plan_id 或 subject_id
    找行（而不是按 `queue_row_ids` 里这份容器自己造的那批 id），第二次投递会把第一份报告
    的章一起刷掉 —— 那第一份报告就再也说不出「它那一次投的是哪条」，退化成 D183 禁的那种
    「最近一次」指针。旧容器的队列行与明细都是**断言对象**而不是清理对象（保留期只搬
    run 明细，`taskcenter/services.py:472`）。
    """
    sc = await _scene(client, make_user, session, "d2")
    await _seed_api_case(session, sc["pid"], sc["user"], "d2-ap")
    l1 = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "d2-ap")
    _stub_runs(monkeypatch, prefix="d2")
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]
    assert (await _queue_map(rid))[l1] == "d2-run-1", "前置：第一次投递没盖章"

    # 第二次投递：新建一份容器（新 report_id），第一批的队列行属于另一份报告，不参与。
    from app.core.registry import REGISTRY

    async def handler2(payload, ctx):
        return SimpleNamespace(run_id="d2-run-2")

    monkeypatch.setattr(REGISTRY.get("api_case_run"), "handler", handler2)
    rid2 = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]
    assert rid2 != rid, "第二次投递复用了同一份容器（前置不成立）"
    assert (await _queue_map(rid2))[l1] == "d2-run-2", "新容器的队列行没盖自己的章"
    # 旧容器的指针不动：两份报告各自记自己那一次，这是「dispatch」语义而不是「最近一次」语义
    assert (await _queue_map(rid))[l1] == "d2-run-1", "第二次投递改写了第一份报告的章"
    assert await _item_map(rid) == {l1: "d2-run-1"}, "旧明细的指针被后来的投递刷掉了"
    assert await _item_map(rid2) == {l1: "d2-run-2"}


# ═══════════════ E 组：收尾幂等（含新列）═══════════════

async def test_e1_second_finalize_does_not_move_the_pointer(client, session, make_user,
                                                            monkeypatch) -> None:
    """第二次收尾：dispatch_run_id 逐字不变（既不刷成 NULL，也不换成别的 run）。

    这条钉的是那个「只在取到值时写」的判断（`if rid is not None`）。写成无条件赋值
    （变异 M4：`it.dispatch_run_id = run_by_link.get(lk.id)`）在第一轮看不出来，
    第二轮只要队列行被 ⑤ 归成 done 之后任何一次读不到（比如报告被别的分支提前收尾、
    或将来有人给 done 行做清理）就会把真话擦成 NULL —— 指针一旦能变脏，它就不配当证据。
    """
    sc = await _scene(client, make_user, session, "e1")
    await _seed_api_case(session, sc["pid"], sc["user"], "e1-ap")
    l1 = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "e1-ap")
    _stub_runs(monkeypatch, prefix="e1")
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]
    first = await _item_map(rid)
    assert first == {l1: "e1-run-1"}, f"前置：第一轮没落上指针：{first}"

    from app.modules.testplan.services import _finalize_report

    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await _item_map(rid) == first, "第二次收尾动了 dispatch_run_id（M4）"

    # 阳性对照：本条不是「收尾压根没跑到」—— 结论三格跟着关联行改名会动，动给它看。
    from app.modules.testplan.models import PlanCaseLink

    row = await session.get(PlanCaseLink, l1)
    assert row is not None
    row.subject_name = "改名后"
    await session.commit()
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    names = await _db_all("SELECT subject_name, dispatch_run_id FROM plan_report_item "
                          "WHERE report_id = :r", r=rid)
    assert names == [("改名后", "e1-run-1")], \
        f"收尾没跑到（那『指针没动』就是假的）或指针被动了：{names}"


# ═══════════════ F 组：新列不改口径（owner 裁定 2026-12-16）═══════════════

async def test_f1_pass_rate_and_conclusions_untouched(client, session, make_user,
                                                      monkeypatch) -> None:
    """通过率 / executed / 结论判定与加列前同一份算法 —— 新列只是多记一件事。

    owner 那句「新列不改口径」的形状：`fake_error` 那族词表、`_link_result` 的判定、
    `_rates` 的分母，一个都不许因为「反正现在拿到 run 了」而改成按那一条 run 算。
    这里造「投出去的这条 passed，另有一条 failed 的**历史** run」：报告结论必须仍按
    历史全折叠判 failed（`_link_result` 的顺序无关口径），而不是按本次那条 run 判 passed。
    """
    from app.modules.execution.models import RunRecord

    sc = await _scene(client, make_user, session, "f1")
    await _seed_api_case(session, sc["pid"], sc["user"], "f1-ap")
    l1 = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", "f1-ap")
    # 历史：一条 failed（与本份报告无关，report_id=NULL）
    session.add(RunRecord(id="f1-old", project_id=sc["pid"], subject_type="api_case",
                          subject_id="f1-ap", subject_name="run f1 old", trigger="manual",
                          status="failed", plan_id=sc["plan_id"], report_id=None))
    await session.commit()

    _stub_runs(monkeypatch, prefix="f1")
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]
    d = await _detail(client, sc["h"], sc["pid"], rid)
    it = d["items"][0]
    assert it["link_id"] == l1 and it["dispatch_run_id"] == "f1-run-1"
    assert (it["executed"], it["result"]) == (True, "failed"), (
        "结论改按本次那条 run 算了 = 改了口径：历史里那条 failed 必须仍然折进来")
    # 分母口径：一条关联 ⇒ pass_rate 0.0（分母不是 0，所以是 0.0 而不是 None）
    assert d["total"] == 1 and d["passed"] == 0 and d["failed"] == 1
    assert d["pass_rate"] == 0.0, f"率不是从存量计数派生的那份：{d['pass_rate']}"


def test_f2_column_name_is_not_the_forbidden_pointer() -> None:
    """列名没绕开 D183 那张反面清单：`dispatch_run_id` 不在反名单里，且它确实不是排序产物。

    `test_d183_plan_reports.py` 的反面清单点名禁 `run_id / last_run_id / last_exec_report_id`
    （「最近一次 run」定不出诚实选法）。本刀刻意不叫那几个名字，所以那条断言**一个字没改**
    就继续有效 —— 这条把它钉住：谁要是把列改名成 run_id，那条判据会红，但这条会先红，
    并且把「为什么不能改名」的那句话留在离改动最近的地方。
    """
    src = (_BACKEND / "app" / "modules" / "testplan" / "models.py").read_text(encoding="utf-8-sig")
    block = src.split("class PlanReportItem", 1)[1].split("class PlanExecutionQueue", 1)[0]
    cols = set(re.findall(r"^    (\w+): Mapped", block, re.M))
    assert "dispatch_run_id" in cols, f"列没了或改名了：{sorted(cols)}"
    forbidden = {"run_id", "last_run_id", "last_exec_report_id"}
    assert not (forbidden & cols), (
        f"这张表上出现了需要选择规则的 run 指针 {sorted(forbidden & cols)} —— "
        "run_record 同秒无全序（D183 步 3 判断 1），那种指针定不出诚实的选法")
    # 「不需要选择规则」这条不能只写在注释里：写入方必须是从队列行抄，而不是 ORDER BY 挑一条
    svc = (_BACKEND / "app" / "modules" / "testplan" / "services.py").read_text(encoding="utf-8-sig")
    up, _sep, _down = svc.partition("\ndef plan_run_terminal(")
    assign = [ln for ln in up.splitlines() if "dispatch_run_id" in ln and "=" in ln
              and "run_by_link" in ln]
    assert assign, "明细指针不再从 run_by_link 抄（改成了别的取法？依据要跟着改）"
    assert "order_by" not in up[up.index("run_by_link = {"):up.index("run_by_link = {") + 900], \
        "读队列行时加了 ORDER BY = 又在挑一条，本列的前提（无选择规则）就没了"


def test_f3_queue_columns_declared_nullable() -> None:
    """队列那两列在模型层就可空 —— 存量行没值时 NOT NULL 会让 0108 直接起不来。

    （真库那一边的同一条判据在 `test_r1_execution_report_schema.py`：那边比 DDL，
    这边比模型声明，两边都要 —— 迁移写了可空而模型写 NOT NULL 时 ORM 插入会先炸。）
    """
    from app.modules.testplan.models import PlanExecutionQueue

    cols = {c.key: c for c in PlanExecutionQueue.__table__.columns}
    for name in ("link_id", "run_id"):
        assert name in cols, f"队列模型缺列 {name}"
        assert cols[name].nullable is True, f"{name} 必须可空：{cols[name]}"
        assert cols[name].type.length == 36, f"{name} 宽度应与其余 id 列同档（36）"


# ═══════════════ G 组：真执行链 —— 不桩任何东西 ═══════════════

async def test_g1_real_chain_stamps_the_pointer(client, session, make_user) -> None:
    """把 `api_case_run` 换成**真**的（不桩），走真 HTTP 投一次计划 ⇒ 指针是真 uuid4 的 run。

    **这条是被 A–F 整组漏掉的那个 bug 逼出来的**（业主验收「验证它真的能用」时现形）：
    A–F 全把 `api_case_run` 换成桩（各腿的理由在本文件头），桩只回一个串、不碰终态桥，
    于是 A–F 全绿而真链上指针恒 NULL。真形状里多出来的那一跳：

      inline 下 `api_case_run` 在 handler **内部**就把 run 跑到终态 → 经
      `app/shared/plan_terminal.py` 的桥在**同一条 session** 上跑过一次 `_finalize_report`
      → 它第⑤件把本容器的队列行 `status != "done"` 一律归 `done`
      → 回到投递循环时 `status == "queued"` 早已不成立。
      旧写法把 `run_id` 挂在那条 UPDATE 的 `status == "queued"` 条件上 ⇒ rowcount=0
      ⇒ run_id 永远写不进去 ⇒ 明细整列 NULL。取证当时读到的正是
      `队列行 status='done' run_id=None · 明细 dispatch_run_id=None · 投递回执=一条真 run`。

    所以这条不许换成桩、也不许断言到桩熟悉的形状：它要钉的就是「真 handler + 真桥 +
    真 run 行」这条 A–F 到不了的路。前置把 `TP_EXEC_MODE` 钉成 inline（本仓 pytest 的默认，
    见 conftest 的 setdefault 段）—— 这条测的是 inline 那一条；celery 下 handler 只入队
    就返回、行还停在 queued，旧写法在那条路上本来也是对的，所以它**不能**当这条的替身。

    断言四件互相独立的事：① 指针 == 投递回执那条 run（写入侧）；② 那条 run 真存在、
    真挂在容器上、是真 uuid4（指针不悬空、不是桩造的假串）；③ **分页窗口**那条读路径也带
    这一格 —— 页面屏上行来自 `/items` 窗口（`planReportDetail.tsx:159` `setItems(page.items)`）
    而不是详情内联，只测详情会漏掉页面真正吃的那一份；④ 库里真落了，不是响应里拼的。
    """
    import httpx
    from fastapi import FastAPI

    from app.core.config import get_settings

    assert get_settings().exec_mode == "inline", (
        "本条测的是 inline 形状（handler 内部落终态 ⇒ 桥抢先把队列行归 done）；"
        "换成 celery 它就退化成另一条路，测不到这里")

    # 真 handler 要发真 HTTP —— 与 D228 同一手法：把出口换成 ASGITransport，不碰外网。
    from app.modules.api_test import services as api_svc

    target = FastAPI()

    @target.get("/ping")
    async def _ping(q: str = ""):  # noqa: ARG001 靶子只要回 200 就够
        return {"pong": True, "q": q}

    api_svc.set_debug_transport(lambda: httpx.ASGITransport(app=target))
    try:
        sc = await _scene(client, make_user, session, "g1")
        pid, plan_id, h = sc["pid"], sc["plan_id"], sc["h"]
        did = (await client.post(_BASE + "/api-definitions", json={
            "project_id": pid, "name": "登录接口", "method": "GET", "path": "/ping",
            "request": {"method": "GET", "url": "http://target/ping",
                        "assertions": [{"type": "status_code", "expected": 200}]}},
            headers=h)).json()["id"]
        cid = (await client.post(_BASE + "/api-cases",
                                 json={"project_id": pid, "definition_id": did, "name": "真链用例"},
                                 headers=h)).json()["id"]
        l1 = await _link_http(client, h, pid, plan_id, "api_case", cid)

        ex = await _execute(client, h, pid, plan_id)
        rid = ex["report_id"]
        handed = ex["items"][0]["run_id"]
        assert handed, f"前置：真 handler 没回 run_id（{ex['items']}）"

        # ① 写入侧：指针 == 投递回执那条 run。队列行的真状态先读出来放进失败信息里 ——
        #    它区分「没盖章」（run_id=None）与「盖了没抄进明细」，当年就是靠这两个值定位的。
        q = await _db_all("SELECT status, run_id FROM plan_execution_queue "
                          "WHERE report_id = :r AND link_id = :l", r=rid, l=l1)
        assert q, "队列行根本没建"
        q_status, q_run = (None if v is None else str(v) for v in q[0])
        d = await _detail(client, h, pid, rid)
        ptr = next(i for i in d["items"] if i["link_id"] == l1)["dispatch_run_id"]
        assert ptr == handed, (f"指针与投递回执不一致：明细={ptr!r} 回执={handed!r} · "
                               f"队列行 status={q_status!r} run_id={q_run!r}")

        # ② 指针指的是一条真 run（能跳到现场），且真挂在这份容器上。
        got = await client.get(_BASE + f"/runs/{ptr}", params={"project_id": pid}, headers=h)
        assert got.status_code == 200, f"指针指向的 run 取不到：{got.status_code} {got.text[:200]}"
        assert got.json()["subject_id"] == cid, got.json()
        assert len(ptr) == 36 and ptr.count("-") == 4, f"不像 uuid4：{ptr!r}"
        # run↔容器这条挂靠是库内事实：run 详情出参**没有** report_id 这一格（现核
        # openapi.json 连 RunOut 模型都没有），所以只能按库断言，别去响应里找一个不存在的键。
        rr = await _db_all("SELECT report_id FROM run_record WHERE id = :r", r=ptr)
        assert rr and str(rr[0][0]) == rid, f"run 没挂到这份容器：{rr}"

        # ③ 页面吃的那一份：分页窗口（查询键 current/size 与页面同源，PlanReportItemListIn
        #    只有这两格 —— 写成 `page=` 会被静默忽略退回默认第 1 页，那条断言就白写）。
        page = (await client.get(_BASE + f"/plan-reports/{rid}/items",
                                 params={"project_id": pid, "current": 1, "size": 20},
                                 headers=h)).json()
        prow = next(i for i in page["items"] if i["link_id"] == l1)
        assert prow["dispatch_run_id"] == ptr, f"分页窗口丢了这一格：{prow}"

        # ④ 库里真落了，且队列盖章与明细逐字相同。
        m = await _item_map(rid)
        assert m == {l1: ptr}, f"明细没落库或与出参不符：{m}"
        assert (await _queue_map(rid))[l1] == ptr, "队列盖章与明细不一致"
    finally:
        api_svc.set_debug_transport(None)
