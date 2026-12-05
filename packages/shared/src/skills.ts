import {
  ITEM_QUALITY_MULTIPLIER,
  SKILL_IDS,
  SKILL_MAX_LEVEL,
  SKILL_MIN_LEVEL,
  SKILL_TOTAL_LEVEL_CAP,
  SKILL_XP_BASE_MULTIPLIER,
  type ItemQuality,
  type OreItemId,
  type SkillId,
} from './constants.js';

export interface SkillProgress {
  level: number;
  xp: number;
}

export type AgentSkills = Record<SkillId, SkillProgress>;

export interface ApplySkillXpResult {
  skills: AgentSkills;
  leveledUp: boolean;
  previousLevel: number;
  newLevel: number;
  cappedByTotalLimit: boolean;
}

export function createInitialSkills(): AgentSkills {
  return {
    mining: { level: SKILL_MIN_LEVEL, xp: 0 },
    logging: { level: SKILL_MIN_LEVEL, xp: 0 },
    hunting: { level: SKILL_MIN_LEVEL, xp: 0 },
    farming: { level: SKILL_MIN_LEVEL, xp: 0 },
    smithing: { level: SKILL_MIN_LEVEL, xp: 0 },
    building: { level: SKILL_MIN_LEVEL, xp: 0 },
    cooking: { level: SKILL_MIN_LEVEL, xp: 0 },
    minting: { level: SKILL_MIN_LEVEL, xp: 0 },
  };
}

/**
 * XP required to advance from `currentLevel` to `currentLevel + 1`.
 * Formula: `100 * L^2` (Lv 1->2 = 100, Lv 9->10 = 8,100; cumulative Lv 1->10 = 28,500).
 * Returns 0 when already at or above SKILL_MAX_LEVEL.
 */
export function getXpToNextLevel(currentLevel: number): number {
  const clamped = Math.floor(currentLevel);
  if (clamped < SKILL_MIN_LEVEL) {
    return SKILL_XP_BASE_MULTIPLIER;
  }
  if (clamped >= SKILL_MAX_LEVEL) {
    return 0;
  }
  return SKILL_XP_BASE_MULTIPLIER * clamped * clamped;
}

/** Cumulative XP required to reach `targetLevel` starting from Lv 1 (Lv 10 = 28,500 XP). */
export function getCumulativeXpForLevel(targetLevel: number): number {
  const clamped = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(targetLevel)));
  let total = 0;
  for (let lv = SKILL_MIN_LEVEL; lv < clamped; lv += 1) {
    total += getXpToNextLevel(lv);
  }
  return total;
}

/** Returns the sum of all 8 skill levels (initial = 8, hard cap = SKILL_TOTAL_LEVEL_CAP = 32). */
export function getTotalSkillLevels(skills: AgentSkills): number {
  let sum = 0;
  for (const id of SKILL_IDS) {
    sum += skills[id].level;
  }
  return sum;
}

export function canGainSkillLevel(skills: AgentSkills, skillId: SkillId): boolean {
  return (
    skills[skillId].level < SKILL_MAX_LEVEL && getTotalSkillLevels(skills) < SKILL_TOTAL_LEVEL_CAP
  );
}

/**
 * Purely computes updated skill levels & XP after gaining `xpGain` in `skillId`,
 * strictly enforcing both per-skill `SKILL_MAX_LEVEL = 10` and total cap `sum(level) <= 32`.
 */
export function applySkillXp(
  skills: AgentSkills,
  skillId: SkillId,
  xpGain: number,
): ApplySkillXpResult {
  const nextSkills: AgentSkills = {
    mining: { ...skills.mining },
    logging: { ...skills.logging },
    hunting: { ...skills.hunting },
    farming: { ...skills.farming },
    smithing: { ...skills.smithing },
    building: { ...skills.building },
    cooking: { ...skills.cooking },
    minting: { ...skills.minting },
  };

  const entry = nextSkills[skillId];
  const previousLevel = entry.level;
  const gain = Number.isFinite(xpGain) ? Math.max(0, Math.floor(xpGain)) : 0;

  if (gain === 0 || entry.level >= SKILL_MAX_LEVEL) {
    if (entry.level >= SKILL_MAX_LEVEL) {
      entry.xp = 0;
    }
    return {
      skills: nextSkills,
      leveledUp: false,
      previousLevel,
      newLevel: entry.level,
      cappedByTotalLimit: false,
    };
  }

  let totalLevels = getTotalSkillLevels(nextSkills);
  let remainingXp = entry.xp + gain;
  let cappedByTotalLimit = false;

  while (entry.level < SKILL_MAX_LEVEL) {
    const needed = getXpToNextLevel(entry.level);
    if (remainingXp < needed) {
      break;
    }
    if (totalLevels >= SKILL_TOTAL_LEVEL_CAP) {
      cappedByTotalLimit = true;
      remainingXp = needed;
      break;
    }
    remainingXp -= needed;
    entry.level += 1;
    totalLevels += 1;
  }

  entry.xp = entry.level >= SKILL_MAX_LEVEL ? 0 : remainingXp;

  return {
    skills: nextSkills,
    leveledUp: entry.level > previousLevel,
    previousLevel,
    newLevel: entry.level,
    cappedByTotalLimit,
  };
}

