import {
  CARAVAN_GOLD_SILVER_ANCHOR,
  COLLATERAL_DESTROYED_ACCOMPLICE_REP_PENALTY,
  COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY,
  CONTRACT_DEFAULT_REP_PENALTY,
  CONTRACT_MAX_DUE_DAYS,
  CONTRACT_MAX_LOAN_MULTIPLIER,
  CONTRACT_MAX_OBLIGATION_QTY,
  CONTRACT_MIN_DUE_DAYS,
  CONTRACT_TERMS_MAX_LENGTH,
  DAY_DURATION_SECONDS,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  MAX_STRUCTURES_PER_AGENT,
  TRADE_OFFER_COOLDOWN_SECONDS,
  canAccessVaultStructure,
  distance2D,
  getBlueprint,
  getBlueprintLeaveOwnership,
  sanitizeWorldText,
  type ActionResult,
  type ContractCollateral,
  type ContractEntity,
  type ContractKind,
  type ErrorCode,
  type InventorySlot,
  type ItemId,
  type StructureEntity,
} from '@world/shared';
import {
  addSlotToInventory,
  autoEquipBestGear,
  canFitWeightDelta,
  checkItemAvailability,
  cloneSlot,
  compactInventory,
  getCarryWeight,
  recordCoinBurned,
  syncEquippedPointers,
  takeMatchingItems,
} from './inventory.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const MAX_PENDING_CONTRACTS_PER_CREATOR = 10;
const PAYOUT_ESCROW_PREFIX = 'payout:';

export function getContractPayoutEscrowKey(contractId: string): string {
  return `${PAYOUT_ESCROW_PREFIX}${contractId}`;
}

/** Transfers as many whole units as fit within `maxWeight` from `source` into `dest`, returning units moved. */
function drainSlotsIntoTarget(
  source: InventorySlot[],
  dest: InventorySlot[],
  maxWeight: number,
  idGen: WorldRuntimeState['idGen'],
): number {
  let movedUnits = 0;
  const remaining: InventorySlot[] = [];
  for (const slot of source) {
    if (slot.qty <= 0) continue;
    if (canFitWeightDelta(dest, [slot], [], maxWeight)) {
      addSlotToInventory(dest, slot, idGen);
      movedUnits += slot.qty;
      continue;
    }
    const unitWeight = ITEM_META[slot.item].weight;
    const room = Math.max(0, maxWeight - getCarryWeight(dest));
    const takeQty =
      unitWeight > 0 ? Math.min(slot.qty, Math.floor((room + 1e-6) / unitWeight)) : slot.qty;
    if (takeQty > 0) {
      const part = cloneSlot(slot);
      part.qty = takeQty;
      addSlotToInventory(dest, part, idGen);
      movedUnits += takeQty;
      const left = cloneSlot(slot);
      left.qty = slot.qty - takeQty;
      if (left.qty > 0) remaining.push(left);
    } else {
      remaining.push(slot);
    }
  }
  source.length = 0;
  source.push(...remaining);
  return movedUnits;
}

/**
 * Conservative silver-equivalent valuation table anchored to `CARAVAN_REFERENCE_OFFERS` & recipes.
 * Used for anti-scam 3× repayment cap enforcement across physical coins and items (#18/#39/F2).
 */
const REFERENCE_ITEM_SILVER_VALUE: Record<ItemId, number> = {
  // Materials
  wood: 2,
  stone: 2,
  wheat: 2,
  fur: 4,
  iron: 4,
  silver_ore: 6,
  gold_ore: 25,
  // Currencies
  silver_coin: 1,
  gold_coin: CARAVAN_GOLD_SILVER_ANCHOR,
  banknote: 1,
  // Food
  berry: 2,
  raw_meat: 3,
  cooked_meat: 4,
  bread: 5,
  spiced_ration: 8,
  // Tools
  stone_pickaxe: 12,
  iron_pickaxe: 20,
  steel_pickaxe: 35,
  // Weapons
  wood_club: 10,
  stone_spear: 14,
  iron_sword: 24,
  tempered_blade: 65,
  // Armor
  fur_cloak: 18,
  iron_armor: 32,
  caravan_parka: 50,
};

function countOwnedStructures(state: WorldRuntimeState, agentId: string): number {
  let count = 0;
  for (const s of state.structures.values()) {
    if (s.hp > 0 && s.ownerId === agentId) count += 1;
  }
  return count;
}

/**
 * Validates anti-scam 3× repayment cap across physical coins & items (#18/#39/F2).
 * Prevents `1 wood -> 10,000 silver_coin` and cross-currency scams.
 */
function validatePrincipalRepaymentCap(
  principalItem: ItemId,
  principalQty: number,
  obligationItem: ItemId,
  obligationQty: number,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  const principalSilverVal = principalQty * REFERENCE_ITEM_SILVER_VALUE[principalItem];
  const obligationSilverVal = obligationQty * REFERENCE_ITEM_SILVER_VALUE[obligationItem];
  if (obligationSilverVal > principalSilverVal * CONTRACT_MAX_LOAN_MULTIPLIER) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `契约履约估值（${obligationSilverVal} 银）超出本金估值（${principalSilverVal} 银）的 ${CONTRACT_MAX_LOAN_MULTIPLIER} 倍安全上限。`,
    };
  }
  return { ok: true };
}

function validateCollateralOwnership(
  state: WorldRuntimeState,
  debtor: ServerAgentRecord,
  collateral: ContractCollateral,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  if (collateral.kind === 'structure') {
    const struct = state.structures.get(collateral.structureId);
    if (!struct || struct.hp <= 0) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '抵押建筑不存在。',
      };
    }
    if (struct.ownerId !== debtor.id) {
      return {
        ok: false,
        code: ERROR_CODES.CONTRACT_INVALID_TERMS,
        message: '抵押建筑必须归签署方（债务人）合法所有。',
      };
    }
    // F3: Forbid mortgaging boundary_stone (territorial cap/spacing bypass), bank (poisoned depositor liability),
    // or ANY tribe-owned public/civic structure (prevents leader stealing tribe treasury via leave_tribe!).
    if (struct.blueprint === 'boundary_stone') {
      return {
        ok: false,
        code: ERROR_CODES.CONTRACT_INVALID_TERMS,
        message: '领地界碑关乎势力边界与间距限制，禁止作为契约抵押品。',
      };
    }
    if (struct.blueprint === 'bank') {
      return {
        ok: false,
        code: ERROR_CODES.CONTRACT_INVALID_TERMS,
        message: '钱庄承载第三方储户银票负债，禁止作为契约抵押品。',
      };
    }
    if (struct.tribeId !== null && getBlueprintLeaveOwnership(struct.blueprint) === 'tribe') {
      return {
        ok: false,
        code: ERROR_CODES.CONTRACT_INVALID_TERMS,
        message: '部落公有设施（含部落金库、交易所、城防设施等）禁止作为私人契约抵押品。',
      };
    }
    if (struct.lienContractId !== null) {
      return {
        ok: false,
        code: ERROR_CODES.COLLATERAL_LOCKED,
        message: '目标建筑已存在未解除的契约抵押留置，不可重复抵押。',
      };
    }
    return { ok: true };
  }

  // F2: Uniformly forbid unanchored `banknote` as item collateral (lacks bankId/denomination pinning)
  if (collateral.item === 'banknote') {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '银票含钱庄信用与面额差异，不可作为契约质押品，请先兑回实体币或以实物抵押。',
    };
  }

  const avail = checkItemAvailability(
    debtor.inventory,
    {
      item: collateral.item,
      slotId: collateral.slotId,
      allowBoundGenesis: false,
      activeSurvivalSec: debtor.activeSurvivalSec,
    },
    collateral.qty,
  );
  if (!avail.ok) {
    return { ok: false, code: avail.code, message: avail.message };
  }
  return { ok: true };
}

