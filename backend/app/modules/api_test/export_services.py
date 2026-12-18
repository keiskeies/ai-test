"""1E T5 导出备份：接口集 → OpenAPI3 文档（§7.1 request 的逆映射）+ 落库查询服务面。

选 OpenAPI3 而不是私有 JSON（计划原文）：导出文件必须能被 T4 的解析器原样吃回，
私有格式 = 自证无门。所以本文件与 importers._parse_openapi_like 严格互逆——
- servers[0].url = 从 request.url 剥掉接口路径得到的基址（多接口取多数派，同键拼回）；
- params/headers → parameters 的 query/header 项（example 原样带值，importers 逐字读回）；
- body 的 json/form/text → requestBody 经 **components/schemas + 一层本地 $ref** 携带
  example（正是 importers._expand 认的形状，components 段是往返的一部分而不是装饰）；
- timeout_ms / assertions 在 OpenAPI 没有落点，走 `x-tp-timeout-ms` / `x-tp-assertions`
  扩展携带，importers._openapi_op 有对应的读回（没有那一处镜像，深比对必红）。

**未覆盖场景如实报**：
① Postman 导出**不做**（蓝图只说「导出备份」未定格式；单格式+往返自证 > 两格式都没自证）；
② 没有 request 的草稿接口不进文档，note 里点名；
③ url 与展示路径不同构（url 不以路径结尾）的接口：基址前缀能对上就以 url 为准拆路径
  （url 无损、展示路径有偏差），对不上就按文档基址改写 url——两种都逐条进 notes；
④ form 体是无转义 k=v&k=v 串，值里含 & 拆不回去，该接口整体如实报、不硬编；
⑤ JSON 体导出按规范序列化（json.dumps ensure_ascii=False，与 importers 同形），
  原文与规范串不等时逐条报——语义不变，字节可能整理空白。
"""
from __future__ import annotations

import json
import re
from collections import Counter
from typing import Any

from lxml import etree
from pydantic import ValidationError
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.api_test import importers, schemas, test_data_generator
from app.modules.api_test.models import ApiDefinition
from app.shared import jmx
from app.shared.visibility import visible_clause

_PATH_PARAM_RE = re.compile(r"\{([^}/{}]+)\}")


def _canon(obj: Any) -> str:
    """与 importers 出口同一把尺：json.dumps(ensure_ascii=False)，往返字节才可能对得上。"""
    return json.dumps(obj, ensure_ascii=False)


def _split_base(url: str, path: str) -> str | None:
    """url 以接口路径结尾 → 剥出基址（importers 拼 url 时就是 base+path，逆运算即剥后缀）。

    基址不许带尾斜杠：servers[0].url 会被 `_openapi_base` rstrip('/')，带尾斜杠的基址
    拼回去差一个斜杠 = 静默有损，宁可不认（该条目走「接不进基址」的如实报分支）。
    """
    npath = importers.normalize_path(path)
    for suf in (path, npath):
        if suf.startswith("/") and url.endswith(suf):
            cand = url[: len(url) - len(suf)]
            if not cand.endswith("/"):
                return cand
    return None


def _form_pairs(content: str) -> list[tuple[str, str]] | None:
    """无转义 k=v&k=v 拆分（限制见模块头④）；值含 & 或键重复拆不回去 → None 如实报。"""
    pairs: list[tuple[str, str]] = []
    for seg in content.split("&"):
        if not seg:
            return None
        k, eq, v = seg.partition("=")
        if not eq or not k:
            return None
        pairs.append((k, v))
    if len({k for k, _ in pairs}) != len(pairs):  # 重复键：example 是对象，合并即有损
        return None
    return pairs


