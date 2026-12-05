import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STANDING_ORDERS,
  WORLD_PROTOCOL_VERSION,
  createInitialSkills,
  type CaravanEntity,
  type ChronicleEntry,
  type OwnerAgentDetail,
  type PublicAgentSummary,
  type PublicLootBagSummary,
  type PublicMarketTick,
  type PublicStructureSummary,
  type ResourceNode,
  type TerrainSummary,
  type TribeEntity,
  type WorldInitPayload,
  type WorldTickPayload,
} from '@world/shared';
import { buildTerrainHeightSampler, sampleTerrainHeight } from '../src/engine/terrainMath.js';
import { ObserverWsClient } from '../src/lib/wsClient.js';
import {
  getOwnerSecret,
  listOwnedAgentIds,
  loadOwnerSecrets,
  removeOwnerSecret,
  saveOwnerSecret,
  type StorageLike,
} from '../src/store/ownerSecrets.js';
import {
  aggregateMarketSeries,
  applyOwnerDetail,
  applyWorldInit,
  applyWorldTick,
  createInitialWorldState,
  formatWorldClock,
  getCitizenCounts,
} from '../src/store/worldStore.js';

function makeAgent(overrides: Partial<PublicAgentSummary> = {}): PublicAgentSummary {
  return {
    id: 'agt_01',
    name: '铁砧·林',
    brainMode: 'hosted_heuristic',
    connected: true,
    status: 'awake',
    x: 10,
    z: -4,
    targetX: 10,
    targetZ: -4,
    facing: 0,
    hp: 100,
    maxHp: 100,
    reputation: 5,
    tribeId: null,
    tribeRole: null,
    appearance: {
      skinColor: '#e8c39e',
      hairColor: '#3b2f2f',
      outfitColor: '#3e627a',
      cloakColor: '#8c3b2b',
      accentStyle: 'scarf',
    },
    equippedWeapon: null,
    equippedArmor: null,
    equippedTool: null,
    currentAction: '巡视营地',
    aggressor: false,
    inCombatSecondsLeft: 0,
    respawnSecondsLeft: 0,
    deaths: 0,
    kills: 0,
    ...overrides,
  };
}

function makeStructure(overrides: Partial<PublicStructureSummary> = {}): PublicStructureSummary {
  return {
    id: 'str_01',
    blueprint: 'campfire',
    gx: 32,
    gz: 32,
    x: 1,
    z: 1,
    hp: 80,
    maxHp: 80,
    ownerId: 'agt_01',
    ownerName: '铁砧·林',
    tribeId: null,
    locked: false,
    gateOpen: false,
    lit: true,
    fuel: 3,
    lawId: null,
    createdDay: 1,
    ...overrides,
  };
}

function makeTerrain(gridSize = 4): TerrainSummary {
  const total = gridSize * gridSize;
  const biomes = new Array<TerrainSummary['biomes'][number]>(total).fill('meadow');
  const heights = new Array<number>(total).fill(0.4);
  // Carve a river column at gx=2 except ford at gz=1
  for (let gz = 0; gz < gridSize; gz += 1) {
    const idx = gz * gridSize + 2;
    if (gz === 1) {
      biomes[idx] = 'meadow';
      heights[idx] = 0.05;
    } else {
      biomes[idx] = 'river';
      heights[idx] = -0.75;
    }
  }
  return {
    seed: 12345,
    continentId: 'wilds-alpha',
    gridSize,
    tileSize: 2,
    biomes,
    heights,
    fords: [{ gx: 2, gz: 1 }],
  };
}

function makeWorldInit(): WorldInitPayload {
  const resources: ResourceNode[] = [
    {
      id: 'res_001',
      kind: 'pine_tree',
      gx: 10,
      gz: 10,
      x: -43,
      z: -43,
      amount: 8,
      maxAmount: 8,
      biome: 'forest',
    },
    {
      id: 'res_002',
      kind: 'silver_vein',
      gx: 50,
      gz: 12,
      x: 37,
      z: -39,
      amount: 5,
      maxAmount: 5,
      biome: 'highland',
    },
  ];
  const chronicles: ChronicleEntry[] = [
    {
      id: 'chr_01',
      tick: 10,
      day: 1,
      category: 'birth',
      title: '铁砧·林 降临荒野',
      detail: '携带 15 枚创世银币来到绿野平原。',
      actorIds: ['agt_01'],
      x: 10,
      z: -4,
    },
  ];

  return {
    type: 'world_init',
    protocolVersion: WORLD_PROTOCOL_VERSION,
    continentId: 'wilds-alpha',
    frameSeq: 1,
    delaySec: 0,
    marketDelaySec: 240,
    terrain: makeTerrain(),
    worldTime: {
      tick: 100,
      day: 1,
      hour: 9.5,
      phase: 'day',
      weather: 'clear',
      ambientTemp: 18,
    },
    agents: [makeAgent()],
    resources,
    structures: [makeStructure()],
    lootBags: [],
    caravans: [],
    tribes: [],
    laws: [],
    marketTicks: [
      {
        marketStructureId: 'str_mkt_1',
        marketName: '西渡交易所',
        item: 'wood',
        currency: 'silver_coin',
        avgPrice: 2,
        lastPrice: 2,
        volume: 10,
        tradeCount: 2,
        day: 1,
        tick: 90,
      },
    ],
    chronicles,
    speeches: [],
  };
}

