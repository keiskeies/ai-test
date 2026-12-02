"""D340 判据刀：性能用例（perf_case）进计划 —— 只做读侧，执行不进 plan_execute。

§173.2 的假失败形态：压测只写自己的 perf_run 表、**从不**写 run_record（全仓
`grep -rn "RunRecord|run_record" app/modules/performance/` 0 命中）。若 perf_case 关联行
也走 run_record 那条读侧，关联建得起、页签画得出，但永远显示「没跑过」——假失败比 422 更难查。

本文件钉三件事（一条判断一条用例，红集各讲一件事）：

① **能挂**：perf_case 进 PLAN_LINK_SUBJECT_TYPES，subject_name 从 perf_case 表抄、env 恒 None；
   回收站（status!=normal）的 perf 用例同门拒绝（_subject 的 404「（在回收站）」）。

② **结论读 perf_run，不读 run_record**（第十三道「字段被写→字段被读」的判别输入）：
   只种 PerfRun（不种 run_record）就翻成「已执行/通过或失败」；反过来，把两个数据源
   **摆成互相矛盾**（run_record 说 passed、perf_run 说 failed），正确实现只认 perf_run ⇒
   结论 failed。若 perf 关联行漏进 run_record 那条查询，读数会被 run_record 盖成 passed，
   这条当场红。单计划与批量入口同 fold（D275 同源纪律），两处都必须读到 perf_run。

③ **执行如实跳过**：plan_execute 对 perf_case 不进 _PLAN_RUN_SERVICES（压测同步跑到
   duration 上限，塞进批量投递 = 一个 HTTP 请求串 N×60s），reason 指名「压测用例请单独执行」，
   不谎报「已投递」也不静默吞。
"""
from __future__ import annotations

from sqlalchemy import select

from app.modules.execution.models import RunRecord
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _link(client, h, pid: str, plan_id: str, subject_type: str, subject_id: str):
    return await client.post(
        _BASE + f"/plans/{plan_id}/case-links",
        json={"project_id": pid, "subject_type": subject_type, "subject_id": subject_id},
        headers=h,
    )


