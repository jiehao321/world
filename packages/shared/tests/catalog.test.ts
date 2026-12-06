import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTION_TYPES,
  AGENT_STATUSES,
  BLIZZARD_FORCED_AMBIENT_TEMP,
  BLUEPRINT_IDS,
  BLUEPRINT_LIST,
  BLUEPRINTS,
  CAMPFIRE_WARMTH_BONUS,
  CARAVAN_REFERENCE_OFFERS,
  CONTRACT_KINDS,
  CRAFT_RECIPES,
  DAY_PHASE_BOUNDARY_HOURS,
  ERROR_CODES,
  FARMING_BONUS_SKILL_LEVEL,
  GENESIS_BIND_ACTIVE_SECONDS,
  GENESIS_STIPEND_SILVER,
  ITEM_IDS,
  ITEM_META,
  ITEM_QUALITIES,
  MARKET_PUBLIC_DELAY_SEC,
  MAX_CARRY_WEIGHT,
  MINING_PRECIOUS_ORE_SKILL_LEVEL,
  OBSERVER_DELAY_SEC,
  RECIPE_BY_ID,
  RECIPE_IDS,
  RESOURCE_KINDS,
  RESOURCE_REGEN_CONFIG,
  SHELTER_WARMTH_BONUS,
  SKILL_IDS,
  SKILL_TOTAL_LEVEL_CAP,
  TRIBE_ROLES,
  WEATHER_TEMP_MODIFIER,
  WORLD_MAX_AGENTS,
  calculateSlotsWeight,
  computeBaseAmbientTemp,
  computeExpectedCirculatingSupply,
  getBlueprintLeaveOwnership,
  isFinancialDestructibleBlueprint,
  isRestrictedVaultBlueprint,
  type BlueprintId,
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
    expect(AGENT_ACTION_TYPES).toHaveLength(53);
    expect(Object.keys(ERROR_CODES)).toHaveLength(33);

    expect(MARKET_PUBLIC_DELAY_SEC).toBe(240);
    expect(OBSERVER_DELAY_SEC).toBe(0);
    expect(SKILL_TOTAL_LEVEL_CAP).toBe(32);
    expect(MAX_CARRY_WEIGHT).toBe(100);
    expect(WORLD_MAX_AGENTS).toBe(100);
    expect(CAMPFIRE_WARMTH_BONUS).toBe(24);
    expect(SHELTER_WARMTH_BONUS).toBe(28);
    expect(GENESIS_STIPEND_SILVER).toBe(15);
    expect(GENESIS_BIND_ACTIVE_SECONDS).toBe(480);
    expect(MINING_PRECIOUS_ORE_SKILL_LEVEL).toBe(3);
    expect(FARMING_BONUS_SKILL_LEVEL).toBe(4);
    expect(DAY_PHASE_BOUNDARY_HOURS).toEqual({
      dawnStart: 5.5,
      dayStart: 8.0,
      duskStart: 17.5,
      nightStart: 20.0,
    });
  });

  it('uses a single unambiguous blizzard temperature override and calibrated base ambient formula', () => {
    expect('blizzard' in WEATHER_TEMP_MODIFIER).toBe(false);
    expect(BLIZZARD_FORCED_AMBIENT_TEMP).toBe(-14);
    expect(computeBaseAmbientTemp('day', 'clear')).toBe(18);
    expect(computeBaseAmbientTemp('night', 'clear')).toBe(3);
    expect(computeBaseAmbientTemp('night', 'rain')).toBe(0);
    expect(computeBaseAmbientTemp('day', 'blizzard')).toBe(-14);
    expect(computeBaseAmbientTemp('night', 'blizzard')).toBe(-14);
  });

  it('pins exact costs, maxHp, blocking flags, lockable, capacity, and skill gates for all 16 blueprints', () => {
    const expectedSpecs: Record<
      BlueprintId,
      {
        maxHp: number;
        blocksMovement: boolean;
        blocksWhenLocked: boolean;
        blocksWhenClosed: boolean;
        lockable: boolean;
        storageCapacity: number;
        requiredBuildingSkill: number;
        buildDurationSec: number;
        costs: Array<{ item: string; qty: number }>;
      }
    > = {
      campfire: {
        maxHp: 80,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 4 },
          { item: 'stone', qty: 2 },
        ],
      },
      shelter: {
        maxHp: 220,
        blocksMovement: false,
        blocksWhenLocked: true,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 12 },
          { item: 'stone', qty: 4 },
        ],
      },
      storage: {
        maxHp: 200,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 200,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 10 },
          { item: 'iron', qty: 2 },
        ],
      },
      wall: {
        maxHp: 260,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 6 },
          { item: 'stone', qty: 2 },
        ],
      },
      gate: {
        maxHp: 240,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: true,
        lockable: true,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 8 },
          { item: 'iron', qty: 2 },
        ],
      },
      watchtower: {
        maxHp: 280,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 10 },
          { item: 'stone', qty: 6 },
          { item: 'iron', qty: 4 },
        ],
      },
      boundary_stone: {
        maxHp: 350,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'stone', qty: 10 },
          { item: 'iron', qty: 4 },
        ],
      },
      law_stele: {
        maxHp: 300,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'stone', qty: 8 },
          { item: 'wood', qty: 4 },
        ],
      },
      farm_plot: {
        maxHp: 120,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 6 },
          { item: 'berry', qty: 3 },
        ],
      },
      workbench: {
        maxHp: 150,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 8 },
          { item: 'stone', qty: 4 },
        ],
      },
      mint: {
        maxHp: 260,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 0,
        requiredBuildingSkill: 2,
        buildDurationSec: 6,
        costs: [
          { item: 'stone', qty: 10 },
          { item: 'iron', qty: 6 },
          { item: 'wood', qty: 6 },
        ],
      },
      shop_stall: {
        maxHp: 160,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 120,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 8 },
          { item: 'stone', qty: 2 },
        ],
      },
      market_hall: {
        maxHp: 360,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 3,
        buildDurationSec: 6,
        costs: [
          { item: 'wood', qty: 18 },
          { item: 'stone', qty: 12 },
          { item: 'iron', qty: 6 },
        ],
      },
      price_board: {
        maxHp: 100,
        blocksMovement: false,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: false,
        storageCapacity: 0,
        requiredBuildingSkill: 1,
        buildDurationSec: 4,
        costs: [
          { item: 'wood', qty: 4 },
          { item: 'stone', qty: 2 },
        ],
      },
      bank: {
        maxHp: 380,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 500,
        requiredBuildingSkill: 3,
        buildDurationSec: 6,
        costs: [
          { item: 'stone', qty: 14 },
          { item: 'iron', qty: 8 },
          { item: 'wood', qty: 10 },
        ],
      },
      treasury: {
        maxHp: 420,
        blocksMovement: true,
        blocksWhenLocked: false,
        blocksWhenClosed: false,
        lockable: true,
        storageCapacity: 600,
        requiredBuildingSkill: 2,
        buildDurationSec: 6,
        costs: [
          { item: 'stone', qty: 14 },
          { item: 'iron', qty: 10 },
          { item: 'wood', qty: 8 },
        ],
      },
    };

    for (const id of BLUEPRINT_IDS) {
      const bp = BLUEPRINTS[id];
      const spec = expectedSpecs[id];
      expect(bp.id).toBe(id);
      expect(bp.maxHp).toBe(spec.maxHp);
      expect(bp.blocksMovement).toBe(spec.blocksMovement);
      expect(bp.blocksWhenLocked).toBe(spec.blocksWhenLocked);
      expect(bp.blocksWhenClosed).toBe(spec.blocksWhenClosed);
      expect(bp.lockable).toBe(spec.lockable);
      expect(bp.storageCapacity).toBe(spec.storageCapacity);
      expect(bp.requiredBuildingSkill).toBe(spec.requiredBuildingSkill);
      expect(bp.buildDurationSec).toBe(spec.buildDurationSec);
      expect(bp.costs).toEqual(spec.costs);
      expect(bp.dailyDecayRatio).toBe(0.02);
      expect(bp.blizzardDecayRatio).toBe(0.04);
    }

    expect(BLUEPRINTS.campfire.warmthBonus).toBe(24);
    expect(BLUEPRINTS.campfire.warmthRadius).toBe(6.5);
    expect(BLUEPRINTS.shelter.warmthBonus).toBe(28);
    expect(BLUEPRINTS.shelter.warmthRadius).toBe(3.2);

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

  it('defines all 25 items with accurate v2 weights, currency flags, food, armor, and tool specs', () => {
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

    expect(ITEM_META.berry.edibleHunger).toBe(18);
    expect(ITEM_META.berry.edibleHp).toBe(3);
    expect(ITEM_META.raw_meat.edibleHunger).toBe(16);
    expect(ITEM_META.raw_meat.edibleHp).toBe(-4);
    expect(ITEM_META.cooked_meat.edibleHunger).toBe(45);
    expect(ITEM_META.cooked_meat.edibleHp).toBe(12);
    expect(ITEM_META.bread.edibleHunger).toBe(35);
    expect(ITEM_META.bread.edibleHp).toBe(8);
    expect(ITEM_META.spiced_ration.edibleHunger).toBe(65);
    expect(ITEM_META.spiced_ration.edibleHp).toBe(20);
    expect(ITEM_META.spiced_ration.tempWarmthBonus).toBe(6);
    expect(ITEM_META.spiced_ration.tempWarmthDurationSec).toBe(30);

    expect(ITEM_META.fur_cloak.coldResistance).toBe(18);
    expect(ITEM_META.caravan_parka.coldResistance).toBe(24);
    expect(ITEM_META.iron_sword.attackBonus).toBe(22);
    expect(ITEM_META.tempered_blade.attackBonus).toBe(28);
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
      expect(recipe.outputQty).toBe(1);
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

    expect(RECIPE_BY_ID.get('cook_meat')?.ingredients).toEqual([{ item: 'raw_meat', qty: 1 }]);
    expect(RECIPE_BY_ID.get('bake_bread')?.ingredients).toEqual([{ item: 'wheat', qty: 2 }]);
    expect(RECIPE_BY_ID.get('craft_iron_pickaxe')?.minSkillLevel).toBe(2);
    expect(RECIPE_BY_ID.get('craft_iron_sword')?.minSkillLevel).toBe(3);
    expect(RECIPE_BY_ID.get('craft_iron_armor')?.minSkillLevel).toBe(3);
    expect(RECIPE_BY_ID.get('craft_steel_pickaxe')?.minSkillLevel).toBe(6);
    expect(RECIPE_BY_ID.get('craft_caravan_parka')?.minSkillLevel).toBe(6);
    expect(RECIPE_BY_ID.get('craft_tempered_blade')?.minSkillLevel).toBe(7);
    expect(RECIPE_BY_ID.get('craft_tempered_blade')?.ingredients).toEqual([
      { item: 'iron', qty: 8 },
      { item: 'gold_ore', qty: 1 },
    ]);
  });

  it('defines all 8 resource nodes and caravan offers referencing valid items', () => {
    expect(RESOURCE_REGEN_CONFIG.silver_vein.primaryItem).toBe('silver_ore');
    expect(RESOURCE_REGEN_CONFIG.silver_vein.baseRegenSeconds).toBe(300);
    expect(RESOURCE_REGEN_CONFIG.silver_vein.spawnCountRange).toEqual([12, 16]);
    expect(RESOURCE_REGEN_CONFIG.gold_vein.primaryItem).toBe('gold_ore');
    expect(RESOURCE_REGEN_CONFIG.gold_vein.baseRegenSeconds).toBe(600);
    expect(RESOURCE_REGEN_CONFIG.gold_vein.spawnCountRange).toEqual([5, 8]);
    expect(RESOURCE_REGEN_CONFIG.berry_bush.pausesInBlizzard).toBe(true);
    expect(RESOURCE_REGEN_CONFIG.wild_game.bonusItem).toBe('fur');
    expect(RESOURCE_REGEN_CONFIG.wild_game.bonusItemChance).toBeGreaterThan(0);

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
