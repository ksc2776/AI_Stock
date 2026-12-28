# 3D 토탈 코디네이션 아틀리에 MVP

React + Three.js(R3F) + FastAPI + Supabase 기반 3D 토탈 코디네이션(미용·헤어·의상·신발·악세서리) 웹 앱 MVP입니다.

## 디렉터리 구조

- `shared/contracts/` — 공용 JSON 스키마(`avatar_schema.json`) 및 TypeScript 카탈로그 계약(`catalog_types.ts`)
- `backend/` — FastAPI 백엔드 (SMPL-X CUDA/CPU/Mock 복원 파이프라인, 비동기 Job 큐, Supabase 연동, `pytest`)
- `frontend/src/engine/` — R3F 3D 렌더링 엔진 (`SceneCanvas`, `AvatarRig`, `MorphBinder`, `MakeupCompositor`, `MaterialCustomizer`)
- `frontend/src/features/`, `store/`, `lib/`, `App.tsx` — 5대 카테고리 UI, Zustand 전역 상태, API/Supabase 클라이언트
- `scripts/generate_dummy_assets.py` — 순수 Python + NumPy 기반 GLB/SVG 더미 에셋 생성 및 검증기
- `supabase/migrations/001_initial_schema.sql` — PostgreSQL 스키마, RLS 정책, Private Storage 버킷 및 시드
- `.env.example` — 환경변수 템플릿 (실제 비밀값 금지)

## 사전 준비

1. `.env.example`을 참고해 백엔드 `.env`와 프론트엔드 `frontend/.env.local`을 생성합니다.
2. Supabase 사용 시 `supabase/migrations/001_initial_schema.sql`을 적용합니다. (미설정 시 백엔드는 인메모리, 프론트엔드는 게스트/로컬 폴백 모드로 동작합니다.)

## 로컬 실행

### 1. 더미 3D 에셋 생성 및 검증

```powershell
python scripts/generate_dummy_assets.py --verify
```

### 2. 백엔드 (FastAPI)

```powershell
uv venv backend/.venv --python 3.12
uv pip install --python backend/.venv/Scripts/python.exe -r backend/requirements.txt
$env:INFERENCE_MODE='mock'
.\backend\.venv\Scripts\uvicorn.exe app.main:app --app-dir backend --reload --port 8000
```

### 3. 프론트엔드 (Vite + React + R3F)

```powershell
Set-Location frontend
npm install
npm run dev
```

## 검증 명령

```powershell
python scripts/generate_dummy_assets.py --verify
.\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py --synthetic
$env:INFERENCE_MODE='mock'; .\backend\.venv\Scripts\pytest.exe backend/tests -v
.\backend\.venv\Scripts\ruff.exe check backend scripts/verify_smplx_weights.py
Set-Location frontend; npm run typecheck; npm run lint; npm run test -- --run; npm run build
```

## 실제 SMPL-X 가중치 및 CUDA/CPU 추론 설정

기본 CI 및 프로토타입 환경은 `INFERENCE_MODE=mock`으로 즉시 동작합니다. 실제 PyTorch 기반 SMPL-X 미분 가능 형상 피팅을 활성화하려면 아래 순서를 따르세요.

1. **PyTorch 설치** (`backend/requirements-ml.txt` 참고):
   - CPU 전용: `uv pip install --python backend/.venv/Scripts/python.exe --index-url https://download.pytorch.org/whl/cpu torch>=2.4.0`
   - NVIDIA CUDA 12.4: `uv pip install --python backend/.venv/Scripts/python.exe --index-url https://download.pytorch.org/whl/cu124 torch>=2.4.0`
2. **SMPL-X 공식 모델 가중치 배치:**
   - [SMPL-X 공식 사이트](https://smpl-x.is.tue.mpg.de/)에서 비상업 연구용 라이선스 동의 후 `SMPLX_NEUTRAL.npz` 다운로드
   - `backend/models/smplx/SMPLX_NEUTRAL.npz` 경로에 배치 (`.gitignore`로 커밋 차단됨)
3. **환경변수 및 진단:**
   - `.env`에 `INFERENCE_MODE=auto`, `SMPLX_MODEL_DIR=./models/smplx` 설정
   - 가중치/추론 검증: `.\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py`
   - 런타임 상태 확인 API: `GET /api/v1/avatars/runtime` (CUDA 오류/OOM 시 CPU 자동 폴백, 가중치 부재/손상 시 `mock` 안전 폴백)
