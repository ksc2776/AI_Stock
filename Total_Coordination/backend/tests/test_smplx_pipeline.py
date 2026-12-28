"""SMPL-X 복원 파이프라인 단위 테스트 (PyTorch 실추론 및 폴백 검증 포함)."""

from __future__ import annotations

import io
import math
import sys
import types
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from jsonschema import Draft202012Validator, FormatChecker
from PIL import Image

from app.schemas.avatar import BodyMeasurementsCm, InferenceMode
from app.services import smplx_pipeline
from app.services.smplx_pipeline import (
    DEFAULT_SKIN_TONE_HEX,
    betas_to_morph_weights,
    clear_model_cache,
    detect_inference_mode,
    estimate_skin_tone_hex,
    fit_smplx_betas_torch,
    get_inference_runtime_info,
    load_smplx_model_asset,
    measurements_to_betas,
    reconstruct_avatar,
)


def _make_solid_image_bytes(rgb: tuple[int, int, int], fmt: str = "PNG") -> bytes:
    img = Image.new("RGB", (64, 64), color=rgb)
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def _create_synthetic_smplx_npz(target_path: Path) -> Path:
    rings = 32
    segs = 24
    y_norm = np.linspace(0.0, 1.0, rings, dtype=np.float32)
    theta = np.linspace(0.0, 2.0 * np.pi, segs, endpoint=False, dtype=np.float32)

    height_ref = 1.68
    rx = np.full(rings, 0.14, dtype=np.float32)
    rz = np.full(rings, 0.10, dtype=np.float32)

    for idx, yn in enumerate(y_norm):
        if 0.45 <= yn <= 0.56:
            rx[idx], rz[idx] = 0.17, 0.125
        elif 0.56 < yn <= 0.66:
            rx[idx], rz[idx] = 0.125, 0.09
        elif 0.66 < yn <= 0.77:
            rx[idx], rz[idx] = 0.16, 0.115
        elif 0.77 < yn <= 0.87:
            rx[idx], rz[idx] = 0.20, 0.10

    verts = np.zeros((rings * segs, 3), dtype=np.float32)
    y_weights = np.zeros((rings * segs,), dtype=np.float32)
    for r_idx, yn in enumerate(y_norm):
        for s_idx, ang in enumerate(theta):
            v_idx = r_idx * segs + s_idx
            verts[v_idx, 0] = rx[r_idx] * np.cos(ang)
            verts[v_idx, 1] = yn * height_ref
            verts[v_idx, 2] = rz[r_idx] * np.sin(ang)
            y_weights[v_idx] = yn

    shapedirs = np.zeros((verts.shape[0], 3, 10), dtype=np.float32)
    shapedirs[:, 1, 0] = y_weights * 0.15
    chest_w = np.exp(-0.5 * ((y_weights - 0.73) / 0.045) ** 2)
    shapedirs[:, 0, 1] = verts[:, 0] * chest_w * 0.14
    shapedirs[:, 2, 1] = verts[:, 2] * chest_w * 0.14
    waist_w = np.exp(-0.5 * ((y_weights - 0.61) / 0.04) ** 2)
    shapedirs[:, 0, 2] = verts[:, 0] * waist_w * 0.18
    shapedirs[:, 2, 2] = verts[:, 2] * waist_w * 0.18
    hip_w = np.exp(-0.5 * ((y_weights - 0.505) / 0.045) ** 2)
    shapedirs[:, 0, 3] = verts[:, 0] * hip_w * 0.13
    shapedirs[:, 2, 3] = verts[:, 2] * hip_w * 0.13
    shoulder_w = np.exp(-0.5 * ((y_weights - 0.82) / 0.04) ** 2)
    shapedirs[:, 0, 4] = np.sign(verts[:, 0]) * shoulder_w * 0.025

    j_regressor = np.zeros((18, verts.shape[0]), dtype=np.float32)
    shoulder_band = (y_weights >= 0.79) & (y_weights <= 0.85)
    left_mask = shoulder_band & (verts[:, 0] > 0.15)
    right_mask = shoulder_band & (verts[:, 0] < -0.15)
    j_regressor[16, left_mask] = 1.0 / max(1, int(left_mask.sum()))
    j_regressor[17, right_mask] = 1.0 / max(1, int(right_mask.sum()))

    np.savez(target_path, v_template=verts, shapedirs=shapedirs, J_regressor=j_regressor)
    return target_path


def test_canonical_reference_measurements_produce_zero_betas_and_half_morphs() -> None:
    ref = BodyMeasurementsCm(
        height=168.0,
        chest=88.0,
        waist=68.0,
        hip=94.0,
        shoulderWidth=40.0,
    )
    betas = measurements_to_betas(ref)
    assert len(betas) == 10
    for beta in betas:
        assert math.isclose(beta, 0.0, abs_tol=1e-6)

    weights = betas_to_morph_weights(betas)
    assert weights.morph_height_scale == pytest.approx(0.5, abs=1e-6)
    assert weights.morph_chest_scale == pytest.approx(0.5, abs=1e-6)
    assert weights.morph_waist_scale == pytest.approx(0.5, abs=1e-6)
    assert weights.morph_hip_scale == pytest.approx(0.5, abs=1e-6)
    assert weights.morph_shoulder_width == pytest.approx(0.5, abs=1e-6)


