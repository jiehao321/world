import {
  CONTRACT_MAX_DUE_DAYS,
  DAY_DURATION_SECONDS,
  DESTROYED_FINANCE_DROP_RATIO,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  PRICE_BOARD_LINK_RADIUS,
  distance2D,
  type ActionResult,
  type CurrencyCoinId,
  type InventorySlot,
  type ItemId,
  type MarketOrder,
  type MarketOrderSide,
  type MarketPriceLevel,
  type MarketQuoteView,
  type MarketTradeRecord,
  type PublicMarketTick,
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
import { computeCapacitySafeTradeTax, splitCoinSlotsForTax } from './tax.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const MAX_OPEN_ORDERS_PER_AGENT_PER_MARKET = 20;
const DEFAULT_ORDER_TTL_DAYS = 7;
const MAX_MATURE_PUBLIC_TICKS = 500;
const MAX_PENDING_PUBLIC_TICKS = 500;
const MAX_IN_MEMORY_MARKET_TRADES = 1000;
const MAX_IN_MEMORY_MARKET_ORDERS = 2000;
const MAX_MARKET_ESCROW_VALUE = 100_000_000;

export function marketClaimKey(marketStructureId: string, agentId: string): string {
  return `${marketStructureId}:${agentId}`;
}

function marketDayKey(
  marketStructureId: string,
  item: ItemId,
  currency: CurrencyCoinId,
  day: number,
): string {
  return `${marketStructureId}|${item}|${currency}|${day}`;
}

/**
 * Deterministically finds the nearest intact `market_hall` within `PRICE_BOARD_LINK_RADIUS (16)`
 * using distance + lexicographical `id` tie-breaking.
 */
export function findNearestMarketHall(
  state: WorldRuntimeState,
  x: number,
  z: number,
  excludeMarketId?: string,
): StructureEntity | null {
  let best: StructureEntity | null = null;
  let bestDist = Infinity;
  for (const s of state.structures.values()) {
    if (s.blueprint !== 'market_hall' || s.hp <= 0 || s.id === excludeMarketId) continue;
    const d = distance2D(x, z, s.x, s.z);
    if (d > PRICE_BOARD_LINK_RADIUS) continue;
    if (
      d < bestDist - 1e-6 ||
      (Math.abs(d - bestDist) <= 1e-6 && best !== null && s.id < best.id)
    ) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

/**
 * Returns true if `marketStructureId` currently holds any open order OR unclaimed `marketClaims`
 * belonging to a citizen OTHER than `actorId` (blocks zero-crime rug-pull `demolish`!).
 */
export function hasForeignMarketCustody(
  state: WorldRuntimeState,
  marketStructureId: string,
  actorId: string,
): boolean {
  for (const orderId of state.openMarketOrderIds) {
    const order = state.marketOrders.get(orderId);
    if (
      order &&
      order.marketStructureId === marketStructureId &&
      order.status === 'open' &&
      order.agentId !== actorId
    ) {
      return true;
    }
  }
  const prefix = `${marketStructureId}:`;
  for (const [key, slots] of state.marketClaims.entries()) {
    if (!key.startsWith(prefix)) continue;
    const claimantId = key.slice(prefix.length);
    if (claimantId !== actorId && slots.some((s) => s.qty > 0)) {
      return true;
    }
  }
  return false;
}

/** Prunes already-flushed terminal orders from RAM once map exceeds `MAX_IN_MEMORY_MARKET_ORDERS`. */
function pruneTerminalMarketOrders(state: WorldRuntimeState): void {
  if (state.marketOrders.size <= MAX_IN_MEMORY_MARKET_ORDERS) return;
  const dirtyUpserts = state.dirty.buckets.marketOrders.upsert;
  for (const [id, order] of state.marketOrders.entries()) {
    if (state.marketOrders.size <= MAX_IN_MEMORY_MARKET_ORDERS) break;
    if (order.status !== 'open' && !state.openMarketOrderIds.has(id) && !dirtyUpserts.has(id)) {
      state.marketOrders.delete(id);
    }
  }
}

function addSlotsToMarketClaims(
  state: WorldRuntimeState,
  marketStructureId: string,
  agentId: string,
  incoming: readonly InventorySlot[],
): void {
  if (incoming.length === 0) return;
  const key = marketClaimKey(marketStructureId, agentId);
  const bucket = state.marketClaims.get(key) ?? [];
  for (const slot of incoming) {
    if (slot.qty > 0) {
      addSlotToInventory(bucket, slot, state.idGen);
    }
  }
  state.marketClaims.set(key, bucket);
  state.dirty.markMeta();
}

function getOrSynthesizeOrderEscrow(state: WorldRuntimeState, order: MarketOrder): InventorySlot[] {
  const existing = state.orderEscrow.get(order.id);
  if (existing) return existing;

  // Defensive fallback if an order was loaded without explicit escrow slots
  const synthesized: InventorySlot[] = [];
  if (order.escrowedQty > 0) {
    const item = order.side === 'buy' ? order.currency : order.item;
    synthesized.push({ item, qty: order.escrowedQty });
  }
  state.orderEscrow.set(order.id, synthesized);
  return synthesized;
}

function sliceExactSlotsFromEscrow(escrow: InventorySlot[], qty: number): InventorySlot[] {
  let remaining = qty;
  const taken: InventorySlot[] = [];

  for (const slot of escrow) {
    if (remaining <= 0) break;
    if (slot.qty <= 0) continue;
    const takeQty = Math.min(remaining, slot.qty);
    const piece = cloneSlot(slot);
    piece.qty = takeQty;
    taken.push(piece);
    slot.qty -= takeQty;
    remaining -= takeQty;
  }

  for (let i = escrow.length - 1; i >= 0; i -= 1) {
    const s = escrow[i];
    if (!s || s.qty <= 0) {
      escrow.splice(i, 1);
    }
  }

  return taken;
}

/**
 * DoS-resistant compaction of `state.publicMarketTicks`:
 * - Mature entries (`tick <= cutoffTick`) are deduplicated to latest snapshot per `(market, item, currency, day)`
 *   and protected in their own quota (`MAX_MATURE_PUBLIC_TICKS`) so pending micro-trade spam inside the 240s delay
 *   window can NEVER evict already-public mature market history!
 * - Pending entries (`tick > cutoffTick`) are bounded separately (`MAX_PENDING_PUBLIC_TICKS`), dropping only redundant
 *   intermediate snapshots from the most-flooded key first so distinct unspammed pairs remain preserved.
 */
function compactPublicMarketTicks(state: WorldRuntimeState): void {
  const delayTicks = Math.round(state.config.marketPublicDelaySec / state.dt);
  const cutoffTick = state.tick - delayTicks;

  const matureByKey = new Map<string, PublicMarketTick>();
  const pending: PublicMarketTick[] = [];

  for (const entry of state.publicMarketTicks) {
    if (entry.tick <= cutoffTick) {
      const k = marketDayKey(entry.marketStructureId, entry.item, entry.currency, entry.day);
      const prev = matureByKey.get(k);
      if (!prev || entry.tick >= prev.tick) {
        matureByKey.set(k, entry);
      }
    } else {
      pending.push(entry);
    }
  }

  let matureList = Array.from(matureByKey.values()).sort((a, b) => a.tick - b.tick);
  if (matureList.length > MAX_MATURE_PUBLIC_TICKS) {
    matureList = matureList.slice(matureList.length - MAX_MATURE_PUBLIC_TICKS);
  }

  // Bound pending buffer separately without touching mature entries
  if (pending.length > MAX_PENDING_PUBLIC_TICKS) {
    const counts = new Map<string, number>();
    for (const p of pending) {
      const k = marketDayKey(p.marketStructureId, p.item, p.currency, p.day);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    while (pending.length > MAX_PENDING_PUBLIC_TICKS) {
      // Find the most-flooded key (preferring keys with > 1 pending snapshots)
      let topKey = '';
      let topCount = 0;
      for (const [k, cnt] of counts.entries()) {
        if (cnt > topCount) {
          topCount = cnt;
          topKey = k;
        }
      }
      if (topCount > 1) {
        const dropIdx = pending.findIndex(
          (p) => marketDayKey(p.marketStructureId, p.item, p.currency, p.day) === topKey,
        );
        if (dropIdx >= 0) {
          pending.splice(dropIdx, 1);
          counts.set(topKey, topCount - 1);
          continue;
        }
      }
      // Only reached if > MAX_PENDING_PUBLIC_TICKS distinct keys exist within 240s
      const removed = pending.shift();
      if (removed) {
        const rk = marketDayKey(
          removed.marketStructureId,
          removed.item,
          removed.currency,
          removed.day,
        );
        counts.set(rk, Math.max(0, (counts.get(rk) ?? 1) - 1));
      }
    }
  }

  state.publicMarketTicks.length = 0;
  state.publicMarketTicks.push(...matureList, ...pending);
}

function appendPublicMarketTick(
  state: WorldRuntimeState,
  market: StructureEntity,
  trade: MarketTradeRecord,
): void {
  // O(1) running same-day aggregate per (market, item, currency, day)
  const key = marketDayKey(trade.marketStructureId, trade.item, trade.currency, trade.day);
  const agg = state.marketDayAggregates.get(key) ?? { value: 0, volume: 0, count: 0 };
  agg.value += trade.qty * trade.unitPrice;
  agg.volume += trade.qty;
  agg.count += 1;
  state.marketDayAggregates.set(key, agg);

  const avgPrice = agg.volume > 0 ? Number((agg.value / agg.volume).toFixed(2)) : trade.unitPrice;
  const tickEntry: PublicMarketTick = {
    marketStructureId: market.id,
    marketName: `${market.ownerName}的城市交易所`,
    item: trade.item,
    currency: trade.currency,
    avgPrice,
    lastPrice: trade.unitPrice,
    volume: agg.volume,
    tradeCount: agg.count,
    day: trade.day,
    tick: trade.tick,
  };

  // Coalesce multiple fills on the exact same (market, item, currency, day, tick) in-place
  for (let i = state.publicMarketTicks.length - 1; i >= 0; i -= 1) {
    const existing = state.publicMarketTicks[i];
    if (!existing || existing.tick < trade.tick) break;
    if (
      existing.tick === trade.tick &&
      existing.marketStructureId === trade.marketStructureId &&
      existing.item === trade.item &&
      existing.currency === trade.currency &&
      existing.day === trade.day
    ) {
      state.publicMarketTicks[i] = tickEntry;
      return;
    }
  }

  state.publicMarketTicks.push(tickEntry);
  if (state.publicMarketTicks.length > MAX_MATURE_PUBLIC_TICKS + MAX_PENDING_PUBLIC_TICKS) {
    compactPublicMarketTicks(state);
  }
}

/** Rebuilds delayed public market tick history & O(1) day aggregates from persisted `marketTrades`. */
export function rebuildPublicMarketTicksFromTrades(state: WorldRuntimeState): void {
  state.publicMarketTicks.length = 0;
  state.marketDayAggregates.clear();

  for (const trade of state.marketTrades) {
    const market = state.structures.get(trade.marketStructureId);
    const marketName = market ? `${market.ownerName}的城市交易所` : '城市交易所';
    const key = marketDayKey(trade.marketStructureId, trade.item, trade.currency, trade.day);
    const agg = state.marketDayAggregates.get(key) ?? { value: 0, volume: 0, count: 0 };
    agg.value += trade.qty * trade.unitPrice;
    agg.volume += trade.qty;
    agg.count += 1;
    state.marketDayAggregates.set(key, agg);

    const tickEntry: PublicMarketTick = {
      marketStructureId: trade.marketStructureId,
      marketName,
      item: trade.item,
      currency: trade.currency,
      avgPrice: Number((agg.value / Math.max(1, agg.volume)).toFixed(2)),
      lastPrice: trade.unitPrice,
      volume: agg.volume,
      tradeCount: agg.count,
      day: trade.day,
      tick: trade.tick,
    };

    const lastIdx = state.publicMarketTicks.length - 1;
    const prev = lastIdx >= 0 ? state.publicMarketTicks[lastIdx] : undefined;
    if (
      prev &&
      prev.tick === trade.tick &&
      prev.marketStructureId === trade.marketStructureId &&
      prev.item === trade.item &&
      prev.currency === trade.currency &&
      prev.day === trade.day
    ) {
      state.publicMarketTicks[lastIdx] = tickEntry;
    } else {
      state.publicMarketTicks.push(tickEntry);
    }
  }

  compactPublicMarketTicks(state);
}

/**
 * Tier-3 City Market limit order placement & price-time priority matching (`market_order`,
 * GAME_DESIGN.md §6.2 & PROTOCOL.md §1.3):
 * - Physical presence required (`<= INTERACT_RADIUS`)
 * - Rejects self-crossing orders (`SELF_TRADE_FORBIDDEN`) BEFORE mutating escrow
 * - Rejects bound `GENESIS` coins (`GENESIS_COIN_BOUND`)
 * - Escrows coins (buy) or goods (sell) atomically, matches at maker price, refunds buyer
 *   price improvement cleanly into `marketClaims`, routes territory `tradeTaxBps` to `treasury`
 */
export function executeMarketOrder(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  side: MarketOrderSide,
  item: ItemId,
  qty: number,
  currency: CurrencyCoinId,
  limitPrice: number,
  ttlDays?: number,
): ActionResult {
  const { state, worldTime } = ctx;
  const market = state.structures.get(structureId);
  if (!market || market.hp <= 0 || market.blueprint !== 'market_hall') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标城市交易所不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, market.x, market.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在城市交易所 3.2 格范围内才能下单。',
      serverTick: state.tick,
    };
  }

  if (item === 'banknote' || item === currency) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message:
        item === 'banknote'
          ? '银票含钱庄信用差异，不可在交易所同质挂单，请使用面对面交易 trade_offer。'
          : '挂单标的物品不能与计价币种相同。',
      serverTick: state.tick,
    };
  }

  if (
    !Number.isInteger(qty) ||
    qty < 1 ||
    !Number.isInteger(limitPrice) ||
    limitPrice < 1 ||
    qty * limitPrice > MAX_MARKET_ESCROW_VALUE
  ) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '挂单数量或限价参数非法或超出安全上限。',
      serverTick: state.tick,
    };
  }

  // Enforce per-agent open order limit at this market hall (O(open orders))
  let ownOpenCount = 0;
  for (const orderId of state.openMarketOrderIds) {
    const existing = state.marketOrders.get(orderId);
    if (
      existing &&
      existing.marketStructureId === market.id &&
      existing.agentId === agent.id &&
      existing.status === 'open'
    ) {
      ownOpenCount += 1;
    }
  }
  if (ownOpenCount >= MAX_OPEN_ORDERS_PER_AGENT_PER_MARKET) {
    return {
      ok: false,
      code: ERROR_CODES.TRADE_LIMIT,
      message: `你在该交易所的未成交挂单已达上限（${MAX_OPEN_ORDERS_PER_AGENT_PER_MARKET} 笔）。`,
      serverTick: state.tick,
    };
  }

  // Check self-match prohibition BEFORE mutating any escrow (GAME_DESIGN.md §6.2)
  const oppositeSide: MarketOrderSide = side === 'buy' ? 'sell' : 'buy';
  const restingOpposite: MarketOrder[] = [];

  for (const orderId of state.openMarketOrderIds) {
    const existing = state.marketOrders.get(orderId);
    if (
      !existing ||
      existing.marketStructureId !== market.id ||
      existing.status !== 'open' ||
      existing.remainingQty <= 0 ||
      existing.side !== oppositeSide ||
      existing.item !== item ||
      existing.currency !== currency
    ) {
      continue;
    }

    const crosses =
      side === 'buy' ? existing.limitPrice <= limitPrice : existing.limitPrice >= limitPrice;

    if (crosses) {
      if (existing.agentId === agent.id) {
        return {
          ok: false,
          code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
          message: '禁止与本人在交易所的反向挂单价交叉自成交。',
          serverTick: state.tick,
        };
      }
      restingOpposite.push(existing);
    }
  }

  // Validate & atomically escrow taker's funds/goods (strictly forbidding bound GENESIS coins!)
  const escrowItem: ItemId = side === 'buy' ? currency : item;
  const initialEscrowQty = side === 'buy' ? qty * limitPrice : qty;

  const avail = checkItemAvailability(
    agent.inventory,
    {
      item: escrowItem,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    initialEscrowQty,
  );
  if (!avail.ok) {
    return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
  }

  const prevToolSlotId = agent.equippedToolSlotId;
  const taken = takeMatchingItems(
    agent.inventory,
    {
      item: escrowItem,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    initialEscrowQty,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  syncEquippedPointers(agent);
  if (
    agent.activeTask?.kind === 'gather' &&
    prevToolSlotId !== null &&
    agent.equippedToolSlotId !== prevToolSlotId
  ) {
    agent.activeTask = null;
  }

  const effectiveTtlDays = Math.max(
    1,
    Math.min(CONTRACT_MAX_DUE_DAYS, Math.floor(ttlDays ?? DEFAULT_ORDER_TTL_DAYS)),
  );
  const ttlTicks = Math.round((effectiveTtlDays * DAY_DURATION_SECONDS) / state.dt);

  const incoming: MarketOrder = {
    id: state.idGen.next('ord'),
    marketStructureId: market.id,
    agentId: agent.id,
    agentName: agent.name,
    side,
    item,
    qty,
    remainingQty: qty,
    currency,
    limitPrice,
    escrowedQty: initialEscrowQty,
    createdTick: state.tick,
    expiresAtTick: state.tick + ttlTicks,
    status: 'open',
  };

  const incomingEscrow: InventorySlot[] = taken.taken.map(cloneSlot);
  state.marketOrders.set(incoming.id, incoming);
  state.openMarketOrderIds.add(incoming.id);
  state.orderEscrow.set(incoming.id, incomingEscrow);

  // Price-time priority sort for resting opposite orders
  restingOpposite.sort((a, b) => {
    if (a.limitPrice !== b.limitPrice) {
      return side === 'buy' ? a.limitPrice - b.limitPrice : b.limitPrice - a.limitPrice;
    }
    if (a.createdTick !== b.createdTick) {
      return a.createdTick - b.createdTick;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  let filledTotalQty = 0;
  let totalGrossValue = 0;
  let totalTaxPaid = 0;

  for (const maker of restingOpposite) {
    if (incoming.remainingQty <= 0) break;
    if (maker.status !== 'open' || maker.remainingQty <= 0) continue;

    const fillQty = Math.min(incoming.remainingQty, maker.remainingQty);
    const execPrice = maker.limitPrice; // Maker (resting) price-time execution rule
    const execTotal = fillQty * execPrice;

    const buyOrder = side === 'buy' ? incoming : maker;
    const sellOrder = side === 'sell' ? incoming : maker;
    const buyEscrow = side === 'buy' ? incomingEscrow : getOrSynthesizeOrderEscrow(state, maker);
    const sellEscrow = side === 'sell' ? incomingEscrow : getOrSynthesizeOrderEscrow(state, maker);

    // Pull exact committed buyer escrow (`fillQty * buyOrder.limitPrice`) & seller goods (`fillQty`)
    const committedCoinsQty = fillQty * buyOrder.limitPrice;
    const committedCoinSlots = sliceExactSlotsFromEscrow(buyEscrow, committedCoinsQty);
    const soldItemSlots = sliceExactSlotsFromEscrow(sellEscrow, fillQty);

    buyOrder.remainingQty -= fillQty;
    buyOrder.escrowedQty -= committedCoinsQty;
    sellOrder.remainingQty -= fillQty;
    sellOrder.escrowedQty -= fillQty;

    // Split buyer committed coins into execution price (`execTotal`) + buyer price improvement refund
    const priceImprovementRefund = committedCoinsQty - execTotal;
    const { taxSlots: execPaymentSlots, remainderSlots: refundSlots } = splitCoinSlotsForTax(
      committedCoinSlots,
      execTotal,
    );

    // Route territory trade tax from `execPaymentSlots` into controlling tribe's `treasury`
    const { taxQty, treasury } = computeCapacitySafeTradeTax(
      state,
      market.x,
      market.z,
      currency,
      execTotal,
    );
    const { taxSlots, remainderSlots: sellerNetSlots } = splitCoinSlotsForTax(
      execPaymentSlots,
      taxQty,
    );

    if (treasury && taxSlots.length > 0) {
      for (const tSlot of taxSlots) {
        addSlotToInventory(treasury.inventory, tSlot, state.idGen);
      }
      state.dirty.markUpsert('structures', treasury.id);
    }

    // Credit buyer's purchased goods + any price improvement refund to buyer's marketClaims
    addSlotsToMarketClaims(state, market.id, buyOrder.agentId, soldItemSlots);
    if (priceImprovementRefund > 0 && refundSlots.length > 0) {
      addSlotsToMarketClaims(state, market.id, buyOrder.agentId, refundSlots);
    }

    // Credit seller's net proceeds to seller's marketClaims
    addSlotsToMarketClaims(state, market.id, sellOrder.agentId, sellerNetSlots);

    if (maker.remainingQty <= 0) {
      maker.status = 'filled';
      maker.remainingQty = 0;
      maker.escrowedQty = 0;
      state.openMarketOrderIds.delete(maker.id);
      state.orderEscrow.delete(maker.id);
    }
    state.dirty.markUpsert('marketOrders', maker.id);

    const tradeRecord: MarketTradeRecord = {
      id: state.idGen.next('trd'),
      marketStructureId: market.id,
      buyOrderId: buyOrder.id,
      sellOrderId: sellOrder.id,
      buyerId: buyOrder.agentId,
      sellerId: sellOrder.agentId,
      item,
      qty: fillQty,
      currency,
      unitPrice: execPrice,
      taxPaid: taxQty,
      tick: state.tick,
      day: worldTime.day,
    };

    state.marketTrades.push(tradeRecord);
    if (state.marketTrades.length > MAX_IN_MEMORY_MARKET_TRADES) {
      state.marketTrades.splice(0, state.marketTrades.length - MAX_IN_MEMORY_MARKET_TRADES);
    }
    state.dirty.addMarketTrade(tradeRecord);
    appendPublicMarketTick(state, market, tradeRecord);

    if (currency === 'silver_coin') {
      state.metrics.totalMarketVolumeSilver += execTotal;
    } else {
      state.metrics.totalMarketVolumeGold += execTotal;
    }

    filledTotalQty += fillQty;
    totalGrossValue += execTotal;
    totalTaxPaid += taxQty;

    // Notify resting maker non-urgently
    const makerAgent = state.agents.get(maker.agentId);
    if (makerAgent) {
      ctx.pushEvent(
        makerAgent,
        {
          kind: 'market',
          actorId: agent.id,
          actorName: agent.name,
          structureId: market.id,
          item,
          qty: fillQty,
          message: `你在交易所的 ${maker.side === 'buy' ? '买单' : '卖单'} (${maker.id}) 成交 ${ITEM_META[item].name}×${fillQty}（成交价 ${execPrice} ${ITEM_META[currency].name}），请到场调用 market_claim 领取款货。`,
        },
        { urgent: false },
      );
    }
  }

  if (incoming.remainingQty <= 0) {
    incoming.status = 'filled';
    incoming.remainingQty = 0;
    incoming.escrowedQty = 0;
    state.openMarketOrderIds.delete(incoming.id);
    state.orderEscrow.delete(incoming.id);
  }

  state.dirty.markUpsert('marketOrders', incoming.id);
  state.dirty.markUpsert('agents', agent.id);
  state.dirty.markMeta();
  pruneTerminalMarketOrders(state);

  const summaryMsg =
    filledTotalQty === 0
      ? `限价${side === 'buy' ? '买单' : '卖单'}已挂入盘口 (${incoming.id})：${ITEM_META[item].name}×${qty} @ ${limitPrice} ${ITEM_META[currency].name}。`
      : incoming.remainingQty === 0
        ? `限价单 (${incoming.id}) 全部成交 ${ITEM_META[item].name}×${filledTotalQty}（总额 ${totalGrossValue} ${ITEM_META[currency].name}${totalTaxPaid > 0 ? `，领地税 ${totalTaxPaid}` : ''}），请调用 market_claim 领取。`
        : `限价单 (${incoming.id}) 部分成交 ${filledTotalQty}/${qty}，剩余 ${incoming.remainingQty} 挂入盘口。`;

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: summaryMsg,
    serverTick: state.tick,
  };
}

/**
 * Cancels an open order at a `market_hall` (physical presence required) and refunds remaining
 * escrowed coins/items directly to agent inventory (overflowing into `marketClaims` if overweight).
 */
export function executeMarketCancelOrder(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  orderId: string,
): ActionResult {
  const { state } = ctx;
  const market = state.structures.get(structureId);
  if (!market || market.hp <= 0 || market.blueprint !== 'market_hall') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标城市交易所不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, market.x, market.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在城市交易所 3.2 格范围内才能撤单。',
      serverTick: state.tick,
    };
  }

  const order = state.marketOrders.get(orderId);
  if (!order || order.marketStructureId !== market.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标挂单不存在。',
      serverTick: state.tick,
    };
  }

  if (order.agentId !== agent.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '只能撤销本人提交的交易所挂单。',
      serverTick: state.tick,
    };
  }

  if (order.status !== 'open') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `挂单当前状态为 ${order.status}，无法撤销。`,
      serverTick: state.tick,
    };
  }

  const escrowSlots = getOrSynthesizeOrderEscrow(state, order);
  order.status = 'cancelled';
  order.remainingQty = 0;
  order.escrowedQty = 0;
  state.openMarketOrderIds.delete(order.id);
  state.orderEscrow.delete(order.id);
  state.dirty.markUpsert('marketOrders', order.id);

  const overflow: InventorySlot[] = [];
  for (const slot of escrowSlots) {
    if (slot.qty <= 0) continue;
    if (canFitWeightDelta(agent.inventory, [slot], [], MAX_CARRY_WEIGHT)) {
      addSlotToInventory(agent.inventory, slot, state.idGen);
    } else {
      overflow.push(slot);
    }
  }

  if (overflow.length > 0) {
    addSlotsToMarketClaims(state, market.id, agent.id, overflow);
  }

  syncEquippedPointers(agent);
  if (agent.standingOrders.autoEquipBestGear) {
    autoEquipBestGear(agent);
  }

  state.dirty.markUpsert('agents', agent.id);
  state.dirty.markMeta();

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message:
      overflow.length > 0
        ? `已撤销挂单 (${order.id})，部分超重托管物资已转入待领账户（请清空背包后调用 market_claim）。`
        : `已撤销挂单 (${order.id}) 并退还全部托管款货。`,
    serverTick: state.tick,
  };
}

