"""백엔드 공용 Pydantic 스키마 패키지."""

from app.schemas.avatar import (
    HEX_COLOR_PATTERN,
    AvatarJobResponse,
    AvatarJobStatus,
    AvatarProfile,
    AvatarReconstructRequest,
    BodyMeasurementsCm,
    InferenceMode,
    MorphWeights,
)
from app.schemas.catalog import (
    DEFAULT_CATALOG_ITEMS,
    AccessorySlot,
    CatalogCategory,
    CatalogItem,
)
from app.schemas.outfit import (
    AccessoryCustomization,
    LipMakeupLayer,
    MakeupLayer,
    MakeupState,
    OutfitPartsState,
    OutfitState,
    PartCustomization,
    SavedOutfitCreateRequest,
    SavedOutfitRecord,
)

__all__ = [
    "HEX_COLOR_PATTERN",
    "DEFAULT_CATALOG_ITEMS",
    "AccessoryCustomization",
    "AccessorySlot",
    "AvatarJobResponse",
    "AvatarJobStatus",
    "AvatarProfile",
    "AvatarReconstructRequest",
    "BodyMeasurementsCm",
    "CatalogCategory",
    "CatalogItem",
    "InferenceMode",
    "LipMakeupLayer",
    "MakeupLayer",
    "MakeupState",
    "MorphWeights",
    "OutfitPartsState",
    "OutfitState",
    "PartCustomization",
    "SavedOutfitCreateRequest",
    "SavedOutfitRecord",
]
