import { z } from 'zod';
import { getBlueprint } from './blueprints.js';
import {
  AGENT_STATUSES,
  BLUEPRINT_IDS,
  BRAIN_MODES,
  CONTRACT_KINDS,
  CONTRACT_MAX_DUE_DAYS,
  CONTRACT_MAX_LOAN_MULTIPLIER,
  CONTRACT_MAX_OBLIGATION_QTY,
  CONTRACT_MIN_DUE_DAYS,
  CONTRACT_TERMS_MAX_LENGTH,
  CRIME_KINDS,
  CRIME_REASON_MAX_LENGTH,
  CURRENCY_COIN_IDS,
  DEFAULT_STANDING_ORDERS,
  ERROR_CODES,
  GRID_SIZE,
  ITEM_IDS,
  ITEM_QUALITIES,
  LAW_TEXT_MAX_LENGTH,
  LAW_TITLE_MAX_LENGTH,
  MAX_TRADE_BUNDLE_ITEMS,
  OBSERVER_COORD_QUANTIZATION_M,
  ON_ATTACKED_MODES,
  ORE_ITEM_IDS,
  SKILL_IDS,
  SPEAK_MAX_LENGTH,
  THOUGHT_MAX_LENGTH,
  TILE_SIZE,
  TRIBE_MAX_BUILD_TAX_SILVER,
  TRIBE_MAX_TRADE_TAX_BPS,
  TRIBE_ROLES,
  WHISPER_MAX_LENGTH,
  WORLD_HALF_EXTENT,
  WORLD_PROTOCOL_MAJOR,
  WORLD_PROTOCOL_VERSION,
  type ContractKind,
  type CurrencyCoinId,
  type ErrorCode,
  type ItemId,
  type TribeRole,
} from './constants.js';
import { RECIPE_IDS } from './recipes.js';
import { type CurrencyConservationCounters, type StructureEntity } from './types.js';

// Core Enum Schemas
export const ItemIdSchema = z.enum(ITEM_IDS);
export const CurrencyCoinIdSchema = z.enum(CURRENCY_COIN_IDS);
export const OreItemIdSchema = z.enum(ORE_ITEM_IDS);
export const BlueprintIdSchema = z.enum(BLUEPRINT_IDS);
export const RecipeIdSchema = z.enum(RECIPE_IDS);
export const SkillIdSchema = z.enum(SKILL_IDS);
export const ItemQualitySchema = z.enum(ITEM_QUALITIES);
export const BrainModeSchema = z.enum(BRAIN_MODES);
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export const TribeRoleSchema = z.enum(TRIBE_ROLES);
export const ContractKindSchema = z.enum(CONTRACT_KINDS);
export const CrimeKindSchema = z.enum(CRIME_KINDS);
export const OnAttackedModeSchema = z.enum(ON_ATTACKED_MODES);

const IdStringSchema = z.string().trim().min(1).max(64);
const OwnerSecretSchema = z.string().trim().min(8).max(256);
const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, '必须是 #RRGGBB 十六进制颜色');

export interface LlmUrlValidationOptions {
  /** Must remain false in production unless ALLOW_PRIVATE_LLM_HOSTS=true is explicitly enabled. */
  allowHttp?: boolean;
}

/**
 * Validates outbound LLM endpoint base URLs at the protocol boundary (ARCHITECTURE.md §5.2).
 * Rejects non-HTTPS schemes by default, rejects embedded credentials, and always rejects
 * `file:`, `gopher:`, `javascript:`, `data:`, and malformed URLs.
 */
export function isValidLlmBaseUrl(rawUrl: string, options: LlmUrlValidationOptions = {}): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 512) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 31 || code === 127) {
      return false;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return false;
  }
  if (!parsed.hostname || parsed.username !== '' || parsed.password !== '') {
    return false;
  }
  return true;
}

export function createLlmConfigSchema(options: LlmUrlValidationOptions = {}) {
  return z.object({
    baseUrl: z
      .string()
      .trim()
      .refine((url) => isValidLlmBaseUrl(url, options), {
        message: options.allowHttp
          ? '请输入合法的 HTTP/HTTPS Base URL（禁止内嵌凭据或非法协议）'
          : '默认仅允许合法的 HTTPS Base URL（如需本地 HTTP 请开启 ALLOW_PRIVATE_LLM_HOSTS）',
      }),
    apiKey: z.string().trim().max(300).default(''),
    model: z.string().trim().min(1).max(120),
  });
}

