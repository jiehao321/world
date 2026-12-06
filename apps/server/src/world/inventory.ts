import {
  ERROR_CODES,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  calculateSlotsWeight,
  computeExpectedCirculatingSupply,
  getQualityMultiplier,
  type CurrencyCoinId,
  type ErrorCode,
  type InventorySlot,
  type ItemId,
  type ItemQuality,
  type TradeBundleItem,
} from '@world/shared';
import {
  type IdGenerator,
  type MonetaryAuditReport,
  type ServerAgentRecord,
  type WorldRuntimeState,
} from './types.js';

export function cloneSlot(slot: InventorySlot): InventorySlot {
  return {
    ...slot,
    ...(slot.banknote ? { banknote: { ...slot.banknote } } : {}),
  };
}

export function isSlotBoundGenesis(slot: InventorySlot, activeSurvivalSec: number): boolean {
  return (
    slot.boundUntilActiveSec !== undefined &&
    Number.isFinite(slot.boundUntilActiveSec) &&
    activeSurvivalSec < slot.boundUntilActiveSec
  );
}

/** Clears expired GENESIS coin bindings once an agent reaches >= 480s awake survival. */
export function unbindExpiredGenesisCoins(agent: ServerAgentRecord): boolean {
  let changed = false;
  for (const slot of agent.inventory) {
    if (
      slot.boundUntilActiveSec !== undefined &&
      agent.activeSurvivalSec >= slot.boundUntilActiveSec
    ) {
      delete slot.boundUntilActiveSec;
      changed = true;
    }
  }
  if (changed) {
    compactInventory(agent.inventory);
  }
  return changed;
}

function canMergeSlots(a: InventorySlot, b: InventorySlot): boolean {
  if (a.item !== b.item) return false;
  const meta = ITEM_META[a.item];
  if (!meta.stackable) return false;
  if (a.quality !== b.quality) return false;
  if (a.craftedBy !== b.craftedBy) return false;
  if (a.mintMark !== b.mintMark) return false;
  if (a.boundUntilActiveSec !== b.boundUntilActiveSec) return false;
  if (a.banknoteId !== b.banknoteId) return false;
  if (Boolean(a.banknote) !== Boolean(b.banknote)) return false;
  if (a.banknote && b.banknote) {
    if (
      a.banknote.bankId !== b.banknote.bankId ||
      a.banknote.denomination !== b.banknote.denomination ||
      a.banknote.faceValue !== b.banknote.faceValue
    ) {
      return false;
    }
  }
  return true;
}

export function compactInventory(slots: InventorySlot[]): void {
  const merged: InventorySlot[] = [];
  for (const slot of slots) {
    if (slot.qty <= 0) continue;
    const meta = ITEM_META[slot.item];
    if (!meta.stackable) {
      merged.push(slot);
      continue;
    }
    const existing = merged.find((candidate) => canMergeSlots(candidate, slot));
    if (existing) {
      existing.qty += slot.qty;
    } else {
      merged.push(slot);
    }
  }
  slots.splice(0, slots.length, ...merged);
}

export function getCarryWeight(slots: readonly InventorySlot[]): number {
  return calculateSlotsWeight(slots);
}

export function addSlotToInventory(
  slots: InventorySlot[],
  incoming: InventorySlot,
  idGen?: IdGenerator,
): InventorySlot[] {
  if (incoming.qty <= 0) return [];
  const meta = ITEM_META[incoming.item];
  const added: InventorySlot[] = [];

  if (!meta.stackable) {
    const count = Math.floor(incoming.qty);
    const quality: ItemQuality = incoming.quality ?? 'common';
    const baseMaxDurability =
      incoming.maxDurability ??
      (meta.maxDurability !== undefined
        ? Math.max(1, Math.round(meta.maxDurability * getQualityMultiplier(quality)))
        : undefined);
    const durability = incoming.durability ?? baseMaxDurability;

    for (let i = 0; i < count; i += 1) {
      const unit: InventorySlot = {
        ...cloneSlot(incoming),
        slotId:
          count === 1 && incoming.slotId
            ? incoming.slotId
            : idGen
              ? idGen.next('slt')
              : incoming.slotId,
        qty: 1,
        ...(meta.supportsQuality ? { quality } : {}),
        ...(durability !== undefined ? { durability } : {}),
        ...(baseMaxDurability !== undefined ? { maxDurability: baseMaxDurability } : {}),
      };
      slots.push(unit);
      added.push(unit);
    }
    return added;
  }

  const copy = cloneSlot(incoming);
  delete copy.slotId;
  const existing = slots.find((candidate) => canMergeSlots(candidate, copy));
  if (existing) {
    existing.qty += copy.qty;
    added.push(existing);
  } else {
    slots.push(copy);
    added.push(copy);
  }
  return added;
}

