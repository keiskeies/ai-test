"""D74 场景导出备份（§11.4.8 批量条 [导出]）：勾选/全量场景 → 只读快照 JSON。

形状照抄接口域 api_export（export_services.py:205）：同一套权限口径
（ensure_project_access + ctx.require，POST 但 perm 以 :read 结尾）、同一条查询围栏
（project_id + visible_clause + status != recycled）、同一个缺 id 口径（带 ids 时逐条
校验，缺失/已回收/不可见 → 整批 404 fail-fast，**绝不静默跳过后少导几条**）、
同一个出参形状（数据 + exported + notes 人话如实报）。

**D274 起可回灌**：`scenario_import`（import_services.py）吃本文件产出的 JSON，把快照
导成**新场景**（id 重新生成、校验重新现算、模块/环境不在目标项目则清空、重名自动加
「 (导入)」后缀）。因此「导出能被导入吃回」在这里成立；但它是「复制成新资产」，不是
恢复旧 id 的备份——旧报告/计划关联不会指到新行，导入回包的 notes 明说这一点。
文件里的 `validation` 字段仍是保存期同一口径的 graph.validate() 现算结果（空列表 =
合法图），导入侧**不信任**这份结论、会重新验一遍。

跨模块引用（场景步骤 ref → api/ui/adb 资产）怎么表达：**原样 id 指针**。
step_graph 逐字导出，refs 数组点名每个引用步骤（step_key/kind/ref）。不做跨域解析
（不查 api_case_resolve 等）：那些服务要求**目标域**的读权限，接进来会把「scenario:read
能导出」变成「还须有 api:case:read / ui / adb 读权限」的权限交集，且逐条解析是 N+1——
api_export 也没做同类解析，照抄它就不发明。导入侧同样不解析，只在 notes 里说明
「目标项目不存在这些资产时执行会失败」。

未覆盖场景如实报：
① 导入不沿用 scenario_id（新资产而非恢复备份，见上）；
② env_id/module_id 是平台内部 id，换项目/换平台后指向不存在，导入侧会清空并点名；
③ 全量（ids 缺省）= 项目内全部非回收**且对调用者可见**的场景——回收站里的东西
   与私有不可见场景永远不进气泡（与 api_export 同围栏）。
"""
from __future__ import annotations

import base64
import io
import json
import zipfile
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.scenario import schemas
from app.modules.scenario.graph import iter_nodes, validate
from app.modules.scenario.models import Scenario
from app.shared.tags import split_tags
from app.shared.visibility import visible_clause

# graph.REF_KINDS 同款列举（那边是 frozenset，导入它反而牵大依赖面——三元素照抄常量，
# 词表改动由 tests/test_d364_subject_vocab_parity.py 的 S3/S4 腿钉住集合相等）。
_REF_KINDS = ("api_case", "ui_case", "adb_case")


def _refs_of(graph: dict) -> list[dict[str, str]]:
    """跨域引用点名：[(step_key, kind, ref)]——引用怎么导出就在这一个函数里说清。"""
    out: list[dict[str, str]] = []
    for node, _parent, _depth in iter_nodes(graph):
        kind = str(node.get("kind") or "")
        ref = str(node.get("ref") or "")
        if kind in _REF_KINDS and ref:
            out.append({"step_key": str(node.get("key") or ""), "kind": kind, "ref": ref})
    return out


