# 3D 토탈 코디네이션 웹 앱 개발 설계서 (`docs/upgrade_plan.md`)

> **안티그래비티 실행 모드:** 모드 B — `Orchestrator (Gemini Neon High)` + `/swarm` 병렬 팀  
> **선택 이유:** Python 3D 복원 백엔드, R3F 3D 렌더링 엔진, 5대 카테고리 UI·DB 연동, 에셋·인프라가 파일 경계 충돌 없이 4개 독립 모듈로 분리 가능하므로 `/swarm` 병렬 구현과 `@verifier` 독립 검증을 적용하는 것이 가장 빠르고 안정적입니다.  
> **할당량 주의:** `/swarm`은 단일 스레드보다 할당량을 빠르게 소모합니다. Google AI Pro 플랜에서는 실행 전 모델 메뉴의 `View Usage`에서 잔여 할당량을 먼저 확인하세요.

---

## 1. 확정 프로젝트 스펙 및 아키텍처

| 영역 | 확정 기술 및 범위 |
| --- | --- |
| 프론트엔드 / 3D | React (Vite + TypeScript) + Three.js / React Three Fiber (R3F) + Zustand + Tailwind CSS |
| 코디네이션 MVP | 미용(메이크업) · 헤어 · 의상 · 신발 · 악세서리 5개 카테고리 3D 파츠 교체 및 컬러/텍스처 커스텀 |
| 3D 아바타 복원 | Python (FastAPI) 백엔드 + SMPL-X 기반 체형·얼굴 파라미터 복원 (연구/프로토타입 비상업 허용) |
| GPU / 추론 전략 | CUDA 자동 감지 + CPU 폴백 + 비동기 Job 큐 (`INFERENCE_MODE=auto\|cpu\|mock`) |
| 의상 피팅 / 클리핑 | 프론트엔드 쉐이더 및 MorphTarget으로 가슴·허리·어깨·골반 부위를 `betas` 값에 실시간 연동 |
| 초기 에셋 전략 | 절차적 샘플/더미 GLB 자동 생성 파이프라인 + 오프스크린 `CanvasTexture` 메이크업 레이어 합성 |
| 인증 / DB / 저장소 | Supabase (Auth, PostgreSQL + RLS, Private Storage Bucket + 만료형 Signed URL) |

---

## 2. 디렉터리 구조 및 `/swarm` 워커 파일 경계

병렬 작업 시 파일 충돌을 원천 차단하기 위해 **0단계(코디네이터 계약 잠금)** 이후 각 워커는 지정된 소유 경로만 수정합니다.

```text
project-root/
├── docs/
│   └── upgrade_plan.md              # 본 설계서 (읽기 전용 기준)
├── shared/
│   └── contracts/                   # [0단계 코디네이터 선행 생성 후 읽기 전용]
│       ├── avatar_schema.json       # 신체 치수 <-> SMPL-X betas <-> MorphTarget 매핑 규격
│       └── catalog_types.ts         # 5대 카테고리 및 코디/메이크업 공용 타입
├── backend/                         # [@worker-backend 전용]
│   ├── app/
│   │   ├── main.py                  # FastAPI 엔트리포인트 & CORS
│   │   ├── config.py                # 환경변수 검증 (Pydantic Settings)
│   │   ├── schemas/                 # Pydantic 입출력 스키마
│   │   ├── routers/                 # avatars.py, catalog.py, outfits.py
│   │   └── services/
│   │       ├── smplx_pipeline.py    # SMPL-X 복원 엔진 (CUDA/CPU/Mock 분기)
│   │       ├── job_queue.py         # 비동기 복원 Job 상태 관리
│   │       └── supabase_client.py   # DB 및 Private Storage Signed URL 연동
│   ├── tests/                       # pytest 단위·통합 테스트
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── engine/                  # [@worker-3d 전용]
│   │   │   ├── SceneCanvas.tsx      # R3F 캔버스, 조명, OrbitControls
│   │   │   ├── AvatarRig.tsx        # 베이스 아바타 + 본(Bone) 부착 슬롯 관리
│   │   │   ├── MorphBinder.ts       # betas -> 의상 MorphTarget 실시간 동기화
│   │   │   ├── MakeupCompositor.ts  # 오프스크린 CanvasTexture 메이크업 합성기
│   │   │   └── MaterialCustomizer.ts# 파츠별 컬러·러프니스·메탈릭 실시간 적용
│   │   ├── features/                # [@worker-ui 전용]
│   │   │   ├── auth/                # Supabase 로그인/세션 UI
│   │   │   ├── avatar-setup/        # 셀카/전신 사진 업로드 + 신체 치수 입력 + Job 폴링
│   │   │   ├── wardrobe/            # 5대 카테고리 탭, 파츠 선택, 컬러/메이크업 슬라이더
│   │   │   └── outfits/             # 코디 저장·불러오기·목록 관리
│   │   ├── store/                   # [@worker-ui 전용] Zustand 전역 상태
│   │   ├── lib/                     # [@worker-ui 전용] API 클라이언트 & Supabase 클라이언트
│   │   └── App.tsx                  # [@worker-ui 전용] 레이아웃 통합 (engine 컴포넌트 import)
│   ├── public/assets/               # [@worker-assets-infra 전용] 생성된 샘플 GLB & 텍스처
│   └── package.json
├── scripts/                         # [@worker-assets-infra 전용]
│   └── generate_dummy_assets.py     # MorphTarget 포함 샘플 아바타·5대 카테고리 GLB 생성기
├── supabase/                        # [@worker-assets-infra 전용]
│   └── migrations/
│       └── 001_initial_schema.sql   # 테이블, 인덱스, RLS 정책, Storage 버킷 정책
└── .env.example                     # [@worker-assets-infra 전용] 환경변수 템플릿
```

