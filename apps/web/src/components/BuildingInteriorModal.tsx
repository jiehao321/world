import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Briefcase,
  Building2,
  Clock,
  DoorOpen,
  ExternalLink,
  HeartPulse,
  Home,
  MapPin,
  MessageCircle,
  Scale,
  ScrollText,
  Send,
  SlidersHorizontal,
  Sparkles,
  Store,
  Thermometer,
  TrainFront,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import {
  CITY_DISTRICT_NAMES,
  ITEM_META,
  STAR_CITY_METRO_STATIONS,
  getBlueprint,
  getCityBuildingById,
  parseDynamicStructureId,
  synthesizeLiveStructureBuildingSpec,
  type CityPulseSnapshot,
  type PublicAgentSummary,
  type PublicStructureSummary,
} from '@world/shared';
import { getAgentPortraitUrl, type SpriteDirection } from '../engine/PixelAssetStore.js';
import {
  INDOOR_STAGE_H,
  INDOOR_STAGE_W,
  clampIndoorWalkTarget,
  computeOccupantIndoorSlot,
  renderHd2dBuildingInterior,
} from '../engine/InteriorRenderer.js';
import { worldToGridFloat } from '../engine/CityLayout.js';
import { type WorldState } from '../store/worldStore.js';

export interface IndoorChatExchange {
  id: string;
  speaker: string;
  isSelf: boolean;
  text: string;
  gossipHint?: string;
}

export interface BuildingInteriorModalProps {
  buildingId: string;
  linkedStructureId: string | null;
  worldState: WorldState;
  cityPulse: CityPulseSnapshot | null;
  visitorMode: boolean;
  visitorName: string;
  onClose: () => void;
  onSelectAgent: (agent: PublicAgentSummary) => void;
  onSwitchBuilding?: (buildingId: string, linkedStructureId?: string | null) => void;
  onInspectStructure?: (structureId: string) => void;
  onOpenMarkets: () => void;
  onOpenPulse: () => void;
  onOpenChronicles: () => void;
  onMetroTravel: (gx: number, gz: number, stationName: string) => void;
  onTalkToAgent?: (agent: PublicAgentSummary) => void;
  onIndoorChat?: (
    agent: PublicAgentSummary,
    message: string,
    buildingId: string,
    buildingName: string,
  ) => Promise<{ reply: string; gossipHint?: string } | null>;
  onToast: (message: string) => void;
}

const ROOM_W = INDOOR_STAGE_W;
const ROOM_H = INDOOR_STAGE_H;

const INDOOR_QUICK_PROMPTS = [
  '你好！你平时在这儿做什么工作？',
  '你家住在哪栋楼呀？',
  '你在星城和谁关系最好？',
  '今天城里有什么新鲜八卦？',
] as const;

