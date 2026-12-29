import * as THREE from 'three';

export type PhotoViewAngle = 'front' | 'side' | 'back';

export interface PhotoProjectionAdjustments {
  offsetX: number;
  offsetY: number;
  scale: number;
  blendStrength: number;
  matchSkinTone: boolean;
  autoFit?: boolean;
}

export interface PhotoCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface AutoFitAnalysis {
  cropRect: PhotoCropRect;
  recommendedOffsetX: number;
  recommendedOffsetY: number;
  recommendedScale: number;
  detectedSkinToneHex: string | null;
  confidence: number;
  method: 'face-detector' | 'skin-silhouette' | 'fallback';
}

export interface MultiViewPhotoInput {
  frontUrl: string | null;
  sideUrl: string | null;
  backUrl: string | null;
  adjustments: PhotoProjectionAdjustments;
}

export const DEFAULT_PHOTO_ADJUSTMENTS: PhotoProjectionAdjustments = {
  offsetX: 0,
  offsetY: 0,
  scale: 1.0,
  blendStrength: 0.88,
  matchSkinTone: true,
  autoFit: true,
};

export interface ProceduralSkinMaps {
  bumpMap: THREE.CanvasTexture | null;
  roughnessMap: THREE.CanvasTexture | null;
  dispose: () => void;
}

const DEFAULT_TEXTURE_SIZE = 512;
const DEFAULT_SKIN_MAP_SIZE = 256;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } {
  const safeHex = HEX_COLOR_PATTERN.test(hex) ? hex : '#E8C3A9';
  return {
    r: Number.parseInt(safeHex.slice(1, 3), 16),
    g: Number.parseInt(safeHex.slice(3, 5), 16),
    b: Number.parseInt(safeHex.slice(5, 7), 16),
  };
}

