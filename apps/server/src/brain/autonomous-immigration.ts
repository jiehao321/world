import {
  getCityBuildingById,
  gridToWorld,
  isUrbanSolidObstacleTile,
  normalizeNameForUniqueness,
  sanitizeWorldText,
  type AgentAppearance,
} from '@world/shared';
import { z } from 'zod';
import { type SeedLlmConfig } from '../config.js';
import { type DnsResolverFn } from '../security/ssrf.js';
import { type WorldEngine } from '../world/engine.js';
import { isTilePassableForAgent } from '../world/pathfinding.js';
import { type ServerAgentRecord } from '../world/types.js';
import { requestLlmStructuredJson } from './llm-client.js';

const HexColorField = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .catch('#4b6b8a');

const GeneratedImmigrantSchema = z.object({
  citizens: z
    .array(
      z.object({
        name: z.string().trim().min(2).max(16),
        archetype: z.string().trim().min(2).max(28),
        temperament: z.string().trim().min(4).max(40),
        traits: z.array(z.string().trim().min(1).max(16)).min(2).max(5),
        habits: z.array(z.string().trim().min(2).max(36)).min(1).max(4),
        backstory: z.string().trim().min(12).max(240),
        dailyPlan: z.string().trim().min(6).max(100),
        mbti: z.string().trim().min(4).max(8).catch('ENFP'),
        chronotype: z.enum(['early_bird', 'day_active', 'night_owl']).catch('day_active'),
        socialStyle: z.enum(['introvert', 'ambivert', 'extrovert']).catch('ambivert'),
        spendingStyle: z.enum(['frugal', 'balanced', 'hedonist', 'ambitious']).catch('balanced'),
        speechStyle: z.string().trim().min(4).max(60).catch('自然口语化、有生活气息'),
        coreValue: z.string().trim().min(4).max(60).catch('在星城靠实力过上有温度的生活'),
        rebelliousness: z.number().min(0.05).max(0.85).catch(0.3),
        skinColor: HexColorField,
        hairColor: HexColorField,
        outfitColor: HexColorField,
        cloakColor: HexColorField,
        accentStyle: z.enum(['none', 'hood', 'crown', 'scarf', 'feather']).catch('scarf'),
      }),
    )
    .min(1)
    .max(4),
});

/**
 * Dynamically calls the live upstream LLM to invent 100% original, non-hardcoded new citizens
 * immigrating into Star City (`hosted_llm`), with zero preset names or static templates.
 */
