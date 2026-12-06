import {
  BOUNDARY_RADIUS,
  TILE_SIZE,
  WANTED_REPUTATION_THRESHOLD,
  WORLD_HALF_EXTENT,
  type BlueprintId,
  type CaravanEntity,
  type CombatEffect,
  type DayPhase,
  type PublicAgentSummary,
  type PublicLootBagSummary,
  type PublicStructureSummary,
  type ResourceNode,
  type SpeechBubble,
  type TerrainSummary,
  type TribeEntity,
  type WorldInitPayload,
  type WorldTickPayload,
  type WorldTimeState,
} from '@world/shared';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';
import {
  buildCityLayout,
  worldToGridFloat,
  type CityLayoutPlan,
  type UrbanTileKind,
} from './CityLayout.js';
import {
  getFolkSpriteRect,
  getSharedPixelAssets,
  hashAgentToFolkIndex,
  type PixelAssetKey,
  type PixelAssetStore,
  type SpriteDirection,
} from './PixelAssetStore.js';

export type CameraMode = 'fps' | 'spectate_tps' | 'spectate_fps' | 'overview';

export interface LookAtTarget {
  readonly entity: SelectedEntity;
  readonly distance: number;
}

export interface CameraTelemetry {
  readonly mode: CameraMode;
  readonly isFlying: boolean;
  readonly pointerLocked: boolean;
  readonly yawDeg: number;
  readonly altitude: number;
  readonly lookAt: LookAtTarget | null;
}

export interface WorldSceneCallbacks {
  onSelectEntity?: (entity: SelectedEntity | null) => void;
  onWebglFallback?: (reason: string) => void;
  onCameraTelemetry?: (telemetry: CameraTelemetry) => void;
  onFollowStopped?: () => void;
}

const TILE_W = 48;
const TILE_H = 24;
const HALF_W = TILE_W / 2;
const HALF_H = TILE_H / 2;
const ISO_ORIGIN_X = 64 * HALF_W + 64;
const ISO_ORIGIN_Y = 96;
const GROUND_CANVAS_W = 64 * TILE_W + 128;
const GROUND_CANVAS_H = 64 * TILE_H + 220;
const INTERP_DURATION_SEC = 0.52;

interface InterpolatedAgent {
  data: PublicAgentSummary;
  fromGx: number;
  fromGz: number;
  toGx: number;
  toGz: number;
  curGx: number;
  curGz: number;
  interpElapsed: number;
  isMoving: boolean;
  dir: SpriteDirection;
  walkPhase: number;
  folkIndex: number;
}

interface HitBox {
  entity: SelectedEntity;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
}

interface DrawItem {
  depth: number;
  draw: (ctx: CanvasRenderingContext2D) => void;
}

interface ActiveFx {
  id: string;
  kind: 'melee' | 'arrow';
  fromGx: number;
  fromGz: number;
  toGx: number;
  toGz: number;
  age: number;
  duration: number;
}

interface WeatherDrop {
  x: number;
  y: number;
  speed: number;
  size: number;
}

const STRUCTURE_VISUALS: Record<
  BlueprintId,
  {
    asset: PixelAssetKey;
    drawWidth: number;
    label?: string;
    labelColor?: string;
    alwaysShowLabel?: boolean;
    warmGlow?: boolean;
  }