function syncForeclosedStructure(
  state: WorldRuntimeState,
  struct: StructureEntity,
  newOwner: ServerAgentRecord,
): void {
  struct.ownerId = newOwner.id;
  struct.ownerName = newOwner.name;
  struct.tribeId = newOwner.tribeId;
  struct.lienContractId = null;

  if (struct.bankState) {
    struct.bankState.ownerId = newOwner.id;
    struct.bankState.tribeId = newOwner.tribeId;
  }
  if (struct.lawId) {
    const law = state.laws.get(struct.lawId);
    if (law) {
      law.tribeId = newOwner.tribeId;
      state.dirty.markUpsert('laws', law.id);
    }
  }
  if (struct.blueprint === 'shop_stall' && struct.shopListings && struct.shopListings.length > 0) {
    struct.shopListings.length = 0;
  }
  state.dirty.markUpsert('structures', struct.id);
}

/** Finds creditor-accessible vaults (`bank`/`treasury`) within `INTERACT_RADIUS` sorted deterministically. */
function findNearbyCreditorVaults(
  state: WorldRuntimeState,
  debtor: ServerAgentRecord,
  creditorId: string,
  creditor: ServerAgentRecord | null,
): StructureEntity[] {
  const matches: Array<{ s: StructureEntity; dist: number }> = [];
  for (const s of state.structures.values()) {
    if ((s.blueprint !== 'bank' && s.blueprint !== 'treasury') || s.hp <= 0) continue;
    const belongsToCreditor =
      s.ownerId === creditorId ||
      (creditor !== null &&
        canAccessVaultStructure(s, creditor.id, creditor.tribeId, creditor.tribeRole));
    if (!belongsToCreditor) continue;
    const d = distance2D(debtor.x, debtor.z, s.x, s.z);
    if (d <= INTERACT_RADIUS) {
      matches.push({ s, dist: d });
    }
  }
  matches.sort((a, b) => {
    if (Math.abs(a.dist - b.dist) > 1e-6) return a.dist - b.dist;
    return a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0;
  });
  return matches.map((m) => m.s);
}

