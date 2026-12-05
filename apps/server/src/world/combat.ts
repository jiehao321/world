import {
  AFFINITY_HIT_DELTA,
  AGGRESSOR_DURATION_SECONDS,
  ATTACK_COOLDOWN_SECONDS,
  ATTACK_RADIUS,
  ATTACK_STAMINA_COST,
  COMBAT_LOCK_SECONDS,
  DESTROYED_FINANCE_DROP_RATIO,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  KILL_WANTED_REP_BONUS,
  SHELTER_WARMTH_RADIUS,
  SIEGE_BARE_HANDS_DAMAGE,
  WANTED_REPUTATION_THRESHOLD,
  WATCHTOWER_DURABILITY_COST,
  WATCHTOWER_FIRE_INTERVAL_SECONDS,
  WATCHTOWER_RANGE,
  canAccessStructure,
  distance2D,
  getBlueprint,
  getQualityMultiplier,
  type ActionResult,
  type InventorySlot,
  type StructureEntity,
} from '@world/shared';
import {
  cloneSlot,
  getEquippedArmorDefenseReduction,
  getEquippedSlot,
  recordCoinBurned,
  wearEquippedGear,
} from './inventory.js';
import { handleAgentDeath, isAggressor } from './survival.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const BASE_UNARMED_DAMAGE = 10;
const WATCHTOWER_ARROW_DAMAGE = 16;

function findProtectingLockedShelterForSource(
  state: WorldRuntimeState,
  target: ServerAgentRecord,
  sourceOwnerId: string,
  sourceTribeId: string | null,
): StructureEntity | null {
  if (target.status !== 'sleeping') {
    return null;
  }
  for (const structure of state.structures.values()) {
    if (
      structure.blueprint === 'shelter' &&
      structure.hp > 0 &&
      structure.locked &&
      distance2D(target.x, target.z, structure.x, structure.z) <= SHELTER_WARMTH_RADIUS &&
      canAccessStructure(structure, target.id, target.tribeId) &&
      !canAccessStructure(structure, sourceOwnerId, sourceTribeId)
    ) {
      return structure;
    }
  }
  return null;
}

function computeMeleeDamage(attacker: ServerAgentRecord, defender: ServerAgentRecord): number {
  const weapon = getEquippedSlot(attacker, 'weapon');
  let raw = BASE_UNARMED_DAMAGE;
  if (weapon) {
    const bonus = ITEM_META[weapon.item].attackBonus ?? 0;
    raw += bonus * getQualityMultiplier(weapon.quality ?? 'common');
  }
  const reduction = getEquippedArmorDefenseReduction(defender);
  return Math.max(1, Math.round(raw * (1 - reduction)));
}

function computeSiegeDamage(
  attacker: ServerAgentRecord,
  structure: StructureEntity,
): { damage: number; brokenItem: ReturnType<typeof wearEquippedGear> } {
  const bp = getBlueprint(structure.blueprint);
  const weapon = getEquippedSlot(attacker, 'weapon');
  const tool = getEquippedSlot(attacker, 'tool');

  let bestDamage: number = SIEGE_BARE_HANDS_DAMAGE[bp.material];
  let usedSlotKind: 'weapon' | 'tool' | null = null;

  const evaluateSlot = (slot: InventorySlot | null, kind: 'weapon' | 'tool'): void => {
    if (!slot) return;
    const base = ITEM_META[slot.item].siegeDamage;
    if (base === undefined) return;
    const mult = getQualityMultiplier(slot.quality ?? 'common');
    // Wooden blunt weapons lose effectiveness against stone/iron fortifications
    const materialFactor =
      (bp.material === 'stone' || bp.material === 'iron') &&
      (slot.item === 'wood_club' || slot.item === 'stone_spear')
        ? 0.75
        : 1.0;
    const dmg = Math.max(1, Math.round(base * mult * materialFactor));
    if (dmg > bestDamage) {
      bestDamage = dmg;
      usedSlotKind = kind;
    }
  };

  evaluateSlot(weapon, 'weapon');
  evaluateSlot(tool, 'tool');

  const brokenItem = usedSlotKind !== null ? wearEquippedGear(attacker, usedSlotKind, 1) : null;
  return { damage: bestDamage, brokenItem };
}