### 역할별 모델 및 경계 매핑

| 역할 | 권장 모델 | 수정 허용 경로 | 수정 금지 영역 |
| --- | --- | --- | --- |
| 코디네이터 (`Orchestrator`) | `Gemini Neon High` | `shared/contracts/*` (0단계 한정) | 워커 구현 파일 직접 덮어쓰기 금지 |
| `@worker-backend` | `Gemini Helium` (또는 `Hydrogen`) | `backend/**` | `frontend/**`, `supabase/**`, `shared/contracts/**` |
| `@worker-3d` | `Gemini Neon` (복잡한 3D/쉐이더) | `frontend/src/engine/**` | `backend/**`, `frontend/src/features/**`, `supabase/**` |
| `@worker-ui` | `Gemini Helium` (또는 `Hydrogen`) | `frontend/src/features/**`, `store/**`, `lib/**`, `App.tsx` | `backend/**`, `frontend/src/engine/**`, `supabase/**` |
| `@worker-assets-infra` | `Gemini Helium` (또는 `Hydrogen`) | `scripts/**`, `supabase/**`, `frontend/public/assets/**`, `.env.example` | `backend/app/**`, `frontend/src/**` |
| `@verifier` | `Gemini Carbon` (Medium) | 읽기 전용 (검증 실행 및 리포트 출력) | 프로덕션 코드 임의 수정 및 테스트 약화 금지 |

---

## 3. 핵심 데이터 계약 (0단계에서 고정)

### 3.1 신체 치수 ↔ SMPL-X `betas` ↔ MorphTarget 매핑 계약

백엔드가 사진과 신체 치수로 추정한 10차원 `betas` 배열(`[-3.0, 3.0]`)을 프론트엔드 `MorphBinder.ts`가 표준 MorphTarget 가중치(`[0.0, 1.0]`)로 변환합니다.

```json
{
  "avatarId": "uuid",
  "measurementsCm": {
    "height": 168.0,
    "chest": 88.0,
    "waist": 68.0,
    "hip": 94.0,
    "shoulderWidth": 40.0
  },
  "smplxBetas": [0.12, -0.35, 0.08, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  "morphWeights": {
    "morph_chest_scale": 0.52,
    "morph_waist_scale": 0.44,
    "morph_hip_scale": 0.58,
    "morph_shoulder_width": 0.48,
    "morph_height_scale": 0.55
  },
  "skinToneHex": "#E8C3A9"
}
```

### 3.2 5대 카테고리 코디 및 메이크업 상태 스키마

```json
{
  "outfitName": "데일리 오피스 룩",
  "parts": {
    "hair": { "itemId": "hair_bob_01", "colorHex": "#2C1E1A", "roughness": 0.45 },
    "top": { "itemId": "top_blazer_01", "colorHex": "#1F2937", "roughness": 0.75 },
    "bottom": { "itemId": "bottom_slacks_01", "colorHex": "#374151", "roughness": 0.8 },
    "shoes": { "itemId": "shoes_loafer_01", "colorHex": "#111827", "roughness": 0.35 },
    "accessories": [
      { "slot": "earring", "itemId": "acc_stud_01", "colorHex": "#D4AF37", "metalness": 0.9 }
    ]
  },
  "makeup": {
    "foundation": { "colorHex": "#E8C3A9", "opacity": 0.35 },
    "lip": { "colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4 },
    "blush": { "colorHex": "#E08B8B", "opacity": 0.4 },
    "eyeshadow": { "colorHex": "#8C6258", "opacity": 0.55 }
  }
}
```

### 3.3 Supabase DB 테이블 및 RLS 요약 (`001_initial_schema.sql`)