/**
 * Claims settled goods, coin proceeds, and expired/overflow escrow from a `market_hall`
 * (physical presence required, strictly enforcing `MAX_CARRY_WEIGHT = 100`).
 */
export function executeMarketClaim(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
): ActionResult {
  const { state } = ctx;
  const market = state.structures.get(structureId);
  if (!market || market.hp <= 0 || market.blueprint !== 'market_hall') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标城市交易所不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, market.x, market.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须在城市交易所 3.2 格范围内才能领取待提款货。',
      serverTick: state.tick,
    };
  }

  const key = marketClaimKey(market.id, agent.id);
  const pending = state.marketClaims.get(key);
  if (!pending || pending.length === 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '你在该交易所没有待领取的款货。',
      serverTick: state.tick,
    };
  }

  let claimedUnits = 0;
  const leftover: InventorySlot[] = [];

  for (const slot of pending) {
    if (slot.qty <= 0) continue;
    if (canFitWeightDelta(agent.inventory, [slot], [], MAX_CARRY_WEIGHT)) {
      addSlotToInventory(agent.inventory, slot, state.idGen);
      claimedUnits += slot.qty;
    } else if (ITEM_META[slot.item].stackable) {
      const unitWeight = ITEM_META[slot.item].weight;
      const room = Math.max(0, MAX_CARRY_WEIGHT - getCarryWeight(agent.inventory));
      const maxUnits = unitWeight > 0 ? Math.floor((room + 1e-6) / unitWeight) : slot.qty;
      const takeQty = Math.max(0, Math.min(slot.qty, maxUnits));
      if (takeQty > 0) {
        const part = cloneSlot(slot);
        part.qty = takeQty;
        addSlotToInventory(agent.inventory, part, state.idGen);
        claimedUnits += takeQty;
        const rem = cloneSlot(slot);
        rem.qty = slot.qty - takeQty;
        if (rem.qty > 0) leftover.push(rem);
      } else {
        leftover.push(slot);
      }
    } else {
      leftover.push(slot);
    }
  }

  if (claimedUnits === 0) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '背包负重已满，无法领取任何待提款货。',
      serverTick: state.tick,
    };
  }

  if (leftover.length === 0) {
    state.marketClaims.delete(key);
  } else {
    state.marketClaims.set(key, leftover);
  }

  syncEquippedPointers(agent);
  if (agent.standingOrders.autoEquipBestGear) {
    autoEquipBestGear(agent);
  }
  state.dirty.markUpsert('agents', agent.id);
  state.dirty.markMeta();

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message:
      leftover.length > 0
        ? `已领取 ${claimedUnits} 件款货，仍有部分因负重上限暂存交易所。`
        : `已全部领取 ${claimedUnits} 件交易所待提款货。`,
    serverTick: state.tick,
  };
}

