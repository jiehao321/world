import {
  type AgentStatus,
  type BiomeType,
  type BlueprintId,
  type BrainMode,
  type ContractKind,
  type ContractStatus,
  type CrimeKind,
  type CurrencyCoinId,
  type DayPhase,
  type ErrorCode,
  type ItemId,
  type ItemQuality,
  type OnAttackedMode,
  type OreItemId,
  type ResourceKind,
  type TribeRole,
  type WeatherType,
} from './constants.js';
import { type RecipeId } from './recipes.js';
import { type AgentSkills, type SkillProgress } from './skills.js';

export type { AgentSkills, SkillProgress };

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

export type CitizenChronotype = 'early_bird' | 'day_active' | 'night_owl';
export type CitizenSocialStyle = 'introvert' | 'ambivert' | 'extrovert';
export type CitizenSpendingStyle = 'frugal' | 'balanced' | 'hedonist' | 'ambitious';

export interface AgentPersonality {
  archetype: string;
  temperament: string;
  traits: string[];
  habits: string[];
  backstory: string;
  rebelliousness: number;
  thinkIntervalSec: number;
  mbti?: string;
  chronotype?: CitizenChronotype;
  socialStyle?: CitizenSocialStyle;
  spendingStyle?: CitizenSpendingStyle;
  speechStyle?: string;
  coreValue?: string;
}

export interface AgentMindState {
  moodScore: number;
  moodLabel: string;
  stress: number;
  socialBattery: number;
  satisfaction: number;
  currentEmotion: string;
}

export interface CitizenMomentPost {
  id: string;
  agentId: string;
  agentName: string;
  occupation: string;
  content: string;
  moodTag: string;
  districtName: string;
  tick: number;
  day: number;
  hour: number;
}

export interface PublicCitizenDossier {
  personality: AgentPersonality;
  mind: AgentMindState;
  hunger: number;
  stamina: number;
  temperature: number;
  walletSilver: number;
  shiftWageSilver: number;
  shiftsCompleted: number;
  dailyPlan: string;
  lastThought: string;
  recentThoughts: ThoughtEntry[];
  topRelationships: RelationshipEntry[];
  recentMemories: MemoryEntry[];
}

export interface StandingOrders {
  onAttacked: OnAttackedMode;
  fleeHpThreshold: number;
  autoEatBelowHunger: number;
  autoSeekWarmthBelowTemp: number;
  autoRefuelFire: boolean;
  autoEquipBestGear: boolean;
}

export interface BanknoteMetadata {
  bankId: string;
  issuerName: string;
  issuerTribeId: string | null;
  denomination: CurrencyCoinId;
  faceValue: number;
}

export interface InventorySlot {
  slotId?: string;
  item: ItemId;
  qty: number;
  quality?: ItemQuality;
  craftedBy?: string;
  durability?: number;
  maxDurability?: number;
  mintMark?: string;
  /** Awake survival seconds threshold before GENESIS stipend coins become transferable. */
  boundUntilActiveSec?: number;
  banknoteId?: string;
  banknote?: BanknoteMetadata;
}

export type ChannelingActionKind =
  'gather' | 'craft' | 'mint_coins' | 'build' | 'repair' | 'demolish' | 'work_shift';

export interface ChannelingActionState {
  kind: ChannelingActionKind;
  startedTick: number;
  completesAtTick: number;
  totalTicks: number;
  targetId?: string;
  recipeId?: RecipeId;
  blueprint?: BlueprintId;
  gx?: number;
  gz?: number;
  oreItem?: OreItemId;
  qty?: number;
}

export type MemoryKind =
  | 'observation'
  | 'social'
  | 'trauma'
  | 'whisper'
  | 'achievement'
  | 'law'
  | 'reflection'
  | 'contract'
  | 'crime';

export interface MemoryEntry {
  id: string;
  tick: number;
  day: number;
  kind: MemoryKind;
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
  createdAtTick: number;
  delivered: boolean;
  reaction?: string;
}

