import { type AgentAppearance } from '@world/shared';
import {
  getFolkSpriteRect,
  getSharedPixelAssets,
  type PixelAssetStore,
  type SpriteDirection,
} from './PixelAssetStore.js';

const ACCENT_TO_FOLK: Record<AgentAppearance['accentStyle'], number> = {
  none: 0,
  hood: 2,
  crown: 3,
  scarf: 5,
  feather: 7,
};

const DIRS: readonly SpriteDirection[] = ['down', 'left', 'up', 'right'];

/**
 * Crisp 2.5D Modern Pixel Resident Turntable for CreateAgentModal (ZERO React / ZERO WebGL!).
 * Renders the selected AI-Town resident walking in front of a cozy pixel sidewalk café & glowing streetlamp!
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
    this.walkPhase += dt * 5.4;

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

    // Cozy modern twilight pixel city diorama backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#132033');
    bg.addColorStop(0.6, '#1e3550');
    bg.addColorStop(1, '#1a2738');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const cx = Math.round(w * 0.5);
    const groundY = Math.round(h * 0.72);

    // Sidewalk & curb strip across bottom
    const imgPaver = this.assets.get('g_paver');
    for (let x = 0; x < w; x += 48) {
      if (imgPaver) {
        ctx.drawImage(imgPaver, x, groundY - 24, 48, 48);
        ctx.drawImage(imgPaver, x, groundY + 24, 48, 48);
      } else {
        ctx.fillStyle = '#d4cbb8';
        ctx.fillRect(x, groundY - 24, 48, 96);
      }
    }
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, groundY + 34, w, h - (groundY + 34));
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, groundY + 31, w, 3);

    // Cozy backdrop café & autumn maple tree behind the resident!
    const imgCafe = this.assets.get('s_cafe');
    if (imgCafe) {
      ctx.drawImage(imgCafe, cx - 140, groundY - 122, 180, 92);
    }
    const imgMaple = this.assets.get('t_maple_red');
    if (imgMaple) {
      ctx.drawImage(imgMaple, cx + 68, groundY - 102, 86, 70);
    }
    const imgLamp = this.assets.get('p_lamp');
    if (imgLamp) {
      ctx.drawImage(imgLamp, cx + 42, groundY - 96, 54, 90);
    }

    // Elliptical pixel shadow beneath resident
    ctx.fillStyle = 'rgba(15, 23, 42, 0.38)';
    ctx.beginPath();
    ctx.ellipse(cx, groundY + 12, 24, 9, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp 3.5x magnified AI-Town pixel resident!
    const sheet = this.assets.get('char_folk');
    const folkIdx = ACCENT_TO_FOLK[this.appearance.accentStyle] ?? 0;
    const dir = DIRS[this.dirIndex]!;
    const cycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
    const frame = cycle[Math.floor(this.walkPhase) % 4]!;
    const bob = -Math.abs(Math.sin(this.walkPhase * Math.PI * 0.5)) * 3.5;

    if (sheet) {
      const rect = getFolkSpriteRect(folkIdx, dir, frame);
      const size = 104;
      ctx.drawImage(
        sheet,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        Math.round(cx - size * 0.5),
        Math.round(groundY + 16 - size + bob),
        size,
        size,
      );
    }

    ctx.restore();
  }
}
