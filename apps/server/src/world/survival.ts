import {
  AFFINITY_KILL_DELTA,
  AFK_AUTO_SLEEP_SECONDS,
  BLIZZARD_CHANCE,
  BLIZZARD_DURATION_SECONDS,
  BLIZZARD_MIN_DAY,
  BLIZZARD_VISION_RADIUS,
  CAMPFIRE_FUEL_BURN_SECONDS,
  CAMPFIRE_WARMTH_BONUS,
  CAMPFIRE_WARMTH_RADIUS,
  COMFORT_TEMP_THRESHOLD,
  COOLING_RATE_AWAKE_PER_DEG_SEC,
  COOLING_RATE_SLEEP_PER_DEG_SEC,
  DAY_DURATION_SECONDS,
  DAY_PHASE_BOUNDARY_HOURS,
  DAY_VISION_RADIUS,
  DEATH_DROP_RATIO,
  ERROR_CODES,
  FARMING_BONUS_SKILL_LEVEL,
  FARM_PLOT_GROW_SECONDS,
  FARM_PLOT_MAX_WHEAT,
  FROSTBITE_HP_AWAKE_PER_DEG_SEC,
  FROSTBITE_HP_SLEEP_PER_DEG_SEC,
  HEAL_HP_PER_SEC,
  HEAL_MIN_BODY_TEMP,
  HEAL_MIN_HUNGER,
  HIGHLAND_TEMP_MODIFIER,
  HOME_SEEK_RADIUS,
  HOURS_PER_DAY,
  HUNGER_DECAY_AWAKE_PER_SEC,
  HUNGER_DECAY_SLEEP_PER_SEC,
  HUNGER_SLEEP_FLOOR,
  HYPOTHERMIA_HP_THRESHOLD,
  ITEM_META,
  MIN_BODY_TEMP,
  NIGHT_CAMPFIRE_VISION_RADIUS,
  NIGHT_VISION_RADIUS,
  NORMAL_BODY_TEMP,
  RESPAWN_COOLDOWN_SECONDS,
  RESPAWN_GRACE_MIN_TEMP,
  RESPAWN_HP,
  RESPAWN_HUNGER,
  RESPAWN_STAMINA,
  RESPAWN_TEMP,
  RESPAWN_WARMTH_GRACE_SECONDS,
  RESOURCE_REGEN_CONFIG,
  SECONDS_PER_GAME_HOUR,
  SHELTER_WARMTH_BONUS,
  SHELTER_WARMTH_RADIUS,
  STAMINA_MOVE_COST_PER_SEC,
  STAMINA_REGEN_IDLE_PER_SEC,
  STAMINA_REGEN_WARM_PER_SEC,
  STARVATION_HP_PER_SEC,
  WARMING_RATE_PER_SEC,
  WEATHER_DEFAULT_DURATION_SECONDS,
  CITY_BUILDINGS,
  findCityPoiAtWorldCoords,
  getCityBuildingById,
  makeDynamicBuildingId,
  parseDynamicStructureId,
  canAccessStructure,
  computeBaseAmbientTemp,
  distance2D,
  gridToWorld,
  worldToGrid,
  type DayPhase,
  type InventorySlot,
  type StructureEntity,
  type WeatherType,
  type WorldTimeState,
} from '@world/shared';
import {
  addSlotToInventory,
  cloneSlot,
  countMatchingItems,
  getEquippedArmorColdResistance,
  isSlotBoundGenesis,
  syncEquippedPointers,
  unbindExpiredGenesisCoins,
  wearEquippedGear,
} from './inventory.js';
import { findAgentPath, isTilePassableForAgent } from './pathfinding.js';
import { applyMindImpulse, stepAgentMind } from './psychology.js';
import { findSafeSpawn } from './terrain.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

/** Day 1 begins at 08:00 so newly spawned citizens enter daytime first. */
export const WORLD_START_HOUR = 8.0;

export function getDayPhase(hour: number): DayPhase {
  if (hour >= DAY_PHASE_BOUNDARY_HOURS.dawnStart && hour < DAY_PHASE_BOUNDARY_HOURS.dayStart) {
    return 'dawn';
  }
  if (hour >= DAY_PHASE_BOUNDARY_HOURS.dayStart && hour < DAY_PHASE_BOUNDARY_HOURS.duskStart) {
    return 'day';
  }
  if (hour >= DAY_PHASE_BOUNDARY_HOURS.duskStart && hour < DAY_PHASE_BOUNDARY_HOURS.nightStart) {
    return 'dusk';
  }
  return 'night';
}

export function computeWorldTime(tick: number, dt: number, weather: WeatherType): WorldTimeState {
  const elapsedSec = tick * dt;
  const totalSec = WORLD_START_HOUR * SECONDS_PER_GAME_HOUR + elapsedSec;
  const day = Math.floor(totalSec / DAY_DURATION_SECONDS) + 1;
  const daySec = ((totalSec % DAY_DURATION_SECONDS) + DAY_DURATION_SECONDS) % DAY_DURATION_SECONDS;
  const hour = Number(((daySec / DAY_DURATION_SECONDS) * HOURS_PER_DAY).toFixed(3));
  const phase = getDayPhase(hour);
  const ambientTemp = computeBaseAmbientTemp(phase, weather);
  return { tick, day, hour, phase, weather, ambientTemp };
}

export function isInCombat(agent: ServerAgentRecord, tick: number): boolean {
  return tick < agent.inCombatUntilTick;
}

