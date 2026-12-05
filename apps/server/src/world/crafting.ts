import {
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  MINING_PRECIOUS_ORE_SKILL_LEVEL,
  MINT_DURATION_SECONDS,
  MINT_STAMINA_COST,
  RESOURCE_REGEN_CONFIG,
  SKILL_XP_GATHER,
  SKILL_XP_MINT,
  applySkillXp,
  canAccessStructure,
  distance2D,
  getGatherBonusYieldChance,
  getMintDurationMultiplier,
  getMintOutputPerOre,
  getQualityMultiplier,
  getRecipeById,
  rollItemQuality,
  type ActionResult,
  type CurrencyCoinId,
  type InventorySlot,
  type OreItemId,
  type RecipeId,
} from '@world/shared';
import {
  addSlotToInventory,
  canFitWeightDelta,
  checkItemAvailability,
  getEquippedSlot,
  takeMatchingItems,
  wearEquippedGear,
} from './inventory.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

function hasNearbyFacility(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  blueprint: 'campfire' | 'workbench',
): boolean {
  for (const structure of state.structures.values()) {
    if (structure.hp <= 0 || structure.blueprint !== blueprint) continue;
    if (blueprint === 'campfire' && (!structure.lit || structure.fuel <= 0)) continue;
    if (distance2D(agent.x, agent.z, structure.x, structure.z) <= INTERACT_RADIUS) {
      return true;
    }
  }
  return false;
}

