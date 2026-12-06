import {
  ATTACK_RADIUS,
  ATTACK_STAMINA_COST,
  BLUEPRINTS,
  CAMPFIRE_WARMTH_RADIUS,
  CARAVAN_GOLD_SILVER_ANCHOR,
  CITY_BUILDINGS,
  COMFORT_TEMP_THRESHOLD,
  GRID_SIZE,
  INTERACT_RADIUS,
  ITEM_META,
  SHELTER_WARMTH_RADIUS,
  SPEAK_RADIUS,
  WORLD_HALF_EXTENT,
  calculateSlotsWeight,
  canEditTribeInstitution,
  distance2D,
  findCityPoiAtWorldCoords,
  getCityBuildingById,
  gridToWorld,
  isUrbanNoBuildZone,
  isWithinSleepWindow,
  resolveCitizenCivicProfile,
  sanitizeWorldText,
  type ActionResult,
  type AgentPersonality,
  type BlueprintId,
  type InventorySlot,
  type ItemId,
  type MemoryEntry,
  type NearbyAgentView,
  type NearbyResourceView,
  type NearbyStructureView,
  type PerceptionPacket,
  type RelationshipEntry,
  type ResourceKind,
  type TradeBundleItem,
} from '@world/shared';
import { type BrainDecision } from './prompt-guard.js';

export interface HeuristicContext {
  stepCount?: number;
  lastActionResult?: ActionResult | null;
}

const FOOD_PRIORITY_COLD: readonly ItemId[] = [
  'spiced_ration',
  'cooked_meat',
  'bread',
  'berry',
  'raw_meat',
];
const FOOD_PRIORITY_NORMAL: readonly ItemId[] = [
  'cooked_meat',
  'bread',
  'spiced_ration',
  'berry',
  'raw_meat',
];

const TOOL_PRIORITY: readonly ItemId[] = ['steel_pickaxe', 'iron_pickaxe', 'stone_pickaxe'];
const WEAPON_PRIORITY: readonly ItemId[] = [
  'tempered_blade',
  'iron_sword',
  'stone_spear',
  'wood_club',
];
const ARMOR_PRIORITY_COLD: readonly ItemId[] = ['caravan_parka', 'fur_cloak', 'iron_armor'];
const ARMOR_PRIORITY_NORMAL: readonly ItemId[] = ['caravan_parka', 'iron_armor', 'fur_cloak'];

/** Conservative silver-equivalent valuations for Tier-1 trade anti-scam defense. */
const ITEM_SILVER_VALUE: Record<ItemId, number> = {
  wood: 1,
  stone: 1,
  wheat: 1,
  berry: 1,
  raw_meat: 2,
  fur: 3,
  bread: 3,
  cooked_meat: 4,
  iron: 4,
  silver_ore: 5,
  spiced_ration: 6,
  wood_club: 5,
  stone_pickaxe: 6,
  stone_spear: 7,
  fur_cloak: 12,
  iron_pickaxe: 16,
  gold_ore: 18,
  iron_sword: 22,
  iron_armor: 30,
  steel_pickaxe: 32,
  caravan_parka: 45,
  tempered_blade: 60,
  silver_coin: 1,
  gold_coin: CARAVAN_GOLD_SILVER_ANCHOR,
  banknote: 1,
};

const BUILD_FAILURE_CODES = new Set<string>([
  'BUILD_FORBIDDEN',
  'TERRITORY_BLOCKED',
  'GENESIS_COIN_BOUND',
  'INSUFFICIENT_TAX',
  'STRUCTURE_LIMIT',
]);

const ADJACENT_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

const EXPLORE_VECTORS: ReadonlyArray<readonly [number, number]> = [
  [14, 6],
  [-6, 14],
  [-14, -6],
  [6, -14],
  [12, -12],
  [-12, 12],
  [16, 0],
  [0, -16],
];

function countItem(inventory: readonly InventorySlot[], item: ItemId): number {
  let total = 0;
  for (const slot of inventory) {
    if (slot.item === item && slot.qty > 0) {
      total += slot.qty;
    }
  }
  return total;
}

function countUnboundItem(inventory: readonly InventorySlot[], item: ItemId): number {
  let total = 0;
  for (const slot of inventory) {
    if (slot.item === item && slot.qty > 0 && slot.boundUntilActiveSec === undefined) {
      total += slot.qty;
    }
  }
  return total;
}

function hasBlueprintMaterials(
  inventory: readonly InventorySlot[],
  blueprint: BlueprintId,
): boolean {
  const bp = BLUEPRINTS[blueprint];
  for (const cost of bp.costs) {
    if (countUnboundItem(inventory, cost.item) < cost.qty) {
      return false;
    }
  }
  return true;
}

function estimateTradeBundleSilverValue(
  items: readonly TradeBundleItem[],
  side: 'give' | 'want',
  nearbyStructures: readonly NearbyStructureView[],
): number {
  let total = 0;
  for (const entry of items) {
    if (entry.qty <= 0) continue;
    if (entry.item === 'banknote') {
      if (side === 'give') {
        // Reject unknown, unspecified, or insolvent bank notes offered by counterparty
        if (!entry.bankId || !entry.denomination) {
          return 0;
        }
        const issuingBank = nearbyStructures.find(
          (s) => s.blueprint === 'bank' && s.id === entry.bankId && s.insolvent !== true,
        );
        if (!issuingBank) {
          return 0;
        }
        const unit = entry.denomination === 'gold_coin' ? CARAVAN_GOLD_SILVER_ANCHOR : 1;
        total += unit * entry.qty;
      } else {
        // Conservatively price banknotes we are asked to surrender
        const unit = entry.denomination === 'silver_coin' ? 1 : CARAVAN_GOLD_SILVER_ANCHOR;
        total += unit * entry.qty;
      }
      continue;
    }
    total += ITEM_SILVER_VALUE[entry.item] * entry.qty;
  }
  return total;
}

function maxStoreQtyForStructure(
  struct: NearbyStructureView,
  item: ItemId,
  desiredQty: number,
): number {
  const cap = BLUEPRINTS[struct.blueprint].storageCapacity;
  if (cap <= 0) return 0;
  const currentWeight = calculateSlotsWeight(struct.inventory ?? []);
  const unitWeight = ITEM_META[item].weight;
  if (unitWeight <= 0) return Math.max(0, desiredQty);
  const remainingWeight = Math.max(0, cap - currentWeight);
  return Math.max(0, Math.min(desiredQty, Math.floor(remainingWeight / unitWeight)));
}

function findNearbyStructure(
  structures: readonly NearbyStructureView[],
  predicate: (s: NearbyStructureView) => boolean,
): NearbyStructureView | null {
  let best: NearbyStructureView | null = null;
  for (const s of structures) {
    if (!predicate(s)) continue;
    if (!best || s.distance < best.distance) {
      best = s;
    }
  }
  return best;
}

function isNearWarmRefuge(perception: PerceptionPacket): boolean {
  for (const s of perception.nearbyStructures) {
    if (s.blueprint === 'shelter' && s.canAccess && s.distance <= SHELTER_WARMTH_RADIUS) {
      return true;
    }
    if (s.blueprint === 'campfire' && s.lit && s.fuel > 0 && s.distance <= CAMPFIRE_WARMTH_RADIUS) {
      return true;
    }
  }
  const poi = findCityPoiAtWorldCoords(perception.self.x, perception.self.z);
  if (poi && poi.urbanWarmthBonus >= 8) {
    return true;
  }
  for (const b of CITY_BUILDINGS) {
    if (
      b.interior.warmthBonus >= 8 &&
      Math.hypot(perception.self.gx - b.doorTile.gx, perception.self.gz - b.doorTile.gz) <= 1.75
    ) {
      return true;
    }
  }
  return false;
}

function findValidBuildTile(
  perception: PerceptionPacket,
  stepCount: number,
  blueprint?: BlueprintId,
): { gx: number; gz: number } | null {
  const occupied = new Set<string>();
  occupied.add(`${perception.self.gx},${perception.self.gz}`);
  for (const s of perception.nearbyStructures) {
    occupied.add(`${s.gx},${s.gz}`);
  }
  for (const r of perception.nearbyResources) {
    occupied.add(`${r.gx},${r.gz}`);
  }

  const startIdx = Math.abs(stepCount) % ADJACENT_OFFSETS.length;
  for (let i = 0; i < ADJACENT_OFFSETS.length; i += 1) {
    const offset = ADJACENT_OFFSETS[(startIdx + i) % ADJACENT_OFFSETS.length]!;
    const gx = perception.self.gx + offset[0];
    const gz = perception.self.gz + offset[1];
    if (gx < 2 || gx > GRID_SIZE - 3 || gz < 2 || gz > GRID_SIZE - 3) continue;
    if (occupied.has(`${gx},${gz}`)) continue;
    if (isUrbanNoBuildZone(gx, gz, blueprint)) continue;
    const pos = gridToWorld(gx, gz);
    if (distance2D(perception.self.x, perception.self.z, pos.x, pos.z) <= INTERACT_RADIUS - 0.1) {
      return { gx, gz };
    }
  }
  return null;
}

function clampWorldCoord(v: number): number {
  return Number(Math.max(-WORLD_HALF_EXTENT + 4, Math.min(WORLD_HALF_EXTENT - 4, v)).toFixed(2));
}

function computeFleePoint(
  selfX: number,
  selfZ: number,
  threatX: number,
  threatZ: number,
): { x: number; z: number } {
  const dx = selfX - threatX;
  const dz = selfZ - threatZ;
  const len = Math.hypot(dx, dz);
  const nx = len > 0.05 ? dx / len : 1;
  const nz = len > 0.05 ? dz / len : 0;
  return {
    x: clampWorldCoord(selfX + nx * 12),
    z: clampWorldCoord(selfZ + nz * 12),
  };
}

