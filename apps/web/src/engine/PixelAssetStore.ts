/**
 * Unified 1:1 Human-Scale 2.5D Modern Pixel Metropolis Sprite Store (ZERO React imports).
 * Loads 70+ cohesive MIT sprites extracted from `a16z-infra/ai-town` (`Modern.png` + `32x32folk.png`).
 */

export type PixelAssetKey =
  // Grand Civic & Commercial Landmarks
  | 'b_grand_bank'
  | 'b_city_hall'
  | 'b_clock_tower'
  | 'b_police'
  | 'b_hospital'
  | 'b_helipad'
  | 'b_corp_hq'
  | 'b_corp_wide'
  | 'b_hotel'
  | 'b_dept_store'
  // Residential Houses, Townhouses & Apartments
  | 'b_house_brown'
  | 'b_house_wood'
  | 'b_house_plum'
  | 'b_house_red'
  | 'b_house_blue'
  | 'b_townhouse_1'
  | 'b_townhouse_2'
  | 'b_townhouse_3'
  | 'b_townhouse_4'
  | 'b_apt_green'
  | 'b_apt_tan'
  | 'b_apt_cream'
  | 'b_apt_tall_1'
  | 'b_apt_tall_2'
  // Commercial High-Street Storefronts
  | 's_bakery'
  | 's_grocery'
  | 's_ramen'
  | 's_cafe'
  | 's_studio'
  // Food Trucks & Street Carts
  | 'p_food_cart'
  | 'p_truck_taco'
  | 'p_truck_icecream'
  | 'p_truck_pizza'
  // Parks, Sports Courts, Landmarks & Street Furniture
  | 'p_soccer'
  | 'p_basketball'
  | 'p_fountain_1'
  | 'p_statue_angel'
  | 'p_statue_civic'
  | 'p_slide'
  | 'p_swings'
  | 'p_lamp'
  | 'p_bench'
  | 'p_flower_box'
  | 'p_bus_stop'
  // Four-Season Trees
  | 't_oak'
  | 't_oak_planter'
  | 't_cypress'
  | 't_pine'
  | 't_maple_red'
  | 't_maple_gold'
  | 't_palm'
  // Seamless 32x32 Ground Tiles
  | 'g_grass'
  | 'g_cobble'
  | 'g_paver'
  | 'g_asphalt'
  | 'g_crosswalk_v'
  | 'g_crosswalk_h'
  // 4-Direction City Buses & Colored Sedans
  | 'bus_r'
  | 'bus_l'
  | 'bus_d'
  | 'bus_u'
  | 'car_blue_l'
  | 'car_blue_u'
  | 'car_blue_r'
  | 'car_blue_d'
  | 'car_red_l'
  | 'car_red_u'
  | 'car_red_r'
  | 'car_red_d'
  | 'car_green_l'
  | 'car_green_u'
  | 'car_green_r'
  | 'car_green_d'
  | 'car_orange_l'
  | 'car_orange_u'
  | 'car_orange_r'
  | 'car_orange_d'
  // Animated 4-Direction 32x32 AI-Town Residents
  | 'char_folk';

