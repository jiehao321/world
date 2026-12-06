import { type CityBuildingSpec, type DayPhase, type PublicAgentSummary } from '@world/shared';
import {
  INTERIOR_SPRITE_RECTS,
  getFolkSpriteRect,
  getSharedPixelAssets,
  hashAgentToFolkIndex,
  type InteriorSpriteKey,
  type SpriteDirection,
} from './PixelAssetStore.js';

export const INDOOR_STAGE_W = 720;
export const INDOOR_STAGE_H = 340;
const WALL_TOP_H = 78;

type FloorStyle = 'parquet' | 'marble' | 'ceramic' | 'dark_slate' | 'velvet_carpet' | 'deck_wood';

interface FloorZone {
  readonly x: number;
  readonly w: number;
  readonly style: FloorStyle;
  readonly label?: string;
}

interface PartitionWall {
  readonly x: number;
  readonly y0: number;
  readonly y1: number;
  readonly doorY0: number;
  readonly doorY1: number;
}

interface PlacedRug {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly useAtlasSprite?: boolean;
  readonly fillColor?: string;
  readonly borderColor?: string;
}

interface PlacedFurniture {
  readonly sprite: InteriorSpriteKey;
  /** Center X on stage */
  readonly x: number;
  /** Bottom anchor Y on stage (used for 2.5D painter's Y-sort & floor collision) */
  readonly y: number;
  readonly scale?: number;
  /** Optional collision box height at base (0 disables blocking, e.g. wall-hung or rug) */
  readonly solidDepth?: number;
}

interface WallDecor {
  readonly kind: 'window' | 'painting' | 'clock' | 'neon' | 'ticker' | 'med_cross' | 'noren';
  readonly x: number;
  readonly w?: number;
  readonly text?: string;
  readonly color?: string;
}

export interface IndoorRoomBlueprint {
  readonly zones: readonly FloorZone[];
  readonly partitions: readonly PartitionWall[];
  readonly rugs: readonly PlacedRug[];
  readonly wallDecors: readonly WallDecor[];
  readonly furniture: readonly PlacedFurniture[];
  readonly slots: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly lampPoints: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly r: number;
  }>;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Builds a rich, multi-room HD-2D architectural interior blueprint for any Star City building.
 * Uses all 40 bespoke orthogonal furniture sprites in `interior_atlas.png` + partition walls & multi-zone floors.
 */
