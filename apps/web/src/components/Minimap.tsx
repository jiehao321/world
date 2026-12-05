import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Map as MapIcon } from 'lucide-react';
import {
  BOUNDARY_RADIUS,
  GRID_SIZE,
  TILE_SIZE,
  WORLD_HALF_EXTENT,
  WORLD_SIZE,
  type BiomeType,
} from '@world/shared';
import { type SelectedEntity, type WorldState } from '../store/worldStore.js';

export interface MinimapProps {
  worldState: WorldState;
  selectedEntity: SelectedEntity | null;
  ownedAgentIds: ReadonlySet<string>;
  onFlyTo: (x: number, z: number) => void;
}

const BIOME_MAP_COLORS: Record<BiomeType, string> = {
  meadow: '#5f8448',
  forest: '#315435',
  rockland: '#636870',
  river: '#236680',
  highland: '#8a95a2',
};

const CANVAS_PX = 196;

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

export function Minimap({ worldState, selectedEntity, ownedAgentIds, onFlyTo }: MinimapProps) {
  const [collapsed, setCollapsed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainCacheRef = useRef<{ seed: number; canvas: HTMLCanvasElement } | null>(null);
  const draggingRef = useRef(false);

  // Build cached terrain biome bitmap whenever terrain changes
  useEffect(() => {
    const terrain = worldState.terrain;
    if (!terrain) return;
    if (terrainCacheRef.current && terrainCacheRef.current.seed === terrain.seed) return;

    const offscreen = document.createElement('canvas');
    offscreen.width = CANVAS_PX;
    offscreen.height = CANVAS_PX;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    const cellPx = CANVAS_PX / terrain.gridSize;
    const fordSet = new Set(terrain.fords.map((f) => `${f.gx},${f.gz}`));

    for (let gz = 0; gz < terrain.gridSize; gz += 1) {
      for (let gx = 0; gx < terrain.gridSize; gx += 1) {
        const idx = gz * terrain.gridSize + gx;
        const biome = terrain.biomes[idx] ?? 'meadow';
        ctx.fillStyle = fordSet.has(`${gx},${gz}`) ? '#bfa87c' : BIOME_MAP_COLORS[biome];
        ctx.fillRect(gx * cellPx, gz * cellPx, Math.ceil(cellPx), Math.ceil(cellPx));
      }
    }

    terrainCacheRef.current = { seed: terrain.seed, canvas: offscreen };
  }, [worldState.terrain]);

  // Draw live tactical overlay at throttled HUD cadence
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
      ctx.fillStyle = '#14202c';
      ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);
    }

    // 1. Boundary stone territory rings
    const territoryRadiusPx = ((BOUNDARY_RADIUS * TILE_SIZE) / WORLD_SIZE) * CANVAS_PX;
    for (const s of worldState.structures.values()) {
      if (s.blueprint !== 'boundary_stone') continue;
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const tribeColor = s.tribeId
        ? (worldState.tribes.get(s.tribeId)?.color ?? '#e6a84c')
        : '#9aa2aa';
      ctx.beginPath();
      ctx.arc(cx, cy, territoryRadiusPx, 0, Math.PI * 2);
      ctx.fillStyle = `${tribeColor}24`;
      ctx.fill();
      ctx.strokeStyle = `${tribeColor}cc`;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    // 2. Structures
    for (const s of worldState.structures.values()) {
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const isFinance =
        s.blueprint === 'market_hall' ||
        s.blueprint === 'bank' ||
        s.blueprint === 'treasury' ||
        s.blueprint === 'mint';
      const isFire = s.blueprint === 'campfire' && s.lit && s.fuel > 0;
      ctx.fillStyle = isFinance ? '#f4c430' : isFire ? '#ff7b29' : '#d6cbb8';
      const size = isFinance ? 4.5 : 3;
      ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
    }

    // 3. Citizens
    for (const agent of worldState.agents.values()) {
      const { cx, cy } = worldToCanvas(agent.x, agent.z);
      const isSelected = selectedEntity?.kind === 'agent' && selectedEntity.id === agent.id;
      const isOwned = ownedAgentIds.has(agent.id);

      ctx.beginPath();
      ctx.arc(cx, cy, isSelected ? 4.2 : isOwned ? 3.5 : 2.6, 0, Math.PI * 2);
      if (agent.status === 'soul') {
        ctx.fillStyle = '#38e8ff';
      } else if (agent.aggressor) {
        ctx.fillStyle = '#f87171';
      } else if (isOwned) {
        ctx.fillStyle = '#fde047';
      } else if (agent.status === 'sleeping') {
        ctx.fillStyle = '#93c5fd';
      } else {
        ctx.fillStyle = '#f8fafc';
      }
      ctx.fill();

      if (isSelected || isOwned) {
        ctx.strokeStyle = isSelected ? '#38e8ff' : '#e6a84c';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // 4. Wilderness Caravan (prominent golden diamond)
    for (const caravan of worldState.caravans.values()) {
      const { cx, cy } = worldToCanvas(caravan.x, caravan.z);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#f4c430';
      ctx.strokeStyle = '#121923';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-4, -4, 8, 8);
      ctx.strokeRect(-4, -4, 8, 8);
      ctx.restore();
    }

    // Subtle compass border ticks
    ctx.strokeStyle = 'rgba(230, 168, 76, 0.25)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, CANVAS_PX - 1, CANVAS_PX - 1);
  }, [collapsed, worldState, selectedEntity, ownedAgentIds]);

  const handleMapPointer = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { x, z } = canvasToWorld(clientX, clientY, canvas.getBoundingClientRect());
    onFlyTo(x, z);
  };

  return (
    <aside className="minimap-shell glass-panel">
      <div className="minimap-header">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: 600 }}>
          <MapIcon size={12} color="#e6a84c" />
          荒野战术图 ({GRID_SIZE}×{GRID_SIZE})
        </span>
        <button
          type="button"
          className="btn btn-sm btn-icon"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? '展开小地图' : '折叠小地图'}
        >
          {collapsed ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      {!collapsed && (
        <>
          <canvas
            ref={canvasRef}
            width={CANVAS_PX}
            height={CANVAS_PX}
            className="minimap-canvas"
            title="点击或拖拽飞往目标区域"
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
          <div className="minimap-legend">
            <span>
              <i className="legend-dot" style={{ background: '#fde047' }} />
              己方
            </span>
            <span>
              <i className="legend-dot" style={{ background: '#f8fafc' }} />
              公民
            </span>
            <span>
              <i className="legend-dot" style={{ background: '#f4c430' }} />
              金融/商队
            </span>
            <span>
              <i className="legend-dot" style={{ background: '#ff7b29' }} />
              篝火
            </span>
          </div>
        </>
      )}
    </aside>
  );
}
