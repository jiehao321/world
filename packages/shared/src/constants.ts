export const WORLD_PROTOCOL_VERSION = '1.0.0';
export const WORLD_PROTOCOL_MAJOR = 1;
export const DEFAULT_CONTINENT_ID = 'wilds-alpha';

// Grid & World Geometry
export const GRID_SIZE = 64;
export const TILE_SIZE = 2;
export const WORLD_SIZE = GRID_SIZE * TILE_SIZE;
export const WORLD_HALF_EXTENT = WORLD_SIZE / 2;
export const OBSERVER_COORD_QUANTIZATION_M = 0.05;

// Simulation Timing & Calendar
export const DEFAULT_TICK_MS = 100;
export const OBSERVER_BROADCAST_MS = 200;
export const DAY_DURATION_SECONDS = 240;
export const HOURS_PER_DAY = 24;
export const SECONDS_PER_GAME_HOUR = DAY_DURATION_SECONDS / HOURS_PER_DAY;
export const WEATHER_DEFAULT_DURATION_SECONDS = 140;
export const BLIZZARD_DURATION_SECONDS = 120;
export const BLIZZARD_MIN_DAY = 3;
export const BLIZZARD_CHANCE = 0.2;

// Spatial Radii & Ranges
export const DAY_VISION_RADIUS = 18;
export const NIGHT_VISION_RADIUS = 11;
export const NIGHT_CAMPFIRE_VISION_RADIUS = 15;
export const BLIZZARD_VISION_RADIUS = 10;
export const SPEAK_RADIUS = 14;
export const INTERACT_RADIUS = 3.2;
export const ATTACK_RADIUS = 2.8;
export const CAMPFIRE_WARMTH_RADIUS = 6.5;
export const SHELTER_WARMTH_RADIUS = 3.2;
export const BOUNDARY_RADIUS = 10;
export const BOUNDARY_MIN_INTER_TRIBE_DISTANCE = 18;
export const WATCHTOWER_RANGE = 10.5;
export const PRICE_BOARD_VISION_RADIUS = 8;
export const PRICE_BOARD_LINK_RADIUS = 16;
export const SPAWN_NO_BUILD_RADIUS = 3;
export const HOME_SEEK_RADIUS = 32;

// Calibrated Climate, Temperature & Physiology (GAME_DESIGN.md §2.2 & §3.1)
export const AMBIENT_TEMP_BY_PHASE = {
  dawn: 12,
  day: 18,
  dusk: 11,
  night: 3,
} as const;

/**
 * Additive temperature modifiers for non-blizzard weather (GAME_DESIGN.md §2.2).
 * Blizzard is NOT additive; it forces ambient temperature to `BLIZZARD_FORCED_AMBIENT_TEMP` (-14°C).
 */
export const WEATHER_TEMP_MODIFIER = {
  clear: 0,
  cloudy: -1,
  rain: -3,
} as const;

export const BLIZZARD_FORCED_AMBIENT_TEMP = -14;

/** Day/night phase boundary hours in [0, 24) (GAME_DESIGN.md §2.2). */
export const DAY_PHASE_BOUNDARY_HOURS = {
  dawnStart: 5.5,
  dayStart: 8.0,
  duskStart: 17.5,
  nightStart: 20.0,
} as const;
export const HIGHLAND_TEMP_MODIFIER = -3;
export const CAMPFIRE_WARMTH_BONUS = 24;
export const SHELTER_WARMTH_BONUS = 28;
export const COMFORT_TEMP_THRESHOLD = 10;
export const NORMAL_BODY_TEMP = 37.0;
export const MIN_BODY_TEMP = 28.0;
export const MAX_BODY_TEMP = 38.0;
export const HYPOTHERMIA_HP_THRESHOLD = 34.0;
export const HEAL_MIN_BODY_TEMP = 35.5;
export const HEAL_MIN_HUNGER = 60;
export const WARMING_RATE_PER_SEC = 0.18;
export const COOLING_RATE_AWAKE_PER_DEG_SEC = 0.01;
export const COOLING_RATE_SLEEP_PER_DEG_SEC = 0.0075;
export const FROSTBITE_HP_AWAKE_PER_DEG_SEC = 0.4;
export const FROSTBITE_HP_SLEEP_PER_DEG_SEC = 0.28;
export const HEAL_HP_PER_SEC = 0.35;

