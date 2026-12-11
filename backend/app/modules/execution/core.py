"""API 执行核（§8.1 api_case handler 的 1A 前身）：纯引擎无 DB，网络异常归一不抛。"""
from __future__ import annotations

import json
import ssl
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qsl

import httpx

from app.shared.assertions import ResponseView, evaluate
from app.shared.pairs import pair_enabled, pair_rows
from app.shared.request_auth import build_auth_kwargs
from app.shared.vars import render_deep

MAX_BODY_CHARS = 1_000_000  # Review Focus 2：超量截断 + truncated 标记
_TEXT_HINTS = ("json", "text", "xml", "html", "urlencoded", "javascript")


@dataclass
class RunResult:
    ok: bool                      # 网络层成功（发出去且收到响应）
    status: int | None
    headers: dict[str, str]
    body_text: str | None
    truncated: bool
    body_size: int
    elapsed_ms: int
    error: str | None
    assertions: list[dict] = field(default_factory=list)
    # 误报判定结论（D325）：{rule_names, rule_ids, subjects}，None = 未标误报。
    # 由调用方（api_test 的执行形状）写入，执行核自己不碰规则库——纯引擎无 DB。
    # 存名字而不是 bool：报告要能回答「凭哪条规则免罪的」。
    fake_error: dict | None = None
    # 提取器结论（D356）：{变量名: 值}，None = 这次执行压根没有提取器。
    # 与 fake_error 同族——都是「调用方写、执行核不判」的附加结论：执行核纯引擎无 DB，
    # 提取器挂在用例行上，只有 api_test 那层知道该不该跑。放这里而不是只放返回值，
    # 是为了让调试/运行两条出口从同一个对象里取到同一份值（两侧各读各的迟早对不上）。
    extracted: dict[str, str] | None = None
    # D368 A 腿：执行核真正发出去的那一份渲染结果（`render_deep` 的返回值，不是入参模板）。
    # 报告侧因此不必自己再渲染一遍 —— D352 计数器 / D353 `${__*}` 让 render 带上状态之后，
    # 「同一函数 + 同一输入必然同读数」就不成立了。网络失败时它 = 「本来要发出去的那一份」，
    # 与 `_send` 里 error 腿照旧写 detail.request 的既有口径一致（证据要留，结论另给）。
    sent_request: dict | None = None

    def passed(self) -> bool:
        return self.ok and all(a["passed"] for a in self.assertions)


def _is_text(content_type: str) -> bool:
    ct = (content_type or "").lower()
    return any(h in ct for h in _TEXT_HINTS)


def _is_pairs(x: Any) -> bool:
    """form body 的 pairs 列表形状：[[k, v], ...]（空列表也算，dict([]) = {}）。

    第二位之后允许还有槽位（字段表的「必填/描述」），与 `_multipart_fields` 同一读法——
    按 `len(p) == 2` 判会让宽一点的字段表掉进 `parse_qsl` 退回，把整张表当成 k=v&k=v 串重解。
    """
    return isinstance(x, list) and all(
        isinstance(p, (list, tuple)) and len(p) >= 2 for p in x)


