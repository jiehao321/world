import {
  CITY_BUILDINGS,
  TILE_SIZE,
  getBlueprint,
  isUrbanSolidObstacleTile,
  type GridRect,
  type PublicStructureSummary,
  type TerrainSummary,
} from '@world/shared';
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
  /** True for permanent HD-2D hero landmarks that fuse with live server structures instead of vanishing */
  readonly permanent?: boolean;
  /** Display name for clickable building interior & hover badge */
  readonly name?: string;
  /** Solid impassable wall footprint in integer tile coords */
  readonly solidRect?: GridRect;
  /** Walkable front doorstep tile */
  readonly doorTile?: { readonly gx: number; readonly gz: number };
}

export type CityVehicleKind =
  'bus' | 'bus_mod' | 'taxi' | 'white' | 'black' | 'police' | 'blue' | 'red' | 'green' | 'orange';

export interface CityVehicle {
  readonly id: string;
  readonly kind: CityVehicleKind;
  /** Waypoints in tile coords (continuous through-city routes + roundabout arcs + ring loops) */
  readonly loop: ReadonlyArray<{ gx: number; gz: number }>;
  /** When true, wraps from last waypoint back to index 0 off-screen instead of connecting last->0 */
  readonly wrapAtEnd?: boolean;
  segIndex: number;
  segT: number;
  /** Target cruising speed in tiles/sec */
  readonly maxSpeed: number;
  /** Current smoothed speed in tiles/sec (accelerates & brakes with realistic inertia) */
  speed: number;
  gx: number;
  gz: number;
  dir: 'l' | 'r' | 'u' | 'd';
  /** True when braking for red/amber signal, crosswalk pedestrian, roundabout yield, or car ahead */
  braking: boolean;
  /** Active turn/hazard indicator ('left' | 'right' | 'hazard' | null) */
  turnSignal: 'left' | 'right' | 'hazard' | null;
  /** Remaining dwell seconds at a curbside bus stop */
  dwellTimer: number;
  /** Last bus stop ID visited so the bus departs cleanly without re-triggering immediately */
  lastStopId: string | null;
}

export interface CityLayoutPlan {
  readonly gridSize: number;
  readonly centerGx: number;
  readonly centerGz: number;
  readonly surfaces: readonly UrbanSurface[];
  /** Unified 64x64 solid obstacle mask (1 = impassable wall/water/fountain/truck/blocking structure) */
  readonly solidGrid: Uint8Array;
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
  // Cobblestone lanes through all 4 outer suburbs + East Waterfront Canal Promenade
  setRect(8, 17, 9, 46, 'cobble');
  setRect(53, 6, 53, 56, 'cobble');
  setRect(17, 8, 60, 9, 'cobble');
  setRect(17, 54, 60, 55, 'cobble');
  setRect(49, 14, 53, 15, 'cobble');

  // 2. Carve Grand 3-Tile Central Boulevards (seamless to map edge 0..63!) & Full 2-Tile Inner Ring Road!
  const isVMain = (gx: number): boolean => gx >= 30 && gx <= 32;
  const isHMain = (gz: number): boolean => gz >= 30 && gz <= 32;
  const isVRing = (gx: number): boolean => gx === 15 || gx === 16 || gx === 47 || gx === 48;
  const isHRing = (gz: number): boolean => gz === 15 || gz === 16 || gz === 47 || gz === 48;

