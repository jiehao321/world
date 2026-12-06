import {
  WANTED_REPUTATION_THRESHOLD,
  gridToWorld,
  worldToGrid,
  type CityDistrictHeat,
  type CityDistrictId,
  type CityEventSummary,
  type CityLeaderboardEntry,
  type CityPulseSnapshot,
  type WorldTimeState,
} from '@world/shared';
import { type WorldRuntimeState } from './types.js';

export interface DistrictMeta {
  readonly id: CityDistrictId;
  readonly name: string;
  readonly centerGx: number;
  readonly centerGz: number;
}

export const CITY_DISTRICTS: readonly DistrictMeta[] = [
  { id: 'financial', name: '金融中心', centerGx: 24, centerGz: 24 },
  { id: 'municipal', name: '市政医疗区', centerGx: 39, centerGz: 24 },
  { id: 'commercial', name: '商业步行街', centerGx: 24, centerGz: 39 },
  { id: 'park', name: '中央公园', centerGx: 39, centerGz: 39 },
  { id: 'suburbs', name: '梧桐住宅与运河区', centerGx: 52, centerGz: 26 },
];

const DISTRICT_NAMES: Record<CityDistrictId, string> = {
  financial: '金融中心',
  municipal: '市政医疗区',
  commercial: '商业步行街',
  park: '中央公园',
  suburbs: '梧桐住宅与运河区',
};

export function classifyCityDistrict(gx: number, gz: number): CityDistrictId {
  if (gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48) {
    if (gx <= 31 && gz <= 31) return 'financial';
    if (gx > 31 && gz <= 31) return 'municipal';
    if (gx <= 31 && gz > 31) return 'commercial';
    return 'park';
  }
  return 'suburbs';
}

export function getDistrictNameByCoords(
  x: number,
  z: number,
): {
  id: CityDistrictId;
  name: string;
} {
  const { gx, gz } = worldToGrid(x, z);
  const id = classifyCityDistrict(gx, gz);
  return { id, name: DISTRICT_NAMES[id] };
}

const DAILY_ROTATION_EVENTS: ReadonlyArray<Omit<CityEventSummary, 'id' | 'startedDay'>> = [
  {
    kind: 'boom',
    title: '星城金融峰会',
    headline: '金融中心银行与交易所人气升温，投行家与创业者齐聚中央环岛北侧洽谈合作。',
    districtId: 'financial',
    districtName: '金融中心',
    effectHint: '推荐前往西北金融广场围观商业谈判与挂单行情',
  },
  {
    kind: 'festival',
    title: '商业街美食夜市',
    headline: '西南步行街可颂烘焙坊、甜品屋与街头餐车全线飘香，市民午后与傍晚络绎不绝。',
    districtId: 'commercial',
    districtName: '商业步行街',
    effectHint: '商业高街餐饮社交活跃，适合化身逛街与居民搭讪聊天',
  },
  {
    kind: 'festival',
    title: '中央公园绿茵嘉年华',
    headline: '东南中央公园镜湖与足球场成为今日休闲焦点，居民纷纷在湖畔散步结伴。',
    districtId: 'park',
    districtName: '中央公园',
    effectHint: '前往中央公园镜湖与运动场，偶遇休闲漫步的 AI 市民',
  },
  {
    kind: 'civic',
    title: '市政公开听证日',
    headline: '市政医疗区与钟楼广场热议街区秩序、商铺税率与市民公约，立法派格外活跃。',
    districtId: 'municipal',
    districtName: '市政医疗区',
    effectHint: '关注市政广场法案公示屏与治安哨塔动态',
  },
  {
    kind: 'market',
    title: '梧桐社区创业周',
    headline: '外环梧桐住宅区与创客工坊掀起扩建热潮，建材木料与合金钢材需求走强。',
    districtId: 'suburbs',
    districtName: '梧桐住宅与运河区',
    effectHint: '外环街区与交易所建材供需波动加剧',
  },
];

export function computeCityHeadlineEvent(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
): CityEventSummary {
  // 1. Live Blizzard Emergency takes top priority!
  if (worldTime.weather === 'blizzard') {
    return {
      id: `evt_blizzard_d${worldTime.day}`,
      kind: 'alert',
      title: '寒潮暴雪供暖一级响应',
      headline: `星城遭遇 ${worldTime.ambientTemp}°C 极寒暴雪！居民正涌向街头暖炉餐车与恒温公寓避寒，防寒物资紧俏。`,
      districtId: 'commercial',
      districtName: '商业步行街',
      startedDay: worldTime.day,
      effectHint: '暴雪期间街头体温快速下降，暖炉燃料与防寒大衣价值飙升',
    };
  }

  // 2. Active Wanted Criminal / Street Security Alert
  let wantedName: string | null = null;
  for (const agent of state.agents.values()) {
    if (
      agent.status === 'awake' &&
      (agent.aggressorUntilTick > state.tick || agent.reputation <= WANTED_REPUTATION_THRESHOLD)
    ) {
      wantedName = agent.name;
      break;
    }
  }
  if (wantedName) {
    return {
      id: `evt_wanted_d${worldTime.day}`,
      kind: 'alert',
      title: '星城治安严打警戒令',
      headline: `警署与治安监控哨塔已锁定危险分子「${wantedName}」，请商业街商户锁好仓储便利店并注意防卫！`,
      districtId: 'municipal',
      districtName: '市政医疗区',
      startedDay: worldTime.day,
      effectHint: '治安哨塔将自动反制通缉目标，守法市民举报可获声誉奖励',
    };
  }

  // 3. Active Express Caravan Sale
  const activeCaravan = state.caravans.values().next().value;
  if (activeCaravan) {
    const dist = getDistrictNameByCoords(activeCaravan.x, activeCaravan.z);
    return {
      id: `evt_caravan_${activeCaravan.id}`,
      kind: 'market',
      title: `跨境商车「${activeCaravan.name}」特卖`,
      headline: `${activeCaravan.name} 已停靠${dist.name}，高价回购富余建材并限量供应极地鹅绒冲锋衣与热咖能量餐！`,
      districtId: dist.id,
      districtName: dist.name,
      startedDay: worldTime.day,
      effectHint: '星城价格锚点商车限时停留，商家正加速前往套利',
    };
  }

  // 4. Deterministic Daily Urban Life Rotation
  const template =
    DAILY_ROTATION_EVENTS[(Math.max(1, worldTime.day) - 1) % DAILY_ROTATION_EVENTS.length]!;
  return {
    id: `evt_day_${worldTime.day}`,
    startedDay: worldTime.day,
    ...template,
  };
}