def _multipart_fields(content: Any) -> list[tuple[str, tuple[None, str]]]:
    """form-data 的文本字段 → httpx `files=[(名, (None, 值))]`。

    为什么是 `files` 而不是 `data`：`data` 单独给永远编码成 x-www-form-urlencoded——
    httpx 只在存在 file 字段时才走 MultipartStream。而二元组 `(None, 值)` 让 filename 为空，
    `_multipart.FileField.render_headers` 的 `if self.filename` 不成立 ⇒ 不写 filename；
    `_guess_content_type(None)` 返回 None ⇒ 也不写那段的 Content-Type。发出去就是
    `Content-Disposition: form-data; name="x"` + 裸值，即一个普通文本表单段。

    字段形状与 form（urlencoded）同源：pairs 列表 / JSON 对象 / `k=v&k=v` 串都认，所以同一张
    字段表在两档之间切换不会读出另一副样子。第三位（必填）与第四位（描述）照 params 的口径
    忽略——它们是给界面的元信息，不是要发出去的东西；第五位（启用开关，D491）则**要**消费：
    关掉的字段不发（`pairs.pair_enabled`，与 headers/params 同一个开关口径）。

    本函数只解析、不判空：空字段表返回 []，「一个字段都没有要不要发」由 `_build_kwargs` 定。
    """
    raw = content
    if isinstance(raw, str):
        text = raw.strip()
        raw = None
        if text:
            try:
                raw = json.loads(text)
            except (ValueError, TypeError):
                raw = None
            if raw is None:
                raw = parse_qsl(text, keep_blank_values=True)
    if raw is None:
        return []
    if isinstance(raw, Mapping):
        items: list[Any] = list(raw.items())
    elif isinstance(raw, (list, tuple)):
        items = list(raw)
    else:
        raise ValueError("form-data 正文必须是字段表（pairs 列表 / JSON 对象 / k=v&k=v），实际是 "
                         + type(raw).__name__)
    out: list[tuple[str, tuple[None, str]]] = []
    for it in items:
        if not pair_enabled(it):
            continue  # 关掉的字段不发（D491）：与 headers/params 同一个开关，判据在权威里
        if not isinstance(it, (list, tuple)) or not it:
            raise ValueError('form-data 字段必须是 ["名","值"]，实际是 ' + repr(it)[:60])
        name = str(it[0]).strip()
        if not name:
            continue  # 没名字的字段发不出去（Content-Disposition 连 name 都没有），丢掉不装绿
        out.append((name, (None, "" if len(it) < 2 else str(it[1]))))
    return out


def _expand_path(url: str, path_params: Any) -> str:
    """把 URL 里的 `{名称}` 换成 REST 参数表里填的值（D400）。

    为什么执行层必须真读 `path_params`：接口定义多存一个字段而没人消费，就是本仓反复登记
    过的那类洞——「填了、被丢掉、结果照报成功」。REST 参数在 MS 里参与 URL 构造，所以这里
    也参与；替换发生在 `${var}` 渲染**之后**，参数值里写 `${base}` 才与 URL 本身同口径。
    表里没列的名字原样留着（`/x/{id}` 不填就发字面量），不做静默删除。关掉的行（第五位 `"0"`，
    D491）与「没列」同一处理——留着字面量，而不是拿空串把 `{id}` 抹平：URL 少一段路径是 404，
    留着 `{id}` 至少让人一眼看出这一行被关了。
    """
    if not isinstance(path_params, (list, tuple)) or not path_params:
        return url
    out = url
    for p in path_params:
        if not pair_enabled(p):
            continue
        if not isinstance(p, (list, tuple)) or not p or not str(p[0]).strip():
            continue
        name = "{" + str(p[0]).strip() + "}"
        out = out.replace(name, str(p[1] if len(p) > 1 else ""))
    return out


def _follow_redirects(req: dict, opts: dict) -> bool:
    """跟随重定向：请求显式开了就开，否则听环境（默认关）。

    只认请求侧的 `True`（D400）：环境的 `follow_redirects` 默认 False，请求写 false 既等于
    默认值，又会在「环境开了跟随」时静默反转环境配置——一个看不见的反向开关。所以存进去的
    三态里，null/false 一律不覆盖环境，UI 也只提供「跟随环境 / 跟随重定向」两档。
    """
    if req.get("follow_redirects") is True:
        return True
    return bool(opts.get("follow_redirects", False))


