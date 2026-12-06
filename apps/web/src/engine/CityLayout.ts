import { TILE_SIZE, type PublicStructureSummary, type TerrainSummary } from '@world/shared';
import { type PixelAssetKey } from './PixelAssetStore.js';

export type UrbanTileKind =
  | 'water'
  | 'bridge'
  | 'road_ns'
  | 'road_ew'
  | 'road_cross'
  | 'sidewalk'
  | 'plaza'
  | 'park_grass'
  | 'quarry';

export interface AmbientBuilding {
  readonly id: string;
  readonly gx: number;
  readonly gz: number;
  readonly asset: PixelAssetKey;
  readonly drawWidth: number;
  readonly label?: string;
  readonly labelColor?: string;
  readonly hasWarmGlow: boolean;
}

export interface AmbientProp {
  readonly gx: number;
  readonly gz: number;
  readonly kind: 'lamp' | 'bench' | 'table' | 'tree' | 'bush' | 'busshelter' | 'fountain';
  readonly asset?: PixelAssetKey;
  readonly scale: number;
}

export interface AmbientVehicle {
  id: string;
  variant: 'taxi' | 'jeep';
  axis: 'ns' | 'ew';
  laneCoord: number; // fixed gx (if ns) or gz (if ew)
  pos: number; // moving coord along axis
  dir: 1 | -1;
  minPos: number;
  maxPos: number;
  speed: number;
}

export interface CityLayoutPlan {
  readonly gridSize: number;
  readonly hubGx: number;
  readonly hubGz: number;
  readonly tiles: readonly UrbanTileKind[];
  readonly ambientBuildings: readonly AmbientBuilding[];
  readonly ambientProps: readonly AmbientProp[];
  readonly vehicles: AmbientVehicle[];
}

