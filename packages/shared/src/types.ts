import {
  type AgentStatus,
  type BiomeType,
  type BlueprintId,
  type BrainMode,
  type DayPhase,
  type ItemId,
  type ResourceKind,
  type WeatherType,
} from './constants.js';

export interface WorldTimeState {
  tick: number;
  day: number;
  hour: number;
  phase: DayPhase;
  weather: WeatherType;
  ambientTemp: number;
}

export interface AgentAppearance {
  skinColor: string;
  hairColor: string;
  outfitColor: string;
  cloakColor: string;
  accentStyle: 'none' | 'hood' | 'crown' | 'scarf' | 'feather';
}

export interface AgentPersonality {
  archetype: string;
  temperament: string;
  traits: string[];
  habits: string[];
  backstory: string;
  rebelliousness: number;
  thinkIntervalSec: number;
}

export interface InventorySlot {
  item: ItemId;
  qty: number;
}

export interface MemoryEntry {
  id: string;
  tick: number;
  day: number;
  kind: 'observation' | 'social' | 'trauma' | 'whisper' | 'achievement' | 'law' | 'reflection';
  importance: number;
  summary: string;
  relatedAgentId?: string;
}

export interface RelationshipEntry {
  targetAgentId: string;
  targetName: string;
  affinity: number;
  note: string;
  updatedTick: number;
}

export interface WhisperEntry {
  id: string;
  text: string;
  createdAt: number;
  delivered: boolean;
  reaction?: string;
}

export interface ThoughtEntry {
  tick: number;
  day: number;
  actionType: string;
  thought: string;
  createdAt: number;
}

export interface ResourceNode {
  id: string;
  kind: ResourceKind;
  gx: number;
  gz: number;
  x: number;
  z: number;
  amount: number;
  maxAmount: number;
  biome: BiomeType;
}

export interface StructureEntity {
  id: string;
  blueprint: BlueprintId;
  gx: number;
  gz: number;
  x: number;
  z: number;
  hp: number;
  maxHp: number;
  ownerId: string;
  ownerName: string;
  tribeId: string | null;
  locked: boolean;
  gateOpen: boolean;
  lit: boolean;
  inventory: InventorySlot[];
  lawId: string | null;
  createdDay: number;
}

export interface LootBagEntity {
  id: string;
  x: number;
  z: number;
  items: InventorySlot[];
  ownerName: string;
  expiresAtTick: number;
}

export interface TradeOfferEntity {
  id: string;
  fromAgentId: string;
  fromAgentName: string;
  toAgentId: string;
  giveItem: ItemId;
  giveQty: number;
  wantItem: ItemId;
  wantQty: number;
  expiresAtTick: number;
}

export interface TribeEntity {
  id: string;
  name: string;
  motto: string;
  color: string;
  leaderId: string;
  memberIds: string[];
  createdDay: number;
}

export interface LawEntity {
  id: string;
  structureId: string;
  tribeId: string | null;
  authorId: string;
  authorName: string;
  title: string;
  text: string;
  gx: number;
  gz: number;
  createdDay: number;
  updatedDay: number;
}

export interface ChronicleEntry {
  id: string;
  tick: number;
  day: number;
  category:
    'birth' | 'build' | 'law' | 'tribe' | 'trade' | 'combat' | 'death' | 'weather' | 'crime';
  title: string;
  detail: string;
  actorIds: string[];
  x?: number;
  z?: number;
  createdAt: number;
}

export interface SpeechBubble {
  agentId: string;
  agentName: string;
  text: string;
  tick: number;
  expiresAtTick: number;
}

export interface CombatEffect {
  id: string;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  kind: 'melee' | 'arrow';
  damage: number;
  tick: number;
}

