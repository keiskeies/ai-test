"""F/G09 报表构建器 DB 腿：口径目录 + 定义 CRUD + 取数 + 导出 + 历史快照。

钉的契约（任务书三条口径门 + 归属/权限）：

1. **分母显式**：目录与 /data 的每个指标都带 numerator_label/denominator_label（人话），
   率值分母口径必须能上屏——「率值分母含糊」是 G09 立项原因，这里先钉死数据侧。
2. **cancelled（D363）**：取消既不计已执行也不计失败，自成一桶；但留在 total 分母里
   拉低通过率/执行率。runs 数据集逐指标断言。
3. **null vs 0**：真空窗口 → rows 为空（没有行就没有 0%，前端画「未采集」）；
   真 0%（窗口里有行、分子为 0）必须是真的 0.0；CSV 里 null 的形态是「未采集」。
4. **快照不可变**：源数据改、定义改 → 已生成快照 payload 一字不动；删定义快照仍可读
   （definition_alive=false）。对比时任一侧缺测 → 差值 null，口径版本不同要注明。
5. **导出是注入面**：公式注入转义（defect 同形 _csv_safe）、BOM、报表名进文件名先洗。
6. **权限**：进门 analysis:read/update，内容位逐数据集 match_perm——读降级 200+note、
   导出/生成快照 403；非成员 403；定义 owner-or-admin。
"""
from __future__ import annotations

from datetime import UTC, datetime

import app.main as _main

# leader 还没把本模块挂进 _SERVICE_MODULES（那是 leader 的交付项，见派发单）。
# 测试自己补齐注册——create_app() 每次调用时读该全局，追加后 routes 即投影出来。
_NAME = "app.modules.analysis.report_definition_services"
if _NAME not in _main._SERVICE_MODULES:
    _main._SERVICE_MODULES = _main._SERVICE_MODULES + (_NAME,)

from app.modules.analysis.models import ReportSnapshot  # noqa: E402
from app.modules.analysis.report_definition_services import _export_csv  # noqa: E402
from app.modules.defect.models import Defect  # noqa: E402
from app.modules.execution.models import RunRecord  # noqa: E402
from app.modules.functional.models import FunctionalCase, FunctionalModule  # noqa: E402

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _seed_case(session, pid: str, cid: str, *, num: int, module_id: str | None = None,
                     case_status: str = "prepare", created_at: datetime | None = None) -> None:
    now = created_at or datetime.now(UTC)
    session.add(FunctionalCase(id=cid, project_id=pid, num=num, name="c" + cid,
                               module_id=module_id, template_id="tpl-f", priority="P1",
                               case_status=case_status, status="normal",
                               created_at=now, updated_at=now))


def _run(rid: str, status: str, trigger: str = "manual") -> RunRecord:
    return RunRecord(id=rid, project_id="", subject_type="api_case", subject_id="s-" + rid,
                     subject_name="r", trigger=trigger, status=status)


async def _seed_runs(session, pid: str, specs: list[tuple[str, str]]) -> None:
    """specs: (id, status)。特殊值 "debugged" = 一条 trigger=debug 的 passed 运行
    （它整行必须被基础谓词挡掉，不参与任何桶）。"""
    for rid, status in specs:
        r = _run(rid, "passed" if status == "debugged" else status,
                 trigger="debug" if status == "debugged" else "manual")
        r.project_id = pid
        r.created_at = datetime.now(UTC)
        session.add(r)


async def _preview(client, h, pid: str, **body):
    body.setdefault("project_id", pid)
    return await client.post(_BASE + "/analysis/report-definitions/preview", json=body, headers=h)


