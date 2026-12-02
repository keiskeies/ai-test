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
    """form body 的 pairs 列表形状：[[k, v], ...]（空列表也算，dict([]) = {}）。"""
    return isinstance(x, list) and all(isinstance(p, (list, tuple)) and len(p) == 2 for p in x)


def _build_kwargs(req: dict, *, env_auth: dict | None = None) -> dict:
    """渲染后的 request dict → httpx 请求参数（§7.1 body 类型子集）。

    认证优先级：请求自带 auth（含显式 type=none）> 环境级全局认证 > 不认证。
    超时：D395 拆成 {connect_ms, response_ms}；缺省回退旧的单个 timeout_ms。
    """
    kw: dict[str, Any] = {}
    # 参数支持四元 ["名","值","1|0","描述"]（D288）：执行只取前两位，后两位是文档信息。
    pairs = req.get("params") or []
    if pairs:
        kw["params"] = [(p[0], p[1]) for p in pairs]
    hdrs = req.get("headers") or []
    if hdrs:
        kw["headers"] = [(p[0], p[1]) for p in hdrs]
    body = req.get("body") or {"type": "none"}
    bt = body.get("type") or "none"
    content = body.get("content")
    if bt == "json":
        kw["content"] = (content if isinstance(content, str) else json.dumps(content)).encode("utf-8")
        kw.setdefault("headers", []).append(("Content-Type", "application/json"))
    elif bt in ("text", "raw"):
        kw["content"] = str(content or "").encode("utf-8")
    elif bt == "form":
        # content=JSON 串的对象或 pairs 列表；也认导入器真实产出的 k=v&k=v 串（D172）：
        # JSON 失败或解析结果不是 Mapping/pairs → parse_qsl 退回；退回后仍无 pair 且非空白
        # → 抛人话（D157 纪律：宁抛不装绿），绝不静默 {} 把请求体清空。multipart 1A 不做。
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
            kw["data"] = dict((k, v) for k, v in data)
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
    env_auth 来自环境「全局认证配置」（D395）；请求自身 auth 优先。
    ssl_context 来自环境「证书配置」（mTLS / 自定义 CA）；给了它就以它做 verify，忽略
    verify_ssl 布尔（证书材料由调用方经 shared.tls_material 构建）。
    """
    req = render_deep(request, variables or {})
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
            follow_redirects=bool(opts.get("follow_redirects", False)),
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