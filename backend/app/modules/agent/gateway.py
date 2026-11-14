"""模型网关：ModelEvent 流 + OpenAI 兼容实现 + fake:// 回放（测试/演示共用）。"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Protocol

# ModelEvent（dict 判别联合）：
#   {"type":"thinking_delta","text"} | {"type":"text_delta","text"}
#   | {"type":"tool_call","id","name","args"} | {"type":"usage","input_tokens","output_tokens"}
#   | {"type":"done","stop_reason"}
from app.shared.fakeuri import fixture_path as _fixture_path


class ModelGateway(Protocol):
    def stream(self, *, messages: list[dict], tools: list[dict], model: Any,
               thinking: str, api_key: str) -> AsyncIterator[dict]: ...


class FakeGateway:
    """JSONL 逐行回放。script_path 可为 Path，或 fake://<fixture 名>。

    {{PID}} 占位符在回放前替换为会话 project_id（演示/测试脚本无需预知项目 id）。
    """

    def __init__(self, script_path: str | Path, project_id: str | None = None) -> None:
        s = str(script_path)
        if s.startswith("fake://"):
            s = str(_fixture_path(s))
        self._lines = [ln for ln in Path(s).read_text(encoding="utf-8").splitlines() if ln.strip()]
        self._project_id = project_id
        self._pos = 0

    async def stream(self, *, messages: list[dict], tools: list[dict], model: Any,
                     thinking: str, api_key: str) -> AsyncIterator[dict]:
        # 一次性消费：ReAct 循环二次进入返回空流（脚本已播完 → 收敛到 DONE）
        while self._pos < len(self._lines):
            line = self._lines[self._pos]
            self._pos += 1
            if self._project_id:
                line = line.replace("{{PID}}", self._project_id)
            yield json.loads(line)

class OpenAICompatGateway:
    """openai SDK 流式；tool_calls 增量聚合后一次性产出；thinking 字段缺失则降级跳过。"""

    async def stream(self, *, messages: list[dict], tools: list[dict], model: Any,
                     thinking: str, api_key: str) -> AsyncIterator[dict]:
        from openai import AsyncOpenAI

        client = AsyncOpenAI(base_url=model.base_url, api_key=api_key or "EMPTY")
        kwargs: dict[str, Any] = {
            "model": model.model_name,
            "messages": messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "max_tokens": model.max_output,
        }
        if tools and model.supports_tools:
            kwargs["tools"] = [{"type": "function", "function": {
                "name": t["name"], "description": t["description"], "parameters": t["parameters"]}} for t in tools]
        if model.supports_thinking and thinking != "off":
            kwargs["extra_body"] = {"thinking": {"type": "enabled"}}
        if model.temperature_default is not None:
            kwargs["temperature"] = float(model.temperature_default)

        acc: dict[int, dict] = {}  # tool_call 增量聚合：index -> {id,name,args_str}
        stop_reason = "stop"
        usage: dict | None = None
        async with await client.chat.completions.create(**kwargs) as stream:
            async for chunk in stream:
                if getattr(chunk, "usage", None):
                    usage = {"type": "usage",
                             "input_tokens": chunk.usage.prompt_tokens,
                             "output_tokens": chunk.usage.completion_tokens}
                if not chunk.choices:
                    continue
                ch = chunk.choices[0]
                delta = ch.delta or {}
                rc = getattr(delta, "reasoning_content", None)
                if rc:
                    yield {"type": "thinking_delta", "text": rc}
                if getattr(delta, "content", None):
                    yield {"type": "text_delta", "text": delta.content}
                for tc in getattr(delta, "tool_calls", None) or []:
                    slot = acc.setdefault(tc.index, {"id": "", "name": "", "args": ""})
                    if tc.id:
                        slot["id"] = tc.id
                    if tc.function and tc.function.name:
                        slot["name"] += tc.function.name
                    if tc.function and tc.function.arguments:
                        slot["args"] += tc.function.arguments
                if ch.finish_reason:
                    stop_reason = ch.finish_reason
        for idx in sorted(acc):
            slot = acc[idx]
            try:
                args = json.loads(slot["args"] or "{}")
            except json.JSONDecodeError:
                args = {"__invalid_json__": slot["args"]}
            yield {"type": "tool_call", "id": slot["id"] or ("call_" + str(idx)),
                   "name": slot["name"], "args": args}
        if usage:
            yield usage
        yield {"type": "done", "stop_reason": stop_reason}


class AnthropicGateway:
    async def stream(self, **_: Any) -> AsyncIterator[dict]:  # pragma: no cover
        raise NotImplementedError("ANTHROPIC 协议在 1B 实现")


def build_gateway(cfg: Any) -> Any:
    """按 model_config 选网关；base_url=fake://xxx → FakeGateway（演示与测试）。"""
    if (cfg.base_url or "").startswith("fake://"):
        return FakeGateway(cfg.base_url)
    if cfg.protocol == "OPENAI_COMPAT":
        return OpenAICompatGateway()
    if cfg.protocol == "ANTHROPIC":
        return AnthropicGateway()
    raise ValueError("未知协议: " + str(cfg.protocol))