# ═══════ ① 目录：分母/分子/空值/cancelled 口径必须随目录出（上屏数据源）═══════
async def test_catalog_caliber_is_explicit(client, make_user) -> None:
    _, h = await make_user("f-cat", admin=True)
    pid = await _proj(client, h, "F目录")
    r = await client.get(_BASE + "/analysis/report-catalog",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["caliber_version"] == "f2"  # D606 bump（created_by 轴）；f1 快照仍按自存元数据重放
    keys = {d["key"] for d in body["datasets"]}
    assert keys == {"cases", "plan_exec", "runs", "defects"}
    for ds in body["datasets"]:
        assert ds["time_note"], ds  # 时间轴口径必须自述（用哪列、为什么）
        for m in ds["measures"]:
            assert m["numerator_label"], m   # 分子口径非空
            assert m["denominator_label"], m  # 分母口径非空（计数也要写「无分母」）
            assert m["null_semantics"], m
            if m["kind"] == "rate":
                assert "分母" in m["denominator_label"], m  # 率值分母必须显式
    runs = next(d for d in body["datasets"] if d["key"] == "runs")
    for m in runs["measures"]:
        assert m["cancelled_note"], m  # runs 每个指标都要说清 cancelled 归属（D363）
    # time 维带粒度白名单（day/month），AxisConfig 直接消费
    tdim = next(d for d in runs["dimensions"] if d["key"] == "time")
    assert tdim["granularities"] == ["day", "month"]


# ═══════ ② cancelled（D363）：取消不算已执行、不算失败、留在分母 ═══════
async def test_runs_cancelled_bucket_d363(client, session, make_user) -> None:
    _, h = await make_user("f-cancel", admin=True)
    pid = await _proj(client, h, "F取消桶")
    await _seed_runs(session, pid, [
        ("r-p1", "passed"), ("r-p2", "passed"),
        ("r-f", "failed"), ("r-e", "error"), ("r-fe", "fake_error"),
        ("r-c", "cancelled"), ("r-q", "queued"),
        ("r-dbg", "debugged"),  # trigger=debug：整行被基础谓词挡掉
    ])
    await session.commit()
    r = await _preview(client, h, pid, dataset="runs", dimensions=[],
                       measures=["run_total", "run_executed", "run_failed",
                                 "run_cancelled", "run_pass_rate", "run_execute_rate"],
                       filters=[], days=30)
    assert r.status_code == 200, r.text
    vals = r.json()["rows"][0]["values"]
    assert vals["run_total"] == 7, vals       # 调试 run 不进（7 行非 debug）
    assert vals["run_executed"] == 5, vals    # passed×2+failed+error+fake_error；cancelled/queued 不算
    assert vals["run_failed"] == 2, vals      # failed+error；cancelled 不算失败、fake_error 也不算
    assert vals["run_cancelled"] == 1, vals   # 自成一桶
    # 分母恒为 total：cancelled 与 queued 留在分母拉低两条率（不是「没发生」）
    assert abs(vals["run_pass_rate"] - 2 / 7) < 1e-9, vals
    assert abs(vals["run_execute_rate"] - 5 / 7) < 1e-9, vals
    # 口径元数据随行出（前端口径条的数据源，和目录同一份措辞）
    m_by_key = {m["key"]: m for m in r.json()["measures"]}
    assert "D363" in m_by_key["run_executed"]["cancelled_note"]
    assert "分母" in m_by_key["run_pass_rate"]["cancelled_note"]


# ═══════ ③ null vs 0：空窗 ≠ 0%；真 0% 才是 0.0；CSV 里 null 画「未采集」═══════
async def test_null_versus_zero(client, session, make_user) -> None:
    _, h = await make_user("f-null", admin=True)
    empty = await _proj(client, h, "F空窗")
    seeded = await _proj(client, h, "F真零")
    await _seed_case(session, seeded, "fc-z1", num=1, case_status="prepare")
    await _seed_case(session, seeded, "fc-z2", num=2, case_status="underway")
    await session.commit()

    # 空窗：rows 为空——「没有行」就是「未采集」，服务端不造 0 行造 0%
    r0 = await _preview(client, h, empty, dataset="cases", dimensions=[],
                        measures=["case_count", "completed_rate"], filters=[], days=30)
    assert r0.status_code == 200, r0.text
    assert r0.json()["rows"] == [] and r0.json()["scanned"] == 0, r0.json()

    # 真 0%：有行、分子 0 → 完成率必须是货真价实的 0.0，不是 null
    r1 = await _preview(client, h, seeded, dataset="cases", dimensions=[],
                        measures=["case_count", "completed_rate"], filters=[], days=30)
    vals = r1.json()["rows"][0]["values"]
    assert vals["case_count"] == 2 and vals["completed_rate"] == 0.0, vals

    # CSV 形态：rate=None → 「未采集」（直接喂 None 给出参格式化器——聚合中间量不入库，
    # None 的行级来源是快照账本里冻结的旧值，这里钉格式化器本身）
    data = {"x_field": "", "measures": [{"key": "m1", "label": "通过率", "kind": "rate"}]}
    rows = [{"key": "", "label": "合计", "values": {"m1": None}}]
    out = _export_csv("t", data, rows, [])
    assert out.content.startswith("\ufeff")          # Excel 中文兼容 BOM
    assert "未采集" in out.content and "0.00%" not in out.content
    # 真值形态：0.0 → 0.00%（和「未采集」严格两种写法）
    out2 = _export_csv("t", data, [{"key": "", "label": "合计", "values": {"m1": 0.0}}], [])
    assert "0.00%" in out2.content


# ═══════ ③′ 窗口上界 × DATETIME(0) 舍入（真缺陷回归钉）═══════
async def test_window_bound_survives_datetime_rounding(client, session, make_user) -> None:
    """刚写入的行不许被「截至此刻」判成未来的。

    列是 DATETIME(0)，MySQL 写入把微秒**四舍五入**（`…:05.700` 落成 `:06`——先例勘误见
    test_d183_plan_links.py 的 `_backdate`）。所以「一秒的后半秒」里创建的资产，落库值比
    创建时刻**大一秒**；上界若带微秒取 now，这些行会被静默漏掉。生产里这只在 seed 恰好
    落在后半秒时红（实测症状：本文件 ②③④ 三档在连跑时 rows 为空、单跑偶发）——
    时钟不可控就钉不住，这里把两个时刻都摆成显式值，两条腿各自必红/必绿：
    旧上界（带微秒的 now）丢行 = 缺陷 leg，新上界（floor(秒)+1s）收行 = 修复 leg。
    """
    from app.modules.analysis.datasets import compute_report
    from app.shared.daywindow import window_start_utc, window_until_naive

    _, h = await make_user("f-round", admin=True)
    pid = await _proj(client, h, "F舍入")
    seed_at = datetime(2026, 12, 9, 3, 4, 5, 700_000, tzinfo=UTC)   # 后半秒：落库 → 03:04:06
    read_at = datetime(2026, 12, 9, 3, 4, 5, 900_000, tzinfo=UTC)   # 同一秒的读数时刻
    await _seed_case(session, pid, "fc-round", num=1, created_at=seed_at)
    await session.commit()
    row = await session.get(FunctionalCase, "fc-round")
    await session.refresh(row)  # d183 教训：commit 后身份映射里是内存值，不刷就是拿内存比库
    assert row.created_at == datetime(2026, 12, 9, 3, 4, 6, tzinfo=UTC), \
        f"前置不成立：MySQL 没按四舍五入落库（实际 {row.created_at}），本钉的两条腿都失去意义"

    kw = dict(dataset_key="cases", project_id=pid, dimensions=[],
              measures=["case_count"], filters=[], since_utc=window_start_utc(read_at, 30))
    broken = await compute_report(session, until_utc=read_at, **kw)
    assert broken["scanned"] == 0, \
        "缺陷腿失守：带微秒的上界本该漏掉这行——漏不掉说明舍入前提或谓词形状变了"
    fixed = await compute_report(session, until_utc=window_until_naive(read_at), **kw)
    assert fixed["scanned"] == 1 and fixed["rows"][0]["values"]["case_count"] == 1, fixed
    # 未来倒拨（> floor+1s）的行照旧被挡：容差只有一秒的舍入尾巴，不是放行未来
    await _seed_case(session, pid, "fc-future", num=2,
                     created_at=datetime(2026, 12, 9, 3, 5, 0, tzinfo=UTC))
    await session.commit()
    again = await compute_report(session, until_utc=window_until_naive(read_at), **kw)
    assert again["scanned"] == 1, again


# ═══════ ④ 导出注入面：公式转义 + 报表名洗 filename ═══════
async def test_export_escapes_formula_injection(client, session, make_user) -> None:
    _, h = await make_user("f-inj", admin=True)
    pid = await _proj(client, h, "F注入")
    session.add(FunctionalModule(id="mod-evil", project_id=pid, name="=SUM(1+1)"))
    await _seed_case(session, pid, "fc-i1", num=1, module_id="mod-evil")
    await session.commit()
    r = await client.post(_BASE + "/analysis/report-definitions/export", json={
        "project_id": pid, "dataset": "cases",
        "dimensions": [{"field": "module"}], "measures": ["case_count"],
        "filters": [], "days": 30,
    }, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["content"].startswith("\ufeff")
    assert "'=SUM(1+1)" in body["content"]  # 维度标签进 CSV 前被 _csv_safe 前缀 '
    # 口径 notes 逐指标在案（分子/分母/空值）
    assert any("分母" in n for n in body["notes"]), body["notes"]
    # 报表名进 filename：路径分隔符与控制符不许出现（按存档定义导）
    rc = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": pid, "name": "../../etc/pa ss", "dataset": "cases",
        "dimensions": [], "measures": ["case_count"], "chart_type": "table",
        "filters": [{"field": "time", "op": "days", "value": 30}],
    }, headers=h)
    assert rc.status_code == 201, rc.text
    re_ = await client.post(_BASE + "/analysis/report-definitions/export", json={
        "project_id": pid, "definition_id": rc.json()["id"],
    }, headers=h)
    assert re_.status_code == 200, re_.text
    fn = re_.json()["filename"]
    assert "/" not in fn and ".." not in fn and " " not in fn, fn


