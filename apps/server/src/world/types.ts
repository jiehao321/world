import {
  DEFAULT_CONTINENT_ID,
  DEFAULT_TICK_MS,
  MARKET_PUBLIC_DELAY_SEC,
  OBSERVER_DELAY_SEC,
  WORLD_MAX_AGENTS,
  type ActionResult,
  type AgentAction,
  type AgentAppearance,
  type AgentMindState,
  type AgentPersonality,
  type AgentSkills,
  type AgentStatus,
  type BiomeType,
  type BrainMode,
  type CaravanEntity,
  type ChannelingActionState,
  type ChronicleEntry,
  type CitizenMomentPost,
  type CombatEffect,
  type ContractEntity,
  type CrimeRecord,
  type CurrencyConservationCounters,
  type ErrorCode,
  type InventorySlot,
  type ItemId,
  type LawEntity,
  type LootBagEntity,
  type MarketOrder,
  type MarketQuoteView,
  type MarketTradeRecord,
  type MemoryEntry,
  type PerceptionEvent,
  type PublicMarketTick,
  type RelationshipEntry,
  type ResourceNode,
  type SpeechBubble,
  type StandingOrders,
  type StructureEntity,
  type TerrainSummary,
  type ThoughtEntry,
  type TradeOfferEntity,
  type TribeEntity,
  type TribeInvite,
  type TribeRole,
  type UlidGenerator,
  type UrbanInstitutionSummary,
  type UrbanJobPosition,
  type UrbanLedgerEntry,
  type UrbanNewsArticle,
  type UrbanVenueInventoryItem,
  type WeatherType,
  type WhisperEntry,
  type WorldMetrics,
  type WorldTimeState,
} from '@world/shared';

export type IdGenerator = UlidGenerator;

export interface WorldConfig {
  seed: number;
  continentId: string;
  tickMs: number;
  timeScale: number;
  maxAgents: number;
  observerDelaySec: number;
  marketPublicDelaySec: number;
  persistIntervalSec: number;
  seedInitialCitizens: boolean;
  urbanMode: boolean;
}

export const DEFAULT_WORLD_CONFIG: WorldConfig = {
  seed: 20260401,
  continentId: DEFAULT_CONTINENT_ID,
  tickMs: DEFAULT_TICK_MS,
  timeScale: 1,
  maxAgents: WORLD_MAX_AGENTS,
  observerDelaySec: OBSERVER_DELAY_SEC,
  marketPublicDelaySec: MARKET_PUBLIC_DELAY_SEC,
  persistIntervalSec: 1,
  seedInitialCitizens: false,
  urbanMode: true,
};

/** Serializable Mulberry32 PRNG strictly for deterministic simulation (NEVER used for ULIDs). */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  getState(): number {
    return this.state >>> 0;
  }

  setState(nextState: number): void {
    this.state = nextState >>> 0;
  }

  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('SeededRng.pick called on empty array');
    }
    const idx = Math.floor(this.next() * items.length);
    return items[idx] as T;
  }
}

export interface EncryptedLlmConfig {
  baseUrl: string;
  encryptedApiKey: string;
  model: string;
}

export interface ServerResourceNode extends ResourceNode {
  regenSec: number;
}

export interface StructureExtraState {
  campfireBurnSec: number;
  farmGrowSec: number;
  lastTowerFireTick: number;
}

export interface GridPoint {
  gx: number;
  gz: number;
}

export interface ServerAgentRecord {
  id: string;
  name: string;
  normalizedName: string;
  brainMode: BrainMode;
  connected: boolean;
  agentTokenHash: string | null;
  ownerSecretHash: string;
  llmConfig: EncryptedLlmConfig | null;
  circuitBreakerActive: boolean;
  retiredAtTick: number | null;

  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  path: GridPoint[];
  facing: number;
  moveSpeed: number;

  status: AgentStatus;
  hp: number;
  maxHp: number;
  hunger: number;
  temperature: number;
  stamina: number;
  foodWarmthBonus: number;
  foodWarmthUntilTick: number;
  blizzardArmorWearSec: number;
  activeSurvivalSec: number;
  respawnAtTick: number;
  respawnGraceUntilTick: number;
  manualSleepRequested: boolean;
  autoWakeAtTick: number | null;
  wasAfkSleeping: boolean;
  sleepStructureId: string | null;
  lastManualActionTick: number;
  offlineSinceTick: number | null;