  for (let gz = 0; gz < gridSize; gz += 1) {
    for (let gx = 0; gx < gridSize; gx += 1) {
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

  // 3. Outer Star River Waterfront Canal + Stone Avenue/Lane Bridges (zero invisible rivers inside downtown!)
  const fordSet = new Set<number>();
  for (const f of terrain.fords) {
    if (f.gx >= 0 && f.gx < gridSize && f.gz >= 0 && f.gz < gridSize) {
      fordSet.add(f.gz * gridSize + f.gx);
    }
  }
  for (let gz = 0; gz < gridSize; gz += 1) {
    for (let gx = 0; gx < gridSize; gx += 1) {
      const idx = gz * gridSize + gx;
      const isRiver = biomes[idx] === 'river';
      const isFord = fordSet.has(idx);
      if (!isRiver && !isFord) continue;
      // Keep the entire Inner Downtown Core (14..49) free of raw wilderness river slashes
      if (gx >= 14 && gx <= 49 && gz >= 14 && gz <= 49) continue;
      const cur = surfaces[idx]!;
      if (isFord) {
        surfaces[idx] = cur === 'road_v' ? 'bridge_v' : 'bridge_h';
      } else if (cur === 'road_h' || cur === 'road_cross') {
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

  // Track exact tile cells occupied by real server structures so ambient trees never overlap the exact tile
  const occupiedByLive = new Set<string>();
  for (const s of structures) {
    occupiedByLive.add(`${s.gx},${s.gz}`);
  }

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

  // 5. Architectural Landmarks & Suburban Homes — Single Source of Truth from `@world/shared` (`CITY_BUILDINGS`)!
  // All 49 curated buildings stand proud permanently; nearby live structures fuse cleanly onto them in WorldScene.
  const buildings: MasterplanPiece[] = [];
  for (const spec of CITY_BUILDINGS) {
    buildings.push({
      id: spec.id,
      name: spec.name,
      asset: spec.asset as PixelAssetKey,
      gx: spec.gx,
      gz: spec.gz,
      drawW: spec.drawW,
      label: spec.label,
      labelColor: spec.labelColor,
      warmGlow: spec.warmGlow,
      permanent: spec.permanent,
      solidRect: spec.solidRect,
      doorTile: spec.doorTile,
    });
    for (
      let gz = Math.floor(spec.gz - spec.hUp + 0.02);
      gz <= Math.floor(spec.gz - 0.05);
      gz += 1
    ) {
      for (
        let gx = Math.floor(spec.gx - spec.halfW + 0.02);
        gx <= Math.floor(spec.gx + spec.halfW - 0.02);
        gx += 1
      ) {
        occupiedByLive.add(`${gx},${gz}`);
      }
    }
  }

  // 6. Curated Street Furniture, Roundabout Fountain, Playground, Food Trucks & Spotless Four-Season Trees!
  const props: MasterplanPiece[] = [];
  const pushSafeProp = (
    p: MasterplanPiece,
    allowRoundaboutCenter = false,
    allowWater = false,
  ): void => {
    const gx = Math.floor(p.gx);
    const gz = Math.floor(p.gz);
    if (!allowRoundaboutCenter && !allowWater && !isDryBuildable(gx, gz)) return;
    // Never place street furniture inside the roundabout asphalt apron!
    if (!allowRoundaboutCenter && Math.hypot(p.gx - 31.5, p.gz - 31.5) < 3.25) return;
    // Never place trees/benches/lamps inside the Hospital Helipad pad (41.0..46.4, 26.0..29.9)!
    if (p.gx >= 41.0 && p.gx <= 46.4 && p.gz >= 26.0 && p.gz <= 29.9) return;
    // Never collide with any building's solid wall rect or block its front doorTile!
    if (!allowRoundaboutCenter) {
      for (const spec of CITY_BUILDINGS) {
        const r = spec.solidRect;
        if (
          p.gx >= r.x0 - 0.35 &&
          p.gx <= r.x1 + 1.35 &&
          p.gz >= r.z0 - 0.25 &&
          p.gz <= r.z1 + 1.25
        ) {
          return;
        }
        if (Math.hypot(p.gx - (spec.doorTile.gx + 0.5), p.gz - (spec.doorTile.gz + 0.5)) < 0.9) {
          return;
        }
      }
      // Enforce minimum 1.08-tile prop-to-prop clearance so props NEVER stack or clip into each other!
      for (const existing of props) {
        if (Math.hypot(p.gx - existing.gx, p.gz - existing.gz) < 1.08) {
          return;
        }
      }
    }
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

  // NW Angel Plaza Statue & Central Park Mirror Pond Centerpiece Fountain (zero duplicate statues!)
  pushSafeProp({ id: 'mp_statue_nw', asset: 'p_statue_angel', gx: 24.0, gz: 27.1, drawW: 48 });
  pushSafeProp(
    {
      id: 'mp_fountain_park',
      asset: 'p_fountain_1',
      gx: 35.5,
      gz: 37.3,
      drawW: 50,
      warmGlow: true,
    },
    false,
    true,
  );

  // Central Park Children's Playground (SE corner of Central Park)
  pushSafeProp({ id: 'mp_slide', asset: 'p_slide', gx: 41.6, gz: 44.2, drawW: 34 });
  pushSafeProp({ id: 'mp_swings', asset: 'p_swings', gx: 43.9, gz: 44.0, drawW: 52 });

  // Commercial High-Street & Park Food Trucks + Clean Bus Stops (spaced cleanly — zero collisions!)
  pushSafeProp({
    id: 'mp_truck_pizza',
    asset: 'p_truck_pizza',
    gx: 24.1,
    gz: 37.3,
    drawW: 72,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_truck_taco',
    asset: 'p_truck_taco',
    gx: 24.1,
    gz: 39.4,
    drawW: 76,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_truck_icecream',
    asset: 'p_truck_icecream',
    gx: 41.8,
    gz: 34.4,
    drawW: 76,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_w',
    asset: 'p_bus_stop',
    gx: 25.8,
    gz: 33.7,
    drawW: 52,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_n',
    asset: 'p_bus_stop',
    gx: 36.8,
    gz: 29.4,
    drawW: 52,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_ring_n',
    asset: 'p_bus_stop',
    gx: 23.5,
    gz: 14.6,
    drawW: 50,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_bus_stop_ring_s',
    asset: 'p_bus_stop',
    gx: 39.5,
    gz: 49.6,
    drawW: 50,
    warmGlow: true,
  });

  // === v0.9.0 FULL-TOWN MICRO-URBAN PROPS, CHERRY GROVES & SPECIAL VEHICLES ===
  // 1. Star City Morning Post Newsstands & Glowing Info Kiosks (clear of Express Caravan Bay [27..28, 35]!)
  pushSafeProp({
    id: 'mp_newsstand_nw',
    asset: 'p_newsstand',
    gx: 27.6,
    gz: 29.5,
    drawW: 46,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_newsstand_sw',
    asset: 'p_newsstand',
    gx: 21.8,
    gz: 34.3,
    drawW: 46,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_info_ne',
    asset: 'p_info_kiosk',
    gx: 35.1,
    gz: 29.4,
    drawW: 42,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_info_park',
    asset: 'p_info_kiosk',
    gx: 35.1,
    gz: 34.3,
    drawW: 42,
    warmGlow: true,
  });

  // 2. Glowing Street Vending Machines & Financial Ticker Billboards
  pushSafeProp({
    id: 'mp_vending_1',
    asset: 'p_vending',
    gx: 20.2,
    gz: 34.3,
    drawW: 40,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_vending_2',
    asset: 'p_vending',
    gx: 28.8,
    gz: 38.6,
    drawW: 40,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_vending_3',
    asset: 'p_vending',
    gx: 39.8,
    gz: 34.1,
    drawW: 40,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_billboard_1',
    asset: 'p_billboard',
    gx: 23.8,
    gz: 25.0,
    drawW: 42,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_billboard_2',
    asset: 'p_billboard',
    gx: 28.9,
    gz: 24.4,
    drawW: 42,
    warmGlow: true,
  });

  // 3. Intersection Traffic Lights, Shared Bike Racks & Post/Phone Booths
  pushSafeProp({
    id: 'mp_tlight_1',
    asset: 'p_traffic_light',
    gx: 29.2,
    gz: 28.9,
    drawW: 32,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_tlight_2',
    asset: 'p_traffic_light',
    gx: 33.8,
    gz: 28.9,
    drawW: 32,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_tlight_3',
    asset: 'p_traffic_light',
    gx: 29.2,
    gz: 34.1,
    drawW: 32,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_tlight_4',
    asset: 'p_traffic_light',
    gx: 33.8,
    gz: 34.1,
    drawW: 32,
    warmGlow: true,
  });
  // Synchronized 4-Way Ring × Boulevard Intersection Signal Poles
  for (const [id, tx, tz] of [
    ['mp_tlight_rw_nw', 14.3, 29.5],
    ['mp_tlight_rw_se', 17.6, 33.8],
    ['mp_tlight_re_nw', 46.4, 29.5],
    ['mp_tlight_re_se', 49.6, 33.8],
    ['mp_tlight_rn_nw', 29.3, 14.5],
    ['mp_tlight_rn_se', 33.7, 17.6],
    ['mp_tlight_rs_nw', 29.3, 46.5],
    ['mp_tlight_rs_se', 33.7, 49.6],
  ] as const) {
    pushSafeProp({
      id,
      asset: 'p_traffic_light',
      gx: tx,
      gz: tz,
      drawW: 32,
      warmGlow: true,
    });
  }
  pushSafeProp({ id: 'mp_bikes_metro', asset: 'p_bike_rack', gx: 25.4, gz: 34.3, drawW: 50 });
  pushSafeProp({ id: 'mp_bikes_park', asset: 'p_bike_rack', gx: 35.6, gz: 34.3, drawW: 50 });
  pushSafeProp({
    id: 'mp_mail_civic',
    asset: 'p_mail_booth',
    gx: 38.7,
    gz: 24.6,
    drawW: 42,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_mail_comm',
    asset: 'p_mail_booth',
    gx: 18.6,
    gz: 39.2,
    drawW: 42,
    warmGlow: true,
  });

  // 4. Sidewalk Café Patios, Construction Site & Manicured Hedges (`mp_gazebo_lake` is now a clickable building in `CITY_BUILDINGS`!)
  pushSafeProp({ id: 'mp_patio_bakery', asset: 'p_coffee_patio', gx: 26.5, gz: 39.1, drawW: 46 });
  pushSafeProp({ id: 'mp_patio_cafe', asset: 'p_coffee_patio', gx: 22.4, gz: 41.3, drawW: 44 });
  pushSafeProp({ id: 'mp_patio_book', asset: 'p_coffee_patio', gx: 28.0, gz: 46.5, drawW: 46 });
  pushSafeProp({ id: 'mp_construct_ne', asset: 'p_construction', gx: 45.2, gz: 18.6, drawW: 72 });
  pushSafeProp({ id: 'mp_hedge_1', asset: 'p_planter_hedge', gx: 22.0, gz: 29.6, drawW: 48 });
  pushSafeProp({ id: 'mp_hedge_2', asset: 'p_planter_hedge', gx: 37.0, gz: 34.1, drawW: 46 });
  pushSafeProp({ id: 'mp_hedge_3', asset: 'p_planter_hedge', gx: 19.2, gz: 34.2, drawW: 48 });
  pushSafeProp({ id: 'mp_hedge_4', asset: 'p_planter_hedge', gx: 42.0, gz: 29.6, drawW: 48 });

  // 5. Blooming Sakura Cherry Blossom Trees around Mirror Pond & Cultural Plaza
  for (const [cx, cz] of [
    [33.6, 35.6],
    [37.4, 35.1],
    [33.6, 39.2],
    [39.2, 41.2],
    [34.6, 14.2],
    [45.6, 39.6],
  ] as const) {
    pushSafeProp({ id: `mp_cherry_${cx}_${cz}`, asset: 't_cherry', gx: cx, gz: cz, drawW: 54 });
  }

  // 6. Curb-Aligned Orthogonal Parked Service & Executive Vehicles (zero 45° diagonal perspective clash!)
  pushSafeProp({
    id: 'mp_veh_police',
    asset: 'car_police_r',
    gx: 22.8,
    gz: 29.75,
    drawW: 58,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_veh_bank_vip',
    asset: 'car_black_r',
    gx: 20.4,
    gz: 29.75,
    drawW: 58,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_veh_taxi_hotel',
    asset: 'car_taxi_l',
    gx: 38.2,
    gz: 29.75,
    drawW: 56,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_veh_hospital_car',
    asset: 'car_white_r',
    gx: 43.2,
    gz: 24.85,
    drawW: 58,
    warmGlow: true,
  });
  pushSafeProp({
    id: 'mp_veh_scooter',
    asset: 'veh_scooter',
    gx: 26.2,
    gz: 38.5,
    drawW: 32,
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
    // East Waterfront Canal Promenade Lamps
    [53.4, 13.8],
    [53.4, 22.5],
    [53.4, 38.5],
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
  // (Zero bench-inside-metro or bench-inside-campfire collisions!)
  const benchCoords: Array<[number, number]> = [
    [35.2, 39.8],
    [37.2, 39.8],
    [41.2, 40.2],
    [24.0, 43.2],
    [18.6, 25.4],
    [38.8, 29.4],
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
  // Boulevard sidewalk planter trees (tucked cleanly on wide sidewalk corners!)
  for (const pos of [
    [18.6, 29.5],
    [24.8, 29.5],
    [39.8, 29.5],
    [45.1, 29.5],
    [18.4, 34.2],
    [26.4, 34.2],
    [40.4, 34.2],
    [45.1, 34.2],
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

  // Curated Central Park Showcase Trees (strictly outside basketball court, soccer pitch & playground!)
  for (const [tx, tz, asset, dw] of [
    [40.2, 42.2, 't_pine', 52],
    [45.2, 42.0, 't_maple_red', 50],
    [40.2, 45.2, 't_oak', 46],
    [45.2, 45.2, 't_maple_gold', 50],
    [33.6, 45.2, 't_oak_planter', 42],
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

  // 7. Authentic Right-Hand-Traffic Urban Fleet (Roundabout Arcs + Through-City Avenues + Dual Ring Loops!)
  // Helper to sample smooth counter-clockwise roundabout arc points around (31.5, 31.5) at radius R=1.92
  // Note: because +gz points DOWN on screen, decreasing theta is visually COUNTER-CLOCKWISE (right-hand traffic)!
  const arcCCW = (
    thetaStart: number,
    thetaEnd: number,
    steps: number,
  ): Array<{ gx: number; gz: number }> => {
    const pts: Array<{ gx: number; gz: number }> = [];
    const r = 1.92;
    for (let i = 0; i <= steps; i += 1) {
      const t = thetaStart + (thetaEnd - thetaStart) * (i / steps);
      pts.push({
        gx: Number((31.5 + Math.cos(t) * r).toFixed(3)),
        gz: Number((31.5 + Math.sin(t) * r).toFixed(3)),
      });
    }
    return pts;
  };

  // Strict Right-Hand Inner Ring Road (`tiles 15..16` & `47..48`):
  // - Outer Ring Counter-Clockwise: Top Westbound gz=15.48, Left Southbound gx=15.48, Bottom Eastbound gz=48.52, Right Northbound gx=48.52
  const ringOuterCCW: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 48.0, gz: 15.48 },
    { gx: 16.05, gz: 15.48 },
    { gx: 15.48, gz: 16.05 },
    { gx: 15.48, gz: 47.95 },
    { gx: 16.05, gz: 48.52 },
    { gx: 47.95, gz: 48.52 },
    { gx: 48.52, gz: 47.95 },
    { gx: 48.52, gz: 16.05 },
  ];
  // - Inner Ring Clockwise: Top Eastbound gz=16.52, Right Southbound gx=47.48, Bottom Westbound gz=47.48, Left Northbound gx=16.52
  const ringInnerCW: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 17.05, gz: 16.52 },
    { gx: 46.95, gz: 16.52 },
    { gx: 47.48, gz: 17.05 },
    { gx: 47.48, gz: 46.95 },
    { gx: 46.95, gz: 47.48 },
    { gx: 17.05, gz: 47.48 },
    { gx: 16.52, gz: 46.95 },
    { gx: 16.52, gz: 17.05 },
  ];

  // Continuous Cross-City Grand Boulevard Routes through Central Roundabout (zero mid-road U-turns!)
  // 1) West -> Roundabout -> East (straight through via south semicircle)
  const routeWestToEast: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: -4.0, gz: 32.3 },
    { gx: 28.6, gz: 32.3 },
    ...arcCCW(2.68, 0.44, 7),
    { gx: 34.4, gz: 32.3 },
    { gx: 68.0, gz: 32.3 },
  ];
  // 2) East -> Roundabout -> West (straight through via north semicircle)
  const routeEastToWest: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 68.0, gz: 30.7 },
    { gx: 34.4, gz: 30.7 },
    ...arcCCW(-0.44, -2.68, 7),
    { gx: 28.6, gz: 30.7 },
    { gx: -4.0, gz: 30.7 },
  ];
  // 3) North -> Roundabout -> South (straight through via west semicircle)
  const routeNorthToSouth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 30.7, gz: -4.0 },
    { gx: 30.7, gz: 28.6 },
    ...arcCCW(-2.01, -4.27, 7),
    { gx: 30.7, gz: 34.4 },
    { gx: 30.7, gz: 68.0 },
  ];
  // 4) South -> Roundabout -> North (straight through via east semicircle)
  const routeSouthToNorth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 32.3, gz: 68.0 },
    { gx: 32.3, gz: 34.4 },
    ...arcCCW(1.13, -1.13, 7),
    { gx: 32.3, gz: 28.6 },
    { gx: 32.3, gz: -4.0 },
  ];
  // 5) West -> Roundabout -> North (270° counter-clockwise turn around central fountain!)
  const routeWestToNorth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: -4.0, gz: 32.3 },
    { gx: 28.6, gz: 32.3 },
    ...arcCCW(2.68, -1.13, 10),
    { gx: 32.3, gz: 28.6 },
    { gx: 32.3, gz: -4.0 },
  ];
  // 6) East -> Roundabout -> South (270° counter-clockwise turn)
  const routeEastToSouth: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 68.0, gz: 30.7 },
    { gx: 34.4, gz: 30.7 },
    ...arcCCW(-0.44, -4.27, 10),
    { gx: 30.7, gz: 34.4 },
    { gx: 30.7, gz: 68.0 },
  ];
  // 7) North -> Roundabout -> East (270° counter-clockwise turn)
  const routeNorthToEast: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 30.7, gz: -4.0 },
    { gx: 30.7, gz: 28.6 },
    ...arcCCW(-2.01, -5.84, 10),
    { gx: 34.4, gz: 32.3 },
    { gx: 68.0, gz: 32.3 },
  ];
  // 8) South -> Roundabout -> West (270° counter-clockwise turn)
  const routeSouthToWest: ReadonlyArray<{ gx: number; gz: number }> = [
    { gx: 32.3, gz: 68.0 },
    { gx: 32.3, gz: 34.4 },
    ...arcCCW(1.13, -2.68, 10),
    { gx: 28.6, gz: 30.7 },
    { gx: -4.0, gz: 30.7 },
  ];

  const makeCar = (
    id: string,
    kind: CityVehicleKind,
    loop: ReadonlyArray<{ gx: number; gz: number }>,
    segIndex: number,
    segT: number,
    maxSpeed: number,
    wrapAtEnd = false,
  ): CityVehicle => {
    const maxSeg = wrapAtEnd ? Math.max(1, loop.length - 1) : loop.length;
    const safeSeg = ((segIndex % maxSeg) + maxSeg) % maxSeg;
    const a = loop[safeSeg]!;
    const b = loop[(safeSeg + 1) % loop.length]!;
    const dx = b.gx - a.gx;
    const dz = b.gz - a.gz;
    const dir: CityVehicle['dir'] =
      Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'r' : 'l') : dz >= 0 ? 'd' : 'u';
    return {
      id,
      kind,
      loop,
      wrapAtEnd,
      segIndex: safeSeg,
      segT,
      maxSpeed,
      speed: maxSpeed * 0.85,
      gx: a.gx + dx * segT,
      gz: a.gz + dz * segT,
      dir,
      braking: false,
      turnSignal: null,
      dwellTimer: 0,
      lastStopId: null,
    };
  };

  const vehicles: CityVehicle[] = [
    // Inner Ring Road Transit Buses, Taxis, Cruisers & Commuter Cars (strict right-hand lanes, evenly spaced)
    makeCar('v_ring_bus_1', 'bus_mod', ringOuterCCW, 0, 0.18, 2.35, false),
    makeCar('v_ring_bus_2', 'bus', ringInnerCW, 4, 0.35, 2.3, false),
    makeCar('v_ring_taxi_1', 'taxi', ringOuterCCW, 2, 0.42, 3.25, false),
    makeCar('v_ring_taxi_2', 'taxi', ringInnerCW, 0, 0.68, 3.3, false),
    makeCar('v_ring_suv_1', 'white', ringOuterCCW, 4, 0.32, 3.15, false),
    makeCar('v_ring_suv_2', 'black', ringInnerCW, 2, 0.52, 3.2, false),
    makeCar('v_ring_pol_1', 'police', ringInnerCW, 6, 0.44, 3.35, false),
    makeCar('v_ring_sed_1', 'blue', ringOuterCCW, 6, 0.58, 3.05, false),

    // Grand Central Boulevards — Straight Through Roundabout + Cross-Avenue Roundabout Turns (staggered, zero overlap!)
    makeCar('v_ew_bus_1', 'bus_mod', routeWestToEast, 0, 0.36, 2.45, true),
    makeCar('v_ew_taxi_1', 'taxi', routeWestToEast, 9, 0.42, 3.25, true),
    makeCar('v_turn_wn', 'white', routeWestToNorth, 0, 0.12, 3.15, true),

    makeCar('v_we_bus_1', 'bus', routeEastToWest, 0, 0.44, 2.4, true),
    makeCar('v_we_black_1', 'black', routeEastToWest, 9, 0.35, 3.25, true),
    makeCar('v_turn_es', 'blue', routeEastToSouth, 0, 0.14, 3.15, true),

    makeCar('v_ns_taxi_1', 'taxi', routeNorthToSouth, 0, 0.34, 3.25, true),
    makeCar('v_ns_pol_1', 'police', routeNorthToSouth, 9, 0.38, 3.35, true),
    makeCar('v_turn_ne', 'orange', routeNorthToEast, 0, 0.1, 3.1, true),

    makeCar('v_sn_bus_1', 'bus_mod', routeSouthToNorth, 0, 0.42, 2.45, true),
    makeCar('v_sn_red_1', 'red', routeSouthToNorth, 9, 0.44, 3.15, true),
    makeCar('v_turn_sw', 'green', routeSouthToWest, 0, 0.12, 3.1, true),
  ];

  // 8. Unified 64x64 Solid Obstacle Mask for Frontend Visitor A* + Wall-Sliding Collision!
  const solidGrid = new Uint8Array(gridSize * gridSize);
  for (let gz = 0; gz < gridSize; gz += 1) {
    for (let gx = 0; gx < gridSize; gx += 1) {
      const idx = gz * gridSize + gx;
      if (surfaces[idx] === 'water' || isUrbanSolidObstacleTile(gx, gz)) {
        solidGrid[idx] = 1;
      }
    }
  }
  for (const b of buildings) {
    if (!b.solidRect) continue;
    const r = b.solidRect;
    for (let gz = Math.max(0, r.z0); gz <= Math.min(gridSize - 1, r.z1); gz += 1) {
      for (let gx = Math.max(0, r.x0); gx <= Math.min(gridSize - 1, r.x1); gx += 1) {
        solidGrid[gz * gridSize + gx] = 1;
      }
    }
  }
  // Include blocking live server structures (walls, storage, shops, banks)
  for (const s of structures) {
    if (s.gx < 0 || s.gx >= gridSize || s.gz < 0 || s.gz >= gridSize) continue;
    const bp = getBlueprint(s.blueprint);
    if (bp.blocksMovement) {
      solidGrid[s.gz * gridSize + s.gx] = 1;
    }
  }
  // Include solid large street furniture (food trucks & construction site, leaving sidewalks & doors clear!)
  for (const p of props) {
    if (
      p.asset === 'p_truck_taco' ||
      p.asset === 'p_truck_pizza' ||
      p.asset === 'p_truck_icecream' ||
      p.asset === 'p_construction' ||
      p.asset === 'p_gazebo'
    ) {
      const ix = Math.floor(p.gx);
      const iz = Math.floor(p.gz - 0.35);
      if (ix >= 0 && ix < gridSize && iz >= 0 && iz < gridSize) {
        solidGrid[iz * gridSize + ix] = 1;
      }
    }
  }
  // Guarantee every building's designated doorTile stays walkable even if a prop sits adjacent
  for (const b of buildings) {
    if (b.doorTile) {
      const { gx, gz } = b.doorTile;
      if (
        gx >= 0 &&
        gx < gridSize &&
        gz >= 0 &&
        gz < gridSize &&
        surfaces[gz * gridSize + gx] !== 'water'
      ) {
        solidGrid[gz * gridSize + gx] = 0;
      }
    }
  }

  return {
    gridSize,
    centerGx: 31.5,
    centerGz: 31.5,
    surfaces,
    solidGrid,
    groundDecals,
    buildings,
    props,
    vehicles,
  };
}

