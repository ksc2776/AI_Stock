"""SMPL-X 기반 3D 아바타 복원 파이프라인 (CUDA 자동 감지 / CPU 폴백 / Mock 모드)."""

from __future__ import annotations

import contextlib
import importlib
import io
import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import numpy as np
from PIL import Image, UnidentifiedImageError

from app.schemas.avatar import (
    AvatarProfile,
    BodyMeasurementsCm,
    InferenceMode,
    MorphWeights,
    MultiViewAnalysisSummary,
    PhotoViewAngle,
)

logger = logging.getLogger(__name__)

DEFAULT_SKIN_TONE_HEX = "#E8C3A9"

# shared/contracts/avatar_schema.json 의 x-canonical-mapping 기준치
REF_HEIGHT_CM = 168.0
REF_CHEST_CM = 88.0
REF_WAIST_CM = 68.0
REF_HIP_CM = 94.0
REF_SHOULDER_WIDTH_CM = 40.0

_MODEL_WEIGHT_EXTENSIONS = (".npz", ".pkl", ".pt", ".pth", ".bin", ".safetensors")
_PREFERRED_SMPLX_NPZ_NAMES = ("SMPLX_NEUTRAL.npz", "SMPLX_FEMALE.npz", "SMPLX_MALE.npz")

_NUM_SMPLX_BETAS = 10
_MIN_TEMPLATE_VERTICES = 32
_MIN_SHOULDER_JOINT_COUNT = 18

# 신체 부위 Y 정규화 구간 (발끝=0.0, 정수리=1.0)
_BAND_CHEST = (0.70, 0.76)
_BAND_WAIST = (0.58, 0.64)
_BAND_HIP = (0.47, 0.54)
_BAND_SHOULDER = (0.79, 0.85)


@dataclass(frozen=True)
class InferenceRuntimeInfo:
    """추론 백엔드 런타임 진단 정보 (호스트 절대 경로 미포함)."""

    configured_mode: str
    effective_mode: InferenceMode
    torch_installed: bool
    cuda_available: bool
    cuda_device_name: str | None
    model_dir_configured: bool
    weights_ready: bool
    model_files_found: list[str]
    fallback_reason: str | None


@dataclass(frozen=True)
class SMPLXModelAsset:
    """안전하게 검증·로딩된 SMPL-X .npz 모델 자산."""

    model_name: str
    v_template: np.ndarray
    shapedirs: np.ndarray
    j_regressor: np.ndarray | None
    vertex_count: int
    beta_count: int


@dataclass(frozen=True)
class SMPLXFitResult:
    """PyTorch 미분 가능 SMPL-X 형상 최적화 결과."""

    betas: list[float]
    predicted_measurements_cm: dict[str, float]
    mae_cm: float
    device: InferenceMode
    vertex_count: int
    iterations: int


_NPZ_ASSET_CACHE: dict[Path, SMPLXModelAsset] = {}
_TORCH_TENSOR_CACHE: dict[tuple[Path, str], tuple[Any, Any, Any | None]] = {}


def clamp(value: float, low: float, high: float) -> float:
    """실수 값을 [low, high] 구간으로 클램핑한다."""
    if not math.isfinite(value):
        raise ValueError("비유한(NaN/Inf) 수치는 허용되지 않습니다.")
    return max(low, min(high, value))


def clamp01(value: float) -> float:
    """실수 값을 [0.0, 1.0] 구간으로 클램핑한다."""
    return clamp(value, 0.0, 1.0)


def _import_torch() -> Any | None:
    """torch 모듈을 안전하게 동적 임포트한다."""
    try:
        return importlib.import_module("torch")
    except (ImportError, ModuleNotFoundError, RuntimeError, OSError):
        return None


def _probe_cuda(torch_module: Any | None) -> tuple[bool, str | None]:
    """CUDA 가용성과 디바이스 이름을 안전하게 확인한다."""
    if torch_module is None:
        return False, None
    cuda_ns = getattr(torch_module, "cuda", None)
    is_available = getattr(cuda_ns, "is_available", None)
    if not callable(is_available):
        return False, None
    try:
        available = bool(is_available())
    except (AttributeError, RuntimeError, OSError):
        return False, None
    if not available:
        return False, None

    device_name: str | None = None
    get_name = getattr(cuda_ns, "get_device_name", None)
    if callable(get_name):
        try:
            raw_name = get_name(0)
            if isinstance(raw_name, str) and raw_name.strip():
                device_name = raw_name.strip()
        except (RuntimeError, ValueError, IndexError, OSError):
            device_name = None
    return True, device_name


def _list_weight_files(model_dir: str | None) -> list[Path]:
    """모델 디렉터리(및 smplx 하위 폴더)의 가중치 파일 목록을 정렬해 반환한다."""
    if not model_dir:
        return []
    path = Path(model_dir)
    if not path.exists() or not path.is_dir():
        return []
    try:
        found = [
            entry
            for entry in path.rglob("*")
            if entry.is_file() and entry.suffix.lower() in _MODEL_WEIGHT_EXTENSIONS
        ]
    except OSError:
        return []
    return sorted(found, key=lambda item: item.name.lower())


