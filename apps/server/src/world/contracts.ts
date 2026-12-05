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
import { isBankSolvent } from './banking.js';
import {
  addSlotToInventory,
  autoEquipBestGear,
  canFitWeightDelta,
  checkItemAvailability,
  cloneSlot,
  compactInventory,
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

/**
 * Conservative silver-equivalent valuation table anchored to `CARAVAN_REFERENCE_OFFERS` & recipes.
 * Used for anti-scam 3× repayment cap enforcement across currencies, banknotes, and physical items (#18/#39).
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
  // Currencies (banknote is resolved dynamically from solvent banknote metadata!)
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

function getBanknoteUnitSilverValue(slot: InventorySlot): number {
  const bn = slot.banknote;
  if (!bn) return 0;
  const denomVal = bn.denomination === 'gold_coin' ? CARAVAN_GOLD_SILVER_ANCHOR : 1;
  return Math.max(1, bn.faceValue) * denomVal;
}

/**
 * Evaluates whether `holder.inventory` holds at least `qty` **solvent** (non-defaulted, non-bound)
 * banknotes and computes the exact silver-equivalent value of the highest-value solvent banknotes
 * that `takeSolventBanknotes` will select.
 */
function inspectSolventBanknotes(
  state: WorldRuntimeState,
  holder: ServerAgentRecord,
  qty: number,
  slotId?: string,
): { ok: true; totalSilverValue: number } | { ok: false; code: ErrorCode; message: string } {
  const candidates: Array<{ slot: InventorySlot; unitSilverVal: number }> = [];
  for (const slot of holder.inventory) {
    if (slot.item !== 'banknote' || slot.qty <= 0) continue;
    if (slotId !== undefined && slot.slotId !== slotId) continue;
    if (!slot.banknote || !isBankSolvent(state, slot.banknote.bankId)) continue;
    candidates.push({ slot, unitSilverVal: getBanknoteUnitSilverValue(slot) });
  }

  // Prefer higher-denomination solvent notes first so gold-note principals are valued accurately
  candidates.sort((a, b) => b.unitSilverVal - a.unitSilverVal);

  let remaining = qty;
  let totalSilverValue = 0;
  for (const entry of candidates) {
    if (remaining <= 0) break;
    const takeQty = Math.min(remaining, entry.slot.qty);
    totalSilverValue += takeQty * entry.unitSilverVal;
    remaining -= takeQty;
  }

  if (remaining > 0) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `持有可兑付（未破产钱庄）的有效银票不足（需要 ${qty} 张），禁止以违约银票作为契约本金或抵押品。`,
    };
  }

  return { ok: true, totalSilverValue };
}

/** Atomically takes `qty` solvent banknotes from `holder.inventory` (highest denomination first). */
function takeSolventBanknotes(
  state: WorldRuntimeState,
  holder: ServerAgentRecord,
  qty: number,
  slotId?: string,
):
  | { ok: true; taken: InventorySlot[]; totalSilverValue: number }
  | { ok: false; code: ErrorCode; message: string } {
  const check = inspectSolventBanknotes(state, holder, qty, slotId);
  if (!check.ok) {
    return check;
  }

  const indexed: Array<{ idx: number; unitSilverVal: number }> = [];
  for (let i = 0; i < holder.inventory.length; i += 1) {
    const slot = holder.inventory[i];
    if (!slot || slot.item !== 'banknote' || slot.qty <= 0) continue;
    if (slotId !== undefined && slot.slotId !== slotId) continue;
    if (!slot.banknote || !isBankSolvent(state, slot.banknote.bankId)) continue;
    indexed.push({ idx: i, unitSilverVal: getBanknoteUnitSilverValue(slot) });
  }
  indexed.sort((a, b) => b.unitSilverVal - a.unitSilverVal);

  let remaining = qty;
  let totalSilverValue = 0;
  const taken: InventorySlot[] = [];

  for (const entry of indexed) {
    if (remaining <= 0) break;
    const slot = holder.inventory[entry.idx];
    if (!slot || slot.qty <= 0) continue;
    const takeQty = Math.min(remaining, slot.qty);
    const piece = cloneSlot(slot);
    piece.qty = takeQty;
    taken.push(piece);
    slot.qty -= takeQty;
    totalSilverValue += takeQty * entry.unitSilverVal;
    remaining -= takeQty;
  }

  for (let i = holder.inventory.length - 1; i >= 0; i -= 1) {
    const s = holder.inventory[i];
    if (!s || s.qty <= 0) {
      holder.inventory.splice(i, 1);
    }
  }

  return { ok: true, taken, totalSilverValue };
}

