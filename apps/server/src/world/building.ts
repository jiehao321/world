import {
  BOUNDARY_MIN_INTER_TRIBE_DISTANCE,
  BOUNDARY_RADIUS,
  CAMPFIRE_INITIAL_FUEL,
  DEMOLISH_DURATION_SECONDS,
  DEMOLISH_REFUND_RATIO,
  DEMOLISH_STAMINA_COST,
  ERROR_CODES,
  GRID_SIZE,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_BOUNDARY_STONES_PERSONAL,
  MAX_BOUNDARY_STONES_PER_TRIBE,
  MAX_CARRY_WEIGHT,
  MAX_STRUCTURES_PER_AGENT,
  PRICE_BOARD_LINK_RADIUS,
  REPAIR_DURATION_SECONDS,
  REPAIR_STAMINA_COST,
  SKILL_XP_BUILD,
  SPAWN_NO_BUILD_RADIUS,
  applySkillXp,
  canAccessStructure,
  canAccessVaultStructure,
  distance2D,
  getBlueprint,
  getBuildingDurationMultiplier,
  getBuildingHpMultiplier,
  gridToWorld,
  isUrbanNoBuildZone,
  worldToGrid,
  type ActionResult,
  type BlueprintId,
  type ErrorCode,
  type InventorySlot,
  type ItemId,
  type StructureEntity,
} from '@world/shared';
import { getBankPhysicalReserve } from './banking.js';
import { resolveStructureDestruction } from './combat.js';
import {
  addSlotToInventory,
  canFitWeightDelta,
  checkItemAvailability,
  cloneSlot,
  syncEquippedPointers,
  takeMatchingItems,
} from './inventory.js';
import { findNearestMarketHall, hasForeignMarketCustody } from './markets.js';
import { syncShopListingAvailability } from './shops.js';
import { findNearestTribeTreasuryWithCapacity } from './tax.js';
import {
  tileKey,
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const NOTABLE_CHRONICLE_BLUEPRINTS: ReadonlySet<BlueprintId> = new Set([
  'boundary_stone',
  'law_stele',
  'watchtower',
  'mint',
  'market_hall',
  'bank',
  'treasury',
]);

function findCoveringBoundaryStones(
  state: WorldRuntimeState,
  x: number,
  z: number,
): StructureEntity[] {
  const hits: StructureEntity[] = [];
  for (const structure of state.structures.values()) {
    if (structure.blueprint !== 'boundary_stone' || structure.hp <= 0) continue;
    if (distance2D(x, z, structure.x, structure.z) <= BOUNDARY_RADIUS) {
      hits.push(structure);
    }
  }
  return hits;
}

function isOwnerOrTribeOfficer(agent: ServerAgentRecord, structure: StructureEntity): boolean {
  if (structure.ownerId === agent.id) return true;
  return (
    structure.tribeId !== null &&
    structure.tribeId === agent.tribeId &&
    (agent.tribeRole === 'leader' || agent.tribeRole === 'elder')
  );
}

function validateBuildPreconditions(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  blueprint: BlueprintId,
  gx: number,
  gz: number,
):
  | { ok: true; buildTaxSilver: number; treasuryId: string | null }
  | { ok: false; code: ErrorCode; message: string } {
  if (
    !Number.isInteger(gx) ||
    !Number.isInteger(gz) ||
    gx < 1 ||
    gx > GRID_SIZE - 2 ||
    gz < 1 ||
    gz > GRID_SIZE - 2
  ) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '建造坐标超出允许边界或不是有效整数格。',
    };
  }

  const bp = getBlueprint(blueprint);
  const tileWorld = gridToWorld(gx, gz);
  const dist = distance2D(agent.x, agent.z, tileWorld.x, tileWorld.z);
  if (dist > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: `距离建造位置过远（当前 ${dist.toFixed(1)}，交互范围 ${INTERACT_RADIUS}）。`,
    };
  }

  if (agent.skills.building.level < bp.requiredBuildingSkill) {
    return {
      ok: false,
      code: ERROR_CODES.SKILL_TOO_LOW,
      message: `建造 ${bp.name} 需要 building Lv.${bp.requiredBuildingSkill}。`,
    };
  }

  if (state.terrain.getBiome(gx, gz) === 'river' || state.terrain.isFord(gx, gz)) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '禁止在河道或浅滩渡口上建造建筑。',
    };
  }

  if (state.config.seedInitialCitizens && isUrbanNoBuildZone(gx, gz, blueprint)) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '此位置属于星城主干道、环岛、公园运动场、水体或核心地标保护区，禁止建造。',
    };
  }

  if (
    distance2D(tileWorld.x, tileWorld.z, state.terrain.spawnAnchor.x, state.terrain.spawnAnchor.z) <
    SPAWN_NO_BUILD_RADIUS
  ) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '禁止在世界出生锚点保护范围内建造建筑。',
    };
  }

  const key = tileKey(gx, gz);
  if (state.resourceByTile.has(key)) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '禁止在资源节点所在格（含再生中的枯竭节点）建造建筑。',
    };
  }

  if (state.structureByTile.has(key)) {
    return {
      ok: false,
      code: ERROR_CODES.BUILD_FORBIDDEN,
      message: '目标格已有建筑占据。',
    };
  }

  // Prevent trapping self or other agents inside blocking structures (P0 anti-grief)
  if (bp.blocksMovement || bp.blocksWhenLocked || bp.blocksWhenClosed) {
    for (const other of state.agents.values()) {
      if (other.status !== 'awake' && other.status !== 'sleeping') continue;
      const g = worldToGrid(other.x, other.z);
      if (g.gx !== gx || g.gz !== gz) continue;
      if (bp.blocksMovement) {
        return {
          ok: false,
          code: ERROR_CODES.BUILD_FORBIDDEN,
          message: '目标格上有角色停留，禁止建造阻挡型建筑。',
        };
      }
      const isAuthorizedOccupant =
        other.id === agent.id || (agent.tribeId !== null && other.tribeId === agent.tribeId);
      if (!isAuthorizedOccupant) {
        return {
          ok: false,
          code: ERROR_CODES.BUILD_FORBIDDEN,
          message: '目标格上有其他角色停留，无法建造带锁/封闭建筑。',
        };
      }
    }
  }

  // Per-agent structure cap
  let ownedCount = 0;
  let tribeBoundaryCount = 0;
  let personalBoundaryCount = 0;
  for (const s of state.structures.values()) {
    if (s.hp <= 0) continue;
    if (s.ownerId === agent.id) ownedCount += 1;
    if (s.blueprint === 'boundary_stone') {
      if (agent.tribeId !== null && s.tribeId === agent.tribeId) {
        tribeBoundaryCount += 1;
      } else if (agent.tribeId === null && s.ownerId === agent.id && s.tribeId === null) {
        personalBoundaryCount += 1;
      }
    }
  }
  if (ownedCount >= MAX_STRUCTURES_PER_AGENT) {
    return {
      ok: false,
      code: ERROR_CODES.STRUCTURE_LIMIT,
      message: `已达到单人建筑上限（${MAX_STRUCTURES_PER_AGENT} 座）。`,
    };
  }

  // Boundary stone spacing & count caps
  if (blueprint === 'boundary_stone') {
    const cap =
      agent.tribeId !== null ? MAX_BOUNDARY_STONES_PER_TRIBE : MAX_BOUNDARY_STONES_PERSONAL;
    const count = agent.tribeId !== null ? tribeBoundaryCount : personalBoundaryCount;
    if (count >= cap) {
      return {
        ok: false,
        code: ERROR_CODES.STRUCTURE_LIMIT,
        message: `已达到领地界碑上限（${cap} 座）。`,
      };
    }

    for (const s of state.structures.values()) {
      if (s.blueprint !== 'boundary_stone' || s.hp <= 0) continue;
      const isSameOwnerOrTribe =
        (agent.tribeId !== null && s.tribeId === agent.tribeId) ||
        (agent.tribeId === null && s.ownerId === agent.id);
      if (
        !isSameOwnerOrTribe &&
        distance2D(tileWorld.x, tileWorld.z, s.x, s.z) < BOUNDARY_MIN_INTER_TRIBE_DISTANCE
      ) {
        return {
          ok: false,
          code: ERROR_CODES.TERRITORY_BLOCKED,
          message: `与其他势力的领地界碑距离必须至少 ${BOUNDARY_MIN_INTER_TRIBE_DISTANCE} 格。`,
        };
      }
    }
  }

  // Foreign boundary territory check across ALL covering boundary stones (no Map-order bias!)
  let buildTaxSilver = 0;
  let treasuryId: string | null = null;
  const coveringStones = findCoveringBoundaryStones(state, tileWorld.x, tileWorld.z);
  let ownTribeStone: StructureEntity | null = null;
  for (const covering of coveringStones) {
    const allowedInTerritory =
      covering.ownerId === agent.id ||
      (covering.tribeId !== null && covering.tribeId === agent.tribeId);
    if (!allowedInTerritory) {
      return {
        ok: false,
        code: ERROR_CODES.TERRITORY_BLOCKED,
        message: '目标位置位于他人领地界碑保护范围内，禁止建造。',
      };
    }
    if (covering.tribeId !== null && covering.tribeId === agent.tribeId) {
      ownTribeStone = covering;
    }
  }

  if (ownTribeStone && ownTribeStone.tribeId !== null) {
    const tribe = state.tribes.get(ownTribeStone.tribeId);
    if (tribe && tribe.buildTaxSilver > 0 && tribe.leaderId !== agent.id) {
      const treasury = findNearestTribeTreasuryWithCapacity(
        state,
        tribe.id,
        agent.x,
        agent.z,
        'silver_coin',
        tribe.buildTaxSilver,
      );
      if (treasury) {
        buildTaxSilver = tribe.buildTaxSilver;
        treasuryId = treasury.id;
        const taxCheck = checkItemAvailability(
          agent.inventory,
          {
            item: 'silver_coin',
            allowBoundGenesis: false,
            activeSurvivalSec: agent.activeSurvivalSec,
          },
          buildTaxSilver,
        );
        if (!taxCheck.ok) {
          return {
            ok: false,
            code:
              taxCheck.code === ERROR_CODES.GENESIS_COIN_BOUND
                ? ERROR_CODES.GENESIS_COIN_BOUND
                : ERROR_CODES.INSUFFICIENT_TAX,
            message: `部落领地建造税需要 ${buildTaxSilver} 枚非绑定银币。`,
          };
        }
      }
    }
  }

  // Blueprint material costs (strictly forbid bound GENESIS / caravan-purchased materials!)
  for (const cost of bp.costs) {
    const check = checkItemAvailability(
      agent.inventory,
      { item: cost.item, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      cost.qty,
    );
    if (!check.ok) {
      return check;
    }
  }

  return { ok: true, buildTaxSilver, treasuryId };
}

