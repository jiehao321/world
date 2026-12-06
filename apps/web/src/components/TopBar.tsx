import { useMemo, useState } from 'react';
import {
  BookOpen,
  Cloud,
  CloudRain,
  CloudSnow,
  Compass,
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
  ownedAgentIds: ReadonlySet<string>;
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
  ownedAgentIds,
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
    <header className="top-bar">
      {/* Ultra-Slim Left Ink-Jade Telemetry Pill */}
      <div className="hud-island ink-bar">
        <div className="brand-mark">
          <div className="brand-crest">
            <Compass size={13} />
          </div>
          <div>
            <div className="brand-title">WORLD 荒野纪元</div>
            <div className="brand-subtitle">太南仙坊 · 凡人修仙开放界</div>
          </div>
        </div>

        <div className={`brass-readout mono ${isBlizzard ? 'blizzard-alert' : ''}`}>
          <PhaseIcon size={12} color="#e5c678" />
          <span>
            第{worldTime.day}日 {formatWorldClock(worldTime.hour)}
          </span>
          <span className="hud-sep">·</span>
          <span>{PHASE_LABELS[worldTime.phase]}</span>
          <WeatherIcon size={12} color="#94d2c6" style={{ marginLeft: 3 }} />
          <span>
            {WEATHER_LABELS[worldTime.weather]} {worldTime.ambientTemp.toFixed(0)}°C
          </span>
        </div>

        <div className="roster-anchor">
          <button
            type="button"
            className={`brass-readout brass-readout-btn ${rosterOpen ? 'active' : ''}`}
            onClick={() => setRosterOpen((v) => !v)}
            title="展开诸天修士名册"
          >
            <Users size={12} color="#7be3cf" />
            <span>
              公民 {counts.total}（清醒 {counts.awake}
              {counts.sleeping > 0 ? ` / 打坐 ${counts.sleeping}` : ''}
              {counts.soul > 0 ? ` / 元神 ${counts.soul}` : ''}）
            </span>
          </button>

          {rosterOpen && (
            <div className="roster-dropdown ink-panel">
              <div className="roster-dropdown-head">
                <span>诸天修士名录 ({sortedAgents.length})</span>
                <span>点选附体观战</span>
              </div>
              {sortedAgents.length === 0 ? (
                <div style={{ padding: 12, textAlign: 'center', color: 'var(--text-muted)' }}>
                  暂无修士记录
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
                          {isOwned && <KeyRound size={11} color="#e6c46a" />}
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
                        气血 {Math.round(agent.hp)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        <span className="ws-badge" title={`世界同步链路：${WS_STATUS_LABEL[wsStatus]}`}>
          <span className={`ws-dot ${wsStatus}`} />
          <span>{WS_STATUS_LABEL[wsStatus]}</span>
        </span>
      </div>

      {/* Ultra-Slim Right World Action Strip */}
      <div className="hud-island ink-bar">
        <button
          type="button"
          className="btn-imperial"
          onClick={onResetCamera}
          title="回到太南仙坊山门第一视角"
        >
          <RotateCcw size={12} />
          <span>山门</span>
        </button>

        <button type="button" className="btn-imperial" onClick={onOpenMarkets}>
          <Landmark size={12} />
          <span>万宝楼</span>
        </button>

        <button type="button" className="btn-imperial" onClick={onOpenChronicles}>
          <BookOpen size={12} />
          <span>天道志</span>
        </button>

        <button type="button" className="btn-imperial" onClick={onOpenExternalConnect}>
          <Plug size={12} />
          <span>外接灵枢</span>
        </button>

        <button type="button" className="btn-imperial-gold" onClick={onOpenCreateAgent}>
          <UserPlus size={12} />
          <span>降临新修</span>
        </button>
      </div>
    </header>
  );
}
