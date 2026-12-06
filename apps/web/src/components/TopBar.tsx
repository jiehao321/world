import { useMemo, useState } from 'react';
import {
  BookOpen,
  Cloud,
  CloudRain,
  CloudSnow,
  Crosshair,
  Crown,
  KeyRound,
  Landmark,
  Moon,
  Plug,
  RotateCcw,
  Sun,
  Sunrise,
  Sunset,
  UserPlus,
  Users,
} from 'lucide-react';
import { type PublicAgentSummary } from '@world/shared';
import { PHASE_LABELS, STATUS_LABELS, WEATHER_LABELS } from '../lib/labels.js';
import { type WsConnectionStatus } from '../lib/wsClient.js';
import { formatWorldClock, getCitizenCounts, type WorldState } from '../store/worldStore.js';

export interface TopBarProps {
  worldState: WorldState;
  wsStatus: WsConnectionStatus;
  followAgentId: string | null;
  selectedAgentId: string | null;
  ownedAgentIds: ReadonlySet<string>;
  onToggleFollow: () => void;
  onResetCamera: () => void;
  onSelectAgent: (agent: PublicAgentSummary) => void;
  onOpenCreateAgent: () => void;
  onOpenExternalConnect: () => void;
  onOpenMarkets: () => void;
  onOpenChronicles: () => void;
}

const WS_STATUS_LABEL: Record<WsConnectionStatus, string> = {
  connected: '实时同步',
  connecting: '联接中',
  reconnecting: '重连中',
  disconnected: '离线',
};

