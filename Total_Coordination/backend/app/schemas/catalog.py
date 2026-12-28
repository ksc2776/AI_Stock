"""5대 카테고리 3D 에셋 카탈로그 Pydantic 스키마 및 표준 11개 아이템."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.avatar import HexColor

CatalogCategory = Literal["hair", "top", "bottom", "shoes", "accessory"]
AccessorySlot = Literal["earring", "necklace", "glasses", "hat", "bag"]


class CatalogItem(BaseModel):
    """shared/contracts/catalog_types.ts의 CatalogItem 계약과 일치하는 스키마."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: str = Field(min_length=1, max_length=100)
    category: CatalogCategory
    slot: AccessorySlot | None = None
    name: str = Field(min_length=1, max_length=120)
    glb_url: str = Field(alias="glbUrl", min_length=1, max_length=512)
    thumbnail_url: str = Field(alias="thumbnailUrl", min_length=1, max_length=512)
    default_color_hex: HexColor = Field(alias="defaultColorHex")
    default_roughness: float = Field(
        alias="defaultRoughness",
        ge=0.0,
        le=1.0,
        allow_inf_nan=False,
    )
    default_metalness: float = Field(
        alias="defaultMetalness",
        ge=0.0,
        le=1.0,
        allow_inf_nan=False,
    )
    supports_morphs: bool = Field(alias="supportsMorphs")


DEFAULT_CATALOG_ITEMS: tuple[CatalogItem, ...] = (
    CatalogItem(
        id="hair_bob_01",
        category="hair",
        slot=None,
        name="클래식 보브컷",
        glbUrl="/assets/hair_bob_01.glb",
        thumbnailUrl="/assets/thumbnails/hair_bob_01.svg",
        defaultColorHex="#2C1E1A",
        defaultRoughness=0.45,
        defaultMetalness=0.05,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="hair_long_01",
        category="hair",
        slot=None,
        name="롱 웨이브 헤어",
        glbUrl="/assets/hair_long_01.glb",
        thumbnailUrl="/assets/thumbnails/hair_long_01.svg",
        defaultColorHex="#3B2820",
        defaultRoughness=0.42,
        defaultMetalness=0.05,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="top_blazer_01",
        category="top",
        slot=None,
        name="테일러드 블레이저",
        glbUrl="/assets/top_blazer_01.glb",
        thumbnailUrl="/assets/thumbnails/top_blazer_01.svg",
        defaultColorHex="#1F2937",
        defaultRoughness=0.75,
        defaultMetalness=0.04,
        supportsMorphs=True,
    ),
    CatalogItem(
        id="top_knit_01",
        category="top",
        slot=None,
        name="크루넥 니트 탑",
        glbUrl="/assets/top_knit_01.glb",
        thumbnailUrl="/assets/thumbnails/top_knit_01.svg",
        defaultColorHex="#D6C7B2",
        defaultRoughness=0.88,
        defaultMetalness=0.0,
        supportsMorphs=True,
    ),
    CatalogItem(
        id="bottom_slacks_01",
        category="bottom",
        slot=None,
        name="와이드 슬랙스",
        glbUrl="/assets/bottom_slacks_01.glb",
        thumbnailUrl="/assets/thumbnails/bottom_slacks_01.svg",
        defaultColorHex="#374151",
        defaultRoughness=0.8,
        defaultMetalness=0.02,
        supportsMorphs=True,
    ),
    CatalogItem(
        id="bottom_skirt_01",
        category="bottom",
        slot=None,
        name="미디 플리츠 스커트",
        glbUrl="/assets/bottom_skirt_01.glb",
        thumbnailUrl="/assets/thumbnails/bottom_skirt_01.svg",
        defaultColorHex="#5B4E47",
        defaultRoughness=0.78,
        defaultMetalness=0.02,
        supportsMorphs=True,
    ),
    CatalogItem(
        id="shoes_loafer_01",
        category="shoes",
        slot=None,
        name="클래식 페니 로퍼",
        glbUrl="/assets/shoes_loafer_01.glb",
        thumbnailUrl="/assets/thumbnails/shoes_loafer_01.svg",
        defaultColorHex="#111827",
        defaultRoughness=0.35,
        defaultMetalness=0.08,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="shoes_sneaker_01",
        category="shoes",
        slot=None,
        name="미니멀 코트 스니커즈",
        glbUrl="/assets/shoes_sneaker_01.glb",
        thumbnailUrl="/assets/thumbnails/shoes_sneaker_01.svg",
        defaultColorHex="#E5E7EB",
        defaultRoughness=0.58,
        defaultMetalness=0.02,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="acc_stud_01",
        category="accessory",
        slot="earring",
        name="골드 스터드 이어링",
        glbUrl="/assets/acc_stud_01.glb",
        thumbnailUrl="/assets/thumbnails/acc_stud_01.svg",
        defaultColorHex="#D4AF37",
        defaultRoughness=0.22,
        defaultMetalness=0.9,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="acc_necklace_01",
        category="accessory",
        slot="necklace",
        name="슬림 펜던트 네크리스",
        glbUrl="/assets/acc_necklace_01.glb",
        thumbnailUrl="/assets/thumbnails/acc_necklace_01.svg",
        defaultColorHex="#D4AF37",
        defaultRoughness=0.2,
        defaultMetalness=0.92,
        supportsMorphs=False,
    ),
    CatalogItem(
        id="acc_glasses_01",
        category="accessory",
        slot="glasses",
        name="라운드 메탈 아이웨어",
        glbUrl="/assets/acc_glasses_01.glb",
        thumbnailUrl="/assets/thumbnails/acc_glasses_01.svg",
        defaultColorHex="#333333",
        defaultRoughness=0.25,
        defaultMetalness=0.85,
        supportsMorphs=False,
    ),
)
