"""C2 Phase 2.4：HAR 导入（保真矩阵版）——importers.parse_har 的增强同级实现。

同级模块关系与 importer_postman 相同：url 拆分/postData 归类复用 importers 的
`_har_url_split`/`_har_body`（只读单文件，import 不复制），此处增强两件事：

1. **Authorization 头提取为鉴权**：录制文件里的 `Authorization: Basic xxx` /
   `Bearer xxx` 抽成 §7.1 auth（basic 的 base64 解回 username/password，与
   shared/request_auth.py 消费键一致），并从 headers 里去掉——留着的后果是
   「改了 auth 面板但真正发出去的还是旧 header」，两层各说各话。解不出来的
   （非标准 base64、缺冒号、Signature/AWS4 等别的 scheme）原样保留成 header 并 note。
2. **保真矩阵逐条报**（`FIDELITY_MATRIX`，级别：支持/降级/忽略/拒绝）。

分级依据（业主口径「导入后少了 30 个接口」是最坏失败模式）：
会让**接口条目**消失的一律「拒绝」且逐条进 errors；只丢**接口之外的面**
（响应样例、计时、cookies 数组）的用「忽略」+ 按文件聚合计数——响应样例
逐条报会把错误列表刷得和 entry 一样长，预览页反而没人看；计数在，口径就不瞎。

炸弹口径：JSON 走 stdlib json（C 实现自带递归保护），RecursionError 捕获成人话；
体积上限在 service 层（粘贴 4MB / URL 拉取 2MB）。

错误消息与 importers.parse_har 逐字兼容（服务级测试钉同一批消息与计数），
新消息只出现在增强路径（鉴权提取、cookies 计数、postData.params 回落）。
"""
from __future__ import annotations

import base64
import binascii
from typing import Any

from app.modules.api_test.importers import (
    _METHOD_SET,
    ImportItem,
    ParseOutcome,
    _har_body,
    _har_url_split,
    _load,
    _pair_list,
    _request_obj,
)

FIDELITY_MATRIX: dict[str, tuple[str, str]] = {
    "entry.request.method": ("支持", "7 个标准 HTTP 方法直进 §7.1"),
    "entry.request.method(非7法)": ("拒绝", "§7.1 method 是 7 值 Literal：整条 entry 不落库，但逐条点名 method 报出（绝不静默丢条目）"),
    "entry(缺 request/url)": ("拒绝", "没有请求就没有接口：整条不落库并点名 entries[i]（它本来就不是接口，不是导入丢了数据）"),
    "entry.request.url": ("支持", "绝对 URL 原样进 url 字段；冲突键取路径段（去 scheme://host/query）"),
    "entry.request.queryString": ("支持", "[{name,value}] → §7.1 params；缺省时不回落 raw query（录制里两者同源）"),
    "entry.request.headers": ("支持", "[{name,value}] → §7.1 headers"),
    "entry.request.headers.Host": ("忽略", "url 已含 host，重复进 headers 是噪音（每例一条都不算丢接口）"),
    "entry.request.headers.Authorization": ("支持", "Basic/Bearer 抽成 §7.1 auth 并从 headers 摘除；其它 scheme 原样留 header 并 note"),
    "entry.request.cookies": ("忽略", "§7.1 无 cookiejar 概念位；会话 cookie 逐条导入反而易被当成固定凭据误用，按文件计数报告"),
    "entry.request.postData.json": ("支持", "mimeType 含 json：原样保留 raw（解析失败只报人话、类型仍 json）"),
    "entry.request.postData.urlencoded": ("支持", "text 直取；缺 text 时用 postData.params 数组拼回 form"),
    "entry.request.postData.multipart": ("降级", "params 里的文本字段拼成 form；文件段（value 缺省带 fileName）一期 body.files 未开，逐条 note"),
    "entry.request.postData.其它mime": ("支持", "按 text 导入（text/plain、application/xml 等到 text 的归类与 importers 一致）"),
    "entry.request.postData.params.file": ("降级", "multipart 文件段无本地内容可导（HAR 不存二进制），按无该字段导入并 note"),
    "entry.response": ("忽略", "响应样例不是接口定义，导入只落请求面；按文件聚合计数（逐条报会淹没预览列表）"),
    "entry.timings/cache/pageId": ("忽略", "录制元数据（计时/缓存/页面归属）没有 §7.1 概念位，矩阵声明即口径"),
    "log.pages/creator": ("忽略", "录制器侧信息，与接口定义无关"),
}