/** Bonus probability (+8% per level above Lv 1, up to +72% at Lv 10) for +1 gather yield. */
export function getGatherBonusYieldChance(skillLevel: number): number {
  const clamped = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(skillLevel)));
  return Number(((clamped - 1) * 0.08).toFixed(4));
}

/** Building construction time multiplier (-4% per level, 0.60x at Lv 10). */
export function getBuildingDurationMultiplier(buildingLevel: number): number {
  const clamped = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(buildingLevel)));
  return Number((1 - clamped * 0.04).toFixed(4));
}

/** Building maxHp multiplier (+3% per level, 1.30x at Lv 10 per GAME_DESIGN.md §4.1). */
export function getBuildingHpMultiplier(buildingLevel: number): number {
  const clamped = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(buildingLevel)));
  return Number((1 + clamped * 0.03).toFixed(4));
}

/**
 * Coins produced per unit of ore at a `mint` structure (GAME_DESIGN.md §4.1):
 * - silver_ore: Lv 1-4 -> 4, Lv 5-8 -> 5, Lv 9-10 -> 6
 * - gold_ore:   Lv 1-5 -> 2, Lv 6-10 -> 3
 */
export function getMintOutputPerOre(oreItem: OreItemId, mintingLevel: number): number {
  const lv = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(mintingLevel)));
  if (oreItem === 'silver_ore') {
    if (lv >= 9) return 6;
    if (lv >= 5) return 5;
    return 4;
  }
  return lv >= 6 ? 3 : 2;
}

/** Minting channel time multiplier (-4% per level above Lv 1, down to 0.64x at Lv 10). */
export function getMintDurationMultiplier(mintingLevel: number): number {
  const clamped = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(mintingLevel)));
  return Number((1 - (clamped - 1) * 0.04).toFixed(4));
}

/** Masterwork quality unlocks at smithing/cooking level 6 (GAME_DESIGN.md §4.2). */
export function isMasterworkUnlocked(skillLevel: number): boolean {
  return Math.floor(skillLevel) >= 6;
}

/** Quality roll probability table matching GAME_DESIGN.md §4.2 verbatim. */
export function getQualityProbabilities(skillLevel: number): Record<ItemQuality, number> {
  const lv = Math.max(SKILL_MIN_LEVEL, Math.min(SKILL_MAX_LEVEL, Math.floor(skillLevel)));
  if (lv <= 2) {
    return { crude: 0.3, common: 0.7, fine: 0, masterwork: 0 };
  }
  if (lv <= 5) {
    return { crude: 0, common: 0.7, fine: 0.3, masterwork: 0 };
  }
  if (lv <= 8) {
    return { crude: 0, common: 0.35, fine: 0.5, masterwork: 0.15 };
  }
  return { crude: 0, common: 0, fine: 0.55, masterwork: 0.45 };
}

/** Deterministically rolls crafted item quality given a uniform sample `roll01` in [0, 1). */
export function rollItemQuality(skillLevel: number, roll01: number): ItemQuality {
  const r = Number.isFinite(roll01) ? Math.min(0.999999999999, Math.max(0, roll01)) : 0;
  const probs = getQualityProbabilities(skillLevel);
  let cursor = probs.crude;
  if (r < cursor) return 'crude';
  cursor += probs.common;
  if (r < cursor) return 'common';
  cursor += probs.fine;
  if (r < cursor) return 'fine';
  return 'masterwork';
}

export function getQualityMultiplier(quality: ItemQuality): number {
  return ITEM_QUALITY_MULTIPLIER[quality];
}