function creditorHasAnyIntactVault(
  state: WorldRuntimeState,
  creditorId: string,
  creditor: ServerAgentRecord | null,
): boolean {
  for (const s of state.structures.values()) {
    if ((s.blueprint !== 'bank' && s.blueprint !== 'treasury') || s.hp <= 0) continue;
    if (
      s.ownerId === creditorId ||
      (creditor !== null &&
        canAccessVaultStructure(s, creditor.id, creditor.tribeId, creditor.tribeRole))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Drafts a structured written contract (`contract_create`, GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 * Creator is `creditor`; `counterpartyId` is `debtor`. Enforces 10s cooldown, `dueDay` bounds
 * (`day+1..day+30`), required principal for `loan`, required collateral for `collateral`,
 * collateral ownership & lien checks, and full 3× anti-scam valuation.
 */
export function executeContractCreate(
  ctx: WorldExtensionContext,
  creditor: ServerAgentRecord,
  input: {
    counterpartyId: string;
    kind: ContractKind;
    termsText: string;
    principalItem?: ItemId;
    principalQty?: number;
    obligationItem: ItemId;
    obligationQty: number;
    dueDay: number;
    collateral?: ContractCollateral;
  },
): ActionResult {
  const { state, worldTime } = ctx;

  // P2-3: 10s cooldown matching `trade_offer` to prevent urgent-wake spam
  const cooldownTicks = Math.max(1, Math.round(TRADE_OFFER_COOLDOWN_SECONDS / state.dt));
  if (state.tick - creditor.lastContractCreateTick < cooldownTicks) {
    return {
      ok: false,
      code: ERROR_CODES.RATE_LIMITED,
      message: `起草契约过于频繁，请间隔至少 ${TRADE_OFFER_COOLDOWN_SECONDS} 秒。`,
      serverTick: state.tick,
    };
  }

  const debtor = state.agents.get(input.counterpartyId);
  if (!debtor) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '契约对方公民不存在。',
      serverTick: state.tick,
    };
  }
  if (debtor.id === creditor.id) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '禁止与自己签订书面契约。',
      serverTick: state.tick,
    };
  }
  if (debtor.status !== 'awake') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '对方当前未处于清醒状态，无法起草契约。',
      serverTick: state.tick,
    };
  }
  if (distance2D(creditor.x, creditor.z, debtor.x, debtor.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在对方 3.2 格范围内才能当面起草书面契约。',
      serverTick: state.tick,
    };
  }

  // Pending contract spam cap
  let pendingCount = 0;
  for (const c of state.contracts.values()) {
    if (c.creditorId === creditor.id && c.status === 'pending') {
      pendingCount += 1;
    }
  }
  if (pendingCount >= MAX_PENDING_CONTRACTS_PER_CREATOR) {
    return {
      ok: false,
      code: ERROR_CODES.TRADE_LIMIT,
      message: `你发起的待签署契约已达上限（${MAX_PENDING_CONTRACTS_PER_CREATOR} 份）。`,
      serverTick: state.tick,
    };
  }

  // Due day range check: day + 1 <= dueDay <= day + 30
  const minDueDay = worldTime.day + CONTRACT_MIN_DUE_DAYS;
  const maxDueDay = worldTime.day + CONTRACT_MAX_DUE_DAYS;
  if (!Number.isInteger(input.dueDay) || input.dueDay < minDueDay || input.dueDay > maxDueDay) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `到期日 dueDay 必须介于第 ${minDueDay} 天至第 ${maxDueDay} 天之间。`,
      serverTick: state.tick,
    };
  }

  if (
    !Number.isInteger(input.obligationQty) ||
    input.obligationQty < 1 ||
    input.obligationQty > CONTRACT_MAX_OBLIGATION_QTY
  ) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `履约数量必须在 1 至 ${CONTRACT_MAX_OBLIGATION_QTY} 之间。`,
      serverTick: state.tick,
    };
  }

  // F2: Require principal for `loan` & require collateral for `collateral`
  const hasPrincipal = input.principalItem !== undefined && input.principalQty !== undefined;
  if (input.kind === 'loan' && !hasPrincipal) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message:
        '借贷契约 (loan) 必须指定实际本金 (principalItem / principalQty)，禁止零本金高利贷。',
      serverTick: state.tick,
    };
  }
  if (input.kind === 'collateral' && !input.collateral) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '抵押担保契约 (collateral) 必须登记抵押品 (collateral)。',
      serverTick: state.tick,
    };
  }

  // F2: Uniformly forbid unanchored `banknote` as principal or obligation (use physical coins or trade_offer!)
  if (input.obligationItem === 'banknote' || input.principalItem === 'banknote') {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message:
        '银票含钱庄信用与面额差异，不可作为契约本金或履约标的；请使用实体银/金币、实物，或通过 trade_offer 显式指定 bankId 交换。',
      serverTick: state.tick,
    };
  }

  const cleanTerms = sanitizeWorldText(input.termsText, CONTRACT_TERMS_MAX_LENGTH);
  if (cleanTerms.length === 0) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '契约条款说明清洗后不能为空。',
      serverTick: state.tick,
    };
  }

  // Validate principal availability + enhanced 3× valuation cap
  if (hasPrincipal) {
    const pItem = input.principalItem!;
    const pQty = input.principalQty!;
    const avail = checkItemAvailability(
      creditor.inventory,
      { item: pItem, allowBoundGenesis: false, activeSurvivalSec: creditor.activeSurvivalSec },
      pQty,
    );
    if (!avail.ok) {
      return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
    }
    const capCheck = validatePrincipalRepaymentCap(
      pItem,
      pQty,
      input.obligationItem,
      input.obligationQty,
    );
    if (!capCheck.ok) {
      return { ok: false, code: capCheck.code, message: capCheck.message, serverTick: state.tick };
    }
  }

  // Validate collateral ownership, restrictions & absence of existing lien
  if (input.collateral) {
    const colCheck = validateCollateralOwnership(state, debtor, input.collateral);
    if (!colCheck.ok) {
      return { ok: false, code: colCheck.code, message: colCheck.message, serverTick: state.tick };
    }
  }

  const contract: ContractEntity = {
    id: state.idGen.next('ctr'),
    kind: input.kind,
    creditorId: creditor.id,
    creditorName: creditor.name,
    debtorId: debtor.id,
    debtorName: debtor.name,
    termsText: cleanTerms,
    principalItem: hasPrincipal ? input.principalItem! : null,
    principalQty: hasPrincipal ? input.principalQty! : 0,
    obligationItem: input.obligationItem,
    obligationQty: input.obligationQty,
    paidQty: 0,
    dueDay: input.dueDay,
    collateral: input.collateral ? { ...input.collateral } : null,
    status: 'pending',
    createdTick: state.tick,
    signedTick: null,
    resolvedTick: null,
  };

  creditor.lastContractCreateTick = state.tick;
  state.contracts.set(contract.id, contract);
  state.dirty.markUpsert('contracts', contract.id);
  state.dirty.markUpsert('agents', creditor.id);

  ctx.pushEvent(
    debtor,
    {
      kind: 'contract',
      actorId: creditor.id,
      actorName: creditor.name,
      message: `${creditor.name} 向你发起了 ${contract.kind} 契约 (${contract.id})：${contract.principalItem ? `本金 ${ITEM_META[contract.principalItem].name}×${contract.principalQty}，` : ''}须于第 ${contract.dueDay} 天前履约 ${ITEM_META[contract.obligationItem].name}×${contract.obligationQty}${contract.collateral ? '（含抵押担保）' : ''}。请核对 activeContracts 结构化字段后决定是否 contract_sign。`,
    },
    { urgent: true },
  );

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向 ${debtor.name} 发起书面契约 (${contract.id})，等待对方当面签署。`,
    serverTick: state.tick,
  };
}

/**
 * Signs & activates a pending contract (`contract_sign`, GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 * Atomically transfers principal (creditor -> debtor) and escrows item collateral or stamps
 * `structure.lienContractId = contract.id` (blocking demolish & tribe reassignment).
 */
export function executeContractSign(
  ctx: WorldExtensionContext,
  debtor: ServerAgentRecord,
  contractId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const contract = state.contracts.get(contractId);
  if (!contract || contract.status !== 'pending') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标待签契约不存在或已失效。',
      serverTick: state.tick,
    };
  }

  if (contract.debtorId !== debtor.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '仅契约指定的签署方（债务人）可签署此契约。',
      serverTick: state.tick,
    };
  }

  if (worldTime.day >= contract.dueDay) {
    contract.status = 'cancelled';
    contract.resolvedTick = state.tick;
    state.dirty.markUpsert('contracts', contract.id);
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '该契约已临近或超过到期日，自动作废。',
      serverTick: state.tick,
    };
  }

  const creditor = state.agents.get(contract.creditorId);
  if (!creditor || creditor.status !== 'awake') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '债权人当前不在清醒状态，无法当面签署交割。',
      serverTick: state.tick,
    };
  }

  if (distance2D(debtor.x, debtor.z, creditor.x, creditor.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须靠近债权人 3.2 格范围内才能签署契约。',
      serverTick: state.tick,
    };
  }

  // Re-validate principal availability + 3× cap
  if (contract.principalItem !== null && contract.principalQty > 0) {
    if (contract.principalItem === 'banknote') {
      return {
        ok: false,
        code: ERROR_CODES.CONTRACT_INVALID_TERMS,
        message: '银票不可作为契约本金。',
        serverTick: state.tick,
      };
    }
    const avail = checkItemAvailability(
      creditor.inventory,
      {
        item: contract.principalItem,
        allowBoundGenesis: false,
        activeSurvivalSec: creditor.activeSurvivalSec,
      },
      contract.principalQty,
    );
    if (!avail.ok) {
      return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
    }
    const capCheck = validatePrincipalRepaymentCap(
      contract.principalItem,
      contract.principalQty,
      contract.obligationItem,
      contract.obligationQty,
    );
    if (!capCheck.ok) {
      return { ok: false, code: capCheck.code, message: capCheck.message, serverTick: state.tick };
    }
  }

  // Re-validate collateral ownership & lien availability
  if (contract.collateral) {
    const colCheck = validateCollateralOwnership(state, debtor, contract.collateral);
    if (!colCheck.ok) {
      return { ok: false, code: colCheck.code, message: colCheck.message, serverTick: state.tick };
    }
  }

  // Verify debtor carry weight after receiving principal and depositing item collateral
  const principalAdded =
    contract.principalItem !== null && contract.principalQty > 0
      ? [{ item: contract.principalItem, qty: contract.principalQty }]
      : [];
  const collateralRemoved =
    contract.collateral?.kind === 'item'
      ? [{ item: contract.collateral.item, qty: contract.collateral.qty }]
      : [];
  if (!canFitWeightDelta(debtor.inventory, principalAdded, collateralRemoved, MAX_CARRY_WEIGHT)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '接收契约本金后你的背包负重将超过上限。',
      serverTick: state.tick,
    };
  }

  // Atomic execution phase: extract principal & item collateral first, then apply!
  let principalSlots: InventorySlot[] = [];
  const prevCreditorTool = creditor.equippedToolSlotId;
  if (contract.principalItem !== null && contract.principalQty > 0) {
    const takenPrincipal = takeMatchingItems(
      creditor.inventory,
      {
        item: contract.principalItem,
        allowBoundGenesis: false,
        activeSurvivalSec: creditor.activeSurvivalSec,
      },
      contract.principalQty,
    );
    if (!takenPrincipal.ok) {
      return {
        ok: false,
        code: takenPrincipal.code,
        message: takenPrincipal.message,
        serverTick: state.tick,
      };
    }
    principalSlots = takenPrincipal.taken;
  }

  let escrowSlots: InventorySlot[] = [];
  const prevDebtorTool = debtor.equippedToolSlotId;
  if (contract.collateral?.kind === 'item') {
    const col = contract.collateral;
    const takenCol = takeMatchingItems(
      debtor.inventory,
      {
        item: col.item,
        slotId: col.slotId,
        allowBoundGenesis: false,
        activeSurvivalSec: debtor.activeSurvivalSec,
      },
      col.qty,
    );
    if (!takenCol.ok) {
      // Roll back principal to creditor defensively
      for (const s of principalSlots) {
        addSlotToInventory(creditor.inventory, s, state.idGen);
      }
      return {
        ok: false,
        code: takenCol.code,
        message: takenCol.message,
        serverTick: state.tick,
      };
    }
    escrowSlots = takenCol.taken;
  }

  // Deliver principal to debtor
  for (const s of principalSlots) {
    addSlotToInventory(debtor.inventory, s, state.idGen);
  }
  syncEquippedPointers(creditor);
  if (
    creditor.activeTask?.kind === 'gather' &&
    prevCreditorTool !== null &&
    creditor.equippedToolSlotId !== prevCreditorTool
  ) {
    creditor.activeTask = null;
  }
  syncEquippedPointers(debtor);
  if (
    debtor.activeTask?.kind === 'gather' &&
    prevDebtorTool !== null &&
    debtor.equippedToolSlotId !== prevDebtorTool
  ) {
    debtor.activeTask = null;
  }
  if (debtor.standingOrders.autoEquipBestGear) {
    autoEquipBestGear(debtor);
  }

  // Lock collateral (engine escrow OR structure lienContractId)
  if (escrowSlots.length > 0) {
    state.contractEscrow.set(contract.id, escrowSlots.map(cloneSlot));
    state.dirty.markMeta();
  }
  if (contract.collateral?.kind === 'structure') {
    const struct = state.structures.get(contract.collateral.structureId);
    if (struct) {
      struct.lienContractId = contract.id;
      state.dirty.markUpsert('structures', struct.id);
    }
  }

  contract.status = 'active';
  contract.signedTick = state.tick;
  state.dirty.markUpsert('contracts', contract.id);
  state.dirty.markUpsert('agents', creditor.id);
  state.dirty.markUpsert('agents', debtor.id);

  ctx.adjustRelationship(creditor, debtor.id, debtor.name, 6, '签署商业合作契约');
  ctx.adjustRelationship(debtor, creditor.id, creditor.name, 6, '签署商业合作契约');

  ctx.pushEvent(
    creditor,
    {
      kind: 'contract',
      actorId: debtor.id,
      actorName: debtor.name,
      message: `${debtor.name} 已正式签署契约 (${contract.id})，契约生效（到期日第 ${contract.dueDay} 天）。`,
    },
    { urgent: false },
  );

  ctx.addChronicle({
    category: 'contract',
    title: `${creditor.name} 与 ${debtor.name} 缔结书面契约`,
    detail: `第 ${worldTime.day} 天，双方签署 ${contract.kind} 契约 (${contract.id})，约定第 ${contract.dueDay} 天前履约 ${ITEM_META[contract.obligationItem].name}×${contract.obligationQty}${contract.collateral ? '（已登记抵押担保）' : ''}。`,
    actorIds: [creditor.id, debtor.id],
    x: debtor.x,
    z: debtor.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已正式签署契约 (${contract.id})，请于第 ${contract.dueDay} 天前完成履约。`,
    serverTick: state.tick,
  };
}

