"""环境级前置/后置脚本（MeterSphere 环境配置的「前后置脚本」对齐）。

与场景的 script 步骤、script 断言共用 `app.shared.sandbox` 的同一份白名单：环境脚本是
「每个请求前后各跑一次」的钩子，不是第二套脚本引擎，护栏不能分叉。

三条语义，都按「报告不能自相矛盾」定：
- **前置脚本改的变量参与本次请求渲染**。它在渲染之前跑，变量写回交给调用方；否则
  「脚本里 token=... 但请求还是旧 token」是用户最难查的一类问题。
- **后置脚本读到的是本次响应的只读快照**（`ctx.last_response`，形状同 assert/extract：
  status/headers/body），可写变量供后续步骤使用。
- **前置失败不发请求，后置失败判该步 error**。前置失败时请求根本没发，硬发等于拿半个
  模板去打目标系统；后置失败说明环境配置坏了，即使响应成功也不能算这一步跑完。

脚本语言只有 Python（沙箱就是 CPython exec），`language` 字段保留给以后，值非 python
时按「不支持」报错，不静默跳过。
"""
from __future__ import annotations

from typing import Any

from app.shared.sandbox import DEFAULT_TIMEOUT_S, run_script

PHASES = ("setup", "teardown")
# 单段脚本上限：与 JSON 列和沙箱超时的量级对齐（20k 字符已经够写几百行辅助逻辑）。
MAX_CODE_CHARS = 20_000


def _norm_one(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {"enabled": False, "code": "", "language": "python", "script_id": None}
    code = raw.get("code")
    sid = raw.get("script_id")
    return {
        "enabled": bool(raw.get("enabled")),
        "code": code if isinstance(code, str) else "",
        "language": str(raw.get("language") or "python"),
        # D351：公共脚本引用位。执行链的调用方（env_resolve）把它解析成 code+language；
        # 本模块的 run_phase 仍只认 code，所以这里只负责让引用位穿过归一化不被丢掉。
        "script_id": sid if isinstance(sid, str) and sid.strip() else None,
    }


def scripts_config(config: dict | None) -> dict[str, dict[str, Any]]:
    """从环境 config 里取规范化的两段脚本；缺省两段都 disabled。"""
    raw = (config or {}).get("scripts")
    raw = raw if isinstance(raw, dict) else {}
    return {p: _norm_one(raw.get(p)) for p in PHASES}


def check_scripts(config: dict | None) -> str | None:
    """写入口校验：返回人话错误（None = 通过）。

    只校验会真正执行的字段——不因为多存了一个未知键就拒收（config 是自由 JSON，
    向前兼容比洁癖重要）。
    """
    raw = (config or {}).get("scripts")
    if raw is None:
        return None
    if not isinstance(raw, dict):
        return "scripts 必须是对象：{setup: {enabled, code}, teardown: {enabled, code}}"
    for phase in PHASES:
        one = raw.get(phase)
        if one is None:
            continue
        if not isinstance(one, dict):
            return "scripts." + phase + " 必须是对象：{enabled, code} 或 {enabled, script_id}"
        has_code = isinstance(one.get("code"), str) and one["code"].strip() != ""
        has_ref = isinstance(one.get("script_id"), str) and one["script_id"].strip() != ""
        if one.get("enabled") and not (has_code or has_ref):
            # D351：正文二选一——内联 code 或公共脚本引用 script_id；都没有才算缺正文。
            return "scripts." + phase + " 启用时需正文：填 code（内联）或 script_id（选一条公共脚本）"
        code = one.get("code")
        if isinstance(code, str) and len(code) > MAX_CODE_CHARS:
            return ("scripts." + phase + ".code 超过 " + str(MAX_CODE_CHARS)
                    + " 字符上限（当前 " + str(len(code)) + "）：请把公共逻辑放到公共脚本里")
        lang = one.get("language")
        if lang is not None and lang != "python":
            return "scripts." + phase + ".language 只支持 python（沙箱就是 CPython）"
    return None


def phase_runs(one: dict[str, Any]) -> bool:
    """这一段到底会不会执行：启用 + 有正文。

    判定权在这里，不在调用方：调用方（如执行核的请求级脚本）要按同一把尺决定「留不留一行
    执行痕迹」，自己再写一遍 `enabled and code.strip()` 就是第二份口径——改了这里不改那里，
    就会出现「run_phase 认为没跑、报告里却写跑成功了」。
    """
    return bool(one["enabled"]) and bool(one["code"].strip())


def run_phase(config: dict | None, phase: str, *, variables: dict[str, str],
              last_response: dict | None = None,
              timeout_s: float | None = None) -> tuple[dict[str, str], list[str], str | None]:
    """跑一段环境脚本，返回 (变量, 日志, 错误)。任何失败都不抛。

    未启用 / 无正文 = 空操作：这不是「跑失败」，调用方不该拿到 error。
    """
    if phase not in PHASES:
        raise ValueError("环境脚本 phase 只支持 setup/teardown，收到 " + repr(phase))
    one = scripts_config(config)[phase]
    if not one["enabled"] or not one["code"].strip():
        return variables, [], None
    if one["language"] != "python":
        return variables, [], "环境脚本语言只支持 python，收到 " + repr(one["language"])
    res = run_script(one["code"], ctx_vars=variables, last_response=last_response,
                     timeout_s=DEFAULT_TIMEOUT_S if timeout_s is None else timeout_s)
    logs = [str(x) for x in (res.logs or [])]
    if not res.ok:
        return variables, logs, res.error or "脚本执行失败"
    # 变量表全链路是 str（与 §7.5 一致）：脚本写了整数/布尔也统一成字符串，
    # 否则同一变量在 URL 里和在断言里会出现两种类型。
    return {str(k): str(v) for k, v in (res.vars or {}).items()}, logs, None


__all__ = ["MAX_CODE_CHARS", "PHASES", "check_scripts", "phase_runs", "run_phase", "scripts_config"]
