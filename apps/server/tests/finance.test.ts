import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BANK_DEFAULT_REP_PENALTY,
  COLLATERAL_DESTROYED_ACCOMPLICE_REP_PENALTY,
  COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY,
  CONTRACT_DEFAULT_REP_PENALTY,
  DAY_DURATION_SECONDS,
  ERROR_CODES,
  GRID_SIZE,
  gridToWorld,
  type BlueprintId,
  type InventorySlot,
  type StructureEntity,
} from '@world/shared';
import { SqliteWorldStorage } from '../src/db/storage.js';
import { SecretCipher } from '../src/security/crypto.js';
import { getBankPhysicalReserve } from '../src/world/banking.js';
import { WorldEngine, type WorldEngineOptions } from '../src/world/engine.js';
import { addSlotToInventory, countMatchingItems } from '../src/world/inventory.js';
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
  throw new Error('Could not find open meadow patch for finance test');
}

function grantMintedCoins(
  engine: WorldEngine,
  agent: ServerAgentRecord,
  currency: 'silver_coin' | 'gold_coin',
  qty: number,
  mintMark = 'FIN_MINT',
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

function buildStructureSync(
  engine: WorldEngine,
  builder: ServerAgentRecord,
  blueprint: BlueprintId,
  gx: number,
  gz: number,
  materials: InventorySlot[],
): StructureEntity {
  const tilePos = gridToWorld(gx, gz);
  engine.teleportAgent(builder.id, tilePos.x - 2, tilePos.z);
  builder.stamina = 100;
  builder.hunger = 100;
  builder.temperature = 37;
  builder.skills.building.level = Math.max(builder.skills.building.level, 3);
  for (const m of materials) {
    addSlotToInventory(builder.inventory, m, engine.state.idGen);
  }
  const start = engine.executeAction(builder.id, { type: 'build', blueprint, gx, gz });
  expect(start.ok, `build ${blueprint} failed: ${start.code} ${start.message}`).toBe(true);
  let guard = 0;
  while (builder.activeTask !== null && guard < 120) {
    engine.step(1);
    guard += 1;
  }
  expect(builder.activeTask).toBeNull();
  const structId = engine.state.structureByTile.get(`${gx},${gz}`);
  expect(structId).toBeDefined();
  return engine.state.structures.get(structId!)!;
}

describe('Step 3c Finance — Banking, Banknotes, Bank Runs & Written Contracts', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'world-finance-test-'));
    tempDirs.push(dir);
    return join(dir, 'world.sqlite');
  }

  describe('1. Banking, Banknotes, Fractional Reserve & Bank Runs', () => {
    it('handles bank_deposit, banknote transfer & full redemption, vault role protection, and GENESIS binding rejection', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const banker = engine.createAgent({
        name: '钱庄东家',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const depositor = engine.createAgent({
        name: '储户甲',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;
      const payee = engine.createAgent({
        name: '收款人乙',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;

      const bank = buildStructureSync(engine, banker, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);
      expect(bank.bankState).toBeDefined();
      expect(bank.bankState!.insolvent).toBe(false);

      // Bound GENESIS coins cannot be deposited into a bank
      engine.teleportAgent(depositor.id, bank.x + 1, bank.z);
      const boundDeposit = engine.executeAction(depositor.id, {
        type: 'bank_deposit',
        structureId: bank.id,
        coinItem: 'silver_coin',
        qty: 10,
      });
      expect(boundDeposit.ok).toBe(false);
      expect(boundDeposit.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Non-owner cannot store_item junk directly into bank vault
      addSlotToInventory(depositor.inventory, { item: 'stone', qty: 5 }, engine.state.idGen);
      const junkStore = engine.executeAction(depositor.id, {
        type: 'store_item',
        structureId: bank.id,
        item: 'stone',
        qty: 5,
      });
      expect(junkStore.ok).toBe(false);
      expect(junkStore.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);

      // Depositor deposits 40 unbound silver & 5 unbound gold
      grantMintedCoins(engine, depositor, 'silver_coin', 40, 'ALPHA_MINT');
      grantMintedCoins(engine, depositor, 'gold_coin', 5, 'GOLD_MINT');
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 40,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'gold_coin',
          qty: 5,
        }).ok,
      ).toBe(true);

      expect(bank.bankState!.issuedSilverNotes).toBe(40);
      expect(bank.bankState!.issuedGoldNotes).toBe(5);
      expect(getBankPhysicalReserve(bank, 'silver_coin')).toBe(40);
      expect(getBankPhysicalReserve(bank, 'gold_coin')).toBe(5);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Voluntary demolish blocked while notes are outstanding!
      banker.stamina = 100;
      engine.teleportAgent(banker.id, bank.x - 1, bank.z);
      const blockedDemo = engine.executeAction(banker.id, {
        type: 'demolish',
        structureId: bank.id,
      });
      expect(blockedDemo.ok).toBe(false);
      expect(blockedDemo.code).toBe(ERROR_CODES.COLLATERAL_LOCKED);

      // Transfer 25 silver banknotes from depositor -> payee via Tier-1 trade_offer/trade_accept
      engine.teleportAgent(payee.id, bank.x + 1, bank.z + 1);
      addSlotToInventory(payee.inventory, { item: 'wood', qty: 5 }, engine.state.idGen);
      expect(
        engine.executeAction(depositor.id, {
          type: 'trade_offer',
          targetAgentId: payee.id,
          give: [{ item: 'banknote', qty: 25, bankId: bank.id, denomination: 'silver_coin' }],
          want: [{ item: 'wood', qty: 5 }],
        }).ok,
      ).toBe(true);
      const tradeId = Array.from(engine.state.trades.keys())[0]!;
      expect(engine.executeAction(payee.id, { type: 'trade_accept', tradeId }).ok).toBe(true);

      // Payee redeems 25 silver banknotes at issuing bank -> receives 25 physical silver coins!
      const redeem1 = engine.executeAction(payee.id, {
        type: 'bank_redeem',
        structureId: bank.id,
        denomination: 'silver_coin',
        amount: 25,
      });
      expect(redeem1.ok).toBe(true);
      expect(
        countMatchingItems(payee.inventory, {
          item: 'silver_coin',
          mintMark: 'ALPHA_MINT',
          allowBoundGenesis: false,
          activeSurvivalSec: payee.activeSurvivalSec,
        }),
      ).toBe(25);
      expect(bank.bankState!.issuedSilverNotes).toBe(15);
      expect(getBankPhysicalReserve(bank, 'silver_coin')).toBe(15);

      // Depositor redeems remaining 15 silver + 5 gold notes -> issued reaches 0 -> bank CAN now be demolished cleanly!
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'silver_coin',
          amount: 15,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'gold_coin',
          amount: 5,
        }).ok,
      ).toBe(true);
      expect(bank.bankState!.issuedSilverNotes).toBe(0);
      expect(bank.bankState!.issuedGoldNotes).toBe(0);
      expect(engine.executeAction(banker.id, { type: 'demolish', structureId: bank.id }).ok).toBe(
        true,
      );
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('triggers fractional-reserve BANK_DEFAULT on insufficient vault reserve, penalizes owner & tribal leader, and blocks subsequent operations', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const leader = engine.createAgent({
        name: '部落首领',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const banker = engine.createAgent({
        name: '钱庄掌柜',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;
      const depositor = engine.createAgent({
        name: '挤兑储户',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;

      expect(
        engine.executeAction(leader.id, {
          type: 'create_tribe',
          name: '金鼎商盟',
          motto: '信用立本',
        }).ok,
      ).toBe(true);
      const tribeId = leader.tribeId!;
      expect(
        engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: banker.id }).ok,
      ).toBe(true);
      expect(engine.executeAction(banker.id, { type: 'accept_invite', tribeId }).ok).toBe(true);

      const bank = buildStructureSync(engine, banker, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);

      grantMintedCoins(engine, depositor, 'silver_coin', 100);
      engine.teleportAgent(depositor.id, bank.x + 1, bank.z);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 100,
        }).ok,
      ).toBe(true);

      // Fractional reserve lending: banker withdraws 70 silver from vault (leaving only 30 silver reserve!)
      engine.teleportAgent(banker.id, bank.x - 1, bank.z);
      expect(
        engine.executeAction(banker.id, {
          type: 'take_item',
          structureId: bank.id,
          item: 'silver_coin',
          qty: 70,
        }).ok,
      ).toBe(true);
      expect(getBankPhysicalReserve(bank, 'silver_coin')).toBe(30);

      // Depositor runs on bank requesting 100 silver -> BANK_DEFAULT!
      const runRes = engine.executeAction(depositor.id, {
        type: 'bank_redeem',
        structureId: bank.id,
        denomination: 'silver_coin',
        amount: 100,
      });
      expect(runRes.ok).toBe(false);
      expect(runRes.code).toBe(ERROR_CODES.BANK_DEFAULT);
      expect(bank.bankState!.insolvent).toBe(true);
      expect(bank.bankState!.defaultedAtTick).toBe(engine.state.tick);
      // Depositor salvaged remaining 30 silver coins and keeps 70 defaulted banknotes as historical evidence!
      expect(
        countMatchingItems(depositor.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: depositor.activeSurvivalSec,
        }),
      ).toBe(30);
      expect(
        countMatchingItems(depositor.inventory, {
          item: 'banknote',
          bankId: bank.id,
          denomination: 'silver_coin',
          allowBoundGenesis: true,
        }),
      ).toBe(70);
      expect(getBankPhysicalReserve(bank, 'silver_coin')).toBe(0);
      // Reputation penalties: banker -25, distinct tribal leader -10
      expect(banker.reputation).toBe(BANK_DEFAULT_REP_PENALTY);
      expect(leader.reputation).toBe(-10);
      // Permanent bank-run chronicle logged
      expect(engine.state.recentChronicles.some((c) => c.category === 'bank')).toBe(true);

      // Subsequent bank_redeem & bank_deposit on insolvent bank both fail with BANK_DEFAULT
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'silver_coin',
          amount: 10,
        }).code,
      ).toBe(ERROR_CODES.BANK_DEFAULT);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 5,
        }).code,
      ).toBe(ERROR_CODES.BANK_DEFAULT);

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('settles bank siege destruction 70%/30% marking insolvent, and preserves locked depositor vault on bank owner deleteAgent', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const owner1Res = engine.createAgent({
        name: '被劫东家',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      });
      const owner2Res = engine.createAgent({
        name: '退隐东家',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      });
      const depositor = engine.createAgent({
        name: '双行储户',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const raider = engine.createAgent({
        name: '劫匪',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;

      const bank1 = buildStructureSync(engine, owner1Res.agent, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);
      const bank2 = buildStructureSync(engine, owner2Res.agent, 'bank', patch.gx + 2, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);

      grantMintedCoins(engine, depositor, 'silver_coin', 100);
      engine.teleportAgent(depositor.id, bank1.x + 1, bank1.z);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank1.id,
          coinItem: 'silver_coin',
          qty: 50,
        }).ok,
      ).toBe(true);
      engine.teleportAgent(depositor.id, bank2.x + 1, bank2.z);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_deposit',
          structureId: bank2.id,
          coinItem: 'silver_coin',
          qty: 50,
        }).ok,
      ).toBe(true);

      // Siege destroy bank1 -> 70% (35 silver) loot bag, 30% (15 silver) rubbleBurned, insolvent = true, vault_heist crime!
      bank1.hp = 1;
      engine.teleportAgent(raider.id, bank1.x - 1, bank1.z);
      raider.stamina = 100;
      expect(
        engine.executeAction(raider.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: bank1.id,
        }).ok,
      ).toBe(true);
      expect(engine.state.structures.has(bank1.id)).toBe(false);
      expect(bank1.bankState!.insolvent).toBe(true);
      expect(engine.getMetrics().silver.rubbleBurned).toBe(15);
      expect(
        Array.from(engine.state.crimes.values()).some(
          (c) => c.kind === 'vault_heist' && c.structureId === bank1.id,
        ),
      ).toBe(true);

      // Owner2 deletes their agent while depositor still holds 50 banknotes -> bank2 STAYS locked & depositor can redeem!
      expect(engine.deleteAgent(owner2Res.agent.id, owner2Res.ownerSecret).ok).toBe(true);
      expect(bank2.locked).toBe(true);
      expect(
        engine.executeAction(depositor.id, {
          type: 'bank_redeem',
          structureId: bank2.id,
          denomination: 'silver_coin',
          amount: 50,
        }).ok,
      ).toBe(true);
      expect(
        countMatchingItems(depositor.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: depositor.activeSurvivalSec,
        }),
      ).toBe(50);

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('2. Written Contracts — Lifecycle, Foreclosure, Anti-Scam & #11 P2 Lien Fairness', () => {
    it('completes loan + item collateral escrow -> partial fulfill -> bank-vault fulfill -> escrow release', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const creditor = engine.createAgent({
        name: '债主甲',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const debtor = engine.createAgent({
        name: '借款人乙',
        spawnPos: { x: patch.x - 4, z: patch.z - 3 },
      }).agent;

      const bank = buildStructureSync(engine, creditor, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);

      grantMintedCoins(engine, creditor, 'silver_coin', 40);
      addSlotToInventory(debtor.inventory, { item: 'iron', qty: 15 }, engine.state.idGen);
      engine.teleportAgent(creditor.id, bank.x - 1, bank.z);
      engine.teleportAgent(debtor.id, bank.x, bank.z + 1);

      const today = engine.getWorldTime().day;
      const createRes = engine.executeAction(creditor.id, {
        type: 'contract_create',
        counterpartyId: debtor.id,
        kind: 'loan',
        termsText: '借款30银，3日内还45银，以15铁抵押',
        principalItem: 'silver_coin',
        principalQty: 30,
        obligationItem: 'silver_coin',
        obligationQty: 45,
        dueDay: today + 3,
        collateral: { kind: 'item', item: 'iron', qty: 15 },
      });
      expect(createRes.ok).toBe(true);
      const contractId = Array.from(engine.state.contracts.keys())[0]!;

      // Creditor cannot sign on debtor's behalf
      expect(engine.executeAction(creditor.id, { type: 'contract_sign', contractId }).code).toBe(
        ERROR_CODES.NO_PERMISSION,
      );

      // Debtor signs -> 30 silver moves creditor -> debtor, 15 iron locked in contractEscrow
      expect(engine.executeAction(debtor.id, { type: 'contract_sign', contractId }).ok).toBe(true);
      expect(countMatchingItems(debtor.inventory, { item: 'iron' })).toBe(0);
      expect(engine.state.contractEscrow.get(contractId)).toHaveLength(1);
      expect(
        countMatchingItems(debtor.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: debtor.activeSurvivalSec,
        }),
      ).toBe(30);

      // Partial payment #1: 20 silver directly to creditor
      expect(
        engine.executeAction(debtor.id, { type: 'contract_fulfill', contractId, payQty: 20 }).ok,
      ).toBe(true);
      expect(engine.state.contracts.get(contractId)!.paidQty).toBe(20);
      expect(engine.state.contracts.get(contractId)!.status).toBe('active');

      // Creditor moves far away & sleeps -> debtor pays final 25 silver at creditor's BANK vault!
      engine.teleportAgent(creditor.id, patch.x + 25, patch.z + 25);
      creditor.status = 'sleeping';
      grantMintedCoins(engine, debtor, 'silver_coin', 15);
      expect(
        engine.executeAction(debtor.id, { type: 'contract_fulfill', contractId, payQty: 25 }).ok,
      ).toBe(true);

      const contract = engine.state.contracts.get(contractId)!;
      expect(contract.status).toBe('fulfilled');
      expect(contract.paidQty).toBe(45);
      expect(getBankPhysicalReserve(bank, 'silver_coin')).toBe(25);
      expect(engine.state.contractEscrow.has(contractId)).toBe(false);
      // 15 iron collateral returned to debtor!
      expect(countMatchingItems(debtor.inventory, { item: 'iron' })).toBe(15);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('enforces structure lien, overdue default (never seizing pocket cash), and creditor foreclosure via contract_claim_collateral', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const creditor = engine.createAgent({
        name: '房贷债主',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const debtor = engine.createAgent({
        name: '抵押店主',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;

      const shop = buildStructureSync(engine, debtor, 'shop_stall', patch.gx, patch.gz, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);
      addSlotToInventory(debtor.inventory, { item: 'wood', qty: 4 }, engine.state.idGen);
      engine.teleportAgent(debtor.id, shop.x - 1, shop.z);
      expect(
        engine.executeAction(debtor.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'wood',
          qty: 4,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(debtor.id, {
          type: 'shop_set_listing',
          structureId: shop.id,
          item: 'wood',
          priceItem: 'silver_coin',
          unitPrice: 5,
          maxQty: 4,
        }).ok,
      ).toBe(true);

      grantMintedCoins(engine, creditor, 'silver_coin', 50);
      engine.teleportAgent(creditor.id, shop.x - 1, shop.z + 1);
      const today = engine.getWorldTime().day;

      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'collateral',
          termsText: '抵押商铺借款30银，次日还40银',
          principalItem: 'silver_coin',
          principalQty: 30,
          obligationItem: 'silver_coin',
          obligationQty: 40,
          dueDay: today + 1,
          collateral: { kind: 'structure', structureId: shop.id },
        }).ok,
      ).toBe(true);
      const contractId = Array.from(engine.state.contracts.keys())[0]!;
      expect(engine.executeAction(debtor.id, { type: 'contract_sign', contractId }).ok).toBe(true);
      expect(shop.lienContractId).toBe(contractId);

      // Lien blocks demolish AND double-mortgaging AND early foreclosure
      debtor.stamina = 100;
      expect(engine.executeAction(debtor.id, { type: 'demolish', structureId: shop.id }).code).toBe(
        ERROR_CODES.COLLATERAL_LOCKED,
      );
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'collateral',
          termsText: '二次抵押测试',
          obligationItem: 'silver_coin',
          obligationQty: 10,
          dueDay: today + 2,
          collateral: { kind: 'structure', structureId: shop.id },
        }).code,
      ).toBe(ERROR_CODES.COLLATERAL_LOCKED);
      expect(
        engine.executeAction(creditor.id, { type: 'contract_claim_collateral', contractId }).code,
      ).toBe(ERROR_CODES.CONTRACT_NOT_DEFAULTED);

      // Advance past dueDay (newDay = today + 2 > dueDay = today + 1)
      const ticksPerDay = Math.round(DAY_DURATION_SECONDS / engine.state.dt);
      engine.state.tick += ticksPerDay * 2;
      // Keep both fed/warm so physiology doesn't interfere
      debtor.hunger = 100;
      debtor.temperature = 37;
      creditor.hunger = 100;
      creditor.temperature = 37;
      engine.step(1);

      const contract = engine.state.contracts.get(contractId)!;
      expect(contract.status).toBe('defaulted');
      expect(debtor.reputation).toBe(CONTRACT_DEFAULT_REP_PENALTY);
      // Engine NEVER forcibly seizes debtor's pocket cash!
      expect(
        countMatchingItems(debtor.inventory, {
          item: 'silver_coin',
          allowBoundGenesis: false,
          activeSurvivalSec: debtor.activeSurvivalSec,
        }),
      ).toBe(30);

      // Creditor forecloses mortgaged shop_stall -> ownership transfers, lien cleared, old listings cleared!
      const seizeRes = engine.executeAction(creditor.id, {
        type: 'contract_claim_collateral',
        contractId,
      });
      expect(seizeRes.ok).toBe(true);
      expect(contract.status).toBe('seized');
      expect(shop.ownerId).toBe(creditor.id);
      expect(shop.ownerName).toBe(creditor.name);
      expect(shop.lienContractId).toBeNull();
      expect(shop.shopListings).toHaveLength(0);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('enforces #18/#39 anti-scam 3x valuation for banknotes & physical items, blocks bait-and-switch, and supports employment_wage & tax_tribute', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const creditor = engine.createAgent({
        name: '放贷者',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const debtor = engine.createAgent({
        name: '签约人',
        spawnPos: { x: patch.x - 4, z: patch.z - 3 },
      }).agent;

      const bank = buildStructureSync(engine, creditor, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);
      grantMintedCoins(engine, creditor, 'silver_coin', 10);
      grantMintedCoins(engine, creditor, 'gold_coin', 2);
      engine.teleportAgent(creditor.id, bank.x - 1, bank.z);
      engine.teleportAgent(debtor.id, bank.x - 1, bank.z + 1);
      expect(
        engine.executeAction(creditor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(creditor.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'gold_coin',
          qty: 2,
        }).ok,
      ).toBe(true);

      const today = engine.getWorldTime().day;

      // 1. #18 P2: 1 banknote (even gold banknote = 10 silver) -> 10,000 gold_coin (100,000 silver) REJECTED!
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'loan',
          termsText: '银票高利贷诈骗',
          principalItem: 'banknote',
          principalQty: 1,
          obligationItem: 'gold_coin',
          obligationQty: 10000,
          dueDay: today + 2,
        }).code,
      ).toBe(ERROR_CODES.CONTRACT_INVALID_TERMS);

      // 2. #18 P2: 1 wood (ref 2 silver) -> 10,000 silver REJECTED!
      addSlotToInventory(creditor.inventory, { item: 'wood', qty: 1 }, engine.state.idGen);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'loan',
          termsText: '一木换万银诈骗',
          principalItem: 'wood',
          principalQty: 1,
          obligationItem: 'silver_coin',
          obligationQty: 10000,
          dueDay: today + 2,
        }).code,
      ).toBe(ERROR_CODES.CONTRACT_INVALID_TERMS);

      // 3. Reject unanchored banknote as obligationItem, bad dueDay, and self-contract
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'tax_tribute',
          termsText: '非法银票履约',
          obligationItem: 'banknote',
          obligationQty: 10,
          dueDay: today + 2,
        }).code,
      ).toBe(ERROR_CODES.CONTRACT_INVALID_TERMS);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'tax_tribute',
          termsText: '超长到期日',
          obligationItem: 'silver_coin',
          obligationQty: 10,
          dueDay: today + 31,
        }).code,
      ).toBe(ERROR_CODES.CONTRACT_INVALID_TERMS);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: creditor.id,
          kind: 'tax_tribute',
          termsText: '自签契约',
          obligationItem: 'silver_coin',
          obligationQty: 10,
          dueDay: today + 2,
        }).code,
      ).toBe(ERROR_CODES.SELF_TRADE_FORBIDDEN);

      // 4. Bait-and-switch protection: create loan with 2 gold banknotes (20 silver -> 50 silver <= 60 OK),
      //    then redeem gold notes before sign leaving only silver notes (2 silver -> 50 > 6!) -> sign REJECTED!
      const validGoldNoteLoan = engine.executeAction(creditor.id, {
        type: 'contract_create',
        counterpartyId: debtor.id,
        kind: 'loan',
        termsText: '2张金币银票借贷50银',
        principalItem: 'banknote',
        principalQty: 2,
        obligationItem: 'silver_coin',
        obligationQty: 50,
        dueDay: today + 3,
      });
      expect(validGoldNoteLoan.ok).toBe(true);
      const baitContractId = Array.from(engine.state.contracts.keys())[0]!;

      // Swap away the 2 gold banknotes by redeeming them!
      expect(
        engine.executeAction(creditor.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'gold_coin',
          amount: 2,
        }).ok,
      ).toBe(true);

      // Debtor signs -> engine re-checks principal silver value (now only 2 silver notes = 2 silver, 50 > 6) -> BLOCKED!
      expect(
        engine.executeAction(debtor.id, { type: 'contract_sign', contractId: baitContractId }).code,
      ).toBe(ERROR_CODES.CONTRACT_INVALID_TERMS);

      // 5. Legitimate employment_wage & tax_tribute flows
      grantMintedCoins(engine, creditor, 'silver_coin', 30);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'employment_wage',
          termsText: '预付20银，2日内交付5铁矿',
          principalItem: 'silver_coin',
          principalQty: 20,
          obligationItem: 'iron',
          obligationQty: 5,
          dueDay: today + 2,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'tax_tribute',
          termsText: '领地人头贡品：10原木',
          obligationItem: 'wood',
          obligationQty: 10,
          dueDay: today + 2,
        }).ok,
      ).toBe(true);
      const contracts = Array.from(engine.state.contracts.values()).filter(
        (c) => c.status === 'pending' && c.id !== baitContractId,
      );
      expect(contracts).toHaveLength(2);
      for (const c of contracts) {
        expect(
          engine.executeAction(debtor.id, { type: 'contract_sign', contractId: c.id }).ok,
        ).toBe(true);
      }
      addSlotToInventory(debtor.inventory, { item: 'iron', qty: 5 }, engine.state.idGen);
      addSlotToInventory(debtor.inventory, { item: 'wood', qty: 10 }, engine.state.idGen);
      for (const c of contracts) {
        expect(
          engine.executeAction(debtor.id, {
            type: 'contract_fulfill',
            contractId: c.id,
            payQty: c.obligationQty,
          }).ok,
        ).toBe(true);
        expect(c.status).toBe('fulfilled');
      }

      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('enforces #11 P2 lien destruction fairness: debtor/ally sabotage defaults (-20/-15), foreign enemy does NOT penalize innocent debtor', () => {
      const engine = createBareEngine();
      const patch = findOpenMeadowPatch(engine);

      const creditor = engine.createAgent({
        name: '抵押债主',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const debtor1 = engine.createAgent({
        name: '老实债务人',
        spawnPos: { x: patch.x - 4, z: patch.z - 2 },
      }).agent;
      const debtor2 = engine.createAgent({
        name: '赖账债务人',
        spawnPos: { x: patch.x - 4, z: patch.z },
      }).agent;
      const ally = engine.createAgent({
        name: '同伙帮凶',
        spawnPos: { x: patch.x - 4, z: patch.z + 2 },
      }).agent;
      const foreignEnemy = engine.createAgent({
        name: '无关外敌',
        spawnPos: { x: patch.x - 4, z: patch.z + 4 },
      }).agent;

      // Put debtor2 & ally in the same tribe
      expect(
        engine.executeAction(debtor2.id, { type: 'create_tribe', name: '黑风帮', motto: '毁约' })
          .ok,
      ).toBe(true);
      expect(
        engine.executeAction(debtor2.id, { type: 'invite_tribe', targetAgentId: ally.id }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(ally.id, { type: 'accept_invite', tribeId: debtor2.tribeId! }).ok,
      ).toBe(true);

      const house1 = buildStructureSync(engine, debtor1, 'shelter', patch.gx, patch.gz, [
        { item: 'wood', qty: 12 },
        { item: 'stone', qty: 4 },
      ]);
      const house2 = buildStructureSync(engine, debtor2, 'shelter', patch.gx + 2, patch.gz, [
        { item: 'wood', qty: 12 },
        { item: 'stone', qty: 4 },
      ]);

      const today = engine.getWorldTime().day;
      // Contract 1: innocent debtor1 mortgages house1
      engine.teleportAgent(creditor.id, house1.x - 1, house1.z);
      engine.teleportAgent(debtor1.id, house1.x - 1, house1.z + 1);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor1.id,
          kind: 'collateral',
          termsText: '无辜债务人抵押木屋',
          obligationItem: 'silver_coin',
          obligationQty: 20,
          dueDay: today + 3,
          collateral: { kind: 'structure', structureId: house1.id },
        }).ok,
      ).toBe(true);
      const c1Id = Array.from(engine.state.contracts.keys())[0]!;
      expect(engine.executeAction(debtor1.id, { type: 'contract_sign', contractId: c1Id }).ok).toBe(
        true,
      );

      // Contract 2: debtor2 mortgages house2
      engine.teleportAgent(creditor.id, house2.x - 1, house2.z);
      engine.teleportAgent(debtor2.id, house2.x - 1, house2.z + 1);
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor2.id,
          kind: 'collateral',
          termsText: '赖账债务人抵押木屋',
          obligationItem: 'silver_coin',
          obligationQty: 20,
          dueDay: today + 3,
          collateral: { kind: 'structure', structureId: house2.id },
        }).ok,
      ).toBe(true);
      const c2Id = Array.from(engine.state.contracts.keys()).find((id) => id !== c1Id)!;
      expect(engine.executeAction(debtor2.id, { type: 'contract_sign', contractId: c2Id }).ok).toBe(
        true,
      );

      // Case A: Unrelated foreignEnemy destroys house1 -> c1 stays ACTIVE unsecured, debtor1 rep stays 0!
      house1.hp = 1;
      engine.teleportAgent(foreignEnemy.id, house1.x + 1, house1.z);
      foreignEnemy.stamina = 100;
      expect(
        engine.executeAction(foreignEnemy.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: house1.id,
        }).ok,
      ).toBe(true);
      const c1 = engine.state.contracts.get(c1Id)!;
      expect(c1.status).toBe('active');
      expect(c1.collateral).toBeNull();
      expect(debtor1.reputation).toBe(0);

      // Case B: Debtor2's tribe ally sabotages house2 -> c2 immediately DEFAULTED, debtor2 -20 rep, ally -15 rep!
      house2.hp = 1;
      engine.teleportAgent(ally.id, house2.x + 1, house2.z);
      ally.stamina = 100;
      expect(
        engine.executeAction(ally.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: house2.id,
        }).ok,
      ).toBe(true);
      const c2 = engine.state.contracts.get(c2Id)!;
      expect(c2.status).toBe('defaulted');
      expect(c2.collateral).toBeNull();
      expect(debtor2.reputation).toBe(COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY);
      expect(ally.reputation).toBe(COLLATERAL_DESTROYED_ACCOMPLICE_REP_PENALTY);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('cleanly settles contracts/escrow/liens on deleteAgent and rolls back atomically on DB failure', () => {
      let failFlush = false;
      const stubPersister = {
        loadWorld: () => null,
        persistNewAgent: () => undefined,
        flushDirty: () => {
          if (failFlush) throw new Error('SQLITE_BUSY_FINANCE');
        },
        queryChronicles: () => [],
        countTotalChronicles: () => 0,
        close: () => undefined,
      };
      const engine = createBareEngine({ persister: stubPersister });
      const patch = findOpenMeadowPatch(engine);

      const creditorRes = engine.createAgent({
        name: '契约债主',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      });
      const debtorRes = engine.createAgent({
        name: '逃债删号者',
        spawnPos: { x: patch.x - 4, z: patch.z - 3 },
      });
      const creditor = creditorRes.agent;
      const debtor = debtorRes.agent;

      grantMintedCoins(engine, debtor, 'silver_coin', 40);
      const today = engine.getWorldTime().day;
      expect(
        engine.executeAction(creditor.id, {
          type: 'contract_create',
          counterpartyId: debtor.id,
          kind: 'collateral',
          termsText: '银币质押测试',
          obligationItem: 'iron',
          obligationQty: 10,
          dueDay: today + 2,
          collateral: { kind: 'item', item: 'silver_coin', qty: 40 },
        }).ok,
      ).toBe(true);
      const contractId = Array.from(engine.state.contracts.keys())[0]!;
      expect(engine.executeAction(debtor.id, { type: 'contract_sign', contractId }).ok).toBe(true);
      expect(engine.state.contractEscrow.has(contractId)).toBe(true);

      // 1. DB failure during deleteAgent rolls back contracts & contractEscrow cleanly!
      failFlush = true;
      const failedDel = engine.deleteAgent(debtor.id, debtorRes.ownerSecret);
      expect(failedDel.ok).toBe(false);
      expect(engine.state.agents.has(debtor.id)).toBe(true);
      expect(engine.state.contracts.get(contractId)!.status).toBe('active');
      expect(engine.state.contractEscrow.has(contractId)).toBe(true);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // 2. Successful deleteAgent of debtor settles 40 silver escrow at creditor's location with exact conservation!
      failFlush = false;
      expect(engine.deleteAgent(debtor.id, debtorRes.ownerSecret).ok).toBe(true);
      expect(engine.state.contractEscrow.has(contractId)).toBe(false);
      expect(engine.state.contracts.get(contractId)!.status).toBe('seized');
      const escrowBag = Array.from(engine.state.lootBags.values()).find(
        (b) => Math.hypot(b.x - creditor.x, b.z - creditor.z) < 0.01,
      );
      expect(escrowBag).toBeDefined();
      expect(
        countMatchingItems(escrowBag!.items, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBe(40);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('3. SQLite WAL Restart Round-Trip (Banking & Contracts)', () => {
    it('persists and restores bankState, banknote metadata, contracts, contractEscrow, and structure liens across restart', () => {
      const dbPath = makeTempDbPath();
      const storage1 = new SqliteWorldStorage(dbPath);
      const engine1 = createBareEngine({ persister: storage1 });
      const patch = findOpenMeadowPatch(engine1);

      const banker = engine1.createAgent({
        name: '持久钱庄主',
        spawnPos: { x: patch.x - 4, z: patch.z - 4 },
      }).agent;
      const client = engine1.createAgent({
        name: '持久客户',
        spawnPos: { x: patch.x - 4, z: patch.z - 3 },
      }).agent;

      const bank = buildStructureSync(engine1, banker, 'bank', patch.gx, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);
      const shelter = buildStructureSync(engine1, client, 'shelter', patch.gx + 2, patch.gz, [
        { item: 'wood', qty: 12 },
        { item: 'stone', qty: 4 },
      ]);

      grantMintedCoins(engine1, client, 'silver_coin', 60, 'WAL_MINT');
      grantMintedCoins(engine1, banker, 'silver_coin', 50, 'WAL_MINT');
      engine1.teleportAgent(client.id, bank.x + 1, bank.z);
      engine1.teleportAgent(banker.id, bank.x - 1, bank.z);

      // Deposit 30 silver -> get 30 silver banknotes
      expect(
        engine1.executeAction(client.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 30,
        }).ok,
      ).toBe(true);

      const today = engine1.getWorldTime().day;
      // Contract 1: item-escrowed silver coins (30 silver in contractEscrow)
      expect(
        engine1.executeAction(banker.id, {
          type: 'contract_create',
          counterpartyId: client.id,
          kind: 'collateral',
          termsText: '托管银币质押',
          obligationItem: 'iron',
          obligationQty: 5,
          dueDay: today + 1,
          collateral: { kind: 'item', item: 'silver_coin', qty: 30 },
        }).ok,
      ).toBe(true);
      // Contract 2: structure-lien shelter mortgage
      expect(
        engine1.executeAction(banker.id, {
          type: 'contract_create',
          counterpartyId: client.id,
          kind: 'loan',
          termsText: '抵押小屋借贷',
          principalItem: 'silver_coin',
          principalQty: 20,
          obligationItem: 'silver_coin',
          obligationQty: 30,
          dueDay: today + 1,
          collateral: { kind: 'structure', structureId: shelter.id },
        }).ok,
      ).toBe(true);

      const contractIds = Array.from(engine1.state.contracts.keys());
      for (const cid of contractIds) {
        expect(
          engine1.executeAction(client.id, { type: 'contract_sign', contractId: cid }).ok,
        ).toBe(true);
      }

      expect(engine1.assertMonetaryConservation().ok).toBe(true);
      engine1.close();

      // Reopen fresh engine on same SQLite DB
      const storage2 = new SqliteWorldStorage(dbPath);
      const engine2 = createBareEngine({ persister: storage2 });
      expect(engine2.assertMonetaryConservation().ok).toBe(true);

      const restoredBank = engine2.state.structures.get(bank.id)!;
      expect(restoredBank.bankState!.issuedSilverNotes).toBe(30);
      expect(getBankPhysicalReserve(restoredBank, 'silver_coin')).toBe(30);

      const restoredShelter = engine2.state.structures.get(shelter.id)!;
      expect(restoredShelter.lienContractId).not.toBeNull();

      const restoredClient = engine2.state.agents.get(client.id)!;
      const restoredBanker = engine2.state.agents.get(banker.id)!;
      expect(
        countMatchingItems(restoredClient.inventory, {
          item: 'banknote',
          bankId: bank.id,
          denomination: 'silver_coin',
          allowBoundGenesis: true,
        }),
      ).toBe(30);

      // Post-restart banknote redemption works cleanly!
      expect(
        engine2.executeAction(restoredClient.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'silver_coin',
          amount: 30,
        }).ok,
      ).toBe(true);
      expect(restoredBank.bankState!.issuedSilverNotes).toBe(0);

      // Post-restart overdue default + foreclosure of BOTH item escrow AND mortgaged shelter!
      const ticksPerDay = Math.round(DAY_DURATION_SECONDS / engine2.state.dt);
      engine2.state.tick += ticksPerDay * 2;
      restoredClient.hunger = 100;
      restoredClient.temperature = 37;
      restoredBanker.hunger = 100;
      restoredBanker.temperature = 37;
      engine2.step(1);

      for (const cid of contractIds) {
        expect(engine2.state.contracts.get(cid)!.status).toBe('defaulted');
        expect(
          engine2.executeAction(restoredBanker.id, {
            type: 'contract_claim_collateral',
            contractId: cid,
          }).ok,
        ).toBe(true);
        expect(engine2.state.contracts.get(cid)!.status).toBe('seized');
      }
      expect(restoredShelter.ownerId).toBe(restoredBanker.id);
      expect(restoredShelter.lienContractId).toBeNull();
      expect(engine2.state.contractEscrow.size).toBe(0);
      expect(engine2.assertMonetaryConservation().ok).toBe(true);
      engine2.close();
    });
  });

  describe('4. Combined 5-Day Multi-Agent Integrated Simulation', () => {
    it('runs 5 full game days combining survival, markets, shops, caravans, banking, and contracts with zero errors and exact coin conservation', () => {
      const engine = new WorldEngine({
        config: {
          seed: 20260405,
          seedInitialCitizens: true,
        },
        cipher: new SecretCipher({ allowEphemeral: true }),
      });

      const citizens = Array.from(engine.state.agents.values());
      expect(citizens).toHaveLength(8);
      const patch = findOpenMeadowPatch(engine);

      // Pick 3 seeded citizens to anchor a town with tribe + treasury + shop + market_hall + bank
      const founder = citizens[0]!;
      const merchant = citizens[1]!;
      const borrower = citizens[2]!;

      // Move all 3 clear of the build footprint first
      engine.teleportAgent(founder.id, patch.x - 4, patch.z - 4);
      engine.teleportAgent(merchant.id, patch.x - 4, patch.z - 2);
      engine.teleportAgent(borrower.id, patch.x - 4, patch.z);

      expect(
        engine.executeAction(founder.id, {
          type: 'create_tribe',
          name: '霜松商邦',
          motto: '通商互助',
        }).ok,
      ).toBe(true);
      const tribeId = founder.tribeId!;
      expect(
        engine.executeAction(founder.id, { type: 'invite_tribe', targetAgentId: merchant.id }).ok,
      ).toBe(true);
      expect(engine.executeAction(merchant.id, { type: 'accept_invite', tribeId }).ok).toBe(true);

      // Borrower (independent citizen) builds their shelter BEFORE town boundary_stone is raised
      const borrowerHouse = buildStructureSync(
        engine,
        borrower,
        'shelter',
        patch.gx + 2,
        patch.gz + 1,
        [
          { item: 'wood', qty: 12 },
          { item: 'stone', qty: 4 },
        ],
      );
      engine.teleportAgent(borrower.id, patch.x - 4, patch.z);

      buildStructureSync(engine, founder, 'boundary_stone', patch.gx, patch.gz, [
        { item: 'stone', qty: 10 },
        { item: 'iron', qty: 4 },
      ]);
      const treasury = buildStructureSync(engine, founder, 'treasury', patch.gx + 1, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 10 },
        { item: 'wood', qty: 8 },
      ]);
      const market = buildStructureSync(engine, founder, 'market_hall', patch.gx, patch.gz + 1, [
        { item: 'wood', qty: 18 },
        { item: 'stone', qty: 12 },
        { item: 'iron', qty: 6 },
      ]);
      const bank = buildStructureSync(engine, founder, 'bank', patch.gx - 1, patch.gz, [
        { item: 'stone', qty: 14 },
        { item: 'iron', qty: 8 },
        { item: 'wood', qty: 10 },
      ]);
      const shop = buildStructureSync(engine, merchant, 'shop_stall', patch.gx - 1, patch.gz + 1, [
        { item: 'wood', qty: 8 },
        { item: 'stone', qty: 2 },
      ]);

      // Seed minted liquidity & stock
      grantMintedCoins(engine, founder, 'silver_coin', 150, 'TOWN_MINT');
      grantMintedCoins(engine, merchant, 'silver_coin', 120, 'TOWN_MINT');
      grantMintedCoins(engine, borrower, 'silver_coin', 80, 'TOWN_MINT');
      addSlotToInventory(merchant.inventory, { item: 'cooked_meat', qty: 10 }, engine.state.idGen);
      addSlotToInventory(founder.inventory, { item: 'iron', qty: 10 }, engine.state.idGen);

      // 1. Shop listing + unmanned buy (collects territory tax into treasury)
      engine.teleportAgent(merchant.id, shop.x - 1, shop.z);
      expect(
        engine.executeAction(merchant.id, {
          type: 'store_item',
          structureId: shop.id,
          item: 'cooked_meat',
          qty: 6,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(merchant.id, {
          type: 'shop_set_listing',
          structureId: shop.id,
          item: 'cooked_meat',
          priceItem: 'silver_coin',
          unitPrice: 5,
          maxQty: 6,
        }).ok,
      ).toBe(true);
      engine.teleportAgent(borrower.id, shop.x + 1, shop.z);
      expect(
        engine.executeAction(borrower.id, {
          type: 'shop_buy',
          structureId: shop.id,
          item: 'cooked_meat',
          qty: 4,
        }).ok,
      ).toBe(true);

      // 2. Market order book match + claim
      engine.teleportAgent(founder.id, market.x - 1, market.z);
      engine.teleportAgent(merchant.id, market.x + 1, market.z);
      expect(
        engine.executeAction(founder.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'sell',
          item: 'iron',
          qty: 5,
          currency: 'silver_coin',
          limitPrice: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(merchant.id, {
          type: 'market_order',
          structureId: market.id,
          side: 'buy',
          item: 'iron',
          qty: 5,
          currency: 'silver_coin',
          limitPrice: 12,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(merchant.id, { type: 'market_claim', structureId: market.id }).ok,
      ).toBe(true);

      // 3. Bank deposit + partial banknote redemption
      engine.teleportAgent(merchant.id, bank.x - 1, bank.z);
      expect(
        engine.executeAction(merchant.id, {
          type: 'bank_deposit',
          structureId: bank.id,
          coinItem: 'silver_coin',
          qty: 40,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(merchant.id, {
          type: 'bank_redeem',
          structureId: bank.id,
          denomination: 'silver_coin',
          amount: 10,
        }).ok,
      ).toBe(true);

      // 4. Active loan contract secured by borrower's shelter (will default after dueDay = Day 2 -> seized on Day 3!)
      engine.teleportAgent(founder.id, borrowerHouse.x - 1, borrowerHouse.z);
      engine.teleportAgent(borrower.id, borrowerHouse.x - 1, borrowerHouse.z + 1);
      const startDay = engine.getWorldTime().day;
      expect(
        engine.executeAction(founder.id, {
          type: 'contract_create',
          counterpartyId: borrower.id,
          kind: 'loan',
          termsText: '5日仿真抵押借贷',
          principalItem: 'silver_coin',
          principalQty: 25,
          obligationItem: 'silver_coin',
          obligationQty: 35,
          dueDay: startDay + 1,
          collateral: { kind: 'structure', structureId: borrowerHouse.id },
        }).ok,
      ).toBe(true);
      const loanId = Array.from(engine.state.contracts.keys())[0]!;
      expect(
        engine.executeAction(borrower.id, { type: 'contract_sign', contractId: loanId }).ok,
      ).toBe(true);

      // Run 5 full game days (12,000 ticks), verifying monetary conservation EVERY half-day!
      const ticksPerDay = Math.round(DAY_DURATION_SECONDS / engine.state.dt);
      let sawCaravan = false;
      let foreclosed = false;

      for (let halfDay = 0; halfDay < 10; halfDay += 1) {
        engine.step(ticksPerDay / 2);

        // Keep town anchors fed inside simulation so we can test Day 2 caravan & Day 3 foreclosure
        for (const a of [founder, merchant, borrower]) {
          if (a.status === 'awake') {
            a.hunger = Math.max(a.hunger, 60);
            a.temperature = Math.max(a.temperature, 36);
          }
        }

        if (engine.state.caravans.size > 0 && !sawCaravan) {
          sawCaravan = true;
          const crv = Array.from(engine.state.caravans.values())[0]!;
          if (merchant.status === 'awake') {
            engine.teleportAgent(merchant.id, crv.x + 1, crv.z);
            engine.executeAction(merchant.id, {
              type: 'caravan_trade',
              caravanId: crv.id,
              side: 'buy',
              item: 'spiced_ration',
              qty: 1,
              currency: 'silver_coin',
            });
          }
        }

        const loan = engine.state.contracts.get(loanId)!;
        if (loan.status === 'defaulted' && !foreclosed && founder.status === 'awake') {
          const claim = engine.executeAction(founder.id, {
            type: 'contract_claim_collateral',
            contractId: loanId,
          });
          expect(claim.ok).toBe(true);
          foreclosed = true;
        }

        expect(engine.assertMonetaryConservation().ok).toBe(true);
      }

      expect(engine.getWorldTime().day).toBeGreaterThanOrEqual(5);
      expect(sawCaravan).toBe(true);
      expect(foreclosed).toBe(true);
      expect(borrowerHouse.ownerId).toBe(founder.id);
      expect(
        countMatchingItems(treasury.inventory, { item: 'silver_coin', allowBoundGenesis: true }),
      ).toBeGreaterThan(0);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });
});
