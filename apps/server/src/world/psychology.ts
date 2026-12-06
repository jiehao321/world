import {
  sanitizeWorldText,
  type AgentMindState,
  type AgentPersonality,
  type CitizenChronotype,
  type CitizenSocialStyle,
  type CitizenSpendingStyle,
  type DayPhase,
} from '@world/shared';
import { countMatchingItems } from './inventory.js';
import { type ServerAgentRecord, type WorldExtensionContext } from './types.js';

const MBTI_POOL = [
  'INTJ',
  'ENFP',
  'ISTJ',
  'INFJ',
  'ENTP',
  'ISFP',
  'ESTJ',
  'INFP',
  'ESFJ',
  'ISTP',
  'ENFJ',
  'ENTJ',
] as const;

function deterministicHash(seedText: string): number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Ensures every citizen possesses a distinct, multi-dimensional psychological profile
 * (`mbti`, `chronotype`, `socialStyle`, `spendingStyle`, `speechStyle`, `coreValue`)
 * derived from their actual traits/temperament/archetype when not explicitly supplied.
 */
export function enrichCitizenPersonality(
  agentId: string,
  name: string,
  raw: AgentPersonality,
): AgentPersonality {
  const h = deterministicHash(`${agentId}:${name}:${raw.archetype}:${raw.temperament}`);
  const joined = `${raw.archetype} ${raw.temperament} ${raw.traits.join(' ')} ${raw.habits.join(' ')}`;

  let chronotype: CitizenChronotype = raw.chronotype ?? 'day_active';
  if (!raw.chronotype) {
    if (/深夜|夜猫|调酒|夜市|拉面|夜班|晚间/.test(joined)) {
      chronotype = 'night_owl';
    } else if (/晨|早起|烘焙|早班|晨跑|清晨/.test(joined)) {
      chronotype = 'early_bird';
    } else {
      const picks: readonly CitizenChronotype[] = ['early_bird', 'day_active', 'night_owl'];
      chronotype = picks[h % picks.length]!;
    }
  }

  let socialStyle: CitizenSocialStyle = raw.socialStyle ?? 'ambivert';
  if (!raw.socialStyle) {
    if (/健谈|热情|外向|社交|记者|顾问|公关|调酒/.test(joined)) {
      socialStyle = 'extrovert';
    } else if (/安静|内敛|独处|沉静|风控|工程|书|谨慎|克制/.test(joined)) {
      socialStyle = 'introvert';
    } else {
      const picks: readonly CitizenSocialStyle[] = ['introvert', 'ambivert', 'extrovert'];
      socialStyle = picks[(h >>> 3) % picks.length]!;
    }
  }

  let spendingStyle: CitizenSpendingStyle = raw.spendingStyle ?? 'balanced';
  if (!raw.spendingStyle) {
    if (/节俭|储蓄|精打细算|风控|务实|攒钱/.test(joined)) {
      spendingStyle = 'frugal';
    } else if (/享乐|美食|品味|时尚|小资|咖啡|微醺/.test(joined)) {
      spendingStyle = 'hedonist';
    } else if (/野心|进取|创业|交易|拼搏|效率/.test(joined)) {
      spendingStyle = 'ambitious';
    } else {
      const picks: readonly CitizenSpendingStyle[] = [
        'frugal',
        'balanced',
        'hedonist',
        'ambitious',
      ];
      spendingStyle = picks[(h >>> 6) % picks.length]!;
    }
  }

  let mbti = raw.mbti?.trim().toUpperCase();
  if (!mbti || mbti.length < 4) {
    if (socialStyle === 'introvert' && /分析|工程|风控|逻辑|数据/.test(joined)) {
      mbti = h % 2 === 0 ? 'INTJ' : 'ISTJ';
    } else if (socialStyle === 'extrovert' && /记者|采访|创意|社交/.test(joined)) {
      mbti = h % 2 === 0 ? 'ENFP' : 'ENTP';
    } else if (/医|药|护理|烘焙|花|温柔/.test(joined)) {
      mbti = socialStyle === 'extrovert' ? 'ESFJ' : 'INFJ';
    } else {
      mbti = MBTI_POOL[(h >>> 9) % MBTI_POOL.length]!;
    }
  }

  let speechStyle = raw.speechStyle?.trim();
  if (!speechStyle) {
    const styles = [
      '条理清晰、爱用具体细节和观察说话',
      '温和亲切、常留意街角的气味与天气变化',
      '直率干练、说话直奔主题不绕弯子',
      '带点冷幽默、喜欢调侃打工日常但内心热忱',
      '感性细腻、善于倾听并记住朋友提过的小事',
      '敏锐好奇、总爱追问背后的门道与来龙去脉',
    ] as const;
    speechStyle = styles[(h >>> 12) % styles.length]!;
  }

  let coreValue = raw.coreValue?.trim();
  if (!coreValue) {
    const values = [
      '靠专业手艺在星城站稳脚跟，过有尊严的生活',
      '用真实记录与公共讨论让城市变得更透明温暖',
      '追求工作与生活的平衡，珍惜三五知己的烟火日常',
      '积累信用与积蓄，拥有一套属于自己的理想居所',
      '探索前沿技术与商业机会，做城市运转的推动者',
    ] as const;
    coreValue = values[(h >>> 15) % values.length]!;
  }

  return {
    ...raw,
    traits: [...raw.traits],
    habits: [...raw.habits],
    mbti: sanitizeWorldText(mbti, 8),
    chronotype,
    socialStyle,
    spendingStyle,
    speechStyle: sanitizeWorldText(speechStyle, 60),
    coreValue: sanitizeWorldText(coreValue, 60),
  };
}

