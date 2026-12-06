import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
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

describe('Star City Urban Metropolis — City Pulse, Leaderboard & Lightweight Visitor Chat', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop();
      if (s) {
        await new Promise<void>((res) => s.close(() => res()));
      }
    }
  });

  it('bootstraps 8 modern urban citizens in downtown Star City and serves redacted GET /api/v1/city/pulse', async () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    expect(engine.state.agents.size).toBe(8);
    const names = Array.from(engine.state.agents.values()).map((a) => a.name);
    expect(names).toContain('林致远');
    expect(names).toContain('周明轩');
    expect(names).toContain('苏青禾');
    expect(names).toContain('雷震岳');
    expect(engine.state.structures.size).toBeGreaterThanOrEqual(10);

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

    // Strict privacy/redaction guarantee: ZERO private wallet/inventory/secret fields leaked!
    const serialized = JSON.stringify(body.pulse);
    expect(serialized).not.toContain('ownerSecret');
    expect(serialized).not.toContain('inventory');
    expect(serialized).not.toContain('silver_coin');
    expect(serialized).not.toContain('lastThought');
  });

  it('handles POST /api/v1/visitor/chat with live speech bubble, social memory & zero economy mutation', async () => {
    const engine = new WorldEngine({ config: { seed: 20261206, seedInitialCitizens: true } });
    const banker = Array.from(engine.state.agents.values()).find((a) => a.name === '周明轩')!;
    expect(banker).toBeDefined();

    const beforeInvJson = JSON.stringify(banker.inventory);
    const beforeMetricsJson = JSON.stringify(engine.getMetrics().silver);
    const beforeMemCount = banker.memories.length;

    const { server, baseUrl } = await startTestHttpServer(engine);
    servers.push(server);

    // 1. In-range street chat succeeds & broadcasts live SpeechBubble
    const resp = await fetch(`${baseUrl}/api/v1/visitor/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitorName: '阿杰',
        x: banker.x + 1.5,
        z: banker.z + 1.0,
        message: '今天星城行情怎么样？',
        targetAgentId: banker.id,
      }),
    });
    expect(resp.status).toBe(200);
    const chat = (await resp.json()) as {
      ok: boolean;
      targetAgentId: string;
      targetAgentName: string;
      reply: string;
      replySource: string;
    };
    expect(chat.ok).toBe(true);
    expect(chat.targetAgentId).toBe(banker.id);
    expect(chat.targetAgentName).toBe('周明轩');
    expect(chat.replySource).toBe('urban_persona');
    expect(chat.reply.length).toBeGreaterThan(8);

    // Speech bubble pushed for all observers & social memory recorded
    expect(
      engine.state.speeches.some((s) => s.agentId === banker.id && s.text === chat.reply),
    ).toBe(true);
    expect(banker.memories.length).toBe(beforeMemCount + 1);

    // ZERO economic / wallet / coin mutation!
    expect(JSON.stringify(banker.inventory)).toBe(beforeInvJson);
    expect(JSON.stringify(engine.getMetrics().silver)).toBe(beforeMetricsJson);

    // 2. Out-of-range chat rejected cleanly with TOO_FAR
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
});
