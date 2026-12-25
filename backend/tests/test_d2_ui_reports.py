"""D2/G06：UI 测试报告读面（ui_report_list / ui_report_get）的服务端测试。

跑法（任务卡口径，只跑本文件）：
    cd backend && TP_TEST_SCHEMA=testpilot_d2fin .venv/Scripts/python.exe -m pytest tests/test_d2_ui_reports.py -q

钉死的口径（数字与形状会被团队当事实读）：
  ① 空项目 → 空列表 + 结构完整（items=[]，不是错误也不是 null）
  ② 项目隔离：B 项目的 ui_case run 不进 A 的列表；跨项目 run_id 详情 404（不泄露存在性）
  ③ 权限门：非项目成员 403；READONLY 成员可读（ui:report:read 的尾段是 read，
     READONLY 的 *:read 通配天然罩住——这同时钉住「读服务必须 :read 结尾」这条尺）
  ④ 老数据缺耗时/缺步骤 → elapsed_ms/stats/pass_rate/steps 全部如实 null/[]，
     不许伪造 0（D10）；步内缺 detail → message/assertions 是 None，与 assertions=[]
     （真·零断言）区分开
  ⑤ 默认视图过滤 trigger=debug（Review Focus 11），include_debug=true 收回来
  ⑥ 关键词打 subject_name 快照：用例行根本不存在也能按历史名字筛出
  ⑦ 详情的命令步按 "case" 快照 detail.commands 的原生命令序回放，"case" 汇总节点
     不混进步骤列表；制品只回引用（ref 直出，下载走统一 /artifacts 端点）
  ⑧ cursor 与 current 同传 400（D47-b）

路由登记说明：leader 把 app.modules.ui_test.report_services 加进 main._SERVICE_MODULES 前，
本文件顶部的 import 就是注册动作（REGISTRY 随 import 填充，create_app 按注册表建路由），
两种状态下本文件都应全绿。
"""
from __future__ import annotations

from datetime import UTC, datetime

from app.core.db import new_id
from app.modules.execution.models import RunArtifact, RunRecord, RunStepResult
from app.modules.ui_test import report_services  # noqa: F401  # 注册两条读路由（见文件头）

BASE = "/api/v1"


