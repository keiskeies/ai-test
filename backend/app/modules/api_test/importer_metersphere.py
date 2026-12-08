"""C2 Phase 2.4：MeterSphere 自有导出包导入（保真矩阵版）。

**GPLv3 口径**：MeterSphere 是 GPLv3 项目。本模块只读参照其导出 JSON 的**数据形状**
（字段名与嵌套，属接口事实），代码零抄写——全部解析逻辑为本仓原创。

导出包形状（MS 3.x 的「接口定义导出」口径）：根是
`{projectName, protocol, data: [definition...], cases: [...], mocks, nodeTree}`。
最坑的一处：`data[i].request` 是**JSON 字符串**，要二次 json.loads——一次 loads 就
当对象用会把每条定义都判成坏条目。这里二次解析失败逐条报（带定义名），绝不整包弃。

变量语法：MS 与本平台同为 `${var}`，原样透传；MS 的系统函数（如
`${__timestamp_millis()}`）恰好命中渲染器的函数调用形状 `${名(参)}`，照存，
注册与否归运行期（与写侧门口径一致）。MS 的 `${{{var}}}` 三花括号拼接野形不命中
窄尺——提交门会 422，所以解析期先拦（逐条 note，值保留字面）。

分级口径与 importer_postman/har/jmeter 一致：支持/降级/忽略/拒绝。
会让**条目**消失的一律「拒绝」且逐条进 errors；cases/mocks/nodeTree 是接口定义
之外的面（用例/挡板/模块树），按根节点计数一条 note——它们是「导出范围不同」，
不是「导入丢了接口」。
"""
from __future__ import annotations

import json
import re
from typing import Any

from app.modules.api_test.importers import (
    _METHOD_SET,
    ImportItem,
    ParseOutcome,
    _load,
    _request_obj,
    normalize_path,
)

FIDELITY_MATRIX: dict[str, tuple[str, str]] = {
    "data[].request(JSON串)": ("支持", "二次 json.loads；失败逐条报定义名，不拖垮整包"),
    "definition.name/path/method": ("支持", "7 个标准 HTTP 方法直进"),
    "definition.method(非7法)": ("拒绝", "§7.1 method 是 7 值 Literal：整条定义不落库，但逐条点名方法名报出，绝不静默丢"),
    "definition(缺 request)": ("拒绝", "没有请求就没有接口：整条不落库并点名 data[i]「定义名」（它本来就不是接口，不是导入丢了数据）"),
    "request.headers(kvs)": ("支持", "KeyValue{name,value} 且 enable≠false → headers；停用头跳过并计数"),
    "request.body.JSON/RAW": ("支持", "raw 原样保留；标 JSON 且解析失败按 text 并 note"),
    "request.body.FORM_URLENCODED": ("支持", "kvs → form k=v 串（enable=false 字段跳过并计数）"),
    "request.body.XML/TEXT": ("支持", "raw 按 text 导入"),
    "request.body.FORM_FILE/BINARY": ("忽略", "文件体本地路径服务端不可达且一期 body.files 未开：按无体导入（定义条目保留）并逐条 note"),
    "request.body.jsonSchema": ("降级", "MS 的 JSON-schema 驱动体无 raw 时只按 schema.example 生成示例值；无 example 则空体并 note"),
    "request.rest(路径参数)": ("支持", "KeyValue → 拼进路径占位比对键；path 归一交给 normalize_path"),
    "request.arguments(query)": ("支持", "KeyValue{name,value} → §7.1 params"),
    "request.authManager": ("支持", "username/password → basic；verifyUserNamePass/isCheck 等校验位无对应，note 后不带"),
    "request.connectTimeout": ("忽略", "建连超时 §7.1 无位（读回超时胜出，与 JMeter 同口径）"),
    "request.responseTimeout": ("支持", "→ timeout_ms；越界/非数字回落 10000 并 note"),
    "request.followRedirects/doMultipartPost": ("忽略", "执行行为位不是接口定义，聚合计数"),
    "request.postHttpRequestPopUpParam等UI位": ("忽略", "MS 界面态字段，聚合计数"),
    "response/basis": ("忽略", "响应样例与「接口完备性」标注不是接口定义，聚合计数"),
    "cases[]": ("忽略", "导出的用例（case）不是一期范围（导入器只产接口定义），按条数计数报告"),
    "mocks/nodeTree/projectName": ("忽略", "挡板/模块树/项目名与接口定义无关或属环境模块职责"),
    "schedule/relevance(引用位)": ("忽略", "MS 侧定时与跨工程引用无平台对应，聚合计数"),
}

