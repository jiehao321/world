import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Coins,
  Landmark,
  MapPin,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  DAY_DURATION_SECONDS,
  ITEM_META,
  type CurrencyCoinId,
  type PublicMarketTick,
  type UrbanEconomySnapshot,
} from '@world/shared';
import { getCityEconomy, getMarkets } from '../lib/api.js';
import {
  aggregateMarketSeries,
  mergeMarketTicks,
  type MarketItemSummary,
  type WorldState,
} from '../store/worldStore.js';

export interface MarketPanelProps {
  worldState: WorldState;
  onClose: () => void;
  onFlyTo: (x: number, z: number) => void;
}

function MarketSparklineSvg({ summary }: { summary: MarketItemSummary }) {
  const width = 236;
  const height = 74;
  const padX = 10;
  const padY = 10;
  const pts = summary.points;

  const minVal = Math.min(...pts.map((p) => p.avgPrice));
  const maxVal = Math.max(...pts.map((p) => p.avgPrice));
  const span = Math.max(0.5, maxVal - minVal);

  const coords = pts.map((p, idx) => {
    const x =
      pts.length === 1
        ? width / 2
        : padX + (idx / Math.max(1, pts.length - 1)) * (width - padX * 2);
    const y = height - padY - ((p.avgPrice - minVal) / span) * (height - padY * 2);
    return { x, y, point: p };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const firstX = coords[0]?.x ?? padX;
  const lastX = coords[coords.length - 1]?.x ?? width - padX;
  const areaPath =
    coords.length >= 2
      ? `${linePath} L ${lastX.toFixed(1)} ${(height - padY).toFixed(1)} L ${firstX.toFixed(1)} ${(height - padY).toFixed(1)} Z`
      : '';

  const strokeColor =
    summary.changePct === null ? '#e6a84c' : summary.changePct >= 0 ? '#4ade80' : '#f87171';

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      style={{ display: 'block' }}
    >
      <line
        x1={padX}
        y1={padY}
        x2={width - padX}
        y2={padY}
        stroke="rgba(255,255,255,0.07)"
        strokeDasharray="3 3"
      />
      <line
        x1={padX}
        y1={height - padY}
        x2={width - padX}
        y2={height - padY}
        stroke="rgba(255,255,255,0.07)"
      />
      {areaPath && <path d={areaPath} fill={strokeColor} opacity="0.14" />}
      {coords.length >= 2 && (
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      )}
      {coords.map((c, idx) => (
        <circle
          key={idx}
          cx={c.x}
          cy={c.y}
          r={idx === coords.length - 1 ? 3.8 : 2.3}
          fill={idx === coords.length - 1 ? '#f6c465' : strokeColor}
        >
          <title>
            第 {c.point.day} 天：均价 {c.point.avgPrice} / 成交量 {c.point.volume}
          </title>
        </circle>
      ))}
    </svg>
  );
}

export function MarketPanel({ worldState, onClose, onFlyTo }: MarketPanelProps) {
  const [currency, setCurrency] = useState<CurrencyCoinId>('silver_coin');
  const [selectedMarketId, setSelectedMarketId] = useState<string>('all');
  const [fetchedTicks, setFetchedTicks] = useState<PublicMarketTick[]>([]);
  const [urbanEconomy, setUrbanEconomy] = useState<UrbanEconomySnapshot | null>(null);
  const [delaySec, setDelaySec] = useState<number>(worldState.marketDelaySec);
  const [loading, setLoading] = useState(false);

  const loadMarkets = async (): Promise<void> => {
    setLoading(true);
    try {
      const [res, ecoRes] = await Promise.all([getMarkets(), getCityEconomy().catch(() => null)]);
      setFetchedTicks(res.marketTicks);
      setDelaySec(res.delaySec);
      if (ecoRes?.economy) {
        setUrbanEconomy(ecoRes.economy);
      }
    } catch (err: unknown) {
      console.warn('[MarketPanel] Failed to fetch /api/v1/markets:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMarkets();
  }, []);

  const allTicks = useMemo(
    () => mergeMarketTicks(worldState.marketTicks, fetchedTicks),
    [worldState.marketTicks, fetchedTicks],
  );

  const marketHalls = useMemo(
    () => Array.from(worldState.structures.values()).filter((s) => s.blueprint === 'market_hall'),
    [worldState.structures],
  );

  const banks = useMemo(
    () => Array.from(worldState.structures.values()).filter((s) => s.blueprint === 'bank'),
    [worldState.structures],
  );

  const treasuryCountByTribe = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of worldState.structures.values()) {
      if (s.blueprint === 'treasury' && s.tribeId) {
        counts.set(s.tribeId, (counts.get(s.tribeId) ?? 0) + 1);
      }
    }
    return counts;
  }, [worldState.structures]);

  const series = useMemo(
    () =>
      aggregateMarketSeries(allTicks, {
        currency,
        ...(selectedMarketId !== 'all' ? { marketStructureId: selectedMarketId } : {}),
      }),
    [allTicks, currency, selectedMarketId],
  );

  const delayDays = (delaySec / DAY_DURATION_SECONDS).toFixed(1);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-window modal-wide" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <TrendingUp size={18} color="#38bdf8" />
            星城商业物价指数、门店货架与金融交易所
          </h2>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading}
              onClick={() => void loadMarkets()}
            >
              <RefreshCw size={12} /> 刷新
            </button>
            <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {/* Delay Protection Notice */}
          <div
            className="section-card owner-card"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={16} color="#e6a84c" />
              <div>
                <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                  星城交易所公开行情延迟机制（{delaySec}s · 约 {delayDays} 游戏日）
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  实时限价订单簿对物理抵达星城商品交易所 / 公交行情屏 8
                  格内的都市居民开放；下方同步公示全城民生零售实时货架价目表。
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <div className="segmented-group">
                <button
                  type="button"
                  className={`btn ${currency === 'silver_coin' ? 'btn-active' : ''}`}
                  onClick={() => setCurrency('silver_coin')}
                >
                  银币计价
                </button>
                <button
                  type="button"
                  className={`btn ${currency === 'gold_coin' ? 'btn-active' : ''}`}
                  onClick={() => setCurrency('gold_coin')}
                >
                  金币计价
                </button>
              </div>
              {marketHalls.length > 0 && (
                <select
                  className="select-input"
                  style={{ width: 'auto' }}
                  value={selectedMarketId}
                  onChange={(e) => setSelectedMarketId(e.target.value)}
                >
                  <option value="all">全部交易所 ({marketHalls.length})</option>
                  {marketHalls.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.ownerName} 交易所 ({m.gx},{m.gz})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Real-Time Urban Retail Shelf Price & Inventory Board */}
          {urbanEconomy && (
            <div>
              <div className="section-title" style={{ marginBottom: 8 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <ShoppingBag size={12} color="#38bdf8" /> 全城商业门店实时消费物价与库存
                </span>
                <span className="mono">
                  累计消费营收 {urbanEconomy.totalConsumptionVolumeSilver} 星元 · 累计发薪{' '}
                  {urbanEconomy.totalWageVolumeSilver} 星元
                </span>
              </div>
              <div className="market-grid">
                {urbanEconomy.institutions
                  .flatMap((inst) =>
                    inst.inventory.map((item) => ({
                      instName: inst.name,
                      ...item,
                    })),
                  )
                  .map((shelf) => (
                    <div
                      key={`${shelf.institutionId}:${shelf.item}`}
                      className="market-card"
                      style={{ padding: '10px 12px' }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'baseline',
                          gap: 6,
                        }}
                      >
                        <div>
                          <strong style={{ fontSize: 13 }}>{shelf.label}</strong>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            {shelf.instName} · 在架库存{' '}
                            <strong style={{ color: '#4ade80' }}>{shelf.stockQty}</strong>/
                            {shelf.maxStockQty}
                          </div>
                        </div>
                        <div
                          className="mono"
                          style={{ fontSize: 14, fontWeight: 700, color: 'var(--accent-gold)' }}
                        >
                          {shelf.unitPriceSilver} 星元
                        </div>
                      </div>
                      <div className="badge-row" style={{ marginTop: 6 }}>
                        {shelf.hungerRestore > 0 && (
                          <span className="badge">饱腹 +{shelf.hungerRestore}</span>
                        )}
                        {shelf.staminaRestore > 0 && (
                          <span className="badge">精力 +{shelf.staminaRestore}</span>
                        )}
                        {shelf.stressRelief && shelf.stressRelief > 0 && (
                          <span className="badge badge-cyan">减压 -{shelf.stressRelief}</span>
                        )}
                        {shelf.moodBoost && shelf.moodBoost > 0 && (
                          <span className="badge badge-emerald">心情 +{shelf.moodBoost}</span>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* Commodity Price Trend Sparklines */}
          <div>
            <div className="section-title" style={{ marginBottom: 8 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Coins size={12} /> 历史商品均价走势（{ITEM_META[currency].name}）
              </span>
              <span>{series.length} 种已成交商品</span>
            </div>

            {series.length === 0 ? (
              <div
                className="section-card"
                style={{ textAlign: 'center', padding: 24, color: 'var(--text-muted)' }}
              >
                当前计价币种暂无超过公开延迟窗口的大宗商品撮合成交记录。
                {marketHalls.length === 0
                  ? '居民当前主要在全城 19 家现代商业门店与服务机构消费结算。'
                  : '待星城商品交易所撮合成交经过延迟窗口后，此处将自动绘制日均价走势图。'}
              </div>
            ) : (
              <div className="market-grid">
                {series.map((s) => (
                  <div key={`${s.item}-${s.currency}`} className="market-card">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'baseline',
                      }}
                    >
                      <div>
                        <strong style={{ fontSize: 14 }}>
                          {ITEM_META[s.item]?.name ?? s.item}
                        </strong>
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', marginLeft: 6 }}>
                          {s.totalTrades} 笔 · 量 {s.totalVolume}
                        </span>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div
                          className="mono"
                          style={{ fontSize: 15, fontWeight: 700, color: 'var(--accent-gold)' }}
                        >
                          {s.latestPrice} {currency === 'silver_coin' ? '银' : '金'}
                        </div>
                        {s.changePct !== null && (
                          <div
                            className="mono"
                            style={{
                              fontSize: 10.5,
                              color:
                                s.changePct >= 0
                                  ? 'var(--accent-emerald)'
                                  : 'var(--accent-crimson)',
                            }}
                          >
                            {s.changePct >= 0 ? `+${s.changePct}%` : `${s.changePct}%`}
                          </div>
                        )}
                      </div>
                    </div>
                    <MarketSparklineSvg summary={s} />
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 10.5,
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span>低 {s.lowPrice}</span>
                      <span>
                        覆盖第 {s.points[0]?.day}–{s.points[s.points.length - 1]?.day} 天
                      </span>
                      <span>高 {s.highPrice}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Active Banks & Tribes Treasury Overview */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: 12,
            }}
          >
            <div className="section-card">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Landmark size={12} /> 商业银行准备金信用榜 ({banks.length})
                </span>
              </div>
              {banks.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  暂无商业银行网点登记。
                </div>
              ) : (
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>银行机构</th>
                      <th>运营主体</th>
                      <th>信用状态</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {banks.map((bank) => (
                      <tr key={bank.id}>
                        <td style={{ fontWeight: 600 }}>{bank.bankName || '星城商业银行'}</td>
                        <td>{bank.ownerName}</td>
                        <td>
                          {bank.insolvent ? (
                            <span className="badge badge-crimson">
                              <AlertTriangle size={10} /> 挤兑违约
                            </span>
                          ) : (
                            <span className="badge badge-emerald">正常承兑</span>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            onClick={() => {
                              onFlyTo(bank.x, bank.z);
                              onClose();
                            }}
                            title="飞往该银行"
                          >
                            <MapPin size={11} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="section-card">
              <div className="section-title">活跃都市商会与税率 ({worldState.tribes.size})</div>
              {worldState.tribes.size === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  当前全城商业税收由星城市政厅统一征收与拨付，暂无民间独立商会。
                </div>
              ) : (
                <table className="compact-table">
                  <thead>
                    <tr>
                      <th>部落</th>
                      <th>人口</th>
                      <th>交易税 / 建造税</th>
                      <th>金库</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from(worldState.tribes.values()).map((tribe) => (
                      <tr key={tribe.id}>
                        <td>
                          <span className="legend-dot" style={{ background: tribe.color }} />
                          <strong>{tribe.name}</strong>
                        </td>
                        <td className="mono">{tribe.members.length}</td>
                        <td className="mono">
                          {(tribe.tradeTaxBps / 100).toFixed(1)}% / {tribe.buildTaxSilver}银
                        </td>
                        <td className="mono">{treasuryCountByTribe.get(tribe.id) ?? 0} 座</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