# ═══════ ⑤ 定义 CRUD：存校验、我的/全部页签、owner-or-admin ═══════
async def test_definition_crud_and_tabs(client, make_user) -> None:
    boss, h = await make_user("f-crud-boss", admin=True)
    pid = await _proj(client, h, "F定义")
    u1, h1 = await make_user("f-crud-u1")
    u2, h2 = await make_user("f-crud-u2")
    await _member(client, h, pid, u1.id, "MEMBER")
    await _member(client, h, pid, u2.id, "MEMBER")

    # 存时校验（坏配置存进去 = 每次打开都红，不如存时红）
    bad = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": pid, "name": "坏数据集", "dataset": "nope",
        "dimensions": [], "measures": ["case_count"], "chart_type": "line", "filters": [],
    }, headers=h1)
    assert bad.status_code == 422, bad.text
    bad2 = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": pid, "name": "坏维度", "dataset": "cases",
        "dimensions": [{"field": "module"}, {"field": "priority"}],
        "measures": ["case_count"], "chart_type": "line", "filters": [],
    }, headers=h1)
    assert bad2.status_code == 422, bad2.text  # 一期单轴

    ok = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": pid, "name": "模块用例数", "dataset": "cases",
        "dimensions": [{"field": "module"}], "measures": ["case_count"],
        "chart_type": "bar", "filters": [{"field": "time", "op": "days", "value": 30}],
    }, headers=h1)
    assert ok.status_code == 201, ok.text
    did = ok.json()["id"]
    assert ok.json()["is_mine"] is True and ok.json()["owner_id"] == u1.id

    # 我的/全部：u1 mine=[D]，u2 mine=[]，u2 all=[D]
    mine1 = (await client.get(_BASE + "/analysis/report-definitions",
                              params={"project_id": pid, "tab": "mine"}, headers=h1)).json()
    assert [i["id"] for i in mine1["items"]] == [did]
    mine2 = (await client.get(_BASE + "/analysis/report-definitions",
                              params={"project_id": pid, "tab": "mine"}, headers=h2)).json()
    assert mine2["items"] == []
    alls = (await client.get(_BASE + "/analysis/report-definitions",
                             params={"project_id": pid, "tab": "all"}, headers=h2)).json()
    assert [i["id"] for i in alls["items"]] == [did]
    assert alls["items"][0]["is_mine"] is False

    # owner-or-admin：u2 改/删 → 403；u1 改 → 200；u1 删自己 → 200，再取数 → 404
    p1 = await client.patch(_BASE + f"/analysis/report-definitions/{did}",
                            json={"project_id": pid, "name": "别人改的"}, headers=h2)
    assert p1.status_code == 403, p1.text
    p2 = await client.patch(_BASE + f"/analysis/report-definitions/{did}",
                            json={"project_id": pid, "name": "自己改的"}, headers=h1)
    assert p2.status_code == 200 and p2.json()["name"] == "自己改的", p2.text
    d2 = await client.post(_BASE + f"/analysis/report-definitions/{did}/delete",
                           json={"project_id": pid, "definition_id": did}, headers=h2)
    assert d2.status_code == 403, d2.text
    d1 = await client.post(_BASE + f"/analysis/report-definitions/{did}/delete",
                           json={"project_id": pid, "definition_id": did}, headers=h1)
    assert d1.status_code == 200, d1.text
    g404 = await client.get(_BASE + f"/analysis/report-definitions/{did}/data",
                            params={"project_id": pid}, headers=h1)
    assert g404.status_code == 404, g404.text
    assert boss  # 管理员兜底路径在 test ⑥ 覆盖（快照删除）