function normalizeAdjustments(
  adjustments?: Partial<PhotoProjectionAdjustments>,
): PhotoProjectionAdjustments {
  return {
    offsetX: clamp(adjustments?.offsetX ?? DEFAULT_PHOTO_ADJUSTMENTS.offsetX, -0.5, 0.5),
    offsetY: clamp(adjustments?.offsetY ?? DEFAULT_PHOTO_ADJUSTMENTS.offsetY, -0.5, 0.5),
    scale: clamp(adjustments?.scale ?? DEFAULT_PHOTO_ADJUSTMENTS.scale, 0.5, 2.0),
    blendStrength: clamp01(
      adjustments?.blendStrength ?? DEFAULT_PHOTO_ADJUSTMENTS.blendStrength,
    ),
    matchSkinTone:
      adjustments?.matchSkinTone ?? DEFAULT_PHOTO_ADJUSTMENTS.matchSkinTone,
    autoFit: adjustments?.autoFit ?? DEFAULT_PHOTO_ADJUSTMENTS.autoFit ?? true,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (value: number) =>
    clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function isSkinToneRgb(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return y >= 55 && y <= 240 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

function makeCenteredSquareCrop(
  cx: number,
  cy: number,
  sideNormalized: number,
): PhotoCropRect {
  const sw = clamp(sideNormalized, 0.18, 1.0);
  const sh = sw;
  const sx = clamp(cx - sw * 0.5, 0, Math.max(0, 1 - sw));
  const sy = clamp(cy - sh * 0.5, 0, Math.max(0, 1 - sh));
  return { sx, sy, sw, sh };
}

/**
 * 픽셀 버퍼(RGBA)에서 배경/피부색/전경 실루엣을 분석해
 * 얼굴(front) 또는 두상(side/back)을 아바타 UV 크기에 맞춘 정규화 cropRect를 반환한다.
 */
export function analyzePixelBufferAutoFit(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  view: PhotoViewAngle,
): AutoFitAnalysis {
  const defaultCrop: PhotoCropRect = { sx: 0, sy: 0, sw: 1, sh: 1 };
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  if (safeW < 8 || safeH < 8 || pixels.length < safeW * safeH * 4) {
    return {
      cropRect: defaultCrop,
      recommendedOffsetX: 0,
      recommendedOffsetY: 0,
      recommendedScale: 1.0,
      detectedSkinToneHex: null,
      confidence: 0,
      method: 'fallback',
    };
  }

  // 1. 4개 모서리 평균으로 배경색 기준 추정
  const cornerPatch = Math.max(2, Math.floor(Math.min(safeW, safeH) * 0.08));
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgCount = 0;
  const sampleCorner = (startX: number, startY: number): void => {
    for (let y = startY; y < startY + cornerPatch && y < safeH; y += 1) {
      for (let x = startX; x < startX + cornerPatch && x < safeW; x += 1) {
        const idx = (y * safeW + x) * 4;
        if (pixels[idx + 3] < 128) {
          continue;
        }
        bgR += pixels[idx];
        bgG += pixels[idx + 1];
        bgB += pixels[idx + 2];
        bgCount += 1;
      }
    }
  };
  sampleCorner(0, 0);
  sampleCorner(Math.max(0, safeW - cornerPatch), 0);
  sampleCorner(0, Math.max(0, safeH - cornerPatch));
  sampleCorner(Math.max(0, safeW - cornerPatch), Math.max(0, safeH - cornerPatch));

  const hasBgSample = bgCount > 0;
  if (hasBgSample) {
    bgR /= bgCount;
    bgG /= bgCount;
    bgB /= bgCount;
  }

  // 2. 전경 바운딩 박스 추출
  let fgMinX = safeW;
  let fgMaxX = -1;
  let fgMinY = safeH;
  let fgMaxY = -1;
  let fgCount = 0;

  for (let y = 0; y < safeH; y += 1) {
    for (let x = 0; x < safeW; x += 1) {
      const idx = (y * safeW + x) * 4;
      const a = pixels[idx + 3];
      if (a < 128) {
        continue;
      }
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];
      const dist = hasBgSample
        ? Math.hypot(r - bgR, g - bgG, b - bgB)
        : 999;
      if (dist >= 28) {
        fgCount += 1;
        if (x < fgMinX) fgMinX = x;
        if (x > fgMaxX) fgMaxX = x;
        if (y < fgMinY) fgMinY = y;
        if (y > fgMaxY) fgMaxY = y;
      }
    }
  }

  const totalPixels = safeW * safeH;
  const hasForeground = fgCount >= totalPixels * 0.02 && fgMaxX > fgMinX && fgMaxY > fgMinY;
  const fgW = hasForeground ? fgMaxX - fgMinX + 1 : safeW;
  const fgH = hasForeground ? fgMaxY - fgMinY + 1 : safeH;
  const fgOriginX = hasForeground ? fgMinX : 0;
  const fgOriginY = hasForeground ? fgMinY : 0;

  // 3. 정면 뷰: 상단 전경 영역에서 피부색 얼굴 클러스터 검출
  if (view === 'front') {
    const searchMaxY = Math.min(safeH - 1, Math.floor(fgOriginY + fgH * 0.52));
    let skinMinX = safeW;
    let skinMaxX = -1;
    let skinMinY = safeH;
    let skinMaxY = -1;
    let skinSumX = 0;
    let skinSumY = 0;
    let skinR = 0;
    let skinG = 0;
    let skinB = 0;
    let skinCount = 0;

    for (let y = fgOriginY; y <= searchMaxY; y += 1) {
      for (let x = fgOriginX; x <= fgOriginX + fgW - 1 && x < safeW; x += 1) {
        const idx = (y * safeW + x) * 4;
        if (pixels[idx + 3] < 180) {
          continue;
        }
        const r = pixels[idx];
        const g = pixels[idx + 1];
        const b = pixels[idx + 2];
        const bgDist = hasBgSample ? Math.hypot(r - bgR, g - bgG, b - bgB) : 999;
        if (bgDist < 22) {
          continue;
        }
        if (isSkinToneRgb(r, g, b)) {
          skinCount += 1;
          skinSumX += x;
          skinSumY += y;
          skinR += r;
          skinG += g;
          skinB += b;
          if (x < skinMinX) skinMinX = x;
          if (x > skinMaxX) skinMaxX = x;
          if (y < skinMinY) skinMinY = y;
          if (y > skinMaxY) skinMaxY = y;
        }
      }
    }

    if (skinCount >= Math.max(12, Math.floor(totalPixels * 0.004)) && skinMaxX > skinMinX && skinMaxY > skinMinY) {
      const boxW = (skinMaxX - skinMinX + 1) / safeW;
      const boxH = (skinMaxY - skinMinY + 1) / safeH;
      const cx = skinSumX / skinCount / safeW;
      const cy = skinSumY / skinCount / safeH;
      // 얼굴이 UV 캔버스 중심(높이 약 68%)을 채우도록 여유 배율 1.38 적용
      const targetSide = clamp(Math.max(boxW * 1.48, boxH * 1.38), 0.22, 1.0);
      const cropRect = makeCenteredSquareCrop(cx, cy - boxH * 0.04, targetSide);
      const confidence = clamp(0.55 + Math.min(0.4, skinCount / (totalPixels * 0.12)), 0.55, 0.95);
      return {
        cropRect,
        recommendedOffsetX: 0,
        recommendedOffsetY: 0,
        recommendedScale: 1.0,
        detectedSkinToneHex: rgbToHex(skinR / skinCount, skinG / skinCount, skinB / skinCount),
        confidence,
        method: 'skin-silhouette',
      };
    }
  }

  // 4. 측면/뒷면 또는 피부 미검출 정면: 전경 실루엣 기반 상단 두상 자동 크롭
  if (hasForeground) {
    const aspectRatio = fgH / Math.max(1, fgW);
    const normFgW = fgW / safeW;
    const normFgH = fgH / safeH;
    const normCenterX = (fgOriginX + fgW * 0.5) / safeW;

    if (aspectRatio > 1.25) {
      // 전신/반신 사진 -> 최상단 두상 영역을 정사각형으로 크롭
      const headHeightNorm = clamp(normFgH * 0.28, normFgW * 0.52, normFgH * 0.55);
      const headCenterY = fgOriginY / safeH + headHeightNorm * 0.48;
      const side = clamp(headHeightNorm * 1.18, 0.22, 1.0);
      return {
        cropRect: makeCenteredSquareCrop(normCenterX, headCenterY, side),
        recommendedOffsetX: 0,
        recommendedOffsetY: 0,
        recommendedScale: 1.0,
        detectedSkinToneHex: null,
        confidence: 0.72,
        method: 'skin-silhouette',
      };
    }

    const side = clamp(Math.max(normFgW, normFgH) * 1.05, 0.28, 1.0);
    const headCenterY = (fgOriginY + fgH * 0.48) / safeH;
    return {
      cropRect: makeCenteredSquareCrop(normCenterX, headCenterY, side),
      recommendedOffsetX: 0,
      recommendedOffsetY: 0,
      recommendedScale: 1.0,
      detectedSkinToneHex: null,
      confidence: 0.64,
      method: 'skin-silhouette',
    };
  }

  return {
    cropRect: defaultCrop,
    recommendedOffsetX: 0,
    recommendedOffsetY: 0,
    recommendedScale: 1.0,
    detectedSkinToneHex: null,
    confidence: 0.35,
    method: 'fallback',
  };
}

const AUTO_FIT_CACHE = new WeakMap<HTMLImageElement, Partial<Record<PhotoViewAngle, AutoFitAnalysis>>>();

/**
 * 이미지에서 자동 크기 맞춤 영역(cropRect)을 동기 분석한다 (오프스크린 128x128 캔버스).
 */
export function analyzePhotoAutoFit(
  image: HTMLImageElement | null,
  view: PhotoViewAngle,
): AutoFitAnalysis {
  const fallback: AutoFitAnalysis = {
    cropRect: { sx: 0, sy: 0, sw: 1, sh: 1 },
    recommendedOffsetX: 0,
    recommendedOffsetY: 0,
    recommendedScale: 1.0,
    detectedSkinToneHex: null,
    confidence: 0.35,
    method: 'fallback',
  };
  if (!image) {
    return fallback;
  }
  const cachedByView = AUTO_FIT_CACHE.get(image);
  if (cachedByView?.[view]) {
    return cachedByView[view]!;
  }

  const sampleSize = 128;
  const surface = createCanvas2D(sampleSize);
  if (!surface || typeof surface.ctx.getImageData !== 'function') {
    return fallback;
  }

  try {
    surface.ctx.drawImage(image, 0, 0, sampleSize, sampleSize);
    const imgData = surface.ctx.getImageData(0, 0, sampleSize, sampleSize);
    const analysis = analyzePixelBufferAutoFit(imgData.data, sampleSize, sampleSize, view);
    const nextCache = cachedByView ?? {};
    nextCache[view] = analysis;
    AUTO_FIT_CACHE.set(image, nextCache);
    return analysis;
  } catch {
    return fallback;
  }
}

interface NativeFaceDetectorResult {
  boundingBox: { x: number; y: number; width: number; height: number };
}

interface NativeFaceDetector {
  detect: (image: HTMLImageElement) => Promise<NativeFaceDetectorResult[]>;
}

interface WindowWithFaceDetector extends Window {
  FaceDetector?: new (options?: { fastMode?: boolean; maxDetectedFaces?: number }) => NativeFaceDetector;
}

/**
 * 정면 사진에서 브라우저 FaceDetector API가 지원되면 우선 사용하고,
 * 미지원/미검출/측면·뒷면은 픽셀 실루엣 분석으로 자동 폴백한다.
 */
export async function detectAutoFitForImage(
  image: HTMLImageElement | null,
  view: PhotoViewAngle,
): Promise<AutoFitAnalysis> {
  if (!image) {
    return analyzePhotoAutoFit(null, view);
  }
  const pixelAnalysis = analyzePhotoAutoFit(image, view);

  if (view === 'front' && typeof window !== 'undefined') {
    const win = window as WindowWithFaceDetector;
    if (typeof win.FaceDetector === 'function') {
      try {
        const detector = new win.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
        const faces = await detector.detect(image);
        const face = faces[0];
        const imgW = image.naturalWidth || image.width || 1;
        const imgH = image.naturalHeight || image.height || 1;
        if (face && face.boundingBox.width > 12 && face.boundingBox.height > 12) {
          const cx = (face.boundingBox.x + face.boundingBox.width * 0.5) / imgW;
          const cy = (face.boundingBox.y + face.boundingBox.height * 0.48) / imgH;
          const side = clamp(
            Math.max(
              (face.boundingBox.width / imgW) * 1.48,
              (face.boundingBox.height / imgH) * 1.42,
            ),
            0.2,
            1.0,
          );
          const result: AutoFitAnalysis = {
            cropRect: makeCenteredSquareCrop(cx, cy, side),
            recommendedOffsetX: 0,
            recommendedOffsetY: 0,
            recommendedScale: 1.0,
            detectedSkinToneHex: pixelAnalysis.detectedSkinToneHex,
            confidence: 0.96,
            method: 'face-detector',
          };
          const cached = AUTO_FIT_CACHE.get(image) ?? {};
          cached.front = result;
          AUTO_FIT_CACHE.set(image, cached);
          return result;
        }
      } catch {
        // FaceDetector 실패 시 픽셀 실루엣 분석 결과를 그대로 사용
      }
    }
  }

  return pixelAnalysis;
}

/**
 * 사진 매핑에 안전한 URL인지 검증한다.
 * blob:, data:image/, https://, 동일 출처 상대 경로(/...)만 허용한다.
 */
export function isSafePhotoUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith('blob:')) {
    return true;
  }
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 외부 커스텀 아바타 GLB URL이 안전한 https:// 퍼블릭 호스트인지 검증한다.
 * localhost/루프백/사설 IPv4/링크로컬 및 비-https 스킴을 차단한다.
 */
export function isSafeHttpsGlbUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (
    bareHost === 'localhost' ||
    bareHost === '::1' ||
    bareHost === '0.0.0.0' ||
    bareHost.startsWith('fc') ||
    bareHost.startsWith('fd') ||
    bareHost.startsWith('fe80:') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal')
  ) {
    return false;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bareHost);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 169 && b === 254)
    ) {
      return false;
    }
  }
  return true;
}