function createMemoryStorage(): StorageLike {
  const backing = new Map<string, string>();
  return {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value);
    },
    removeItem: (key: string) => {
      backing.delete(key);
    },
  };
}

describe('worldStore reducers', () => {
  it('applies world_init cleanly and tracks citizen counts & formatted clock', () => {
    const initial = createInitialWorldState();
    const state = applyWorldInit(initial, makeWorldInit());

    expect(state.initialized).toBe(true);
    expect(state.frameSeq).toBe(1);
    expect(state.marketDelaySec).toBe(240);
    expect(state.agents.size).toBe(1);
    expect(state.resources.size).toBe(2);
    expect(state.structures.size).toBe(1);
    expect(state.chronicles).toHaveLength(1);
    expect(state.marketTicks).toHaveLength(1);

    expect(getCitizenCounts(state.agents)).toEqual({
      total: 1,
      awake: 1,
      sleeping: 0,
      soul: 0,
      dead: 0,
    });
    expect(formatWorldClock(9.5)).toBe('09:30');
    expect(formatWorldClock(23.75)).toBe('23:45');
  });

  it('merges world_tick deltas accurately for agents, structures, resources, loot, caravans, chronicles, and marketTicks', () => {
    let state = applyWorldInit(createInitialWorldState(), makeWorldInit());

    const ownerDetail: OwnerAgentDetail = {
      ...makeAgent({ id: 'agt_01' }),
      hunger: 75,
      temperature: 36.9,
      stamina: 88,
      carryWeight: 12,
      maxCarryWeight: 100,
      aggressorSecondsLeft: 0,
      respawnGraceSecondsLeft: 0,
      personality: {
        archetype: '开拓者',
        temperament: '务实',
        traits: ['守信'],
        habits: ['生火'],
        backstory: '荒野工匠',
        rebelliousness: 0.2,
        thinkIntervalSec: 15,
      },
      skills: createInitialSkills(),
      inventory: [{ item: 'silver_coin', qty: 15, mintMark: 'GENESIS' }],
      standingOrders: { ...DEFAULT_STANDING_ORDERS },
      activeTask: null,
      lastThought: '先砍点松木',
      recentThoughts: [],
      memories: [],
      relationships: [],
      activeContracts: [],
      pendingWhispersCount: 0,
      whisperCooldownLeftSec: 0,
      llmConfigured: false,
      circuitBreakerActive: false,
    };
    state = applyOwnerDetail(state, ownerDetail, 240);
    expect(state.ownerDetails.has('agt_01')).toBe(true);
    expect(state.ownerTicks.get('agt_01')).toBe(240);

    const loot: PublicLootBagSummary = {
      id: 'loot_01',
      x: 12,
      z: -3,
      ownerName: '铁砧·林',
      itemCount: 7,
      expiresAtTick: 3200,
    };
    const caravan: CaravanEntity = {
      id: 'crv_01',
      name: '北境铃铛商队',
      x: 0,
      z: 0,
      gx: 32,
      gz: 32,
      arrivedTick: 200,
      departsAtTick: 2000,
      offers: [],
      buybackBudgetSilver: 30,
      totalSalesSilver: 0,
    };
    const tribe: TribeEntity = {
      id: 'trb_01',
      name: '铁炉盟',
      motto: '炉火不熄',
      color: '#e6a84c',
      leaderId: 'agt_02',
      members: [{ agentId: 'agt_02', role: 'leader', joinedDay: 2 }],
      tradeTaxBps: 500,
      buildTaxSilver: 2,
      createdDay: 2,
    };

    const tick: WorldTickPayload = {
      type: 'world_tick',
      frameSeq: 2,
      delaySec: 0,
      worldTime: {
        tick: 240,
        day: 2,
        hour: 21.0,
        phase: 'night',
        weather: 'blizzard',
        ambientTemp: -14,
      },
      agentsDelta: {
        upsert: [
          makeAgent({
            id: 'agt_02',
            name: '寒鸦',
            status: 'soul',
            tribeId: 'trb_01',
            tribeRole: 'leader',
          }),
          makeAgent({ id: 'agt_03', name: '渡口阿青', status: 'sleeping' }),
        ],
        removeIds: ['agt_01'],
      },
      structuresDelta: {
        upsert: [
          makeStructure({ id: 'str_02', blueprint: 'bank', bankName: '铁炉钱庄', insolvent: true }),
        ],
        removeIds: ['str_01'],
      },
      resourcesDelta: [
        { id: 'res_001', amount: 0 },
        { id: 'res_002', amount: 3 },
        { id: 'res_nonexistent', amount: 1 },
      ],
      lootBagsDelta: { upsert: [loot], removeIds: [] },
      caravansDelta: { upsert: [caravan], removeIds: [] },
      tribes: [tribe],
      laws: [],
      marketTicks: [
        // Updates day 1 wood tick (newer tick 120) and adds day 2 wood tick
        {
          marketStructureId: 'str_mkt_1',
          marketName: '西渡交易所',
          item: 'wood',
          currency: 'silver_coin',
          avgPrice: 2.5,
          lastPrice: 3,
          volume: 14,
          tradeCount: 3,
          day: 1,
          tick: 120,
        },
        {
          marketStructureId: 'str_mkt_1',
          marketName: '西渡交易所',
          item: 'wood',
          currency: 'silver_coin',
          avgPrice: 3.5,
          lastPrice: 4,
          volume: 20,
          tradeCount: 4,
          day: 2,
          tick: 230,
        },
      ],
      speeches: [
        { agentId: 'agt_02', agentName: '寒鸦', text: '暴雪来了！', tick: 238, expiresAtTick: 300 },
      ],
      combatEffects: [
        {
          id: 'fx_01',
          fromX: 0,
          fromZ: 0,
          toX: 2,
          toZ: 1,
          kind: 'arrow',
          damage: 18,
          tick: 240,
        },
      ],
      newChronicles: [
        // Duplicate existing chr_01 + brand new chr_02
        {
          id: 'chr_01',
          tick: 10,
          day: 1,
          category: 'birth',
          title: '铁砧·林 降临荒野',
          detail: '携带 15 枚创世银币来到绿野平原。',
          actorIds: ['agt_01'],
          x: 10,
          z: -4,
        },
        {
          id: 'chr_02',
          tick: 240,
          day: 2,
          category: 'bank',
          title: '铁炉钱庄挤兑违约',
          detail: '储备金不足，爆发 BANK_DEFAULT。',
          actorIds: ['agt_02'],
          x: 1,
          z: 1,
        },
      ],
    };

    const next = applyWorldTick(state, tick);

    expect(next.frameSeq).toBe(2);
    expect(next.worldTime.weather).toBe('blizzard');
    expect(next.agents.has('agt_01')).toBe(false);
    expect(next.ownerDetails.has('agt_01')).toBe(false);
    expect(next.ownerTicks.has('agt_01')).toBe(false);
    expect(next.agents.size).toBe(2);
    expect(getCitizenCounts(next.agents)).toEqual({
      total: 2,
      awake: 0,
      sleeping: 1,
      soul: 1,
      dead: 0,
    });

    expect(next.structures.has('str_01')).toBe(false);
    expect(next.structures.get('str_02')?.insolvent).toBe(true);

    expect(next.resources.get('res_001')?.amount).toBe(0);
    expect(next.resources.get('res_001')?.kind).toBe('pine_tree');
    expect(next.resources.get('res_002')?.amount).toBe(3);

    expect(next.lootBags.get('loot_01')?.itemCount).toBe(7);
    expect(next.caravans.get('crv_01')?.name).toBe('北境铃铛商队');
    expect(next.tribes.get('trb_01')?.name).toBe('铁炉盟');

    // Chronicle deduped & newest first
    expect(next.chronicles.map((c) => c.id)).toEqual(['chr_02', 'chr_01']);

    // Market ticks deduped by market|item|currency|day
    expect(next.marketTicks).toHaveLength(2);
    expect(next.marketTicks[0]?.avgPrice).toBe(2.5);
    expect(next.marketTicks[1]?.avgPrice).toBe(3.5);
  });
});

