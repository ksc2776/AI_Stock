# Current Development Plan
- 목표: 승인된 **안 3 (확장성 중심형)** — 리얼리스틱 3D 디지털 휴먼(`avatar_base.glb`), 생동감 모션(호흡·비주기적 눈 깜빡임·미세 시선/아이들), 정면/측면/뒷면 3면 사진 매핑 및 웹캠 캡처 UI, Pluggable 3D 복원 프로바이더 어댑터(`local_smplx` / `external_http`) 구현 및 교차 검증.
- 현재 단계: 병렬 구현 진행 (Phase 2)

## 1. 워커별 소유 범위 및 변경 대상 (Target Files)

### `assets-human` — 3D 디지털 휴먼 에셋 & 계획 문서
- 소유: `scripts/generate_dummy_assets.py`, `frontend/public/assets/avatar_base.glb`, `docs/current-plan.md`
- [x] `docs/current-plan.md` — 안 3 계획·파일 경계·체크리스트 갱신
- [x] `scripts/generate_dummy_assets.py` — 고밀도 해부학적 디지털 휴먼(`body_mesh`, `face_mesh`, `head_back_mesh`, `eyes_sclera_mesh`, `eyes_iris_mesh`, `eyes_cornea_mesh`, `eyelids_mesh` + `morph_blink`, `eyebrows_mesh`, `eyelashes_mesh`) 생성 로직 및 `--verify` 보강
- [x] `frontend/public/assets/avatar_base.glb` — 재생성 (2,669.6 KB <= 3 MB, 9 메시 / 15,038 정점 / 27,728 삼각형, 기존 11개 카탈로그 GLB/SVG `--verify` PASS)

### `engine-realism` — R3F/Three.js 리얼리스틱 렌더링 엔진
- 소유: `frontend/src/engine/**`
- [ ] `frontend/src/engine/PhotoTextureMapper.ts` — 3면 사진 UV 페더링·타원 마스크·피부톤 자동 밸런싱 합성 + 절차적 피부 bump/roughness 맵 생성·해제
- [ ] `frontend/src/engine/MakeupCompositor.ts` — 기본 사실적 입체 명암 + 정면 사진 베이스 위 메이크업 레이어 블렌딩(기존 2-인자 호환)
- [ ] `frontend/src/engine/MaterialCustomizer.ts` — `NON_SKIN_MESH_PATTERN` 확장, `MeshPhysicalMaterial` SSS 근사, 다층 눈 재질, `head_back_mesh` 텍스처 바인딩
- [ ] `frontend/src/engine/SceneCanvas.tsx` — `ExtendedSceneCanvasProps`, IBL(`PMREMGenerator`), `ACESFilmicToneMapping`, 3점 조명
- [ ] `frontend/src/engine/AvatarRig.tsx` — 생동감 모션(호흡/`morph_blink`/아이들), 3면 사진 텍스처 반영, `customAvatarGlbUrl` 안전 로드·폴백
- [ ] `frontend/src/engine/__tests__/engine.test.ts` — 기존 14개 유지 + 신규 리얼리즘·누수 방지 테스트

### `backend-multiview` — 백엔드 3면 사진 분석 & Pluggable 복원 프로바이더
- 소유: `backend/**`, `.env.example`
- [ ] `backend/app/config.py`, `.env.example` — `RECONSTRUCTION_PROVIDER`, `EXTERNAL_RECON_API_URL`, `EXTERNAL_RECON_API_KEY`, `EXTERNAL_RECON_TIMEOUT_SECONDS`
- [ ] `backend/app/schemas/avatar.py` — `PhotoViewAngle`, `MultiViewAnalysisSummary`, `ReconstructionProviderInfo`, `AvatarJobResponse` 확장 (`AvatarProfile` 무수정)
- [ ] `backend/app/services/smplx_pipeline.py` — NumPy/Pillow 기반 `analyze_multiview_photos`
- [ ] `backend/app/services/reconstruction_providers.py` — `LocalSmplxProvider`, `ExternalHttpReconstructionProvider` (`https://`·SSRF 차단·폴백)
- [ ] `backend/app/routers/avatars.py`, `backend/app/services/job_queue.py` — 3면 멀티파트 업로드, `GET /api/v1/avatars/providers`, Private Storage 다중 파일 저장
- [ ] `backend/tests/test_multiview_and_providers.py` — 3면 분석·프로바이더·SSRF 차단·폴백 테스트

