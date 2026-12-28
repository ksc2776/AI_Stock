r"""SMPL-X 모델 가중치 및 PyTorch CUDA/CPU 실추론 검증 CLI.

사용 예시:
  .\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py
  .\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py --synthetic
  .\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py --model-dir backend/models/smplx
"""

from __future__ import annotations

import argparse
import os
import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = ROOT_DIR / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.schemas.avatar import BodyMeasurementsCm
from app.services.smplx_pipeline import (
    fit_smplx_betas_torch,
    get_inference_runtime_info,
    load_smplx_model_asset,
    resolve_smplx_npz_path,
)


def create_synthetic_smplx_npz(target_path: Path) -> Path:
    """파이프라인 검증용 합성 SMPL-X 호환 .npz 마네킹을 생성한다."""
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
    # beta[0]: 신장 변화
    shapedirs[:, 1, 0] = y_weights * 0.15
    # beta[1]: 가슴 둘레 변화
    chest_w = np.exp(-0.5 * ((y_weights - 0.73) / 0.045) ** 2)
    shapedirs[:, 0, 1] = verts[:, 0] * chest_w * 0.14
    shapedirs[:, 2, 1] = verts[:, 2] * chest_w * 0.14
    # beta[2]: 허리 둘레 변화
    waist_w = np.exp(-0.5 * ((y_weights - 0.61) / 0.04) ** 2)
    shapedirs[:, 0, 2] = verts[:, 0] * waist_w * 0.18
    shapedirs[:, 2, 2] = verts[:, 2] * waist_w * 0.18
    # beta[3]: 골반 둘레 변화
    hip_w = np.exp(-0.5 * ((y_weights - 0.505) / 0.045) ** 2)
    shapedirs[:, 0, 3] = verts[:, 0] * hip_w * 0.13
    shapedirs[:, 2, 3] = verts[:, 2] * hip_w * 0.13
    # beta[4]: 어깨 너비 변화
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


def _print_guidance() -> None:
    print("\n[안내] 공식 SMPL-X 모델 가중치가 아직 배치되지 않았습니다.")
    print("  1. https://smpl-x.is.tue.mpg.de/ 에서 비상업 연구용 라이선스 동의 후 다운로드")
    print("  2. SMPLX_NEUTRAL.npz 파일을 backend/models/smplx/SMPLX_NEUTRAL.npz 에 복사")
    print("  3. .env에 INFERENCE_MODE=auto, SMPLX_MODEL_DIR=./models/smplx 설정 후 재실행")


def main() -> int:
    parser = argparse.ArgumentParser(description="SMPL-X 가중치 및 PyTorch 추론 검증 CLI")
    parser.add_argument(
        "--model-dir",
        default=os.environ.get("SMPLX_MODEL_DIR") or str(BACKEND_DIR / "models" / "smplx"),
        help="SMPL-X 가중치 디렉터리 경로 (기본: backend/models/smplx)",
    )
    parser.add_argument(
        "--synthetic",
        action="store_true",
        help="공식 가중치 없이 임시 합성 SMPL-X .npz로 PyTorch 실추론 수렴을 검증",
    )
    args = parser.parse_args()

    info = get_inference_runtime_info(configured_mode="auto", model_dir=args.model_dir)
    print("=== SMPL-X Inference Runtime ===")
    print(f"  torchInstalled : {info.torch_installed}")
    print(f"  cudaAvailable  : {info.cuda_available} ({info.cuda_device_name or 'N/A'})")
    print(f"  weightsReady   : {info.weights_ready}")
    print(f"  modelFilesFound: {info.model_files_found}")
    print(f"  effectiveMode  : {info.effective_mode}")
    if info.fallback_reason:
        print(f"  fallbackReason : {info.fallback_reason}")

    target_measurements = BodyMeasurementsCm(
        height=175.0,
        chest=92.0,
        waist=72.0,
        hip=98.0,
        shoulderWidth=42.5,
    )

    if args.synthetic:
        if not info.torch_installed:
            print("[FAIL] --synthetic 검증에는 PyTorch 설치가 필요합니다. (backend/requirements-ml.txt 참고)")
            return 1
        with tempfile.TemporaryDirectory() as tmp_dir:
            npz_path = create_synthetic_smplx_npz(Path(tmp_dir) / "SMPLX_SYNTHETIC.npz")
            asset = load_smplx_model_asset(npz_path)
            device = "cuda" if info.cuda_available else "cpu"
            result = fit_smplx_betas_torch(target_measurements, npz_path, device=device, steps=120)
            print("\n=== Synthetic PyTorch Fit Smoke Test ===")
            print(f"  model    : {asset.model_name} (V={asset.vertex_count}, B={asset.beta_count})")
            print(f"  device   : {result.device}")
            print(f"  steps    : {result.iterations}")
            print(f"  maeCm    : {result.mae_cm:.4f}")
            print(f"  predicted: {result.predicted_measurements_cm}")
            print(f"  betas    : {result.betas}")
            if result.mae_cm >= 2.5:
                print(f"[FAIL] 합성 SMPL-X 최적화 MAE가 너무 큽니다: {result.mae_cm:.4f} cm")
                return 1
            print("SYNTHETIC VERIFICATION PASSED")
            return 0

    npz_path = resolve_smplx_npz_path(args.model_dir)
    if npz_path is None:
        _print_guidance()
        return 0

    asset = load_smplx_model_asset(npz_path)
    print(f"\n[OK] SMPL-X .npz 검증 통과: {asset.model_name} (V={asset.vertex_count}, B={asset.beta_count})")
    if info.torch_installed:
        device = "cuda" if info.cuda_available else "cpu"
        result = fit_smplx_betas_torch(target_measurements, npz_path, device=device, steps=80)
        print(f"[OK] PyTorch 스모크 테스트 통과: device={result.device}, maeCm={result.mae_cm:.4f}")
    else:
        print("[WARN] PyTorch 미설치 상태입니다. backend/requirements-ml.txt를 참고해 설치하세요.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
