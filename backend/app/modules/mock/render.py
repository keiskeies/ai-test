"""Mock 规则的纯函数执行面（0127 / P0-1）：条件链匹配 + 响应变量 + 多格式响应 + 后置脚本。

与 services.py 的 match_rule 同一套入参口径（req_ctx = {"headers","params","rest","body","body_json"}），
但本文件零 DB、零网络（脚本走 app.shared.sandbox 的标准白名单沙箱），以便单测直接证伪。

口径（与 MeterSphere MockRequestParam / MockResponseParam / MockApiResponseBody 对齐）：
- 条件链 `match_rules`：每条 `{location, key, match_range, value, type}`，
  location ∈ header/query/rest/body；match_range ∈ MATCH_RANGES；type 仅 body 用（text/json）。
  组合方式由 `match_all` 决定：True=全部满足（AND），False=任一满足（OR）。
  与旧 `match_req`（headers/params 精确匹配）并存：旧字段语义不动（零回填）。
- 响应变量 `variables`：每条 `{name, value, range_type, type, description}`。
  渲染时按名字从入站请求取值（query→rest→header→body 顺位，body 的 type=json 按点路径），
  若给了 range_type 且入站值命中该范围则取入站值，否则取配置的 value（可作为 ${name} 占位符）。
  最终把 `${name}` 替换进响应头与响应体——这是"模板变量"的真实落点，不是只存不读。
- 响应体格式 `body_type`：raw / json / xml / from_api / json_schema。
  from_api 由调用方解析出 `from_api_body`（跟随接口定义的响应示例）；json_schema 按一个
  明确的子集生成示例（object/array/string/number/integer/boolean/null/enum/default/example），
  不支持的形状逐条进 notes（不谎称全生成）。
- 后置脚本 `script`：Python 沙箱（全仓统一护栏），ctx.vars 提供 `request` 与 `response`
  （status/headers/body），脚本可改 `ctx.vars["response"]`，日志回报到 console。
"""
from __future__ import annotations

import base64
import json
import re
from typing import Any

from app.shared.sandbox import run_script

LOCATIONS = ("header", "query", "rest", "body")
MATCH_RANGES = (
    "eq", "not_eq", "contain", "regular",
    "length_eq", "length_not_eq", "length_gt", "length_lt",
)
VAR_TYPES = ("text", "json", "file")
RESPONSE_BODY_TYPES = ("raw", "json", "xml", "from_api", "json_schema")
RSP_ENCODES = ("utf-8", "base64")

# 脚本体积上限：与 env_scripts.MAX_CODE_CHARS 同量级（20k 足够写几百行 Mock 脚本）。
MAX_SCRIPT_CHARS = 20_000
SCRIPT_TIMEOUT_S = 2.0


def match_path_template(template: str, path: str) -> dict[str, str] | None:
    """REST 风格路径模板匹配（`/users/{id}/orders/{oid}`）。

    仅当模板含 `{name}` 段时生效；段数不等或静态段不等返回 None。
    返回捕获的 {name: value}——供 match_rules 的 location=rest 与响应变量使用。
    """
    if not template or "{" not in template:
        return None
    segs = template.strip("/").split("/")
    psegs = path.strip("/").split("/")
    if len(segs) != len(psegs):
        return None
    out: dict[str, str] = {}
    for s, p in zip(segs, psegs, strict=False):
        if s.startswith("{") and s.endswith("}") and len(s) > 2:
            out[s[1:-1]] = p
        elif s != p:
            return None
    return out


def _rget(rule: Any, key: str, default: Any = None) -> Any:
    if isinstance(rule, dict):
        return rule.get(key, default)
    return getattr(rule, key, default)