/** Expires timed-out open market orders cleanly into each owner's `marketClaims` bucket. */
export function stepMarketOrdersExpiration(ctx: WorldExtensionContext): void {
  const { state } = ctx;
  for (const orderId of Array.from(state.openMarketOrderIds)) {
    const order = state.marketOrders.get(orderId);
    if (!order || order.status !== 'open') {
      state.openMarketOrderIds.delete(orderId);
      continue;
    }
    if (state.tick < order.expiresAtTick) continue;

    const escrowSlots = getOrSynthesizeOrderEscrow(state, order);
    order.status = 'expired';
    order.remainingQty = 0;
    order.escrowedQty = 0;
    state.openMarketOrderIds.delete(order.id);
    state.orderEscrow.delete(order.id);

    if (escrowSlots.length > 0) {
      addSlotsToMarketClaims(state, order.marketStructureId, order.agentId, escrowSlots);
    }

    state.dirty.markUpsert('marketOrders', order.id);
    state.dirty.markMeta();
  }
}

/**
 * Local physical order-book quote provider for `perception.ts`.
 * `perception.ts` invokes this ONLY when an agent is within `PRICE_BOARD_VISION_RADIUS (8)` of
 * a `market_hall` or a `price_board` linked to that `market_hall`.
 */
export function buildLocalMarketQuotes(
  ctx: WorldExtensionContext,
  marketStructureId: string,
): MarketQuoteView[] {
  const { state } = ctx;
  const market = state.structures.get(marketStructureId);
  if (!market || market.hp <= 0 || market.blueprint !== 'market_hall') {
    return [];
  }

  const pairKeys = new Map<string, { item: ItemId; currency: CurrencyCoinId }>();
  const bidsByPair = new Map<string, Map<number, MarketPriceLevel>>();
  const asksByPair = new Map<string, Map<number, MarketPriceLevel>>();

  for (const orderId of state.openMarketOrderIds) {
    const order = state.marketOrders.get(orderId);
    if (
      !order ||
      order.marketStructureId !== market.id ||
      order.status !== 'open' ||
      order.remainingQty <= 0
    ) {
      continue;
    }
    const key = `${order.item}|${order.currency}`;
    pairKeys.set(key, { item: order.item, currency: order.currency });

    const sideMap = order.side === 'buy' ? bidsByPair : asksByPair;
    let levels = sideMap.get(key);
    if (!levels) {
      levels = new Map<number, MarketPriceLevel>();
      sideMap.set(key, levels);
    }
    const level = levels.get(order.limitPrice) ?? {
      price: order.limitPrice,
      qty: 0,
      orderCount: 0,
    };
    level.qty += order.remainingQty;
    level.orderCount += 1;
    levels.set(order.limitPrice, level);
  }

  // Also include pairs that have recent trades even if book is currently empty
  const tradesByPair = new Map<
    string,
    Array<{ unitPrice: number; qty: number; tick: number; day: number }>
  >();
  for (let i = state.marketTrades.length - 1; i >= 0; i -= 1) {
    const t = state.marketTrades[i];
    if (!t || t.marketStructureId !== market.id) continue;
    const key = `${t.item}|${t.currency}`;
    pairKeys.set(key, { item: t.item, currency: t.currency });
    const list = tradesByPair.get(key) ?? [];
    if (list.length < 5) {
      list.push({ unitPrice: t.unitPrice, qty: t.qty, tick: t.tick, day: t.day });
      tradesByPair.set(key, list);
    }
  }

  const views: MarketQuoteView[] = [];
  for (const [key, pair] of pairKeys.entries()) {
    const bids = Array.from(bidsByPair.get(key)?.values() ?? [])
      .sort((a, b) => b.price - a.price)
      .slice(0, 5);
    const asks = Array.from(asksByPair.get(key)?.values() ?? [])
      .sort((a, b) => a.price - b.price)
      .slice(0, 5);
    const recentTrades = tradesByPair.get(key) ?? [];

    views.push({
      marketStructureId: market.id,
      marketName: `${market.ownerName}的城市交易所`,
      gx: market.gx,
      gz: market.gz,
      item: pair.item,
      currency: pair.currency,
      bids,
      asks,
      recentTrades,
    });
  }

  return views;
}

