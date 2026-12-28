# 프로덕션 배포 가이드 (3D 토탈 코디네이션 아틀리에 MVP)

이 문서는 `c:\Workspace\Total_Coordination` 모노레포 하위 경로 구조를 기준으로 **Vercel(프론트엔드)** + **컨테이너 호스팅(Render / Google Cloud Run / Railway, 백엔드)** + **Supabase(DB/Auth/Storage)** 프로덕션 배포 절차를 정리합니다.

> [!IMPORTANT]
> 실제 프로덕션 배포 명령(`vercel --prod`, `docker push` 등)과 `git commit`/`git push`는 **사용자 최종 승인 후에만** 실행하세요.

---

## 1. 사전 환경 점검 결과

배포 준비 시점 기준 로컬 머신 읽기 전용 점검 결과입니다.

| 항목 | 상태 | 비고 |
| --- | --- | --- |
| `vercel` CLI | 미설치 | 배포 시 `npm i -g vercel` 또는 Vercel Git 연동 사용 |
| `docker` CLI | 미설치 | 로컬 이미지 빌드 검증 시 Docker Desktop 설치 필요 |
| `gh` CLI | 미설치 | 선택 사항 (GitHub PR/배포 자동화 시 필요) |
| Git 저장소 루트 | `C:/Workspace` | `Total_Coordination`은 저장소 하위 디렉터리 |
| `git remote -v` | `origin -> https://github.com/ksc2776/AI_Stock.git` | **주의:** 현재 상위 저장소 원격이 다른 프로젝트(`AI_Stock.git`)를 가리킴. Vercel/컨테이너 Git 연동 전 전용 저장소 또는 배포 대상 브랜치 확인 필요 |
| `vercel-plugin` / `supabase` MCP | 미로그인 | 플러그인/CLI 인증 후 원격 프로젝트 연결 가능 |
| 로컬 런타임 | Python 3.12.13(`.venv`), Node v24.16.0, npm 11.13.0 | 로컬 개발·테스트 정상 |

---

## 2. 모노레포 하위 경로 아키텍처 및 경로 주의사항

```text
<git-root>/
└── Total_Coordination/
    ├── frontend/         <- Vercel Root Directory (Total_Coordination/frontend)
    ├── backend/          <- Docker Build Context (Total_Coordination/backend)
    ├── shared/contracts/ <- 프론트엔드 빌드 시 상위 경로(../shared/contracts) 참조!
    └── supabase/migrations/001_initial_schema.sql
```

> [!WARNING]
> **`@contracts` alias 상위 경로 접근 주의 (필수 확인)**
> - `frontend/vite.config.ts`의 `@contracts` alias와 `frontend/tsconfig.app.json`의 `paths`/`include`가 **`../shared/contracts`**를 참조합니다.
> - Vercel 프로젝트에서 **Root Directory**를 `Total_Coordination/frontend`로 지정할 때, 프로젝트 설정의 **"Include files outside the root directory in the Build Step"** 옵션이 반드시 활성화되어 있어야 합니다. (비활성화 시 `Cannot find module '@contracts/catalog_types'` 빌드 오류 발생)
> - Vercel **Ignored Build Step**을 커스터마이징하는 경우 `shared/contracts/` 변경도 재빌드 트리거에 포함해야 합니다.
> - `backend/`는 런타임에 `../shared/contracts` 파일을 직접 읽지 않으므로(Python Pydantic 스키마에 동기화됨) `Total_Coordination/backend`를 단독 Docker 빌드 컨텍스트로 사용할 수 있습니다.

---

## 3. 배포 설정 파일 요약

