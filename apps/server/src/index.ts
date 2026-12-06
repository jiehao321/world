import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORLD_PROTOCOL_VERSION } from '@world/shared';
import { createWorldServerAsync } from './server.js';

export function getServerBanner(): string {
  return `World Server (protocol ${WORLD_PROTOCOL_VERSION})`;
}

export * from './config.js';
export * from './security/crypto.js';
export * from './security/ssrf.js';
export * from './security/rate-limit.js';
export * from './db/storage.js';
export * from './db/vector-embed.js';
export * from './db/pg-storage.js';
export * from './db/redis-bus.js';
export * from './brain/prompt-guard.js';
export * from './brain/heuristic.js';
export * from './brain/llm-client.js';
export * from './brain/autonomous-immigration.js';
export * from './brain/runner.js';
export * from './gateway/http.js';
export * from './gateway/ws.js';
export * from './server.js';
export * from './world/types.js';
export * from './world/terrain.js';
export * from './world/pathfinding.js';
export * from './world/inventory.js';
export * from './world/survival.js';
export * from './world/combat.js';
export * from './world/reflex.js';
export * from './world/crafting.js';
export * from './world/building.js';
export * from './world/tax.js';
export * from './world/shops.js';
export * from './world/markets.js';
export * from './world/caravan.js';
export * from './world/economy.js';
export * from './world/urban-economy.js';
export * from './world/banking.js';
export * from './world/contracts.js';
export * from './world/finance.js';
export * from './world/society.js';
export * from './world/perception.js';
export * from './world/seeds.js';
export * from './world/engine.js';

async function runCli(): Promise<void> {
  const server = await createWorldServerAsync();
  const { host, port } = await server.start();
  const backendLabel = server.config.databaseUrl
    ? 'PostgreSQL+pgvector'
    : `SQLite(${server.config.dbPath})`;
  const redisLabel = server.redisBus ? 'Redis(connected)' : 'Redis(off)';
  console.info(
    `[WorldServer] ${getServerBanner()} listening on http://${host}:${port} (continent=${server.config.continentId}, storage=${backendLabel}, cache=${redisLabel})`,
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`[WorldServer] Received ${signal}, draining storage and shutting down...`);
    void server
      .stop()
      .then(() => {
        console.info('[WorldServer] Clean shutdown complete.');
        process.exit(0);
      })
      .catch((err: unknown) => {
        console.error('[WorldServer] Shutdown error:', err);
        process.exit(1);
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const isMainModule =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  void runCli().catch((err: unknown) => {
    console.error('[WorldServer] Fatal boot error:', err);
    process.exit(1);
  });
}
