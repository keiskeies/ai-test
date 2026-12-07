"""测试夹具：远端 MySQL 测试库（ledger R1/R2）+ fakeredis。

pytest-asyncio 1.x 每用例独立事件循环 ⇒ 引擎按用例创建（NullPool），
建库与 alembic 迁移放同步夹具（pymysql），不跨循环持有连接。
"""
from __future__ import annotations

import os
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest
import pytest_asyncio

# 连接串**只**从进程环境或 backend/.env 读（口径见 app/shared/localenv.py）。
# 这里以前是 `os.environ.get("TP_DB_URL", "<内网库的真口令>")` —— 一套把真口令写进
# 公开仓库的默认值。`.env` 一直是 gitignore 的、`.env.example` 一直写 CHANGE_ME，
# 所以规矩本来就有，只有这几行默认值没执行它。
# **不给假默认值**是有意的：本机 3306 确实在听，但它的口令不是任何人能猜中的那个，
# 写个看着能连的默认值只会把「你没配」变成一屏 Access denied，比当场报错难查得多。
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.shared.localenv import require_env  # noqa: E402

_BASE = require_env("TP_DB_URL")
# 固定一枚测试库（业主 2026-12-03 裁定：「以后不要随便建这种库，就在一个固定库中测试」）。
# 旧口径是 `testpilot_t<HHMMSS>` 每会话新建、会话结束删掉——听起来干净，实际不是：
# 删库写在 session fixture 的 finalizer 里，Ctrl+C / 关终端 / 任务超时被杀都会跳过它。
# 20 天攒下 100 个库、6200+ 张表（占整台 MySQL 表数的 76%），innodb_file_per_table
# 让每个库都留下上百个 .ibd 文件，查一次 information_schema 都要好几秒。
# 现在会话开始先 DROP 再 CREATE：每次都是全新库，中断最多留同名的那一枚，下次直接覆盖。
# 只用时分秒命名还有个跨天撞名的隐患（实测尚未发生）：撞上时 CREATE IF NOT EXISTS
# 会静默复用旧库，那天的测试就建在别人的残留数据上。
_SCHEMA = os.environ.get("TP_TEST_SCHEMA", "testpilot_pytest")
_u = urlsplit(_BASE)
os.environ["TP_DB_URL"] = urlunsplit(_u._replace(path="/" + _SCHEMA))
os.environ.setdefault("TP_REDIS_URL", require_env("TP_REDIS_URL"))
os.environ.setdefault("TP_SECRET_KEY", "test-secret-key-0123456789abcdef")
os.environ.setdefault("TP_FERNET_KEY", "")
os.environ.setdefault("TP_ENV", "test")
os.environ.setdefault("TP_BOOTSTRAP_ACCOUNT", "admin")
# 测试专用口令：只给测试库（_SCHEMA，与 .env 里那枚 dev 库不同名）用，不是任何环境的凭据。
# 与业主机 admin 口令**刻意不同**，抄错也不会拿它去连真库（守卫见 test_no_hardcoded_credentials.py，
# 库名守卫见下面的 db_url fixture）。
ADMIN_PASSWORD = "Test@LocalOnly"
os.environ.setdefault("TP_BOOTSTRAP_PASSWORD", ADMIN_PASSWORD)
# 默认 inline（R72）：pytest 没有 Celery worker，默认 celery 会让每条 enqueue 测试 503。
# setdefault 不覆盖显式声明——想跑 celery 端到端的测试（T24）自己 setenv/monkeypatch。
# inline 不是假执行：跑的是与 worker 同一份 run_graph（R42），差别只在谁起协程。
os.environ.setdefault("TP_EXEC_MODE", "inline")


def _sync_url(url: str) -> str:
    return url.replace("+asyncmy", "+pymysql")


