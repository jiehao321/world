import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTION_TYPES,
  AGENT_STATUSES,
  BLUEPRINT_IDS,
  BLUEPRINT_LIST,
  BLUEPRINTS,
  CAMPFIRE_WARMTH_BONUS,
  CARAVAN_REFERENCE_OFFERS,
  CONTRACT_KINDS,
  CRAFT_RECIPES,
  ERROR_CODES,
  GENESIS_BIND_ACTIVE_SECONDS,
  GENESIS_STIPEND_SILVER,
  ITEM_IDS,
  ITEM_META,
  ITEM_QUALITIES,
  MARKET_PUBLIC_DELAY_SEC,
  MAX_CARRY_WEIGHT,
  OBSERVER_DELAY_SEC,
  RECIPE_BY_ID,
  RECIPE_IDS,
  RESOURCE_KINDS,
  RESOURCE_REGEN_CONFIG,
  SHELTER_WARMTH_BONUS,
  SKILL_IDS,
  SKILL_TOTAL_LEVEL_CAP,
  TRIBE_ROLES,
  calculateSlotsWeight,
  computeExpectedCirculatingSupply,
  getBlueprintLeaveOwnership,
  isFinancialDestructibleBlueprint,
  isRestrictedVaultBlueprint,
} from '../src/index.js';