export function createInitialMindState(personality?: AgentPersonality): AgentMindState {
  const socialBattery =
    personality?.socialStyle === 'extrovert'
      ? 72
      : personality?.socialStyle === 'introvert'
        ? 84
        : 78;
  return {
    moodScore: 28,
    moodLabel: '初抵星城·期待满满',
    stress: 16,
    socialBattery,
    satisfaction: 62,
    currentEmotion: '期待',
  };
}

export function computeMoodLabel(
  mind: AgentMindState,
  hunger: number,
  stamina: number,
  isSleeping: boolean,
): string {
  if (isSleeping) return '甜美安眠中';
  if (hunger < 32) return '饥肠辘辘';
  if (stamina < 24) return '身心俱疲';
  if (mind.stress >= 72) return '焦虑紧绷';
  if (mind.stress >= 52) return '压力偏高';
  if (mind.socialBattery <= 22) return '渴望独处静心';
  if (mind.moodScore >= 55) return '神采奕奕';
  if (mind.moodScore >= 28) return '惬意充实';
  if (mind.moodScore >= 5) return '平静专注';
  if (mind.moodScore >= -20) return '略感倦怠';
  return '情绪低落';
}

/**
 * Computes deterministic circadian sleep duration in real seconds (35s..85s) so autonomous
 * citizens sleep through deep night and wake naturally in the morning according to chronotype!
 */
export function computeAutonomousSleepSeconds(
  hour: number,
  dt: number,
  chronotype: CitizenChronotype = 'day_active',
): number {
  const targetWakeHour = chronotype === 'early_bird' ? 6.3 : chronotype === 'night_owl' ? 8.6 : 7.4;
  let hoursUntilWake = targetWakeHour - hour;
  if (hoursUntilWake <= 0.6) {
    hoursUntilWake += 24;
  }
  // If taking a short daytime/evening power nap when exhausted, cap at ~3.8 game hours (~38s)
  if (hoursUntilWake > 9.5) {
    hoursUntilWake = 3.8;
  }
  // 1 game hour = DAY_DURATION_SECONDS (240) / 24 = 10s at timeScale=1
  const secPerGameHour = 10;
  const rawSec = hoursUntilWake * secPerGameHour;
  return Math.max(32, Math.min(88, Math.round(rawSec / Math.max(0.05, dt)) * dt));
}

export function applyMindImpulse(
  agent: ServerAgentRecord,
  delta: {
    mood?: number;
    stress?: number;
    socialBattery?: number;
    emotion?: string;
  },
): void {
  if (delta.mood !== undefined) {
    agent.mind.moodScore = Math.max(
      -100,
      Math.min(100, Math.round(agent.mind.moodScore + delta.mood)),
    );
  }
  if (delta.stress !== undefined) {
    agent.mind.stress = Math.max(0, Math.min(100, Math.round(agent.mind.stress + delta.stress)));
  }
  if (delta.socialBattery !== undefined) {
    agent.mind.socialBattery = Math.max(
      0,
      Math.min(100, Math.round(agent.mind.socialBattery + delta.socialBattery)),
    );
  }
  if (delta.emotion) {
    agent.mind.currentEmotion = sanitizeWorldText(delta.emotion, 16);
  }
  agent.mind.moodLabel = computeMoodLabel(
    agent.mind,
    agent.hunger,
    agent.stamina,
    agent.status === 'sleeping',
  );
}

