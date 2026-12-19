"""报表构建器 @service（0096 / 计划 5.1–5.3，G09）：定义 CRUD + 取数 + 导出 + 历史快照。

口径唯一真源在 `datasets.py`（本文件只按目录 key 取数，用户字符串不碰 SQL）；
schemas 在 `report_def_schemas.py`。权限两层照同目录 `services.py`（§140.1）：
进门位统一 `analysis:read` / 写位 `analysis:update`（**零新增权限位**，R158/D337 免同步），
内容位按数据集逐段 `match_perm`（缺位时读端点降级 200+note；**生成/导出类动作直接 403**——
静默降级会产出一张「空得像没数据」的快照/导出，那是拿缺权限冒充空集，比 403 更坏）。

快照（5.3）与定义分家的落点：`report_snapshot.payload` 存**算好的值 + 生成时刻 +
当时的定义副本 + 口径版本号**，读取路径零重算——源数据改、定义改，历史都不动。
`definition_alive` 在读时现查（定义删了历史仍可打开，UI 据此标注）。
"""
from __future__ import annotations

import csv
import io
from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.analysis import report_def_schemas as rd_schemas
from app.modules.analysis.datasets import (
    CALIBER_VERSION,
    DATASETS,
    CatalogError,
    _filter_predicates,
    compute_report,
    dataset_meta,
    resolve_dims,
    resolve_measures,
)
from app.modules.analysis.models import ReportDefinition, ReportSnapshot
from app.modules.analysis.services import _iso
from app.modules.defect.services import _csv_safe
from app.shared.daywindow import window_start_utc, window_until_naive

DEFAULT_DAYS = 30


def _bad_request(msg: str) -> ApiError:
    return ApiError("invalid_param", msg, 422)


def _split_days(filters: list) -> tuple[int, list]:
    """把时间窗条目 {"field":"time","op":"days","value":N} 从 filters 里摘出来。

    时间窗放进 filters 而不是定义的新列：0096 没有 days 列，也不许加列（纪律）；
    时间窗本来就是一条筛选（时间字段上的窗口谓词），形状自洽。
    """
    days = DEFAULT_DAYS
    rest: list = []
    for f in filters or []:
        if isinstance(f, dict) and f.get("field") == "time" and f.get("op") == "days":
            try:
                v = int(f.get("value"))
            except (TypeError, ValueError):
                raise _bad_request("时间窗天数不是整数") from None
            if not 1 <= v <= 366:
                raise _bad_request("时间窗天数须在 1..366")
            days = v
        else:
            rest.append(f)
    return days, rest


def _validate_config(dataset: str, dimensions: list, measures: list, filters: list) -> None:
    """创建/更新时就把轴配置喂给目录校验——坏配置存进去 = 每次打开都红，不如存时红。"""
    ds = DATASETS.get(dataset)
    if ds is None:
        raise _bad_request("未知数据集：" + str(dataset))
    _days, rest = _split_days(list(filters or []))  # 时间窗条目不是白名单筛选字段，先摘出
    try:
        resolve_dims(ds, dimensions or [])
        resolve_measures(ds, measures or [])
        # 校验筛选字段（不取数）：走 compute 同一构造函数，白名单只有一份
        _filter_predicates(ds, rest)
    except CatalogError as e:
        raise _bad_request(str(e)) from None


def _def_out(r: ReportDefinition, uid: str | None) -> rd_schemas.ReportDefinitionItem:
    return rd_schemas.ReportDefinitionItem(
        id=r.id, project_id=r.project_id, name=r.name, description=r.description,
        dataset=r.dataset, dimensions=list(r.dimensions or []), measures=list(r.measures or []),
        chart_type=r.chart_type, filters=list(r.filters or []),
        owner_id=r.owner_id, created_by=r.created_by,
        created_at=_iso(r.created_at), updated_at=_iso(r.updated_at),
        is_mine=(r.owner_id == uid),
    )