/**
 * Pays partial or full obligation on an active (or defaulted-before-seizure) contract
 * (`contract_fulfill`, PROTOCOL.md §1.3).
 * F4 anti-refusal delivery priority:
 * 1. Nearby awake/sleeping creditor (<= 3.2) if carry weight fits (`MAX_CARRY_WEIGHT`);
 * 2. Nearby creditor-owned/accessible `bank` or `treasury` (<= 3.2) with remaining `storageCapacity`;
 * 3. Safe Engine Settlement Escrow (`payout:<contractId>`) when creditor is physically present (<= 3.2)
 *    but deliberately overweight, OR debtor walked to creditor's full vault (<= 3.2), OR creditor is
 *    `dead`/`soul` with NO intact `bank`/`treasury` anywhere on the map!
 *    Prevents creditor refusal-forced defaults, prevents debtor stealing back a dropped loot bag,
 *    never overflows weight caps, auto-delivers via `stepContractPayouts`, and maintains exact conservation.
 */
export function executeContractFulfill(
  ctx: WorldExtensionContext,
  debtor: ServerAgentRecord,
  contractId: string,
  payQty: number,
): ActionResult {
  const { state, worldTime } = ctx;
  const contract = state.contracts.get(contractId);
  if (!contract || (contract.status !== 'active' && contract.status !== 'defaulted')) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标有效契约不存在或已完结。',
      serverTick: state.tick,
    };
  }

  if (contract.debtorId !== debtor.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '仅契约债务人可调用 contract_fulfill 履约还款。',
      serverTick: state.tick,
    };
  }

  const remainingDue = contract.obligationQty - contract.paidQty;
  if (remainingDue <= 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '该契约义务已全部清偿。',
      serverTick: state.tick,
    };
  }
  const actualPay = Math.min(payQty, remainingDue);

  // Strictly forbid bound GENESIS coins/items for contract repayment
  const payAvail = checkItemAvailability(
    debtor.inventory,
    {
      item: contract.obligationItem,
      allowBoundGenesis: false,
      activeSurvivalSec: debtor.activeSurvivalSec,
    },
    actualPay,
  );
  if (!payAvail.ok) {
    return { ok: false, code: payAvail.code, message: payAvail.message, serverTick: state.tick };
  }

  const creditor = state.agents.get(contract.creditorId) ?? null;
  const creditorNearby =
    creditor !== null &&
    (creditor.status === 'awake' || creditor.status === 'sleeping') &&
    distance2D(debtor.x, debtor.z, creditor.x, creditor.z) <= INTERACT_RADIUS;

  const nearbyVaults = findNearbyCreditorVaults(state, debtor, contract.creditorId, creditor);
  const vaultWithCapacity =
    nearbyVaults.find((v) =>
      canFitWeightDelta(
        v.inventory,
        [{ item: contract.obligationItem, qty: actualPay }],
        [],
        getBlueprint(v.blueprint).storageCapacity,
      ),
    ) ?? null;

  type DeliveryMode =
    | { kind: 'agent'; target: ServerAgentRecord }
    | { kind: 'vault'; target: StructureEntity }
    | { kind: 'escrow'; reason: string };

  let delivery: DeliveryMode | null = null;

  if (
    creditorNearby &&
    creditor !== null &&
    canFitWeightDelta(
      creditor.inventory,
      [{ item: contract.obligationItem, qty: actualPay }],
      [],
      MAX_CARRY_WEIGHT,
    )
  ) {
    delivery = { kind: 'agent', target: creditor };
  } else if (vaultWithCapacity !== null) {
    delivery = { kind: 'vault', target: vaultWithCapacity };
  } else if (creditorNearby && creditor !== null) {
    // Creditor is physically present but deliberately full/overweight -> place payment in safe engine settlement escrow!
    delivery = {
      kind: 'escrow',
      reason: '债权人背包已满，履约款货已存入契约清算托管（腾出负重后自动到账）',
    };
  } else if (nearbyVaults.length > 0) {
    // Debtor walked to creditor's vault which is full -> place payment in safe engine settlement escrow!
    delivery = {
      kind: 'escrow',
      reason: '债权人金库已满，履约款货已存入契约清算托管（腾出空间后自动到账）',
    };
  } else if (
    creditor !== null &&
    (creditor.status === 'dead' || creditor.status === 'soul') &&
    !creditorHasAnyIntactVault(state, contract.creditorId, creditor)
  ) {
    // Creditor is unreachable in dead/soul state AND owns no bank/treasury -> accept fulfillment into safe settlement escrow!
    delivery = {
      kind: 'escrow',
      reason: '债权人处于死亡/魂魄状态且名下无金库，履约款货已存入契约清算托管（复活后自动到账）',
    };
  }

  if (delivery === null) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须靠近债权人或其名下钱庄/金库 3.2 格内才能还款履约。',
      serverTick: state.tick,
    };
  }

  const prevDebtorTool = debtor.equippedToolSlotId;
  const taken = takeMatchingItems(
    debtor.inventory,
    {
      item: contract.obligationItem,
      allowBoundGenesis: false,
      activeSurvivalSec: debtor.activeSurvivalSec,
    },
    actualPay,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  if (delivery.kind === 'agent') {
    for (const s of taken.taken) {
      addSlotToInventory(delivery.target.inventory, s, state.idGen);
    }
    if (delivery.target.standingOrders.autoEquipBestGear) {
      autoEquipBestGear(delivery.target);
    }
    state.dirty.markUpsert('agents', delivery.target.id);
  } else if (delivery.kind === 'vault') {
    for (const s of taken.taken) {
      addSlotToInventory(delivery.target.inventory, s, state.idGen);
    }
    state.dirty.markUpsert('structures', delivery.target.id);
  } else {
    const payoutKey = getContractPayoutEscrowKey(contract.id);
    const existing = state.contractEscrow.get(payoutKey) ?? [];
    for (const s of taken.taken) {
      addSlotToInventory(existing, cloneSlot(s), state.idGen);
    }
    state.contractEscrow.set(payoutKey, existing);
    state.dirty.markMeta();
  }

  syncEquippedPointers(debtor);
  if (
    debtor.activeTask?.kind === 'gather' &&
    prevDebtorTool !== null &&
    debtor.equippedToolSlotId !== prevDebtorTool
  ) {
    debtor.activeTask = null;
  }

  contract.paidQty += actualPay;
  const fullyPaid = contract.paidQty >= contract.obligationQty;

  if (fullyPaid) {
    contract.status = 'fulfilled';
    contract.resolvedTick = state.tick;

    // Release escrowed item collateral safely back to debtor (loot bag overflow preserves conservation!)
    const escrowed = state.contractEscrow.get(contract.id);
    if (escrowed && escrowed.length > 0) {
      const overflow: InventorySlot[] = [];
      for (const slot of escrowed) {
        if (slot.qty <= 0) continue;
        if (canFitWeightDelta(debtor.inventory, [slot], [], MAX_CARRY_WEIGHT)) {
          addSlotToInventory(debtor.inventory, slot, state.idGen);
        } else {
          overflow.push(cloneSlot(slot));
        }
      }
      if (overflow.length > 0) {
        ctx.spawnLootBag(debtor.x, debtor.z, `${debtor.name}退还抵押物`, overflow);
      }
      state.contractEscrow.delete(contract.id);
      state.dirty.markMeta();
      if (debtor.standingOrders.autoEquipBestGear) {
        autoEquipBestGear(debtor);
      }
    }

    // Release structure lien
    if (contract.collateral?.kind === 'structure') {
      const struct = state.structures.get(contract.collateral.structureId);
      if (struct && struct.lienContractId === contract.id) {
        struct.lienContractId = null;
        state.dirty.markUpsert('structures', struct.id);
      }
    }

    if (creditor) {
      ctx.adjustRelationship(
        creditor,
        debtor.id,
        debtor.name,
        10,
        `第 ${worldTime.day} 天按约清偿契约 (${contract.id})`,
      );
      ctx.adjustRelationship(
        debtor,
        creditor.id,
        creditor.name,
        8,
        `第 ${worldTime.day} 天顺利履约结清契约`,
      );
      const escrowSuffix = delivery.kind === 'escrow' ? `（${delivery.reason}）` : '';
      ctx.pushEvent(
        creditor,
        {
          kind: 'contract',
          actorId: debtor.id,
          actorName: debtor.name,
          item: contract.obligationItem,
          qty: actualPay,
          message: `${debtor.name} 已全额清偿契约 (${contract.id})，抵押担保已解除${escrowSuffix}。`,
        },
        { urgent: false },
      );
    }

    ctx.addChronicle({
      category: 'contract',
      title: `${debtor.name} 如约清偿契约`,
      detail: `第 ${worldTime.day} 天，${debtor.name} 向 ${contract.creditorName} 结清了 ${contract.kind} 契约 (${contract.id}) 的全部 ${ITEM_META[contract.obligationItem].name}×${contract.obligationQty}。`,
      actorIds: [debtor.id, contract.creditorId],
      x: debtor.x,
      z: debtor.z,
    });
  } else if (creditor) {
    const escrowSuffix = delivery.kind === 'escrow' ? `（${delivery.reason}）` : '';
    ctx.pushEvent(
      creditor,
      {
        kind: 'contract',
        actorId: debtor.id,
        actorName: debtor.name,
        item: contract.obligationItem,
        qty: actualPay,
        message: `${debtor.name} 向契约 (${contract.id}) 还款 ${ITEM_META[contract.obligationItem].name}×${actualPay}（进度 ${contract.paidQty}/${contract.obligationQty}）${escrowSuffix}。`,
      },
      { urgent: false },
    );
  }

  state.dirty.markUpsert('contracts', contract.id);
  state.dirty.markUpsert('agents', debtor.id);

  const deliveryHint = delivery.kind === 'escrow' ? `（${delivery.reason}）` : '';
  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: fullyPaid
      ? `已结清契约 (${contract.id}) 全部义务，抵押担保已解除${deliveryHint}。`
      : `已履约支付 ${ITEM_META[contract.obligationItem].name}×${actualPay}（当前进度 ${contract.paidQty}/${contract.obligationQty}）${deliveryHint}。`,
    serverTick: state.tick,
  };
}

