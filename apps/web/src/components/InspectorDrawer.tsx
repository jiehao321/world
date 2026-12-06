import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Backpack,
  Brain,
  Briefcase,
  Building2,
  Coins,
  Crosshair,
  DoorOpen,
  Flame,
  Home,
  KeyRound,
  Lock,
  MapPin,
  Moon,
  ScrollText,
  Send,
  Shield,
  Sparkles,
  Store,
  Sun,
  Swords,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  BOUNDARY_RADIUS,
  GENESIS_MINT_MARK,
  ITEM_META,
  SKILL_IDS,
  SKILL_TOTAL_LEVEL_CAP,
  WANTED_REPUTATION_THRESHOLD,
  getBlueprint,
  getCityBuildingById,
  getTotalSkillLevels,
  getXpToNextLevel,
  parseDynamicStructureId,
  synthesizeLiveStructureBuildingSpec,
  type InventorySlot,
  type OwnerAgentDetail,
} from '@world/shared';
import { ApiError, deleteAgent, getAgentDetail, sendWhisper, toggleSleep } from '../lib/api.js';
import { getAgentPortraitUrl } from '../engine/PixelAssetStore.js';
import {
  BRAIN_MODE_LABELS,
  CONTRACT_KIND_LABELS,
  CONTRACT_STATUS_LABELS,
  MEMORY_KIND_LABELS,
  QUALITY_LABELS,
  SKILL_LABELS,
  STATUS_LABELS,
  TRIBE_ROLE_LABELS,
} from '../lib/labels.js';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';

export interface InspectorDrawerProps {
  worldState: WorldState;
  selectedEntity: SelectedEntity | null;
  followAgentId: string | null;
  ownerSecrets: Record<string, string>;
  onClose: () => void;
  onFlyTo: (x: number, z: number) => void;
  onToggleFollowAgent: (agentId: string) => void;
  onUnlockOwnerSecret: (agentId: string, ownerSecret: string, detail: OwnerAgentDetail) => void;
  onOwnerDetailPolled: (detail: OwnerAgentDetail) => void;
  onAgentDeleted: (agentId: string) => void;
  onOpenMarkets: () => void;
  onEnterBuilding?: (buildingId: string, linkedStructureId?: string | null) => void;
  onToast: (message: string) => void;
}

type OwnerTab = 'thoughts' | 'wallet' | 'skills' | 'memories';

function itemLabel(itemId: keyof typeof ITEM_META): string {
  return ITEM_META[itemId]?.name ?? itemId;
}

function qualityColor(quality?: string): string {
  if (quality === 'masterwork') return '#f4c430';
  if (quality === 'fine') return '#60a5fa';
  if (quality === 'crude') return '#94a3b8';
  return '#e2e8f0';
}

