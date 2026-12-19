"""HTTP 条件表（0139）：config.http.conditions 的写侧校验 / 读侧归一化。

对齐 MeterSphere 环境「HTTP 配置」的条件表（按条件匹配请求切换 HTTP 配置），但只保留
执行核确实能判定的匹配轴：
- all：无条件（默认，相当于兜底配置）；
- path_contains / path_equals：按请求最终 URL 的 path 匹配；
- url_contains：按整条请求 URL 子串匹配。
MS 的「按模块」条件不在本实现里：模块 id 不在执行核输入（run_api 只看到渲染后的请求），
摆放一个执行期永远命不中的选项就是假控件（诚实口径），故不提供。

条件命中的效果（由 execution/core.py 应用）：headers 同名覆盖请求头（大小写不敏感），
overrides 覆盖环境 http 开关（follow_redirects / verify_ssl / http2）。cookie_share 是
run 级 jar 构造参数，不在单请求条件覆盖面里。
"""
from __future__ import annotations

import copy
from typing import Any

from app.core.errors import ApiError
from app.shared.pairs import pair_problems

HTTP_CONDITION_MATCHES: tuple[str, ...] = ("all", "path_contains", "path_equals", "url_contains")
HTTP_CONDITION_OVERRIDES: tuple[str, ...] = ("follow_redirects", "verify_ssl", "http2")
# 单环境条件表上限：与 advanced_config.MAX_DATABASES = 50 同为环境内可列表配置块的上限。
MAX_HTTP_CONDITIONS = 50
_ALLOWED_KEYS = {"match", "value", "headers", "overrides"}


def _bad(message: str) -> ApiError:
    return ApiError("validation_error", message, 422)


def validate_http_conditions(raw: Any) -> None:
    """写侧校验 config.http.conditions；None/缺省 = 不用条件表（通过）。"""
    if raw is None:
        return
    if not isinstance(raw, list):
        raise _bad("http.conditions 必须是数组")
    if len(raw) > MAX_HTTP_CONDITIONS:
        raise _bad("http.conditions 最多 " + str(MAX_HTTP_CONDITIONS) + " 条")
    for i, row in enumerate(raw):
        label = "http.conditions[" + str(i) + "]"
        if not isinstance(row, dict):
            raise _bad(label + " 必须是对象")
        extra = sorted(set(row) - _ALLOWED_KEYS)
        if extra:
            raise _bad(label + " 不支持的字段：" + "、".join(extra))
        match = row.get("match", "all")
        if match not in HTTP_CONDITION_MATCHES:
            raise _bad(label + ".match 不支持：" + repr(match)
                       + "（支持 " + " / ".join(HTTP_CONDITION_MATCHES) + "）")
        value = row.get("value")
        if match != "all" and (not isinstance(value, str) or not value.strip()):
            raise _bad(label + ".value 不能为空（" + str(match) + " 需要匹配值）")
        if "value" in row and not isinstance(value, str):
            raise _bad(label + ".value 必须是字符串")
        headers = row.get("headers")
        if headers is not None:
            if not isinstance(headers, list):
                raise _bad(label + ".headers 必须是 [[键, 值], ...]")
            for item in headers:
                problems = pair_problems(item, allow_meta=False)
                if problems:
                    raise _bad(label + ".headers 每行 " + problems[0])
                if not str(item[0]).strip():
                    raise _bad(label + ".headers 每行头名不能为空")
        overrides = row.get("overrides")
        if overrides is not None:
            if not isinstance(overrides, dict):
                raise _bad(label + ".overrides 必须是对象")
            bad_keys = sorted(set(overrides) - set(HTTP_CONDITION_OVERRIDES))
            if bad_keys:
                raise _bad(label + ".overrides 不支持的字段：" + "、".join(bad_keys))
            for k, v in overrides.items():
                if not isinstance(v, bool):
                    raise _bad(label + ".overrides." + str(k) + " 必须是布尔值")
        has_headers = isinstance(headers, list) and len(headers) > 0
        has_overrides = isinstance(overrides, dict) and len(overrides) > 0
        if not has_headers and not has_overrides:
            raise _bad(label + " 至少要配置 headers 或 overrides 之一（否则命中也不改变任何配置）")


def http_conditions_config(config: dict | None) -> list[dict[str, Any]]:
    """读侧归一化：只收 dict 条目并深拷贝（写侧已拦截，脏行跳过护住存量）。"""
    raw = (config or {}).get("http")
    raw = raw if isinstance(raw, dict) else {}
    rows = raw.get("conditions")
    if not isinstance(rows, list):
        return []
    return [copy.deepcopy(r) for r in rows if isinstance(r, dict)]


__all__ = ["HTTP_CONDITION_MATCHES", "HTTP_CONDITION_OVERRIDES", "MAX_HTTP_CONDITIONS",
           "http_conditions_config", "validate_http_conditions"]