export const MAX_HP = 100;
export const MAX_HUNGER = 100;
export const HUNGER_DECAY_AWAKE_PER_SEC = 0.075;
export const HUNGER_DECAY_SLEEP_PER_SEC = 0.004;
export const HUNGER_SLEEP_FLOOR = 20;
export const STARVATION_HP_PER_SEC = 0.85;

export const MAX_STAMINA = 100;
export const STAMINA_REGEN_IDLE_PER_SEC = 5.0;
export const STAMINA_REGEN_WARM_PER_SEC = 8.0;
export const STAMINA_MOVE_COST_PER_SEC = 1.2;

export const MAX_CARRY_WEIGHT = 100;

export const RESPAWN_HP = 50;
export const RESPAWN_HUNGER = 50;
export const RESPAWN_TEMP = 36.8;
export const RESPAWN_STAMINA = 80;
export const RESPAWN_COOLDOWN_SECONDS = 45;
export const RESPAWN_WARMTH_GRACE_SECONDS = 30;
export const RESPAWN_GRACE_MIN_TEMP = 36.0;

export const SPICED_RATION_WARMTH_BONUS = 6;
export const SPICED_RATION_WARMTH_DURATION_SECONDS = 30;

// Combat, Crime, Enforcement & Reputation (GAME_DESIGN.md §5.1, §7.2)
export const COMBAT_LOCK_SECONDS = 60;
export const AGGRESSOR_DURATION_SECONDS = 120;
export const WANTED_REPUTATION_THRESHOLD = -25;
export const REPUTATION_MIN = -100;
export const REPUTATION_MAX = 100;
export const REPUTATION_DAILY_DECAY = 1;
export const DEATH_DROP_RATIO = 0.7;
export const DESTROYED_FINANCE_DROP_RATIO = 0.7;
export const DESTROYED_FINANCE_RUBBLE_RATIO = 0.3;
export const DEMOLISH_REFUND_RATIO = 0.5;
export const WATCHTOWER_FIRE_INTERVAL_SECONDS = 2;
export const WATCHTOWER_DURABILITY_COST = 2;
export const CRIME_TTL_DAYS = 2;
export const KILL_WANTED_REP_BONUS = 8;
export const BANK_DEFAULT_REP_PENALTY = -25;
export const CONTRACT_DEFAULT_REP_PENALTY = -15;
export const COLLATERAL_DESTROYED_DEBTOR_REP_PENALTY = -20;
export const COLLATERAL_DESTROYED_ACCOMPLICE_REP_PENALTY = -15;
export const DAILY_PAIR_TRADE_REP_CAP = 1;
export const AFFINITY_HIT_DELTA = -15;
export const AFFINITY_KILL_DELTA = -60;

export const SIEGE_BARE_HANDS_DAMAGE = {
  wood: 4,
  stone: 2,
  iron: 2,
} as const;

// Channeling Durations, Cooldowns & Stamina Costs (GAME_DESIGN.md §7.1, PROTOCOL.md §1.3)
export const GATHER_DURATION_SECONDS = 2.5;
export const GATHER_PRECIOUS_ORE_DURATION_SECONDS = 3.5;
export const GATHER_STAMINA_COST = 10;
export const GATHER_PRECIOUS_ORE_STAMINA_COST = 15;
export const CRAFT_DURATION_SECONDS = 2.0;
export const CRAFT_WORKBENCH_DURATION_SECONDS = 3.0;
export const CRAFT_STAMINA_COST = 8;
export const MINT_DURATION_SECONDS = 2.5;
export const MINT_STAMINA_COST = 10;
export const BUILD_DURATION_SECONDS = 4.0;
export const BUILD_CIVIC_DURATION_SECONDS = 6.0;
export const BUILD_STAMINA_COST = 18;
export const REPAIR_DURATION_SECONDS = 2.5;
export const REPAIR_STAMINA_COST = 10;
export const DEMOLISH_DURATION_SECONDS = 3.0;
export const DEMOLISH_STAMINA_COST = 12;
export const ATTACK_COOLDOWN_SECONDS = 1.5;
export const ATTACK_STAMINA_COST = 12;
export const EAT_COOLDOWN_SECONDS = 1.0;
export const SPEAK_COOLDOWN_SECONDS = 3.0;
export const TRADE_OFFER_COOLDOWN_SECONDS = 10.0;
export const MAX_PENDING_TRADES_PER_AGENT = 3;
export const MAX_TRADE_BUNDLE_ITEMS = 6;

