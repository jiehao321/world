import { z } from 'zod';
import {
  BLUEPRINT_IDS,
  BRAIN_MODES,
  GRID_SIZE,
  ITEM_IDS,
  LAW_TEXT_MAX_LENGTH,
  LAW_TITLE_MAX_LENGTH,
  SPEAK_MAX_LENGTH,
  THOUGHT_MAX_LENGTH,
  TILE_SIZE,
  WHISPER_MAX_LENGTH,
  WORLD_HALF_EXTENT,
} from './constants.js';
import { type StructureEntity } from './types.js';

export const ItemIdSchema = z.enum(ITEM_IDS);
export const BlueprintIdSchema = z.enum(BLUEPRINT_IDS);
export const BrainModeSchema = z.enum(BRAIN_MODES);

const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, '必须是 #RRGGBB 十六进制颜色');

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

export const LlmConfigSchema = z.object({
  baseUrl: z.string().url('请输入合法的 HTTP/HTTPS Base URL'),
  apiKey: z.string().trim().max(300).default(''),
  model: z.string().trim().min(1).max(120),
});

export const CreateAgentRequestSchema = z
  .object({
    name: z.string().trim().min(2, '名字至少 2 个字').max(20, '名字最多 20 个字'),
    brainMode: BrainModeSchema.default('hosted_heuristic'),
    appearance: AgentAppearanceSchema.optional(),
    personality: AgentPersonalitySchema.optional(),
    llm: LlmConfigSchema.optional(),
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

export const TestLlmRequestSchema = LlmConfigSchema;

export const SendWhisperRequestSchema = z.object({
  ownerSecret: z.string().trim().min(8),
  text: z.string().trim().min(1).max(WHISPER_MAX_LENGTH),
});

export const ToggleSleepRequestSchema = z.object({
  ownerSecret: z.string().trim().min(8),
  sleep: z.boolean(),
});

export const AgentActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('move_to'),
    x: z.number().min(-WORLD_HALF_EXTENT).max(WORLD_HALF_EXTENT),
    z: z.number().min(-WORLD_HALF_EXTENT).max(WORLD_HALF_EXTENT),
  }),
  z.object({
    type: z.literal('gather'),
    resourceId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('craft'),
    recipeId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('eat'),
    item: ItemIdSchema,
  }),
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
    type: z.literal('toggle_gate'),
    structureId: z.string().min(1).max(64),
    open: z.boolean(),
  }),
  z.object({
    type: z.literal('store_item'),
    structureId: z.string().min(1).max(64),
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('take_item'),
    structureId: z.string().min(1).max(64),
    item: ItemIdSchema,
    qty: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('speak'),
    message: z.string().trim().min(1).max(SPEAK_MAX_LENGTH),
    targetAgentId: z.string().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal('trade_offer'),
    targetAgentId: z.string().min(1).max(64),
    giveItem: ItemIdSchema,
    giveQty: z.number().int().min(1).max(100),
    wantItem: ItemIdSchema,
    wantQty: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('trade_accept'),
    tradeId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('attack'),
    targetKind: z.enum(['agent', 'structure']),
    targetId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('loot_bag'),
    lootId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('create_tribe'),
    name: z.string().trim().min(2).max(24),
    motto: z.string().trim().min(1).max(80),
  }),
  z.object({
    type: z.literal('join_tribe'),
    tribeId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal('leave_tribe'),
  }),
  z.object({
    type: z.literal('inscribe_law'),
    structureId: z.string().min(1).max(64),
    title: z.string().trim().min(2).max(LAW_TITLE_MAX_LENGTH),
    text: z.string().trim().min(4).max(LAW_TEXT_MAX_LENGTH),
  }),
  z.object({
    type: z.literal('report_crime'),
    accusedAgentId: z.string().min(1).max(64),
    reason: z.string().trim().min(2).max(160),
  }),
  z.object({
    type: z.literal('sleep'),
    structureId: z.string().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal('idle'),
    reason: z.string().trim().max(100).optional(),
  }),
]);

export type AgentAction = z.infer<typeof AgentActionSchema>;
export type CreateAgentRequest = z.infer<typeof CreateAgentRequestSchema>;

export const AgentClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    token: z.string().trim().min(12).max(128),
  }),
  z.object({
    type: z.literal('action'),
    requestId: z.string().max(64).optional(),
    action: AgentActionSchema,
    thought: z.string().trim().max(THOUGHT_MAX_LENGTH).optional(),
  }),
  z.object({
    type: z.literal('ping'),
    ts: z.number().optional(),
  }),
]);

export type AgentClientMessage = z.infer<typeof AgentClientMessageSchema>;

export interface ActionResult {
  ok: boolean;
  code: string;
  message: string;
}

export function sanitizeWorldText(input: string, maxLength: number): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 10 || code === 13) {
      out += ' ';
    } else if (code >= 32 && code !== 127) {
      out += input[i] ?? '';
    }
  }
  const cleaned = out.trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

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
