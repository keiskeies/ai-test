"""文件库上传/下载（D195）：multipart 与流式返回走不了注册表投影，住独立 router。

依赖由装配层注入（同 scenario SSE 的 R26 手法）：契约 1 不允许 filelib import iam 的
get_current_user。鉴权复用 `core.build_ctx`（含项目数据权限门），再 require 权限位。

D337：`file:file:create` 曾在树下不存在——上传住手写 router，`@service` 投影不到它，
于是自定义角色永远勾不到「上传」（内置模板靠 `*` 兜住，所以一直没人发现）。修法不是在
`upload_file` 里换一把树上有的钥匙：那会让「能改文件名」的人自动获得「能塞文件进仓库」，
是扩权。按 `agent/routes.py::_register_full_mode_perm` 的先例把这一位**注册**进注册表
（http=None + tool=False：无 HTTP 面、不进工具面，只吃 perm_point 入库 + 出权限树）。
"""
from __future__ import annotations

from typing import Any

import io
import zipfile

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.service import build_ctx
from app.modules.filelib.models import STATUS_NORMAL, FileBlob, FileEntry
from app.modules.filelib.services import (
    create_blob,
    create_uploaded_entry,
    create_version_entry,
    entry_detail,
)
from app.modules.filelib.storage import MAX_FILE_BYTES, open_path

# 上传位由本模块拥有（与 agent 域的 FULL_MODE_PERM 同法），常量在这、门在 upload_file 里。
FILE_CREATE_PERM = "file:file:create"


def _register_file_create_perm() -> None:
    from app.core.registry import REGISTRY, ToolSpec

    class _FileCreatePermIn(BaseModel):
        """占位输入模型：本注册只投影权限位，永不按此模型派发（http=None + tool=False）。"""

    async def _never_called(payload: BaseModel, ctx: Any) -> dict:  # pragma: no cover
        raise NotImplementedError("file:file:create 的注册只投影权限位，没有可执行体")

    REGISTRY.register(ToolSpec(
        name="filelib_create_perm", description="文件库上传位（注册即入库，无可执行体）",
        json_schema=_FileCreatePermIn.model_json_schema(), perm=FILE_CREATE_PERM, effect="read",
        handler=_never_called, model=_FileCreatePermIn, tool=False, resident=False, http=None,
    ))


_register_file_create_perm()