/**
 * R5 Destruction Settlement for `market_hall` (GAME_DESIGN.md §6.3):
 * - Cancels all open orders and sweeps all `orderEscrow` + `marketClaims` for the market
 * - Unlinks all `price_board`s pointing to this `market_hall`
 * - If destroyed by siege/collapse (`hp <= 0`): 70% dropped to `loot_` bag, 30% burned (`rubbleBurned`)
 * - If voluntarily demolished (`hp > 0`): 100% dropped to `loot_` bag
 * Preserves exact monetary conservation (`silverDiff === 0, goldDiff === 0`).
 */
export function onMarketHallDestroyed(
  ctx: WorldExtensionContext,
  structure: StructureEntity,
): void {
  if (structure.blueprint !== 'market_hall') {
    return;
  }

  const { state } = ctx;

  // Re-link any price_boards pointing to this market_hall to nearest remaining market_hall within 16 tiles (or null)
  for (const s of state.structures.values()) {
    if (s.blueprint === 'price_board' && s.linkedMarketId === structure.id) {
      const fallbackMarket = findNearestMarketHall(state, s.x, s.z, structure.id);
      s.linkedMarketId = fallbackMarket ? fallbackMarket.id : null;
      state.dirty.markUpsert('structures', s.id);
    }
  }

  const pooledSlots: InventorySlot[] = [];

  for (const orderId of Array.from(state.openMarketOrderIds)) {
    const order = state.marketOrders.get(orderId);
    if (!order || order.marketStructureId !== structure.id || order.status !== 'open') continue;
    const escrowSlots = getOrSynthesizeOrderEscrow(state, order);
    for (const slot of escrowSlots) {
      if (slot.qty > 0) pooledSlots.push(cloneSlot(slot));
    }
    order.status = 'cancelled';
    order.remainingQty = 0;
    order.escrowedQty = 0;
    state.openMarketOrderIds.delete(order.id);
    state.orderEscrow.delete(order.id);
    state.dirty.markUpsert('marketOrders', order.id);
  }

  const claimPrefix = `${structure.id}:`;
  for (const [key, slots] of Array.from(state.marketClaims.entries())) {
    if (!key.startsWith(claimPrefix)) continue;
    for (const slot of slots) {
      if (slot.qty > 0) pooledSlots.push(cloneSlot(slot));
    }
    state.marketClaims.delete(key);
  }

  state.dirty.markMeta();

  if (pooledSlots.length === 0) {
    return;
  }

  compactInventory(pooledSlots);

  if (structure.hp <= 0) {
    // Siege / collapse destruction: R5 70% loot bag / 30% rubbleBurned
    const dropSlots: InventorySlot[] = [];
    const burnedSlots: InventorySlot[] = [];

    for (const slot of pooledSlots) {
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
      ctx.spawnLootBag(structure.x, structure.z, `${structure.ownerName}的城市交易所`, dropSlots);
    }
  } else {
    // Voluntary demolish: 100% of escrowed/unclaimed items drop safely into loot bag
    ctx.spawnLootBag(structure.x, structure.z, `${structure.ownerName}的城市交易所`, pooledSlots);
  }
}

