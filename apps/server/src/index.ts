import { WORLD_PROTOCOL_VERSION } from '@world/shared';

export function getServerBanner(): string {
  return `World Server (protocol ${WORLD_PROTOCOL_VERSION})`;
}

export * from './security/crypto.js';
export * from './db/storage.js';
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
export * from './world/banking.js';
export * from './world/contracts.js';
export * from './world/finance.js';
export * from './world/society.js';
export * from './world/perception.js';
export * from './world/seeds.js';
export * from './world/engine.js';
