import {
  ATTACK_RADIUS,
  ATTACK_STAMINA_COST,
  CAMPFIRE_WARMTH_RADIUS,
  COMFORT_TEMP_THRESHOLD,
  DAY_VISION_RADIUS,
  EAT_COOLDOWN_SECONDS,
  HOME_SEEK_RADIUS,
  HYPOTHERMIA_HP_THRESHOLD,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_HP,
  MAX_HUNGER,
  SHELTER_WARMTH_RADIUS,
  WORLD_HALF_EXTENT,
  canAccessStructure,
  distance2D,
  getQualityMultiplier,
  gridToWorld,
  worldToGrid,
  type ItemId,
  type StructureEntity,
} from '@world/shared';
import { executeAttackAction } from './combat.js';
import { autoEquipBestGear, countMatchingItems, takeMatchingItems } from './inventory.js';
import { buildAgentPassabilityGrid, findPathOnGrid } from './pathfinding.js';
import {
  computeEffectiveAmbientTemp,
  setAgentMoveDestination,
  shouldAutoReturnToSleep,
} from './survival.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const FOOD_PRIORITY_COLD: readonly ItemId[] = [
  'spiced_ration',
  'cooked_meat',
  'bread',
  'berry',
  'raw_meat',
];
const FOOD_PRIORITY_NORMAL: readonly ItemId[] = [
  'cooked_meat',
  'bread',
  'spiced_ration',
  'berry',
  'raw_meat',
];

const FLEE_ANGLE_OFFSETS: readonly number[] = [
  0,
  Math.PI / 4,
  -Math.PI / 4,
  Math.PI / 2,
  -Math.PI / 2,
  (3 * Math.PI) / 4,
  -(3 * Math.PI) / 4,
  Math.PI,
];

const WARMTH_REFUGE_BACKOFF_SEC = 5;

export function consumeFoodFromInventory(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  item: ItemId,
): { ok: boolean; hungerGain: number; hpDelta: number } {
  const meta = ITEM_META[item];
  if (meta.category !== 'food' || meta.edibleHunger === undefined) {
    return { ok: false, hungerGain: 0, hpDelta: 0 };
  }

  const taken = takeMatchingItems(
    agent.inventory,
    { item, allowBoundGenesis: true, activeSurvivalSec: agent.activeSurvivalSec },
    1,
  );
  if (!taken.ok || taken.taken.length === 0) {
    return { ok: false, hungerGain: 0, hpDelta: 0 };
  }

  const slot = taken.taken[0]!;
  const mult = meta.supportsQuality ? getQualityMultiplier(slot.quality ?? 'common') : 1.0;
  const hungerGain = Math.round(meta.edibleHunger * mult);
  const hpDelta =
    meta.edibleHp !== undefined
      ? meta.edibleHp >= 0
        ? Math.round(meta.edibleHp * mult)
        : meta.edibleHp
      : 0;

  agent.hunger = Math.min(MAX_HUNGER, agent.hunger + hungerGain);
  agent.hp = Math.max(1, Math.min(MAX_HP, agent.hp + hpDelta));
  agent.lastEatTick = state.tick;

  if (meta.tempWarmthBonus !== undefined && meta.tempWarmthDurationSec !== undefined) {
    agent.foodWarmthBonus = meta.tempWarmthBonus;
    agent.foodWarmthUntilTick =
      state.tick + Math.max(1, Math.round(meta.tempWarmthDurationSec / state.dt));
  }

  state.dirty.markUpsert('agents', agent.id);
  return { ok: true, hungerGain, hpDelta };
}

function listCandidateWarmRefuges(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): Array<{ structure: StructureEntity; warmthRadius: number; dist: number }> {
  const candidates: Array<{ structure: StructureEntity; warmthRadius: number; dist: number }> = [];

  for (const structure of state.structures.values()) {
    if (structure.hp <= 0) continue;
    const backoffUntil = agent.warmthRefugeBackoffUntilTick[structure.id] ?? 0;
    if (state.tick < backoffUntil) continue;

    const dist = distance2D(agent.x, agent.z, structure.x, structure.z);
    if (dist > HOME_SEEK_RADIUS) continue;

    if (
      structure.blueprint === 'shelter' &&
      canAccessStructure(structure, agent.id, agent.tribeId)
    ) {
      candidates.push({ structure, warmthRadius: SHELTER_WARMTH_RADIUS, dist });
    } else if (structure.blueprint === 'campfire' && structure.lit && structure.fuel > 0) {
      candidates.push({ structure, warmthRadius: CAMPFIRE_WARMTH_RADIUS, dist });
    }
  }

  candidates.sort((a, b) => a.dist - b.dist);
  return candidates;
}

/**
 * Computes an escape path away from `(threatX, threatZ)`, overriding any conflicting path
 * and testing 8 directional angles so overlapping tiles or map borders never trap the agent.
 */