export function startBuildChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  blueprint: BlueprintId,
  gx: number,
  gz: number,
): ActionResult {
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作。',
      serverTick: state.tick,
    };
  }

  const bp = getBlueprint(blueprint);
  if (agent.stamina < bp.buildStaminaCost) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，需要 ${bp.buildStaminaCost} 点体力才能开始建造。`,
      serverTick: state.tick,
    };
  }

  const check = validateBuildPreconditions(state, agent, blueprint, gx, gz);
  if (!check.ok) {
    return { ok: false, code: check.code, message: check.message, serverTick: state.tick };
  }

  const durationSec =
    bp.buildDurationSec * getBuildingDurationMultiplier(agent.skills.building.level);
  const totalTicks = Math.max(1, Math.round(durationSec / state.dt));
  agent.stamina = Math.max(0, agent.stamina - bp.buildStaminaCost);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'build',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    blueprint,
    gx,
    gz,
  };
  agent.currentAction = `建造中 (${bp.name})`;
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始建造 ${bp.name}（预计 ${durationSec.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeBuildChannel(ctx: WorldExtensionContext, agent: ServerAgentRecord): void {
  const { state, worldTime } = ctx;
  const task = agent.activeTask;
  if (
    !task ||
    task.kind !== 'build' ||
    !task.blueprint ||
    task.gx === undefined ||
    task.gz === undefined
  ) {
    return;
  }

  const check = validateBuildPreconditions(state, agent, task.blueprint, task.gx, task.gz);
  if (!check.ok) {
    ctx.pushEvent(agent, { kind: 'system', code: check.code, message: check.message });
    return;
  }

  const bp = getBlueprint(task.blueprint);

  // Collect member build tax into tribe treasury (preserving coin conservation)
  if (check.buildTaxSilver > 0 && check.treasuryId !== null && agent.tribeId !== null) {
    const tribe = state.tribes.get(agent.tribeId);
    if (tribe && state.extensions.collectBuildTax) {
      const taxRes = state.extensions.collectBuildTax(ctx, agent, tribe, check.buildTaxSilver);
      if (!taxRes.ok) {
        ctx.pushEvent(agent, { kind: 'system', code: taxRes.code, message: taxRes.message });
        return;
      }
    } else {
      const treasury = state.structures.get(check.treasuryId);
      if (treasury && treasury.hp > 0) {
        const takenTax = takeMatchingItems(
          agent.inventory,
          {
            item: 'silver_coin',
            allowBoundGenesis: false,
            activeSurvivalSec: agent.activeSurvivalSec,
          },
          check.buildTaxSilver,
        );
        if (!takenTax.ok) {
          ctx.pushEvent(agent, { kind: 'system', code: takenTax.code, message: takenTax.message });
          return;
        }
        for (const coinSlot of takenTax.taken) {
          addSlotToInventory(treasury.inventory, coinSlot, state.idGen);
        }
        state.dirty.markUpsert('structures', treasury.id);
      }
    }
  }

  for (const cost of bp.costs) {
    takeMatchingItems(
      agent.inventory,
      { item: cost.item, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      cost.qty,
    );
  }

  const pos = gridToWorld(task.gx, task.gz);
  const scaledMaxHp = Math.max(
    1,
    Math.round(bp.maxHp * getBuildingHpMultiplier(agent.skills.building.level)),
  );
  const structId = state.idGen.next('str');

  // Auto-link price_board to nearest market_hall within 16 tiles (deterministic ID tie-break)
  let linkedMarketId: string | null = null;
  if (task.blueprint === 'price_board') {
    const nearestMarket = findNearestMarketHall(state, pos.x, pos.z);
    linkedMarketId = nearestMarket ? nearestMarket.id : null;
  }

  const structure: StructureEntity = {
    id: structId,
    blueprint: task.blueprint,
    gx: task.gx,
    gz: task.gz,
    x: pos.x,
    z: pos.z,
    hp: scaledMaxHp,
    maxHp: scaledMaxHp,
    ownerId: agent.id,
    ownerName: agent.name,
    tribeId: agent.tribeId,
    locked: bp.defaultLocked,
    gateOpen: false,
    lit: task.blueprint === 'campfire',
    fuel: task.blueprint === 'campfire' ? CAMPFIRE_INITIAL_FUEL : 0,
    inventory: [],
    ...(task.blueprint === 'shop_stall' ? { shopListings: [] } : {}),
    ...(task.blueprint === 'bank'
      ? {
          bankState: {
            bankId: structId,
            name: `${agent.name}钱庄`,
            ownerId: agent.id,
            tribeId: agent.tribeId,
            issuedSilverNotes: 0,
            issuedGoldNotes: 0,
            insolvent: false,
            defaultedAtTick: null,
          },
        }
      : {}),
    linkedMarketId,
    lienContractId: null,
    lawId: null,
    createdDay: worldTime.day,
    lastDecayDay: worldTime.day,
  };

  state.structures.set(structId, structure);
  state.structureByTile.set(tileKey(task.gx, task.gz), structId);
  state.structureExtra.set(structId, {
    campfireBurnSec: 0,
    farmGrowSec: 0,
    lastTowerFireTick: -1000,
  });

  // If a market_hall was just built, auto-link any nearby unlinked price_board within 16 tiles
  if (task.blueprint === 'market_hall') {
    for (const s of state.structures.values()) {
      if (
        s.blueprint === 'price_board' &&
        s.hp > 0 &&
        s.linkedMarketId === null &&
        distance2D(s.x, s.z, pos.x, pos.z) <= PRICE_BOARD_LINK_RADIUS
      ) {
        s.linkedMarketId = structId;
        state.dirty.markUpsert('structures', s.id);
      }
    }
  }

  const xpRes = applySkillXp(agent.skills, 'building', SKILL_XP_BUILD);
  agent.skills = xpRes.skills;
  agent.currentAction = `建成 ${bp.name}`;

  if (NOTABLE_CHRONICLE_BLUEPRINTS.has(task.blueprint)) {
    ctx.addChronicle({
      category: 'build',
      title: `${agent.name} 建成了 ${bp.name}`,
      detail: `第 ${worldTime.day} 天，${agent.name} 在 (${task.gx}, ${task.gz}) 建造了一座${bp.name}。`,
      actorIds: [agent.id],
      x: pos.x,
      z: pos.z,
    });
  }

  state.dirty.markUpsert('structures', structId);
  state.dirty.markUpsert('agents', agent.id);
}

function getGearRepairMaterial(item: ItemId): ItemId {
  if (item === 'wood_club') return 'wood';
  if (item === 'stone_pickaxe' || item === 'stone_spear') return 'stone';
  if (item === 'fur_cloak' || item === 'caravan_parka') return 'fur';
  return 'iron';
}

function findDamagedGearSlot(agent: ServerAgentRecord, targetId: string): InventorySlot | null {
  const bySlotId = agent.inventory.find(
    (s) =>
      s.slotId === targetId &&
      s.durability !== undefined &&
      s.maxDurability !== undefined &&
      s.durability < s.maxDurability,
  );
  if (bySlotId) return bySlotId;

  let best: InventorySlot | null = null;
  let lowestRatio = Infinity;
  for (const s of agent.inventory) {
    if (
      s.item === targetId &&
      s.durability !== undefined &&
      s.maxDurability !== undefined &&
      s.maxDurability > 0 &&
      s.durability < s.maxDurability
    ) {
      const ratio = s.durability / s.maxDurability;
      if (ratio < lowestRatio) {
        lowestRatio = ratio;
        best = s;
      }
    }
  }
  return best;
}

function hasNearbyWorkbench(state: WorldRuntimeState, agent: ServerAgentRecord): boolean {
  for (const s of state.structures.values()) {
    if (
      s.blueprint === 'workbench' &&
      s.hp > 0 &&
      distance2D(agent.x, agent.z, s.x, s.z) <= INTERACT_RADIUS + 0.5
    ) {
      return true;
    }
  }
  return false;
}

export function startRepairChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  targetKind: 'structure' | 'item',
  targetId: string,
): ActionResult {
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作。',
      serverTick: state.tick,
    };
  }
  if (agent.stamina < REPAIR_STAMINA_COST) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，修理需要 ${REPAIR_STAMINA_COST} 点体力。`,
      serverTick: state.tick,
    };
  }

  let resolvedTargetId = targetId;

  if (targetKind === 'structure') {
    const structure = state.structures.get(targetId);
    if (!structure || structure.hp <= 0) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '目标建筑不存在。',
        serverTick: state.tick,
      };
    }
    if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message: '距离目标建筑过远。',
        serverTick: state.tick,
      };
    }
    if (!canAccessStructure(structure, agent.id, agent.tribeId)) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: '没有权限修理该建筑。',
        serverTick: state.tick,
      };
    }
    if (structure.hp >= structure.maxHp) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '建筑完好无损，无需修理。',
        serverTick: state.tick,
      };
    }
    const bp = getBlueprint(structure.blueprint);
    const mat: ItemId = bp.material;
    const matCheck = checkItemAvailability(
      agent.inventory,
      { item: mat, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      1,
    );
    if (!matCheck.ok) {
      return { ok: false, code: matCheck.code, message: matCheck.message, serverTick: state.tick };
    }
  } else {
    let nearWorkbench = false;
    for (const s of state.structures.values()) {
      if (
        s.blueprint === 'workbench' &&
        s.hp > 0 &&
        distance2D(agent.x, agent.z, s.x, s.z) <= INTERACT_RADIUS
      ) {
        nearWorkbench = true;
        break;
      }
    }
    if (!nearWorkbench) {
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message: '修理装备必须靠近工匠台。',
        serverTick: state.tick,
      };
    }
    const slot = findDamagedGearSlot(agent, targetId);
    if (!slot) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '找不到需要修理的受损装备。',
        serverTick: state.tick,
      };
    }
    resolvedTargetId = slot.slotId ?? slot.item;
    const mat = getGearRepairMaterial(slot.item);
    const matCheck = checkItemAvailability(
      agent.inventory,
      { item: mat, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      1,
    );
    if (!matCheck.ok) {
      return { ok: false, code: matCheck.code, message: matCheck.message, serverTick: state.tick };
    }
  }

  const totalTicks = Math.max(1, Math.round(REPAIR_DURATION_SECONDS / state.dt));
  agent.stamina = Math.max(0, agent.stamina - REPAIR_STAMINA_COST);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'repair',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    targetId: `${targetKind}:${resolvedTargetId}`,
  };
  agent.currentAction = '修理中';
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始修理（预计 ${REPAIR_DURATION_SECONDS.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeRepairChannel(ctx: WorldExtensionContext, agent: ServerAgentRecord): void {
  const { state } = ctx;
  const task = agent.activeTask;
  if (!task || task.kind !== 'repair' || !task.targetId) return;

  const sepIdx = task.targetId.indexOf(':');
  const kind = task.targetId.slice(0, sepIdx);
  const rawId = task.targetId.slice(sepIdx + 1);

  if (kind === 'structure') {
    const structure = state.structures.get(rawId);
    if (
      !structure ||
      structure.hp <= 0 ||
      distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS + 0.5 ||
      !canAccessStructure(structure, agent.id, agent.tribeId)
    ) {
      ctx.pushEvent(agent, {
        kind: 'system',
        code: ERROR_CODES.INVALID_TARGET,
        message: '修理目标已失效或失去权限，修理取消。',
      });
      return;
    }
    if (structure.hp >= structure.maxHp) {
      ctx.pushEvent(agent, {
        kind: 'system',
        code: ERROR_CODES.INVALID_TARGET,
        message: '建筑已完好无损，未消耗修理材料。',
      });
      return;
    }
    const bp = getBlueprint(structure.blueprint);
    const taken = takeMatchingItems(
      agent.inventory,
      { item: bp.material, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      1,
    );
    if (!taken.ok) {
      ctx.pushEvent(agent, { kind: 'system', code: taken.code, message: taken.message });
      return;
    }
    structure.hp = Math.min(structure.maxHp, Math.round(structure.hp + structure.maxHp * 0.35));
    state.dirty.markUpsert('structures', structure.id);
    agent.currentAction = `修复了 ${bp.name}`;
    state.dirty.markUpsert('agents', agent.id);
  } else {
    if (!hasNearbyWorkbench(state, agent)) {
      ctx.pushEvent(agent, {
        kind: 'system',
        code: ERROR_CODES.TOO_FAR,
        message: '附近已无工匠台，装备修理取消。',
      });
      return;
    }
    const slot = findDamagedGearSlot(agent, rawId);
    if (!slot || slot.durability === undefined || slot.maxDurability === undefined) {
      ctx.pushEvent(agent, {
        kind: 'system',
        code: ERROR_CODES.INVALID_TARGET,
        message: '待修理的受损装备已不存在或已满耐久。',
      });
      return;
    }
    const mat = getGearRepairMaterial(slot.item);
    const taken = takeMatchingItems(
      agent.inventory,
      { item: mat, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      1,
    );
    if (!taken.ok) {
      ctx.pushEvent(agent, { kind: 'system', code: taken.code, message: taken.message });
      return;
    }
    slot.durability = slot.maxDurability;
    agent.currentAction = `修复了 ${ITEM_META[slot.item].name}`;
    state.dirty.markUpsert('agents', agent.id);
  }
}

export function startDemolishChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
): ActionResult {
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作。',
      serverTick: state.tick,
    };
  }

  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标建筑不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离目标建筑过远。',
      serverTick: state.tick,
    };
  }

  const canDemolish =
    structure.blueprint === 'shop_stall'
      ? structure.ownerId === agent.id
      : isOwnerOrTribeOfficer(agent, structure);
  if (!canDemolish) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message:
        structure.blueprint === 'shop_stall'
          ? '仅个人商铺店主本人可拆除该商铺。'
          : '仅所有者或部落首领/长老可以拆除该建筑。',
      serverTick: state.tick,
    };
  }

  // Collateral lien protection for 3c contracts!
  if (structure.lienContractId !== null) {
    return {
      ok: false,
      code: ERROR_CODES.COLLATERAL_LOCKED,
      message: '该建筑正处于契约抵押留置状态，禁止主动拆除。',
      serverTick: state.tick,
    };
  }

  // Anti-rug-pull custody lock: block voluntary demolish while holding other citizens' market escrow/claims or banknotes!
  if (
    structure.blueprint === 'market_hall' &&
    hasForeignMarketCustody(state, structure.id, agent.id)
  ) {
    return {
      ok: false,
      code: ERROR_CODES.COLLATERAL_LOCKED,
      message: '该城市交易所仍有其他公民的未成交挂单或待领款货，结清前禁止主动拆除。',
      serverTick: state.tick,
    };
  }
  if (structure.blueprint === 'bank' && structure.bankState) {
    const hasIssuedNotes =
      structure.bankState.issuedSilverNotes > 0 || structure.bankState.issuedGoldNotes > 0;
    const hasVaultCoins =
      getBankPhysicalReserve(structure, 'silver_coin') > 0 ||
      getBankPhysicalReserve(structure, 'gold_coin') > 0;
    if (hasIssuedNotes && (!structure.bankState.insolvent || hasVaultCoins)) {
      return {
        ok: false,
        code: ERROR_CODES.COLLATERAL_LOCKED,
        message: structure.bankState.insolvent
          ? '破产钱庄金库内仍有未清偿的储户准备金，清零前禁止主动拆除。'
          : '该钱庄仍有未兑付的流通银票，结清前禁止主动拆除。',
        serverTick: state.tick,
      };
    }
  }

  if (agent.stamina < DEMOLISH_STAMINA_COST) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，拆除需要 ${DEMOLISH_STAMINA_COST} 点体力。`,
      serverTick: state.tick,
    };
  }

  const totalTicks = Math.max(1, Math.round(DEMOLISH_DURATION_SECONDS / state.dt));
  agent.stamina = Math.max(0, agent.stamina - DEMOLISH_STAMINA_COST);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'demolish',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    targetId: structure.id,
  };
  agent.currentAction = `拆除中 (${getBlueprint(structure.blueprint).name})`;
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始拆除 ${getBlueprint(structure.blueprint).name}（预计 ${DEMOLISH_DURATION_SECONDS.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeDemolishChannel(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): void {
  const { state } = ctx;
  const task = agent.activeTask;
  if (!task || task.kind !== 'demolish' || !task.targetId) return;

  const structure = state.structures.get(task.targetId);
  if (
    !structure ||
    structure.hp <= 0 ||
    structure.lienContractId !== null ||
    distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS + 0.5
  ) {
    return;
  }
  const canDemolish =
    structure.blueprint === 'shop_stall'
      ? structure.ownerId === agent.id
      : isOwnerOrTribeOfficer(agent, structure);
  if (!canDemolish) {
    return;
  }
  if (
    structure.blueprint === 'market_hall' &&
    hasForeignMarketCustody(state, structure.id, agent.id)
  ) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.COLLATERAL_LOCKED,
      message: '该城市交易所仍有其他公民的未成交挂单或待领款货，拆除已中止。',
    });
    return;
  }
  if (structure.blueprint === 'bank' && structure.bankState) {
    const hasIssuedNotes =
      structure.bankState.issuedSilverNotes > 0 || structure.bankState.issuedGoldNotes > 0;
    const hasVaultCoins =
      getBankPhysicalReserve(structure, 'silver_coin') > 0 ||
      getBankPhysicalReserve(structure, 'gold_coin') > 0;
    if (hasIssuedNotes && (!structure.bankState.insolvent || hasVaultCoins)) {
      ctx.pushEvent(agent, {
        kind: 'system',
        code: ERROR_CODES.COLLATERAL_LOCKED,
        message: '该钱庄仍有未兑付银票及待清算储备金，拆除已中止。',
      });
      return;
    }
  }

  const bp = getBlueprint(structure.blueprint);

  // Drop 100% of stored contents on voluntary demolish so monetary conservation holds identically
  if (structure.inventory.length > 0) {
    const contents = structure.inventory.filter((s) => s.qty > 0).map(cloneSlot);
    structure.inventory.length = 0;
    if (contents.length > 0) {
      ctx.spawnLootBag(structure.x, structure.z, `${structure.ownerName}的${bp.name}`, contents);
    }
  }

  // Refund 50% of construction materials
  const overflowRefund: InventorySlot[] = [];
  for (const cost of bp.costs) {
    const refundQty = Math.floor(cost.qty * DEMOLISH_REFUND_RATIO);
    if (refundQty <= 0) continue;
    if (
      canFitWeightDelta(
        agent.inventory,
        [{ item: cost.item, qty: refundQty }],
        [],
        MAX_CARRY_WEIGHT,
      )
    ) {
      addSlotToInventory(agent.inventory, { item: cost.item, qty: refundQty }, state.idGen);
    } else {
      overflowRefund.push({ item: cost.item, qty: refundQty });
    }
  }
  if (overflowRefund.length > 0) {
    ctx.spawnLootBag(structure.x, structure.z, `${agent.name}拆建材料`, overflowRefund);
  }

  resolveStructureDestruction(ctx, structure, null);
  agent.currentAction = `拆除了 ${bp.name}`;
  state.dirty.markUpsert('agents', agent.id);
}

export function executeToggleGate(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
  open: boolean,
): ActionResult {
  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0 || structure.blueprint !== 'gate') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标城门不存在。',
      serverTick: state.tick,
    };
  }
  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离城门过远。',
      serverTick: state.tick,
    };
  }
  if (!canAccessStructure(structure, agent.id, agent.tribeId)) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '没有权限开关此城门。',
      serverTick: state.tick,
    };
  }
  structure.gateOpen = open;
  state.dirty.markUpsert('structures', structure.id);
  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: open ? '城门已打开。' : '城门已关闭。',
    serverTick: state.tick,
  };
}

export function executeLockToggle(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
  locked: boolean,
): ActionResult {
  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标建筑不存在。',
      serverTick: state.tick,
    };
  }
  const bp = getBlueprint(structure.blueprint);
  if (!bp.lockable) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `${bp.name} 不支持门锁功能。`,
      serverTick: state.tick,
    };
  }
  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离目标建筑过远。',
      serverTick: state.tick,
    };
  }
  const canToggleLock =
    structure.blueprint === 'shop_stall'
      ? structure.ownerId === agent.id
      : isOwnerOrTribeOfficer(agent, structure);
  if (!canToggleLock) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message:
        structure.blueprint === 'shop_stall'
          ? '仅个人商铺店主本人可切换门锁。'
          : '仅所有者或部落首领/长老可切换门锁。',
      serverTick: state.tick,
    };
  }

  structure.locked = locked;
  state.dirty.markUpsert('structures', structure.id);
  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: locked ? `${bp.name} 已上锁。` : `${bp.name} 已解锁。`,
    serverTick: state.tick,
  };
}

export function executeToggleFire(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
  lit: boolean,
): ActionResult {
  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0 || structure.blueprint !== 'campfire') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标篝火不存在。',
      serverTick: state.tick,
    };
  }
  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离篝火过远。',
      serverTick: state.tick,
    };
  }
  const isCampfireAuthorized =
    structure.ownerId === agent.id ||
    (structure.tribeId !== null && structure.tribeId === agent.tribeId);
  if (!lit && !isCampfireAuthorized) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '只有篝火所有者或同部落成员可以熄灭此篝火。',
      serverTick: state.tick,
    };
  }
  if (!canAccessStructure(structure, agent.id, agent.tribeId)) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '没有权限操作此篝火。',
      serverTick: state.tick,
    };
  }
  if (lit && structure.fuel <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INSUFFICIENT_ITEMS,
      message: '篝火已无燃料，请先用 store_item 投入原木。',
      serverTick: state.tick,
    };
  }

  structure.lit = lit;
  state.dirty.markUpsert('structures', structure.id);
  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: lit ? '篝火已点燃。' : '篝火已熄灭。',
    serverTick: state.tick,
  };
}

export function executeStoreItem(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
  item: ItemId,
  qty: number,
  slotId?: string,
): ActionResult {
  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标建筑不存在。',
      serverTick: state.tick,
    };
  }
  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离目标建筑过远。',
      serverTick: state.tick,
    };
  }

  const bp = getBlueprint(structure.blueprint);
  if (!bp.acceptsStoreItem) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `${bp.name} 不支持存入物品。`,
      serverTick: state.tick,
    };
  }

  // Personal shop_stall inventory is strictly owner-only while locked; bank/treasury vaults require vault access!
  const canStore =
    structure.blueprint === 'shop_stall'
      ? structure.ownerId === agent.id || !structure.locked
      : bp.restrictedVaultAccess
        ? canAccessVaultStructure(structure, agent.id, agent.tribeId, agent.tribeRole)
        : canAccessStructure(structure, agent.id, agent.tribeId);
  if (!canStore) {
    return {
      ok: false,
      code: bp.restrictedVaultAccess ? ERROR_CODES.ROLE_FORBIDDEN : ERROR_CODES.NO_PERMISSION,
      message: bp.restrictedVaultAccess
        ? `仅所有者或部落首领/长老可直接向 ${bp.name} 存入物资（存款换票请使用 bank_deposit）。`
        : `没有权限向此${bp.name}存入物品。`,
      serverTick: state.tick,
    };
  }

  // Campfire refuel special path
  if (structure.blueprint === 'campfire') {
    if (item !== 'wood') {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '篝火仅接受投入原木作为燃料。',
        serverTick: state.tick,
      };
    }
    const taken = takeMatchingItems(
      agent.inventory,
      { item: 'wood', slotId, allowBoundGenesis: true },
      qty,
    );
    if (!taken.ok) {
      return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
    }
    structure.fuel += qty;
    state.dirty.markUpsert('structures', structure.id);
    state.dirty.markUpsert('agents', agent.id);
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `向篝火添加了 ${qty} 根原木（当前燃料 ${structure.fuel}）。`,
      serverTick: state.tick,
    };
  }

  // Regular storage / shop_stall / bank / treasury (forbids storing bound GENESIS coins!)
  const avail = checkItemAvailability(
    agent.inventory,
    {
      item,
      slotId,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!avail.ok) {
    return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
  }

  if (!canFitWeightDelta(structure.inventory, [{ item, qty }], [], bp.storageCapacity)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: `${bp.name} 存储容量不足（上限 ${bp.storageCapacity}）。`,
      serverTick: state.tick,
    };
  }

  const taken = takeMatchingItems(
    agent.inventory,
    {
      item,
      slotId,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  const prevToolSlotId = agent.equippedToolSlotId;
  for (const s of taken.taken) {
    addSlotToInventory(structure.inventory, s, state.idGen);
  }
  syncShopListingAvailability(structure);
  syncEquippedPointers(agent);
  if (
    agent.activeTask?.kind === 'gather' &&
    prevToolSlotId !== null &&
    agent.equippedToolSlotId !== prevToolSlotId
  ) {
    agent.activeTask = null;
  }

  state.dirty.markUpsert('structures', structure.id);
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向 ${bp.name} 存入 ${ITEM_META[item].name}×${qty}。`,
    serverTick: state.tick,
  };
}