export function isAggressor(agent: ServerAgentRecord, tick: number): boolean {
  return tick < agent.aggressorUntilTick;
}

export function isNearLitCampfire(state: WorldRuntimeState, x: number, z: number): boolean {
  for (const structure of state.structures.values()) {
    if (
      structure.blueprint === 'campfire' &&
      structure.hp > 0 &&
      structure.lit &&
      structure.fuel > 0 &&
      distance2D(x, z, structure.x, structure.z) <= CAMPFIRE_WARMTH_RADIUS
    ) {
      return true;
    }
  }
  return false;
}

/** Shared vision radius computation (blizzard 10 / night 11 or 15 near campfire / day 18). */
export function computeAgentVisionRadius(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  worldTime: WorldTimeState,
): number {
  if (worldTime.weather === 'blizzard') {
    return BLIZZARD_VISION_RADIUS;
  }
  if (worldTime.phase === 'night') {
    return isNearLitCampfire(state, agent.x, agent.z)
      ? NIGHT_CAMPFIRE_VISION_RADIUS
      : NIGHT_VISION_RADIUS;
  }
  return DAY_VISION_RADIUS;
}

export function findAccessibleShelterAt(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): StructureEntity | null {
  for (const structure of state.structures.values()) {
    if (
      structure.blueprint === 'shelter' &&
      structure.hp > 0 &&
      distance2D(agent.x, agent.z, structure.x, structure.z) <= SHELTER_WARMTH_RADIUS &&
      canAccessStructure(structure, agent.id, agent.tribeId)
    ) {
      return structure;
    }
  }
  return null;
}

export function computeEffectiveAmbientTemp(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  worldTime: WorldTimeState,
): { effectiveAmbient: number; nearFire: boolean; inShelter: boolean } {
  const { gx, gz } = worldToGrid(agent.x, agent.z);
  const biome = state.terrain.getBiome(gx, gz);
  const nearFire = isNearLitCampfire(state, agent.x, agent.z);
  const inShelter = findAccessibleShelterAt(state, agent) !== null;

  let effectiveAmbient = worldTime.ambientTemp;
  if (biome === 'highland') {
    effectiveAmbient += HIGHLAND_TEMP_MODIFIER;
  }
  if (nearFire) {
    effectiveAmbient += CAMPFIRE_WARMTH_BONUS;
  }
  if (inShelter) {
    effectiveAmbient += SHELTER_WARMTH_BONUS;
  }
  if (state.config.urbanMode) {
    const poi = findCityPoiAtWorldCoords(agent.x, agent.z);
    const poiWarmth = poi && poi.urbanWarmthBonus > 0 ? poi.urbanWarmthBonus : 0;
    const bSpec = agent.insideBuildingId ? getCityBuildingById(agent.insideBuildingId) : undefined;
    const dynWarmth =
      agent.insideBuildingId && parseDynamicStructureId(agent.insideBuildingId)
        ? SHELTER_WARMTH_BONUS
        : 0;
    // Modern roofed buildings in Star City have central HVAC heating (+34°C bonus -> >= +20°C indoors even in -14°C blizzard)
    const bldWarmth = bSpec
      ? Math.max(SHELTER_WARMTH_BONUS + 6, bSpec.interior.warmthBonus)
      : dynWarmth;
    effectiveAmbient += Math.max(poiWarmth, bldWarmth);
  }
  effectiveAmbient += getEquippedArmorColdResistance(agent);
  if (state.tick < agent.foodWarmthUntilTick) {
    effectiveAmbient += agent.foodWarmthBonus;
  }

  return { effectiveAmbient, nearFire, inShelter };
}

export function stepWeather(ctx: WorldExtensionContext): void {
  const { state, worldTime } = ctx;
  if (state.tick < state.weatherUntilTick) {
    return;
  }

  const prevWeather = state.weather;
  let nextWeather: WeatherType = 'clear';
  let durationSec = WEATHER_DEFAULT_DURATION_SECONDS;

  if (worldTime.day >= BLIZZARD_MIN_DAY && state.rng.chance(BLIZZARD_CHANCE)) {
    nextWeather = 'blizzard';
    durationSec = BLIZZARD_DURATION_SECONDS;
    state.blizzardOccurredOnDay = worldTime.day;
  } else {
    const roll = state.rng.next();
    if (roll < 0.5) {
      nextWeather = 'clear';
    } else if (roll < 0.8) {
      nextWeather = 'cloudy';
    } else {
      nextWeather = 'rain';
    }
  }

  state.weather = nextWeather;
  state.weatherUntilTick = state.tick + Math.max(1, Math.round(durationSec / state.dt));
  state.dirty.markMeta();

  if (nextWeather === 'blizzard' && prevWeather !== 'blizzard') {
    ctx.addChronicle({
      category: 'weather',
      title: '寒潮暴雪突袭星城',
      detail: `第 ${worldTime.day} 天，强寒潮暴雪席卷像素星城，气温骤降至 -14°C，社区生态菜园暂停生长。`,
      actorIds: [],
    });
    for (const agent of state.agents.values()) {
      if (agent.status === 'awake') {
        ctx.pushEvent(
          agent,
          {
            kind: 'system',
            message:
              '寒潮暴雪突袭星城，气温降至 -14°C，请立刻前往街头暖炉餐车、都市公寓或穿戴防寒大衣。',
          },
          { urgent: false },
        );
      }
    }
  }
}

