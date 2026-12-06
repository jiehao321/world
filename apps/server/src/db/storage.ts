import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite';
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
import { cosineSimilarity, encodeSemanticVector256 } from './vector-embed.js';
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

const CURRENT_SCHEMA_VERSION = 1;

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
  dailySocialPairs?: Record<string, number>;
  insideBuildingId?: string | null;
  homeBuildingId?: string | null;
  workBuildingId?: string | null;
  institutionId?: string | null;
  jobId?: string | null;
  occupation?: string;
  shiftWageSilver?: number;
  lastShiftTick?: number;
  shiftsCompleted?: number;
  dailyPlan?: string;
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

type SqlRow = Record<string, SQLOutputValue>;

function asString(val: SQLOutputValue | undefined, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asNullableString(val: SQLOutputValue | undefined): string | null {
  return typeof val === 'string' ? val : null;
}

function asNumber(val: SQLOutputValue | undefined, fallback = 0): number {
  if (typeof val === 'number') return val;
  if (typeof val === 'bigint') return Number(val);
  return fallback;
}

function asNullableNumber(val: SQLOutputValue | undefined): number | null {
  if (typeof val === 'number') return val;
  if (typeof val === 'bigint') return Number(val);
  return null;
}

function parseJson<T>(raw: SQLOutputValue | undefined, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) {
    return fallback;
  }
  return JSON.parse(raw) as T;
}

interface PreparedStatements {
  upsertMeta: StatementSync;
  upsertAgent: StatementSync;
  deleteAgent: StatementSync;
  deleteAgentMemoriesByAgent: StatementSync;
  upsertAgentMemory: StatementSync;
  deleteAgentRelationshipsByAgent: StatementSync;
  upsertAgentRelationship: StatementSync;
  deleteAgentWhispersByAgent: StatementSync;
  upsertAgentWhisper: StatementSync;
  upsertResource: StatementSync;
  deleteResource: StatementSync;
  upsertStructure: StatementSync;
  deleteStructure: StatementSync;
  upsertLootBag: StatementSync;
  deleteLootBag: StatementSync;
  upsertTrade: StatementSync;
  deleteTrade: StatementSync;
  upsertTribe: StatementSync;
  deleteTribe: StatementSync;
  upsertTribeInvite: StatementSync;
  deleteTribeInvite: StatementSync;
  upsertLaw: StatementSync;
  deleteLaw: StatementSync;
  upsertCrime: StatementSync;
  deleteCrime: StatementSync;
  insertChronicle: StatementSync;
  upsertCaravan: StatementSync;
  deleteCaravan: StatementSync;
  upsertMarketOrder: StatementSync;
  deleteMarketOrder: StatementSync;
  insertMarketTrade: StatementSync;
  upsertContract: StatementSync;
  deleteContract: StatementSync;
  upsertInstitution: StatementSync;
  deleteInstitution: StatementSync;
  upsertJobPosition: StatementSync;
  deleteJobPosition: StatementSync;
  upsertVenueInventory: StatementSync;
  deleteVenueInventory: StatementSync;
  insertLedgerEntry: StatementSync;
  insertNewsArticle: StatementSync;
}

/**
 * Incremental dirty-set SQLite WAL storage backed by Node 22 built-in `node:sqlite`.
 * - Enforces `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA user_version = 1`
 * - Every table includes `continent_id` for future multi-continent sharding
 * - Zero full-table DELETE+INSERT on ticks; reuses pre-compiled `StatementSync`
 * - Chronicles are strictly append-only and never truncated in DB
 */
