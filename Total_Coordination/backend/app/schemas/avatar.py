"""아바타 신체 치수, SMPL-X betas, MorphTarget, 복원 Job Pydantic 스키마."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

HEX_COLOR_PATTERN = r"^#[0-9A-Fa-f]{6}$"
HexColor = Annotated[str, Field(pattern=HEX_COLOR_PATTERN)]
BetaValue = Annotated[float, Field(ge=-3.0, le=3.0, allow_inf_nan=False)]
MorphWeightValue = Annotated[float, Field(ge=0.0, le=1.0, allow_inf_nan=False)]

InferenceMode = Literal["cuda", "cpu", "mock"]
AvatarJobStatus = Literal["queued", "processing", "completed", "failed"]
PhotoViewAngle = Literal["front", "side", "back"]
ReconstructionProviderId = Literal["local_smplx", "external_http"]
ReconstructionProviderKind = Literal["local", "external_http"]


class BodyMeasurementsCm(BaseModel):
    """신체 치수(cm) — shared/contracts/avatar_schema.json 규격."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    height: float = Field(ge=130.0, le=220.0, allow_inf_nan=False, description="신장 (cm)")
    chest: float = Field(ge=60.0, le=150.0, allow_inf_nan=False, description="가슴 둘레 (cm)")
    waist: float = Field(ge=45.0, le=140.0, allow_inf_nan=False, description="허리 둘레 (cm)")
    hip: float = Field(ge=65.0, le=160.0, allow_inf_nan=False, description="골반 둘레 (cm)")
    shoulder_width: float = Field(
        alias="shoulderWidth",
        ge=30.0,
        le=65.0,
        allow_inf_nan=False,
        description="어깨 너비 (cm)",
    )


class MorphWeights(BaseModel):
    """표준 MorphTarget 가중치 ([0.0, 1.0])."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    morph_chest_scale: MorphWeightValue
    morph_waist_scale: MorphWeightValue
    morph_hip_scale: MorphWeightValue
    morph_shoulder_width: MorphWeightValue
    morph_height_scale: MorphWeightValue


class AvatarProfile(BaseModel):
    """avatar_schema.json과 100% 일치하는 아바타 복원 결과 스키마."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    avatar_id: UUID = Field(alias="avatarId")
    measurements_cm: BodyMeasurementsCm = Field(alias="measurementsCm")
    smplx_betas: list[BetaValue] = Field(alias="smplxBetas", min_length=10, max_length=10)
    morph_weights: MorphWeights = Field(alias="morphWeights")
    skin_tone_hex: HexColor = Field(alias="skinToneHex")
    inference_mode: InferenceMode = Field(alias="inferenceMode")
    created_at: datetime = Field(alias="createdAt")


class MultiViewAnalysisSummary(BaseModel):
    """정면/측면/뒷면 사진 기반 추정 외형·실루엣 분석 요약."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    views_provided: list[PhotoViewAngle] = Field(
        default_factory=list,
        alias="viewsProvided",
    )
    estimated_skin_tone_hex: HexColor = Field(alias="estimatedSkinToneHex")
    estimated_hair_color_hex: HexColor | None = Field(
        default=None,
        alias="estimatedHairColorHex",
    )
    silhouette_confidence: float = Field(
        ge=0.0,
        le=1.0,
        allow_inf_nan=False,
        alias="silhouetteConfidence",
    )
    estimated_measurements_cm: BodyMeasurementsCm | None = Field(
        default=None,
        alias="estimatedMeasurementsCm",
    )


class ReconstructionProviderInfo(BaseModel):
    """클라이언트 노출용 3D 복원 프로바이더 메타 정보 (시크릿/내부 URL 제외)."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    id: ReconstructionProviderId
    name: str
    kind: ReconstructionProviderKind
    configured: bool
    supports_multi_view: bool = Field(alias="supportsMultiView")
    supports_custom_glb: bool = Field(alias="supportsCustomGlb")
    description: str


class AvatarReconstructRequest(BaseModel):
    """JSON 방식 아바타 복원 요청 스키마."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    measurements_cm: BodyMeasurementsCm = Field(alias="measurementsCm")
    source_image_path: str | None = Field(
        default=None,
        alias="sourceImagePath",
        max_length=512,
    )
    skin_tone_hex: HexColor | None = Field(default=None, alias="skinToneHex")
    user_id: UUID | None = Field(default=None, alias="userId")
    provider: ReconstructionProviderId | None = Field(default=None)

    @field_validator("provider", mode="before")
    @classmethod
    def _normalize_provider(cls, value: object) -> object:
        if value is None:
            return None
        if isinstance(value, str):
            stripped = value.strip().lower()
            return stripped or None
        return value

    @field_validator("source_image_path")
    @classmethod
    def _reject_path_traversal(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.replace("\\", "/")
        if normalized.startswith("/") or ".." in normalized.split("/"):
            raise ValueError("sourceImagePath에 허용되지 않는 경로 패턴이 포함되어 있습니다.")
        return normalized


class AvatarJobResponse(BaseModel):
    """비동기 아바타 복원 Job 상태 및 완료 결과 응답 스키마."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    job_id: UUID = Field(alias="jobId")
    status: AvatarJobStatus
    progress: int = Field(ge=0, le=100)
    inference_mode: InferenceMode | None = Field(default=None, alias="inferenceMode")
    provider_id: str | None = Field(default=None, alias="providerId")
    custom_avatar_glb_url: str | None = Field(default=None, alias="customAvatarGlbUrl")
    multi_view_analysis: MultiViewAnalysisSummary | None = Field(
        default=None,
        alias="multiViewAnalysis",
    )
    result: AvatarProfile | None = None
    error_message: str | None = Field(default=None, alias="errorMessage")
    created_at: datetime | None = Field(default=None, alias="createdAt")
    updated_at: datetime | None = Field(default=None, alias="updatedAt")


class InferenceRuntimeResponse(BaseModel):
    """추론 엔진 런타임 상태 진단 응답 스키마 (호스트 절대 경로 제외)."""

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    configured_mode: str = Field(alias="configuredMode")
    effective_mode: InferenceMode = Field(alias="effectiveMode")
    torch_installed: bool = Field(alias="torchInstalled")
    cuda_available: bool = Field(alias="cudaAvailable")
    cuda_device_name: str | None = Field(default=None, alias="cudaDeviceName")
    model_dir_configured: bool = Field(alias="modelDirConfigured")
    weights_ready: bool = Field(alias="weightsReady")
    model_files_found: list[str] = Field(default_factory=list, alias="modelFilesFound")
    fallback_reason: str | None = Field(default=None, alias="fallbackReason")