/**
 * Handles financial/storage structure collapse (GAME_DESIGN.md §6.3):
 * - Financial destructible structures drop 70% of inventory into a loot bag and burn 30% as rubble
 * - Non-financial structures with stored items (e.g. farm_plot) drop all stored items
 * - Invokes `onStructureDestroyed` extension hooks for 3b (markets/shops) & 3c (banks/collateral)
 */
export function resolveStructureDestruction(
  ctx: WorldExtensionContext,
  structure: StructureEntity,
  attackerId: string | null,
): void {
  const { state } = ctx;
  const bp = getBlueprint(structure.blueprint);

  if (structure.inventory.length > 0) {
    if (bp.isFinancialDestructible) {
      const dropSlots: InventorySlot[] = [];
      const burnedSlots: InventorySlot[] = [];

      for (const slot of structure.inventory) {
        if (slot.qty <= 0) continue;
        const meta = ITEM_META[slot.item];
        const dropQty =
          !meta.stackable || slot.qty === 1
            ? state.rng.chance(DESTROYED_FINANCE_DROP_RATIO)
              ? 1
              : 0
            : Math.floor(slot.qty * DESTROYED_FINANCE_DROP_RATIO);
        const burnQty = slot.qty - dropQty;

        if (dropQty > 0) {
          const piece = cloneSlot(slot);
          piece.qty = dropQty;
          dropSlots.push(piece);
        }
        if (burnQty > 0) {
          const burned = cloneSlot(slot);
          burned.qty = burnQty;
          burnedSlots.push(burned);
        }
      }

      if (burnedSlots.length > 0) {
        recordCoinBurned(state, burnedSlots, 'rubbleBurned');
      }
      if (dropSlots.length > 0) {
        ctx.spawnLootBag(structure.x, structure.z, `${structure.ownerName}的${bp.name}`, dropSlots);
      }
    } else {
      const dropSlots = structure.inventory.filter((s) => s.qty > 0).map(cloneSlot);
      if (dropSlots.length > 0) {
        ctx.spawnLootBag(structure.x, structure.z, `${structure.ownerName}的${bp.name}`, dropSlots);
      }
    }
    structure.inventory.length = 0;
  }

  // Notify 3b / 3c subsystem hooks BEFORE deleting from state map
  for (const hook of state.extensions.onStructureDestroyed) {
    hook(ctx, structure, attackerId);
  }

  // Unlink law if law_stele was destroyed
  if (structure.lawId !== null) {
    state.laws.delete(structure.lawId);
    state.dirty.markDelete('laws', structure.lawId);
  }

  state.structures.delete(structure.id);
  state.structureByTile.delete(`${structure.gx},${structure.gz}`);
  state.structureExtra.delete(structure.id);
  state.dirty.markDelete('structures', structure.id);
}

