# Current Development Plan
- 목표: 승인된 **안 2: 설계서 완전 연동·보안 하드닝·브라우저 E2E 검증**을 수행한다. Phase 4 잔여 보안/안정성 권고 4건 해소, `sourceImagePath` Private Storage 다운로드 연동, Job 소유자 격리, 프론트엔드 401/403 안내 및 `avatarJobId` 연계, 실브라우저 E2E 검증을 완료한다. (기존 안 3 변경분 포함 커밋 보류, `git commit`/`git push` 금지.)
- 현재 단계: Phase 4 완료

## 1. 변경 범위 (Target Files)

### Backend 보안·소유권·Private Storage 연동·조기 종료 정합화
- [x] `backend/app/deps.py` — `require_user_id_when_supabase_configured` 의존성 추가 (`supabase.is_configured` 시 무인증 401 차단, 미설정 로컬/CI 환경은 `UUID | None` 허용)
- [x] `backend/app/services/supabase_client.py` — `validate_storage_owner_prefix`, `download_private_image`(크기 상한·owner prefix·404/미존재 시 `None`), `_memory_job_owners`, `get_avatar_job(..., user_id=...)` 소유자 격리, `delete_outfit` 게스트 타 사용자 삭제 차단 및 원격 DELETE 성공 후 인메모리 제거
- [x] `backend/app/services/job_queue.py` — `get_job(..., user_id=...)` 전달, `process_job` 내 `image_bytes is None and stored_path` 시 Private Storage 이미지 다운로드 후 `reconstruct_avatar` 전달
- [x] `backend/app/routers/outfits.py` — GET/POST/DELETE에 `require_user_id_when_supabase_configured` 적용
- [x] `backend/app/routers/avatars.py` — `reconstruct`·`get_avatar_job`에 `require_user_id_when_supabase_configured` 적용, `sourceImagePath` 소유자 prefix 검증(403/422), `get_job` 소유자 필터 전달
- [x] `backend/app/services/smplx_pipeline.py` — `fit_smplx_betas_torch` 조기 수렴 종료 판정을 `optimizer.step()` 및 `betas.clamp_` 이후 갱신된 `betas` 평가 기준으로 정합화

### Frontend 엔진 세대 가드 & API/UI 인증 피드백·`avatarJobId` 연계
- [x] `frontend/src/engine/AssetCache.ts` — `cacheGeneration` 세대 가드 추가(`clearAssetCache()` 이전 `inFlight` 완료 시 즉시 dispose 및 캐시 미적재, 신세대 `inFlight` 삭제 방지)
- [x] `frontend/src/lib/api.ts` — `buildHttpError(actionLabel, status)` 헬퍼 추가(401/403/404 한국어 메시지) 및 각 API 호출 적용
- [x] `frontend/src/store/useCoordinatorStore.ts` — `lastCompletedAvatarJobId` 추적 및 `saveCurrentOutfit` 자동 연계
- [x] `frontend/src/features/outfits/OutfitsPanel.tsx` — `lastValidationError`를 `role="alert"` 피드백으로 표시

### Tests
- [x] `backend/tests/test_security_and_contracts.py` — Supabase 설정 시 무인증 401 차단, `sourceImagePath` 타 사용자 prefix 403 차단
- [x] `backend/tests/test_api_avatars.py` — Private Storage `sourceImagePath` 다운로드 기반 피부톤 반영, 타 사용자 Job 조회 404 격리
- [x] `backend/tests/test_api_catalog_outfits.py` — 인메모리 게스트(`user_id=None`) 코디 타 사용자 삭제 차단(404), 원격 DELETE 실패 시 `_memory_outfits` 보존
- [x] `frontend/src/engine/__tests__/engine.test.ts` — `AssetCache` `clearAssetCache()` 세대 가드(캐시 0 유지, 구세대 dispose, 신세대 정상 적재)
- [x] `frontend/src/features/__tests__/AppPanels.test.tsx` — 401 한국어 인증 만료 에러 메시지 및 완료된 `avatarJobId`의 `saveOutfit` 전달 검증

## 2. 구현 및 검증 체크리스트
- [x] Backend 및 Frontend 구현·테스트 추가 (`Phase 2 Coder`, `flash`)
- [x] 에셋/가중치/백엔드/프론트엔드 전체 기계적 검증 통과 (`Phase 3 Tester`, `flash`)
- [ ] 로컬 실서버(FastAPI + Vite) 브라우저 E2E 시각 검증 통과 (`E2E Browser Verifier`, `browser`) — 보류: Chrome 원격 디버깅 미활성화(`DevToolsActivePort` ENOENT)
- [x] 보안/품질/계약 무결성 최종 감사 통과 (`Phase 4 Reviewer`, `pro`)

## 3. 결정 사항 및 제약
- `shared/contracts/*` 및 워크스페이스 외부(`../`) 파일 수정 금지.
- `@ts-ignore`, `eslint-disable`, `any` 우회 및 기존 테스트 어서션 약화 금지.
- `git commit` 및 `git push` 실행 금지(사용자 커밋 보류 상태).
- `download_private_image`는 로컬 미설정(`not is_configured`) 환경에서 파일 미존재 시 예외 대신 `None` 반환(기존 `test_job_queue_always_passes_measurements_json_on_all_transitions` 호환 유지).
- Windows PowerShell 5.1 기준 `&&` 대신 `;`과 `$LASTEXITCODE` 체크 사용.

## 4. 검증 결과 요약
- 검증 통과 수치(감사 재실행 확인): Backend `pytest` 50 passed(warning 1, 9.85s), Frontend `tsc -b --noEmit` exit 0, `vitest --run` 3개 파일 30 passed(6.31s).
- 브라우저 E2E 보류 사유: Chrome 원격 디버깅 미활성화(`DevToolsActivePort` ENOENT)로 실브라우저 시각 검증 보류 유지.
- Phase 4 최종 판정: **APPROVED** (체크리스트 6개 항목 전건 PASS; CRITICAL/HIGH/MEDIUM 0건, LOW 3건).
- 계약·보안 무결성: `shared/contracts/*` 무수정, 외부 `../` 오염 없음, TS 우회·시크릿 하드코딩·테스트 약화 없음 (`git commit`/`git push` 미실행).
