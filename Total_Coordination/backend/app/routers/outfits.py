"""저장된 코디네이션 CRUD 라우터."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from app.config import Settings
from app.deps import (
    AuthContext,
    get_app_settings,
    get_supabase_client,
    require_auth_context_when_supabase_configured,
    resolve_effective_user_id,
)
from app.schemas.outfit import SavedOutfitCreateRequest, SavedOutfitRecord
from app.services.supabase_client import SupabaseClient

router = APIRouter(prefix="/outfits", tags=["outfits"])


@router.get(
    "",
    response_model=list[SavedOutfitRecord],
    response_model_by_alias=True,
)
async def list_outfits_endpoint(
    user_id: UUID | None = Query(default=None, alias="userId"),
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
    settings: Settings = Depends(get_app_settings),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> list[SavedOutfitRecord]:
    """저장된 코디 목록을 조회한다."""
    effective_user_id = resolve_effective_user_id(auth.user_id, user_id, settings, supabase)
    return await supabase.list_outfits(
        user_id=effective_user_id,
        access_token=auth.access_token,
    )


@router.post(
    "",
    response_model=SavedOutfitRecord,
    response_model_by_alias=True,
    status_code=status.HTTP_201_CREATED,
)
async def create_outfit_endpoint(
    payload: SavedOutfitCreateRequest,
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
    settings: Settings = Depends(get_app_settings),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> SavedOutfitRecord:
    """새 코디 조합을 저장한다."""
    effective_user_id = resolve_effective_user_id(
        auth.user_id,
        payload.user_id,
        settings,
        supabase,
    )
    effective_payload = payload.model_copy(update={"user_id": effective_user_id})
    return await supabase.create_outfit(
        effective_payload,
        access_token=auth.access_token,
    )


@router.delete(
    "/{outfit_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def delete_outfit_endpoint(
    outfit_id: UUID,
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> Response:
    """저장된 코디 조합을 삭제한다."""
    deleted = await supabase.delete_outfit(
        outfit_id,
        user_id=auth.user_id,
        access_token=auth.access_token,
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="요청한 코디를 찾을 수 없습니다.",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
