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
import { AgentPreview3D } from './AgentPreview3D.js';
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
  const [mbti, setMbti] = useState(defaultPreset.mbti);
  const [chronotype, setChronotype] = useState<'early_bird' | 'day_active' | 'night_owl'>(
    defaultPreset.chronotype,
  );
  const [socialStyle, setSocialStyle] = useState<'introvert' | 'ambivert' | 'extrovert'>(
    defaultPreset.socialStyle,
  );
  const [spendingStyle, setSpendingStyle] = useState<
    'frugal' | 'balanced' | 'hedonist' | 'ambitious'
  >(defaultPreset.spendingStyle);
  const [speechStyle, setSpeechStyle] = useState(defaultPreset.speechStyle);
  const [coreValue, setCoreValue] = useState(defaultPreset.coreValue);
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
    setMbti(found.mbti);
    setChronotype(found.chronotype);
    setSocialStyle(found.socialStyle);
    setSpendingStyle(found.spendingStyle);
    setSpeechStyle(found.speechStyle);
    setCoreValue(found.coreValue);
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
        archetype: archetype.trim() || '星城新居民',
        temperament: temperament.trim() || '沉着务实',
        traits: splitTagList(traitsText, 6, 20, ['谨慎']),
        habits: splitTagList(habitsText, 5, 40, ['喜欢在街角咖啡馆社交']),
        backstory: backstory.trim() || '搬入像素星城的新居民，准备在这座现代都市开启全新生活。',
        rebelliousness,
        thinkIntervalSec,
        mbti: mbti.trim() || 'ENFP',
        chronotype,
        socialStyle,
        spendingStyle,
        speechStyle: speechStyle.trim() || '自然真实、富有都市生活气息',
        coreValue: coreValue.trim() || '靠专业与热爱在星城活出自己',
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
            {createdResult ? '居民已入住像素星城 · 妥善保存一次性凭证' : '创建我的星城居民'}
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
                  🎉 「{createdResult.agent.name}」已入住像素星城！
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
                    <span>居民姓名（2–20 字，全城唯一）</span>
                    <input
                      type="text"
                      className="text-input"
                      maxLength={20}
                      placeholder="例如：沈知夏 / 顾言澈 / 林疏影"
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

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 6 }}>
                    <label className="field-label">
                      <span>MBTI</span>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={8}
                        value={mbti}
                        onChange={(e) => setMbti(e.target.value.toUpperCase())}
                      />
                    </label>
                    <label className="field-label">
                      <span>作息节律</span>
                      <select
                        className="select-input"
                        value={chronotype}
                        onChange={(e) =>
                          setChronotype(e.target.value as 'early_bird' | 'day_active' | 'night_owl')
                        }
                      >
                        <option value="early_bird">早起鸟</option>
                        <option value="day_active">白昼派</option>
                        <option value="night_owl">夜猫子</option>
                      </select>
                    </label>
                    <label className="field-label">
                      <span>社交电量</span>
                      <select
                        className="select-input"
                        value={socialStyle}
                        onChange={(e) =>
                          setSocialStyle(e.target.value as 'introvert' | 'ambivert' | 'extrovert')
                        }
                      >
                        <option value="introvert">内向充电</option>
                        <option value="ambivert">双向自如</option>
                        <option value="extrovert">外向热忱</option>
                      </select>
                    </label>
                    <label className="field-label">
                      <span>消费观</span>
                      <select
                        className="select-input"
                        value={spendingStyle}
                        onChange={(e) =>
                          setSpendingStyle(
                            e.target.value as 'frugal' | 'balanced' | 'hedonist' | 'ambitious',
                          )
                        }
                      >
                        <option value="frugal">节俭储蓄</option>
                        <option value="balanced">理性均衡</option>
                        <option value="hedonist">品质享乐</option>
                        <option value="ambitious">进取事业</option>
                      </select>
                    </label>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <label className="field-label">
                      <span>专属说话口吻</span>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={60}
                        value={speechStyle}
                        onChange={(e) => setSpeechStyle(e.target.value)}
                      />
                    </label>
                    <label className="field-label">
                      <span>人生信条</span>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={60}
                        value={coreValue}
                        onChange={(e) => setCoreValue(e.target.value)}
                      />
                    </label>
                  </div>

                  <label className="field-label">
                    <span>都市背景故事（≤300 字）</span>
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

                {/* Right Column: Live 3D Turntable + Appearance Customizer + Brain Mode */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <AgentPreview3D appearance={appearance} name={name} />

                  <div className="section-card">
                    <div className="section-title">像素形象定制</div>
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
                {submitting ? '正在办理入住...' : '确认入住像素星城'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
