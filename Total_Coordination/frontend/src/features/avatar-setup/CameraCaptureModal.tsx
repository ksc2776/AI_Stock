import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, Loader2, Timer, Upload, VideoOff, X } from 'lucide-react';
import type { PhotoViewAngle } from '../../engine/PhotoTextureMapper';

export interface CameraCaptureModalProps {
  isOpen: boolean;
  view: PhotoViewAngle;
  onClose: () => void;
  onCapture: (file: File) => void;
  onSwitchToUpload?: () => void;
}

const VIEW_GUIDE_META: Readonly<
  Record<PhotoViewAngle, { title: string; subtitle: string; tip: string }>
> = {
  front: {
    title: '정면 촬영 가이드',
    subtitle: '얼굴 타원과 어깨선에 맞춰 정면을 바라봐 주세요.',
    tip: '눈높이 정면 조명에서 찍으면 얼굴 매핑이 더 자연스럽습니다.',
  },
  side: {
    title: '측면 (90°) 촬영 가이드',
    subtitle: '코끝과 턱선, 목라인이 윤곽 안에 들어오도록 옆으로 서 주세요.',
    tip: '머리카락을 귀 뒤로 살짝 정리하면 측면 실루엣 정확도가 높아집니다.',
  },
  back: {
    title: '뒷면 촬영 가이드',
    subtitle: '두상 상단과 양쪽 어깨선을 가이드에 맞춰 뒤돌아 서 주세요.',
    tip: '3초 셀프 타이머를 사용하면 혼자서도 편하게 촬영할 수 있습니다.',
  },
};

function ViewSilhouetteOverlay({ view }: { view: PhotoViewAngle }) {
  if (view === 'front') {
    return (
      <svg
        viewBox="0 0 360 480"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      >
        {/* 정면 타원형 얼굴 가이드 */}
        <ellipse
          cx="180"
          cy="176"
          rx="76"
          ry="102"
          fill="none"
          stroke="#d4a574"
          strokeWidth="2.5"
          strokeDasharray="8 6"
          opacity="0.92"
        />
        {/* 눈높이 & 코/입 중앙 정렬선 */}
        <line
          x1="120"
          y1="164"
          x2="240"
          y2="164"
          stroke="#e7c39a"
          strokeWidth="1.2"
          strokeDasharray="4 4"
          opacity="0.65"
        />
        <line
          x1="180"
          y1="74"
          x2="180"
          y2="278"
          stroke="#e7c39a"
          strokeWidth="1.2"
          strokeDasharray="4 4"
          opacity="0.5"
        />
        <line
          x1="148"
          y1="226"
          x2="212"
          y2="226"
          stroke="#e7c39a"
          strokeWidth="1.2"
          strokeDasharray="3 4"
          opacity="0.55"
        />
        {/* 목과 어깨 윤곽 */}
        <path
          d="M154 274 L152 316 Q116 326 66 368 L42 465 M206 274 L208 316 Q244 326 294 368 L318 465"
          fill="none"
          stroke="#d4a574"
          strokeWidth="2.2"
          strokeDasharray="8 6"
          strokeLinecap="round"
          opacity="0.82"
        />
      </svg>
    );
  }

  if (view === 'side') {
    return (
      <svg
        viewBox="0 0 360 480"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      >
        {/* 90도 옆모습 실루엣 가이드 */}
        <path
          d="M142 90 C198 76 246 116 242 178 C240 218 220 250 198 272 L198 320 C226 334 256 364 268 460"
          fill="none"
          stroke="#d4a574"
          strokeWidth="2.5"
          strokeDasharray="8 6"
          strokeLinecap="round"
          opacity="0.9"
        />
        <path
          d="M142 90 C124 102 122 128 128 148 L112 182 Q108 190 124 196 L122 212 Q128 218 126 226 C124 244 134 264 156 274 L156 322 C136 334 114 364 102 460"
          fill="none"
          stroke="#e7c39a"
          strokeWidth="2.4"
          strokeDasharray="8 6"
          strokeLinecap="round"
          opacity="0.9"
        />
        <circle
          cx="188"
          cy="176"
          r="16"
          fill="none"
          stroke="#e7c39a"
          strokeWidth="1.2"
          strokeDasharray="3 4"
          opacity="0.6"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 360 480"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      {/* 후면 두상 및 어깨 가이드 */}
      <path
        d="M106 168 C106 102 138 68 180 68 C222 68 254 102 254 168 C254 222 232 258 210 274 L212 318 Q254 330 298 370 L320 465"
        fill="none"
        stroke="#d4a574"
        strokeWidth="2.5"
        strokeDasharray="8 6"
        strokeLinecap="round"
        opacity="0.9"
      />
      <path
        d="M106 168 C106 222 128 258 150 274 L148 318 Q106 330 62 370 L40 465"
        fill="none"
        stroke="#d4a574"
        strokeWidth="2.5"
        strokeDasharray="8 6"
        strokeLinecap="round"
        opacity="0.9"
      />
      <line
        x1="180"
        y1="68"
        x2="180"
        y2="340"
        stroke="#e7c39a"
        strokeWidth="1.2"
        strokeDasharray="4 4"
        opacity="0.5"
      />
    </svg>
  );
}

function resolveCameraErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
      return '카메라 접근 권한이 거부되었습니다. 브라우저 주소창에서 카메라 권한을 허용하거나 파일 업로드를 이용해 주세요.';
    }
    if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
      return '연결된 카메라 장치를 찾을 수 없습니다. 파일 업로드로 전환해 사진을 등록해 주세요.';
    }
    if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
      return '다른 앱이 카메라를 사용 중입니다. 사용 중인 앱을 닫거나 파일 업로드를 이용해 주세요.';
    }
  }
  return '카메라를 시작할 수 없습니다. 브라우저 권한을 확인하거나 파일 업로드를 이용해 주세요.';
}

