import {
  GRID_SIZE,
  RESOURCE_REGEN_CONFIG,
  SPAWN_NO_BUILD_RADIUS,
  TILE_SIZE,
  distance2D,
  classifyCityDistrict,
  getBlueprint,
  gridToWorld,
  isUrbanParkWaterOrCourtTile,
  isUrbanRoadTile,
  isUrbanSolidObstacleTile,
  type BiomeType,
  type ResourceKind,
  type StructureEntity,
  type TerrainSummary,
} from '@world/shared';
import { SeededRng, tileKey, type ServerResourceNode, type TerrainMap } from './types.js';

function hash2D(x: number, z: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise2D(x: number, z: number, scale: number, seed: number): number {
  const sx = x / scale;
  const sz = z / scale;
  const x0 = Math.floor(sx);
  const z0 = Math.floor(sz);
  const fx = sx - x0;
  const fz = sz - z0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);

  const n00 = hash2D(x0, z0, seed);
  const n10 = hash2D(x0 + 1, z0, seed);
  const n01 = hash2D(x0, z0 + 1, seed);
  const n11 = hash2D(x0 + 1, z0 + 1, seed);

  const nx0 = n00 * (1 - u) + n10 * u;
  const nx1 = n01 * (1 - u) + n11 * u;
  return nx0 * (1 - v) + nx1 * v;
}

function fbm(gx: number, gz: number, seed: number): number {
  const a = smoothNoise2D(gx, gz, 14, seed + 17);
  const b = smoothNoise2D(gx, gz, 7, seed + 79);
  const c = smoothNoise2D(gx, gz, 3.5, seed + 193);
  return a * 0.58 + b * 0.28 + c * 0.14;
}

export interface GenerateTerrainOptions {
  /** When true (Star City metropolis mode), keeps downtown (14..49) dry and routes Star River cleanly as an East Waterfront Canal (gx=54..55) with avenue/lane bridges. */
  urbanMode?: boolean;
}

/**
 * Deterministically generates a 64x64 continent with 5 biomes,
 * a river channel, and walkable fords/bridges.
 */
