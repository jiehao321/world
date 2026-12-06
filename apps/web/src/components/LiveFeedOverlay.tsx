import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Feather, MessageSquare, ScrollText } from 'lucide-react';
import { type WorldState } from '../store/worldStore.js';

export interface LiveFeedOverlayProps {
  worldState: WorldState;
  onFlyTo: (x: number, z: number) => void;
}

interface FeedItem {
  id: string;
  kind: 'speech' | 'chronicle';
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
        tag: speaker?.name ?? s.agentName ?? '城邦市民',
        title: `“${s.text}”`,
        x: speaker ? speaker.x : null,
        z: speaker ? speaker.z : null,
      });
    }

    const recentChronicles = worldState.chronicles.slice(-4).reverse();
    for (const c of recentChronicles) {
      if (out.length >= 4) break;
      out.push({
        id: `ch_${c.id}`,
        kind: 'chronicle',
        tag: `第${c.day}日`,
        title: c.title,
        x: c.x ?? null,
        z: c.z ?? null,
      });
    }
    return out.slice(0, 4);
  }, [worldState.speeches, worldState.chronicles, worldState.agents]);

  if (items.length === 0) return null;

  return (
    <section className="live-feed-shell" aria-label="帝国史官实况卷报">
      <button
        type="button"
        className="live-feed-toggle"
        onClick={() => setCollapsed((v) => !v)}
        title={collapsed ? '展开史官速报' : '收起史官速报'}
      >
        <Feather size={11} color="#e5bc66" />
        <span>史官速报</span>
        {collapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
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
                title={hasLoc ? '点击飞往事发地点' : item.title}
              >
                <span className="live-feed-tag">
                  {item.kind === 'speech' ? <MessageSquare size={10} /> : <ScrollText size={10} />}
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
