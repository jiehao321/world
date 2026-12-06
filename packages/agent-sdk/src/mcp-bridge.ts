#!/usr/bin/env node
import { resolve } from 'node:path';
import { type Readable, type Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  AGENT_ACTION_TYPES,
  ATTACK_RADIUS,
  BLUEPRINT_LIST,
  CRAFT_RECIPES,
  DAY_DURATION_SECONDS,
  DEFAULT_STANDING_ORDERS,
  ERROR_CODES,
  GRID_SIZE,
  INTERACT_RADIUS,
  ITEM_META,
  MAX_CARRY_WEIGHT,
  SKILL_IDS,
  SKILL_TOTAL_LEVEL_CAP,
  TILE_SIZE,
  WORLD_PROTOCOL_VERSION,
  AgentActionSchema,
  type AgentAction,
} from '@world/shared';
import { WorldAgentClient } from './client.js';

const DEFAULT_MCP_PROTOCOL_VERSION = '2024-11-05';
const SERVER_NAME = 'world-mcp-bridge';
const SERVER_VERSION = '0.1.0';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type WorldRulesSection =
  'all' | 'blueprints' | 'items' | 'recipes' | 'skills' | 'actions' | 'standing_orders';

export function buildWorldRulesPayload(
  section: WorldRulesSection = 'all',
): Record<string, unknown> {
  const full = {
    protocolVersion: WORLD_PROTOCOL_VERSION,
    worldConstants: {
      gridSize: GRID_SIZE,
      tileSize: TILE_SIZE,
      dayDurationSeconds: DAY_DURATION_SECONDS,
      interactRadius: INTERACT_RADIUS,
      attackRadius: ATTACK_RADIUS,
      maxCarryWeight: MAX_CARRY_WEIGHT,
      skillTotalLevelCap: SKILL_TOTAL_LEVEL_CAP,
    },
    blueprints: BLUEPRINT_LIST,
    items: Object.values(ITEM_META),
    recipes: CRAFT_RECIPES,
    skills: SKILL_IDS,
    actionTypes: AGENT_ACTION_TYPES,
    errorCodes: ERROR_CODES,
    standingOrders: DEFAULT_STANDING_ORDERS,
  };

  if (section === 'all') return full;
  if (section === 'blueprints') return { blueprints: full.blueprints };
  if (section === 'items') return { items: full.items };
  if (section === 'recipes') return { recipes: full.recipes };
  if (section === 'skills') {
    return { skills: full.skills, skillTotalLevelCap: SKILL_TOTAL_LEVEL_CAP };
  }
  if (section === 'actions') {
    return { actionTypes: full.actionTypes, errorCodes: full.errorCodes };
  }
  return { standingOrders: full.standingOrders };
}

