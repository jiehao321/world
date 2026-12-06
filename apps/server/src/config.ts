import {
  DEFAULT_CONTINENT_ID,
  DEFAULT_TICK_MS,
  EXTERNAL_ACTION_MIN_INTERVAL_MS,
  LLM_GLOBAL_MAX_CONCURRENCY,
  LLM_PER_KEY_CONCURRENCY,
  MARKET_PUBLIC_DELAY_SEC,
  MAX_AGENTS_PER_IP_PER_DAY,
  MAX_OBSERVER_CLIENTS,
  MAX_TEST_LLM_PER_IP_10MIN,
  OBSERVER_BROADCAST_MS,
  OBSERVER_DELAY_SEC,
  WORLD_MAX_AGENTS,
} from '@world/shared';
import { type DnsResolverFn } from './security/ssrf.js';

export interface SeedLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  fallbackModel?: string;
  secondary?: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
}

export interface ServerConfig {
  host: string;
  port: number;
  dbPath: string;
  databaseUrl?: string;
  redisUrl?: string;
  seed: number;
  continentId: string;
  secretKeyHex?: string;
  secretKeyPath?: string;
  allowEphemeralSecret: boolean;
  tickMs: number;
  timeScale: number;
  maxAgents: number;
  observerDelaySec: number;
  marketPublicDelaySec: number;
  persistIntervalSec: number;
  observerBroadcastMs: number;
  perceptionIntervalMs: number;
  allowPrivateHosts: boolean;
  maxObserverClients: number;
  maxAgentsPerIpPerDay: number;
  maxTestLlmPerIp10Min: number;
  externalActionMinIntervalMs: number;
  llmPerKeyConcurrency: number;
  llmGlobalMaxConcurrency: number;
  corsOrigin: string;
  trustProxy: boolean;
  urbanMode: boolean;
  seedInitialCitizens: boolean;
  autonomousTargetCitizens: number;
  enableBrainRunner: boolean;
  heuristicIntervalMs: number;
  seedLlm?: SeedLlmConfig;
  /** Optional injectable DNS resolver for deterministic SSRF tests. */
  ssrfLookup?: DnsResolverFn;
}

function parseIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseFloatEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseFloat(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  return fallback;
}