export interface ThoughtEntry {
  tick: number;
  day: number;
  actionType: string;
  thought: string;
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

export interface ShopListing {
  item: ItemId;
  priceItem: CurrencyCoinId;
  unitPrice: number;
  maxQty: number;
  availableQty: number;
}

export interface BankState {
  bankId: string;
  name: string;
  ownerId: string;
  tribeId: string | null;
  issuedSilverNotes: number;
  issuedGoldNotes: number;
  insolvent: boolean;
  defaultedAtTick: number | null;
}

export interface BanknoteEntity {
  id: string;
  bankId: string;
  issuerName: string;
  issuerTribeId: string | null;
  denomination: CurrencyCoinId;
  faceValue: number;
  issuedAtTick: number;
  redeemed: boolean;
}

/** Full authoritative server-side structure model (never sent raw to public observers). */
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
  fuel: number;
  inventory: InventorySlot[];
  shopListings?: ShopListing[];
  bankState?: BankState | null;
  linkedMarketId?: string | null;
  lienContractId: string | null;
  lawId: string | null;
  createdDay: number;
  lastDecayDay: number;
}

/**
 * Redacted structure view for public `/ws/observer` and public REST.
 * Strictly excludes `inventory`, bank vault reserves, and private contract liens (PROTOCOL.md §2.1).
 */
export interface PublicStructureSummary {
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
  fuel: number;
  lawId: string | null;
  createdDay: number;
  shopListings?: ShopListing[];
  bankName?: string;
  insolvent?: boolean;
  linkedMarketId?: string | null;
}

export interface LootBagEntity {
  id: string;
  x: number;
  z: number;
  items: InventorySlot[];
  ownerName: string;
  expiresAtTick: number;
}

/** Redacted loot bag view for public 3D observers (position + count, no itemized wallet). */
export interface PublicLootBagSummary {
  id: string;
  x: number;
  z: number;
  ownerName: string;
  itemCount: number;
  expiresAtTick: number;
}

export interface TradeBundleItem {
  item: ItemId;
  qty: number;
  mintMark?: string;
  bankId?: string;
  denomination?: CurrencyCoinId;
}

export interface TradeOfferEntity {
  id: string;
  fromAgentId: string;
  fromAgentName: string;
  toAgentId: string;
  give: TradeBundleItem[];
  want: TradeBundleItem[];
  createdTick: number;
  expiresAtTick: number;
}

export type MarketOrderSide = 'buy' | 'sell';
export type MarketOrderStatus = 'open' | 'filled' | 'cancelled' | 'expired';

export interface MarketOrder {
  id: string;
  marketStructureId: string;
  agentId: string;
  agentName: string;
  side: MarketOrderSide;
  item: ItemId;
  qty: number;
  remainingQty: number;
  currency: CurrencyCoinId;
  limitPrice: number;
  escrowedQty: number;
  createdTick: number;
  expiresAtTick: number;
  status: MarketOrderStatus;
}

export interface MarketTradeRecord {
  id: string;
  marketStructureId: string;
  buyOrderId: string;
  sellOrderId: string;
  buyerId: string;
  sellerId: string;
  item: ItemId;
  qty: number;
  currency: CurrencyCoinId;
  unitPrice: number;
  taxPaid: number;
  tick: number;
  day: number;
}

export interface MarketPriceLevel {
  price: number;
  qty: number;
  orderCount: number;
}

/** Local market quote visible ONLY to agents physically within 8 tiles of market_hall/price_board. */
export interface MarketQuoteView {
  marketStructureId: string;
  marketName: string;
  gx: number;
  gz: number;
  item: ItemId;
  currency: CurrencyCoinId;
  bids: MarketPriceLevel[];
  asks: MarketPriceLevel[];
  recentTrades: Array<{
    unitPrice: number;
    qty: number;
    tick: number;
    day: number;
  }>;
}