export function executeAttackAction(
  ctx: WorldExtensionContext,
  attacker: ServerAgentRecord,
  targetKind: 'agent' | 'structure',
  targetId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const cooldownTicks = Math.max(1, Math.round(ATTACK_COOLDOWN_SECONDS / state.dt));
  if (state.tick - attacker.lastAttackTick < cooldownTicks) {
    return {
      ok: false,
      code: ERROR_CODES.RATE_LIMITED,
      message: '攻击冷却尚未结束。',
      serverTick: state.tick,
    };
  }
  if (attacker.stamina < ATTACK_STAMINA_COST) {
    return {
      ok: false,
      code: ERROR_CODES.LOW_STAMINA,
      message: `体力不足，需要 ${ATTACK_STAMINA_COST} 点体力才能发动攻击。`,
      serverTick: state.tick,
    };
  }

  const combatLockTicks = Math.round(COMBAT_LOCK_SECONDS / state.dt);
  const aggressorTicks = Math.round(AGGRESSOR_DURATION_SECONDS / state.dt);

  if (targetKind === 'agent') {
    const target = state.agents.get(targetId);
    if (
      !target ||
      target.id === attacker.id ||
      target.status === 'dead' ||
      target.status === 'soul'
    ) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '攻击目标不存在或无法攻击。',
        serverTick: state.tick,
      };
    }

    const dist = distance2D(attacker.x, attacker.z, target.x, target.z);
    if (dist > ATTACK_RADIUS) {
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message: `距离目标过远（当前 ${dist.toFixed(1)}，攻击范围 ${ATTACK_RADIUS}）。`,
        serverTick: state.tick,
      };
    }

    // Locked intact shelter protects sleepers inside until breached!
    const shelter = findProtectingLockedShelterForSource(
      state,
      target,
      attacker.id,
      attacker.tribeId,
    );
    if (shelter) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: '目标正在上锁的原木小屋内沉睡，必须先攻破小屋才能攻击。',
        serverTick: state.tick,
      };
    }

    attacker.stamina = Math.max(0, attacker.stamina - ATTACK_STAMINA_COST);
    attacker.lastAttackTick = state.tick;
    attacker.activeTask = null;
    attacker.inCombatUntilTick = Math.max(attacker.inCombatUntilTick, state.tick + combatLockTicks);
    attacker.currentAction = `攻击 ${target.name}`;

    // Wake sleeping outdoor victim WITHOUT clearing their manualSleepRequested flag
    if (target.status === 'sleeping') {
      target.status = 'awake';
    }
    target.activeTask = null;
    target.inCombatUntilTick = Math.max(target.inCombatUntilTick, state.tick + combatLockTicks);
    target.lastAttackedById = attacker.id;
    target.lastAttackedTick = state.tick;

    const targetWasHostileOrWanted =
      isAggressor(target, state.tick) || target.reputation <= WANTED_REPUTATION_THRESHOLD;

    const damage = computeMeleeDamage(attacker, target);
    const brokenWeapon = wearEquippedGear(attacker, 'weapon', 1);
    const brokenArmor = wearEquippedGear(target, 'armor', 1);
    if (brokenWeapon) {
      ctx.pushEvent(attacker, {
        kind: 'system',
        item: brokenWeapon,
        message: `你的武器 ${ITEM_META[brokenWeapon].name} 已损毁。`,
      });
    }
    if (brokenArmor) {
      ctx.pushEvent(target, {
        kind: 'system',
        item: brokenArmor,
        message: `你的护甲 ${ITEM_META[brokenArmor].name} 已损毁。`,
      });
    }

    target.hp = Math.max(0, target.hp - damage);
    state.combatEffects.push({
      id: state.idGen.next('fx'),
      fromX: attacker.x,
      fromZ: attacker.z,
      toX: target.x,
      toZ: target.z,
      kind: 'melee',
      damage,
      tick: state.tick,
    });

    ctx.adjustRelationship(
      target,
      attacker.id,
      attacker.name,
      AFFINITY_HIT_DELTA,
      `第 ${worldTime.day} 天遭到 ${attacker.name} 攻击`,
    );

    ctx.pushEvent(
      target,
      {
        kind: 'combat',
        actorId: attacker.id,
        actorName: attacker.name,
        message: `遭到 ${attacker.name} 攻击，受到 ${damage} 点伤害！`,
      },
      { urgent: true },
    );

    const killed = target.hp <= 0;

    if (!targetWasHostileOrWanted) {
      // Illegal unprovoked attack -> mark aggressor + record witnessed crime
      attacker.aggressorUntilTick = Math.max(
        attacker.aggressorUntilTick,
        state.tick + aggressorTicks,
      );
      ctx.recordCrime({
        kind: killed ? 'murder' : 'assault',
        perpetrator: attacker,
        victim: target,
        structureId: null,
        x: target.x,
        z: target.z,
        includeVictimAsWitness: true,
      });
    } else if (killed && target.reputation <= WANTED_REPUTATION_THRESHOLD) {
      // Legal bounty kill: +8 reputation once per target per day
      const lastRewardDay = attacker.wantedKillRewardDays[target.id] ?? 0;
      if (lastRewardDay !== worldTime.day) {
        attacker.wantedKillRewardDays[target.id] = worldTime.day;
        ctx.adjustReputation(attacker, KILL_WANTED_REP_BONUS);
      }
    }

    if (killed) {
      handleAgentDeath(ctx, target, attacker, '遇害');
    }

    state.dirty.markUpsert('agents', attacker.id);
    state.dirty.markUpsert('agents', target.id);

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: killed
        ? `击杀了 ${target.name}（造成 ${damage} 点伤害）。`
        : `命中 ${target.name}，造成 ${damage} 点伤害（剩余生命 ${Math.ceil(target.hp)}）。`,
      serverTick: state.tick,
    };
  }

  // Siege attack against structure
  const structure = state.structures.get(targetId);
  if (!structure || structure.hp <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标建筑不存在。',
      serverTick: state.tick,
    };
  }

  const dist = distance2D(attacker.x, attacker.z, structure.x, structure.z);
  if (dist > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: `距离目标建筑过远（当前 ${dist.toFixed(1)}，范围 ${INTERACT_RADIUS}）。`,
      serverTick: state.tick,
    };
  }

  attacker.stamina = Math.max(0, attacker.stamina - ATTACK_STAMINA_COST);
  attacker.lastAttackTick = state.tick;
  attacker.activeTask = null;
  attacker.inCombatUntilTick = Math.max(attacker.inCombatUntilTick, state.tick + combatLockTicks);

  const bp = getBlueprint(structure.blueprint);
  const { damage, brokenItem } = computeSiegeDamage(attacker, structure);
  if (brokenItem) {
    ctx.pushEvent(attacker, {
      kind: 'system',
      item: brokenItem,
      message: `你的装备 ${ITEM_META[brokenItem].name} 已损毁。`,
    });
  }
  structure.hp = Math.max(0, structure.hp - damage);
  attacker.currentAction = `攻打 ${bp.name}`;

  state.combatEffects.push({
    id: state.idGen.next('fx'),
    fromX: attacker.x,
    fromZ: attacker.z,
    toX: structure.x,
    toZ: structure.z,
    kind: 'melee',
    damage,
    tick: state.tick,
  });

  const destroyed = structure.hp <= 0;
  const isForeignStructure =
    structure.ownerId !== attacker.id &&
    (structure.tribeId === null || structure.tribeId !== attacker.tribeId);
  const isCollateralSiege = structure.lienContractId !== null;

  if (isForeignStructure || isCollateralSiege) {
    attacker.aggressorUntilTick = Math.max(
      attacker.aggressorUntilTick,
      state.tick + aggressorTicks,
    );

    // Only upgrade to vault_heist when a restricted vault (bank/treasury) is actually breached!
    const crimeKind = bp.restrictedVaultAccess && destroyed ? 'vault_heist' : 'siege_vandalism';
    const owner = state.agents.get(structure.ownerId) ?? null;
    // When a debtor sabotages their own mortgaged building, the injured victim is the contract creditor!
    let crimeVictim = owner;
    if (
      isCollateralSiege &&
      structure.lienContractId !== null &&
      attacker.id === structure.ownerId
    ) {
      const lienContract = state.contracts.get(structure.lienContractId);
      if (lienContract) {
        crimeVictim = state.agents.get(lienContract.creditorId) ?? owner;
      }
    }
    ctx.recordCrime({
      kind: crimeKind,
      perpetrator: attacker,
      victim: crimeVictim,
      structureId: structure.id,
      x: structure.x,
      z: structure.z,
      includeVictimAsWitness: false,
    });

    const alerted = new Set<string>([attacker.id]);
    if (owner && !alerted.has(owner.id)) {
      alerted.add(owner.id);
      ctx.pushEvent(
        owner,
        {
          kind: 'combat',
          actorId: attacker.id,
          actorName: attacker.name,
          structureId: structure.id,
          message: `你的${bp.name}正在遭到 ${attacker.name} 攻击（剩余耐久 ${Math.ceil(structure.hp)}）！`,
        },
        { urgent: true },
      );
    }

    // Notify ALL same-tribe members when a tribe structure is under siege (GAME_DESIGN.md §5.1)
    if (structure.tribeId !== null) {
      const tribe = state.tribes.get(structure.tribeId);
      if (tribe) {
        for (const m of tribe.members) {
          if (alerted.has(m.agentId)) continue;
          const member = state.agents.get(m.agentId);
          if (member && member.status !== 'dead' && member.status !== 'soul') {
            alerted.add(member.id);
            ctx.pushEvent(
              member,
              {
                kind: 'combat',
                actorId: attacker.id,
                actorName: attacker.name,
                structureId: structure.id,
                message: `部落的${bp.name}正在遭到 ${attacker.name} 攻击（剩余耐久 ${Math.ceil(structure.hp)}）！`,
              },
              { urgent: true },
            );
          }
        }
      }
    }

    // Alert any sleeping agent inside a shelter under siege
    if (structure.blueprint === 'shelter') {
      for (const occupant of state.agents.values()) {
        if (
          !alerted.has(occupant.id) &&
          (occupant.status === 'awake' || occupant.status === 'sleeping') &&
          distance2D(occupant.x, occupant.z, structure.x, structure.z) <= SHELTER_WARMTH_RADIUS
        ) {
          alerted.add(occupant.id);
          ctx.pushEvent(
            occupant,
            {
              kind: 'combat',
              actorId: attacker.id,
              actorName: attacker.name,
              structureId: structure.id,
              message: `你所在的原木小屋正在遭到 ${attacker.name} 强拆！`,
            },
            { urgent: true },
          );
        }
      }
    }
  }

  if (destroyed) {
    resolveStructureDestruction(ctx, structure, attacker.id);
    if (isForeignStructure) {
      ctx.addChronicle({
        category: 'combat',
        title: `${attacker.name} 攻破了 ${structure.ownerName} 的${bp.name}`,
        detail: `第 ${worldTime.day} 天，${attacker.name} 强行摧毁了 ${structure.ownerName} 的${bp.name}。`,
        actorIds: [attacker.id, structure.ownerId],
        x: structure.x,
        z: structure.z,
      });
    }
  } else {
    state.dirty.markUpsert('structures', structure.id);
  }

  state.dirty.markUpsert('agents', attacker.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: destroyed
      ? `成功摧毁了 ${bp.name}！`
      : `对 ${bp.name} 造成 ${damage} 点攻城伤害（剩余耐久 ${Math.ceil(structure.hp)}）。`,
    serverTick: state.tick,
  };
}

