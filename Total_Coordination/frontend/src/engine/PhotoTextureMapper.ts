import * as THREE from 'three';

export type PhotoViewAngle = 'front' | 'side' | 'back';

export interface PhotoProjectionAdjustments {
  offsetX: number;
  offsetY: number;
  scale: number;
  blendStrength: number;
  matchSkinTone: boolean;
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
  };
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
  if (parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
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

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  size: number,
  offsetX: number,
  offsetY: number,
  scale: number,
): void {
  const imgW = image.naturalWidth || image.width || size;
  const imgH = image.naturalHeight || image.height || size;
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
 * 페더링 타원 마스크 + 피부톤 자동 컬러 밸런싱 오프스크린 캔버스로 합성한다.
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

  ctx.save();
  if (typeof ctx.clearRect === 'function') {
    ctx.clearRect(0, 0, safeSize, safeSize);
  }

  // 1. 정면 사진 cover 배치 (오프셋/스케일 적용)
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = adj.blendStrength;
  drawCoverImage(ctx, image, safeSize, adj.offsetX, adj.offsetY, adj.scale);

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

  // 측면 사진: 좌·우 측두부 영역에 대칭 배치 + 소프트 페더링
  if (sideImage) {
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
      ctx.drawImage(sideImage, drawX, dy, drawW, drawH);
      ctx.restore();
    };

    drawSideHalf(false, 0);
    drawSideHalf(true, safeSize * 0.5);
  }

  // 뒷면 사진: 후두부 중앙 영역에 오버레이 + 가장자리 그라디언트 블렌드
  if (backImage) {
    ctx.save();
    ctx.globalAlpha = adj.blendStrength;
    drawCoverImage(ctx, backImage, safeSize, 0, adj.offsetY * 0.5, adj.scale);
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
