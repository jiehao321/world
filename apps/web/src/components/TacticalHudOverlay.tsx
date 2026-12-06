import { Eye, Feather, Lock, Orbit, Wind } from 'lucide-react';
import { BLUEPRINTS } from '@world/shared';
import { type CameraMode, type CameraTelemetry } from '../engine/WorldScene.js';
import { type WorldState } from '../store/worldStore.js';

export interface TacticalHudOverlayProps {
  telemetry: CameraTelemetry;
  worldState: WorldState;
  followAgentName: string | null;
  onSetCameraMode: (mode: CameraMode) => void;
  onToggleFlight: () => void;
  onRequestPointerLock: () => void;
}

const COMPASS_MARKS: ReadonlyArray<{ deg: number; label: string; major: boolean }> = [
  { deg: 0, label: '北', major: true },
  { deg: 45, label: '东北', major: false },
  { deg: 90, label: '东', major: true },
  { deg: 135, label: '东南', major: false },
  { deg: 180, label: '南', major: true },
  { deg: 225, label: '西南', major: false },
  { deg: 270, label: '西', major: true },
  { deg: 315, label: '西北', major: false },
];

const XIANXIA_BLUEPRINT_NAMES: Partial<Record<string, string>> = {
  market_hall: '万宝楼',
  bank: '聚宝钱庄',
  treasury: '藏宝阁',
  watchtower: '观星御剑台',
  mint: '炼丹炼器坊',
  shelter: '修仙雅舍',
  shop_stall: '坊市灵铺',
  price_board: '灵石行情碑',
  law_stele: '宗门律碑',
  campfire: '聚灵青铜火鼎',
  farm_plot: '灵草灵田',
  workbench: '炼器锻造台',
  storage: '灵材库房',
  wall: '青石城墙',
  gate: '朱漆宗门',
  boundary_stone: '护山大阵石',
};

function signedAngleDiffDeg(target: number, current: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function TacticalHudOverlay({
  telemetry,
  worldState,
  followAgentName,
  onSetCameraMode,
  onToggleFlight,
  onRequestPointerLock,
}: TacticalHudOverlayProps) {
  // Resolve look-at entity human-readable label
  let lookAtLabel: string | null = null;
  if (telemetry.lookAt) {
    const { entity, distance } = telemetry.lookAt;
    if (entity.kind === 'agent') {
      const a = worldState.agents.get(entity.id);
      if (a) lookAtLabel = `${a.name} · ${distance}m`;
    } else if (entity.kind === 'structure') {
      const s = worldState.structures.get(entity.id);
      if (s) {
        const bpName =
          XIANXIA_BLUEPRINT_NAMES[s.blueprint] ?? BLUEPRINTS[s.blueprint]?.name ?? s.blueprint;
        lookAtLabel = `${bpName} · ${distance}m`;
      }
    } else if (entity.kind === 'caravan') {
      lookAtLabel = `商会灵车 · ${distance}m`;
    } else if (entity.kind === 'loot') {
      lookAtLabel = `无主储物袋 · ${distance}m`;
    }
  }

  const showReticle = telemetry.mode === 'fps' || telemetry.mode === 'spectate_fps';

  return (
    <>
      {/* PUBG / Black Myth Top-Center Horizon Compass Ribbon */}
      <div className="compass-ribbon" aria-label="方位罗盘">
        <div className="compass-track">
          {COMPASS_MARKS.map((mark) => {
            const diff = signedAngleDiffDeg(mark.deg, telemetry.yawDeg);
            if (Math.abs(diff) > 78) return null;
            const leftPct = 50 + (diff / 78) * 48;
            return (
              <span
                key={mark.deg}
                className={`compass-mark ${mark.major ? 'major' : ''}`}
                style={{ left: `${leftPct}%` }}
              >
                {mark.label}
              </span>
            );
          })}
          <span className="compass-center-caret" />
        </div>
        <div className="compass-bearing-readout mono">
          <span>{String(telemetry.yawDeg).padStart(3, '0')}°</span>
          {telemetry.isFlying && <span className="compass-alt">御剑 {telemetry.altitude}m</span>}
          {followAgentName && (
            <span className="compass-spectate">
              {telemetry.mode === 'spectate_fps' ? '目视' : '越肩'} · {followAgentName}
            </span>
          )}
        </div>
      </div>

      {/* Ultra-Subtle First-Person Center Reticle + Look-At Tag */}
      {showReticle && (
        <div className={`fp-reticle ${lookAtLabel ? 'has-target' : ''}`} aria-hidden="true">
          <span className="fp-reticle-dot" />
          {lookAtLabel && <span className="fp-reticle-label">{lookAtLabel}</span>}
        </div>
      )}

      {/* Slim Bottom-Right Tactical Camera Controls */}
      <div className="tactical-mode-bar" aria-label="第一视角与御剑控制">
        <button
          type="button"
          className={`tactical-pill ${telemetry.mode === 'fps' && !telemetry.isFlying ? 'active' : ''}`}
          onClick={() => onSetCameraMode('fps')}
          title="第一视角地面漫游 (WASD 移动 / 拖拽或双击视角)"
        >
          <Eye size={12} />
          <span>第一视角</span>
        </button>

        <button
          type="button"
          className={`tactical-pill ${telemetry.isFlying ? 'active-jade' : ''}`}
          onClick={onToggleFlight}
          title="快捷键 [F] 开启/关闭御剑飞行 (Space 升高 / C 下降)"
        >
          <Wind size={12} />
          <span>御剑 [F]</span>
        </button>

        <button
          type="button"
          className={`tactical-pill ${telemetry.mode === 'overview' ? 'active' : ''}`}
          onClick={() => onSetCameraMode('overview')}
          title="快捷键 [V] 切换高空凌云俯瞰"
        >
          <Orbit size={12} />
          <span>俯瞰 [V]</span>
        </button>

        {telemetry.mode !== 'overview' && (
          <button
            type="button"
            className={`tactical-pill ${telemetry.pointerLocked ? 'active-gold' : ''}`}
            onClick={onRequestPointerLock}
            title="锁定鼠标准星进行 PUBG 式 360° 自由环视 (按 ESC 释放)"
          >
            {telemetry.pointerLocked ? <Feather size={12} /> : <Lock size={12} />}
            <span>{telemetry.pointerLocked ? 'ESC 释放准星' : '锁定准星'}</span>
          </button>
        )}
      </div>
    </>
  );
}