export interface ItemFilter {
  item: ItemId;
  slotId?: string;
  mintMark?: string;
  bankId?: string;
  denomination?: CurrencyCoinId;
  /** When false (default), bound GENESIS coins are excluded from transfer/spending. */
  allowBoundGenesis?: boolean;
  activeSurvivalSec?: number;
  /** Optional predicate for contextual slot filtering (e.g. excluding insolvent banknotes in trades). */
  slotPredicate?: (slot: InventorySlot) => boolean;
}

function matchesFilter(slot: InventorySlot, filter: ItemFilter): boolean {
  if (slot.item !== filter.item || slot.qty <= 0) return false;
  if (filter.slotId !== undefined && slot.slotId !== filter.slotId) return false;
  if (filter.mintMark !== undefined && slot.mintMark !== filter.mintMark) return false;
  if (filter.bankId !== undefined && slot.banknote?.bankId !== filter.bankId) return false;
  if (filter.denomination !== undefined && slot.banknote?.denomination !== filter.denomination) {
    return false;
  }
  if (!filter.allowBoundGenesis && isSlotBoundGenesis(slot, filter.activeSurvivalSec ?? 0)) {
    return false;
  }
  if (filter.slotPredicate && !filter.slotPredicate(slot)) {
    return false;
  }
  return true;
}

export function countMatchingItems(slots: readonly InventorySlot[], filter: ItemFilter): number {
  let total = 0;
  for (const slot of slots) {
    if (matchesFilter(slot, filter)) {
      total += slot.qty;
    }
  }
  return total;
}

export function checkItemAvailability(
  slots: readonly InventorySlot[],
  filter: ItemFilter,
  qty: number,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  if (!Number.isInteger(qty) || qty < 1) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '物品数量必须为正整数。',
    };
  }
  const usable = countMatchingItems(slots, filter);
  if (usable >= qty) {
    return { ok: true };
  }
  if (!filter.allowBoundGenesis) {
    const withBound = countMatchingItems(slots, { ...filter, allowBoundGenesis: true });
    if (withBound >= qty) {
      return {
        ok: false,
        code: ERROR_CODES.GENESIS_COIN_BOUND,
        message:
          '处于初始 2 游戏日（480s 清醒存活）绑定保护期内的启动币或商队物资暂不可转出或用于合成建造。',
      };
    }
  }
  return {
    ok: false,
    code: ERROR_CODES.INSUFFICIENT_ITEMS,
    message: `物品 ${ITEM_META[filter.item].name} 数量不足（需要 ${qty}，当前可用 ${usable}）。`,
  };
}

/**
 * Removes `qty` matching items using FIFO order and returns the exact removed slots
 * (preserving mintMark, quality, durability, craftedBy, and banknote metadata).
 */
export function takeMatchingItems(
  slots: InventorySlot[],
  filter: ItemFilter,
  qty: number,
): { ok: true; taken: InventorySlot[] } | { ok: false; code: ErrorCode; message: string } {
  const avail = checkItemAvailability(slots, filter, qty);
  if (!avail.ok) {
    return avail;
  }

  let remaining = qty;
  const taken: InventorySlot[] = [];

  // When spending at the caravan (allowBoundGenesis: true), consume bound GENESIS coins first.
  const indices: number[] = [];
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    if (s && matchesFilter(s, filter)) {
      indices.push(i);
    }
  }
  if (filter.allowBoundGenesis) {
    const activeSec = filter.activeSurvivalSec ?? 0;
    indices.sort((ia, ib) => {
      const sa = slots[ia];
      const sb = slots[ib];
      const ba = sa && isSlotBoundGenesis(sa, activeSec) ? 0 : 1;
      const bb = sb && isSlotBoundGenesis(sb, activeSec) ? 0 : 1;
      return ba - bb;
    });
  }

  for (const idx of indices) {
    if (remaining <= 0) break;
    const slot = slots[idx];
    if (!slot || slot.qty <= 0) continue;
    const takeQty = Math.min(remaining, slot.qty);
    const piece = cloneSlot(slot);
    piece.qty = takeQty;
    if (
      piece.boundUntilActiveSec !== undefined &&
      !isSlotBoundGenesis(piece, filter.activeSurvivalSec ?? 0)
    ) {
      delete piece.boundUntilActiveSec;
    }
    taken.push(piece);
    slot.qty -= takeQty;
    remaining -= takeQty;
  }

  // Clean zero-qty slots
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const slot = slots[i];
    if (!slot || slot.qty <= 0) {
      slots.splice(i, 1);
    }
  }

  return { ok: true, taken };
}

