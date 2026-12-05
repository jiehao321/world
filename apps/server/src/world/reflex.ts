import {
  ATTACK_RADIUS,
  ATTACK_STAMINA_COST,
  CAMPFIRE_WARMTH_RADIUS,
  COMFORT_TEMP_THRESHOLD,
  DAY_VISION_RADIUS,
  EAT_COOLDOWN_SECONDS,
  HOME_SEEK_RADIUS,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_HP,
  MAX_HUNGER,
  SHELTER_WARMTH_RADIUS,
  WORLD_HALF_EXTENT,
  canAccessStructure,
  distance2D,
  getQualityMultiplier,
  type ItemId,
  type StructureEntity,
} from '@world/shared';
import { executeAttackAction } from './combat.js';
import { autoEquipBestGear, countMatchingItems, takeMatchingItems } from './inventory.js';
import { computeEffectiveAmbientTemp, setAgentMoveDestination } from './survival.js';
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

function findNearestWarmRefuge(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): { structure: StructureEntity; warmthRadius: number } | null {
  let best: { structure: StructureEntity; warmthRadius: number } | null = null;
  let bestDist = Infinity;

  for (const structure of state.structures.values()) {
    if (structure.hp <= 0) continue;
    const dist = distance2D(agent.x, agent.z, structure.x, structure.z);
    if (dist > HOME_SEEK_RADIUS) continue;

    if (
      structure.blueprint === 'shelter' &&
      canAccessStructure(structure, agent.id, agent.tribeId)
    ) {
      if (dist < bestDist) {
        bestDist = dist;
        best = { structure, warmthRadius: SHELTER_WARMTH_RADIUS };
      }
    } else if (structure.blueprint === 'campfire' && structure.lit && structure.fuel > 0) {
      if (dist < bestDist) {
        bestDist = dist;
        best = { structure, warmthRadius: CAMPFIRE_WARMTH_RADIUS };
      }
    }
  }

  return best;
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

  // 4. Combat response reflex (`onAttacked`: 'flee' | 'fight_back' | 'hold')
  const recentAttackWindowTicks = Math.round(5 / state.dt);
  const underRecentAttack =
    agent.lastAttackedById !== null &&
    state.tick - agent.lastAttackedTick <= recentAttackWindowTicks;

  if (underRecentAttack && agent.lastAttackedById !== null) {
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
        agent.activeTask = null;
        if (agent.path.length === 0) {
          const dx = agent.x - attacker.x;
          const dz = agent.z - attacker.z;
          const len = Math.hypot(dx, dz) || 1;
          const fleeX = Math.max(
            -WORLD_HALF_EXTENT + 4,
            Math.min(WORLD_HALF_EXTENT - 4, agent.x + (dx / len) * 10),
          );
          const fleeZ = Math.max(
            -WORLD_HALF_EXTENT + 4,
            Math.min(WORLD_HALF_EXTENT - 4, agent.z + (dz / len) * 10),
          );
          setAgentMoveDestination(state, agent, fleeX, fleeZ);
          agent.currentAction = `反射逃离 ${attacker.name}`;
        }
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
  }

  // 5. Auto-seek warmth below temperature threshold when exposed to cold
  if (
    agent.temperature < orders.autoSeekWarmthBelowTemp &&
    effectiveAmbient < COMFORT_TEMP_THRESHOLD &&
    !nearFire &&
    !inShelter
  ) {
    const refuge = findNearestWarmRefuge(state, agent);
    if (refuge) {
      const dist = distance2D(agent.x, agent.z, refuge.structure.x, refuge.structure.z);
      if (
        dist > refuge.warmthRadius - 0.5 &&
        (agent.path.length === 0 ||
          distance2D(agent.targetX, agent.targetZ, refuge.structure.x, refuge.structure.z) > 2.5)
      ) {
        if (setAgentMoveDestination(state, agent, refuge.structure.x, refuge.structure.z)) {
          agent.activeTask = null;
          agent.currentAction = '反射寻暖避寒';
        }
      }
    }
  }
}