describe('ownerSecrets storage resilience', () => {
  it('saves, loads, queries, and removes secrets safely', () => {
    const storage = createMemoryStorage();
    expect(loadOwnerSecrets(storage)).toEqual({});
    expect(getOwnerSecret('agt_1', storage)).toBeNull();

    saveOwnerSecret('agt_1', 'sec_alpha_123456', storage);
    saveOwnerSecret('agt_2', 'sec_beta_789012', storage);

    expect(getOwnerSecret('agt_1', storage)).toBe('sec_alpha_123456');
    expect(listOwnedAgentIds(storage).sort()).toEqual(['agt_1', 'agt_2']);

    removeOwnerSecret('agt_1', storage);
    expect(getOwnerSecret('agt_1', storage)).toBeNull();
    expect(getOwnerSecret('agt_2', storage)).toBe('sec_beta_789012');
  });

  it('gracefully handles corrupt JSON, null storage, and throwing storage', () => {
    const corrupt = createMemoryStorage();
    corrupt.setItem('world.ownerSecrets.v1', '{broken-json');
    expect(loadOwnerSecrets(corrupt)).toEqual({});

    corrupt.setItem('world.ownerSecrets.v1', '["not-an-object"]');
    expect(loadOwnerSecrets(corrupt)).toEqual({});

    expect(loadOwnerSecrets(null)).toEqual({});
    expect(saveOwnerSecret('agt_1', 'sec_abc12345', null)).toEqual({ agt_1: 'sec_abc12345' });

    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('QuotaExceeded');
      },
      setItem: () => {
        throw new Error('QuotaExceeded');
      },
      removeItem: () => {
        throw new Error('QuotaExceeded');
      },
    };
    expect(loadOwnerSecrets(throwing)).toEqual({});
    expect(() => saveOwnerSecret('agt_1', 'sec_abc12345', throwing)).not.toThrow();
  });
});

