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
 * Evaluates whether a tile is passable for a given agent, respecting:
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

function findNearestPassableGoal(
  goalGx: number,
  goalGz: number,
  startGx: number,
  startGz: number,
  isPassable: TilePassabilityFn,
): GridPoint | null {
  if (isPassable(goalGx, goalGz)) {
    return { gx: goalGx, gz: goalGz };
  }

  let best: GridPoint | null = null;
  let bestScore = Infinity;

  for (let radius = 1; radius <= 3; radius += 1) {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
        const gx = goalGx + dx;
        const gz = goalGz + dz;
        if (gx < 0 || gx >= GRID_SIZE || gz < 0 || gz >= GRID_SIZE) continue;
        if (!isPassable(gx, gz)) continue;
        const score = Math.hypot(dx, dz) * 10 + Math.hypot(gx - startGx, gz - startGz) * 0.01;
        if (score < bestScore) {
          bestScore = score;
          best = { gx, gz };
        }
      }
    }
    if (best !== null) {
      return best;
    }
  }

  return null;
}

/**
 * 64x64 8-directional A* pathfinder with strict anti-corner-cutting:
 * diagonal steps require BOTH orthogonal side tiles to be passable.
 * Returns waypoints excluding the starting tile (or `null` if unreachable).
 */
export function findPathAStar(
  startGx: number,
  startGz: number,
  rawGoalGx: number,
  rawGoalGz: number,
  isPassable: TilePassabilityFn,
  options: { allowNearestFallback?: boolean } = {},
): GridPoint[] | null {
  const clampedStartGx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(startGx)));
  const clampedStartGz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(startGz)));
  const clampedGoalGx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(rawGoalGx)));
  const clampedGoalGz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor(rawGoalGz)));

  const resolvedGoal =
    options.allowNearestFallback === false
      ? isPassable(clampedGoalGx, clampedGoalGz)
        ? { gx: clampedGoalGx, gz: clampedGoalGz }
        : null
      : findNearestPassableGoal(
          clampedGoalGx,
          clampedGoalGz,
          clampedStartGx,
          clampedStartGz,
          isPassable,
        );

  if (!resolvedGoal) {
    return null;
  }

  if (clampedStartGx === resolvedGoal.gx && clampedStartGz === resolvedGoal.gz) {
    return [];
  }

  const startIdx = clampedStartGz * GRID_SIZE + clampedStartGx;
  const goalIdx = resolvedGoal.gz * GRID_SIZE + resolvedGoal.gx;

  const gScore = new Float32Array(MAX_NODES);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(MAX_NODES);
  cameFrom.fill(-1);
  const closed = new Uint8Array(MAX_NODES);

  const open = new BinaryMinHeap();
  gScore[startIdx] = 0;
  open.push(
    startIdx,
    octileHeuristic(clampedStartGx, clampedStartGz, resolvedGoal.gx, resolvedGoal.gz),
  );

  while (open.size > 0) {
    const current = open.pop();
    if (current < 0) break;
    if (closed[current] === 1) continue;
    closed[current] = 1;

    if (current === goalIdx) {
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
      if (closed[nextIdx] === 1) continue;
      if (!isPassable(nx, nz)) continue;

      // Strict anti-corner-cutting: diagonal move requires both adjacent orthogonal tiles passable
      if (dir.dx !== 0 && dir.dz !== 0) {
        if (!isPassable(cx + dir.dx, cz) || !isPassable(cx, cz + dir.dz)) {
          continue;
        }
      }

      const tentativeG = currentG + dir.cost;
      if (tentativeG < (gScore[nextIdx] ?? Infinity)) {
        cameFrom[nextIdx] = current;
        gScore[nextIdx] = tentativeG;
        const f = tentativeG + octileHeuristic(nx, nz, resolvedGoal.gx, resolvedGoal.gz);
        open.push(nextIdx, f);
      }
    }
  }

  return null;
}

/** Convenience helper computing a path for a specific agent across the current world state. */
export function findAgentPath(
  startGx: number,
  startGz: number,
  goalGx: number,
  goalGz: number,
  agentId: string,
  agentTribeId: string | null,
  terrain: TerrainMap,
  structureByTile: ReadonlyMap<string, string>,
  structures: ReadonlyMap<string, StructureEntity>,
  options?: { allowNearestFallback?: boolean },
): GridPoint[] | null {
  return findPathAStar(
    startGx,
    startGz,
    goalGx,
    goalGz,
    (gx, gz) =>
      isTilePassableForAgent(gx, gz, agentId, agentTribeId, terrain, structureByTile, structures),
    options,
  );
}