export function buildIndoorRoomBlueprint(spec: CityBuildingSpec): IndoorRoomBlueprint {
  const theme = spec.interior.theme;
  const idLower = `${spec.id}_${spec.asset}`.toLowerCase();
  const variant = hashString(spec.id) % 3;

  // Specialized storefront overrides so Ramen, Grocery, Bakery & Studio each look unmistakably authentic!
  if (idLower.includes('ramen')) {
    return {
      zones: [
        { x: 12, w: 428, style: 'parquet', label: '拉面吧台与卡座 · RAMEN DINING' },
        { x: 440, w: 268, style: 'ceramic', label: '煮面明档与冷饮 · NOODLE BAR' },
      ],
      partitions: [{ x: 440, y0: WALL_TOP_H, y1: 330, doorY0: 210, doorY1: 296 }],
      rugs: [
        {
          x: 296,
          y: 288,
          w: 120,
          h: 34,
          fillColor: 'rgba(185, 28, 28, 0.24)',
          borderColor: '#f59e0b',
        },
      ],
      wallDecors: [
        { kind: 'window', x: 48 },
        { kind: 'noren', x: 196, text: '一番豚骨 · 深夜食堂', color: '#dc2626' },
        { kind: 'clock', x: 404 },
        { kind: 'neon', x: 540, text: 'RAMEN', color: '#fb923c' },
      ],
      furniture: [
        { sprite: 'ramen_counter', x: 245, y: 158, scale: 1.12, solidDepth: 36 },
        { sprite: 'diner_booth', x: 116, y: 268, scale: 1.0, solidDepth: 48 },
        { sprite: 'diner_booth', x: 332, y: 264, scale: 0.96, solidDepth: 46 },
        { sprite: 'kitchen_counter', x: 548, y: 142, scale: 1.08, solidDepth: 32 },
        { sprite: 'drink_cooler', x: 658, y: 166, scale: 1.0, solidDepth: 34 },
        { sprite: 'checkout_counter', x: 562, y: 258, scale: 0.96, solidDepth: 36 },
        { sprite: 'plant_monstera', x: 48, y: 162, scale: 0.88, solidDepth: 22 },
      ],
      slots: [
        { x: 218, y: 192 },
        { x: 280, y: 192 },
        { x: 222, y: 268 },
        { x: 488, y: 248 },
        { x: 632, y: 268 },
        { x: 124, y: 186 },
      ],
      lampPoints: [
        { x: 245, y: 145, r: 120 },
        { x: 116, y: 245, r: 95 },
        { x: 560, y: 185, r: 110 },
      ],
    };
  }

  if (idLower.includes('grocery') || idLower.includes('market')) {
    return {
      zones: [
        { x: 12, w: 468, style: 'ceramic', label: '生鲜百货货架区 · FRESH AISLES' },
        { x: 480, w: 228, style: 'parquet', label: '收银与鲜花冷链 · CHECKOUT' },
      ],
      partitions: [{ x: 480, y0: WALL_TOP_H, y1: 330, doorY0: 196, doorY1: 294 }],
      rugs: [
        {
          x: 312,
          y: 292,
          w: 124,
          h: 32,
          fillColor: 'rgba(16, 185, 129, 0.2)',
          borderColor: '#34d399',
        },
      ],
      wallDecors: [
        { kind: 'window', x: 52 },
        { kind: 'neon', x: 228, text: 'FRESH 24H', color: '#34d399' },
        { kind: 'clock', x: 432 },
        { kind: 'window', x: 576 },
      ],
      furniture: [
        { sprite: 'grocery_shelf', x: 118, y: 162, scale: 1.06, solidDepth: 36 },
        { sprite: 'grocery_shelf', x: 268, y: 162, scale: 1.06, solidDepth: 36 },
        { sprite: 'drink_cooler', x: 404, y: 162, scale: 1.02, solidDepth: 34 },
        { sprite: 'flower_table', x: 132, y: 274, scale: 0.96, solidDepth: 42 },
        { sprite: 'bakery_counter', x: 594, y: 158, scale: 0.96, solidDepth: 36 },
        { sprite: 'checkout_counter', x: 590, y: 268, scale: 1.04, solidDepth: 38 },
      ],
      slots: [
        { x: 194, y: 208 },
        { x: 342, y: 214 },
        { x: 268, y: 278 },
        { x: 526, y: 242 },
        { x: 438, y: 252 },
        { x: 662, y: 222 },
      ],
      lampPoints: [
        { x: 200, y: 170, r: 140 },
        { x: 590, y: 200, r: 125 },
      ],
    };
  }

  switch (theme) {
    case 'cozy_home': {
      if (variant === 1) {
        return {
          zones: [
            { x: 12, w: 238, style: 'parquet', label: '书房客厅 · LOUNGE & STUDY' },
            { x: 250, w: 230, style: 'parquet', label: '阳光主卧 · MASTER BEDROOM' },
            { x: 480, w: 228, style: 'ceramic', label: '岛台餐厨 · ISLAND KITCHEN' },
          ],
          partitions: [
            { x: 250, y0: WALL_TOP_H, y1: 330, doorY0: 218, doorY1: 298 },
            { x: 480, y0: WALL_TOP_H, y1: 330, doorY0: 208, doorY1: 294 },
          ],
          rugs: [
            { x: 74, y: 196, w: 128, h: 76, useAtlasSprite: true },
            {
              x: 304,
              y: 292,
              w: 112,
              h: 32,
              fillColor: 'rgba(251, 191, 36, 0.18)',
              borderColor: '#f59e0b',
            },
          ],
          wallDecors: [
            { kind: 'window', x: 48 },
            { kind: 'painting', x: 174 },
            { kind: 'window', x: 316 },
            { kind: 'clock', x: 444 },
            { kind: 'window', x: 566 },
          ],
          furniture: [
            { sprite: 'bookshelf_wide', x: 86, y: 150, scale: 0.96, solidDepth: 30 },
            { sprite: 'tv_console', x: 192, y: 148, scale: 0.92, solidDepth: 28 },
            { sprite: 'sofa_l', x: 122, y: 244, scale: 1.0, solidDepth: 34 },
            { sprite: 'study_desk', x: 96, y: 314, scale: 0.86, solidDepth: 32 },
            { sprite: 'bed_double', x: 332, y: 168, scale: 1.04, solidDepth: 48 },
            { sprite: 'wardrobe_oak', x: 432, y: 162, scale: 0.96, solidDepth: 32 },
            { sprite: 'floor_lamp', x: 274, y: 158, scale: 0.92, solidDepth: 18 },
            { sprite: 'vanity_sink', x: 438, y: 286, scale: 0.88, solidDepth: 30 },
            { sprite: 'kitchen_counter', x: 564, y: 138, scale: 1.04, solidDepth: 30 },
            { sprite: 'fridge_steel', x: 658, y: 156, scale: 0.96, solidDepth: 32 },
            { sprite: 'island_bar', x: 592, y: 248, scale: 1.02, solidDepth: 36 },
            { sprite: 'plant_monstera', x: 668, y: 304, scale: 0.85, solidDepth: 20 },
          ],
          slots: [
            { x: 196, y: 204 },
            { x: 342, y: 224 },
            { x: 526, y: 202 },
            { x: 594, y: 286 },
            { x: 214, y: 278 },
            { x: 364, y: 272 },
          ],
          lampPoints: [
            { x: 132, y: 210, r: 125 },
            { x: 276, y: 140, r: 115 },
            { x: 590, y: 210, r: 120 },
          ],
        };
      }

      if (variant === 2) {
        return {
          zones: [
            { x: 12, w: 228, style: 'ceramic', label: '阳光餐厨 · DINING & KITCHEN' },
            { x: 240, w: 250, style: 'parquet', label: '会客起居厅 · LIVING SALON' },
            { x: 490, w: 218, style: 'parquet', label: '静谧卧室 · COZY BEDROOM' },
          ],
          partitions: [
            { x: 240, y0: WALL_TOP_H, y1: 330, doorY0: 214, doorY1: 296 },
            { x: 490, y0: WALL_TOP_H, y1: 330, doorY0: 214, doorY1: 296 },
          ],
          rugs: [
            { x: 304, y: 188, w: 136, h: 80, useAtlasSprite: true },
            {
              x: 306,
              y: 294,
              w: 112,
              h: 30,
              fillColor: 'rgba(56, 189, 248, 0.16)',
              borderColor: '#38bdf8',
            },
          ],
          wallDecors: [
            { kind: 'window', x: 54 },
            { kind: 'clock', x: 194 },
            { kind: 'painting', x: 332 },
            { kind: 'window', x: 556 },
          ],
          furniture: [
            { sprite: 'fridge_steel', x: 56, y: 156, scale: 0.96, solidDepth: 32 },
            { sprite: 'kitchen_counter', x: 154, y: 138, scale: 1.02, solidDepth: 30 },
            { sprite: 'dining_set', x: 124, y: 258, scale: 1.02, solidDepth: 46 },
            { sprite: 'tv_console', x: 316, y: 148, scale: 0.96, solidDepth: 28 },
            { sprite: 'bookshelf_wide', x: 428, y: 150, scale: 0.94, solidDepth: 30 },
            { sprite: 'sofa_l', x: 356, y: 238, scale: 1.02, solidDepth: 34 },
            { sprite: 'shoe_cabinet', x: 274, y: 312, scale: 0.84, solidDepth: 26 },
            { sprite: 'bed_double', x: 616, y: 168, scale: 1.04, solidDepth: 48 },
            { sprite: 'wardrobe_oak', x: 534, y: 160, scale: 0.94, solidDepth: 32 },
            { sprite: 'study_desk', x: 616, y: 284, scale: 0.92, solidDepth: 34 },
            { sprite: 'plant_monstera', x: 452, y: 298, scale: 0.86, solidDepth: 20 },
          ],
          slots: [
            { x: 288, y: 204 },
            { x: 196, y: 222 },
            { x: 544, y: 246 },
            { x: 368, y: 280 },
            { x: 82, y: 202 },
            { x: 432, y: 214 },
          ],
          lampPoints: [
            { x: 130, y: 215, r: 115 },
            { x: 365, y: 205, r: 135 },
            { x: 595, y: 205, r: 120 },
          ],
        };
      }

      // Default Residential Villa / Family Home (3 distinct rooms: Bedroom | Living & Study | Kitchen & Dining)
      return {
        zones: [
          { x: 12, w: 226, style: 'parquet', label: '温馨主卧 · BEDROOM' },
          { x: 238, w: 254, style: 'parquet', label: '客厅书房 · LIVING & STUDY' },
          { x: 492, w: 216, style: 'ceramic', label: '餐厨空间 · KITCHEN & DINING' },
        ],
        partitions: [
          { x: 238, y0: WALL_TOP_H, y1: 330, doorY0: 216, doorY1: 298 },
          { x: 492, y0: WALL_TOP_H, y1: 330, doorY0: 212, doorY1: 296 },
        ],
        rugs: [
          { x: 302, y: 186, w: 136, h: 78, useAtlasSprite: true },
          {
            x: 64,
            y: 232,
            w: 116,
            h: 52,
            fillColor: 'rgba(244, 114, 182, 0.14)',
            borderColor: '#f472b6',
          },
          {
            x: 306,
            y: 294,
            w: 112,
            h: 30,
            fillColor: 'rgba(251, 191, 36, 0.18)',
            borderColor: '#f59e0b',
          },
        ],
        wallDecors: [
          { kind: 'window', x: 52 },
          { kind: 'painting', x: 274 },
          { kind: 'clock', x: 446 },
          { kind: 'window', x: 566 },
        ],
        furniture: [
          { sprite: 'bed_double', x: 102, y: 170, scale: 1.05, solidDepth: 48 },
          { sprite: 'wardrobe_oak', x: 192, y: 162, scale: 0.96, solidDepth: 32 },
          { sprite: 'floor_lamp', x: 42, y: 162, scale: 0.94, solidDepth: 18 },
          { sprite: 'study_desk', x: 114, y: 288, scale: 0.92, solidDepth: 34 },
          { sprite: 'bookshelf_wide', x: 304, y: 150, scale: 0.96, solidDepth: 30 },
          { sprite: 'tv_console', x: 424, y: 148, scale: 0.94, solidDepth: 28 },
          { sprite: 'sofa_l', x: 368, y: 236, scale: 1.02, solidDepth: 34 },
          { sprite: 'plant_monstera', x: 272, y: 282, scale: 0.86, solidDepth: 20 },
          { sprite: 'shoe_cabinet', x: 446, y: 310, scale: 0.84, solidDepth: 26 },
          { sprite: 'kitchen_counter', x: 568, y: 138, scale: 1.04, solidDepth: 30 },
          { sprite: 'fridge_steel', x: 662, y: 156, scale: 0.96, solidDepth: 32 },
          { sprite: 'dining_set', x: 604, y: 268, scale: 1.0, solidDepth: 46 },
        ],
        slots: [
          { x: 308, y: 204 },
          { x: 186, y: 238 },
          { x: 534, y: 214 },
          { x: 360, y: 278 },
          { x: 72, y: 224 },
          { x: 536, y: 286 },
        ],
        lampPoints: [
          { x: 46, y: 135, r: 115 },
          { x: 365, y: 205, r: 140 },
          { x: 600, y: 215, r: 120 },
        ],
      };
    }

    case 'marble_bank':
      return {
        zones: [
          { x: 12, w: 208, style: 'dark_slate', label: '金库重地 · STEEL VAULT' },
          { x: 220, w: 300, style: 'marble', label: '理财柜台大厅 · TELLER HALL' },
          { x: 520, w: 188, style: 'marble', label: '贵宾理财室 · VIP WEALTH' },
        ],
        partitions: [
          { x: 220, y0: WALL_TOP_H, y1: 330, doorY0: 216, doorY1: 298 },
          { x: 520, y0: WALL_TOP_H, y1: 330, doorY0: 208, doorY1: 294 },
        ],
        rugs: [
          {
            x: 280,
            y: 208,
            w: 180,
            h: 78,
            fillColor: 'rgba(180, 83, 9, 0.16)',
            borderColor: '#facc15',
          },
          { x: 556, y: 196, w: 118, h: 74, useAtlasSprite: true },
        ],
        wallDecors: [
          { kind: 'clock', x: 270 },
          { kind: 'painting', x: 396 },
          { kind: 'window', x: 576 },
        ],
        furniture: [
          { sprite: 'vault_door', x: 116, y: 154, scale: 1.08, solidDepth: 36 },
          { sprite: 'cooler_filing', x: 96, y: 276, scale: 0.96, solidDepth: 34 },
          { sprite: 'bank_counter', x: 304, y: 162, scale: 1.04, solidDepth: 38 },
          { sprite: 'bank_counter', x: 440, y: 162, scale: 1.04, solidDepth: 38 },
          { sprite: 'plant_monstera', x: 252, y: 288, scale: 0.9, solidDepth: 22 },
          { sprite: 'reception_desk', x: 614, y: 158, scale: 0.98, solidDepth: 34 },
          { sprite: 'armchair_set', x: 614, y: 264, scale: 1.04, solidDepth: 34 },
        ],
        slots: [
          { x: 308, y: 212 },
          { x: 432, y: 212 },
          { x: 168, y: 238 },
          { x: 564, y: 218 },
          { x: 368, y: 268 },
          { x: 612, y: 302 },
        ],
        lampPoints: [
          { x: 116, y: 170, r: 105 },
          { x: 370, y: 200, r: 155 },
          { x: 614, y: 215, r: 120 },
        ],
      };

    case 'trading_floor':
      return {
        zones: [
          { x: 12, w: 468, style: 'dark_slate', label: '量化交易大厅 · QUANT TRADING FLOOR' },
          { x: 480, w: 228, style: 'parquet', label: '投委会决策室 · BOARDROOM' },
        ],
        partitions: [{ x: 480, y0: WALL_TOP_H, y1: 330, doorY0: 212, doorY1: 298 }],
        rugs: [
          {
            x: 526,
            y: 176,
            w: 146,
            h: 98,
            fillColor: 'rgba(30, 64, 175, 0.22)',
            borderColor: '#38bdf8',
          },
        ],
        wallDecors: [
          { kind: 'ticker', x: 76, w: 336 },
          { kind: 'clock', x: 438 },
          { kind: 'window', x: 566 },
        ],
        furniture: [
          { sprite: 'trader_desk', x: 108, y: 176, scale: 1.02, solidDepth: 40 },
          { sprite: 'trader_desk', x: 248, y: 176, scale: 1.02, solidDepth: 40 },
          { sprite: 'trader_desk', x: 388, y: 176, scale: 1.02, solidDepth: 40 },
          { sprite: 'cooler_filing', x: 82, y: 292, scale: 0.94, solidDepth: 32 },
          { sprite: 'sofa_l', x: 274, y: 284, scale: 0.96, solidDepth: 34 },
          { sprite: 'conference_table', x: 598, y: 226, scale: 1.06, solidDepth: 52 },
          { sprite: 'plant_monstera', x: 668, y: 306, scale: 0.85, solidDepth: 20 },
        ],
        slots: [
          { x: 176, y: 218 },
          { x: 318, y: 218 },
          { x: 422, y: 256 },
          { x: 526, y: 246 },
          { x: 598, y: 296 },
          { x: 164, y: 252 },
        ],
        lampPoints: [
          { x: 248, y: 185, r: 165 },
          { x: 598, y: 215, r: 130 },
        ],
      };

    case 'hospital_ward':
      return {
        zones: [
          { x: 12, w: 228, style: 'ceramic', label: '急诊分诊与药房 · TRIAGE & PHARMACY' },
          { x: 240, w: 468, style: 'ceramic', label: '住院监护病房 · INPATIENT WARD' },
        ],
        partitions: [{ x: 240, y0: WALL_TOP_H, y1: 330, doorY0: 210, doorY1: 298 }],
        rugs: [
          {
            x: 296,
            y: 292,
            w: 124,
            h: 32,
            fillColor: 'rgba(16, 185, 129, 0.16)',
            borderColor: '#10b981',
          },
        ],
        wallDecors: [
          { kind: 'med_cross', x: 112 },
          { kind: 'clock', x: 292 },
          { kind: 'window', x: 386 },
          { kind: 'window', x: 568 },
        ],
        furniture: [
          { sprite: 'pharmacy_cabinet', x: 84, y: 166, scale: 1.0, solidDepth: 34 },
          { sprite: 'reception_desk', x: 138, y: 262, scale: 0.96, solidDepth: 34 },
          { sprite: 'hospital_bed', x: 356, y: 196, scale: 1.02, solidDepth: 58 },
          { sprite: 'hospital_bed', x: 544, y: 196, scale: 1.02, solidDepth: 58 },
          { sprite: 'cooler_filing', x: 662, y: 176, scale: 0.94, solidDepth: 32 },
          { sprite: 'vanity_sink', x: 656, y: 294, scale: 0.9, solidDepth: 30 },
          { sprite: 'armchair_set', x: 452, y: 284, scale: 0.94, solidDepth: 32 },
        ],
        slots: [
          { x: 192, y: 212 },
          { x: 292, y: 226 },
          { x: 448, y: 224 },
          { x: 608, y: 242 },
          { x: 352, y: 268 },
          { x: 112, y: 304 },
        ],
        lampPoints: [
          { x: 125, y: 200, r: 125 },
          { x: 465, y: 200, r: 175 },
        ],
      };

    case 'pharmacy_shop':
      return {
        zones: [
          { x: 12, w: 458, style: 'ceramic', label: '处方药柜与健康货架 · DISPENSARY' },
          { x: 470, w: 238, style: 'parquet', label: '药师问诊室 · CONSULTATION' },
        ],
        partitions: [{ x: 470, y0: WALL_TOP_H, y1: 330, doorY0: 210, doorY1: 298 }],
        rugs: [
          {
            x: 296,
            y: 292,
            w: 120,
            h: 32,
            fillColor: 'rgba(6, 182, 212, 0.18)',
            borderColor: '#22d3ee',
          },
        ],
        wallDecors: [
          { kind: 'med_cross', x: 96 },
          { kind: 'window', x: 236 },
          { kind: 'clock', x: 418 },
          { kind: 'window', x: 566 },
        ],
        furniture: [
          { sprite: 'pharmacy_cabinet', x: 98, y: 166, scale: 1.04, solidDepth: 34 },
          { sprite: 'pharmacy_cabinet', x: 216, y: 166, scale: 1.04, solidDepth: 34 },
          { sprite: 'grocery_shelf', x: 366, y: 166, scale: 0.98, solidDepth: 34 },
          { sprite: 'checkout_counter', x: 164, y: 268, scale: 1.0, solidDepth: 36 },
          { sprite: 'reception_desk', x: 590, y: 172, scale: 1.0, solidDepth: 36 },
          { sprite: 'armchair_set', x: 590, y: 274, scale: 0.98, solidDepth: 32 },
        ],
        slots: [
          { x: 274, y: 224 },
          { x: 164, y: 214 },
          { x: 404, y: 248 },
          { x: 534, y: 224 },
          { x: 648, y: 236 },
          { x: 328, y: 278 },
        ],
        lampPoints: [
          { x: 230, y: 195, r: 150 },
          { x: 590, y: 205, r: 125 },
        ],
      };

    case 'jazz_bar':
      return {
        zones: [
          { x: 12, w: 238, style: 'velvet_carpet', label: '三角钢琴舞台 · JAZZ STAGE' },
          { x: 250, w: 458, style: 'parquet', label: '威士忌吧台与卡座 · LOUNGE & BAR' },
        ],
        partitions: [{ x: 250, y0: WALL_TOP_H, y1: 206, doorY0: 206, doorY1: 330 }],
        rugs: [
          {
            x: 44,
            y: 128,
            w: 176,
            h: 112,
            fillColor: 'rgba(159, 18, 57, 0.34)',
            borderColor: '#f59e0b',
          },
        ],
        wallDecors: [
          { kind: 'neon', x: 96, text: 'RED CROW JAZZ', color: '#f43f5e' },
          { kind: 'painting', x: 320 },
          { kind: 'neon', x: 540, text: 'COCKTAILS', color: '#fbbf24' },
        ],
        furniture: [
          { sprite: 'grand_piano', x: 132, y: 198, scale: 1.1, solidDepth: 48 },
          { sprite: 'jukebox_palm', x: 108, y: 304, scale: 0.94, solidDepth: 34 },
          { sprite: 'jazz_bar_counter', x: 382, y: 184, scale: 1.08, solidDepth: 44 },
          { sprite: 'island_bar', x: 536, y: 176, scale: 1.0, solidDepth: 34 },
          { sprite: 'diner_booth', x: 472, y: 288, scale: 0.98, solidDepth: 46 },
          { sprite: 'diner_booth', x: 626, y: 284, scale: 0.98, solidDepth: 46 },
        ],
        slots: [
          { x: 214, y: 226 },
          { x: 356, y: 228 },
          { x: 526, y: 218 },
          { x: 292, y: 278 },
          { x: 392, y: 294 },
          { x: 648, y: 196 },
        ],
        lampPoints: [
          { x: 132, y: 165, r: 125 },
          { x: 382, y: 165, r: 135 },
          { x: 548, y: 255, r: 120 },
        ],
      };

    case 'cozy_cafe':
    case 'dept_mall':
      return {
        zones: [
          { x: 12, w: 308, style: 'ceramic', label: '烘焙意式吧台 · ESPRESSO & BAKERY' },
          { x: 320, w: 388, style: 'parquet', label: '阳光法式座位区 · BISTRO SEATING' },
        ],
        partitions: [{ x: 320, y0: WALL_TOP_H, y1: 196, doorY0: 196, doorY1: 330 }],
        rugs: [
          { x: 416, y: 188, w: 156, h: 86, useAtlasSprite: true },
          {
            x: 298,
            y: 292,
            w: 120,
            h: 32,
            fillColor: 'rgba(245, 158, 11, 0.2)',
            borderColor: '#f59e0b',
          },
        ],
        wallDecors: [
          { kind: 'neon', x: 96, text: 'FRESH BAKERY', color: '#fbbf24' },
          { kind: 'clock', x: 274 },
          { kind: 'window', x: 382 },
          { kind: 'window', x: 568 },
        ],
        furniture: [
          { sprite: 'bakery_counter', x: 158, y: 166, scale: 1.12, solidDepth: 38 },
          { sprite: 'drink_cooler', x: 274, y: 162, scale: 0.96, solidDepth: 32 },
          { sprite: 'island_bar', x: 138, y: 268, scale: 1.0, solidDepth: 36 },
          { sprite: 'cafe_table', x: 438, y: 174, scale: 1.06, solidDepth: 32 },
          { sprite: 'cafe_table', x: 612, y: 174, scale: 1.06, solidDepth: 32 },
          { sprite: 'cafe_table', x: 542, y: 276, scale: 1.06, solidDepth: 32 },
          { sprite: 'plant_monstera', x: 670, y: 294, scale: 0.9, solidDepth: 22 },
          { sprite: 'floor_lamp', x: 356, y: 162, scale: 0.92, solidDepth: 18 },
        ],
        slots: [
          { x: 174, y: 210 },
          { x: 368, y: 228 },
          { x: 524, y: 214 },
          { x: 446, y: 268 },
          { x: 254, y: 258 },
          { x: 632, y: 236 },
        ],
        lampPoints: [
          { x: 165, y: 175, r: 135 },
          { x: 495, y: 205, r: 160 },
        ],
      };

    case 'bookstore_lib':
    case 'press_newsroom':
      return theme === 'press_newsroom'
        ? {
            zones: [
              { x: 12, w: 458, style: 'parquet', label: '星城晨报编辑部 · NEWSROOM' },
              { x: 470, w: 238, style: 'dark_slate', label: '主编选题会议室 · EDITORIAL' },
            ],
            partitions: [{ x: 470, y0: WALL_TOP_H, y1: 330, doorY0: 212, doorY1: 298 }],
            rugs: [
              {
                x: 518,
                y: 182,
                w: 150,
                h: 92,
                fillColor: 'rgba(56, 189, 248, 0.14)',
                borderColor: '#38bdf8',
              },
            ],
            wallDecors: [
              { kind: 'window', x: 52 },
              { kind: 'neon', x: 208, text: 'MORNING POST', color: '#38bdf8' },
              { kind: 'clock', x: 416 },
              { kind: 'window', x: 566 },
            ],
            furniture: [
              { sprite: 'bookshelf_wide', x: 96, y: 150, scale: 0.98, solidDepth: 30 },
              { sprite: 'trader_desk', x: 232, y: 174, scale: 1.0, solidDepth: 38 },
              { sprite: 'study_desk', x: 372, y: 174, scale: 1.02, solidDepth: 36 },
              { sprite: 'book_table', x: 164, y: 274, scale: 1.0, solidDepth: 36 },
              { sprite: 'cooler_filing', x: 422, y: 288, scale: 0.94, solidDepth: 32 },
              { sprite: 'conference_table', x: 592, y: 232, scale: 1.04, solidDepth: 50 },
            ],
            slots: [
              { x: 298, y: 218 },
              { x: 164, y: 212 },
              { x: 318, y: 282 },
              { x: 524, y: 252 },
              { x: 592, y: 300 },
              { x: 86, y: 236 },
            ],
            lampPoints: [
              { x: 250, y: 195, r: 155 },
              { x: 592, y: 215, r: 125 },
            ],
          }
        : {
            zones: [
              { x: 12, w: 468, style: 'parquet', label: '藏书阅览大厅 · READING HALL' },
              { x: 480, w: 228, style: 'parquet', label: '书香咖啡角 · BOOK CAFÉ' },
            ],
            partitions: [{ x: 480, y0: WALL_TOP_H, y1: 330, doorY0: 206, doorY1: 296 }],
            rugs: [{ x: 168, y: 204, w: 184, h: 76, useAtlasSprite: true }],
            wallDecors: [
              { kind: 'window', x: 56 },
              { kind: 'clock', x: 262 },
              { kind: 'painting', x: 384 },
              { kind: 'window', x: 566 },
            ],
            furniture: [
              { sprite: 'bookshelf_wide', x: 96, y: 150, scale: 1.02, solidDepth: 30 },
              { sprite: 'bookshelf_wide', x: 224, y: 150, scale: 1.02, solidDepth: 30 },
              { sprite: 'bookshelf_wide', x: 352, y: 150, scale: 1.02, solidDepth: 30 },
              { sprite: 'library_table', x: 168, y: 244, scale: 1.06, solidDepth: 34 },
              { sprite: 'book_table', x: 368, y: 254, scale: 1.02, solidDepth: 36 },
              { sprite: 'bakery_counter', x: 594, y: 164, scale: 0.96, solidDepth: 36 },
              { sprite: 'cafe_table', x: 596, y: 268, scale: 1.04, solidDepth: 32 },
            ],
            slots: [
              { x: 268, y: 206 },
              { x: 168, y: 282 },
              { x: 432, y: 218 },
              { x: 534, y: 218 },
              { x: 594, y: 306 },
              { x: 84, y: 226 },
            ],
            lampPoints: [
              { x: 168, y: 225, r: 145 },
              { x: 368, y: 225, r: 130 },
              { x: 595, y: 215, r: 125 },
            ],
          };

    case 'police_hq':
    case 'civic_hall':
      return theme === 'police_hq'
        ? {
            zones: [
              { x: 12, w: 458, style: 'ceramic', label: '警务指挥与接警大厅 · PRECINCT DESK' },
              { x: 470, w: 238, style: 'dark_slate', label: '案情研判室 · BRIEFING ROOM' },
            ],
            partitions: [{ x: 470, y0: WALL_TOP_H, y1: 330, doorY0: 212, doorY1: 298 }],
            rugs: [
              {
                x: 296,
                y: 292,
                w: 120,
                h: 32,
                fillColor: 'rgba(59, 130, 246, 0.2)',
                borderColor: '#60a5fa',
              },
            ],
            wallDecors: [
              { kind: 'window', x: 52 },
              { kind: 'neon', x: 216, text: 'STAR CITY PD', color: '#60a5fa' },
              { kind: 'clock', x: 418 },
              { kind: 'window', x: 566 },
            ],
            furniture: [
              { sprite: 'police_desk', x: 126, y: 174, scale: 1.04, solidDepth: 38 },
              { sprite: 'police_desk', x: 286, y: 174, scale: 1.04, solidDepth: 38 },
              { sprite: 'cooler_filing', x: 414, y: 168, scale: 0.98, solidDepth: 32 },
              { sprite: 'reception_desk', x: 196, y: 274, scale: 1.0, solidDepth: 36 },
              { sprite: 'conference_table', x: 592, y: 232, scale: 1.04, solidDepth: 50 },
            ],
            slots: [
              { x: 206, y: 216 },
              { x: 356, y: 232 },
              { x: 196, y: 308 },
              { x: 524, y: 252 },
              { x: 594, y: 300 },
              { x: 88, y: 242 },
            ],
            lampPoints: [
              { x: 225, y: 195, r: 155 },
              { x: 592, y: 215, r: 125 },
            ],
          }
        : {
            zones: [
              { x: 12, w: 348, style: 'marble', label: '市民政务大厅 · CIVIC LOBBY' },
              { x: 360, w: 348, style: 'parquet', label: '市政议事厅 · COUNCIL CHAMBER' },
            ],
            partitions: [{ x: 360, y0: WALL_TOP_H, y1: 330, doorY0: 212, doorY1: 298 }],
            rugs: [
              {
                x: 438,
                y: 178,
                w: 204,
                h: 102,
                fillColor: 'rgba(180, 83, 9, 0.18)',
                borderColor: '#facc15',
              },
            ],
            wallDecors: [
              { kind: 'window', x: 56 },
              { kind: 'clock', x: 286 },
              { kind: 'painting', x: 432 },
              { kind: 'window', x: 576 },
            ],
            furniture: [
              { sprite: 'reception_desk', x: 184, y: 168, scale: 1.08, solidDepth: 36 },
              { sprite: 'cooler_filing', x: 76, y: 272, scale: 0.96, solidDepth: 32 },
              { sprite: 'armchair_set', x: 238, y: 268, scale: 1.0, solidDepth: 32 },
              { sprite: 'bookshelf_wide', x: 454, y: 150, scale: 0.98, solidDepth: 30 },
              { sprite: 'bookshelf_wide', x: 592, y: 150, scale: 0.98, solidDepth: 30 },
              { sprite: 'conference_table', x: 538, y: 248, scale: 1.1, solidDepth: 52 },
            ],
            slots: [
              { x: 184, y: 212 },
              { x: 312, y: 248 },
              { x: 438, y: 248 },
              { x: 538, y: 304 },
              { x: 646, y: 248 },
              { x: 138, y: 288 },
            ],
            lampPoints: [
              { x: 184, y: 195, r: 145 },
              { x: 538, y: 220, r: 155 },
            ],
          };

    case 'grand_hotel':
      return {
        zones: [
          { x: 12, w: 348, style: 'marble', label: '星辰酒店大堂 · GRAND LOBBY' },
          { x: 360, w: 348, style: 'parquet', label: '行政景观套房 · EXECUTIVE SUITE' },
        ],
        partitions: [{ x: 360, y0: WALL_TOP_H, y1: 330, doorY0: 214, doorY1: 298 }],
        rugs: [
          {
            x: 84,
            y: 204,
            w: 184,
            h: 80,
            fillColor: 'rgba(180, 83, 9, 0.2)',
            borderColor: '#facc15',
          },
          { x: 446, y: 198, w: 144, h: 78, useAtlasSprite: true },
        ],
        wallDecors: [
          { kind: 'clock', x: 84 },
          { kind: 'painting', x: 216 },
          { kind: 'window', x: 424 },
          { kind: 'window', x: 584 },
        ],
        furniture: [
          { sprite: 'reception_desk', x: 146, y: 164, scale: 1.06, solidDepth: 36 },
          { sprite: 'grand_piano', x: 286, y: 192, scale: 0.94, solidDepth: 42 },
          { sprite: 'sofa_l', x: 148, y: 266, scale: 1.02, solidDepth: 34 },
          { sprite: 'bed_double', x: 468, y: 172, scale: 1.06, solidDepth: 48 },
          { sprite: 'wardrobe_oak', x: 586, y: 162, scale: 0.98, solidDepth: 32 },
          { sprite: 'vanity_sink', x: 662, y: 176, scale: 0.92, solidDepth: 30 },
          { sprite: 'armchair_set', x: 564, y: 274, scale: 1.0, solidDepth: 32 },
          { sprite: 'floor_lamp', x: 396, y: 164, scale: 0.94, solidDepth: 18 },
        ],
        slots: [
          { x: 152, y: 210 },
          { x: 276, y: 266 },
          { x: 442, y: 238 },
          { x: 626, y: 238 },
          { x: 482, y: 288 },
          { x: 72, y: 242 },
        ],
        lampPoints: [
          { x: 185, y: 195, r: 150 },
          { x: 400, y: 145, r: 120 },
          { x: 565, y: 225, r: 130 },
        ],
      };

    case 'fitness_club':
      return {
        zones: [
          { x: 12, w: 468, style: 'dark_slate', label: '有氧与自由力量区 · CARDIO & WEIGHTS' },
          { x: 480, w: 228, style: 'ceramic', label: '能量补给与更衣 · ENERGY BAR' },
        ],
        partitions: [{ x: 480, y0: WALL_TOP_H, y1: 330, doorY0: 210, doorY1: 298 }],
        rugs: [
          {
            x: 64,
            y: 154,
            w: 372,
            h: 128,
            fillColor: 'rgba(16, 185, 129, 0.14)',
            borderColor: '#34d399',
          },
        ],
        wallDecors: [
          { kind: 'window', x: 58 },
          { kind: 'neon', x: 228, text: 'POWER GYM', color: '#34d399' },
          { kind: 'clock', x: 422 },
          { kind: 'window', x: 566 },
        ],
        furniture: [
          { sprite: 'gym_treadmill', x: 118, y: 182, scale: 1.04, solidDepth: 42 },
          { sprite: 'gym_treadmill', x: 256, y: 182, scale: 1.04, solidDepth: 42 },
          { sprite: 'gym_weights', x: 392, y: 188, scale: 1.04, solidDepth: 38 },
          { sprite: 'gym_weights', x: 214, y: 284, scale: 1.02, solidDepth: 38 },
          { sprite: 'drink_cooler', x: 548, y: 166, scale: 1.0, solidDepth: 34 },
          { sprite: 'cooler_filing', x: 642, y: 170, scale: 0.96, solidDepth: 32 },
          { sprite: 'vanity_sink', x: 646, y: 288, scale: 0.92, solidDepth: 30 },
          { sprite: 'island_bar', x: 552, y: 272, scale: 0.94, solidDepth: 34 },
        ],
        slots: [
          { x: 186, y: 226 },
          { x: 336, y: 244 },
          { x: 432, y: 274 },
          { x: 534, y: 218 },
          { x: 598, y: 306 },
          { x: 96, y: 268 },
        ],
        lampPoints: [
          { x: 245, y: 195, r: 165 },
          { x: 585, y: 210, r: 125 },
        ],
      };

    case 'conservatory':
      return {
        zones: [
          { x: 12, w: 468, style: 'deck_wood', label: '四季玻璃花房 · BOTANICAL CONSERVATORY' },
          { x: 480, w: 228, style: 'ceramic', label: '花艺包装台 · FLORAL ATELIER' },
        ],
        partitions: [{ x: 480, y0: WALL_TOP_H, y1: 204, doorY0: 204, doorY1: 330 }],
        rugs: [
          {
            x: 296,
            y: 292,
            w: 120,
            h: 32,
            fillColor: 'rgba(34, 197, 94, 0.2)',
            borderColor: '#4ade80',
          },
        ],
        wallDecors: [
          { kind: 'window', x: 56 },
          { kind: 'window', x: 216 },
          { kind: 'window', x: 376 },
          { kind: 'window', x: 566 },
        ],
        furniture: [
          { sprite: 'flower_table', x: 128, y: 184, scale: 1.06, solidDepth: 42 },
          { sprite: 'flower_table', x: 286, y: 184, scale: 1.06, solidDepth: 42 },
          { sprite: 'plant_monstera', x: 416, y: 172, scale: 1.04, solidDepth: 24 },
          { sprite: 'cafe_table', x: 184, y: 282, scale: 1.02, solidDepth: 32 },
          { sprite: 'plant_monstera', x: 64, y: 288, scale: 1.0, solidDepth: 24 },
          { sprite: 'flower_table', x: 594, y: 182, scale: 1.04, solidDepth: 42 },
          { sprite: 'checkout_counter', x: 594, y: 282, scale: 1.0, solidDepth: 36 },
        ],
        slots: [
          { x: 206, y: 222 },
          { x: 356, y: 238 },
          { x: 298, y: 276 },
          { x: 524, y: 234 },
          { x: 656, y: 234 },
          { x: 118, y: 244 },
        ],
        lampPoints: [
          { x: 230, y: 190, r: 165 },
          { x: 590, y: 210, r: 130 },
        ],
      };

    case 'neon_cinema':
      return {
        zones: [
          { x: 12, w: 478, style: 'velvet_carpet', label: '巨幕放映厅 · IMAX AUDITORIUM' },
          { x: 490, w: 218, style: 'marble', label: '爆米花售票厅 · CONCESSION LOBBY' },
        ],
        partitions: [{ x: 490, y0: WALL_TOP_H, y1: 330, doorY0: 218, doorY1: 304 }],
        rugs: [],
        wallDecors: [{ kind: 'neon', x: 554, text: 'NOW SHOWING', color: '#f472b6' }],
        furniture: [
          { sprite: 'bakery_counter', x: 598, y: 168, scale: 0.96, solidDepth: 36 },
          { sprite: 'drink_cooler', x: 666, y: 268, scale: 0.94, solidDepth: 32 },
          { sprite: 'jukebox_palm', x: 544, y: 286, scale: 0.92, solidDepth: 32 },
        ],
        slots: [
          { x: 248, y: 218 },
          { x: 248, y: 268 },
          { x: 548, y: 218 },
          { x: 616, y: 298 },
          { x: 118, y: 282 },
          { x: 392, y: 282 },
        ],
        lampPoints: [
          { x: 250, y: 125, r: 165 },
          { x: 598, y: 205, r: 125 },
        ],
      };

    case 'metro_platform':
      return {
        zones: [
          {
            x: 12,
            w: 696,
            style: 'dark_slate',
            label: '环城1号线站台与站厅 · METRO PLATFORM & CONCOURSE',
          },
        ],
        partitions: [],
        rugs: [],
        wallDecors: [],
        furniture: [
          { sprite: 'checkout_counter', x: 118, y: 258, scale: 0.96, solidDepth: 34 },
          { sprite: 'drink_cooler', x: 636, y: 246, scale: 0.98, solidDepth: 34 },
          { sprite: 'armchair_set', x: 358, y: 222, scale: 0.96, solidDepth: 30 },
        ],
        slots: [
          { x: 224, y: 196 },
          { x: 468, y: 196 },
          { x: 274, y: 268 },
          { x: 446, y: 268 },
          { x: 556, y: 238 },
          { x: 184, y: 282 },
        ],
        lampPoints: [
          { x: 200, y: 190, r: 150 },
          { x: 520, y: 190, r: 150 },
        ],
      };

    case 'waterfront_lounge':
    default:
      return {
        zones: [
          { x: 12, w: 696, style: 'deck_wood', label: '临河观景露台与吧台 · WATERFRONT TERRACE' },
        ],
        partitions: [],
        rugs: [{ x: 292, y: 196, w: 146, h: 78, useAtlasSprite: true }],
        wallDecors: [],
        furniture: [
          { sprite: 'bakery_counter', x: 158, y: 168, scale: 1.02, solidDepth: 36 },
          { sprite: 'cafe_table', x: 364, y: 176, scale: 1.06, solidDepth: 32 },
          { sprite: 'cafe_table', x: 554, y: 176, scale: 1.06, solidDepth: 32 },
          { sprite: 'sofa_l', x: 168, y: 272, scale: 1.0, solidDepth: 34 },
          { sprite: 'jukebox_palm', x: 632, y: 282, scale: 0.96, solidDepth: 34 },
          { sprite: 'plant_monstera', x: 66, y: 286, scale: 0.92, solidDepth: 22 },
        ],
        slots: [
          { x: 264, y: 214 },
          { x: 458, y: 218 },
          { x: 364, y: 266 },
          { x: 524, y: 274 },
          { x: 168, y: 216 },
          { x: 636, y: 212 },
        ],
        lampPoints: [
          { x: 180, y: 195, r: 145 },
          { x: 510, y: 205, r: 155 },
        ],
      };
  }
}