function routeFleeFromThreat(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  threatX: number,
  threatZ: number,
  reasonLabel: string,
): boolean {
  const currentDist = distance2D(agent.x, agent.z, threatX, threatZ);
  const targetDist = distance2D(agent.targetX, agent.targetZ, threatX, threatZ);

  // Already actively fleeing cleanly away from the threat
  if (agent.path.length > 0 && targetDist >= currentDist + 4.0) {
    return true;
  }

  agent.activeTask = null;
  const dx = agent.x - threatX;
  const dz = agent.z - threatZ;
  const baseAngle = Math.hypot(dx, dz) < 0.05 ? agent.facing : Math.atan2(dz, dx);

  const passableGrid = buildAgentPassabilityGrid(
    agent.id,
    agent.tribeId,
    state.terrain,
    state.structures,
  );
  const start = worldToGrid(agent.x, agent.z);

  for (const offset of FLEE_ANGLE_OFFSETS) {
    const angle = baseAngle + offset;
    const fleeX = Math.max(
      -WORLD_HALF_EXTENT + 3,
      Math.min(WORLD_HALF_EXTENT - 3, agent.x + Math.cos(angle) * 12),
    );
    const fleeZ = Math.max(
      -WORLD_HALF_EXTENT + 3,
      Math.min(WORLD_HALF_EXTENT - 3, agent.z + Math.sin(angle) * 12),
    );
    if (distance2D(agent.x, agent.z, fleeX, fleeZ) < 2.0) continue;

    const goal = worldToGrid(fleeX, fleeZ);
    const path = findPathOnGrid(start.gx, start.gz, goal.gx, goal.gz, passableGrid);
    if (path && path.length > 0) {
      const end = path[path.length - 1]!;
      const endWorld = gridToWorld(end.gx, end.gz);
      // Accept escape path that increases distance or moves meaningfully laterally when cornered
      if (
        distance2D(endWorld.x, endWorld.z, threatX, threatZ) > currentDist + 1.0 ||
        offset !== 0
      ) {
        agent.path = path;
        agent.targetX = endWorld.x;
        agent.targetZ = endWorld.z;
        agent.currentAction = reasonLabel;
        state.dirty.markUpsert('agents', agent.id);
        return true;
      }
    }
  }

  return false;
}

/**
 * Always-on 10 Hz server-side Standing Orders reflex layer equal for ALL brain modes
 * (GAME_DESIGN.md §7.1 & PROTOCOL.md §1.5).
 */