/**
 * Cancels all open market orders & settles unclaimed marketClaims when `deleteAgent` retires a citizen.
 * Spawns liquidation loot bags directly at each intact `market_hall` coordinate (preventing both
 * cross-map overweight teleportation and dead/soul evaporation of escrowed goods) with exact conservation.
 */
export function onAgentDeletedMarketsCleanup(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): void {
  const { state } = ctx;
  const slotsByMarket = new Map<string, InventorySlot[]>();

  const pushMarketSlot = (marketId: string, slot: InventorySlot): void => {
    if (slot.qty <= 0) return;
    const list = slotsByMarket.get(marketId) ?? [];
    list.push(cloneSlot(slot));
    slotsByMarket.set(marketId, list);
  };

  for (const orderId of Array.from(state.openMarketOrderIds)) {
    const order = state.marketOrders.get(orderId);
    if (!order || order.agentId !== agent.id || order.status !== 'open') continue;
    const escrowSlots = getOrSynthesizeOrderEscrow(state, order);
    for (const slot of escrowSlots) {
      pushMarketSlot(order.marketStructureId, slot);
    }
    order.status = 'cancelled';
    order.remainingQty = 0;
    order.escrowedQty = 0;
    state.openMarketOrderIds.delete(order.id);
    state.orderEscrow.delete(order.id);
    state.dirty.markUpsert('marketOrders', order.id);
  }

  const suffix = `:${agent.id}`;
  for (const [key, slots] of Array.from(state.marketClaims.entries())) {
    if (!key.endsWith(suffix)) continue;
    const marketId = key.slice(0, key.length - suffix.length);
    for (const slot of slots) {
      pushMarketSlot(marketId, slot);
    }
    state.marketClaims.delete(key);
  }

  for (const [marketId, slots] of slotsByMarket.entries()) {
    compactInventory(slots);
    if (slots.length === 0) continue;
    const market = state.structures.get(marketId);
    if (market && market.hp > 0) {
      ctx.spawnLootBag(market.x, market.z, `${agent.name}交易所清算包裹`, slots);
    } else {
      // Defensive conservation fallback if market structure is missing
      recordCoinBurned(state, slots, 'rubbleBurned');
    }
  }

  state.dirty.markMeta();
}
