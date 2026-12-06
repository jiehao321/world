import {
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  distance2D,
  getBlueprint,
  type ActionResult,
  type CurrencyCoinId,
  type ItemId,
  type ShopListing,
  type StructureEntity,
} from '@world/shared';
import {
  addSlotToInventory,
  autoEquipBestGear,
  canFitWeightDelta,
  checkItemAvailability,
  countMatchingItems,
  syncEquippedPointers,
  takeMatchingItems,
} from './inventory.js';
import { computeCapacitySafeTradeTax, splitCoinSlotsForTax } from './tax.js';
import { type ServerAgentRecord, type WorldExtensionContext } from './types.js';

const MAX_LISTINGS_PER_SHOP = 16;

function isShopManager(agent: ServerAgentRecord, shop: StructureEntity): boolean {
  return shop.ownerId === agent.id;
}

/** Keeps each `ShopListing.availableQty` in sync with actual stocked units inside `shop.inventory`. */
export function syncShopListingAvailability(structure: StructureEntity): void {
  if (structure.blueprint !== 'shop_stall' || !structure.shopListings) {
    return;
  }
  for (const listing of structure.shopListings) {
    const stocked = countMatchingItems(structure.inventory, {
      item: listing.item,
      allowBoundGenesis: true,
    });
    listing.availableQty = Math.min(listing.maxQty, stocked);
  }
}

/**
 * Tier-2 Personal Shop listing configuration (`shop_set_listing`, GAME_DESIGN.md §6.2).
 * Only the shop owner or same-tribe `leader`/`elder` may set prices or delist (`unitPrice = 0`).
 */