export function CameraCaptureModal({
  isOpen,
  view,
  onClose,
  onCapture,
  onSwitchToUpload,
}: CameraCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const isActiveRef = useRef(false);

  const [isStarting, setIsStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);

  const clearCountdownTimer = useCallback(() => {
    if (countdownTimerRef.current !== null) {
      window.clearTimeout(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const stopStream = useCallback(() => {
    const activeStream = streamRef.current;
    if (activeStream) {
      activeStream.getTracks().forEach((track) => {
        track.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleClose = useCallback(() => {
    clearCountdownTimer();
    setCountdown(null);
    stopStream();
    onClose();
  }, [clearCountdownTimer, onClose, stopStream]);

  useEffect(() => {
    if (!isOpen) {
      isActiveRef.current = false;
      clearCountdownTimer();
      setCountdown(null);
      stopStream();
      return;
    }

    isActiveRef.current = true;
    setCameraError(null);
    setIsReady(false);
    setCountdown(null);

    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      setIsStarting(false);
      setCameraError(
        '현재 브라우저 또는 환경에서 카메라 촬영을 지원하지 않습니다. 파일 업로드를 이용해 주세요.',
      );
      return;
    }

    let cancelled = false;
    setIsStarting(true);

    void mediaDevices
      .getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 720 },
          height: { ideal: 960 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled || !isActiveRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          const playPromise = videoRef.current.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              // Autoplay fallback handled by muted playsInline attribute
            });
          }
        }
        setIsReady(true);
        setIsStarting(false);
      })
      .catch((error: unknown) => {
        if (cancelled || !isActiveRef.current) {
          return;
        }
        setCameraError(resolveCameraErrorMessage(error));
        setIsStarting(false);
      });

    return () => {
      cancelled = true;
      isActiveRef.current = false;
      clearCountdownTimer();
      stopStream();
    };
  }, [clearCountdownTimer, isOpen, stopStream, view]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose, isOpen]);

  const captureCurrentFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || !isReady) {
      return;
    }
    setIsCapturing(true);

    const width = video.videoWidth || 720;
    const height = video.videoHeight || 960;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      setIsCapturing(false);
      setCameraError('캡처 캔버스를 초기화할 수 없습니다. 파일 업로드를 이용해 주세요.');
      return;
    }

    // 좌우 반전 프리뷰와 동일한 결과 이미지를 저장
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, width, height);

    if (typeof canvas.toBlob !== 'function') {
      setIsCapturing(false);
      setCameraError('이 브라우저에서는 프레임 저장을 지원하지 않습니다. 파일 업로드를 이용해 주세요.');
      return;
    }

    canvas.toBlob(
      (blob) => {
        setIsCapturing(false);
        if (!blob) {
          setCameraError('사진 캡처에 실패했습니다. 다시 시도하거나 파일 업로드를 이용해 주세요.');
          return;
        }
        const capturedFile = new File([blob], `${view}-capture-${Date.now()}.jpg`, {
          type: 'image/jpeg',
          lastModified: Date.now(),
        });
        stopStream();
        onCapture(capturedFile);
        onClose();
      },
      'image/jpeg',
      0.9,
    );
  }, [isReady, onCapture, onClose, stopStream, view]);

  const startSelfTimer = useCallback(() => {
    if (!isReady || isCapturing || countdown !== null) {
      return;
    }
    const tick = (remaining: number) => {
      if (!isActiveRef.current) {
        return;
      }
      setCountdown(remaining);
      if (remaining <= 0) {
        setCountdown(null);
        captureCurrentFrame();
        return;
      }
      countdownTimerRef.current = window.setTimeout(() => tick(remaining - 1), 1000);
    };
    tick(3);
  }, [captureCurrentFrame, countdown, isCapturing, isReady]);

  const handleCancelTimer = () => {
    clearCountdownTimer();
    setCountdown(null);
  };

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const meta = VIEW_GUIDE_META[view];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-capture-modal-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleClose();
        }
      }}
    >
      <div className="relative flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-700/90 bg-[#0b0e15] shadow-2xl shadow-black/70">
        {/* 헤더 */}
        <div className="flex items-center justify-between border-b border-slate-800/90 px-4 py-3">
          <div>
            <h2
              id="camera-capture-modal-title"
              className="text-sm font-semibold text-slate-100"
            >
              {meta.title}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-400">{meta.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="카메라 모달 닫기"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* 카메라 뷰포트 */}
        <div className="relative aspect-[3/4] w-full overflow-hidden bg-slate-950">
          {cameraError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-rose-500/30 bg-rose-500/10">
                <VideoOff className="h-6 w-6 text-rose-300" aria-hidden="true" />
              </div>
              <p role="alert" className="text-xs leading-relaxed text-rose-200">
                {cameraError}
              </p>
              {onSwitchToUpload ? (
                <button
                  type="button"
                  onClick={() => {
                    handleClose();
                    onSwitchToUpload();
                  }}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-xl bg-[#d4a574] px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-[#e1b78a]"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  파일 업로드로 전환
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className="h-full w-full -scale-x-100 object-cover"
              />
              <ViewSilhouetteOverlay view={view} />

              {isStarting ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/70 text-xs text-slate-300">
                  <Loader2 className="h-5 w-5 animate-spin text-[#d4a574]" aria-hidden="true" />
                  <span>카메라를 준비하는 중...</span>
                </div>
              ) : null}

              {countdown !== null ? (
                <div
                  aria-live="assertive"
                  className="absolute inset-0 flex items-center justify-center bg-black/35"
                >
                  <span className="flex h-24 w-24 items-center justify-center rounded-full border-2 border-[#d4a574] bg-slate-950/80 font-mono text-5xl font-bold text-[#f2d2ab] shadow-2xl">
                    {countdown}
                  </span>
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* 하단 액션 바 */}
        <div className="space-y-2.5 border-t border-slate-800/90 bg-[#0d1118] px-4 py-3">
          <p className="text-[11px] text-slate-400">{meta.tip}</p>

          <div className="flex items-center gap-2">
            {countdown !== null ? (
              <button
                type="button"
                onClick={handleCancelTimer}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-800"
              >
                타이머 취소
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={startSelfTimer}
                  disabled={!isReady || isCapturing || Boolean(cameraError)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#d4a574] px-3 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-[#e1b78a] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Timer className="h-4 w-4" aria-hidden="true" />
                  3초 타이머 촬영
                </button>
                <button
                  type="button"
                  onClick={captureCurrentFrame}
                  disabled={!isReady || isCapturing || Boolean(cameraError)}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs font-semibold text-slate-100 transition hover:border-[#d4a574]/60 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  즉시 촬영
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
