import {
  BOUNDARY_RADIUS,
  TILE_SIZE,
  WANTED_REPUTATION_THRESHOLD,
  WORLD_HALF_EXTENT,
  parseDynamicStructureId,
  synthesizeLiveStructureBuildingSpec,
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
import { buildCityLayout, worldToGridFloat, type CityLayoutPlan } from './CityLayout.js';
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
  readonly viewportBounds?: {
    readonly minGx: number;
    readonly maxGx: number;
    readonly minGz: number;
    readonly maxGz: number;
  };
}

export interface VisitorTelemetry {
  readonly active: boolean;
  readonly x: number;
  readonly z: number;
  readonly gx: number;
  readonly gz: number;
  readonly districtName: string;
  readonly nearestAgentId: string | null;
  readonly nearestAgentName: string | null;
  readonly nearestDistance: number | null;
}

export interface WorldSceneCallbacks {
  onSelectEntity?: (entity: SelectedEntity | null) => void;
  onEnterBuilding?: (buildingId: string, linkedStructureId: string | null) => void;
  onWebglFallback?: (reason: string) => void;
  onCameraTelemetry?: (telemetry: CameraTelemetry) => void;
  onVisitorTelemetry?: (visitor: VisitorTelemetry) => void;
  onFollowStopped?: () => void;
}

const CELL = 40; // Crisp logical world pixels per tile (64x40 = 2560x2560px lush pixel metropolis!)
const WORLD_PX = 64 * CELL;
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

const LIVE_STRUCTURE_SPECS: Record<
  BlueprintId,
  {
    asset: PixelAssetKey;
    drawW: number;
    label: string;
    labelColor: string;
    alwaysShowLabel?: boolean;
    warmGlow?: boolean;
  }