// Economy, Currency, Caravan, Contracts, Structures & Tribe (GAME_DESIGN.md §5 & §6)
export const GENESIS_STIPEND_SILVER = 15;
export const GENESIS_MINT_MARK = 'GENESIS';
export const GENESIS_BIND_DAYS = 2;
export const GENESIS_BIND_ACTIVE_SECONDS = GENESIS_BIND_DAYS * DAY_DURATION_SECONDS;

export const CARAVAN_FIRST_DAY = 2;
export const CARAVAN_INTERVAL_DAYS = 3;
export const CARAVAN_STAY_SECONDS = 180;
export const CARAVAN_BASE_BUYBACK_SILVER = 30;
export const CARAVAN_SALES_BUYBACK_RATIO = 0.5;
export const CARAVAN_GOLD_SILVER_ANCHOR = 10;

export const MAX_STRUCTURES_PER_AGENT = 24;
export const MAX_BOUNDARY_STONES_PER_TRIBE = 3;
export const MAX_BOUNDARY_STONES_PERSONAL = 1;
export const STRUCTURE_DAILY_DECAY_RATIO = 0.02;
export const STRUCTURE_BLIZZARD_DECAY_RATIO = 0.04;
export const CAMPFIRE_INITIAL_FUEL = 3;
export const CAMPFIRE_FUEL_BURN_SECONDS = 120;
export const FARM_PLOT_GROW_SECONDS = 50;
export const FARM_PLOT_MAX_WHEAT = 20;

export const TRIBE_INVITE_TTL_SECONDS = 300;
export const TRIBE_DEFAULT_TRADE_TAX_BPS = 500;
export const TRIBE_MAX_TRADE_TAX_BPS = 2500;
export const TRIBE_MAX_BUILD_TAX_SILVER = 50;

export const CONTRACT_MIN_DUE_DAYS = 1;
export const CONTRACT_MAX_DUE_DAYS = 30;
export const CONTRACT_MAX_LOAN_MULTIPLIER = 3;
export const CONTRACT_MAX_OBLIGATION_QTY = 10000;

// Skills & Progression (GAME_DESIGN.md §4.1 & §4.2)
export const SKILL_MIN_LEVEL = 1;
export const SKILL_MAX_LEVEL = 10;
export const SKILL_TOTAL_LEVEL_CAP = 32;
export const SKILL_XP_BASE_MULTIPLIER = 100;
export const SKILL_XP_GATHER = 12;
export const SKILL_XP_COOK = 15;
export const SKILL_XP_CRAFT = 18;
export const SKILL_XP_MINT = 20;
export const SKILL_XP_BUILD = 25;
export const MINING_PRECIOUS_ORE_SKILL_LEVEL = 3;
export const FARMING_BONUS_SKILL_LEVEL = 4;

// Network, Rate Limits, Delays, Security & LLM Runtime (PROTOCOL.md & ARCHITECTURE.md)
export const EXTERNAL_ACTION_MIN_INTERVAL_MS = 2000;
export const STALE_TICK_MAX_NON_COMBAT = 300;
export const STALE_TICK_MAX_COMBAT = 50;
export const WS_MAX_PAYLOAD_BYTES = 65536;
export const WS_AUTH_TIMEOUT_MS = 5000;
export const WS_HEARTBEAT_INTERVAL_MS = 15000;
export const WS_HEARTBEAT_TIMEOUT_MS = 30000;
export const WS_CLOSE_SESSION_REPLACED = 4009;
export const AGENT_WS_BACKPRESSURE_BYTES = 131072;
export const OBSERVER_WS_BACKPRESSURE_BYTES = 262144;
export const MAX_OBSERVER_CLIENTS = 200;
export const OBSERVER_DELAY_SEC = 0;
export const MARKET_PUBLIC_DELAY_SEC = 240;

export const AFK_ASSIST_SECONDS = 60;
export const AFK_AUTO_SLEEP_SECONDS = 180;
export const EXTERNAL_RETIRE_OFFLINE_SECONDS = 86400;
export const WHISPER_COOLDOWN_SECONDS = 120;
export const LOOT_TTL_SECONDS = 300;
export const TRADE_TTL_SECONDS = 90;

