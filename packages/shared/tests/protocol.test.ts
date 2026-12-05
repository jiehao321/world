import { describe, expect, it } from 'vitest';
import {
  AgentActionSchema,
  BLUEPRINT_IDS,
  BLUEPRINTS,
  CRAFT_RECIPES,
  CreateAgentRequestSchema,
  ITEM_META,
  canAccessStructure,
  gridToWorld,
  sanitizeWorldText,
  worldToGrid,
} from '../src/index.js';

describe('shared blueprints & recipes', () => {
  it('defines all 10 modular blueprints with valid item costs', () => {
    expect(BLUEPRINT_IDS).toHaveLength(10);
    for (const id of BLUEPRINT_IDS) {
      const bp = BLUEPRINTS[id];
      expect(bp.maxHp).toBeGreaterThan(0);
      expect(bp.costs.length).toBeGreaterThan(0);
      for (const cost of bp.costs) {
        expect(ITEM_META[cost.item]).toBeDefined();
        expect(cost.qty).toBeGreaterThan(0);
      }
    }
  });

  it('defines recipes pointing to valid items and blueprints', () => {
    for (const recipe of CRAFT_RECIPES) {
      expect(ITEM_META[recipe.outputItem]).toBeDefined();
      for (const ing of recipe.ingredients) {
        expect(ITEM_META[ing.item]).toBeDefined();
      }
      if (recipe.requiresNearby) {
        expect(BLUEPRINTS[recipe.requiresNearby]).toBeDefined();
      }
    }
  });
});

describe('protocol schemas & helpers', () => {
  it('validates legal actions and rejects out-of-bounds moves or illegal blueprints', () => {
    expect(
      AgentActionSchema.safeParse({ type: 'build', blueprint: 'law_stele', gx: 20, gz: 25 })
        .success,
    ).toBe(true);
    expect(AgentActionSchema.safeParse({ type: 'move_to', x: 999, z: 0 }).success).toBe(false);
    expect(
      AgentActionSchema.safeParse({ type: 'build', blueprint: 'nuclear_silo', gx: 10, gz: 10 })
        .success,
    ).toBe(false);
    expect(AgentActionSchema.safeParse({ type: 'speak', message: 'a'.repeat(241) }).success).toBe(
      false,
    );
  });

  it('requires LLM config for hosted_llm creation but allows external & heuristic without it', () => {
    expect(
      CreateAgentRequestSchema.safeParse({ name: '荒原行者', brainMode: 'hosted_llm' }).success,
    ).toBe(false);
    expect(
      CreateAgentRequestSchema.safeParse({
        name: '荒原行者',
        brainMode: 'hosted_llm',
        llm: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-chat' },
      }).success,
    ).toBe(true);
    expect(
      CreateAgentRequestSchema.safeParse({ name: '外部行者', brainMode: 'external' }).success,
    ).toBe(true);
  });

  it('round-trips grid and world coordinates accurately', () => {
    for (const [gx, gz] of [
      [0, 0],
      [31, 32],
      [63, 63],
    ] as const) {
      const world = gridToWorld(gx, gz);
      expect(worldToGrid(world.x, world.z)).toEqual({ gx, gz });
    }
  });

  it('enforces lock access for owner and tribe members only', () => {
    const lockedStorage = { ownerId: 'a1', tribeId: 't1', locked: true };
    expect(canAccessStructure(lockedStorage, 'a1', null)).toBe(true);
    expect(canAccessStructure(lockedStorage, 'a2', 't1')).toBe(true);
    expect(canAccessStructure(lockedStorage, 'a3', 't2')).toBe(false);
    expect(canAccessStructure({ ...lockedStorage, locked: false }, 'a3', null)).toBe(true);
  });

  it('strips control characters and truncates untrusted text', () => {
    expect(sanitizeWorldText('hello\u0000\nworld\r\t!', 10)).toBe('hello worl');
  });
});
