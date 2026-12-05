import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CARAVAN_BASE_BUYBACK_SILVER,
  CARAVAN_FIRST_DAY,
  CARAVAN_INTERVAL_DAYS,
  CARAVAN_STAY_SECONDS,
  DAY_DURATION_SECONDS,
  ERROR_CODES,
  GENESIS_BIND_ACTIVE_SECONDS,
  GRID_SIZE,
  MARKET_PUBLIC_DELAY_SEC,
  gridToWorld,
  type BlueprintId,
  type InventorySlot,
  type StructureEntity,
} from '@world/shared';
import { SqliteWorldStorage } from '../src/db/storage.js';
import { SecretCipher } from '../src/security/crypto.js';
import { WorldEngine, type WorldEngineOptions } from '../src/world/engine.js';
import { addSlotToInventory, countMatchingItems } from '../src/world/inventory.js';
import { marketClaimKey } from '../src/world/markets.js';
import { type ServerAgentRecord } from '../src/world/types.js';

function createBareEngine(overrides: WorldEngineOptions = {}): WorldEngine {
  return new WorldEngine({
    config: {
      seed: 20260401,
      seedInitialCitizens: false,
      ...(overrides.config ?? {}),
    },
    persister: overrides.persister,
    cipher: overrides.cipher ?? new SecretCipher({ allowEphemeral: true }),
    idGenerator: overrides.idGenerator,
    extensions: overrides.extensions,
  });
}

/** Finds a clean 7×7 open meadow patch away from spawn anchor & river/resources for multi-structure tests. */
function findOpenMeadowPatch(
  engine: WorldEngine,
  radius = 3,
): { gx: number; gz: number; x: number; z: number } {
  const { terrain, resourceByTile, structureByTile } = engine.state;
  for (let gz = 8; gz < GRID_SIZE - 8; gz += 1) {
    for (let gx = 8; gx < GRID_SIZE - 8; gx += 1) {
      const centerWorld = gridToWorld(gx, gz);
      if (
        Math.hypot(centerWorld.x - terrain.spawnAnchor.x, centerWorld.z - terrain.spawnAnchor.z) <
        10
      ) {
        continue;
      }
      let clear = true;
      for (let dz = -radius; dz <= radius && clear; dz += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const tx = gx + dx;
          const tz = gz + dz;
          const key = `${tx},${tz}`;
          if (
            terrain.getBiome(tx, tz) !== 'meadow' ||
            terrain.isFord(tx, tz) ||
            resourceByTile.has(key) ||
            structureByTile.has(key)
          ) {
            clear = false;
            break;
          }
        }
      }
      if (clear) {
        return { gx, gz, x: centerWorld.x, z: centerWorld.z };
      }
    }
  }
  throw new Error('Could not find open meadow patch for economy test');
}

/** Mints unbound physical coins directly into an agent AND updates mintedCoins conservation ledger. */
function grantMintedCoins(
  engine: WorldEngine,
  agent: ServerAgentRecord,
  currency: 'silver_coin' | 'gold_coin',
  qty: number,
  mintMark = 'TEST_MINT',
): void {
  addSlotToInventory(agent.inventory, { item: currency, qty, mintMark }, engine.state.idGen);
  if (currency === 'silver_coin') {
    engine.state.metrics.silver.mintedCoins += qty;
  } else {
    engine.state.metrics.gold.mintedCoins += qty;
  }
  engine.state.dirty.markUpsert('agents', agent.id);
  engine.state.dirty.markMeta();
}

/** Builds a structure via the real `build` channeling flow and returns the completed entity. */
function buildStructureSync(
  engine: WorldEngine,
  builder: ServerAgentRecord,
  blueprint: BlueprintId,
  gx: number,
  gz: number,
  materials: InventorySlot[],
): StructureEntity {
  const tilePos = gridToWorld(gx, gz);
  // Stand on an adjacent tile (2.0 world units away <= INTERACT_RADIUS 3.2) so blocking structures never collide
  const standX = tilePos.x - 2;
  const standZ = tilePos.z;
  engine.teleportAgent(builder.id, standX, standZ);
  builder.stamina = 100;
  builder.hunger = 100;
  builder.temperature = 37;
  builder.skills.building.level = Math.max(builder.skills.building.level, 3);
  for (const m of materials) {
    addSlotToInventory(builder.inventory, m, engine.state.idGen);
  }
  const start = engine.executeAction(builder.id, { type: 'build', blueprint, gx, gz });
  expect(start.ok, `build ${blueprint} failed: ${start.code} ${start.message}`).toBe(true);
  expect(start.code).toBe(ERROR_CODES.CHANNEL_STARTED);

  // Step until build completes
  let guard = 0;
  while (builder.activeTask !== null && guard < 120) {
    engine.step(1);
    guard += 1;
  }
  expect(builder.activeTask).toBeNull();
  const structId = engine.state.structureByTile.get(`${gx},${gz}`);
  expect(structId).toBeDefined();
  const entity = engine.state.structures.get(structId!);
  expect(entity).toBeDefined();
  return entity!;
}

/** Creates a tribe with leader + optional member, boundary_stone, and treasury with configured taxes. */
function setupTribeWithTreasury(
  engine: WorldEngine,
  patch: { gx: number; gz: number; x: number; z: number },
  tradeTaxBps: number,
  buildTaxSilver: number,
): {
  leader: ServerAgentRecord;
  member: ServerAgentRecord;
  tribeId: string;
  boundaryStone: StructureEntity;
  treasury: StructureEntity;
} {
  const leaderRes = engine.createAgent({
    name: '领主阿尔',
    spawnPos: { x: patch.x - 4, z: patch.z - 4 },
  });
  const memberRes = engine.createAgent({
    name: '匠人贝尔',
    spawnPos: { x: patch.x - 4, z: patch.z - 3 },
  });
  const leader = leaderRes.agent;
  const member = memberRes.agent;

  const createRes = engine.executeAction(leader.id, {
    type: 'create_tribe',
    name: '银松城邦',
    motto: '通商立城',
  });
  expect(createRes.ok).toBe(true);
  const tribeId = leader.tribeId!;

  expect(
    engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: member.id }).ok,
  ).toBe(true);
  expect(engine.executeAction(member.id, { type: 'accept_invite', tribeId }).ok).toBe(true);

  const boundaryStone = buildStructureSync(engine, leader, 'boundary_stone', patch.gx, patch.gz, [
    { item: 'stone', qty: 10 },
    { item: 'iron', qty: 4 },
  ]);
  const treasury = buildStructureSync(engine, leader, 'treasury', patch.gx + 1, patch.gz, [
    { item: 'stone', qty: 14 },
    { item: 'iron', qty: 10 },
    { item: 'wood', qty: 8 },
  ]);

  const taxRes = engine.executeAction(leader.id, {
    type: 'set_tribe_tax',
    tradeTaxBps,
    buildTaxSilver,
  });
  expect(taxRes.ok).toBe(true);

  return { leader, member, tribeId, boundaryStone, treasury };
}

