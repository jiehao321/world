import {
  AgentActionSchema,
  CAMPFIRE_INITIAL_FUEL,
  DEFAULT_STANDING_ORDERS,
  ERROR_CODES,
  GENESIS_BIND_ACTIVE_SECONDS,
  GENESIS_MINT_MARK,
  GENESIS_STIPEND_SILVER,
  GRID_SIZE,
  INTERACT_RADIUS,
  ITEM_META,
  LOOT_TTL_SECONDS,
  MAX_CARRY_WEIGHT,
  MAX_HP,
  MAX_HUNGER,
  MAX_STAMINA,
  NORMAL_BODY_TEMP,
  OBSERVER_BROADCAST_MS,
  SPAWN_NO_BUILD_RADIUS,
  STALE_TICK_MAX_COMBAT,
  STALE_TICK_MAX_NON_COMBAT,
  THOUGHT_MAX_LENGTH,
  WEATHER_DEFAULT_DURATION_SECONDS,
  WHISPER_COOLDOWN_SECONDS,
  WHISPER_MAX_LENGTH,
  createInitialSkills,
  createUlidGenerator,
  distance2D,
  getBlueprint,
  gridToWorld,
  normalizeNameForUniqueness,
  sanitizeWorldText,
  type ActionResult,
  type AgentAction,
  type AgentAppearance,
  type AgentPersonality,
  type BlueprintId,
  type BrainMode,
  type CaravanEntity,
  type ChronicleEntry,
  type CrimeRecord,
  type InventorySlot,
  type LootBagEntity,
  type MarketQuoteView,
  type OwnerAgentDetail,
  type PerceptionEvent,
  type PerceptionPacket,
  type PublicAgentSummary,
  type PublicMarketTick,
  type StandingOrders,
  type StructureEntity,
  type WeatherType,
  type WorldInitPayload,
  type WorldMetrics,
  type WorldTickPayload,
  type WorldTimeState,
} from '@world/shared';
import {
  generateOwnerSecret,
  generateToken,
  hashSecret,
  verifySecretHash,
  type SecretCipher,
} from '../security/crypto.js';
import {
  applyDailyStructureWeathering,
  completeBuildChannel,
  completeDemolishChannel,
  completeRepairChannel,
  executeLockToggle,
  executeStoreItem,
  executeTakeItem,
  executeToggleFire,
  executeToggleGate,
  startBuildChannel,
  startDemolishChannel,
  startRepairChannel,
} from './building.js';
import { spawnWildernessCaravan } from './caravan.js';
import { executeAttackAction, resolveStructureDestruction, stepWatchtowers } from './combat.js';
import {
  completeCraftChannel,
  completeGatherChannel,
  completeMintCoinsChannel,
  startCraftChannel,
  startGatherChannel,
  startMintCoinsChannel,
} from './crafting.js';
import { installEconomySubsystem } from './economy.js';
import { installFinanceSubsystem } from './finance.js';
import {
  addSlotToInventory,
  assertMonetaryConservation,
  auditMonetaryConservation,
  autoEquipBestGear,
  canFitWeightDelta,
  cloneSlot,
  extractBoundGenesisCoins,
  findBestEquipSlot,
  recordCoinBurned,
  syncEquippedPointers,
} from './inventory.js';
import { rebuildPublicMarketTicksFromTrades } from './markets.js';
import {
  ObserverDelayRingBuffer,
  buildAgentPerception,
  buildWorldInitSnapshot,
  buildWorldTickDelta,
  createObserverDeltaTracker,
  getDelayedPublicMarketTicks,
  toOwnerAgentDetail,
  toPublicAgentSummary,
  type ObserverDeltaTrackerState,
} from './perception.js';
import { consumeFoodFromInventory, stepAgentReflex } from './reflex.js';
import { SEED_CITIZENS } from './seeds.js';
import {
  addLongTermMemory,
  adjustAgentRelationship,
  adjustAgentReputation,
  applyDailyReputationDecay,
  executeAcceptInvite,
  executeCancelTrade,
  executeCreateTribe,
  executeGiveItem,
  executeInscribeLaw,
  executeInviteTribe,
  executeKickMember,
  executeLeaveTribe,
  executeReportCrime,
  executeSetTribeRole,
  executeSetTribeTax,
  executeSpeakAction,
  executeTradeAccept,
  executeTradeOffer,
  recordWitnessedCrime,
} from './society.js';
import {
  awakenSoulAgent,
  canEnterSleep,
  computeWorldTime,
  setAgentMoveDestination,
  stepAgentMovement,
  stepAgentPhysiology,
  stepResourceRegen,
  stepSleepReturn,
  stepStructureTimers,
  stepWeather,
  stopAgentMovement,
} from './survival.js';
import { findSafeSpawn, generateInitialResources, generateTerrain } from './terrain.js';
import {
  DEFAULT_WORLD_CONFIG,
  DirtyTracker,
  SeededRng,
  createEmptyWorldMetrics,
  tileKey,
  type EncryptedLlmConfig,
  type IdGenerator,
  type MonetaryAuditReport,
  type ServerAgentRecord,
  type WorldActionHandler,
  type WorldConfig,
  type WorldEngineExtensions,
  type WorldExtensionContext,
  type WorldPersister,
  type WorldRuntimeState,
} from './types.js';

const MAX_RECENT_CHRONICLES = 200;
const MAX_RECENT_THOUGHTS = 20;
const MAX_EVENT_INBOX = 40;
const MAX_SHORT_TERM_SPEECH = 12;
const URGENT_WAKE_WINDOW_SEC = 60;
const URGENT_WAKE_MAX_PER_WINDOW = 3;

export interface WorldEngineOptions {
  config?: Partial<WorldConfig>;
  persister?: WorldPersister;
  /** Independent monotonic ULID generator (NEVER pass gameplay PRNG here). */
  idGenerator?: IdGenerator;
  cipher?: SecretCipher;
  extensions?: Partial<WorldEngineExtensions>;
}

export interface CreateAgentOptions {
  name: string;
  brainMode?: BrainMode;
  appearance?: Partial<AgentAppearance>;
  personality?: Partial<AgentPersonality>;
  standingOrders?: Partial<StandingOrders>;
  llm?: { baseUrl: string; apiKey: string; model: string };
  starterItems?: InventorySlot[];
  spawnPos?: { x: number; z: number };
}

export interface CreateAgentResult {
  agent: ServerAgentRecord;
  ownerSecret: string;
  agentToken: string | null;
}

export interface ExecuteActionOptions {
  basedOnTick?: number;
  thought?: string;
  ackEventSeq?: number;
  ackWhisperIds?: string[];
  isManual?: boolean;
}

const DEFAULT_APPEARANCE: AgentAppearance = {
  skinColor: '#e8c39e',
  hairColor: '#3b2f2f',
  outfitColor: '#4b6b8a',
  cloakColor: '#8c3b2b',
  accentStyle: 'scarf',
};

const DEFAULT_PERSONALITY: AgentPersonality = {
  archetype: '开拓者',
  temperament: '沉着务实，恩怨分明',
  traits: ['谨慎', '守信'],
  habits: ['日落前生起篝火'],
  backstory: '独自踏入荒野，渴望建起属于自己的立足之地。',
  rebelliousness: 0.35,
  thinkIntervalSec: 15,
};

/**
 * Pure deterministic 10 Hz World Engine orchestrator (ARCHITECTURE.md §3.1 & §4.1).
 * Contains ZERO `Date.now()`, ZERO `Math.random()`, ZERO `process.env`, and ZERO direct DB imports.
 */
export class WorldEngine {
  readonly state: WorldRuntimeState;
  private readonly persister: WorldPersister | null;
  private readonly cipher: SecretCipher | null;
  private readonly observerTracker: ObserverDeltaTrackerState;
  private readonly observerBuffer: ObserverDelayRingBuffer;
  private lastPersistTick = 0;
  private lastServedDelayedFrameSeq = -1;

  constructor(options: WorldEngineOptions = {}) {
    const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, ...options.config };
    const dt = (config.tickMs / 1000) * config.timeScale;
    const idGen = options.idGenerator ?? createUlidGenerator();
    this.persister = options.persister ?? null;
    this.cipher = options.cipher ?? null;

    const loaded = this.persister?.loadWorld(config.continentId) ?? null;
    const resolvedSeed = loaded ? loaded.meta.seed : config.seed;
    const resolvedConfig: WorldConfig = { ...config, seed: resolvedSeed };
    const terrain = generateTerrain(resolvedSeed, resolvedConfig.continentId);
    const rng = new SeededRng(loaded ? loaded.meta.rngState : resolvedSeed);

    const extensions: WorldEngineExtensions = {
      actionHandlers: {},
      onTick: [],
      onNewDay: [],
      onStructureDestroyed: [],
      onAgentDeleted: [],
      marketQuoteProviders: [],
      collectBuildTax: undefined,
    };

    const initialWeatherTicks = Math.max(1, Math.round(WEATHER_DEFAULT_DURATION_SECONDS / dt));

    this.state = {
      config: resolvedConfig,
      dt,
      idGen,
      rng,
      terrain,
      dirty: new DirtyTracker(),
      extensions,

      tick: loaded?.meta.tick ?? 0,
      weather: loaded?.meta.weather ?? 'clear',
      weatherUntilTick: loaded?.meta.weatherUntilTick ?? initialWeatherTicks,
      nextCaravanTick: loaded?.meta.nextCaravanTick ?? 0,
      lastProcessedDay:
        loaded?.meta.extra.lastProcessedDay ??
        computeWorldTime(loaded?.meta.tick ?? 0, dt, loaded?.meta.weather ?? 'clear').day,
      blizzardOccurredOnDay: loaded?.meta.extra.blizzardOccurredOnDay ?? 0,
      eventSeq: loaded?.meta.eventSeq ?? 0,
      frameSeq: 0,
      metrics: loaded?.meta.metrics ?? createEmptyWorldMetrics(),

      agents: new Map(),
      tokenIndex: new Map(),
      resources: new Map(),
      resourceByTile: new Map(),
      structures: new Map(),
      structureByTile: new Map(),
      structureExtra: new Map(),
      lootBags: new Map(),
      trades: new Map(),
      tribes: new Map(),
      tribeInvites: new Map(),
      laws: new Map(),
      crimes: new Map(),
      caravans: new Map(),
      marketOrders: new Map(),
      openMarketOrderIds: new Set(),
      orderEscrow: new Map(),
      marketTrades: [],
      marketDayAggregates: new Map(),
      marketClaims: new Map(),
      contracts: new Map(),
      contractEscrow: new Map(),

      recentChronicles: [],
      speeches: [],
      combatEffects: [],
      tickNewChronicles: [],
      publicMarketTicks: [],
    };