def _json_path_get(data: Any, path: str) -> Any:
    """点路径取值（`a.b.0.c`）；空路径 = 整棵树。取不到返回 None。"""
    if not path:
        return data
    cur = data
    for part in path.split("."):
        if isinstance(cur, dict):
            if part not in cur:
                return None
            cur = cur[part]
        elif isinstance(cur, list):
            try:
                cur = cur[int(part)]
            except (ValueError, IndexError):
                return None
        else:
            return None
    return cur


def _is_scalar(x: Any) -> bool:
    return isinstance(x, (str, int, float, bool)) or x is None


def _scalar_text(x: Any) -> str | None:
    if x is None:
        return None
    if isinstance(x, bool):
        return "true" if x else "false"
    if isinstance(x, (str, int, float)):
        return str(x)
    try:
        return json.dumps(x, ensure_ascii=False, sort_keys=True)
    except (TypeError, ValueError):
        return str(x)


def _header_get(headers: dict, key: str) -> str | None:
    lk = str(key).lower()
    for k, v in (headers or {}).items():
        if str(k).lower() == lk:
            return str(v)
    return None


def lookup_request_value(location: str, key: str, typ: str, req_ctx: dict) -> str | None:
    """按位置取入站值；不存在返回 None（不拿空串冒充"存在且为空"）。"""
    key = str(key or "")
    if location == "header":
        return _header_get(req_ctx.get("headers") or {}, key)
    if location == "query":
        params = req_ctx.get("params") or {}
        return str(params[key]) if key in params else None
    if location == "rest":
        rest = req_ctx.get("rest") or {}
        return str(rest[key]) if key in rest else None
    if location == "body":
        if typ == "json":
            node = req_ctx.get("body_json")
            if node is None:
                raw = req_ctx.get("body")
                if isinstance(raw, str) and raw.strip():
                    try:
                        node = json.loads(raw)
                    except (TypeError, ValueError):
                        node = None
            if node is None:
                return None
            got = _json_path_get(node, key)
            return _scalar_text(got)
        raw = req_ctx.get("body")
        if raw is None:
            return None
        return str(raw)
    return None


def condition_hit(cond: dict, req_ctx: dict | None) -> bool:
    """单条条件是否成立。req_ctx 缺失（调用方没给入站请求）⇒ 声明了条件就不能假装命中。"""
    if not req_ctx:
        return False
    location = str(cond.get("location") or "query")
    key = str(cond.get("key") or cond.get("name") or "")
    match_range = str(cond.get("match_range") or cond.get("range_type") or "eq")
    want = str(cond.get("value") if cond.get("value") is not None else "")
    typ = str(cond.get("type") or "text")
    if location not in LOCATIONS or match_range not in MATCH_RANGES:
        return False
    got = lookup_request_value(location, key, typ, req_ctx)
    if got is None:
        return False
    return range_ok(match_range, got, want)


def range_ok(match_range: str, got: str, want: str) -> bool:
    """匹配范围判定（变量解析与条件链共用同一份，避免两处各写一套口径）。"""
    if match_range == "eq":
        return got == want
    if match_range == "not_eq":
        return got != want
    if match_range == "contain":
        return want in got
    if match_range == "regular":
        try:
            return re.search(want, got) is not None
        except re.error:
            return False
    if match_range in ("length_eq", "length_not_eq", "length_gt", "length_lt"):
        try:
            n = int(want)
        except (TypeError, ValueError):
            return False
        length = len(got)
        if match_range == "length_eq":
            return length == n
        if match_range == "length_not_eq":
            return length != n
        if match_range == "length_gt":
            return length > n
        return length < n
    return False


def match_rules_ok(match_rules: list | None, match_all: bool, req_ctx: dict | None) -> bool:
    """条件链判定。空/None = 无额外条件（True）；有任一非法形状按不命中处理。"""
    rules = [c for c in (match_rules or []) if isinstance(c, dict)]
    if not rules:
        return True
    if not req_ctx:
        return False
    results = [condition_hit(c, req_ctx) for c in rules]
    return all(results) if match_all else any(results)