| 테이블명 | 주요 컬럼 | 보안 / RLS 정책 |
| --- | --- | --- |
| `profiles` | `id (uuid, FK auth.users)`, `display_name`, `created_at` | 본인 `auth.uid() = id`만 조회·수정 |
| `avatar_jobs` | `id (uuid)`, `user_id`, `status (queued\|processing\|completed\|failed)`, `source_image_path`, `measurements_json`, `result_json`, `error_message` | 본인 레코드만 접근. `source_image_path`는 Private 버킷 + 15분 만료 Signed URL |
| `catalog_items` | `id (text PK)`, `category (hair\|top\|bottom\|shoes\|accessory)`, `slot`, `name`, `glb_url`, `thumbnail_url`, `default_color_hex`, `supports_morphs (bool)` | 인증 사용자 전체 읽기 허용, 쓰기는 Service Role 전용 |
| `saved_outfits` | `id (uuid)`, `user_id`, `avatar_job_id`, `name`, `state_json (jsonb)`, `created_at`, `updated_at` | 본인 레코드만 CRUD 허용 |

### 3.4 FastAPI 핵심 엔드포인트

- `POST /api/v1/avatars/reconstruct`: 사진 파일(또는 Signed URL) + 신체 치수 입력 → 비동기 `job_id` 반환 (`202 Accepted`)
- `GET /api/v1/avatars/jobs/{job_id}`: 복원 진행 상태 및 완료 시 `avatar_schema.json` 규격 결과 반환
- `GET /api/v1/catalog?category=...`: 5대 카테고리 3D 에셋 카탈로그 조회
- `GET /api/v1/outfits`, `POST /api/v1/outfits`, `DELETE /api/v1/outfits/{id}`: 사용자 코디 조합 저장·조회·삭제

---

## 4. 구현 체크리스트 (워커별 완료 조건)

### 0단계: 코디네이터 선행 계약 고정
- [ ] `shared/contracts/avatar_schema.json` 및 `shared/contracts/catalog_types.ts` 생성 및 잠금

### 워커 1 (`@worker-backend`)
- [ ] FastAPI 앱, Pydantic 스키마, CORS, `.env` 기반 설정(`config.py`) 구현
- [ ] `smplx_pipeline.py`: `torch.cuda.is_available()` 자동 감지, CPU 폴백, GPU/모델 가중치 부재 시 결정론적 치수→`betas` 변환을 수행하는 `INFERENCE_MODE=mock` 모드 구현
- [ ] 비동기 Job 큐(`BackgroundTasks` 또는 워커 큐) 및 Supabase Storage Signed URL 연동
- [ ] `backend/tests/`에 API 계약·스키마 검증·Mock 복원 파이프라인 pytest 작성

### 워커 2 (`@worker-3d`)
- [ ] `SceneCanvas.tsx`: 스튜디오 3점 조명, 그림자, OrbitControls, 카메라 프리셋(전신/상반신/얼굴 클로즈업) 구현
- [ ] `AvatarRig.tsx`: 베이스 아바타 GLB 로드 및 5대 카테고리 파츠 동적 마운트/언마운트(메모리 dispose 포함)
- [ ] `MorphBinder.ts`: `morphWeights` 변경 시 아바타와 장착된 의상 GLB의 동일 MorphTarget 이름을 60fps로 동기화
- [ ] `MakeupCompositor.ts`: 오프스크린 2D Canvas에 파운데이션·립·블러셔·아이섀도우 마스크를 합성해 얼굴 `CanvasTexture` 실시간 업데이트
- [ ] `MaterialCustomizer.ts`: 파츠별 컬러·러프니스·메탈릭 변경 적용

### 워커 3 (`@worker-ui`)
- [ ] Supabase Auth 연동 및 비로그인/게스트 프로토타입 체험 분기 처리
- [ ] 사진 업로드 + 신체 치수 슬라이더 입력 + Job 상태 폴링 UI 구현
- [ ] 5대 카테고리(미용·헤어·의상·신발·악세서리) 탭, 파츠 카드, 컬러 피커, 메이크업 투명도/광택 슬라이더 구현
- [ ] 코디 저장·불러오기·삭제 기능 및 Zustand 상태 ↔ `SceneCanvas` 양방향 바인딩

### 워커 4 (`@worker-assets-infra`)
- [ ] `scripts/generate_dummy_assets.py`: `trimesh`/`pygltflib` 등으로 필수 MorphTarget(`morph_chest_scale`, `morph_waist_scale`, `morph_hip_scale`, `morph_shoulder_width`, `morph_height_scale`)이 내장된 샘플 아바타 및 5대 카테고리 GLB 자동 생성
- [ ] `supabase/migrations/001_initial_schema.sql` 작성
- [ ] `.env.example` 및 로컬 실행 가이드(`README.md` 섹션) 구성

---

## 5. 보안 · 비용 · 편법 방지 제약 (필수 준수)

