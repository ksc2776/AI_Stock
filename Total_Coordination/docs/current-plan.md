# Current Development Plan
- 목표: 승인된 **안 2 (확장성 중심형)** — Supabase 사용자 JWT 직통 RLS 패스스루, Phase 4 LOW 권고 3건 해소(프로덕션 `userId` 폴백 차단, 원격 Private Storage 스트리밍 크기 상한, 원격 `delete_outfit` `200 []` 정합성), 운영 하드닝(슬라이딩 윈도우 레이트 리밋, `X-Request-ID` 추적, 구조화 JSON 로깅, 보안 응답 헤더, 프론트엔드 429 안내) 구현 및 검증.
- 현재 단계: Phase 4 완료

## 1. 변경 범위 (Target Files)

### 환경변수 템플릿 & 설정 & 로깅/미들웨어
- [x] `.env.example` — `SUPABASE_ANON_KEY`, `SUPABASE_RLS_PASSTHROUGH`, 레이트 리밋, `TRUST_PROXY_HEADERS`, `LOG_FORMAT`, `LOG_LEVEL` 템플릿 추가
- [x] `backend/app/config.py` — 신규 설정 필드 및 `is_production`, `allow_unauthenticated_user_id_fallback` 프로퍼티 추가
- [x] `backend/app/logging_config.py` — `JsonLogFormatter` 및 `configure_logging` 신설(민감 헤더/토큰/바디 미출력)
- [x] `backend/app/middleware.py` — `SlidingWindowRateLimiter` 및 `OperationalHardeningMiddleware`(순수 ASGI, IP 기반 레이트 리밋 버킷 강제, `X-Request-ID`, 보안 헤더, `Cache-Control: no-store`, 429 응답) 신설
- [x] `backend/app/main.py` — `configure_logging`, `rate_limiter` 상태 주입, `OperationalHardeningMiddleware` 선등록 후 `CORSMiddleware`(4종 `expose_headers` 포함) 후등록

### 인증·RLS 패스스루·LOW 권고 3건 해소
- [x] `backend/app/deps.py` — `AuthContext`, `get_auth_context`(`APP_ENV=production`·Supabase 미설정 시 비검증 JWT 401 차단), `require_auth_context_when_supabase_configured`, `resolve_effective_user_id` 추가(기존 의존성 하위 호환 유지)
- [x] `backend/app/services/supabase_client.py` — RLS 패스스루 `_headers`, `resolve_user_id_from_token` anon 키 우선 사용, `download_private_image` 스트리밍 크기 상한(LOW-2, `aiter_bytes()` 즉시 중단), `delete_outfit` `200 []` 정합성(LOW-3)
- [x] `backend/app/services/job_queue.py` — `access_token` 선택적 전달(미지정 시 기존 스파이 호환을 위해 키워드 생략), `process_job` `user_id` 전달
- [x] `backend/app/routers/avatars.py` — `AuthContext`·`resolve_effective_user_id` 적용 및 검증된 `access_token` 조건부 전달
- [x] `backend/app/routers/outfits.py` — `AuthContext`·`resolve_effective_user_id` 적용 및 `access_token` 전달

### Frontend 429 안내 & Tests
- [x] `frontend/src/lib/api.ts` — `buildHttpError` HTTP 429 한국어 안내 메시지 분기 추가
- [x] `backend/tests/test_security_and_contracts.py` — RLS 패스스루, LOW-1/2/3, 레이트 리밋/CORS `expose_headers`/보안 헤더/`X-Request-ID`/로그 비노출, 무작위 Bearer 우회 차단, 프로덕션 비검증 JWT 401, XFF 스푸핑 방어, 비숫자 `Content-Length` + Storage 3종 RLS 헤더 검증 테스트 추가
- [x] `frontend/src/features/__tests__/AppPanels.test.tsx` — HTTP 429 한국어 안내 메시지 검증 테스트 추가

## 2. 구현 및 검증 체크리스트
- [x] 구현 및 테스트 추가 완료 (`Phase 2 Coder`, `flash`)
- [x] 에셋/가중치/백엔드/프론트엔드 전체 기계적 검증 통과 (`Phase 3 Tester`, `flash`)
- [x] 보안/품질/계약 무결성 최종 감사 통과 (`Phase 4 Reviewer`, `pro`)

## 3. 결정 사항 및 제약
- `shared/contracts/*` 및 워크스페이스 외부(`../`) 파일 수정 금지.
- `git commit` / `git push` 실행 금지(사용자 승인 전 보류).
- `@ts-ignore`, `eslint-disable`, `any` 우회, 시크릿 하드코딩, 기존 테스트 어서션 수정/약화 금지.
- 기존 테스트 스파이 호환: `supabase.is_configured=False` 시 `access_token=None` 유지, `avatars.py`/`job_queue.py`는 `access_token is not None`일 때만 `access_token=...` 키워드 인자 전달.
- Starlette 미들웨어 순서: `OperationalHardeningMiddleware`를 `CORSMiddleware`보다 먼저 등록해 429 응답에도 CORS 헤더 포함 보장.
- Windows PowerShell 5.1 기준 `&&`/`||` 대신 `;`과 `$LASTEXITCODE` 체크 사용.

## 4. 검증 결과 요약
- 에셋/가중치: `generate_dummy_assets.py --verify` PASS (12 GLB, 11 SVG), `verify_smplx_weights.py --synthetic` PASS (`effectiveMode=mock`, `maeCm=0.0210`).
- 백엔드: `$env:INFERENCE_MODE='mock'; pytest backend/tests -v` PASS (**62 passed**, 1 warning, 7.10s), `ruff check backend scripts/verify_smplx_weights.py` PASS (0 errors).
- 프론트엔드: `typecheck` PASS, `lint` PASS, `vitest --run` PASS (3 files, **31 passed**, 6.07s), `build` PASS (2233 modules, 6.78s).
- Phase 4 최종 판정: **APPROVED** (CRITICAL/HIGH/MEDIUM **0건**, 비차단 LOW 1건: `SUPABASE_ANON_KEY` 미설정 시 Service Role 폴백 — 운영 배포 시 Anon 키 필수 설정 권고).
- 계약·경계 무결성: `shared/contracts/*` 무수정, 외부 `../` 오염 없음, 기존 테스트 어서션 무약화(`git commit`/`git push` 미실행).
