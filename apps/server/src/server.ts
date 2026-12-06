import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { BrainRunner } from './brain/runner.js';
import { loadServerConfig, type ServerConfig } from './config.js';
import { PostgresWorldStorage } from './db/pg-storage.js';
import { RedisWorldBus } from './db/redis-bus.js';
import { SqliteWorldStorage } from './db/storage.js';
import { createHttpGateway, type HttpGateway } from './gateway/http.js';
import { WsGateway } from './gateway/ws.js';
import { SecretCipher } from './security/crypto.js';
import { parseAndValidateOutboundUrl } from './security/ssrf.js';
import { WorldEngine } from './world/engine.js';
import { type WorldPersister } from './world/types.js';

export interface WorldServer {
  readonly config: ServerConfig;
  readonly cipher: SecretCipher;
  readonly storage: WorldPersister;
  readonly redisBus: RedisWorldBus | null;
  readonly engine: WorldEngine;
  readonly runner: BrainRunner;
  readonly httpGateway: HttpGateway;
  readonly wsGateway: WsGateway;
  readonly httpServer: http.Server;
  start(): Promise<{ host: string; port: number }>;
  stop(): Promise<void>;
  getPort(): number;
}

function buildCipherFromConfig(
  config: ServerConfig,
  overrides: Partial<ServerConfig>,
): SecretCipher {
  const useEphemeralOnly =
    config.allowEphemeralSecret &&
    overrides.secretKeyHex === undefined &&
    overrides.secretKeyPath === undefined;
  return new SecretCipher(
    useEphemeralOnly
      ? { allowEphemeral: true }
      : {
          ...(config.secretKeyHex !== undefined ? { keyHex: config.secretKeyHex } : {}),
          ...(config.secretKeyHex === undefined && config.secretKeyPath !== undefined
            ? { fallbackKeyPath: config.secretKeyPath }
            : {}),
          ...(config.allowEphemeralSecret ? { allowEphemeral: true } : {}),
        },
  );
}

function assembleWorldServer(
  config: ServerConfig,
  cipher: SecretCipher,
  storage: WorldPersister,
  redisBus: RedisWorldBus | null,
  explicitUrbanMode?: boolean,
  explicitSeedInitial?: boolean,
): WorldServer {
  const resolvedUrbanMode =
    explicitUrbanMode !== undefined
      ? explicitUrbanMode
      : explicitSeedInitial !== undefined
        ? explicitSeedInitial
        : config.urbanMode;

  const engine = new WorldEngine({
    config: {
      seed: config.seed,
      continentId: config.continentId,
      tickMs: config.tickMs,
      timeScale: config.timeScale,
      maxAgents: config.maxAgents,
      observerDelaySec: config.observerDelaySec,
      marketPublicDelaySec: config.marketPublicDelaySec,
      persistIntervalSec: config.persistIntervalSec,
      seedInitialCitizens: config.seedInitialCitizens,
      urbanMode: resolvedUrbanMode,
    },
    persister: storage,
    cipher,
  });

  if (config.seedLlm) {
    parseAndValidateOutboundUrl(config.seedLlm.baseUrl, config.allowPrivateHosts);
    if (config.seedLlm.secondary) {
      parseAndValidateOutboundUrl(config.seedLlm.secondary.baseUrl, config.allowPrivateHosts);
    }
    for (const agent of engine.state.agents.values()) {
      if (agent.brainMode === 'hosted_heuristic' && agent.llmConfig === null) {
        const encryptedApiKey =
          config.seedLlm.apiKey.length > 0 ? cipher.encrypt(config.seedLlm.apiKey, agent.id) : '';
        agent.brainMode = 'hosted_llm';
        agent.llmConfig = {
          baseUrl: config.seedLlm.baseUrl,
          encryptedApiKey,
          model: config.seedLlm.model,
        };
        engine.state.dirty.markUpsert('agents', agent.id);
      }
    }
    engine.flushSafe();
  }

  const runner = new BrainRunner({
    engine,
    cipher,
    persister: storage,
    allowPrivateHosts: config.allowPrivateHosts,
    perKeyConcurrency: config.llmPerKeyConcurrency,
    globalMaxConcurrency: config.llmGlobalMaxConcurrency,
    heuristicIntervalMs: config.heuristicIntervalMs,
    seedLlm: config.seedLlm,
    autonomousTargetCitizens: config.autonomousTargetCitizens,
    ssrfLookup: config.ssrfLookup,
  });

  const wsGateway = new WsGateway({
    engine,
    maxObserverClients: config.maxObserverClients,
    externalActionMinIntervalMs: config.externalActionMinIntervalMs,
  });

  const httpGateway = createHttpGateway({
    engine,
    config,
    redisBus,
    onAgentDeleted: (agentId) => {
      wsGateway.kickAgentSession(agentId, 4000, 'AGENT_DELETED');
      runner.onAgentDeleted(agentId);
    },
  });

  const httpServer = http.createServer(httpGateway.handleRequest);
  wsGateway.attachToServer(httpServer);

  let simTimer: ReturnType<typeof setInterval> | null = null;
  let observerTimer: ReturnType<typeof setInterval> | null = null;
  let perceptionTimer: ReturnType<typeof setInterval> | null = null;
  let brainTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatSweepTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;
  let stopped = false;

  const getPort = (): number => {
    const addr = httpServer.address();
    if (addr && typeof addr === 'object') {
      return (addr as AddressInfo).port;
    }
    return config.port;
  };

  const start = async (): Promise<{ host: string; port: number }> => {
    if (started) {
      return { host: config.host, port: getPort() };
    }
    started = true;
    stopped = false;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        started = false;
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(config.port, config.host);
    });

    simTimer = setInterval(() => {
      try {
        engine.step(1);
        wsGateway.pushAgentPerceptions(true);
      } catch (err: unknown) {
        console.error('[WorldServer] Simulation tick failed:', err);
      }
    }, config.tickMs);
    simTimer.unref();

    observerTimer = setInterval(() => {
      try {
        wsGateway.broadcastObserverTick();
      } catch (err: unknown) {
        console.error('[WorldServer] Observer broadcast failed:', err);
      }
    }, config.observerBroadcastMs);
    observerTimer.unref();

    perceptionTimer = setInterval(() => {
      try {
        wsGateway.pushAgentPerceptions(false);
      } catch (err: unknown) {
        console.error('[WorldServer] Perception push failed:', err);
      }
    }, config.perceptionIntervalMs);
    perceptionTimer.unref();

    if (config.enableBrainRunner) {
      const brainCadenceMs = Math.max(100, Math.min(250, config.heuristicIntervalMs));
      brainTimer = setInterval(() => {
        try {
          runner.tick();
        } catch (err: unknown) {
          console.error('[WorldServer] BrainRunner tick failed:', err);
        }
      }, brainCadenceMs);
      brainTimer.unref();
    }

    heartbeatSweepTimer = setInterval(() => {
      wsGateway.sweepStaleAgentSessions();
      if (redisBus) {
        void redisBus.recordHeartbeat(
          config.continentId,
          engine.state.tick,
          engine.state.agents.size,
        );
        void redisBus.cachePulseSnapshot(config.continentId, engine.getCityPulse(), 4);
      }
    }, 3000);
    heartbeatSweepTimer.unref();

    return { host: config.host, port: getPort() };
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    started = false;

    if (simTimer !== null) clearInterval(simTimer);
    if (observerTimer !== null) clearInterval(observerTimer);
    if (perceptionTimer !== null) clearInterval(perceptionTimer);
    if (brainTimer !== null) clearInterval(brainTimer);
    if (heartbeatSweepTimer !== null) clearInterval(heartbeatSweepTimer);
    simTimer = null;
    observerTimer = null;
    perceptionTimer = null;
    brainTimer = null;
    heartbeatSweepTimer = null;

    runner.stop();
    await wsGateway.closeAll();

    if (httpServer.listening) {
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }

    engine.flushSafe();
    if (storage.closeAsync) {
      await storage.closeAsync();
    } else {
      storage.close();
    }
    if (redisBus) {
      await redisBus.close();
    }
  };

  return {
    config,
    cipher,
    storage,
    redisBus,
    engine,
    runner,
    httpGateway,
    wsGateway,
    httpServer,
    start,
    stop,
    getPort,
  };
}

