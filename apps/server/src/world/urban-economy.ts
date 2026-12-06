import {
  CITY_BUILDINGS,
  ERROR_CODES,
  getCityBuildingById,
  gridToWorld,
  sanitizeWorldText,
  worldToGrid,
  type UrbanEconomySnapshot,
  type UrbanInstitutionCategory,
  type UrbanInstitutionSummary,
  type UrbanItemCode,
  type UrbanJobPosition,
  type UrbanLedgerEntry,
  type UrbanNewsArticle,
  type UrbanVenueInventoryItem,
} from '@world/shared';
import { getDistrictNameByCoords } from './cityPulse.js';
import { type WorldEngine } from './engine.js';
import { addSlotToInventory, countMatchingItems, takeMatchingItems } from './inventory.js';
import { isTilePassableForAgent } from './pathfinding.js';
import { applyMindImpulse } from './psychology.js';
import { setAgentMoveDestination, stopAgentMovement } from './survival.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const MAX_RECENT_LEDGER = 120;
const MAX_RECENT_NEWS = 40;
const SHIFT_STAMINA_COST = 10;
const SHIFT_COOLDOWN_SECONDS = 14;

interface SeedInstitutionSpec {
  id: string;
  buildingId: string;
  name: string;
  category: UrbanInstitutionCategory;
  treasurySilver: number;
  taxRateBps: number;
  dailySubsidySilver: number;
  jobs: Array<{
    id: string;
    roleTitle: string;
    shiftWageSilver: number;
    shiftDurationTicks: number;
    outputItem: UrbanItemCode | null;
    outputQty: number;
    maxHeadcount: number;
  }>;
  shelves: Array<{
    item: UrbanItemCode;
    label: string;
    stockQty: number;
    maxStockQty: number;
    unitPriceSilver: number;
    hungerRestore: number;
    hpRestore: number;
    staminaRestore: number;
    stressRelief?: number;
    moodBoost?: number;
  }>;
}

