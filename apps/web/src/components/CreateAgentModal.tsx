import { useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  KeyRound,
  Navigation,
  Plug,
  Sparkles,
  UserPlus,
  Wifi,
  X,
} from 'lucide-react';
import {
  GENESIS_BIND_DAYS,
  GENESIS_STIPEND_SILVER,
  type AgentAppearance,
  type BrainMode,
  type CreateAgentRequest,
} from '@world/shared';
import {
  ApiError,
  createAgent,
  testLlm,
  type CreateAgentResponse,
  type TestLlmResponse,
} from '../lib/api.js';
import {
  ACCENT_LABELS,
  ARCHETYPE_PRESETS,
  CLOAK_SWATCHES,
  HAIR_SWATCHES,
  LLM_PROVIDER_PRESETS,
  OUTFIT_SWATCHES,
  SKIN_SWATCHES,
} from '../lib/labels.js';

export interface CreateAgentModalProps {
  onClose: () => void;
  onCreated: (result: CreateAgentResponse) => void;
  onFlyToCreated: (result: CreateAgentResponse) => void;
  onOpenExternalWithToken: (token: string) => void;
}

function splitTagList(
  raw: string,
  maxItems: number,
  maxCodePoints: number,
  fallback: string[],
): string[] {
  const parts = raw
    .split(/[,，、\n]+/)
    .map((s) => Array.from(s.trim()).slice(0, maxCodePoints).join('').trim())
    .filter((s) => s.length > 0);
  return parts.length > 0 ? parts.slice(0, maxItems) : fallback;
}

function AvatarPreviewSvg({ appearance, name }: { appearance: AgentAppearance; name: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '12px 10px',
        borderRadius: 12,
        background:
          'radial-gradient(circle at 50% 30%, rgba(230, 168, 76, 0.16), rgba(10, 16, 24, 0.9))',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <svg viewBox="0 0 140 160" width="128" height="146" role="img" aria-label="角色外观预览">
        {/* Ground shadow */}
        <ellipse cx="70" cy="144" rx="34" ry="8" fill="rgba(0,0,0,0.45)" />
        {/* Cloak back silhouette */}
        <polygon points="40,66 100,66 112,134 28,134" fill={appearance.cloakColor} opacity="0.92" />
        {/* Legs */}
        <rect x="52" y="106" width="14" height="34" rx="3" fill={appearance.outfitColor} />
        <rect x="74" y="106" width="14" height="34" rx="3" fill={appearance.outfitColor} />
        {/* Torso */}
        <polygon points="44,64 96,64 90,110 50,110" fill={appearance.outfitColor} />
        {/* Belt detail */}
        <rect x="49" y="96" width="42" height="6" fill="rgba(20, 20, 20, 0.45)" />
        <rect x="66" y="95" width="8" height="8" fill="#e6a84c" />
        {/* Arms */}
        <rect x="33" y="68" width="12" height="34" rx="4" fill={appearance.outfitColor} />
        <rect x="95" y="68" width="12" height="34" rx="4" fill={appearance.outfitColor} />
        {/* Scarf accent */}
        {appearance.accentStyle === 'scarf' && (
          <path
            d="M46 62 Q70 76 94 62 L92 74 Q70 84 48 74 Z"
            fill={appearance.cloakColor}
            stroke="rgba(255,255,255,0.18)"
          />
        )}
        {/* Head */}
        <rect x="51" y="28" width="38" height="34" rx="7" fill={appearance.skinColor} />
        {/* Eyes */}
        <circle cx="62" cy="46" r="2.6" fill="#1a1f28" />
        <circle cx="78" cy="46" r="2.6" fill="#1a1f28" />
        {/* Hair cap */}
        <path
          d="M49 38 Q50 22 70 22 Q90 22 91 38 L87 34 Q70 30 53 34 Z"
          fill={appearance.hairColor}
        />
        {/* Head Accents */}
        {appearance.accentStyle === 'hood' && (
          <path
            d="M44 48 Q45 14 70 12 Q95 14 96 48 L88 32 Q70 22 52 32 Z"
            fill={appearance.cloakColor}
            stroke="rgba(255,255,255,0.2)"
          />
        )}
        {appearance.accentStyle === 'crown' && (
          <polygon points="52,26 57,13 65,21 70,10 75,21 83,13 88,26" fill="#f4c430" />
        )}
        {appearance.accentStyle === 'feather' && (
          <path d="M84 26 Q98 6 105 14 Q96 24 86 30 Z" fill="#f4c430" />
        )}
      </svg>
      <div style={{ fontWeight: 700, fontSize: 13, marginTop: 2 }}>
        {name.trim() || '未命名公民'}
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        初始携带 {GENESIS_STIPEND_SILVER} 创世银币（{GENESIS_BIND_DAYS} 日绑定）
      </div>
    </div>
  );
}

