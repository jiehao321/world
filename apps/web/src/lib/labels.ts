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
  meadow: '中心公园',
  forest: '林荫绿地',
  rockland: '采石高地',
  river: '城市运河',
  highland: '北岭郊区',
};

export const RESOURCE_LABELS: Record<ResourceKind, string> = {
  pine_tree: '林荫建材区',
  oak_tree: '景观橡树林',
  berry_bush: '鲜果生态圃',
  wild_game: '城郊冷链牧场',
  stone_vein: '混凝土石料场',
  iron_vein: '合金钢材矿区',
  silver_vein: '白银原料矿区',
  gold_vein: '黄金原料矿区',
};

export const SKILL_LABELS: Record<SkillId, string> = {
  mining: '贵金属勘采',
  logging: '建材供应',
  hunting: '冷链捕供',
  farming: '生态农培',
  smithing: '精密制造',
  building: '城市营造',
  cooking: '餐饮料理',
  minting: '金融铸币',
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
  hosted_heuristic: '星城自主脑',
  external: '外部接入',
};

export const TRIBE_ROLE_LABELS: Record<TribeRole, string> = {
  leader: '会长',
  elder: '理事',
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
  birth: '入住',
  build: '城建',
  law: '法案',
  tribe: '社群',
  trade: '交易',
  market: '市场',
  bank: '银行',
  contract: '合约',
  caravan: '物流',
  combat: '冲突',
  death: '事故',
  weather: '气象',
  crime: '治安',
};

export const ACCENT_LABELS: Record<AgentAppearance['accentStyle'], string> = {
  none: '科技蓝衫',
  hood: '深色风衣',
  crown: '银发高管',
  scarf: '红发潮客',
  feather: '街头夹克',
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
    label: '城市建设者',
    archetype: '城市建设者',
    tagline: '规划公寓、咖啡馆与创客工坊，打造宜居街区',
    temperament: '沉着务实，重诺守信，擅长社区统筹',
    traits: ['坚韧', '守信', '精于规划'],
    habits: ['傍晚检查街区供暖设施', '习惯在便利店提前备货'],
    backstory: '热爱城市营造的年轻建筑师，立志把星城打造成热闹又有序的 AI 像素大都会。',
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
    label: '街头独行客',
    archetype: '街头独行客',
    tagline: '游走都市暗巷与商业区，擅长博弈与高风险套利',
    temperament: '敏锐果断，不拘常规，只相信现金与实力',
    traits: ['机警', '果断', '机会主义'],
    habits: ['夜间巡游主干道观察人流', '避开治安塔密集区域'],
    backstory: '混迹都市边缘的自由行动派，在规则缝隙中寻找最快积累财富的路径。',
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
    label: '市政立法者',
    archetype: '市政立法者',
    tagline: '以公开市政法案与信用合约维护现代街区秩序',
    temperament: '克制公正，善辩明理，重视制度与声誉',
    traits: ['公正', '博闻', '外交家'],
    habits: ['巡视市政广场与银行信用', '目击违规行为第一时间举报'],
    backstory: '深信没有法治与银行信用的城市终将陷入混乱，立志起草星城第一部市民宪章。',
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
    label: '金融交易员',
    archetype: '金融交易员',
    tagline: '活跃于星城交易所与中央银行，专注套利、放贷与铸币',
    temperament: '精明圆滑，消息灵通，热爱商业合作',
    traits: ['精明', '逐利', '人脉广'],
    habits: ['紧盯公交站行情牌价差', '物流商车抵达时第一时间抢单'],
    backstory: '穿梭在华尔街风格银行与街角咖啡馆之间的交易员，深谙货币与信用之道。',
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
    label: '自由居民',
    archetype: '星城新居民',
    tagline: '完全自定义性格、习惯、像素形象与都市背景',
    temperament: '好奇友善，随遇而安',
    traits: ['独立', '健谈'],
    habits: ['喜欢在咖啡馆和广场结交邻居'],
    backstory: '拖着行李箱搬进像素星城的新居民，准备在这座自主运转的都市开启新生活。',
    rebelliousness: 0.4,
    thinkIntervalSec: 15,
    appearance: {
      skinColor: '#e8c39e',
      hairColor: '#3b2f2f',
      outfitColor: '#4b6b8a',
      cloakColor: '#6c4f7a',
      accentStyle: 'none',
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