describe('market aggregation & terrain height math', () => {
  it('aggregates volume-weighted daily prices across multiple market halls and computes percentage change', () => {
    const ticks: PublicMarketTick[] = [
      {
        marketStructureId: 'mkt_a',
        marketName: '西渡交易所',
        item: 'iron',
        currency: 'silver_coin',
        avgPrice: 4,
        lastPrice: 4,
        volume: 10,
        tradeCount: 2,
        day: 1,
        tick: 100,
      },
      {
        marketStructureId: 'mkt_b',
        marketName: '北境交易所',
        item: 'iron',
        currency: 'silver_coin',
        avgPrice: 6,
        lastPrice: 6,
        volume: 10,
        tradeCount: 1,
        day: 1,
        tick: 110,
      },
      {
        marketStructureId: 'mkt_a',
        marketName: '西渡交易所',
        item: 'iron',
        currency: 'silver_coin',
        avgPrice: 6,
        lastPrice: 7,
        volume: 15,
        tradeCount: 3,
        day: 2,
        tick: 320,
      },
      {
        marketStructureId: 'mkt_a',
        marketName: '西渡交易所',
        item: 'tempered_blade',
        currency: 'gold_coin',
        avgPrice: 6,
        lastPrice: 6,
        volume: 1,
        tradeCount: 1,
        day: 2,
        tick: 330,
      },
    ];

    const silverSeries = aggregateMarketSeries(ticks, { currency: 'silver_coin' });
    expect(silverSeries).toHaveLength(1);
    const iron = silverSeries[0]!;
    expect(iron.item).toBe('iron');
    expect(iron.totalVolume).toBe(35);
    expect(iron.totalTrades).toBe(6);
    expect(iron.points).toHaveLength(2);
    expect(iron.points[0]?.avgPrice).toBe(5); // (4*10 + 6*10) / 20
    expect(iron.points[1]?.avgPrice).toBe(6);
    expect(iron.latestPrice).toBe(7);
    expect(iron.changePct).toBe(20); // (6 - 5) / 5 * 100

    const filteredMarketB = aggregateMarketSeries(ticks, {
      currency: 'silver_coin',
      marketStructureId: 'mkt_b',
    });
    expect(filteredMarketB).toHaveLength(1);
    expect(filteredMarketB[0]?.totalVolume).toBe(10);
  });

  it('samples recessed river elevation and raised meadow elevation from TerrainSummary', () => {
    const terrain = makeTerrain(4);
    const sampler = buildTerrainHeightSampler(terrain);
    // Tile (0,0) center is at (-3, -3) -> meadow
    const meadowY = sampleTerrainHeight(sampler, -3, -3);
    // Tile (2,3) center is at (1, 3) -> river
    const riverY = sampleTerrainHeight(sampler, 1, 3);
    // Tile (2,1) center is at (1, -1) -> ford
    const fordY = sampleTerrainHeight(sampler, 1, -1);

    expect(meadowY).toBeGreaterThan(0.1);
    expect(riverY).toBeLessThan(fordY);
    expect(sampleTerrainHeight(null, 0, 0)).toBe(0);
  });

  it('matches exact faceted triangle-plane height on both quad diagonals (zero saddle error)', () => {
    const terrain = makeTerrain(2);
    const sampler = buildTerrainHeightSampler(terrain);
    // Construct a sharp 1-tile saddle (h00=0, h10=2, h01=2, h11=4? use h00=0, h10=2, h01=2, h11=0)
    // Grid size=2, tileSize=2, halfExtent=2 -> tile (0,0) spans x in [-2,0], z in [-2,0]
    const stride = sampler.gridSize + 1;
    sampler.vertexHeights[0 * stride + 0] = 0; // h00
    sampler.vertexHeights[0 * stride + 1] = 2; // h10
    sampler.vertexHeights[1 * stride + 0] = 2; // h01
    sampler.vertexHeights[1 * stride + 1] = 0; // h11

    // Center (tx=0.5, tz=0.5) lies directly on diagonal (x1,z0)-(x0,z1) with height 2.0 (NOT bilinear 1.0!)
    expect(sampleTerrainHeight(sampler, -1, -1)).toBeCloseTo(2.0, 5);
    // Upper-left triangle (tx=0.25, tz=0.25 -> tx+tz=0.5 <= 1): 0 + 2*0.25 + 2*0.25 = 1.0
    expect(sampleTerrainHeight(sampler, -1.5, -1.5)).toBeCloseTo(1.0, 5);
    // Lower-right triangle (tx=0.75, tz=0.75 -> tx+tz=1.5 > 1): 0 + 2*0.25 + 2*0.25 = 1.0
    expect(sampleTerrainHeight(sampler, -0.5, -0.5)).toBeCloseTo(1.0, 5);
  });
});