### `ui-capture` — 프론트엔드 3면 웹캠 촬영·업로드·매핑 UI
- 소유: `frontend/src/features/**`, `frontend/src/store/**`, `frontend/src/lib/**`, `frontend/src/App.tsx`
- [ ] `frontend/src/store/useCoordinatorStore.ts` — `photoTextures`, `livingMotionEnabled`, `customAvatarGlbUrl` 상태·액션
- [ ] `frontend/src/lib/schemas.ts`, `frontend/src/lib/api.ts` — 프로바이더 스키마/조회, 3면 업로드 및 클라이언트 리사이즈/압축 헬퍼
- [ ] `frontend/src/features/avatar-setup/CameraCaptureModal.tsx` — Portal 모달, 3면 SVG 가이드, 3초 타이머, 트랙 `.stop()` 정리
- [ ] `frontend/src/features/avatar-setup/AvatarSetupPanel.tsx` — 3면 촬영/업로드 카드, 얼굴 매핑 미세 보정, 프로바이더 선택, 복원 분석 요약
- [ ] `frontend/src/App.tsx` — `SceneCanvas` 연동 및 생동감 ON/OFF 토글
- [ ] `frontend/src/features/__tests__/MultiViewCapture.test.tsx` — 신규 UI/스토어/카메라 오류 안내 테스트

### `qa-verifier` — 읽기 전용 최종 교차 검증
- [ ] 파일 경계·시크릿 점검 (`shared/contracts/*` 무수정, `.env`/가중치 미포함)
- [ ] 에셋/가중치/백엔드/프론트엔드 통합 검증 재실행
- [ ] 보안·메모리 누수·타입 안전성 코드 리뷰

## 2. 결정 사항 및 제약
- `shared/contracts/*` 및 워크스페이스 외부(`../`) 파일 수정 금지.
- `git commit` / `git push` / 프로덕션 배포 명령 실행 금지(사용자 최종 승인 전 보류).
- `@ts-ignore`, `eslint-disable`, `any` 우회, 시크릿 하드코딩, 기존 테스트 어서션 수정/약화 금지.
- 모든 비-피부 아바타 메시 이름에 `eye`/`iris`/`cornea`/`sclera`/`brow`/`lash`/`eyelid`/`head_back` 포함시켜 `MaterialCustomizer`가 피부톤으로 덮어쓰지 않도록 보장.
- `face_mesh` 전면 UV 규약: `u ∈ [0,1]` 중앙 얼굴, `v ∈ [0,1]` 정수리(0)~턱(1), 눈 `v ≈ 0.42`, 입 `v ≈ 0.72`.
- `body_mesh`는 기존 5개 MorphTarget(`morph_chest_scale`, `morph_waist_scale`, `morph_hip_scale`, `morph_shoulder_width`, `morph_height_scale`) 100% 유지.
- `avatar_base.glb` 총 용량 3 MB 이하 유지, 기존 11개 카탈로그 GLB/SVG와 좌표계·부착 슬롯 호환성 유지.
- `EXTERNAL_RECON_API_KEY`·외부 내부 URL은 응답/로그/프론트 번들에 절대 노출하지 않음; `customAvatarGlbUrl`은 `https://` 및 사설/루프백 IP SSRF 차단 적용.
- Windows PowerShell 5.1 기준 `&&`/`||` 대신 `;`과 `$LASTEXITCODE` 체크 사용.

## 3. 검증 계획
- `python scripts/generate_dummy_assets.py` 및 `python scripts/generate_dummy_assets.py --verify` (`avatar_base.glb <= 3 MB`)
- `.\backend\.venv\Scripts\python.exe scripts/verify_smplx_weights.py --synthetic`
- `$env:INFERENCE_MODE='mock'; .\backend\.venv\Scripts\pytest.exe backend/tests -v`
- `.\backend\.venv\Scripts\ruff.exe check backend scripts/verify_smplx_weights.py`
- `frontend/`에서 `npm run typecheck; npm run lint; npm run test -- --run; npm run build`