def _has_smplx_weights(model_dir: str | None) -> bool:
    """SMPL-X 모델 가중치 디렉터리와 실제 가중치 파일 존재 여부를 확인한다."""
    return bool(_list_weight_files(model_dir))


def resolve_smplx_npz_path(model_dir: str | None) -> Path | None:
    """모델 디렉터리에서 우선순위에 따라 SMPL-X .npz 가중치 경로를 찾는다."""
    if not model_dir:
        return None
    root = Path(model_dir)
    if not root.exists() or not root.is_dir():
        return None

    search_dirs = [root]
    nested = root / "smplx"
    if nested.exists() and nested.is_dir():
        search_dirs.append(nested)

    for directory in search_dirs:
        for preferred in _PREFERRED_SMPLX_NPZ_NAMES:
            candidate = directory / preferred
            if candidate.is_file():
                return candidate.resolve()

    npz_files = [entry for entry in _list_weight_files(model_dir) if entry.suffix.lower() == ".npz"]
    if npz_files:
        return npz_files[0].resolve()
    return None


def load_smplx_model_asset(model_path: str | Path) -> SMPLXModelAsset:
    """allow_pickle=False로 SMPL-X .npz를 안전하게 로딩하고 배열 shape를 검증한다."""
    resolved = Path(model_path).resolve()
    cached = _NPZ_ASSET_CACHE.get(resolved)
    if cached is not None:
        return cached

    if not resolved.is_file():
        raise FileNotFoundError(f"SMPL-X 모델 파일을 찾을 수 없습니다: {resolved.name}")
    if resolved.suffix.lower() != ".npz":
        raise ValueError(f"지원하지 않는 SMPL-X 가중치 확장자입니다: {resolved.suffix}")

    try:
        with np.load(resolved, allow_pickle=False) as archive:
            if "v_template" not in archive or "shapedirs" not in archive:
                raise ValueError("SMPL-X .npz에 필수 키(v_template, shapedirs)가 없습니다.")

            v_template = np.asarray(archive["v_template"], dtype=np.float32)
            shapedirs = np.asarray(archive["shapedirs"], dtype=np.float32)
            j_regressor: np.ndarray | None = None
            if "J_regressor" in archive:
                raw_j = np.asarray(archive["J_regressor"], dtype=np.float32)
                if raw_j.ndim == 2 and raw_j.shape[1] == v_template.shape[0]:
                    j_regressor = raw_j
    except (OSError, EOFError, KeyError, TypeError, ValueError) as exc:
        if isinstance(exc, ValueError) and "필수 키" in str(exc):
            raise
        raise ValueError(f"SMPL-X .npz 파일 로딩에 실패했습니다: {exc}") from exc

    if v_template.ndim != 2 or v_template.shape[1] != 3:
        raise ValueError(f"v_template shape 오류: 예상 (V, 3), 실제 {v_template.shape}")
    vertex_count = int(v_template.shape[0])
    if vertex_count < _MIN_TEMPLATE_VERTICES:
        raise ValueError(f"v_template 정점 수가 너무 적습니다: {vertex_count}")

    if shapedirs.ndim != 3 or shapedirs.shape[0] != vertex_count or shapedirs.shape[1] != 3:
        raise ValueError(
            f"shapedirs shape 오류: 예상 ({vertex_count}, 3, B), 실제 {shapedirs.shape}"
        )
    beta_count = int(shapedirs.shape[2])
    if beta_count < _NUM_SMPLX_BETAS:
        raise ValueError(
            f"shapedirs beta 차원은 최소 {_NUM_SMPLX_BETAS} 이상이어야 합니다. (실제: {beta_count})"
        )

    shapedirs_slice = shapedirs[:, :, :_NUM_SMPLX_BETAS]
    if not np.isfinite(v_template).all() or not np.isfinite(shapedirs_slice).all():
        raise ValueError("SMPL-X 모델 배열에 비유한(NaN/Inf) 값이 포함되어 있습니다.")
    if j_regressor is not None and not np.isfinite(j_regressor).all():
        raise ValueError("J_regressor 배열에 비유한(NaN/Inf) 값이 포함되어 있습니다.")

    asset = SMPLXModelAsset(
        model_name=resolved.name,
        v_template=v_template,
        shapedirs=shapedirs[:, :, :_NUM_SMPLX_BETAS].copy(),
        j_regressor=j_regressor.copy() if j_regressor is not None else None,
        vertex_count=vertex_count,
        beta_count=_NUM_SMPLX_BETAS,
    )
    _NPZ_ASSET_CACHE[resolved] = asset
    return asset


