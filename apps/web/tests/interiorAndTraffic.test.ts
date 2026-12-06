import { describe, expect, it } from 'vitest';
import {
  CITY_BUILDINGS,
  synthesizeLiveStructureBuildingSpec,
  type PublicStructureSummary,
  type TerrainSummary,
} from '@world/shared';
import { buildCityLayout, stepCityVehicles } from '../src/engine/CityLayout.js';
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

  it('builds right-hand roundabout & ring traffic with zero prop overlaps and zero deadlocks over 300s', () => {
    const layout = buildCityLayout(makeMockTerrain(), []);
    expect(layout.buildings.length).toBe(49);
    expect(layout.vehicles.length).toBe(20);

    // Zero legacy 45°-isometric parked vehicles (`veh_taxi`, `veh_police`, `veh_ambulance`)
    const diagonalParked = layout.props.filter(
      (p) => p.asset === 'veh_taxi' || p.asset === 'veh_police' || p.asset === 'veh_ambulance',
    );
    expect(diagonalParked).toHaveLength(0);

    // Zero prop-vs-prop spatial collisions (< 1.05 tiles) across the entire 64x64 map!
    for (let i = 0; i < layout.props.length; i += 1) {
      for (let j = i + 1; j < layout.props.length; j += 1) {
        const d = Math.hypot(
          layout.props[i]!.gx - layout.props[j]!.gx,
          layout.props[i]!.gz - layout.props[j]!.gz,
        );
        expect(d).toBeGreaterThanOrEqual(1.05);
      }
    }

    // Every cross-city boulevard route enters the Central Roundabout smoothly (zero mid-road U-turns!)
    const crossCityCars = layout.vehicles.filter((v) => v.wrapAtEnd);
    expect(crossCityCars.length).toBe(12);

    for (const car of crossCityCars) {
      let visitsRoundaboutRing = false;
      for (let i = 0; i < car.loop.length - 1; i += 1) {
        const a = car.loop[i]!;
        const b = car.loop[i + 1]!;
        const dCenter = Math.hypot(a.gx - 31.5, a.gz - 31.5);
        if (dCenter >= 1.75 && dCenter <= 2.15) {
          visitsRoundaboutRing = true;
        }
        if (Math.hypot(0.5 * (a.gx + b.gx) - 31.5, 0.5 * (a.gz + b.gz) - 31.5) > 3.2) {
          const crossesEWDivider = (a.gz - 31.5) * (b.gz - 31.5) < -0.2;
          const crossesNSDivider = (a.gx - 31.5) * (b.gx - 31.5) < -0.2;
          expect(crossesEWDivider).toBe(false);
          expect(crossesNSDivider).toBe(false);
        }
      }
      expect(visitsRoundaboutRing).toBe(true);
    }

    // Stress-test 300 simulated seconds (6,000 frames) with sidewalk bystanders: ZERO deadlocks!
    const dt = 0.05;
    const stuckSec = new Map<string, number>();
    const totalDist = new Map<string, number>();
    for (const v of layout.vehicles) {
      stuckSec.set(v.id, 0);
      totalDist.set(v.id, 0);
    }
    for (let step = 0; step < 6000; step += 1) {
      const prev = layout.vehicles.map((v) => ({ gx: v.gx, gz: v.gz }));
      stepCityVehicles({
        vehicles: layout.vehicles,
        surfaces: layout.surfaces,
        gridSize: layout.gridSize,
        dt,
        elapsedSec: step * dt,
        outdoorPedestrians: [
          { gx: 26.5, gz: 33.4 },
          { gx: 29.4, gz: 28.5 },
        ],
      });
      layout.vehicles.forEach((v, idx) => {
        const d = Math.hypot(v.gx - prev[idx]!.gx, v.gz - prev[idx]!.gz);
        if (d < 5) {
          totalDist.set(v.id, (totalDist.get(v.id) ?? 0) + d);
        }
        const nextStuck = v.speed < 0.05 ? (stuckSec.get(v.id) ?? 0) + dt : 0;
        stuckSec.set(v.id, nextStuck);
        // Every car clears within the first green phase (< 18s including 13s red+amber + lead-car startup)!
        expect(nextStuck).toBeLessThan(18.0);
      });
    }
    for (const v of layout.vehicles) {
      expect(totalDist.get(v.id) ?? 0).toBeGreaterThan(250);
    }
  });
});
