import { describe, expect, it } from 'vitest';
import { WORLD_PROTOCOL_VERSION } from '../src/index.js';

describe('bootstrap', () => {
  it('exports protocol version', () => {
    expect(WORLD_PROTOCOL_VERSION).toBe('1.0.0');
  });
});
