import { GRID_SIZE, canAccessStructure, getBlueprint, type StructureEntity } from '@world/shared';
import { tileKey, type GridPoint, type TerrainMap } from './types.js';

const MAX_NODES = GRID_SIZE * GRID_SIZE;
const SQRT2 = Math.SQRT2;

const DIRECTIONS: ReadonlyArray<{ dx: number; dz: number; cost: number }> = [
  { dx: 1, dz: 0, cost: 1 },
  { dx: -1, dz: 0, cost: 1 },
  { dx: 0, dz: 1, cost: 1 },
  { dx: 0, dz: -1, cost: 1 },
  { dx: 1, dz: 1, cost: SQRT2 },
  { dx: 1, dz: -1, cost: SQRT2 },
  { dx: -1, dz: 1, cost: SQRT2 },
  { dx: -1, dz: -1, cost: SQRT2 },
];

export type TilePassabilityFn = (gx: number, gz: number) => boolean;

/**
 * Evaluates whether a single tile is passable for a given agent, respecting:
 * - map bounds & river tiles (fords have biome 'meadow' and ARE passable)
 * - always-blocking structures (walls, storage, watchtowers, etc.)
 * - locked shelters (`blocksWhenLocked`) via `canAccessStructure`
 * - closed locked gates (`blocksWhenClosed`) via `canAccessStructure`
 */
export function isTilePassableForAgent(
  gx: number,
  gz: number,
  agentId: string,
  agentTribeId: string | null,
  terrain: TerrainMap,
  structureByTile: ReadonlyMap<string, string>,
  structures: ReadonlyMap<string, StructureEntity>,
): boolean {
  if (!Number.isFinite(gx) || !Number.isFinite(gz)) {
    return false;
  }
  if (gx < 0 || gx >= GRID_SIZE || gz < 0 || gz >= GRID_SIZE) {
    return false;
  }
  if (!terrain.isWalkableTerrain(gx, gz)) {
    return false;
  }

  const structId = structureByTile.get(tileKey(gx, gz));
  if (structId === undefined) {
    return true;
  }

  const struct = structures.get(structId);
  if (!struct || struct.hp <= 0) {
    return true;
  }

  const bp = getBlueprint(struct.blueprint);
  if (bp.blocksMovement) {
    return false;
  }
  if (bp.blocksWhenLocked && struct.locked && !canAccessStructure(struct, agentId, agentTribeId)) {
    return false;
  }
  if (
    bp.blocksWhenClosed &&
    !struct.gateOpen &&
    !canAccessStructure(struct, agentId, agentTribeId)
  ) {
    return false;
  }

  return true;
}

/**
 * Builds a flat 4096-byte passability grid in O(N_tiles + N_structures) with ZERO string allocations,
 * eliminating Map lookups and template-string churn inside A* inner loops.
 */
export function buildAgentPassabilityGrid(
  agentId: string,
  agentTribeId: string | null,
  terrain: TerrainMap,
  structures: ReadonlyMap<string, StructureEntity>,
): Uint8Array {
  const grid = new Uint8Array(MAX_NODES);
  const biomes = terrain.summary.biomes;
  for (let i = 0; i < MAX_NODES; i += 1) {
    grid[i] = biomes[i] !== 'river' ? 1 : 0;
  }

  for (const struct of structures.values()) {
    if (struct.hp <= 0) continue;
    if (struct.gx < 0 || struct.gx >= GRID_SIZE || struct.gz < 0 || struct.gz >= GRID_SIZE) {
      continue;
    }
    const bp = getBlueprint(struct.blueprint);
    const blocked =
      bp.blocksMovement ||
      (bp.blocksWhenLocked &&
        struct.locked &&
        !canAccessStructure(struct, agentId, agentTribeId)) ||
      (bp.blocksWhenClosed &&
        !struct.gateOpen &&
        !canAccessStructure(struct, agentId, agentTribeId));

    if (blocked) {
      grid[struct.gz * GRID_SIZE + struct.gx] = 0;
    }
  }

  return grid;
}