1. **시크릿 하드코딩 금지:** Supabase URL/Anon Key/Service Role Key, JWT 시크릿 등 모든 민감 정보는 반드시 환경변수(`.env`)로만 주입하며 소스 코드·테스트·커밋에 절대 하드코딩하지 않습니다.
2. **사용자 사진 프라이버시:** 업로드된 사용자 셀카/전신 이미지는 Public 버킷에 저장하지 않으며, Private 버킷과 짧은 만료 시간(15분 이하)의 Signed URL로만 접근합니다.
3. **엄격한 스키마 검증:** 백엔드 복원 결과(`betas`, `morphWeights`)와 프론트엔드 코디 JSON은 각각 Pydantic과 TypeScript/Zod로 검증해 범위 이탈 값이나 오염된 데이터가 3D 씬을 깨뜨리지 않도록 차단합니다.
4. **편법 금지:** `@verifier` 통과를 위해 테스트 어서션을 삭제·완화하거나, `@ts-ignore` / `eslint-disable` / `any`로 타입 에러를 숨기지 않습니다. 3D 파츠 교체 시 이전 지오메트리·텍스처의 `.dispose()` 누락을 금지합니다.

---

## 6. 기계적 검증 명령 (`@verifier` 통과 기준)

`@verifier`는 아래 명령을 순서대로 실행하고 **모든 명령이 Exit Code 0**으로 통과해야만 완료를 승인합니다.

```bash
# 1. 더미 GLB 에셋 생성 및 필수 MorphTarget 키 존재 검증
python3 scripts/generate_dummy_assets.py --verify

# 2. 백엔드 정적 분석 및 단위/통합 테스트 (Mock 모드 기준 CI 호환)
INFERENCE_MODE=mock pytest backend/tests -v
ruff check backend

# 3. 프론트엔드 타입 체크, 린트, 단위 테스트, 프로덕션 빌드
cd frontend
npm run typecheck
npm run lint
npm run test -- --run
npm run build
```

---

## 7. 안티그래비티 복붙용 `/swarm` 실행 프롬프트

이 파일을 프로젝트의 `docs/upgrade_plan.md`에 저장한 뒤, 안티그래비티 모델 메뉴에서 `Orchestrator (Gemini Neon High)`를 선택하고 `View Usage`로 잔여 할당량을 확인한 다음 아래 프롬프트를 그대로 붙여넣으세요.

```text
/swarm @docs/upgrade_plan.md 설계서를 기준으로 3D 토탈 코디네이션 웹 앱 MVP를 병렬 구현하고 검증해줘.

[실행 순서]
0단계(코디네이터): 먼저 `shared/contracts/avatar_schema.json`과 `shared/contracts/catalog_types.ts`를 생성해 인터페이스를 잠가줘.
1단계(병렬 워커 투입 - 파일 경계 엄수):
- @worker-backend (모델: Gemini Helium): `backend/**`만 작성 (FastAPI, SMPL-X CUDA/CPU/Mock 복원 파이프라인, 비동기 Job 큐, Supabase 연동, pytest).
- @worker-3d (모델: Gemini Neon): `frontend/src/engine/**`만 작성 (R3F SceneCanvas, AvatarRig, betas<->MorphTarget 실시간 바인더, CanvasTexture 메이크업 합성기, MaterialCustomizer).
- @worker-ui (모델: Gemini Helium): `frontend/src/features/**`, `store/**`, `lib/**`, `App.tsx`만 작성 (5대 카테고리 코디 UI, 사진/치수 업로드 및 Job 폴링, 코디 저장/불러오기, Supabase 연동).
- @worker-assets-infra (모델: Gemini Helium): `scripts/generate_dummy_assets.py`, `supabase/migrations/001_initial_schema.sql`, `frontend/public/assets/**`, `.env.example`만 작성.

[독립 검증 - @verifier (모델: Gemini Carbon)]
모든 워커 작업이 끝나면 `@verifier`가 설계서 6절의 검증 명령(`generate_dummy_assets.py --verify`, `INFERENCE_MODE=mock pytest`, `ruff check`, `npm run typecheck`, `npm run lint`, `npm run test -- --run`, `npm run build`)을 실행하고, 누락·계약 불일치·시크릿 하드코딩·메모리 dispose 누락이 없는지 감사해줘.

[절대 제약]
- 각 워커는 할당된 디렉터리 외의 파일을 수정하지 말 것 (충돌 방지).
- API 키·비밀값 하드코딩 절대 금지 (`.env` 환경변수만 사용).
- 테스트 어서션 삭제, `@ts-ignore`, `any` 우회 등 편법 금지.
- 모든 검증 명령이 Exit Code 0으로 통과할 때까지 실패 원인을 해당 워커에게 되돌려 수정할 것.
```