async def _status(client, h, pid: str, plan_id: str) -> dict:
    r = await client.get(_BASE + f"/plans/{plan_id}/status", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _batch(client, h, pid: str, plan_ids: list[str]) -> dict:
    r = await client.post(_BASE + "/plan-status-batch",
                          json={"project_id": pid, "plan_ids": plan_ids}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _seed_perf_case(session, pid: str, *, cid: str, name: str) -> None:
    session.add(PerfCase(id=cid, project_id=pid, name=name, url="http://perf.test/ping"))
    await session.commit()


async def _seed_perf_run(session, pid: str, *, cid: str, status: str) -> None:
    session.add(PerfRun(project_id=pid, case_id=cid, case_name="首页压测", status=status))
    await session.commit()


# 判别源：run_record 是「压测**从不**写」的那张表。种一条 perf_case 的 run_record
# 就是造一个「真实系统里不存在、但能把错误实现救绿」的矛盾源。
async def _seed_run_record(session, pid: str, subject_id: str, status: str) -> None:
    session.add(RunRecord(project_id=pid, subject_type="perf_case", subject_id=subject_id,
                          subject_name="r", trigger="manual", status=status))
    await session.commit()


# ════════════ ① 能挂：perf_case 进词表、名字从表抄、回收站拒绝 ════════════

async def test_perf_case_link_accepts_and_copies_name(client, session, make_user) -> None:
    """perf_case 关联建得起（词表收）、subject_name 抄 perf_case 表、env 恒 None；
    回收站的 perf 用例同 _subject 的门（status!=normal ⇒ 404「（在回收站）」）。"""
    boss, h = await make_user("d340a", admin=True)
    pid = await _proj(client, h, "D340挂链")
    pl = await _plan(client, h, pid, "压测计划")
    await _seed_perf_case(session, pid, cid="pc-1", name="首页压测")

    r = await _link(client, h, pid, pl["id"], "perf_case", "pc-1")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["subject_name"] == "首页压测" and body["env_id"] is None, (
        "perf_case 的名字必须抄自 perf_case 表（反射），env 没有这一列恒 None")

    # 回收站同门：翻成 recycled 后同一挂法 404，且指名「回收站」而非「不存在」。
    c = (await session.execute(select(PerfCase).where(PerfCase.id == "pc-1"))).scalar_one()
    c.status = "recycled"
    await session.commit()
    r2 = await _link(client, h, pid, pl["id"], "perf_case", "pc-1")
    assert r2.status_code == 404 and "回收站" in r2.json()["message"], (
        "回收站的 perf 用例不是可执行对象：_subject 必须开 404「（在回收站）」")


# ════════════ ② 结论读 perf_run 不读 run_record（判别源互相矛盾） ════════════

async def test_perf_status_reads_perf_run_not_run_record(client, session, make_user) -> None:
    """把 run_record（passed）与 perf_run（failed）摆成矛盾：perf 关联行只许认 perf_run。

    判别输入＝第十三道「字段被写→字段被读」：把 run_record 那条（本仓压测从不写）与
    perf_run 摆成相反结论（passed vs failed）。正确实现读 perf_run ⇒ failed。
    红的是「perf 读侧被裁掉/退回归 run_record」这一种改法——`_aggregate_links` 把 perf 关联行
    过滤出 `_link_results`、再 `.update()` 上 perf_run 的桶，两者都在时 perf_run 赢（仍 failed，
    绿）；只有 perf_run 那条读侧丢了、perf 退回 run_record，run_record 的 passed 才会盖上来 ⇒
    assert failed 当场红。单计划与批量入口都必须读到同一个 perf_run。"""
    boss, h = await make_user("d340b", admin=True)
    pid = await _proj(client, h, "D340判别")
    pl = await _plan(client, h, pid, "压测计划")
    await _seed_perf_case(session, pid, cid="pc-1", name="首页压测")
    await _link(client, h, pid, pl["id"], "perf_case", "pc-1")
    # 两个数据源互相矛盾：run_record 说 passed、perf_run 说 failed。
    await _seed_run_record(session, pid, "pc-1", "passed")
    await _seed_perf_run(session, pid, cid="pc-1", status="failed")

    b = await _status(client, h, pid, pl["id"])
    lk = next(x for x in b["links"] if x["subject_type"] == "perf_case")
    assert lk["result"] == "failed", (
        "perf_case 的结论被 run_record 那条源盖成 passed：perf 只写 perf_run，读侧必须认它"
        "（第十三道「字段被写→字段被读」的洞）")
    assert lk["executed"] is True and lk["executing"] is False
    assert b["total"] == 1 and b["failed"] == 1 and b["passed"] == 0 and b["executed"] == 1
    assert b["status"] == "in_progress", "一条压测失败：进行中，不是已完成"

    # 批量入口同 fold（D275 同源纪律）：counts 多一格 perf_case，结论同值。
    item = (await _batch(client, h, pid, [pl["id"]]))["items"][0]
    assert item["counts"]["perf_case"] == 1
    assert item["failed"] == 1 and item["passed"] == 0 and item["executed"] == 1


async def test_perf_passed_run_flips_plan_to_completed(client, session, make_user) -> None:
    """正对照的另一极：perf_run=passed ⇒ 计划翻成 completed、通过率 1.0。

    与上一条互补——一条钉「读的是 perf_run 不是 run_record」（矛盾源），这条钉
    「perf_run 的三态确实驱动结论」：passed 得 completed，不是 failed 的镜像假绿。"""
    boss, h = await make_user("d340p", admin=True)
    pid = await _proj(client, h, "D340全过")
    pl = await _plan(client, h, pid, "压测全过")
    await _seed_perf_case(session, pid, cid="pc-p", name="首页压测")
    await _link(client, h, pid, pl["id"], "perf_case", "pc-p")
    await _seed_perf_run(session, pid, cid="pc-p", status="passed")

    b = await _status(client, h, pid, pl["id"])
    lk = next(x for x in b["links"] if x["subject_type"] == "perf_case")
    assert lk["result"] == "passed" and lk["executed"] is True
    assert b["passed"] == 1 and b["failed"] == 0 and b["executed"] == 1
    assert b["status"] == "completed" and b["pass_rate"] == 1.0 and b["execute_rate"] == 1.0


async def test_perf_link_without_any_run_is_not_executed(client, session, make_user) -> None:
    """没有 perf_run 行 ⇒ 该 perf 关联行算未执行（结果 none），不是「默认通过」。

    分母腿：_perf_link_results 缺键补 (0,0,0,0,0)——「没跑过」是数据形状，不许被投影成
    任何结论。这条把「读侧真的空读了 perf_run」钉下来（否则恒绿读不出）。"""
    boss, h = await make_user("d340n", admin=True)
    pid = await _proj(client, h, "D340没跑")
    pl = await _plan(client, h, pid, "压测没跑")
    await _seed_perf_case(session, pid, cid="pc-n", name="首页压测")
    await _link(client, h, pid, pl["id"], "perf_case", "pc-n")
    # 故意不种 perf_run。

    b = await _status(client, h, pid, pl["id"])
    lk = next(x for x in b["links"] if x["subject_type"] == "perf_case")
    assert lk["result"] == "none" and lk["executed"] is False
    assert b["executed"] == 0 and b["not_executed"] == 1 and b["status"] == "not_started"


# ════════════ ③ 执行如实跳过：perf_case 不进 plan_execute 的 worker 投递 ════════════

async def test_perf_execute_reports_skip_reason(client, session, make_user) -> None:
    """perf_case 关联行：plan_execute 不投 worker（压测同步跑到 duration 上限），
    如实回报跳过原因，submitted=0 / skipped=1，run_id 恒 None。"""
    boss, h = await make_user("d340c", admin=True)
    pid = await _proj(client, h, "D340执行")
    pl = await _plan(client, h, pid, "压测执行")
    await _seed_perf_case(session, pid, cid="pc-1", name="首页压测")
    await _link(client, h, pid, pl["id"], "perf_case", "pc-1")

    r = await client.post(_BASE + f"/plans/{pl['id']}/execute",
                          json={"project_id": pid, "plan_id": pl["id"]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["submitted"] == 0 and body["skipped"] == 1, (
        "压测不随计划批量投递：submitted 应为 0")
    item = next(i for i in body["items"] if i["subject_type"] == "perf_case")
    assert item["run_id"] is None, "跳过的 perf 关联行不该有 run_id（没投 worker）"
    assert "压测" in item["reason"] and "单独执行" in item["reason"], (
        "perf 关联行必须指名「不随计划批量投递、去关联行/性能域单独执行」，"
        "不谎报「已投递」也不静默吞")