describe('Step 3b Economy — Shops, Market Order Book, Treasury Tax & Wilderness Caravan', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'world-economy-test-'));
    tempDirs.push(dir);
    return join(dir, 'world.sqlite');
  }

  describe('1. Tier-2 Personal Shop (shop_stall)', () => {
    it('supports unmanned shop_buy, dynamic stock sync, permissions, GENESIS binding, self-buy block, and territory tax', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const { leader, member, treasury } = setupTribeWithTreasury(engine, patch, 1000, 0); // 10% trade tax

      // Create an elder and an outsider buyer
      const elder = engine.createAgent({
        name: '长老卡尔',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;
      expect(
        engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: elder.id }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(elder.id, { type: 'accept_invite', tribeId: leader.tribeId! }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(leader.id, {
          type: 'set_tribe_role',
          targetAgentId: elder.id,
          role: 'elder',
        }).ok,
      ).toBe(true);

      const buyer = engine.createAgent({
        name: '行商戴维',
        spawnPos: { x: patch.x - 4, z: patch.z - 1 },
      }).agent;

      // Leader builds shop_stall inside boundary_stone territory
      const shop = buildStructureSync(engine, leader, 'shop_stall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      expect(shop.locked).toBe(true);

      // Stock 12 wood into shop_stall
      addSlotToInventory(leader.inventory, { item: 'wood', qty: 12 }, engine.state.idGen);
      engine.teleportAgent(leader.id, shop.x - 1, shop.z);
      expect(
        engine.executeAction(leader.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'wood',
          qty: 12,
        }).ok,
      ).toBe(true);

      // Permission checks on shop_set_listing: member, elder & stranger ALL rejected; ONLY owner allowed!
      engine.teleportAgent(member.id, shop.x + 1, shop.z);
      const memberSet = engine.executeAction(member.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 5,
        maxQty: 10,
      });
      expect(memberSet.ok).toBe(false);
      expect(memberSet.code).toBe(ERROR_CODES.NO_PERMISSION);

      engine.teleportAgent(elder.id, shop.x + 1, shop.z);
      const elderSet = engine.executeAction(elder.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 5,
        maxQty: 10,
      });
      expect(elderSet.ok).toBe(false);
      expect(elderSet.code).toBe(ERROR_CODES.NO_PERMISSION);

      engine.teleportAgent(buyer.id, shop.x + 1, shop.z);
      const strangerSet = engine.executeAction(buyer.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 5,
        maxQty: 10,
      });
      expect(strangerSet.ok).toBe(false);
      expect(strangerSet.code).toBe(ERROR_CODES.NO_PERMISSION);

      // Reject banknote & same-currency listing
      const banknoteList = engine.executeAction(leader.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'banknote',
        priceItem: 'silver_coin',
        unitPrice: 1,
        maxQty: 5,
      });
      expect(banknoteList.ok).toBe(false);
      expect(banknoteList.code).toBe(ERROR_CODES.INVALID_PAYLOAD);

      const sameCoinList = engine.executeAction(leader.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'silver_coin',
        priceItem: 'silver_coin',
        unitPrice: 1,
        maxQty: 5,
      });
      expect(sameCoinList.ok).toBe(false);
      expect(sameCoinList.code).toBe(ERROR_CODES.INVALID_PAYLOAD);

      // Owner sets listing: wood @ 5 silver, maxQty 10 (stock = 12 => availableQty = 10)
      const ownerSet = engine.executeAction(leader.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 5,
        maxQty: 10,
      });
      expect(ownerSet.ok).toBe(true);
      expect(shop.shopListings).toHaveLength(1);
      expect(shop.shopListings![0]).toMatchObject({
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 5,
        maxQty: 10,
        availableQty: 10,
      });

      // Take 4 wood -> remaining stock 8 => availableQty dynamically drops to 8
      expect(
        engine.executeAction(leader.id, {
          type: 'take_item',
          structureId: shop.id,
          item: 'wood',
          qty: 4,
        }).ok,
      ).toBe(true);
      expect(shop.shopListings![0]!.availableQty).toBe(8);

      // Self-buy forbidden
      grantMintedCoins(engine, leader, 'silver_coin', 50);
      const selfBuy = engine.executeAction(leader.id, {
        type: 'shop_buy',
        structureId: shop.id,
        item: 'wood',
        qty: 2,
      });
      expect(selfBuy.ok).toBe(false);
      expect(selfBuy.code).toBe(ERROR_CODES.SELF_TRADE_FORBIDDEN);

      // Put owner far away AND sleeping to prove unmanned operation
      engine.teleportAgent(leader.id, patch.x + 24, patch.z + 24);
      leader.status = 'sleeping';

      // Stranger cannot take_item from locked shop_stall
      const strangerSteal = engine.executeAction(buyer.id, {
        type: 'take_item',
        structureId: shop.id,
        item: 'wood',
        qty: 1,
      });
      expect(strangerSteal.ok).toBe(false);
      expect(strangerSteal.code).toBe(ERROR_CODES.NO_PERMISSION);

      // Buyer only has bound GENESIS 15 silver -> rejected with GENESIS_COIN_BOUND
      const boundBuy = engine.executeAction(buyer.id, {
        type: 'shop_buy',
        structureId: shop.id,
        item: 'wood',
        qty: 2,
      });
      expect(boundBuy.ok).toBe(false);
      expect(boundBuy.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Grant buyer 60 unbound silver coins -> buys 6 wood @ 5 silver = 30 silver
      // 10% territory tax = 3 silver -> treasury, 27 silver -> shop.inventory
      grantMintedCoins(engine, buyer, 'silver_coin', 60, 'NORTH_MINT');
      const buyRes = engine.executeAction(buyer.id, {
        type: 'shop_buy',
        structureId: shop.id,
        item: 'wood',
        qty: 6,
      });
      expect(buyRes.ok).toBe(true);
      expect(countMatchingItems(buyer.inventory, { item: 'wood' })).toBe(6);
      expect(
        countMatchingItems(buyer.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: buyer.activeSurvivalSec,
        }),
      ).toBe(30);
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(3);
      expect(
        countMatchingItems(shop.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(27);
      expect(shop.shopListings![0]!.maxQty).toBe(4);
      expect(shop.shopListings![0]!.availableQty).toBe(2);
      expect(engine.getMetrics().totalMarketVolumeSilver).toBe(30);

      // Owner delists via unitPrice = 0, then tests gold_coin listing + full quota auto-delist
      leader.status = 'awake';
      engine.teleportAgent(leader.id, shop.x - 1, shop.z);
      const delist = engine.executeAction(leader.id, {
        type: 'shop_set_listing',
        structureId: shop.id,
        item: 'wood',
        priceItem: 'silver_coin',
        unitPrice: 0,
        maxQty: 0,
      });
      expect(delist.ok).toBe(true);
      expect(shop.shopListings).toHaveLength(0);

      // Gold-priced listing with exact quota purchase auto-delists & credits totalMarketVolumeGold
      expect(
        engine.executeAction(leader.id, {
          type: 'shop_set_listing',
          structureId: shop.id,
          item: 'wood',
          priceItem: 'gold_coin',
          unitPrice: 10,
          maxQty: 2,
        }).ok,
      ).toBe(true);
      grantMintedCoins(engine, buyer, 'gold_coin', 25, 'GOLD_MINT');
      const goldBuy = engine.executeAction(buyer.id, {
        type: 'shop_buy',
        structureId: shop.id,
        item: 'wood',
        qty: 2,
      });
      expect(goldBuy.ok).toBe(true);
      expect(shop.shopListings).toHaveLength(0); // maxQty reached 0 -> auto-delisted!
      expect(engine.getMetrics().totalMarketVolumeGold).toBe(20);
      expect(
        countMatchingItems(treasury.inventory, { item: 'gold_coin', allowBoundGenesis: true }),
      ).toBe(2); // 10% of 20 gold = 2 gold to treasury

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('2. Tier-3 City Market (market_hall) & Price Board (price_board)', () => {
    it('matches orders by price-time priority, refunds price improvement, routes territory tax, and enforces claims/cancels/expiration', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const { leader, treasury } = setupTribeWithTreasury(engine, patch, 500, 0); // 5% trade tax

      // Build price_board FIRST, then market_hall -> auto-linking works in both directions!
      const board = buildStructureSync(engine, leader, 'price_board', patch.gx - 2, patch.gz, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(board.linkedMarketId).toBeNull();

      const market = buildStructureSync(engine, leader, 'market_hall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      expect(board.linkedMarketId).toBe(market.id);

      const sellerA = engine.createAgent({
        name: '卖家甲',
        spawnPos: { x: market.x + 1, z: market.z },
      }).agent;
      const sellerB = engine.createAgent({
        name: '卖家乙',
        spawnPos: { x: market.x + 1, z: market.z + 1 },
      }).agent;
      const sellerC = engine.createAgent({
        name: '卖家丙',
        spawnPos: { x: market.x - 1, z: market.z + 1 },
      }).agent;
      const buyer = engine.createAgent({
        name: '买家丁',
        spawnPos: { x: market.x - 1, z: market.z },
      }).agent;

      addSlotToInventory(sellerA.inventory, { item: 'iron', qty: 3 }, engine.state.idGen);
      addSlotToInventory(sellerB.inventory, { item: 'iron', qty: 4 }, engine.state.idGen);
      addSlotToInventory(sellerC.inventory, { item: 'iron', qty: 2 }, engine.state.idGen);

      // Resting asks: A sells 3 @ 20, B sells 4 @ 16 (earlier), C sells 2 @ 16 (later)
      expect(
        engine.executeAction(sellerA.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 3,
          currency: 'silver_coin',
          limitPrice: 20,
        }).ok,
      ).toBe(true);
      engine.step(2);
      expect(
        engine.executeAction(sellerB.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 4,
          currency: 'silver_coin',
          limitPrice: 16,
        }).ok,
      ).toBe(true);
      engine.step(2);
      expect(
        engine.executeAction(sellerC.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 16,
        }).ok,
      ).toBe(true);

      // Self-crossing prohibited BEFORE escrow mutation
      grantMintedCoins(engine, sellerA, 'silver_coin', 100);
      const selfCross = engine.executeAction(sellerA.id, {
        type: 'market_order',
        structureId: market.id,
        side: 'buy',
        item: 'iron',
        qty: 1,
        currency: 'silver_coin',
        limitPrice: 20,
      });
      expect(selfCross.ok).toBe(false);
      expect(selfCross.code).toBe(ERROR_CODES.SELF_TRADE_FORBIDDEN);
      expect(
        countMatchingItems(sellerA.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: sellerA.activeSurvivalSec,
        }),
      ).toBe(100);

      // Non-crossing spread by sellerA (buy @ 14 < own ask @ 20) IS allowed
      const spreadOrder = engine.executeAction(sellerA.id, {
        type: 'market_order',
        structureId: market.id,
        side: 'buy',
        item: 'iron',
        qty: 1,
        currency: 'silver_coin',
        limitPrice: 14,
      });
      expect(spreadOrder.ok).toBe(true);

      // Buyer with only bound GENESIS coins is rejected
      const boundOrder = engine.executeAction(buyer.id, {
        type: 'market_order',
        structureId: market.id,
        side: 'buy',
        item: 'iron',
        qty: 1,
        currency: 'silver_coin',
        limitPrice: 10,
      });
      expect(boundOrder.ok).toBe(false);
      expect(boundOrder.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Buyer submits buy 7 iron @ limit 22 -> escrows 154 silver
      // Matches: B (4 @ 16 = 64, tax 5% = 3, net 61), C (2 @ 16 = 32, tax 5% = 1, net 31),
      //          A (1 @ 20 = 20, tax 5% = 1, net 19; A has 2 iron remaining open)
      // Total exec = 116; price improvement refund = 154 - 116 = 38 silver; total tax = 5 silver
      grantMintedCoins(engine, buyer, 'silver_coin', 200, 'ROYAL_MINT');
      const buyOrderRes = engine.executeAction(buyer.id, {
        type: 'market_order',
        structureId: market.id,
        side: 'buy',
        item: 'iron',
        qty: 7,
        currency: 'silver_coin',
        limitPrice: 22,
      });
      expect(buyOrderRes.ok).toBe(true);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Verify treasury collected exact 5 silver tax
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(5);

      // Verify Seller B & C filled, Seller A partially filled (2 remaining)
      const orders = Array.from(engine.state.marketOrders.values());
      const orderB = orders.find((o) => o.agentId === sellerB.id && o.side === 'sell')!;
      const orderC = orders.find((o) => o.agentId === sellerC.id && o.side === 'sell')!;
      const orderA = orders.find((o) => o.agentId === sellerA.id && o.side === 'sell')!;
      expect(orderB.status).toBe('filled');
      expect(orderC.status).toBe('filled');
      expect(orderA.status).toBe('open');
      expect(orderA.remainingQty).toBe(2);
      expect(orderA.escrowedQty).toBe(2);

      // Verify 3 trades recorded in chronological price-time order
      expect(engine.state.marketTrades).toHaveLength(3);
      expect(engine.state.marketTrades[0]).toMatchObject({
        sellerId: sellerB.id,
        qty: 4,
        unitPrice: 16,
        taxPaid: 3,
      });
      expect(engine.state.marketTrades[1]).toMatchObject({
        sellerId: sellerC.id,
        qty: 2,
        unitPrice: 16,
        taxPaid: 1,
      });
      expect(engine.state.marketTrades[2]).toMatchObject({
        sellerId: sellerA.id,
        qty: 1,
        unitPrice: 20,
        taxPaid: 1,
      });

      // Buyer claims 7 iron + 38 silver price-improvement refund
      const buyerClaim = engine.executeAction(buyer.id, {
        type: 'market_claim',
        structureId: market.id,
      });
      expect(buyerClaim.ok).toBe(true);
      expect(countMatchingItems(buyer.inventory, { item: 'iron' })).toBe(7);
      // Started 200 unbound, escrowed 154, refunded 38 -> 84 unbound silver
      expect(
        countMatchingItems(buyer.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: buyer.activeSurvivalSec,
        }),
      ).toBe(84);

      // Sellers claim net proceeds
      expect(
        engine.executeAction(sellerB.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);
      expect(
        countMatchingItems(sellerB.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: sellerB.activeSurvivalSec,
        }),
      ).toBe(61);

      expect(
        engine.executeAction(sellerC.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);
      expect(
        countMatchingItems(sellerC.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: sellerC.activeSurvivalSec,
        }),
      ).toBe(31);

      // Stranger cannot cancel Seller A's remaining order
      const badCancel = engine.executeAction(buyer.id, {
        type: 'market_cancel_order',
        structureId: market.id,
        orderId: orderA.id,
      });
      expect(badCancel.ok).toBe(false);
      expect(badCancel.code).toBe(ERROR_CODES.NO_PERMISSION);

      // Seller A cancels remaining 2 iron sell order -> 2 iron returned
      const cancelA = engine.executeAction(sellerA.id, {
        type: 'market_cancel_order',
        structureId: market.id,
        orderId: orderA.id,
      });
      expect(cancelA.ok).toBe(true);
      expect(orderA.status).toBe('cancelled');
      expect(countMatchingItems(sellerA.inventory, { item: 'iron' })).toBe(2);

      // Seller A's spread buy order expires after ttlDays -> escrowed 14 silver moves to marketClaims
      const spreadBuy = orders.find((o) => o.agentId === sellerA.id && o.side === 'buy')!;
      expect(spreadBuy.status).toBe('open');
      engine.state.tick = spreadBuy.expiresAtTick;
      engine.step(1);
      expect(spreadBuy.status).toBe('expired');
      expect(spreadBuy.escrowedQty).toBe(0);
      expect(engine.state.orderEscrow.has(spreadBuy.id)).toBe(false);
      const aClaims = engine.state.marketClaims.get(marketClaimKey(market.id, sellerA.id)) ?? [];
      // 19 silver from filled trade + 14 silver from expired buy order = 33 silver
      expect(countMatchingItems(aClaims, { item: 'silver_coin', allowBoundGenesis: true })).toBe(
        33,
      );

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('enforces 8-tile physical AOI for price_board/market_hall quotes and 240s public market delay', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const builder = engine.createAgent({
        name: '行商馆长',
        spawnPos: { x: patch.x, z: patch.z },
      }).agent;

      const market = buildStructureSync(engine, builder, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      // Place price_board 12 tiles east (<= PRICE_BOARD_LINK_RADIUS = 16)
      const boardGx = Math.min(GRID_SIZE - 4, patch.gx + 6);
      const board = buildStructureSync(engine, builder, 'price_board', boardGx, patch.gz, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(board.linkedMarketId).toBe(market.id);

      const trader = engine.createAgent({
        name: '套利者',
        spawnPos: { x: market.x + 1, z: market.z },
      }).agent;
      addSlotToInventory(builder.inventory, { item: 'stone', qty: 10 }, engine.state.idGen);
      grantMintedCoins(engine, trader, 'silver_coin', 50);

      engine.teleportAgent(builder.id, market.x - 1, market.z);
      expect(
        engine.executeAction(builder.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'stone',
          qty: 10,
          currency: 'silver_coin',
          limitPrice: 4,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(trader.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'stone',
          qty: 3,
          currency: 'silver_coin',
          limitPrice: 4,
        }).ok,
      ).toBe(true);

      // 1. Near market_hall (<= 8 tiles) -> sees quotes (remaining 7 ask @ 4 + 1 recent trade)
      const nearMarketPerception = engine.buildPerception(trader.id)!;
      expect(nearMarketPerception.nearbyMarketQuotes).toHaveLength(1);
      expect(nearMarketPerception.nearbyMarketQuotes[0]!.asks).toEqual([
        { price: 4, qty: 7, orderCount: 1 },
      ]);
      expect(nearMarketPerception.nearbyMarketQuotes[0]!.recentTrades).toHaveLength(1);

      // 2. Far from BOTH market_hall (> 8) and price_board (> 8), even within daytime vision (18)
      engine.teleportAgent(trader.id, market.x, market.z + 10);
      const farPerception = engine.buildPerception(trader.id)!;
      expect(farPerception.nearbyMarketQuotes).toHaveLength(0);

      // 3. Move near linked price_board (<= 8 tiles from board, > 8 tiles from market_hall!)
      engine.teleportAgent(trader.id, board.x + 2, board.z);
      const nearBoardPerception = engine.buildPerception(trader.id)!;
      expect(nearBoardPerception.nearbyMarketQuotes).toHaveLength(1);
      expect(nearBoardPerception.nearbyMarketQuotes[0]!.marketStructureId).toBe(market.id);

      // 4. Public delayed market ticks must NOT leak before MARKET_PUBLIC_DELAY_SEC (240s)
      expect(engine.getPublicMarketTicks()).toHaveLength(0);
      expect(engine.buildWorldInit().marketTicks).toHaveLength(0);

      const delayTicks = Math.round(MARKET_PUBLIC_DELAY_SEC / engine.state.dt);
      engine.state.tick += delayTicks - 1;
      expect(engine.getPublicMarketTicks()).toHaveLength(0);

      engine.state.tick += 1;
      const delayedTicks = engine.getPublicMarketTicks();
      expect(delayedTicks).toHaveLength(1);
      expect(delayedTicks[0]).toMatchObject({
        marketStructureId: market.id,
        item: 'stone',
        currency: 'silver_coin',
        avgPrice: 4,
        lastPrice: 4,
        volume: 3,
        tradeCount: 1,
      });

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('preserves quality/durability metadata on non-stackable orders, handles overweight partial claims, and preserves FX silver/gold conservation', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const smith = engine.createAgent({
        name: '铸剑师',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const knight = engine.createAgent({
        name: '游侠骑士',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;

      const market = buildStructureSync(engine, smith, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      // Add a masterwork iron_sword + 50 unbound silver for FX trade
      addSlotToInventory(
        smith.inventory,
        {
          item: 'iron_sword',
          qty: 1,
          quality: 'masterwork',
          craftedBy: smith.name,
          durability: 118,
          maxDurability: 130,
        },
        engine.state.idGen,
      );
      grantMintedCoins(engine, smith, 'silver_coin', 50, 'SMITH_MINT');
      grantMintedCoins(engine, knight, 'gold_coin', 20, 'GOLD_MINT');

      engine.teleportAgent(smith.id, market.x - 1, market.z);
      engine.teleportAgent(knight.id, market.x + 1, market.z);

      // Non-stackable masterwork sword order in gold_coin
      expect(
        engine.executeAction(smith.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron_sword',
          qty: 1,
          currency: 'gold_coin',
          limitPrice: 3,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(knight.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron_sword',
          qty: 1,
          currency: 'gold_coin',
          limitPrice: 3,
        }).ok,
      ).toBe(true);

      // FX trade: sell 20 silver_coin @ 1 gold_coin each
      expect(
        engine.executeAction(smith.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'silver_coin',
          qty: 10,
          currency: 'gold_coin',
          limitPrice: 1,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(knight.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'silver_coin',
          qty: 10,
          currency: 'gold_coin',
          limitPrice: 1,
        }).ok,
      ).toBe(true);

      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Knight claims sword & silver_coin; verify masterwork metadata preserved!
      expect(
        engine.executeAction(knight.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);
      const sword = knight.inventory.find((s) => s.item === 'iron_sword');
      expect(sword).toBeDefined();
      expect(sword!.quality).toBe('masterwork');
      expect(sword!.craftedBy).toBe('铸剑师');
      expect(sword!.durability).toBe(118);
      expect(sword!.maxDurability).toBe(130);

      // Overweight partial claim test: sell 60 stone (weight 90) -> buyer fills backpack to 85 weight -> partial claim!
      addSlotToInventory(smith.inventory, { item: 'stone', qty: 30 }, engine.state.idGen);
      grantMintedCoins(engine, knight, 'silver_coin', 40);
      expect(
        engine.executeAction(smith.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'stone',
          qty: 30,
          currency: 'silver_coin',
          limitPrice: 1,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(knight.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'stone',
          qty: 30,
          currency: 'silver_coin',
          limitPrice: 1,
        }).ok,
      ).toBe(true);

      // Pack knight inventory near 100 weight (iron weight 2.5 -> 32 iron = 80 weight + sword 5 + coins ~2 = ~87)
      addSlotToInventory(knight.inventory, { item: 'iron', qty: 32 }, engine.state.idGen);
      const partialClaim = engine.executeAction(knight.id, {
        type: 'market_claim',
        structureId: market.id,
      });
      expect(partialClaim.ok).toBe(true);
      const claimedStone = countMatchingItems(knight.inventory, { item: 'stone' });
      expect(claimedStone).toBeGreaterThan(0);
      expect(claimedStone).toBeLessThan(30);
      const remainingClaims = engine.state.marketClaims.get(marketClaimKey(market.id, knight.id));
      expect(remainingClaims).toBeDefined();
      expect(countMatchingItems(remainingClaims!, { item: 'stone' })).toBe(30 - claimedStone);

      // Now completely full -> second claim returns OVERWEIGHT without losing any remaining items
      const overweightClaim = engine.executeAction(knight.id, {
        type: 'market_claim',
        structureId: market.id,
      });
      expect(overweightClaim.ok).toBe(false);
      expect(overweightClaim.code).toBe(ERROR_CODES.OVERWEIGHT);
      expect(
        countMatchingItems(engine.state.marketClaims.get(marketClaimKey(market.id, knight.id))!, {
          item: 'stone',
        }),
      ).toBe(30 - claimedStone);

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('3. Tribal Treasury & Member Build Tax', () => {
    it('collects buildTaxSilver from members into treasury, exempts leader, enforces vault withdrawal roles, and degrades safely when treasury is full', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const { leader, member, treasury } = setupTribeWithTreasury(engine, patch, 500, 12);

      // Regular member cannot set tribe tax
      const memberTaxRes = engine.executeAction(member.id, {
        type: 'set_tribe_tax',
        tradeTaxBps: 100,
        buildTaxSilver: 0,
      });
      expect(memberTaxRes.ok).toBe(false);
      expect(memberTaxRes.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);

      // Member attempting to build inside tribe territory with ONLY bound GENESIS coins -> GENESIS_COIN_BOUND
      const tile1 = gridToWorld(patch.gx - 1, patch.gz + 1);
      engine.teleportAgent(member.id, tile1.x - 2, tile1.z);
      addSlotToInventory(member.inventory, { item: 'wood', qty: 4 }, engine.state.idGen);
      addSlotToInventory(member.inventory, { item: 'stone', qty: 2 }, engine.state.idGen);
      const boundBuild = engine.executeAction(member.id, {
        type: 'build',
        blueprint: 'campfire',
        gx: patch.gx - 1,
        gz: patch.gz + 1,
      });
      expect(boundBuild.ok).toBe(false);
      expect(boundBuild.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Grant member 20 unbound silver -> builds campfire -> 12 silver routed to treasury!
      grantMintedCoins(engine, member, 'silver_coin', 20);
      buildStructureSync(engine, member, 'campfire', patch.gx - 1, patch.gz + 1, []);
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(12);
      expect(
        countMatchingItems(member.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: member.activeSurvivalSec,
        }),
      ).toBe(8);

      // Leader is exempt from paying buildTaxSilver
      grantMintedCoins(engine, leader, 'silver_coin', 20);
      buildStructureSync(engine, leader, 'campfire', patch.gx - 1, patch.gz - 1, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(
        countMatchingItems(leader.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: leader.activeSurvivalSec,
        }),
      ).toBe(20);
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(12);

      // Regular member CANNOT take_item from treasury (ROLE_FORBIDDEN), leader CAN
      engine.teleportAgent(member.id, treasury.x + 1, treasury.z);
      const memberWithdraw = engine.executeAction(member.id, {
        type: 'take_item',
        structureId: treasury.id,
        item: 'silver_coin',
        qty: 5,
      });
      expect(memberWithdraw.ok).toBe(false);
      expect(memberWithdraw.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);

      engine.teleportAgent(leader.id, treasury.x + 1, treasury.z);
      const leaderWithdraw = engine.executeAction(leader.id, {
        type: 'take_item',
        structureId: treasury.id,
        item: 'silver_coin',
        qty: 5,
      });
      expect(leaderWithdraw.ok).toBe(true);
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(7);

      // Fill treasury to max weight (600) with iron (2.0 weight × 300 = 600)
      addSlotToInventory(treasury.inventory, { item: 'iron', qty: 300 }, engine.state.idGen);

      // A second member with 0 unbound silver can still build when treasury is full (graceful fallback!)
      const poorMember = engine.createAgent({
        name: '新晋木匠',
        spawnPos: { x: patch.x, z: patch.z },
      }).agent;
      expect(
        engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: poorMember.id }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(poorMember.id, {
          type: 'accept_invite',
          tribeId: leader.tribeId!,
        }).ok,
      ).toBe(true);

      buildStructureSync(engine, poorMember, 'campfire', patch.gx + 1, patch.gz - 1, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('4. Periodic NPC Wilderness Caravan (caravan_trade)', () => {
    it('spawns on Day 2, departs after 180s, respawns every 3 days, accepts bound GENESIS coins on buy, and caps sell buyback budget', () => {
      const engine = createBareEngine();
      const firstArrivalTick = Math.round(
        ((CARAVAN_FIRST_DAY - 1) * DAY_DURATION_SECONDS) / engine.state.dt,
      );
      const stayTicks = Math.round(CARAVAN_STAY_SECONDS / engine.state.dt);
      const intervalTicks = Math.round(
        (CARAVAN_INTERVAL_DAYS * DAY_DURATION_SECONDS) / engine.state.dt,
      );

      // Step up to just before Day 2 arrival: no caravan yet
      engine.state.tick = firstArrivalTick - 2;
      engine.step(1);
      expect(engine.state.caravans.size).toBe(0);

      // Cross Day 2 arrival tick -> caravan arrives!
      engine.step(1);
      expect(engine.state.tick).toBe(firstArrivalTick);
      expect(engine.state.caravans.size).toBe(1);
      const caravan = Array.from(engine.state.caravans.values())[0]!;
      expect(caravan.buybackBudgetSilver).toBe(CARAVAN_BASE_BUYBACK_SILVER);
      expect(caravan.totalSalesSilver).toBe(0);
      expect(caravan.departsAtTick).toBe(firstArrivalTick + stayTicks);

      // Create fresh citizen with ONLY 15 bound GENESIS silver coins + surplus wood
      const trader = engine.createAgent({
        name: '行商旅人',
        spawnPos: { x: caravan.x + 1, z: caravan.z },
      }).agent;
      addSlotToInventory(trader.inventory, { item: 'wood', qty: 50 }, engine.state.idGen);

      // 1. Agent buys 2 spiced_ration (@ 6 silver each = 12 silver) using BOUND GENESIS coins!
      // Bound GENESIS coins exit circulation cleanly (`caravanSalesReceived`), MUST NOT expand buybackBudgetSilver,
      // and purchased rations inherit `boundUntilActiveSec` (self-use allowed, transfer forbidden).
      const buyRes = engine.executeAction(trader.id, {
        type: 'caravan_trade',
        caravanId: caravan.id,
        side: 'buy',
        item: 'spiced_ration',
        qty: 2,
        currency: 'silver_coin',
      });
      expect(buyRes.ok).toBe(true);
      expect(
        countMatchingItems(trader.inventory, { item: 'spiced_ration', allowBoundGenesis: true }),
      ).toBe(2);
      expect(
        countMatchingItems(trader.inventory, {
          item: 'spiced_ration',
          allowBoundGenesis: false,
          activeSurvivalSec: trader.activeSurvivalSec,
        }),
      ).toBe(0);
      expect(
        countMatchingItems(trader.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(3);
      expect(engine.getMetrics().silver.caravanSalesReceived).toBe(12);
      expect(caravan.totalSalesSilver).toBe(0);
      expect(caravan.buybackBudgetSilver).toBe(30);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // 2. Agent attempts to sell 31 wood (@ 1 silver each = 31 > 30 budget) -> CARAVAN_BUDGET_EMPTY!
      const overSell = engine.executeAction(trader.id, {
        type: 'caravan_trade',
        caravanId: caravan.id,
        side: 'sell',
        item: 'wood',
        qty: 31,
        currency: 'silver_coin',
      });
      expect(overSell.ok).toBe(false);
      expect(overSell.code).toBe(ERROR_CODES.CARAVAN_BUDGET_EMPTY);

      // 3. Agent sells exact 30 wood -> receives 30 silver (CARAVAN mintMark), budget drops to 0!
      const exactSell = engine.executeAction(trader.id, {
        type: 'caravan_trade',
        caravanId: caravan.id,
        side: 'sell',
        item: 'wood',
        qty: 30,
        currency: 'silver_coin',
      });
      expect(exactSell.ok).toBe(true);
      expect(caravan.buybackBudgetSilver).toBe(0);
      expect(engine.getMetrics().silver.caravanBuybackPaid).toBe(30);
      expect(
        countMatchingItems(trader.inventory, {
          item: 'silver_coin',
          mintMark: 'CARAVAN',
          allowBoundGenesis: false,
          activeSurvivalSec: trader.activeSurvivalSec,
        }),
      ).toBe(30);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // 4. Subsequent sell of 1 wood fails with CARAVAN_BUDGET_EMPTY until someone buys with unbound coins!
      const emptySell = engine.executeAction(trader.id, {
        type: 'caravan_trade',
        caravanId: caravan.id,
        side: 'sell',
        item: 'wood',
        qty: 1,
        currency: 'silver_coin',
      });
      expect(emptySell.ok).toBe(false);
      expect(emptySell.code).toBe(ERROR_CODES.CARAVAN_BUDGET_EMPTY);

      // 5. Buying steel_pickaxe (30 silver) consumes 3 bound GENESIS + 27 unbound CARAVAN coins:
      // ONLY the 27 unbound coins expand buybackBudget by floor(0.5 * 27) = +13!
      const buyTool = engine.executeAction(trader.id, {
        type: 'caravan_trade',
        caravanId: caravan.id,
        side: 'buy',
        item: 'steel_pickaxe',
        qty: 1,
        currency: 'silver_coin',
      });
      expect(buyTool.ok).toBe(true);
      expect(caravan.totalSalesSilver).toBe(27);
      expect(caravan.buybackBudgetSilver).toBe(13);
      expect(trader.equippedTool).toBe('steel_pickaxe');
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // 6. Step to departure tick -> caravan departs cleanly
      engine.state.tick = firstArrivalTick + stayTicks - 1;
      engine.step(1);
      expect(engine.state.caravans.size).toBe(0);

      // 7. Step to next periodic caravan arrival (3 game days after first arrival) -> spawns Caravan #2
      engine.state.tick = firstArrivalTick + intervalTicks - 1;
      engine.step(1);
      expect(engine.state.caravans.size).toBe(1);
      const caravan2 = Array.from(engine.state.caravans.values())[0]!;
      expect(caravan2.id).not.toBe(caravan.id);
      expect(caravan2.buybackBudgetSilver).toBe(CARAVAN_BASE_BUYBACK_SILVER);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('5. R5 Destruction Settlement & Deleted-Agent Market Cleanup', () => {
    it('settles siege destruction of shop_stall, treasury, and market_hall with 70% loot / 30% rubbleBurned and exact conservation', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const { leader, treasury } = setupTribeWithTreasury(engine, patch, 0, 0);

      const shop = buildStructureSync(engine, leader, 'shop_stall', patch.gx - 1, patch.gz, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      const market = buildStructureSync(engine, leader, 'market_hall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      const board = buildStructureSync(engine, leader, 'price_board', patch.gx - 2, patch.gz + 1, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(board.linkedMarketId).toBe(market.id);

      const seller = engine.createAgent({
        name: '市场卖家',
        spawnPos: { x: market.x + 1, z: market.z },
      }).agent;
      const raider = engine.createAgent({
        name: '劫掠者',
        spawnPos: { x: shop.x - 1, z: shop.z },
      }).agent;
      addSlotToInventory(
        raider.inventory,
        { item: 'iron_sword', qty: 1, durability: 200, maxDurability: 200 },
        engine.state.idGen,
      );

      // Deposit 100 silver into treasury and 40 silver into shop_stall
      grantMintedCoins(engine, leader, 'silver_coin', 200);
      engine.teleportAgent(leader.id, treasury.x - 1, treasury.z);
      expect(
        engine.executeAction(leader.id, {
          type: 'store_item',
          structureId: treasury.id,
          item: 'silver_coin',
          qty: 100,
        }).ok,
      ).toBe(true);
      engine.teleportAgent(leader.id, shop.x + 1, shop.z);
      expect(
        engine.executeAction(leader.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'silver_coin',
          qty: 40,
        }).ok,
      ).toBe(true);

      // Market hall holds BOTH an open buy order (50 silver escrowed) AND unclaimed marketClaims (10 silver)!
      addSlotToInventory(seller.inventory, { item: 'wood', qty: 2 }, engine.state.idGen);
      engine.teleportAgent(leader.id, market.x - 1, market.z);
      expect(
        engine.executeAction(seller.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'wood',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);
      // Leader places buy 12 wood @ 5 = 60 silver -> 2 wood matches immediately (10 silver to seller's marketClaims), 10 wood (50 silver) rests open!
      expect(
        engine.executeAction(leader.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'wood',
          qty: 12,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);

      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Siege-destroy shop_stall (40 silver -> 28 dropped, 12 burned)
      shop.hp = 1;
      engine.teleportAgent(raider.id, shop.x - 1, shop.z);
      raider.stamina = 100;
      expect(
        engine.executeAction(raider.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: shop.id,
        }).ok,
      ).toBe(true);
      expect(engine.state.structures.has(shop.id)).toBe(false);
      expect(engine.getMetrics().silver.rubbleBurned).toBe(12);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Siege-destroy treasury (100 silver -> 70 dropped, 30 burned -> cumulative 42 burned) + vault_heist crime
      treasury.hp = 1;
      engine.teleportAgent(raider.id, treasury.x - 1, treasury.z);
      engine.step(20); // clear attack cooldown
      raider.stamina = 100;
      expect(
        engine.executeAction(raider.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: treasury.id,
        }).ok,
      ).toBe(true);
      expect(engine.state.structures.has(treasury.id)).toBe(false);
      expect(engine.getMetrics().silver.rubbleBurned).toBe(42);
      const hasVaultHeist = Array.from(engine.state.crimes.values()).some(
        (c) => c.kind === 'vault_heist' && c.structureId === treasury.id,
      );
      expect(hasVaultHeist).toBe(true);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Siege-destroy market_hall (50 open escrow + 10 seller claims = 60 silver -> 42 dropped, 18 burned -> cumulative 60 burned)
      market.hp = 1;
      engine.teleportAgent(raider.id, market.x - 1, market.z);
      engine.step(20);
      raider.stamina = 100;
      expect(
        engine.executeAction(raider.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: market.id,
        }).ok,
      ).toBe(true);
      expect(engine.state.structures.has(market.id)).toBe(false);
      expect(board.linkedMarketId).toBeNull();
      expect(engine.getMetrics().silver.rubbleBurned).toBe(60);
      expect(engine.state.orderEscrow.size).toBe(0);
      expect(engine.state.marketClaims.size).toBe(0);
      for (const order of engine.state.marketOrders.values()) {
        expect(order.status).not.toBe('open');
      }
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('drops 100% of market_hall escrow on voluntary demolish and cleanly settles orders/claims on deleteAgent', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const ownerRes = engine.createAgent({
        name: '交易所主',
        spawnPos: { x: patch.x, z: patch.z },
      });
      const traderRes = engine.createAgent({
        name: '退休商客',
        spawnPos: { x: patch.x + 1, z: patch.z },
      });
      const owner = ownerRes.agent;
      const trader = traderRes.agent;

      const market = buildStructureSync(engine, owner, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      grantMintedCoins(engine, trader, 'silver_coin', 40);
      grantMintedCoins(engine, owner, 'silver_coin', 30);
      addSlotToInventory(trader.inventory, { item: 'wood', qty: 5 }, engine.state.idGen);

      engine.teleportAgent(trader.id, market.x + 1, market.z);
      engine.teleportAgent(owner.id, market.x - 1, market.z);

      // Trader has an open buy order (20 silver escrowed) AND filled sell proceeds (10 silver in marketClaims)
      expect(
        engine.executeAction(trader.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(trader.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'wood',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(owner.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'wood',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);

      // Delete trader -> cancels open order, sweeps claims, burns only bound GENESIS (15), drops unbound 50 silver to loot bag
      const delRes = engine.deleteAgent(trader.id, traderRes.ownerSecret);
      expect(delRes.ok).toBe(true);
      expect(engine.getMetrics().silver.genesisBurned).toBe(15);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Owner places open buy order (20 silver) then voluntarily demolishes market_hall -> 0 rubbleBurned!
      expect(
        engine.executeAction(owner.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'stone',
          qty: 4,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);
      owner.stamina = 100;
      const demo = engine.executeAction(owner.id, {
        type: 'demolish',
        structureId: market.id,
      });
      expect(demo.ok).toBe(true);
      let guard = 0;
      while (owner.activeTask !== null && guard < 100) {
        engine.step(1);
        guard += 1;
      }
      expect(engine.state.structures.has(market.id)).toBe(false);
      expect(engine.getMetrics().silver.rubbleBurned).toBe(0);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('enforces max 20 open orders per agent per market and rolls back deleteAgent market cleanup on DB failure', () => {
      let failFlush = false;
      const stubPersister = {
        loadWorld: () => null,
        persistNewAgent: () => undefined,
        flushDirty: () => {
          if (failFlush) throw new Error('SQLITE_BUSY_ECONOMY');
        },
        queryChronicles: () => [],
        countTotalChronicles: () => 0,
        close: () => undefined,
      };
      const engine = createBareEngine({ persister: stubPersister });
      const patch = findOpenMeadowPatch(engine);
      const userRes = engine.createAgent({
        name: '高频挂单客',
        spawnPos: { x: patch.x, z: patch.z },
      });
      const user = userRes.agent;
      const market = buildStructureSync(engine, user, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      grantMintedCoins(engine, user, 'silver_coin', 100);
      engine.teleportAgent(user.id, market.x - 1, market.z);

      for (let i = 1; i <= 20; i += 1) {
        const res = engine.executeAction(user.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'wood',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 1,
        });
        expect(res.ok).toBe(true);
      }

      const overflowOrder = engine.executeAction(user.id, {
        type: 'market_order',
        structureId: market.id,
        side: 'buy',
        item: 'wood',
        qty: 1,
        currency: 'silver_coin',
        limitPrice: 1,
      });
      expect(overflowOrder.ok).toBe(false);
      expect(overflowOrder.code).toBe(ERROR_CODES.TRADE_LIMIT);

      // Simulate DB failure during deleteAgent -> open orders & orderEscrow roll back completely
      failFlush = true;
      const failedDel = engine.deleteAgent(user.id, userRes.ownerSecret);
      expect(failedDel.ok).toBe(false);
      expect(engine.state.agents.has(user.id)).toBe(true);
      expect(engine.state.orderEscrow.size).toBe(20);
      expect(
        Array.from(engine.state.marketOrders.values()).filter((o) => o.status === 'open'),
      ).toHaveLength(20);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('6. SQLite WAL Incremental Persistence & Full Restart Round-Trip', () => {
    it('persists and restores shops, order books, orderEscrow, marketClaims, delayed marketTicks, caravans, tax settings, and conservation across restart', () => {
      const dbPath = makeTempDbPath();
      const storage1 = new SqliteWorldStorage(dbPath);
      const engine1 = createBareEngine({ persister: storage1 });
      const patch = findOpenMeadowPatch(engine1);

      const { leader, treasury } = setupTribeWithTreasury(engine1, patch, 1000, 8);
      const buyer = engine1.createAgent({
        name: '持久买家',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;
      const seller = engine1.createAgent({
        name: '持久卖家',
        spawnPos: { x: patch.x - 4, z: patch.z - 1 },
      }).agent;

      const shop = buildStructureSync(engine1, leader, 'shop_stall', patch.gx - 1, patch.gz, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      const market = buildStructureSync(engine1, leader, 'market_hall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      const board = buildStructureSync(engine1, leader, 'price_board', patch.gx - 2, patch.gz + 1, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);

      // Stock & list shop
      addSlotToInventory(leader.inventory, { item: 'fur', qty: 6 }, engine1.state.idGen);
      engine1.teleportAgent(leader.id, shop.x - 1, shop.z);
      expect(
        engine1.executeAction(leader.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'fur',
          qty: 6,
        }).ok,
      ).toBe(true);
      expect(
        engine1.executeAction(leader.id, {
          type: 'shop_set_listing',
          structureId: shop.id,
          item: 'fur',
          priceItem: 'silver_coin',
          unitPrice: 7,
          maxQty: 5,
        }).ok,
      ).toBe(true);

      // Market orders: resting ask + matched trade (leaving unclaimed marketClaims + open partial order with orderEscrow)
      addSlotToInventory(seller.inventory, { item: 'iron', qty: 5 }, engine1.state.idGen);
      grantMintedCoins(engine1, buyer, 'silver_coin', 120, 'PERSIST_MINT');
      engine1.teleportAgent(seller.id, market.x + 1, market.z);
      engine1.teleportAgent(buyer.id, market.x - 1, market.z);
      expect(
        engine1.executeAction(seller.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 5,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      // Partial buy 2 iron @ 12 -> fills 2 @ 10 (20 gross, 2 tax to treasury, 18 to seller claims, 2 iron + 4 refund to buyer claims)
      expect(
        engine1.executeAction(buyer.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 12,
        }).ok,
      ).toBe(true);
      // Resting buy order: 3 stone @ 6 (18 silver escrowed)
      expect(
        engine1.executeAction(buyer.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'stone',
          qty: 3,
          currency: 'silver_coin',
          limitPrice: 6,
        }).ok,
      ).toBe(true);

      // Spawn caravan and perform both buy (with unbound coins) & sell before restart
      buyer.activeSurvivalSec = GENESIS_BIND_ACTIVE_SECONDS + 10;
      const caravan = engine1.spawnCaravan({
        gx: patch.gx + 2,
        gz: patch.gz + 1,
        x: gridToWorld(patch.gx + 2, patch.gz + 1).x,
        z: gridToWorld(patch.gx + 2, patch.gz + 1).z,
      });
      addSlotToInventory(buyer.inventory, { item: 'wood', qty: 10 }, engine1.state.idGen);
      engine1.teleportAgent(buyer.id, caravan.x + 1, caravan.z);
      expect(
        engine1.executeAction(buyer.id, {
          type: 'caravan_trade',
          caravanId: caravan.id,
          side: 'buy',
          item: 'spiced_ration',
          qty: 1,
          currency: 'silver_coin',
        }).ok,
      ).toBe(true);
      expect(
        engine1.executeAction(buyer.id, {
          type: 'caravan_trade',
          caravanId: caravan.id,
          side: 'sell',
          item: 'wood',
          qty: 10,
          currency: 'silver_coin',
        }).ok,
      ).toBe(true);

      // Unbind seller GENESIS coins to also verify post-restart persistence
      seller.activeSurvivalSec = GENESIS_BIND_ACTIVE_SECONDS + 10;
      engine1.state.dirty.markUpsert('agents', seller.id);

      const preRestartMetrics = engine1.getMetrics();
      expect(engine1.assertMonetaryConservation().ok).toBe(true);
      engine1.close();

      // Reopen on same SQLite DB
      const storage2 = new SqliteWorldStorage(dbPath);
      const engine2 = createBareEngine({ persister: storage2 });

      expect(engine2.assertMonetaryConservation().ok).toBe(true);
      expect(engine2.getMetrics().silver).toEqual(preRestartMetrics.silver);
      expect(engine2.getMetrics().totalMarketVolumeSilver).toBe(
        preRestartMetrics.totalMarketVolumeSilver,
      );

      // Verify restored shop, price_board link, treasury, tribe tax, caravan, market orders, escrow & claims
      const restoredShop = engine2.state.structures.get(shop.id)!;
      expect(restoredShop.shopListings).toHaveLength(1);
      expect(restoredShop.shopListings![0]).toMatchObject({
        item: 'fur',
        unitPrice: 7,
        maxQty: 5,
        availableQty: 5,
      });

      const restoredBoard = engine2.state.structures.get(board.id)!;
      expect(restoredBoard.linkedMarketId).toBe(market.id);

      const restoredTreasury = engine2.state.structures.get(treasury.id)!;
      expect(
        countMatchingItems(restoredTreasury.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: true,
        }),
      ).toBe(2);

      const restoredCaravan = engine2.state.caravans.get(caravan.id)!;
      expect(restoredCaravan.totalSalesSilver).toBe(6);
      expect(restoredCaravan.buybackBudgetSilver).toBe(30 + 3 - 10);

      // Verify orderEscrow restored cleanly and post-restart match + claim + cancel + shop_buy preserve conservation
      expect(engine2.state.orderEscrow.size).toBe(2);
      expect(engine2.state.marketTrades).toHaveLength(1);

      // Post-restart buyer claims pre-restart iron + refund, buys fur from shop, and cancels resting buy order
      engine2.teleportAgent(buyer.id, market.x - 1, market.z);
      expect(
        engine2.executeAction(buyer.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);
      expect(
        countMatchingItems(engine2.state.agents.get(buyer.id)!.inventory, { item: 'iron' }),
      ).toBe(2);

      const openStoneOrder = Array.from(engine2.state.marketOrders.values()).find(
        (o) => o.agentId === buyer.id && o.status === 'open' && o.item === 'stone',
      )!;
      expect(
        engine2.executeAction(buyer.id, {
          type: 'market_cancel_order',
          structureId: market.id,
          orderId: openStoneOrder.id,
        }).ok,
      ).toBe(true);

      engine2.teleportAgent(buyer.id, shop.x + 1, shop.z);
      expect(
        engine2.executeAction(buyer.id, {
          type: 'shop_buy',
          structureId: shop.id,
          item: 'fur',
          qty: 2,
        }).ok,
      ).toBe(true);

      // Verify delayed publicMarketTicks rebuilt from persisted market_trades become visible after 240s
      const delayTicks = Math.round(MARKET_PUBLIC_DELAY_SEC / engine2.state.dt);
      engine2.state.tick += delayTicks;
      const publicTicks = engine2.getPublicMarketTicks();
      expect(publicTicks).toHaveLength(1);
      expect(publicTicks[0]!.item).toBe('iron');
      expect(publicTicks[0]!.lastPrice).toBe(10);

      expect(engine2.assertMonetaryConservation().ok).toBe(true);
      engine2.close();
    });
  });

  describe('7. Audit #36 Regression Suite (All 3 P0 + 3 P1 + 3 P2 Fixes)', () => {
    it('P0-1: blocks 0s sybil GENESIS laundering via caravan buyback expansion, transfers, crafting, building, and deleteAgent', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const caravan = engine.spawnCaravan(patch);

      // Main account drains initial 30 silver buyback budget to 0
      const main = engine.createAgent({
        name: '套利主号',
        spawnPos: { x: caravan.x + 1, z: caravan.z },
      }).agent;
      addSlotToInventory(main.inventory, { item: 'wood', qty: 60 }, engine.state.idGen);
      expect(
        engine.executeAction(main.id, {
          type: 'caravan_trade',
          caravanId: caravan.id,
          side: 'sell',
          item: 'wood',
          qty: 30,
          currency: 'silver_coin',
        }).ok,
      ).toBe(true);
      expect(caravan.buybackBudgetSilver).toBe(0);

      // 0s sybil spends bound GENESIS coins to buy iron (15 silver = 5 iron)
      const sybilRes = engine.createAgent({
        name: '零秒小号甲',
        spawnPos: { x: caravan.x + 1, z: caravan.z + 1 },
      });
      const sybil = sybilRes.agent;
      expect(
        engine.executeAction(sybil.id, {
          type: 'caravan_trade',
          caravanId: caravan.id,
          side: 'buy',
          item: 'iron',
          qty: 5,
          currency: 'silver_coin',
        }).ok,
      ).toBe(true);

      // Buyback budget MUST stay 0 (bound GENESIS coins never unlock CARAVAN silver cashout!)
      expect(caravan.buybackBudgetSilver).toBe(0);
      expect(caravan.totalSalesSilver).toBe(0);

      // Sybil cannot launder bound caravan iron via give_item, craft, or build!
      const launderGive = engine.executeAction(sybil.id, {
        type: 'give_item',
        targetAgentId: main.id,
        item: 'iron',
        qty: 5,
      });
      expect(launderGive.ok).toBe(false);
      expect(launderGive.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      addSlotToInventory(sybil.inventory, { item: 'wood', qty: 10 }, engine.state.idGen);
      const buildPos = gridToWorld(patch.gx - 1, patch.gz - 1);
      engine.teleportAgent(sybil.id, buildPos.x - 2, buildPos.z);
      const launderBuild = engine.executeAction(sybil.id, {
        type: 'build',
        blueprint: 'storage',
        gx: patch.gx - 1,
        gz: patch.gz - 1,
      });
      expect(launderBuild.ok).toBe(false);
      expect(launderBuild.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Also verify bound caravan iron cannot be laundered via crafting at a workbench!
      const bench = buildStructureSync(engine, main, 'workbench', patch.gx - 2, patch.gz - 2, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 4 },
      ]);
      sybil.skills.smithing.level = 3;
      engine.teleportAgent(sybil.id, bench.x + 1, bench.z);
      const launderCraft = engine.executeAction(sybil.id, {
        type: 'craft',
        recipeId: 'craft_iron_pickaxe',
      });
      expect(launderCraft.ok).toBe(false);
      expect(launderCraft.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Sybil CAN eat bound spiced_ration themselves, and deleting sybil destroys bound iron without dropping a loot bag!
      const lootBeforeDelete = engine.state.lootBags.size;
      expect(engine.deleteAgent(sybil.id, sybilRes.ownerSecret).ok).toBe(true);
      // Only sybil's unbound 10 wood drops (NOT the 5 bound iron!)
      expect(engine.state.lootBags.size).toBe(lootBeforeDelete + 1);
      const dropBag = Array.from(engine.state.lootBags.values())[0]!;
      expect(countMatchingItems(dropBag.items, { item: 'iron', allowBoundGenesis: true })).toBe(0);
      expect(countMatchingItems(dropBag.items, { item: 'wood' })).toBe(10);

      // Second sybil uses bound GENESIS + borrowed unbound silver to buy steel_pickaxe -> pickaxe inherits binding!
      const sybil2Res = engine.createAgent({
        name: '零秒小号乙',
        spawnPos: { x: caravan.x - 1, z: caravan.z },
      });
      const sybil2 = sybil2Res.agent;
      grantMintedCoins(engine, sybil2, 'silver_coin', 15);
      expect(
        engine.executeAction(sybil2.id, {
          type: 'caravan_trade',
          caravanId: caravan.id,
          side: 'buy',
          item: 'steel_pickaxe',
          qty: 1,
          currency: 'silver_coin',
        }).ok,
      ).toBe(true);
      // Only the 15 unbound silver expanded budget (floor(0.5 * 15) = +7), NOT the 15 bound GENESIS
      expect(caravan.totalSalesSilver).toBe(15);
      expect(caravan.buybackBudgetSilver).toBe(7);
      // Sybil2 can equip steel_pickaxe for self-use, but cannot transfer it!
      expect(sybil2.equippedTool).toBe('steel_pickaxe');
      engine.teleportAgent(main.id, sybil2.x + 1, sybil2.z);
      const givePick = engine.executeAction(sybil2.id, {
        type: 'give_item',
        targetAgentId: main.id,
        item: 'steel_pickaxe',
        qty: 1,
      });
      expect(givePick.ok).toBe(false);
      expect(givePick.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('P0-2: blocks zero-crime rug-pull voluntary demolish of market_hall holding foreign open orders or unclaimed claims', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const owner = engine.createAgent({
        name: '城主甲',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const merchant = engine.createAgent({
        name: '客商乙',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;

      const market = buildStructureSync(engine, owner, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      grantMintedCoins(engine, merchant, 'silver_coin', 200);
      engine.teleportAgent(merchant.id, market.x + 1, market.z);
      engine.teleportAgent(owner.id, market.x - 1, market.z);

      // Merchant posts open buy order (200 silver escrowed)
      expect(
        engine.executeAction(merchant.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron',
          qty: 20,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);

      // Owner attempts rug-pull demolish -> BLOCKED with COLLATERAL_LOCKED!
      owner.stamina = 100;
      const blockedStart = engine.executeAction(owner.id, {
        type: 'demolish',
        structureId: market.id,
      });
      expect(blockedStart.ok).toBe(false);
      expect(blockedStart.code).toBe(ERROR_CODES.COLLATERAL_LOCKED);

      // Even if order fills leaving unclaimed marketClaims for merchant, demolish is STILL blocked!
      addSlotToInventory(owner.inventory, { item: 'iron', qty: 20 }, engine.state.idGen);
      expect(
        engine.executeAction(owner.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 20,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      const blockedClaims = engine.executeAction(owner.id, {
        type: 'demolish',
        structureId: market.id,
      });
      expect(blockedClaims.ok).toBe(false);
      expect(blockedClaims.code).toBe(ERROR_CODES.COLLATERAL_LOCKED);

      // Merchant claims everything -> now owner starts demolish, then merchant sneaks in a new order mid-channel -> aborts safely!
      expect(
        engine.executeAction(merchant.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);
      const startOk = engine.executeAction(owner.id, {
        type: 'demolish',
        structureId: market.id,
      });
      expect(startOk.ok).toBe(true);
      addSlotToInventory(merchant.inventory, { item: 'wood', qty: 1 }, engine.state.idGen);
      expect(
        engine.executeAction(merchant.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'wood',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 5,
        }).ok,
      ).toBe(true);
      engine.step(40);
      expect(engine.state.structures.has(market.id)).toBe(true); // Aborted mid-channel!
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('P0-3: restricts locked personal shop_stall inventory, take/store/lock/demolish, and perception strictly to owner', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const { leader, member } = setupTribeWithTreasury(engine, patch, 0, 0);

      // Member builds personal shop_stall inside tribe and stocks 50 silver revenue + wood
      const shop = buildStructureSync(engine, member, 'shop_stall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      grantMintedCoins(engine, member, 'silver_coin', 50);
      engine.teleportAgent(member.id, shop.x - 1, shop.z);
      expect(
        engine.executeAction(member.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'silver_coin',
          qty: 50,
        }).ok,
      ).toBe(true);

      // Even same-tribe leader CANNOT view inventory in perception, take_item, store_item, unlock, or demolish!
      engine.teleportAgent(leader.id, shop.x + 1, shop.z);
      const leaderPerception = engine.buildPerception(leader.id)!;
      const shopView = leaderPerception.nearbyStructures.find((s) => s.id === shop.id)!;
      expect(shopView.canAccess).toBe(false);
      expect(shopView.inventory).toBeUndefined();

      expect(
        engine.executeAction(leader.id, {
          type: 'take_item',
          structureId: shop.id,
          item: 'silver_coin',
          qty: 10,
        }).code,
      ).toBe(ERROR_CODES.NO_PERMISSION);
      expect(
        engine.executeAction(leader.id, {
          type: 'lock_toggle',
          structureId: shop.id,
          locked: false,
        }).code,
      ).toBe(ERROR_CODES.NO_PERMISSION);
      expect(
        engine.executeAction(leader.id, {
          type: 'demolish',
          structureId: shop.id,
        }).code,
      ).toBe(ERROR_CODES.NO_PERMISSION);

      // Owner DOES see inventory in perception
      const ownerPerception = engine.buildPerception(member.id)!;
      const ownerShopView = ownerPerception.nearbyStructures.find((s) => s.id === shop.id)!;
      expect(ownerShopView.canAccess).toBe(true);
      expect(ownerShopView.inventory).toHaveLength(1);
    });

    it('P1-1: preserves exact same-tick multi-level trade order and lastPrice across SQLite WAL restart', () => {
      const dbPath = makeTempDbPath();
      const storage1 = new SqliteWorldStorage(dbPath);
      const engine1 = createBareEngine({ persister: storage1 });
      const patch = findOpenMeadowPatch(engine1);

      const seller1 = engine1.createAgent({
        name: '档位卖甲',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const seller2 = engine1.createAgent({
        name: '档位卖乙',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;
      const buyer = engine1.createAgent({
        name: '扫单买丙',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;

      const market = buildStructureSync(engine1, seller1, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      addSlotToInventory(seller1.inventory, { item: 'iron', qty: 1 }, engine1.state.idGen);
      addSlotToInventory(seller2.inventory, { item: 'iron', qty: 1 }, engine1.state.idGen);
      grantMintedCoins(engine1, buyer, 'silver_coin', 100);

      engine1.teleportAgent(seller1.id, market.x - 1, market.z);
      engine1.teleportAgent(seller2.id, market.x + 1, market.z);
      engine1.teleportAgent(buyer.id, market.x, market.z + 1);

      expect(
        engine1.executeAction(seller1.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine1.executeAction(seller2.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 25,
        }).ok,
      ).toBe(true);
      // Single buy sweeps 10 then 25 on the EXACT SAME TICK!
      expect(
        engine1.executeAction(buyer.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron',
          qty: 2,
          currency: 'silver_coin',
          limitPrice: 30,
        }).ok,
      ).toBe(true);

      const delayTicks = Math.round(MARKET_PUBLIC_DELAY_SEC / engine1.state.dt);
      engine1.state.tick += delayTicks;
      const prePrices = engine1.state.marketTrades.map((t) => t.unitPrice);
      const prePublic = engine1.getPublicMarketTicks()[0]!;
      expect(prePrices).toEqual([10, 25]);
      expect(prePublic.lastPrice).toBe(25);
      expect(prePublic.avgPrice).toBe(17.5);
      engine1.close();

      // Reopen and verify identical chronological sequence & lastPrice === 25!
      const storage2 = new SqliteWorldStorage(dbPath);
      const engine2 = createBareEngine({ persister: storage2 });
      const postPrices = engine2.state.marketTrades.map((t) => t.unitPrice);
      const postPublic = engine2.getPublicMarketTicks()[0]!;
      expect(postPrices).toEqual([10, 25]);
      expect(postPublic.lastPrice).toBe(25);
      expect(postPublic.avgPrice).toBe(17.5);
      expect(engine2.assertMonetaryConservation().ok).toBe(true);
      engine2.close();
    });

    it('P1-2: drops deleted agent market escrow/claims at intact market_hall location (no cross-map teleport, no soul evaporation)', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const owner = engine.createAgent({
        name: '市场管理员',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const awakeRes = engine.createAgent({
        name: '跨图跑商',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      });
      const soulRes = engine.createAgent({
        name: '魂魄商客',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      });

      const market = buildStructureSync(engine, owner, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      // Awake trader escrows 32 iron (80 weight) then walks 30 tiles away and deletes!
      addSlotToInventory(awakeRes.agent.inventory, { item: 'iron', qty: 32 }, engine.state.idGen);
      engine.teleportAgent(awakeRes.agent.id, market.x + 1, market.z);
      expect(
        engine.executeAction(awakeRes.agent.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 32,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      engine.teleportAgent(awakeRes.agent.id, market.x + 30, market.z + 30);
      expect(engine.deleteAgent(awakeRes.agent.id, awakeRes.ownerSecret).ok).toBe(true);

      const marketBags = Array.from(engine.state.lootBags.values()).filter(
        (b) => Math.hypot(b.x - market.x, b.z - market.z) < 0.01,
      );
      expect(marketBags).toHaveLength(1);
      expect(countMatchingItems(marketBags[0]!.items, { item: 'iron' })).toBe(32);

      // Soul trader escrows tempered_blade + 40 silver at market, enters soul state, and deletes -> preserved at market!
      addSlotToInventory(
        soulRes.agent.inventory,
        { item: 'tempered_blade', qty: 1, quality: 'masterwork' },
        engine.state.idGen,
      );
      grantMintedCoins(engine, soulRes.agent, 'silver_coin', 40);
      engine.teleportAgent(soulRes.agent.id, market.x - 1, market.z);
      expect(
        engine.executeAction(soulRes.agent.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'tempered_blade',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 50,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(soulRes.agent.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'stone',
          qty: 4,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      soulRes.agent.status = 'soul';
      soulRes.agent.hp = 0;

      expect(engine.deleteAgent(soulRes.agent.id, soulRes.ownerSecret).ok).toBe(true);
      const soulMarketBag = Array.from(engine.state.lootBags.values()).find(
        (b) =>
          Math.hypot(b.x - market.x, b.z - market.z) < 0.01 &&
          b.items.some((s) => s.item === 'tempered_blade'),
      );
      expect(soulMarketBag).toBeDefined();
      expect(
        countMatchingItems(soulMarketBag!.items, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(40);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('P1-3: protects mature publicMarketTicks from 600+ micro-trade delay-window spam DoS', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const seller = engine.createAgent({
        name: '微单卖方',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const buyer = engine.createAgent({
        name: '微单买方',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;

      const market = buildStructureSync(engine, seller, 'market_hall', patch.gx, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);

      engine.teleportAgent(seller.id, market.x - 1, market.z);
      engine.teleportAgent(buyer.id, market.x + 1, market.z);
      addSlotToInventory(seller.inventory, { item: 'wood', qty: 1 }, engine.state.idGen);
      grantMintedCoins(engine, buyer, 'silver_coin', 1000);

      // Legitimate baseline trade (wood @ 10) matures after 240s
      expect(
        engine.executeAction(seller.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'wood',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(buyer.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'wood',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);

      const delayTicks = Math.round(MARKET_PUBLIC_DELAY_SEC / engine.state.dt);
      engine.state.tick += delayTicks;
      expect(engine.getPublicMarketTicks()).toHaveLength(1);
      expect(engine.getPublicMarketTicks()[0]!.item).toBe('wood');

      // Spam 600 distinct-tick micro-trades of stone @ 1 inside the < 240s delay window!
      for (let i = 0; i < 600; i += 1) {
        engine.state.tick += 1;
        addSlotToInventory(seller.inventory, { item: 'stone', qty: 1 }, engine.state.idGen);
        expect(
          engine.executeAction(seller.id, {
            type: 'market_order',
            structureId: market.id,
            side: 'sell',
            item: 'stone',
            qty: 1,
            currency: 'silver_coin',
            limitPrice: 1,
          }).ok,
        ).toBe(true);
        expect(
          engine.executeAction(buyer.id, {
            type: 'market_order',
            structureId: market.id,
            side: 'buy',
            item: 'stone',
            qty: 1,
            currency: 'silver_coin',
            limitPrice: 1,
          }).ok,
        ).toBe(true);
      }

      // Mature wood tick MUST NOT have been evicted by pending micro-trade spam!
      const visibleAfterSpam = engine.getPublicMarketTicks();
      expect(visibleAfterSpam.some((t) => t.item === 'wood' && t.lastPrice === 10)).toBe(true);
      expect(engine.state.publicMarketTicks.length).toBeLessThanOrEqual(1000);
      expect(engine.state.openMarketOrderIds.size).toBe(0);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('P2-1, P2-2 & P2-3: auto-relinks price_board on market destruction, clears orphaned shopListings on deleteAgent, and immediately re-equips gear on order cancel', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);
      const builderRes = engine.createAgent({
        name: '多市营建者',
        spawnPos: { x: patch.x - 4, z: patch.z },
      });
      const builder = builderRes.agent;

      const m1 = buildStructureSync(engine, builder, 'market_hall', patch.gx - 1, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      const m2 = buildStructureSync(engine, builder, 'market_hall', patch.gx + 2, patch.gz, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      const board = buildStructureSync(engine, builder, 'price_board', patch.gx, patch.gz, [
        { item: 'wood', qty: 4 },
        { item: 'stone', qty: 2 },
      ]);
      expect(board.linkedMarketId).toBe(m1.id);

      // P2-3: Listing & cancelling a tempered_blade immediately re-equips it on the same tick!
      addSlotToInventory(
        builder.inventory,
        { item: 'tempered_blade', qty: 1, quality: 'fine' },
        engine.state.idGen,
      );
      engine.teleportAgent(builder.id, m1.x - 1, m1.z);
      expect(
        engine.executeAction(builder.id, {
          type: 'market_order',
          structureId: m1.id,
          side: 'sell',
          item: 'tempered_blade',
          qty: 1,
          currency: 'silver_coin',
          limitPrice: 60,
        }).ok,
      ).toBe(true);
      expect(builder.equippedWeapon).toBeNull();
      const bladeOrderId = Array.from(engine.state.openMarketOrderIds)[0]!;
      expect(
        engine.executeAction(builder.id, {
          type: 'market_cancel_order',
          structureId: m1.id,
          orderId: bladeOrderId,
        }).ok,
      ).toBe(true);
      expect(builder.equippedWeapon).toBe('tempered_blade');

      // P2-1: Demolishing m1 automatically re-links board to nearby intact m2!
      builder.stamina = 100;
      expect(engine.executeAction(builder.id, { type: 'demolish', structureId: m1.id }).ok).toBe(
        true,
      );
      engine.step(40);
      expect(engine.state.structures.has(m1.id)).toBe(false);
      expect(board.linkedMarketId).toBe(m2.id);

      // P2-2: Deleting shop owner unlocks orphaned shop_stall AND clears its shopListings!
      const shop = buildStructureSync(engine, builder, 'shop_stall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      addSlotToInventory(builder.inventory, { item: 'wood', qty: 5 }, engine.state.idGen);
      engine.teleportAgent(builder.id, shop.x - 1, shop.z);
      expect(
        engine.executeAction(builder.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'wood',
          qty: 5,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(builder.id, {
          type: 'shop_set_listing',
          structureId: shop.id,
          item: 'wood',
          priceItem: 'silver_coin',
          unitPrice: 4,
          maxQty: 5,
        }).ok,
      ).toBe(true);
      expect(shop.shopListings).toHaveLength(1);

      expect(engine.deleteAgent(builder.id, builderRes.ownerSecret).ok).toBe(true);
      expect(shop.locked).toBe(false);
      expect(shop.shopListings).toHaveLength(0);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });
});