const ASSET_URLS: Record<PixelAssetKey, string> = {
  b_grand_bank: '/assets/modern/buildings/grand_bank.png',
  b_city_hall: '/assets/modern/buildings/city_hall.png',
  b_clock_tower: '/assets/modern/buildings/clock_tower.png',
  b_police: '/assets/modern/buildings/police.png',
  b_hospital: '/assets/modern/buildings/hospital.png',
  b_helipad: '/assets/modern/buildings/helipad.png',
  b_corp_hq: '/assets/modern/buildings/corp_hq.png',
  b_corp_wide: '/assets/modern/buildings/corp_wide.png',
  b_hotel: '/assets/modern/buildings/hotel.png',
  b_dept_store: '/assets/modern/buildings/dept_store.png',

  b_house_brown: '/assets/modern/buildings/house_brown.png',
  b_house_wood: '/assets/modern/buildings/house_wood.png',
  b_house_plum: '/assets/modern/buildings/house_plum.png',
  b_house_red: '/assets/modern/buildings/house_red.png',
  b_house_blue: '/assets/modern/buildings/house_blue.png',
  b_townhouse_1: '/assets/modern/buildings/townhouse_1.png',
  b_townhouse_2: '/assets/modern/buildings/townhouse_2.png',
  b_townhouse_3: '/assets/modern/buildings/townhouse_3.png',
  b_townhouse_4: '/assets/modern/buildings/townhouse_4.png',
  b_apt_green: '/assets/modern/buildings/apt_green.png',
  b_apt_tan: '/assets/modern/buildings/apt_tan.png',
  b_apt_cream: '/assets/modern/buildings/apt_cream.png',
  b_apt_tall_1: '/assets/modern/buildings/apt_tall_1.png',
  b_apt_tall_2: '/assets/modern/buildings/apt_tall_2.png',

  s_bakery: '/assets/modern/buildings/shop_bakery.png',
  s_grocery: '/assets/modern/buildings/shop_grocery.png',
  s_ramen: '/assets/modern/buildings/shop_ramen.png',
  s_cafe: '/assets/modern/buildings/shop_cafe.png',
  s_studio: '/assets/modern/buildings/shop_studio.png',

  p_food_cart: '/assets/modern/props/food_cart.png',
  p_truck_taco: '/assets/modern/props/truck_taco.png',
  p_truck_icecream: '/assets/modern/props/truck_icecream.png',
  p_truck_pizza: '/assets/modern/props/truck_pizza.png',

  p_soccer: '/assets/modern/props/soccer.png',
  p_basketball: '/assets/modern/props/basketball.png',
  p_fountain_1: '/assets/modern/props/fountain_1.png',
  p_statue_angel: '/assets/modern/props/statue_angel.png',
  p_statue_civic: '/assets/modern/props/statue_civic.png',
  p_slide: '/assets/modern/props/slide.png',
  p_swings: '/assets/modern/props/swings.png',
  p_lamp: '/assets/modern/props/lamp.png',
  p_bench: '/assets/modern/props/bench.png',
  p_flower_box: '/assets/modern/props/flower_box.png',
  p_bus_stop: '/assets/modern/props/bus_stop.png',

  t_oak: '/assets/modern/props/tree_oak.png',
  t_oak_planter: '/assets/modern/props/tree_oak_planter.png',
  t_cypress: '/assets/modern/props/tree_cypress.png',
  t_pine: '/assets/modern/props/tree_pine.png',
  t_maple_red: '/assets/modern/props/tree_maple_red.png',
  t_maple_gold: '/assets/modern/props/tree_maple_gold.png',
  t_palm: '/assets/modern/props/tree_palm.png',

  g_grass: '/assets/modern/tiles/grass.png',
  g_cobble: '/assets/modern/tiles/cobble.png',
  g_paver: '/assets/modern/tiles/paver.png',
  g_asphalt: '/assets/modern/tiles/asphalt.png',
  g_crosswalk_v: '/assets/modern/tiles/crosswalk_v.png',
  g_crosswalk_h: '/assets/modern/tiles/crosswalk_h.png',

  bus_r: '/assets/modern/cars/bus_r.png',
  bus_l: '/assets/modern/cars/bus_l.png',
  bus_d: '/assets/modern/cars/bus_d.png',
  bus_u: '/assets/modern/cars/bus_u.png',
  car_blue_l: '/assets/modern/cars/car_blue_l.png',
  car_blue_u: '/assets/modern/cars/car_blue_u.png',
  car_blue_r: '/assets/modern/cars/car_blue_r.png',
  car_blue_d: '/assets/modern/cars/car_blue_d.png',
  car_red_l: '/assets/modern/cars/car_red_l.png',
  car_red_u: '/assets/modern/cars/car_red_u.png',
  car_red_r: '/assets/modern/cars/car_red_r.png',
  car_red_d: '/assets/modern/cars/car_red_d.png',
  car_green_l: '/assets/modern/cars/car_green_l.png',
  car_green_u: '/assets/modern/cars/car_green_u.png',
  car_green_r: '/assets/modern/cars/car_green_r.png',
  car_green_d: '/assets/modern/cars/car_green_d.png',
  car_orange_l: '/assets/modern/cars/car_orange_l.png',
  car_orange_u: '/assets/modern/cars/car_orange_u.png',
  car_orange_r: '/assets/modern/cars/car_orange_r.png',
  car_orange_d: '/assets/modern/cars/car_orange_d.png',

  char_folk: '/assets/modern/chars/folk_32x32.png',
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

let sharedStore: PixelAssetStore | null = null;

export function getSharedPixelAssets(): PixelAssetStore {
  if (!sharedStore) {
    sharedStore = new PixelAssetStore();
    sharedStore.loadAll();
  }
  return sharedStore;
}
