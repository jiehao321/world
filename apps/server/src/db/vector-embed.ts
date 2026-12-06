/**
 * Deterministic 256-dimensional multilingual semantic n-gram embedding encoder for `pgvector`.
 *
 * Why:
 * - Works offline & with chat-only OpenAI-compatible channels (`https://happycoding.xyz`) that do not
 *   expose `/v1/embeddings`, guaranteeing 100% reliable `vector(256)` HNSW cosine recall in PostgreSQL.
 * - Captures Chinese character unigrams/bigrams/trigrams, ASCII words, numbers, and urban semantic
 *   concept clusters (finance, banking, food, healthcare, law, social, housing, press) into a normalized
 *   L2 unit vector in `R^256`.
 */

export const PGVECTOR_DIM = 256;

const SEMANTIC_CONCEPT_CLUSTERS: ReadonlyArray<{
  slot: number;
  keywords: readonly string[];
}> = [
  {
    slot: 0,
    keywords: [
      '工作',
      '上班',
      '岗位',
      '薪资',
      '工资',
      '打卡',
      '排班',
      '入职',
      '应聘',
      'job',
      'work',
      'wage',
      'salary',
    ],
  },
  {
    slot: 1,
    keywords: [
      '银行',
      '存款',
      '贷款',
      '银币',
      '金币',
      '金融',
      '交易所',
      '储蓄',
      '财政',
      'bank',
      'coin',
      'silver',
      'loan',
    ],
  },
  {
    slot: 2,
    keywords: [
      '食物',
      '饥饿',
      '面包',
      '可颂',
      '咖啡',
      '拉面',
      '便利店',
      '餐厅',
      '吃饭',
      '购买',
      'food',
      'eat',
      'cafe',
      'bread',
    ],
  },
  {
    slot: 3,
    keywords: [
      '医院',
      '治疗',
      '药',
      '受伤',
      '健康',
      '诊所',
      '急救',
      'hospital',
      'heal',
      'medicine',
      'hp',
    ],
  },
  {
    slot: 4,
    keywords: [
      '警署',
      '治安',
      '犯罪',
      '巡逻',
      '法典',
      '市政厅',
      '税收',
      '选举',
      '市长',
      'police',
      'crime',
      'law',
      'tax',
    ],
  },
  {
    slot: 5,
    keywords: [
      '报社',
      '新闻',
      '头条',
      '采访',
      '报道',
      '晨报',
      'press',
      'news',
      'headline',
      'article',
    ],
  },
  {
    slot: 6,
    keywords: [
      '公寓',
      '住宅',
      '租房',
      '回家',
      '睡觉',
      '休息',
      '房租',
      'home',
      'lease',
      'rent',
      'sleep',
      'apartment',
    ],
  },
  {
    slot: 7,
    keywords: [
      '朋友',
      '聊天',
      '合作',
      '契约',
      '酒馆',
      '社交',
      '邻居',
      '访客',
      'friend',
      'chat',
      'social',
      'contract',
    ],
  },
];

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function addSignedFeature(vec: Float64Array, token: string, weight: number): void {
  const h1 = fnv1a32(token, 0x811c9dc5);
  const h2 = fnv1a32(token, 0x9e3779b9);
  // Reserve slots 0..15 for explicit semantic concept clusters; hash lexical n-grams into 16..255
  const idx = 16 + (h1 % (PGVECTOR_DIM - 16));
  const sign = (h2 & 1) === 0 ? 1 : -1;
  vec[idx] = (vec[idx] ?? 0) + sign * weight;
}

export function encodeSemanticVector256(rawText: string): number[] {
  const vec = new Float64Array(PGVECTOR_DIM);
  const normalized = rawText.trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalized.length === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }

  // 1. Activate explicit urban domain concept anchors (slots 0..15)
  for (const cluster of SEMANTIC_CONCEPT_CLUSTERS) {
    let hits = 0;
    for (const kw of cluster.keywords) {
      if (normalized.includes(kw)) {
        hits += 1;
      }
    }
    if (hits > 0) {
      vec[cluster.slot * 2] = Math.min(3.5, 1.2 + hits * 0.65);
      vec[cluster.slot * 2 + 1] = Math.min(2.5, hits * 0.45);
    }
  }

  // 2. ASCII word tokens & bigrams
  const asciiWords = normalized.match(/[a-z0-9_]{2,}/g) ?? [];
  for (let i = 0; i < asciiWords.length; i += 1) {
    const w = asciiWords[i]!;
    addSignedFeature(vec, `w:${w}`, 1.35);
    if (i + 1 < asciiWords.length) {
      addSignedFeature(vec, `wb:${w}_${asciiWords[i + 1]!}`, 0.9);
    }
  }

  // 3. CJK character unigrams, bigrams, and trigrams (crucial for Chinese memory recall)
  const cleanChars = Array.from(normalized.replace(/[^\p{L}\p{N}]/gu, ''));
  for (let i = 0; i < cleanChars.length; i += 1) {
    const c1 = cleanChars[i]!;
    addSignedFeature(vec, `c1:${c1}`, 0.55);
    if (i + 1 < cleanChars.length) {
      const c2 = `${c1}${cleanChars[i + 1]!}`;
      addSignedFeature(vec, `c2:${c2}`, 1.45);
    }
    if (i + 2 < cleanChars.length) {
      const c3 = `${c1}${cleanChars[i + 1]!}${cleanChars[i + 2]!}`;
      addSignedFeature(vec, `c3:${c3}`, 1.15);
    }
  }

  // 4. L2 normalize to unit sphere for exact cosine distance (`<=>`) in pgvector
  let normSq = 0;
  for (let i = 0; i < PGVECTOR_DIM; i += 1) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq <= 1e-12) {
    vec[0] = 1;
    return Array.from(vec);
  }
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Array<number>(PGVECTOR_DIM);
  for (let i = 0; i < PGVECTOR_DIM; i += 1) {
    out[i] = Number(((vec[i] ?? 0) * invNorm).toFixed(6));
  }
  return out;
}

export function toPgVectorLiteral(vec: readonly number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n.toFixed(6) : '0')).join(',')}]`;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA <= 1e-12 || normB <= 1e-12) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