def _auth_from_header(headers: list[list[str]], where: str,
                      errors: list[str]) -> tuple[dict | None, list[list[str]]]:
    """Authorization 头 → (§7.1 auth 或 None, 剩余 headers)。抽得出才摘除，抽不出原样保留。"""
    kept: list[list[str]] = []
    found: list[list[str]] = []
    for h in headers:
        if h[0].lower() == "authorization":
            found.append(h)
        else:
            kept.append(h)
    if not found:
        return None, kept
    if len(found) > 1:
        errors.append(f"{where}：出现 {len(found)} 个 Authorization 头，鉴权无法唯一确定，全部按普通 header 保留")
        return None, headers
    value = found[0][1].strip()
    scheme, _, rest = value.partition(" ")
    scheme_l = scheme.lower()
    if scheme_l == "basic" and rest:
        try:
            decoded = base64.b64decode(rest, validate=True).decode("utf-8", errors="strict")
        except (binascii.Error, ValueError):
            errors.append(f"{where}：Authorization Basic 的 base64 解不开，按普通 header 保留")
            return None, headers
        if ":" not in decoded:
            errors.append(f"{where}：Authorization Basic 解码后缺 user:pass 分隔冒号，按普通 header 保留")
            return None, headers
        user, _, pwd = decoded.partition(":")
        return {"type": "basic", "config": {"username": user, "password": pwd}}, kept
    if scheme_l == "bearer" and rest:
        return {"type": "bearer", "config": {"token": rest}}, kept
    errors.append(f"{where}：Authorization {scheme} 方案暂不支持抽成鉴权（只认 Basic/Bearer），原样保留为 header")
    return None, headers


def _har_body_ext(post: Any, errors: list[str], where: str) -> dict[str, Any]:
    """importers._har_body 的增强：urlencoded/multipart 缺 text 时用 params 数组回落。"""
    if isinstance(post, dict):
        mime = str(post.get("mimeType") or "")
        params = post.get("params")
        has_text = post.get("text") is not None
        if isinstance(params, list) and params and not has_text:
            cells: list[str] = []
            dropped_files = 0
            for x in params:
                if not isinstance(x, dict) or not x.get("name"):
                    continue
                if x.get("value") is None:  # HAR 约定：文件段没有 value（二进制没录进文本档）
                    dropped_files += 1
                    continue
                cells.append(f"{x['name']}={x['value']}")
            kind = "form" if ("urlencoded" in mime or "multipart" in mime) else "text"
            if dropped_files:
                errors.append(f"{where}：postData 含 {dropped_files} 个文件字段，HAR 不存二进制内容且一期 body.files 未开，已忽略")
            if cells:
                if kind == "form":
                    return {"type": "form", "content": "&".join(cells)}
                errors.append(f"{where}：postData.params 只在 urlencoded/multipart 下拼回正文，当前 mime「{mime}」按无体导入")
                return {"type": "none"}
            if "multipart" in mime:
                errors.append(f"{where}：multipart 正文只有文件段，无可导入内容，按无体导入")
                return {"type": "none"}
    return _har_body(post, errors, where)


def parse(text: str) -> ParseOutcome:
    """HAR → ParseOutcome（保真矩阵版；消息与 importers 版逐字兼容）。"""
    out = ParseOutcome()
    try:
        doc, err = _load(text)
    except RecursionError:  # stdlib json 对病态嵌套的兜底（docstring 的炸弹口径兑现处）
        out.errors.append("JSON 嵌套深到解析器上限（疑似生成/损坏文件），已拒绝")
        return out
    if err is not None or doc is None:  # 双保险成对出现（_load 的契约）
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
    n_resp = 0      # 响应样例计数（聚合报，见矩阵 entry.response 行）
    n_cookie = 0    # cookie 数组计数（聚合报）
    for i, e in enumerate(entries):
        where = f"entries[{i}]"
        if isinstance(e, dict) and e.get("response") is not None:
            n_resp += 1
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
        raw_headers = req.get("headers")
        headers: list[list[str]] = []
        if isinstance(raw_headers, list):
            for h in raw_headers:
                if isinstance(h, dict) and isinstance(h.get("name"), str):
                    if h["name"].lower() == "host":
                        continue  # url 已含 host，重复进 §7.1 headers 是噪音
                    headers.append([h["name"], "" if h.get("value") is None else str(h.get("value"))])
        auth, headers = _auth_from_header(headers, where, out.errors)
        cookies = req.get("cookies")
        if isinstance(cookies, list):
            n_cookie += sum(1 for c in cookies if isinstance(c, dict) and c.get("name"))
        obj = _request_obj(method, url, params=params, headers=headers,
                           body=_har_body_ext(req.get("postData"), out.errors, where))
        if auth is not None:
            obj["auth"] = auth
        out.items.append(ImportItem(
            name=(method + " " + path)[:200], method=method, path=path or "/",
            request=obj,
            source_ref=f"HAR {where} / {url}",
        ))
    if n_resp:
        out.errors.append(f"已忽略 {n_resp} 条录制的响应样例：导入只落请求面（接口定义不含响应），这不是丢接口")
    if n_cookie:
        out.errors.append(f"已忽略 {n_cookie} 个 cookie：§7.1 无 cookiejar 概念位，会话 cookie 不作固定凭据导入；需要时用 header/变量表达")
    return out