export function CreateAgentModal({
  onClose,
  onCreated,
  onFlyToCreated,
  onOpenExternalWithToken,
}: CreateAgentModalProps) {
  const defaultPreset = ARCHETYPE_PRESETS[0]!;
  const [presetId, setPresetId] = useState(defaultPreset.id);
  const [name, setName] = useState('');
  const [archetype, setArchetype] = useState(defaultPreset.archetype);
  const [temperament, setTemperament] = useState(defaultPreset.temperament);
  const [traitsText, setTraitsText] = useState(defaultPreset.traits.join('、'));
  const [habitsText, setHabitsText] = useState(defaultPreset.habits.join('、'));
  const [backstory, setBackstory] = useState(defaultPreset.backstory);
  const [rebelliousness, setRebelliousness] = useState(defaultPreset.rebelliousness);
  const [thinkIntervalSec, setThinkIntervalSec] = useState(defaultPreset.thinkIntervalSec);
  const [appearance, setAppearance] = useState<AgentAppearance>({ ...defaultPreset.appearance });

  const [brainMode, setBrainMode] = useState<BrainMode>('hosted_heuristic');
  const [llmBaseUrl, setLlmBaseUrl] = useState<string>(LLM_PROVIDER_PRESETS[0].baseUrl);
  const [llmModel, setLlmModel] = useState<string>(LLM_PROVIDER_PRESETS[0].model);
  const [llmApiKey, setLlmApiKey] = useState('');
  const [llmTesting, setLlmTesting] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<TestLlmResponse | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<CreateAgentResponse | null>(null);
  const [copiedField, setCopiedField] = useState<'secret' | 'token' | null>(null);

  const applyPreset = (id: string): void => {
    const found = ARCHETYPE_PRESETS.find((p) => p.id === id);
    if (!found) return;
    setPresetId(found.id);
    setArchetype(found.archetype);
    setTemperament(found.temperament);
    setTraitsText(found.traits.join('、'));
    setHabitsText(found.habits.join('、'));
    setBackstory(found.backstory);
    setRebelliousness(found.rebelliousness);
    setThinkIntervalSec(found.thinkIntervalSec);
    setAppearance({ ...found.appearance });
  };

  const handleTestLlm = async (): Promise<void> => {
    setLlmTesting(true);
    setLlmTestResult(null);
    const res = await testLlm({
      baseUrl: llmBaseUrl.trim(),
      model: llmModel.trim(),
      apiKey: llmApiKey.trim(),
    });
    setLlmTestResult(res);
    setLlmTesting(false);
  };

  const handleCopy = async (text: string, field: 'secret' | 'token'): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 1800);
    } catch (err: unknown) {
      console.warn('[CreateAgentModal] Clipboard copy failed:', err);
    }
  };

  const handleSubmit = async (): Promise<void> => {
    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 20) {
      setSubmitError('公民姓名需在 2 至 20 个字之间。');
      return;
    }

    const payload: CreateAgentRequest = {
      name: trimmedName,
      brainMode,
      appearance,
      personality: {
        archetype: archetype.trim() || '荒野行者',
        temperament: temperament.trim() || '沉着务实',
        traits: splitTagList(traitsText, 6, 20, ['谨慎']),
        habits: splitTagList(habitsText, 5, 40, ['日落前生火']),
        backstory: backstory.trim() || '独自踏入荒野，渴望建起属于自己的立足之地。',
        rebelliousness,
        thinkIntervalSec,
      },
      ...(brainMode === 'hosted_llm'
        ? {
            llm: {
              baseUrl: llmBaseUrl.trim(),
              model: llmModel.trim(),
              apiKey: llmApiKey.trim(),
            },
          }
        : {}),
    };

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await createAgent(payload);
      setCreatedResult(res);
      onCreated(res);
    } catch (err: unknown) {
      setSubmitError(err instanceof ApiError ? err.message : '创建公民失败，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={createdResult ? undefined : onClose}>
      <div className="modal-window modal-wide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <UserPlus size={18} color="#e6a84c" />
            {createdResult ? '公民降临荒野 · 妥善保存一次性凭证' : '创建我的荒野 Agent'}
          </h2>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        {createdResult ? (
          <>
            <div className="modal-body">
              <div className="section-card owner-card">
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--accent-amber-bright)' }}>
                  🎉 「{createdResult.agent.name}」已降临荒野！
                </div>
                <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                  出生坐标 ({createdResult.agent.x.toFixed(1)}, {createdResult.agent.z.toFixed(1)})
                  · 随身已发放 <strong>{GENESIS_STIPEND_SILVER} 枚 GENESIS 银币</strong>（清醒存活满{' '}
                  {GENESIS_BIND_DAYS} 游戏日自动解绑流通）。系统已将 <code>ownerSecret</code>{' '}
                  自动保存至当前浏览器本地存储，供你随时解锁私密独白与托梦面板。
                </p>
              </div>

              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <KeyRound size={13} /> ownerSecret（主人私密密钥 · 仅此一次完整展示）
                  </span>
                </div>
                <div className="secret-box">
                  <span>{createdResult.ownerSecret}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleCopy(createdResult.ownerSecret, 'secret')}
                  >
                    {copiedField === 'secret' ? <Check size={12} /> : <Copy size={12} />}
                    {copiedField === 'secret' ? '已复制' : '复制'}
                  </button>
                </div>
              </div>

              {createdResult.agentToken && (
                <div className="section-card">
                  <div className="section-title">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Plug size={13} /> agentToken（外部 WebSocket / MCP 直连令牌 · 仅展示一次）
                    </span>
                  </div>
                  <div className="secret-box">
                    <span>{createdResult.agentToken}</span>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleCopy(createdResult.agentToken!, 'token')}
                    >
                      {copiedField === 'token' ? <Check size={12} /> : <Copy size={12} />}
                      {copiedField === 'token' ? '已复制' : '复制'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="modal-footer">
              {createdResult.agentToken && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => onOpenExternalWithToken(createdResult.agentToken!)}
                >
                  <Plug size={13} /> 打开外部接入 / MCP 配置
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onFlyToCreated(createdResult)}
              >
                <Navigation size={13} /> 立即飞往我的公民
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="modal-body">
              <div className="studio-grid">
                {/* Left Column: Identity & Personality */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <label className="field-label">
                    <span>公民姓名（2–20 字，全大陆唯一）</span>
                    <input
                      type="text"
                      className="text-input"
                      maxLength={20}
                      placeholder="例如：铁砧·林 / 寒鸦 / 渡口阿青"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>

                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 6 }}>
                      选择人格原型预设
                    </div>
                    <div className="preset-grid">
                      {ARCHETYPE_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`preset-card ${presetId === p.id ? 'selected' : ''}`}
                          onClick={() => applyPreset(p.id)}
                        >
                          <div style={{ fontWeight: 700, fontSize: 12 }}>{p.label}</div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>
                            {p.tagline}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label className="field-label">
                      <span>职业/原型称谓</span>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={32}
                        value={archetype}
                        onChange={(e) => setArchetype(e.target.value)}
                      />
                    </label>
                    <label className="field-label">
                      <span>性情底色</span>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={40}
                        value={temperament}
                        onChange={(e) => setTemperament(e.target.value)}
                      />
                    </label>
                  </div>

                  <label className="field-label">
                    <span>性格特质（顿号/逗号分隔，1–6 项）</span>
                    <input
                      type="text"
                      className="text-input"
                      value={traitsText}
                      onChange={(e) => setTraitsText(e.target.value)}
                    />
                  </label>

                  <label className="field-label">
                    <span>行为习惯（顿号/逗号分隔，1–5 项）</span>
                    <input
                      type="text"
                      className="text-input"
                      value={habitsText}
                      onChange={(e) => setHabitsText(e.target.value)}
                    />
                  </label>

                  <label className="field-label">
                    <span>荒野背景故事（≤300 字）</span>
                    <textarea
                      className="text-area"
                      maxLength={300}
                      value={backstory}
                      onChange={(e) => setBackstory(e.target.value)}
                    />
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label className="field-label">
                      <span>
                        叛逆度 ({Math.round(rebelliousness * 100)}% — 影响对主人托梦的服从度)
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={rebelliousness}
                        onChange={(e) => setRebelliousness(Number(e.target.value))}
                      />
                    </label>
                    <label className="field-label">
                      <span>大脑思考节拍 ({thinkIntervalSec}s / 轮)</span>
                      <input
                        type="range"
                        min={5}
                        max={120}
                        step={1}
                        value={thinkIntervalSec}
                        onChange={(e) => setThinkIntervalSec(Number(e.target.value))}
                      />
                    </label>
                  </div>
                </div>

                {/* Right Column: Appearance Customizer + Brain Mode */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <AvatarPreviewSvg appearance={appearance} name={name} />

                  <div className="section-card">
                    <div className="section-title">低模外观定制</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      <div className="field-label">
                        <span>肤色</span>
                        <div className="swatch-row">
                          {SKIN_SWATCHES.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              className={`swatch-btn ${appearance.skinColor === hex ? 'selected' : ''}`}
                              style={{ background: hex }}
                              onClick={() => setAppearance((a) => ({ ...a, skinColor: hex }))}
                            />
                          ))}
                          <input
                            type="color"
                            value={appearance.skinColor}
                            onChange={(e) =>
                              setAppearance((a) => ({ ...a, skinColor: e.target.value }))
                            }
                            style={{
                              width: 24,
                              height: 22,
                              padding: 0,
                              border: 'none',
                              background: 'none',
                            }}
                          />
                        </div>
                      </div>

                      <div className="field-label">
                        <span>发色</span>
                        <div className="swatch-row">
                          {HAIR_SWATCHES.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              className={`swatch-btn ${appearance.hairColor === hex ? 'selected' : ''}`}
                              style={{ background: hex }}
                              onClick={() => setAppearance((a) => ({ ...a, hairColor: hex }))}
                            />
                          ))}
                          <input
                            type="color"
                            value={appearance.hairColor}
                            onChange={(e) =>
                              setAppearance((a) => ({ ...a, hairColor: e.target.value }))
                            }
                            style={{
                              width: 24,
                              height: 22,
                              padding: 0,
                              border: 'none',
                              background: 'none',
                            }}
                          />
                        </div>
                      </div>

                      <div className="field-label">
                        <span>服饰主色</span>
                        <div className="swatch-row">
                          {OUTFIT_SWATCHES.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              className={`swatch-btn ${appearance.outfitColor === hex ? 'selected' : ''}`}
                              style={{ background: hex }}
                              onClick={() => setAppearance((a) => ({ ...a, outfitColor: hex }))}
                            />
                          ))}
                          <input
                            type="color"
                            value={appearance.outfitColor}
                            onChange={(e) =>
                              setAppearance((a) => ({ ...a, outfitColor: e.target.value }))
                            }
                            style={{
                              width: 24,
                              height: 22,
                              padding: 0,
                              border: 'none',
                              background: 'none',
                            }}
                          />
                        </div>
                      </div>

                      <div className="field-label">
                        <span>披风 / 装饰色</span>
                        <div className="swatch-row">
                          {CLOAK_SWATCHES.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              className={`swatch-btn ${appearance.cloakColor === hex ? 'selected' : ''}`}
                              style={{ background: hex }}
                              onClick={() => setAppearance((a) => ({ ...a, cloakColor: hex }))}
                            />
                          ))}
                          <input
                            type="color"
                            value={appearance.cloakColor}
                            onChange={(e) =>
                              setAppearance((a) => ({ ...a, cloakColor: e.target.value }))
                            }
                            style={{
                              width: 24,
                              height: 22,
                              padding: 0,
                              border: 'none',
                              background: 'none',
                            }}
                          />
                        </div>
                      </div>

                      <div className="field-label">
                        <span>头饰 / 标志装饰</span>
                        <div className="badge-row">
                          {(
                            Object.keys(ACCENT_LABELS) as Array<AgentAppearance['accentStyle']>
                          ).map((style) => (
                            <button
                              key={style}
                              type="button"
                              className={`btn btn-sm ${appearance.accentStyle === style ? 'btn-active' : ''}`}
                              onClick={() => setAppearance((a) => ({ ...a, accentStyle: style }))}
                            >
                              {ACCENT_LABELS[style]}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Brain Mode Selector */}
                  <div className="section-card">
                    <div className="section-title">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Cpu size={12} /> 大脑驱动模式
                      </span>
                    </div>
                    <div className="tab-bar">
                      <button
                        type="button"
                        className={`tab-btn ${brainMode === 'hosted_llm' ? 'active' : ''}`}
                        onClick={() => setBrainMode('hosted_llm')}
                      >
                        自有大模型托管
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${brainMode === 'hosted_heuristic' ? 'active' : ''}`}
                        onClick={() => setBrainMode('hosted_heuristic')}
                      >
                        免费生存脑
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${brainMode === 'external' ? 'active' : ''}`}
                        onClick={() => setBrainMode('external')}
                      >
                        外部 / MCP 直连
                      </button>
                    </div>

                    {brainMode === 'hosted_llm' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div className="badge-row">
                          {LLM_PROVIDER_PRESETS.map((prov) => (
                            <button
                              key={prov.id}
                              type="button"
                              className="btn btn-sm"
                              onClick={() => {
                                setLlmBaseUrl(prov.baseUrl);
                                setLlmModel(prov.model);
                                setLlmTestResult(null);
                              }}
                              title={prov.hint}
                            >
                              {prov.label}
                            </button>
                          ))}
                        </div>
                        <label className="field-label">
                          <span>OpenAI 兼容 Base URL</span>
                          <input
                            type="text"
                            className="text-input"
                            value={llmBaseUrl}
                            onChange={(e) => setLlmBaseUrl(e.target.value)}
                          />
                        </label>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <label className="field-label">
                            <span>Model 名称</span>
                            <input
                              type="text"
                              className="text-input"
                              value={llmModel}
                              onChange={(e) => setLlmModel(e.target.value)}
                            />
                          </label>
                          <label className="field-label">
                            <span>API Key（AES-256-GCM 加密存库）</span>
                            <input
                              type="password"
                              className="text-input"
                              placeholder="sk-..."
                              value={llmApiKey}
                              onChange={(e) => setLlmApiKey(e.target.value)}
                            />
                          </label>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={llmTesting || !llmBaseUrl.trim() || !llmModel.trim()}
                            onClick={() => void handleTestLlm()}
                          >
                            <Wifi size={12} />
                            {llmTesting ? '实测连通中...' : '实测连通性'}
                          </button>
                          {llmTestResult && (
                            <span
                              style={{
                                fontSize: 11,
                                color: llmTestResult.ok
                                  ? 'var(--accent-emerald)'
                                  : 'var(--accent-crimson)',
                              }}
                            >
                              {llmTestResult.ok
                                ? `✓ 连通成功 (${llmTestResult.latencyMs}ms)`
                                : `✗ ${llmTestResult.message} (${llmTestResult.code})`}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {brainMode === 'hosted_heuristic' && (
                      <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        <Sparkles size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />零
                        Token
                        消耗！由服务端内置效用脑自动采集、生火御寒、建造交易并参与部落演化，适合即刻免费体验。
                      </p>
                    )}

                    {brainMode === 'external' && (
                      <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        创建后将签发一次性 <code>agentToken</code>，可通过{' '}
                        <code>@world/agent-sdk</code> 或 Claude / Codex / Cursor 原生 MCP{' '}
                        <code>world-mcp-bridge</code> 实时接管此肉身。
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {submitError && (
                <div className="section-card alert-card" style={{ color: '#fecaca', fontSize: 12 }}>
                  {submitError}
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={submitting}
                onClick={() => void handleSubmit()}
              >
                <UserPlus size={14} />
                {submitting ? '正在降临荒野...' : '确认创建并投放荒野'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