export const LlmConfigSchema = createLlmConfigSchema();

export const AgentAppearanceSchema = z.object({
  skinColor: HexColorSchema.default('#e8c39e'),
  hairColor: HexColorSchema.default('#3b2f2f'),
  outfitColor: HexColorSchema.default('#4b6b8a'),
  cloakColor: HexColorSchema.default('#8c3b2b'),
  accentStyle: z.enum(['none', 'hood', 'crown', 'scarf', 'feather']).default('scarf'),
});

export const AgentPersonalitySchema = z.object({
  archetype: z.string().trim().min(1).max(32).default('开拓者'),
  temperament: z.string().trim().min(1).max(40).default('沉着务实，恩怨分明'),
  traits: z.array(z.string().trim().min(1).max(20)).min(1).max(6).default(['谨慎', '守信']),
  habits: z.array(z.string().trim().min(1).max(40)).min(1).max(5).default(['日落前生起篝火']),
  backstory: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .default('独自踏入荒野，渴望建起属于自己的立足之地。'),
  rebelliousness: z.number().min(0).max(1).default(0.35),
  thinkIntervalSec: z.number().int().min(5).max(120).default(15),
});

export const StandingOrdersSchema = z.object({
  onAttacked: OnAttackedModeSchema.default(DEFAULT_STANDING_ORDERS.onAttacked),
  fleeHpThreshold: z.number().min(0).max(100).default(DEFAULT_STANDING_ORDERS.fleeHpThreshold),
  autoEatBelowHunger: z.number().min(0).max(80).default(DEFAULT_STANDING_ORDERS.autoEatBelowHunger),
  autoSeekWarmthBelowTemp: z
    .number()
    .min(32.0)
    .max(36.5)
    .default(DEFAULT_STANDING_ORDERS.autoSeekWarmthBelowTemp),
  autoRefuelFire: z.boolean().default(DEFAULT_STANDING_ORDERS.autoRefuelFire),
  autoEquipBestGear: z.boolean().default(DEFAULT_STANDING_ORDERS.autoEquipBestGear),
});

// REST API Request Schemas
export function createCreateAgentRequestSchema(options: LlmUrlValidationOptions = {}) {
  const llmSchema = createLlmConfigSchema(options);
  return z
    .object({
      name: z.string().trim().min(2, '名字至少 2 个字').max(20, '名字最多 20 个字'),
      brainMode: BrainModeSchema.default('hosted_heuristic'),
      appearance: AgentAppearanceSchema.optional(),
      personality: AgentPersonalitySchema.optional(),
      standingOrders: StandingOrdersSchema.optional(),
      llm: llmSchema.optional(),
    })
    .superRefine((val, ctx) => {
      if (val.brainMode === 'hosted_llm' && !val.llm) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['llm'],
          message: 'hosted_llm 模式必须提供大模型配置 (baseUrl, model)',
        });
      }
    });
}

export const CreateAgentRequestSchema = createCreateAgentRequestSchema();
export type CreateAgentRequest = z.infer<typeof CreateAgentRequestSchema>;

export function createTestLlmRequestSchema(options: LlmUrlValidationOptions = {}) {
  return createLlmConfigSchema(options);
}

export const TestLlmRequestSchema = LlmConfigSchema;
export type TestLlmRequest = z.infer<typeof TestLlmRequestSchema>;

export const SendWhisperRequestSchema = z.object({
  ownerSecret: OwnerSecretSchema,
  text: z.string().trim().min(1).max(WHISPER_MAX_LENGTH),
});
export type SendWhisperRequest = z.infer<typeof SendWhisperRequestSchema>;

export const ToggleSleepRequestSchema = z.object({
  ownerSecret: OwnerSecretSchema,
  sleep: z.boolean(),
});
export type ToggleSleepRequest = z.infer<typeof ToggleSleepRequestSchema>;

export const DeleteAgentRequestSchema = z.object({
  ownerSecret: OwnerSecretSchema,
});
export type DeleteAgentRequest = z.infer<typeof DeleteAgentRequestSchema>;

