import {
  BANK_DEFAULT_REP_PENALTY,
  CONTRACT_MAX_OBLIGATION_QTY,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  distance2D,
  getBlueprint,
  type ActionResult,
  type BankState,
  type CurrencyCoinId,
  type StructureEntity,
} from '@world/shared';
import {
  addSlotToInventory,
  canFitWeightDelta,
  checkItemAvailability,
  countMatchingItems,
  takeMatchingItems,
} from './inventory.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const TRIBAL_BANK_LEADER_DEFAULT_REP_PENALTY = -10;

function ensureBankState(structure: StructureEntity): BankState {
  if (structure.bankState) {
    return structure.bankState;
  }
  const created: BankState = {
    bankId: structure.id,
    name: `${structure.ownerName}钱庄`,
    ownerId: structure.ownerId,
    tribeId: structure.tribeId,
    issuedSilverNotes: 0,
    issuedGoldNotes: 0,
    insolvent: false,
    defaultedAtTick: null,
  };
  structure.bankState = created;
  return created;
}

/** Returns physical coin reserve currently held inside a `bank` structure's vault inventory. */
export function getBankPhysicalReserve(
  bank: StructureEntity,
  denomination: CurrencyCoinId,
): number {
  return countMatchingItems(bank.inventory, { item: denomination, allowBoundGenesis: true });
}

/** Returns true when `bankId` refers to an intact, non-insolvent `bank` structure. */
export function isBankSolvent(state: WorldRuntimeState, bankId: string): boolean {
  const s = state.structures.get(bankId);
  if (!s || s.hp <= 0 || s.blueprint !== 'bank') {
    return false;
  }
  const bs = s.bankState;
  return bs !== null && bs !== undefined && !bs.insolvent;
}

/**
 * Deposits unbound physical `silver_coin` or `gold_coin` into an intact solvent `bank`
 * and issues equal unit-face-value transferable `banknote` units (GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 */