- `frontend/vercel.json`
  - `framework: "vite"`, `installCommand: "npm ci"`, `buildCommand: "npm run build"`, `outputDirectory: "dist"`
  - SPA rewrite: `/((?!assets/).*)` → `/index.html` (존재하지 않는 `/assets/*` 파일 요청이 HTML 200으로 반환되지 않고 정상 404를 반환하도록 보호)
  - 보안 헤더: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, `X-DNS-Prefetch-Control: off`
  - 캐싱 정책:
    - `/index.html`: `public, max-age=0, must-revalidate`
    - `/assets/*.{js,mjs,css,woff2}` (Vite 해시 번들): `public, max-age=31536000, immutable`
    - `/assets/*.glb` (비-해시 3D 에셋): `public, max-age=86400, stale-while-revalidate=604800`
    - `/assets/thumbnails/*.svg` (비-해시 썸네일): `public, max-age=86400, stale-while-revalidate=604800`
  - *참고:* `Content-Security-Policy`는 런타임 `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, Canvas/Three.js `blob:`·`data:` 리소스 허용 목록을 최종 도메인 확정 후 추가하는 것을 권장합니다.
- `backend/Dockerfile`
  - `python:3.12-slim` 멀티스테이지 빌드(`/opt/venv` 분리)
  - Non-root 실행(`appuser`, UID/GID `10001`)
  - `app/` 코드만 명시적으로 복사하여 `.env`, 가중치 파일 등의 이미지 혼입 방지
  - `${PORT:-8000}` 환경변수 동적 바인딩 지원
  - Python 표준 라이브러리 기반 `GET /health` `HEALTHCHECK` 내장
  - 기본 `APP_ENV=production` 설정 (비인증 `userId` 폴백 기본 차단)
  - *경량화 참고:* 현재 `backend/requirements.txt`에 `pytest`, `ruff`가 함께 포함되어 있어 추후 `requirements-dev.txt` 분리 시 이미지 크기를 추가로 줄일 수 있습니다.
- `backend/.dockerignore`
  - `.venv`, `.env`, `.env.*`, `models/**/*.npz|pkl|pt|pth|safetensors|bin|ckpt`, `__pycache__`, `.pytest_cache`, `.ruff_cache`, `tests/`, 인증서/키(`*.pem`, `*.key`, `*.crt`) 제외

---

## 4. 단계별 배포 절차

### 1단계: Supabase DB 스키마 및 Storage 마이그레이션 적용

1. Supabase 프로젝트 생성(또는 기존 프로젝트 선택) 후 `supabase/migrations/001_initial_schema.sql`을 SQL Editor 또는 Supabase CLI(`supabase db push`)로 적용합니다.
2. 적용 확인 SQL (Supabase SQL Editor):
   ```sql
   -- 4개 핵심 테이블 생성 확인
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'public'
     AND table_name IN ('profiles', 'avatar_jobs', 'catalog_items', 'saved_outfits')
   ORDER BY table_name;

   -- RLS 활성화 확인 (모두 true)
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
     AND tablename IN ('profiles', 'avatar_jobs', 'catalog_items', 'saved_outfits');

   -- 표준 카탈로그 시드 11종 확인
   SELECT count(*) AS catalog_count FROM public.catalog_items;

   -- Private Storage 버킷 확인 (public = false, 10MB 제한)
   SELECT id, public, file_size_limit, allowed_mime_types
   FROM storage.buckets
   WHERE id = 'avatar-uploads';
   ```
3. `avatar-uploads` 버킷은 반드시 `public = false`를 유지하며, Signed URL 만료 시간(`SIGNED_URL_EXPIRES_IN`)은 900초(15분) 이하로 제한됩니다.

### 2단계: 백엔드 컨테이너 배포 (Render / Cloud Run / Railway)

공통 Docker 빌드 설정:
- **Docker Build Context:** `Total_Coordination/backend`
- **Dockerfile Path:** `Total_Coordination/backend/Dockerfile`
- **Health Check Path:** `/health`

로컬 빌드 검증 예시 (Docker 설치 및 승인 후):
```powershell
docker build -f backend/Dockerfile -t total-coordination-api:local backend
docker run --rm -p 8000:8000 -e PORT=8000 -e INFERENCE_MODE=mock total-coordination-api:local
```

플랫폼별 권장 설정:
- **Render (Web Service - Docker)**
  - Root Directory: `Total_Coordination/backend`
  - Health Check Path: `/health`
  - `PORT` 자동 주입, `TRUST_PROXY_HEADERS=true` 설정
- **Google Cloud Run**
  - 소스/Artifact Registry 빌드 컨텍스트: `Total_Coordination/backend`
  - Container port: `8000` (또는 자동 주입 `PORT` 사용)
  - `TRUST_PROXY_HEADERS=true`, CPU/메모리(`INFERENCE_MODE=mock`이면 512Mi~1Gi 충분, `cpu` 실추론 시 4Gi+ 권장)
- **Railway**
  - Root Directory: `Total_Coordination/backend`
  - Dockerfile 감지 자동 사용, `TRUST_PROXY_HEADERS=true` 설정

> [!NOTE]
> - 리버스 프록시(Render/Cloud Run/Railway) 뒤에서는 IP 기반 레이트 리밋이 모든 요청을 동일 프록시 IP로 묶지 않도록 `TRUST_PROXY_HEADERS=true`를 설정하세요.
> - 실제 PyTorch SMPL-X 가중치(`SMPLX_NEUTRAL.npz`)는 라이선스 및 보안상 저장소/컨테이너 이미지에 포함하지 말고, 별도 마운트 볼륨에 배치한 뒤 `SMPLX_MODEL_DIR`로 지정하세요. (`requirements-ml.txt` 참고)

### 3단계: 프론트엔드 배포 (Vercel)

1. Vercel 프로젝트 연결 시 아래 설정을 적용합니다.
   - **Root Directory:** `Total_Coordination/frontend`
   - **Include files outside the root directory in the Build Step:** **ON** (`../shared/contracts` 필수)
   - **Framework Preset:** `Vite`
   - **Install Command:** `npm ci`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
2. 아래 프론트엔드 환경변수를 Vercel Project Settings → Environment Variables에 등록합니다.
   - `VITE_API_BASE_URL` = 백엔드 배포 URL (예: `https://api.example.com`, 끝 슬래시 제외)
   - `VITE_SUPABASE_URL` = Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = Supabase Anon/Publishable Key