def _build_kwargs(req: dict, *, env_auth: dict | None = None) -> dict:
    """渲染后的 request dict → httpx 请求参数（§7.1 body 类型子集）。

    认证优先级：请求自带 auth（含显式 type=none）> 环境级全局认证 > 不认证。
    超时：D397 拆成 {connect_ms, response_ms}；缺省回退旧的单个 timeout_ms。
    """
    kw: dict[str, Any] = {}
    # 参数支持宽端 ["名","值","1|0","描述"]（D288）与第五位启用开关（D491）：执行只取前两位，
    # 关掉的行不发。读法统一走 pair_rows（= pair_kv + 开关过滤），别在这里写 (p[0], p[1])——
    # headers 与 params 同一条校验，宽端的头也在这一行过，越界的读法要么 500 要么静默丢
    # （见 pairs.pair_kv 的 docstring），自己加开关判断则会有第二份"什么算关"（pairs.pair_rows）。
    pairs = req.get("params") or []
    if pairs:
        kw["params"] = pair_rows(pairs)
    hdrs = req.get("headers") or []
    if hdrs:
        kw["headers"] = pair_rows(hdrs)
    body = req.get("body") or {"type": "none"}
    bt = body.get("type") or "none"
    content = body.get("content")
    if bt == "json":
        kw["content"] = (content if isinstance(content, str) else json.dumps(content)).encode("utf-8")
        kw.setdefault("headers", []).append(("Content-Type", "application/json"))
    elif bt == "xml":
        # D400：与 text 的唯一差别就是这一条 Content-Type——没有它，服务端按 JSON 猜正文，
        # XML 接口等于发了个没人认的请求。
        kw["content"] = str(content or "").encode("utf-8")
        kw.setdefault("headers", []).append(("Content-Type", "application/xml"))
    elif bt in ("text", "raw"):
        kw["content"] = str(content or "").encode("utf-8")
    elif bt == "form":
        # content=JSON 串的对象或 pairs 列表；也认导入器真实产出的 k=v&k=v 串（D172）：
        # JSON 失败或解析结果不是 Mapping/pairs → parse_qsl 退回；退回后仍无 pair 且非空白
        # → 抛人话（D157 纪律：宁抛不装绿），绝不静默 {} 把请求体清空。
        data: Any
        if isinstance(content, str):
            data = None
            if content.strip():
                try:
                    data = json.loads(content)
                except (ValueError, TypeError):
                    data = None
                if not isinstance(data, Mapping) and not _is_pairs(data):
                    data = dict(parse_qsl(content, keep_blank_values=True))
                    if not data:
                        raise ValueError("form body 无法解析（既不是 JSON 也不是 k=v&k=v）: " + content[:80])
            else:
                data = {}  # 空串/纯空白 → 空 data 合法
        else:
            data = content or {}  # dict/list/None 照旧
        if isinstance(data, Mapping):
            kw["data"] = dict(data)
        else:
            # pair_kv 对不成对的项直接抛（原来的 `dict((k,v) for ...)` 也会抛），不静默丢；
            # pair_rows 顺带跳过关掉的行（D491 的字段表开关）
            kw["data"] = dict(pair_rows(data))
    elif bt == "form-data":
        # multipart 的文本字段档（D489，对齐 MS 的 form-data）。Content-Type 一律不自己写：
        # httpx 只在 files 非空时才走 MultipartStream 并自己带上 boundary，手写会丢掉它。
        fields = _multipart_fields(content)
        if not fields:
            # 空字段表发出去是「有 Content-Type: multipart 却没有一段」——服务端读到的是坏请求。
            # 与 form 档同一口径宁抛不装绿（D157）：字段没填就是没填，别发。
            raise ValueError("form-data 正文一个字段都没有（要么填字段表，要么把 body 类型换成 none）")
        kw["files"] = fields
    auth_value = req.get("auth") if "auth" in req else env_auth
    kw.update(build_auth_kwargs(auth_value))  # 认证口径唯一归一处；非法值抛 RequestAuthError 不静默丢
    timeouts = req.get("timeouts")
    if isinstance(timeouts, dict) and timeouts.get("connect_ms") and timeouts.get("response_ms"):
        connect_s = float(timeouts["connect_ms"]) / 1000.0
        response_s = float(timeouts["response_ms"]) / 1000.0
        kw["timeout"] = httpx.Timeout(connect=connect_s, read=response_s,
                                      write=response_s, pool=connect_s)
    else:
        kw["timeout"] = float(req.get("timeout_ms") or 10000) / 1000.0
    return kw