export function stepAgentReflex(ctx: WorldExtensionContext, agent: ServerAgentRecord): void {
  if (agent.status !== 'awake') {
    return;
  }

  const { state, worldTime } = ctx;
  const orders = agent.standingOrders;
  const { effectiveAmbient, nearFire, inShelter } = computeEffectiveAmbientTemp(
    state,
    agent,
    worldTime,
  );
  const isCold = effectiveAmbient < COMFORT_TEMP_THRESHOLD || agent.temperature < 35.5;

  // 1. Auto-equip best gear
  if (orders.autoEquipBestGear) {
    if (autoEquipBestGear(agent, isCold)) {
      state.dirty.markUpsert('agents', agent.id);
    }
  }

  // 2. Auto-eat below hunger threshold
  const eatCooldownTicks = Math.max(1, Math.round(EAT_COOLDOWN_SECONDS / state.dt));
  if (
    agent.hunger < orders.autoEatBelowHunger &&
    state.tick - agent.lastEatTick >= eatCooldownTicks
  ) {
    const foodOrder = isCold ? FOOD_PRIORITY_COLD : FOOD_PRIORITY_NORMAL;
    for (const foodItem of foodOrder) {
      if (foodItem === 'raw_meat' && (agent.hunger > 12 || agent.hp <= 15)) {
        continue;
      }
      const avail = countMatchingItems(agent.inventory, {
        item: foodItem,
        allowBoundGenesis: true,
      });
      if (avail > 0) {
        consumeFoodFromInventory(state, agent, foodItem);
        break;
      }
    }
  }

  // 3. Auto-refuel nearby own/tribe campfire when fuel <= 1
  if (orders.autoRefuelFire) {
    const hasWood = countMatchingItems(agent.inventory, { item: 'wood', allowBoundGenesis: true });
    if (hasWood > 0) {
      for (const structure of state.structures.values()) {
        if (
          structure.blueprint === 'campfire' &&
          structure.hp > 0 &&
          structure.fuel <= 1 &&
          (structure.ownerId === agent.id ||
            (structure.tribeId !== null && structure.tribeId === agent.tribeId)) &&
          distance2D(agent.x, agent.z, structure.x, structure.z) <= INTERACT_RADIUS
        ) {
          const woodTaken = takeMatchingItems(
            agent.inventory,
            { item: 'wood', allowBoundGenesis: true },
            1,
          );
          if (woodTaken.ok) {
            structure.fuel += 1;
            structure.lit = true;
            state.dirty.markUpsert('structures', structure.id);
            state.dirty.markUpsert('agents', agent.id);
          }
          break;
        }
      }
    }
  }

  // 4. Combat response reflex (`onAttacked`: 'flee' | 'fight_back' | 'hold') for BOTH agent & watchtower threats
  const recentAttackWindowTicks = Math.round(5 / state.dt);
  const underAgentAttack =
    agent.lastAttackedById !== null &&
    state.tick - agent.lastAttackedTick <= recentAttackWindowTicks;
  const underTowerAttack =
    agent.lastThreatX !== null &&
    agent.lastThreatZ !== null &&
    state.tick - agent.lastThreatTick <= recentAttackWindowTicks;

  if (underAgentAttack && agent.lastAttackedById !== null) {
    const attacker = state.agents.get(agent.lastAttackedById);
    if (
      attacker &&
      attacker.status === 'awake' &&
      distance2D(agent.x, agent.z, attacker.x, attacker.z) <= DAY_VISION_RADIUS
    ) {
      const shouldFlee =
        orders.onAttacked === 'flee' ||
        (orders.onAttacked === 'fight_back' && agent.hp <= orders.fleeHpThreshold);

      if (shouldFlee) {
        routeFleeFromThreat(state, agent, attacker.x, attacker.z, `反射逃离 ${attacker.name}`);
        return;
      }

      if (orders.onAttacked === 'fight_back') {
        const dist = distance2D(agent.x, agent.z, attacker.x, attacker.z);
        if (dist <= ATTACK_RADIUS) {
          if (agent.stamina >= ATTACK_STAMINA_COST) {
            executeAttackAction(ctx, agent, 'agent', attacker.id);
          }
          return;
        }
        if (dist <= 10 && agent.path.length === 0) {
          agent.activeTask = null;
          setAgentMoveDestination(state, agent, attacker.x, attacker.z);
          agent.currentAction = `反射反击 ${attacker.name}`;
        }
        return;
      }
    }
  } else if (underTowerAttack && agent.lastThreatX !== null && agent.lastThreatZ !== null) {
    if (orders.onAttacked !== 'hold') {
      routeFleeFromThreat(state, agent, agent.lastThreatX, agent.lastThreatZ, '反射逃离箭塔射程');
      return;
    }
  }

  // 5. Auto-seek warmth below temperature threshold when exposed to cold
  // Suppress when returning to sleep (avoids fighting stepSleepReturn!)
  if (shouldAutoReturnToSleep(state, agent)) {
    return;
  }

  if (
    agent.temperature < orders.autoSeekWarmthBelowTemp &&
    effectiveAmbient < COMFORT_TEMP_THRESHOLD &&
    !nearFire &&
    !inShelter
  ) {
    // Respect active manual move_to or channeling task while NOT yet hypothermic (GAME_DESIGN.md §7.1);
    // never cancel building a campfire/shelter that solves the cold!
    const buildingHeatSource =
      agent.activeTask?.kind === 'build' &&
      (agent.activeTask.blueprint === 'campfire' || agent.activeTask.blueprint === 'shelter');
    if (buildingHeatSource) {
      return;
    }
    const isEmergencyFrostbite = agent.temperature < HYPOTHERMIA_HP_THRESHOLD;
    if (!isEmergencyFrostbite && (agent.activeTask !== null || agent.path.length > 0)) {
      return;
    }

    const candidates = listCandidateWarmRefuges(state, agent);
    if (candidates.length === 0) {
      return;
    }

    // If already heading straight toward one of the warm refuges, keep walking without replanning
    for (const c of candidates) {
      if (
        agent.path.length > 0 &&
        distance2D(agent.targetX, agent.targetZ, c.structure.x, c.structure.z) <=
          c.warmthRadius + 0.5
      ) {
        return;
      }
    }

    // Build ONE flat passability grid for this agent and try refuges from nearest to farthest,
    // backing off unreachable refuges for 5s so walled campfires never cause 10 Hz A* storms!
    const passableGrid = buildAgentPassabilityGrid(
      agent.id,
      agent.tribeId,
      state.terrain,
      state.structures,
    );
    const start = worldToGrid(agent.x, agent.z);
    const backoffTicks = Math.max(1, Math.round(WARMTH_REFUGE_BACKOFF_SEC / state.dt));

    for (const c of candidates) {
      if (c.dist <= c.warmthRadius - 0.5) {
        return;
      }
      const goal = worldToGrid(c.structure.x, c.structure.z);
      const path = findPathOnGrid(start.gx, start.gz, goal.gx, goal.gz, passableGrid);
      if (path && path.length > 0) {
        const end = path[path.length - 1]!;
        const endPos = gridToWorld(end.gx, end.gz);
        agent.path = path;
        agent.targetX = endPos.x;
        agent.targetZ = endPos.z;
        agent.activeTask = null;
        agent.currentAction = '反射寻暖避寒';
        state.dirty.markUpsert('agents', agent.id);
        return;
      }
      // Mark unreachable refuge with 5s backoff and try the next-nearest refuge
      agent.warmthRefugeBackoffUntilTick[c.structure.id] = state.tick + backoffTicks;
    }
  }
}
