"""S-7 判据：计划「执行完通知」+ 非定时 run 落终态 → 关注人与执行人的盒子。

一句话判据：**「这轮执行完了要不要告诉我」是计划自己的事**，既不是项目级订阅项，
也不该由定时任务那条渠道腿代答。所以这条路一行订阅都不读、一条渠道都不碰，
收件人由钩子在事件现场解出来（`plan_follower` ∪ 这次的执行人），只往 `notify_inbox` 写。

各组钉的口径（对号 brief 的裁定与验收）：

1. `none` + 手动 run 失败 ⇒ 零行（验收「关闭时零通知」；也是存量行的默认档）。
2. `on_failure` + 失败 ⇒ 每个关注人一行 `RUN_FINISHED`，正文在前端是中文、
   **不含 `RUN_FINISHED` 字面码**（后端只存 `(event, objects)` 薄快照，句子由
   `web/src/api/notifyInbox.ts` 的 `messageText` 现拼，所以这里钉的是「行里的 event
   有展示词」这件事，而不是后端某句话）。
3. `on_failure` + 通过 ⇒ 零行（这一档的语义就是「只在失败时说话」）。
4. `always` + 通过 ⇒ 有行（三值里的第三档：想每次都知道的人有开关）。
5. **执行人即使不是关注人也收到**（裁定 B 的钉，也是裁定 E 的钉——`emit_inbox` 口径 ⑥
   会把操作人剔掉，这里刻意不继承它，所以这一行是「没照抄 emit_inbox」的正对照）。
6. 移出项目的前关注人 ⇒ 不收（裁定 B 的成员判据，同 `inbox_hooks` 口径 ①）。
   带正对照：同一次执行里还在册的那个人收得到，否则 0 只是「钩子压根没跑」。
7. `run_record.plan_id` 为空 ⇒ 零行且不报错（裁定 F：不属于任何计划就没有「该告诉谁」
   这个问题可答；处置与 `_handle` 对无 `schedule_task_id` 的 run 一致）。
8. **定时那条腿逐字不变**：一条 `trigger="schedule"` 且**同时挂着计划**的 run，
   照旧只写 `schedule_task` 的账（consecutive_failures + last_run 的 run_final 段），
   盒子**零行**——哪怕计划的 `notify_event` 是 `always`。这条钉的是本次改动唯一真正的
   风险面：两条腿互相漏（定时那次再多出一行盒子 = 同一次执行两条通知）。
   既有定时行为的完整面由 `tests/test_schedule_notify_hook.py` ①③④ 钉，本例只钉
   「没有多出来的东西」。
9. 计划 API：创建/更新 `notify_event` 生效并回显；词表外值 422 且 `details.allowed` 全量。
10. 词表门：`RUN_FINISHED` 在 `INBOX_ONLY_EVENTS` 而**不在** `SUBSCRIPTION_EVENTS`，
    且后端盒子展示词 ↔ 前端手抄逐字相等（跨语言门，与 test_d331 第 8 组同尺）。

**手法：直接 await `notify_hooks.on_run_finalized(...)`，不绕 `core.run_finalized`。**
core 那一层吞一切异常（那是它的口径，也是它自己的测试钉的），绕过去跑本文件的话，
「零行」的三种成因（本来就不该发 / 钩子压根没跑 / 钩子抛穿了）在断言里长得一模一样——
一个拼错的列名会让 1/3/7 全绿。直调钩子让抛穿变响亮的红。
run 行与计划行直插 ORM 的理由同 test_s9：它们不是本刀的写入方，本刀验的是钩子的判定
与计划列的读写。每用例 conftest 已 TRUNCATE 全表。
"""
from __future__ import annotations

import json
import pathlib
import re

import pytest
from sqlalchemy import func, select

from app.modules.execution.models import RunRecord
from app.modules.notify import hooks as notify_hooks
from app.modules.notify import template
from app.modules.notify.models import (
    INBOX_ONLY_EVENTS,
    SUBSCRIPTION_EVENTS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    NotifyInbox,
)
from app.modules.schedule.models import ScheduleTask
from app.modules.testplan.models import PLAN_NOTIFY_EVENTS, PlanFollower

_BASE = "/api/v1"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
_FE_INBOX = _ROOT / "web" / "src" / "api" / "notifyInbox.ts"


# ——————————————————————— 小工具 ———————————————————————

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _drop_member(client, h, pid: str, uid: str) -> None:
    r = await client.delete(f"{_BASE}/projects/{pid}/members/{uid}", headers=h)
    assert r.status_code == 200, r.text


