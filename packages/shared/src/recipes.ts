import {
  CARAVAN_GOLD_SILVER_ANCHOR,
  CRAFT_DURATION_SECONDS,
  CRAFT_STAMINA_COST,
  CRAFT_WORKBENCH_DURATION_SECONDS,
  SKILL_XP_COOK,
  SKILL_XP_CRAFT,
  SPICED_RATION_WARMTH_BONUS,
  SPICED_RATION_WARMTH_DURATION_SECONDS,
  type BlueprintId,
  type CurrencyCoinId,
  type ItemId,
  type SkillId,
} from './constants.js';

export type ItemCategory = 'material' | 'currency' | 'food' | 'tool' | 'weapon' | 'armor';

export interface ItemMetadata {
  id: ItemId;
  name: string;
  category: ItemCategory;
  /** Carry weight per single unit (total carry weight capped at MAX_CARRY_WEIGHT = 100). */
  weight: number;
  /** Whether identical units stack in one inventory slot (false for durable gear). */
  stackable: boolean;
  /** Whether crafted output rolls ItemQuality and stamps craftedBy. */
  supportsQuality: boolean;
  /** Maximum durability for tools, weapons, and armor. */
  maxDurability?: number;
  /** Hunger restored when eaten. */
  edibleHunger?: number;
  /** HP delta when eaten (negative for raw_meat). */
  edibleHp?: number;
  /** Temporary warmth bonus (°C) granted when eaten. */
  tempWarmthBonus?: number;
  /** Duration in seconds for temporary food warmth bonus. */
  tempWarmthDurationSec?: number;
  /** Fractional gather duration reduction for pickaxes (e.g. 0.25 = -25%). */
  gatherSpeedReduction?: number;
  /** Bonus probability of +1 extra ore when mining silver/gold veins. */
  preciousOreBonusChance?: number;
  /** Melee damage bonus for weapons. */
  attackBonus?: number;
  /** Base siege damage per swing against structures. */
  siegeDamage?: number;
  /** Fractional incoming damage reduction for armor (0..1). */
  defenseReduction?: number;
  /** Passive cold resistance (°C) for equipped armor. */
  coldResistance?: number;
  /** True for monetary items (silver_coin, gold_coin, banknote). */
  isCurrency?: boolean;
  /** True for minted physical specie coins (silver_coin, gold_coin). */
  isPhysicalCoin?: boolean;
  /** True for bank-issued promissory banknotes. */
  isBanknote?: boolean;
  /** Reference silver value anchor (1 for silver_coin, 10 for gold_coin). */
  silverAnchorValue?: number;
  /** True for rare/benchmark goods traded by the Wilderness Caravan. */
  caravanItem?: boolean;
}