async def run_api(request: dict, *, variables: dict[str, str] | None = None,
                  transport: httpx.AsyncBaseTransport | None = None,
                  http_options: dict | None = None,
                  cookies: httpx.Cookies | None = None,
                  env_auth: dict | None = None,
                  ssl_context: ssl.SSLContext | None = None) -> RunResult:
    """渲染 ${var}（未定义向上抛 MissingVar，由入口转 422）→ 发送 → 断言。网络异常 → ok=False 不抛。

    http_options 来自环境的 HTTP 配置（env_resolve）：跟随重定向 / 证书校验 / HTTP2。
    默认值刻意等于本功能上线前的行为（False/True/False），旧环境一字不配则结果不变。
    cookies 非 None = 调用方要求跨步骤共享 Cookie（场景级 jar）；请求结束后把客户端里的
    Cookie 合并回这只 jar，下一步新建 client 时再带上——`AsyncClient(cookies=...)` 会拷贝
    一份，不回写的话共享就是假的。
    env_auth 来自环境「全局认证配置」（D397）；请求自身 auth 优先。
    ssl_context 来自环境「证书配置」（mTLS / 自定义 CA）；给了它就以它做 verify，忽略
    verify_ssl 布尔（证书材料由调用方经 shared.tls_material 构建）。
    """
    # D400 响应契约是文档面：执行核不读它，也**不许渲染它**。render_deep 走整棵子树的每一个
    # 字符串，示例正文里粘一段带 `${order_id}` 的样例 JSON 就会 MissingVar——一次请求都没发出去
    # 的执行，因为「响应说明里写了个像变量的东西」判 error，正是最难查的假失败。所以摘在渲染
    # **之前**（摘晚了等于没摘）。它同时也不进 sent_request：报告要回答「实际发出去的是什么」，
    # 而响应契约不是发出去的东西（与 protocols._snapshot 摘 assertions 同一口径）。
    payload = {k: v for k, v in request.items() if k != "response"}
    req = render_deep(payload, variables or {})
    # D400：REST 路径参数在 `${var}` 之后展开，并写回 req['url']——sent_request 是报告的
    # 证据面（D368），它必须显示真正发出去的那条 URL，而不是展开前的模板。
    if isinstance(req, dict):
        req["url"] = _expand_path(req.get("url") or "", req.get("path_params"))
    kw = _build_kwargs(req, env_auth=env_auth)
    opts = http_options or {}
    client_kwargs: dict[str, Any] = {}
    if opts.get("http2"):
        client_kwargs["http2"] = True
    if cookies is not None:
        client_kwargs["cookies"] = cookies
    try:
        # 构造参数逐字写全（不用 **dict 拼）：tests/test_r143_trust_env_scan.py 的静态扫描
        # 只认 `trust_env=False` 字面量，拼进 kwargs 会让「宿主 no_proxy=[::1] 劫持出网」
        # 那道门失明——安全默认值不允许藏在变量后面。
        async with httpx.AsyncClient(
            transport=transport,
            follow_redirects=_follow_redirects(req, opts),
            verify=ssl_context if ssl_context is not None else bool(opts.get("verify_ssl", True)),
            trust_env=False,
            **client_kwargs,
        ) as client:
            t0 = time.perf_counter()
            resp = await client.request(req.get("method") or "GET", req.get("url") or "", **kw)
            elapsed = int((time.perf_counter() - t0) * 1000)
            if cookies is not None:
                cookies.update(client.cookies)
    except Exception as e:  # noqa: BLE001 执行核必须吸收一切网络异常
        return RunResult(False, None, {}, None, False, 0, 0,
                         type(e).__name__ + ": " + str(e)[:180], sent_request=req)
    headers = {k.lower(): v for k, v in resp.headers.items()}
    raw = resp.content
    if _is_text(headers.get("content-type", "")):
        text = raw.decode("utf-8", errors="replace")
        truncated = len(text) > MAX_BODY_CHARS
        if truncated:
            text = text[:MAX_BODY_CHARS]
    else:
        text, truncated = None, False
    view = ResponseView(status=resp.status_code, headers=headers, body_text=text, elapsed_ms=elapsed)
    results = evaluate(req.get("assertions") or [], view, variables=variables or {})
    return RunResult(True, resp.status_code, headers, text, truncated, len(raw), elapsed,
                     None, results, sent_request=req)