3. 배포 완료 후 발급된 프론트엔드 프로덕션 도메인(`https://<project>.vercel.app` 또는 커스텀 도메인)을 백엔드 `CORS_ORIGINS`에 정확히 반영하고 백엔드를 재배포/리로드합니다.

---

## 5. 필수 환경변수 체크리스트

> [!CAUTION]
> `SUPABASE_SERVICE_ROLE_KEY`는 RLS를 우회하는 서버 전용 비밀 키입니다. **절대** `VITE_*` 변수, 프론트엔드 코드, Git 커밋, 로그에 포함하지 마세요.

### 백엔드 (FastAPI 컨테이너)

| 변수명 | 필수 | 프로덕션 권장값 / 예시 | 설명 |
| --- | :---: | --- | --- |
| `APP_ENV` | 필수 | `production` | 비인증 `userId` 폴백 및 비검증 JWT 허용 차단 |
| `INFERENCE_MODE` | 필수 | `mock` (또는 `auto`/`cpu`) | 가중치 미배치 환경은 `mock` 권장 (`auto`는 미배치 시 `mock` 폴백) |
| `SUPABASE_URL` | 필수* | `https://<ref>.supabase.co` | Supabase 프로젝트 URL |
| `SUPABASE_ANON_KEY` | 필수* | `<supabase-anon-key>` | `SUPABASE_RLS_PASSTHROUGH=true` 시 사용자 토큰 기반 PostgREST 호출의 `apikey`로 사용 |
| `SUPABASE_SERVICE_ROLE_KEY` | 필수* | `<server-only-service-role-key>` | 서버 전용 비밀 키 (`SUPABASE_URL`과 함께 설정되어야 DB 모드 활성) |
| `SUPABASE_RLS_PASSTHROUGH` | 필수 | `true` | 인증된 사용자 Access Token을 Supabase RLS 검증에 패스스루 |
| `CORS_ORIGINS` | 필수 | `https://<app>.vercel.app` | 쉼표 구분 허용 Origin (프로토콜 포함, 끝 슬래시 제외) |
| `TRUST_PROXY_HEADERS` | 필수 | `true` | Render/Cloud Run/Railway 등 리버스 프록시 환경에서 `X-Forwarded-For` 신뢰 |
| `SUPABASE_STORAGE_BUCKET` | 권장 | `avatar-uploads` | Private 업로드 버킷 이름 |
| `SIGNED_URL_EXPIRES_IN` | 권장 | `900` | Signed URL 만료 시간(초, 최대 900초 강제) |
| `MAX_CONCURRENT_INFERENCES` | 권장 | `1` | 동시 SMPL-X 추론 제한 (메모리 보호) |
| `RATE_LIMIT_ENABLED` | 권장 | `true` | 슬라이딩 윈도우 레이트 리밋 활성화 |
| `LOG_FORMAT` / `LOG_LEVEL` | 권장 | `json` / `INFO` | 구조화 JSON 로그 |
| `PORT` | 플랫폼 자동 | `8000` | 컨테이너 리슨 포트 (미지정 시 8000) |

\* Supabase 미설정 시 인메모리 모드로 동작하지만, `APP_ENV=production`에서는 비인증 `userId` 폴백과 비검증 토큰이 모두 차단됩니다. 실서비스에서는 3개 키(`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`)를 모두 설정하세요.

### 프론트엔드 (Vercel 빌드 시점 주입)

| 변수명 | 필수 | 예시 | 설명 |
| --- | :---: | --- | --- |
| `VITE_API_BASE_URL` | 필수 | `https://<api-domain>` | FastAPI 백엔드 기본 URL (끝 슬래시 제외) |
| `VITE_SUPABASE_URL` | 필수 | `https://<ref>.supabase.co` | Supabase 프로젝트 URL |
| `VITE_SUPABASE_ANON_KEY` | 필수 | `<supabase-anon-key>` | 공개용 Anon Key (`SERVICE_ROLE_KEY` 금지) |