/** Delayed public market summary for observer UI charts & GET /api/v1/markets. */
export interface PublicMarketTick {
  marketStructureId: string;
  marketName: string;
  item: ItemId;
  currency: CurrencyCoinId;
  avgPrice: number;
  lastPrice: number;
  volume: number;
  tradeCount: number;
  day: number;
  tick: number;
}

export type ContractCollateral =
  | {
      kind: 'item';
      item: ItemId;
      qty: number;
      slotId?: string;
    }
  | {
      kind: 'structure';
      structureId: string;
    };

export interface ContractEntity {
  id: string;
  kind: ContractKind;
  creditorId: string;
  creditorName: string;
  debtorId: string;
  debtorName: string;
  /** Untrusted free-form text; structured fields below are the sole engine-enforced truth. */
  termsText: string;
  principalItem: ItemId | null;
  principalQty: number;
  obligationItem: ItemId;
  obligationQty: number;
  paidQty: number;
  dueDay: number;
  collateral: ContractCollateral | null;
  status: ContractStatus;
  createdTick: number;
  signedTick: number | null;
  resolvedTick: number | null;
}

export interface CrimeRecord {
  id: string;
  kind: CrimeKind;
  perpetratorId: string;
  perpetratorName: string;
  victimId: string | null;
  victimName: string | null;
  structureId: string | null;
  witnessIds: string[];
  reportedByIds: string[];
  resolved: boolean;
  x: number;
  z: number;
  tick: number;
  day: number;
  expiresAtDay: number;
}

/** Redacted crime view delivered in PerceptionPacket without leaking other witnesses or reporters. */
export interface WitnessedCrimeView {
  id: string;
  kind: CrimeKind;
  perpetratorId: string;
  perpetratorName: string;
  victimId: string | null;
  victimName: string | null;
  structureId: string | null;
  alreadyReportedBySelf: boolean;
  resolved: boolean;
  x: number;
  z: number;
  tick: number;
  day: number;
  expiresAtDay: number;
}

export interface TribeInvite {
  id: string;
  tribeId: string;
  tribeName: string;
  inviterId: string;
  inviterName: string;
  inviteeId: string;
  createdTick: number;
  expiresAtTick: number;
}

export interface TribeMemberEntry {
  agentId: string;
  role: TribeRole;
  joinedDay: number;
}