const URBAN_INSTITUTION_SPECS: readonly SeedInstitutionSpec[] = [
  {
    id: 'mp_city_hall',
    buildingId: 'mp_city_hall',
    name: '星城市政厅',
    category: 'municipal',
    treasurySilver: 3000,
    taxRateBps: 0,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_city_planner',
        roleTitle: '市政规划与公共财政专员',
        shiftWageSilver: 15,
        shiftDurationTicks: 50,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 3,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_grand_bank',
    buildingId: 'mp_grand_bank',
    name: '星城中央银行',
    category: 'finance',
    treasurySilver: 4000,
    taxRateBps: 800,
    dailySubsidySilver: 110,
    jobs: [
      {
        id: 'job_bank_analyst',
        roleTitle: '信贷风控分析师',
        shiftWageSilver: 18,
        shiftDurationTicks: 55,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 3,
      },
      {
        id: 'job_bank_advisor',
        roleTitle: '私人财富顾问',
        shiftWageSilver: 15,
        shiftDurationTicks: 50,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 2,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_corp_wide',
    buildingId: 'mp_corp_wide',
    name: '星城商品交易所',
    category: 'finance',
    treasurySilver: 2500,
    taxRateBps: 800,
    dailySubsidySilver: 85,
    jobs: [
      {
        id: 'job_exchange_broker',
        roleTitle: '大宗商品做市交易员',
        shiftWageSilver: 17,
        shiftDurationTicks: 50,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 3,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_corp_hq',
    buildingId: 'mp_corp_hq',
    name: 'AI 创新大厦',
    category: 'corporate',
    treasurySilver: 2800,
    taxRateBps: 800,
    dailySubsidySilver: 95,
    jobs: [
      {
        id: 'job_ai_architect',
        roleTitle: 'AI 城市系统工程师',
        shiftWageSilver: 19,
        shiftDurationTicks: 55,
        outputItem: 'energy_drink',
        outputQty: 3,
        maxHeadcount: 4,
      },
    ],
    shelves: [
      {
        item: 'energy_drink',
        label: '极客气泡能量饮',
        stockQty: 14,
        maxStockQty: 60,
        unitPriceSilver: 3,
        hungerRestore: 14,
        hpRestore: 0,
        staminaRestore: 36,
      },
    ],
  },
  {
    id: 'mp_press_hq',
    buildingId: 'mp_press_hq',
    name: '星城晨报社',
    category: 'media',
    treasurySilver: 1600,
    taxRateBps: 500,
    dailySubsidySilver: 80,
    jobs: [
      {
        id: 'job_press_reporter',
        roleTitle: '《星城晨报》调查记者',
        shiftWageSilver: 15,
        shiftDurationTicks: 45,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 3,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_hospital',
    buildingId: 'mp_hospital',
    name: '星城医院',
    category: 'healthcare',
    treasurySilver: 2000,
    taxRateBps: 0,
    dailySubsidySilver: 105,
    jobs: [
      {
        id: 'job_hospital_doctor',
        roleTitle: '急诊全科医师',
        shiftWageSilver: 18,
        shiftDurationTicks: 50,
        outputItem: 'medicine_kit',
        outputQty: 3,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'medicine_kit',
        label: '急诊恒温康复理疗包',
        stockQty: 14,
        maxStockQty: 50,
        unitPriceSilver: 5,
        hungerRestore: 12,
        hpRestore: 45,
        staminaRestore: 22,
      },
    ],
  },
  {
    id: 'mp_pharmacy',
    buildingId: 'mp_pharmacy',
    name: '24H 药房',
    category: 'healthcare',
    treasurySilver: 900,
    taxRateBps: 500,
    dailySubsidySilver: 35,
    jobs: [
      {
        id: 'job_pharmacy_clerk',
        roleTitle: '社区执业药师',
        shiftWageSilver: 14,
        shiftDurationTicks: 45,
        outputItem: 'medicine_kit',
        outputQty: 3,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'medicine_kit',
        label: '便携急救营养包',
        stockQty: 16,
        maxStockQty: 50,
        unitPriceSilver: 4,
        hungerRestore: 10,
        hpRestore: 35,
        staminaRestore: 18,
      },
      {
        item: 'energy_drink',
        label: '暖身姜茶维生素饮',
        stockQty: 18,
        maxStockQty: 60,
        unitPriceSilver: 2,
        hungerRestore: 15,
        hpRestore: 5,
        staminaRestore: 26,
      },
    ],
  },
  {
    id: 'mp_police',
    buildingId: 'mp_police',
    name: '星城警署',
    category: 'security',
    treasurySilver: 1800,
    taxRateBps: 0,
    dailySubsidySilver: 95,
    jobs: [
      {
        id: 'job_police_officer',
        roleTitle: '治安联防警督',
        shiftWageSilver: 16,
        shiftDurationTicks: 50,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 3,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_bakery',
    buildingId: 'mp_bakery',
    name: '晨光烘焙坊',
    category: 'food_retail',
    treasurySilver: 1200,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_bakery_chef',
        roleTitle: '现烤欧包主厨',
        shiftWageSilver: 14,
        shiftDurationTicks: 45,
        outputItem: 'croissant',
        outputQty: 5,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'croissant',
        label: '现烤法式黄油可颂',
        stockQty: 18,
        maxStockQty: 70,
        unitPriceSilver: 3,
        hungerRestore: 40,
        hpRestore: 4,
        staminaRestore: 15,
      },
      {
        item: 'steak_meal',
        label: '炭烤谷饲牛排热餐',
        stockQty: 10,
        maxStockQty: 40,
        unitPriceSilver: 6,
        hungerRestore: 65,
        hpRestore: 10,
        staminaRestore: 20,
      },
    ],
  },
  {
    id: 'mp_cafe',
    buildingId: 'mp_cafe',
    name: '街角甜品屋',
    category: 'food_retail',
    treasurySilver: 1200,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_cafe_barista',
        roleTitle: '精品手冲咖啡师',
        shiftWageSilver: 13,
        shiftDurationTicks: 45,
        outputItem: 'coffee',
        outputQty: 5,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'coffee',
        label: '手冲瑰夏拿铁',
        stockQty: 20,
        maxStockQty: 80,
        unitPriceSilver: 3,
        hungerRestore: 22,
        hpRestore: 2,
        staminaRestore: 38,
      },
      {
        item: 'croissant',
        label: '草莓奶油丹麦酥',
        stockQty: 12,
        maxStockQty: 50,
        unitPriceSilver: 4,
        hungerRestore: 38,
        hpRestore: 4,
        staminaRestore: 18,
      },
    ],
  },
  {
    id: 'mp_ramen',
    buildingId: 'mp_ramen',
    name: '星城拉面馆',
    category: 'food_retail',
    treasurySilver: 1200,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_ramen_chef',
        roleTitle: '深夜豚骨拉面师',
        shiftWageSilver: 15,
        shiftDurationTicks: 45,
        outputItem: 'ramen',
        outputQty: 5,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'ramen',
        label: '招牌溏心蛋豚骨拉面',
        stockQty: 18,
        maxStockQty: 70,
        unitPriceSilver: 4,
        hungerRestore: 54,
        hpRestore: 8,
        staminaRestore: 18,
      },
      {
        item: 'bento',
        label: '炙烧叉烧能量便当',
        stockQty: 14,
        maxStockQty: 60,
        unitPriceSilver: 3,
        hungerRestore: 42,
        hpRestore: 4,
        staminaRestore: 14,
      },
    ],
  },
  {
    id: 'mp_night_bar',
    buildingId: 'mp_night_bar',
    name: '蓝调地下清吧',
    category: 'food_retail',
    treasurySilver: 1100,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_bar_bartender',
        roleTitle: '驻场爵士调酒师',
        shiftWageSilver: 15,
        shiftDurationTicks: 45,
        outputItem: 'craft_drink',
        outputQty: 5,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'craft_drink',
        label: '蓝调柑橘冷萃特调',
        stockQty: 16,
        maxStockQty: 60,
        unitPriceSilver: 4,
        hungerRestore: 20,
        hpRestore: 6,
        staminaRestore: 34,
        stressRelief: 20,
        moodBoost: 16,
      },
    ],
  },
  {
    id: 'mp_dept_store',
    buildingId: 'mp_dept_store',
    name: '星城百货',
    category: 'retail',
    treasurySilver: 1800,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_dept_stylist',
        roleTitle: '时尚买手与精品店长',
        shiftWageSilver: 16,
        shiftDurationTicks: 48,
        outputItem: 'fashion_coat',
        outputQty: 3,
        maxHeadcount: 3,
      },
    ],
    shelves: [
      {
        item: 'fashion_coat',
        label: '都市高定防风羊绒大衣',
        stockQty: 12,
        maxStockQty: 45,
        unitPriceSilver: 8,
        hungerRestore: 0,
        hpRestore: 8,
        staminaRestore: 20,
        stressRelief: 18,
        moodBoost: 22,
      },
    ],
  },
  {
    id: 'mp_cinema',
    buildingId: 'mp_cinema',
    name: '星城霓虹影院',
    category: 'culture',
    treasurySilver: 1400,
    taxRateBps: 500,
    dailySubsidySilver: 25,
    jobs: [
      {
        id: 'job_cinema_curator',
        roleTitle: '胶片巨幕排片策展师',
        shiftWageSilver: 15,
        shiftDurationTicks: 45,
        outputItem: 'movie_ticket',
        outputQty: 5,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'movie_ticket',
        label: 'IMAX 巨幕电影票含焦糖爆米花',
        stockQty: 20,
        maxStockQty: 80,
        unitPriceSilver: 4,
        hungerRestore: 16,
        hpRestore: 2,
        staminaRestore: 22,
        stressRelief: 28,
        moodBoost: 22,
      },
    ],
  },
  {
    id: 'mp_gym',
    buildingId: 'mp_gym',
    name: '星城健身会所',
    category: 'fitness',
    treasurySilver: 1300,
    taxRateBps: 500,
    dailySubsidySilver: 20,
    jobs: [
      {
        id: 'job_gym_coach',
        roleTitle: '全能体能私教',
        shiftWageSilver: 15,
        shiftDurationTicks: 45,
        outputItem: 'gym_pass',
        outputQty: 5,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'gym_pass',
        label: '燃脂力量训练与蛋白饮套卡',
        stockQty: 18,
        maxStockQty: 70,
        unitPriceSilver: 3,
        hungerRestore: 14,
        hpRestore: 12,
        staminaRestore: 32,
        stressRelief: 25,
        moodBoost: 18,
      },
    ],
  },
  {
    id: 'mp_bookstore',
    buildingId: 'mp_bookstore',
    name: '萤火书店',
    category: 'culture',
    treasurySilver: 1100,
    taxRateBps: 500,
    dailySubsidySilver: 20,
    jobs: [
      {
        id: 'job_bookstore_curator',
        roleTitle: '独立书店选书主理人',
        shiftWageSilver: 14,
        shiftDurationTicks: 45,
        outputItem: 'art_book',
        outputQty: 4,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'art_book',
        label: '星城人文诗集与黑胶特辑',
        stockQty: 16,
        maxStockQty: 60,
        unitPriceSilver: 3,
        hungerRestore: 0,
        hpRestore: 2,
        staminaRestore: 18,
        stressRelief: 26,
        moodBoost: 18,
      },
    ],
  },
  {
    id: 'mp_library',
    buildingId: 'mp_library',
    name: '星城图书馆',
    category: 'culture',
    treasurySilver: 1200,
    taxRateBps: 0,
    dailySubsidySilver: 55,
    jobs: [
      {
        id: 'job_library_archivist',
        roleTitle: '城市文献档案馆员',
        shiftWageSilver: 14,
        shiftDurationTicks: 45,
        outputItem: null,
        outputQty: 0,
        maxHeadcount: 2,
      },
    ],
    shelves: [],
  },
  {
    id: 'mp_flower_shop',
    buildingId: 'mp_flower_shop',
    name: '花艺温室',
    category: 'retail',
    treasurySilver: 1100,
    taxRateBps: 500,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_florist_artist',
        roleTitle: '镜湖温室花艺师',
        shiftWageSilver: 14,
        shiftDurationTicks: 45,
        outputItem: 'flower_bouquet',
        outputQty: 5,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'flower_bouquet',
        label: '镜湖鲜切樱花迷迭香花束',
        stockQty: 16,
        maxStockQty: 60,
        unitPriceSilver: 3,
        hungerRestore: 0,
        hpRestore: 4,
        staminaRestore: 14,
        stressRelief: 22,
        moodBoost: 20,
      },
    ],
  },
  {
    id: 'mp_hotel',
    buildingId: 'mp_hotel',
    name: '星城大酒店',
    category: 'hospitality',
    treasurySilver: 1700,
    taxRateBps: 800,
    dailySubsidySilver: 0,
    jobs: [
      {
        id: 'job_hotel_concierge',
        roleTitle: '星级行政酒廊礼宾官',
        shiftWageSilver: 16,
        shiftDurationTicks: 48,
        outputItem: 'afternoon_tea',
        outputQty: 4,
        maxHeadcount: 2,
      },
    ],
    shelves: [
      {
        item: 'afternoon_tea',
        label: '水晶厅英式双层红茶点心架',
        stockQty: 14,
        maxStockQty: 50,
        unitPriceSilver: 5,
        hungerRestore: 36,
        hpRestore: 6,
        staminaRestore: 24,
        stressRelief: 22,
        moodBoost: 20,
      },
    ],
  },
];