export function createWorldServer(overrides: Partial<ServerConfig> = {}): WorldServer {
  const base = loadServerConfig();
  const config: ServerConfig = {
    ...base,
    ...overrides,
  };
  const cipher = buildCipherFromConfig(config, overrides);
  const storage = new SqliteWorldStorage(config.dbPath);
  return assembleWorldServer(
    config,
    cipher,
    storage,
    null,
    overrides.urbanMode,
    overrides.seedInitialCitizens,
  );
}

export async function createWorldServerAsync(
  overrides: Partial<ServerConfig> = {},
): Promise<WorldServer> {
  const base = loadServerConfig();
  const config: ServerConfig = {
    ...base,
    ...overrides,
  };
  const cipher = buildCipherFromConfig(config, overrides);

  const useMemorySqlite = overrides.dbPath === ':memory:' && overrides.databaseUrl === undefined;
  let redisBus: RedisWorldBus | null = null;
  if (!useMemorySqlite && config.redisUrl) {
    redisBus = await RedisWorldBus.create(config.redisUrl);
  }

  let storage: WorldPersister;
  if (!useMemorySqlite && config.databaseUrl) {
    const pgStorage = await PostgresWorldStorage.create(config.databaseUrl, config.continentId, {
      onFlushHook: (payload) => {
        if (!redisBus) return;
        for (const le of payload.ledgerEntriesInsert) {
          void redisBus.publishEvent({
            continentId: payload.continentId,
            kind: 'ledger',
            tick: le.tick,
            summary: le.memo,
            ts: Date.now(),
          });
        }
        for (const art of payload.newsArticlesInsert) {
          void redisBus.publishEvent({
            continentId: payload.continentId,
            kind: 'news',
            tick: art.tick,
            summary: art.headline,
            ts: Date.now(),
          });
        }
      },
    });
    storage = pgStorage;
  } else {
    storage = new SqliteWorldStorage(config.dbPath);
  }

  return assembleWorldServer(
    config,
    cipher,
    storage,
    redisBus,
    overrides.urbanMode,
    overrides.seedInitialCitizens,
  );
}
