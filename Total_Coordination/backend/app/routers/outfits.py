"""저장된 코디네이션 CRUD 라우터."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status

from app.deps import get_supabase_client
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
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> list[SavedOutfitRecord]:
    """저장된 코디 목록을 조회한다."""
    return await supabase.list_outfits(user_id=user_id)


@router.post(
    "",
    response_model=SavedOutfitRecord,
    response_model_by_alias=True,
    status_code=status.HTTP_201_CREATED,
)
async def create_outfit_endpoint(
    payload: SavedOutfitCreateRequest,
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> SavedOutfitRecord:
    """새 코디 조합을 저장한다."""
    return await supabase.create_outfit(payload)


@router.delete(
    "/{outfit_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def delete_outfit_endpoint(
    outfit_id: UUID,
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> Response:
    """저장된 코디 조합을 삭제한다."""
    deleted = await supabase.delete_outfit(outfit_id)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="요청한 코디를 찾을 수 없습니다.",
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
