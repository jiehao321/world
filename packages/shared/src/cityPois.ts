import { CITY_BUILDINGS, isUrbanSolidObstacleTile } from './cityBuildings.js';
import { type CityDistrictId } from './types.js';
import { gridToWorld, worldToGrid } from './protocol.js';

export type CityPoiKind =
  'bank' | 'exchange' | 'police' | 'civic' | 'hospital' | 'hotel' | 'commerce' | 'park' | 'plaza';

export interface CityPoiDefinition {
  readonly id: string;
  readonly name: string;
  readonly districtId: CityDistrictId;
  readonly kind: CityPoiKind;
  readonly gx: number;
  readonly gz: number;
  readonly radiusTiles: number;
  readonly description: string;
  /** Ambient indoor urban heating buffer (°C) provided when standing on this urban venue */
  readonly urbanWarmthBonus: number;
  /** Passive HP recovery per second for injured citizens resting at clinic/hospital POIs */
  readonly healPerSec: number;
}

export interface CityDistrictMeta {
  readonly id: CityDistrictId;
  readonly name: string;
  readonly centerGx: number;
  readonly centerGz: number;
}

export const CITY_DISTRICTS: readonly CityDistrictMeta[] = [
  { id: 'financial', name: '金融中心', centerGx: 24, centerGz: 24 },
  { id: 'municipal', name: '市政医疗区', centerGx: 39, centerGz: 24 },
  { id: 'commercial', name: '商业步行街', centerGx: 24, centerGz: 39 },
  { id: 'park', name: '中央公园', centerGx: 39, centerGz: 39 },
  { id: 'suburbs', name: '梧桐住宅与运河区', centerGx: 52, centerGz: 26 },
];

export const CITY_DISTRICT_NAMES: Record<CityDistrictId, string> = {
  financial: '金融中心',
  municipal: '市政医疗区',
  commercial: '商业步行街',
  park: '中央公园',
  suburbs: '梧桐住宅与运河区',
};

/**
 * Single Source of Truth for Star City's 64x64 Urban Landmarks & Functional POIs
 * shared identically by both backend simulation (`@world/server`) and 2.5D frontend (`@world/web`).
 */
export const CITY_POIS: readonly CityPoiDefinition[] = [
  {
    id: 'poi_bank',
    name: '星城中央银行',
    districtId: 'financial',
    kind: 'bank',
    gx: 21,
    gz: 24,
    radiusTiles: 4,
    description: '金融核心银行，支持星元存款、银行券发行与信用借贷。',
    urbanWarmthBonus: 8,
    healPerSec: 0,
  },
  {
    id: 'poi_exchange',
    name: '星城商品交易所',
    districtId: 'financial',
    kind: 'exchange',
    gx: 27,
    gz: 23,
    radiusTiles: 4,
    description: '全城限价撮合交易大厅，建材、原料与贵金属实时挂单成交。',
    urbanWarmthBonus: 8,
    healPerSec: 0,
  },
  {
    id: 'poi_police',
    name: '星城警署',
    districtId: 'financial',
    kind: 'police',
    gx: 21,
    gz: 29,
    radiusTiles: 4,
    description: '星城治安中枢，维护市政法案与街头安全。',
    urbanWarmthBonus: 8,
    healPerSec: 0,
  },
  {
    id: 'poi_city_hall',
    name: '星城市政厅',
    districtId: 'municipal',
    kind: 'civic',
    gx: 37,
    gz: 23,
    radiusTiles: 4,
    description: '市长办公、市民公约公示与商会税收统筹中枢。',
    urbanWarmthBonus: 8,
    healPerSec: 0,
  },
  {
    id: 'poi_hospital',
    name: '星城医院',
    districtId: 'municipal',
    kind: 'hospital',
    gx: 43,
    gz: 24,
    radiusTiles: 4.5,
    description: '现代都市综合医院，受伤居民靠近休整可加速康复 (+1.6 HP/s)。',
    urbanWarmthBonus: 12,
    healPerSec: 1.6,
  },
  {
    id: 'poi_hotel',
    name: '星城大酒店',
    districtId: 'municipal',
    kind: 'hotel',
    gx: 37,
    gz: 29,
    radiusTiles: 3.5,
    description: '恒温商务酒店与夜间社交大厅，提供都市暖气庇护。',
    urbanWarmthBonus: 10,
    healPerSec: 0.3,
  },
  {
    id: 'poi_commerce_street',
    name: '商业步行街美食广场',
    districtId: 'commercial',
    kind: 'commerce',
    gx: 25,
    gz: 39,
    radiusTiles: 5.5,
    description: '星城百货、烘焙坊、甜品屋、街角商铺与街头餐车云集之地。',
    urbanWarmthBonus: 9,
    healPerSec: 0,
  },
  {
    id: 'poi_park_lake',
    name: '中央公园镜湖广场',
    districtId: 'park',
    kind: 'park',
    gx: 39,
    gz: 39,
    radiusTiles: 5,
    description: '镜湖喷泉、绿茵足球场、篮球场与傍晚休闲社交胜地。',
    urbanWarmthBonus: 0,
    healPerSec: 0.15,
  },
  {
    id: 'poi_roundabout',
    name: '中央环岛广场',
    districtId: 'financial',
    kind: 'plaza',
    gx: 31,
    gz: 34,
    radiusTiles: 3.5,
    description: '四通八达的星城地理中心与公交枢纽。',
    urbanWarmthBonus: 4,
    healPerSec: 0,
  },
];

