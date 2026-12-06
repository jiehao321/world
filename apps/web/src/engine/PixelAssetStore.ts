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
  // Expanded Full-Town HD-2D Urban Landmarks (v0.9.0)
  | 'b_metro_station'
  | 'b_cinema'
  | 'b_library'
  | 'b_press_hq'
  | 'b_night_bar'
  | 'b_gym'
  | 'b_pharmacy'
  | 'b_flower_shop'
  | 'b_bookstore'
  | 'b_waterfront_pier'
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
  // Expanded Full-Town Micro-Urban Street Props (v0.9.0)
  | 'p_newsstand'
  | 'p_vending'
  | 'p_traffic_light'
  | 'p_bike_rack'
  | 'p_billboard'
  | 'p_coffee_patio'
  | 'p_mail_booth'
  | 'p_gazebo'
  | 'p_construction'
  | 'p_info_kiosk'
  | 'p_planter_hedge'
  // Four-Season Trees
  | 't_oak'
  | 't_oak_planter'
  | 't_cypress'
  | 't_pine'
  | 't_maple_red'
  | 't_maple_gold'
  | 't_palm'
  | 't_cherry'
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
  // Special Urban Service & Transit Vehicles (v0.9.0 + v0.12.0 4-dir orthogonal fleet)
  | 'veh_police'
  | 'veh_ambulance'
  | 'veh_taxi'
  | 'veh_scooter'
  | 'car_taxi_l'
  | 'car_taxi_u'
  | 'car_taxi_r'
  | 'car_taxi_d'
  | 'car_white_l'
  | 'car_white_u'
  | 'car_white_r'
  | 'car_white_d'
  | 'car_black_l'
  | 'car_black_u'
  | 'car_black_r'
  | 'car_black_d'
  | 'car_police_l'
  | 'car_police_u'
  | 'car_police_r'
  | 'car_police_d'
  | 'bus_mod_l'
  | 'bus_mod_u'
  | 'bus_mod_r'
  | 'bus_mod_d'
  // HD-2D Cutaway Interior Furniture Atlas (40 orthogonal pieces, v0.12.0)
  | 'interior_atlas'
  // Animated 4-Direction 32x32 AI-Town Residents
  | 'char_folk';

const EMISSIVE_KEYS: readonly PixelAssetKey[] = [
  'b_grand_bank',
  'b_city_hall',
  'b_clock_tower',
  'b_police',
  'b_hospital',
  'b_helipad',
  'b_corp_hq',
  'b_corp_wide',
  'b_hotel',
  'b_dept_store',
  'b_metro_station',
  'b_cinema',
  'b_library',
  'b_press_hq',
  'b_night_bar',
  'b_gym',
  'b_pharmacy',
  'b_flower_shop',
  'b_bookstore',
  'b_waterfront_pier',
  'b_house_brown',
  'b_house_wood',
  'b_house_plum',
  'b_house_red',
  'b_house_blue',
  'b_townhouse_1',
  'b_townhouse_2',
  'b_townhouse_3',
  'b_townhouse_4',
  'b_apt_green',
  'b_apt_tan',
  'b_apt_cream',
  'b_apt_tall_1',
  'b_apt_tall_2',
  's_bakery',
  's_grocery',
  's_ramen',
  's_cafe',
  's_studio',
];

export const VISITOR_PORTRAIT_URL = '/assets/modern/portraits/visitor.png';

const MODERN_STUDIO_PALETTES: ReadonlyArray<readonly [string, string, string]> = [
  ['#0f2942', '#1d4ed8', '#38bdf8'],
  ['#1f2937', '#334155', '#facc15'],
  ['#133a32', '#0d9488', '#5eead4'],
  ['#2b193d', '#6d28d9', '#c4b5fd'],
  ['#3b1d2a', '#be185d', '#f9a8d4'],
  ['#3a2512', '#b45309', '#fcd34d'],
  ['#172554', '#0369a1', '#7dd3fc'],
  ['#1e293b', '#0f766e', '#34d399'],
];

const AVATAR_DATA_URL_CACHE = new Map<string, string>();