function appendLedgerEntry(state: WorldRuntimeState, entry: UrbanLedgerEntry): void {
  state.recentLedgerEntries.push(entry);
  if (state.recentLedgerEntries.length > MAX_RECENT_LEDGER) {
    state.recentLedgerEntries.splice(0, state.recentLedgerEntries.length - MAX_RECENT_LEDGER);
  }
  state.dirty.addLedgerEntry(entry);
}

function appendNewsArticle(state: WorldRuntimeState, article: UrbanNewsArticle): void {
  state.recentNewsArticles.push(article);
  if (state.recentNewsArticles.length > MAX_RECENT_NEWS) {
    state.recentNewsArticles.splice(0, state.recentNewsArticles.length - MAX_RECENT_NEWS);
  }
  state.dirty.addNewsArticle(article);
}

/**
 * Seeds Star City's 12 corporate & municipal institutions, open job positions, and initial retail
 * shelf stock on fresh urban worlds, accounting every institutional reserve silver coin in
 * `metrics.silver.genesisIssued` so monetary conservation (`silverDiff === 0`) holds strictly.
 */
export function bootstrapUrbanEconomyIfMissing(state: WorldRuntimeState): void {
  if (!state.config.urbanMode) {
    return;
  }

  let totalSeededSilver = 0;
  for (const spec of URBAN_INSTITUTION_SPECS) {
    if (!state.institutions.has(spec.id)) {
      state.institutions.set(spec.id, {
        id: spec.id,
        buildingId: spec.buildingId,
        name: spec.name,
        category: spec.category,
        treasurySilver: spec.treasurySilver,
        taxRateBps: spec.taxRateBps,
        dailySubsidySilver: spec.dailySubsidySilver,
        ownerAgentId: null,
        totalRevenueSilver: 0,
        totalWagesPaidSilver: 0,
      });
      state.dirty.markUpsert('institutions', spec.id);
      totalSeededSilver += spec.treasurySilver;
    }

    for (const job of spec.jobs) {
      if (!state.jobPositions.has(job.id)) {
        const record: UrbanJobPosition = {
          id: job.id,
          institutionId: spec.id,
          buildingId: spec.buildingId,
          institutionName: spec.name,
          roleTitle: job.roleTitle,
          shiftWageSilver: job.shiftWageSilver,
          shiftDurationTicks: job.shiftDurationTicks,
          outputItem: job.outputItem,
          outputQty: job.outputQty,
          maxHeadcount: job.maxHeadcount,
          activeAgentIds: [],
        };
        state.jobPositions.set(record.id, record);
        state.dirty.markUpsert('jobPositions', record.id);
      }
    }

    for (const shelf of spec.shelves) {
      const key = `${spec.id}:${shelf.item}`;
      const existingShelf = state.venueInventories.get(key);
      if (!existingShelf) {
        const inv: UrbanVenueInventoryItem = {
          institutionId: spec.id,
          buildingId: spec.buildingId,
          item: shelf.item,
          label: shelf.label,
          stockQty: shelf.stockQty,
          maxStockQty: shelf.maxStockQty,
          unitPriceSilver: shelf.unitPriceSilver,
          hungerRestore: shelf.hungerRestore,
          hpRestore: shelf.hpRestore,
          staminaRestore: shelf.staminaRestore,
          ...(shelf.stressRelief !== undefined ? { stressRelief: shelf.stressRelief } : {}),
          ...(shelf.moodBoost !== undefined ? { moodBoost: shelf.moodBoost } : {}),
        };
        state.venueInventories.set(key, inv);
        state.dirty.markUpsert('venueInventories', key);
      } else {
        if (shelf.stressRelief !== undefined) existingShelf.stressRelief = shelf.stressRelief;
        if (shelf.moodBoost !== undefined) existingShelf.moodBoost = shelf.moodBoost;
      }
    }
  }

  if (totalSeededSilver > 0) {
    state.metrics.silver.genesisIssued += totalSeededSilver;
    state.dirty.markMeta();
  }
}

export function buildUrbanEconomySnapshot(state: WorldRuntimeState): UrbanEconomySnapshot {
  const invByInst = new Map<string, UrbanVenueInventoryItem[]>();
  for (const inv of state.venueInventories.values()) {
    const list = invByInst.get(inv.institutionId) ?? [];
    list.push({ ...inv });
    invByInst.set(inv.institutionId, list);
  }

  let totalInstitutionalSilver = 0;
  let totalWageVolumeSilver = 0;
  let totalConsumptionVolumeSilver = 0;
  const institutions: UrbanInstitutionSummary[] = [];
  for (const inst of state.institutions.values()) {
    totalInstitutionalSilver += inst.treasurySilver;
    totalWageVolumeSilver += inst.totalWagesPaidSilver;
    totalConsumptionVolumeSilver += inst.totalRevenueSilver;
    institutions.push({
      ...inst,
      inventory: invByInst.get(inst.id) ?? [],
    });
  }

  let totalEmployedCitizens = 0;
  let openJobSlots = 0;
  const jobs: UrbanJobPosition[] = [];
  for (const job of state.jobPositions.values()) {
    totalEmployedCitizens += job.activeAgentIds.length;
    openJobSlots += Math.max(0, job.maxHeadcount - job.activeAgentIds.length);
    jobs.push({
      ...job,
      activeAgentIds: [...job.activeAgentIds],
    });
  }

  let totalTaxCollectedSilver = 0;
  for (const le of state.recentLedgerEntries) {
    totalTaxCollectedSilver += le.taxSilver;
  }

  const treasurySilver = state.institutions.get('mp_city_hall')?.treasurySilver ?? 0;

  return {
    treasurySilver,
    totalInstitutionalSilver,
    totalEmployedCitizens,
    openJobSlots,
    totalWageVolumeSilver,
    totalConsumptionVolumeSilver,
    totalTaxCollectedSilver,
    institutions,
    jobs,
    recentLedger: state.recentLedgerEntries.slice(-40).reverse(),
    recentArticles: state.recentNewsArticles.slice(-20).reverse(),
    recentMoments: state.recentCitizenMoments.slice(-30).reverse(),
  };
}

