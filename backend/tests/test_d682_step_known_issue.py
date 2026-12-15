"""D682 ⑤（后端腿·「标记为已知问题」）：`POST` / `DELETE` `/runs/{run_id}/steps/{step_key}/known-issue`。

计划 ⑤ 的原话是「『标记为已知问题』写 `fake_error` 并留操作人」。**业主 2026-12-15 裁定
「新列不改口径」**，所以本文件钉的是这一条改写后的形状：只记录谁在什么时候把哪一步认成了
已知问题、说了句什么；**通过率、`run_record.status`、`fake_error` 一个字都不动**。

钉这些（每条都对应一个能量出来的错法）：
① **零口径改动**是这条链路最要紧的钉：标记前后 `run_record.status`、`stats`、`pass_rate`
   逐字节相同，且 `run_step_result.status` 没被写、`fake_error` 那族列没被碰。这类"顺手也
   把状态改一下吧"的冲动正是业主否掉原方案的原因，所以它必须是断言而不是注释。
② 存的是**独立表**而不是热表的列：保留期清理会整批 DELETE `run_step_result`
   （taskcenter/services.py:472），标在热列上的结论活不过 90 天，而报告页在那之后仍读得到
   （冷表回落那条腿）⇒ 显示"没人标过"是假阴性。这里用「删掉热表行后标记仍在」正面钉住。
③ 一行 = 当前是标记状态：撤销 = 删行，撤销后读面里**没有这一条**（不是 marked=false 的
   一行）。两态列会让每个读腿多背一条 WHERE，漏一处就复活旧标记。
④ 重复标记 = 改备注且幂等，不 409、不叠第二行；`marked_by` / `marked_at` **保持第一个人**
   （那两个字段答的是"谁最早认的"）。
⑤ 撤销不存在的标记 = 幂等成功（两个人同时点撤销，后一个不该看到红色错误）。
⑥ 指到不存在的步骤 = 404；指到已过保留期的步骤 = **409 `archived`**（标上去会成为一条
   永远不会再被显示的孤儿行，"标上了但谁也看不到"必须当场拒绝）。跨项目 run = 404。
⑦ 出参与读面带 `marked_by`（id，NOT NULL 列）与 `marked_by_name`（表名 join 出的姓名，
   人已被删时 None 而不是顶上一串 uuid）。
⑧ 真库反射：表在、六列形状对、复合 PK 就是唯一约束（**不叠同名 UniqueConstraint**）、
   除 PK 外零索引、零外键。
⑨ 权限位：写位 `api:run:update`，READONLY（`*:read`）拿不到；缺位是 403 且 `details.perm`
   是那条位名（D38 契约字段）。

不钉：前端那颗钮与徽章（在 web 侧）；审计行（由 `@service` 的审计腿承载，
`core/service.py` 的 `_http_audit` 对 body 方法路由恒落行，那张面由 test_d110 的
`test_write_services_are_auditable` 钉存在性）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import delete, inspect, select

from app.modules.execution.models import RunArchive, RunRecord, RunStepKnownIssue, RunStepResult

_BASE = "/api/v1"
_TABLE = "run_step_known_issue"
# 迁移 0107 建的六列（金线：多一列少一列都算分叉）。选型依据见 0107 的 docstring。
_COLS = {"run_id": 36, "step_key": 64, "row_no": None, "note": None,
         "marked_by": 36, "marked_at": None}
_PK = ["run_id", "step_key", "row_no"]


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run_with_step(session, pid: str, *, step_key: str = "step-a", row_no: int = 0,
                         status: str = "fail") -> RunRecord:
    """落一条 failed run + 一步 fail 明细，返回 run。

    `flush()` 不是装饰：`run.id` 由 `default=new_id` 在 flush 时才生成（本仓先例
    tests/test_d2_ui_reports.py:169）。
    `stats` 显式给一份，好让「标记前后通过率一字不动」那条断言有东西可比 —— 不靠默认值，
    默认值是什么不是这条断言的依据。
    """
    run = RunRecord(project_id=pid, subject_type="scenario", subject_id="scn-1",
                    subject_name="下单场景", trigger="manual", status="failed",
                    started_at=datetime(2026, 12, 15, 3, 0, 0),
                    finished_at=datetime(2026, 12, 15, 3, 0, 7),
                    elapsed_ms=7000,
                    stats={"total": 4, "pass": 2, "fail": 2, "skip": 0, "error": 0})
    session.add(run)
    await session.flush()
    session.add(RunStepResult(
        run_id=run.id, step_key=step_key, row_no=row_no, kind="h_api_case", status=status,
        subject_name="创建订单", elapsed_ms=1234,
        detail={"request": {"method": "POST", "url": "http://t/orders"},
                "response": {"status_code": 500},
                "assertions": [{"type": "json_path_equals", "path": "$.code",
                                "expected": "0", "actual": "500", "passed": False}]},
    ))
    await session.commit()
    return run


async def _mark(client, h, pid: str, run_id: str, step_key: str = "step-a", **body) -> object:
    return await client.post(_BASE + f"/runs/{run_id}/steps/{step_key}/known-issue",
                             headers=h, json={"project_id": pid, **body})


async def _clear(client, h, pid: str, run_id: str, step_key: str = "step-a", **body) -> object:
    # httpx 的 AsyncClient 没有 `delete(json=...)`（快捷方法不带体），带体的 DELETE 只能走
    # request()。本仓同类先例 tests/test_d139_env_delete_refs.py:44 —— 后端入参模型统一从
    # body 读 project_id，前端那侧同一条约定写在 web/src/api/client.ts:125。
    return await client.request("DELETE", _BASE + f"/runs/{run_id}/steps/{step_key}/known-issue",
                                json={"project_id": pid, **body}, headers=h)


async def _report(client, h, pid: str, run_id: str) -> dict:
    r = await client.get(_BASE + f"/reports/{run_id}", headers=h, params={"project_id": pid})
    assert r.status_code == 200, r.text
    return r.json()


async def _rows(session, run_id: str) -> list[RunStepKnownIssue]:
    return list((await session.execute(
        select(RunStepKnownIssue).where(RunStepKnownIssue.run_id == run_id)
    )).scalars().all())


# ═══════════════ ① 零口径改动（业主裁定的正面钉）═══════════════
async def test_marking_changes_nothing_but_the_mark(client, make_user, session) -> None:
    """标记前后：run 状态、stats、pass_rate、步骤状态、步骤数 —— 逐字节相同。

    这条是本文件存在的理由。原方案（写 `fake_error`）会把一次真实故障从分子挪进
    「已执行、不追究」，而 `fake_error` 参与的终态/分母谓词散在五个模块五个常量里
    （core/automation_sync、api_test/services、scenario/orchestration、taskcenter/schemas、
    testplan/services）—— 人手一按就同时改这五处的答案，那是产品裁定而不是这条记录该做的事。
    业主裁「新列不改口径」，所以这里把"没改"钉成断言。
    """
    _, h = await make_user("ki1")
    pid = await _proj(client, h, "KI 零口径")
    run = await _run_with_step(session, pid)
    run_id = run.id  # 先取走：下面任何失败请求会回卷共享 session（本仓 harness 的坑）

    before = await _report(client, h, pid, run_id)
    r = await _mark(client, h, pid, run_id, note="第三方网关偶发 500，已知")
    assert r.status_code == 200, r.text

    after = await _report(client, h, pid, run_id)
    for key in ("status", "stats", "pass_rate", "elapsed_ms", "steps"):
        assert after[key] == before[key], f"标记把 {key} 改了：{before[key]!r} → {after[key]!r}"
    # 步骤状态本身也没动（不是"看起来没动"：直接读库里那一行，绕开报告层的折叠口径）
    step = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == run_id)
    )).scalars().one()
    assert step.status == "fail"

    # 撤销同样不动口径（撤销更不该"回滚"什么 —— 当初就没改过）
    r = await _clear(client, h, pid, run_id)
    assert r.status_code == 200, r.text
    after2 = await _report(client, h, pid, run_id)
    for key in ("status", "stats", "pass_rate", "elapsed_ms", "steps"):
        assert after2[key] == before[key], f"撤销把 {key} 改了：{key}"


# ═══════════════ ② 独立表：保留期删掉热表行后标记仍在 ═══════════════
async def test_mark_survives_retention_deleting_the_hot_step_row(client, make_user, session) -> None:
    """保留期清理会 DELETE `run_step_result` 的行，标记不能随之消失。

    这就是"加新列"与"独立表"的实际分叉点：列会被一起删（搬冷只带 `run_archive` 那 10 列镜像
    面，标记不在其中），表不会。人标它的动机正是「这事我们知道、别再查了」，那句话过期蒸发
    等于替历史改口。这里模拟清理的写腿（删热行）并留下冷表引用面，然后要求报告页仍说得出
    「谁标的」。
    """
    _, h = await make_user("ki2")
    pid = await _proj(client, h, "KI 寿命")
    run = await _run_with_step(session, pid)
    run_id = run.id
    r = await _mark(client, h, pid, run_id, note="已知：网关抖动")
    assert r.status_code == 200, r.text
    marked_by = r.json()["marked_by"]

    # 保留期清理的写腿：引用面转冷，随后 DELETE 整批热表行（taskcenter/services.py:461-473）
    session.add(RunArchive(run_id=run_id, step_key="step-a", row_no=0, kind="h_api_case",
                           status="fail", subject_name="创建订单", elapsed_ms=1234))
    await session.execute(delete(RunStepResult).where(RunStepResult.run_id == run_id))
    await session.commit()

    body = await _report(client, h, pid, run_id)
    assert len(body["known_issues"]) == 1, body
    assert body["known_issues"][0]["note"] == "已知：网关抖动"
    assert body["known_issues"][0]["marked_by"] == marked_by


# ═══════════════ ③ 一行 = 当前是标记状态；撤销 = 行真的没了 ═══════════════
async def test_clear_removes_the_row_rather_than_flagging_it(client, make_user, session) -> None:
    """撤销之后库里没有这一行，读面里也没有这一条 —— 不是 marked=false 的残留行。

    为什么钉死：如果用 `cleared_at` 那种两态列，「现在是已知问题吗」就变成每个读腿都要背的
    一条 `WHERE cleared_at IS NULL`，漏背一处的后果是已撤销的标记在某个界面上悄悄复活。
    漏删只是少一次刷新（肉眼可见），漏一个 WHERE 是撒谎（看不见）。
    """
    _, h = await make_user("ki3")
    pid = await _proj(client, h, "KI 撤销")
    run = await _run_with_step(session, pid)
    run_id = run.id

    assert (await _mark(client, h, pid, run_id, note="标一下")).status_code == 200
    assert len(await _rows(session, run_id)) == 1

    r = await _clear(client, h, pid, run_id)
    assert r.status_code == 200, r.text
    assert r.json()["marked"] is False
    assert await _rows(session, run_id) == [], "撤销必须是删行，不是留一条 false"
    assert (await _report(client, h, pid, run_id))["known_issues"] == []


# ═══════════════ ④ 重复标记 = 改备注，操作人保持第一个人 ═══════════════
async def test_remark_edits_note_and_keeps_the_first_marker(client, make_user, session) -> None:
    """再标一次不 409、不叠行；`marked_by` 仍是最早认下来的那个人。

    为什么不 409：界面上「又点了一次」与「想补一句话」按点击区分不出来，而 409 会让人以为
    没标上、去重试，重试又撞一次 —— 一个只会让人怀疑界面的错误码。
    为什么换人不更新：那两个字段答的是「谁最早认的这件事」，后一个人补备注不该把结论改成
    自己的名字。（撤销后重标会换人 —— 那是新的一次认定，语义正确，由 ③ 那条覆盖。）
    """
    _, h = await make_user("ki4")
    other, h2 = await make_user("ki4b")
    pid = await _proj(client, h, "KI 重复标")
    run = await _run_with_step(session, pid)
    run_id = run.id
    other_id = other.id  # 提前取走：下面 PUT 会让共享 session 里的对象过期（本仓 harness 的坑）
    # 第二个人得先是这个项目的成员，否则他撞的是「无此项目权限」而不是我们要测的那条腿。
    # 项目成员改角色的先例 tests/test_adb_device.py:315。
    assert (await client.put(f"{_BASE}/projects/{pid}/members/{other_id}",
                             json={"role_code": "MEMBER"}, headers=h)).status_code == 200

    first = await _mark(client, h, pid, run_id, note="网关抖动")
    assert first.status_code == 200, first.text
    first_by = first.json()["marked_by"]
    first_at = first.json()["marked_at"]
    assert first.json()["marked_by_name"], "出参得带姓名，界面那一格是给人读的"

    second = await _mark(client, h2, pid, run_id, note="网关抖动，已提工单 OPS-77")
    assert second.status_code == 200, second.text
    assert second.json()["note"] == "网关抖动，已提工单 OPS-77"
    assert second.json()["marked_by"] == first_by, "补备注不该把操作人改成自己"
    assert second.json()["marked_at"] == first_at, "同上，时间也是最早那次"
    assert second.json()["marked_by"] != other_id

    assert len(await _rows(session, run_id)) == 1, "重复标记不许叠第二行"


async def test_mark_without_note_is_allowed(client, make_user, session) -> None:
    """不写备注也能标：标记这个动作本身已经说完主事实，note 是补充。

    反过来说清楚边界：`marked_by` / `marked_at` **不可空**（业主裁的原话是「并留操作人」，
    可空就是允许这个功能把自己最要紧的那半丢掉），而 note 可空。两个方向都是断言。
    """
    _, h = await make_user("ki5")
    pid = await _proj(client, h, "KI 无备注")
    run = await _run_with_step(session, pid)
    run_id = run.id
    r = await _mark(client, h, pid, run_id)
    assert r.status_code == 200, r.text
    assert r.json()["marked"] is True
    assert r.json()["note"] is None
    assert r.json()["marked_by"], "操作人必须落下（NOT NULL 列）"
    assert r.json()["marked_at"], "标记时刻必须落下"


async def test_overlong_note_is_422_not_truncated(client, make_user, session) -> None:
    """超长备注 422，不静默截断 —— 截断会偷偷改人写的话。"""
    _, h = await make_user("ki6")
    pid = await _proj(client, h, "KI 长备注")
    run = await _run_with_step(session, pid)
    run_id = run.id  # 先取走：422 那次会回卷共享 session
    r = await _mark(client, h, pid, run_id, note="长" * 2001)
    assert r.status_code == 422, r.text
    assert (await _rows(session, run_id)) == [], "被拒的那次一行都不该落"


# ═══════════════ ⑤ 撤销幂等 ═══════════════
async def test_clearing_an_unmarked_step_is_idempotent(client, make_user, session) -> None:
    """没标过就撤销 = 200 + marked=false。两个人同时点撤销，后一个不该看到红色错误。

    与标记腿不对称是有意的：那边入参指向不存在的步骤是**错**（404），这边"本来没标"不是错。
    撤销一条孤儿标记也成功（并顺手把它清掉），所以撤销腿不校验步骤存在。
    """
    _, h = await make_user("ki7")
    pid = await _proj(client, h, "KI 幂等撤销")
    run = await _run_with_step(session, pid)
    r = await _clear(client, h, pid, run.id)
    assert r.status_code == 200, r.text
    # 出参与标记腿同一个模型（撤销不是一条更窄的响应）：没标过时那四个可空字段是 null、
    # 键还在。前端读的是同一个解析路径，缺键和 null 在 TS 侧是两种写法，钉成整字典。
    assert r.json() == {"ok": True, "step_key": "step-a", "row_no": 0, "marked": False,
                        "note": None, "marked_by": None, "marked_by_name": None,
                        "marked_at": None}, r.text


# ═══════════════ ⑥ 三种指错，三种答案 ═══════════════
async def test_marking_a_step_that_does_not_exist_is_404(client, make_user, session) -> None:
    """指到不存在的步骤 ⇒ 404，且不留孤儿行。

    标记按 (run_id, step_key, row_no) 精确寻址；界面上那颗钮就在明细行上，能点说明行在。
    走到这里行却不在 ⇒ 入参是手搓的，静默成功就是收下了一条永远显示不出来的记录。
    """
    _, h = await make_user("ki8")
    pid = await _proj(client, h, "KI 无此步")
    run = await _run_with_step(session, pid)
    run_id = run.id
    r = await _mark(client, h, pid, run_id, step_key="step-不存在", note="x")
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found", r.text
    assert await _rows(session, run_id) == []


async def test_marking_an_archived_step_is_409(client, make_user, session) -> None:
    """热表行没了、冷表还有 ⇒ **409 `archived`**，与 404 分开。

    这两种情况的下一步动作完全不同：404 是"你指错了"，409 是"这一步还在报告上显示，但它的
    明细已过保留期，标记会成为一条谁也看不到的孤儿行"。对归档步骤静默收下标记，就是让人
    以为自己已经把这件事登记过了。
    （撤销腿对同一步仍然成功 —— 清掉孤儿标记永远是好事，见 ⑤。）
    """
    _, h = await make_user("ki9")
    pid = await _proj(client, h, "KI 归档步")
    run = await _run_with_step(session, pid)
    run_id = run.id
    session.add(RunArchive(run_id=run_id, step_key="step-a", row_no=0, kind="h_api_case",
                           status="fail", subject_name="创建订单"))
    await session.execute(delete(RunStepResult).where(RunStepResult.run_id == run_id))
    await session.commit()

    r = await _mark(client, h, pid, run_id, note="x")
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "archived", r.text
    assert await _rows(session, run_id) == [], "归档步不许留下读不出来的标记行"

    # 撤销同一步：成功且无副作用（幂等，见 ⑤）
    r = await _clear(client, h, pid, run_id)
    assert r.status_code == 200, r.text


async def test_cross_project_run_is_404(client, make_user, session) -> None:
    """跨项目的 run 一律 404（与 report_get / run_step_compare / defect 指针同尺：不泄露存在性）。"""
    _, h = await make_user("ki10")
    pid_a = await _proj(client, h, "KI A")
    pid_b = await _proj(client, h, "KI B")
    run = await _run_with_step(session, pid_b)
    run_id = run.id  # 先取走：404 那次请求会回卷共享 session
    for call in (_mark(client, h, pid_a, run_id, note="x"), _clear(client, h, pid_a, run_id)):
        r = await call
        assert r.status_code == 404, r.text
        assert r.json()["code"] == "not_found", r.text
    # B 项目里那一步没被这条越权尝试改动
    assert await _rows(session, run_id) == []


async def test_run_that_does_not_exist_is_404(client, make_user) -> None:
    _, h = await make_user("ki11")
    pid = await _proj(client, h, "KI 无此 run")
    r = await _mark(client, h, pid, "run-不存在", note="x")
    assert r.status_code == 404, r.text
    assert r.json()["details"] == {"run_id": "run-不存在"}, r.text


# ═══════════════ ⑦ 读面形状与姓名解析 ═══════════════
async def test_report_lists_marks_with_the_marker_name(client, make_user, session) -> None:
    """`report_get` 带 `known_issues`：逐条 (step_key,row_no) + 备注 + 操作人 id + 姓名。

    姓名走 `timefmt.APP_USER` 表名 join（契约 4 不许 import iam.models），与
    `created_by_name` 同一写法。批量一次取名字（`.in_`），不逐步查。
    """
    _, h = await make_user("ki12", name="张三")
    pid = await _proj(client, h, "KI 读面")
    run = await _run_with_step(session, pid, step_key="step-a")
    run_id = run.id
    session.add(RunStepResult(run_id=run_id, step_key="step-b", row_no=3, kind="h_api_case",
                              status="fail", subject_name="另一步", elapsed_ms=10))
    await session.commit()
    assert (await _mark(client, h, pid, run_id, step_key="step-a", note="已知A")).status_code == 200
    assert (await _mark(client, h, pid, run_id, step_key="step-b", row_no=3,
                        note="已知B")).status_code == 200

    issues = (await _report(client, h, pid, run_id))["known_issues"]
    assert [(x["step_key"], x["row_no"]) for x in issues] == [("step-a", 0), ("step-b", 3)], \
        "逐行事实按 (step_key,row_no) 平铺，不被 steps 的节点折叠吞掉"
    assert [x["note"] for x in issues] == ["已知A", "已知B"]
    assert {x["marked_by_name"] for x in issues} == {"张三"}
    # 时间形状与同载荷的 started_at 一致（都是裸列 → 裸串），不是同一响应两种形状
    rep = await _report(client, h, pid, run_id)
    assert ("+00:00" in (rep["started_at"] or "")) == ("+00:00" in (issues[0]["marked_at"] or "")), \
        f"同一份载荷里两种时间形状：started_at={rep['started_at']} marked_at={issues[0]['marked_at']}"


async def test_report_known_issues_is_empty_not_null_when_unmarked(client, make_user, session) -> None:
    """没标过 ⇒ `known_issues == []`（不是 None、不是逐步一个 null 的镜像数组）。"""
    _, h = await make_user("ki13")
    pid = await _proj(client, h, "KI 空读面")
    run = await _run_with_step(session, pid)
    body = await _report(client, h, pid, run.id)
    assert body["known_issues"] == []
    assert body["steps"], "步骤本来就有 —— 别把这条读成「没有步骤」"


# ═══════════════ ⑧ 真库反射：表形状 ═══════════════
async def test_0107_table_shape_on_real_db(conn) -> None:
    """表在真库里长这样：六列、复合 PK = (run_id,step_key,row_no)、**除 PK 外零索引**、零外键。

    用 `conn` 而不是 `session`：`inspect()` 要 DBAPI 连接，AsyncSession 不是可反射对象
    （本仓每条「真库反射」用例都收 `conn`，同 test_d682_defect_run_scene:95）。

    为什么不建索引：读路径只有两种，都走 PK —— ① 写腿按 (run_id,step_key,row_no) 精确取一条；
    ② 报告详情按 `run_id` 取这一场所有标记，而 `run_id` 是 PK 最左前缀。没有第二种形状的查询
    就没有第二条索引的收益（同 0085 `run_record.plan_id` 与 0106 那三列的判法）。
    为什么不叠同名 UniqueConstraint：PK 已保证同键唯一，多一份就是 ORM 有、DDL 没有的漂移面，
    会被建表形状门判成多余索引（`RunArchive` 那条注释同一事故）。
    """
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "cols": {c["name"]: c for c in insp.get_columns(_TABLE)},
            "pk": insp.get_pk_constraint(_TABLE),
            "idx": list(insp.get_indexes(_TABLE)),
            "uq": list(insp.get_unique_constraints(_TABLE)),
            "fks": list(insp.get_foreign_keys(_TABLE)),
        }

    got = await conn.run_sync(_read)
    assert _TABLE in got["tables"], "迁移 0107 没建表：pytest 建库时 upgrade head 没吃到它"
    assert set(got["cols"]) == set(_COLS), f"列集分叉：{sorted(got['cols'])}"
    for name, width in _COLS.items():
        col = got["cols"][name]
        # 只有 note 可空：备注可以不说，操作人与时刻不可以没有（业主原话「并留操作人」）。
        assert col["nullable"] is (name == "note"), f"{name} 可空性不对：{col['nullable']}"
        if width is not None:
            assert col["type"].length == width, f"{name} 长度应为 {width}，实际 {col['type']}"
    assert (got["pk"] or {}).get("constrained_columns") == _PK, f"PK 应是 {_PK}：{got['pk']}"
    assert got["idx"] == [], f"除 PK 外不该有索引：{got['idx']}"
    assert got["uq"] == [], f"PK 已保证唯一，不该再叠同名唯一约束：{got['uq']}"
    assert got["fks"] == [], "全库零外键纪律：级联必须写在 services 里"


# ═══════════════ ⑨ 权限位 ═══════════════
async def test_mark_needs_the_write_bit_and_readonly_is_403(client, make_user, session) -> None:
    """写位是 `api:run:update`；READONLY 成员被 403 拒，且 `details.perm` 给出那条位名。

    为什么新开一位而不是复用 `api:run:read`：`:read` 结尾的位干写的事会同时破两处 ——
    READONLY 的位集 `["*:read"]` 语义是「不许改状态」（`test_d110_read_perm_write_sentinel`
    那条闸就是拦这个的），以及 agent 的 PLAN 模式门（`effect != "read"`）。
    为什么动词是 update 而不是新造 `known_issue`：`api:def:update` 已经这么管着同类"非典型写"
    （follow / unfollow / sort / relation-add / batch-move 全挂它，实测 8 条），造一个
    `api:run:known_issue` 会让 MEMBER 拿不到（它 deny 掉 `*:delete` / `*:manage`），
    功能对默认角色直接失效。
    """
    from app.core.permissions import match_perm
    from app.core.registry import REGISTRY

    # 静态声明核对（不看行为看声明，行为由下面的 403 看）
    for name in ("run_step_known_issue_mark", "run_step_known_issue_clear"):
        spec = REGISTRY.get(name)
        assert spec is not None, f"{name} 没注册（新 service 没被 import？）"
        assert spec.perm == "api:run:update", f"{name} 的位是 {spec.perm}"
        assert not match_perm({"*:read"}, spec.perm), "READONLY 的位集命中了写位"
        assert spec.tool is False, "写类服务不进 agent 工具面（D29 口径）"

    boss, hb = await make_user("ki14boss")
    pid = await _proj(client, hb, "KI 权限")
    run = await _run_with_step(session, pid)
    run_id = run.id  # 先取走：403 那脚会让共享 session rollback 过期对象（本仓 harness 的坑）
    ro, hro = await make_user("ki14ro")
    roid = ro.id
    await client.put(f"/api/v1/projects/{pid}/members/{roid}", json={"role_code": "READONLY"},
                     headers=hb)

    r = await _mark(client, hro, pid, run_id, note="越权标记")
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "insufficient_permission", r.text
    assert r.json()["details"]["perm"] == "api:run:update", \
        "D38 契约字段：缺的那条位名必须在 details.perm，不许靠中文文案匹配"
    assert await _rows(session, run_id) == [], "403 那次一行都不该落"

    # 只读位仍然读得到标记（读面用的是 api:run:read）—— 挡的是"改"，不是"看"
    r = await client.get(_BASE + f"/reports/{run_id}", headers=hro, params={"project_id": pid})
    assert r.status_code == 200, r.text
    assert r.json()["known_issues"] == []

    # 有位的正常路径要能标上（位是唯一变量）
    assert (await _mark(client, hb, pid, run_id, note="已知")).status_code == 200
