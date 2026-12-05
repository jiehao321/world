import { describe, expect, it } from 'vitest';
import {
  SKILL_MAX_LEVEL,
  SKILL_TOTAL_LEVEL_CAP,
  applySkillXp,
  canGainSkillLevel,
  createInitialSkills,
  getBuildingDurationMultiplier,
  getBuildingHpMultiplier,
  getCumulativeXpForLevel,
  getGatherBonusYieldChance,
  getMintDurationMultiplier,
  getMintOutputPerOre,
  getQualityMultiplier,
  getQualityProbabilities,
  getTotalSkillLevels,
  getXpToNextLevel,
  isMasterworkUnlocked,
  rollItemQuality,
} from '../src/index.js';

describe('shared v2 skills: 100*L^2 curve, sum<=32 cap, bonuses & quality', () => {
  it('follows the steep 100 * L^2 XP curve with 28,500 cumulative XP to Lv 10', () => {
    expect(getXpToNextLevel(1)).toBe(100);
    expect(getXpToNextLevel(2)).toBe(400);
    expect(getXpToNextLevel(3)).toBe(900);
    expect(getXpToNextLevel(9)).toBe(8100);
    expect(getXpToNextLevel(10)).toBe(0);

    expect(getCumulativeXpForLevel(1)).toBe(0);
    expect(getCumulativeXpForLevel(2)).toBe(100);
    expect(getCumulativeXpForLevel(3)).toBe(500);
    expect(getCumulativeXpForLevel(10)).toBe(28500);
  });

  it('levels up cleanly without mutating original state and enforces total level cap <= 32', () => {
    const initial = createInitialSkills();
    expect(getTotalSkillLevels(initial)).toBe(8);

    // Level mining to 10 (+9 levels -> total 17)
    const r1 = applySkillXp(initial, 'mining', 28500);
    expect(initial.mining.level).toBe(1); // pure function check
    expect(r1.leveledUp).toBe(true);
    expect(r1.newLevel).toBe(SKILL_MAX_LEVEL);
    expect(r1.skills.mining.xp).toBe(0);
    expect(getTotalSkillLevels(r1.skills)).toBe(17);

    // Level smithing to 10 (+9 levels -> total 26)
    const r2 = applySkillXp(r1.skills, 'smithing', 28500);
    expect(r2.newLevel).toBe(10);
    expect(getTotalSkillLevels(r2.skills)).toBe(26);

    // Try to level building to 10 (+9 needed, but only 6 remaining before cap 32 -> stops at Lv 7!)
    const r3 = applySkillXp(r2.skills, 'building', 28500);
    expect(r3.newLevel).toBe(7);
    expect(r3.cappedByTotalLimit).toBe(true);
    expect(getTotalSkillLevels(r3.skills)).toBe(SKILL_TOTAL_LEVEL_CAP);
    expect(canGainSkillLevel(r3.skills, 'cooking')).toBe(false);

    // Additional XP in any other skill cannot exceed total level cap 32
    const r4 = applySkillXp(r3.skills, 'cooking', 10000);
    expect(r4.leveledUp).toBe(false);
    expect(r4.newLevel).toBe(1);
    expect(r4.cappedByTotalLimit).toBe(true);
    expect(getTotalSkillLevels(r4.skills)).toBe(32);
  });

  it('computes accurate gather, building, and minting bonuses', () => {
    expect(getGatherBonusYieldChance(1)).toBe(0);
    expect(getGatherBonusYieldChance(5)).toBe(0.32);
    expect(getGatherBonusYieldChance(10)).toBe(0.72);

    expect(getBuildingHpMultiplier(1)).toBe(1.03);
    expect(getBuildingHpMultiplier(10)).toBe(1.3);
    expect(getBuildingDurationMultiplier(1)).toBe(0.96);
    expect(getBuildingDurationMultiplier(10)).toBe(0.6);

    expect(getMintOutputPerOre('silver_ore', 1)).toBe(4);
    expect(getMintOutputPerOre('silver_ore', 4)).toBe(4);
    expect(getMintOutputPerOre('silver_ore', 5)).toBe(5);
    expect(getMintOutputPerOre('silver_ore', 8)).toBe(5);
    expect(getMintOutputPerOre('silver_ore', 9)).toBe(6);
    expect(getMintOutputPerOre('silver_ore', 10)).toBe(6);

    expect(getMintOutputPerOre('gold_ore', 1)).toBe(2);
    expect(getMintOutputPerOre('gold_ore', 5)).toBe(2);
    expect(getMintOutputPerOre('gold_ore', 6)).toBe(3);
    expect(getMintOutputPerOre('gold_ore', 10)).toBe(3);
    expect(getMintDurationMultiplier(1)).toBe(1);
    expect(getMintDurationMultiplier(10)).toBe(0.64);
  });

  it('matches exact quality probabilities, multipliers, and masterwork unlock level', () => {
    expect(isMasterworkUnlocked(5)).toBe(false);
    expect(isMasterworkUnlocked(6)).toBe(true);

    expect(getQualityProbabilities(1)).toEqual({ crude: 0.3, common: 0.7, fine: 0, masterwork: 0 });
    expect(getQualityProbabilities(4)).toEqual({ crude: 0, common: 0.7, fine: 0.3, masterwork: 0 });
    expect(getQualityProbabilities(7)).toEqual({
      crude: 0,
      common: 0.35,
      fine: 0.5,
      masterwork: 0.15,
    });
    expect(getQualityProbabilities(10)).toEqual({
      crude: 0,
      common: 0,
      fine: 0.55,
      masterwork: 0.45,
    });

    expect(rollItemQuality(1, 0.1)).toBe('crude');
    expect(rollItemQuality(1, 0.5)).toBe('common');
    expect(rollItemQuality(4, 0.75)).toBe('fine');
    expect(rollItemQuality(7, 0.9)).toBe('masterwork');
    expect(rollItemQuality(10, 0.2)).toBe('fine');
    expect(rollItemQuality(10, 0.6)).toBe('masterwork');

    expect(getQualityMultiplier('crude')).toBe(0.85);
    expect(getQualityMultiplier('common')).toBe(1.0);
    expect(getQualityMultiplier('fine')).toBe(1.15);
    expect(getQualityMultiplier('masterwork')).toBe(1.3);
  });
});
