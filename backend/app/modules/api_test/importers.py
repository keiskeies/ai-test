"""1E T4 导入解析三源（OpenAPI3 / Swagger2 / Postman）→ §7.1 请求对象。

纯函数、stdlib json、**永不抛**：每源一个 `parse_*(text) -> ParseOutcome`，
一切失败模式（坏 JSON / 缺 paths / 外部 $ref / Postman 嵌套 folder）都收成
人话中文进 `errors[]`。冲突比对与落库不在这里（那是 service 层，见 import_services）。

request 对象是 §7.1 的 S0 子集（与 schemas.RequestObject 逐字段对齐：
method/url/params/headers/body/timeout_ms/assertions）——T5 导出要把paths/components
逆映射回 OpenAPI3，所以 path 的占位语法原样保留、method 大写、body 只有 json/text/form。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from app.modules.api_test import schemas
from app.shared.pairs import pair_wide

_METHODS = ("GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS")
_METHOD_SET = set(_METHODS)


@dataclass
class ImportItem:
    """一条待导入接口：name/method/path 供冲突比对，request 为 §7.1 形状。"""

    name: str
    method: str
    path: str
    request: dict[str, Any]
    source_ref: str = ""  # 人话溯源：operationId / Postman item 路径 / METHOD path


@dataclass
class ParseOutcome:
    items: list[ImportItem] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


# —————————————————————— 公共小件 ——————————————————————

def _load(text: str) -> tuple[dict[str, Any] | None, str | None]:
    """坏 JSON / 空文 / 顶层非对象 → (None, 人话)。调用方负责把错误进 errors。"""
    if not text or not text.strip():
        return None, "内容为空：粘贴 JSON 文本或提供 URL"
    try:
        obj = json.loads(text)
    except json.JSONDecodeError as e:
        return None, f"不是合法 JSON：{e.msg}（第 {e.lineno} 行第 {e.colno} 列）"
    if not isinstance(obj, dict):
        return None, "顶层必须是 JSON 对象（文档根），收到 " + type(obj).__name__
    return obj, None


def normalize_path(path: str) -> str:
    """占位语法归一：`/order/:id` 与 `/order/{id}` 比出同一个键（§11.4.6 冲突比对键）。"""
    segs: list[str] = []
    for seg in path.split("/"):
        if seg.startswith(":") and len(seg) > 1:
            segs.append("{" + seg[1:] + "}")
        else:
            segs.append(seg)
    out = "/".join(segs)
    if len(out) > 1:
        out = out.rstrip("/")
    return out if out.startswith("/") else "/" + out


def _lookup_ref(ref: str, root: dict[str, Any]) -> Any:
    """只认 `#/a/b/c` 形式的本地 JSON Pointer；认不出 → None。"""
    node: Any = root
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        if isinstance(node, dict) and part in node:
            node = node[part]
        else:
            return None
    return node


def _expand(node: Any, root: dict[str, Any], errors: list[str], where: str, *, depth: int = 0) -> Any:
    """example 取值处展开**一层**本地 $ref；外部 ref 如实报「不支持的外部引用」不猜。"""
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str):
            if not ref.startswith("#"):
                errors.append(f"{where}：不支持的外部引用 {ref}（只展开本文档内 #/ 本地引用，该字段已忽略）")
                return {}
            if depth >= 1:
                errors.append(f"{where}：本地引用嵌套超过一层 {ref}（只做一层展开，已忽略更深层）")
                return {}
            target = _lookup_ref(ref, root)
            if target is None:
                errors.append(f"{where}：本地引用找不到目标 {ref}（已忽略）")
                return {}
            return _expand(target, root, errors, where, depth=depth + 1)
        return {k: _expand(v, root, errors, where, depth=depth) for k, v in node.items()}
    if isinstance(node, list):
        return [_expand(v, root, errors, where, depth=depth) for v in node]
    return node


def _sample_from_schema(schema: Any) -> Any:
    """从（已展开一层的）schema 收集示例值：只取现成的 example/default，不编值。"""
    if not isinstance(schema, dict):
        return None
    if "example" in schema:
        return schema["example"]
    if "default" in schema:
        return schema["default"]
    props = schema.get("properties")
    if isinstance(props, dict) and props:
        obj: dict[str, Any] = {}
        for name, sub in props.items():
            v = _sample_from_schema(sub)
            if v is not None:
                obj[name] = v
        return obj or None
    if isinstance(schema.get("items"), dict):
        v = _sample_from_schema(schema["items"])
        return [v] if v is not None else None
    return None


def form_data_table_json(pairs: list[Any]) -> str:
    """form-data 字段表 → §7.1 `body.content` 的那串紧凑 JSON（D489 的唯一序列化口径）。

    导入与导出两侧都必须走这里：往返自证钉的是逐字段 `==`，序列化参数差一个空格就红。
    紧凑（`separators`）而不是 `{"a": 1}` 那种带空格的默认形——前端 `JSON.stringify` 就是这个形状。
    """
    return json.dumps([[str(k), "" if v is None else str(v)] for k, v in pairs],
                      ensure_ascii=False, separators=(",", ":"))


def _example_of_media(media: Any, root: dict[str, Any], errors: list[str], where: str) -> Any:
    """media 对象（{example?, schema?}）→ 示例值：优先 example，其次 schema.example/properties。"""
    if not isinstance(media, dict):
        return None
    if "example" in media:
        return _expand(media["example"], root, errors, where)
    return _sample_from_schema(_expand(media.get("schema"), root, errors, where))


def _request_obj(method: str, url: str, *, params: list[list[str]], headers: list[list[str]],
                 body: dict[str, Any] | None, **extras: Any) -> dict[str, Any]:
    """§7.1 S0 子集的统一出口——三源都汇到这里，形状只有一份。

    `extras` 只挂"填了才有"的那几档（D494 的 path_params / timeouts / follow_redirects /
    response）：None 与空列表都不落键，与前端 `req.ts` 的 `cleanRequest` 同口径——凭空写
    `[]` 会让每一版请求快照都撑大一点，也让 diff 出现噪声。
    """
    req: dict[str, Any] = {
        "method": method.upper(), "url": url,
        "params": params, "headers": headers,
        "body": body or {"type": "none"},
        "timeout_ms": 10000, "assertions": [],
    }
    req.update({k: v for k, v in extras.items() if v is not None and v != [] and v != {}})
    return req


def _pair_meta(p: dict[str, Any]) -> dict[str, Any]:
    """参数/头条目里的元信息 → `pair_wide` 的关键字入参（D492）。

    三个键都按"没有就是缺省"读，所以没标元信息的外部文档仍产两元（与 D492 之前的形状逐字节
    相同，Postman / HAR 那两条通道的既有断言因此不动）：
    - `required` 只认真 `true`（OpenAPI 的 query/header 参数缺省即 false；写成字符串 "true"
      不是规范形状，不猜）；
    - `description` 只收字符串（OpenAPI 允许在这里放 Reference，结构体不是描述文案）；
    - `x-tp-disabled` 是本平台导出扩展（见 export_services._param_entry），OpenAPI 自己
      没有"这行先不发"的概念位；Postman 的同一概念位叫 `disabled`，两处都认。
      **不读它们，导出→导入就把关掉的行变成开着的行。**
    """
    desc = p.get("description")
    return {"required": p.get("required") is True,
            "description": desc if isinstance(desc, str) else "",
            "enabled": p.get("x-tp-disabled") is not True and p.get("disabled") is not True}


def _pair_list(items: Any, key: str, where: str, errors: list[str]) -> list[list[str]]:
    """parameters/headers 的 [{name,in,value|example}] → §7.1 键值对；坏条目报人话。"""
    out: list[list[str]] = []
    if items is None:
        return out
    if not isinstance(items, list):
        errors.append(f"{where}：{key} 应为数组，收到 {type(items).__name__}（已忽略）")
        return out
    for p in items:
        # Postman 用 key，OpenAPI/Swagger 用 name——两处都认
        if isinstance(p, dict) and isinstance(p.get("name") or p.get("key"), str):
            v = p.get("value", p.get("example"))
            if v is None and isinstance(p.get("schema"), dict):
                v = _sample_from_schema(p["schema"])
            # Postman 的 `disabled` 与 OpenAPI 的 `required`/`description` 在这里落地（D492）。
            # 以前只取名与值 ⇒ Postman 里关掉的头导入后自己开了，填的描述也没了。
            out.append(pair_wide(str(p.get("name") or p.get("key")),
                                 "" if v is None else str(v), **_pair_meta(p)))
        else:
            errors.append(f"{where}：{key} 里有条目缺 name，已忽略")
    return out


def _path_param_meta(p: dict[str, Any]) -> dict[str, Any]:
    """`in: path` 条目的元信息 → `pair_wide` 关键字入参（D494）。

    与 `_pair_meta` 只差一个键，而那一处差别是规范逼出来的：OpenAPI 对 path 参数**强制**
    `required: true`（规范原文：`in: path` 时该属性 REQUIRED 且 MUST be true），它说的是
    "URL 模板必须填这一段"，跟界面上那个「必填」勾选框毫无关系。拿它当必填，导出→导入就把
    每一行没勾必填的 REST 参数读成勾上——`test_d494` 的 unchecked_required 腿钉的就是这一条。
    所以规范位照写（外部工具要的是规范形状），界面位另走 `x-tp-required`。
    """
    desc = p.get("description")
    return {"required": p.get("x-tp-required") is True,
            "description": desc if isinstance(desc, str) else "",
            "enabled": p.get("x-tp-disabled") is not True}


def _extension_overrides(op: dict[str, Any]) -> dict[str, Any]:
    """`x-tp-*` 里 D400 那三项 → §7.1 键；坏值一律丢掉而不是判整份文档死刑。

    校验复用 `schemas` 里那三份模型（它们就是存入门），免得导出与导入各写一份形状判断。
    与 x-tp-assertions 同一口径：外来文档里的扩展不是我们能控制的输入，认不下就当没写。
    """
    out: dict[str, Any] = {}
    raw = op.get("x-tp-timeouts")
    if raw is not None:
        try:
            out["timeouts"] = schemas.Timeouts.model_validate(raw).model_dump()
        except ValidationError:
            pass
    if op.get("x-tp-follow-redirects") is True:
        out["follow_redirects"] = True
    raw = op.get("x-tp-response")
    if isinstance(raw, dict):
        try:
            out["response"] = schemas.ResponseContract.model_validate(raw).model_dump(exclude_none=True)
        except ValidationError:
            pass
    return out


def _security_auth(op: dict[str, Any], root: dict[str, Any]) -> dict[str, Any] | None:
    """规范原生 `security` + `components.securitySchemes` → §7.1 auth 档位（D495）。

    只认档位，不认凭据：导出端刻意不把用户名/口令/令牌写进文件（导出物可分享），所以这里
    回来的是 `{"type": ..., "config": {}}`。空 config 不是"没填"也不是缺陷——执行层
    `request_auth._require_str` 会点名抛「缺 username/token」，那是诚实失败；
    把它折成 none 才是 D378 那族「填了、被丢掉、结果照报成功」。

    `apiKey` / `oauth2` / `mutualTLS` **不凭空造 auth**：请求级 schema 的 Literal 只有
    none/basic/bearer（`schemas.RequestAuth`），硬塞收不下的类型会把整条导入打成 422。
    导出端与读回端用同一对方案名（`export_services._AUTH_SCHEMES`），不写两份表。
    """
    reqs = op.get("security")
    if not isinstance(reqs, list):
        return None
    schemes = root.get("components")
    schemes = schemes.get("securitySchemes") if isinstance(schemes, dict) else None
    if not isinstance(schemes, dict):
        return None
    for req in reqs:
        if not isinstance(req, dict):
            continue
        for name, scopes in req.items():
            if not isinstance(scopes, list):
                continue  # 规范：Scope Object 的值是数组（http/apiKey 必须为空数组），不是就当没写
            scheme = schemes.get(name)
            if not isinstance(scheme, dict) or scheme.get("type") != "http":
                continue
            scheme_name = scheme.get("scheme")
            lowered = scheme_name.lower() if isinstance(scheme_name, str) else ""
            if lowered in ("basic", "bearer"):
                return {"type": lowered, "config": {}}
    return None


# —————————————————————— OpenAPI 3 ——————————————————————

def _openapi_base(doc: dict[str, Any]) -> str:
    servers = doc.get("servers")
    if isinstance(servers, list) and servers and isinstance(servers[0], dict):
        u = str(servers[0].get("url") or "")
        if u:
            return u.rstrip("/")
    return "${base_url}"  # 无 servers：留平台变量位，导入后可编辑（不编造绝对域名）


def _content_body(content: Any, root: dict[str, Any], errors: list[str], where: str) -> dict[str, Any]:
    """OpenAPI/Swagger 的 content map → §7.1 body（json/text/form；示例值取一层展开后的）。"""
    if not isinstance(content, dict):
        return {"type": "none"}
    if "application/json" in content:
        ex = _example_of_media(content["application/json"], root, errors, where)
        return {"type": "json", "content": json.dumps(ex, ensure_ascii=False) if ex is not None else None}
    if "application/x-www-form-urlencoded" in content:
        ex = _example_of_media(content["application/x-www-form-urlencoded"], root, errors, where)
        if isinstance(ex, dict):
            return {"type": "form", "content": "&".join(f"{k}={v}" for k, v in ex.items())}
        return {"type": "form", "content": None}
    if "multipart/form-data" in content:
        # D489 与 export_services._content_entry 互逆：字段表在 §7.1 里存紧凑 JSON 的 pairs 列表
        # （`[["k","v"]]`，即浏览器 `JSON.stringify` 的原样输出），OpenAPI 侧只能表达成对象 example，
        # 所以这里把对象摊回 pairs，序列化交给 `form_data_table_json`（与导出侧同一把尺——
        # 往返自证钉的是逐字段 `==`，差一个空格就是红的）。
        ex = _example_of_media(content["multipart/form-data"], root, errors, where)
        if isinstance(ex, dict):
            return {"type": "form-data",
                    "content": form_data_table_json([[k, v] for k, v in ex.items()])}
        return {"type": "form-data", "content": None}
    for mime, media in content.items():
        if isinstance(media, dict) and (mime.startswith("text/") or mime == "application/xml"):
            ex = _example_of_media(media, root, errors, where)
            return {"type": "text", "content": None if ex is None else str(ex)}
    return {"type": "none"}


def _parse_openapi_like(text: str, *, v3: bool) -> ParseOutcome:
    """OpenAPI3 与 Swagger2 的 paths 部分同构，只差 base 与 requestBody/parameters 形状。"""
    out = ParseOutcome()
    doc, err = _load(text)
    if err is not None or doc is None:  # 双保险成对出现（_load 的契约），分开写会让 mypy 留 None
        out.errors.append(err or "内容无法解析")
        return out
    if v3 and not str(doc.get("openapi", "")).startswith("3"):
        out.errors.append("不是 OpenAPI3 文档：缺 openapi: 3.x 版本字段")
        return out
    if not v3 and str(doc.get("swagger", "")) != "2.0":
        out.errors.append("不是 Swagger2 文档：缺 swagger: \"2.0\" 字段")
        return out
    base = _openapi_base(doc) if v3 else _swagger2_base(doc)
    paths = doc.get("paths")
    if paths is None:
        out.errors.append("文档缺 paths 字段：没有任何接口可导入")
        return out
    if not isinstance(paths, dict):
        out.errors.append("paths 应为对象，收到 " + type(paths).__name__)
        return out
    if not paths:
        out.errors.append("paths 为空对象：文档里一个接口都没有")
        return out
    for raw_path, item in paths.items():
        where = f"paths[{raw_path}]"
        if not isinstance(item, dict):
            out.errors.append(f"{where}：路径项应为对象，已忽略")
            continue
        raw_shared = item.get("parameters")
        shared: list[Any] = raw_shared if isinstance(raw_shared, list) else []
        for method, op in item.items():
            if method.upper() not in _METHOD_SET:
                continue  # parameters/servers/$ref 等非操作键
            if not isinstance(op, dict):
                out.errors.append(f"{where}.{method}：操作应为对象，已忽略")
                continue
            _openapi_op(out, doc, base, str(raw_path), method.upper(), op, shared, v3)
    return out


def _openapi_op(out: ParseOutcome, root: dict[str, Any], base: str, path: str, method: str,
                op: dict[str, Any], shared_params: list[Any], v3: bool) -> None:
    where = f"{method} {path}"
    params: list[list[str]] = []
    headers: list[list[str]] = []
    # REST 参数表：只有导出名单（x-tp-path-params）里的名字才建行，名单给行序（D494）。
    carried = op.get("x-tp-path-params")
    path_rows: dict[str, list[str]] = {}
    wanted = [n for n in carried if isinstance(n, str)] if isinstance(carried, list) else []
    # 路径级 + 操作级 parameters 合并（Swagger2 的 body/formData 走单独通道）
    body: dict[str, Any] | None = None
    for p in [x for x in shared_params if isinstance(x, dict)] + \
             [x for x in (op.get("parameters") or []) if isinstance(x, dict)]:
        p = _expand(p, root, out.errors, where)
        loc, nm = p.get("in"), p.get("name")
        if loc == "path" and isinstance(nm, str):
            # 名单里没有 = 外来文档的路径参数，URL 里本来就有 `{名称}`、值本来为空 ⇒ 不凭空长键。
            if nm in wanted:
                v = p.get("value", p.get("example"))
                if v is None and isinstance(p.get("schema"), dict):
                    v = _sample_from_schema(p["schema"])
                path_rows[nm] = pair_wide(nm, "" if v is None else str(v), **_path_param_meta(p))
        elif loc == "query" and isinstance(nm, str):
            v = p.get("value", p.get("example"))  # Swagger2: value；OpenAPI3: 顶层 example
            if v is None:
                v = _sample_from_schema(p.get("schema") or p.get("items"))
            if v is None:
                v = p.get("default")  # Swagger2 把默认值直接挂在参数上
            params.append(pair_wide(nm, "" if v is None else str(v), **_pair_meta(p)))
        elif loc == "header" and isinstance(nm, str):
            v = p.get("value", p.get("example"))
            if v is None:
                v = _sample_from_schema(p.get("schema"))
            if v is None:
                v = p.get("default")
            headers.append(pair_wide(nm, "" if v is None else str(v), **_pair_meta(p)))
        elif loc == "body":  # Swagger2 的 body 参数
            ex = _sample_from_schema(_expand(p.get("schema"), root, out.errors, where))
            body = {"type": "json", "content": json.dumps(ex, ensure_ascii=False) if ex is not None else None}
        elif loc == "formData":  # Swagger2 表单：schema 或 参数自带的 name+default 都收
            ex = _sample_from_schema(_expand(p.get("schema"), root, out.errors, where))
            if not isinstance(ex, dict):
                v = p.get("default", p.get("example"))
                ex = {str(nm): v} if v is not None else None
            body = ({"type": "form", "content": "&".join(f"{k}={v}" for k, v in ex.items())}
                    if isinstance(ex, dict) and ex else {"type": "form", "content": None})
    if v3 and isinstance(op.get("requestBody"), dict):
        rb = _expand(op["requestBody"], root, out.errors, where)
        body = _content_body(rb.get("content"), root, out.errors, where)
    name = str(op.get("summary") or op.get("operationId") or f"{method} {path}")
    # 表里的行序按导出名单排（深比对是列表比对，parameters 数组顺序无语义）。
    path_params = [path_rows[n] for n in wanted if n in path_rows]
    req = _request_obj(method, base + path, params=params, headers=headers, body=body,
                       path_params=path_params, auth=_security_auth(op, root),
                       **_extension_overrides(op))
    # T5 导出往返：timeout_ms/assertions 在 OpenAPI 没有概念位，导出端用 x-tp-* 扩展携带，
    # 这里逐字读回——删掉这两行镜像，导出→导入的 §7.1 深比对必红（test_api_export 钉住）。
    tmo = op.get("x-tp-timeout-ms")
    if isinstance(tmo, int) and not isinstance(tmo, bool) and 1 <= tmo <= 120000:
        req["timeout_ms"] = tmo
    assertions = op.get("x-tp-assertions")
    if isinstance(assertions, list) and assertions:
        req["assertions"] = assertions
    out.items.append(ImportItem(
        name=name[:200], method=method, path=path,
        request=req,
        source_ref=str(op.get("operationId") or where),
    ))


def parse_openapi3(text: str) -> ParseOutcome:
    return _parse_openapi_like(text, v3=True)


def parse_swagger2(text: str) -> ParseOutcome:
    return _parse_openapi_like(text, v3=False)


def _swagger2_base(doc: dict[str, Any]) -> str:
    host = str(doc.get("host") or "")
    base_path = str(doc.get("basePath") or "")
    schemes = doc.get("schemes")
    scheme = str(schemes[0]) if isinstance(schemes, list) and schemes else "http"
    if not host:
        return "${base_url}" + (base_path if base_path != "/" else "")
    return f"{scheme}://{host}" + (base_path.rstrip("/") if base_path != "/" else "")


# —————————————————————— Postman（v2.0/v2.1 与 v1，item[] 递归）——————————————————————

def _postman_version(doc: dict[str, Any]) -> str:
    info = doc.get("info")
    schema = info.get("schema", "") if isinstance(info, dict) else ""
    if "v2.1" in str(schema):
        return "v2.1"
    if "v2.0" in str(schema):
        return "v2.0"
    # v1 没有 info.schema（老导出有 id/order 这类顶层键）
    if isinstance(doc.get("item"), list):
        return "v1"
    return "unknown"


def _url_path(raw: str) -> str:
    """完整 URL → 路径部分：去 scheme://host、去 query；{{var}} 主机前缀也剥掉。"""
    rest = raw
    if "://" in rest:
        rest = rest.split("://", 1)[1]
        rest = "/" + rest.split("/", 1)[1] if "/" in rest else "/"
    qpos = rest.find("?")
    if qpos >= 0:
        rest = rest[:qpos]
    # {{baseUrl}}/orders → /orders：占位主机段不进冲突键（真实主机进 §7.1 的 url 字段）
    if rest.startswith("{{"):
        end = rest.find("}}")
        if end >= 0:
            rest = rest[end + 2:]
    return rest if rest.startswith("/") else "/" + rest