    this.observerTracker = createObserverDeltaTracker();
    const broadcastIntervalTicks = Math.max(
      1,
      Math.round(OBSERVER_BROADCAST_MS / resolvedConfig.tickMs),
    );
    const delayTicks = Math.ceil(resolvedConfig.observerDelaySec / dt);
    const observerBufferSize = Math.max(64, Math.ceil(delayTicks / broadcastIntervalTicks) + 64);
    this.observerBuffer = new ObserverDelayRingBuffer(observerBufferSize);

    // Install default Step 3b Economy & Step 3c Finance subsystems, then apply any custom extension overrides
    installEconomySubsystem(this);
    installFinanceSubsystem(this);
    if (options.extensions) {
      Object.assign(this.state.extensions.actionHandlers, options.extensions.actionHandlers ?? {});
      if (options.extensions.onTick)
        this.state.extensions.onTick.push(...options.extensions.onTick);
      if (options.extensions.onNewDay) {
        this.state.extensions.onNewDay.push(...options.extensions.onNewDay);
      }
      if (options.extensions.onStructureDestroyed) {
        this.state.extensions.onStructureDestroyed.push(...options.extensions.onStructureDestroyed);
      }
      if (options.extensions.onAgentDeleted) {
        this.state.extensions.onAgentDeleted.push(...options.extensions.onAgentDeleted);
      }
      if (options.extensions.marketQuoteProviders) {
        this.state.extensions.marketQuoteProviders.push(...options.extensions.marketQuoteProviders);
      }
      if (options.extensions.collectBuildTax) {
        this.state.extensions.collectBuildTax = options.extensions.collectBuildTax;
      }
    }

    if (loaded) {
      this.hydrateFromLoaded(loaded);
      this.lastPersistTick = this.state.tick;
    } else {
      this.initializeFreshWorld();
    }