async def _proj(client, headers: dict, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _ui_run(pid: str, *, name: str = "登录页冒烟", trigger: str = "manual",
            status: str = "passed", at: datetime | None = None, stats: dict | None = None,
            elapsed_ms: int | None = 1200, subject_id: str | None = None) -> RunRecord:
    """一条 ui_case 的 run_record（写腿形状照 debug_services._execute_ui_run 的终态回写）。"""
    return RunRecord(
        project_id=pid, subject_type="ui_case", subject_id=subject_id or new_id(),
        subject_name=name, trigger=trigger, status=status, created_by=new_id(),
        started_at=at, finished_at=at, elapsed_ms=elapsed_ms, stats=stats,
        env_name="预发" if at else None,
    )


async def _list(client, headers: dict, pid: str, **params) -> dict:
    r = await client.get(BASE + "/ui-reports",
                         params={"project_id": pid, **params}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _get(client, headers: dict, pid: str, run_id: str):
    return await client.get(BASE + f"/ui-reports/{run_id}",
                            params={"project_id": pid}, headers=headers)


# ---------- ① 空项目 ----------


async def test_empty_project_returns_empty_list_with_shape(client, make_user) -> None:
    _, h = await make_user("d2a0")
    pid = await _proj(client, h, "D2报告空项目")
    body = await _list(client, h, pid)
    assert body["items"] == []
    assert "next_cursor" in body, "列表信封形状完整：没有下一页也是 null 键，不是缺键"
    assert "total" not in body, "键集路径不数全表：total 整个键都不写（D47-b），前端页脚据此不渲染"


# ---------- ② 项目隔离 + 跨项目 404 ----------


async def test_project_isolation_and_cross_project_404(client, session, make_user) -> None:
    _, h = await make_user("d2a1")
    pid_a = await _proj(client, h, "D2报告A")
    pid_b = await _proj(client, h, "D2报告B")
    now = datetime.now(UTC).replace(tzinfo=None)
    run_a = _ui_run(pid_a, name="A的登录", at=now)
    run_b = _ui_run(pid_b, name="B的下单", at=now)
    session.add_all([run_a, run_b])
    await session.commit()

    body = await _list(client, h, pid_a)
    names = [i["subject_name"] for i in body["items"]]
    assert names == ["A的登录"], "B 项目的记录不许出现在 A 的列表里（本仓对 project_id 过滤零容忍）"

    r = await _get(client, h, pid_a, run_b.id)
    assert r.status_code == 404, "跨项目 run_id 与不存在同 404（报告中心同尺，不泄露存在性）"

    # 不是 ui_case 的 run 在 UI 报告页同样 404：这一页只讲 UI 报告
    other = RunRecord(project_id=pid_a, subject_type="scenario", subject_id=new_id(),
                      subject_name="不是UI", trigger="manual", status="passed",
                      created_by=new_id(), started_at=now)
    session.add(other)
    await session.commit()
    r2 = await _get(client, h, pid_a, other.id)
    assert r2.status_code == 404
    body2 = await _list(client, h, pid_a)
    assert [i["subject_name"] for i in body2["items"]] == ["A的登录"], "列表按 subject_type=ui_case 切片"


# ---------- ③ 权限门 ----------


async def test_membership_and_readonly_gates(client, session, make_user) -> None:
    boss, hb = await make_user("d2a2boss", admin=True)
    pid = await _proj(client, hb, "D2报告门")
    now = datetime.now(UTC).replace(tzinfo=None)
    r = _ui_run(pid, at=now)
    session.add(r)
    await session.commit()

    # 非成员：数据权限门 403（与「项目不存在」同码，ensure_project_access 的口径）
    _, hout = await make_user("d2a2out")
    bad = await client.get(BASE + "/ui-reports", params={"project_id": pid}, headers=hout)
    assert bad.status_code == 403, bad.text
    bad2 = await _get(client, hout, pid, r.id)
    assert bad2.status_code == 403, bad2.text

    # READONLY 成员可读：ui:report:read 尾段 read 被 *:read 罩住（读服务命名尺）
    u, hu = await make_user("d2a2ro")
    pr = await client.put(BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": "READONLY"}, headers=hb)
    assert pr.status_code == 200, pr.text
    ok = await _list(client, hu, pid)
    assert len(ok["items"]) == 1
    ok2 = await _get(client, hu, pid, r.id)
    assert ok2.status_code == 200, ok2.text


# ---------- ④ 老数据：缺耗时/缺步骤 → null，不伪造 0 ----------


async def test_legacy_run_without_elapsed_or_steps_returns_nulls(client, session, make_user) -> None:
    me, h = await make_user("d2a3")
    pid = await _proj(client, h, "D2报告老数据")
    # 1A 形状的老行：无 started_at、无 elapsed、无 stats、无任何 run_step_result。
    # created_by 挂真人：顺带钉住列表的 created_by_name 是 app_user join 出来的。
    legacy = RunRecord(project_id=pid, subject_type="ui_case", subject_id=new_id(),
                       subject_name="老报告", trigger="manual", status="passed",
                       created_by=me.id)
    session.add(legacy)
    await session.commit()

    body = await _list(client, h, pid)
    assert len(body["items"]) == 1
    item = body["items"][0]
    assert item["elapsed_ms"] is None, "没记的耗时是 null，不是 0（D10）"
    assert item["stats"] is None and item["pass_rate"] is None, "没分母就不出比率"
    assert item["started_at"] is None, "真 started_at 如实 null（排序走 COALESCE 但口径不外溢）"
    assert item["env_name"] is None and item["created_by_name"] is not None

    d = await _get(client, h, pid, legacy.id)
    assert d.status_code == 200, d.text
    body2 = d.json()
    assert body2["steps"] == [], "没写步骤就是空列表，不凭空造「case」步"
    assert body2["elapsed_ms"] is None and body2["pass_rate"] is None
    assert body2["artifacts"] == []

    # 步内缺 detail：message/assertions 都是 None（「没记」≠「记了零断言」）
    thin = _ui_run(pid, name="薄步骤", at=datetime.now(UTC).replace(tzinfo=None))
    session.add(thin)
    await session.flush()
    session.add(RunStepResult(run_id=thin.id, step_key="cmd-1", row_no=0,
                              kind="click", status="pass", parent_step_key="case"))
    session.add(RunStepResult(run_id=thin.id, step_key="case", row_no=0,
                              kind="ui_case", status="pass"))
    await session.commit()
    d2 = (await _get(client, h, pid, thin.id)).json()
    assert len(d2["steps"]) == 1, "「case」汇总节点不进步骤列表"
    st = d2["steps"][0]
    assert st["message"] is None and st["assertions"] is None, "缺 detail 的两字段如实 null"
    assert st["elapsed_ms"] is None


# ---------- ⑤ 默认过滤 debug ----------


async def test_debug_runs_hidden_by_default(client, session, make_user) -> None:
    _, h = await make_user("d2a4")
    pid = await _proj(client, h, "D2报告调试")
    now = datetime.now(UTC).replace(tzinfo=None)
    session.add_all([
        _ui_run(pid, name="结论", trigger="manual", at=now),
        _ui_run(pid, name="过程", trigger="debug", at=now),
    ])
    await session.commit()

    body = await _list(client, h, pid)
    assert [i["subject_name"] for i in body["items"]] == ["结论"], \
        "报告是结论：debug 默认不入榜（Review Focus 11，与报告中心同口径）"
    body2 = await _list(client, h, pid, include_debug="true")
    assert sorted(i["subject_name"] for i in body2["items"]) == ["结论", "过程"]
    # 显式 trigger 筛选与默认开关互不干扰：筛 debug 就是看调试（不该再被默认腿吃掉）
    body3 = await _list(client, h, pid, trigger="debug", include_debug="true")
    assert [i["subject_name"] for i in body3["items"]] == ["过程"]


# ---------- ⑥ 关键词打快照名（用例行不存在也筛得出） ----------


async def test_keyword_hits_snapshot_name_without_case_row(client, session, make_user) -> None:
    _, h = await make_user("d2a5")
    pid = await _proj(client, h, "D2报告关键词")
    now = datetime.now(UTC).replace(tzinfo=None)
    # subject_id 是随意 new_id()：ui_case 表里根本没有这一行——报告自包含（§14）
    session.add(_ui_run(pid, name="登录页冒烟", at=now, subject_id=new_id()))
    session.add(_ui_run(pid, name="下单页冒烟", at=now, subject_id=new_id()))
    await session.commit()

    body = await _list(client, h, pid, keyword="登录")
    assert [i["subject_name"] for i in body["items"]] == ["登录页冒烟"]
    body2 = await _list(client, h, pid, keyword="冒烟")
    assert len(body2["items"]) == 2
    # LIKE 元字符按字面量（autoescape）：「100%」不该把 % 通配成任意串
    body3 = await _list(client, h, pid, keyword="100%")
    assert body3["items"] == []


# ---------- ⑦ 详情：命令序回放 + 制品引用 ----------


async def test_detail_steps_follow_snapshot_order_with_artifacts(client, session, make_user) -> None:
    _, h = await make_user("d2a6")
    pid = await _proj(client, h, "D2报告详情")
    now = datetime.now(UTC).replace(tzinfo=None)
    r = _ui_run(pid, name="详情用例", status="failed", at=now,
                stats={"total": 2, "pass": 1, "fail": 1, "skip": 0, "error": 0,
                       "cancelled": 0, "elapsed_ms": 1200, "rows_total": 0})
    session.add(r)
    await session.flush()
    # 写腿快照里命令序是 c2 在前（step_key 字母序反着来，钉死「不是按 step_key 排的」）
    session.add_all([
        RunStepResult(run_id=r.id, step_key="c2", row_no=0, kind="click", status="fail",
                      parent_step_key="case", elapsed_ms=300,
                      detail={"message": "定位器没找到", "assertions": []}),
        RunStepResult(run_id=r.id, step_key="c1", row_no=0, kind="open", status="pass",
                      parent_step_key="case", elapsed_ms=900,
                      detail={"message": None, "assertions": [{"ok": True}]}),
        RunStepResult(run_id=r.id, step_key="case", row_no=0, kind="ui_case", status="fail",
                      elapsed_ms=1200,
                      detail={"commands": [{"id": "c2"}, {"id": "c1"}], "vars": {},
                              "error": "定位器没找到", "artifacts": []}),
        RunArtifact(run_id=r.id, step_key="c2", kind="SCREENSHOT",
                    ref=f"{r.id}/shot.png", bytes=123),
    ])
    await session.commit()

    body = (await _get(client, h, pid, r.id)).json()
    assert body["status"] == "failed" and body["error"] is None
    assert [s["step_key"] for s in body["steps"]] == ["c2", "c1"], \
        "顺序取「case」快照 detail.commands 的原生命令序，不是 step_key 字母序"
    assert body["steps"][0]["message"] == "定位器没找到"
    assert body["steps"][0]["assertions"] == [], "真·零断言是 []，与 null 不同义"
    assert body["steps"][1]["assertions"] == [{"ok": True}]
    assert body["pass_rate"] == 0.5
    assert body["artifacts"] == [{"step_key": "c2", "kind": "SCREENSHOT",
                                  "ref": f"{r.id}/shot.png", "bytes": 123,
                                  "created_at": body["artifacts"][0]["created_at"]}]
    assert body["summary_graph"] is None and body["failure_kind"] is None


# ---------- ⑧ cursor 与 current 互斥 ----------


async def test_cursor_and_current_together_is_400(client, make_user) -> None:
    _, h = await make_user("d2a7")
    pid = await _proj(client, h, "D2报告互斥")
    r = await client.get(BASE + "/ui-reports",
                         params={"project_id": pid, "cursor": "abc", "current": 2}, headers=h)
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "bad_request"

    # 页码模式带出真 total（键集模式带不出的那一半）
    body = await _list(client, h, pid, current=1)
    assert body["items"] == [] and body["total"] == 0, "共 0 条是真·查无数据，大方说出来"

    # 非法筛选值 422（pattern 校验），不静默忽略
    bad = await client.get(BASE + "/ui-reports",
                           params={"project_id": pid, "status": "nope"}, headers=h)
    assert bad.status_code == 422


# ---------- ⑨ D834：列表透传 created_at / finished_at ----------


async def test_list_returns_created_at_and_finished_at(client, session, make_user) -> None:
    """列表出参补 created_at / finished_at（与报告中心 D813 同尺）。

    created_at 是行落库时刻，started_at 是真正开跑时刻——两者不是同一个值，
    不许拿 started_at 顶 created_at 的列；未结束（running/queued）的 finished_at 如实 null。
    """
    _, h = await make_user("d2a8")
    pid = await _proj(client, h, "D2报告时间列")
    created = datetime(2026, 12, 1, 8, 0, 0)
    started = datetime(2026, 12, 1, 8, 0, 5)
    finished = datetime(2026, 12, 1, 8, 0, 9)
    done = RunRecord(project_id=pid, subject_type="ui_case", subject_id=new_id(),
                     subject_name="完成的时间列", trigger="manual", status="passed",
                     created_by=new_id(), created_at=created, updated_at=created,
                     started_at=started, finished_at=finished, elapsed_ms=4000)
    running = RunRecord(project_id=pid, subject_type="ui_case", subject_id=new_id(),
                        subject_name="在跑的时间列", trigger="manual", status="running",
                        created_by=new_id(), created_at=created, updated_at=created,
                        started_at=started, finished_at=None, elapsed_ms=None)
    session.add_all([done, running])
    await session.commit()

    body = await _list(client, h, pid)
    by_name = {i["subject_name"]: i for i in body["items"]}
    d = by_name["完成的时间列"]
    assert d["created_at"] == "2026-12-01T08:00:00"
    assert d["started_at"] == "2026-12-01T08:00:05"
    assert d["finished_at"] == "2026-12-01T08:00:09"
    assert d["created_at"] != d["started_at"], "创建时间与开始时间是两格，不许互相顶替"
    run = by_name["在跑的时间列"]
    assert run["created_at"] == "2026-12-01T08:00:00"
    assert run["finished_at"] is None, "未结束的行没有结束时间，null 不拿 elapsed 现算"

    # 老行没有 started_at 也有 created_at（TimestampMixin 非空）→ 列表同样透传。
    legacy = RunRecord(project_id=pid, subject_type="ui_case", subject_id=new_id(),
                       subject_name="老时间列", trigger="manual", status="passed",
                       created_by=new_id(), created_at=created, updated_at=created)
    session.add(legacy)
    await session.commit()
    body2 = await _list(client, h, pid, keyword="老时间列")
    assert body2["items"][0]["created_at"] == "2026-12-01T08:00:00"
    assert body2["items"][0]["started_at"] is None
    assert body2["items"][0]["finished_at"] is None
