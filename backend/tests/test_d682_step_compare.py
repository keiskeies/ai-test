"""D682 ⑤（后端腿）：失败步的「上次成功对照」—— `GET /runs/{run_id}/step-compare`。

计划 ⑤ 的原话是「失败详情三栏对照（上次成功/这次/差异：请求体、响应体、断言、耗时）」。
本文件只钉**服务端那半边的判据**，因为这张卡的价值全在"比的是同一步的上一次通过"这句话上：
判错一次，界面就心安理得地把两个不同步骤的差异画成一次回归，比不做更坏。

钉这些（每条都对应一个能量出来的错法）：
① 基线必须按**步**判：整场 passed 而该步 fail 的那次不能当基线（`_top_status` 让可选步失败
   不改整场结论 → run 级判据会挑出"这一步根本没跑"的一次，把空白当"上次是对的"）；
② 跨 run 认「同一步」的门：明细行 kind 变了不算同一步（实测同一 UI 用例四次执行里 s2 的
   kind 是 assert_element/assert_element/wait_text/assert_title —— 图里没有该 key 的节点，
   只靠图判等于两侧 None 相等、门形同虚设）；图上有节点时 name 变了也不算；
③ debug 触发的那几次永不作基线；没有结束时刻的那几次也不作；
④ 拿不到基线时如实回 no_baseline + 说清扫了几次卡在哪道门，不退化成"没有差异"；
⑤ 差异的**方向**是（上次 → 这次）；标量项变了给标记不给空表（空表 = "比过了、一样"）；
⑥ 单侧正文被外置 ⇒ 这项判"没法比"，**不**是假差异（拿完整 body 比 2KB 预览会凭空造差异）；
⑦ 行集按数据决定：UI/ADB 步骤只有 {message, assertions}，不许挂着两行永久的"请求体/响应体
   没有内容"（把"这类执行不产这项"说成"数据好像缺了"）；
⑧ 四种取不到各有各的话：no_step（直跑不产步骤明细）/ no_step 的另一种（指到不存在的步）/
   archived（过保留期）/ no_baseline，一律 200，都不画假空；跨项目 = 404 不泄露存在性。

不钉：前端三栏版面；「标记为已知问题」（要落"谁标的"，全仓没有任何人工维度的列，
是数据模型决定，见台账 S-1 行）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.modules.execution.models import RunArchive, RunRecord, RunStepResult

_BASE = "/api/v1"
_T0 = datetime(2026, 12, 15, 3, 0, 0, tzinfo=UTC)


def _graph(key: str = "step-a", *, kind: str = "h_api_case", name: str = "创建订单") -> dict:
    """summary_graph 快照的最小可用形状（引擎写的是 step_graph ⊕ 每 key 的 result）。"""
    return {"version": 1, "nodes": [{"key": key, "kind": kind, "name": name, "config": {}}]}


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(session, pid: str, *, subject_id: str = "scn-1",
               subject_type: str = "scenario", subject_name: str = "下单场景",
               trigger: str = "manual", status: str = "failed",
               back: int = 0, finished: bool = True,
               summary_graph: dict | None = None) -> RunRecord:
    """落一条 run。`back` = 比 _T0 早几分钟（候选查询按 created_at desc 排，必须显式给）。"""
    at = _T0 - timedelta(minutes=back)
    run = RunRecord(project_id=pid, subject_type=subject_type, subject_id=subject_id,
                    subject_name=subject_name, trigger=trigger, status=status,
                    created_at=at, started_at=at, finished_at=at if finished else None,
                    summary_graph=summary_graph if summary_graph is not None else _graph())
    session.add(run)
    await session.flush()   # run.id 由 default=new_id 在 flush 时才生成
    await session.commit()
    return run


def _step(run_id: str, *, step_key: str = "step-a", row_no: int = 0,
          kind: str = "h_api_case", status: str = "fail",
          detail: dict | None = None, elapsed_ms: int | None = 1234,
          subject_name: str | None = "创建订单") -> RunStepResult:
    return RunStepResult(
        run_id=run_id, step_key=step_key, row_no=row_no, kind=kind, status=status,
        subject_name=subject_name, elapsed_ms=elapsed_ms,
        detail={"request": {"method": "POST", "url": "http://t/orders", "body": {"sku": "A1"}},
                "response": {"status_code": 500, "body": {"msg": "库存服务超时"}},
                "assertions": [{"type": "json_path_equals", "path": "$.code",
                                "expected": "0", "actual": "500", "passed": False}],
                } if detail is None else detail,
    )


async def _cmp(client, h, pid: str, run_id: str, step_key: str = "step-a", **qs) -> dict:
    r = await client.get(_BASE + f"/runs/{run_id}/step-compare",
                         params={"project_id": pid, "step_key": step_key, **qs}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _field(body: dict, key: str) -> dict:
    return next(f for f in body["fields"] if f["key"] == key)


# ---------- ① 基线按步判 ----------


async def test_ok_baseline_reports_diff(client, session, make_user) -> None:
    u, h = await make_user("cmp1")
    pid = await _proj(client, h, "对照-命中基线")
    old = await _run(session, pid, status="passed", back=10)
    session.add(_step(old.id, status="pass", detail={
        "request": {"method": "POST", "url": "http://t/orders", "body": {"sku": "A1"}},
        "response": {"status_code": 200, "body": {"msg": "ok"}},
        "assertions": [{"type": "json_path_equals", "path": "$.code",
                        "expected": "0", "actual": "0", "passed": True}],
    }))
    await session.commit()
    cur = await _run(session, pid, status="failed", back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "ok", body
    assert body["baseline"]["run_id"] == old.id
    assert body["baseline_at"] == 1 and body["candidates_scanned"] == 1
    # 差异方向 = 上次 → 这次：响应体只差 body（status_code 两侧都是各自的码，也差），请求体没差
    assert _field(body, "request")["comparable"] is True
    assert _field(body, "request")["changed"] is False, "请求体两侧一致 ⇒ 没变（不是「没法比」）"
    assert _field(body, "request")["diff_keys"] == [], "空表只在「比过了、一样」时出现"
    assert _field(body, "response")["changed"] is True
    assert "body" in _field(body, "response")["diff_keys"]
    assert _field(body, "assertions")["diff_keys"] == ["json_path_equals·$.code"]
    assert body["elapsed_delta_ms"] == 0, "两侧 elapsed_ms 都是 1234 ⇒ 0（不是 null）"


async def test_run_passed_but_step_failed_is_not_baseline(client, session, make_user) -> None:
    """① 的本体：可选步失败时整场仍是 passed，那一次**不能**当基线。

    库里刻意放两次候选：近的一次 passed/该步 fail（假绿来源），远的一次真通过。
    断言基线落在**远的那次**（baseline_at=2）而不是近的，才算证明这道门真的在挡。
    """
    u, h = await make_user("cmp2")
    pid = await _proj(client, h, "对照-整场过而步未过")
    good = await _run(session, pid, status="passed", back=30)
    session.add(_step(good.id, status="pass"))
    trap = await _run(session, pid, status="passed", back=10)
    session.add(_step(trap.id, status="fail"))   # 整场 passed，这一步 fail
    await session.commit()
    cur = await _run(session, pid, status="failed", back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "ok"
    assert body["baseline"]["run_id"] == good.id, "不能挑整场 passed 而该步 fail 的那次"
    assert body["baseline_at"] == 2, body
    assert body["candidates_scanned"] == 2


# ---------- ② 同一步的身份 ----------


async def test_step_kind_drift_is_not_the_same_step(client, session, make_user) -> None:
    """② 的 UI 形状：图里根本没有该 key 的节点，门只能压在明细行 kind 上。

    回归的是"两侧都取到 None ⇒ None == None ⇒ 放行"这一种假相等（真库实测 99 行 UI 步骤里
    只有 15 行能在 summary_graph 里找到键）。
    """
    u, h = await make_user("cmp3")
    pid = await _proj(client, h, "对照-命令类型漂移")
    old = await _run(session, pid, subject_type="ui_case", subject_id="ui-1",
                     subject_name="登录用例", back=10,
                     summary_graph={"version": 1, "nodes": [
                         {"key": "case", "kind": "ui_case", "name": "登录用例", "config": {}}]})
    session.add(_step(old.id, step_key="s2", kind="assert_element", status="pass",
                      detail={"message": "元素 密码框 可见", "assertions": []}))
    await session.commit()
    cur = await _run(session, pid, subject_type="ui_case", subject_id="ui-1",
                     subject_name="登录用例", back=0,
                     summary_graph={"version": 1, "nodes": [
                         {"key": "case", "kind": "ui_case", "name": "登录用例", "config": {}}]})
    session.add(_step(cur.id, step_key="s2", kind="wait_text",
                      detail={"message": "等到 欢迎", "assertions": []}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id, step_key="s2")
    assert body["compare_status"] == "no_baseline", body
    assert "已经改了" in body["reason"] and "1 次" in body["reason"], body["reason"]


async def test_graph_name_change_is_not_the_same_step(client, session, make_user) -> None:
    """② 的场景形状：同一个 key 在图上改了名 ⇒ 画布上那一步已经不是那一步了。"""
    u, h = await make_user("cmp4")
    pid = await _proj(client, h, "对照-节点改名")
    old = await _run(session, pid, back=10, summary_graph=_graph(name="创建订单(旧)"))
    session.add(_step(old.id, status="pass"))
    await session.commit()
    cur = await _run(session, pid, back=0, summary_graph=_graph(name="创建订单"))
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "no_baseline", body


async def test_if_branch_child_found_in_graph(client, session, make_user) -> None:
    """② 的走法：if 的子步住在 config.branches[].children，不在 node.children。

    走漏的后果是**两侧都取到 None**，于是改过名的分支子步会被放行成"同一步"（假对照）。
    这里让旧 run 的分支子步改名，断言它被挡下。
    """
    u, h = await make_user("cmp5")
    pid = await _proj(client, h, "对照-if分支子步")

    def g(name: str) -> dict:
        return {"version": 1, "nodes": [{
            "key": "gate", "kind": "if", "name": "判断", "config": {
                "branches": [{"children": [{"key": "gate.q", "kind": "h_api_case",
                                            "name": name, "config": {}}]}]}}]}

    old = await _run(session, pid, back=10, summary_graph=g("查询(旧)"))
    session.add(_step(old.id, step_key="gate.q", status="pass"))
    await session.commit()
    cur = await _run(session, pid, back=0, summary_graph=g("查询"))
    session.add(_step(cur.id, step_key="gate.q"))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id, step_key="gate.q")
    assert body["compare_status"] == "no_baseline", \
        "if 分支里的子步也必须走得到，否则改名挡不住"


# ---------- ③ 候选口径 ----------


async def test_debug_runs_never_become_baseline(client, session, make_user) -> None:
    u, h = await make_user("cmp6")
    pid = await _proj(client, h, "对照-排除调试台")
    old = await _run(session, pid, back=10, trigger="debug", status="passed")
    session.add(_step(old.id, status="pass"))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "no_baseline"
    assert body["candidates_scanned"] == 0, "debug 那次压根没进候选"
    assert "最早的一次执行" in body["reason"], body["reason"]


async def test_unfinished_run_is_not_baseline(client, session, make_user) -> None:
    """没有结束时刻 = 还没有结论，不能当基线（判据是 finished_at，不是抄一份终态词表）。"""
    u, h = await make_user("cmp7")
    pid = await _proj(client, h, "对照-未跑完")
    old = await _run(session, pid, back=10, status="running", finished=False)
    session.add(_step(old.id, status="pass"))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "no_baseline"
    assert "还没跑完" in body["reason"], body["reason"]


async def test_debug_visible_as_current_but_not_baseline(client, session, make_user) -> None:
    """调试台那次**自己**也能看对照（它是当前侧），只是永不作基线 —— 别把两条腿混成一个过滤。"""
    u, h = await make_user("cmp8")
    pid = await _proj(client, h, "对照-当前侧可以是调试")
    old = await _run(session, pid, back=10, status="passed")
    session.add(_step(old.id, status="pass"))
    await session.commit()
    cur = await _run(session, pid, back=0, trigger="debug")
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "ok", body
    assert body["current"]["trigger"] == "debug"


# ---------- ⑤⑥⑦ 差异内容与行集 ----------


async def test_scalar_change_reports_marker_not_empty(client, session, make_user) -> None:
    """⑤ 标量项（UI 的「操作」那句话）变了要给标记。空表在口径里 = "比过了、一样"。"""
    u, h = await make_user("cmp9")
    pid = await _proj(client, h, "对照-标量差异")
    old = await _run(session, pid, subject_type="ui_case", subject_id="ui-9",
                     subject_name="登录", back=10, status="passed",
                     summary_graph={"version": 1, "nodes": []})
    session.add(_step(old.id, step_key="s1", kind="open", status="pass",
                      detail={"message": "打开 http://old/login", "assertions": []}))
    await session.commit()
    cur = await _run(session, pid, subject_type="ui_case", subject_id="ui-9",
                     subject_name="登录", back=0,
                     summary_graph={"version": 1, "nodes": []})
    session.add(_step(cur.id, step_key="s1", kind="open",
                      detail={"message": "打开 http://new/login", "assertions": []}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id, step_key="s1")
    op = _field(body, "message")
    assert op["comparable"] is True and op["diff_keys"] == ["内容不同"], op


async def test_ui_row_set_has_no_dead_request_rows(client, session, make_user) -> None:
    """⑦ UI/ADB 步骤只有 {message, assertions} —— 行集里不许有请求体/响应体。

    钉的是"灰着的两行"这种噪音：把「这类执行本来就不产这项」说成「数据好像缺了」，
    人会去查一遍库。耗时恒出（两侧都有这一列）。
    """
    u, h = await make_user("cmp10")
    pid = await _proj(client, h, "对照-UI 行集")
    old = await _run(session, pid, subject_type="ui_case", subject_id="ui-10",
                     subject_name="登录", back=10, status="passed",
                     summary_graph={"version": 1, "nodes": []})
    session.add(_step(old.id, step_key="s1", kind="open", status="pass",
                      detail={"message": "打开 http://t/login",
                              "assertions": [{"type": "assert_text", "path": "页眉",
                                              "expected": "欢迎", "actual": "欢迎",
                                              "passed": True}]}))
    await session.commit()
    cur = await _run(session, pid, subject_type="ui_case", subject_id="ui-10",
                     subject_name="登录", back=0, summary_graph={"version": 1, "nodes": []})
    session.add(_step(cur.id, step_key="s1", kind="open", elapsed_ms=5000,
                      detail={"message": "打开 http://t/login",
                              "assertions": [{"type": "assert_text", "path": "页眉",
                                              "expected": "欢迎", "actual": "登录",
                                              "passed": False}]}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id, step_key="s1")
    keys = [f["key"] for f in body["fields"]]
    assert keys == ["message", "assertions", "elapsed"], keys
    assert _field(body, "message")["changed"] is False
    assert _field(body, "assertions")["diff_keys"] == ["assert_text·页眉"]
    # 耗时：差异列只说"变了没变"，**差值在信封上**且是裸毫秒数（单位与精度归前端 numfmt，
    # 后端出 "+3766ms" 那种串就是第二把尺子）。
    assert _field(body, "elapsed")["changed"] is True
    assert _field(body, "elapsed")["diff_keys"] == []
    assert body["elapsed_delta_ms"] == 3766, "5000-1234，正数 = 这次更慢"


async def test_one_sided_offload_is_not_a_fake_diff(client, session, make_user) -> None:
    """⑥ 单侧外置 ⇒ 这项"没法比"。旧版拿 side 级 flag 判，会把完整 body 和 2KB 预览比成差异。"""
    u, h = await make_user("cmp11")
    pid = await _proj(client, h, "对照-单侧外置")
    marker = {"_ref": "run-x/resp.json", "truncated": True, "bytes": 120000,
              "head": "{\"msg\":\"ok\"}"}
    old = await _run(session, pid, back=10, status="passed")
    session.add(_step(old.id, status="pass", detail={
        "request": {"method": "POST", "url": "http://t/orders", "body": {"sku": "A1"}},
        "response": marker,
        "assertions": [],
    }))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id, detail={
        "request": {"method": "POST", "url": "http://t/orders", "body": {"sku": "A1"}},
        "response": {"status_code": 200, "body": {"msg": "ok"}},
        "assertions": [],
    }))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["baseline"]["offloaded"] == ["response"], body["baseline"]
    assert body["baseline"]["truncated"] is True
    resp = _field(body, "response")
    assert resp["comparable"] is False and resp["diff_keys"] == [], \
        "单侧外置不是差异，也不许比出键名"
    assert "外置" in resp["note"]
    # 请求体两侧都在 —— 不能被 side 级 flag 连带判成不可比（假阴）
    assert _field(body, "request")["comparable"] is True
    assert body["current"]["offloaded"] == [] and body["current"]["truncated"] is False


async def test_body_only_offload_detected(client, session, make_user) -> None:
    """只有 response.body 被外置（整体不是替身）也要认出来 —— 那是最常见的一等。"""
    u, h = await make_user("cmp12")
    pid = await _proj(client, h, "对照-只有 body 外置")
    old = await _run(session, pid, back=10, status="passed")
    session.add(_step(old.id, status="pass", detail={
        "request": None,
        "response": {"status_code": 200, "body": {"_ref": "r/b.json", "truncated": True,
                                                  "bytes": 90000, "head": "{}"}},
        "logs": ["一行日志"],
        "assertions": [],
    }))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id, detail={"request": None,
                                      "response": {"status_code": 200, "body": {"msg": "ok"}},
                                      "assertions": []}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["baseline"]["offloaded"] == ["response.body"], body["baseline"]
    assert _field(body, "response")["comparable"] is False
    # 两侧都没有请求体、且两侧断言都是零行 ⇒ 这两行压根不出（⑦ 行集按数据决定：
    # 「两侧都没有断言」不是一句发现，画出来只是噪音；而"上次有断言这次没有"会出行，
    # 见 test_assertion_added_and_dropped_across_runs）。
    assert [f["key"] for f in body["fields"]] == ["response", "elapsed"]


async def test_assertion_added_and_dropped_across_runs(client, session, make_user) -> None:
    """断言按 (类型·path) 对齐后，「多出来」和「少了」要说得出是哪一条。

    为什么不用整行 JSON 当键：expected/actual 正是会变的那两半，拿它们当键则"改了预期值"
    会变成"两条各在一侧"，读不出那本是同一句断言（所以下面第三条只改了 actual，
    报的是键名本身而不是"只在这次/只在上次"）。
    """
    u, h = await make_user("cmp20")
    pid = await _proj(client, h, "对照-断言增减")

    def a(path: str, expected: str, actual: str, passed: bool) -> dict:
        return {"type": "json_path_equals", "path": path, "expected": expected,
                "actual": actual, "passed": passed}

    old = await _run(session, pid, back=10, status="passed")
    session.add(_step(old.id, status="pass", detail={
        "request": {"url": "http://t/a"}, "response": {"status_code": 200},
        "assertions": [a("$.code", "0", "0", True), a("$.data.id", "1", "1", True)]}))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id, detail={
        "request": {"url": "http://t/a"}, "response": {"status_code": 200},
        "assertions": [a("$.code", "0", "500", False), a("$.msg", "ok", "库存超时", False)]}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    keys = _field(body, "assertions")["diff_keys"]
    assert "json_path_equals·$.data.id 只在上次" in keys, keys
    assert "json_path_equals·$.msg 只在这次" in keys, keys
    assert "json_path_equals·$.code" in keys, keys   # 同一条断言，实际值变了
    assert len(keys) == 3, keys


async def test_missing_response_side_says_so(client, session, make_user) -> None:
    """一侧有响应一侧没有 ⇒ comparable=False，**不**是 comparable=True + 空表。"""
    u, h = await make_user("cmp13")
    pid = await _proj(client, h, "对照-单侧缺内容")
    old = await _run(session, pid, back=10, status="passed")
    session.add(_step(old.id, status="pass", detail={"request": {"url": "http://t/a"},
                                                     "assertions": []}))
    await session.commit()
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id, detail={"request": {"url": "http://t/a"},
                                      "response": {"status_code": 500},
                                      "assertions": []}))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    resp = _field(body, "response")
    assert resp["comparable"] is False and "有一侧没有" in resp["note"], resp
    assert _field(body, "request")["comparable"] is True


# ---------- ⑧ 取不到的四种话 + 权限 ----------


async def test_direct_run_says_no_step_detail(client, session, make_user) -> None:
    """接口/用例直跑压根不产步骤行 —— 话说成"这类执行不产步骤明细"，不是"数据没了"。"""
    u, h = await make_user("cmp14")
    pid = await _proj(client, h, "对照-直跑无步骤")
    run = await _run(session, pid, subject_type="api_case", subject_id="case-1", back=0)
    body = await _cmp(client, h, pid, run.id)
    assert body["compare_status"] == "no_step"
    assert "不产步骤级明细" in body["reason"], body["reason"]
    assert body["current"] is None and body["baseline"] is None


async def test_missing_step_among_others_says_pointer_bad(client, session, make_user) -> None:
    """有别的步骤行而没有这一行 ⇒ 指针指错了（容器节点不落明细），话要不同于上一条。"""
    u, h = await make_user("cmp15")
    pid = await _proj(client, h, "对照-指针指空")
    run = await _run(session, pid, back=0)
    session.add(_step(run.id, step_key="other"))
    await session.commit()
    body = await _cmp(client, h, pid, run.id, step_key="ghost")
    assert body["compare_status"] == "no_step"
    assert "没有明细行" in body["reason"], body["reason"]


async def test_archived_step(client, session, make_user) -> None:
    """冷表有这一行 ⇒ archived：曾经可比、现在正文已 shed，与"从来没产过明细"是两句话。"""
    u, h = await make_user("cmp16")
    pid = await _proj(client, h, "对照-已过保留期")
    run = await _run(session, pid, back=0)
    session.add(RunArchive(run_id=run.id, step_key="step-a", row_no=0, kind="h_api_case",
                           status="fail", elapsed_ms=1234, subject_name="创建订单"))
    await session.commit()
    body = await _cmp(client, h, pid, run.id)
    assert body["compare_status"] == "archived", body
    assert "保留期" in body["reason"]
    assert body["current"]["step_status"] == "fail" and body["current"]["elapsed_ms"] == 1234
    assert body["fields"] == [], "没有内容就不出差异行，不画假空"


async def test_cross_project_run_is_404(client, session, make_user) -> None:
    """跨项目 = 404（与 report_get / report_step_detail 同尺：不泄露存在性）。"""
    u, h = await make_user("cmp17")
    pid_a = await _proj(client, h, "对照-A")
    pid_b = await _proj(client, h, "对照-B")
    run = await _run(session, pid_a, back=0)
    session.add(_step(run.id))
    await session.commit()
    r = await client.get(_BASE + f"/runs/{run.id}/step-compare",
                         params={"project_id": pid_b, "step_key": "step-a"}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"


async def test_role_without_run_read_is_403(client, session, make_user) -> None:
    """权限位缺失 = 403 且 details.perm 指名（D38 契约字段）。

    走**真实权限层**（自定义角色经 role_create 落库 + set_member 挂 code，
    权限集由 resolver 从库里读出来），不自造 ctx.perms —— 抄 test_d164_run_cancel_domain_perm
    的那条路：内置角色位集太宽，照不出"少了某一位"这种人真的会碰到的形状。
    """
    boss, h_boss = await make_user("cmp18boss")
    pid = await _proj(client, h_boss, "对照-无权限")
    run = await _run(session, pid, back=0)
    session.add(_step(run.id))
    await session.commit()

    r = await client.post(_BASE + "/custom-roles", json={
        "project_id": pid, "name": "只看用例", "template_code": "READONLY",
        "perms": ["api:case:read"]}, headers=h_boss)
    assert r.status_code == 201, r.text
    u, h_u = await make_user("cmp18u")
    r = await client.put(f"/api/v1/projects/{pid}/members/{u.id}",
                         json={"role_code": r.json()["code"]}, headers=h_boss)
    assert r.status_code == 200, r.text

    r = await client.get(_BASE + f"/runs/{run.id}/step-compare",
                         params={"project_id": pid, "step_key": "step-a"}, headers=h_u)
    assert r.status_code == 403, r.text
    body = r.json()
    assert body["code"] == "insufficient_permission", str(body)
    assert body["details"] == {"perm": "api:run:read"}, str(body["details"])


async def test_scan_window_is_capped(client, session, make_user) -> None:
    """窗口是显式的（COMPARE_SCAN_RUNS），不是"往前找完"：候选数钉在窗口上。"""
    from app.modules.execution.compare_services import COMPARE_SCAN_RUNS

    u, h = await make_user("cmp19")
    pid = await _proj(client, h, "对照-扫描窗口")
    for i in range(COMPARE_SCAN_RUNS + 4):
        await _run(session, pid, back=i + 1, status="failed")
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "no_baseline"
    assert body["candidates_scanned"] == COMPARE_SCAN_RUNS, \
        f"往前最多看 {COMPARE_SCAN_RUNS} 次，理由写在 compare_services 常量旁边"
    # 装满窗口时那句话必须承认「再往前没看」：窗口外的执行里可能正有一次是通过的，
    # 而「往前找了 10 次，没有一次通过」听起来像把历史翻完了 —— 那会让人接受
    # "这一步本来就从来没对过"，而真相只是没被看到。
    assert "最近" in body["reason"] and "没有看过" in body["reason"], body["reason"]


async def test_scan_window_not_full_does_not_claim_it_stopped_early(client, session, make_user) -> None:
    """没装满窗口时**不许**说「再往前没看」：那时真的把历史翻完了，多这半句就是自我贬低。"""
    u, h = await make_user("cmp20")
    pid = await _proj(client, h, "对照-窗口未满")
    for i in range(2):
        await _run(session, pid, back=i + 1, status="failed")
    cur = await _run(session, pid, back=0)
    session.add(_step(cur.id))
    await session.commit()

    body = await _cmp(client, h, pid, cur.id)
    assert body["compare_status"] == "no_baseline"
    assert body["candidates_scanned"] == 2
    assert "没有看过" not in body["reason"], body["reason"]
