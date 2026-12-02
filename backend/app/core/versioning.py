"""项目版本的跨域读取口（D295）。

业务域不 import versioning 模块（import-linter 契约 1），只经这个 core helper 查
`project_version` 的默认版本：open + latest。没有版本行时返回 None——调用方保留
`version_id = None`，不伪造一个不存在的版本 id。
"""

from __future__ import annotations

from sqlalchemy import column, select, table
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError

PROJECT_VERSION = table(
    "project_version",
    column("id"),
    column("project_id"),
    column("name"),
    column("status"),
    column("latest"),
)


async def default_version_id(db: AsyncSession, project_id: str) -> str | None:
    row = (await db.execute(
        select(PROJECT_VERSION.c.id)
        .where(PROJECT_VERSION.c.project_id == project_id,
               PROJECT_VERSION.c.status == "open",
               PROJECT_VERSION.c.latest.is_(True))
        .limit(1)
    )).first()
    return str(row[0]) if row else None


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