  inCombatUntilTick: number;
  aggressorUntilTick: number;
  lastAttackTick: number;
  lastEatTick: number;
  lastSpeakTick: number;
  lastTradeOfferTick: number;
  lastContractCreateTick: number;
  lastAttackedById: string | null;
  lastAttackedTick: number;
  lastThreatX: number | null;
  lastThreatZ: number | null;
  lastThreatTick: number;
  warmthRefugeBackoffUntilTick: Record<string, number>;
  deaths: number;
  kills: number;
  reputation: number;
  wantedKillRewardDays: Record<string, number>;
  dailyTradeRepPairs: Record<string, number>;
  dailySocialPairs: Record<string, number>;
  insideBuildingId: string | null;
  homeBuildingId: string | null;
  workBuildingId: string | null;
  institutionId: string | null;
  jobId: string | null;
  occupation: string;
  shiftWageSilver: number;
  lastShiftTick: number;
  shiftsCompleted: number;
  dailyPlan: string;

  skills: AgentSkills;
  inventory: InventorySlot[];
  equippedWeaponSlotId: string | null;
  equippedWeapon: ItemId | null;
  equippedArmorSlotId: string | null;
  equippedArmor: ItemId | null;
  equippedToolSlotId: string | null;
  equippedTool: ItemId | null;
  activeTask: ChannelingActionState | null;
  standingOrders: StandingOrders;
  currentAction: string;

  tribeId: string | null;
  tribeRole: TribeRole | null;
  appearance: AgentAppearance;
  personality: AgentPersonality;
  mind: AgentMindState;
  lastThought: string;
  recentThoughts: ThoughtEntry[];
  memories: MemoryEntry[];
  relationships: Map<string, RelationshipEntry>;
  whispers: WhisperEntry[];
  lastWhisperTick: number;
  eventInbox: PerceptionEvent[];
  shortTermSpeech: PerceptionEvent[];
  wakeHistory: number[];
  urgentWakeRequested: boolean;
  createdDay: number;
}

export interface TerrainMap {
  readonly summary: TerrainSummary;
  readonly spawnAnchor: { gx: number; gz: number; x: number; z: number };
  readonly fordKeys: ReadonlySet<string>;
  getBiome(gx: number, gz: number): BiomeType;
  getHeight(gx: number, gz: number): number;
  isFord(gx: number, gz: number): boolean;
  isWalkableTerrain(gx: number, gz: number): boolean;
}

export type DirtyBucketName =
  | 'agents'
  | 'agentMemories'
  | 'agentRelationships'
  | 'agentWhispers'
  | 'resources'
  | 'structures'
  | 'lootBags'
  | 'trades'
  | 'tribes'
  | 'tribeInvites'
  | 'laws'
  | 'crimes'
  | 'caravans'
  | 'marketOrders'
  | 'contracts'
  | 'institutions'
  | 'jobPositions'
  | 'venueInventories';

export interface DirtyBucket {
  upsert: Set<string>;
  remove: Set<string>;
}

export class DirtyTracker {
  meta = false;
  readonly buckets: Record<DirtyBucketName, DirtyBucket> = {
    agents: { upsert: new Set(), remove: new Set() },
    agentMemories: { upsert: new Set(), remove: new Set() },
    agentRelationships: { upsert: new Set(), remove: new Set() },
    agentWhispers: { upsert: new Set(), remove: new Set() },
    resources: { upsert: new Set(), remove: new Set() },
    structures: { upsert: new Set(), remove: new Set() },
    lootBags: { upsert: new Set(), remove: new Set() },
    trades: { upsert: new Set(), remove: new Set() },
    tribes: { upsert: new Set(), remove: new Set() },
    tribeInvites: { upsert: new Set(), remove: new Set() },
    laws: { upsert: new Set(), remove: new Set() },
    crimes: { upsert: new Set(), remove: new Set() },
    caravans: { upsert: new Set(), remove: new Set() },
    marketOrders: { upsert: new Set(), remove: new Set() },
    contracts: { upsert: new Set(), remove: new Set() },
    institutions: { upsert: new Set(), remove: new Set() },
    jobPositions: { upsert: new Set(), remove: new Set() },
    venueInventories: { upsert: new Set(), remove: new Set() },
  };
  readonly newChronicles: ChronicleEntry[] = [];
  readonly newMarketTrades: MarketTradeRecord[] = [];
  readonly newLedgerEntries: UrbanLedgerEntry[] = [];
  readonly newNewsArticles: UrbanNewsArticle[] = [];

  markMeta(): void {
    this.meta = true;
  }

  markUpsert(bucket: DirtyBucketName, id: string): void {
    this.buckets[bucket].remove.delete(id);
    this.buckets[bucket].upsert.add(id);
  }

  markDelete(bucket: DirtyBucketName, id: string): void {
    this.buckets[bucket].upsert.delete(id);
    this.buckets[bucket].remove.add(id);
  }

  addChronicle(entry: ChronicleEntry): void {
    this.newChronicles.push(entry);
  }

  addMarketTrade(entry: MarketTradeRecord): void {
    this.newMarketTrades.push(entry);
  }