export interface TribeEntity {
  id: string;
  name: string;
  motto: string;
  color: string;
  leaderId: string;
  members: TribeMemberEntry[];
  tradeTaxBps: number;
  buildTaxSilver: number;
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

export type ChronicleCategory =
  | 'birth'
  | 'build'
  | 'law'
  | 'tribe'
  | 'trade'
  | 'market'
  | 'bank'
  | 'contract'
  | 'caravan'
  | 'combat'
  | 'death'
  | 'weather'
  | 'crime';

export interface ChronicleEntry {
  id: string;
  tick: number;
  day: number;
  category: ChronicleCategory;
  title: string;
  detail: string;
  actorIds: string[];
  x?: number;
  z?: number;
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

export interface CaravanOffer {
  item: ItemId;
  side: 'buy' | 'sell';
  currency: CurrencyCoinId;
  unitPrice: number;
  stockRemaining: number;
}

export interface CaravanEntity {
  id: string;
  name: string;
  x: number;
  z: number;
  gx: number;
  gz: number;
  arrivedTick: number;
  departsAtTick: number;
  offers: CaravanOffer[];
  buybackBudgetSilver: number;
  totalSalesSilver: number;
}

export interface NearbyCaravanView extends CaravanEntity {
  distance: number;
}

/** Monetary conservation ledger counters persisted in world_meta (CODING_STANDARDS.md §5). */
export interface CurrencyConservationCounters {
  genesisIssued: number;
  mintedCoins: number;
  caravanBuybackPaid: number;
  caravanSalesReceived: number;
  genesisBurned: number;
  rubbleBurned: number;
  lootExpiredBurned: number;
}

export interface WorldMetrics {
  silver: CurrencyConservationCounters;
  gold: CurrencyConservationCounters;
  activeAgents: number;
  awakeAgents: number;
  sleepingAgents: number;
  soulAgents: number;
  totalStructures: number;
  activeContracts: number;
  totalMarketVolumeSilver: number;
  totalMarketVolumeGold: number;
}

/**
 * Redacted agent summary for public `/ws/observer` and unauthenticated `GET /api/v1/agents/:id`.
 * Strictly excludes inventory, coins, memories, relationships, thoughts, whispers, standingOrders, and llmModel.
 */
export interface PublicAgentSummary {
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
  reputation: number;
  tribeId: string | null;
  tribeRole: TribeRole | null;
  appearance: AgentAppearance;
  equippedWeapon: ItemId | null;
  equippedArmor: ItemId | null;
  equippedTool: ItemId | null;
  currentAction: string;
  aggressor: boolean;
  inCombatSecondsLeft: number;
  respawnSecondsLeft: number;
  deaths: number;
  kills: number;
  occupation?: string;
  workBuildingId?: string | null;
  homeBuildingId?: string | null;
  insideBuildingId?: string | null;
  dossier?: PublicCitizenDossier;
}

/**
 * Full private agent detail returned ONLY when authenticated with valid `ownerSecret`
 * (via `GET /api/v1/agents/:id` with `X-Owner-Secret` or `/ws/observer` `subscribe_owner`).
 */
export interface OwnerAgentDetail extends PublicAgentSummary {
  hunger: number;
  temperature: number;
  stamina: number;
  carryWeight: number;
  maxCarryWeight: number;
  aggressorSecondsLeft: number;
  respawnGraceSecondsLeft: number;
  personality: AgentPersonality;
  skills: AgentSkills;
  inventory: InventorySlot[];
  standingOrders: StandingOrders;
  activeTask: ChannelingActionState | null;
  lastThought: string;
  recentThoughts: ThoughtEntry[];
  memories: MemoryEntry[];
  relationships: RelationshipEntry[];
  activeContracts: ContractEntity[];
  pendingWhispersCount: number;
  whisperCooldownLeftSec: number;
  institutionId?: string | null;
  jobId?: string | null;
  shiftWageSilver?: number;
  shiftsCompleted?: number;
  dailyPlan?: string;
  llmConfigured: boolean;
  llmModel?: string;
  circuitBreakerActive: boolean;
}

export interface TerrainSummary {
  seed: number;
  continentId: string;
  gridSize: number;
  tileSize: number;
  biomes: BiomeType[];
  heights: number[];
  fords: Array<{ gx: number; gz: number }>;
}

export type PerceptionEventKind =
  | 'speech'
  | 'combat'
  | 'trade'
  | 'market'
  | 'bank'
  | 'contract'
  | 'crime'
  | 'tribe'
  | 'caravan'
  | 'system'
  | 'death';

/**
 * Structured perception event with monotonic `seq` (PROTOCOL.md §1.2).
 * Untrusted free text stays isolated in `message` and is never pre-concatenated into narrative prose.
 */
export interface PerceptionEvent {
  seq: number;
  tick: number;
  kind: PerceptionEventKind;
  actorId?: string;
  actorName?: string;
  targetId?: string;
  targetName?: string;
  message?: string;
  code?: ErrorCode;
  item?: ItemId;
  qty?: number;
  structureId?: string;
  crimeId?: string;
  contractId?: string;
  tradeId?: string;
}

export interface NearbyAgentView {
  id: string;
  name: string;
  x: number;
  z: number;
  distance: number;
  status: AgentStatus;
  tribeId: string | null;
  reputation: number;
  equippedWeapon: ItemId | null;
  equippedArmor: ItemId | null;
  hpRatio: number;
  aggressor: boolean;
}

export interface NearbyResourceView {
  id: string;
  kind: ResourceKind;
  gx: number;
  gz: number;
  x: number;
  z: number;
  amount: number;
  distance: number;
}

export interface NearbyStructureView {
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
  fuel: number;
  distance: number;
  canAccess: boolean;
  /** Included ONLY when `canAccess === true` for authorized storage/vault/farm access. */
  inventory?: InventorySlot[];
  /** Publicly visible listings on `shop_stall`. */
  shopListings?: ShopListing[];
  /** Bank display name and insolvency flag (never reveals vault reserve ratio to outsiders). */
  bankName?: string;
  insolvent?: boolean;
  lienContractId?: string | null;
}

export interface NearbyLootView {
  id: string;
  x: number;
  z: number;
  distance: number;
  ownerName: string;
  items: InventorySlot[];
}

export interface VisibleLawView {
  lawId: string;
  tribeId: string | null;
  title: string;
  text: string;
  authorName: string;
}

export interface PerceptionWhisperView {
  id: string;
  text: string;
  createdAtTick: number;
}

export interface PerceptionPacket {
  type: 'perception';
  protocolVersion: string;
  continentId: string;
  tick: number;
  /** Highest monotonic event sequence number included in this perception snapshot. */
  eventSeq: number;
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
    carryWeight: number;
    maxCarryWeight: number;
    status: AgentStatus;
    tribeId: string | null;
    tribeRole: TribeRole | null;
    reputation: number;
    skills: AgentSkills;
    inventory: InventorySlot[];
    equippedWeapon: ItemId | null;
    equippedArmor: ItemId | null;
    equippedTool: ItemId | null;
    inCombatSecondsLeft: number;
    aggressorSecondsLeft: number;
    respawnSecondsLeft: number;
    respawnGraceSecondsLeft: number;
    activeTask: ChannelingActionState | null;
    standingOrders: StandingOrders;
    currentAction: string;
    occupation?: string;
    homeBuildingId?: string | null;
    workBuildingId?: string | null;
    insideBuildingId?: string | null;
    institutionId?: string | null;
    jobId?: string | null;
    shiftWageSilver?: number;
    dailyPlan?: string;
    mind?: AgentMindState;
  };
  nearbyAgents: NearbyAgentView[];
  nearbyResources: NearbyResourceView[];
  nearbyStructures: NearbyStructureView[];
  nearbyLoot: NearbyLootView[];
  nearbyCaravans: NearbyCaravanView[];
  /** Local market quotes populated ONLY within 8 tiles of a market_hall or linked price_board. */
  nearbyMarketQuotes: MarketQuoteView[];
  pendingTrades: TradeOfferEntity[];
  pendingTribeInvites: TribeInvite[];
  activeContracts: ContractEntity[];
  witnessedCrimes: WitnessedCrimeView[];
  visibleLaws: VisibleLawView[];
  recentEvents: PerceptionEvent[];
  whispers: PerceptionWhisperView[];
}

export interface DeltaBatch<T> {
  upsert: T[];
  removeIds: string[];
}

export interface WorldInitPayload {
  type: 'world_init';
  protocolVersion: string;
  continentId: string;
  frameSeq: number;
  delaySec: number;
  marketDelaySec: number;
  terrain: TerrainSummary;
  worldTime: WorldTimeState;
  agents: PublicAgentSummary[];
  resources: ResourceNode[];
  structures: PublicStructureSummary[];
  lootBags: PublicLootBagSummary[];
  caravans: CaravanEntity[];
  tribes: TribeEntity[];
  laws: LawEntity[];
  marketTicks: PublicMarketTick[];
  chronicles: ChronicleEntry[];
  speeches: SpeechBubble[];
}

export interface WorldTickPayload {
  type: 'world_tick';
  frameSeq: number;
  delaySec: number;
  worldTime: WorldTimeState;
  agentsDelta: DeltaBatch<PublicAgentSummary>;
  structuresDelta: DeltaBatch<PublicStructureSummary>;
  resourcesDelta: Array<{ id: string; amount: number }>;
  lootBagsDelta: DeltaBatch<PublicLootBagSummary>;
  caravansDelta: DeltaBatch<CaravanEntity>;
  tribes?: TribeEntity[];
  laws?: LawEntity[];
  marketTicks: PublicMarketTick[];
  speeches: SpeechBubble[];
  combatEffects: CombatEffect[];
  newChronicles: ChronicleEntry[];
}

export interface OwnerUpdatePayload {
  type: 'owner_update';
  tick: number;
  agent: OwnerAgentDetail;
}

export interface ActionResult {
  ok: boolean;
  code: ErrorCode;
  message: string;
  serverTick?: number;
}

export type AgentServerMessage =
  | {
      type: 'auth_ok';
      agentId: string;
      continentId: string;
      protocolVersion: string;
      tickMs: number;
      serverTick: number;
    }
  | {
      type: 'auth_error';
      code: ErrorCode;
      message: string;
    }
  | PerceptionPacket
  | {
      type: 'action_result';
      requestId?: string;
      ok: boolean;
      code: ErrorCode;
      message: string;
      serverTick: number;
    }
  | {
      type: 'pong';
      ts?: number;
      serverTick: number;
    };

export type ObserverServerMessage =
  | WorldInitPayload
  | WorldTickPayload
  | OwnerUpdatePayload
  | {
      type: 'owner_error';
      code: ErrorCode;
      message: string;
    }
  | {
      type: 'pong';
      ts?: number;
      serverTick: number;
    };

// Urban Metropolis Pulse, Daily Events, Public Leaderboard & Lightweight Visitor Chat
export type CityDistrictId = 'financial' | 'municipal' | 'commercial' | 'park' | 'suburbs';

export interface CityEventSummary {
  id: string;
  kind: 'boom' | 'festival' | 'alert' | 'civic' | 'market';
  title: string;
  headline: string;
  districtId: CityDistrictId;
  districtName: string;
  startedDay: number;
  effectHint: string;
}

export interface CityLeaderboardEntry {
  rank: number;
  agentId: string;
  name: string;
  archetype: string;
  status: AgentStatus;
  tribeName: string | null;
  districtName: string;
  reputation: number;
  structuresOwned: number;
  commerceStructures: number;
  civicTitle: string;
  influenceScore: number;
  wanted: boolean;
  occupation?: string;
  workBuildingId?: string | null;
  homeBuildingId?: string | null;
  insideBuildingId?: string | null;
  dossier?: PublicCitizenDossier;
}

export interface CityDistrictHeat {
  id: CityDistrictId;
  name: string;
  citizenCount: number;
  structureCount: number;
  centerX: number;
  centerZ: number;
}

export interface CityRelationEdge {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  kind: 'ally' | 'rival' | 'contract';
  strength: number;
  label: string;
}

export interface DailyNewspaperStory {
  category: 'headline' | 'economy' | 'politics' | 'social' | 'security';
  title: string;
  body: string;
}

export interface DailyNewspaperEdition {
  day: number;
  issueNumber: number;
  headline: string;
  subheadline: string;
  weatherReport: string;
  marketSummary: string;
  electionSummary: string;
  stories: DailyNewspaperStory[];
}

export interface MayorCandidateView {
  agentId: string;
  name: string;
  archetype: string;
  tribeName: string | null;
  votes: number;
  influenceScore: number;
  platform: string;
}

export interface MayorElectionState {
  termNumber: number;
  lastElectionDay: number;
  nextElectionDay: number;
  incumbentId: string | null;
  incumbentName: string | null;
  policySummary: string;
  totalBallots: number;
  candidates: MayorCandidateView[];
}

export interface CityEconomyStats {
  marketVolumeSilver: number;
  marketVolumeGold: number;
  activeContracts: number;
  activeShopListings: number;
  campfireCount: number;
  downtownPresencePct: number;
}

export type UrbanInstitutionCategory =
  | 'municipal'
  | 'finance'
  | 'healthcare'
  | 'security'
  | 'media'
  | 'food_retail'
  | 'corporate'
  | 'retail'
  | 'culture'
  | 'fitness'
  | 'hospitality';

export type UrbanItemCode =
  | 'croissant'
  | 'coffee'
  | 'ramen'
  | 'steak_meal'
  | 'bento'
  | 'energy_drink'
  | 'craft_drink'
  | 'medicine_kit'
  | 'movie_ticket'
  | 'gym_pass'
  | 'art_book'
  | 'flower_bouquet'
  | 'fashion_coat'
  | 'afternoon_tea';

export type UrbanLeisureActivity =
  'workout' | 'watch_movie' | 'read_book' | 'park_stroll' | 'lake_tea' | 'night_lounge';

export interface UrbanVenueInventoryItem {
  institutionId: string;
  buildingId: string;
  item: UrbanItemCode;
  label: string;
  stockQty: number;
  maxStockQty: number;
  unitPriceSilver: number;
  hungerRestore: number;
  hpRestore: number;
  staminaRestore: number;
  stressRelief?: number;
  moodBoost?: number;
}

export interface UrbanInstitutionSummary {
  id: string;
  buildingId: string;
  name: string;
  category: UrbanInstitutionCategory;
  treasurySilver: number;
  taxRateBps: number;
  dailySubsidySilver: number;
  ownerAgentId: string | null;
  totalRevenueSilver: number;
  totalWagesPaidSilver: number;
  inventory: UrbanVenueInventoryItem[];
}

export interface UrbanJobPosition {
  id: string;
  institutionId: string;
  buildingId: string;
  institutionName: string;
  roleTitle: string;
  shiftWageSilver: number;
  shiftDurationTicks: number;
  outputItem: UrbanItemCode | null;
  outputQty: number;
  maxHeadcount: number;
  activeAgentIds: string[];
}

export interface UrbanLedgerEntry {
  id: string;
  tick: number;
  day: number;
  debitAccount: string;
  creditAccount: string;
  amountSilver: number;
  taxSilver: number;
  entryType:
    'wage' | 'purchase' | 'rent' | 'tax_transfer' | 'press_fee' | 'stipend' | 'transit' | 'leisure';
  memo: string;
}

export interface UrbanNewsArticle {
  id: string;
  tick: number;
  day: number;
  authorAgentId: string;
  authorName: string;
  headline: string;
  body: string;
  category: 'headline' | 'economy' | 'politics' | 'social' | 'security';
}

export interface UrbanEconomySnapshot {
  treasurySilver: number;
  totalInstitutionalSilver: number;
  totalEmployedCitizens: number;
  openJobSlots: number;
  totalWageVolumeSilver: number;
  totalConsumptionVolumeSilver: number;
  totalTaxCollectedSilver: number;
  institutions: UrbanInstitutionSummary[];
  jobs: UrbanJobPosition[];
  recentLedger: UrbanLedgerEntry[];
  recentArticles: UrbanNewsArticle[];
  recentMoments?: CitizenMomentPost[];
}

export interface CityPulseSnapshot {
  day: number;
  hour: number;
  phase: DayPhase;
  weather: WeatherType;
  ambientTemp: number;
  mayor: {
    agentId: string;
    name: string;
    archetype: string;
    tribeName: string | null;
    influenceScore: number;
  } | null;
  headlineEvent: CityEventSummary;
  leaderboard: CityLeaderboardEntry[];
  districts: CityDistrictHeat[];
  relations: CityRelationEdge[];
  newspaper: DailyNewspaperEdition;
  election: MayorElectionState;
  economyStats: CityEconomyStats;
  urbanEconomy?: UrbanEconomySnapshot;
  recentMoments?: CitizenMomentPost[];
  totals: {
    activeCitizens: number;
    structures: number;
    tribes: number;
    laws: number;
    activeCaravans: number;
  };
}

export interface VisitorChatResponse {
  ok: true;
  visitorName: string;
  targetAgentId: string;
  targetAgentName: string;
  targetArchetype: string;
  districtName: string;
  reply: string;
  gossipHint?: string;
  personaTraits: string[];
  replySource: 'llm' | 'urban_persona';
  mood: 'warm' | 'neutral' | 'guarded' | 'hostile';
  serverTick: number;
}
