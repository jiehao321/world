export const WORLD_PROTOCOL_VERSION = '1.0.0';
export const DEFAULT_CONTINENT_ID = 'wilds-alpha';

export const GRID_SIZE = 64;
export const TILE_SIZE = 2;
export const WORLD_SIZE = GRID_SIZE * TILE_SIZE;
export const WORLD_HALF_EXTENT = WORLD_SIZE / 2;

export const DEFAULT_TICK_MS = 100;
export const OBSERVER_BROADCAST_MS = 200;
export const DAY_DURATION_SECONDS = 240;

export const DAY_VISION_RADIUS = 18;
export const NIGHT_VISION_RADIUS = 11;
export const BLIZZARD_VISION_RADIUS = 10;
export const SPEAK_RADIUS = 14;
export const INTERACT_RADIUS = 3.2;
export const ATTACK_RADIUS = 2.8;
export const CAMPFIRE_WARMTH_RADIUS = 6.5;
export const SHELTER_WARMTH_RADIUS = 3.2;
export const BOUNDARY_RADIUS = 10;
export const WATCHTOWER_RANGE = 10.5;

export const COMBAT_LOCK_SECONDS = 60;
export const RESPAWN_COOLDOWN_SECONDS = 45;
export const WHISPER_COOLDOWN_SECONDS = 120;
export const LOOT_TTL_SECONDS = 300;
export const TRADE_TTL_SECONDS = 90;
export const DEATH_DROP_RATIO = 0.7;

export const SPEAK_MAX_LENGTH = 240;
export const THOUGHT_MAX_LENGTH = 300;
export const WHISPER_MAX_LENGTH = 120;
export const LAW_TITLE_MAX_LENGTH = 60;
export const LAW_TEXT_MAX_LENGTH = 400;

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
  'stone_vein',
  'iron_vein',
  'wild_game',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const ITEM_IDS = [
  'wood',
  'stone',
  'iron',
  'berry',
  'raw_meat',
  'cooked_meat',
  'wheat',
  'bread',
  'fur',
  'wood_club',
  'stone_spear',
  'iron_sword',
  'fur_cloak',
  'iron_armor',
] as const;
export type ItemId = (typeof ITEM_IDS)[number];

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
] as const;
export type BlueprintId = (typeof BLUEPRINT_IDS)[number];

export const BRAIN_MODES = ['hosted_llm', 'hosted_heuristic', 'external'] as const;
export type BrainMode = (typeof BRAIN_MODES)[number];

export const AGENT_STATUSES = ['awake', 'sleeping', 'dead'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];
