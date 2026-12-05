import { useMemo, useState } from 'react';
import {
  BookOpen,
  Cloud,
  CloudRain,
  CloudSnow,
  Compass,
  Crosshair,
  KeyRound,
  Moon,
  Plug,
  RotateCcw,
  Sun,
  Sunrise,
  Sunset,
  TrendingUp,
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
  connecting: '连接中',
  reconnecting: '断线重连',
  disconnected: '未连接',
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
    <header className="top-bar glass-panel">
      <div className="top-bar-group">
        <div className="brand-mark">
          <div className="brand-crest">
            <Compass size={17} />
          </div>
          <div>
            <div className="brand-title">WORLD 荒野纪元</div>
            <div className="brand-subtitle">{worldState.continentId}</div>
          </div>
        </div>

        {/* World Time, Weather & Ambient Temp */}
        <div className={`hud-pill mono ${isBlizzard ? 'blizzard-alert' : ''}`}>
          <PhaseIcon size={14} />
          <span>
            第 {worldTime.day} 天 {formatWorldClock(worldTime.hour)}
          </span>
          <span style={{ opacity: 0.7 }}>· {PHASE_LABELS[worldTime.phase]}</span>
          <WeatherIcon size={14} style={{ marginLeft: 4 }} />
          <span>
            {WEATHER_LABELS[worldTime.weather]} {worldTime.ambientTemp.toFixed(0)}°C
          </span>
          {isBlizzard && <strong style={{ marginLeft: 2 }}>⚠ 极寒警报</strong>}
        </div>

        {/* Citizen Population & Quick Locator */}
        <div className="roster-anchor">
          <button
            type="button"
            className={`hud-pill ${rosterOpen ? 'btn-active' : ''}`}
            style={{ cursor: 'pointer' }}
            onClick={() => setRosterOpen((v) => !v)}
            title="查看并定位在线公民"
          >
            <Users size={13} />
            <span>
              公民 {counts.total}（清醒 {counts.awake} / 沉睡 {counts.sleeping}
              {counts.soul > 0 ? ` / 魂魄 ${counts.soul}` : ''}
              {counts.dead > 0 ? ` / 重伤 ${counts.dead}` : ''}）
            </span>
          </button>

          {rosterOpen && (
            <div className="roster-dropdown glass-panel">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '4px 6px',
                  fontSize: 11,
                  color: 'var(--text-secondary)',
                }}
              >
                <span>荒野公民名录 ({sortedAgents.length})</span>
                <span>点击飞往</span>
              </div>
              {sortedAgents.length === 0 ? (
                <div style={{ padding: 12, textAlign: 'center', color: 'var(--text-muted)' }}>
                  暂无公民数据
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
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <span
                          className="legend-dot"
                          style={{ background: tribe?.color ?? agent.appearance.cloakColor }}
                        />
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          <div
                            style={{
                              fontWeight: 600,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                            }}
                          >
                            {isOwned && <KeyRound size={11} color="#e6a84c" />}
                            <span>{agent.name}</span>
                          </div>
                          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                            {STATUS_LABELS[agent.status]} · HP {Math.round(agent.hp)}/{agent.maxHp}
                          </div>
                        </div>
                      </div>
                      <span className="badge badge-muted" style={{ fontSize: 10 }}>
                        {tribe ? tribe.name : '独行'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* WS Live Status & Delay */}
        <div className="hud-pill" title="Observer WebSocket 状态">
          <span className={`ws-dot ${wsStatus}`} />
          <span>{WS_STATUS_LABEL[wsStatus]}</span>
          {worldState.delaySec > 0 && (
            <span style={{ color: 'var(--accent-amber)', fontSize: 11 }}>
              · 延迟 {worldState.delaySec}s
            </span>
          )}
        </div>
      </div>

      {/* Camera & Modal Controls */}
      <div className="top-bar-group">
        <div className="segmented-group" role="group" aria-label="相机模式">
          <button
            type="button"
            className={`btn ${followAgentId === null ? 'btn-active' : ''}`}
            onClick={() => {
              if (followAgentId !== null) onToggleFollow();
            }}
            title="自由轨道视角 (WASD / 拖拽)"
          >
            自由视角
          </button>
          <button
            type="button"
            className={`btn ${followAgentId !== null ? 'btn-active' : ''}`}
            disabled={selectedAgentId === null && followAgentId === null}
            onClick={onToggleFollow}
            title="锁定跟随当前选中的公民"
          >
            <Crosshair size={12} />
            跟随目标
          </button>
          <button type="button" className="btn" onClick={onResetCamera} title="重置俯瞰视角">
            <RotateCcw size={12} />
            重置
          </button>
        </div>

        <button type="button" className="btn" onClick={onOpenMarkets}>
          <TrendingUp size={13} />
          全球行情
        </button>

        <button type="button" className="btn" onClick={onOpenChronicles}>
          <BookOpen size={13} />
          编年史与法典
        </button>

        <button type="button" className="btn" onClick={onOpenExternalConnect}>
          <Plug size={13} />
          外部接入 / MCP
        </button>

        <button type="button" className="btn btn-primary" onClick={onOpenCreateAgent}>
          <UserPlus size={14} />
          创建我的 Agent
        </button>
      </div>
    </header>
  );
}