/**
 * Advances continuous psychological dynamics (stress, social battery, life satisfaction, mood)
 * every simulation second based on personality traits, surroundings, housing, and physiological state.
 */
export function stepAgentMind(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  phase: DayPhase,
): void {
  const { state } = ctx;
  // Evaluate once every 20 ticks (2.0s) to keep 10Hz loop ultra-lightweight
  if ((state.tick + agent.id.charCodeAt(agent.id.length - 1)) % 20 !== 0) {
    return;
  }

  const isSleeping = agent.status === 'sleeping';
  const socialStyle = agent.personality.socialStyle ?? 'ambivert';
  const chronotype = agent.personality.chronotype ?? 'day_active';

  // Count nearby awake companions in the same building or within 8m on street
  let nearbyCompany = 0;
  for (const other of state.agents.values()) {
    if (other.id === agent.id || other.status !== 'awake') continue;
    if (agent.insideBuildingId && other.insideBuildingId === agent.insideBuildingId) {
      nearbyCompany += 1;
    } else if (
      !agent.insideBuildingId &&
      !other.insideBuildingId &&
      Math.hypot(other.x - agent.x, other.z - agent.z) <= 8
    ) {
      nearbyCompany += 1;
    }
  }

  if (isSleeping) {
    agent.mind.stress = Math.max(0, agent.mind.stress - 1.6);
    agent.mind.socialBattery = Math.min(100, agent.mind.socialBattery + 1.4);
    agent.mind.moodScore = Math.min(60, agent.mind.moodScore + 0.8);
  } else {
    // Hunger / exhaustion stress pressure
    if (agent.hunger < 35) {
      agent.mind.stress = Math.min(100, agent.mind.stress + 0.9);
      agent.mind.moodScore = Math.max(-100, agent.mind.moodScore - 1.2);
    }
    if (agent.stamina < 25) {
      agent.mind.stress = Math.min(100, agent.mind.stress + 0.7);
    }

    // Social battery dynamics shaped by introvert vs extrovert!
    if (nearbyCompany >= 2) {
      if (socialStyle === 'introvert') {
        agent.mind.socialBattery = Math.max(5, agent.mind.socialBattery - 0.8);
      } else if (socialStyle === 'extrovert') {
        agent.mind.socialBattery = Math.min(100, agent.mind.socialBattery + 0.9);
      }
    } else if (nearbyCompany === 0) {
      if (socialStyle === 'introvert') {
        agent.mind.socialBattery = Math.min(100, agent.mind.socialBattery + 0.9);
      } else if (socialStyle === 'extrovert') {
        agent.mind.socialBattery = Math.max(15, agent.mind.socialBattery - 0.5);
      } else {
        agent.mind.socialBattery = Math.min(100, agent.mind.socialBattery + 0.3);
      }
    }

    // Chronotype alignment bonus
    if (
      (chronotype === 'early_bird' && (phase === 'dawn' || phase === 'day')) ||
      (chronotype === 'night_owl' && (phase === 'dusk' || phase === 'night'))
    ) {
      agent.mind.moodScore = Math.min(85, agent.mind.moodScore + 0.25);
    }
  }

  // Composite life satisfaction (0..100)
  const wallet = countMatchingItems(agent.inventory, {
    item: 'silver_coin',
    allowBoundGenesis: true,
  });
  let positiveFriends = 0;
  for (const rel of agent.relationships.values()) {
    if (rel.affinity >= 8) positiveFriends += 1;
  }

  const housingScore = agent.homeBuildingId ? 22 : 6;
  const careerScore = agent.jobId ? 20 : 7;
  const savingsScore = Math.min(18, Math.round(wallet * 0.45));
  const friendScore = Math.min(18, positiveFriends * 5);
  const wellnessScore = Math.round(
    (agent.hunger * 0.1 + agent.stamina * 0.08 + (100 - agent.mind.stress) * 0.12) * 0.75,
  );

  agent.mind.satisfaction = Math.max(
    10,
    Math.min(100, housingScore + careerScore + savingsScore + friendScore + wellnessScore),
  );
  agent.mind.moodScore = Math.round(agent.mind.moodScore);
  agent.mind.stress = Math.round(agent.mind.stress);
  agent.mind.socialBattery = Math.round(agent.mind.socialBattery);
  agent.mind.moodLabel = computeMoodLabel(agent.mind, agent.hunger, agent.stamina, isSleeping);
}