async def _create_plan(client, h, pid: str, name: str, *,
                       notify_event: str | None = None) -> dict:
    """走真 HTTP 建计划：顺带把「创建路径认这一列」这件事也钉住了（少发这一键 = 用后端默认）。"""
    body: dict = {"project_id": pid, "name": name}
    if notify_event is not None:
        body["notify_event"] = notify_event
    r = await client.post(_BASE + "/plans", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _follow(session, pid: str, plan_id: str, uid: str) -> None:
    """关注一行直插 ORM：plan_follow 端点要 :update 位，而那与本刀无关（同 test_s9 的取舍）。"""
    session.add(PlanFollower(plan_id=plan_id, user_id=uid, project_id=pid))
    await session.commit()


async def _seed_run(session, pid: str, *, run_id: str, plan_id: str | None,
                    trigger: str, created_by: str | None,
                    snapshot: dict | None = None) -> None:
    """只造钩子要读的那几列（plan_id / trigger / created_by 走 summary，不读行）。

    status 故意不派上用场：钩子中非定时那条读的是入参 `ok`（runner 由
    `status == "passed"` 算出，见 runner.py:729），不是这一列——所以「通过 / 失败」在
    测试里由 ok=True/False 表达，改 status 不会改变结论，也就不会给出一条假绿。
    """
    session.add(RunRecord(id=run_id, project_id=pid, subject_type="scenario",
                          subject_id="sc1", subject_name="场景甲", trigger=trigger,
                          status="failed", plan_id=plan_id, created_by=created_by,
                          request_snapshot=snapshot))
    await session.commit()


async def _rows(session, uid: str) -> list[NotifyInbox]:
    """某个人的盒子行。不 rollback：`session` 与钩子用的是同一个会话（conftest 的
    `app` 把 get_db 覆盖到它），自己事务里已提交的写本来就读得到（test_d331._rows 同判据）。"""
    return list((await session.execute(
        select(NotifyInbox).where(NotifyInbox.receiver_id == uid)
        .order_by(NotifyInbox.created_at, NotifyInbox.id))).scalars().all())


async def _n_total(session) -> int:
    """全表盒子行数。用于「零行」的断言：按人查会漏掉发错对象的行。"""
    return int((await session.execute(select(func.count()).select_from(NotifyInbox)))
               .scalar_one())


async def _fire(session, *, run_id: str, pid: str, trigger: str, ok: bool,
                created_by: str | None = None) -> None:
    """直调钩子（异常不吞——理由见模块 docstring 的「手法」段）。"""
    await notify_hooks.on_run_finalized(
        session, run_id=run_id, project_id=pid, trigger=trigger, ok=ok,
        summary={"run_id": run_id, "status": "passed" if ok else "failed",
                 "trigger": trigger, "created_by": created_by,
                 "finished_at": "2026-12-13T02:00:00+00:00", "stats": {"total": 3}})


async def _scene(client, make_user, session, tag: str, *,
                 notify_event: str | None = "on_failure") -> dict:
    """项目 + admin + 计划（带指定的通知档）。admin 兼做成员：收件人不需要权限位
    （盒子只按 receiver_id 过滤），把权限面混进来会让本文件的红变成「角色种子变了」。"""
    _u, h = await make_user("s7" + tag, admin=True)
    pid = await _proj(client, h, "S7" + tag)
    await _member(client, h, pid, _u.id)
    plan = await _create_plan(client, h, pid, "结算回归" + tag, notify_event=notify_event)
    return {"u": _u, "h": h, "pid": pid, "plan": plan}


# ══════════════ 1~4：三值档各自的发射形状 ══════════════

@pytest.mark.anyio
async def test_none_writes_nothing_even_when_run_failed(client, make_user, session) -> None:
    """验收「关闭时零通知」。也是存量行的形状：列的 server_default 就是 none。"""
    sc = await _scene(client, make_user, session, "none", notify_event="none")
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _seed_run(session, sc["pid"], run_id="r-none", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=sc["u"].id)
    await _fire(session, run_id="r-none", pid=sc["pid"], trigger="manual", ok=False)
    assert await _n_total(session) == 0
    # 正对照：同一场景把档位改成 on_failure 就有一行 —— 否则上面那个 0 只是「钩子没跑」
    r = await client.patch(f"{_BASE}/plans/{sc['plan']['id']}",
                           json={"project_id": sc["pid"], "notify_event": "on_failure"},
                           headers=sc["h"])
    assert r.status_code == 200, r.text
    await _fire(session, run_id="r-none", pid=sc["pid"], trigger="manual", ok=False)
    assert await _n_total(session) == 1


@pytest.mark.anyio
async def test_on_failure_writes_one_row_per_follower(client, make_user, session) -> None:
    """`on_failure` + 失败 ⇒ 每个关注人一行，且行里是中文展示词认得出的形状。"""
    sc = await _scene(client, make_user, session, "fail")
    mate, _hm = await make_user("s7mate", admin=True)
    await _member(client, sc["h"], sc["pid"], mate.id)
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _follow(session, sc["pid"], sc["plan"]["id"], mate.id)
    await _seed_run(session, sc["pid"], run_id="r-fail", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=mate.id)

    await _fire(session, run_id="r-fail", pid=sc["pid"], trigger="manual", ok=False,
                created_by=mate.id)

    mine = await _rows(session, sc["u"].id)
    theirs = await _rows(session, mate.id)
    assert len(mine) == 1 and len(theirs) == 1, "两个关注人各一行"
    row = mine[0]
    assert row.event == "RUN_FINISHED" and row.object_type == "TEST_PLAN"
    assert row.project_id == sc["pid"]
    assert row.status == "UNREAD"
    assert row.operator_id == mate.id and row.operator_name == mate.name
    # objects 是薄快照（[{id, name}]），计划名在场才拼得出人话的句子
    assert row.objects == [{"id": sc["plan"]["id"], "name": "结算回归fail"}]
    # 「正文中文、不含枚举字面码」的落点：后端只存 event，所以这条钉的是
    # 这个 event **有**中文展示词（漏了前端就念生码，而那不算报错）。
    label = template.INBOX_ONLY_EVENT_LABEL.get(row.event)
    assert label and "RUN_FINISHED" not in label
    dumped = json.dumps([{"event": r.event, "objects": r.objects} for r in mine],
                        ensure_ascii=False)
    assert "RUN_FINISHED" not in dumped.replace('"event": "RUN_FINISHED"', "")


@pytest.mark.anyio
async def test_on_failure_stays_silent_when_run_passed(client, make_user, session) -> None:
    sc = await _scene(client, make_user, session, "pass")
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _seed_run(session, sc["pid"], run_id="r-pass", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=sc["u"].id)
    await _fire(session, run_id="r-pass", pid=sc["pid"], trigger="manual", ok=True)
    assert await _n_total(session) == 0
    # 正对照：同一场景换成 always 就有行（0 不是因为这条 run 压根不可通知）
    r = await client.patch(f"{_BASE}/plans/{sc['plan']['id']}",
                           json={"project_id": sc["pid"], "notify_event": "always"},
                           headers=sc["h"])
    assert r.status_code == 200, r.text
    await _fire(session, run_id="r-pass", pid=sc["pid"], trigger="manual", ok=True)
    assert await _n_total(session) == 1


@pytest.mark.anyio
async def test_always_notifies_on_passing_run(client, make_user, session) -> None:
    """三值里的第三档：通过也要知道的人确实有开关（布尔表达不了的那一批）。"""
    sc = await _scene(client, make_user, session, "always", notify_event="always")
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _seed_run(session, sc["pid"], run_id="r-always", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=sc["u"].id)
    await _fire(session, run_id="r-always", pid=sc["pid"], trigger="manual", ok=True)
    rows = await _rows(session, sc["u"].id)
    assert len(rows) == 1 and rows[0].event == "RUN_FINISHED"


# ══════════════ 5~6：收件人这条轴 ══════════════

@pytest.mark.anyio
async def test_executor_gets_a_row_even_without_following(client, make_user, session) -> None:
    """裁定 B + 裁定 E 的钉：执行人没关注也收到。

    这行同时是「没照抄 `emit_inbox` 口径 ⑥」的正对照——那个函数会
    `rows = [... if r != op]` 把操作人剔掉，照搬过来这一格就是 0 行。
    场景里只有执行人一个人：他不关注，所以「有一行」只能来自「并了执行人」这一个原因。
    """
    sc = await _scene(client, make_user, session, "actor", notify_event="always")
    await _seed_run(session, sc["pid"], run_id="r-actor", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=sc["u"].id)
    assert await _n_total(session) == 0, "前提：没人关注"
    await _fire(session, run_id="r-actor", pid=sc["pid"], trigger="manual", ok=False,
                created_by=sc["u"].id)
    rows = await _rows(session, sc["u"].id)
    assert len(rows) == 1, "执行人即使不关注也要收到（后台长任务的事后结果，不是即时自我提醒）"
    assert rows[0].operator_id == sc["u"].id, "操作人仍是这次执行人（谁动的事件本身）"


@pytest.mark.anyio
async def test_ex_member_follower_gets_nothing(client, make_user, session) -> None:
    """裁定 B 的成员判据：移出项目的前关注人一条都不写（同 inbox_hooks 口径 ①）。

    带正对照：同一次执行里在册的另一位收得到。少了这一句，「他没收到」与
    「整条路压根没发」在断言里同一个形状。
    """
    sc = await _scene(client, make_user, session, "left", notify_event="always")
    gone, _hg = await make_user("s7gone", admin=True)
    await _member(client, sc["h"], sc["pid"], gone.id)
    await _follow(session, sc["pid"], sc["plan"]["id"], gone.id)
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _drop_member(client, sc["h"], sc["pid"], gone.id)

    await _seed_run(session, sc["pid"], run_id="r-left", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=gone.id)
    await _fire(session, run_id="r-left", pid=sc["pid"], trigger="manual", ok=False,
                created_by=gone.id)

    assert await _rows(session, gone.id) == [], "移出项目后继续收该项目的消息是漏，不是历史消息"
    assert len(await _rows(session, sc["u"].id)) == 1, "同一次执行里在册的关注人照收（正对照）"
    # 执行人自己也被成员判据挡掉了（他已不是成员）⇒ 全表只有一行
    assert await _n_total(session) == 1


@pytest.mark.anyio
async def test_run_without_plan_writes_nothing_and_does_not_raise(client, make_user,
                                                                  session) -> None:
    """裁定 F：plan_id 为空 = 这条 run 不来自任何计划 ⇒ 不发不记账不造假，且不抛。

    故意用 notify_event="always" 的计划在场：证明「零行」是因为这条 run 没归属，
    不是因为项目里根本没有会说话的计划。
    """
    sc = await _scene(client, make_user, session, "orphan", notify_event="always")
    await _follow(session, sc["pid"], sc["plan"]["id"], sc["u"].id)
    await _seed_run(session, sc["pid"], run_id="r-orphan", plan_id=None,
                    trigger="manual", created_by=sc["u"].id)
    await _fire(session, run_id="r-orphan", pid=sc["pid"], trigger="manual", ok=False,
                created_by=sc["u"].id)
    assert await _n_total(session) == 0


@pytest.mark.anyio
async def test_plan_from_another_project_is_not_notified(client, make_user, session) -> None:
    """越界防线：run 行带着别的项目的 plan_id 时一条都不发。

    正常情况下 plan_id 与 project_id 同项目（plan_execute 按 ctx.plan_id 出生盖章），
    这条钉的是「一条能跨项目发通知的漏网写入不会被这个钩子放行」——所以判据用**全表计数**，
    而不是查那个项目的关注人收没收到。
    """
    sc = await _scene(client, make_user, session, "xproj", notify_event="always")
    other_pid = await _proj(client, sc["h"], "S7别的项目")
    await _seed_run(session, other_pid, run_id="r-x", plan_id=sc["plan"]["id"],
                    trigger="manual", created_by=sc["u"].id)
    await _fire(session, run_id="r-x", pid=other_pid, trigger="manual", ok=False,
                created_by=sc["u"].id)
    assert await _n_total(session) == 0
    # 正对照：同一条 run 换成正确的项目就有行
    await _fire(session, run_id="r-x", pid=sc["pid"], trigger="manual", ok=False,
                created_by=sc["u"].id)
    assert len(await _rows(session, sc["u"].id)) == 1


# ══════════════ 7：定时那条腿不许多出东西 ══════════════

@pytest.mark.anyio
async def test_schedule_leg_still_writes_only_the_task_account(client, make_user,
                                                               session) -> None:
    """验收第 3 条唯一可自动化的形式：定时那次**不多出一行盒子**。

    场景刻意做成「定时任务打的正是这个计划」（`_fire_plan` → plan_execute → run 同时带
    schedule_task_id 与 plan_id，schedule/service.py:854 + testplan/services.py:3464），
    且计划的档位是 `always`：如果两条腿互相漏，这一次就会多出盒子行 = 同一次执行两条通知。
    同时钉账照旧写：consecutive_failures 是**唯一写入方**那条纪律没被新代码分走。
    """
    sc = await _scene(client, make_user, session, "sch", notify_event="always")
    plan_id = sc["plan"]["id"]
    await _follow(session, sc["pid"], plan_id, sc["u"].id)
    task = ScheduleTask(project_id=sc["pid"], name="夜间计划", subject_type="plan",
                        subject_id=plan_id, cron="* * * * *", notify_channel_ids=[],
                        consecutive_failures=1)
    session.add(task)
    await session.commit()
    await _seed_run(session, sc["pid"], run_id="r-sch", plan_id=plan_id,
                    trigger="schedule", created_by=sc["u"].id,
                    snapshot={"schedule_task_id": task.id})

    await _fire(session, run_id="r-sch", pid=sc["pid"], trigger="schedule", ok=False,
                created_by=sc["u"].id)

    await session.rollback()
    fresh = (await session.execute(
        select(ScheduleTask).where(ScheduleTask.id == task.id))).scalar_one()
    await session.refresh(fresh)
    assert fresh.consecutive_failures == 2, "计数的唯一写入方仍是 _handle（本次没被分走）"
    lr = fresh.last_run
    lr = json.loads(lr) if isinstance(lr, str) else lr
    assert lr and lr["run_final"]["ok"] is False
    assert lr["run_final"]["reason"] == "未绑定通知渠道"

    assert await _n_total(session) == 0, \
        "定时那条腿多写了盒子行 = 同一次执行两条通知（两条腿不许合并的正当理由）"


# ══════════════ 8：计划 API 的读写与词表门 ══════════════

@pytest.mark.anyio
async def test_plan_api_roundtrips_notify_event(client, make_user, session) -> None:
    """创建/更新都生效并回显（写路径不回显的话，表单重开会显示成没保存上）。"""
    sc = await _scene(client, make_user, session, "api", notify_event="on_failure")
    plan_id = sc["plan"]["id"]
    assert sc["plan"]["notify_event"] == "on_failure", "创建回执就要带回来"

    got = await client.get(f"{_BASE}/plans/{plan_id}", params={"project_id": sc["pid"]},
                           headers=sc["h"])
    assert got.status_code == 200, got.text
    assert got.json()["notify_event"] == "on_failure"

    upd = await client.patch(f"{_BASE}/plans/{plan_id}",
                             json={"project_id": sc["pid"], "notify_event": "always"},
                             headers=sc["h"])
    assert upd.status_code == 200, upd.text
    assert upd.json()["notify_event"] == "always"

    # 不带这一键 = 不动（不是「改成 none」）：这是 PlanUpdateIn 用 str|None 而不用哨兵的口径
    keep = await client.patch(f"{_BASE}/plans/{plan_id}",
                              json={"project_id": sc["pid"], "description": "只改描述"},
                              headers=sc["h"])
    assert keep.status_code == 200, keep.text
    assert keep.json()["notify_event"] == "always"

    lst = await client.get(_BASE + "/plans", params={"project_id": sc["pid"]}, headers=sc["h"])
    assert lst.status_code == 200, lst.text
    assert [p["notify_event"] for p in lst.json()["items"]] == ["always"], "列表也回显"


@pytest.mark.anyio
async def test_plan_api_defaults_to_none(client, make_user, session) -> None:
    """创建时不带这一键 ⇒ none（= 存量行为；两处默认必须是同一个词）。"""
    sc = await _scene(client, make_user, session, "dflt", notify_event=None)
    assert sc["plan"]["notify_event"] == "none"


@pytest.mark.anyio
async def test_plan_api_rejects_unknown_notify_event(client, make_user, session) -> None:
    """词表外值 422 且 `details.allowed` 给全量（静默改成 none 会造出「我明明选了每次」）。"""
    sc = await _scene(client, make_user, session, "422")
    for body in ({"project_id": sc["pid"], "name": "枚外新建", "notify_event": "on_fail"},
                 {"project_id": sc["pid"], "notify_event": ""},
                 {"project_id": sc["pid"], "notify_event": "NONE"}):
        r = await (client.post(_BASE + "/plans", json=body, headers=sc["h"])
                   if "name" in body else
                   client.patch(f"{_BASE}/plans/{sc['plan']['id']}", json=body, headers=sc["h"]))
        assert r.status_code == 422, (body, r.text)
        det = r.json()["details"]
        assert det["notify_event"] == body["notify_event"]
        assert det["allowed"] == list(PLAN_NOTIFY_EVENTS), det


# ══════════════ 9：词表门（本次动的是盒子那两份） ══════════════

def test_run_finished_lives_on_the_box_side_only() -> None:
    """`RUN_FINISHED` 只在 INBOX_ONLY_EVENTS，绝不进订阅面的任何一份真值。

    与 test_d331 第 8 组同一把尺，只是对象换成新加的那个值：订阅页的选项表是
    `SUBSCRIPTION_EVENTS` / `SUBSCRIPTION_EVENTS_BY_OBJECT` 的镜像（`_check_enum` 拿它 422），
    把它加进去 = 开一个「订了也永不触发」的选项（D323 判这是这套订阅面最坏的失效）。
    逐位置判，少判一个就会有一种「只补了一处」的半落地。
    """
    assert "RUN_FINISHED" in INBOX_ONLY_EVENTS
    assert "RUN_FINISHED" not in SUBSCRIPTION_EVENTS, \
        "混进可订阅事件：订阅页会多一个建不出来的选项"
    for obj, evs in SUBSCRIPTION_EVENTS_BY_OBJECT.items():
        assert "RUN_FINISHED" not in evs, obj + " 的事件表里混进了 RUN_FINISHED"
    # 三值档自己也要有一道门：钩子按字符串比对，词表哪天加第四档而钩子没跟上就是静默漏发
    assert set(PLAN_NOTIFY_EVENTS) == {"none", "on_failure", "always"}
    assert set(template.INBOX_ONLY_EVENT_LABEL) == set(INBOX_ONLY_EVENTS), \
        "盒子专有事件与展示词表分叉：" + str(
            set(INBOX_ONLY_EVENTS) ^ set(template.INBOX_ONLY_EVENT_LABEL))


def test_run_finished_label_matches_the_frontend_copy() -> None:
    """后端 INBOX_ONLY_EVENT_LABEL ↔ 前端同名手抄逐字相等，且含 RUN_FINISHED。

    跨语言门（与 test_d331 的 `test_inbox_label_matches_the_frontend_copy` 同尺）：
    读前端源文本比对，因为分叉的表现是消息中心念出「张三 · RUN_FINISHED · 结算回归」
    ——**而这不算报错**。本例是 S-7 新加的那处手抄的落点，不写就是「迟早分叉」的那一处。
    """
    fe = _FE_INBOX.read_text(encoding="utf-8")
    seg = fe.split("const INBOX_ONLY_EVENT_LABEL", 1)[1].split("};", 1)[0]
    fe_labels = dict(re.findall(r'^\s*([A-Z_]+)\s*:\s*"([^"]+)"', seg,
                                              re.M))
    assert fe_labels == dict(template.INBOX_ONLY_EVENT_LABEL), \
        "盒子展示词两边不一致：后端=" + str(dict(template.INBOX_ONLY_EVENT_LABEL)) \
        + " 前端=" + str(fe_labels)
    assert fe_labels.get("RUN_FINISHED"), "前端没给 RUN_FINISHED 配中文词"
    assert fe_labels, "解析器没解析出任何东西 = 本例是永绿断言（正对照缺失）"

    alias = fe.split("export type InboxEvent =", 1)[1].split(";", 1)[0]
    assert "NotifyEvent" in alias, \
        "盒子类型必须建立在订阅事件别名之上，否则订阅面改名时这边静默滞旧"
    assert "RUN_FINISHED" in alias, "盒子类型没收下 RUN_FINISHED：前端渲染不到这条消息"


def test_plan_form_offers_all_three_gears() -> None:
    """计划表单的三个档位与后端词表逐一对应（少一个档 = 那一档配不出来）。

    钉的是 value 而不是中文 label：中文改了这里不该红，档位改了必须红。
    读源文本而不是渲染组件：文案与 testid 是冻结口径（plans.test.tsx 那批 body 断言
    已经覆盖交互），这里只钉「三档都在、值对得上」。
    """
    src = (_ROOT / "web" / "src" / "pages" / "plans.tsx").read_text(encoding="utf-8")
    seg = src.split('data-testid="plan-field-notify-event"', 1)[1].split("]}", 1)[0]
    values = set(re.findall(r'value: "([a-z_]+)"', seg))
    assert values == set(PLAN_NOTIFY_EVENTS), "表单档位与后端词表分叉：" + str(
        sorted(values ^ set(PLAN_NOTIFY_EVENTS)))