function pickBestFood(
  inventory: readonly InventorySlot[],
  hunger: number,
  hp: number,
  isCold: boolean,
): ItemId | null {
  const order = isCold ? FOOD_PRIORITY_COLD : FOOD_PRIORITY_NORMAL;
  for (const food of order) {
    if (food === 'raw_meat' && (hunger > 18 || hp <= 20)) continue;
    if (countItem(inventory, food) > 0) {
      return food;
    }
  }
  return null;
}

function findOwnedGear(
  inventory: readonly InventorySlot[],
  priorityList: readonly ItemId[],
): ItemId | null {
  for (const item of priorityList) {
    if (countItem(inventory, item) > 0) {
      return item;
    }
  }
  return null;
}

function getArchetypeFlags(personality: AgentPersonality): {
  isSmith: boolean;
  isFarmer: boolean;
  isHunter: boolean;
  isMerchant: boolean;
  isGuardian: boolean;
  isRogue: boolean;
  isMiner: boolean;
  isScholar: boolean;
} {
  const text = `${personality.archetype} ${personality.temperament} ${personality.traits.join(' ')}`;
  return {
    isSmith: /锻造|匠|铁匠|工坊|建筑师|规划/.test(text),
    isFarmer: /农|粮|耕|林|主厨|烘焙|轻食|餐饮/.test(text),
    isHunter: /猎|兽|狩|冷链|夜行/.test(text),
    isMerchant: /行商|账房|钱庄|套利|贸易|投行|金融|银行|商铺/.test(text),
    isGuardian: /卫|城防|法典|正义|守|治安|市政/.test(text),
    isRogue:
      /浪客|叛逆|狡黠|劫|机会|枭雄|地下|独行/.test(text) || personality.rebelliousness >= 0.78,
    isMiner: /矿|岩|银矿|金矿|贵金属|铸币/.test(text),
    isScholar: /学者|编年史|外交|博学|记者|主编/.test(text),
  };
}

