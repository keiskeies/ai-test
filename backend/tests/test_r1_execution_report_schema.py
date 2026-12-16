"""R-1 T1（迁移 0104）：执行报告对象的表结构 —— 列在、存量语义对、三处形状互相对得上。

判据分四类，每类各挡一种「写了但没人知道它是坏的」：

1. **静态：迁移源码自己的形状**（链号位、加列清单、新表清单、零 DML、索引建了也脱了、down
   脱得掉、⑧ 登记对）：`test_migration_declares_*` / `test_migration_is_pure_ddl_*` /
   `test_queue_report_index_*` / `test_downgrade_drops_*` / `test_down_check_script_*`。
   其中「不许重复加 `plan_report.summary`」这一条只在这里红：那列 0098 已建，重复 ADD 撞的是
   MySQL 的 Duplicate column name，而它发生在业主跑 dev 库的时候，不在跑测试的时候。
2. **列真在库里**（不是只写了模型声明）：`test_columns_exist_in_the_migrated_db`。
   模型声明 ≠ 库里有（`test_d187_defect_models.py` 文件头把这条教训写死过：全仓没有
   `Base.metadata` ↔ 真库 的通用守卫，漏一条的症状是页面读到 undefined 或 insert 报
   Unknown column，离真正的错处隔了几层）。
3. **存量行读回 NULL/0/false**（`test_existing_rows_read_back_as_null_and_zero`）：这一条是
   T1 的**本体**，不是过场。T2/T3 才开始写这些列，所以此刻全仓每一行都必须是「新列的默认值」；
   任何一格读回非默认值，要么是有代码在偷写，要么是 server_default 写错 —— 两种都会让
   T3 的「谁还在跑」判断从第一天起就建立在脏数据上。造法：裸 SQL **显式列出旧列名**插入
   （不含任何新列），DB 只能用 server_default 补，于是这一行与「0104 之前就在库里、被 ALTER
   加过列」的行逐字节同形。
   ⚠ 这一类**不是** `scripts/check_migration_down.py` 那条腿能替代的：那个工具跑的是空库升上来
   的一次性库，所有表零行，默认值与 DML 它一概看不见（0103 的 EXPECT 注释已经把这句话写进
   脚本了）。两边互补，都跑才算验过 0104。
4. **模型 ↔ 迁移 ↔ 真库 三方逐列互对 + 时间列形状**：三边两两可以各说各话。只比对名字集合，
   不比对类型/长度（反射回来的类型对象与声明处不同型，硬比会得到假红，
   `test_d187_defect_models.py` 同款口径）。时间列那条钉的是本仓的两种 `created_at` 形状：
   挂 `UtcDateTime` 的出参带 `+00:00`、挂裸 `DateTime` 的不带，抄错不报错、只会让队列表的
   时间戳形状与同族的 `plan_report` / `plan_record` 不一致。

不测的东西（免得下一个人以为漏了）：写入方、进度端点、轮询、报告页签 —— 全归 T2~T5。
本文件的写入方只有测试自己：T1 交付的是形状与「存量行为逐字不变」，零生产写入方。
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

from sqlalchemy import inspect, text

BACKEND = Path(__file__).resolve().parents[1]
MIGRATION = BACKEND / "migrations" / "versions" / "0104_execution_report.py"

# 迁移加的全部列（表 → 列）。这份清单**不是**判据本体，而是「与迁移源码对一遍」的分母：
# 真正判定的是下面 `added == expected` 那一式 —— 漏登记或多登记都会让它红，而不是让它绿。
MIGRATION_COLUMNS: dict[str, tuple[str, ...]] = {
    "plan_record": ("current_report_id", "execution_times"),
    "plan_report": ("run_info", "components", "is_api_executing", "is_scene_executing",
                    "is_ui_executing", "is_adb_executing"),
    "plan_case_link": ("last_report_id", "last_status", "issues_count"),
    "run_record": ("report_id",),
}
NEW_TABLE = "plan_execution_queue"
# 这份清单钉的是**今天**这张表的列集，不是 0104 那一刻的列集：判定读的是真库
# （`insp.get_columns`），所以后来加过列就必须把后来加的列登记进来，否则这条会红在
# 「有人加了列」上而其实那是记了账的加列。0108（S-2 / D683）加的两列逐字理由写在
# 0108 的 docstring §3/§4 与 models.PlanExecutionQueue 的逐列口径。
NEW_TABLE_COLUMNS = ("id", "plan_id", "report_id", "resource_id", "link_id", "run_id",
                     "run_mode", "num", "execute_user", "status", "created_at")
# 四路执行中标记（与迁移里的 IS_EXECUTING 同序同值，由下面的用例逐字对）
IS_EXECUTING = ("is_api_executing", "is_scene_executing", "is_ui_executing", "is_adb_executing")
# 可空的那些（其余新列一律 NOT NULL）—— 两条清单互补，判定各写一遍防止「取反取错」。
# 同样按「今天的表形状」登记，含 0108（S-2）那两列（都可空，理由不同：link_id 的 NULL
# 只属于加列前的存量行、run_id 的 NULL 是「根本没投出去」那几条的永久状态）。
NULLABLE_NEW = frozenset({
    ("plan_record", "current_report_id"),
    ("plan_report", "run_info"), ("plan_report", "components"),
    ("plan_case_link", "last_report_id"), ("plan_case_link", "last_status"),
    ("run_record", "report_id"),
    (NEW_TABLE, "resource_id"), (NEW_TABLE, "execute_user"),
    (NEW_TABLE, "link_id"), (NEW_TABLE, "run_id"),
})


def _migration_source() -> str:
    return MIGRATION.read_text(encoding="utf-8")


def _bodies() -> tuple[str, str]:
    """(upgrade 体含函数头, downgrade 体含函数头)。分开是因为 down 里也写着列名。"""
    src = _migration_source()
    up, sep, down = src.partition("\ndef downgrade(")
    assert sep, "0104 没有 downgrade —— 「每个迁移必带 downgrade」是 migrations/README 的硬规矩"
    return up, down


def _code_without_docstring() -> str:
    """迁移文件里「代码那部分」的源码（连模块级语句一起，只去掉模块 docstring）。

    零-DML 那条判据要在「代码」上判而不是整份文本：文件头里「一条 UPDATE 都没有」这类叙述以后
    也可能被写成 `op.execute` 的样子，那不该把这条判红；而判「整份去掉 docstring」比只判
    `upgrade()` 体更强 —— 模块级和夹在两个函数之间的 helper 里偷加 DML 一样会被抓到。
    """
    src = _migration_source()
    tree = ast.parse(src)
    doc = next((n for n in tree.body
                if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)
                and isinstance(n.value.value, str)), None)
    lines = src.splitlines(keepends=True)
    if doc is not None:
        assert doc.end_lineno is not None
        del lines[doc.lineno - 1:doc.end_lineno]
    code = "".join(lines)
    assert "op.add_column" in code, "代码里连 add_column 都没了？（本用例的切分口径要跟着改）"
    return code


def _added_columns(body: str, table: str) -> set[str]:
    """从迁移源码里取「这条 op.add_column 给哪张表加了哪一列」（含循环那一处）。

    循环加列（is_*_executing）的表名列名都是变量，正则看不见 → 先单独验循环体还在、
    词表常量还是那四个值，再把四列并进来。**只在词表常量还在时就并入 = 假绿入口**
    （把 for 循环整块删掉，四列仍然算「加了」），所以这里连循环体本身一起判。
    """
    got = set(re.findall(r'op\.add_column\(\s*"' + table + r'",\s*\n?\s*sa\.Column\(\s*"(\w+)"',
                         body))
    got |= set(re.findall(r'op\.add_column\(\s*"' + table + r'", sa\.Column\(\s*"(\w+)"', body))
    if table == "plan_report":
        loop = re.search(
            r"for col in IS_EXECUTING:[\s\S]{0,200}?op\.add_column\(\s*\"plan_report\","
            r"\s*\n?\s*sa\.Column\(col,",
            body,
        )
        flags = re.search(r"^IS_EXECUTING = \((.*?)\)", _migration_source(), re.M | re.S)
        assert flags, "is_*_executing 的词表常量没了（循环加列的来源）"
        assert tuple(re.findall(r'"(\w+)"', flags.group(1))) == IS_EXECUTING, \
            "迁移里的 IS_EXECUTING 词表与本文件登记的四个值不一致"
        assert loop, "plan_report 四路标记的循环加列写法变了/被删了（本用例的正则要跟着改）"
        got |= set(IS_EXECUTING)
    return got


# ══════════════ 1. 静态：迁移源码自己的形状 ══════════════
def test_migration_declares_every_column_and_only_creates_one_table() -> None:
    """链号位、加列清单、新表清单，全部从迁移源码里现算再钉值。"""
    src = _migration_source()
    up, _down = _bodies()
    assert re.search(r'^revision: str = "0104"', src, re.M), "链号位不是 0104"
    assert re.search(r'^down_revision: str \| None = "0103"', src, re.M), \
        "0104 的父必须是链头 0103（0102 被 S-7 占用、0103 被 D295 占用 —— leader 裁决 §五 1）"

    for table, cols in MIGRATION_COLUMNS.items():
        got = _added_columns(up, table)
        assert got == set(cols), \
            f"{table} 的加列清单与迁移源码漂移：多 {sorted(got - set(cols))} " \
            f"少 {sorted(set(cols) - got)}"
    # 不许有第四个/第五个「顺手加一下」的表 —— 上面逐表对过，这里补「加列表范围」这一面
    touched = set(re.findall(r'op\.add_column\(\s*"(\w+)"', up))
    assert touched == set(MIGRATION_COLUMNS), \
        f"迁移动到列的表不止清单这四张：{sorted(touched ^ set(MIGRATION_COLUMNS))}"

    assert re.findall(r'op\.create_table\(\s*"(\w+)"', up) == [NEW_TABLE], \
        "这条迁移应当只建 plan_execution_queue 一张表"
    # summary 归 0098：重复 ADD 是运行时炸（Duplicate column），不是重复劳动
    assert 'sa.Column("summary"' not in up, \
        "plan_report.summary 已由 0098 建过（0098_project_lifecycle.py:81 在写它），不许再加"


def test_migration_is_pure_ddl_with_no_dml_entrypoints() -> None:
    """零 DML：迁移里一个跑数据的东西都没有（计划 §13.80 的验收明写「零回填」）。

    这条只能静态钉 —— ⑧ 那条腿（`scripts/check_migration_down.py`）跑的是**空库**升上来的一次性
    schema，五张业务表零行，任何 UPDATE/INSERT 在上面都是空操作、渲染不出差别；0103 的教训同款
    （「那条 DML 此前只被空跑过」）。所以「有没有写数据」这件事只有源码里能判，而 ⑧ 的注释里
    已经把这句话写进了脚本 —— 两边都跑才算验过 0104。
    三个入口一起判，它们是「在迁移里跑数据」的全部常见写法：`op.execute`（裸 SQL）、
    `op.bulk_insert`（带批次插数据）、`get_bind`（绕开 op 拿连接自己执行）。
    """
    code = _code_without_docstring()
    for forbidden in ("op.execute", "op.bulk_insert", "get_bind"):
        assert forbidden not in code, \
            f"迁移里出现了 {forbidden} —— 「零回填」是 R-1 的口径：存量行的 NULL/0/false 是真值，" \
            "不是待填的空格（补一句 UPDATE 就把这条纪律变成假话，而且 ⑧ 看不见）"


def test_queue_report_index_exists_and_is_dropped_in_order() -> None:
    """队列的 `report_id` 索引：迁移里建、down 里在 drop_table **之前**显式脱。

    索引这件事的两个错法各红一次：
    - 没建 → T3 的收尾判定（「同报告还有没有 queued/running」）与 T4 的进度端点按 report_id
      范围扫时全表扫；同族先例 `plan_report_item.report_id`（0026 建 `ix_plan_report_item_report_id`）
      在 `test_d183_plan_reports.py` 里钉着索引名，这里镜像那条判法。
    - 建了但 down 不脱 → 真跑 up/down/up（⑧）不会红（MySQL 删表连带删索引），但 downgrade
      与 upgrade 的腿数就对不上号了，而「down 漏写一行」正是本文件唯一能提前看到的地方。
      顺序也判：先 drop_index 再 drop_table，反过来在 MySQL 上是「表没了索引自然没了」，
      在别的方言上（本仓测试跑不到，但迁移是可移植资产）就是要报的错。
    """
    up, down = _bodies()
    assert 'op.create_index("ix_plan_execution_queue_report_id", "plan_execution_queue",' \
           ' ["report_id"])' in up, "队列表的 report_id 索引没建（或索引名/列写法变了）"
    drop_index = down.find('op.drop_index("ix_plan_execution_queue_report_id"')
    drop_table = down.find(f'op.drop_table("{NEW_TABLE}")')
    assert drop_index != -1, "down 没显式脱队列的 report_id 索引"
    assert drop_table != -1, f"down 没删 {NEW_TABLE}"
    assert drop_index < drop_table, "down 里索引要在 drop_table 之前脱（别依赖引擎顺手）"
    # 模型侧那一格也钉一下：库里的索引是迁移建的（测试库由 alembic 升上来），所以模型上
    # `index=True` 摘掉时上面那条不会红 —— 它是「意图」而不是「事实」，那就把它当意图钉住，
    # 免得日后有人以「反正不生效」为由删掉它，把下一个读者引向「这列不打算建索引」。
    from app.modules.testplan.models import PlanExecutionQueue

    assert PlanExecutionQueue.__table__.columns["report_id"].index is True, \
        "模型的 report_id 丢了 index=True（迁移那边的 ix_plan_execution_queue_report_id 是它的事实）"


def test_downgrade_drops_exactly_what_upgrade_made() -> None:
    """up 加的每一样在 down 里都在（真跑 up/down/up 归 ⑧，这里只防「漏写一行 drop」）。"""
    _up, down = _bodies()
    dropped = set(re.findall(r'op\.drop_column\(\s*"(\w+)", "(\w+)"', down))
    loop = re.search(
        r"for col in reversed\(IS_EXECUTING\):[\s\S]{0,200}?op\.drop_column\(\s*\"plan_report\","
        r"\s*col\s*\)",
        down,
    )
    assert loop, "down 里四路标记的循环脱列写法变了/被删了（本用例的正则要跟着改）"
    dropped |= {("plan_report", c) for c in IS_EXECUTING}
    made = {(t, c) for t, cols in MIGRATION_COLUMNS.items() for c in cols}
    # 双向相等（不是 `made <= dropped`）：漏脱会红，多脱也要红 —— 多脱的那一列不在本迁移的
    # 账上，多半是「顺手 drop 了别人的列」，那条 upgrade 里没有、⑧ 的快照差集会把它当成
    # 「0104 的 down 掉了不该掉的东西」。加侧本来就是双向等式，减侧没理由只判一半。
    assert dropped == made, \
        f"down 与 up 的列集不重合：down 多 {sorted(dropped - made)} up 多 {sorted(made - dropped)}"
    assert f'op.drop_table("{NEW_TABLE}")' in down, f"down 没删 {NEW_TABLE}"
    assert 'op.drop_index("ix_run_record_report_id"' in down, \
        "down 没先脱 report_id 的索引（MySQL 删列会连带删索引，但显式脱才与 0092 同型）"


def test_down_check_script_has_the_0104_entry() -> None:
    """`check_migration_down.py` 的 EXPECT 认得 0104，且登记的新表清单与迁移源码一致。

    漏登记 = 那个脚本对链尾睁眼瞎（`test_schedule_models.py::test_down_check_script_knows_the_head`
    钉「链尾在不在清单里」，这一条钉「清单里那条对不对」—— 脚本自己有渲染 DDL 的交叉核对，
    但只有跑起来才生效，这里提前红一次）。
    """
    src = (BACKEND / "scripts" / "check_migration_down.py").read_text(encoding="utf-8")
    block = re.search(r"^EXPECT[^=]*=\s*\{(.*?)^\}", src, re.S | re.M)
    assert block, "EXPECT 清单读不到（脚本形状变了？）"
    entry = re.search(r'"0104"\s*:\s*\[(.*?)\]', block.group(1), re.S)
    assert entry, 'EXPECT 没有 "0104" 这一项（登记它，否则 ⑧ 对链尾是瞎的）'
    listed = re.findall(r'"(\w+)"', entry.group(1))
    assert sorted(listed) == [NEW_TABLE], \
        f'EXPECT["0104"] 与迁移源码里的 create_table 不一致：{sorted(listed)}'


# ══════════════ 2. 真库：列在、索引在、新表在 ══════════════
async def test_columns_exist_in_the_migrated_db(conn) -> None:
    """模型声明了不等于库里有 —— alembic 漏跑时模型测试照样绿（真库是唯一证人）。"""
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        tables = set(insp.get_table_names())
        return {
            "tables": tables,
            "cols": {t: {c["name"] for c in insp.get_columns(t)} for t in MIGRATION_COLUMNS},
            "run_idx": {i["name"] for i in insp.get_indexes("run_record")},
            "queue_idx": {i["name"] for i in insp.get_indexes(NEW_TABLE)}
            if NEW_TABLE in tables else set(),
            "queue_cols": {c["name"] for c in insp.get_columns(NEW_TABLE)}
            if NEW_TABLE in tables else set(),
        }

    got = await conn.run_sync(_read)
    for table, cols in MIGRATION_COLUMNS.items():
        for c in cols:
            assert c in got["cols"][table], f"{table} 缺列 {c}（alembic 没升到 0104？）"
    assert NEW_TABLE in got["tables"], f"库里没有 {NEW_TABLE}（建表那腿没跑）"
    assert got["queue_cols"] == set(NEW_TABLE_COLUMNS), \
        f"{NEW_TABLE} 列集不对：多 {sorted(got['queue_cols'] - set(NEW_TABLE_COLUMNS))} " \
        f"少 {sorted(set(NEW_TABLE_COLUMNS) - got['queue_cols'])}"
    # report_id 带索引是 §10.2 T1 明写的验收项（「可空 + 索引」）。同 0092 的判法：
    # run_record 是全仓最大的表，T4 的「runs 按报告筛」没索引就是全表扫。
    assert "ix_run_record_report_id" in got["run_idx"], "report_id 缺索引（T1 验收明写要带）"
    # 队列表同一条判法：`index=True` 写在模型上不等于库里有索引 —— 模型声明与库形状分开判
    # 是本文件第 2 类判据的立身理由（索引漏了不报错，只让 T3/T4 从上线那天起全表扫）。
    assert "ix_plan_execution_queue_report_id" in got["queue_idx"], \
        f"{NEW_TABLE} 缺 report_id 索引（T3 收尾判定 / T4 进度端点都按 report_id 扫）：" \
        f"{sorted(got['queue_idx'])}"


async def test_not_null_columns_and_defaults_are_the_honest_ones(conn) -> None:
    """非空那几格真的 NOT NULL 且带库级默认；该可空的那几格真的可空。

    逐个点名而不是「取出来看一眼」：这些默认值就是「存量行为不变」这句话的全部内容。
    `execution_times` 若可空，T2 的 `+= 1` 在旧行上算出 NULL；`is_*_executing` 若可空，
    「还有没有人在跑」的谓词对 NULL 的判定随方言变 —— 两种错法都可能。
    """
    tables = set(MIGRATION_COLUMNS) | {NEW_TABLE}

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {t: {c["name"]: c for c in insp.get_columns(t)} for t in tables}

    cols = await conn.run_sync(_read)
    for table, new_cols in MIGRATION_COLUMNS.items():
        for c in new_cols:
            want_null = (table, c) in NULLABLE_NEW
            assert cols[table][c]["nullable"] is want_null, \
                f"{table}.{c} 可空性不对（期望 nullable={want_null}）：{cols[table][c]}"
    for c in NEW_TABLE_COLUMNS:
        want_null = (NEW_TABLE, c) in NULLABLE_NEW
        assert cols[NEW_TABLE][c]["nullable"] is want_null, \
            f"{NEW_TABLE}.{c} 可空性不对（期望 nullable={want_null}）：{cols[NEW_TABLE][c]}"

    # 库级默认：非空列一律带默认（0014 起的全仓惯例），num 是**唯一**的例外。
    # ⚠ MySQL 8 反射回来的默认值**带引号**（`'0'` / `'serial'`），所以比对前先剥一层引号：
    # 直接 == "0" 会红在仪器读数上而不是代码上（本仓别处只判 `is not None`，见
    # test_d320_subscription_models.py:71，没有抄来的现成口径可对，故在这里写明剥引号的理由）。
    with_default = {"plan_record.execution_times": "0", "plan_case_link.issues_count": "0",
                    **{f"plan_report.{c}": "0" for c in IS_EXECUTING},
                    "plan_execution_queue.run_mode": "serial",
                    "plan_execution_queue.status": "queued"}
    for name, want in with_default.items():
        table, col = name.split(".")
        raw = cols[table][col].get("default")
        got = str(raw).strip()
        if len(got) >= 2 and got[0] == got[-1] and got[0] in "'\"":
            got = got[1:-1]
        assert got == want, f"{name} 的库级默认应是 {want!r}，实际 {raw!r}（{cols[table][col]}）"
    assert cols[NEW_TABLE]["num"].get("default") in (None, ""), \
        "num 不许有库级默认：漏取号时静默给 0 会让整批取号全等，串行互斥退化成" \
        "「谁先被扫到谁先跑」"


async def test_existing_rows_read_back_as_null_and_zero(conn) -> None:
    """存量行（诞生于 0104 之前的行形状）读回来全是 NULL / 0 / false —— 一条都不许多。

    插入语句**显式列出旧列名**、不含任何新列，DB 只能用 server_default 补 ⇒ 这一行与
    「0104 之前就在库里、被 ALTER 加过列」的行同形。run_record 那条的列清单照
    `test_run_tables.py` 里裸 SQL 造 run 的既有写法（`trigger` 是 MySQL 关键词，要反引号）。
    """
    await conn.execute(text(
        "INSERT INTO plan_record (id, project_id, name, archived, notify_event, sort,"
        " created_at, updated_at)"
        " VALUES ('r1-plan', 'p1', '存量计划', 0, 'none', 0, NOW(), NOW())"))
    await conn.execute(text(
        "INSERT INTO plan_report (id, project_id, plan_id, name, status, total, passed, failed,"
        " fake_error, cancelled, executed, executing, created_at, updated_at)"
        " VALUES ('r1-report', 'p1', 'r1-plan', '存量报告', 'not_started', 0, 0, 0, 0, 0, 0, 0,"
        " NOW(), NOW())"))
    await conn.execute(text(
        "INSERT INTO plan_case_link (id, project_id, plan_id, subject_type, subject_id,"
        " subject_name, sort_order, seq, created_at, updated_at)"
        " VALUES ('r1-link', 'p1', 'r1-plan', 'api_case', 'c1', '存量用例', 0, 0, NOW(), NOW())"))
    await conn.execute(text(
        "INSERT INTO run_record (id, project_id, subject_type, subject_id, subject_name,"
        " `trigger`, status, created_at, updated_at)"
        " VALUES ('r1-run', 'p1', 'api_case', 'c1', '存量执行', 'manual', 'passed',"
        " NOW(), NOW())"))
    await conn.commit()

    plan = (await conn.execute(text(
        "SELECT current_report_id, execution_times FROM plan_record WHERE id='r1-plan'"
    ))).one()
    assert plan[0] is None, f"存量计划的 current_report_id 必须是 NULL：{plan[0]!r}"
    assert plan[1] == 0, f"存量计划的 execution_times 必须是 0（不许按历史 run 回填）：{plan[1]!r}"

    report = (await conn.execute(text(
        "SELECT run_info, components, is_api_executing, is_scene_executing, is_ui_executing,"
        " is_adb_executing FROM plan_report WHERE id='r1-report'"))).one()
    assert report[0] is None, f"存量的 run_info 必须 NULL：{report[0]!r}"
    # components 可空是 §10.2 T1「风险」那条点名的：已有数据时加 NOT NULL 就是 500
    assert report[1] is None, "components 必须可空 —— 读不到时前端回落默认六段而不是崩"
    assert report[2:] == (0, 0, 0, 0), \
        f"存量报告四路必须都是「没在跑」（那一刻确实没在跑）：{report[2:]}"

    link = (await conn.execute(text(
        "SELECT last_report_id, last_status, issues_count FROM plan_case_link WHERE id='r1-link'"
    ))).one()
    assert link[0] is None and link[1] is None, f"存量关联行没有「最近执行」：{link[:2]}"
    assert link[2] == 0, f"存量关联行的缺陷数必须是 0：{link[2]!r}"

    run = (await conn.execute(text(
        "SELECT report_id FROM run_record WHERE id='r1-run'"))).scalar_one()
    assert run is None, f"存量 run 的 report_id 必须 NULL（未纳入执行容器，不猜一个）：{run!r}"


async def test_queue_row_roundtrip_and_defaults(session) -> None:
    """队列表写得进、读得出，且 run_mode/status 的默认在 ORM 不填时也成立。

    这条同时是「模型 ↔ DDL 真能对接」的证据：列名或类型对不上时这里炸，而不是等 T3 上线炸。
    """
    from app.modules.testplan.models import PLAN_QUEUE_STATUSES, PlanExecutionQueue

    row = PlanExecutionQueue(plan_id="r1-q-plan", report_id="r1-q-report", num=1,
                             execute_user="u1")
    session.add(row)
    await session.commit()

    got = (await session.execute(
        text(f"SELECT plan_id, report_id, resource_id, run_mode, num, execute_user, status"
             f" FROM {NEW_TABLE} WHERE id = :i"), {"i": row.id})).one()
    assert (got[0], got[1], got[4], got[5]) == ("r1-q-plan", "r1-q-report", 1, "u1")
    assert got[2] is None, "resource_id 本期恒 NULL（§10.1 第 2 条：不做资源池）"
    assert got[3] == "serial", f"run_mode 默认必须是 serial：{got[3]}"
    assert got[6] == "queued", f"status 默认必须是 queued：{got[6]}"
    assert PLAN_QUEUE_STATUSES == ("queued", "running", "done"), (
        "T3 只消费这三值（abandoned 归 T8 自己定，本刀不预留无人写入的值）："
        f"{PLAN_QUEUE_STATUSES}")


async def test_queue_num_has_no_library_default(conn) -> None:
    """漏填 num 必须当场报错，而不是静默拿到 0。

    阳性对照在前：填全了能写进去（否则这条测的是「表根本写不了」而不是 num）。
    异常类型按 `DatabaseError` 收而不是按 `IntegrityError`：MySQL 1364
    （“Field 'num' doesn't have a default value”）在驱动侧的归类不是我们要判的东西，
    要判的是「漏填 ⇒ 响亮地失败」，所以连报错文案里的列名一起钉。
    """
    from sqlalchemy.exc import DatabaseError

    await conn.execute(text(
        f"INSERT INTO {NEW_TABLE} (id, plan_id, report_id, num, created_at)"
        " VALUES ('r1-num-ok', 'p', 'r', 7, NOW())"))
    await conn.commit()

    raised: BaseException | None = None
    try:
        await conn.execute(text(
            f"INSERT INTO {NEW_TABLE} (id, plan_id, report_id, created_at)"
            " VALUES ('r1-num-bad', 'p', 'r', NOW())"))
        await conn.commit()
    except DatabaseError as exc:
        raised = exc
        await conn.rollback()
    assert raised is not None, (
        "漏填 num 竟然写进去了 ⇒ 库级默认 0 被加回来了：整批取号全等会让串行互斥退化成"
        "「谁先被扫到谁先跑」，那是查不出来的那种坏")
    assert "num" in str(raised), f"报错没点到 num，说明红的是别的原因：{raised}"


# ══════════════ 3. 模型 ↔ 迁移 ↔ 真库 三方互对 ══════════════
def _model_pairs() -> list[tuple[type, str]]:
    from app.modules.execution.models import RunRecord
    from app.modules.testplan.models import (
        PlanCaseLink,
        PlanExecutionQueue,
        PlanRecord,
        PlanReport,
    )

    return [(PlanRecord, "plan_record"), (PlanReport, "plan_report"),
            (PlanCaseLink, "plan_case_link"), (RunRecord, "run_record"),
            (PlanExecutionQueue, NEW_TABLE)]


async def test_model_and_migration_and_db_agree_on_every_table(conn) -> None:
    """三边两两比对：模型声明 / 0104 迁移源码 / 真库反射。

    为什么三边都要（而不是只测「模型 vs 库」）：本刀同时动模型与迁移，最容易出的错是
    「模型写了、迁移漏了」（insert 报 Unknown column）与「迁移加了、模型没写」（ORM 读不到
    这一列，症状是页面画 undefined）。两条各红一头，只测一边分不开。
    """
    up, _down = _bodies()

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {t: {c["name"] for c in insp.get_columns(t)} for t in insp.get_table_names()}

    db = await conn.run_sync(_read)
    for model, table in _model_pairs():
        declared = {c.key for c in model.__table__.columns}
        in_db = db[table]
        assert declared <= in_db, \
            f"{table}: 模型有、库没有 → insert 报 Unknown column：{sorted(declared - in_db)}"
        assert in_db <= declared, \
            f"{table}: 库有、模型没有 → ORM 读不到这一列：{sorted(in_db - declared)}"

        if table == NEW_TABLE:
            block = re.search(r'op\.create_table\(\s*"' + NEW_TABLE + r'".*?\n    \)', up, re.S)
            assert block, "队列表的 create_table 块没匹配到（迁移写法变了，正则要跟着改）"
            in_migration = set(re.findall(r'sa\.Column\(\s*"(\w+)"', block.group(0)))
            # 0104 之后**任何**迁移给这张表 add_column，都要算进「迁移那一边」，否则本条会红在
            # 「模型比 0104 多两列」上而其实那是记了账的加列（0108 / S-2 就是第一次发生）。
            # 这里扫全部迁移而不是硬编码 0108 的列名清单：硬编码等于「下一次加列时记得改这里」，
            # 而这条判据的价值恰恰在于它不需要人记得 —— 现扫 = 新增的 add_column 自动被算进来，
            # 而「迁移加了、模型没写」那一半（本函数开头两条 assert 管的那一半）照样红。
            versions = sorted((BACKEND / "migrations" / "versions").glob("*.py"))
            added_later: dict[str, list[str]] = {}
            for vf in versions:
                if vf == MIGRATION:
                    continue
                vsrc = vf.read_text(encoding="utf-8")
                for cols in re.findall(
                    r'op\.add_column\(\s*"' + NEW_TABLE + r'",\s*sa\.Column\(\s*"(\w+)"', vsrc
                ):
                    added_later.setdefault(vf.name, []).append(cols)
            for cols in added_later.values():
                in_migration |= set(cols)
            assert in_migration == declared, (
                f"{NEW_TABLE}: 迁移（0104 建表 + 后续加列）与模型列集不同 → "
                f"{sorted(in_migration ^ declared)}；后续加列来自 {sorted(added_later)}")
            # 后续加列必须**同时**登记进 NEW_TABLE_COLUMNS，否则第 2 类判据对它瞎：
            # `test_columns_exist_in_the_migrated_db` 只比那份清单里有的列，漏登记的表现是
            # 「那条判据安静地不测这一列」而不是红。可空性不用在这里再判一次 ——
            # 登记进清单后 `test_not_null_columns_and_defaults_are_the_honest_ones` 会按
            # NULLABLE_NEW 取反判它，那条已经覆盖了。
            for name in sorted(added_later):
                for col in added_later[name]:
                    assert col in set(NEW_TABLE_COLUMNS), \
                        f"{name} 给 {NEW_TABLE} 加了 {col}，但 NEW_TABLE_COLUMNS 没登记它"
            continue

        mine = _added_columns(up, table)
        assert mine, f"{table}: 0104 没给它加过列？（清单与迁移对不上）"
        for col in mine:
            assert col in declared, f"{table}: 0104 加了 {col} 但模型没声明"
            assert col in in_db, f"{table}: 0104 加了 {col} 但库里没有（迁移没跑？）"


async def test_queue_created_at_shape(session) -> None:
    """队列表的时间列 = `TimestampMixin` 那一族（`UtcDateTime`，读回 attach UTC）。

    本仓 `created_at` 有两种形状：挂 `UtcDateTime` 的出参带 `+00:00`、裸 `DateTime` 的不带
    （`run_record.started_at` / `finished_at` 那一族，execution/models.py:63）。队列表与
    `plan_report` / `plan_record` 同族 ⇒ 前者。抄错**不报错**，只会让 T4 供出的时间戳形状
    与同族对象不一致（前端按有没有 offset 分支，那就是一次「差八小时」的红）。
    判据不测序列化（那是 T4 的事），测模型层读回 `tzinfo is UTC`：那是形状的唯一因变量。
    """
    from datetime import UTC

    from app.modules.testplan.models import PlanExecutionQueue

    col = PlanExecutionQueue.__table__.columns["created_at"]
    assert type(col.type).__name__ == "UtcDateTime", (
        "created_at 必须走 UtcDateTime（与 plan_report / TimestampMixin 同型），实际 "
        f"{type(col.type).__name__}")
    assert col.nullable is False, "created_at 必须 NOT NULL（每行由服务端 default 写入）"

    row = PlanExecutionQueue(plan_id="r1-t-plan", report_id="r1-t-report", num=0)
    session.add(row)
    await session.commit()
    # ⚠ 先把主键抄进局部变量再 expire：expire 之后连 `row.id` 都是过期属性，读它会触发一次
    # 同步懒加载 —— AsyncSession 上那是 MissingGreenlet（"IO attempted in an unexpected place"），
    # 红在仪器上而不是代码上。
    row_id = row.id
    # ⚠ 必须先 expire 再取：conftest 的 session 是 `expire_on_commit=False`，`session.get`
    # 会直接命中身份映射把**刚才那个 Python 对象**还回来，一条 SELECT 都不发。而不 expire 时
    # 这条判据照样绿 —— 列的 `default` 是 `datetime.now(UTC)`（本来带 tzinfo=UTC），
    # 判的是内存里的 Python 值，`UtcDateTime.process_result_value`（那个 attach UTC 的函数）
    # 根本没被走到。加了 expire_all 才是一次真的读回：结果行经列类型处理过，形状错了这里才红。
    # （`expire_all()` 在 AsyncSession 上是同步方法 —— 它只清内存状态，不发 SQL。）
    session.expire_all()
    # 这一句把 M-3 的因变量本身钉住：expire 之后、读之前，这一格在内存里**是空的**。
    # 有人把 expire_all() 删回去时这里就红（未 expire 时属性还在实例字典里、不在 unloaded 里），
    # 于是下面那句 tzinfo 判据不可能退回「判 Python 值」的假绿。读 unloaded 不发 SQL。
    assert "created_at" in inspect(row).unloaded, "expire 没生效：这条判据会在内存值上假绿"
    back = await session.get(PlanExecutionQueue, row_id)
    assert back is not None and back.created_at is not None
    assert back.created_at.tzinfo is UTC, \
        f"读回必须 attach UTC（出参才带 +00:00）：{back.created_at.tzinfo}"
