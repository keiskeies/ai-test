"""模型配置（§4.8 S0 子集）：api_key Fernet 加密，CHAT 唯一默认。"""
from __future__ import annotations

from sqlalchemy import JSON, Boolean, Float, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, TimestampMixin, new_id


class ModelConfig(TimestampMixin, Base):
    __tablename__ = "model_config"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    model_type: Mapped[str] = mapped_column(String(16), nullable=False, default="CHAT")  # CHAT/EMBEDDING/RERANK
    protocol: Mapped[str] = mapped_column(String(24), nullable=False, default="OPENAI_COMPAT")
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    model_name: Mapped[str] = mapped_column(String(200), nullable=False)
    api_key_enc: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    context_window: Mapped[int] = mapped_column(Integer, nullable=False, default=32768)
    max_output: Mapped[int] = mapped_column(Integer, nullable=False, default=4096)
    supports_thinking: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    thinking_levels: Mapped[list | None] = mapped_column(JSON, nullable=True)
    supports_vision: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    supports_tools: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    temperature_default: Mapped[float | None] = mapped_column(Float, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    embed_dimensions: Mapped[int | None] = mapped_column(Integer, nullable=True)
    probe_result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 2026-11-26 供应商化：模型只描述自己，密钥/地址/协议上移到 model_provider。
    provider_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    display_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # 输入类型：["text"] / ["text","image"]
    input_modalities: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # 推理档位：[{"label": "high", "api": "high"}] —— label 是界面档位名，api 是发给网关的参数量
    reasoning_levels: Mapped[list | None] = mapped_column(JSON, nullable=True)


class ModelProvider(TimestampMixin, Base):
    """供应商（2026-11-26）：一家厂商 / 一个网关 = 一条 provider，模型挂在它下面。

    为什么要这一层：原来「一个模型一行」把 key、base_url、协议在每个模型上重复一遍——
    同一家的 8 个模型要填 8 次密钥，改一次网关地址要改 8 行；而且界面上看不出「这些
    模型是同一家的」。现在密钥/地址/协议/重试策略都在 provider 上，模型只描述自己
    （上下文窗口、最大输出、输入类型、推理档位、向量维度）。

    api_key 仍然 Fernet 加密、只回打码串；保存时**同步写进名下每一行 model_config**，
    这样 agent / 探活那条老路径（读 cfg.api_key_enc、cfg.base_url）不用改成两跳。
    """

    __tablename__ = "model_provider"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    # 预设键：deepseek / openai / anthropic / qwen / ollama / custom …（前端 presets 表同一套字）
    provider_type: Mapped[str] = mapped_column(String(40), nullable=False, default="custom")
    api_base: Mapped[str] = mapped_column(String(500), nullable=False, default="")
    api_key_enc: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # openai_chat / openai_responses / anthropic / gemini / ollama
    protocol: Mapped[str] = mapped_column(String(32), nullable=False, default="openai_chat")
    # default / always / never（默认只重试临时错误）
    retry_policy: Mapped[str] = mapped_column(String(24), nullable=False, default="default")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