export function canFitWeightDelta(
  currentSlots: readonly InventorySlot[],
  addedSlots: ReadonlyArray<{ item: ItemId; qty: number }>,
  removedSlots: ReadonlyArray<{ item: ItemId; qty: number }> = [],
  maxWeight: number = MAX_CARRY_WEIGHT,
): boolean {
  const current = calculateSlotsWeight(currentSlots);
  const added = calculateSlotsWeight(addedSlots);
  const removed = calculateSlotsWeight(removedSlots);
  return Math.round((current + added - removed) * 1000) / 1000 <= maxWeight + 1e-6;
}

export function checkBundleAvailability(
  slots: readonly InventorySlot[],
  bundle: readonly TradeBundleItem[],
  activeSurvivalSec: number,
  bundleSlotPredicate?: (entry: TradeBundleItem, slot: InventorySlot) => boolean,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  // Clone a lightweight working copy so overlapping filters in one bundle cannot double-count
  const simulated = slots.map(cloneSlot);
  for (const entry of bundle) {
    const res = takeMatchingItems(
      simulated,
      {
        item: entry.item,
        mintMark: entry.mintMark,
        bankId: entry.bankId,
        denomination: entry.denomination,
        allowBoundGenesis: false,
        activeSurvivalSec,
        ...(bundleSlotPredicate
          ? { slotPredicate: (slot: InventorySlot) => bundleSlotPredicate(entry, slot) }
          : {}),
      },
      entry.qty,
    );
    if (!res.ok) {
      return res;
    }
  }
  return { ok: true };
}

export function findBestEquipSlot(
  agent: ServerAgentRecord,
  item: ItemId,
  slotId?: string,
): InventorySlot | null {
  if (slotId !== undefined) {
    return agent.inventory.find((s) => s.slotId === slotId && s.item === item && s.qty > 0) ?? null;
  }

  let best: InventorySlot | null = null;
  let bestScore = -1;
  for (const slot of agent.inventory) {
    if (slot.item !== item || slot.qty <= 0) continue;
    const qualityMult = getQualityMultiplier(slot.quality ?? 'common');
    const dur = slot.durability ?? slot.maxDurability ?? 1;
    const nonBrokenBonus = dur > 0 ? 1000 : 0;
    const score = nonBrokenBonus + qualityMult * 100 + dur * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = slot;
    }
  }
  return best;
}

export function getEquippedSlot(
  agent: ServerAgentRecord,
  kind: 'weapon' | 'armor' | 'tool',
): InventorySlot | null {
  const slotId =
    kind === 'weapon'
      ? agent.equippedWeaponSlotId
      : kind === 'armor'
        ? agent.equippedArmorSlotId
        : agent.equippedToolSlotId;

  if (slotId !== null) {
    return agent.inventory.find((s) => s.slotId === slotId && s.qty > 0) ?? null;
  }

  const itemId =
    kind === 'weapon'
      ? agent.equippedWeapon
      : kind === 'armor'
        ? agent.equippedArmor
        : agent.equippedTool;

  if (itemId !== null) {
    return agent.inventory.find((s) => s.item === itemId && s.qty > 0) ?? null;
  }

  return null;
}

export function syncEquippedPointers(agent: ServerAgentRecord): void {
  const syncKind = (kind: 'weapon' | 'armor' | 'tool'): void => {
    const slot = getEquippedSlot(agent, kind);
    if (kind === 'weapon') {
      agent.equippedWeaponSlotId = slot?.slotId ?? null;
      agent.equippedWeapon = slot?.item ?? null;
    } else if (kind === 'armor') {
      agent.equippedArmorSlotId = slot?.slotId ?? null;
      agent.equippedArmor = slot?.item ?? null;
    } else {
      agent.equippedToolSlotId = slot?.slotId ?? null;
      agent.equippedTool = slot?.item ?? null;
    }
  };
  syncKind('weapon');
  syncKind('armor');
  syncKind('tool');
}

function scoreGearSlot(slot: InventorySlot, preferColdArmor: boolean): number {
  const meta = ITEM_META[slot.item];
  const mult = getQualityMultiplier(slot.quality ?? 'common');
  const durRatio =
    slot.durability !== undefined && slot.maxDurability && slot.maxDurability > 0
      ? slot.durability / slot.maxDurability
      : 1;

  if (meta.category === 'weapon') {
    return (meta.attackBonus ?? 0) * mult * 10 + durRatio;
  }
  if (meta.category === 'tool') {
    return (meta.gatherSpeedReduction ?? 0) * mult * 100 + durRatio;
  }
  if (meta.category === 'armor') {
    const cold = (meta.coldResistance ?? 0) * mult;
    const def = (meta.defenseReduction ?? 0) * mult * 100;
    return preferColdArmor ? cold * 4 + def * 0.5 + durRatio : def * 1.4 + cold * 1.2 + durRatio;
  }
  return 0;
}

