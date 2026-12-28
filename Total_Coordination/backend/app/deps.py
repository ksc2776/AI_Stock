"""FastAPI 의존성 주입 헬퍼."""

from __future__ import annotations

import base64
import binascii
import json
from dataclasses import dataclass
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status

from app.config import Settings
from app.services.job_queue import JobQueue
from app.services.supabase_client import SupabaseClient


@dataclass(frozen=True)
class AuthContext:
    """요청 인증 컨텍스트 (검증된 사용자 ID 및 RLS 패스스루용 액세스 토큰)."""

    user_id: UUID | None = None
    access_token: str | None = None


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_supabase_client(request: Request) -> SupabaseClient:
    return request.app.state.supabase_client


def get_job_queue(request: Request) -> JobQueue:
    return request.app.state.job_queue


async def get_auth_context(
    request: Request,
    settings: Settings = Depends(get_app_settings),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> AuthContext:
    """Authorization Bearer 토큰을 검증해 AuthContext(user_id, access_token)를 반환한다."""
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.strip():
        return AuthContext(user_id=None, access_token=None)

    parts = auth_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="유효하지 않은 Authorization 헤더 형식입니다.",
        )

    token = parts[1].strip()
    if supabase.is_configured:
        resolved = await supabase.resolve_user_id_from_token(token)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="유효하지 않거나 만료된 인증 토큰입니다.",
            )
        return AuthContext(user_id=resolved, access_token=token)

    if settings.is_production:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="프로덕션 환경에서는 검증되지 않은 인증 토큰을 사용할 수 없습니다.",
        )

    # Supabase 미설정(로컬/CI) 환경에서는 비검증 토큰의 access_token을 전파하지 않는다.
    segments = token.split(".")
    if len(segments) < 2 or not segments[1]:
        return AuthContext(user_id=None, access_token=None)

    try:
        payload_b64 = segments[1]
        padding = "=" * (-len(payload_b64) % 4)
        decoded = base64.urlsafe_b64decode(payload_b64 + padding)
        payload = json.loads(decoded.decode("utf-8"))
        if not isinstance(payload, dict):
            return AuthContext(user_id=None, access_token=None)
        sub = payload.get("sub")
        if not isinstance(sub, str) or not sub.strip():
            return AuthContext(user_id=None, access_token=None)
        return AuthContext(user_id=UUID(sub.strip()), access_token=None)
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError, binascii.Error):
        return AuthContext(user_id=None, access_token=None)


async def require_auth_context_when_supabase_configured(
    auth: AuthContext = Depends(get_auth_context),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> AuthContext:
    """Supabase가 구성된 환경에서는 인증된 AuthContext를 필수로 요구한다."""
    if supabase.is_configured and auth.user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="인증이 필요합니다. Authorization Bearer 토큰을 포함해 주세요.",
        )
    return auth


def resolve_effective_user_id(
    auth_user_id: UUID | None,
    requested_user_id: UUID | None,
    settings: Settings,
    supabase: SupabaseClient,
) -> UUID | None:
    """프로덕션 또는 Supabase 구성 환경에서는 비인증 요청의 userId 폴백을 차단한다."""
    if auth_user_id is not None:
        return auth_user_id
    if supabase.is_configured or settings.is_production:
        return None
    return requested_user_id


async def get_authenticated_user_id(
    auth: AuthContext = Depends(get_auth_context),
) -> UUID | None:
    """Authorization Bearer 토큰에서 검증된 사용자 UUID를 추출한다 (하위 호환)."""
    return auth.user_id


async def require_user_id_when_supabase_configured(
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
) -> UUID | None:
    """Supabase가 구성된 환경에서는 인증된 사용자 ID를 필수로 요구한다 (하위 호환)."""
    return auth.user_id
