"""1E 三表（schedule_task / notify_channel / kv_setting）的模型与迁移守卫（计划 T0）。

与 1C/1D 的同名守卫同构——测**列的存在与默认值**，不是业务规则（cron 校验、引用检测、
加密回显都在 T1/T2 的服务面测）。六条钉各有意图：
- roundtrip：JSON 载体（notify_channel_ids/last_run/config/last_send/value）真的能
  写进 MySQL 再原样读回——JSON 列的坑从来不在声明而在方言。
- 默认值逐一点名：enabled=1、consecutive_failures=0、notify_channel_ids=[]、
  两个 last_* 是 None（没跑/没发过就是没跑/没发过）。
- **不顺手抄列**：next_fire_at（D22 未裁）、schedule_task 的 owner_id/project_public、
  notify_channel 的 project_id（平台级配置不是项目资产）都不许存在——谁要加先改计划。
- kv_setting 的 key 唯一：按 key 读出恰好一行是 D25 消费方（心跳间隔）的前提。
- 迁移链：链头唯一 0021 + 父是 0020（多头 = alembic 各升各的）。
- information_schema 真表在：模型声明了不等于库里有（alembic 漏跑时模型测试照样绿）。
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError

from app.modules.notify.models import NotifyChannel
from app.modules.schedule.models import KvSetting, ScheduleTask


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
    ch = NotifyChannel(name="钉钉群A", type="DINGTALK", config={"access_token": "gcm-xxxx", "at_mobiles": ["138"]})
    session.add(ch)
    await session.commit()

    task = ScheduleTask(
        project_id=pid, name="夜间回归", subject_type="scenario", subject_id="scn-1",
        cron="0 2 * * *", notify_channel_ids=[ch.id],
    )
    session.add(task)
    await session.commit()

    kv = KvSetting(key="adb.heartbeat_interval_seconds", value=15)
    session.add(kv)
    await session.commit()

    got = await session.get(ScheduleTask, task.id)
    assert got is not None and got.name == "夜间回归" and got.cron == "0 2 * * *"
    assert got.notify_channel_ids == [ch.id], "JSON 数组原样读回"
    c = await session.get(NotifyChannel, ch.id)
    assert c.config["access_token"] == "gcm-xxxx" and c.type == "DINGTALK"
    v = await session.get(KvSetting, kv.id)
    assert v.value == 15


async def test_defaults_are_the_honest_ones(session, two_projects) -> None:
    """每个默认值都点名断言——没跑过/没发过必须是 None，不是空壳。"""
    pid, _ = two_projects
    task = ScheduleTask(project_id=pid, name="t1", subject_type="scenario", subject_id="s1", cron="* * * * *")
    ch = NotifyChannel(name="钩子一号", type="WEBHOOK", config={"url": "https://example.com/hook"})
    session.add_all([task, ch])
    await session.commit()

    assert task.enabled == 1, "新建任务默认启用（§11.4.17 的 ☑）"
    assert task.consecutive_failures == 0, "§11.4.17「连续失败[3]次」的账从 0 起"
    assert task.notify_channel_ids == [], "没挂渠道就是空列表，不是 None（遍历方免判空）"
    assert task.last_run is None and task.env_id is None and task.created_by is None and task.updated_by is None
    assert ch.last_send is None, "没发过就是没发过（D28：结果落 last_send，不编空壳）"


async def test_blueprint_silence_means_no_columns() -> None:
    """§4:210/§4:211 没列的一律不许在：next_fire_at（D22 未裁不加）、schedule 的
    owner_id/project_public（平台级配置走 project_id 权限过滤例外，visibility 助手不适用）、
    notify_channel 的 project_id（渠道是平台级不是项目资产）。谁要加先改计划再改这条。"""
    task_cols = {c.key for c in ScheduleTask.__table__.columns}
    ch_cols = {c.key for c in NotifyChannel.__table__.columns}
    kv_cols = {c.key for c in KvSetting.__table__.columns}
    assert "next_fire_at" not in task_cols, "D22 未裁决——漏跑补偿先不许顺手建列"
    assert not {"owner_id", "project_public"} & task_cols, "§4 这两行没列就不加（1D T2 纪律）"
    assert {"subject_type", "subject_id", "cron", "env_id", "enabled", "notify_channel_ids", "last_run"} <= task_cols
    assert "project_id" not in ch_cols, "notify_channel 是平台级配置（计划 T0 原话），project_id 例外只点 schedule_task"
    assert not {"owner_id", "project_public"} & ch_cols
    assert {"key", "value"} <= kv_cols and "project_id" not in kv_cols, "系统级键值，不分项目"


async def test_kv_setting_key_is_unique(session) -> None:
    """按 key 读出恰好一行是心跳间隔消费方（D25）的前提——重复行 = 消费方静默歧义。"""
    session.add(KvSetting(key="adb.heartbeat_interval_seconds", value=15))
    await session.commit()
    session.add(KvSetting(key="adb.heartbeat_interval_seconds", value=30))
    with pytest.raises(IntegrityError):
        await session.commit()
    await session.rollback()


async def test_migration_0021_is_on_the_head_of_the_chain() -> None:
    """链头唯一 0021 + 0021 的父是 0020（多头时 alembic 各升各的，表象是「库里莫名其妙
    少一张表」——同 test_ui_models/test_adb_models 的同款钉）。"""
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

    assert parents["0021"] == "0020", f"0021 的父是 {parents['0021']}，应是 0020"
    # 0022（D37 custom_role）接棒链头：同 test_ui_models 的先例，改期望值不改判定逻辑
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
    # + 0103（默认版本回填）+ 0104（R-1 执行报告对象表结构）+ 0105（D675 评审评论区）
    # + 0106（S-1/D682 缺陷执行现场指针）+ 0107（S-1/D682 ⑤ 步骤级已知问题标记表）
    # + 0108（S-2/D683 报告落到具体 run：三列纯加列）+ 0109（R-6 计划记住资源池：纯加列）
    #   —— 同款先例：改期望值，不改判定逻辑。
    for _rev in ("0093", "0094", "0095", "0096", "0097", "0098", "0099",
                 "0100", "0101", "0102", "0103", "0104", "0105", "0106", "0107", "0108", "0109"):
        assert parents[_rev] == f"{int(_rev) - 1:04d}", f"{_rev} 的父不是前一格"
    # 0110–0118 接棒链头（W1/W2 落地：0110 UI 场景、0111 压测异步、0112 计划评论、0113 运行记录报告元、
    # 0114 缺陷平台列、0115 功能用例版本链、0116 认证源与用户来源、0117 公共脚本标签、0118 项目编号配置）：
    # 同款先例——改期望值，不改判定逻辑。
    for _rev in ("0110", "0111", "0112", "0113", "0114", "0115", "0116", "0117", "0118"):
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


async def test_down_check_script_knows_the_head() -> None:
    """`scripts/check_migration_down.py` 的 EXPECT 清单必须认得链尾那条。

    为什么单钉这条：那个脚本是「0021 的 down 真能跑」的唯一凭证来源，而它过去两处会假绿——
    查表写死 `LIKE 'ui_%'`（新迁移加一行 EXPECT 也查不到东西，照样「通过」），以及清单落后
    于链尾时直接 FAIL 2 被当成「跟我没关系」跳过。迁移写完忘了登记 = 没人会发现 down 是坏的。
    """
    import pathlib
    import re

    src = (pathlib.Path(__file__).resolve().parents[1] / "scripts" / "check_migration_down.py"
           ).read_text(encoding="utf-8")
    block = re.search(r"^EXPECT[^=]*=\s*\{(.*?)^\}", src, re.S | re.M)
    assert block, "EXPECT 清单读不到（脚本形状变了？）"
    listed = set(re.findall(r'["\'](\d{4})["\']\s*:', block.group(1)))
    versions = pathlib.Path(__file__).resolve().parents[1] / "migrations" / "versions"
    heads = set()
    parents = set()
    for f in versions.glob("*.py"):
        if f.name == "__init__.py":
            continue
        s = f.read_text(encoding="utf-8")
        r = re.search(r'^revision\b[^=]*=\s*["\']([^"\']+)', s, re.M)
        d = re.search(r'^down_revision\b[^=]*=\s*["\']([^"\']+)', s, re.M)
        if r:
            heads.add(r.group(1))
        if d:
            parents.add(d.group(1))
    head = heads - parents
    assert head and head <= listed, f"链尾 {sorted(head)} 不在 check_migration_down 的 EXPECT 里（登记它）"
    # 顺带钉「判定不再按名字点名查」：点名查的空清单＝空 allow-list，纯加列的迁移
    # （0041/0053–0061/0067/0070/0071 共 13 条）拿着空清单必绿——那是老脚本假绿的根因（台账 §116.4）。
    # 现在改成整库快照做差集，所以 SQL 里既不许出现前缀模糊查（LIKE），也不许出现名单
    # （`IN (`）；两条一起钉，退回任何一端都红。只盯 SQL 行——注释里出现过这些词不该把测试弄红。
    sql = "\n".join(ln for ln in src.splitlines() if "information_schema" in ln)
    assert sql.count("SELECT") >= 1, "整库快照查询读不到（脚本形状变了？）"
    assert "LIKE" not in sql, "查库又退回名字前缀模糊匹配了——新迁移会查不到东西却「通过」"
    assert "IN (" not in sql, "查库又按名单点名了——名单漏一条＝那一条永远查不到却「通过」"
    # 差集判定要在场：只快照不比对等于什么都没查
    assert "a_t - b_t" in src and "a_c - b_c" in src, "快照之间没做差集，光快照不能判任何东西"


async def test_tables_actually_exist_in_the_migrated_db(conn) -> None:
    """模型声明了不等于库里有——alembic 漏跑时模型测试照样绿。真 connection 查
    information_schema，是「0021 真的执行过」的证据。"""

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "task_cols": {c["name"] for c in insp.get_columns("schedule_task")},
            "channel_cols": {c["name"] for c in insp.get_columns("notify_channel")},
            "kv_uq": {c["name"] for c in insp.get_unique_constraints("kv_setting")},
        }

    got = await conn.run_sync(_read)
    for t in ("schedule_task", "notify_channel", "kv_setting"):
        assert t in got["tables"], f"库里没有 {t}（alembic 没升到 0021？）"
    assert {"subject_type", "subject_id", "cron", "env_id", "notify_channel_ids", "last_run",
            "consecutive_failures", "project_id"} <= got["task_cols"]
    assert {"name", "type", "config", "last_send"} <= got["channel_cols"]
    assert "next_fire_at" not in got["task_cols"]
    assert "uq_kv_setting_key" in got["kv_uq"]
    await conn.execute(text("SELECT 1"))