def _postman_url(url: Any) -> tuple[str, list[list[str]], str]:
    """Postman url（串或对象）→ (冲突路径, query [[k,v]], 原始串)。{{var}} 原样保留。"""
    raw = ""
    pairs: list[list[str]] = []
    if isinstance(url, str):
        raw = url
    elif isinstance(url, dict):
        raw = str(url.get("raw") or "")
        q = url.get("query")
        if isinstance(q, list):
            pairs = [[str(x.get("key", "")), str(x.get("value", ""))]
                     for x in q if isinstance(x, dict) and x.get("key")]
    if not pairs:
        qs = raw.split("?", 1)[1] if "?" in raw else ""
        pairs = [kv.split("=", 1) + [""] for kv in qs.split("&") if kv] if qs else []
    return _url_path(raw), [[k, v] for k, v in pairs], raw


def _postman_body(body: Any, errors: list[str], where: str) -> dict[str, Any]:
    if not isinstance(body, dict):
        return {"type": "none"}
    mode = body.get("mode")
    if mode == "raw":
        raw = str(body.get("raw") or "")
        lang = str((body.get("options") or {}).get("raw", {}).get("language", "")) if isinstance(body.get("options"), dict) else ""
        if lang == "json" or (raw[:1] in "{["):
            try:
                json.loads(raw) if raw else None
                return {"type": "json", "content": raw or None}
            except json.JSONDecodeError:
                errors.append(f"{where}：raw 体标称 JSON 但解析失败，按 text 导入")
        return {"type": "text", "content": raw or None}
    if mode == "urlencoded":
        pairs = body.get("urlencoded")
        cells = [f"{x.get('key')}={x.get('value', '')}" for x in pairs
                 if isinstance(x, dict) and x.get("key")] if isinstance(pairs, list) else []
        return {"type": "form", "content": "&".join(cells) if cells else None}
    if mode == "formdata":
        pairs = body.get("formdata")
        cells = [f"{x.get('key')}={x.get('value', '')}" for x in pairs
                 if isinstance(x, dict) and x.get("key") and x.get("type") != "file"] if isinstance(pairs, list) else []
        if isinstance(pairs, list) and any(isinstance(x, dict) and x.get("type") == "file" for x in pairs):
            errors.append(f"{where}：formdata 含文件字段，一期 body.files 未开，文件字段已忽略")
        return {"type": "form", "content": "&".join(cells) if cells else None}
    if mode in (None, ""):
        return {"type": "none"}
    errors.append(f"{where}：不支持的 body 模式 {mode}（按无体导入）")
    return {"type": "none"}


