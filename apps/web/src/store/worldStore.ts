import {
  DEFAULT_CONTINENT_ID,
  MARKET_PUBLIC_DELAY_SEC,
  OBSERVER_DELAY_SEC,
  WORLD_PROTOCOL_VERSION,
  type CaravanEntity,
  type ChronicleEntry,
  type CombatEffect,
  type CurrencyCoinId,
  type ItemId,
  type LawEntity,
  type OwnerAgentDetail,
  type PublicAgentSummary,
  type PublicLootBagSummary,
  type PublicMarketTick,
  type PublicStructureSummary,
  type ResourceNode,
  type SpeechBubble,
  type TerrainSummary,
  type TribeEntity,
  type WorldInitPayload,
  type WorldTickPayload,
  type WorldTimeState,
} from '@world/shared';

export type SelectedEntity =
  | { kind: 'agent'; id: string }
  | { kind: 'structure'; id: string }
  | { kind: 'building'; id: string; linkedStructureId?: string | null }
  | { kind: 'caravan'; id: string }
  | { kind: 'loot'; id: string };

export interface WorldState {
  initialized: boolean;
  protocolVersion: string;
  continentId: string;
  frameSeq: number;
  delaySec: number;
  marketDelaySec: number;
  terrain: TerrainSummary | null;
  worldTime: WorldTimeState;
  agents: Map<string, PublicAgentSummary>;
  resources: Map<string, ResourceNode>;
  structures: Map<string, PublicStructureSummary>;
  lootBags: Map<string, PublicLootBagSummary>;
  caravans: Map<string, CaravanEntity>;
  tribes: Map<string, TribeEntity>;
  laws: Map<string, LawEntity>;
  marketTicks: PublicMarketTick[];
  chronicles: ChronicleEntry[];
  speeches: SpeechBubble[];
  combatEffects: CombatEffect[];
  ownerDetails: Map<string, OwnerAgentDetail>;
  ownerTicks: Map<string, number>;
}

const MAX_LIVE_CHRONICLES = 300;
const MAX_MARKET_TICKS = 1000;

export function createInitialWorldState(): WorldState {
  return {
    initialized: false,
    protocolVersion: WORLD_PROTOCOL_VERSION,
    continentId: DEFAULT_CONTINENT_ID,
    frameSeq: 0,
    delaySec: OBSERVER_DELAY_SEC,
    marketDelaySec: MARKET_PUBLIC_DELAY_SEC,
    terrain: null,
    worldTime: {
      tick: 0,
      day: 1,
      hour: 8,
      phase: 'day',
      weather: 'clear',
      ambientTemp: 18,
    },
    agents: new Map(),
    resources: new Map(),
    structures: new Map(),
    lootBags: new Map(),
    caravans: new Map(),
    tribes: new Map(),
    laws: new Map(),
    marketTicks: [],
    chronicles: [],
    speeches: [],
    combatEffects: [],
    ownerDetails: new Map(),
    ownerTicks: new Map(),
  };
}

function marketTickKey(m: PublicMarketTick): string {
  return `${m.marketStructureId}|${m.item}|${m.currency}|${m.day}`;
}

export function mergeMarketTicks(
  existing: readonly PublicMarketTick[],
  incoming: readonly PublicMarketTick[],
): PublicMarketTick[] {
  if (incoming.length === 0) {
    return [...existing];
  }
  const byKey = new Map<string, PublicMarketTick>();
  for (const item of existing) {
    byKey.set(marketTickKey(item), item);
  }
  for (const item of incoming) {
    const key = marketTickKey(item);
    const prev = byKey.get(key);
    if (!prev || item.tick >= prev.tick) {
      byKey.set(key, { ...item });
    }
  }
  const merged = Array.from(byKey.values()).sort((a, b) => a.tick - b.tick);
  return merged.length > MAX_MARKET_TICKS ? merged.slice(merged.length - MAX_MARKET_TICKS) : merged;
}

export function mergeChronicles(
  existing: readonly ChronicleEntry[],
  incoming: readonly ChronicleEntry[],
  maxEntries = MAX_LIVE_CHRONICLES,
): ChronicleEntry[] {
  if (incoming.length === 0) {
    return [...existing];
  }
  const byId = new Map<string, ChronicleEntry>();
  for (const entry of existing) {
    byId.set(entry.id, entry);
  }
  for (const entry of incoming) {
    byId.set(entry.id, { ...entry, actorIds: [...entry.actorIds] });
  }
  const sorted = Array.from(byId.values()).sort((a, b) => {
    if (b.tick !== a.tick) return b.tick - a.tick;
    return b.id.localeCompare(a.id);
  });
  return sorted.slice(0, maxEntries);
}

