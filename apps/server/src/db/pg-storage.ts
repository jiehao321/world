import pg from 'pg';
import {
  DEFAULT_STANDING_ORDERS,
  createInitialSkills,
  normalizeNameForUniqueness,
  type AgentAppearance,
  type AgentMindState,
  type AgentPersonality,
  type AgentSkills,
  type AgentStatus,
  type BankState,
  type BiomeType,
  type BlueprintId,
  type BrainMode,
  type CaravanEntity,
  type ChannelingActionState,
  type ChronicleCategory,
  type ChronicleEntry,
  type ContractEntity,
  type CrimeKind,
  type CrimeRecord,
  type InventorySlot,
  type ItemId,
  type LawEntity,
  type LootBagEntity,
  type MarketOrder,
  type MarketTradeRecord,
  type MemoryEntry,
  type MemoryKind,
  type PerceptionEvent,
  type RelationshipEntry,
  type ResourceKind,
  type ShopListing,
  type StandingOrders,
  type StructureEntity,
  type ThoughtEntry,
  type TradeBundleItem,
  type TradeOfferEntity,
  type TribeEntity,
  type TribeInvite,
  type TribeMemberEntry,
  type TribeRole,
  type UrbanInstitutionCategory,
  type UrbanInstitutionSummary,
  type UrbanItemCode,
  type UrbanJobPosition,
  type UrbanLedgerEntry,
  type UrbanNewsArticle,
  type UrbanVenueInventoryItem,
  type WeatherType,
  type WhisperEntry,
  type WorldMetrics,
} from '@world/shared';
import {
  createEmptyWorldMetrics,
  type DirtyTracker,
  type EncryptedLlmConfig,
  type GridPoint,
  type LoadedWorldSnapshot,
  type PersistedWorldMeta,
  type ServerAgentRecord,
  type ServerResourceNode,
  type StructureExtraState,
  type WorldPersister,
  type WorldRuntimeState,
} from '../world/types.js';
import { createInitialMindState, enrichCitizenPersonality } from '../world/psychology.js';
import { PGVECTOR_DIM, encodeSemanticVector256, toPgVectorLiteral } from './vector-embed.js';

const { Pool } = pg;

interface PersistedAgentStateJson {
  path: GridPoint[];
  moveSpeed: number;
  foodWarmthBonus: number;
  foodWarmthUntilTick: number;
  blizzardArmorWearSec: number;
  wasAfkSleeping: boolean;
  autoWakeAtTick?: number | null;
  sleepStructureId: string | null;
  lastManualActionTick: number;
  offlineSinceTick: number | null;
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
  mind?: AgentMindState;
  equippedWeaponSlotId: string | null;
  equippedWeapon: ItemId | null;
  equippedArmorSlotId: string | null;
  equippedArmor: ItemId | null;
  equippedToolSlotId: string | null;
  equippedTool: ItemId | null;
  currentAction: string;
  lastThought: string;
  recentThoughts: ThoughtEntry[];
  lastWhisperTick: number;
  eventInbox: PerceptionEvent[];
  shortTermSpeech: PerceptionEvent[];
  wakeHistory: number[];
  urgentWakeRequested: boolean;
  circuitBreakerActive: boolean;
  createdDay: number;
}

interface AgentRowSnapshot {
  id: string;
  continentId: string;
  name: string;
  brainMode: BrainMode;
  connected: boolean;
  status: AgentStatus;
  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  facing: number;
  hp: number;
  maxHp: number;
  hunger: number;
  temperature: number;
  stamina: number;
  activeSurvivalSec: number;
  reputation: number;
  tribeId: string | null;
  tribeRole: TribeRole | null;
  inCombatUntilTick: number;
  aggressorUntilTick: number;
  respawnAtTick: number;
  respawnGraceUntilTick: number;
  manualSleepRequested: boolean;
  retiredAtTick: number | null;
  deaths: number;
  kills: number;
  agentTokenHash: string | null;
  ownerSecretHash: string;
  homeBuildingId: string | null;
  workBuildingId: string | null;
  insideBuildingId: string | null;
  institutionId: string | null;
  jobId: string | null;
  occupation: string;
  shiftWageSilver: number;
  shiftsCompleted: number;
  dailyPlan: string;
  appearance: AgentAppearance;
  personality: AgentPersonality;
  skills: AgentSkills;
  inventory: InventorySlot[];
  standingOrders: StandingOrders;
  activeTask: ChannelingActionState | null;
  llmConfig: EncryptedLlmConfig | null;
  stateJson: PersistedAgentStateJson;
}

interface DirtyFlushPayload {
  continentId: string;
  meta: {
    tick: number;
    seed: number;
    weather: WeatherType;
    weatherUntilTick: number;
    rngState: number;
    eventSeq: number;
    nextCaravanTick: number;
    metrics: WorldMetrics;
    extra: PersistedWorldMeta['extra'];
  } | null;
  agentsRemove: string[];
  agentsUpsert: AgentRowSnapshot[];
  memoriesRemoveAgents: string[];
  memoriesUpsert: Array<{ agentId: string; memories: MemoryEntry[] }>;
  relsRemoveAgents: string[];
  relsUpsert: Array<{ agentId: string; rels: RelationshipEntry[] }>;
  whispersRemoveAgents: string[];
  whispersUpsert: Array<{ agentId: string; whispers: WhisperEntry[] }>;
  resourcesRemove: string[];
  resourcesUpsert: ServerResourceNode[];
  structuresRemove: string[];
  structuresUpsert: Array<{ entity: StructureEntity; extra: StructureExtraState }>;
  lootBagsRemove: string[];
  lootBagsUpsert: LootBagEntity[];
  tradesRemove: string[];
  tradesUpsert: TradeOfferEntity[];
  tribesRemove: string[];
  tribesUpsert: TribeEntity[];
  tribeInvitesRemove: string[];
  tribeInvitesUpsert: TribeInvite[];
  lawsRemove: string[];
  lawsUpsert: LawEntity[];
  crimesRemove: string[];
  crimesUpsert: CrimeRecord[];
  chroniclesInsert: ChronicleEntry[];
  caravansRemove: string[];
  caravansUpsert: CaravanEntity[];
  marketOrdersRemove: string[];
  marketOrdersUpsert: MarketOrder[];
  marketTradesInsert: MarketTradeRecord[];
  contractsRemove: string[];
  contractsUpsert: ContractEntity[];
  institutionsRemove: string[];
  institutionsUpsert: Array<Omit<UrbanInstitutionSummary, 'inventory'>>;
  jobPositionsRemove: string[];
  jobPositionsUpsert: UrbanJobPosition[];
  venueInventoriesRemove: Array<{ institutionId: string; item: string }>;
  venueInventoriesUpsert: UrbanVenueInventoryItem[];
  ledgerEntriesInsert: UrbanLedgerEntry[];
  newsArticlesInsert: UrbanNewsArticle[];
}

function asNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asNullableNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return asNum(v);
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asNullableStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asJsonObj<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

function snapshotAgentRow(continentId: string, agent: ServerAgentRecord): AgentRowSnapshot {
  const stateJson: PersistedAgentStateJson = {
    path: [...agent.path],
    moveSpeed: agent.moveSpeed,
    foodWarmthBonus: agent.foodWarmthBonus,
    foodWarmthUntilTick: agent.foodWarmthUntilTick,
    blizzardArmorWearSec: agent.blizzardArmorWearSec,
    wasAfkSleeping: agent.wasAfkSleeping,
    autoWakeAtTick: agent.autoWakeAtTick,
    sleepStructureId: agent.sleepStructureId,
    lastManualActionTick: agent.lastManualActionTick,
    offlineSinceTick: agent.offlineSinceTick,
    lastAttackTick: agent.lastAttackTick,
    lastEatTick: agent.lastEatTick,
    lastSpeakTick: agent.lastSpeakTick,
    lastTradeOfferTick: agent.lastTradeOfferTick,
    lastContractCreateTick: agent.lastContractCreateTick,
    lastAttackedById: agent.lastAttackedById,
    lastAttackedTick: agent.lastAttackedTick,
    lastThreatX: agent.lastThreatX,
    lastThreatZ: agent.lastThreatZ,
    lastThreatTick: agent.lastThreatTick,
    wantedKillRewardDays: { ...agent.wantedKillRewardDays },
    dailyTradeRepPairs: { ...agent.dailyTradeRepPairs },
    dailySocialPairs: { ...agent.dailySocialPairs },
    insideBuildingId: agent.insideBuildingId,
    homeBuildingId: agent.homeBuildingId,
    workBuildingId: agent.workBuildingId,
    institutionId: agent.institutionId,
    jobId: agent.jobId,
    occupation: agent.occupation,
    shiftWageSilver: agent.shiftWageSilver,
    lastShiftTick: agent.lastShiftTick,
    shiftsCompleted: agent.shiftsCompleted,
    dailyPlan: agent.dailyPlan,
    mind: { ...agent.mind },
    equippedWeaponSlotId: agent.equippedWeaponSlotId,
    equippedWeapon: agent.equippedWeapon,
    equippedArmorSlotId: agent.equippedArmorSlotId,
    equippedArmor: agent.equippedArmor,
    equippedToolSlotId: agent.equippedToolSlotId,
    equippedTool: agent.equippedTool,
    currentAction: agent.currentAction,
    lastThought: agent.lastThought,
    recentThoughts: [...agent.recentThoughts],
    lastWhisperTick: agent.lastWhisperTick,
    eventInbox: [...agent.eventInbox],
    shortTermSpeech: [...agent.shortTermSpeech],
    wakeHistory: [...agent.wakeHistory],
    urgentWakeRequested: agent.urgentWakeRequested,
    circuitBreakerActive: agent.circuitBreakerActive,
    createdDay: agent.createdDay,
  };

  return {
    id: agent.id,
    continentId,
    name: agent.name,
    brainMode: agent.brainMode,
    connected: agent.connected,
    status: agent.status,
    x: agent.x,
    z: agent.z,
    targetX: agent.targetX,
    targetZ: agent.targetZ,
    facing: agent.facing,
    hp: agent.hp,
    maxHp: agent.maxHp,
    hunger: agent.hunger,
    temperature: agent.temperature,
    stamina: agent.stamina,
    activeSurvivalSec: agent.activeSurvivalSec,
    reputation: agent.reputation,
    tribeId: agent.tribeId,
    tribeRole: agent.tribeRole,
    inCombatUntilTick: agent.inCombatUntilTick,
    aggressorUntilTick: agent.aggressorUntilTick,
    respawnAtTick: agent.respawnAtTick,
    respawnGraceUntilTick: agent.respawnGraceUntilTick,
    manualSleepRequested: agent.manualSleepRequested,
    retiredAtTick: agent.retiredAtTick,
    deaths: agent.deaths,
    kills: agent.kills,
    agentTokenHash: agent.agentTokenHash,
    ownerSecretHash: agent.ownerSecretHash,
    homeBuildingId: agent.homeBuildingId,
    workBuildingId: agent.workBuildingId,
    insideBuildingId: agent.insideBuildingId,
    institutionId: agent.institutionId,
    jobId: agent.jobId,
    occupation: agent.occupation,
    shiftWageSilver: agent.shiftWageSilver,
    shiftsCompleted: agent.shiftsCompleted,
    dailyPlan: agent.dailyPlan,
    appearance: { ...agent.appearance },
    personality: {
      ...agent.personality,
      traits: [...agent.personality.traits],
      habits: [...agent.personality.habits],
    },
    skills: structuredClone(agent.skills),
    inventory: structuredClone(agent.inventory),
    standingOrders: { ...agent.standingOrders },
    activeTask: agent.activeTask ? { ...agent.activeTask } : null,
    llmConfig: agent.llmConfig ? { ...agent.llmConfig } : null,
    stateJson,
  };
}

