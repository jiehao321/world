import {
  CITY_DISTRICTS,
  WANTED_REPUTATION_THRESHOLD,
  classifyCityDistrict,
  getCityDistrictByWorldCoords,
  gridToWorld,
  resolveCitizenCivicProfile,
  type CityDistrictHeat,
  type CityDistrictId,
  type CityEconomyStats,
  type CityEventSummary,
  type CityLeaderboardEntry,
  type CityPulseSnapshot,
  type CityRelationEdge,
  type DailyNewspaperEdition,
  type DailyNewspaperStory,
  type MayorCandidateView,
  type MayorElectionState,
  type WorldTimeState,
} from '@world/shared';
import { type WorldRuntimeState } from './types.js';
import { buildUrbanEconomySnapshot } from './urban-economy.js';

export { classifyCityDistrict, getCityDistrictByWorldCoords as getDistrictNameByCoords };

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

  const activeCaravan = state.caravans.values().next().value;
  if (activeCaravan) {
    const dist = getCityDistrictByWorldCoords(activeCaravan.x, activeCaravan.z);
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

  const template =
    DAILY_ROTATION_EVENTS[(Math.max(1, worldTime.day) - 1) % DAILY_ROTATION_EVENTS.length]!;
  return {
    id: `evt_day_${worldTime.day}`,
    startedDay: worldTime.day,
    ...template,
  };
}

function getCandidatePlatform(archetype: string): string {
  if (/投行|金融|银行|商/.test(archetype)) return '减税促商：提振星城交易所流动性与银行券信用';
  if (/治安|法典|警/.test(archetype)) return '平安星城：强化街区监控哨塔、严惩破库与街头袭击';
  if (/建筑|规划|工坊/.test(archetype)) return '基建焕新：扩建恒温都市公寓与创客制造工坊';
  if (/主厨|烘焙|轻食/.test(archetype)) return '民生暖城：保障寒潮期暖炉餐车与平价可颂供应';
  if (/记者|主编|学者/.test(archetype)) return '透明共治：公开每日城政财报，推动跨商会和解契约';
  if (/贵金属|矿|铸币/.test(archetype)) return '硬通货本位：提升铸币局产能，稳固星元币值';
  return '开放繁荣：欢迎新居民与外部 Agent 共建像素星城';
}

export function buildMayorElectionState(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
  leaderboard: readonly CityLeaderboardEntry[],
): MayorElectionState {
  const termNumber = Math.floor(Math.max(0, worldTime.day - 1) / 7) + 1;
  const lastElectionDay = (termNumber - 1) * 7 + 1;
  const nextElectionDay = termNumber * 7 + 1;

  const eligible = leaderboard.filter((e) => !e.wanted && e.status !== 'dead').slice(0, 4);
  const voteCounts = new Map<string, number>();
  for (const c of eligible) {
    voteCounts.set(c.agentId, 0);
  }

  let totalBallots = 0;
  for (const voter of state.agents.values()) {
    if (voter.status === 'dead' || eligible.length === 0) continue;
    let bestCand: CityLeaderboardEntry | null = null;
    let bestScore = -Infinity;
    for (const cand of eligible) {
      const candRec = state.agents.get(cand.agentId);
      const rel = voter.relationships.get(cand.agentId);
      const sameTribe = voter.tribeId !== null && candRec?.tribeId === voter.tribeId ? 32 : 0;
      const selfBonus = voter.id === cand.agentId ? 24 : 0;
      const score =
        selfBonus +
        sameTribe +
        (rel?.affinity ?? 0) * 0.9 +
        cand.reputation * 0.6 +
        cand.influenceScore * 0.14;
      if (score > bestScore) {
        bestScore = score;
        bestCand = cand;
      }
    }
    if (bestCand) {
      voteCounts.set(bestCand.agentId, (voteCounts.get(bestCand.agentId) ?? 0) + 1);
      totalBallots += 1;
    }
  }

  const candidates: MayorCandidateView[] = eligible
    .map((c) => ({
      agentId: c.agentId,
      name: c.name,
      archetype: c.archetype,
      tribeName: c.tribeName,
      votes: voteCounts.get(c.agentId) ?? 0,
      influenceScore: c.influenceScore,
      platform: getCandidatePlatform(c.archetype),
    }))
    .sort((a, b) => b.votes - a.votes || b.influenceScore - a.influenceScore);

  const winner = candidates[0] ?? null;

  return {
    termNumber,
    lastElectionDay,
    nextElectionDay,
    incumbentId: winner?.agentId ?? null,
    incumbentName: winner?.name ?? null,
    policySummary: winner ? winner.platform : '市政议会筹备中',
    totalBallots,
    candidates,
  };
}