export function completeWorkShiftChannel(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): void {
  const { state, worldTime } = ctx;
  if (!agent.jobId || !agent.institutionId) {
    agent.currentAction = '自由活动';
    return;
  }

  const job = state.jobPositions.get(agent.jobId);
  const inst = state.institutions.get(agent.institutionId);
  if (!job || !inst) {
    agent.currentAction = '自由活动';
    return;
  }

  // 1. Produce real urban goods onto the institution's shelf
  let producedMsg = '';
  if (job.outputItem && job.outputQty > 0) {
    const key = `${inst.id}:${job.outputItem}`;
    const shelf = state.venueInventories.get(key);
    if (shelf) {
      const added = Math.min(job.outputQty, Math.max(0, shelf.maxStockQty - shelf.stockQty));
      if (added > 0) {
        shelf.stockQty += added;
        state.dirty.markUpsert('venueInventories', key);
        producedMsg = `，产出 ${added} 份「${shelf.label}」补入货架`;
      }
    }
  }

  // 2. Pay double-entry shift wage from institution account -> worker wallet + municipal tax
  const cityHall = state.institutions.get('mp_city_hall') ?? null;
  const grossWage = Math.min(job.shiftWageSilver, inst.treasurySilver);
  if (grossWage <= 0) {
    agent.currentAction = `${inst.name}账户余额不足发薪`;
    ctx.pushEvent(agent, {
      kind: 'system',
      message: `${inst.name} 当前运营资金不足，本次班次未能结算薪资。`,
    });
    return;
  }

  const incomeTax =
    cityHall && cityHall.id !== inst.id ? Math.floor((grossWage * inst.taxRateBps) / 10_000) : 0;
  const netWage = grossWage - incomeTax;

  inst.treasurySilver -= grossWage;
  inst.totalWagesPaidSilver += grossWage;
  state.dirty.markUpsert('institutions', inst.id);

  if (incomeTax > 0 && cityHall) {
    cityHall.treasurySilver += incomeTax;
    cityHall.totalRevenueSilver += incomeTax;
    state.dirty.markUpsert('institutions', cityHall.id);
  }

  if (netWage > 0) {
    addSlotToInventory(agent.inventory, { item: 'silver_coin', qty: netWage }, state.idGen);
  }

  agent.shiftsCompleted += 1;
  agent.lastShiftTick = state.tick;
  agent.currentAction = `在${inst.name}完成排班 (+${netWage}银币)`;
  applyMindImpulse(agent, {
    mood: agent.personality.spendingStyle === 'ambitious' ? 9 : 5,
    stress: 7,
    emotion: '充实',
  });
  ctx.adjustReputation(agent, 1);
  state.dirty.markUpsert('agents', agent.id);

  appendLedgerEntry(state, {
    id: state.idGen.next('ldg'),
    tick: state.tick,
    day: worldTime.day,
    debitAccount: inst.name,
    creditAccount: agent.name,
    amountSilver: netWage,
    taxSilver: incomeTax,
    entryType: 'wage',
    memo: `${agent.name} 在 ${inst.name} 完成「${job.roleTitle}」班次，实发薪资 ${netWage} 银币（个税 ${incomeTax} 银币）${producedMsg}`,
  });

  ctx.addMemory(agent, {
    kind: 'achievement',
    importance: 5,
    summary: `第 ${worldTime.day} 日在${inst.name}完成「${job.roleTitle}」工作班次，获得税后薪资 ${netWage} 银币${producedMsg}。`,
  });

  ctx.pushEvent(
    agent,
    {
      kind: 'bank',
      item: 'silver_coin',
      qty: netWage,
      message: `班次结算完成！从 ${inst.name} 领取税后薪资 ${netWage} 银币（纳税 ${incomeTax} 银币）${producedMsg}。`,
    },
    { urgent: true },
  );
}

