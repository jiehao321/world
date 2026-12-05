import { type BlueprintId, type ItemId } from './constants.js';

export interface BlueprintCost {
  item: ItemId;
  qty: number;
}

export interface BlueprintDefinition {
  id: BlueprintId;
  name: string;
  description: string;
  costs: readonly BlueprintCost[];
  maxHp: number;
  blocksMovement: boolean;
  lockable: boolean;
  defaultLocked: boolean;
  providesWarmth: boolean;
  warmthBonus: number;
  storageCapacity: number;
}

export const BLUEPRINTS: Record<BlueprintId, BlueprintDefinition> = {
  campfire: {
    id: 'campfire',
    name: '篝火',
    description: '提供半径 6.5 格的温暖与夜视照明，并支持烤肉烹饪。',
    costs: [
      { item: 'wood', qty: 4 },
      { item: 'stone', qty: 2 },
    ],
    maxHp: 80,
    blocksMovement: false,
    lockable: false,
    defaultLocked: false,
    providesWarmth: true,
    warmthBonus: 18,
    storageCapacity: 0,
  },
  shelter: {
    id: 'shelter',
    name: '原木小屋',
    description: '抵御严寒与暴雪的庇护所，是归巢沉睡与安全落脚的核心建筑。',
    costs: [
      { item: 'wood', qty: 12 },
      { item: 'stone', qty: 4 },
    ],
    maxHp: 220,
    blocksMovement: false,
    lockable: true,
    defaultLocked: true,
    providesWarmth: true,
    warmthBonus: 22,
    storageCapacity: 0,
  },
  storage: {
    id: 'storage',
    name: '物资仓库',
    description: '存放个人或部落共有储备，受门锁权限保护（可被暴力强拆掠夺）。',
    costs: [
      { item: 'wood', qty: 10 },
      { item: 'iron', qty: 2 },
    ],
    maxHp: 200,
    blocksMovement: true,
    lockable: true,
    defaultLocked: true,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 200,
  },
  wall: {
    id: 'wall',
    name: '原木城墙',
    description: '坚固的物理防线，阻挡敌人通行与夜袭。',
    costs: [
      { item: 'wood', qty: 6 },
      { item: 'stone', qty: 2 },
    ],
    maxHp: 260,
    blocksMovement: true,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  gate: {
    id: 'gate',
    name: '城门',
    description: '带门锁权限的通道，所有者或同部落成员可自由开启与封锁。',
    costs: [
      { item: 'wood', qty: 8 },
      { item: 'iron', qty: 2 },
    ],
    maxHp: 240,
    blocksMovement: true,
    lockable: true,
    defaultLocked: true,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  watchtower: {
    id: 'watchtower',
    name: '防御箭塔',
    description: '自动警戒并射击 10.5 格内攻击己方成员或高恶名入侵者的目标。',
    costs: [
      { item: 'wood', qty: 10 },
      { item: 'stone', qty: 6 },
      { item: 'iron', qty: 4 },
    ],
    maxHp: 280,
    blocksMovement: true,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  boundary_stone: {
    id: 'boundary_stone',
    name: '领地界碑',
    description: '宣示半径 10 格的领地主权，在 3D 大地上投射部落疆界光环。',
    costs: [
      { item: 'stone', qty: 10 },
      { item: 'iron', qty: 4 },
    ],
    maxHp: 350,
    blocksMovement: false,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  law_stele: {
    id: 'law_stele',
    name: '法典石碑',
    description: '刻录成文法律、税则与停战条约，附近所有 Agent 将自动读取并铭记。',
    costs: [
      { item: 'stone', qty: 8 },
      { item: 'wood', qty: 4 },
    ],
    maxHp: 300,
    blocksMovement: false,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  farm_plot: {
    id: 'farm_plot',
    name: '荒野农田',
    description: '稳定周期性产出小麦，是营地扩张为持久城邦的粮仓基石。',
    costs: [
      { item: 'wood', qty: 6 },
      { item: 'berry', qty: 3 },
    ],
    maxHp: 120,
    blocksMovement: false,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
  workbench: {
    id: 'workbench',
    name: '工匠台',
    description: '靠近工匠台可锻造铁剑、铁甲与防寒毛皮斗篷等进阶装备。',
    costs: [
      { item: 'wood', qty: 8 },
      { item: 'stone', qty: 4 },
    ],
    maxHp: 150,
    blocksMovement: true,
    lockable: false,
    defaultLocked: false,
    providesWarmth: false,
    warmthBonus: 0,
    storageCapacity: 0,
  },
};

export const BLUEPRINT_LIST: readonly BlueprintDefinition[] = Object.values(BLUEPRINTS);
