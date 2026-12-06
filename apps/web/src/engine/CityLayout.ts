import { TILE_SIZE, type PublicStructureSummary, type TerrainSummary } from '@world/shared';
import { type PixelAssetKey } from './PixelAssetStore.js';

export type UrbanSurface =
  | 'grass'
  | 'cobble'
  | 'paver'
  | 'road_h'
  | 'road_v'
  | 'road_cross'
  | 'water'
  | 'bridge_h'
  | 'bridge_v';

export interface MasterplanPiece {
  readonly id: string;
  readonly asset: PixelAssetKey;
  /** Bottom-center anchor in tile coordinates (gx, gz) */
  readonly gx: number;
  readonly gz: number;
  /** Target rendered width in logical world pixels (CELL_PX = 40) */
  readonly drawW: number;
  /** True for ground-flat landmarks (soccer field, basketball court, helipad) */
  readonly flatGround?: boolean;
  readonly label?: string;
  readonly labelColor?: string;
  readonly warmGlow?: boolean;
}

export interface CityVehicle {
  readonly id: string;
  readonly kind: 'bus' | 'blue' | 'red' | 'green' | 'orange';
  /** Waypoints in tile coords (loops smoothly along avenues & inner ring road!) */
  readonly loop: ReadonlyArray<{ gx: number; gz: number }>;
  segIndex: number;
  segT: number;
  speed: number; // tiles per second
  gx: number;
  gz: number;
  dir: 'l' | 'r' | 'u' | 'd';
}

export interface CityLayoutPlan {
  readonly gridSize: number;
  readonly centerGx: number;
  readonly centerGz: number;
  readonly surfaces: readonly UrbanSurface[];
  readonly groundDecals: readonly MasterplanPiece[];
  readonly buildings: readonly MasterplanPiece[];
  readonly props: readonly MasterplanPiece[];
  readonly vehicles: CityVehicle[];
}

export function worldToGridFloat(
  wx: number,
  wz: number,
  gridSize: number,
): { gx: number; gz: number } {
  const half = (gridSize * TILE_SIZE) / 2;
  return {
    gx: (wx + half) / TILE_SIZE,
    gz: (wz + half) / TILE_SIZE,
  };
}