function createCanvas2D(
  size: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') {
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    return { canvas, ctx };
  } catch {
    return null;
  }
}

/**
 * URL에서 HTMLImageElement를 비동기로 안전하게 로드한다.
 * 실패하거나 브라우저 이미지 API가 없는 환경(jsdom 등)에서는 예외 없이 null 반환.
 */
export function loadPhotoImage(url: string | null | undefined): Promise<HTMLImageElement | null> {
  if (!isSafePhotoUrl(url) || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const image = new Image();
    if (/^https:\/\//i.test(url)) {
      image.crossOrigin = 'anonymous';
    }

    let settled = false;
    const finish = (result: HTMLImageElement | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      image.onload = null;
      image.onerror = null;
      resolve(result);
    };

    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        finish(image);
      } else {
        finish(null);
      }
    };
    image.onerror = () => finish(null);

    try {
      image.src = url;
    } catch {
      finish(null);
    }
  });
}

function computeSkinBalanceTint(
  ctx: CanvasRenderingContext2D,
  size: number,
  targetSkinToneHex: string,
): { r: number; g: number; b: number; strength: number } | null {
  if (typeof ctx.getImageData !== 'function') {
    return null;
  }

  try {
    const sampleSize = Math.max(16, Math.floor(size * 0.24));
    const sx = Math.floor((size - sampleSize) * 0.5);
    const sy = Math.floor(size * 0.44);
    const data = ctx.getImageData(sx, sy, sampleSize, sampleSize).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 180) {
        continue;
      }
      rSum += data[i];
      gSum += data[i + 1];
      bSum += data[i + 2];
      count += 1;
    }

    if (count < 16) {
      return null;
    }

    const avgR = rSum / count;
    const avgG = gSum / count;
    const avgB = bSum / count;
    const target = parseHexToRgb(targetSkinToneHex);

    const diffMagnitude =
      Math.hypot(target.r - avgR, target.g - avgG, target.b - avgB) / 441.67;
    const strength = clamp(diffMagnitude * 0.65, 0.08, 0.34);

    return {
      r: target.r,
      g: target.g,
      b: target.b,
      strength,
    };
  } catch {
    // tainted canvas 등 보안 예외 시 컬러 밸런싱 생략
    return null;
  }
}