export function computeOccupantIndoorSlot(
  spec: CityBuildingSpec,
  idx: number,
  elapsedSec: number,
): { x: number; y: number } {
  const bp = buildIndoorRoomBlueprint(spec);
  const base = bp.slots[idx % bp.slots.length] ?? { x: 360, y: 240 };
  const swayX = Math.sin(elapsedSec * 0.85 + idx * 2.1) * 7;
  const swayY = Math.cos(elapsedSec * 0.65 + idx * 1.7) * 3;
  return {
    x: Math.round(base.x + swayX),
    y: Math.round(base.y + swayY),
  };
}

/** Clamps a click-to-walk target so the visitor never stands on top of beds, counters, or partition walls! */
export function clampIndoorWalkTarget(
  spec: CityBuildingSpec,
  rawX: number,
  rawY: number,
): { x: number; y: number } {
  const bp = buildIndoorRoomBlueprint(spec);
  const minY = spec.interior.theme === 'metro_platform' ? 156 : WALL_TOP_H + 34;
  let x = Math.max(32, Math.min(INDOOR_STAGE_W - 32, rawX));
  let y = Math.max(minY, Math.min(INDOOR_STAGE_H - 22, rawY));

  // Push out of solid partition wall segments (allowing open doorway gaps!)
  for (const wall of bp.partitions) {
    const inDoor = y >= wall.doorY0 && y <= wall.doorY1;
    if (!inDoor && Math.abs(x - wall.x) < 18) {
      x = x < wall.x ? wall.x - 19 : wall.x + 19;
    }
  }

  // Push cleanly in front of or beside solid furniture footprints
  for (const item of bp.furniture) {
    const depth = item.solidDepth ?? 32;
    if (depth <= 0) continue;
    const rect = INTERIOR_SPRITE_RECTS[item.sprite];
    const scale = item.scale ?? 1.0;
    const halfW = rect.sw * scale * 0.46;
    const topY = item.y - depth;
    const botY = item.y + 4;
    if (x >= item.x - halfW && x <= item.x + halfW && y >= topY && y <= botY) {
      if (item.y + 16 <= INDOOR_STAGE_H - 20) {
        y = item.y + 14;
      } else {
        x = x < item.x ? item.x - halfW - 10 : item.x + halfW + 10;
      }
    }
  }

  return {
    x: Math.max(32, Math.min(INDOOR_STAGE_W - 32, Math.round(x))),
    y: Math.max(minY, Math.min(INDOOR_STAGE_H - 22, Math.round(y))),
  };
}