export const LLM_PER_KEY_CONCURRENCY = 2;
export const LLM_GLOBAL_MAX_CONCURRENCY = 64;
export const LLM_INFERENCE_TIMEOUT_MS = 30000;
export const LLM_TEST_TIMEOUT_MS = 18000;
export const LLM_MAX_RESPONSE_BYTES = 262144;
export const MAX_AGENTS_PER_IP_PER_DAY = 5;
export const MAX_TEST_LLM_PER_IP_10MIN = 10;
export const WORLD_MAX_AGENTS = 100;

// Text Length Caps
export const SPEAK_MAX_LENGTH = 240;
export const THOUGHT_MAX_LENGTH = 300;
export const WHISPER_MAX_LENGTH = 120;
export const LAW_TITLE_MAX_LENGTH = 60;
export const LAW_TEXT_MAX_LENGTH = 400;
export const CONTRACT_TERMS_MAX_LENGTH = 400;
export const CRIME_REASON_MAX_LENGTH = 160;

// Core Enums
export const BIOME_TYPES = ['meadow', 'forest', 'rockland', 'river', 'highland'] as const;
export type BiomeType = (typeof BIOME_TYPES)[number];

export const WEATHER_TYPES = ['clear', 'cloudy', 'rain', 'blizzard'] as const;
export type WeatherType = (typeof WEATHER_TYPES)[number];

export const DAY_PHASES = ['dawn', 'day', 'dusk', 'night'] as const;
export type DayPhase = (typeof DAY_PHASES)[number];

