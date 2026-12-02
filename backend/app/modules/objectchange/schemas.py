"""对象变更时间线读面（D344）的入参 / 出参 schema。"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class ObjectChangeListIn(BaseModel):
    project_id: str
    # 对象类型决定读位：defect / env（§141.5 第一刀只接这两类，不假装全仓覆盖）。
    object_type: str = Field(min_length=1, max_length=32)
    object_id: str = Field(min_length=1, max_length=36)
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class ObjectChangeOut(BaseModel):
    id: str
    seq: int
    action: str
    entry: str
    actor_id: str | None = None
    ts: str | None = None
    changes: list[dict[str, Any]] | None = None