def build_file_router(*, get_db_dep: Any, get_user_dep: Any, user_model: Any) -> APIRouter:
    router = APIRouter(tags=["file"])

    @router.post("/files/upload")
    async def upload_file(
        project_id: str = Form(...),
        folder_id: str | None = Form(default=None),
        name: str | None = Form(default=None),
        description: str | None = Form(default=None),
        tags: str | None = Form(default=None),
        file_id: str | None = Form(default=None),
        file: UploadFile = File(...),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("file:file:create")
        data = bytearray()
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_FILE_BYTES:
                raise ApiError("file_too_large",
                               "文件超过 " + str(MAX_FILE_BYTES // (1024 * 1024)) + "MB 上限",
                               413, {"max_bytes": MAX_FILE_BYTES})
        if not data:
            raise ApiError("empty_file", "空文件不能上传", 422, {})
        if file_id:
            # D639 ⑥：显式「上传新版本」——同根插新条目（version+1），旧条目摘掉 is_latest。
            # 显式分支而不是「同名自动变版本」：同名 409 是既有契约（重名是用户错误），
            # 静默改语义会让「我以为传错了文件」变成「我的旧版本被顶掉了」。
            entry = await create_version_entry(
                db, project_id=project_id, file_id=file_id, data=bytes(data),
                filename=file.filename or "file", created_by=ctx.user_id)
        else:
            entry = await create_uploaded_entry(
                db, project_id=project_id, folder_id=folder_id or None, name=name or "",
                description=description, tags=[t for t in (tags or "").split(",") if t.strip()],
                data=bytes(data), filename=file.filename or "file", created_by=ctx.user_id)
        await db.commit()
        return await entry_detail(db, project_id, entry)

    @router.post("/files/blobs")
    async def upload_blob(
        project_id: str = Form(...),
        file: UploadFile = File(...),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        # 附件/富文本专用：只建 blob，不建仓库条目（对应 MS 的 local attachment）
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("file:attachment:create")
        data = bytearray()
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_FILE_BYTES:
                raise ApiError("file_too_large",
                               "文件超过 " + str(MAX_FILE_BYTES // (1024 * 1024)) + "MB 上限",
                               413, {"max_bytes": MAX_FILE_BYTES})
        if not data:
            raise ApiError("empty_file", "空文件不能上传", 422, {})
        blob = await create_blob(db, project_id=project_id, data=bytes(data),
                                 filename=file.filename or "file", created_by=ctx.user_id)
        await db.commit()
        return {"blob": {
            "id": blob.id, "sha256": blob.sha256, "size": blob.size, "mime": blob.mime,
            "original_name": blob.original_name,
        }}

    @router.get("/files/{blob_id}/content")
    async def file_content(
        blob_id: str,
        project_id: str = Query(...),
        disposition: str = Query(default="inline", pattern="^(inline|attachment)$"),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("file:file:read")
        blob = (await db.execute(select(FileBlob).where(
            FileBlob.id == blob_id, FileBlob.project_id == project_id))).scalar_one_or_none()
        if blob is None:
            raise ApiError("not_found", "文件内容不存在", 404, {"blob_id": blob_id})
        try:
            path = open_path(blob.storage_key)
        except FileNotFoundError as e:
            raise ApiError("file_missing", "文件内容在存储中缺失", 410, {"blob_id": blob_id}) from e
        return FileResponse(path, media_type=blob.mime, filename=blob.original_name,
                            content_disposition_type=disposition)

    @router.post("/files/download-zip")
    async def download_zip(
        payload: dict,
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        """批量打包下载（MS /file/metadata/download/zip，流式口按本仓分工住 routes）。"""
        project_id = str(payload.get("project_id") or "")
        file_ids = payload.get("file_ids") or []
        if not project_id or not isinstance(file_ids, list) or not file_ids:
            raise ApiError("validation_failed", "需要 project_id 与 file_ids", 422, {})
        if len(file_ids) > 200:
            raise ApiError("validation_failed", "一次最多打包 200 个文件", 422,
                           {"max": 200})
        ids = list(dict.fromkeys(str(i) for i in file_ids))
        if len(ids) != len(file_ids):
            raise ApiError("validation_failed", "file_ids 里有重复 id", 422, {})
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("file:file:read")
        rows = (await db.execute(select(FileEntry, FileBlob).join(
            FileBlob, FileBlob.id == FileEntry.blob_id).where(
            FileEntry.project_id == project_id,
            FileEntry.id.in_(ids),
            FileEntry.status == STATUS_NORMAL))).all()
        by_id = {e.id: (e, b) for e, b in rows}
        missing = [i for i in ids if i not in by_id]
        if missing:
            raise ApiError("not_found", "有文件不存在或不在正常态", 404,
                           {"missing": missing})
        buf = io.BytesIO()
        used: dict[str, int] = {}
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for i in ids:
                e, b = by_id[i]
                try:
                    path = open_path(b.storage_key)
                except FileNotFoundError as ex:
                    raise ApiError("file_missing", "文件内容在存储中缺失", 410,
                                   {"file_id": e.id}) from ex
                name = e.name
                if name in used:
                    used[name] += 1
                    stem = name.rsplit(".", 1)
                    name = (stem[0] + " (" + str(used[name]) + ")." + stem[1]
                            if len(stem) == 2 else name + " (" + str(used[name]) + ")")
                else:
                    used[e.name] = 0
                zf.write(path, arcname=name)
        return Response(content=buf.getvalue(), media_type="application/zip",
                        headers={"Content-Disposition": 'attachment; filename="files.zip"'})

    return router


__all__ = ["build_file_router"]
