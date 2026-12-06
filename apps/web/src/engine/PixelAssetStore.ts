/**
 * MIT-Licensed 2.5D Isometric Modern City Pixel-Art Sprite Store (ZERO React imports).
 * Loads all 49 pre-cropped crisp pixel PNGs from `/assets/pixel/` (Pogicity + AI-Town).
 */

export type PixelAssetKey =
  // Buildings
  | 'b_market_hall'
  | 'b_bank'
  | 'b_treasury'
  | 'b_mint'
  | 'b_watchtower'
  | 'b_shelter_1'
  | 'b_shelter_2'
  | 'b_shelter_3'
  | 'b_shelter_4'
  | 'b_shelter_5'
  | 'b_shelter_6'
  | 'b_shelter_7'
  | 'b_shop_cafe'
  | 'b_shop_bar'
  | 'b_storage'
  | 'b_workbench'
  | 'b_office_tech'
  | 'b_condos'
  | 'b_city_hall'
  | 'b_med_apt'
  // Street & park props
  | 'p_busshelter'
  | 'p_statue'
  | 'p_fountain'
  | 'p_bench_s'
  | 'p_bench_e'
  | 'p_park_table'
  | 'p_tree1'
  | 'p_tree2'
  | 'p_tree3'
  | 'p_tree4'
  | 'p_pine1'
  | 'p_pine2'
  | 'p_bush'
  // Ground tiles
  | 't_asphalt'
  | 't_grass'
  | 't_pavement'
  | 't_square'
  | 't_snow1'
  | 't_snow2'
  // 4-direction vehicles
  | 'c_taxi_n'
  | 'c_taxi_s'
  | 'c_taxi_e'
  | 'c_taxi_w'
  | 'c_jeep_n'
  | 'c_jeep_s'
  | 'c_jeep_e'
  | 'c_jeep_w'
  // Character sheets
  | 'char_folk'
  | 'char_peeps';

const ASSET_URLS: Record<PixelAssetKey, string> = {
  b_market_hall: '/assets/pixel/buildings/market_hall.png',
  b_bank: '/assets/pixel/buildings/bank.png',
  b_treasury: '/assets/pixel/buildings/treasury.png',
  b_mint: '/assets/pixel/buildings/mint.png',
  b_watchtower: '/assets/pixel/buildings/watchtower.png',
  b_shelter_1: '/assets/pixel/buildings/shelter_1.png',
  b_shelter_2: '/assets/pixel/buildings/shelter_2.png',
  b_shelter_3: '/assets/pixel/buildings/shelter_3.png',
  b_shelter_4: '/assets/pixel/buildings/shelter_4.png',
  b_shelter_5: '/assets/pixel/buildings/shelter_5.png',
  b_shelter_6: '/assets/pixel/buildings/shelter_6.png',
  b_shelter_7: '/assets/pixel/buildings/shelter_7.png',
  b_shop_cafe: '/assets/pixel/buildings/shop_cafe.png',
  b_shop_bar: '/assets/pixel/buildings/shop_bar.png',
  b_storage: '/assets/pixel/buildings/storage.png',
  b_workbench: '/assets/pixel/buildings/workbench.png',
  b_office_tech: '/assets/pixel/buildings/office_tech.png',
  b_condos: '/assets/pixel/buildings/condos.png',
  b_city_hall: '/assets/pixel/buildings/city_hall.png',
  b_med_apt: '/assets/pixel/buildings/med_apt.png',

  p_busshelter: '/assets/pixel/props/busshelter.png',
  p_statue: '/assets/pixel/props/statue.png',
  p_fountain: '/assets/pixel/props/fountain.png',
  p_bench_s: '/assets/pixel/props/bench_s.png',
  p_bench_e: '/assets/pixel/props/bench_e.png',
  p_park_table: '/assets/pixel/props/park_table.png',
  p_tree1: '/assets/pixel/props/tree1.png',
  p_tree2: '/assets/pixel/props/tree2.png',
  p_tree3: '/assets/pixel/props/tree3.png',
  p_tree4: '/assets/pixel/props/tree4.png',
  p_pine1: '/assets/pixel/props/pine1.png',
  p_pine2: '/assets/pixel/props/pine2.png',
  p_bush: '/assets/pixel/props/bush.png',

  t_asphalt: '/assets/pixel/tiles/asphalt.png',
  t_grass: '/assets/pixel/tiles/grass.png',
  t_pavement: '/assets/pixel/tiles/pavement.png',
  t_square: '/assets/pixel/tiles/square.png',
  t_snow1: '/assets/pixel/tiles/snow1.png',
  t_snow2: '/assets/pixel/tiles/snow2.png',

  c_taxi_n: '/assets/pixel/cars/taxi_n.png',
  c_taxi_s: '/assets/pixel/cars/taxi_s.png',
  c_taxi_e: '/assets/pixel/cars/taxi_e.png',
  c_taxi_w: '/assets/pixel/cars/taxi_w.png',
  c_jeep_n: '/assets/pixel/cars/jeep_n.png',
  c_jeep_s: '/assets/pixel/cars/jeep_s.png',
  c_jeep_e: '/assets/pixel/cars/jeep_e.png',
  c_jeep_w: '/assets/pixel/cars/jeep_w.png',

  char_folk: '/assets/pixel/chars/folk_32x32.png',
  char_peeps: '/assets/pixel/chars/peeps.png',
};

