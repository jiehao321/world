/**
 * Pure TypeScript monotonic ULID generator with injectable clock and PRNG.
 * Zero external dependencies and compatible with both Node.js and browsers.
 */

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BASE32_LEN = 32;
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;
const ULID_LENGTH = TIME_LENGTH + RANDOM_LENGTH;
const MAX_TIMESTAMP_MS = 281_474_976_710_655; // 2^48 - 1

const ULID_REGEX = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

// All 16 entity ULID prefixes defined in ARCHITECTURE.md §6
export const ID_PREFIXES = [
  'agt', // Agent (citizen)
  'str', // Structure
  'trb', // Tribe
  'law', // Law stele record
  'chr', // Chronicle entry
  'crm', // Crime record
  'cnt', // Written contract
  'ord', // Market order
  'trd', // Tier-1 trade offer / market trade
  'loot', // Loot bag
  'crv', // Wilderness caravan
  'inv', // Tribe invite
  'mem', // Memory entry
  'whs', // Owner whisper
  'slt', // Unique item slot
  'fx', // Combat effect
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

export interface UlidGeneratorOptions {
  /** Custom millisecond clock for deterministic simulation or tests. */
  now?: () => number;
  /** Custom uniform [0, 1) PRNG for deterministic simulation or tests. */
  random?: () => number;
}

export interface UlidGenerator {
  /** Generate a raw 26-character monotonic ULID. */
  ulid(): string;
  /** Generate a prefixed monotonic ULID (accepts either 'agt' or 'agt_'). */
  next(prefix?: IdPrefix | string): string;
}

function encodeTime(timestampMs: number): string {
  const clamped = Math.max(0, Math.min(MAX_TIMESTAMP_MS, Math.floor(timestampMs)));
  let remaining = clamped;
  const chars = new Array<string>(TIME_LENGTH);
  for (let i = TIME_LENGTH - 1; i >= 0; i -= 1) {
    const mod = remaining % BASE32_LEN;
    chars[i] = CROCKFORD_ALPHABET[mod] ?? '0';
    remaining = Math.floor(remaining / BASE32_LEN);
  }
  return chars.join('');
}

function defaultRandomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    webCrypto.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < count; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function generateRandomDigits(randomFn?: () => number): number[] {
  const digits = new Array<number>(RANDOM_LENGTH);
  if (randomFn) {
    for (let i = 0; i < RANDOM_LENGTH; i += 1) {
      const sample = randomFn();
      const normalized = Number.isFinite(sample)
        ? Math.min(0.999999999999, Math.max(0, sample))
        : 0;
      digits[i] = Math.floor(normalized * BASE32_LEN);
    }
    return digits;
  }

  const bytes = defaultRandomBytes(RANDOM_LENGTH);
  for (let i = 0; i < RANDOM_LENGTH; i += 1) {
    digits[i] = (bytes[i] ?? 0) & 31;
  }
  return digits;
}

function incrementDigits(digits: number[]): boolean {
  for (let i = RANDOM_LENGTH - 1; i >= 0; i -= 1) {
    const current = digits[i] ?? 0;
    if (current < BASE32_LEN - 1) {
      digits[i] = current + 1;
      return true;
    }
    digits[i] = 0;
  }
  return false;
}

function formatPrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const clean = trimmed.endsWith('_') ? trimmed.slice(0, -1) : trimmed;
  return clean.length > 0 ? `${clean}_` : '';
}

export function createUlidGenerator(options: UlidGeneratorOptions = {}): UlidGenerator {
  const nowFn = options.now ?? (() => Date.now());
  const randomFn = options.random;

  let lastTimestamp = -1;
  let lastDigits: number[] = new Array<number>(RANDOM_LENGTH).fill(0);

  const ulid = (): string => {
    const rawNow = Math.floor(nowFn());
    const currentNow = Number.isFinite(rawNow)
      ? Math.max(0, Math.min(MAX_TIMESTAMP_MS, rawNow))
      : 0;

    if (currentNow > lastTimestamp) {
      lastTimestamp = currentNow;
      lastDigits = generateRandomDigits(randomFn);
    } else {
      // Same or regressed millisecond: increment random payload monotonically.
      const incremented = incrementDigits(lastDigits);
      if (!incremented) {
        lastTimestamp = Math.min(MAX_TIMESTAMP_MS, lastTimestamp + 1);
        lastDigits = new Array<number>(RANDOM_LENGTH).fill(0);
      }
    }

    const timePart = encodeTime(lastTimestamp);
    let randomPart = '';
    for (let i = 0; i < RANDOM_LENGTH; i += 1) {
      randomPart += CROCKFORD_ALPHABET[lastDigits[i] ?? 0] ?? '0';
    }
    return `${timePart}${randomPart}`;
  };

  const next = (prefix?: IdPrefix | string): string => {
    const id = ulid();
    if (!prefix) {
      return id;
    }
    return `${formatPrefix(prefix)}${id}`;
  };

  return { ulid, next };
}

const defaultGenerator = createUlidGenerator();

export function generateUlid(): string {
  return defaultGenerator.ulid();
}

export function generateId(prefix: IdPrefix | string): string {
  return defaultGenerator.next(prefix);
}

export function isValidUlid(value: string): boolean {
  return value.length === ULID_LENGTH && ULID_REGEX.test(value);
}

export function isValidPrefixedId(value: string, expectedPrefix?: IdPrefix | string): boolean {
  const sepIndex = value.indexOf('_');
  if (sepIndex <= 0) {
    return false;
  }
  const prefix = value.slice(0, sepIndex);
  const ulidPart = value.slice(sepIndex + 1);
  if (expectedPrefix !== undefined) {
    const cleanExpected = expectedPrefix.endsWith('_')
      ? expectedPrefix.slice(0, -1)
      : expectedPrefix;
    if (prefix !== cleanExpected) {
      return false;
    }
  }
  return isValidUlid(ulidPart);
}
