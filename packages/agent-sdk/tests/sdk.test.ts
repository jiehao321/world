import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { PassThrough } from 'node:stream';
import {
  AGENT_ACTION_TYPES,
  BLUEPRINT_IDS,
  ITEM_IDS,
  RECIPE_IDS,
  SKILL_IDS,
  WORLD_PROTOCOL_VERSION,
  WS_CLOSE_SESSION_REPLACED,
  type AgentServerMessage,
  type PerceptionPacket,
} from '@world/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { McpBridgeServer, WorldAgentClient, type buildWorldRulesPayload } from '../src/index.js';

interface MockServerContext {
  server: http.Server;
  wss: WebSocketServer;
  wsUrl: string;
  receivedMessages: Array<Record<string, unknown>>;
  sockets: Set<WebSocket>;
  close: () => Promise<void>;
}

function makeSamplePerception(tick = 42, eventSeq = 7): PerceptionPacket {
  return {
    type: 'perception',
    protocolVersion: WORLD_PROTOCOL_VERSION,
    continentId: 'wilds-alpha',
    tick,
    eventSeq,
    worldTime: {
      tick,
      day: 1,
      hour: 10.5,
      phase: 'day',
      weather: 'clear',
      ambientTemp: 18,
    },
    self: {
      id: 'agt_01TESTAGENT000000000000001',
      name: '测试游侠',
      x: 4,
      z: -2,
      gx: 34,
      gz: 31,
      hp: 100,
      maxHp: 100,
      hunger: 92,
      temperature: 37,
      stamina: 95,
      carryWeight: 12,
      maxCarryWeight: 100,
      status: 'awake',
      tribeId: null,
      tribeRole: null,
      reputation: 0,
      skills: {
        mining: { level: 1, xp: 0 },
        logging: { level: 2, xp: 20 },
        hunting: { level: 1, xp: 0 },
        farming: { level: 1, xp: 0 },
        smithing: { level: 1, xp: 0 },
        building: { level: 1, xp: 0 },
        cooking: { level: 1, xp: 0 },
        minting: { level: 1, xp: 0 },
      },
      inventory: [
        { item: 'silver_coin', qty: 15, mintMark: 'GENESIS' },
        { item: 'wood', qty: 6 },
      ],
      equippedWeapon: null,
      equippedArmor: null,
      equippedTool: null,
      inCombatSecondsLeft: 0,
      aggressorSecondsLeft: 0,
      respawnSecondsLeft: 0,
      respawnGraceSecondsLeft: 0,
      activeTask: null,
      standingOrders: {
        onAttacked: 'flee',
        fleeHpThreshold: 35,
        autoEatBelowHunger: 30,
        autoSeekWarmthBelowTemp: 35,
        autoRefuelFire: true,
        autoEquipBestGear: true,
      },
      currentAction: '巡视',
    },
    nearbyAgents: [],
    nearbyResources: [],
    nearbyStructures: [],
    nearbyLoot: [],
    nearbyCaravans: [],
    nearbyMarketQuotes: [],
    pendingTrades: [],
    pendingTribeInvites: [],
    activeContracts: [],
    witnessedCrimes: [],
    visibleLaws: [],
    recentEvents: [
      {
        seq: eventSeq,
        tick: tick - 1,
        kind: 'system',
        message: '风和日丽',
      },
    ],
    whispers: [
      {
        id: 'whs_01TESTWHISPER000000000001',
        text: '往东边树林看看',
        createdAtTick: tick - 2,
      },
    ],
  };
}