export function executeShopSetListing(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  structureId: string,
  item: ItemId,
  priceItem: CurrencyCoinId,
  unitPrice: number,
  maxQty: number,
): ActionResult {
  const { state } = ctx;
  const shop = state.structures.get(structureId);
  if (!shop || shop.hp <= 0 || shop.blueprint !== 'shop_stall') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标个人商铺不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(agent.x, agent.z, shop.x, shop.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离商铺过远，需靠近至 3.2 格内调整价目。',
      serverTick: state.tick,
    };
  }

  if (!isShopManager(agent, shop)) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '仅个人商铺店主本人可调整商铺定价。',
      serverTick: state.tick,
    };
  }

  if (item === 'banknote' || item === priceItem) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message:
        item === 'banknote'
          ? '银票含钱庄信用差异，不可在商铺同质上架，请使用面对面交易 trade_offer。'
          : '商铺上架物品不能与计价币种相同。',
      serverTick: state.tick,
    };
  }

  if (!shop.shopListings) {
    shop.shopListings = [];
  }

  const existingIdx = shop.shopListings.findIndex((l) => l.item === item);

  // Delist when unitPrice === 0 or maxQty === 0
  if (unitPrice === 0 || maxQty === 0) {
    if (existingIdx >= 0) {
      shop.shopListings.splice(existingIdx, 1);
      state.dirty.markUpsert('structures', shop.id);
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `已从商铺下架 ${ITEM_META[item].name}。`,
        serverTick: state.tick,
      };
    }
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `${ITEM_META[item].name} 当前未在商铺上架。`,
      serverTick: state.tick,
    };
  }

  if (existingIdx < 0 && shop.shopListings.length >= MAX_LISTINGS_PER_SHOP) {
    return {
      ok: false,
      code: ERROR_CODES.TRADE_LIMIT,
      message: `单个商铺最多同时上架 ${MAX_LISTINGS_PER_SHOP} 种商品。`,
      serverTick: state.tick,
    };
  }

  const stocked = countMatchingItems(shop.inventory, { item, allowBoundGenesis: true });
  const listing: ShopListing = {
    item,
    priceItem,
    unitPrice,
    maxQty,
    availableQty: Math.min(maxQty, stocked),
  };

  if (existingIdx >= 0) {
    shop.shopListings[existingIdx] = listing;
  } else {
    shop.shopListings.push(listing);
  }

  state.dirty.markUpsert('structures', shop.id);
  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已上架 ${ITEM_META[item].name}（单价 ${unitPrice} ${ITEM_META[priceItem].name}，可售 ${listing.availableQty}/${maxQty}）。`,
    serverTick: state.tick,
  };
}

/**
 * Tier-2 unmanned automated purchase (`shop_buy`, GAME_DESIGN.md §6.2):
 * - Buyer must be within `INTERACT_RADIUS (3.2)` (works even when shop owner is away or sleeping)
 * - Strictly rejects bound `GENESIS` coins (`GENESIS_COIN_BOUND`) and self-buy (`SELF_TRADE_FORBIDDEN`)
 * - Automatically routes territory `tradeTaxBps` into the controlling tribe's `treasury`
 */
export function executeShopBuy(
  ctx: WorldExtensionContext,
  buyer: ServerAgentRecord,
  structureId: string,
  item: ItemId,
  qty: number,
): ActionResult {
  const { state } = ctx;
  const shop = state.structures.get(structureId);
  if (!shop || shop.hp <= 0 || shop.blueprint !== 'shop_stall') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标个人商铺不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(buyer.x, buyer.z, shop.x, shop.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离商铺过远，需靠近至 3.2 格内购买。',
      serverTick: state.tick,
    };
  }

  if (shop.ownerId === buyer.id) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '禁止从自己的商铺购买商品（请直接使用 take_item 取回）。',
      serverTick: state.tick,
    };
  }

  if (!shop.shopListings) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '该商铺当前没有任何上架商品。',
      serverTick: state.tick,
    };
  }

  const listingIdx = shop.shopListings.findIndex(
    (l) => l.item === item && l.unitPrice > 0 && l.maxQty > 0,
  );
  if (listingIdx < 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `该商铺未上架 ${ITEM_META[item].name}。`,
      serverTick: state.tick,
    };
  }
  const listing = shop.shopListings[listingIdx]!;

  syncShopListingAvailability(shop);
  if (qty > listing.maxQty || qty > listing.availableQty) {
    return {
      ok: false,
      code: ERROR_CODES.INSUFFICIENT_ITEMS,
      message: `商铺 ${ITEM_META[item].name} 可售库存不足（请求 ${qty}，可售 ${listing.availableQty}）。`,
      serverTick: state.tick,
    };
  }

  const totalCost = qty * listing.unitPrice;
  const coinCheck = checkItemAvailability(
    buyer.inventory,
    {
      item: listing.priceItem,
      allowBoundGenesis: false,
      activeSurvivalSec: buyer.activeSurvivalSec,
    },
    totalCost,
  );
  if (!coinCheck.ok) {
    return { ok: false, code: coinCheck.code, message: coinCheck.message, serverTick: state.tick };
  }

  if (
    !canFitWeightDelta(
      buyer.inventory,
      [{ item, qty }],
      [{ item: listing.priceItem, qty: totalCost }],
      MAX_CARRY_WEIGHT,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '购买后你的背包负重将超过上限。',
      serverTick: state.tick,
    };
  }

  const { taxQty, treasury } = computeCapacitySafeTradeTax(
    state,
    shop.x,
    shop.z,
    listing.priceItem,
    totalCost,
  );
  const sellerNet = totalCost - taxQty;
  const shopBp = getBlueprint('shop_stall');
  if (
    !canFitWeightDelta(
      shop.inventory,
      sellerNet > 0 ? [{ item: listing.priceItem, qty: sellerNet }] : [],
      [{ item, qty }],
      shopBp.storageCapacity,
    )
  ) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '商铺货箱容量已满，暂无法接收货款。',
      serverTick: state.tick,
    };
  }

  // Atomic execution: extract buyer payment & shop goods
  const payment = takeMatchingItems(
    buyer.inventory,
    {
      item: listing.priceItem,
      allowBoundGenesis: false,
      activeSurvivalSec: buyer.activeSurvivalSec,
    },
    totalCost,
  );
  if (!payment.ok) {
    return { ok: false, code: payment.code, message: payment.message, serverTick: state.tick };
  }

  const goods = takeMatchingItems(shop.inventory, { item, allowBoundGenesis: true }, qty);
  if (!goods.ok) {
    // Refund buyer defensively if goods vanished
    for (const c of payment.taken) {
      addSlotToInventory(buyer.inventory, c, state.idGen);
    }
    return { ok: false, code: goods.code, message: goods.message, serverTick: state.tick };
  }

  // Deliver exact goods to buyer
  for (const g of goods.taken) {
    addSlotToInventory(buyer.inventory, g, state.idGen);
  }
  syncEquippedPointers(buyer);
  if (buyer.standingOrders.autoEquipBestGear) {
    autoEquipBestGear(buyer);
  }

  // Split payment exact FIFO slots between territory treasury tax & shop revenue
  const { taxSlots, remainderSlots } = splitCoinSlotsForTax(payment.taken, taxQty);
  if (treasury && taxSlots.length > 0) {
    for (const tSlot of taxSlots) {
      addSlotToInventory(treasury.inventory, tSlot, state.idGen);
    }
    state.dirty.markUpsert('structures', treasury.id);
  }
  for (const rSlot of remainderSlots) {
    addSlotToInventory(shop.inventory, rSlot, state.idGen);
  }

  listing.maxQty -= qty;
  if (listing.maxQty <= 0) {
    shop.shopListings.splice(listingIdx, 1);
  } else {
    syncShopListingAvailability(shop);
  }

  state.dirty.markUpsert('structures', shop.id);
  state.dirty.markUpsert('agents', buyer.id);

  // Track market volume metric
  if (listing.priceItem === 'silver_coin') {
    state.metrics.totalMarketVolumeSilver += totalCost;
  } else {
    state.metrics.totalMarketVolumeGold += totalCost;
  }
  state.dirty.markMeta();

  const owner = state.agents.get(shop.ownerId);
  if (owner) {
    if ((buyer.dailySocialPairs[owner.id] ?? 0) !== ctx.worldTime.day) {
      buyer.dailySocialPairs[owner.id] = ctx.worldTime.day;
      owner.dailySocialPairs[buyer.id] = ctx.worldTime.day;
      ctx.adjustRelationship(buyer, owner.id, owner.name, 3, '光顾街区商铺常客');
      ctx.adjustRelationship(owner, buyer.id, buyer.name, 3, '商铺优质回头客');
    }
    ctx.pushEvent(
      owner,
      {
        kind: 'trade',
        actorId: buyer.id,
        actorName: buyer.name,
        structureId: shop.id,
        item,
        qty,
        message: `${buyer.name} 在你的商铺购入 ${ITEM_META[item].name}×${qty}，实收 ${sellerNet} ${ITEM_META[listing.priceItem].name}${taxQty > 0 ? `（扣领地税 ${taxQty}）` : ''}。`,
      },
      { urgent: false },
    );
  }

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `在商铺成功购入 ${ITEM_META[item].name}×${qty}，支付 ${totalCost} ${ITEM_META[listing.priceItem].name}${taxQty > 0 ? `（含领地税 ${taxQty}）` : ''}。`,
    serverTick: state.tick,
  };
}

export function onShopStructureDestroyed(structure: StructureEntity): void {
  if (structure.blueprint === 'shop_stall' && structure.shopListings) {
    structure.shopListings.length = 0;
  }
}
