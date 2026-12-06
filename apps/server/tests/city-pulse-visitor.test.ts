import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DAY_DURATION_SECONDS,
  classifyCityDistrict,
  getCityPoiWorldPos,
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

describe('Star City Urban Metropolis — P0 Economy/Clinic, P1 Civic Pulse & Visitor Contact/Gossip', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((res) => s.close(() => res()));
      }
    }
  });

  it('bootstraps 8 modern urban citizens with stocked downtown shop/exchange and serves redacted P1 GET /api/v1/city/pulse', async () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    expect(engine.state.agents.size).toBe(8);
    const names = Array.from(engine.state.agents.values()).map((a) => a.name);
    expect(names).toContain('林致远');
    expect(names).toContain('周明轩');
    expect(names).toContain('苏青禾');
    expect(names).toContain('雷震岳');
    expect(engine.state.structures.size).toBeGreaterThanOrEqual(10);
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
        relations: Array<{
          fromId: string;
          toId: string;
          kind: 'ally' | 'rival' | 'contract';
          label: string;
        }>;
        newspaper: {
          day: number;
          issueNumber: number;
          headline: string;
          subheadline: string;
          weatherReport: string;
          marketSummary: string;
          electionSummary: string;
          stories: Array<{ category: string; title: string; body: string }>;
        };
        election: {
          termNumber: number;
          lastElectionDay: number;
          nextElectionDay: number;
          policySummary: string;
          totalBallots: number;
          candidates: Array<{ agentId: string; name: string; votes: number; platform: string }>;
        };
        economyStats: {
          marketVolumeSilver: number;
          marketVolumeGold: number;
          activeContracts: number;
          activeShopListings: number;
          campfireCount: number;
          downtownPresencePct: number;
        };
        totals: { activeCitizens: number; structures: number };
      };
    };

    expect(body.ok).toBe(true);
    expect(body.pulse.day).toBe(1);
    expect(body.pulse.mayor).not.toBeNull();
    expect(body.pulse.headlineEvent.title.length).toBeGreaterThan(2);
    expect(body.pulse.leaderboard.length).toBe(8);
    expect(body.pulse.districts.length).toBe(5);
    expect(body.pulse.totals.activeCitizens).toBe(8);

    // P1 Newspaper verification
    expect(body.pulse.newspaper.issueNumber).toBe(1);
    expect(body.pulse.newspaper.headline.length).toBeGreaterThan(4);
    expect(body.pulse.newspaper.stories.length).toBeGreaterThanOrEqual(2);

    // P1 Mayor Election verification (7-day cycle)
    expect(body.pulse.election.termNumber).toBe(1);
    expect(body.pulse.election.nextElectionDay).toBe(8);
    expect(body.pulse.election.candidates.length).toBeGreaterThanOrEqual(4);
    expect(body.pulse.election.totalBallots).toBeGreaterThan(0);

    // P0 Starter Downtown Economy Stats verification
    expect(body.pulse.economyStats.activeShopListings).toBeGreaterThanOrEqual(4);
    expect(body.pulse.economyStats.campfireCount).toBeLessThanOrEqual(4);
    expect(body.pulse.economyStats.downtownPresencePct).toBeGreaterThanOrEqual(50);

    // Strict privacy/redaction guarantee: ZERO private wallet/inventory/secret fields leaked!
    const serialized = JSON.stringify(body.pulse);
    expect(serialized).not.toContain('ownerSecret');
    expect(serialized).not.toContain('inventory');
    expect(serialized).not.toContain('silver_coin');
    expect(serialized).not.toContain('lastThought');
  });

  it('handles POST /api/v1/visitor/chat with gossipHint, personaTraits, live speech bubble & zero economy mutation', async () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    const banker = Array.from(engine.state.agents.values()).find((a) => a.name === '周明轩')!;
    expect(banker).toBeDefined();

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
        x: banker.x + 1.5,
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
    expect(chat.targetAgentName).toBe('周明轩');
    expect(chat.replySource).toBe('urban_persona');
    expect(chat.reply.length).toBeGreaterThan(8);
    expect(typeof chat.gossipHint).toBe('string');
    expect((chat.gossipHint ?? '').length).toBeGreaterThan(6);
    expect(Array.isArray(chat.personaTraits)).toBe(true);
    expect(chat.personaTraits.length).toBeGreaterThanOrEqual(2);

    // Speech bubble pushed for all observers & social memory recorded
    expect(
      engine.state.speeches.some((s) => s.agentId === banker.id && s.text === chat.reply),
    ).toBe(true);
    expect(banker.memories.length).toBe(beforeMemCount + 1);

    // ZERO economic / wallet / coin mutation!
    expect(JSON.stringify(banker.inventory)).toBe(beforeInvJson);
    expect(JSON.stringify(engine.getMetrics().silver)).toBe(beforeMetricsJson);

    // Indoor face-to-face chat (`buildingId` & `buildingName`) works from any observer camera coord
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

    // Out-of-range street chat (without buildingId) still rejected cleanly with TOO_FAR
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
    const farBody = (await farResp.json()) as { ok: boolean; code: string };
    expect(farBody.ok).toBe(false);
    expect(farBody.code).toBe('TOO_FAR');
  });

  it('heals injured citizens resting at Star City Hospital clinic (poi_hospital)', () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    const citizen = Array.from(engine.state.agents.values())[0]!;
    const hospitalPos = getCityPoiWorldPos('poi_hospital');
    expect(hospitalPos).not.toBeNull();

    engine.teleportAgent(citizen.id, hospitalPos!.x, hospitalPos!.z);
    citizen.hp = 52;
    citizen.hunger = 82;
    citizen.temperature = 37.0;
    citizen.inCombatUntilTick = 0;

    // Step 10 seconds (100 ticks at 10Hz) -> clinic healing (+1.6 HP/s) restores significant HP
    engine.step(100);
    expect(citizen.hp).toBeGreaterThan(64);
  });

  it('passes 3-day headless urban KPI simulation with BrainRunner: anti-campfire-spam, downtown life, clean urban chronicles & exact coin conservation', () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    let fakeNowMs = 1_700_000_000_000;
    const runner = new BrainRunner({
      engine,
      heuristicIntervalMs: 2500,
      now: () => fakeNowMs,
      random: () => 0.42,
    });

    // Verify ZERO raw wilderness resource nodes spawn on downtown roads, solid buildings, or concrete plazas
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

    // Simulate 3 full game days (3 * 240s = 720s = 7200 ticks at 10 Hz) and verify ZERO wall-clipping + real indoor & social life!
    let wallClipSamples = 0;
    let indoorSamples = 0;
    const visitedBuildings = new Set<string>();
    const totalTicks = DAY_DURATION_SECONDS * 3 * 10;
    const stepSize = 20; // 2s engine step per brain cycle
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
          visitedBuildings.add(a.insideBuildingId);
        }
      }
    }
    runner.stop();
    expect(wallClipSamples).toBe(0);
    expect(indoorSamples).toBeGreaterThan(200);
    expect(visitedBuildings.size).toBeGreaterThanOrEqual(8);

    const pulse = engine.getCityPulse();
    const conservation = engine.assertMonetaryConservation();
    const aliveCitizens = Array.from(engine.state.agents.values()).filter(
      (a) => a.status === 'awake' || a.status === 'sleeping',
    ).length;

    // Emit concrete KPI summary for audit verification
    console.info(
      `[3-DAY STAR CITY KPI] day=${pulse.day} alive=${aliveCitizens}/8 campfires=${pulse.economyStats.campfireCount} ` +
        `downtownPct=${pulse.economyStats.downtownPresencePct}% shopListings=${pulse.economyStats.activeShopListings} ` +
        `marketVolSilver=${pulse.economyStats.marketVolumeSilver} contracts=${pulse.economyStats.activeContracts} ` +
        `relations=${pulse.relations.length} chronicles=${engine.state.recentChronicles.length} ` +
        `heuristicCalls=${runner.getStats().totalHeuristicCalls}`,
    );

    expect(pulse.day).toBeGreaterThanOrEqual(4);
    expect(conservation.ok).toBe(true);
    expect(aliveCitizens).toBeGreaterThanOrEqual(6);

    // P0 Anti-Campfire-Spam invariant: campfires stay strictly controlled (no 15+ campfire wilderness spam!)
    expect(pulse.economyStats.campfireCount).toBeLessThanOrEqual(6);

    // P0 Downtown Presence invariant: citizens actively operate in Star City core districts
    expect(pulse.economyStats.downtownPresencePct).toBeGreaterThanOrEqual(50);

    // P0 Real Urban Economy & Living Human Society invariant: live exchange volume, contracts & rich social ties!
    expect(pulse.economyStats.marketVolumeSilver).toBeGreaterThan(0);
    expect(engine.state.contracts.size).toBeGreaterThanOrEqual(1);
    expect(pulse.relations.length).toBeGreaterThanOrEqual(6);

    // P0 Clean Modern Urban Chronicles: zero residual wilderness phrases
    const chronicleDump = engine.state.recentChronicles
      .map((c) => `${c.title} ${c.detail}`)
      .join('\n');
    expect(chronicleDump).not.toContain('荒野');
    expect(chronicleDump).not.toContain('法典石碑');
  });
});
