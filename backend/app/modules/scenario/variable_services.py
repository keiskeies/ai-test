"""P1④ 场景变量导入导出（场景级，JSON；对齐 MS ScenarioVariable 的最小实现）。

对照审计：MS ScenarioVariable 是 {type,id,name,value,description,files,delimiter,
quotedData,encoding,startNumber,endNumber,increment,minNumber,maxNumber,enable} 一堆独立字段。
本仓不是那个形态：场景变量只有 variables(name→value) + var_types(name→类型串) 两列 dict，
类型特有配置（COUNTER 的 start:end:increment:format、RANDOM 的 min:max:format）是**打包进
value 字符串**的（shared/vars.py 的 pack/unpack），不是独立列。所以本文件的导出每项 =
{type,name,value,description}：type 取 var_types 映射大写 MS 词（缺省 CONSTANT）、value 原样
（打包串不拆——拆了要 re-pack、且与编辑器存储形态打架，原样导往返无损最诚实）、description
本仓无存储位如实空串（不省略键：省略会让导入端猜「是没这字段还是空」）。

三条不撒谎的口径（业主裁定 2026-12-17）：
1. 敏感值降级：键名命中敏感词表（token/secret/password/api_key/apikey/credential，与
   notify/senders.py、iam/auth_provider_services.py 同款词表——领域模块零横向 import，
   照抄常量不 import 它们）时，导出 value 成 "***" 占位，不导真值/密文。
2. CSV 不导：CSV 变量的值在 tree_dataset（整表 {columns,rows}，是「场景级数据驱动数据集」
   不是变量值），④ 只处理 CONSTANT/LIST/COUNTER/RANDOM 四类，别把整表塞进变量导出。
3. 导入敏感键不覆写：合并时若键命中敏感词表且场景里已存在，保留旧值（不把导出的 *** 或
   旧密文导进去）；新敏感键若值恰是 *** 占位也拒绝写入（*** 不是真值）。

导入作用域 = 单场景覆写（同 name 覆写、新 name 追加），不做项目级变量库（MS 是场景级变量
+ 环境全局变量两层，环境全局变量是 env 域的，不在场景域）。带 version 乐观锁（与 scenario_update
同款：不匹配 → 409 conflict + current_version）。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.scenario import schemas
from app.modules.scenario.models import STATUS_RECYCLED, Scenario
from app.shared.visibility import assert_row_visible

# 敏感词表：与 notify/senders.py、iam/auth_provider_services.py 同款（键名小写含任一片段即敏感）。
# 领域模块之间零横向 import（契约 1），所以照抄常量、不 import 那两个模块。
_SENSITIVE_SUBSTRINGS = ("token", "secret", "password", "api_key", "apikey", "credential")

# var_types 值层小写词 → 导出大写 MS 词（缺省 CONSTANT）。CSV 映到 "CSV" 但导出主循环跳过它。
_TYPE_TO_MS = {"list": "LIST", "counter": "COUNTER", "random": "RANDOM", "csv": "CSV"}
_MS_TO_TYPE = {"LIST": "list", "COUNTER": "counter", "RANDOM": "random", "CSV": "csv"}
_CONSTANT = "CONSTANT"

# 导出时敏感值的占位（导入端见到 *** 知道是降级位、不会当真值写回）。
_MASK = "***"


def _is_sensitive(key: str) -> bool:
    k = key.lower()
    return any(s in k for s in _SENSITIVE_SUBSTRINGS)


def _ms_type(var_types: dict[str, str] | None, name: str) -> str:  # noqa: ARG001
    """var_types 值层小写词 → 导出大写 MS 词。缺省/未知 = CONSTANT（值层没标类型就是常量）。"""
    raw = str((var_types or {}).get(name) or "").strip().lower()
    return _TYPE_TO_MS.get(raw, _CONSTANT)


async def _load(ctx, project_id: str, scenario_id: str) -> Scenario:
    """取场景（项目归属 + 非回收 + 行级可见性）。不可见/不存在/回收站统一 404 同文案。"""
    assert ctx.db is not None
    row = (await ctx.db.execute(select(Scenario).where(
        Scenario.id == scenario_id,
        Scenario.project_id == project_id,
        Scenario.status != STATUS_RECYCLED,
    ))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "场景不存在", 404, {"scenario_id": scenario_id})
    assert_row_visible(row, ctx, what="场景不存在")
    return row

@service(
    perm="scenario:read", effect="read", name="scenario_variable_export",
    description="导出场景变量（P1④，场景级 JSON）：变量数组 [{type,name,value,description}]，"
                "敏感值降级成 *** 占位，CSV 变量不导（值在数据集不在变量）；读类动作故 perm 以 :read 结尾",
    http={"method": "POST", "path": "/scenario-variable-export", "tags": ["scenario"], "status": 200},
    tool=False,
)
async def scenario_variable_export(
        payload: schemas.ScenarioVariableExportIn,
        ctx,
) -> schemas.ScenarioVariableExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    row = await _load(ctx, payload.project_id, payload.scenario_id)

    variables = dict(row.variables or {})
    var_types = dict(row.var_types or {})
    out: list[dict[str, Any]] = []
    masked = 0
    skipped_csv = 0
    for name, value in variables.items():
        mtype = _ms_type(var_types, name)
        if mtype == "CSV":
            # CSV 的值在 tree_dataset（整表），不在 variables——④ 不导（业主裁定）。
            skipped_csv += 1
            continue
        sval = str(value) if value is not None else ""
        if _is_sensitive(name):
            sval = _MASK  # 敏感值降级：不导真值/密文
            masked += 1
        out.append({"type": mtype, "name": name, "value": sval, "description": ""})

    notes: list[str] = []
    if masked:
        notes.append("其中 " + str(masked) + " 个敏感变量的值已降级成 ***（不导真值）")
    if skipped_csv:
        notes.append("其中 " + str(skipped_csv) + " 个 CSV 变量未导出（值在数据集 tree_dataset，不是变量值）")
    if not out:
        notes.append("这个场景没有可导出的变量（CONSTANT/LIST/COUNTER/RANDOM 四类）")
    return schemas.ScenarioVariableExportOut(variables=out, exported=len(out), notes=notes)

@service(
    perm="scenario:update", effect="write", name="scenario_variable_import",
    description="导入场景变量（P1④，场景级覆写）：把变量数组合并进当前场景（同 name 覆写、"
                "新 name 追加），敏感键已存在则保留旧值（不把 *** 或旧密文导进去）；带 version 乐观锁",
    http={"method": "POST", "path": "/scenario-variable-import", "tags": ["scenario"], "status": 200},
    tool=False,
)
async def scenario_variable_import(
        payload: schemas.ScenarioVariableImportIn,
        ctx,
) -> schemas.ScenarioVariableImportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    row = await _load(ctx, payload.project_id, payload.scenario_id)
    if row.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": row.version, "your_version": payload.version})

    # ① 逐项校验 + 归一：type 必须是四类之一（CSV 拒绝——值在数据集不在变量），
    #    name 非空且不重复，value 是字符串。有一条不合格整批 422、一条都不写（全有或全无）。
    bad: list[dict[str, Any]] = []
    normalized: list[tuple[str, str, str]] = []  # (name, value, type_lower 或 "" 表示常量)
    seen: set[str] = set()
    for i, item in enumerate(payload.variables):
        if not isinstance(item, dict):
            bad.append({"index": i, "reason": "条目不是对象"})
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            bad.append({"index": i, "reason": "name 为空"})
            continue
        if name in seen:
            bad.append({"index": i, "reason": "name 重复：" + name})
            continue
        seen.add(name)
        mtype = str(item.get("type") or _CONSTANT).strip().upper()
        if mtype == "CSV":
            bad.append({"index": i, "reason": "CSV 变量不在变量导入范围（值在数据集）"})
            continue
        if mtype != _CONSTANT and mtype not in _MS_TO_TYPE:
            bad.append({"index": i, "reason": "未知类型：" + mtype})
            continue
        raw_val = item.get("value")
        if raw_val is None:
            sval = ""
        elif not isinstance(raw_val, str):
            bad.append({"index": i, "reason": "value 不是字符串"})
            continue
        else:
            sval = raw_val
        normalized.append((name, sval, "" if mtype == _CONSTANT else _MS_TO_TYPE[mtype]))

    if bad:
        raise ApiError("validation_error",
                       "导入取消：" + str(len(bad)) + " 条变量不合法，未写入任何一条",
                       422, {"items": bad[:50]})

    # ② 合并：同 name 覆写、新 name 追加。敏感键已存在 → 保留旧值（不覆写）。
    cur_vars = dict(row.variables or {})
    cur_types = dict(row.var_types or {})
    merged = 0
    kept_sensitive: list[str] = []
    overwritten: list[str] = []
    added: list[str] = []
    for name, sval, tlow in normalized:
        is_sensitive = _is_sensitive(name)
        existed = name in cur_vars
        if is_sensitive and existed:
            # 敏感键已存在：保留旧值，不把导出文件里的 *** 或旧密文导进去。
            kept_sensitive.append(name)
            continue
        if is_sensitive and sval == _MASK:
            # 新敏感键但值是降级占位：拒绝写入（*** 不是真值，写进去就是假配置）。
            kept_sensitive.append(name)
            continue
        cur_vars[name] = sval
        if tlow:
            cur_types[name] = tlow
        else:
            # CONSTANT：从类型层摘掉（覆写旧的非 const 键时清掉类型；新键本来就没有）。
            cur_types.pop(name, None)
        merged += 1
        if existed:
            overwritten.append(name)
        else:
            added.append(name)

    assert ctx.db is not None
    row.variables = cur_vars
    row.var_types = cur_types or None
    row.version += 1
    row.updated_by = ctx.user_id
    await ctx.db.flush()

    notes: list[str] = []
    notes.append("合并 " + str(merged) + " 个变量：覆写 " + str(len(overwritten)) + " 个、新增 " + str(len(added)) + " 个")
    if kept_sensitive:
        notes.append("其中 " + str(len(kept_sensitive)) + " 个敏感键保留了旧值（未用导出文件里的值覆写）")
    return schemas.ScenarioVariableImportOut(
        updated={"id": row.id, "version": row.version,
                 "variables": dict(cur_vars), "var_types": dict(cur_types or {})},
        merged=merged, notes=notes)