def _field_table_pairs(content: str) -> list[tuple[str, str]] | None:
    """form-data 正文（字段表）→ pairs；形状不认或键重复 → None 如实报。

    认三种写法，与执行核 `_multipart_fields` 同一套：pairs 列表 / JSON 对象 / k=v&k=v 串。
    这里不 import 执行核那个函数——它返回的是 httpx 的 `files` 形状（带 `(None, 值)` 包装），
    导出要的是裸 pairs，硬凑反而绕。
    """
    try:
        obj = json.loads(content)
    except json.JSONDecodeError:
        obj = None
    if isinstance(obj, dict):
        items: Any = list(obj.items())
    elif isinstance(obj, list):
        items = obj
    else:
        return _form_pairs(content)
    pairs: list[tuple[str, str]] = []
    for it in items:
        if not isinstance(it, (list, tuple)) or not it or not str(it[0]):
            return None
        pairs.append((str(it[0]), "" if len(it) < 2 else str(it[1])))
    if len({k for k, _ in pairs}) != len(pairs):
        return None
    return pairs


def _schema_key(method: str, path: str, used: set[str]) -> str:
    raw = re.sub(r"[^A-Za-z0-9.\-_]", "_", method + importers.normalize_path(path).replace("/", "_"))
    key, i = raw, 2
    while key in used:
        key, i = raw + "_" + str(i), i + 1
    used.add(key)
    return key


def _content_entry(body: dict[str, Any], skey: str, notes: list[str], where: str) -> tuple[str, dict[str, Any] | None]:
    """§7.1 body → (mime, components 里的 schema 条目) 三态：
    ("none", None)=无体不挂 requestBody；(mime, schema)=有体；("skip", None)=未导出（notes 已报）。"""
    btype = body.get("type", "none")
    raw = body.get("content")
    if not isinstance(raw, str):
        raw = None
    if btype == "json":
        if raw is None:
            return "application/json", {"title": skey, "type": "object"}
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            notes.append(f"{where}：json 体不是合法 JSON（不该发生），按 text 导出")
            return "text/plain", {"title": skey, "type": "string", "example": raw}
        if obj is None:
            notes.append(f"{where}：json 体是裸 null，components 的 example 表达不了 null，"
                         "往返后 body.content 将变为空（如实报）")
        elif _canon(obj) != raw:
            notes.append(f"{where}：json 体按规范序列化导出（语义不变，空白/键序可能整理）")
        return "application/json", {"title": skey, "example": obj}
    if btype == "form":
        if raw is None:
            return "application/x-www-form-urlencoded", {"title": skey, "type": "object"}
        if raw == "":
            return "application/x-www-form-urlencoded", {"title": skey, "example": {}}
        pairs = _form_pairs(raw)
        if pairs is None:
            notes.append(f"{where}：form 体含无法拆回 k=v&k=v 的值（如值内含 &），"
                         "该接口未导出（如实报，不硬编）")
            return "skip", None
        return "application/x-www-form-urlencoded", {"title": skey, "example": dict(pairs)}
    if btype == "form-data":
        # multipart 的文本字段档（D489）。字段表与 form 档同源，但导出侧认的是 JSON 字段表
        # （见 importers._content_body 的 multipart 分支），所以不受限制④的「值含 & 拆不回去」
        # 影响——只有正文不是字段表、或键重复（example 是对象，合并即有损）才真导不出。
        if raw is None:
            return "multipart/form-data", {"title": skey, "type": "object"}
        pairs = _field_table_pairs(raw)
        if pairs is None:
            notes.append(f"{where}：form-data 正文不是字段表（或键重复），该接口未导出（如实报，不硬编）")
            return "skip", None
        as_list = [list(p) for p in pairs]
        if importers.form_data_table_json(as_list) != raw:
            # 与 json 体同一把尺：语义不变，空白/键序可能整理。不报这一句就是假装无损。
            notes.append(f"{where}：form-data 字段表按规范序列化导出（语义不变，空白/键序可能整理）")
        return "multipart/form-data", {"title": skey, "example": dict(as_list)}
    if btype == "text":
        if raw is None:
            return "text/plain", {"title": skey, "type": "string"}
        return "text/plain", {"title": skey, "example": raw}
    if btype != "none":
        notes.append(f"{where}：未知 body 类型 {btype}，按无体导出")
    return "none", None