async def _get_def(db, project_id: str, definition_id: str) -> ReportDefinition:
    row = (await db.execute(
        select(ReportDefinition).where(
            ReportDefinition.id == definition_id,
            ReportDefinition.project_id == project_id,
        )
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "报表定义不存在", 404, {"definition_id": definition_id})
    return row


# ═══════════ 目录（AxisConfig 的选项来源）═══════════════
@service(
    perm="analysis:read", effect="read", name="analysis_report_catalog",
    description="报表域口径目录（G09 真相源）：每个数据集的维度/指标/筛选白名单 + "
                "分子/分母/空值语义/cancelled 归属（人话），前端轴配置器与口径条的数据源。",
    http={"method": "GET", "path": "/analysis/report-catalog", "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_catalog(payload: rd_schemas.ReportCatalogIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    return rd_schemas.CatalogDatasetOut(
        datasets=[dataset_meta(d) for d in DATASETS.values()],
        caliber_version=CALIBER_VERSION,
    )


# ═══════════ 定义 CRUD ═══════════════
@service(
    perm="analysis:read", effect="read", name="analysis_report_definition_list",
    description="报表定义列表（G09）：tab=mine（我做的）/all（全部）。存的是查询意图，不是数据。",
    http={"method": "GET", "path": "/analysis/report-definitions", "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_definition_list(payload: rd_schemas.ReportDefinitionListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    stmt = select(ReportDefinition).where(ReportDefinition.project_id == payload.project_id)
    if payload.tab == "mine":
        stmt = stmt.where(ReportDefinition.owner_id == ctx.user_id)
    rows = (await ctx.db.execute(
        stmt.order_by(ReportDefinition.created_at.desc(), ReportDefinition.id.desc())
    )).scalars().all()
    return rd_schemas.ReportDefinitionListOut(
        items=[_def_out(r, ctx.user_id) for r in rows])


@service(
    perm="analysis:update", effect="write", name="analysis_report_definition_create",
    description="新建报表定义（G09）：dataset/dimensions/measures/filters 先过口径目录校验再落库。"
                "owner_id=创建人；平台级（scope=platform）一期不开放，见交付报告诚实清单。",
    http={"method": "POST", "path": "/analysis/report-definitions", "tags": ["analysis"], "status": 201},
    resident=False, tool=False,
)
async def analysis_report_definition_create(payload: rd_schemas.ReportDefinitionIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    _validate_config(payload.dataset, payload.dimensions, payload.measures, payload.filters)
    row = ReportDefinition(
        project_id=payload.project_id, scope="project",
        name=payload.name, description=payload.description,
        dataset=payload.dataset, dimensions=payload.dimensions, measures=payload.measures,
        chart_type=payload.chart_type, filters=payload.filters,
        owner_id=ctx.user_id, created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(row)
    await ctx.db.commit()
    await ctx.db.refresh(row)
    return _def_out(row, ctx.user_id)


@service(
    perm="analysis:update", effect="write", name="analysis_report_definition_update",
    description="改报表定义（G09）：owner 本人或系统管理员；改定义不回写任何历史快照。",
    http={"method": "PATCH", "path": "/analysis/report-definitions/{definition_id}",
          "tags": ["analysis"]},
    resident=False, tool=False,
)
async def analysis_report_definition_update(payload: rd_schemas.ReportDefinitionUpdateIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    if row.owner_id != ctx.user_id and not ctx.is_system_admin:
        raise ApiError("forbidden", "只有报表所有者或管理员能改这份定义", 403)
    new_dataset = payload.dataset or row.dataset
    new_dims = payload.dimensions if payload.dimensions is not None else list(row.dimensions or [])
    new_measures = payload.measures if payload.measures is not None else list(row.measures or [])
    new_filters = payload.filters if payload.filters is not None else list(row.filters or [])
    _validate_config(new_dataset, new_dims, new_measures, new_filters)
    if payload.name is not None:
        row.name = payload.name
    if payload.description is not None:
        row.description = payload.description
    row.dataset = new_dataset
    row.dimensions = new_dims
    row.measures = new_measures
    row.filters = new_filters
    if payload.chart_type is not None:
        row.chart_type = payload.chart_type
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    await ctx.db.refresh(row)
    return _def_out(row, ctx.user_id)


@service(
    perm="analysis:update", effect="destructive", name="analysis_report_definition_delete",
    description="删报表定义（G09，幂等报错式）：只删定义行；**不级联删历史快照**"
                "（definition_id 可空无级联——证据链不因删配置而断，模型 docstring 钉死）。",
    http={"method": "POST", "path": "/analysis/report-definitions/{definition_id}/delete",
          "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_definition_delete(payload: rd_schemas.ReportDefinitionDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    if row.owner_id != ctx.user_id and not ctx.is_system_admin:
        raise ApiError("forbidden", "只有报表所有者或管理员能删这份定义", 403)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return rd_schemas.ReportDefinitionListOut(items=[])


@service(
    perm="analysis:update", effect="write", name="analysis_report_definition_duplicate",
    description="复制报表定义（缺口 P2「报表复制」）：拷一份查询/展示配置为新定义，"
                "副本名缺省「原名称 副本」（撞名自动加序号）；**不拷历史快照**"
                "（快照绑定原 definition_id，证据链不随复制复制——与 delete 不级联快照同口径）。",
    http={"method": "POST", "path": "/analysis/report-definitions/{definition_id}/duplicate",
          "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_definition_duplicate(
        payload: rd_schemas.ReportDefinitionDuplicateIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    # 副本名两条路：调用方显式给名 → 尊重原样（仅在撞名时加序号，不擅自改字）；
    # 缺省 → 「原名称 副本」起，撞名加序号。上限 200 与列宽一致，超长截断不抛错
    # （复制是低风险动作，不该因为名字长就拒绝）。
    given = (payload.name or "").strip()
    explicit = given != ""
    base = given if explicit else row.name
    new_name = await _unique_copy_name(ctx.db, payload.project_id, base, explicit=explicit)
    copy = ReportDefinition(
        project_id=row.project_id, scope=row.scope,
        name=new_name, description=row.description,
        dataset=row.dataset, dimensions=list(row.dimensions or []),
        measures=list(row.measures or []), chart_type=row.chart_type,
        filters=list(row.filters or []),
        owner_id=ctx.user_id, created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(copy)
    await ctx.db.commit()
    await ctx.db.refresh(copy)
    return _def_out(copy, ctx.user_id)


async def _unique_copy_name(db, project_id: str, base: str, *, explicit: bool) -> str:
    """副本名去重。explicit=True（调用方给名）：尊重原样，撞名才加「 副本2/3…」；
    explicit=False（缺省）：从「base 副本」起，撞名加序号。上限 200（列宽）。"""
    def _clip(s: str) -> str:
        return s[:200]

    async def _exists(name: str) -> bool:
        return (await db.execute(
            select(ReportDefinition.id).where(
                ReportDefinition.project_id == project_id,
                ReportDefinition.name == name)
        )).first() is not None

    if explicit:
        # 调用方给的名：能用就用，撞名才加序号（不擅自把字改掉）。
        if not await _exists(_clip(base)):
            return _clip(base)
        n = 2
        while n < 1000:
            cand = _clip(f"{base} 副本{n}")
            if not await _exists(cand):
                return cand
            n += 1
        return _clip(f"{base} 副本{n}")

    # 缺省：「base 副本」起。
    first = _clip(base + " 副本")
    if not await _exists(first):
        return first
    n = 2
    while n < 1000:
        cand = _clip(f"{base} 副本{n}")
        if not await _exists(cand):
            return cand
        n += 1
    # 1000 个序号内必有一空位（同项目同名定义不会堆到一千份），这里只是防御性兜底。
    return _clip(f"{base} 副本{n}")


# ═══════════ 取数 /data + 预览 ═══════════════
async def _compute_for(ctx, *, dataset: str, dimensions: list,
                       measures: list, filters: list, days: int, project_id: str) -> dict:
    now = datetime.now(UTC)
    try:
        return await compute_report(
            ctx.db, dataset_key=dataset, project_id=project_id,
            dimensions=dimensions, measures=measures, filters=filters,
            since_utc=window_start_utc(now, days), until_utc=window_until_naive(now),
        )
    except CatalogError as e:
        # 定义里存着目录已不认识的轴（口径目录演化后的旧定义）→ 422 说清是哪条轴，
        # 不是 500：这是配置错，不是服务坏。
        raise _bad_request(str(e)) from None


def _rows_out(data: dict) -> list[rd_schemas.ReportDataRow]:
    return [rd_schemas.ReportDataRow(key=r["key"], label=r["label"], values=r["values"])
            for r in data["rows"]]


@service(
    perm="analysis:read", effect="read", name="analysis_report_definition_data",
    description="按存档定义取数（G09）：定义 = 查询意图，实时重查；缺内容权限位时降级为"
                "空 rows + note（200 不 403，一块图不拖垮整页，D343 同形）。",
    http={"method": "GET", "path": "/analysis/report-definitions/{definition_id}/data",
          "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_definition_data(payload: rd_schemas.ReportDataIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    ds = DATASETS.get(row.dataset)
    if ds is None:
        raise _bad_request("定义引用了目录里不存在的数据集：" + row.dataset)
    days, rest = _split_days(list(row.filters or []))
    if payload.days is not None:
        days = payload.days
    out = rd_schemas.ReportDataOut(project_id=payload.project_id, definition_id=row.id,
                                   dataset=row.dataset, days=days)
    if not match_perm(ctx.perms, ds.content_perm):
        out.note = "缺 " + ds.content_perm + "，该报表未出数（非 0）"
        return out
    data = await _compute_for(ctx, dataset=row.dataset, dimensions=list(row.dimensions or []),
                              measures=list(row.measures or []), filters=rest,
                              days=days, project_id=payload.project_id)
    out.x_field = data["x_field"]
    out.x_granularity = data["x_granularity"]
    out.measures = data["measures"]
    out.rows = _rows_out(data)
    out.scanned = data["scanned"]
    out.caliber_version = data["caliber_version"]
    return out


@service(
    perm="analysis:read", effect="read", name="analysis_report_preview",
    description="构建器实时预览（还没保存的定义）：轴配置即查询意图，读动作 POST"
                "（defect_export 同形，不影响 READONLY glob）。缺内容位同样降级。",
    http={"method": "POST", "path": "/analysis/report-definitions/preview", "tags": ["analysis"]},
    resident=False, tool=False,
)
async def analysis_report_preview(payload: rd_schemas.ReportPreviewIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    ds = DATASETS.get(payload.dataset)
    if ds is None:
        raise _bad_request("未知数据集：" + payload.dataset)
    out = rd_schemas.ReportDataOut(project_id=payload.project_id, dataset=payload.dataset,
                                   days=payload.days)
    if not match_perm(ctx.perms, ds.content_perm):
        out.note = "缺 " + ds.content_perm + "，该报表未出数（非 0）"
        return out
    data = await _compute_for(ctx, dataset=payload.dataset, dimensions=payload.dimensions,
                              measures=payload.measures, filters=payload.filters,
                              days=payload.days, project_id=payload.project_id)
    out.x_field = data["x_field"]
    out.x_granularity = data["x_granularity"]
    out.measures = data["measures"]
    out.rows = _rows_out(data)
    out.scanned = data["scanned"]
    out.caliber_version = data["caliber_version"]
    return out


# ═══════════ 导出 CSV ═══════════
@service(
    perm="analysis:read", effect="read", name="analysis_report_export",
    description="报表导出 CSV（G09）：按存档定义或当前预览配置取数；公式注入转义、BOM 前缀"
                "（defect_export 同形）。行上限是响应体护栏（默认 5000，未实测渲染压力），"
                "超出截断并在 notes 如实报数。缺内容位 403——静默降级会导出「空得像没数据」。",
    http={"method": "POST", "path": "/analysis/report-definitions/export", "tags": ["analysis"]},
    resident=False, tool=False,
)
async def analysis_report_export(payload: rd_schemas.ReportExportIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    if payload.definition_id:
        row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
        dataset, dimensions = row.dataset, list(row.dimensions or [])
        measures, filters = list(row.measures or []), list(row.filters or [])
        name = row.name
    else:
        dataset, dimensions, measures, filters = payload.dataset, payload.dimensions, payload.measures, payload.filters
        name = "report"
    ds = DATASETS.get(dataset)
    if ds is None:
        raise _bad_request("未知数据集：" + str(dataset))
    if not match_perm(ctx.perms, ds.content_perm):
        raise ApiError("forbidden", "缺 " + ds.content_perm + "，无法导出该数据集", 403)
    days, rest = _split_days(filters)
    data = await _compute_for(ctx, dataset=dataset, dimensions=dimensions, measures=measures,
                              filters=rest, days=payload.days or days,
                              project_id=payload.project_id)
    notes: list[str] = []
    rows = data["rows"]
    if len(rows) > payload.max_rows:
        notes.append("导出行数超过上限 " + str(payload.max_rows) + "，截断导出前 "
                     + str(payload.max_rows) + " 行（共 " + str(len(rows)) + " 行，按图表顺序）")
        rows = rows[:payload.max_rows]
    # 口径进 CSV 的 notes 段（分子/分母/空值/cancelled 逐指标一条）：聚合中间量
    # （分子/分母计数）不进 rows 出参、也就不进表体——口径上屏的义务由前端口径条与
    # 这里的 notes 共同承担，两边用同一份 measure_meta 措辞，不会分叉。
    for m in data["measures"]:
        notes.append("「" + m["label"] + "」口径——分子：" + m["numerator_label"] +
                     "；分母：" + m["denominator_label"] + "；空值：" + m["null_semantics"] +
                     (("；cancelled：" + m["cancelled_note"]) if m["cancelled_note"] else ""))
    return _export_csv(name, data, rows, notes)


def _safe_filename(name: str) -> str:
    """报表名进文件名：路径分隔符/控制符/引号一律滤掉（用户可控串直接拼 filename 是注入面）。"""
    cleaned = "".join(ch for ch in name if ch.isalnum() or ch in "-_" or ord(ch) > 127)[:60]
    return cleaned or "report"


def _export_csv(name: str, data: dict, rows: list, notes: list[str]) -> rd_schemas.ReportExportOut:
    buf = io.StringIO()
    writer = csv.writer(buf)
    mspecs = data["measures"]
    x_label = "时间" if data["x_field"] == "time" else (data["x_field"] or "合计")
    header: list[str] = [x_label]
    for m in mspecs:
        header.append(m["label"])
    writer.writerow(header)
    for r in rows:
        line: list[object] = [r["label"]]
        for m in mspecs:
            v = r["values"].get(m["key"])
            if v is None:
                line.append("未采集")       # 空值语义上屏：null ≠ 0（「—」的 CSV 形态）
            elif m["kind"] == "rate":
                line.append(format(float(v) * 100, ".2f") + "%")
            else:
                line.append(v)
        writer.writerow([_csv_safe(c) for c in line])
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return rd_schemas.ReportExportOut(filename=_safe_filename(name) + "-" + stamp + ".csv",
                                      content="\ufeff" + buf.getvalue(),
                                      exported=len(rows), notes=notes)


# ═══════════ 历史快照（5.3）：账本与定义分家 ═══════════
async def _snap_alive(db, definition_id: str | None) -> bool:
    if definition_id is None:
        return False
    return (await db.execute(
        select(ReportDefinition.id).where(ReportDefinition.id == definition_id)
    )).first() is not None


def _snap_item(s: ReportSnapshot, alive: bool) -> rd_schemas.SnapshotItem:
    payload = s.payload or {}
    return rd_schemas.SnapshotItem(
        id=s.id, project_id=s.project_id, definition_id=s.definition_id, name=s.name,
        created_by=s.created_by, created_at=_iso(s.created_at),
        caliber_version=str(payload.get("caliber_version") or ""),
        definition_alive=alive)


@service(
    perm="analysis:update", effect="write", name="analysis_report_snapshot_create",
    description="生成历史快照（G09 5.3）：把当前定义的**计算结果 + 生成时刻 + 当时的定义副本 + "
                "口径版本**整包冻结进 report_snapshot.payload——此后源数据改、定义改都不回写。"
                "缺内容位 403（静默降级会冻结一张空快照）。",
    http={"method": "POST", "path": "/analysis/report-history", "tags": ["analysis"], "status": 201},
    resident=False, tool=False,
)
async def analysis_report_snapshot_create(payload: rd_schemas.SnapshotCreateIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_def(ctx.db, payload.project_id, payload.definition_id)
    ds = DATASETS.get(row.dataset)
    if ds is None:
        raise _bad_request("定义引用了目录里不存在的数据集：" + row.dataset)
    if not match_perm(ctx.perms, ds.content_perm):
        raise ApiError("forbidden", "缺 " + ds.content_perm + "，无法为该数据集生成快照", 403)
    days, rest = _split_days(list(row.filters or []))
    if payload.days is not None:
        days = payload.days
    data = await _compute_for(ctx, dataset=row.dataset, dimensions=list(row.dimensions or []),
                              measures=list(row.measures or []), filters=rest,
                              days=days, project_id=payload.project_id)
    now = datetime.now(UTC)
    # payload 自包含：definition 的**当时的**配置副本（不是引用）+ 渲染数据 + 口径版本。
    # 「快照不随源数据变化」的落点就在这里——重画快照只读这坨 JSON，永不回库重算。
    payload_json = {
        "generated_at": now.isoformat(),
        "caliber_version": data["caliber_version"],
        "definition": {
            "id": row.id, "name": row.name, "dataset": row.dataset,
            "dimensions": list(row.dimensions or []), "measures": list(row.measures or []),
            "chart_type": row.chart_type, "filters": list(row.filters or []), "days": days,
        },
        "data": {"x_field": data["x_field"], "x_granularity": data["x_granularity"],
                 "measures": data["measures"], "rows": data["rows"], "scanned": data["scanned"]},
    }
    snap = ReportSnapshot(
        project_id=payload.project_id, definition_id=row.id,
        name=row.name, payload=payload_json, created_by=ctx.user_id,
    )
    ctx.db.add(snap)
    await ctx.db.commit()
    await ctx.db.refresh(snap)
    return _snap_item(snap, True)


@service(
    perm="analysis:read", effect="read", name="analysis_report_snapshot_list",
    description="历史快照列表（G09 5.3）：按生成时间倒序；definition_alive=false 时前端标注"
                "「定义已删除，快照仍可读」。",
    http={"method": "GET", "path": "/analysis/report-history", "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_snapshot_list(payload: rd_schemas.SnapshotListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    stmt = select(ReportSnapshot).where(ReportSnapshot.project_id == payload.project_id)
    if payload.definition_id:
        stmt = stmt.where(ReportSnapshot.definition_id == payload.definition_id)
    rows = (await ctx.db.execute(
        stmt.order_by(ReportSnapshot.created_at.desc(), ReportSnapshot.id.desc())
    )).scalars().all()
    def_ids = {r.definition_id for r in rows if r.definition_id}
    alive_ids: set[str] = set()
    if def_ids:
        alive_ids = {r[0] for r in (await ctx.db.execute(
            select(ReportDefinition.id).where(ReportDefinition.id.in_(sorted(def_ids)))
        )).all()}
    return rd_schemas.SnapshotListOut(
        items=[_snap_item(s, s.definition_id in alive_ids if s.definition_id else False)
               for s in rows])


@service(
    perm="analysis:read", effect="read", name="analysis_report_snapshot_get",
    description="快照详情（G09 5.3）：整包 payload 原样出（渲染数据 + 生成时的定义副本），"
                "读取路径零重算——这是「快照不随源数据变化」的服务侧证明点。",
    http={"method": "GET", "path": "/analysis/report-history/{snapshot_id}", "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_snapshot_get(payload: rd_schemas.SnapshotGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    snap = await _get_snap(ctx.db, payload.project_id, payload.snapshot_id)
    return rd_schemas.SnapshotOut(
        id=snap.id, project_id=snap.project_id, definition_id=snap.definition_id,
        name=snap.name, payload=dict(snap.payload or {}),
        caliber_version=str((snap.payload or {}).get("caliber_version") or ""),
        definition_alive=await _snap_alive(ctx.db, snap.definition_id),
        created_by=snap.created_by, created_at=_iso(snap.created_at))


async def _get_snap(db, project_id: str, snapshot_id: str) -> ReportSnapshot:
    snap = (await db.execute(
        select(ReportSnapshot).where(
            ReportSnapshot.id == snapshot_id,
            ReportSnapshot.project_id == project_id,
        )
    )).scalar_one_or_none()
    if snap is None:
        raise ApiError("not_found", "历史快照不存在", 404, {"snapshot_id": snapshot_id})
    return snap


@service(
    perm="analysis:update", effect="destructive", name="analysis_report_snapshot_delete",
    description="删一份历史快照（G09 5.3）：生成人本人或系统管理员；只删这一份账，不碰定义。",
    http={"method": "POST", "path": "/analysis/report-history/{snapshot_id}/delete",
          "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_snapshot_delete(payload: rd_schemas.SnapshotDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    snap = await _get_snap(ctx.db, payload.project_id, payload.snapshot_id)
    if snap.created_by != ctx.user_id and not ctx.is_system_admin:
        raise ApiError("forbidden", "只有快照生成人或管理员能删这份快照", 403)
    await ctx.db.delete(snap)
    await ctx.db.commit()
    return rd_schemas.SnapshotListOut(items=[])


@service(
    perm="analysis:read", effect="read", name="analysis_report_snapshot_compare",
    description="两份快照对比（G09 5.3）：按行 key 对齐出差值；任一侧率值为 null → 差值 null"
                "（没测过 ≠ 测出 0，差值也不许假算）。两侧口径版本不同要在 UI 标注旧口径。",
    http={"method": "POST", "path": "/analysis/report-history/compare", "tags": ["analysis"]},
    resident=False, tool=False,
)
async def analysis_report_snapshot_compare(payload: rd_schemas.SnapshotCompareIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    left = await _get_snap(ctx.db, payload.project_id, payload.left_id)
    right = await _get_snap(ctx.db, payload.project_id, payload.right_id)

    async def _out(s: ReportSnapshot) -> rd_schemas.SnapshotOut:
        return rd_schemas.SnapshotOut(
            id=s.id, project_id=s.project_id, definition_id=s.definition_id, name=s.name,
            payload=dict(s.payload or {}),
            caliber_version=str((s.payload or {}).get("caliber_version") or ""),
            definition_alive=await _snap_alive(ctx.db, s.definition_id),
            created_by=s.created_by, created_at=_iso(s.created_at))

    l_out, r_out = await _out(left), await _out(right)
    notes: list[str] = []
    if l_out.caliber_version != r_out.caliber_version:
        notes.append("两份快照口径版本不同（" + (l_out.caliber_version or "?") + " vs "
                     + (r_out.caliber_version or "?") + "），差值只作参考，不是同尺对比")
    lv = {r["key"]: r["values"] for r in (left.payload.get("data") or {}).get("rows", [])}
    rv = {r["key"]: r["values"] for r in (right.payload.get("data") or {}).get("rows", [])}
    diff: dict[str, dict[str, float | None]] = {}
    for key in sorted(set(lv) | set(rv)):
        row_diff: dict[str, float | None] = {}
        keys_m = sorted(set(lv.get(key, {})) | set(rv.get(key, {})))
        for mk in keys_m:
            a, b = lv.get(key, {}).get(mk), rv.get(key, {}).get(mk)
            if isinstance(a, (int, float)) and isinstance(b, (int, float)):
                row_diff[mk] = float(b) - float(a)
            else:
                row_diff[mk] = None  # 任一侧缺测/未采集 → 差值 null，不假算
        diff[key] = row_diff
    if not diff:
        notes.append("两份快照都没有行数据，无差值可算")
    return rd_schemas.SnapshotCompareOut(left=l_out, right=r_out, diff=diff, notes=notes)