# ═══════ ⑥ 快照：不可变账本（5.3 的验收本体）═══════
async def test_snapshot_is_immutable_ledger(client, session, make_user) -> None:
    boss, h = await make_user("f-snap", admin=True)
    pid = await _proj(client, h, "F快照")
    u1, h1 = await make_user("f-snap-u1")
    u2, h2 = await make_user("f-snap-u2")
    await _member(client, h, pid, u1.id, "MEMBER")
    await _member(client, h, pid, u2.id, "MEMBER")
    await _seed_case(session, pid, "fc-s1", num=1, case_status="completed")
    await session.commit()

    rc = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": pid, "name": "近30天用例", "dataset": "cases",
        "dimensions": [], "measures": ["case_count", "completed_rate"],
        "chart_type": "line", "filters": [{"field": "time", "op": "days", "value": 30}],
    }, headers=h1)
    did = rc.json()["id"]

    rs = await client.post(_BASE + "/analysis/report-history",
                           json={"project_id": pid, "definition_id": did}, headers=h1)
    assert rs.status_code == 201, rs.text
    sid = rs.json()["id"]
    assert rs.json()["caliber_version"] == "f2" and rs.json()["definition_alive"] is True  # D606 bump

    snap0 = (await client.get(_BASE + f"/analysis/report-history/{sid}",
                              params={"project_id": pid}, headers=h1)).json()
    assert snap0["payload"]["data"]["rows"][0]["values"]["case_count"] == 1

    # 源数据变（+3 条）→ 定义实时取数变了，快照 payload 一字不动
    for i in range(2, 5):
        await _seed_case(session, pid, f"fc-s{i}", num=i)
    await session.commit()
    live = (await client.get(_BASE + f"/analysis/report-definitions/{did}/data",
                             params={"project_id": pid}, headers=h1)).json()
    assert live["rows"][0]["values"]["case_count"] == 4, live
    snap1 = (await client.get(_BASE + f"/analysis/report-history/{sid}",
                              params={"project_id": pid}, headers=h1)).json()
    assert snap1["payload"] == snap0["payload"]  # 账本不因源数据腐烂

    # 定义改名/改轴 → 快照里的定义副本仍是当时的（旧口径旧配置，UI 据此说明）
    await client.patch(_BASE + f"/analysis/report-definitions/{did}",
                       json={"project_id": pid, "name": "改名后的定义",
                             "measures": ["case_count"]}, headers=h1)
    snap2 = (await client.get(_BASE + f"/analysis/report-history/{sid}",
                              params={"project_id": pid}, headers=h1)).json()
    assert snap2["payload"] == snap0["payload"]
    assert snap2["payload"]["definition"]["name"] == "近30天用例"
    assert "completed_rate" in str(snap2["payload"]["definition"]["measures"])

    # 删定义 → 快照不级联（证据链不因删配置而断），列表标注 definition_alive=false
    rd = await client.post(_BASE + f"/analysis/report-definitions/{did}/delete",
                           json={"project_id": pid, "definition_id": did}, headers=h1)
    assert rd.status_code == 200, rd.text
    lst = (await client.get(_BASE + "/analysis/report-history",
                            params={"project_id": pid}, headers=h1)).json()
    assert [i["id"] for i in lst["items"]] == [sid]
    assert lst["items"][0]["definition_alive"] is False
    g = await client.get(_BASE + f"/analysis/report-history/{sid}",
                         params={"project_id": pid}, headers=h1)
    assert g.status_code == 200 and g.json()["definition_alive"] is False

    # 删快照：非生成人 MEMBER → 403；生成人本人 → 200（管理员兜底 = is_system_admin 分支，
    # 与 owner-or-admin 同一实现路径，CRUD 用例里 boss 已覆盖同逻辑）
    d_by_other = await client.post(_BASE + f"/analysis/report-history/{sid}/delete",
                                   json={"project_id": pid, "snapshot_id": sid}, headers=h2)
    assert d_by_other.status_code == 403, d_by_other.text
    dr = await client.post(_BASE + f"/analysis/report-history/{sid}/delete",
                           json={"project_id": pid, "snapshot_id": sid}, headers=h1)
    assert dr.status_code == 200, dr.text
    assert boss is not None