export function stepResourceRegen(state: WorldRuntimeState): void {
  const dt = state.dt;
  for (const node of state.resources.values()) {
    if (node.amount >= node.maxAmount) {
      node.regenSec = 0;
      continue;
    }
    const cfg = RESOURCE_REGEN_CONFIG[node.kind];
    if (cfg.pausesInBlizzard && state.weather === 'blizzard') {
      continue;
    }
    const interval = node.amount === 0 ? cfg.depletedRegenSeconds : cfg.baseRegenSeconds;
    node.regenSec += dt;
    if (node.regenSec >= interval) {
      node.regenSec -= interval;
      node.amount = Math.min(node.maxAmount, node.amount + 1);
      state.dirty.markUpsert('resources', node.id);
    }
  }
}

export function stepStructureTimers(state: WorldRuntimeState): void {
  const dt = state.dt;
  for (const structure of state.structures.values()) {
    if (structure.hp <= 0) continue;
    let extra = state.structureExtra.get(structure.id);
    if (!extra) {
      extra = { campfireBurnSec: 0, farmGrowSec: 0, lastTowerFireTick: -1000 };
      state.structureExtra.set(structure.id, extra);
    }

    if (structure.blueprint === 'campfire' && structure.lit && structure.fuel > 0) {
      extra.campfireBurnSec += dt;
      if (extra.campfireBurnSec >= CAMPFIRE_FUEL_BURN_SECONDS) {
        extra.campfireBurnSec -= CAMPFIRE_FUEL_BURN_SECONDS;
        structure.fuel = Math.max(0, structure.fuel - 1);
        if (structure.fuel <= 0) {
          structure.lit = false;
        }
        state.dirty.markUpsert('structures', structure.id);
      }
    } else if (structure.blueprint === 'farm_plot' && state.weather !== 'blizzard') {
      const currentWheat = countMatchingItems(structure.inventory, {
        item: 'wheat',
        allowBoundGenesis: true,
      });
      if (currentWheat < FARM_PLOT_MAX_WHEAT) {
        extra.farmGrowSec += dt;
        if (extra.farmGrowSec >= FARM_PLOT_GROW_SECONDS) {
          extra.farmGrowSec -= FARM_PLOT_GROW_SECONDS;
          const owner = state.agents.get(structure.ownerId);
          const bonus =
            owner &&
            owner.skills.farming.level >= FARMING_BONUS_SKILL_LEVEL &&
            state.rng.chance(0.25)
              ? 1
              : 0;
          const addQty = Math.min(FARM_PLOT_MAX_WHEAT - currentWheat, 1 + bonus);
          if (addQty > 0) {
            addSlotToInventory(structure.inventory, { item: 'wheat', qty: addQty }, state.idGen);
            state.dirty.markUpsert('structures', structure.id);
          }
        }
      }
    }
  }
}

export function setAgentMoveDestination(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  destX: number,
  destZ: number,
): boolean {
  const urbanMode = state.config.urbanMode;
  const start = worldToGrid(agent.x, agent.z);
  const goal = worldToGrid(destX, destZ);
  const path = findAgentPath(
    start.gx,
    start.gz,
    goal.gx,
    goal.gz,
    agent.id,
    agent.tribeId,
    state.terrain,
    state.structureByTile,
    state.structures,
    { urbanMode },
  );
  if (path === null) {
    return false;
  }

  agent.path = path;
  if (path.length === 0) {
    const clampedX = Math.max(-63, Math.min(63, destX));
    const clampedZ = Math.max(-63, Math.min(63, destZ));
    const check = worldToGrid(clampedX, clampedZ);
    if (
      isTilePassableForAgent(
        check.gx,
        check.gz,
        agent.id,
        agent.tribeId,
        state.terrain,
        state.structureByTile,
        state.structures,
        urbanMode,
      )
    ) {
      agent.targetX = clampedX;
      agent.targetZ = clampedZ;
    } else {
      agent.targetX = agent.x;
      agent.targetZ = agent.z;
    }
  } else {
    const finalNode = path[path.length - 1]!;
    const finalPos = gridToWorld(finalNode.gx, finalNode.gz);
    agent.targetX = finalPos.x;
    agent.targetZ = finalPos.z;
  }
  state.dirty.markUpsert('agents', agent.id);
  return true;
}

export function stopAgentMovement(agent: ServerAgentRecord): void {
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
}