export function executeTakeItem(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  item: ItemId,
  qty: number,
  slotId?: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标建筑不存在。',
      serverTick: state.tick,
    };
  }
  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离目标建筑过远。',
      serverTick: state.tick,
    };
  }

  const bp = getBlueprint(structure.blueprint);
  if (
    structure.blueprint === 'campfire' ||
    (!bp.acceptsStoreItem && structure.blueprint !== 'farm_plot')
  ) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `${bp.name} 中没有可提取的物品。`,
      serverTick: state.tick,
    };
  }

  // Enforce strict vault access on bank/treasury (owner or tribe leader/elder) and owner-only access on locked personal shop_stall!
  const hasAccess =
    structure.blueprint === 'shop_stall'
      ? structure.ownerId === agent.id || !structure.locked
      : canAccessVaultStructure(structure, agent.id, agent.tribeId, agent.tribeRole);
  if (!hasAccess) {
    return {
      ok: false,
      code: bp.restrictedVaultAccess ? ERROR_CODES.ROLE_FORBIDDEN : ERROR_CODES.NO_PERMISSION,
      message: bp.restrictedVaultAccess
        ? `仅所有者或部落首领/长老可从 ${bp.name} 提取物资。`
        : `没有权限从该 ${bp.name} 提取物品。`,
      serverTick: state.tick,
    };
  }

  // Freeze physical coin withdrawals on insolvent banks while depositors still hold unredeemed notes!
  if (
    structure.blueprint === 'bank' &&
    structure.bankState?.insolvent &&
    (structure.bankState.issuedSilverNotes > 0 || structure.bankState.issuedGoldNotes > 0) &&
    (item === 'silver_coin' || item === 'gold_coin')
  ) {
    return {
      ok: false,
      code: ERROR_CODES.BANK_DEFAULT,
      message:
        '破产钱庄在仍有未兑付银票期间冻结金库提币，仅允许储户通过 bank_redeem 清算剩余准备金。',
      serverTick: state.tick,
    };
  }

  if (!canFitWeightDelta(agent.inventory, [{ item, qty }], [], MAX_CARRY_WEIGHT)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '提取后背包负重将超过上限。',
      serverTick: state.tick,
    };
  }

  const taken = takeMatchingItems(
    structure.inventory,
    { item, slotId, allowBoundGenesis: true },
    qty,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  for (const s of taken.taken) {
    addSlotToInventory(agent.inventory, s, state.idGen);
  }
  syncShopListingAvailability(structure);

  // Record vault withdrawal audit log for treasury & bank (GAME_DESIGN.md §6.4 & PROTOCOL.md §1.3)
  if (bp.restrictedVaultAccess) {
    const auditMsg = `${agent.name} 从 ${bp.name} 提取了 ${ITEM_META[item].name}×${qty}。`;
    const notified = new Set<string>();
    const owner = state.agents.get(structure.ownerId);
    if (owner && owner.id !== agent.id) {
      notified.add(owner.id);
      ctx.pushEvent(owner, {
        kind: structure.blueprint === 'bank' ? 'bank' : 'tribe',
        actorId: agent.id,
        actorName: agent.name,
        structureId: structure.id,
        item,
        qty,
        message: auditMsg,
      });
    }
    if (structure.tribeId !== null) {
      const tribe = state.tribes.get(structure.tribeId);
      if (tribe) {
        for (const m of tribe.members) {
          if (m.agentId === agent.id || notified.has(m.agentId)) continue;
          const peer = state.agents.get(m.agentId);
          if (peer) {
            notified.add(peer.id);
            ctx.pushEvent(peer, {
              kind: 'tribe',
              actorId: agent.id,
              actorName: agent.name,
              structureId: structure.id,
              item,
              qty,
              message: auditMsg,
            });
          }
        }
      }
    }
    if (ITEM_META[item].isCurrency) {
      ctx.addChronicle({
        category: structure.blueprint === 'bank' ? 'bank' : 'tribe',
        title: `${agent.name} 动用了${bp.name}资金`,
        detail: `第 ${worldTime.day} 天，${auditMsg}`,
        actorIds: [agent.id],
        x: structure.x,
        z: structure.z,
      });
    }
  }

  state.dirty.markUpsert('structures', structure.id);
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `从 ${bp.name} 提取了 ${ITEM_META[item].name}×${qty}。`,
    serverTick: state.tick,
  };
}

/**
 * Applies daily natural weathering decay (2% normal day / 4% blizzard day) to all structures.
 */
export function applyDailyStructureWeathering(ctx: WorldExtensionContext, newDay: number): void {
  const { state } = ctx;
  const collapsed: StructureEntity[] = [];

  for (const structure of state.structures.values()) {
    if (structure.hp <= 0 || structure.lastDecayDay >= newDay) continue;
    const bp = getBlueprint(structure.blueprint);
    const hadBlizzardYesterday = state.blizzardOccurredOnDay === newDay - 1;
    const ratio = hadBlizzardYesterday ? bp.blizzardDecayRatio : bp.dailyDecayRatio;
    const decay = Math.max(1, Math.round(structure.maxHp * ratio));
    structure.hp = Math.max(0, structure.hp - decay);
    structure.lastDecayDay = newDay;

    if (structure.hp <= 0) {
      collapsed.push(structure);
    } else {
      state.dirty.markUpsert('structures', structure.id);
    }
  }

  for (const structure of collapsed) {
    resolveStructureDestruction(ctx, structure, null);
  }
}