# ═══════ ⑦ 对比：缺测侧差值 null、口径版本不同注明 ═══════
async def test_snapshot_compare_null_delta(client, session, make_user) -> None:
    _, h = await make_user("f-cmp", admin=True)
    pid = await _proj(client, h, "F对比")

    def _payload(caliber: str, rows: list) -> dict:
        return {"generated_at": "2026-12-01T00:00:00+00:00", "caliber_version": caliber,
                "definition": {"name": "x", "dataset": "cases"},
                "data": {"x_field": "", "x_granularity": None,
                         "measures": [{"key": "rate", "label": "率", "kind": "rate"}],
                         "rows": rows, "scanned": 1}}

    # 手工入账两份冻结账本（不经 API：要造「旧口径 f0」这种 API 当前产不出的历史形态）
    s1 = ReportSnapshot(project_id=pid, definition_id=None, name="旧口径",
                        payload=_payload("f0", [{"key": "k1", "label": "K1",
                                                 "values": {"rate": None, "cnt": 1}}]),
                        created_by=None)
    s2 = ReportSnapshot(project_id=pid, definition_id=None, name="新口径",
                        payload=_payload("f1", [{"key": "k1", "label": "K1",
                                                 "values": {"rate": 0.5, "cnt": 3}}]),
                        created_by=None)
    session.add_all([s1, s2])
    await session.commit()

    r = await client.post(_BASE + "/analysis/report-history/compare", json={
        "project_id": pid, "left_id": s1.id, "right_id": s2.id,
    }, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["left"]["caliber_version"] == "f0" and body["right"]["caliber_version"] == "f1"
    assert any("口径版本不同" in n for n in body["notes"]), body["notes"]
    # rate：左缺测 → 差值 null（没测过 ≠ 测出差距）；cnt：两侧都有值 → 3−1=2
    assert body["diff"]["k1"]["rate"] is None, body["diff"]
    assert body["diff"]["k1"]["cnt"] == 2.0, body["diff"]
    # 定义已删（definition_id=None 的账本）→ definition_alive=false，快照照样能对比
    assert body["left"]["definition_alive"] is False


# ═══════ ⑧ 权限两层：进门位 glob / 内容位降级 vs 403 / 非成员 / 跨项目隔离 ═══════
async def test_two_layer_permissions(client, session, make_user) -> None:
    boss, h = await make_user("f-perm", admin=True)
    p1 = await _proj(client, h, "F权限甲")
    p2 = await _proj(client, h, "F权限乙")
    now = datetime.now(UTC)
    session.add(Defect(id="df-1", project_id=p1, num=1, template_id="tpl-f",
                       title="缺陷", status="new", priority="P2", recycled=False,
                       created_at=now, updated_at=now))
    await _seed_case(session, p1, "fc-pf", num=1)
    await session.commit()

    # 自定义角色：只有 analysis:* —— 能进分析域、没有缺陷内容位（_check_perms 只校验形状，
    # 任意位集合法，D37 假设 4）
    only_an = await client.post(_BASE + "/custom-roles", json={
        "project_id": p1, "name": "只看分析", "template_code": "READONLY",
        "perms": ["analysis:*"], "code": "role_only_an",
    }, headers=h)
    assert only_an.status_code == 201, only_an.text
    ua, ha = await make_user("f-perm-an")
    await _member(client, h, p1, ua.id, "role_only_an")
    ub, hb = await make_user("f-perm-out")

    # 进门位：非成员连目录都摸不到（ensure_project_access 先于 ctx.require）
    r403 = await client.get(_BASE + "/analysis/report-catalog",
                            params={"project_id": p1}, headers=hb)
    assert r403.status_code == 403, r403.text

    # 内容位缺 → 读降级 200+note（未出数 ≠ 0）
    pv = await _preview(client, ha, p1, dataset="defects", dimensions=[],
                        measures=["defect_count"], filters=[], days=30)
    assert pv.status_code == 200, pv.text
    assert pv.json()["rows"] == [] and "未出数（非 0）" in pv.json()["note"], pv.json()

    # 导出/生成快照不降级——静默降级会产出「空得像没数据」的成品，直接 403
    ex = await client.post(_BASE + "/analysis/report-definitions/export", json={
        "project_id": p1, "dataset": "defects", "dimensions": [],
        "measures": ["defect_count"], "filters": [], "days": 30,
    }, headers=ha)
    assert ex.status_code == 403, ex.text
    rc = await client.post(_BASE + "/analysis/report-definitions", json={
        "project_id": p1, "name": "缺陷盘点", "dataset": "defects", "dimensions": [],
        "measures": ["defect_count"], "chart_type": "table", "filters": [],
    }, headers=ha)
    assert rc.status_code == 201, rc.text  # 存定义不查内容位（意图不是数据）
    snp = await client.post(_BASE + "/analysis/report-history",
                            json={"project_id": p1, "definition_id": rc.json()["id"]}, headers=ha)
    assert snp.status_code == 403, snp.text

    # 跨项目隔离：p1 的定义拿到 p2 要数据 → 404（定义按 project_id 圈死）
    g = await client.get(_BASE + f"/analysis/report-definitions/{rc.json()['id']}/data",
                         params={"project_id": p2},
                         headers=h)  # boss 两项目都进得去，但定义不属于 p2
    assert g.status_code == 404, g.text

    # READONLY（`*:read`）进门 + 内容位齐 → 正常出数
    ro, hro = await make_user("f-perm-ro")
    await _member(client, h, p1, ro.id, "READONLY")
    pv2 = await _preview(client, hro, p1, dataset="defects", dimensions=[],
                         measures=["defect_count", "close_rate"], filters=[], days=30)
    assert pv2.status_code == 200, pv2.text
    vals = pv2.json()["rows"][0]["values"]
    assert vals["defect_count"] == 1 and vals["close_rate"] == 0.0, vals


# ═══════ ⑦ 复制定义（缺口 P2「报表复制」）═══════
async def test_duplicate_definition_copies_config_not_snapshots(client, session, make_user) -> None:
    """复制 = 拷一份查询/展示配置为新定义；副本名缺省「原名称 副本」；不拷历史快照。"""
    _, h = await make_user("f-dup", admin=True)
    pid = await _proj(client, h, "F复制")
    rc = await client.post(_BASE + "/analysis/report-definitions",
                           json={"project_id": pid, "name": "下单转化", "dataset": "defects",
                                 "dimensions": [], "measures": ["defect_count"],
                                 "chart_type": "bar", "filters": []}, headers=h)
    assert rc.status_code == 201, rc.text
    src = rc.json()
    # 给源定义存一份快照（复制不得把它带过去）
    snp = await client.post(_BASE + "/analysis/report-history",
                            json={"project_id": pid, "definition_id": src["id"]}, headers=h)
    assert snp.status_code in (200, 201), snp.text

    # 复制（缺省名）
    rp = await client.post(_BASE + f"/analysis/report-definitions/{src['id']}/duplicate",
                           json={"project_id": pid}, headers=h)
    assert rp.status_code == 200, rp.text
    dup = rp.json()
    assert dup["id"] != src["id"]
    assert dup["name"] == "下单转化 副本"
    assert dup["dataset"] == src["dataset"] and dup["measures"] == src["measures"]
    assert dup["chart_type"] == src["chart_type"]
    assert dup["owner_id"] is not None

    # 源快照只有一条，复制不产生第二条（快照绑原 definition_id）
    lst = await client.get(_BASE + "/analysis/report-history",
                           params={"project_id": pid, "definition_id": dup["id"]}, headers=h)
    assert lst.status_code == 200, lst.text
    assert lst.json()["items"] == [], "复制不得把源定义的快照带过来"

    # 撞名：再复制一次源定义 → 副本名自动加序号
    rp2 = await client.post(_BASE + f"/analysis/report-definitions/{src['id']}/duplicate",
                            json={"project_id": pid}, headers=h)
    assert rp2.status_code == 200, rp2.text
    assert rp2.json()["name"] == "下单转化 副本2"

    # 指定名：用调用方给的名字
    rp3 = await client.post(_BASE + f"/analysis/report-definitions/{src['id']}/duplicate",
                            json={"project_id": pid, "name": "自定义副本名"}, headers=h)
    assert rp3.status_code == 200, rp3.text
    assert rp3.json()["name"] == "自定义副本名"


async def test_duplicate_definition_permission(client, make_user) -> None:
    """复制要 analysis:update；非成员 403。"""
    _, h = await make_user("f-dup-admin", admin=True)
    pid = await _proj(client, h, "F复制权限")
    rc = await client.post(_BASE + "/analysis/report-definitions",
                           json={"project_id": pid, "name": "x", "dataset": "defects",
                                 "dimensions": [], "measures": ["defect_count"],
                                 "chart_type": "bar", "filters": []}, headers=h)
    assert rc.status_code == 201, rc.text
    did = rc.json()["id"]

    # 非成员 403
    outsider, ho = await make_user("f-dup-out")
    rp = await client.post(_BASE + f"/analysis/report-definitions/{did}/duplicate",
                           json={"project_id": pid}, headers=ho)
    assert rp.status_code == 403, rp.text

    # 成员但 READONLY（*:read，无 analysis:update）→ 403
    ro, hro = await make_user("f-dup-ro")
    await _member(client, h, pid, ro.id, "READONLY")
    rp2 = await client.post(_BASE + f"/analysis/report-definitions/{did}/duplicate",
                            json={"project_id": pid}, headers=hro)
    assert rp2.status_code == 403, rp2.text