export function applyWorldInit(state: WorldState, payload: WorldInitPayload): WorldState {
  const agents = new Map<string, PublicAgentSummary>();
  for (const a of payload.agents) {
    agents.set(a.id, a);
  }

  const resources = new Map<string, ResourceNode>();
  for (const r of payload.resources) {
    resources.set(r.id, r);
  }

  const structures = new Map<string, PublicStructureSummary>();
  for (const s of payload.structures) {
    structures.set(s.id, s);
  }

  const lootBags = new Map<string, PublicLootBagSummary>();
  for (const bag of payload.lootBags) {
    lootBags.set(bag.id, bag);
  }

  const caravans = new Map<string, CaravanEntity>();
  for (const c of payload.caravans) {
    caravans.set(c.id, c);
  }

  const tribes = new Map<string, TribeEntity>();
  for (const t of payload.tribes) {
    tribes.set(t.id, t);
  }

  const laws = new Map<string, LawEntity>();
  for (const l of payload.laws) {
    laws.set(l.id, l);
  }

  // Keep owner details & ticks only for agents still existing in this snapshot
  const ownerDetails = new Map<string, OwnerAgentDetail>();
  const ownerTicks = new Map<string, number>();
  for (const [id, detail] of state.ownerDetails.entries()) {
    if (agents.has(id)) {
      ownerDetails.set(id, detail);
      const prevTick = state.ownerTicks.get(id);
      if (prevTick !== undefined) {
        ownerTicks.set(id, prevTick);
      }
    }
  }

  return {
    initialized: true,
    protocolVersion: payload.protocolVersion,
    continentId: payload.continentId,
    frameSeq: payload.frameSeq,
    delaySec: payload.delaySec,
    marketDelaySec: payload.marketDelaySec,
    terrain: payload.terrain,
    worldTime: { ...payload.worldTime },
    agents,
    resources,
    structures,
    lootBags,
    caravans,
    tribes,
    laws,
    marketTicks: mergeMarketTicks([], payload.marketTicks),
    chronicles: mergeChronicles([], payload.chronicles),
    speeches: payload.speeches.map((s) => ({ ...s })),
    combatEffects: [],
    ownerDetails,
    ownerTicks,
  };
}

export function applyWorldTick(state: WorldState, payload: WorldTickPayload): WorldState {
  const agents = new Map(state.agents);
  const ownerDetails = new Map(state.ownerDetails);
  const ownerTicks = new Map(state.ownerTicks);
  for (const removeId of payload.agentsDelta.removeIds) {
    agents.delete(removeId);
    ownerDetails.delete(removeId);
    ownerTicks.delete(removeId);
  }
  for (const agent of payload.agentsDelta.upsert) {
    agents.set(agent.id, agent);
  }

  const structures = new Map(state.structures);
  for (const removeId of payload.structuresDelta.removeIds) {
    structures.delete(removeId);
  }
  for (const structure of payload.structuresDelta.upsert) {
    structures.set(structure.id, structure);
  }

  let resources = state.resources;
  if (payload.resourcesDelta.length > 0) {
    resources = new Map(state.resources);
    for (const delta of payload.resourcesDelta) {
      const existing = resources.get(delta.id);
      if (existing) {
        resources.set(delta.id, { ...existing, amount: delta.amount });
      }
    }
  }

  const lootBags = new Map(state.lootBags);
  for (const removeId of payload.lootBagsDelta.removeIds) {
    lootBags.delete(removeId);
  }
  for (const bag of payload.lootBagsDelta.upsert) {
    lootBags.set(bag.id, bag);
  }

  const caravans = new Map(state.caravans);
  for (const removeId of payload.caravansDelta.removeIds) {
    caravans.delete(removeId);
  }
  for (const caravan of payload.caravansDelta.upsert) {
    caravans.set(caravan.id, caravan);
  }

  let tribes = state.tribes;
  if (payload.tribes !== undefined) {
    tribes = new Map();
    for (const t of payload.tribes) {
      tribes.set(t.id, t);
    }
  }

  let laws = state.laws;
  if (payload.laws !== undefined) {
    laws = new Map();
    for (const l of payload.laws) {
      laws.set(l.id, l);
    }
  }

  return {
    ...state,
    frameSeq: payload.frameSeq,
    delaySec: payload.delaySec,
    worldTime: { ...payload.worldTime },
    agents,
    resources,
    structures,
    lootBags,
    caravans,
    tribes,
    laws,
    marketTicks: mergeMarketTicks(state.marketTicks, payload.marketTicks),
    chronicles: mergeChronicles(state.chronicles, payload.newChronicles),
    speeches: payload.speeches.map((s) => ({ ...s })),
    combatEffects: payload.combatEffects.map((e) => ({ ...e })),
    ownerDetails,
    ownerTicks,
  };
}

export function applyOwnerDetail(
  state: WorldState,
  detail: OwnerAgentDetail,
  ownerTick?: number,
): WorldState {
  const ownerDetails = new Map(state.ownerDetails);
  ownerDetails.set(detail.id, detail);
  let ownerTicks = state.ownerTicks;
  if (ownerTick !== undefined) {
    ownerTicks = new Map(state.ownerTicks);
    ownerTicks.set(detail.id, ownerTick);
  }
  return {
    ...state,
    ownerDetails,
    ownerTicks,
  };
}