def _postman_walk(out: ParseOutcome, items: Any, trail: str, root_name: str) -> None:
    """item[] 递归：folder 是带子 item[] 的节点；坏节点报人话进 errors。"""
    if not isinstance(items, list):
        out.errors.append(f"{trail or root_name or '集合'}：item 应为数组，收到 {type(items).__name__}（该层已跳过）")
        return
    for node in items:
        if not isinstance(node, dict):
            out.errors.append(f"{trail or '集合'}：folder 里有条目不是对象，已忽略")
            continue
        name = str(node.get("name") or "(未命名)")
        where = f"{trail}{trail and ' / '}{name}"
        if isinstance(node.get("item"), list):  # folder：递归进去
            _postman_walk(out, node["item"], where, root_name)
            continue
        req = node.get("request")
        if req is None:
            out.errors.append(f"{where}：条目没有 request 字段，已忽略")
            continue
        if isinstance(req, str):
            req = {"method": "GET", "url": req}
        if not isinstance(req, dict):
            out.errors.append(f"{where}：request 应为对象或 URL 串，收到 {type(req).__name__}，已忽略")
            continue
        method = str(req.get("method") or "GET").upper()
        if method not in _METHOD_SET:
            out.errors.append(f"{where}：不支持的 HTTP 方法 {method}，已忽略")
            continue
        path, params, raw_url = _postman_url(req.get("url"))
        headers = _pair_list(req.get("header"), "header", where, out.errors)
        out.items.append(ImportItem(
            name=name[:200], method=method, path=path or "/",
            request=_request_obj(method, raw_url or path, params=params, headers=headers,
                                 body=_postman_body(req.get("body"), out.errors, where)),
            source_ref=f"{root_name} / {where}" if root_name else where,
        ))