def resolve_variables(variables: list | None, req_ctx: dict | None) -> dict[str, str]:
    """响应变量表 → {name: value}。规则见模块 docstring。非法条目跳过（不猜）。"""
    out: dict[str, str] = {}
    for item in variables or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        typ = str(item.get("type") or "text")
        configured = item.get("value")
        configured_s = "" if configured is None else str(configured)
        range_type = str(item.get("range_type") or "")
        picked: str | None = None
        if req_ctx:
            # 顺位：query → rest → header → body（与 MS「多位置」提示一致，先显式参数后头后体）
            for loc in ("query", "rest", "header", "body"):
                src = lookup_request_value(loc, name, typ, req_ctx)
                if src is not None:
                    if not range_type or range_ok(range_type, src, configured_s):
                        picked = src
                    break
        out[name] = picked if picked is not None else configured_s
    return out


def _substitute(text: str, variables: dict[str, str]) -> str:
    if not text or "${" not in text:
        return text
    for name, val in variables.items():
        text = text.replace("${" + name + "}", val)
    return text


def schema_to_example(schema: Any, *, depth: int = 0, path: str = "$",
                      notes: list[str] | None = None) -> Any:
    """JSON Schema 子集 → 示例值（P0-1 响应 JSON-SCHEMA 模式）。

    支持：object(properties/required 全部生成)、array(items)、string/integer/number/boolean/null、
    enum(取第一个)、default、example、examples(取第一个)、anyOf/oneOf(取第一个分支)。
    不支持/非法形状逐条进 notes 并返回 None（不谎称生成成功）。
    """
    notes = notes if notes is not None else []
    if not isinstance(schema, dict):
        notes.append(path + "：schema 不是对象，未生成")
        return None
    if depth > 12:
        notes.append(path + "：嵌套超过 12 层，未继续生成")
        return None
    if "example" in schema:
        return schema["example"]
    if isinstance(schema.get("examples"), list) and schema["examples"]:
        return schema["examples"][0]
    if "default" in schema:
        return schema["default"]
    if isinstance(schema.get("enum"), list) and schema["enum"]:
        return schema["enum"][0]
    for comb in ("oneOf", "anyOf"):
        branches = schema.get(comb)
        if isinstance(branches, list) and branches:
            return schema_to_example(branches[0], depth=depth + 1, path=path + "." + comb,
                                     notes=notes)
    typ = schema.get("type")
    if isinstance(typ, list):
        typ = next((t for t in typ if t != "null"), "null")
    if typ == "object" or ("properties" in schema and typ is None):
        props = schema.get("properties")
        if not isinstance(props, dict):
            notes.append(path + "：object 缺少 properties，未生成")
            return {}
        out: dict[str, Any] = {}
        for k, sub in props.items():
            out[k] = schema_to_example(sub, depth=depth + 1, path=path + "." + k, notes=notes)
        return out
    if typ == "array":
        items = schema.get("items")
        if isinstance(items, dict):
            return [schema_to_example(items, depth=depth + 1, path=path + "[]", notes=notes)]
        return []
    if typ == "string":
        fmt = schema.get("format")
        if fmt == "date-time":
            return "2026-01-01T00:00:00Z"
        if fmt == "date":
            return "2026-01-01"
        return "string"
    if typ == "integer":
        return 0
    if typ == "number":
        return 0
    if typ == "boolean":
        return False
    if typ == "null":
        return None
    notes.append(path + "：不支持的 type「" + str(typ) + "」，未生成")
    return None