function buildSvgFallbackAvatar(name: string, paletteIdx: number): string {
  const [bg0, bg1, ring] =
    MODERN_STUDIO_PALETTES[paletteIdx % MODERN_STUDIO_PALETTES.length] ??
    MODERN_STUDIO_PALETTES[0]!;
  const ch = Array.from(name.trim())[0] ?? '星';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg0}"/><stop offset="100%" stop-color="${bg1}"/></linearGradient></defs><rect width="64" height="64" rx="10" fill="url(#g)"/><rect x="2" y="2" width="60" height="60" rx="8" fill="none" stroke="${ring}" stroke-opacity="0.55" stroke-width="2"/><text x="32" y="39" font-family="sans-serif" font-size="24" font-weight="700" fill="#f8fafc" text-anchor="middle">${ch}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/**
 * Generates a razor-sharp 64x64 modern pixel bust portrait cropped directly from the citizen's
 * live `folk_32x32.png` urban character sprite (`imageSmoothingEnabled = false`), eliminating
 * legacy medieval portraits while keeping 1:1 visual identity between street sprites and UI cards.
 */
export function getAgentPortraitUrl(name: string, agentId?: string): string {
  const keySeed = agentId && agentId.length > 0 ? agentId : name.trim();
  const folkIdx = hashAgentToFolkIndex(keySeed);
  let paletteHash = 0;
  for (let i = 0; i < keySeed.length; i += 1) {
    paletteHash = (paletteHash * 31 + keySeed.charCodeAt(i)) >>> 0;
  }
  const paletteIdx = paletteHash % MODERN_STUDIO_PALETTES.length;
  const cacheKey = `${folkIdx}:${paletteIdx}`;
  const cached = AVATAR_DATA_URL_CACHE.get(cacheKey);
  if (cached) return cached;

  if (typeof document === 'undefined') {
    return buildSvgFallbackAvatar(name, paletteIdx);
  }

  const folkImg = sharedStore?.get('char_folk') ?? null;
  if (!folkImg) {
    // Trigger shared asset preload if not started yet; return crisp SVG until folk_32x32 decodes
    getSharedPixelAssets();
    return buildSvgFallbackAvatar(name, paletteIdx);
  }

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return buildSvgFallbackAvatar(name, paletteIdx);
  }

  const [bg0, bg1, accent] = MODERN_STUDIO_PALETTES[paletteIdx] ?? MODERN_STUDIO_PALETTES[0]!;
  const grad = ctx.createLinearGradient(0, 0, 64, 64);
  grad.addColorStop(0, bg0);
  grad.addColorStop(1, bg1);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);

  // Subtle modern skyline grid accent behind bust
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fillRect(6, 42, 52, 2);
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.22;
  ctx.beginPath();
  ctx.arc(32, 36, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.imageSmoothingEnabled = false;
  const rect = getFolkSpriteRect(folkIdx, 'down', 1);
  // Crop head & upper torso (sy+1 .. sy+25) and upscale crisp 2.3x centered in frame
  ctx.drawImage(folkImg, rect.sx + 2, rect.sy + 1, 28, 25, 4, 6, 56, 54);

  const dataUrl = canvas.toDataURL('image/png');
  AVATAR_DATA_URL_CACHE.set(cacheKey, dataUrl);
  return dataUrl;
}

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

  b_metro_station: '/assets/modern/buildings/metro_station.png',
  b_cinema: '/assets/modern/buildings/cinema_theater.png',
  b_library: '/assets/modern/buildings/library_museum.png',
  b_press_hq: '/assets/modern/buildings/press_tower.png',
  b_night_bar: '/assets/modern/buildings/night_bar_lounge.png',
  b_gym: '/assets/modern/buildings/gym_fitness.png',
  b_pharmacy: '/assets/modern/buildings/pharmacy_clinic.png',
  b_flower_shop: '/assets/modern/buildings/flower_shop.png',
  b_bookstore: '/assets/modern/buildings/bookstore_cafe.png',
  b_waterfront_pier: '/assets/modern/buildings/waterfront_pier.png',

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

  p_newsstand: '/assets/modern/props/prop_newsstand.png',
  p_vending: '/assets/modern/props/prop_vending_machine.png',
  p_traffic_light: '/assets/modern/props/prop_traffic_light.png',
  p_bike_rack: '/assets/modern/props/prop_bike_rack.png',
  p_billboard: '/assets/modern/props/prop_neon_billboard.png',
  p_coffee_patio: '/assets/modern/props/prop_coffee_patio.png',
  p_mail_booth: '/assets/modern/props/prop_mail_booth.png',
  p_gazebo: '/assets/modern/props/prop_gazebo.png',
  p_construction: '/assets/modern/props/prop_construction_site.png',
  p_info_kiosk: '/assets/modern/props/prop_info_kiosk.png',
  p_planter_hedge: '/assets/modern/props/prop_planter_hedge.png',

  t_oak: '/assets/modern/props/tree_oak.png',
  t_oak_planter: '/assets/modern/props/tree_oak_planter.png',
  t_cypress: '/assets/modern/props/tree_cypress.png',
  t_pine: '/assets/modern/props/tree_pine.png',
  t_maple_red: '/assets/modern/props/tree_maple_red.png',
  t_maple_gold: '/assets/modern/props/tree_maple_gold.png',
  t_palm: '/assets/modern/props/tree_palm.png',
  t_cherry: '/assets/modern/props/tree_cherry.png',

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

  veh_police: '/assets/modern/cars/veh_police_car.png',
  veh_ambulance: '/assets/modern/cars/veh_ambulance.png',
  veh_taxi: '/assets/modern/cars/veh_taxi.png',
  veh_scooter: '/assets/modern/cars/veh_delivery_scooter.png',

  car_taxi_l: '/assets/modern/cars/car_taxi_l.png',
  car_taxi_u: '/assets/modern/cars/car_taxi_u.png',
  car_taxi_r: '/assets/modern/cars/car_taxi_r.png',
  car_taxi_d: '/assets/modern/cars/car_taxi_d.png',
  car_white_l: '/assets/modern/cars/car_white_l.png',
  car_white_u: '/assets/modern/cars/car_white_u.png',
  car_white_r: '/assets/modern/cars/car_white_r.png',
  car_white_d: '/assets/modern/cars/car_white_d.png',
  car_black_l: '/assets/modern/cars/car_black_l.png',
  car_black_u: '/assets/modern/cars/car_black_u.png',
  car_black_r: '/assets/modern/cars/car_black_r.png',
  car_black_d: '/assets/modern/cars/car_black_d.png',
  car_police_l: '/assets/modern/cars/car_police_l.png',
  car_police_u: '/assets/modern/cars/car_police_u.png',
  car_police_r: '/assets/modern/cars/car_police_r.png',
  car_police_d: '/assets/modern/cars/car_police_d.png',
  bus_mod_l: '/assets/modern/cars/bus_mod_l.png',
  bus_mod_u: '/assets/modern/cars/bus_mod_u.png',
  bus_mod_r: '/assets/modern/cars/bus_mod_r.png',
  bus_mod_d: '/assets/modern/cars/bus_mod_d.png',

  interior_atlas: '/assets/modern/interiors/interior_atlas.png',

  char_folk: '/assets/modern/chars/folk_32x32.png',
};