function drawAutoFittedImage(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  size: number,
  cropRect: PhotoCropRect | null,
  offsetX: number,
  offsetY: number,
  scale: number,
): void {
  const imgW = image.naturalWidth || image.width || size;
  const imgH = image.naturalHeight || image.height || size;

  if (cropRect && cropRect.sw > 0 && cropRect.sh > 0) {
    const srcX = clamp(cropRect.sx * imgW, 0, Math.max(0, imgW - 1));
    const srcY = clamp(cropRect.sy * imgH, 0, Math.max(0, imgH - 1));
    const srcW = clamp(cropRect.sw * imgW, 1, imgW - srcX);
    const srcH = clamp(cropRect.sh * imgH, 1, imgH - srcY);
    const aspect = srcW / Math.max(1, srcH);

    let drawW = size * scale;
    let drawH = size * scale;
    if (aspect >= 1) {
      drawW = drawH * aspect;
    } else {
      drawH = drawW / Math.max(0.01, aspect);
    }

    const dx = (size - drawW) * 0.5 + offsetX * size * 0.4;
    const dy = (size - drawH) * 0.5 + offsetY * size * 0.4;
    ctx.drawImage(image, srcX, srcY, srcW, srcH, dx, dy, drawW, drawH);
    return;
  }

  const aspect = imgW / Math.max(1, imgH);
  let drawW = size * scale;
  let drawH = size * scale;
  if (aspect >= 1) {
    drawW = drawH * aspect;
  } else {
    drawH = drawW / Math.max(0.01, aspect);
  }

  const dx = (size - drawW) * 0.5 + offsetX * size * 0.4;
  const dy = (size - drawH) * 0.5 + offsetY * size * 0.4;
  ctx.drawImage(image, dx, dy, drawW, drawH);
}

