import { type AgentAppearance } from '@world/shared';
import {
  getFolkSpriteRect,
  getSharedPixelAssets,
  type PixelAssetStore,
  type SpriteDirection,
} from './PixelAssetStore.js';

const ACCENT_TO_FOLK: Record<AgentAppearance['accentStyle'], number> = {
  none: 0, // Blue shirt tech resident
  hood: 2, // Sleek dark city resident
  crown: 3, // Silver-haired executive
  scarf: 5, // Pink-haired creative resident
  feather: 7, // Stylish modern jacket resident
};

const DIRS: readonly SpriteDirection[] = ['down', 'left', 'up', 'right'];

/**
 * Crisp 2.5D Pixel-Art Resident Turntable for CreateAgentModal (ZERO React / ZERO WebGL!).
 * Renders the selected AI-Town pixel resident at 4x integer magnification walking on a mini
 * modern city sidewalk plaza tile; drag left/right to rotate through all 4 pixel directions!
 */
export class PreviewStage {
  private readonly container: HTMLElement;
  private readonly assets: PixelAssetStore;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;

  private appearance: AgentAppearance;
  private dirIndex = 0;
  private walkPhase = 0;
  private autoRotateTimer = 0;
  private dragging = false;
  private dragAccumX = 0;
  private lastPointerX = 0;
  private rafId: number | null = null;
  private lastMs = 0;
  private disposed = false;

  constructor(container: HTMLElement, initialAppearance: AgentAppearance) {
    this.container = container;
    this.appearance = { ...initialAppearance };
    this.assets = getSharedPixelAssets();

    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.imageRendering = 'pixelated';
    this.canvas.style.cursor = 'grab';
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.syncSize();
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);

    this.lastMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.animate);
  }

  applyAppearance(appearance: AgentAppearance): void {
    this.appearance = { ...appearance };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    if (this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
  }

  private syncSize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.lastPointerX = e.clientX;
    this.dragAccumX = 0;
    this.canvas.style.cursor = 'grabbing';
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragAccumX += e.clientX - this.lastPointerX;
    this.lastPointerX = e.clientX;
    if (Math.abs(this.dragAccumX) >= 36) {
      const step = this.dragAccumX > 0 ? 1 : -1;
      this.dirIndex = (this.dirIndex + step + 4) % 4;
      this.dragAccumX = 0;
      this.autoRotateTimer = 0;
    }
  };

  private readonly onPointerUp = (): void => {
    this.dragging = false;
    this.canvas.style.cursor = 'grab';
  };

  private readonly animate = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.animate);

    const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;
    this.walkPhase += dt * 5.2;

    if (!this.dragging) {
      this.autoRotateTimer += dt;
      if (this.autoRotateTimer >= 2.6) {
        this.autoRotateTimer = 0;
        this.dirIndex = (this.dirIndex + 1) % 4;
      }
    }

    this.draw();
  };

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);

    // Cozy modern twilight pixel city backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#132033');
    bg.addColorStop(1, '#1e324a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const cx = Math.round(w * 0.5);
    const cy = Math.round(h * 0.66);

    // Mini isometric pixel city sidewalk tile plinth!
    const tileW = 144;
    const tileH = 72;
    const imgPave = this.assets.get('t_pavement');
    if (imgPave) {
      ctx.drawImage(
        imgPave,
        Math.round(cx - tileW * 0.5),
        Math.round(cy - tileH * 0.5),
        tileW,
        tileH,
      );
    } else {
      ctx.beginPath();
      ctx.moveTo(cx, cy - 36);
      ctx.lineTo(cx + 72, cy);
      ctx.lineTo(cx, cy + 36);
      ctx.lineTo(cx - 72, cy);
      ctx.closePath();
      ctx.fillStyle = '#c9c1b2';
      ctx.fill();
    }

    // Subtle colored outfit badge rim around sidewalk plinth
    ctx.strokeStyle = this.appearance.outfitColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 37);
    ctx.lineTo(cx + 74, cy);
    ctx.lineTo(cx, cy + 37);
    ctx.lineTo(cx - 74, cy);
    ctx.closePath();
    ctx.stroke();

    // Cute tiny pixel streetlamp beside plinth
    const lampX = cx + 52;
    const lampY = cy - 6;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(lampX - 2, lampY - 46, 4, 46);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(lampX - 6, lampY - 54, 12, 10);
    const glow = ctx.createRadialGradient(lampX, lampY - 48, 2, lampX, lampY - 48, 38);
    glow.addColorStop(0, 'rgba(253, 224, 71, 0.35)');
    glow.addColorStop(1, 'rgba(253, 224, 71, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(lampX, lampY - 48, 38, 0, Math.PI * 2);
    ctx.fill();

    // Elliptical pixel shadow beneath resident
    ctx.fillStyle = 'rgba(15, 23, 42, 0.38)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 4, 24, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Draw selected AI-Town pixel resident at razor-sharp 4x integer magnification (128x128)!
    const sheet = this.assets.get('char_folk');
    const folkIdx = ACCENT_TO_FOLK[this.appearance.accentStyle] ?? 0;
    const dir = DIRS[this.dirIndex]!;
    const cycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
    const frame = cycle[Math.floor(this.walkPhase) % 4]!;
    const bob = -Math.abs(Math.sin(this.walkPhase * Math.PI * 0.5)) * 4;

    if (sheet) {
      const rect = getFolkSpriteRect(folkIdx, dir, frame);
      const size = 112;
      ctx.drawImage(
        sheet,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        Math.round(cx - size * 0.5),
        Math.round(cy + 8 - size + bob),
        size,
        size,
      );
    }

    ctx.restore();
  }
}