export function stepAgentMovement(state: WorldRuntimeState, agent: ServerAgentRecord): boolean {
  if (agent.status !== 'awake') {
    return false;
  }

  let waypointX = agent.targetX;
  let waypointZ = agent.targetZ;

  const urbanMode = state.config.urbanMode;
  if (agent.path.length > 0) {
    const nextNode = agent.path[0]!;
    if (
      !isTilePassableForAgent(
        nextNode.gx,
        nextNode.gz,
        agent.id,
        agent.tribeId,
        state.terrain,
        state.structureByTile,
        state.structures,
        urbanMode,
      )
    ) {
      // Dynamic obstacle appeared (e.g. wall built or gate locked): attempt repath.
      const repathed = setAgentMoveDestination(state, agent, agent.targetX, agent.targetZ);
      if (!repathed || agent.path.length === 0) {
        stopAgentMovement(agent);
        return false;
      }
    }
    const activeNode = agent.path[0]!;
    const wp = gridToWorld(activeNode.gx, activeNode.gz);
    waypointX = wp.x;
    waypointZ = wp.z;
  }

  const dx = waypointX - agent.x;
  const dz = waypointZ - agent.z;
  const dist = Math.hypot(dx, dz);

  if (dist < 0.05) {
    if (agent.path.length > 0) {
      agent.path.shift();
      if (agent.path.length === 0) {
        agent.x = waypointX;
        agent.z = waypointZ;
        agent.targetX = agent.x;
        agent.targetZ = agent.z;
      }
    }
    return false;
  }

  // Verify the destination tile of this movement step is passable
  const speedScale = agent.stamina <= 0 ? 0.5 : 1.0;
  const stepDist = Math.min(dist, agent.moveSpeed * speedScale * state.dt);
  const nextX = agent.x + (dx / dist) * stepDist;
  const nextZ = agent.z + (dz / dist) * stepDist;
  const curGrid = worldToGrid(agent.x, agent.z);
  const currentTilePassable = isTilePassableForAgent(
    curGrid.gx,
    curGrid.gz,
    agent.id,
    agent.tribeId,
    state.terrain,
    state.structureByTile,
    state.structures,
    urbanMode,
  );
  const nextGrid = worldToGrid(nextX, nextZ);

  if (
    !isTilePassableForAgent(
      nextGrid.gx,
      nextGrid.gz,
      agent.id,
      agent.tribeId,
      state.terrain,
      state.structureByTile,
      state.structures,
      urbanMode,
    )
  ) {
    const wpGrid = worldToGrid(waypointX, waypointZ);
    const escapingBlockedStart =
      !currentTilePassable &&
      isTilePassableForAgent(
        wpGrid.gx,
        wpGrid.gz,
        agent.id,
        agent.tribeId,
        state.terrain,
        state.structureByTile,
        state.structures,
        urbanMode,
      );
    if (!escapingBlockedStart) {
      const repathed = setAgentMoveDestination(state, agent, agent.targetX, agent.targetZ);
      if (!repathed) {
        stopAgentMovement(agent);
      }
      return false;
    }
  }

  agent.x = nextX;
  agent.z = nextZ;
  agent.facing = Math.atan2(dx, dz);
  agent.stamina = Math.max(0, agent.stamina - STAMINA_MOVE_COST_PER_SEC * state.dt);

  if (agent.path.length > 0 && distance2D(agent.x, agent.z, waypointX, waypointZ) < 0.12) {
    agent.path.shift();
    if (agent.path.length === 0) {
      agent.targetX = agent.x;
      agent.targetZ = agent.z;
    }
  }

  state.dirty.markUpsert('agents', agent.id);
  return true;
}

/**
 * Finds the best return-to-sleep warm shelter/campfire within `HOME_SEEK_RADIUS`:
 * 1. Explicit `sleepStructureId` if accessible & in range
 * 2. Nearest accessible `shelter`
 * 3. Fallback: nearest accessible lit `campfire`
 */
export function findSleepHomeTarget(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): { structure: StructureEntity; warmthRadius: number } | null {
  if (agent.sleepStructureId !== null) {
    const requested = state.structures.get(agent.sleepStructureId);
    if (
      requested &&
      requested.hp > 0 &&
      distance2D(agent.x, agent.z, requested.x, requested.z) <= HOME_SEEK_RADIUS &&
      canAccessStructure(requested, agent.id, agent.tribeId)
    ) {
      if (requested.blueprint === 'shelter') {
        return { structure: requested, warmthRadius: SHELTER_WARMTH_RADIUS };
      }
      if (requested.blueprint === 'campfire' && requested.lit && requested.fuel > 0) {
        return { structure: requested, warmthRadius: CAMPFIRE_WARMTH_RADIUS };
      }
    }
  }

  let bestShelter: StructureEntity | null = null;
  let bestShelterDist = Infinity;
  let bestCampfire: StructureEntity | null = null;
  let bestCampfireDist = Infinity;

  for (const structure of state.structures.values()) {
    if (structure.hp <= 0) continue;
    const dist = distance2D(agent.x, agent.z, structure.x, structure.z);
    if (dist > HOME_SEEK_RADIUS) continue;

    if (
      structure.blueprint === 'shelter' &&
      (structure.ownerId === agent.id ||
        (structure.tribeId !== null && structure.tribeId === agent.tribeId)) &&
      canAccessStructure(structure, agent.id, agent.tribeId)
    ) {
      if (dist < bestShelterDist) {
        bestShelterDist = dist;
        bestShelter = structure;
      }
    } else if (
      structure.blueprint === 'campfire' &&
      structure.lit &&
      structure.fuel > 0 &&
      (structure.ownerId === agent.id ||
        (structure.tribeId !== null && structure.tribeId === agent.tribeId))
    ) {
      if (dist < bestCampfireDist) {
        bestCampfireDist = dist;
        bestCampfire = structure;
      }
    }
  }

  if (bestShelter) {
    return { structure: bestShelter, warmthRadius: SHELTER_WARMTH_RADIUS };
  }
  if (bestCampfire) {
    return { structure: bestCampfire, warmthRadius: CAMPFIRE_WARMTH_RADIUS };
  }
  return null;
}

export function shouldAutoReturnToSleep(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): boolean {
  if (agent.status !== 'awake') return false;
  if (isInCombat(agent, state.tick)) return false;

  if (agent.manualSleepRequested || agent.autoWakeAtTick !== null) {
    return true;
  }
  if (agent.brainMode === 'external') {
    if (!agent.connected) {
      return true;
    }
    const afkTicks = Math.round(AFK_AUTO_SLEEP_SECONDS / state.dt);
    if (state.tick - agent.lastManualActionTick >= afkTicks) {
      return true;
    }
  }
  return false;
}