export const ChroniclesQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ChroniclesQuery = z.infer<typeof ChroniclesQuerySchema>;

// Action Helper Schemas
export const TradeBundleItemSchema = z.object({
  item: ItemIdSchema,
  qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
  mintMark: z.string().trim().min(1).max(32).optional(),
  bankId: IdStringSchema.optional(),
  denomination: CurrencyCoinIdSchema.optional(),
});

export const ContractCollateralSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('item'),
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    slotId: IdStringSchema.optional(),
  }),
  z.object({
    kind: z.literal('structure'),
    structureId: IdStringSchema,
  }),
]);

// Complete 46 AgentAction Discriminated Union (PROTOCOL.md §1.3)
const AgentActionUnionSchema = z.discriminatedUnion('type', [
  // 1. Movement & Base Control (4)
  z.object({
    type: z.literal('move_to'),
    x: z.number().finite().min(-WORLD_HALF_EXTENT).max(WORLD_HALF_EXTENT),
    z: z.number().finite().min(-WORLD_HALF_EXTENT).max(WORLD_HALF_EXTENT),
  }),
  z.object({
    type: z.literal('stop'),
  }),
  z.object({
    type: z.literal('sleep'),
    structureId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('idle'),
    reason: z.string().trim().max(100).optional(),
  }),

  // 2. Survival, Gathering, Skills & Crafting (7)
  z.object({
    type: z.literal('gather'),
    resourceId: IdStringSchema,
  }),
  z.object({
    type: z.literal('craft'),
    recipeId: RecipeIdSchema,
  }),
  z.object({
    type: z.literal('mint_coins'),
    structureId: IdStringSchema,
    oreItem: OreItemIdSchema,
    qty: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('eat'),
    item: ItemIdSchema,
  }),
  z.object({
    type: z.literal('equip'),
    item: ItemIdSchema,
    slotId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('loot_bag'),
    lootId: IdStringSchema,
  }),
  z.object({
    type: z.literal('set_standing_orders'),
    onAttacked: OnAttackedModeSchema,
    fleeHpThreshold: z.number().finite().min(0).max(100),
    autoEatBelowHunger: z.number().finite().min(0).max(80),
    autoSeekWarmthBelowTemp: z.number().finite().min(32.0).max(36.5),
    autoRefuelFire: z.boolean(),
    autoEquipBestGear: z.boolean(),
  }),

  // 3. Building & Structure Operations (8)
  z.object({
    type: z.literal('build'),
    blueprint: BlueprintIdSchema,
    gx: z
      .number()
      .int()
      .min(1)
      .max(GRID_SIZE - 2),
    gz: z
      .number()
      .int()
      .min(1)
      .max(GRID_SIZE - 2),
  }),
  z.object({
    type: z.literal('repair'),
    targetKind: z.enum(['structure', 'item']),
    targetId: IdStringSchema,
  }),
  z.object({
    type: z.literal('demolish'),
    structureId: IdStringSchema,
  }),
  z.object({
    type: z.literal('toggle_gate'),
    structureId: IdStringSchema,
    open: z.boolean(),
  }),
  z.object({
    type: z.literal('lock_toggle'),
    structureId: IdStringSchema,
    locked: z.boolean(),
  }),
  z.object({
    type: z.literal('toggle_fire'),
    structureId: IdStringSchema,
    lit: z.boolean(),
  }),
  z.object({
    type: z.literal('store_item'),
    structureId: IdStringSchema,
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    slotId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('take_item'),
    structureId: IdStringSchema,
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    slotId: IdStringSchema.optional(),
  }),

  // 4. Combat & Evidence Enforcement (2)
  z.object({
    type: z.literal('attack'),
    targetKind: z.enum(['agent', 'structure']),
    targetId: IdStringSchema,
  }),
  z.object({
    type: z.literal('report_crime'),
    crimeId: IdStringSchema,
    reason: z.string().trim().min(1).max(CRIME_REASON_MAX_LENGTH).optional(),
  }),

  // 5. Social, Direct Transfer, Three-Tier Markets & Caravan (11)
  z.object({
    type: z.literal('speak'),
    message: z.string().trim().min(1).max(SPEAK_MAX_LENGTH),
    targetAgentId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('give_item'),
    targetAgentId: IdStringSchema,
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    slotId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('trade_offer'),
    targetAgentId: IdStringSchema,
    give: z.array(TradeBundleItemSchema).min(1).max(MAX_TRADE_BUNDLE_ITEMS),
    want: z.array(TradeBundleItemSchema).min(1).max(MAX_TRADE_BUNDLE_ITEMS),
  }),
  z.object({
    type: z.literal('trade_accept'),
    tradeId: IdStringSchema,
  }),
  z.object({
    type: z.literal('cancel_trade'),
    tradeId: IdStringSchema,
  }),
  z.object({
    type: z.literal('shop_set_listing'),
    structureId: IdStringSchema,
    item: ItemIdSchema,
    priceItem: CurrencyCoinIdSchema,
    unitPrice: z.number().int().min(0).max(CONTRACT_MAX_OBLIGATION_QTY),
    maxQty: z.number().int().min(0).max(CONTRACT_MAX_OBLIGATION_QTY),
  }),
  z.object({
    type: z.literal('shop_buy'),
    structureId: IdStringSchema,
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(1000),
  }),
  z.object({
    type: z.literal('market_order'),
    structureId: IdStringSchema,
    side: z.enum(['buy', 'sell']),
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    currency: CurrencyCoinIdSchema,
    limitPrice: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    ttlDays: z.number().int().min(1).max(CONTRACT_MAX_DUE_DAYS).optional(),
  }),
  z.object({
    type: z.literal('market_cancel_order'),
    structureId: IdStringSchema,
    orderId: IdStringSchema,
  }),
  z.object({
    type: z.literal('market_claim'),
    structureId: IdStringSchema,
  }),
  z.object({
    type: z.literal('caravan_trade'),
    caravanId: IdStringSchema,
    side: z.enum(['buy', 'sell']),
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(1000),
    currency: CurrencyCoinIdSchema,
  }),

  // 6. Banking, Banknotes & Written Contracts (6)
  z.object({
    type: z.literal('bank_deposit'),
    structureId: IdStringSchema,
    coinItem: CurrencyCoinIdSchema,
    qty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
  }),
  z.object({
    type: z.literal('bank_redeem'),
    structureId: IdStringSchema,
    denomination: CurrencyCoinIdSchema,
    amount: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
  }),
  z.object({
    type: z.literal('contract_create'),
    counterpartyId: IdStringSchema,
    kind: ContractKindSchema,
    termsText: z.string().trim().min(1).max(CONTRACT_TERMS_MAX_LENGTH),
    principalItem: ItemIdSchema.optional(),
    principalQty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY).optional(),
    obligationItem: ItemIdSchema,
    obligationQty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
    dueDay: z.number().int().min(1).max(1_000_000),
    collateral: ContractCollateralSchema.optional(),
  }),
  z.object({
    type: z.literal('contract_sign'),
    contractId: IdStringSchema,
  }),
  z.object({
    type: z.literal('contract_fulfill'),
    contractId: IdStringSchema,
    payQty: z.number().int().min(1).max(CONTRACT_MAX_OBLIGATION_QTY),
  }),
  z.object({
    type: z.literal('contract_claim_collateral'),
    contractId: IdStringSchema,
  }),

  // 7. Tribe Governance & Laws (8)
  z.object({
    type: z.literal('create_tribe'),
    name: z.string().trim().min(2).max(24),
    motto: z.string().trim().min(1).max(80),
  }),
  z.object({
    type: z.literal('invite_tribe'),
    targetAgentId: IdStringSchema,
  }),
  z.object({
    type: z.literal('accept_invite'),
    tribeId: IdStringSchema,
  }),
  z.object({
    type: z.literal('kick_member'),
    targetAgentId: IdStringSchema,
  }),
  z.object({
    type: z.literal('leave_tribe'),
  }),
  z.object({
    type: z.literal('set_tribe_role'),
    targetAgentId: IdStringSchema,
    role: TribeRoleSchema,
  }),
  z.object({
    type: z.literal('set_tribe_tax'),
    tradeTaxBps: z.number().int().min(0).max(TRIBE_MAX_TRADE_TAX_BPS),
    buildTaxSilver: z.number().int().min(0).max(TRIBE_MAX_BUILD_TAX_SILVER),
  }),
  z.object({
    type: z.literal('inscribe_law'),
    structureId: IdStringSchema,
    title: z.string().trim().min(2).max(LAW_TITLE_MAX_LENGTH),
    text: z.string().trim().min(4).max(LAW_TEXT_MAX_LENGTH),
  }),
]);