describe('shared v2 catalog: items, blueprints, recipes, resources & constants', () => {
  it('matches exact v2 enumeration counts and key balance constants', () => {
    expect(ITEM_IDS).toHaveLength(25);
    expect(BLUEPRINT_IDS).toHaveLength(16);
    expect(BLUEPRINT_LIST).toHaveLength(16);
    expect(RECIPE_IDS).toHaveLength(12);
    expect(CRAFT_RECIPES).toHaveLength(12);
    expect(RESOURCE_KINDS).toHaveLength(8);
    expect(SKILL_IDS).toHaveLength(8);
    expect(ITEM_QUALITIES).toHaveLength(4);
    expect(AGENT_STATUSES).toEqual(['awake', 'sleeping', 'dead', 'soul']);
    expect(TRIBE_ROLES).toEqual(['leader', 'elder', 'member']);
    expect(CONTRACT_KINDS).toEqual(['loan', 'collateral', 'employment_wage', 'tax_tribute']);
    expect(AGENT_ACTION_TYPES).toHaveLength(46);
    expect(Object.keys(ERROR_CODES)).toHaveLength(33);

    expect(MARKET_PUBLIC_DELAY_SEC).toBe(240);
    expect(OBSERVER_DELAY_SEC).toBe(0);
    expect(SKILL_TOTAL_LEVEL_CAP).toBe(32);
    expect(MAX_CARRY_WEIGHT).toBe(100);
    expect(CAMPFIRE_WARMTH_BONUS).toBe(24);
    expect(SHELTER_WARMTH_BONUS).toBe(28);
    expect(GENESIS_STIPEND_SILVER).toBe(15);
    expect(GENESIS_BIND_ACTIVE_SECONDS).toBe(480);
  });

  it('defines all 16 blueprints with exact costs, HP, skill gates, capacities and leave rules', () => {
    for (const id of BLUEPRINT_IDS) {
      const bp = BLUEPRINTS[id];
      expect(bp.id).toBe(id);
      expect(bp.maxHp).toBeGreaterThan(0);
      expect(bp.costs.length).toBeGreaterThan(0);
      expect(bp.dailyDecayRatio).toBe(0.02);
      expect(bp.blizzardDecayRatio).toBe(0.04);
      for (const cost of bp.costs) {
        expect(ITEM_META[cost.item]).toBeDefined();
        expect(cost.qty).toBeGreaterThan(0);
      }
    }

    expect(BLUEPRINTS.campfire.warmthBonus).toBe(24);
    expect(BLUEPRINTS.campfire.warmthRadius).toBe(6.5);
    expect(BLUEPRINTS.shelter.warmthBonus).toBe(28);
    expect(BLUEPRINTS.shelter.blocksWhenLocked).toBe(true);
    expect(BLUEPRINTS.gate.blocksWhenClosed).toBe(true);
    expect(BLUEPRINTS.storage.storageCapacity).toBe(200);
    expect(BLUEPRINTS.shop_stall.storageCapacity).toBe(120);
    expect(BLUEPRINTS.bank.storageCapacity).toBe(500);
    expect(BLUEPRINTS.treasury.storageCapacity).toBe(600);

    // Building skill gates & civic durations (GAME_DESIGN.md §5 & §7.1)
    expect(BLUEPRINTS.mint.requiredBuildingSkill).toBe(2);
    expect(BLUEPRINTS.mint.buildDurationSec).toBe(6);
    expect(BLUEPRINTS.treasury.requiredBuildingSkill).toBe(2);
    expect(BLUEPRINTS.treasury.buildDurationSec).toBe(6);
    expect(BLUEPRINTS.market_hall.requiredBuildingSkill).toBe(3);
    expect(BLUEPRINTS.market_hall.buildDurationSec).toBe(6);
    expect(BLUEPRINTS.bank.requiredBuildingSkill).toBe(3);
    expect(BLUEPRINTS.bank.buildDurationSec).toBe(6);

    // Financial destructibility, vault restriction, and tribe leave ownership
    expect(isFinancialDestructibleBlueprint('bank')).toBe(true);
    expect(isFinancialDestructibleBlueprint('treasury')).toBe(true);
    expect(isFinancialDestructibleBlueprint('market_hall')).toBe(true);
    expect(isFinancialDestructibleBlueprint('shop_stall')).toBe(true);
    expect(isFinancialDestructibleBlueprint('storage')).toBe(true);
    expect(isFinancialDestructibleBlueprint('campfire')).toBe(false);

    expect(isRestrictedVaultBlueprint('bank')).toBe(true);
    expect(isRestrictedVaultBlueprint('treasury')).toBe(true);
    expect(isRestrictedVaultBlueprint('storage')).toBe(false);

    expect(getBlueprintLeaveOwnership('shelter')).toBe('personal');
    expect(getBlueprintLeaveOwnership('shop_stall')).toBe('personal');
    expect(getBlueprintLeaveOwnership('treasury')).toBe('tribe');
    expect(getBlueprintLeaveOwnership('bank')).toBe('tribe');
    expect(getBlueprintLeaveOwnership('boundary_stone')).toBe('tribe');
  });

  it('defines all 25 items with accurate v2 weights, currency flags, armor, and tool specs', () => {
    for (const id of ITEM_IDS) {
      const meta = ITEM_META[id];
      expect(meta.id).toBe(id);
      expect(meta.weight).toBeGreaterThan(0);
    }

    expect(ITEM_META.silver_coin.weight).toBe(0.05);
    expect(ITEM_META.silver_coin.isPhysicalCoin).toBe(true);
    expect(ITEM_META.gold_coin.weight).toBe(0.08);
    expect(ITEM_META.gold_coin.silverAnchorValue).toBe(10);
    expect(ITEM_META.banknote.weight).toBe(0.002);
    expect(ITEM_META.banknote.isBanknote).toBe(true);

    expect(ITEM_META.fur_cloak.coldResistance).toBe(18);
    expect(ITEM_META.caravan_parka.coldResistance).toBe(24);
    expect(ITEM_META.iron_sword.attackBonus).toBe(22);
    expect(ITEM_META.tempered_blade.attackBonus).toBe(28);
    expect(ITEM_META.spiced_ration.tempWarmthBonus).toBe(6);
    expect(ITEM_META.spiced_ration.tempWarmthDurationSec).toBe(30);
    expect(ITEM_META.steel_pickaxe.gatherSpeedReduction).toBe(0.4);

    expect(
      calculateSlotsWeight([
        { item: 'wood', qty: 10 },
        { item: 'silver_coin', qty: 20 },
        { item: 'banknote', qty: 50 },
      ]),
    ).toBe(16.1);
  });

  it('defines all 12 recipes pointing to valid items, skills, and nearby structures', () => {
    for (const recipe of CRAFT_RECIPES) {
      expect(RECIPE_BY_ID.get(recipe.id)).toEqual(recipe);
      expect(ITEM_META[recipe.outputItem]).toBeDefined();
      expect(recipe.outputQty).toBeGreaterThan(0);
      expect(SKILL_IDS).toContain(recipe.skill);
      expect(recipe.minSkillLevel).toBeGreaterThanOrEqual(1);
      for (const ing of recipe.ingredients) {
        expect(ITEM_META[ing.item]).toBeDefined();
        expect(ing.qty).toBeGreaterThan(0);
      }
      if (recipe.requiresNearby) {
        expect(BLUEPRINTS[recipe.requiresNearby]).toBeDefined();
      }
    }

    expect(RECIPE_BY_ID.get('craft_iron_pickaxe')?.minSkillLevel).toBe(2);
    expect(RECIPE_BY_ID.get('craft_iron_sword')?.minSkillLevel).toBe(3);
    expect(RECIPE_BY_ID.get('craft_steel_pickaxe')?.minSkillLevel).toBe(6);
    expect(RECIPE_BY_ID.get('craft_caravan_parka')?.minSkillLevel).toBe(6);
    expect(RECIPE_BY_ID.get('craft_tempered_blade')?.minSkillLevel).toBe(7);
  });

  it('defines all 8 resource nodes and caravan offers referencing valid items', () => {
    expect(RESOURCE_REGEN_CONFIG.silver_vein.primaryItem).toBe('silver_ore');
    expect(RESOURCE_REGEN_CONFIG.silver_vein.baseRegenSeconds).toBe(300);
    expect(RESOURCE_REGEN_CONFIG.gold_vein.primaryItem).toBe('gold_ore');
    expect(RESOURCE_REGEN_CONFIG.gold_vein.baseRegenSeconds).toBe(600);
    expect(RESOURCE_REGEN_CONFIG.berry_bush.pausesInBlizzard).toBe(true);

    for (const offer of CARAVAN_REFERENCE_OFFERS) {
      expect(ITEM_META[offer.item]).toBeDefined();
      expect(offer.unitPrice).toBeGreaterThan(0);
    }
  });

  it('computes monetary conservation supply exact identity', () => {
    const supply = computeExpectedCirculatingSupply({
      genesisIssued: 150,
      mintedCoins: 80,
      caravanBuybackPaid: 30,
      caravanSalesReceived: 45,
      genesisBurned: 15,
      rubbleBurned: 12,
      lootExpiredBurned: 8,
    });
    expect(supply).toBe(180);
  });
});
