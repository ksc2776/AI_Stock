"""SMPL-X 기반 3D 아바타 복원 파이프라인 (CUDA 자동 감지 / CPU 폴백 / Mock 모드)."""

from __future__ import annotations

import importlib
import io
import math
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import numpy as np
from PIL import Image, UnidentifiedImageError

from app.schemas.avatar import (
    AvatarProfile,
    BodyMeasurementsCm,
    InferenceMode,
    MorphWeights,
)

DEFAULT_SKIN_TONE_HEX = "#E8C3A9"

# shared/contracts/avatar_schema.json 의 x-canonical-mapping 기준치
REF_HEIGHT_CM = 168.0
REF_CHEST_CM = 88.0
REF_WAIST_CM = 68.0
REF_HIP_CM = 94.0
REF_SHOULDER_WIDTH_CM = 40.0

_MODEL_WEIGHT_EXTENSIONS = (".npz", ".pkl", ".pt", ".pth", ".bin", ".safetensors")


def clamp(value: float, low: float, high: float) -> float:
    """실수 값을 [low, high] 구간으로 클램핑한다."""
    if not math.isfinite(value):
        raise ValueError("비유한(NaN/Inf) 수치는 허용되지 않습니다.")
    return max(low, min(high, value))


def clamp01(value: float) -> float:
    """실수 값을 [0.0, 1.0] 구간으로 클램핑한다."""
    return clamp(value, 0.0, 1.0)


def _has_smplx_weights(model_dir: str | None) -> bool:
    """SMPL-X 모델 가중치 디렉터리와 실제 가중치 파일 존재 여부를 확인한다."""
    if not model_dir:
        return False
    path = Path(model_dir)
    if not path.exists() or not path.is_dir():
        return False
    try:
        return any(
            entry.is_file() and entry.suffix.lower() in _MODEL_WEIGHT_EXTENSIONS
            for entry in path.rglob("*")
        )
    except OSError:
        return False


def detect_inference_mode(
    configured_mode: str = "auto",
    model_dir: str | None = None,
) -> InferenceMode:
    """실행 환경에 따라 추론 모드(cuda | cpu | mock)를 안전하게 결정한다.

    - ``mock`` 명시 시 항상 ``mock``.
    - 모델 가중치 파일이 없으면 ``cpu``/``auto`` 설정이라도 ``mock``으로 폴백.
    - ``auto``인 경우 ``torch``를 동적 임포트하여 ``torch.cuda.is_available()`` 확인 후
      CUDA 지원 시 ``cuda``, 미지원/예외 시 ``cpu`` 반환.
    """
    normalized = configured_mode.strip().lower()
    if normalized == "mock":
        return "mock"

    if not _has_smplx_weights(model_dir):
        return "mock"

    if normalized == "cpu":
        return "cpu"

    try:
        torch_module = importlib.import_module("torch")
        cuda_ns = getattr(torch_module, "cuda", None)
        is_available = getattr(cuda_ns, "is_available", None)
        if callable(is_available) and bool(is_available()):
            return "cuda"
    except (ImportError, ModuleNotFoundError, AttributeError, RuntimeError, OSError):
        return "cpu"

    return "cpu"


def measurements_to_betas(measurements: BodyMeasurementsCm) -> list[float]:
    """avatar_schema.json의 x-canonical-mapping 공식에 따라 10차원 betas를 계산한다."""
    waist_hip_ratio_ref = REF_WAIST_CM / REF_HIP_CM
    raw_betas = [
        (measurements.height - REF_HEIGHT_CM) / 15.0,
        (measurements.chest - REF_CHEST_CM) / 12.0,
        (measurements.waist - REF_WAIST_CM) / 12.0,
        (measurements.hip - REF_HIP_CM) / 12.0,
        (measurements.shoulder_width - REF_SHOULDER_WIDTH_CM) / 5.0,
        ((measurements.waist / measurements.hip) - waist_hip_ratio_ref) * 6.0,
        ((measurements.chest - measurements.waist) - 20.0) / 10.0,
        0.0,
        0.0,
        0.0,
    ]
    return [clamp(round(clamp(val, -3.0, 3.0), 6), -3.0, 3.0) for val in raw_betas]