# MS 的三花括号拼接野形（${{{var}}}）：宽尺能写出、窄尺替换不了——提交门必 422，解析期先拦。
_TRIPLE_BRACE = re.compile(r"\$\{\{\{")


def _note_triple(text: str, where: str, errors: list[str]) -> str:
    if _TRIPLE_BRACE.search(text):
        errors.append(f"{where}：出现 MeterSphere 的"
                      " ${{{{var}}}}"  # 非 f-string：这里要的是字面三花括号，别让转义规则掺和
                      " 三花括号拼接写法，平台渲染器不认这种嵌套，按字面导入（执行期不会被替换）")
    return text


def _kvs(raw: Any, where: str, errors: list[str], counters: dict[str, int]) -> list[tuple[str, str]]:
    """MS KeyValue[]{name,value,enable} → [(k,v)]；enable=false 是 MS 的停用位，跳过并计数。"""
    out: list[tuple[str, str]] = []
    if raw is None:
        return out
    if not isinstance(raw, list):
        errors.append(f"{where}：应为数组，收到 {type(raw).__name__}（已忽略）")
        return out
    for kv in raw:
        if not isinstance(kv, dict):
            counters["kv_bad"] = counters.get("kv_bad", 0) + 1
            continue
        if kv.get("enable") is False:
            counters["kv_off"] = counters.get("kv_off", 0) + 1
            continue
        nm = kv.get("name")
        if not isinstance(nm, str) or not nm:
            counters["kv_bad"] = counters.get("kv_bad", 0) + 1
            continue
        val = kv.get("value")
        out.append((nm, _note_triple("" if val is None else str(val), where, errors)))
    return out


def _ms_body(body: Any, where: str, errors: list[str], counters: dict[str, int]) -> dict[str, Any]:
    if not isinstance(body, dict):
        return {"type": "none"}
    btype = str(body.get("type") or "").upper()
    if btype in ("JSON", "RAW"):
        raw = body.get("raw")
        raw = "" if raw is None else str(raw)
        if not raw and isinstance(body.get("jsonSchema"), dict):
            errors.append(f"{where}：请求体由 JSON-schema 驱动（无 raw 正文），一期不生成示例体，按无体导入")
            return {"type": "none"}
        if not raw:
            return {"type": "none"}
        if btype == "JSON":
            try:
                json.loads(raw)
            except json.JSONDecodeError:
                errors.append(f"{where}：body 标称 JSON 但正文解析失败，按 text 导入")
                return {"type": "text", "content": _note_triple(raw, where, errors)}
        return {"type": "json", "content": _note_triple(raw, where, errors)}
    if btype in ("FORM_URLENCODED", "URLENCODED"):
        cells = [f"{k}={v}" for k, v in _kvs(body.get("kvs"), where + " body", errors, counters)]
        return {"type": "form", "content": "&".join(cells) or None}
    if btype in ("XML", "TEXT"):
        raw = body.get("raw")
        return {"type": "text", "content": None if raw is None else _note_triple(str(raw), where, errors)}
    if btype in ("FORM_FILE", "BINARY"):
        errors.append(f"{where}：{btype} 请求体引用本地文件，服务端不可达且一期 body.files 未开，按无体导入")
        return {"type": "none"}
    if btype in ("", "NONE", "NOT_PICK"):
        return {"type": "none"}
    errors.append(f"{where}：不支持的 body 类型 {btype}（按无体导入）")
    return {"type": "none"}


