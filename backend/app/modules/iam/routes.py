"""IAM HTTP 路由：auth / projects / members / roles。"""
from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.core.errors import Page
from app.modules.iam.deps import get_current_user
from app.modules.iam import project_services, schemas
from app.modules.iam.models import User

router = APIRouter(tags=["iam"])

Db = Annotated[AsyncSession, Depends(get_db)]
Cur = Annotated[User, Depends(get_current_user)]


@router.post("/auth/login", response_model=schemas.LoginOut)
async def login(payload: schemas.LoginIn, db: Db) -> schemas.LoginOut:
    from app.modules.iam import services

    return await services.login(db, payload)


@router.get("/auth/me", response_model=schemas.UserOut)
async def me(user: Cur) -> schemas.UserOut:
    return schemas.UserOut.model_validate(user)


@router.get("/roles")
async def roles(db: Db, user: Cur) -> dict[str, Any]:
    return {"items": [r.model_dump() for r in await project_services.list_roles(db)]}


@router.post("/projects", response_model=schemas.ProjectOut, status_code=201)
async def create_project(payload: schemas.ProjectIn, db: Db, user: Cur) -> schemas.ProjectOut:
    return await project_services.create_project(db, user, payload)


@router.get("/projects")
async def list_projects(db: Db, user: Cur, cursor: str | None = None, size: int = 20) -> dict[str, Any]:
    page = await project_services.list_projects(db, user, cursor=cursor, size=size)
    return {"items": [x.model_dump() for x in page.items], "next_cursor": page.next_cursor}


@router.get("/projects/{project_id}", response_model=schemas.ProjectOut)
async def get_project(project_id: str, db: Db, user: Cur) -> schemas.ProjectOut:
    return await project_services.get_project(db, user, project_id)


@router.patch("/projects/{project_id}", response_model=schemas.ProjectOut)
async def update_project(project_id: str, payload: schemas.ProjectUpdateIn, db: Db, user: Cur) -> schemas.ProjectOut:
    return await project_services.update_project(db, user, project_id, payload)


@router.get("/projects/{project_id}/members")
async def list_members(project_id: str, db: Db, user: Cur) -> dict[str, Any]:
    return {"items": [m.model_dump() for m in await project_services.list_members(db, user, project_id)]}


@router.put("/projects/{project_id}/members/{user_id}")
async def set_member(project_id: str, user_id: str, payload: schemas.MemberIn, db: Db, user: Cur) -> dict[str, Any]:
    return (await project_services.set_member(db, user, project_id, user_id, payload)).model_dump()


@router.delete("/projects/{project_id}/members/{user_id}")
async def remove_member(project_id: str, user_id: str, db: Db, user: Cur) -> dict[str, Any]:
    await project_services.remove_member(db, user, project_id, user_id)
    return {"ok": True}