export interface CitizenCounts {
  total: number;
  awake: number;
  sleeping: number;
  soul: number;
  dead: number;
}

export function getCitizenCounts(agents: ReadonlyMap<string, PublicAgentSummary>): CitizenCounts {
  const counts: CitizenCounts = { total: 0, awake: 0, sleeping: 0, soul: 0, dead: 0 };
  for (const agent of agents.values()) {
    counts.total += 1;
    if (agent.status === 'awake') counts.awake += 1;
    else if (agent.status === 'sleeping') counts.sleeping += 1;
    else if (agent.status === 'soul') counts.soul += 1;
    else if (agent.status === 'dead') counts.dead += 1;
  }
  return counts;
}

export function formatWorldClock(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const hh = Math.floor(normalized);
  const mm = Math.floor((normalized - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export interface MarketTrendPoint {
  day: number;
  tick: number;
  avgPrice: number;
  lastPrice: number;
  volume: number;
  tradeCount: number;
}

export interface MarketItemSummary {
  item: ItemId;
  currency: CurrencyCoinId;
  latestPrice: number;
  previousPrice: number | null;
  changePct: number | null;
  totalVolume: number;
  totalTrades: number;
  highPrice: number;
  lowPrice: number;
  points: MarketTrendPoint[];
}

/**
 * Aggregates delayed public market ticks by `(item, currency)` across days for SVG trend charts.
 * Combines volume-weighted average price when multiple market halls trade the same item on a day.
 */
export function aggregateMarketSeries(
  ticks: readonly PublicMarketTick[],
  options: { currency?: CurrencyCoinId; marketStructureId?: string } = {},
): MarketItemSummary[] {
  const grouped = new Map<
    string,
    {
      item: ItemId;
      currency: CurrencyCoinId;
      byDay: Map<
        number,
        {
          day: number;
          latestTick: number;
          weightedPriceSum: number;
          volume: number;
          tradeCount: number;
          lastPrice: number;
        }
      >;
    }
  >();

  for (const entry of ticks) {
    if (options.currency && entry.currency !== options.currency) continue;
    if (options.marketStructureId && entry.marketStructureId !== options.marketStructureId)
      continue;

    const key = `${entry.item}|${entry.currency}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { item: entry.item, currency: entry.currency, byDay: new Map() };
      grouped.set(key, bucket);
    }
    const prev = bucket.byDay.get(entry.day);
    if (!prev) {
      bucket.byDay.set(entry.day, {
        day: entry.day,
        latestTick: entry.tick,
        weightedPriceSum: entry.avgPrice * Math.max(1, entry.volume),
        volume: entry.volume,
        tradeCount: entry.tradeCount,
        lastPrice: entry.lastPrice,
      });
    } else {
      prev.weightedPriceSum += entry.avgPrice * Math.max(1, entry.volume);
      prev.volume += entry.volume;
      prev.tradeCount += entry.tradeCount;
      if (entry.tick >= prev.latestTick) {
        prev.latestTick = entry.tick;
        prev.lastPrice = entry.lastPrice;
      }
    }
  }

  const summaries: MarketItemSummary[] = [];
  for (const bucket of grouped.values()) {
    const points: MarketTrendPoint[] = Array.from(bucket.byDay.values())
      .sort((a, b) => a.day - b.day)
      .map((d) => ({
        day: d.day,
        tick: d.latestTick,
        avgPrice: Number((d.weightedPriceSum / Math.max(1, d.volume)).toFixed(2)),
        lastPrice: d.lastPrice,
        volume: d.volume,
        tradeCount: d.tradeCount,
      }));
    if (points.length === 0) continue;

    let totalVolume = 0;
    let totalTrades = 0;
    let highPrice = -Infinity;
    let lowPrice = Infinity;
    for (const p of points) {
      totalVolume += p.volume;
      totalTrades += p.tradeCount;
      if (p.avgPrice > highPrice) highPrice = p.avgPrice;
      if (p.avgPrice < lowPrice) lowPrice = p.avgPrice;
    }

    const latest = points[points.length - 1]!;
    const prev = points.length >= 2 ? (points[points.length - 2] ?? null) : null;
    const changePct =
      prev && prev.avgPrice > 0
        ? Number((((latest.avgPrice - prev.avgPrice) / prev.avgPrice) * 100).toFixed(1))
        : null;

    summaries.push({
      item: bucket.item,
      currency: bucket.currency,
      latestPrice: latest.lastPrice,
      previousPrice: prev ? prev.avgPrice : null,
      changePct,
      totalVolume,
      totalTrades,
      highPrice: Number.isFinite(highPrice) ? highPrice : latest.avgPrice,
      lowPrice: Number.isFinite(lowPrice) ? lowPrice : latest.avgPrice,
      points,
    });
  }

  return summaries.sort((a, b) => b.totalVolume - a.totalVolume || a.item.localeCompare(b.item));
}