def clear_model_cache() -> None:
    """캐시된 NumPy 모델 자산과 PyTorch 디바이스 텐서를 해제한다."""
    _NPZ_ASSET_CACHE.clear()
    _TORCH_TENSOR_CACHE.clear()
    torch_module = _import_torch()
    if torch_module is not None:
        cuda_available, _ = _probe_cuda(torch_module)
        if cuda_available:
            empty_cache = getattr(torch_module.cuda, "empty_cache", None)
            if callable(empty_cache):
                with contextlib.suppress(RuntimeError):
                    empty_cache()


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

    torch_module = _import_torch()
    cuda_available, _ = _probe_cuda(torch_module)
    if cuda_available:
        return "cuda"
    return "cpu"


def get_inference_runtime_info(
    configured_mode: str = "auto",
    model_dir: str | None = None,
) -> InferenceRuntimeInfo:
    """PyTorch, CUDA, SMPL-X 가중치 준비 상태와 실제 폴백 사유를 진단한다."""
    normalized = configured_mode.strip().lower()
    torch_module = _import_torch()
    torch_installed = torch_module is not None
    cuda_available, cuda_device_name = _probe_cuda(torch_module)

    weight_files = _list_weight_files(model_dir)
    model_files_found = [entry.name for entry in weight_files]
    weights_ready = bool(weight_files)
    model_dir_configured = bool(model_dir and model_dir.strip())

    effective_mode = detect_inference_mode(configured_mode=normalized, model_dir=model_dir)
    fallback_reason: str | None = None

    if normalized == "mock":
        fallback_reason = "INFERENCE_MODE=mock 으로 명시 설정되었습니다."
    elif not model_dir_configured:
        fallback_reason = "SMPLX_MODEL_DIR 환경변수가 설정되지 않아 mock 모드로 동작합니다."
    elif not weights_ready:
        fallback_reason = (
            "지정된 SMPLX_MODEL_DIR에 가중치 파일(.npz/.pkl/.pt 등)이 없어 mock 모드로 동작합니다."
        )
    elif not torch_installed:
        fallback_reason = "PyTorch가 설치되어 있지 않아 실추론 시 mock 모드로 폴백됩니다."
    elif normalized == "auto" and not cuda_available:
        fallback_reason = "CUDA GPU를 감지하지 못해 CPU 추론으로 폴백합니다."

    return InferenceRuntimeInfo(
        configured_mode=normalized,
        effective_mode=effective_mode,
        torch_installed=torch_installed,
        cuda_available=cuda_available,
        cuda_device_name=cuda_device_name,
        model_dir_configured=model_dir_configured,
        weights_ready=weights_ready,
        model_files_found=model_files_found,
        fallback_reason=fallback_reason,
    )


def _ramanujan_ellipse_circumference(torch_module: Any, a: Any, b: Any) -> Any:
    """타원 반경 (a, b)로부터 미분 가능한 Ramanujan 근사 둘레를 계산한다."""
    eps = 1e-6
    a_safe = torch_module.clamp(a, min=eps)
    b_safe = torch_module.clamp(b, min=eps)
    inner = torch_module.clamp((3.0 * a_safe + b_safe) * (a_safe + 3.0 * b_safe), min=eps)
    return math.pi * (3.0 * (a_safe + b_safe) - torch_module.sqrt(inner))


def _band_circumference_cm(
    torch_module: Any,
    verts: Any,
    y_min: Any,
    height_m: Any,
    band: tuple[float, float],
    torso_x_clip_m: float = 0.24,
) -> Any:
    """특정 정규화 Y 구간의 정점 슬라이스로부터 둘레(cm)를 미분 가능하게 추정한다."""
    y_low = y_min + height_m * band[0]
    y_high = y_min + height_m * band[1]
    y_center = 0.5 * (y_low + y_high)
    half_band = torch_module.clamp(0.5 * (y_high - y_low), min=1e-3)

    # 팔 정점 간섭을 줄이기 위해 몸통 X 중심부(±torso_x_clip_m)에 가중치를 부여
    with torch_module.no_grad():
        band_mask = (verts[:, 1] >= y_low) & (verts[:, 1] <= y_high) & (
            torch_module.abs(verts[:, 0]) <= torso_x_clip_m
        )
        if int(band_mask.sum().item()) < 6:
            band_mask = (verts[:, 1] >= y_low) & (verts[:, 1] <= y_high)
        if int(band_mask.sum().item()) < 4:
            # 가장 가까운 정점 8개를 안정적 폴백으로 선택
            dists = torch_module.abs(verts[:, 1] - y_center)
            k = min(8, int(verts.shape[0]))
            _, top_indices = torch_module.topk(dists, k=k, largest=False)
            indices = top_indices
        else:
            indices = torch_module.nonzero(band_mask, as_tuple=False).squeeze(-1)

    slice_verts = verts[indices]
    x_rel = slice_verts[:, 0] - slice_verts[:, 0].mean()
    z_rel = slice_verts[:, 2] - slice_verts[:, 2].mean()

    # 가우시안 Y 가중 RMS 반경 * sqrt(2) -> 타원 반장축/반단축 추정 (부드러운 기울기 유지)
    y_weights = torch_module.exp(-0.5 * ((slice_verts[:, 1] - y_center) / half_band) ** 2)
    y_weights = y_weights / torch_module.clamp(y_weights.sum(), min=1e-6)

    scale_factor = math.sqrt(2.0)
    a = torch_module.sqrt(torch_module.clamp((y_weights * x_rel * x_rel).sum(), min=1e-8))
    b = torch_module.sqrt(torch_module.clamp((y_weights * z_rel * z_rel).sum(), min=1e-8))
    circ = _ramanujan_ellipse_circumference(torch_module, a * scale_factor, b * scale_factor)
    return circ * 100.0