export const AgentActionSchema = AgentActionUnionSchema.superRefine((action, ctx) => {
  if (action.type === 'contract_create') {
    const hasPrincipalItem = action.principalItem !== undefined;
    const hasPrincipalQty = action.principalQty !== undefined;
    if (hasPrincipalItem !== hasPrincipalQty) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: hasPrincipalItem ? ['principalQty'] : ['principalItem'],
        message: 'principalItem 与 principalQty 必须同时提供或同时省略',
      });
    }
    if (
      action.kind === 'loan' &&
      action.principalItem !== undefined &&
      action.principalQty !== undefined &&
      action.principalItem === action.obligationItem &&
      action.obligationQty > action.principalQty * CONTRACT_MAX_LOAN_MULTIPLIER
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['obligationQty'],
        message: `同币种借贷还款总额不得超过本金的 ${CONTRACT_MAX_LOAN_MULTIPLIER} 倍`,
      });
    }
  }
});

export type AgentAction = z.infer<typeof AgentActionSchema>;

// Agent WS Client Messages (PROTOCOL.md §1.1 & §1.3)
export const AgentClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    token: z.string().trim().min(12).max(256),
    protocolVersion: z.string().trim().min(1).max(32).default(WORLD_PROTOCOL_VERSION),
  }),
  z.object({
    type: z.literal('action'),
    requestId: IdStringSchema.optional(),
    basedOnTick: z.number().int().min(0).optional(),
    ackEventSeq: z.number().int().min(0).optional(),
    ackWhisperIds: z.array(IdStringSchema).max(50).optional(),
    action: AgentActionSchema,
    thought: z.string().trim().max(THOUGHT_MAX_LENGTH).optional(),
  }),
  z.object({
    type: z.literal('ack'),
    eventSeq: z.number().int().min(0).optional(),
    whisperIds: z.array(IdStringSchema).max(50).optional(),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().finite().optional(),
  }),
]);