@pytest.fixture(scope="session")
def db_url() -> str:
    """建全新测试库 + alembic upgrade head；会话结束删库。"""
    import pymysql
    from alembic import command
    from alembic.config import Config

    url = os.environ["TP_DB_URL"]
    u = urlsplit(url)
    schema = u.path.lstrip("/")
    # 现在建库是 DROP + CREATE（不是 IF NOT EXISTS），删错库的代价从「留个垃圾」变成「没了一个库」，
    # 所以先把范围钉死：只准动 testpilot_ 前缀，且绝不能等于 .env 里那枚 dev 库。
    dev_schema = urlsplit(_BASE).path.lstrip("/")
    if not schema.startswith("testpilot_") or schema == dev_schema:
        raise RuntimeError(
            f"TP_TEST_SCHEMA={schema!r} 不像测试库（要 testpilot_ 前缀，且不等于 dev 库 {dev_schema!r}）；"
            "本 fixture 会 DROP DATABASE，拒绝拿它当目标。"
        )
    conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username, password=u.password, autocommit=True)
    with conn.cursor() as cur:
        # 先收编上一场挂掉的会话留下的连接，再 DROP（带超时保险丝）。
        # 为什么必须有这一段（2026-12-07 实测）：某用例断言失败会漏下一条还开着事务的
        # 连接（如测试里自建的 AsyncSession 没走到 close），它握着本库表的共享元数据锁；
        # 而全局 lock_wait_timeout 是 31536000 秒（一年），DROP 会**无声等一年**——
        # 当晚全量跑就是这样在 85% 处挂死 6 小时、连 FAILURES 段都没打出来。
        # KILL 范围：只杀 db==本 schema 的连接（此刻本 fixture 还没重建过库，
        # 能挂在这个库上的只会是上一场同 schema 运行的残留），绝不碰别的库。
        cur.execute("SELECT id FROM information_schema.processlist WHERE db = %s", (schema,))
        stale = [row[0] for row in cur.fetchall()]
        for pid_ in stale:
            cur.execute("KILL %s", (pid_,))
        cur.execute("DROP DATABASE IF EXISTS " + chr(96) + schema + chr(96))
        cur.execute(
            "CREATE DATABASE " + chr(96) + schema + chr(96) +
            " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
        )
    conn.close()

    cfg = Config("alembic.ini")
    cfg.set_main_option("script_location", "migrations")
    cfg.set_main_option("sqlalchemy.url", _sync_url(url))
    command.upgrade(cfg, "head")
    yield url
    conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username, password=u.password, autocommit=True)
    with conn.cursor() as cur:
        # 会话收尾同款守卫（理由见 setup 段）：漏关的连接握着元数据锁时，
        # 一年默认的 lock_wait_timeout 会把 DROP 挂成无声的无限等。
        cur.execute("SELECT id FROM information_schema.processlist WHERE db = %s", (schema,))
        for pid_ in (row[0] for row in cur.fetchall()):
            cur.execute("KILL %s", (pid_,))
        cur.execute("SET SESSION lock_wait_timeout = 30")  # 保险丝：仍被挡就响亮报错，不无声挂死
        cur.execute("DROP DATABASE IF EXISTS " + chr(96) + schema + chr(96))
    conn.close()


@pytest.fixture(scope="session")
def sync_url(db_url: str) -> str:
    return _sync_url(db_url)


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture(autouse=True)
def _adb_probe_cache_reset():
    """每用例拨空 ADB 主机探活的 TTL 缓存（D410 `adb_probe`，90s）。

    为什么必须是 autouse 而不是各测试自己调：假 adb 对 `version` 回 platform-tools
    35.0.2（pt_gte_30=True）、对 `mdns check` 默认回 rc≠0（mdns_ok=False），两枚读数
    都是**确定值** ⇒ 按 adb_probe 的口径会被缓存 90s。同一次 pytest 会话里前一条腿
    探到的读数会供后一条腿使用，于是「把 mdns 设成可用再建 wireless_mdns 档案」这条腿
    可能拿到上一条腿的 mdns_ok=False，红得跟本腿的 setup 毫无关系。
    这类红只在用例顺序变了才出现，是全量 ① 里最难查的一种假象。
    导入放在函数体内：不碰 adb 的测试不必为了这条清理而加载 execution 包。
    """
    from app.modules.execution import adb_probe

    adb_probe.reset_cache()
    yield
    adb_probe.reset_cache()


@pytest.fixture(autouse=True)
def _adb_server_endpoint_unset():
    """每用例把 adb server 端点钉回「未配置」（`adb_server_host=""` / `port=0`），用完还原。

    为什么必须是 autouse：这两项是 D409-b 的配置项，运维口径下**开发机就该配**
    （`.env` 里写 `TP_ADB_SERVER_HOST/PORT` 给平台一枚专属 server 端口，躲 IDE 互踢）。
    而 `get_settings()` 是 lru_cache 单例、按 pydantic-settings 的口径会读 `backend/.env`
    ⇒ 谁按运维手册配了这两行，全仓所有「未配置时一个端点参数都不发」的 argv 断言
    就集体变红（2026-12-08 实测：`.tmp/repro_cliverbs.log` 里同族 3 条红，红的是**别人的机器配了什么**，
    不是被测代码有没有回归；那一轮全量在 52% 处手工作废，没跑到汇总，所以不写全量条数）。
    各夹具自己 save/restore 挡不住这种红：它们还原的是
    「进夹具前 .env 给的值」，而那份本来就不该是测试的输入。
    要测「配了端点」的形状，用例自己设（`test_adb_cli_verbs` 的 `-P 5038` 阳性对照、
    `test_d401_platform_status` 的回显腿都这么做），本夹具只保证**起点**是代码声明的默认值。
    与 `_adb_probe_cache_reset` 同一族：都是把「跨用例串台的机器状态」按用例拨回确定值。
    """
    from app.core.config import get_settings

    s = get_settings()
    saved = (s.adb_server_host, s.adb_server_port)
    s.adb_server_host, s.adb_server_port = "", 0
    try:
        yield
    finally:
        s.adb_server_host, s.adb_server_port = saved