---

## 6. 배포 후 스모크 테스트 절차 (Windows PowerShell 5.1)

배포 URL을 변수에 지정한 뒤 순서대로 점검합니다. (토큰 원문 출력 금지)

```powershell
$ApiUrl = "https://<your-backend-domain>"
$WebUrl = "https://<your-vercel-domain>"

# 1. 백엔드 헬스체크 (status=ok, storageMode=supabase 확인)
Invoke-RestMethod -Uri "$ApiUrl/health" -Method GET

# 2. 카탈로그 11종 + 보안/추적 헤더 확인
$cat = Invoke-WebRequest -Uri "$ApiUrl/api/v1/catalog" -Method GET -UseBasicParsing
"status=$($cat.StatusCode) reqId=$($cat.Headers['X-Request-ID']) nosniff=$($cat.Headers['X-Content-Type-Options']) xfo=$($cat.Headers['X-Frame-Options'])"
(($cat.Content | ConvertFrom-Json).Count)

# 3. 런타임 상태 + Cache-Control: no-store 확인
$rt = Invoke-WebRequest -Uri "$ApiUrl/api/v1/avatars/runtime" -Method GET -UseBasicParsing
"status=$($rt.StatusCode) cache=$($rt.Headers['Cache-Control'])"

# 4. CORS 허용 Origin 검증
$cors = Invoke-WebRequest -Uri "$ApiUrl/api/v1/catalog" -Method GET -Headers @{ Origin = $WebUrl } -UseBasicParsing
"allowOrigin=$($cors.Headers['Access-Control-Allow-Origin'])"

# 5. Supabase 구성 시 비인증 쓰기 차단(401) 확인
try {
  Invoke-WebRequest -Uri "$ApiUrl/api/v1/outfits" -Method GET -UseBasicParsing | Out-Null
  "WARNING: expected 401"
} catch {
  "outfits unauth status=$([int]$_.Exception.Response.StatusCode)"
}

# 6. 프론트엔드 SPA 라우팅, 보안 헤더, GLB 캐시 및 누락 에셋 404 확인
$homeResp = Invoke-WebRequest -Uri "$WebUrl/" -UseBasicParsing
$spaResp = Invoke-WebRequest -Uri "$WebUrl/studio" -UseBasicParsing
$glbResp = Invoke-WebRequest -Uri "$WebUrl/assets/avatar_base.glb" -Method HEAD -UseBasicParsing
"home=$($homeResp.StatusCode) nosniff=$($homeResp.Headers['X-Content-Type-Options']) spa=$($spaResp.StatusCode) glbCache=$($glbResp.Headers['Cache-Control'])"
try {
  Invoke-WebRequest -Uri "$WebUrl/assets/__missing__.glb" -Method HEAD -UseBasicParsing | Out-Null
  "WARNING: expected 404 for missing asset"
} catch {
  "missingAsset status=$([int]$_.Exception.Response.StatusCode)"
}
```

브라우저 수동 확인 항목:
1. `$WebUrl` 접속 시 3D 아바타 뷰포트(WebGL) 정상 렌더링 및 콘솔 에러 없음
2. 상의/하의/헤어/신발/악세서리 변경 및 메이크업/재질 슬라이더 정상 동작
3. 로그인 → 아바타 복원 요청 → 작업 폴링 → 코디 저장/조회/삭제 전체 흐름 정상 동작

---

## 7. 실배포 전 사용자 승인·로그인 체크리스트

- [ ] **Git 원격 확인:** 현재 `origin`(`AI_Stock.git`)이 실제 배포 대상 저장소가 맞는지 확인하거나 `Total_Coordination` 전용 저장소 연결
- [ ] **계정/플러그인 로그인:** Vercel, Supabase, 컨테이너 플랫폼(Render/Cloud Run/Railway) 로그인
- [ ] **로컬 CLI 설치(선택):** 직접 배포/이미지 검증 시 `vercel`, `docker`, `gh` 설치
- [ ] **Supabase 마이그레이션 승인:** `001_initial_schema.sql` 적용 및 RLS/Private 버킷 검증
- [ ] **환경변수/시크릿 등록:** 백엔드/프론트엔드 필수 환경변수 등록 (`SERVICE_ROLE_KEY` 노출 금지)
- [ ] **Vercel 상위 경로 옵션 확인:** `Include files outside the root directory in the Build Step` 활성화 (`../shared/contracts`)
- [ ] **최종 배포 명령 실행 승인:** `git commit`/`git push`, `docker push`, `vercel --prod` 실행 승인