def test_measurements_to_betas_exact_formula_and_clamping() -> None:
    extreme = BodyMeasurementsCm(
        height=220.0,
        chest=150.0,
        waist=140.0,
        hip=65.0,
        shoulderWidth=65.0,
    )
    betas = measurements_to_betas(extreme)
    assert betas[0] == 3.0
    assert betas[1] == 3.0
    assert betas[2] == 3.0
    assert betas[3] == pytest.approx((65.0 - 94.0) / 12.0, abs=1e-5)
    assert betas[4] == 3.0
    assert betas[5] == 3.0
    assert betas[6] == pytest.approx(((150.0 - 140.0) - 20.0) / 10.0, abs=1e-5)
    assert betas[7:] == [0.0, 0.0, 0.0]

    for beta in betas:
        assert -3.0 <= beta <= 3.0

    weights = betas_to_morph_weights(betas)
    for value in weights.model_dump().values():
        assert 0.0 <= value <= 1.0


def test_betas_to_morph_weights_rejects_wrong_length() -> None:
    with pytest.raises(ValueError, match="10"):
        betas_to_morph_weights([0.0] * 9)


def test_detect_inference_mode_mock_and_missing_weights(tmp_path: Path) -> None:
    assert detect_inference_mode("mock", str(tmp_path)) == "mock"
    assert detect_inference_mode("auto", None) == "mock"
    assert detect_inference_mode("auto", str(tmp_path)) == "mock"
    assert detect_inference_mode("cpu", str(tmp_path)) == "mock"