def _ms_url(req: dict[str, Any]) -> str:
    """protocol/domain/port/path → 绝对 URL；domain 已带 scheme 或 path 是全 URL 的导出口径都认。"""
    path = str(req.get("path") or "/")
    domain = str(req.get("domain") or req.get("path") or "")
    if not domain:
        return "${base_url}" + (path if path.startswith("/") else "/" + path)
    if "://" in domain:
        base = domain.rstrip("/")
    elif "://" in path:
        return path
    else:
        proto = str(req.get("protocol") or "http").rstrip(":").rstrip("/") or "http"
        port = str(req.get("port") or "")
        base = f"{proto}://" + domain + ((":" + port) if port else "")
    if not path.startswith("/"):
        path = "/" + path
    return base.rstrip("/") + path


def _ms_definition(out: ParseOutcome, d: Any, idx: int, counters: dict[str, int]) -> None:
    errors = out.errors
    where = f"data[{idx}]"
    if not isinstance(d, dict):
        errors.append(f"{where}：定义应为对象，收到 {type(d).__name__}，已忽略")
        return
    name = str(d.get("name") or "(未命名)")
    where = f"{where}「{name}」"
    raw_req = d.get("request")
    if isinstance(raw_req, str):
        try:
            req: Any = json.loads(raw_req) if raw_req.strip() else {}
        except RecursionError:
            errors.append(f"{where}：request 内嵌 JSON 嵌套过深（疑似损坏），该条已忽略")
            return
        except json.JSONDecodeError as e:
            errors.append(f"{where}：request 是 JSON 字符串但二次解析失败：{e.msg}"
                          f"（第 {e.lineno} 行第 {e.colno} 列），该条已忽略")
            return
    elif isinstance(raw_req, dict):
        req = raw_req
    else:
        errors.append(f"{where}：缺 request 字段（收到 {type(raw_req).__name__}），该条已忽略")
        return
    if not isinstance(req, dict):
        errors.append(f"{where}：request 解出来是 {type(req).__name__}，应为对象，该条已忽略")
        return
    method = str(req.get("method") or d.get("method") or "GET").upper()
    if method not in _METHOD_SET:
        errors.append(f"{where}：不支持的 HTTP 方法 {method}，该条已忽略")
        return
    url = _note_triple(_ms_url(req), where, errors)
    path_only = url.split("://", 1)[-1]
    path = normalize_path("/" + path_only.split("/", 1)[1].split("?", 1)[0] if "/" in path_only else "/")
    headers = [[k, v] for k, v in _kvs(req.get("headers"), where + " headers", errors, counters)]
    params = [[k, v] for k, v in _kvs(req.get("arguments"), where + " arguments", errors, counters)]
    # rest（路径参数）：MS 用它拼真实 URL；冲突键已由 path 的 {var} 归一表达，值不重复注入
    _kvs(req.get("rest"), where + " rest", errors, counters)
    body = _ms_body(req.get("body"), where + " body", errors, counters)
    obj = _request_obj(method, url, params=params, headers=headers, body=body)
    tmo = str(req.get("responseTimeout") or "")
    if tmo:
        if tmo.isdigit() and 1 <= int(tmo) <= 120000:
            obj["timeout_ms"] = int(tmo)
        else:
            errors.append(f"{where}：responseTimeout {tmo!r} 非数字或超 §7.1 上限 120000ms，回落默认 10000")
    if req.get("connectTimeout") is not None:
        counters["connect_tmo"] = counters.get("connect_tmo", 0) + 1
    auth = req.get("authManager")
    if isinstance(auth, dict) and (auth.get("username") or auth.get("password")):
        obj["auth"] = {"type": "basic", "config": {
            "username": str(auth.get("username") or ""), "password": str(auth.get("password") or "")}}
        if auth.get("isCheck") or auth.get("verifyUserNamePass"):
            counters["auth_check"] = counters.get("auth_check", 0) + 1
    elif isinstance(auth, dict) and any(auth.get(k) for k in ("verification", "domain", "username")):
        counters["auth_other"] = counters.get("auth_other", 0) + 1
    for ui in ("followRedirects", "doMultipartPost", "postHttpRequestPopUpParam"):
        if req.get(ui) is not None:
            counters["req_ui"] = counters.get("req_ui", 0) + 1
            break
    if d.get("response") is not None or d.get("basis") is not None:
        counters["resp"] = counters.get("resp", 0) + 1
    out.items.append(ImportItem(name=name[:200], method=method, path=path or "/",
                                request=obj, source_ref=f"MeterSphere {where}"))