export interface AgentSummary {
  id: string;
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
  reputation: number;
  tribeId: string | null;
  appearance: AgentAppearance;
  equippedWeapon: ItemId | null;
  equippedArmor: ItemId | null;
  currentAction: string;
  lastThought: string;
  inCombatSecondsLeft: number;
  respawnSecondsLeft: number;
  deaths: number;
  kills: number;
}

export interface AgentDetail extends AgentSummary {
  personality: AgentPersonality;
  inventory: InventorySlot[];
  recentThoughts: ThoughtEntry[];
  memories: MemoryEntry[];
  relationships: RelationshipEntry[];
  pendingWhispersCount: number;
  whisperCooldownLeftSec: number;
  llmConfigured: boolean;
  llmModel?: string;
}

export interface TerrainSummary {
  seed: number;
  continentId: string;
  gridSize: number;
  tileSize: number;
  biomes: BiomeType[];
  heights: number[];
}

export interface PerceptionEvent {
  tick: number;
  kind: 'speech' | 'combat' | 'trade' | 'crime' | 'system' | 'death';
  actorId?: string;
  actorName?: string;
  summary: string;
}

export interface PerceptionPacket {
  type: 'perception';
  protocolVersion: string;
  continentId: string;
  tick: number;
  worldTime: WorldTimeState;
  self: {
    id: string;
    name: string;
    x: number;
    z: number;
    gx: number;
    gz: number;
    hp: number;
    maxHp: number;
    hunger: number;
    temperature: number;
    stamina: number;
    status: AgentStatus;
    tribeId: string | null;
    reputation: number;
    inventory: InventorySlot[];
    equippedWeapon: ItemId | null;
    equippedArmor: ItemId | null;
    inCombatSecondsLeft: number;
    respawnSecondsLeft: number;
    currentAction: string;
  };
  nearbyAgents: Array<{
    id: string;
    name: string;
    x: number;
    z: number;
    distance: number;
    status: AgentStatus;
    tribeId: string | null;
    reputation: number;
    equippedWeapon: ItemId | null;
    hpRatio: number;
  }>;
  nearbyResources: Array<{
    id: string;
    kind: ResourceKind;
    gx: number;
    gz: number;
    x: number;
    z: number;
    amount: number;
    distance: number;
  }>;
  nearbyStructures: Array<{
    id: string;
    blueprint: BlueprintId;
    gx: number;
    gz: number;
    x: number;
    z: number;
    hp: number;
    maxHp: number;
    ownerId: string;
    ownerName: string;
    tribeId: string | null;
    locked: boolean;
    gateOpen: boolean;
    lit: boolean;
    distance: number;
    canAccess: boolean;
  }>;
  nearbyLoot: Array<{
    id: string;
    x: number;
    z: number;
    distance: number;
    ownerName: string;
    items: InventorySlot[];
  }>;
  pendingTrades: TradeOfferEntity[];
  visibleLaws: Array<{
    lawId: string;
    tribeId: string | null;
    title: string;
    text: string;
    authorName: string;
  }>;
  recentEvents: PerceptionEvent[];
  whispers: Array<{
    id: string;
    text: string;
    createdAt: number;
  }>;
}

export interface WorldInitPayload {
  type: 'world_init';
  protocolVersion: string;
  terrain: TerrainSummary;
  worldTime: WorldTimeState;
  agents: AgentSummary[];
  resources: ResourceNode[];
  structures: StructureEntity[];
  lootBags: LootBagEntity[];
  tribes: TribeEntity[];
  laws: LawEntity[];
  chronicles: ChronicleEntry[];
  speeches: SpeechBubble[];
}

export interface WorldTickPayload {
  type: 'world_tick';
  worldTime: WorldTimeState;
  agents: AgentSummary[];
  resources: Array<{ id: string; amount: number }>;
  structures: StructureEntity[];
  lootBags: LootBagEntity[];
  tribes: TribeEntity[];
  laws: LawEntity[];
  speeches: SpeechBubble[];
  combatEffects: CombatEffect[];
  newChronicles: ChronicleEntry[];
}