def test_detect_inference_mode_auto_cuda_and_cpu_with_weights(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    weight_file = tmp_path / "SMPLX_NEUTRAL.npz"
    weight_file.write_bytes(b"placeholder")

    assert detect_inference_mode("cpu", str(tmp_path)) == "cpu"

    fake_torch_cuda = types.SimpleNamespace(
        cuda=types.SimpleNamespace(is_available=lambda: True)
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch_cuda)
    assert detect_inference_mode("auto", str(tmp_path)) == "cuda"

    fake_torch_cpu = types.SimpleNamespace(
        cuda=types.SimpleNamespace(is_available=lambda: False)
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch_cpu)
    assert detect_inference_mode("auto", str(tmp_path)) == "cpu"


def test_estimate_skin_tone_from_image_and_fallbacks() -> None:
    assert estimate_skin_tone_hex(None) == DEFAULT_SKIN_TONE_HEX
    assert estimate_skin_tone_hex(b"") == DEFAULT_SKIN_TONE_HEX
    assert estimate_skin_tone_hex(b"not-an-image") == DEFAULT_SKIN_TONE_HEX

    img_bytes = _make_solid_image_bytes((220, 180, 150))
    assert estimate_skin_tone_hex(img_bytes) == "#DCB496"


def test_reconstruct_avatar_is_deterministic_for_same_inputs() -> None:
    measurements = BodyMeasurementsCm(
        height=175.0,
        chest=92.0,
        waist=74.0,
        hip=98.0,
        shoulderWidth=43.0,
    )
    img_bytes = _make_solid_image_bytes((210, 170, 140))

    p1 = reconstruct_avatar(measurements, image_bytes=img_bytes, configured_mode="mock")
    p2 = reconstruct_avatar(measurements, image_bytes=img_bytes, configured_mode="mock")

    assert p1.smplx_betas == p2.smplx_betas
    assert p1.morph_weights == p2.morph_weights
    assert p1.skin_tone_hex == p2.skin_tone_hex == "#D2AA8C"
    assert p1.inference_mode == "mock"


def test_load_smplx_model_asset_validates_and_rejects_corrupt(tmp_path: Path) -> None:
    clear_model_cache()
    good_path = _create_synthetic_smplx_npz(tmp_path / "SMPLX_NEUTRAL.npz")
    asset = load_smplx_model_asset(good_path)
    assert asset.model_name == "SMPLX_NEUTRAL.npz"
    assert asset.vertex_count == 32 * 24
    assert asset.beta_count == 10
    assert asset.j_regressor is not None

    bad_keys = tmp_path / "BAD_KEYS.npz"
    np.savez(bad_keys, v_template=np.zeros((64, 3), dtype=np.float32))
    with pytest.raises(ValueError, match="필수 키"):
        load_smplx_model_asset(bad_keys)

    corrupt = tmp_path / "CORRUPT.npz"
    corrupt.write_bytes(b"not-a-valid-npz-archive")
    with pytest.raises(ValueError, match="로딩"):
        load_smplx_model_asset(corrupt)

    clear_model_cache()


def test_pytorch_cpu_smplx_fit_converges_and_matches_schema(
    tmp_path: Path,
    avatar_schema: dict[str, Any],
) -> None:
    torch = pytest.importorskip("torch")
    assert torch is not None
    clear_model_cache()

    npz_path = _create_synthetic_smplx_npz(tmp_path / "SMPLX_NEUTRAL.npz")
    measurements = BodyMeasurementsCm(
        height=175.0,
        chest=92.0,
        waist=72.0,
        hip=98.0,
        shoulderWidth=42.5,
    )

    fit_result = fit_smplx_betas_torch(measurements, npz_path, device="cpu", steps=100)
    assert fit_result.device == "cpu"
    assert len(fit_result.betas) == 10
    assert all(-3.0 <= b <= 3.0 for b in fit_result.betas)
    assert fit_result.mae_cm < 2.5

    p1 = reconstruct_avatar(measurements, configured_mode="cpu", model_dir=str(tmp_path))
    p2 = reconstruct_avatar(measurements, configured_mode="cpu", model_dir=str(tmp_path))
    assert p1.inference_mode == "cpu"
    assert p1.smplx_betas == p2.smplx_betas
    assert p1.morph_weights == p2.morph_weights

    validator = Draft202012Validator(avatar_schema, format_checker=FormatChecker())
    validator.validate(p1.model_dump(mode="json", by_alias=True))
    clear_model_cache()


def test_reconstruct_avatar_cuda_oom_falls_back_to_cpu_and_corrupt_falls_back_to_mock(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_model_cache()
    good_dir = tmp_path / "good_models"
    good_dir.mkdir()
    _create_synthetic_smplx_npz(good_dir / "SMPLX_NEUTRAL.npz")
    measurements = BodyMeasurementsCm(
        height=172.0,
        chest=90.0,
        waist=70.0,
        hip=95.0,
        shoulderWidth=41.0,
    )

    monkeypatch.setattr(smplx_pipeline, "detect_inference_mode", lambda **_: "cuda")
    real_fit = smplx_pipeline.fit_smplx_betas_torch
    calls: list[str] = []

    def _mock_cuda_oom(
        meas: BodyMeasurementsCm,
        model_path: str | Path,
        *,
        device: InferenceMode = "cpu",
        steps: int = 80,
        lr: float = 0.05,
        prior_weight: float = 0.01,
        tol_cm: float = 0.05,
        min_steps: int = 12,
    ) -> smplx_pipeline.SMPLXFitResult:
        calls.append(device)
        if device == "cuda":
            raise RuntimeError("CUDA out of memory")
        return real_fit(
            meas,
            model_path,
            device=device,
            steps=steps,
            lr=lr,
            prior_weight=prior_weight,
            tol_cm=tol_cm,
            min_steps=min_steps,
        )

    monkeypatch.setattr(smplx_pipeline, "fit_smplx_betas_torch", _mock_cuda_oom)

    profile = reconstruct_avatar(measurements, configured_mode="auto", model_dir=str(good_dir))
    assert calls == ["cuda", "cpu"]
    assert profile.inference_mode == "cpu"

    # 손상된 .npz는 예외 없이 mock 모드로 안전 폴백
    monkeypatch.undo()
    corrupt_dir = tmp_path / "corrupt_models"
    corrupt_dir.mkdir()
    (corrupt_dir / "SMPLX_NEUTRAL.npz").write_bytes(b"corrupted-bytes")
    clear_model_cache()

    fallback_profile = reconstruct_avatar(
        measurements,
        configured_mode="cpu",
        model_dir=str(corrupt_dir),
    )
    assert fallback_profile.inference_mode == "mock"
    assert fallback_profile.smplx_betas == measurements_to_betas(measurements)

    info = get_inference_runtime_info(configured_mode="auto", model_dir=str(good_dir))
    assert info.weights_ready is True
    assert info.model_files_found == ["SMPLX_NEUTRAL.npz"]
    clear_model_cache()


def test_pytorch_smplx_fit_early_stops_within_tolerance(tmp_path: Path) -> None:
    torch = pytest.importorskip("torch")
    assert torch is not None
    clear_model_cache()

    npz_path = _create_synthetic_smplx_npz(tmp_path / "SMPLX_NEUTRAL.npz")
    measurements = BodyMeasurementsCm(
        height=168.0,
        chest=88.0,
        waist=68.0,
        hip=94.0,
        shoulderWidth=40.0,
    )

    early_res = fit_smplx_betas_torch(
        measurements,
        npz_path,
        device="cpu",
        steps=80,
        tol_cm=10.0,
        min_steps=12,
    )
    assert early_res.iterations == 12
    assert early_res.iterations < 80

    full_res = fit_smplx_betas_torch(
        measurements,
        npz_path,
        device="cpu",
        steps=20,
        tol_cm=0.0,
        min_steps=12,
    )
    assert full_res.iterations == 20
    clear_model_cache()