def compute_mesh_anthropometrics_torch(
    torch_module: Any,
    verts: Any,
    j_regressor: Any | None = None,
) -> dict[str, Any]:
    """SMPL-X 정점 텐서(m, Y-up)에서 5대 신체 치수(cm)를 미분 가능하게 계산한다."""
    y_coords = verts[:, 1]
    y_min = y_coords.min()
    y_max = y_coords.max()
    height_m = torch_module.clamp(y_max - y_min, min=0.5)
    height_cm = height_m * 100.0

    chest_cm = _band_circumference_cm(torch_module, verts, y_min, height_m, _BAND_CHEST)
    waist_cm = _band_circumference_cm(torch_module, verts, y_min, height_m, _BAND_WAIST)
    hip_cm = _band_circumference_cm(torch_module, verts, y_min, height_m, _BAND_HIP)

    if j_regressor is not None and int(j_regressor.shape[0]) >= _MIN_SHOULDER_JOINT_COUNT:
        joints = torch_module.matmul(j_regressor, verts)
        shoulder_vec = joints[16] - joints[17]
        shoulder_width_cm = torch_module.sqrt(
            torch_module.clamp((shoulder_vec * shoulder_vec).sum(), min=1e-8)
        ) * 100.0
    else:
        y_low = y_min + height_m * _BAND_SHOULDER[0]
        y_high = y_min + height_m * _BAND_SHOULDER[1]
        with torch_module.no_grad():
            shoulder_mask = (y_coords >= y_low) & (y_coords <= y_high)
            if int(shoulder_mask.sum().item()) < 4:
                k = min(8, int(verts.shape[0]))
                _, indices = torch_module.topk(
                    torch_module.abs(y_coords - 0.5 * (y_low + y_high)),
                    k=k,
                    largest=False,
                )
            else:
                indices = torch_module.nonzero(shoulder_mask, as_tuple=False).squeeze(-1)
        x_slice = verts[indices, 0]
        shoulder_width_cm = (x_slice.max() - x_slice.min()) * 100.0

    return {
        "height": height_cm,
        "chest": chest_cm,
        "waist": waist_cm,
        "hip": hip_cm,
        "shoulderWidth": shoulder_width_cm,
    }


def _get_device_tensors(
    torch_module: Any,
    model_path: Path,
    device_name: str,
) -> tuple[SMPLXModelAsset, Any, Any, Any | None]:
    asset = load_smplx_model_asset(model_path)
    cache_key = (model_path.resolve(), device_name)
    cached = _TORCH_TENSOR_CACHE.get(cache_key)
    if cached is not None:
        v_t, d_t, j_t = cached
        return asset, v_t, d_t, j_t

    device = torch_module.device(device_name)
    v_t = torch_module.from_numpy(asset.v_template).to(device=device, dtype=torch_module.float32)
    d_t = torch_module.from_numpy(asset.shapedirs).to(device=device, dtype=torch_module.float32)
    j_t = (
        torch_module.from_numpy(asset.j_regressor).to(device=device, dtype=torch_module.float32)
        if asset.j_regressor is not None
        else None
    )
    _TORCH_TENSOR_CACHE[cache_key] = (v_t, d_t, j_t)
    return asset, v_t, d_t, j_t


