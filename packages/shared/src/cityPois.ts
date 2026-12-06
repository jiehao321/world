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