export function startGatherChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  resourceId: string,
): ActionResult {
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作，请先等待完成或取消。',
      serverTick: state.tick,
    };
  }

  const node = state.resources.get(resourceId);
  if (!node || node.amount <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标资源不存在或已枯竭。',
      serverTick: state.tick,
    };
  }

  const dist = distance2D(agent.x, agent.z, node.x, node.z);
  if (dist > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: `距离资源过远（当前 ${dist.toFixed(1)}，交互范围 ${INTERACT_RADIUS}）。`,
      serverTick: state.tick,
    };
  }

  const cfg = RESOURCE_REGEN_CONFIG[node.kind];
  if (agent.stamina < cfg.gatherStaminaCost) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，采集需要 ${cfg.gatherStaminaCost} 点体力。`,
      serverTick: state.tick,
    };
  }

  if (
    !canFitWeightDelta(agent.inventory, [{ item: cfg.primaryItem, qty: 1 }], [], MAX_CARRY_WEIGHT)
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '背包负重已满，无法继续采集。',
      serverTick: state.tick,
    };
  }

  let durationSec = cfg.gatherDurationSeconds;
  const tool = getEquippedSlot(agent, 'tool');
  if (tool && cfg.skill === 'mining') {
    const baseReduction = ITEM_META[tool.item].gatherSpeedReduction ?? 0;
    const scaledReduction = Math.min(
      0.6,
      baseReduction * getQualityMultiplier(tool.quality ?? 'common'),
    );
    durationSec *= Math.max(0.4, 1 - scaledReduction);
  }
  if (
    (node.kind === 'silver_vein' || node.kind === 'gold_vein') &&
    agent.skills.mining.level >= MINING_PRECIOUS_ORE_SKILL_LEVEL
  ) {
    durationSec *= 0.85;
  }

  const totalTicks = Math.max(1, Math.round(durationSec / state.dt));
  agent.stamina = Math.max(0, agent.stamina - cfg.gatherStaminaCost);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'gather',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    targetId: node.id,
  };
  agent.currentAction = `采集中 (${ITEM_META[cfg.primaryItem].name})`;
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始采集 ${ITEM_META[cfg.primaryItem].name}（预计 ${durationSec.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeGatherChannel(ctx: WorldExtensionContext, agent: ServerAgentRecord): void {
  const { state } = ctx;
  const task = agent.activeTask;
  if (!task || task.kind !== 'gather' || !task.targetId) return;

  const node = state.resources.get(task.targetId);
  if (!node || node.amount <= 0) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.INVALID_TARGET,
      message: '资源已枯竭，采集未获得产出。',
    });
    return;
  }
  if (distance2D(agent.x, agent.z, node.x, node.z) > INTERACT_RADIUS + 0.5) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.TOO_FAR,
      message: '距离过远，采集失败。',
    });
    return;
  }

  const cfg = RESOURCE_REGEN_CONFIG[node.kind];
  if (
    !canFitWeightDelta(agent.inventory, [{ item: cfg.primaryItem, qty: 1 }], [], MAX_CARRY_WEIGHT)
  ) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.OVERWEIGHT,
      message: '背包超重，无法装入采集物品。',
    });
    return;
  }

  node.amount = Math.max(0, node.amount - 1);
  state.dirty.markUpsert('resources', node.id);

  const skillLevel = agent.skills[cfg.skill].level;
  let qty = 1;
  if (state.rng.chance(getGatherBonusYieldChance(skillLevel))) {
    qty += 1;
  }

  const tool = getEquippedSlot(agent, 'tool');
  if (
    tool &&
    (node.kind === 'silver_vein' || node.kind === 'gold_vein') &&
    state.rng.chance(ITEM_META[tool.item].preciousOreBonusChance ?? 0)
  ) {
    qty += 1;
  }

  // Clamp extra yield so agent never exceeds carry weight
  while (
    qty > 1 &&
    !canFitWeightDelta(agent.inventory, [{ item: cfg.primaryItem, qty }], [], MAX_CARRY_WEIGHT)
  ) {
    qty -= 1;
  }

  addSlotToInventory(agent.inventory, { item: cfg.primaryItem, qty }, state.idGen);

  if (
    cfg.bonusItem &&
    cfg.bonusItemChance !== undefined &&
    state.rng.chance(cfg.bonusItemChance) &&
    canFitWeightDelta(agent.inventory, [{ item: cfg.bonusItem, qty: 1 }], [], MAX_CARRY_WEIGHT)
  ) {
    addSlotToInventory(agent.inventory, { item: cfg.bonusItem, qty: 1 }, state.idGen);
  }

  if (tool && cfg.skill === 'mining') {
    const broken = wearEquippedGear(agent, 'tool', 1);
    if (broken) {
      ctx.pushEvent(agent, {
        kind: 'system',
        item: broken,
        message: `你的工具 ${ITEM_META[broken].name} 已损毁。`,
      });
    }
  }

  const xpResult = applySkillXp(agent.skills, cfg.skill, SKILL_XP_GATHER);
  agent.skills = xpResult.skills;
  agent.currentAction = `采集完成 ${ITEM_META[cfg.primaryItem].name}×${qty}`;
  state.dirty.markUpsert('agents', agent.id);
}

export function startCraftChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  recipeId: RecipeId,
): ActionResult {
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作。',
      serverTick: state.tick,
    };
  }

  const recipe = getRecipeById(recipeId);
  if (!recipe) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '未知的合成配方。',
      serverTick: state.tick,
    };
  }

  if (agent.skills[recipe.skill].level < recipe.minSkillLevel) {
    return {
      ok: false,
      code: ERROR_CODES.SKILL_TOO_LOW,
      message: `需要 ${recipe.skill} Lv.${recipe.minSkillLevel} 才能制作 ${recipe.name}。`,
      serverTick: state.tick,
    };
  }

  if (recipe.requiresNearby === 'campfire' || recipe.requiresNearby === 'workbench') {
    if (!hasNearbyFacility(state, agent, recipe.requiresNearby)) {
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message:
          recipe.requiresNearby === 'campfire'
            ? '需要靠近点燃的篝火才能烹饪。'
            : '需要靠近工匠台才能锻造此配方。',
        serverTick: state.tick,
      };
    }
  }

  if (agent.stamina < recipe.staminaCost) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，制作需要 ${recipe.staminaCost} 点体力。`,
      serverTick: state.tick,
    };
  }

  for (const ing of recipe.ingredients) {
    const check = checkItemAvailability(
      agent.inventory,
      { item: ing.item, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      ing.qty,
    );
    if (!check.ok) {
      return { ok: false, code: check.code, message: check.message, serverTick: state.tick };
    }
  }

  if (
    !canFitWeightDelta(
      agent.inventory,
      [{ item: recipe.outputItem, qty: recipe.outputQty }],
      recipe.ingredients,
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '合成后负重将超过上限。',
      serverTick: state.tick,
    };
  }

  const totalTicks = Math.max(1, Math.round(recipe.durationSec / state.dt));
  agent.stamina = Math.max(0, agent.stamina - recipe.staminaCost);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'craft',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    recipeId: recipe.id,
  };
  agent.currentAction = `制作中 (${recipe.name})`;
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始制作 ${recipe.name}（预计 ${recipe.durationSec.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeCraftChannel(ctx: WorldExtensionContext, agent: ServerAgentRecord): void {
  const { state } = ctx;
  const task = agent.activeTask;
  if (!task || task.kind !== 'craft' || !task.recipeId) return;

  const recipe = getRecipeById(task.recipeId);
  if (!recipe) return;

  if (
    (recipe.requiresNearby === 'campfire' || recipe.requiresNearby === 'workbench') &&
    !hasNearbyFacility(state, agent, recipe.requiresNearby)
  ) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.TOO_FAR,
      message: '离开制作设施，合成取消。',
    });
    return;
  }

  for (const ing of recipe.ingredients) {
    const check = checkItemAvailability(
      agent.inventory,
      { item: ing.item, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      ing.qty,
    );
    if (!check.ok) {
      ctx.pushEvent(agent, { kind: 'system', code: check.code, message: check.message });
      return;
    }
  }

  if (
    !canFitWeightDelta(
      agent.inventory,
      [{ item: recipe.outputItem, qty: recipe.outputQty }],
      recipe.ingredients,
      MAX_CARRY_WEIGHT,
    )
  ) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.OVERWEIGHT,
      message: '背包超重，合成取消。',
    });
    return;
  }

  for (const ing of recipe.ingredients) {
    takeMatchingItems(
      agent.inventory,
      { item: ing.item, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
      ing.qty,
    );
  }

  const outMeta = ITEM_META[recipe.outputItem];
  const skillLv = agent.skills[recipe.skill].level;
  const newSlot: InventorySlot = {
    item: recipe.outputItem,
    qty: recipe.outputQty,
  };

  if (outMeta.supportsQuality) {
    const quality = rollItemQuality(skillLv, state.rng.next());
    newSlot.quality = quality;
    newSlot.craftedBy = agent.name;
    if (outMeta.maxDurability !== undefined) {
      const scaledDur = Math.max(
        1,
        Math.round(outMeta.maxDurability * getQualityMultiplier(quality)),
      );
      newSlot.durability = scaledDur;
      newSlot.maxDurability = scaledDur;
    }
  }

  addSlotToInventory(agent.inventory, newSlot, state.idGen);
  const xpRes = applySkillXp(agent.skills, recipe.skill, recipe.xpGain);
  agent.skills = xpRes.skills;
  agent.currentAction = `制作完成 ${outMeta.name}`;
  state.dirty.markUpsert('agents', agent.id);
}