/**
 * Production asynchronous PostgreSQL 16 + `pgvector` storage engine.
 *
 * - Never blocks the 10Hz main simulation loop (`flushDirty` snapshots dirty DTOs in <0.2ms and
 *   commits asynchronously on a serialized transactional promise queue over `pg.Pool`).
 * - Stores normalized urban society & economy tables (`institutions`, `job_positions`,
 *   `venue_inventories`, `ledger_entries`, `news_articles`) with strict `CHECK (>= 0)` invariants.
 * - Indexes `agent_memories.embedding vector(256)` with `HNSW (vector_cosine_ops)` for semantic recall.
 */
export class PostgresWorldStorage implements WorldPersister {
  readonly pool: pg.Pool;
  private preloadedSnapshot: LoadedWorldSnapshot | null = null;
  private readonly chronicleCache = new Map<string, ChronicleEntry[]>();
  private readonly memoryVectorSavedIds = new Set<string>();
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;
  private onFlushHook: ((payload: DirtyFlushPayload) => void) | null = null;

  private constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  static async create(
    databaseUrl: string,
    continentId: string,
    options?: { onFlushHook?: (payload: DirtyFlushPayload) => void },
  ): Promise<PostgresWorldStorage> {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: 16,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
    });
    const instance = new PostgresWorldStorage(pool);
    if (options?.onFlushHook) {
      instance.onFlushHook = options.onFlushHook;
    }
    await instance.migrate();
    instance.preloadedSnapshot = await instance.loadWorldAsync(continentId);
    return instance;
  }

  setFlushHook(hook: ((payload: DirtyFlushPayload) => void) | null): void {
    this.onFlushHook = hook;
  }

  private async migrate(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE EXTENSION IF NOT EXISTS vector;');
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          continent_id TEXT NOT NULL DEFAULT 'system',
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          description TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS world_meta (
          continent_id TEXT PRIMARY KEY,
          tick BIGINT NOT NULL,
          seed BIGINT NOT NULL,
          weather TEXT NOT NULL,
          weather_until_tick BIGINT NOT NULL,
          rng_state BIGINT NOT NULL,
          event_seq BIGINT NOT NULL,
          next_caravan_tick BIGINT NOT NULL DEFAULT 0,
          metrics_json JSONB NOT NULL,
          extra_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS agents (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          brain_mode TEXT NOT NULL,
          connected BOOLEAN NOT NULL DEFAULT false,
          status TEXT NOT NULL,
          x DOUBLE PRECISION NOT NULL,
          z DOUBLE PRECISION NOT NULL,
          target_x DOUBLE PRECISION NOT NULL,
          target_z DOUBLE PRECISION NOT NULL,
          facing DOUBLE PRECISION NOT NULL,
          hp DOUBLE PRECISION NOT NULL,
          max_hp DOUBLE PRECISION NOT NULL,
          hunger DOUBLE PRECISION NOT NULL,
          temperature DOUBLE PRECISION NOT NULL,
          stamina DOUBLE PRECISION NOT NULL,
          active_survival_sec DOUBLE PRECISION NOT NULL,
          reputation INTEGER NOT NULL,
          tribe_id TEXT,
          tribe_role TEXT,
          in_combat_until_tick BIGINT NOT NULL,
          aggressor_until_tick BIGINT NOT NULL,
          respawn_at_tick BIGINT NOT NULL,
          respawn_grace_until_tick BIGINT NOT NULL,
          manual_sleep_requested BOOLEAN NOT NULL DEFAULT false,
          retired_at_tick BIGINT,
          deaths INTEGER NOT NULL DEFAULT 0,
          kills INTEGER NOT NULL DEFAULT 0,
          agent_token_hash TEXT,
          owner_secret_hash TEXT NOT NULL,
          home_building_id TEXT,
          work_building_id TEXT,
          inside_building_id TEXT,
          institution_id TEXT,
          job_id TEXT,
          occupation TEXT NOT NULL DEFAULT '',
          shift_wage_silver INTEGER NOT NULL DEFAULT 0,
          shifts_completed INTEGER NOT NULL DEFAULT 0,
          daily_plan TEXT NOT NULL DEFAULT '',
          appearance_json JSONB NOT NULL,
          personality_json JSONB NOT NULL,
          skills_json JSONB NOT NULL,
          inventory_json JSONB NOT NULL,
          standing_orders_json JSONB NOT NULL,
          active_task_json JSONB,
          llm_config_json JSONB,
          state_json JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_pg_agents_continent ON agents(continent_id);

        CREATE TABLE IF NOT EXISTS agent_memories (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          tick BIGINT NOT NULL,
          day INTEGER NOT NULL,
          kind TEXT NOT NULL,
          importance INTEGER NOT NULL,
          summary TEXT NOT NULL,
          related_agent_id TEXT,
          embedding vector(${PGVECTOR_DIM}),
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_pg_agent_memories_rank
          ON agent_memories(continent_id, agent_id, importance DESC, tick DESC);
        CREATE INDEX IF NOT EXISTS idx_pg_agent_memories_hnsw
          ON agent_memories USING hnsw (embedding vector_cosine_ops);

        CREATE TABLE IF NOT EXISTS agent_relationships (
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          target_agent_id TEXT NOT NULL,
          target_name TEXT NOT NULL,
          affinity INTEGER NOT NULL,
          note TEXT NOT NULL,
          updated_tick BIGINT NOT NULL,
          PRIMARY KEY (continent_id, agent_id, target_agent_id)
        );

        CREATE TABLE IF NOT EXISTS agent_whispers (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at_tick BIGINT NOT NULL,
          delivered BOOLEAN NOT NULL DEFAULT false,
          reaction TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_pg_agent_whispers_agent
          ON agent_whispers(continent_id, agent_id, created_at_tick);

        CREATE TABLE IF NOT EXISTS resources (
          id TEXT NOT NULL,
          continent_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          gx INTEGER NOT NULL,
          gz INTEGER NOT NULL,
          x DOUBLE PRECISION NOT NULL,
          z DOUBLE PRECISION NOT NULL,
          amount INTEGER NOT NULL,
          max_amount INTEGER NOT NULL,
          biome TEXT NOT NULL,
          regen_sec DOUBLE PRECISION NOT NULL DEFAULT 0,
          PRIMARY KEY (continent_id, id)
        );

        CREATE TABLE IF NOT EXISTS structures (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          blueprint TEXT NOT NULL,
          gx INTEGER NOT NULL,
          gz INTEGER NOT NULL,
          x DOUBLE PRECISION NOT NULL,
          z DOUBLE PRECISION NOT NULL,
          hp DOUBLE PRECISION NOT NULL,
          max_hp DOUBLE PRECISION NOT NULL,
          owner_id TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          tribe_id TEXT,
          locked BOOLEAN NOT NULL DEFAULT false,
          gate_open BOOLEAN NOT NULL DEFAULT false,
          lit BOOLEAN NOT NULL DEFAULT false,
          fuel INTEGER NOT NULL DEFAULT 0,
          inventory_json JSONB NOT NULL,
          shop_listings_json JSONB,
          bank_state_json JSONB,
          linked_market_id TEXT,
          lien_contract_id TEXT,
          law_id TEXT,
          created_day INTEGER NOT NULL,
          last_decay_day INTEGER NOT NULL,
          extra_json JSONB NOT NULL DEFAULT '{}'::jsonb
        );
        CREATE INDEX IF NOT EXISTS idx_pg_structures_continent ON structures(continent_id);

        CREATE TABLE IF NOT EXISTS loot_bags (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          x DOUBLE PRECISION NOT NULL,
          z DOUBLE PRECISION NOT NULL,
          owner_name TEXT NOT NULL,
          items_json JSONB NOT NULL,
          expires_at_tick BIGINT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS trades (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          from_agent_id TEXT NOT NULL,
          from_agent_name TEXT NOT NULL,
          to_agent_id TEXT NOT NULL,
          give_json JSONB NOT NULL,
          want_json JSONB NOT NULL,
          created_tick BIGINT NOT NULL,
          expires_at_tick BIGINT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tribes (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          motto TEXT NOT NULL,
          color TEXT NOT NULL,
          leader_id TEXT NOT NULL,
          members_json JSONB NOT NULL,
          trade_tax_bps INTEGER NOT NULL,
          build_tax_silver INTEGER NOT NULL,
          created_day INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tribe_invites (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tribe_id TEXT NOT NULL,
          tribe_name TEXT NOT NULL,
          inviter_id TEXT NOT NULL,
          inviter_name TEXT NOT NULL,
          invitee_id TEXT NOT NULL,
          created_tick BIGINT NOT NULL,
          expires_at_tick BIGINT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS laws (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          structure_id TEXT NOT NULL,
          tribe_id TEXT,
          author_id TEXT NOT NULL,
          author_name TEXT NOT NULL,
          title TEXT NOT NULL,
          text TEXT NOT NULL,
          gx INTEGER NOT NULL,
          gz INTEGER NOT NULL,
          created_day INTEGER NOT NULL,
          updated_day INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS crimes (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          perpetrator_id TEXT NOT NULL,
          perpetrator_name TEXT NOT NULL,
          victim_id TEXT,
          victim_name TEXT,
          structure_id TEXT,
          witness_ids_json JSONB NOT NULL,
          reported_by_ids_json JSONB NOT NULL,
          resolved BOOLEAN NOT NULL DEFAULT false,
          x DOUBLE PRECISION NOT NULL,
          z DOUBLE PRECISION NOT NULL,
          tick BIGINT NOT NULL,
          day INTEGER NOT NULL,
          expires_at_day INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chronicles (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tick BIGINT NOT NULL,
          day INTEGER NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT NOT NULL,
          actor_ids_json JSONB NOT NULL,
          x DOUBLE PRECISION,
          z DOUBLE PRECISION,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_pg_chronicles_order
          ON chronicles(continent_id, tick DESC, id DESC);

        CREATE TABLE IF NOT EXISTS caravans (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          data_json JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS market_orders (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          market_structure_id TEXT NOT NULL,
          status TEXT NOT NULL,
          data_json JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS market_trades (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          market_structure_id TEXT NOT NULL,
          tick BIGINT NOT NULL,
          data_json JSONB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pg_market_trades_order
          ON market_trades(continent_id, tick ASC, id ASC);

        CREATE TABLE IF NOT EXISTS contracts (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          status TEXT NOT NULL,
          data_json JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS institutions (
          id TEXT NOT NULL,
          continent_id TEXT NOT NULL,
          building_id TEXT NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          treasury_silver BIGINT NOT NULL CHECK (treasury_silver >= 0),
          tax_rate_bps INTEGER NOT NULL DEFAULT 800,
          daily_subsidy_silver INTEGER NOT NULL DEFAULT 0,
          owner_agent_id TEXT,
          total_revenue_silver BIGINT NOT NULL DEFAULT 0,
          total_wages_paid_silver BIGINT NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (continent_id, id)
        );

        CREATE TABLE IF NOT EXISTS job_positions (
          id TEXT NOT NULL,
          continent_id TEXT NOT NULL,
          institution_id TEXT NOT NULL,
          building_id TEXT NOT NULL,
          institution_name TEXT NOT NULL,
          role_title TEXT NOT NULL,
          shift_wage_silver INTEGER NOT NULL CHECK (shift_wage_silver >= 0),
          shift_duration_ticks INTEGER NOT NULL DEFAULT 60,
          output_item TEXT,
          output_qty INTEGER NOT NULL DEFAULT 0,
          max_headcount INTEGER NOT NULL DEFAULT 2,
          active_agent_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          PRIMARY KEY (continent_id, id),
          FOREIGN KEY (continent_id, institution_id)
            REFERENCES institutions(continent_id, id)
            ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS venue_inventories (
          continent_id TEXT NOT NULL,
          institution_id TEXT NOT NULL,
          building_id TEXT NOT NULL,
          item TEXT NOT NULL,
          label TEXT NOT NULL,
          stock_qty INTEGER NOT NULL CHECK (stock_qty >= 0),
          max_stock_qty INTEGER NOT NULL DEFAULT 50,
          unit_price_silver INTEGER NOT NULL CHECK (unit_price_silver >= 1),
          hunger_restore DOUBLE PRECISION NOT NULL DEFAULT 0,
          hp_restore DOUBLE PRECISION NOT NULL DEFAULT 0,
          stamina_restore DOUBLE PRECISION NOT NULL DEFAULT 0,
          PRIMARY KEY (continent_id, institution_id, item),
          FOREIGN KEY (continent_id, institution_id)
            REFERENCES institutions(continent_id, id)
            ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ledger_entries (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tick BIGINT NOT NULL,
          day INTEGER NOT NULL,
          debit_account TEXT NOT NULL,
          credit_account TEXT NOT NULL,
          amount_silver BIGINT NOT NULL CHECK (amount_silver >= 0),
          tax_silver BIGINT NOT NULL DEFAULT 0,
          entry_type TEXT NOT NULL,
          memo TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_pg_ledger_entries_order
          ON ledger_entries(continent_id, tick DESC, id DESC);

        CREATE TABLE IF NOT EXISTS news_articles (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tick BIGINT NOT NULL,
          day INTEGER NOT NULL,
          author_agent_id TEXT NOT NULL,
          author_name TEXT NOT NULL,
          headline TEXT NOT NULL,
          body TEXT NOT NULL,
          category TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_pg_news_articles_order
          ON news_articles(continent_id, tick DESC, id DESC);
      `);

      await client.query(
        `INSERT INTO schema_migrations (version, continent_id, description)
         VALUES (2, 'system', 'v0.13.0 PostgreSQL 16 + pgvector HNSW + Urban Double-Entry Society Schema')
         ON CONFLICT (version) DO NOTHING`,
      );
      await client.query('COMMIT');
    } catch (err: unknown) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  loadWorld(continentId: string): LoadedWorldSnapshot | null {
    if (this.preloadedSnapshot && this.preloadedSnapshot.meta.continentId === continentId) {
      return this.preloadedSnapshot;
    }
    return null;
  }

  async loadWorldAsync(continentId: string): Promise<LoadedWorldSnapshot | null> {
    const metaRes = await this.pool.query('SELECT * FROM world_meta WHERE continent_id = $1', [
      continentId,
    ]);
    if (metaRes.rowCount === 0) {
      this.chronicleCache.set(continentId, []);
      return null;
    }
    const metaRow = metaRes.rows[0] as Record<string, unknown>;
    const meta: PersistedWorldMeta = {
      continentId: asStr(metaRow.continent_id, continentId),
      tick: asNum(metaRow.tick, 0),
      seed: asNum(metaRow.seed, 20261205),
      weather: asStr(metaRow.weather, 'clear') as WeatherType,
      weatherUntilTick: asNum(metaRow.weather_until_tick, 1400),
      rngState: asNum(metaRow.rng_state, 0),
      eventSeq: asNum(metaRow.event_seq, 0),
      nextCaravanTick: asNum(metaRow.next_caravan_tick, 0),
      metrics: asJsonObj<WorldMetrics>(metaRow.metrics_json, createEmptyWorldMetrics()),
      extra: asJsonObj<PersistedWorldMeta['extra']>(metaRow.extra_json, {}),
    };

    const [
      memRes,
      relRes,
      whisperRes,
      agentRes,
      resourceRes,
      structureRes,
      lootRes,
      tradeRes,
      tribeRes,
      inviteRes,
      lawRes,
      crimeRes,
      chronicleRes,
      caravanRes,
      orderRes,
      mtradeRes,
      contractRes,
      instRes,
      jobRes,
      invRes,
      ledgerRes,
      newsRes,
    ] = await Promise.all([
      this.pool.query(
        'SELECT id, agent_id, tick, day, kind, importance, summary, related_agent_id, (embedding IS NOT NULL) AS has_emb FROM agent_memories WHERE continent_id = $1 ORDER BY importance DESC, tick DESC',
        [continentId],
      ),
      this.pool.query('SELECT * FROM agent_relationships WHERE continent_id = $1', [continentId]),
      this.pool.query(
        'SELECT * FROM agent_whispers WHERE continent_id = $1 ORDER BY created_at_tick ASC',
        [continentId],
      ),
      this.pool.query('SELECT * FROM agents WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM resources WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM structures WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM loot_bags WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM trades WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM tribes WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM tribe_invites WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM laws WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM crimes WHERE continent_id = $1', [continentId]),
      this.pool.query(
        'SELECT * FROM chronicles WHERE continent_id = $1 ORDER BY tick DESC, id DESC LIMIT 500',
        [continentId],
      ),
      this.pool.query('SELECT data_json FROM caravans WHERE continent_id = $1', [continentId]),
      this.pool.query(
        `SELECT data_json FROM market_orders
         WHERE continent_id = $1
           AND (status = 'open' OR id IN (
             SELECT id FROM market_orders WHERE continent_id = $1 ORDER BY id DESC LIMIT 500
           ))`,
        [continentId],
      ),
      this.pool.query(
        `SELECT data_json FROM (
           SELECT tick, id, data_json FROM market_trades
           WHERE continent_id = $1
           ORDER BY tick DESC, id DESC
           LIMIT 1000
         ) sub ORDER BY tick ASC, id ASC`,
        [continentId],
      ),
      this.pool.query('SELECT data_json FROM contracts WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM institutions WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM job_positions WHERE continent_id = $1', [continentId]),
      this.pool.query('SELECT * FROM venue_inventories WHERE continent_id = $1', [continentId]),
      this.pool.query(
        'SELECT * FROM ledger_entries WHERE continent_id = $1 ORDER BY tick DESC, id DESC LIMIT 120',
        [continentId],
      ),
      this.pool.query(
        'SELECT * FROM news_articles WHERE continent_id = $1 ORDER BY tick DESC, id DESC LIMIT 40',
        [continentId],
      ),
    ]);

    const memoriesByAgent = new Map<string, MemoryEntry[]>();
    for (const row of memRes.rows as Array<Record<string, unknown>>) {
      const id = asStr(row.id);
      if (row.has_emb === true) {
        this.memoryVectorSavedIds.add(id);
      }
      const agentId = asStr(row.agent_id);
      const list = memoriesByAgent.get(agentId) ?? [];
      const related = asNullableStr(row.related_agent_id);
      list.push({
        id,
        tick: asNum(row.tick),
        day: asNum(row.day, 1),
        kind: asStr(row.kind, 'observation') as MemoryKind,
        importance: asNum(row.importance, 1),
        summary: asStr(row.summary),
        ...(related !== null ? { relatedAgentId: related } : {}),
      });
      memoriesByAgent.set(agentId, list);
    }

    const relsByAgent = new Map<string, Map<string, RelationshipEntry>>();
    for (const row of relRes.rows as Array<Record<string, unknown>>) {
      const agentId = asStr(row.agent_id);
      const map = relsByAgent.get(agentId) ?? new Map<string, RelationshipEntry>();
      const targetId = asStr(row.target_agent_id);
      map.set(targetId, {
        targetAgentId: targetId,
        targetName: asStr(row.target_name),
        affinity: asNum(row.affinity),
        note: asStr(row.note),
        updatedTick: asNum(row.updated_tick),
      });
      relsByAgent.set(agentId, map);
    }

    const whispersByAgent = new Map<string, WhisperEntry[]>();
    for (const row of whisperRes.rows as Array<Record<string, unknown>>) {
      const agentId = asStr(row.agent_id);
      const list = whispersByAgent.get(agentId) ?? [];
      const reaction = asNullableStr(row.reaction);
      list.push({
        id: asStr(row.id),
        text: asStr(row.text),
        createdAtTick: asNum(row.created_at_tick),
        delivered: Boolean(row.delivered),
        ...(reaction !== null ? { reaction } : {}),
      });
      whispersByAgent.set(agentId, list);
    }

    const agents: ServerAgentRecord[] = (agentRes.rows as Array<Record<string, unknown>>).map(
      (row) => {
        const id = asStr(row.id);
        const name = asStr(row.name);
        const st = asJsonObj<Partial<PersistedAgentStateJson>>(row.state_json, {});
        return {
          id,
          name,
          normalizedName: normalizeNameForUniqueness(name),
          brainMode: asStr(row.brain_mode, 'hosted_heuristic') as BrainMode,
          connected: Boolean(row.connected),
          agentTokenHash: asNullableStr(row.agent_token_hash),
          ownerSecretHash: asStr(row.owner_secret_hash),
          llmConfig: asJsonObj<EncryptedLlmConfig | null>(row.llm_config_json, null),
          circuitBreakerActive: st.circuitBreakerActive ?? false,
          retiredAtTick: asNullableNum(row.retired_at_tick),

          x: asNum(row.x),
          z: asNum(row.z),
          targetX: asNum(row.target_x),
          targetZ: asNum(row.target_z),
          path: st.path ?? [],
          facing: asNum(row.facing),
          moveSpeed: st.moveSpeed ?? 2.8,

          status: asStr(row.status, 'awake') as AgentStatus,
          hp: asNum(row.hp, 100),
          maxHp: asNum(row.max_hp, 100),
          hunger: asNum(row.hunger, 100),
          temperature: asNum(row.temperature, 37),
          stamina: asNum(row.stamina, 100),
          foodWarmthBonus: st.foodWarmthBonus ?? 0,
          foodWarmthUntilTick: st.foodWarmthUntilTick ?? 0,
          blizzardArmorWearSec: st.blizzardArmorWearSec ?? 0,
          activeSurvivalSec: asNum(row.active_survival_sec, 0),
          respawnAtTick: asNum(row.respawn_at_tick, 0),
          respawnGraceUntilTick: asNum(row.respawn_grace_until_tick, 0),
          manualSleepRequested: Boolean(row.manual_sleep_requested),
          autoWakeAtTick: st.autoWakeAtTick ?? null,
          wasAfkSleeping: st.wasAfkSleeping ?? false,
          sleepStructureId: st.sleepStructureId ?? null,
          lastManualActionTick: st.lastManualActionTick ?? 0,
          offlineSinceTick: st.offlineSinceTick ?? null,

          inCombatUntilTick: asNum(row.in_combat_until_tick, 0),
          aggressorUntilTick: asNum(row.aggressor_until_tick, 0),
          lastAttackTick: st.lastAttackTick ?? -1000,
          lastEatTick: st.lastEatTick ?? -1000,
          lastSpeakTick: st.lastSpeakTick ?? -1000,
          lastTradeOfferTick: st.lastTradeOfferTick ?? -1000,
          lastContractCreateTick: st.lastContractCreateTick ?? -1000,
          lastAttackedById: st.lastAttackedById ?? null,
          lastAttackedTick: st.lastAttackedTick ?? -1000,
          lastThreatX: st.lastThreatX ?? null,
          lastThreatZ: st.lastThreatZ ?? null,
          lastThreatTick: st.lastThreatTick ?? -1000,
          warmthRefugeBackoffUntilTick: {},
          deaths: asNum(row.deaths, 0),
          kills: asNum(row.kills, 0),
          reputation: asNum(row.reputation, 0),
          wantedKillRewardDays: st.wantedKillRewardDays ?? {},
          dailyTradeRepPairs: st.dailyTradeRepPairs ?? {},
          dailySocialPairs: st.dailySocialPairs ?? {},
          insideBuildingId: asNullableStr(row.inside_building_id) ?? st.insideBuildingId ?? null,
          homeBuildingId: asNullableStr(row.home_building_id) ?? st.homeBuildingId ?? null,
          workBuildingId: asNullableStr(row.work_building_id) ?? st.workBuildingId ?? null,
          institutionId: asNullableStr(row.institution_id) ?? st.institutionId ?? null,
          jobId: asNullableStr(row.job_id) ?? st.jobId ?? null,
          occupation: asStr(row.occupation) || st.occupation || '',
          shiftWageSilver: asNum(row.shift_wage_silver, st.shiftWageSilver ?? 0),
          lastShiftTick: st.lastShiftTick ?? -10000,
          shiftsCompleted: asNum(row.shifts_completed, st.shiftsCompleted ?? 0),
          dailyPlan: asStr(row.daily_plan) || st.dailyPlan || '',

          skills: asJsonObj<AgentSkills>(row.skills_json, createInitialSkills()),
          inventory: asJsonObj<InventorySlot[]>(row.inventory_json, []),
          equippedWeaponSlotId: st.equippedWeaponSlotId ?? null,
          equippedWeapon: st.equippedWeapon ?? null,
          equippedArmorSlotId: st.equippedArmorSlotId ?? null,
          equippedArmor: st.equippedArmor ?? null,
          equippedToolSlotId: st.equippedToolSlotId ?? null,
          equippedTool: st.equippedTool ?? null,
          activeTask: asJsonObj<ChannelingActionState | null>(row.active_task_json, null),
          standingOrders: asJsonObj<StandingOrders>(row.standing_orders_json, {
            ...DEFAULT_STANDING_ORDERS,
          }),
          currentAction: st.currentAction ?? '',

          tribeId: asNullableStr(row.tribe_id),
          tribeRole: asNullableStr(row.tribe_role) as TribeRole | null,
          appearance: asJsonObj<AgentAppearance>(row.appearance_json, {
            skinColor: '#e8c39e',
            hairColor: '#3b2f2f',
            outfitColor: '#4b6b8a',
            cloakColor: '#8c3b2b',
            accentStyle: 'scarf',
          }),
          personality: enrichCitizenPersonality(
            id,
            name,
            asJsonObj<AgentPersonality>(row.personality_json, {
              archetype: '星城居民',
              temperament: '沉着务实',
              traits: ['务实'],
              habits: ['关注街区动态'],
              backstory: '星城居民',
              rebelliousness: 0.35,
              thinkIntervalSec: 15,
            }),
          ),
          mind: st.mind ?? createInitialMindState(),
          lastThought: st.lastThought ?? '',
          recentThoughts: st.recentThoughts ?? [],
          memories: memoriesByAgent.get(id) ?? [],
          relationships: relsByAgent.get(id) ?? new Map(),
          whispers: whispersByAgent.get(id) ?? [],
          lastWhisperTick: st.lastWhisperTick ?? -10000,
          eventInbox: st.eventInbox ?? [],
          shortTermSpeech: st.shortTermSpeech ?? [],
          wakeHistory: st.wakeHistory ?? [],
          urgentWakeRequested: st.urgentWakeRequested ?? false,
          createdDay: st.createdDay ?? 1,
        };
      },
    );

    const resources: ServerResourceNode[] = (
      resourceRes.rows as Array<Record<string, unknown>>
    ).map((row) => ({
      id: asStr(row.id),
      kind: asStr(row.kind) as ResourceKind,
      gx: asNum(row.gx),
      gz: asNum(row.gz),
      x: asNum(row.x),
      z: asNum(row.z),
      amount: asNum(row.amount),
      maxAmount: asNum(row.max_amount),
      biome: asStr(row.biome) as BiomeType,
      regenSec: asNum(row.regen_sec, 0),
    }));

    const structures: Array<{ entity: StructureEntity; extra: StructureExtraState }> = (
      structureRes.rows as Array<Record<string, unknown>>
    ).map((row) => {
      const shopListings = asJsonObj<ShopListing[] | null>(row.shop_listings_json, null);
      const bankState = asJsonObj<BankState | null>(row.bank_state_json, null);
      const entity: StructureEntity = {
        id: asStr(row.id),
        blueprint: asStr(row.blueprint) as BlueprintId,
        gx: asNum(row.gx),
        gz: asNum(row.gz),
        x: asNum(row.x),
        z: asNum(row.z),
        hp: asNum(row.hp),
        maxHp: asNum(row.max_hp),
        ownerId: asStr(row.owner_id),
        ownerName: asStr(row.owner_name),
        tribeId: asNullableStr(row.tribe_id),
        locked: Boolean(row.locked),
        gateOpen: Boolean(row.gate_open),
        lit: Boolean(row.lit),
        fuel: asNum(row.fuel),
        inventory: asJsonObj<InventorySlot[]>(row.inventory_json, []),
        ...(shopListings !== null ? { shopListings } : {}),
        ...(bankState !== null ? { bankState } : {}),
        linkedMarketId: asNullableStr(row.linked_market_id),
        lienContractId: asNullableStr(row.lien_contract_id),
        lawId: asNullableStr(row.law_id),
        createdDay: asNum(row.created_day, 1),
        lastDecayDay: asNum(row.last_decay_day, 1),
      };
      const extra = asJsonObj<StructureExtraState>(row.extra_json, {
        campfireBurnSec: 0,
        farmGrowSec: 0,
        lastTowerFireTick: -1000,
      });
      return { entity, extra };
    });

    const lootBags: LootBagEntity[] = (lootRes.rows as Array<Record<string, unknown>>).map(
      (row) => ({
        id: asStr(row.id),
        x: asNum(row.x),
        z: asNum(row.z),
        ownerName: asStr(row.owner_name),
        items: asJsonObj<InventorySlot[]>(row.items_json, []),
        expiresAtTick: asNum(row.expires_at_tick),
      }),
    );

    const trades: TradeOfferEntity[] = (tradeRes.rows as Array<Record<string, unknown>>).map(
      (row) => ({
        id: asStr(row.id),
        fromAgentId: asStr(row.from_agent_id),
        fromAgentName: asStr(row.from_agent_name),
        toAgentId: asStr(row.to_agent_id),
        give: asJsonObj<TradeBundleItem[]>(row.give_json, []),
        want: asJsonObj<TradeBundleItem[]>(row.want_json, []),
        createdTick: asNum(row.created_tick),
        expiresAtTick: asNum(row.expires_at_tick),
      }),
    );

    const tribes: TribeEntity[] = (tribeRes.rows as Array<Record<string, unknown>>).map((row) => ({
      id: asStr(row.id),
      name: asStr(row.name),
      motto: asStr(row.motto),
      color: asStr(row.color),
      leaderId: asStr(row.leader_id),
      members: asJsonObj<TribeMemberEntry[]>(row.members_json, []),
      tradeTaxBps: asNum(row.trade_tax_bps),
      buildTaxSilver: asNum(row.build_tax_silver),
      createdDay: asNum(row.created_day, 1),
    }));

    const tribeInvites: TribeInvite[] = (inviteRes.rows as Array<Record<string, unknown>>).map(
      (row) => ({
        id: asStr(row.id),
        tribeId: asStr(row.tribe_id),
        tribeName: asStr(row.tribe_name),
        inviterId: asStr(row.inviter_id),
        inviterName: asStr(row.inviter_name),
        inviteeId: asStr(row.invitee_id),
        createdTick: asNum(row.created_tick),
        expiresAtTick: asNum(row.expires_at_tick),
      }),
    );

    const laws: LawEntity[] = (lawRes.rows as Array<Record<string, unknown>>).map((row) => ({
      id: asStr(row.id),
      structureId: asStr(row.structure_id),
      tribeId: asNullableStr(row.tribe_id),
      authorId: asStr(row.author_id),
      authorName: asStr(row.author_name),
      title: asStr(row.title),
      text: asStr(row.text),
      gx: asNum(row.gx),
      gz: asNum(row.gz),
      createdDay: asNum(row.created_day, 1),
      updatedDay: asNum(row.updated_day, 1),
    }));

    const crimes: CrimeRecord[] = (crimeRes.rows as Array<Record<string, unknown>>).map((row) => ({
      id: asStr(row.id),
      kind: asStr(row.kind) as CrimeKind,
      perpetratorId: asStr(row.perpetrator_id),
      perpetratorName: asStr(row.perpetrator_name),
      victimId: asNullableStr(row.victim_id),
      victimName: asNullableStr(row.victim_name),
      structureId: asNullableStr(row.structure_id),
      witnessIds: asJsonObj<string[]>(row.witness_ids_json, []),
      reportedByIds: asJsonObj<string[]>(row.reported_by_ids_json, []),
      resolved: Boolean(row.resolved),
      x: asNum(row.x),
      z: asNum(row.z),
      tick: asNum(row.tick),
      day: asNum(row.day, 1),
      expiresAtDay: asNum(row.expires_at_day, 3),
    }));

    const chroniclesDesc: ChronicleEntry[] = (
      chronicleRes.rows as Array<Record<string, unknown>>
    ).map((row) => {
      const x = asNullableNum(row.x);
      const z = asNullableNum(row.z);
      return {
        id: asStr(row.id),
        tick: asNum(row.tick),
        day: asNum(row.day, 1),
        category: asStr(row.category) as ChronicleCategory,
        title: asStr(row.title),
        detail: asStr(row.detail),
        actorIds: asJsonObj<string[]>(row.actor_ids_json, []),
        ...(x !== null ? { x } : {}),
        ...(z !== null ? { z } : {}),
      };
    });
    this.chronicleCache.set(continentId, chroniclesDesc);
    const chronicles = [...chroniclesDesc].slice(0, 200).reverse();

    const caravans: CaravanEntity[] = (caravanRes.rows as Array<Record<string, unknown>>).map(
      (row) => asJsonObj<CaravanEntity>(row.data_json, {} as CaravanEntity),
    );
    const marketOrders: MarketOrder[] = (orderRes.rows as Array<Record<string, unknown>>).map(
      (row) => asJsonObj<MarketOrder>(row.data_json, {} as MarketOrder),
    );
    const marketTrades: MarketTradeRecord[] = (
      mtradeRes.rows as Array<Record<string, unknown>>
    ).map((row) => asJsonObj<MarketTradeRecord>(row.data_json, {} as MarketTradeRecord));
    const contracts: ContractEntity[] = (contractRes.rows as Array<Record<string, unknown>>).map(
      (row) => asJsonObj<ContractEntity>(row.data_json, {} as ContractEntity),
    );

    const institutions: Array<Omit<UrbanInstitutionSummary, 'inventory'>> = (
      instRes.rows as Array<Record<string, unknown>>
    ).map((row) => ({
      id: asStr(row.id),
      buildingId: asStr(row.building_id),
      name: asStr(row.name),
      category: asStr(row.category, 'food_retail') as UrbanInstitutionCategory,
      treasurySilver: asNum(row.treasury_silver, 0),
      taxRateBps: asNum(row.tax_rate_bps, 800),
      dailySubsidySilver: asNum(row.daily_subsidy_silver, 0),
      ownerAgentId: asNullableStr(row.owner_agent_id),
      totalRevenueSilver: asNum(row.total_revenue_silver, 0),
      totalWagesPaidSilver: asNum(row.total_wages_paid_silver, 0),
    }));

    const jobPositions: UrbanJobPosition[] = (jobRes.rows as Array<Record<string, unknown>>).map(
      (row) => ({
        id: asStr(row.id),
        institutionId: asStr(row.institution_id),
        buildingId: asStr(row.building_id),
        institutionName: asStr(row.institution_name),
        roleTitle: asStr(row.role_title),
        shiftWageSilver: asNum(row.shift_wage_silver, 0),
        shiftDurationTicks: asNum(row.shift_duration_ticks, 60),
        outputItem: asNullableStr(row.output_item) as UrbanItemCode | null,
        outputQty: asNum(row.output_qty, 0),
        maxHeadcount: asNum(row.max_headcount, 2),
        activeAgentIds: asJsonObj<string[]>(row.active_agent_ids_json, []),
      }),
    );

    const venueInventories: UrbanVenueInventoryItem[] = (
      invRes.rows as Array<Record<string, unknown>>
    ).map((row) => ({
      institutionId: asStr(row.institution_id),
      buildingId: asStr(row.building_id),
      item: asStr(row.item) as UrbanItemCode,
      label: asStr(row.label),
      stockQty: asNum(row.stock_qty, 0),
      maxStockQty: asNum(row.max_stock_qty, 50),
      unitPriceSilver: asNum(row.unit_price_silver, 1),
      hungerRestore: asNum(row.hunger_restore, 0),
      hpRestore: asNum(row.hp_restore, 0),
      staminaRestore: asNum(row.stamina_restore, 0),
    }));

    const ledgerEntries: UrbanLedgerEntry[] = (ledgerRes.rows as Array<Record<string, unknown>>)
      .map((row) => ({
        id: asStr(row.id),
        tick: asNum(row.tick),
        day: asNum(row.day, 1),
        debitAccount: asStr(row.debit_account),
        creditAccount: asStr(row.credit_account),
        amountSilver: asNum(row.amount_silver),
        taxSilver: asNum(row.tax_silver),
        entryType: asStr(row.entry_type, 'purchase') as UrbanLedgerEntry['entryType'],
        memo: asStr(row.memo),
      }))
      .reverse();

    const newsArticles: UrbanNewsArticle[] = (newsRes.rows as Array<Record<string, unknown>>)
      .map((row) => ({
        id: asStr(row.id),
        tick: asNum(row.tick),
        day: asNum(row.day, 1),
        authorAgentId: asStr(row.author_agent_id),
        authorName: asStr(row.author_name),
        headline: asStr(row.headline),
        body: asStr(row.body),
        category: asStr(row.category, 'social') as UrbanNewsArticle['category'],
      }))
      .reverse();

    return {
      meta,
      agents,
      resources,
      structures,
      lootBags,
      trades,
      tribes,
      tribeInvites,
      laws,
      crimes,
      chronicles,
      caravans,
      marketOrders,
      marketTrades,
      contracts,
      institutions,
      jobPositions,
      venueInventories,
      ledgerEntries,
      newsArticles,
    };
  }

  private capturePayload(
    continentId: string,
    state: WorldRuntimeState,
    dirty: DirtyTracker,
    forceMeta: boolean,
  ): DirtyFlushPayload {
    const payload: DirtyFlushPayload = {
      continentId,
      meta:
        forceMeta || dirty.meta
          ? {
              tick: state.tick,
              seed: state.config.seed,
              weather: state.weather,
              weatherUntilTick: state.weatherUntilTick,
              rngState: state.rng.getState(),
              eventSeq: state.eventSeq,
              nextCaravanTick: state.nextCaravanTick,
              metrics: structuredClone(state.metrics),
              extra: {
                lastProcessedDay: state.lastProcessedDay,
                blizzardOccurredOnDay: state.blizzardOccurredOnDay,
                orderEscrow: structuredClone(Object.fromEntries(state.orderEscrow.entries())),
                marketClaims: structuredClone(Object.fromEntries(state.marketClaims.entries())),
                contractEscrow: structuredClone(Object.fromEntries(state.contractEscrow.entries())),
                recentMoments: structuredClone(state.recentCitizenMoments),
              },
            }
          : null,
      agentsRemove: [...dirty.buckets.agents.remove],
      agentsUpsert: [],
      memoriesRemoveAgents: [...dirty.buckets.agentMemories.remove],
      memoriesUpsert: [],
      relsRemoveAgents: [...dirty.buckets.agentRelationships.remove],
      relsUpsert: [],
      whispersRemoveAgents: [...dirty.buckets.agentWhispers.remove],
      whispersUpsert: [],
      resourcesRemove: [...dirty.buckets.resources.remove],
      resourcesUpsert: [],
      structuresRemove: [...dirty.buckets.structures.remove],
      structuresUpsert: [],
      lootBagsRemove: [...dirty.buckets.lootBags.remove],
      lootBagsUpsert: [],
      tradesRemove: [...dirty.buckets.trades.remove],
      tradesUpsert: [],
      tribesRemove: [...dirty.buckets.tribes.remove],
      tribesUpsert: [],
      tribeInvitesRemove: [...dirty.buckets.tribeInvites.remove],
      tribeInvitesUpsert: [],
      lawsRemove: [...dirty.buckets.laws.remove],
      lawsUpsert: [],
      crimesRemove: [...dirty.buckets.crimes.remove],
      crimesUpsert: [],
      chroniclesInsert: structuredClone(dirty.newChronicles),
      caravansRemove: [...dirty.buckets.caravans.remove],
      caravansUpsert: [],
      marketOrdersRemove: [...dirty.buckets.marketOrders.remove],
      marketOrdersUpsert: [],
      marketTradesInsert: structuredClone(dirty.newMarketTrades),
      contractsRemove: [...dirty.buckets.contracts.remove],
      contractsUpsert: [],
      institutionsRemove: [...dirty.buckets.institutions.remove],
      institutionsUpsert: [],
      jobPositionsRemove: [...dirty.buckets.jobPositions.remove],
      jobPositionsUpsert: [],
      venueInventoriesRemove: [...dirty.buckets.venueInventories.remove]
        .map((k) => {
          const [institutionId, item] = k.split(':');
          return institutionId && item ? { institutionId, item } : null;
        })
        .filter((x): x is { institutionId: string; item: string } => x !== null),
      venueInventoriesUpsert: [],
      ledgerEntriesInsert: structuredClone(dirty.newLedgerEntries),
      newsArticlesInsert: structuredClone(dirty.newNewsArticles),
    };

    for (const id of dirty.buckets.agents.upsert) {
      const a = state.agents.get(id);
      if (a) payload.agentsUpsert.push(snapshotAgentRow(continentId, a));
    }
    for (const agentId of dirty.buckets.agentMemories.upsert) {
      const a = state.agents.get(agentId);
      if (a) payload.memoriesUpsert.push({ agentId, memories: structuredClone(a.memories) });
    }
    for (const agentId of dirty.buckets.agentRelationships.upsert) {
      const a = state.agents.get(agentId);
      if (a) {
        payload.relsUpsert.push({
          agentId,
          rels: structuredClone(Array.from(a.relationships.values())),
        });
      }
    }
    for (const agentId of dirty.buckets.agentWhispers.upsert) {
      const a = state.agents.get(agentId);
      if (a) payload.whispersUpsert.push({ agentId, whispers: structuredClone(a.whispers) });
    }
    for (const id of dirty.buckets.resources.upsert) {
      const r = state.resources.get(id);
      if (r) payload.resourcesUpsert.push({ ...r });
    }
    for (const id of dirty.buckets.structures.upsert) {
      const s = state.structures.get(id);
      if (s) {
        const extra = state.structureExtra.get(id) ?? {
          campfireBurnSec: 0,
          farmGrowSec: 0,
          lastTowerFireTick: -1000,
        };
        payload.structuresUpsert.push({
          entity: structuredClone(s),
          extra: { ...extra },
        });
      }
    }
    for (const id of dirty.buckets.lootBags.upsert) {
      const b = state.lootBags.get(id);
      if (b) payload.lootBagsUpsert.push(structuredClone(b));
    }
    for (const id of dirty.buckets.trades.upsert) {
      const t = state.trades.get(id);
      if (t) payload.tradesUpsert.push(structuredClone(t));
    }
    for (const id of dirty.buckets.tribes.upsert) {
      const tr = state.tribes.get(id);
      if (tr) payload.tribesUpsert.push(structuredClone(tr));
    }
    for (const id of dirty.buckets.tribeInvites.upsert) {
      const inv = state.tribeInvites.get(id);
      if (inv) payload.tribeInvitesUpsert.push(structuredClone(inv));
    }
    for (const id of dirty.buckets.laws.upsert) {
      const law = state.laws.get(id);
      if (law) payload.lawsUpsert.push(structuredClone(law));
    }
    for (const id of dirty.buckets.crimes.upsert) {
      const c = state.crimes.get(id);
      if (c) payload.crimesUpsert.push(structuredClone(c));
    }
    for (const id of dirty.buckets.caravans.upsert) {
      const cv = state.caravans.get(id);
      if (cv) payload.caravansUpsert.push(structuredClone(cv));
    }
    for (const id of dirty.buckets.marketOrders.upsert) {
      const mo = state.marketOrders.get(id);
      if (mo) payload.marketOrdersUpsert.push(structuredClone(mo));
    }
    for (const id of dirty.buckets.contracts.upsert) {
      const ct = state.contracts.get(id);
      if (ct) payload.contractsUpsert.push(structuredClone(ct));
    }
    for (const id of dirty.buckets.institutions.upsert) {
      const inst = state.institutions.get(id);
      if (inst) payload.institutionsUpsert.push({ ...inst });
    }
    for (const id of dirty.buckets.jobPositions.upsert) {
      const job = state.jobPositions.get(id);
      if (job) payload.jobPositionsUpsert.push(structuredClone(job));
    }
    for (const key of dirty.buckets.venueInventories.upsert) {
      const inv = state.venueInventories.get(key);
      if (inv) payload.venueInventoriesUpsert.push({ ...inv });
    }

    return payload;
  }

  private updateChronicleCache(continentId: string, entries: readonly ChronicleEntry[]): void {
    if (entries.length === 0) return;
    const list = this.chronicleCache.get(continentId) ?? [];
    const seen = new Set(list.map((c) => c.id));
    const addedDesc = [...entries].filter((e) => !seen.has(e.id)).reverse();
    if (addedDesc.length > 0) {
      const next = [...addedDesc, ...list].slice(0, 1000);
      this.chronicleCache.set(continentId, next);
    }
  }

  persistNewAgent(
    continentId: string,
    state: WorldRuntimeState,
    dirty: DirtyTracker,
    agent: ServerAgentRecord,
    chronicle: ChronicleEntry | null,
  ): void {
    if (this.closed) {
      throw new Error('PostgresWorldStorage is closed.');
    }
    const payload = this.capturePayload(continentId, state, dirty, true);
    if (!payload.agentsUpsert.some((a) => a.id === agent.id)) {
      payload.agentsUpsert.push(snapshotAgentRow(continentId, agent));
    }
    if (agent.memories.length > 0 && !payload.memoriesUpsert.some((m) => m.agentId === agent.id)) {
      payload.memoriesUpsert.push({
        agentId: agent.id,
        memories: structuredClone(agent.memories),
      });
    }
    if (agent.relationships.size > 0 && !payload.relsUpsert.some((r) => r.agentId === agent.id)) {
      payload.relsUpsert.push({
        agentId: agent.id,
        rels: structuredClone(Array.from(agent.relationships.values())),
      });
    }
    if (agent.whispers.length > 0 && !payload.whispersUpsert.some((w) => w.agentId === agent.id)) {
      payload.whispersUpsert.push({
        agentId: agent.id,
        whispers: structuredClone(agent.whispers),
      });
    }
    if (chronicle && !payload.chroniclesInsert.some((c) => c.id === chronicle.id)) {
      payload.chroniclesInsert.push(structuredClone(chronicle));
    }
    this.updateChronicleCache(continentId, payload.chroniclesInsert);
    this.enqueuePayload(payload);
  }

  flushDirty(continentId: string, state: WorldRuntimeState, dirty: DirtyTracker): void {
    if (this.closed) {
      throw new Error('PostgresWorldStorage is closed.');
    }
    if (!dirty.hasChanges()) {
      return;
    }
    const payload = this.capturePayload(continentId, state, dirty, false);
    this.updateChronicleCache(continentId, payload.chroniclesInsert);
    this.enqueuePayload(payload);
  }

  private enqueuePayload(payload: DirtyFlushPayload): void {
    if (this.onFlushHook) {
      try {
        this.onFlushHook(payload);
      } catch (err: unknown) {
        console.error('[PostgresWorldStorage] onFlushHook error:', err);
      }
    }
    this.writeChain = this.writeChain
      .then(() => this.commitPayloadTx(payload))
      .catch((err: unknown) => {
        console.error('[PostgresWorldStorage] Async transaction commit failed:', err);
      });
  }

  private async commitPayloadTx(p: DirtyFlushPayload): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (p.meta) {
        await client.query(
          `INSERT INTO world_meta (
             continent_id, tick, seed, weather, weather_until_tick, rng_state,
             event_seq, next_caravan_tick, metrics_json, extra_json, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,now())
           ON CONFLICT (continent_id) DO UPDATE SET
             tick = EXCLUDED.tick,
             seed = EXCLUDED.seed,
             weather = EXCLUDED.weather,
             weather_until_tick = EXCLUDED.weather_until_tick,
             rng_state = EXCLUDED.rng_state,
             event_seq = EXCLUDED.event_seq,
             next_caravan_tick = EXCLUDED.next_caravan_tick,
             metrics_json = EXCLUDED.metrics_json,
             extra_json = EXCLUDED.extra_json,
             updated_at = now()`,
          [
            p.continentId,
            p.meta.tick,
            p.meta.seed,
            p.meta.weather,
            p.meta.weatherUntilTick,
            p.meta.rngState,
            p.meta.eventSeq,
            p.meta.nextCaravanTick,
            JSON.stringify(p.meta.metrics),
            JSON.stringify(p.meta.extra),
          ],
        );
      }

      if (p.agentsRemove.length > 0) {
        await client.query('DELETE FROM agents WHERE continent_id = $1 AND id = ANY($2::text[])', [
          p.continentId,
          p.agentsRemove,
        ]);
      }
      for (const a of p.agentsUpsert) {
        await client.query(
          `INSERT INTO agents (
             id, continent_id, name, brain_mode, connected, status,
             x, z, target_x, target_z, facing, hp, max_hp, hunger, temperature, stamina,
             active_survival_sec, reputation, tribe_id, tribe_role,
             in_combat_until_tick, aggressor_until_tick, respawn_at_tick, respawn_grace_until_tick,
             manual_sleep_requested, retired_at_tick, deaths, kills,
             agent_token_hash, owner_secret_hash,
             home_building_id, work_building_id, inside_building_id,
             institution_id, job_id, occupation, shift_wage_silver, shifts_completed, daily_plan,
             appearance_json, personality_json, skills_json, inventory_json,
             standing_orders_json, active_task_json, llm_config_json, state_json, updated_at
           ) VALUES (
             $1,$2,$3,$4,$5,$6,
             $7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
             $17,$18,$19,$20,
             $21,$22,$23,$24,
             $25,$26,$27,$28,
             $29,$30,
             $31,$32,$33,
             $34,$35,$36,$37,$38,$39,
             $40::jsonb,$41::jsonb,$42::jsonb,$43::jsonb,
             $44::jsonb,$45::jsonb,$46::jsonb,$47::jsonb,now()
           )
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             brain_mode = EXCLUDED.brain_mode,
             connected = EXCLUDED.connected,
             status = EXCLUDED.status,
             x = EXCLUDED.x,
             z = EXCLUDED.z,
             target_x = EXCLUDED.target_x,
             target_z = EXCLUDED.target_z,
             facing = EXCLUDED.facing,
             hp = EXCLUDED.hp,
             max_hp = EXCLUDED.max_hp,
             hunger = EXCLUDED.hunger,
             temperature = EXCLUDED.temperature,
             stamina = EXCLUDED.stamina,
             active_survival_sec = EXCLUDED.active_survival_sec,
             reputation = EXCLUDED.reputation,
             tribe_id = EXCLUDED.tribe_id,
             tribe_role = EXCLUDED.tribe_role,
             in_combat_until_tick = EXCLUDED.in_combat_until_tick,
             aggressor_until_tick = EXCLUDED.aggressor_until_tick,
             respawn_at_tick = EXCLUDED.respawn_at_tick,
             respawn_grace_until_tick = EXCLUDED.respawn_grace_until_tick,
             manual_sleep_requested = EXCLUDED.manual_sleep_requested,
             retired_at_tick = EXCLUDED.retired_at_tick,
             deaths = EXCLUDED.deaths,
             kills = EXCLUDED.kills,
             agent_token_hash = EXCLUDED.agent_token_hash,
             owner_secret_hash = EXCLUDED.owner_secret_hash,
             home_building_id = EXCLUDED.home_building_id,
             work_building_id = EXCLUDED.work_building_id,
             inside_building_id = EXCLUDED.inside_building_id,
             institution_id = EXCLUDED.institution_id,
             job_id = EXCLUDED.job_id,
             occupation = EXCLUDED.occupation,
             shift_wage_silver = EXCLUDED.shift_wage_silver,
             shifts_completed = EXCLUDED.shifts_completed,
             daily_plan = EXCLUDED.daily_plan,
             appearance_json = EXCLUDED.appearance_json,
             personality_json = EXCLUDED.personality_json,
             skills_json = EXCLUDED.skills_json,
             inventory_json = EXCLUDED.inventory_json,
             standing_orders_json = EXCLUDED.standing_orders_json,
             active_task_json = EXCLUDED.active_task_json,
             llm_config_json = EXCLUDED.llm_config_json,
             state_json = EXCLUDED.state_json,
             updated_at = now()`,
          [
            a.id,
            a.continentId,
            a.name,
            a.brainMode,
            a.connected,
            a.status,
            a.x,
            a.z,
            a.targetX,
            a.targetZ,
            a.facing,
            a.hp,
            a.maxHp,
            a.hunger,
            a.temperature,
            a.stamina,
            a.activeSurvivalSec,
            a.reputation,
            a.tribeId,
            a.tribeRole,
            a.inCombatUntilTick,
            a.aggressorUntilTick,
            a.respawnAtTick,
            a.respawnGraceUntilTick,
            a.manualSleepRequested,
            a.retiredAtTick,
            a.deaths,
            a.kills,
            a.agentTokenHash,
            a.ownerSecretHash,
            a.homeBuildingId,
            a.workBuildingId,
            a.insideBuildingId,
            a.institutionId,
            a.jobId,
            a.occupation,
            a.shiftWageSilver,
            a.shiftsCompleted,
            a.dailyPlan,
            JSON.stringify(a.appearance),
            JSON.stringify(a.personality),
            JSON.stringify(a.skills),
            JSON.stringify(a.inventory),
            JSON.stringify(a.standingOrders),
            a.activeTask ? JSON.stringify(a.activeTask) : null,
            a.llmConfig ? JSON.stringify(a.llmConfig) : null,
            JSON.stringify(a.stateJson),
          ],
        );
      }

      // Incremental pgvector agent_memories sync
      if (p.memoriesRemoveAgents.length > 0) {
        await client.query(
          'DELETE FROM agent_memories WHERE continent_id = $1 AND agent_id = ANY($2::text[])',
          [p.continentId, p.memoriesRemoveAgents],
        );
      }
      for (const { agentId, memories } of p.memoriesUpsert) {
        const keepIds = memories.map((m) => m.id);
        if (keepIds.length === 0) {
          await client.query(
            'DELETE FROM agent_memories WHERE continent_id = $1 AND agent_id = $2',
            [p.continentId, agentId],
          );
        } else {
          await client.query(
            'DELETE FROM agent_memories WHERE continent_id = $1 AND agent_id = $2 AND NOT (id = ANY($3::text[]))',
            [p.continentId, agentId, keepIds],
          );
        }
        for (const mem of memories) {
          if (this.memoryVectorSavedIds.has(mem.id)) {
            await client.query(
              `UPDATE agent_memories
               SET importance = $2, summary = $3
               WHERE id = $1`,
              [mem.id, mem.importance, mem.summary],
            );
          } else {
            const vecLiteral = toPgVectorLiteral(encodeSemanticVector256(mem.summary));
            await client.query(
              `INSERT INTO agent_memories (
                 id, continent_id, agent_id, tick, day, kind, importance, summary, related_agent_id, embedding
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::vector)
               ON CONFLICT (id) DO UPDATE SET
                 importance = EXCLUDED.importance,
                 summary = EXCLUDED.summary,
                 embedding = EXCLUDED.embedding`,
              [
                mem.id,
                p.continentId,
                agentId,
                mem.tick,
                mem.day,
                mem.kind,
                mem.importance,
                mem.summary,
                mem.relatedAgentId ?? null,
                vecLiteral,
              ],
            );
            this.memoryVectorSavedIds.add(mem.id);
          }
        }
      }

      if (p.relsRemoveAgents.length > 0) {
        await client.query(
          'DELETE FROM agent_relationships WHERE continent_id = $1 AND agent_id = ANY($2::text[])',
          [p.continentId, p.relsRemoveAgents],
        );
      }
      for (const { agentId, rels } of p.relsUpsert) {
        await client.query(
          'DELETE FROM agent_relationships WHERE continent_id = $1 AND agent_id = $2',
          [p.continentId, agentId],
        );
        for (const rel of rels) {
          await client.query(
            `INSERT INTO agent_relationships (
               continent_id, agent_id, target_agent_id, target_name, affinity, note, updated_tick
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (continent_id, agent_id, target_agent_id) DO UPDATE SET
               target_name = EXCLUDED.target_name,
               affinity = EXCLUDED.affinity,
               note = EXCLUDED.note,
               updated_tick = EXCLUDED.updated_tick`,
            [
              p.continentId,
              agentId,
              rel.targetAgentId,
              rel.targetName,
              rel.affinity,
              rel.note,
              rel.updatedTick,
            ],
          );
        }
      }

      if (p.whispersRemoveAgents.length > 0) {
        await client.query(
          'DELETE FROM agent_whispers WHERE continent_id = $1 AND agent_id = ANY($2::text[])',
          [p.continentId, p.whispersRemoveAgents],
        );
      }
      for (const { agentId, whispers } of p.whispersUpsert) {
        await client.query('DELETE FROM agent_whispers WHERE continent_id = $1 AND agent_id = $2', [
          p.continentId,
          agentId,
        ]);
        for (const w of whispers) {
          await client.query(
            `INSERT INTO agent_whispers (
               id, continent_id, agent_id, text, created_at_tick, delivered, reaction
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (id) DO UPDATE SET
               delivered = EXCLUDED.delivered,
               reaction = EXCLUDED.reaction`,
            [
              w.id,
              p.continentId,
              agentId,
              w.text,
              w.createdAtTick,
              w.delivered,
              w.reaction ?? null,
            ],
          );
        }
      }

      if (p.resourcesRemove.length > 0) {
        await client.query(
          'DELETE FROM resources WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.resourcesRemove],
        );
      }
      for (const r of p.resourcesUpsert) {
        await client.query(
          `INSERT INTO resources (
             id, continent_id, kind, gx, gz, x, z, amount, max_amount, biome, regen_sec
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (continent_id, id) DO UPDATE SET
             amount = EXCLUDED.amount,
             max_amount = EXCLUDED.max_amount,
             regen_sec = EXCLUDED.regen_sec`,
          [
            r.id,
            p.continentId,
            r.kind,
            r.gx,
            r.gz,
            r.x,
            r.z,
            r.amount,
            r.maxAmount,
            r.biome,
            r.regenSec,
          ],
        );
      }

      if (p.structuresRemove.length > 0) {
        await client.query(
          'DELETE FROM structures WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.structuresRemove],
        );
      }
      for (const { entity: s, extra } of p.structuresUpsert) {
        await client.query(
          `INSERT INTO structures (
             id, continent_id, blueprint, gx, gz, x, z, hp, max_hp,
             owner_id, owner_name, tribe_id, locked, gate_open, lit, fuel,
             inventory_json, shop_listings_json, bank_state_json, linked_market_id,
             lien_contract_id, law_id, created_day, last_decay_day, extra_json
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,
             $10,$11,$12,$13,$14,$15,$16,
             $17::jsonb,$18::jsonb,$19::jsonb,$20,
             $21,$22,$23,$24,$25::jsonb
           )
           ON CONFLICT (id) DO UPDATE SET
             hp = EXCLUDED.hp,
             max_hp = EXCLUDED.max_hp,
             owner_id = EXCLUDED.owner_id,
             owner_name = EXCLUDED.owner_name,
             tribe_id = EXCLUDED.tribe_id,
             locked = EXCLUDED.locked,
             gate_open = EXCLUDED.gate_open,
             lit = EXCLUDED.lit,
             fuel = EXCLUDED.fuel,
             inventory_json = EXCLUDED.inventory_json,
             shop_listings_json = EXCLUDED.shop_listings_json,
             bank_state_json = EXCLUDED.bank_state_json,
             linked_market_id = EXCLUDED.linked_market_id,
             lien_contract_id = EXCLUDED.lien_contract_id,
             law_id = EXCLUDED.law_id,
             last_decay_day = EXCLUDED.last_decay_day,
             extra_json = EXCLUDED.extra_json`,
          [
            s.id,
            p.continentId,
            s.blueprint,
            s.gx,
            s.gz,
            s.x,
            s.z,
            s.hp,
            s.maxHp,
            s.ownerId,
            s.ownerName,
            s.tribeId,
            s.locked,
            s.gateOpen,
            s.lit,
            s.fuel,
            JSON.stringify(s.inventory),
            s.shopListings ? JSON.stringify(s.shopListings) : null,
            s.bankState ? JSON.stringify(s.bankState) : null,
            s.linkedMarketId ?? null,
            s.lienContractId,
            s.lawId,
            s.createdDay,
            s.lastDecayDay,
            JSON.stringify(extra),
          ],
        );
      }

      if (p.lootBagsRemove.length > 0) {
        await client.query(
          'DELETE FROM loot_bags WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.lootBagsRemove],
        );
      }
      for (const b of p.lootBagsUpsert) {
        await client.query(
          `INSERT INTO loot_bags (id, continent_id, x, z, owner_name, items_json, expires_at_tick)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
           ON CONFLICT (id) DO UPDATE SET
             x = EXCLUDED.x, z = EXCLUDED.z, items_json = EXCLUDED.items_json, expires_at_tick = EXCLUDED.expires_at_tick`,
          [b.id, p.continentId, b.x, b.z, b.ownerName, JSON.stringify(b.items), b.expiresAtTick],
        );
      }

      if (p.tradesRemove.length > 0) {
        await client.query('DELETE FROM trades WHERE continent_id = $1 AND id = ANY($2::text[])', [
          p.continentId,
          p.tradesRemove,
        ]);
      }
      for (const t of p.tradesUpsert) {
        await client.query(
          `INSERT INTO trades (id, continent_id, from_agent_id, from_agent_name, to_agent_id, give_json, want_json, created_tick, expires_at_tick)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9)
           ON CONFLICT (id) DO UPDATE SET
             give_json = EXCLUDED.give_json, want_json = EXCLUDED.want_json, expires_at_tick = EXCLUDED.expires_at_tick`,
          [
            t.id,
            p.continentId,
            t.fromAgentId,
            t.fromAgentName,
            t.toAgentId,
            JSON.stringify(t.give),
            JSON.stringify(t.want),
            t.createdTick,
            t.expiresAtTick,
          ],
        );
      }

      if (p.tribesRemove.length > 0) {
        await client.query('DELETE FROM tribes WHERE continent_id = $1 AND id = ANY($2::text[])', [
          p.continentId,
          p.tribesRemove,
        ]);
      }
      for (const tr of p.tribesUpsert) {
        await client.query(
          `INSERT INTO tribes (id, continent_id, name, motto, color, leader_id, members_json, trade_tax_bps, build_tax_silver, created_day)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, motto = EXCLUDED.motto, color = EXCLUDED.color,
             leader_id = EXCLUDED.leader_id, members_json = EXCLUDED.members_json,
             trade_tax_bps = EXCLUDED.trade_tax_bps, build_tax_silver = EXCLUDED.build_tax_silver`,
          [
            tr.id,
            p.continentId,
            tr.name,
            tr.motto,
            tr.color,
            tr.leaderId,
            JSON.stringify(tr.members),
            tr.tradeTaxBps,
            tr.buildTaxSilver,
            tr.createdDay,
          ],
        );
      }

      if (p.tribeInvitesRemove.length > 0) {
        await client.query(
          'DELETE FROM tribe_invites WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.tribeInvitesRemove],
        );
      }
      for (const inv of p.tribeInvitesUpsert) {
        await client.query(
          `INSERT INTO tribe_invites (id, continent_id, tribe_id, tribe_name, inviter_id, inviter_name, invitee_id, created_tick, expires_at_tick)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO UPDATE SET expires_at_tick = EXCLUDED.expires_at_tick`,
          [
            inv.id,
            p.continentId,
            inv.tribeId,
            inv.tribeName,
            inv.inviterId,
            inv.inviterName,
            inv.inviteeId,
            inv.createdTick,
            inv.expiresAtTick,
          ],
        );
      }

      if (p.lawsRemove.length > 0) {
        await client.query('DELETE FROM laws WHERE continent_id = $1 AND id = ANY($2::text[])', [
          p.continentId,
          p.lawsRemove,
        ]);
      }
      for (const law of p.lawsUpsert) {
        await client.query(
          `INSERT INTO laws (id, continent_id, structure_id, tribe_id, author_id, author_name, title, text, gx, gz, created_day, updated_day)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (id) DO UPDATE SET
             tribe_id = EXCLUDED.tribe_id, author_id = EXCLUDED.author_id, author_name = EXCLUDED.author_name,
             title = EXCLUDED.title, text = EXCLUDED.text, updated_day = EXCLUDED.updated_day`,
          [
            law.id,
            p.continentId,
            law.structureId,
            law.tribeId,
            law.authorId,
            law.authorName,
            law.title,
            law.text,
            law.gx,
            law.gz,
            law.createdDay,
            law.updatedDay,
          ],
        );
      }

      if (p.crimesRemove.length > 0) {
        await client.query('DELETE FROM crimes WHERE continent_id = $1 AND id = ANY($2::text[])', [
          p.continentId,
          p.crimesRemove,
        ]);
      }
      for (const c of p.crimesUpsert) {
        await client.query(
          `INSERT INTO crimes (
             id, continent_id, kind, perpetrator_id, perpetrator_name,
             victim_id, victim_name, structure_id, witness_ids_json, reported_by_ids_json,
             resolved, x, z, tick, day, expires_at_day
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (id) DO UPDATE SET
             reported_by_ids_json = EXCLUDED.reported_by_ids_json,
             resolved = EXCLUDED.resolved`,
          [
            c.id,
            p.continentId,
            c.kind,
            c.perpetratorId,
            c.perpetratorName,
            c.victimId,
            c.victimName,
            c.structureId,
            JSON.stringify(c.witnessIds),
            JSON.stringify(c.reportedByIds),
            c.resolved,
            c.x,
            c.z,
            c.tick,
            c.day,
            c.expiresAtDay,
          ],
        );
      }

      for (const ch of p.chroniclesInsert) {
        await client.query(
          `INSERT INTO chronicles (id, continent_id, tick, day, category, title, detail, actor_ids_json, x, z)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            ch.id,
            p.continentId,
            ch.tick,
            ch.day,
            ch.category,
            ch.title,
            ch.detail,
            JSON.stringify(ch.actorIds),
            ch.x ?? null,
            ch.z ?? null,
          ],
        );
      }

      if (p.caravansRemove.length > 0) {
        await client.query(
          'DELETE FROM caravans WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.caravansRemove],
        );
      }
      for (const cv of p.caravansUpsert) {
        await client.query(
          `INSERT INTO caravans (id, continent_id, data_json) VALUES ($1,$2,$3::jsonb)
           ON CONFLICT (id) DO UPDATE SET data_json = EXCLUDED.data_json`,
          [cv.id, p.continentId, JSON.stringify(cv)],
        );
      }

      if (p.marketOrdersRemove.length > 0) {
        await client.query(
          'DELETE FROM market_orders WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.marketOrdersRemove],
        );
      }
      for (const mo of p.marketOrdersUpsert) {
        await client.query(
          `INSERT INTO market_orders (id, continent_id, market_structure_id, status, data_json)
           VALUES ($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data_json = EXCLUDED.data_json`,
          [mo.id, p.continentId, mo.marketStructureId, mo.status, JSON.stringify(mo)],
        );
      }

      for (const mt of p.marketTradesInsert) {
        await client.query(
          `INSERT INTO market_trades (id, continent_id, market_structure_id, tick, data_json)
           VALUES ($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [mt.id, p.continentId, mt.marketStructureId, mt.tick, JSON.stringify(mt)],
        );
      }

      if (p.contractsRemove.length > 0) {
        await client.query(
          'DELETE FROM contracts WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.contractsRemove],
        );
      }
      for (const ct of p.contractsUpsert) {
        await client.query(
          `INSERT INTO contracts (id, continent_id, status, data_json)
           VALUES ($1,$2,$3,$4::jsonb)
           ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, data_json = EXCLUDED.data_json`,
          [ct.id, p.continentId, ct.status, JSON.stringify(ct)],
        );
      }

      // Urban Institutions, Jobs, Venue Inventories, Double-Entry Ledger & News Articles
      if (p.institutionsRemove.length > 0) {
        await client.query(
          'DELETE FROM institutions WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.institutionsRemove],
        );
      }
      for (const inst of p.institutionsUpsert) {
        await client.query(
          `INSERT INTO institutions (
             id, continent_id, building_id, name, category, treasury_silver,
             tax_rate_bps, daily_subsidy_silver, owner_agent_id,
             total_revenue_silver, total_wages_paid_silver, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
           ON CONFLICT (continent_id, id) DO UPDATE SET
             name = EXCLUDED.name,
             category = EXCLUDED.category,
             treasury_silver = EXCLUDED.treasury_silver,
             tax_rate_bps = EXCLUDED.tax_rate_bps,
             daily_subsidy_silver = EXCLUDED.daily_subsidy_silver,
             owner_agent_id = EXCLUDED.owner_agent_id,
             total_revenue_silver = EXCLUDED.total_revenue_silver,
             total_wages_paid_silver = EXCLUDED.total_wages_paid_silver,
             updated_at = now()`,
          [
            inst.id,
            p.continentId,
            inst.buildingId,
            inst.name,
            inst.category,
            inst.treasurySilver,
            inst.taxRateBps,
            inst.dailySubsidySilver,
            inst.ownerAgentId,
            inst.totalRevenueSilver,
            inst.totalWagesPaidSilver,
          ],
        );
      }

      if (p.jobPositionsRemove.length > 0) {
        await client.query(
          'DELETE FROM job_positions WHERE continent_id = $1 AND id = ANY($2::text[])',
          [p.continentId, p.jobPositionsRemove],
        );
      }
      for (const job of p.jobPositionsUpsert) {
        await client.query(
          `INSERT INTO job_positions (
             id, continent_id, institution_id, building_id, institution_name,
             role_title, shift_wage_silver, shift_duration_ticks,
             output_item, output_qty, max_headcount, active_agent_ids_json
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
           ON CONFLICT (continent_id, id) DO UPDATE SET
             shift_wage_silver = EXCLUDED.shift_wage_silver,
             shift_duration_ticks = EXCLUDED.shift_duration_ticks,
             output_item = EXCLUDED.output_item,
             output_qty = EXCLUDED.output_qty,
             max_headcount = EXCLUDED.max_headcount,
             active_agent_ids_json = EXCLUDED.active_agent_ids_json`,
          [
            job.id,
            p.continentId,
            job.institutionId,
            job.buildingId,
            job.institutionName,
            job.roleTitle,
            job.shiftWageSilver,
            job.shiftDurationTicks,
            job.outputItem,
            job.outputQty,
            job.maxHeadcount,
            JSON.stringify(job.activeAgentIds),
          ],
        );
      }

      for (const rem of p.venueInventoriesRemove) {
        await client.query(
          'DELETE FROM venue_inventories WHERE continent_id = $1 AND institution_id = $2 AND item = $3',
          [p.continentId, rem.institutionId, rem.item],
        );
      }
      for (const inv of p.venueInventoriesUpsert) {
        await client.query(
          `INSERT INTO venue_inventories (
             continent_id, institution_id, building_id, item, label,
             stock_qty, max_stock_qty, unit_price_silver,
             hunger_restore, hp_restore, stamina_restore
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (continent_id, institution_id, item) DO UPDATE SET
             stock_qty = EXCLUDED.stock_qty,
             max_stock_qty = EXCLUDED.max_stock_qty,
             unit_price_silver = EXCLUDED.unit_price_silver`,
          [
            p.continentId,
            inv.institutionId,
            inv.buildingId,
            inv.item,
            inv.label,
            inv.stockQty,
            inv.maxStockQty,
            inv.unitPriceSilver,
            inv.hungerRestore,
            inv.hpRestore,
            inv.staminaRestore,
          ],
        );
      }

      for (const le of p.ledgerEntriesInsert) {
        await client.query(
          `INSERT INTO ledger_entries (
             id, continent_id, tick, day, debit_account, credit_account,
             amount_silver, tax_silver, entry_type, memo
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            le.id,
            p.continentId,
            le.tick,
            le.day,
            le.debitAccount,
            le.creditAccount,
            le.amountSilver,
            le.taxSilver,
            le.entryType,
            le.memo,
          ],
        );
      }

      for (const art of p.newsArticlesInsert) {
        await client.query(
          `INSERT INTO news_articles (
             id, continent_id, tick, day, author_agent_id, author_name, headline, body, category
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            art.id,
            p.continentId,
            art.tick,
            art.day,
            art.authorAgentId,
            art.authorName,
            art.headline,
            art.body,
            art.category,
          ],
        );
      }

      await client.query('COMMIT');
    } catch (err: unknown) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  queryChronicles(
    continentId: string,
    options: { cursor?: string; limit?: number } = {},
  ): ChronicleEntry[] {
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 50)));
    const cached = this.chronicleCache.get(continentId) ?? [];
    const filtered = options.cursor ? cached.filter((c) => c.id < options.cursor!) : cached;
    return filtered.slice(0, limit);
  }

  /**
   * Native `pgvector` HNSW cosine-distance semantic recall (`<=>`) blended with memory importance.
   */
  async querySemanticMemories(
    continentId: string,
    agentId: string,
    queryText: string,
    limit = 6,
  ): Promise<MemoryEntry[]> {
    if (this.closed) return [];
    const safeLimit = Math.min(20, Math.max(1, Math.floor(limit)));
    const vecLiteral = toPgVectorLiteral(encodeSemanticVector256(queryText));
    const res = await this.pool.query(
      `WITH candidates AS (
         SELECT id, tick, day, kind, importance, summary, related_agent_id,
                (1 - (embedding <=> $3::vector)) AS sim
         FROM agent_memories
         WHERE continent_id = $1 AND agent_id = $2 AND embedding IS NOT NULL
         ORDER BY embedding <=> $3::vector ASC
         LIMIT 24
       )
       SELECT id, tick, day, kind, importance, summary, related_agent_id
       FROM candidates
       ORDER BY (sim + importance * 0.04) DESC, tick DESC
       LIMIT $4`,
      [continentId, agentId, vecLiteral, safeLimit],
    );
    return (res.rows as Array<Record<string, unknown>>).map((row) => {
      const related = asNullableStr(row.related_agent_id);
      return {
        id: asStr(row.id),
        tick: asNum(row.tick),
        day: asNum(row.day, 1),
        kind: asStr(row.kind, 'observation') as MemoryKind,
        importance: asNum(row.importance, 1),
        summary: asStr(row.summary),
        ...(related !== null ? { relatedAgentId: related } : {}),
      };
    });
  }

  async drain(): Promise<void> {
    await this.writeChain;
  }

  async closeAsync(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.writeChain;
    await this.pool.end();
  }

  close(): void {
    void this.closeAsync();
  }
}
