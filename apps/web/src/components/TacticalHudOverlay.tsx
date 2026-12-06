import { Building2, Coffee, Eye, Map as MapIcon, Trees, ZoomIn, ZoomOut } from 'lucide-react';
import {
  BLUEPRINTS,
  getCityBuildingById,
  parseDynamicStructureId,
  synthesizeLiveStructureBuildingSpec,
} from '@world/shared';
import { type CameraMode, type CameraTelemetry } from '../engine/WorldScene.js';
import { type WorldState } from '../store/worldStore.js';

export interface TacticalHudOverlayProps {
  telemetry: CameraTelemetry;
  worldState: WorldState;
  followAgentName: string | null;
  onSetCameraMode: (mode: CameraMode) => void;
  onToggleFlight: () => void;
  onRequestPointerLock: () => void;
  onFlyTo: (x: number, z: number) => void;
}

const URBAN_BLUEPRINT_NAMES: Partial<Record<string, string>> = {
  market_hall: '星城交易所',
  bank: '中央银行',
  treasury: '金库大厦',
  watchtower: '治安瞭望塔',
  mint: '金融铸币局',
  shelter: '现代公寓',
  shop_stall: '街角咖啡馆',
  price_board: '公交行情站',
  law_stele: '市政广场雕像',
  campfire: '街头暖炉咖啡座',
  farm_plot: '社区生态园',
  workbench: '联合创客工坊',
  storage: '24H 便利店',
  wall: '街区护栏',
  gate: '街区闸门',
  boundary_stone: '街区喷泉广场',
};

export function TacticalHudOverlay({
  telemetry,
  worldState,
  followAgentName,
  onSetCameraMode,
  onToggleFlight,
  onRequestPointerLock,
  onFlyTo,
}: TacticalHudOverlayProps) {
  let hoverLabel: string | null = null;
  if (telemetry.lookAt) {
    const { entity } = telemetry.lookAt;
    if (entity.kind === 'agent') {
      const a = worldState.agents.get(entity.id);
      if (a) hoverLabel = `${a.name} · ${a.currentAction || '漫步星城'}`;
    } else if (entity.kind === 'building') {
      const b = getCityBuildingById(entity.id);
      if (b) {
        hoverLabel = `▶ 点击进入 · ${b.name}`;
      } else {
        const dynId = parseDynamicStructureId(entity.id);
        const st = dynId ? worldState.structures.get(dynId) : undefined;
        hoverLabel = st
          ? `▶ 点击进入 · ${synthesizeLiveStructureBuildingSpec(st).name}`
          : '▶ 点击进入建筑';
      }
    } else if (entity.kind === 'structure') {
      const s = worldState.structures.get(entity.id);
      if (s) {
        hoverLabel =
          URBAN_BLUEPRINT_NAMES[s.blueprint] ?? BLUEPRINTS[s.blueprint]?.name ?? s.blueprint;
      }
    } else if (entity.kind === 'caravan') {
      hoverLabel = '城市物流商车';
    } else if (entity.kind === 'loot') {
      hoverLabel = '遗落公文包';
    }
  }

  return (
    <>
      {/* Subtle Top-Center Active Follow / Hover Pill (Zero viewport clutter!) */}
      {(followAgentName || hoverLabel) && (
        <div className="town-status-pill" aria-label="视角状态">
          {followAgentName && (
            <span className="compass-spectate">
              {telemetry.mode === 'spectate_fps' ? '特写跟随' : '街景跟随'} · {followAgentName}
            </span>
          )}
          {hoverLabel && <span className="town-hover-tag">{hoverLabel}</span>}
        </div>
      )}

      {/* Slim Bottom-Right District Quick-Jump & 2.5D Pixel Town Camera Controls */}
      <div className="tactical-mode-bar" aria-label="2.5D 像素都市视角控制">
        <button
          type="button"
          className="tactical-pill"
          onClick={() => onFlyTo(-14, -14)}
          title="前往金融中心（中央银行 / 交易所 / 警署）"
        >
          <Building2 size={12} />
          <span>金融区</span>
        </button>

        <button
          type="button"
          className="tactical-pill"
          onClick={() => onFlyTo(-14, 14)}
          title="前往繁华商业街（烘焙坊 / 咖啡屋 / 餐车）"
        >
          <Coffee size={12} />
          <span>商业街</span>
        </button>

        <button
          type="button"
          className="tactical-pill"
          onClick={() => onFlyTo(14, 14)}
          title="前往中央公园（足球场 / 篮球场 / 游乐场）"
        >
          <Trees size={12} />
          <span>公园</span>
        </button>

        <button
          type="button"
          className={`tactical-pill ${telemetry.mode === 'fps' ? 'active' : ''}`}
          onClick={() => onSetCameraMode('fps')}
          title="街景缩放视角（拖拽平移 / WASD 漫游 / 滚轮缩放）"
        >
          <Eye size={12} />
          <span>街景</span>
        </button>

        <button
          type="button"
          className={`tactical-pill ${telemetry.mode === 'overview' ? 'active' : ''}`}
          onClick={() => onSetCameraMode('overview')}
          title="快捷键 [V] 切换像素都市全景"
        >
          <MapIcon size={12} />
          <span>全景 [V]</span>
        </button>

        <button
          type="button"
          className="tactical-pill"
          onClick={onRequestPointerLock}
          title="快捷键 [+] 放大街区细节"
        >
          <ZoomIn size={12} />
        </button>

        <button
          type="button"
          className="tactical-pill"
          onClick={onToggleFlight}
          title="快捷键 [F] 远近景快捷切换"
        >
          <ZoomOut size={12} />
          <span className="mono">{telemetry.altitude}%</span>
        </button>
      </div>
    </>
  );
}