/**
 * 정면 사진을 face_mesh UV(눈 v≈0.42, 입 v≈0.72)에 맞춘
 * 자동 얼굴 크기 맞춤 + 페더링 타원 마스크 + 피부톤 자동 컬러 밸런싱 오프스크린 캔버스로 합성한다.
 */
export function buildFrontFacePhotoCanvas(
  image: HTMLImageElement | null,
  targetSkinToneHex: string,
  adjustments?: Partial<PhotoProjectionAdjustments>,
  size = DEFAULT_TEXTURE_SIZE,
): HTMLCanvasElement | null {
  if (!image) {
    return null;
  }

  const safeSize = Math.max(64, Math.floor(size));
  const surface = createCanvas2D(safeSize);
  if (!surface) {
    return null;
  }

  const adj = normalizeAdjustments(adjustments);
  const { canvas, ctx } = surface;
  const cropRect = adj.autoFit ? analyzePhotoAutoFit(image, 'front').cropRect : null;

  ctx.save();
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, safeSize, safeSize);
  }

  // 1. 정면 사진 자동 크기 맞춤 배치 (오프셋/스케일 미세 보정 추가 적용)
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = adj.blendStrength;
  drawAutoFittedImage(ctx, image, safeSize, cropRect, adj.offsetX, adj.offsetY, adj.scale);

  // 2. 피부톤 자동 컬러 밸런싱 (targetSkinToneHex에 부드럽게 톤 정합)
  if (adj.matchSkinTone) {
    const balance = computeSkinBalanceTint(ctx, safeSize, targetSkinToneHex);
    if (balance) {
      ctx.globalCompositeOperation = 'soft-light';
      ctx.globalAlpha = balance.strength;
      ctx.fillStyle = `rgb(${balance.r}, ${balance.g}, ${balance.b})`;
      ctx.fillRect(0, 0, safeSize, safeSize);
    }
  }

  // 3. 경계 페더링 타원 마스크로 얼굴 UV 중심부만 매끄럽게 추출
  ctx.globalCompositeOperation = 'destination-in';
  ctx.globalAlpha = 1;
  ctx.translate(safeSize * 0.5, safeSize * 0.5);
  ctx.scale(0.84, 1.0);
  const maskRadius = safeSize * 0.49;
  const maskGrad = ctx.createRadialGradient(
    0,
    0,
    maskRadius * 0.56,
    0,
    0,
    maskRadius,
  );
  maskGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  maskGrad.addColorStop(0.76, 'rgba(255, 255, 255, 0.94)');
  maskGrad.addColorStop(0.92, 'rgba(255, 255, 255, 0.36)');
  maskGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = maskGrad;
  ctx.beginPath();
  ctx.arc(0, 0, maskRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  return canvas;
}