def _param_entry(pair: Any, loc: str) -> dict[str, Any]:
    """§7.1 键值对 → OpenAPI 参数对象（D492，与 importers._openapi_op 互逆）。

    三位都各有落点，缺一位就是"编辑页填了、导出文件里没有"：
    - 值 → `example`（一直是这条，importers 逐字读回）；
    - 必填位 → `required`：**只在真必填时才写**。OpenAPI 里 query/header 参数的
      `required` 缺省即 false，每条都挂 `false` 只会把文档撑大、让 diff 噪声一片；
    - 描述位 → `description`（参数对象的规范位，Swagger UI / 代码生成器都读它）；
    - 启用开关 → `x-tp-disabled`：OpenAPI **没有**"这一行我先不发"的概念位（关掉的参数
      只能整条不写，那样名、值、描述就一起丢了）。所以走扩展，与 timeout_ms/assertions
      同一套路。不写这一位 = 导出→导入把关掉的行变成开着的行（D491 那条洞在导出侧的复现）。
    """
    cells = [x if isinstance(x, str) else str(x) for x in (pair if isinstance(pair, (list, tuple)) else [])]
    entry: dict[str, Any] = {"name": cells[0] if cells else "", "in": loc,
                             "example": cells[1] if len(cells) > 1 else ""}
    if len(cells) >= 4:
        if cells[2] == "1":
            entry["required"] = True
        if cells[3].strip():
            entry["description"] = cells[3]
    if len(cells) >= 5 and cells[4] == "0":
        entry["x-tp-disabled"] = True
    return entry


def _carry_path_params(params: list[dict[str, Any]], rows: Any,
                       notes: list[str], where: str) -> list[str]:
    """§7.1 path_params 装饰到对应的 `in: path` 条目上，返回我们这边的行序（D494）。

    行序为什么要单独走一份 `x-tp-path-params` 名单，而不是靠 parameters 数组的位置：
    OpenAPI 没说 parameters 有序，而界面上那张贴表的**行序是用户排的**、§7.1 深比对又是列表
    比对。名单同时还是"这份文档是我们导的"的凭据——名单缺席的外来文档一条 path_params 都不产
    （URL 里本来就有 `{名称}`，值本来就是空，凭空加键等于给每一版快照添一项噪声）。

    表里写了 URL 里没有的名字：OpenAPI 放不下（规范：`in: path` 的参数名必须对应 path 模板
    表达式），但必须报出来。执行核 `execution/core._expand_path` 对这种行是空转（替换不到就
    留字面量），所以它不是"能跑但导出丢"的功能，而是本来就导不出去的形状——报出来别静默少一行。
    """
    by_name = {p["name"]: p for p in params}
    carried: list[str] = []
    for row in (rows if isinstance(rows, list) else []):
        cells = [x if isinstance(x, str) else str(x) for x in (row if isinstance(row, (list, tuple)) else [])]
        nm = cells[0] if cells else ""
        entry = by_name.get(nm)
        if entry is None:
            notes.append(f"{where}：REST 参数表里的「{nm or '(空名)'}」不是路径里的 {{名称}} 占位，"
                         "OpenAPI 放不下这一行（未导出，导入端也不会凭空多出它）")
            continue
        if "example" in entry:
            notes.append(f"{where}：REST 参数表里「{nm}」出现多行，导出只保留第一行"
                         "（OpenAPI 的 parameters 按 name 唯一，同名多行放不下）")
            continue
        entry["example"] = cells[1] if len(cells) > 1 else ""
        if len(cells) >= 4:
            if cells[2] == "1":
                # 界面上的「必填」勾选框，与规范位 required 不是一回事（读侧那句有解释）。
                entry["x-tp-required"] = True
            if cells[3].strip():
                entry["description"] = cells[3]
        if len(cells) >= 5 and cells[4] == "0":
            entry["x-tp-disabled"] = True
        carried.append(nm)
    return carried


_AUTH_SCHEMES = {"basic": ("tp-basic", "basic"), "bearer": ("tp-bearer", "bearer")}


