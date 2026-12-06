import { type CityPulseSnapshot, type VisitorChatResponse } from '@world/shared';

const CONTACTS_STORAGE_KEY = 'world.visitor.contacts.v1';
const PREDICTIONS_STORAGE_KEY = 'world.observer.predictions.v1';

export interface VisitorContactRecord {
  agentId: string;
  name: string;
  archetype: string;
  traits: string[];
  chatCount: number;
  lastReply: string;
  lastDistrict: string;
  mood: 'warm' | 'neutral' | 'guarded' | 'hostile';
  gossipHints: string[];
  updatedAt: number;
}

export type PredictionCategory = 'mayor' | 'hot_district' | 'weather_alert';

export interface DailyPredictionPick {
  day: number;
  category: PredictionCategory;
  choiceKey: string;
  choiceLabel: string;
  status: 'pending' | 'won' | 'lost';
  resolvedDetail?: string;
}

export interface ObserverPredictionState {
  streak: number;
  bestStreak: number;
  totalWins: number;
  totalPlayed: number;
  picks: DailyPredictionPick[];
}

function safeReadStorage(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore private-mode or quota storage errors
  }
}

export function loadVisitorContacts(): VisitorContactRecord[] {
  const raw = safeReadStorage(CONTACTS_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: VisitorContactRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<VisitorContactRecord>;
      if (typeof rec.agentId !== 'string' || typeof rec.name !== 'string') continue;
      out.push({
        agentId: rec.agentId,
        name: rec.name,
        archetype: typeof rec.archetype === 'string' ? rec.archetype : '星城居民',
        traits: Array.isArray(rec.traits)
          ? rec.traits.filter((t): t is string => typeof t === 'string').slice(0, 6)
          : [],
        chatCount: typeof rec.chatCount === 'number' && rec.chatCount > 0 ? rec.chatCount : 1,
        lastReply: typeof rec.lastReply === 'string' ? rec.lastReply : '',
        lastDistrict: typeof rec.lastDistrict === 'string' ? rec.lastDistrict : '市中心',
        mood:
          rec.mood === 'warm' ||
          rec.mood === 'neutral' ||
          rec.mood === 'guarded' ||
          rec.mood === 'hostile'
            ? rec.mood
            : 'neutral',
        gossipHints: Array.isArray(rec.gossipHints)
          ? rec.gossipHints.filter((g): g is string => typeof g === 'string').slice(0, 4)
          : [],
        updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
      });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 24);
  } catch {
    return [];
  }
}

export function saveVisitorContacts(contacts: readonly VisitorContactRecord[]): void {
  safeWriteStorage(CONTACTS_STORAGE_KEY, JSON.stringify(contacts.slice(0, 24)));
}

export function upsertVisitorContact(
  prev: readonly VisitorContactRecord[],
  response: VisitorChatResponse,
): VisitorContactRecord[] {
  const existing = prev.find((c) => c.agentId === response.targetAgentId);
  const mergedTraits = Array.from(
    new Set([...(existing?.traits ?? []), ...(response.personaTraits ?? [])]),
  ).slice(0, 6);

  const nextGossip = [...(existing?.gossipHints ?? [])];
  if (response.gossipHint && response.gossipHint.trim().length > 0) {
    const cleanHint = response.gossipHint.trim();
    if (!nextGossip.includes(cleanHint)) {
      nextGossip.unshift(cleanHint);
    }
  }

  const updated: VisitorContactRecord = {
    agentId: response.targetAgentId,
    name: response.targetAgentName,
    archetype: response.targetArchetype,
    traits: mergedTraits,
    chatCount: (existing?.chatCount ?? 0) + 1,
    lastReply: response.reply,
    lastDistrict: response.districtName,
    mood: response.mood,
    gossipHints: nextGossip.slice(0, 4),
    updatedAt: Date.now(),
  };

  const next = [updated, ...prev.filter((c) => c.agentId !== response.targetAgentId)].slice(0, 24);
  saveVisitorContacts(next);
  return next;
}

const DEFAULT_PREDICTION_STATE: ObserverPredictionState = {
  streak: 0,
  bestStreak: 0,
  totalWins: 0,
  totalPlayed: 0,
  picks: [],
};