export type SpriteDirection = 'down' | 'left' | 'right' | 'up';

const DIR_ROW: Record<SpriteDirection, number> = {
  down: 0,
  left: 1,
  right: 2,
  up: 3,
};

export interface FolkSpriteRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

/**
 * Returns the exact 32x32 source rectangle inside `folk_32x32.png` (384x256, 8 modern AI-Town residents).
 * Layout: 4 residents per row x 2 rows; each resident occupies 96x128 (3 frames x 4 directions).
 */
export function getFolkSpriteRect(
  charIndex: number,
  direction: SpriteDirection,
  frame: 0 | 1 | 2,
): FolkSpriteRect {
  const safeIdx = ((charIndex % 8) + 8) % 8;
  const col = safeIdx % 4;
  const row = Math.floor(safeIdx / 4);
  return {
    sx: col * 96 + frame * 32,
    sy: row * 128 + DIR_ROW[direction] * 32,
    sw: 32,
    sh: 32,
  };
}

export function hashAgentToFolkIndex(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 8;
}

export class PixelAssetStore {
  private readonly images = new Map<PixelAssetKey, HTMLImageElement>();
  private readonly listeners = new Set<() => void>();
  private loadedCount = 0;
  private totalCount = 0;
  private started = false;
  private disposed = false;

  loadAll(): void {
    if (this.started) return;
    this.started = true;
    const entries = Object.entries(ASSET_URLS) as Array<[PixelAssetKey, string]>;
    this.totalCount = entries.length;

    for (const [key, url] of entries) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (this.disposed) return;
        this.images.set(key, img);
        this.loadedCount += 1;
        this.notify();
      };
      img.onerror = () => {
        if (this.disposed) return;
        this.loadedCount += 1;
        this.notify();
      };
      img.src = url;
    }
  }

  get(key: PixelAssetKey): HTMLImageElement | null {
    return this.images.get(key) ?? null;
  }

  isAllLoaded(): boolean {
    return this.totalCount > 0 && this.loadedCount >= this.totalCount;
  }

  onUpdate(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.images.clear();
  }

  private notify(): void {
    for (const cb of this.listeners) {
      cb();
    }
  }
}

/** Singleton shared across WorldScene & PreviewStage so sprites are fetched once! */
let sharedStore: PixelAssetStore | null = null;

export function getSharedPixelAssets(): PixelAssetStore {
  if (!sharedStore) {
    sharedStore = new PixelAssetStore();
    sharedStore.loadAll();
  }
  return sharedStore;
}