const MCP_TOOLS = [
  {
    name: 'world_observe',
    description:
      'Pull the latest AOI perception packet from the World server (vitals, nearby agents/resources/structures/loot/caravans, local market quotes within 8 tiles, contracts, witnessed crimes, laws, events, and owner whispers).',
    inputSchema: {
      type: 'object',
      properties: {
        fresh: {
          type: 'boolean',
          description: 'When true, wait for the next newly pushed perception frame.',
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional wait timeout in milliseconds (default 3000).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'world_act',
    description:
      'Submit any valid World AgentAction (move_to, gather, craft, build, speak, trade_offer, market_order, bank_deposit, contract_create, etc.). Automatically attaches latest basedOnTick, ackEventSeq, and ackWhisperIds.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'object',
          description: 'A valid AgentAction object with a discriminated `type` field.',
        },
        thought: {
          type: 'string',
          description: 'Optional private inner thought (<=300 chars, visible only to the owner).',
        },
        basedOnTick: {
          type: 'integer',
          description: 'Optional tick reference (defaults to latest perception tick).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'world_rules',
    description:
      'Query World catalog & rulebooks: 16 blueprints, 25 items, 12 crafting recipes, 8 skills, 53 action types (including urban career, commute, work_shift, buy_urban_item, lease_home, publish_news), error codes, and Standing Orders defaults.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['all', 'blueprints', 'items', 'recipes', 'skills', 'actions', 'standing_orders'],
          description: 'Optional subset to return (defaults to all).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'world_status',
    description:
      'Inspect current WebSocket connection state, agent identity, vitals, skills, carry weight, coin/banknote balances, and last action result.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
] as const;

export interface McpBridgeServerOptions {
  client: WorldAgentClient;
  input: Readable;
  output: Writable;
  /** Optional startup connect promise awaited before executing live world tools. */
  readyPromise?: Promise<unknown>;
}

/**
 * Zero-dependency JSON-RPC 2.0 MCP stdio server bridging Claude / Codex / Cursor
 * to a live World server via `WorldAgentClient` (PROTOCOL.md §4).
 */
export class McpBridgeServer {
  private readonly client: WorldAgentClient;
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly readyPromise: Promise<unknown> | null;
  private buffer = '';
  private started = false;

  constructor(options: McpBridgeServerOptions) {
    this.client = options.client;
    this.input = options.input;
    this.output = options.output;
    this.readyPromise = options.readyPromise ?? null;
  }

  private async waitUntilReady(timeoutMs = 5000): Promise<void> {
    if (this.client.isConnected() || this.readyPromise === null) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      this.readyPromise.catch(() => undefined),
      new Promise<void>((resolveWait) => {
        timer = setTimeout(resolveWait, Math.max(50, timeoutMs));
        timer.unref();
      }),
    ]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.input.setEncoding('utf8');
    this.input.on('data', this.handleData);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.input.off('data', this.handleData);
  }

  private readonly handleData = (chunk: string | Buffer): void => {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIdx = this.buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (line.length > 0) {
        void this.handleLine(line);
      }
      newlineIdx = this.buffer.indexOf('\n');
    }
  };

  private writeResponse(response: JsonRpcResponse): void {
    if (this.output.writableEnded) return;
    this.output.write(`${JSON.stringify(response)}\n`);
  }

  private async handleLine(line: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON.' },
      });
      return;
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { jsonrpc?: unknown }).jsonrpc !== '2.0' ||
      typeof (parsed as { method?: unknown }).method !== 'string'
    ) {
      this.writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      });
      return;
    }

    const req = parsed as JsonRpcRequest;
    const isNotification = req.id === undefined;

    try {
      const result = await this.handleMethod(req.method, req.params ?? {});
      if (!isNotification) {
        this.writeResponse({
          jsonrpc: '2.0',
          id: req.id ?? null,
          result,
        });
      }
    } catch (err: unknown) {
      if (!isNotification) {
        const message = err instanceof Error ? err.message : 'Internal MCP bridge error.';
        const code =
          typeof err === 'object' &&
          err !== null &&
          'rpcCode' in err &&
          typeof (err as { rpcCode?: unknown }).rpcCode === 'number'
            ? (err as { rpcCode: number }).rpcCode
            : -32603;
        this.writeResponse({
          jsonrpc: '2.0',
          id: req.id ?? null,
          error: { code, message },
        });
      }
    }
  }

  async handleMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'initialize') {
      const requestedVersion =
        typeof params.protocolVersion === 'string' && params.protocolVersion.trim().length > 0
          ? params.protocolVersion.trim()
          : DEFAULT_MCP_PROTOCOL_VERSION;
      return {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
      };
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return {};
    }

    if (method === 'ping') {
      return {};
    }

    if (method === 'tools/list') {
      return {
        tools: MCP_TOOLS,
      };
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      const rawArgs =
        typeof params.arguments === 'object' && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      return this.callTool(toolName, rawArgs);
    }

    const err = new Error(`Method not found: ${method}`) as Error & { rpcCode?: number };
    err.rpcCode = -32601;
    throw err;
  }

  private async callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
    const asText = (
      data: unknown,
      isError = false,
    ): { content: Array<{ type: 'text'; text: string }>; isError?: boolean } => ({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      ...(isError ? { isError: true } : {}),
    });

    if (name === 'world_rules') {
      const validSections = new Set<WorldRulesSection>([
        'all',
        'blueprints',
        'items',
        'recipes',
        'skills',
        'actions',
        'standing_orders',
      ]);
      const requested =
        typeof args.section === 'string' && validSections.has(args.section as WorldRulesSection)
          ? (args.section as WorldRulesSection)
          : 'all';
      return asText(buildWorldRulesPayload(requested));
    }

    if (name === 'world_observe') {
      const fresh = args.fresh === true;
      const timeoutMs =
        typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
          ? Math.max(100, Math.min(15_000, Math.floor(args.timeoutMs)))
          : 3000;
      await this.waitUntilReady(timeoutMs);
      try {
        const packet = await this.client.waitForPerception({ fresh, timeoutMs });
        return asText(packet);
      } catch (err: unknown) {
        return asText(
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Unable to observe world perception.',
          },
          true,
        );
      }
    }

    if (name === 'world_act') {
      const parsedAction = AgentActionSchema.safeParse(args.action);
      if (!parsedAction.success) {
        return asText(
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: parsedAction.error.issues[0]?.message ?? 'Invalid AgentAction argument.',
          },
          true,
        );
      }
      const thought = typeof args.thought === 'string' ? args.thought : undefined;
      const basedOnTick =
        typeof args.basedOnTick === 'number' && Number.isInteger(args.basedOnTick)
          ? args.basedOnTick
          : undefined;
      await this.waitUntilReady(5000);
      try {
        const result = await this.client.act(parsedAction.data as AgentAction, thought, {
          ...(basedOnTick !== undefined ? { basedOnTick } : {}),
        });
        return asText(result, false);
      } catch (err: unknown) {
        return asText(
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: err instanceof Error ? err.message : 'Failed to execute action.',
          },
          true,
        );
      }
    }

    if (name === 'world_status') {
      await this.waitUntilReady(5000);
      const status = this.client.getStatus();
      const self = status.latestPerception?.self ?? null;
      let silverCoins = 0;
      let goldCoins = 0;
      let banknotes = 0;
      if (self) {
        for (const slot of self.inventory) {
          if (slot.item === 'silver_coin') silverCoins += slot.qty;
          else if (slot.item === 'gold_coin') goldCoins += slot.qty;
          else if (slot.item === 'banknote') banknotes += slot.qty;
        }
      }

      return asText({
        connected: status.connected,
        authenticated: status.authenticated,
        agentId: status.agentId,
        continentId: status.continentId,
        protocolVersion: status.protocolVersion,
        serverTick: status.serverTick,
        lastActionResult: status.lastActionResult,
        self: self
          ? {
              name: self.name,
              status: self.status,
              x: self.x,
              z: self.z,
              hp: self.hp,
              maxHp: self.maxHp,
              hunger: self.hunger,
              temperature: self.temperature,
              stamina: self.stamina,
              carryWeight: self.carryWeight,
              maxCarryWeight: self.maxCarryWeight,
              reputation: self.reputation,
              tribeId: self.tribeId,
              tribeRole: self.tribeRole,
              skills: self.skills,
              assets: { silverCoins, goldCoins, banknotes },
              equippedWeapon: self.equippedWeapon,
              equippedArmor: self.equippedArmor,
              equippedTool: self.equippedTool,
              activeTask: self.activeTask,
              standingOrders: self.standingOrders,
            }
          : null,
      });
    }

    return asText({ ok: false, error: `Unknown tool: ${name}` }, true);
  }
}

