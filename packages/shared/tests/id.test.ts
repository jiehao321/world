import { describe, expect, it } from 'vitest';
import {
  ID_PREFIXES,
  createUlidGenerator,
  generateId,
  generateUlid,
  isValidPrefixedId,
  isValidUlid,
} from '../src/index.js';

describe('shared v2 monotonic ULID generator', () => {
  it('generates valid Crockford Base32 ULIDs and supports all 16 entity prefixes', () => {
    expect(ID_PREFIXES).toHaveLength(16);
    const raw = generateUlid();
    expect(isValidUlid(raw)).toBe(true);
    expect(raw).not.toMatch(/[ILOU]/);

    for (const prefix of ID_PREFIXES) {
      const id = generateId(prefix);
      expect(id.startsWith(`${prefix}_`)).toBe(true);
      expect(isValidPrefixedId(id, prefix)).toBe(true);
      expect(isValidPrefixedId(id, `${prefix}_`)).toBe(true);
    }

    // Accepts trailing underscore in prefix input without doubling '_'
    const alt = generateId('agt_');
    expect(alt.startsWith('agt_')).toBe(true);
    expect(alt.startsWith('agt__')).toBe(false);
    expect(isValidPrefixedId(alt, 'agt')).toBe(true);
  });

  it('guarantees strict lexicographical monotonicity within the same millisecond and on clock regression', () => {
    let fakeNow = 1_764_940_000_000;
    let seed = 0.25;
    const gen = createUlidGenerator({
      now: () => fakeNow,
      random: () => {
        seed = (seed + 0.13) % 1;
        return seed;
      },
    });

    const ids: string[] = [];
    for (let i = 0; i < 500; i += 1) {
      ids.push(gen.ulid());
    }
    // Simulate clock moving backwards by 5 seconds
    fakeNow -= 5000;
    for (let i = 0; i < 100; i += 1) {
      ids.push(gen.ulid());
    }

    for (let i = 1; i < ids.length; i += 1) {
      const prev = ids[i - 1] ?? '';
      const curr = ids[i] ?? '';
      expect(isValidUlid(curr)).toBe(true);
      expect(curr > prev).toBe(true);
    }
  });

  it('is 100% deterministic when supplied with deterministic clock and PRNG', () => {
    const makeDet = () => {
      let t = 1_700_000_000_000;
      let state = 42;
      return createUlidGenerator({
        now: () => {
          t += 100;
          return t;
        },
        random: () => {
          state = (state * 1664525 + 1013904223) >>> 0;
          return state / 0x100000000;
        },
      });
    };

    const g1 = makeDet();
    const g2 = makeDet();
    for (let i = 0; i < 20; i += 1) {
      expect(g1.next('agt')).toBe(g2.next('agt'));
    }
  });

  it('rejects malformed ULIDs and wrong prefixes', () => {
    expect(isValidUlid('short')).toBe(false);
    expect(isValidUlid('01J0000000000000000000000I')).toBe(false); // I forbidden
    expect(isValidPrefixedId('bad_format', 'agt')).toBe(false);
    const id = generateId('str');
    expect(isValidPrefixedId(id, 'agt')).toBe(false);
  });
});