export function loadObserverPredictions(): ObserverPredictionState {
  const raw = safeReadStorage(PREDICTIONS_STORAGE_KEY);
  if (!raw) return DEFAULT_PREDICTION_STATE;
  try {
    const parsed = JSON.parse(raw) as Partial<ObserverPredictionState>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREDICTION_STATE;
    const picks = Array.isArray(parsed.picks)
      ? parsed.picks
          .filter(
            (p): p is DailyPredictionPick =>
              Boolean(p) &&
              typeof p === 'object' &&
              typeof (p as DailyPredictionPick).day === 'number' &&
              typeof (p as DailyPredictionPick).choiceKey === 'string' &&
              typeof (p as DailyPredictionPick).choiceLabel === 'string',
          )
          .slice(0, 14)
      : [];
    return {
      streak: typeof parsed.streak === 'number' ? parsed.streak : 0,
      bestStreak: typeof parsed.bestStreak === 'number' ? parsed.bestStreak : 0,
      totalWins: typeof parsed.totalWins === 'number' ? parsed.totalWins : 0,
      totalPlayed: typeof parsed.totalPlayed === 'number' ? parsed.totalPlayed : 0,
      picks,
    };
  } catch {
    return DEFAULT_PREDICTION_STATE;
  }
}

export function saveObserverPredictions(state: ObserverPredictionState): void {
  safeWriteStorage(PREDICTIONS_STORAGE_KEY, JSON.stringify(state));
}

export function settlePredictionsAgainstPulse(
  state: ObserverPredictionState,
  pulse: CityPulseSnapshot,
): ObserverPredictionState {
  let changed = false;
  let streak = state.streak;
  let bestStreak = state.bestStreak;
  let totalWins = state.totalWins;
  let totalPlayed = state.totalPlayed;

  const hottestDistrict = [...pulse.districts].sort((a, b) => b.citizenCount - a.citizenCount)[0];
  const isStorm = pulse.weather === 'rain' || pulse.weather === 'blizzard';
  const currentMayorId = pulse.mayor?.agentId ?? '';

  const picks: DailyPredictionPick[] = state.picks.map((pick) => {
    if (pick.status !== 'pending' || pick.day >= pulse.day) {
      return pick;
    }
    changed = true;
    totalPlayed += 1;

    let won = false;
    let resolvedDetail = '';

    if (pick.category === 'mayor') {
      won = currentMayorId !== '' && pick.choiceKey === currentMayorId;
      resolvedDetail = pulse.mayor
        ? `第 ${pulse.day} 日领跑者：${pulse.mayor.name}`
        : '暂无市长领跑';
    } else if (pick.category === 'hot_district') {
      won = Boolean(hottestDistrict && hottestDistrict.id === pick.choiceKey);
      resolvedDetail = hottestDistrict
        ? `最热街区：${hottestDistrict.name}（${hottestDistrict.citizenCount} 人）`
        : '街区统计中';
    } else {
      won = pick.choiceKey === (isStorm ? 'storm' : 'calm');
      resolvedDetail = isStorm
        ? `实测遭遇降雨/寒潮（${pulse.ambientTemp}°C）`
        : `实测天气平稳（${pulse.ambientTemp}°C）`;
    }

    if (won) {
      totalWins += 1;
      streak += 1;
      if (streak > bestStreak) bestStreak = streak;
    } else {
      streak = 0;
    }

    return {
      ...pick,
      status: won ? 'won' : 'lost',
      resolvedDetail,
    };
  });

  if (!changed) return state;

  const next: ObserverPredictionState = {
    streak,
    bestStreak,
    totalWins,
    totalPlayed,
    picks,
  };
  saveObserverPredictions(next);
  return next;
}

export function placeDailyPrediction(
  state: ObserverPredictionState,
  day: number,
  category: PredictionCategory,
  choiceKey: string,
  choiceLabel: string,
): ObserverPredictionState {
  // Replace existing pending pick for the same day if re-selected before settlement
  const filtered = state.picks.filter((p) => !(p.day === day && p.status === 'pending'));
  const newPick: DailyPredictionPick = {
    day,
    category,
    choiceKey,
    choiceLabel,
    status: 'pending',
  };
  const next: ObserverPredictionState = {
    ...state,
    picks: [newPick, ...filtered].slice(0, 14),
  };
  saveObserverPredictions(next);
  return next;
}

export function getObserverBadge(state: ObserverPredictionState): { title: string; tone: string } {
  if (state.bestStreak >= 5 || state.totalWins >= 8) {
    return { title: '星城传奇先知', tone: 'gold' };
  }
  if (state.bestStreak >= 3 || state.totalWins >= 4) {
    return { title: '首席都市观察家', tone: 'cyan' };
  }
  if (state.totalWins >= 1) {
    return { title: '见习星城评论员', tone: 'emerald' };
  }
  return { title: '星城街头观察员', tone: 'muted' };
}