function pickPreferredResource(
  perception: PerceptionPacket,
  preferredKinds: readonly ResourceKind[],
): NearbyResourceView | null {
  let best: NearbyResourceView | null = null;
  let bestScore = -Infinity;

  for (const res of perception.nearbyResources) {
    if (res.amount <= 0) continue;
    const prefIdx = preferredKinds.indexOf(res.kind);
    const kindWeight = prefIdx >= 0 ? (preferredKinds.length - prefIdx) * 4 : 1;
    const score = kindWeight - res.distance * 0.45 + Math.min(3, res.amount * 0.25);
    if (score > bestScore) {
      bestScore = score;
      best = res;
    }
  }
  return best;
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildArchetypeTribeMeta(
  name: string,
  personality: AgentPersonality,
): { name: string; motto: string } {
  const suffix = Array.from(sanitizeWorldText(name, 6)).slice(0, 2).join('') || '星城';
  const flags = getArchetypeFlags(personality);
  if (flags.isSmith) {
    return { name: `${suffix}建工集团`, motto: '精筑星城地标，以契约与品质立身。' };
  }
  if (flags.isMerchant) {
    return { name: `${suffix}投行商会`, motto: '资通星城，信用为本，互利共赢。' };
  }
  if (flags.isGuardian) {
    return { name: `${suffix}治安联盟`, motto: '公示法案，守护街区，犯境必究。' };
  }
  if (flags.isFarmer) {
    return { name: `${suffix}轻食公社`, motto: '新鲜烘焙，暖胃暖城，共渡寒潮。' };
  }
  if (flags.isScholar) {
    return { name: `${suffix}传媒智库`, motto: '记录星城风云，以法理促成共识。' };
  }
  return { name: `${suffix}星城创客社`, motto: '立足都市，互助创业。' };
}

function buildGreetingMessage(
  perception: PerceptionPacket,
  personality: AgentPersonality,
  target: NearbyAgentView,
  affinity: number,
): string {
  const flags = getArchetypeFlags(personality);
  const hour = perception.worldTime.hour;
  const civic = resolveCitizenCivicProfile(
    perception.self.name,
    perception.self.id,
    personality.archetype,
  );
  const workName = getCityBuildingById(civic.workBuildingId)?.name ?? '市中心';
  const eveName = getCityBuildingById(civic.eveningBuildingId)?.name ?? '商业街';

  if (affinity <= -35) {
    return `${target.name}，咱俩的账还没算清，在星城做事守点规矩！`;
  }
  if (perception.worldTime.weather === 'blizzard') {
    return `${target.name}，外面暴雪太冷了，快进屋吹暖气喝杯热饮！`;
  }
  if (perception.nearbyCaravans.length > 0) {
    return `${target.name}，跨境物流商车刚停靠步行街，快去看看有没有热咖能量餐和好货！`;
  }
  if (hour >= 11.8 && hour <= 14.2) {
    return `${target.name}，午休啦！一起去晨光烘焙坊或星城拉面馆拼个桌吃午饭吧？`;
  }
  if (hour >= 18.0 && hour <= 22.5) {
    return `${target.name}，忙完一天总算下班了！我准备去「${eveName}」坐坐，一块去吗？`;
  }
  if (affinity >= 20) {
    return `${target.name}，老朋友早啊！我在「${workName}」这边一切顺利，回头下班约杯咖啡！`;
  }
  if (flags.isMerchant) {
    return `${target.name}，刚在金融大厅看完盘口，今天交易所挂单很活跃，有合作随时找我！`;
  }
  if (flags.isGuardian) {
    return `${target.name}，早！警署今天治安巡防一切正常，街坊邻里有什么需要尽管开口。`;
  }
  if (flags.isSmith) {
    return `${target.name}，我正在核对新街区的建筑图纸，恒温公寓和工坊都在稳步扩建！`;
  }
  if (flags.isScholar) {
    return `${target.name}，正想找你做个简短街访呢——你对这届星城市长施政有什么看法？`;
  }
  if (flags.isRogue) {
    return `${target.name}，晚上有空来蓝调地下清吧喝一杯，城里的行业风声咱们好好聊聊。`;
  }
  if (flags.isFarmer) {
    return `${target.name}，早上好！晨光烘焙坊新出炉的黄油可颂特别香，记得趁热来尝尝呀。`;
  }
  return `${target.name}，早呀！今天在星城忙什么项目？有空常来坐坐！`;
}

/**
 * Rich personality-driven zero-token utility brain for seeded citizens, fallback mode,
 * and circuit-breaker survival (ARCHITECTURE.md §3.1 & §4.2).
 */
export function decideHeuristicAction(
  perception: PerceptionPacket,
  personality: AgentPersonality,
  _memories: readonly MemoryEntry[],
  relationships: ReadonlyMap<string, RelationshipEntry>,
  context: HeuristicContext = {},
): BrainDecision {
  const { self, worldTime } = perception;
  const stepCount = context.stepCount ?? Math.floor(perception.tick / 10);
  const flags = getArchetypeFlags(personality);

  const buildFailedRecently =
    context.lastActionResult !== undefined &&
    context.lastActionResult !== null &&
    !context.lastActionResult.ok &&
    BUILD_FAILURE_CODES.has(context.lastActionResult.code);

  if (self.status !== 'awake') {
    return { action: { type: 'idle', reason: '静候苏醒' }, thought: '当前非清醒状态，静待时机。' };
  }

  // Let active channeling task finish unless in immediate frostbite or under direct attack
  if (self.activeTask !== null && self.temperature >= 34.5 && self.inCombatSecondsLeft <= 0) {
    return {
      action: { type: 'idle', reason: '专注完成手头工作' },
      thought: `正在进行 ${self.activeTask.kind}，先稳稳做完。`,
    };
  }

  // 1. Immediate Combat Defense / Counterattack (does NOT consume pending whispers)
  if (self.inCombatSecondsLeft > 0) {
    const recentAttackerIds = new Set<string>();
    for (const ev of perception.recentEvents) {
      if (
        ev.kind === 'combat' &&
        ev.actorId !== undefined &&
        ev.actorId !== self.id &&
        (ev.targetId === undefined || ev.targetId === self.id)
      ) {
        recentAttackerIds.add(ev.actorId);
      }
    }

    const hostiles = perception.nearbyAgents
      .filter((a) => {
        if (a.status !== 'awake') return false;
        const rel = relationships.get(a.id);
        const sameTribe = self.tribeId !== null && a.tribeId === self.tribeId;
        return (
          recentAttackerIds.has(a.id) ||
          (!sameTribe && (a.aggressor || (rel !== undefined && rel.affinity <= -25)))
        );
      })
      .sort((a, b) => a.distance - b.distance);
    const threat = hostiles[0];
    if (threat) {
      const lowHp = self.hp <= Math.max(30, self.standingOrders.fleeHpThreshold);
      if (lowHp || self.standingOrders.onAttacked === 'flee') {
        const flee = computeFleePoint(self.x, self.z, threat.x, threat.z);
        return {
          action: { type: 'move_to', x: flee.x, z: flee.z },
          thought: `局势危急，先拉开与 ${threat.name} 的距离保全性命。`,
        };
      }
      if (threat.distance <= ATTACK_RADIUS && self.stamina >= ATTACK_STAMINA_COST) {
        return {
          action: { type: 'attack', targetKind: 'agent', targetId: threat.id },
          thought: `绝不退缩，正面反击袭击者 ${threat.name}！`,
        };
      }
      if (threat.distance <= 10) {
        return {
          action: { type: 'move_to', x: threat.x, z: threat.z },
          thought: `追近 ${threat.name} 准备反击。`,
        };
      }
    }
  }

  const isCold =
    self.temperature < 35.6 ||
    worldTime.weather === 'blizzard' ||
    (worldTime.ambientTemp < COMFORT_TEMP_THRESHOLD && !isNearWarmRefuge(perception));

  // 2. Hunger Survival (does NOT consume pending whispers)
  if (self.hunger < 48) {
    const food = pickBestFood(self.inventory, self.hunger, self.hp, isCold);
    if (food !== null) {
      return {
        action: { type: 'eat', item: food },
        thought: `肚子饿了（饱食 ${Math.round(self.hunger)}），先吃点 ${ITEM_META[food].name}。`,
      };
    }
    // Try buying fresh food from a nearby downtown commercial shop using unbound silver!
    const unboundSilverForFood = countUnboundItem(self.inventory, 'silver_coin');
    if (unboundSilverForFood >= 2) {
      const foodShop = findNearbyStructure(
        perception.nearbyStructures,
        (s) =>
          s.blueprint === 'shop_stall' &&
          s.ownerId !== self.id &&
          s.shopListings !== undefined &&
          s.shopListings.some(
            (l) =>
              (l.item === 'bread' || l.item === 'cooked_meat') &&
              l.priceItem === 'silver_coin' &&
              l.unitPrice <= unboundSilverForFood &&
              l.availableQty >= 1,
          ),
      );
      if (foodShop) {
        const listing = foodShop.shopListings!.find(
          (l) =>
            (l.item === 'bread' || l.item === 'cooked_meat') &&
            l.priceItem === 'silver_coin' &&
            l.unitPrice <= unboundSilverForFood &&
            l.availableQty >= 1,
        );
        if (listing) {
          if (foodShop.distance <= INTERACT_RADIUS) {
            return {
              action: {
                type: 'shop_buy',
                structureId: foodShop.id,
                item: listing.item,
                qty: 1,
              },
              thought: `在商业街商铺花 ${listing.unitPrice} 星元买份${ITEM_META[listing.item].name}垫垫肚子！`,
            };
          }
          return {
            action: { type: 'move_to', x: foodShop.x, z: foodShop.z },
            thought: '肚子饿了，去街角精品商铺买份热食。',
          };
        }
      }
    }

    const litFire = findNearbyStructure(
      perception.nearbyStructures,
      (s) => s.blueprint === 'campfire' && s.lit && s.fuel > 0,
    );
    if (litFire && self.stamina >= 8) {
      if (countUnboundItem(self.inventory, 'raw_meat') >= 1) {
        if (litFire.distance <= INTERACT_RADIUS) {
          return {
            action: { type: 'craft', recipeId: 'cook_meat' },
            thought: '趁着暖炉餐车热气足，煎一份炭烤牛排补充能量。',
          };
        }
        return {
          action: { type: 'move_to', x: litFire.x, z: litFire.z },
          thought: '去街头暖炉餐车旁烹制热食。',
        };
      }
      if (countUnboundItem(self.inventory, 'wheat') >= 2) {
        if (litFire.distance <= INTERACT_RADIUS) {
          return {
            action: { type: 'craft', recipeId: 'bake_bread' },
            thought: '用烘焙麦粉在暖炉旁烤份黄油可颂。',
          };
        }
        return {
          action: { type: 'move_to', x: litFire.x, z: litFire.z },
          thought: '去暖炉餐车旁现烤黄油可颂。',
        };
      }
    }
    const foodNode = pickPreferredResource(perception, ['berry_bush', 'wild_game']);
    if (foodNode && (foodNode.kind === 'berry_bush' || foodNode.kind === 'wild_game')) {
      if (foodNode.distance <= INTERACT_RADIUS && self.stamina >= 10) {
        return {
          action: { type: 'gather', resourceId: foodNode.id },
          thought: '储备粮告急，赶紧采集些食物。',
        };
      }
      return {
        action: { type: 'move_to', x: foodNode.x, z: foodNode.z },
        thought: '前往附近的浆果丛或猎物点觅食。',
      };
    }
  }

  // 3. Cold / Blizzard / Night Warmth Survival (does NOT consume pending whispers)
  if (isCold) {
    if (self.equippedArmor !== 'caravan_parka' && countItem(self.inventory, 'caravan_parka') > 0) {
      return {
        action: { type: 'equip', item: 'caravan_parka' },
        thought: '天寒地冻，立刻换上极地大衣御寒。',
      };
    }
    if (
      self.equippedArmor !== 'caravan_parka' &&
      self.equippedArmor !== 'fur_cloak' &&
      countItem(self.inventory, 'fur_cloak') > 0
    ) {
      return {
        action: { type: 'equip', item: 'fur_cloak' },
        thought: '披上毛皮斗篷抵御寒风。',
      };
    }
    if (
      self.equippedArmor === null &&
      countUnboundItem(self.inventory, 'fur') >= 3 &&
      countUnboundItem(self.inventory, 'wood') >= 1 &&
      self.stamina >= 8
    ) {
      return {
        action: { type: 'craft', recipeId: 'craft_fur_cloak' },
        thought: '趁现在把兽皮缝成毛皮斗篷防冻。',
      };
    }

    const unlitFire = findNearbyStructure(
      perception.nearbyStructures,
      (s) => s.blueprint === 'campfire' && !s.lit && s.fuel > 0 && s.canAccess,
    );
    if (unlitFire) {
      if (unlitFire.distance <= INTERACT_RADIUS) {
        return {
          action: { type: 'toggle_fire', structureId: unlitFire.id, lit: true },
          thought: '把熄灭的篝火重新点旺。',
        };
      }
      return {
        action: { type: 'move_to', x: unlitFire.x, z: unlitFire.z },
        thought: '去点燃那堆还有木柴的篝火。',
      };
    }

    const lowFuelFire = findNearbyStructure(
      perception.nearbyStructures,
      (s) =>
        s.blueprint === 'campfire' &&
        s.fuel <= 1 &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)),
    );
    if (lowFuelFire && countUnboundItem(self.inventory, 'wood') >= 1) {
      if (lowFuelFire.distance <= INTERACT_RADIUS) {
        return {
          action: { type: 'store_item', structureId: lowFuelFire.id, item: 'wood', qty: 1 },
          thought: '篝火快燃尽了，添一根原木续火。',
        };
      }
      return {
        action: { type: 'move_to', x: lowFuelFire.x, z: lowFuelFire.z },
        thought: '走近篝火添柴保暖。',
      };
    }

    if (!isNearWarmRefuge(perception)) {
      const refuge = findNearbyStructure(
        perception.nearbyStructures,
        (s) =>
          (s.blueprint === 'shelter' && s.canAccess) ||
          (s.blueprint === 'campfire' && s.lit && s.fuel > 0),
      );
      if (refuge) {
        return {
          action: { type: 'move_to', x: refuge.x, z: refuge.z },
          thought:
            worldTime.weather === 'blizzard'
              ? '寒潮暴雪突袭，快赶往最近的都市公寓或暖炉餐车避寒！'
              : '夜风微凉，先去街头暖炉餐车或公寓暖和一下。',
        };
      }

      // Guard against campfire spam & infinite freeze loops: never build another campfire if >=2 already exist nearby!
      const visibleCampfireCount = perception.nearbyStructures.filter(
        (s) => s.blueprint === 'campfire',
      ).length;
      if (
        !buildFailedRecently &&
        visibleCampfireCount < 2 &&
        hasBlueprintMaterials(self.inventory, 'campfire') &&
        self.stamina >= 18
      ) {
        const tile = findValidBuildTile(perception, stepCount, 'campfire');
        if (tile) {
          return {
            action: { type: 'build', blueprint: 'campfire', gx: tile.gx, gz: tile.gz },
            thought: '附近没有取暖点，在街边支起一辆暖炉餐车供暖！',
          };
        }
      }

      // If no refuge immediately visible in blizzard/cold, head into a heated Star City building (home at night, workplace by day)!
      if (!buildFailedRecently) {
        const civicWarm = resolveCitizenCivicProfile(self.name, self.id, personality.archetype);
        const warmBId = isWithinSleepWindow(
          worldTime.hour,
          civicWarm.sleepStartHour,
          civicWarm.sleepEndHour,
        )
          ? civicWarm.homeBuildingId
          : worldTime.hour >= 18
            ? civicWarm.eveningBuildingId
            : civicWarm.workBuildingId;
        const warmB = getCityBuildingById(warmBId);
        const warmTarget = warmB
          ? gridToWorld(warmB.doorTile.gx, warmB.doorTile.gz)
          : hashSeed(self.id) % 2 === 0
            ? gridToWorld(24, 41)
            : gridToWorld(24, 28);
        if (distance2D(self.x, self.z, warmTarget.x, warmTarget.z) > 1.8) {
          return {
            action: { type: 'move_to', x: warmTarget.x, z: warmTarget.z },
            thought: warmB
              ? `外面天寒风冷，快走进恒温供暖的「${warmB.name}」室内暖和一下！`
              : '天太冷了，赶紧赶回市中心恒温街区避寒！',
          };
        }
      }

      if (buildFailedRecently) {
        const vec = EXPLORE_VECTORS[(hashSeed(self.id) + stepCount) % EXPLORE_VECTORS.length]!;
        return {
          action: {
            type: 'move_to',
            x: clampWorldCoord(self.x + vec[0]),
            z: clampWorldCoord(self.z + vec[1]),
          },
          thought: '此地无法生火，赶紧转移到开阔安全地带寻暖或建火！',
        };
      }

      const needWood = countUnboundItem(self.inventory, 'wood') < 4;
      const matNode = pickPreferredResource(
        perception,
        needWood
          ? ['pine_tree', 'oak_tree', 'stone_vein']
          : ['stone_vein', 'pine_tree', 'oak_tree'],
      );
      if (matNode) {
        if (matNode.distance <= INTERACT_RADIUS && self.stamina >= 10) {
          return {
            action: { type: 'gather', resourceId: matNode.id },
            thought: '抓紧凑齐生火所需的木柴与石料。',
          };
        }
        return {
          action: { type: 'move_to', x: matNode.x, z: matNode.z },
          thought: '去采集生火用的木材和石料。',
        };
      }
    }
  }

  // 4. Owner Whispers (modulated by personality.rebelliousness; tracks handled whisper IDs losslessly)
  let handledWhisperIds: string[] | undefined;
  const pendingWhisper = perception.whispers[0];
  if (pendingWhisper) {
    handledWhisperIds = [pendingWhisper.id];
    const roll = ((hashSeed(pendingWhisper.id) + perception.tick) % 100) / 100;
    const obeys = roll >= personality.rebelliousness;
    if (!obeys) {
      return {
        action: { type: 'idle', reason: '坚持己见' },
        thought: `耳边响起一道声音「${sanitizeWorldText(pendingWhisper.text, 40)}」，但我向来凭自己判断行事，不必盲从。`,
        handledWhisperIds,
      };
    }
    const wText = pendingWhisper.text;
    if (/休眠|睡觉|休息|sleep/i.test(wText) && self.inCombatSecondsLeft <= 0) {
      return {
        action: { type: 'sleep' },
        thought: '听从心中的指引，先找个稳妥处休眠养神。',
        handledWhisperIds,
      };
    }
    if (/部落|建城|招人|tribe/i.test(wText) && self.tribeId === null) {
      const meta = buildArchetypeTribeMeta(self.name, personality);
      return {
        action: { type: 'create_tribe', name: meta.name, motto: meta.motto },
        thought: `心声提醒我早日聚众立业，今天就创立「${meta.name}」！`,
        handledWhisperIds,
      };
    }
    if (/商队|商车|交易|caravan/i.test(wText) && perception.nearbyCaravans[0]) {
      const c = perception.nearbyCaravans[0];
      return {
        action: { type: 'move_to', x: c.x, z: c.z },
        thought: '按心声提示，前往跨境物流商车看看行情。',
        handledWhisperIds,
      };
    }
    if (
      /火|暖|篝火|fire/i.test(wText) &&
      !buildFailedRecently &&
      hasBlueprintMaterials(self.inventory, 'campfire') &&
      self.stamina >= 18
    ) {
      const tile = findValidBuildTile(perception, stepCount, 'campfire');
      if (tile) {
        return {
          action: { type: 'build', blueprint: 'campfire', gx: tile.gx, gz: tile.gz },
          thought: '听从托梦提醒，先把篝火架起来。',
          handledWhisperIds,
        };
      }
    }
  }

  const withWhispers = (decision: BrainDecision): BrainDecision =>
    handledWhisperIds ? { ...decision, handledWhisperIds } : decision;

  // 5. Evidence-based Crime Reporting (lawful / non-rogue citizens)
  if (personality.rebelliousness < 0.72) {
    const unreported = perception.witnessedCrimes.find(
      (cr) => !cr.alreadyReportedBySelf && !cr.resolved && cr.perpetratorId !== self.id,
    );
    if (unreported) {
      return withWhispers({
        action: {
          type: 'report_crime',
          crimeId: unreported.id,
          reason: `亲眼目击 ${unreported.perpetratorName} 实施 ${unreported.kind}`,
        },
        thought: `亲眼目击了 ${unreported.perpetratorName} 的恶行，立即提交罪证维护公道！`,
      });
    }
  }

  // 6. Pick up nearby loot bags
  if (perception.nearbyLoot.length > 0 && self.carryWeight < 85) {
    const bag = [...perception.nearbyLoot].sort((a, b) => a.distance - b.distance)[0];
    if (bag) {
      if (bag.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: { type: 'loot_bag', lootId: bag.id },
          thought: '附近有遗落行囊，先收起物资避免白白损毁。',
        });
      }
      if (bag.distance <= 10) {
        return withWhispers({
          action: { type: 'move_to', x: bag.x, z: bag.z },
          thought: '去看看那边遗落的物资包。',
        });
      }
    }
  }

  // 7. Pending Tribe Invites
  if (
    self.tribeId === null &&
    perception.pendingTribeInvites.length > 0 &&
    personality.rebelliousness < 0.75
  ) {
    const invite = perception.pendingTribeInvites.find((inv) => {
      const rel = relationships.get(inv.inviterId);
      return !rel || rel.affinity >= -15;
    });
    if (invite) {
      return withWhispers({
        action: { type: 'accept_invite', tribeId: invite.tribeId },
        thought: `${invite.inviterName} 邀我加入「${invite.tribeName}」，在都市商会携手合作更有前景。`,
      });
    }
  }

  // 8. Incoming Tier-1 Trades (silver-equivalent valuation anti-scam defense)
  const incomingTrade = perception.pendingTrades.find((t) => t.toAgentId === self.id);
  if (incomingTrade) {
    const canPay = incomingTrade.want.every(
      (req) => countUnboundItem(self.inventory, req.item) >= req.qty,
    );
    const giveValue = estimateTradeBundleSilverValue(
      incomingTrade.give,
      'give',
      perception.nearbyStructures,
    );
    const wantValue = estimateTradeBundleSilverValue(
      incomingTrade.want,
      'want',
      perception.nearbyStructures,
    );

    if (canPay && giveValue > 0 && wantValue > 0 && giveValue >= wantValue) {
      const partner = perception.nearbyAgents.find((a) => a.id === incomingTrade.fromAgentId);
      if (partner && partner.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: { type: 'trade_accept', tradeId: incomingTrade.id },
          thought: `${incomingTrade.fromAgentName} 的报价公道合理（估值 ${giveValue} 换 ${wantValue}），成交！`,
        });
      }
      if (partner) {
        return withWhispers({
          action: { type: 'move_to', x: partner.x, z: partner.z },
          thought: `靠近 ${partner.name} 完成这笔交易。`,
        });
      }
    } else {
      return withWhispers({
        action: { type: 'cancel_trade', tradeId: incomingTrade.id },
        thought: `这笔交易明显不划算或手头不合适（估值 ${giveValue} 换 ${wantValue}），断然回绝。`,
      });
    }
  }

  // 9. Active Contracts (claim collateral on default, sign fair pending offers, or fulfill due debt)
  const pendingContract = perception.activeContracts.find(
    (c) =>
      c.status === 'pending' &&
      c.debtorId === self.id &&
      c.principalItem === 'silver_coin' &&
      (c.principalQty ?? 0) >= 2 &&
      c.obligationQty <= 6,
  );
  if (pendingContract) {
    const creditor = perception.nearbyAgents.find((a) => a.id === pendingContract.creditorId);
    if (creditor) {
      if (creditor.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: { type: 'contract_sign', contractId: pendingContract.id },
          thought: `${pendingContract.creditorName} 开出的合作契约条件公道，当场签字成交！`,
        });
      }
      return withWhispers({
        action: { type: 'move_to', x: creditor.x, z: creditor.z },
        thought: `去见 ${creditor.name} 签署合作契约。`,
      });
    }
  }

  const claimableContract = perception.activeContracts.find(
    (c) => c.status === 'defaulted' && c.creditorId === self.id && c.collateral !== null,
  );
  if (claimableContract) {
    return withWhispers({
      action: { type: 'contract_claim_collateral', contractId: claimableContract.id },
      thought: `${claimableContract.debtorName} 逾期违约，按契约没收抵押物。`,
    });
  }

  const dueContract = perception.activeContracts.find(
    (c) =>
      c.status === 'active' &&
      c.debtorId === self.id &&
      worldTime.day >= c.dueDay &&
      countUnboundItem(self.inventory, c.obligationItem) >=
        Math.max(1, c.obligationQty - c.paidQty),
  );
  if (dueContract) {
    const creditor = perception.nearbyAgents.find((a) => a.id === dueContract.creditorId);
    const remaining = Math.max(1, dueContract.obligationQty - dueContract.paidQty);
    if (creditor) {
      if (creditor.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: { type: 'contract_fulfill', contractId: dueContract.id, payQty: remaining },
          thought: `契约到期，按约向 ${creditor.name} 履约结清。`,
        });
      }
      return withWhispers({
        action: { type: 'move_to', x: creditor.x, z: creditor.z },
        thought: `去找债权人 ${creditor.name} 履行契约。`,
      });
    }
  }

  // 10. Wilderness Caravan Trading
  const caravan = perception.nearbyCaravans[0];
  if (caravan) {
    const totalFood =
      countItem(self.inventory, 'cooked_meat') +
      countItem(self.inventory, 'bread') +
      countItem(self.inventory, 'spiced_ration') +
      countItem(self.inventory, 'berry');
    const silverTotal = countItem(self.inventory, 'silver_coin');
    const rationOffer = caravan.offers.find(
      (o) => o.side === 'sell' && o.item === 'spiced_ration' && o.stockRemaining > 0,
    );
    const surplusWood = countUnboundItem(self.inventory, 'wood');
    const woodBuyOffer = caravan.offers.find(
      (o) => o.side === 'buy' && o.item === 'wood' && o.stockRemaining > 0,
    );

    const wantsToBuyRation = rationOffer && totalFood < 2 && silverTotal >= rationOffer.unitPrice;
    const wantsToSellWood =
      woodBuyOffer &&
      surplusWood >= 14 &&
      caravan.buybackBudgetSilver >= woodBuyOffer.unitPrice * 4;

    if (wantsToBuyRation || wantsToSellWood) {
      if (caravan.distance <= INTERACT_RADIUS) {
        if (wantsToBuyRation && rationOffer) {
          return withWhispers({
            action: {
              type: 'caravan_trade',
              caravanId: caravan.id,
              side: 'buy',
              item: 'spiced_ration',
              qty: 1,
              currency: rationOffer.currency,
            },
            thought: '向跨境物流商车买份热咖能量餐，既饱腹又抗寒。',
          });
        }
        if (wantsToSellWood && woodBuyOffer) {
          const sellQty = Math.min(4, woodBuyOffer.stockRemaining, surplusWood - 8);
          if (sellQty > 0) {
            return withWhispers({
              action: {
                type: 'caravan_trade',
                caravanId: caravan.id,
                side: 'sell',
                item: 'wood',
                qty: sellQty,
                currency: 'silver_coin',
              },
              thought: '把富余的建材木料卖给物流商车换取星元银币。',
            });
          }
        }
      } else if (caravan.distance <= 12) {
        return withWhispers({
          action: { type: 'move_to', x: caravan.x, z: caravan.z },
          thought: '物流商车难得进城特卖，过去看看商机。',
        });
      }
    }
  }

  // 11. Stamina Recovery
  if (self.stamina < 18) {
    return withWhispers({
      action: { type: 'idle', reason: '休整回气' },
      thought: '体力有些透支，原地歇息片刻恢复体力。',
    });
  }

  // 12. Equip Existing Gear First, Then Craft / Mint / Harvest / Repair (using unbound materials!)
  if (self.equippedTool === null) {
    const ownedTool = findOwnedGear(self.inventory, TOOL_PRIORITY);
    if (ownedTool !== null) {
      return withWhispers({
        action: { type: 'equip', item: ownedTool },
        thought: `背包里已有${ITEM_META[ownedTool].name}，直接装备上。`,
      });
    }
  }
  if (self.equippedWeapon === null) {
    const ownedWeapon = findOwnedGear(self.inventory, WEAPON_PRIORITY);
    if (ownedWeapon !== null) {
      return withWhispers({
        action: { type: 'equip', item: ownedWeapon },
        thought: `先握紧随身携带的${ITEM_META[ownedWeapon].name}防身。`,
      });
    }
  }
  if (self.equippedArmor === null) {
    const ownedArmor = findOwnedGear(
      self.inventory,
      isCold ? ARMOR_PRIORITY_COLD : ARMOR_PRIORITY_NORMAL,
    );
    if (ownedArmor !== null) {
      return withWhispers({
        action: { type: 'equip', item: ownedArmor },
        thought: `穿戴好随身的${ITEM_META[ownedArmor].name}。`,
      });
    }
  }

  const nearbyWorkbench = findNearbyStructure(
    perception.nearbyStructures,
    (s) => s.blueprint === 'workbench',
  );
  if (
    self.equippedTool === null &&
    countUnboundItem(self.inventory, 'wood') >= 2 &&
    countUnboundItem(self.inventory, 'stone') >= 3
  ) {
    return withWhispers({
      action: { type: 'craft', recipeId: 'craft_stone_pickaxe' },
      thought: '组装一把工程勘采镐，城郊采石效率会高不少。',
    });
  }
  if (
    self.equippedWeapon === null &&
    countUnboundItem(self.inventory, 'wood') >= 3 &&
    countUnboundItem(self.inventory, 'stone') >= 3
  ) {
    return withWhispers({
      action: { type: 'craft', recipeId: 'craft_stone_spear' },
      thought: '备好随身安防长杆，夜间出行更有安全感。',
    });
  }
  if (
    self.equippedWeapon === null &&
    countUnboundItem(self.inventory, 'wood') >= 4 &&
    countUnboundItem(self.inventory, 'stone') < 3
  ) {
    return withWhispers({
      action: { type: 'craft', recipeId: 'craft_wood_club' },
      thought: '先做一根防身短棍备着。',
    });
  }
  if (
    self.equippedArmor === null &&
    countUnboundItem(self.inventory, 'fur') >= 3 &&
    countUnboundItem(self.inventory, 'wood') >= 1
  ) {
    return withWhispers({
      action: { type: 'craft', recipeId: 'craft_fur_cloak' },
      thought: '面料齐备，裁剪一件保暖羊绒大衣抵御夜寒。',
    });
  }
  if (nearbyWorkbench && nearbyWorkbench.distance <= INTERACT_RADIUS) {
    if (
      self.skills.smithing.level >= 2 &&
      self.equippedTool !== 'iron_pickaxe' &&
      self.equippedTool !== 'steel_pickaxe' &&
      countItem(self.inventory, 'iron_pickaxe') === 0 &&
      countUnboundItem(self.inventory, 'iron') >= 3 &&
      countUnboundItem(self.inventory, 'wood') >= 2
    ) {
      return withWhispers({
        action: { type: 'craft', recipeId: 'craft_iron_pickaxe' },
        thought: '在创客工坊锻造一把合金勘探镐，提升金银原矿开采效率。',
      });
    }
    if (
      self.skills.smithing.level >= 3 &&
      self.equippedWeapon !== 'iron_sword' &&
      self.equippedWeapon !== 'tempered_blade' &&
      countItem(self.inventory, 'iron_sword') === 0 &&
      countUnboundItem(self.inventory, 'iron') >= 4 &&
      countUnboundItem(self.inventory, 'wood') >= 2
    ) {
      return withWhispers({
        action: { type: 'craft', recipeId: 'craft_iron_sword' },
        thought: '在创客工坊打造一件精钢安防佩剑！',
      });
    }
  }

  // Mint silver/gold ore if near accessible mint
  const nearbyMint = findNearbyStructure(
    perception.nearbyStructures,
    (s) => s.blueprint === 'mint' && s.canAccess,
  );
  if (
    nearbyMint &&
    (countUnboundItem(self.inventory, 'silver_ore') >= 1 ||
      countUnboundItem(self.inventory, 'gold_ore') >= 1)
  ) {
    const oreItem = countUnboundItem(self.inventory, 'gold_ore') >= 1 ? 'gold_ore' : 'silver_ore';
    const qty = Math.min(3, countUnboundItem(self.inventory, oreItem));
    if (nearbyMint.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: { type: 'mint_coins', structureId: nearbyMint.id, oreItem, qty },
        thought: `在铸币坊将 ${qty} 份${ITEM_META[oreItem].name}铸成带印记的实体货币。`,
      });
    }
    return withWhispers({
      action: { type: 'move_to', x: nearbyMint.x, z: nearbyMint.z },
      thought: '带着矿石前往铸币坊铸币。',
    });
  }

  // Harvest wheat from accessible farm_plot
  const readyFarm = findNearbyStructure(
    perception.nearbyStructures,
    (s) =>
      s.blueprint === 'farm_plot' &&
      s.canAccess &&
      s.inventory !== undefined &&
      countItem(s.inventory, 'wheat') >= 2,
  );
  if (readyFarm && self.carryWeight < 85) {
    const wheatAvail = countItem(readyFarm.inventory ?? [], 'wheat');
    if (readyFarm.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: {
          type: 'take_item',
          structureId: readyFarm.id,
          item: 'wheat',
          qty: Math.min(4, wheatAvail),
        },
        thought: '农田里的小麦成熟了，收进背包准备烤麦饼。',
      });
    }
    return withWhispers({
      action: { type: 'move_to', x: readyFarm.x, z: readyFarm.z },
      thought: '去农田收割成熟的小麦。',
    });
  }

  // Repair damaged own/tribe structure (requires unbound repair material)
  const damagedStruct = findNearbyStructure(
    perception.nearbyStructures,
    (s) =>
      (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)) &&
      s.hp < s.maxHp * 0.7 &&
      countUnboundItem(self.inventory, 'wood') >= 2,
  );
  if (damagedStruct && damagedStruct.distance <= INTERACT_RADIUS) {
    return withWhispers({
      action: { type: 'repair', targetKind: 'structure', targetId: damagedStruct.id },
      thought: `${BLUEPRINTS[damagedStruct.blueprint].name}有些损毁，顺手修缮一下。`,
    });
  }

  // 13. Civilization Building, Shops, Markets, Tribes & Laws
  if (!buildFailedRecently && self.stamina >= 22) {
    const hasAnyNearbyCampfire = perception.nearbyStructures.some(
      (s) => s.blueprint === 'campfire' && s.distance <= 22,
    );
    const hasOwnShelter = perception.nearbyStructures.some(
      (s) =>
        s.blueprint === 'shelter' &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)) &&
        s.distance <= 16,
    );
    const hasWorkbench = perception.nearbyStructures.some(
      (s) => s.blueprint === 'workbench' && s.distance <= 16,
    );
    const hasFarm = perception.nearbyStructures.some(
      (s) =>
        s.blueprint === 'farm_plot' &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)) &&
        s.distance <= 16,
    );
    const hasShop = perception.nearbyStructures.some(
      (s) => s.blueprint === 'shop_stall' && s.ownerId === self.id,
    );
    const hasStorage = perception.nearbyStructures.some(
      (s) =>
        s.blueprint === 'storage' &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)),
    );
    const hasLawStele = perception.nearbyStructures.some(
      (s) =>
        s.blueprint === 'law_stele' &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)),
    );
    const hasBoundary = perception.nearbyStructures.some(
      (s) =>
        s.blueprint === 'boundary_stone' &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)),
    );
    const hasMarket = perception.nearbyStructures.some((s) => s.blueprint === 'market_hall');
    const hasPriceBoard = perception.nearbyStructures.some((s) => s.blueprint === 'price_board');
    const hasBank = perception.nearbyStructures.some((s) => s.blueprint === 'bank');
    const hasMint = perception.nearbyStructures.some((s) => s.blueprint === 'mint');

    let desiredBlueprint: BlueprintId | null = null;
    if (!hasAnyNearbyCampfire && hasBlueprintMaterials(self.inventory, 'campfire')) {
      desiredBlueprint = 'campfire';
    } else if (!hasOwnShelter && hasBlueprintMaterials(self.inventory, 'shelter')) {
      desiredBlueprint = 'shelter';
    } else if (flags.isFarmer && !hasFarm && hasBlueprintMaterials(self.inventory, 'farm_plot')) {
      desiredBlueprint = 'farm_plot';
    } else if (
      (flags.isSmith || !hasWorkbench) &&
      !hasWorkbench &&
      hasBlueprintMaterials(self.inventory, 'workbench')
    ) {
      desiredBlueprint = 'workbench';
    } else if (
      flags.isMerchant &&
      !hasShop &&
      hasBlueprintMaterials(self.inventory, 'shop_stall')
    ) {
      desiredBlueprint = 'shop_stall';
    } else if (
      self.carryWeight > 58 &&
      !hasStorage &&
      hasBlueprintMaterials(self.inventory, 'storage')
    ) {
      desiredBlueprint = 'storage';
    } else if (
      (flags.isGuardian || flags.isScholar) &&
      !hasLawStele &&
      hasBlueprintMaterials(self.inventory, 'law_stele')
    ) {
      desiredBlueprint = 'law_stele';
    } else if (
      (flags.isGuardian || self.tribeRole === 'leader') &&
      !hasBoundary &&
      hasBlueprintMaterials(self.inventory, 'boundary_stone')
    ) {
      desiredBlueprint = 'boundary_stone';
    } else if (
      flags.isSmith &&
      !hasMint &&
      self.skills.building.level >= BLUEPRINTS.mint.requiredBuildingSkill &&
      hasBlueprintMaterials(self.inventory, 'mint')
    ) {
      desiredBlueprint = 'mint';
    } else if (
      flags.isMerchant &&
      !hasMarket &&
      self.skills.building.level >= BLUEPRINTS.market_hall.requiredBuildingSkill &&
      hasBlueprintMaterials(self.inventory, 'market_hall')
    ) {
      desiredBlueprint = 'market_hall';
    } else if (
      hasMarket &&
      !hasPriceBoard &&
      hasBlueprintMaterials(self.inventory, 'price_board')
    ) {
      desiredBlueprint = 'price_board';
    } else if (
      flags.isMerchant &&
      !hasBank &&
      self.skills.building.level >= BLUEPRINTS.bank.requiredBuildingSkill &&
      hasBlueprintMaterials(self.inventory, 'bank')
    ) {
      desiredBlueprint = 'bank';
    }

    if (desiredBlueprint !== null) {
      const tile = findValidBuildTile(perception, stepCount, desiredBlueprint);
      if (tile) {
        return withWhispers({
          action: { type: 'build', blueprint: desiredBlueprint, gx: tile.gx, gz: tile.gz },
          thought: `材料备齐，着手建造一座${BLUEPRINTS[desiredBlueprint].name}！`,
        });
      }
    }
  }

  // Tribe founding & invitations
  if (
    self.tribeId === null &&
    !flags.isRogue &&
    (flags.isSmith || flags.isGuardian || flags.isMerchant || flags.isFarmer || flags.isScholar) &&
    stepCount >= 3 &&
    stepCount % 5 === 0
  ) {
    const meta = buildArchetypeTribeMeta(self.name, personality);
    return withWhispers({
      action: { type: 'create_tribe', name: meta.name, motto: meta.motto },
      thought: `星城需要现代商会与分工协作，我来创立「${meta.name}」！`,
    });
  }

  if (self.tribeId !== null && (self.tribeRole === 'leader' || self.tribeRole === 'elder')) {
    const recruit = perception.nearbyAgents.find((a) => {
      if (a.status !== 'awake' || a.tribeId !== null || a.reputation < -15) return false;
      const rel = relationships.get(a.id);
      return !rel || rel.affinity >= -10;
    });
    if (recruit && stepCount % 6 === 1) {
      return withWhispers({
        action: { type: 'invite_tribe', targetAgentId: recruit.id },
        thought: `${recruit.name} 靠谱有眼光，邀他加入商会一起做大事业。`,
      });
    }
  }

  // Inscribe law on own/tribe law_stele ONLY when permitted by `canEditTribeInstitution` and no tribe/personal law exists yet
  const blankStele = findNearbyStructure(perception.nearbyStructures, (s) => {
    if (s.blueprint !== 'law_stele') return false;
    if (!canEditTribeInstitution(self.tribeId, self.tribeRole, s.tribeId, s.ownerId, self.id)) {
      return false;
    }
    const alreadyHasLaw =
      s.tribeId !== null
        ? perception.visibleLaws.some((l) => l.tribeId === s.tribeId)
        : perception.visibleLaws.some((l) => l.tribeId === null && l.authorName === s.ownerName);
    return !alreadyHasLaw;
  });
  if (blankStele) {
    if (blankStele.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: {
          type: 'inscribe_law',
          structureId: blankStele.id,
          title: '星城市民公约',
          text: '严禁街头暴力袭击与破坏商铺仓储；诚信经营、按期履约的市民均受星城保护。',
        },
        thought: '在市政法案公示屏发布星城市民公约，维护街区商业秩序。',
      });
    }
    return withWhispers({
      action: { type: 'move_to', x: blankStele.x, z: blankStele.z },
      thought: '前往市政法案公示屏起草市民公约。',
    });
  }

  // Stock and list goods at own shop_stall (respecting 120 weight storageCapacity!)
  const ownShop = findNearbyStructure(
    perception.nearbyStructures,
    (s) => s.blueprint === 'shop_stall' && s.ownerId === self.id,
  );
  if (ownShop) {
    const listedWood = ownShop.shopListings?.some((l) => l.item === 'wood' && l.unitPrice > 0);
    const stockedWood = countItem(ownShop.inventory ?? [], 'wood');
    const pocketWood = countUnboundItem(self.inventory, 'wood');
    const fitWood = maxStoreQtyForStructure(ownShop, 'wood', 4);
    if (stockedWood < 4 && pocketWood >= 10 && fitWood > 0) {
      if (ownShop.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: { type: 'store_item', structureId: ownShop.id, item: 'wood', qty: fitWood },
          thought: '往商铺里补些原木货源。',
        });
      }
      return withWhispers({
        action: { type: 'move_to', x: ownShop.x, z: ownShop.z },
        thought: '回商铺补货。',
      });
    }
    if (!listedWood && stockedWood >= 2 && ownShop.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: {
          type: 'shop_set_listing',
          structureId: ownShop.id,
          item: 'wood',
          priceItem: 'silver_coin',
          unitPrice: 2,
          maxQty: 20,
        },
        thought: '在商铺挂出原木 2 银币一件的价格，开门迎客！',
      });
    }
  }

  // Active Exchange Market-Making (BUY & SELL limit orders so Star City Exchange has real live trading!)
  const nearbyMarket = findNearbyStructure(
    perception.nearbyStructures,
    (s) => s.blueprint === 'market_hall',
  );
  const unboundSilver = countUnboundItem(self.inventory, 'silver_coin');

  // Daytime downtown retail meal top-up at nearby shop_stall (uses public `availableQty`)
  const pocketMeals =
    countItem(self.inventory, 'bread') +
    countItem(self.inventory, 'cooked_meat') +
    countItem(self.inventory, 'spiced_ration');
  if (unboundSilver >= 4 && pocketMeals < 3 && self.carryWeight < 78) {
    const retailShop = findNearbyStructure(
      perception.nearbyStructures,
      (s) =>
        s.blueprint === 'shop_stall' &&
        s.ownerId !== self.id &&
        s.distance <= 24 &&
        Array.isArray(s.shopListings) &&
        s.shopListings.some(
          (l) =>
            (l.item === 'bread' || l.item === 'cooked_meat') &&
            l.priceItem === 'silver_coin' &&
            l.unitPrice <= unboundSilver &&
            l.availableQty >= 1,
        ),
    );
    if (retailShop) {
      const mealListing = retailShop.shopListings!.find(
        (l) =>
          (l.item === 'bread' || l.item === 'cooked_meat') &&
          l.priceItem === 'silver_coin' &&
          l.unitPrice <= unboundSilver &&
          l.availableQty >= 1,
      );
      if (mealListing) {
        if (retailShop.distance <= INTERACT_RADIUS) {
          return withWhispers({
            action: {
              type: 'shop_buy',
              structureId: retailShop.id,
              item: mealListing.item,
              qty: 1,
            },
            thought: `顺路在商业街商铺花 ${mealListing.unitPrice} 星元买份${ITEM_META[mealListing.item].name}备着！`,
          });
        }
        return withWhispers({
          action: { type: 'move_to', x: retailShop.x, z: retailShop.z },
          thought: '去街角精品商铺买点热食补给。',
        });
      }
    }
  }

  // Propose Fair Short-Term Urban Supply/Wage Contract to a nearby colleague (1-shot when no active contracts)!
  if (
    (flags.isMerchant || flags.isSmith || flags.isGuardian) &&
    unboundSilver >= 6 &&
    perception.activeContracts.length === 0
  ) {
    const partner = perception.nearbyAgents.find(
      (a) => a.status === 'awake' && a.distance <= 12 && a.reputation >= -10 && !a.aggressor,
    );
    if (partner) {
      if (partner.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: {
            type: 'contract_create',
            counterpartyId: partner.id,
            kind: 'employment_wage',
            termsText: `预付 3 星元银币采购 4 份建材木料，请于第 ${worldTime.day + 2} 日前交付。`,
            principalItem: 'silver_coin',
            principalQty: 3,
            obligationItem: 'wood',
            obligationQty: 4,
            dueDay: worldTime.day + 2,
          },
          thought: `向 ${partner.name} 发起一份 3 星元建材采购合约，携手做大星城生意！`,
        });
      }
      return withWhispers({
        action: { type: 'move_to', x: partner.x, z: partner.z },
        thought: `走向 ${partner.name} 商谈一份商业采购合约。`,
      });
    }
  }

  if (nearbyMarket) {
    // 1. Buyers with unbound silver place BUY limit orders for stone/wood -> matches resting sell orders!
    const needStone = countUnboundItem(self.inventory, 'stone') < 10;
    const needWood = countUnboundItem(self.inventory, 'wood') < 14;
    if (
      unboundSilver >= 6 &&
      self.carryWeight < 78 &&
      (needStone || needWood) &&
      (flags.isMerchant || flags.isSmith || flags.isGuardian || flags.isScholar)
    ) {
      const buyItem: ItemId = needStone ? 'stone' : 'wood';
      if (nearbyMarket.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: {
            type: 'market_order',
            structureId: nearbyMarket.id,
            side: 'buy',
            item: buyItem,
            qty: 3,
            currency: 'silver_coin',
            limitPrice: 1,
            ttlDays: 3,
          },
          thought: `在星城交易所挂出 3 份${ITEM_META[buyItem].name}买单，趁低价补货周转！`,
        });
      }
      if (nearbyMarket.distance <= 26) {
        return withWhispers({
          action: { type: 'move_to', x: nearbyMarket.x, z: nearbyMarket.z },
          thought: '前往星城交易所大厅挂单采购建材。',
        });
      }
    }

    // 2. Suppliers with surplus wood/stone place SELL limit orders!
    const surplusWood = countUnboundItem(self.inventory, 'wood');
    const surplusStone = countUnboundItem(self.inventory, 'stone');
    if (surplusWood >= 12 || surplusStone >= 12) {
      const sellItem: ItemId = surplusWood >= surplusStone ? 'wood' : 'stone';
      if (nearbyMarket.distance <= INTERACT_RADIUS) {
        return withWhispers({
          action: {
            type: 'market_order',
            structureId: nearbyMarket.id,
            side: 'sell',
            item: sellItem,
            qty: 4,
            currency: 'silver_coin',
            limitPrice: 1,
            ttlDays: 3,
          },
          thought: `在星城交易所挂出 4 份${ITEM_META[sellItem].name}卖单变现！`,
        });
      }
      if (nearbyMarket.distance <= 20) {
        return withWhispers({
          action: { type: 'move_to', x: nearbyMarket.x, z: nearbyMarket.z },
          thought: '带着富余建材去星城交易所挂牌出售。',
        });
      }
    }
  }

  // Commercial Bank Deposits (state-driven: deposit 3 unbound silver once when holding >= 10 silver & < 2 banknotes!)
  const nearbySolventBank = findNearbyStructure(
    perception.nearbyStructures,
    (s) => s.blueprint === 'bank' && s.insolvent !== true,
  );
  if (nearbySolventBank && unboundSilver >= 10 && countItem(self.inventory, 'banknote') < 2) {
    if (nearbySolventBank.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: {
          type: 'bank_deposit',
          structureId: nearbySolventBank.id,
          coinItem: 'silver_coin',
          qty: 3,
        },
        thought: '将闲置星元银币存入星城商业银行，换取轻便的星城银行券。',
      });
    }
    if (nearbySolventBank.distance <= 24) {
      return withWhispers({
        action: { type: 'move_to', x: nearbySolventBank.x, z: nearbySolventBank.z },
        thought: '前往星城商业银行办理存款换券业务。',
      });
    }
  }

  // Injured citizen visits Star City Hospital (43, 24) to heal!
  if (self.hp < 72 && self.inCombatSecondsLeft <= 0 && !isCold) {
    const hospPos = gridToWorld(43, 24);
    if (distance2D(self.x, self.z, hospPos.x, hospPos.z) > 6) {
      return withWhispers({
        action: { type: 'move_to', x: hospPos.x, z: hospPos.z },
        thought: '身体有些受伤，去星城医院休整治疗。',
      });
    }
  }

  // Offload excess materials into accessible storage when heavy (respecting 200 weight storageCapacity!)
  if (self.carryWeight > 72) {
    const excessWood = countUnboundItem(self.inventory, 'wood');
    const excessStone = countUnboundItem(self.inventory, 'stone');
    if (excessWood >= 8 || excessStone >= 8) {
      const storeItem: ItemId = excessWood >= excessStone ? 'wood' : 'stone';
      const desiredQty = Math.min(6, storeItem === 'wood' ? excessWood - 4 : excessStone - 4);
      const storage = findNearbyStructure(
        perception.nearbyStructures,
        (s) =>
          s.blueprint === 'storage' &&
          s.canAccess &&
          maxStoreQtyForStructure(s, storeItem, desiredQty) > 0,
      );
      if (storage) {
        const fitQty = maxStoreQtyForStructure(storage, storeItem, desiredQty);
        if (fitQty > 0) {
          if (storage.distance <= INTERACT_RADIUS) {
            return withWhispers({
              action: { type: 'store_item', structureId: storage.id, item: storeItem, qty: fitQty },
              thought: '背包太沉了，把多余建材存进仓库。',
            });
          }
          return withWhispers({
            action: { type: 'move_to', x: storage.x, z: storage.z },
            thought: '去仓库存放多余的物资减负。',
          });
        }
      }
    }
  }

  // 14. Grudge / Opportunistic Raider & Natural Social Speech
  const nearbyAwake = perception.nearbyAgents
    .filter((a) => a.status === 'awake')
    .sort((a, b) => a.distance - b.distance);
  const nearestCitizen = nearbyAwake[0];
  if (nearestCitizen) {
    const rel = relationships.get(nearestCitizen.id);
    const affinity = rel?.affinity ?? 0;

    if (
      (affinity <= -45 || (flags.isRogue && worldTime.day >= 2 && nearestCitizen.hpRatio < 0.55)) &&
      self.equippedWeapon !== null &&
      self.hp > 65 &&
      (self.tribeId === null || nearestCitizen.tribeId !== self.tribeId)
    ) {
      if (nearestCitizen.distance <= ATTACK_RADIUS && self.stamina >= ATTACK_STAMINA_COST) {
        return withWhispers({
          action: { type: 'attack', targetKind: 'agent', targetId: nearestCitizen.id },
          thought:
            affinity <= -45
              ? `狭路相逢，找 ${nearestCitizen.name} 清算旧怨！`
              : `看准机会，趁 ${nearestCitizen.name} 虚弱出手压制！`,
        });
      }
    }

    const speakRoll = (hashSeed(self.id) + stepCount) % 3;
    if (nearestCitizen.distance <= SPEAK_RADIUS && speakRoll === 0) {
      const msg = buildGreetingMessage(perception, personality, nearestCitizen, affinity);
      return withWhispers({
        action: { type: 'speak', targetAgentId: nearestCitizen.id, message: msg },
        thought: `遇到 ${nearestCitizen.name}，热情打个招呼聊聊星城生活与工作近况。`,
      });
    }
  }

  // 14b. Real Human 24-Hour Metropolitan Circadian Life (Home Sleep -> Commute -> Indoor Work -> Café Lunch -> Errands -> Nightlife)!
  const civic = resolveCitizenCivicProfile(self.name, self.id, personality.archetype);
  const hour = worldTime.hour;

  // A. Nighttime Home Residence Return & Warm Indoor Sleep!
  if (isWithinSleepWindow(hour, civic.sleepStartHour, civic.sleepEndHour) && self.hunger >= 35) {
    const homeB = getCityBuildingById(civic.homeBuildingId);
    if (homeB) {
      const homeWp = gridToWorld(homeB.doorTile.gx, homeB.doorTile.gz);
      if (distance2D(self.x, self.z, homeWp.x, homeWp.z) > 1.6) {
        return withWhispers({
          action: { type: 'move_to', x: homeWp.x, z: homeWp.z },
          thought: `夜深下班了，沿着街灯返回住所「${homeB.name}」休息。`,
        });
      }
      return withWhispers({
        action: { type: 'idle', reason: `在${homeB.name}居家安睡` },
        thought: `回到温馨的「${homeB.name}」室内，盖好被子安心睡眠养精蓄锐。`,
      });
    }
  }

  // B. Daytime & Evening Real Human Urban Venue Schedule!
  const selfDistToCenter = Math.hypot(self.gx - 31.5, self.gz - 31.5);
  const carryingEnoughToReturn =
    selfDistToCenter > 17 &&
    (self.carryWeight >= 30 ||
      countUnboundItem(self.inventory, 'wood') >= 7 ||
      countUnboundItem(self.inventory, 'stone') >= 6);

  // Reserve a focused afternoon procurement slot (14:30 - 17:15 on 1/3 of steps when light on materials)
  // so citizens keep harvesting wood/stone/ore for real Exchange orders, Shops, and Minting!
  const inAfternoonSupplySlot =
    hour >= 14.3 &&
    hour < 17.3 &&
    !carryingEnoughToReturn &&
    self.carryWeight < 46 &&
    (hashSeed(self.id) + stepCount) % 3 === 0;

  if (!isCold && self.hunger >= 48 && !inAfternoonSupplySlot) {
    let destBuildingId: string | null = null;
    let arriveActionLabel = '';
    let commuteThought = '';
    let indoorThought = '';

    if (carryingEnoughToReturn) {
      destBuildingId = flags.isFarmer || flags.isRogue ? 'mp_bakery' : 'mp_corp_wide';
      const bName = getCityBuildingById(destBuildingId)?.name ?? '市中心';
      arriveActionLabel = `在${bName}交割物资`;
      commuteThought = `物资采购完毕，返回「${bName}」上架与交易。`;
      indoorThought = `在「${bName}」大厅整理刚运回的城市物资。`;
    } else if (hour >= 6.0 && hour < 7.6) {
      destBuildingId = civic.lunchBuildingId;
      const bName = getCityBuildingById(destBuildingId)?.name ?? '街角咖啡屋';
      arriveActionLabel = `在${bName}吃早餐喝早咖`;
      commuteThought = `清晨起床精神抖擞，去「${bName}」买份现烤早餐配热咖啡。`;
      indoorThought = `坐在「${bName}」窗边享用热腾腾的早餐，浏览今日星城晨报。`;
    } else if (hour >= 7.6 && hour < 12.0) {
      destBuildingId = civic.workBuildingId;
      const bName = getCityBuildingById(destBuildingId)?.name ?? '办公楼';
      arriveActionLabel = civic.workActionLabel;
      commuteThought = `早高峰通勤前往工作单位「${bName}」开始坐班。`;
      indoorThought = `正在「${bName}」室内工位专注忙碌：${civic.workActionLabel}。`;
    } else if (hour >= 12.0 && hour < 14.2) {
      destBuildingId = civic.lunchBuildingId;
      const bName = getCityBuildingById(destBuildingId)?.name ?? '商业街餐厅';
      arriveActionLabel = `在${bName}午休聚餐`;
      commuteThought = `到午饭时间了，约同事去「${bName}」吃顿热乎午餐。`;
      indoorThought = `在「${bName}」室内餐桌旁边吃午饭边和街坊邻居聊近况。`;
    } else if (hour >= 14.2 && hour < 18.2) {
      destBuildingId =
        (hashSeed(self.id) + stepCount) % 2 === 0 ? civic.secondaryVenueId : civic.workBuildingId;
      const bName = getCityBuildingById(destBuildingId)?.name ?? '商务中心';
      arriveActionLabel =
        destBuildingId === civic.workBuildingId ? civic.workActionLabel : `在${bName}办理下午业务`;
      commuteThought = `下午前往「${bName}」对接跨街区合作与日常事务。`;
      indoorThought = `在「${bName}」室内推进下午的商业合作与专业工作。`;
    } else {
      destBuildingId = civic.eveningBuildingId;
      const bName = getCityBuildingById(destBuildingId)?.name ?? '休闲街区';
      arriveActionLabel = civic.eveningActionLabel;
      commuteThought = `下班华灯初上，前往「${bName}」享受星城夜生活放松身心。`;
      indoorThought = `在「${bName}」里惬意度过夜晚时光：${civic.eveningActionLabel}。`;
    }

    const destB = destBuildingId ? getCityBuildingById(destBuildingId) : undefined;
    if (destB) {
      const wp = gridToWorld(destB.doorTile.gx, destB.doorTile.gz);
      if (distance2D(self.x, self.z, wp.x, wp.z) > 1.6) {
        return withWhispers({
          action: { type: 'move_to', x: wp.x, z: wp.z },
          thought: commuteThought,
        });
      }
      if (hour >= 12.0 && hour < 14.2 && self.hunger < 82) {
        const lunchFood = pickBestFood(self.inventory, self.hunger, self.hp, false);
        if (lunchFood) {
          return withWhispers({
            action: { type: 'eat', item: lunchFood },
            thought: `坐在「${destB.name}」里享用美味午餐（${ITEM_META[lunchFood].name}）。`,
          });
        }
      }
      return withWhispers({
        action: { type: 'idle', reason: arriveActionLabel },
        thought: indoorThought,
      });
    }
  }

  // 15. Archetype-Driven Resource Procurement & Urban Exploration
  let preferredResources: ResourceKind[] = [
    'pine_tree',
    'oak_tree',
    'stone_vein',
    'berry_bush',
    'iron_vein',
    'wild_game',
    'silver_vein',
    'gold_vein',
  ];
  if (flags.isMiner) {
    preferredResources = [
      'silver_vein',
      'gold_vein',
      'iron_vein',
      'stone_vein',
      'pine_tree',
      'berry_bush',
    ];
  } else if (flags.isSmith) {
    preferredResources = [
      'iron_vein',
      'stone_vein',
      'pine_tree',
      'oak_tree',
      'silver_vein',
      'berry_bush',
    ];
  } else if (flags.isHunter) {
    preferredResources = [
      'wild_game',
      'pine_tree',
      'oak_tree',
      'berry_bush',
      'stone_vein',
      'iron_vein',
    ];
  } else if (flags.isFarmer) {
    preferredResources = ['berry_bush', 'oak_tree', 'pine_tree', 'stone_vein', 'wild_game'];
  }

  const targetNode = pickPreferredResource(perception, preferredResources);
  if (targetNode && self.carryWeight < 92) {
    if (targetNode.distance <= INTERACT_RADIUS) {
      return withWhispers({
        action: { type: 'gather', resourceId: targetNode.id },
        thought: `在城郊物资点采备原料 (${targetNode.kind}) 保障星城供应链。`,
      });
    }
    return withWhispers({
      action: { type: 'move_to', x: targetNode.x, z: targetNode.z },
      thought: `前往城郊物资点 (${targetNode.kind}) 采购生产原料。`,
    });
  }

  const vec = EXPLORE_VECTORS[(hashSeed(self.id) + stepCount) % EXPLORE_VECTORS.length]!;
  const destX = clampWorldCoord(self.x + vec[0]);
  const destZ = clampWorldCoord(self.z + vec[1]);
  return withWhispers({
    action: { type: 'move_to', x: destX, z: destZ },
    thought: '沿着星城林荫大道散步巡游，看看周边商铺与邻里动态。',
  });
}