export function generateTerrain(
  seed: number,
  continentId: string,
  options: GenerateTerrainOptions = {},
): TerrainMap {
  const urbanMode = options.urbanMode === true;
  const biomes = new Array<BiomeType>(GRID_SIZE * GRID_SIZE);
  const heights = new Array<number>(GRID_SIZE * GRID_SIZE);
  const fords: Array<{ gx: number; gz: number }> = [];
  const fordKeys = new Set<string>();

  const riverPhase = ((seed >>> 0) % 1000) * 0.01;
  const fordRows = urbanMode
    ? new Set<number>([8, 9, 30, 31, 32, 54, 55])
    : new Set<number>([19, 20, 43, 44]);

  const riverCenterForRow = (gz: number): number => {
    const wave =
      Math.sin(gz * 0.12 + riverPhase) * 4.5 + Math.cos(gz * 0.055 + riverPhase * 1.7) * 2.5;
    return Math.max(12, Math.min(GRID_SIZE - 13, Math.round(GRID_SIZE * 0.5 + wave)));
  };

  for (let gz = 0; gz < GRID_SIZE; gz += 1) {
    const riverX = riverCenterForRow(gz);
    for (let gx = 0; gx < GRID_SIZE; gx += 1) {
      const idx = gz * GRID_SIZE + gx;
      const isRiverChannel = urbanMode ? gx === 54 || gx === 55 : Math.abs(gx - riverX) <= 1;

      if (isRiverChannel) {
        if (fordRows.has(gz)) {
          biomes[idx] = 'meadow';
          heights[idx] = 0.05;
          fords.push({ gx, gz });
          fordKeys.add(tileKey(gx, gz));
        } else {
          biomes[idx] = 'river';
          heights[idx] = -0.75;
        }
        continue;
      }

      // In Star City urban mode, keep the entire downtown core (14..49) clean flat urban meadow (ZERO invisible rivers or cliffs!)
      if (urbanMode && gx >= 14 && gx <= 49 && gz >= 14 && gz <= 49) {
        biomes[idx] = 'meadow';
        heights[idx] = 0.2;
        continue;
      }

      const elev = fbm(gx, gz, seed);
      const moisture = fbm(gx + 131, gz + 257, seed + 997);
      const northBias = gz < 18 ? (18 - gz) / 18 : 0;
      const eastRidge = gx > 44 ? (gx - 44) / 20 : 0;
      const adjustedElev = elev + northBias * 0.24 + eastRidge * 0.18;

      if (adjustedElev >= 0.72) {
        biomes[idx] = 'highland';
        heights[idx] = Number((2.2 + (adjustedElev - 0.72) * 5.0).toFixed(2));
      } else if (adjustedElev >= 0.56) {
        biomes[idx] = 'rockland';
        heights[idx] = Number((1.0 + (adjustedElev - 0.56) * 4.2).toFixed(2));
      } else if (moisture >= 0.48) {
        biomes[idx] = 'forest';
        heights[idx] = Number((0.25 + elev * 0.6).toFixed(2));
      } else {
        biomes[idx] = 'meadow';
        heights[idx] = Number((0.15 + elev * 0.45).toFixed(2));
      }
    }
  }

  // Locate a clean meadow spawn anchor (open South Roundabout Crosswalk Plaza (31, 34) in urbanMode — never inside the solid fountain!).
  let spawnGx = urbanMode ? 31 : 22;
  let spawnGz = urbanMode ? 34 : 32;
  let foundSpawn = urbanMode;
  for (let radius = 0; radius <= 24 && !foundSpawn; radius += 1) {
    for (let dz = -radius; dz <= radius && !foundSpawn; dz += 1) {
      for (let dx = -radius; dx <= radius && !foundSpawn; dx += 1) {
        const gx = 24 + dx;
        const gz = 32 + dz;
        if (gx < 4 || gx >= GRID_SIZE - 4 || gz < 4 || gz >= GRID_SIZE - 4) continue;
        const b = biomes[gz * GRID_SIZE + gx];
        if (b === 'meadow' && !fordKeys.has(tileKey(gx, gz))) {
          // Ensure a 3x3 walkable neighborhood around spawn anchor.
          let clearNeighbors = true;
          for (let nz = -1; nz <= 1 && clearNeighbors; nz += 1) {
            for (let nx = -1; nx <= 1; nx += 1) {
              const nb = biomes[(gz + nz) * GRID_SIZE + (gx + nx)];
              if (nb === 'river' || fordKeys.has(tileKey(gx + nx, gz + nz))) {
                clearNeighbors = false;
                break;
              }
            }
          }
          if (clearNeighbors) {
            spawnGx = gx;
            spawnGz = gz;
            foundSpawn = true;
          }
        }
      }
    }
  }

  const spawnWorld = gridToWorld(spawnGx, spawnGz);
  const summary: TerrainSummary = {
    seed,
    continentId,
    gridSize: GRID_SIZE,
    tileSize: TILE_SIZE,
    biomes,
    heights,
    fords,
  };

  const getBiome = (gx: number, gz: number): BiomeType => {
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) {
      return 'river';
    }
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || ix >= GRID_SIZE || iz < 0 || iz >= GRID_SIZE) {
      return 'river';
    }
    return biomes[iz * GRID_SIZE + ix] ?? 'river';
  };

  const getHeight = (gx: number, gz: number): number => {
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) {
      return 0;
    }
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || ix >= GRID_SIZE || iz < 0 || iz >= GRID_SIZE) {
      return 0;
    }
    return heights[iz * GRID_SIZE + ix] ?? 0;
  };

  const isFord = (gx: number, gz: number): boolean => {
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) return false;
    return fordKeys.has(tileKey(Math.floor(gx), Math.floor(gz)));
  };

  const isWalkableTerrain = (gx: number, gz: number): boolean => {
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) {
      return false;
    }
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    if (ix < 0 || ix >= GRID_SIZE || iz < 0 || iz >= GRID_SIZE) {
      return false;
    }
    return getBiome(ix, iz) !== 'river';
  };

  return {
    summary,
    spawnAnchor: { gx: spawnGx, gz: spawnGz, x: spawnWorld.x, z: spawnWorld.z },
    fordKeys,
    getBiome,
    getHeight,
    isFord,
    isWalkableTerrain,
  };
}