export function BuildingInteriorModal({
  buildingId,
  linkedStructureId,
  worldState,
  cityPulse,
  visitorName,
  onClose,
  onSelectAgent,
  onSwitchBuilding,
  onInspectStructure,
  onOpenMarkets,
  onOpenPulse,
  onOpenChronicles,
  onMetroTravel,
  onIndoorChat,
  onToast,
}: BuildingInteriorModalProps) {
  const dynStructId = parseDynamicStructureId(buildingId);
  const spec = useMemo(() => {
    const staticSpec = getCityBuildingById(buildingId);
    if (staticSpec) return staticSpec;
    if (dynStructId) {
      const st = worldState.structures.get(dynStructId);
      if (st) return synthesizeLiveStructureBuildingSpec(st);
    }
    return undefined;
  }, [buildingId, dynStructId, worldState.structures]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const elapsedRef = useRef(0);
  const visitorRef = useRef<{
    x: number;
    y: number;
    destX: number;
    destY: number;
    dir: SpriteDirection;
    walking: boolean;
    phase: number;
  }>({
    x: 360,
    y: 296,
    destX: 360,
    destY: 296,
    dir: 'up',
    walking: false,
    phase: 0,
  });

  useEffect(() => {
    visitorRef.current.x = 360;
    visitorRef.current.y = 296;
    visitorRef.current.destX = 360;
    visitorRef.current.destY = 296;
    visitorRef.current.dir = 'up';
    visitorRef.current.walking = false;
  }, [buildingId]);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [chatTargetId, setChatTargetId] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatHistory, setChatHistory] = useState<IndoorChatExchange[]>([]);
  const [roomBubbles, setRoomBubbles] = useState<Map<string, string>>(() => new Map());

  const linkedStructure: PublicStructureSummary | null = useMemo(() => {
    if (linkedStructureId) {
      return worldState.structures.get(linkedStructureId) ?? null;
    }
    if (dynStructId) {
      return worldState.structures.get(dynStructId) ?? null;
    }
    if (!spec) return null;
    for (const s of worldState.structures.values()) {
      if (Math.hypot(s.gx + 0.5 - spec.gx, s.gz + 0.85 - spec.gz) <= 1.6) {
        return s;
      }
    }
    return null;
  }, [linkedStructureId, dynStructId, spec, worldState.structures]);

  // Real AI citizens currently inside (`insideBuildingId === spec.id`) or right outside this venue!
  const occupants = useMemo(() => {
    if (!spec) return [];
    const gridSize = worldState.terrain?.gridSize ?? 64;
    const result: PublicAgentSummary[] = [];
    for (const a of worldState.agents.values()) {
      if (a.insideBuildingId === spec.id) {
        result.push(a);
        continue;
      }
      const { gx, gz } = worldToGridFloat(a.x, a.z, gridSize);
      if (Math.hypot(gx - spec.gx, gz - spec.gz) <= 5.2) {
        result.push(a);
      }
    }
    result.sort((a, b) => {
      const aIn = a.insideBuildingId === spec.id ? 1 : 0;
      const bIn = b.insideBuildingId === spec.id ? 1 : 0;
      return bIn - aIn;
    });
    return result;
  }, [spec, worldState.agents, worldState.terrain?.gridSize]);

  // Registered Residents (for homes/apartments) & Permanent Staff (for workplaces/landmarks)!
  const registeredAffiliates = useMemo(() => {
    if (!spec) return { residents: [] as PublicAgentSummary[], staff: [] as PublicAgentSummary[] };
    const residents: PublicAgentSummary[] = [];
    const staff: PublicAgentSummary[] = [];
    for (const a of worldState.agents.values()) {
      if (
        a.homeBuildingId === spec.id ||
        (dynStructId && linkedStructure?.ownerId === a.id && spec.category === 'residence')
      ) {
        residents.push(a);
      }
      if (
        a.workBuildingId === spec.id ||
        (dynStructId && linkedStructure?.ownerId === a.id && spec.category !== 'residence')
      ) {
        staff.push(a);
      }
    }
    return { residents, staff };
  }, [spec, worldState.agents, dynStructId, linkedStructure]);

  // Auto-select first occupant for quick indoor chat when entering a populated room
  useEffect(() => {
    if (occupants.length > 0) {
      setChatTargetId((prev) =>
        prev && occupants.some((o) => o.id === prev) ? prev : occupants[0]!.id,
      );
    } else {
      setChatTargetId(null);
    }
  }, [buildingId, occupants]);

  const activeChatAgent = useMemo(
    () => (chatTargetId ? (worldState.agents.get(chatTargetId) ?? null) : null),
    [chatTargetId, worldState.agents],
  );

  // Shop listings relevant to dining/commerce venues
  const relevantShopListings = useMemo(() => {
    if (linkedStructure?.shopListings && linkedStructure.shopListings.length > 0) {
      return linkedStructure.shopListings;
    }
    for (const s of worldState.structures.values()) {
      if (s.blueprint === 'shop_stall' && s.shopListings && s.shopListings.length > 0) {
        return s.shopListings;
      }
    }
    return [];
  }, [linkedStructure, worldState.structures]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Live 60fps interactive interior room canvas loop
  useEffect(() => {
    if (!spec) return;
    let rafId = 0;
    let lastMs = performance.now();
    let elapsed = 0;

    const tick = (nowMs: number): void => {
      rafId = window.requestAnimationFrame(tick);
      const dt = Math.min(0.06, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      elapsed += dt;
      elapsedRef.current = elapsed;

      const v = visitorRef.current;
      const dx = v.destX - v.x;
      const dz = v.destY - v.y;
      const dist = Math.hypot(dx, dz);
      if (dist > 2) {
        const step = Math.min(dist, 145 * dt);
        v.x += (dx / dist) * step;
        v.y += (dz / dist) * step;
        v.dir =
          Math.abs(dx) >= Math.abs(dz) ? (dx >= 0 ? 'right' : 'left') : dz >= 0 ? 'down' : 'up';
        v.walking = true;
        v.phase += dt * 9;
      } else {
        v.walking = false;
      }

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (ctx) {
        renderHd2dBuildingInterior({
          ctx,
          spec,
          phase: worldState.worldTime.phase,
          occupants,
          speeches: worldState.speeches,
          visitorPos: v,
          visitorName,
          activeChatAgentId: chatTargetId,
          roomBubbles,
          elapsedSec: elapsed,
        });
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [spec, worldState, occupants, visitorName, chatTargetId, roomBubbles]);

  if (!spec) return null;

  const indoorTemp = Math.round(worldState.worldTime.ambientTemp + spec.interior.warmthBonus);
  const allAgents = Array.from(worldState.agents.values());
  const allLaws = Array.from(worldState.laws.values());
  const recentMarketTicks = worldState.marketTicks.slice(-6).reverse();
  const linkedBp = linkedStructure ? getBlueprint(linkedStructure.blueprint) : null;

  const submitIndoorChat = async (
    rawMsg: string,
    targetOverride?: PublicAgentSummary,
  ): Promise<void> => {
    const target = targetOverride ?? activeChatAgent;
    const trimmed = rawMsg.trim();
    if (!target || !trimmed || chatBusy || !onIndoorChat) return;
    setChatInput('');
    setChatBusy(true);
    setChatHistory((prev) => [
      ...prev.slice(-6),
      { id: `u_${Date.now()}`, speaker: visitorName || '星城访客', isSelf: true, text: trimmed },
    ]);
    setRoomBubbles((prev) => {
      const next = new Map(prev);
      next.set('__visitor__', trimmed);
      return next;
    });

    try {
      const out = await onIndoorChat(target, trimmed, spec.id, spec.name);
      if (out) {
        setChatHistory((prev) => [
          ...prev.slice(-6),
          {
            id: `a_${Date.now()}`,
            speaker: target.name,
            isSelf: false,
            text: out.reply,
            ...(out.gossipHint ? { gossipHint: out.gossipHint } : {}),
          },
        ]);
        setRoomBubbles((prev) => {
          const next = new Map(prev);
          next.set(target.id, out.reply);
          return next;
        });
      }
    } finally {
      setChatBusy(false);
    }
  };

  const handleRoomClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * ROOM_W;
    const ry = ((e.clientY - rect.top) / Math.max(1, rect.height)) * ROOM_H;

    // Check if the player clicked directly on one of the indoor AI citizens!
    const visibleOcc = occupants.slice(0, 6);
    for (let i = 0; i < visibleOcc.length; i += 1) {
      const slot = computeOccupantIndoorSlot(spec, i, elapsedRef.current);
      if (Math.abs(rx - slot.x) <= 26 && ry >= slot.y - 42 && ry <= slot.y + 18) {
        const picked = visibleOcc[i]!;
        setChatTargetId(picked.id);
        const clamped = clampIndoorWalkTarget(spec, slot.x, slot.y + 28);
        visitorRef.current.destX = clamped.x;
        visitorRef.current.destY = clamped.y;
        return;
      }
    }

    const clamped = clampIndoorWalkTarget(spec, rx, ry);
    visitorRef.current.destX = clamped.x;
    visitorRef.current.destY = clamped.y;
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${spec.name} 室内空间`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="interior-modal glass-panel">
        {/* Header Bar */}
        <div className="interior-header">
          <div className="interior-title-wrap">
            <Building2 size={18} color={spec.interior.accentColor} />
            <div>
              <div className="interior-title-row">
                <h2>{spec.name}</h2>
                <span className="badge badge-cyan">{CITY_DISTRICT_NAMES[spec.districtId]}</span>
                <span className="badge badge-amber">
                  <Thermometer size={10} /> 室内 {indoorTemp}°C (+{spec.interior.warmthBonus}°C
                  暖气)
                </span>
                <span className="badge badge-muted">
                  <Clock size={10} /> {spec.interior.openingHours}
                </span>
              </div>
              <p className="interior-tagline">{spec.interior.tagline}</p>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            {linkedStructure && onInspectStructure && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  onClose();
                  onInspectStructure(linkedStructure.id);
                }}
                title="查看该建筑底层权属、锁具与主人设施控制"
              >
                <SlidersHorizontal size={12} />
                <span>设施详情</span>
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onClose}>
              <DoorOpen size={13} />
              <span>走出大门</span>
            </button>
            <button type="button" className="btn btn-sm btn-icon" onClick={onClose} title="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Interactive 2.5D Pixel Cutaway Room Canvas */}
        <div className="interior-canvas-stage">
          <canvas
            ref={canvasRef}
            width={ROOM_W}
            height={ROOM_H}
            className="interior-room-canvas"
            onClick={handleRoomClick}
            title="点击室内地板任意位置即可在建筑内自由走动"
          />
          <div className="interior-stage-hint">
            <span>点击室内地板即可在房间内自由走动</span>
            <span>·</span>
            <span>
              当前室内/门前居民：<strong>{occupants.length}</strong> 位
            </span>
          </div>
        </div>

        {/* Live Venue Services + Occupants Grid */}
        <div className="interior-body-grid">
          {/* Left Column: Live Functional Venue Module */}
          <div className="interior-main-col">
            {/* Interactive Visitor Action Strip */}
            <div className="interior-action-bar">
              <div className="interior-service-tags">
                {spec.interior.services.map((srv) => (
                  <span key={srv} className="badge badge-muted">
                    {srv}
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  setActionMessage(spec.interior.visitorActionToast);
                  onToast(spec.interior.visitorActionToast);
                }}
              >
                <Sparkles size={12} />
                <span>{spec.interior.visitorActionLabel}</span>
              </button>
            </div>

            {actionMessage && (
              <div className="interior-feedback-banner">
                <Sparkles size={13} color="#fde047" />
                <span>{actionMessage}</span>
              </div>
            )}

            {/* REGISTERED HOUSEHOLD / STAFF DIRECTORY (True Urban Society Identity!) */}
            {(registeredAffiliates.residents.length > 0 ||
              registeredAffiliates.staff.length > 0) && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    {spec.category === 'residence' ? (
                      <>
                        <Home size={13} color="#fbbf24" /> 房产登记住户名录
                      </>
                    ) : (
                      <>
                        <Briefcase size={13} color="#38bdf8" /> 机构常驻主理人与职员
                      </>
                    )}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {(spec.category === 'residence'
                    ? registeredAffiliates.residents
                    : registeredAffiliates.staff
                  ).map((person) => {
                    const isHere = person.insideBuildingId === spec.id;
                    const curB = person.insideBuildingId
                      ? getCityBuildingById(person.insideBuildingId)
                      : undefined;
                    return (
                      <div key={person.id} className="interior-occupant-card">
                        <img
                          src={getAgentPortraitUrl(person.name, person.id)}
                          alt={person.name}
                          className="roster-avatar"
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <strong style={{ fontSize: 12 }}>{person.name}</strong>
                            <span className={`badge ${isHere ? 'badge-emerald' : 'badge-muted'}`}>
                              {isHere ? '当前在内' : curB ? `在${curB.name}` : '外出街区中'}
                            </span>
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                            {person.occupation ?? '星城居民'} ·{' '}
                            {person.currentAction || '日常活动中'}
                          </div>
                        </div>
                        {isHere ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => setChatTargetId(person.id)}
                          >
                            <MessageCircle size={11} /> 搭话
                          </button>
                        ) : curB && onSwitchBuilding ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSwitchBuilding(curB.id, null)}
                          >
                            <MapPin size={11} /> 去找TA
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              onClose();
                              onSelectAgent(person);
                            }}
                          >
                            定位
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* METRO FAST-TRAVEL PANEL */}
            {spec.category === 'metro' && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <TrainFront size={13} color="#38bdf8" /> 星城环线地铁 · 一键快线直达
                  </span>
                  <span className="badge badge-emerald">免费畅乘</span>
                </div>
                <div className="interior-metro-grid">
                  {STAR_CITY_METRO_STATIONS.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      className="interior-metro-btn"
                      onClick={() => onMetroTravel(st.gx, st.gz, st.name)}
                    >
                      <span className="metro-dot" style={{ background: st.color }} />
                      <span className="metro-info">
                        <strong>{st.name}</strong>
                        <small>{st.district}</small>
                      </span>
                      <MapPin size={12} />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* HOSPITAL & PHARMACY LIVE HEALTH WARD */}
            {(spec.category === 'hospital' || spec.category === 'pharmacy') && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <HeartPulse size={13} color="#38bdf8" /> 全城居民健康监护屏（入院康复 +1.6
                    HP/s）
                  </span>
                </div>
                <div className="interior-health-grid">
                  {allAgents.map((a) => (
                    <div key={a.id} className="interior-health-row">
                      <img
                        src={getAgentPortraitUrl(a.name, a.id)}
                        alt={a.name}
                        className="roster-avatar"
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="stat-bar-label">
                          <strong>{a.name}</strong>
                          <span className="mono">
                            {Math.round(a.hp)}/{a.maxHp} HP
                          </span>
                        </div>
                        <div className="stat-bar-track">
                          <div
                            className="stat-bar-fill"
                            style={{
                              width: `${Math.max(0, Math.min(100, (a.hp / Math.max(1, a.maxHp)) * 100))}%`,
                              background: a.hp > 70 ? '#34d399' : a.hp > 35 ? '#f59e0b' : '#ef4444',
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* COMMERCE / DINING LIVE SHOP MENU */}
            {(spec.category === 'commerce' || spec.category === 'dining') && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Store size={13} color="#fde047" /> 实时在售商品与价目单
                  </span>
                </div>
                {relevantShopListings.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    柜台正在补货中，稍后可查看最新上架货品。
                  </div>
                ) : (
                  <table className="compact-table">
                    <thead>
                      <tr>
                        <th>商品</th>
                        <th>标价</th>
                        <th>库存</th>
                      </tr>
                    </thead>
                    <tbody>
                      {relevantShopListings.map((item) => (
                        <tr key={item.item}>
                          <td>{ITEM_META[item.item]?.name ?? item.item}</td>
                          <td className="mono" style={{ color: '#fde047' }}>
                            {item.unitPrice} {ITEM_META[item.priceItem]?.name ?? item.priceItem}
                          </td>
                          <td className="mono">{item.availableQty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* EXCHANGE LIVE TICKERS */}
            {spec.category === 'exchange' && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <TrendingUp size={13} color="#fde047" /> 交易所最新成交牌价
                  </span>
                  <button type="button" className="btn btn-primary btn-sm" onClick={onOpenMarkets}>
                    <ExternalLink size={11} /> 完整行情图表
                  </button>
                </div>
                {recentMarketTicks.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    当前交易大厅正在挂单撮合，成交记录将在延迟窗口后刷新。
                  </div>
                ) : (
                  <table className="compact-table">
                    <thead>
                      <tr>
                        <th>品种</th>
                        <th>最新价</th>
                        <th>成交量</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentMarketTicks.map((tk, idx) => (
                        <tr key={`${tk.item}-${tk.day}-${idx}`}>
                          <td>{ITEM_META[tk.item]?.name ?? tk.item}</td>
                          <td className="mono" style={{ color: '#34d399' }}>
                            {tk.lastPrice} {ITEM_META[tk.currency]?.name ?? tk.currency}
                          </td>
                          <td className="mono">{tk.volume}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* CIVIC / POLICE LIVE LAWS & MAYOR */}
            {(spec.category === 'civic' || spec.category === 'police') && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Scale size={13} color="#fbbf24" /> 市政法典与治安公示
                  </span>
                  <button type="button" className="btn btn-sm" onClick={onOpenPulse}>
                    <ExternalLink size={11} /> 星城风云榜
                  </button>
                </div>
                {cityPulse?.mayor && (
                  <div style={{ fontSize: 12, marginBottom: 6 }}>
                    现任星城市长：
                    <strong style={{ color: '#fde047' }}>{cityPulse.mayor.name}</strong>（
                    {cityPulse.mayor.archetype} · 影响力 {cityPulse.mayor.influenceScore}）
                  </div>
                )}
                {allLaws.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    当前治安稳定，尚无新增成文特别法案；星城基础市民公约生效中。
                  </div>
                ) : (
                  allLaws.slice(0, 3).map((law) => (
                    <div key={law.id} className="memory-item">
                      <strong>《{law.title}》</strong>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{law.text}</div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* CULTURE / MEDIA LIVE CHRONICLES */}
            {(spec.category === 'culture' || spec.category === 'media') && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <ScrollText size={13} color="#c4b5fd" /> 星城最新头条与档案
                  </span>
                  <button type="button" className="btn btn-sm" onClick={onOpenChronicles}>
                    <ExternalLink size={11} /> 完整城市志
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {worldState.chronicles.slice(0, 4).map((c) => (
                    <div key={c.id} className="memory-item">
                      <div style={{ fontSize: 11.5, fontWeight: 600 }}>{c.title}</div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{c.detail}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* LINKED LIVE SERVER STRUCTURE STATS (for Bank / Exchange / City Hall / Bakery / Hotel / Clock Tower) */}
            {linkedStructure && linkedBp && (
              <div className="section-card">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Activity size={12} color="#38bdf8" /> 关联城市设施档案（{linkedBp.name}）
                  </span>
                  <span className="mono" style={{ fontSize: 11 }}>
                    HP {Math.round(linkedStructure.hp)}/{linkedStructure.maxHp}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  管理人：<strong>{linkedStructure.ownerName}</strong> · 建于第{' '}
                  {linkedStructure.createdDay} 天
                  {linkedStructure.blueprint === 'bank' && (
                    <span>
                      {' '}
                      · 信用状态：{linkedStructure.insolvent ? '挤兑违约' : '准备金充足正常营业'}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Live Citizens Inside + Direct In-Room Conversation! */}
          <div className="interior-side-col">
            <div className="section-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Users size={13} color="#38bdf8" /> 室内与门前居民 ({occupants.length})
                </span>
              </div>
              {occupants.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                  眼下屋内暂时没人——居民们正按各自作息在工作单位、餐厅咖啡馆或家中忙碌。可点击左侧「去找TA」或去隔壁热亮窗户的建筑串门！
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {occupants.map((agent) => {
                    const isStrictlyIndoors = agent.insideBuildingId === spec.id;
                    const isChatSel = activeChatAgent?.id === agent.id;
                    return (
                      <div
                        key={agent.id}
                        className="interior-occupant-card"
                        style={
                          isChatSel
                            ? { borderColor: '#38bdf8', background: 'rgba(14, 34, 54, 0.92)' }
                            : undefined
                        }
                      >
                        <img
                          src={getAgentPortraitUrl(agent.name, agent.id)}
                          alt={agent.name}
                          className="roster-avatar"
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <strong style={{ fontSize: 12 }}>{agent.name}</strong>
                            <span
                              className={`badge ${isStrictlyIndoors ? 'badge-emerald' : 'badge-muted'}`}
                            >
                              {isStrictlyIndoors ? '室内' : '门前'}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: 10.5,
                              color: 'var(--text-muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {agent.occupation ? `${agent.occupation} · ` : ''}
                            {agent.currentAction || '漫步星城'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className={`btn btn-sm ${isChatSel ? 'btn-primary' : ''}`}
                            onClick={() => setChatTargetId(agent.id)}
                            title="直接在室内与该居民面对面聊天"
                          >
                            <MessageCircle size={11} />
                            <span>聊天</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              onClose();
                              onSelectAgent(agent);
                            }}
                          >
                            档案
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Direct Face-to-Face In-Room Conversation Box! */}
            {activeChatAgent && onIndoorChat && (
              <div className="section-card interior-chat-card" aria-label="室内面对面交谈">
                <div className="section-title">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <MessageCircle size={13} color="#fde047" /> 与「{activeChatAgent.name}
                    」室内面对面交谈
                  </span>
                </div>

                <div className="interior-quick-chips">
                  {INDOOR_QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="interior-quick-chip"
                      disabled={chatBusy}
                      onClick={() => void submitIndoorChat(q, activeChatAgent)}
                    >
                      {q}
                    </button>
                  ))}
                </div>

                {chatHistory.length > 0 && (
                  <div className="interior-chat-log">
                    {chatHistory.slice(-3).map((item) => (
                      <div
                        key={item.id}
                        className={`interior-chat-line ${item.isSelf ? 'self' : 'ai'}`}
                      >
                        <strong>{item.speaker}：</strong>
                        <span>{item.text}</span>
                        {item.gossipHint && (
                          <div className="interior-chat-gossip">
                            <Sparkles size={10} color="#facc15" /> {item.gossipHint}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <input
                    type="text"
                    className="text-input"
                    maxLength={100}
                    placeholder={`对 ${activeChatAgent.name} 说点什么...`}
                    value={chatInput}
                    disabled={chatBusy}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void submitIndoorChat(chatInput, activeChatAgent);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={chatBusy || chatInput.trim().length === 0}
                    onClick={() => void submitIndoorChat(chatInput, activeChatAgent)}
                  >
                    <Send size={12} />
                    <span>{chatBusy ? '对话中' : '发送'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