/**
 * Free combat-lock self-defense brain for disconnected external agents while `inCombatSecondsLeft > 0`
 * (PROTOCOL.md §1.5 & GAME_DESIGN.md §8.2).
 * Strictly locks onto verified attackers (recent combat event actors or non-tribe aggressors)
 * and NEVER attacks or flees from innocent bystanders or tribe allies.
 */
export function decideEmergencyDefenseAction(
  perception: PerceptionPacket,
  _personality: AgentPersonality,
): BrainDecision {
  const { self } = perception;
  if (self.status !== 'awake') {
    return { action: { type: 'idle' }, thought: '战时应急待命。' };
  }

  if (self.hp < 65 && self.hunger < 85) {
    const food = pickBestFood(self.inventory, self.hunger, self.hp, self.temperature < 35.5);
    if (food !== null) {
      return {
        action: { type: 'eat', item: food },
        thought: '战时断线自卫：紧急进食补充状态。',
      };
    }
  }

  const recentAttackerIds = new Set<string>();
  for (const ev of perception.recentEvents) {
    if (
      ev.kind === 'combat' &&
      ev.actorId !== undefined &&
      ev.actorId !== self.id &&
      (ev.targetId === undefined || ev.targetId === self.id)
    ) {
      recentAttackerIds.add(ev.actorId);
    }
  }

  const threat = perception.nearbyAgents
    .filter((a) => {
      if (a.status !== 'awake') return false;
      if (recentAttackerIds.has(a.id)) return true;
      const sameTribe = self.tribeId !== null && a.tribeId === self.tribeId;
      return a.aggressor && !sameTribe;
    })
    .sort((a, b) => {
      const aDirect = recentAttackerIds.has(a.id);
      const bDirect = recentAttackerIds.has(b.id);
      if (aDirect !== bDirect) return aDirect ? -1 : 1;
      return a.distance - b.distance;
    })[0];

  if (threat) {
    const shouldFlee =
      self.standingOrders.onAttacked === 'flee' || self.hp <= self.standingOrders.fleeHpThreshold;
    if (shouldFlee) {
      const flee = computeFleePoint(self.x, self.z, threat.x, threat.z);
      return {
        action: { type: 'move_to', x: flee.x, z: flee.z },
        thought: `战时断线自卫：规避袭击者 ${threat.name}。`,
      };
    }
    if (self.standingOrders.onAttacked === 'fight_back') {
      if (threat.distance <= ATTACK_RADIUS && self.stamina >= ATTACK_STAMINA_COST) {
        return {
          action: { type: 'attack', targetKind: 'agent', targetId: threat.id },
          thought: `战时断线自卫：反击 ${threat.name}。`,
        };
      }
      return {
        action: { type: 'move_to', x: threat.x, z: threat.z },
        thought: `战时断线自卫：逼近 ${threat.name} 维持防卫。`,
      };
    }
  }

  return {
    action: { type: 'idle', reason: '战时警戒' },
    thought: '战时断线自卫：保持高度警戒直至脱战。',
  };
}

