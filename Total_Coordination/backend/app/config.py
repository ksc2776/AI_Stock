"""환경변수 기반 백엔드 애플리케이션 설정 (Pydantic Settings)."""

from __future__ import annotations

import json
from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

MAX_SIGNED_URL_EXPIRES_IN = 900  # 15분 (초)


class Settings(BaseSettings):
    """시크릿을 하드코딩하지 않고 환경변수 및 .env에서만 로딩하는 설정."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    app_env: str = Field(default="development", alias="APP_ENV")
    inference_mode: Literal["auto", "cpu", "mock"] = Field(
        default="auto",
        alias="INFERENCE_MODE",
    )
    supabase_url: str | None = Field(default=None, alias="SUPABASE_URL")
    supabase_service_role_key: str | None = Field(
        default=None,
        alias="SUPABASE_SERVICE_ROLE_KEY",
    )
    supabase_storage_bucket: str = Field(
        default="avatar-uploads",
        alias="SUPABASE_STORAGE_BUCKET",
        min_length=1,
    )
    signed_url_expires_in: int = Field(
        default=MAX_SIGNED_URL_EXPIRES_IN,
        alias="SIGNED_URL_EXPIRES_IN",
        ge=1,
        le=MAX_SIGNED_URL_EXPIRES_IN,
        description="Private Storage Signed URL 만료 시간(초). 최대 900초(15분).",
    )
    cors_origins: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173",
        alias="CORS_ORIGINS",
    )
    smplx_model_dir: str | None = Field(default=None, alias="SMPLX_MODEL_DIR")
    max_concurrent_inferences: int = Field(
        default=1,
        alias="MAX_CONCURRENT_INFERENCES",
        ge=1,
        le=8,
        description="동시 SMPL-X 추론 작업 최대 허용 수 (메모리/GPU 보호).",
    )
    max_upload_size_bytes: int = Field(
        default=10 * 1024 * 1024,
        alias="MAX_UPLOAD_SIZE_BYTES",
        ge=1024,
        le=25 * 1024 * 1024,
    )

    @field_validator("supabase_url", "supabase_service_role_key", "smplx_model_dir", mode="before")
    @classmethod
    def _empty_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("inference_mode", mode="before")
    @classmethod
    def _normalize_inference_mode(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _normalize_cors_origins(cls, value: object) -> object:
        if isinstance(value, (list, tuple)):
            return ",".join(str(item).strip() for item in value if str(item).strip())
        return value

    @property
    def cors_origins_list(self) -> list[str]:
        raw = self.cors_origins.strip()
        if not raw:
            return []
        if raw.startswith("["):
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item).strip()]
        return [origin.strip() for origin in raw.split(",") if origin.strip()]

    @property
    def supabase_configured(self) -> bool:
        return bool(self.supabase_url and self.supabase_service_role_key)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """캐시된 전역 설정 인스턴스 반환."""
    return Settings()