  addLedgerEntry(entry: UrbanLedgerEntry): void {
    this.newLedgerEntries.push(entry);
  }

  addNewsArticle(entry: UrbanNewsArticle): void {
    this.newNewsArticles.push(entry);
  }

  hasChanges(): boolean {
    if (
      this.meta ||
      this.newChronicles.length > 0 ||
      this.newMarketTrades.length > 0 ||
      this.newLedgerEntries.length > 0 ||
      this.newNewsArticles.length > 0
    ) {
      return true;
    }
    for (const bucket of Object.values(this.buckets)) {
      if (bucket.upsert.size > 0 || bucket.remove.size > 0) {
        return true;
      }
    }
    return false;
  }

  clear(): void {
    this.meta = false;
    this.newChronicles.length = 0;
    this.newMarketTrades.length = 0;
    this.newLedgerEntries.length = 0;
    this.newNewsArticles.length = 0;
    for (const bucket of Object.values(this.buckets)) {
      bucket.upsert.clear();
      bucket.remove.clear();
    }
  }
}

export function createEmptyConservationCounters(): CurrencyConservationCounters {
  return {
    genesisIssued: 0,
    mintedCoins: 0,
    caravanBuybackPaid: 0,
    caravanSalesReceived: 0,
    genesisBurned: 0,
    rubbleBurned: 0,
    lootExpiredBurned: 0,
  };
}

export function createEmptyWorldMetrics(): WorldMetrics {
  return {
    silver: createEmptyConservationCounters(),
    gold: createEmptyConservationCounters(),
    activeAgents: 0,
    awakeAgents: 0,
    sleepingAgents: 0,
    soulAgents: 0,
    totalStructures: 0,
    activeContracts: 0,
    totalMarketVolumeSilver: 0,
    totalMarketVolumeGold: 0,
  };
}

export interface PersistedWorldMeta {
  continentId: string;
  tick: number;
  seed: number;
  weather: WeatherType;
  weatherUntilTick: number;
  rngState: number;
  eventSeq: number;
  nextCaravanTick: number;
  metrics: WorldMetrics;
  extra: {
    lastProcessedDay?: number;
    blizzardOccurredOnDay?: number;
    orderEscrow?: Record<string, InventorySlot[]>;
    marketClaims?: Record<string, InventorySlot[]>;
    contractEscrow?: Record<string, InventorySlot[]>;
    recentMoments?: CitizenMomentPost[];
  };
}

export interface LoadedWorldSnapshot {
  meta: PersistedWorldMeta;
  agents: ServerAgentRecord[];
  resources: ServerResourceNode[];
  structures: Array<{ entity: StructureEntity; extra: StructureExtraState }>;
  lootBags: LootBagEntity[];
  trades: TradeOfferEntity[];
  tribes: TribeEntity[];
  tribeInvites: TribeInvite[];
  laws: LawEntity[];
  crimes: CrimeRecord[];
  chronicles: ChronicleEntry[];
  caravans: CaravanEntity[];
  marketOrders: MarketOrder[];
  marketTrades: MarketTradeRecord[];
  contracts: ContractEntity[];
  institutions?: Array<Omit<UrbanInstitutionSummary, 'inventory'>>;
  jobPositions?: UrbanJobPosition[];
  venueInventories?: UrbanVenueInventoryItem[];
  ledgerEntries?: UrbanLedgerEntry[];
  newsArticles?: UrbanNewsArticle[];
}

export interface WorldPersister {
  loadWorld(continentId: string): LoadedWorldSnapshot | null;
  flushDirty(continentId: string, state: WorldRuntimeState, dirty: DirtyTracker): void;
  persistNewAgent(
    continentId: string,
    state: WorldRuntimeState,
    dirty: DirtyTracker,
    agent: ServerAgentRecord,
    chronicle: ChronicleEntry | null,
  ): void;
  queryChronicles(
    continentId: string,
    options?: { cursor?: string; limit?: number },
  ): ChronicleEntry[];
  querySemanticMemories?(
    continentId: string,
    agentId: string,
    queryText: string,
    limit?: number,
  ): Promise<MemoryEntry[]>;
  drain?(): Promise<void>;
  closeAsync?(): Promise<void>;
  close(): void;
}

export interface MonetaryAuditReport {
  silverActual: number;
  silverExpected: number;
  silverDiff: number;
  goldActual: number;
  goldExpected: number;
  goldDiff: number;
  ok: boolean;
}

export type WorldActionHandler = (
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  action: AgentAction,
) => ActionResult;