function drawFloorZone(ctx: CanvasRenderingContext2D, zone: FloorZone): void {
  const y0 = WALL_TOP_H;
  const h = INDOOR_STAGE_H - y0;
  const { x, w, style } = zone;

  if (style === 'parquet') {
    ctx.fillStyle = '#8b6343';
    ctx.fillRect(x, y0, w, h);
    const plankW = 36;
    const plankH = 14;
    for (let py = y0; py < INDOOR_STAGE_H; py += plankH) {
      const rowIdx = Math.floor((py - y0) / plankH);
      const offset = (rowIdx % 2) * 18;
      for (let px = x - offset; px < x + w; px += plankW) {
        const drawX = Math.max(x, px);
        const drawW = Math.min(x + w, px + plankW) - drawX;
        if (drawW <= 0) continue;
        const shade = ((Math.floor(px / plankW) + rowIdx) % 3) - 1;
        ctx.fillStyle = shade === 0 ? '#966b49' : shade > 0 ? '#a17450' : '#825b3d';
        ctx.fillRect(drawX, py, drawW - 1, plankH - 1);
      }
    }
  } else if (style === 'marble') {
    ctx.fillStyle = '#ddd6ca';
    ctx.fillRect(x, y0, w, h);
    const tile = 32;
    for (let py = y0; py < INDOOR_STAGE_H; py += tile) {
      for (let px = x; px < x + w; px += tile) {
        const dw = Math.min(tile, x + w - px);
        const alt = (Math.floor((px - x) / tile) + Math.floor((py - y0) / tile)) % 2 === 0;
        ctx.fillStyle = alt ? '#e7e1d6' : '#dad2c5';
        ctx.fillRect(px, py, dw - 1, tile - 1);
        // Subtle marble vein
        ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
        ctx.fillRect(px + 4, py + 8, Math.max(2, dw - 12), 1);
      }
    }
  } else if (style === 'ceramic') {
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(x, y0, w, h);
    const tile = 24;
    for (let py = y0; py < INDOOR_STAGE_H; py += tile) {
      for (let px = x; px < x + w; px += tile) {
        const dw = Math.min(tile, x + w - px);
        const alt = (Math.floor((px - x) / tile) + Math.floor((py - y0) / tile)) % 2 === 0;
        ctx.fillStyle = alt ? '#e2e8f0' : '#d5dee9';
        ctx.fillRect(px, py, dw - 1, tile - 1);
      }
    }
  } else if (style === 'velvet_carpet') {
    ctx.fillStyle = '#3b1522';
    ctx.fillRect(x, y0, w, h);
    for (let py = y0; py < INDOOR_STAGE_H; py += 16) {
      for (let px = x; px < x + w; px += 16) {
        if (((px + py) / 16) % 2 === 0) {
          ctx.fillStyle = 'rgba(244, 63, 94, 0.08)';
          ctx.fillRect(px + 3, py + 3, 10, 10);
        }
      }
    }
  } else if (style === 'deck_wood') {
    ctx.fillStyle = '#735035';
    ctx.fillRect(x, y0, w, h);
    for (let py = y0; py < INDOOR_STAGE_H; py += 12) {
      ctx.fillStyle = ((py - y0) / 12) % 2 === 0 ? '#855d3e' : '#785337';
      ctx.fillRect(x, py, w, 10);
    }
  } else {
    // dark_slate
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x, y0, w, h);
    const tile = 28;
    for (let py = y0; py < INDOOR_STAGE_H; py += tile) {
      for (let px = x; px < x + w; px += tile) {
        const dw = Math.min(tile, x + w - px);
        ctx.fillStyle = ((px + py) / tile) % 2 === 0 ? '#263346' : '#1f2b3d';
        ctx.fillRect(px, py, dw - 1, tile - 1);
      }
    }
  }
}

