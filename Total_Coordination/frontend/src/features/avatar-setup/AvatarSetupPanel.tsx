import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Camera,
  CheckCircle2,
  Cpu,
  Layers,
  Loader2,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_AVATAR_PROFILE,
  MORPH_TARGET_KEYS,
  type AvatarJobStatus,
  type BodyMeasurementsCm,
  type InferenceMode,
  type MorphTargetKey,
} from '@contracts/catalog_types';
import {
  DEFAULT_PHOTO_ADJUSTMENTS,
  detectAutoFitForImage,
  loadPhotoImage,
  type PhotoViewAngle,
} from '../../engine/PhotoTextureMapper';
import {
  DEFAULT_RECONSTRUCTION_PROVIDERS,
  fetchInferenceRuntime,
  fetchReconstructionProviders,
  getAvatarJob,
  isSafeCustomGlbUrl,
  reconstructAvatar,
} from '../../lib/api';
import {
  MEASUREMENT_RANGES,
  type InferenceRuntimeInfo,
  type ReconstructionProviderInfo,
} from '../../lib/schemas';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';
import { CameraCaptureModal } from './CameraCaptureModal';

const SKIN_TONE_SWATCHES = [
  { label: '포슬린', hex: '#F4DFD0' },
  { label: '아이보리', hex: '#EED0B7' },
  { label: '웜 베이지', hex: '#E8C3A9' },
  { label: '샌드', hex: '#D8AC8B' },
  { label: '허니', hex: '#C28D6B' },
  { label: '딥 앰버', hex: '#8F5E42' },
] as const;

const MEASUREMENT_ORDER: readonly (keyof BodyMeasurementsCm)[] = [
  'height',
  'chest',
  'waist',
  'hip',
  'shoulderWidth',
];

const MORPH_LABELS: Readonly<Record<MorphTargetKey, string>> = {
  morph_height_scale: '신장',
  morph_chest_scale: '가슴',
  morph_waist_scale: '허리',
  morph_hip_scale: '골반',
  morph_shoulder_width: '어깨',
};

const PHOTO_VIEW_META: readonly {
  angle: PhotoViewAngle;
  urlKey: 'frontUrl' | 'sideUrl' | 'backUrl';
  label: string;
  english: string;
  hint: string;
}[] = [
  {
    angle: 'front',
    urlKey: 'frontUrl',
    label: '정면',
    english: 'Front',
    hint: '얼굴 매핑·피부톤 분석',
  },
  {
    angle: 'side',
    urlKey: 'sideUrl',
    label: '측면',
    english: 'Side',
    hint: '90° 실루엣·두상 연결',
  },
  {
    angle: 'back',
    urlKey: 'backUrl',
    label: '뒷면',
    english: 'Back',
    hint: '후면 헤어·등판 실루엣',
  },
];

const VIEW_ANGLE_LABELS: Readonly<Record<PhotoViewAngle, string>> = {
  front: '정면',
  side: '측면',
  back: '뒷면',
};

const JOB_STATUS_META: Readonly<
  Record<AvatarJobStatus, { label: string; className: string }>
> = {
  queued: {
    label: '대기 중',
    className: 'border-amber-400/30 bg-amber-400/10 text-amber-200',
  },
  processing: {
    label: '복원 중',
    className: 'border-sky-400/30 bg-sky-400/10 text-sky-200',
  },
  completed: {
    label: '복원 완료',
    className: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200',
  },
  failed: {
    label: '실패',
    className: 'border-rose-400/30 bg-rose-400/10 text-rose-200',
  },
};