async function runCli(): Promise<void> {
  const wsUrl = process.env.WORLD_WS_URL?.trim() || 'ws://127.0.0.1:8787/ws/agent';
  const token = process.env.WORLD_AGENT_TOKEN?.trim() || '';
  if (token.length === 0) {
    console.error('[world-mcp-bridge] Missing required env WORLD_AGENT_TOKEN.');
    process.exit(1);
  }

  const client = new WorldAgentClient({
    wsUrl,
    token,
    autoReconnect: true,
  });

  client.on('error', (err) => {
    console.error('[world-mcp-bridge] WorldAgentClient error:', err.message);
  });

  const readyPromise = client
    .connect()
    .then((info) => {
      console.error(
        `[world-mcp-bridge] Connected as ${info.agentId} on ${info.continentId} (protocol ${info.protocolVersion})`,
      );
    })
    .catch((err: unknown) => {
      console.error(
        '[world-mcp-bridge] Initial connection failed (will keep retrying if transient):',
        err instanceof Error ? err.message : String(err),
      );
    });

  const bridge = new McpBridgeServer({
    client,
    input: process.stdin,
    output: process.stdout,
    readyPromise,
  });
  bridge.start();
  await readyPromise;

  const shutdown = (): void => {
    bridge.stop();
    void client.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMainModule =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  void runCli();
}