def fit_smplx_betas_torch(
    measurements: BodyMeasurementsCm,
    model_path: str | Path,
    *,
    device: InferenceMode = "cpu",
    steps: int = 80,
    lr: float = 0.05,
    prior_weight: float = 0.01,
    tol_cm: float = 0.05,
    min_steps: int = 12,
) -> SMPLXFitResult:
    """PyTorch Adam 최적화로 목표 신체 치수에 맞는 10차원 SMPL-X betas를 피팅한다."""
    if device not in {"cuda", "cpu"}:
        raise ValueError(f"PyTorch 피팅 디바이스는 'cuda' 또는 'cpu'여야 합니다. (입력: {device})")

    torch_module = _import_torch()
    if torch_module is None:
        raise ImportError("PyTorch가 설치되어 있지 않아 실추론을 실행할 수 없습니다.")

    resolved_path = Path(model_path).resolve()
    asset, v_template, shapedirs, j_regressor = _get_device_tensors(
        torch_module,
        resolved_path,
        device,
    )

    torch_module.manual_seed(0)
    init_betas = measurements_to_betas(measurements)
    betas = torch_module.tensor(
        init_betas,
        dtype=torch_module.float32,
        device=v_template.device,
        requires_grad=True,
    )
    optimizer = torch_module.optim.Adam([betas], lr=lr)

    targets = {
        "height": float(measurements.height),
        "chest": float(measurements.chest),
        "waist": float(measurements.waist),
        "hip": float(measurements.hip),
        "shoulderWidth": float(measurements.shoulder_width),
    }
    scales = {
        "height": 15.0,
        "chest": 12.0,
        "waist": 12.0,
        "hip": 12.0,
        "shoulderWidth": 5.0,
    }

    total_steps = max(1, steps)
    actual_iterations = 0
    min_check_step = max(1, min_steps)

    for step_idx in range(total_steps):
        actual_iterations = step_idx + 1
        optimizer.zero_grad()
        verts = v_template + torch_module.einsum("ijk,k->ij", shapedirs, betas)
        preds = compute_mesh_anthropometrics_torch(torch_module, verts, j_regressor)

        data_loss = sum(((preds[key] - targets[key]) / scales[key]) ** 2 for key in targets)
        prior_loss = prior_weight * torch_module.mean(betas * betas)
        loss = data_loss + prior_loss
        loss.backward()
        optimizer.step()

        with torch_module.no_grad():
            betas.clamp_(-3.0, 3.0)

        if actual_iterations >= min_check_step and tol_cm > 0:
            with torch_module.no_grad():
                eval_verts = v_template + torch_module.einsum("ijk,k->ij", shapedirs, betas)
                eval_preds = compute_mesh_anthropometrics_torch(
                    torch_module,
                    eval_verts,
                    j_regressor,
                )
                max_err = max(
                    abs(float(eval_preds[key].item()) - targets[key])
                    for key in targets
                )
            if max_err <= tol_cm:
                break

    with torch_module.no_grad():
        final_verts = v_template + torch_module.einsum("ijk,k->ij", shapedirs, betas)
        final_preds = compute_mesh_anthropometrics_torch(torch_module, final_verts, j_regressor)
        pred_dict = {key: round(float(val.item()), 4) for key, val in final_preds.items()}
        mae_cm = sum(abs(pred_dict[key] - targets[key]) for key in targets) / len(targets)
        fitted_betas = [
            clamp(round(clamp(float(val), -3.0, 3.0), 6), -3.0, 3.0)
            for val in betas.detach().cpu().tolist()
        ]

    return SMPLXFitResult(
        betas=fitted_betas,
        predicted_measurements_cm=pred_dict,
        mae_cm=round(mae_cm, 4),
        device=device,
        vertex_count=asset.vertex_count,
        iterations=actual_iterations,
    )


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
    if len(betas) != _NUM_SMPLX_BETAS:
        raise ValueError(
            f"smplxBetas는 정확히 {_NUM_SMPLX_BETAS}개 원소여야 합니다. (입력: {len(betas)})"
        )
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


def _rgb_to_hex(rgb: np.ndarray) -> str:
    r, g, b = (int(clamp(round(float(c)), 0.0, 255.0)) for c in rgb[:3])
    return f"#{r:02X}{g:02X}{b:02X}"


def _decode_rgb_array(image_bytes: bytes | None, max_dim: int = 192) -> np.ndarray | None:
    if not image_bytes:
        return None
    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            rgb_img = img.convert("RGB")
            width, height = rgb_img.size
            if width < 1 or height < 1:
                return None
            rgb_img.thumbnail((max_dim, max_dim))
            arr = np.asarray(rgb_img, dtype=np.float32)
            if arr.ndim != 3 or arr.shape[2] != 3 or arr.size == 0:
                return None
            return arr
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return None