export function classifyCityDistrict(gx: number, gz: number): CityDistrictId {
  if (gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48) {
    if (gx <= 31 && gz <= 31) return 'financial';
    if (gx > 31 && gz <= 31) return 'municipal';
    if (gx <= 31 && gz > 31) return 'commercial';
    return 'park';
  }
  return 'suburbs';
}

export function getCityDistrictByWorldCoords(
  x: number,
  z: number,
): {
  id: CityDistrictId;
  name: string;
} {
  const { gx, gz } = worldToGrid(x, z);
  const id = classifyCityDistrict(gx, gz);
  return { id, name: CITY_DISTRICT_NAMES[id] };
}

export function findCityPoiAtWorldCoords(x: number, z: number): CityPoiDefinition | null {
  const { gx, gz } = worldToGrid(x, z);
  let best: CityPoiDefinition | null = null;
  let bestDist = Infinity;
  for (const poi of CITY_POIS) {
    const d = Math.hypot(gx - poi.gx, gz - poi.gz);
    if (d <= poi.radiusTiles && d < bestDist) {
      bestDist = d;
      best = poi;
    }
  }
  return best;
}

export function getCityPoiWorldPos(poiId: string): { x: number; z: number } | null {
  const poi = CITY_POIS.find((p) => p.id === poiId);
  if (!poi) return null;
  return gridToWorld(poi.gx, poi.gz);
}

/**
 * Unified Star City Urban Zoning Rules (shared between backend terrain/building & frontend renderer!).
 * Guarantees ZERO invisible rivers inside downtown and ZERO AI buildings on roads, roundabout,
 * Mirror Pond, Soccer Field, Basketball Court, Helipad, or hero civic landmarks.
 */
export function isDowntownCoreTile(gx: number, gz: number): boolean {
  return gx >= 14 && gx <= 49 && gz >= 14 && gz <= 49;
}

export function isUrbanRoadTile(gx: number, gz: number): boolean {
  const onVMain = gx >= 30 && gx <= 32;
  const onHMain = gz >= 30 && gz <= 32;
  const inRing = gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48;
  const onVRing = inRing && (gx === 15 || gx === 16 || gx === 47 || gx === 48);
  const onHRing = inRing && (gz === 15 || gz === 16 || gz === 47 || gz === 48);
  const inRoundabout = Math.hypot(gx + 0.5 - 31.5, gz + 0.5 - 31.5) < 4.2;
  return onVMain || onHMain || onVRing || onHRing || inRoundabout;
}

export function isUrbanParkWaterOrCourtTile(gx: number, gz: number): boolean {
  // Central Park Mirror Pond (34..36, 35..38) + 1-tile stone embankment margin
  if (gx >= 34 && gx <= 36 && gz >= 35 && gz <= 38) return true;
  // Central Park Soccer Pitch (40..46, 35..39)
  if (gx >= 40 && gx <= 46 && gz >= 35 && gz <= 39) return true;
  // Central Park Basketball Court (34..38, 41..45)
  if (gx >= 34 && gx <= 38 && gz >= 41 && gz <= 45) return true;
  // Central Park Playground (41..45, 42..45)
  if (gx >= 41 && gx <= 45 && gz >= 42 && gz <= 45) return true;
  // Star City Hospital Helipad & Ambulance Apron (41..46, 25..29)
  if (gx >= 41 && gx <= 46 && gz >= 25 && gz <= 29) return true;
  // Downtown Express Caravan Bay & Metro Plaza (23..29, 34..36)
  if (gx >= 23 && gx <= 29 && gz >= 34 && gz <= 36) return true;
  // Mirror Pond south cobblestone bench promenade (34..39, 39..40)
  if (gx >= 34 && gx <= 39 && gz >= 39 && gz <= 40) return true;
  // Busy boulevard sidewalk rims facing the Central Roundabout & intersections
  if ((gx === 29 || gx === 33 || gx === 34) && gz >= 17 && gz <= 46) return true;
  if ((gz === 29 || gz === 33 || gz === 34) && gx >= 17 && gx <= 46) return true;
  return false;
}