export function TopBar({
  worldState,
  wsStatus,
  followAgentId,
  selectedAgentId,
  ownedAgentIds,
  onToggleFollow,
  onResetCamera,
  onSelectAgent,
  onOpenCreateAgent,
  onOpenExternalConnect,
  onOpenMarkets,
  onOpenChronicles,
}: TopBarProps) {
  const [rosterOpen, setRosterOpen] = useState(false);

  const counts = useMemo(() => getCitizenCounts(worldState.agents), [worldState.agents]);
  const sortedAgents = useMemo(() => {
    return Array.from(worldState.agents.values()).sort((a, b) => {
      const aOwned = ownedAgentIds.has(a.id) ? 1 : 0;
      const bOwned = ownedAgentIds.has(b.id) ? 1 : 0;
      if (aOwned !== bOwned) return bOwned - aOwned;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [worldState.agents, ownedAgentIds]);

  const { worldTime } = worldState;
  const isBlizzard = worldTime.weather === 'blizzard';
  const structureCount = worldState.structures.size;
  const tribeCount = worldState.tribes.size;

  const PhaseIcon =
    worldTime.phase === 'dawn'
      ? Sunrise
      : worldTime.phase === 'day'
        ? Sun
        : worldTime.phase === 'dusk'
          ? Sunset
          : Moon;

  const WeatherIcon =
    worldTime.weather === 'blizzard'
      ? CloudSnow
      : worldTime.weather === 'rain'
        ? CloudRain
        : worldTime.weather === 'cloudy'
          ? Cloud
          : Sun;

  return (
    <header className="top-bar">
      {/* Left Imperial Seal & Chronicle Astrolabe Plaque */}
      <div className="hud-island imperial-frame">
        <div className="brand-mark">
          <div className="brand-crest">
            <Crown size={15} />
          </div>
          <div>
            <div className="brand-title">WORLD 荒野纪元</div>
            <div className="brand-subtitle">河津自由城邦 · {worldState.continentId}</div>
          </div>
        </div>

        <div className={`brass-readout mono ${isBlizzard ? 'blizzard-alert' : ''}`}>
          <PhaseIcon size={13} color="#e5bc66" />
          <span>
            第 {worldTime.day} 日 {formatWorldClock(worldTime.hour)}
          </span>
          <span className="hud-sep">·</span>
          <span>{PHASE_LABELS[worldTime.phase]}</span>
          <WeatherIcon size={13} color="#d6c5a3" style={{ marginLeft: 3 }} />
          <span>
            {WEATHER_LABELS[worldTime.weather]} {worldTime.ambientTemp.toFixed(0)}°C
          </span>
          {isBlizzard && <strong style={{ marginLeft: 3 }}>⚠ 极寒</strong>}
        </div>

        <div className="roster-anchor">
          <button
            type="button"
            className={`brass-readout brass-readout-btn ${rosterOpen ? 'active' : ''}`}
            onClick={() => setRosterOpen((v) => !v)}
            title="展开城邦居民名册"
          >
            <Users size={13} color="#e5bc66" />
            <span>
              公民 {counts.total}（清醒 {counts.awake}
              {counts.sleeping > 0 ? ` / 安寝 ${counts.sleeping}` : ''}
              {counts.soul > 0 ? ` / 魂魄 ${counts.soul}` : ''}
              {counts.dead > 0 ? ` / 重伤 ${counts.dead}` : ''}）
            </span>
          </button>

          {rosterOpen && (
            <div className="roster-dropdown parchment-panel">
              <div className="roster-dropdown-head">
                <span>城邦居民花名册 ({sortedAgents.length})</span>
                <span>点选巡视</span>
              </div>
              {sortedAgents.length === 0 ? (
                <div style={{ padding: 12, textAlign: 'center', color: 'var(--text-muted)' }}>
                  暂无公民记录
                </div>
              ) : (
                sortedAgents.map((agent) => {
                  const isOwned = ownedAgentIds.has(agent.id);
                  const tribe = agent.tribeId ? worldState.tribes.get(agent.tribeId) : undefined;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      className={`roster-item ${isOwned ? 'owned' : ''}`}
                      onClick={() => {
                        onSelectAgent(agent);
                        setRosterOpen(false);
                      }}
                    >
                      <div>
                        <div className="roster-item-name">
                          {tribe && (
                            <span className="tribe-dot" style={{ background: tribe.color }} />
                          )}
                          {isOwned && <KeyRound size={11} color="#9e6215" />}
                          <span>{agent.name}</span>
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                          {agent.currentAction || STATUS_LABELS[agent.status]}
                        </div>
                      </div>
                      <span
                        className={`badge ${
                          agent.status === 'awake'
                            ? 'badge-emerald'
                            : agent.status === 'soul'
                              ? 'badge-cyan'
                              : agent.status === 'dead'
                                ? 'badge-crimson'
                                : 'badge-muted'
                        }`}
                      >
                        HP {Math.round(agent.hp)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        <div className="brass-readout" title="城邦建筑与邦联势力概览">
          <Landmark size={12} color="#e5bc66" />
          <span>
            建筑 {structureCount} · 阵营 {tribeCount}
          </span>
        </div>

        <span className="ws-badge" title={`实况链路：${WS_STATUS_LABEL[wsStatus]}`}>
          <span className={`ws-dot ${wsStatus}`} />
          <span>{WS_STATUS_LABEL[wsStatus]}</span>
        </span>
      </div>

      {/* Right Imperial Chancellery Controls */}
      <div className="hud-island imperial-frame">
        <div className="cam-seg">
          <button
            type="button"
            className={`cam-seg-btn ${!followAgentId ? 'active' : ''}`}
            onClick={() => {
              if (followAgentId) onToggleFollow();
            }}
            title="自由俯瞰城邦"
          >
            俯瞰
          </button>
          <button
            type="button"
            className={`cam-seg-btn ${followAgentId ? 'active' : ''}`}
            disabled={!selectedAgentId && !followAgentId}
            onClick={onToggleFollow}
            title={selectedAgentId ? '跟随选中市民' : '请先点选一位市民'}
          >
            <Crosshair size={12} />
            <span>追随</span>
          </button>
          <button
            type="button"
            className="cam-seg-btn"
            onClick={onResetCamera}
            title="回到河津广场全景"
          >
            <RotateCcw size={12} />
          </button>
        </div>

        <button type="button" className="btn-imperial" onClick={onOpenMarkets}>
          <Landmark size={13} />
          <span>皇室市集</span>
        </button>

        <button type="button" className="btn-imperial" onClick={onOpenChronicles}>
          <BookOpen size={13} />
          <span>编年史</span>
        </button>

        <button type="button" className="btn-imperial" onClick={onOpenExternalConnect}>
          <Plug size={13} />
          <span>外接使节</span>
        </button>

        <button type="button" className="btn-imperial-gold" onClick={onOpenCreateAgent}>
          <UserPlus size={13} />
          <span>创建我的 Agent</span>
        </button>
      </div>
    </header>
  );
}
