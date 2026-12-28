"""코디네이션 및 메이크업 상태 저장/조회 Pydantic 스키마."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SerializerFunctionWrapHandler, model_serializer

from app.schemas.avatar import HexColor
from app.schemas.catalog import AccessorySlot

UnitFloat = Annotated[float, Field(ge=0.0, le=1.0, allow_inf_nan=False)]


class PartCustomization(BaseModel):
    """헤어/상의/하의/신발 커스터마이징 상태."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    item_id: str = Field(alias="itemId", min_length=1, max_length=100)
    color_hex: HexColor = Field(alias="colorHex")
    roughness: UnitFloat
    metalness: UnitFloat | None = None

    @model_serializer(mode="wrap")
    def _omit_none_metalness(self, handler: SerializerFunctionWrapHandler) -> dict[str, object]:
        data = handler(self)
        if isinstance(data, dict) and data.get("metalness") is None:
            data.pop("metalness", None)
        return data


class AccessoryCustomization(BaseModel):
    """악세서리 슬롯별 커스터마이징 상태."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    slot: AccessorySlot
    item_id: str = Field(alias="itemId", min_length=1, max_length=100)
    color_hex: HexColor = Field(alias="colorHex")
    roughness: UnitFloat | None = None
    metalness: UnitFloat

    @model_serializer(mode="wrap")
    def _omit_none_roughness(self, handler: SerializerFunctionWrapHandler) -> dict[str, object]:
        data = handler(self)
        if isinstance(data, dict) and data.get("roughness") is None:
            data.pop("roughness", None)
        return data


class MakeupLayer(BaseModel):
    """파운데이션/블러셔/아이섀도우 레이어 설정."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    color_hex: HexColor = Field(alias="colorHex")
    opacity: UnitFloat


class LipMakeupLayer(MakeupLayer):
    """립 메이크업 레이어 설정 (광택 포함)."""

    gloss: UnitFloat


class MakeupState(BaseModel):
    """4종 메이크업 레이어 묶음."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    foundation: MakeupLayer
    lip: LipMakeupLayer
    blush: MakeupLayer
    eyeshadow: MakeupLayer


class OutfitPartsState(BaseModel):
    """착용 중인 3D 파츠 상태."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    hair: PartCustomization | None = None
    top: PartCustomization | None = None
    bottom: PartCustomization | None = None
    shoes: PartCustomization | None = None
    accessories: list[AccessoryCustomization] = Field(default_factory=list, max_length=10)


class OutfitState(BaseModel):
    """shared/contracts/catalog_types.ts의 OutfitState 계약과 일치."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    outfit_name: str = Field(alias="outfitName", min_length=1, max_length=120)
    parts: OutfitPartsState
    makeup: MakeupState


class SavedOutfitCreateRequest(BaseModel):
    """코디 저장 요청 스키마."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    user_id: UUID | None = Field(default=None, alias="userId")
    avatar_job_id: UUID | None = Field(default=None, alias="avatarJobId")
    state_json: OutfitState = Field(alias="stateJson")


class SavedOutfitRecord(BaseModel):
    """저장된 코디 응답 레코드 — catalog_types.ts의 SavedOutfitRecord 일치."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: UUID
    user_id: UUID | None = Field(default=None, alias="userId")
    avatar_job_id: UUID | None = Field(default=None, alias="avatarJobId")
    name: str = Field(min_length=1, max_length=120)
    state_json: OutfitState = Field(alias="stateJson")
    created_at: datetime = Field(alias="createdAt")
    updated_at: datetime = Field(alias="updatedAt")
