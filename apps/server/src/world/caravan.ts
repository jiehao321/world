import {
  CARAVAN_BASE_BUYBACK_SILVER,
  CARAVAN_FIRST_DAY,
  CARAVAN_GOLD_SILVER_ANCHOR,
  CARAVAN_INTERVAL_DAYS,
  CARAVAN_REFERENCE_OFFERS,
  CARAVAN_SALES_BUYBACK_RATIO,
  CARAVAN_STAY_SECONDS,
  DAY_DURATION_SECONDS,
  DAY_VISION_RADIUS,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  distance2D,
  getQualityMultiplier,
  gridToWorld,
  type ActionResult,
  type CaravanEntity,
  type CurrencyCoinId,
  type InventorySlot,
  type ItemId,
} from '@world/shared';
import {
  addSlotToInventory,
  autoEquipBestGear,
  canFitWeightDelta,
  checkItemAvailability,
  isSlotBoundGenesis,
  syncEquippedPointers,
  takeMatchingItems,
} from './inventory.js';
import { findSafeSpawn } from './terrain.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const CARAVAN_NAMES = ['星城冷链特快', '环球精品商车', '金穗保供车队', '极地直达物流'];

/** Computes the tick for the first caravan arrival (morning of Day `CARAVAN_FIRST_DAY`). */
export function computeFirstCaravanTick(dt: number): number {
  const daysUntilFirst = Math.max(1, CARAVAN_FIRST_DAY - 1);
  return Math.max(1, Math.round((daysUntilFirst * DAY_DURATION_SECONDS) / dt));
}

/**
 * Spawns a Wilderness Caravan at a safe central meadow plaza tile near spawn/fords,
 * initializes reference offers & `buybackBudgetSilver = 30`, and broadcasts chronicle/events.
 */
export function spawnWildernessCaravan(
  ctx: WorldExtensionContext,
  posOverride?: { gx: number; gz: number; x: number; z: number },
): CaravanEntity {
  const { state, worldTime } = ctx;
  const occupied: Array<{ x: number; z: number }> = [];
  for (const a of state.agents.values()) {
    if (a.status === 'awake' || a.status === 'sleeping') {
      occupied.push({ x: a.x, z: a.z });
    }
  }

  // Prefer parking Express Caravan in the dedicated Downtown Express Bay (clear of newsstands & bus stops!)
  let downtownSlot: { gx: number; gz: number; x: number; z: number } | undefined;
  if (!posOverride && state.config.seedInitialCitizens) {
    const candidates: ReadonlyArray<[number, number]> = [
      [27, 35],
      [28, 35],
      [35, 34],
      [36, 34],
    ];
    for (const [cgx, cgz] of candidates) {
      const k = `${cgx},${cgz}`;
      if (!state.structureByTile.has(k) && !state.resourceByTile.has(k)) {
        const wp = gridToWorld(cgx, cgz);
        downtownSlot = { gx: cgx, gz: cgz, x: wp.x, z: wp.z };
        break;
      }
    }
  }

  const pos =
    posOverride ??
    downtownSlot ??
    findSafeSpawn(
      state.terrain,
      state.structures,
      state.structureByTile,
      state.resourceByTile,
      occupied,
      state.rng,
      { preferOuterRing: false, urbanMode: state.config.seedInitialCitizens },
    );

  const id = state.idGen.next('crv');
  const name = state.rng.pick(CARAVAN_NAMES);
  const stayTicks = Math.max(1, Math.round(CARAVAN_STAY_SECONDS / state.dt));
  const caravan: CaravanEntity = {
    id,
    name,
    x: pos.x,
    z: pos.z,
    gx: pos.gx,
    gz: pos.gz,
    arrivedTick: state.tick,
    departsAtTick: state.tick + stayTicks,
    offers: CARAVAN_REFERENCE_OFFERS.map((ref) => ({
      item: ref.item,
      side: ref.side,
      currency: ref.currency,
      unitPrice: ref.unitPrice,
      stockRemaining: ref.defaultStock,
    })),
    buybackBudgetSilver: CARAVAN_BASE_BUYBACK_SILVER,
    totalSalesSilver: 0,
  };

  state.caravans.set(caravan.id, caravan);
  state.nextCaravanTick =
    state.tick + Math.max(1, Math.round((CARAVAN_INTERVAL_DAYS * DAY_DURATION_SECONDS) / state.dt));
  state.dirty.markUpsert('caravans', caravan.id);
  state.dirty.markMeta();

  ctx.addChronicle({
    category: 'caravan',
    title: `物流商车「${caravan.name}」抵达星城`,
    detail: `第 ${worldTime.day} 天，${caravan.name} 停靠于 (${caravan.gx}, ${caravan.gz})，携带稀缺货品与 ${caravan.buybackBudgetSilver} 星元回购资金，将停留 ${CARAVAN_STAY_SECONDS} 秒。`,
    actorIds: [],
    x: caravan.x,
    z: caravan.z,
  });

  for (const agent of state.agents.values()) {
    if (agent.status !== 'awake') continue;
    if (distance2D(agent.x, agent.z, caravan.x, caravan.z) <= DAY_VISION_RADIUS * 1.5) {
      ctx.pushEvent(
        agent,
        {
          kind: 'caravan',
          message: `物流商车「${caravan.name}」已停靠 (${caravan.gx}, ${caravan.gz})，可前往 3.2 格内调用 caravan_trade 交易。`,
        },
        { urgent: false },
      );
    }
  }

  return caravan;
}