def _build_foreground_mask(arr: np.ndarray) -> tuple[np.ndarray, bool]:
    """이미지 테두리 대표 배경색과의 색차로 전경 실루엣 마스크를 추정한다."""
    h, w, _ = arr.shape
    if h < 4 or w < 4:
        return np.ones((h, w), dtype=bool), False
    border_px = max(1, min(6, min(h, w) // 16))
    border_samples = np.concatenate(
        [
            arr[:border_px, :, :].reshape(-1, 3),
            arr[-border_px:, :, :].reshape(-1, 3),
            arr[:, :border_px, :].reshape(-1, 3),
            arr[:, -border_px:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    bg_rgb = np.median(border_samples, axis=0)
    dist = np.linalg.norm(arr - bg_rgb.reshape(1, 1, 3), axis=2)
    mask = dist > 24.0
    coverage = float(mask.mean())
    if 0.02 <= coverage <= 0.96:
        return mask, True
    return np.ones((h, w), dtype=bool), False


def _extract_median_hex(
    arr: np.ndarray,
    mask: np.ndarray | None = None,
    *,
    min_pixels: int = 4,
    filter_luminance: bool = True,
) -> str | None:
    pixels = arr[mask] if mask is not None else arr.reshape(-1, 3)
    if pixels.shape[0] < min_pixels:
        return None
    if filter_luminance:
        lum = 0.2126 * pixels[:, 0] + 0.7152 * pixels[:, 1] + 0.0722 * pixels[:, 2]
        keep = (lum >= 20.0) & (lum <= 245.0)
        selected = pixels[keep] if int(keep.sum()) >= min_pixels else pixels
    else:
        selected = pixels
    return _rgb_to_hex(np.median(selected, axis=0))


def _hex_to_rgb(color_hex: str) -> np.ndarray:
    clean = color_hex.lstrip("#")
    return np.array(
        [int(clean[0:2], 16), int(clean[2:4], 16), int(clean[4:6], 16)],
        dtype=np.float32,
    )


def _foreground_bbox(mask: np.ndarray) -> tuple[int, int, int, int] | None:
    ys, xs = np.nonzero(mask)
    if ys.size < 16 or xs.size < 16:
        return None
    return int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1


def _band_span_ratio(
    mask: np.ndarray,
    bbox: tuple[int, int, int, int],
    rel_y_low: float,
    rel_y_high: float,
) -> float | None:
    """전경 바운딩박스 높이 대비 특정 Y 구간의 중앙 전경 폭(또는 두께) 비율."""
    y0, y1, _x0, _x1 = bbox
    fg_h = y1 - y0
    if fg_h < 8:
        return None
    row_lo = y0 + int(fg_h * rel_y_low)
    row_hi = max(row_lo + 1, y0 + int(fg_h * rel_y_high))
    spans: list[float] = []
    for row in range(row_lo, min(row_hi, mask.shape[0])):
        cols = np.nonzero(mask[row])[0]
        if cols.size >= 2:
            spans.append(float(cols.max() - cols.min() + 1) / float(fg_h))
    if not spans:
        return None
    return float(np.median(spans))


def _extract_hair_hex_from_view(
    arr: np.ndarray,
    fg_mask: np.ndarray,
    has_fg: bool,
    rel_band: tuple[float, float],
) -> str | None:
    """정면/후면 상단 헤어 영역의 대표 컬러 HEX를 추정한다."""
    h, w, _ = arr.shape
    if has_fg:
        bbox = _foreground_bbox(fg_mask)
        if bbox is not None:
            y0, y1, x0, x1 = bbox
            fg_h = max(1, y1 - y0)
            fg_w = max(1, x1 - x0)
            ry0 = max(0, y0 + int(fg_h * rel_band[0]))
            ry1 = min(h, max(ry0 + 1, y0 + int(fg_h * rel_band[1])))
            rx0 = max(0, x0 + int(fg_w * 0.20))
            rx1 = min(w, max(rx0 + 1, x0 + int(fg_w * 0.80)))
            region_arr = arr[ry0:ry1, rx0:rx1]
            region_mask = fg_mask[ry0:ry1, rx0:rx1]
            return _extract_median_hex(
                region_arr,
                region_mask,
                min_pixels=6,
                filter_luminance=False,
            )
    # 단색/배경 분리 실패 이미지에서는 상단 중앙 영역의 색차가 있는 픽셀이 있는 경우만 추출
    ry0 = max(0, int(h * rel_band[0]))
    ry1 = min(h, max(ry0 + 1, int(h * rel_band[1])))
    rx0 = max(0, int(w * 0.25))
    rx1 = min(w, max(rx0 + 1, int(w * 0.75)))
    top_crop = arr[ry0:ry1, rx0:rx1].reshape(-1, 3)
    center_crop = arr[
        int(h * 0.35) : max(int(h * 0.35) + 1, int(h * 0.65)),
        int(w * 0.35) : max(int(w * 0.35) + 1, int(w * 0.65)),
    ].reshape(-1, 3)
    if top_crop.shape[0] < 4 or center_crop.shape[0] < 4:
        return None
    top_med = np.median(top_crop, axis=0)
    center_med = np.median(center_crop, axis=0)
    if float(np.linalg.norm(top_med - center_med)) < 12.0:
        return None
    return _rgb_to_hex(top_med)


def _ramanujan_circ_np(a: float, b: float) -> float:
    a_safe = max(a, 1e-4)
    b_safe = max(b, 1e-4)
    root = math.sqrt((3.0 * a_safe + b_safe) * (a_safe + 3.0 * b_safe))
    return math.pi * (3.0 * (a_safe + b_safe) - root)


def analyze_multiview_photos(
    front_bytes: bytes | None = None,
    side_bytes: bytes | None = None,
    back_bytes: bytes | None = None,
    fallback_measurements: BodyMeasurementsCm | None = None,
) -> MultiViewAnalysisSummary:
    """순수 NumPy + Pillow 기반 정면/측면/뒷면 사진 외형·실루엣 분석.

    1면/2면/3면 부분 업로드 및 손상된 바이트 입력도 예외 없이 안전하게 처리하며,
    추정 신체 치수는 항상 BodyMeasurementsCm 스키마 범위로 클램핑한다.
    """
    views_provided: list[PhotoViewAngle] = []
    decoded: dict[PhotoViewAngle, tuple[np.ndarray, np.ndarray, bool]] = {}

    for angle, raw in (
        ("front", front_bytes),
        ("side", side_bytes),
        ("back", back_bytes),
    ):
        arr = _decode_rgb_array(raw)
        if arr is not None:
            fg_mask, has_fg = _build_foreground_mask(arr)
            views_provided.append(angle)
            decoded[angle] = (arr, fg_mask, has_fg)

    if not views_provided:
        return MultiViewAnalysisSummary(
            viewsProvided=[],
            estimatedSkinToneHex=DEFAULT_SKIN_TONE_HEX,
            estimatedHairColorHex=None,
            silhouetteConfidence=0.0,
            estimatedMeasurementsCm=fallback_measurements,
        )

    # 1) 정면: 중앙 피부톤 추정 (전경 픽셀 우선, 폴백은 estimate_skin_tone_hex)
    estimated_skin_tone = DEFAULT_SKIN_TONE_HEX
    if "front" in decoded:
        f_arr, f_mask, f_has_fg = decoded["front"]
        h, w, _ = f_arr.shape
        cy0, cy1 = int(h * 0.30), max(int(h * 0.30) + 1, int(h * 0.70))
        cx0, cx1 = int(w * 0.30), max(int(w * 0.30) + 1, int(w * 0.70))
        center_arr = f_arr[cy0:cy1, cx0:cx1]
        center_mask = f_mask[cy0:cy1, cx0:cx1] if f_has_fg else None
        extracted_skin = _extract_median_hex(center_arr, center_mask, min_pixels=8)
        estimated_skin_tone = extracted_skin or estimate_skin_tone_hex(front_bytes)
    else:
        fallback_view = side_bytes if "side" in decoded else back_bytes
        estimated_skin_tone = estimate_skin_tone_hex(fallback_view)

    # 2) 헤어 컬러 추정: 정면 상단 + 후면 상단 보강
    front_hair_hex: str | None = None
    back_hair_hex: str | None = None
    if "front" in decoded:
        f_arr, f_mask, f_has_fg = decoded["front"]
        front_hair_hex = _extract_hair_hex_from_view(f_arr, f_mask, f_has_fg, (0.02, 0.14))
    if "back" in decoded:
        b_arr, b_mask, b_has_fg = decoded["back"]
        back_hair_hex = _extract_hair_hex_from_view(b_arr, b_mask, b_has_fg, (0.03, 0.26))

    if front_hair_hex and back_hair_hex:
        blended_hair = 0.55 * _hex_to_rgb(front_hair_hex) + 0.45 * _hex_to_rgb(back_hair_hex)
        estimated_hair_hex: str | None = _rgb_to_hex(blended_hair)
    else:
        estimated_hair_hex = back_hair_hex or front_hair_hex

    # 3) 실루엣 폭(정면/후면) 및 두께(측면) 비율 측정
    front_ratios: dict[str, float] = {}
    back_ratios: dict[str, float] = {}
    side_ratios: dict[str, float] = {}
    fg_detected_count = 0

    bands = {
        "shoulder": (0.14, 0.23),
        "chest": (0.24, 0.34),
        "waist": (0.35, 0.44),
        "hip": (0.45, 0.55),
    }

    for angle, target in (
        ("front", front_ratios),
        ("back", back_ratios),
        ("side", side_ratios),
    ):
        if angle not in decoded:
            continue
        _arr, mask, has_fg = decoded[angle]
        if not has_fg:
            continue
        bbox = _foreground_bbox(mask)
        if bbox is None:
            continue
        fg_detected_count += 1
        for key, (lo, hi) in bands.items():
            ratio = _band_span_ratio(mask, bbox, lo, hi)
            if ratio is not None:
                target[key] = ratio

    # 정면+후면 폭 안정화 평균
    width_ratios: dict[str, float] = {}
    for key in bands:
        f_val = front_ratios.get(key)
        b_val = back_ratios.get(key)
        if f_val is not None and b_val is not None:
            width_ratios[key] = 0.55 * f_val + 0.45 * b_val
        elif f_val is not None:
            width_ratios[key] = f_val
        elif b_val is not None:
            width_ratios[key] = b_val

    # 4) 신뢰도 산출 (면 수 + 전경 실루엣 분리 성공 여부)
    view_base = {1: 0.28, 2: 0.52, 3: 0.72}.get(len(views_provided), 0.0)
    fg_bonus = 0.08 * fg_detected_count
    confidence = clamp01(round(view_base + fg_bonus, 3))

    # 5) 치수 보정 (기준치/fallback_measurements 대비 타원 둘레 보정)
    base = fallback_measurements or BodyMeasurementsCm(
        height=REF_HEIGHT_CM,
        chest=REF_CHEST_CM,
        waist=REF_WAIST_CM,
        hip=REF_HIP_CM,
        shoulderWidth=REF_SHOULDER_WIDTH_CM,
    )

    ref_width_ratios = {
        "shoulder": 0.24,
        "chest": 0.20,
        "waist": 0.16,
        "hip": 0.21,
    }
    ref_depth_ratios = {
        "chest": 0.14,
        "waist": 0.11,
        "hip": 0.15,
    }
    ref_ellipse_axes = {
        "chest": (0.19, 0.13),
        "waist": (0.15, 0.10),
        "hip": (0.20, 0.14),
    }

    def _adjust_circumference(base_cm: float, region: str) -> float:
        w_scale = 1.0
        d_scale = 1.0
        if region in width_ratios:
            w_scale = clamp(width_ratios[region] / ref_width_ratios[region], 0.75, 1.30)
        if region in side_ratios:
            d_scale = clamp(side_ratios[region] / ref_depth_ratios[region], 0.75, 1.30)
        if w_scale == 1.0 and d_scale == 1.0:
            return base_cm
        a0, b0 = ref_ellipse_axes[region]
        circ_ratio = _ramanujan_circ_np(a0 * w_scale, b0 * d_scale) / _ramanujan_circ_np(a0, b0)
        blend = 0.45 if (region in width_ratios and region in side_ratios) else 0.30
        adjusted = base_cm * (1.0 + blend * (circ_ratio - 1.0))
        return round(adjusted, 1)

    shoulder_cm = base.shoulder_width
    if "shoulder" in width_ratios:
        s_scale = clamp(width_ratios["shoulder"] / ref_width_ratios["shoulder"], 0.80, 1.25)
        shoulder_cm = round(base.shoulder_width * (1.0 + 0.35 * (s_scale - 1.0)), 1)

    estimated_measurements = BodyMeasurementsCm(
        height=round(clamp(base.height, 130.0, 220.0), 1),
        chest=round(clamp(_adjust_circumference(base.chest, "chest"), 60.0, 150.0), 1),
        waist=round(clamp(_adjust_circumference(base.waist, "waist"), 45.0, 140.0), 1),
        hip=round(clamp(_adjust_circumference(base.hip, "hip"), 65.0, 160.0), 1),
        shoulderWidth=round(clamp(shoulder_cm, 30.0, 65.0), 1),
    )

    return MultiViewAnalysisSummary(
        viewsProvided=views_provided,
        estimatedSkinToneHex=estimated_skin_tone,
        estimatedHairColorHex=estimated_hair_hex,
        silhouetteConfidence=confidence,
        estimatedMeasurementsCm=estimated_measurements,
    )


def reconstruct_avatar(
    measurements: BodyMeasurementsCm,
    *,
    image_bytes: bytes | None = None,
    skin_tone_override: str | None = None,
    configured_mode: str = "auto",
    model_dir: str | None = None,
    avatar_id: UUID | None = None,
) -> AvatarProfile:
    """신체 치수와 선택적 이미지로부터 규격화된 AvatarProfile을 생성한다.

    ``cuda``/``cpu`` 모드에서 유효한 SMPL-X `.npz` 모델과 PyTorch가 준비되어 있으면
    실제 미분 가능 형상 최적화를 수행한다. CUDA 오류(OOM 포함) 시 CPU로 재시도하며,
    PyTorch/가중치 부재 또는 손상 시 안전하게 결정론적 ``mock`` 폴백으로 동작한다.
    """
    mode = detect_inference_mode(configured_mode=configured_mode, model_dir=model_dir)
    effective_mode: InferenceMode = mode
    betas: list[float]

    if mode in {"cuda", "cpu"}:
        npz_path = resolve_smplx_npz_path(model_dir)
        if npz_path is None:
            logger.warning("SMPL-X .npz 가중치를 찾지 못해 mock 모드로 폴백합니다.")
            effective_mode = "mock"
            betas = measurements_to_betas(measurements)
        else:
            try:
                fit_result = fit_smplx_betas_torch(
                    measurements,
                    npz_path,
                    device=mode,
                )
                betas = fit_result.betas
                effective_mode = fit_result.device
            except RuntimeError as exc:
                if mode == "cuda":
                    logger.warning("CUDA 추론 실패(%s) — CPU로 자동 폴백합니다.", exc)
                    try:
                        fit_result = fit_smplx_betas_torch(
                            measurements,
                            npz_path,
                            device="cpu",
                        )
                        betas = fit_result.betas
                        effective_mode = "cpu"
                    except (ImportError, ValueError, OSError, RuntimeError) as cpu_exc:
                        logger.warning("CPU 폴백 추론 실패(%s) — mock 모드로 폴백합니다.", cpu_exc)
                        effective_mode = "mock"
                        betas = measurements_to_betas(measurements)
                else:
                    logger.warning("CPU 추론 실패(%s) — mock 모드로 폴백합니다.", exc)
                    effective_mode = "mock"
                    betas = measurements_to_betas(measurements)
            except (ImportError, ValueError, OSError) as exc:
                logger.warning("SMPL-X 실추론 초기화 실패(%s) — mock 모드로 폴백합니다.", exc)
                effective_mode = "mock"
                betas = measurements_to_betas(measurements)
    else:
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
        inferenceMode=effective_mode,
        createdAt=datetime.now(UTC),
    )