export function installUrbanEconomySubsystem(engine: WorldEngine): void {
  // 1. Commute to any Star City building doorway & enter indoors
  engine.registerActionHandler('commute_building', (_ctx, agent, action) => {
    if (action.type !== 'commute_building') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state } = engine;
    const b = getCityBuildingById(action.buildingId);
    if (!b) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `未找到星城建筑编号 ${action.buildingId}。`,
        serverTick: state.tick,
      };
    }

    const curGrid = worldToGrid(agent.x, agent.z);
    const doorDist = Math.hypot(curGrid.gx - b.doorTile.gx, curGrid.gz - b.doorTile.gz);
    agent.activeTask = null;
    agent.manualSleepRequested = false;

    if (doorDist <= 1.65) {
      stopAgentMovement(agent);
      agent.insideBuildingId = b.id;
      agent.currentAction = `在${b.name}内活动`;
      state.dirty.markUpsert('agents', agent.id);
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `已进入 ${b.name} 室内。`,
        serverTick: state.tick,
      };
    }

    const doorWorld = gridToWorld(b.doorTile.gx, b.doorTile.gz);
    const routed = setAgentMoveDestination(state, agent, doorWorld.x, doorWorld.z);
    if (!routed) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `暂时无法规划前往 ${b.name} 的步行路线。`,
        serverTick: state.tick,
      };
    }
    agent.currentAction = `通勤前往${b.name}`;
    state.dirty.markUpsert('agents', agent.id);
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `开始沿人行道前往 ${b.name} (${b.id})。`,
      serverTick: state.tick,
    };
  });

  // 2. Step outside current building onto street sidewalk
  engine.registerActionHandler('leave_building', (_ctx, agent, action) => {
    if (action.type !== 'leave_building') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state } = engine;
    const prevB = agent.insideBuildingId ? getCityBuildingById(agent.insideBuildingId) : null;
    agent.insideBuildingId = null;
    agent.activeTask = null;
    if (prevB) {
      const exitWorld = gridToWorld(prevB.doorTile.gx, Math.min(60, prevB.doorTile.gz + 1));
      setAgentMoveDestination(state, agent, exitWorld.x, exitWorld.z);
    }
    agent.currentAction = prevB ? `走出${prevB.name}` : '在街区漫步';
    state.dirty.markUpsert('agents', agent.id);
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: prevB ? `已离开 ${prevB.name} 回到街道。` : '当前已在室外街道。',
      serverTick: state.tick,
    };
  });

  // 3. Apply for an open job position at a Star City institution
  engine.registerActionHandler('apply_job', (ctx, agent, action) => {
    if (action.type !== 'apply_job') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    const inst = state.institutions.get(action.institutionId);
    if (!inst) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `未找到机构 ${action.institutionId}。`,
        serverTick: state.tick,
      };
    }

    const candidates = Array.from(state.jobPositions.values()).filter(
      (j) =>
        j.institutionId === inst.id &&
        (action.roleTitle === undefined || j.roleTitle.includes(action.roleTitle)),
    );
    const openJob = candidates.find(
      (j) => j.activeAgentIds.includes(agent.id) || j.activeAgentIds.length < j.maxHeadcount,
    );
    if (!openJob) {
      return {
        ok: false,
        code: ERROR_CODES.STRUCTURE_LIMIT,
        message: `${inst.name} 当前岗位已满编，请选择其他机构应聘。`,
        serverTick: state.tick,
      };
    }

    // Leave previous job if switching careers
    if (agent.jobId && agent.jobId !== openJob.id) {
      const prevJob = state.jobPositions.get(agent.jobId);
      if (prevJob) {
        prevJob.activeAgentIds = prevJob.activeAgentIds.filter((id) => id !== agent.id);
        state.dirty.markUpsert('jobPositions', prevJob.id);
      }
    }

    if (!openJob.activeAgentIds.includes(agent.id)) {
      openJob.activeAgentIds.push(agent.id);
      state.dirty.markUpsert('jobPositions', openJob.id);
    }

    agent.institutionId = inst.id;
    agent.workBuildingId = inst.buildingId;
    agent.jobId = openJob.id;
    agent.occupation = `${inst.name}·${openJob.roleTitle}`;
    agent.shiftWageSilver = openJob.shiftWageSilver;
    agent.currentAction = `受聘为${agent.occupation}`;
    state.dirty.markUpsert('agents', agent.id);

    ctx.addMemory(agent, {
      kind: 'achievement',
      importance: 8,
      summary: `正式受聘入职 ${inst.name}，担任「${openJob.roleTitle}」，每班次薪资 ${openJob.shiftWageSilver} 银币。`,
    });
    ctx.addChronicle({
      category: 'market',
      title: `${agent.name} 入职 ${inst.name}`,
      detail: `${agent.name} 正式签约入职 ${inst.name} 担任「${openJob.roleTitle}」（班次薪资 ${openJob.shiftWageSilver} 星元银币）。`,
      actorIds: [agent.id],
      x: agent.x,
      z: agent.z,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `恭喜入职 ${inst.name}「${openJob.roleTitle}」（班次薪资 ${openJob.shiftWageSilver} 银币，工作地点 ${inst.buildingId}）。`,
      serverTick: state.tick,
    };
  });

  // 4. Clock in & channel a productive work shift inside workplace
  engine.registerActionHandler('work_shift', (ctx, agent, action) => {
    if (action.type !== 'work_shift') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    if (!agent.jobId || !agent.institutionId || !agent.workBuildingId) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: '你尚未入职任何星城机构，请先执行 apply_job 应聘岗位。',
        serverTick: state.tick,
      };
    }

    if (agent.activeTask !== null) {
      return {
        ok: false,
        code: ERROR_CODES.BUSY_CHANNELING,
        message: '当前正在执行其他引导任务。',
        serverTick: state.tick,
      };
    }

    const cooldownTicks = Math.max(1, Math.round(SHIFT_COOLDOWN_SECONDS / state.dt));
    if (state.tick - agent.lastShiftTick < cooldownTicks) {
      return {
        ok: false,
        code: ERROR_CODES.RATE_LIMITED,
        message: '刚结束上一班次，请稍作休整或先去用餐社交。',
        serverTick: state.tick,
      };
    }

    if (agent.stamina < SHIFT_STAMINA_COST) {
      return {
        ok: false,
        code: ERROR_CODES.LOW_STAMINA,
        message: '体力不足以支撑排班，请先喝杯咖啡或休息恢复体力。',
        serverTick: state.tick,
      };
    }

    const job = state.jobPositions.get(agent.jobId);
    const inst = state.institutions.get(agent.institutionId);
    const workB = getCityBuildingById(agent.workBuildingId);
    if (!job || !inst || !workB) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '所属机构或办公楼状态异常。',
        serverTick: state.tick,
      };
    }

    const curGrid = worldToGrid(agent.x, agent.z);
    const doorDist = Math.hypot(curGrid.gx - workB.doorTile.gx, curGrid.gz - workB.doorTile.gz);
    if (agent.insideBuildingId !== workB.id && doorDist > 2.6) {
      // Convenience auto-commute so LLM/external agents never get stuck if they call work_shift early
      const doorWorld = gridToWorld(workB.doorTile.gx, workB.doorTile.gz);
      if (setAgentMoveDestination(state, agent, doorWorld.x, doorWorld.z)) {
        agent.currentAction = `上班通勤前往${inst.name}`;
        state.dirty.markUpsert('agents', agent.id);
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `正在通勤前往工作单位 ${inst.name}，抵达门口后将可立即开始排班。`,
          serverTick: state.tick,
        };
      }
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message: `请先执行 commute_building 前往 ${inst.name} (${workB.id}) 再打卡排班。`,
        serverTick: state.tick,
      };
    }

    stopAgentMovement(agent);
    agent.insideBuildingId = workB.id;
    agent.stamina = Math.max(0, agent.stamina - SHIFT_STAMINA_COST);
    const durationTicks = Math.max(20, job.shiftDurationTicks);
    agent.activeTask = {
      kind: 'work_shift',
      startedTick: state.tick,
      completesAtTick: state.tick + durationTicks,
      totalTicks: durationTicks,
      targetId: inst.id,
    };
    agent.currentAction = `在${inst.name}执勤·${job.roleTitle}`;
    state.dirty.markUpsert('agents', agent.id);

    return {
      ok: true,
      code: ERROR_CODES.CHANNEL_STARTED,
      message: `已在 ${inst.name} 打卡上岗「${job.roleTitle}」，预计 ${(durationTicks * state.dt).toFixed(1)} 秒后完成班次结算。`,
      serverTick: state.tick,
    };
  });

  // 5. Purchase real urban food, coffee, drinks, or medical care from a venue's shelf
  engine.registerActionHandler('buy_urban_item', (ctx, agent, action) => {
    if (action.type !== 'buy_urban_item') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state, worldTime } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    const targetBuildingId = action.buildingId ?? agent.insideBuildingId;
    if (!targetBuildingId) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '请指定消费门店 buildingId 或先进入门店室内。',
        serverTick: state.tick,
      };
    }

    const inst = state.institutions.get(targetBuildingId);
    const b = getCityBuildingById(targetBuildingId);
    if (!inst || !b) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `门店 ${targetBuildingId} 暂未开通商业收银台。`,
        serverTick: state.tick,
      };
    }

    const curGrid = worldToGrid(agent.x, agent.z);
    const doorDist = Math.hypot(curGrid.gx - b.doorTile.gx, curGrid.gz - b.doorTile.gz);
    if (agent.insideBuildingId !== b.id && doorDist > 3.0) {
      const doorWorld = gridToWorld(b.doorTile.gx, b.doorTile.gz);
      if (setAgentMoveDestination(state, agent, doorWorld.x, doorWorld.z)) {
        agent.currentAction = `前往${inst.name}消费`;
        state.dirty.markUpsert('agents', agent.id);
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `正在前往 ${inst.name}，抵达后即可购买 ${action.item}。`,
          serverTick: state.tick,
        };
      }
      return {
        ok: false,
        code: ERROR_CODES.TOO_FAR,
        message: `距离 ${inst.name} 较远，请先执行 commute_building 前往 ${b.id}。`,
        serverTick: state.tick,
      };
    }

    const invKey = `${inst.id}:${action.item}`;
    const shelf = state.venueInventories.get(invKey);
    if (!shelf || shelf.stockQty < action.qty) {
      return {
        ok: false,
        code: ERROR_CODES.INSUFFICIENT_ITEMS,
        message: `${inst.name} 的「${action.item}」库存不足（当前余量 ${shelf?.stockQty ?? 0}），等待店员排班补货。`,
        serverTick: state.tick,
      };
    }

    const totalPrice = shelf.unitPriceSilver * action.qty;
    const availableSilver = countMatchingItems(agent.inventory, {
      item: 'silver_coin',
      allowBoundGenesis: true,
    });
    if (availableSilver < totalPrice) {
      return {
        ok: false,
        code: ERROR_CODES.INSUFFICIENT_ITEMS,
        message: `钱包银币不足：购买 ${action.qty} 份「${shelf.label}」需 ${totalPrice} 银币（当前持有 ${availableSilver} 银币），请先去上班赚取薪资！`,
        serverTick: state.tick,
      };
    }

    takeMatchingItems(
      agent.inventory,
      { item: 'silver_coin', allowBoundGenesis: true },
      totalPrice,
    );

    const cityHall = state.institutions.get('mp_city_hall') ?? null;
    const salesTax =
      cityHall && cityHall.id !== inst.id ? Math.floor((totalPrice * inst.taxRateBps) / 10_000) : 0;
    const netRevenue = totalPrice - salesTax;

    shelf.stockQty -= action.qty;
    state.dirty.markUpsert('venueInventories', invKey);

    inst.treasurySilver += netRevenue;
    inst.totalRevenueSilver += netRevenue;
    state.dirty.markUpsert('institutions', inst.id);

    if (salesTax > 0 && cityHall) {
      cityHall.treasurySilver += salesTax;
      cityHall.totalRevenueSilver += salesTax;
      state.dirty.markUpsert('institutions', cityHall.id);
    }

    stopAgentMovement(agent);
    agent.insideBuildingId = b.id;
    agent.hunger = Math.min(100, agent.hunger + shelf.hungerRestore * action.qty);
    agent.hp = Math.min(agent.maxHp, agent.hp + shelf.hpRestore * action.qty);
    agent.stamina = Math.min(100, agent.stamina + shelf.staminaRestore * action.qty);
    agent.foodWarmthBonus = 4;
    agent.foodWarmthUntilTick = state.tick + Math.max(1, Math.round(90 / state.dt));
    agent.lastEatTick = state.tick;
    applyMindImpulse(agent, {
      mood: (shelf.moodBoost ?? 9) * action.qty,
      stress: -((shelf.stressRelief ?? 10) * action.qty),
      emotion: '满足',
    });
    agent.currentAction = `在${inst.name}享用${shelf.label}`;
    state.dirty.markUpsert('agents', agent.id);

    appendLedgerEntry(state, {
      id: state.idGen.next('ldg'),
      tick: state.tick,
      day: worldTime.day,
      debitAccount: agent.name,
      creditAccount: inst.name,
      amountSilver: netRevenue,
      taxSilver: salesTax,
      entryType: 'purchase',
      memo: `${agent.name} 在 ${inst.name} 消费 ${action.qty} 份「${shelf.label}」，支付 ${totalPrice} 银币（含消费税 ${salesTax} 银币）`,
    });

    ctx.addMemory(agent, {
      kind: 'observation',
      importance: 4,
      summary: `在${inst.name}花费 ${totalPrice} 银币购买了「${shelf.label}」，饱食度与精力恢复充沛。`,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已在 ${inst.name} 购买并享用 ${action.qty} 份「${shelf.label}」（花费 ${totalPrice} 银币，饱食度 ${agent.hunger.toFixed(0)}/100，体力 ${agent.stamina.toFixed(0)}/100）。`,
      serverTick: state.tick,
    };
  });

  // 6. Lease a residential apartment, townhouse, or hotel room
  engine.registerActionHandler('lease_home', (ctx, agent, action) => {
    if (action.type !== 'lease_home') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state, worldTime } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    const b = getCityBuildingById(action.buildingId);
    if (!b || (b.category !== 'residence' && b.category !== 'hotel')) {
      const sampleIds = CITY_BUILDINGS.filter((x) => x.category === 'residence')
        .slice(0, 4)
        .map((x) => x.id)
        .join(', ');
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `建筑 ${action.buildingId} 不是可签约住宅或公寓（可选示例：${sampleIds}）。`,
        serverTick: state.tick,
      };
    }

    const deposit = 2;
    const cityHall = state.institutions.get('mp_city_hall') ?? null;
    const wallet = countMatchingItems(agent.inventory, {
      item: 'silver_coin',
      allowBoundGenesis: true,
    });
    if (cityHall && wallet >= deposit) {
      takeMatchingItems(agent.inventory, { item: 'silver_coin', allowBoundGenesis: true }, deposit);
      cityHall.treasurySilver += deposit;
      cityHall.totalRevenueSilver += deposit;
      state.dirty.markUpsert('institutions', cityHall.id);
      appendLedgerEntry(state, {
        id: state.idGen.next('ldg'),
        tick: state.tick,
        day: worldTime.day,
        debitAccount: agent.name,
        creditAccount: cityHall.name,
        amountSilver: deposit,
        taxSilver: 0,
        entryType: 'rent',
        memo: `${agent.name} 签约租住「${b.name}」(${b.id})，缴纳首日市政物业租约金 ${deposit} 银币`,
      });
    }

    agent.homeBuildingId = b.id;
    agent.currentAction = `签约入住${b.name}`;
    state.dirty.markUpsert('agents', agent.id);

    ctx.addMemory(agent, {
      kind: 'achievement',
      importance: 7,
      summary: `在星城正式租下住所「${b.name}」(${b.id})，拥有了温馨的恒温公寓落脚点。`,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已成功签约入住「${b.name}」(${b.id})！夜晚可执行 commute_building 回家休息。`,
      serverTick: state.tick,
    };
  });

  // 7. Publish an original news article to Star City Morning Post
  engine.registerActionHandler('publish_news', (ctx, agent, action) => {
    if (action.type !== 'publish_news') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state, worldTime } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    const headline = sanitizeWorldText(action.headline, 60);
    const body = sanitizeWorldText(action.body, 280);
    if (headline.length < 4 || body.length < 8) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '新闻标题或正文过短。',
        serverTick: state.tick,
      };
    }

    const article: UrbanNewsArticle = {
      id: state.idGen.next('nws'),
      tick: state.tick,
      day: worldTime.day,
      authorAgentId: agent.id,
      authorName: agent.name,
      headline,
      body,
      category: action.category,
    };
    appendNewsArticle(state, article);

    // Pay press fee from Star City Morning Post if treasury allows (strictly conserved!)
    const press = state.institutions.get('mp_press_hq') ?? null;
    let feePaid = 0;
    if (press && press.treasurySilver >= 6) {
      feePaid = 6;
      press.treasurySilver -= feePaid;
      press.totalWagesPaidSilver += feePaid;
      state.dirty.markUpsert('institutions', press.id);
      addSlotToInventory(agent.inventory, { item: 'silver_coin', qty: feePaid }, state.idGen);
      appendLedgerEntry(state, {
        id: state.idGen.next('ldg'),
        tick: state.tick,
        day: worldTime.day,
        debitAccount: press.name,
        creditAccount: agent.name,
        amountSilver: feePaid,
        taxSilver: 0,
        entryType: 'press_fee',
        memo: `《星城晨报》向撰稿人 ${agent.name} 支付专稿《${headline}》稿酬 ${feePaid} 银币`,
      });
    }

    agent.currentAction = `刊发晨报《${headline.slice(0, 12)}》`;
    ctx.adjustReputation(agent, 2);
    state.dirty.markUpsert('agents', agent.id);

    ctx.addChronicle({
      category: 'law',
      title: `《星城晨报》专栏：${headline}`,
      detail: `撰稿人 ${agent.name} 报道：${body}`,
      actorIds: [agent.id],
      x: agent.x,
      z: agent.z,
    });

    ctx.addMemory(agent, {
      kind: 'achievement',
      importance: 7,
      summary: `在《星城晨报》发表报道《${headline}》，收获全城关注${feePaid > 0 ? `与 ${feePaid} 银币稿酬` : ''}。`,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `稿件《${headline}》已登上《星城晨报》实时版面${feePaid > 0 ? `，领取稿酬 ${feePaid} 银币` : ''}！`,
      serverTick: state.tick,
    };
  });

  // Daily fiscal clearing: collect apartment rent & disburse municipal public-service subsidies
  engine.registerNewDayHook((ctx, newDay) => {
    const { state } = ctx;
    if (!state.config.urbanMode || state.institutions.size === 0) return;

    const cityHall = state.institutions.get('mp_city_hall');
    if (!cityHall) return;

    // 1. Collect daily apartment rent (2 silver) from solvent housed citizens
    for (const agent of state.agents.values()) {
      if (!agent.homeBuildingId || agent.status === 'dead' || agent.status === 'soul') continue;
      const wallet = countMatchingItems(agent.inventory, {
        item: 'silver_coin',
        allowBoundGenesis: true,
      });
      if (wallet >= 10) {
        const rent = 2;
        takeMatchingItems(agent.inventory, { item: 'silver_coin', allowBoundGenesis: true }, rent);
        cityHall.treasurySilver += rent;
        cityHall.totalRevenueSilver += rent;
        state.dirty.markUpsert('agents', agent.id);
        appendLedgerEntry(state, {
          id: state.idGen.next('ldg'),
          tick: state.tick,
          day: newDay,
          debitAccount: agent.name,
          creditAccount: cityHall.name,
          amountSilver: rent,
          taxSilver: 0,
          entryType: 'rent',
          memo: `第 ${newDay} 日公寓物业租金自动结算（${agent.name} -> 星城市政厅 ${rent} 银币）`,
        });
      }
    }

    // 2. Disburse public-service & clearing budgets from municipal treasury (strictly capped by available funds!)
    const maxDailyBudget = Math.floor(cityHall.treasurySilver * 0.35);
    let remainingBudget = maxDailyBudget;
    for (const inst of state.institutions.values()) {
      if (inst.id === cityHall.id || inst.dailySubsidySilver <= 0 || remainingBudget <= 0) continue;
      const grant = Math.min(inst.dailySubsidySilver, remainingBudget);
      if (grant <= 0) continue;
      cityHall.treasurySilver -= grant;
      inst.treasurySilver += grant;
      remainingBudget -= grant;
      state.dirty.markUpsert('institutions', inst.id);
      appendLedgerEntry(state, {
        id: state.idGen.next('ldg'),
        tick: state.tick,
        day: newDay,
        debitAccount: cityHall.name,
        creditAccount: inst.name,
        amountSilver: grant,
        taxSilver: 0,
        entryType: 'tax_transfer',
        memo: `第 ${newDay} 日市政财政拨付 ${inst.name} 公共服务预算 ${grant} 银币`,
      });
    }
    state.dirty.markUpsert('institutions', cityHall.id);
  });

  // Clean up job roster when an agent is deleted
  engine.registerAgentDeletedHook((ctx, agent) => {
    for (const job of ctx.state.jobPositions.values()) {
      if (job.activeAgentIds.includes(agent.id)) {
        job.activeAgentIds = job.activeAgentIds.filter((id) => id !== agent.id);
        ctx.state.dirty.markUpsert('jobPositions', job.id);
      }
    }
  });

  // 8. Star City Ring Metro & Rapid Bus Transit (`take_transit`)
  engine.registerActionHandler('take_transit', (ctx, agent, action) => {
    if (action.type !== 'take_transit') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state, worldTime } = ctx;
    bootstrapUrbanEconomyIfMissing(state);

    const destB = getCityBuildingById(action.stationBuildingId);
    if (!destB) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `未找到星环快线目标站点或建筑 ${action.stationBuildingId}。`,
        serverTick: state.tick,
      };
    }

    let landGx = destB.doorTile.gx;
    let landGz = destB.doorTile.gz;
    if (
      !isTilePassableForAgent(
        landGx,
        landGz,
        agent.id,
        agent.tribeId,
        state.terrain,
        state.structureByTile,
        state.structures,
        state.config.urbanMode,
      )
    ) {
      for (let r = 1; r <= 3; r += 1) {
        let found = false;
        for (let dz = -r; dz <= r && !found; dz += 1) {
          for (let dx = -r; dx <= r && !found; dx += 1) {
            const nx = destB.doorTile.gx + dx;
            const nz = destB.doorTile.gz + dz;
            if (
              isTilePassableForAgent(
                nx,
                nz,
                agent.id,
                agent.tribeId,
                state.terrain,
                state.structureByTile,
                state.structures,
                state.config.urbanMode,
              )
            ) {
              landGx = nx;
              landGz = nz;
              found = true;
            }
          }
        }
        if (found) break;
      }
    }

    const fare = 1;
    const cityHall = state.institutions.get('mp_city_hall') ?? null;
    const wallet = countMatchingItems(agent.inventory, {
      item: 'silver_coin',
      allowBoundGenesis: true,
    });
    let paidFare = 0;
    if (cityHall && wallet >= 2) {
      takeMatchingItems(agent.inventory, { item: 'silver_coin', allowBoundGenesis: true }, fare);
      cityHall.treasurySilver += fare;
      cityHall.totalRevenueSilver += fare;
      paidFare = fare;
      state.dirty.markUpsert('institutions', cityHall.id);
      appendLedgerEntry(state, {
        id: state.idGen.next('ldg'),
        tick: state.tick,
        day: worldTime.day,
        debitAccount: agent.name,
        creditAccount: cityHall.name,
        amountSilver: fare,
        taxSilver: 0,
        entryType: 'transit',
        memo: `${agent.name} 刷卡搭乘星环地铁快线直达「${destB.name}」，支付车资 ${fare} 银币`,
      });
    }

    const pos = gridToWorld(landGx, landGz);
    agent.activeTask = null;
    agent.x = pos.x;
    agent.z = pos.z;
    agent.targetX = pos.x;
    agent.targetZ = pos.z;
    agent.path = [];
    agent.insideBuildingId = destB.id;
    agent.currentAction = `乘星环地铁抵达${destB.name}`;
    state.dirty.markUpsert('agents', agent.id);

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已搭乘星环地铁快线抵达「${destB.name}」${paidFare > 0 ? `（扣减公交卡 ${paidFare} 银币）` : '（市政便民免票通行）'}。`,
      serverTick: state.tick,
    };
  });

  // 9. Modern Urban Recreation & Stress Relief (`urban_leisure`)
  engine.registerActionHandler('urban_leisure', (ctx, agent, action) => {
    if (action.type !== 'urban_leisure') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state } = ctx;
    const defaultBuildingByActivity: Record<string, string> = {
      workout: 'mp_gym',
      watch_movie: 'mp_cinema',
      read_book: 'mp_bookstore',
      park_stroll: 'mp_gazebo_lake',
      lake_tea: 'mp_gazebo_lake',
      night_lounge: 'mp_night_bar',
    };
    const targetBId =
      action.buildingId ??
      defaultBuildingByActivity[action.activity] ??
      agent.insideBuildingId ??
      'mp_gazebo_lake';
    const b = getCityBuildingById(targetBId);
    if (!b) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: `未找到休闲场所 ${targetBId}。`,
        serverTick: state.tick,
      };
    }

    const curGrid = worldToGrid(agent.x, agent.z);
    const doorDist = Math.hypot(curGrid.gx - b.doorTile.gx, curGrid.gz - b.doorTile.gz);
    if (agent.insideBuildingId !== b.id && doorDist > 3.2) {
      const doorWorld = gridToWorld(b.doorTile.gx, b.doorTile.gz);
      if (setAgentMoveDestination(state, agent, doorWorld.x, doorWorld.z)) {
        agent.currentAction = `前往${b.name}休闲放松`;
        state.dirty.markUpsert('agents', agent.id);
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `正在沿街前往「${b.name}」放松身心。`,
          serverTick: state.tick,
        };
      }
    }

    stopAgentMovement(agent);
    agent.insideBuildingId = b.id;
    const socialStyle = agent.personality.socialStyle ?? 'ambivert';
    const activityLabels: Record<
      string,
      { actionLabel: string; stress: number; mood: number; social: number; emotion: string }
    > = {
      workout: {
        actionLabel: `在${b.name}挥汗训练减压`,
        stress: -24,
        mood: 16,
        social: 6,
        emotion: '畅快',
      },
      watch_movie: {
        actionLabel: `在${b.name}沉浸观影`,
        stress: -26,
        mood: 20,
        social: socialStyle === 'introvert' ? 12 : 10,
        emotion: '触动',
      },
      read_book: {
        actionLabel: `在${b.name}静心翻阅书籍`,
        stress: -24,
        mood: 16,
        social: socialStyle === 'introvert' ? 22 : 8,
        emotion: '宁静',
      },
      park_stroll: {
        actionLabel: `在${b.name}吹风漫步`,
        stress: -18,
        mood: 14,
        social: 10,
        emotion: '舒展',
      },
      lake_tea: {
        actionLabel: `在${b.name}临湖品茗`,
        stress: -22,
        mood: 17,
        social: 14,
        emotion: '惬意',
      },
      night_lounge: {
        actionLabel: `在${b.name}听爵士放松`,
        stress: -22,
        mood: 18,
        social: socialStyle === 'extrovert' ? 22 : 8,
        emotion: '微醺',
      },
    };
    const fx = activityLabels[action.activity] ?? activityLabels.park_stroll!;
    agent.stamina = Math.min(100, agent.stamina + 18);
    applyMindImpulse(agent, {
      mood: fx.mood,
      stress: fx.stress,
      socialBattery: fx.social,
      emotion: fx.emotion,
    });
    agent.currentAction = fx.actionLabel;
    state.dirty.markUpsert('agents', agent.id);

    ctx.addMemory(agent, {
      kind: 'reflection',
      importance: 5,
      summary: `在「${b.name}」享受都市休闲时光（${fx.actionLabel}），压力消解，心情变得${fx.emotion}。`,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `${fx.actionLabel}完成！当前压力降至 ${agent.mind.stress}/100，心情「${agent.mind.moodLabel}」。`,
      serverTick: state.tick,
    };
  });

  // 10. Star City Moments Social Feed (`post_moment`)
  engine.registerActionHandler('post_moment', (ctx, agent, action) => {
    if (action.type !== 'post_moment') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型错误' };
    }
    const { state, worldTime } = ctx;
    const cleanContent = sanitizeWorldText(action.content, 140);
    const cleanMood = sanitizeWorldText(
      action.moodTag || agent.mind.currentEmotion || '都市日常',
      16,
    );
    if (cleanContent.length < 4) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '生活圈动态内容过短。',
        serverTick: state.tick,
      };
    }

    const district = getDistrictNameByCoords(agent.x, agent.z);
    state.recentCitizenMoments.push({
      id: state.idGen.next('mmt'),
      agentId: agent.id,
      agentName: agent.name,
      occupation: agent.occupation || agent.personality.archetype,
      content: cleanContent,
      moodTag: cleanMood,
      districtName: district.name,
      tick: state.tick,
      day: worldTime.day,
      hour: worldTime.hour,
    });
    if (state.recentCitizenMoments.length > 60) {
      state.recentCitizenMoments.splice(0, state.recentCitizenMoments.length - 60);
    }
    applyMindImpulse(agent, { mood: 6, stress: -4, emotion: cleanMood });
    agent.currentAction = `发布星城生活圈动态`;
    state.dirty.markUpsert('agents', agent.id);
    state.dirty.markMeta();

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已发布至《星城生活圈》：「${cleanContent.slice(0, 36)}」`,
      serverTick: state.tick,
    };
  });
}