export async function spawnAutonomousImmigrantBatch(options: {
  engine: WorldEngine;
  seedLlm: SeedLlmConfig;
  batchSize: number;
  allowPrivateHosts: boolean;
  ssrfLookup?: DnsResolverFn;
}): Promise<ServerAgentRecord[]> {
  const { engine, seedLlm, batchSize, allowPrivateHosts, ssrfLookup } = options;
  const count = Math.max(1, Math.min(3, Math.floor(batchSize)));

  const existingNames = Array.from(engine.state.agents.values()).map((a) => a.name);
  const openJobsSummary = Array.from(engine.state.jobPositions.values())
    .filter((j) => j.activeAgentIds.length < j.maxHeadcount)
    .sort((a, b) => a.activeAgentIds.length - b.activeAgentIds.length)
    .map(
      (j) =>
        `${j.institutionName}·${j.roleTitle}(在岗${j.activeAgentIds.length}/${j.maxHeadcount},薪${j.shiftWageSilver})`,
    )
    .slice(0, 14)
    .join('、');

  const systemPrompt = [
    '你是现代像素大都会「像素星城 (Star City)」的人口与心理画像生成引擎。',
    '请完全原创生成一批刚刚乘城际快线抵达星城地铁站的新移民角色档案，绝对不要使用陈词滥调或重复名字。',
    '每位新市民都必须是独立的“活人”：有鲜明迥异的 MBTI、作息节律（早起鸟/白昼派/夜猫子）、社交电量风格（内向/中庸/外向）、消费观（节俭储蓄/均衡理性/品质享乐/进取野心）、独特的说话口吻与人生信条！',
    '严格只输出如下 JSON 格式：',
    '{"citizens":[{"name":"2-4字真实感中文姓名","archetype":"职业志向定位","temperament":"性情特点","traits":["特质1","特质2","特质3"],"habits":["日常习惯1","日常习惯2"],"backstory":"为什么来到像素星城打拼的个人故事","dailyPlan":"抵达星城第一天的具体打算（租房、应聘、喝咖啡、健身或逛书店等）","mbti":"INTJ|ENFP|ISFP|ESTJ等","chronotype":"early_bird|day_active|night_owl","socialStyle":"introvert|ambivert|extrovert","spendingStyle":"frugal|balanced|hedonist|ambitious","speechStyle":"独特的说话语气与习惯用词","coreValue":"内心最看重的人生准则","rebelliousness":0.3,"skinColor":"#eac4a3","hairColor":"#2c221e","outfitColor":"#3b6998","cloakColor":"#7a4b3a","accentStyle":"scarf"}]}',
  ].join('\n');

  const userPrompt = [
    `请原创生成 ${count} 位全新的星城移民角色。`,
    existingNames.length > 0
      ? `注意：城内已有居民姓名【${existingNames.join('、')}】，新角色姓名必须与他们完全不同！`
      : '当前星城刚刚开城迎客，请创造首批多元职业的鲜活新市民！',
    openJobsSummary
      ? `目前城内急需招聘的真实岗位有：${openJobsSummary}。请让新市民的职业志向自然覆盖不同领域（餐饮、金融、医疗、传媒、科技、市政等）。`
      : '',
  ].join('\n');

  const generated = await requestLlmStructuredJson(
    {
      baseUrl: seedLlm.baseUrl,
      apiKey: seedLlm.apiKey,
      model: seedLlm.model,
      fallbackModel: seedLlm.fallbackModel,
      ...(seedLlm.secondary ? { fallbackEndpoint: seedLlm.secondary } : {}),
    },
    systemPrompt,
    userPrompt,
    GeneratedImmigrantSchema,
    {
      allowPrivateHosts,
      timeoutMs: 28_000,
      maxTokens: 1200,
      temperature: 0.88,
      lookup: ssrfLookup,
    },
  );

  const metro = getCityBuildingById('mp_metro_station');
  const existingNormalized = new Set(
    Array.from(engine.state.agents.values()).map((a) => a.normalizedName),
  );

  const baseGx = metro?.doorTile.gx ?? 24;
  const baseGz = metro?.doorTile.gz ?? 36;
  const passablePlazaTiles: Array<{ gx: number; gz: number }> = [];
  for (let r = 0; r <= 4; r += 1) {
    for (let dz = -r; dz <= r; dz += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const gx = baseGx + dx;
        const gz = baseGz + dz;
        if (
          !isUrbanSolidObstacleTile(gx, gz) &&
          isTilePassableForAgent(
            gx,
            gz,
            '__spawn_probe__',
            null,
            engine.state.terrain,
            engine.state.structureByTile,
            engine.state.structures,
            engine.state.config.urbanMode,
          )
        ) {
          passablePlazaTiles.push({ gx, gz });
        }
      }
    }
  }

  const spawned: ServerAgentRecord[] = [];
  for (let i = 0; i < generated.citizens.length; i += 1) {
    const spec = generated.citizens[i]!;
    const cleanName = sanitizeWorldText(spec.name, 16);
    const norm = normalizeNameForUniqueness(cleanName);
    if (cleanName.length < 2 || existingNormalized.has(norm)) {
      continue;
    }

    const pickedTile = passablePlazaTiles[i % Math.max(1, passablePlazaTiles.length)] ?? {
      gx: baseGx,
      gz: baseGz,
    };
    const spawnWorld = gridToWorld(pickedTile.gx, pickedTile.gz);

    const appearance: AgentAppearance = {
      skinColor: spec.skinColor,
      hairColor: spec.hairColor,
      outfitColor: spec.outfitColor,
      cloakColor: spec.cloakColor,
      accentStyle: spec.accentStyle,
    };

    try {
      const useSecondary =
        seedLlm.secondary !== undefined && (engine.state.agents.size + i) % 2 === 1;
      const chosenLlm = useSecondary ? seedLlm.secondary! : seedLlm;

      const created = engine.createAgent({
        name: cleanName,
        brainMode: 'hosted_llm',
        appearance,
        personality: {
          archetype: sanitizeWorldText(spec.archetype, 28),
          temperament: sanitizeWorldText(spec.temperament, 40),
          traits: spec.traits.map((t) => sanitizeWorldText(t, 16)).filter(Boolean),
          habits: spec.habits.map((h) => sanitizeWorldText(h, 36)).filter(Boolean),
          backstory: sanitizeWorldText(spec.backstory, 240),
          rebelliousness: spec.rebelliousness,
          thinkIntervalSec: 12,
          mbti: sanitizeWorldText(spec.mbti, 8),
          chronotype: spec.chronotype,
          socialStyle: spec.socialStyle,
          spendingStyle: spec.spendingStyle,
          speechStyle: sanitizeWorldText(spec.speechStyle, 60),
          coreValue: sanitizeWorldText(spec.coreValue, 60),
        },
        llm: {
          baseUrl: chosenLlm.baseUrl,
          apiKey: chosenLlm.apiKey,
          model: chosenLlm.model,
        },
        spawnPos: { x: spawnWorld.x, z: spawnWorld.z },
      });

      created.agent.dailyPlan = sanitizeWorldText(spec.dailyPlan, 120);
      created.agent.currentAction = '乘星环地铁抵达星城';
      engine.createContext().addMemory(created.agent, {
        kind: 'observation',
        importance: 7,
        summary: `乘城际快线抵达星城地铁站，带着 15 枚星元银币开启新生活。今日计划：${created.agent.dailyPlan}`,
      });
      engine.state.dirty.markUpsert('agents', created.agent.id);
      existingNormalized.add(norm);
      spawned.push(created.agent);
    } catch (err: unknown) {
      console.warn('[AutonomousImmigration] Skipped duplicate/invalid immigrant:', err);
    }
  }

  if (spawned.length > 0) {
    engine.flushSafe();
  }
  return spawned;
}