function shuffleInPlace<T>(items: T[], rng: SeededRng): void {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = items[i] as T;
    items[i] = items[j] as T;
    items[j] = tmp;
  }
}

/**
 * Deterministically generates all 8 wilderness resource node kinds (`res_001`..`res_NNN`)
 * including 12-16 `silver_vein` and 5-8 `gold_vein` in rockland/highland.
 */
export function generateInitialResources(
  terrain: TerrainMap,
  seed: number,
  options: { urbanMode?: boolean } = {},
): ServerResourceNode[] {
  const urbanMode = options.urbanMode === true;
  const rng = new SeededRng((seed ^ 0x9e3779b9) >>> 0);
  const usedTiles = new Set<string>();
  const nodes: ServerResourceNode[] = [];
  let seq = 0;

  const tilesByBiome: Record<BiomeType, Array<{ gx: number; gz: number }>> = {
    meadow: [],
    forest: [],
    rockland: [],
    river: [],
    highland: [],
  };

  for (let gz = 2; gz < GRID_SIZE - 2; gz += 1) {
    for (let gx = 2; gx < GRID_SIZE - 2; gx += 1) {
      const biome = terrain.getBiome(gx, gz);
      if (biome === 'river' || terrain.isFord(gx, gz)) continue;
      if (urbanMode) {
        if (
          isUrbanRoadTile(gx, gz) ||
          isUrbanSolidObstacleTile(gx, gz) ||
          isUrbanParkWaterOrCourtTile(gx, gz)
        ) {
          continue;
        }
        // Keep raw trees/rocks/veins off concrete downtown plazas (financial, municipal, commercial)!
        const district = classifyCityDistrict(gx, gz);
        if (district === 'financial' || district === 'municipal' || district === 'commercial') {
          continue;
        }
      }
      const world = gridToWorld(gx, gz);
      if (
        distance2D(world.x, world.z, terrain.spawnAnchor.x, terrain.spawnAnchor.z) <
        SPAWN_NO_BUILD_RADIUS + 1
      ) {
        continue;
      }
      tilesByBiome[biome].push({ gx, gz });
    }
  }

  for (const list of Object.values(tilesByBiome)) {
    shuffleInPlace(list, rng);
  }

  const placeKind = (kind: ResourceKind, targetCount: number, minTileSpacing: number): void => {
    const cfg = RESOURCE_REGEN_CONFIG[kind];
    const candidates: Array<{ gx: number; gz: number; biome: BiomeType }> = [];
    for (const biome of cfg.biomes) {
      for (const tile of tilesByBiome[biome]) {
        candidates.push({ gx: tile.gx, gz: tile.gz, biome });
      }
    }
    shuffleInPlace(candidates, rng);

    let placed = 0;
    const placedForKind: Array<{ gx: number; gz: number }> = [];

    for (const cand of candidates) {
      if (placed >= targetCount) break;
      const key = tileKey(cand.gx, cand.gz);
      if (usedTiles.has(key)) continue;

      let tooClose = false;
      for (const prev of placedForKind) {
        if (Math.hypot(cand.gx - prev.gx, cand.gz - prev.gz) < minTileSpacing) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      seq += 1;
      const id = `res_${String(seq).padStart(3, '0')}`;
      const maxAmount = rng.int(cfg.minMaxAmount, cfg.maxMaxAmount);
      const pos = gridToWorld(cand.gx, cand.gz);
      nodes.push({
        id,
        kind,
        gx: cand.gx,
        gz: cand.gz,
        x: pos.x,
        z: pos.z,
        amount: maxAmount,
        maxAmount,
        biome: cand.biome,
        regenSec: 0,
      });
      usedTiles.add(key);
      placedForKind.push({ gx: cand.gx, gz: cand.gz });
      placed += 1;
    }

    // Fallback pass without spacing constraint if scarce biome prevented full count
    if (placed < targetCount) {
      for (const cand of candidates) {
        if (placed >= targetCount) break;
        const key = tileKey(cand.gx, cand.gz);
        if (usedTiles.has(key)) continue;
        seq += 1;
        const id = `res_${String(seq).padStart(3, '0')}`;
        const maxAmount = rng.int(cfg.minMaxAmount, cfg.maxMaxAmount);
        const pos = gridToWorld(cand.gx, cand.gz);
        nodes.push({
          id,
          kind,
          gx: cand.gx,
          gz: cand.gz,
          x: pos.x,
          z: pos.z,
          amount: maxAmount,
          maxAmount,
          biome: cand.biome,
          regenSec: 0,
        });
        usedTiles.add(key);
        placed += 1;
      }
    }
  };

  // Place scarce precious veins FIRST so they always claim their rockland/highland slots
  const goldCount = rng.int(
    RESOURCE_REGEN_CONFIG.gold_vein.spawnCountRange?.[0] ?? 5,
    RESOURCE_REGEN_CONFIG.gold_vein.spawnCountRange?.[1] ?? 8,
  );
  const silverCount = rng.int(
    RESOURCE_REGEN_CONFIG.silver_vein.spawnCountRange?.[0] ?? 12,
    RESOURCE_REGEN_CONFIG.silver_vein.spawnCountRange?.[1] ?? 16,
  );

  placeKind('gold_vein', goldCount, 5);
  placeKind('silver_vein', silverCount, 4);
  placeKind('iron_vein', 24, 3);
  placeKind('stone_vein', 32, 3);
  placeKind('wild_game', 22, 4);
  placeKind('berry_bush', 30, 3);
  placeKind('oak_tree', 36, 2.5);
  placeKind('pine_tree', 42, 2.5);

  return nodes;
}

function isTileBlockedForSpawn(
  gx: number,
  gz: number,
  terrain: TerrainMap,
  structureByTile: ReadonlyMap<string, string>,
  structures: ReadonlyMap<string, StructureEntity>,
  resourceByTile: ReadonlyMap<string, string>,
  urbanMode = false,
): boolean {
  if (gx < 2 || gx >= GRID_SIZE - 2 || gz < 2 || gz >= GRID_SIZE - 2) {
    return true;
  }
  if (!terrain.isWalkableTerrain(gx, gz) || terrain.isFord(gx, gz)) {
    return true;
  }
  if (urbanMode && isUrbanSolidObstacleTile(gx, gz)) {
    return true;
  }
  const key = tileKey(gx, gz);
  if (resourceByTile.has(key)) {
    return true;
  }
  const structId = structureByTile.get(key);
  if (structId !== undefined) {
    const struct = structures.get(structId);
    if (struct && struct.hp > 0) {
      const bp = getBlueprint(struct.blueprint);
      if (bp.blocksMovement || bp.blocksWhenLocked || bp.blocksWhenClosed) {
        return true;
      }
    }
  }
  return false;
}

function computeReachableFromAnchor(
  terrain: TerrainMap,
  structures: ReadonlyMap<string, StructureEntity>,
  urbanMode = false,
): Uint8Array {
  const total = GRID_SIZE * GRID_SIZE;
  const passable = new Uint8Array(total);
  const biomes = terrain.summary.biomes;
  for (let i = 0; i < total; i += 1) {
    const gx = i % GRID_SIZE;
    const gz = Math.floor(i / GRID_SIZE);
    passable[i] =
      biomes[i] !== 'river' && (!urbanMode || !isUrbanSolidObstacleTile(gx, gz)) ? 1 : 0;
  }
  for (const s of structures.values()) {
    if (s.hp <= 0) continue;
    const bp = getBlueprint(s.blueprint);
    if (
      bp.blocksMovement ||
      (bp.blocksWhenLocked && s.locked) ||
      (bp.blocksWhenClosed && !s.gateOpen)
    ) {
      if (s.gx >= 0 && s.gx < GRID_SIZE && s.gz >= 0 && s.gz < GRID_SIZE) {
        passable[s.gz * GRID_SIZE + s.gx] = 0;
      }
    }
  }

  const reachable = new Uint8Array(total);
  const startIdx = terrain.spawnAnchor.gz * GRID_SIZE + terrain.spawnAnchor.gx;
  if (passable[startIdx] !== 1) {
    return reachable;
  }

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  reachable[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % GRID_SIZE;
    const cz = Math.floor(cur / GRID_SIZE);

    if (cx + 1 < GRID_SIZE) {
      const n = cur + 1;
      if (reachable[n] === 0 && passable[n] === 1) {
        reachable[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cx - 1 >= 0) {
      const n = cur - 1;
      if (reachable[n] === 0 && passable[n] === 1) {
        reachable[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cz + 1 < GRID_SIZE) {
      const n = cur + GRID_SIZE;
      if (reachable[n] === 0 && passable[n] === 1) {
        reachable[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cz - 1 >= 0) {
      const n = cur - GRID_SIZE;
      if (reachable[n] === 0 && passable[n] === 1) {
        reachable[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  return reachable;
}

/**
 * Finds a guaranteed walkable spawn tile reachable from `spawnAnchor`, avoiding rivers,
 * fords, resource nodes, blocking structures, enclosed wall traps, and freezing highland on respawn.
 */
export function findSafeSpawn(
  terrain: TerrainMap,
  structures: ReadonlyMap<string, StructureEntity>,
  structureByTile: ReadonlyMap<string, string>,
  resourceByTile: ReadonlyMap<string, string>,
  occupiedPositions: ReadonlyArray<{ x: number; z: number }>,
  rng: SeededRng,
  options: { preferOuterRing?: boolean; urbanMode?: boolean } = {},
): { gx: number; gz: number; x: number; z: number } {
  const urbanMode = options.urbanMode === true;
  const anchor = terrain.spawnAnchor;
  const minDistFromOthers = 3.0;
  const reachable = computeReachableFromAnchor(terrain, structures, urbanMode);
  const anchorReachable = reachable[anchor.gz * GRID_SIZE + anchor.gx] === 1;

  const isEligible = (gx: number, gz: number, avoidHighland: boolean): boolean => {
    if (
      isTileBlockedForSpawn(gx, gz, terrain, structureByTile, structures, resourceByTile, urbanMode)
    ) {
      return false;
    }
    if (anchorReachable && reachable[gz * GRID_SIZE + gx] !== 1) {
      return false;
    }
    if (avoidHighland && terrain.getBiome(gx, gz) === 'highland') {
      return false;
    }
    return true;
  };

  // 1. Randomized candidate sampling near spawn or outer ring (avoiding highland & sealed enclosures)
  const attempts = 96;
  for (let i = 0; i < attempts; i += 1) {
    let gx: number;
    let gz: number;
    if (options.preferOuterRing) {
      const angle = rng.next() * Math.PI * 2;
      const rad = 8 + rng.next() * 14;
      gx = Math.round(anchor.gx + Math.cos(angle) * rad);
      gz = Math.round(anchor.gz + Math.sin(angle) * rad);
    } else {
      const angle = rng.next() * Math.PI * 2;
      const rad = 2 + rng.next() * 10;
      gx = Math.round(anchor.gx + Math.cos(angle) * rad);
      gz = Math.round(anchor.gz + Math.sin(angle) * rad);
    }

    if (!isEligible(gx, gz, true)) {
      continue;
    }

    const pos = gridToWorld(gx, gz);
    let crowded = false;
    for (const occ of occupiedPositions) {
      if (distance2D(pos.x, pos.z, occ.x, occ.z) < minDistFromOthers) {
        crowded = true;
        break;
      }
    }
    if (!crowded) {
      return { gx, gz, x: pos.x, z: pos.z };
    }
  }

  // 2. Deterministic spiral scan around spawn anchor (reachable & non-highland first)
  for (const avoidHighland of [true, false]) {
    for (let radius = 0; radius < GRID_SIZE; radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
          const gx = anchor.gx + dx;
          const gz = anchor.gz + dz;
          if (isEligible(gx, gz, avoidHighland)) {
            const pos = gridToWorld(gx, gz);
            return { gx, gz, x: pos.x, z: pos.z };
          }
        }
      }
    }
  }

  // 3. Final absolute fallback: any walkable non-ford terrain tile on the map
  for (let gz = 1; gz < GRID_SIZE - 1; gz += 1) {
    for (let gx = 1; gx < GRID_SIZE - 1; gx += 1) {
      if (terrain.isWalkableTerrain(gx, gz) && !terrain.isFord(gx, gz)) {
        const pos = gridToWorld(gx, gz);
        return { gx, gz, x: pos.x, z: pos.z };
      }
    }
  }

  return { gx: anchor.gx, gz: anchor.gz, x: anchor.x, z: anchor.z };
}