export function autoEquipBestGear(agent: ServerAgentRecord, preferColdArmor = false): boolean {
  let changed = false;

  const pickBest = (category: 'weapon' | 'armor' | 'tool'): InventorySlot | null => {
    let best: InventorySlot | null = null;
    let bestScore = -1;
    for (const slot of agent.inventory) {
      if (slot.qty <= 0) continue;
      if (ITEM_META[slot.item].category !== category) continue;
      const score = scoreGearSlot(slot, preferColdArmor);
      if (score > bestScore) {
        bestScore = score;
        best = slot;
      }
    }
    return best;
  };

  const bestWeapon = pickBest('weapon');
  if (
    agent.equippedWeaponSlotId !== (bestWeapon?.slotId ?? null) ||
    agent.equippedWeapon !== (bestWeapon?.item ?? null)
  ) {
    agent.equippedWeaponSlotId = bestWeapon?.slotId ?? null;
    agent.equippedWeapon = bestWeapon?.item ?? null;
    changed = true;
  }

  const bestArmor = pickBest('armor');
  if (
    agent.equippedArmorSlotId !== (bestArmor?.slotId ?? null) ||
    agent.equippedArmor !== (bestArmor?.item ?? null)
  ) {
    agent.equippedArmorSlotId = bestArmor?.slotId ?? null;
    agent.equippedArmor = bestArmor?.item ?? null;
    changed = true;
  }

  const bestTool = pickBest('tool');
  if (
    agent.equippedToolSlotId !== (bestTool?.slotId ?? null) ||
    agent.equippedTool !== (bestTool?.item ?? null)
  ) {
    agent.equippedToolSlotId = bestTool?.slotId ?? null;
    agent.equippedTool = bestTool?.item ?? null;
    changed = true;
  }

  return changed;
}

/**
 * Reduces durability of equipped gear by `wear`. If it reaches 0, removes the broken item
 * and returns its ItemId so the caller can emit a system event.
 */
export function wearEquippedGear(
  agent: ServerAgentRecord,
  kind: 'weapon' | 'armor' | 'tool',
  wear = 1,
): ItemId | null {
  const slot = getEquippedSlot(agent, kind);
  if (!slot || slot.durability === undefined) {
    return null;
  }
  slot.durability = Math.max(0, slot.durability - wear);
  if (slot.durability > 0) {
    return null;
  }

  const brokenItem = slot.item;
  const idx = agent.inventory.indexOf(slot);
  if (idx >= 0) {
    agent.inventory.splice(idx, 1);
  }
  syncEquippedPointers(agent);
  if (agent.standingOrders.autoEquipBestGear) {
    autoEquipBestGear(agent);
  }
  return brokenItem;
}

export function getEquippedArmorColdResistance(agent: ServerAgentRecord): number {
  const armor = getEquippedSlot(agent, 'armor');
  if (!armor) return 0;
  const base = ITEM_META[armor.item].coldResistance ?? 0;
  return base * getQualityMultiplier(armor.quality ?? 'common');
}

export function getEquippedArmorDefenseReduction(agent: ServerAgentRecord): number {
  const armor = getEquippedSlot(agent, 'armor');
  if (!armor) return 0;
  const base = ITEM_META[armor.item].defenseReduction ?? 0;
  return Math.min(0.6, base * getQualityMultiplier(armor.quality ?? 'common'));
}

export function countPhysicalCoinsInSlots(slots: readonly InventorySlot[]): {
  silver: number;
  gold: number;
} {
  let silver = 0;
  let gold = 0;
  for (const slot of slots) {
    if (slot.qty <= 0) continue;
    if (slot.item === 'silver_coin') silver += slot.qty;
    if (slot.item === 'gold_coin') gold += slot.qty;
  }
  return { silver, gold };
}

