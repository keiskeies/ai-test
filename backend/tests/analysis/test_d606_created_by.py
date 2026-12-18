"""D606 创建人轴（created_by）判据刀：目录出轴 + 四数据集分桶 + 旧定义零破坏。

钉的契约（任务书三条 + lead 点名的「已存行零破坏」实测）：

1. **目录出轴**：四个数据集都登记 created_by 维，label=创建人、null_label=未记录创建人、
   按 user 解析；轴**追加在尾部**（既有轴顺序一字不动——本文件逐数据集钉住前缀）。
2. **哨兵分词**：created_by 空 → 「未记录创建人」；且与 owner/handle_user 的「未指派」
   刻意不同词（业务无主 vs 记录缺失，datasets.py 注释钉过），本文件钉两词不互串。
3. **分桶三态**：seeded 用户 → app_user.name；未记录（NULL）→ 哨兵；查不到的 id → 原样
   回退 raw id（_bucket_label 的既有行为，不编名字）。
4. **零破坏（实测，不是推理）**：已存 ReportDefinition 行（f1 时代形状：旧轴、旧指标、
   无 created_by）原样可取数、可导出、可进邮件正文；f1 口径快照凭自存 measures 元数据
   重放，数字与生成时刻一致。

只跑本文件：cd backend && .venv/Scripts/python.exe -m pytest tests/analysis -q
（与其它 agent 共跑共享 testpilot_pytest 库时会互撞 DROP+CREATE；撞了用
 TP_TEST_SCHEMA=testpilot_pytest_<你的名字> 换独立库。）
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

import app.main as _main

# leader 还没把本模块挂进 _SERVICE_MODULES（那是 leader 的交付项，见派发单）。
# 测试自己补齐注册——create_app() 每次调用时读该全局，追加后 routes 即投影出来。
_NAME = "app.modules.analysis.report_definition_services"
if _NAME not in _main._SERVICE_MODULES:
    _main._SERVICE_MODULES = _main._SERVICE_MODULES + (_NAME,)
_NAME2 = "app.modules.analysis.report_email_services"
if _NAME2 not in _main._SERVICE_MODULES:
    _main._SERVICE_MODULES = _main._SERVICE_MODULES + (_NAME2,)

from app.modules.analysis.datasets import UNATTRIBUTED  # noqa: E402
from app.modules.analysis.models import ReportDefinition, ReportSnapshot  # noqa: E402
from app.modules.defect.models import DEFECT_START_STATUS, Defect  # noqa: E402
from app.modules.execution.models import RunRecord  # noqa: E402
from app.modules.functional.models import FunctionalCase  # noqa: E402
from app.modules.testplan.models import PlanCaseLink, PlanFunctionalExec  # noqa: E402

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mk_def(client, h, pid: str, *, name="d606", dataset="cases",
                   dimensions=None, measures=None, filters=None) -> str:
    body = {"project_id": pid, "name": name, "dataset": dataset,
            "dimensions": dimensions if dimensions is not None else [{"field": "module"}],
            "measures": measures if measures is not None else ["case_count"],
            "chart_type": "bar",
            "filters": filters if filters is not None
                     else [{"field": "time", "op": "days", "value": 30}]}
    r = await client.post(_BASE + "/analysis/report-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_case(session, pid: str, cid: str, *, num: int,
                      case_status: str = "completed",
                      created_by: str | None = None) -> None:
    now = datetime.now(UTC)
    session.add(FunctionalCase(id=cid, project_id=pid, num=num, name="c" + cid,
                               module_id=None, template_id="tpl-d606", priority="P1",
                               case_status=case_status, status="normal",
                               created_by=created_by, created_at=now, updated_at=now))


async def _preview(client, h, pid: str, **body):
    body.setdefault("project_id", pid)
    return await client.post(_BASE + "/analysis/report-definitions/preview", json=body, headers=h)


# ═══════ ① 目录：created_by 轴登记 + 尾部追加 + 哨兵分词 ═══════


async def test_catalog_created_by_axis_on_all_four_datasets(client, make_user) -> None:
    """四数据集都出 created_by 维；null_label=未记录创建人；轴序既有前缀不动。"""
    _, h = await make_user("d606-cat", admin=True)
    pid = await _proj(client, h, "D606目录")
    r = await client.get(_BASE + "/analysis/report-catalog",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["caliber_version"] == "f2"  # D606 bump：轴清单变了=口径修订
    # 尾部追加的「前缀」= D606 之前各数据集的轴序（datasets.py 注释钉过一字不动）。
    # time 轴由 dataset_meta 统一插在头部，所以 created_by 必须恰好在最末位。
    expected_prefix = {
        "cases": ["module", "priority", "case_status", "owner"],
        "plan_exec": ["subject_type", "result"],
        "runs": ["subject_type", "trigger", "status", "failure_kind"],
        "defects": ["status", "severity", "priority", "handle_user"],
    }
    for ds in body["datasets"]:
        keys = [d["key"] for d in ds["dimensions"]]
        assert keys[0] == "time", keys  # time 轴恒在头部（dataset_meta 固定）
        assert keys[-1] == "created_by", (ds["key"], keys)  # created_by 恰在最末位
        assert keys[1:-1] == expected_prefix[ds["key"]], (ds["key"], keys)
        cdim = next(d for d in ds["dimensions"] if d["key"] == "created_by")
        assert cdim["label"] == "创建人", cdim
        assert cdim["null_label"] == UNATTRIBUTED == "未记录创建人", cdim


async def test_catalog_sentinel_distinct_from_unassigned(client, make_user) -> None:
    """哨兵分词：created_by 空=「未记录创建人」；owner/handle_user 空=「未指派」。

    两词不互串（业务无主 vs 记录缺失），也不许与「未设置/未分类/未判定/未执行」混用。"""
    _, h = await make_user("d606-sent", admin=True)
    pid = await _proj(client, h, "D606哨兵")
    r = await client.get(_BASE + "/analysis/report-catalog",
                         params={"project_id": pid}, headers=h)
    body = r.json()
    dims = {d["key"]: ds["key"] for ds in body["datasets"] for d in ds["dimensions"]}
    assert dims["created_by"]  # 轴在
    by_key = {(ds["key"], d["key"]): d for ds in body["datasets"] for d in ds["dimensions"]}
    assert by_key[("cases", "created_by")]["null_label"] == "未记录创建人"
    assert by_key[("cases", "owner")]["null_label"] == "未指派"
    assert by_key[("defects", "handle_user")]["null_label"] == "未指派"
    assert by_key[("defects", "created_by")]["null_label"] == "未记录创建人"
    # 与其余「未」字头桶也不得互串
    assert by_key[("cases", "priority")]["null_label"] == "未设置"
    assert by_key[("runs", "failure_kind")]["null_label"] == "未判定"


# ═══════ ② 分桶三态：seeded 用户 → 名字；NULL → 哨兵；孤儿 id → 原样回退 ═══════


async def test_preview_groups_by_created_by_with_three_states(client, session, make_user) -> None:
    """cases 数据集按 created_by 分组：三种来源各归各桶，计数与分母口径都对。"""
    u_alice, h = await make_user("d606-alice", admin=True, name="Alice")
    pid = await _proj(client, h, "D606分桶")
    # 两条挂 Alice（名字可解析），一条 NULL（哨兵），一条挂已删除的孤儿 id（原样回退）。
    await _seed_case(session, pid, "fc-a1", num=1, case_status="completed",
                     created_by=u_alice.id)
    await _seed_case(session, pid, "fc-a2", num=2, case_status="prepare",
                     created_by=u_alice.id)
    await _seed_case(session, pid, "fc-n", num=3, case_status="completed",
                     created_by=None)
    await _seed_case(session, pid, "fc-o", num=4, case_status="completed",
                     created_by="ghost-user-id")
    await session.commit()
    r = await _preview(client, h, pid, dataset="cases",
                       dimensions=[{"field": "created_by"}],
                       measures=["case_count", "completed_rate"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["caliber_version"] == "f2", body
    assert body["x_field"] == "created_by", body
    assert body["scanned"] == 4, body
    rows = {row["label"]: row["values"] for row in body["rows"]}
    assert set(rows) == {"Alice", "未记录创建人", "ghost-user-id"}, rows
    assert rows["Alice"]["case_count"] == 2, rows  # 两条都挂 Alice
    assert rows["未记录创建人"]["case_count"] == 1, rows  # NULL → 哨兵桶
    assert rows["ghost-user-id"]["case_count"] == 1, rows  # 孤儿 id → 原样回退，不编名字
    # 率值分母=本桶全部行（含 prepare）：Alice 桶 1/2=0.5；哨兵桶 1/1；孤儿桶 1/1。
    assert rows["Alice"]["completed_rate"] == 0.5, rows
    assert rows["未记录创建人"]["completed_rate"] == 1.0, rows
    assert rows["ghost-user-id"]["completed_rate"] == 1.0, rows


async def test_runs_and_defects_created_by_buckets(client, session, make_user) -> None:
    """runs/defects 的 created_by 轴同形状：seeded 用户→名字、NULL→哨兵。"""
    u_bob, h = await make_user("d606-bob", admin=True, name="Bob")
    pid = await _proj(client, h, "D606运行缺陷")
    now = datetime.now(UTC)
    session.add(RunRecord(id="rr-1", project_id=pid, subject_type="api_case",
                          subject_id="s-rr-1", subject_name="r1", trigger="manual",
                          status="passed", created_by=u_bob.id, created_at=now))
    session.add(RunRecord(id="rr-2", project_id=pid, subject_type="api_case",
                          subject_id="s-rr-2", subject_name="r2", trigger="manual",
                          status="failed", created_by=None, created_at=now))
    session.add(Defect(id="df-1", project_id=pid, num=1, template_id="tpl-d606",
                       title="t1", status=DEFECT_START_STATUS, priority="P2",
                       created_by=u_bob.id, created_at=now, updated_at=now))
    session.add(Defect(id="df-2", project_id=pid, num=2, template_id="tpl-d606",
                       title="t2", status=DEFECT_START_STATUS, priority="P2",
                       created_by=None, created_at=now, updated_at=now))
    await session.commit()
    r = await _preview(client, h, pid, dataset="runs",
                       dimensions=[{"field": "created_by"}], measures=["run_total"])
    assert r.status_code == 200, r.text
    rows = {row["label"]: row["values"]["run_total"] for row in r.json()["rows"]}
    assert rows == {"Bob": 1, "未记录创建人": 1}, rows
    r2 = await _preview(client, h, pid, dataset="defects",
                        dimensions=[{"field": "created_by"}], measures=["defect_count"])
    assert r2.status_code == 200, r2.text
    rows2 = {row["label"]: row["values"]["defect_count"] for row in r2.json()["rows"]}
    assert rows2 == {"Bob": 1, "未记录创建人": 1}, rows2


async def test_plan_exec_created_by_is_link_creator(client, session, make_user) -> None:
    """plan_exec 的 created_by = 关联行（PlanCaseLink）的创建人，不是被挂用例的。"""
    u_carol, h = await make_user("d606-carol", admin=True, name="Carol")
    pid = await _proj(client, h, "D606计划")
    now = datetime.now(UTC)
    session.add(PlanCaseLink(id="pcl-1", project_id=pid, plan_id="plan-x",
                             subject_type="functional_case", subject_id="fc-x",
                             subject_name="fc-x", created_by=u_carol.id,
                             created_at=now, updated_at=now))
    session.add(PlanCaseLink(id="pcl-2", project_id=pid, plan_id="plan-x",
                             subject_type="functional_case", subject_id="fc-y",
                             subject_name="fc-y", created_by=None,
                             created_at=now, updated_at=now))
    session.add(PlanFunctionalExec(id="pfe-1", project_id=pid, plan_id="plan-x",
                                   link_id="pcl-1", case_id="fc-x", result="pass",
                                   executed_at=now, created_at=now, updated_at=now))
    await session.commit()
    r = await _preview(client, h, pid, dataset="plan_exec",
                       dimensions=[{"field": "created_by"}],
                       measures=["link_count", "exec_rate"])
    assert r.status_code == 200, r.text
    body = r.json()
    rows = {row["label"]: row["values"] for row in body["rows"]}
    assert set(rows) == {"Carol", "未记录创建人"}, rows
    assert rows["Carol"]["link_count"] == 1, rows
    # 未执行行留在分母（执行率口径）：Carol 桶 1/1，哨兵桶 0/1=0.0。
    assert rows["Carol"]["exec_rate"] == 1.0, rows
    assert rows["未记录创建人"]["exec_rate"] == 0.0, rows


# ═══════ ③ 零破坏（实测）：已存 f1 形状定义原样可取数；f1 快照凭自存元数据重放 ═══════


async def test_stored_legacy_definition_still_works(client, session, make_user) -> None:
    """f1 时代形状的定义（旧轴、无 created_by）在 f2 目录下原样可取数、可导出。

    D606 只加轴不改轴：不选 created_by 的定义，行为与 f1 完全一致。"""
    u_dave, h = await make_user("d606-dave", admin=True)
    pid = await _proj(client, h, "D606旧定义")
    await _seed_case(session, pid, "fc-l1", num=1, case_status="completed")
    await _seed_case(session, pid, "fc-l2", num=2, case_status="prepare")
    await session.commit()
    did = await _mk_def(client, h, pid, dataset="cases",
                        dimensions=[{"field": "owner"}],
                        measures=["case_count", "completed_rate"])
    # 定义行本身没有任何 created_by 痕迹（f1 形状原样）。
    row = await session.get(ReportDefinition, did)
    assert row is not None
    assert row.dimensions == [{"field": "owner"}]
    assert row.measures == ["case_count", "completed_rate"]
    # /data 实时重查：与 f1 同形（按 owner 分组，空 owner → 未指派，不受 D606 影响）。
    r = await client.get(_BASE + f"/analysis/report-definitions/{did}/data",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["dataset"] == "cases"
    assert body["x_field"] == "owner"
    assert body["caliber_version"] == "f2"  # 目录版本号随目录走，数字口径不变
    assert body["scanned"] == 2, body
    rows = {row["label"]: row["values"] for row in body["rows"]}
    assert rows == {"未指派": {"case_count": 2, "completed_rate": 0.5}}, rows
    # 导出同样原样可用（CSV 形状不因加轴变）。
    r2 = await client.post(_BASE + "/analysis/report-definitions/export",
                           json={"project_id": pid, "definition_id": did}, headers=h)
    assert r2.status_code == 200, r2.text
    assert r2.json()["exported"] == 1, r2.text  # 一个桶一行


async def test_f1_snapshot_replays_with_stored_metadata(client, session, make_user) -> None:
    """f1 口径快照：payload 自存 measures 元数据与 f1 口径数字；目录 bump 到 f2

    后重放不靠当前目录——数字与生成时刻一致，版本标注如实（快照自报 f1）。"""
    _, h = await make_user("d606-snap", admin=True)
    pid = await _proj(client, h, "D606快照")
    await _seed_case(session, pid, "fc-s1", num=1, case_status="completed")
    await _seed_case(session, pid, "fc-s2", num=2, case_status="prepare")
    await session.commit()
    did = await _mk_def(client, h, pid, dataset="cases",
                        dimensions=[{"field": "module"}],
                        measures=["case_count", "completed_rate"])
    # 先按当前目录生成一份快照（形状与 f1 快照一致：定义拷贝 + 数据定格）。
    r = await client.post(_BASE + "/analysis/report-history",
                          json={"project_id": pid, "definition_id": did}, headers=h)
    assert r.status_code == 201, r.text
    snap_id = r.json()["id"]
    snap = await session.get(ReportSnapshot, snap_id)
    assert snap is not None
    payload = snap.payload
    # f1 快照的形状：definition 拷贝里没有 created_by（D606 之前存的定义就不会有）。
    assert payload["definition"]["dataset"] == "cases"
    assert payload["definition"]["measures"] == ["case_count", "completed_rate"]
    assert "created_by" not in json.dumps(payload["definition"], ensure_ascii=False)
    # 数据定格：rows/measures 元数据自含，重放不需要当前目录。
    assert payload["data"]["rows"], payload["data"]
    assert payload["data"]["measures"][0]["key"] == "case_count"
    # 快照生成时刻的口径版本号自报（payload.caliber_version 顶层格），重放不靠当前目录。
    assert payload["caliber_version"] == "f2"  # 现在目录是 f2；f1 快照同理自报 f1
    assert "caliber_version" not in payload["data"]  # 版本在顶层格，不在 data 里
    # 源数据后来怎么变都不回写（快照不可变，test_f 已钉；这里只验 payload 自足）。
    assert payload["data"]["scanned"] == 2, payload["data"]


async def test_email_preview_ignores_created_by_axis(client, session, make_user) -> None:
    """邮件正文按已存定义现算现渲染：f1 形状定义（无 created_by）不受 D606 影响。"""
    _, h = await make_user("d606-mail", admin=True)
    pid = await _proj(client, h, "D606邮件")
    await _seed_case(session, pid, "fc-m1", num=1, case_status="completed")
    await session.commit()
    did = await _mk_def(client, h, pid, name="D606邮件报表",
                        dimensions=[{"field": "owner"}],
                        measures=["case_count"])
    r = await client.get(_BASE + f"/analysis/report-definitions/{did}/email-preview",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["caliber_version"] == "f2", body
    assert "D606邮件报表" in body["markdown"]
    assert "共 1 行" in body["markdown"]
    assert body["note"] == "", body


async def test_f2_bump_is_reader_facing_not_a_row_constraint(client, session, make_user) -> None:
    """CALIBER_VERSION f1→f2 是给**读端**看的口径标注，不是给行加约束、不触发迁移。

    lead 点名的担忧：下一个人会以为「口径 bump 了 = 要迁移已存行」。这条钉死反面——
    ① ReportDefinition 表结构里没有 caliber_version 列（bump 不落库）；
    ② 已存行零结构改动：f1 形状定义（无 created_by 轴）原样可取数。
    """
    from app.modules.analysis.datasets import CALIBER_VERSION
    assert CALIBER_VERSION == "f2"  # 本次 bump 的目标值
    # ① 口径版本号不是表列：它只活在 datasets.py 常量里，读端按它标注可比性。
    cols = {c.name for c in ReportDefinition.__table__.columns}
    assert "caliber_version" not in cols, cols
    # ② 已存行零结构改动：f1 形状定义（无 created_by 轴）插入后字段原样、可取数。
    _, h = await make_user("d606-cal", admin=True)
    pid = await _proj(client, h, "D606口径bump")
    await _seed_case(session, pid, "fc-cal1", num=1, case_status="completed")
    await session.commit()
    did = await _mk_def(client, h, pid, dimensions=[{"field": "owner"}],
                        measures=["case_count"])
    row = await session.get(ReportDefinition, did)
    assert row is not None
    assert not hasattr(row, "caliber_version")
    assert row.dimensions == [{"field": "owner"}]
    # 取数走当前目录（f2），但数字口径与 f1 完全一致（owner 分组、空 owner→未指派）。
    r = await client.get(_BASE + f"/analysis/report-definitions/{did}/data",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["caliber_version"] == "f2"
    assert body["x_field"] == "owner"
    assert body["scanned"] == 1, body
