"""应用配置：环境变量前缀 TP_，.env 可选。"""
from __future__ import annotations

from functools import lru_cache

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
    agent_max_tool_calls: int = 25
    jwt_ttl_hours: int = 12


@lru_cache
def get_settings() -> Settings:
    return Settings()