def _carry_auth(op: dict[str, Any], req: dict[str, Any], scheme_out: dict[str, Any],
                notes: list[str], where: str) -> None:
    """§7.1 auth → 规范原生 `security` + `components.securitySchemes`（D495）。

    只带**档位**，凭据一个字都不写。导出物是拿去分享的（给对端、进 git、贴群里），
    把 password/token 烘进文件等于把口令复制进一个没有口令管理的地方——AGENTS §5
    「代码里不许出现真口令」对导出物同样成立。OpenAPI 的 Security Scheme 本来也不承载
    具体口令，外部工具读到"这接口要 Basic"、读不到口令，与我们的口径天然一致。

    少了的那半在这里逐条说出来：不写就等于"重导入静默变 No Auth"，而执行层丢认证不会报错，
    它照发一个不带认证的请求——一轮全绿报告里每个接口都在拿 401，那才是假装无损。
    """
    raw = req.get("auth")
    if raw is None or raw == {} or raw == "":
        return
    if not isinstance(raw, dict):
        notes.append(f"{where}：认证配置不是对象（收到 {type(raw).__name__}），未导出")
        return
    auth_type = raw.get("type")
    if auth_type in (None, "none"):
        return  # 没认证 = 不写 security，规范里这就是缺省；写 `security: []` 是多余形状
    pair = _AUTH_SCHEMES.get(auth_type if isinstance(auth_type, str) else "")
    if pair is None:
        # 请求级 schema 的 Literal 只有 none/basic/bearer，正常存不进来；直连通道里的脏值如实报
        notes.append(f"{where}：认证档位「{auth_type}」OpenAPI 导出没有对应位（仅支持 basic/bearer），未导出")
        return
    name, scheme = pair
    scheme_out[name] = {"type": "http", "scheme": scheme}
    op["security"] = [{name: []}]
    notes.append(f"{where}：认证档位 {auth_type} 已导出，但用户名/口令/令牌不写入文件"
                 "（导出物可分享，凭据不进文档）；重导入后请到该接口的认证配置里重新填写")


def _carry_d400_extras(op: dict[str, Any], req: dict[str, Any],
                       notes: list[str], where: str) -> None:
    """D400 的三项平台独有语义 → `x-tp-*`（OpenAPI 没有对应概念位，一律只在真填了时才写）。

    校验走 `schemas` 里那三份模型——它们就是存入门，导出与存储各判一次就是第二份形状口径。
    过不了就报人话而不是硬写：导出文件里躺着连我们自己的导入端都不认的内容，那才是假装无损。
    """
    raw_timeouts = req.get("timeouts")
    if raw_timeouts is not None:
        try:
            op["x-tp-timeouts"] = schemas.Timeouts.model_validate(raw_timeouts).model_dump()
        except ValidationError:
            notes.append(f"{where}：分档超时不是合法形状（连接与响应两个都要是 1..120000 的整数），未导出")
    # 三态里只有 True 有语义（后端 `_follow_redirects` 只认 `is True`），与前端 cleanRequest 同口径。
    if req.get("follow_redirects") is True:
        op["x-tp-follow-redirects"] = True
    raw_response = req.get("response")
    if isinstance(raw_response, dict) and (raw_response.get("headers") or raw_response.get("examples")):
        try:
            contract = schemas.ResponseContract.model_validate(raw_response)
        except ValidationError as exc:
            notes.append(f"{where}：响应契约不是合法形状（{str(exc).splitlines()[-1][:120]}），未导出")
        else:
            op["x-tp-response"] = contract.model_dump(exclude_none=True)


def _operation(name: str, method: str, epath: str, req: dict[str, Any], skey: str,
               schema_out: dict[str, Any], security_out: dict[str, Any],
               notes: list[str], where: str) -> dict[str, Any] | None:
    """一个 §7.1 request → 一个 OpenAPI operation；None = 该条未导出（notes 已报）。"""
    params: list[dict[str, Any]] = [
        {"name": pn, "in": "path", "required": True, "schema": {"type": "string"}}
        for pn in _PATH_PARAM_RE.findall(epath)
    ]
    path_names = _carry_path_params(params, req.get("path_params"), notes, where)
    for loc, key in (("query", "params"), ("header", "headers")):
        params.extend(_param_entry(pair, loc) for pair in (req.get(key) or []))
    raw_body = req.get("body")
    body: dict[str, Any] = raw_body if isinstance(raw_body, dict) else {}
    # 三态：("none", None)=无体不挂 requestBody；(mime, schema)=有体；("skip", None)=未导出
    mime, schema = _content_entry(body, skey, notes, where)
    if mime == "skip":
        return None
    op: dict[str, Any] = {
        "summary": name,  # importers 的名称首选 summary → 重导入名称不变
        "parameters": params,
        "responses": {"200": {"description": "导出占位：平台资产里没有响应结构可导"}},
    }
    if mime != "none" and schema is not None:
        # $ref 走 components（importers._expand 认的一层本地引用）——往返自证就吃这个形状
        schema_out[skey] = schema
        op["requestBody"] = {"content": {mime: {"$ref": "#/components/schemas/" + skey}}}
    tmo = req.get("timeout_ms")
    # x-tp-* 扩展：OpenAPI 没有这两个概念位，importers._openapi_op 逐字读回（互逆点）。
    op["x-tp-timeout-ms"] = tmo if isinstance(tmo, int) and not isinstance(tmo, bool) else 10000
    if isinstance(req.get("assertions"), list) and req["assertions"]:
        op["x-tp-assertions"] = req["assertions"]
    if path_names:
        op["x-tp-path-params"] = path_names
    _carry_auth(op, req, security_out, notes, where)
    _carry_d400_extras(op, req, notes, where)
    return op


