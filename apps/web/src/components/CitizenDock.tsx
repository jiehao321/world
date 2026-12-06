import { useMemo } from 'react';
import { Crosshair, Flame, KeyRound, MessageCircle, Moon, Skull, Sparkles } from 'lucide-react';
import { type PublicAgentSummary } from '@world/shared';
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
      aria-label="修士快捷观战栏"
    >
      {citizens.map((agent, idx) => {
        const isSelected = selectedEntity?.kind === 'agent' && selectedEntity.id === agent.id;
        const isFollowing = followAgentId === agent.id;
        const isOwned = ownedAgentIds.has(agent.id);
        const isSpeaking = activeSpeakers.has(agent.id);
        const tribe = agent.tribeId ? worldState.tribes.get(agent.tribeId) : undefined;

        return (
          <button
            key={agent.id}
            type="button"
            className={`citizen-chip ${isSelected ? 'selected' : ''} ${isFollowing ? 'following' : ''} ${isOwned ? 'owned' : ''}`}
            onClick={() => onSelectAgent(agent)}
            title={`[${idx + 1}] ${agent.name} · ${agent.currentAction || '游历修仙界'}（点击进入越肩观战 / 按 V 切第一人称）`}
          >
            <span className="citizen-hotkey mono">{idx + 1}</span>
            <span
              className="citizen-avatar-dot"
              style={{
                background: `linear-gradient(135deg, ${agent.appearance.outfitColor} 48%, ${agent.appearance.cloakColor} 52%)`,
                borderColor: tribe?.color ?? 'rgba(123, 227, 207, 0.5)',
              }}
            >
              <span
                className="citizen-avatar-head"
                style={{ background: agent.appearance.skinColor }}
              />
            </span>
            <span className="citizen-chip-text">
              <span className="citizen-chip-name">
                {isOwned && <KeyRound size={10} color="#f5d078" />}
                <span>{agent.name}</span>
              </span>
              <span className="citizen-chip-action">
                {agent.status === 'sleeping' ? (
                  <>
                    <Moon size={9} /> 打坐
                  </>
                ) : agent.status === 'soul' ? (
                  <>
                    <Sparkles size={9} /> 元神
                  </>
                ) : agent.status === 'dead' ? (
                  <>
                    <Skull size={9} /> 重伤
                  </>
                ) : agent.aggressor ? (
                  <>
                    <Flame size={9} color="#f87171" /> 斗法
                  </>
                ) : (
                  agent.currentAction || '游历中'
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