export function getUrbanTrafficSignalPhases(elapsedSec: number): {
  ew: 'green' | 'amber' | 'red';
  ns: 'green' | 'amber' | 'red';
} {
  const cycle = ((elapsedSec % 22) + 22) % 22;
  if (cycle < 9.0) return { ew: 'green', ns: 'red' };
  if (cycle < 11.0) return { ew: 'amber', ns: 'red' };
  if (cycle < 20.0) return { ew: 'red', ns: 'green' };
  return { ew: 'red', ns: 'amber' };
}

function getVehicleUnitHeading(car: CityVehicle): { fwdX: number; fwdZ: number; segLen: number } {
  const maxSeg = car.wrapAtEnd ? Math.max(1, car.loop.length - 1) : car.loop.length;
  const a = car.loop[car.segIndex % maxSeg]!;
  const b = car.loop[(car.segIndex + 1) % car.loop.length]!;
  const dx = b.gx - a.gx;
  const dz = b.gz - a.gz;
  const segLen = Math.max(0.001, Math.hypot(dx, dz));
  return { fwdX: dx / segLen, fwdZ: dz / segLen, segLen };
}

/**
 * Deadlock-free urban traffic controller shared by `WorldScene` and automated long-horizon stress tests.
 * Enforces:
 * 1) Roundabout Priority-of-Way (circulating cars NEVER brake for waiting entry cars; exiting cars always clear)
 * 2) Entry Yield & Ring Capacity Cap (`<= 3` cars inside the roundabout ring at once)
 * 3) Synchronized 22s 4-Way Ring × Boulevard Traffic Signals
 * 4) Road-Only Crosswalk Pedestrian Yielding (sidewalk pedestrians never freeze passing lanes)
 * 5) Transit Bus Curbside Stop Dwelling (`2.6s` passenger boarding with hazard lights)
 */
