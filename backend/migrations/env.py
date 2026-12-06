"""Alembic 环境：URL 优先配置项，其次 TP_ALEMBIC_URL，最后 app 配置（async 驱动换 pymysql）。"""
from __future__ import annotations

import importlib
import os
from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.core.db import Base

# 导入各模块 models 以便 autogenerate 感知（模块尚未建立时跳过）。
# 清单落后过两个批次：scenario（1B）与 search（1B 的读侧）一直没进来，autogenerate
# 对它们生成的 diff 是「这张表该删掉」——照现状补全，并把 1C 的 ui_test 加进来。
for _m in (
    "iam", "env", "api_test", "audit", "model_cfg", "agent", "scenario", "search", "ui_test", "adb_test",
    # 1E T0：schedule_task/kv_setting 与 notify_channel 进 autogenerate 感知清单——
    # 不进清单，autogenerate 对它们生成的 diff 就是「这张表该删掉」（清单落后两个批次的旧教训）。
    "schedule", "notify",
    # D293/D294/D295：性能测试 / 公共用例库 / 项目版本。不进清单，autogenerate 会把它们
    # 生成的 diff 变成「这些表该删掉」（上面的旧教训）。
    "performance", "publiccase", "versioning",
    # D343（审计 A2）：分析域存档表 analysis_report。composition 层模块，models 只有这一张表，
    # 不进清单 autogenerate 会对它生成「该删掉」的 diff。
    "analysis",
):
    try:
        importlib.import_module(f"app.modules.{_m}.models")
    except ImportError:
        pass

# D344（审计 A12 + B14）：对象变更时间线表 object_change 住 shared（基座层，defect/env 等
# 领域模块各调 record_change 一次，避免横向 import）。不进上面那份「模块 models」清单的话
# autogenerate 会对它生成「该删掉」的 diff——单独 import 一次让 Base.metadata 认识它。
importlib.import_module("app.shared.object_change")

config = context.config
if config.config_file_name is not None:
    # disable_existing_loggers 默认 True：alembic.ini 的 [loggers] 只列了
    # root/sqlalchemy/alembic，凡是不在这三份里的 logger——**包括全仓在用的 "testpilot"**——
    # 只要在本句执行前已经存在，就会被 `logger.disabled = True` **永久**静默。
    # 于是 tests/conftest.py 的 session 夹具里这句 upgrade 一跑完，之后任何 caplog /
    # handler 都收不到 testpilot 的日志：caplog.at_level 照样设 handler 级别、
    # logging.disable 照样是 20，但 isEnabledFor() 恒 False —— **断言全绿而 records 恒空**。
    # 只有「先 import 了 app.core.service / adb_test.heartbeat 这类建 logger 的模块，
    # 再碰 session 夹具」的测试才会中招，单独跑又全绿，所以必须在这里断掉根因。
    fileConfig(config.config_file_name, disable_existing_loggers=False)

url = config.get_main_option("sqlalchemy.url") or ""
if not url or url.startswith("driver://"):
    url = os.environ.get("TP_ALEMBIC_URL", "")
if not url:
    from app.core.config import get_settings

    url = get_settings().db_url.replace("+asyncmy", "+pymysql")
config.set_main_option("sqlalchemy.url", url)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(url=url, target_metadata=target_metadata, literal_binds=True,
                      dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}), prefix="sqlalchemy.", poolclass=pool.NullPool
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
