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
    supabase_publishable_key: str | None = Field(
        default=None,
        alias="SUPABASE_PUBLISHABLE_KEY",
    )
    supabase_anon_key: str | None = Field(default=None, alias="SUPABASE_ANON_KEY")
    supabase_rls_passthrough: bool = Field(
        default=True,
        alias="SUPABASE_RLS_PASSTHROUGH",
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
    reconstruction_provider: Literal["local_smplx", "external_http"] = Field(
        default="local_smplx",
        alias="RECONSTRUCTION_PROVIDER",
        description="기본 3D 복원 프로바이더 (local_smplx | external_http).",
    )
    external_recon_api_url: str | None = Field(
        default=None,
        alias="EXTERNAL_RECON_API_URL",
        repr=False,
        description="외부 HTTPS 3D 복원 API 엔드포인트 URL (사설/루프백 IP 차단).",
    )
    external_recon_api_key: str | None = Field(
        default=None,
        alias="EXTERNAL_RECON_API_KEY",
        repr=False,
        description="외부 3D 복원 API 인증 키 (서버 전용, 로그/응답 노출 절대 금지).",
    )
    external_recon_timeout_seconds: float = Field(
        default=30.0,
        alias="EXTERNAL_RECON_TIMEOUT_SECONDS",
        ge=1.0,
        le=120.0,
        description="외부 3D 복원 API 요청 타임아웃(초).",
    )
    max_upload_size_bytes: int = Field(
        default=10 * 1024 * 1024,
        alias="MAX_UPLOAD_SIZE_BYTES",
        ge=1024,
        le=25 * 1024 * 1024,
    )
    rate_limit_enabled: bool = Field(default=True, alias="RATE_LIMIT_ENABLED")
    rate_limit_window_seconds: int = Field(
        default=60,
        alias="RATE_LIMIT_WINDOW_SECONDS",
        ge=1,
        le=3600,
    )
    rate_limit_reconstruct_max_requests: int = Field(
        default=10,
        alias="RATE_LIMIT_RECONSTRUCT_MAX_REQUESTS",
        ge=1,
        le=1000,
    )
    rate_limit_api_max_requests: int = Field(
        default=120,
        alias="RATE_LIMIT_API_MAX_REQUESTS",
        ge=1,
        le=10000,
    )
    trust_proxy_headers: bool = Field(default=False, alias="TRUST_PROXY_HEADERS")
    log_format: Literal["json", "text"] = Field(default="json", alias="LOG_FORMAT")
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO",
        alias="LOG_LEVEL",
    )

    @field_validator(
        "supabase_url",
        "supabase_service_role_key",
        "supabase_publishable_key",
        "supabase_anon_key",
        "smplx_model_dir",
        "external_recon_api_url",
        "external_recon_api_key",
        mode="before",
    )
    @classmethod
    def _empty_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("inference_mode", "log_format", "reconstruction_provider", mode="before")
    @classmethod
    def _normalize_lowercase_literal(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().upper()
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
    def supabase_client_key(self) -> str | None:
        return (
            self.supabase_publishable_key
            or self.supabase_anon_key
            or self.supabase_service_role_key
        )

    @property
    def supabase_configured(self) -> bool:
        return bool(
            self.supabase_url
            and (
                self.supabase_service_role_key
                or (self.supabase_rls_passthrough and self.supabase_client_key)
            )
        )

    @property
    def is_production(self) -> bool:
        return self.app_env.strip().lower() == "production"

    @property
    def allow_unauthenticated_user_id_fallback(self) -> bool:
        return (not self.supabase_configured) and (not self.is_production)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """캐시된 전역 설정 인스턴스 반환."""
    return Settings()