class BinaryMinHeap {
  private readonly nodes: number[] = [];
  private readonly priorities: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, priority: number): void {
    this.nodes.push(node);
    this.priorities.push(priority);
    this.bubbleUp(this.nodes.length - 1);
  }

  pop(): number {
    const top = this.nodes[0] ?? -1;
    const lastNode = this.nodes.pop();
    const lastPrio = this.priorities.pop();
    if (this.nodes.length > 0 && lastNode !== undefined && lastPrio !== undefined) {
      this.nodes[0] = lastNode;
      this.priorities[0] = lastPrio;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.priorities[i] ?? Infinity) >= (this.priorities[parent] ?? Infinity)) {
        break;
      }
      this.swap(i, parent);
      i = parent;
    }
  }

  private sinkDown(idx: number): void {
    let i = idx;
    const len = this.nodes.length;
    while (true) {
      const left = (i << 1) + 1;
      const right = left + 1;
      let smallest = i;
      if (
        left < len &&
        (this.priorities[left] ?? Infinity) < (this.priorities[smallest] ?? Infinity)
      ) {
        smallest = left;
      }
      if (
        right < len &&
        (this.priorities[right] ?? Infinity) < (this.priorities[smallest] ?? Infinity)
      ) {
        smallest = right;
      }
      if (smallest === i) {
        break;
      }
      this.swap(i, smallest);
      i = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const tmpNode = this.nodes[a] as number;
    this.nodes[a] = this.nodes[b] as number;
    this.nodes[b] = tmpNode;

    const tmpPrio = this.priorities[a] as number;
    this.priorities[a] = this.priorities[b] as number;
    this.priorities[b] = tmpPrio;
  }
}

function octileHeuristic(ax: number, az: number, bx: number, bz: number): number {
  const dx = Math.abs(ax - bx);
  const dz = Math.abs(az - bz);
  const minD = Math.min(dx, dz);
  const maxD = Math.max(dx, dz);
  return maxD - minD + SQRT2 * minD;
}

/**
 * Collects all passable fallback goal indices around an impassable target tile (radius 1..3),
 * enabling multi-goal A* so a blocked closer side never prevents routing to a reachable other side.
 */
function collectFallbackGoals(
  goalGx: number,
  goalGz: number,
  passableGrid: Uint8Array,
): Uint8Array | null {
  const goalMask = new Uint8Array(MAX_NODES);
  let count = 0;

  for (let radius = 1; radius <= 3; radius += 1) {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
        const gx = goalGx + dx;
        const gz = goalGz + dz;
        if (gx < 0 || gx >= GRID_SIZE || gz < 0 || gz >= GRID_SIZE) continue;
        const idx = gz * GRID_SIZE + gx;
        if (passableGrid[idx] === 1) {
          goalMask[idx] = 1;
          count += 1;
        }
      }
    }
    // Include radius 1 first; if radius 1 has candidates, also add radius 2 only if needed?
    // Including all passable neighbors within radius 1..2 ensures we try every reachable side of a wall!
    if (count > 0 && radius >= 2) {
      break;
    }
  }

  return count > 0 ? goalMask : null;
}

/**
 * Core fast A* operating directly on a flat 4096-byte passability grid with strict
 * anti-corner-cutting and multi-goal fallback support.
 */