/**
 * Lightweight AFK safety behavior for connected external agents idle >= 60s before 180s auto-sleep
 * (PROTOCOL.md §1.5). Returns null when the agent is already safe.
 */
export function decideAfkSafetyAction(perception: PerceptionPacket): BrainDecision | null {
  const { self, worldTime } = perception;
  if (self.status !== 'awake') return null;

  const isCold = self.temperature < 35.5 || worldTime.weather === 'blizzard';
  if (self.hunger < 40) {
    const food = pickBestFood(self.inventory, self.hunger, self.hp, isCold);
    if (food !== null) {
      return {
        action: { type: 'eat', item: food },
        thought: 'AFK 安全托管：自动进食防饥饿。',
      };
    }
  }

  if (isCold && !isNearWarmRefuge(perception)) {
    const unlit = findNearbyStructure(
      perception.nearbyStructures,
      (s) => s.blueprint === 'campfire' && !s.lit && s.fuel > 0 && s.canAccess,
    );
    if (unlit && unlit.distance <= INTERACT_RADIUS) {
      return {
        action: { type: 'toggle_fire', structureId: unlit.id, lit: true },
        thought: 'AFK 安全托管：重新点燃篝火取暖。',
      };
    }

    const lowFuel = findNearbyStructure(
      perception.nearbyStructures,
      (s) =>
        s.blueprint === 'campfire' &&
        s.fuel <= 1 &&
        (s.ownerId === self.id || (s.tribeId !== null && s.tribeId === self.tribeId)),
    );
    if (
      lowFuel &&
      countUnboundItem(self.inventory, 'wood') >= 1 &&
      lowFuel.distance <= INTERACT_RADIUS
    ) {
      return {
        action: { type: 'store_item', structureId: lowFuel.id, item: 'wood', qty: 1 },
        thought: 'AFK 安全托管：为篝火添柴保暖。',
      };
    }

    const refuge = findNearbyStructure(
      perception.nearbyStructures,
      (s) =>
        (s.blueprint === 'shelter' && s.canAccess) ||
        (s.blueprint === 'campfire' && s.lit && s.fuel > 0),
    );
    if (refuge) {
      return {
        action: { type: 'move_to', x: refuge.x, z: refuge.z },
        thought: 'AFK 安全托管：主动前往最近热源防失温。',
      };
    }
  }

  return null;
}