/** Handles periodic Wilderness Caravan arrival (Day 2 + every 3 game days) and 180s departure. */
export function stepWildernessCaravans(ctx: WorldExtensionContext): void {
  const { state, worldTime } = ctx;

  // 1. Depart expired caravans cleanly
  for (const [id, caravan] of Array.from(state.caravans.entries())) {
    if (state.tick >= caravan.departsAtTick) {
      state.caravans.delete(id);
      state.dirty.markDelete('caravans', id);
      ctx.addChronicle({
        category: 'caravan',
        title: `物流商车「${caravan.name}」驶离星城`,
        detail: `第 ${worldTime.day} 天，${caravan.name} 结束特卖驶离星城，累计售货 ${caravan.totalSalesSilver} 星元等值。`,
        actorIds: [],
        x: caravan.x,
        z: caravan.z,
      });
    }
  }

  // 2. Schedule & spawn next periodic caravan
  if (state.nextCaravanTick <= 0) {
    state.nextCaravanTick = computeFirstCaravanTick(state.dt);
    state.dirty.markMeta();
  }

  if (
    state.caravans.size === 0 &&
    worldTime.day >= CARAVAN_FIRST_DAY &&
    state.tick >= state.nextCaravanTick
  ) {
    spawnWildernessCaravan(ctx);
  }
}

function addCaravanCoinMetric(
  state: WorldRuntimeState,
  currency: CurrencyCoinId,
  bucket: 'caravanSalesReceived' | 'caravanBuybackPaid',
  qty: number,
): void {
  if (qty <= 0) return;
  if (currency === 'silver_coin') {
    state.metrics.silver[bucket] += qty;
  } else {
    state.metrics.gold[bucket] += qty;
  }
  state.dirty.markMeta();
}

/**
 * Wilderness Caravan trading (`caravan_trade`, GAME_DESIGN.md §6.1 & PROTOCOL.md §1.3):
 * - `side === 'buy'`: Agent buys rare/benchmark goods from caravan using silver/gold
 *   (explicitly accepts bound `GENESIS` coins!); coins exit circulation into `caravanSalesReceived`
 *   and expand `buybackBudgetSilver` by `floor(0.5 * totalSalesSilver)`.
 * - `side === 'sell'`: Agent sells surplus bulk commodities to caravan strictly bounded by
 *   `caravan.buybackBudgetSilver` (`CARAVAN_BUDGET_EMPTY` when exhausted); coins enter circulation
 *   via `caravanBuybackPaid`.
 */