> = {
  market_hall: {
    asset: 'b_market_hall',
    drawWidth: 114,
    label: '星城交易所',
    labelColor: '#fde047',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  bank: {
    asset: 'b_bank',
    drawWidth: 134,
    label: '中央银行',
    labelColor: '#93c5fd',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  treasury: {
    asset: 'b_treasury',
    drawWidth: 120,
    label: '金库大厦',
    labelColor: '#fbbf24',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  mint: {
    asset: 'b_mint',
    drawWidth: 96,
    label: '金融铸币局',
    labelColor: '#5eead4',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  watchtower: {
    asset: 'b_watchtower',
    drawWidth: 88,
    label: '治安塔',
    labelColor: '#cbd5e1',
    warmGlow: true,
  },
  shelter: {
    asset: 'b_shelter_1',
    drawWidth: 84,
    label: '现代公寓',
    labelColor: '#e2e8f0',
    warmGlow: true,
  },
  shop_stall: {
    asset: 'b_shop_cafe',
    drawWidth: 74,
    label: '街角咖啡馆',
    labelColor: '#fed7aa',
    warmGlow: true,
  },
  storage: {
    asset: 'b_storage',
    drawWidth: 76,
    label: '24H 便利店',
    labelColor: '#fca5a5',
    warmGlow: true,
  },
  workbench: {
    asset: 'b_workbench',
    drawWidth: 80,
    label: '创客工坊',
    labelColor: '#c4b5fd',
    warmGlow: true,
  },
  price_board: {
    asset: 'p_busshelter',
    drawWidth: 54,
    label: '公交行情站',
    labelColor: '#7dd3fc',
    warmGlow: true,
  },
  law_stele: {
    asset: 'p_statue',
    drawWidth: 42,
    label: '市政雕像',
    labelColor: '#e2e8f0',
  },
  boundary_stone: {
    asset: 'p_fountain',
    drawWidth: 64,
    label: '街区喷泉',
    labelColor: '#67e8f9',
  },
  campfire: {
    asset: 'p_park_table',
    drawWidth: 32,
    label: '街头暖炉座',
    labelColor: '#fdba74',
    warmGlow: true,
  },
  farm_plot: {
    asset: 'p_bush',
    drawWidth: 44,
    label: '社区生态园',
    labelColor: '#86efac',
  },
  wall: {
    asset: 'p_bench_s',
    drawWidth: 32,
  },
  gate: {
    asset: 'p_busshelter',
    drawWidth: 48,
  },
};

const SHELTER_ASSETS: readonly PixelAssetKey[] = [
  'b_shelter_1',
  'b_shelter_2',
  'b_shelter_3',
  'b_shelter_4',
  'b_shelter_5',
  'b_shelter_6',
  'b_shelter_7',
];

const SHOP_ASSETS: readonly PixelAssetKey[] = ['b_shop_cafe', 'b_shop_bar'];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function gridToIso(gx: number, gz: number): { ix: number; iy: number } {
  return {
    ix: ISO_ORIGIN_X + (gx - gz) * HALF_W,
    iy: ISO_ORIGIN_Y + (gx + gz) * HALF_H,
  };
}

function isoDeltaToDirection(dx: number, dz: number, fallback: SpriteDirection): SpriteDirection {
  if (Math.abs(dx) < 0.005 && Math.abs(dz) < 0.005) return fallback;
  // Screen velocity in 2:1 iso: sx ~ (dx - dz), sy ~ (dx + dz)
  const sx = dx - dz;
  const sy = dx + dz;
  if (Math.abs(sx) >= Math.abs(sy)) {
    return sx >= 0 ? 'right' : 'left';
  }
  return sy >= 0 ? 'down' : 'up';
}

function facingRadToDirection(facing: number): SpriteDirection {
  const dx = Math.sin(facing);
  const dz = Math.cos(facing);
  return isoDeltaToDirection(dx, dz, 'down');
}

function drawRoundedPixelBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  border: string,
): void {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const rw = Math.round(w);
  const rh = Math.round(h);
  // Crisp stepped pixel-art rectangle (1px clipped corners, zero blurry arcs!)
  ctx.fillStyle = border;
  ctx.fillRect(rx + 1, ry, rw - 2, rh);
  ctx.fillRect(rx, ry + 1, rw, rh - 2);
  ctx.fillStyle = fill;
  ctx.fillRect(rx + 2, ry + 2, rw - 4, rh - 4);
}

/**
 * 60fps 2.5D Isometric Pixel-Art Modern Metropolis Canvas Engine (`像素星城 · Agent Town`).
 * ZERO React imports, ZERO WebGL/GPU requirement, razor-sharp integer-snapped pixel art!
 */
export class WorldScene {
  private readonly container: HTMLElement;
  private readonly callbacks: WorldSceneCallbacks;
  private readonly assets: PixelAssetStore;

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubAssets: (() => void) | null = null;

  // Offscreen cached 64x64 isometric terrain + roads + crosswalks + sidewalks + canal walls
  private groundCache: HTMLCanvasElement | null = null;
  private groundCacheDirty = true;
  private cachedSnowMode = false;

  // Live world state mirrors
  private terrain: TerrainSummary | null = null;
  private cityLayout: CityLayoutPlan | null = null;
  private structureSig = '';
  private structures = new Map<string, PublicStructureSummary>();
  private resources = new Map<string, ResourceNode>();
  private agents = new Map<string, InterpolatedAgent>();
  private tribes = new Map<string, TribeEntity>();
  private caravans = new Map<string, CaravanEntity>();
  private lootBags = new Map<string, PublicLootBagSummary>();
  private activeSpeeches = new Map<string, SpeechBubble>();
  private combatEffects: ActiveFx[] = [];
  private seenFxIds = new Set<string>();

  private currentWorldTime: WorldTimeState = {
    tick: 0,
    day: 1,
    hour: 10,
    phase: 'day',
    weather: 'clear',
    ambientTemp: 20,
  };

  // Interactive selections & ownership
  private selectedEntity: SelectedEntity | null = null;
  private hoveredEntity: SelectedEntity | null = null;
  private ownedAgentIds = new Set<string>();
  private followAgentId: string | null = null;

  // Camera state in ISO world pixel space (center point + zoom)
  private camX = ISO_ORIGIN_X;
  private camY = ISO_ORIGIN_Y + 32 * TILE_H;
  private targetCamX = ISO_ORIGIN_X;
  private targetCamY = ISO_ORIGIN_Y + 32 * TILE_H;
  private zoom = 1.48;
  private targetZoom = 1.48;
  private cameraMode: CameraMode = 'fps';

  // Pointer & keyboard interaction
  private dragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerMoved = false;
  private readonly pressedKeys = new Set<string>();
  private lastHitBoxes: HitBox[] = [];

  // Ambient weather particles
  private readonly weatherDrops: WeatherDrop[] = [];
  private telemetryCooldown = 0;
  private lastTelemetrySig = '';
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: WorldSceneCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.assets = getSharedPixelAssets();

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'pixel-town-canvas';
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.imageRendering = 'pixelated';
    this.canvas.style.cursor = 'grab';
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    // Seed reusable weather particles
    for (let i = 0; i < 140; i += 1) {
      this.weatherDrops.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.14 + Math.random() * 0.18,
        size: i % 3 === 0 ? 3 : 2,
      });
    }

    this.unsubAssets = this.assets.onUpdate(() => {
      this.groundCacheDirty = true;
    });

    this.handleResize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('resize', this.handleResize);

    this.lastFrameMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.animate);
    this.emitTelemetry(true);
  }

  applyWorldInit(payload: WorldInitPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    this.terrain = payload.terrain;
    this.syncWorldCollections(state, true);
    this.rebuildCityLayout(true);
    this.centerOnDowntown(true);
    this.emitTelemetry(true);
  }

  applyWorldTick(payload: WorldTickPayload, state: WorldState): void {
    this.currentWorldTime = { ...payload.worldTime };
    this.syncWorldCollections(state, false);
    if (payload.combatEffects.length > 0) {
      this.ingestCombatEffects(payload.combatEffects);
    }
    this.rebuildCityLayout(false);
  }

  setSelectedEntity(entity: SelectedEntity | null): void {
    this.selectedEntity = entity;
  }

  setOwnedAgentIds(ids: Iterable<string>): void {
    this.ownedAgentIds = new Set(ids);
  }

  getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  setCameraMode(mode: CameraMode, targetAgentId?: string | null): void {
    if (targetAgentId !== undefined) {
      this.followAgentId = targetAgentId;
    }
    if ((mode === 'spectate_tps' || mode === 'spectate_fps') && !this.followAgentId) {
      this.cameraMode = 'fps';
    } else {
      this.cameraMode = mode;
    }

    if (this.cameraMode === 'overview') {
      this.followAgentId = null;
      this.targetZoom = 0.88;
      this.centerOnDowntown(false);
    } else if (this.cameraMode === 'fps') {
      this.followAgentId = null;
      this.targetZoom = 1.48;
    } else if (this.cameraMode === 'spectate_tps') {
      this.targetZoom = 1.85;
    } else if (this.cameraMode === 'spectate_fps') {
      this.targetZoom = 2.25;
    }
    this.emitTelemetry(true);
  }

  cycleCameraMode(): void {
    if (this.followAgentId) {
      if (this.cameraMode === 'spectate_tps') {
        this.setCameraMode('spectate_fps', this.followAgentId);
      } else {
        this.setCameraMode('fps', null);
        this.callbacks.onFollowStopped?.();
      }
      return;
    }
    this.setCameraMode(this.cameraMode === 'overview' ? 'fps' : 'overview');
  }

  /** Zoom In / Zoom Out helper (`toggleFlight` acts as crisp street-zoom toggle for hotkey [F]) */
  toggleFlight(): void {
    if (this.targetZoom < 1.3) {
      this.targetZoom = 1.65;
      this.cameraMode = this.followAgentId ? 'spectate_tps' : 'fps';
    } else {
      this.targetZoom = 0.9;
      this.followAgentId = null;
      this.cameraMode = 'overview';
      this.callbacks.onFollowStopped?.();
    }
    this.emitTelemetry(true);
  }

  zoomBy(delta: number): void {
    this.targetZoom = Math.max(0.62, Math.min(2.6, this.targetZoom + delta));
    if (!this.followAgentId) {
      this.cameraMode = this.targetZoom < 1.1 ? 'overview' : 'fps';
    }
    this.emitTelemetry(true);
  }

  requestPointerLock(): void {
    // Re-center gently on downtown street view in 2.5D pixel town mode
    this.zoomBy(0.28);
  }

  exitPointerLock(): void {
    // No pointer lock needed in 2.5D isometric town
  }

  setFollowAgent(agentId: string | null): void {
    this.followAgentId = agentId;
    if (agentId) {
      this.cameraMode = 'spectate_tps';
      this.targetZoom = Math.max(1.75, Math.min(2.2, this.targetZoom));
      const rec = this.agents.get(agentId);
      if (rec) {
        const { ix, iy } = gridToIso(rec.curGx, rec.curGz);
        this.targetCamX = ix;
        this.targetCamY = iy - 16;
      }
    } else if (this.cameraMode === 'spectate_tps' || this.cameraMode === 'spectate_fps') {
      this.cameraMode = 'fps';
    }
    this.emitTelemetry(true);
  }

  flyTo(x: number, z: number): void {
    this.followAgentId = null;
    this.cameraMode = 'fps';
    const gridSize = this.terrain?.gridSize ?? 64;
    const { gx, gz } = worldToGridFloat(x, z, gridSize);
    const { ix, iy } = gridToIso(gx, gz);
    this.targetCamX = ix;
    this.targetCamY = iy;
    this.targetZoom = Math.max(1.35, this.targetZoom);
    this.emitTelemetry(true);
  }

  resetCamera(): void {
    this.followAgentId = null;
    this.cameraMode = 'fps';
    this.targetZoom = 1.48;
    this.centerOnDowntown(false);
    this.emitTelemetry(true);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.unsubAssets?.();
    this.unsubAssets = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('resize', this.handleResize);

    if (this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
    this.groundCache = null;
    this.ctx = null;
  }

  private centerOnDowntown(snap: boolean): void {
    const gx = this.cityLayout?.hubGx ?? 32;
    const gz = this.cityLayout?.hubGz ?? 32;
    const { ix, iy } = gridToIso(gx, gz);
    this.targetCamX = ix;
    this.targetCamY = iy - 12;
    if (snap) {
      this.camX = this.targetCamX;
      this.camY = this.targetCamY;
      this.zoom = this.targetZoom;
    }
  }

  private syncWorldCollections(state: WorldState, snapAgents: boolean): void {
    const gridSize = this.terrain?.gridSize ?? 64;

    this.structures = new Map(state.structures);
    this.resources = new Map(state.resources);
    this.tribes = new Map(state.tribes);
    this.caravans = new Map(state.caravans);
    this.lootBags = new Map(state.lootBags);

    // Sync active speeches (latest per speaker)
    this.activeSpeeches.clear();
    for (const s of state.speeches) {
      const prev = this.activeSpeeches.get(s.agentId);
      if (!prev || s.tick >= prev.tick) {
        this.activeSpeeches.set(s.agentId, s);
      }
    }

    // Remove departed agents
    for (const id of this.agents.keys()) {
      if (!state.agents.has(id)) {
        this.agents.delete(id);
      }
    }

    // Update or create smoothly interpolated pixel agents
    for (const agent of state.agents.values()) {
      const { gx, gz } = worldToGridFloat(agent.x, agent.z, gridSize);
      const existing = this.agents.get(agent.id);
      if (!existing || snapAgents) {
        this.agents.set(agent.id, {
          data: agent,
          fromGx: gx,
          fromGz: gz,
          toGx: gx,
          toGz: gz,
          curGx: gx,
          curGz: gz,
          interpElapsed: INTERP_DURATION_SEC,
          isMoving: false,
          dir: facingRadToDirection(agent.facing),
          walkPhase: 0,
          folkIndex: hashAgentToFolkIndex(agent.id),
        });
      } else {
        const dx = gx - existing.curGx;
        const dz = gz - existing.curGz;
        const moved = Math.hypot(dx, dz) > 0.03;
        existing.fromGx = existing.curGx;
        existing.fromGz = existing.curGz;
        existing.toGx = gx;
        existing.toGz = gz;
        existing.interpElapsed = 0;
        existing.isMoving = moved;
        existing.dir = moved
          ? isoDeltaToDirection(dx, dz, existing.dir)
          : facingRadToDirection(agent.facing);
        existing.data = agent;
      }
    }
  }

  private ingestCombatEffects(effects: readonly CombatEffect[]): void {
    const gridSize = this.terrain?.gridSize ?? 64;
    for (const fx of effects) {
      if (this.seenFxIds.has(fx.id)) continue;
      this.seenFxIds.add(fx.id);
      if (this.seenFxIds.size > 300) {
        const first = this.seenFxIds.values().next().value;
        if (first !== undefined) this.seenFxIds.delete(first);
      }
      const from = worldToGridFloat(fx.fromX, fx.fromZ, gridSize);
      const to = worldToGridFloat(fx.toX, fx.toZ, gridSize);
      this.combatEffects.push({
        id: fx.id,
        kind: fx.kind,
        fromGx: from.gx,
        fromGz: from.gz,
        toGx: to.gx,
        toGz: to.gz,
        age: 0,
        duration: fx.kind === 'melee' ? 0.35 : 0.45,
      });
    }
  }

  private rebuildCityLayout(force: boolean): void {
    if (!this.terrain) return;
    const list = Array.from(this.structures.values());
    const sig = list.map((s) => `${s.id}:${s.blueprint}:${s.gx},${s.gz}`).join('|');
    if (!force && sig === this.structureSig && this.cityLayout) return;
    this.structureSig = sig;
    this.cityLayout = buildCityLayout(this.terrain, list);
    this.groundCacheDirty = true;
  }

  private bakeGroundCache(snowMode: boolean): void {
    const layout = this.cityLayout;
    if (!layout) return;

    if (!this.groundCache) {
      this.groundCache = document.createElement('canvas');
      this.groundCache.width = GROUND_CANVAS_W;
      this.groundCache.height = GROUND_CANVAS_H;
    }
    const gctx = this.groundCache.getContext('2d');
    if (!gctx) return;

    gctx.imageSmoothingEnabled = false;
    gctx.clearRect(0, 0, GROUND_CANVAS_W, GROUND_CANVAS_H);

    const imgGrass = this.assets.get('t_grass');
    const imgAsphalt = this.assets.get('t_asphalt');
    const imgSquare = this.assets.get('t_square');
    const imgPavement = this.assets.get('t_pavement');
    const imgSnow1 = this.assets.get('t_snow1');
    const imgSnow2 = this.assets.get('t_snow2');

    const { gridSize, tiles } = layout;

    // 2.5D Isometric Metropolis Island Concrete Seawall Slab (gives rich tabletop diorama depth!)
    const wallDepth = 18;
    const southCorner = gridToIso(gridSize - 1, gridSize - 1);
    const westCorner = gridToIso(0, gridSize - 1);
    const eastCorner = gridToIso(gridSize - 1, 0);
    gctx.beginPath();
    gctx.moveTo(westCorner.ix - HALF_W, westCorner.iy);
    gctx.lineTo(southCorner.ix, southCorner.iy + HALF_H);
    gctx.lineTo(southCorner.ix, southCorner.iy + HALF_H + wallDepth);
    gctx.lineTo(westCorner.ix - HALF_W, westCorner.iy + wallDepth);
    gctx.closePath();
    gctx.fillStyle = '#334155';
    gctx.fill();
    gctx.beginPath();
    gctx.moveTo(eastCorner.ix + HALF_W, eastCorner.iy);
    gctx.lineTo(southCorner.ix, southCorner.iy + HALF_H);
    gctx.lineTo(southCorner.ix, southCorner.iy + HALF_H + wallDepth);
    gctx.lineTo(eastCorner.ix + HALF_W, eastCorner.iy + wallDepth);
    gctx.closePath();
    gctx.fillStyle = '#1e293b';
    gctx.fill();

    // Draw isometric tiles back-to-front (painter's order: increasing gx + gz)
    for (let sum = 0; sum <= (gridSize - 1) * 2; sum += 1) {
      for (let gx = 0; gx < gridSize; gx += 1) {
        const gz = sum - gx;
        if (gz < 0 || gz >= gridSize) continue;
        const kind = tiles[gz * gridSize + gx]!;
        const { ix, iy } = gridToIso(gx, gz);
        const x0 = Math.round(ix - HALF_W);
        const y0 = Math.round(iy - HALF_H);

        if (kind === 'water') {
          this.drawCanalWaterTile(gctx, ix, iy, gx, gz);
          continue;
        }

        // Draw crisp 2.5D tile ground base (real Pogicity tiles when loaded, crisp fallback diamond)
        if (kind === 'road_ns' || kind === 'road_ew' || kind === 'road_cross') {
          if (imgAsphalt) {
            gctx.drawImage(imgAsphalt, x0, y0, TILE_W + 1, TILE_H + 1);
          } else {
            this.fillIsoDiamond(gctx, ix, iy, '#464d59', '#383e48');
          }
          this.drawRoadMarkings(gctx, ix, iy, kind);
        } else if (kind === 'bridge') {
          this.drawCanalWaterTile(gctx, ix, iy, gx, gz);
          this.fillIsoDiamond(gctx, ix, iy - 2, '#b8afa0', '#6b6458');
          // Bridge side curb bars
          gctx.strokeStyle = '#e5ded0';
          gctx.lineWidth = 2;
          gctx.beginPath();
          gctx.moveTo(ix - HALF_W + 3, iy - 2);
          gctx.lineTo(ix, iy - HALF_H + 1);
          gctx.moveTo(ix, iy + HALF_H - 3);
          gctx.lineTo(ix + HALF_W - 3, iy - 2);
          gctx.stroke();
        } else if (kind === 'plaza') {
          if (snowMode && imgSnow1) {
            gctx.drawImage(imgSnow1, x0, y0, TILE_W + 1, TILE_H + 1);
          } else if (imgPavement) {
            gctx.drawImage(imgPavement, x0, y0, TILE_W + 1, TILE_H + 1);
          } else {
            this.fillIsoDiamond(gctx, ix, iy, '#cfc7b8', '#aba292');
          }
        } else if (kind === 'sidewalk') {
          if (snowMode && imgSnow2) {
            gctx.drawImage(imgSnow2, x0, y0, TILE_W + 1, TILE_H + 1);
          } else if (imgSquare) {
            gctx.drawImage(imgSquare, x0, y0, TILE_W + 1, TILE_H + 1);
          } else {
            this.fillIsoDiamond(gctx, ix, iy, '#bfb9ac', '#969083');
          }
        } else if (kind === 'quarry') {
          if (snowMode && imgSnow2) {
            gctx.drawImage(imgSnow2, x0, y0, TILE_W + 1, TILE_H + 1);
          } else {
            this.fillIsoDiamond(
              gctx,
              ix,
              iy,
              (gx + gz) % 2 === 0 ? '#747e8a' : '#6a7480',
              '#555e69',
            );
          }
        } else {
          // Park Grass (lush green in clear/rain, crisp pixel snow in blizzard!)
          if (snowMode && (imgSnow1 || imgSnow2)) {
            const sImg = (gx + gz) % 2 === 0 ? (imgSnow1 ?? imgSnow2)! : (imgSnow2 ?? imgSnow1)!;
            gctx.drawImage(sImg, x0, y0, TILE_W + 1, TILE_H + 1);
          } else if (imgGrass) {
            gctx.drawImage(imgGrass, x0, y0, TILE_W + 1, TILE_H + 1);
          } else {
            this.fillIsoDiamond(
              gctx,
              ix,
              iy,
              (gx + gz) % 2 === 0 ? '#699953' : '#618f4c',
              '#527a40',
            );
          }
        }
      }
    }

    this.cachedSnowMode = snowMode;
    this.groundCacheDirty = false;
  }

  private fillIsoDiamond(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    fill: string,
    stroke?: string,
  ): void {
    ctx.beginPath();
    ctx.moveTo(cx, cy - HALF_H);
    ctx.lineTo(cx + HALF_W, cy);
    ctx.lineTo(cx, cy + HALF_H);
    ctx.lineTo(cx - HALF_W, cy);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  private drawCanalWaterTile(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    gx: number,
    gz: number,
  ): void {
    // Concrete canal embankment lip (2.5D recessed river!)
    const drop = 5;
    // Left embankment wall
    ctx.beginPath();
    ctx.moveTo(cx - HALF_W, cy);
    ctx.lineTo(cx, cy - HALF_H);
    ctx.lineTo(cx, cy - HALF_H + drop);
    ctx.lineTo(cx - HALF_W, cy + drop);
    ctx.closePath();
    ctx.fillStyle = '#73828f';
    ctx.fill();
    // Right embankment wall
    ctx.beginPath();
    ctx.moveTo(cx + HALF_W, cy);
    ctx.lineTo(cx, cy - HALF_H);
    ctx.lineTo(cx, cy - HALF_H + drop);
    ctx.lineTo(cx + HALF_W, cy + drop);
    ctx.closePath();
    ctx.fillStyle = '#586673';
    ctx.fill();

    // Recessed turquoise-blue urban canal water
    const waterTone = (gx + gz) % 2 === 0 ? '#2b82a1' : '#267896';
    this.fillIsoDiamond(ctx, cx, cy + drop - 1, waterTone);
  }

  private drawRoadMarkings(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    kind: UrbanTileKind,
  ): void {
    if (kind === 'road_cross') {
      // Crisp white pixel zebra crosswalk bars along intersection edges
      ctx.strokeStyle = 'rgba(241, 245, 249, 0.72)';
      ctx.lineWidth = 1.5;
      for (const t of [-0.28, 0, 0.28]) {
        const ox = t * HALF_W;
        const oy = t * HALF_H;
        // NW edge
        ctx.beginPath();
        ctx.moveTo(cx - HALF_W * 0.55 + ox * 0.4, cy - HALF_H * 0.55 + oy * 0.4);
        ctx.lineTo(cx - HALF_W * 0.32 + ox * 0.4, cy - HALF_H * 0.32 + oy * 0.4);
        ctx.stroke();
        // SE edge
        ctx.beginPath();
        ctx.moveTo(cx + HALF_W * 0.32 + ox * 0.4, cy + HALF_H * 0.32 + oy * 0.4);
        ctx.lineTo(cx + HALF_W * 0.55 + ox * 0.4, cy + HALF_H * 0.55 + oy * 0.4);
        ctx.stroke();
      }
      return;
    }

    // Crisp yellow pixel centerline dash
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (kind === 'road_ns') {
      // Moving along +gz (iso bottom-left to top-right)
      ctx.moveTo(cx + HALF_W * 0.28, cy - HALF_H * 0.28);
      ctx.lineTo(cx - HALF_W * 0.28, cy + HALF_H * 0.28);
    } else {
      // Moving along +gx (iso top-left to bottom-right)
      ctx.moveTo(cx - HALF_W * 0.28, cy - HALF_H * 0.28);
      ctx.lineTo(cx + HALF_W * 0.28, cy + HALF_H * 0.28);
    }
    ctx.stroke();
  }

  private readonly handleResize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.button !== 1) return;
    this.dragging = true;
    this.pointerMoved = false;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.canvas.style.cursor = 'grabbing';
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    if (this.dragging) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      if (Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY) > 5) {
        this.pointerMoved = true;
        if (this.followAgentId) {
          this.followAgentId = null;
          this.cameraMode = this.targetZoom < 1.1 ? 'overview' : 'fps';
          this.callbacks.onFollowStopped?.();
        }
      }
      this.targetCamX -= dx / this.zoom;
      this.targetCamY -= dy / this.zoom;
      this.camX = this.targetCamX;
      this.camY = this.targetCamY;
      this.clampCamera();
      return;
    }

    // Hover picking for cursor & live HUD lookAt pill
    const rect = this.canvas.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const hit = this.pickAtClient(e.clientX - rect.left, e.clientY - rect.top);
      this.hoveredEntity = hit;
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
    } else {
      this.hoveredEntity = null;
    }
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    this.canvas.style.cursor = this.hoveredEntity ? 'pointer' : 'grab';

    if (!this.pointerMoved) {
      const rect = this.canvas.getBoundingClientRect();
      const hit = this.pickAtClient(e.clientX - rect.left, e.clientY - rect.top);
      this.selectedEntity = hit;
      this.callbacks.onSelectEntity?.(hit);
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.max(0.62, Math.min(2.6, this.targetZoom * factor));
    this.targetZoom = nextZoom;
    if (!this.followAgentId) {
      this.cameraMode = nextZoom < 1.1 ? 'overview' : 'fps';
    }
    this.emitTelemetry(false, 0);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    const key = event.key.toLowerCase();
    this.pressedKeys.add(key);

    if (key === 'v') {
      this.cycleCameraMode();
    } else if (key === 'f') {
      this.toggleFlight();
    } else if (key === '=' || key === '+') {
      this.zoomBy(0.24);
    } else if (key === '-' || key === '_') {
      this.zoomBy(-0.24);
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.key.toLowerCase());
  };

  private readonly handleWindowBlur = (): void => {
    this.pressedKeys.clear();
    this.dragging = false;
  };

  private clampCamera(): void {
    const minX = 120;
    const maxX = GROUND_CANVAS_W - 120;
    const minY = 60;
    const maxY = GROUND_CANVAS_H - 60;
    this.targetCamX = Math.max(minX, Math.min(maxX, this.targetCamX));
    this.targetCamY = Math.max(minY, Math.min(maxY, this.targetCamY));
    this.camX = Math.max(minX, Math.min(maxX, this.camX));
    this.camY = Math.max(minY, Math.min(maxY, this.camY));
  }

  private pickAtClient(cssX: number, cssY: number): SelectedEntity | null {
    // Check depth-sorted hitboxes from front-most to back-most!
    for (let i = this.lastHitBoxes.length - 1; i >= 0; i -= 1) {
      const box = this.lastHitBoxes[i]!;
      if (cssX >= box.x && cssX <= box.x + box.w && cssY >= box.y && cssY <= box.y + box.h) {
        return box.entity;
      }
    }
    return null;
  }

  private readonly animate = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.animate);

    const dt = Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dt;

    this.stepSimulation(dt);
    this.renderFrame();
    this.emitTelemetry(false, dt);
  };

  private stepSimulation(dt: number): void {
    // 1. Keyboard WASD / Arrow smooth pan
    const panSpeed = (440 / this.zoom) * dt;
    let panX = 0;
    let panY = 0;
    if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup')) panY -= 1;
    if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown')) panY += 1;
    if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft')) panX -= 1;
    if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright')) panX += 1;
    if (panX !== 0 || panY !== 0) {
      if (this.followAgentId) {
        this.followAgentId = null;
        this.callbacks.onFollowStopped?.();
      }
      const len = Math.hypot(panX, panY);
      this.targetCamX += (panX / len) * panSpeed;
      this.targetCamY += (panY / len) * panSpeed;
      this.clampCamera();
    }

    // 2. Interpolate AI citizens & walk cycle frames
    for (const rec of this.agents.values()) {
      rec.interpElapsed = Math.min(INTERP_DURATION_SEC, rec.interpElapsed + dt);
      const t = rec.interpElapsed / INTERP_DURATION_SEC;
      rec.curGx = rec.fromGx + (rec.toGx - rec.fromGx) * t;
      rec.curGz = rec.fromGz + (rec.toGz - rec.fromGz) * t;
      if (rec.isMoving && t < 0.99) {
        rec.walkPhase += dt * 7.5;
      } else {
        rec.isMoving = false;
      }
    }

    // 3. Move ambient yellow pixel taxis & green SUVs smoothly along boulevards
    if (this.cityLayout) {
      for (const car of this.cityLayout.vehicles) {
        car.pos += car.dir * car.speed * dt;
        if (car.pos >= car.maxPos) {
          car.pos = car.maxPos;
          car.dir = -1;
        } else if (car.pos <= car.minPos) {
          car.pos = car.minPos;
          car.dir = 1;
        }
      }
    }

    // 4. Advance combat effects
    for (let i = this.combatEffects.length - 1; i >= 0; i -= 1) {
      const fx = this.combatEffects[i]!;
      fx.age += dt;
      if (fx.age >= fx.duration) {
        this.combatEffects.splice(i, 1);
      }
    }

    // 5. Follow selected agent smoothly (offset slightly left when right InspectorDrawer is open!)
    if (this.followAgentId) {
      const rec = this.agents.get(this.followAgentId);
      if (rec) {
        const { ix, iy } = gridToIso(rec.curGx, rec.curGz);
        const drawerShift = this.selectedEntity ? 115 / this.zoom : 0;
        this.targetCamX = ix + drawerShift;
        this.targetCamY = iy - 16;
      }
    }

    // 6. Smooth camera damping
    const lerp = Math.min(1, dt * 8.5);
    this.camX += (this.targetCamX - this.camX) * lerp;
    this.camY += (this.targetCamY - this.camY) * lerp;
    this.zoom += (this.targetZoom - this.zoom) * Math.min(1, dt * 9.0);

    // 7. Step weather particles
    const weather = this.currentWorldTime.weather;
    if (weather === 'rain' || weather === 'blizzard') {
      const mul = weather === 'rain' ? 3.2 : 0.72;
      const driftX = weather === 'blizzard' ? 0.14 : -0.18;
      for (const drop of this.weatherDrops) {
        drop.y += drop.speed * mul * dt;
        drop.x += driftX * dt;
        if (drop.y > 1.05) {
          drop.y = -0.05;
          drop.x = Math.random();
        }
        if (drop.x < -0.05) drop.x += 1.1;
        if (drop.x > 1.05) drop.x -= 1.1;
      }
    }
  }

  private renderFrame(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewW = this.canvas.width / dpr;
    const viewH = this.canvas.height / dpr;
    const phase = this.currentWorldTime.phase;
    const weather = this.currentWorldTime.weather;
    const snowMode = weather === 'blizzard';

    if (this.cityLayout && (this.groundCacheDirty || this.cachedSnowMode !== snowMode)) {
      this.bakeGroundCache(snowMode);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = false;

    // 1. Cozy atmospheric sky/sea backdrop framing the isometric metropolis island
    const bgByPhase: Record<DayPhase, [string, string]> = {
      dawn: ['#2a3954', '#596b85'],
      day: ['#224e6e', '#38769c'],
      dusk: ['#2c2848', '#684566'],
      night: ['#0c1526', '#16243d'],
    };
    const [topCol, botCol] = bgByPhase[phase];
    const grad = ctx.createLinearGradient(0, 0, 0, viewH);
    grad.addColorStop(0, topCol);
    grad.addColorStop(1, botCol);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, viewW, viewH);

    // Camera transform: world iso coords -> screen CSS coords
    const worldToScreenX = (ix: number): number => (ix - this.camX) * this.zoom + viewW * 0.5;
    const worldToScreenY = (iy: number): number => (iy - this.camY) * this.zoom + viewH * 0.5;

    ctx.save();
    ctx.translate(Math.round(viewW * 0.5), Math.round(viewH * 0.5));
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-Math.round(this.camX), -Math.round(this.camY));
    ctx.imageSmoothingEnabled = false;

    // 2. Blit cached 64x64 isometric city ground + roads + crosswalks + canals in ONE call!
    if (this.groundCache) {
      ctx.drawImage(this.groundCache, 0, 0);
    }

    // Visible world-iso frustum bounds (with generous vertical margin for skyscrapers!)
    const padX = 240 / this.zoom;
    const padY = 340 / this.zoom;
    const visMinX = this.camX - (viewW * 0.5) / this.zoom - padX;
    const visMaxX = this.camX + (viewW * 0.5) / this.zoom + padX;
    const visMinY = this.camY - (viewH * 0.5) / this.zoom - padY;
    const visMaxY = this.camY + (viewH * 0.5) / this.zoom + padY;

    const inView = (ix: number, iy: number): boolean =>
      ix >= visMinX && ix <= visMaxX && iy >= visMinY && iy <= visMaxY;

    // 3. Animated sparkling river canal ripples
    if (this.cityLayout) {
      const { gridSize, tiles } = this.cityLayout;
      ctx.fillStyle = 'rgba(186, 230, 253, 0.38)';
      for (let gz = 0; gz < gridSize; gz += 2) {
        for (let gx = 0; gx < gridSize; gx += 2) {
          if (tiles[gz * gridSize + gx] !== 'water') continue;
          const { ix, iy } = gridToIso(gx, gz);
          if (!inView(ix, iy)) continue;
          const drift = Math.sin(this.elapsedSec * 2.4 + gx * 0.7 + gz * 0.5) * 5;
          ctx.fillRect(Math.round(ix + drift - 4), Math.round(iy + 2), 8, 1.5);
        }
      }
    }

    // 4. Territory district dashed perimeters around `boundary_stone` plazas
    for (const s of this.structures.values()) {
      if (s.blueprint !== 'boundary_stone') continue;
      const { ix, iy } = gridToIso(s.gx, s.gz);
      if (!inView(ix, iy)) continue;
      const tribeColor = s.tribeId ? (this.tribes.get(s.tribeId)?.color ?? '#38bdf8') : '#38bdf8';
      ctx.save();
      ctx.strokeStyle = `${tribeColor}99`;
      ctx.fillStyle = `${tribeColor}14`;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.ellipse(ix, iy, BOUNDARY_RADIUS * HALF_W, BOUNDARY_RADIUS * HALF_H, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 5. Collect ALL Y-sorted 2.5D Isometric Drawables + Hitboxes + Night Light Positions + Non-Overlapping Rooftop Signs
    const drawables: DrawItem[] = [];
    const hitBoxes: HitBox[] = [];
    const nightLights: Array<{ ix: number; iy: number; r: number; color: string }> = [];
    const rooftopSigns: Array<{
      ix: number;
      iy: number;
      text: string;
      color: string;
      priority: number;
    }> = [];

    const gridSize = this.terrain?.gridSize ?? 64;

    // 5a. Ambient Downtown Skyline Buildings
    if (this.cityLayout) {
      for (const b of this.cityLayout.ambientBuildings) {
        const { ix, iy } = gridToIso(b.gx, b.gz);
        if (!inView(ix, iy)) continue;
        const img = this.assets.get(b.asset);
        if (!img) continue;
        const scale = b.drawWidth / img.width;
        const dw = Math.round(img.width * scale);
        const dh = Math.round(img.height * scale);
        if (b.hasWarmGlow) {
          nightLights.push({ ix, iy: iy - dh * 0.25, r: 58, color: 'rgba(255, 198, 102, 0.28)' });
        }
        if (b.label && this.zoom >= 0.95) {
          rooftopSigns.push({
            ix,
            iy: iy + HALF_H - dh - 4,
            text: b.label,
            color: b.labelColor ?? '#fde68a',
            priority: 2,
          });
        }
        drawables.push({
          depth: b.gx + b.gz + 0.12,
          draw: (c) => {
            c.drawImage(img, Math.round(ix - dw * 0.5), Math.round(iy + HALF_H - dh), dw, dh);
          },
        });
      }

      // 5b. Streetlamps, Benches, Café Tables & Street Trees
      for (const prop of this.cityLayout.ambientProps) {
        const { ix, iy } = gridToIso(prop.gx, prop.gz);
        if (!inView(ix, iy)) continue;
        if (prop.kind === 'lamp') {
          nightLights.push({ ix, iy: iy - 22, r: 52, color: 'rgba(255, 214, 128, 0.36)' });
          drawables.push({
            depth: prop.gx + prop.gz + 0.05,
            draw: (c) => this.drawPixelStreetlamp(c, ix, iy),
          });
        } else if (prop.asset) {
          const img = this.assets.get(prop.asset);
          if (!img) continue;
          const dw = Math.round(img.width * prop.scale);
          const dh = Math.round(img.height * prop.scale);
          drawables.push({
            depth: prop.gx + prop.gz + 0.06,
            draw: (c) => {
              c.drawImage(img, Math.round(ix - dw * 0.5), Math.round(iy + 6 - dh), dw, dh);
            },
          });
        }
      }

      // 5c. Cruising Pixel Taxis & Green City SUVs
      for (const car of this.cityLayout.vehicles) {
        const gx = car.axis === 'ns' ? car.laneCoord : car.pos;
        const gz = car.axis === 'ns' ? car.pos : car.laneCoord;
        const { ix, iy } = gridToIso(gx, gz);
        if (!inView(ix, iy)) continue;

        let carKey: PixelAssetKey;
        if (car.axis === 'ns') {
          carKey =
            car.variant === 'taxi'
              ? car.dir > 0
                ? 'c_taxi_s'
                : 'c_taxi_n'
              : car.dir > 0
                ? 'c_jeep_s'
                : 'c_jeep_n';
        } else {
          carKey =
            car.variant === 'taxi'
              ? car.dir > 0
                ? 'c_taxi_e'
                : 'c_taxi_w'
              : car.dir > 0
                ? 'c_jeep_e'
                : 'c_jeep_w';
        }
        const img = this.assets.get(carKey);
        if (!img) continue;
        const dw = Math.round(img.width * 0.85);
        const dh = Math.round(img.height * 0.85);
        nightLights.push({ ix, iy: iy - 2, r: 34, color: 'rgba(255, 241, 168, 0.25)' });
        drawables.push({
          depth: gx + gz + 0.18,
          draw: (c) => {
            c.drawImage(img, Math.round(ix - dw * 0.5), Math.round(iy + 6 - dh), dw, dh);
          },
        });
      }
    }

    // 5d. Live Server Resource Nodes (Park Trees, Mineral Depots, Cute Park Animals!)
    for (const node of this.resources.values()) {
      if (node.amount <= 0) continue;
      // Skip tree nodes sitting on paved downtown roads
      const tileKind = this.cityLayout?.tiles[node.gz * gridSize + node.gx];
      if (
        (node.kind === 'pine_tree' || node.kind === 'oak_tree' || node.kind === 'berry_bush') &&
        tileKind !== 'park_grass'
      ) {
        continue;
      }

      const { ix, iy } = gridToIso(node.gx, node.gz);
      if (!inView(ix, iy)) continue;
      const ratio = node.maxAmount > 0 ? Math.max(0.45, node.amount / node.maxAmount) : 1;

      if (node.kind === 'pine_tree' || node.kind === 'oak_tree' || node.kind === 'berry_bush') {
        const key: PixelAssetKey =
          node.kind === 'pine_tree'
            ? node.gx % 2 === 0
              ? 'p_pine1'
              : 'p_pine2'
            : node.kind === 'berry_bush'
              ? 'p_bush'
              : (['p_tree1', 'p_tree2', 'p_tree3', 'p_tree4'] as const)[(node.gx + node.gz) % 4]!;
        const img = this.assets.get(key);
        if (!img) continue;
        const baseScale =
          node.kind === 'berry_bush' ? 0.92 : node.kind === 'pine_tree' ? 0.5 : 0.56;
        const dw = Math.round(img.width * baseScale * (0.72 + ratio * 0.35));
        const dh = Math.round(img.height * baseScale * (0.72 + ratio * 0.35));
        drawables.push({
          depth: node.gx + node.gz + 0.08,
          draw: (c) => {
            c.drawImage(img, Math.round(ix - dw * 0.5), Math.round(iy + 7 - dh), dw, dh);
          },
        });
      } else if (node.kind === 'wild_game') {
        // Cute hopping pixel city park dog / pigeon
        const hop = Math.abs(Math.sin(this.elapsedSec * 3.8 + node.gx * 1.7)) * 3;
        drawables.push({
          depth: node.gx + node.gz + 0.14,
          draw: (c) => this.drawPixelParkAnimal(c, ix, iy - hop, node.gx + node.gz),
        });
      } else {
        // Urban Quarry / Mineral Resource Crystal & Crate Depot
        const color =
          node.kind === 'gold_vein'
            ? '#facc15'
            : node.kind === 'silver_vein'
              ? '#67e8f9'
              : node.kind === 'iron_vein'
                ? '#94a3b8'
                : '#cbd5e1';
        drawables.push({
          depth: node.gx + node.gz + 0.1,
          draw: (c) =>
            this.drawPixelMineralNode(
              c,
              ix,
              iy,
              color,
              node.kind === 'gold_vein' || node.kind === 'silver_vein',
            ),
        });
      }
    }

    // 5e. Real Interactive Server Structures (Landmarks, Banks, Exchanges, Apartments, Cafés!)
    for (const s of this.structures.values()) {
      const { ix, iy } = gridToIso(s.gx, s.gz);
      if (!inView(ix, iy)) continue;

      const spec = STRUCTURE_VISUALS[s.blueprint];
      let assetKey = spec.asset;
      if (s.blueprint === 'shelter') {
        assetKey = SHELTER_ASSETS[hashString(s.id) % SHELTER_ASSETS.length]!;
      } else if (s.blueprint === 'shop_stall') {
        assetKey = SHOP_ASSETS[hashString(s.id) % SHOP_ASSETS.length]!;
      }
      const img = this.assets.get(assetKey);
      const isSelected =
        this.selectedEntity?.kind === 'structure' && this.selectedEntity.id === s.id;
      const isHovered = this.hoveredEntity?.kind === 'structure' && this.hoveredEntity.id === s.id;

      const dw = img ? Math.round(spec.drawWidth) : 48;
      const dh = img ? Math.round((img.height / Math.max(1, img.width)) * spec.drawWidth) : 48;
      const drawX = Math.round(ix - dw * 0.5);
      const drawY = Math.round(iy + HALF_H - dh);

      if (spec.warmGlow || (s.blueprint === 'campfire' && s.lit && s.fuel > 0)) {
        nightLights.push({
          ix,
          iy: iy - dh * 0.28,
          r: s.blueprint === 'campfire' ? 56 : 74,
          color:
            s.blueprint === 'campfire' ? 'rgba(255, 162, 68, 0.42)' : 'rgba(255, 214, 130, 0.34)',
        });
      }

      // Register screen hitbox for click/hover inspection
      hitBoxes.push({
        entity: { kind: 'structure', id: s.id },
        x: worldToScreenX(drawX + dw * 0.14),
        y: worldToScreenY(drawY + dh * 0.12),
        w: dw * 0.72 * this.zoom,
        h: dh * 0.84 * this.zoom,
        depth: s.gx + s.gz + 0.25,
      });

      drawables.push({
        depth: s.gx + s.gz + 0.25,
        draw: (c) => {
          if (isSelected || isHovered) {
            this.fillIsoDiamond(
              c,
              ix,
              iy,
              isSelected ? 'rgba(56, 189, 248, 0.28)' : 'rgba(253, 224, 71, 0.18)',
              isSelected ? '#38bdf8' : '#fde047',
            );
          }

          if (s.blueprint === 'farm_plot') {
            this.drawUrbanGardenBed(c, ix, iy);
          } else if (s.blueprint === 'wall') {
            this.drawUrbanFence(c, ix, iy);
          } else if (s.blueprint === 'campfire' && hashString(s.id) % 2 === 0) {
            this.drawStreetBrazier(c, ix, iy, s.lit && s.fuel > 0);
          } else if (img) {
            c.drawImage(img, drawX, drawY, dw, dh);
          }

          // Animated warm flame / patio heater glow for active campfire lounges
          if (s.blueprint === 'campfire' && s.lit && s.fuel > 0) {
            const flick = 1 + Math.sin(this.elapsedSec * 12 + s.gx) * 0.22;
            c.fillStyle = 'rgba(251, 146, 60, 0.92)';
            c.fillRect(Math.round(ix - 3 * flick), Math.round(iy - 16), Math.round(6 * flick), 6);
            c.fillStyle = '#fef08a';
            c.fillRect(Math.round(ix - 1.5), Math.round(iy - 15), 3, 4);
          }

          // Only show building HP bar if actually damaged (< 65%)
          if (s.maxHp > 0 && s.hp / s.maxHp < 0.65) {
            const ratio = Math.max(0, s.hp / s.maxHp);
            const bw = 34;
            c.fillStyle = '#0f172a';
            c.fillRect(Math.round(ix - bw * 0.5), drawY - 22, bw, 5);
            c.fillStyle = ratio > 0.35 ? '#fbbf24' : '#f87171';
            c.fillRect(Math.round(ix - bw * 0.5 + 1), drawY - 21, Math.round((bw - 2) * ratio), 3);
          }
        },
      });

      // Queue crisp rooftop signboard ONLY for major flagship landmarks OR hovered/selected buildings (zero clutter!)
      if (spec.label && ((spec.alwaysShowLabel && this.zoom >= 0.8) || isSelected || isHovered)) {
        rooftopSigns.push({
          ix,
          iy: drawY - 5,
          text: spec.label,
          color: spec.labelColor ?? '#fde047',
          priority: isSelected || isHovered ? 0 : 1,
        });
      }
    }

    // 5f. Server Caravans (Express Yellow Delivery Taxis carrying cargo!)
    for (const caravan of this.caravans.values()) {
      const { gx, gz } = worldToGridFloat(caravan.x, caravan.z, gridSize);
      const { ix, iy } = gridToIso(gx, gz);
      if (!inView(ix, iy)) continue;
      const img = this.assets.get('c_taxi_e');
      const isSelected =
        this.selectedEntity?.kind === 'caravan' && this.selectedEntity.id === caravan.id;
      hitBoxes.push({
        entity: { kind: 'caravan', id: caravan.id },
        x: worldToScreenX(ix - 22),
        y: worldToScreenY(iy - 24),
        w: 44 * this.zoom,
        h: 34 * this.zoom,
        depth: gx + gz + 0.32,
      });
      drawables.push({
        depth: gx + gz + 0.32,
        draw: (c) => {
          if (isSelected) {
            this.fillIsoDiamond(c, ix, iy, 'rgba(250, 204, 21, 0.32)', '#facc15');
          }
          if (img) {
            c.drawImage(img, Math.round(ix - 21), Math.round(iy - 22), 42, 30);
          }
          // Gold express parcel badge floating above taxi
          const bob = Math.sin(this.elapsedSec * 4) * 2;
          drawRoundedPixelBox(c, ix - 16, iy - 38 + bob, 32, 13, '#1e293b', '#facc15');
          c.font = 'bold 8px monospace';
          c.fillStyle = '#fde047';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText('商队', ix, iy - 31 + bob);
        },
      });
    }

    // 5g. Loot Bags (Pixel Briefcase / Parcel)
    for (const bag of this.lootBags.values()) {
      const { gx, gz } = worldToGridFloat(bag.x, bag.z, gridSize);
      const { ix, iy } = gridToIso(gx, gz);
      if (!inView(ix, iy)) continue;
      hitBoxes.push({
        entity: { kind: 'loot', id: bag.id },
        x: worldToScreenX(ix - 10),
        y: worldToScreenY(iy - 14),
        w: 20 * this.zoom,
        h: 18 * this.zoom,
        depth: gx + gz + 0.28,
      });
      drawables.push({
        depth: gx + gz + 0.28,
        draw: (c) => {
          const bob = Math.sin(this.elapsedSec * 3.5 + gx) * 1.5;
          c.fillStyle = 'rgba(15, 23, 42, 0.4)';
          c.fillRect(Math.round(ix - 6), Math.round(iy + 1), 12, 3);
          drawRoundedPixelBox(c, ix - 7, iy - 9 + bob, 14, 10, '#92400e', '#f59e0b');
          c.fillStyle = '#fde047';
          c.fillRect(Math.round(ix - 2), Math.round(iy - 5 + bob), 4, 2);
        },
      });
    }

    // 5h. Live Autonomous AI Pixel Citizens (`folk_32x32.png` — Iconic AI-Town 32x32 Residents!)
    const folkSheet = this.assets.get('char_folk');
    const speechRenderQueue: Array<{
      ix: number;
      iy: number;
      name: string;
      text: string;
      priority: number;
    }> = [];

    for (const rec of this.agents.values()) {
      const { ix, iy } = gridToIso(rec.curGx, rec.curGz);
      if (!inView(ix, iy)) continue;

      const agent = rec.data;
      const isSelected =
        this.selectedEntity?.kind === 'agent' && this.selectedEntity.id === agent.id;
      const isHovered = this.hoveredEntity?.kind === 'agent' && this.hoveredEntity.id === agent.id;
      const isFollowed = this.followAgentId === agent.id;
      const isOwned = this.ownedAgentIds.has(agent.id);
      const isWanted = agent.aggressor || agent.reputation <= WANTED_REPUTATION_THRESHOLD;
      const tribeColor = agent.tribeId ? (this.tribes.get(agent.tribeId)?.color ?? null) : null;

      // Crisp 32x32 character rendered at exact 1.15x isometric scale (~36px tall)
      const spriteW = 36;
      const spriteH = 36;
      const drawX = Math.round(ix - spriteW * 0.5);
      const drawY = Math.round(iy + 4 - spriteH);

      hitBoxes.push({
        entity: { kind: 'agent', id: agent.id },
        x: worldToScreenX(drawX - 4),
        y: worldToScreenY(drawY - 6),
        w: (spriteW + 8) * this.zoom,
        h: (spriteH + 14) * this.zoom,
        depth: rec.curGx + rec.curGz + 0.45,
      });

      // Queue crisp pixel speech bubble for foreground pass (always readable above roofs!)
      const bubble = this.activeSpeeches.get(agent.id);
      if (bubble && agent.status === 'awake') {
        const distFromCenter = Math.hypot(ix - this.camX, iy - this.camY);
        speechRenderQueue.push({
          ix,
          iy: drawY - 8,
          name: agent.name,
          text: bubble.text,
          priority: (isSelected || isFollowed ? -1000 : 0) + distFromCenter,
        });
      }

      drawables.push({
        depth: rec.curGx + rec.curGz + 0.45,
        draw: (c) => {
          // Ground shadow & selection / wanted ring
          c.fillStyle = 'rgba(15, 23, 42, 0.36)';
          c.beginPath();
          c.ellipse(ix, iy + 2, 10, 5, 0, 0, Math.PI * 2);
          c.fill();

          if (isSelected || isFollowed || isHovered || isWanted) {
            c.strokeStyle = isWanted
              ? '#f87171'
              : isFollowed
                ? '#38bdf8'
                : isSelected
                  ? '#facc15'
                  : '#ffffff';
            c.lineWidth = isSelected || isFollowed ? 2 : 1.4;
            c.beginPath();
            c.ellipse(ix, iy + 2, 13, 6.5, 0, 0, Math.PI * 2);
            c.stroke();
          }

          // Animated pixel citizen sprite (3-frame walk cycle: 0 -> 1 -> 2 -> 1)
          const walkCycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
          const frame: 0 | 1 | 2 =
            agent.status === 'awake' && rec.isMoving
              ? walkCycle[Math.floor(rec.walkPhase) % 4]!
              : 1;

          c.save();
          if (agent.status === 'soul') {
            c.globalAlpha = 0.62;
          } else if (agent.status === 'dead') {
            c.globalAlpha = 0.42;
          }
          const bobY =
            agent.status === 'soul'
              ? Math.sin(this.elapsedSec * 3.5 + rec.folkIndex) * 4 - 4
              : agent.status === 'awake' && rec.isMoving
                ? -Math.abs(Math.sin(rec.walkPhase * Math.PI * 0.5)) * 1.5
                : 0;

          if (folkSheet) {
            const rect = getFolkSpriteRect(rec.folkIndex, rec.dir, frame);
            c.drawImage(
              folkSheet,
              rect.sx,
              rect.sy,
              rect.sw,
              rect.sh,
              drawX,
              Math.round(drawY + bobY),
              spriteW,
              spriteH,
            );
          } else {
            // Instant pixel fallback sprite before PNG finishes loading
            c.fillStyle = agent.appearance.outfitColor;
            c.fillRect(Math.round(ix - 6), Math.round(iy - 18), 12, 14);
            c.fillStyle = agent.appearance.skinColor;
            c.fillRect(Math.round(ix - 5), Math.round(iy - 26), 10, 8);
          }
          c.restore();

          // Status badge (Zzz sleeping / Soul halo / Medical cross)
          if (agent.status === 'sleeping') {
            const zBob = Math.sin(this.elapsedSec * 2.6 + rec.folkIndex) * 2.5;
            c.font = 'bold 9px monospace';
            c.fillStyle = '#bae6fd';
            c.textAlign = 'center';
            c.fillText('Zzz', ix + 10, drawY + 2 + zBob);
          } else if (agent.status === 'dead') {
            c.fillStyle = '#ef4444';
            c.fillRect(Math.round(ix - 4), Math.round(drawY - 2), 8, 2);
            c.fillRect(Math.round(ix - 1), Math.round(drawY - 5), 2, 8);
          }

          // Crisp pixel-style citizen nameplate pill beneath feet
          if (this.zoom >= 0.85 || isSelected || isOwned || isFollowed) {
            const label = isWanted ? `! ${agent.name}` : agent.name;
            c.font = '600 9px "Noto Sans SC", "PingFang SC", system-ui, sans-serif';
            const tw = Math.ceil(c.measureText(label).width);
            const pw = tw + (tribeColor ? 14 : 10);
            const ph = 14;
            const px = Math.round(ix - pw * 0.5);
            const py = Math.round(iy + 7);
            const borderCol = isWanted
              ? '#f87171'
              : isOwned
                ? '#facc15'
                : isSelected || isFollowed
                  ? '#38bdf8'
                  : 'rgba(148, 163, 184, 0.65)';
            drawRoundedPixelBox(c, px, py, pw, ph, 'rgba(15, 23, 42, 0.86)', borderCol);
            if (tribeColor) {
              c.fillStyle = tribeColor;
              c.fillRect(px + 4, py + 5, 4, 4);
            }
            c.fillStyle = isWanted ? '#fca5a5' : isOwned ? '#fef08a' : '#f8fafc';
            c.textAlign = 'left';
            c.textBaseline = 'middle';
            c.fillText(label, px + (tribeColor ? 10 : 5), py + ph * 0.5 + 0.5);
          }
        },
      });
    }

    // 6. Execute Painter's Algorithm Depth-Sorted Draw Pass!
    drawables.sort((a, b) => a.depth - b.depth);
    for (const item of drawables) {
      item.draw(ctx);
    }

    // Store hitboxes sorted back-to-front (so pickAtClient checks front-most first!)
    hitBoxes.sort((a, b) => a.depth - b.depth);
    this.lastHitBoxes = hitBoxes;

    // 7. Transient Pixel Combat Effects
    for (const fx of this.combatEffects) {
      const a = gridToIso(fx.fromGx, fx.fromGz);
      const b = gridToIso(fx.toGx, fx.toGz);
      const t = Math.min(1, fx.age / fx.duration);
      const x = a.ix + (b.ix - a.ix) * t;
      const y = a.iy + (b.iy - a.iy) * t - 14 - Math.sin(t * Math.PI) * 10;
      ctx.fillStyle = fx.kind === 'melee' ? '#38bdf8' : '#fde047';
      ctx.fillRect(Math.round(x - 3), Math.round(y - 3), 6, 6);
    }

    // 8. Nighttime / Dusk Cozy Warm Golden Streetlamp & Storefront Light Pools!
    if (phase === 'night' || phase === 'dusk') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const intensity = phase === 'night' ? 1.0 : 0.45;
      for (const l of nightLights) {
        const rg = ctx.createRadialGradient(l.ix, l.iy, 3, l.ix, l.iy, l.r);
        rg.addColorStop(0, l.color);
        rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.globalAlpha = intensity;
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(l.ix, l.iy, l.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 8b. Non-Overlapping Foreground Rooftop Signboards (always legible, zero text stacking!)
    rooftopSigns.sort((a, b) => a.priority - b.priority);
    const placedSigns: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const sign of rooftopSigns) {
      const estW = sign.text.length * 10 + 16;
      const estH = 16;
      const sx = sign.ix - estW * 0.5;
      const sy = sign.iy - estH;
      const overlaps = placedSigns.some(
        (p) =>
          sx < p.x + p.w + 4 && sx + estW + 4 > p.x && sy < p.y + p.h + 4 && sy + estH + 4 > p.y,
      );
      if (overlaps && sign.priority > 0) continue;
      placedSigns.push({ x: sx, y: sy, w: estW, h: estH });
      this.drawRooftopSign(ctx, sign.ix, sign.iy, sign.text, sign.color);
    }

    // 9. Foreground AI-Town Pixel Speech Bubbles (always legible ON TOP of buildings!)
    speechRenderQueue.sort((a, b) => a.priority - b.priority);
    for (const sp of speechRenderQueue.slice(0, 5)) {
      this.drawPixelSpeechBubble(ctx, sp.ix, sp.iy, sp.text);
    }

    ctx.restore(); // End camera world transform

    // 10. Screen-Space Atmospheric Day/Night Color Grade Overlay
    const overlayByPhase: Record<DayPhase, string | null> = {
      dawn: 'rgba(255, 190, 120, 0.08)',
      day: null,
      dusk: 'rgba(180, 95, 115, 0.14)',
      night: 'rgba(10, 22, 52, 0.34)',
    };
    const tint = overlayByPhase[phase];
    if (tint) {
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, viewW, viewH);
    }

    // 11. Screen-Space Crisp Pixel Rain or Blizzard Snowflakes
    if (weather === 'rain') {
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.48)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const drop of this.weatherDrops) {
        const sx = drop.x * viewW;
        const sy = drop.y * viewH;
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - 4, sy + 12);
      }
      ctx.stroke();
    } else if (weather === 'blizzard') {
      ctx.fillStyle = 'rgba(241, 248, 255, 0.85)';
      for (const drop of this.weatherDrops) {
        ctx.fillRect(Math.round(drop.x * viewW), Math.round(drop.y * viewH), drop.size, drop.size);
      }
    }

    ctx.restore();
  }

  private drawRooftopSign(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    text: string,
    accentColor: string,
  ): void {
    ctx.font = '700 9px "Noto Sans SC", "PingFang SC", system-ui, sans-serif';
    const tw = Math.ceil(ctx.measureText(text).width);
    const pw = tw + 10;
    const ph = 14;
    const x = Math.round(cx - pw * 0.5);
    const y = Math.round(topY - ph);
    drawRoundedPixelBox(ctx, x, y, pw, ph, 'rgba(15, 23, 42, 0.9)', accentColor);
    ctx.fillStyle = accentColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, Math.round(cx), y + ph * 0.5 + 0.5);
  }

  private drawPixelSpeechBubble(
    ctx: CanvasRenderingContext2D,
    cx: number,
    bottomY: number,
    rawText: string,
  ): void {
    const clean = rawText.trim().slice(0, 34);
    const maxLine = 16;
    const lines =
      clean.length <= maxLine
        ? [clean]
        : [
            clean.slice(0, maxLine),
            `${clean.slice(maxLine, maxLine * 2 - 1)}${clean.length > maxLine * 2 - 1 ? '…' : ''}`,
          ];

    ctx.font = '600 9.5px "Noto Sans SC", "PingFang SC", system-ui, sans-serif';
    const maxW = Math.max(...lines.map((l) => Math.ceil(ctx.measureText(l).width)));
    const bw = Math.max(44, maxW + 14);
    const bh = lines.length === 1 ? 19 : 31;
    const bx = Math.round(cx - bw * 0.5);
    const by = Math.round(bottomY - bh - 5);

    drawRoundedPixelBox(ctx, bx, by, bw, bh, '#fffef7', '#1e293b');
    // Pixel speech pointer tail
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(Math.round(cx - 3), by + bh - 1, 6, 3);
    ctx.fillRect(Math.round(cx - 1), by + bh + 2, 2, 2);
    ctx.fillStyle = '#fffef7';
    ctx.fillRect(Math.round(cx - 2), by + bh - 2, 4, 3);

    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (lines.length === 1) {
      ctx.fillText(lines[0]!, Math.round(cx), by + bh * 0.5 + 0.5);
    } else {
      ctx.fillText(lines[0]!, Math.round(cx), by + 10);
      ctx.fillText(lines[1]!, Math.round(cx), by + 22);
    }
  }

  private drawPixelStreetlamp(ctx: CanvasRenderingContext2D, ix: number, iy: number): void {
    const x = Math.round(ix);
    const y = Math.round(iy);
    // Iron pole
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x - 1, y - 24, 3, 25);
    ctx.fillStyle = '#334155';
    ctx.fillRect(x - 3, y - 1, 7, 3);
    // Lamp top & glowing warm glass bulb
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(x - 4, y - 28, 9, 2);
    ctx.fillStyle =
      this.currentWorldTime.phase === 'night' || this.currentWorldTime.phase === 'dusk'
        ? '#fef08a'
        : '#e2e8f0';
    ctx.fillRect(x - 3, y - 26, 7, 5);
  }

  private drawPixelMineralNode(
    ctx: CanvasRenderingContext2D,
    ix: number,
    iy: number,
    color: string,
    glow: boolean,
  ): void {
    const x = Math.round(ix);
    const y = Math.round(iy);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.fillRect(x - 10, y - 1, 20, 5);
    // Isometric stacked pixel mineral crate / glowing crystal shards
    ctx.fillStyle = '#475569';
    ctx.fillRect(x - 9, y - 8, 18, 8);
    ctx.fillStyle = color;
    ctx.fillRect(x - 6, y - 15, 5, 11);
    ctx.fillRect(x + 1, y - 12, 5, 8);
    if (glow) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 5, y - 14, 2, 4);
    }
  }

  private drawPixelParkAnimal(
    ctx: CanvasRenderingContext2D,
    ix: number,
    iy: number,
    seed: number,
  ): void {
    const x = Math.round(ix);
    const y = Math.round(iy);
    const coat = seed % 2 === 0 ? '#d97706' : '#f1f5f9';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.3)';
    ctx.fillRect(x - 5, y + 1, 10, 3);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x - 6, y - 8, 12, 8);
    ctx.fillStyle = coat;
    ctx.fillRect(x - 5, y - 7, 10, 6);
    ctx.fillRect(x + 3, y - 10, 4, 4); // Cute pixel head
  }

  private drawUrbanGardenBed(ctx: CanvasRenderingContext2D, ix: number, iy: number): void {
    this.fillIsoDiamond(ctx, ix, iy, '#784e2e', '#4d311c');
    ctx.fillStyle = '#4ade80';
    for (let i = -2; i <= 2; i += 1) {
      ctx.fillRect(Math.round(ix + i * 6 - 2), Math.round(iy - 3 + (i % 2) * 3), 4, 4);
    }
  }

  private drawStreetBrazier(
    ctx: CanvasRenderingContext2D,
    ix: number,
    iy: number,
    lit: boolean,
  ): void {
    const x = Math.round(ix);
    const y = Math.round(iy);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.fillRect(x - 7, y + 1, 14, 4);
    ctx.fillStyle = '#334155';
    ctx.fillRect(x - 5, y - 10, 10, 12);
    ctx.fillStyle = '#475569';
    ctx.fillRect(x - 6, y - 12, 12, 3);
    ctx.fillStyle = lit ? '#fb923c' : '#64748b';
    ctx.fillRect(x - 4, y - 10, 8, 3);
  }

  private drawUrbanFence(ctx: CanvasRenderingContext2D, ix: number, iy: number): void {
    const x = Math.round(ix);
    const y = Math.round(iy);
    ctx.fillStyle = '#475569';
    ctx.fillRect(x - 14, y - 10, 28, 3);
    ctx.fillRect(x - 14, y - 4, 28, 2);
    for (let dx = -12; dx <= 12; dx += 6) {
      ctx.fillRect(x + dx, y - 13, 2, 14);
    }
  }

  private emitTelemetry(force: boolean, dt = 0): void {
    if (!this.callbacks.onCameraTelemetry) return;
    if (!force) {
      this.telemetryCooldown -= dt;
      if (this.telemetryCooldown > 0) return;
    }
    this.telemetryCooldown = 0.12;

    const zoomPct = Math.round(this.zoom * 100);
    const lookAt: LookAtTarget | null = this.hoveredEntity
      ? { entity: this.hoveredEntity, distance: 0 }
      : null;
    const lookSig = lookAt ? `${lookAt.entity.kind}:${lookAt.entity.id}` : 'none';
    const sig = `${this.cameraMode}|${zoomPct}|${lookSig}`;
    if (!force && sig === this.lastTelemetrySig) return;
    this.lastTelemetrySig = sig;

    this.callbacks.onCameraTelemetry({
      mode: this.cameraMode,
      isFlying: this.cameraMode === 'overview',
      pointerLocked: false,
      yawDeg: 45,
      altitude: zoomPct,
      lookAt,
    });
  }
}

export { WORLD_HALF_EXTENT, TILE_SIZE };
