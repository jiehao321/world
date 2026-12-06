import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Compass } from 'lucide-react';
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

// Antique hand-tinted Renaissance parchment cartography palette
const BIOME_PARCHMENT_COLORS: Record<BiomeType, string> = {
  meadow: '#d6c69c',
  forest: '#a4ae7d',
  rockland: '#bfb49b',
  river: '#4d7c94',
  highland: '#c9c1ae',
};

const CANVAS_PX = 200;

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

  // Build cached hand-tinted antique cartography bitmap whenever terrain changes
  useEffect(() => {
    const terrain = worldState.terrain;
    if (!terrain) return;
    if (terrainCacheRef.current && terrainCacheRef.current.seed === terrain.seed) return;

    const offscreen = document.createElement('canvas');
    offscreen.width = CANVAS_PX;
    offscreen.height = CANVAS_PX;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return;

    // Surrounding cartographic sea tone
    ctx.fillStyle = '#476e84';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

    const cellPx = CANVAS_PX / terrain.gridSize;
    const fordSet = new Set(terrain.fords.map((f) => `${f.gx},${f.gz}`));

    for (let gz = 0; gz < terrain.gridSize; gz += 1) {
      for (let gx = 0; gx < terrain.gridSize; gx += 1) {
        const edgeDist = Math.min(gx, gz, terrain.gridSize - 1 - gx, terrain.gridSize - 1 - gz);
        if (edgeDist < 2) {
          ctx.fillStyle = '#5a8398';
        } else {
          const idx = gz * terrain.gridSize + gx;
          const biome = terrain.biomes[idx] ?? 'meadow';
          ctx.fillStyle = fordSet.has(`${gx},${gz}`) ? '#b6894b' : BIOME_PARCHMENT_COLORS[biome];
        }
        ctx.fillRect(gx * cellPx, gz * cellPx, Math.ceil(cellPx), Math.ceil(cellPx));
      }
    }

    // Subtle medieval rhumb/grid cartography lines
    ctx.strokeStyle = 'rgba(78, 52, 26, 0.14)';
    ctx.lineWidth = 0.75;
    for (let k = 1; k < 4; k += 1) {
      const p = (CANVAS_PX / 4) * k;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, CANVAS_PX);
      ctx.moveTo(0, p);
      ctx.lineTo(CANVAS_PX, p);
      ctx.stroke();
    }

    // Warm aged-vellum vignette around map edges
    const vig = ctx.createRadialGradient(
      CANVAS_PX * 0.5,
      CANVAS_PX * 0.5,
      CANVAS_PX * 0.25,
      CANVAS_PX * 0.5,
      CANVAS_PX * 0.5,
      CANVAS_PX * 0.72,
    );
    vig.addColorStop(0, 'rgba(130, 92, 42, 0)');
    vig.addColorStop(1, 'rgba(54, 34, 16, 0.36)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

    terrainCacheRef.current = { seed: terrain.seed, canvas: offscreen };
  }, [worldState.terrain]);

  // Draw live heraldic overlay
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
      ctx.fillStyle = '#d4c49a';
      ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);
    }

    // 1. Territory borders
    const territoryRadiusPx = ((BOUNDARY_RADIUS * TILE_SIZE) / WORLD_SIZE) * CANVAS_PX;
    for (const s of worldState.structures.values()) {
      if (s.blueprint !== 'boundary_stone') continue;
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const tribeColor = s.tribeId
        ? (worldState.tribes.get(s.tribeId)?.color ?? '#9b2c24')
        : '#6e5840';
      ctx.beginPath();
      ctx.arc(cx, cy, territoryRadiusPx, 0, Math.PI * 2);
      ctx.fillStyle = `${tribeColor}24`;
      ctx.fill();
      ctx.strokeStyle = `${tribeColor}cc`;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 2. Architectural landmarks (gold squares for civic/finance, sepia stone for cottages)
    for (const s of worldState.structures.values()) {
      const { cx, cy } = worldToCanvas(s.x, s.z);
      const isCivic =
        s.blueprint === 'market_hall' ||
        s.blueprint === 'bank' ||
        s.blueprint === 'treasury' ||
        s.blueprint === 'mint';
      const isFire = s.blueprint === 'campfire' && s.lit && s.fuel > 0;
      ctx.fillStyle = isCivic ? '#c4861e' : isFire ? '#c94a1c' : '#4a3724';
      const size = isCivic ? 5 : 3.2;
      ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
      if (isCivic) {
        ctx.strokeStyle = '#fff3cf';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(cx - size / 2, cy - size / 2, size, size);
      }
    }

    // 3. Autonomous citizens
    for (const agent of worldState.agents.values()) {
      const { cx, cy } = worldToCanvas(agent.x, agent.z);
      const isSelected = selectedEntity?.kind === 'agent' && selectedEntity.id === agent.id;
      const isOwned = ownedAgentIds.has(agent.id);

      ctx.beginPath();
      ctx.arc(cx, cy, isSelected ? 4.4 : isOwned ? 3.6 : 2.8, 0, Math.PI * 2);
      if (agent.status === 'soul') {
        ctx.fillStyle = '#2d7d96';
      } else if (agent.aggressor) {
        ctx.fillStyle = '#a8221c';
      } else if (isOwned) {
        ctx.fillStyle = '#d99622';
      } else {
        ctx.fillStyle = '#8e2822';
      }
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#fff2b2' : '#f7ead0';
      ctx.lineWidth = isSelected ? 1.8 : 1;
      ctx.stroke();
    }

    // 4. Merchant Caravan (gilded diamond)
    for (const caravan of worldState.caravans.values()) {
      const { cx, cy } = worldToCanvas(caravan.x, caravan.z);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = '#e3b242';
      ctx.strokeStyle = '#332010';
      ctx.lineWidth = 1.2;
      ctx.fillRect(-4, -4, 8, 8);
      ctx.strokeRect(-4, -4, 8, 8);
      ctx.restore();
    }

    // Cardinal compass rose letters
    ctx.font = '700 9px "Cinzel", Georgia, serif';
    ctx.fillStyle = 'rgba(46, 30, 14, 0.78)';
    ctx.textAlign = 'center';
    ctx.fillText('N', CANVAS_PX * 0.5, 11);
    ctx.fillText('S', CANVAS_PX * 0.5, CANVAS_PX - 4);
    ctx.textAlign = 'left';
    ctx.fillText('W', 4, CANVAS_PX * 0.5 + 3);
    ctx.textAlign = 'right';
    ctx.fillText('E', CANVAS_PX - 4, CANVAS_PX * 0.5 + 3);

    // Double sepia map frame border
    ctx.strokeStyle = 'rgba(72, 46, 22, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(1, 1, CANVAS_PX - 2, CANVAS_PX - 2);
  }, [collapsed, worldState, selectedEntity, ownedAgentIds]);

  const handleMapPointer = (clientX: number, clientY: number): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { x, z } = canvasToWorld(clientX, clientY, canvas.getBoundingClientRect());
    onFlyTo(x, z);
  };

  return (
    <aside className="minimap-shell imperial-frame">
      <div className="minimap-header">
        <span className="minimap-title">
          <Compass size={13} color="#e5bc66" />
          <span>
            堪舆舆图 ({GRID_SIZE}×{GRID_SIZE})
          </span>
        </span>
        <button
          type="button"
          className="btn-brass-icon"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? '展开舆图' : '收起舆图'}
        >
          {collapsed ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      {!collapsed && (
        <>
          <div className="minimap-canvas-frame">
            <canvas
              ref={canvasRef}
              width={CANVAS_PX}
              height={CANVAS_PX}
              className="minimap-canvas"
              title="点击或拖拽飞往大陆任意角落"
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
          <div className="minimap-legend">
            <span>
              <i style={{ background: '#8e2822' }} /> 市民
            </span>
            <span>
              <i style={{ background: '#c4861e' }} /> 市集/钱庄
            </span>
            <span>
              <i style={{ background: '#4a3724' }} /> 建筑
            </span>
          </div>
        </>
      )}
    </aside>
  );
}
