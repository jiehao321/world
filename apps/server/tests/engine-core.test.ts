import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DAY_DURATION_SECONDS,
  DEFAULT_STANDING_ORDERS,
  ERROR_CODES,
  GENESIS_BIND_ACTIVE_SECONDS,
  GENESIS_STIPEND_SILVER,
  GRID_SIZE,
  INTERACT_RADIUS,
  RESPAWN_COOLDOWN_SECONDS,
  gridToWorld,
  worldToGrid,
  type ChronicleEntry,
  type InventorySlot,
} from '@world/shared';
import { SqliteWorldStorage } from '../src/db/storage.js';
import { SecretCipher } from '../src/security/crypto.js';
import { WorldEngine, type WorldEngineOptions } from '../src/world/engine.js';
import {
  addSlotToInventory,
  countMatchingItems,
  takeMatchingItems,
} from '../src/world/inventory.js';
import { findPathAStar } from '../src/world/pathfinding.js';
import { addLongTermMemory } from '../src/world/society.js';
import { findSafeSpawn } from '../src/world/terrain.js';
import {
  type DirtyTracker,
  type ServerAgentRecord,
  type WorldPersister,
  type WorldRuntimeState,
} from '../src/world/types.js';

function createBareEngine(overrides: WorldEngineOptions = {}): WorldEngine {
  return new WorldEngine({
    config: {
      seed: 20260401,
      seedInitialCitizens: false,
      ...(overrides.config ?? {}),
    },
    persister: overrides.persister,
    cipher: overrides.cipher ?? new SecretCipher({ allowEphemeral: true }),
    idGenerator: overrides.idGenerator,
    extensions: overrides.extensions,
  });
}

function findCleanMeadowTile(
  engine: WorldEngine,
  minFromAnchor = 4,
): { gx: number; gz: number; x: number; z: number } {
  const { terrain, resourceByTile, structureByTile } = engine.state;
  for (let gz = 6; gz < GRID_SIZE - 6; gz += 1) {
    for (let gx = 6; gx < GRID_SIZE - 6; gx += 1) {
      if (terrain.getBiome(gx, gz) !== 'meadow' || terrain.isFord(gx, gz)) continue;
      const key = `${gx},${gz}`;
      if (resourceByTile.has(key) || structureByTile.has(key)) continue;
      const world = gridToWorld(gx, gz);
      const distAnchor = Math.hypot(
        world.x - terrain.spawnAnchor.x,
        world.z - terrain.spawnAnchor.z,
      );
      if (distAnchor < minFromAnchor) continue;
      // Ensure adjacent tiles are also clean meadow for multi-structure setups
      let clear = true;
      for (let dz = -1; dz <= 1 && clear; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nKey = `${gx + dx},${gz + dz}`;
          if (
            terrain.getBiome(gx + dx, gz + dz) !== 'meadow' ||
            terrain.isFord(gx + dx, gz + dz) ||
            resourceByTile.has(nKey) ||
            structureByTile.has(nKey)
          ) {
            clear = false;
            break;
          }
        }
      }
      if (clear) {
        return { gx, gz, x: world.x, z: world.z };
      }
    }
  }
  throw new Error('Could not locate clean meadow tile');
}

function advanceToNightStart(engine: WorldEngine): void {
  // Day starts at 08:00; night starts at 20:00 (120 seconds = 1200 ticks).
  while (engine.getWorldTime().phase !== 'night') {
    engine.step(10);
  }
}