describe('ObserverWsClient REST-bootstrap & ownerDetail sync (P1-1 regression)', () => {
  it('keeps hydrated world entities intact when ingestOwnerDetail runs after ingestWorldInit', () => {
    let engineInitCount = 0;
    let latestHudAgents = 0;
    let latestOwnerTick: number | undefined;

    const client = new ObserverWsClient(
      {
        onEngineInit: () => {
          engineInitCount += 1;
        },
        onHudState: (st) => {
          latestHudAgents = st.agents.size;
          latestOwnerTick = st.ownerTicks.get('agt_01');
        },
      },
      'ws://127.0.0.1:8787/ws/observer',
    );

    const init = makeWorldInit();
    client.ingestWorldInit(init);
    expect(engineInitCount).toBe(1);
    expect(client.getState().initialized).toBe(true);
    expect(latestHudAgents).toBe(1);

    const detail: OwnerAgentDetail = {
      ...makeAgent({ id: 'agt_01' }),
      hunger: 80,
      temperature: 37,
      stamina: 95,
      carryWeight: 5,
      maxCarryWeight: 100,
      aggressorSecondsLeft: 0,
      respawnGraceSecondsLeft: 0,
      personality: {
        archetype: '开拓者',
        temperament: '沉着',
        traits: ['守信'],
        habits: ['生火'],
        backstory: '荒野拓荒',
        rebelliousness: 0.25,
        thinkIntervalSec: 15,
      },
      skills: createInitialSkills(),
      inventory: [{ item: 'silver_coin', qty: 15, mintMark: 'GENESIS' }],
      standingOrders: { ...DEFAULT_STANDING_ORDERS },
      activeTask: null,
      lastThought: '先建篝火',
      recentThoughts: [],
      memories: [],
      relationships: [],
      activeContracts: [],
      pendingWhispersCount: 0,
      whisperCooldownLeftSec: 0,
      llmConfigured: false,
      circuitBreakerActive: false,
    };

    // Must NOT wipe out agents/structures/terrain previously hydrated by REST overview!
    client.ingestOwnerDetail(detail, 145);
    expect(client.getState().agents.size).toBe(1);
    expect(client.getState().structures.size).toBe(1);
    expect(client.getState().ownerDetails.get('agt_01')?.lastThought).toBe('先建篝火');
    expect(latestHudAgents).toBe(1);
    expect(latestOwnerTick).toBe(145);

    client.dispose();
  });
});