def parse_postman(text: str) -> ParseOutcome:
    out = ParseOutcome()
    doc, err = _load(text)
    if err is not None or doc is None:  # 双保险成对出现（_load 的契约），分开写会让 mypy 留 None
        out.errors.append(err or "内容无法解析")
        return out
    version = _postman_version(doc)
    if version == "unknown":
        out.errors.append("不是可识别的 Postman 集合（缺 v2.0/v2.1 的 info.schema，也没有 v1 的 item[]）")
        return out
    raw_info = doc.get("info")
    info: dict[str, Any] = raw_info if isinstance(raw_info, dict) else {}
    root_name = str(info.get("name") or doc.get("name") or "")
    _postman_walk(out, doc.get("item"), "", root_name)
    if not out.items and not out.errors:
        out.errors.append("集合里没有任何带 request 的条目")
    return out


# —————————————————————— HAR（浏览器录制，D347 / §A15）——————————————————
# 只落接口定义（§7.1 请求对象），不做 HAR→场景结构（导入器只产 ApiDefinition，A15 的
# 第二腿「吃 MS 自有导出包」另裁不做）。每个 entry 一条接口：method + url 拆成冲突路径 +
# query；headers 丢 Host（url 已含）其余保留；postData 按 mimeType 归到 json/form/text。