export function startMintCoinsChannel(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  structureId: string,
  oreItem: OreItemId,
  qty: number,
): ActionResult {
  if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '铸币矿石数量必须为 1 至 100 的整数。',
      serverTick: state.tick,
    };
  }
  if (agent.activeTask !== null) {
    return {
      ok: false,
      code: ERROR_CODES.BUSY_CHANNELING,
      message: '当前正在执行其他引导动作。',
      serverTick: state.tick,
    };
  }

  const structure = state.structures.get(structureId);
  if (!structure || structure.hp <= 0 || structure.blueprint !== 'mint') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标铸币坊不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离铸币坊过远。',
      serverTick: state.tick,
    };
  }

  if (!canAccessStructure(structure, agent.id, agent.tribeId)) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '没有该铸币坊的使用权限。',
      serverTick: state.tick,
    };
  }

  if (agent.stamina < MINT_STAMINA_COST) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，铸币需要 ${MINT_STAMINA_COST} 点体力。`,
      serverTick: state.tick,
    };
  }

  const oreCheck = checkItemAvailability(
    agent.inventory,
    { item: oreItem, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
    qty,
  );
  if (!oreCheck.ok) {
    return { ok: false, code: oreCheck.code, message: oreCheck.message, serverTick: state.tick };
  }

  const coinItem: CurrencyCoinId = oreItem === 'silver_ore' ? 'silver_coin' : 'gold_coin';
  const expectedCoins = qty * getMintOutputPerOre(oreItem, agent.skills.minting.level);
  if (
    !canFitWeightDelta(
      agent.inventory,
      [{ item: coinItem, qty: expectedCoins }],
      [{ item: oreItem, qty }],
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '铸造后的货币负重超出上限。',
      serverTick: state.tick,
    };
  }

  const durationSec = MINT_DURATION_SECONDS * getMintDurationMultiplier(agent.skills.minting.level);
  const totalTicks = Math.max(1, Math.round(durationSec / state.dt));
  agent.stamina = Math.max(0, agent.stamina - MINT_STAMINA_COST);
  agent.path = [];
  agent.targetX = agent.x;
  agent.targetZ = agent.z;
  agent.activeTask = {
    kind: 'mint_coins',
    startedTick: state.tick,
    completesAtTick: state.tick + totalTicks,
    totalTicks,
    targetId: structure.id,
    oreItem,
    qty,
  };
  agent.currentAction = '铸币中';
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.CHANNEL_STARTED,
    message: `开始铸造 ${ITEM_META[coinItem].name}（预计 ${durationSec.toFixed(1)}s）。`,
    serverTick: state.tick,
  };
}

export function completeMintCoinsChannel(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): void {
  const { state } = ctx;
  const task = agent.activeTask;
  if (!task || task.kind !== 'mint_coins' || !task.targetId || !task.oreItem || !task.qty) return;

  const structure = state.structures.get(task.targetId);
  if (
    !structure ||
    structure.hp <= 0 ||
    structure.blueprint !== 'mint' ||
    distance2D(agent.x, agent.z, structure.x, structure.z) > INTERACT_RADIUS + 0.5 ||
    !canAccessStructure(structure, agent.id, agent.tribeId)
  ) {
    ctx.pushEvent(agent, {
      kind: 'system',
      code: ERROR_CODES.INVALID_TARGET,
      message: '铸币条件失效，已取消。',
    });
    return;
  }

  const taken = takeMatchingItems(
    agent.inventory,
    { item: task.oreItem, allowBoundGenesis: false, activeSurvivalSec: agent.activeSurvivalSec },
    task.qty,
  );
  if (!taken.ok) {
    ctx.pushEvent(agent, { kind: 'system', code: taken.code, message: taken.message });
    return;
  }

  const coinItem: CurrencyCoinId = task.oreItem === 'silver_ore' ? 'silver_coin' : 'gold_coin';
  const mintedQty = task.qty * getMintOutputPerOre(task.oreItem, agent.skills.minting.level);
  const tribe = structure.tribeId ? state.tribes.get(structure.tribeId) : undefined;
  const mintMark = tribe?.name ?? agent.name;

  addSlotToInventory(agent.inventory, { item: coinItem, qty: mintedQty, mintMark }, state.idGen);

  // Strictly update monetary conservation ledger!
  if (coinItem === 'silver_coin') {
    state.metrics.silver.mintedCoins += mintedQty;
  } else {
    state.metrics.gold.mintedCoins += mintedQty;
  }
  state.dirty.markMeta();

  const xpRes = applySkillXp(agent.skills, 'minting', SKILL_XP_MINT);
  agent.skills = xpRes.skills;
  agent.currentAction = `铸造完成 ${ITEM_META[coinItem].name}×${mintedQty}`;
  state.dirty.markUpsert('agents', agent.id);
}