/**
 * Forecloses registered item escrow or mortgaged structure collateral ONLY after `status === 'defaulted'`
 * (`contract_claim_collateral`, GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 * Enforces `MAX_CARRY_WEIGHT` (item escrow) and `MAX_STRUCTURES_PER_AGENT (24)` (structure foreclosure).
 */
export function executeContractClaimCollateral(
  ctx: WorldExtensionContext,
  creditor: ServerAgentRecord,
  contractId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const contract = state.contracts.get(contractId);
  if (!contract) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标契约不存在。',
      serverTick: state.tick,
    };
  }

  if (contract.creditorId !== creditor.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '仅契约债权人有权执行抵押没收。',
      serverTick: state.tick,
    };
  }

  if (contract.status !== 'defaulted') {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_NOT_DEFAULTED,
      message: `该契约当前状态为 ${contract.status}，尚未逾期违约，禁止没收抵押品。`,
      serverTick: state.tick,
    };
  }

  if (!contract.collateral) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '该违约契约未登记有效抵押物（无抵押违约请通过信用制裁或武力讨债解决）。',
      serverTick: state.tick,
    };
  }

  if (contract.collateral.kind === 'item') {
    const escrowSlots = state.contractEscrow.get(contract.id) ?? [];
    if (escrowSlots.length === 0) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '该契约托管抵押物已不存在。',
        serverTick: state.tick,
      };
    }

    if (!canFitWeightDelta(creditor.inventory, escrowSlots, [], MAX_CARRY_WEIGHT)) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '没收抵押物后背包负重将超过上限，请清理背包后再执行。',
        serverTick: state.tick,
      };
    }

    for (const slot of escrowSlots) {
      if (slot.qty > 0) {
        addSlotToInventory(creditor.inventory, slot, state.idGen);
      }
    }
    state.contractEscrow.delete(contract.id);
    syncEquippedPointers(creditor);
    if (creditor.standingOrders.autoEquipBestGear) {
      autoEquipBestGear(creditor);
    }

    contract.status = 'seized';
    contract.resolvedTick = state.tick;
    state.dirty.markUpsert('contracts', contract.id);
    state.dirty.markUpsert('agents', creditor.id);
    state.dirty.markMeta();

    const debtor = state.agents.get(contract.debtorId);
    if (debtor) {
      ctx.pushEvent(
        debtor,
        {
          kind: 'contract',
          actorId: creditor.id,
          actorName: creditor.name,
          message: `由于契约 (${contract.id}) 逾期违约，债权人 ${creditor.name} 已强制没收你托管的抵押物品！`,
        },
        { urgent: true },
      );
    }

    ctx.addChronicle({
      category: 'contract',
      title: `${creditor.name} 没收了 ${contract.debtorName} 的契约抵押物`,
      detail: `第 ${worldTime.day} 天，因契约 (${contract.id}) 违约，${creditor.name} 依法没收了托管抵押物资。`,
      actorIds: [creditor.id, contract.debtorId],
      x: creditor.x,
      z: creditor.z,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已成功没收违约契约 (${contract.id}) 的托管抵押物品。`,
      serverTick: state.tick,
    };
  }

  // Structure foreclosure: strictly enforce creditor's `MAX_STRUCTURES_PER_AGENT (24)` cap (F3)
  const struct = state.structures.get(contract.collateral.structureId);
  if (!struct || struct.hp <= 0 || struct.lienContractId !== contract.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '抵押建筑已损毁或留置标记已失效。',
      serverTick: state.tick,
    };
  }

  if (countOwnedStructures(state, creditor.id) >= MAX_STRUCTURES_PER_AGENT) {
    return {
      ok: false,
      code: ERROR_CODES.STRUCTURE_LIMIT,
      message: `你名下建筑已达单人上限（${MAX_STRUCTURES_PER_AGENT} 座），请先拆除一座建筑后再没收抵押建筑。`,
      serverTick: state.tick,
    };
  }

  const bp = getBlueprint(struct.blueprint);
  syncForeclosedStructure(state, struct, creditor);
  contract.status = 'seized';
  contract.resolvedTick = state.tick;
  state.dirty.markUpsert('contracts', contract.id);

  const debtor = state.agents.get(contract.debtorId);
  if (debtor) {
    ctx.pushEvent(
      debtor,
      {
        kind: 'contract',
        actorId: creditor.id,
        actorName: creditor.name,
        structureId: struct.id,
        message: `由于契约 (${contract.id}) 逾期违约，你的抵押建筑 ${bp.name} 已被债权人 ${creditor.name} 依法接管！`,
      },
      { urgent: true },
    );
  }

  ctx.addChronicle({
    category: 'contract',
    title: `${creditor.name} 依法接管了 ${contract.debtorName} 的${bp.name}`,
    detail: `第 ${worldTime.day} 天，因契约 (${contract.id}) 逾期违约，${creditor.name} 强制没收并接管了抵押建筑 ${bp.name} (${struct.gx}, ${struct.gz})。`,
    actorIds: [creditor.id, contract.debtorId],
    x: struct.x,
    z: struct.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已依法没收并接管抵押建筑 ${bp.name} (${struct.id})。`,
    serverTick: state.tick,
  };
}

