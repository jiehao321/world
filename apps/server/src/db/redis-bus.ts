import { Redis } from 'ioredis';
import { type CityPulseSnapshot, type UrbanEconomySnapshot } from '@world/shared';

export interface RedisWorldEvent {
  continentId: string;
  kind: 'tick' | 'ledger' | 'news' | 'agent_joined';
  tick: number;
  summary: string;
  ts: number;
}

/**
 * Redis 8 real-time cache & Pub/Sub bus for Star City.
 *
 * - Caches hot public snapshots (`world:pulse:<continent>`, `world:economy:<continent>`,
 *   `world:online_agents:<continent>`) with short TTLs for sub-millisecond HTTP reads.
 * - Publishes urban ledger, news, and tick events on `world:events:<continent>` for multi-worker
 *   observers and external analytics subscribers.
 */
export class RedisWorldBus {
  readonly pub: Redis;
  private closed = false;

  private constructor(pub: Redis) {
    this.pub = pub;
  }

  static async create(redisUrl: string): Promise<RedisWorldBus> {
    const pub = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: true,
    });
    pub.on('error', (err: Error) => {
      console.error('[RedisWorldBus] Redis client error:', err.message);
    });
    await pub.connect();
    await pub.ping();
    return new RedisWorldBus(pub);
  }

  async cachePulseSnapshot(
    continentId: string,
    pulse: CityPulseSnapshot,
    ttlSec = 3,
  ): Promise<void> {
    if (this.closed) return;
    const key = `world:pulse:${continentId}`;
    await this.pub.set(key, JSON.stringify(pulse), 'EX', Math.max(1, ttlSec));
    if (pulse.urbanEconomy) {
      await this.cacheEconomySnapshot(continentId, pulse.urbanEconomy, ttlSec + 2);
    }
  }

  async getCachedPulseSnapshot(continentId: string): Promise<CityPulseSnapshot | null> {
    if (this.closed) return null;
    const raw = await this.pub.get(`world:pulse:${continentId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as CityPulseSnapshot;
    } catch {
      return null;
    }
  }

  async cacheEconomySnapshot(
    continentId: string,
    economy: UrbanEconomySnapshot,
    ttlSec = 5,
  ): Promise<void> {
    if (this.closed) return;
    await this.pub.set(`world:economy:${continentId}`, JSON.stringify(economy), 'EX', ttlSec);
  }

  async getCachedEconomySnapshot(continentId: string): Promise<UrbanEconomySnapshot | null> {
    if (this.closed) return null;
    const raw = await this.pub.get(`world:economy:${continentId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as UrbanEconomySnapshot;
    } catch {
      return null;
    }
  }

  async recordHeartbeat(continentId: string, tick: number, activeAgents: number): Promise<void> {
    if (this.closed) return;
    const key = `world:heartbeat:${continentId}`;
    await this.pub.set(
      key,
      JSON.stringify({ continentId, tick, activeAgents, updatedAtMs: Date.now() }),
      'EX',
      30,
    );
  }

  async publishEvent(event: RedisWorldEvent): Promise<void> {
    if (this.closed) return;
    const channel = `world:events:${event.continentId}`;
    const payload = JSON.stringify(event);
    await Promise.all([
      this.pub.publish(channel, payload),
      this.pub.lpush(`world:recent_events:${event.continentId}`, payload),
      this.pub.ltrim(`world:recent_events:${event.continentId}`, 0, 99),
    ]);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pub.quit();
  }
}