def build_openapi_doc(entries: list[tuple[str, str, str, dict[str, Any]]]) -> tuple[dict[str, Any], list[str]]:
    """[(name, method, path, request §7.1)] → (OpenAPI3 文档, 人话 notes)。纯函数。"""
    notes: list[str] = []
    cands = [c for c in (_split_base(str(req.get("url") or ""), path)
                         for _n, _m, path, req in entries) if c]
    # 单文档只有一个 servers[0]：基址取多数派（并列取字典序，导出必须可复现）。
    base = sorted(Counter(cands).items(), key=lambda kv: (-kv[1], kv[0]))[0][0] if cands else "${base_url}"
    paths: dict[str, dict[str, Any]] = {}
    schemas_map: dict[str, Any] = {}
    security_map: dict[str, Any] = {}
    used: set[str] = set()
    seen: set[tuple[str, str]] = set()
    for name, method, path, req in entries:
        m = method.upper()
        url = str(req.get("url") or "")
        npath = importers.normalize_path(path)
        where = f"{m} {path}（{name}）"
        if url.startswith(base) and url[len(base):].startswith("/"):
            epath = url[len(base):]  # 基址是 url 前缀：路径键取后缀，base+epath 逐字还原 url
            if importers.normalize_path(epath) != npath:
                notes.append(f"{where}：展示路径与实际 URL 后缀不同构，导出以 URL 为准")
        else:
            epath = npath
            notes.append(f"{where}：实际 URL 接不进导出基址 {base}，导入后 url 将改写为 "
                         + base + npath + "（OpenAPI 单文档只有一个 servers[0]）")
        key = (m, importers.normalize_path(epath))
        if key in seen:
            notes.append(f"{where}：与已导出接口撞 method+归一路径 键，跳过重复条目")
            continue
        seen.add(key)
        skey = _schema_key(m, epath, used)
        op = _operation(name, m, epath, req, skey, schemas_map, security_map, notes, where)
        if op is None:
            continue
        paths.setdefault(epath, {})[m.lower()] = op
    if not paths:
        notes.append("paths 为空：没有任何接口进入文档（全为草稿、全部撞键或全部如实报未导出）")
    components: dict[str, Any] = {"schemas": schemas_map}
    if security_map:  # 没填过认证的文档保持 D495 之前的形状：components 里不凭空长键
        components["securitySchemes"] = security_map
    doc = {
        "openapi": "3.0.1",
        "info": {"title": "TestPilot 接口导出", "version": "1.0",
                 "description": "1E T5 导出备份：可被平台「导入」（OpenAPI3 源）原样吃回（往返自证）"},
        "servers": [{"url": base}],
        "paths": paths,
        "components": components,
    }
    return doc, notes