/**
 * Daily contract lifecycle hook (`onNewDay`):
 * - Cancels stale unsigned `pending` contracts past their `dueDay` or older than 1 full game day.
 * - Marks overdue `active` contracts (`newDay > dueDay`) as `defaulted`, applies `CONTRACT_DEFAULT_REP_PENALTY (-15)`
 *   to debtor, writes permanent default chronicle, and enables `contract_claim_collateral` WITHOUT ever
 *   forcibly seizing the debtor's pocket cash (GAME_DESIGN.md §6.3)!
 */
export function stepDailyContracts(ctx: WorldExtensionContext, newDay: number): void {
  const { state } = ctx;
  const maxPendingAgeTicks = Math.round(DAY_DURATION_SECONDS / state.dt);

  for (const contract of state.contracts.values()) {
    if (contract.status === 'pending') {
      if (newDay >= contract.dueDay || state.tick - contract.createdTick > maxPendingAgeTicks) {
        contract.status = 'cancelled';
        contract.resolvedTick = state.tick;
        state.dirty.markUpsert('contracts', contract.id);
      }
      continue;
    }

    if (contract.status === 'active' && newDay > contract.dueDay) {
      contract.status = 'defaulted';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);

      const debtor = state.agents.get(contract.debtorId);
      const creditor = state.agents.get(contract.creditorId);
      if (debtor) {
        ctx.adjustReputation(debtor, CONTRACT_DEFAULT_REP_PENALTY);
        ctx.addMemory(debtor, {
          kind: 'contract',
          importance: 8,
          summary: `第 ${newDay} 天，我对 ${contract.creditorName} 的契约 (${contract.id}) 逾期违约（声誉 ${CONTRACT_DEFAULT_REP_PENALTY}）。`,
          relatedAgentId: contract.creditorId,
        });
        ctx.pushEvent(
          debtor,
          {
            kind: 'contract',
            actorId: contract.creditorId,
            actorName: contract.creditorName,
            message: `你的契约 (${contract.id}) 已逾期违约（声誉 ${CONTRACT_DEFAULT_REP_PENALTY}）${contract.collateral ? '，债权人现可随时没收抵押物' : ''}！`,
          },
          { urgent: true },
        );
      }
      if (creditor) {
        ctx.adjustRelationship(
          creditor,
          contract.debtorId,
          contract.debtorName,
          -25,
          `第 ${newDay} 天契约 (${contract.id}) 逾期违约`,
        );
        ctx.pushEvent(
          creditor,
          {
            kind: 'contract',
            actorId: contract.debtorId,
            actorName: contract.debtorName,
            message: `${contract.debtorName} 对契约 (${contract.id}) 逾期违约（已付 ${contract.paidQty}/${contract.obligationQty}）${contract.collateral ? '，现可调用 contract_claim_collateral 没收抵押物' : ''}！`,
          },
          { urgent: true },
        );
      }

      ctx.addChronicle({
        category: 'contract',
        title: `${contract.debtorName} 契约逾期违约`,
        detail: `第 ${newDay} 天，${contract.debtorName} 未能在第 ${contract.dueDay} 天前清偿向 ${contract.creditorName} 承诺的 ${ITEM_META[contract.obligationItem].name}×${contract.obligationQty}（已付 ${contract.paidQty}），契约正式宣告违约。`,
        actorIds: [contract.debtorId, contract.creditorId],
        ...(debtor ? { x: debtor.x, z: debtor.z } : {}),
      });
    }
  }
}

