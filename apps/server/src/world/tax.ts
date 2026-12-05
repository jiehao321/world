import {
  BOUNDARY_RADIUS,
  ERROR_CODES,
  ITEM_META,
  distance2D,
  getBlueprint,
  type CurrencyCoinId,
  type ErrorCode,
  type InventorySlot,
  type StructureEntity,
  type TribeEntity,
} from '@world/shared';
import {
  addSlotToInventory,
  canFitWeightDelta,
  cloneSlot,
  getCarryWeight,
  takeMatchingItems,
} from './inventory.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

export interface TerritoryTaxQuote {
  taxQty: number;
  treasury: StructureEntity | null;
  tribe: TribeEntity | null;
}

/**
 * Finds the nearest intact `treasury` belonging to `tribeId` relative to `(x, z)` that can fit at
 * least `minQty` units of `currency` (deterministic distance + ID tie-breaking).
 */
export function findNearestTribeTreasuryWithCapacity(
  state: WorldRuntimeState,
  tribeId: string,
  x: number,
  z: number,
  currency: CurrencyCoinId,
  minQty = 1,
): StructureEntity | null {
  const bp = getBlueprint('treasury');
  let best: StructureEntity | null = null;
  let bestDist = Infinity;

  for (const s of state.structures.values()) {
    if (s.blueprint !== 'treasury' || s.hp <= 0 || s.tribeId !== tribeId) continue;
    if (
      minQty > 0 &&
      !canFitWeightDelta(s.inventory, [{ item: currency, qty: minQty }], [], bp.storageCapacity)
    ) {
      continue;
    }
    const dist = distance2D(x, z, s.x, s.z);
    if (
      dist < bestDist - 1e-6 ||
      (Math.abs(dist - bestDist) <= 1e-6 && best !== null && s.id < best.id)
    ) {
      bestDist = dist;
      best = s;
    }
  }
  return best;
}

/**
 * Finds the nearest intact `treasury` belonging to `tribeId` relative to `(x, z)`
 * with deterministic ID tie-breaking.
 */
export function findNearestTribeTreasury(
  state: WorldRuntimeState,
  tribeId: string,
  x: number,
  z: number,
): StructureEntity | null {
  return findNearestTribeTreasuryWithCapacity(state, tribeId, x, z, 'silver_coin', 0);
}

/**
 * Deterministically resolves territory trade tax for a shop or market at `(x, z)`
 * (GAME_DESIGN.md §6.4):
 * - Selects nearest covering tribal `boundary_stone` within `BOUNDARY_RADIUS = 10`
 * - If no tribe, `tradeTaxBps <= 0`, or no intact `treasury`, returns `taxQty = 0`
 * - Caps `taxQty` to remaining weight capacity of the `treasury` so coins are never lost
 */
export function computeCapacitySafeTradeTax(
  state: WorldRuntimeState,
  x: number,
  z: number,
  currency: CurrencyCoinId,
  grossCoins: number,
): TerritoryTaxQuote {
  if (grossCoins <= 0) {
    return { taxQty: 0, treasury: null, tribe: null };
  }

  let bestStone: StructureEntity | null = null;
  let bestDist = Infinity;
  for (const s of state.structures.values()) {
    if (s.blueprint !== 'boundary_stone' || s.hp <= 0 || s.tribeId === null) continue;
    const dist = distance2D(x, z, s.x, s.z);
    if (dist > BOUNDARY_RADIUS) continue;
    if (
      dist < bestDist - 1e-6 ||
      (Math.abs(dist - bestDist) <= 1e-6 && bestStone !== null && s.id < bestStone.id)
    ) {
      bestDist = dist;
      bestStone = s;
    }
  }

  if (!bestStone || bestStone.tribeId === null) {
    return { taxQty: 0, treasury: null, tribe: null };
  }

  const tribe = state.tribes.get(bestStone.tribeId);
  if (!tribe || tribe.tradeTaxBps <= 0) {
    return { taxQty: 0, treasury: null, tribe: tribe ?? null };
  }

  const treasury = findNearestTribeTreasuryWithCapacity(state, tribe.id, x, z, currency, 1);
  if (!treasury) {
    return { taxQty: 0, treasury: null, tribe };
  }

  const desiredTax = Math.min(grossCoins, Math.floor((grossCoins * tribe.tradeTaxBps) / 10000));
  if (desiredTax <= 0) {
    return { taxQty: 0, treasury: null, tribe };
  }

  const bp = getBlueprint('treasury');
  const remainingWeight = Math.max(0, bp.storageCapacity - getCarryWeight(treasury.inventory));
  const unitWeight = ITEM_META[currency].weight;
  const maxUnitsByWeight =
    unitWeight > 0 ? Math.floor((remainingWeight + 1e-6) / unitWeight) : desiredTax;
  const taxQty = Math.max(0, Math.min(desiredTax, maxUnitsByWeight));

  return {
    taxQty,
    treasury: taxQty > 0 ? treasury : null,
    tribe,
  };
}