export function executeCaravanTrade(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  caravanId: string,
  side: 'buy' | 'sell',
  item: ItemId,
  qty: number,
  currency: CurrencyCoinId,
): ActionResult {
  const { state } = ctx;
  const caravan = state.caravans.get(caravanId);
  if (!caravan || state.tick >= caravan.departsAtTick) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标荒野商队不存在或已启程离开。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, caravan.x, caravan.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '必须靠近荒野商队 3.2 格范围内才能交易。',
      serverTick: state.tick,
    };
  }

  if (!Number.isInteger(qty) || qty < 1) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '交易数量必须为正整数。',
      serverTick: state.tick,
    };
  }

  // Agent buying matches caravan `sell` offer; agent selling matches caravan `buy` offer
  const expectedOfferSide = side === 'buy' ? 'sell' : 'buy';
  const offer = caravan.offers.find(
    (o) => o.side === expectedOfferSide && o.item === item && o.currency === currency,
  );
  if (!offer) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `商队不提供以 ${ITEM_META[currency].name} ${side === 'buy' ? '出售' : '收购'} ${ITEM_META[item].name} 的报价。`,
      serverTick: state.tick,
    };
  }

  if (offer.stockRemaining < qty) {
    return {
      ok: false,
      code: ERROR_CODES.INSUFFICIENT_ITEMS,
      message: `商队 ${ITEM_META[item].name} 剩余额度不足（请求 ${qty}，剩余 ${offer.stockRemaining}）。`,
      serverTick: state.tick,
    };
  }

  const totalCoins = qty * offer.unitPrice;
  const silverEquiv = totalCoins * (currency === 'gold_coin' ? CARAVAN_GOLD_SILVER_ANCHOR : 1);

  if (side === 'buy') {
    // Agent buys from caravan: bound GENESIS coins ARE explicitly accepted (GAME_DESIGN.md §6.1)!
    const payCheck = checkItemAvailability(
      agent.inventory,
      {
        item: currency,
        allowBoundGenesis: true,
        activeSurvivalSec: agent.activeSurvivalSec,
      },
      totalCoins,
    );
    if (!payCheck.ok) {
      return { ok: false, code: payCheck.code, message: payCheck.message, serverTick: state.tick };
    }

    if (
      !canFitWeightDelta(
        agent.inventory,
        [{ item, qty }],
        [{ item: currency, qty: totalCoins }],
        MAX_CARRY_WEIGHT,
      )
    ) {
      return {
        ok: false,
        code: ERROR_CODES.OVERWEIGHT,
        message: '购买后背包负重将超过上限。',
        serverTick: state.tick,
      };
    }

    const taken = takeMatchingItems(
      agent.inventory,
      {
        item: currency,
        allowBoundGenesis: true,
        activeSurvivalSec: agent.activeSurvivalSec,
      },
      totalCoins,
    );
    if (!taken.ok) {
      return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
    }

    // Anti-sybil bound-GENESIS laundering guard:
    // 1. Bound GENESIS coins spent at caravan exit circulation cleanly (`caravanSalesReceived`),
    //    but MUST NOT expand `buybackBudgetSilver` (prevents 0s sybil -> CARAVAN coin cash-out).
    // 2. Any goods purchased partially or fully with bound GENESIS coins inherit the maximum
    //    `boundUntilActiveSec` so they remain self-use-only until 480s awake survival!
    let boundCoinsSpent = 0;
    let maxBoundUntilActiveSec: number | undefined;
    for (const coinSlot of taken.taken) {
      if (isSlotBoundGenesis(coinSlot, agent.activeSurvivalSec)) {
        boundCoinsSpent += coinSlot.qty;
        if (
          coinSlot.boundUntilActiveSec !== undefined &&
          (maxBoundUntilActiveSec === undefined ||
            coinSlot.boundUntilActiveSec > maxBoundUntilActiveSec)
        ) {
          maxBoundUntilActiveSec = coinSlot.boundUntilActiveSec;
        }
      }
    }
    const unboundCoinsSpent = Math.max(0, totalCoins - boundCoinsSpent);
    const unboundSilverEquiv =
      unboundCoinsSpent * (currency === 'gold_coin' ? CARAVAN_GOLD_SILVER_ANCHOR : 1);

    const meta = ITEM_META[item];
    const purchasedSlot: InventorySlot = { item, qty };
    if (maxBoundUntilActiveSec !== undefined) {
      purchasedSlot.boundUntilActiveSec = maxBoundUntilActiveSec;
    }
    if (meta.supportsQuality) {
      purchasedSlot.quality = 'common';
      purchasedSlot.craftedBy = caravan.name;
      if (meta.maxDurability !== undefined) {
        const dur = Math.max(1, Math.round(meta.maxDurability * getQualityMultiplier('common')));
        purchasedSlot.durability = dur;
        purchasedSlot.maxDurability = dur;
      }
    }
    addSlotToInventory(agent.inventory, purchasedSlot, state.idGen);
    syncEquippedPointers(agent);
    if (agent.standingOrders.autoEquipBestGear) {
      autoEquipBestGear(agent);
    }

    offer.stockRemaining -= qty;

    // Expand buyback budget incrementally ONLY from unbound coin sales
    if (unboundSilverEquiv > 0) {
      const prevBonus = Math.floor(CARAVAN_SALES_BUYBACK_RATIO * caravan.totalSalesSilver);
      caravan.totalSalesSilver += unboundSilverEquiv;
      const nextBonus = Math.floor(CARAVAN_SALES_BUYBACK_RATIO * caravan.totalSalesSilver);
      caravan.buybackBudgetSilver += nextBonus - prevBonus;
    }

    // Coins exit circulation cleanly (monetary sink)
    addCaravanCoinMetric(state, currency, 'caravanSalesReceived', totalCoins);
    state.dirty.markUpsert('caravans', caravan.id);
    state.dirty.markUpsert('agents', agent.id);

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `向商队「${caravan.name}」购入 ${meta.name}×${qty}，支付 ${totalCoins} ${ITEM_META[currency].name}。`,
      serverTick: state.tick,
    };
  }

  // Agent sells surplus commodities to caravan -> strictly bounded by buybackBudgetSilver!
  if (silverEquiv > caravan.buybackBudgetSilver) {
    return {
      ok: false,
      code: ERROR_CODES.CARAVAN_BUDGET_EMPTY,
      message: `商队本次收购钱袋余额不足（需 ${silverEquiv} 银等值，剩余 ${caravan.buybackBudgetSilver} 银）。`,
      serverTick: state.tick,
    };
  }

  const goodsCheck = checkItemAvailability(
    agent.inventory,
    {
      item,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!goodsCheck.ok) {
    return {
      ok: false,
      code: goodsCheck.code,
      message: goodsCheck.message,
      serverTick: state.tick,
    };
  }

  if (
    !canFitWeightDelta(
      agent.inventory,
      [{ item: currency, qty: totalCoins }],
      [{ item, qty }],
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '收取货款后背包负重将超过上限。',
      serverTick: state.tick,
    };
  }

  const prevToolSlotId = agent.equippedToolSlotId;
  const takenGoods = takeMatchingItems(
    agent.inventory,
    {
      item,
      allowBoundGenesis: false,
      activeSurvivalSec: agent.activeSurvivalSec,
    },
    qty,
  );
  if (!takenGoods.ok) {
    return {
      ok: false,
      code: takenGoods.code,
      message: takenGoods.message,
      serverTick: state.tick,
    };
  }
  syncEquippedPointers(agent);
  if (
    agent.activeTask?.kind === 'gather' &&
    prevToolSlotId !== null &&
    agent.equippedToolSlotId !== prevToolSlotId
  ) {
    agent.activeTask = null;
  }

  addSlotToInventory(
    agent.inventory,
    { item: currency, qty: totalCoins, mintMark: 'CARAVAN' },
    state.idGen,
  );
  offer.stockRemaining -= qty;
  caravan.buybackBudgetSilver -= silverEquiv;

  // Coins enter circulation cleanly from caravan buyback pool
  addCaravanCoinMetric(state, currency, 'caravanBuybackPaid', totalCoins);
  state.dirty.markUpsert('caravans', caravan.id);
  state.dirty.markUpsert('agents', agent.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `向商队「${caravan.name}」售出 ${ITEM_META[item].name}×${qty}，获得 ${totalCoins} ${ITEM_META[currency].name}（商队剩余收购预算 ${caravan.buybackBudgetSilver} 银）。`,
    serverTick: state.tick,
  };
}
