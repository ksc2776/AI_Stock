"""5대 카테고리 3D 에셋 카탈로그 라우터."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from app.deps import get_supabase_client
from app.schemas.catalog import CatalogCategory, CatalogItem
from app.services.supabase_client import SupabaseClient

router = APIRouter(prefix="/catalog", tags=["catalog"])


@router.get(
    "",
    response_model=list[CatalogItem],
    response_model_by_alias=True,
)
async def list_catalog_endpoint(
    category: CatalogCategory | None = Query(
        default=None,
        description="카테고리 필터 (hair | top | bottom | shoes | accessory)",
    ),
    supabase: SupabaseClient = Depends(get_supabase_client),
) -> list[CatalogItem]:
    """표준 3D 에셋 카탈로그 목록을 반환한다."""
    return await supabase.list_catalog_items(category=category)
