import { ERROR_CODES, type ActionResult, type AgentAction } from '@world/shared';
import { executeCaravanTrade, stepWildernessCaravans } from './caravan.js';
import {
  buildLocalMarketQuotes,
  executeMarketCancelOrder,
  executeMarketClaim,
  executeMarketOrder,
  onAgentDeletedMarketsCleanup,
  onMarketHallDestroyed,
  stepMarketOrdersExpiration,
} from './markets.js';
import { executeShopBuy, executeShopSetListing, onShopStructureDestroyed } from './shops.js';
import { collectMemberBuildTaxHook } from './tax.js';
import { type ServerAgentRecord, type WorldExtensionContext } from './types.js';

export interface EconomyInstallTarget {
  registerActionHandler(
    actionType: AgentAction['type'],
    handler: (
      ctx: WorldExtensionContext,
      agent: ServerAgentRecord,
      action: AgentAction,
    ) => ActionResult,
  ): void;
  registerTickHook(hook: (ctx: WorldExtensionContext) => void): void;
  registerStructureDestroyedHook(
    hook: (
      ctx: WorldExtensionContext,
      structure: Parameters<typeof onMarketHallDestroyed>[1],
      attackerId: string | null,
    ) => void,
  ): void;
  registerAgentDeletedHook(
    hook: (ctx: WorldExtensionContext, agent: ServerAgentRecord) => void,
  ): void;
  registerMarketQuoteProvider(
    provider: (
      ctx: WorldExtensionContext,
      marketStructureId: string,
    ) => ReturnType<typeof buildLocalMarketQuotes>,
  ): void;
  setBuildTaxCollector(collector: typeof collectMemberBuildTaxHook): void;
}

/**
 * Installs all Step 3b Economy subsystems onto a `WorldEngine` via clean extension hooks:
 * - Tier-2 `shop_stall` (`shop_set_listing`, `shop_buy`)
 * - Tier-3 `market_hall` & `price_board` (`market_order`, `market_cancel_order`, `market_claim`, local quotes)
 * - Territory trade & member build taxes -> `treasury`
 * - Periodic NPC Wilderness Caravan (`caravan_trade`, Day 2 + every 3 days, 180s stay)
 * - R5 70%/30% destruction settlement & deleted-agent order/claim cleanup
 */
export function installEconomySubsystem(engine: EconomyInstallTarget): void {
  engine.registerActionHandler('shop_set_listing', (ctx, agent, action) => {
    if (action.type !== 'shop_set_listing') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeShopSetListing(
      ctx,
      agent,
      action.structureId,
      action.item,
      action.priceItem,
      action.unitPrice,
      action.maxQty,
    );
  });

  engine.registerActionHandler('shop_buy', (ctx, agent, action) => {
    if (action.type !== 'shop_buy') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeShopBuy(ctx, agent, action.structureId, action.item, action.qty);
  });

  engine.registerActionHandler('market_order', (ctx, agent, action) => {
    if (action.type !== 'market_order') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeMarketOrder(
      ctx,
      agent,
      action.structureId,
      action.side,
      action.item,
      action.qty,
      action.currency,
      action.limitPrice,
      action.ttlDays,
    );
  });

  engine.registerActionHandler('market_cancel_order', (ctx, agent, action) => {
    if (action.type !== 'market_cancel_order') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeMarketCancelOrder(ctx, agent, action.structureId, action.orderId);
  });

  engine.registerActionHandler('market_claim', (ctx, agent, action) => {
    if (action.type !== 'market_claim') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeMarketClaim(ctx, agent, action.structureId);
  });

  engine.registerActionHandler('caravan_trade', (ctx, agent, action) => {
    if (action.type !== 'caravan_trade') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeCaravanTrade(
      ctx,
      agent,
      action.caravanId,
      action.side,
      action.item,
      action.qty,
      action.currency,
    );
  });

  engine.registerTickHook((ctx) => {
    stepMarketOrdersExpiration(ctx);
    stepWildernessCaravans(ctx);
  });

  engine.registerStructureDestroyedHook((ctx, structure) => {
    onShopStructureDestroyed(structure);
    onMarketHallDestroyed(ctx, structure);
  });

  engine.registerAgentDeletedHook((ctx, agent) => {
    onAgentDeletedMarketsCleanup(ctx, agent);
  });

  engine.registerMarketQuoteProvider((ctx, marketStructureId) =>
    buildLocalMarketQuotes(ctx, marketStructureId),
  );

  engine.setBuildTaxCollector(collectMemberBuildTaxHook);
}