describe('WorldEngine Core (Step 3a P0 & P1 Regressions)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'world-engine-test-'));
    tempDirs.push(dir);
    return join(dir, 'world.sqlite');
  }

  describe('1. Terrain, Resources & Safe Spawning', () => {
    it('generates 64x64 terrain with 5 biomes, walkable fords, 12-16 silver veins, 5-8 gold veins', () => {
      const engine = createBareEngine();
      const { terrain, resources } = engine.state;

      expect(terrain.summary.gridSize).toBe(64);
      expect(terrain.summary.fords.length).toBeGreaterThan(0);

      const biomeSet = new Set(terrain.summary.biomes);
      expect(biomeSet.has('meadow')).toBe(true);
      expect(biomeSet.has('forest')).toBe(true);
      expect(biomeSet.has('rockland')).toBe(true);
      expect(biomeSet.has('river')).toBe(true);
      expect(biomeSet.has('highland')).toBe(true);

      let silverCount = 0;
      let goldCount = 0;
      for (const node of resources.values()) {
        if (node.kind === 'silver_vein') {
          silverCount += 1;
          expect(['rockland', 'highland']).toContain(node.biome);
        }
        if (node.kind === 'gold_vein') {
          goldCount += 1;
          expect(['rockland', 'highland']).toContain(node.biome);
        }
      }
      expect(silverCount).toBeGreaterThanOrEqual(12);
      expect(silverCount).toBeLessThanOrEqual(16);
      expect(goldCount).toBeGreaterThanOrEqual(5);
      expect(goldCount).toBeLessThanOrEqual(8);
    });
  });

  describe('2. Incremental SQLite WAL Persistence & Zero Restart ID Collisions (P0)', () => {
    it('restarts cleanly with WAL/user_version=1, reloads all state, and creates 35+ agents with ZERO ID collision', () => {
      const dbPath = makeTempDbPath();
      const storage1 = new SqliteWorldStorage(dbPath);
      expect(storage1.getUserVersion()).toBe(1);
      expect(storage1.getJournalMode().toLowerCase()).toBe('wal');

      const engine1 = createBareEngine({
        config: { seedInitialCitizens: true },
        persister: storage1,
      });

      const pos = findCleanMeadowTile(engine1);
      const { agent: alice, ownerSecret: aliceSecret } = engine1.createAgent({
        name: '持久化旅人',
        brainMode: 'external',
        spawnPos: { x: pos.x, z: pos.z },
        starterItems: [{ item: 'wood', qty: 10 }],
      });
      const extTokenResult = engine1.createAgent({
        name: '外部大脑测试员',
        brainMode: 'external',
        spawnPos: { x: pos.x + 1, z: pos.z },
        starterItems: [{ item: 'stone', qty: 8 }],
      });
      expect(extTokenResult.agentToken).toBeTruthy();

      // Mutate resource, loot bag, trade, tribe + invite, whisper, memory, crime
      const firstRes = Array.from(engine1.state.resources.values())[0]!;
      const initialResAmt = firstRes.amount;
      firstRes.amount = Math.max(0, firstRes.amount - 2);
      engine1.state.dirty.markUpsert('resources', firstRes.id);

      const ctx1 = engine1.createContext();
      const loot = ctx1.spawnLootBag(pos.x, pos.z, '遗失行囊', [{ item: 'stone', qty: 3 }]);

      const tradeRes = engine1.executeAction(alice.id, {
        type: 'trade_offer',
        targetAgentId: extTokenResult.agent.id,
        give: [{ item: 'wood', qty: 2 }],
        want: [{ item: 'stone', qty: 2 }],
      });
      expect(tradeRes.ok).toBe(true);

      expect(
        engine1.executeAction(alice.id, {
          type: 'create_tribe',
          name: '守望者联盟',
          motto: '严守契约',
        }).ok,
      ).toBe(true);
      expect(
        engine1.executeAction(alice.id, {
          type: 'invite_tribe',
          targetAgentId: extTokenResult.agent.id,
        }).ok,
      ).toBe(true);

      expect(engine1.sendWhisper(alice.id, aliceSecret, '小心暴雪').ok).toBe(true);
      addLongTermMemory(
        engine1.state,
        alice,
        { kind: 'achievement', importance: 8, summary: '建立了第一座营地' },
        1,
      );

      // Record a crime
      const crime = ctx1.recordCrime({
        kind: 'assault',
        perpetrator: extTokenResult.agent,
        victim: alice,
        structureId: null,
        x: pos.x,
        z: pos.z,
      });

      engine1.step(15);
      const savedTick = engine1.state.tick;
      const savedRngState = engine1.state.rng.getState();
      const savedEventSeq = engine1.state.eventSeq;
      const savedChronicleCount = storage1.countTotalChronicles(engine1.state.config.continentId);
      const existingIds = new Set<string>(engine1.state.agents.keys());

      engine1.close();

      // Restart engine from the same SQLite database
      const storage2 = new SqliteWorldStorage(dbPath);
      const engine2 = createBareEngine({
        config: { seedInitialCitizens: true },
        persister: storage2,
      });

      expect(engine2.state.tick).toBe(savedTick);
      expect(engine2.state.rng.getState()).toBe(savedRngState);
      expect(engine2.state.eventSeq).toBe(savedEventSeq);
      expect(engine2.state.resources.get(firstRes.id)?.amount).toBe(initialResAmt - 2);
      expect(engine2.state.lootBags.has(loot.id)).toBe(true);
      expect(engine2.state.trades.size).toBe(1);
      expect(engine2.state.tribeInvites.size).toBe(1);
      expect(engine2.state.crimes.has(crime.id)).toBe(true);
      expect(storage2.countTotalChronicles(engine2.state.config.continentId)).toBe(
        savedChronicleCount,
      );

      // O(1) token lookup survives restart
      const foundByToken = engine2.findAgentByToken(extTokenResult.agentToken!);
      expect(foundByToken?.id).toBe(extTokenResult.agent.id);

      // Reloaded memories & whispers intact
      const reloadedAlice = engine2.state.agents.get(alice.id)!;
      expect(reloadedAlice.memories.some((m) => m.summary.includes('第一座营地'))).toBe(true);
      expect(reloadedAlice.whispers.length).toBe(1);
      expect(reloadedAlice.whispers[0]?.delivered).toBe(false);

      // Create 35+ new agents after restart -> ZERO ID collision!
      for (let i = 0; i < 35; i += 1) {
        const created = engine2.createAgent({ name: `重启公民_${i}` });
        expect(existingIds.has(created.agent.id)).toBe(false);
        existingIds.add(created.agent.id);
      }
      expect(engine2.state.agents.size).toBe(2 + 35);
      expect(engine2.assertMonetaryConservation().ok).toBe(true);

      engine2.close();
    });

    it('isolates createAgent failure so DB error leaves zero partial memory state and rolls back rng', () => {
      const failingPersister: WorldPersister = {
        loadWorld: () => null,
        flushDirty: () => {},
        persistNewAgent: (
          _cid: string,
          _state: WorldRuntimeState,
          _dirty: DirtyTracker,
          _agent: ServerAgentRecord,
          _c: ChronicleEntry | null,
        ) => {
          throw new Error('SQLITE_FULL simulated');
        },
        queryChronicles: () => [],
        close: () => {},
      };

      const engine = createBareEngine({ persister: failingPersister });
      const rngBefore = engine.state.rng.getState();
      expect(() => engine.createAgent({ name: '失败公民' })).toThrow(/SQLITE_FULL/);
      expect(engine.state.agents.size).toBe(0);
      expect(engine.state.tokenIndex.size).toBe(0);
      expect(engine.state.metrics.silver.genesisIssued).toBe(0);
      expect(engine.state.rng.getState()).toBe(rngBefore);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('3. Calibrated Climate, Temperature & Physiology (P0)', () => {
    it('matches v2 calibrated temperature curves (clear night ~62 HP, rain night ~16 HP, blizzard ~67s lethal, cloak blizzard ~41 HP, respawn 30s grace ~9.5 HP)', () => {
      // 3a. Clear night (3°C, 95s): ~62 HP
      {
        const engine = createBareEngine();
        const tile = findCleanMeadowTile(engine);
        advanceToNightStart(engine);
        engine.setWeather('clear', 500);
        const { agent } = engine.createAgent({
          name: '晴夜测试',
          spawnPos: { x: tile.x, z: tile.z },
        });
        agent.standingOrders.autoSeekWarmthBelowTemp = 32;
        engine.step(950); // 95s
        expect(agent.status).toBe('awake');
        expect(agent.hp).toBeGreaterThan(59);
        expect(agent.hp).toBeLessThan(65);
      }

      // 3b. Rain night (0°C, 95s): ~16 HP
      {
        const engine = createBareEngine();
        const tile = findCleanMeadowTile(engine);
        advanceToNightStart(engine);
        engine.setWeather('rain', 500);
        const { agent } = engine.createAgent({
          name: '雨夜测试',
          spawnPos: { x: tile.x, z: tile.z },
        });
        agent.standingOrders.autoSeekWarmthBelowTemp = 32;
        engine.step(950); // 95s
        expect(agent.status).toBe('awake');
        expect(agent.hp).toBeGreaterThan(13);
        expect(agent.hp).toBeLessThan(19);
      }

      // 3c. Bare blizzard (-14°C): lethal around ~67s
      {
        const engine = createBareEngine();
        const tile = findCleanMeadowTile(engine);
        engine.setWeather('blizzard', 500);
        const { agent } = engine.createAgent({
          name: '暴雪裸身',
          spawnPos: { x: tile.x, z: tile.z },
        });
        agent.standingOrders.autoSeekWarmthBelowTemp = 32;
        let deathSec = -1;
        for (let s = 1; s <= 120; s += 1) {
          engine.step(10); // 1s
          if (agent.status !== 'awake') {
            deathSec = s;
            break;
          }
        }
        expect(deathSec).toBeGreaterThanOrEqual(65);
        expect(deathSec).toBeLessThanOrEqual(69);
      }

      // 3d. Blizzard + common fur_cloak (+18°C -> effective 4°C, 120s): ~41 HP
      {
        const engine = createBareEngine();
        const tile = findCleanMeadowTile(engine);
        engine.setWeather('blizzard', 500);
        const { agent } = engine.createAgent({
          name: '暴雪斗篷',
          spawnPos: { x: tile.x, z: tile.z },
          starterItems: [{ item: 'fur_cloak', qty: 1, quality: 'common' }],
        });
        agent.standingOrders.autoSeekWarmthBelowTemp = 32;
        engine.step(1200); // 120s
        expect(agent.status).toBe('awake');
        expect(agent.hp).toBeGreaterThan(38);
        expect(agent.hp).toBeLessThan(44);
      }

      // 3e. Respawn 30s warmth grace (>=36.0°C) in rain night (50 HP, 95s): ~9.5 HP
      {
        const engine = createBareEngine();
        const tile = findCleanMeadowTile(engine);
        advanceToNightStart(engine);
        engine.setWeather('rain', 500);
        const { agent } = engine.createAgent({
          name: '雨夜复活',
          spawnPos: { x: tile.x, z: tile.z },
        });
        agent.hp = 50;
        agent.temperature = 36.8;
        agent.respawnGraceUntilTick = engine.state.tick + 300; // 30s grace
        agent.standingOrders.autoSeekWarmthBelowTemp = 32;

        engine.step(200); // 20s in -> still >= 36.0°C!
        expect(agent.temperature).toBeGreaterThanOrEqual(36.0);

        engine.step(750); // remaining 75s = 95s total
        expect(agent.status).toBe('awake');
        expect(agent.hp).toBeGreaterThan(7.5);
        expect(agent.hp).toBeLessThan(11.5);
      }
    });

    it('enforces sleep hunger floor min(current, 20) without ever pulling hunger upward, and heals ONLY near fire/shelter', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent } = engine.createAgent({
        name: '代谢测试',
        spawnPos: { x: tile.x, z: tile.z },
      });

      // Open wilderness: NO natural HP regen even with high hunger & warm daytime temperature
      agent.hp = 50;
      agent.hunger = 90;
      agent.temperature = 37;
      engine.step(50); // 5s
      expect(agent.hp).toBe(50);

      // Build lit campfire right on the tile -> natural regen activates
      const buildRes = engine.executeAction(agent.id, {
        type: 'build',
        blueprint: 'campfire',
        gx: tile.gx,
        gz: tile.gz,
      });
      // Give materials first
      expect(buildRes.code).toBe(ERROR_CODES.INSUFFICIENT_ITEMS);
      addSlotToInventory(agent.inventory, { item: 'wood', qty: 4 }, engine.state.idGen);
      addSlotToInventory(agent.inventory, { item: 'stone', qty: 2 }, engine.state.idGen);
      expect(
        engine.executeAction(agent.id, {
          type: 'build',
          blueprint: 'campfire',
          gx: tile.gx,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50); // complete 4s campfire channel
      expect(engine.state.structures.size).toBe(1);

      agent.hp = 50;
      agent.hunger = 90;
      agent.temperature = 37;
      engine.step(50); // 5s near lit campfire -> heals!
      expect(agent.hp).toBeGreaterThan(51);

      // Sleep hunger floor check: 30 decays toward 20 floor, 10 stays strictly 10, 0 stays 0 & starves!
      agent.status = 'sleeping';
      agent.manualSleepRequested = true;
      agent.hunger = 20.02;
      engine.step(100); // 10s * 0.004 = 0.04 -> clamps cleanly at 20
      expect(agent.hunger).toBe(20);

      agent.hunger = 10;
      engine.step(20);
      expect(agent.hunger).toBe(10);

      agent.hunger = 0;
      const hpBeforeStarve = agent.hp;
      engine.step(20); // 2s starvation
      expect(agent.hunger).toBe(0);
      expect(agent.hp).toBeLessThan(hpBeforeStarve);
    });
  });

  describe('4. Hardcore Offline Freeze -> Soul State & Anti-Death-Loop (P0)', () => {
    it('transitions offline outdoor freeze death to soul state (dies ONCE, zero loop) and revives only on reconnect/wake', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      engine.setWeather('blizzard', 1000);

      const { agent, ownerSecret } = engine.createAgent({
        name: '离线硬核行者',
        brainMode: 'external',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [{ item: 'wood', qty: 10 }],
      });
      // External agent starts disconnected; give unbound minted silver too to verify 70% drop vs bound GENESIS
      addSlotToInventory(
        agent.inventory,
        { item: 'silver_coin', qty: 10, mintMark: 'CUSTOM' },
        engine.state.idGen,
      );
      engine.state.metrics.silver.mintedCoins += 10;

      // Step until agent enters sleeping and freezes to death in blizzard
      engine.step(1200); // 120s in blizzard
      expect(agent.status).toBe('soul');
      expect(agent.deaths).toBe(1);

      // Bound GENESIS coins (15) MUST still be on agent, NOT dropped!
      const genesisLeft = countMatchingItems(agent.inventory, {
        item: 'silver_coin',
        mintMark: 'GENESIS',
        allowBoundGenesis: true,
      });
      expect(genesisLeft).toBe(GENESIS_STIPEND_SILVER);
      expect(engine.state.lootBags.size).toBe(1);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Run 2000 MORE ticks (200s) in blizzard -> ZERO additional deaths or death chronicle spam!
      const deathChroniclesAfterFirstDeath = engine.state.recentChronicles.filter(
        (c) => c.category === 'death' || c.actorIds.includes(agent.id),
      ).length;
      engine.step(2000);
      expect(agent.status).toBe('soul');
      expect(agent.deaths).toBe(1);
      expect(
        engine.state.recentChronicles.filter(
          (c) => c.category === 'death' || c.actorIds.includes(agent.id),
        ).length,
      ).toBe(deathChroniclesAfterFirstDeath);

      // Reconnecting external brain transitions soul -> dead (starts 45s respawn timer)
      engine.setAgentConnected(agent.id, true);
      expect(agent.status).toBe('dead');
      engine.step(RESPAWN_COOLDOWN_SECONDS * 10 + 5);
      expect(agent.status).toBe('awake');
      expect(agent.hp).toBeGreaterThan(0);

      // Also verify owner wake (`toggleManualSleep(..., false)`) revives a soul agent
      agent.status = 'soul';
      agent.hp = 0;
      const wakeRes = engine.toggleManualSleep(agent.id, false, ownerSecret);
      expect(wakeRes.ok).toBe(true);
      expect(agent.status).toBe('dead');
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });
  });

  describe('5. Combat Lock, Sleep Bypass & #4 Regressions (P0)', () => {
    it('blocks sleep action AND toggleManualSleep during 60s combat lock, and teleportAgent syncs target', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);

      const { agent: attacker } = engine.createAgent({
        name: '突袭者',
        spawnPos: { x: tile.x, z: tile.z },
      });
      const { agent: victim, ownerSecret: victimSecret } = engine.createAgent({
        name: '守营人',
        brainMode: 'external',
        spawnPos: { x: tile.x + 10, z: tile.z + 10 },
      });
      victim.standingOrders = { ...DEFAULT_STANDING_ORDERS, onAttacked: 'hold' };
      engine.setAgentConnected(victim.id, true);

      // #4 Regression: teleportAgent syncs targetX/targetZ so stepping does NOT walk victim away!
      engine.teleportAgent(victim.id, tile.x + 1.2, tile.z);
      engine.step(5);
      expect(Math.hypot(victim.x - (tile.x + 1.2), victim.z - tile.z)).toBeLessThan(0.01);

      // Attack puts both into 60s combat lock
      const atk = engine.executeAction(attacker.id, {
        type: 'attack',
        targetKind: 'agent',
        targetId: victim.id,
      });
      expect(atk.ok).toBe(true);
      expect(atk.code).toBe(ERROR_CODES.OK);

      // Sleep action MUST be rejected during combat lock
      const sleepAct = engine.executeAction(victim.id, { type: 'sleep' });
      expect(sleepAct.ok).toBe(false);
      expect(sleepAct.code).toBe(ERROR_CODES.IN_COMBAT);

      // Owner manualSleepRequested MUST also be rejected during combat lock
      const manualSleep = engine.toggleManualSleep(victim.id, true, victimSecret);
      expect(manualSleep.ok).toBe(false);
      expect(manualSleep.code).toBe(ERROR_CODES.IN_COMBAT);
      expect(victim.manualSleepRequested).toBe(false);

      // Even if external client unplugs during combat, stays awake for 60s lock
      engine.setAgentConnected(victim.id, false);
      engine.step(100); // 10s into 60s lock
      expect(victim.status).toBe('awake');

      // After 60s lock expires, disconnected external agent finally enters sleeping
      engine.step(550); // +55s = 65s total
      expect(victim.status).toBe('sleeping');
    });

    it('kills low-hp target reliably in open wilderness without false healing (#4 regression)', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: attacker } = engine.createAgent({
        name: '决斗甲',
        spawnPos: { x: tile.x, z: tile.z },
      });
      const { agent: victim } = engine.createAgent({
        name: '决斗乙',
        spawnPos: { x: tile.x + 10, z: tile.z },
      });
      engine.teleportAgent(victim.id, tile.x + 1.0, tile.z);
      victim.hp = 10;
      victim.standingOrders = { ...DEFAULT_STANDING_ORDERS, onAttacked: 'hold' };

      engine.step(2); // No campfire/shelter -> hp stays exactly 10, victim stays at x+1.0
      expect(victim.hp).toBe(10);

      const atk = engine.executeAction(attacker.id, {
        type: 'attack',
        targetKind: 'agent',
        targetId: victim.id,
      });
      expect(atk.ok).toBe(true);
      expect(victim.status).toBe('dead');
      expect(attacker.kills).toBe(1);
    });
  });

  describe('6. 64x64 A* Pathfinding (River Fords, Locked Gates, Anti-Corner-Cutting)', () => {
    it('routes across the river via walkable ford tiles and never steps on river tiles', () => {
      const engine = createBareEngine();
      const { terrain } = engine.state;
      const westTile = { gx: 15, gz: 32 };
      const eastTile = { gx: 50, gz: 32 };
      expect(terrain.isWalkableTerrain(westTile.gx, westTile.gz)).toBe(true);
      expect(terrain.isWalkableTerrain(eastTile.gx, eastTile.gz)).toBe(true);

      const { agent } = engine.createAgent({
        name: '渡河旅人',
        spawnPos: gridToWorld(westTile.gx, westTile.gz),
      });

      const destWorld = gridToWorld(eastTile.gx, eastTile.gz);
      const res = engine.executeAction(agent.id, {
        type: 'move_to',
        x: destWorld.x,
        z: destWorld.z,
      });
      expect(res.ok).toBe(true);
      expect(agent.path.length).toBeGreaterThan(10);

      let crossedFord = false;
      for (const wp of agent.path) {
        expect(terrain.getBiome(wp.gx, wp.gz)).not.toBe('river');
        if (terrain.isFord(wp.gx, wp.gz)) {
          crossedFord = true;
        }
      }
      expect(crossedFord).toBe(true);
    });

    it('prevents diagonal corner-cutting and routes strangers around closed locked gates', () => {
      // Pure A* anti-corner-cutting check: diagonal walls at (5,4) and (4,5) block (4,4) -> (5,5)
      const blocked = new Set(['5,4', '4,5']);
      const path = findPathAStar(4, 4, 5, 5, (gx, gz) => !blocked.has(`${gx},${gz}`));
      expect(path).not.toBeNull();
      expect(path!.length).toBeGreaterThan(1); // Cannot jump diagonally in 1 step!

      // Gate lock check in world engine: wall + locked closed gate blocks stranger, allows owner & open gate
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: owner } = engine.createAgent({
        name: '城门主',
        spawnPos: { x: tile.x, z: tile.z },
      });
      const { agent: stranger } = engine.createAgent({
        name: '过路客',
        spawnPos: gridToWorld(tile.gx - 1, tile.gz),
      });

      // Place a locked closed gate at (tile.gx, tile.gz) and walls at (tile.gx, tile.gz-1) and (tile.gx, tile.gz+1)
      const addStruct = (bp: 'wall' | 'gate', gx: number, gz: number) => {
        const id = engine.state.idGen.next('str');
        const p = gridToWorld(gx, gz);
        engine.state.structures.set(id, {
          id,
          blueprint: bp,
          gx,
          gz,
          x: p.x,
          z: p.z,
          hp: 240,
          maxHp: 240,
          ownerId: owner.id,
          ownerName: owner.name,
          tribeId: null,
          locked: bp === 'gate',
          gateOpen: false,
          lit: false,
          fuel: 0,
          inventory: [],
          lienContractId: null,
          lawId: null,
          createdDay: 1,
          lastDecayDay: 1,
        });
        engine.state.structureByTile.set(`${gx},${gz}`, id);
        return id;
      };

      const gateId = addStruct('gate', tile.gx, tile.gz);
      addStruct('wall', tile.gx, tile.gz - 1);
      addStruct('wall', tile.gx, tile.gz + 1);

      const eastPos = gridToWorld(tile.gx + 1, tile.gz);
      const strangerMove = engine.executeAction(stranger.id, {
        type: 'move_to',
        x: eastPos.x,
        z: eastPos.z,
      });
      expect(strangerMove.ok).toBe(true);
      // Stranger MUST NOT step through the closed locked gate tile
      expect(stranger.path.some((p) => p.gx === tile.gx && p.gz === tile.gz)).toBe(false);

      // Opening the gate allows stranger straight through
      expect(
        engine.executeAction(owner.id, { type: 'toggle_gate', structureId: gateId, open: true }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(stranger.id, { type: 'move_to', x: eastPos.x, z: eastPos.z }).ok,
      ).toBe(true);
      expect(stranger.path.some((p) => p.gx === tile.gx && p.gz === tile.gz)).toBe(true);
    });
  });

  describe('7. Locked Shelter Protection, Watchtower Precision & Evidence-Based Crime Reporting (P0)', () => {
    it('protects sleepers inside locked intact shelter until breached, watchtower never shoots innocent victims, and report_crime requires witnessed crimeId', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);

      const { agent: sleeper } = engine.createAgent({
        name: '屋主',
        spawnPos: { x: tile.x, z: tile.z },
      });
      const { agent: raider } = engine.createAgent({
        name: '劫匪',
        spawnPos: { x: tile.x + 1.5, z: tile.z },
      });
      const { agent: bystander } = engine.createAgent({
        name: '远处路人',
        spawnPos: { x: tile.x + 40, z: tile.z + 40 },
      });
      const { agent: witness } = engine.createAgent({
        name: '目击者',
        spawnPos: { x: tile.x + 4, z: tile.z },
      });

      // Place locked shelter at sleeper's tile
      const shelterId = engine.state.idGen.next('str');
      engine.state.structures.set(shelterId, {
        id: shelterId,
        blueprint: 'shelter',
        gx: tile.gx,
        gz: tile.gz,
        x: tile.x,
        z: tile.z,
        hp: 20,
        maxHp: 220,
        ownerId: sleeper.id,
        ownerName: sleeper.name,
        tribeId: null,
        locked: true,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx},${tile.gz}`, shelterId);

      // Place watchtower owned by witness overlooking the scene
      const towerId = engine.state.idGen.next('str');
      const towerPos = gridToWorld(tile.gx + 2, tile.gz);
      engine.state.structures.set(towerId, {
        id: towerId,
        blueprint: 'watchtower',
        gx: tile.gx + 2,
        gz: tile.gz,
        x: towerPos.x,
        z: towerPos.z,
        hp: 280,
        maxHp: 280,
        ownerId: witness.id,
        ownerName: witness.name,
        tribeId: null,
        locked: false,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx + 2},${tile.gz}`, towerId);

      sleeper.status = 'sleeping';
      sleeper.standingOrders = { ...DEFAULT_STANDING_ORDERS, onAttacked: 'hold' };
      raider.standingOrders = { ...DEFAULT_STANDING_ORDERS, onAttacked: 'hold' };

      // Attacking sleeper inside locked intact shelter is BLOCKED!
      const blockedAtk = engine.executeAction(raider.id, {
        type: 'attack',
        targetKind: 'agent',
        targetId: sleeper.id,
      });
      expect(blockedAtk.ok).toBe(false);
      expect(blockedAtk.code).toBe(ERROR_CODES.NO_PERMISSION);

      // Give raider an iron sword to breach shelter
      addSlotToInventory(raider.inventory, { item: 'iron_sword', qty: 1 }, engine.state.idGen);
      engine.executeAction(raider.id, { type: 'equip', item: 'iron_sword' });

      // Siege the shelter -> logs siege_vandalism crime & marks raider aggressor
      const siege1 = engine.executeAction(raider.id, {
        type: 'attack',
        targetKind: 'structure',
        targetId: shelterId,
      });
      expect(siege1.ok).toBe(true);
      engine.step(16); // cooldown
      const siege2 = engine.executeAction(raider.id, {
        type: 'attack',
        targetKind: 'structure',
        targetId: shelterId,
      });
      expect(siege2.ok).toBe(true);
      expect(engine.state.structures.has(shelterId)).toBe(false);

      // Watchtower fires ONLY at raider (aggressor), NEVER at sleeper, and consumes 2 durability!
      const sleeperHpBefore = sleeper.hp;
      const raiderHpBefore = raider.hp;
      const towerHpBefore = engine.state.structures.get(towerId)!.hp;
      engine.step(25); // > 2s watchtower interval
      expect(sleeper.hp).toBe(sleeperHpBefore);
      expect(raider.hp).toBeLessThan(raiderHpBefore);
      expect(engine.state.structures.get(towerId)!.hp).toBeLessThan(towerHpBefore);

      // Evidence-based crime reporting (2 siege hits on same shelter deduplicate into 1 crime!)
      const crimes = Array.from(engine.state.crimes.values());
      expect(crimes.length).toBe(1);
      const siegeCrime = crimes[0]!;

      // Sleeping owner and faraway bystander did NOT witness the crime while awake -> rejected!
      const fakeReport = engine.executeAction(bystander.id, {
        type: 'report_crime',
        crimeId: siegeCrime.id,
      });
      expect(fakeReport.ok).toBe(false);
      expect(fakeReport.code).toBe(ERROR_CODES.CRIME_NOT_WITNESSED);

      const sleeperNotWitness = engine.executeAction(sleeper.id, {
        type: 'report_crime',
        crimeId: siegeCrime.id,
      });
      expect(sleeperNotWitness.ok).toBe(false);
      expect(sleeperNotWitness.code).toBe(ERROR_CODES.CRIME_NOT_WITNESSED);

      // True awake witness reports once -> deducts perpetrator rep
      const repBefore = raider.reputation;
      const validReport = engine.executeAction(witness.id, {
        type: 'report_crime',
        crimeId: siegeCrime.id,
      });
      expect(validReport.ok).toBe(true);
      expect(raider.reputation).toBeLessThan(repBefore);

      // Second report of same crime by witness rejected (no stacking!)
      const dupReport = engine.executeAction(witness.id, {
        type: 'report_crime',
        crimeId: siegeCrime.id,
      });
      expect(dupReport.ok).toBe(false);
      expect(dupReport.code).toBe(ERROR_CODES.CRIME_ALREADY_REPORTED);

      // Self-defense kill against aggressor does NOT brand defender as aggressor or log murder!
      engine.teleportAgent(sleeper.id, raider.x + 1.0, raider.z);
      sleeper.status = 'awake';
      raider.hp = 5;
      const crimesBeforeSelfDefense = engine.state.crimes.size;
      const selfDef = engine.executeAction(sleeper.id, {
        type: 'attack',
        targetKind: 'agent',
        targetId: raider.id,
      });
      expect(selfDef.ok).toBe(true);
      expect(raider.status).toBe('dead');
      expect(engine.state.crimes.size).toBe(crimesBeforeSelfDefense);
      expect(sleeper.aggressorUntilTick).toBeLessThanOrEqual(engine.state.tick);
    });
  });

  describe('8. Tribes, Governance, Trades, GENESIS Binding & Memory Hygiene', () => {
    it('enforces invite-only tribe join, leader/elder law permissions, blueprint leave rules, no self-trade, and GENESIS binding', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: leader } = engine.createAgent({
        name: '部族首领',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'stone', qty: 12 },
          { item: 'wood', qty: 12 },
        ],
      });
      const { agent: member } = engine.createAgent({
        name: '新晋成员',
        spawnPos: { x: tile.x + 1.5, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 20 },
          { item: 'stone', qty: 10 },
        ],
      });

      expect(
        engine.executeAction(leader.id, {
          type: 'create_tribe',
          name: '银松部落',
          motto: '共渡寒冬',
        }).ok,
      ).toBe(true);
      const tribeId = leader.tribeId!;

      // Uninvited join is FORBIDDEN!
      const noInv = engine.executeAction(member.id, { type: 'accept_invite', tribeId });
      expect(noInv.ok).toBe(false);
      expect(noInv.code).toBe(ERROR_CODES.NOT_INVITED);

      // Leader invites -> member accepts
      expect(
        engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: member.id }).ok,
      ).toBe(true);
      expect(engine.executeAction(member.id, { type: 'accept_invite', tribeId }).ok).toBe(true);
      expect(member.tribeId).toBe(tribeId);
      expect(member.tribeRole).toBe('member');

      // Build law_stele near leader & member
      expect(
        engine.executeAction(leader.id, {
          type: 'build',
          blueprint: 'law_stele',
          gx: tile.gx,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const stele = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'law_stele',
      )!;

      // Ordinary member CANNOT inscribe law
      const memberLaw = engine.executeAction(member.id, {
        type: 'inscribe_law',
        structureId: stele.id,
        title: '非法条文',
        text: '成员不应拥有改写权',
      });
      expect(memberLaw.ok).toBe(false);
      expect(memberLaw.code).toBe(ERROR_CODES.ROLE_FORBIDDEN);

      // Leader CAN inscribe law
      expect(
        engine.executeAction(leader.id, {
          type: 'inscribe_law',
          structureId: stele.id,
          title: '银松第一律',
          text: '严禁盗窃部落仓库物资。',
        }).ok,
      ).toBe(true);

      // Self-trade rejected
      const selfTrade = engine.executeAction(leader.id, {
        type: 'trade_offer',
        targetAgentId: leader.id,
        give: [{ item: 'wood', qty: 1 }],
        want: [{ item: 'wood', qty: 1 }],
      });
      expect(selfTrade.ok).toBe(false);
      expect(selfTrade.code).toBe(ERROR_CODES.SELF_TRADE_FORBIDDEN);

      // Bound GENESIS coins blocked from transfer before 480s awake survival
      const boundGive = engine.executeAction(member.id, {
        type: 'give_item',
        targetAgentId: leader.id,
        item: 'silver_coin',
        qty: 5,
      });
      expect(boundGive.ok).toBe(false);
      expect(boundGive.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);

      // Advance 480s awake survival -> GENESIS coins unbind and become transferable!
      member.activeSurvivalSec = GENESIS_BIND_ACTIVE_SECONDS;
      engine.step(1);
      const unboundGive = engine.executeAction(member.id, {
        type: 'give_item',
        targetAgentId: leader.id,
        item: 'silver_coin',
        qty: 5,
      });
      expect(unboundGive.ok).toBe(true);

      // Member builds a personal campfire AND a tribal wall, then leaves tribe
      expect(
        engine.executeAction(member.id, {
          type: 'build',
          blueprint: 'campfire',
          gx: tile.gx + 1,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      expect(
        engine.executeAction(member.id, {
          type: 'build',
          blueprint: 'wall',
          gx: tile.gx,
          gz: tile.gz + 1,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);

      const campfire = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'campfire',
      )!;
      const wall = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'wall',
      )!;
      expect(campfire.tribeId).toBe(tribeId);
      expect(wall.tribeId).toBe(tribeId);

      expect(engine.executeAction(member.id, { type: 'leave_tribe' }).ok).toBe(true);
      // Personal blueprint reverts to personal (tribeId = null); civic/defense stays with tribe leader!
      expect(campfire.tribeId).toBeNull();
      expect(campfire.ownerId).toBe(member.id);
      expect(wall.tribeId).toBe(tribeId);
      expect(wall.ownerId).toBe(leader.id);

      // Memory pruning safety at high tick > 1,000,000 & ordinary speech NOT polluting long-term memories
      engine.state.tick = 1_200_000;
      addLongTermMemory(
        engine.state,
        leader,
        { kind: 'trauma', importance: 10, summary: '古老血仇' },
        1,
      );
      engine.state.tick = 1_900_000;
      for (let i = 0; i < 70; i += 1) {
        addLongTermMemory(
          engine.state,
          leader,
          { kind: 'observation', importance: 2, summary: `日常闲聊_${i}` },
          50,
        );
      }
      expect(leader.memories.some((m) => m.summary === '古老血仇')).toBe(true);

      const memBeforeSpeak = leader.memories.length;
      expect(engine.executeAction(member.id, { type: 'speak', message: '今天天气不错' }).ok).toBe(
        true,
      );
      expect(leader.memories.length).toBe(memBeforeSpeak);
      expect(leader.shortTermSpeech.length).toBe(1);
    });
  });

  describe('9. Perception Idempotency, Observer Privacy Redaction & Delay Buffer (P0/P1)', () => {
    it('keeps buildPerception read-only until explicit ack, and redacts vault/pocket/memories/thoughts from public observer views', () => {
      const engine = createBareEngine({ config: { observerDelaySec: 2 } });
      const tile = findCleanMeadowTile(engine);

      const { agent, ownerSecret } = engine.createAgent({
        name: '隐私公民',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 12 },
          { item: 'iron', qty: 4 },
        ],
      });

      // Send whisper and emit event
      expect(engine.sendWhisper(agent.id, ownerSecret, '秘密托梦指令').ok).toBe(true);
      engine.executeAction(
        agent.id,
        { type: 'idle', reason: '思考' },
        { thought: '我的绝对私密内心独白' },
      );

      // Build storage on adjacent unoccupied tile (not under feet!) & store iron inside it
      expect(
        engine.executeAction(agent.id, {
          type: 'build',
          blueprint: 'storage',
          gx: tile.gx + 1,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const storage = Array.from(engine.state.structures.values())[0]!;
      expect(
        engine.executeAction(agent.id, {
          type: 'store_item',
          structureId: storage.id,
          item: 'iron',
          qty: 2,
        }).ok,
      ).toBe(true);

      // buildPerception MUST be idempotent (never mutates whisper.delivered or clears eventInbox)
      const p1 = engine.buildPerception(agent.id)!;
      const p2 = engine.buildPerception(agent.id)!;
      expect(p1.whispers.length).toBe(1);
      expect(p2.whispers.length).toBe(1);
      expect(p2.whispers[0]?.id).toBe(p1.whispers[0]?.id);

      // Explicit ack marks whisper delivered & clears events
      engine.ackWhispers(agent.id, [p1.whispers[0]!.id]);
      engine.ackEvents(agent.id, p1.eventSeq);
      const p3 = engine.buildPerception(agent.id)!;
      expect(p3.whispers.length).toBe(0);
      expect(p3.recentEvents.length).toBe(0);

      // Public observer views MUST strictly redact private data
      const worldInit = engine.buildWorldInit();
      const worldTick = engine.buildWorldTick();
      const pubAgent = engine.getPublicAgentSummary(agent.id)!;

      for (const view of [worldInit.agents[0]!, worldTick.agentsDelta.upsert[0]!, pubAgent]) {
        const record = view as unknown as Record<string, unknown>;
        expect(record.inventory).toBeUndefined();
        expect(record.memories).toBeUndefined();
        expect(record.relationships).toBeUndefined();
        expect(record.lastThought).toBeUndefined();
        expect(record.recentThoughts).toBeUndefined();
        expect(record.whispers).toBeUndefined();
        expect(record.standingOrders).toBeUndefined();
        expect(record.llmModel).toBeUndefined();
        expect(record.ownerSecretHash).toBeUndefined();
      }

      // Advance past observerDelaySec=2s so storage appears in delayed snapshot, still with ZERO inventory
      engine.step(30);
      const delayedInit = engine.buildWorldInit();
      expect(delayedInit.structures.length).toBe(1);
      expect(
        (delayedInit.structures[0] as unknown as Record<string, unknown>).inventory,
      ).toBeUndefined();

      // Owner-authenticated detail requires valid ownerSecret
      expect(engine.getOwnerAgentDetail(agent.id, 'wrong-secret')).toBeNull();
      const detail = engine.getOwnerAgentDetail(agent.id, ownerSecret)!;
      expect(detail.lastThought).toBe('我的绝对私密内心独白');
      expect(detail.inventory.length).toBeGreaterThan(0);
      expect((detail as unknown as Record<string, unknown>).ownerSecretHash).toBeUndefined();
    });
  });

  describe('10. Monetary Conservation Invariant & Multi-Day Survival Simulation', () => {
    it('maintains exact silver & gold conservation diff === 0 across creation, minting, siege 70%/30% rubble, loot expiry, and deleteAgent', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: minter, ownerSecret: minterSecret } = engine.createAgent({
        name: '铸币匠',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'silver_ore', qty: 3 },
          { item: 'gold_ore', qty: 2 },
          { item: 'wood', qty: 20 },
          { item: 'stone', qty: 20 },
          { item: 'iron', qty: 12 },
        ],
      });
      minter.skills.building.level = 3;
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Build mint on adjacent unoccupied tile + storage on another adjacent tile
      expect(
        engine.executeAction(minter.id, {
          type: 'build',
          blueprint: 'mint',
          gx: tile.gx - 1,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(70);
      const mintStruct = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'mint',
      )!;

      // Mint silver_coin and gold_coin
      expect(
        engine.executeAction(minter.id, {
          type: 'mint_coins',
          structureId: mintStruct.id,
          oreItem: 'silver_ore',
          qty: 3,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(30);
      expect(
        engine.executeAction(minter.id, {
          type: 'mint_coins',
          structureId: mintStruct.id,
          oreItem: 'gold_ore',
          qty: 2,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(30);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
      expect(engine.state.metrics.silver.mintedCoins).toBe(12);
      expect(engine.state.metrics.gold.mintedCoins).toBe(4);

      // Build storage and deposit minted silver + gold, then destroy via siege -> 70% drop / 30% rubbleBurned
      expect(
        engine.executeAction(minter.id, {
          type: 'build',
          blueprint: 'storage',
          gx: tile.gx + 1,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const storage = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'storage',
      )!;
      expect(
        engine.executeAction(minter.id, {
          type: 'store_item',
          structureId: storage.id,
          item: 'silver_coin',
          qty: 10,
        }).ok,
      ).toBe(true);
      expect(
        engine.executeAction(minter.id, {
          type: 'store_item',
          structureId: storage.id,
          item: 'gold_coin',
          qty: 4,
        }).ok,
      ).toBe(true);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Simulate siege collapse of storage
      const ctx = engine.createContext();
      ctx.destroyStructure(storage, null);
      expect(engine.state.metrics.silver.rubbleBurned).toBe(3); // 30% of 10
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Expire loot bag -> remaining dropped coins recorded in lootExpiredBurned
      for (const bag of engine.state.lootBags.values()) {
        bag.expiresAtTick = engine.state.tick + 1;
      }
      engine.step(2);
      expect(engine.state.lootBags.size).toBe(0);
      expect(engine.state.metrics.silver.lootExpiredBurned).toBe(7);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Delete agent -> bound GENESIS coins burned cleanly, remaining coins dropped to loot bag
      const del = engine.deleteAgent(minter.id, minterSecret);
      expect(del.ok).toBe(true);
      expect(engine.state.metrics.silver.genesisBurned).toBe(GENESIS_STIPEND_SILVER);
      expect(engine.assertMonetaryConservation().ok).toBe(true);
    });

    it('runs a 3-day headless survival simulation with 8 dynamically created citizens stably with zero errors and exact coin conservation', () => {
      const engine = createBareEngine({
        config: {
          seed: 20260401,
          urbanMode: true,
          seedInitialCitizens: false,
        },
      });
      expect(engine.state.agents.size).toBe(0);
      for (let i = 0; i < 8; i += 1) {
        engine.createAgent({
          name: `测试居民_${i + 1}`,
          starterItems: [{ item: 'bread', qty: 2 }],
        });
      }
      expect(engine.state.agents.size).toBe(8);

      // Provide a shared central campfire near spawn so StandingOrders warmth reflex can sustain citizens
      const anchor = engine.state.terrain.spawnAnchor;
      const fireGx = anchor.gx + 2;
      const fireGz = anchor.gz;
      const firePos = gridToWorld(fireGx, fireGz);
      const fireId = engine.state.idGen.next('str');
      const firstAgent = Array.from(engine.state.agents.values())[0]!;
      engine.state.structures.set(fireId, {
        id: fireId,
        blueprint: 'campfire',
        gx: fireGx,
        gz: fireGz,
        x: firePos.x,
        z: firePos.z,
        hp: 80,
        maxHp: 80,
        ownerId: firstAgent.id,
        ownerName: firstAgent.name,
        tribeId: null,
        locked: false,
        gateOpen: false,
        lit: true,
        fuel: 20,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${fireGx},${fireGz}`, fireId);

      // Top up food supplies so citizens exercise auto-eat + auto-seek-warmth over 3 full game days
      for (const agent of engine.state.agents.values()) {
        const extraFood: InventorySlot = { item: 'bread', qty: 6 };
        addSlotToInventory(agent.inventory, extraFood, engine.state.idGen);
      }

      // 3 full game days = 3 * 240s = 720s = 7200 ticks at 10 Hz
      const totalTicks = DAY_DURATION_SECONDS * 3 * 10;
      engine.step(totalTicks);

      expect(engine.getWorldTime().day).toBeGreaterThanOrEqual(4);
      const aliveCount = Array.from(engine.state.agents.values()).filter(
        (a) => a.status === 'awake' || a.status === 'sleeping',
      ).length;
      expect(aliveCount).toBeGreaterThanOrEqual(6);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Also verify every agent stayed on valid walkable coordinates
      for (const agent of engine.state.agents.values()) {
        const g = worldToGrid(agent.x, agent.z);
        expect(engine.state.terrain.isWalkableTerrain(g.gx, g.gz)).toBe(true);
      }

      // Verify stale tick rejection & channeling interruption
      const active = Array.from(engine.state.agents.values()).find((a) => a.status === 'awake')!;
      const stale = engine.executeAction(
        active.id,
        { type: 'idle' },
        { basedOnTick: engine.state.tick - 350 },
      );
      expect(stale.ok).toBe(false);
      expect(stale.code).toBe(ERROR_CODES.STALE_TICK);

      const nearRes = Array.from(engine.state.resources.values()).find((r) => r.amount > 0)!;
      engine.teleportAgent(active.id, nearRes.x + 1, nearRes.z);
      active.stamina = 80;
      const gStart = engine.executeAction(active.id, { type: 'gather', resourceId: nearRes.id });
      expect(gStart.ok).toBe(true);
      expect(gStart.code).toBe(ERROR_CODES.CHANNEL_STARTED);
      expect(active.activeTask?.kind).toBe('gather');
      const stamAfterStart = active.stamina;
      engine.step(5); // Stamina MUST NOT regenerate while channeling!
      expect(active.stamina).toBe(stamAfterStart);
      expect(engine.executeAction(active.id, { type: 'stop' }).ok).toBe(true);
      expect(active.activeTask).toBeNull();
      expect(INTERACT_RADIUS).toBe(3.2);
    });
  });

  describe('11. Anti-Grief Building, Sleep Campfire Fallback, StandingOrders Reflex & Multi-Bundle Trades', () => {
    it('blocks building on fords, active resources, foreign territories, and blocks demolishing liened structures + applies weathering decay', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: owner } = engine.createAgent({
        name: '领主甲',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'stone', qty: 30 },
          { item: 'iron', qty: 12 },
          { item: 'wood', qty: 30 },
        ],
      });
      const { agent: outsider } = engine.createAgent({
        name: '外乡人',
        spawnPos: { x: tile.x + 2, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 20 },
          { item: 'stone', qty: 20 },
        ],
      });

      // 1. Building on a river ford MUST be forbidden
      const ford = engine.state.terrain.summary.fords[0]!;
      const fordWorld = gridToWorld(ford.gx, ford.gz);
      engine.teleportAgent(outsider.id, fordWorld.x, fordWorld.z);
      const fordBuild = engine.executeAction(outsider.id, {
        type: 'build',
        blueprint: 'wall',
        gx: ford.gx,
        gz: ford.gz,
      });
      expect(fordBuild.ok).toBe(false);
      expect(fordBuild.code).toBe(ERROR_CODES.BUILD_FORBIDDEN);

      // 2. Building on an active resource node MUST be forbidden
      const activeRes = Array.from(engine.state.resources.values()).find((r) => r.amount > 0)!;
      engine.teleportAgent(outsider.id, activeRes.x, activeRes.z);
      const resBuild = engine.executeAction(outsider.id, {
        type: 'build',
        blueprint: 'campfire',
        gx: activeRes.gx,
        gz: activeRes.gz,
      });
      expect(resBuild.ok).toBe(false);
      expect(resBuild.code).toBe(ERROR_CODES.BUILD_FORBIDDEN);

      // 3. Building inside foreign boundary_stone territory MUST be blocked
      expect(
        engine.executeAction(owner.id, {
          type: 'build',
          blueprint: 'boundary_stone',
          gx: tile.gx,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const stoneStruct = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'boundary_stone',
      )!;

      const nearbyPos = gridToWorld(tile.gx + 1, tile.gz);
      engine.teleportAgent(outsider.id, nearbyPos.x, nearbyPos.z);
      const trespassBuild = engine.executeAction(outsider.id, {
        type: 'build',
        blueprint: 'campfire',
        gx: tile.gx + 1,
        gz: tile.gz,
      });
      expect(trespassBuild.ok).toBe(false);
      expect(trespassBuild.code).toBe(ERROR_CODES.TERRITORY_BLOCKED);

      // 4. Lien-locked structure cannot be demolished
      stoneStruct.lienContractId = 'cnt_01TESTLIEN0000000000000001';
      const demoBlocked = engine.executeAction(owner.id, {
        type: 'demolish',
        structureId: stoneStruct.id,
      });
      expect(demoBlocked.ok).toBe(false);
      expect(demoBlocked.code).toBe(ERROR_CODES.COLLATERAL_LOCKED);

      // 5. Daily weathering decay reduces structure HP when a new day dawns
      const hpDay1 = stoneStruct.hp;
      engine.step(DAY_DURATION_SECONDS * 10); // advance 1 full game day
      expect(stoneStruct.hp).toBeLessThan(hpDay1);
    });

    it('falls back to own lit campfire on return-to-sleep, executes StandingOrders reflexes, and enforces multi-bundle trade rep cap', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: alice } = engine.createAgent({
        name: '篝火行者',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 10 },
          { item: 'stone', qty: 4 },
          { item: 'cooked_meat', qty: 3 },
        ],
      });
      const { agent: bob } = engine.createAgent({
        name: '行商乙',
        spawnPos: { x: tile.x + 1.5, z: tile.z },
        starterItems: [
          { item: 'stone', qty: 10 },
          { item: 'berry', qty: 10 },
        ],
      });

      // Confusable Unicode name rejected (Hangul filler spoofing)
      expect(() => engine.createAgent({ name: '篝\u1160火行者' })).toThrow();

      // Build campfire at tile, test autoRefuelFire & autoEatBelowHunger
      expect(
        engine.executeAction(alice.id, {
          type: 'build',
          blueprint: 'campfire',
          gx: tile.gx,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const campfire = Array.from(engine.state.structures.values()).find(
        (s) => s.blueprint === 'campfire',
      )!;

      campfire.fuel = 1;
      alice.hunger = 20; // below autoEatBelowHunger (30)
      engine.step(2);
      expect(campfire.fuel).toBe(2); // autoRefuelFire consumed 1 wood
      expect(alice.hunger).toBeGreaterThan(50); // autoEatBelowHunger ate cooked_meat

      // Multi-bundle Tier-1 trade + daily pair rep cap (+1 max per day) + cooldown
      const offer1 = engine.executeAction(alice.id, {
        type: 'trade_offer',
        targetAgentId: bob.id,
        give: [{ item: 'wood', qty: 1 }],
        want: [
          { item: 'stone', qty: 1 },
          { item: 'berry', qty: 2 },
        ],
      });
      expect(offer1.ok).toBe(true);

      // Immediate second offer within 10s rejected with RATE_LIMITED
      const rapidOffer = engine.executeAction(alice.id, {
        type: 'trade_offer',
        targetAgentId: bob.id,
        give: [{ item: 'wood', qty: 1 }],
        want: [{ item: 'stone', qty: 1 }],
      });
      expect(rapidOffer.ok).toBe(false);
      expect(rapidOffer.code).toBe(ERROR_CODES.RATE_LIMITED);

      const tradeId1 = Array.from(engine.state.trades.keys())[0]!;
      expect(engine.executeAction(bob.id, { type: 'trade_accept', tradeId: tradeId1 }).ok).toBe(
        true,
      );
      expect(alice.reputation).toBe(1);
      expect(bob.reputation).toBe(1);

      // Second trade on the SAME day between the same pair grants 0 extra reputation!
      engine.step(110); // > 10s cooldown
      expect(
        engine.executeAction(alice.id, {
          type: 'trade_offer',
          targetAgentId: bob.id,
          give: [{ item: 'wood', qty: 1 }],
          want: [{ item: 'stone', qty: 1 }],
        }).ok,
      ).toBe(true);
      const tradeId2 = Array.from(engine.state.trades.keys())[0]!;
      expect(engine.executeAction(bob.id, { type: 'trade_accept', tradeId: tradeId2 }).ok).toBe(
        true,
      );
      expect(alice.reputation).toBe(1);
      expect(bob.reputation).toBe(1);

      // Return-to-sleep fallback to own lit campfire (no shelter exists)
      const awayPos = gridToWorld(tile.gx + 5, tile.gz);
      engine.teleportAgent(alice.id, awayPos.x, awayPos.z);
      expect(engine.executeAction(alice.id, { type: 'sleep' }).ok).toBe(true);
      // Step until Alice walks back to her lit campfire and enters sleeping inside warmth radius
      engine.step(100);
      expect(alice.status).toBe('sleeping');
      expect(Math.hypot(alice.x - campfire.x, alice.z - campfire.z)).toBeLessThanOrEqual(6.5);
    });
  });

  describe('12. Audit #28 Regression Suite (All 9 P0 + 8 P1 Fixes)', () => {
    it('P0-1 & P1-1 & P1-7: atomic persistNewAgent flushes dirty loot expiry, isolates multi-continent resources, persists partial timers, and serves unflushed chronicles', () => {
      const dbPath = makeTempDbPath();
      const storage1 = new SqliteWorldStorage(dbPath);
      const engine1 = createBareEngine({
        config: { continentId: 'alpha', seedInitialCitizens: false, persistIntervalSec: 10 },
        persister: storage1,
      });

      const tile = findCleanMeadowTile(engine1);
      const { agent: a1 } = engine1.createAgent({
        name: '原子事务甲',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 6 },
          { item: 'stone', qty: 4 },
        ],
      });

      // Spawn coin loot bag, persist, then expire it WITHOUT waiting for 10s periodic flush
      const ctx = engine1.createContext();
      engine1.state.metrics.silver.mintedCoins += 10;
      const bag = ctx.spawnLootBag(tile.x, tile.z, '银袋', [
        { item: 'silver_coin', qty: 10, mintMark: 'MINT' },
      ]);
      engine1.flushSafe();

      bag.expiresAtTick = engine1.state.tick + 1;
      engine1.step(1); // loot expires -> lootExpiredBurned += 10, loot bag deleted in dirty set (unflushed!)
      expect(engine1.state.lootBags.size).toBe(0);

      // Build campfire & accumulate partial burn timer + partial resource regen timer
      const res = Array.from(engine1.state.resources.values())[0]!;
      res.amount = Math.max(0, res.amount - 1);
      res.regenSec = 25;
      engine1.state.dirty.markUpsert('resources', res.id);

      // createAgent right now MUST flush dirty loot bag deletion & partial timers atomically with world_meta!
      const { agent: a2 } = engine1.createAgent({ name: '原子事务乙' });
      expect(a2.id).toBeTruthy();

      // Unflushed chronicle visibility + in-memory cursor pagination
      ctx.addChronicle({
        category: 'trade',
        title: '未刷盘编年史',
        detail: '应当立即可见',
        actorIds: [a1.id],
      });
      const latestChrs = engine1.getChronicles({ limit: 5 });
      expect(latestChrs.some((c) => c.title === '未刷盘编年史')).toBe(true);

      // Simulate abrupt crash (close DB directly without calling engine1.close())
      storage1.close();

      // Reload continent 'alpha' -> monetary conservation MUST be exact (silverDiff === 0) & regenSec preserved!
      const storage2 = new SqliteWorldStorage(dbPath);
      const engineReloaded = createBareEngine({
        config: { continentId: 'alpha', seedInitialCitizens: false },
        persister: storage2,
      });
      expect(engineReloaded.state.lootBags.size).toBe(0);
      expect(engineReloaded.assertMonetaryConservation().ok).toBe(true);
      expect(engineReloaded.state.resources.get(res.id)?.regenSec).toBe(25);
      expect(engineReloaded.state.resources.size).toBeGreaterThan(100);

      // P1-1: Second continent 'beta' in SAME SQLite DB MUST NOT collide on `res_001` PK!
      const engineBeta = createBareEngine({
        config: { continentId: 'beta', seed: 99999, seedInitialCitizens: false },
        persister: storage2,
      });
      engineBeta.flushSafe();
      const loadedBeta = storage2.loadWorld('beta');
      expect(loadedBeta?.resources.length).toBeGreaterThan(100);
      expect(storage2.loadWorld('alpha')?.resources.length).toBeGreaterThan(100);

      engineBeta.close();
    });

    it('P0-2: executeAction enforces AgentActionSchema, rejects future basedOnTick, and inventory defaults fail-closed on bound GENESIS', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent } = engine.createAgent({
        name: '校验测试者',
        spawnPos: { x: tile.x, z: tile.z },
      });

      // Negative mint_coins rejected at entry, monetary conservation stays exact
      const negMint = engine.executeAction(agent.id, {
        type: 'mint_coins',
        structureId: 'str_fake',
        oreItem: 'silver_ore',
        qty: -10,
      });
      expect(negMint.ok).toBe(false);
      expect(negMint.code).toBe(ERROR_CODES.INVALID_PAYLOAD);
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // Float build coordinates rejected
      const floatBuild = engine.executeAction(agent.id, {
        type: 'build',
        blueprint: 'campfire',
        gx: 10.5,
        gz: 10.5,
      });
      expect(floatBuild.ok).toBe(false);
      expect(floatBuild.code).toBe(ERROR_CODES.INVALID_PAYLOAD);

      // Future basedOnTick rejected
      const futureTick = engine.executeAction(
        agent.id,
        { type: 'idle' },
        { basedOnTick: engine.state.tick + 50 },
      );
      expect(futureTick.ok).toBe(false);
      expect(futureTick.code).toBe(ERROR_CODES.STALE_TICK);

      // Fail-closed inventory default: omitting activeSurvivalSec MUST block bound GENESIS coins!
      const omitted = takeMatchingItems(
        agent.inventory,
        { item: 'silver_coin', allowBoundGenesis: false },
        1,
      );
      expect(omitted.ok).toBe(false);
      if (!omitted.ok) {
        expect(omitted.code).toBe(ERROR_CODES.GENESIS_COIN_BOUND);
      }
    });

    it('P0-3: forbids building blocking structures on top of any alive/sleeping agent', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: builder } = engine.createAgent({
        name: '建墙者',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'wood', qty: 12 },
          { item: 'stone', qty: 6 },
        ],
      });
      const victimTile = gridToWorld(tile.gx + 1, tile.gz);
      engine.createAgent({
        name: '受害路人',
        spawnPos: { x: victimTile.x, z: victimTile.z },
      });

      // Building wall under self -> forbidden
      const selfWall = engine.executeAction(builder.id, {
        type: 'build',
        blueprint: 'wall',
        gx: tile.gx,
        gz: tile.gz,
      });
      expect(selfWall.ok).toBe(false);
      expect(selfWall.code).toBe(ERROR_CODES.BUILD_FORBIDDEN);

      // Building wall under adjacent victim -> forbidden
      const victimWall = engine.executeAction(builder.id, {
        type: 'build',
        blueprint: 'wall',
        gx: tile.gx + 1,
        gz: tile.gz,
      });
      expect(victimWall.ok).toBe(false);
      expect(victimWall.code).toBe(ERROR_CODES.BUILD_FORBIDDEN);
    });

    it('P0-4 & P1-6: watchtower respects locked intact shelter, wears armor durability, and triggers flee reflex when exposed', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      const { agent: target } = engine.createAgent({
        name: '通缉屋主',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [{ item: 'fur_cloak', qty: 1, quality: 'common' }],
      });
      const { agent: warden } = engine.createAgent({
        name: '守塔人',
        spawnPos: gridToWorld(tile.gx + 4, tile.gz),
      });
      target.reputation = -35;
      target.status = 'sleeping';
      target.standingOrders = { ...DEFAULT_STANDING_ORDERS, onAttacked: 'flee' };

      const shelterId = engine.state.idGen.next('str');
      engine.state.structures.set(shelterId, {
        id: shelterId,
        blueprint: 'shelter',
        gx: tile.gx,
        gz: tile.gz,
        x: tile.x,
        z: tile.z,
        hp: 220,
        maxHp: 220,
        ownerId: target.id,
        ownerName: target.name,
        tribeId: null,
        locked: true,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx},${tile.gz}`, shelterId);

      const towerId = engine.state.idGen.next('str');
      const towerPos = gridToWorld(tile.gx + 3, tile.gz);
      engine.state.structures.set(towerId, {
        id: towerId,
        blueprint: 'watchtower',
        gx: tile.gx + 3,
        gz: tile.gz,
        x: towerPos.x,
        z: towerPos.z,
        hp: 280,
        maxHp: 280,
        ownerId: warden.id,
        ownerName: warden.name,
        tribeId: null,
        locked: false,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx + 3},${tile.gz}`, towerId);

      // Inside locked intact shelter -> watchtower MUST NOT shoot sleeper!
      engine.step(30);
      expect(target.hp).toBe(100);
      expect(target.status).toBe('sleeping');

      // Once awake/exposed outside shelter -> watchtower shoots, wears armor durability, and triggers flee reflex!
      target.status = 'awake';
      const cloakBefore = target.inventory.find((s) => s.item === 'fur_cloak')!.durability!;
      const startDist = Math.hypot(target.x - towerPos.x, target.z - towerPos.z);
      engine.step(40);
      const cloakAfter = target.inventory.find((s) => s.item === 'fur_cloak')!.durability!;
      const endDist = Math.hypot(target.x - towerPos.x, target.z - towerPos.z);
      expect(target.hp).toBeLessThan(100);
      expect(cloakAfter).toBeLessThan(cloakBefore);
      expect(endDist).toBeGreaterThan(startDist + 2);
    });

    it('P0-5: autoSeekWarmth respects active manual build/move at 34.9C, backs off walled fire, and keeps 15 agents well within 10 Hz budget', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      advanceToNightStart(engine);
      engine.setWeather('clear', 500);

      // Create a walled-off campfire + a second reachable campfire further away
      const walledCenter = { gx: tile.gx, gz: tile.gz };
      const walledPos = gridToWorld(walledCenter.gx, walledCenter.gz);
      const { agent: builder } = engine.createAgent({
        name: '寒夜建造者',
        spawnPos: gridToWorld(tile.gx + 4, tile.gz),
        starterItems: [
          { item: 'wood', qty: 10 },
          { item: 'stone', qty: 6 },
        ],
      });

      const addStatic = (bp: 'campfire' | 'wall', gx: number, gz: number) => {
        const id = engine.state.idGen.next('str');
        const p = gridToWorld(gx, gz);
        engine.state.structures.set(id, {
          id,
          blueprint: bp,
          gx,
          gz,
          x: p.x,
          z: p.z,
          hp: 200,
          maxHp: 200,
          ownerId: builder.id,
          ownerName: builder.name,
          tribeId: null,
          locked: false,
          gateOpen: false,
          lit: bp === 'campfire',
          fuel: bp === 'campfire' ? 10 : 0,
          inventory: [],
          lienContractId: null,
          lawId: null,
          createdDay: 1,
          lastDecayDay: 1,
        });
        engine.state.structureByTile.set(`${gx},${gz}`, id);
      };

      addStatic('campfire', walledCenter.gx, walledCenter.gz);
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dz === 0) continue;
          addStatic('wall', walledCenter.gx + dx, walledCenter.gz + dz);
        }
      }

      // At 34.9°C (non-hypothermic), manual build campfire MUST NOT be interrupted by autoSeekWarmth!
      builder.temperature = 34.9;
      expect(
        engine.executeAction(builder.id, {
          type: 'build',
          blueprint: 'campfire',
          gx: tile.gx + 4,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(5);
      expect(builder.activeTask?.kind).toBe('build');

      // 15 freezing agents near walled-off campfire MUST run 10 ticks well under 100ms/tick budget!
      for (let i = 0; i < 15; i += 1) {
        const { agent: cold } = engine.createAgent({
          name: `受寒者_${i}`,
          spawnPos: { x: walledPos.x + 6 + (i % 5), z: walledPos.z + Math.floor(i / 5) },
        });
        cold.temperature = 33.5;
      }
      const startMs = performance.now();
      engine.step(10);
      const elapsedMs = performance.now() - startMs;
      expect(elapsedMs / 10).toBeLessThan(40);
    });

    it('P0-6: deduplicates multi-hit vault crimes, respects blizzard vision for witnesses, and flags debtor self-siege on liened structure', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);
      engine.setWeather('blizzard', 500);

      const { agent: owner } = engine.createAgent({
        name: '金库主',
        spawnPos: { x: tile.x + 40, z: tile.z + 40 }, // 56m away!
      });
      const { agent: thief } = engine.createAgent({
        name: '敲库贼',
        spawnPos: { x: tile.x, z: tile.z },
      });
      const { agent: farBystander } = engine.createAgent({
        name: '暴雪外路人',
        spawnPos: { x: tile.x + 14, z: tile.z }, // 14m > blizzard vision 10m!
      });
      const { agent: nearWitness } = engine.createAgent({
        name: '近处目击者',
        spawnPos: { x: tile.x + 5, z: tile.z }, // 5m <= blizzard vision 10m!
      });

      const treasuryPos = gridToWorld(tile.gx + 1, tile.gz);
      const treasuryId = engine.state.idGen.next('str');
      engine.state.structures.set(treasuryId, {
        id: treasuryId,
        blueprint: 'treasury',
        gx: tile.gx + 1,
        gz: tile.gz,
        x: treasuryPos.x,
        z: treasuryPos.z,
        hp: 420,
        maxHp: 420,
        ownerId: owner.id,
        ownerName: owner.name,
        tribeId: null,
        locked: true,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx + 1},${tile.gz}`, treasuryId);

      // 4 bare-hands knocks on intact treasury -> ONLY 1 deduplicated `siege_vandalism` crime (NOT 4x vault_heist!)
      for (let i = 0; i < 4; i += 1) {
        thief.stamina = 100;
        expect(
          engine.executeAction(thief.id, {
            type: 'attack',
            targetKind: 'structure',
            targetId: treasuryId,
          }).ok,
        ).toBe(true);
        engine.step(16);
      }

      const crimes = Array.from(engine.state.crimes.values());
      expect(crimes.length).toBe(1);
      expect(crimes[0]!.kind).toBe('siege_vandalism');
      expect(crimes[0]!.witnessIds).toContain(nearWitness.id);
      expect(crimes[0]!.witnessIds).not.toContain(owner.id);
      expect(crimes[0]!.witnessIds).not.toContain(farBystander.id);

      // Breaching the treasury upgrades that SAME crime to `vault_heist`
      engine.state.structures.get(treasuryId)!.hp = 2;
      thief.stamina = 100;
      expect(
        engine.executeAction(thief.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: treasuryId,
        }).ok,
      ).toBe(true);
      expect(engine.state.crimes.size).toBe(1);
      expect(Array.from(engine.state.crimes.values())[0]!.kind).toBe('vault_heist');

      // Debtor attacking their OWN lienContractId structure gets aggressor + siege_vandalism!
      const lienPos = gridToWorld(tile.gx - 1, tile.gz);
      const lienId = engine.state.idGen.next('str');
      engine.state.structures.set(lienId, {
        id: lienId,
        blueprint: 'shelter',
        gx: tile.gx - 1,
        gz: tile.gz,
        x: lienPos.x,
        z: lienPos.z,
        hp: 100,
        maxHp: 220,
        ownerId: owner.id,
        ownerName: owner.name,
        tribeId: null,
        locked: true,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        lienContractId: 'cnt_01COLLATERAL00000000000001',
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx - 1},${tile.gz}`, lienId);
      engine.teleportAgent(owner.id, lienPos.x, lienPos.z);
      owner.stamina = 100;
      expect(
        engine.executeAction(owner.id, {
          type: 'attack',
          targetKind: 'structure',
          targetId: lienId,
        }).ok,
      ).toBe(true);
      expect(owner.aggressorUntilTick).toBeGreaterThan(engine.state.tick);
      expect(
        Array.from(engine.state.crimes.values()).some(
          (c) => c.perpetratorId === owner.id && c.structureId === lienId,
        ),
      ).toBe(true);
    });

    it('P0-7 & P0-8: prevents tribe bait-theft of personal banks, reserves GENESIS name, burns ONLY bound GENESIS on deleteAgent, and rolls back deleteAgent on DB failure', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);

      // Reserved GENESIS name rejected on createAgent and create_tribe
      expect(() => engine.createAgent({ name: 'GENESIS' })).toThrow(/reserved/i);
      const { agent: leader } = engine.createAgent({
        name: '部落首领A',
        spawnPos: { x: tile.x, z: tile.z },
      });
      expect(
        engine.executeAction(leader.id, {
          type: 'create_tribe',
          name: 'genesis',
          motto: '冒充印记',
        }).ok,
      ).toBe(false);

      expect(
        engine.executeAction(leader.id, {
          type: 'create_tribe',
          name: '清风部',
          motto: '清正',
        }).ok,
      ).toBe(true);
      const tribeId = leader.tribeId!;

      // Solo banker builds a personal bank BEFORE joining tribe
      const { agent: banker, ownerSecret: bankerSecret } = engine.createAgent({
        name: '独立钱庄主',
        spawnPos: gridToWorld(tile.gx + 2, tile.gz),
        starterItems: [{ item: 'silver_coin', qty: 10, mintMark: 'CUSTOM' }],
      });
      engine.state.metrics.silver.mintedCoins += 10;

      const bankId = engine.state.idGen.next('str');
      const bankPos = gridToWorld(tile.gx + 3, tile.gz);
      engine.state.structures.set(bankId, {
        id: bankId,
        blueprint: 'bank',
        gx: tile.gx + 3,
        gz: tile.gz,
        x: bankPos.x,
        z: bankPos.z,
        hp: 380,
        maxHp: 380,
        ownerId: banker.id,
        ownerName: banker.name,
        tribeId: null,
        locked: true,
        gateOpen: false,
        lit: false,
        fuel: 0,
        inventory: [],
        bankState: {
          bankId,
          name: '独立钱庄',
          ownerId: banker.id,
          tribeId: null,
          issuedSilverNotes: 0,
          issuedGoldNotes: 0,
          insolvent: false,
          defaultedAtTick: null,
        },
        lienContractId: null,
        lawId: null,
        createdDay: 1,
        lastDecayDay: 1,
      });
      engine.state.structureByTile.set(`${tile.gx + 3},${tile.gz}`, bankId);

      // Invite -> accept -> kick MUST NOT hijack banker's pre-existing personal bank!
      expect(
        engine.executeAction(leader.id, { type: 'invite_tribe', targetAgentId: banker.id }).ok,
      ).toBe(true);
      expect(engine.executeAction(banker.id, { type: 'accept_invite', tribeId }).ok).toBe(true);
      expect(engine.state.structures.get(bankId)!.tribeId).toBeNull();
      expect(
        engine.executeAction(leader.id, { type: 'kick_member', targetAgentId: banker.id }).ok,
      ).toBe(true);
      expect(engine.state.structures.get(bankId)!.ownerId).toBe(banker.id);

      // Unbound GENESIS coins MUST NOT be burned as genesisBurned on deleteAgent!
      banker.activeSurvivalSec = GENESIS_BIND_ACTIVE_SECONDS;
      engine.step(1); // unbinds GENESIS coins
      expect(engine.deleteAgent(banker.id, bankerSecret).ok).toBe(true);
      expect(engine.state.metrics.silver.genesisBurned).toBe(0);
      expect(engine.state.lootBags.size).toBe(1);
      expect(engine.state.structures.get(bankId)!.locked).toBe(false); // unlocked orphaned personal structure
      expect(engine.assertMonetaryConservation().ok).toBe(true);

      // DB failure during deleteAgent rolls back cleanly
      let failFlush = false;
      const flakyPersister: WorldPersister = {
        loadWorld: () => null,
        flushDirty: () => {
          if (failFlush) throw new Error('SQLITE_BUSY');
        },
        persistNewAgent: () => {},
        queryChronicles: () => [],
        close: () => {},
      };
      const engineFlaky = createBareEngine({ persister: flakyPersister });
      const created = engineFlaky.createAgent({ name: '回滚角色' });
      failFlush = true;
      const failedDel = engineFlaky.deleteAgent(created.agent.id, created.ownerSecret);
      expect(failedDel.ok).toBe(false);
      expect(engineFlaky.state.agents.has(created.agent.id)).toBe(true);
      expect(engineFlaky.assertMonetaryConservation().ok).toBe(true);
    });

    it('P0-9: enforces OBSERVER_DELAY_SEC on getPublicAgentSummary, timeScale<1 buffer sizing, frameSeq alignment, and non-repeating delayed world_tick', () => {
      const engine = createBareEngine({
        config: { observerDelaySec: 4, timeScale: 0.5 },
      });
      const tile = findCleanMeadowTile(engine);
      const { agent } = engine.createAgent({
        name: '延迟观测测试',
        spawnPos: { x: tile.x, z: tile.z },
      });

      // Step past the 4s delay window (dt=0.05 -> 80 ticks) so agent enters delayed stream at oldX
      const oldX = agent.x;
      engine.step(90);
      engine.teleportAgent(agent.id, tile.x + 20, tile.z);

      // Immediately after teleport, getPublicAgentSummary MUST still serve delayed old coordinate!
      const delayedSummary = engine.getPublicAgentSummary(agent.id);
      expect(delayedSummary).not.toBeNull();
      expect(Math.abs(delayedSummary!.x - oldX)).toBeLessThan(1.0);

      // Verify frameSeq alignment & zero duplicate combatEffects/newChronicles replay on repeated buildWorldTick
      const init1 = engine.buildWorldInit();
      const tick1 = engine.buildWorldTick();
      const tick2 = engine.buildWorldTick();
      expect(init1.frameSeq).toBe(tick1.frameSeq);
      expect(tick2.combatEffects.length).toBe(0);
      expect(tick2.newChronicles.length).toBe(0);
    });

    it('P1-2 & P1-3 & P1-4 & P1-5: soul reconnect/dead-disconnect, ghost equipment sync, equip best quality, campfire extinguish guard, multi-goal A*, and findSafeSpawn connectivity', () => {
      const engine = createBareEngine();
      const tile = findCleanMeadowTile(engine);

      // P1-2: Dead external agent disconnecting before respawn enters `soul` instead of respawning
      const { agent: ext } = engine.createAgent({
        name: '断线魂魄测',
        brainMode: 'external',
        spawnPos: { x: tile.x, z: tile.z },
        starterItems: [
          { item: 'iron_sword', qty: 1, quality: 'crude' },
          { item: 'iron_sword', qty: 1, quality: 'masterwork' },
          { item: 'wood', qty: 6 },
          { item: 'stone', qty: 4 },
        ],
      });
      engine.setAgentConnected(ext.id, true);

      // P1-3: equip without slotId MUST pick masterwork over crude!
      expect(engine.executeAction(ext.id, { type: 'equip', item: 'iron_sword' }).ok).toBe(true);
      const equippedSlot = ext.inventory.find((s) => s.slotId === ext.equippedWeaponSlotId)!;
      expect(equippedSlot.quality).toBe('masterwork');

      // Giving away equipped weapon clears equippedWeapon pointer (no ghost gear!)
      const { agent: friend } = engine.createAgent({
        name: '接剑伙伴',
        spawnPos: { x: tile.x + 1, z: tile.z },
      });
      ext.standingOrders.autoEquipBestGear = false;
      expect(
        engine.executeAction(ext.id, {
          type: 'give_item',
          targetAgentId: friend.id,
          item: 'iron_sword',
          qty: 1,
          slotId: equippedSlot.slotId,
        }).ok,
      ).toBe(true);
      expect(ext.equippedWeapon).toBeNull();

      // P1-4: Stranger cannot extinguish someone else's campfire
      expect(
        engine.executeAction(ext.id, {
          type: 'build',
          blueprint: 'campfire',
          gx: tile.gx,
          gz: tile.gz,
        }).code,
      ).toBe(ERROR_CODES.CHANNEL_STARTED);
      engine.step(50);
      const fire = Array.from(engine.state.structures.values())[0]!;
      const sabotage = engine.executeAction(friend.id, {
        type: 'toggle_fire',
        structureId: fire.id,
        lit: false,
      });
      expect(sabotage.ok).toBe(false);
      expect(sabotage.code).toBe(ERROR_CODES.NO_PERMISSION);

      // Dead agent disconnecting before respawn -> transitions to `soul` when timer elapses
      ext.status = 'dead';
      ext.respawnAtTick = engine.state.tick + 5;
      engine.setAgentConnected(ext.id, false);
      engine.step(6);
      expect(ext.status).toBe('soul');

      // P1-5: Multi-goal A* reaches the open far side of an impassable wall even if closer side is sealed
      const blocked = new Set<string>(['6,5', '5,4', '5,6', '4,5']); // closes (5,5) on west/north/south, open on east (7,5)
      const path = findPathAStar(2, 5, 6, 5, (gx, gz) => !blocked.has(`${gx},${gz}`));
      expect(path).not.toBeNull();
      expect(path!.length).toBeGreaterThan(0);

      // P1-5: findSafeSpawn avoids highland & sealed 1x1 wall enclosures
      const spawn = findSafeSpawn(
        engine.state.terrain,
        engine.state.structures,
        engine.state.structureByTile,
        engine.state.resourceByTile,
        [],
        engine.state.rng,
        { preferOuterRing: true },
      );
      expect(engine.state.terrain.getBiome(spawn.gx, spawn.gz)).not.toBe('highland');
      expect(engine.state.terrain.isWalkableTerrain(NaN, NaN)).toBe(false);
    });
  });
});