/**
 * 측면/뒷면 사진으로 head_back_mesh용 합성 CanvasTexture를 생성한다.
 * glTF UV 규약(SRGBColorSpace, flipY = false) 및 externalTexture 보호 플래그를 설정한다.
 */
export function buildHeadBackTexture(
  sideImage: HTMLImageElement | null,
  backImage: HTMLImageElement | null,
  baseSkinToneHex: string,
  adjustments?: Partial<PhotoProjectionAdjustments>,
  size = DEFAULT_TEXTURE_SIZE,
): THREE.CanvasTexture | null {
  if (!sideImage && !backImage) {
    return null;
  }

  const safeSize = Math.max(64, Math.floor(size));
  const surface = createCanvas2D(safeSize);
  if (!surface) {
    return null;
  }

  const adj = normalizeAdjustments(adjustments);
  const { canvas, ctx } = surface;
  const safeBaseHex = HEX_COLOR_PATTERN.test(baseSkinToneHex)
    ? baseSkinToneHex
    : '#E8C3A9';

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = safeBaseHex;
  ctx.fillRect(0, 0, safeSize, safeSize);

  // 측면 사진: 자동 두상 크롭 + 좌·우 측두부 대칭 배치 + 소프트 페더링
  if (sideImage) {
    const sideCrop = adj.autoFit ? analyzePhotoAutoFit(sideImage, 'side').cropRect : null;
    const sImgW = sideImage.naturalWidth || sideImage.width || safeSize;
    const sImgH = sideImage.naturalHeight || sideImage.height || safeSize;
    const srcX = sideCrop ? clamp(sideCrop.sx * sImgW, 0, Math.max(0, sImgW - 1)) : 0;
    const srcY = sideCrop ? clamp(sideCrop.sy * sImgH, 0, Math.max(0, sImgH - 1)) : 0;
    const srcW = sideCrop ? clamp(sideCrop.sw * sImgW, 1, sImgW - srcX) : sImgW;
    const srcH = sideCrop ? clamp(sideCrop.sh * sImgH, 1, sImgH - srcY) : sImgH;

    const drawSideHalf = (mirror: boolean, xStart: number): void => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(xStart, 0, safeSize * 0.5, safeSize);
      ctx.clip();

      if (mirror) {
        ctx.translate(safeSize, 0);
        ctx.scale(-1, 1);
      }
      ctx.globalAlpha = clamp01(adj.blendStrength * 0.92);
      const halfW = safeSize * 0.55;
      const drawH = safeSize * adj.scale;
      const drawW = halfW * adj.scale;
      const dy = (safeSize - drawH) * 0.5 + adj.offsetY * safeSize * 0.25;
      const drawX = mirror ? -(drawW - halfW) * 0.5 : xStart - (drawW - halfW) * 0.5;
      ctx.drawImage(sideImage, srcX, srcY, srcW, srcH, drawX, dy, drawW, drawH);
      ctx.restore();
    };

    drawSideHalf(false, 0);
    drawSideHalf(true, safeSize * 0.5);
  }

  // 뒷면 사진: 자동 두상 크롭 + 후두부 중앙 영역 오버레이
  if (backImage) {
    const backCrop = adj.autoFit ? analyzePhotoAutoFit(backImage, 'back').cropRect : null;
    ctx.save();
    ctx.globalAlpha = adj.blendStrength;
    drawAutoFittedImage(ctx, backImage, safeSize, backCrop, 0, adj.offsetY * 0.5, adj.scale);
    ctx.restore();
  }

  // 상·하단 경계를 부드럽게 톤 다운하여 목/정수리 연결 이음새 완화
  const topFade = ctx.createRadialGradient(
    safeSize * 0.5,
    safeSize * 0.5,
    safeSize * 0.28,
    safeSize * 0.5,
    safeSize * 0.5,
    safeSize * 0.62,
  );
  topFade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  topFade.addColorStop(1, 'rgba(20, 14, 12, 0.22)');
  ctx.fillStyle = topFade;
  ctx.fillRect(0, 0, safeSize, safeSize);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  texture.userData = {
    ...texture.userData,
    externalTexture: true,
  };
  return texture;
}