export function recordCoinBurned(
  state: WorldRuntimeState,
  slots: readonly InventorySlot[],
  bucket: 'genesisBurned' | 'rubbleBurned' | 'lootExpiredBurned',
): void {
  const counts = countPhysicalCoinsInSlots(slots);
  if (counts.silver > 0) {
    state.metrics.silver[bucket] += counts.silver;
    state.dirty.markMeta();
  }
  if (counts.gold > 0) {
    state.metrics.gold[bucket] += counts.gold;
    state.dirty.markMeta();
  }

  // Also decrement issuing bank's circulating note count whenever banknotes are permanently destroyed
  // (expired loot bag, 30% siege rubble, dead/soul deleteAgent) so dead notes never lock demolish forever!
  for (const slot of slots) {
    if (slot.item !== 'banknote' || slot.qty <= 0 || !slot.banknote) continue;
    const bank = state.structures.get(slot.banknote.bankId);
    if (!bank || bank.blueprint !== 'bank' || !bank.bankState) continue;
    if (slot.banknote.denomination === 'silver_coin') {
      bank.bankState.issuedSilverNotes = Math.max(0, bank.bankState.issuedSilverNotes - slot.qty);
    } else {
      bank.bankState.issuedGoldNotes = Math.max(0, bank.bankState.issuedGoldNotes - slot.qty);
    }
    state.dirty.markUpsert('structures', bank.id);
  }
}

/**
 * Splits out ALL currently bound startup slots (`isSlotBoundGenesis === true`, covering BOTH bound
 * GENESIS coins AND caravan-purchased items that inherited `boundUntilActiveSec`) for destruction
 * on `deleteAgent` (GAME_DESIGN.md §6.1 & PROTOCOL.md §3). Unbound coins/items remain in `remaining`.
 */
export function extractBoundGenesisCoins(
  slots: InventorySlot[],
  activeSurvivalSec: number,
): {
  boundGenesisRemoved: InventorySlot[];
  remaining: InventorySlot[];
} {
  const boundGenesisRemoved: InventorySlot[] = [];
  const remaining: InventorySlot[] = [];
  for (const slot of slots) {
    if (slot.qty <= 0) continue;
    if (isSlotBoundGenesis(slot, activeSurvivalSec)) {
      boundGenesisRemoved.push(slot);
    } else {
      remaining.push(slot);
    }
  }
  return { boundGenesisRemoved, remaining };
}

/**
 * Computes exact monetary conservation audit across all active silver_coin & gold_coin holdings
 * (Agents + Structures + LootBags + Market Orders/Claims + Contract Escrow) against world_meta ledger.
 */
export function auditMonetaryConservation(state: WorldRuntimeState): MonetaryAuditReport {
  let silverActual = 0;
  let goldActual = 0;

  const tally = (slots: readonly InventorySlot[]): void => {
    for (const slot of slots) {
      if (slot.qty <= 0) continue;
      if (slot.item === 'silver_coin') silverActual += slot.qty;
      else if (slot.item === 'gold_coin') goldActual += slot.qty;
    }
  };

  for (const agent of state.agents.values()) {
    tally(agent.inventory);
  }
  for (const structure of state.structures.values()) {
    tally(structure.inventory);
  }
  for (const bag of state.lootBags.values()) {
    tally(bag.items);
  }
  for (const orderId of state.openMarketOrderIds) {
    const order = state.marketOrders.get(orderId);
    if (order && order.status === 'open' && order.escrowedQty > 0) {
      if (order.side === 'buy') {
        if (order.currency === 'silver_coin') silverActual += order.escrowedQty;
        else if (order.currency === 'gold_coin') goldActual += order.escrowedQty;
      } else {
        if (order.item === 'silver_coin') silverActual += order.escrowedQty;
        else if (order.item === 'gold_coin') goldActual += order.escrowedQty;
      }
    }
  }
  for (const claimSlots of state.marketClaims.values()) {
    tally(claimSlots);
  }
  for (const escrowSlots of state.contractEscrow.values()) {
    tally(escrowSlots);
  }
  for (const inst of state.institutions.values()) {
    silverActual += inst.treasurySilver;
  }

  const silverExpected = computeExpectedCirculatingSupply(state.metrics.silver);
  const goldExpected = computeExpectedCirculatingSupply(state.metrics.gold);
  const silverDiff = silverActual - silverExpected;
  const goldDiff = goldActual - goldExpected;

  return {
    silverActual,
    silverExpected,
    silverDiff,
    goldActual,
    goldExpected,
    goldDiff,
    ok: silverDiff === 0 && goldDiff === 0,
  };
}

export function assertMonetaryConservation(state: WorldRuntimeState): MonetaryAuditReport {
  const report = auditMonetaryConservation(state);
  if (!report.ok) {
    throw new Error(
      `Monetary conservation violation! silver: actual=${report.silverActual} expected=${report.silverExpected} (diff=${report.silverDiff}); gold: actual=${report.goldActual} expected=${report.goldExpected} (diff=${report.goldDiff})`,
    );
  }
  return report;
}
