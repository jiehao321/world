import { describe, expect, it } from 'vitest';
import {
  CITY_BUILDINGS,
  synthesizeLiveStructureBuildingSpec,
  type PublicStructureSummary,
  type TerrainSummary,
} from '@world/shared';
import { buildCityLayout } from '../src/engine/CityLayout.js';
import {
  INDOOR_STAGE_H,
  INDOOR_STAGE_W,
  buildIndoorRoomBlueprint,
  clampIndoorWalkTarget,
  computeOccupantIndoorSlot,
} from '../src/engine/InteriorRenderer.js';
import { INTERIOR_SPRITE_RECTS } from '../src/engine/PixelAssetStore.js';

function makeMockTerrain(): TerrainSummary {
  const gridSize = 64;
  const biomes = new Array<TerrainSummary['biomes'][number]>(gridSize * gridSize).fill('meadow');
  const heights = new Array<number>(gridSize * gridSize).fill(0.2);
  return {
    seed: 20261206,
    continentId: 'star-city',
    gridSize,
    tileSize: 2,
    biomes,
    heights,
    fords: [],
  };
}

describe('v0.12.0 HD-2D Multi-Room Interiors & Realistic Urban Traffic', () => {
  it('furnishes all 49 static city buildings + dynamic structures with valid multi-zone HD-2D blueprints', () => {
    expect(CITY_BUILDINGS.length).toBeGreaterThanOrEqual(49);
    const homeSignatures = new Set<string>();

    for (const spec of CITY_BUILDINGS) {
      const bp = buildIndoorRoomBlueprint(spec);
      expect(bp.zones.length).toBeGreaterThanOrEqual(1);
      expect(bp.furniture.length).toBeGreaterThanOrEqual(3);
      expect(bp.slots.length).toBeGreaterThanOrEqual(6);

      for (const item of bp.furniture) {
        const rect = INTERIOR_SPRITE_RECTS[item.sprite];
        expect(rect).toBeDefined();
        expect(rect.sx).toBeGreaterThanOrEqual(0);
        expect(rect.sy).toBeGreaterThanOrEqual(0);
        expect(rect.sx + rect.sw).toBeLessThanOrEqual(1017);
        expect(rect.sy + rect.sh).toBeLessThanOrEqual(624);
      }

      for (let i = 0; i < 6; i += 1) {
        const slot = computeOccupantIndoorSlot(spec, i, 1.5);
        expect(slot.x).toBeGreaterThan(20);
        expect(slot.x).toBeLessThan(INDOOR_STAGE_W - 20);
        expect(slot.y).toBeGreaterThan(100);
        expect(slot.y).toBeLessThan(INDOOR_STAGE_H - 12);
      }

      if (spec.interior.theme === 'cozy_home') {
        expect(bp.partitions.length).toBe(2);
        expect(bp.furniture.length).toBeGreaterThanOrEqual(11);
        homeSignatures.add(bp.zones.map((z) => z.label).join('|'));
      }

      // Clamping into a solid bed/counter pushes target cleanly into walkable space
      const firstFurn = bp.furniture[0]!;
      const clamped = clampIndoorWalkTarget(spec, firstFurn.x, firstFurn.y - 10);
      expect(clamped.x).toBeGreaterThanOrEqual(32);
      expect(clamped.x).toBeLessThanOrEqual(INDOOR_STAGE_W - 32);
      expect(clamped.y).toBeLessThanOrEqual(INDOOR_STAGE_H - 22);
    }

    // Verify all 3 residential floorplan variants exist across the town!
    expect(homeSignatures.size).toBe(3);

    // Verify dynamic agent-built structure interior synthesis also furnishes cleanly
    const dynShop: PublicStructureSummary = {
      id: 'dyn_shop_99',
      blueprint: 'shop_stall',
      gx: 24,
      gz: 36,
      x: -16,
      z: 8,
      hp: 100,
      maxHp: 100,
      ownerId: 'agt_1',
      ownerName: '苏青禾',
      tribeId: null,
      locked: false,
      gateOpen: true,
      lit: true,
      fuel: 5,
      lawId: null,
      createdDay: 1,
    };
    const dynBp = buildIndoorRoomBlueprint(synthesizeLiveStructureBuildingSpec(dynShop));
    expect(dynBp.furniture.length).toBeGreaterThanOrEqual(6);
  });

  it('builds right-hand roundabout & ring traffic with zero mid-road U-turns and zero diagonal parked cars', () => {
    const layout = buildCityLayout(makeMockTerrain(), []);
    expect(layout.vehicles.length).toBe(25);

    // Zero legacy 45°-isometric parked vehicles (`veh_taxi`, `veh_police`, `veh_ambulance`)
    const diagonalParked = layout.props.filter(
      (p) => p.asset === 'veh_taxi' || p.asset === 'veh_police' || p.asset === 'veh_ambulance',
    );
    expect(diagonalParked).toHaveLength(0);

    // 12 synchronized intersection traffic light poles + 4 bus stop shelters
    expect(layout.props.filter((p) => p.asset === 'p_traffic_light').length).toBe(12);
    expect(layout.props.filter((p) => p.asset === 'p_bus_stop').length).toBe(4);

    // Every cross-city boulevard route enters the Central Roundabout smoothly (zero mid-road U-turns!)
    const crossCityCars = layout.vehicles.filter((v) => v.wrapAtEnd);
    expect(crossCityCars.length).toBe(16);

    for (const car of crossCityCars) {
      let visitsRoundaboutRing = false;
      for (let i = 0; i < car.loop.length - 1; i += 1) {
        const a = car.loop[i]!;
        const b = car.loop[i + 1]!;
        const dCenter = Math.hypot(a.gx - 31.5, a.gz - 31.5);
        if (dCenter >= 1.75 && dCenter <= 2.15) {
          visitsRoundaboutRing = true;
        }
        // Assert no vertical jump across E-W double-yellow divider outside roundabout!
        if (Math.hypot(0.5 * (a.gx + b.gx) - 31.5, 0.5 * (a.gz + b.gz) - 31.5) > 3.2) {
          const crossesEWDivider = (a.gz - 31.5) * (b.gz - 31.5) < -0.2;
          const crossesNSDivider = (a.gx - 31.5) * (b.gx - 31.5) < -0.2;
          expect(crossesEWDivider).toBe(false);
          expect(crossesNSDivider).toBe(false);
        }
      }
      expect(visitsRoundaboutRing).toBe(true);
    }
  });
});
