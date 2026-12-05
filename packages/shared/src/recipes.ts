import { type BlueprintId, type ItemId } from './constants.js';

export interface ItemMetadata {
  id: ItemId;
  name: string;
  category: 'material' | 'food' | 'weapon' | 'armor';
  edibleHunger?: number;
  edibleHp?: number;
  attackBonus?: number;
  defenseReduction?: number;
  coldResistance?: number;
}

export const ITEM_META: Record<ItemId, ItemMetadata> = {
  wood: { id: 'wood', name: '原木', category: 'material' },
  stone: { id: 'stone', name: '石料', category: 'material' },
  iron: { id: 'iron', name: '铁矿', category: 'material' },
  berry: { id: 'berry', name: '野浆果', category: 'food', edibleHunger: 18, edibleHp: 3 },
  raw_meat: { id: 'raw_meat', name: '生肉', category: 'food', edibleHunger: 16, edibleHp: -4 },
  cooked_meat: {
    id: 'cooked_meat',
    name: '烤肉',
    category: 'food',
    edibleHunger: 45,
    edibleHp: 12,
  },
  wheat: { id: 'wheat', name: '小麦', category: 'material' },
  bread: { id: 'bread', name: '麦饼', category: 'food', edibleHunger: 35, edibleHp: 8 },
  fur: { id: 'fur', name: '兽皮', category: 'material' },
  wood_club: { id: 'wood_club', name: '木棒', category: 'weapon', attackBonus: 8 },
  stone_spear: { id: 'stone_spear', name: '石矛', category: 'weapon', attackBonus: 14 },
  iron_sword: { id: 'iron_sword', name: '铁剑', category: 'weapon', attackBonus: 24 },
  fur_cloak: {
    id: 'fur_cloak',
    name: '毛皮斗篷',
    category: 'armor',
    defenseReduction: 0.12,
    coldResistance: 14,
  },
  iron_armor: {
    id: 'iron_armor',
    name: '铁甲',
    category: 'armor',
    defenseReduction: 0.35,
    coldResistance: 4,
  },
};

export interface CraftRecipe {
  id: string;
  name: string;
  outputItem: ItemId;
  outputQty: number;
  ingredients: ReadonlyArray<{ item: ItemId; qty: number }>;
  requiresNearby?: BlueprintId;
}

export const CRAFT_RECIPES: readonly CraftRecipe[] = [
  {
    id: 'cook_meat',
    name: '炭烤兽肉',
    outputItem: 'cooked_meat',
    outputQty: 1,
    ingredients: [{ item: 'raw_meat', qty: 1 }],
    requiresNearby: 'campfire',
  },
  {
    id: 'bake_bread',
    name: '烘烤麦饼',
    outputItem: 'bread',
    outputQty: 1,
    ingredients: [{ item: 'wheat', qty: 2 }],
    requiresNearby: 'campfire',
  },
  {
    id: 'craft_wood_club',
    name: '削制木棒',
    outputItem: 'wood_club',
    outputQty: 1,
    ingredients: [{ item: 'wood', qty: 4 }],
  },
  {
    id: 'craft_stone_spear',
    name: '打制石矛',
    outputItem: 'stone_spear',
    outputQty: 1,
    ingredients: [
      { item: 'wood', qty: 3 },
      { item: 'stone', qty: 3 },
    ],
  },
  {
    id: 'craft_fur_cloak',
    name: '缝制毛皮斗篷',
    outputItem: 'fur_cloak',
    outputQty: 1,
    ingredients: [
      { item: 'fur', qty: 3 },
      { item: 'wood', qty: 1 },
    ],
  },
  {
    id: 'craft_iron_sword',
    name: '锻造铁剑',
    outputItem: 'iron_sword',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 4 },
      { item: 'wood', qty: 2 },
    ],
    requiresNearby: 'workbench',
  },
  {
    id: 'craft_iron_armor',
    name: '锻造铁甲',
    outputItem: 'iron_armor',
    outputQty: 1,
    ingredients: [
      { item: 'iron', qty: 6 },
      { item: 'fur', qty: 2 },
    ],
    requiresNearby: 'workbench',
  },
];

export const RECIPE_BY_ID: ReadonlyMap<string, CraftRecipe> = new Map(
  CRAFT_RECIPES.map((recipe) => [recipe.id, recipe]),
);