export function buildPublicRelationGraph(state: WorldRuntimeState): CityRelationEdge[] {
  const edges: CityRelationEdge[] = [];
  const seen = new Set<string>();
  const pairKey = (a: string, b: string, kind: string): string =>
    a < b ? `${a}|${b}|${kind}` : `${b}|${a}|${kind}`;

  // 1. Active written contracts (gold edges)
  for (const c of state.contracts.values()) {
    if (c.status !== 'active' && c.status !== 'pending') continue;
    const key = pairKey(c.creditorId, c.debtorId, 'contract');
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      fromId: c.creditorId,
      fromName: c.creditorName,
      toId: c.debtorId,
      toName: c.debtorName,
      kind: 'contract',
      strength: 80,
      label: c.status === 'active' ? '履约合作' : '待签契约',
    });
  }

  const agents = Array.from(state.agents.values());
  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i]!;
    for (let j = i + 1; j < agents.length; j += 1) {
      const b = agents[j]!;
      const relAB = a.relationships.get(b.id)?.affinity ?? 0;
      const relBA = b.relationships.get(a.id)?.affinity ?? 0;
      const avgAff = Math.round((relAB + relBA) / 2);
      const sameTribe = a.tribeId !== null && a.tribeId === b.tribeId;

      const aWanted =
        a.aggressorUntilTick > state.tick || a.reputation <= WANTED_REPUTATION_THRESHOLD;
      const bWanted =
        b.aggressorUntilTick > state.tick || b.reputation <= WANTED_REPUTATION_THRESHOLD;
      const aWarden = /治安|法典|警/.test(a.personality.archetype);
      const bWarden = /治安|法典|警/.test(b.personality.archetype);
      const aRogue = /枭雄|独行|地下/.test(a.personality.archetype);
      const bRogue = /枭雄|独行|地下/.test(b.personality.archetype);

      if (avgAff <= -15 || (aWarden && (bWanted || bRogue)) || (bWarden && (aWanted || aRogue))) {
        const key = pairKey(a.id, b.id, 'rival');
        if (!seen.has(key)) {
          seen.add(key);
          edges.push({
            fromId: a.id,
            fromName: a.name,
            toId: b.id,
            toName: b.name,
            kind: 'rival',
            strength: Math.max(45, Math.abs(avgAff)),
            label: aWanted || bWanted ? '治安通缉' : avgAff <= -15 ? '公开交恶' : '暗中博弈',
          });
        }
      } else if (sameTribe || avgAff >= 4) {
        const key = pairKey(a.id, b.id, 'ally');
        if (!seen.has(key)) {
          seen.add(key);
          const tribeName =
            sameTribe && a.tribeId ? (state.tribes.get(a.tribeId)?.name ?? '同商会') : null;
          const relNote =
            a.relationships.get(b.id)?.note || b.relationships.get(a.id)?.note || '街区熟人';
          edges.push({
            fromId: a.id,
            fromName: a.name,
            toId: b.id,
            toName: b.name,
            kind: 'ally',
            strength: Math.max(45, Math.min(100, (sameTribe ? 70 : 38) + Math.max(0, avgAff) * 2)),
            label: tribeName ? `${tribeName}盟友` : relNote,
          });
        }
      }
    }
  }

  edges.sort((a, b) => b.strength - a.strength);
  return edges.slice(0, 18);
}

