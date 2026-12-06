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
  awake: '在线活跃',
  sleeping: '公寓安睡',
  dead: '医院急救中',
  soul: '离线休整',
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
  loan: '商业信贷合约',
  collateral: '资产抵押担保',
  employment_wage: '绩效薪酬协议',
  tax_tribute: '商会会费协议',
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
  observation: '都市见闻',
  social: '人际交往',
  trauma: '突发经历',
  whisper: '潜意识直觉',
  achievement: '职业高光',
  law: '市政公约',
  reflection: '内心反思',
  contract: '商业合约',
  crime: '治安记录',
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
  mbti: string;
  chronotype: 'early_bird' | 'day_active' | 'night_owl';
  socialStyle: 'introvert' | 'ambivert' | 'extrovert';
  spendingStyle: 'frugal' | 'balanced' | 'hedonist' | 'ambitious';
  speechStyle: string;
  coreValue: string;
  rebelliousness: number;
  thinkIntervalSec: number;
  appearance: AgentAppearance;
}

export const ARCHETYPE_PRESETS: readonly ArchetypePreset[] = [
  {
    id: 'barista',
    label: '精品咖啡主理人',
    archetype: '精品咖啡与烘焙师',
    tagline: '热爱手冲瑰夏与现烤可颂，用香气连接整条商业步行街',
    temperament: '温暖健谈，审美在线，善于倾听客人的心事',
    traits: ['细腻', '热情', '生活美学家'],
    habits: ['清晨第一件事测试咖啡豆研磨度', '傍晚去花艺温室挑一束鲜花装点桌面'],
    backstory: '告别大厂格子间搬进像素星城，立志在商业步行街做出全城最治愈的手冲咖啡与可颂。',
    mbti: 'ENFP',
    chronotype: 'early_bird',
    socialStyle: 'extrovert',
    spendingStyle: 'hedonist',
    speechStyle: '温柔轻快，常带着咖啡与烘焙香气的比喻',
    coreValue: '认真对待每一杯手冲，珍惜人与人面对面的温度',
    rebelliousness: 0.28,
    thinkIntervalSec: 14,
    appearance: {
      skinColor: '#e6be9a',
      hairColor: '#3a2b24',
      outfitColor: '#3e627a',
      cloakColor: '#8d4a2b',
      accentStyle: 'scarf',
    },
  },
  {
    id: 'ai_engineer',
    label: 'AI 系统架构师',
    archetype: 'AI 城市系统工程师',
    tagline: '常驻 AI 创新大厦与萤火书店，痴迷算法效率与独立黑胶',
    temperament: '冷静理性，逻辑严密，外冷内热',
    traits: ['极客', '专注', '实事求是'],
    habits: ['深夜去拉面馆吃一碗豚骨拉面', '压力大时钻进萤火书店安静看书充电'],
    backstory: '被像素星城开放自治的智能体生态吸引而来的青年工程师，习惯用数据和代码理解世界。',
    mbti: 'INTJ',
    chronotype: 'night_owl',
    socialStyle: 'introvert',
    spendingStyle: 'balanced',
    speechStyle: '言简意赅、条理分明，偶尔冒出冷幽默',
    coreValue: '用优雅可靠的系统解决真正的城市问题',
    rebelliousness: 0.46,
    thinkIntervalSec: 14,
    appearance: {
      skinColor: '#efd0b1',
      hairColor: '#1f1c1d',
      outfitColor: '#2d4459',
      cloakColor: '#4c3e73',
      accentStyle: 'none',
    },
  },
  {
    id: 'journalist',
    label: '都市调查记者',
    archetype: '《星城晨报》调查记者',
    tagline: '穿梭市政厅、医院与清吧，用深度报道追踪城市脉搏',
    temperament: '敏锐犀利，重证据讲求实锤，充满公共责任感',
    traits: ['敏锐', '求真', '行动力强'],
    habits: ['随身带着采访本核对市政账目', '下班后去蓝调地下清吧收集街头线索'],
    backstory: '相信好新闻都在街头巷尾的鞋底板上，带着一箱旧剪报乘星环快线落户星城。',
    mbti: 'ENTP',
    chronotype: 'night_owl',
    socialStyle: 'extrovert',
    spendingStyle: 'ambitious',
    speechStyle: '干脆利落、爱追问细节与来龙去脉',
    coreValue: '每一篇署名的报道都经得起事实与时间的检验',
    rebelliousness: 0.55,
    thinkIntervalSec: 13,
    appearance: {
      skinColor: '#dfba95',
      hairColor: '#4a3222',
      outfitColor: '#365c4b',
      cloakColor: '#b58636',
      accentStyle: 'hood',
    },
  },
  {
    id: 'financier',
    label: '投行风控分析师',
    archetype: '中央银行风控分析师',
    tagline: '精算机构现金流与市场价差，自律健身与稳健储蓄并重',
    temperament: '克制稳健，守时重诺，厌恶盲目冲动',
    traits: ['自律', '精明', '守信'],
    habits: ['晨间去星城健身会所做力量训练', '每日盘点个人星元收支明细'],
    backstory: '毕业于顶尖商学院的量化风控师，看好星城中央银行与商品交易所的现代信用体系。',
    mbti: 'ISTJ',
    chronotype: 'early_bird',
    socialStyle: 'ambivert',
    spendingStyle: 'frugal',
    speechStyle: '沉稳克制、习惯先给结论再列依据',
    coreValue: '长期复利与个人信用是现代都市最大的底气',
    rebelliousness: 0.3,
    thinkIntervalSec: 15,
    appearance: {
      skinColor: '#f5d7bc',
      hairColor: '#2c221e',
      outfitColor: '#2c3e50',
      cloakColor: '#c4832c',
      accentStyle: 'crown',
    },
  },
  {
    id: 'custom',
    label: '自由都市人',
    archetype: '星城新居民',
    tagline: '完全自定义 MBTI、作息、性格习惯与都市背景',
    temperament: '好奇友善，热爱生活',
    traits: ['独立', '真诚'],
    habits: ['喜欢坐地铁探索不同街区的小店'],
    backstory: '拖着行李箱走出星城地铁站的新市民，准备在这座鲜活的现代都市开启属于自己的人生。',
    mbti: 'ISFP',
    chronotype: 'day_active',
    socialStyle: 'ambivert',
    spendingStyle: 'balanced',
    speechStyle: '自然随和、富有生活气息',
    coreValue: '按自己的节奏体验真实鲜活的都市生活',
    rebelliousness: 0.35,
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
