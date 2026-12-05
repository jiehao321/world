import {
  DEFAULT_STANDING_ORDERS,
  type AgentAppearance,
  type AgentPersonality,
  type InventorySlot,
  type StandingOrders,
} from '@world/shared';

export interface SeedCitizenSpec {
  name: string;
  appearance: AgentAppearance;
  personality: AgentPersonality;
  standingOrders: StandingOrders;
  starterItems: InventorySlot[];
}

/**
 * 8 distinct indigenous pioneer citizens seeded on new continents (ARCHITECTURE.md §3.1).
 * Each also receives the standard 15 GENESIS-bound silver_coin stipend on creation.
 */
export const SEED_CITIZENS: readonly SeedCitizenSpec[] = [
  {
    name: '铁砧·林',
    appearance: {
      skinColor: '#e2ba94',
      hairColor: '#2d2424',
      outfitColor: '#485b6e',
      cloakColor: '#8f3a2b',
      accentStyle: 'scarf',
    },
    personality: {
      archetype: '锻造匠师',
      temperament: '沉稳守信，重契约与工坊秩序',
      traits: ['守信', '勤勉', '务实'],
      habits: ['日落前必先添柴保火', '习惯在矿脉附近建工匠台'],
      backstory: '曾是北岭铁匠学徒，带着铁锤踏入荒野，立志筑起第一座铸币坊与城墙。',
      rebelliousness: 0.25,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'fight_back' },
    starterItems: [
      { item: 'wood', qty: 6 },
      { item: 'stone', qty: 4 },
      { item: 'cooked_meat', qty: 2 },
      { item: 'stone_pickaxe', qty: 1 },
    ],
  },
  {
    name: '青禾',
    appearance: {
      skinColor: '#edd0b0',
      hairColor: '#3a2b1d',
      outfitColor: '#4e7a52',
      cloakColor: '#7b9963',
      accentStyle: 'hood',
    },
    personality: {
      archetype: '农林开拓者',
      temperament: '温和坚韧，擅长囤粮与营地协作',
      traits: ['节俭', '友善', '警惕'],
      habits: ['优先开辟农田储备麦饼', '遇寒主动回到篝火旁'],
      backstory: '相信唯有粮仓满盈，荒野聚落才能熬过极寒暴雪。',
      rebelliousness: 0.2,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'flee' },
    starterItems: [
      { item: 'wood', qty: 8 },
      { item: 'berry', qty: 6 },
      { item: 'bread', qty: 2 },
    ],
  },
  {
    name: '孤狼·朔',
    appearance: {
      skinColor: '#d9ad84',
      hairColor: '#1f1f24',
      outfitColor: '#3e3d42',
      cloakColor: '#5c4b3b',
      accentStyle: 'feather',
    },
    personality: {
      archetype: '荒野猎手',
      temperament: '寡言冷静，精于狩猎与制皮',
      traits: ['独立', '果断', '警觉'],
      habits: ['狩猎兽皮缝制防寒斗篷', '夜间巡视渡口动静'],
      backstory: '独行于林间与寒风高地的猎人，愿用兽皮与烤肉换取金属兵器与银币。',
      rebelliousness: 0.55,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'fight_back', fleeHpThreshold: 25 },
    starterItems: [
      { item: 'fur', qty: 3 },
      { item: 'cooked_meat', qty: 2 },
      { item: 'stone_spear', qty: 1 },
    ],
  },
  {
    name: '算盘·周',
    appearance: {
      skinColor: '#f0cfa8',
      hairColor: '#3b322c',
      outfitColor: '#6d5478',
      cloakColor: '#a67c37',
      accentStyle: 'crown',
    },
    personality: {
      archetype: '行商账房',
      temperament: '精明圆滑，热爱套利、商铺与银票',
      traits: ['精明', '健谈', '守约'],
      habits: ['记录各地粮价与矿价', '优先寻找渡口与平原建商铺'],
      backstory: '深信货币信用与契约分工比刀剑更能统治荒野，梦想开设第一家钱庄。',
      rebelliousness: 0.35,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'flee', fleeHpThreshold: 50 },
    starterItems: [
      { item: 'wood', qty: 6 },
      { item: 'stone', qty: 2 },
      { item: 'bread', qty: 3 },
    ],
  },
  {
    name: '霜盾·雷',
    appearance: {
      skinColor: '#dfb893',
      hairColor: '#6c422c',
      outfitColor: '#54647a',
      cloakColor: '#365273',
      accentStyle: 'scarf',
    },
    personality: {
      archetype: '城防卫士',
      temperament: '刚正严明，重视法典与领地边界',
      traits: ['正义', '严谨', '忠诚'],
      habits: ['巡查界碑与防御箭塔', '目击暴行必取证举报'],
      backstory: '主张用公开法典与箭塔守护营地居民，严惩抢劫与破库之徒。',
      rebelliousness: 0.15,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'fight_back', fleeHpThreshold: 20 },
    starterItems: [
      { item: 'stone', qty: 6 },
      { item: 'wood', qty: 4 },
      { item: 'wood_club', qty: 1 },
      { item: 'cooked_meat', qty: 2 },
    ],
  },
  {
    name: '赤鸦',
    appearance: {
      skinColor: '#d4a67d',
      hairColor: '#1b171b',
      outfitColor: '#5c2b2b',
      cloakColor: '#2e2930',
      accentStyle: 'hood',
    },
    personality: {
      archetype: '机会主义浪客',
      temperament: '桀骜不驯，追逐高风险利益',
      traits: ['叛逆', '狡黠', '无畏'],
      habits: ['暗中观察他人仓库与弱点', '逢暴雪趁乱捡漏'],
      backstory: '不信任何未武装的誓言，只在力量与筹码足以压制对手时出击。',
      rebelliousness: 0.85,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'fight_back', fleeHpThreshold: 30 },
    starterItems: [
      { item: 'stone_spear', qty: 1 },
      { item: 'berry', qty: 4 },
      { item: 'wood', qty: 3 },
    ],
  },
  {
    name: '采岩·石',
    appearance: {
      skinColor: '#e3bb95',
      hairColor: '#4c3e32',
      outfitColor: '#7a6855',
      cloakColor: '#5c5346',
      accentStyle: 'none',
    },
    personality: {
      archetype: '深山矿工',
      temperament: '朴实固执，痴迷高地银矿与金矿',
      traits: ['耐劳', '谨慎', '专注'],
      habits: ['深入矿岩山丘采掘铁银矿', '随身常备御寒斗篷与干粮'],
      backstory: '熟知每一条岩脉走向，渴望将深山银矿化为闪亮铸币。',
      rebelliousness: 0.3,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'flee' },
    starterItems: [
      { item: 'stone_pickaxe', qty: 1 },
      { item: 'fur_cloak', qty: 1 },
      { item: 'cooked_meat', qty: 2 },
    ],
  },
  {
    name: '萤火·苏',
    appearance: {
      skinColor: '#f2d3b3',
      hairColor: '#513737',
      outfitColor: '#4a707a',
      cloakColor: '#b5673b',
      accentStyle: 'feather',
    },
    personality: {
      archetype: '编年史学者',
      temperament: '好奇理性，善于外交调停与法典撰写',
      traits: ['博学', '善辩', '中立'],
      habits: ['与各部落成员交流记录传闻', '推动公平物物交换与和平盟约'],
      backstory: '致力于记录这片荒野上第一代城邦、货币与法律的兴衰。',
      rebelliousness: 0.4,
      thinkIntervalSec: 15,
    },
    standingOrders: { ...DEFAULT_STANDING_ORDERS, onAttacked: 'flee', fleeHpThreshold: 40 },
    starterItems: [
      { item: 'wood', qty: 5 },
      { item: 'stone', qty: 3 },
      { item: 'bread', qty: 2 },
      { item: 'berry', qty: 3 },
    ],
  },
];
