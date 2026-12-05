import { performance } from 'node:perf_hooks';
import { parseIpv6Groups } from './ssrf.js';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

export interface SlidingWindowRateLimiterOptions {
  limit: number;
  windowMs: number;
  now?: () => number;
  maxTrackedKeys?: number;
}

/**
 * In-memory sliding-window rate limiter with monotonic clock, LRU refresh, and bounded key table.
 * Supports:
 * - IP daily agent creation cap (`5 / 24h`, never refunded on DELETE)
 * - `POST /api/v1/agents/test-llm` IP throttle (`10 / 10min`)
 * - Per-agent WS action cooldown (`1 / 2000ms`)
 */
export class SlidingWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly nowFn: () => number;
  private readonly maxTrackedKeys: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.limit = Math.max(1, Math.floor(options.limit));
    this.windowMs = Math.max(1, Math.floor(options.windowMs));
    this.nowFn = options.now ?? (() => performance.now());
    this.maxTrackedKeys = Math.max(128, Math.floor(options.maxTrackedKeys ?? 10_000));
  }

  private getPrunedTimestamps(key: string, now: number): number[] {
    const list = this.buckets.get(key);
    if (!list || list.length === 0) {
      return [];
    }
    const cutoff = now - this.windowMs;
    let firstValid = 0;
    while (firstValid < list.length && (list[firstValid] ?? 0) <= cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      list.splice(0, firstValid);
    }
    if (list.length === 0) {
      this.buckets.delete(key);
      return [];
    }
    return list;
  }

  private evictExpiredIfNeeded(now: number): void {
    if (this.buckets.size < this.maxTrackedKeys) {
      return;
    }
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.buckets.entries()) {
      const latest = list[list.length - 1];
      if (latest === undefined || latest <= cutoff) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxTrackedKeys) {
      // Prefer evicting the oldest non-exhausted key before touching active exhausted quota keys
      let victimKey: string | undefined;
      for (const [k, list] of this.buckets.entries()) {
        if (list.length < this.limit) {
          victimKey = k;
          break;
        }
      }
      if (victimKey === undefined) {
        victimKey = this.buckets.keys().next().value;
      }
      if (victimKey !== undefined) {
        this.buckets.delete(victimKey);
      }
    }
  }

  /** Checks whether `key` is currently within its quota without recording a hit. */
  check(key: string): RateLimitResult {
    const now = this.nowFn();
    const list = this.getPrunedTimestamps(key, now);
    const count = list.length;
    if (count >= this.limit) {
      const oldest = list[0] ?? now;
      const retryAfterMs = Math.max(1, Math.ceil(oldest + this.windowMs - now));
      return {
        allowed: false,
        count,
        limit: this.limit,
        remaining: 0,
        retryAfterMs,
      };
    }
    return {
      allowed: true,
      count,
      limit: this.limit,
      remaining: Math.max(0, this.limit - count),
      retryAfterMs: 0,
    };
  }

  /** Explicitly records one hit for `key` (e.g. after successful agent creation). */
  record(key: string): RateLimitResult {
    const now = this.nowFn();
    const existed = this.buckets.has(key);
    if (!existed) {
      this.evictExpiredIfNeeded(now);
    }
    const list = this.getPrunedTimestamps(key, now);
    list.push(now);
    // Refresh Map insertion order for LRU eviction hygiene
    this.buckets.delete(key);
    this.buckets.set(key, list);
    const count = list.length;
    return {
      allowed: count <= this.limit,
      count,
      limit: this.limit,
      remaining: Math.max(0, this.limit - count),
      retryAfterMs: 0,
    };
  }

  /** Atomically checks and consumes one unit if allowed. */
  consume(key: string): RateLimitResult {
    const status = this.check(key);
    if (!status.allowed) {
      return status;
    }
    const recorded = this.record(key);
    return {
      allowed: true,
      count: recorded.count,
      limit: this.limit,
      remaining: recorded.remaining,
      retryAfterMs: 0,
    };
  }

  clear(key?: string): void {
    if (key !== undefined) {
      this.buckets.delete(key);
    } else {
      this.buckets.clear();
    }
  }
}

/**
 * Canonicalizes client IP strings for quota keys:
 * - Unwraps IPv6 brackets and strips zone IDs
 * - Collapses IPv4-mapped IPv6 (`::ffff:127.0.0.1` or `::ffff:7f00:1`) to dotted IPv4
 * - Normalizes IPv6 addresses to lowercase `/64` prefix (`g0:g1:g2:g3::/64`) so a single
 *   IPv6 allocation cannot trivially rotate interface IDs or casing to bypass IP caps.
 */
export function normalizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  let cleaned = rawIp.trim();
  if (cleaned.length === 0) return 'unknown';
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    cleaned = cleaned.slice(1, -1);
  }
  const zoneIdx = cleaned.indexOf('%');
  if (zoneIdx !== -1) {
    cleaned = cleaned.slice(0, zoneIdx);
  }

  const lower = cleaned.toLowerCase();
  if (lower.includes(':')) {
    const groups = parseIpv6Groups(lower);
    if (groups && groups.length === 8) {
      const g0 = groups[0] ?? 0;
      const g1 = groups[1] ?? 0;
      const g2 = groups[2] ?? 0;
      const g3 = groups[3] ?? 0;
      const g4 = groups[4] ?? 0;
      const g5 = groups[5] ?? 0;
      const g6 = groups[6] ?? 0;
      const g7 = groups[7] ?? 0;

      // Collapse IPv4-mapped IPv6 (::ffff:a.b.c.d / ::ffff:xxxx:yyyy) to canonical IPv4
      if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
        return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
      }

      // Preserve exact IPv6 loopback ::1, group all other IPv6 hosts by /64 prefix
      if (
        g0 === 0 &&
        g1 === 0 &&
        g2 === 0 &&
        g3 === 0 &&
        g4 === 0 &&
        g5 === 0 &&
        g6 === 0 &&
        g7 === 1
      ) {
        return '::1';
      }

      return `${g0.toString(16)}:${g1.toString(16)}:${g2.toString(16)}:${g3.toString(16)}::/64`;
    }
    return lower;
  }

  return lower;
}
