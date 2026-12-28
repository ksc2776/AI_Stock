import * as THREE from 'three';
import type { MakeupState } from '@contracts/catalog_types';

const DEFAULT_CANVAS_SIZE = 512;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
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

/**
 * 오프스크린 2D Canvas(512x512)에 피부 톤 + 파운데이션 + 블러셔 + 아이섀도우 + 립(글로스 하이라이트)을
 * 실시간 합성하여 glTF UV 규약(SRGBColorSpace, flipY = false)에 맞는 CanvasTexture를 제공한다.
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
   * 피부 톤과 4종 메이크업 레이어를 합성하고 CanvasTexture를 갱신한다.
   */
  public update(
    skinToneHex: string,
    makeup: MakeupState,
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

    // 2. 파운데이션 레이어 (부드러운 얼굴 중앙부 커버)
    this.drawFoundation(ctx, s, makeup.foundation.colorHex, makeup.foundation.opacity);

    // 3. 아이섀도우 레이어 (양쪽 상안검)
    this.drawEyeshadow(ctx, s, makeup.eyeshadow.colorHex, makeup.eyeshadow.opacity);

    // 4. 블러셔 레이어 (양쪽 볼 소프트 그라디언트)
    this.drawBlush(ctx, s, makeup.blush.colorHex, makeup.blush.opacity);

    // 5. 립 + 광택 하이라이트 레이어
    this.drawLips(ctx, s, makeup.lip.colorHex, lipOpacity, lipGloss);

    ctx.restore();

    this.lastRenderKey = renderKey;
    this.redrawCount += 1;
    this.texture.needsUpdate = true;
    return this.texture;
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
  ): void {
    const alpha = clamp01(opacity);
    if (alpha <= 0) {
      return;
    }

    const eyes = [
      { cx: s * 0.36, cy: s * 0.36 },
      { cx: s * 0.64, cy: s * 0.36 },
    ];

    for (const eye of eyes) {
      ctx.save();
      ctx.translate(eye.cx, eye.cy);
      ctx.scale(1.5, 0.72);
      const radius = s * 0.075;
      const grad = ctx.createRadialGradient(0, 0, radius * 0.1, 0, 0, radius);
      grad.addColorStop(0, toRgbaString(colorHex, alpha * 0.92));
      grad.addColorStop(0.6, toRgbaString(colorHex, alpha * 0.52));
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
  ): void {
    const alpha = clamp01(opacity);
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
      grad.addColorStop(0, toRgbaString(colorHex, alpha * 0.78));
      grad.addColorStop(0.55, toRgbaString(colorHex, alpha * 0.35));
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
  ): void {
    if (opacity <= 0) {
      return;
    }

    const cx = s * 0.5;
    const cy = s * 0.73;
    const halfW = s * 0.105;
    const upperH = s * 0.032;
    const lowerH = s * 0.042;

    // 윗입술 + 아랫입술 실루엣
    ctx.save();
    ctx.fillStyle = toRgbaString(colorHex, opacity * 0.95);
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
    ctx.strokeStyle = toRgbaString(colorHex, Math.min(1, opacity * 0.6));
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
