"""D368 判据刀：`run_record.request_snapshot_grade` 在出生时盖、读取时不猜。

口径（台账 §186.3/§186.4，迁移 0078 的 docstring 指到这里）：同一列
`request_snapshot` 在三类出生点装的是三种东西（半成品请求 / 执行蓝本 / 投递元数据），
读侧推不出来 —— `('scenario','schedule')` 同时是路由元数据与蓝本缺失，只要有一对输入
能落进两个等级，整条读侧推断路就作废。所以等级由出生点当场声明。

本文件钉的是**行为**（AST 门 `.tmp/gate_d368.py` 钉的是源码形状，两者不重叠）：

1. 声明过的出生点：库里有值，详情接口原样读出（`save_run` 真落列 —— 只加形参不写
   构造点是最容易漏的半落地）。
2. 没声明的出生点：库里是 NULL，详情读出来也是 null，**不会被兜底成任何一个等级**。
3. 老行（有快照内容但没有等级）：等级读出来是 null —— 这就是「刻意不回填」的可观测
   后果；前端据此不渲染那张卡（对应 web/src/pages/runs.test.tsx 的空等级那条）。
4. `save_run` 的等级与快照同形**必填**：漏传在调用当场炸，而不是静默写 NULL。
   这是「同一个事实不写两遍」的执行机制，不是风格偏好。
5. 列在库里真的存在（迁移真跑了），且**没有**被放进运行记录页的高级搜索白名单——
   它是给前端选标题用的机制列，不是人能筛的业务属性（同 request_snapshot 的口径）。
"""
from __future__ import annotations

import inspect
import json

from app.modules.execution.core import RunResult
from app.modules.execution.models import RunRecord
from app.modules.execution.services import new_run, save_run

_BASE = "/api/v1"
_GRADE_COL = "request_snapshot_grade"


def _res(**kw) -> RunResult:
    base = dict(
        ok=True, status=200, headers={"content-type": "application/json"},
        body_text='{"code":"0"}', truncated=False, body_size=13, elapsed_ms=42,
        error=None, assertions=[],
    )
    base.update(kw)
    return RunResult(**base)


async def _pid(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _detail(client, h, pid: str, run_id: str) -> dict:
    r = await client.get(_BASE + "/runs/" + run_id, params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_save_run_persists_declared_grade(client, session, make_user) -> None:
    """声明的等级必须**落库并读回**——形参在场但没进构造点＝写了个寂寞（半落地）。"""
    u, h = await make_user("d368a")
    pid = await _pid(client, h, "D368盖等级")
    rec = await save_run(
        session, project_id=pid, subject_type="api_case", subject_id="c1",
        subject_name="调试下单", env_id=None, env_name=None, trigger="debug",
        result=_res(), request_snapshot={"method": "POST", "url": "/order"},
        created_by=u.id, request_snapshot_grade="half")
    await session.commit()

    assert (await session.get(RunRecord, rec.id)).request_snapshot_grade == "half"
    body = await _detail(client, h, pid, rec.id)
    assert body["request_snapshot_grade"] == "half"
    assert body["request_snapshot"] == {"method": "POST", "url": "/order"}


async def test_new_run_forwards_grade_and_absent_stays_null(client, session, make_user) -> None:
    """new_run 一侧两半：传了就落库（场景蓝本那条腿）；没传就是 NULL 而不是默认等级。"""
    u, h = await make_user("d368b")
    pid = await _pid(client, h, "D368转发")
    with_grade = await new_run(session, project_id=pid, subject_type="scenario",
                               subject_id="s1", subject_name="带蓝本的入队", env_id=None,
                               env_name=None, trigger="debug", created_by=u.id,
                               request_snapshot={"graph": {"nodes": []}},
                               request_snapshot_grade="blueprint")
    without = await new_run(session, project_id=pid, subject_type="scenario",
                            subject_id="s2", subject_name="不带快照的入队", env_id=None,
                            env_name=None, trigger="manual", created_by=u.id)
    await session.commit()

    assert with_grade.request_snapshot_grade == "blueprint"
    assert without.request_snapshot_grade is None, "漏声明时不许兜底成任何等级"
    assert (await _detail(client, h, pid, with_grade.id))["request_snapshot_grade"] == "blueprint"
    body = await _detail(client, h, pid, without.id)
    assert body["request_snapshot_grade"] is None and body["request_snapshot"] is None


async def test_old_row_with_snapshot_reads_grade_null(client, session, make_user) -> None:
    """老行有内容没等级 ⇒ 等级是 null（「不回填」的可观测后果）。

    这条是 D368 与「顺手 backfill 一下」的分界：回填等于替那批行编一个等级，
    前端就会给一张名字撒了谎的卡。null 时前端整块不渲染。
    """
    u, h = await make_user("d368c")
    pid = await _pid(client, h, "D368老行")
    old = RunRecord(project_id=pid, subject_type="api_case", subject_id="legacy",
                    subject_name="迁移前的运行", trigger="debug", status="passed",
                    request_snapshot={"method": "GET", "url": "/legacy"},
                    created_by=u.id)
    session.add(old)
    await session.commit()

    body = await _detail(client, h, pid, old.id)
    assert body["request_snapshot"] == {"method": "GET", "url": "/legacy"}, "内容还在"
    assert body["request_snapshot_grade"] is None, "老行不知道自己哪一等，就不许替它编"


def test_save_run_grade_is_required_alongside_snapshot() -> None:
    """签名层钉「同进同出」：快照有默认值吗？没有。等级也不许有。

    `request_snapshot` 是必填形参（写入口从来没「不传快照」这条路），所以等级也必须
    必填——一侧可省就会造出「有内容没等级」的新行，而那种行只能靠猜来渲染。
    """
    params = inspect.signature(save_run).parameters
    assert params["request_snapshot"].default is inspect.Parameter.empty
    assert params[_GRADE_COL].default is inspect.Parameter.empty, (
        "等级一旦可选，出生点就能造出「有快照没等级」的新行，前端只能猜标题")
    # new_run 相反：快照本身可选 ⇒ 等级同样可选（不传 = 库里 NULL = 前端不渲染）
    np = inspect.signature(new_run).parameters
    assert np["request_snapshot"].default is None and np[_GRADE_COL].default is None


async def test_grade_column_exists_and_is_not_a_filter_field(client, session, conn,
                                                            make_user) -> None:
    """列在库里（迁移真跑了）；且它**不在**本页高级搜索白名单里（机制列不是业务属性）。"""
    _, h = await make_user("d368d")
    pid = await _pid(client, h, "D368列面")

    def _cols(sync_conn) -> set[str]:
        from sqlalchemy import inspect as sa_inspect

        return {c["name"] for c in sa_inspect(sync_conn).get_columns("run_record")}

    cols = await conn.run_sync(_cols)
    assert _GRADE_COL in cols, "库里没有该列（alembic 没升到 0078？）"

    meta = await client.get(_BASE + "/filter-meta",
                            params={"project_id": pid, "view_type": "run"}, headers=h)
    assert meta.status_code == 200, meta.text
    assert _GRADE_COL not in {f["field"] for f in meta.json()["fields"]}

    r = await client.get(_BASE + "/runs", params={
        "project_id": pid,
        "filter": json.dumps({"search_mode": "AND", "conditions": [
            {"field": _GRADE_COL, "operator": "EQUALS", "value": "half"}]}),
    }, headers=h)
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "bad_filter"
