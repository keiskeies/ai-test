"""模型配置 schema（§4.8）：api_key 只进不回，恒以打码串出。"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class CfgCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    model_type: Literal["CHAT", "EMBEDDING"] = "CHAT"
    protocol: Literal["OPENAI_COMPAT", "ANTHROPIC"] = "OPENAI_COMPAT"
    base_url: str = Field(min_length=1, max_length=500)
    model_name: str = Field(min_length=1, max_length=200)
    api_key: str = ""
    context_window: int = Field(default=32768, ge=1024, le=10_000_000)
    max_output: int = Field(default=4096, ge=1, le=1_000_000)
    supports_thinking: bool = False
    thinking_levels: list[str] | None = None
    supports_vision: bool = False
    supports_tools: bool = True
    temperature_default: float | None = Field(default=None, ge=0, le=2)
    enabled: bool = True
    is_default: bool = False


class CfgUpdateIn(BaseModel):
    cfg_id: str
    name: str | None = Field(default=None, min_length=1, max_length=100)
    base_url: str | None = Field(default=None, min_length=1, max_length=500)
    model_name: str | None = Field(default=None, min_length=1, max_length=200)
    api_key: str | None = None  # None/"" 均视为不变更（§4.8：留空保留旧值）
    context_window: int | None = Field(default=None, ge=1024, le=10_000_000)
    max_output: int | None = Field(default=None, ge=1, le=1_000_000)
    supports_thinking: bool | None = None
    thinking_levels: list[str] | None = None
    supports_vision: bool | None = None
    supports_tools: bool | None = None
    temperature_default: float | None = Field(default=None, ge=0, le=2)
    enabled: bool | None = None
    is_default: bool | None = None


class CfgOut(BaseModel):
    id: str
    name: str
    model_type: str
    protocol: str
    base_url: str
    model_name: str
    api_key_masked: str
    context_window: int
    max_output: int
    supports_thinking: bool
    thinking_levels: list[str] | None = None
    supports_vision: bool
    supports_tools: bool
    temperature_default: float | None = None
    enabled: bool
    is_default: bool
    embed_dimensions: int | None = None
    # §6.8「默认思考档 medium」唯一落点：由 thinking_levels 含 medium 推导的只读派生位
    thinking_default: str | None = None
    probe_result: dict | None = None


class CfgListIn(BaseModel):
    model_type: Literal["CHAT", "EMBEDDING"] | None = None
    # D260：模型池的关键字搜索。与场景/接口列表同口径：两端空白不进入匹配，
    # 只打「名字 / 模型标识 / 网关地址」三列（用户认模型的就是这三样）。
    keyword: str | None = None
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class CfgIdIn(BaseModel):
    cfg_id: str


class ProbeOut(BaseModel):
    ok: bool
    latency_ms: int = 0
    capabilities: dict = {}
    error: str | None = None
    embed_dimensions: int | None = None
    probe_result: dict | None = None


# ── 供应商（2026-11-26）──────────────────────────────────────────────────────
class ModelIn(BaseModel):
    """一条模型档案：只描述模型自己，密钥/地址/协议在 provider 上。"""

    id: str | None = None
    model_id: str = Field(min_length=1, max_length=200)
    display_name: str | None = Field(default=None, max_length=100)
    model_type: Literal["CHAT", "EMBEDDING", "RERANK"] = "CHAT"
    context_window: int = Field(default=262144, ge=0, le=10_000_000)
    max_output: int = Field(default=32768, ge=0, le=1_000_000)
    input_modalities: list[str] = ["text"]
    # [{"label": "high", "api": "high"}]：档位名给人看，api 是发给网关的值
    reasoning_levels: list[dict] | None = None
    supports_thinking: bool = False
    supports_vision: bool = False
    supports_tools: bool = True
    embed_dimensions: int | None = Field(default=None, ge=1, le=100_000)
    enabled: bool = True


class ProviderSaveIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    provider_type: str = Field(default="custom", max_length=40)
    api_base: str = Field(default="", max_length=500)
    api_key: str | None = None  # None/"" = 保留旧密钥
    protocol: str = Field(default="openai_chat", max_length=32)
    retry_policy: str = Field(default="default", max_length=24)
    enabled: bool = True
    models: list[ModelIn] = []


class ProviderListIn(BaseModel):
    """GET /model-providers 的空载荷：service 契约要求每个 handler 都带 payload。"""

    keyword: str | None = None


class ProviderIdIn(BaseModel):
    provider_id: str


class ModelOut(BaseModel):
    id: str
    model_id: str
    display_name: str | None = None
    model_type: str
    context_window: int
    max_output: int
    input_modalities: list[str] | None = None
    reasoning_levels: list[dict] | None = None
    supports_thinking: bool = False
    supports_vision: bool = False
    supports_tools: bool = True
    embed_dimensions: int | None = None
    enabled: bool = True
    probe_result: dict | None = None


class ProviderOut(BaseModel):
    id: str
    name: str
    provider_type: str
    api_base: str
    api_key_masked: str
    has_key: bool
    protocol: str
    retry_policy: str
    enabled: bool
    sort_order: int
    models: list[ModelOut] = []


class FetchModelsIn(BaseModel):
    provider_id: str | None = None
    api_base: str = Field(default="", max_length=500)
    api_key: str | None = None
    protocol: str = Field(default="openai_chat", max_length=32)


class FetchedModel(BaseModel):
    id: str
    owned_by: str | None = None


class FetchModelsOut(BaseModel):
    items: list[FetchedModel] = []
    error: str | None = None


class ProviderUpdateIn(ProviderSaveIn):
    """PUT /model-providers/{provider_id}：path 参数按字段名注入。"""

    provider_id: str