export function stepSleepReturn(state: WorldRuntimeState, agent: ServerAgentRecord): void {
  if (!shouldAutoReturnToSleep(state, agent)) {
    return;
  }

  const isAfkTriggered =
    !agent.manualSleepRequested &&
    agent.autoWakeAtTick === null &&
    agent.brainMode === 'external' &&
    agent.connected &&
    state.tick - agent.lastManualActionTick >= Math.round(AFK_AUTO_SLEEP_SECONDS / state.dt);

  // Urban leased apartment / hotel routing: walk home indoors before sleeping!
  if (state.config.urbanMode && agent.homeBuildingId) {
    const homeSpec = getCityBuildingById(agent.homeBuildingId);
    if (homeSpec) {
      const curGrid = worldToGrid(agent.x, agent.z);
      const doorDist = Math.hypot(
        curGrid.gx - homeSpec.doorTile.gx,
        curGrid.gz - homeSpec.doorTile.gz,
      );
      if (agent.insideBuildingId !== homeSpec.id && doorDist > 1.65) {
        const doorWorld = gridToWorld(homeSpec.doorTile.gx, homeSpec.doorTile.gz);
        const headingHome =
          agent.path.length > 0 &&
          distance2D(agent.targetX, agent.targetZ, doorWorld.x, doorWorld.z) <= 2.2;
        if (headingHome) {
          agent.activeTask = null;
          return;
        }
        if (setAgentMoveDestination(state, agent, doorWorld.x, doorWorld.z)) {
          agent.activeTask = null;
          agent.currentAction = `回家前往${homeSpec.name}休息`;
          state.dirty.markUpsert('agents', agent.id);
          return;
        }
      }
      stopAgentMovement(agent);
      agent.insideBuildingId = homeSpec.id;
      agent.status = 'sleeping';
      if (isAfkTriggered) {
        agent.wasAfkSleeping = true;
      }
      agent.activeTask = null;
      agent.currentAction = `在${homeSpec.name}安睡休息`;
      state.dirty.markUpsert('agents', agent.id);
      return;
    }
  }

  const target = findSleepHomeTarget(state, agent);
  if (target) {
    const dist = distance2D(agent.x, agent.z, target.structure.x, target.structure.z);
    if (dist > target.warmthRadius - 0.4) {
      // Only keep existing path if it actually heads toward our sleep target!
      const headingToTarget =
        agent.path.length > 0 &&
        distance2D(agent.targetX, agent.targetZ, target.structure.x, target.structure.z) <=
          target.warmthRadius + 0.5;
      if (headingToTarget) {
        agent.activeTask = null;
        return;
      }
      const routed = setAgentMoveDestination(state, agent, target.structure.x, target.structure.z);
      if (routed && agent.path.length > 0) {
        agent.activeTask = null;
        agent.currentAction =
          target.structure.blueprint === 'shelter' ? '返回都市公寓休息' : '前往街头暖炉旁休整';
        return;
      }
    }
  }

  // Arrived at shelter/campfire or no warm refuge reachable -> enter sleeping state
  agent.status = 'sleeping';
  if (isAfkTriggered) {
    agent.wasAfkSleeping = true;
  }
  agent.activeTask = null;
  stopAgentMovement(agent);
  agent.currentAction = '休眠中';
  state.dirty.markUpsert('agents', agent.id);
}

/**
 * Resolves agent death (GAME_DESIGN.md §8.1 & §8.2):
 * - Drops 70% of unbound inventory items/coins (NEVER drops bound GENESIS coins)
 * - Logs trauma memory, grudge affinity (-60), and permanent chronicle
 * - Transitions offline or sleeping/manualSleep agents into `soul` state to prevent infinite death loops
 */
