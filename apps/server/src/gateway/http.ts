import type http from 'node:http';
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
  ChroniclesQuerySchema,
  DeleteAgentRequestSchema,
  SendWhisperRequestSchema,
  ToggleSleepRequestSchema,
  VisitorChatRequestSchema,
  createCreateAgentRequestSchema,
  createTestLlmRequestSchema,
} from '@world/shared';
import { testLlmConnection } from '../brain/llm-client.js';
import { type ServerConfig } from '../config.js';
import { SlidingWindowRateLimiter, normalizeClientIp } from '../security/rate-limit.js';
import { SsrfFetchError, parseAndValidateOutboundUrl } from '../security/ssrf.js';
import { type WorldEngine } from '../world/engine.js';

const MAX_HTTP_BODY_BYTES = 64 * 1024;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

class HttpBodyError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;

  constructor(statusCode: number, errorCode: string, message: string) {
    super(message);
    this.name = 'HttpBodyError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export interface HttpGatewayOptions {
  engine: WorldEngine;
  config: ServerConfig;
  startedAtMs?: number;
  onAgentDeleted?: (agentId: string) => void;
  now?: () => number;
}

export interface HttpGateway {
  handleRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  agentCreateLimiter: SlidingWindowRateLimiter;
  testLlmLimiter: SlidingWindowRateLimiter;
}

function getClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
    if (typeof raw === 'string' && raw.trim().length > 0) {
      const hops = raw
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      // Rightmost hop is appended by the trusted reverse proxy and cannot be spoofed by clients
      const rightmost = hops[hops.length - 1];
      if (rightmost) return normalizeClientIp(rightmost);
    }
  }
  return normalizeClientIp(req.socket.remoteAddress);
}

function getHeaderString(req: http.IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(val) && typeof val[0] === 'string') {
    const trimmed = val[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function setCorsHeaders(res: http.ServerResponse, corsOrigin: string): void {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Owner-Secret, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  corsOrigin: string,
  options?: { closeConnection?: boolean; req?: http.IncomingMessage },
): void {
  if (res.writableEnded) return;
  const serialized = JSON.stringify(body);
  setCorsHeaders(res, corsOrigin);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(serialized, 'utf8')));
  if (options?.closeConnection) {
    res.setHeader('Connection', 'close');
    if (options.req) {
      const incoming = options.req;
      res.once('finish', () => {
        incoming.destroy();
      });
    }
  }
  res.end(serialized);
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = MAX_HTTP_BODY_BYTES,
): Promise<unknown> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpBodyError(
        413,
        ERROR_CODES.INVALID_PAYLOAD,
        `请求体超过 ${maxBytes} 字节上限。`,
      );
    }
  }

  return new Promise<unknown>((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let failed = false;

    req.on('data', (chunk: Buffer | string) => {
      if (failed) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        failed = true;
        req.pause();
        rejectPromise(
          new HttpBodyError(413, ERROR_CODES.INVALID_PAYLOAD, `请求体超过 ${maxBytes} 字节上限。`),
        );
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (failed) return;
      const rawText = Buffer.concat(chunks).toString('utf8').trim();
      if (rawText.length === 0) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(rawText));
      } catch {
        rejectPromise(
          new HttpBodyError(400, ERROR_CODES.INVALID_PAYLOAD, '请求体不是合法的 JSON 格式。'),
        );
      }
    });

    req.on('error', () => {
      if (failed) return;
      failed = true;
      rejectPromise(
        new HttpBodyError(400, ERROR_CODES.INVALID_PAYLOAD, '读取请求体时发生连接异常。'),
      );
    });
  });
}

function decodePathParam(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 && decoded.length <= 128 ? decoded : null;
  } catch {
    return null;
  }
}

function mapActionResultStatus(code: string): number {
  switch (code) {
    case ERROR_CODES.OK:
    case ERROR_CODES.CHANNEL_STARTED:
      return 200;
    case ERROR_CODES.INVALID_TARGET:
      return 404;
    case ERROR_CODES.NO_PERMISSION:
    case ERROR_CODES.ROLE_FORBIDDEN:
      return 403;
    case ERROR_CODES.RATE_LIMITED:
      return 429;
    case ERROR_CODES.IN_COMBAT:
      return 409;
    default:
      return 400;
  }
}

