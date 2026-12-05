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
 * In-memory sliding-window rate limiter with bounded key table and injectable clock.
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
    this.nowFn = options.now ?? (() => Date.now());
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
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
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
      const retryAfterMs = Math.max(1, oldest + this.windowMs - now);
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
    this.evictExpiredIfNeeded(now);
    const list = this.getPrunedTimestamps(key, now);
    list.push(now);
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

/** Normalizes remote socket IP strings (collapses IPv4-mapped IPv6 `::ffff:127.0.0.1` -> `127.0.0.1`). */
export function normalizeClientIp(rawIp: string | undefined): string {
  if (!rawIp) return 'unknown';
  const trimmed = rawIp.trim();
  if (trimmed.length === 0) return 'unknown';
  if (trimmed.toLowerCase().startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}
