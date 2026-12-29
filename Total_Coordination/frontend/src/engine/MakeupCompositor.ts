import * as THREE from 'three';
import type { MakeupState } from '@contracts/catalog_types';

const DEFAULT_CANVAS_SIZE = 512;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

const canvasIdentityMap = new WeakMap<HTMLCanvasElement, number>();
let nextCanvasIdentity = 1;

function getCanvasIdentity(canvas: HTMLCanvasElement | null | undefined): string {
  if (!canvas) {
    return 'none';
  }
  let id = canvasIdentityMap.get(canvas);
  if (!id) {
    id = nextCanvasIdentity;
    nextCanvasIdentity += 1;
    canvasIdentityMap.set(canvas, id);
  }
  return String(id);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } {
  const safeHex = HEX_COLOR_PATTERN.test(hex) ? hex : '#E8C3A9';
  const r = Number.parseInt(safeHex.slice(1, 3), 16);
  const g = Number.parseInt(safeHex.slice(3, 5), 16);
  const b = Number.parseInt(safeHex.slice(5, 7), 16);
  return { r, g, b };
}

function toRgbaString(hex: string, alpha: number): string {
  const { r, g, b } = parseHexToRgb(hex);
  const a = clamp01(alpha);
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(4)})`;
}

function shiftRgbRgba(
  hex: string,
  rDelta: number,
  gDelta: number,
  bDelta: number,
  alpha: number,
): string {
  const { r, g, b } = parseHexToRgb(hex);
  return `rgba(${clampByte(r + rDelta)}, ${clampByte(g + gDelta)}, ${clampByte(b + bDelta)}, ${clamp01(alpha).toFixed(4)})`;
}

/**
 * 오프스크린 2D Canvas(512x512)에 피부 톤 + 해부학적 입체 명암(또는 정면 사진 베이스) +
 * 파운데이션 + 블러셔 + 아이섀도우 + 립(글로스 하이라이트)을 실시간 합성하여
 * glTF UV 규약(SRGBColorSpace, flipY = false)에 맞는 CanvasTexture를 제공한다.
 */
export class MakeupCompositor {
  private readonly size: number;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private texture: THREE.CanvasTexture | null = null;
  private lipGlossFactor = 0;
  private lastRenderKey: string | null = null;
  private redrawCount = 0;
  private disposed = false;

  constructor(size = DEFAULT_CANVAS_SIZE) {
    this.size = Math.max(64, Math.floor(size));
    this.initCanvas();
  }

  private initCanvas(): void {
    if (typeof document === 'undefined') {
      return;
    }

    try {
      const canvas = document.createElement('canvas');
      canvas.width = this.size;
      canvas.height = this.size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }

      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.userData = {
        ...texture.userData,
        externalTexture: true,
      };

      this.canvas = canvas;
      this.ctx = ctx;
      this.texture = texture;
    } catch {
      // jsdom/headless 등 2D 컨텍스트 미지원 환경에서는 안전하게 null 유지
      this.canvas = null;
      this.ctx = null;
      this.texture = null;
    }
  }

  /**
   * 피부 톤, 선택적 정면 사진 베이스 캔버스, 4종 메이크업 레이어를 합성하고 CanvasTexture를 갱신한다.
   * 기존 `update(skinToneHex, makeup)` 호출 시그니처와 100% 하위 호환된다.
   */
  public update(
    skinToneHex: string,
    makeup: MakeupState,
    photoBaseCanvas?: HTMLCanvasElement | null,
    photoVersion = 0,
  ): THREE.CanvasTexture | null {
    const lipOpacity = clamp01(makeup.lip.opacity);
    const lipGloss = clamp01(makeup.lip.gloss);
    this.lipGlossFactor = clamp01(lipGloss * lipOpacity);

    if (this.disposed || !this.ctx || !this.texture) {
      return null;
    }

    const safeSkinHex = HEX_COLOR_PATTERN.test(skinToneHex)
      ? skinToneHex
      : '#E8C3A9';
    const hasPhoto = Boolean(photoBaseCanvas && typeof this.ctx.drawImage === 'function');

    const renderKey = [
      safeSkinHex.toUpperCase(),
      makeup.foundation.colorHex.toUpperCase(),
      clamp01(makeup.foundation.opacity).toFixed(4),
      makeup.eyeshadow.colorHex.toUpperCase(),
      clamp01(makeup.eyeshadow.opacity).toFixed(4),
      makeup.blush.colorHex.toUpperCase(),
      clamp01(makeup.blush.opacity).toFixed(4),
      makeup.lip.colorHex.toUpperCase(),
      lipOpacity.toFixed(4),
      lipGloss.toFixed(4),
      hasPhoto ? getCanvasIdentity(photoBaseCanvas) : 'no-photo',
      String(photoVersion),
    ].join('|');

    if (this.lastRenderKey === renderKey) {
      return this.texture;
    }

    const ctx = this.ctx;
    const s = this.size;

    // 1. 베이스 피부 톤 채우기
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = safeSkinHex;
    ctx.fillRect(0, 0, s, s);

    // 2. 사진 미등록 시에도 마네킹 느낌을 없애는 사실적 해부학 입체 명암
    this.drawAnatomicalBaseShading(ctx, s, safeSkinHex, hasPhoto);

    // 3. 정면 사진 베이스 레이어 (타원 페더링된 오프스크린 캔버스)
    if (hasPhoto && photoBaseCanvas) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(photoBaseCanvas, 0, 0, s, s);
      ctx.restore();
    }

    // 4. 파운데이션 레이어 (사진이 있을 때는 강도를 부드럽게 완화해 이목구비 보존)
    const foundationOpacity = hasPhoto
      ? makeup.foundation.opacity * 0.34
      : makeup.foundation.opacity;
    this.drawFoundation(ctx, s, makeup.foundation.colorHex, foundationOpacity);

    // 5. 아이섀도우 레이어 (양쪽 상안검)
    this.drawEyeshadow(ctx, s, makeup.eyeshadow.colorHex, makeup.eyeshadow.opacity, hasPhoto);

    // 6. 블러셔 레이어 (양쪽 볼 소프트 그라디언트)
    this.drawBlush(ctx, s, makeup.blush.colorHex, makeup.blush.opacity, hasPhoto);

    // 7. 립 + 광택 하이라이트 레이어
    this.drawLips(ctx, s, makeup.lip.colorHex, lipOpacity, lipGloss, hasPhoto);

    ctx.restore();

    this.lastRenderKey = renderKey;
    this.redrawCount += 1;
    this.texture.needsUpdate = true;
    return this.texture;
  }

  /**
   * 이마·콧대 하이라이트, 안와·코 옆·광대·턱선 쉐이딩, 인중 및 자연스러운 기본 입술 혈색을 합성한다.
   */
  private drawAnatomicalBaseShading(
    ctx: CanvasRenderingContext2D,
    s: number,
    skinHex: string,
    hasPhoto: boolean,
  ): void {
    const shadeScale = hasPhoto ? 0.45 : 1.0;

    // 얼굴 외곽 턱선·관자놀이 쉐이딩 (자연스러운 입체 비네팅)
    const outerShade = ctx.createRadialGradient(
      s * 0.5,
      s * 0.49,
      s * 0.2,
      s * 0.5,
      s * 0.5,
      s * 0.54,
    );
    outerShade.addColorStop(0, shiftRgbRgba(skinHex, 10, 6, 3, 0.0));
    outerShade.addColorStop(0.68, shiftRgbRgba(skinHex, -24, -28, -26, 0.16 * shadeScale));
    outerShade.addColorStop(1, shiftRgbRgba(skinHex, -52, -56, -50, 0.36 * shadeScale));
    ctx.fillStyle = outerShade;
    ctx.fillRect(0, 0, s, s);

    // 이마 중앙 & T존 은은한 하이라이트
    const foreheadGlow = ctx.createRadialGradient(
      s * 0.5,
      s * 0.27,
      s * 0.02,
      s * 0.5,
      s * 0.29,
      s * 0.19,
    );
    foreheadGlow.addColorStop(0, shiftRgbRgba(skinHex, 26, 22, 18, 0.24 * shadeScale));
    foreheadGlow.addColorStop(1, shiftRgbRgba(skinHex, 26, 22, 18, 0));
    ctx.fillStyle = foreheadGlow;
    ctx.fillRect(0, 0, s, s);

    // 양쪽 안와(눈구멍) 미세 음영
    const eyeSockets = [
      { cx: s * 0.365, cy: s * 0.415 },
      { cx: s * 0.635, cy: s * 0.415 },
    ];
    for (const socket of eyeSockets) {
      ctx.save();
      ctx.translate(socket.cx, socket.cy);
      ctx.scale(1.35, 0.78);
      const radius = s * 0.088;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.12, 0, 0, radius);
      grad.addColorStop(0, shiftRgbRgba(skinHex, -42, -46, -42, 0.24 * shadeScale));
      grad.addColorStop(0.6, shiftRgbRgba(skinHex, -26, -30, -28, 0.12 * shadeScale));
      grad.addColorStop(1, shiftRgbRgba(skinHex, -26, -30, -28, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 콧대 중앙 하이라이트 및 양옆 노즈 쉐딩
    const noseBridge = ctx.createRadialGradient(
      s * 0.5,
      s * 0.51,
      s * 0.008,
      s * 0.5,
      s * 0.51,
      s * 0.082,
    );
    noseBridge.addColorStop(0, shiftRgbRgba(skinHex, 30, 26, 22, 0.3 * shadeScale));
    noseBridge.addColorStop(0.55, shiftRgbRgba(skinHex, 16, 12, 8, 0.12 * shadeScale));
    noseBridge.addColorStop(1, shiftRgbRgba(skinHex, 16, 12, 8, 0));
    ctx.save();
    ctx.translate(s * 0.5, s * 0.5);
    ctx.scale(0.45, 1.5);
    ctx.fillStyle = noseBridge;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.082, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const noseSides = [s * 0.458, s * 0.542];
    for (const sideX of noseSides) {
      ctx.save();
      ctx.translate(sideX, s * 0.53);
      ctx.scale(0.42, 1.35);
      const radius = s * 0.056;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.1, 0, 0, radius);
      grad.addColorStop(0, shiftRgbRgba(skinHex, -38, -42, -38, 0.22 * shadeScale));
      grad.addColorStop(1, shiftRgbRgba(skinHex, -38, -42, -38, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 코끝 하단 미세 음영 & 콧볼
    ctx.save();
    ctx.translate(s * 0.5, s * 0.615);
    ctx.scale(1.5, 0.55);
    const nostrilGrad = ctx.createRadialGradient(0, 0, s * 0.005, 0, 0, s * 0.042);
    nostrilGrad.addColorStop(0, shiftRgbRgba(skinHex, -46, -50, -45, 0.22 * shadeScale));
    nostrilGrad.addColorStop(1, shiftRgbRgba(skinHex, -46, -50, -45, 0));
    ctx.fillStyle = nostrilGrad;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.042, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 볼/광대 자연 혈색 & 컨투어링
    const cheekContours = [
      { cx: s * 0.26, cy: s * 0.64 },
      { cx: s * 0.74, cy: s * 0.64 },
    ];
    for (const contour of cheekContours) {
      ctx.save();
      ctx.translate(contour.cx, contour.cy);
      ctx.scale(0.95, 1.35);
      const radius = s * 0.14;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.15, 0, 0, radius);
      grad.addColorStop(0, shiftRgbRgba(skinHex, -34, -38, -34, 0.18 * shadeScale));
      grad.addColorStop(1, shiftRgbRgba(skinHex, -34, -38, -34, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 턱끝 하이라이트 + 자연스러운 입술 기본 혈색(사진 미등록 시)
    ctx.save();
    const chinGlow = ctx.createRadialGradient(
      s * 0.5,
      s * 0.85,
      s * 0.01,
      s * 0.5,
      s * 0.85,
      s * 0.085,
    );
    chinGlow.addColorStop(0, shiftRgbRgba(skinHex, 20, 16, 12, 0.18 * shadeScale));
    chinGlow.addColorStop(1, shiftRgbRgba(skinHex, 20, 16, 12, 0));
    ctx.fillStyle = chinGlow;
    ctx.beginPath();
    ctx.arc(s * 0.5, s * 0.85, s * 0.085, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (!hasPhoto) {
      // 자연스러운 기본 입술 베이스 혈색 (립 메이크업 0일 때도 입술 윤곽 유지)
      const cx = s * 0.5;
      const cy = s * 0.725;
      const halfW = s * 0.098;
      const upperH = s * 0.028;
      const lowerH = s * 0.036;
      ctx.save();
      ctx.fillStyle = shiftRgbRgba(skinHex, -18, -56, -50, 0.42);
      ctx.beginPath();
      ctx.moveTo(cx - halfW, cy);
      ctx.bezierCurveTo(
        cx - halfW * 0.55,
        cy - upperH * 1.1,
        cx - halfW * 0.18,
        cy - upperH * 0.85,
        cx,
        cy - upperH * 0.35,
      );
      ctx.bezierCurveTo(
        cx + halfW * 0.18,
        cy - upperH * 0.85,
        cx + halfW * 0.55,
        cy - upperH * 1.1,
        cx + halfW,
        cy,
      );
      ctx.bezierCurveTo(
        cx + halfW * 0.6,
        cy + lowerH * 1.2,
        cx - halfW * 0.6,
        cy + lowerH * 1.2,
        cx - halfW,
        cy,
      );
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private drawFoundation(
    ctx: CanvasRenderingContext2D,
    s: number,
    colorHex: string,
    opacity: number,
  ): void {
    const alpha = clamp01(opacity);
    if (alpha <= 0) {
      return;
    }

    const grad = ctx.createRadialGradient(
      s * 0.5,
      s * 0.48,
      s * 0.08,
      s * 0.5,
      s * 0.5,
      s * 0.48,
    );
    grad.addColorStop(0, toRgbaString(colorHex, alpha));
    grad.addColorStop(0.75, toRgbaString(colorHex, alpha * 0.85));
    grad.addColorStop(1, toRgbaString(colorHex, alpha * 0.2));

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, s, s);
  }

  private drawEyeshadow(
    ctx: CanvasRenderingContext2D,
    s: number,
    colorHex: string,
    opacity: number,
    hasPhoto: boolean,
  ): void {
    const alpha = clamp01(opacity) * (hasPhoto ? 0.65 : 1.0);
    if (alpha <= 0) {
      return;
    }

    const eyes = [
      { cx: s * 0.365, cy: s * 0.378 },
      { cx: s * 0.635, cy: s * 0.378 },
    ];

    for (const eye of eyes) {
      ctx.save();
      ctx.translate(eye.cx, eye.cy);
      ctx.scale(1.5, 0.72);
      const radius = s * 0.075;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.1, 0, 0, radius);
      grad.addColorStop(0, toRgbaString(colorHex, alpha * 0.88));
      grad.addColorStop(0.6, toRgbaString(colorHex, alpha * 0.48));
      grad.addColorStop(1, toRgbaString(colorHex, 0));

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawBlush(
    ctx: CanvasRenderingContext2D,
    s: number,
    colorHex: string,
    opacity: number,
    hasPhoto: boolean,
  ): void {
    const alpha = clamp01(opacity) * (hasPhoto ? 0.62 : 1.0);
    if (alpha <= 0) {
      return;
    }

    const cheeks = [
      { cx: s * 0.32, cy: s * 0.56 },
      { cx: s * 0.68, cy: s * 0.56 },
    ];

    for (const cheek of cheeks) {
      ctx.save();
      ctx.translate(cheek.cx, cheek.cy);
      ctx.scale(1.18, 0.9);
      const radius = s * 0.115;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.08, 0, 0, radius);
      grad.addColorStop(0, toRgbaString(colorHex, alpha * 0.72));
      grad.addColorStop(0.55, toRgbaString(colorHex, alpha * 0.32));
      grad.addColorStop(1, toRgbaString(colorHex, 0));

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawLips(
    ctx: CanvasRenderingContext2D,
    s: number,
    colorHex: string,
    opacity: number,
    gloss: number,
    hasPhoto: boolean,
  ): void {
    if (opacity <= 0) {
      return;
    }

    const cx = s * 0.5;
    const cy = s * 0.725;
    const halfW = s * 0.105;
    const upperH = s * 0.032;
    const lowerH = s * 0.042;
    const lipAlpha = hasPhoto ? opacity * 0.68 : opacity * 0.95;

    // 윗입술 + 아랫입술 실루엣
    ctx.save();
    ctx.fillStyle = toRgbaString(colorHex, lipAlpha);
    ctx.beginPath();
    ctx.moveTo(cx - halfW, cy);
    ctx.bezierCurveTo(
      cx - halfW * 0.55,
      cy - upperH * 1.15,
      cx - halfW * 0.18,
      cy - upperH * 0.9,
      cx,
      cy - upperH * 0.38,
    );
    ctx.bezierCurveTo(
      cx + halfW * 0.18,
      cy - upperH * 0.9,
      cx + halfW * 0.55,
      cy - upperH * 1.15,
      cx + halfW,
      cy,
    );
    ctx.bezierCurveTo(
      cx + halfW * 0.6,
      cy + lowerH * 1.25,
      cx - halfW * 0.6,
      cy + lowerH * 1.25,
      cx - halfW,
      cy,
    );
    ctx.closePath();
    ctx.fill();

    // 입술 중앙 음영 라인
    ctx.strokeStyle = toRgbaString(colorHex, Math.min(1, lipAlpha * 0.62));
    ctx.lineWidth = Math.max(1, s * 0.004);
    ctx.beginPath();
    ctx.moveTo(cx - halfW * 0.85, cy + s * 0.002);
    ctx.quadraticCurveTo(cx, cy + s * 0.008, cx + halfW * 0.85, cy + s * 0.002);
    ctx.stroke();

    // 립 글로스 광택 하이라이트
    if (gloss > 0) {
      const highlightAlpha = clamp01(gloss * opacity * 0.65);
      const glossGrad = ctx.createRadialGradient(
        cx,
        cy + lowerH * 0.32,
        s * 0.004,
        cx,
        cy + lowerH * 0.32,
        halfW * 0.58,
      );
      glossGrad.addColorStop(0, `rgba(255, 255, 255, ${highlightAlpha.toFixed(4)})`);
      glossGrad.addColorStop(
        0.55,
        `rgba(255, 245, 248, ${(highlightAlpha * 0.4).toFixed(4)})`,
      );
      glossGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');

      ctx.fillStyle = glossGrad;
      ctx.beginPath();
      ctx.ellipse(
        cx,
        cy + lowerH * 0.32,
        halfW * 0.58,
        lowerH * 0.34,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }

    ctx.restore();
  }

  public getCanvas(): HTMLCanvasElement | null {
    return this.disposed ? null : this.canvas;
  }

  public getTexture(): THREE.CanvasTexture | null {
    return this.disposed ? null : this.texture;
  }

  public getLipGlossFactor(): number {
    return this.lipGlossFactor;
  }

  public getRedrawCount(): number {
    return this.redrawCount;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.lastRenderKey = null;
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
    this.ctx = null;
    this.canvas = null;
  }
}