export class SqliteWorldStorage implements WorldPersister {
  private readonly db: DatabaseSync;
  private readonly stmts: PreparedStatements;
  private closed = false;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    this.migrate();
    this.ensureUrbanTables();
    this.stmts = this.prepareStatements();
  }

  getUserVersion(): number {
    const row = this.db.prepare('PRAGMA user_version;').get();
    return asNumber(row?.user_version, 0);
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get();
    return asString(row?.journal_mode, '');
  }

  private migrate(): void {
    const version = this.getUserVersion();
    if (version >= CURRENT_SCHEMA_VERSION) {
      return;
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          continent_id TEXT NOT NULL DEFAULT 'system',
          applied_at_tick INTEGER NOT NULL DEFAULT 0,
          description TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS world_meta (
          continent_id TEXT PRIMARY KEY,
          tick INTEGER NOT NULL,
          seed INTEGER NOT NULL,
          weather TEXT NOT NULL,
          weather_until_tick INTEGER NOT NULL,
          rng_state INTEGER NOT NULL,
          event_seq INTEGER NOT NULL,
          next_caravan_tick INTEGER NOT NULL DEFAULT 0,
          metrics_json TEXT NOT NULL,
          extra_json TEXT NOT NULL DEFAULT '{}'
        );

        CREATE TABLE IF NOT EXISTS agents (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          brain_mode TEXT NOT NULL,
          connected INTEGER NOT NULL,
          status TEXT NOT NULL,
          x REAL NOT NULL,
          z REAL NOT NULL,
          target_x REAL NOT NULL,
          target_z REAL NOT NULL,
          facing REAL NOT NULL,
          hp REAL NOT NULL,
          max_hp REAL NOT NULL,
          hunger REAL NOT NULL,
          temperature REAL NOT NULL,
          stamina REAL NOT NULL,
          active_survival_sec REAL NOT NULL,
          reputation INTEGER NOT NULL,
          tribe_id TEXT,
          tribe_role TEXT,
          in_combat_until_tick INTEGER NOT NULL,
          aggressor_until_tick INTEGER NOT NULL,
          respawn_at_tick INTEGER NOT NULL,
          respawn_grace_until_tick INTEGER NOT NULL,
          manual_sleep_requested INTEGER NOT NULL,
          retired_at_tick INTEGER,
          deaths INTEGER NOT NULL,
          kills INTEGER NOT NULL,
          agent_token_hash TEXT,
          owner_secret_hash TEXT NOT NULL,
          appearance_json TEXT NOT NULL,
          personality_json TEXT NOT NULL,
          skills_json TEXT NOT NULL,
          inventory_json TEXT NOT NULL,
          standing_orders_json TEXT NOT NULL,
          active_task_json TEXT,
          llm_config_json TEXT,
          state_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agents_continent ON agents(continent_id);

        CREATE TABLE IF NOT EXISTS agent_memories (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          tick INTEGER NOT NULL,
          day INTEGER NOT NULL,
          kind TEXT NOT NULL,
          importance INTEGER NOT NULL,
          summary TEXT NOT NULL,
          related_agent_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_agent_memories_rank
          ON agent_memories(continent_id, agent_id, importance DESC, tick DESC);

        CREATE TABLE IF NOT EXISTS agent_relationships (
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          target_agent_id TEXT NOT NULL,
          target_name TEXT NOT NULL,
          affinity INTEGER NOT NULL,
          note TEXT NOT NULL,
          updated_tick INTEGER NOT NULL,
          PRIMARY KEY (continent_id, agent_id, target_agent_id)
        );

        CREATE TABLE IF NOT EXISTS agent_whispers (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          text TEXT NOT NULL,
          created_at_tick INTEGER NOT NULL,
          delivered INTEGER NOT NULL,
          reaction TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_agent_whispers_agent
          ON agent_whispers(continent_id, agent_id, created_at_tick);

        CREATE TABLE IF NOT EXISTS resources (
          id TEXT NOT NULL,
          continent_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          gx INTEGER NOT NULL,
          gz INTEGER NOT NULL,
          x REAL NOT NULL,
          z REAL NOT NULL,
          amount INTEGER NOT NULL,
          max_amount INTEGER NOT NULL,
          biome TEXT NOT NULL,
          regen_sec REAL NOT NULL DEFAULT 0,
          PRIMARY KEY (continent_id, id)
        );
        CREATE INDEX IF NOT EXISTS idx_resources_continent ON resources(continent_id);

        CREATE TABLE IF NOT EXISTS structures (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          blueprint TEXT NOT NULL,
          gx INTEGER NOT NULL,
          gz INTEGER NOT NULL,
          x REAL NOT NULL,
          z REAL NOT NULL,
          hp REAL NOT NULL,
          max_hp REAL NOT NULL,
          owner_id TEXT NOT NULL,
          owner_name TEXT NOT NULL,
          tribe_id TEXT,
          locked INTEGER NOT NULL,
          gate_open INTEGER NOT NULL,
          lit INTEGER NOT NULL,
          fuel INTEGER NOT NULL,
          inventory_json TEXT NOT NULL,
          shop_listings_json TEXT,
          bank_state_json TEXT,
          linked_market_id TEXT,
          lien_contract_id TEXT,
          law_id TEXT,
          created_day INTEGER NOT NULL,
          last_decay_day INTEGER NOT NULL,
          extra_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_structures_continent ON structures(continent_id);

        CREATE TABLE IF NOT EXISTS loot_bags (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          x REAL NOT NULL,
          z REAL NOT NULL,
          owner_name TEXT NOT NULL,
          items_json TEXT NOT NULL,
          expires_at_tick INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_loot_bags_continent ON loot_bags(continent_id);

        CREATE TABLE IF NOT EXISTS trades (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          from_agent_id TEXT NOT NULL,
          from_agent_name TEXT NOT NULL,
          to_agent_id TEXT NOT NULL,
          give_json TEXT NOT NULL,
          want_json TEXT NOT NULL,
          created_tick INTEGER NOT NULL,
          expires_at_tick INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_trades_continent ON trades(continent_id);

        CREATE TABLE IF NOT EXISTS tribes (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          name TEXT NOT NULL,
          motto TEXT NOT NULL,
          color TEXT NOT NULL,
          leader_id TEXT NOT NULL,
          members_json TEXT NOT NULL,
          trade_tax_bps INTEGER NOT NULL,
          build_tax_silver INTEGER NOT NULL,
          created_day INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tribes_continent ON tribes(continent_id);

        CREATE TABLE IF NOT EXISTS tribe_invites (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tribe_id TEXT NOT NULL,
          tribe_name TEXT NOT NULL,
          inviter_id TEXT NOT NULL,
          inviter_name TEXT NOT NULL,
          invitee_id TEXT NOT NULL,
          created_tick INTEGER NOT NULL,
          expires_at_tick INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tribe_invites_continent ON tribe_invites(continent_id);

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
        CREATE INDEX IF NOT EXISTS idx_laws_continent ON laws(continent_id);

        CREATE TABLE IF NOT EXISTS crimes (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          perpetrator_id TEXT NOT NULL,
          perpetrator_name TEXT NOT NULL,
          victim_id TEXT,
          victim_name TEXT,
          structure_id TEXT,
          witness_ids_json TEXT NOT NULL,
          reported_by_ids_json TEXT NOT NULL,
          resolved INTEGER NOT NULL,
          x REAL NOT NULL,
          z REAL NOT NULL,
          tick INTEGER NOT NULL,
          day INTEGER NOT NULL,
          expires_at_day INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_crimes_continent ON crimes(continent_id);

        CREATE TABLE IF NOT EXISTS chronicles (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          tick INTEGER NOT NULL,
          day INTEGER NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          detail TEXT NOT NULL,
          actor_ids_json TEXT NOT NULL,
          x REAL,
          z REAL
        );
        CREATE INDEX IF NOT EXISTS idx_chronicles_order
          ON chronicles(continent_id, tick DESC, id DESC);

        -- Extension-ready tables for Steps 3b (Markets/Caravans) & 3c (Contracts)
        CREATE TABLE IF NOT EXISTS caravans (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_caravans_continent ON caravans(continent_id);

        CREATE TABLE IF NOT EXISTS market_orders (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          market_structure_id TEXT NOT NULL,
          status TEXT NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_market_orders_continent ON market_orders(continent_id);

        CREATE TABLE IF NOT EXISTS market_trades (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          market_structure_id TEXT NOT NULL,
          tick INTEGER NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_market_trades_continent ON market_trades(continent_id, tick ASC, id ASC);

        CREATE TABLE IF NOT EXISTS contracts (
          id TEXT PRIMARY KEY,
          continent_id TEXT NOT NULL,
          status TEXT NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_contracts_continent ON contracts(continent_id);
      `);

      this.db
        .prepare(
          `INSERT OR REPLACE INTO schema_migrations (version, continent_id, applied_at_tick, description)
           VALUES (?, 'system', 0, ?)`,
        )
        .run(
          CURRENT_SCHEMA_VERSION,
          'v1 initial normalized incremental schema with 3b/3c extension tables',
        );
      this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
      this.db.exec('COMMIT;');
    } catch (err: unknown) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK;');
      }
      throw err;
    }
  }

  private ensureUrbanTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS institutions (
        id TEXT NOT NULL,
        continent_id TEXT NOT NULL,
        building_id TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        treasury_silver INTEGER NOT NULL CHECK (treasury_silver >= 0),
        tax_rate_bps INTEGER NOT NULL DEFAULT 800,
        daily_subsidy_silver INTEGER NOT NULL DEFAULT 0,
        owner_agent_id TEXT,
        total_revenue_silver INTEGER NOT NULL DEFAULT 0,
        total_wages_paid_silver INTEGER NOT NULL DEFAULT 0,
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
        active_agent_ids_json TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (continent_id, id)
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
        hunger_restore REAL NOT NULL DEFAULT 0,
        hp_restore REAL NOT NULL DEFAULT 0,
        stamina_restore REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (continent_id, institution_id, item)
      );

      CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY,
        continent_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        day INTEGER NOT NULL,
        debit_account TEXT NOT NULL,
        credit_account TEXT NOT NULL,
        amount_silver INTEGER NOT NULL CHECK (amount_silver >= 0),
        tax_silver INTEGER NOT NULL DEFAULT 0,
        entry_type TEXT NOT NULL,
        memo TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_entries_order
        ON ledger_entries(continent_id, tick DESC, id DESC);

      CREATE TABLE IF NOT EXISTS news_articles (
        id TEXT PRIMARY KEY,
        continent_id TEXT NOT NULL,
        tick INTEGER NOT NULL,
        day INTEGER NOT NULL,
        author_agent_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        headline TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_news_articles_order
        ON news_articles(continent_id, tick DESC, id DESC);
    `);
  }

  private prepareStatements(): PreparedStatements {
    return {
      upsertMeta: this.db.prepare(`
        INSERT INTO world_meta (
          continent_id, tick, seed, weather, weather_until_tick, rng_state,
          event_seq, next_caravan_tick, metrics_json, extra_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id) DO UPDATE SET
          tick = excluded.tick,
          seed = excluded.seed,
          weather = excluded.weather,
          weather_until_tick = excluded.weather_until_tick,
          rng_state = excluded.rng_state,
          event_seq = excluded.event_seq,
          next_caravan_tick = excluded.next_caravan_tick,
          metrics_json = excluded.metrics_json,
          extra_json = excluded.extra_json
      `),

      upsertAgent: this.db.prepare(`
        INSERT INTO agents (
          id, continent_id, name, brain_mode, connected, status,
          x, z, target_x, target_z, facing, hp, max_hp, hunger, temperature, stamina,
          active_survival_sec, reputation, tribe_id, tribe_role,
          in_combat_until_tick, aggressor_until_tick, respawn_at_tick, respawn_grace_until_tick,
          manual_sleep_requested, retired_at_tick, deaths, kills,
          agent_token_hash, owner_secret_hash,
          appearance_json, personality_json, skills_json, inventory_json,
          standing_orders_json, active_task_json, llm_config_json, state_json
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?
        )
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          brain_mode = excluded.brain_mode,
          connected = excluded.connected,
          status = excluded.status,
          x = excluded.x,
          z = excluded.z,
          target_x = excluded.target_x,
          target_z = excluded.target_z,
          facing = excluded.facing,
          hp = excluded.hp,
          max_hp = excluded.max_hp,
          hunger = excluded.hunger,
          temperature = excluded.temperature,
          stamina = excluded.stamina,
          active_survival_sec = excluded.active_survival_sec,
          reputation = excluded.reputation,
          tribe_id = excluded.tribe_id,
          tribe_role = excluded.tribe_role,
          in_combat_until_tick = excluded.in_combat_until_tick,
          aggressor_until_tick = excluded.aggressor_until_tick,
          respawn_at_tick = excluded.respawn_at_tick,
          respawn_grace_until_tick = excluded.respawn_grace_until_tick,
          manual_sleep_requested = excluded.manual_sleep_requested,
          retired_at_tick = excluded.retired_at_tick,
          deaths = excluded.deaths,
          kills = excluded.kills,
          agent_token_hash = excluded.agent_token_hash,
          owner_secret_hash = excluded.owner_secret_hash,
          appearance_json = excluded.appearance_json,
          personality_json = excluded.personality_json,
          skills_json = excluded.skills_json,
          inventory_json = excluded.inventory_json,
          standing_orders_json = excluded.standing_orders_json,
          active_task_json = excluded.active_task_json,
          llm_config_json = excluded.llm_config_json,
          state_json = excluded.state_json
      `),
      deleteAgent: this.db.prepare('DELETE FROM agents WHERE continent_id = ? AND id = ?'),

      deleteAgentMemoriesByAgent: this.db.prepare(
        'DELETE FROM agent_memories WHERE continent_id = ? AND agent_id = ?',
      ),
      upsertAgentMemory: this.db.prepare(`
        INSERT INTO agent_memories (
          id, continent_id, agent_id, tick, day, kind, importance, summary, related_agent_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tick = excluded.tick,
          day = excluded.day,
          kind = excluded.kind,
          importance = excluded.importance,
          summary = excluded.summary,
          related_agent_id = excluded.related_agent_id
      `),

      deleteAgentRelationshipsByAgent: this.db.prepare(
        'DELETE FROM agent_relationships WHERE continent_id = ? AND agent_id = ?',
      ),
      upsertAgentRelationship: this.db.prepare(`
        INSERT INTO agent_relationships (
          continent_id, agent_id, target_agent_id, target_name, affinity, note, updated_tick
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id, agent_id, target_agent_id) DO UPDATE SET
          target_name = excluded.target_name,
          affinity = excluded.affinity,
          note = excluded.note,
          updated_tick = excluded.updated_tick
      `),

      deleteAgentWhispersByAgent: this.db.prepare(
        'DELETE FROM agent_whispers WHERE continent_id = ? AND agent_id = ?',
      ),
      upsertAgentWhisper: this.db.prepare(`
        INSERT INTO agent_whispers (
          id, continent_id, agent_id, text, created_at_tick, delivered, reaction
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          delivered = excluded.delivered,
          reaction = excluded.reaction
      `),

      upsertResource: this.db.prepare(`
        INSERT INTO resources (
          id, continent_id, kind, gx, gz, x, z, amount, max_amount, biome, regen_sec
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id, id) DO UPDATE SET
          amount = excluded.amount,
          max_amount = excluded.max_amount,
          regen_sec = excluded.regen_sec
      `),
      deleteResource: this.db.prepare('DELETE FROM resources WHERE continent_id = ? AND id = ?'),

      upsertStructure: this.db.prepare(`
        INSERT INTO structures (
          id, continent_id, blueprint, gx, gz, x, z, hp, max_hp,
          owner_id, owner_name, tribe_id, locked, gate_open, lit, fuel,
          inventory_json, shop_listings_json, bank_state_json, linked_market_id,
          lien_contract_id, law_id, created_day, last_decay_day, extra_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          hp = excluded.hp,
          max_hp = excluded.max_hp,
          owner_id = excluded.owner_id,
          owner_name = excluded.owner_name,
          tribe_id = excluded.tribe_id,
          locked = excluded.locked,
          gate_open = excluded.gate_open,
          lit = excluded.lit,
          fuel = excluded.fuel,
          inventory_json = excluded.inventory_json,
          shop_listings_json = excluded.shop_listings_json,
          bank_state_json = excluded.bank_state_json,
          linked_market_id = excluded.linked_market_id,
          lien_contract_id = excluded.lien_contract_id,
          law_id = excluded.law_id,
          last_decay_day = excluded.last_decay_day,
          extra_json = excluded.extra_json
      `),
      deleteStructure: this.db.prepare('DELETE FROM structures WHERE continent_id = ? AND id = ?'),

      upsertLootBag: this.db.prepare(`
        INSERT INTO loot_bags (id, continent_id, x, z, owner_name, items_json, expires_at_tick)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          x = excluded.x,
          z = excluded.z,
          items_json = excluded.items_json,
          expires_at_tick = excluded.expires_at_tick
      `),
      deleteLootBag: this.db.prepare('DELETE FROM loot_bags WHERE continent_id = ? AND id = ?'),

      upsertTrade: this.db.prepare(`
        INSERT INTO trades (
          id, continent_id, from_agent_id, from_agent_name, to_agent_id,
          give_json, want_json, created_tick, expires_at_tick
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          give_json = excluded.give_json,
          want_json = excluded.want_json,
          expires_at_tick = excluded.expires_at_tick
      `),
      deleteTrade: this.db.prepare('DELETE FROM trades WHERE continent_id = ? AND id = ?'),

      upsertTribe: this.db.prepare(`
        INSERT INTO tribes (
          id, continent_id, name, motto, color, leader_id,
          members_json, trade_tax_bps, build_tax_silver, created_day
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          motto = excluded.motto,
          color = excluded.color,
          leader_id = excluded.leader_id,
          members_json = excluded.members_json,
          trade_tax_bps = excluded.trade_tax_bps,
          build_tax_silver = excluded.build_tax_silver
      `),
      deleteTribe: this.db.prepare('DELETE FROM tribes WHERE continent_id = ? AND id = ?'),

      upsertTribeInvite: this.db.prepare(`
        INSERT INTO tribe_invites (
          id, continent_id, tribe_id, tribe_name, inviter_id, inviter_name,
          invitee_id, created_tick, expires_at_tick
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          expires_at_tick = excluded.expires_at_tick
      `),
      deleteTribeInvite: this.db.prepare(
        'DELETE FROM tribe_invites WHERE continent_id = ? AND id = ?',
      ),

      upsertLaw: this.db.prepare(`
        INSERT INTO laws (
          id, continent_id, structure_id, tribe_id, author_id, author_name,
          title, text, gx, gz, created_day, updated_day
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tribe_id = excluded.tribe_id,
          author_id = excluded.author_id,
          author_name = excluded.author_name,
          title = excluded.title,
          text = excluded.text,
          updated_day = excluded.updated_day
      `),
      deleteLaw: this.db.prepare('DELETE FROM laws WHERE continent_id = ? AND id = ?'),

      upsertCrime: this.db.prepare(`
        INSERT INTO crimes (
          id, continent_id, kind, perpetrator_id, perpetrator_name,
          victim_id, victim_name, structure_id, witness_ids_json, reported_by_ids_json,
          resolved, x, z, tick, day, expires_at_day
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          reported_by_ids_json = excluded.reported_by_ids_json,
          resolved = excluded.resolved
      `),
      deleteCrime: this.db.prepare('DELETE FROM crimes WHERE continent_id = ? AND id = ?'),

      insertChronicle: this.db.prepare(`
        INSERT OR IGNORE INTO chronicles (
          id, continent_id, tick, day, category, title, detail, actor_ids_json, x, z
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),

      upsertCaravan: this.db.prepare(`
        INSERT INTO caravans (id, continent_id, data_json)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json
      `),
      deleteCaravan: this.db.prepare('DELETE FROM caravans WHERE continent_id = ? AND id = ?'),

      upsertMarketOrder: this.db.prepare(`
        INSERT INTO market_orders (id, continent_id, market_structure_id, status, data_json)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          data_json = excluded.data_json
      `),
      deleteMarketOrder: this.db.prepare(
        'DELETE FROM market_orders WHERE continent_id = ? AND id = ?',
      ),

      insertMarketTrade: this.db.prepare(`
        INSERT OR IGNORE INTO market_trades (id, continent_id, market_structure_id, tick, data_json)
        VALUES (?, ?, ?, ?, ?)
      `),

      upsertContract: this.db.prepare(`
        INSERT INTO contracts (id, continent_id, status, data_json)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          data_json = excluded.data_json
      `),
      deleteContract: this.db.prepare('DELETE FROM contracts WHERE continent_id = ? AND id = ?'),

      upsertInstitution: this.db.prepare(`
        INSERT INTO institutions (
          id, continent_id, building_id, name, category, treasury_silver,
          tax_rate_bps, daily_subsidy_silver, owner_agent_id, total_revenue_silver, total_wages_paid_silver
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id, id) DO UPDATE SET
          name = excluded.name,
          category = excluded.category,
          treasury_silver = excluded.treasury_silver,
          tax_rate_bps = excluded.tax_rate_bps,
          daily_subsidy_silver = excluded.daily_subsidy_silver,
          owner_agent_id = excluded.owner_agent_id,
          total_revenue_silver = excluded.total_revenue_silver,
          total_wages_paid_silver = excluded.total_wages_paid_silver
      `),
      deleteInstitution: this.db.prepare(
        'DELETE FROM institutions WHERE continent_id = ? AND id = ?',
      ),

      upsertJobPosition: this.db.prepare(`
        INSERT INTO job_positions (
          id, continent_id, institution_id, building_id, institution_name,
          role_title, shift_wage_silver, shift_duration_ticks, output_item, output_qty,
          max_headcount, active_agent_ids_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id, id) DO UPDATE SET
          shift_wage_silver = excluded.shift_wage_silver,
          shift_duration_ticks = excluded.shift_duration_ticks,
          output_item = excluded.output_item,
          output_qty = excluded.output_qty,
          max_headcount = excluded.max_headcount,
          active_agent_ids_json = excluded.active_agent_ids_json
      `),
      deleteJobPosition: this.db.prepare(
        'DELETE FROM job_positions WHERE continent_id = ? AND id = ?',
      ),

      upsertVenueInventory: this.db.prepare(`
        INSERT INTO venue_inventories (
          continent_id, institution_id, building_id, item, label,
          stock_qty, max_stock_qty, unit_price_silver, hunger_restore, hp_restore, stamina_restore
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(continent_id, institution_id, item) DO UPDATE SET
          stock_qty = excluded.stock_qty,
          max_stock_qty = excluded.max_stock_qty,
          unit_price_silver = excluded.unit_price_silver
      `),
      deleteVenueInventory: this.db.prepare(
        'DELETE FROM venue_inventories WHERE continent_id = ? AND institution_id = ? AND item = ?',
      ),

      insertLedgerEntry: this.db.prepare(`
        INSERT OR IGNORE INTO ledger_entries (
          id, continent_id, tick, day, debit_account, credit_account, amount_silver, tax_silver, entry_type, memo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),

      insertNewsArticle: this.db.prepare(`
        INSERT OR IGNORE INTO news_articles (
          id, continent_id, tick, day, author_agent_id, author_name, headline, body, category
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
    };
  }

  private bindWorldMeta(continentId: string, state: WorldRuntimeState): void {
    const extra: PersistedWorldMeta['extra'] = {
      lastProcessedDay: state.lastProcessedDay,
      blizzardOccurredOnDay: state.blizzardOccurredOnDay,
      orderEscrow: Object.fromEntries(state.orderEscrow.entries()),
      marketClaims: Object.fromEntries(state.marketClaims.entries()),
      contractEscrow: Object.fromEntries(state.contractEscrow.entries()),
      recentMoments: state.recentCitizenMoments,
    };
    this.stmts.upsertMeta.run(
      continentId,
      state.tick,
      state.config.seed,
      state.weather,
      state.weatherUntilTick,
      state.rng.getState(),
      state.eventSeq,
      state.nextCaravanTick,
      JSON.stringify(state.metrics),
      JSON.stringify(extra),
    );
  }

  private bindAgentRow(continentId: string, agent: ServerAgentRecord): void {
    const stateJson: PersistedAgentStateJson = {
      path: agent.path,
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
      wantedKillRewardDays: agent.wantedKillRewardDays,
      dailyTradeRepPairs: agent.dailyTradeRepPairs,
      dailySocialPairs: agent.dailySocialPairs,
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
      recentThoughts: agent.recentThoughts,
      lastWhisperTick: agent.lastWhisperTick,
      eventInbox: agent.eventInbox,
      shortTermSpeech: agent.shortTermSpeech,
      wakeHistory: agent.wakeHistory,
      urgentWakeRequested: agent.urgentWakeRequested,
      circuitBreakerActive: agent.circuitBreakerActive,
      createdDay: agent.createdDay,
    };

    this.stmts.upsertAgent.run(
      agent.id,
      continentId,
      agent.name,
      agent.brainMode,
      agent.connected ? 1 : 0,
      agent.status,
      agent.x,
      agent.z,
      agent.targetX,
      agent.targetZ,
      agent.facing,
      agent.hp,
      agent.maxHp,
      agent.hunger,
      agent.temperature,
      agent.stamina,
      agent.activeSurvivalSec,
      agent.reputation,
      agent.tribeId,
      agent.tribeRole,
      agent.inCombatUntilTick,
      agent.aggressorUntilTick,
      agent.respawnAtTick,
      agent.respawnGraceUntilTick,
      agent.manualSleepRequested ? 1 : 0,
      agent.retiredAtTick,
      agent.deaths,
      agent.kills,
      agent.agentTokenHash,
      agent.ownerSecretHash,
      JSON.stringify(agent.appearance),
      JSON.stringify(agent.personality),
      JSON.stringify(agent.skills),
      JSON.stringify(agent.inventory),
      JSON.stringify(agent.standingOrders),
      agent.activeTask ? JSON.stringify(agent.activeTask) : null,
      agent.llmConfig ? JSON.stringify(agent.llmConfig) : null,
      JSON.stringify(stateJson),
    );
  }

  private syncSingleAgentMemories(continentId: string, agent: ServerAgentRecord): void {
    this.stmts.deleteAgentMemoriesByAgent.run(continentId, agent.id);
    for (const mem of agent.memories) {
      this.stmts.upsertAgentMemory.run(
        mem.id,
        continentId,
        agent.id,
        mem.tick,
        mem.day,
        mem.kind,
        mem.importance,
        mem.summary,
        mem.relatedAgentId ?? null,
      );
    }
  }

  private syncSingleAgentRelationships(continentId: string, agent: ServerAgentRecord): void {
    this.stmts.deleteAgentRelationshipsByAgent.run(continentId, agent.id);
    for (const rel of agent.relationships.values()) {
      this.stmts.upsertAgentRelationship.run(
        continentId,
        agent.id,
        rel.targetAgentId,
        rel.targetName,
        rel.affinity,
        rel.note,
        rel.updatedTick,
      );
    }
  }

  private syncSingleAgentWhispers(continentId: string, agent: ServerAgentRecord): void {
    this.stmts.deleteAgentWhispersByAgent.run(continentId, agent.id);
    for (const w of agent.whispers) {
      this.stmts.upsertAgentWhisper.run(
        w.id,
        continentId,
        agent.id,
        w.text,
        w.createdAtTick,
        w.delivered ? 1 : 0,
        w.reaction ?? null,
      );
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
      throw new Error('SqliteWorldStorage is closed.');
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      // Flush all pending dirty entities atomically in the SAME transaction before writing world_meta!
      if (dirty.hasChanges()) {
        this.applyDirtyEntitiesInTx(continentId, state, dirty);
      }
      this.bindWorldMeta(continentId, state);
      this.bindAgentRow(continentId, agent);
      if (agent.memories.length > 0) {
        this.syncSingleAgentMemories(continentId, agent);
      }
      if (agent.relationships.size > 0) {
        this.syncSingleAgentRelationships(continentId, agent);
      }
      if (agent.whispers.length > 0) {
        this.syncSingleAgentWhispers(continentId, agent);
      }
      if (chronicle) {
        this.stmts.insertChronicle.run(
          chronicle.id,
          continentId,
          chronicle.tick,
          chronicle.day,
          chronicle.category,
          chronicle.title,
          chronicle.detail,
          JSON.stringify(chronicle.actorIds),
          chronicle.x ?? null,
          chronicle.z ?? null,
        );
      }
      this.db.exec('COMMIT;');
    } catch (err: unknown) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK;');
      }
      throw err;
    }
  }

  flushDirty(continentId: string, state: WorldRuntimeState, dirty: DirtyTracker): void {
    if (this.closed) {
      throw new Error('SqliteWorldStorage is closed.');
    }
    if (!dirty.hasChanges()) {
      return;
    }

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      if (dirty.meta) {
        this.bindWorldMeta(continentId, state);
      }
      this.applyDirtyEntitiesInTx(continentId, state, dirty);
      this.db.exec('COMMIT;');
    } catch (err: unknown) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK;');
      }
      throw err;
    }
  }

  private applyDirtyEntitiesInTx(
    continentId: string,
    state: WorldRuntimeState,
    dirty: DirtyTracker,
  ): void {
    // Agents
    for (const id of dirty.buckets.agents.remove) {
      this.stmts.deleteAgent.run(continentId, id);
    }
    for (const id of dirty.buckets.agents.upsert) {
      const agent = state.agents.get(id);
      if (agent) {
        this.bindAgentRow(continentId, agent);
      }
    }

    // Normalized agent sub-tables (only touched for specifically dirtied agent IDs)
    for (const agentId of dirty.buckets.agentMemories.remove) {
      this.stmts.deleteAgentMemoriesByAgent.run(continentId, agentId);
    }
    for (const agentId of dirty.buckets.agentMemories.upsert) {
      const agent = state.agents.get(agentId);
      if (agent) this.syncSingleAgentMemories(continentId, agent);
    }

    for (const agentId of dirty.buckets.agentRelationships.remove) {
      this.stmts.deleteAgentRelationshipsByAgent.run(continentId, agentId);
    }
    for (const agentId of dirty.buckets.agentRelationships.upsert) {
      const agent = state.agents.get(agentId);
      if (agent) this.syncSingleAgentRelationships(continentId, agent);
    }

    for (const agentId of dirty.buckets.agentWhispers.remove) {
      this.stmts.deleteAgentWhispersByAgent.run(continentId, agentId);
    }
    for (const agentId of dirty.buckets.agentWhispers.upsert) {
      const agent = state.agents.get(agentId);
      if (agent) this.syncSingleAgentWhispers(continentId, agent);
    }

    // Resources
    for (const id of dirty.buckets.resources.remove) {
      this.stmts.deleteResource.run(continentId, id);
    }
    for (const id of dirty.buckets.resources.upsert) {
      const node = state.resources.get(id);
      if (node) {
        this.stmts.upsertResource.run(
          node.id,
          continentId,
          node.kind,
          node.gx,
          node.gz,
          node.x,
          node.z,
          node.amount,
          node.maxAmount,
          node.biome,
          node.regenSec,
        );
      }
    }

    // Structures
    for (const id of dirty.buckets.structures.remove) {
      this.stmts.deleteStructure.run(continentId, id);
    }
    for (const id of dirty.buckets.structures.upsert) {
      const s = state.structures.get(id);
      if (s) {
        const extra = state.structureExtra.get(id) ?? {
          campfireBurnSec: 0,
          farmGrowSec: 0,
          lastTowerFireTick: -1000,
        };
        this.stmts.upsertStructure.run(
          s.id,
          continentId,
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
          s.locked ? 1 : 0,
          s.gateOpen ? 1 : 0,
          s.lit ? 1 : 0,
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
        );
      }
    }

    // Loot bags
    for (const id of dirty.buckets.lootBags.remove) {
      this.stmts.deleteLootBag.run(continentId, id);
    }
    for (const id of dirty.buckets.lootBags.upsert) {
      const bag = state.lootBags.get(id);
      if (bag) {
        this.stmts.upsertLootBag.run(
          bag.id,
          continentId,
          bag.x,
          bag.z,
          bag.ownerName,
          JSON.stringify(bag.items),
          bag.expiresAtTick,
        );
      }
    }

    // Trades
    for (const id of dirty.buckets.trades.remove) {
      this.stmts.deleteTrade.run(continentId, id);
    }
    for (const id of dirty.buckets.trades.upsert) {
      const trade = state.trades.get(id);
      if (trade) {
        this.stmts.upsertTrade.run(
          trade.id,
          continentId,
          trade.fromAgentId,
          trade.fromAgentName,
          trade.toAgentId,
          JSON.stringify(trade.give),
          JSON.stringify(trade.want),
          trade.createdTick,
          trade.expiresAtTick,
        );
      }
    }

    // Tribes
    for (const id of dirty.buckets.tribes.remove) {
      this.stmts.deleteTribe.run(continentId, id);
    }
    for (const id of dirty.buckets.tribes.upsert) {
      const tribe = state.tribes.get(id);
      if (tribe) {
        this.stmts.upsertTribe.run(
          tribe.id,
          continentId,
          tribe.name,
          tribe.motto,
          tribe.color,
          tribe.leaderId,
          JSON.stringify(tribe.members),
          tribe.tradeTaxBps,
          tribe.buildTaxSilver,
          tribe.createdDay,
        );
      }
    }

    // Tribe invites
    for (const id of dirty.buckets.tribeInvites.remove) {
      this.stmts.deleteTribeInvite.run(continentId, id);
    }
    for (const id of dirty.buckets.tribeInvites.upsert) {
      const inv = state.tribeInvites.get(id);
      if (inv) {
        this.stmts.upsertTribeInvite.run(
          inv.id,
          continentId,
          inv.tribeId,
          inv.tribeName,
          inv.inviterId,
          inv.inviterName,
          inv.inviteeId,
          inv.createdTick,
          inv.expiresAtTick,
        );
      }
    }

    // Laws
    for (const id of dirty.buckets.laws.remove) {
      this.stmts.deleteLaw.run(continentId, id);
    }
    for (const id of dirty.buckets.laws.upsert) {
      const law = state.laws.get(id);
      if (law) {
        this.stmts.upsertLaw.run(
          law.id,
          continentId,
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
        );
      }
    }

    // Crimes
    for (const id of dirty.buckets.crimes.remove) {
      this.stmts.deleteCrime.run(continentId, id);
    }
    for (const id of dirty.buckets.crimes.upsert) {
      const crime = state.crimes.get(id);
      if (crime) {
        this.stmts.upsertCrime.run(
          crime.id,
          continentId,
          crime.kind,
          crime.perpetratorId,
          crime.perpetratorName,
          crime.victimId,
          crime.victimName,
          crime.structureId,
          JSON.stringify(crime.witnessIds),
          JSON.stringify(crime.reportedByIds),
          crime.resolved ? 1 : 0,
          crime.x,
          crime.z,
          crime.tick,
          crime.day,
          crime.expiresAtDay,
        );
      }
    }

    // Append-only chronicles (NEVER truncated!)
    for (const entry of dirty.newChronicles) {
      this.stmts.insertChronicle.run(
        entry.id,
        continentId,
        entry.tick,
        entry.day,
        entry.category,
        entry.title,
        entry.detail,
        JSON.stringify(entry.actorIds),
        entry.x ?? null,
        entry.z ?? null,
      );
    }

    // Extension tables (3b/3c)
    for (const id of dirty.buckets.caravans.remove) {
      this.stmts.deleteCaravan.run(continentId, id);
    }
    for (const id of dirty.buckets.caravans.upsert) {
      const caravan = state.caravans.get(id);
      if (caravan) {
        this.stmts.upsertCaravan.run(caravan.id, continentId, JSON.stringify(caravan));
      }
    }

    for (const id of dirty.buckets.marketOrders.remove) {
      this.stmts.deleteMarketOrder.run(continentId, id);
    }
    for (const id of dirty.buckets.marketOrders.upsert) {
      const order = state.marketOrders.get(id);
      if (order) {
        this.stmts.upsertMarketOrder.run(
          order.id,
          continentId,
          order.marketStructureId,
          order.status,
          JSON.stringify(order),
        );
      }
    }

    for (const trade of dirty.newMarketTrades) {
      this.stmts.insertMarketTrade.run(
        trade.id,
        continentId,
        trade.marketStructureId,
        trade.tick,
        JSON.stringify(trade),
      );
    }

    for (const id of dirty.buckets.contracts.remove) {
      this.stmts.deleteContract.run(continentId, id);
    }
    for (const id of dirty.buckets.contracts.upsert) {
      const contract = state.contracts.get(id);
      if (contract) {
        this.stmts.upsertContract.run(
          contract.id,
          continentId,
          contract.status,
          JSON.stringify(contract),
        );
      }
    }

    // Urban economy & media tables
    for (const id of dirty.buckets.institutions.remove) {
      this.stmts.deleteInstitution.run(continentId, id);
    }
    for (const id of dirty.buckets.institutions.upsert) {
      const inst = state.institutions.get(id);
      if (inst) {
        this.stmts.upsertInstitution.run(
          inst.id,
          continentId,
          inst.buildingId,
          inst.name,
          inst.category,
          inst.treasurySilver,
          inst.taxRateBps,
          inst.dailySubsidySilver,
          inst.ownerAgentId,
          inst.totalRevenueSilver,
          inst.totalWagesPaidSilver,
        );
      }
    }

    for (const id of dirty.buckets.jobPositions.remove) {
      this.stmts.deleteJobPosition.run(continentId, id);
    }
    for (const id of dirty.buckets.jobPositions.upsert) {
      const job = state.jobPositions.get(id);
      if (job) {
        this.stmts.upsertJobPosition.run(
          job.id,
          continentId,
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
        );
      }
    }

    for (const key of dirty.buckets.venueInventories.remove) {
      const [instId, itemCode] = key.split(':');
      if (instId && itemCode) {
        this.stmts.deleteVenueInventory.run(continentId, instId, itemCode);
      }
    }
    for (const key of dirty.buckets.venueInventories.upsert) {
      const inv = state.venueInventories.get(key);
      if (inv) {
        this.stmts.upsertVenueInventory.run(
          continentId,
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
        );
      }
    }

    for (const entry of dirty.newLedgerEntries) {
      this.stmts.insertLedgerEntry.run(
        entry.id,
        continentId,
        entry.tick,
        entry.day,
        entry.debitAccount,
        entry.creditAccount,
        entry.amountSilver,
        entry.taxSilver,
        entry.entryType,
        entry.memo,
      );
    }

    for (const article of dirty.newNewsArticles) {
      this.stmts.insertNewsArticle.run(
        article.id,
        continentId,
        article.tick,
        article.day,
        article.authorAgentId,
        article.authorName,
        article.headline,
        article.body,
        article.category,
      );
    }
  }

  loadWorld(continentId: string): LoadedWorldSnapshot | null {
    if (this.closed) {
      throw new Error('SqliteWorldStorage is closed.');
    }
    const metaRow = this.db
      .prepare('SELECT * FROM world_meta WHERE continent_id = ?')
      .get(continentId) as SqlRow | undefined;

    if (!metaRow) {
      return null;
    }

    const meta: PersistedWorldMeta = {
      continentId: asString(metaRow.continent_id, continentId),
      tick: asNumber(metaRow.tick, 0),
      seed: asNumber(metaRow.seed, 20260401),
      weather: asString(metaRow.weather, 'clear') as WeatherType,
      weatherUntilTick: asNumber(metaRow.weather_until_tick, 1400),
      rngState: asNumber(metaRow.rng_state, 0),
      eventSeq: asNumber(metaRow.event_seq, 0),
      nextCaravanTick: asNumber(metaRow.next_caravan_tick, 0),
      metrics: parseJson<WorldMetrics>(metaRow.metrics_json, createEmptyWorldMetrics()),
      extra: parseJson<PersistedWorldMeta['extra']>(metaRow.extra_json, {}),
    };

    // Preload normalized agent sub-tables grouped by agent_id
    const memoriesByAgent = new Map<string, MemoryEntry[]>();
    const memRows = this.db
      .prepare(
        'SELECT * FROM agent_memories WHERE continent_id = ? ORDER BY importance DESC, tick DESC',
      )
      .all(continentId) as SqlRow[];
    for (const row of memRows) {
      const agentId = asString(row.agent_id);
      const list = memoriesByAgent.get(agentId) ?? [];
      const related = asNullableString(row.related_agent_id);
      list.push({
        id: asString(row.id),
        tick: asNumber(row.tick),
        day: asNumber(row.day, 1),
        kind: asString(row.kind, 'observation') as MemoryKind,
        importance: asNumber(row.importance, 1),
        summary: asString(row.summary),
        ...(related !== null ? { relatedAgentId: related } : {}),
      });
      memoriesByAgent.set(agentId, list);
    }

    const relsByAgent = new Map<string, Map<string, RelationshipEntry>>();
    const relRows = this.db
      .prepare('SELECT * FROM agent_relationships WHERE continent_id = ?')
      .all(continentId) as SqlRow[];
    for (const row of relRows) {
      const agentId = asString(row.agent_id);
      const map = relsByAgent.get(agentId) ?? new Map<string, RelationshipEntry>();
      const targetId = asString(row.target_agent_id);
      map.set(targetId, {
        targetAgentId: targetId,
        targetName: asString(row.target_name),
        affinity: asNumber(row.affinity),
        note: asString(row.note),
        updatedTick: asNumber(row.updated_tick),
      });
      relsByAgent.set(agentId, map);
    }

    const whispersByAgent = new Map<string, WhisperEntry[]>();
    const whisperRows = this.db
      .prepare('SELECT * FROM agent_whispers WHERE continent_id = ? ORDER BY created_at_tick ASC')
      .all(continentId) as SqlRow[];
    for (const row of whisperRows) {
      const agentId = asString(row.agent_id);
      const list = whispersByAgent.get(agentId) ?? [];
      const reaction = asNullableString(row.reaction);
      list.push({
        id: asString(row.id),
        text: asString(row.text),
        createdAtTick: asNumber(row.created_at_tick),
        delivered: asNumber(row.delivered) === 1,
        ...(reaction !== null ? { reaction } : {}),
      });
      whispersByAgent.set(agentId, list);
    }

    const agentRows = this.db
      .prepare('SELECT * FROM agents WHERE continent_id = ?')
      .all(continentId) as SqlRow[];

    const agents: ServerAgentRecord[] = agentRows.map((row) => {
      const id = asString(row.id);
      const name = asString(row.name);
      const st = parseJson<Partial<PersistedAgentStateJson>>(row.state_json, {});
      return {
        id,
        name,
        normalizedName: normalizeNameForUniqueness(name),
        brainMode: asString(row.brain_mode, 'hosted_heuristic') as BrainMode,
        connected: asNumber(row.connected) === 1,
        agentTokenHash: asNullableString(row.agent_token_hash),
        ownerSecretHash: asString(row.owner_secret_hash),
        llmConfig: parseJson<EncryptedLlmConfig | null>(row.llm_config_json, null),
        circuitBreakerActive: st.circuitBreakerActive ?? false,
        retiredAtTick: asNullableNumber(row.retired_at_tick),

        x: asNumber(row.x),
        z: asNumber(row.z),
        targetX: asNumber(row.target_x),
        targetZ: asNumber(row.target_z),
        path: st.path ?? [],
        facing: asNumber(row.facing),
        moveSpeed: st.moveSpeed ?? 2.8,

        status: asString(row.status, 'awake') as AgentStatus,
        hp: asNumber(row.hp, 100),
        maxHp: asNumber(row.max_hp, 100),
        hunger: asNumber(row.hunger, 100),
        temperature: asNumber(row.temperature, 37),
        stamina: asNumber(row.stamina, 100),
        foodWarmthBonus: st.foodWarmthBonus ?? 0,
        foodWarmthUntilTick: st.foodWarmthUntilTick ?? 0,
        blizzardArmorWearSec: st.blizzardArmorWearSec ?? 0,
        activeSurvivalSec: asNumber(row.active_survival_sec, 0),
        respawnAtTick: asNumber(row.respawn_at_tick, 0),
        respawnGraceUntilTick: asNumber(row.respawn_grace_until_tick, 0),
        manualSleepRequested: asNumber(row.manual_sleep_requested) === 1,
        autoWakeAtTick: st.autoWakeAtTick ?? null,
        wasAfkSleeping: st.wasAfkSleeping ?? false,
        sleepStructureId: st.sleepStructureId ?? null,
        lastManualActionTick: st.lastManualActionTick ?? 0,
        offlineSinceTick: st.offlineSinceTick ?? null,

        inCombatUntilTick: asNumber(row.in_combat_until_tick, 0),
        aggressorUntilTick: asNumber(row.aggressor_until_tick, 0),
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
        deaths: asNumber(row.deaths, 0),
        kills: asNumber(row.kills, 0),
        reputation: asNumber(row.reputation, 0),
        wantedKillRewardDays: st.wantedKillRewardDays ?? {},
        dailyTradeRepPairs: st.dailyTradeRepPairs ?? {},
        dailySocialPairs: st.dailySocialPairs ?? {},
        insideBuildingId: st.insideBuildingId ?? null,
        homeBuildingId: st.homeBuildingId ?? null,
        workBuildingId: st.workBuildingId ?? null,
        institutionId: st.institutionId ?? null,
        jobId: st.jobId ?? null,
        occupation: st.occupation ?? '',
        shiftWageSilver: st.shiftWageSilver ?? 0,
        lastShiftTick: st.lastShiftTick ?? -10000,
        shiftsCompleted: st.shiftsCompleted ?? 0,
        dailyPlan: st.dailyPlan ?? '',

        skills: parseJson<AgentSkills>(row.skills_json, createInitialSkills()),
        inventory: parseJson<InventorySlot[]>(row.inventory_json, []),
        equippedWeaponSlotId: st.equippedWeaponSlotId ?? null,
        equippedWeapon: st.equippedWeapon ?? null,
        equippedArmorSlotId: st.equippedArmorSlotId ?? null,
        equippedArmor: st.equippedArmor ?? null,
        equippedToolSlotId: st.equippedToolSlotId ?? null,
        equippedTool: st.equippedTool ?? null,
        activeTask: parseJson<ChannelingActionState | null>(row.active_task_json, null),
        standingOrders: parseJson<StandingOrders>(row.standing_orders_json, {
          ...DEFAULT_STANDING_ORDERS,
        }),
        currentAction: st.currentAction ?? '',

        tribeId: asNullableString(row.tribe_id),
        tribeRole: asNullableString(row.tribe_role) as TribeRole | null,
        appearance: parseJson<AgentAppearance>(row.appearance_json, {
          skinColor: '#e8c39e',
          hairColor: '#3b2f2f',
          outfitColor: '#4b6b8a',
          cloakColor: '#8c3b2b',
          accentStyle: 'scarf',
        }),
        personality: enrichCitizenPersonality(
          id,
          name,
          parseJson<AgentPersonality>(row.personality_json, {
            archetype: '星城居民',
            temperament: '沉着务实',
            traits: ['谨慎'],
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
    });

    const resources: ServerResourceNode[] = (
      this.db.prepare('SELECT * FROM resources WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      kind: asString(row.kind) as ResourceKind,
      gx: asNumber(row.gx),
      gz: asNumber(row.gz),
      x: asNumber(row.x),
      z: asNumber(row.z),
      amount: asNumber(row.amount),
      maxAmount: asNumber(row.max_amount),
      biome: asString(row.biome) as BiomeType,
      regenSec: asNumber(row.regen_sec, 0),
    }));

    const structures: Array<{ entity: StructureEntity; extra: StructureExtraState }> = (
      this.db
        .prepare('SELECT * FROM structures WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => {
      const shopListings = parseJson<ShopListing[] | null>(row.shop_listings_json, null);
      const bankState = parseJson<BankState | null>(row.bank_state_json, null);
      const entity: StructureEntity = {
        id: asString(row.id),
        blueprint: asString(row.blueprint) as BlueprintId,
        gx: asNumber(row.gx),
        gz: asNumber(row.gz),
        x: asNumber(row.x),
        z: asNumber(row.z),
        hp: asNumber(row.hp),
        maxHp: asNumber(row.max_hp),
        ownerId: asString(row.owner_id),
        ownerName: asString(row.owner_name),
        tribeId: asNullableString(row.tribe_id),
        locked: asNumber(row.locked) === 1,
        gateOpen: asNumber(row.gate_open) === 1,
        lit: asNumber(row.lit) === 1,
        fuel: asNumber(row.fuel),
        inventory: parseJson<InventorySlot[]>(row.inventory_json, []),
        ...(shopListings !== null ? { shopListings } : {}),
        ...(bankState !== null ? { bankState } : {}),
        linkedMarketId: asNullableString(row.linked_market_id),
        lienContractId: asNullableString(row.lien_contract_id),
        lawId: asNullableString(row.law_id),
        createdDay: asNumber(row.created_day, 1),
        lastDecayDay: asNumber(row.last_decay_day, 1),
      };
      const extra = parseJson<StructureExtraState>(row.extra_json, {
        campfireBurnSec: 0,
        farmGrowSec: 0,
        lastTowerFireTick: -1000,
      });
      return { entity, extra };
    });

    const lootBags: LootBagEntity[] = (
      this.db.prepare('SELECT * FROM loot_bags WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      x: asNumber(row.x),
      z: asNumber(row.z),
      ownerName: asString(row.owner_name),
      items: parseJson<InventorySlot[]>(row.items_json, []),
      expiresAtTick: asNumber(row.expires_at_tick),
    }));

    const trades: TradeOfferEntity[] = (
      this.db.prepare('SELECT * FROM trades WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      fromAgentId: asString(row.from_agent_id),
      fromAgentName: asString(row.from_agent_name),
      toAgentId: asString(row.to_agent_id),
      give: parseJson<TradeBundleItem[]>(row.give_json, []),
      want: parseJson<TradeBundleItem[]>(row.want_json, []),
      createdTick: asNumber(row.created_tick),
      expiresAtTick: asNumber(row.expires_at_tick),
    }));

    const tribes: TribeEntity[] = (
      this.db.prepare('SELECT * FROM tribes WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      name: asString(row.name),
      motto: asString(row.motto),
      color: asString(row.color),
      leaderId: asString(row.leader_id),
      members: parseJson<TribeMemberEntry[]>(row.members_json, []),
      tradeTaxBps: asNumber(row.trade_tax_bps),
      buildTaxSilver: asNumber(row.build_tax_silver),
      createdDay: asNumber(row.created_day, 1),
    }));

    const tribeInvites: TribeInvite[] = (
      this.db
        .prepare('SELECT * FROM tribe_invites WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      tribeId: asString(row.tribe_id),
      tribeName: asString(row.tribe_name),
      inviterId: asString(row.inviter_id),
      inviterName: asString(row.inviter_name),
      inviteeId: asString(row.invitee_id),
      createdTick: asNumber(row.created_tick),
      expiresAtTick: asNumber(row.expires_at_tick),
    }));

    const laws: LawEntity[] = (
      this.db.prepare('SELECT * FROM laws WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      structureId: asString(row.structure_id),
      tribeId: asNullableString(row.tribe_id),
      authorId: asString(row.author_id),
      authorName: asString(row.author_name),
      title: asString(row.title),
      text: asString(row.text),
      gx: asNumber(row.gx),
      gz: asNumber(row.gz),
      createdDay: asNumber(row.created_day, 1),
      updatedDay: asNumber(row.updated_day, 1),
    }));

    const crimes: CrimeRecord[] = (
      this.db.prepare('SELECT * FROM crimes WHERE continent_id = ?').all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      kind: asString(row.kind) as CrimeKind,
      perpetratorId: asString(row.perpetrator_id),
      perpetratorName: asString(row.perpetrator_name),
      victimId: asNullableString(row.victim_id),
      victimName: asNullableString(row.victim_name),
      structureId: asNullableString(row.structure_id),
      witnessIds: parseJson<string[]>(row.witness_ids_json, []),
      reportedByIds: parseJson<string[]>(row.reported_by_ids_json, []),
      resolved: asNumber(row.resolved) === 1,
      x: asNumber(row.x),
      z: asNumber(row.z),
      tick: asNumber(row.tick),
      day: asNumber(row.day, 1),
      expiresAtDay: asNumber(row.expires_at_day, 3),
    }));

    // Load newest 200 chronicles into memory cache (chronicles table keeps full append-only history!)
    const chronicleRows = this.db
      .prepare(
        'SELECT * FROM chronicles WHERE continent_id = ? ORDER BY tick DESC, id DESC LIMIT 200',
      )
      .all(continentId) as SqlRow[];
    const chronicles: ChronicleEntry[] = chronicleRows
      .map((row): ChronicleEntry => {
        const x = asNullableNumber(row.x);
        const z = asNullableNumber(row.z);
        return {
          id: asString(row.id),
          tick: asNumber(row.tick),
          day: asNumber(row.day, 1),
          category: asString(row.category) as ChronicleCategory,
          title: asString(row.title),
          detail: asString(row.detail),
          actorIds: parseJson<string[]>(row.actor_ids_json, []),
          ...(x !== null ? { x } : {}),
          ...(z !== null ? { z } : {}),
        };
      })
      .reverse();

    const caravans: CaravanEntity[] = (
      this.db
        .prepare('SELECT data_json FROM caravans WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => parseJson<CaravanEntity>(row.data_json, {} as CaravanEntity));

    const marketOrders: MarketOrder[] = (
      this.db
        .prepare(
          `SELECT data_json FROM market_orders
           WHERE continent_id = ?
             AND (status = 'open' OR id IN (
               SELECT id FROM market_orders WHERE continent_id = ? ORDER BY id DESC LIMIT 500
             ))`,
        )
        .all(continentId, continentId) as SqlRow[]
    ).map((row) => parseJson<MarketOrder>(row.data_json, {} as MarketOrder));

    const marketTrades: MarketTradeRecord[] = (
      this.db
        .prepare(
          `SELECT data_json FROM (
             SELECT tick, id, data_json FROM market_trades
             WHERE continent_id = ?
             ORDER BY tick DESC, id DESC
             LIMIT 1000
           ) ORDER BY tick ASC, id ASC`,
        )
        .all(continentId) as SqlRow[]
    ).map((row) => parseJson<MarketTradeRecord>(row.data_json, {} as MarketTradeRecord));

    const contracts: ContractEntity[] = (
      this.db
        .prepare('SELECT data_json FROM contracts WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => parseJson<ContractEntity>(row.data_json, {} as ContractEntity));

    const institutions: Array<Omit<UrbanInstitutionSummary, 'inventory'>> = (
      this.db
        .prepare('SELECT * FROM institutions WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      buildingId: asString(row.building_id),
      name: asString(row.name),
      category: asString(row.category, 'food_retail') as UrbanInstitutionCategory,
      treasurySilver: asNumber(row.treasury_silver, 0),
      taxRateBps: asNumber(row.tax_rate_bps, 800),
      dailySubsidySilver: asNumber(row.daily_subsidy_silver, 0),
      ownerAgentId: asNullableString(row.owner_agent_id),
      totalRevenueSilver: asNumber(row.total_revenue_silver, 0),
      totalWagesPaidSilver: asNumber(row.total_wages_paid_silver, 0),
    }));

    const jobPositions: UrbanJobPosition[] = (
      this.db
        .prepare('SELECT * FROM job_positions WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => ({
      id: asString(row.id),
      institutionId: asString(row.institution_id),
      buildingId: asString(row.building_id),
      institutionName: asString(row.institution_name),
      roleTitle: asString(row.role_title),
      shiftWageSilver: asNumber(row.shift_wage_silver, 0),
      shiftDurationTicks: asNumber(row.shift_duration_ticks, 60),
      outputItem: asNullableString(row.output_item) as UrbanItemCode | null,
      outputQty: asNumber(row.output_qty, 0),
      maxHeadcount: asNumber(row.max_headcount, 2),
      activeAgentIds: parseJson<string[]>(row.active_agent_ids_json, []),
    }));

    const venueInventories: UrbanVenueInventoryItem[] = (
      this.db
        .prepare('SELECT * FROM venue_inventories WHERE continent_id = ?')
        .all(continentId) as SqlRow[]
    ).map((row) => ({
      institutionId: asString(row.institution_id),
      buildingId: asString(row.building_id),
      item: asString(row.item) as UrbanItemCode,
      label: asString(row.label),
      stockQty: asNumber(row.stock_qty, 0),
      maxStockQty: asNumber(row.max_stock_qty, 50),
      unitPriceSilver: asNumber(row.unit_price_silver, 1),
      hungerRestore: asNumber(row.hunger_restore, 0),
      hpRestore: asNumber(row.hp_restore, 0),
      staminaRestore: asNumber(row.stamina_restore, 0),
    }));

    const ledgerEntries: UrbanLedgerEntry[] = (
      this.db
        .prepare(
          'SELECT * FROM ledger_entries WHERE continent_id = ? ORDER BY tick DESC, id DESC LIMIT 120',
        )
        .all(continentId) as SqlRow[]
    )
      .map((row) => ({
        id: asString(row.id),
        tick: asNumber(row.tick),
        day: asNumber(row.day, 1),
        debitAccount: asString(row.debit_account),
        creditAccount: asString(row.credit_account),
        amountSilver: asNumber(row.amount_silver),
        taxSilver: asNumber(row.tax_silver),
        entryType: asString(row.entry_type, 'purchase') as UrbanLedgerEntry['entryType'],
        memo: asString(row.memo),
      }))
      .reverse();

    const newsArticles: UrbanNewsArticle[] = (
      this.db
        .prepare(
          'SELECT * FROM news_articles WHERE continent_id = ? ORDER BY tick DESC, id DESC LIMIT 40',
        )
        .all(continentId) as SqlRow[]
    )
      .map((row) => ({
        id: asString(row.id),
        tick: asNumber(row.tick),
        day: asNumber(row.day, 1),
        authorAgentId: asString(row.author_agent_id),
        authorName: asString(row.author_name),
        headline: asString(row.headline),
        body: asString(row.body),
        category: asString(row.category, 'social') as UrbanNewsArticle['category'],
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

  queryChronicles(
    continentId: string,
    options: { cursor?: string; limit?: number } = {},
  ): ChronicleEntry[] {
    if (this.closed) {
      throw new Error('SqliteWorldStorage is closed.');
    }
    const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 50)));
    const rows = options.cursor
      ? (this.db
          .prepare(
            `SELECT * FROM chronicles
             WHERE continent_id = ? AND id < ?
             ORDER BY id DESC
             LIMIT ?`,
          )
          .all(continentId, options.cursor, limit) as SqlRow[])
      : (this.db
          .prepare(
            `SELECT * FROM chronicles
             WHERE continent_id = ?
             ORDER BY id DESC
             LIMIT ?`,
          )
          .all(continentId, limit) as SqlRow[]);

    return rows.map((row): ChronicleEntry => {
      const x = asNullableNumber(row.x);
      const z = asNullableNumber(row.z);
      return {
        id: asString(row.id),
        tick: asNumber(row.tick),
        day: asNumber(row.day, 1),
        category: asString(row.category) as ChronicleCategory,
        title: asString(row.title),
        detail: asString(row.detail),
        actorIds: parseJson<string[]>(row.actor_ids_json, []),
        ...(x !== null ? { x } : {}),
        ...(z !== null ? { z } : {}),
      };
    });
  }

  countTotalChronicles(continentId: string): number {
    if (this.closed) {
      throw new Error('SqliteWorldStorage is closed.');
    }
    const row = this.db
      .prepare('SELECT COUNT(*) as cnt FROM chronicles WHERE continent_id = ?')
      .get(continentId) as SqlRow | undefined;
    return asNumber(row?.cnt, 0);
  }

  async querySemanticMemories(
    continentId: string,
    agentId: string,
    queryText: string,
    limit = 6,
  ): Promise<MemoryEntry[]> {
    if (this.closed) return [];
    const rows = this.db
      .prepare('SELECT * FROM agent_memories WHERE continent_id = ? AND agent_id = ?')
      .all(continentId, agentId) as SqlRow[];
    if (rows.length === 0) return [];
    const qVec = encodeSemanticVector256(queryText);
    return rows
      .map((row) => {
        const summary = asString(row.summary);
        const importance = asNumber(row.importance, 1);
        const sim = cosineSimilarity(qVec, encodeSemanticVector256(summary));
        const related = asNullableString(row.related_agent_id);
        const entry: MemoryEntry = {
          id: asString(row.id),
          tick: asNumber(row.tick),
          day: asNumber(row.day, 1),
          kind: asString(row.kind, 'observation') as MemoryKind,
          importance,
          summary,
          ...(related !== null ? { relatedAgentId: related } : {}),
        };
        return { entry, score: sim + importance * 0.04 };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(1, limit))
      .map((r) => r.entry);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
