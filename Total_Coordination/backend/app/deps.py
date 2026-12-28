"""FastAPI 의존성 주입 헬퍼."""

from __future__ import annotations

import base64
import binascii
import json
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status

from app.config import Settings
from app.services.job_queue import JobQueue
from app.services.supabase_client import SupabaseClient


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_supabase_client(request: Request) -> SupabaseClient:
    return request.app.state.supabase_client


def get_job_queue(request: Request) -> JobQueue:
    return request.app.state.job_queue


async def get_authenticated_user_id(
    request: Request,
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> UUID | None:
    """Authorization Bearer 토큰에서 검증된 사용자 UUID를 추출한다."""
    auth_header = request.headers.get("Authorization")
    if not auth_header or not auth_header.strip():
        return None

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
        return resolved

    segments = token.split(".")
    if len(segments) < 2 or not segments[1]:
        return None

    try:
        payload_b64 = segments[1]
        padding = "=" * (-len(payload_b64) % 4)
        decoded = base64.urlsafe_b64decode(payload_b64 + padding)
        payload = json.loads(decoded.decode("utf-8"))
        if not isinstance(payload, dict):
            return None
        sub = payload.get("sub")
        if not isinstance(sub, str) or not sub.strip():
            return None
        return UUID(sub.strip())
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError, binascii.Error):
        return None


async def require_user_id_when_supabase_configured(
    auth_user_id: UUID | None = Depends(get_authenticated_user_id),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> UUID | None:
    """Supabase가 구성된 환경에서는 인증된 사용자 ID를 필수로 요구한다."""
    if supabase.is_configured and auth_user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="인증이 필요합니다. Authorization Bearer 토큰을 포함해 주세요.",
        )
    return auth_user_id