@service(
    perm="api:def:read",
    effect="read",
    name="api_export",
    description="导出备份（1E T5）：勾选/全量接口 → OpenAPI3 文档（§7.1 逆映射，可被导入向导"
                "原样吃回——往返自证）；读类动作故 perm 以 :read 结尾（POST 不影响 READONLY glob）；"
                "Postman 导出不做（未覆盖如实报）",
    http={"method": "POST", "path": "/api-export", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_export(payload: schemas.ApiExportIn, ctx) -> schemas.ApiExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    stmt = select(ApiDefinition).where(
        ApiDefinition.project_id == payload.project_id,
        visible_clause(ApiDefinition, ctx),
        ApiDefinition.status != "recycled",
    )
    if payload.definition_ids is not None:
        if len(set(payload.definition_ids)) != len(payload.definition_ids):
            raise ApiError("validation_failed", "definition_ids 含重复 id", 422)
        stmt = stmt.where(ApiDefinition.id.in_(payload.definition_ids))
    rows = (await ctx.db.execute(stmt.order_by(ApiDefinition.id))).scalars().all()
    if payload.definition_ids is not None:
        missing = sorted(set(payload.definition_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "接口不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"definition_ids": missing})
    entries: list[tuple[str, str, str, dict[str, Any]]] = []
    notes: list[str] = []
    for r in rows:
        # D399：OpenAPI 只有 HTTP 语义；非 HTTP 接口如实报「未导出」，不硬塞进 paths
        protocol = getattr(r, "protocol", "http") or "http"
        if protocol != "http":
            notes.append("「" + r.name + "」是 " + protocol.upper() + " 协议，OpenAPI 导出只支持 HTTP，未导出")
            continue
        if not isinstance(r.request, dict):
            notes.append("「" + r.name + "」没有请求（草稿），未导出（如实报）")
            continue
        entries.append((r.name, r.method, r.path, r.request))
    doc, doc_notes = build_openapi_doc(entries)
    return schemas.ApiExportOut(openapi=doc, exported=len(entries), notes=notes + doc_notes)

# —————————————————————— 接口 JMX 导出（P1⑤，2026-12-17）——————————————————————
# 反方向：接口定义 → JMeter JMX 文本。与 importer_jmeter.parse 严格互逆（往返自证，
# 同 api_export 对 OpenAPI 的做法）：导出的 JMX 必须能被 importer_jmeter 原样吃回，
# 吃不回的形状 = 假功能。逆映射严格对齐 importer 的读取口径：
# - url → protocol/domain/port/path 四元（importer _sampler_url 用 protocol://domain:port/path 拼回）；
# - headers → HeaderManager>Headers.headers；params/表单 → sampler 的 Arguments（importer _args_of 认）；
# - body：json/text/xml → postBodyRaw 无名 Argument；form → named Arguments；form-data 无对应位如实降级；
# - timeout_ms → responseTimeout；assertions → Response/JSONPath/Duration 断言；auth basic → AuthManager。
# 不引 JMeter 运行时、不跑 JMeter：只用 lxml 构造 XML 文本（与 importer 的安全口径同源）。




def build_jmx_doc(entries: list[tuple[str, str, str, dict[str, Any]]]) -> tuple[str, list[str]]:
    """接口定义列表 → JMeter JMX 文本。entries = (name, method, path, request)，与 api_export 同形。

    文档骨架：jmeterTestPlan > hashTree > TestPlan + hashTree > ThreadGroup + hashTree >
    （HTTPSamplerProxy + 伴生 hashTree）*。线程组只是容器（importer 矩阵「ThreadGroup 支持」行：
    线程数/ramp-up 是执行参数不是定义），固定 1 线程/1 秒 ramp，不承载任何接口语义。
    """
    notes: list[str] = []
    root = etree.Element("jmeterTestPlan", version="1.2", properties="5.0", jmeter="5.6.3")
    top_ht = etree.SubElement(root, "hashTree")
    tp = jmx.jmx_el(top_ht, "TestPlan", None, testclass="TestPlan", testname="TestPilot 接口导出", enabled="true")
    jmx.jmx_str_prop(tp, "TestPlan.comments", "")
    jmx.jmx_bool_prop(tp, "TestPlan.functional_mode", False)
    jmx.jmx_bool_prop(tp, "TestPlan.serialize_threadgroups", False)
    tp_ht = etree.SubElement(top_ht, "hashTree")
    tg = jmx.jmx_el(tp_ht, "ThreadGroup", None, testclass="ThreadGroup",
                 testname="接口导出线程组", enabled="true")
    jmx.jmx_str_prop(tg, "ThreadGroup.num_threads", "1")
    jmx.jmx_str_prop(tg, "ThreadGroup.ramp_time", "1")
    jmx.jmx_bool_prop(tg, "ThreadGroup.scheduler", False)
    jmx.jmx_str_prop(tg, "ThreadGroup.duration", "")
    jmx.jmx_str_prop(tg, "ThreadGroup.on_sample_error", "continue")
    tg_ht = etree.SubElement(tp_ht, "hashTree")
    for name, method, _path, req in entries:
        sampler, sht = jmx.build_sampler(name, method, str(req.get("url") or ""), req, notes, name)
        tg_ht.append(sampler)
        tg_ht.append(sht)
    return jmx.serialize(root), notes


async def _select_export_rows(ctx, project_id: str, definition_ids: list[str] | None) -> list[ApiDefinition]:
    """导出选取查询：项目可见 + 非回收 + 可选勾选（重复 id 422 / 缺失 404，两个导出服务同口径）。"""
    assert ctx.db is not None
    stmt = select(ApiDefinition).where(
        ApiDefinition.project_id == project_id,
        visible_clause(ApiDefinition, ctx),
        ApiDefinition.status != "recycled",
    )
    if definition_ids is not None:
        if len(set(definition_ids)) != len(definition_ids):
            raise ApiError("validation_failed", "definition_ids 含重复 id", 422)
        stmt = stmt.where(ApiDefinition.id.in_(definition_ids))
    rows = (await ctx.db.execute(stmt.order_by(ApiDefinition.id))).scalars().all()
    if definition_ids is not None:
        missing = sorted(set(definition_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "接口不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"definition_ids": missing})
    return list(rows)


@service(
    perm="api:def:read",
    effect="read",
    name="api_jmx_export",
    description="接口 JMX 导出（P1⑤）：勾选/全量 HTTP 接口 → JMeter JMX 文本（与 importer_jmeter 互逆，"
                "往返自证）；非 HTTP 接口如实报未导出；读类动作故 perm 以 :read 结尾",
    http={"method": "POST", "path": "/api-jmx-export", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_jmx_export(payload: schemas.ApiJmxExportIn, ctx) -> schemas.ApiJmxExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    rows = await _select_export_rows(ctx, payload.project_id, payload.definition_ids)
    entries: list[tuple[str, str, str, dict[str, Any]]] = []
    notes: list[str] = []
    for r in rows:
        # JMX 只有 HTTP 取样器语义；非 HTTP 接口如实报「未导出」，不硬塞（与 api_export 同口径）
        protocol = getattr(r, "protocol", "http") or "http"
        if protocol != "http":
            notes.append("「" + r.name + "」是 " + protocol.upper() + " 协议，JMX 导出只支持 HTTP，未导出")
            continue
        if not isinstance(r.request, dict):
            notes.append("「" + r.name + "」没有请求（草稿），未导出（如实报）")
            continue
        entries.append((r.name, r.method, r.path, r.request))
    jmx, jmx_notes = build_jmx_doc(entries)
    return schemas.ApiJmxExportOut(jmx=jmx, exported=len(entries), notes=notes + jmx_notes)


@service(
    perm="api:def:read",
    effect="read",
    name="api_test_data_generate",
    description="测试数据生成（P1⑦）：JSON Schema 文本 → 按 schema 生成的测试数据（对齐 MS "
                "POST /api/test/data/generator）；stdlib 实现不引 faker；生成不了的字段逐条点名降级；"
                "纯工具服务无项目上下文，读类动作故 perm 以 :read 结尾",
    http={"method": "POST", "path": "/api-test-data-generate", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_test_data_generate(payload: schemas.ApiTestDataGenerateIn, ctx) -> schemas.ApiTestDataGenerateOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    try:
        data, notes = test_data_generator.generate_test_data(payload.json_schema)
    except ValueError as exc:
        # 非法 JSON / 非对象根 → 422（不吞，调用方要看见原话）
        raise ApiError("invalid_json_schema", str(exc), http_status=422) from exc
    return schemas.ApiTestDataGenerateOut(data=data, notes=notes)
