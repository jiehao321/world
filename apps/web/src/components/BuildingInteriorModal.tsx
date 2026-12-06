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
  type CityBuildingSpec,
  type CityPulseSnapshot,
  type PublicAgentSummary,
  type PublicStructureSummary,
} from '@world/shared';
import {
  getAgentPortraitUrl,
  getFolkSpriteRect,
  getSharedPixelAssets,
  hashAgentToFolkIndex,
  type SpriteDirection,
} from '../engine/PixelAssetStore.js';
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

const ROOM_W = 620;
const ROOM_H = 264;

function computeOccupantRoomSlot(idx: number, elapsedSec: number): { x: number; y: number } {
  const slotX = 118 + (idx % 3) * 190 + Math.sin(elapsedSec * 0.7 + idx * 2.1) * 14;
  const slotY = 160 + Math.floor(idx / 3) * 44;
  return { x: slotX, y: slotY };
}

function drawRoomInteriorCanvas(
  ctx: CanvasRenderingContext2D,
  spec: CityBuildingSpec,
  worldState: WorldState,
  occupants: readonly PublicAgentSummary[],
  visitorPos: { x: number; y: number; dir: SpriteDirection; walking: boolean; phase: number },
  visitorName: string,
  activeChatAgentId: string | null,
  roomBubbles: ReadonlyMap<string, string>,
  elapsedSec: number,
): void {
  const { interior } = spec;
  const phase = worldState.worldTime.phase;
  const isNight = phase === 'night' || phase === 'dusk';

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, ROOM_W, ROOM_H);

  // 1. Cutaway Back Wall & Architectural Wainscoting
  ctx.fillStyle = interior.wallColor;
  ctx.fillRect(0, 0, ROOM_W, 74);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  ctx.fillRect(0, 62, ROOM_W, 12);
  ctx.fillStyle = interior.accentColor;
  ctx.globalAlpha = 0.42;
  ctx.fillRect(0, 60, ROOM_W, 2);
  ctx.globalAlpha = 1;

  // Live Weather/Time Windows along the back wall (flanking left & right cleanly, skipped for dark cinema & underground metro)
  const skyColor =
    phase === 'night'
      ? '#0f1d38'
      : phase === 'dusk'
        ? '#9d4c67'
        : phase === 'dawn'
          ? '#d98a5f'
          : '#69b5e6';
  if (interior.theme !== 'neon_cinema' && interior.theme !== 'metro_platform') {
    for (const wx of [40, 500]) {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(wx - 3, 13, 86, 40);
      ctx.fillStyle = skyColor;
      ctx.fillRect(wx, 16, 80, 34);
      if (isNight) {
        ctx.fillStyle = '#fde047';
        ctx.fillRect(wx + 12, 24, 3, 3);
        ctx.fillRect(wx + 56, 20, 2, 2);
        ctx.fillRect(wx + 38, 30, 2, 2);
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.fillRect(wx + 10, 22, 22, 6);
        ctx.fillRect(wx + 48, 28, 18, 5);
      }
      // Window mullions
      ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
      ctx.fillRect(wx + 39, 16, 2, 34);
      ctx.fillRect(wx, 32, 80, 2);
    }
  } else if (interior.theme === 'metro_platform') {
    // Sleek backlit subway station line strip along the tiled back wall
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(140, 20, 340, 28);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(144, 24, 332, 4);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(144, 42, 332, 3);
    ctx.font = '700 10px "PingFang SC", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText('STAR CITY METRO · 1号线 环城快线', 310, 38);
  }

  // 2. Checkered / Tiled Floor
  const tile = 26;
  for (let y = 74; y < ROOM_H; y += tile) {
    for (let x = 0; x < ROOM_W; x += tile) {
      const alt = ((x / tile + (y - 74) / tile) | 0) % 2 === 0;
      ctx.fillStyle = alt ? interior.floorColor : interior.floorAccent;
      ctx.fillRect(x, y, tile, tile);
    }
  }
  // Subtle wall shadow cast on floor
  ctx.fillStyle = 'rgba(9, 15, 26, 0.25)';
  ctx.fillRect(0, 74, ROOM_W, 10);

  // Side walls cutaway border
  ctx.fillStyle = '#0e1624';
  ctx.fillRect(0, 0, 12, ROOM_H);
  ctx.fillRect(ROOM_W - 12, 0, 12, ROOM_H);
  ctx.fillRect(0, ROOM_H - 10, 260, 10);
  ctx.fillRect(360, ROOM_H - 10, ROOM_W - 360, 10);

  // Welcoming Doorway Welcome Mat at bottom center (260..360)
  ctx.fillStyle = interior.accentColor;
  ctx.globalAlpha = 0.26;
  ctx.fillRect(268, ROOM_H - 22, 84, 16);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = interior.accentColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(268.5, ROOM_H - 21.5, 83, 15);
  ctx.font = '700 9px "PingFang SC", sans-serif';
  ctx.fillStyle = '#fef08a';
  ctx.textAlign = 'center';
  ctx.fillText('▲ 入口大门', 310, ROOM_H - 11);

  // 3. Theme-Specific 2.5D Pixel Furniture & Props!
  const drawDesk = (
    x: number,
    y: number,
    w: number,
    h: number,
    topCol: string,
    frontCol: string,
  ) => {
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(x + 3, y + h - 2, w, 6);
    ctx.fillStyle = topCol;
    ctx.fillRect(x, y, w, h - 10);
    ctx.fillStyle = frontCol;
    ctx.fillRect(x, y + h - 10, w, 10);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.6)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  };

  const t = interior.theme;
  if (t === 'marble_bank') {
    // Brass vault door centered on back wall + marble teller counters
    ctx.fillStyle = '#475569';
    ctx.fillRect(284, 12, 52, 58);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(310, 41, 14, 0, Math.PI * 2);
    ctx.stroke();
    drawDesk(60, 102, 180, 32, '#e7dfd0', '#8d7a63');
    drawDesk(380, 102, 180, 32, '#e7dfd0', '#8d7a63');
    // Brass teller cages
    ctx.fillStyle = '#facc15';
    for (let gx = 76; gx <= 220; gx += 32) ctx.fillRect(gx, 92, 4, 14);
    for (let gx = 396; gx <= 540; gx += 32) ctx.fillRect(gx, 92, 4, 14);
  } else if (t === 'trading_floor') {
    // Giant glowing live stock ticker screen on back wall + dual trading desks
    ctx.fillStyle = '#09111e';
    ctx.fillRect(140, 12, 340, 48);
    ctx.strokeStyle = '#38bdf8';
    ctx.strokeRect(140.5, 12.5, 339, 47);
    const pulse = Math.sin(elapsedSec * 2.5);
    for (let i = 0; i < 16; i += 1) {
      const barH = 8 + Math.round((Math.sin(elapsedSec * 1.8 + i * 0.7) + 1) * 12);
      ctx.fillStyle = i % 3 === 0 ? '#f87171' : '#34d399';
      ctx.fillRect(156 + i * 19, 52 - barH, 10, barH);
    }
    ctx.fillStyle = pulse > 0 ? '#fde047' : '#38bdf8';
    ctx.fillRect(150, 18, 6, 6);
    drawDesk(68, 114, 160, 28, '#334155', '#1e293b');
    drawDesk(392, 114, 160, 28, '#334155', '#1e293b');
  } else if (t === 'hospital_ward' || t === 'pharmacy_shop') {
    // Crisp hospital beds + green medical cross + triage counter
    ctx.fillStyle = '#10b981';
    ctx.fillRect(304, 16, 12, 36);
    ctx.fillRect(292, 28, 36, 12);
    drawDesk(226, 98, 168, 28, '#f8fafc', '#94a3b8');
    if (t === 'hospital_ward') {
      for (const bx of [54, 480]) {
        drawDesk(bx, 114, 86, 48, '#f1f5f9', '#64748b');
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(bx + 6, 126, 74, 24);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(bx + 10, 118, 22, 10);
      }
    } else {
      for (const sx of [46, 434]) {
        drawDesk(sx, 106, 140, 26, '#ecfeff', '#0e7490');
        ctx.fillStyle = '#22d3ee';
        ctx.fillRect(sx + 10, 110, 120, 6);
      }
    }
  } else if (t === 'metro_platform') {
    // Underground railway track pit at top + animated passing pixel subway train!
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(12, 74, ROOM_W - 24, 58);
    ctx.fillStyle = '#64748b';
    ctx.fillRect(12, 92, ROOM_W - 24, 3);
    ctx.fillRect(12, 114, ROOM_W - 24, 3);
    // Animated sleek Star City blue-gold metro car!
    const trainX = ((elapsedSec * 90) % (ROOM_W + 320)) - 260;
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(Math.round(trainX), 82, 220, 38);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(Math.round(trainX), 112, 220, 4);
    for (let wx = 16; wx < 200; wx += 36) {
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(Math.round(trainX + wx), 89, 24, 15);
    }
    // Yellow tactile safety line along platform edge
    ctx.fillStyle = '#facc15';
    ctx.fillRect(12, 134, ROOM_W - 24, 6);
    // Ticket turnstiles near bottom
    for (const gx of [110, 150, 440, 480]) {
      drawDesk(gx, 198, 24, 22, '#cbd5e1', '#475569');
    }
  } else if (t === 'neon_cinema') {
    // Wide glowing cinema screen + rows of crimson velvet seats!
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(100, 10, 420, 56);
    const filmGrad = ctx.createLinearGradient(108, 14, 512, 62);
    filmGrad.addColorStop(0, '#38bdf8');
    filmGrad.addColorStop(0.5, '#f472b6');
    filmGrad.addColorStop(1, '#facc15');
    ctx.fillStyle = filmGrad;
    ctx.globalAlpha = 0.72 + Math.sin(elapsedSec * 3) * 0.12;
    ctx.fillRect(108, 14, 404, 48);
    ctx.globalAlpha = 1;
    for (const ry of [112, 152]) {
      for (let sx = 96; sx <= 496; sx += 44) {
        if (sx >= 260 && sx <= 330) continue; // center aisle
        drawDesk(sx, ry, 30, 22, '#be123c', '#881337');
      }
    }
  } else if (t === 'jazz_bar') {
    // Spotlight jazz stage + mahogany bar counter with glowing amber bottles
    ctx.fillStyle = '#4c1d24';
    ctx.fillRect(46, 86, 150, 62);
    ctx.fillStyle = 'rgba(253, 224, 71, 0.18)';
    ctx.beginPath();
    ctx.arc(120, 114, 44, 0, Math.PI * 2);
    ctx.fill();
    drawDesk(340, 96, 220, 32, '#78350f', '#451a03');
    for (let bx = 356; bx <= 536; bx += 22) {
      ctx.fillStyle = bx % 44 === 0 ? '#f59e0b' : '#fb7185';
      ctx.fillRect(bx, 86, 6, 12);
    }
  } else if (t === 'cozy_cafe' || t === 'dept_mall') {
    drawDesk(180, 94, 260, 30, '#e7c697', '#7c4d2b');
    // Rising pixel coffee steam!
    const steamY = Math.round(Math.sin(elapsedSec * 4) * 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(224, 82 + steamY, 3, 6);
    ctx.fillRect(232, 78 - steamY, 3, 6);
    for (const [tx, ty] of [
      [88, 152],
      [476, 152],
      [120, 200],
      [444, 200],
    ] as const) {
      drawDesk(tx, ty, 54, 28, '#fef3c7', '#92400e');
    }
  } else if (t === 'bookstore_lib' || t === 'press_newsroom') {
    for (const bx of [54, 174, 344, 464]) {
      drawDesk(bx, 88, 96, 30, '#78350f', '#451a03');
      for (let s = 0; s < 10; s += 1) {
        ctx.fillStyle = ['#ef4444', '#38bdf8', '#facc15', '#34d399', '#c084fc'][s % 5]!;
        ctx.fillRect(bx + 6 + s * 8, 92, 6, 10);
      }
    }
    drawDesk(220, 154, 180, 30, '#b45309', '#78350f');
  } else if (t === 'conservatory') {
    for (const [fx, fy] of [
      [64, 104],
      [446, 104],
      [64, 178],
      [446, 178],
    ] as const) {
      drawDesk(fx, fy, 110, 36, '#15803d', '#78350f');
      for (let d = 0; d < 6; d += 1) {
        ctx.fillStyle = d % 2 === 0 ? '#f472b6' : '#fef08a';
        ctx.fillRect(fx + 12 + d * 16, fy + 8 + (d % 2) * 8, 6, 6);
      }
    }
  } else if (t === 'waterfront_lounge') {
    // Shimmering East Canal water right outside top terrace railing!
    ctx.fillStyle = '#1e6e9b';
    ctx.fillRect(12, 10, ROOM_W - 24, 58);
    for (let i = 0; i < 12; i += 1) {
      const wave = Math.sin(elapsedSec * 2.2 + i) * 8;
      ctx.fillStyle = 'rgba(186, 230, 253, 0.45)';
      ctx.fillRect(Math.round(36 + i * 48 + wave), 28 + (i % 3) * 12, 18, 2);
    }
    drawDesk(100, 134, 110, 30, '#a16207', '#713f12');
    drawDesk(410, 134, 110, 30, '#a16207', '#713f12');
  } else if (t === 'cozy_home') {
    // Cozy Residential Apartment / Villa: woven living-room rug, comfy bed + pillow, bookshelf, sofa & warm lamp!
    ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
    ctx.fillRect(198, 128, 224, 72);
    ctx.strokeStyle = interior.accentColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(198.5, 128.5, 223, 71);
    // Cozy Bed on left
    drawDesk(46, 94, 108, 64, '#f8fafc', '#7c5b3e');
    ctx.fillStyle = interior.accentColor;
    ctx.fillRect(52, 114, 96, 32);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(58, 98, 34, 12);
    // Bookshelf + Warm Floor Lamp at center-top
    drawDesk(238, 84, 144, 26, '#78350f', '#451a03');
    for (let s = 0; s < 12; s += 1) {
      ctx.fillStyle = ['#f87171', '#38bdf8', '#facc15', '#4ade80'][s % 4]!;
      ctx.fillRect(246 + s * 11, 88, 7, 10);
    }
    // Sofa & Coffee Table on right
    drawDesk(452, 104, 116, 34, interior.accentColor, '#475569');
    drawDesk(472, 150, 76, 24, '#e7c697', '#78350f');
  } else if (t === 'fitness_club') {
    // Cardio Treadmills + Rubber Gym Mat + Free-Weight Rack
    ctx.fillStyle = 'rgba(52, 211, 153, 0.12)';
    ctx.fillRect(190, 130, 240, 68);
    for (const tx of [64, 154, 396, 486]) {
      drawDesk(tx, 96, 68, 42, '#1e293b', '#475569');
      ctx.fillStyle = '#34d399';
      ctx.fillRect(tx + 12, 98, 44, 6);
    }
  } else {
    // Civic Hall / Police HQ / Grand Hotel
    drawDesk(210, 96, 200, 30, '#cbd5e1', '#475569');
    drawDesk(74, 158, 92, 34, interior.accentColor, '#334155');
    drawDesk(454, 158, 92, 34, interior.accentColor, '#334155');
  }

  // 4. Render Real Live Citizens Inside + Visitor Avatar using `folk_32x32.png`!
  const assets = getSharedPixelAssets();
  const folkSheet = assets.get('char_folk');
  const characters: Array<{
    id: string;
    x: number;
    y: number;
    label: string;
    folkIdx: number;
    dir: SpriteDirection;
    frame: 0 | 1 | 2;
    isVisitor: boolean;
    isChatTarget: boolean;
    speech?: string;
  }> = [];

  occupants.slice(0, 6).forEach((agent, idx) => {
    const { x: slotX, y: slotY } = computeOccupantRoomSlot(idx, elapsedSec);
    const liveSpeech =
      roomBubbles.get(agent.id) ?? worldState.speeches.find((s) => s.agentId === agent.id)?.text;
    characters.push({
      id: agent.id,
      x: slotX,
      y: slotY,
      label: agent.name,
      folkIdx: hashAgentToFolkIndex(agent.id),
      dir: Math.cos(elapsedSec * 0.7 + idx * 2.1) >= 0 ? 'right' : 'left',
      frame: Math.floor(elapsedSec * 4 + idx) % 2 === 0 ? 0 : 2,
      isVisitor: false,
      isChatTarget: activeChatAgentId === agent.id,
      ...(liveSpeech ? { speech: liveSpeech } : {}),
    });
  });

  const visitorBubble = roomBubbles.get('__visitor__');
  const walkCycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
  characters.push({
    id: '__visitor__',
    x: visitorPos.x,
    y: visitorPos.y,
    label: `★ ${visitorName}`,
    folkIdx: 6,
    dir: visitorPos.dir,
    frame: visitorPos.walking ? walkCycle[Math.floor(visitorPos.phase) % 4]! : 1,
    isVisitor: true,
    isChatTarget: false,
    ...(visitorBubble ? { speech: visitorBubble } : {}),
  });

  characters.sort((a, b) => a.y - b.y);
  for (const ch of characters) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
    ctx.beginPath();
    ctx.ellipse(ch.x, ch.y + 2, 12, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    if (ch.isVisitor || ch.isChatTarget) {
      ctx.strokeStyle = ch.isVisitor ? '#facc15' : '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(ch.x, ch.y + 2, 15, 6.5, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (folkSheet) {
      const rect = getFolkSpriteRect(ch.folkIdx, ch.dir, ch.frame);
      ctx.drawImage(
        folkSheet,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        Math.round(ch.x - 20),
        Math.round(ch.y - 36),
        40,
        40,
      );
    }

    ctx.font = '700 10px "PingFang SC", sans-serif';
    const tw = Math.ceil(ctx.measureText(ch.label).width);
    const pw = tw + 10;
    ctx.fillStyle = ch.isVisitor ? 'rgba(30, 27, 16, 0.92)' : 'rgba(15, 23, 42, 0.88)';
    ctx.fillRect(Math.round(ch.x - pw * 0.5), Math.round(ch.y + 6), pw, 15);
    ctx.strokeStyle = ch.isVisitor ? '#facc15' : '#38bdf8';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(ch.x - pw * 0.5) + 0.5, Math.round(ch.y + 6.5), pw - 1, 14);
    ctx.fillStyle = ch.isVisitor ? '#fef08a' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch.label, Math.round(ch.x), Math.round(ch.y + 14));

    // Render live indoor speech bubble right above speaking character!
    if (ch.speech) {
      const clipped = ch.speech.length > 26 ? `${ch.speech.slice(0, 25)}…` : ch.speech;
      ctx.font = '600 10px "PingFang SC", sans-serif';
      const bw = Math.min(260, Math.ceil(ctx.measureText(clipped).width) + 14);
      const bx = Math.max(8, Math.min(ROOM_W - bw - 8, Math.round(ch.x - bw * 0.5)));
      const by = Math.max(8, Math.round(ch.y - 56));
      ctx.fillStyle = ch.isVisitor ? 'rgba(254, 249, 195, 0.96)' : 'rgba(248, 250, 252, 0.96)';
      ctx.fillRect(bx, by, bw, 18);
      ctx.strokeStyle = ch.isVisitor ? '#eab308' : '#0284c7';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 17);
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'center';
      ctx.fillText(clipped, Math.round(bx + bw * 0.5), Math.round(by + 9.5));
    }
  }

  // Subtle cozy warm interior lighting vignette at dusk/night
  if (isNight) {
    const grad = ctx.createRadialGradient(
      ROOM_W * 0.5,
      ROOM_H * 0.45,
      40,
      ROOM_W * 0.5,
      ROOM_H * 0.45,
      ROOM_W * 0.56,
    );
    grad.addColorStop(0, 'rgba(253, 224, 71, 0.08)');
    grad.addColorStop(1, 'rgba(9, 15, 28, 0.32)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, ROOM_W, ROOM_H);
  }
}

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
    x: 310,
    y: 222,
    destX: 310,
    destY: 222,
    dir: 'up',
    walking: false,
    phase: 0,
  });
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
        drawRoomInteriorCanvas(
          ctx,
          spec,
          worldState,
          occupants,
          v,
          visitorName,
          chatTargetId,
          roomBubbles,
          elapsed,
        );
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
      const slot = computeOccupantRoomSlot(i, elapsedRef.current);
      if (Math.abs(rx - slot.x) <= 24 && ry >= slot.y - 38 && ry <= slot.y + 18) {
        const picked = visibleOcc[i]!;
        setChatTargetId(picked.id);
        visitorRef.current.destX = Math.max(36, Math.min(ROOM_W - 36, slot.x));
        visitorRef.current.destY = Math.max(122, Math.min(ROOM_H - 28, slot.y + 28));
        return;
      }
    }

    visitorRef.current.destX = Math.max(32, Math.min(ROOM_W - 32, rx));
    visitorRef.current.destY = Math.max(118, Math.min(ROOM_H - 28, ry));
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