/**
 * Reserved footprints of Star City's permanent HD-2D civic & commercial landmarks so AI builders
 * never pave over Star City Dept Store, Cinema, Police HQ, Library, Hospital, or Flower Shop.
 */
const PROTECTED_LANDMARK_RECTS: ReadonlyArray<{
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}> = [
  // NW Financial: Grand Bank, Press Tower, Exchange, Police HQ, AI HQ (protect front plaza row z=24..25 too!)
  { x0: 18, z0: 19, x1: 23, z1: 25 },
  { x0: 25, z0: 19, x1: 29, z1: 25 },
  { x0: 18, z0: 25, x1: 23, z1: 29 },
  { x0: 25, z0: 25, x1: 29, z1: 29 },
  // NE Municipal: City Hall, Hospital, Hotel, Clock Tower, 24H Pharmacy
  { x0: 35, z0: 19, x1: 39, z1: 24 },
  { x0: 41, z0: 19, x1: 45, z1: 24 },
  { x0: 35, z0: 25, x1: 40, z1: 29 },
  // SW Commercial: Dept Store, Bakery, Cafe, Cinema, Night Bar, Bookstore
  { x0: 18, z0: 35, x1: 23, z1: 39 },
  { x0: 18, z0: 40, x1: 22, z1: 46 },
  { x0: 23, z0: 43, x1: 29, z1: 46 },
  // Park Flower Shop & Gazebo
  { x0: 37, z0: 35, x1: 39, z1: 38 },
  // Cultural North Library & West Gym & East Waterfront Pier
  { x0: 35, z0: 10, x1: 39, z1: 14 },
  { x0: 10, z0: 35, x1: 14, z1: 38 },
  { x0: 50, z0: 35, x1: 53, z1: 38 },
];

export function isUrbanNoBuildZone(gx: number, gz: number, blueprint?: string): boolean {
  if (isUrbanSolidObstacleTile(gx, gz)) return true;
  if (isUrbanRoadTile(gx, gz)) return true;
  if (isUrbanParkWaterOrCourtTile(gx, gz)) return true;
  // Protect Ring Road sidewalks, Grand Boulevard outer sidewalks, East Canal quay & suburban cobblestone lanes!
  if ((gx === 14 || gx === 17 || gx === 46 || gx === 49) && gz >= 14 && gz <= 49) return true;
  if ((gz === 14 || gz === 17 || gz === 46 || gz === 49) && gx >= 14 && gx <= 49) return true;
  if (gx === 29 || gx === 33 || gz === 29 || gz === 33) return true;
  if (gx >= 8 && gx <= 9 && gz >= 17 && gz <= 46) return true;
  if (gx >= 52 && gx <= 56 && gz >= 5 && gz <= 58) return true;
  if (gz >= 8 && gz <= 9 && gx >= 17 && gx <= 60) return true;
  if (gz >= 54 && gz <= 55 && gx >= 17 && gx <= 60) return true;

  // Protect ALL 49 static Star City buildings (both civic landmarks & suburban villas/townhouses + front porch!)
  for (const b of CITY_BUILDINGS) {
    const r = b.solidRect;
    if (gx >= r.x0 - 1 && gx <= r.x1 + 1 && gz >= r.z0 - 1 && gz <= r.z1 + 1) {
      return true;
    }
    if (gx === b.doorTile.gx && gz === b.doorTile.gz) {
      return true;
    }
  }

  for (const r of PROTECTED_LANDMARK_RECTS) {
    if (gx >= r.x0 && gx <= r.x1 && gz >= r.z0 && gz <= r.z1) return true;
  }
  // Keep agricultural farm_plots off concrete financial/municipal/commercial stone plazas!
  if (blueprint === 'farm_plot') {
    const dist = classifyCityDistrict(gx, gz);
    if (dist === 'financial' || dist === 'municipal' || dist === 'commercial') {
      return true;
    }
  }
  return false;
}
