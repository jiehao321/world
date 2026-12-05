import {
  DEFAULT_STANDING_ORDERS,
  ERROR_CODES,
  GENESIS_BIND_ACTIVE_SECONDS,
  GENESIS_MINT_MARK,
  GENESIS_STIPEND_SILVER,
  INTERACT_RADIUS,
  ITEM_META,
  LOOT_TTL_SECONDS,
  MAX_CARRY_WEIGHT,
  MAX_HP,
  MAX_HUNGER,
  MAX_STAMINA,
  NORMAL_BODY_TEMP,
  OBSERVER_BROADCAST_MS,
  STALE_TICK_MAX_COMBAT,
  STALE_TICK_MAX_NON_COMBAT,
  THOUGHT_MAX_LENGTH,
  WEATHER_DEFAULT_DURATION_SECONDS,
  WHISPER_COOLDOWN_SECONDS,
  WHISPER_MAX_LENGTH,
  createInitialSkills,
  createUlidGenerator,
  distance2D,
  normalizeNameForUniqueness,
  sanitizeWorldText,
  type ActionResult,
  type AgentAction,
  type AgentAppearance,
  type AgentPersonality,
  type BrainMode,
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
import { executeAttackAction, resolveStructureDestruction, stepWatchtowers } from './combat.js';
import {
  completeCraftChannel,
  completeGatherChannel,
  completeMintCoinsChannel,
  startCraftChannel,
  startGatherChannel,
  startMintCoinsChannel,
} from './crafting.js';
import {
  addSlotToInventory,
  assertMonetaryConservation,
  auditMonetaryConservation,
  autoEquipBestGear,
  canFitWeightDelta,
  cloneSlot,
  extractGenesisCoins,
  recordCoinBurned,
  syncEquippedPointers,
} from './inventory.js';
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
      actionHandlers: { ...(options.extensions?.actionHandlers ?? {}) },
      onTick: [...(options.extensions?.onTick ?? [])],
      onNewDay: [...(options.extensions?.onNewDay ?? [])],
      onStructureDestroyed: [...(options.extensions?.onStructureDestroyed ?? [])],
      marketQuoteProviders: [...(options.extensions?.marketQuoteProviders ?? [])],
      collectBuildTax: options.extensions?.collectBuildTax,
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
      marketTrades: [],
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
    const observerBufferSize = Math.max(
      64,
      Math.ceil(((resolvedConfig.observerDelaySec + 15) * 1000) / OBSERVER_BROADCAST_MS) + 16,
    );
    this.observerBuffer = new ObserverDelayRingBuffer(observerBufferSize);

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
    }
    this.state.marketTrades.push(...loaded.marketTrades);
    for (const contract of loaded.contracts) {
      this.state.contracts.set(contract.id, contract);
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
      for (const spec of SEED_CITIZENS) {
        this.createAgent({
          name: spec.name,
          brainMode: 'hosted_heuristic',
          appearance: spec.appearance,
          personality: spec.personality,
          standingOrders: spec.standingOrders,
          starterItems: spec.starterItems,
        });
      }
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

  registerMarketQuoteProvider(
    provider: (ctx: WorldExtensionContext, marketStructureId: string) => MarketQuoteView[],
  ): void {
    this.state.extensions.marketQuoteProviders.push(provider);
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
      recordCrime: (input): CrimeRecord => recordWitnessedCrime(state, worldTime.day, input),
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

    for (const existing of this.state.agents.values()) {
      if (existing.normalizedName === normalizedName) {
        throw new Error(
          `Agent name "${cleanName}" is already taken or confusable with an existing citizen.`,
        );
      }
    }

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
      activeSurvivalSec: 0,
      respawnAtTick: 0,
      respawnGraceUntilTick: 0,
      manualSleepRequested: false,
      sleepStructureId: null,
      lastManualActionTick: this.state.tick,
      offlineSinceTick: brainMode === 'external' ? this.state.tick : null,

      inCombatUntilTick: 0,
      aggressorUntilTick: 0,
      lastAttackTick: -1000,
      lastEatTick: -1000,
      lastSpeakTick: -1000,
      lastTradeOfferTick: -1000,
      lastAttackedById: null,
      lastAttackedTick: -1000,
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

    // Transaction isolation: persist to DB BEFORE mutating in-memory maps (ARCHITECTURE.md §6)
    this.state.metrics.silver.genesisIssued += GENESIS_STIPEND_SILVER;
    try {
      this.persister?.persistNewAgent(
        this.state.config.continentId,
        this.state,
        record,
        birthChronicle,
      );
    } catch (err: unknown) {
      this.state.metrics.silver.genesisIssued -= GENESIS_STIPEND_SILVER;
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
   * Retires & deletes an agent, burning all held GENESIS coins (bound & unbound) and
   * conserving all other minted currency cleanly (GAME_DESIGN.md §6.1).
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

    const ctx = this.createContext();

    // Leave tribe cleanly so structures transfer or clear tribeId
    if (agent.tribeId !== null) {
      executeLeaveTribe(ctx, agent);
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

    // Burn all GENESIS coins (both bound and unbound) and preserve monetary conservation for remaining coins
    const { genesisRemoved, remaining } = extractGenesisCoins(agent.inventory);
    if (genesisRemoved.length > 0) {
      recordCoinBurned(this.state, genesisRemoved, 'genesisBurned');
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
    this.flushSafe();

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
      if (agent.status === 'soul') {
        awakenSoulAgent(this.state, agent);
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

    // Stale tick protection (30s non-combat / 5s attack)
    if (options.basedOnTick !== undefined) {
      const maxStale = action.type === 'attack' ? STALE_TICK_MAX_COMBAT : STALE_TICK_MAX_NON_COMBAT;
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
    const result = this.dispatchAction(ctx, agent, action);

    // Only update manual activity, wake status, and thought log on accepted actions!
    if (result.ok) {
      if (options.isManual !== false) {
        agent.lastManualActionTick = this.state.tick;
      }
      if (action.type !== 'sleep' && agent.status === 'sleeping') {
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
            actionType: action.type,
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
        const slot = action.slotId
          ? agent.inventory.find(
              (s) => s.slotId === action.slotId && s.item === action.item && s.qty > 0,
            )
          : agent.inventory.find((s) => s.item === action.item && s.qty > 0);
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
          this.state,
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

    const ctx = this.createContext();

    // 1. Weather, daily transitions (weathering, rep decay, crime expiry), resource regen, structure timers
    stepWeather(ctx);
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
    const initSnapshot = buildWorldInitSnapshot(this.state, worldTime);
    const tickDelta = buildWorldTickDelta(this.state, worldTime, this.observerTracker);
    this.observerBuffer.push({
      capturedAtTick: this.state.tick,
      initSnapshot,
      tickDelta,
    });
  }

  // --- Read-Only Queries, Perceptions & Redacted Observer Views ---

  buildPerception(agentId: string): PerceptionPacket | null {
    return buildAgentPerception(this.createContext(), agentId);
  }

  getPublicAgentSummary(agentId: string): PublicAgentSummary | null {
    const agent = this.state.agents.get(agentId);
    if (!agent) return null;
    return toPublicAgentSummary(agent, this.state.tick, this.state.dt, false);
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
    if (this.persister) {
      return this.persister.queryChronicles(this.state.config.continentId, options);
    }
    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));
    return this.state.recentChronicles.slice(-limit).reverse();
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

  flushSafe(): boolean {
    if (!this.persister || !this.state.dirty.hasChanges()) {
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
