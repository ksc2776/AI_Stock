"""SMPL-X 복원 파이프라인 단위 테스트."""

from __future__ import annotations

import io
import math
import sys
import types
from pathlib import Path

import pytest
from PIL import Image

from app.schemas.avatar import BodyMeasurementsCm
from app.services.smplx_pipeline import (
    DEFAULT_SKIN_TONE_HEX,
    betas_to_morph_weights,
    detect_inference_mode,
    estimate_skin_tone_hex,
    measurements_to_betas,
    reconstruct_avatar,
)


def _make_solid_image_bytes(rgb: tuple[int, int, int], fmt: str = "PNG") -> bytes:
    img = Image.new("RGB", (64, 64), color=rgb)
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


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