export function executeBankDeposit(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  coinItem: CurrencyCoinId,
  qty: number,
): ActionResult {
  const { state } = ctx;
  const bank = state.structures.get(structureId);
  if (!bank || bank.hp <= 0 || bank.blueprint !== 'bank') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标钱庄不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, bank.x, bank.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在钱庄 3.2 格范围内才能办理存币发票。',
      serverTick: state.tick,
    };
  }

  if (!Number.isInteger(qty) || qty < 1 || qty > CONTRACT_MAX_OBLIGATION_QTY) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: `存币数量必须为 1 至 ${CONTRACT_MAX_OBLIGATION_QTY} 的整数。`,
      serverTick: state.tick,
    };
  }

  const bankState = ensureBankState(bank);
  if (bankState.insolvent) {
    return {
      ok: false,
      code: ERROR_CODES.BANK_DEFAULT,
      message: `「${bankState.name}」已爆发挤兑违约倒闭，停止受理存款。`,
      serverTick: state.tick,
    };
  }

  // Strictly forbid depositing bound GENESIS coins into banks
  const coinAvail = checkItemAvailability(
    agent.inventory,
    {
      item: coinItem,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!coinAvail.ok) {
    return {
      ok: false,
      code: coinAvail.code,
      message: coinAvail.message,
      serverTick: state.tick,
    };
  }

  const bp = getBlueprint('bank');
  if (!canFitWeightDelta(bank.inventory, [{ item: coinItem, qty }], [], bp.storageCapacity)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: `${bankState.name} 金库容量已满（上限 ${bp.storageCapacity}），暂无法接收更多实体货币。`,
      serverTick: state.tick,
    };
  }

  if (
    !canFitWeightDelta(
      agent.inventory,
      [{ item: 'banknote', qty }],
      [{ item: coinItem, qty }],
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '签发银票后背包负重将超过上限。',
      serverTick: state.tick,
    };
  }

  const taken = takeMatchingItems(
    agent.inventory,
    {
      item: coinItem,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  for (const coinSlot of taken.taken) {
    addSlotToInventory(bank.inventory, coinSlot, state.idGen);
  }

  addSlotToInventory(
    agent.inventory,
    {
      item: 'banknote',
      qty,
      banknote: {
        bankId: bank.id,
        issuerName: bankState.name,
        issuerTribeId: bank.tribeId,
        denomination: coinItem,
        faceValue: 1,
      },
    },
    state.idGen,
  );

  if (coinItem === 'silver_coin') {
    bankState.issuedSilverNotes += qty;
  } else {
    bankState.issuedGoldNotes += qty;
  }

  state.dirty.markUpsert('structures', bank.id);
  state.dirty.markUpsert('agents', agent.id);

  const owner = state.agents.get(bank.ownerId);
  if (owner && owner.id !== agent.id) {
    ctx.pushEvent(
      owner,
      {
        kind: 'bank',
        actorId: agent.id,
        actorName: agent.name,
        structureId: bank.id,
        item: coinItem,
        qty,
        message: `${agent.name} 向你的「${bankState.name}」存入 ${ITEM_META[coinItem].name}×${qty}，已签发等额银票。`,
      },
      { urgent: false },
    );
  }

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向「${bankState.name}」存入 ${ITEM_META[coinItem].name}×${qty}，获得等额不记名银票。`,
    serverTick: state.tick,
  };
}

/**
 * Redeems circulating bearer `banknote`s issued by `structureId` back into physical coins
 * (GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 *
 * When physical vault reserves `< amount`, triggers an immediate **Bank Run Default (`BANK_DEFAULT`)**:
 * pays out remaining vault reserve (within carry weight), permanently marks `insolvent = true`,
 * penalizes owner reputation (`-25`, plus `-10` to tribal leader if distinct), broadcasts world-wide
 * bank-run news, and writes a permanent chronicle entry!
 */
export function executeBankRedeem(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  denomination: CurrencyCoinId,
  amount: number,
): ActionResult {
  const { state, worldTime } = ctx;
  const bank = state.structures.get(structureId);
  if (!bank || bank.hp <= 0 || bank.blueprint !== 'bank') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标钱庄不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, bank.x, bank.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在发行钱庄 3.2 格范围内才能兑付银票。',
      serverTick: state.tick,
    };
  }

  if (!Number.isInteger(amount) || amount < 1 || amount > CONTRACT_MAX_OBLIGATION_QTY) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: `兑付金额必须为 1 至 ${CONTRACT_MAX_OBLIGATION_QTY} 的整数。`,
      serverTick: state.tick,
    };
  }

  const bankState = ensureBankState(bank);

  const noteAvail = checkItemAvailability(
    agent.inventory,
    {
      item: 'banknote',
      bankId: bank.id,
      denomination,
      allowBoundGenesis: true,
    },
    amount,
  );
  if (!noteAvail.ok) {
    return {
      ok: false,
      code: ERROR_CODES.INSUFFICIENT_ITEMS,
      message: `你持有的「${bankState.name}」${ITEM_META[denomination].name}银票不足（需要 ${amount}）。`,
      serverTick: state.tick,
    };
  }

  const availableReserve = getBankPhysicalReserve(bank, denomination);

  // Already-insolvent liquidation path (F1):
  // Allow depositors to continue draining any remaining physical reserves (especially an untouched second currency)
  // down to 0 without re-triggering default penalties; reject with BANK_DEFAULT once vault reserve for denomination is 0.
  if (bankState.insolvent) {
    if (availableReserve <= 0) {
      return {
        ok: false,
        code: ERROR_CODES.BANK_DEFAULT,
        message: `「${bankState.name}」已破产违约且 ${ITEM_META[denomination].name} 金库储备已归零，无法继续兑付。`,
        serverTick: state.tick,
      };
    }

    const redeemQty = Math.min(amount, availableReserve);
    if (
      !canFitWeightDelta(
        agent.inventory,
        [{ item: denomination, qty: redeemQty }],
        [{ item: 'banknote', qty: redeemQty }],
        MAX_CARRY_WEIGHT,
      )
    ) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '清算兑付实体货币后背包负重将超过上限，请分批兑付或清理背包。',
        serverTick: state.tick,
      };
    }

    const burnedNotes = takeMatchingItems(
      agent.inventory,
      { item: 'banknote', bankId: bank.id, denomination, allowBoundGenesis: true },
      redeemQty,
    );
    const paidCoins = takeMatchingItems(
      bank.inventory,
      { item: denomination, allowBoundGenesis: true },
      redeemQty,
    );
    if (!burnedNotes.ok || !paidCoins.ok) {
      if (burnedNotes.ok) {
        for (const n of burnedNotes.taken) addSlotToInventory(agent.inventory, n, state.idGen);
      }
      return {
        ok: false,
        code: ERROR_CODES.BANK_DEFAULT,
        message: '清算兑付失败，请重试。',
        serverTick: state.tick,
      };
    }

    for (const c of paidCoins.taken) {
      addSlotToInventory(agent.inventory, c, state.idGen);
    }
    if (denomination === 'silver_coin') {
      bankState.issuedSilverNotes = Math.max(0, bankState.issuedSilverNotes - redeemQty);
    } else {
      bankState.issuedGoldNotes = Math.max(0, bankState.issuedGoldNotes - redeemQty);
    }
    state.dirty.markUpsert('structures', bank.id);
    state.dirty.markUpsert('agents', agent.id);

    if (redeemQty === amount) {
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `已从破产清算中的「${bankState.name}」足额兑回 ${ITEM_META[denomination].name}×${redeemQty}。`,
        serverTick: state.tick,
      };
    }
    return {
      ok: false,
      code: ERROR_CODES.BANK_DEFAULT,
      message: `已从破产清算中的「${bankState.name}」兑回剩余全部 ${ITEM_META[denomination].name}×${redeemQty}（该币种储备已清零，剩余 ${amount - redeemQty} 张银票无法兑付）。`,
      serverTick: state.tick,
    };
  }

  // Case 1: Solvent full redemption
  if (availableReserve >= amount) {
    if (
      !canFitWeightDelta(
        agent.inventory,
        [{ item: denomination, qty: amount }],
        [{ item: 'banknote', qty: amount }],
        MAX_CARRY_WEIGHT,
      )
    ) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '兑付实体货币后背包负重将超过上限，请分批兑付或清理背包。',
        serverTick: state.tick,
      };
    }

    const burnedNotes = takeMatchingItems(
      agent.inventory,
      { item: 'banknote', bankId: bank.id, denomination, allowBoundGenesis: true },
      amount,
    );
    if (!burnedNotes.ok) {
      return {
        ok: false,
        code: burnedNotes.code,
        message: burnedNotes.message,
        serverTick: state.tick,
      };
    }

    const paidCoins = takeMatchingItems(
      bank.inventory,
      { item: denomination, allowBoundGenesis: true },
      amount,
    );
    if (!paidCoins.ok) {
      // Defensive rollback of notes if vault coins vanished
      for (const n of burnedNotes.taken) {
        addSlotToInventory(agent.inventory, n, state.idGen);
      }
      return {
        ok: false,
        code: paidCoins.code,
        message: paidCoins.message,
        serverTick: state.tick,
      };
    }

    for (const c of paidCoins.taken) {
      addSlotToInventory(agent.inventory, c, state.idGen);
    }

    if (denomination === 'silver_coin') {
      bankState.issuedSilverNotes = Math.max(0, bankState.issuedSilverNotes - amount);
    } else {
      bankState.issuedGoldNotes = Math.max(0, bankState.issuedGoldNotes - amount);
    }

    state.dirty.markUpsert('structures', bank.id);
    state.dirty.markUpsert('agents', agent.id);

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已从「${bankState.name}」足额兑付 ${ITEM_META[denomination].name}×${amount}。`,
      serverTick: state.tick,
    };
  }

  // Case 2: BANK RUN DEFAULT (reserve < amount)
  // F1: Forbid bank owner from deliberately triggering self-default to freeze depositors!
  if (agent.id === bank.ownerId) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '钱庄东家本人禁止在准备金不足时挤兑自家钱庄触发恶意破产。',
      serverTick: state.tick,
    };
  }

  // Require redeemer to be able to carry all remaining `availableReserve` so zero coins are stranded
  // and the chronicle records the exact true vault reserve!
  if (
    availableReserve > 0 &&
    !canFitWeightDelta(
      agent.inventory,
      [{ item: denomination, qty: availableReserve }],
      [{ item: 'banknote', qty: availableReserve }],
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: `背包剩余负重不足以承接金库全部残余准备金（${availableReserve} 枚 ${ITEM_META[denomination].name}），请清理背包后再行挤兑。`,
      serverTick: state.tick,
    };
  }

  const payableQty = availableReserve;
  if (payableQty > 0) {
    const burnedNotes = takeMatchingItems(
      agent.inventory,
      { item: 'banknote', bankId: bank.id, denomination, allowBoundGenesis: true },
      payableQty,
    );
    const paidCoins = takeMatchingItems(
      bank.inventory,
      { item: denomination, allowBoundGenesis: true },
      payableQty,
    );
    if (burnedNotes.ok && paidCoins.ok) {
      for (const c of paidCoins.taken) {
        addSlotToInventory(agent.inventory, c, state.idGen);
      }
      if (denomination === 'silver_coin') {
        bankState.issuedSilverNotes = Math.max(0, bankState.issuedSilverNotes - payableQty);
      } else {
        bankState.issuedGoldNotes = Math.max(0, bankState.issuedGoldNotes - payableQty);
      }
    }
  }

  // Mark permanent insolvency
  bankState.insolvent = true;
  bankState.defaultedAtTick = state.tick;

  // Penalize bank owner (-25 rep), and distinct tribal leader (-10 rep) ONLY when owner is a tribe officer (elder),
  // preventing a regular tribe member from framing an innocent leader with shell banks (F3)!
  const owner = state.agents.get(bank.ownerId);
  if (owner) {
    ctx.adjustReputation(owner, BANK_DEFAULT_REP_PENALTY);
    ctx.addMemory(owner, {
      kind: 'achievement',
      importance: 10,
      summary: `第 ${worldTime.day} 天，我名下的「${bankState.name}」因准备金不足爆发挤兑违约（缺口 ${amount - payableQty} ${ITEM_META[denomination].name}）。`,
      relatedAgentId: agent.id,
    });
    ctx.pushEvent(
      owner,
      {
        kind: 'bank',
        actorId: agent.id,
        actorName: agent.name,
        structureId: bank.id,
        item: denomination,
        qty: amount - payableQty,
        message: `警报！${agent.name} 挤兑「${bankState.name}」，金库准备金不足，钱庄已破产违约（声誉 ${BANK_DEFAULT_REP_PENALTY}）！`,
      },
      { urgent: true },
    );
  }

  if (bank.tribeId !== null && owner?.tribeRole === 'elder') {
    const tribe = state.tribes.get(bank.tribeId);
    if (tribe && tribe.leaderId !== bank.ownerId) {
      const tribeLeader = state.agents.get(tribe.leaderId);
      if (tribeLeader) {
        ctx.adjustReputation(tribeLeader, TRIBAL_BANK_LEADER_DEFAULT_REP_PENALTY);
        ctx.pushEvent(
          tribeLeader,
          {
            kind: 'bank',
            actorId: agent.id,
            actorName: agent.name,
            structureId: bank.id,
            message: `部落长老经营的「${bankState.name}」爆发挤兑违约倒闭，首领信用受损（声誉 ${TRIBAL_BANK_LEADER_DEFAULT_REP_PENALTY}）！`,
          },
          { urgent: true },
        );
      }
    }
  }

  // World-wide public broadcast & permanent chronicle
  const shortfall = amount - payableQty;
  const broadcastMsg = `金融风暴！「${bankState.name}」遭遇 ${agent.name} 挤兑，准备金枯竭宣告破产违约（仅兑付 ${payableQty}/${amount} ${ITEM_META[denomination].name}）！`;
  for (const citizen of state.agents.values()) {
    if (citizen.status !== 'awake') continue;
    if (citizen.id === bank.ownerId) continue;
    ctx.pushEvent(
      citizen,
      {
        kind: 'bank',
        actorId: bank.ownerId,
        actorName: bank.ownerName,
        structureId: bank.id,
        item: denomination,
        qty: shortfall,
        message: broadcastMsg,
      },
      { urgent: false },
    );
  }

  ctx.addChronicle({
    category: 'bank',
    title: `「${bankState.name}」爆发挤兑违约`,
    detail: `第 ${worldTime.day} 天，${agent.name} 持票向 ${bank.ownerName} 的「${bankState.name}」兑付 ${amount} ${ITEM_META[denomination].name}，但金库实有准备金仅余 ${availableReserve} 枚；钱庄宣布破产违约，剩余未兑付银票沦为违约凭证。`,
    actorIds: bank.ownerId === agent.id ? [agent.id] : [bank.ownerId, agent.id],
    x: bank.x,
    z: bank.z,
  });

  state.dirty.markUpsert('structures', bank.id);
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: false,
    code: ERROR_CODES.BANK_DEFAULT,
    message: `挤兑违约！「${bankState.name}」准备金不足，仅抢兑回 ${payableQty}/${amount} ${ITEM_META[denomination].name}，剩余 ${shortfall} 张银票已违约作废。`,
    serverTick: state.tick,
  };
}