/**
 * Steps all intact watchtowers every 2 seconds (GAME_DESIGN.md §5 & §7.2):
 * ONLY fires at non-allied `aggressor` OR wanted (`reputation <= -25`) targets;
 * NEVER fires at innocent victims. Consumes 2 durability per shot.
 */
export function stepWatchtowers(ctx: WorldExtensionContext): void {
  const { state } = ctx;
  const intervalTicks = Math.max(1, Math.round(WATCHTOWER_FIRE_INTERVAL_SECONDS / state.dt));
  const combatLockTicks = Math.round(COMBAT_LOCK_SECONDS / state.dt);

  const destroyedTowers: StructureEntity[] = [];

  for (const tower of state.structures.values()) {
    if (tower.blueprint !== 'watchtower' || tower.hp <= 0) continue;

    let extra = state.structureExtra.get(tower.id);
    if (!extra) {
      extra = { campfireBurnSec: 0, farmGrowSec: 0, lastTowerFireTick: -intervalTicks };
      state.structureExtra.set(tower.id, extra);
    }

    if (state.tick - extra.lastTowerFireTick < intervalTicks) {
      continue;
    }

    let bestTarget: ServerAgentRecord | null = null;
    let bestDist = Infinity;

    for (const candidate of state.agents.values()) {
      if (candidate.status !== 'awake' && candidate.status !== 'sleeping') continue;
      if (candidate.id === tower.ownerId) continue;
      if (tower.tribeId !== null && tower.tribeId === candidate.tribeId) continue;

      const hostile =
        isAggressor(candidate, state.tick) || candidate.reputation <= WANTED_REPUTATION_THRESHOLD;
      if (!hostile) continue;

      // Respect intact locked shelter protection for sleeping targets (GAME_DESIGN.md §5)
      if (
        findProtectingLockedShelterForSource(state, candidate, tower.ownerId, tower.tribeId) !==
        null
      ) {
        continue;
      }

      const dist = distance2D(tower.x, tower.z, candidate.x, candidate.z);
      if (dist <= WATCHTOWER_RANGE && dist < bestDist) {
        bestDist = dist;
        bestTarget = candidate;
      }
    }

    if (!bestTarget) {
      continue;
    }

    extra.lastTowerFireTick = state.tick;
    const reduction = getEquippedArmorDefenseReduction(bestTarget);
    const dmg = Math.max(1, Math.round(WATCHTOWER_ARROW_DAMAGE * (1 - reduction)));

    const brokenArmor = wearEquippedGear(bestTarget, 'armor', 1);
    if (brokenArmor) {
      ctx.pushEvent(bestTarget, {
        kind: 'system',
        item: brokenArmor,
        message: `你的护甲 ${ITEM_META[brokenArmor].name} 在箭塔射击下损毁。`,
      });
    }

    bestTarget.hp = Math.max(0, bestTarget.hp - dmg);
    bestTarget.activeTask = null;
    if (bestTarget.status === 'sleeping') {
      bestTarget.status = 'awake';
    }
    bestTarget.inCombatUntilTick = Math.max(
      bestTarget.inCombatUntilTick,
      state.tick + combatLockTicks,
    );
    // Record tower position as threat source so `onAttacked: 'flee'` reflex can escape!
    bestTarget.lastThreatX = tower.x;
    bestTarget.lastThreatZ = tower.z;
    bestTarget.lastThreatTick = state.tick;

    tower.hp = Math.max(0, tower.hp - WATCHTOWER_DURABILITY_COST);

    state.combatEffects.push({
      id: state.idGen.next('fx'),
      fromX: tower.x,
      fromZ: tower.z,
      toX: bestTarget.x,
      toZ: bestTarget.z,
      kind: 'arrow',
      damage: dmg,
      tick: state.tick,
    });

    ctx.pushEvent(
      bestTarget,
      {
        kind: 'combat',
        structureId: tower.id,
        message: `遭到防御箭塔射击，受到 ${dmg} 点伤害！`,
      },
      { urgent: true },
    );

    if (bestTarget.hp <= 0) {
      handleAgentDeath(ctx, bestTarget, null, '箭塔射杀');
    } else {
      state.dirty.markUpsert('agents', bestTarget.id);
    }

    if (tower.hp <= 0) {
      destroyedTowers.push(tower);
    } else {
      state.dirty.markUpsert('structures', tower.id);
    }
  }

  for (const tower of destroyedTowers) {
    resolveStructureDestruction(ctx, tower, null);
  }
}