const COMMERCE_BLUEPRINTS = new Set(['shop_stall', 'market_hall', 'bank', 'mint', 'treasury']);

/**
 * Builds a strictly REDACTED public metropolis pulse snapshot (zero private wallet/inventory/thought leak!).
 */
export function buildCityPulseSnapshot(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
): CityPulseSnapshot {
  const ownedTotal = new Map<string, number>();
  const ownedCommerce = new Map<string, number>();
  const districtStructCounts = new Map<CityDistrictId, number>();

  for (const s of state.structures.values()) {
    ownedTotal.set(s.ownerId, (ownedTotal.get(s.ownerId) ?? 0) + 1);
    if (COMMERCE_BLUEPRINTS.has(s.blueprint)) {
      ownedCommerce.set(s.ownerId, (ownedCommerce.get(s.ownerId) ?? 0) + 1);
    }
    const dId = classifyCityDistrict(s.gx, s.gz);
    districtStructCounts.set(dId, (districtStructCounts.get(dId) ?? 0) + 1);
  }

  const districtAgentCounts = new Map<CityDistrictId, number>();
  const rawEntries: Array<Omit<CityLeaderboardEntry, 'rank' | 'civicTitle'>> = [];

  for (const agent of state.agents.values()) {
    const dist = getDistrictNameByCoords(agent.x, agent.z);
    if (agent.status !== 'dead') {
      districtAgentCounts.set(dist.id, (districtAgentCounts.get(dist.id) ?? 0) + 1);
    }

    const structuresOwned = ownedTotal.get(agent.id) ?? 0;
    const commerceStructures = ownedCommerce.get(agent.id) ?? 0;
    const tribe = agent.tribeId ? (state.tribes.get(agent.tribeId) ?? null) : null;
    const wanted =
      agent.aggressorUntilTick > state.tick || agent.reputation <= WANTED_REPUTATION_THRESHOLD;

    const influenceScore = Math.max(
      0,
      Math.round(
        50 +
          agent.reputation * 2 +
          structuresOwned * 18 +
          commerceStructures * 24 +
          (agent.tribeRole === 'leader' ? 35 : agent.tribeId ? 12 : 0) +
          (agent.status === 'awake' ? 10 : 0) -
          (wanted ? 60 : 0),
      ),
    );

    rawEntries.push({
      agentId: agent.id,
      name: agent.name,
      archetype: agent.personality.archetype,
      status: agent.status,
      tribeName: tribe?.name ?? null,
      districtName: dist.name,
      reputation: agent.reputation,
      structuresOwned,
      commerceStructures,
      influenceScore,
      wanted,
    });
  }

  rawEntries.sort((a, b) => {
    if (b.influenceScore !== a.influenceScore) return b.influenceScore - a.influenceScore;
    if (b.reputation !== a.reputation) return b.reputation - a.reputation;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const topMayorCandidate = rawEntries.find((e) => !e.wanted && e.status !== 'dead') ?? null;

  const leaderboard: CityLeaderboardEntry[] = rawEntries.map((entry, idx) => {
    let civicTitle = entry.archetype;
    if (entry.wanted) {
      civicTitle = '街头通缉犯';
    } else if (topMayorCandidate && entry.agentId === topMayorCandidate.agentId) {
      civicTitle = '星城市长';
    } else if (entry.commerceStructures >= 2) {
      civicTitle = '星城商业大亨';
    } else if (entry.structuresOwned >= 3) {
      civicTitle = '街区地产大户';
    } else if (entry.reputation >= 15) {
      civicTitle = '星城模范市民';
    }
    return {
      ...entry,
      rank: idx + 1,
      civicTitle,
    };
  });

  const districts: CityDistrictHeat[] = CITY_DISTRICTS.map((d) => {
    const wp = gridToWorld(d.centerGx, d.centerGz);
    return {
      id: d.id,
      name: d.name,
      citizenCount: districtAgentCounts.get(d.id) ?? 0,
      structureCount: districtStructCounts.get(d.id) ?? 0,
      centerX: wp.x,
      centerZ: wp.z,
    };
  });

  const headlineEvent = computeCityHeadlineEvent(state, worldTime);

  return {
    day: worldTime.day,
    hour: worldTime.hour,
    phase: worldTime.phase,
    weather: worldTime.weather,
    ambientTemp: worldTime.ambientTemp,
    mayor: topMayorCandidate
      ? {
          agentId: topMayorCandidate.agentId,
          name: topMayorCandidate.name,
          archetype: topMayorCandidate.archetype,
          tribeName: topMayorCandidate.tribeName,
          influenceScore: topMayorCandidate.influenceScore,
        }
      : null,
    headlineEvent,
    leaderboard,
    districts,
    totals: {
      activeCitizens: state.agents.size,
      structures: state.structures.size,
      tribes: state.tribes.size,
      laws: state.laws.size,
      activeCaravans: state.caravans.size,
    },
  };
}