def betas_to_morph_weights(betas: Sequence[float]) -> MorphWeights:
    """10차원 SMPL-X betas 배열을 5개 표준 MorphTarget 가중치([0, 1])로 변환한다."""
    if len(betas) != 10:
        raise ValueError(f"smplxBetas는 정확히 10개 원소여야 합니다. (입력: {len(betas)})")
    return MorphWeights(
        morph_height_scale=clamp01(round(clamp01((betas[0] + 3.0) / 6.0), 6)),
        morph_chest_scale=clamp01(round(clamp01((betas[1] + 3.0) / 6.0), 6)),
        morph_waist_scale=clamp01(round(clamp01((betas[2] + 3.0) / 6.0), 6)),
        morph_hip_scale=clamp01(round(clamp01((betas[3] + 3.0) / 6.0), 6)),
        morph_shoulder_width=clamp01(round(clamp01((betas[4] + 3.0) / 6.0), 6)),
    )


def estimate_skin_tone_hex(image_bytes: bytes | None) -> str:
    """Pillow로 업로드 이미지 중앙 영역의 대표 RGB를 추정하여 HEX로 반환한다.

    이미지가 없거나 손상/디코딩 실패 시 기본 피부 톤(``#E8C3A9``)을 반환한다.
    """
    if not image_bytes:
        return DEFAULT_SKIN_TONE_HEX

    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            rgb_img = img.convert("RGB")
            width, height = rgb_img.size
            if width < 1 or height < 1:
                return DEFAULT_SKIN_TONE_HEX

            left = int(width * 0.3)
            top = int(height * 0.3)
            right = max(left + 1, int(width * 0.7))
            bottom = max(top + 1, int(height * 0.7))
            crop = rgb_img.crop((left, top, right, bottom))
            crop.thumbnail((64, 64))

            pixels = np.asarray(crop, dtype=np.float32).reshape(-1, 3)
            if pixels.size == 0:
                return DEFAULT_SKIN_TONE_HEX

            # 과도한 암부/명부 배경 픽셀 제외 시도
            luminance = 0.2126 * pixels[:, 0] + 0.7152 * pixels[:, 1] + 0.0722 * pixels[:, 2]
            mask = (luminance >= 25.0) & (luminance <= 245.0)
            selected = pixels[mask] if int(mask.sum()) >= 4 else pixels

            median_rgb = np.median(selected, axis=0)
            r, g, b = (int(clamp(round(float(c)), 0.0, 255.0)) for c in median_rgb)
            return f"#{r:02X}{g:02X}{b:02X}"
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return DEFAULT_SKIN_TONE_HEX


def reconstruct_avatar(
    measurements: BodyMeasurementsCm,
    *,
    image_bytes: bytes | None = None,
    skin_tone_override: str | None = None,
    configured_mode: str = "auto",
    model_dir: str | None = None,
    avatar_id: UUID | None = None,
) -> AvatarProfile:
    """신체 치수와 선택적 이미지로부터 규격화된 AvatarProfile을 생성한다."""
    mode = detect_inference_mode(configured_mode=configured_mode, model_dir=model_dir)
    betas = measurements_to_betas(measurements)
    morph_weights = betas_to_morph_weights(betas)
    skin_tone_hex = (
        skin_tone_override.upper()
        if skin_tone_override is not None
        else estimate_skin_tone_hex(image_bytes)
    )

    return AvatarProfile(
        avatarId=avatar_id or uuid4(),
        measurementsCm=measurements,
        smplxBetas=betas,
        morphWeights=morph_weights,
        skinToneHex=skin_tone_hex,
        inferenceMode=mode,
        createdAt=datetime.now(UTC),
    )