export const RESOURCE_KINDS = [
  'pine_tree',
  'oak_tree',
  'berry_bush',
  'wild_game',
  'stone_vein',
  'iron_vein',
  'silver_vein',
  'gold_vein',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const ITEM_IDS = [
  // Materials (7)
  'wood',
  'stone',
  'iron',
  'wheat',
  'fur',
  'silver_ore',
  'gold_ore',
  // Currencies (3)
  'silver_coin',
  'gold_coin',
  'banknote',
  // Food (5)
  'berry',
  'raw_meat',
  'cooked_meat',
  'bread',
  'spiced_ration',
  // Tools (3)
  'stone_pickaxe',
  'iron_pickaxe',
  'steel_pickaxe',
  // Weapons (4)
  'wood_club',
  'stone_spear',
  'iron_sword',
  'tempered_blade',
  // Armor (3)
  'fur_cloak',
  'iron_armor',
  'caravan_parka',
] as const;
export type ItemId = (typeof ITEM_IDS)[number];

export const CURRENCY_COIN_IDS = ['silver_coin', 'gold_coin'] as const;
export type CurrencyCoinId = (typeof CURRENCY_COIN_IDS)[number];

export const ORE_ITEM_IDS = ['silver_ore', 'gold_ore'] as const;
export type OreItemId = (typeof ORE_ITEM_IDS)[number];

export const BLUEPRINT_IDS = [
  'campfire',
  'shelter',
  'storage',
  'wall',
  'gate',
  'watchtower',
  'boundary_stone',
  'law_stele',
  'farm_plot',
  'workbench',
  'mint',
  'shop_stall',
  'market_hall',
  'price_board',
  'bank',
  'treasury',
] as const;
export type BlueprintId = (typeof BLUEPRINT_IDS)[number];

export const SKILL_IDS = [
  'mining',
  'logging',
  'hunting',
  'farming',
  'smithing',
  'building',
  'cooking',
  'minting',
] as const;
export type SkillId = (typeof SKILL_IDS)[number];

export const ITEM_QUALITIES = ['crude', 'common', 'fine', 'masterwork'] as const;
export type ItemQuality = (typeof ITEM_QUALITIES)[number];

export const ITEM_QUALITY_MULTIPLIER: Record<ItemQuality, number> = {
  crude: 0.85,
  common: 1.0,
  fine: 1.15,
  masterwork: 1.3,
};

export const BRAIN_MODES = ['hosted_llm', 'hosted_heuristic', 'external'] as const;
export type BrainMode = (typeof BRAIN_MODES)[number];

export const AGENT_STATUSES = ['awake', 'sleeping', 'dead', 'soul'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const TRIBE_ROLES = ['leader', 'elder', 'member'] as const;
export type TribeRole = (typeof TRIBE_ROLES)[number];

export const CONTRACT_KINDS = ['loan', 'collateral', 'employment_wage', 'tax_tribute'] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

export const CONTRACT_STATUSES = [
  'pending',
  'active',
  'fulfilled',
  'defaulted',
  'seized',
  'cancelled',
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const CRIME_KINDS = ['assault', 'murder', 'siege_vandalism', 'vault_heist'] as const;
export type CrimeKind = (typeof CRIME_KINDS)[number];

export const CRIME_REP_PENALTY: Record<CrimeKind, number> = {
  assault: -8,
  siege_vandalism: -10,
  vault_heist: -20,
  murder: -18,
};

export const ON_ATTACKED_MODES = ['flee', 'fight_back', 'hold'] as const;
export type OnAttackedMode = (typeof ON_ATTACKED_MODES)[number];

export const DEFAULT_STANDING_ORDERS = {
  onAttacked: 'flee' as OnAttackedMode,
  fleeHpThreshold: 35,
  autoEatBelowHunger: 30,
  autoSeekWarmthBelowTemp: 35.0,
  autoRefuelFire: true,
  autoEquipBestGear: true,
} as const;

export const RESOURCE_REGEN_CONFIG: Record<
  ResourceKind,
  {
    primaryItem: ItemId;
    bonusItem?: ItemId;
    bonusItemChance?: number;
    skill: SkillId;
    biomes: readonly BiomeType[];
    spawnCountRange?: readonly [number, number];
    minMaxAmount: number;
    maxMaxAmount: number;
    baseRegenSeconds: number;
    depletedRegenSeconds: number;
    pausesInBlizzard: boolean;
    gatherDurationSeconds: number;
    gatherStaminaCost: number;
  }
> = {
  pine_tree: {
    primaryItem: 'wood',
    skill: 'logging',
    biomes: ['forest', 'rockland'],
    minMaxAmount: 8,
    maxMaxAmount: 8,
    baseRegenSeconds: 40,
    depletedRegenSeconds: 80,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  oak_tree: {
    primaryItem: 'wood',
    skill: 'logging',
    biomes: ['forest', 'meadow'],
    minMaxAmount: 9,
    maxMaxAmount: 9,
    baseRegenSeconds: 45,
    depletedRegenSeconds: 90,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  berry_bush: {
    primaryItem: 'berry',
    skill: 'farming',
    biomes: ['forest', 'meadow'],
    minMaxAmount: 6,
    maxMaxAmount: 6,
    baseRegenSeconds: 60,
    depletedRegenSeconds: 120,
    pausesInBlizzard: true,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  wild_game: {
    primaryItem: 'raw_meat',
    bonusItem: 'fur',
    bonusItemChance: 0.5,
    skill: 'hunting',
    biomes: ['forest', 'meadow', 'highland'],
    minMaxAmount: 4,
    maxMaxAmount: 5,
    baseRegenSeconds: 90,
    depletedRegenSeconds: 180,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  stone_vein: {
    primaryItem: 'stone',
    skill: 'mining',
    biomes: ['rockland', 'highland', 'meadow'],
    minMaxAmount: 7,
    maxMaxAmount: 10,
    baseRegenSeconds: 50,
    depletedRegenSeconds: 100,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  iron_vein: {
    primaryItem: 'iron',
    skill: 'mining',
    biomes: ['rockland', 'highland'],
    minMaxAmount: 8,
    maxMaxAmount: 10,
    baseRegenSeconds: 80,
    depletedRegenSeconds: 160,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_DURATION_SECONDS,
    gatherStaminaCost: GATHER_STAMINA_COST,
  },
  silver_vein: {
    primaryItem: 'silver_ore',
    skill: 'mining',
    biomes: ['rockland', 'highland'],
    spawnCountRange: [12, 16],
    minMaxAmount: 5,
    maxMaxAmount: 5,
    baseRegenSeconds: 300,
    depletedRegenSeconds: 600,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_PRECIOUS_ORE_DURATION_SECONDS,
    gatherStaminaCost: GATHER_PRECIOUS_ORE_STAMINA_COST,
  },
  gold_vein: {
    primaryItem: 'gold_ore',
    skill: 'mining',
    biomes: ['highland', 'rockland'],
    spawnCountRange: [5, 8],
    minMaxAmount: 3,
    maxMaxAmount: 3,
    baseRegenSeconds: 600,
    depletedRegenSeconds: 1200,
    pausesInBlizzard: false,
    gatherDurationSeconds: GATHER_PRECIOUS_ORE_DURATION_SECONDS,
    gatherStaminaCost: GATHER_PRECIOUS_ORE_STAMINA_COST,
  },
};

export const AGENT_ACTION_TYPES = [
  // 1. Movement & Base Control (4)
  'move_to',
  'stop',
  'sleep',
  'idle',
  // 2. Survival, Gathering, Skills & Crafting (7)
  'gather',
  'craft',
  'mint_coins',
  'eat',
  'equip',
  'loot_bag',
  'set_standing_orders',
  // 3. Building & Structure Operations (8)
  'build',
  'repair',
  'demolish',
  'toggle_gate',
  'lock_toggle',
  'toggle_fire',
  'store_item',
  'take_item',
  // 4. Combat & Evidence Enforcement (2)
  'attack',
  'report_crime',
  // 5. Social, Direct Transfer, Three-Tier Markets & Caravan (11)
  'speak',
  'give_item',
  'trade_offer',
  'trade_accept',
  'cancel_trade',
  'shop_set_listing',
  'shop_buy',
  'market_order',
  'market_cancel_order',
  'market_claim',
  'caravan_trade',
  // 6. Banking, Banknotes & Written Contracts (6)
  'bank_deposit',
  'bank_redeem',
  'contract_create',
  'contract_sign',
  'contract_fulfill',
  'contract_claim_collateral',
  // 7. Tribe Governance & Laws (8)
  'create_tribe',
  'invite_tribe',
  'accept_invite',
  'kick_member',
  'leave_tribe',
  'set_tribe_role',
  'set_tribe_tax',
  'inscribe_law',
  // 8. Modern Urban Metropolis Career, Commute, Consumption, Housing, Transit, Leisure & Moments (10)
  'commute_building',
  'leave_building',
  'apply_job',
  'work_shift',
  'buy_urban_item',
  'lease_home',
  'publish_news',
  'take_transit',
  'urban_leisure',
  'post_moment',
] as const;
export type AgentActionType = (typeof AGENT_ACTION_TYPES)[number];

// Canonical Error Codes (PROTOCOL.md §1.4)
export const ERROR_CODES = {
  OK: 'OK',
  CHANNEL_STARTED: 'CHANNEL_STARTED',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  STALE_TICK: 'STALE_TICK',
  RATE_LIMITED: 'RATE_LIMITED',
  BUSY_CHANNELING: 'BUSY_CHANNELING',
  LOW_STAMINA: 'LOW_STAMINA',
  OVERWEIGHT: 'OVERWEIGHT',
  TOO_FAR: 'TOO_FAR',
  NO_PERMISSION: 'NO_PERMISSION',
  INSUFFICIENT_ITEMS: 'INSUFFICIENT_ITEMS',
  INSUFFICIENT_TAX: 'INSUFFICIENT_TAX',
  GENESIS_COIN_BOUND: 'GENESIS_COIN_BOUND',
  CARAVAN_BUDGET_EMPTY: 'CARAVAN_BUDGET_EMPTY',
  INVALID_TARGET: 'INVALID_TARGET',
  IN_COMBAT: 'IN_COMBAT',
  DEAD_OR_SOUL: 'DEAD_OR_SOUL',
  NOT_INVITED: 'NOT_INVITED',
  ROLE_FORBIDDEN: 'ROLE_FORBIDDEN',
  CRIME_NOT_WITNESSED: 'CRIME_NOT_WITNESSED',
  CRIME_ALREADY_REPORTED: 'CRIME_ALREADY_REPORTED',
  BANK_DEFAULT: 'BANK_DEFAULT',
  COLLATERAL_LOCKED: 'COLLATERAL_LOCKED',
  CONTRACT_INVALID_TERMS: 'CONTRACT_INVALID_TERMS',
  CONTRACT_NOT_DEFAULTED: 'CONTRACT_NOT_DEFAULTED',
  SKILL_TOO_LOW: 'SKILL_TOO_LOW',
  BUILD_FORBIDDEN: 'BUILD_FORBIDDEN',
  TERRITORY_BLOCKED: 'TERRITORY_BLOCKED',
  STRUCTURE_LIMIT: 'STRUCTURE_LIMIT',
  TRADE_LIMIT: 'TRADE_LIMIT',
  SELF_TRADE_FORBIDDEN: 'SELF_TRADE_FORBIDDEN',
  PROTOCOL_MISMATCH: 'PROTOCOL_MISMATCH',
  SESSION_REPLACED: 'SESSION_REPLACED',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
