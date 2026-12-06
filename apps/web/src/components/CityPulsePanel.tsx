import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Building2,
  CheckCircle2,
  Clock,
  Crown,
  FileText,
  Flame,
  MapPin,
  MessageCircle,
  Newspaper,
  RefreshCw,
  Share2,
  ShieldAlert,
  Sparkles,
  Store,
  TrendingUp,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import {
  type CityPulseSnapshot,
  type CityRelationEdge,
  type DailyNewspaperStory,
} from '@world/shared';
import { getCityPulse } from '../lib/api.js';
import { getAgentPortraitUrl } from '../engine/PixelAssetStore.js';
import { PHASE_LABELS, WEATHER_LABELS } from '../lib/labels.js';
import {
  getObserverBadge,
  loadObserverPredictions,
  placeDailyPrediction,
  settlePredictionsAgainstPulse,
  type ObserverPredictionState,
  type PredictionCategory,
} from '../store/observerExtras.js';
import { formatWorldClock } from '../store/worldStore.js';

export type CityPulseTab =
  'overview' | 'economy' | 'moments' | 'newspaper' | 'relations' | 'election';

export interface CityPulsePanelProps {
  initialPulse: CityPulseSnapshot | null;
  initialTab?: CityPulseTab;
  onClose: () => void;
  onFlyTo: (x: number, z: number) => void;
  onSelectAgentById: (agentId: string) => void;
}

const STORY_CATEGORY_META: Record<
  DailyNewspaperStory['category'],
  { label: string; className: string }
> = {
  headline: { label: '头条', className: 'cat-headline' },
  economy: { label: '经济', className: 'cat-economy' },
  politics: { label: '市政', className: 'cat-politics' },
  social: { label: '民生', className: 'cat-social' },
  security: { label: '治安', className: 'cat-security' },
};

const RELATION_KIND_META: Record<
  CityRelationEdge['kind'],
  { label: string; stroke: string; dash?: string }
> = {
  ally: { label: '盟友 / 商会', stroke: '#34d399' },
  contract: { label: '商业契约', stroke: '#facc15' },
  rival: { label: '竞争 / 敌对', stroke: '#f87171', dash: '6 4' },
};