def _entry(s: Scenario) -> dict[str, Any]:
    """一条场景 → 只读快照。字段全部映射 Scenario 真实列（名与 ScenarioCreateIn 对齐，
    多出的 scenario_id/validation/refs 是溯源与可验证性，不是第二套配置）。"""
    return {
        "scenario_id": s.id,
        "name": s.name,
        "priority": s.priority,
        # D284：标签随快照往返（形状 = ScenarioCreateIn.tags 数组）
        "tags": split_tags(s.tags),
        "module_id": s.module_id,
        # 0133：基础信息与执行配置随备份往返（旧文件缺键 → 默认值，零变化）。
        "description": s.description,
        "headers": dict(s.headers or {}),
        "share_cookie": bool(s.share_cookie),
        "env_group_id": s.env_group_id,
        "step_graph": s.step_graph,
        "variables": dict(s.variables or {}),
        "var_types": dict(s.var_types or {}),
        "fail_fast": bool(s.fail_fast),
        "max_runtime_ms": s.max_runtime_ms,
        "common_assertions": list(s.common_assertions or []),
        # D392：CSV 数据集随快照往返（形状 = ScenarioCreateIn.tree_dataset）；NULL＝无数据集。
        "tree_dataset": s.tree_dataset,
        "env_id": s.env_id,
        "project_public": s.project_public,
        # 保存期唯一口径的 T4 validate（空 = 合法图）：对**列原值**判定——非 dict 的图
        # validate 自会报 bad_version（对 {} 兜底判定会把「列被外力破坏」洗成「缺 nodes」）。
        # 老场景可能带历史坏图，scenario_get 用同一函数暴露 live issues，导出保持一致。
        "validation": validate(s.step_graph),
        "refs": _refs_of(s.step_graph if isinstance(s.step_graph, dict) else {}),
    }