function hash2d(x: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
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

/**
 * Deterministically transforms the live 64x64 world terrain & structures into a cohesive,
 * lush 2.5D Isometric Modern Metropolis ("像素星城 · Agent Town"):
 * - Clean asphalt boulevards with zebra crosswalks connecting downtown landmarks & river bridges
 * - Paved sidewalks, sunlit plaza squares, concrete urban river canals
 * - Ambient skyline apartment blocks & cafés filling downtown city blocks cleanly without
 *   overlapping ANY server structure or blocking main avenues
 * - Streetlamps, park benches, café patio tables, street trees, and animated pixel taxis/SUVs
 */
export function buildCityLayout(
  terrain: TerrainSummary,
  structures: readonly PublicStructureSummary[],
): CityLayoutPlan {
  const { gridSize, biomes, fords, seed } = terrain;
  const tiles = new Array<UrbanTileKind>(gridSize * gridSize).fill('park_grass');
  const fordSet = new Set<string>(fords.map((f) => `${f.gx},${f.gz}`));

  // 1. Locate civic downtown hub (prefer market_hall / bank / treasury; if multiple clusters exist,
  // pick the richest cluster so the camera opens on the bustling financial/commercial core!)
  const civic =
    structures.find((s) => s.blueprint === 'market_hall') ??
    structures.find((s) => s.blueprint === 'bank') ??
    structures.find((s) => s.blueprint === 'treasury') ??
    structures.find((s) => s.blueprint === 'mint') ??
    structures[0];

  let hubGx = Math.floor(gridSize * 0.5);
  let hubGz = Math.floor(gridSize * 0.5);
  if (civic) {
    hubGx = Math.max(12, Math.min(gridSize - 13, civic.gx));
    hubGz = Math.max(12, Math.min(gridSize - 13, civic.gz));
  }

  // 2. Base tiles from biome
  for (let gz = 0; gz < gridSize; gz += 1) {
    for (let gx = 0; gx < gridSize; gx += 1) {
      const idx = gz * gridSize + gx;
      const biome = biomes[idx] ?? 'meadow';
      if (biome === 'river') {
        tiles[idx] = fordSet.has(`${gx},${gz}`) ? 'bridge' : 'water';
      } else if (biome === 'rockland' || biome === 'highland') {
        tiles[idx] = 'quarry';
      } else {
        tiles[idx] = 'park_grass';
      }
    }
  }

  // 3. Carve crisp modern city road grid centered cleanly around downtown hub!
  // Main avenues run parallel to hub (offset slightly so buildings sit ON blocks, not ON asphalt)
  const roadCols = new Set<number>();
  const roadRows = new Set<number>();
  const mainCol = Math.min(gridSize - 6, hubGx + 3);
  const mainRow = Math.min(gridSize - 6, hubGz + 3);
  for (const offset of [-12, -6, 0, 6, 12]) {
    const c = mainCol + offset;
    const r = mainRow + offset;
    if (c >= 4 && c <= gridSize - 5) roadCols.add(c);
    if (r >= 4 && r <= gridSize - 5) roadRows.add(r);
  }

  const isDowntown = (gx: number, gz: number): boolean =>
    Math.abs(gx - hubGx) <= 15 && Math.abs(gz - hubGz) <= 15;

  // Track occupied cells around real server structures so roads & ambient fillers never overlap them
  const structExact = new Set<string>();
  const structBuffer = new Set<string>();
  for (const s of structures) {
    structExact.add(`${s.gx},${s.gz}`);
    const pad =
      s.blueprint === 'market_hall' ||
      s.blueprint === 'bank' ||
      s.blueprint === 'treasury' ||
      s.blueprint === 'mint'
        ? 2
        : 1;
    for (let dz = -pad; dz <= pad; dz += 1) {
      for (let dx = -pad; dx <= pad; dx += 1) {
        structBuffer.add(`${s.gx + dx},${s.gz + dz}`);
      }
    }
  }

  // Paint sidewalks & plaza in downtown core first (leaving a 4-tile green waterfront park rim around the island!)
  for (let gz = 4; gz < gridSize - 4; gz += 1) {
    for (let gx = 4; gx < gridSize - 4; gx += 1) {
      const idx = gz * gridSize + gx;
      if (tiles[idx] === 'water' || tiles[idx] === 'bridge') continue;
      const distHub = Math.hypot(gx - hubGx, gz - hubGz);
      if (distHub <= 5.5) {
        tiles[idx] = 'plaza';
      } else if (isDowntown(gx, gz)) {
        tiles[idx] = 'sidewalk';
      }
    }
  }

  // Paint asphalt boulevards & intersections (staying cleanly inside the 4-tile green park perimeter!)
  for (let gz = 5; gz < gridSize - 5; gz += 1) {
    for (let gx = 5; gx < gridSize - 5; gx += 1) {
      const idx = gz * gridSize + gx;
      if (tiles[idx] === 'water' || tiles[idx] === 'bridge') continue;
      if (structExact.has(`${gx},${gz}`)) continue;

      const onCol = roadCols.has(gx) && Math.abs(gz - hubGz) <= 18;
      const onRow = roadRows.has(gz) && Math.abs(gx - hubGx) <= 18;
      // Extend main boulevards further across the town
      const onPrimaryCol = gx === mainCol && Math.abs(gz - hubGz) <= 24;
      const onPrimaryRow = gz === mainRow && Math.abs(gx - hubGx) <= 24;

      const isNS = onCol || onPrimaryCol;
      const isEW = onRow || onPrimaryRow;

      if (isNS && isEW) {
        tiles[idx] = 'road_cross';
      } else if (isNS) {
        tiles[idx] = 'road_ns';
      } else if (isEW) {
        tiles[idx] = 'road_ew';
      }
    }
  }

  // Also ensure every real structure outside downtown has a cozy paved sidewalk pad beneath it
  for (const s of structures) {
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const gx = s.gx + dx;
        const gz = s.gz + dz;
        if (gx < 1 || gz < 1 || gx >= gridSize - 1 || gz >= gridSize - 1) continue;
        const idx = gz * gridSize + gx;
        if (tiles[idx] === 'park_grass' || tiles[idx] === 'quarry') {
          tiles[idx] = 'sidewalk';
        }
      }
    }
  }

  // 4. Populate curated Ambient Downtown Skyline Buildings on unoccupied sidewalk blocks!
  // Creates an instant, rich, SimCity/AI-Town modern cityscape around the real server landmarks.
  const ambientBuildings: AmbientBuilding[] = [];
  const usedBlockCells = new Set<string>(structBuffer);

  const isRoad = (t: UrbanTileKind): boolean =>
    t === 'road_ns' || t === 'road_ew' || t === 'road_cross';

  const canPlaceAmbientBuilding = (gx: number, gz: number, radius: number): boolean => {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const nx = gx + dx;
        const nz = gz + dz;
        if (nx < 3 || nz < 3 || nx >= gridSize - 3 || nz >= gridSize - 3) return false;
        const t = tiles[nz * gridSize + nx]!;
        if (t === 'water' || t === 'bridge' || isRoad(t)) return false;
        if (usedBlockCells.has(`${nx},${nz}`)) return false;
      }
    }
    return true;
  };

  const reserveArea = (gx: number, gz: number, radius: number): void => {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        usedBlockCells.add(`${gx + dx},${gz + dz}`);
      }
    }
  };

  const skylinePool: ReadonlyArray<{
    asset: PixelAssetKey;
    drawWidth: number;
    label?: string;
    labelColor?: string;
    glow: boolean;
  }> = [
    { asset: 'b_condos', drawWidth: 118, label: '星辰公寓', labelColor: '#fbbf24', glow: true },
    {
      asset: 'b_office_tech',
      drawWidth: 122,
      label: 'AI 创新中心',
      labelColor: '#38bdf8',
      glow: true,
    },
    { asset: 'b_med_apt', drawWidth: 102, glow: true },
    { asset: 'b_shelter_5', drawWidth: 92, glow: true },
    { asset: 'b_shelter_1', drawWidth: 82, glow: true },
    { asset: 'b_shelter_2', drawWidth: 80, glow: true },
    { asset: 'b_shelter_3', drawWidth: 84, glow: true },
    { asset: 'b_shelter_4', drawWidth: 86, glow: true },
    { asset: 'b_shelter_6', drawWidth: 82, glow: true },
    { asset: 'b_shelter_7', drawWidth: 86, glow: true },
    { asset: 'b_shop_cafe', drawWidth: 74, glow: true },
    { asset: 'b_shop_bar', drawWidth: 76, glow: true },
    { asset: 'b_city_hall', drawWidth: 112, label: '市民学院', labelColor: '#93c5fd', glow: true },
  ];

  let skylineIdx = 0;
  // Walk city blocks centered between road lines (e.g., mainCol +/- 3, +/- 9, +/- 15)
  const blockOffsets = [-15, -9, -3, 3, 9, 15];
  for (const dz of blockOffsets) {
    for (const dx of blockOffsets) {
      const gx = mainCol + dx;
      const gz = mainRow + dz;
      if (gx < 4 || gz < 4 || gx >= gridSize - 4 || gz >= gridSize - 4) continue;
      // Leave an open Central Park block to the North-East for lush greenery & fountain!
      if (dx === 3 && dz === -9) continue;
      if (dx === -9 && dz === 3) continue;
      const h = hash2d(gx, gz, seed + 701);
      if (h < 0.22) continue;

      if (!canPlaceAmbientBuilding(gx, gz, 1)) continue;
      const pick = skylinePool[skylineIdx % skylinePool.length]!;
      skylineIdx += 1;
      ambientBuildings.push({
        id: `amb_b_${gx}_${gz}`,
        gx,
        gz,
        asset: pick.asset,
        drawWidth: pick.drawWidth,
        label: pick.label,
        labelColor: pick.labelColor,
        hasWarmGlow: pick.glow,
      });
      reserveArea(gx, gz, 2);
    }
  }

  // 5. Street Furniture, Vintage Streetlamps, Benches, Café Tables & Street Trees!
  const ambientProps: AmbientProp[] = [];
  const treeKeys: readonly PixelAssetKey[] = ['p_tree1', 'p_tree2', 'p_tree3', 'p_tree4'];
  const pineKeys: readonly PixelAssetKey[] = ['p_pine1', 'p_pine2'];

  for (let gz = 3; gz < gridSize - 3; gz += 1) {
    for (let gx = 3; gx < gridSize - 3; gx += 1) {
      const idx = gz * gridSize + gx;
      const t = tiles[idx]!;
      if (t !== 'sidewalk' && t !== 'plaza' && t !== 'park_grass') continue;
      if (usedBlockCells.has(`${gx},${gz}`)) continue;

      const h = hash2d(gx, gz, seed + 997);
      const adjRoad =
        isRoad(tiles[gz * gridSize + (gx + 1)] ?? 'park_grass') ||
        isRoad(tiles[gz * gridSize + (gx - 1)] ?? 'park_grass') ||
        isRoad(tiles[(gz + 1) * gridSize + gx] ?? 'park_grass') ||
        isRoad(tiles[(gz - 1) * gridSize + gx] ?? 'park_grass');

      if ((t === 'sidewalk' || t === 'plaza') && adjRoad) {
        if ((gx + gz) % 4 === 0 && h < 0.55) {
          ambientProps.push({ gx, gz, kind: 'lamp', scale: 1 });
          usedBlockCells.add(`${gx},${gz}`);
        } else if (h > 0.78 && h < 0.87) {
          ambientProps.push({
            gx,
            gz,
            kind: 'tree',
            asset: treeKeys[(gx + gz) % treeKeys.length],
            scale: 0.52,
          });
          usedBlockCells.add(`${gx},${gz}`);
        } else if (h >= 0.87 && h < 0.93) {
          ambientProps.push({
            gx,
            gz,
            kind: 'bench',
            asset: (gx + gz) % 2 === 0 ? 'p_bench_s' : 'p_bench_e',
            scale: 1,
          });
          usedBlockCells.add(`${gx},${gz}`);
        } else if (h >= 0.93 && h < 0.97) {
          ambientProps.push({ gx, gz, kind: 'table', asset: 'p_park_table', scale: 1 });
          usedBlockCells.add(`${gx},${gz}`);
        }
      } else if (t === 'park_grass') {
        const biome = biomes[idx];
        if (biome === 'forest' && h < 0.08) {
          ambientProps.push({
            gx,
            gz,
            kind: 'tree',
            asset: h < 0.04 ? pineKeys[gx % pineKeys.length] : treeKeys[gz % treeKeys.length],
            scale: 0.58 + h * 1.6,
          });
        } else if (biome === 'meadow' && h > 0.945) {
          ambientProps.push({ gx, gz, kind: 'bush', asset: 'p_bush', scale: 0.9 });
        }
      }
    }
  }

  // 6. Animated Isometric Pixel Traffic (Yellow Taxis & Green SUVs cruising the boulevards!)
  const vehicles: AmbientVehicle[] = [];
  let carId = 0;

  // Scan contiguous road runs along roadCols & roadRows (stopping cleanly before water!)
  const addVehiclesOnCol = (col: number): void => {
    let runStart = -1;
    for (let gz = 2; gz <= gridSize - 2; gz += 1) {
      const t = tiles[gz * gridSize + col];
      const drivable = t === 'road_ns' || t === 'road_cross' || t === 'bridge';
      if (drivable && runStart < 0) runStart = gz;
      if ((!drivable || gz === gridSize - 2) && runStart >= 0) {
        const runEnd = drivable ? gz : gz - 1;
        if (runEnd - runStart >= 10) {
          vehicles.push({
            id: `car_${carId++}`,
            variant: carId % 3 === 0 ? 'jeep' : 'taxi',
            axis: 'ns',
            laneCoord: col,
            pos: runStart + 2 + ((carId * 3.7) % Math.max(2, runEnd - runStart - 4)),
            dir: carId % 2 === 0 ? 1 : -1,
            minPos: runStart + 0.5,
            maxPos: runEnd - 0.5,
            speed: 2.1 + (carId % 3) * 0.45,
          });
        }
        runStart = -1;
      }
    }
  };

  const addVehiclesOnRow = (row: number): void => {
    let runStart = -1;
    for (let gx = 2; gx <= gridSize - 2; gx += 1) {
      const t = tiles[row * gridSize + gx];
      const drivable = t === 'road_ew' || t === 'road_cross' || t === 'bridge';
      if (drivable && runStart < 0) runStart = gx;
      if ((!drivable || gx === gridSize - 2) && runStart >= 0) {
        const runEnd = drivable ? gx : gx - 1;
        if (runEnd - runStart >= 10) {
          vehicles.push({
            id: `car_${carId++}`,
            variant: carId % 3 === 0 ? 'jeep' : 'taxi',
            axis: 'ew',
            laneCoord: row,
            pos: runStart + 2 + ((carId * 4.1) % Math.max(2, runEnd - runStart - 4)),
            dir: carId % 2 === 0 ? 1 : -1,
            minPos: runStart + 0.5,
            maxPos: runEnd - 0.5,
            speed: 2.0 + (carId % 3) * 0.45,
          });
        }
        runStart = -1;
      }
    }
  };

  for (const col of roadCols) addVehiclesOnCol(col);
  for (const row of roadRows) addVehiclesOnRow(row);

  return {
    gridSize,
    hubGx,
    hubGz,
    tiles,
    ambientBuildings,
    ambientProps,
    vehicles: vehicles.slice(0, 12),
  };
}
