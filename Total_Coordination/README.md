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
$env:INFERENCE_MODE='mock'; .\backend\.venv\Scripts\pytest.exe backend/tests -v
.\backend\.venv\Scripts\ruff.exe check backend
Set-Location frontend; npm run typecheck; npm run lint; npm run test -- --run; npm run build
```