export function InspectorDrawer({
  worldState,
  selectedEntity,
  followAgentId,
  ownerSecrets,
  onClose,
  onFlyTo,
  onToggleFollowAgent,
  onUnlockOwnerSecret,
  onOwnerDetailPolled,
  onAgentDeleted,
  onOpenMarkets,
  onEnterBuilding,
  onToast,
}: InspectorDrawerProps) {
  const [ownerTab, setOwnerTab] = useState<OwnerTab>('thoughts');
  const [secretInput, setSecretInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockLoading, setUnlockLoading] = useState(false);

  const [whisperText, setWhisperText] = useState('');
  const [whisperSending, setWhisperSending] = useState(false);
  const [sleepBusy, setSleepBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const selectedAgentId = selectedEntity?.kind === 'agent' ? selectedEntity.id : null;
  const savedSecret = selectedAgentId ? (ownerSecrets[selectedAgentId] ?? null) : null;

  // Reset inline states when switching target
  useEffect(() => {
    setUnlockError(null);
    setSecretInput('');
    setConfirmDelete(false);
    setWhisperText('');
  }, [selectedEntity?.kind, selectedEntity?.id]);

  // Poll GET /api/v1/agents/:id with X-Owner-Secret while viewing an unlocked agent
  useEffect(() => {
    if (!selectedAgentId || !savedSecret) return;
    let cancelled = false;
    let timer: number | null = null;

    const stopPolling = (): void => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const pollOnce = async (): Promise<void> => {
      try {
        const res = await getAgentDetail(selectedAgentId, savedSecret);
        if (!cancelled && res.access === 'owner') {
          setUnlockError(null);
          onOwnerDetailPolled(res.agent);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          if (err instanceof ApiError && err.status === 403) {
            stopPolling();
            setUnlockError('本地保存的 ownerSecret 已失效，请重新输入有效密钥。');
          } else {
            console.warn('[InspectorDrawer] Owner poll failed:', err);
          }
        }
      }
    };

    void pollOnce();
    timer = window.setInterval(() => {
      void pollOnce();
    }, 4000);

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [selectedAgentId, savedSecret, onOwnerDetailPolled]);

  const ownerDetail: OwnerAgentDetail | null = useMemo(() => {
    if (!selectedAgentId) return null;
    return worldState.ownerDetails.get(selectedAgentId) ?? null;
  }, [selectedAgentId, worldState.ownerDetails]);

  if (!selectedEntity || selectedEntity.kind === 'building') return null;

  // --- AGENT INSPECTOR ---
  if (selectedEntity.kind === 'agent') {
    const agent = worldState.agents.get(selectedEntity.id);
    if (!agent) return null;

    const tribe = agent.tribeId ? worldState.tribes.get(agent.tribeId) : undefined;
    const wanted = agent.reputation <= WANTED_REPUTATION_THRESHOLD;
    const isFollowing = followAgentId === agent.id;

    const handleUnlock = async (): Promise<void> => {
      const secret = secretInput.trim();
      if (secret.length < 8) {
        setUnlockError('请输入有效的 ownerSecret 密钥');
        return;
      }
      setUnlockLoading(true);
      setUnlockError(null);
      try {
        const res = await getAgentDetail(agent.id, secret);
        if (res.access === 'owner') {
          onUnlockOwnerSecret(agent.id, secret, res.agent);
          setSecretInput('');
          onToast(`已解锁「${agent.name}」的主人私密面板`);
        } else {
          setUnlockError('未能获取主人权限，请核对密钥');
        }
      } catch (err: unknown) {
        setUnlockError(err instanceof ApiError ? err.message : 'ownerSecret 校验失败');
      } finally {
        setUnlockLoading(false);
      }
    };

    const handleSendWhisper = async (): Promise<void> => {
      if (!savedSecret || whisperText.trim().length === 0) return;
      setWhisperSending(true);
      try {
        const res = await sendWhisper(agent.id, savedSecret, whisperText.trim());
        if (res.ok) {
          setWhisperText('');
          onToast(`心声已送入「${agent.name}」的潜意识`);
          const fresh = await getAgentDetail(agent.id, savedSecret);
          if (fresh.access === 'owner') onOwnerDetailPolled(fresh.agent);
        } else {
          onToast(res.message);
        }
      } catch (err: unknown) {
        onToast(err instanceof ApiError ? err.message : '发送托梦失败');
      } finally {
        setWhisperSending(false);
      }
    };

    const handleToggleSleep = async (): Promise<void> => {
      if (!savedSecret) return;
      const nextSleep = agent.status === 'awake';
      setSleepBusy(true);
      try {
        const res = await toggleSleep(agent.id, savedSecret, nextSleep);
        onToast(res.message || (nextSleep ? '已下达归巢沉睡指令' : '已唤醒公民'));
        const fresh = await getAgentDetail(agent.id, savedSecret);
        if (fresh.access === 'owner') onOwnerDetailPolled(fresh.agent);
      } catch (err: unknown) {
        onToast(err instanceof ApiError ? err.message : '切换休眠状态失败');
      } finally {
        setSleepBusy(false);
      }
    };

    const handleDeleteAgent = async (): Promise<void> => {
      if (!savedSecret) return;
      setDeleteBusy(true);
      try {
        const res = await deleteAgent(agent.id, savedSecret);
        if (res.ok) {
          onAgentDeleted(agent.id);
          onToast(`公民「${agent.name}」已退休注销`);
        } else {
          onToast(res.message);
        }
      } catch (err: unknown) {
        onToast(err instanceof ApiError ? err.message : '注销角色失败');
      } finally {
        setDeleteBusy(false);
        setConfirmDelete(false);
      }
    };

    const currencySlots: InventorySlot[] = [];
    const regularSlots: InventorySlot[] = [];
    if (ownerDetail) {
      for (const slot of ownerDetail.inventory) {
        if (ITEM_META[slot.item]?.isCurrency) {
          currencySlots.push(slot);
        } else {
          regularSlots.push(slot);
        }
      }
    }

    const totalSkillLevels = ownerDetail ? getTotalSkillLevels(ownerDetail.skills) : 8;

    return (
      <aside className="inspector-drawer glass-panel">
        <div className="drawer-header">
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0 }}>
            <div
              className="inspector-portrait-frame"
              style={{
                borderColor: wanted ? '#f87171' : (tribe?.color ?? 'rgba(250, 204, 21, 0.65)'),
              }}
            >
              <img
                src={getAgentPortraitUrl(agent.name, agent.id)}
                alt={agent.name}
                className="inspector-portrait-img"
              />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span>{agent.name}</span>
                {savedSecret && <KeyRound size={13} color="#e6a84c" />}
              </div>
              <div className="badge-row" style={{ marginTop: 4 }}>
                <span className="badge badge-amber">{BRAIN_MODE_LABELS[agent.brainMode]}</span>
                <span
                  className={`badge ${
                    agent.status === 'awake'
                      ? 'badge-emerald'
                      : agent.status === 'soul'
                        ? 'badge-cyan'
                        : 'badge-muted'
                  }`}
                >
                  {STATUS_LABELS[agent.status]}
                </span>
                {tribe && (
                  <span className="badge" style={{ borderColor: tribe.color }}>
                    <span className="legend-dot" style={{ background: tribe.color }} />
                    {tribe.name}
                    {agent.tribeRole ? ` · ${TRIBE_ROLE_LABELS[agent.tribeRole]}` : ''}
                  </span>
                )}
                {wanted && <span className="badge badge-crimson">通缉犯</span>}
                {agent.aggressor && <span className="badge badge-crimson">先手袭人</span>}
              </div>
            </div>
          </div>

          <button type="button" className="btn btn-sm btn-icon" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </div>

        <div className="drawer-body">
          {/* Quick Camera Actions */}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${isFollowing ? 'btn-active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => onToggleFollowAgent(agent.id)}
            >
              <Crosshair size={12} />
              {isFollowing ? '取消跟随视角' : '跟随视角'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              onClick={() => onFlyTo(agent.x, agent.z)}
            >
              <MapPin size={12} />
              定位 ({agent.x.toFixed(1)}, {agent.z.toFixed(1)})
            </button>
          </div>

          {/* Public Profile */}
          <div className="section-card">
            <div className="section-title">
              <span>公开状态</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                声誉 {agent.reputation >= 0 ? `+${agent.reputation}` : agent.reputation}
              </span>
            </div>

            <div className="stat-bar-row">
              <div className="stat-bar-label">
                <span>生命值 HP</span>
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {Math.round(agent.hp)} / {agent.maxHp}
                </span>
              </div>
              <div className="stat-bar-track">
                <div
                  className="stat-bar-fill"
                  style={{
                    width: `${Math.max(0, Math.min(100, (agent.hp / Math.max(1, agent.maxHp)) * 100))}%`,
                    background:
                      agent.hp > 55
                        ? 'var(--accent-emerald)'
                        : agent.hp > 25
                          ? '#f59e0b'
                          : 'var(--accent-crimson)',
                  }}
                />
              </div>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              当前行为：
              <strong style={{ color: 'var(--text-parchment)' }}>
                {agent.currentAction || '漫步星城'}
              </strong>
            </div>

            <div className="badge-row">
              <span className="badge">
                <Swords size={11} /> 武器：
                {agent.equippedWeapon ? itemLabel(agent.equippedWeapon) : '徒手'}
              </span>
              <span className="badge">
                <Shield size={11} /> 护甲：
                {agent.equippedArmor ? itemLabel(agent.equippedArmor) : '无'}
              </span>
              {agent.equippedTool && (
                <span className="badge">工具：{itemLabel(agent.equippedTool)}</span>
              )}
              <span className="badge badge-muted">
                击杀 {agent.kills} / 阵亡 {agent.deaths}
              </span>
              {agent.respawnSecondsLeft > 0 && (
                <span className="badge badge-amber">
                  复活倒计时 {agent.respawnSecondsLeft.toFixed(0)}s
                </span>
              )}
            </div>
          </div>

          {/* Urban Society Identity Card (Career, Workplace, Residence & Live Indoor Entry!) */}
          {(() => {
            const workB = agent.workBuildingId
              ? getCityBuildingById(agent.workBuildingId)
              : undefined;
            const homeB = agent.homeBuildingId
              ? getCityBuildingById(agent.homeBuildingId)
              : undefined;
            const insideStatic = agent.insideBuildingId
              ? getCityBuildingById(agent.insideBuildingId)
              : undefined;
            const insideDynId = agent.insideBuildingId
              ? parseDynamicStructureId(agent.insideBuildingId)
              : null;
            const insideDynStruct = insideDynId
              ? worldState.structures.get(insideDynId)
              : undefined;
            const insideB =
              insideStatic ??
              (insideDynStruct ? synthesizeLiveStructureBuildingSpec(insideDynStruct) : undefined);

            if (!agent.occupation && !workB && !homeB && !insideB) return null;
            return (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Building2 size={12} color="#38bdf8" /> 都市社会身份档案
                  </span>
                  {insideB && onEnterBuilding && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => onEnterBuilding(insideB.id, insideDynId)}
                    >
                      <DoorOpen size={11} /> 推门进屋找TA
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                  {agent.occupation && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Briefcase size={12} color="#fde047" />
                      <span style={{ color: 'var(--text-secondary)' }}>社会职业：</span>
                      <strong>{agent.occupation}</strong>
                    </div>
                  )}
                  {workB && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Building2 size={12} color="#60a5fa" />
                        <span style={{ color: 'var(--text-secondary)' }}>工作单位：</span>
                        <strong>{workB.name}</strong>
                      </span>
                      {onEnterBuilding && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onEnterBuilding(workB.id, null)}
                        >
                          进单位
                        </button>
                      )}
                    </div>
                  )}
                  {homeB && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Home size={12} color="#fbbf24" />
                        <span style={{ color: 'var(--text-secondary)' }}>登记住宅：</span>
                        <strong>{homeB.name}</strong>
                      </span>
                      {onEnterBuilding && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => onEnterBuilding(homeB.id, null)}
                        >
                          去TA家
                        </button>
                      )}
                    </div>
                  )}
                  {insideB && (
                    <div style={{ fontSize: 11.5, color: '#86efac' }}>
                      📍 当前正在「<strong>{insideB.name}</strong>」室内活动
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Owner Private Panel Gate / Content */}
          {!savedSecret || !ownerDetail ? (
            <div className="section-card owner-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <KeyRound size={12} /> 主人私密面板（脱敏保护中）
                </span>
              </div>
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                背包、银币钱包、八大技能、长期记忆与实时内心独白仅对持有 <code>ownerSecret</code>{' '}
                的主人开放。
              </p>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="password"
                  className="text-input"
                  placeholder="输入该公民的 ownerSecret..."
                  value={secretInput}
                  onChange={(e) => setSecretInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleUnlock();
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={unlockLoading}
                  onClick={() => void handleUnlock()}
                >
                  {unlockLoading ? '校验中...' : '解锁'}
                </button>
              </div>
              {unlockError && (
                <div style={{ color: 'var(--accent-crimson)', fontSize: 11 }}>{unlockError}</div>
              )}
            </div>
          ) : (
            <div className="section-card owner-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <KeyRound size={12} /> 主人私密洞察
                </span>
                {ownerDetail.llmModel && (
                  <span className="badge badge-amber" style={{ textTransform: 'none' }}>
                    {ownerDetail.llmModel}
                  </span>
                )}
              </div>

              {ownerDetail.circuitBreakerActive && (
                <div className="section-card alert-card" style={{ padding: '8px 10px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      color: '#fecaca',
                      fontSize: 11.5,
                    }}
                  >
                    <AlertTriangle size={14} />
                    <span>
                      上游大模型连续失败触发熔断，当前由零 Token
                      效用脑临时接管护航，稍后将自动探测恢复。
                    </span>
                  </div>
                </div>
              )}

              {/* Private Physiological Gauges */}
              <div className="stat-grid">
                <div className="stat-bar-row">
                  <div className="stat-bar-label">
                    <span>饱食度</span>
                    <span className="mono">{Math.round(ownerDetail.hunger)}%</span>
                  </div>
                  <div className="stat-bar-track">
                    <div
                      className="stat-bar-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, ownerDetail.hunger))}%`,
                        background: ownerDetail.hunger < 25 ? 'var(--accent-crimson)' : '#eab308',
                      }}
                    />
                  </div>
                </div>

                <div className="stat-bar-row">
                  <div className="stat-bar-label">
                    <span>体温</span>
                    <span className="mono">{ownerDetail.temperature.toFixed(1)}°C</span>
                  </div>
                  <div className="stat-bar-track">
                    <div
                      className="stat-bar-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, ((ownerDetail.temperature - 28) / 10) * 100))}%`,
                        background:
                          ownerDetail.temperature < 34.5 ? 'var(--accent-ice)' : '#fb923c',
                      }}
                    />
                  </div>
                </div>

                <div className="stat-bar-row">
                  <div className="stat-bar-label">
                    <span>体力</span>
                    <span className="mono">{Math.round(ownerDetail.stamina)}%</span>
                  </div>
                  <div className="stat-bar-track">
                    <div
                      className="stat-bar-fill"
                      style={{
                        width: `${Math.max(0, Math.min(100, ownerDetail.stamina))}%`,
                        background: '#38bdf8',
                      }}
                    />
                  </div>
                </div>

                <div className="stat-bar-row">
                  <div className="stat-bar-label">
                    <span>负重</span>
                    <span className="mono">
                      {ownerDetail.carryWeight.toFixed(1)} / {ownerDetail.maxCarryWeight}
                    </span>
                  </div>
                  <div className="stat-bar-track">
                    <div
                      className="stat-bar-fill"
                      style={{
                        width: `${Math.min(100, (ownerDetail.carryWeight / Math.max(1, ownerDetail.maxCarryWeight)) * 100)}%`,
                        background:
                          ownerDetail.carryWeight > 88 ? 'var(--accent-crimson)' : '#a78bfa',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Owner Sub-Tabs */}
              <div className="tab-bar">
                <button
                  type="button"
                  className={`tab-btn ${ownerTab === 'thoughts' ? 'active' : ''}`}
                  onClick={() => setOwnerTab('thoughts')}
                >
                  独白与托梦
                </button>
                <button
                  type="button"
                  className={`tab-btn ${ownerTab === 'wallet' ? 'active' : ''}`}
                  onClick={() => setOwnerTab('wallet')}
                >
                  背包资产
                </button>
                <button
                  type="button"
                  className={`tab-btn ${ownerTab === 'skills' ? 'active' : ''}`}
                  onClick={() => setOwnerTab('skills')}
                >
                  技能 ({totalSkillLevels}/{SKILL_TOTAL_LEVEL_CAP})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${ownerTab === 'memories' ? 'active' : ''}`}
                  onClick={() => setOwnerTab('memories')}
                >
                  记忆契约
                </button>
              </div>

              {/* TAB 1: Thoughts, Whispers, Sleep & Delete */}
              {ownerTab === 'thoughts' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {ownerDetail.activeTask &&
                    (() => {
                      const task = ownerDetail.activeTask;
                      const realtimeTick =
                        worldState.ownerTicks.get(agent.id) ?? worldState.worldTime.tick;
                      const maxTicks = Math.max(1, task.totalTicks);
                      const remainingTicks = Math.min(
                        maxTicks,
                        Math.max(0, task.completesAtTick - realtimeTick),
                      );
                      const remainingSec = Math.min(15, Math.round(remainingTicks * 0.1));
                      return (
                        <div
                          className="badge badge-cyan"
                          style={{
                            justifyContent: 'space-between',
                            borderRadius: 8,
                            padding: '6px 9px',
                          }}
                        >
                          <span>正在引导：{task.kind}</span>
                          <span>剩余 {remainingSec}s</span>
                        </div>
                      );
                    })()}

                  {/* Whisper Composer */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Sparkles size={12} color="#38e8ff" /> 发送心声 / 托梦（≤120字）
                      </span>
                      {ownerDetail.whisperCooldownLeftSec > 0 ? (
                        <span style={{ color: 'var(--accent-amber)' }}>
                          冷却 {Math.ceil(ownerDetail.whisperCooldownLeftSec)}s
                        </span>
                      ) : (
                        <span style={{ color: 'var(--accent-emerald)' }}>可发送</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        type="text"
                        className="text-input"
                        maxLength={120}
                        placeholder="向角色潜意识传递直觉或忠告（按叛逆度自主采纳）"
                        value={whisperText}
                        onChange={(e) => setWhisperText(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !whisperSending &&
                            ownerDetail.whisperCooldownLeftSec <= 0
                          ) {
                            void handleSendWhisper();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={
                          whisperSending ||
                          whisperText.trim().length === 0 ||
                          ownerDetail.whisperCooldownLeftSec > 0
                        }
                        onClick={() => void handleSendWhisper()}
                      >
                        <Send size={12} />
                      </button>
                    </div>
                    {ownerDetail.pendingWhispersCount > 0 && (
                      <div style={{ fontSize: 10.5, color: 'var(--accent-cyan)' }}>
                        当前有 {ownerDetail.pendingWhispersCount} 条未读托梦等待大脑下轮思考吸收。
                      </div>
                    )}
                  </div>

                  {/* Live Inner Monologue */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Brain size={12} color="#e6a84c" /> 实时内心独白流
                    </div>
                    {ownerDetail.recentThoughts.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '6px 0' }}>
                        {ownerDetail.lastThought || '尚未产生新的内心独白。'}
                      </div>
                    ) : (
                      ownerDetail.recentThoughts
                        .slice()
                        .reverse()
                        .slice(0, 8)
                        .map((entry, idx) => (
                          <div key={`${entry.tick}-${idx}`} className="thought-item">
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 10,
                                color: 'var(--text-muted)',
                              }}
                            >
                              <span>第 {entry.day} 天</span>
                              <span style={{ color: 'var(--accent-amber)' }}>
                                {entry.actionType}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-parchment)' }}>
                              {entry.thought}
                            </div>
                          </div>
                        ))
                    )}
                  </div>

                  {/* Owner Controls: Sleep/Wake & Delete */}
                  <div
                    style={{
                      display: 'flex',
                      gap: 8,
                      paddingTop: 4,
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      disabled={sleepBusy || agent.status === 'dead'}
                      onClick={() => void handleToggleSleep()}
                    >
                      {agent.status === 'awake' ? <Moon size={12} /> : <Sun size={12} />}
                      {agent.status === 'dead'
                        ? '等待复活中'
                        : agent.status === 'awake'
                          ? '归巢休眠'
                          : agent.status === 'soul'
                            ? '唤醒魂魄重生'
                            : '立即唤醒'}
                    </button>

                    {!confirmDelete ? (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 size={12} /> 注销
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={deleteBusy}
                        onClick={() => void handleDeleteAgent()}
                      >
                        {deleteBusy ? '注销中...' : '确认永久注销？'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: Backpack & Silver/Gold/Banknote Wallet */}
              {ownerTab === 'wallet' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--accent-amber)',
                        fontWeight: 700,
                        marginBottom: 6,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Coins size={12} /> 星元钱包与银行券
                    </div>
                    {currencySlots.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        口袋空空，暂无实体货币或银票。
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {currencySlots.map((slot, i) => (
                          <div
                            key={`${slot.item}-${slot.mintMark ?? ''}-${slot.banknote?.bankId ?? ''}-${i}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '6px 8px',
                              borderRadius: 8,
                              background: 'rgba(12, 18, 27, 0.72)',
                              border: '1px solid rgba(230, 168, 76, 0.2)',
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <div style={{ fontWeight: 600 }}>
                                {itemLabel(slot.item)}
                                {slot.mintMark && (
                                  <span
                                    className="badge badge-amber"
                                    style={{ marginLeft: 6, fontSize: 10 }}
                                  >
                                    印记: {slot.mintMark}
                                  </span>
                                )}
                                {slot.banknote && (
                                  <span
                                    className="badge badge-cyan"
                                    style={{ marginLeft: 6, fontSize: 10 }}
                                  >
                                    {slot.banknote.issuerName} ·{' '}
                                    {itemLabel(slot.banknote.denomination)}
                                  </span>
                                )}
                              </div>
                              {slot.mintMark === GENESIS_MINT_MARK &&
                                slot.boundUntilActiveSec !== undefined &&
                                slot.boundUntilActiveSec > 0 && (
                                  <span style={{ fontSize: 10, color: 'var(--accent-ice)' }}>
                                    创世绑定保护（累计清醒满 {Math.round(slot.boundUntilActiveSec)}s
                                    解绑，仅可购商队物资）
                                  </span>
                                )}
                            </div>
                            <strong
                              style={{
                                fontFamily: 'var(--font-mono)',
                                fontSize: 14,
                                color: 'var(--accent-gold)',
                              }}
                            >
                              ×{slot.qty}
                            </strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        fontWeight: 700,
                        marginBottom: 6,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Backpack size={12} /> 随身物资 ({regularSlots.length})
                    </div>
                    {regularSlots.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        背包暂无其他物资。
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {regularSlots.map((slot, i) => (
                          <div
                            key={`${slot.slotId ?? slot.item}-${i}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '5px 8px',
                              borderRadius: 7,
                              background: 'rgba(12, 18, 27, 0.58)',
                            }}
                          >
                            <div>
                              <span style={{ fontWeight: 600, color: qualityColor(slot.quality) }}>
                                {itemLabel(slot.item)}
                              </span>
                              {slot.quality && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    marginLeft: 5,
                                    color: qualityColor(slot.quality),
                                  }}
                                >
                                  [{QUALITY_LABELS[slot.quality]}]
                                </span>
                              )}
                              {slot.craftedBy && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    marginLeft: 5,
                                    color: 'var(--text-muted)',
                                  }}
                                >
                                  匠造: {slot.craftedBy}
                                </span>
                              )}
                              {slot.boundUntilActiveSec !== undefined &&
                                slot.boundUntilActiveSec > 0 && (
                                  <span
                                    className="badge badge-cyan"
                                    style={{ marginLeft: 5, fontSize: 9.5 }}
                                  >
                                    绑定保护
                                  </span>
                                )}
                              {slot.durability !== undefined &&
                                slot.maxDurability !== undefined && (
                                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                                    耐久 {Math.round(slot.durability)} / {slot.maxDurability}
                                  </div>
                                )}
                            </div>
                            <span className="mono" style={{ fontWeight: 700 }}>
                              ×{slot.qty}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: 8 Skills */}
              {ownerTab === 'skills' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: 'var(--text-secondary)',
                    }}
                  >
                    <span>专精总等级上限</span>
                    <strong
                      style={{
                        color:
                          totalSkillLevels >= SKILL_TOTAL_LEVEL_CAP
                            ? 'var(--accent-amber-bright)'
                            : 'var(--text-parchment)',
                      }}
                    >
                      Σ {totalSkillLevels} / {SKILL_TOTAL_LEVEL_CAP}
                    </strong>
                  </div>
                  {SKILL_IDS.map((skillId) => {
                    const prog = ownerDetail.skills[skillId];
                    const nextXp = getXpToNextLevel(prog.level);
                    const pct = nextXp > 0 ? Math.min(100, (prog.xp / nextXp) * 100) : 100;
                    return (
                      <div key={skillId} className="stat-bar-row">
                        <div className="stat-bar-label">
                          <span>
                            {SKILL_LABELS[skillId]}{' '}
                            <strong style={{ color: 'var(--accent-amber-bright)' }}>
                              Lv.{prog.level}
                            </strong>
                          </span>
                          <span className="mono" style={{ fontSize: 10.5 }}>
                            {nextXp > 0 ? `${prog.xp} / ${nextXp} XP` : '满级'}
                          </span>
                        </div>
                        <div className="stat-bar-track">
                          <div
                            className="stat-bar-fill"
                            style={{
                              width: `${pct}%`,
                              background:
                                prog.level >= 6 ? 'var(--accent-gold)' : 'var(--accent-amber)',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TAB 4: Memories, Relationships & Contracts */}
              {ownerTab === 'memories' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--accent-amber)',
                        fontWeight: 700,
                        marginBottom: 6,
                      }}
                    >
                      长期记忆 ({ownerDetail.memories.length})
                    </div>
                    {ownerDetail.memories.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        暂无深刻长期记忆。
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {ownerDetail.memories.slice(0, 12).map((mem) => (
                          <div key={mem.id} className={`memory-item kind-${mem.kind}`}>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 10,
                                color: 'var(--text-muted)',
                              }}
                            >
                              <span>
                                [{MEMORY_KIND_LABELS[mem.kind]}] 第 {mem.day} 天
                              </span>
                              <span>权重 {mem.importance}</span>
                            </div>
                            <div style={{ fontSize: 11.5, marginTop: 2 }}>{mem.summary}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--accent-amber)',
                        fontWeight: 700,
                        marginBottom: 6,
                      }}
                    >
                      好感与仇恨图谱 ({ownerDetail.relationships.length})
                    </div>
                    {ownerDetail.relationships.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        尚未建立明确人际关系。
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {ownerDetail.relationships
                          .slice()
                          .sort((a, b) => Math.abs(b.affinity) - Math.abs(a.affinity))
                          .slice(0, 10)
                          .map((rel) => (
                            <div
                              key={rel.targetAgentId}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '5px 8px',
                                borderRadius: 7,
                                background: 'rgba(12, 18, 27, 0.6)',
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 600 }}>{rel.targetName}</div>
                                {rel.note && (
                                  <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                                    {rel.note}
                                  </div>
                                )}
                              </div>
                              <span
                                className={`badge ${rel.affinity >= 15 ? 'badge-emerald' : rel.affinity <= -15 ? 'badge-crimson' : 'badge-muted'}`}
                              >
                                {rel.affinity >= 0 ? `+${rel.affinity}` : rel.affinity}
                              </span>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--accent-amber)',
                        fontWeight: 700,
                        marginBottom: 6,
                      }}
                    >
                      书面契约 ({ownerDetail.activeContracts.length})
                    </div>
                    {ownerDetail.activeContracts.length === 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        暂无关联契约。
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {ownerDetail.activeContracts.map((c) => (
                          <div key={c.id} className="memory-item kind-contract">
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                fontSize: 11,
                              }}
                            >
                              <strong>{CONTRACT_KIND_LABELS[c.kind]}</strong>
                              <span
                                className={`badge ${c.status === 'defaulted' ? 'badge-crimson' : c.status === 'fulfilled' ? 'badge-emerald' : 'badge-amber'}`}
                              >
                                {CONTRACT_STATUS_LABELS[c.status]}
                              </span>
                            </div>
                            <div
                              style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}
                            >
                              债权人 {c.creditorName} → 债务人 {c.debtorName}
                            </div>
                            <div style={{ fontSize: 11, marginTop: 2 }}>
                              履约：{itemLabel(c.obligationItem)} {c.paidQty}/{c.obligationQty}
                              （截止第 {c.dueDay} 天）
                            </div>
                            {c.collateral && (
                              <div style={{ fontSize: 10.5, color: 'var(--accent-amber)' }}>
                                抵押：
                                {c.collateral.kind === 'item'
                                  ? `${itemLabel(c.collateral.item)} ×${c.collateral.qty}`
                                  : `建筑 ${c.collateral.structureId}`}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    );
  }

  // --- STRUCTURE INSPECTOR ---
  if (selectedEntity.kind === 'structure') {
    const structure = worldState.structures.get(selectedEntity.id);
    if (!structure) return null;
    const bp = getBlueprint(structure.blueprint);
    const tribe = structure.tribeId ? worldState.tribes.get(structure.tribeId) : undefined;
    const law = structure.lawId ? worldState.laws.get(structure.lawId) : undefined;

    return (
      <aside className="inspector-drawer glass-panel">
        <div className="drawer-header">
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{structure.bankName || bp.name}</div>
            <div className="badge-row" style={{ marginTop: 4 }}>
              <span className="badge badge-amber">{bp.name}</span>
              <span className="badge badge-muted">材质: {bp.material}</span>
              {bp.lockable && (
                <span className={`badge ${structure.locked ? 'badge-amber' : 'badge-emerald'}`}>
                  {structure.locked ? <Lock size={10} /> : <Unlock size={10} />}
                  {structure.locked ? '已上锁' : '未上锁'}
                </span>
              )}
              {structure.blueprint === 'gate' && (
                <span className="badge badge-cyan">
                  {structure.gateOpen ? '门禁开启' : '门禁关闭'}
                </span>
              )}
              {structure.blueprint === 'bank' && (
                <span
                  className={`badge ${structure.insolvent ? 'badge-crimson' : 'badge-emerald'}`}
                >
                  {structure.insolvent ? '挤兑违约 INSOLVENT' : '信用正常'}
                </span>
              )}
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="drawer-body">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onFlyTo(structure.x, structure.z)}
          >
            <MapPin size={12} />
            定位坐标 ({structure.gx}, {structure.gz})
          </button>

          <div className="section-card">
            <div className="section-title">建筑概况</div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
              {bp.description}
            </p>

            <div className="stat-bar-row">
              <div className="stat-bar-label">
                <span>耐久 HP</span>
                <span className="mono">
                  {Math.round(structure.hp)} / {structure.maxHp}
                </span>
              </div>
              <div className="stat-bar-track">
                <div
                  className="stat-bar-fill"
                  style={{
                    width: `${Math.max(0, Math.min(100, (structure.hp / Math.max(1, structure.maxHp)) * 100))}%`,
                    background: 'var(--accent-emerald)',
                  }}
                />
              </div>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              所有者：
              <strong style={{ color: 'var(--text-parchment)' }}>{structure.ownerName}</strong>
              {tribe ? ` · 所属商会「${tribe.name}」` : ' · 个人资产'}
              <div>建于第 {structure.createdDay} 天</div>
            </div>

            {structure.blueprint === 'campfire' && (
              <div className="badge-row">
                <span
                  className={`badge ${structure.lit && structure.fuel > 0 ? 'badge-amber' : 'badge-muted'}`}
                >
                  <Flame size={11} />{' '}
                  {structure.lit && structure.fuel > 0 ? '燃烧中 (+24°C)' : '已熄灭'}
                </span>
                <span className="badge">剩余燃料：{structure.fuel} 木</span>
              </div>
            )}
          </div>

          {structure.blueprint === 'boundary_stone' && (
            <div className="section-card">
              <div className="section-title">领地主权与税率</div>
              <div style={{ fontSize: 12 }}>
                保护半径：<strong>{BOUNDARY_RADIUS} 格</strong>（非成员禁建、入侵警报）
              </div>
              {tribe && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  领地自动交易税：<strong>{(tribe.tradeTaxBps / 100).toFixed(1)}%</strong> ·
                  成员建造税：
                  <strong>{tribe.buildTaxSilver} 银币</strong>
                </div>
              )}
            </div>
          )}

          {structure.blueprint === 'law_stele' && (
            <div className="section-card owner-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <ScrollText size={12} /> 市政街区公约条文
                </span>
              </div>
              {law ? (
                <>
                  <div style={{ fontSize: 14, fontWeight: 700, fontFamily: 'var(--font-serif)' }}>
                    《{law.title}》
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    起草人：{law.authorName} · 更新于第 {law.updatedDay} 天
                  </div>
                  <p style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                    {law.text}
                  </p>
                </>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  市政公示屏尚未发布特别街区公约。
                </div>
              )}
            </div>
          )}

          {structure.blueprint === 'shop_stall' && (
            <div className="section-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Store size={12} /> 商铺价目表
                </span>
              </div>
              {!structure.shopListings || structure.shopListings.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>店主暂未上架商品。</div>
              ) : (
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>商品</th>
                      <th>单价</th>
                      <th>在售库存</th>
                    </tr>
                  </thead>
                  <tbody>
                    {structure.shopListings.map((listing) => (
                      <tr key={listing.item}>
                        <td>{itemLabel(listing.item)}</td>
                        <td style={{ color: 'var(--accent-gold)', fontFamily: 'var(--font-mono)' }}>
                          {listing.unitPrice} {itemLabel(listing.priceItem)}
                        </td>
                        <td className="mono">{listing.availableQty}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {structure.blueprint === 'bank' && (
            <div className={`section-card ${structure.insolvent ? 'alert-card' : ''}`}>
              <div className="section-title">商业银行信用状况</div>
              <p style={{ margin: 0, fontSize: 12 }}>
                {structure.insolvent
                  ? '该商业银行已因准备金不足触发挤兑违约（BANK_DEFAULT），流通中的该行银行券已丧失兑付能力！'
                  : '商业银行正常对外签发并承兑星元实体币与银行券。金库实际准备金率属于商业机密，不向公众公开。'}
              </p>
            </div>
          )}

          {(structure.blueprint === 'market_hall' || structure.blueprint === 'price_board') && (
            <div className="section-card">
              <div className="section-title">交易所延迟行情</div>
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                实时盘口仅对 8 格内物理到场公民可见；人类观察者可通过全局行情面板查看延迟历史均价。
              </p>
              <button type="button" className="btn btn-primary btn-sm" onClick={onOpenMarkets}>
                打开全球行情图表
              </button>
            </div>
          )}
        </div>
      </aside>
    );
  }

  // --- CARAVAN INSPECTOR ---
  if (selectedEntity.kind === 'caravan') {
    const caravan = worldState.caravans.get(selectedEntity.id);
    if (!caravan) return null;
    const sellOffers = caravan.offers.filter((o) => o.side === 'sell');
    const buyOffers = caravan.offers.filter((o) => o.side === 'buy');
    const leftSec = Math.max(
      0,
      Math.round((caravan.departsAtTick - worldState.worldTime.tick) * 0.1),
    );

    return (
      <aside className="inspector-drawer glass-panel">
        <div className="drawer-header">
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-gold)' }}>
              {caravan.name}
            </div>
            <div className="badge-row" style={{ marginTop: 4 }}>
              <span className="badge badge-amber">星城物流商车</span>
              <span className="badge badge-cyan">距发车约 {leftSec}s</span>
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="drawer-body">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onFlyTo(caravan.x, caravan.z)}
          >
            <MapPin size={12} /> 定位商车 ({caravan.gx}, {caravan.gz})
          </button>

          <div className="section-card owner-card">
            <div className="section-title">收购资金池与结算</div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span>剩余收购预算</span>
              <strong className="mono" style={{ color: 'var(--accent-gold)' }}>
                {caravan.buybackBudgetSilver} 星元
              </strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
              <span>本次已售货款</span>
              <strong className="mono">{caravan.totalSalesSilver} 星元等值</strong>
            </div>
          </div>

          <div className="section-card">
            <div className="section-title">特快商车直供（回收流通货币）</div>
            <table className="compact-table">
              <thead>
                <tr>
                  <th>物资</th>
                  <th>单价</th>
                  <th>余量</th>
                </tr>
              </thead>
              <tbody>
                {sellOffers.map((o, idx) => (
                  <tr key={`${o.item}-${o.currency}-${idx}`}>
                    <td>{itemLabel(o.item)}</td>
                    <td className="mono" style={{ color: 'var(--accent-gold)' }}>
                      {o.unitPrice} {itemLabel(o.currency)}
                    </td>
                    <td className="mono">{o.stockRemaining}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="section-card">
            <div className="section-title">商车大宗收购（受资金池上限约束）</div>
            <table className="compact-table">
              <thead>
                <tr>
                  <th>商品</th>
                  <th>收购价</th>
                  <th>额度</th>
                </tr>
              </thead>
              <tbody>
                {buyOffers.map((o, idx) => (
                  <tr key={`${o.item}-${o.currency}-${idx}`}>
                    <td>{itemLabel(o.item)}</td>
                    <td className="mono" style={{ color: 'var(--accent-emerald)' }}>
                      {o.unitPrice} {itemLabel(o.currency)}
                    </td>
                    <td className="mono">{o.stockRemaining}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </aside>
    );
  }

  // --- LOOT BAG INSPECTOR ---
  const bag = worldState.lootBags.get(selectedEntity.id);
  if (!bag) return null;
  const expiresLeftSec = Math.max(
    0,
    Math.round((bag.expiresAtTick - worldState.worldTime.tick) * 0.1),
  );

  return (
    <aside className="inspector-drawer glass-panel">
      <div className="drawer-header">
        <div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>街头遗落公文包</div>
          <div className="badge-row" style={{ marginTop: 4 }}>
            <span className="badge badge-amber">原主：{bag.ownerName}</span>
            <span className="badge badge-crimson">约 {expiresLeftSec}s 后回收</span>
          </div>
        </div>
        <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      <div className="drawer-body">
        <button type="button" className="btn btn-sm" onClick={() => onFlyTo(bag.x, bag.z)}>
          <MapPin size={12} /> 定位遗落点 ({bag.x.toFixed(1)}, {bag.z.toFixed(1)})
        </button>
        <div className="section-card">
          <div className="section-title">公开摘要</div>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
            包含约 <strong style={{ color: 'var(--accent-gold)' }}>{bag.itemCount}</strong>{' '}
            件物资或星元。具体明细需星城居民靠近现场拾取查看。
          </p>
        </div>
      </div>
    </aside>
  );
}