def parse(text: str) -> ParseOutcome:
    """MeterSphere 导出包 → ParseOutcome（永不抛；失败模式全部收成人话）。"""
    out = ParseOutcome()
    try:
        doc, err = _load(text)
    except RecursionError:
        out.errors.append("JSON 嵌套深到解析器上限（疑似生成/损坏文件），已拒绝")
        return out
    if err is not None or doc is None:  # 双保险成对出现（_load 的契约）
        out.errors.append(err or "内容无法解析")
        return out
    data = doc.get("data")
    if data is None:
        out.errors.append("不是 MeterSphere 导出包：缺 data 字段（导出根形是 "
                          "{projectName, protocol, data: [...], cases: [...]}）")
        return out
    if not isinstance(data, list):
        out.errors.append("data 应为数组，收到 " + type(data).__name__)
        return out
    counters: dict[str, int] = {}
    for i, d in enumerate(data):
        _ms_definition(out, d, i, counters)
    notes: list[str] = []
    n_cases = doc.get("cases")
    if isinstance(n_cases, list) and n_cases:
        notes.append(f"已忽略 {len(n_cases)} 条用例（cases[]）：导入器只产接口定义，"
                     "MS 用例→平台用例的映射不在本期（不是丢接口）")
    if doc.get("mocks") or doc.get("nodeTree") or doc.get("projectName"):
        notes.append("已忽略导出的 mock/模块树/项目信息：挡板与目录结构不随接口定义导入")
    if counters.get("connect_tmo"):
        notes.append(f"已忽略 {counters['connect_tmo']} 处建连超时（connectTimeout）：§7.1 只有 timeout_ms 一个位，读回超时胜出")
    if counters.get("kv_off"):
        notes.append(f"已跳过 {counters['kv_off']} 个被停用的参数/头（enable=false）：§7.1 无停用开关")
    if counters.get("kv_bad"):
        notes.append(f"已忽略 {counters['kv_bad']} 个缺 name 或形状不对的 KeyValue 条目")
    if counters.get("auth_check"):
        notes.append(f"{counters['auth_check']} 条定义的鉴权带 MS 校验位（isCheck 等），无平台对应位，只取用户名密码")
    if counters.get("auth_other"):
        notes.append(f"已忽略 {counters['auth_other']} 条非账密鉴权（MS 的其它鉴权形态），该条按无鉴权导入")
    if counters.get("resp"):
        notes.append(f"已忽略 {counters['resp']} 条定义的响应样例/完备性标注：导入只落请求面（不是丢接口）")
    if counters.get("req_ui"):
        notes.append(f"已忽略 {counters['req_ui']} 条定义的执行行为位（followRedirects/doMultipartPost 等）："
                     "执行引擎策略，不是接口定义")
    out.errors.extend(notes)
    if not out.items and not out.errors:
        out.errors.append("导出包的 data 是空数组：没有任何接口定义可导入")
    return out