def render_body(rule: Any, variables: dict[str, str], *, from_api_body: str | None = None,
                notes: list[str] | None = None) -> str:
    """按 body_type 生成响应体正文（再做变量替换）；不支持的格式不静默冒充。"""
    notes = notes if notes is not None else []
    body_type = str(_rget(rule, "body_type", "raw") or "raw")
    raw_body = _rget(rule, "body")
    if body_type == "json_schema":
        schema = _rget(rule, "body_schema")
        if schema is None:
            notes.append("body_type=json_schema 但未填 body_schema，响应体为空")
            return ""
        example = schema_to_example(schema, notes=notes)
        text = json.dumps(example, ensure_ascii=False)
    elif body_type == "from_api":
        text = "" if from_api_body is None else str(from_api_body)
        if from_api_body is None:
            notes.append("body_type=from_api 但没有可跟随的接口响应示例")
    else:
        text = "" if raw_body is None else str(raw_body)
    return _substitute(text, variables)


def apply_script(script: str | None, *, req_ctx: dict | None, response: dict,
                 notes: list[str] | None = None) -> list[str]:
    """跑后置脚本；返回日志（console）。脚本失败/超时写 notes，响应保持进入时的样子。

    ctx.vars 形状：
      request  = {method?, path?, headers, query, rest, body, body_json}
      response = {status, headers, body}   ← 脚本可原地改这个 dict
    """
    notes = notes if notes is not None else []
    if not script or not str(script).strip():
        return []
    ctx_vars = {
        "request": dict(req_ctx or {}),
        "response": {
            "status": response.get("status_code"),
            "headers": dict(response.get("headers") or {}),
            "body": response.get("body") or "",
        },
    }
    res = run_script(str(script), ctx_vars=ctx_vars, timeout_s=SCRIPT_TIMEOUT_S)
    logs = [str(x) for x in (res.logs or [])]
    if not res.ok:
        notes.append("后置脚本执行失败：" + (res.error or "未知错误"))
        return logs
    out = (res.vars or {}).get("response")
    if isinstance(out, dict):
        if isinstance(out.get("status"), int) and 100 <= out["status"] <= 599:
            response["status_code"] = out["status"]
        if isinstance(out.get("headers"), dict):
            response["headers"] = {str(k): str(v) for k, v in out["headers"].items()}
        if isinstance(out.get("body"), str):
            response["body"] = out["body"]
    return logs


def render_response(rule: Any, req_ctx: dict | None, *, from_api_body: str | None = None) -> dict:
    """完整响应渲染：状态码 + 头 + 变量 + 多格式正文 + 编码 + 后置脚本。

    返回 {status_code, headers, body, media_type, body_type, encode, notes, console, variables}。
    """
    notes: list[str] = []
    variables = resolve_variables(_rget(rule, "variables"), req_ctx)
    body_type = str(_rget(rule, "body_type", "raw") or "raw")
    encode = str(_rget(rule, "rsp_encode", "utf-8") or "utf-8")
    headers_raw = _rget(rule, "headers") or {}
    headers = {str(k): _substitute(str(v), variables) for k, v in headers_raw.items()}
    body = render_body(rule, variables, from_api_body=from_api_body, notes=notes)
    if encode == "base64":
        body = base64.b64encode(body.encode("utf-8")).decode("ascii")
    media_type = "application/json" if body_type in ("json", "json_schema") else (
        "application/xml" if body_type == "xml" else "text/plain")
    response = {
        "status_code": int(_rget(rule, "status_code", 200) or 200),
        "headers": headers,
        "body": body,
        "body_type": body_type,
        "encode": encode,
        "notes": notes,
        "console": [],
        "variables": variables,
    }
    console = apply_script(_rget(rule, "script"), req_ctx=req_ctx, response=response, notes=notes)
    response["console"] = console
    response["media_type"] = media_type
    return response


__all__ = [
    "LOCATIONS", "MATCH_RANGES", "VAR_TYPES", "RESPONSE_BODY_TYPES", "RSP_ENCODES",
    "MAX_SCRIPT_CHARS", "lookup_request_value", "condition_hit", "range_ok",
    "match_rules_ok", "match_path_template", "resolve_variables",
    "schema_to_example", "render_body", "apply_script", "render_response",
]
