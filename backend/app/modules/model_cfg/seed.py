"""演示/开发种子：幂等地保证存在一个默认 CHAT 模型（env 驱动）。"""
from __future__ import annotations

import os

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import enc_key
from app.modules.model_cfg.models import ModelConfig


async def seed_default_model(db: AsyncSession) -> ModelConfig | None:
    base_url = os.environ.get("TP_MODEL_SEED_BASE_URL", "")
    model_name = os.environ.get("TP_MODEL_SEED_NAME", "")
    if not base_url or not model_name:
        return None
    existing = (
        await db.execute(select(ModelConfig).where(ModelConfig.model_name == model_name,
                                                    ModelConfig.base_url == base_url))
    ).scalar_one_or_none()
    if existing is not None:
        return existing
    has_default = (
        await db.execute(select(ModelConfig).where(ModelConfig.model_type == "CHAT",
                                                    ModelConfig.is_default.is_(True)))
    ).scalar_one_or_none()
    cfg = ModelConfig(name="seed-" + model_name, model_type="CHAT", protocol="OPENAI_COMPAT",
                      base_url=base_url, model_name=model_name,
                      api_key_enc=(lambda k: enc_key(k) if k else None)(os.environ.get("TP_MODEL_SEED_API_KEY") or ""),
                      is_default=has_default is None, enabled=True)
    db.add(cfg)
    await db.commit()
    return cfg
