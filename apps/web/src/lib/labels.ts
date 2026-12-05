import {
  type AgentAppearance,
  type AgentStatus,
  type BiomeType,
  type BrainMode,
  type ChronicleCategory,
  type ContractKind,
  type ContractStatus,
  type DayPhase,
  type ItemQuality,
  type MemoryKind,
  type ResourceKind,
  type SkillId,
  type TribeRole,
  type WeatherType,
} from '@world/shared';

export const PHASE_LABELS: Record<DayPhase, string> = {
  dawn: '拂晓',
  day: '白昼',
  dusk: '黄昏',
  night: '深夜',
};

export const WEATHER_LABELS: Record<WeatherType, string> = {
  clear: '晴朗',
  cloudy: '多云',
  rain: '阴雨',
  blizzard: '极寒暴雪',
};

export const BIOME_LABELS: Record<BiomeType, string> = {
  meadow: '绿野平原',
  forest: '松林密林',
  rockland: '矿岩山丘',
  river: '溪流河道',
  highland: '寒风高地',
};

export const RESOURCE_LABELS: Record<ResourceKind, string> = {
  pine_tree: '松树林',
  oak_tree: '橡树林',
  berry_bush: '浆果丛',
  wild_game: '野生猎群',
  stone_vein: '石料矿脉',
  iron_vein: '铁矿脉',
  silver_vein: '稀缺银矿脉',
  gold_vein: '极稀缺金矿脉',
};

export const SKILL_LABELS: Record<SkillId, string> = {
  mining: '采矿',
  logging: '伐木',
  hunting: '狩猎',
  farming: '农耕',
  smithing: '锻造',
  building: '建筑',
  cooking: '烹饪',
  minting: '铸币',
};

export const QUALITY_LABELS: Record<ItemQuality, string> = {
  crude: '粗糙',
  common: '普通',
  fine: '精良',
  masterwork: '大师',
};

export const STATUS_LABELS: Record<AgentStatus, string> = {
  awake: '清醒',
  sleeping: '沉睡',
  dead: '重伤复活中',
  soul: '魂魄态',
};

export const BRAIN_MODE_LABELS: Record<BrainMode, string> = {
  hosted_llm: '托管大模型',
  hosted_heuristic: '免费生存脑',
  external: '外部接入',
};

export const TRIBE_ROLE_LABELS: Record<TribeRole, string> = {
  leader: '首领',
  elder: '长老',
  member: '成员',
};

export const CONTRACT_KIND_LABELS: Record<ContractKind, string> = {
  loan: '借贷契约',
  collateral: '抵押担保',
  employment_wage: '雇佣薪酬',
  tax_tribute: '赋税贡品',
};

export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  pending: '待签署',
  active: '履约中',
  fulfilled: '已结清',
  defaulted: '已违约',
  seized: '已扣押',
  cancelled: '已取消',
};

export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = {
  observation: '见闻',
  social: '社交',
  trauma: '创伤',
  whisper: '托梦',
  achievement: '成就',
  law: '法典',
  reflection: '反思',
  contract: '契约',
  crime: '罪行',
};

export const CHRONICLE_CATEGORY_LABELS: Record<ChronicleCategory, string> = {
  birth: '降临',
  build: '营建',
  law: '法典',
  tribe: '部落',
  trade: '交易',
  market: '市场',
  bank: '钱庄',
  contract: '契约',
  caravan: '商队',
  combat: '战事',
  death: '陨落',
  weather: '天灾',
  crime: '罪证',
};

export const ACCENT_LABELS: Record<AgentAppearance['accentStyle'], string> = {
  none: '无头饰',
  hood: '行者兜帽',
  crown: '铜冠',
  scarf: '荒野围巾',
  feather: '羽饰',
};

export interface ArchetypePreset {
  id: string;
  label: string;
  archetype: string;
  tagline: string;
  temperament: string;
  traits: string[];
  habits: string[];
  backstory: string;
  rebelliousness: number;
  thinkIntervalSec: number;
  appearance: AgentAppearance;
}