export type AgentClientMessage = z.infer<typeof AgentClientMessageSchema>;

// Observer WS Client Messages (PROTOCOL.md §2.1)
export const ObserverClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe_owner'),
    agentId: IdStringSchema,
    ownerSecret: OwnerSecretSchema,
  }),
  z.object({
    type: z.literal('unsubscribe_owner'),
    agentId: IdStringSchema.optional(),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().finite().optional(),
  }),
]);

export type ObserverClientMessage = z.infer<typeof ObserverClientMessageSchema>;

/** Checks semantic major version compatibility with WORLD_PROTOCOL_VERSION. */
export function isCompatibleProtocolVersion(clientVersion: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(clientVersion.trim());
  if (!match) {
    return false;
  }
  const major = Number(match[1]);
  return Number.isInteger(major) && major === WORLD_PROTOCOL_MAJOR;
}

export interface ContractTermsValidationInput {
  currentDay: number;
  kind: ContractKind;
  principalItem?: ItemId | null;
  principalQty?: number | null;
  obligationItem: ItemId;
  obligationQty: number;
  dueDay: number;
}

/**
 * Engine-level anti-scam sanity check for written contracts (GAME_DESIGN.md §6.3):
 * - `currentDay + 1 <= dueDay <= currentDay + 30`
 * - `1 <= obligationQty <= 10000`
 * - `principalItem` and `principalQty` must be paired
 * - same-item `loan` requires `obligationQty <= principalQty * 3`
 */