export function renderHd2dBuildingInterior(params: {
  ctx: CanvasRenderingContext2D;
  spec: CityBuildingSpec;
  phase: DayPhase;
  occupants: readonly PublicAgentSummary[];
  speeches: ReadonlyArray<{ readonly agentId: string; readonly text: string }>;
  visitorPos: {
    readonly x: number;
    readonly y: number;
    readonly dir: SpriteDirection;
    readonly walking: boolean;
    readonly phase: number;
  };
  visitorName: string;
  activeChatAgentId: string | null;
  roomBubbles: ReadonlyMap<string, string>;
  elapsedSec: number;
}): void {
  const {
    ctx,
    spec,
    phase,
    occupants,
    speeches,
    visitorPos,
    visitorName,
    activeChatAgentId,
    roomBubbles,
    elapsedSec,
  } = params;
  const { interior } = spec;
  const isNight = phase === 'night' || phase === 'dusk';
  const bp = buildIndoorRoomBlueprint(spec);
  const assets = getSharedPixelAssets();
  const atlas = assets.get('interior_atlas');
  const folkSheet = assets.get('char_folk');

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, INDOOR_STAGE_W, INDOOR_STAGE_H);

  // 1. Multi-Zone Architectural Flooring
  for (const zone of bp.zones) {
    drawFloorZone(ctx, zone);
  }

  // 2. Cutaway Back Wall with Crown Molding, Wallpaper Panels & Wainscoting
  ctx.fillStyle = interior.wallColor;
  ctx.fillRect(0, 0, INDOOR_STAGE_W, WALL_TOP_H);
  // Subtle vertical wallpaper stripes
  ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  for (let wx = 16; wx < INDOOR_STAGE_W - 16; wx += 24) {
    ctx.fillRect(wx, 6, 10, WALL_TOP_H - 26);
  }
  // Crown molding at ceiling + wood/stone wainscoting along lower wall
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, INDOOR_STAGE_W, 6);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
  ctx.fillRect(0, WALL_TOP_H - 20, INDOOR_STAGE_W, 20);
  ctx.fillStyle = interior.accentColor;
  ctx.globalAlpha = 0.5;
  ctx.fillRect(0, WALL_TOP_H - 21, INDOOR_STAGE_W, 2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, WALL_TOP_H - 4, INDOOR_STAGE_W, 4);

  // Floor ambient-occlusion baseboard shadow
  ctx.fillStyle = 'rgba(9, 15, 26, 0.28)';
  ctx.fillRect(12, WALL_TOP_H, INDOOR_STAGE_W - 24, 10);

  // Special full-width scenic back walls (Waterfront Canal, Metro Line-1, IMAX Screen)
  const skyColor =
    phase === 'night'
      ? '#0f1d38'
      : phase === 'dusk'
        ? '#9d4c67'
        : phase === 'dawn'
          ? '#d98a5f'
          : '#69b5e6';

  if (interior.theme === 'waterfront_lounge') {
    ctx.fillStyle = isNight ? '#0c3554' : '#1e6e9b';
    ctx.fillRect(16, 8, INDOOR_STAGE_W - 32, 58);
    for (let i = 0; i < 14; i += 1) {
      const wave = Math.sin(elapsedSec * 2.1 + i) * 9;
      ctx.fillStyle = 'rgba(186, 230, 253, 0.45)';
      ctx.fillRect(Math.round(34 + i * 48 + wave), 22 + (i % 3) * 13, 20, 2);
    }
    // Wooden waterfront balustrade posts
    ctx.fillStyle = '#5c3d28';
    ctx.fillRect(16, 62, INDOOR_STAGE_W - 32, 6);
    for (let px = 28; px < INDOOR_STAGE_W - 28; px += 36) {
      ctx.fillRect(px, 46, 5, 22);
    }
  } else if (interior.theme === 'metro_platform') {
    // Backlit Metro Line-1 Sign + Underground Track + Passing Blue-Gold Subway Train!
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(170, 16, 380, 34);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(174, 20, 372, 4);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(174, 43, 372, 3);
    ctx.font = '700 11px "PingFang SC", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('STAR CITY METRO · 1号线 环城快线站台', 360, 34);

    ctx.fillStyle = '#0b1320';
    ctx.fillRect(12, WALL_TOP_H, INDOOR_STAGE_W - 24, 62);
    ctx.fillStyle = '#475569';
    ctx.fillRect(12, WALL_TOP_H + 18, INDOOR_STAGE_W - 24, 3);
    ctx.fillRect(12, WALL_TOP_H + 42, INDOOR_STAGE_W - 24, 3);
    const trainX = ((elapsedSec * 96) % (INDOOR_STAGE_W + 360)) - 280;
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(Math.round(trainX), WALL_TOP_H + 8, 256, 44);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(Math.round(trainX), WALL_TOP_H + 42, 256, 5);
    for (let wx = 16; wx < 236; wx += 40) {
      ctx.fillStyle = '#e0f2fe';
      ctx.fillRect(Math.round(trainX + wx), WALL_TOP_H + 15, 26, 18);
    }
    ctx.fillStyle = '#facc15';
    ctx.fillRect(12, WALL_TOP_H + 62, INDOOR_STAGE_W - 24, 6);
  } else if (interior.theme === 'neon_cinema') {
    // Glowing IMAX Screen + Tiered Crimson Velvet Cinema Rows on Left Wing
    ctx.fillStyle = '#090d16';
    ctx.fillRect(52, 10, 396, 58);
    const filmGrad = ctx.createLinearGradient(58, 14, 442, 64);
    filmGrad.addColorStop(0, '#38bdf8');
    filmGrad.addColorStop(0.5, '#f472b6');
    filmGrad.addColorStop(1, '#facc15');
    ctx.fillStyle = filmGrad;
    ctx.globalAlpha = 0.76 + Math.sin(elapsedSec * 2.8) * 0.1;
    ctx.fillRect(58, 14, 384, 50);
    ctx.globalAlpha = 1;
    // Tiered velvet theater armchairs
    for (const ry of [126, 168]) {
      for (let sx = 54; sx <= 426; sx += 42) {
        if (sx >= 218 && sx <= 274) continue;
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(sx + 2, ry + 20, 30, 5);
        ctx.fillStyle = '#be123c';
        ctx.fillRect(sx, ry, 30, 14);
        ctx.fillStyle = '#881337';
        ctx.fillRect(sx, ry + 14, 30, 8);
        ctx.fillStyle = '#4c0519';
        ctx.fillRect(sx - 2, ry + 4, 4, 16);
        ctx.fillRect(sx + 28, ry + 4, 4, 16);
      }
    }
  }

  // 3. Back-Wall Windows (with Curtains & Sunbeams!), Clocks, Framed Art, Tickers & Neon Signs
  for (const dec of bp.wallDecors) {
    if (dec.kind === 'window') {
      const wx = dec.x;
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(wx - 4, 12, 84, 46);
      ctx.fillStyle = skyColor;
      ctx.fillRect(wx, 15, 76, 38);
      if (isNight) {
        ctx.fillStyle = '#fde047';
        ctx.fillRect(wx + 14, 23, 3, 3);
        ctx.fillRect(wx + 54, 20, 2, 2);
        ctx.fillRect(wx + 36, 31, 2, 2);
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
        ctx.fillRect(wx + 10, 21, 22, 6);
        ctx.fillRect(wx + 46, 27, 18, 5);
        // Diagonal warm daytime sunbeam across the floor!
        ctx.save();
        const beam = ctx.createLinearGradient(wx + 38, WALL_TOP_H, wx + 68, WALL_TOP_H + 86);
        beam.addColorStop(0, 'rgba(254, 249, 195, 0.18)');
        beam.addColorStop(1, 'rgba(254, 249, 195, 0)');
        ctx.fillStyle = beam;
        ctx.beginPath();
        ctx.moveTo(wx, WALL_TOP_H);
        ctx.lineTo(wx + 76, WALL_TOP_H);
        ctx.lineTo(wx + 104, WALL_TOP_H + 86);
        ctx.lineTo(wx + 20, WALL_TOP_H + 86);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      // Mullions + wooden sill + side fabric drapes
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(wx + 37, 15, 2, 38);
      ctx.fillRect(wx, 33, 76, 2);
      ctx.fillStyle = '#d6c7b2';
      ctx.fillRect(wx - 6, 53, 88, 5);
      ctx.fillStyle = interior.accentColor;
      ctx.globalAlpha = 0.72;
      ctx.fillRect(wx - 5, 13, 9, 41);
      ctx.fillRect(wx + 72, 13, 9, 41);
      ctx.globalAlpha = 1;
    } else if (dec.kind === 'painting') {
      ctx.fillStyle = '#78350f';
      ctx.fillRect(dec.x, 16, 48, 34);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(dec.x + 3, 19, 42, 28);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(dec.x + 5, 21, 38, 14);
      ctx.fillStyle = '#15803d';
      ctx.fillRect(dec.x + 5, 35, 38, 10);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(dec.x + 32, 24, 6, 6);
    } else if (dec.kind === 'clock') {
      ctx.fillStyle = '#78350f';
      ctx.beginPath();
      ctx.arc(dec.x, 30, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc(dec.x, 30, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(dec.x, 30);
      ctx.lineTo(dec.x, 23);
      ctx.moveTo(dec.x, 30);
      ctx.lineTo(dec.x + 6, 32);
      ctx.stroke();
    } else if (dec.kind === 'neon') {
      const col = dec.color ?? '#f43f5e';
      const label = dec.text ?? 'OPEN';
      ctx.font = '800 11px monospace';
      const tw = Math.ceil(ctx.measureText(label).width) + 18;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(dec.x, 18, tw, 24);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(dec.x + 0.5, 18.5, tw - 1, 23);
      ctx.fillStyle = col;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, dec.x + tw * 0.5, 30);
    } else if (dec.kind === 'ticker') {
      const tw = dec.w ?? 320;
      ctx.fillStyle = '#09111e';
      ctx.fillRect(dec.x, 12, tw, 46);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(dec.x + 0.5, 12.5, tw - 1, 45);
      const count = Math.floor((tw - 24) / 18);
      for (let i = 0; i < count; i += 1) {
        const barH = 8 + Math.round((Math.sin(elapsedSec * 1.9 + i * 0.7) + 1) * 13);
        ctx.fillStyle = i % 3 === 0 ? '#f87171' : '#34d399';
        ctx.fillRect(dec.x + 12 + i * 18, 52 - barH, 10, barH);
      }
    } else if (dec.kind === 'med_cross') {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(dec.x - 18, 14, 36, 36);
      ctx.fillStyle = '#10b981';
      ctx.fillRect(dec.x - 5, 19, 10, 26);
      ctx.fillRect(dec.x - 13, 27, 26, 10);
    } else if (dec.kind === 'noren') {
      const col = dec.color ?? '#dc2626';
      ctx.fillStyle = col;
      for (let i = 0; i < 4; i += 1) {
        ctx.fillRect(dec.x + i * 38, 12, 34, 36);
      }
      ctx.font = '700 10px "PingFang SC", sans-serif';
      ctx.fillStyle = '#fef3c7';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(dec.text ?? '深夜食堂', dec.x + 74, 30);
    }
  }

  // 4. Flat Woven Rugs & Welcome Doorway Mat (drawn BEFORE furniture & characters!)
  const rugRect = INTERIOR_SPRITE_RECTS.rug_woven;
  for (const rug of bp.rugs) {
    if (rug.useAtlasSprite && atlas) {
      ctx.drawImage(
        atlas,
        rugRect.sx,
        rugRect.sy,
        rugRect.sw,
        rugRect.sh,
        Math.round(rug.x),
        Math.round(rug.y),
        Math.round(rug.w),
        Math.round(rug.h),
      );
    } else {
      ctx.fillStyle = rug.fillColor ?? 'rgba(251, 191, 36, 0.16)';
      ctx.fillRect(rug.x, rug.y, rug.w, rug.h);
      ctx.strokeStyle = rug.borderColor ?? interior.accentColor;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rug.x + 0.5, rug.y + 0.5, rug.w - 1, rug.h - 1);
    }
  }

  // Entrance Doorway Welcome Mat at bottom center (308..412)
  ctx.fillStyle = interior.accentColor;
  ctx.globalAlpha = 0.28;
  ctx.fillRect(312, INDOOR_STAGE_H - 26, 96, 16);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = interior.accentColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(312.5, INDOOR_STAGE_H - 25.5, 95, 15);
  ctx.font = '700 9px "PingFang SC", sans-serif';
  ctx.fillStyle = '#fef08a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('▲ 建筑正门入口', 360, INDOOR_STAGE_H - 17);

  // 5. Interior 2.5D Cutaway Partition Walls with Open Doorways
  for (const wall of bp.partitions) {
    const drawSegment = (sy0: number, sy1: number): void => {
      if (sy1 <= sy0) return;
      // Floor cast shadow to right of partition wall
      ctx.fillStyle = 'rgba(9, 15, 26, 0.24)';
      ctx.fillRect(wall.x + 6, sy0, 9, sy1 - sy0);
      // Cutaway dark top cap + warm side trim
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(wall.x - 6, sy0, 12, sy1 - sy0);
      ctx.fillStyle = '#334155';
      ctx.fillRect(wall.x - 4, sy0, 8, sy1 - sy0);
      // Brass/wood doorway jamb caps
      ctx.fillStyle = interior.accentColor;
      ctx.fillRect(wall.x - 6, sy1 - 4, 12, 4);
    };
    drawSegment(wall.y0, wall.doorY0);
    drawSegment(wall.doorY1, wall.y1);
    // Subtle wooden threshold strip across open doorway
    ctx.fillStyle = 'rgba(250, 204, 21, 0.25)';
    ctx.fillRect(wall.x - 3, wall.doorY0, 6, wall.doorY1 - wall.doorY0);
  }

  // 6. Unified Y-Sorted 2.5D Drawables (40-Piece HD-2D Furniture Sprites + Live Citizens + Playable Visitor!)
  const drawables: Array<{ depth: number; draw: () => void }> = [];

  for (const item of bp.furniture) {
    const rect = INTERIOR_SPRITE_RECTS[item.sprite];
    const scale = item.scale ?? 1.0;
    const dw = Math.round(rect.sw * scale);
    const dh = Math.round(rect.sh * scale);
    const dx = Math.round(item.x - dw * 0.5);
    const dy = Math.round(item.y - dh);

    drawables.push({
      depth: item.y,
      draw: () => {
        // Soft contact ambient-occlusion shadow under furniture
        ctx.fillStyle = 'rgba(9, 15, 26, 0.34)';
        ctx.beginPath();
        ctx.ellipse(item.x, item.y - 2, dw * 0.44, Math.min(10, dh * 0.14), 0, 0, Math.PI * 2);
        ctx.fill();

        if (atlas) {
          ctx.drawImage(atlas, rect.sx, rect.sy, rect.sw, rect.sh, dx, dy, dw, dh);
        } else {
          ctx.fillStyle = '#64748b';
          ctx.fillRect(dx, dy, dw, dh);
        }

        // Animated rising pixel steam over espresso machines & ramen counters!
        if (item.sprite === 'bakery_counter' || item.sprite === 'ramen_counter') {
          const drift = Math.sin(elapsedSec * 3.8 + item.x) * 2.5;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
          ctx.fillRect(Math.round(item.x + 18 + drift), dy - 6, 3, 6);
          ctx.fillRect(Math.round(item.x + 26 - drift), dy - 11, 3, 6);
        }
      },
    });
  }

  // Queue real indoor AI citizens + playable Visitor avatar into the SAME depth queue!
  const walkCycle: readonly (0 | 1 | 2)[] = [0, 1, 2, 1];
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
    isThought?: boolean;
    speech?: string;
  }> = [];

  occupants.slice(0, 6).forEach((agent, idx) => {
    const slot = computeOccupantIndoorSlot(spec, idx, elapsedSec);
    const liveSpeech =
      roomBubbles.get(agent.id) ?? speeches.find((s) => s.agentId === agent.id)?.text;
    const thoughtFallback =
      !liveSpeech && agent.status === 'sleeping'
        ? '💤 安睡休息中'
        : !liveSpeech && agent.dossier?.lastThought
          ? `💭 ${agent.dossier.lastThought}`
          : undefined;
    const moodTag = agent.dossier?.mind.moodLabel?.slice(0, 4);
    characters.push({
      id: agent.id,
      x: slot.x,
      y: slot.y,
      label: moodTag ? `${agent.name} · ${moodTag}` : agent.name,
      folkIdx: hashAgentToFolkIndex(agent.id),
      dir: Math.cos(elapsedSec * 0.7 + idx * 2.1) >= 0 ? 'right' : 'left',
      frame: agent.status === 'sleeping' ? 1 : Math.floor(elapsedSec * 3.6 + idx) % 2 === 0 ? 0 : 2,
      isVisitor: false,
      isChatTarget: activeChatAgentId === agent.id,
      isThought: !liveSpeech && Boolean(thoughtFallback),
      ...(liveSpeech ? { speech: liveSpeech } : thoughtFallback ? { speech: thoughtFallback } : {}),
    });
  });

  const visitorBubble = roomBubbles.get('__visitor__');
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

  for (const ch of characters) {
    drawables.push({
      depth: ch.y,
      draw: () => {
        ctx.fillStyle = 'rgba(15, 23, 42, 0.38)';
        ctx.beginPath();
        ctx.ellipse(ch.x, ch.y + 2, 13, 5.5, 0, 0, Math.PI * 2);
        ctx.fill();

        if (ch.isVisitor || ch.isChatTarget) {
          ctx.strokeStyle = ch.isVisitor ? '#facc15' : '#38bdf8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(ch.x, ch.y + 2, 16, 7, 0, 0, Math.PI * 2);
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
            Math.round(ch.x - 22),
            Math.round(ch.y - 40),
            44,
            44,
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
      },
    });
  }

  drawables.sort((a, b) => a.depth - b.depth);
  for (const d of drawables) {
    d.draw();
  }

  // 7. Warm Radial Interior Lamp Pools + Speech Bubbles Always Clear on Top!
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const lp of bp.lampPoints) {
    const grad = ctx.createRadialGradient(lp.x, lp.y, 8, lp.x, lp.y, lp.r);
    grad.addColorStop(0, isNight ? 'rgba(254, 240, 138, 0.16)' : 'rgba(254, 243, 199, 0.08)');
    grad.addColorStop(1, 'rgba(254, 240, 138, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(lp.x, lp.y, lp.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  for (const ch of characters) {
    if (!ch.speech) continue;
    const clipped = ch.speech.length > 28 ? `${ch.speech.slice(0, 27)}…` : ch.speech;
    ctx.font = ch.isThought
      ? '500 9.5px "PingFang SC", sans-serif'
      : '600 10px "PingFang SC", sans-serif';
    const bw = Math.min(280, Math.ceil(ctx.measureText(clipped).width) + 14);
    const bx = Math.max(14, Math.min(INDOOR_STAGE_W - bw - 14, Math.round(ch.x - bw * 0.5)));
    const by = Math.max(10, Math.round(ch.y - 60));
    ctx.fillStyle = ch.isThought
      ? 'rgba(15, 23, 42, 0.92)'
      : ch.isVisitor
        ? 'rgba(254, 249, 195, 0.96)'
        : 'rgba(248, 250, 252, 0.96)';
    ctx.fillRect(bx, by, bw, 18);
    ctx.strokeStyle = ch.isThought ? '#60a5fa' : ch.isVisitor ? '#eab308' : '#0284c7';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 17);
    ctx.fillStyle = ch.isThought ? '#e2e8f0' : '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(clipped, Math.round(bx + bw * 0.5), Math.round(by + 9.5));
  }

  // 8. Outer Cutaway Architectural Wall Frame + Unobstructed Ceiling Room Nameplates!
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, 12, INDOOR_STAGE_H);
  ctx.fillRect(INDOOR_STAGE_W - 12, 0, 12, INDOOR_STAGE_H);
  ctx.fillRect(0, INDOOR_STAGE_H - 10, 306, 10);
  ctx.fillRect(414, INDOOR_STAGE_H - 10, INDOOR_STAGE_W - 414, 10);
  ctx.fillStyle = '#334155';
  ctx.fillRect(10, 0, 2, INDOOR_STAGE_H - 10);
  ctx.fillRect(INDOOR_STAGE_W - 12, 0, 2, INDOOR_STAGE_H - 10);

  for (const zone of bp.zones) {
    if (!zone.label) continue;
    ctx.font = '700 9.5px "PingFang SC", sans-serif';
    const tw = Math.ceil(ctx.measureText(zone.label).width) + 14;
    const bx = Math.round(zone.x + (zone.w - tw) * 0.5);
    ctx.fillStyle = 'rgba(9, 15, 26, 0.86)';
    ctx.fillRect(bx, 2, tw, 14);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, 2.5, tw - 1, 13);
    ctx.fillStyle = '#fef3c7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(zone.label, Math.round(bx + tw * 0.5), 9.5);
  }
}
