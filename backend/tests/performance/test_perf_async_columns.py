"""0111 判据刀：perf 异步化加列的形状与零回填（D590/D592/D605，设计 §48/§54）。

钉四条（口径同 test_d422_failure_kind.py ⑪⑫ 的先例）：
① head 库 information_schema 反射：perf_run 三 JSON 列可空无默认；
   perf_case.executor_kind NOT NULL varchar(16) 且 server_default="local"
   （宽度与迁移源码同源推导，不抄魔数——列宽被手改时两路不等即红）。
② 零回填静态门：upgrade 里除 add_column 外一行 op 调用都不许有（回填 = 替历史编值）。
③ downgrade 形状：恰好 drop 这四列、零其他动作（纯加列的 down 必须脱得干净）。
④ 真库往返：executor_kind 出生即 "local"（server_default 生效），三 JSON 列写得进读得出。

⚠ 本文件跑在 conftest 的 alembic upgrade head 之后——0111 落盘前跑它会因缺列而红，
这是「迁移先于判据」的既定顺序，不是假红。
"""
from __future__ import annotations

import ast
import json
import re
from pathlib import Path

from sqlalchemy import text

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun

MIG_0111 = Path(__file__).resolve().parents[2] / "migrations" / "versions" / "0111_perf_async.py"


def _migration_column_width() -> int:
    """executor_kind 的宽度从迁移源码正则推导，不从 models 抄——两路同源才钉得住手改。"""
    src = MIG_0111.read_text(encoding="utf-8")
    m = re.search(r'executor_kind",\s*sa\.String\(length=(\d+)\)', src)
    assert m is not None, "0111 源码里找不到 executor_kind 的 String(length=N)——文件改名/换目标表"
    return int(m.group(1))


async def test_0111_column_shape_at_head_schema(session, sync_url) -> None:
    """head 之后的 testpilot_pytest 对 information_schema 验证 0111 的四列形状。"""
    from sqlalchemy.engine import make_url

    width = _migration_column_width()
    schema = make_url(sync_url).database
    assert schema is not None and schema.startswith("testpilot_"), "DDL 只验测试库，别拿 dev 库当真身"
    for col in ("request_stats", "error_log", "config_snapshot"):
        row = (await session.execute(text(
            "SELECT IS_NULLABLE, DATA_TYPE, COLUMN_DEFAULT "
            "FROM information_schema.columns "
            "WHERE TABLE_SCHEMA = :s AND TABLE_NAME = 'perf_run' AND COLUMN_NAME = :c"
        ), {"s": schema, "c": col})).one()
        nullable, data_type, default = row
        assert nullable == "YES", f"perf_run.{col} 必须可空——存量 run 没产出这三样，NOT NULL 就是替历史编值"
        assert data_type == "json", f"perf_run.{col} 应为 JSON，实际 {data_type}"
        assert default is None, f"perf_run.{col} 不该有 DEFAULT：空值语义是「没产出」，不是某个编造值"
    row = (await session.execute(text(
        "SELECT IS_NULLABLE, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, COLUMN_DEFAULT "
        "FROM information_schema.columns "
        "WHERE TABLE_SCHEMA = :s AND TABLE_NAME = 'perf_case' AND COLUMN_NAME = 'executor_kind'"
    ), {"s": schema})).one()
    nullable, data_type, char_len, default = row
    assert nullable == "NO", "executor_kind 必须 NOT NULL：词表列没有「未选过」一档（一期只有 local）"
    assert data_type == "varchar" and char_len == width, f"实际列 varchar({char_len}) ≠ 迁移声明 String(length={width})"
    assert default is not None and default.strip().strip("'").strip('"') == "local", f"executor_kind 默认值应为 local，实际 {default!r}"


def test_0111_has_zero_backfill() -> None:
    """upgrade 里除 add_column 外一行 op 调用都不许有（回填 = 替历史编一个当时没做的值）。"""
    tree = ast.parse(MIG_0111.read_text(encoding="utf-8-sig"))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "upgrade")
    names = {c.func.attr for c in ast.walk(fn)
             if isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
             and isinstance(c.func.value, ast.Name) and c.func.value.id == "op"}
    assert names == {"add_column"}, f"0111 upgrade 里出现了 add_column 之外的 op 调用（回填嫌疑）：{sorted(names)}"
    src = MIG_0111.read_text(encoding="utf-8")
    for table, col in (("perf_run", "request_stats"), ("perf_run", "error_log"),
                       ("perf_run", "config_snapshot"), ("perf_case", "executor_kind")):
        assert re.search(rf'add_column\(\s*"{table}",\s*sa\.Column\(\s*"{col}"', src, re.S), f"0111 没加 {table}.{col}——文件改名/换目标表，本门失去对象"


def test_0111_downgrade_drops_exactly_four_columns() -> None:
    """downgrade 恰好脱这四列、零其他动作——纯加列的 down 必须脱得干净。"""
    tree = ast.parse(MIG_0111.read_text(encoding="utf-8-sig"))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "downgrade")
    calls = [(c.func.attr, c.args[0].value, c.args[1].value) for c in ast.walk(fn)
             if isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
             and isinstance(c.func.value, ast.Name) and c.func.value.id == "op"]
    assert all(name == "drop_column" for name, _, _ in calls), f"downgrade 里出现了 drop_column 之外的 op 调用：{[c[0] for c in calls]}"
    assert {(t, col) for _, t, col in calls} == {
        ("perf_run", "request_stats"), ("perf_run", "error_log"),
        ("perf_run", "config_snapshot"), ("perf_case", "executor_kind")}


async def test_0111_roundtrip_on_real_columns(session) -> None:
    """出生即 local（server_default 生效）；三 JSON 列写得进、读得出、互不串。"""
    case = PerfCase(id=new_id(), project_id="0111-rt", name="往返用例",
                    method="GET", url="http://0111.test/ping")
    session.add(case)
    run = PerfRun(id=new_id(), project_id="0111-rt", case_id=case.id, case_name="往返用例",
                  status="passed",
                  request_stats=[{"label": "ping", "total": 2}],
                  error_log={"groups": [], "top": [], "details": []},
                  config_snapshot={"concurrency": 2})
    session.add(run)
    await session.commit()
    val = (await session.execute(text(
        "SELECT executor_kind FROM perf_case WHERE id = :i"), {"i": case.id})).scalar_one()
    assert val == "local"
    back = (await session.execute(text(
        "SELECT request_stats, error_log, config_snapshot FROM perf_run WHERE id = :i"),
        {"i": run.id})).one()
    assert json.loads(back[0]) == [{"label": "ping", "total": 2}]
    assert json.loads(back[1]) == {"groups": [], "top": [], "details": []}
    assert json.loads(back[2]) == {"concurrency": 2}