export const ITEM_META: Record<ItemId, ItemMetadata> = {
  // Materials (7)
  wood: {
    id: 'wood',
    name: '建材木料',
    category: 'material',
    weight: 1.5,
    stackable: true,
    supportsQuality: false,
  },
  stone: {
    id: 'stone',
    name: '混凝土砖',
    category: 'material',
    weight: 2.0,
    stackable: true,
    supportsQuality: false,
  },
  iron: {
    id: 'iron',
    name: '合金钢材',
    category: 'material',
    weight: 2.5,
    stackable: true,
    supportsQuality: false,
    caravanItem: true,
  },
  wheat: {
    id: 'wheat',
    name: '烘焙麦粉',
    category: 'material',
    weight: 0.6,
    stackable: true,
    supportsQuality: false,
  },
  fur: {
    id: 'fur',
    name: '羊绒面料',
    category: 'material',
    weight: 1.0,
    stackable: true,
    supportsQuality: false,
  },
  silver_ore: {
    id: 'silver_ore',
    name: '白银原料',
    category: 'material',
    weight: 2.5,
    stackable: true,
    supportsQuality: false,
  },
  gold_ore: {
    id: 'gold_ore',
    name: '黄金原料',
    category: 'material',
    weight: 3.0,
    stackable: true,
    supportsQuality: false,
  },

  // Currencies (3)
  silver_coin: {
    id: 'silver_coin',
    name: '星元银币',
    category: 'currency',
    weight: 0.05,
    stackable: true,
    supportsQuality: false,
    isCurrency: true,
    isPhysicalCoin: true,
    silverAnchorValue: 1,
  },
  gold_coin: {
    id: 'gold_coin',
    name: '星元金币',
    category: 'currency',
    weight: 0.08,
    stackable: true,
    supportsQuality: false,
    isCurrency: true,
    isPhysicalCoin: true,
    silverAnchorValue: CARAVAN_GOLD_SILVER_ANCHOR,
  },
  banknote: {
    id: 'banknote',
    name: '星城银行券',
    category: 'currency',
    weight: 0.002,
    stackable: true,
    supportsQuality: false,
    isCurrency: true,
    isBanknote: true,
  },

  // Food (5)
  berry: {
    id: 'berry',
    name: '鲜果杯',
    category: 'food',
    weight: 0.4,
    stackable: true,
    supportsQuality: false,
    edibleHunger: 18,
    edibleHp: 3,
  },
  raw_meat: {
    id: 'raw_meat',
    name: '冷鲜食材',
    category: 'food',
    weight: 0.8,
    stackable: true,
    supportsQuality: false,
    edibleHunger: 16,
    edibleHp: -4,
  },
  cooked_meat: {
    id: 'cooked_meat',
    name: '炭烤牛排',
    category: 'food',
    weight: 0.7,
    stackable: true,
    supportsQuality: true,
    edibleHunger: 45,
    edibleHp: 12,
  },
  bread: {
    id: 'bread',
    name: '黄油可颂',
    category: 'food',
    weight: 0.6,
    stackable: true,
    supportsQuality: true,
    edibleHunger: 35,
    edibleHp: 8,
  },
  spiced_ration: {
    id: 'spiced_ration',
    name: '热咖能量餐',
    category: 'food',
    weight: 0.5,
    stackable: true,
    supportsQuality: false,
    edibleHunger: 65,
    edibleHp: 20,
    tempWarmthBonus: SPICED_RATION_WARMTH_BONUS,
    tempWarmthDurationSec: SPICED_RATION_WARMTH_DURATION_SECONDS,
    caravanItem: true,
  },

  // Tools (3)
  stone_pickaxe: {
    id: 'stone_pickaxe',
    name: '基础施工钳',
    category: 'tool',
    weight: 3.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 40,
    gatherSpeedReduction: 0.15,
    siegeDamage: 14,
  },
  iron_pickaxe: {
    id: 'iron_pickaxe',
    name: '电动工具箱',
    category: 'tool',
    weight: 4.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 90,
    gatherSpeedReduction: 0.25,
    preciousOreBonusChance: 0.25,
    siegeDamage: 16,
  },
  steel_pickaxe: {
    id: 'steel_pickaxe',
    name: '工业级钻机',
    category: 'tool',
    weight: 3.5,
    stackable: false,
    supportsQuality: true,
    maxDurability: 160,
    gatherSpeedReduction: 0.4,
    preciousOreBonusChance: 0.35,
    siegeDamage: 20,
    caravanItem: true,
  },

  // Weapons (4)
  wood_club: {
    id: 'wood_club',
    name: '防身警棍',
    category: 'weapon',
    weight: 3.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 40,
    attackBonus: 8,
    siegeDamage: 8,
  },
  stone_spear: {
    id: 'stone_spear',
    name: '街头防身杖',
    category: 'weapon',
    weight: 4.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 65,
    attackBonus: 14,
    siegeDamage: 10,
  },
  iron_sword: {
    id: 'iron_sword',
    name: '合金战术棍',
    category: 'weapon',
    weight: 5.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 100,
    attackBonus: 22,
    siegeDamage: 16,
  },
  tempered_blade: {
    id: 'tempered_blade',
    name: '特制防暴刃',
    category: 'weapon',
    weight: 4.5,
    stackable: false,
    supportsQuality: true,
    maxDurability: 150,
    attackBonus: 28,
    siegeDamage: 20,
    caravanItem: true,
  },

  // Armor (3)
  fur_cloak: {
    id: 'fur_cloak',
    name: '羊绒防寒大衣',
    category: 'armor',
    weight: 3.5,
    stackable: false,
    supportsQuality: true,
    maxDurability: 80,
    defenseReduction: 0.12,
    coldResistance: 18,
  },
  iron_armor: {
    id: 'iron_armor',
    name: '战术防弹背心',
    category: 'armor',
    weight: 8.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 120,
    defenseReduction: 0.35,
    coldResistance: 4,
  },
  caravan_parka: {
    id: 'caravan_parka',
    name: '极地鹅绒冲锋衣',
    category: 'armor',
    weight: 4.0,
    stackable: false,
    supportsQuality: true,
    maxDurability: 140,
    defenseReduction: 0.18,
    coldResistance: 24,
    caravanItem: true,
  },
};