def _har_url_split(raw: str) -> str:
    """完整 URL → 冲突键用的路径部分：去 scheme://host、去 query。"""
    rest = raw
    if "://" in rest:
        hostpart = rest.split("://", 1)[1]
        slash = hostpart.find("/")
        rest = hostpart[slash:] if slash >= 0 else ""
    qpos = rest.find("?")
    if qpos >= 0:
        rest = rest[:qpos]
    return rest if rest.startswith("/") else "/" + rest


def _har_body(post: Any, errors: list[str], where: str) -> dict[str, Any]:
    if not isinstance(post, dict):
        return {"type": "none"}
    mime = str(post.get("mimeType") or "")
    text_val = str(post["text"]) if post.get("text") is not None else None
    if "json" in mime:
        # 显式 json mime：原样保留 raw 体（不丢用户写的东西）；解析失败只报人话、类型仍 json。
        if text_val:
            try:
                json.loads(text_val)
            except json.JSONDecodeError:
                errors.append(f"{where}：postData 标称 JSON 但解析失败，原样保留（按 json 导入）")
        return {"type": "json", "content": text_val}
    if "urlencoded" in mime:
        return {"type": "form", "content": text_val}
    return {"type": "text", "content": text_val}


def parse_har(text: str) -> ParseOutcome:
    out = ParseOutcome()
    doc, err = _load(text)
    if err is not None or doc is None:
        out.errors.append(err or "内容无法解析")
        return out
    log = doc.get("log")
    if not isinstance(log, dict):
        out.errors.append("不是 HAR 文档：缺 log 字段（HAR 根形是 {log: {entries: []}}）")
        return out
    entries = log.get("entries")
    if entries is None:
        out.errors.append("HAR 缺 log.entries：没有可导入的请求")
        return out
    if not isinstance(entries, list):
        out.errors.append("log.entries 应为数组，收到 " + type(entries).__name__)
        return out
    if not entries:
        out.errors.append("log.entries 为空：HAR 里没有任何请求")
        return out
    for i, e in enumerate(entries):
        where = f"entries[{i}]"
        if not isinstance(e, dict):
            out.errors.append(f"{where}：条目应为对象，已忽略")
            continue
        req = e.get("request")
        if not isinstance(req, dict):
            out.errors.append(f"{where}：缺 request 字段，已忽略")
            continue
        method = str(req.get("method") or "GET").upper()
        if method not in _METHOD_SET:
            out.errors.append(f"{where}：不支持的 HTTP 方法 {method}，已忽略")
            continue
        url = str(req.get("url") or "")
        if not url:
            out.errors.append(f"{where}：缺 url，已忽略")
            continue
        path = _har_url_split(url)
        qs = req.get("queryString")
        params = _pair_list(qs, "queryString", where, out.errors) if isinstance(qs, list) else []
        headers: list[list[str]] = []
        raw_headers = req.get("headers")
        if isinstance(raw_headers, list):
            for h in raw_headers:
                if isinstance(h, dict) and isinstance(h.get("name"), str):
                    if h["name"].lower() == "host":
                        continue  # url 已含 host，重复进 §7.1 headers 是噪音
                    headers.append([h["name"], "" if h.get("value") is None else str(h.get("value"))])
        out.items.append(ImportItem(
            name=(method + " " + path)[:200], method=method, path=path or "/",
            request=_request_obj(method, url, params=params, headers=headers,
                                 body=_har_body(req.get("postData"), out.errors, where)),
            source_ref=f"HAR {where} / {url}",
        ))
    return out
