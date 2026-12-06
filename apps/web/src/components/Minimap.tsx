import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Compass } from 'lucide-react';
import {
  BOUNDARY_RADIUS,
  TILE_SIZE,
  WORLD_HALF_EXTENT,
  WORLD_SIZE,
  type BiomeType,
} from '@world/shared';
import { type CameraTelemetry, type VisitorTelemetry } from '../engine/WorldScene.js';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';

export interface MinimapProps {
  worldState: WorldState;
  selectedEntity: SelectedEntity | null;
  ownedAgentIds: ReadonlySet<string>;
  visitor?: VisitorTelemetry;
  viewportBounds?: CameraTelemetry['viewportBounds'];
  onFlyTo: (x: number, z: number) => void;
}

// Modern Pixel City Tactical Minimap Palette
const BIOME_RADAR_COLORS: Record<BiomeType, string> = {
  meadow: '#2d573e',
  forest: '#224733',
  rockland: '#434d5b',
  river: '#1d6585',
  highland: '#4f5a68',
};

const CANVAS_PX = 148;

function worldToCanvas(x: number, z: number): { cx: number; cy: number } {
  const cx = ((x + WORLD_HALF_EXTENT) / WORLD_SIZE) * CANVAS_PX;
  const cy = ((z + WORLD_HALF_EXTENT) / WORLD_SIZE) * CANVAS_PX;
  return { cx, cy };
}

function canvasToWorld(clientX: number, clientY: number, rect: DOMRect): { x: number; z: number } {
  const u = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  const v = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
  return {
    x: u * WORLD_SIZE - WORLD_HALF_EXTENT,
    z: v * WORLD_SIZE - WORLD_HALF_EXTENT,
  };
}