export function findPathOnGrid(
  startGx: number,
  startGz: number,
  rawGoalGx: number,
  rawGoalGz: number,
  passableGrid: Uint8Array,
  options: { allowNearestFallback?: boolean } = {},
): GridPoint[] | null {
  if (
    !Number.isFinite(startGx) ||
    !Number.isFinite(startGz) ||
    !Number.isFinite(rawGoalGx) ||
    !Number.isFinite(rawGoalGz)
  ) {
    return null;
  }

  const clampedStartGx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(startGx)));
  const clampedStartGz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(startGz)));
  const clampedGoalGx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(rawGoalGx)));
  const clampedGoalGz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(rawGoalGz)));

  const startIdx = clampedStartGz * GRID_SIZE + clampedStartGx;
  const exactGoalIdx = clampedGoalGz * GRID_SIZE + clampedGoalGx;

  let goalMask: Uint8Array | null = null;
  if (passableGrid[exactGoalIdx] === 1) {
    if (startIdx === exactGoalIdx) {
      return [];
    }
  } else {
    if (options.allowNearestFallback === false) {
      return null;
    }
    goalMask = collectFallbackGoals(clampedGoalGx, clampedGoalGz, passableGrid);
    if (!goalMask) {
      return null;
    }
    if (goalMask[startIdx] === 1) {
      return [];
    }
  }

  const gScore = new Float32Array(MAX_NODES);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(MAX_NODES);
  cameFrom.fill(-1);
  const closed = new Uint8Array(MAX_NODES);

  const open = new BinaryMinHeap();
  gScore[startIdx] = 0;
  open.push(
    startIdx,
    octileHeuristic(clampedStartGx, clampedStartGz, clampedGoalGx, clampedGoalGz),
  );

  while (open.size > 0) {
    const current = open.pop();
    if (current < 0) break;
    if (closed[current] === 1) continue;
    closed[current] = 1;

    const reachedGoal = goalMask !== null ? goalMask[current] === 1 : current === exactGoalIdx;
    if (reachedGoal) {
      const path: GridPoint[] = [];
      let cursor = current;
      while (cursor !== startIdx && cursor >= 0) {
        const gx = cursor % GRID_SIZE;
        const gz = Math.floor(cursor / GRID_SIZE);
        path.push({ gx, gz });
        cursor = cameFrom[cursor] ?? -1;
      }
      path.reverse();
      return path;
    }

    const cx = current % GRID_SIZE;
    const cz = Math.floor(current / GRID_SIZE);
    const currentG = gScore[current] ?? Infinity;

    for (const dir of DIRECTIONS) {
      const nx = cx + dir.dx;
      const nz = cz + dir.dz;
      if (nx < 0 || nx >= GRID_SIZE || nz < 0 || nz >= GRID_SIZE) continue;

      const nextIdx = nz * GRID_SIZE + nx;
      if (closed[nextIdx] === 1 || passableGrid[nextIdx] !== 1) continue;

      // Strict anti-corner-cutting: diagonal step requires BOTH adjacent orthogonal tiles passable
      if (dir.dx !== 0 && dir.dz !== 0) {
        if (
          passableGrid[cz * GRID_SIZE + (cx + dir.dx)] !== 1 ||
          passableGrid[(cz + dir.dz) * GRID_SIZE + cx] !== 1
        ) {
          continue;
        }
      }

      const tentativeG = currentG + dir.cost;
      if (tentativeG < (gScore[nextIdx] ?? Infinity)) {
        cameFrom[nextIdx] = current;
        gScore[nextIdx] = tentativeG;
        const f = tentativeG + octileHeuristic(nx, nz, clampedGoalGx, clampedGoalGz);
        open.push(nextIdx, f);
      }
    }
  }

  return null;
}

/**
 * 64x64 8-directional A* pathfinder with strict anti-corner-cutting and per-search
 * flat passability caching. Returns waypoints excluding the starting tile (or `null`).
 */
export function findPathAStar(
  startGx: number,
  startGz: number,
  rawGoalGx: number,
  rawGoalGz: number,
  isPassable: TilePassabilityFn,
  options: { allowNearestFallback?: boolean } = {},
): GridPoint[] | null {
  const passableGrid = new Uint8Array(MAX_NODES);
  for (let gz = 0; gz < GRID_SIZE; gz += 1) {
    const row = gz * GRID_SIZE;
    for (let gx = 0; gx < GRID_SIZE; gx += 1) {
      passableGrid[row + gx] = isPassable(gx, gz) ? 1 : 0;
    }
  }
  return findPathOnGrid(startGx, startGz, rawGoalGx, rawGoalGz, passableGrid, options);
}

/** High-performance A* path query for an agent across current terrain and structures. */
export function findAgentPath(
  startGx: number,
  startGz: number,
  goalGx: number,
  goalGz: number,
  agentId: string,
  agentTribeId: string | null,
  terrain: TerrainMap,
  _structureByTile: ReadonlyMap<string, string>,
  structures: ReadonlyMap<string, StructureEntity>,
  options?: { allowNearestFallback?: boolean },
): GridPoint[] | null {
  const grid = buildAgentPassabilityGrid(agentId, agentTribeId, terrain, structures);
  return findPathOnGrid(startGx, startGz, goalGx, goalGz, grid, options);
}