@service(
    perm="scenario:read", effect="read", name="scenario_export",
    description="导出备份（D74，§11.4.8 批量条）：勾选/全量场景 → 快照 JSON"
                "（step_graph 逐字 + 保存期同口径 validate 判定 + 引用原样 id 指针；"
                "读类动作故 perm 以 :read 结尾；D274 起可用 /scenario-import 回灌成新场景，"
                "但 id 会重新生成，不是恢复备份）",
    http={"method": "POST", "path": "/scenario-export", "tags": ["scenario"], "status": 200},
    tool=False,
)
async def scenario_export(payload: schemas.ScenarioExportIn, ctx) -> schemas.ScenarioExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    # 围栏三件套逐字照抄 api_export（export_services.py:219）：项目归属 + 可见性 + 非回收。
    # 不可见/回收站场景在这一步就被 SQL 挡掉，泄不进 rows，也就泄不进导出结果。
    stmt = select(Scenario).where(
        Scenario.project_id == payload.project_id,
        visible_clause(Scenario, ctx),
        Scenario.status != "recycled",
    )
    if payload.scenario_ids is not None:
        if len(set(payload.scenario_ids)) != len(payload.scenario_ids):
            raise ApiError("validation_failed", "scenario_ids 含重复 id", 422)
        stmt = stmt.where(Scenario.id.in_(payload.scenario_ids))
    rows = (await ctx.db.execute(stmt.order_by(Scenario.id))).scalars().all()
    if payload.scenario_ids is not None:
        # api_export 的既有口径（export_services.py:229）：整批 404 fail-fast，不是跳过+报告。
        # 「勾了 3 条只回来 2 条还 200」会把半份备份当成全份带走，宁可整批重来。
        missing = sorted(set(payload.scenario_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "场景不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"scenario_ids": missing})
    entries = [_entry(r) for r in rows]
    notes: list[str] = []
    for e in entries:
        # 逐条点名（照 api_export 的「草稿接口未导出（如实报）」分支的点名式 notes）
        if e["validation"]:
            notes.append("「" + e["name"] + "」的图有 " + str(len(e["validation"]))
                         + " 个校验问题（明细见该条 validation），照常导出（如实报）")
        if e["refs"]:
            notes.append("「" + e["name"] + "」含 " + str(len(e["refs"]))
                         + " 个跨域引用步骤（api_case/ui_case/adb_case，明细见该条 refs）："
                           "ref 是原样 id 指针，未做跨域解析（如实报）")
    if entries:
        notes.append("本导出是场景快照：可在场景列表用「导入」回灌成本项目的新场景"
                     "（id 会重新生成，旧报告/计划关联不会指到新行；module_id/env_id 在目标"
                     "项目不存在时清空；跨域引用保留 id 指针）")
    return schemas.ScenarioExportOut(scenarios=entries, exported=len(entries), notes=notes)



@service(
    perm="scenario:read", effect="read", name="scenario_jmx_export",
    description="场景 JMX 导出（P1⑥）：勾选/全量场景 → JMeter JMX 文本（只导 HTTP 主干："
                "http_direct→HTTPSampler、容器/控制流→控制器、sleep→定时器、assert→断言；"
                "其余 kind JMX 无对应元件，逐条点名降级）；读类动作故 perm 以 :read 结尾",
    http={"method": "POST", "path": "/scenario-jmx-export", "tags": ["scenario"], "status": 200},
    tool=False,
)
async def scenario_jmx_export(payload: schemas.ScenarioJmxExportIn, ctx) -> schemas.ScenarioJmxExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    # 围栏三件套逐字照抄 scenario_export（export_services.py:102）：项目归属 + 可见性 + 非回收。
    stmt = select(Scenario).where(
        Scenario.project_id == payload.project_id,
        visible_clause(Scenario, ctx),
        Scenario.status != "recycled",
    )
    if payload.scenario_ids is not None:
        if len(set(payload.scenario_ids)) != len(payload.scenario_ids):
            raise ApiError("validation_failed", "scenario_ids 含重复 id", 422)
        stmt = stmt.where(Scenario.id.in_(payload.scenario_ids))
    rows = (await ctx.db.execute(stmt.order_by(Scenario.id))).scalars().all()
    if payload.scenario_ids is not None:
        missing = sorted(set(payload.scenario_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "场景不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"scenario_ids": missing})

    # 多场景合并进**一份** JMX：一个 TestPlan 下多个 ThreadGroup（每场景一个线程组）。
    # JMeter 的 jmeterTestPlan 只有一个根；场景间是并列线程组语义（各自独立跑）。
    from app.modules.scenario.jmx_export import build_scenario_threadgroup
    from app.shared import jmx as _jmx

    notes: list[str] = []
    root, _top_ht, tg_scope = _jmx.jmx_root("TestPilot 场景 JMX 导出")
    for r in rows:
        tg, tg_child, _stats = build_scenario_threadgroup(
            r.name, r.step_graph, dict(r.variables or {}), notes)
        tg_scope.append(tg)
        tg_scope.append(tg_child)
    jmx_text = _jmx.serialize(root)

    notes.append("本导出只含 HTTP 主干步骤；非 HTTP/资产引用/子场景/脚本等 kind 已逐条点名降级"
                 "（见上方 notes），JMX 无法表达它们")
    return schemas.ScenarioJmxExportOut(jmx=jmx_text, exported=len(rows), notes=notes)


@service(
    perm="scenario:read", effect="read", name="scenario_export_zip",
    description="场景打包导出 ZIP（D686，§11.4.8 批量条 [导出] 的 ZIP 形态）：勾选/全量场景"
                "→ 一个 .zip（每场景一份只读快照 JSON + refs.json 引用清单 + README.md）。"
                "读类动作故 perm 以 :read 结尾；只打包场景快照与引用 id 指针，**不打包被引用的"
                "接口/UI/ADB 资产**（跨域解析会把 scenario:read 变成权限交集，README 如实说明）",
    http={"method": "POST", "path": "/scenario-export-zip", "tags": ["scenario"], "status": 200},
    tool=False,
)
async def scenario_export_zip(payload: schemas.ScenarioExportZipIn, ctx) -> schemas.ScenarioExportZipOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    # 围栏三件套逐字照抄 scenario_export（export_services.py:102）：项目归属 + 可见性 + 非回收。
    stmt = select(Scenario).where(
        Scenario.project_id == payload.project_id,
        visible_clause(Scenario, ctx),
        Scenario.status != "recycled",
    )
    if payload.scenario_ids is not None:
        if len(set(payload.scenario_ids)) != len(payload.scenario_ids):
            raise ApiError("validation_failed", "scenario_ids 含重复 id", 422)
        stmt = stmt.where(Scenario.id.in_(payload.scenario_ids))
    rows = (await ctx.db.execute(stmt.order_by(Scenario.id))).scalars().all()
    if payload.scenario_ids is not None:
        # 同 scenario_export 的既有口径：整批 404 fail-fast，不静默少导几条。
        missing = sorted(set(payload.scenario_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "场景不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"scenario_ids": missing})

    entries = [_entry(r) for r in rows]
    # 引用清单：把所有场景的 refs 汇到一份 refs.json（原样 id 指针，不跨域解析）。
    all_refs: list[dict[str, str]] = []
    for e in entries:
        for ref in e["refs"]:
            all_refs.append({"scenario_id": e["scenario_id"], "scenario_name": e["name"], **ref})

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for e in entries:
            # 文件名安全化：场景名可能含路径分隔符/保留字符，zip 条目名只留安全字符。
            safe = _safe_name(e["name"]) + ".json"
            zf.writestr("scenarios/" + safe, json.dumps(e, ensure_ascii=False, indent=2))
        zf.writestr("refs.json", json.dumps(all_refs, ensure_ascii=False, indent=2))
        zf.writestr("README.md", _zip_readme(len(entries), all_refs))
    notes: list[str] = []
    notes.append("本 ZIP 只含场景快照 JSON 与引用 id 清单；被引用的接口/UI/ADB 资产**未打包**"
                 "（refs 是原样 id 指针，跨域解析会引入目标域读权限交集，如实说明）")
    if entries:
        notes.append("场景快照可在场景列表用「导入」回灌成本项目的新场景（id 重新生成，"
                     "旧报告/计划关联不指到新行；module_id/env_id 目标项目不存在时清空）")
    return schemas.ScenarioExportZipOut(
        filename="scenarios-" + datetime.now(UTC).strftime("%Y%m%d-%H%M%S") + ".zip",
        media_type="application/zip",
        content=base64.b64encode(buf.getvalue()).decode("ascii"),
        exported=len(entries), notes=notes,
)


def _safe_name(name: str) -> str:
    """场景名 → zip 条目可用的安全文件名：逐字符把保留字符/空白换成下划线，空则用 scene。

    不用原名直拼：场景名可能含路径分隔符与保留字符，进 zip 条目名会破坏包结构或落地炸路径。
    """
    # 码位：42=* 58=: 60=< 62=> 63=? 124=| 47=/ 92=反斜杠（Windows/zip 保留 + 路径分隔）
    bad = {42, 58, 60, 62, 63, 124, 47, 92}
    cleaned = "".join("_" if (ord(ch) in bad or ch.isspace()) else ch for ch in name)
    cleaned = cleaned.strip("._")
    return cleaned or "scene"


def _zip_readme(count: int, refs: list[dict[str, str]]) -> str:
    """ZIP 内 README：说清装了什么、没装什么、怎么回灌（诚实口径，对齐 export_services 头注）。"""
    lines = [
        "# TestPilot 场景导出包",
        "",
        "本包由场景列表「导出 ZIP」生成，含 " + str(count) + " 条场景的只读快照。",
        "",
        "## 内容",
        "- scenarios/*.json：每条场景一份快照（step_graph 逐字 + 保存期同口径 validate 判定 + refs）。",
        "- refs.json：所有场景的跨域引用清单（step_key/kind/ref，原样 id 指针）。",
        "",
        "## 未包含（如实说明）",
        "- 被引用的接口/UI/ADB 资产**未打包**：refs 只是 id 指针。跨域解析会要求目标域的读权限，",
        "  把「scenario:read 能导出」变成权限交集，故不解析（与 scenario_export 同一口径）。",
        "- 截图/制品等原始字节不在范围内。",
        "",
        "## 回灌",
        "场景快照可在场景列表用「导入」回灌成本项目的新场景：id 会重新生成、校验重新现算、",
        "module_id/env_id 在目标项目不存在时清空；这是「复制成新资产」，不是恢复旧 id 的备份。",
        "",
    ]
    if refs:
        lines.append("本次共 " + str(len(refs)) + " 个跨域引用步骤（明细见 refs.json）。")
    return chr(10).join(lines) + chr(10)


