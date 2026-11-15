"""应用配置：环境变量前缀 TP_，.env 可选。"""
from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="TP_", env_file=".env", env_file_encoding="utf-8", extra="ignore")

    env: str = "dev"
    db_url: str = "mysql+asyncmy://root:root@127.0.0.1:3306/testpilot?charset=utf8mb4"
    redis_url: str = "redis://127.0.0.1:6379/0"
    secret_key: str = "insecure-dev-secret-key-change-me"
    # Fernet 主密钥：留空时由 secret_key 派生（仅开发方便；生产必须显式注入）
    fernet_key: str = ""
    bootstrap_account: str = "admin"
    bootstrap_password: str = ""
    model_seed_base_url: str = "http://127.0.0.1:9000/v1"
    model_seed_name: str = "fundgpt-coder-next"
    model_seed_api_key: str = ""
    artifacts_dir: str = "backend/data/artifacts"
    # §8.8 的 64KB 线：单条 detail 超阈值的大字段外置为制品文件，DB 只存 ref+head
    artifact_max_bytes: int = 65536
    agent_max_tool_calls: int = 25
    jwt_ttl_hours: int = 12
    # R42：执行链默认走 Celery worker（D5）。inline 只供 pytest 与「不开 worker 的单机演示」，
    # 跑的是同一份引擎；把它当默认交付会让「真走 worker」变成空话。broker 不可达一律
    # 503 executor_unavailable，不静默降级。
    exec_mode: Literal["celery", "inline"] = "celery"
    # §8.2：场景执行全局超时默认（场景未单独配置时用它）
    max_runtime_default_ms: int = 1_800_000


@lru_cache
def get_settings() -> Settings:
    return Settings()