> = {
  market_hall: {
    asset: 'b_corp_wide',
    drawW: 170,
    label: '星城交易所',
    labelColor: '#fde047',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  bank: {
    asset: 'b_grand_bank',
    drawW: 184,
    label: '中央银行',
    labelColor: '#93c5fd',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  treasury: {
    asset: 'b_city_hall',
    drawW: 180,
    label: '星城市政厅',
    labelColor: '#fbbf24',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  mint: {
    asset: 'b_corp_hq',
    drawW: 128,
    label: '星城铸币局',
    labelColor: '#5eead4',
    alwaysShowLabel: true,
    warmGlow: true,
  },
  watchtower: {
    asset: 'b_clock_tower',
    drawW: 78,
    label: '城市钟楼',
    labelColor: '#cbd5e1',
    warmGlow: true,
  },
  shelter: {
    asset: 'b_house_red',
    drawW: 96,
    label: '都市民居',
    labelColor: '#e2e8f0',
    warmGlow: true,
  },
  shop_stall: {
    asset: 's_cafe',
    drawW: 102,
    label: '街角商铺',
    labelColor: '#fed7aa',
    warmGlow: true,
  },
  storage: {
    asset: 's_grocery',
    drawW: 96,
    label: '24H 便利店',
    labelColor: '#fca5a5',
    warmGlow: true,
  },
  workbench: {
    asset: 's_studio',
    drawW: 102,
    label: '创客工坊',
    labelColor: '#c4b5fd',
    warmGlow: true,
  },
  price_board: {
    asset: 'p_billboard',
    drawW: 48,
    label: '行情看板',
    labelColor: '#7dd3fc',
    warmGlow: true,
  },
  law_stele: {
    asset: 'p_statue_civic',
    drawW: 42,
    label: '市政雕像',
    labelColor: '#e2e8f0',
  },
  boundary_stone: {
    asset: 'p_info_kiosk',
    drawW: 48,
    label: '街区界标',
    labelColor: '#67e8f9',
    warmGlow: true,
  },
  campfire: {
    asset: 'p_food_cart',
    drawW: 62,
    label: '街头美食摊',
    labelColor: '#fdba74',
    warmGlow: true,
  },
  farm_plot: {
    asset: 'p_flower_box',
    drawW: 54,
    label: '社区花圃',
    labelColor: '#86efac',
  },
  wall: {
    asset: 'p_flower_box',
    drawW: 44,
    label: '街区围栏',
    labelColor: '#cbd5e1',
  },
  gate: {
    asset: 'p_bus_stop',
    drawW: 56,
    label: '街区闸口',
    labelColor: '#cbd5e1',
  },
};

const HOUSE_VARIANTS: readonly PixelAssetKey[] = [
  'b_house_red',
  'b_house_blue',
  'b_house_brown',
  'b_house_wood',
  'b_house_plum',
  'b_townhouse_1',
  'b_townhouse_2',
];
const SHOP_VARIANTS: readonly PixelAssetKey[] = ['s_cafe', 's_bakery', 's_ramen', 's_grocery'];
const STORAGE_VARIANTS: readonly PixelAssetKey[] = ['s_grocery', 's_bakery', 's_cafe'];
const FOOD_CART_VARIANTS: readonly PixelAssetKey[] = [
  'p_food_cart',
  'p_truck_taco',
  'p_truck_pizza',
  'p_truck_icecream',
];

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

function deltaToDir(dx: number, dz: number, fallback: SpriteDirection): SpriteDirection {
  if (Math.abs(dx) < 0.005 && Math.abs(dz) < 0.005) return fallback;
  if (Math.abs(dx) >= Math.abs(dz)) {
    return dx >= 0 ? 'right' : 'left';
  }
  return dz >= 0 ? 'down' : 'up';
}

function facingToDir(facing: number): SpriteDirection {
  return deltaToDir(Math.sin(facing), Math.cos(facing), 'down');
}

function classifyDistrictLabel(gx: number, gz: number): string {
  if (gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48) {
    if (gx <= 31 && gz <= 31) return '金融中心';
    if (gx > 31 && gz <= 31) return '市政医疗区';
    if (gx <= 31 && gz > 31) return '商业步行街';
    return '中央公园';
  }
  return '梧桐住宅与运河区';
}

function drawPixelBox(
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
  ctx.fillStyle = border;
  ctx.fillRect(rx + 1, ry, rw - 2, rh);
  ctx.fillRect(rx, ry + 1, rw, rh - 2);
  ctx.fillStyle = fill;
  ctx.fillRect(rx + 2, ry + 2, rw - 4, rh - 4);
}

/**
 * 60fps 2.5D Three-Quarter Top-Down Modern Pixel Metropolis Engine (`WORLD · 像素星城`).
 * Unified 1:1 human-scale MIT pixel art (`Modern.png` + `32x32folk.png`), zero React imports,
 * zero WebGL requirement, razor-sharp `imageSmoothingEnabled = false` rendering.
 */
export class WorldScene {
  private readonly container: HTMLElement;
  private readonly callbacks: WorldSceneCallbacks;
  private readonly assets: PixelAssetStore;

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubAssets: (() => void) | null = null;

  // Offscreen cached 2560x2560 ground layer (grass, pavers, cobble, asphalt roads, crosswalks, canals, sports courts)
  private groundCache: HTMLCanvasElement | null = null;
  private groundCacheDirty = true;

  // Live world state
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

  private selectedEntity: SelectedEntity | null = null;
  private hoveredEntity: SelectedEntity | null = null;
  private ownedAgentIds = new Set<string>();
  private followAgentId: string | null = null;

  // Camera state in logical world pixel space (center point + zoom)
  private camX = 31.5 * CELL;
  private camY = 31.5 * CELL;
  private targetCamX = 31.5 * CELL;
  private targetCamY = 31.5 * CELL;
  private zoom = 1.08;
  private targetZoom = 1.08;
  private cameraMode: CameraMode = 'fps';

  // Pointer & keyboard controls
  private dragging = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerMoved = false;
  private readonly pressedKeys = new Set<string>();
  private lastHitBoxes: HitBox[] = [];

  private readonly weatherDrops: WeatherDrop[] = [];
  private telemetryCooldown = 0;
  private lastTelemetrySig = '';
  private lastVisitorSig = '';
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private disposed = false;

  // Lightweight playable Pixel Visitor Avatar state (walks streets + chats live with AI residents!)
  private visitorActive = false;
  private visitorName = '星城访客';
  private visitorFolkIndex = 6;
  private visitorGx = 31.5;
  private visitorGz = 34.4;
  private visitorDestGx: number | null = null;
  private visitorDestGz: number | null = null;
  private visitorPath: Array<{ gx: number; gz: number }> = [];
  private pendingEnterBuilding: { buildingId: string; linkedStructureId: string | null } | null =
    null;
  private visitorDir: SpriteDirection = 'down';
  private visitorWalkPhase = 0;
  private visitorIsMoving = false;
  private visitorSpeech: { text: string; expiresAtSec: number } | null = null;
  private localAgentSpeeches = new Map<string, { text: string; expiresAtSec: number }>();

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

    for (let i = 0; i < 120; i += 1) {
      this.weatherDrops.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.14 + Math.random() * 0.16,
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
      this.targetZoom = 0.62;
      this.centerOnDowntown(false);
    } else if (this.cameraMode === 'fps') {
      this.followAgentId = null;
      this.targetZoom = 1.12;
    } else if (this.cameraMode === 'spectate_tps') {
      this.targetZoom = 1.45;
    } else if (this.cameraMode === 'spectate_fps') {
      this.targetZoom = 1.85;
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

  toggleFlight(): void {
    if (this.targetZoom < 0.9) {
      this.targetZoom = 1.2;
      this.cameraMode = this.followAgentId ? 'spectate_tps' : 'fps';
    } else {
      this.targetZoom = 0.65;
      this.followAgentId = null;
      this.cameraMode = 'overview';
      this.callbacks.onFollowStopped?.();
    }
    this.emitTelemetry(true);
  }

  zoomBy(delta: number): void {
    this.targetZoom = Math.max(0.5, Math.min(2.2, this.targetZoom + delta));
    if (!this.followAgentId) {
      this.cameraMode = this.targetZoom < 0.8 ? 'overview' : 'fps';
    }
    this.emitTelemetry(true);
  }

  requestPointerLock(): void {
    this.zoomBy(0.22);
  }

  exitPointerLock(): void {
    // Not used in 2.5D pixel town
  }

  setFollowAgent(agentId: string | null): void {
    this.followAgentId = agentId;
    if (agentId) {
      this.cameraMode = 'spectate_tps';
      this.targetZoom = Math.max(1.35, Math.min(1.75, this.targetZoom));
      const rec = this.agents.get(agentId);
      if (rec) {
        this.targetCamX = rec.curGx * CELL + 100 / this.targetZoom;
        this.targetCamY = rec.curGz * CELL;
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
    this.targetCamX = gx * CELL;
    this.targetCamY = gz * CELL;
    this.targetZoom = Math.max(1.05, this.targetZoom);
    this.clampCamera();
    this.emitTelemetry(true);
  }

  resetCamera(): void {
    this.followAgentId = null;
    this.cameraMode = 'fps';
    this.targetZoom = 1.08;
    this.centerOnDowntown(false);
    this.emitTelemetry(true);
  }

  setVisitorMode(active: boolean, visitorName?: string, folkIndex?: number): void {
    if (visitorName !== undefined) {
      this.visitorName = visitorName.trim() || '星城访客';
    }
    if (folkIndex !== undefined) {
      this.visitorFolkIndex = ((folkIndex % 8) + 8) % 8;
    }
    const wasActive = this.visitorActive;
    this.visitorActive = active;

    if (active && !wasActive) {
      this.followAgentId = null;
      this.visitorDestGx = null;
      this.visitorDestGz = null;
      this.visitorPath = [];
      this.pendingEnterBuilding = null;
      // Spawn cleanly near current camera center on a verified open walkable tile (never inside building walls or water!)
      const candGx = Math.max(4, Math.min(60, this.camX / CELL));
      const candGz = Math.max(4, Math.min(60, this.camY / CELL));
      const safeStart = this.findNearestWalkableVisitorPoint(candGx, candGz);
      this.visitorGx = safeStart.gx;
      this.visitorGz = safeStart.gz;
      this.targetZoom = 1.32;
      this.targetCamX = this.visitorGx * CELL;
      this.targetCamY = this.visitorGz * CELL;
      this.clampCamera();
    } else if (!active) {
      this.visitorDestGx = null;
      this.visitorDestGz = null;
      this.visitorPath = [];
      this.pendingEnterBuilding = null;
      this.visitorIsMoving = false;
      this.visitorSpeech = null;
    }
    this.emitVisitorTelemetry(true);
    this.emitTelemetry(true);
  }

  setVisitorName(name: string): void {
    this.visitorName = name.trim() || '星城访客';
  }

  setVisitorSpeech(text: string, durationSec = 5.5): void {
    const clean = text.trim();
    if (!clean) return;
    this.visitorSpeech = { text: clean, expiresAtSec: this.elapsedSec + durationSec };
  }

  pushTemporaryAgentSpeech(agentId: string, text: string, durationSec = 7.5): void {
    const clean = text.trim();
    if (!clean) return;
    this.localAgentSpeeches.set(agentId, {
      text: clean,
      expiresAtSec: this.elapsedSec + durationSec,
    });
  }

  walkVisitorNearWorld(wx: number, wz: number): void {
    if (!this.visitorActive) return;
    const gridSize = this.terrain?.gridSize ?? 64;
    const { gx, gz } = worldToGridFloat(wx, wz, gridSize);
    this.pendingEnterBuilding = null;
    this.routeVisitorTo(gx, gz + 1.1);
  }

  /** Instantly rides Star City Metro to a destination tile (cleanly placing Visitor & camera at the station plaza!) */
  teleportToStationTile(gx: number, gz: number): void {
    const safe = this.findNearestWalkableVisitorPoint(gx + 0.5, gz + 0.5);
    if (this.visitorActive) {
      this.visitorGx = safe.gx;
      this.visitorGz = safe.gz;
      this.visitorPath = [];
      this.visitorDestGx = null;
      this.visitorDestGz = null;
      this.pendingEnterBuilding = null;
      this.visitorIsMoving = false;
      this.emitVisitorTelemetry(true);
    }
    this.followAgentId = null;
    this.targetCamX = safe.gx * CELL;
    this.targetCamY = safe.gz * CELL;
    this.targetZoom = Math.max(this.targetZoom, 1.12);
    this.clampCamera();
    this.emitTelemetry(true);
  }

  private isSolidGridTile(ix: number, iz: number): boolean {
    const layout = this.cityLayout;
    if (!layout) return false;
    if (ix < 2 || iz < 2 || ix >= layout.gridSize - 2 || iz >= layout.gridSize - 2) return true;
    return layout.solidGrid[iz * layout.gridSize + ix] === 1;
  }

  /**
   * True circular-clearance collision test for Visitor Avatar (`radius = 0.24` tiles)
   * against all 48 buildings, Mirror Pond, East Canal, Roundabout Fountain, food trucks & blocking structures!
   */
  private isWalkableVisitorTile(gx: number, gz: number): boolean {
    const r = 0.24;
    return (
      !this.isSolidGridTile(Math.floor(gx - r), Math.floor(gz - r)) &&
      !this.isSolidGridTile(Math.floor(gx + r), Math.floor(gz - r)) &&
      !this.isSolidGridTile(Math.floor(gx - r), Math.floor(gz + r)) &&
      !this.isSolidGridTile(Math.floor(gx + r), Math.floor(gz + r))
    );
  }

  private findNearestWalkableVisitorPoint(gx: number, gz: number): { gx: number; gz: number } {
    if (this.isWalkableVisitorTile(gx, gz)) return { gx, gz };
    const baseX = Math.floor(gx);
    const baseZ = Math.floor(gz);
    for (let rad = 1; rad <= 8; rad += 1) {
      for (let dz = -rad; dz <= rad; dz += 1) {
        for (let dx = -rad; dx <= rad; dx += 1) {
          if (Math.abs(dx) !== rad && Math.abs(dz) !== rad) continue;
          const tx = baseX + dx + 0.5;
          const tz = baseZ + dz + 0.5;
          if (this.isWalkableVisitorTile(tx, tz)) return { gx: tx, gz: tz };
        }
      }
    }
    return { gx: 31.5, gz: 34.5 };
  }

  /** Fast 64x64 8-directional A* with anti-corner-cutting so Visitor walks smoothly AROUND buildings & ponds! */
  private routeVisitorTo(targetGx: number, targetGz: number): void {
    const layout = this.cityLayout;
    if (!layout) return;
    const g = layout.gridSize;
    const goalPt = this.findNearestWalkableVisitorPoint(
      Math.max(3, Math.min(g - 3, targetGx)),
      Math.max(3, Math.min(g - 3, targetGz)),
    );
    const startIx = Math.max(2, Math.min(g - 3, Math.floor(this.visitorGx)));
    const startIz = Math.max(2, Math.min(g - 3, Math.floor(this.visitorGz)));
    const goalIx = Math.max(2, Math.min(g - 3, Math.floor(goalPt.gx)));
    const goalIz = Math.max(2, Math.min(g - 3, Math.floor(goalPt.gz)));

    if (startIx === goalIx && startIz === goalIz) {
      this.visitorPath = [{ gx: goalPt.gx, gz: goalPt.gz }];
      this.visitorDestGx = goalPt.gx;
      this.visitorDestGz = goalPt.gz;
      return;
    }

    const total = g * g;
    const startIdx = startIz * g + startIx;
    const goalIdx = goalIz * g + goalIx;
    const gScore = new Float32Array(total);
    gScore.fill(Infinity);
    const fScore = new Float32Array(total);
    fScore.fill(Infinity);
    const cameFrom = new Int32Array(total);
    cameFrom.fill(-1);
    const closed = new Uint8Array(total);
    const inOpen = new Uint8Array(total);
    const open: number[] = [startIdx];

    const heur = (ax: number, az: number, bx: number, bz: number): number => {
      const dx = Math.abs(ax - bx);
      const dz = Math.abs(az - bz);
      return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
    };

    gScore[startIdx] = 0;
    fScore[startIdx] = heur(startIx, startIz, goalIx, goalIz);
    inOpen[startIdx] = 1;

    const dirs: ReadonlyArray<readonly [number, number, number]> = [
      [1, 0, 1],
      [-1, 0, 1],
      [0, 1, 1],
      [0, -1, 1],
      [1, 1, Math.SQRT2],
      [1, -1, Math.SQRT2],
      [-1, 1, Math.SQRT2],
      [-1, -1, Math.SQRT2],
    ];

    let found = false;
    while (open.length > 0) {
      let bestPos = 0;
      let bestF = fScore[open[0]!] ?? Infinity;
      for (let i = 1; i < open.length; i += 1) {
        const fi = fScore[open[i]!] ?? Infinity;
        if (fi < bestF) {
          bestF = fi;
          bestPos = i;
        }
      }
      const cur = open[bestPos]!;
      open[bestPos] = open[open.length - 1]!;
      open.pop();
      inOpen[cur] = 0;

      if (cur === goalIdx) {
        found = true;
        break;
      }
      closed[cur] = 1;

      const cx = cur % g;
      const cz = Math.floor(cur / g);
      const curG = gScore[cur] ?? Infinity;

      for (const [dx, dz, cost] of dirs) {
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 2 || nz < 2 || nx >= g - 2 || nz >= g - 2) continue;
        const nIdx = nz * g + nx;
        if (closed[nIdx] === 1 || layout.solidGrid[nIdx] === 1) continue;
        if (dx !== 0 && dz !== 0) {
          if (
            layout.solidGrid[cz * g + (cx + dx)] === 1 ||
            layout.solidGrid[(cz + dz) * g + cx] === 1
          ) {
            continue;
          }
        }
        const tentG = curG + cost;
        if (tentG < (gScore[nIdx] ?? Infinity)) {
          cameFrom[nIdx] = cur;
          gScore[nIdx] = tentG;
          fScore[nIdx] = tentG + heur(nx, nz, goalIx, goalIz);
          if (inOpen[nIdx] === 0) {
            open.push(nIdx);
            inOpen[nIdx] = 1;
          }
        }
      }
    }

    if (!found) return;

    const rev: Array<{ gx: number; gz: number }> = [];
    let cursor = goalIdx;
    while (cursor !== startIdx && cursor >= 0) {
      rev.push({ gx: (cursor % g) + 0.5, gz: Math.floor(cursor / g) + 0.5 });
      cursor = cameFrom[cursor] ?? -1;
    }
    rev.reverse();
    if (rev.length > 0) {
      rev[rev.length - 1] = { gx: goalPt.gx, gz: goalPt.gz };
    }
    this.visitorPath = rev;
    this.visitorDestGx = goalPt.gx;
    this.visitorDestGz = goalPt.gz;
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
    // Frame the iconic Central Roundabout + Grand Bank + Commercial High Street + City Hall + Central Park!
    this.targetCamX = (this.cityLayout?.centerGx ?? 31.5) * CELL;
    this.targetCamY = (this.cityLayout?.centerGz ?? 31.5) * CELL;
    this.clampCamera();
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

    this.activeSpeeches.clear();
    for (const s of state.speeches) {
      const prev = this.activeSpeeches.get(s.agentId);
      if (!prev || s.tick >= prev.tick) {
        this.activeSpeeches.set(s.agentId, s);
      }
    }

    for (const id of this.agents.keys()) {
      if (!state.agents.has(id)) {
        this.agents.delete(id);
      }
    }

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
          dir: facingToDir(agent.facing),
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
        existing.dir = moved ? deltaToDir(dx, dz, existing.dir) : facingToDir(agent.facing);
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

  private bakeGroundCache(): void {
    const layout = this.cityLayout;
    if (!layout) return;

    if (!this.groundCache) {
      this.groundCache = document.createElement('canvas');
      this.groundCache.width = WORLD_PX;
      this.groundCache.height = WORLD_PX;
    }
    const gctx = this.groundCache.getContext('2d');
    if (!gctx) return;

    gctx.imageSmoothingEnabled = false;
    gctx.fillStyle = '#5da24d';
    gctx.fillRect(0, 0, WORLD_PX, WORLD_PX);

    const imgGrass = this.assets.get('g_grass');
    const imgCobble = this.assets.get('g_cobble');
    const imgPaver = this.assets.get('g_paver');
    const imgAsphalt = this.assets.get('g_asphalt');
    const imgCwV = this.assets.get('g_crosswalk_v');
    const imgCwH = this.assets.get('g_crosswalk_h');

    const { gridSize, surfaces } = layout;
    const isRoadLike = (gx: number, gz: number): boolean => {
      if (gx < 0 || gz < 0 || gx >= gridSize || gz >= gridSize) return false;
      const s = surfaces[gz * gridSize + gx];
      return (
        s === 'road_h' ||
        s === 'road_v' ||
        s === 'road_cross' ||
        s === 'bridge_h' ||
        s === 'bridge_v'
      );
    };

    // Pass 1: Base Terrain & Urban Surfaces (crisp tiled textures!)
    for (let gz = 0; gz < gridSize; gz += 1) {
      for (let gx = 0; gx < gridSize; gx += 1) {
        const surf = surfaces[gz * gridSize + gx]!;
        const x = gx * CELL;
        const y = gz * CELL;

        if (surf === 'grass') {
          if (imgGrass) {
            gctx.drawImage(imgGrass, x, y, CELL, CELL);
          } else {
            gctx.fillStyle = (gx + gz) % 2 === 0 ? '#68ad56' : '#62a451';
            gctx.fillRect(x, y, CELL, CELL);
          }
          // Subtle decorative park wildflowers
          if ((gx * 17 + gz * 31) % 19 === 0) {
            gctx.fillStyle = '#fef08a';
            gctx.fillRect(x + 12, y + 14, 3, 3);
            gctx.fillStyle = '#f472b6';
            gctx.fillRect(x + 26, y + 24, 3, 3);
          }
        } else if (surf === 'paver') {
          if (imgPaver) {
            gctx.drawImage(imgPaver, x, y, CELL, CELL);
          } else {
            gctx.fillStyle = '#dbd3c5';
            gctx.fillRect(x, y, CELL, CELL);
          }
          // Crisp light mortar tile line
          gctx.strokeStyle = 'rgba(120, 113, 102, 0.22)';
          gctx.lineWidth = 1;
          gctx.strokeRect(x + 0.5, y + 0.5, CELL - 1, CELL - 1);
        } else if (surf === 'cobble') {
          if (imgCobble) {
            gctx.drawImage(imgCobble, x, y, CELL, CELL);
          } else {
            gctx.fillStyle = '#a8a29e';
            gctx.fillRect(x, y, CELL, CELL);
          }
        } else if (surf === 'water') {
          // Smooth HD-2D sapphire water depth gradient (zero harsh checkerboard mosaic!)
          const landN = gz > 0 && surfaces[(gz - 1) * gridSize + gx] !== 'water';
          const landS = gz < gridSize - 1 && surfaces[(gz + 1) * gridSize + gx] !== 'water';
          const landW = gx > 0 && surfaces[gz * gridSize + (gx - 1)] !== 'water';
          const landE = gx < gridSize - 1 && surfaces[gz * gridSize + (gx + 1)] !== 'water';

          const waterGrad = gctx.createLinearGradient(x, y, x, y + CELL);
          waterGrad.addColorStop(0, landN ? '#1a5982' : '#1e6e9b');
          waterGrad.addColorStop(0.55, '#2580b0');
          waterGrad.addColorStop(1, landS ? '#2c8fc0' : '#2175a3');
          gctx.fillStyle = waterGrad;
          gctx.fillRect(x, y, CELL, CELL);

          // Soft sunlit turquoise caustic ripple strokes
          const ripplePhase = (gx * 11 + gz * 17) % 5;
          gctx.fillStyle = 'rgba(186, 230, 253, 0.22)';
          gctx.fillRect(x + 4 + ripplePhase * 3, y + 14, 14, 2);
          gctx.fillStyle = 'rgba(125, 211, 252, 0.16)';
          gctx.fillRect(x + 14 + ripplePhase * 2, y + 28, 12, 2);

          // Crisp 2.5D carved ashlar stone quay embankment walls wherever land borders water!
          if (landN) {
            gctx.fillStyle = '#e2dcd2';
            gctx.fillRect(x, y, CELL, 4);
            gctx.fillStyle = '#b4aba0';
            gctx.fillRect(x, y + 4, CELL, 2);
            gctx.fillStyle = '#738294';
            gctx.fillRect(x, y + 6, CELL, 6);
            // Ashlar stone block joints along vertical quay face
            gctx.fillStyle = '#536172';
            for (let sx = 0; sx < CELL; sx += 10) {
              gctx.fillRect(x + sx, y + 6, 1, 6);
            }
            // Soft ambient occlusion water shadow under stone ledge
            gctx.fillStyle = 'rgba(10, 25, 47, 0.34)';
            gctx.fillRect(x, y + 12, CELL, 4);
          }
          if (landS) {
            gctx.fillStyle = 'rgba(186, 230, 253, 0.28)';
            gctx.fillRect(x, y + CELL - 6, CELL, 2);
            gctx.fillStyle = '#b4aba0';
            gctx.fillRect(x, y + CELL - 4, CELL, 1);
            gctx.fillStyle = '#e2dcd2';
            gctx.fillRect(x, y + CELL - 3, CELL, 3);
          }
          if (landW) {
            gctx.fillStyle = '#d6cfc3';
            gctx.fillRect(x, y, 3, CELL);
            gctx.fillStyle = '#7c8b9c';
            gctx.fillRect(x + 3, y, 2, CELL);
            gctx.fillStyle = 'rgba(10, 25, 47, 0.22)';
            gctx.fillRect(x + 5, y, 2, CELL);
          }
          if (landE) {
            gctx.fillStyle = 'rgba(186, 230, 253, 0.2)';
            gctx.fillRect(x + CELL - 6, y, 1, CELL);
            gctx.fillStyle = '#7c8b9c';
            gctx.fillRect(x + CELL - 5, y, 2, CELL);
            gctx.fillStyle = '#d6cfc3';
            gctx.fillRect(x + CELL - 3, y, 3, CELL);
          }
        } else if (
          surf === 'road_h' ||
          surf === 'road_v' ||
          surf === 'road_cross' ||
          surf === 'bridge_h' ||
          surf === 'bridge_v'
        ) {
          if (imgAsphalt) {
            gctx.drawImage(imgAsphalt, x, y, CELL, CELL);
          } else {
            gctx.fillStyle = '#534f57';
            gctx.fillRect(x, y, CELL, CELL);
          }

          // Crisp beige concrete sidewalk curb edges where road meets non-road!
          const curbTop = '#ded5c8';
          const curbEdge = '#8f887f';
          if (!isRoadLike(gx, gz - 1)) {
            gctx.fillStyle = curbTop;
            gctx.fillRect(x, y, CELL, 3);
            gctx.fillStyle = curbEdge;
            gctx.fillRect(x, y + 3, CELL, 1);
          }
          if (!isRoadLike(gx, gz + 1)) {
            gctx.fillStyle = curbEdge;
            gctx.fillRect(x, y + CELL - 4, CELL, 1);
            gctx.fillStyle = curbTop;
            gctx.fillRect(x, y + CELL - 3, CELL, 3);
          }
          if (!isRoadLike(gx - 1, gz)) {
            gctx.fillStyle = curbTop;
            gctx.fillRect(x, y, 3, CELL);
          }
          if (!isRoadLike(gx + 1, gz)) {
            gctx.fillStyle = curbTop;
            gctx.fillRect(x + CELL - 3, y, 3, CELL);
          }

          // Carved 2.5D stone bridge parapets with masonry balusters over canal water
          if (surf === 'bridge_h') {
            gctx.fillStyle = '#e5ded2';
            gctx.fillRect(x, y, CELL, 5);
            gctx.fillRect(x, y + CELL - 5, CELL, 5);
            gctx.fillStyle = '#8b8378';
            gctx.fillRect(x, y + 5, CELL, 2);
            gctx.fillRect(x, y + CELL - 7, CELL, 2);
            gctx.fillStyle = '#f8fafc';
            gctx.fillRect(x + 4, y + 1, 5, 3);
            gctx.fillRect(x + CELL - 9, y + 1, 5, 3);
            gctx.fillRect(x + 4, y + CELL - 4, 5, 3);
            gctx.fillRect(x + CELL - 9, y + CELL - 4, 5, 3);
          } else if (surf === 'bridge_v') {
            gctx.fillStyle = '#e5ded2';
            gctx.fillRect(x, y, 5, CELL);
            gctx.fillRect(x + CELL - 5, y, 5, CELL);
            gctx.fillStyle = '#8b8378';
            gctx.fillRect(x + 5, y, 2, CELL);
            gctx.fillRect(x + CELL - 7, y, 2, CELL);
          }

          // Clean lane markings & zebra crosswalks (keep Central Roundabout circle clean!)
          const distCenter = Math.hypot(gx + 0.5 - 31.5, gz + 0.5 - 31.5);
          const nearRoundabout = distCenter < 3.15;
          const adjCrossN = gz > 0 && surfaces[(gz - 1) * gridSize + gx] === 'road_cross';
          const adjCrossS =
            gz < gridSize - 1 && surfaces[(gz + 1) * gridSize + gx] === 'road_cross';
          const adjCrossW = gx > 0 && surfaces[gz * gridSize + (gx - 1)] === 'road_cross';
          const adjCrossE =
            gx < gridSize - 1 && surfaces[gz * gridSize + (gx + 1)] === 'road_cross';
          const atRoundaboutCross =
            (gx >= 30 && gx <= 32 && (gz === 28 || gz === 34)) ||
            (gz >= 30 && gz <= 32 && (gx === 28 || gx === 34));

          if (
            !nearRoundabout &&
            (surf === 'road_v' || surf === 'bridge_v') &&
            (adjCrossN || adjCrossS || atRoundaboutCross)
          ) {
            if (imgCwH) gctx.drawImage(imgCwH, x + 2, y + 6, CELL - 4, CELL - 12);
            // Crisp white stop bar + yellow tactile curb strip on approaching right-hand lane
            gctx.fillStyle = '#f8fafc';
            if ((adjCrossS || gz === 28) && gx <= 31) {
              gctx.fillRect(x + 4, y + 2, CELL - 8, 3);
            }
            if ((adjCrossN || gz === 34) && gx >= 31) {
              gctx.fillRect(x + 4, y + CELL - 5, CELL - 8, 3);
            }
            if (gx === 15 || gx === 47) {
              gctx.fillRect(x + 4, y + 2, CELL - 8, 3);
            } else if (gx === 16 || gx === 48) {
              gctx.fillRect(x + 4, y + CELL - 5, CELL - 8, 3);
            }
          } else if (
            !nearRoundabout &&
            (surf === 'road_h' || surf === 'bridge_h') &&
            (adjCrossW || adjCrossE || atRoundaboutCross)
          ) {
            if (imgCwV) gctx.drawImage(imgCwV, x + 6, y + 2, CELL - 12, CELL - 4);
            gctx.fillStyle = '#f8fafc';
            if ((adjCrossE || gx === 28) && gz >= 31) {
              gctx.fillRect(x + 2, y + 4, 3, CELL - 8);
            }
            if ((adjCrossW || gx === 34) && gz <= 31) {
              gctx.fillRect(x + CELL - 5, y + 4, 3, CELL - 8);
            }
            if (gz === 16 || gz === 48) {
              gctx.fillRect(x + 2, y + 4, 3, CELL - 8);
            } else if (gz === 15 || gz === 47) {
              gctx.fillRect(x + CELL - 5, y + 4, 3, CELL - 8);
            }
          } else if (!nearRoundabout && (surf === 'road_h' || surf === 'bridge_h')) {
            if (gz === 31) {
              // Double solid golden-amber center divider on 3-tile Grand Boulevard
              gctx.fillStyle = '#f5c43d';
              gctx.fillRect(x, y + Math.floor(CELL * 0.5) - 3, CELL, 2);
              gctx.fillRect(x, y + Math.floor(CELL * 0.5) + 1, CELL, 2);
            } else if (gz === 30 || gz === 32) {
              // Subtle dashed white lane edge stripe + directional road arrows every 9 tiles
              gctx.fillStyle = 'rgba(241, 245, 249, 0.36)';
              if (gz === 30) gctx.fillRect(x + 10, y + CELL - 2, 16, 1.5);
              else gctx.fillRect(x + 10, y + 1, 16, 1.5);
              if (
                gx % 9 === 4 &&
                gx > 5 &&
                gx < 58 &&
                Math.abs(gx - 15.5) > 2 &&
                Math.abs(gx - 47.5) > 2
              ) {
                const dirR = gz === 32;
                gctx.fillStyle = 'rgba(241, 245, 249, 0.55)';
                const ay = y + Math.floor(CELL * 0.5);
                gctx.fillRect(x + 10, ay - 1.5, 16, 3);
                gctx.beginPath();
                if (dirR) {
                  gctx.moveTo(x + 31, ay);
                  gctx.lineTo(x + 24, ay - 5);
                  gctx.lineTo(x + 24, ay + 5);
                } else {
                  gctx.moveTo(x + 5, ay);
                  gctx.lineTo(x + 12, ay - 5);
                  gctx.lineTo(x + 12, ay + 5);
                }
                gctx.closePath();
                gctx.fill();
              }
            } else if (gz === 15 || gz === 47) {
              // Dashed yellow divider between the 2 lanes of Inner Ring Road
              gctx.fillStyle = '#facc15';
              gctx.fillRect(x + 8, y + CELL - 2, 20, 2);
            }
            // Cast-iron manhole covers & storm drain grates for authentic urban asphalt texture
            if ((gx * 13 + gz * 7) % 17 === 0 && surf === 'road_h') {
              gctx.fillStyle = '#333942';
              gctx.beginPath();
              gctx.arc(x + 20, y + 20, 5.5, 0, Math.PI * 2);
              gctx.fill();
              gctx.strokeStyle = '#64748b';
              gctx.lineWidth = 1;
              gctx.stroke();
            }
          } else if (!nearRoundabout && (surf === 'road_v' || surf === 'bridge_v')) {
            if (gx === 31) {
              gctx.fillStyle = '#f5c43d';
              gctx.fillRect(x + Math.floor(CELL * 0.5) - 3, y, 2, CELL);
              gctx.fillRect(x + Math.floor(CELL * 0.5) + 1, y, 2, CELL);
            } else if (gx === 30 || gx === 32) {
              gctx.fillStyle = 'rgba(241, 245, 249, 0.36)';
              if (gx === 30) gctx.fillRect(x + CELL - 2, y + 10, 1.5, 16);
              else gctx.fillRect(x + 1, y + 10, 1.5, 16);
              if (
                gz % 9 === 4 &&
                gz > 5 &&
                gz < 58 &&
                Math.abs(gz - 15.5) > 2 &&
                Math.abs(gz - 47.5) > 2
              ) {
                const dirD = gx === 30;
                gctx.fillStyle = 'rgba(241, 245, 249, 0.55)';
                const ax = x + Math.floor(CELL * 0.5);
                gctx.fillRect(ax - 1.5, y + 10, 3, 16);
                gctx.beginPath();
                if (dirD) {
                  gctx.moveTo(ax, y + 31);
                  gctx.lineTo(ax - 5, y + 24);
                  gctx.lineTo(ax + 5, y + 24);
                } else {
                  gctx.moveTo(ax, y + 5);
                  gctx.lineTo(ax - 5, y + 12);
                  gctx.lineTo(ax + 5, y + 12);
                }
                gctx.closePath();
                gctx.fill();
              }
            } else if (gx === 15 || gx === 47) {
              gctx.fillStyle = '#facc15';
              gctx.fillRect(x + CELL - 2, y + 8, 2, 20);
            }
          }
        }
      }
    }

    // Pass 1b: Seamless Hand-Crafted Central Traffic Roundabout right at (31.5, 31.5)!
    {
      const rcx = 31.5 * CELL;
      const rcy = 31.5 * CELL;
      // Outer beige curb apron connecting smoothly into all 4 corner sidewalks
      gctx.fillStyle = '#ded5c8';
      gctx.beginPath();
      gctx.arc(rcx, rcy, 110, 0, Math.PI * 2);
      gctx.fill();

      // Seamless circular asphalt ring matching our speckled asphalt surface
      gctx.save();
      gctx.beginPath();
      gctx.arc(rcx, rcy, 104, 0, Math.PI * 2);
      gctx.clip();
      if (imgAsphalt) {
        for (let ty = 28; ty <= 34; ty += 1) {
          for (let tx = 28; tx <= 34; tx += 1) {
            gctx.drawImage(imgAsphalt, tx * CELL, ty * CELL, CELL, CELL);
          }
        }
      } else {
        gctx.fillStyle = '#534f57';
        gctx.fillRect(rcx - 108, rcy - 108, 216, 216);
      }
      gctx.restore();

      // Re-open seamless straight road entries into the roundabout (removes outer curb ring inside the 4 avenues!)
      const openStrip = (ox: number, oy: number, ow: number, oh: number): void => {
        gctx.save();
        gctx.beginPath();
        gctx.rect(ox, oy, ow, oh);
        gctx.clip();
        if (imgAsphalt) {
          for (let ty = 28; ty <= 34; ty += 1) {
            for (let tx = 28; tx <= 34; tx += 1) {
              gctx.drawImage(imgAsphalt, tx * CELL, ty * CELL, CELL, CELL);
            }
          }
        } else {
          gctx.fillStyle = '#534f57';
          gctx.fillRect(ox, oy, ow, oh);
        }
        gctx.restore();
      };
      openStrip(30 * CELL + 3, 29 * CELL, 3 * CELL - 6, 5 * CELL);
      openStrip(29 * CELL, 30 * CELL + 3, 5 * CELL, 3 * CELL - 6);

      // Crisp circular dashed white lane marking inside the roundabout
      gctx.save();
      gctx.strokeStyle = 'rgba(241, 245, 249, 0.78)';
      gctx.lineWidth = 2.5;
      gctx.setLineDash([12, 10]);
      gctx.beginPath();
      gctx.arc(rcx, rcy, 79, 0, Math.PI * 2);
      gctx.stroke();
      gctx.restore();

      // Central Landscaped Circular Plaza Island (shadow + stone curb + cobblestone apron + emerald flowerbed!)
      gctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
      gctx.beginPath();
      gctx.arc(rcx, rcy + 3, 55, 0, Math.PI * 2);
      gctx.fill();

      gctx.fillStyle = '#ded5c8';
      gctx.beginPath();
      gctx.arc(rcx, rcy, 53, 0, Math.PI * 2);
      gctx.fill();

      gctx.save();
      gctx.beginPath();
      gctx.arc(rcx, rcy, 47, 0, Math.PI * 2);
      gctx.clip();
      if (imgCobble) {
        for (let ty = 30; ty <= 33; ty += 1) {
          for (let tx = 30; tx <= 33; tx += 1) {
            gctx.drawImage(imgCobble, tx * CELL, ty * CELL, CELL, CELL);
          }
        }
      } else {
        gctx.fillStyle = '#a8a29e';
        gctx.fillRect(rcx - 50, rcy - 50, 100, 100);
      }
      gctx.restore();

      gctx.fillStyle = '#5fa74e';
      gctx.beginPath();
      gctx.arc(rcx, rcy, 33, 0, Math.PI * 2);
      gctx.fill();
      gctx.strokeStyle = '#d6ccbc';
      gctx.lineWidth = 2;
      gctx.stroke();

      // Painted curbside Yellow Transit Bus Bays in front of all 4 Bus Stop Shelters!
      const busBays: ReadonlyArray<{ gx: number; gz: number }> = [
        { gx: 25.8, gz: 32.35 },
        { gx: 36.8, gz: 30.62 },
        { gx: 23.5, gz: 15.46 },
        { gx: 39.5, gz: 48.54 },
      ];
      gctx.save();
      gctx.strokeStyle = 'rgba(250, 204, 21, 0.78)';
      gctx.lineWidth = 2;
      gctx.setLineDash([7, 5]);
      gctx.font = 'bold 9px monospace';
      gctx.textAlign = 'center';
      gctx.textBaseline = 'middle';
      for (const bay of busBays) {
        const bx = bay.gx * CELL - 42;
        const by = bay.gz * CELL - 13;
        gctx.fillStyle = 'rgba(250, 204, 21, 0.08)';
        gctx.fillRect(bx, by, 84, 26);
        gctx.strokeRect(bx, by, 84, 26);
        gctx.fillStyle = 'rgba(250, 204, 21, 0.72)';
        gctx.fillText('BUS BAY', bay.gx * CELL, bay.gz * CELL);
      }
      gctx.restore();
    }

    // Pass 2: Crisp Ground-Flat Landmarks (Central Traffic Roundabout, Soccer Field, Basketball Court, Helipad!)
    for (const decal of layout.groundDecals) {
      const img = this.assets.get(decal.asset);
      if (!img) continue;
      const dw = Math.round(decal.drawW);
      const dh = Math.round((img.height / Math.max(1, img.width)) * dw);
      const dx = Math.round(decal.gx * CELL - dw * 0.5);
      const dy = Math.round(decal.gz * CELL - dh);
      gctx.drawImage(img, dx, dy, dw, dh);
    }

    this.groundCacheDirty = false;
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
          this.cameraMode = this.targetZoom < 0.8 ? 'overview' : 'fps';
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
      const cssX = e.clientX - rect.left;
      const cssY = e.clientY - rect.top;
      const hit = this.pickAtClient(cssX, cssY);
      if (hit) {
        if (hit.kind === 'building') {
          const b = this.cityLayout?.buildings.find((item) => item.id === hit.id);
          const dynId = parseDynamicStructureId(hit.id);
          const dynStruct = dynId ? this.structures.get(dynId) : undefined;
          const doorTile =
            b?.doorTile ??
            (dynStruct ? synthesizeLiveStructureBuildingSpec(dynStruct).doorTile : undefined);
          const linkedId = hit.linkedStructureId ?? dynId ?? null;
          if (this.visitorActive && doorTile) {
            const doorX = doorTile.gx + 0.5;
            const doorZ = doorTile.gz + 0.5;
            const distToDoor = Math.hypot(doorX - this.visitorGx, doorZ - this.visitorGz);
            if (distToDoor <= 1.8) {
              this.pendingEnterBuilding = null;
              this.visitorPath = [];
              this.visitorDestGx = null;
              this.visitorDestGz = null;
              this.callbacks.onEnterBuilding?.(hit.id, linkedId);
            } else {
              this.pendingEnterBuilding = { buildingId: hit.id, linkedStructureId: linkedId };
              this.routeVisitorTo(doorX, doorZ);
            }
          } else {
            this.selectedEntity = hit;
            this.callbacks.onEnterBuilding?.(hit.id, linkedId);
          }
          return;
        }
        this.selectedEntity = hit;
        this.callbacks.onSelectEntity?.(hit);
        if (this.visitorActive && hit.kind === 'agent') {
          const rec = this.agents.get(hit.id);
          if (rec && Math.hypot(rec.curGx - this.visitorGx, rec.curGz - this.visitorGz) > 3.0) {
            this.pendingEnterBuilding = null;
            this.routeVisitorTo(rec.curGx, rec.curGz + 1.0);
          }
        }
      } else if (this.visitorActive) {
        // Click-to-walk via solid-obstacle A* around all buildings, ponds & fountains!
        const viewW = Math.max(1, this.container.clientWidth);
        const viewH = Math.max(1, this.container.clientHeight);
        const worldPxX = (cssX - viewW * 0.5) / this.zoom + this.camX;
        const worldPxY = (cssY - viewH * 0.5) / this.zoom + this.camY;
        const destGx = Math.max(3, Math.min(61, worldPxX / CELL));
        const destGz = Math.max(3, Math.min(61, worldPxY / CELL));
        this.pendingEnterBuilding = null;
        this.routeVisitorTo(destGx, destGz);
      } else {
        this.selectedEntity = null;
        this.callbacks.onSelectEntity?.(null);
      }
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    this.targetZoom = Math.max(0.5, Math.min(2.2, this.targetZoom * factor));
    if (!this.followAgentId) {
      this.cameraMode = this.targetZoom < 0.8 ? 'overview' : 'fps';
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
      this.zoomBy(0.22);
    } else if (key === '-' || key === '_') {
      this.zoomBy(-0.22);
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
    const viewW = Math.max(1, this.container.clientWidth);
    const viewH = Math.max(1, this.container.clientHeight);
    const halfViewX = Math.min(WORLD_PX * 0.42, (viewW * 0.5) / Math.max(0.5, this.zoom));
    const halfViewY = Math.min(WORLD_PX * 0.42, (viewH * 0.5) / Math.max(0.5, this.zoom));
    this.targetCamX = Math.max(halfViewX, Math.min(WORLD_PX - halfViewX, this.targetCamX));
    this.targetCamY = Math.max(halfViewY, Math.min(WORLD_PX - halfViewY, this.targetCamY));
    this.camX = Math.max(halfViewX, Math.min(WORLD_PX - halfViewX, this.camX));
    this.camY = Math.max(halfViewY, Math.min(WORLD_PX - halfViewY, this.camY));
  }

  private pickAtClient(cssX: number, cssY: number): SelectedEntity | null {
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

  private getTrafficSignalPhases(): {
    ew: 'green' | 'amber' | 'red';
    ns: 'green' | 'amber' | 'red';
  } {
    const cycle = ((this.elapsedSec % 22) + 22) % 22;
    if (cycle < 9.0) {
      return { ew: 'green', ns: 'red' };
    }
    if (cycle < 11.0) {
      return { ew: 'amber', ns: 'red' };
    }
    if (cycle < 20.0) {
      return { ew: 'red', ns: 'green' };
    }
    return { ew: 'red', ns: 'amber' };
  }

  private stepSimulation(dt: number): void {
    // 1. Keyboard input: move Playable Pixel Visitor when active, or pan camera in observer mode
    let moveX = 0;
    let moveY = 0;
    if (this.pressedKeys.has('w') || this.pressedKeys.has('arrowup')) moveY -= 1;
    if (this.pressedKeys.has('s') || this.pressedKeys.has('arrowdown')) moveY += 1;
    if (this.pressedKeys.has('a') || this.pressedKeys.has('arrowleft')) moveX -= 1;
    if (this.pressedKeys.has('d') || this.pressedKeys.has('arrowright')) moveX += 1;

    if (this.visitorActive) {
      const walkSpeedTiles = 4.9;
      if (moveX !== 0 || moveY !== 0) {
        this.visitorDestGx = null;
        this.visitorDestGz = null;
        this.visitorPath = [];
        this.pendingEnterBuilding = null;
        const len = Math.hypot(moveX, moveY);
        const vx = (moveX / len) * walkSpeedTiles * dt;
        const vz = (moveY / len) * walkSpeedTiles * dt;
        const nextGx = Math.max(3, Math.min(61, this.visitorGx + vx));
        const nextGz = Math.max(3, Math.min(61, this.visitorGz + vz));
        let movedAny = false;
        if (this.isWalkableVisitorTile(nextGx, this.visitorGz)) {
          this.visitorGx = nextGx;
          movedAny = true;
        }
        if (this.isWalkableVisitorTile(this.visitorGx, nextGz)) {
          this.visitorGz = nextGz;
          movedAny = true;
        }
        this.visitorDir = deltaToDir(vx, vz, this.visitorDir);
        if (movedAny) {
          this.visitorWalkPhase += dt * 9.0;
        }
        this.visitorIsMoving = movedAny;
      } else if (this.visitorPath.length > 0) {
        const wp = this.visitorPath[0]!;
        const dx = wp.gx - this.visitorGx;
        const dz = wp.gz - this.visitorGz;
        const dist = Math.hypot(dx, dz);
        if (dist <= 0.14) {
          this.visitorGx = wp.gx;
          this.visitorGz = wp.gz;
          this.visitorPath.shift();
          if (this.visitorPath.length === 0) {
            this.visitorDestGx = null;
            this.visitorDestGz = null;
            this.visitorIsMoving = false;
            if (this.pendingEnterBuilding) {
              const target = this.pendingEnterBuilding;
              this.pendingEnterBuilding = null;
              this.callbacks.onEnterBuilding?.(target.buildingId, target.linkedStructureId);
            }
          }
        } else {
          const step = Math.min(dist, walkSpeedTiles * dt);
          const vx = (dx / dist) * step;
          const vz = (dz / dist) * step;
          const nextGx = this.visitorGx + vx;
          const nextGz = this.visitorGz + vz;
          if (this.isWalkableVisitorTile(nextGx, nextGz)) {
            this.visitorGx = nextGx;
            this.visitorGz = nextGz;
            this.visitorDir = deltaToDir(vx, vz, this.visitorDir);
            this.visitorWalkPhase += dt * 9.0;
            this.visitorIsMoving = true;
          } else {
            this.visitorPath = [];
            this.visitorDestGx = null;
            this.visitorDestGz = null;
            this.pendingEnterBuilding = null;
            this.visitorIsMoving = false;
          }
        }
      } else {
        this.visitorIsMoving = false;
      }

      if (this.visitorSpeech && this.elapsedSec >= this.visitorSpeech.expiresAtSec) {
        this.visitorSpeech = null;
      }
    } else if (moveX !== 0 || moveY !== 0) {
      const panSpeed = (460 / this.zoom) * dt;
      if (this.followAgentId) {
        this.followAgentId = null;
        this.callbacks.onFollowStopped?.();
      }
      const len = Math.hypot(moveX, moveY);
      this.targetCamX += (moveX / len) * panSpeed;
      this.targetCamY += (moveY / len) * panSpeed;
      this.clampCamera();
    }

    for (const [id, entry] of this.localAgentSpeeches.entries()) {
      if (this.elapsedSec >= entry.expiresAtSec) {
        this.localAgentSpeeches.delete(id);
      }
    }

    // 2. Smooth AI citizen interpolation & walk cycles
    for (const rec of this.agents.values()) {
      rec.interpElapsed = Math.min(INTERP_DURATION_SEC, rec.interpElapsed + dt);
      const t = rec.interpElapsed / INTERP_DURATION_SEC;
      rec.curGx = rec.fromGx + (rec.toGx - rec.fromGx) * t;
      rec.curGz = rec.fromGz + (rec.toGz - rec.fromGz) * t;
      if (rec.isMoving && t < 0.99) {
        rec.walkPhase += dt * 7.8;
      } else {
        rec.isMoving = false;
      }
    }

    // 3. Synchronized Traffic Signals, Roundabout Yielding, Bus Stop Dwelling & Inertial Vehicle Physics!
    if (this.cityLayout) {
      const sig = this.getTrafficSignalPhases();
      const busStops: ReadonlyArray<{
        id: string;
        gx: number;
        gz: number;
        dir: 'l' | 'r';
      }> = [
        { id: 'bs_w', gx: 25.8, gz: 32.3, dir: 'r' },
        { id: 'bs_e', gx: 36.8, gz: 30.7, dir: 'l' },
        { id: 'bs_rn', gx: 23.5, gz: 15.48, dir: 'l' },
        { id: 'bs_rs', gx: 39.5, gz: 48.52, dir: 'r' },
      ];

      for (const car of this.cityLayout.vehicles) {
        const isBus = car.kind === 'bus' || car.kind === 'bus_mod';

        // Active curbside bus stop dwell countdown
        if (car.dwellTimer > 0) {
          car.dwellTimer = Math.max(0, car.dwellTimer - dt);
          car.speed = Math.max(0, car.speed - 9.5 * dt);
          car.braking = true;
          car.turnSignal = 'hazard';
          if (car.dwellTimer > 0) continue;
        }

        const maxSeg = car.wrapAtEnd ? Math.max(1, car.loop.length - 1) : car.loop.length;
        const a = car.loop[car.segIndex % maxSeg]!;
        const b = car.loop[(car.segIndex + 1) % car.loop.length]!;
        const segDx = b.gx - a.gx;
        const segDz = b.gz - a.gz;
        const segLen = Math.max(0.001, Math.hypot(segDx, segDz));
        const fwdX = segDx / segLen;
        const fwdZ = segDz / segLen;

        const isInBrakingCone = (
          tx: number,
          tz: number,
          maxAhead: number,
          lateral: number,
        ): boolean => {
          const rx = tx - car.gx;
          const rz = tz - car.gz;
          const ahead = rx * fwdX + rz * fwdZ;
          const side = Math.abs(rx * fwdZ - rz * fwdX);
          return ahead > 0.35 && ahead <= maxAhead && side <= lateral;
        };

        let shouldStop = false;
        let cruiseFactor = 1.0;

        // (a) Slow slightly inside roundabout curves & ring road corners for realistic cornering
        const distRoundabout = Math.hypot(car.gx - 31.5, car.gz - 31.5);
        if (distRoundabout < 2.55) {
          cruiseFactor = 0.78;
        }

        // (b) Synchronized 4-Way Ring × Boulevard Traffic Light Stop-Line Obedience!
        const axisSignal = car.dir === 'l' || car.dir === 'r' ? sig.ew : sig.ns;
        if (axisSignal !== 'green') {
          const checkStopLine = (
            pos: number,
            linePos: number,
            movingPositive: boolean,
          ): boolean => {
            const distToLine = movingPositive ? linePos - pos : pos - linePos;
            return distToLine >= 0.15 && distToLine <= 1.85;
          };
          const onEW =
            Math.abs(car.gz - 31.5) < 1.6 ||
            Math.abs(car.gz - 16.0) < 1.2 ||
            Math.abs(car.gz - 48.0) < 1.2;
          const onNS =
            Math.abs(car.gx - 31.5) < 1.6 ||
            Math.abs(car.gx - 16.0) < 1.2 ||
            Math.abs(car.gx - 48.0) < 1.2;
          if (car.dir === 'r' && onEW) {
            if (checkStopLine(car.gx, 14.15, true) || checkStopLine(car.gx, 46.15, true)) {
              shouldStop = true;
            }
          } else if (car.dir === 'l' && onEW) {
            if (checkStopLine(car.gx, 17.85, false) || checkStopLine(car.gx, 49.85, false)) {
              shouldStop = true;
            }
          } else if (car.dir === 'd' && onNS) {
            if (checkStopLine(car.gz, 14.15, true) || checkStopLine(car.gz, 46.15, true)) {
              shouldStop = true;
            }
          } else if (car.dir === 'u' && onNS) {
            if (checkStopLine(car.gz, 17.85, false) || checkStopLine(car.gz, 49.85, false)) {
              shouldStop = true;
            }
          }
        }

        // (c) Roundabout Entry Yield: yield to cars already circulating inside the roundabout!
        if (!shouldStop && distRoundabout >= 2.35 && distRoundabout <= 3.75) {
          const toCenterDot = (31.5 - car.gx) * fwdX + (31.5 - car.gz) * fwdZ;
          if (toCenterDot > 0.6) {
            for (const other of this.cityLayout.vehicles) {
              if (other.id === car.id) continue;
              const od = Math.hypot(other.gx - 31.5, other.gz - 31.5);
              if (od < 2.45 && Math.hypot(other.gx - car.gx, other.gz - car.gz) < 2.75) {
                shouldStop = true;
                break;
              }
            }
          }
        }

        // (d) Crosswalk & Street Pedestrian Yielding (outdoor citizens + playable visitor)
        const pedAhead = isBus ? 2.55 : 1.95;
        if (!shouldStop) {
          for (const rec of this.agents.values()) {
            if (rec.data.status !== 'awake' || rec.data.insideBuildingId) continue;
            if (isInBrakingCone(rec.curGx, rec.curGz, pedAhead, 0.92)) {
              shouldStop = true;
              break;
            }
          }
        }
        if (!shouldStop && this.visitorActive) {
          if (isInBrakingCone(this.visitorGx, this.visitorGz, pedAhead, 0.92)) {
            shouldStop = true;
          }
        }

        // (e) Safe Vehicle-Ahead Following Distance (prevents bumper-to-bumper overlap!)
        const carAheadDist = isBus ? 2.85 : 2.3;
        if (!shouldStop) {
          for (const other of this.cityLayout.vehicles) {
            if (other.id === car.id) continue;
            if (isInBrakingCone(other.gx, other.gz, carAheadDist, 0.68)) {
              shouldStop = true;
              break;
            }
          }
        }

        // (f) Transit Bus Curbside Stop Detection (`3.0s` passenger boarding dwell)
        if (isBus && !shouldStop) {
          for (const stop of busStops) {
            if (stop.dir !== car.dir) continue;
            const dStop = Math.hypot(car.gx - stop.gx, car.gz - stop.gz);
            if (dStop > 2.8 && car.lastStopId === stop.id) {
              car.lastStopId = null;
            } else if (dStop <= 0.45 && car.lastStopId !== stop.id) {
              car.lastStopId = stop.id;
              car.dwellTimer = 3.0;
              shouldStop = true;
              break;
            } else if (dStop <= 1.9 && car.lastStopId !== stop.id) {
              cruiseFactor = Math.min(cruiseFactor, 0.45);
            }
          }
        }

        // Smooth acceleration & braking inertia
        const targetSpeed = shouldStop ? 0 : car.maxSpeed * cruiseFactor;
        if (car.speed > targetSpeed) {
          car.speed = Math.max(targetSpeed, car.speed - 8.8 * dt);
          car.braking = shouldStop || car.speed - targetSpeed > 0.35;
        } else {
          car.speed = Math.min(targetSpeed, car.speed + 4.4 * dt);
          car.braking = false;
        }

        // Infer realistic amber turn signal when entering/exiting roundabout or Ring corners
        if (car.dwellTimer > 0) {
          car.turnSignal = 'hazard';
        } else if (distRoundabout < 2.35) {
          car.turnSignal = distRoundabout > 2.05 ? 'right' : 'left';
        } else {
          const nextSegIdx = (car.segIndex + 1) % maxSeg;
          const na = car.loop[nextSegIdx]!;
          const nb = car.loop[(nextSegIdx + 1) % car.loop.length]!;
          const cross = fwdX * (nb.gz - na.gz) - fwdZ * (nb.gx - na.gx);
          const remDist = (1 - car.segT) * segLen;
          if (remDist < 2.4 && Math.abs(cross) > 0.22) {
            car.turnSignal = cross > 0 ? 'right' : 'left';
          } else {
            car.turnSignal = null;
          }
        }

        if (car.speed <= 0.01) continue;

        car.segT += (car.speed * dt) / segLen;
        while (car.segT >= 1) {
          car.segT -= 1;
          car.segIndex += 1;
          if (car.wrapAtEnd && car.segIndex >= car.loop.length - 1) {
            car.segIndex = 0;
            car.segT = 0;
            car.lastStopId = null;
            break;
          }
          car.segIndex %= car.loop.length;
        }
        const curA = car.loop[car.segIndex]!;
        const curB = car.loop[(car.segIndex + 1) % car.loop.length]!;
        car.gx = curA.gx + (curB.gx - curA.gx) * car.segT;
        car.gz = curA.gz + (curB.gz - curA.gz) * car.segT;
        const dx = curB.gx - curA.gx;
        const dz = curB.gz - curA.gz;
        car.dir = Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'r' : 'l') : dz >= 0 ? 'd' : 'u';
      }
    }

    // 4. Advance combat effects
    for (let i = this.combatEffects.length - 1; i >= 0; i -= 1) {
      const fx = this.combatEffects[i]!;
      fx.age += dt;
      if (fx.age >= fx.duration) this.combatEffects.splice(i, 1);
    }

    // 5. Follow active citizen or Playable Visitor Avatar!
    if (this.visitorActive && !this.dragging) {
      this.targetCamX = this.visitorGx * CELL;
      this.targetCamY = this.visitorGz * CELL;
      this.clampCamera();
    } else if (this.followAgentId) {
      const rec = this.agents.get(this.followAgentId);
      if (rec) {
        const drawerShift = this.selectedEntity ? 115 / this.zoom : 0;
        this.targetCamX = rec.curGx * CELL + drawerShift;
        this.targetCamY = rec.curGz * CELL - 8;
        this.clampCamera();
      }
    }

    // 6. Camera damping
    const lerp = Math.min(1, dt * 8.5);
    this.camX += (this.targetCamX - this.camX) * lerp;
    this.camY += (this.targetCamY - this.camY) * lerp;
    this.zoom += (this.targetZoom - this.zoom) * Math.min(1, dt * 9.0);

    // 7. Weather drops
    const weather = this.currentWorldTime.weather;
    if (weather === 'rain' || weather === 'blizzard') {
      const mul = weather === 'rain' ? 3.2 : 0.72;
      const driftX = weather === 'blizzard' ? 0.12 : -0.18;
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
    const hour = this.currentWorldTime.hour;

    // HD-2D dynamic sun-angle directional shadow vector & emissive window intensity
    const sunProgress = Math.max(0, Math.min(1, (hour - 6) / 12)); // 0 at 06:00 -> 1 at 18:00
    const sunDx = phase === 'night' ? 4 : Math.round((sunProgress - 0.5) * 24);
    const sunDy = phase === 'night' ? 6 : Math.round(7 + Math.abs(sunProgress - 0.5) * 8);
    const castShadowAlpha = phase === 'night' ? 0.16 : weather === 'clear' ? 0.24 : 0.15;
    const emissiveAlpha =
      phase === 'night' ? 0.94 : phase === 'dusk' ? 0.58 : phase === 'dawn' ? 0.22 : 0;

    if (this.cityLayout && this.groundCacheDirty) {
      this.bakeGroundCache();
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.imageSmoothingEnabled = false;

    ctx.fillStyle = phase === 'night' ? '#0b1628' : '#254a66';
    ctx.fillRect(0, 0, viewW, viewH);

    const worldToScreenX = (wx: number): number => (wx - this.camX) * this.zoom + viewW * 0.5;
    const worldToScreenY = (wy: number): number => (wy - this.camY) * this.zoom + viewH * 0.5;

    ctx.save();
    ctx.translate(Math.round(viewW * 0.5), Math.round(viewH * 0.5));
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-Math.round(this.camX), -Math.round(this.camY));
    ctx.imageSmoothingEnabled = false;

    // 1. Blit pre-baked 2560x2560 6-District City Ground + Roads + Crosswalks + Sports Courts!
    if (this.groundCache) {
      ctx.drawImage(this.groundCache, 0, 0);
    }

    const pad = 320 / this.zoom;
    const visMinX = this.camX - (viewW * 0.5) / this.zoom - pad;
    const visMaxX = this.camX + (viewW * 0.5) / this.zoom + pad;
    const visMinY = this.camY - (viewH * 0.5) / this.zoom - pad;
    const visMaxY = this.camY + (viewH * 0.5) / this.zoom + pad;
    const inView = (wx: number, wy: number): boolean =>
      wx >= visMinX && wx <= visMaxX && wy >= visMinY && wy <= visMaxY;

    // 2. Animated Canal & Park Lake Water Shimmer Ripples + Shoreline Gleam
    if (this.cityLayout) {
      const { gridSize, surfaces } = this.cityLayout;
      for (let gz = 0; gz < gridSize; gz += 1) {
        for (let gx = 0; gx < gridSize; gx += 1) {
          if (surfaces[gz * gridSize + gx] !== 'water') continue;
          const wx = gx * CELL;
          const wy = gz * CELL;
          if (!inView(wx + 20, wy + 20)) continue;
          const wave = Math.sin(this.elapsedSec * 2.1 + gx * 0.85 + gz * 0.65);
          if ((gx + gz) % 2 === 0) {
            ctx.fillStyle =
              phase === 'night' ? 'rgba(125, 211, 252, 0.28)' : 'rgba(224, 242, 254, 0.52)';
            ctx.fillRect(Math.round(wx + 10 + wave * 6), wy + 15, 12, 2);
            ctx.fillStyle =
              phase === 'night' ? 'rgba(253, 224, 71, 0.16)' : 'rgba(186, 230, 253, 0.34)';
            ctx.fillRect(Math.round(wx + 18 - wave * 5), wy + 27, 8, 2);
          }
          // Crisp light shoreline highlight where northern tile is land
          if (gz > 0 && surfaces[(gz - 1) * gridSize + gx] !== 'water') {
            ctx.fillStyle = 'rgba(224, 242, 254, 0.26)';
            ctx.fillRect(wx, wy, CELL, 3);
          }
        }
      }
    }

    // 3. Subtle District Borders around live `boundary_stone` fountains
    for (const s of this.structures.values()) {
      if (s.blueprint !== 'boundary_stone') continue;
      const wx = (s.gx + 0.5) * CELL;
      const wy = (s.gz + 0.5) * CELL;
      if (!inView(wx, wy)) continue;
      const tribeColor = s.tribeId ? (this.tribes.get(s.tribeId)?.color ?? '#38bdf8') : '#38bdf8';
      ctx.save();
      ctx.strokeStyle = `${tribeColor}77`;
      ctx.fillStyle = `${tribeColor}10`;
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(wx, wy, BOUNDARY_RADIUS * CELL, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 4. Collect Y-Sorted 2.5D Three-Quarter Drawables + Hitboxes + Warm Night Lights + Rooftop Signs!
    const drawables: DrawItem[] = [];
    const hitBoxes: HitBox[] = [];
    const nightLights: Array<{ wx: number; wy: number; r: number; color: string }> = [];
    const rooftopSigns: Array<{
      wx: number;
      wy: number;
      text: string;
      color: string;
      priority: number;
    }> = [];

    const layout = this.cityLayout;
    const gridSize = this.terrain?.gridSize ?? 64;

    if (layout) {
      // Pre-map live server structures fused onto permanent hero buildings so EVERY building is click-to-enter!
      const fusedStructureByBuildingId = new Map<string, string>();
      for (const s of this.structures.values()) {
        let bestId: string | null = null;
        let bestDist = 1.5;
        for (const b of layout.buildings) {
          if (!b.permanent) continue;
          const d = Math.hypot(s.gx + 0.5 - b.gx, s.gz + 0.85 - b.gz);
          if (d <= bestDist) {
            bestDist = d;
            bestId = b.id;
          }
        }
        if (bestId && !fusedStructureByBuildingId.has(bestId)) {
          fusedStructureByBuildingId.set(bestId, s.id);
        }
      }

      // Count live indoor citizens per building ID so rooftops & windows reflect real human occupancy!
      const indoorOccupancy = new Map<string, string[]>();
      for (const rec of this.agents.values()) {
        if (rec.data.status === 'dead' || rec.data.status === 'soul') continue;
        const bId = rec.data.insideBuildingId;
        if (!bId) continue;
        const arr = indoorOccupancy.get(bId);
        if (arr) arr.push(rec.data.id);
        else indoorOccupancy.set(bId, [rec.data.id]);
      }

      // 4a. Hand-Crafted 6-District Masterplan Buildings (ALL 49 buildings clickable to enter 2.5D interiors!)
      for (const b of layout.buildings) {
        const wx = b.gx * CELL;
        const wy = b.gz * CELL;
        if (!inView(wx, wy)) continue;
        const img = this.assets.get(b.asset);
        if (!img) continue;
        const dw = Math.round(b.drawW);
        const dh = Math.round((img.height / Math.max(1, img.width)) * dw);
        const drawX = Math.round(wx - dw * 0.5);
        const drawY = Math.round(wy - dh);
        const linkedStructureId = fusedStructureByBuildingId.get(b.id) ?? null;
        const occCount = indoorOccupancy.get(b.id)?.length ?? 0;
        const isHoveredB =
          this.hoveredEntity?.kind === 'building' && this.hoveredEntity.id === b.id;
        const isSelectedB =
          this.selectedEntity?.kind === 'building' && this.selectedEntity.id === b.id;

        hitBoxes.push({
          entity: { kind: 'building', id: b.id, linkedStructureId },
          x: worldToScreenX(drawX + dw * 0.08),
          y: worldToScreenY(drawY + dh * 0.12),
          w: dw * 0.84 * this.zoom,
          h: dh * 0.84 * this.zoom,
          depth: wy,
        });

        if (b.warmGlow || occCount > 0) {
          nightLights.push({
            wx,
            wy: wy - dh * 0.22,
            r: Math.max(70, dw * (occCount > 0 ? 0.78 : 0.65)),
            color: occCount > 0 ? 'rgba(255, 214, 102, 0.34)' : 'rgba(255, 204, 112, 0.24)',
          });
        }
        if (isHoveredB || isSelectedB) {
          rooftopSigns.push({
            wx,
            wy: drawY - 4,
            text: `▶ 进入 · ${b.name ?? b.label ?? '星城建筑'}${occCount > 0 ? ` (${occCount}人在内)` : ''}`,
            color: '#fde047',
            priority: 0,
          });
        } else if (occCount > 0 && this.zoom >= 0.58) {
          rooftopSigns.push({
            wx,
            wy: drawY - 4,
            text: `${b.label ?? b.name ?? '民居'} · ${occCount}人在内`,
            color: b.labelColor ?? '#fef08a',
            priority: 1,
          });
        } else if (b.label && this.zoom >= 0.65) {
          rooftopSigns.push({
            wx,
            wy: drawY - 4,
            text: b.label,
            color: b.labelColor ?? '#fde047',
            priority: 2,
          });
        }
        const effectiveEmissive = occCount > 0 ? Math.max(emissiveAlpha, 0.28) : emissiveAlpha;
        const emImg = effectiveEmissive > 0 ? this.assets.getEmissive(b.asset) : null;
        drawables.push({
          depth: wy,
          draw: (c) => {
            if (isHoveredB || isSelectedB) {
              c.strokeStyle = isSelectedB ? '#38bdf8' : '#fde047';
              c.fillStyle = isSelectedB ? 'rgba(56, 189, 248, 0.18)' : 'rgba(253, 224, 71, 0.16)';
              c.lineWidth = 2.2;
              c.fillRect(drawX - 3, wy - 20, dw + 6, 24);
              c.strokeRect(drawX - 3, wy - 20, dw + 6, 24);
            }
            // HD-2D directional ground cast shadow + crisp contact ambient occlusion
            c.fillStyle = `rgba(9, 16, 30, ${castShadowAlpha})`;
            c.beginPath();
            c.moveTo(drawX + 6, wy - 4);
            c.lineTo(drawX + dw - 6, wy - 4);
            c.lineTo(drawX + dw - 4 + sunDx, wy + sunDy + 3);
            c.lineTo(drawX + 4 + sunDx, wy + sunDy + 3);
            c.closePath();
            c.fill();
            c.fillStyle = 'rgba(9, 16, 30, 0.28)';
            c.fillRect(drawX + 4, wy - 5, dw - 8, 7);

            c.drawImage(img, drawX, drawY, dw, dh);

            // True per-building HD-2D night/occupied emissive window & storefront glow!
            if (emImg && effectiveEmissive > 0) {
              c.save();
              c.globalCompositeOperation = 'lighter';
              c.globalAlpha = effectiveEmissive;
              c.drawImage(emImg, drawX, drawY, dw, dh);
              c.restore();
            }
          },
        });
      }

      // 4b. Curated Street Furniture, Fountains, Statues, Playground, Streetlamps & Four-Season Trees!
      for (const prop of layout.props) {
        const wx = prop.gx * CELL;
        const wy = prop.gz * CELL;
        if (!inView(wx, wy)) continue;
        const img = this.assets.get(prop.asset);
        if (!img) continue;
        const dw = Math.round(prop.drawW);
        const dh = Math.round((img.height / Math.max(1, img.width)) * dw);
        const drawX = Math.round(wx - dw * 0.5);
        const drawY = Math.round(wy - dh);

        if (prop.warmGlow) {
          nightLights.push({
            wx,
            wy: prop.asset === 'p_lamp' ? drawY + dh * 0.35 : wy - dh * 0.3,
            r: prop.asset === 'p_lamp' ? 68 : 56,
            color: 'rgba(255, 218, 128, 0.34)',
          });
        }
        const isParkedCar = prop.asset.startsWith('car_') || prop.asset.startsWith('veh_');
        const isTreeOrTall =
          prop.asset.startsWith('t_') ||
          prop.asset.startsWith('p_truck') ||
          isParkedCar ||
          prop.asset === 'p_lamp' ||
          prop.asset === 'p_statue_angel' ||
          prop.asset === 'p_statue_civic' ||
          prop.asset === 'p_gazebo' ||
          prop.asset === 'p_newsstand' ||
          prop.asset === 'p_vending' ||
          prop.asset === 'p_billboard' ||
          prop.asset === 'p_mail_booth' ||
          prop.asset === 'p_info_kiosk' ||
          prop.asset === 'p_coffee_patio' ||
          prop.asset === 'p_traffic_light';
        drawables.push({
          depth: wy,
          draw: (c) => {
            if (isTreeOrTall) {
              c.fillStyle = `rgba(9, 16, 30, ${castShadowAlpha * 0.95})`;
              c.beginPath();
              c.ellipse(
                wx + sunDx * 0.32,
                wy + sunDy * 0.22 - 2,
                Math.max(8, dw * 0.38),
                Math.max(4, dw * 0.16),
                0,
                0,
                Math.PI * 2,
              );
              c.fill();
            }
            c.drawImage(img, drawX, drawY, dw, dh);
            // Live Red / Amber / Green LED Signal Head Overlay on Intersection Traffic Lights!
            if (prop.asset === 'p_traffic_light') {
              const sig = this.getTrafficSignalPhases();
              // Alternate axis display by corner so drivers see both E-W & N-S signal heads clearly
              const showEW =
                prop.id.endsWith('_1') ||
                prop.id.endsWith('_4') ||
                prop.id.includes('_rw_') ||
                prop.id.includes('_re_');
              const active = showEW ? sig.ew : sig.ns;
              const hx = Math.round(wx - 4);
              const hy = Math.round(drawY + 3);
              c.fillStyle = '#0f172a';
              c.fillRect(hx, hy, 8, 18);
              c.strokeStyle = '#475569';
              c.lineWidth = 1;
              c.strokeRect(hx, hy, 8, 18);
              // Red / Amber / Green LEDs
              c.fillStyle = active === 'red' ? '#ef4444' : '#451a1a';
              c.fillRect(hx + 2, hy + 2, 4, 4);
              c.fillStyle = active === 'amber' ? '#facc15' : '#423613';
              c.fillRect(hx + 2, hy + 7, 4, 4);
              c.fillStyle = active === 'green' ? '#22c55e' : '#133a23';
              c.fillRect(hx + 2, hy + 12, 4, 4);
              // Soft additive LED halo around active lamp
              const glowY = active === 'red' ? hy + 4 : active === 'amber' ? hy + 9 : hy + 14;
              const glowCol =
                active === 'red'
                  ? 'rgba(239, 68, 68, 0.42)'
                  : active === 'amber'
                    ? 'rgba(250, 204, 21, 0.42)'
                    : 'rgba(34, 197, 94, 0.42)';
              c.fillStyle = glowCol;
              c.beginPath();
              c.arc(hx + 4, glowY, 6.5, 0, Math.PI * 2);
              c.fill();
            }
            // Animated water jet sparkles on park fountains!
            if (prop.asset === 'p_fountain_1') {
              const spray = Math.sin(this.elapsedSec * 5.2 + prop.gx) * 2;
              c.fillStyle = 'rgba(224, 242, 254, 0.78)';
              c.fillRect(Math.round(wx - 4 + spray), Math.round(drawY + dh * 0.24), 2, 2);
              c.fillRect(Math.round(wx + 3 - spray), Math.round(drawY + dh * 0.28), 2, 2);
              c.fillRect(Math.round(wx - 1), Math.round(drawY + dh * 0.14 - Math.abs(spray)), 2, 3);
            }
          },
        });
      }

      // 4c. Authentic Human-Scale HD-2D Orthogonal City Buses, Taxis, Cruisers, SUVs & Sedans!
      const blinkOn = Math.floor(this.elapsedSec * 3.6) % 2 === 0;
      for (const car of layout.vehicles) {
        const wx = car.gx * CELL;
        const wy = car.gz * CELL;
        if (!inView(wx, wy)) continue;
        const key: PixelAssetKey =
          car.kind === 'bus'
            ? (`bus_${car.dir}` as PixelAssetKey)
            : car.kind === 'bus_mod'
              ? (`bus_mod_${car.dir}` as PixelAssetKey)
              : (`car_${car.kind}_${car.dir}` as PixelAssetKey);
        const img = this.assets.get(key);
        if (!img) continue;
        const scale =
          car.kind === 'bus'
            ? 0.8
            : car.kind === 'bus_mod'
              ? 1.06
              : car.kind === 'taxi' ||
                  car.kind === 'white' ||
                  car.kind === 'black' ||
                  car.kind === 'police'
                ? 1.04
                : 0.92;
        const dw = Math.round(img.width * scale);
        const dh = Math.round(img.height * scale);
        const isBus = car.kind === 'bus' || car.kind === 'bus_mod';
        nightLights.push({ wx, wy, r: isBus ? 54 : 46, color: 'rgba(254, 240, 138, 0.26)' });
        drawables.push({
          depth: wy + dh * 0.48,
          draw: (c) => {
            // Ground contact shadow beneath chassis
            c.fillStyle = 'rgba(9, 16, 30, 0.36)';
            c.beginPath();
            c.ellipse(
              wx + sunDx * 0.1,
              wy + (car.dir === 'l' || car.dir === 'r' ? dh * 0.38 : dh * 0.08),
              dw * 0.46,
              car.dir === 'l' || car.dir === 'r' ? 5.5 : dh * 0.44,
              0,
              0,
              Math.PI * 2,
            );
            c.fill();

            // Warm dual headlight beams at dusk/night!
            if (phase === 'night' || phase === 'dusk') {
              c.save();
              c.globalCompositeOperation = 'lighter';
              c.globalAlpha = phase === 'night' ? 0.38 : 0.2;
              const beamLen = isBus ? 64 : 50;
              const dirVec =
                car.dir === 'r'
                  ? { dx: 1, dy: 0 }
                  : car.dir === 'l'
                    ? { dx: -1, dy: 0 }
                    : car.dir === 'd'
                      ? { dx: 0, dy: 1 }
                      : { dx: 0, dy: -1 };
              const hx = wx + dirVec.dx * dw * 0.44;
              const hy = wy + dirVec.dy * dh * 0.44;
              const tx = hx + dirVec.dx * beamLen;
              const ty = hy + dirVec.dy * beamLen;
              const grad = c.createLinearGradient(hx, hy, tx, ty);
              grad.addColorStop(0, 'rgba(254, 243, 199, 0.92)');
              grad.addColorStop(1, 'rgba(254, 243, 199, 0)');
              c.fillStyle = grad;
              c.beginPath();
              c.moveTo(hx - dirVec.dy * 7, hy + dirVec.dx * 7);
              c.lineTo(hx + dirVec.dy * 7, hy - dirVec.dx * 7);
              c.lineTo(tx + dirVec.dy * 20, ty - dirVec.dx * 20);
              c.lineTo(tx - dirVec.dy * 20, ty + dirVec.dx * 20);
              c.closePath();
              c.fill();
              c.restore();
            }

            c.drawImage(img, Math.round(wx - dw * 0.5), Math.round(wy - dh * 0.5), dw, dh);

            // Subtle patrolling roof beacon on Police Cruisers
            if (car.kind === 'police') {
              const pulse = Math.floor(this.elapsedSec * 5) % 2 === 0;
              c.fillStyle = pulse ? 'rgba(59, 130, 246, 0.65)' : 'rgba(239, 68, 68, 0.65)';
              c.beginPath();
              c.arc(wx, wy - 2, 4.2, 0, Math.PI * 2);
              c.fill();
            }

            // Glowing dual red brake taillights when decelerating or waiting at red signal!
            if (car.braking) {
              const bx = car.dir === 'r' ? wx - dw * 0.46 : car.dir === 'l' ? wx + dw * 0.46 : wx;
              const by = car.dir === 'd' ? wy - dh * 0.46 : car.dir === 'u' ? wy + dh * 0.46 : wy;
              c.fillStyle = 'rgba(239, 68, 68, 0.35)';
              c.beginPath();
              c.arc(bx, by, 7, 0, Math.PI * 2);
              c.fill();
              c.fillStyle = '#ef4444';
              if (car.dir === 'r' || car.dir === 'l') {
                c.fillRect(Math.round(bx - 1.5), Math.round(by - 6), 3, 3.5);
                c.fillRect(Math.round(bx - 1.5), Math.round(by + 2.5), 3, 3.5);
              } else {
                c.fillRect(Math.round(bx - 6), Math.round(by - 1.5), 3.5, 3);
                c.fillRect(Math.round(bx + 2.5), Math.round(by - 1.5), 3.5, 3);
              }
            }

            // Blinking amber turn indicators / bus stop boarding hazard lights!
            if (car.turnSignal && blinkOn) {
              c.fillStyle = '#fbbf24';
              const fx = car.dir === 'r' ? wx + dw * 0.44 : car.dir === 'l' ? wx - dw * 0.44 : wx;
              const fy = car.dir === 'd' ? wy + dh * 0.44 : car.dir === 'u' ? wy - dh * 0.44 : wy;
              const drawLamp = (lx: number, ly: number): void => {
                c.fillRect(Math.round(lx - 1.5), Math.round(ly - 1.5), 3.2, 3.2);
              };
              if (car.dir === 'r' || car.dir === 'l') {
                const leftY = car.dir === 'r' ? fy - 6 : fy + 6;
                const rightY = car.dir === 'r' ? fy + 6 : fy - 6;
                if (car.turnSignal === 'left' || car.turnSignal === 'hazard') drawLamp(fx, leftY);
                if (car.turnSignal === 'right' || car.turnSignal === 'hazard') drawLamp(fx, rightY);
              } else {
                const leftX = car.dir === 'd' ? fx + 6 : fx - 6;
                const rightX = car.dir === 'd' ? fx - 6 : fx + 6;
                if (car.turnSignal === 'left' || car.turnSignal === 'hazard') drawLamp(leftX, fy);
                if (car.turnSignal === 'right' || car.turnSignal === 'hazard') drawLamp(rightX, fy);
              }
            }
          },
        });
      }
    }

    // 4d. Live Interactive Server Structures (fused hero structures already wired cleanly into 4a clickable buildings!)
    const permanentHeroes = layout ? layout.buildings.filter((b) => b.permanent) : [];
    for (const s of this.structures.values()) {
      const wx = (s.gx + 0.5) * CELL;
      const wy = (s.gz + 0.85) * CELL;
      if (!inView(wx, wy)) continue;

      const dynSpec = synthesizeLiveStructureBuildingSpec(s);
      const dynBuildingId = dynSpec.id;
      const isSelected =
        (this.selectedEntity?.kind === 'structure' && this.selectedEntity.id === s.id) ||
        (this.selectedEntity?.kind === 'building' && this.selectedEntity.id === dynBuildingId);
      const isHovered =
        (this.hoveredEntity?.kind === 'structure' && this.hoveredEntity.id === s.id) ||
        (this.hoveredEntity?.kind === 'building' && this.hoveredEntity.id === dynBuildingId);

      // Skip drawing duplicate visual when fused 1:1 with a permanent Masterplan Hero Landmark in 4a
      let isFusedHero = false;
      for (const hero of permanentHeroes) {
        if (Math.hypot(s.gx + 0.5 - hero.gx, s.gz + 0.85 - hero.gz) <= 1.5) {
          isFusedHero = true;
          break;
        }
      }
      if (isFusedHero) {
        continue;
      }

      const spec = LIVE_STRUCTURE_SPECS[s.blueprint];
      let assetKey = spec.asset;
      const h = hashString(s.id);
      if (s.blueprint === 'shelter') assetKey = HOUSE_VARIANTS[h % HOUSE_VARIANTS.length]!;
      else if (s.blueprint === 'shop_stall') assetKey = SHOP_VARIANTS[h % SHOP_VARIANTS.length]!;
      else if (s.blueprint === 'storage') assetKey = STORAGE_VARIANTS[h % STORAGE_VARIANTS.length]!;
      else if (s.blueprint === 'campfire')
        assetKey = FOOD_CART_VARIANTS[h % FOOD_CART_VARIANTS.length]!;

      const img = this.assets.get(assetKey);
      const dw = Math.round(spec.drawW);
      const dh = img ? Math.round((img.height / Math.max(1, img.width)) * dw) : 56;
      const drawX = Math.round(wx - dw * 0.5);
      const drawY = Math.round(wy - dh);

      if (spec.warmGlow || (s.blueprint === 'campfire' && s.lit && s.fuel > 0)) {
        nightLights.push({
          wx,
          wy: wy - dh * 0.3,
          r: s.blueprint === 'campfire' ? 62 : 76,
          color:
            s.blueprint === 'campfire' ? 'rgba(255, 178, 86, 0.38)' : 'rgba(255, 214, 130, 0.30)',
        });
      }

      hitBoxes.push({
        entity: { kind: 'building', id: dynBuildingId, linkedStructureId: s.id },
        x: worldToScreenX(drawX + dw * 0.1),
        y: worldToScreenY(drawY + dh * 0.1),
        w: dw * 0.8 * this.zoom,
        h: dh * 0.85 * this.zoom,
        depth: wy,
      });

      if (isSelected || isHovered) {
        rooftopSigns.push({
          wx,
          wy: drawY - 4,
          text: `▶ 进入 · ${dynSpec.name}`,
          color: '#fde047',
          priority: 0,
        });
      } else if (spec.alwaysShowLabel && this.zoom >= 0.72) {
        rooftopSigns.push({
          wx,
          wy: drawY - 4,
          text: spec.label,
          color: spec.labelColor,
          priority: 1,
        });
      }

      const liveEmImg = emissiveAlpha > 0 ? this.assets.getEmissive(assetKey) : null;
      drawables.push({
        depth: wy,
        draw: (c) => {
          if (isSelected || isHovered) {
            c.strokeStyle = isSelected ? '#38bdf8' : '#fde047';
            c.fillStyle = isSelected ? 'rgba(56, 189, 248, 0.2)' : 'rgba(253, 224, 71, 0.14)';
            c.lineWidth = 2;
            c.fillRect(drawX - 3, wy - 18, dw + 6, 22);
            c.strokeRect(drawX - 3, wy - 18, dw + 6, 22);
          }
          c.fillStyle = `rgba(9, 16, 30, ${castShadowAlpha})`;
          c.beginPath();
          c.moveTo(drawX + 5, wy - 4);
          c.lineTo(drawX + dw - 5, wy - 4);
          c.lineTo(drawX + dw - 3 + sunDx * 0.75, wy + sunDy * 0.75 + 2);
          c.lineTo(drawX + 3 + sunDx * 0.75, wy + sunDy * 0.75 + 2);
          c.closePath();
          c.fill();
          if (img) {
            c.drawImage(img, drawX, drawY, dw, dh);
          }
          if (liveEmImg && emissiveAlpha > 0) {
            c.save();
            c.globalCompositeOperation = 'lighter';
            c.globalAlpha = emissiveAlpha;
            c.drawImage(liveEmImg, drawX, drawY, dw, dh);
            c.restore();
          }
          // Subtle warm lantern glow dot on active street food carts
          if (s.blueprint === 'campfire' && s.lit && s.fuel > 0) {
            const flick = 0.85 + Math.sin(this.elapsedSec * 10 + s.gx) * 0.2;
            c.fillStyle = `rgba(251, 191, 36, ${flick})`;
            c.fillRect(Math.round(wx - 3), Math.round(drawY + dh * 0.45), 6, 5);
          }
        },
      });
    }

    // 4e. Live Resource Nodes on Park Grass / Quarry Only (never polluting downtown roads!)
    for (const node of this.resources.values()) {
      if (node.amount <= 0) continue;
      const surf = layout?.surfaces[node.gz * gridSize + node.gx];
      if (surf !== 'grass') continue;
      // Skip sports fields & helipad
      if (node.gx >= 34 && node.gx <= 46 && node.gz >= 34 && node.gz <= 45) continue;

      const wx = (node.gx + 0.5) * CELL;
      const wy = (node.gz + 0.85) * CELL;
      if (!inView(wx, wy)) continue;

      if (
        node.kind === 'silver_vein' ||
        node.kind === 'gold_vein' ||
        node.kind === 'iron_vein' ||
        node.kind === 'stone_vein'
      ) {
        const col =
          node.kind === 'gold_vein'
            ? '#facc15'
            : node.kind === 'silver_vein'
              ? '#67e8f9'
              : '#94a3b8';
        drawables.push({
          depth: wy,
          draw: (c) => {
            c.fillStyle = 'rgba(15, 23, 42, 0.28)';
            c.fillRect(Math.round(wx - 11), Math.round(wy - 4), 22, 6);
            c.fillStyle = '#475569';
            c.fillRect(Math.round(wx - 10), Math.round(wy - 14), 20, 11);
            c.fillStyle = col;
            c.fillRect(Math.round(wx - 6), Math.round(wy - 21), 5, 11);
            c.fillRect(Math.round(wx + 1), Math.round(wy - 18), 5, 8);
          },
        });
      }
    }

    // 4f. Live Server Express Caravans (Yellow Delivery Bus/Van!)
    for (const caravan of this.caravans.values()) {
      const { gx, gz } = worldToGridFloat(caravan.x, caravan.z, gridSize);
      const wx = gx * CELL;
      const wy = gz * CELL;
      if (!inView(wx, wy)) continue;
      const img = this.assets.get('bus_r');
      const isSelected =
        this.selectedEntity?.kind === 'caravan' && this.selectedEntity.id === caravan.id;
      hitBoxes.push({
        entity: { kind: 'caravan', id: caravan.id },
        x: worldToScreenX(wx - 36),
        y: worldToScreenY(wy - 42),
        w: 72 * this.zoom,
        h: 46 * this.zoom,
        depth: wy + 6,
      });
      drawables.push({
        depth: wy + 6,
        draw: (c) => {
          if (isSelected) {
            c.strokeStyle = '#facc15';
            c.lineWidth = 2;
            c.strokeRect(Math.round(wx - 38), Math.round(wy - 44), 76, 46);
          }
          if (img) c.drawImage(img, Math.round(wx - 36), Math.round(wy - 42), 72, 40);
          const bob = Math.sin(this.elapsedSec * 4) * 2;
          drawPixelBox(c, wx - 18, wy - 58 + bob, 36, 14, '#1e293b', '#facc15');
          c.font = 'bold 9px sans-serif';
          c.fillStyle = '#fde047';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText('商车', wx, wy - 51 + bob);
        },
      });
    }

    // 4g. Live Loot Briefcases
    for (const bag of this.lootBags.values()) {
      const { gx, gz } = worldToGridFloat(bag.x, bag.z, gridSize);
      const wx = gx * CELL;
      const wy = gz * CELL;
      if (!inView(wx, wy)) continue;
      hitBoxes.push({
        entity: { kind: 'loot', id: bag.id },
        x: worldToScreenX(wx - 10),
        y: worldToScreenY(wy - 14),
        w: 20 * this.zoom,
        h: 18 * this.zoom,
        depth: wy + 2,
      });
      drawables.push({
        depth: wy + 2,
        draw: (c) => {
          const bob = Math.sin(this.elapsedSec * 3.5 + gx) * 1.5;
          drawPixelBox(c, wx - 8, wy - 12 + bob, 16, 11, '#92400e', '#f59e0b');
          c.fillStyle = '#fde047';
          c.fillRect(Math.round(wx - 2), Math.round(wy - 8 + bob), 4, 2);
        },
      });
    }

    // 4h. Live Autonomous AI Pixel Citizens (EXACT 1:1 Human Scale with Modern.png doors & cars!)
    const folkSheet = this.assets.get('char_folk');
    const speechRenderQueue: Array<{
      wx: number;
      wy: number;
      text: string;
      priority: number;
      isVisitor?: boolean;
    }> = [];

    // Track per-building porch fan-out so multiple citizens inside the same venue never stack on one pixel
    const buildingSlotSeen = new Map<string, number>();

    for (const rec of this.agents.values()) {
      const agent = rec.data;
      let fanDxPx = 0;
      if (agent.insideBuildingId && !rec.isMoving) {
        const slotIdx = buildingSlotSeen.get(agent.insideBuildingId) ?? 0;
        buildingSlotSeen.set(agent.insideBuildingId, slotIdx + 1);
        const offsets = [0, -16, 16, -32, 32, -48, 48] as const;
        fanDxPx = offsets[slotIdx % offsets.length] ?? 0;
      }
      const wx = rec.curGx * CELL + fanDxPx;
      const wy = rec.curGz * CELL;
      if (!inView(wx, wy)) continue;
      const isSelected =
        this.selectedEntity?.kind === 'agent' && this.selectedEntity.id === agent.id;
      const isHovered = this.hoveredEntity?.kind === 'agent' && this.hoveredEntity.id === agent.id;
      const isFollowed = this.followAgentId === agent.id;
      const isOwned = this.ownedAgentIds.has(agent.id);
      const isWanted = agent.aggressor || agent.reputation <= WANTED_REPUTATION_THRESHOLD;
      const tribeColor = agent.tribeId ? (this.tribes.get(agent.tribeId)?.color ?? null) : null;

      // Exact 1:1 human-scale 40x40 pixel resident!
      const spriteSize = 40;
      const drawX = Math.round(wx - spriteSize * 0.5);
      const drawY = Math.round(wy - spriteSize + 4);

      hitBoxes.push({
        entity: { kind: 'agent', id: agent.id },
        x: worldToScreenX(drawX - 4),
        y: worldToScreenY(drawY - 6),
        w: (spriteSize + 8) * this.zoom,
        h: (spriteSize + 14) * this.zoom,
        depth: wy + 8,
      });

      const localEcho = this.localAgentSpeeches.get(agent.id);
      const bubble = this.activeSpeeches.get(agent.id);
      const bubbleText = localEcho?.text ?? bubble?.text ?? null;
      if (bubbleText && agent.status === 'awake') {
        const dist = Math.hypot(wx - this.camX, wy - this.camY);
        speechRenderQueue.push({
          wx,
          wy: drawY - 6,
          text: bubbleText,
          priority: (localEcho || isSelected || isFollowed ? -1000 : 0) + dist,
        });
      }

      drawables.push({
        depth: wy + 8,
        draw: (c) => {
          // Ground shadow + selection ring
          c.fillStyle = 'rgba(15, 23, 42, 0.36)';
          c.beginPath();
          c.ellipse(wx, wy + 2, 11, 5, 0, 0, Math.PI * 2);
          c.fill();

          if (isSelected || isFollowed || isHovered || isWanted) {
            c.strokeStyle = isWanted
              ? '#f87171'
              : isFollowed
                ? '#38bdf8'
                : isSelected
                  ? '#facc15'
                  : '#ffffff';
            c.lineWidth = isSelected || isFollowed ? 2.2 : 1.5;
            c.beginPath();
            c.ellipse(wx, wy + 2, 15, 7, 0, 0, Math.PI * 2);
            c.stroke();
          }

          const walkCycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
          const frame: 0 | 1 | 2 =
            agent.status === 'awake' && rec.isMoving
              ? walkCycle[Math.floor(rec.walkPhase) % 4]!
              : 1;
          const bob =
            agent.status === 'soul'
              ? Math.sin(this.elapsedSec * 3.5 + rec.folkIndex) * 4 - 4
              : agent.status === 'awake' && rec.isMoving
                ? -Math.abs(Math.sin(rec.walkPhase * Math.PI * 0.5)) * 1.6
                : 0;

          c.save();
          if (agent.status === 'soul') c.globalAlpha = 0.62;
          else if (agent.status === 'dead') c.globalAlpha = 0.44;
          if (folkSheet) {
            const rect = getFolkSpriteRect(rec.folkIndex, rec.dir, frame);
            c.drawImage(
              folkSheet,
              rect.sx,
              rect.sy,
              rect.sw,
              rect.sh,
              drawX,
              Math.round(drawY + bob),
              spriteSize,
              spriteSize,
            );
          }
          c.restore();

          if (agent.status === 'sleeping') {
            const zBob = Math.sin(this.elapsedSec * 2.6 + rec.folkIndex) * 2.5;
            c.font = 'bold 10px monospace';
            c.fillStyle = '#bae6fd';
            c.textAlign = 'center';
            c.fillText('Zzz', wx + 12, drawY + 2 + zBob);
          }

          // Crisp pixel resident nameplate beneath feet
          if (this.zoom >= 0.72 || isSelected || isOwned || isFollowed) {
            const label = isWanted ? `! ${agent.name}` : agent.name;
            c.font = '600 10px "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
            const tw = Math.ceil(c.measureText(label).width);
            const pw = tw + (tribeColor ? 16 : 10);
            const ph = 15;
            const px = Math.round(wx - pw * 0.5);
            const py = Math.round(wy + 7);
            const borderCol = isWanted
              ? '#f87171'
              : isOwned
                ? '#facc15'
                : isSelected || isFollowed
                  ? '#38bdf8'
                  : 'rgba(148, 163, 184, 0.7)';
            drawPixelBox(c, px, py, pw, ph, 'rgba(15, 23, 42, 0.88)', borderCol);
            if (tribeColor) {
              c.fillStyle = tribeColor;
              c.fillRect(px + 4, py + 5, 5, 5);
            }
            c.fillStyle = isWanted ? '#fca5a5' : isOwned ? '#fef08a' : '#f8fafc';
            c.textAlign = 'left';
            c.textBaseline = 'middle';
            c.fillText(label, px + (tribeColor ? 11 : 5), py + ph * 0.5 + 0.5);
          }
        },
      });
    }

    // 4i. Playable Pixel Visitor Avatar (exact 1:1 human scale + golden aura + live street speech bubble!)
    if (this.visitorActive) {
      const vwx = this.visitorGx * CELL;
      const vwy = this.visitorGz * CELL;
      const spriteSize = 40;
      const drawX = Math.round(vwx - spriteSize * 0.5);
      const drawY = Math.round(vwy - spriteSize + 4);

      if (
        this.visitorPath.length > 0 &&
        this.visitorDestGx !== null &&
        this.visitorDestGz !== null
      ) {
        const pathCopy = this.visitorPath.map((pt) => ({ x: pt.gx * CELL, y: pt.gz * CELL }));
        const dpx = this.visitorDestGx * CELL;
        const dpy = this.visitorDestGz * CELL;
        drawables.push({
          depth: dpy - 12,
          draw: (c) => {
            // Subtle golden A* dotted footpath waypoints around buildings!
            if (pathCopy.length > 1) {
              c.save();
              c.strokeStyle = 'rgba(250, 204, 21, 0.55)';
              c.lineWidth = 2;
              c.setLineDash([5, 5]);
              c.beginPath();
              c.moveTo(vwx, vwy);
              for (const pt of pathCopy) c.lineTo(pt.x, pt.y);
              c.stroke();
              c.restore();
            }
            const pulse = 7 + Math.sin(this.elapsedSec * 7) * 2.5;
            c.strokeStyle = 'rgba(250, 204, 21, 0.9)';
            c.lineWidth = 2;
            c.beginPath();
            c.ellipse(dpx, dpy, pulse, pulse * 0.5, 0, 0, Math.PI * 2);
            c.stroke();
          },
        });
      }

      if (this.visitorSpeech) {
        speechRenderQueue.push({
          wx: vwx,
          wy: drawY - 6,
          text: this.visitorSpeech.text,
          priority: -2000,
          isVisitor: true,
        });
      }

      drawables.push({
        depth: vwy + 9,
        draw: (c) => {
          // Golden visitor halo + ground shadow
          c.fillStyle = 'rgba(15, 23, 42, 0.38)';
          c.beginPath();
          c.ellipse(vwx, vwy + 2, 12, 5.5, 0, 0, Math.PI * 2);
          c.fill();

          const ringPulse = 15 + Math.sin(this.elapsedSec * 4.5) * 1.4;
          c.strokeStyle = '#facc15';
          c.lineWidth = 2.2;
          c.beginPath();
          c.ellipse(vwx, vwy + 2, ringPulse, ringPulse * 0.48, 0, 0, Math.PI * 2);
          c.stroke();

          const walkCycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
          const frame: 0 | 1 | 2 = this.visitorIsMoving
            ? walkCycle[Math.floor(this.visitorWalkPhase) % 4]!
            : 1;
          const bob = this.visitorIsMoving
            ? -Math.abs(Math.sin(this.visitorWalkPhase * Math.PI * 0.5)) * 1.8
            : 0;

          if (folkSheet) {
            const rect = getFolkSpriteRect(this.visitorFolkIndex, this.visitorDir, frame);
            c.drawImage(
              folkSheet,
              rect.sx,
              rect.sy,
              rect.sw,
              rect.sh,
              drawX,
              Math.round(drawY + bob),
              spriteSize,
              spriteSize,
            );
          }

          const label = `★ ${this.visitorName}`;
          c.font = '700 10px "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
          const tw = Math.ceil(c.measureText(label).width);
          const pw = tw + 12;
          const ph = 15;
          const px = Math.round(vwx - pw * 0.5);
          const py = Math.round(vwy + 8);
          drawPixelBox(c, px, py, pw, ph, 'rgba(30, 27, 16, 0.92)', '#facc15');
          c.fillStyle = '#fef08a';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.fillText(label, Math.round(vwx), py + ph * 0.5 + 0.5);
        },
      });
    }

    // 5. Execute Y-Sorted Depth Draw Pass!
    drawables.sort((a, b) => a.depth - b.depth);
    for (const item of drawables) {
      item.draw(ctx);
    }
    hitBoxes.sort((a, b) => a.depth - b.depth);
    this.lastHitBoxes = hitBoxes;

    // 6. Combat Effects
    for (const fx of this.combatEffects) {
      const t = Math.min(1, fx.age / fx.duration);
      const x = (fx.fromGx + (fx.toGx - fx.fromGx) * t) * CELL;
      const y = (fx.fromGz + (fx.toGz - fx.fromGz) * t) * CELL - 16 - Math.sin(t * Math.PI) * 10;
      ctx.fillStyle = fx.kind === 'melee' ? '#38bdf8' : '#fde047';
      ctx.fillRect(Math.round(x - 3), Math.round(y - 3), 6, 6);
    }

    // 7. Cozy Warm Golden Streetlamp & Window Glows at Dusk / Night!
    if (phase === 'night' || phase === 'dusk') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = phase === 'night' ? 1.0 : 0.45;
      for (const l of nightLights) {
        const rg = ctx.createRadialGradient(l.wx, l.wy, 4, l.wx, l.wy, l.r);
        rg.addColorStop(0, l.color);
        rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(l.wx, l.wy, l.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 7b. Ambient HD-2D Drifting Park Petals / Golden Sunlight Motes / Night Fireflies
    if (weather === 'clear' || weather === 'cloudy') {
      ctx.save();
      const t = this.elapsedSec;
      for (let i = 0; i < 22; i += 1) {
        const seedX = ((i * 197.3) % 1600) + 460;
        const seedY = ((i * 131.7) % 1500) + 480;
        const px = seedX + Math.sin(t * 0.45 + i * 1.7) * 28 + ((t * 9 + i * 31) % 140) - 70;
        const py = seedY + Math.cos(t * 0.6 + i * 2.1) * 18 + ((t * 6 + i * 19) % 90) - 45;
        if (!inView(px, py)) continue;
        const pulse = 0.35 + 0.45 * Math.sin(t * 2.4 + i);
        if (phase === 'night' || phase === 'dusk') {
          ctx.fillStyle = `rgba(253, 224, 71, ${pulse * 0.85})`;
          ctx.fillRect(Math.round(px), Math.round(py), 3, 3);
        } else {
          // Warm autumn maple & sakura petals drifting gently over boulevards & park
          ctx.fillStyle =
            i % 3 === 0
              ? `rgba(251, 182, 206, ${pulse * 0.8})`
              : i % 3 === 1
                ? `rgba(253, 224, 71, ${pulse * 0.72})`
                : `rgba(255, 251, 235, ${pulse * 0.6})`;
          ctx.fillRect(Math.round(px), Math.round(py), 3, 2);
        }
      }
      ctx.restore();
    }

    // 8. Non-Overlapping Crisp Rooftop Landmark Signs!
    rooftopSigns.sort((a, b) => a.priority - b.priority);
    const placedSigns: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const sign of rooftopSigns) {
      const estW = sign.text.length * 11 + 16;
      const estH = 18;
      const sx = sign.wx - estW * 0.5;
      const sy = sign.wy - estH;
      const overlaps = placedSigns.some(
        (p) =>
          sx < p.x + p.w + 6 && sx + estW + 6 > p.x && sy < p.y + p.h + 4 && sy + estH + 4 > p.y,
      );
      if (overlaps && sign.priority > 0) continue;
      placedSigns.push({ x: sx, y: sy, w: estW, h: estH });
      this.drawRooftopSign(ctx, sign.wx, sign.wy, sign.text, sign.color);
    }

    // 9. Smart Anti-Overlap Foreground HD-2D Speech Bubbles (neighboring citizens NEVER collide!)
    speechRenderQueue.sort((a, b) => a.priority - b.priority);
    const placedBubbles: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const sp of speechRenderQueue.slice(0, 5)) {
      this.drawPixelSpeechBubble(ctx, sp.wx, sp.wy, sp.text, placedBubbles, sp.isVisitor === true);
    }

    ctx.restore(); // End world camera transform

    // 10. Cinematic HD-2D Atmospheric Grade + Subtle Warm Sun Wash / Velvet Night Vignette
    const overlayByPhase: Record<DayPhase, string | null> = {
      dawn: 'rgba(255, 190, 125, 0.09)',
      day: null,
      dusk: 'rgba(182, 86, 114, 0.14)',
      night: 'rgba(8, 17, 42, 0.36)',
    };
    const tint = overlayByPhase[phase];
    if (tint) {
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, viewW, viewH);
    }
    if (phase === 'dawn' || phase === 'dusk' || (phase === 'day' && weather === 'clear')) {
      const sunWash = ctx.createRadialGradient(
        phase === 'dawn' ? viewW * 0.15 : viewW * 0.85,
        viewH * 0.08,
        20,
        phase === 'dawn' ? viewW * 0.15 : viewW * 0.85,
        viewH * 0.08,
        Math.max(viewW, viewH) * 0.65,
      );
      sunWash.addColorStop(
        0,
        phase === 'dusk'
          ? 'rgba(251, 146, 60, 0.14)'
          : phase === 'dawn'
            ? 'rgba(253, 224, 71, 0.13)'
            : 'rgba(254, 249, 195, 0.07)',
      );
      sunWash.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = sunWash;
      ctx.fillRect(0, 0, viewW, viewH);
    }
    // Subtle HD-2D edge vignette draws focus into the bustling pixel metropolis center
    const vig = ctx.createRadialGradient(
      viewW * 0.5,
      viewH * 0.5,
      Math.min(viewW, viewH) * 0.36,
      viewW * 0.5,
      viewH * 0.5,
      Math.max(viewW, viewH) * 0.72,
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, phase === 'night' ? 'rgba(4, 10, 22, 0.34)' : 'rgba(6, 14, 26, 0.18)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, viewW, viewH);

    if (weather === 'blizzard') {
      ctx.fillStyle = 'rgba(210, 232, 250, 0.08)';
      ctx.fillRect(0, 0, viewW, viewH);
    }

    // 11. Crisp Pixel Rain or Cozy Drifting Winter Snowflakes
    if (weather === 'rain') {
      ctx.strokeStyle = 'rgba(186, 230, 253, 0.5)';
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
      ctx.fillStyle = 'rgba(248, 252, 255, 0.86)';
      for (const drop of this.weatherDrops) {
        ctx.fillRect(Math.round(drop.x * viewW), Math.round(drop.y * viewH), drop.size, drop.size);
      }
    }

    ctx.restore();
  }

  private drawRooftopSign(
    ctx: CanvasRenderingContext2D,
    cx: number,
    bottomY: number,
    text: string,
    accentColor: string,
  ): void {
    ctx.font = '700 10px "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
    const tw = Math.ceil(ctx.measureText(text).width);
    const pw = tw + 12;
    const ph = 16;
    const x = Math.round(cx - pw * 0.5);
    const y = Math.round(bottomY - ph);
    drawPixelBox(ctx, x, y, pw, ph, 'rgba(13, 21, 36, 0.92)', accentColor);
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
    placedBubbles: Array<{ x: number; y: number; w: number; h: number }>,
    isVisitor: boolean,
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

    ctx.font = '600 10.5px "PingFang SC", "Noto Sans SC", system-ui, sans-serif';
    const maxW = Math.max(...lines.map((l) => Math.ceil(ctx.measureText(l).width)));
    const bw = Math.max(56, maxW + 18);
    const bh = lines.length === 1 ? 22 : 35;
    const bx = Math.round(cx - bw * 0.5);
    let by = Math.round(bottomY - bh - 6);

    // Smart anti-overlap stacker: lift bubble cleanly upward if it collides with another placed bubble
    let lifted = false;
    for (let guard = 0; guard < 5; guard += 1) {
      const hit = placedBubbles.find(
        (p) => bx < p.x + p.w + 5 && bx + bw + 5 > p.x && by < p.y + p.h + 5 && by + bh + 5 > p.y,
      );
      if (!hit) break;
      by = Math.round(hit.y - bh - 7);
      lifted = true;
    }
    placedBubbles.push({ x: bx, y: by, w: bw, h: bh });

    // Soft drop shadow + crisp HD-2D pill card
    ctx.fillStyle = 'rgba(6, 12, 24, 0.34)';
    ctx.fillRect(bx + 2, by + 3, bw, bh);

    const bgColor = isVisitor ? '#fefce8' : '#fcfbf4';
    const borderColor = isVisitor ? '#ca8a04' : '#1e293b';
    drawPixelBox(ctx, bx, by, bw, bh, bgColor, borderColor);

    // Subtle accent bar on left inner edge
    ctx.fillStyle = isVisitor ? '#facc15' : '#38bdf8';
    ctx.fillRect(bx + 2, by + 3, 2, bh - 6);

    // Pointer tail (slim dashed stem if lifted vertically over a neighbor's bubble)
    if (lifted) {
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.round(cx), by + bh + 1);
      ctx.lineTo(Math.round(cx), Math.round(bottomY - 3));
      ctx.stroke();
    } else {
      ctx.fillStyle = borderColor;
      ctx.fillRect(Math.round(cx - 3), by + bh - 1, 6, 3);
      ctx.fillRect(Math.round(cx - 1), by + bh + 2, 2, 2);
      ctx.fillStyle = bgColor;
      ctx.fillRect(Math.round(cx - 2), by + bh - 2, 4, 3);
    }

    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (lines.length === 1) {
      ctx.fillText(lines[0]!, Math.round(cx + 1), by + bh * 0.5 + 0.5);
    } else {
      ctx.fillText(lines[0]!, Math.round(cx + 1), by + 11.5);
      ctx.fillText(lines[1]!, Math.round(cx + 1), by + 24.5);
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
    const viewW = Math.max(1, this.container.clientWidth);
    const viewH = Math.max(1, this.container.clientHeight);
    const halfW = (viewW * 0.5) / Math.max(0.5, this.zoom);
    const halfH = (viewH * 0.5) / Math.max(0.5, this.zoom);
    const viewportBounds = {
      minGx: Math.max(0, Number(((this.camX - halfW) / CELL).toFixed(1))),
      maxGx: Math.min(64, Number(((this.camX + halfW) / CELL).toFixed(1))),
      minGz: Math.max(0, Number(((this.camY - halfH) / CELL).toFixed(1))),
      maxGz: Math.min(64, Number(((this.camY + halfH) / CELL).toFixed(1))),
    };
    const lookAt: LookAtTarget | null = this.hoveredEntity
      ? { entity: this.hoveredEntity, distance: 0 }
      : null;
    const lookSig = lookAt ? `${lookAt.entity.kind}:${lookAt.entity.id}` : 'none';
    const camSig = `${Math.round(viewportBounds.minGx)}:${Math.round(viewportBounds.minGz)}:${Math.round(viewportBounds.maxGx)}`;
    const sig = `${this.cameraMode}|${zoomPct}|${lookSig}|${camSig}`;
    if (!force && sig === this.lastTelemetrySig) return;
    this.lastTelemetrySig = sig;

    this.callbacks.onCameraTelemetry({
      mode: this.cameraMode,
      isFlying: this.cameraMode === 'overview',
      pointerLocked: false,
      yawDeg: 0,
      altitude: zoomPct,
      lookAt,
      viewportBounds,
    });
    this.emitVisitorTelemetry(force);
  }

  private emitVisitorTelemetry(force: boolean): void {
    if (!this.callbacks.onVisitorTelemetry) return;
    const gridSize = this.terrain?.gridSize ?? 64;
    const half = (gridSize * TILE_SIZE) / 2;
    const wx = Number((this.visitorGx * TILE_SIZE - half).toFixed(2));
    const wz = Number((this.visitorGz * TILE_SIZE - half).toFixed(2));
    const districtName = classifyDistrictLabel(this.visitorGx, this.visitorGz);

    let nearestAgentId: string | null = null;
    let nearestAgentName: string | null = null;
    let nearestDistance: number | null = null;
    if (this.visitorActive) {
      let bestDist = 21; // meters (~10.5 tiles)
      for (const rec of this.agents.values()) {
        if (rec.data.status !== 'awake') continue;
        const d = Math.hypot(rec.data.x - wx, rec.data.z - wz);
        if (d <= bestDist) {
          bestDist = d;
          nearestAgentId = rec.data.id;
          nearestAgentName = rec.data.name;
          nearestDistance = Number(d.toFixed(1));
        }
      }
    }

    const sig = `${this.visitorActive}|${Math.round(this.visitorGx * 2)}|${Math.round(this.visitorGz * 2)}|${nearestAgentId ?? ''}|${districtName}`;
    if (!force && sig === this.lastVisitorSig) return;
    this.lastVisitorSig = sig;

    this.callbacks.onVisitorTelemetry({
      active: this.visitorActive,
      x: wx,
      z: wz,
      gx: Number(this.visitorGx.toFixed(2)),
      gz: Number(this.visitorGz.toFixed(2)),
      districtName,
      nearestAgentId,
      nearestAgentName,
      nearestDistance,
    });
  }
}

export { WORLD_HALF_EXTENT, TILE_SIZE };