export interface WorldExtensionContext {
  readonly state: WorldRuntimeState;
  readonly worldTime: WorldTimeState;
  pushEvent(
    agent: ServerAgentRecord,
    event: Omit<PerceptionEvent, 'seq' | 'tick'>,
    options?: { urgent?: boolean; shortTermSpeech?: boolean },
  ): PerceptionEvent;
  addChronicle(entry: Omit<ChronicleEntry, 'id' | 'tick' | 'day'>): ChronicleEntry;
  adjustReputation(agent: ServerAgentRecord, delta: number): void;
  adjustRelationship(
    agent: ServerAgentRecord,
    targetId: string,
    targetName: string,
    delta: number,
    note: string,
  ): void;
  addMemory(agent: ServerAgentRecord, entry: Omit<MemoryEntry, 'id' | 'tick' | 'day'>): void;
  spawnLootBag(x: number, z: number, ownerName: string, items: InventorySlot[]): LootBagEntity;
  destroyStructure(structure: StructureEntity, attackerId: string | null): void;
  recordCrime(input: {
    kind: CrimeRecord['kind'];
    perpetrator: ServerAgentRecord;
    victim: ServerAgentRecord | null;
    structureId: string | null;
    x: number;
    z: number;
    includeVictimAsWitness?: boolean;
  }): CrimeRecord;
}

export interface WorldEngineExtensions {
  actionHandlers: Partial<Record<AgentAction['type'], WorldActionHandler>>;
  onTick: Array<(ctx: WorldExtensionContext) => void>;
  onNewDay: Array<(ctx: WorldExtensionContext, newDay: number) => void>;
  onStructureDestroyed: Array<
    (ctx: WorldExtensionContext, structure: StructureEntity, attackerId: string | null) => void
  >;
  onAgentDeleted: Array<(ctx: WorldExtensionContext, agent: ServerAgentRecord) => void>;
  marketQuoteProviders: Array<
    (ctx: WorldExtensionContext, marketStructureId: string) => MarketQuoteView[]
  >;
  collectBuildTax?: (
    ctx: WorldExtensionContext,
    agent: ServerAgentRecord,
    tribe: TribeEntity,
    amount: number,
  ) => { ok: true } | { ok: false; code: ErrorCode; message: string };
}

export interface WorldRuntimeState {
  readonly config: WorldConfig;
  readonly dt: number;
  readonly idGen: IdGenerator;
  readonly rng: SeededRng;
  readonly terrain: TerrainMap;
  readonly dirty: DirtyTracker;
  readonly extensions: WorldEngineExtensions;

  tick: number;
  weather: WeatherType;
  weatherUntilTick: number;
  nextCaravanTick: number;
  lastProcessedDay: number;
  blizzardOccurredOnDay: number;
  eventSeq: number;
  frameSeq: number;
  metrics: WorldMetrics;

  readonly agents: Map<string, ServerAgentRecord>;
  readonly tokenIndex: Map<string, string>;
  readonly resources: Map<string, ServerResourceNode>;
  readonly resourceByTile: Map<string, string>;
  readonly structures: Map<string, StructureEntity>;
  readonly structureByTile: Map<string, string>;
  readonly structureExtra: Map<string, StructureExtraState>;
  readonly lootBags: Map<string, LootBagEntity>;
  readonly trades: Map<string, TradeOfferEntity>;
  readonly tribes: Map<string, TribeEntity>;
  readonly tribeInvites: Map<string, TribeInvite>;
  readonly laws: Map<string, LawEntity>;
  readonly crimes: Map<string, CrimeRecord>;
  readonly caravans: Map<string, CaravanEntity>;
  readonly marketOrders: Map<string, MarketOrder>;
  readonly openMarketOrderIds: Set<string>;
  readonly orderEscrow: Map<string, InventorySlot[]>;
  readonly marketTrades: MarketTradeRecord[];
  readonly marketDayAggregates: Map<string, { value: number; volume: number; count: number }>;
  readonly marketClaims: Map<string, InventorySlot[]>;
  readonly contracts: Map<string, ContractEntity>;
  readonly contractEscrow: Map<string, InventorySlot[]>;
  readonly institutions: Map<string, Omit<UrbanInstitutionSummary, 'inventory'>>;
  readonly jobPositions: Map<string, UrbanJobPosition>;
  readonly venueInventories: Map<string, UrbanVenueInventoryItem>;
  readonly recentLedgerEntries: UrbanLedgerEntry[];
  readonly recentNewsArticles: UrbanNewsArticle[];
  readonly recentCitizenMoments: CitizenMomentPost[];

  readonly recentChronicles: ChronicleEntry[];
  readonly speeches: SpeechBubble[];
  readonly combatEffects: CombatEffect[];
  readonly tickNewChronicles: ChronicleEntry[];
  readonly publicMarketTicks: PublicMarketTick[];
}

export function tileKey(gx: number, gz: number): string {
  return `${gx},${gz}`;
}