/**
 * #11 P2 & P2-1 Fairness Rule on Mortgaged Structure Destruction (`onStructureDestroyed`):
 * - If the attacker is the debtor OR an ally in debtor's tribe (provided creditor does NOT share that tribe!):
 *   immediately defaults the contract (`status = 'defaulted'`), clears collateral, penalizes debtor (`-20`)
 *   and distinct accomplice (`-15`), and logs permanent default chronicle.
 * - If destroyed by an unrelated foreign enemy, a 3rd member of a shared creditor/debtor tribe, creditor,
 *   or weathering: do NOT default or penalize innocent debtor; convert contract to unsecured until `dueDay`.
 */
export function onLienStructureDestroyed(
  ctx: WorldExtensionContext,
  structure: StructureEntity,
  attackerId: string | null,
): void {
  if (structure.lienContractId === null) {
    return;
  }

  const { state, worldTime } = ctx;
  const contractId = structure.lienContractId;
  structure.lienContractId = null;

  const contract = state.contracts.get(contractId);
  if (!contract || (contract.status !== 'active' && contract.status !== 'defaulted')) {
    return;
  }

  const debtor = state.agents.get(contract.debtorId) ?? null;
  const creditor = state.agents.get(contract.creditorId) ?? null;
  const attacker = attackerId !== null ? (state.agents.get(attackerId) ?? null) : null;

  const sharedTribeWithCreditor =
    debtor !== null &&
    creditor !== null &&
    debtor.tribeId !== null &&
    creditor.tribeId === debtor.tribeId;

  const isDebtorOrAlly =
    attacker !== null &&
    attacker.id !== contract.creditorId &&
    (attacker.id === contract.debtorId ||
      (!sharedTribeWithCreditor &&
        debtor !== null &&
        debtor.tribeId !== null &&
        attacker.tribeId === debtor.tribeId));

  contract.collateral = null;

  if (isDebtorOrAlly) {
    contract.status = 'defaulted';
    contract.resolvedTick = state.tick;
    state.dirty.markUpsert('contracts', contract.id);

    if (debtor) {
      ctx.adjustReputation(debtor, COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY);
      ctx.pushEvent(
        debtor,
        {
          kind: 'contract',
          actorId: attacker.id,
          actorName: attacker.name,
          structureId: structure.id,
          message: `抵押建筑被己方/同部落成员恶意摧毁，契约 (${contract.id}) 立即判定违约（声誉 ${COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY}）！`,
        },
        { urgent: true },
      );
    }
    if (attacker.id !== contract.debtorId) {
      ctx.adjustReputation(attacker, COLLATERAL_DESTROYED_ACCOMPLICE_REP_PENALTY);
    }
    if (creditor) {
      ctx.pushEvent(
        creditor,
        {
          kind: 'contract',
          actorId: attacker.id,
          actorName: attacker.name,
          structureId: structure.id,
          message: `警告！${attacker.name} 恶意拆毁了契约 (${contract.id}) 的抵押建筑，债务人 ${contract.debtorName} 已被记为恶意违约！`,
        },
        { urgent: true },
      );
    }

    ctx.addChronicle({
      category: 'contract',
      title: `${contract.debtorName} 抵押建筑遭己方毁灭触发违约`,
      detail: `第 ${worldTime.day} 天，${attacker.name} 摧毁了契约 (${contract.id}) 的抵押建筑，债务人 ${contract.debtorName} 立即转为无抵押恶意违约（声誉 ${COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY}）。`,
      actorIds:
        attacker.id === contract.debtorId
          ? [contract.debtorId, contract.creditorId]
          : [attacker.id, contract.debtorId, contract.creditorId],
      x: structure.x,
      z: structure.z,
    });
  } else {
    state.dirty.markUpsert('contracts', contract.id);
    const reason = attacker ? `外敌 ${attacker.name} 攻毁` : '自然风化坍塌';
    if (debtor) {
      ctx.pushEvent(
        debtor,
        {
          kind: 'contract',
          structureId: structure.id,
          message: `契约 (${contract.id}) 的抵押建筑因${reason}损毁，契约转为无抵押继续存续至第 ${contract.dueDay} 天（不扣违约声誉）。`,
        },
        { urgent: false },
      );
    }
    if (creditor) {
      ctx.pushEvent(
        creditor,
        {
          kind: 'contract',
          structureId: structure.id,
          message: `契约 (${contract.id}) 的抵押建筑因${reason}损毁，契约已转为无抵押债务继续存续至第 ${contract.dueDay} 天。`,
        },
        { urgent: true },
      );
    }
  }
}

/**
 * Periodic tick hook (`onTick`, throttled to 1 Hz): auto-delivers any pending F4 settlement escrow
 * (`payout:<contractId>`) to the creditor once awake with free `MAX_CARRY_WEIGHT` (or into any intact
 * creditor-accessible `bank`/`treasury` with remaining `storageCapacity`), strictly obeying weight caps.
 */
export function stepContractPayouts(ctx: WorldExtensionContext): void {
  const { state } = ctx;
  if (state.tick % 10 !== 0 || state.contractEscrow.size === 0) {
    return;
  }

  for (const [key, slots] of Array.from(state.contractEscrow.entries())) {
    if (!key.startsWith(PAYOUT_ESCROW_PREFIX)) continue;
    const contractId = key.slice(PAYOUT_ESCROW_PREFIX.length);
    const contract = state.contracts.get(contractId);
    const creditor = contract ? (state.agents.get(contract.creditorId) ?? null) : null;

    if (!creditor) {
      compactInventory(slots);
      if (slots.length > 0) {
        recordCoinBurned(state, slots, 'rubbleBurned');
      }
      state.contractEscrow.delete(key);
      state.dirty.markMeta();
      continue;
    }

    let movedTotal = 0;
    if (creditor.status === 'awake' && slots.length > 0) {
      const movedToAgent = drainSlotsIntoTarget(
        slots,
        creditor.inventory,
        MAX_CARRY_WEIGHT,
        state.idGen,
      );
      if (movedToAgent > 0) {
        movedTotal += movedToAgent;
        if (creditor.standingOrders.autoEquipBestGear) {
          autoEquipBestGear(creditor);
        }
        state.dirty.markUpsert('agents', creditor.id);
      }
    }

    if (slots.length > 0 && creditor.status === 'awake') {
      for (const s of state.structures.values()) {
        if ((s.blueprint !== 'bank' && s.blueprint !== 'treasury') || s.hp <= 0) continue;
        if (
          s.ownerId !== creditor.id &&
          !canAccessVaultStructure(s, creditor.id, creditor.tribeId, creditor.tribeRole)
        ) {
          continue;
        }
        if (distance2D(creditor.x, creditor.z, s.x, s.z) > INTERACT_RADIUS) {
          continue;
        }
        const movedToVault = drainSlotsIntoTarget(
          slots,
          s.inventory,
          getBlueprint(s.blueprint).storageCapacity,
          state.idGen,
        );
        if (movedToVault > 0) {
          movedTotal += movedToVault;
          state.dirty.markUpsert('structures', s.id);
        }
        if (slots.length === 0) break;
      }
    }

    if (slots.length === 0) {
      state.contractEscrow.delete(key);
      state.dirty.markMeta();
    } else if (movedTotal > 0) {
      state.dirty.markMeta();
    }
  }
}

