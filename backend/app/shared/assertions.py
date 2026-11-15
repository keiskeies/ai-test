"""断言引擎（§7.1 类型全集）：纯函数，无 IO；单条断言任何意外归一为失败行，绝不让执行核 500。

script 断言 1A 恒失败并注明 1B 开放（反目标条款：不许装作通过）。
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from app.shared.jsonpath import JsonPathMissing, jsonpath_get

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


def _eval_one(a: dict, resp: ResponseView) -> dict:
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
        return _row(a, False, None, "脚本断言 1B 开放")
    return _row(a, False, None, "未知断言类型: " + str(t))


def evaluate(assertions: list[dict], resp: ResponseView) -> list[dict]:
    out = []
    for a in assertions or []:
        try:
            out.append(_eval_one(a, resp))
        except Exception as e:  # noqa: BLE001 断言引擎任何意外都归一为失败行
            out.append(_row(a, False, None, type(e).__name__ + ": " + str(e)[:180]))
    return out