export function loadServerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ServerConfig {
  const secretKeyHex = env.WORLD_SECRET_KEY?.trim() || undefined;
  const secretKeyPath =
    env.WORLD_SECRET_KEY_PATH?.trim() || (secretKeyHex ? undefined : './data/.world-secret');

  const seedLlmBaseUrl = env.SEED_LLM_BASE_URL?.trim();
  const seedLlmModel = env.SEED_LLM_MODEL?.trim();
  const seedLlmFallbackModel = env.SEED_LLM_FALLBACK_MODEL?.trim() || undefined;
  const secBaseUrl = env.SEED_LLM_SECONDARY_BASE_URL?.trim();
  const secModel = env.SEED_LLM_SECONDARY_MODEL?.trim();
  const secondary =
    secBaseUrl && secModel
      ? {
          baseUrl: secBaseUrl,
          apiKey: env.SEED_LLM_SECONDARY_API_KEY?.trim() ?? '',
          model: secModel,
        }
      : undefined;
  const seedLlm: SeedLlmConfig | undefined =
    seedLlmBaseUrl && seedLlmModel
      ? {
          baseUrl: seedLlmBaseUrl,
          apiKey: env.SEED_LLM_API_KEY?.trim() ?? '',
          model: seedLlmModel,
          ...(seedLlmFallbackModel !== undefined ? { fallbackModel: seedLlmFallbackModel } : {}),
          ...(secondary !== undefined ? { secondary } : {}),
        }
      : undefined;

  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  const redisUrl = env.REDIS_URL?.trim() || undefined;

  return {
    host: env.WORLD_HOST?.trim() || '0.0.0.0',
    port: parseIntEnv(env.WORLD_PORT, 8787, 0, 65535),
    dbPath: env.WORLD_DB_PATH?.trim() || './data/world.db',
    ...(databaseUrl !== undefined ? { databaseUrl } : {}),
    ...(redisUrl !== undefined ? { redisUrl } : {}),
    seed: parseIntEnv(env.WORLD_SEED, 20261205, 1, 2_147_483_647),
    continentId: env.WORLD_CONTINENT_ID?.trim() || DEFAULT_CONTINENT_ID,
    ...(secretKeyHex !== undefined ? { secretKeyHex } : {}),
    ...(secretKeyPath !== undefined ? { secretKeyPath } : {}),
    allowEphemeralSecret: false,
    tickMs: parseIntEnv(env.WORLD_TICK_MS, DEFAULT_TICK_MS, 20, 1000),
    timeScale: parseFloatEnv(env.WORLD_TIME_SCALE, 1, 0.1, 100),
    maxAgents: parseIntEnv(env.WORLD_MAX_AGENTS, WORLD_MAX_AGENTS, 1, 500),
    observerDelaySec: parseIntEnv(env.OBSERVER_DELAY_SEC, OBSERVER_DELAY_SEC, 0, 3600),
    marketPublicDelaySec: parseIntEnv(
      env.MARKET_PUBLIC_DELAY_SEC,
      MARKET_PUBLIC_DELAY_SEC,
      0,
      86400,
    ),
    persistIntervalSec: parseIntEnv(env.WORLD_PERSIST_INTERVAL_SEC, 1, 1, 60),
    observerBroadcastMs: parseIntEnv(env.OBSERVER_BROADCAST_MS, OBSERVER_BROADCAST_MS, 50, 5000),
    perceptionIntervalMs: parseIntEnv(env.PERCEPTION_INTERVAL_MS, 1000, 100, 10000),
    allowPrivateHosts: parseBoolEnv(env.ALLOW_PRIVATE_LLM_HOSTS, false),
    maxObserverClients: parseIntEnv(env.MAX_OBSERVER_CLIENTS, MAX_OBSERVER_CLIENTS, 1, 2000),
    maxAgentsPerIpPerDay: parseIntEnv(
      env.MAX_AGENTS_PER_IP_PER_DAY,
      MAX_AGENTS_PER_IP_PER_DAY,
      1,
      1000,
    ),
    maxTestLlmPerIp10Min: parseIntEnv(
      env.MAX_TEST_LLM_PER_IP_10MIN,
      MAX_TEST_LLM_PER_IP_10MIN,
      1,
      1000,
    ),
    externalActionMinIntervalMs: parseIntEnv(
      env.EXTERNAL_ACTION_MIN_INTERVAL_MS,
      EXTERNAL_ACTION_MIN_INTERVAL_MS,
      0,
      60000,
    ),
    llmPerKeyConcurrency: parseIntEnv(env.LLM_PER_KEY_CONCURRENCY, LLM_PER_KEY_CONCURRENCY, 1, 32),
    llmGlobalMaxConcurrency: parseIntEnv(
      env.LLM_GLOBAL_MAX_CONCURRENCY,
      LLM_GLOBAL_MAX_CONCURRENCY,
      1,
      256,
    ),
    corsOrigin: env.CORS_ORIGIN?.trim() || '*',
    trustProxy: parseBoolEnv(env.TRUST_PROXY, false),
    urbanMode: parseBoolEnv(env.WORLD_URBAN_MODE, true),
    seedInitialCitizens: parseBoolEnv(env.WORLD_SEED_INITIAL_CITIZENS, false),
    autonomousTargetCitizens: parseIntEnv(env.AUTONOMOUS_TARGET_CITIZENS, 0, 0, 50),
    enableBrainRunner: parseBoolEnv(env.WORLD_ENABLE_BRAIN_RUNNER, true),
    heuristicIntervalMs: parseIntEnv(env.WORLD_HEURISTIC_INTERVAL_MS, 2500, 100, 60000),
    ...(seedLlm !== undefined ? { seedLlm } : {}),
  };
}