export function CityPulsePanel({
  initialPulse,
  initialTab = 'overview',
  onClose,
  onFlyTo,
  onSelectAgentById,
}: CityPulsePanelProps) {
  const [pulse, setPulse] = useState<CityPulseSnapshot | null>(initialPulse);
  const [activeTab, setActiveTab] = useState<CityPulseTab>(initialTab);
  const [loading, setLoading] = useState(initialPulse === null);
  const [error, setError] = useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [predictionCategory, setPredictionCategory] = useState<PredictionCategory>('mayor');
  const [predictions, setPredictions] = useState<ObserverPredictionState>(() =>
    loadObserverPredictions(),
  );
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const resp = await getCityPulse();
      setPulse(resp.pulse);
      setPredictions((prev) => settlePredictionsAgainstPulse(prev, resp.pulse));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '拉取星城风云数据失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (pulse) {
      setPredictions((prev) => settlePredictionsAgainstPulse(prev, pulse));
    }
  }, [pulse]);

  const eventToneClass =
    pulse?.headlineEvent.kind === 'alert'
      ? 'alert'
      : pulse?.headlineEvent.kind === 'festival'
        ? 'festival'
        : 'boom';

  // Compute SVG relationship graph node coordinates neatly arranged in an ellipse
  const graphLayout = useMemo(() => {
    if (!pulse) return { nodes: [], nodeMap: new Map<string, { x: number; y: number }>() };
    const entries = pulse.leaderboard.slice(0, 12);
    const cx = 380;
    const cy = 194;
    const rx = 278;
    const ry = 132;
    const nodeMap = new Map<string, { x: number; y: number }>();

    const nodes = entries.map((entry, index) => {
      const angle = (index / Math.max(1, entries.length)) * Math.PI * 2 - Math.PI / 2;
      const x = Math.round(cx + Math.cos(angle) * rx);
      const y = Math.round(cy + Math.sin(angle) * ry);
      nodeMap.set(entry.agentId, { x, y });
      return { entry, x, y, angle };
    });

    return { nodes, nodeMap };
  }, [pulse]);

  const visibleEdges = useMemo(() => {
    if (!pulse) return [];
    return pulse.relations.filter(
      (edge) => graphLayout.nodeMap.has(edge.fromId) && graphLayout.nodeMap.has(edge.toId),
    );
  }, [pulse, graphLayout.nodeMap]);

  const focusedEntry = useMemo(() => {
    if (!pulse || !focusedNodeId) return null;
    return pulse.leaderboard.find((e) => e.agentId === focusedNodeId) ?? null;
  }, [pulse, focusedNodeId]);

  const observerBadge = useMemo(() => getObserverBadge(predictions), [predictions]);
  const todayPick = useMemo(() => {
    if (!pulse) return null;
    return predictions.picks.find((p) => p.day === pulse.day) ?? null;
  }, [predictions.picks, pulse]);

  const handleLockPrediction = (
    category: PredictionCategory,
    choiceKey: string,
    choiceLabel: string,
  ): void => {
    if (!pulse) return;
    setPredictions((prev) =>
      placeDailyPrediction(prev, pulse.day, category, choiceKey, choiceLabel),
    );
  };

  const maxCandidateVotes = useMemo(() => {
    if (!pulse || pulse.election.candidates.length === 0) return 1;
    return Math.max(1, ...pulse.election.candidates.map((c) => c.votes));
  }, [pulse]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel ink-panel city-pulse-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="星城市政中心与风云看板"
      >
        <div className="modal-header">
          <div>
            <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Trophy size={18} color="#facc15" />
              <span>星城风云 · 都市市政中心</span>
            </h2>
            {pulse && (
              <p className="modal-subtitle">
                第 {pulse.day} 日 {formatWorldClock(pulse.hour)} · {PHASE_LABELS[pulse.phase]} ·{' '}
                {WEATHER_LABELS[pulse.weather]} {pulse.ambientTemp}°C · 在城居民{' '}
                {pulse.totals.activeCitizens} 人 · 城市建筑 {pulse.totals.structures} 处 · 商会{' '}
                {pulse.totals.tribes} 家 · 法案 {pulse.totals.laws} 条
              </p>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn-imperial"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw size={12} />
              <span>刷新</span>
            </button>
            <button type="button" className="btn-brass-icon" onClick={onClose} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        {/* 4-Tab Urban Civic Navigation Bar */}
        <nav className="pulse-tabs" aria-label="市政中心功能分区">
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            <Trophy size={13} />
            <span>今日风云</span>
          </button>
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'economy' ? 'active' : ''}`}
            onClick={() => setActiveTab('economy')}
          >
            <Store size={13} />
            <span>都市经济账本</span>
            {pulse?.urbanEconomy && (
              <span className="pulse-tab-pill mono">
                {pulse.urbanEconomy.recentLedger.length}笔
              </span>
            )}
          </button>
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'moments' ? 'active' : ''}`}
            onClick={() => setActiveTab('moments')}
          >
            <MessageCircle size={13} />
            <span>星城生活圈</span>
            {pulse?.recentMoments && (
              <span className="pulse-tab-pill mono">{pulse.recentMoments.length}</span>
            )}
          </button>
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'newspaper' ? 'active' : ''}`}
            onClick={() => setActiveTab('newspaper')}
          >
            <Newspaper size={13} />
            <span>星城晨报</span>
            {pulse && (
              <span className="pulse-tab-pill mono">第{pulse.newspaper.issueNumber}期</span>
            )}
          </button>
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'relations' ? 'active' : ''}`}
            onClick={() => setActiveTab('relations')}
          >
            <Share2 size={13} />
            <span>人物关系网</span>
            {pulse && <span className="pulse-tab-pill mono">{pulse.relations.length}</span>}
          </button>
          <button
            type="button"
            className={`pulse-tab-btn ${activeTab === 'election' ? 'active' : ''}`}
            onClick={() => setActiveTab('election')}
          >
            <Crown size={13} />
            <span>市长竞选</span>
            {pulse && <span className="pulse-tab-pill mono">第{pulse.election.termNumber}届</span>}
          </button>
        </nav>

        <div ref={bodyRef} className="modal-body city-pulse-body">
          {error && <div className="form-error">{error}</div>}
          {!pulse && loading && <div className="pulse-loading">正在同步星城实时脉搏…</div>}

          {/* TAB 1: Overview — Headline + Mayor + Economy KPI Strip + Districts + Leaderboard */}
          {pulse && activeTab === 'overview' && (
            <>
              <div className="pulse-hero-grid">
                <div className={`pulse-headline-card ${eventToneClass}`}>
                  <div className="pulse-card-eyebrow">
                    {pulse.headlineEvent.kind === 'alert' ? (
                      <AlertTriangle size={13} color="#fca5a5" />
                    ) : (
                      <Flame size={13} color="#fbbf24" />
                    )}
                    <span>星城今日头条 · {pulse.headlineEvent.districtName}</span>
                  </div>
                  <h3>{pulse.headlineEvent.title}</h3>
                  <p className="pulse-headline-copy">{pulse.headlineEvent.headline}</p>
                  <div className="pulse-headline-foot">
                    <span className="pulse-hint">
                      <Sparkles size={11} />
                      <span>{pulse.headlineEvent.effectHint}</span>
                    </span>
                    <button
                      type="button"
                      className="btn-imperial"
                      onClick={() => {
                        const target = pulse.districts.find(
                          (d) => d.id === pulse.headlineEvent.districtId,
                        );
                        if (target) {
                          onFlyTo(target.centerX, target.centerZ);
                          onClose();
                        }
                      }}
                    >
                      <MapPin size={11} />
                      <span>前往现场</span>
                    </button>
                  </div>
                </div>

                <div className="pulse-mayor-card">
                  <div className="pulse-card-eyebrow">
                    <Crown size={13} color="#facc15" />
                    <span>现任星城市长（第 {pulse.election.termNumber} 届）</span>
                  </div>
                  {pulse.mayor ? (
                    <div className="pulse-mayor-row">
                      <img
                        src={getAgentPortraitUrl(pulse.mayor.name, pulse.mayor.agentId)}
                        alt={pulse.mayor.name}
                        className="pulse-mayor-portrait"
                      />
                      <div className="pulse-mayor-info">
                        <div className="pulse-mayor-name">{pulse.mayor.name}</div>
                        <div className="pulse-mayor-sub">
                          <span>{pulse.mayor.archetype}</span>
                          {pulse.mayor.tribeName && <span> · {pulse.mayor.tribeName}</span>}
                        </div>
                        <div className="pulse-mayor-score mono">
                          影响力 {pulse.mayor.influenceScore} · 下次换届第{' '}
                          {pulse.election.nextElectionDay} 日
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginTop: 7 }}>
                          <button
                            type="button"
                            className="btn-imperial-gold"
                            onClick={() => {
                              onSelectAgentById(pulse.mayor!.agentId);
                              onClose();
                            }}
                          >
                            <span>前往拜访</span>
                          </button>
                          <button
                            type="button"
                            className="btn-imperial"
                            onClick={() => setActiveTab('election')}
                          >
                            <span>竞选详情</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="pulse-mayor-sub">市长席位虚位以待</div>
                  )}
                </div>
              </div>

              {/* Real-Time Urban Economy KPI Strip */}
              <div className="pulse-kpi-strip">
                <div className="pulse-kpi-card">
                  <div className="pulse-kpi-label">
                    <TrendingUp size={12} color="#34d399" />
                    <span>累计发放薪资</span>
                  </div>
                  <div className="pulse-kpi-value mono">
                    {pulse.urbanEconomy?.totalWageVolumeSilver ?? 0} 银
                  </div>
                  <div className="pulse-kpi-sub">
                    在岗市民 {pulse.urbanEconomy?.totalEmployedCitizens ?? 0} 人 · 空缺{' '}
                    {pulse.urbanEconomy?.openJobSlots ?? 0} 岗
                  </div>
                </div>
                <div className="pulse-kpi-card">
                  <div className="pulse-kpi-label">
                    <Store size={12} color="#38bdf8" />
                    <span>商业消费营收</span>
                  </div>
                  <div className="pulse-kpi-value mono">
                    {pulse.urbanEconomy?.totalConsumptionVolumeSilver ?? 0} 银
                  </div>
                  <div className="pulse-kpi-sub">
                    交易所盘口 {pulse.economyStats.marketVolumeSilver} 银
                  </div>
                </div>
                <div className="pulse-kpi-card">
                  <div className="pulse-kpi-label">
                    <FileText size={12} color="#facc15" />
                    <span>市政财政金库</span>
                  </div>
                  <div className="pulse-kpi-value mono">
                    {pulse.urbanEconomy?.treasurySilver ?? 0} 银
                  </div>
                  <div className="pulse-kpi-sub">
                    近期征税 {pulse.urbanEconomy?.totalTaxCollectedSilver ?? 0} 银 · 契约{' '}
                    {pulse.economyStats.activeContracts} 份
                  </div>
                </div>
                <div className="pulse-kpi-card">
                  <div className="pulse-kpi-label">
                    <Building2 size={12} color="#c084fc" />
                    <span>主城区居民人气</span>
                  </div>
                  <div className="pulse-kpi-value mono">
                    {pulse.economyStats.downtownPresencePct}%
                  </div>
                  <div className="pulse-kpi-sub">
                    机构总储备 {pulse.urbanEconomy?.totalInstitutionalSilver ?? 0} 银
                  </div>
                </div>
              </div>

              {/* 5 Districts Real-Time Heat Strip */}
              <div className="pulse-section-head">
                <Building2 size={13} color="#38bdf8" />
                <span>星城 5 大街区实时热度（点击直达）</span>
              </div>
              <div className="pulse-district-grid">
                {pulse.districts.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="pulse-district-card"
                    onClick={() => {
                      onFlyTo(d.centerX, d.centerZ);
                      onClose();
                    }}
                  >
                    <div className="pulse-district-name">{d.name}</div>
                    <div className="pulse-district-stats mono">
                      <span>
                        <Users size={11} /> {d.citizenCount} 人
                      </span>
                      <span>
                        <Building2 size={11} /> {d.structureCount} 栋
                      </span>
                    </div>
                  </button>
                ))}
              </div>

              {/* Live Influence & Prestige Leaderboard */}
              <div className="pulse-section-head">
                <Trophy size={13} color="#facc15" />
                <span>星城居民影响力风云榜（仅依据公开声望、商铺产业与商会活跃度计算）</span>
              </div>
              <div className="pulse-leaderboard">
                {pulse.leaderboard.map((row) => (
                  <button
                    key={row.agentId}
                    type="button"
                    className={`pulse-rank-row ${row.rank === 1 ? 'top1' : ''} ${row.wanted ? 'wanted' : ''}`}
                    onClick={() => {
                      onSelectAgentById(row.agentId);
                      onClose();
                    }}
                  >
                    <span className="pulse-rank-num mono">#{row.rank}</span>
                    <img
                      src={getAgentPortraitUrl(row.name, row.agentId)}
                      alt={row.name}
                      className={`pulse-rank-avatar ${row.rank === 1 ? 'top1' : ''} ${row.wanted ? 'wanted' : ''}`}
                      loading="lazy"
                    />
                    <div className="pulse-rank-main">
                      <div className="pulse-rank-name">
                        {row.rank === 1 && !row.wanted && <Crown size={12} color="#facc15" />}
                        {row.wanted && <ShieldAlert size={12} color="#f87171" />}
                        <span>{row.name}</span>
                        <span className={`pulse-civic-badge ${row.wanted ? 'wanted' : ''}`}>
                          {row.civicTitle}
                        </span>
                        {row.tribeName && <span className="pulse-tribe-tag">{row.tribeName}</span>}
                      </div>
                      <div className="pulse-rank-sub">
                        {row.occupation ?? row.archetype} · 位于 {row.districtName} · 声望{' '}
                        {row.reputation >= 0 ? `+${row.reputation}` : row.reputation}
                      </div>
                    </div>
                    <span className="pulse-rank-score mono">{row.influenceScore}</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* TAB 1B: Modern Urban Economy — Institutions, Jobs, Shelves & Double-Entry Ledger */}
          {pulse && activeTab === 'economy' && pulse.urbanEconomy && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="pulse-section-head">
                <Store size={13} color="#34d399" />
                <span>
                  星城 {pulse.urbanEconomy.institutions.length}{' '}
                  大现代机构运营金库、在岗编制与门店实时货架
                </span>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                  gap: 8,
                }}
              >
                {pulse.urbanEconomy.institutions.map((inst) => {
                  const instJobs = pulse.urbanEconomy!.jobs.filter(
                    (j) => j.institutionId === inst.id,
                  );
                  return (
                    <div
                      key={inst.id}
                      style={{
                        background: 'rgba(15, 23, 42, 0.72)',
                        border: '1px solid rgba(148, 163, 184, 0.2)',
                        borderRadius: 8,
                        padding: '9px 11px',
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontWeight: 700,
                          color: '#f8fafc',
                          marginBottom: 4,
                        }}
                      >
                        <span>{inst.name}</span>
                        <span className="mono" style={{ color: '#facc15' }}>
                          {inst.treasurySilver} 银
                        </span>
                      </div>
                      {instJobs.map((j) => (
                        <div key={j.id} style={{ color: '#94a3b8', fontSize: 11, marginBottom: 2 }}>
                          岗位：{j.roleTitle}（{j.activeAgentIds.length}/{j.maxHeadcount} 人 ·{' '}
                          {j.shiftWageSilver}银/班）
                        </div>
                      ))}
                      {inst.inventory.length > 0 && (
                        <div style={{ marginTop: 5, color: '#6ee7b7', fontSize: 11 }}>
                          {inst.inventory
                            .map((s) => `${s.label}×${s.stockQty}(${s.unitPriceSilver}银)`)
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="pulse-section-head">
                <FileText size={13} color="#facc15" />
                <span>实时复式记账流水（发薪 / 餐饮医疗消费 / 公寓租金 / 市政拨款）</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {pulse.urbanEconomy.recentLedger.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    暂无流水，等待市民完成首轮排班或门店消费…
                  </div>
                ) : (
                  pulse.urbanEconomy.recentLedger.slice(0, 20).map((entry) => (
                    <div
                      key={entry.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '6px 10px',
                        background: 'rgba(15, 23, 42, 0.55)',
                        borderRadius: 6,
                        fontSize: 11.5,
                        color: '#e2e8f0',
                      }}
                    >
                      <span>
                        <strong style={{ color: '#38bdf8' }}>[第{entry.day}日]</strong> {entry.memo}
                      </span>
                      <span className="mono" style={{ color: '#34d399', whiteSpace: 'nowrap' }}>
                        {entry.amountSilver} 银
                        {entry.taxSilver > 0 ? ` (+税${entry.taxSilver})` : ''}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 1C: Star City Moments — Real-Time Citizen Personal Social Feed */}
          {pulse && activeTab === 'moments' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="pulse-section-head">
                <MessageCircle size={13} color="#38bdf8" />
                <span>星城生活圈 · 居民第一视角心情随笔与下班日常</span>
              </div>
              {!pulse.recentMoments || pulse.recentMoments.length === 0 ? (
                <div
                  style={{
                    padding: 22,
                    borderRadius: 10,
                    background: 'rgba(15, 23, 42, 0.65)',
                    border: '1px solid rgba(148, 163, 184, 0.2)',
                    color: '#94a3b8',
                    fontSize: 12.5,
                    textAlign: 'center',
                  }}
                >
                  居民们正在各自岗位执勤、喝手冲或逛书店，稍后将陆续发布个人生活圈动态…
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {pulse.recentMoments.map((m) => (
                    <div
                      key={m.id}
                      style={{
                        display: 'flex',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 10,
                        background: 'rgba(15, 23, 42, 0.78)',
                        border: '1px solid rgba(56, 189, 248, 0.24)',
                      }}
                    >
                      <img
                        src={getAgentPortraitUrl(m.agentName, m.agentId)}
                        alt={m.agentName}
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 8,
                          imageRendering: 'pixelated',
                          border: '1px solid rgba(56, 189, 248, 0.45)',
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            marginBottom: 5,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              flexWrap: 'wrap',
                            }}
                          >
                            <strong style={{ fontSize: 13, color: '#f8fafc' }}>
                              {m.agentName}
                            </strong>
                            <span className="badge badge-cyan">{m.occupation}</span>
                            <span className="badge badge-amber">#{m.moodTag}</span>
                          </div>
                          <span className="mono" style={{ fontSize: 11, color: '#94a3b8' }}>
                            第{m.day}日 {formatWorldClock(m.hour)} · {m.districtName}
                          </span>
                        </div>
                        <p
                          style={{
                            margin: '0 0 8px',
                            fontSize: 12.5,
                            color: '#e2e8f0',
                            lineHeight: 1.55,
                          }}
                        >
                          {m.content}
                        </p>
                        <button
                          type="button"
                          className="btn-imperial"
                          onClick={() => {
                            onSelectAgentById(m.agentId);
                            onClose();
                          }}
                        >
                          <span>查看TA的心智档案</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: 《星城晨报》 Daily Newspaper Front Page */}
          {pulse && activeTab === 'newspaper' && (
            <article className="newspaper-sheet" aria-label="星城晨报当日版面">
              <header className="newspaper-masthead">
                <div className="newspaper-meta-row mono">
                  <span>第 {pulse.newspaper.issueNumber} 期</span>
                  <span>STAR CITY MORNING POST</span>
                  <span>
                    星城纪元 第 {pulse.newspaper.day} 日 · {WEATHER_LABELS[pulse.weather]}{' '}
                    {pulse.ambientTemp}°C
                  </span>
                </div>
                <h2 className="newspaper-brand">星 城 晨 报</h2>
                <div className="newspaper-banner-headline">{pulse.newspaper.headline}</div>
                <p className="newspaper-subheadline">{pulse.newspaper.subheadline}</p>
              </header>

              <div className="newspaper-brief-strip">
                <div className="newspaper-brief-box">
                  <div className="newspaper-brief-label">气象专报</div>
                  <p>{pulse.newspaper.weatherReport}</p>
                </div>
                <div className="newspaper-brief-box">
                  <div className="newspaper-brief-label">财经快讯</div>
                  <p>{pulse.newspaper.marketSummary}</p>
                </div>
                <div className="newspaper-brief-box">
                  <div className="newspaper-brief-label">市政政经</div>
                  <p>{pulse.newspaper.electionSummary}</p>
                </div>
              </div>

              <div className="newspaper-stories-grid">
                {pulse.newspaper.stories.map((story, idx) => {
                  const meta = STORY_CATEGORY_META[story.category];
                  const isLeadSpan = idx === 0 && pulse.newspaper.stories.length % 2 === 1;
                  return (
                    <section
                      key={`${story.category}_${idx}`}
                      className={`newspaper-story-card ${isLeadSpan ? 'lead' : ''}`}
                    >
                      <div className="newspaper-story-head">
                        <span className={`newspaper-cat-pill ${meta.className}`}>{meta.label}</span>
                        <h4>{story.title}</h4>
                      </div>
                      <p className="newspaper-story-body">{story.body}</p>
                    </section>
                  );
                })}
              </div>
            </article>
          )}

          {/* TAB 3: Full City Public Relationship Network Graph */}
          {pulse && activeTab === 'relations' && (
            <section className="relation-graph-section">
              <div className="relation-toolbar">
                <div className="relation-legend">
                  {(['ally', 'contract', 'rival'] as const).map((kind) => (
                    <span key={kind} className="relation-legend-item">
                      <span
                        className={`relation-legend-line ${kind}`}
                        style={{ borderColor: RELATION_KIND_META[kind].stroke }}
                      />
                      <span>{RELATION_KIND_META[kind].label}</span>
                    </span>
                  ))}
                </div>
                <span className="relation-hint">
                  点击节点聚焦关系 · 仅展示公开商会、契约与治安冲突
                </span>
              </div>

              <div className="relation-svg-frame">
                <svg
                  viewBox="0 0 760 390"
                  className="relation-svg"
                  role="img"
                  aria-label="星城居民公开关系网络图"
                >
                  <defs>
                    <radialGradient id="relationBgGlow" cx="50%" cy="50%" r="55%">
                      <stop offset="0%" stopColor="rgba(56, 189, 248, 0.14)" />
                      <stop offset="100%" stopColor="rgba(6, 14, 22, 0)" />
                    </radialGradient>
                    <clipPath id="relationAvatarClip">
                      <circle cx="0" cy="0" r="20" />
                    </clipPath>
                  </defs>
                  <rect width="760" height="390" fill="url(#relationBgGlow)" rx="10" />
                  <ellipse
                    cx="380"
                    cy="194"
                    rx="278"
                    ry="132"
                    fill="none"
                    stroke="rgba(148, 163, 184, 0.14)"
                    strokeDasharray="4 6"
                  />

                  {/* Relationship Edges */}
                  {visibleEdges.map((edge, idx) => {
                    const p1 = graphLayout.nodeMap.get(edge.fromId);
                    const p2 = graphLayout.nodeMap.get(edge.toId);
                    if (!p1 || !p2) return null;

                    const meta = RELATION_KIND_META[edge.kind];
                    const highlighted =
                      !focusedNodeId ||
                      edge.fromId === focusedNodeId ||
                      edge.toId === focusedNodeId;

                    // Gentle curve toward center with alternating offset to avoid label pileups
                    const midX = (p1.x + p2.x) / 2;
                    const midY = (p1.y + p2.y) / 2;
                    const curveBias = idx % 2 === 0 ? 0.16 : -0.14;
                    const ctrlX = midX + (380 - midX) * curveBias;
                    const ctrlY = midY + (194 - midY) * curveBias;
                    const labelX = 0.25 * p1.x + 0.5 * ctrlX + 0.25 * p2.x;
                    const labelY = 0.25 * p1.y + 0.5 * ctrlY + 0.25 * p2.y;

                    return (
                      <g
                        key={`${edge.fromId}_${edge.toId}_${edge.kind}_${idx}`}
                        opacity={highlighted ? 0.95 : 0.28}
                      >
                        <path
                          d={`M ${p1.x} ${p1.y} Q ${ctrlX} ${ctrlY} ${p2.x} ${p2.y}`}
                          fill="none"
                          stroke={meta.stroke}
                          strokeWidth={Math.min(3.4, 1.5 + edge.strength * 0.6)}
                          strokeDasharray={meta.dash}
                        />
                        {highlighted && (
                          <g transform={`translate(${labelX}, ${labelY})`}>
                            <rect
                              x={-34}
                              y={-9}
                              width={68}
                              height={17}
                              rx={8}
                              fill="rgba(8, 16, 24, 0.9)"
                              stroke={meta.stroke}
                              strokeOpacity={0.55}
                              strokeWidth={0.8}
                            />
                            <text
                              textAnchor="middle"
                              y={3}
                              fill="#e2e8f0"
                              fontSize="9.5"
                              fontWeight="600"
                            >
                              {edge.label.slice(0, 8)}
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}

                  {/* Citizen Nodes */}
                  {graphLayout.nodes.map(({ entry, x, y }) => {
                    const isFocused = focusedNodeId === entry.agentId;
                    const isConnected =
                      !focusedNodeId ||
                      isFocused ||
                      visibleEdges.some(
                        (e) =>
                          (e.fromId === focusedNodeId && e.toId === entry.agentId) ||
                          (e.toId === focusedNodeId && e.fromId === entry.agentId),
                      );
                    const ringColor = entry.wanted
                      ? '#f87171'
                      : entry.rank === 1
                        ? '#facc15'
                        : entry.tribeName
                          ? '#34d399'
                          : '#38bdf8';

                    return (
                      <g
                        key={entry.agentId}
                        transform={`translate(${x}, ${y})`}
                        className="relation-node-group"
                        opacity={isConnected ? 1 : 0.32}
                        onClick={() =>
                          setFocusedNodeId((prev) =>
                            prev === entry.agentId ? null : entry.agentId,
                          )
                        }
                      >
                        {isFocused && (
                          <circle
                            r={28}
                            fill="none"
                            stroke="#fde047"
                            strokeWidth={2}
                            strokeDasharray="4 3"
                          />
                        )}
                        <circle
                          r={22}
                          fill="rgba(11, 22, 32, 0.96)"
                          stroke={ringColor}
                          strokeWidth={entry.rank === 1 ? 2.8 : 2}
                        />
                        <image
                          href={getAgentPortraitUrl(entry.name, entry.agentId)}
                          x={-20}
                          y={-20}
                          width={40}
                          height={40}
                          clipPath="url(#relationAvatarClip)"
                          preserveAspectRatio="xMidYMid slice"
                        />
                        <circle
                          cx={15}
                          cy={-15}
                          r={9}
                          fill="rgba(8, 16, 26, 0.95)"
                          stroke={ringColor}
                          strokeWidth={1.2}
                        />
                        <text
                          x={15}
                          y={-12}
                          textAnchor="middle"
                          fill="#fef08a"
                          fontSize="8.5"
                          fontWeight="800"
                        >
                          {entry.rank}
                        </text>
                        <rect
                          x={-42}
                          y={24}
                          width={84}
                          height={28}
                          rx={6}
                          fill="rgba(8, 17, 25, 0.9)"
                          stroke="rgba(148, 163, 184, 0.24)"
                          strokeWidth={0.8}
                        />
                        <text
                          textAnchor="middle"
                          y={36}
                          fill="#f8fafc"
                          fontSize="10.5"
                          fontWeight="700"
                        >
                          {entry.name}
                        </text>
                        <text textAnchor="middle" y={48} fill="#94a3b8" fontSize="8.5">
                          {entry.districtName}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              {focusedEntry ? (
                <div className="relation-focus-bar">
                  <div>
                    <div className="relation-focus-title">
                      <span>{focusedEntry.name}</span>
                      <span className="pulse-civic-badge">{focusedEntry.civicTitle}</span>
                      {focusedEntry.tribeName && (
                        <span className="pulse-tribe-tag">{focusedEntry.tribeName}</span>
                      )}
                    </div>
                    <div className="relation-focus-sub">
                      {focusedEntry.archetype} · 当前位于 {focusedEntry.districtName} · 影响力{' '}
                      {focusedEntry.influenceScore}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn-imperial"
                      onClick={() => setFocusedNodeId(null)}
                    >
                      <span>查看全部</span>
                    </button>
                    <button
                      type="button"
                      className="btn-imperial-gold"
                      onClick={() => {
                        onSelectAgentById(focusedEntry.agentId);
                        onClose();
                      }}
                    >
                      <span>前往拜访</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="relation-edges-strip">
                  {pulse.relations.length === 0 ? (
                    <div className="relation-empty-note">
                      星城开城伊始，居民正在建立首批商业合作与商会联结——随着交易、契约签署与商会扩张，公开关系网将在此实时生长。
                    </div>
                  ) : (
                    pulse.relations.slice(0, 8).map((edge, idx) => (
                      <span
                        key={`${edge.fromId}_${edge.toId}_${idx}`}
                        className={`relation-chip ${edge.kind}`}
                      >
                        <strong>{edge.fromName}</strong>
                        <span>↔</span>
                        <strong>{edge.toName}</strong>
                        <span className="relation-chip-label">{edge.label}</span>
                      </span>
                    ))
                  )}
                </div>
              )}
            </section>
          )}

          {/* TAB 4: 7-Day Mayor Election + Zero-Currency Observer Prediction Mini-Game */}
          {pulse && activeTab === 'election' && (
            <div className="election-layout">
              <section className="election-board-card">
                <div className="election-board-head">
                  <div>
                    <div className="pulse-card-eyebrow">
                      <Crown size={13} color="#facc15" />
                      <span>星城 7 日周期市长大选 · 第 {pulse.election.termNumber} 届</span>
                    </div>
                    <h3 className="election-title">
                      {pulse.election.incumbentName
                        ? `现任领跑：${pulse.election.incumbentName}`
                        : '市长席位竞逐中'}
                    </h3>
                  </div>
                  <div className="election-countdown mono">
                    <Clock size={12} />
                    <span>
                      第 {pulse.election.nextElectionDay} 日换届（剩{' '}
                      {Math.max(0, pulse.election.nextElectionDay - pulse.day)} 日）· 总票{' '}
                      {pulse.election.totalBallots}
                    </span>
                  </div>
                </div>

                <div className="election-policy-banner">
                  <Sparkles size={12} color="#38bdf8" />
                  <span>{pulse.election.policySummary}</span>
                </div>

                <div className="election-candidates-list">
                  {pulse.election.candidates.map((cand, idx) => {
                    const pct = Math.max(8, Math.round((cand.votes / maxCandidateVotes) * 100));
                    return (
                      <div
                        key={cand.agentId}
                        className={`election-candidate-card ${idx === 0 ? 'leader' : ''}`}
                      >
                        <div className="election-cand-top">
                          <div className="election-cand-id">
                            <span className="pulse-rank-num mono">#{idx + 1}</span>
                            <img
                              src={getAgentPortraitUrl(cand.name, cand.agentId)}
                              alt={cand.name}
                              className={`election-cand-avatar ${idx === 0 ? 'leader' : ''}`}
                              loading="lazy"
                            />
                            <span className="election-cand-name">{cand.name}</span>
                            <span className="pulse-civic-badge">{cand.archetype}</span>
                            {cand.tribeName && (
                              <span className="pulse-tribe-tag">{cand.tribeName}</span>
                            )}
                          </div>
                          <div className="election-cand-actions">
                            <span className="election-votes mono">{cand.votes} 票</span>
                            <button
                              type="button"
                              className="btn-imperial"
                              onClick={() => {
                                onSelectAgentById(cand.agentId);
                                onClose();
                              }}
                            >
                              <span>拜访</span>
                            </button>
                          </div>
                        </div>

                        <div className="election-vote-track">
                          <div
                            className={`election-vote-fill ${idx === 0 ? 'leader' : ''}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        <div className="election-cand-platform">“{cand.platform}”</div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Zero-Currency Observer Daily Prediction Mini-Game */}
              <section className="prediction-card">
                <div className="prediction-head">
                  <div>
                    <div className="pulse-card-eyebrow">
                      <Award size={13} color="#38bdf8" />
                      <span>观察员每日竞猜（零货币趣味预测 · 本地记录连胜徽章）</span>
                    </div>
                    <h3 className="prediction-title">预测第 {pulse.day + 1} 日星城走势</h3>
                  </div>
                  <div className="prediction-stats">
                    <span className={`observer-badge-pill ${observerBadge.tone}`}>
                      {observerBadge.title}
                    </span>
                    <span className="prediction-stat-chip mono">连胜 {predictions.streak}</span>
                    <span className="prediction-stat-chip mono">
                      战绩 {predictions.totalWins}/{predictions.totalPlayed}
                    </span>
                  </div>
                </div>

                {todayPick && (
                  <div className="prediction-locked-banner">
                    <CheckCircle2 size={13} color="#34d399" />
                    <span>
                      已锁定第 {todayPick.day} 日预测：<strong>{todayPick.choiceLabel}</strong>
                      （推进至第 {todayPick.day + 1} 日自动结算，随时可改选）
                    </span>
                  </div>
                )}

                <div className="prediction-cat-tabs">
                  <button
                    type="button"
                    className={`prediction-cat-btn ${predictionCategory === 'mayor' ? 'active' : ''}`}
                    onClick={() => setPredictionCategory('mayor')}
                  >
                    谁将领跑明日市长
                  </button>
                  <button
                    type="button"
                    className={`prediction-cat-btn ${predictionCategory === 'hot_district' ? 'active' : ''}`}
                    onClick={() => setPredictionCategory('hot_district')}
                  >
                    明日人气最热街区
                  </button>
                  <button
                    type="button"
                    className={`prediction-cat-btn ${predictionCategory === 'weather_alert' ? 'active' : ''}`}
                    onClick={() => setPredictionCategory('weather_alert')}
                  >
                    明日星城气象预警
                  </button>
                </div>

                <div className="prediction-options-grid">
                  {predictionCategory === 'mayor' &&
                    pulse.election.candidates.slice(0, 4).map((cand) => {
                      const selected =
                        todayPick?.category === 'mayor' && todayPick.choiceKey === cand.agentId;
                      return (
                        <button
                          key={cand.agentId}
                          type="button"
                          className={`prediction-option-btn ${selected ? 'selected' : ''}`}
                          onClick={() =>
                            handleLockPrediction('mayor', cand.agentId, `市长领跑：${cand.name}`)
                          }
                        >
                          <span className="prediction-opt-title">{cand.name}</span>
                          <span className="prediction-opt-sub">
                            {cand.archetype} · 当前 {cand.votes} 票
                          </span>
                        </button>
                      );
                    })}

                  {predictionCategory === 'hot_district' &&
                    pulse.districts.map((d) => {
                      const selected =
                        todayPick?.category === 'hot_district' && todayPick.choiceKey === d.id;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          className={`prediction-option-btn ${selected ? 'selected' : ''}`}
                          onClick={() =>
                            handleLockPrediction('hot_district', d.id, `最热街区：${d.name}`)
                          }
                        >
                          <span className="prediction-opt-title">{d.name}</span>
                          <span className="prediction-opt-sub">当前 {d.citizenCount} 人在场</span>
                        </button>
                      );
                    })}

                  {predictionCategory === 'weather_alert' && (
                    <>
                      <button
                        type="button"
                        className={`prediction-option-btn ${
                          todayPick?.category === 'weather_alert' && todayPick.choiceKey === 'calm'
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          handleLockPrediction('weather_alert', 'calm', '天气平稳（晴朗 / 多云）')
                        }
                      >
                        <span className="prediction-opt-title">天气平稳（晴朗 / 多云）</span>
                        <span className="prediction-opt-sub">适合商业街市集与户外施工</span>
                      </button>
                      <button
                        type="button"
                        className={`prediction-option-btn ${
                          todayPick?.category === 'weather_alert' && todayPick.choiceKey === 'storm'
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          handleLockPrediction('weather_alert', 'storm', '降雨 / 寒潮突袭')
                        }
                      >
                        <span className="prediction-opt-title">降雨 / 寒潮突袭</span>
                        <span className="prediction-opt-sub">暖炉与防寒物资需求飙升</span>
                      </button>
                    </>
                  )}
                </div>

                {predictions.picks.filter((p) => p.status !== 'pending').length > 0 && (
                  <div className="prediction-history">
                    {predictions.picks
                      .filter((p) => p.status !== 'pending')
                      .slice(0, 3)
                      .map((p, idx) => (
                        <div key={`${p.day}_${idx}`} className={`prediction-hist-row ${p.status}`}>
                          <span className="mono">第{p.day}日</span>
                          <span>{p.choiceLabel}</span>
                          <span className="prediction-hist-detail">{p.resolvedDetail}</span>
                          <span className={`prediction-result-tag ${p.status}`}>
                            {p.status === 'won' ? '命中' : '未中'}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
