"""D327（审计 A8）：缺陷 Excel 模板下载 / 导入 / xlsx 导出（multipart 与文件流走独立 router）。

照 `functional/routes.py` 的 R26 手法：契约 1 禁止 defect import iam，鉴权依赖由装配层注入，
复用 `core.build_ctx`（含项目数据权限门）再 require 权限位。

为什么不并进 `services.py` 的 `@service` 面：multipart 上传与文件流响应塞不进 REGISTRY 的
「pydantic in / pydantic out」形状（同一个原因，filelib 与 functional 也是独立 router）。

写入口径：
- 模板与导出 = 只读（`defect:defect:read`）：能看缺陷的人就能拿模板、拿走自己看得见的行；
- 导入 = `defect:defect:create`，**全有或全无**：任何一行错 → 整批 422 带 Excel 行号，零落库；
  与 `defect_create` 同一把尺（状态必须在生效状态图里、处理人必须真存在、必填自定义字段齐）。
- 导入成功后发一条 CREATE 事件（D320 形状），**整批一条而不是每行一条**：批量导入 500 条
  却给全项目刷 500 条站内信，比不发更糟——通知被关掉比没有通知更糟。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import Response
from sqlalchemy import delete as sa_delete
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.registry import REGISTRY
from app.core.service import build_ctx, object_event
from app.modules.defect import exchange
from app.modules.defect import flow as defect_flow
from app.modules.defect.models import Defect, DefectCustomField
from app.modules.defect.schemas import MAX_TAG_LEN, MAX_TAGS
from app.modules.defect.services import (
    APP_USER,
    DEFECT_EVENT_CREATE,
    OBJECT_TYPE,
    _event_row,
    _load_custom_values,
    _split_tags,
    _user_names,
    _validate_custom,
)
from app.shared.custom_fields import dump_value

_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _resolve_template(ctx, project_id: str, template_id: str | None):
    """调 project_meta 的内部服务（REGISTRY 派发，不 import 领域模块 = 契约 1）。"""
    spec = REGISTRY.get("project_template_resolve")
    assert spec is not None, "project_meta 服务未注册（main._SERVICE_MODULES 漏了？）"
    return await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "bug", "template_id": template_id,
    }), ctx)


async def _next_num(ctx, project_id: str) -> int:
    spec = REGISTRY.get("project_num_next")
    assert spec is not None, "取号服务未注册（main._SERVICE_MODULES 漏了？）"
    out = await spec.handler(spec.model.model_validate({"project_id": project_id, "scene": "bug"}), ctx)
    return int(out.num)


async def _status_labels(db: AsyncSession, project_id: str) -> dict[str, str]:
    """(码 → 显示名)，取的就是 `defect_create` 校验状态用的同一份生效图（D267 可整份覆盖）。

    写死默认五态会让定制过状态图的项目「模板上填不了自己项目的状态」，然后在导入时撞 422——
    等于把校验推给用户去猜。
    """
    f = await defect_flow.load_flow(db, project_id)
    return {s.key: s.name for s in f.statuses}


async def _handler_lookup(db: AsyncSession) -> dict[str, str]:
    """(人在 Excel 里可能写的字 → user_id)：账号与姓名各登记一条。

    顺带解决「处理人存不存在」：这份映射由全量 app_user 现算，认不出 = 库里没这个人，
    所以导入路径不需要再查一遍 `_user_exists`（那会是一条永远真不了的分支）。

    姓名**不是**唯一键（`app_user.name` 无 unique 约束），所以重名的姓名整条不进映射、
    只留账号那条无歧义的路：宁可让人改 Excel 填账号，也不能把缺陷静默派给同名的另一个人。
    """
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.account, APP_USER.c.name))).all()
    by_name: dict[str, list[str]] = {}
    out: dict[str, str] = {}
    for r in rows:
        out[str(r.account)] = str(r.id)
        by_name.setdefault(str(r.name), []).append(str(r.id))
    for name, ids in by_name.items():
        if len(ids) == 1:
            out.setdefault(name, ids[0])
    return out


def _join_tags(tags: list[str]) -> str | None:
    """与 `services._join_tags` 同口径（去重保序、空 → None），外加 schemas 的上限。

    上限不在 exchange 层查：那层是不认识缺陷域常量的通用表格翻译，标签个数上限是缺陷的
    规则。在这里查才和 UI 建单那条路是同一把尺（两套口径的后果：导入能写 60 个、列表读 20 个）。
    """
    seen: list[str] = []
    for t in tags:
        v = str(t).strip()
        if not v:
            continue
        if len(v) > MAX_TAG_LEN:
            raise ApiError("import_invalid", f"单个标签最长 {MAX_TAG_LEN} 字符，收到：{v}", 422, {})
        if v not in seen:
            seen.append(v)
    if len(seen) > MAX_TAGS:
        raise ApiError("import_invalid", f"标签最多 {MAX_TAGS} 个，收到 {len(seen)} 个", 422, {})
    return ",".join(seen) if seen else None


async def _read_upload(file: UploadFile) -> bytes:
    data = bytearray()
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        data.extend(chunk)
        if len(data) > exchange.MAX_UPLOAD_BYTES:
            raise ApiError(
                "file_too_large", "导入文件不能超过 10MB", 413, {"max_bytes": exchange.MAX_UPLOAD_BYTES}
            )
    if not data:
        raise ApiError("empty_file", "空文件不能导入", 422, {})
    return bytes(data)


def _wanted_ids(ids: str | None, stmt):
    """ids 轴与 `functional/routes.py` 的导出同尺：空串报错、超 500 报错、按 id 收敛。"""
    if ids is None:
        return stmt
    wanted = [i.strip() for i in ids.split(",") if i.strip()]
    if not wanted:
        raise ApiError("empty_ids", "ids 为空", 422, {})
    if len(wanted) > 500:
        raise ApiError("too_many_ids", "一次最多导出 500 条", 422, {"limit": 500})
    return stmt.where(Defect.id.in_(wanted))


def build_defect_router(*, get_db_dep: Any, get_user_dep: Any, user_model: Any) -> APIRouter:
    router = APIRouter(tags=["defect"])

    @router.get("/defects/import-template")
    async def import_template(
        project_id: str = Query(...),
        template_id: str | None = Query(default=None),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("defect:defect:read")
        tpl = await _resolve_template(ctx, project_id, template_id)
        data = exchange.template_bytes(
            tpl.fields,
            status_labels=await _status_labels(db, project_id),
            severity_labels=exchange.SEVERITY_LABELS,
        )
        return Response(
            content=data,
            media_type=_XLSX,
            headers={"Content-Disposition": 'attachment; filename="defects-template.xlsx"'},
        )

    @router.post("/defects/import")
    async def import_defects(
        project_id: str = Form(...),
        template_id: str | None = Form(default=None),
        # 0126：update = 按「编号」匹配既有缺陷覆盖更新（不存在仍新建）；create = 保持原口径
        # （忽略编号、重新取号新建）。缺省 create 保证既有调用方/回环测试行为不变。
        mode: str = Form(default="create"),
        file: UploadFile = File(...),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("defect:defect:create")
        if mode not in ("create", "update"):
            raise ApiError("import_invalid", "mode 只支持 create/update", 422, {"mode": mode})
        tpl = await _resolve_template(ctx, project_id, template_id)
        data = await _read_upload(file)
        status_labels = await _status_labels(db, project_id)
        try:
            rows = exchange.parse_workbook(
                data,
                tpl.fields,
                status_labels=status_labels,
                handler_lookup=await _handler_lookup(db),
                severity_labels=exchange.SEVERITY_LABELS,
            )
        except exchange.ImportError_ as e:
            raise ApiError(
                "import_invalid", e.message, 422, {"errors": [{"row": e.row, "message": e.message}]}
            ) from e

        # 第二轮：缺陷域自己的规则（必填自定义字段齐、标签上限）。全有或全无 ⇒ 先攒齐
        # 所有行级错误再决定落不落库，半途抛会让已 add 的行留在 session 里。
        errors: list[dict[str, Any]] = []
        prepared: list[dict[str, Any]] = []
        for row in rows:
            try:
                values = _validate_custom(tpl.fields, row["custom"], require_all=True)
                tags = _join_tags(row["tags"])
            except ApiError as e:
                errors.append({"row": row["row"], "message": e.message})
                continue
            prepared.append({**row, "custom": values, "tags": tags})
        if errors:
            raise ApiError(
                "import_invalid",
                "导入校验未通过，共 " + str(len(errors)) + " 行有问题",
                422,
                {"errors": errors, "rows": len(rows)},
            )

        f = await defect_flow.load_flow(db, project_id)
        created: list[Defect] = []
        updated = 0
        # update 模式：先把本批「编号」命中的既有缺陷一次取齐（按项目 + num + 未回收）。
        wanted_nums = [r["num"] for r in prepared if r["num"] is not None] if mode == "update" else []
        existing_by_num: dict[int, Defect] = {}
        if wanted_nums:
            hit_rows = (await db.execute(
                select(Defect).where(
                    Defect.project_id == project_id,
                    Defect.recycled.is_(False),
                    Defect.num.in_(set(wanted_nums)),
                )
            )).scalars().all()
            existing_by_num = {r.num: r for r in hit_rows}
        for row in prepared:
            target = existing_by_num.get(row["num"]) if row["num"] is not None else None
            if target is not None:
                # 覆盖更新：标题必填；其余字段仅当 Excel 提供了值才覆盖（空 = 不抹掉现值），
                # 标签与自定义字段按本行覆盖（Excel 是本次事实源）。
                target.title = row["title"]
                if row["description"] is not None:
                    target.description = row["description"]
                if row.get("priority_given"):
                    target.priority = row["priority"]
                if row["severity"] is not None:
                    target.severity = row["severity"]
                if row["status"] is not None:
                    target.status = row["status"]
                if row["handle_user_id"] is not None:
                    target.handle_user_id = row["handle_user_id"]
                target.tags = row["tags"]
                target.updated_by = ctx.user_id
                await db.flush()
                await db.execute(
                    sa_delete(DefectCustomField).where(
                        DefectCustomField.defect_id == target.id))
                for fid, v in row["custom"].items():
                    db.add(DefectCustomField(defect_id=target.id, field_id=fid,
                                             project_id=project_id, value=dump_value(v)))
                updated += 1
                continue
            num = await _next_num(ctx, project_id)
            obj = Defect(
                project_id=project_id,
                num=num,
                template_id=tpl.template_id,
                title=row["title"],
                description=row["description"],
                # 状态留空 = 落起始态（与 defect_create 同口径）；非空已在解析层判过在图里
                status=row["status"] or f.start_key,
                priority=row["priority"],
                severity=row["severity"],
                handle_user_id=row["handle_user_id"],
                tags=row["tags"],
                recycled=False,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
            db.add(obj)
            await db.flush()
            for fid, v in row["custom"].items():
                db.add(DefectCustomField(defect_id=obj.id, field_id=fid,
                                         project_id=project_id, value=dump_value(v)))
            created.append(obj)
        await db.commit()
        if created:
            # commit 之后才发（缺陷已成立是通知的前提，不是侥幸躲过的竞态）；返回值不读，
            # 通知失败不改写「缺陷已建」这个事实（口径见 core.object_event）。
            await object_event(db, project_id=project_id, object_type=OBJECT_TYPE,
                               event=DEFECT_EVENT_CREATE, operator_id=ctx.user_id,
                               objects=[_event_row(r, status_name=f.name_of(r.status)) for r in created])
        if mode == "update":
            return {"created": len(created), "updated": updated, "rows": len(rows)}
        return {"created": len(created), "rows": len(rows)}

    @router.get("/defects/export-xlsx")
    async def export_xlsx(
        project_id: str = Query(...),
        template_id: str | None = Query(default=None),
        ids: str | None = Query(default=None, max_length=16000),
        db: AsyncSession = Depends(get_db_dep),
        user: user_model = Depends(get_user_dep),
    ):
        """xlsx 版导出（列头 = 模板列头 ⇒ 导出改完就能导回来）。

        与既有 `POST /defects/export`（CSV，`_EXPORT_COLUMNS` 那套列）并存而不是替换：CSV 那份
        已被前端与「导出列配置」数据面钉住，替换会让老链接换格式。这一份只服务
        「导出 → 改 → 导入」回环，所以列头必须是模板那一份。
        """
        ctx = await build_ctx(db, user, {"project_id": project_id}, entry="http")
        ctx.require("defect:defect:read")
        # 列头由「指定模板或默认模板」决定（与 functional 导出同口径）。不传 template_id 而
        # 缺陷用的是别的模板时，那一套自定义字段列不会出现——值不是被删，是这次导出没这一列，
        # 与 exchange 层「多模板字段不合并」的边界同一条。
        tpl = await _resolve_template(ctx, project_id, template_id)
        stmt = _wanted_ids(ids, select(Defect).where(Defect.project_id == project_id,
                                                  Defect.recycled.is_(False)))
        rows_db = (await db.execute(stmt.order_by(Defect.num))).scalars().all()
        names = await _user_names(db, {r.handle_user_id for r in rows_db})
        custom = await _load_custom_values(db, [r.id for r in rows_db])
        status_labels = await _status_labels(db, project_id)
        rows: list[list[Any]] = []
        for r in rows_db:
            vals = custom.get(r.id, {})
            rows.append([
                r.num, r.title, r.description or "", r.priority,
                # 词表列写中文标签，与模板/说明页一致（写码就是「导出能用、导入猜谜」）
                exchange.severity_to_label(r.severity), status_labels.get(r.status, r.status),
                names.get(r.handle_user_id or "", ""), ",".join(_split_tags(r.tags)),
                *[exchange.export_option_cell(f, vals.get(f.field_id)) for f in tpl.fields],
            ])
        return Response(
            content=exchange.export_bytes(rows, tpl.fields, status_labels=status_labels,
                                          severity_labels=exchange.SEVERITY_LABELS),
            media_type=_XLSX,
            headers={"Content-Disposition": 'attachment; filename="defects.xlsx"'},
        )

    return router


__all__ = ["build_defect_router"]