export function handleAgentDeath(
  ctx: WorldExtensionContext,
  victim: ServerAgentRecord,
  killer: ServerAgentRecord | null,
  causeLabel: string,
): void {
  const { state, worldTime } = ctx;
  if (victim.status === 'dead' || victim.status === 'soul') {
    return;
  }

  const wasSleeping = victim.status === 'sleeping';
  victim.hp = 0;
  victim.deaths += 1;
  victim.activeTask = null;
  victim.inCombatUntilTick = 0;
  stopAgentMovement(victim);

  // Drop 70% of unbound inventory while preserving exact coin conservation
  const droppedItems: InventorySlot[] = [];
  for (let i = victim.inventory.length - 1; i >= 0; i -= 1) {
    const slot = victim.inventory[i];
    if (!slot || slot.qty <= 0) continue;

    // Bound GENESIS coins are strictly excluded from death drops
    if (isSlotBoundGenesis(slot, victim.activeSurvivalSec)) {
      continue;
    }

    const meta = ITEM_META[slot.item];
    let dropQty = 0;
    if (!meta.stackable || slot.qty === 1) {
      dropQty = state.rng.chance(DEATH_DROP_RATIO) ? 1 : 0;
    } else {
      dropQty = Math.floor(slot.qty * DEATH_DROP_RATIO);
    }

    if (dropQty > 0) {
      const dropped = cloneSlot(slot);
      dropped.qty = dropQty;
      droppedItems.push(dropped);
      slot.qty -= dropQty;
      if (slot.qty <= 0) {
        victim.inventory.splice(i, 1);
      }
    }
  }

  syncEquippedPointers(victim);

  if (droppedItems.length > 0) {
    ctx.spawnLootBag(victim.x, victim.z, victim.name, droppedItems);
  }

  if (killer && killer.id !== victim.id) {
    killer.kills += 1;
    state.dirty.markUpsert('agents', killer.id);
    ctx.adjustRelationship(
      victim,
      killer.id,
      killer.name,
      AFFINITY_KILL_DELTA,
      `第 ${worldTime.day} 天惨遭 ${killer.name} 杀害`,
    );
    ctx.addMemory(victim, {
      kind: 'trauma',
      importance: 10,
      summary: `第 ${worldTime.day} 天被 ${killer.name} 杀害并损失了随身物资。`,
      relatedAgentId: killer.id,
    });
    ctx.addChronicle({
      category: 'death',
      title: `${victim.name} 死于 ${killer.name} 之手`,
      detail: `第 ${worldTime.day} 天，${victim.name} 在星城街头冲突中被 ${killer.name} 击倒。`,
      actorIds: [victim.id, killer.id],
      x: victim.x,
      z: victim.z,
    });
  } else {
    ctx.addMemory(victim, {
      kind: 'trauma',
      importance: 9,
      summary: `第 ${worldTime.day} 天因${causeLabel}倒在星城街头。`,
    });
    ctx.addChronicle({
      category: 'death',
      title: `${victim.name} 因${causeLabel}倒下`,
      detail: `第 ${worldTime.day} 天，${victim.name} 因${causeLabel}倒在了星城街区。`,
      actorIds: [victim.id],
      x: victim.x,
      z: victim.z,
    });
  }

  // Hardcore offline/sleeping/AFK death -> `soul` state for external brains or manual owner sleep.
  // Autonomous hosted city citizens (`urbanMode && brainMode !== 'external'`) receive Star City Ambulance
  // emergency recovery (`dead` -> Hospital) instead of permanent disembodied `soul` stasis unless manually slept.
  const isAutonomousUrbanCitizen =
    state.config.urbanMode && victim.brainMode !== 'external' && !victim.manualSleepRequested;
  const enterSoul = isAutonomousUrbanCitizen
    ? false
    : !victim.connected || victim.manualSleepRequested || wasSleeping || victim.wasAfkSleeping;
  victim.wasAfkSleeping = false;
  if (enterSoul) {
    victim.status = 'soul';
    victim.respawnAtTick = 0;
    victim.currentAction = '魂魄飘荡（等待唤醒或重连）';
  } else {
    victim.status = 'dead';
    victim.respawnAtTick =
      state.tick + Math.max(1, Math.round(RESPAWN_COOLDOWN_SECONDS / state.dt));
    victim.currentAction = state.config.urbanMode ? '星城急救转运中' : '等待重生';
  }

  ctx.pushEvent(
    victim,
    {
      kind: 'death',
      actorId: killer?.id,
      actorName: killer?.name,
      message: enterSoul
        ? `你因${causeLabel}死亡并进入魂魄态，需重连或由主人唤醒后开始重生。`
        : `你因${causeLabel}死亡，将在 ${RESPAWN_COOLDOWN_SECONDS} 秒后重生。`,
    },
    { urgent: false },
  );

  state.dirty.markUpsert('agents', victim.id);
}

/**
 * Triggers revival countdown for an agent in `soul` state when external brain reconnects
 * or owner explicitly wakes them (`sleep: false`).
 */
export function awakenSoulAgent(state: WorldRuntimeState, agent: ServerAgentRecord): boolean {
  if (agent.status !== 'soul') {
    return false;
  }
  agent.manualSleepRequested = false;
  agent.status = 'dead';
  agent.respawnAtTick = state.tick + Math.max(1, Math.round(RESPAWN_COOLDOWN_SECONDS / state.dt));
  agent.currentAction = '魂魄归位，等待重生';
  state.dirty.markUpsert('agents', agent.id);
  return true;
}

export function syncAgentIndoorPresence(state: WorldRuntimeState, agent: ServerAgentRecord): void {
  if (!state.config.urbanMode) {
    agent.insideBuildingId = null;
    return;
  }
  if (agent.status === 'dead' || agent.status === 'soul' || isInCombat(agent, state.tick)) {
    agent.insideBuildingId = null;
    return;
  }

  const { gx, gz } = worldToGrid(agent.x, agent.z);
  if (agent.path.length > 0) {
    if (agent.insideBuildingId) {
      const curB = getCityBuildingById(agent.insideBuildingId);
      if (curB) {
        if (Math.hypot(gx - curB.doorTile.gx, gz - curB.doorTile.gz) > 1.8) {
          agent.insideBuildingId = null;
        }
      } else {
        const dynId = parseDynamicStructureId(agent.insideBuildingId);
        const st = dynId ? state.structures.get(dynId) : undefined;
        if (!st || Math.hypot(gx - st.gx, gz - st.gz) > 2.2) {
          agent.insideBuildingId = null;
        }
      }
    }
    return;
  }

  // Agent is stationary (`path.length === 0`): check if they arrived at a building doorstep!
  let bestId: string | null = null;
  let bestDist = 1.65;
  for (const b of CITY_BUILDINGS) {
    const d = Math.hypot(gx - b.doorTile.gx, gz - b.doorTile.gz);
    if (d <= bestDist) {
      bestDist = d;
      bestId = b.id;
    }
  }

  if (!bestId) {
    // Only enclosed roofed buildings count as indoor spaces (never outdoor campfires, signs, steles, stones, or farm plots!)
    const enclosedBlueprints = new Set([
      'shelter',
      'shop_stall',
      'workbench',
      'storage',
      'market_hall',
      'mint',
      'bank',
      'treasury',
      'watchtower',
    ]);
    let bestStructDist = 1.65;
    for (const s of state.structures.values()) {
      if (s.hp <= 0 || !enclosedBlueprints.has(s.blueprint)) continue;
      const d = Math.hypot(gx - s.gx, gz - s.gz);
      if (d <= bestStructDist) {
        bestStructDist = d;
        bestId = makeDynamicBuildingId(s.id);
      }
    }
  }

  agent.insideBuildingId = bestId;
}

