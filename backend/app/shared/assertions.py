"""断言引擎（§7.1 类型全集）：纯函数，无 IO；单条断言任何意外归一为失败行，绝不让执行核 500。

script 断言自 1B 起真求值（§8.5 受限沙箱），variables 只读传入：要改场景变量请用 script
步骤而不是断言——断言的职责是判定，不承担状态写入，避免「断言顺便改环境」这种查不出来的耦合。"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from app.shared.jsonpath import JsonPathMissing, jsonpath_get
from app.shared.sandbox import run_script

Q = chr(34)  # 双引号常量，供少量字符串拼接处使用


@dataclass
class ResponseView:
    status: int
    headers: dict[str, str]  # 键已小写
    body_text: str | None
    elapsed_ms: int


def _num(x: Any) -> Any:
    if isinstance(x, (int, float)) and not isinstance(x, bool):
        return float(x)
    if isinstance(x, str):
        try:
            return float(x)
        except ValueError:
            return x
    return x


def _eq(actual: Any, expected: Any) -> bool:
    if actual == expected:
        return True
    na, ne = _num(actual), _num(expected)
    return type(na) is type(ne) and na == ne


def _row(a: dict, passed: bool, actual: Any = None, error: str | None = None) -> dict:
    row = {"type": a.get("type"), "passed": passed, "expected": a.get("expected"),
           "actual": actual, "error": error}
    # 回显 path：一个接口挂多条 jsonpath 断言时，结果卡得能看出是哪条在说话
    if a.get("path"):
        row["path"] = a["path"]
    return row


def _eval_one(a: dict, resp: ResponseView, variables: dict[str, Any] | None) -> dict:
    t = a.get("type")
    exp = a.get("expected")
    if t == "status_code":
        return _row(a, resp.status == exp, resp.status)
    if t == "json_path_equals":
        try:
            doc = json.loads(resp.body_text) if resp.body_text else None
        except (ValueError, TypeError):
            return _row(a, False, None, "响应不是合法 JSON，无法按 jsonpath 断言")
        try:
            actual = jsonpath_get(doc, a.get("path") or "$")
        except JsonPathMissing as e:
            return _row(a, False, None, str(e))
        return _row(a, _eq(actual, exp), actual)
    if t == "body_contains":
        return _row(a, str(exp) in (resp.body_text or ""), (resp.body_text or "")[:200])
    if t == "header_exists":
        return _row(a, str(exp).lower() in resp.headers, sorted(resp.headers)[:20])
    if t == "response_time_lt":
        limit = exp if exp is not None else a.get("timeout_ms")
        if limit is None:
            return _row(a, False, resp.elapsed_ms, "response_time_lt 缺少阈值（expected/timeout_ms）")
        return _row(a, resp.elapsed_ms < limit, resp.elapsed_ms)
    if t == "script":
        code = a.get("code")
        if not isinstance(code, str) or not code.strip():
            # 缺正文要在这一层说清楚，不能让执行核因为 KeyError 整条 500
            return _row(a, False, None, "script 断言缺少 code 正文，无法求值")
        view = {"status": resp.status, "headers": resp.headers, "body": resp.body_text,
                "elapsed_ms": resp.elapsed_ms}
        ms = a.get("timeout_ms")
        # 复用断言已有的 timeout_ms 字段做单条脚本上限；不传走 §8.5 默认 5s
        timeout_s = (ms / 1000) if isinstance(ms, (int, float)) and ms > 0 else None
        res = run_script(code, ctx_vars=variables or {}, last_response=view,
                         **({} if timeout_s is None else {"timeout_s": timeout_s}))
        if res.ok:
            return _row(a, True, "脚本通过" + ("（日志 " + str(len(res.logs)) + " 行）" if res.logs else ""))
        err = str(res.error)[:600]
        if res.logs:
            err += " ｜脚本日志: " + " / ".join(res.logs)[:400]
        return _row(a, False, None, err)
    return _row(a, False, None, "未知断言类型: " + str(t))


def evaluate(assertions: list[dict], resp: ResponseView, *,
             variables: dict[str, Any] | None = None) -> list[dict]:
    """variables 只读：script 断言能读 ctx.vars，但写不回执行上下文。"""
    out = []
    for a in assertions or []:
        try:
            out.append(_eval_one(a, resp, variables))
        except Exception as e:  # noqa: BLE001 断言引擎任何意外都归一为失败行
            out.append(_row(a, False, None, type(e).__name__ + ": " + str(e)[:180]))
    return out