/**
 * Cleanly resolves contracts, item escrow, F4 settlement payouts, and structure liens when a citizen
 * is deleted (`deleteAgent`, F3):
 * - First settles any pending `payout:<contractId>` belonging to a deleted creditor at creditor's own
 *   coordinates (or `rubbleBurned` if dead/soul) regardless of contract status.
 * - Creditor deleted: cancels active/defaulted contract, releases structure lien, returns escrowed
 *   items to nearby surviving debtor (<= 3.2) or drops at creditor's own coordinates (anti-teleport!).
 * - Debtor deleted: for structure collateral, marks `defaulted` WITHOUT force-transferring (creditor
 *   explicitly calls `contract_claim_collateral` enforcing `MAX_STRUCTURES_PER_AGENT (24)`); for item
 *   escrow, drops at debtor's OWN location (NEVER teleporting to creditor!) or burns if dead/soul.
 */
export function onAgentDeletedContractsCleanup(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): void {
  const { state } = ctx;

  for (const contract of state.contracts.values()) {
    const isCreditor = contract.creditorId === agent.id;
    const isDebtor = contract.debtorId === agent.id;
    if (!isCreditor && !isDebtor) continue;

    // Always settle any pending F4 settlement payout held for a deleted creditor regardless of contract status!
    if (isCreditor) {
      const payoutKey = getContractPayoutEscrowKey(contract.id);
      const payoutSlots = state.contractEscrow.get(payoutKey);
      if (payoutSlots) {
        state.contractEscrow.delete(payoutKey);
        compactInventory(payoutSlots);
        if (payoutSlots.length > 0) {
          if (agent.status === 'awake' || agent.status === 'sleeping') {
            ctx.spawnLootBag(agent.x, agent.z, `${agent.name}契约待领款货`, payoutSlots);
          } else {
            recordCoinBurned(state, payoutSlots, 'rubbleBurned');
          }
        }
        state.dirty.markMeta();
      }
    }

    if (contract.status === 'pending') {
      contract.status = 'cancelled';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);
      continue;
    }

    if (contract.status !== 'active' && contract.status !== 'defaulted') {
      continue;
    }

    if (isCreditor) {
      const escrowed = state.contractEscrow.get(contract.id);
      state.contractEscrow.delete(contract.id);

      if (contract.collateral?.kind === 'structure') {
        const struct = state.structures.get(contract.collateral.structureId);
        if (struct && struct.lienContractId === contract.id) {
          struct.lienContractId = null;
          state.dirty.markUpsert('structures', struct.id);
        }
      }
      if (escrowed && escrowed.length > 0) {
        compactInventory(escrowed);
        const debtor = state.agents.get(contract.debtorId);
        if (
          debtor &&
          (debtor.status === 'awake' || debtor.status === 'sleeping') &&
          distance2D(debtor.x, debtor.z, agent.x, agent.z) <= INTERACT_RADIUS
        ) {
          const overflow: InventorySlot[] = [];
          for (const slot of escrowed) {
            if (canFitWeightDelta(debtor.inventory, [slot], [], MAX_CARRY_WEIGHT)) {
              addSlotToInventory(debtor.inventory, slot, state.idGen);
            } else {
              overflow.push(cloneSlot(slot));
            }
          }
          if (overflow.length > 0) {
            ctx.spawnLootBag(debtor.x, debtor.z, `${debtor.name}退还抵押物`, overflow);
          }
          state.dirty.markUpsert('agents', debtor.id);
        } else if (agent.status === 'awake' || agent.status === 'sleeping') {
          ctx.spawnLootBag(agent.x, agent.z, `${contract.debtorName}契约退还抵押物`, escrowed);
          if (debtor) {
            ctx.pushEvent(
              debtor,
              {
                kind: 'contract',
                actorId: agent.id,
                actorName: agent.name,
                message: `债权人 ${agent.name} 已注销，契约 (${contract.id}) 取消，你的托管抵押物已散落在 (${agent.x.toFixed(1)}, ${agent.z.toFixed(1)})。`,
              },
              { urgent: true },
            );
          }
        } else {
          recordCoinBurned(state, escrowed, 'rubbleBurned');
        }
      }
      contract.status = 'cancelled';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);
      state.dirty.markMeta();
    } else {
      // Debtor deleted:
      // - Item escrow ALWAYS drops at debtor's OWN location (or burns if dead/soul) to eliminate cross-map teleport!
      // - Structure collateral NEVER force-transfers; stays `defaulted` for creditor's explicit `contract_claim_collateral`!
      const creditor = state.agents.get(contract.creditorId);
      const escrowed = state.contractEscrow.get(contract.id);
      if (escrowed) {
        state.contractEscrow.delete(contract.id);
        compactInventory(escrowed);
        if (escrowed.length > 0) {
          if (agent.status === 'awake' || agent.status === 'sleeping') {
            ctx.spawnLootBag(agent.x, agent.z, `${agent.name}契约抵押清算`, escrowed);
          } else {
            recordCoinBurned(state, escrowed, 'rubbleBurned');
          }
        }
        contract.collateral = null;
        state.dirty.markMeta();
      }

      if (creditor) {
        contract.status = 'defaulted';
        contract.resolvedTick = state.tick;
        state.dirty.markUpsert('contracts', contract.id);
        const dropHint = escrowed
          ? `托管抵押物已散落在债务人原地 (${agent.x.toFixed(1)}, ${agent.z.toFixed(1)})`
          : contract.collateral?.kind === 'structure'
            ? '可按需调用 contract_claim_collateral 接管抵押建筑'
            : '';
        ctx.pushEvent(
          creditor,
          {
            kind: 'contract',
            actorId: agent.id,
            actorName: agent.name,
            message: `债务人 ${agent.name} 已注销离开荒野，契约 (${contract.id}) 转为违约${dropHint ? `，${dropHint}` : ''}。`,
          },
          { urgent: true },
        );
      } else {
        if (contract.collateral?.kind === 'structure') {
          const struct = state.structures.get(contract.collateral.structureId);
          if (struct && struct.lienContractId === contract.id) {
            struct.lienContractId = null;
            state.dirty.markUpsert('structures', struct.id);
          }
        }
        contract.status = 'cancelled';
        contract.resolvedTick = state.tick;
        state.dirty.markUpsert('contracts', contract.id);
        state.dirty.markMeta();
      }
    }
  }
}
