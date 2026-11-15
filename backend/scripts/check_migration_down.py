"""一次性校验迁移的 down 真能跑（计划 T2 Step 4，§13 纪律 3）。

为什么不进测试套件：pytest 每轮新建临时库并升到 head，**从不跑 downgrade**——
「down 里写了 drop_table」与「down 真能跑」是两件事（漏一张表、顺序反了、
带了 down 里取不到的东西，全套件都是绿的）。所以要单独跑一次，并把输出留档。

自建一次性 schema、用完即删，不碰演示库。

用法（cwd=backend）：
    .venv/Scripts/python.exe scripts/check_migration_down.py 0018
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import pymysql
from alembic import command
from alembic.config import Config

# migrations/env.py 里 `from app.core.db import Base`，所以 app 包要在 import 路径上；
# alembic.ini 与 migrations/ 按相对路径找，所以 cwd 必须是 backend。照 migrate_dev.py 的做法。
BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.chdir(BACKEND)

# 每条迁移新增的 ui_* 表在这里点名；扩到 0019+ 时加一行即可。
EXPECT: dict[str, list[str]] = {"0018": ["ui_case", "ui_element", "ui_module"]}


def main(rev: str) -> int:
    if rev not in EXPECT:
        print(f"FAIL: 脚本没有 {rev} 的期望表清单（EXPECT 加一行）")
        return 2
    expected = EXPECT[rev]
    base = os.environ.get(
        "TP_DB_URL", "mysql+asyncmy://root:pojienimasiquanjia@192.168.1.5:3306/testpilot?charset=utf8mb4"
    )
    hostport = base.split("@")[1].split("/")[0]
    host, _, port = hostport.partition(":")
    user, _, pw = base.split("@")[0].split("//")[1].partition(":")
    schema = "testpilot_downchk"
    # 不能用 str(urlsplit(...))：3.9 起它把密码显示成 ***，拼出来的 URL 连不上（真实踩过）
    head, _, tail = base.partition("/testpilot?")
    sync_url = (head + "/" + schema + "?" + tail).replace("+asyncmy", "+pymysql")
    assert schema in sync_url and "***" not in sync_url

    def admin_conn() -> pymysql.connections.Connection:
        return pymysql.connect(host=host, port=int(port or 3306), user=user, password=pw, autocommit=True)

    ad = admin_conn()
    with ad.cursor() as c:
        c.execute(f"DROP DATABASE IF EXISTS `{schema}`")
        c.execute(f"CREATE DATABASE `{schema}` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci")
    ad.close()

    conn = pymysql.connect(host=host, port=int(port or 3306), user=user, password=pw,
                           database=schema, autocommit=True)

    def ui_tables() -> list[str]:
        with conn.cursor() as c:
            c.execute("SELECT table_name FROM information_schema.tables "
                      "WHERE table_schema=%s AND table_name LIKE 'ui_%%'", (schema,))
            return sorted(r[0] for r in c.fetchall())

    def version() -> list[str]:
        with conn.cursor() as c:
            try:
                c.execute("SELECT version_num FROM alembic_version")
                return [r[0] for r in c.fetchall()]
            except pymysql.err.ProgrammingError:
                return ["<alembic_version 不存在>"]

    cfg = Config("alembic.ini")
    cfg.set_main_option("script_location", "migrations")
    cfg.set_main_option("sqlalchemy.url", sync_url)

    fails: list[str] = []
    try:
        command.upgrade(cfg, "head")
        got = ui_tables()
        print(f"1) upgrade head  → 版本 {version()}，ui 表 {got}")
        if got != expected:
            fails.append(f"upgrade 后 ui 表不齐：{got}（期望 {expected}）")

        command.downgrade(cfg, "-1")
        got = ui_tables()
        print(f"2) downgrade -1  → 版本 {version()}，ui 表 {got}")
        if got:
            fails.append(f"down 没删干净：{got}")

        command.upgrade(cfg, "head")
        got = ui_tables()
        print(f"3) 再 upgrade    → 版本 {version()}，ui 表 {got}")
        if got != expected:
            fails.append(f"down 之后升不回来（不可重放）：{got}")
    finally:
        conn.close()
        ad = admin_conn()
        with ad.cursor() as c:
            c.execute(f"DROP DATABASE IF EXISTS `{schema}`")
        ad.close()
        print(f"临时库已删：{schema}")

    if fails:
        for f in fails:
            print("FAIL:", f)
        return 1
    print(f"OK: {rev} 的 up/down/up 真能跑（表真消失、真回来）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "0018"))