const RUNTIME_MODE_BADGE: Readonly<Record<InferenceMode, string>> = {
  cuda: 'border-emerald-400/40 bg-emerald-400/15 text-emerald-200',
  cpu: 'border-sky-400/40 bg-sky-400/15 text-sky-200',
  mock: 'border-amber-400/40 bg-amber-400/15 text-amber-200',
};

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function AvatarSetupPanel() {
  const avatar = useCoordinatorStore((state) => state.avatar);
  const outfit = useCoordinatorStore((state) => state.outfit);
  const activeJob = useCoordinatorStore((state) => state.activeJob);
  const accessToken = useCoordinatorStore((state) => state.accessToken);
  const photoTextures = useCoordinatorStore((state) => state.photoTextures);
  const setMeasurements = useCoordinatorStore((state) => state.setMeasurements);
  const setSkinTone = useCoordinatorStore((state) => state.setSkinTone);
  const applyAvatarProfile = useCoordinatorStore((state) => state.applyAvatarProfile);
  const equipPart = useCoordinatorStore((state) => state.equipPart);
  const updatePartMaterial = useCoordinatorStore((state) => state.updatePartMaterial);
  const setActiveJob = useCoordinatorStore((state) => state.setActiveJob);
  const setApiMode = useCoordinatorStore((state) => state.setApiMode);
  const setPhotoTextureUrl = useCoordinatorStore((state) => state.setPhotoTextureUrl);
  const updatePhotoAdjustments = useCoordinatorStore((state) => state.updatePhotoAdjustments);
  const clearPhotoTextures = useCoordinatorStore((state) => state.clearPhotoTextures);
  const setCustomAvatarGlbUrl = useCoordinatorStore((state) => state.setCustomAvatarGlbUrl);

  const [photoFiles, setPhotoFiles] = useState<Record<PhotoViewAngle, File | null>>({
    front: null,
    side: null,
    back: null,
  });
  const [autoFitStatus, setAutoFitStatus] = useState<
    Record<PhotoViewAngle, 'idle' | 'analyzing' | 'fitted' | 'fallback'>
  >({
    front: 'idle',
    side: 'idle',
    back: 'idle',
  });
  const [completionBanner, setCompletionBanner] = useState<string | null>(null);
  const [cameraModalView, setCameraModalView] = useState<PhotoViewAngle | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<InferenceRuntimeInfo | null>(null);
  const [isLoadingRuntime, setIsLoadingRuntime] = useState(false);
  const [providers, setProviders] = useState<ReconstructionProviderInfo[]>(() =>
    DEFAULT_RECONSTRUCTION_PROVIDERS.map((entry) => ({ ...entry })),
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string>('local_smplx');

  const pollTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const runtimeReqSeqRef = useRef(0);
  const providerReqSeqRef = useRef(0);
  const fileInputRefs = useRef<Record<PhotoViewAngle, HTMLInputElement | null>>({
    front: null,
    side: null,
    back: null,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const loadRuntimeInfo = useCallback(async () => {
    const reqSeq = ++runtimeReqSeqRef.current;
    setIsLoadingRuntime(true);
    try {
      const response = await fetchInferenceRuntime(accessToken);
      if (!isMountedRef.current || reqSeq !== runtimeReqSeqRef.current) {
        return;
      }
      setRuntimeInfo(response.data);
    } finally {
      if (isMountedRef.current && reqSeq === runtimeReqSeqRef.current) {
        setIsLoadingRuntime(false);
      }
    }
  }, [accessToken]);

  const loadProviders = useCallback(async () => {
    const reqSeq = ++providerReqSeqRef.current;
    const response = await fetchReconstructionProviders(accessToken);
    if (!isMountedRef.current || reqSeq !== providerReqSeqRef.current) {
      return;
    }
    setProviders(response.data);
    setSelectedProviderId((prev) =>
      response.data.some((provider) => provider.id === prev)
        ? prev
        : (response.data[0]?.id ?? 'local_smplx'),
    );
  }, [accessToken]);

  useEffect(() => {
    void loadRuntimeInfo();
    void loadProviders();
  }, [loadProviders, loadRuntimeInfo]);

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const autoFitSeqRef = useRef<Record<PhotoViewAngle, number>>({
    front: 0,
    side: 0,
    back: 0,
  });

  const runAutoFitForView = useCallback(
    async (view: PhotoViewAngle, url: string, resetManualOffsets: boolean) => {
      const seq = ++autoFitSeqRef.current[view];
      setAutoFitStatus((prev) => ({ ...prev, [view]: 'analyzing' }));
      if (resetManualOffsets) {
        updatePhotoAdjustments({
          autoFit: true,
          offsetX: 0,
          offsetY: 0,
          scale: 1.0,
        });
      }

      const image = await loadPhotoImage(url);
      if (!isMountedRef.current || seq !== autoFitSeqRef.current[view]) {
        return;
      }
      if (!image) {
        setAutoFitStatus((prev) => ({ ...prev, [view]: 'fallback' }));
        return;
      }

      const analysis = await detectAutoFitForImage(image, view);
      if (!isMountedRef.current || seq !== autoFitSeqRef.current[view]) {
        return;
      }

      if (
        view === 'front' &&
        analysis.detectedSkinToneHex &&
        useCoordinatorStore.getState().photoTextures.adjustments.matchSkinTone
      ) {
        setSkinTone(analysis.detectedSkinToneHex);
      }

      setAutoFitStatus((prev) => ({
        ...prev,
        [view]: analysis.method === 'fallback' ? 'fallback' : 'fitted',
      }));
    },
    [setSkinTone, updatePhotoAdjustments],
  );

  const applyPhotoFile = (view: PhotoViewAngle, file: File) => {
    setSubmitError(null);
    setCompletionBanner(null);
    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
      setSubmitError('PNG, JPG, WebP 형식의 이미지 파일만 업로드할 수 있습니다.');
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setPhotoFiles((prev) => ({ ...prev, [view]: file }));
    // Store revokes the previous blob URL safely while preserving active textures across tab switches
    setPhotoTextureUrl(view, nextUrl);
    void runAutoFitForView(view, nextUrl, view === 'front');
  };

  const handlePhotoChange =
    (view: PhotoViewAngle) => (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0] ?? null;
      event.target.value = '';
      if (!file) {
        return;
      }
      applyPhotoFile(view, file);
    };

  const handleRemovePhoto = (view: PhotoViewAngle) => {
    autoFitSeqRef.current[view] += 1;
    setPhotoFiles((prev) => ({ ...prev, [view]: null }));
    setAutoFitStatus((prev) => ({ ...prev, [view]: 'idle' }));
    setPhotoTextureUrl(view, null);
  };

  const handleClearAllPhotos = () => {
    autoFitSeqRef.current.front += 1;
    autoFitSeqRef.current.side += 1;
    autoFitSeqRef.current.back += 1;
    setPhotoFiles({ front: null, side: null, back: null });
    setAutoFitStatus({ front: 'idle', side: 'idle', back: 'idle' });
    setCompletionBanner(null);
    clearPhotoTextures();
  };

  const handleApplyJobCompletion = (job: {
    result?: typeof avatar | null;
    customAvatarGlbUrl?: string | null;
    multiViewAnalysis?: {
      viewsProvided: PhotoViewAngle[];
      estimatedSkinToneHex?: string | null;
      estimatedHairColorHex?: string | null;
      silhouetteConfidence: number;
      estimatedMeasurementsCm?: BodyMeasurementsCm | null;
    } | null;
  }) => {
    if (job.result) {
      applyAvatarProfile(job.result);
    }
    if (job.customAvatarGlbUrl && isSafeCustomGlbUrl(job.customAvatarGlbUrl)) {
      setCustomAvatarGlbUrl(job.customAvatarGlbUrl);
    } else {
      setCustomAvatarGlbUrl(null);
    }

    const analysis = job.multiViewAnalysis;
    if (analysis) {
      if (analysis.estimatedMeasurementsCm) {
        setMeasurements(analysis.estimatedMeasurementsCm);
      }
      if (analysis.estimatedSkinToneHex) {
        setSkinTone(analysis.estimatedSkinToneHex);
      }
      if (analysis.estimatedHairColorHex) {
        if (!useCoordinatorStore.getState().outfit.parts.hair) {
          equipPart('hair', 'hair_bob_01');
        }
        updatePartMaterial('hair', { colorHex: analysis.estimatedHairColorHex });
      }
      updatePhotoAdjustments({
        autoFit: true,
        offsetX: 0,
        offsetY: 0,
        scale: 1.0,
      });
      setCompletionBanner(
        '사진 크기 자동 맞춤 및 3D 아바타 매핑이 완료되었습니다.',
      );
    }
  };

  const schedulePoll = (jobId: string) => {
    clearPollTimer();
    pollTimerRef.current = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await getAvatarJob(jobId, accessToken);
          if (!isMountedRef.current) {
            return;
          }
          setApiMode(result.apiMode);
          setActiveJob(result.data);

          if (result.data.status === 'completed') {
            handleApplyJobCompletion(result.data);
            setIsSubmitting(false);
            return;
          }
          if (result.data.status === 'failed') {
            setSubmitError(result.data.errorMessage ?? '3D 아바타 복원에 실패했습니다.');
            setIsSubmitting(false);
            return;
          }
          schedulePoll(jobId);
        } catch (error) {
          if (!isMountedRef.current) {
            return;
          }
          setSubmitError(
            error instanceof Error ? error.message : '복원 상태 조회 중 오류가 발생했습니다.',
          );
          setIsSubmitting(false);
        }
      })();
    }, 650);
  };

  const handleReconstruct = async () => {
    setSubmitError(null);
    setIsSubmitting(true);
    clearPollTimer();

    try {
      const response = await reconstructAvatar(
        {
          measurementsCm: avatar.measurementsCm,
          skinToneHex: avatar.skinToneHex,
          frontFile: photoFiles.front,
          sideFile: photoFiles.side,
          backFile: photoFiles.back,
          provider: selectedProviderId,
        },
        accessToken,
      );
      if (!isMountedRef.current) {
        return;
      }
      setApiMode(response.apiMode);
      setActiveJob(response.data);

      if (response.data.status === 'completed') {
        handleApplyJobCompletion(response.data);
        setIsSubmitting(false);
        return;
      }
      if (response.data.status === 'failed') {
        setSubmitError(response.data.errorMessage ?? '아바타 복원 작업이 실패했습니다.');
        setIsSubmitting(false);
        return;
      }

      schedulePoll(response.data.jobId);
    } catch (error) {
      if (!isMountedRef.current) {
        return;
      }
      setSubmitError(
        error instanceof Error ? error.message : '아바타 복원 요청 중 오류가 발생했습니다.',
      );
      setIsSubmitting(false);
    }
  };

  const handleApplyEstimatedHairColor = (colorHex: string) => {
    if (!outfit.parts.hair) {
      equipPart('hair', 'hair_bob_01');
    }
    updatePartMaterial('hair', { colorHex });
  };

  const handleResetMeasurements = () => {
    setMeasurements(DEFAULT_AVATAR_PROFILE.measurementsCm);
    setSkinTone(DEFAULT_AVATAR_PROFILE.skinToneHex);
  };

  const registeredPhotoCount =
    Number(Boolean(photoTextures.frontUrl)) +
    Number(Boolean(photoTextures.sideUrl)) +
    Number(Boolean(photoTextures.backUrl));

  const activeJobMeta = activeJob ? JOB_STATUS_META[activeJob.status] : null;
  const adjustments = photoTextures.adjustments;
  const multiViewAnalysis = activeJob?.multiViewAnalysis ?? null;

  return (
    <div className="space-y-5">
      {/* 추론 엔진 런타임 진단 카드 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-[#d4a574]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-100">추론 엔진 런타임 상태</h3>
          </div>
          <div className="flex items-center gap-1.5">
            {runtimeInfo ? (
              <span
                data-testid="runtime-mode-badge"
                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                  RUNTIME_MODE_BADGE[runtimeInfo.effectiveMode]
                }`}
              >
                {runtimeInfo.effectiveMode.toUpperCase()}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void loadRuntimeInfo()}
              disabled={isLoadingRuntime}
              aria-label="런타임 상태 새로고침"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isLoadingRuntime ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {runtimeInfo ? (
          <div className="mt-2.5 space-y-1.5 text-[11px] text-slate-300">
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-2.5">
              <div>
                <span className="text-slate-500">PyTorch</span>
                <p className="font-medium text-slate-200">
                  {runtimeInfo.torchInstalled ? '설치됨' : '미설치'}
                </p>
              </div>
              <div>
                <span className="text-slate-500">SMPL-X 가중치</span>
                <p className="font-medium text-slate-200">
                  {runtimeInfo.weightsReady
                    ? `준비됨 (${runtimeInfo.modelFilesFound.length}개)`
                    : '미준비'}
                </p>
              </div>
            </div>
            {runtimeInfo.cudaAvailable && runtimeInfo.cudaDeviceName ? (
              <p className="text-[11px] text-emerald-300/90">
                CUDA 디바이스: <span className="font-mono">{runtimeInfo.cudaDeviceName}</span>
              </p>
            ) : null}
            {runtimeInfo.fallbackReason ? (
              <p className="text-[11px] text-slate-400">{runtimeInfo.fallbackReason}</p>
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-xs text-slate-400">런타임 상태를 확인하는 중...</p>
        )}
      </section>

      {/* 3면 사진 촬영/업로드 영역 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-[#d4a574]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-100">3면 사진 촬영 · 매핑</h3>
          </div>
          <div className="flex items-center gap-1.5">
            {registeredPhotoCount > 0 ? (
              <button
                type="button"
                onClick={handleClearAllPhotos}
                className="rounded-full border border-slate-700/80 px-2 py-0.5 text-[10px] text-slate-300 transition hover:border-rose-400/40 hover:text-rose-200"
              >
                전체 삭제
              </button>
            ) : null}
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[10px] text-slate-400">
              <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              비공개 Signed URL
            </span>
          </div>
        </div>

        <p className="mt-1.5 text-xs text-slate-400">
          정면·측면·뒷면 사진을 등록하면 즉시 3D 아바타 얼굴/두상에 실시간 매핑됩니다.
        </p>

        <div className="mt-3 grid grid-cols-1 gap-2.5">
          {PHOTO_VIEW_META.map((meta) => {
            const url = photoTextures[meta.urlKey];
            const file = photoFiles[meta.angle];
            return (
              <div
                key={meta.angle}
                data-testid={`photo-card-${meta.angle}`}
                className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-2.5"
              >
                <div className="flex items-center gap-3">
                  {url ? (
                    <img
                      src={url}
                      alt={`${meta.label} 사진 미리보기`}
                      className="h-14 w-14 shrink-0 rounded-lg object-cover ring-1 ring-[#d4a574]/50"
                    />
                  ) : (
                    <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-lg border border-dashed border-slate-700 bg-slate-900/70 text-[10px] text-slate-500">
                      <span className="font-semibold text-slate-400">{meta.label}</span>
                      <span>{meta.english}</span>
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-100">
                        {meta.label} ({meta.english})
                      </span>
                      {url ? (
                        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-200">
                          {autoFitStatus[meta.angle] === 'analyzing'
                            ? '크기 맞춤 중...'
                            : autoFitStatus[meta.angle] === 'fitted'
                              ? '자동 맞춤 완료'
                              : '매핑 중'}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : meta.hint}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setCameraModalView(meta.angle)}
                        aria-label={`${meta.label} 카메라 촬영`}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d4a574]/40 bg-[#d4a574]/10 px-2 py-1 text-[11px] font-medium text-[#f2d2ab] transition hover:bg-[#d4a574]/20"
                      >
                        <Camera className="h-3 w-3" aria-hidden="true" />
                        카메라 촬영
                      </button>

                      <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 hover:bg-slate-800">
                        <Upload className="h-3 w-3" aria-hidden="true" />
                        파일 선택
                        <input
                          ref={(node) => {
                            fileInputRefs.current[meta.angle] = node;
                          }}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          aria-label={`${meta.label} 파일 선택`}
                          className="sr-only"
                          onChange={handlePhotoChange(meta.angle)}
                        />
                      </label>

                      {url ? (
                        <button
                          type="button"
                          onClick={() => handleRemovePhoto(meta.angle)}
                          aria-label={`${meta.label} 사진 삭제`}
                          className="ml-auto rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* 정면 사진 얼굴 매핑 미세 보정 패널 */}
        {photoTextures.frontUrl ? (
          <div
            data-testid="face-mapping-adjustments"
            className="mt-3.5 space-y-3 rounded-xl border border-[#d4a574]/25 bg-slate-950/75 p-3"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#d4a574]" aria-hidden="true" />
                <h4 className="text-xs font-semibold text-[#f2d2ab]">얼굴 매핑 미세 보정</h4>
              </div>
              <button
                type="button"
                onClick={() => {
                  updatePhotoAdjustments({ ...DEFAULT_PHOTO_ADJUSTMENTS, autoFit: true });
                  if (photoTextures.frontUrl) {
                    void runAutoFitForView('front', photoTextures.frontUrl, true);
                  }
                  if (photoTextures.sideUrl) {
                    void runAutoFitForView('side', photoTextures.sideUrl, false);
                  }
                  if (photoTextures.backUrl) {
                    void runAutoFitForView('back', photoTextures.backUrl, false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                자동 맞춤 재적용
              </button>
            </div>

            <div className="space-y-2.5">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2 text-[11px] text-slate-200">
                <span>자동 크기 맞춤 (얼굴/두상 자동 인식)</span>
                <input
                  type="checkbox"
                  checked={adjustments.autoFit ?? true}
                  aria-label="자동 크기 맞춤"
                  onChange={(event) =>
                    updatePhotoAdjustments({ autoFit: event.target.checked })
                  }
                  className="h-4 w-4 accent-[#d4a574]"
                />
              </label>
              <div>
                <div className="mb-0.5 flex items-center justify-between text-[11px]">
                  <label htmlFor="photo-offset-x" className="text-slate-300">
                    좌우 위치
                  </label>
                  <span className="font-mono text-[#e7c39a]">
                    {adjustments.offsetX.toFixed(2)}
                  </span>
                </div>
                <input
                  id="photo-offset-x"
                  type="range"
                  min={-0.35}
                  max={0.35}
                  step={0.01}
                  value={adjustments.offsetX}
                  aria-label="얼굴 좌우 위치"
                  onChange={(event) =>
                    updatePhotoAdjustments({ offsetX: Number(event.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
                />
              </div>

              <div>
                <div className="mb-0.5 flex items-center justify-between text-[11px]">
                  <label htmlFor="photo-offset-y" className="text-slate-300">
                    상하 위치
                  </label>
                  <span className="font-mono text-[#e7c39a]">
                    {adjustments.offsetY.toFixed(2)}
                  </span>
                </div>
                <input
                  id="photo-offset-y"
                  type="range"
                  min={-0.35}
                  max={0.35}
                  step={0.01}
                  value={adjustments.offsetY}
                  aria-label="얼굴 상하 위치"
                  onChange={(event) =>
                    updatePhotoAdjustments({ offsetY: Number(event.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
                />
              </div>

              <div>
                <div className="mb-0.5 flex items-center justify-between text-[11px]">
                  <label htmlFor="photo-scale" className="text-slate-300">
                    확대/축소
                  </label>
                  <span className="font-mono text-[#e7c39a]">
                    {Math.round(adjustments.scale * 100)}%
                  </span>
                </div>
                <input
                  id="photo-scale"
                  type="range"
                  min={0.6}
                  max={1.8}
                  step={0.02}
                  value={adjustments.scale}
                  aria-label="얼굴 확대/축소"
                  onChange={(event) =>
                    updatePhotoAdjustments({ scale: Number(event.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
                />
              </div>

              <div>
                <div className="mb-0.5 flex items-center justify-between text-[11px]">
                  <label htmlFor="photo-blend" className="text-slate-300">
                    블렌드 강도
                  </label>
                  <span className="font-mono text-[#e7c39a]">
                    {Math.round(adjustments.blendStrength * 100)}%
                  </span>
                </div>
                <input
                  id="photo-blend"
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={adjustments.blendStrength}
                  aria-label="얼굴 블렌드 강도"
                  onChange={(event) =>
                    updatePhotoAdjustments({ blendStrength: Number(event.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
                />
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2 text-[11px] text-slate-200">
                <span>피부톤 자동 보정</span>
                <input
                  type="checkbox"
                  checked={adjustments.matchSkinTone}
                  aria-label="피부톤 자동 보정"
                  onChange={(event) =>
                    updatePhotoAdjustments({ matchSkinTone: event.target.checked })
                  }
                  className="h-4 w-4 accent-[#d4a574]"
                />
              </label>
            </div>
          </div>
        ) : null}
      </section>

      {/* 3D 복원 프로바이더 선택기 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#d4a574]" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-100">3D 복원 프로바이더</h3>
        </div>

        <div role="radiogroup" aria-label="3D 복원 프로바이더" className="mt-3 space-y-2">
          {providers.map((provider) => {
            const isSelected = selectedProviderId === provider.id;
            return (
              <button
                key={provider.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => setSelectedProviderId(provider.id)}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  isSelected
                    ? 'border-[#d4a574]/70 bg-[#d4a574]/10'
                    : 'border-slate-800 bg-slate-950/50 hover:border-slate-700'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-slate-100">{provider.name}</span>
                  <div className="flex items-center gap-1">
                    {provider.supportsMultiView ? (
                      <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-1.5 py-0.5 text-[10px] text-sky-200">
                        3면
                      </span>
                    ) : null}
                    {provider.supportsCustomGlb ? (
                      <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-1.5 py-0.5 text-[10px] text-violet-200">
                        GLB
                      </span>
                    ) : null}
                    <span
                      className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${
                        provider.configured
                          ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200'
                          : 'border-amber-400/35 bg-amber-400/10 text-amber-200'
                      }`}
                    >
                      {provider.configured ? '사용 가능' : '미설정 (폴백)'}
                    </span>
                  </div>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  {provider.description}
                </p>
                <p className="mt-1 font-mono text-[10px] text-slate-500">{provider.id}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 신체 치수 슬라이더 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">실시간 신체 치수 (cm)</h3>
          <button
            type="button"
            onClick={handleResetMeasurements}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            표준값
          </button>
        </div>

        <div className="mt-3 space-y-3.5">
          {MEASUREMENT_ORDER.map((key) => {
            const spec = MEASUREMENT_RANGES[key];
            const value = avatar.measurementsCm[key];
            return (
              <div key={key}>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <label htmlFor={`measure-${key}`} className="font-medium text-slate-300">
                    {spec.label}
                  </label>
                  <span className="font-mono text-[12px] text-[#e7c39a]">
                    {value.toFixed(1)} cm
                  </span>
                </div>
                <input
                  id={`measure-${key}`}
                  type="range"
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  value={value}
                  aria-label={spec.label}
                  onChange={(event) => {
                    const nextVal = Number(event.target.value);
                    if (Number.isFinite(nextVal)) {
                      setMeasurements({ [key]: nextVal });
                    }
                  }}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-slate-800"
                />
                <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                  <span>{spec.min}</span>
                  <span>{spec.max}</span>
                </div>
              </div>
            );
          })}
        </div>

        {/* MorphTarget 실시간 반영 요약 */}
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
          <div className="mb-2 flex items-center justify-between text-[11px] text-slate-400">
            <span>체형 Morph 가중치 (실시간)</span>
            <span className="font-mono text-slate-500">SMPL-X → 0..1</span>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {MORPH_TARGET_KEYS.map((morphKey) => {
              const weight = avatar.morphWeights[morphKey];
              const percent = Math.round(weight * 100);
              return (
                <div key={morphKey} className="text-center">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-[#d4a574] transition-all"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400">{MORPH_LABELS[morphKey]}</p>
                  <p className="font-mono text-[10px] text-slate-300">{weight.toFixed(2)}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 피부 톤 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">피부 톤</h3>
          <span className="font-mono text-[11px] text-slate-400">{avatar.skinToneHex}</span>
        </div>
        <div className="mt-3 grid grid-cols-6 gap-2">
          {SKIN_TONE_SWATCHES.map((swatch) => {
            const isSelected = avatar.skinToneHex.toUpperCase() === swatch.hex.toUpperCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                title={`${swatch.label} (${swatch.hex})`}
                aria-label={`피부 톤 ${swatch.label}`}
                aria-pressed={isSelected}
                onClick={() => setSkinTone(swatch.hex)}
                className={`group flex flex-col items-center gap-1 rounded-lg p-1 transition ${
                  isSelected
                    ? 'bg-[#d4a574]/20 ring-1 ring-[#d4a574]'
                    : 'hover:bg-slate-800/80'
                }`}
              >
                <span
                  className="h-7 w-7 rounded-full border border-white/20 shadow-inner"
                  style={{ backgroundColor: swatch.hex }}
                />
                <span className="text-[10px] text-slate-400 group-hover:text-slate-200">
                  {swatch.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 복원 실행 및 Job 상태 */}
      <section className="space-y-3">
        <button
          type="button"
          onClick={() => void handleReconstruct()}
          disabled={isSubmitting}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#d4a574] px-4 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-[#d4a574]/10 transition hover:bg-[#e1b78a] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              3D 아바타 복원 진행 중...
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              3D 아바타 복원
            </>
          )}
        </button>

        {submitError ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {submitError}
          </div>
        ) : null}

        {completionBanner ? (
          <div
            role="status"
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200"
          >
            {completionBanner}
          </div>
        ) : null}

        {activeJob && activeJobMeta ? (
          <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-slate-900/70 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {activeJob.status === 'completed' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                ) : activeJob.status === 'failed' ? null : (
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" aria-hidden="true" />
                )}
                <span
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${activeJobMeta.className}`}
                >
                  {activeJobMeta.label}
                </span>
              </div>
              <span className="font-mono text-[11px] text-slate-400">
                {activeJob.inferenceMode?.toUpperCase() ?? 'MOCK'} · {Math.round(activeJob.progress)}%
              </span>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#d4a574] to-amber-300 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, activeJob.progress))}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
              <span className="truncate font-mono">Job ID: {activeJob.jobId}</span>
              {activeJob.providerId ? (
                <span className="shrink-0 font-mono text-slate-400">{activeJob.providerId}</span>
              ) : null}
            </div>

            {multiViewAnalysis ? (
              <div
                data-testid="multiview-analysis-card"
                className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200">3면 분석 결과</span>
                  <span className="font-mono text-[#e7c39a]">
                    신뢰도 {Math.round(multiViewAnalysis.silhouetteConfidence * 100)}%
                  </span>
                </div>

                <div className="flex flex-wrap gap-1">
                  {multiViewAnalysis.viewsProvided.map((angle) => (
                    <span
                      key={angle}
                      className="rounded-full border border-[#d4a574]/35 bg-[#d4a574]/10 px-2 py-0.5 text-[10px] text-[#f2d2ab]"
                    >
                      {VIEW_ANGLE_LABELS[angle]} 인식
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {multiViewAnalysis.estimatedHairColorHex ? (
                    <button
                      type="button"
                      onClick={() =>
                        handleApplyEstimatedHairColor(multiViewAnalysis.estimatedHairColorHex!)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 transition hover:border-[#d4a574]/60"
                    >
                      <span
                        className="h-3 w-3 rounded-full border border-white/25"
                        style={{ backgroundColor: multiViewAnalysis.estimatedHairColorHex }}
                      />
                      추정 헤어 컬러 적용
                    </button>
                  ) : null}

                  {multiViewAnalysis.estimatedSkinToneHex ? (
                    <button
                      type="button"
                      onClick={() => setSkinTone(multiViewAnalysis.estimatedSkinToneHex!)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 transition hover:border-[#d4a574]/60"
                    >
                      <Palette className="h-3 w-3 text-[#d4a574]" aria-hidden="true" />
                      추정 피부톤 적용
                    </button>
                  ) : null}

                  {multiViewAnalysis.estimatedMeasurementsCm ? (
                    <button
                      type="button"
                      onClick={() => setMeasurements(multiViewAnalysis.estimatedMeasurementsCm!)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 transition hover:border-[#d4a574]/60"
                    >
                      추정 치수 적용
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <CameraCaptureModal
        isOpen={cameraModalView !== null}
        view={cameraModalView ?? 'front'}
        onClose={() => setCameraModalView(null)}
        onCapture={(file) => {
          if (cameraModalView) {
            applyPhotoFile(cameraModalView, file);
          }
        }}
        onSwitchToUpload={() => {
          if (cameraModalView) {
            fileInputRefs.current[cameraModalView]?.click();
          }
        }}
      />
    </div>
  );
}