function hash2d(x: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Hand-Crafted 6-District 2.5D Modern Pixel Metropolis Masterplan (`像素星城 · Agent Town`).
 * Built on the exact 64x64 server grid (`CELL_PX = 40px` -> 2560x2560px lush pixel metropolis):
 * - Grand Central Boulevards (3-tile wide N-S & E-W avenues) + Procedural Seamless Central Roundabout
 * - Full 2-tile Inner Ring Road loop with smooth cruising yellow city buses & 4-color sedans
 * - 6 Distinct, Architecturally Cohesive Neighborhoods:
 *   1. Financial & Civic Core (NW): Grand Bank, Exchange, AI Tech HQ, Police HQ & Angel Plaza
 *   2. Municipal & Medical Campus (NE): City Hall, Repaired Hospital + Helipad, Grand Hotel & Clock Tower
 *   3. Bustling Commercial High Street (SW): Dept Store, Bakery, Café, Ramen, Fresh Market, Studio & Food Trucks
 *   4. Central Park & Sports Arena (SE): Landscaped Mirror Pond, Soccer Field, Basketball Court, Playground & Groves
 *   5. Wutong Residential Suburbs (Outer Ring N/S/E/W + NE Citizen District): Houses, Townhouses & Apartments
 *   6. Star River Waterfront Canal (Outer river with 2.5D stone quay embankments & avenue bridges!)
 */
export function buildCityLayout(
  terrain: TerrainSummary,
  structures: readonly PublicStructureSummary[],
): CityLayoutPlan {
  const { gridSize, biomes, seed } = terrain;
  const surfaces = new Array<UrbanSurface>(gridSize * gridSize).fill('grass');

  const setRect = (x0: number, z0: number, x1: number, z1: number, kind: UrbanSurface): void => {
    for (let gz = Math.max(0, z0); gz <= Math.min(gridSize - 1, z1); gz += 1) {
      for (let gx = Math.max(0, x0); gx <= Math.min(gridSize - 1, x1); gx += 1) {
        surfaces[gz * gridSize + gx] = kind;
      }
    }
  };

  // 1. District ground zoning (plazas, sidewalks, spotless opaque cobblestone promenades, emerald lawns)
  // Frame the entire Inner Ring Road with clean travertine sidewalks
  setRect(14, 14, 49, 49, 'paver');

  // NW Financial & Civic Core (travertine plaza)
  setRect(18, 18, 29, 29, 'paver');
  // NE Municipal & Medical Campus (travertine courtyard)
  setRect(34, 18, 45, 29, 'paver');
  // SW Commercial High Street (spotless cobblestone promenade + north sidewalk rim)
  setRect(18, 34, 29, 45, 'cobble');
  setRect(18, 33, 29, 34, 'paver');
  // SE Central Park & Sports Arena (lush grass + cobblestone lakeside walkways + deliberate Mirror Pond!)
  setRect(34, 34, 45, 45, 'grass');
  setRect(34, 33, 45, 34, 'paver');
  setRect(34, 39, 45, 40, 'cobble');
  setRect(38, 35, 39, 45, 'cobble');
  // Landscaped Central Park Mirror Pond (clean 3x4 stone-walled pond — clears live lakeside shops at gx=38!)
  setRect(34, 35, 36, 38, 'water');

  // Outer Residential Suburbs: green garden lawns + cozy cobblestone neighborhood lanes!
  setRect(4, 18, 13, 45, 'grass');
  setRect(50, 18, 59, 45, 'grass');
  setRect(18, 4, 45, 13, 'grass');
  setRect(18, 50, 45, 59, 'grass');
  // Cobblestone lanes through all 4 outer suburbs + NE live citizen district
  setRect(8, 17, 9, 46, 'cobble');
  setRect(53, 8, 54, 46, 'cobble');
  setRect(17, 8, 58, 9, 'cobble');
  setRect(17, 54, 46, 55, 'cobble');
  setRect(49, 14, 59, 15, 'cobble');

  // 2. Carve Grand 3-Tile Central Boulevards & Full 2-Tile Inner Ring Road!
  const isVMain = (gx: number): boolean => gx >= 30 && gx <= 32;
  const isHMain = (gz: number): boolean => gz >= 30 && gz <= 32;
  const isVRing = (gx: number): boolean => gx === 15 || gx === 16 || gx === 47 || gx === 48;
  const isHRing = (gz: number): boolean => gz === 15 || gz === 16 || gz === 47 || gz === 48;

  for (let gz = 2; gz < gridSize - 2; gz += 1) {
    for (let gx = 2; gx < gridSize - 2; gx += 1) {
      const inRingBox = gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48;
      const onV = isVMain(gx) || (inRingBox && isVRing(gx));
      const onH = isHMain(gz) || (inRingBox && isHRing(gz));
      if (onV && onH) {
        surfaces[gz * gridSize + gx] = 'road_cross';
      } else if (onV) {
        surfaces[gz * gridSize + gx] = 'road_v';
      } else if (onH) {
        surfaces[gz * gridSize + gx] = 'road_h';
      }
    }
  }

  // 3. Outer Star River Waterfront Canal (live server `river` strictly outside Inner Ring so downtown plazas stay spotless!)
  for (let gz = 0; gz < gridSize; gz += 1) {
    for (let gx = 0; gx < gridSize; gx += 1) {
      const idx = gz * gridSize + gx;
      if (biomes[idx] !== 'river') continue;
      // Keep the entire Inner Downtown Core (14..49) free of raw wilderness river slashes
      if (gx >= 14 && gx <= 49 && gz >= 14 && gz <= 49) continue;
      const cur = surfaces[idx]!;
      if (cur === 'road_h' || cur === 'road_cross') {
        surfaces[idx] = 'bridge_h';
      } else if (cur === 'road_v') {
        surfaces[idx] = 'bridge_v';
      } else {
        surfaces[idx] = 'water';
      }
    }
  }

  const isDryBuildable = (gx: number, gz: number): boolean => {
    if (gx < 2 || gz < 2 || gx >= gridSize - 2 || gz >= gridSize - 2) return false;
    const s = surfaces[gz * gridSize + gx]!;
    return s === 'grass' || s === 'paver' || s === 'cobble';
  };

  // Track cells occupied by real server structures so ambient masterplan buildings NEVER overlap them!
  const occupiedByLive = new Set<string>();
  for (const s of structures) {
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        occupiedByLive.add(`${s.gx + dx},${s.gz + dz}`);
      }
    }
  }

  // Physically accurate 2.5D top-down footprint test: extends UPWARD from bottom-center anchor (gz - hUp .. gz)
  const isFootprintFree = (
    cx: number,
    cz: number,
    halfW: number,
    hUp: number,
    allowCobble = true,
  ): boolean => {
    const x0 = Math.floor(cx - halfW + 0.02);
    const x1 = Math.floor(cx + halfW - 0.02);
    const z0 = Math.floor(cz - hUp + 0.02);
    const z1 = Math.floor(cz - 0.05);
    for (let gz = z0; gz <= z1; gz += 1) {
      for (let gx = x0; gx <= x1; gx += 1) {
        if (!isDryBuildable(gx, gz)) return false;
        if (!allowCobble && surfaces[gz * gridSize + gx] === 'cobble') return false;
        if (occupiedByLive.has(`${gx},${gz}`)) return false;
      }
    }
    return true;
  };

  // 4. Ground-Flat Masterplan Landmarks (Soccer Field, Basketball Court, Helipad — Roundabout is seamlessly rendered procedurally!)
  const groundDecals: MasterplanPiece[] = [
    {
      id: 'mp_soccer',
      asset: 'p_soccer',
      gx: 42.9,
      gz: 38.8,
      drawW: 204,
      flatGround: true,
    },
    {
      id: 'mp_basketball',
      asset: 'p_basketball',
      gx: 36.1,
      gz: 45.0,
      drawW: 146,
      flatGround: true,
    },
    {
      id: 'mp_helipad',
      asset: 'b_helipad',
      gx: 43.7,
      gz: 28.9,
      drawW: 122,
      flatGround: true,
    },
  ];

  // 5. Hand-Crafted Architectural Landmarks Across ALL 6 Districts!
  const candidateBuildings: Array<MasterplanPiece & { halfW: number; hUp: number }> = [
    // --- DISTRICT 1: FINANCIAL & CIVIC CORE (NW: 18..29, 18..29) ---
    {
      id: 'mp_grand_bank',
      asset: 'b_grand_bank',
      gx: 20.8,
      gz: 24.1,
      drawW: 184,
      halfW: 2.0,
      hUp: 4.5,
      label: '星城中央银行',
      labelColor: '#93c5fd',
      warmGlow: true,
    },
    {
      id: 'mp_corp_wide',
      asset: 'b_corp_wide',
      gx: 26.8,
      gz: 23.2,
      drawW: 170,
      halfW: 1.9,
      hUp: 3.4,
      label: '星城交易所',
      labelColor: '#fde047',
      warmGlow: true,
    },
    {
      id: 'mp_police',
      asset: 'b_police',
      gx: 20.8,
      gz: 28.9,
      drawW: 164,
      halfW: 1.9,
      hUp: 3.1,
      label: '星城警署',
      labelColor: '#bae6fd',
      warmGlow: true,
    },
    {
      id: 'mp_corp_hq',
      asset: 'b_corp_hq',
      gx: 26.9,
      gz: 28.9,
      drawW: 126,
      halfW: 1.4,
      hUp: 3.8,
      label: 'AI 创新大厦',
      labelColor: '#38bdf8',
      warmGlow: true,
    },

    // --- DISTRICT 2: MUNICIPAL & MEDICAL CAMPUS (NE: 34..45, 18..29) ---
    {
      id: 'mp_city_hall',
      asset: 'b_city_hall',
      gx: 37.1,
      gz: 23.6,
      drawW: 180,
      halfW: 2.0,
      hUp: 4.1,
      label: '星城市政厅',
      labelColor: '#fbbf24',
      warmGlow: true,
    },
    {
      id: 'mp_hospital',
      asset: 'b_hospital',
      gx: 43.1,
      gz: 23.4,
      drawW: 180,
      halfW: 2.0,
      hUp: 3.8,
      label: '星城医院',
      labelColor: '#7dd3fc',
      warmGlow: true,
    },
    {
      id: 'mp_hotel',
      asset: 'b_hotel',
      gx: 36.5,
      gz: 29.0,
      drawW: 132,
      halfW: 1.5,
      hUp: 3.8,
      label: '星城大酒店',
      labelColor: '#f9a8d4',
      warmGlow: true,
    },
    {
      id: 'mp_clock_tower',
      asset: 'b_clock_tower',
      gx: 40.3,
      gz: 28.8,
      drawW: 64,
      halfW: 0.65,
      hUp: 2.6,
      label: '星城钟楼',
      labelColor: '#fde68a',
      warmGlow: true,
    },

    // --- DISTRICT 3: BUSTLING COMMERCIAL HIGH STREET (SW: 18..29, 34..45) ---
    {
      id: 'mp_dept_store',
      asset: 'b_dept_store',
      gx: 20.8,
      gz: 38.2,
      drawW: 164,
      halfW: 1.9,
      hUp: 2.6,
      label: '星城百货',
      labelColor: '#fda4af',
      warmGlow: true,
    },
    {
      id: 'mp_bakery',
      asset: 's_bakery',
      gx: 26.6,
      gz: 37.6,
      drawW: 114,
      halfW: 1.3,
      hUp: 1.4,
      warmGlow: true,
    },
    {
      id: 'mp_cafe',
      asset: 's_cafe',
      gx: 20.4,
      gz: 41.6,
      drawW: 114,
      halfW: 1.3,
      hUp: 1.4,
      label: '街角甜品屋',
      labelColor: '#fde68a',
      warmGlow: true,
    },
    {
      id: 'mp_studio',
      asset: 's_studio',
      gx: 27.3,
      gz: 41.6,
      drawW: 114,
      halfW: 1.3,
      hUp: 1.4,
      warmGlow: true,
    },
    {
      id: 'mp_supermarket',
      asset: 'b_apt_tall_1',
      gx: 20.5,
      gz: 45.4,
      drawW: 136,
      halfW: 1.5,
      hUp: 2.0,
      label: '24H 超市',
      labelColor: '#86efac',
      warmGlow: true,
    },
    {
      id: 'mp_ramen',
      asset: 's_ramen',
      gx: 24.7,
      gz: 45.2,
      drawW: 104,
      halfW: 1.1,
      hUp: 1.4,
      warmGlow: true,
    },
    {
      id: 'mp_grocery',
      asset: 's_grocery',
      gx: 28.0,
      gz: 45.2,
      drawW: 104,
      halfW: 1.1,
      hUp: 1.6,
      warmGlow: true,
    },

    // --- DISTRICT 5: COZY WUTONG RESIDENTIAL SUBURBS (All 4 Outer Sides + NE Citizen District!) ---
    // North Suburbs (gz ~ 13.6 & 7.2)
    {
      id: 'mp_n_th1',
      asset: 'b_townhouse_1',
      gx: 19.6,
      gz: 13.6,
      drawW: 82,
      halfW: 0.9,
      hUp: 3.5,
      warmGlow: true,
    },
    {
      id: 'mp_n_th2',
      asset: 'b_townhouse_2',
      gx: 22.3,
      gz: 13.6,
      drawW: 82,
      halfW: 0.9,
      hUp: 3.2,
      warmGlow: true,
    },
    {
      id: 'mp_n_th3',
      asset: 'b_townhouse_3',
      gx: 25.0,
      gz: 13.6,
      drawW: 82,
      halfW: 0.9,
      hUp: 3.2,
      warmGlow: true,
    },
    {
      id: 'mp_n_th4',
      asset: 'b_townhouse_4',
      gx: 27.7,
      gz: 13.6,
      drawW: 82,
      halfW: 0.9,
      hUp: 3.2,
      warmGlow: true,
    },
    {
      id: 'mp_n_h1',
      asset: 'b_house_red',
      gx: 35.8,
      gz: 13.6,
      drawW: 96,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_n_h2',
      asset: 'b_house_blue',
      gx: 39.6,
      gz: 13.6,
      drawW: 96,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_n_h3',
      asset: 'b_house_wood',
      gx: 43.4,
      gz: 13.6,
      drawW: 96,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_n_apt1',
      asset: 'b_apt_cream',
      gx: 47.4,
      gz: 13.4,
      drawW: 112,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    // NE Live Citizen Neighborhood (gx 50..59, gz 6..18)
    {
      id: 'mp_ne_h1',
      asset: 'b_house_plum',
      gx: 51.6,
      gz: 13.4,
      drawW: 96,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_ne_h2',
      asset: 'b_house_red',
      gx: 56.8,
      gz: 13.4,
      drawW: 96,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_ne_apt',
      asset: 'b_apt_tall_2',
      gx: 51.6,
      gz: 7.4,
      drawW: 122,
      halfW: 1.4,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_ne_cafe',
      asset: 's_bakery',
      gx: 56.8,
      gz: 7.4,
      drawW: 108,
      halfW: 1.2,
      hUp: 1.4,
      warmGlow: true,
    },

    // West Suburbs (gx ~ 12.2 & 6.0)
    {
      id: 'mp_w_a1',
      asset: 'b_apt_tall_2',
      gx: 12.0,
      gz: 21.8,
      drawW: 126,
      halfW: 1.4,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_w_a2',
      asset: 'b_apt_cream',
      gx: 12.0,
      gz: 27.4,
      drawW: 116,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_w_h1',
      asset: 'b_house_brown',
      gx: 12.0,
      gz: 37.6,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_w_h2',
      asset: 'b_house_plum',
      gx: 12.0,
      gz: 43.4,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_w_outer1',
      asset: 'b_house_blue',
      gx: 6.0,
      gz: 24.4,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_w_outer2',
      asset: 'b_house_red',
      gx: 6.0,
      gz: 38.8,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },

    // South Suburbs (gz ~ 53.2)
    {
      id: 'mp_s_a1',
      asset: 'b_apt_green',
      gx: 20.6,
      gz: 53.2,
      drawW: 118,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_s_a2',
      asset: 'b_apt_tan',
      gx: 25.4,
      gz: 53.2,
      drawW: 118,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_s_h1',
      asset: 'b_house_blue',
      gx: 36.2,
      gz: 53.2,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_s_h2',
      asset: 'b_house_red',
      gx: 40.4,
      gz: 53.2,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_s_th4',
      asset: 'b_townhouse_4',
      gx: 44.4,
      gz: 53.2,
      drawW: 84,
      halfW: 0.9,
      hUp: 3.2,
      warmGlow: true,
    },

    // East Suburbs (gx ~ 51.6 & 56.8)
    {
      id: 'mp_e_h1',
      asset: 'b_house_wood',
      gx: 51.4,
      gz: 21.8,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_e_h2',
      asset: 'b_house_brown',
      gx: 51.4,
      gz: 27.6,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
    {
      id: 'mp_e_a1',
      asset: 'b_apt_cream',
      gx: 51.4,
      gz: 37.8,
      drawW: 116,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_e_a2',
      asset: 'b_apt_green',
      gx: 51.4,
      gz: 43.4,
      drawW: 116,
      halfW: 1.3,
      hUp: 2.0,
      warmGlow: true,
    },
    {
      id: 'mp_e_outer1',
      asset: 'b_townhouse_1',
      gx: 57.2,
      gz: 24.4,
      drawW: 84,
      halfW: 0.9,
      hUp: 3.4,
      warmGlow: true,
    },
    {
      id: 'mp_e_outer2',
      asset: 'b_house_blue',
      gx: 57.2,
      gz: 39.2,
      drawW: 98,
      halfW: 1.1,
      hUp: 2.8,
      warmGlow: true,
    },
  ];

  const buildings: MasterplanPiece[] = [];
  for (const b of candidateBuildings) {
    if (isFootprintFree(b.gx, b.gz, b.halfW, b.hUp, true)) {
      buildings.push(b);
      for (let gz = Math.floor(b.gz - b.hUp + 0.02); gz <= Math.floor(b.gz - 0.05); gz += 1) {
        for (
          let gx = Math.floor(b.gx - b.halfW + 0.02);
          gx <= Math.floor(b.gx + b.halfW - 0.02);
          gx += 1
        ) {
          occupiedByLive.add(`${gx},${gz}`);
        }
      }
    }
  }

  // 6. Curated Street Furniture, Roundabout Fountain, Playground, Food Trucks & Spotless Four-Season Trees!
  const props: MasterplanPiece[] = [];
  const pushSafeProp = (p: MasterplanPiece, allowRoundaboutCenter = false): void => {
    const gx = Math.floor(p.gx);
    const gz = Math.floor(p.gz);
    if (!allowRoundaboutCenter && !isDryBuildable(gx, gz)) return;
    // Never place street furniture inside the roundabout asphalt apron!
    if (!allowRoundaboutCenter && Math.hypot(p.gx - 31.5, p.gz - 31.5) < 3.15) return;
    props.push(p);
  };

  // Roundabout Centerpiece Fountain (dead-center on landscaped circular island!)
  pushSafeProp(
    {
      id: 'mp_center_fountain',
      asset: 'p_fountain_1',
      gx: 31.5,
      gz: 32.15,
      drawW: 62,
      warmGlow: true,
    },
    true,
  );

  // Civic Plaza Statues & Central Park Lakeside Overlook Fountain (all on dry plazas!)
  pushSafeProp({ id: 'mp_statue_nw', asset: 'p_statue_angel', gx: 24.0, gz: 27.3, drawW: 48 });
  pushSafeProp({ id: 'mp_statue_ne', asset: 'p_statue_civic', gx: 39.9, gz: 25.1, drawW: 34 });
  pushSafeProp({ id: 'mp_fountain_park', asset: 'p_fountain_1', gx: 37.5, gz: 38.9, drawW: 48 });

  // Central Park Children's Playground (SE corner of Central Park)
  pushSafeProp({ id: 'mp_slide', asset: 'p_slide', gx: 41.6, gz: 44.2, drawW: 34 });
  pushSafeProp({ id: 'mp_swings', asset: 'p_swings', gx: 43.9, gz: 44.0, drawW: 52 });

  // Commercial High-Street & Park Food Trucks + Clean Bus Stops (well outside roundabout curb!)
  pushSafeProp({
    id: 'mp_truck_taco',
    asset: 'p_truck_taco',
    gx: 24.1,
    gz: 40.9,
    drawW: 78,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_truck_icecream',
    asset: 'p_truck_icecream',
    gx: 36.4,
    gz: 34.4,
    drawW: 78,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_truck_pizza',
    asset: 'p_truck_pizza',
    gx: 24.1,
    gz: 37.6,
    drawW: 72,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_w',
    asset: 'p_bus_stop',
    gx: 27.2,
    gz: 33.9,
    drawW: 54,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_n',
    asset: 'p_bus_stop',
    gx: 35.4,
    gz: 29.4,
    drawW: 54,
    warmGlow: true,
  });

  // Evenly-spaced glowing streetlamps lining Central Boulevards & Inner Ring (strictly on dry sidewalks!)
  const lampCoords: Array<[number, number]> = [
    [29.4, 20.5],
    [29.4, 25.5],
    [33.6, 20.5],
    [33.6, 25.5],
    [29.4, 37.5],
    [29.4, 43.5],
    [33.6, 37.5],
    [33.6, 43.5],
    [19.8, 29.5],
    [25.2, 29.5],
    [37.8, 29.5],
    [43.4, 29.5],
    [19.8, 33.7],
    [25.2, 33.7],
    [38.4, 33.7],
    [43.4, 33.7],
    [17.4, 21.5],
    [17.4, 41.5],
    [46.5, 21.5],
    [46.5, 41.5],
    // NE residential avenue lamps
    [52.6, 13.8],
    [52.6, 22.5],
    [52.6, 38.5],
  ];
  for (let i = 0; i < lampCoords.length; i += 1) {
    const [lx, lz] = lampCoords[i]!;
    pushSafeProp({
      id: `mp_lamp_${i}`,
      asset: 'p_lamp',
      gx: lx,
      gz: lz,
      drawW: 36,
      warmGlow: true,
    });
  }

  // Park benches & colorful flower boxes around Central Park lakeside promenade, Civic Plazas & Commercial Street
  const benchCoords: Array<[number, number]> = [
    [35.2, 39.8],
    [37.2, 39.8],
    [41.2, 40.2],
    [24.0, 35.6],
    [24.0, 42.6],
    [24.0, 29.1],
    [38.8, 29.1],
  ];
  for (let i = 0; i < benchCoords.length; i += 1) {
    const [bx, bz] = benchCoords[i]!;
    pushSafeProp({ id: `mp_bench_${i}`, asset: 'p_bench', gx: bx, gz: bz, drawW: 30 });
    if (i % 2 === 0) {
      pushSafeProp({
        id: `mp_fbox_${i}`,
        asset: 'p_flower_box',
        gx: bx + 1.15,
        gz: bz,
        drawW: 42,
      });
    }
  }

  // Spotless 4-Season Tree Pool (ZERO clipped trees!)
  const treePool: readonly PixelAssetKey[] = [
    't_oak',
    't_maple_red',
    't_pine',
    't_maple_gold',
    't_cypress',
  ];
  // Boulevard sidewalk planter trees (south sidewalk tucked cleanly at gz=34.15 so avenue traffic stays 100% unobstructed!)
  for (const pos of [
    [18.6, 29.5],
    [23.2, 29.5],
    [39.8, 29.5],
    [45.1, 29.5],
    [18.6, 34.15],
    [23.2, 34.15],
    [40.4, 34.15],
    [45.1, 34.15],
    [29.4, 18.8],
    [33.6, 18.8],
    [29.4, 45.2],
    [33.6, 45.2],
  ] as const) {
    pushSafeProp({
      id: `mp_stree_${pos[0]}_${pos[1]}`,
      asset: (pos[0] + pos[1]) % 3 < 1 ? 't_maple_red' : 't_oak_planter',
      gx: pos[0],
      gz: pos[1],
      drawW: 44,
    });
  }

  // Curated Central Park Showcase Trees (framing the playground & sports courts neatly!)
  for (const [tx, tz, asset, dw] of [
    [40.4, 42.2, 't_pine', 54],
    [45.0, 42.0, 't_maple_red', 52],
    [40.3, 45.2, 't_oak', 46],
    [45.2, 45.2, 't_maple_gold', 52],
    [34.5, 45.2, 't_oak_planter', 42],
  ] as const) {
    pushSafeProp({
      id: `mp_park_hero_${tx}_${tz}`,
      asset,
      gx: tx,
      gz: tz,
      drawW: dw,
    });
  }

  // Lush Outer Suburb & Waterfront Park Groves (respecting roads, buildings, pond, sports courts & helipad!)
  let treeCount = 0;
  for (let gz = 3; gz < gridSize - 3; gz += 2) {
    for (let gx = 3; gx < gridSize - 3; gx += 2) {
      if (treeCount >= 115) break;
      const surf = surfaces[gz * gridSize + gx];
      if (surf !== 'grass') continue;
      // Keep Central Park core curated (handled above!)
      if (gx >= 34 && gx <= 46 && gz >= 34 && gz <= 46) continue;
      if (gx >= 41 && gx <= 46 && gz >= 25 && gz <= 29) continue;
      if (occupiedByLive.has(`${gx},${gz}`)) continue;

      const h = hash2d(gx, gz, seed + 511);
      if (h > 0.28) continue;
      const h2 = hash2d(gx + 19, gz + 7, seed + 83);
      const asset = treePool[Math.floor(h2 * treePool.length) % treePool.length]!;
      pushSafeProp({
        id: `mp_ptree_${gx}_${gz}`,
        asset,
        gx: gx + (h2 - 0.5) * 0.65,
        gz: gz + (h - 0.14) * 2.2,
        drawW: asset === 't_cypress' ? 32 : 52 + Math.round(h2 * 12),
      });
      treeCount += 1;
    }
  }

  // 7. Smooth Right-Hand-Lane Cruising Pixel Traffic (Yellow City Buses + 4-Color Sedans!)
  // Inner Ring Road sits on tiles 15..16 (lanes at 15.55 & 16.55) and 47..48 (lanes at 47.55 & 48.55)!
  const ringCW: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 15.55, gz: 15.55 },
    { gx: 48.45, gz: 15.55 },
    { gx: 48.45, gz: 48.45 },
    { gx: 15.55, gz: 48.45 },
  ];
  const ringCCW: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 16.55, gz: 47.45 },
    { gx: 47.45, gz: 47.45 },
    { gx: 47.45, gz: 16.55 },
    { gx: 16.55, gz: 16.55 },
  ];
  // 3-Tile Central Boulevards (30..32): Eastbound on gz=32.25, Westbound on gz=30.75; Southbound on gx=30.75, Northbound on gx=32.25!
  const ewBoulevardWest: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 4.0, gz: 32.25 },
    { gx: 27.4, gz: 32.25 },
    { gx: 27.4, gz: 30.75 },
    { gx: 4.0, gz: 30.75 },
  ];
  const ewBoulevardEast: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 35.6, gz: 32.25 },
    { gx: 60.0, gz: 32.25 },
    { gx: 60.0, gz: 30.75 },
    { gx: 35.6, gz: 30.75 },
  ];
  const nsBoulevardNorth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 30.75, gz: 4.0 },
    { gx: 30.75, gz: 27.4 },
    { gx: 32.25, gz: 27.4 },
    { gx: 32.25, gz: 4.0 },
  ];
  const nsBoulevardSouth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 30.75, gz: 35.6 },
    { gx: 30.75, gz: 60.0 },
    { gx: 32.25, gz: 60.0 },
    { gx: 32.25, gz: 35.6 },
  ];

  const makeCar = (
    id: string,
    kind: CityVehicle['kind'],
    loop: ReadonlyArray<{ gx: number; gz: number }>,
    segIndex: number,
    segT: number,
    speed: number,
  ): CityVehicle => {
    const a = loop[segIndex % loop.length]!;
    const b = loop[(segIndex + 1) % loop.length]!;
    const dx = b.gx - a.gx;
    const dz = b.gz - a.gz;
    const dir: CityVehicle['dir'] =
      Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'r' : 'l') : dz >= 0 ? 'd' : 'u';
    return {
      id,
      kind,
      loop,
      segIndex: segIndex % loop.length,
      segT,
      speed,
      gx: a.gx + dx * segT,
      gz: a.gz + dz * segT,
      dir,
    };
  };

  const vehicles: CityVehicle[] = [
    makeCar('v_bus_1', 'bus', ringCW, 0, 0.22, 2.2),
    makeCar('v_bus_2', 'bus', ringCW, 2, 0.42, 2.2),
    makeCar('v_car_1', 'red', ringCW, 1, 0.32, 3.1),
    makeCar('v_car_2', 'blue', ringCW, 3, 0.58, 3.0),
    makeCar('v_car_3', 'green', ringCCW, 0, 0.46, 3.0),
    makeCar('v_car_4', 'orange', ringCCW, 2, 0.24, 3.2),
    makeCar('v_car_5', 'blue', ewBoulevardWest, 0, 0.45, 2.9),
    makeCar('v_car_6', 'red', ewBoulevardEast, 2, 0.4, 3.0),
    makeCar('v_bus_3', 'bus', nsBoulevardNorth, 0, 0.38, 2.3),
    makeCar('v_car_7', 'orange', nsBoulevardSouth, 2, 0.48, 3.1),
  ];

  return {
    gridSize,
    centerGx: 31.5,
    centerGz: 31.5,
    surfaces,
    groundDecals,
    buildings,
    props,
    vehicles,
  };
}