function hash2D(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * 절차적 미세 피부결·모공 bumpMap 및 roughnessMap을 생성한다.
 * externalTexture=true 플래그가 부여되어 disposeObject3D()가 중복 해제하지 않도록 보호된다.
 */
export function createProceduralSkinMaps(
  size = DEFAULT_SKIN_MAP_SIZE,
): ProceduralSkinMaps {
  const safeSize = Math.max(64, Math.min(512, Math.floor(size)));
  const bumpSurface = createCanvas2D(safeSize);
  const roughSurface = createCanvas2D(safeSize);

  if (
    !bumpSurface ||
    !roughSurface ||
    typeof bumpSurface.ctx.createImageData !== 'function' ||
    typeof roughSurface.ctx.createImageData !== 'function'
  ) {
    return {
      bumpMap: null,
      roughnessMap: null,
      dispose: () => {
        // jsdom/headless 환경 no-op
      },
    };
  }

  const bumpImg = bumpSurface.ctx.createImageData(safeSize, safeSize);
  const roughImg = roughSurface.ctx.createImageData(safeSize, safeSize);

  for (let y = 0; y < safeSize; y += 1) {
    const ny = (y / safeSize) * Math.PI * 2;
    for (let x = 0; x < safeSize; x += 1) {
      const nx = (x / safeSize) * Math.PI * 2;

      // 저주파 피부톤 미세 변화 + 중주파 피부결 + 고주파 모공 도트
      const macro =
        Math.sin(nx * 2 + Math.cos(ny * 2)) * 0.18 +
        Math.cos(ny * 3 - Math.sin(nx)) * 0.12;
      const micro = hash2D(x, y) * 0.45 + hash2D(Math.floor(x * 0.5), Math.floor(y * 0.5)) * 0.35;
      const poreCell = hash2D(Math.floor(x / 3), Math.floor(y / 3));
      const pore = poreCell > 0.86 ? -0.35 * ((poreCell - 0.86) / 0.14) : 0;

      const bumpValue = clamp01(0.5 + macro * 0.25 + (micro - 0.4) * 0.5 + pore);
      const bumpByte = Math.round(bumpValue * 255);

      // roughness 대역: 0.44 ~ 0.68 (자연스러운 미세 유분감과 매트한 모공 균형)
      const roughValue = clamp(0.56 - pore * 0.18 + (micro - 0.4) * 0.14 + macro * 0.08, 0.44, 0.68);
      const roughByte = Math.round(roughValue * 255);

      const idx = (y * safeSize + x) * 4;
      bumpImg.data[idx] = bumpByte;
      bumpImg.data[idx + 1] = bumpByte;
      bumpImg.data[idx + 2] = bumpByte;
      bumpImg.data[idx + 3] = 255;

      roughImg.data[idx] = roughByte;
      roughImg.data[idx + 1] = roughByte;
      roughImg.data[idx + 2] = roughByte;
      roughImg.data[idx + 3] = 255;
    }
  }

  bumpSurface.ctx.putImageData(bumpImg, 0, 0);
  roughSurface.ctx.putImageData(roughImg, 0, 0);

  const bumpMap = new THREE.CanvasTexture(bumpSurface.canvas);
  bumpMap.colorSpace = THREE.NoColorSpace;
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(6, 6);
  bumpMap.needsUpdate = true;
  bumpMap.userData = {
    ...bumpMap.userData,
    externalTexture: true,
  };

  const roughnessMap = new THREE.CanvasTexture(roughSurface.canvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(6, 6);
  roughnessMap.needsUpdate = true;
  roughnessMap.userData = {
    ...roughnessMap.userData,
    externalTexture: true,
  };

  let disposed = false;
  return {
    bumpMap,
    roughnessMap,
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}
