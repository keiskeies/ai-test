"""ExecutionContext：一次场景执行的变量、日志与渲染入口（§7.5 §8.3）。

设计约束（都是会咬人的坑）：
- base_vars 传进来先拷一份：runner 逐步写 vars，绝不能回头污染调用方的字典
  （环境快照、数据集行都握在调用方手里）。
- 变量值一律 str：§7.5 的分层合并就是字符串层，${port} 渲染进 path/query 也必须是 str，
  否则同一变量在断言里是 8080、在 URL 里是 "8080"，会出现难查的比较失败。
- render 对 str 走 render、对其余走 render_deep：handler 要渲染的是整个请求对象
  （headers/query/body），逐字段渲染会把调用方逼成模板字符串工人。
- vars_snapshot 是深拷贝：它是 §8.3 单步重跑的重建依据，落库后还要 JSON 序列化，
  与实时 vars 共享引用的话，后续步骤会改掉已落库的快照。
"""
from __future__ import annotations

import copy
from typing import Any

from app.shared.vars import MissingVar, render, render_deep

DEFAULT_TIMEOUT_MS = 10_000


class ExecutionContext:
    """一次执行的上下文。db/bus 供 handler 取数与发事件，本类只管变量、日志与渲染。"""

    def __init__(
        self,
        db: Any,
        bus: Any,
        run_id: str,
        project_id: str,
        base_vars: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout_ms: int = DEFAULT_TIMEOUT_MS,
    ) -> None:
        self.db = db
        self.bus = bus
        self.run_id = run_id
        self.project_id = project_id
        self.vars: dict[str, str] = {str(k): str(v) for k, v in (base_vars or {}).items()}
        self.headers: dict[str, str] = dict(headers or {})
        self.timeout_ms = int(timeout_ms)
        self.last_response: dict[str, Any] | None = None
        self._logs: dict[str, list[str]] = {}

    def render(self, tpl: Any) -> Any:
        """渲染模板；缺变量抛 MissingVar（消息点名是哪个变量，Review Focus 8）。"""
        if isinstance(tpl, str):
            return render(tpl, self.vars)
        return render_deep(tpl, self.vars)

    def log(self, step_key: str, msg: str) -> None:
        """按步骤归集的日志，随 detail 一起落库；报告页与调试抽屉都读它。"""
        self._logs.setdefault(step_key, []).append(str(msg))

    def logs_for(self, step_key: str) -> list[str]:
        return list(self._logs.get(step_key, []))

    def vars_snapshot(self) -> dict[str, str]:
        """落库用的脱离副本（§8.3 单步重跑据此重建上下文）。"""
        return copy.deepcopy(self.vars)


__all__ = ["DEFAULT_TIMEOUT_MS", "ExecutionContext", "MissingVar"]