async function startMockAgentWsServer(
  onMessage?: (ws: WebSocket, msg: Record<string, unknown>, ctx: MockServerContext) => void,
): Promise<MockServerContext> {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: '/ws/agent' });
  const receivedMessages: Array<Record<string, unknown>> = [];
  const sockets = new Set<WebSocket>();

  const ctx: MockServerContext = {
    server,
    wss,
    wsUrl: '',
    receivedMessages,
    sockets,
    close: async () => {
      for (const s of Array.from(sockets)) {
        s.close(1001, 'TEST_SHUTDOWN');
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };

  wss.on('connection', (ws) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      receivedMessages.push(msg);

      if (onMessage) {
        onMessage(ws, msg, ctx);
        return;
      }

      if (msg.type === 'auth') {
        if (msg.protocolVersion !== WORLD_PROTOCOL_VERSION) {
          const err: AgentServerMessage = {
            type: 'auth_error',
            code: 'PROTOCOL_MISMATCH',
            message: 'Protocol major version mismatch',
          };
          ws.send(JSON.stringify(err));
          ws.close(4002, 'PROTOCOL_MISMATCH');
          return;
        }
        if (msg.token !== 'wld_live_valid_token_123456') {
          const err: AgentServerMessage = {
            type: 'auth_error',
            code: 'NO_PERMISSION',
            message: 'Invalid token',
          };
          ws.send(JSON.stringify(err));
          ws.close(4003, 'NO_PERMISSION');
          return;
        }
        const ok: AgentServerMessage = {
          type: 'auth_ok',
          agentId: 'agt_01TESTAGENT000000000000001',
          continentId: 'wilds-alpha',
          protocolVersion: WORLD_PROTOCOL_VERSION,
          tickMs: 100,
          serverTick: 42,
        };
        ws.send(JSON.stringify(ok));
        ws.send(JSON.stringify(makeSamplePerception(42, 7)));
      } else if (msg.type === 'ping') {
        const pong: AgentServerMessage = {
          type: 'pong',
          ts: typeof msg.ts === 'number' ? msg.ts : undefined,
          serverTick: 43,
        };
        ws.send(JSON.stringify(pong));
      } else if (msg.type === 'action') {
        const res: AgentServerMessage = {
          type: 'action_result',
          requestId: typeof msg.requestId === 'string' ? msg.requestId : undefined,
          ok: true,
          code: 'OK',
          message: 'Action executed',
          serverTick: 44,
        };
        ws.send(JSON.stringify(res));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  ctx.wsUrl = `ws://127.0.0.1:${port}/ws/agent`;
  return ctx;
}

describe('@world/agent-sdk (WorldAgentClient & McpBridgeServer)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('connects, authenticates, receives perception, auto-attaches basedOnTick/ack on act(), and handles explicit ack()', async () => {
    const mock = await startMockAgentWsServer();
    cleanups.push(() => mock.close());

    const client = new WorldAgentClient({
      wsUrl: mock.wsUrl,
      token: 'wld_live_valid_token_123456',
      heartbeatIntervalMs: 500,
      autoReconnect: false,
    });
    cleanups.push(() => client.close());

    const auth = await client.connect();
    expect(auth.agentId).toBe('agt_01TESTAGENT000000000000001');
    expect(auth.protocolVersion).toBe(WORLD_PROTOCOL_VERSION);

    const perception = await client.waitForPerception({ timeoutMs: 2000 });
    expect(perception.tick).toBe(42);
    expect(perception.eventSeq).toBe(7);

    // Local Zod validation catches invalid action without network round-trip
    const invalidResult = await client.act({
      type: 'move_to',
      x: Number.NaN,
      z: 0,
    });
    expect(invalidResult.ok).toBe(false);
    expect(invalidResult.code).toBe('INVALID_PAYLOAD');

    // Valid act() correlates requestId & auto-attaches basedOnTick + ackEventSeq + ackWhisperIds
    const result = await client.act({ type: 'speak', message: '荒野日安！' }, '礼貌问好');
    expect(result.ok).toBe(true);
    expect(result.code).toBe('OK');

    const sentAction = mock.receivedMessages.find((m) => m.type === 'action');
    expect(sentAction).toBeDefined();
    expect(sentAction?.basedOnTick).toBe(42);
    expect(sentAction?.ackEventSeq).toBe(7);
    expect(sentAction?.ackWhisperIds).toEqual(['whs_01TESTWHISPER000000000001']);
    expect(sentAction?.thought).toBe('礼貌问好');

    // Explicit ack()
    expect(client.ack(9, ['whs_extra'])).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    const sentAck = mock.receivedMessages.find((m) => m.type === 'ack');
    expect(sentAck).toEqual({
      type: 'ack',
      eventSeq: 9,
      whisperIds: ['whs_extra'],
    });
  });

  it('rejects on PROTOCOL_MISMATCH and does NOT auto-reconnect when kicked with 4009 SESSION_REPLACED', async () => {
    const mock = await startMockAgentWsServer();
    cleanups.push(() => mock.close());

    const badProtoClient = new WorldAgentClient({
      wsUrl: mock.wsUrl,
      token: 'wld_live_valid_token_123456',
      protocolVersion: '2.0.0',
      autoReconnect: false,
    });
    await expect(badProtoClient.connect()).rejects.toThrow(/PROTOCOL_MISMATCH/);

    let connectCount = 0;
    const kickMock = await startMockAgentWsServer((ws, msg) => {
      if (msg.type === 'auth') {
        connectCount += 1;
        ws.send(
          JSON.stringify({
            type: 'auth_ok',
            agentId: 'agt_01TEST',
            continentId: 'wilds-alpha',
            protocolVersion: WORLD_PROTOCOL_VERSION,
            tickMs: 100,
            serverTick: 10,
          }),
        );
        setTimeout(() => ws.close(WS_CLOSE_SESSION_REPLACED, 'SESSION_REPLACED'), 30);
      }
    });
    cleanups.push(() => kickMock.close());

    const client = new WorldAgentClient({
      wsUrl: kickMock.wsUrl,
      token: 'wld_live_valid_token_123456',
      autoReconnect: true,
      reconnectBaseMs: 100,
    });
    cleanups.push(() => client.close());

    let closedCode = 0;
    client.on('disconnected', ({ code }) => {
      closedCode = code;
    });
    await client.connect();
    await new Promise((r) => setTimeout(r, 250));
    expect(closedCode).toBe(WS_CLOSE_SESSION_REPLACED);
    expect(connectCount).toBe(1);
  });

  it('handles full MCP JSON-RPC 2.0 stdio lifecycle (initialize, tools/list, tools/call & errors)', async () => {
    const mock = await startMockAgentWsServer();
    cleanups.push(() => mock.close());

    const client = new WorldAgentClient({
      wsUrl: mock.wsUrl,
      token: 'wld_live_valid_token_123456',
      autoReconnect: false,
    });
    cleanups.push(() => client.close());
    await client.connect();
    await client.waitForPerception();

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const responses: Array<Record<string, unknown>> = [];
    let outBuf = '';
    stdout.on('data', (chunk: Buffer | string) => {
      outBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let nl = outBuf.indexOf('\n');
      while (nl !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (line.length > 0) {
          responses.push(JSON.parse(line) as Record<string, unknown>);
        }
        nl = outBuf.indexOf('\n');
      }
    });

    const bridge = new McpBridgeServer({ client, input: stdin, output: stdout });
    bridge.start();
    cleanups.push(async () => bridge.stop());

    const sendRpc = (payload: Record<string, unknown>): void => {
      stdin.write(`${JSON.stringify(payload)}\n`);
    };

    const waitForId = async (id: number): Promise<Record<string, unknown>> => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const found = responses.find((r) => r.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
    };

    // 1. initialize
    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test', version: '1.0' } },
    });
    const initRes = await waitForId(1);
    const initResult = initRes.result as { protocolVersion: string; serverInfo: { name: string } };
    expect(initResult.protocolVersion).toBe('2024-11-05');
    expect(initResult.serverInfo.name).toBe('world-mcp-bridge');

    // 2. notification (must produce zero response)
    const countBeforeNotif = responses.length;
    sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await new Promise((r) => setTimeout(r, 40));
    expect(responses.length).toBe(countBeforeNotif);

    // 3. tools/list
    sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const listRes = await waitForId(2);
    const tools = (listRes.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([
      'world_observe',
      'world_act',
      'world_rules',
      'world_status',
    ]);

    // 4. tools/call -> world_rules
    sendRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'world_rules', arguments: { section: 'all' } },
    });
    const rulesRes = await waitForId(3);
    const rulesText = (rulesRes.result as { content: Array<{ text: string }> }).content[0]!.text;
    const rulesData = JSON.parse(rulesText) as ReturnType<typeof buildWorldRulesPayload>;
    expect((rulesData.blueprints as unknown[]).length).toBe(BLUEPRINT_IDS.length);
    expect((rulesData.items as unknown[]).length).toBe(ITEM_IDS.length);
    expect((rulesData.recipes as unknown[]).length).toBe(RECIPE_IDS.length);
    expect((rulesData.skills as unknown[]).length).toBe(SKILL_IDS.length);
    expect((rulesData.actionTypes as unknown[]).length).toBe(AGENT_ACTION_TYPES.length);

    // 5. tools/call -> world_observe
    sendRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'world_observe', arguments: {} },
    });
    const obsRes = await waitForId(4);
    const obsPacket = JSON.parse(
      (obsRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as PerceptionPacket;
    expect(obsPacket.self.name).toBe('测试游侠');

    // 6. tools/call -> world_act
    sendRpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'world_act',
        arguments: { action: { type: 'idle', reason: '观察四周' }, thought: '先站稳脚跟' },
      },
    });
    const actRes = await waitForId(5);
    const actData = JSON.parse(
      (actRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; code: string };
    expect(actData.ok).toBe(true);
    expect(actData.code).toBe('OK');

    // 7. tools/call -> world_status
    sendRpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'world_status', arguments: {} },
    });
    const statusRes = await waitForId(6);
    const statusData = JSON.parse(
      (statusRes.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { authenticated: boolean; self: { assets: { silverCoins: number } } };
    expect(statusData.authenticated).toBe(true);
    expect(statusData.self.assets.silverCoins).toBe(15);

    // 8. Unknown method returns JSON-RPC -32601
    sendRpc({ jsonrpc: '2.0', id: 7, method: 'unknown/method' });
    const errRes = await waitForId(7);
    expect((errRes.error as { code: number }).code).toBe(-32601);
  });

  it('P1-1 regressions: coalesces concurrent connect(), isolates obsolete socket close, resets ack state on server restart, and awaits McpBridge readyPromise', async () => {
    let authCalls = 0;
    let currentServerTick = 100;
    let currentContinent = 'wilds-alpha';
    const pingCounts: number[] = [];

    const mock = await startMockAgentWsServer((ws, msg) => {
      if (msg.type === 'auth') {
        authCalls += 1;
        const connIndex = authCalls - 1;
        pingCounts[connIndex] = 0;
        ws.send(
          JSON.stringify({
            type: 'auth_ok',
            agentId: 'agt_01TESTAGENT000000000000001',
            continentId: currentContinent,
            protocolVersion: WORLD_PROTOCOL_VERSION,
            tickMs: 100,
            serverTick: currentServerTick,
          }),
        );
        ws.send(
          JSON.stringify(
            makeSamplePerception(currentServerTick, currentServerTick === 100 ? 50 : 2),
          ),
        );
      } else if (msg.type === 'ping') {
        const idx = Math.max(0, authCalls - 1);
        pingCounts[idx] = (pingCounts[idx] ?? 0) + 1;
        ws.send(JSON.stringify({ type: 'pong', ts: msg.ts, serverTick: currentServerTick }));
      } else if (msg.type === 'action') {
        ws.send(
          JSON.stringify({
            type: 'action_result',
            requestId: typeof msg.requestId === 'string' ? msg.requestId : undefined,
            ok: true,
            code: 'OK',
            message: 'ok',
            serverTick: currentServerTick + 1,
          }),
        );
      }
    });
    cleanups.push(() => mock.close());

    const client = new WorldAgentClient({
      wsUrl: mock.wsUrl,
      token: 'wld_live_valid_token_123456',
      heartbeatIntervalMs: 500,
      autoReconnect: true,
      reconnectBaseMs: 100,
    });
    cleanups.push(() => client.close());

    // Concurrent connect() calls MUST coalesce into a single handshake (authCalls === 1)
    const [infoA, infoB] = await Promise.all([client.connect(), client.connect()]);
    expect(infoA.agentId).toBe(infoB.agentId);
    expect(authCalls).toBe(1);

    await client.waitForPerception({ timeoutMs: 2000 });
    await client.act({ type: 'idle' });
    const firstAction = mock.receivedMessages.find((m) => m.type === 'action');
    expect(firstAction?.ackEventSeq).toBe(50);

    // Simulate server restart with lower serverTick (5 < 100) and drop existing socket
    currentServerTick = 5;
    currentContinent = 'wilds-beta';
    for (const s of Array.from(mock.sockets)) {
      s.close(1012, 'SERVER_RESTART');
    }

    // Wait for auto-reconnect and fresh perception from restarted server
    await new Promise((r) => setTimeout(r, 350));
    expect(authCalls).toBe(2);
    expect(client.isConnected()).toBe(true);
    expect(client.getStatus().continentId).toBe('wilds-beta');

    // Because server reset cleared lastAckedEventSeq, new low eventSeq=2 MUST be acked!
    mock.receivedMessages.length = 0;
    await client.act({ type: 'idle' });
    const postRestartAction = mock.receivedMessages.find((m) => m.type === 'action');
    expect(postRestartAction?.ackEventSeq).toBe(2);

    // Heartbeat MUST stay alive after reconnect (not killed by old socket close)
    await new Promise((r) => setTimeout(r, 600));
    expect(pingCounts[1] ?? 0).toBeGreaterThanOrEqual(1);

    // McpBridge readyPromise: tool calls arriving before connect resolves wait cleanly!
    const delayedClient = new WorldAgentClient({
      wsUrl: mock.wsUrl,
      token: 'wld_live_valid_token_123456',
      autoReconnect: false,
    });
    cleanups.push(() => delayedClient.close());
    const readyPromise = new Promise<void>((resolve) => setTimeout(resolve, 120)).then(() =>
      delayedClient.connect(),
    );

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const out: Array<Record<string, unknown>> = [];
    stdout.on('data', (chunk: Buffer | string) => {
      const lines = (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      for (const l of lines) out.push(JSON.parse(l) as Record<string, unknown>);
    });
    const bridge = new McpBridgeServer({
      client: delayedClient,
      input: stdin,
      output: stdout,
      readyPromise,
    });
    bridge.start();
    cleanups.push(async () => bridge.stop());

    // Send world_act immediately BEFORE delayedClient finishes connecting
    stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'world_act', arguments: { action: { type: 'idle' } } },
      })}\n`,
    );

    const deadline = Date.now() + 2000;
    while (!out.some((r) => r.id === 99) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    const res99 = out.find((r) => r.id === 99);
    expect(res99).toBeDefined();
    const res99Body = JSON.parse(
      (res99!.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; code: string };
    expect(res99Body.ok).toBe(true);
    expect(res99Body.code).toBe('OK');
  });
});