export function Minimap({
  worldState,
  selectedEntity,
  ownedAgentIds,
  visitor,
  viewportBounds,
  onFlyTo,
}: MinimapProps) {
  const [collapsed, setCollapsed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainCacheRef = useRef<{ seed: number; canvas: HTMLCanvasElement } | null>(null);
  const draggingRef = useRef(false);

  // Hotkey [M] to collapse/expand tactical radar
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (e.key.toLowerCase() === 'm') {
        setCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const terrain = worldState.terrain;
    if (!terrain) return;
    if (terrainCacheRef.current && terrainCacheRef.current.seed === terrain.seed) return;

    const offscreen = document.createElement('canvas');
    offscreen.width = CANVAS_PX;
    offscreen.height = CANVAS_PX;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0e242c';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

    const cellPx = CANVAS_PX / terrain.gridSize;
    const fordSet = new Set(terrain.fords.map((f) => `${f.gx},${f.gz}`));

    for (let gz = 0; gz < terrain.gridSize; gz += 1) {
      for (let gx = 0; gx < terrain.gridSize; gx += 1) {
        const idx = gz * terrain.gridSize + gx;
        const biome = terrain.biomes[idx] ?? 'meadow';
        const inRingBox = gx >= 15 && gx <= 48 && gz >= 15 && gz <= 48;
        const isMainRoad = (gx >= 30 && gx <= 32) || (gz >= 30 && gz <= 32);
        const isRingRoad =
          inRingBox &&
          (gx === 15 ||
            gx === 16 ||
            gx === 47 ||
            gx === 48 ||
            gz === 15 ||
            gz === 16 ||
            gz === 47 ||
            gz === 48);

        const inDowntownCore = gx >= 14 && gx <= 49 && gz >= 14 && gz <= 49;
        const isParkPond = gx >= 34 && gx <= 36 && gz >= 35 && gz <= 38;

        if (isParkPond || (biome === 'river' && !inDowntownCore)) {
          ctx.fillStyle =
            isMainRoad || isRingRoad || fordSet.has(`${gx},${gz}`) ? '#94a3b8' : '#1d6f96';
        } else if (isMainRoad || isRingRoad) {
          ctx.fillStyle = '#334155';
        } else if (gx >= 34 && gx <= 45 && gz >= 34 && gz <= 45) {
          ctx.fillStyle = '#2d6a45'; // Central Park green
        } else if (gx >= 18 && gx <= 45 && gz >= 18 && gz <= 45) {
          ctx.fillStyle = '#525f70'; // Urban downtown blocks
        } else {
          ctx.fillStyle = BIOME_RADAR_COLORS[biome];
        }
        ctx.fillRect(gx * cellPx, gz * cellPx, Math.ceil(cellPx), Math.ceil(cellPx));
      }
    }

    // Highlight Central Roundabout ring on radar
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(CANVAS_PX * 0.5, CANVAS_PX * 0.5, 6.5, 0, Math.PI * 2);
    ctx.stroke();

    terrainCacheRef.current = { seed: terrain.seed, canvas: offscreen };
  }, [worldState.terrain]);

  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, CANVAS_PX, CANVAS_PX);
    if (terrainCacheRef.current) {
      ctx.drawImage(terrainCacheRef.current.canvas, 0, 0);
    } else {
      ctx.fillStyle = '#132428';
      ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);
    }

    // 1. Formation borders
    const territoryRadiusPx = ((BOUNDARY_RADIUS * TILE_SIZE) / WORLD_SIZE) * CANVAS_PX;
    for (const s of worldState.structures.values()) {
      if (s.blueprint !== 'boundary_stone') continue;
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const tribeColor = s.tribeId
        ? (worldState.tribes.get(s.tribeId)?.color ?? '#5eead4')
        : '#5eead4';
      ctx.beginPath();
      ctx.arc(cx, cy, territoryRadiusPx, 0, Math.PI * 2);
      ctx.fillStyle = `${tribeColor}22`;
      ctx.fill();
      ctx.strokeStyle = `${tribeColor}aa`;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 2. Pavilions & structures
    for (const s of worldState.structures.values()) {
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const isCivic =
        s.blueprint === 'market_hall' ||
        s.blueprint === 'bank' ||
        s.blueprint === 'treasury' ||
        s.blueprint === 'mint';
      ctx.fillStyle = isCivic ? '#f0c45e' : 'rgba(203, 213, 225, 0.55)';
      const size = isCivic ? 4.2 : 2.4;
      ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
    }

    // 3. Autonomous AI Citizens (outdoor bright dots; indoor subtle building markers!)
    for (const agent of worldState.agents.values()) {
      const { cx, cy } = worldToCanvas(agent.x, agent.z);
      const isSelected = selectedEntity?.kind === 'agent' && selectedEntity.id === agent.id;
      const isOwned = ownedAgentIds.has(agent.id);
      const isIndoors = Boolean(agent.insideBuildingId);

      if (isIndoors && !isSelected && !isOwned) {
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.58)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - 2, cy - 2, 4, 4);
        continue;
      }

      ctx.beginPath();
      ctx.arc(cx, cy, isSelected ? 4 : isOwned ? 3.4 : 2.6, 0, Math.PI * 2);
      ctx.fillStyle =
        agent.status === 'soul'
          ? '#38bdf8'
          : agent.aggressor
            ? '#f87171'
            : isOwned
              ? '#facc15'
              : '#5eead4';
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#ffffff' : '#0b141a';
      ctx.lineWidth = isSelected ? 1.6 : 0.9;
      ctx.stroke();
    }

    // 4. Spirit-Caravans
    for (const caravan of worldState.caravans.values()) {
      const { cx, cy } = worldToCanvas(caravan.x, caravan.z);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
      ctx.restore();
    }

    // 5. Playable Pixel Visitor Avatar golden star marker!
    if (visitor?.active) {
      const { cx, cy } = worldToCanvas(visitor.x, visitor.z);
      ctx.beginPath();
      ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#facc15';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // 6. Live Camera Viewport Frame
    if (viewportBounds) {
      const cellPx = CANVAS_PX / (worldState.terrain?.gridSize ?? 64);
      const vx = viewportBounds.minGx * cellPx;
      const vy = viewportBounds.minGz * cellPx;
      const vw = Math.max(8, (viewportBounds.maxGx - viewportBounds.minGx) * cellPx);
      const vh = Math.max(8, (viewportBounds.maxGz - viewportBounds.minGz) * cellPx);
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(vx + 0.5, vy + 0.5, vw - 1, vh - 1);
    }

    ctx.font = '600 9px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.68)';
    ctx.textAlign = 'center';
    ctx.fillText('北', CANVAS_PX * 0.5, 10);
    ctx.fillText('南', CANVAS_PX * 0.5, CANVAS_PX - 3);
  }, [collapsed, worldState, selectedEntity, ownedAgentIds, visitor, viewportBounds]);

  const handleMapPointer = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { x, z } = canvasToWorld(clientX, clientY, canvas.getBoundingClientRect());
    onFlyTo(x, z);
  };

  return (
    <aside className="minimap-shell ink-bar">
      <div className="minimap-header">
        <span className="minimap-title">
          <Compass size={11} color="#38bdf8" />
          <span>城市地图 [M]</span>
        </span>
        <button
          type="button"
          className="btn-brass-icon"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? '展开城市地图 (M)' : '收起城市地图 (M)'}
        >
          {collapsed ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
        </button>
      </div>

      {!collapsed && (
        <div className="minimap-canvas-frame">
          <canvas
            ref={canvasRef}
            width={CANVAS_PX}
            height={CANVAS_PX}
            className="minimap-canvas"
            title="点击任意方位瞬移抵达"
            onPointerDown={(e) => {
              draggingRef.current = true;
              handleMapPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (draggingRef.current) {
                handleMapPointer(e.clientX, e.clientY);
              }
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onPointerLeave={() => {
              draggingRef.current = false;
            }}
          />
        </div>
      )}
    </aside>
  );
}
