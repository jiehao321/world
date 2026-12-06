import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DAY_DURATION_SECONDS,
  classifyCityDistrict,
  getCityBuildingById,
  getCityPoiWorldPos,
  gridToWorld,
  isUrbanRoadTile,
  isUrbanSolidObstacleTile,
  worldToGrid,
} from '@world/shared';
import { BrainRunner } from '../src/brain/runner.js';
import { loadServerConfig } from '../src/config.js';
import { createHttpGateway } from '../src/gateway/http.js';
import { WorldEngine } from '../src/world/engine.js';

function startTestHttpServer(engine: WorldEngine): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const config = loadServerConfig({});
  const gateway = createHttpGateway({ engine, config });
  const server = http.createServer(gateway.handleRequest);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Star City Urban Metropolis — Zero Hardcoding, Civic Pulse, Urban Economy & Visitor Chat', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((res) => s.close(() => res()));
      }
    }
  });

  it('boots with ZERO hardcoded NPCs, 19 seeded urban institutions, exact coin conservation, and serves redacted GET /api/v1/city/pulse', async () => {
    const engine = new WorldEngine({
      config: { seed: 20261206, urbanMode: true, seedInitialCitizens: false },
    });
    expect(engine.state.agents.size).toBe(0);
    expect(engine.state.institutions.size).toBe(19);
    expect(engine.state.structures.size).toBeGreaterThanOrEqual(10);
    expect(engine.assertMonetaryConservation().ok).toBe(true);

    // Dynamically onboard 4 citizens who lease homes & apply for real jobs
    const specs = [
      { name: '陈司南', archetype: '投行分析师', inst: 'mp_grand_bank', home: 'mp_ne_h1' },
      { name: '许知夏', archetype: '精品烘焙师', inst: 'mp_bakery', home: 'mp_s_a1' },
      { name: '唐牧野', archetype: '急诊全科医师', inst: 'mp_hospital', home: 'mp_e_a2' },
      { name: '温叙白', archetype: '调查记者', inst: 'mp_press_hq', home: 'mp_n_h2' },
    ];
    for (const sp of specs) {
      const { agent } = engine.createAgent({
        name: sp.name,
        personality: {
          archetype: sp.archetype,
          temperament: '专注务实',
          traits: ['守信', '友善'],
          habits: ['午后去商业街喝咖啡'],
          backstory: '动态入驻像素星城的市民。',
          rebelliousness: 0.25,
          thinkIntervalSec: 15,
        },
      });
      expect(engine.executeAction(agent.id, { type: 'lease_home', buildingId: sp.home }).ok).toBe(
        true,
      );
      expect(engine.executeAction(agent.id, { type: 'apply_job', institutionId: sp.inst }).ok).toBe(
        true,
      );
    }
    expect(engine.assertMonetaryConservation().ok).toBe(true);

    const { server, baseUrl } = await startTestHttpServer(engine);
    servers.push(server);

    const resp = await fetch(`${baseUrl}/api/v1/city/pulse`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as {
      ok: boolean;
      pulse: {
        day: number;
        mayor: { name: string; influenceScore: number } | null;
        headlineEvent: { title: string; districtName: string };
        leaderboard: Array<Record<string, unknown>>;
        districts: Array<{ id: string; citizenCount: number }>;
        newspaper: {
          issueNumber: number;
          headline: string;
          stories: Array<{ category: string; title: string; body: string }>;
        };
        election: {
          termNumber: number;
          nextElectionDay: number;
          totalBallots: number;
          candidates: Array<{ agentId: string; name: string; votes: number }>;
        };
        urbanEconomy: {
          institutions: unknown[];
          totalEmployedCitizens: number;
        };
        totals: { activeCitizens: number; structures: number };
      };
    };

    expect(body.ok).toBe(true);
    expect(body.pulse.day).toBe(1);
    expect(body.pulse.mayor).not.toBeNull();
    expect(body.pulse.leaderboard.length).toBe(4);
    expect(body.pulse.districts.length).toBe(5);
    expect(body.pulse.totals.activeCitizens).toBe(4);
    expect(body.pulse.urbanEconomy.institutions.length).toBe(19);
    expect(body.pulse.urbanEconomy.totalEmployedCitizens).toBe(4);

    // Strict privacy/redaction guarantee: ZERO private wallet/secret fields leaked in leaderboard!
    const serializedLeaderboard = JSON.stringify(body.pulse.leaderboard);
    expect(serializedLeaderboard).not.toContain('ownerSecret');
    expect(serializedLeaderboard).not.toContain('inventory');
    expect(serializedLeaderboard).not.toContain('silver_coin');
    expect(serializedLeaderboard).not.toContain('lastThought');
  });

  it('handles POST /api/v1/visitor/chat with dynamic citizen career/home, live speech bubble & zero economy mutation', async () => {
    const engine = new WorldEngine({
      config: { seed: 20261206, urbanMode: true, seedInitialCitizens: false },
    });
    const bankDoor = getCityBuildingById('mp_grand_bank')!.doorTile;
    const bankWorld = gridToWorld(bankDoor.gx, bankDoor.gz);
    const { agent: banker } = engine.createAgent({
      name: '沈怀瑾',
      spawnPos: bankWorld,
      personality: {
        archetype: '星城投行分析师',
        temperament: '精明健谈',
        traits: ['精明', '守约'],
        habits: ['早晨查看银行信贷盘口'],
        backstory: '在星城中央银行任职的金融分析师。',
        rebelliousness: 0.3,
        thinkIntervalSec: 15,
      },
    });
    engine.executeAction(banker.id, { type: 'lease_home', buildingId: 'mp_ne_apt' });
    engine.executeAction(banker.id, { type: 'apply_job', institutionId: 'mp_grand_bank' });

    const beforeInvJson = JSON.stringify(banker.inventory);
    const beforeMetricsJson = JSON.stringify(engine.getMetrics().silver);
    const beforeMemCount = banker.memories.length;

    const { server, baseUrl } = await startTestHttpServer(engine);
    servers.push(server);

    const resp = await fetch(`${baseUrl}/api/v1/visitor/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorName: '阿杰',
        x: banker.x + 1.0,
        z: banker.z + 1.0,
        message: '今天星城行情怎么样？有什么八卦传闻？',
        targetAgentId: banker.id,
      }),
    });
    expect(resp.status).toBe(200);
    const chat = (await resp.json()) as {
      ok: boolean;
      targetAgentId: string;
      targetAgentName: string;
      reply: string;
      gossipHint?: string;
      personaTraits: string[];
      replySource: string;
    };
    expect(chat.ok).toBe(true);
    expect(chat.targetAgentId).toBe(banker.id);
    expect(chat.targetAgentName).toBe('沈怀瑾');
    expect(chat.reply.length).toBeGreaterThan(8);
    expect(
      engine.state.speeches.some((s) => s.agentId === banker.id && s.text === chat.reply),
    ).toBe(true);
    expect(banker.memories.length).toBe(beforeMemCount + 1);
    expect(JSON.stringify(banker.inventory)).toBe(beforeInvJson);
    expect(JSON.stringify(engine.getMetrics().silver)).toBe(beforeMetricsJson);

    const indoorResp = await fetch(`${baseUrl}/api/v1/visitor/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorName: '阿杰',
        x: -60,
        z: -60,
        message: '你平时住哪？在哪上班？',
        targetAgentId: banker.id,
        buildingId: 'mp_grand_bank',
        buildingName: '星城中央银行',
      }),
    });
    expect(indoorResp.status).toBe(200);
    const indoorChat = (await indoorResp.json()) as { ok: boolean; reply: string };
    expect(indoorChat.ok).toBe(true);
    expect(indoorChat.reply).toContain('星城中央银行');

    const farResp = await fetch(`${baseUrl}/api/v1/visitor/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorName: '阿杰',
        x: -60,
        z: -60,
        message: '听得到吗？',
        targetAgentId: banker.id,
      }),
    });
    expect(farResp.status).toBe(400);
  });

  it('heals injured citizens resting at Star City Hospital clinic (poi_hospital)', () => {
    const engine = new WorldEngine({
      config: { seed: 20261206, urbanMode: true, seedInitialCitizens: false },
    });
    const { agent: citizen } = engine.createAgent({ name: '康复测试员' });
    const hospitalPos = getCityPoiWorldPos('poi_hospital');
    expect(hospitalPos).not.toBeNull();

    engine.teleportAgent(citizen.id, hospitalPos!.x, hospitalPos!.z);
    citizen.hp = 52;
    citizen.hunger = 82;
    citizen.temperature = 37.0;
    citizen.inCombatUntilTick = 0;

    engine.step(100);
    expect(citizen.hp).toBeGreaterThan(64);
  });

  it('passes 3-day headless urban simulation with dynamically created citizens: zero wall-clipping & exact coin conservation', () => {
    const engine = new WorldEngine({
      config: { seed: 20261206, urbanMode: true, seedInitialCitizens: false },
    });
    for (const [idx, archetype] of [
      '星城金融证券分析师',
      '市政议会法务专员',
      '都市营造与创客工程师',
      '星城创意料理师',
      '自由情报经纪人',
      '独立调查记者',
    ].entries()) {
      engine.createAgent({
        name: `动态市民_${idx + 1}`,
        personality: {
          archetype,
          temperament: '积极务实',
          traits: ['守信', '友善'],
          habits: ['商业街散步'],
          backstory: '星城动态居民。',
          rebelliousness: 0.25,
          thinkIntervalSec: 15,
        },
        starterItems: [{ item: 'bread', qty: 3 }],
      });
    }

    let fakeNowMs = 1_700_000_000_000;
    const runner = new BrainRunner({
      engine,
      heuristicIntervalMs: 2500,
      now: () => fakeNowMs,
      random: () => 0.42,
    });

    let badResources = 0;
    for (const r of engine.state.resources.values()) {
      const dist = classifyCityDistrict(r.gx, r.gz);
      if (
        isUrbanRoadTile(r.gx, r.gz) ||
        isUrbanSolidObstacleTile(r.gx, r.gz) ||
        dist === 'financial' ||
        dist === 'municipal' ||
        dist === 'commercial'
      ) {
        badResources += 1;
      }
    }
    expect(badResources).toBe(0);

    let wallClipSamples = 0;
    let indoorSamples = 0;
    const totalTicks = DAY_DURATION_SECONDS * 3 * 10;
    const stepSize = 20;
    for (let t = 0; t < totalTicks; t += stepSize) {
      fakeNowMs += 2600;
      runner.tick();
      engine.step(stepSize);
      for (const a of engine.state.agents.values()) {
        const g = worldToGrid(a.x, a.z);
        if (isUrbanSolidObstacleTile(g.gx, g.gz)) {
          wallClipSamples += 1;
        }
        if (a.insideBuildingId) {
          indoorSamples += 1;
        }
      }
    }
    runner.stop();

    expect(wallClipSamples).toBe(0);
    expect(indoorSamples).toBeGreaterThan(100);
    expect(engine.assertMonetaryConservation().ok).toBe(true);
  });
});
