import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Flag, MapPin, ScrollText, X } from 'lucide-react';
import {
  gridToWorld,
  type ChronicleCategory,
  type ChronicleEntry,
  type LawEntity,
  type TribeEntity,
} from '@world/shared';
import { getChronicles, getLaws, getTribes } from '../lib/api.js';
import { CHRONICLE_CATEGORY_LABELS } from '../lib/labels.js';
import { mergeChronicles, type WorldState } from '../store/worldStore.js';

export interface ChroniclePanelProps {
  worldState: WorldState;
  onClose: () => void;
  onFlyTo: (x: number, z: number) => void;
}

type PanelTab = 'chronicles' | 'tribes' | 'laws';

const ALL_CATEGORIES: readonly ChronicleCategory[] = [
  'birth',
  'build',
  'tribe',
  'law',
  'trade',
  'market',
  'bank',
  'contract',
  'caravan',
  'combat',
  'crime',
  'weather',
  'death',
];

export function ChroniclePanel({ worldState, onClose, onFlyTo }: ChroniclePanelProps) {
  const [tab, setTab] = useState<PanelTab>('chronicles');
  const [categoryFilter, setCategoryFilter] = useState<ChronicleCategory | 'all'>('all');

  const [historyChronicles, setHistoryChronicles] = useState<ChronicleEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const [fetchedTribes, setFetchedTribes] = useState<TribeEntity[] | null>(null);
  const [fetchedLaws, setFetchedLaws] = useState<LawEntity[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async (): Promise<void> => {
      try {
        const [chrRes, trbRes, lawRes] = await Promise.all([
          getChronicles(undefined, 50),
          getTribes(),
          getLaws(),
        ]);
        if (cancelled) return;
        setHistoryChronicles(chrRes.chronicles);
        setNextCursor(chrRes.nextCursor);
        setFetchedTribes(trbRes.tribes);
        setFetchedLaws(lawRes.laws);
      } catch (err: unknown) {
        if (!cancelled) {
          console.warn('[ChroniclePanel] Failed to fetch history:', err);
        }
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  const mergedChronicles = useMemo(
    () => mergeChronicles(worldState.chronicles, historyChronicles, 600),
    [worldState.chronicles, historyChronicles],
  );

  const filteredChronicles = useMemo(() => {
    if (categoryFilter === 'all') return mergedChronicles;
    return mergedChronicles.filter((c) => c.category === categoryFilter);
  }, [mergedChronicles, categoryFilter]);

  const tribesList = useMemo(() => {
    if (worldState.tribes.size > 0) return Array.from(worldState.tribes.values());
    return fetchedTribes ?? [];
  }, [worldState.tribes, fetchedTribes]);

  const lawsList = useMemo(() => {
    if (worldState.laws.size > 0) return Array.from(worldState.laws.values());
    return fetchedLaws ?? [];
  }, [worldState.laws, fetchedLaws]);

  const handleLoadMore = async (): Promise<void> => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getChronicles(nextCursor, 50);
      setHistoryChronicles((prev) => mergeChronicles(prev, res.chronicles, 800));
      setNextCursor(res.nextCursor);
    } catch (err: unknown) {
      console.warn('[ChroniclePanel] Failed to load more chronicles:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  const flyToTribe = (tribe: TribeEntity): void => {
    // Prefer tribe boundary stone, else leader's current location
    for (const s of worldState.structures.values()) {
      if (s.tribeId === tribe.id && s.blueprint === 'boundary_stone') {
        onFlyTo(s.x, s.z);
        onClose();
        return;
      }
    }
    const leader = worldState.agents.get(tribe.leaderId);
    if (leader) {
      onFlyTo(leader.x, leader.z);
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-window modal-wide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <BookOpen size={18} color="#38bdf8" />
            星城城市志 · 都市商会与市政法案
          </h2>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="tab-bar">
            <button
              type="button"
              className={`tab-btn ${tab === 'chronicles' ? 'active' : ''}`}
              onClick={() => setTab('chronicles')}
            >
              <BookOpen size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              城市大事记 ({mergedChronicles.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'tribes' ? 'active' : ''}`}
              onClick={() => setTab('tribes')}
            >
              <Flag size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              都市商会与社团 ({tribesList.length})
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'laws' ? 'active' : ''}`}
              onClick={() => setTab('laws')}
            >
              <ScrollText size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              市政公约与法案 ({lawsList.length})
            </button>
          </div>

          {tab === 'chronicles' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="badge-row">
                <button
                  type="button"
                  className={`btn btn-sm ${categoryFilter === 'all' ? 'btn-active' : ''}`}
                  onClick={() => setCategoryFilter('all')}
                >
                  全部事件
                </button>
                {ALL_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`btn btn-sm ${categoryFilter === cat ? 'btn-active' : ''}`}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    {CHRONICLE_CATEGORY_LABELS[cat]}
                  </button>
                ))}
              </div>

              {filteredChronicles.length === 0 ? (
                <div
                  className="section-card"
                  style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
                >
                  暂无匹配的编年史记录。
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {filteredChronicles.map((entry) => {
                    const hasCoords = entry.x !== undefined && entry.z !== undefined;
                    return (
                      <div
                        key={entry.id}
                        className={`chronicle-item ${hasCoords ? 'clickable' : ''}`}
                        onClick={() => {
                          if (hasCoords) {
                            onFlyTo(entry.x!, entry.z!);
                            onClose();
                          }
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <span className="badge badge-amber">
                              {CHRONICLE_CATEGORY_LABELS[entry.category]}
                            </span>
                            <strong style={{ fontSize: 13 }}>{entry.title}</strong>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                              color: 'var(--text-muted)',
                            }}
                          >
                            <span className="mono">第 {entry.day} 天</span>
                            {hasCoords && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  color: 'var(--accent-amber)',
                                }}
                              >
                                <MapPin size={11} /> 飞往现场
                              </span>
                            )}
                          </div>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {entry.detail}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {nextCursor && (
                <div style={{ textAlign: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {loadingMore ? '加载中...' : '加载更早编年史'}
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'tribes' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {tribesList.length === 0 ? (
                <div
                  className="section-card"
                  style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
                >
                  星城当前暂无居民发起成立民间商会或行业社团。市民可通过自主结社组建都市商会。
                </div>
              ) : (
                tribesList.map((tribe) => {
                  const leaderName = worldState.agents.get(tribe.leaderId)?.name ?? tribe.leaderId;
                  return (
                    <div key={tribe.id} className="section-card">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span
                            style={{
                              width: 14,
                              height: 14,
                              borderRadius: 4,
                              background: tribe.color,
                              display: 'inline-block',
                            }}
                          />
                          <strong style={{ fontSize: 14 }}>{tribe.name}</strong>
                          <span className="badge badge-muted">建于第 {tribe.createdDay} 天</span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => flyToTribe(tribe)}
                        >
                          <MapPin size={12} /> 定位领地
                        </button>
                      </div>
                      <div
                        style={{
                          fontStyle: 'italic',
                          color: 'var(--text-secondary)',
                          fontSize: 12,
                        }}
                      >
                        「{tribe.motto}」
                      </div>
                      <div className="badge-row">
                        <span className="badge badge-amber">首领：{leaderName}</span>
                        <span className="badge">成员：{tribe.members.length} 人</span>
                        <span className="badge">
                          交易税：{(tribe.tradeTaxBps / 100).toFixed(1)}%
                        </span>
                        <span className="badge">成员建造税：{tribe.buildTaxSilver} 银</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === 'laws' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {lawsList.length === 0 ? (
                <div
                  className="section-card"
                  style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
                >
                  星城市政公示屏暂未登记新的市民特别法案。
                </div>
              ) : (
                lawsList.map((law) => {
                  const tribe = law.tribeId ? worldState.tribes.get(law.tribeId) : undefined;
                  const worldPos = gridToWorld(law.gx, law.gz);
                  return (
                    <div key={law.id} className="section-card owner-card">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
                        <div>
                          <strong style={{ fontSize: 14.5, fontFamily: 'var(--font-serif)' }}>
                            《{law.title}》
                          </strong>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            {tribe ? `部落「${tribe.name}」 · ` : '独立石碑 · '}起草者：
                            {law.authorName} · 第 {law.updatedDay} 天
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            onFlyTo(worldPos.x, worldPos.z);
                            onClose();
                          }}
                        >
                          <MapPin size={12} /> 飞往石碑 ({law.gx},{law.gz})
                        </button>
                      </div>
                      <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                        {law.text}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
