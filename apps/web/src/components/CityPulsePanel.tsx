import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Crown,
  Flame,
  MapPin,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { type CityPulseSnapshot } from '@world/shared';
import { getCityPulse } from '../lib/api.js';
import { PHASE_LABELS, WEATHER_LABELS } from '../lib/labels.js';
import { formatWorldClock } from '../store/worldStore.js';

export interface CityPulsePanelProps {
  initialPulse: CityPulseSnapshot | null;
  onClose: () => void;
  onFlyTo: (x: number, z: number) => void;
  onSelectAgentById: (agentId: string) => void;
}

export function CityPulsePanel({
  initialPulse,
  onClose,
  onFlyTo,
  onSelectAgentById,
}: CityPulsePanelProps) {
  const [pulse, setPulse] = useState<CityPulseSnapshot | null>(initialPulse);
  const [loading, setLoading] = useState(initialPulse === null);
  const [error, setError] = useState<string | null>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const resp = await getCityPulse();
      setPulse(resp.pulse);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '拉取星城风云数据失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const eventToneClass =
    pulse?.headlineEvent.kind === 'alert'
      ? 'alert'
      : pulse?.headlineEvent.kind === 'festival'
        ? 'festival'
        : 'boom';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel ink-panel city-pulse-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="星城风云榜与今日都市头条"
      >
        <div className="modal-header">
          <div>
            <h2 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Trophy size={18} color="#facc15" />
              <span>星城风云 · 都市头条与影响力总榜</span>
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

        <div className="modal-body city-pulse-body">
          {error && <div className="form-error">{error}</div>}
          {!pulse && loading && <div className="pulse-loading">正在同步星城实时脉搏…</div>}

          {pulse && (
            <>
              {/* Top Hero Row: Daily City Headline Event + Current Mayor */}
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
                    <span>现任星城市长（实时公开影响力 #1）</span>
                  </div>
                  {pulse.mayor ? (
                    <>
                      <div className="pulse-mayor-name">{pulse.mayor.name}</div>
                      <div className="pulse-mayor-sub">
                        <span>{pulse.mayor.archetype}</span>
                        {pulse.mayor.tribeName && <span> · {pulse.mayor.tribeName}</span>}
                      </div>
                      <div className="pulse-mayor-score mono">
                        影响力 {pulse.mayor.influenceScore}
                      </div>
                      <button
                        type="button"
                        className="btn-imperial-gold"
                        style={{ marginTop: 8 }}
                        onClick={() => {
                          onSelectAgentById(pulse.mayor!.agentId);
                          onClose();
                        }}
                      >
                        <span>前往拜访市长</span>
                      </button>
                    </>
                  ) : (
                    <div className="pulse-mayor-sub">市长席位虚位以待</div>
                  )}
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
                        {row.archetype} · 位于 {row.districtName} · 名下产业 {row.structuresOwned}{' '}
                        处（商业 {row.commerceStructures}）· 声望{' '}
                        {row.reputation >= 0 ? `+${row.reputation}` : row.reputation}
                      </div>
                    </div>
                    <span className="pulse-rank-score mono">{row.influenceScore}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