export function buildDailyNewspaper(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
  headlineEvent: CityEventSummary,
  leaderboard: readonly CityLeaderboardEntry[],
  election: MayorElectionState,
  economyStats: CityEconomyStats,
): DailyNewspaperEdition {
  const weatherLabels: Record<string, string> = {
    clear: '晴朗微风',
    cloudy: '多云舒适',
    rain: '阵雨微凉',
    blizzard: '极寒暴雪预警',
  };
  const weatherReport = `今日星城第 ${worldTime.day} 日，天气「${weatherLabels[worldTime.weather] ?? worldTime.weather}」，实测气温 ${worldTime.ambientTemp}°C。${
    worldTime.weather === 'blizzard'
      ? '市政呼吁居民优先进入恒温公寓与街头暖炉餐车，严防失温。'
      : '金融广场、商业步行街与中央公园均适宜逛街社交。'
  }`;

  const marketSummary = `星城交易所累计成交 ${economyStats.marketVolumeSilver} 星元银币（${economyStats.marketVolumeGold} 金币），当前生效商业契约 ${economyStats.activeContracts} 份，街角商铺在售货架 ${economyStats.activeShopListings} 项，市中心人气占比 ${economyStats.downtownPresencePct}%。`;

  const electionSummary = election.incumbentName
    ? `第 ${election.termNumber} 届市长暂由「${election.incumbentName}」领跑（${election.candidates[0]?.votes ?? 0}/${election.totalBallots} 票），施政纲领「${election.policySummary}」，下届换届投票将于第 ${election.nextElectionDay} 日开启。`
    : `第 ${election.termNumber} 届星城市长竞选筹备中，将于第 ${election.nextElectionDay} 日正式计票。`;

  const stories: DailyNewspaperStory[] = [];

  // Put real LLM citizen-authored《星城晨报》articles right on the front page!
  const recentNews = state.recentNewsArticles.slice(-4).reverse();
  for (const art of recentNews) {
    if (stories.length >= 3) break;
    stories.push({
      category: art.category,
      title: `【市民专稿·${art.authorName}】${art.headline}`,
      body: art.body,
    });
  }

  stories.push({
    category: headlineEvent.kind === 'alert' ? 'security' : 'headline',
    title: headlineEvent.title,
    body: headlineEvent.headline,
  });

  // Pull up to 4 real live chronicles (most recent first!) into the newspaper columns
  const recent = state.recentChronicles.slice(-12).reverse();
  for (const ch of recent) {
    if (stories.length >= 5) break;
    if (ch.category === 'birth' && recent.length > 5) continue;
    const cat: DailyNewspaperStory['category'] =
      ch.category === 'market' ||
      ch.category === 'trade' ||
      ch.category === 'bank' ||
      ch.category === 'caravan'
        ? 'economy'
        : ch.category === 'law' || ch.category === 'tribe'
          ? 'politics'
          : ch.category === 'combat' || ch.category === 'crime' || ch.category === 'death'
            ? 'security'
            : 'social';
    stories.push({
      category: cat,
      title: `[第${ch.day}日] ${ch.title}`,
      body: ch.detail,
    });
  }

  // Ensure a balanced 4-column front page even on fresh Day 1 using strictly real live city telemetry
  if (stories.length < 4) {
    stories.push({
      category: 'economy',
      title: '商业街现货开市，交易所实时挂单运转',
      body: `星城商业步行街目前在售货架 ${economyStats.activeShopListings} 项，主城区居民活跃占比 ${economyStats.downtownPresencePct}%，交易所累计成交 ${economyStats.marketVolumeSilver} 银币、生效契约 ${economyStats.activeContracts} 份。`,
    });
  }
  if (stories.length < 4) {
    const runnerUp = election.candidates[1];
    stories.push({
      category: 'politics',
      title: `第 ${election.termNumber} 届市长选情前瞻`,
      body:
        election.incumbentName && runnerUp
          ? `目前由「${election.incumbentName}」暂居领先，「${runnerUp.name}」（${runnerUp.archetype}）紧随其后。第 ${election.nextElectionDay} 日换届投票前，各方商会与街头声望竞争将决定市政走向。`
          : electionSummary,
    });
  }
  if (stories.length < 4) {
    const citizensSummary = leaderboard
      .slice(0, 3)
      .map((r) => `${r.name}（${r.districtName}）`)
      .join('、');
    stories.push({
      category: 'social',
      title: '星城街头巡礼：核心商圈与市民日常',
      body: `全城 ${state.agents.size} 位居民正在金融区、市政广场、商业街与中央公园自主活动，当前焦点人物包括 ${citizensSummary || '星城新居民'}，市民诊所与恒温公寓全天候开放。`,
    });
  }

  const topLeader = leaderboard[0];
  return {
    day: worldTime.day,
    issueNumber: worldTime.day,
    headline: `《星城晨报》第 ${worldTime.day} 期：${headlineEvent.title}`,
    subheadline: topLeader
      ? `风云榜首「${topLeader.name}」（影响力 ${topLeader.influenceScore}）领衔星城 ${state.agents.size} 位居民与 ${state.tribes.size} 家商会同城竞合`
      : `像素星城自主运转第 ${worldTime.day} 日实况播报`,
    weatherReport,
    marketSummary,
    electionSummary,
    stories,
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

  let activeShopListings = 0;
  let campfireCount = 0;
  for (const s of state.structures.values()) {
    ownedTotal.set(s.ownerId, (ownedTotal.get(s.ownerId) ?? 0) + 1);
    if (COMMERCE_BLUEPRINTS.has(s.blueprint)) {
      ownedCommerce.set(s.ownerId, (ownedCommerce.get(s.ownerId) ?? 0) + 1);
    }
    if (s.blueprint === 'campfire') campfireCount += 1;
    if (s.blueprint === 'shop_stall' && s.shopListings) {
      activeShopListings += s.shopListings.length;
    }
    const dId = classifyCityDistrict(s.gx, s.gz);
    districtStructCounts.set(dId, (districtStructCounts.get(dId) ?? 0) + 1);
  }

  const districtAgentCounts = new Map<CityDistrictId, number>();
  const rawEntries: Array<Omit<CityLeaderboardEntry, 'rank' | 'civicTitle'>> = [];
  let awakeTotal = 0;
  let downtownAwake = 0;

  for (const agent of state.agents.values()) {
    const dist = getCityDistrictByWorldCoords(agent.x, agent.z);
    if (agent.status !== 'dead') {
      districtAgentCounts.set(dist.id, (districtAgentCounts.get(dist.id) ?? 0) + 1);
    }
    if (agent.status === 'awake') {
      awakeTotal += 1;
      if (dist.id !== 'suburbs') downtownAwake += 1;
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
          agent.shiftsCompleted * 6 +
          structuresOwned * 18 +
          commerceStructures * 24 +
          (agent.tribeRole === 'leader' ? 35 : agent.tribeId ? 12 : 0) +
          (agent.status === 'awake' ? 10 : 0) -
          (wanted ? 60 : 0),
      ),
    );

    const civic = resolveCitizenCivicProfile(agent.name, agent.id, agent.personality.archetype);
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
      occupation: agent.occupation || agent.personality.archetype || civic.occupation,
      workBuildingId: agent.workBuildingId,
      homeBuildingId: agent.homeBuildingId,
      insideBuildingId: agent.insideBuildingId,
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

  let activeContractsCount = 0;
  for (const c of state.contracts.values()) {
    if (c.status === 'active' || c.status === 'pending') activeContractsCount += 1;
  }

  const economyStats: CityEconomyStats = {
    marketVolumeSilver: state.metrics.totalMarketVolumeSilver,
    marketVolumeGold: state.metrics.totalMarketVolumeGold,
    activeContracts: activeContractsCount,
    activeShopListings,
    campfireCount,
    downtownPresencePct: awakeTotal > 0 ? Math.round((downtownAwake / awakeTotal) * 100) : 0,
  };

  const headlineEvent = computeCityHeadlineEvent(state, worldTime);
  const election = buildMayorElectionState(state, worldTime, leaderboard);
  const relations = buildPublicRelationGraph(state);
  const newspaper = buildDailyNewspaper(
    state,
    worldTime,
    headlineEvent,
    leaderboard,
    election,
    economyStats,
  );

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
    relations,
    newspaper,
    election,
    economyStats,
    urbanEconomy: buildUrbanEconomySnapshot(state),
    recentMoments: state.recentCitizenMoments.slice(-30).reverse(),
    totals: {
      activeCitizens: state.agents.size,
      structures: state.structures.size,
      tribes: state.tribes.size,
      laws: state.laws.size,
      activeCaravans: state.caravans.size,
    },
  };
}