export function stepCityVehicles(params: {
  vehicles: readonly CityVehicle[];
  surfaces: readonly UrbanSurface[];
  gridSize: number;
  dt: number;
  elapsedSec: number;
  outdoorPedestrians: ReadonlyArray<{ readonly gx: number; readonly gz: number }>;
}): void {
  const { vehicles, surfaces, gridSize, dt, elapsedSec, outdoorPedestrians } = params;
  const sig = getUrbanTrafficSignalPhases(elapsedSec);
  const busStops: ReadonlyArray<{ id: string; gx: number; gz: number; dir: 'l' | 'r' }> = [
    { id: 'bs_w', gx: 25.8, gz: 32.3, dir: 'r' },
    { id: 'bs_e', gx: 36.8, gz: 30.7, dir: 'l' },
    { id: 'bs_rn', gx: 23.5, gz: 15.48, dir: 'l' },
    { id: 'bs_rs', gx: 39.5, gz: 48.52, dir: 'r' },
  ];

  const isRoadTile = (gx: number, gz: number): boolean => {
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || iz < 0 || ix >= gridSize || iz >= gridSize) return false;
    const s = surfaces[iz * gridSize + ix];
    return (
      s === 'road_h' || s === 'road_v' || s === 'road_cross' || s === 'bridge_h' || s === 'bridge_v'
    );
  };

  // Pre-compute current headings & count vehicles inside the Central Roundabout ring (`dist < 2.38`)
  let ringOccupancy = 0;
  for (const v of vehicles) {
    if (Math.hypot(v.gx - 31.5, v.gz - 31.5) < 2.38) {
      ringOccupancy += 1;
    }
  }

  for (const car of vehicles) {
    const isBus = car.kind === 'bus' || car.kind === 'bus_mod';

    // Active curbside bus stop boarding dwell
    if (car.dwellTimer > 0) {
      car.dwellTimer = Math.max(0, car.dwellTimer - dt);
      car.speed = Math.max(0, car.speed - 9.5 * dt);
      car.braking = true;
      car.turnSignal = 'hazard';
      if (car.dwellTimer > 0) continue;
    }

    const maxSeg = car.wrapAtEnd ? Math.max(1, car.loop.length - 1) : car.loop.length;
    const { fwdX, fwdZ, segLen } = getVehicleUnitHeading(car);
    const distCenter = Math.hypot(car.gx - 31.5, car.gz - 31.5);
    const inRing = distCenter < 2.38;

    let shouldStop = false;
    let cruiseFactor = inRing ? 0.84 : 1.0;

    if (inRing) {
      // === INSIDE ROUNDABOUT: Absolute right-of-way over waiting entries! ===
      // Exiting segments (`segIndex >= car.loop.length - 3`) only check straight exit lane ahead so the ring ALWAYS drains!
      const isExitingRing = car.wrapAtEnd && car.segIndex >= car.loop.length - 3;
      if (isExitingRing) {
        for (const other of vehicles) {
          if (other.id === car.id) continue;
          if (Math.hypot(other.gx - 31.5, other.gz - 31.5) < 2.38) continue;
          const oHead = getVehicleUnitHeading(other);
          if (fwdX * oHead.fwdX + fwdZ * oHead.fwdZ < 0.5) continue;
          const rx = other.gx - car.gx;
          const rz = other.gz - car.gz;
          const ahead = rx * fwdX + rz * fwdZ;
          const side = Math.abs(rx * fwdZ - rz * fwdX);
          if (ahead > 0.3 && ahead <= 2.1 && side <= 0.48) {
            shouldStop = true;
            break;
          }
        }
      } else {
        // Circulating on CCW arc: decreasing screen angle `theta` is forward!
        const myTheta = Math.atan2(car.gz - 31.5, car.gx - 31.5);
        for (const other of vehicles) {
          if (other.id === car.id) continue;
          if (Math.hypot(other.gx - 31.5, other.gz - 31.5) >= 2.38) continue;
          const otherTheta = Math.atan2(other.gz - 31.5, other.gx - 31.5);
          const aheadArc = (((myTheta - otherTheta) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          if (aheadArc > 0.12 && aheadArc < 0.85) {
            // Only yield to a car that is closer to its roundabout exit (higher segIndex) to break any symmetric tie!
            if (other.segIndex >= car.segIndex) {
              shouldStop = true;
              break;
            }
          }
        }
      }
    } else {
      // === OUTSIDE ROUNDABOUT: Signals, Roundabout Entry Yield, Same-Lane Spacing & Crosswalks ===
      // (a) Synchronized 4-Way Ring × Boulevard Traffic Signals
      const axisSignal = car.dir === 'l' || car.dir === 'r' ? sig.ew : sig.ns;
      if (axisSignal !== 'green') {
        const checkStopLine = (pos: number, linePos: number, posDir: boolean): boolean => {
          const d = posDir ? linePos - pos : pos - linePos;
          return d >= 0.15 && d <= 1.75;
        };
        const onEW =
          Math.abs(car.gz - 31.5) < 1.6 ||
          Math.abs(car.gz - 16.0) < 1.2 ||
          Math.abs(car.gz - 48.0) < 1.2;
        const onNS =
          Math.abs(car.gx - 31.5) < 1.6 ||
          Math.abs(car.gx - 16.0) < 1.2 ||
          Math.abs(car.gx - 48.0) < 1.2;
        if (
          car.dir === 'r' &&
          onEW &&
          (checkStopLine(car.gx, 14.15, true) || checkStopLine(car.gx, 46.15, true))
        ) {
          shouldStop = true;
        } else if (
          car.dir === 'l' &&
          onEW &&
          (checkStopLine(car.gx, 17.85, false) || checkStopLine(car.gx, 49.85, false))
        ) {
          shouldStop = true;
        } else if (
          car.dir === 'd' &&
          onNS &&
          (checkStopLine(car.gz, 14.15, true) || checkStopLine(car.gz, 46.15, true))
        ) {
          shouldStop = true;
        } else if (
          car.dir === 'u' &&
          onNS &&
          (checkStopLine(car.gz, 17.85, false) || checkStopLine(car.gz, 49.85, false))
        ) {
          shouldStop = true;
        }
      }

      // (b) Roundabout Entry Yield: cap simultaneous ring occupancy at 3 and yield to circulating cars!
      if (!shouldStop && distCenter >= 2.38 && distCenter <= 3.55) {
        const toCenterDot = (31.5 - car.gx) * fwdX + (31.5 - car.gz) * fwdZ;
        if (toCenterDot > 0.55) {
          if (ringOccupancy >= 3) {
            shouldStop = true;
          } else {
            for (const other of vehicles) {
              if (other.id === car.id) continue;
              const od = Math.hypot(other.gx - 31.5, other.gz - 31.5);
              if (od < 2.38 && Math.hypot(other.gx - car.gx, other.gz - car.gz) < 2.65) {
                shouldStop = true;
                break;
              }
            }
          }
          if (!shouldStop && distCenter < 2.65) {
            // Reserve slot immediately so 4 approaches cannot all jump in on the exact same tick!
            ringOccupancy += 1;
          }
        }
      }

      // (c) Road-Only Pedestrian Crosswalk Yielding (ignores citizens standing safely on sidewalks!)
      const pedAhead = isBus ? 2.25 : 1.75;
      if (!shouldStop) {
        for (const ped of outdoorPedestrians) {
          if (!isRoadTile(ped.gx, ped.gz)) continue;
          const rx = ped.gx - car.gx;
          const rz = ped.gz - car.gz;
          const ahead = rx * fwdX + rz * fwdZ;
          const side = Math.abs(rx * fwdZ - rz * fwdX);
          if (ahead > 0.25 && ahead <= pedAhead && side <= 0.58) {
            shouldStop = true;
            break;
          }
        }
      }

      // (d) Strict Same-Direction Narrow-Lane Following Cone
      const carAheadDist = isBus ? 2.8 : 2.2;
      if (!shouldStop) {
        for (const other of vehicles) {
          if (other.id === car.id) continue;
          const oHead = getVehicleUnitHeading(other);
          if (fwdX * oHead.fwdX + fwdZ * oHead.fwdZ < 0.45) continue;
          const rx = other.gx - car.gx;
          const rz = other.gz - car.gz;
          const ahead = rx * fwdX + rz * fwdZ;
          const side = Math.abs(rx * fwdZ - rz * fwdX);
          if (ahead > 0.28 && ahead <= carAheadDist && side <= 0.46) {
            shouldStop = true;
            break;
          }
        }
      }

      // (e) Transit Bus Curbside Stop Detection (`2.6s` passenger boarding dwell)
      if (isBus && !shouldStop) {
        for (const stop of busStops) {
          if (stop.dir !== car.dir) continue;
          const dStop = Math.hypot(car.gx - stop.gx, car.gz - stop.gz);
          if (dStop > 2.8 && car.lastStopId === stop.id) {
            car.lastStopId = null;
          } else if (dStop <= 0.45 && car.lastStopId !== stop.id) {
            car.lastStopId = stop.id;
            car.dwellTimer = 2.6;
            shouldStop = true;
            break;
          } else if (dStop <= 1.8 && car.lastStopId !== stop.id) {
            cruiseFactor = Math.min(cruiseFactor, 0.48);
          }
        }
      }
    }

    // Smooth acceleration & braking inertia
    const targetSpeed = shouldStop ? 0 : car.maxSpeed * cruiseFactor;
    if (car.speed > targetSpeed) {
      car.speed = Math.max(targetSpeed, car.speed - 9.0 * dt);
      car.braking = shouldStop || car.speed - targetSpeed > 0.35;
    } else {
      car.speed = Math.min(targetSpeed, car.speed + 4.8 * dt);
      car.braking = false;
    }

    // Infer realistic amber turn signal when entering/exiting roundabout or Ring corners
    if (car.dwellTimer > 0) {
      car.turnSignal = 'hazard';
    } else if (inRing) {
      car.turnSignal = distCenter > 2.02 ? 'right' : 'left';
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