export type InteriorSpriteKey =
  | 'bed_double'
  | 'sofa_l'
  | 'dining_set'
  | 'kitchen_counter'
  | 'fridge_steel'
  | 'bookshelf_wide'
  | 'tv_console'
  | 'wardrobe_oak'
  | 'study_desk'
  | 'plant_monstera'
  | 'floor_lamp'
  | 'rug_woven'
  | 'armchair_set'
  | 'vanity_sink'
  | 'island_bar'
  | 'shoe_cabinet'
  | 'bakery_counter'
  | 'cafe_table'
  | 'jazz_bar_counter'
  | 'grand_piano'
  | 'ramen_counter'
  | 'diner_booth'
  | 'grocery_shelf'
  | 'drink_cooler'
  | 'book_table'
  | 'checkout_counter'
  | 'flower_table'
  | 'jukebox_palm'
  | 'bank_counter'
  | 'vault_door'
  | 'trader_desk'
  | 'conference_table'
  | 'hospital_bed'
  | 'pharmacy_cabinet'
  | 'reception_desk'
  | 'police_desk'
  | 'gym_treadmill'
  | 'gym_weights'
  | 'library_table'
  | 'cooler_filing';

export interface SpriteSliceRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export const INTERIOR_SPRITE_RECTS: Record<InteriorSpriteKey, SpriteSliceRect> = {
  bed_double: { sx: 8, sy: 8, sw: 88, sh: 92 },
  sofa_l: { sx: 106, sy: 8, sw: 109, sh: 68 },
  dining_set: { sx: 225, sy: 8, sw: 88, sh: 94 },
  kitchen_counter: { sx: 323, sy: 8, sw: 108, sh: 60 },
  fridge_steel: { sx: 441, sy: 8, sw: 50, sh: 102 },
  bookshelf_wide: { sx: 501, sy: 8, sw: 99, sh: 94 },
  tv_console: { sx: 610, sy: 8, sw: 88, sh: 84 },
  wardrobe_oak: { sx: 708, sy: 8, sw: 70, sh: 104 },
  study_desk: { sx: 788, sy: 8, sw: 88, sh: 96 },
  plant_monstera: { sx: 886, sy: 8, sw: 70, sh: 88 },
  floor_lamp: { sx: 966, sy: 8, sw: 32, sh: 88 },
  rug_woven: { sx: 8, sy: 122, sw: 104, sh: 66 },
  armchair_set: { sx: 122, sy: 122, sw: 102, sh: 65 },
  vanity_sink: { sx: 234, sy: 122, sw: 50, sh: 100 },
  island_bar: { sx: 294, sy: 122, sw: 96, sh: 78 },
  shoe_cabinet: { sx: 400, sy: 122, sw: 73, sh: 90 },
  bakery_counter: { sx: 483, sy: 122, sw: 146, sh: 89 },
  cafe_table: { sx: 639, sy: 122, sw: 122, sh: 66 },
  jazz_bar_counter: { sx: 771, sy: 122, sw: 114, sh: 122 },
  grand_piano: { sx: 895, sy: 122, sw: 114, sh: 114 },
  ramen_counter: { sx: 8, sy: 254, sw: 143, sh: 85 },
  diner_booth: { sx: 161, sy: 254, sw: 127, sh: 97 },
  grocery_shelf: { sx: 298, sy: 254, sw: 118, sh: 102 },
  drink_cooler: { sx: 426, sy: 254, sw: 69, sh: 104 },
  book_table: { sx: 505, sy: 254, sw: 108, sh: 86 },
  checkout_counter: { sx: 623, sy: 254, sw: 122, sh: 90 },
  flower_table: { sx: 755, sy: 254, sw: 106, sh: 110 },
  jukebox_palm: { sx: 871, sy: 254, sw: 114, sh: 103 },
  bank_counter: { sx: 8, sy: 374, sw: 131, sh: 91 },
  vault_door: { sx: 149, sy: 374, sw: 100, sh: 101 },
  trader_desk: { sx: 259, sy: 374, sw: 102, sh: 106 },
  conference_table: { sx: 371, sy: 374, sw: 128, sh: 116 },
  hospital_bed: { sx: 509, sy: 374, sw: 106, sh: 130 },
  pharmacy_cabinet: { sx: 625, sy: 374, sw: 91, sh: 114 },
  reception_desk: { sx: 726, sy: 374, sw: 122, sh: 84 },
  police_desk: { sx: 858, sy: 374, sw: 111, sh: 102 },
  gym_treadmill: { sx: 8, sy: 514, sw: 112, sh: 102 },
  gym_weights: { sx: 130, sy: 514, sw: 123, sh: 88 },
  library_table: { sx: 263, sy: 514, sw: 120, sh: 79 },
  cooler_filing: { sx: 393, sy: 514, sw: 94, sh: 106 },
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
  private readonly emissives = new Map<PixelAssetKey, HTMLImageElement>();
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

    // Preload matching HD-2D night window emissive masks for all 29 buildings & storefronts
    for (const key of EMISSIVE_KEYS) {
      const baseUrl = ASSET_URLS[key];
      const emUrl = baseUrl.replace('/buildings/', '/emissive/');
      const emImg = new Image();
      emImg.decoding = 'async';
      emImg.onload = () => {
        if (this.disposed) return;
        this.emissives.set(key, emImg);
        this.notify();
      };
      emImg.src = emUrl;
    }
  }

  get(key: PixelAssetKey): HTMLImageElement | null {
    return this.images.get(key) ?? null;
  }

  getEmissive(key: PixelAssetKey): HTMLImageElement | null {
    return this.emissives.get(key) ?? null;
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
    this.emissives.clear();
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