@pytest_asyncio.fixture()
async def engine(db_url: str):
    """每用例独立引擎（NullPool），避免跨事件循环复用连接。"""
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    eng = create_async_engine(db_url, poolclass=NullPool)
    yield eng
    await eng.dispose()


@pytest_asyncio.fixture()
async def conn(engine):
    """每用例独占连接 + TRUNCATE 全表（干净起点）。

    ⚠ 收尾必须把本用例的连接**强制收掉**（2026-12-07）：用例里自建的会话（如
    `test_runner._run` 的 `s2`）在断言失败时走不到 `close()`，那条连接带着没提交的事务
    活着，握着本库表的共享元数据锁；下一个用例这里 TRUNCATE 要的是**排他**元数据锁，
    于是当场挂死——全局 `lock_wait_timeout` 是 31536000 秒（一年），实测整场全量跑
    在 85% 处无声停了 6 小时，连 FAILURES 段都没打出来（一个红变成全场无解）。
    这里在 TRUNCATE 前给本连接设 30s 的 MDL 保险丝，并在收尾时 KILL 掉仍绑在本库上的
    残留连接，让「用例漏关」退化成一个**响亮的红**，而不是整场的静默僵死。
    """
    from sqlalchemy import text

    async with engine.connect() as c:
        await c.execute(text("SET SESSION lock_wait_timeout = 30"))
        await c.execute(text("SET FOREIGN_KEY_CHECKS=0"))
        res = await c.execute(
            text("SELECT table_name FROM information_schema.tables "
                 "WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'")
        )
        for (tbl,) in res.fetchall():
            await c.execute(text("TRUNCATE TABLE " + chr(96) + tbl + chr(96)))
        await c.execute(text("SET FOREIGN_KEY_CHECKS=1"))
        await c.commit()
        yield c
        await _reap_schema_connections(c)


async def _reap_schema_connections(c) -> None:
    """KILL 掉仍连着本测试库的其它连接（用例漏关的会话）。

    只杀 `db == 本库` 的：本库是 conftest 刚建的私有测试库，能挂上来的只有本进程的
    残留；不碰 dev 库、不碰别人的库。KILL 不掉也不抛——收尾的尽力而为，真凶（漏关）
    会在下一个用例的 TRUNCATE 保险丝处响亮报错。
    """
    from sqlalchemy import text

    try:
        db = (await c.execute(text("SELECT DATABASE()"))).scalar_one()
        ids = [r[0] for r in (await c.execute(text(
            "SELECT id FROM information_schema.processlist "
            "WHERE db = :db AND id <> CONNECTION_ID()"), {"db": db})).all()]
        for pid_ in ids:
            await c.execute(text("KILL :pid"), {"pid": pid_})
    except Exception:  # noqa: BLE001 - 收尾清理失败不该盖住测试本身的红
        pass


@pytest_asyncio.fixture()
async def session(conn) -> AsyncIterator:
    """绑定在已 TRUNCATE 的连接上的 AsyncSession。"""
    from sqlalchemy.ext.asyncio import AsyncSession

    s = AsyncSession(bind=conn, expire_on_commit=False, autoflush=False)
    yield s
    await s.rollback()


@pytest_asyncio.fixture()
async def app(session):
    """应用实例，get_db 覆盖到测试会话。"""
    from app.core.db import get_db
    from app.main import create_app

    a = create_app()

    async def _override():
        yield session

    a.dependency_overrides[get_db] = _override
    yield a


@pytest_asyncio.fixture()
async def client(app):
    from httpx import ASGITransport, AsyncClient

    async with AsyncClient(transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://t") as c2:
        yield c2


@pytest_asyncio.fixture()
async def make_user(session):
    """造用户工具：make_user("a1", admin=False) -> (User, headers)。"""
    from app.core.security import create_access_token, hash_password
    from app.modules.iam.models import User

    async def _make(account: str, *, admin: bool = False, name: str | None = None, password: str = "Passw0rd!"):
        u = User(account=account, name=name or account, password_hash=hash_password(password),
                 is_system_admin=admin, status="active")
        session.add(u)
        await session.commit()
        return u, {"Authorization": "Bearer " + create_access_token(u.id)}

    return _make