/**
 * Validates anti-scam 3× repayment cap across currencies, banknotes, and physical items (#18/#39).
 * Prevents both `1 banknote -> 10,000 gold_coin` and `1 wood -> 10,000 silver_coin` scams!
 */
function validatePrincipalRepaymentCap(
  state: WorldRuntimeState,
  creditor: ServerAgentRecord,
  principalItem: ItemId,
  principalQty: number,
  obligationItem: ItemId,
  obligationQty: number,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  let principalSilverVal: number;
  if (principalItem === 'banknote') {
    const bnRes = inspectSolventBanknotes(state, creditor, principalQty);
    if (!bnRes.ok) {
      return bnRes;
    }
    principalSilverVal = bnRes.totalSilverValue;
  } else {
    principalSilverVal = principalQty * REFERENCE_ITEM_SILVER_VALUE[principalItem];
  }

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
    // Prevent non-leader members from mortgaging tribe-owned civic/defense structures
    if (
      struct.tribeId !== null &&
      getBlueprintLeaveOwnership(struct.blueprint) === 'tribe' &&
      debtor.tribeRole !== 'leader'
    ) {
      return {
        ok: false,
        code: ERROR_CODES.ROLE_FORBIDDEN,
        message: '非部落首领不得将部落公有设施作为个人契约抵押品。',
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

  // Item collateral
  if (collateral.item === 'banknote') {
    return inspectSolventBanknotes(state, debtor, collateral.qty, collateral.slotId);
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

/**
 * Drafts a structured written contract (`contract_create`, GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
 * Creator is `creditor`; `counterpartyId` is `debtor`. Enforces `dueDay` bounds (`day+1..day+30`),
 * collateral ownership & lien checks, and full 3× anti-scam valuation (including banknote principals).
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

  // Reject unanchored `banknote` as obligationItem (prevents repaying with worthless bankrupt notes!)
  if (input.obligationItem === 'banknote') {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '契约履约标的不可设为无发行钱庄约束的银票，请指定实体银币、金币或实物。',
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

  // Validate principal availability + enhanced 3× valuation cap (covering banknotes & physical items)
  const hasPrincipal = input.principalItem !== undefined && input.principalQty !== undefined;
  if (hasPrincipal) {
    const pItem = input.principalItem!;
    const pQty = input.principalQty!;
    if (pItem !== 'banknote') {
      const avail = checkItemAvailability(
        creditor.inventory,
        { item: pItem, allowBoundGenesis: false, activeSurvivalSec: creditor.activeSurvivalSec },
        pQty,
      );
      if (!avail.ok) {
        return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
      }
    }
    const capCheck = validatePrincipalRepaymentCap(
      state,
      creditor,
      pItem,
      pQty,
      input.obligationItem,
      input.obligationQty,
    );
    if (!capCheck.ok) {
      return { ok: false, code: capCheck.code, message: capCheck.message, serverTick: state.tick };
    }
  }

  // Validate collateral ownership & absence of existing lien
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

  state.contracts.set(contract.id, contract);
  state.dirty.markUpsert('contracts', contract.id);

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

  // Re-validate principal availability + 3× cap (prevents gold->silver banknote bait-and-switch!)
  if (contract.principalItem !== null && contract.principalQty > 0) {
    if (contract.principalItem !== 'banknote') {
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
    }
    const capCheck = validatePrincipalRepaymentCap(
      state,
      creditor,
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
    const takenPrincipal =
      contract.principalItem === 'banknote'
        ? takeSolventBanknotes(state, creditor, contract.principalQty)
        : takeMatchingItems(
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
    const takenCol =
      col.item === 'banknote'
        ? takeSolventBanknotes(state, debtor, col.qty, col.slotId)
        : takeMatchingItems(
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
 * Debtor must be within `INTERACT_RADIUS (3.2)` of the creditor OR an intact `bank`/`treasury`
 * owned/managed by the creditor. Upon full payment, releases item escrow & clears structure lien.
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

  // Resolve valid physical payment target: creditor OR creditor's bank/treasury within 3.2 tiles
  const creditor = state.agents.get(contract.creditorId) ?? null;
  let payToAgent: ServerAgentRecord | null = null;
  let payToVault: StructureEntity | null = null;

  if (
    creditor &&
    (creditor.status === 'awake' || creditor.status === 'sleeping') &&
    distance2D(debtor.x, debtor.z, creditor.x, creditor.z) <= INTERACT_RADIUS
  ) {
    payToAgent = creditor;
  } else {
    let bestDist = Infinity;
    for (const s of state.structures.values()) {
      if ((s.blueprint !== 'bank' && s.blueprint !== 'treasury') || s.hp <= 0) continue;
      const belongsToCreditor =
        s.ownerId === contract.creditorId ||
        (creditor !== null &&
          canAccessVaultStructure(s, creditor.id, creditor.tribeId, creditor.tribeRole));
      if (!belongsToCreditor) continue;
      const d = distance2D(debtor.x, debtor.z, s.x, s.z);
      if (d <= INTERACT_RADIUS && d < bestDist) {
        bestDist = d;
        payToVault = s;
      }
    }
  }

  if (!payToAgent && !payToVault) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须靠近债权人或其名下钱庄/金库 3.2 格内才能还款履约。',
      serverTick: state.tick,
    };
  }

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

  // Check recipient capacity
  if (payToAgent) {
    if (
      !canFitWeightDelta(
        payToAgent.inventory,
        [{ item: contract.obligationItem, qty: actualPay }],
        [],
        MAX_CARRY_WEIGHT,
      )
    ) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '债权人背包负重已满，无法接收履约款货。',
        serverTick: state.tick,
      };
    }
  } else if (payToVault) {
    const bp = getBlueprint(payToVault.blueprint);
    if (
      !canFitWeightDelta(
        payToVault.inventory,
        [{ item: contract.obligationItem, qty: actualPay }],
        [],
        bp.storageCapacity,
      )
    ) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '目标钱庄/金库容量已满，无法接收履约款货。',
        serverTick: state.tick,
      };
    }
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

  if (payToAgent) {
    for (const s of taken.taken) {
      addSlotToInventory(payToAgent.inventory, s, state.idGen);
    }
    if (payToAgent.standingOrders.autoEquipBestGear) {
      autoEquipBestGear(payToAgent);
    }
    state.dirty.markUpsert('agents', payToAgent.id);
  } else if (payToVault) {
    for (const s of taken.taken) {
      addSlotToInventory(payToVault.inventory, s, state.idGen);
    }
    state.dirty.markUpsert('structures', payToVault.id);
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
      ctx.pushEvent(
        creditor,
        {
          kind: 'contract',
          actorId: debtor.id,
          actorName: debtor.name,
          item: contract.obligationItem,
          qty: actualPay,
          message: `${debtor.name} 已全额清偿契约 (${contract.id})，抵押担保已解除。`,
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
    ctx.pushEvent(
      creditor,
      {
        kind: 'contract',
        actorId: debtor.id,
        actorName: debtor.name,
        item: contract.obligationItem,
        qty: actualPay,
        message: `${debtor.name} 向契约 (${contract.id}) 还款 ${ITEM_META[contract.obligationItem].name}×${actualPay}（进度 ${contract.paidQty}/${contract.obligationQty}）。`,
      },
      { urgent: false },
    );
  }

  state.dirty.markUpsert('contracts', contract.id);
  state.dirty.markUpsert('agents', debtor.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: fullyPaid
      ? `已结清契约 (${contract.id}) 全部义务，抵押担保已解除。`
      : `已履约支付 ${ITEM_META[contract.obligationItem].name}×${actualPay}（当前进度 ${contract.paidQty}/${contract.obligationQty}）。`,
    serverTick: state.tick,
  };
}

/**
 * Forecloses registered item escrow or mortgaged structure collateral ONLY after `status === 'defaulted'`
 * (`contract_claim_collateral`, GAME_DESIGN.md §6.3 & PROTOCOL.md §1.3).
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

  // Structure foreclosure: transfer full ownership cleanly even if creditor is at structure cap
  const struct = state.structures.get(contract.collateral.structureId);
  if (!struct || struct.hp <= 0 || struct.lienContractId !== contract.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '抵押建筑已损毁或留置标记已失效。',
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
 * #11 P2 Fairness Rule on Mortgaged Structure Destruction (`onStructureDestroyed`):
 * - If the attacker is the debtor OR a same-tribe member of the debtor (sabotage):
 *   immediately defaults the contract (`status = 'defaulted'`), clears collateral, penalizes debtor (`-20`)
 *   and accomplice attacker (`-15` if distinct), and logs permanent default chronicle.
 * - If destroyed by an unrelated foreign enemy or natural weathering (`!isDebtorOrAlly`):
 *   do NOT default or penalize the innocent debtor! Clear `collateral = null` so the contract continues
 *   normally as an unsecured obligation until `dueDay` (attacker still receives `siege_vandalism` from `combat.ts`).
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

  const isDebtorOrAlly =
    attacker !== null &&
    attacker.id !== contract.creditorId &&
    (attacker.id === contract.debtorId ||
      (debtor !== null && debtor.tribeId !== null && attacker.tribeId === debtor.tribeId));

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
    // External enemy or weathering destroyed collateral: innocent debtor is NOT framed into immediate default!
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
 * Cleanly resolves contracts, item escrow, and structure liens when a citizen is deleted (`deleteAgent`),
 * preventing delete-to-evade exploits and strictly preserving `auditMonetaryConservation() === 0`.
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

    if (contract.status === 'pending') {
      contract.status = 'cancelled';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);
      continue;
    }

    if (contract.status !== 'active' && contract.status !== 'defaulted') {
      continue;
    }

    const escrowed = state.contractEscrow.get(contract.id);
    state.contractEscrow.delete(contract.id);

    if (isCreditor) {
      // Creditor retired: cancel debt, release lien, and return escrowed items to debtor (or safe loot bag)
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
        if (debtor && (debtor.status === 'awake' || debtor.status === 'sleeping')) {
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
        } else {
          ctx.spawnLootBag(agent.x, agent.z, `${contract.debtorName}契约退还抵押物`, escrowed);
        }
      }
      contract.status = 'cancelled';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);
    } else {
      // Debtor retired while owing active/defaulted debt: settle collateral to surviving creditor (prevents delete-to-evade!)
      const creditor = state.agents.get(contract.creditorId);
      if (contract.collateral?.kind === 'structure') {
        const struct = state.structures.get(contract.collateral.structureId);
        if (struct && struct.hp > 0 && struct.lienContractId === contract.id) {
          if (creditor) {
            syncForeclosedStructure(state, struct, creditor);
          } else {
            struct.lienContractId = null;
            state.dirty.markUpsert('structures', struct.id);
          }
        }
      }
      if (escrowed && escrowed.length > 0) {
        compactInventory(escrowed);
        if (creditor && (creditor.status === 'awake' || creditor.status === 'sleeping')) {
          ctx.spawnLootBag(creditor.x, creditor.z, `${agent.name}违约抵押清算`, escrowed);
        } else if (agent.status === 'awake' || agent.status === 'sleeping') {
          ctx.spawnLootBag(agent.x, agent.z, `${agent.name}契约抵押清算`, escrowed);
        } else {
          recordCoinBurned(state, escrowed, 'rubbleBurned');
        }
      }
      contract.status = contract.collateral && creditor ? 'seized' : 'defaulted';
      contract.resolvedTick = state.tick;
      state.dirty.markUpsert('contracts', contract.id);
    }

    state.dirty.markMeta();
  }
}