    this.refreshPopulationMetrics();
    if (this.state.config.observerDelaySec > 0) {
      this.captureObserverFrame();
    }
  }

  private hydrateFromLoaded(loaded: NonNullable<ReturnType<WorldPersister['loadWorld']>>): void {
    for (const agent of loaded.agents) {
      // On process boot, no external WS sessions are connected yet (prevents offline respawn loop!)
      if (agent.brainMode === 'external') {
        agent.connected = false;
        agent.offlineSinceTick = agent.offlineSinceTick ?? this.state.tick;
      }
      this.state.agents.set(agent.id, agent);
      if (agent.agentTokenHash !== null) {
        this.state.tokenIndex.set(agent.agentTokenHash, agent.id);
      }
    }
    for (const res of loaded.resources) {
      this.state.resources.set(res.id, res);
      this.state.resourceByTile.set(tileKey(res.gx, res.gz), res.id);
    }
    for (const entry of loaded.structures) {
      this.state.structures.set(entry.entity.id, entry.entity);
      this.state.structureByTile.set(tileKey(entry.entity.gx, entry.entity.gz), entry.entity.id);
      this.state.structureExtra.set(entry.entity.id, entry.extra);
    }
    for (const bag of loaded.lootBags) {
      this.state.lootBags.set(bag.id, bag);
    }
    for (const trade of loaded.trades) {
      this.state.trades.set(trade.id, trade);
    }
    for (const tribe of loaded.tribes) {
      this.state.tribes.set(tribe.id, tribe);
    }
    for (const inv of loaded.tribeInvites) {
      this.state.tribeInvites.set(inv.id, inv);
    }
    for (const law of loaded.laws) {
      this.state.laws.set(law.id, law);
    }
    for (const crime of loaded.crimes) {
      this.state.crimes.set(crime.id, crime);
    }
    for (const caravan of loaded.caravans) {
      this.state.caravans.set(caravan.id, caravan);
    }
    for (const order of loaded.marketOrders) {
      this.state.marketOrders.set(order.id, order);
      if (order.status === 'open') {
        this.state.openMarketOrderIds.add(order.id);
      }
    }
    this.state.marketTrades.push(...loaded.marketTrades);
    rebuildPublicMarketTicksFromTrades(this.state);
    for (const contract of loaded.contracts) {
      this.state.contracts.set(contract.id, contract);
    }
    if (loaded.meta.extra.orderEscrow) {
      for (const [k, slots] of Object.entries(loaded.meta.extra.orderEscrow)) {
        this.state.orderEscrow.set(k, slots);
      }
    }
    if (loaded.meta.extra.marketClaims) {
      for (const [k, slots] of Object.entries(loaded.meta.extra.marketClaims)) {
        this.state.marketClaims.set(k, slots);
      }
    }
    if (loaded.meta.extra.contractEscrow) {
      for (const [k, slots] of Object.entries(loaded.meta.extra.contractEscrow)) {
        this.state.contractEscrow.set(k, slots);
      }
    }
    this.state.recentChronicles.push(...loaded.chronicles.slice(-MAX_RECENT_CHRONICLES));
  }

  private initializeFreshWorld(): void {
    const nodes = generateInitialResources(this.state.terrain, this.state.config.seed);
    for (const node of nodes) {
      this.state.resources.set(node.id, node);
      this.state.resourceByTile.set(tileKey(node.gx, node.gz), node.id);
      this.state.dirty.markUpsert('resources', node.id);
    }
    this.state.dirty.markMeta();
    this.flushSafe();

    if (this.state.config.seedInitialCitizens) {
      const seededAgents: ServerAgentRecord[] = [];
      for (const spec of SEED_CITIZENS) {
        const created = this.createAgent({
          name: spec.name,
          brainMode: 'hosted_heuristic',
          appearance: spec.appearance,
          personality: spec.personality,
          standingOrders: spec.standingOrders,
          starterItems: spec.starterItems,
        });
        seededAgents.push(created.agent);
      }
      this.seedStarterCityState(seededAgents);
      this.flushSafe();
    }
  }

  /**
   * Establishes the historic riverside medieval starter settlement ("河津自由城邦") beside the
   * central stone river crossing so autonomous pioneers begin inside a living city-state
   * (zero minted coins added — exact monetary conservation preserved).
   */
  private seedStarterCityState(seededAgents: readonly ServerAgentRecord[]): void {
    const terrain = this.state.terrain;
    const fords = terrain.summary.fords;
    if (fords.length === 0 || seededAgents.length === 0) return;

    const midFord = fords[Math.floor(fords.length / 2)]!;
    const isBuildableLand = (gx: number, gz: number): boolean => {
      if (gx < 6 || gx > GRID_SIZE - 7 || gz < 6 || gz > GRID_SIZE - 7) return false;
      if (terrain.getBiome(gx, gz) === 'river' || terrain.isFord(gx, gz)) return false;
      if (this.state.structureByTile.has(tileKey(gx, gz))) return false;
      const wp = gridToWorld(gx, gz);
      if (
        distance2D(wp.x, wp.z, terrain.spawnAnchor.x, terrain.spawnAnchor.z) < SPAWN_NO_BUILD_RADIUS
      ) {
        return false;
      }
      return true;
    };

    // Locate spacious bank plaza beside central bridge (preferring west bank, fallback east)
    let hubGx = midFord.gx - 5;
    let hubGz = midFord.gz;
    let bestHubScore = -1;
    for (const side of [-5, 5, -6, 6] as const) {
      for (const dz of [0, -3, 3, -5, 5] as const) {
        const cx = midFord.gx + side;
        const cz = midFord.gz + dz;
        let landCount = 0;
        for (let oz = -3; oz <= 3; oz += 1) {
          for (let ox = -3; ox <= 3; ox += 1) {
            if (isBuildableLand(cx + ox, cz + oz)) landCount += 1;
          }
        }
        if (landCount > bestHubScore) {
          bestHubScore = landCount;
          hubGx = cx;
          hubGz = cz;
        }
      }
    }

    const byName = (name: string): ServerAgentRecord =>
      seededAgents.find((a) => a.name === name) ?? seededAgents[0]!;
    const smith = byName('铁砧·林');
    const farmer = byName('青禾');
    const hunter = byName('孤狼·朔');
    const merchant = byName('算盘·周');
    const warden = byName('霜盾·雷');

    const findSlotNear = (
      targetGx: number,
      targetGz: number,
    ): { gx: number; gz: number } | null => {
      for (let r = 0; r <= 4; r += 1) {
        for (let dz = -r; dz <= r; dz += 1) {
          for (let dx = -r; dx <= r; dx += 1) {
            if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
            const gx = targetGx + dx;
            const gz = targetGz + dz;
            if (isBuildableLand(gx, gz)) return { gx, gz };
          }
        }
      }
      return null;
    };

    const plan: ReadonlyArray<{
      blueprint: BlueprintId;
      dx: number;
      dz: number;
      owner: ServerAgentRecord;
      bankName?: string;
    }> = [
      { blueprint: 'market_hall', dx: 0, dz: -2, owner: merchant },
      { blueprint: 'bank', dx: 3, dz: 0, owner: merchant, bankName: '河津通商钱庄' },
      { blueprint: 'treasury', dx: -3, dz: 1, owner: warden },
      { blueprint: 'watchtower', dx: 3, dz: 2, owner: warden },
      { blueprint: 'mint', dx: -3, dz: -3, owner: smith },
      { blueprint: 'workbench', dx: -1, dz: -4, owner: smith },
      { blueprint: 'shop_stall', dx: -2, dz: -1, owner: merchant },
      { blueprint: 'price_board', dx: 2, dz: -1, owner: merchant },
      { blueprint: 'campfire', dx: 0, dz: 0, owner: farmer },
      { blueprint: 'law_stele', dx: 0, dz: 2, owner: warden },
      { blueprint: 'shelter', dx: -3, dz: 3, owner: farmer },
      { blueprint: 'shelter', dx: 2, dz: -4, owner: smith },
      { blueprint: 'shelter', dx: -4, dz: -1, owner: hunter },
      { blueprint: 'farm_plot', dx: -2, dz: 4, owner: farmer },
      { blueprint: 'farm_plot', dx: 1, dz: 4, owner: farmer },
    ];

    let marketHallId: string | null = null;
    const worldTime = this.getWorldTime();

    for (const item of plan) {
      const slot = findSlotNear(hubGx + item.dx, hubGz + item.dz);
      if (!slot) continue;
      const key = tileKey(slot.gx, slot.gz);

      // Clear any natural resource sitting directly under the civic building footprint
      const resId = this.state.resourceByTile.get(key);
      if (resId) {
        this.state.resources.delete(resId);
        this.state.resourceByTile.delete(key);
        this.state.dirty.markDelete('resources', resId);
      }

      const bp = getBlueprint(item.blueprint);
      const pos = gridToWorld(slot.gx, slot.gz);
      const structId = this.state.idGen.next('str');
      if (item.blueprint === 'market_hall') {
        marketHallId = structId;
      }

      const structure: StructureEntity = {
        id: structId,
        blueprint: item.blueprint,
        gx: slot.gx,
        gz: slot.gz,
        x: pos.x,
        z: pos.z,
        hp: bp.maxHp,
        maxHp: bp.maxHp,
        ownerId: item.owner.id,
        ownerName: item.owner.name,
        tribeId: item.owner.tribeId,
        locked: false,
        gateOpen: false,
        lit: item.blueprint === 'campfire',
        fuel: item.blueprint === 'campfire' ? CAMPFIRE_INITIAL_FUEL : 0,
        inventory: [],
        ...(item.blueprint === 'shop_stall' ? { shopListings: [] } : {}),
        ...(item.blueprint === 'bank'
          ? {
              bankState: {
                bankId: structId,
                name: item.bankName ?? `${item.owner.name}钱庄`,
                ownerId: item.owner.id,
                tribeId: item.owner.tribeId,
                issuedSilverNotes: 0,
                issuedGoldNotes: 0,
                insolvent: false,
                defaultedAtTick: null,
              },
            }
          : {}),
        linkedMarketId: item.blueprint === 'price_board' ? marketHallId : null,
        lienContractId: null,
        lawId: null,
        createdDay: worldTime.day,
        lastDecayDay: worldTime.day,
      };

      this.state.structures.set(structId, structure);
      this.state.structureByTile.set(key, structId);
      this.state.structureExtra.set(structId, {
        campfireBurnSec: 0,
        farmGrowSec: 0,
        lastTowerFireTick: -1000,
      });
      this.state.dirty.markUpsert('structures', structId);
    }

    // Gather pioneer citizens onto open cobblestone lanes & plaza squares around the settlement
    const streetOffsets: ReadonlyArray<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [1, -1],
      [-1, 1],
      [2, 1],
      [-2, 2],
      [0, -1],
    ];
    for (let i = 0; i < seededAgents.length; i += 1) {
      const agent = seededAgents[i]!;
      const [ox, oz] = streetOffsets[i % streetOffsets.length]!;
      const openTile = findSlotNear(hubGx + ox, hubGz + oz);
      if (!openTile) continue;
      const wp = gridToWorld(openTile.gx, openTile.gz);
      agent.x = wp.x;
      agent.z = wp.z;
      agent.targetX = wp.x;
      agent.targetZ = wp.z;
      agent.path = [];
      this.state.dirty.markUpsert('agents', agent.id);
    }
  }

  // --- Extension Registration Hooks for Steps 3b (Economy) & 3c (Finance) ---

  registerActionHandler(actionType: AgentAction['type'], handler: WorldActionHandler): void {
    this.state.extensions.actionHandlers[actionType] = handler;
  }

  registerTickHook(hook: (ctx: WorldExtensionContext) => void): void {
    this.state.extensions.onTick.push(hook);
  }

  registerNewDayHook(hook: (ctx: WorldExtensionContext, newDay: number) => void): void {
    this.state.extensions.onNewDay.push(hook);
  }

  registerStructureDestroyedHook(
    hook: (
      ctx: WorldExtensionContext,
      structure: StructureEntity,
      attackerId: string | null,
    ) => void,
  ): void {
    this.state.extensions.onStructureDestroyed.push(hook);
  }

  registerAgentDeletedHook(
    hook: (ctx: WorldExtensionContext, agent: ServerAgentRecord) => void,
  ): void {
    this.state.extensions.onAgentDeleted.push(hook);
  }

  registerMarketQuoteProvider(
    provider: (ctx: WorldExtensionContext, marketStructureId: string) => MarketQuoteView[],
  ): void {
    this.state.extensions.marketQuoteProviders.push(provider);
  }

  setBuildTaxCollector(collector: NonNullable<WorldEngineExtensions['collectBuildTax']>): void {
    this.state.extensions.collectBuildTax = collector;
  }

  spawnCaravan(posOverride?: { gx: number; gz: number; x: number; z: number }): CaravanEntity {
    return spawnWildernessCaravan(this.createContext(), posOverride);
  }

  // --- Core World Context ---

  getWorldTime(): WorldTimeState {
    return computeWorldTime(this.state.tick, this.state.dt, this.state.weather);
  }

  createContext(): WorldExtensionContext {
    const worldTime = this.getWorldTime();
    const state = this.state;

    const pushEvent: WorldExtensionContext['pushEvent'] = (agent, event, options) => {
      state.eventSeq += 1;
      const full: PerceptionEvent = {
        ...event,
        seq: state.eventSeq,
        tick: state.tick,
      };
      agent.eventInbox.push(full);
      if (agent.eventInbox.length > MAX_EVENT_INBOX) {
        agent.eventInbox.splice(0, agent.eventInbox.length - MAX_EVENT_INBOX);
      }

      if (options?.shortTermSpeech) {
        agent.shortTermSpeech.push(full);
        if (agent.shortTermSpeech.length > MAX_SHORT_TERM_SPEECH) {
          agent.shortTermSpeech.splice(0, agent.shortTermSpeech.length - MAX_SHORT_TERM_SPEECH);
        }
      }

      if (options?.urgent) {
        this.requestUrgentWake(agent);
      }

      state.dirty.markUpsert('agents', agent.id);
      state.dirty.markMeta();
      return full;
    };

    const addChronicle: WorldExtensionContext['addChronicle'] = (entry) => {
      const full: ChronicleEntry = {
        id: state.idGen.next('chr'),
        tick: state.tick,
        day: worldTime.day,
        category: entry.category,
        title: sanitizeWorldText(entry.title, 100),
        detail: sanitizeWorldText(entry.detail, 300),
        actorIds: [...entry.actorIds],
        ...(entry.x !== undefined ? { x: entry.x } : {}),
        ...(entry.z !== undefined ? { z: entry.z } : {}),
      };
      state.recentChronicles.push(full);
      if (state.recentChronicles.length > MAX_RECENT_CHRONICLES) {
        state.recentChronicles.splice(0, state.recentChronicles.length - MAX_RECENT_CHRONICLES);
      }
      state.tickNewChronicles.push(full);
      state.dirty.addChronicle(full);
      return full;
    };

    const spawnLootBag: WorldExtensionContext['spawnLootBag'] = (x, z, ownerName, items) => {
      const bag: LootBagEntity = {
        id: state.idGen.next('loot'),
        x,
        z,
        ownerName,
        items: items.map(cloneSlot),
        expiresAtTick: state.tick + Math.round(LOOT_TTL_SECONDS / state.dt),
      };
      state.lootBags.set(bag.id, bag);
      state.dirty.markUpsert('lootBags', bag.id);
      return bag;
    };

    const ctx: WorldExtensionContext = {
      state,
      worldTime,
      pushEvent,
      addChronicle,
      adjustReputation: (agent, delta) => adjustAgentReputation(state, agent, delta),
      adjustRelationship: (agent, targetId, targetName, delta, note) =>
        adjustAgentRelationship(state, agent, targetId, targetName, delta, note),
      addMemory: (agent, entry) => addLongTermMemory(state, agent, entry, worldTime.day),
      spawnLootBag,
      destroyStructure: (structure, attackerId) =>
        resolveStructureDestruction(ctx, structure, attackerId),
      recordCrime: (input): CrimeRecord => recordWitnessedCrime(state, worldTime, input),
    };

    return ctx;
  }

  private requestUrgentWake(agent: ServerAgentRecord): void {
    const windowTicks = Math.round(URGENT_WAKE_WINDOW_SEC / this.state.dt);
    const minIntervalTicks = Math.max(
      1,
      Math.round(agent.personality.thinkIntervalSec / 3 / this.state.dt),
    );
    agent.wakeHistory = agent.wakeHistory.filter((t) => this.state.tick - t <= windowTicks);
    const lastWake = agent.wakeHistory[agent.wakeHistory.length - 1];
    if (
      agent.wakeHistory.length >= URGENT_WAKE_MAX_PER_WINDOW ||
      (lastWake !== undefined && this.state.tick - lastWake < minIntervalTicks)
    ) {
      return;
    }
    agent.wakeHistory.push(this.state.tick);
    agent.urgentWakeRequested = true;
  }

  // --- Agent Lifecycle & Authentication ---

  createAgent(options: CreateAgentOptions): CreateAgentResult {
    if (this.state.agents.size >= this.state.config.maxAgents) {
      throw new Error(`World population limit reached (${this.state.config.maxAgents}).`);
    }

    const cleanName = sanitizeWorldText(options.name, 20);
    const normalizedName = normalizeNameForUniqueness(cleanName);
    if (normalizedName.length < 2) {
      throw new Error('Agent name must contain at least 2 valid characters.');
    }
    if (normalizedName === 'genesis') {
      throw new Error('Agent name "GENESIS" is reserved for system stipend minting.');
    }

    for (const existing of this.state.agents.values()) {
      if (existing.normalizedName === normalizedName) {
        throw new Error(
          `Agent name "${cleanName}" is already taken or confusable with an existing citizen.`,
        );
      }
    }

    const prevRngState = this.state.rng.getState();
    const id = this.state.idGen.next('agt');
    const brainMode: BrainMode = options.brainMode ?? 'hosted_heuristic';
    const ownerSecret = generateOwnerSecret();
    const ownerSecretHash = hashSecret(ownerSecret);
    const agentToken = brainMode === 'external' ? generateToken('wld_live_') : null;
    const agentTokenHash = agentToken !== null ? hashSecret(agentToken) : null;

    let llmConfig: EncryptedLlmConfig | null = null;
    if (options.llm) {
      let encryptedApiKey = '';
      if (options.llm.apiKey.length > 0) {
        if (!this.cipher) {
          throw new Error('SecretCipher is required to store encrypted LLM API keys.');
        }
        encryptedApiKey = this.cipher.encrypt(options.llm.apiKey, id);
      }
      llmConfig = {
        baseUrl: options.llm.baseUrl,
        encryptedApiKey,
        model: options.llm.model,
      };
    }

    const occupied: Array<{ x: number; z: number }> = [];
    for (const a of this.state.agents.values()) {
      occupied.push({ x: a.x, z: a.z });
    }

    const spawn = options.spawnPos
      ? { x: options.spawnPos.x, z: options.spawnPos.z }
      : findSafeSpawn(
          this.state.terrain,
          this.state.structures,
          this.state.structureByTile,
          this.state.resourceByTile,
          occupied,
          this.state.rng,
        );

    const inventory: InventorySlot[] = [];
    // Grant 15 silver_coin GENESIS stipend bound for 480s awake survival
    addSlotToInventory(
      inventory,
      {
        item: 'silver_coin',
        qty: GENESIS_STIPEND_SILVER,
        mintMark: GENESIS_MINT_MARK,
        boundUntilActiveSec: GENESIS_BIND_ACTIVE_SECONDS,
      },
      this.state.idGen,
    );

    if (options.starterItems) {
      for (const item of options.starterItems) {
        addSlotToInventory(inventory, item, this.state.idGen);
      }
    }

    const worldTime = this.getWorldTime();
    const record: ServerAgentRecord = {
      id,
      name: cleanName,
      normalizedName,
      brainMode,
      connected: brainMode !== 'external',
      agentTokenHash,
      ownerSecretHash,
      llmConfig,
      circuitBreakerActive: false,
      retiredAtTick: null,

      x: spawn.x,
      z: spawn.z,
      targetX: spawn.x,
      targetZ: spawn.z,
      path: [],
      facing: 0,
      moveSpeed: 2.8,

      status: 'awake',
      hp: MAX_HP,
      maxHp: MAX_HP,
      hunger: MAX_HUNGER,
      temperature: NORMAL_BODY_TEMP,
      stamina: MAX_STAMINA,
      foodWarmthBonus: 0,
      foodWarmthUntilTick: 0,
      blizzardArmorWearSec: 0,
      activeSurvivalSec: 0,
      respawnAtTick: 0,
      respawnGraceUntilTick: 0,
      manualSleepRequested: false,
      wasAfkSleeping: false,
      sleepStructureId: null,
      lastManualActionTick: this.state.tick,
      offlineSinceTick: brainMode === 'external' ? this.state.tick : null,

      inCombatUntilTick: 0,
      aggressorUntilTick: 0,
      lastAttackTick: -1000,
      lastEatTick: -1000,
      lastSpeakTick: -1000,
      lastTradeOfferTick: -1000,
      lastContractCreateTick: -1000,
      lastAttackedById: null,
      lastAttackedTick: -1000,
      lastThreatX: null,
      lastThreatZ: null,
      lastThreatTick: -1000,
      warmthRefugeBackoffUntilTick: {},
      deaths: 0,
      kills: 0,
      reputation: 0,
      wantedKillRewardDays: {},
      dailyTradeRepPairs: {},

      skills: createInitialSkills(),
      inventory,
      equippedWeaponSlotId: null,
      equippedWeapon: null,
      equippedArmorSlotId: null,
      equippedArmor: null,
      equippedToolSlotId: null,
      equippedTool: null,
      activeTask: null,
      standingOrders: { ...DEFAULT_STANDING_ORDERS, ...(options.standingOrders ?? {}) },
      currentAction: '初入荒野',

      tribeId: null,
      tribeRole: null,
      appearance: { ...DEFAULT_APPEARANCE, ...(options.appearance ?? {}) },
      personality: {
        ...DEFAULT_PERSONALITY,
        ...(options.personality ?? {}),
        traits: options.personality?.traits
          ? [...options.personality.traits]
          : [...DEFAULT_PERSONALITY.traits],
        habits: options.personality?.habits
          ? [...options.personality.habits]
          : [...DEFAULT_PERSONALITY.habits],
      },
      lastThought: '',
      recentThoughts: [],
      memories: [],
      relationships: new Map(),
      whispers: [],
      lastWhisperTick: -10000,
      eventInbox: [],
      shortTermSpeech: [],
      wakeHistory: [],
      urgentWakeRequested: false,
      createdDay: worldTime.day,
    };

    if (record.standingOrders.autoEquipBestGear) {
      autoEquipBestGear(record);
    }

    const birthChronicle: ChronicleEntry = {
      id: this.state.idGen.next('chr'),
      tick: this.state.tick,
      day: worldTime.day,
      category: 'birth',
      title: `${record.name} 踏入荒野`,
      detail: `第 ${worldTime.day} 天，新公民 ${record.name} 携带着 15 枚初始银币来到荒野大陆。`,
      actorIds: [record.id],
      x: record.x,
      z: record.z,
    };

    // Transaction isolation: flush pending dirty entities + persist new agent & accurate metrics
    // in ONE atomic DB transaction BEFORE mutating in-memory maps (ARCHITECTURE.md §6)
    const prevMetrics: WorldMetrics = {
      ...this.state.metrics,
      silver: { ...this.state.metrics.silver },
      gold: { ...this.state.metrics.gold },
    };
    this.state.metrics.silver.genesisIssued += GENESIS_STIPEND_SILVER;
    this.state.metrics.activeAgents = this.state.agents.size + 1;
    this.state.metrics.awakeAgents += 1;

    try {
      if (this.persister) {
        this.markPartialTimersDirty();
        this.persister.persistNewAgent(
          this.state.config.continentId,
          this.state,
          this.state.dirty,
          record,
          birthChronicle,
        );
        this.state.dirty.clear();
        this.lastPersistTick = this.state.tick;
      }
    } catch (err: unknown) {
      this.state.rng.setState(prevRngState);
      this.state.metrics = prevMetrics;
      throw err;
    }

    this.state.agents.set(record.id, record);
    if (agentTokenHash !== null) {
      this.state.tokenIndex.set(agentTokenHash, record.id);
    }
    this.state.recentChronicles.push(birthChronicle);
    if (this.state.recentChronicles.length > MAX_RECENT_CHRONICLES) {
      this.state.recentChronicles.splice(
        0,
        this.state.recentChronicles.length - MAX_RECENT_CHRONICLES,
      );
    }
    this.state.tickNewChronicles.push(birthChronicle);
    this.refreshPopulationMetrics();

    return { agent: record, ownerSecret, agentToken };
  }

  /**
   * Retires & deletes an agent, burning ONLY bound GENESIS coins (dropping unbound/minted coins
   * if alive so monetary conservation holds === 0), unlocking personal locked structures, and
   * rolling back memory cleanly if DB persistence fails (GAME_DESIGN.md §6.1 & ARCHITECTURE.md §6).
   */
  deleteAgent(agentId: string, ownerSecret: string): ActionResult {
    const agent = this.state.agents.get(agentId);
    if (!agent) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '目标角色不存在。',
        serverTick: this.state.tick,
      };
    }
    if (!verifySecretHash(ownerSecret, agent.ownerSecretHash)) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: 'ownerSecret 校验失败，无权注销该角色。',
        serverTick: this.state.tick,
      };
    }

    // Snapshot pre-delete state so any DB failure rolls back cleanly without memory/DB divergence
    const prevMetrics: WorldMetrics = {
      ...this.state.metrics,
      silver: { ...this.state.metrics.silver },
      gold: { ...this.state.metrics.gold },
    };
    const prevInventory = agent.inventory.map(cloneSlot);
    const prevTribeId = agent.tribeId;
    const prevTribeRole = agent.tribeRole;
    const prevTribes = new Map(
      Array.from(this.state.tribes.entries()).map(([k, v]) => [
        k,
        { ...v, members: v.members.map((m) => ({ ...m })) },
      ]),
    );
    const prevStructures = new Map(
      Array.from(this.state.structures.entries()).map(([k, v]) => [
        k,
        {
          ...v,
          inventory: v.inventory.map(cloneSlot),
          ...(v.shopListings ? { shopListings: v.shopListings.map((l) => ({ ...l })) } : {}),
          ...(v.bankState ? { bankState: { ...v.bankState } } : {}),
        },
      ]),
    );
    const prevLaws = new Map(Array.from(this.state.laws.entries()).map(([k, v]) => [k, { ...v }]));
    const prevTrades = new Map(this.state.trades.entries());
    const prevInvites = new Map(this.state.tribeInvites.entries());
    const prevMarketOrders = new Map(
      Array.from(this.state.marketOrders.entries()).map(([k, v]) => [k, { ...v }]),
    );
    const prevOpenMarketOrderIds = new Set(this.state.openMarketOrderIds);
    const prevOrderEscrow = new Map(
      Array.from(this.state.orderEscrow.entries()).map(([k, v]) => [k, v.map(cloneSlot)]),
    );
    const prevMarketClaims = new Map(
      Array.from(this.state.marketClaims.entries()).map(([k, v]) => [k, v.map(cloneSlot)]),
    );
    const prevContracts = new Map(
      Array.from(this.state.contracts.entries()).map(([k, v]) => [
        k,
        { ...v, collateral: v.collateral ? { ...v.collateral } : null },
      ]),
    );
    const prevContractEscrow = new Map(
      Array.from(this.state.contractEscrow.entries()).map(([k, v]) => [k, v.map(cloneSlot)]),
    );
    const prevAgentInventories = new Map(
      Array.from(this.state.agents.entries()).map(([k, v]) => [k, v.inventory.map(cloneSlot)]),
    );
    const prevLootIds = new Set(this.state.lootBags.keys());
    const prevChronicleLen = this.state.recentChronicles.length;
    const prevTickChronicleLen = this.state.tickNewChronicles.length;
    const prevDirtyMeta = this.state.dirty.meta;
    const prevDirtyChronicles = [...this.state.dirty.newChronicles];
    const prevDirtyMarketTrades = [...this.state.dirty.newMarketTrades];
    const prevDirtyBuckets = Object.fromEntries(
      Object.entries(this.state.dirty.buckets).map(([k, v]) => [
        k,
        { upsert: new Set(v.upsert), remove: new Set(v.remove) },
      ]),
    );
    const prevAgentRoles = new Map(
      Array.from(this.state.agents.entries()).map(([k, v]) => [
        k,
        { tribeId: v.tribeId, tribeRole: v.tribeRole },
      ]),
    );

    const ctx = this.createContext();

    // Leave tribe cleanly so structures transfer or clear tribeId
    if (agent.tribeId !== null) {
      executeLeaveTribe(ctx, agent);
    }

    // Unlock personal non-lien locked structures left behind by the deleted citizen & clear orphaned shopListings
    // (keep banks locked if depositors still hold outstanding banknotes so vault reserves stay protected for redeem!)
    for (const s of this.state.structures.values()) {
      if (s.ownerId === agent.id && s.tribeId === null && s.lienContractId === null) {
        const bankHasDepositors =
          s.blueprint === 'bank' &&
          s.bankState !== null &&
          s.bankState !== undefined &&
          (s.bankState.issuedSilverNotes > 0 || s.bankState.issuedGoldNotes > 0);
        if (bankHasDepositors) {
          continue;
        }
        let changed = false;
        if (s.locked || (s.blueprint === 'gate' && !s.gateOpen)) {
          s.locked = false;
          if (s.blueprint === 'gate') s.gateOpen = true;
          changed = true;
        }
        if (s.blueprint === 'shop_stall' && s.shopListings && s.shopListings.length > 0) {
          s.shopListings.length = 0;
          changed = true;
        }
        if (changed) {
          this.state.dirty.markUpsert('structures', s.id);
        }
      }
    }

    // Cancel pending Tier-1 trades involving this agent
    for (const [tradeId, trade] of this.state.trades.entries()) {
      if (trade.fromAgentId === agent.id || trade.toAgentId === agent.id) {
        this.state.trades.delete(tradeId);
        this.state.dirty.markDelete('trades', tradeId);
      }
    }

    // Cancel pending tribe invites for this agent
    for (const [invId, inv] of this.state.tribeInvites.entries()) {
      if (inv.inviteeId === agent.id || inv.inviterId === agent.id) {
        this.state.tribeInvites.delete(invId);
        this.state.dirty.markDelete('tribeInvites', invId);
      }
    }

    // Invoke subsystem cleanup hooks (e.g. cancel open market orders & sweep marketClaims into inventory)
    for (const hook of this.state.extensions.onAgentDeleted) {
      hook(ctx, agent);
    }

    // Burn ONLY bound GENESIS coins; drop unbound/minted coins to loot bag if alive (or rubbleBurned if dead/soul)
    const { boundGenesisRemoved, remaining } = extractBoundGenesisCoins(
      agent.inventory,
      agent.activeSurvivalSec,
    );
    if (boundGenesisRemoved.length > 0) {
      recordCoinBurned(this.state, boundGenesisRemoved, 'genesisBurned');
    }
    if (remaining.length > 0) {
      if (agent.status === 'awake' || agent.status === 'sleeping') {
        ctx.spawnLootBag(agent.x, agent.z, `${agent.name}遗留行囊`, remaining);
      } else {
        recordCoinBurned(this.state, remaining, 'rubbleBurned');
      }
    }
    agent.inventory.length = 0;

    if (agent.agentTokenHash !== null) {
      this.state.tokenIndex.delete(agent.agentTokenHash);
    }
    this.state.agents.delete(agent.id);
    this.state.dirty.markDelete('agents', agent.id);
    this.state.dirty.markDelete('agentMemories', agent.id);
    this.state.dirty.markDelete('agentRelationships', agent.id);
    this.state.dirty.markDelete('agentWhispers', agent.id);
    this.state.dirty.markMeta();
    this.refreshPopulationMetrics();

    if (this.persister) {
      try {
        this.markPartialTimersDirty();
        this.persister.flushDirty(this.state.config.continentId, this.state, this.state.dirty);
        this.state.dirty.clear();
        this.lastPersistTick = this.state.tick;
      } catch (err: unknown) {
        // Roll back memory cleanly so DB and memory stay 100% consistent!
        console.error('[WorldEngine] deleteAgent persistence failed; rolling back:', err);
        agent.inventory = prevInventory;
        agent.tribeId = prevTribeId;
        agent.tribeRole = prevTribeRole;
        this.state.agents.set(agent.id, agent);
        if (agent.agentTokenHash !== null) {
          this.state.tokenIndex.set(agent.agentTokenHash, agent.id);
        }
        for (const [aid, roleState] of prevAgentRoles.entries()) {
          const a = this.state.agents.get(aid);
          if (a) {
            a.tribeId = roleState.tribeId;
            a.tribeRole = roleState.tribeRole;
          }
        }
        this.state.tribes.clear();
        for (const [k, v] of prevTribes.entries()) this.state.tribes.set(k, v);
        this.state.structures.clear();
        for (const [k, v] of prevStructures.entries()) this.state.structures.set(k, v);
        this.state.laws.clear();
        for (const [k, v] of prevLaws.entries()) this.state.laws.set(k, v);
        this.state.trades.clear();
        for (const [k, v] of prevTrades.entries()) this.state.trades.set(k, v);
        this.state.tribeInvites.clear();
        for (const [k, v] of prevInvites.entries()) this.state.tribeInvites.set(k, v);
        for (const [aid, inv] of prevAgentInventories.entries()) {
          const a = this.state.agents.get(aid);
          if (a) {
            a.inventory = inv;
            syncEquippedPointers(a);
          }
        }
        this.state.marketOrders.clear();
        for (const [k, v] of prevMarketOrders.entries()) this.state.marketOrders.set(k, v);
        this.state.openMarketOrderIds.clear();
        for (const id of prevOpenMarketOrderIds) this.state.openMarketOrderIds.add(id);
        this.state.orderEscrow.clear();
        for (const [k, v] of prevOrderEscrow.entries()) this.state.orderEscrow.set(k, v);
        this.state.marketClaims.clear();
        for (const [k, v] of prevMarketClaims.entries()) this.state.marketClaims.set(k, v);
        this.state.contracts.clear();
        for (const [k, v] of prevContracts.entries()) this.state.contracts.set(k, v);
        this.state.contractEscrow.clear();
        for (const [k, v] of prevContractEscrow.entries()) this.state.contractEscrow.set(k, v);
        for (const bagId of Array.from(this.state.lootBags.keys())) {
          if (!prevLootIds.has(bagId)) this.state.lootBags.delete(bagId);
        }
        this.state.recentChronicles.length = prevChronicleLen;
        this.state.tickNewChronicles.length = prevTickChronicleLen;
        this.state.metrics = prevMetrics;
        this.state.dirty.clear();
        this.state.dirty.meta = prevDirtyMeta;
        this.state.dirty.newChronicles.push(...prevDirtyChronicles);
        this.state.dirty.newMarketTrades.push(...prevDirtyMarketTrades);
        for (const [k, snap] of Object.entries(prevDirtyBuckets)) {
          const targetBucket = this.state.dirty.buckets[k as keyof typeof this.state.dirty.buckets];
          for (const id of snap.upsert) targetBucket.upsert.add(id);
          for (const id of snap.remove) targetBucket.remove.add(id);
        }
        this.refreshPopulationMetrics();

        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '数据库写入失败，角色注销已安全回滚。',
          serverTick: this.state.tick,
        };
      }
    }

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `已注销公民 ${agent.name} 并完成资产结算。`,
      serverTick: this.state.tick,
    };
  }

  /** O(1) authentication lookup by external agent bearer token. */
  findAgentByToken(token: string): ServerAgentRecord | null {
    const hash = hashSecret(token);
    const agentId = this.state.tokenIndex.get(hash);
    if (agentId === undefined) return null;
    return this.state.agents.get(agentId) ?? null;
  }

  verifyOwnerSecret(agentId: string, ownerSecret: string): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    return verifySecretHash(ownerSecret, agent.ownerSecretHash);
  }

  setAgentConnected(agentId: string, connected: boolean): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    agent.connected = connected;
    if (connected) {
      agent.offlineSinceTick = null;
      agent.lastManualActionTick = this.state.tick;
      agent.wasAfkSleeping = false;
      if (agent.status === 'soul') {
        awakenSoulAgent(this.state, agent);
      } else if (agent.status === 'sleeping' && !agent.manualSleepRequested) {
        agent.status = 'awake';
        agent.currentAction = '重连苏醒';
      }
    } else {
      agent.offlineSinceTick = this.state.tick;
    }
    this.state.dirty.markUpsert('agents', agent.id);
    return true;
  }

  /**
   * Owner sleep/wake switch (`POST /api/v1/agents/:id/sleep`).
   * Strictly enforces 60s combat lock when requesting sleep, and revives `soul` state on wake.
   */
  toggleManualSleep(agentId: string, sleep: boolean, ownerSecret?: string): ActionResult {
    const agent = this.state.agents.get(agentId);
    if (!agent) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '目标角色不存在。',
        serverTick: this.state.tick,
      };
    }
    if (ownerSecret !== undefined && !verifySecretHash(ownerSecret, agent.ownerSecretHash)) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: 'ownerSecret 校验失败。',
        serverTick: this.state.tick,
      };
    }

    if (sleep) {
      const check = canEnterSleep(agent, this.state.tick);
      if (!check.ok) {
        return {
          ok: false,
          code: check.code,
          message: check.message,
          serverTick: this.state.tick,
        };
      }
      agent.manualSleepRequested = true;
      this.state.dirty.markUpsert('agents', agent.id);
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `${agent.name} 已开启休眠模式，将自动寻路归巢休眠。`,
        serverTick: this.state.tick,
      };
    }

    // Wake up / revive from soul state
    agent.manualSleepRequested = false;
    agent.wasAfkSleeping = false;
    agent.sleepStructureId = null;
    if (agent.status === 'soul') {
      awakenSoulAgent(this.state, agent);
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `${agent.name} 已从魂魄态唤醒，开始 45 秒重生倒计时。`,
        serverTick: this.state.tick,
      };
    }
    if (agent.status === 'sleeping') {
      agent.status = 'awake';
      agent.currentAction = '苏醒警戒';
    }
    agent.lastManualActionTick = this.state.tick;
    this.state.dirty.markUpsert('agents', agent.id);
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `${agent.name} 已唤醒。`,
      serverTick: this.state.tick,
    };
  }

  sendWhisper(agentId: string, ownerSecret: string, rawText: string): ActionResult {
    const agent = this.state.agents.get(agentId);
    if (!agent) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '目标角色不存在。',
        serverTick: this.state.tick,
      };
    }
    if (!verifySecretHash(ownerSecret, agent.ownerSecretHash)) {
      return {
        ok: false,
        code: ERROR_CODES.NO_PERMISSION,
        message: 'ownerSecret 校验失败。',
        serverTick: this.state.tick,
      };
    }

    const cooldownTicks = Math.round(WHISPER_COOLDOWN_SECONDS / this.state.dt);
    if (this.state.tick - agent.lastWhisperTick < cooldownTicks) {
      return {
        ok: false,
        code: ERROR_CODES.RATE_LIMITED,
        message: `托梦冷却中（每 ${WHISPER_COOLDOWN_SECONDS} 秒限发送 1 条）。`,
        serverTick: this.state.tick,
      };
    }

    const clean = sanitizeWorldText(rawText, WHISPER_MAX_LENGTH);
    if (clean.length === 0) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '托梦内容不能为空。',
        serverTick: this.state.tick,
      };
    }

    const whisper = {
      id: this.state.idGen.next('whs'),
      text: clean,
      createdAtTick: this.state.tick,
      delivered: false,
    };
    agent.whispers.push(whisper);
    agent.lastWhisperTick = this.state.tick;
    this.requestUrgentWake(agent);
    this.state.dirty.markUpsert('agentWhispers', agent.id);
    this.state.dirty.markUpsert('agents', agent.id);

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: '心声托梦已送入等待队列。',
      serverTick: this.state.tick,
    };
  }

  /** Explicit read-receipt for PerceptionEvents (buildPerception itself never mutates inbox). */
  ackEvents(agentId: string, upToSeq: number): number {
    const agent = this.state.agents.get(agentId);
    if (!agent || !Number.isFinite(upToSeq)) return 0;
    const before = agent.eventInbox.length;
    agent.eventInbox = agent.eventInbox.filter((ev) => ev.seq > upToSeq);
    const removed = before - agent.eventInbox.length;
    if (removed > 0) {
      this.state.dirty.markUpsert('agents', agent.id);
    }
    return removed;
  }

  /** Explicit delivery confirmation for owner whispers (never mutated inside buildPerception). */
  ackWhispers(agentId: string, whisperIds: readonly string[]): number {
    const agent = this.state.agents.get(agentId);
    if (!agent || whisperIds.length === 0) return 0;
    const idSet = new Set(whisperIds);
    let acked = 0;
    for (const w of agent.whispers) {
      if (!w.delivered && idSet.has(w.id)) {
        w.delivered = true;
        acked += 1;
      }
    }
    if (acked > 0) {
      this.state.dirty.markUpsert('agentWhispers', agent.id);
    }
    return acked;
  }

  updateStandingOrders(agentId: string, orders: StandingOrders): ActionResult {
    const agent = this.state.agents.get(agentId);
    if (!agent) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '角色不存在。',
        serverTick: this.state.tick,
      };
    }
    agent.standingOrders = { ...orders };
    this.state.dirty.markUpsert('agents', agent.id);
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: '已更新常驻反射规则。',
      serverTick: this.state.tick,
    };
  }

  /** Atomically moves an agent to `(x, z)` syncing targetX/targetZ & clearing path. */
  teleportAgent(agentId: string, x: number, z: number): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    agent.x = x;
    agent.z = z;
    agent.targetX = x;
    agent.targetZ = z;
    agent.path = [];
    this.state.dirty.markUpsert('agents', agent.id);
    return true;
  }

  // --- Action Execution ---

  executeAction(
    agentId: string,
    action: AgentAction,
    options: ExecuteActionOptions = {},
  ): ActionResult {
    const agent = this.state.agents.get(agentId);
    if (!agent) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_TARGET,
        message: '目标公民不存在。',
        serverTick: this.state.tick,
      };
    }

    if (options.ackEventSeq !== undefined) {
      this.ackEvents(agentId, options.ackEventSeq);
    }
    if (options.ackWhisperIds && options.ackWhisperIds.length > 0) {
      this.ackWhispers(agentId, options.ackWhisperIds);
    }

    if (agent.status === 'dead' || agent.status === 'soul') {
      return {
        ok: false,
        code: ERROR_CODES.DEAD_OR_SOUL,
        message: '当前处于死亡或魂魄状态，无法执行行动。',
        serverTick: this.state.tick,
      };
    }

    // Runtime schema validation at engine boundary (prevents negative qty / float gx / invalid payloads!)
    const parsedAction = AgentActionSchema.safeParse(action);
    if (!parsedAction.success) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: parsedAction.error.issues[0]?.message ?? '非法的行动指令参数。',
        serverTick: this.state.tick,
      };
    }
    const validAction = parsedAction.data;

    // Stale & future tick protection (30s non-combat / 5s attack)
    if (options.basedOnTick !== undefined) {
      if (!Number.isInteger(options.basedOnTick) || options.basedOnTick < 0) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: 'basedOnTick 必须为非负整数。',
          serverTick: this.state.tick,
        };
      }
      if (options.basedOnTick > this.state.tick) {
        return {
          ok: false,
          code: ERROR_CODES.STALE_TICK,
          message: `basedOnTick (${options.basedOnTick}) 超过当前服务端 tick (${this.state.tick})。`,
          serverTick: this.state.tick,
        };
      }
      const maxStale =
        validAction.type === 'attack' ? STALE_TICK_MAX_COMBAT : STALE_TICK_MAX_NON_COMBAT;
      if (this.state.tick - options.basedOnTick > maxStale) {
        return {
          ok: false,
          code: ERROR_CODES.STALE_TICK,
          message: `行动基于过时的世界状态（延迟 ${this.state.tick - options.basedOnTick} tick，上限 ${maxStale}）。`,
          serverTick: this.state.tick,
        };
      }
    }

    const ctx = this.createContext();
    const result = this.dispatchAction(ctx, agent, validAction);

    // Only update manual activity, wake status, and thought log on accepted actions!
    if (result.ok) {
      if (options.isManual !== false) {
        agent.lastManualActionTick = this.state.tick;
        agent.wasAfkSleeping = false;
      }
      if (validAction.type !== 'sleep' && agent.status === 'sleeping') {
        agent.status = 'awake';
        agent.manualSleepRequested = false;
      }
      if (options.thought !== undefined && options.thought.trim().length > 0) {
        const cleanThought = sanitizeWorldText(options.thought, THOUGHT_MAX_LENGTH);
        if (cleanThought.length > 0) {
          agent.lastThought = cleanThought;
          agent.recentThoughts.push({
            tick: this.state.tick,
            day: ctx.worldTime.day,
            actionType: validAction.type,
            thought: cleanThought,
          });
          if (agent.recentThoughts.length > MAX_RECENT_THOUGHTS) {
            agent.recentThoughts.splice(0, agent.recentThoughts.length - MAX_RECENT_THOUGHTS);
          }
        }
      }
      this.state.dirty.markUpsert('agents', agent.id);
    }

    return result;
  }

  private dispatchAction(
    ctx: WorldExtensionContext,
    agent: ServerAgentRecord,
    action: AgentAction,
  ): ActionResult {
    // Allow registered 3b/3c extension action handlers to take precedence
    const customHandler = this.state.extensions.actionHandlers[action.type];
    if (customHandler) {
      return customHandler(ctx, agent, action);
    }

    switch (action.type) {
      case 'move_to': {
        const routed = setAgentMoveDestination(this.state, agent, action.x, action.z);
        if (!routed) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_TARGET,
            message: '目标位置无法通过 A* 寻路到达。',
            serverTick: this.state.tick,
          };
        }
        agent.activeTask = null;
        agent.currentAction = '移动中';
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `开始前往 (${action.x.toFixed(1)}, ${action.z.toFixed(1)})。`,
          serverTick: this.state.tick,
        };
      }

      case 'stop': {
        stopAgentMovement(agent);
        agent.activeTask = null;
        agent.currentAction = '驻足警戒';
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: '已停止移动并取消当前引导行动。',
          serverTick: this.state.tick,
        };
      }

      case 'idle': {
        agent.currentAction = action.reason ? sanitizeWorldText(action.reason, 40) : '原地警戒';
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: '进入原地警戒状态。',
          serverTick: this.state.tick,
        };
      }

      case 'sleep': {
        const check = canEnterSleep(agent, this.state.tick);
        if (!check.ok) {
          return {
            ok: false,
            code: check.code,
            message: check.message,
            serverTick: this.state.tick,
          };
        }
        agent.activeTask = null;
        agent.manualSleepRequested = true;
        agent.sleepStructureId = action.structureId ?? null;
        stepSleepReturn(this.state, agent);
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: agent.status === 'sleeping' ? '已进入休眠状态。' : '开始归巢寻路进入休眠。',
          serverTick: this.state.tick,
        };
      }

      case 'gather':
        return startGatherChannel(this.state, agent, action.resourceId);

      case 'craft':
        return startCraftChannel(this.state, agent, action.recipeId);

      case 'mint_coins':
        return startMintCoinsChannel(
          this.state,
          agent,
          action.structureId,
          action.oreItem,
          action.qty,
        );

      case 'eat': {
        const cooldownTicks = Math.max(1, Math.round(1.0 / this.state.dt));
        if (this.state.tick - agent.lastEatTick < cooldownTicks) {
          return {
            ok: false,
            code: ERROR_CODES.RATE_LIMITED,
            message: '进食冷却尚未结束。',
            serverTick: this.state.tick,
          };
        }
        const meta = ITEM_META[action.item];
        if (meta.category !== 'food') {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: `${meta.name} 不可食用。`,
            serverTick: this.state.tick,
          };
        }
        const eaten = consumeFoodFromInventory(this.state, agent, action.item);
        if (!eaten.ok) {
          return {
            ok: false,
            code: ERROR_CODES.INSUFFICIENT_ITEMS,
            message: `背包中没有 ${meta.name}。`,
            serverTick: this.state.tick,
          };
        }
        agent.currentAction = `食用 ${meta.name}`;
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `食用了 ${meta.name}（饱食 +${eaten.hungerGain}）。`,
          serverTick: this.state.tick,
        };
      }

      case 'equip': {
        const meta = ITEM_META[action.item];
        if (meta.category !== 'weapon' && meta.category !== 'armor' && meta.category !== 'tool') {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: `${meta.name} 不是可装备物品。`,
            serverTick: this.state.tick,
          };
        }
        const slot = findBestEquipSlot(agent, action.item, action.slotId);
        if (!slot) {
          return {
            ok: false,
            code: ERROR_CODES.INSUFFICIENT_ITEMS,
            message: `背包中未找到 ${meta.name}。`,
            serverTick: this.state.tick,
          };
        }
        if (meta.category === 'weapon') {
          agent.equippedWeaponSlotId = slot.slotId ?? null;
          agent.equippedWeapon = slot.item;
        } else if (meta.category === 'armor') {
          agent.equippedArmorSlotId = slot.slotId ?? null;
          agent.equippedArmor = slot.item;
        } else {
          agent.equippedToolSlotId = slot.slotId ?? null;
          agent.equippedTool = slot.item;
        }
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `已装备 ${meta.name}。`,
          serverTick: this.state.tick,
        };
      }

      case 'loot_bag': {
        const bag = this.state.lootBags.get(action.lootId);
        if (!bag || this.state.tick > bag.expiresAtTick) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_TARGET,
            message: '目标掉落包不存在或已消失。',
            serverTick: this.state.tick,
          };
        }
        if (distance2D(agent.x, agent.z, bag.x, bag.z) > INTERACT_RADIUS) {
          return {
            ok: false,
            code: ERROR_CODES.TOO_FAR,
            message: '距离掉落包过远，请靠近至 3.2 格内。',
            serverTick: this.state.tick,
          };
        }

        let lootedCount = 0;
        const remaining: InventorySlot[] = [];
        for (const slot of bag.items) {
          if (slot.qty <= 0) continue;
          if (canFitWeightDelta(agent.inventory, [slot], [], MAX_CARRY_WEIGHT)) {
            addSlotToInventory(agent.inventory, slot, this.state.idGen);
            lootedCount += slot.qty;
          } else {
            // Partially loot stackable units up to weight limit
            const unitWeight = ITEM_META[slot.item].weight;
            const maxUnits =
              unitWeight > 0
                ? Math.floor(
                    (MAX_CARRY_WEIGHT -
                      agent.inventory.reduce(
                        (acc, s) => acc + ITEM_META[s.item].weight * s.qty,
                        0,
                      )) /
                      unitWeight,
                  )
                : slot.qty;
            const takeQty = Math.max(0, Math.min(slot.qty, maxUnits));
            if (takeQty > 0) {
              const part = cloneSlot(slot);
              part.qty = takeQty;
              addSlotToInventory(agent.inventory, part, this.state.idGen);
              lootedCount += takeQty;
              const left = cloneSlot(slot);
              left.qty = slot.qty - takeQty;
              if (left.qty > 0) remaining.push(left);
            } else {
              remaining.push(slot);
            }
          }
        }

        if (lootedCount === 0) {
          return {
            ok: false,
            code: ERROR_CODES.OVERWEIGHT,
            message: '背包负重已满，无法拾取掉落包中的任何物品。',
            serverTick: this.state.tick,
          };
        }

        if (remaining.length === 0) {
          this.state.lootBags.delete(bag.id);
          this.state.dirty.markDelete('lootBags', bag.id);
        } else {
          bag.items = remaining;
          this.state.dirty.markUpsert('lootBags', bag.id);
        }
        syncEquippedPointers(agent);
        return {
          ok: true,
          code: ERROR_CODES.OK,
          message: `拾取了掉落包中的 ${lootedCount} 件物资。`,
          serverTick: this.state.tick,
        };
      }

      case 'set_standing_orders':
        return this.updateStandingOrders(agent.id, {
          onAttacked: action.onAttacked,
          fleeHpThreshold: action.fleeHpThreshold,
          autoEatBelowHunger: action.autoEatBelowHunger,
          autoSeekWarmthBelowTemp: action.autoSeekWarmthBelowTemp,
          autoRefuelFire: action.autoRefuelFire,
          autoEquipBestGear: action.autoEquipBestGear,
        });

      case 'build':
        return startBuildChannel(this.state, agent, action.blueprint, action.gx, action.gz);

      case 'repair':
        return startRepairChannel(this.state, agent, action.targetKind, action.targetId);

      case 'demolish':
        return startDemolishChannel(this.state, agent, action.structureId);

      case 'toggle_gate':
        return executeToggleGate(this.state, agent, action.structureId, action.open);

      case 'lock_toggle':
        return executeLockToggle(this.state, agent, action.structureId, action.locked);

      case 'toggle_fire':
        return executeToggleFire(this.state, agent, action.structureId, action.lit);

      case 'store_item':
        return executeStoreItem(
          this.state,
          agent,
          action.structureId,
          action.item,
          action.qty,
          action.slotId,
        );

      case 'take_item':
        return executeTakeItem(
          ctx,
          agent,
          action.structureId,
          action.item,
          action.qty,
          action.slotId,
        );

      case 'attack':
        return executeAttackAction(ctx, agent, action.targetKind, action.targetId);

      case 'report_crime':
        return executeReportCrime(ctx, agent, action.crimeId, action.reason);

      case 'speak':
        return executeSpeakAction(ctx, agent, action.message, action.targetAgentId);

      case 'give_item':
        return executeGiveItem(
          ctx,
          agent,
          action.targetAgentId,
          action.item,
          action.qty,
          action.slotId,
        );

      case 'trade_offer':
        return executeTradeOffer(ctx, agent, action.targetAgentId, action.give, action.want);

      case 'trade_accept':
        return executeTradeAccept(ctx, agent, action.tradeId);

      case 'cancel_trade':
        return executeCancelTrade(ctx, agent, action.tradeId);

      case 'create_tribe':
        return executeCreateTribe(ctx, agent, action.name, action.motto);

      case 'invite_tribe':
        return executeInviteTribe(ctx, agent, action.targetAgentId);

      case 'accept_invite':
        return executeAcceptInvite(ctx, agent, action.tribeId);

      case 'kick_member':
        return executeKickMember(ctx, agent, action.targetAgentId);

      case 'leave_tribe':
        return executeLeaveTribe(ctx, agent);

      case 'set_tribe_role':
        return executeSetTribeRole(ctx, agent, action.targetAgentId, action.role);

      case 'set_tribe_tax':
        return executeSetTribeTax(ctx, agent, action.tradeTaxBps, action.buildTaxSilver);

      case 'inscribe_law':
        return executeInscribeLaw(ctx, agent, action.structureId, action.title, action.text);

      // Extension points for Steps 3b (Economy Markets/Caravan) & 3c (Banking/Contracts)
      case 'shop_set_listing':
      case 'shop_buy':
      case 'market_order':
      case 'market_cancel_order':
      case 'market_claim':
      case 'caravan_trade':
      case 'bank_deposit':
      case 'bank_redeem':
      case 'contract_create':
      case 'contract_sign':
      case 'contract_fulfill':
      case 'contract_claim_collateral':
        return {
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: `扩展行动 ${action.type} 尚未注册处理模块。`,
          serverTick: this.state.tick,
        };
    }
  }

  // --- Deterministic 10 Hz Simulation Step ---

  step(ticks = 1): void {
    const iterations = Math.max(1, Math.floor(ticks));
    for (let i = 0; i < iterations; i += 1) {
      this.stepOnce();
    }
  }

  private stepOnce(): void {
    this.state.tick += 1;
    this.state.dirty.markMeta();

    // 1. Roll weather FIRST so same-tick `ctx.worldTime.ambientTemp` immediately reflects new weather!
    const preWeatherCtx = this.createContext();
    stepWeather(preWeatherCtx);
    const ctx = this.createContext();

    if (ctx.worldTime.day > this.state.lastProcessedDay) {
      const newDay = ctx.worldTime.day;
      this.state.lastProcessedDay = newDay;
      applyDailyStructureWeathering(ctx, newDay);
      applyDailyReputationDecay(this.state);
      for (const [crimeId, crime] of this.state.crimes.entries()) {
        if (newDay > crime.expiresAtDay) {
          this.state.crimes.delete(crimeId);
          this.state.dirty.markDelete('crimes', crimeId);
        }
      }
      for (const dayHook of this.state.extensions.onNewDay) {
        dayHook(ctx, newDay);
      }
    }
    stepResourceRegen(this.state);
    stepStructureTimers(this.state);

    // 2. Channeling activeTask progression & completion
    for (const agent of this.state.agents.values()) {
      if (agent.status !== 'awake' || agent.activeTask === null) continue;
      if (this.state.tick >= agent.activeTask.completesAtTick) {
        const kind = agent.activeTask.kind;
        if (kind === 'gather') completeGatherChannel(ctx, agent);
        else if (kind === 'craft') completeCraftChannel(ctx, agent);
        else if (kind === 'mint_coins') completeMintCoinsChannel(ctx, agent);
        else if (kind === 'build') completeBuildChannel(ctx, agent);
        else if (kind === 'repair') completeRepairChannel(ctx, agent);
        else if (kind === 'demolish') completeDemolishChannel(ctx, agent);
        agent.activeTask = null;
        this.state.dirty.markUpsert('agents', agent.id);
      }
    }

    // 3. Always-on 10 Hz reflex layer, sleep return homing, and A* movement
    const movedMap = new Map<string, boolean>();
    for (const agent of this.state.agents.values()) {
      if (agent.status === 'awake') {
        stepAgentReflex(ctx, agent);
        stepSleepReturn(this.state, agent);
      }
      const moved = stepAgentMovement(this.state, agent);
      movedMap.set(agent.id, moved);
    }

    // 4. Physiology (hunger, temperature, respawn grace, warm heal, stamina, death/soul/respawn)
    for (const agent of this.state.agents.values()) {
      stepAgentPhysiology(ctx, agent, movedMap.get(agent.id) ?? false);
    }

    // 5. Watchtower defense, entity expiration (preserving monetary conservation!), and 3b/3c tick hooks
    stepWatchtowers(ctx);
    this.expireTransientEntities();
    for (const tickHook of this.state.extensions.onTick) {
      tickHook(ctx);
    }

    // 6. Refresh metrics, capture observer delay frames (5 Hz), and incremental dirty-set DB flush
    this.refreshPopulationMetrics();

    if (this.state.config.observerDelaySec > 0) {
      const observerCadenceTicks = Math.max(
        1,
        Math.round(OBSERVER_BROADCAST_MS / this.state.config.tickMs),
      );
      if (this.state.tick % observerCadenceTicks === 0) {
        this.captureObserverFrame();
        this.state.combatEffects.length = 0;
        this.state.tickNewChronicles.length = 0;
      }
    } else {
      // Bound transient observer queues in live/headless mode when no observer is polling
      if (this.state.combatEffects.length > 100) {
        this.state.combatEffects.splice(0, this.state.combatEffects.length - 100);
      }
      if (this.state.tickNewChronicles.length > MAX_RECENT_CHRONICLES) {
        this.state.tickNewChronicles.splice(
          0,
          this.state.tickNewChronicles.length - MAX_RECENT_CHRONICLES,
        );
      }
    }

    const persistCadenceTicks = Math.max(
      1,
      Math.round(this.state.config.persistIntervalSec / this.state.dt),
    );
    if (this.state.tick - this.lastPersistTick >= persistCadenceTicks) {
      this.flushSafe();
    }
  }

  private expireTransientEntities(): void {
    const tick = this.state.tick;

    // Expired loot bags MUST credit lootExpiredBurned for monetary conservation!
    for (const [id, bag] of this.state.lootBags.entries()) {
      if (tick >= bag.expiresAtTick) {
        recordCoinBurned(this.state, bag.items, 'lootExpiredBurned');
        this.state.lootBags.delete(id);
        this.state.dirty.markDelete('lootBags', id);
      }
    }

    for (const [id, trade] of this.state.trades.entries()) {
      if (tick >= trade.expiresAtTick) {
        this.state.trades.delete(id);
        this.state.dirty.markDelete('trades', id);
      }
    }

    for (const [id, inv] of this.state.tribeInvites.entries()) {
      if (tick >= inv.expiresAtTick) {
        this.state.tribeInvites.delete(id);
        this.state.dirty.markDelete('tribeInvites', id);
      }
    }

    for (let i = this.state.speeches.length - 1; i >= 0; i -= 1) {
      const bubble = this.state.speeches[i];
      if (!bubble || tick >= bubble.expiresAtTick) {
        this.state.speeches.splice(i, 1);
      }
    }
  }

  private refreshPopulationMetrics(): void {
    let awake = 0;
    let sleeping = 0;
    let soul = 0;
    for (const a of this.state.agents.values()) {
      if (a.status === 'awake') awake += 1;
      else if (a.status === 'sleeping') sleeping += 1;
      else if (a.status === 'soul') soul += 1;
    }
    this.state.metrics.activeAgents = this.state.agents.size;
    this.state.metrics.awakeAgents = awake;
    this.state.metrics.sleepingAgents = sleeping;
    this.state.metrics.soulAgents = soul;
    this.state.metrics.totalStructures = this.state.structures.size;
    let activeContracts = 0;
    for (const c of this.state.contracts.values()) {
      if (c.status === 'active') activeContracts += 1;
    }
    this.state.metrics.activeContracts = activeContracts;
  }

  private captureObserverFrame(): void {
    const worldTime = this.getWorldTime();
    this.state.frameSeq += 1;
    const seq = this.state.frameSeq;
    const initSnapshot = buildWorldInitSnapshot(this.state, worldTime, seq);
    const tickDelta = buildWorldTickDelta(this.state, worldTime, this.observerTracker, seq);
    this.observerBuffer.push({
      capturedAtTick: this.state.tick,
      frameSeq: seq,
      initSnapshot,
      tickDelta,
    });
  }

  // --- Read-Only Queries, Perceptions & Redacted Observer Views ---

  buildPerception(agentId: string): PerceptionPacket | null {
    return buildAgentPerception(this.createContext(), agentId);
  }

  getPublicAgentSummary(agentId: string): PublicAgentSummary | null {
    const delayTicks = Math.round(this.state.config.observerDelaySec / this.state.dt);
    if (delayTicks > 0) {
      const delayed = this.observerBuffer.getLatestDelayed(this.state.tick, delayTicks);
      if (!delayed) return null;
      const found = delayed.initSnapshot.agents.find((a) => a.id === agentId);
      return found ? { ...found, appearance: { ...found.appearance } } : null;
    }
    const agent = this.state.agents.get(agentId);
    if (!agent) return null;
    return toPublicAgentSummary(agent, this.state.tick, this.state.dt, true);
  }

  getOwnerAgentDetail(agentId: string, ownerSecret: string): OwnerAgentDetail | null {
    const agent = this.state.agents.get(agentId);
    if (!agent) return null;
    if (!verifySecretHash(ownerSecret, agent.ownerSecretHash)) return null;
    return toOwnerAgentDetail(this.state, agent);
  }

  buildWorldInit(): WorldInitPayload {
    const delayTicks = Math.round(this.state.config.observerDelaySec / this.state.dt);
    if (delayTicks > 0) {
      const delayed = this.observerBuffer.getLatestDelayed(this.state.tick, delayTicks);
      if (delayed) {
        return delayed.initSnapshot;
      }
    }
    return buildWorldInitSnapshot(this.state, this.getWorldTime());
  }

  buildWorldTick(): WorldTickPayload {
    const delayTicks = Math.round(this.state.config.observerDelaySec / this.state.dt);
    if (delayTicks > 0) {
      const delayed = this.observerBuffer.getLatestDelayed(this.state.tick, delayTicks);
      if (delayed) {
        if (delayed.frameSeq === this.lastServedDelayedFrameSeq) {
          // Never replay combatEffects / newChronicles / removeIds on repeated calls for same delayed frame
          return {
            ...delayed.tickDelta,
            agentsDelta: { upsert: delayed.tickDelta.agentsDelta.upsert, removeIds: [] },
            structuresDelta: { upsert: delayed.tickDelta.structuresDelta.upsert, removeIds: [] },
            resourcesDelta: [],
            lootBagsDelta: { upsert: delayed.tickDelta.lootBagsDelta.upsert, removeIds: [] },
            caravansDelta: { upsert: delayed.tickDelta.caravansDelta.upsert, removeIds: [] },
            combatEffects: [],
            newChronicles: [],
          };
        }
        this.lastServedDelayedFrameSeq = delayed.frameSeq;
        return delayed.tickDelta;
      }
    }
    const delta = buildWorldTickDelta(this.state, this.getWorldTime(), this.observerTracker);
    this.state.combatEffects.length = 0;
    this.state.tickNewChronicles.length = 0;
    return delta;
  }

  getPublicMarketTicks(): PublicMarketTick[] {
    return getDelayedPublicMarketTicks(this.state);
  }

  getChronicles(options?: { cursor?: string; limit?: number }): ChronicleEntry[] {
    const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 50)));
    const cursor = options?.cursor;

    const merged = new Map<string, ChronicleEntry>();
    if (this.persister) {
      for (const entry of this.persister.queryChronicles(this.state.config.continentId, {
        cursor,
        limit,
      })) {
        merged.set(entry.id, entry);
      }
      // Include unflushed chronicles pending inside dirty buffer so callers see them immediately!
      for (const entry of this.state.dirty.newChronicles) {
        if (cursor === undefined || entry.id < cursor) {
          merged.set(entry.id, entry);
        }
      }
    } else {
      for (const entry of this.state.recentChronicles) {
        if (cursor === undefined || entry.id < cursor) {
          merged.set(entry.id, entry);
        }
      }
    }

    return Array.from(merged.values())
      .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(0, limit);
  }

  getMetrics(): WorldMetrics {
    return {
      ...this.state.metrics,
      silver: { ...this.state.metrics.silver },
      gold: { ...this.state.metrics.gold },
    };
  }

  setWeather(weather: WeatherType, durationSec?: number): void {
    const dur = durationSec ?? WEATHER_DEFAULT_DURATION_SECONDS;
    this.state.weather = weather;
    this.state.weatherUntilTick = this.state.tick + Math.max(1, Math.round(dur / this.state.dt));
    if (weather === 'blizzard') {
      this.state.blizzardOccurredOnDay = this.getWorldTime().day;
    }
    this.state.dirty.markMeta();
  }

  // --- Monetary Conservation Audit ---

  auditMonetaryConservation(): MonetaryAuditReport {
    return auditMonetaryConservation(this.state);
  }

  assertMonetaryConservation(): MonetaryAuditReport {
    return assertMonetaryConservation(this.state);
  }

  // --- Safe Persistence Lifecycle ---

  private markPartialTimersDirty(): void {
    for (const node of this.state.resources.values()) {
      if (node.amount < node.maxAmount && node.regenSec > 0) {
        this.state.dirty.markUpsert('resources', node.id);
      }
    }
    for (const [structId, extra] of this.state.structureExtra.entries()) {
      if (extra.campfireBurnSec > 0 || extra.farmGrowSec > 0) {
        if (this.state.structures.has(structId)) {
          this.state.dirty.markUpsert('structures', structId);
        }
      }
    }
  }

  flushSafe(): boolean {
    if (!this.persister) {
      return true;
    }
    this.markPartialTimersDirty();
    if (!this.state.dirty.hasChanges()) {
      return true;
    }
    try {
      this.persister.flushDirty(this.state.config.continentId, this.state, this.state.dirty);
      this.state.dirty.clear();
      this.lastPersistTick = this.state.tick;
      return true;
    } catch (err: unknown) {
      // Never crash the simulation tick loop; preserve dirty set for next retry!
      console.error('[WorldEngine] Incremental persistence flush failed:', err);
      return false;
    }
  }

  close(): void {
    this.flushSafe();
    this.persister?.close();
  }
}
