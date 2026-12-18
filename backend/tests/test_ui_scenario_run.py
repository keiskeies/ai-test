"""MeterSphere 复刻 W1：`ui_scenario_run` 执行接线（lead 裁定 C ①②③）。

ui_scenario 是「多步骤合一执行一份报告」的第三个 UI 一等对象。本文件钉的是**接线契约**——
不是浏览器执行（那要真 chromium + 靶场，属 test_ui_debug 那一档，W1 不重复造）：

1. 门位 ui:scenario:run：READONLY 403（details.perm 指名），且一条 run 行都不落；
2. 场景不存在 → 404（不泄露存在性，与 ui_case 同码）；
3. D308 停用 → 409 subject_disabled，且**一条 run 行都不落**（拦截在 new_run 之前）；
4. 回收站里的场景 → 404（把软删读成没删是谎）；
5. 启用态过门 → 投出一条 queued 的 ui_scenario run 行（inline 模式：回执带 run_id，
   subject_type/subject_id 对得上）；broker 不可达时 503 且不留 queued 孤儿；
6. 跨模块键：debug_services.UI_SCENARIO_RUN_TASK_NAME 与 worker 任务名逐字相等。

场景行直接用 ORM 插入（W1 还没有 ui_scenario 的 CRUD 服务，CRUD 是 P0-6 的另一刀）——
这里测的是执行入口对「已存在的场景行」的处置，造数手段不该成为被测面的一部分。

run 行数一律走 `session`（应用自己的会话）而不是裸 `conn`：直插 ORM 行 + 成员 PUT 之后，
裸连接上的后续 execute 会撞上 greenlet 上下文错乱（test_d308 用裸 conn 是因为它从不过
应用写路径；这里过了，session 才是与 app 共享的那一份真相）。
"""
from __future__ import annotations

from sqlalchemy import func, select

from app.modules.execution.models import RunRecord
from app.modules.ui_test.models import UiScenario

STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]


async def _setup(client, make_user, name):
    _, h = await make_user(name)
    pid = (await client.post("/api/v1/projects", json={"name": name + "_proj"},
                             headers=h)).json()["id"]
    return h, pid


async def _mk_scenario(session, pid, name, *, enabled=1, env_id=None, status="normal"):
    s = UiScenario(project_id=pid, name=name, steps=STEPS, enabled=enabled,
                   env_id=env_id, status=status)
    session.add(s)
    await session.commit()
    return s


async def _run_rows(session, project_id: str, subject_id: str) -> int:
    """这条场景的 run 行数（走 session，与 app 共享同一份会话真相）。"""
    return int(await session.scalar(
        select(func.count()).select_from(RunRecord)
        .where(RunRecord.project_id == project_id, RunRecord.subject_id == subject_id)))
async def test_scenario_run_permission_gate(client, make_user, session) -> None:
    """READONLY 缺 ui:scenario:run → 403 details.perm 指名；一条 run 行都不落。"""
    h_boss, pid = await _setup(client, make_user, "sr_gate")
    s = await _mk_scenario(session, pid, "权限门场景")
    sid = s.id  # 先取 id：应用请求可能让 s 的属性过期，再访问 s.id 会触发惰性刷新撞 greenlet 上下文
    u, h_ro = await make_user("sr_ro")
    rm = await client.put("/api/v1/projects/" + pid + "/members/" + u.id,
                          json={"role_code": "READONLY"}, headers=h_boss)
    assert rm.status_code == 200, rm.text
    await session.commit()
    r = await client.post("/api/v1/ui-scenarios/" + sid + "/run",
                          json={"project_id": pid}, headers=h_ro)
    assert r.status_code == 403, r.text
    assert r.json()["details"] == {"perm": "ui:scenario:run"}, r.text
    assert await _run_rows(session, pid, sid) == 0


async def test_scenario_run_missing_is_404(client, make_user, session) -> None:
    """场景不存在 → 404（与 ui_case 同码，不泄露存在性）。"""
    h, pid = await _setup(client, make_user, "sr_404")
    r = await client.post("/api/v1/ui-scenarios/no-such-scenario/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found", r.text


async def test_disabled_scenario_run_rejected_without_run_row(client, make_user, session) -> None:
    """D308：停用的场景调正式执行 → 409 subject_disabled，且 new_run 之前拦截（零 run 行）。"""
    h, pid = await _setup(client, make_user, "sr_off")
    s = await _mk_scenario(session, pid, "停用的场景", enabled=0)
    sid = s.id  # 先取 id：应用请求可能让 s 的属性过期，再访问 s.id 会触发惰性刷新撞 greenlet 上下文
    r = await client.post("/api/v1/ui-scenarios/" + sid + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["code"] == "subject_disabled", body
    assert body["details"]["name"] == "停用的场景"
    assert await _run_rows(session, pid, sid) == 0


async def test_recycled_scenario_run_is_404(client, make_user, session) -> None:
    """回收站里的场景不能跑：404 not_found（把软删读成没删是谎）。"""
    h, pid = await _setup(client, make_user, "sr_rec")
    s = await _mk_scenario(session, pid, "回收的场景", status="recycled")
    sid = s.id  # 先取 id：同上，避免应用请求后 s.id 的惰性刷新
    r = await client.post("/api/v1/ui-scenarios/" + sid + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found", r.text
    assert await _run_rows(session, pid, sid) == 0


async def test_enabled_scenario_run_enqueues_run_row(client, make_user, session) -> None:
    """启用态过门 → 投出一条 queued 的 ui_scenario run 行（inline 模式：回执带 run_id）。

    断言「不是 403/404/409」而不是断言具体终态——执行体（run_ui）要真浏览器，W1 的接线
    测试只钉「入列这一腿」：门过了、场景在、能跑，就落一行 run_record。inline 默认下应拿到
    200 + run_id 且 subject_type/subject_id 对得上；broker 不可达（celery 档）时 503 且
    不留 queued 孤儿（对照组 test_d308 已钉 503 形状，这里只多钉一行 run 的归属）。"""
    h, pid = await _setup(client, make_user, "sr_on")
    s = await _mk_scenario(session, pid, "启用的场景")
    sid = s.id  # 先取 id：同上，避免应用请求后 s.id 的惰性刷新
    r = await client.post("/api/v1/ui-scenarios/" + sid + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code != 403 and r.status_code != 404 and r.status_code != 409, r.text
    if r.status_code == 200:
        body = r.json()
        assert body["status"] == "queued", body
        assert body["run_id"], body
        rec = await session.get(RunRecord, body["run_id"])
        assert rec is not None
        assert rec.subject_type == "ui_scenario"
        assert rec.subject_id == sid
    else:
        # broker 不可达（celery 档无 broker）→ 503，且不留 queued 孤儿
        assert r.json()["code"] == "executor_unavailable", r.text
        assert await _run_rows(session, pid, sid) == 0


def test_ui_scenario_run_task_name_matches_worker() -> None:
    """跨模块键：debug_services.UI_SCENARIO_RUN_TASK_NAME 与 worker 注册的 celery 任务名
    逐字相等（R42 按名字投递，两处漂了就投不中）。模块级 import worker 会破结构钉，
    所以这里只断言常量字面量，不断言 worker 模块。"""
    from app.modules.ui_test.debug_services import UI_SCENARIO_RUN_TASK_NAME

    assert UI_SCENARIO_RUN_TASK_NAME == "ui_scenario.run"