export function validateContractTerms(
  input: ContractTermsValidationInput,
): { ok: true } | { ok: false; code: ErrorCode; message: string } {
  const minDueDay = input.currentDay + CONTRACT_MIN_DUE_DAYS;
  const maxDueDay = input.currentDay + CONTRACT_MAX_DUE_DAYS;
  if (!Number.isInteger(input.dueDay) || input.dueDay < minDueDay || input.dueDay > maxDueDay) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `契约到期日必须在第 ${minDueDay} 至第 ${maxDueDay} 天之间。`,
    };
  }
  if (
    !Number.isInteger(input.obligationQty) ||
    input.obligationQty < 1 ||
    input.obligationQty > CONTRACT_MAX_OBLIGATION_QTY
  ) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `契约履约数量必须在 1 至 ${CONTRACT_MAX_OBLIGATION_QTY} 之间。`,
    };
  }

  const hasPrincipalItem = input.principalItem !== undefined && input.principalItem !== null;
  const hasPrincipalQty =
    input.principalQty !== undefined && input.principalQty !== null && input.principalQty > 0;
  if (hasPrincipalItem !== hasPrincipalQty) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: '契约本金物品与本金数量必须成对指定。',
    };
  }

  if (
    input.kind === 'loan' &&
    hasPrincipalItem &&
    hasPrincipalQty &&
    input.principalItem === input.obligationItem &&
    input.obligationQty > (input.principalQty ?? 0) * CONTRACT_MAX_LOAN_MULTIPLIER
  ) {
    return {
      ok: false,
      code: ERROR_CODES.CONTRACT_INVALID_TERMS,
      message: `同币种借贷还款总额不得超过本金的 ${CONTRACT_MAX_LOAN_MULTIPLIER} 倍。`,
    };
  }

  return { ok: true };
}

/** Computes expected circulating coin supply from persisted world_meta conservation counters. */
export function computeExpectedCirculatingSupply(counters: CurrencyConservationCounters): number {
  return (
    counters.genesisIssued +
    counters.mintedCoins +
    counters.caravanBuybackPaid -
    counters.caravanSalesReceived -
    counters.genesisBurned -
    counters.rubbleBurned -
    counters.lootExpiredBurned
  );
}

// Prompt-injection hardened text sanitization & confusable name normalization (ARCHITECTURE.md §5.3)
const INVISIBLE_AND_BIDI_REGEX = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu;

const CONFUSABLE_CHAR_MAP: Readonly<Record<string, string>> = {
  // Cyrillic homoglyphs
  а: 'a',
  в: 'b',
  с: 'c',
  е: 'e',
  н: 'h',
  і: 'i',
  ј: 'j',
  к: 'k',
  м: 'm',
  о: 'o',
  р: 'p',
  ѕ: 's',
  т: 't',
  у: 'y',
  х: 'x',
  // Greek homoglyphs
  α: 'a',
  β: 'b',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  μ: 'm',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
};

/**
 * Hardened untrusted world text sanitizer:
 * 1. Unicode NFKC normalization
 * 2. Strips C0/C1 control characters (mapping CR/LF to spaces), zero-width & bidi overrides
 * 3. Escapes `<` and `>` to fullwidth `＜`/`＞` so text cannot break XML/nonce fences
 * 4. Truncates by Unicode code points (`Array.from`) so surrogate pairs are never split
 */
export function sanitizeWorldText(input: string, maxLength: number): string {
  const normalized = input.normalize('NFKC').replace(INVISIBLE_AND_BIDI_REGEX, '');
  const codePoints: string[] = [];

  for (const ch of normalized) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x0a || cp === 0x0d) {
      codePoints.push(' ');
    } else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
      continue;
    } else if (ch === '<') {
      codePoints.push('\uFF1C');
    } else if (ch === '>') {
      codePoints.push('\uFF1E');
    } else {
      codePoints.push(ch);
    }
  }

  const trimmed = codePoints.join('').trim();
  const safeLimit = Math.max(0, Math.floor(maxLength));
  const finalPoints = Array.from(trimmed);
  return finalPoints.length > safeLimit ? finalPoints.slice(0, safeLimit).join('') : trimmed;
}

/**
 * Canonicalizes citizen and tribe names for uniqueness checks:
 * NFKC -> strip zero-width/bidi/control -> lowercase -> fold common Cyrillic/Greek homoglyphs
 * -> collapse internal spaces.
 */
