import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare, ScrollText, Sparkles } from 'lucide-react';
import { type WorldState } from '../store/worldStore.js';

export interface LiveFeedOverlayProps {
  worldState: WorldState;
  onFlyTo: (x: number, z: number) => void;
}

interface FeedItem {
  id: string;
  kind: 'speech' | 'thought' | 'chronicle';
  tag: string;
  title: string;
  x: number | null;
  z: number | null;
}

export function LiveFeedOverlay({ worldState, onFlyTo }: LiveFeedOverlayProps) {
  const [collapsed, setCollapsed] = useState(false);

  const items = useMemo<FeedItem[]>(() => {
    const out: FeedItem[] = [];
    const recentSpeeches = worldState.speeches.slice(-2).reverse();
    for (let i = 0; i < recentSpeeches.length; i += 1) {
      const s = recentSpeeches[i]!;
      const speaker = worldState.agents.get(s.agentId);
      out.push({
        id: `sp_${s.agentId}_${s.tick}_${i}`,
        kind: 'speech',
        tag: `${speaker?.name ?? s.agentName ?? '居民'}${speaker?.dossier?.personality.mbti ? ` · ${speaker.dossier.personality.mbti}` : ''}`,
        title: `“${s.text}”`,
        x: speaker ? speaker.x : null,
        z: speaker ? speaker.z : null,
      });
    }

    // Surface live inner thoughts of awake citizens so observers feel each agent's unique mind!
    const thoughtCandidates = Array.from(worldState.agents.values())
      .filter((a) => a.status === 'awake' && a.dossier?.lastThought)
      .sort(
        (a, b) =>
          (b.dossier?.recentThoughts.slice(-1)[0]?.tick ?? 0) -
          (a.dossier?.recentThoughts.slice(-1)[0]?.tick ?? 0),
      );
    for (const ag of thoughtCandidates.slice(0, 2)) {
      if (out.length >= 4) break;
      if (out.some((x) => x.id.includes(ag.id))) continue;
      out.push({
        id: `th_${ag.id}_${ag.dossier?.recentThoughts.slice(-1)[0]?.tick ?? 0}`,
        kind: 'thought',
        tag: `💭 ${ag.name} · ${ag.dossier?.mind.moodLabel ?? '思考中'}`,
        title: ag.dossier!.lastThought,
        x: ag.x,
        z: ag.z,
      });
    }

    const recentChronicles = worldState.chronicles.slice(-2).reverse();
    for (const c of recentChronicles) {
      if (out.length >= 4) break;
      out.push({
        id: `ch_${c.id}`,
        kind: 'chronicle',
        tag: `第${c.day}日 · 都市快讯`,
        title: c.title,
        x: c.x ?? null,
        z: c.z ?? null,
      });
    }
    return out.slice(0, 4);
  }, [worldState.speeches, worldState.chronicles, worldState.agents]);

  if (items.length === 0) return null;

  return (
    <section className="live-feed-shell" aria-label="街区实况">
      <button
        type="button"
        className="live-feed-toggle"
        onClick={() => setCollapsed((v) => !v)}
        title={collapsed ? '展开街区动态' : '收起街区动态'}
      >
        <Sparkles size={11} color="#38bdf8" />
        <span>街区动态</span>
        {collapsed ? <ChevronDown size={11} /> : <ChevronUp size={11} />}
      </button>

      {!collapsed && (
        <div className="live-feed-list">
          {items.map((item) => {
            const hasLoc = item.x !== null && item.z !== null;
            return (
              <button
                key={item.id}
                type="button"
                className={`live-feed-item ${item.kind}`}
                disabled={!hasLoc}
                onClick={() => {
                  if (item.x !== null && item.z !== null) {
                    onFlyTo(item.x, item.z);
                  }
                }}
                title={hasLoc ? '点击瞬移至事发地' : item.title}
              >
                <span className="live-feed-tag">
                  {item.kind === 'speech' ? <MessageSquare size={9} /> : <ScrollText size={9} />}
                  {item.tag}
                </span>
                <span className="live-feed-title">{item.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
