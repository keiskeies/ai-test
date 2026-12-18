"""1D 三表（adb_device / adb_module / adb_case）的模型与迁移守卫（计划 T2）。

与 1C 的 test_ui_models.py 同构——测**列的存在与默认值**，不是业务规则（业务规则在
T4/T5 的服务面测）。四条钉各有意图：
- 唯一键：adb_case/adb_device project 内（name）同名唯一、跨项目同名放行（项目是隔离
  边界，引用检测按名字找人）。adb_module 的根层重名 DB 管不住（MySQL 唯一键不判等
  NULL），归服务层自查，这里不断言（照 0016/0018 原话）。
- 默认值：project_public=True 关键——visibility.py 读 getattr(row, "project_public", True)，
  漏建不报错而等于「全公开」，静默失效只能在这里钉住（计划 T2 点名）。
- connect_type 默认 wifi：D412-a 起这一列由 transport 派生写入，但**模型层的缺省仍要是 wifi**
  ——绕过 `create_device_row` 直接构造行的代码（迁移脚本、测试 seed）拿到的是诚实的粗分类。
- 迁移链：链条唯一 + 0020 的父是 0019（多头时 alembic 各升各的，表象是「演示库莫名其
  妙少一张表」）。
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from app.modules.adb_test.models import AdbCase, AdbDevice, AdbModule


@pytest_asyncio.fixture()
async def two_projects(session):
    from app.modules.iam.models import Project

    a = Project(name="项目A")
    b = Project(name="项目B")
    session.add_all([a, b])
    await session.commit()
    return a.id, b.id

async def test_three_tables_roundtrip(session, two_projects) -> None:
    pid, _other = two_projects
    dev = AdbDevice(project_id=pid, name="真机一号", serial="192.168.1.50:5555",
                    connect_type="wifi", wifi_addr="192.168.1.50", enabled=1)
    session.add(dev)
    await session.commit()

    mod = AdbModule(project_id=pid, name="手机核心链路")
    session.add(mod)
    await session.commit()

    case = AdbCase(project_id=pid, module_id=mod.id, name="登录下单",
                   default_device="192.168.1.50:5555",
                   steps=[{"id": "a1", "type": "home", "pre_wait_ms": 0}])
    session.add(case)
    await session.commit()

    got = await session.get(AdbDevice, dev.id)
    assert got is not None and got.name == "真机一号" and got.serial == "192.168.1.50:5555"
    assert (await session.get(AdbCase, case.id)).default_device == "192.168.1.50:5555"
    assert (await session.get(AdbCase, case.id)).steps[0]["type"] == "home"


async def test_case_name_is_unique_per_project_not_globally(session, two_projects) -> None:
    """同项目撞名必须拦（引用检测按名字找人）；跨项目同名必须放行。"""
    pid, other = two_projects
    session.add(AdbCase(project_id=pid, name="下单", steps=[]))
    await session.commit()

    session.add(AdbCase(project_id=pid, name="下单", steps=[]))
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()

    session.add(AdbCase(project_id=other, name="下单", steps=[]))
    await session.commit()  # 不抛 = 跨项目同名可行


async def test_defaults_are_the_honest_ones(session, two_projects) -> None:
    """每个默认值都点名断言——尤其 project_public。"""
    pid, _ = two_projects
    dev = AdbDevice(project_id=pid, name="d1", serial="10.0.0.1:5555")
    case = AdbCase(project_id=pid, name="c1", steps=[])
    session.add_all([dev, case])
    await session.commit()

    assert dev.project_public is True, "缺省即公开——visibility.py 的 getattr 默认也是 True"
    assert dev.status == "normal"
    assert dev.enabled == 1
    assert dev.connect_type == "wifi", ("D412-a：connect_type 由 transport 派生，但绕过 "
                                        "create_device_row 直接构造行的代码要靠模型缺省，缺省必须诚实落在 wifi")
    assert case.status == "normal"
    assert case.priority == "P2"
    assert case.enabled == 1
    assert case.step_count == 0
    assert case.last_run_at is None and case.last_run_status is None, "没跑过就是没跑过"
    assert case.default_device is None, "default_device 留空 = 空闲即可（§4.5）"


async def test_device_has_no_version_column() -> None:
    """R104 同款：adb 用例/设备都不做乐观锁。多一列 version 就多一处「前端忘了带」的静默
    覆盖；这条钉的是**决定**，谁要加得先改掉它再说理由。"""
    device_cols = {c.key for c in AdbDevice.__table__.columns}
    case_cols = {c.key for c in AdbCase.__table__.columns}
    assert "version" not in device_cols and "version" not in case_cols
    assert {"owner_id", "project_public", "serial", "connect_type", "last_state"} <= device_cols
    assert {"owner_id", "project_public", "default_device", "steps", "module_id"} <= case_cols


async def test_migration_0020_is_on_the_head_of_the_chain() -> None:
    """迁移链头唯一 + 0020 的父是 0019（多头 = 各升各的）。"""
    import pathlib
    import re

    versions = pathlib.Path(__file__).resolve().parents[1] / "migrations" / "versions"
    revs, parents = {}, {}
    for f in sorted(p for p in versions.glob("*.py") if p.name != "__init__.py"):
        src = f.read_text(encoding="utf-8")
        m = re.search(r'^revision\b[^=]*=\s*["\']([^"\']+)', src, re.M)
        d = re.search(r'^down_revision\b[^=]*=\s*(?:["\']([^"\']+)["\']|(None))', src, re.M)
        assert m, f"{f.name} 没有 revision 声明"
        assert d, f"{f.name} 没有 down_revision 声明（孤立迁移会让 alembic 静默漏跑）"
        revs[m.group(1)] = f.name
        parents[m.group(1)] = d.group(1) if d.group(1) else None

    assert parents["0020"] == "0019", f"0020 的父是 {parents['0020']}，应是 0019"
    # 0021（1E 三表）接棒链头：同 test_ui_models 的先例，只改期望值不改判定逻辑
    assert parents["0021"] == "0020", f"0021 的父是 {parents['0021']}，应是 0020"
    # 0022（D37 custom_role）接棒链头：同款先例
    assert parents["0022"] == "0021", f"0022 的父是 {parents['0022']}，应是 0021"
    # 0023（D47-a saved_view）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0023"] == "0022", f"0023 的父是 {parents['0023']}，应是 0022"
    # 0024（D183 plan_record）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0024"] == "0023", f"0024 的父是 {parents['0024']}，应是 0023"
    # 0025（D183 plan_case_link）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0025"] == "0024", f"0025 的父是 {parents['0025']}，应是 0024"
    # 0026（D183 plan_report 两表）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0026"] == "0025", f"0026 的父是 {parents['0026']}，应是 0025"
    # 0027（D187 defect 两表）→ 0028（D191 缺陷服务面）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0027"] == "0026"
    assert parents["0028"] == "0027"
    assert parents["0029"] == "0028"
    assert parents["0030"] == "0029"
    assert parents["0031"] == "0030"
    assert parents["0032"] == "0031"
    assert parents["0033"] == "0032"
    assert parents["0034"] == "0033"
    assert parents["0035"] == "0034"
    assert parents["0036"] == "0035"
    assert parents["0037"] == "0036"
    assert parents["0038"] == "0037"
    # D203/D204/D206 接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0039"] == "0038"
    assert parents["0040"] == "0039"
    assert parents["0041"] == "0040"
    assert parents["0042"] == "0041"
    assert parents["0044"] == "0043"
    # D262→D269 接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0045"] == "0044"
    assert parents["0046"] == "0045"
    assert parents["0047"] == "0046"
    assert parents["0048"] == "0047"
    assert parents["0049"] == "0048"
    assert parents["0050"] == "0049"
    assert parents["0051"] == "0050"
    assert parents["0052"] == "0051"
    assert parents["0053"] == "0052"
    assert parents["0054"] == "0053"
    assert parents["0055"] == "0054"
    assert parents["0056"] == "0055"
    assert parents["0059"] == "0058"
    assert parents["0060"] == "0059"
    chain = set(parents.values()) - {None}
    heads = set(revs) - chain
    # 0070（D325 fake_error.subject）→ 0071（D325 plan_report.fake_error）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0070"] == "0069"
    assert parents["0071"] == "0070"
    # 0072（D329 notify_inbox 建表）→ 0073（D329 接收人词表 DML）接棒链头：同款先例。
    # 0073 是纯 DML 也照样进链头断言：它是链上的一条，漏了就是多头。
    assert parents["0072"] == "0071"
    assert parents["0073"] == "0072"
    # 0074（D330 functional_case.demand_id 纯加列）接棒链头：同款先例。
    assert parents["0074"] == "0073"
    # 0075（D333 接口域关注人：一条迁移建三张关注表）接棒链头：0028 一条建两表的先例。
    assert parents["0075"] == "0074"
    assert parents["0076"] == "0075"
    # 0077（D356 接口用例 extractors 纯加列）接棒链头：同款先例，改期望值不改判定逻辑
    assert parents["0077"] == "0076"
    # 0078（D368 run_record.request_snapshot_grade 纯加列）接棒链头：同款先例。
    assert parents["0078"] == "0077"
    # 0079（D363 plan_report.cancelled 纯加列）接棒链头：同款先例，改期望值不改判定逻辑。
    assert parents["0079"] == "0078"
    # 0080（D352 scenario.var_types 纯加列）→ 0081（D357 mock_rule.match_req 纯加列）接棒链头。
    assert parents["0080"] == "0079"
    assert parents["0081"] == "0080"
    assert parents["0082"] == "0081"
    # 0083（D344 object_change 对象变更时间线表）接棒链头。
    assert parents["0083"] == "0082"
    # 0084（D345 api_sync_source OpenAPI 在线同步源表）接棒链头。
    assert parents["0084"] == "0083"
    # 0085（D374 run_record 加 plan_id 列）接棒链头。
    assert parents["0085"] == "0084"
    # 0086（D376 退役 run→计划关联表 drop）接棒链头。
    assert parents["0086"] == "0085"
    # 0087（D389 保留期冷表 run_archive）接棒 0086。
    assert parents["0087"] == "0086"
    # 0089（D394 场景 ctr_state 全局持久游标）接棒 0088。
    assert parents["0088"] == "0087"
    assert parents["0089"] == "0088"
    # 0092（D422 run_record.failure_kind 纯加列）接棒 0091：同款先例，改期望值不改判定逻辑。
    assert parents["0092"] == "0091"
    # MeterSphere 全量对齐六连（0093 工作空间层 … 0098 项目生命周期）+ 0099（G08 压测失败策略）
    # + 0100（列表拖拽排序位）+ 0101（接口依赖关系）+ 0102（计划执行完通知）接棒 0092；
    # + 0103（默认版本回填）+ 0104（R-1 执行报告对象表结构）
    # + 0105（D675 评审内用例评论区）+ 0106（S-1/D682 缺陷执行现场指针）
    # + 0107（S-1/D682 ⑤ 步骤级已知问题标记表）+ 0108（S-2/D683 报告落到具体 run：三列纯加列）
    # + 0109（R-6 计划记住资源池：纯加列）
    #   —— 同款先例：改期望值，不改判定逻辑。
    for _rev in ("0093", "0094", "0095", "0096", "0097", "0098", "0099",
                 "0100", "0101", "0102", "0103", "0104", "0105", "0106", "0107", "0108", "0109"):
        assert parents[_rev] == f"{int(_rev) - 1:04d}", f"{_rev} 的父不是前一格"
    # 2026-12-19 订正：链头字面值改成算出来。原本钉死具体号，链尾长到 0123 时
    # 六处一起过期 —— 正是 §14 警告的「漏一处就是多头假绿」。下面四条才是实质：
    # ① 链头唯一（多头 = 各升各的，演示库会少表）；② 每个非根迁移的父都在链上
    # （孤立 = 静默漏跑）；③ 从链头走回根且走过的格数 = 迁移总数（漏一格 = 断点）；
    # ④ 无环。具体链尾号由 alembic heads 与 migrations/ 目录自证，不再写进测试。
    assert len(heads) == 1, f"链头应为唯一，实际 {sorted(heads)}（多头 = 各升各的）"
    _head = next(iter(heads))
    assert all(p in revs for _r, p in parents.items() if p is not None), "有迁移的父不在链上"
    _seen, _cur = set(), _head
    while _cur is not None and _cur not in _seen:
        _seen.add(_cur)
        _cur = parents.get(_cur)
    assert len(_seen) == len(revs), f"从链头走不通全链：只到 {len(_seen)}/{len(revs)} 格"
    assert _cur is None, "从链头往下没收敛到根（迁移链有环）"


async def test_tables_actually_exist_in_the_migrated_db(conn) -> None:
    """模型声明了不等于库里有——alembic 漏跑时模型测试照样绿。真 connection 查
    information_schema，是「迁移真的执行过」的证据。"""

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "device_cols": {c["name"] for c in insp.get_columns("adb_device")},
            "case_uq": {c["name"] for c in insp.get_unique_constraints("adb_case")},
        }

    got = await conn.run_sync(_read)
    for t in ("adb_device", "adb_module", "adb_case"):
        assert t in got["tables"], f"库里没有 {t}（alembic 没升到 0020？）"
    assert {"owner_id", "project_public", "serial", "connect_type", "wifi_addr",
            "last_state"} <= got["device_cols"]
    assert "uq_adb_case_project_name" in got["case_uq"]
    await conn.execute(text("SELECT 1"))
