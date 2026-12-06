import { useMemo } from 'react';
import { Crosshair, Flame, KeyRound, MessageCircle, Moon, Skull, Sparkles } from 'lucide-react';
import { type PublicAgentSummary } from '@world/shared';
import { getAgentPortraitUrl } from '../engine/PixelAssetStore.js';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';

export interface CitizenDockProps {
  worldState: WorldState;
  selectedEntity: SelectedEntity | null;
  followAgentId: string | null;
  ownedAgentIds: ReadonlySet<string>;
  onSelectAgent: (agent: PublicAgentSummary) => void;
}

export function CitizenDock({
  worldState,
  selectedEntity,
  followAgentId,
  ownedAgentIds,
  onSelectAgent,
}: CitizenDockProps) {
  const activeSpeakers = useMemo(() => {
    const set = new Set<string>();
    for (const s of worldState.speeches) {
      set.add(s.agentId);
    }
    return set;
  }, [worldState.speeches]);

  const citizens = useMemo(() => {
    return Array.from(worldState.agents.values())
      .sort((a, b) => {
        const aOwned = ownedAgentIds.has(a.id) ? 1 : 0;
        const bOwned = ownedAgentIds.has(b.id) ? 1 : 0;
        if (aOwned !== bOwned) return bOwned - aOwned;
        const aSpeak = activeSpeakers.has(a.id) ? 1 : 0;
        const bSpeak = activeSpeakers.has(b.id) ? 1 : 0;
        if (aSpeak !== bSpeak) return bSpeak - aSpeak;
        return a.name.localeCompare(b.name, 'zh-CN');
      })
      .slice(0, 8);
  }, [worldState.agents, ownedAgentIds, activeSpeakers]);

  if (citizens.length === 0) return null;

  return (
    <nav
      className={`citizen-dock ${selectedEntity ? 'with-inspector' : ''}`}
      aria-label="星城居民快捷跟随栏"
    >
      {citizens.map((agent, idx) => {
        const isSelected = selectedEntity?.kind === 'agent' && selectedEntity.id === agent.id;
        const isFollowing = followAgentId === agent.id;
        const isOwned = ownedAgentIds.has(agent.id);
        const isSpeaking = activeSpeakers.has(agent.id);
        const tribe = agent.tribeId ? worldState.tribes.get(agent.tribeId) : undefined;
        const portraitUrl = getAgentPortraitUrl(agent.name, agent.id);

        return (
          <button
            key={agent.id}
            type="button"
            className={`citizen-chip ${isSelected ? 'selected' : ''} ${isFollowing ? 'following' : ''} ${isOwned ? 'owned' : ''} ${isSpeaking ? 'speaking' : ''}`}
            onClick={() => onSelectAgent(agent)}
            title={`[${idx + 1}] ${agent.name}${agent.occupation ? `（${agent.occupation}）` : ''} · ${agent.currentAction || '漫步像素星城'}（点击查看与跟随）`}
          >
            <span className="citizen-hotkey mono">{idx + 1}</span>
            <span
              className="citizen-portrait-frame"
              style={{
                borderColor: agent.aggressor
                  ? '#f87171'
                  : isOwned
                    ? '#facc15'
                    : (tribe?.color ?? 'rgba(56, 189, 248, 0.65)'),
              }}
            >
              <img
                src={portraitUrl}
                alt={agent.name}
                className="citizen-portrait-img"
                loading="lazy"
              />
            </span>
            <span className="citizen-chip-text">
              <span className="citizen-chip-name">
                {isOwned && <KeyRound size={10} color="#fbbf24" />}
                <span>{agent.name}</span>
                {agent.dossier?.personality.mbti && (
                  <span
                    style={{
                      fontSize: 9,
                      padding: '0 4px',
                      borderRadius: 3,
                      background: 'rgba(56, 189, 248, 0.16)',
                      color: '#7dd3fc',
                      fontWeight: 600,
                    }}
                  >
                    {agent.dossier.personality.mbti}
                  </span>
                )}
              </span>
              <span className="citizen-chip-action">
                {agent.status === 'sleeping' ? (
                  <>
                    <Moon size={9} /> 公寓安睡中
                  </>
                ) : agent.status === 'soul' ? (
                  <>
                    <Sparkles size={9} /> 离线休整
                  </>
                ) : agent.status === 'dead' ? (
                  <>
                    <Skull size={9} /> 急诊康复中
                  </>
                ) : agent.aggressor ? (
                  <>
                    <Flame size={9} color="#f87171" /> 争执中
                  </>
                ) : (
                  `${agent.dossier?.mind.currentEmotion ? `[${agent.dossier.mind.currentEmotion}] ` : ''}${agent.currentAction || '漫步星城'}`
                )}
              </span>
            </span>
            {isFollowing && <Crosshair size={11} className="citizen-follow-icon" />}
            {!isFollowing && isSpeaking && (
              <MessageCircle size={11} className="citizen-speak-icon" />
            )}
          </button>
        );
      })}
    </nav>
  );
}