/**
 * Handles R5 destruction settlement (`hp <= 0`) of a `bank` structure (GAME_DESIGN.md §6.3):
 * `combat.ts` has already dropped 70% of vault reserves to a `loot_` bag & burned 30% to `rubbleBurned`.
 * Marks `bankState.insolvent = true` and records a permanent default chronicle so circulating banknotes
 * remain as historical defaulted paper.
 */
export function onBankStructureDestroyed(
  ctx: WorldExtensionContext,
  structure: StructureEntity,
  attackerId: string | null,
): void {
  if (structure.blueprint !== 'bank' || !structure.bankState) {
    return;
  }
  const { state, worldTime } = ctx;
  const bs = structure.bankState;
  const hadOutstanding = bs.issuedSilverNotes > 0 || bs.issuedGoldNotes > 0;

  if (!bs.insolvent) {
    bs.insolvent = true;
    bs.defaultedAtTick = state.tick;
    if (hadOutstanding || structure.hp <= 0) {
      const attacker = attackerId ? state.agents.get(attackerId) : null;
      ctx.addChronicle({
        category: 'bank',
        title: `「${bs.name}」毁灭与银票违约`,
        detail: `第 ${worldTime.day} 天，${attacker ? `${attacker.name} 攻毁了` : '风化坍塌摧毁了'} ${structure.ownerName} 的「${bs.name}」，流通中尚未兑付的银票（${bs.issuedSilverNotes} 银 / ${bs.issuedGoldNotes} 金）正式违约作废。`,
        actorIds: attacker ? [attacker.id, structure.ownerId] : [structure.ownerId],
        x: structure.x,
        z: structure.z,
      });
    }
  }
}