export function createHttpGateway(options: HttpGatewayOptions): HttpGateway {
  const { engine, config } = options;
  const nowFn = options.now ?? (() => Date.now());
  const startedAtMs = options.startedAtMs ?? nowFn();

  const agentCreateLimiter = new SlidingWindowRateLimiter({
    limit: config.maxAgentsPerIpPerDay,
    windowMs: ONE_DAY_MS,
    now: nowFn,
  });

  const testLlmLimiter = new SlidingWindowRateLimiter({
    limit: config.maxTestLlmPerIp10Min,
    windowMs: TEN_MINUTES_MS,
    now: nowFn,
  });

  const visitorChatLimiter = new SlidingWindowRateLimiter({
    limit: 24,
    windowMs: 60 * 1000,
    now: nowFn,
  });

  const createAgentSchema = createCreateAgentRequestSchema({
    allowPrivateHosts: config.allowPrivateHosts,
  });
  const testLlmSchema = createTestLlmRequestSchema({
    allowPrivateHosts: config.allowPrivateHosts,
  });

  const dispatch = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      setCorsHeaders(res, config.corsOrigin);
      res.statusCode = 204;
      res.end();
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(
        res,
        400,
        { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '非法的请求 URL。' },
        config.corsOrigin,
      );
      return;
    }

    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    const clientIp = getClientIp(req, config.trustProxy);

    // 1. GET /api/v1/health
    if (method === 'GET' && pathname === '/api/v1/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          protocolVersion: WORLD_PROTOCOL_VERSION,
          continentId: engine.state.config.continentId,
          worldTime: engine.getWorldTime(),
          metrics: engine.getMetrics(),
          uptimeSec: Number(((nowFn() - startedAtMs) / 1000).toFixed(1)),
        },
        config.corsOrigin,
      );
      return;
    }

    // 2. GET /api/v1/world/overview (redacted + delayed per OBSERVER_DELAY_SEC & MARKET_PUBLIC_DELAY_SEC)
    if (method === 'GET' && pathname === '/api/v1/world/overview') {
      const snapshot = engine.buildWorldInit();
      sendJson(
        res,
        200,
        {
          ok: true,
          protocolVersion: snapshot.protocolVersion,
          continentId: snapshot.continentId,
          frameSeq: snapshot.frameSeq,
          delaySec: snapshot.delaySec,
          marketDelaySec: snapshot.marketDelaySec,
          terrain: snapshot.terrain,
          worldTime: snapshot.worldTime,
          agents: snapshot.agents,
          resources: snapshot.resources,
          structures: snapshot.structures,
          lootBags: snapshot.lootBags,
          caravans: snapshot.caravans,
          tribes: snapshot.tribes,
          laws: snapshot.laws,
          marketTicks: snapshot.marketTicks,
          chronicles: snapshot.chronicles,
          speeches: snapshot.speeches,
          metrics: engine.getMetrics(),
        },
        config.corsOrigin,
      );
      return;
    }

    // 3. POST /api/v1/agents/test-llm (must match BEFORE /api/v1/agents/:id!)
    if (method === 'POST' && pathname === '/api/v1/agents/test-llm') {
      const rate = testLlmLimiter.consume(clientIp);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            ok: false,
            latencyMs: 0,
            code: ERROR_CODES.RATE_LIMITED,
            message: `测试频率过高，请 ${Math.ceil(rate.retryAfterMs / 1000)} 秒后再试。`,
            retryAfterMs: rate.retryAfterMs,
          },
          config.corsOrigin,
        );
        return;
      }

      const rawBody = await readJsonBody(req);
      const parsed = testLlmSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(
          res,
          400,
          {
            ok: false,
            latencyMs: 0,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: parsed.error.issues[0]?.message ?? '大模型测试参数不合法。',
          },
          config.corsOrigin,
        );
        return;
      }

      try {
        parseAndValidateOutboundUrl(parsed.data.baseUrl, config.allowPrivateHosts);
      } catch (err: unknown) {
        const code = err instanceof SsrfFetchError ? err.code : 'SSRF_BLOCKED';
        sendJson(
          res,
          400,
          {
            ok: false,
            latencyMs: 0,
            code,
            message: '目标大模型地址被安全策略拦截。',
          },
          config.corsOrigin,
        );
        return;
      }

      const result = await testLlmConnection(parsed.data, {
        allowPrivateHosts: config.allowPrivateHosts,
        lookup: config.ssrfLookup,
      });
      const status = result.code === 'SSRF_BLOCKED' || result.code === 'INVALID_URL' ? 400 : 200;
      sendJson(res, status, result, config.corsOrigin);
      return;
    }

    // 4. POST /api/v1/agents
    if (method === 'POST' && pathname === '/api/v1/agents') {
      const rate = agentCreateLimiter.check(clientIp);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            ok: false,
            code: ERROR_CODES.RATE_LIMITED,
            message: `每个 IP 每日最多创建 ${config.maxAgentsPerIpPerDay} 名公民（注销不退配额）。`,
            retryAfterMs: rate.retryAfterMs,
          },
          config.corsOrigin,
        );
        return;
      }

      const rawBody = await readJsonBody(req);
      const parsed = createAgentSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(
          res,
          400,
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: parsed.error.issues[0]?.message ?? '创建角色参数不合法。',
          },
          config.corsOrigin,
        );
        return;
      }

      if (parsed.data.llm) {
        try {
          parseAndValidateOutboundUrl(parsed.data.llm.baseUrl, config.allowPrivateHosts);
        } catch (err: unknown) {
          const code = err instanceof SsrfFetchError ? err.code : 'SSRF_BLOCKED';
          sendJson(
            res,
            400,
            {
              ok: false,
              code,
              message: '大模型 Base URL 未通过 SSRF 安全校验。',
            },
            config.corsOrigin,
          );
          return;
        }
      }

      try {
        const created = engine.createAgent({
          name: parsed.data.name,
          brainMode: parsed.data.brainMode,
          ...(parsed.data.appearance ? { appearance: parsed.data.appearance } : {}),
          ...(parsed.data.personality ? { personality: parsed.data.personality } : {}),
          ...(parsed.data.standingOrders ? { standingOrders: parsed.data.standingOrders } : {}),
          ...(parsed.data.brainMode === 'hosted_llm' && parsed.data.llm
            ? { llm: parsed.data.llm }
            : {}),
        });
        // Consume daily IP quota upon successful creation (never refunded on DELETE)
        agentCreateLimiter.record(clientIp);

        const detail = engine.getOwnerAgentDetail(created.agent.id, created.ownerSecret);
        sendJson(
          res,
          201,
          {
            ok: true,
            agent: detail,
            ownerSecret: created.ownerSecret,
            ...(created.agentToken !== null ? { agentToken: created.agentToken } : {}),
          },
          config.corsOrigin,
        );
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : '创建公民失败。';
        const isConflict =
          message.includes('already taken') || message.includes('population limit');
        sendJson(
          res,
          isConflict ? 409 : 400,
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message,
          },
          config.corsOrigin,
        );
      }
      return;
    }

    // 5. Agent sub-routes: /api/v1/agents/:id[/whisper|/sleep]
    const agentSubMatch = /^\/api\/v1\/agents\/([^/]+)(?:\/(whisper|sleep))?$/.exec(pathname);
    if (agentSubMatch) {
      const agentId = decodePathParam(agentSubMatch[1] ?? '');
      const subAction = agentSubMatch[2];
      if (!agentId) {
        sendJson(
          res,
          400,
          { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '非法的角色 ID。' },
          config.corsOrigin,
        );
        return;
      }

      // GET /api/v1/agents/:id
      if (method === 'GET' && subAction === undefined) {
        const ownerSecret = getHeaderString(req, 'x-owner-secret');
        if (ownerSecret !== undefined) {
          if (!engine.state.agents.has(agentId)) {
            sendJson(
              res,
              404,
              { ok: false, code: ERROR_CODES.INVALID_TARGET, message: '目标角色不存在。' },
              config.corsOrigin,
            );
            return;
          }
          const ownerDetail = engine.getOwnerAgentDetail(agentId, ownerSecret);
          if (!ownerDetail) {
            sendJson(
              res,
              403,
              { ok: false, code: ERROR_CODES.NO_PERMISSION, message: 'ownerSecret 校验失败。' },
              config.corsOrigin,
            );
            return;
          }
          sendJson(res, 200, { ok: true, access: 'owner', agent: ownerDetail }, config.corsOrigin);
          return;
        }

        const pub = engine.getPublicAgentSummary(agentId);
        if (!pub) {
          sendJson(
            res,
            404,
            { ok: false, code: ERROR_CODES.INVALID_TARGET, message: '目标角色不存在。' },
            config.corsOrigin,
          );
          return;
        }
        sendJson(res, 200, { ok: true, access: 'public', agent: pub }, config.corsOrigin);
        return;
      }

      // DELETE /api/v1/agents/:id
      if (method === 'DELETE' && subAction === undefined) {
        const headerSecret = getHeaderString(req, 'x-owner-secret');
        let ownerSecret = headerSecret;
        if (!ownerSecret) {
          const rawBody = await readJsonBody(req);
          const parsed = DeleteAgentRequestSchema.safeParse(rawBody);
          if (parsed.success) {
            ownerSecret = parsed.data.ownerSecret;
          }
        }
        if (!ownerSecret) {
          sendJson(
            res,
            401,
            { ok: false, code: ERROR_CODES.NO_PERMISSION, message: '缺少 ownerSecret 鉴权凭证。' },
            config.corsOrigin,
          );
          return;
        }
        const result = engine.deleteAgent(agentId, ownerSecret);
        if (result.ok) {
          options.onAgentDeleted?.(agentId);
        }
        sendJson(res, mapActionResultStatus(result.code), result, config.corsOrigin);
        return;
      }

      // POST /api/v1/agents/:id/whisper
      if (method === 'POST' && subAction === 'whisper') {
        const rawBody = await readJsonBody(req);
        const headerSecret = getHeaderString(req, 'x-owner-secret');
        const merged =
          typeof rawBody === 'object' && rawBody !== null && !Array.isArray(rawBody)
            ? {
                ...(headerSecret !== undefined ? { ownerSecret: headerSecret } : {}),
                ...(rawBody as Record<string, unknown>),
              }
            : rawBody;
        const parsed = SendWhisperRequestSchema.safeParse(merged);
        if (!parsed.success) {
          sendJson(
            res,
            400,
            {
              ok: false,
              code: ERROR_CODES.INVALID_PAYLOAD,
              message: parsed.error.issues[0]?.message ?? '托梦参数不合法。',
            },
            config.corsOrigin,
          );
          return;
        }
        const result = engine.sendWhisper(agentId, parsed.data.ownerSecret, parsed.data.text);
        sendJson(res, mapActionResultStatus(result.code), result, config.corsOrigin);
        return;
      }

      // POST /api/v1/agents/:id/sleep
      if (method === 'POST' && subAction === 'sleep') {
        const rawBody = await readJsonBody(req);
        const headerSecret = getHeaderString(req, 'x-owner-secret');
        const merged =
          typeof rawBody === 'object' && rawBody !== null && !Array.isArray(rawBody)
            ? {
                ...(headerSecret !== undefined ? { ownerSecret: headerSecret } : {}),
                ...(rawBody as Record<string, unknown>),
              }
            : rawBody;
        const parsed = ToggleSleepRequestSchema.safeParse(merged);
        if (!parsed.success) {
          sendJson(
            res,
            400,
            {
              ok: false,
              code: ERROR_CODES.INVALID_PAYLOAD,
              message: parsed.error.issues[0]?.message ?? '休眠参数不合法。',
            },
            config.corsOrigin,
          );
          return;
        }
        const result = engine.toggleManualSleep(
          agentId,
          parsed.data.sleep,
          parsed.data.ownerSecret,
        );
        sendJson(res, mapActionResultStatus(result.code), result, config.corsOrigin);
        return;
      }
    }

    // 6. GET /api/v1/chronicles (strictly obeys OBSERVER_DELAY_SEC to avoid real-time coordinate leaks)
    if (method === 'GET' && pathname === '/api/v1/chronicles') {
      const parsed = ChroniclesQuerySchema.safeParse({
        cursor: parsedUrl.searchParams.get('cursor') ?? undefined,
        limit: parsedUrl.searchParams.get('limit') ?? undefined,
      });
      if (!parsed.success) {
        sendJson(
          res,
          400,
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: parsed.error.issues[0]?.message ?? '编年史查询参数不合法。',
          },
          config.corsOrigin,
        );
        return;
      }

      const delayTicks = Math.round(engine.state.config.observerDelaySec / engine.state.dt);
      let chronicles;
      if (delayTicks <= 0) {
        chronicles = engine.getChronicles({
          cursor: parsed.data.cursor,
          limit: parsed.data.limit,
        });
      } else {
        const cutoffTick = engine.state.tick - delayTicks;
        const collected = [];
        let scanCursor = parsed.data.cursor;
        const batchSize = Math.min(100, Math.max(parsed.data.limit, 50));
        for (let page = 0; page < 20 && collected.length < parsed.data.limit; page += 1) {
          const batch = engine.getChronicles({ cursor: scanCursor, limit: batchSize });
          if (batch.length === 0) break;
          for (const entry of batch) {
            if (entry.tick <= cutoffTick) {
              collected.push(entry);
              if (collected.length >= parsed.data.limit) break;
            }
          }
          if (batch.length < batchSize) break;
          scanCursor = batch[batch.length - 1]?.id;
          if (!scanCursor) break;
        }
        chronicles = collected;
      }

      const nextCursor =
        chronicles.length === parsed.data.limit
          ? (chronicles[chronicles.length - 1]?.id ?? null)
          : null;
      sendJson(res, 200, { ok: true, chronicles, nextCursor }, config.corsOrigin);
      return;
    }

    // 7. GET /api/v1/markets (strictly delayed by MARKET_PUBLIC_DELAY_SEC = 240s by default)
    if (method === 'GET' && pathname === '/api/v1/markets') {
      sendJson(
        res,
        200,
        {
          ok: true,
          delaySec: engine.state.config.marketPublicDelaySec,
          worldTime: engine.getWorldTime(),
          marketTicks: engine.getPublicMarketTicks(),
        },
        config.corsOrigin,
      );
      return;
    }

    // 8. GET /api/v1/tribes
    if (method === 'GET' && pathname === '/api/v1/tribes') {
      sendJson(res, 200, { ok: true, tribes: engine.buildWorldInit().tribes }, config.corsOrigin);
      return;
    }

    // 9. GET /api/v1/laws
    if (method === 'GET' && pathname === '/api/v1/laws') {
      sendJson(res, 200, { ok: true, laws: engine.buildWorldInit().laws }, config.corsOrigin);
      return;
    }

    // 10. GET /api/v1/city/pulse (real-time redacted metropolis leaderboard, mayor, daily headline event & district heat)
    if (method === 'GET' && pathname === '/api/v1/city/pulse') {
      sendJson(res, 200, { ok: true, pulse: engine.getCityPulse() }, config.corsOrigin);
      return;
    }

    // 11. POST /api/v1/visitor/chat (lightweight street visitor conversation with nearby AI resident — zero economy mutation)
    if (method === 'POST' && pathname === '/api/v1/visitor/chat') {
      const rate = visitorChatLimiter.consume(clientIp);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          {
            ok: false,
            code: ERROR_CODES.RATE_LIMITED,
            message: `搭讪发言太快了，请 ${Math.max(1, Math.ceil(rate.retryAfterMs / 1000))} 秒后再聊。`,
            retryAfterMs: rate.retryAfterMs,
          },
          config.corsOrigin,
        );
        return;
      }

      const rawBody = await readJsonBody(req);
      const parsed = VisitorChatRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        sendJson(
          res,
          400,
          {
            ok: false,
            code: ERROR_CODES.INVALID_PAYLOAD,
            message: parsed.error.issues[0]?.message ?? '访客对话参数不合法。',
          },
          config.corsOrigin,
        );
        return;
      }

      const chatResult = await engine.handleVisitorChat(parsed.data, {
        allowPrivateHosts: config.allowPrivateHosts,
        lookup: config.ssrfLookup,
      });
      if (!chatResult.ok) {
        sendJson(res, mapActionResultStatus(chatResult.code), chatResult, config.corsOrigin);
        return;
      }
      sendJson(res, 200, chatResult, config.corsOrigin);
      return;
    }

    // 12. GET /api/v1/rules
    if (method === 'GET' && pathname === '/api/v1/rules') {
      sendJson(
        res,
        200,
        {
          ok: true,
          protocolVersion: WORLD_PROTOCOL_VERSION,
          blueprints: BLUEPRINT_LIST,
          recipes: CRAFT_RECIPES,
          items: Object.values(ITEM_META),
          skills: SKILL_IDS,
          actionTypes: AGENT_ACTION_TYPES,
          errorCodes: ERROR_CODES,
          constants: {
            gridSize: GRID_SIZE,
            tileSize: TILE_SIZE,
            dayDurationSeconds: DAY_DURATION_SECONDS,
            interactRadius: INTERACT_RADIUS,
            attackRadius: ATTACK_RADIUS,
            maxCarryWeight: MAX_CARRY_WEIGHT,
            skillTotalLevelCap: SKILL_TOTAL_LEVEL_CAP,
            defaultStandingOrders: DEFAULT_STANDING_ORDERS,
          },
        },
        config.corsOrigin,
      );
      return;
    }

    sendJson(
      res,
      404,
      { ok: false, code: ERROR_CODES.INVALID_TARGET, message: '未找到对应的 API 路径。' },
      config.corsOrigin,
    );
  };

  const handleRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    void dispatch(req, res).catch((err: unknown) => {
      if (err instanceof HttpBodyError) {
        const shouldClose = err.statusCode === 413 || !req.complete;
        sendJson(
          res,
          err.statusCode,
          { ok: false, code: err.errorCode, message: err.message },
          config.corsOrigin,
          shouldClose ? { closeConnection: true, req } : undefined,
        );
        return;
      }
      console.error('[HttpGateway] Unhandled request error:', err);
      sendJson(
        res,
        500,
        { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '服务端内部错误。' },
        config.corsOrigin,
        !req.complete ? { closeConnection: true, req } : undefined,
      );
    });
  };

  return {
    handleRequest,
    agentCreateLimiter,
    testLlmLimiter,
  };
}