export const RECIPE_IDS = [
  'cook_meat',
  'bake_bread',
  'craft_wood_club',
  'craft_stone_pickaxe',
  'craft_stone_spear',
  'craft_fur_cloak',
  'craft_iron_pickaxe',
  'craft_iron_sword',
  'craft_iron_armor',
  'craft_steel_pickaxe',
  'craft_caravan_parka',
  'craft_tempered_blade',
] as const;

export type RecipeId = (typeof RECIPE_IDS)[number];

export interface CraftRecipe {
  id: RecipeId;
  name: string;
  outputItem: ItemId;
  outputQty: number;
  ingredients: ReadonlyArray<{ item: ItemId; qty: number }>;
  requiresNearby?: BlueprintId;
  skill: SkillId;
  minSkillLevel: number;
  durationSec: number;
  staminaCost: number;
  xpGain: number;
}

export const CRAFT_RECIPES: readonly CraftRecipe[] = [
  {
    id: 'cook_meat',
    name: '烹制炭烤牛排',
    outputItem: 'cooked_meat',
    outputQty: 1,
    ingredients: [{ item: 'raw_meat', qty: 1 }],
    requiresNearby: 'campfire',
    skill: 'cooking',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_COOK,
  },
  {
    id: 'bake_bread',
    name: '现烤黄油可颂',
    outputItem: 'bread',
    outputQty: 1,
    ingredients: [{ item: 'wheat', qty: 2 }],
    requiresNearby: 'campfire',
    skill: 'cooking',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_COOK,
  },
  {
    id: 'craft_wood_club',
    name: '组装防身警棍',
    outputItem: 'wood_club',
    outputQty: 1,
    ingredients: [{ item: 'wood', qty: 4 }],
    skill: 'smithing',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_stone_pickaxe',
    name: '组装基础施工钳',
    outputItem: 'stone_pickaxe',
    outputQty: 1,
    ingredients: [
      { item: 'wood', qty: 2 },
      { item: 'stone', qty: 3 },
    ],
    skill: 'smithing',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_stone_spear',
    name: '制作街头防身杖',
    outputItem: 'stone_spear',
    outputQty: 1,
    ingredients: [
      { item: 'wood', qty: 3 },
      { item: 'stone', qty: 3 },
    ],
    skill: 'smithing',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_fur_cloak',
    name: '裁制羊绒防寒大衣',
    outputItem: 'fur_cloak',
    outputQty: 1,
    ingredients: [
      { item: 'fur', qty: 3 },
      { item: 'wood', qty: 1 },
    ],
    skill: 'smithing',
    minSkillLevel: 1,
    durationSec: CRAFT_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_iron_pickaxe',
    name: '装配电动工具箱',
    outputItem: 'iron_pickaxe',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 3 },
      { item: 'wood', qty: 2 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 2,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_iron_sword',
    name: '精造合金战术棍',
    outputItem: 'iron_sword',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 4 },
      { item: 'wood', qty: 2 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 3,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_iron_armor',
    name: '制造战术防弹背心',
    outputItem: 'iron_armor',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 6 },
      { item: 'fur', qty: 2 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 3,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_steel_pickaxe',
    name: '制造工业级钻机',
    outputItem: 'steel_pickaxe',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 6 },
      { item: 'stone', qty: 2 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 6,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_caravan_parka',
    name: '裁制极地鹅绒冲锋衣',
    outputItem: 'caravan_parka',
    outputQty: 1,
    ingredients: [
      { item: 'fur', qty: 6 },
      { item: 'iron', qty: 2 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 6,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
  {
    id: 'craft_tempered_blade',
    name: '精工锻造防暴刃',
    outputItem: 'tempered_blade',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 8 },
      { item: 'gold_ore', qty: 1 },
    ],
    requiresNearby: 'workbench',
    skill: 'smithing',
    minSkillLevel: 7,
    durationSec: CRAFT_WORKBENCH_DURATION_SECONDS,
    staminaCost: CRAFT_STAMINA_COST,
    xpGain: SKILL_XP_CRAFT,
  },
];

export const RECIPE_BY_ID: ReadonlyMap<RecipeId, CraftRecipe> = new Map(
  CRAFT_RECIPES.map((recipe) => [recipe.id, recipe]),
);

export function getRecipeById(recipeId: string): CraftRecipe | undefined {
  return RECIPE_BY_ID.get(recipeId as RecipeId);
}

export function getItemWeight(item: ItemId): number {
  return ITEM_META[item].weight;
}

export function calculateSlotsWeight(slots: ReadonlyArray<{ item: ItemId; qty: number }>): number {
  let total = 0;
  for (const slot of slots) {
    if (slot.qty > 0) {
      total += ITEM_META[slot.item].weight * slot.qty;
    }
  }
  return Math.round(total * 1000) / 1000;
}

export interface CaravanReferenceOffer {
  item: ItemId;
  side: 'buy' | 'sell';
  currency: CurrencyCoinId;
  unitPrice: number;
  defaultStock: number;
}

/** Benchmark Wilderness Caravan offers acting as monetary sink & price anchor (GAME_DESIGN.md §6.1). */
export const CARAVAN_REFERENCE_OFFERS: readonly CaravanReferenceOffer[] = [
  // Caravan sells to agents (currency sink)
  { item: 'spiced_ration', side: 'sell', currency: 'silver_coin', unitPrice: 6, defaultStock: 16 },
  { item: 'iron', side: 'sell', currency: 'silver_coin', unitPrice: 3, defaultStock: 24 },
  { item: 'steel_pickaxe', side: 'sell', currency: 'silver_coin', unitPrice: 30, defaultStock: 4 },
  { item: 'caravan_parka', side: 'sell', currency: 'silver_coin', unitPrice: 45, defaultStock: 3 },
  { item: 'caravan_parka', side: 'sell', currency: 'gold_coin', unitPrice: 5, defaultStock: 2 },
  { item: 'tempered_blade', side: 'sell', currency: 'silver_coin', unitPrice: 60, defaultStock: 2 },
  { item: 'tempered_blade', side: 'sell', currency: 'gold_coin', unitPrice: 6, defaultStock: 2 },
  // Caravan buys surplus bulk commodities at floor prices (capped by buybackBudgetSilver)
  { item: 'wood', side: 'buy', currency: 'silver_coin', unitPrice: 1, defaultStock: 60 },
  { item: 'stone', side: 'buy', currency: 'silver_coin', unitPrice: 1, defaultStock: 60 },
  { item: 'fur', side: 'buy', currency: 'silver_coin', unitPrice: 2, defaultStock: 30 },
  { item: 'wheat', side: 'buy', currency: 'silver_coin', unitPrice: 1, defaultStock: 40 },
];
