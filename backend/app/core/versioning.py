"""项目版本的跨域读取口（D295）。

业务域不 import versioning 模块（import-linter 契约 1），只经这个 core helper 查
`project_version` 的默认版本：open + latest。

默认版本在这里**建行**，不在各消费点建行（2026-12-13）：v1.0.0 原先只由读路径
（`versioning/services._ensure_default`，被 options/list 调）惰性建，而本模块只 SELECT。
于是「新建项目后直接建资产、中间没人打开过任何列表页」这条路上默认版本查不到，
资产带 `version_id = NULL` 落库；下一步用户打开列表，顶栏的默认版本恰好在那一刻被
options 建出来并应用为筛选条件，精确等值匹配不到 NULL 行 → 界面「共 0 条」。
**东西建出来了，用户看不见**，而 Pilot（Agent 工具）就是这条路的常客：它不会先开页面。
十二个创建点共用这一个出口，所以守卫写在这里是一条，写在十二个调用方是十二条。

查不到时也不是无条件建行：项目已有版本、但用户自己把它们关掉/取消了最新，那
「没有默认版本」就是事实，照旧返回 None（调用方保留 `version_id = None`，
界面画「—」），不伪造一个用户看不见的版本 id。

这条「不替用户挑默认」的边界**只作用于新建的资产**，业主 2026-12-13 定了口径：
它和迁移 `0103`（把历史 NULL 资产回填到本项目 open+latest）不矛盾 —— 回填是对
`0065` 当年「旧数据一律留 NULL」这笔债的收账，是对**过去**没人表过态的行做主；
这里挡的是**当下**用户明确关掉版本管理之后的新决定。代价要认：用户把唯一的
open+latest 版本关掉（一次 `PATCH /project-versions/{id}` 就够）之后，顶栏没有
默认可选，存量资产的版本号也筛不出来，得自己把版本重新启用才能看到 —— 那是用户
按下的开关，不是这里的缺陷。真要做得更软，是在顶栏给一条「本项目的版本都停用了」
的引导，不是在这里替他改成 open。
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import column, insert, select, table
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import new_id
from app.core.errors import ApiError

# 自动建的默认版本行：名字与说明由本模块持有，`versioning/services._ensure_default`
# 读同一份 —— 两条创建路径必须造出同一个东西，否则「这条自动行」按入口有不同的脸。
DEFAULT_VERSION_NAME = "v1.0.0"
DEFAULT_VERSION_DESCRIPTION = "系统默认版本"

PROJECT_VERSION = table(
    "project_version",
    column("id"),
    column("project_id"),
    column("name"),
    column("description"),
    column("status"),
    column("latest"),
    column("created_at"),
    column("updated_at"),
)

# 「启用版本管理」开关。默认启用 = 没有这行（`version_enable_get` 同口径），
# 所以这里只在**显式 enabled=false** 时拦建行。
PROJECT_VERSION_SETTING = table(
    "project_version_setting",
    column("project_id"),
    column("enabled"),
)


async def _find_default(db: AsyncSession, project_id: str) -> str | None:
    row = (await db.execute(
        select(PROJECT_VERSION.c.id)
        .where(PROJECT_VERSION.c.project_id == project_id,
               PROJECT_VERSION.c.status == "open",
               PROJECT_VERSION.c.latest.is_(True))
        .limit(1)
    )).first()
    return str(row[0]) if row else None


async def _ensure_default_row(db: AsyncSession, project_id: str) -> str:
    """项目一个版本都没有时建 v1.0.0，返回它的 id（并发输了就返回赢家的那一个）。

    裸 INSERT 而不是 ORM：契约 2 禁止 `app.core` 认识 `app.modules`，模型的
    `ProjectVersion` 在 versioning 模块里。代价是模型上的 Python 侧默认值（id、
    `created_at`/`updated_at`，`core/db.py` 里那些 `default=`）一个都不会生效，
    这几列 NOT NULL 且没有 server_default，必须在此显式给齐 —— 少一个就是一个 500。
    时间要写**naive UTC**：模型的 `UtcDateTime` 绑定时也是这么换算的，反射表上没有
    那个类型，不换算就等于把 `+00:00` 发给 DATETIME。
    """
    now = datetime.now(UTC).replace(tzinfo=None)
    vid = new_id()
    try:
        # 保存点：撞唯一键时只退这一条 INSERT。创建路径**不能** commit —— 那会把调用方
        # 同一事务里刚 add 的资产一起提交掉（读路径那版 `_ensure_default` 能靠 commit 兜，
        # 是因为它自己就是那条事务的唯一写者）。
        # 「回滚会不会把调用方 pending 的资产一起退掉」量过，不会：SQLAlchemy 把保存点当
        # 事务边界，begin_nested 入口先 flush 一次，而这次 flush 落在 SAVEPOINT **之前**
        # （echo 实测语句序 `INSERT peer → SAVEPOINT → INSERT dup → ROLLBACK TO SAVEPOINT`），
        # 所以别人的行在保存点之外。钉住这件事的是测试，不是这段注释：
        # tests/test_d295_project_versions.py::test_core_default_ensure_is_atomic_under_savepoint
        # —— 它同时放「已 flush」与「仍 pending」两种半成品，后者正是生产形状。
        async with db.begin_nested():
            await db.execute(insert(PROJECT_VERSION).values(
                id=vid, project_id=project_id,
                name=DEFAULT_VERSION_NAME, description=DEFAULT_VERSION_DESCRIPTION,
                status="open", latest=True, created_at=now, updated_at=now))
    except IntegrityError as exc:
        # 先认错误码再决定咽不咽：1062 = MySQL ER_DUP_ENTRY，就是撞了上面那把
        # uq_project_version_name，才轮到「问赢家」这条恢复路。别的完整性错误（外键、
        # 非空…）走到这里就是真故障，咽下去会把它伪装成「资产静默落 NULL」——
        # 正是本次要修的缺陷形状，所以直接 raise。（原先只靠「读不到赢家」间接判断：
        # 那条路只在赢家恰好读得到时才等价于错误码判断，不是同一件事。）
        if getattr(exc.orig, "args", (None,))[0] != 1062:
            raise
        # 冷启动竞态：两个并发创建都先 SELECT 到空，各自 INSERT v1.0.0，第二个撞
        # uq_project_version_name。这里必须用**当前读**（FOR UPDATE）问赢家是谁：
        # 同一事务的普通 SELECT 还站在 INSERT 之前的快照上（REPEATABLE READ），
        # 看不见对方刚提交的那一行 —— 少了 FOR UPDATE，竞态里就会返回一个没落库的 id。
        # 读法按**撞掉的那把键**来问（project_id + name），不按 created_at 取第一条：
        # 同时可能有别的版本行在飞（用户那侧也在建版本），「最早的一条」未必是赢家，
        # 返回它就等于把资产挂到别人的版本上。
        # 有意接受的上限：恰好两个输家同时走到这里，各持一份 dup-key 的 S 锁、又都要
        # 这把 X 锁 → 其中一个要等（innodb_lock_wait_timeout）或撞死锁，总之以异常收场
        # （一次响亮的 5xx，不是一条悄悄挂错版本的资产）。读路径那版没这个窗口：它靠
        # commit 划界。真要收掉就换 GET_LOCK 或 INSERT IGNORE + 一次当前读；今天不值。
        won = (await db.execute(
            select(PROJECT_VERSION.c.id)
            .where(PROJECT_VERSION.c.project_id == project_id,
                   PROJECT_VERSION.c.name == DEFAULT_VERSION_NAME)
            .limit(1)
            .with_for_update()
        )).first()
        if won is None:
            raise  # 理由见上：不是那条唯一键的错误，不许咽成 None
        return str(won[0])
    return vid


async def default_version_id(db: AsyncSession, project_id: str) -> str | None:
    """项目默认版本（open + latest）的 id；冷启动项目顺手把 v1.0.0 建出来。"""
    vid = await _find_default(db, project_id)
    if vid is not None:
        return vid
    # 开关关着的项目不建行：读路径（`version_options`）本来就是「先查开关、关了直接回空、
    # 连 _ensure_default 都不走」。创建路径要是绕过这个判断，就等于替用户把开关背后的
    # 事实改了 —— 关了版本管理还塞版本号，界面上画不出来、库里却有个版本行。
    off = (await db.execute(
        select(PROJECT_VERSION_SETTING.c.project_id)
        .where(PROJECT_VERSION_SETTING.c.project_id == project_id,
               PROJECT_VERSION_SETTING.c.enabled.is_(False))
        .limit(1)
    )).first()
    if off is not None:
        return None
    has_any = (await db.execute(
        select(PROJECT_VERSION.c.id)
        .where(PROJECT_VERSION.c.project_id == project_id)
        .limit(1)
    )).first()
    if has_any is not None:
        # 有版本、但没有 open+latest：这是用户自己关掉/取消最新的结果。
        # 不擅自挑一个当默认，也不新建一个 —— 那是往用户的决定里塞东西。
        return None
    return await _ensure_default_row(db, project_id)


async def assert_version(db: AsyncSession, project_id: str, version_id: str) -> None:
    """校验版本 id 真实存在且属于本项目（否则 422 unknown_version）。

    为什么非要挡：前端下拉只给真版本，但接口可以被直接调。脏 id 一旦落库，
    出参 `version_name` 永远是 None、界面上看起来「版本丢了」，而查它得翻库。
    在建/改这一道挡下来，代价是一条带主键的 SELECT。
    """
    row = (await db.execute(
        select(PROJECT_VERSION.c.id).where(
            PROJECT_VERSION.c.id == version_id,
            PROJECT_VERSION.c.project_id == project_id)
        .limit(1)
    )).first()
    if row is None:
        raise ApiError("unknown_version", "版本不存在或不属于本项目", 422,
                       {"version_id": version_id})


async def resolve_version_id(db: AsyncSession, project_id: str,
                             version_id: str | None) -> str | None:
    """创建路径用：给了就校验后采用，没给落到 open+latest 的默认版本。

    与 `assert_version` 的分工在「没给」这件事上：创建时没给 = 「用默认」；
    更新时显式传 null = 「解绑」（调用方自己走 assert_version，不再落默认）。
    """
    if version_id:
        await assert_version(db, project_id, version_id)
        return version_id
    return await default_version_id(db, project_id)


async def version_names(db: AsyncSession, project_id: str,
                        version_ids: set[str | None]) -> dict[str, str]:
    """批量 id→版本名（一页一次 IN 查，不逐行问）。

    查不到的 id（版本行已删）留在 dict 外 → 调用方画 `version_name=None`，不画假名字。
    """
    ids = sorted(i for i in version_ids if i)
    if not ids:
        return {}
    rows = (await db.execute(
        select(PROJECT_VERSION.c.id, PROJECT_VERSION.c.name).where(
            PROJECT_VERSION.c.project_id == project_id,
            PROJECT_VERSION.c.id.in_(ids))
    )).all()
    return {str(r[0]): str(r[1]) for r in rows}