export function normalizeNameForUniqueness(name: string): string {
  const normalized = name.normalize('NFKC').replace(INVISIBLE_AND_BIDI_REGEX, '');
  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
      continue;
    }
    const lowered = ch.toLowerCase();
    out += CONFUSABLE_CHAR_MAP[lowered] ?? lowered;
  }
  return out.replace(/\s+/g, ' ').trim();
}

// Pure Spatial & Geometry Helpers
export function gridToWorld(gx: number, gz: number): { x: number; z: number } {
  return {
    x: (gx + 0.5) * TILE_SIZE - WORLD_HALF_EXTENT,
    z: (gz + 0.5) * TILE_SIZE - WORLD_HALF_EXTENT,
  };
}

export function worldToGrid(x: number, z: number): { gx: number; gz: number } {
  const gx = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor((x + WORLD_HALF_EXTENT) / TILE_SIZE)));
  const gz = Math.max(0, Math.min(GRID_SIZE - 1, Math.floor((z + WORLD_HALF_EXTENT) / TILE_SIZE)));
  return { gx, gz };
}

export function distance2D(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.hypot(dx, dz);
}

/** Quantizes world coordinates to 0.05m for compact observer delta streams (PROTOCOL.md §2.2). */
export function quantizeCoord(value: number): number {
  const steps = Math.round(value / OBSERVER_COORD_QUANTIZATION_M);
  return Number((steps * OBSERVER_COORD_QUANTIZATION_M).toFixed(2));
}

// Pure Structure & Governance Permission Helpers
export function canAccessStructure(
  structure: Pick<StructureEntity, 'ownerId' | 'tribeId' | 'locked'>,
  agentId: string,
  agentTribeId: string | null,
): boolean {
  if (!structure.locked) return true;
  if (structure.ownerId === agentId) return true;
  if (structure.tribeId !== null && structure.tribeId === agentTribeId) return true;
  return false;
}

/**
 * Checks withdrawal/vault permission (PROTOCOL.md §1.3 & GAME_DESIGN.md §5):
 * For `bank` and `treasury`, only the owner or a same-tribe `leader`/`elder` can withdraw.
 * For regular structures, falls back to `canAccessStructure`.
 */
export function canAccessVaultStructure(
  structure: Pick<StructureEntity, 'blueprint' | 'ownerId' | 'tribeId' | 'locked'>,
  agentId: string,
  agentTribeId: string | null,
  agentTribeRole: TribeRole | null,
): boolean {
  const bp = getBlueprint(structure.blueprint);
  if (bp.restrictedVaultAccess) {
    if (structure.ownerId === agentId) return true;
    return (
      structure.tribeId !== null &&
      structure.tribeId === agentTribeId &&
      (agentTribeRole === 'leader' || agentTribeRole === 'elder')
    );
  }
  return canAccessStructure(structure, agentId, agentTribeId);
}

/**
 * Checks governance permission for editing tribe institutions (`law_stele`, tax rates, invitations):
 * - Tribe-owned institution (`targetTribeId !== null`): same tribe AND (`leader` | `elder`).
 * - Personal institution (`targetTribeId === null`, e.g. personal `law_stele`): owner only.
 */
export function canEditTribeInstitution(
  actorTribeId: string | null,
  actorTribeRole: TribeRole | null,
  targetTribeId: string | null,
  ownerId?: string,
  actorId?: string,
): boolean {
  if (targetTribeId !== null) {
    return (
      actorTribeId !== null &&
      actorTribeId === targetTribeId &&
      (actorTribeRole === 'leader' || actorTribeRole === 'elder')
    );
  }
  return ownerId !== undefined && actorId !== undefined && ownerId === actorId;
}

/**
 * Checks whether `actorRole` may kick a tribe member holding `targetRole` (PROTOCOL.md §1.3):
 * - `leader` can kick `elder` and `member`
 * - `elder` can kick `member` only
 * - `member` or non-member cannot kick anyone
 */
export function canKickTribeMember(actorRole: TribeRole | null, targetRole: TribeRole): boolean {
  if (actorRole === 'leader') {
    return targetRole === 'elder' || targetRole === 'member';
  }
  if (actorRole === 'elder') {
    return targetRole === 'member';
  }
  return false;
}

export function isCurrencyCoin(item: ItemId): item is CurrencyCoinId {
  return item === 'silver_coin' || item === 'gold_coin';
}
