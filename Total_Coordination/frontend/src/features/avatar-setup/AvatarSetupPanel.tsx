import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Camera,
  CheckCircle2,
  Cpu,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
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
import { fetchInferenceRuntime, getAvatarJob, reconstructAvatar } from '../../lib/api';
import { MEASUREMENT_RANGES, type InferenceRuntimeInfo } from '../../lib/schemas';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';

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

export function AvatarSetupPanel() {
  const avatar = useCoordinatorStore((state) => state.avatar);
  const activeJob = useCoordinatorStore((state) => state.activeJob);
  const accessToken = useCoordinatorStore((state) => state.accessToken);
  const setMeasurements = useCoordinatorStore((state) => state.setMeasurements);
  const setSkinTone = useCoordinatorStore((state) => state.setSkinTone);
  const applyAvatarProfile = useCoordinatorStore((state) => state.applyAvatarProfile);
  const setActiveJob = useCoordinatorStore((state) => state.setActiveJob);
  const setApiMode = useCoordinatorStore((state) => state.setApiMode);

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<InferenceRuntimeInfo | null>(null);
  const [isLoadingRuntime, setIsLoadingRuntime] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const runtimeReqSeqRef = useRef(0);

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

  useEffect(() => {
    void loadRuntimeInfo();
  }, [loadRuntimeInfo]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const handlePhotoChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSubmitError(null);
    if (!file) {
      return;
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setSubmitError('PNG, JPG, WebP 형식의 이미지 파일만 업로드할 수 있습니다.');
      return;
    }
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setPhotoFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const handleRemovePhoto = () => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setPhotoFile(null);
    setPreviewUrl(null);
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
            if (result.data.result) {
              applyAvatarProfile(result.data.result);
            }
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
          photoFile,
        },
        accessToken,
      );
      if (!isMountedRef.current) {
        return;
      }
      setApiMode(response.apiMode);
      setActiveJob(response.data);

      if (response.data.status === 'completed') {
        if (response.data.result) {
          applyAvatarProfile(response.data.result);
        }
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

  const handleResetMeasurements = () => {
    setMeasurements(DEFAULT_AVATAR_PROFILE.measurementsCm);
    setSkinTone(DEFAULT_AVATAR_PROFILE.skinToneHex);
  };

  const activeJobMeta = activeJob ? JOB_STATUS_META[activeJob.status] : null;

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

      {/* 사진 업로드 영역 */}
      <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-[#d4a574]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-100">사진 기반 체형 분석</h3>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[10px] text-slate-400">
            <ShieldCheck className="h-3 w-3 text-emerald-400" aria-hidden="true" />
            비공개 Signed URL
          </span>
        </div>

        <p className="mt-1.5 text-xs text-slate-400">
          전신 또는 정면 셀카를 업로드하면 치수와 함께 SMPL-X 체형 파라미터를 추정합니다.
        </p>

        {previewUrl && photoFile ? (
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-slate-700/70 bg-slate-950/70 p-2.5">
            <img
              src={previewUrl}
              alt="업로드된 사진 미리보기"
              className="h-16 w-16 rounded-lg object-cover ring-1 ring-slate-700"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-slate-200">{photoFile.name}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {(photoFile.size / 1024).toFixed(1)} KB · 준비됨
              </p>
            </div>
            <button
              type="button"
              onClick={handleRemovePhoto}
              aria-label="업로드 사진 삭제"
              className="rounded-lg p-2 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <label className="mt-3 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 px-4 py-5 text-center transition hover:border-[#d4a574]/60 hover:bg-slate-950/80">
            <Upload className="h-5 w-5 text-[#d4a574]" aria-hidden="true" />
            <span className="mt-2 text-xs font-medium text-slate-200">
              사진 파일 선택 (PNG, JPG, WebP)
            </span>
            <span className="mt-0.5 text-[11px] text-slate-500">
              사진 없이도 아래 치수만으로 즉시 복원 가능
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={handlePhotoChange}
            />
          </label>
        )}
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

        {activeJob && activeJobMeta ? (
          <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-3.5">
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

            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#d4a574] to-amber-300 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, activeJob.progress))}%` }}
              />
            </div>

            <p className="mt-2 truncate font-mono text-[10px] text-slate-500">
              Job ID: {activeJob.jobId}
            </p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
