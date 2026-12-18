"""缺口⑤（用例关联性能用例）：功能用例的自动化关联轴接受 perf_case。

依据：MS 的公开用例/功能用例可关联性能用例；本仓 `perf_case` 已有 name/project_id 两列
（performance/models.py:30-35），与 api_case/scenario/ui_case/adb_case 同构，所以它该走
同一条「关联 + 现查回填名字」的路。本文件钉的是这条轴扩到五类之后仍然成立的口径：

1. 关联写面：perf_case 可关联，出参带 perf_case 的名字（不是裸 id）。
2. 列表读面：关联后列表里那一行的 subject_name 是性能用例名（现查 perf_case 表回填）。
3. 词表外仍 422：加一类不等于「什么类型都收」——pattern 是正门，漏网的仍被拦。
4. 跨项目防串：A 项目的功能用例不能关联 B 项目的性能用例（404，与其余四类同款）。
5. **负向控制（最关键的一条）**：perf_case 进了关联轴，但**不进状态回填白名单**。
   种一条 perf_case 的 run_record（status=passed），跑一遍 sync_automation_case_status：
   关联本身不受影响（它不读 run），但 sync 对 perf_case 显式 return、零副作用——因为
   性能执行只写 perf_run、从不写 run_record（§173.2），把「关联」与「状态回填」混成一谈
   就是本仓反复禁止的谎（d364 EXCLUDED_IN_SYNC 钉的就是这条边界）。

角色/种子小工具抄 test_d340_perf_in_plan.py（功能用例走 HTTP 建、run_record 直插 session）。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _fcase(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _perf(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/performance-cases", json={
        "project_id": pid, "name": name, "method": "GET",
        "url": "http://perf.test/ping", "concurrency": 4, "duration_seconds": 1,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def test_perf_case_can_be_linked_and_list_returns_its_name(client, make_user):
    """1+2：perf_case 可关联；列表里那一行的 subject_name 是性能用例名（现查回填，非裸 id）。"""
    _, h = await make_user("gap5a", admin=True)
    pid = await _proj(client, h, "缺口5项目")
    fc = await _fcase(client, h, pid, "下单链路")
    perf = await _perf(client, h, pid, "下单压测")
    add = await client.post(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        json={"project_id": pid, "case_id": fc["id"],
              "subject_type": "perf_case", "subject_id": perf["id"]},
        headers=h)
    assert add.status_code == 201, add.text
    body = add.json()
    assert body["subject_type"] == "perf_case"
    assert body["subject_id"] == perf["id"]
    lst = await client.get(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        params={"project_id": pid}, headers=h)
    assert lst.status_code == 200, lst.text
    items = lst.json()["items"]
    assert len(items) == 1
    row = items[0]
    # 名字必须是性能用例名，不是把 subject_id 冒充名字（本仓口径：不许把裸 id 当名字卖）。
    assert row["subject_name"] == "下单压测", row
    assert row["subject_name"] != row["subject_id"]


async def test_outside_vocab_subject_type_is_422(client, make_user):
    """3：加一类不等于全收——词表外仍 422（pattern 是正门）。"""
    _, h = await make_user("gap5b", admin=True)
    pid = await _proj(client, h, "缺口5项目")
    fc = await _fcase(client, h, pid, "下单链路")
    r = await client.post(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        json={"project_id": pid, "case_id": fc["id"],
              "subject_type": "not_a_real_type", "subject_id": "x"},
        headers=h)
    assert r.status_code == 422, r.text


async def test_cross_project_perf_link_is_404(client, make_user):
    """4：A 项目的功能用例不能关联 B 项目的性能用例（防串，与其余四类同款 404）。"""
    _, h = await make_user("gap5c", admin=True)
    pid = await _proj(client, h, "缺口5项目")
    other = await _proj(client, h, "别的项目")
    perf_other = await _perf(client, h, other, "别家压测")
    fc = await _fcase(client, h, pid, "下单链路")
    r = await client.post(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        json={"project_id": pid, "case_id": fc["id"],
              "subject_type": "perf_case", "subject_id": perf_other["id"]},
        headers=h)
    assert r.status_code == 404, r.text


async def test_perf_case_link_does_not_backfill_status_from_run(client, make_user, session):
    """5（负向控制）：perf_case 进关联轴，但不进状态回填白名单。

    种一条 perf_case 的 run_record（status=passed），直接调 sync_automation_case_status：
    关联本身不受影响（它不读 run），但 sync 对 perf_case 是显式排除项 ⇒ 第一个分支就
    return，零副作用。这条钉的是「关联 ≠ 状态回填」这条边界（d364 EXCLUDED_IN_SYNC）。
    """
    from types import SimpleNamespace

    from app.core.automation_sync import sync_automation_case_status
    from app.modules.execution.models import RunRecord

    _, h = await make_user("gap5d", admin=True)
    pid = await _proj(client, h, "缺口5项目")
    fc = await _fcase(client, h, pid, "下单链路")
    perf = await _perf(client, h, pid, "下单压测")
    add = await client.post(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        json={"project_id": pid, "case_id": fc["id"],
              "subject_type": "perf_case", "subject_id": perf["id"]},
        headers=h)
    assert add.status_code == 201, add.text

    # 种一条 perf_case 的 run_record（真实系统里不存在、但能把错误实现救绿的矛盾源）。
    # 直插 session（同 test_d340_perf_in_plan.py:78 的判别源做法）。
    run = RunRecord(project_id=pid, subject_type="perf_case", subject_id=perf["id"],
                    subject_name="下单压测", trigger="manual", status="passed")
    session.add(run)
    await session.commit()

    # 直接调 sync：perf_case 不在白名单 ⇒ 第一个分支 return，不碰任何关联/状态。
    await sync_automation_case_status(
        session, run=SimpleNamespace(subject_type="perf_case", project_id=pid,
                                     id=run.id, subject_id=perf["id"]),
        status="passed", actor=None)

    # 关联行还在、名字仍是性能用例名：sync 没有因为它而删改任何关联。
    lst = await client.get(
        f"{_BASE}/functional-cases/{fc['id']}/automation-links",
        params={"project_id": pid}, headers=h)
    assert lst.status_code == 200, lst.text
    items = lst.json()["items"]
    assert len(items) == 1
    assert items[0]["subject_name"] == "下单压测"