/**
 * Exact FIFO slicer splitting `coinSlots` into `taxSlots` (`sum === taxQty`) and
 * `remainderSlots` (`sum === total - taxQty`) preserving all `mintMark` metadata with zero diff.
 */
export function splitCoinSlotsForTax(
  coinSlots: readonly InventorySlot[],
  taxQty: number,
): { taxSlots: InventorySlot[]; remainderSlots: InventorySlot[] } {
  if (taxQty <= 0) {
    return {
      taxSlots: [],
      remainderSlots: coinSlots.filter((s) => s.qty > 0).map(cloneSlot),
    };
  }

  let taxRemaining = taxQty;
  const taxSlots: InventorySlot[] = [];
  const remainderSlots: InventorySlot[] = [];

  for (const slot of coinSlots) {
    if (slot.qty <= 0) continue;
    if (taxRemaining <= 0) {
      remainderSlots.push(cloneSlot(slot));
      continue;
    }

    const toTax = Math.min(taxRemaining, slot.qty);
    const taxPiece = cloneSlot(slot);
    taxPiece.qty = toTax;
    taxSlots.push(taxPiece);
    taxRemaining -= toTax;

    const leftover = slot.qty - toTax;
    if (leftover > 0) {
      const remPiece = cloneSlot(slot);
      remPiece.qty = leftover;
      remainderSlots.push(remPiece);
    }
  }

  return { taxSlots, remainderSlots };
}

/**
 * Extension hook for `building.ts` (`collectBuildTax`) routing member build tax into the nearest
 * tribe `treasury` with capacity-safe fallback and strict conservation.
 */
export function collectMemberBuildTaxHook(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  tribe: TribeEntity,
  amount: number,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  if (amount <= 0) {
    return { ok: true };
  }

  const { state } = ctx;
  const treasury = findNearestTribeTreasuryWithCapacity(
    state,
    tribe.id,
    agent.x,
    agent.z,
    'silver_coin',
    amount,
  );
  if (!treasury) {
    // No intact treasury with remaining capacity: fall back gracefully without blocking construction
    return { ok: true };
  }

  const taken = takeMatchingItems(
    agent.inventory,
    {
      item: 'silver_coin',
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    amount,
  );
  if (!taken.ok) {
    return {
      ok: false,
      code:
        taken.code === ERROR_CODES.GENESIS_COIN_BOUND
          ? ERROR_CODES.GENESIS_COIN_BOUND
          : ERROR_CODES.INSUFFICIENT_TAX,
      message: `部落领地建造税需要 ${amount} 枚非绑定银币。`,
    };
  }

  for (const coinSlot of taken.taken) {
    addSlotToInventory(treasury.inventory, coinSlot, state.idGen);
  }
  state.dirty.markUpsert('structures', treasury.id);
  state.dirty.markUpsert('agents', agent.id);
  return { ok: true };
}