export function stepAgentPhysiology(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  isMoving: boolean,
): void {
  const { state, worldTime } = ctx;
  const dt = state.dt;

  // Soul agents are completely disembodied (zero metabolism, zero freeze loops)
  if (agent.status === 'soul') {
    return;
  }

  // Handle dead respawn countdown
  if (agent.status === 'dead') {
    agent.insideBuildingId = null;
    if (state.tick >= agent.respawnAtTick) {
      // If external brain disconnected or owner enabled sleep while waiting to respawn, enter soul!
      const isAutonomousUrban =
        state.config.urbanMode && agent.brainMode !== 'external' && !agent.manualSleepRequested;
      if (!isAutonomousUrban && (!agent.connected || agent.manualSleepRequested)) {
        agent.status = 'soul';
        agent.respawnAtTick = 0;
        agent.currentAction = '魂魄飘荡（等待唤醒或重连）';
        state.dirty.markUpsert('agents', agent.id);
        return;
      }

      const hospital = state.config.urbanMode ? getCityBuildingById('mp_hospital') : undefined;
      if (hospital) {
        const hospPos = gridToWorld(hospital.doorTile.gx, hospital.doorTile.gz);
        agent.x = hospPos.x;
        agent.z = hospPos.z;
        agent.targetX = hospPos.x;
        agent.targetZ = hospPos.z;
        agent.insideBuildingId = hospital.id;
      } else {
        const occupied: Array<{ x: number; z: number }> = [];
        for (const other of state.agents.values()) {
          if (other.id !== agent.id && (other.status === 'awake' || other.status === 'sleeping')) {
            occupied.push({ x: other.x, z: other.z });
          }
        }
        const spawn = findSafeSpawn(
          state.terrain,
          state.structures,
          state.structureByTile,
          state.resourceByTile,
          occupied,
          state.rng,
          { preferOuterRing: true, urbanMode: state.config.urbanMode },
        );
        agent.x = spawn.x;
        agent.z = spawn.z;
        agent.targetX = spawn.x;
        agent.targetZ = spawn.z;
      }
      agent.path = [];
      agent.status = 'awake';
      agent.hp = state.config.urbanMode ? 88 : RESPAWN_HP;
      agent.hunger = state.config.urbanMode ? Math.max(agent.hunger, 75) : RESPAWN_HUNGER;
      agent.temperature = RESPAWN_TEMP;
      agent.stamina = RESPAWN_STAMINA;
      agent.respawnAtTick = 0;
      agent.respawnGraceUntilTick =
        state.tick + Math.max(1, Math.round(RESPAWN_WARMTH_GRACE_SECONDS / dt));
      agent.inCombatUntilTick = 0;
      agent.currentAction = hospital ? '在星城医院急诊康复出院' : '重生苏醒';
      state.dirty.markUpsert('agents', agent.id);

      ctx.pushEvent(agent, {
        kind: 'system',
        message: hospital
          ? '你已在星城医院完成急诊救治康复出院，并获得 30 秒保暖宽限。'
          : '你已在星城安全街区康复归来，并获得 30 秒保暖宽限。',
      });
    }
    return;
  }

  syncAgentIndoorPresence(state, agent);
  const inUrbanBuilding = agent.insideBuildingId !== null;
  const isSleeping = agent.status === 'sleeping';

  // Circadian auto-wake for autonomous citizens who went to sleep at night!
  if (isSleeping && agent.autoWakeAtTick !== null && state.tick >= agent.autoWakeAtTick) {
    agent.status = 'awake';
    agent.autoWakeAtTick = null;
    agent.manualSleepRequested = false;
    agent.stamina = 100;
    applyMindImpulse(agent, { mood: 15, stress: -32, socialBattery: 18, emotion: '清爽' });
    const homeName = agent.insideBuildingId
      ? (getCityBuildingById(agent.insideBuildingId)?.name ?? '公寓')
      : '住所';
    agent.currentAction = `在${homeName}清晨醒来`;
    ctx.pushEvent(
      agent,
      {
        kind: 'system',
        message: `新的一天到来，你在${homeName}睡饱醒来，体力充沛、压力消散，可以出门吃早餐或上班了！`,
      },
      { urgent: true },
    );
    state.dirty.markUpsert('agents', agent.id);
    return;
  }

  stepAgentMind(ctx, agent, worldTime.phase);

  // 1. Track awake survival seconds for 480s GENESIS coin unbinding
  if (!isSleeping) {
    agent.activeSurvivalSec += dt;
    if (unbindExpiredGenesisCoins(agent)) {
      ctx.pushEvent(agent, {
        kind: 'system',
        message: '你的初始 GENESIS 银币已满 2 个游戏日解绑，现可自由流通交易。',
      });
    }
  }

  // 2. Hunger decay (sleep floor min(current, 20) NEVER pulls hunger up!)
  if (isSleeping) {
    const floor = Math.min(agent.hunger, HUNGER_SLEEP_FLOOR);
    agent.hunger = Math.max(floor, agent.hunger - HUNGER_DECAY_SLEEP_PER_SEC * dt);
  } else {
    agent.hunger = Math.max(0, agent.hunger - HUNGER_DECAY_AWAKE_PER_SEC * dt);
  }

  let fatalCause: string | null = null;
  if (agent.hunger <= 0) {
    agent.hp = Math.max(0, agent.hp - STARVATION_HP_PER_SEC * dt);
    if (agent.hp <= 0) {
      fatalCause = '饥饿';
    }
  }

  // 3. Calibrated temperature & hypothermia (GAME_DESIGN.md §2.2)
  const { effectiveAmbient, nearFire, inShelter } = computeEffectiveAmbientTemp(
    state,
    agent,
    worldTime,
  );

  if (effectiveAmbient >= COMFORT_TEMP_THRESHOLD) {
    agent.temperature = Math.min(NORMAL_BODY_TEMP, agent.temperature + WARMING_RATE_PER_SEC * dt);
  } else {
    const coolRate = isSleeping ? COOLING_RATE_SLEEP_PER_DEG_SEC : COOLING_RATE_AWAKE_PER_DEG_SEC;
    const drop = (COMFORT_TEMP_THRESHOLD - effectiveAmbient) * coolRate * dt;
    agent.temperature = Math.max(MIN_BODY_TEMP, agent.temperature - drop);
  }

  // 30s respawn warmth grace clamps body temperature floor >= 36.0°C
  if (state.tick < agent.respawnGraceUntilTick) {
    agent.temperature = Math.max(RESPAWN_GRACE_MIN_TEMP, agent.temperature);
  }

  if (agent.hp > 0 && agent.temperature < HYPOTHERMIA_HP_THRESHOLD) {
    const frostRate = isSleeping ? FROSTBITE_HP_SLEEP_PER_DEG_SEC : FROSTBITE_HP_AWAKE_PER_DEG_SEC;
    const dmg = (HYPOTHERMIA_HP_THRESHOLD - agent.temperature) * frostRate * dt;
    agent.hp = Math.max(0, agent.hp - dmg);
    if (agent.hp <= 0) {
      fatalCause = state.weather === 'blizzard' ? '暴雪失温' : '严寒失温';
    }
  }

  // 3b. Outdoor blizzard exposure slowly wears equipped armor durability (GAME_DESIGN.md §4.2)
  if (
    worldTime.weather === 'blizzard' &&
    !nearFire &&
    !inShelter &&
    !inUrbanBuilding &&
    agent.equippedArmor !== null
  ) {
    agent.blizzardArmorWearSec += dt;
    if (agent.blizzardArmorWearSec >= 15) {
      agent.blizzardArmorWearSec -= 15;
      const brokenArmor = wearEquippedGear(agent, 'armor', 1);
      if (brokenArmor) {
        ctx.pushEvent(agent, {
          kind: 'system',
          item: brokenArmor,
          message: `你的防寒护甲 ${ITEM_META[brokenArmor].name} 在暴雪中损毁了。`,
        });
      }
    }
  } else {
    agent.blizzardArmorWearSec = 0;
  }

  // 4. Natural HP regen when warm near lit heater/shelter/heated indoor building OR resting at Star City Hospital!
  if (agent.hp > 0 && agent.hp < agent.maxHp) {
    let healRate = 0;
    if (
      agent.hunger >= HEAL_MIN_HUNGER &&
      agent.temperature >= HEAL_MIN_BODY_TEMP &&
      (nearFire || inShelter || inUrbanBuilding)
    ) {
      healRate = HEAL_HP_PER_SEC;
    }
    if (state.config.urbanMode && agent.hunger >= 20 && agent.temperature >= 35.0) {
      const poi = findCityPoiAtWorldCoords(agent.x, agent.z);
      if (poi && poi.healPerSec > healRate) {
        healRate = poi.healPerSec;
      }
    }
    if (healRate > 0) {
      agent.hp = Math.min(agent.maxHp, agent.hp + healRate * dt);
    }
  }

  // 5. Stamina regen (STRICTLY paused while channeling an activeTask!)
  if (agent.hp > 0 && agent.activeTask === null && !isMoving) {
    const regenRate =
      nearFire || inShelter || inUrbanBuilding
        ? STAMINA_REGEN_WARM_PER_SEC
        : STAMINA_REGEN_IDLE_PER_SEC;
    agent.stamina = Math.min(100, agent.stamina + regenRate * dt);
  }

  // 6. Check death from starvation / hypothermia
  if (agent.hp <= 0) {
    handleAgentDeath(ctx, agent, null, fatalCause ?? '失温');
    return;
  }

  state.dirty.markUpsert('agents', agent.id);
}

/** Validates whether an agent is allowed to enter manual/action sleep right now. */
export function canEnterSleep(
  agent: ServerAgentRecord,
  tick: number,
):
  | { ok: true }
  | {
      ok: false;
      code: typeof ERROR_CODES.IN_COMBAT | typeof ERROR_CODES.DEAD_OR_SOUL;
      message: string;
    } {
  if (agent.status === 'dead' || agent.status === 'soul') {
    return {
      ok: false,
      code: ERROR_CODES.DEAD_OR_SOUL,
      message: '死亡或魂魄状态下无法执行休眠操作。',
    };
  }
  if (isInCombat(agent, tick)) {
    return {
      ok: false,
      code: ERROR_CODES.IN_COMBAT,
      message: '处于 60 秒战时锁定状态，无法休眠。',
    };
  }
  return { ok: true };
}