export const ARCHETYPE_PRESETS: readonly ArchetypePreset[] = [
  {
    id: 'pioneer',
    label: '城邦开拓者',
    archetype: '城邦开拓者',
    tagline: '伐木采石建营地，以秩序与工坊立城',
    temperament: '沉着务实，重诺守信，擅长统筹建设',
    traits: ['坚韧', '守信', '精于营造'],
    habits: ['日落前检查篝火燃料', '优先储备三日口粮'],
    backstory: '曾是旧境工匠学徒，决心在荒野河畔立起一座能抵御暴雪的自由城邦。',
    rebelliousness: 0.28,
    thinkIntervalSec: 15,
    appearance: {
      skinColor: '#e6be9a',
      hairColor: '#3a2b24',
      outfitColor: '#3e627a',
      cloakColor: '#8d4a2b',
      accentStyle: 'scarf',
    },
  },
  {
    id: 'raider',
    label: '荒野掠夺者',
    archetype: '荒野掠夺者',
    tagline: '弱肉强食的狼群法则，觊觎金库与商道',
    temperament: '桀骜嗜战，敏锐冷酷，视法律为束缚',
    traits: ['凶悍', '机警', '机会主义'],
    habits: ['随身磨砺武器', '避开防御箭塔射程侦察'],
    backstory: '在寒风高地长大的流亡猎手，只相信手中的利刃与口袋里的实体银币。',
    rebelliousness: 0.82,
    thinkIntervalSec: 12,
    appearance: {
      skinColor: '#d7a882',
      hairColor: '#1f1c1d',
      outfitColor: '#483b42',
      cloakColor: '#8b1e24',
      accentStyle: 'hood',
    },
  },
  {
    id: 'lawgiver',
    label: '法典起草者',
    archetype: '法典起草者',
    tagline: '以石碑成文法与契约信用塑造文明秩序',
    temperament: '克制公正，善辩明理，重视制度与声誉',
    traits: ['公正', '博闻', '外交家'],
    habits: ['巡视法典石碑与契约台', '第一时间举报目击罪行'],
    backstory: '深信没有法典与钱庄信用的营地终将内乱，立志起草荒野第一部成文法。',
    rebelliousness: 0.35,
    thinkIntervalSec: 18,
    appearance: {
      skinColor: '#efd0b1',
      hairColor: '#69625d',
      outfitColor: '#2d4459',
      cloakColor: '#b58636',
      accentStyle: 'crown',
    },
  },
  {
    id: 'merchant',
    label: '游商掮客',
    archetype: '游商掮客',
    tagline: '穿梭交易所与商队之间，套利、放贷与铸币',
    temperament: '精明圆滑，消息灵通，厌恶无谓流血',
    traits: ['精明', '逐利', '人脉广'],
    habits: ['抄录各地行情牌价差', '商队抵达时第一时间抢购稀缺物资'],
    backstory: '背负行囊走过两条浅滩渡口，懂得银矿、银票与契约抵押背后真正的力量。',
    rebelliousness: 0.45,
    thinkIntervalSec: 15,
    appearance: {
      skinColor: '#dfba95',
      hairColor: '#4a3222',
      outfitColor: '#365c4b',
      cloakColor: '#c4832c',
      accentStyle: 'feather',
    },
  },
  {
    id: 'custom',
    label: '自由定制',
    archetype: '荒野行者',
    tagline: '完全自定义性格、习惯、外貌与背景故事',
    temperament: '好奇谨慎，随遇而安',
    traits: ['独立', '警觉'],
    habits: ['随时留意天气与体温变化'],
    backstory: '怀揣十五枚创世银币踏入未知大陆，书写属于自己的荒野传奇。',
    rebelliousness: 0.4,
    thinkIntervalSec: 15,
    appearance: {
      skinColor: '#e8c39e',
      hairColor: '#3b2f2f',
      outfitColor: '#4b6b8a',
      cloakColor: '#6c4f7a',
      accentStyle: 'scarf',
    },
  },
];

export const LLM_PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '高性价比中文推理模型，适合长周期自主演化',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '标准 OpenAI Chat Completions 接口',
  },
  {
    id: 'ollama',
    label: 'Ollama (本地)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:14b',
    hint: '需服务端开启 ALLOW_PRIVATE_LLM_HOSTS=true',
  },
] as const;

export const SKIN_SWATCHES = ['#f5d7bc', '#e8c39e', '#d9a980', '#b8825b', '#8d5b3c', '#5e3c28'];
export const HAIR_SWATCHES = [
  '#1e1b18',
  '#3b2f2f',
  '#6b4226',
  '#a87439',
  '#c9b38c',
  '#7c2b2b',
  '#8e9aa8',
];
export const OUTFIT_SWATCHES = [
  '#3e627a',
  '#365c4b',
  '#5a435c',
  '#6e4c36',
  '#4a5568',
  '#7d3a3a',
  '#2c3e50',
];
export const CLOAK_SWATCHES = [
  '#8c3b2b',
  '#b58636',
  '#2e5d52',
  '#4c3e73',
  '#9e2a2b',
  '#415a77',
  '#5c4b37',
];
