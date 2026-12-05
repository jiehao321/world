import type http from 'node:http';
import type { Duplex } from 'node:stream';
import {
  AGENT_WS_BACKPRESSURE_BYTES,
  ERROR_CODES,
  EXTERNAL_ACTION_MIN_INTERVAL_MS,
  MAX_OBSERVER_CLIENTS,
  OBSERVER_WS_BACKPRESSURE_BYTES,
  WORLD_PROTOCOL_VERSION,
  WS_AUTH_TIMEOUT_MS,
  WS_CLOSE_SESSION_REPLACED,
  WS_HEARTBEAT_TIMEOUT_MS,
  WS_MAX_PAYLOAD_BYTES,
  AgentClientMessageSchema,
  ObserverClientMessageSchema,
  isCompatibleProtocolVersion,
  type AgentServerMessage,
  type ObserverServerMessage,
} from '@world/shared';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { SlidingWindowRateLimiter } from '../security/rate-limit.js';
import { type WorldEngine } from '../world/engine.js';
import { toOwnerAgentDetail } from '../world/perception.js';

export interface WsGatewayOptions {
  engine: WorldEngine;
  maxObserverClients?: number;
  maxAgentConnections?: number;
  observerBackpressureBytes?: number;
  agentBackpressureBytes?: number;
  externalActionMinIntervalMs?: number;
  authTimeoutMs?: number;
  heartbeatTimeoutMs?: number;
  now?: () => number;
}

interface ObserverClient {
  ws: WebSocket;
  ownerSubscriptions: Set<string>;
  lastInboundAtMs: number;
}

interface AgentSession {
  ws: WebSocket;
  agentId: string | null;
  authenticated: boolean;
  lastInboundAtMs: number;
  authTimer: ReturnType<typeof setTimeout> | null;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function safeSend(ws: WebSocket, serialized: string): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(serialized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Dual-channel WebSocket gateway for `/ws/observer` and `/ws/agent` (PROTOCOL.md §1 & §2).
 *
 * Key guarantees:
 * - Single `engine.buildWorldTick()` call & single JSON serialization fanned out to all observers per cadence
 * - Backpressure dropping for slow sockets (`OBSERVER_WS_BACKPRESSURE_BYTES` / `AGENT_WS_BACKPRESSURE_BYTES`)
 * - 5s auth handshake, `protocolVersion` major-version negotiation, O(1) token lookup, single session kick (`4009`)
 * - Per-agent action cooldown (`EXTERNAL_ACTION_MIN_INTERVAL_MS = 2000ms`), `requestId` correlation, heartbeat timeout (`30s`)
 */
export class WsGateway {
  private readonly engine: WorldEngine;
  private readonly maxObserverClients: number;
  private readonly maxAgentConnections: number;
  private readonly observerBackpressureBytes: number;
  private readonly agentBackpressureBytes: number;
  private readonly externalActionMinIntervalMs: number;
  private readonly authTimeoutMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly nowFn: () => number;

  private readonly observerWss: WebSocketServer;
  private readonly agentWss: WebSocketServer;
  private readonly observerClients = new Set<ObserverClient>();
  private readonly agentSessions = new Set<AgentSession>();
  private readonly activeAgentSessions = new Map<string, AgentSession>();
  private readonly actionLimiter: SlidingWindowRateLimiter | null;

  constructor(options: WsGatewayOptions) {
    this.engine = options.engine;
    this.maxObserverClients = Math.max(
      1,
      Math.floor(options.maxObserverClients ?? MAX_OBSERVER_CLIENTS),
    );
    this.maxAgentConnections = Math.max(
      1,
      Math.floor(
        options.maxAgentConnections ?? Math.max(256, this.engine.state.config.maxAgents * 4),
      ),
    );
    this.observerBackpressureBytes = Math.max(
      16 * 1024,
      Math.floor(options.observerBackpressureBytes ?? OBSERVER_WS_BACKPRESSURE_BYTES),
    );
    this.agentBackpressureBytes = Math.max(
      16 * 1024,
      Math.floor(options.agentBackpressureBytes ?? AGENT_WS_BACKPRESSURE_BYTES),
    );
    this.externalActionMinIntervalMs = Math.max(
      0,
      Math.floor(options.externalActionMinIntervalMs ?? EXTERNAL_ACTION_MIN_INTERVAL_MS),
    );
    this.authTimeoutMs = Math.max(200, Math.floor(options.authTimeoutMs ?? WS_AUTH_TIMEOUT_MS));
    this.heartbeatTimeoutMs = Math.max(
      1000,
      Math.floor(options.heartbeatTimeoutMs ?? WS_HEARTBEAT_TIMEOUT_MS),
    );
    this.nowFn = options.now ?? (() => Date.now());

    this.actionLimiter =
      this.externalActionMinIntervalMs > 0
        ? new SlidingWindowRateLimiter({
            limit: 1,
            windowMs: this.externalActionMinIntervalMs,
            now: this.nowFn,
          })
        : null;

    this.observerWss = new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_PAYLOAD_BYTES,
    });
    this.agentWss = new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_PAYLOAD_BYTES,
    });

    this.observerWss.on('connection', (ws) => this.handleObserverConnection(ws));
    this.agentWss.on('connection', (ws) => this.handleAgentConnection(ws));
  }

  attachToServer(server: http.Server): void {
    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  getObserverCount(): number {
    return this.observerClients.size;
  }

  getConnectedAgentCount(): number {
    return this.activeAgentSessions.size;
  }

  private handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname === '/ws/observer') {
      if (this.observerClients.size >= this.maxObserverClients) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.observerWss.handleUpgrade(req, socket, head, (ws) => {
        this.observerWss.emit('connection', ws, req);
      });
      return;
    }

    if (pathname === '/ws/agent') {
      if (this.agentSessions.size >= this.maxAgentConnections) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.agentWss.handleUpgrade(req, socket, head, (ws) => {
        this.agentWss.emit('connection', ws, req);
      });
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }

  // --- /ws/observer ---

  private handleObserverConnection(ws: WebSocket): void {
    const client: ObserverClient = {
      ws,
      ownerSubscriptions: new Set(),
      lastInboundAtMs: this.nowFn(),
    };
    this.observerClients.add(client);

    const initPayload = this.engine.buildWorldInit();
    safeSend(ws, JSON.stringify(initPayload));

    ws.on('message', (data) => {
      client.lastInboundAtMs = this.nowFn();
      this.handleObserverMessage(client, data);
    });

    ws.on('close', () => {
      this.observerClients.delete(client);
    });

    ws.on('error', () => {
      this.observerClients.delete(client);
    });
  }

  private handleObserverMessage(client: ObserverClient, data: RawData): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawDataToString(data));
    } catch {
      const errMsg: ObserverServerMessage = {
        type: 'owner_error',
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '无效的 JSON 消息格式。',
      };
      safeSend(client.ws, JSON.stringify(errMsg));
      return;
    }

    const parsed = ObserverClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const errMsg: ObserverServerMessage = {
        type: 'owner_error',
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: parsed.error.issues[0]?.message ?? '观察通道消息格式不合法。',
      };
      safeSend(client.ws, JSON.stringify(errMsg));
      return;
    }

    const msg = parsed.data;
    if (msg.type === 'ping') {
      const pong: ObserverServerMessage = {
        type: 'pong',
        ...(msg.ts !== undefined ? { ts: msg.ts } : {}),
        serverTick: this.engine.state.tick,
      };
      safeSend(client.ws, JSON.stringify(pong));
      return;
    }

    if (msg.type === 'unsubscribe_owner') {
      if (msg.agentId !== undefined) {
        client.ownerSubscriptions.delete(msg.agentId);
      } else {
        client.ownerSubscriptions.clear();
      }
      return;
    }

    if (msg.type === 'subscribe_owner') {
      const detail = this.engine.getOwnerAgentDetail(msg.agentId, msg.ownerSecret);
      if (!detail) {
        const errMsg: ObserverServerMessage = {
          type: 'owner_error',
          code: ERROR_CODES.NO_PERMISSION,
          message: 'ownerSecret 校验失败或目标角色不存在。',
        };
        safeSend(client.ws, JSON.stringify(errMsg));
        return;
      }
      client.ownerSubscriptions.add(msg.agentId);
      const update: ObserverServerMessage = {
        type: 'owner_update',
        tick: this.engine.state.tick,
        agent: detail,
      };
      safeSend(client.ws, JSON.stringify(update));
    }
  }

  /**
   * Calls `engine.buildWorldTick()` EXACTLY ONCE per broadcast cadence, serializes it ONCE,
   * and fans out to all connected observer sockets respecting backpressure limits (#30 P2).
   */
  broadcastObserverTick(): void {
    if (this.observerClients.size === 0) {
      return;
    }

    const tickPayload = this.engine.buildWorldTick();
    const serializedTick = JSON.stringify(tickPayload);

    for (const client of this.observerClients) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (client.ws.bufferedAmount > this.observerBackpressureBytes) {
        continue;
      }
      safeSend(client.ws, serializedTick);

      if (
        client.ownerSubscriptions.size > 0 &&
        client.ws.bufferedAmount <= this.observerBackpressureBytes
      ) {
        for (const agentId of Array.from(client.ownerSubscriptions)) {
          const agent = this.engine.state.agents.get(agentId);
          if (!agent) {
            client.ownerSubscriptions.delete(agentId);
            continue;
          }
          const ownerMsg: ObserverServerMessage = {
            type: 'owner_update',
            tick: this.engine.state.tick,
            agent: toOwnerAgentDetail(this.engine.state, agent),
          };
          safeSend(client.ws, JSON.stringify(ownerMsg));
        }
      }
    }
  }

  // --- /ws/agent ---

  private handleAgentConnection(ws: WebSocket): void {
    const session: AgentSession = {
      ws,
      agentId: null,
      authenticated: false,
      lastInboundAtMs: this.nowFn(),
      authTimer: null,
    };
    this.agentSessions.add(session);

    session.authTimer = setTimeout(() => {
      if (!session.authenticated) {
        this.sendAgentMessage(ws, {
          type: 'auth_error',
          code: ERROR_CODES.NO_PERMISSION,
          message: '鉴权超时：请在建立连接后 5 秒内完成 auth 握手。',
        });
        ws.close(4001, 'AUTH_TIMEOUT');
      }
    }, this.authTimeoutMs);
    session.authTimer.unref();

    ws.on('message', (data) => {
      session.lastInboundAtMs = this.nowFn();
      this.handleAgentMessage(session, data);
    });

    ws.on('close', () => {
      this.cleanupAgentSession(session);
    });

    ws.on('error', () => {
      this.cleanupAgentSession(session);
    });
  }

  private sendAgentMessage(ws: WebSocket, payload: AgentServerMessage): void {
    safeSend(ws, JSON.stringify(payload));
  }

  private cleanupAgentSession(session: AgentSession): void {
    if (session.authTimer !== null) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    this.agentSessions.delete(session);

    // Only disconnect the agent if this socket is STILL the active session (prevents 4009 replacement race!)
    if (session.agentId !== null && this.activeAgentSessions.get(session.agentId) === session) {
      this.activeAgentSessions.delete(session.agentId);
      this.engine.setAgentConnected(session.agentId, false);
    }
  }

  private handleAgentMessage(session: AgentSession, data: RawData): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawDataToString(data));
    } catch {
      if (!session.authenticated) {
        this.sendAgentMessage(session.ws, {
          type: 'auth_error',
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '无效的 JSON 消息格式。',
        });
      } else {
        this.sendAgentMessage(session.ws, {
          type: 'action_result',
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: '无效的 JSON 消息格式。',
          serverTick: this.engine.state.tick,
        });
      }
      return;
    }

    const parsed = AgentClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const issueMsg = parsed.error.issues[0]?.message ?? '客户端消息不符合协议规范。';
      if (!session.authenticated) {
        this.sendAgentMessage(session.ws, {
          type: 'auth_error',
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: issueMsg,
        });
      } else {
        const maybeReqId =
          typeof parsedJson === 'object' &&
          parsedJson !== null &&
          'requestId' in parsedJson &&
          typeof (parsedJson as { requestId?: unknown }).requestId === 'string'
            ? (parsedJson as { requestId: string }).requestId
            : undefined;
        this.sendAgentMessage(session.ws, {
          type: 'action_result',
          ...(maybeReqId !== undefined ? { requestId: maybeReqId } : {}),
          ok: false,
          code: ERROR_CODES.INVALID_PAYLOAD,
          message: issueMsg,
          serverTick: this.engine.state.tick,
        });
      }
      return;
    }

    const msg = parsed.data;

    if (msg.type === 'ping') {
      this.sendAgentMessage(session.ws, {
        type: 'pong',
        ...(msg.ts !== undefined ? { ts: msg.ts } : {}),
        serverTick: this.engine.state.tick,
      });
      return;
    }

    if (!session.authenticated) {
      if (msg.type !== 'auth') {
        this.sendAgentMessage(session.ws, {
          type: 'auth_error',
          code: ERROR_CODES.NO_PERMISSION,
          message: '请先发送 auth 帧完成鉴权。',
        });
        return;
      }

      if (!isCompatibleProtocolVersion(msg.protocolVersion)) {
        this.sendAgentMessage(session.ws, {
          type: 'auth_error',
          code: ERROR_CODES.PROTOCOL_MISMATCH,
          message: `协议版本不兼容：服务端为 ${WORLD_PROTOCOL_VERSION}，客户端请求 ${msg.protocolVersion}。`,
        });
        session.ws.close(4002, 'PROTOCOL_MISMATCH');
        return;
      }

      const agent = this.engine.findAgentByToken(msg.token);
      if (!agent || agent.brainMode !== 'external') {
        this.sendAgentMessage(session.ws, {
          type: 'auth_error',
          code: ERROR_CODES.NO_PERMISSION,
          message: '无效或未授权的外部 Agent Token。',
        });
        session.ws.close(4003, 'NO_PERMISSION');
        return;
      }

      if (session.authTimer !== null) {
        clearTimeout(session.authTimer);
        session.authTimer = null;
      }

      // Enforce strictly one active WS session per agent token (kick prior with close code 4009)
      const previous = this.activeAgentSessions.get(agent.id);
      if (previous && previous !== session) {
        this.activeAgentSessions.delete(agent.id);
        if (
          previous.ws.readyState === WebSocket.OPEN ||
          previous.ws.readyState === WebSocket.CONNECTING
        ) {
          previous.ws.close(WS_CLOSE_SESSION_REPLACED, 'SESSION_REPLACED');
        }
      }

      session.agentId = agent.id;
      session.authenticated = true;
      this.activeAgentSessions.set(agent.id, session);
      this.engine.setAgentConnected(agent.id, true);

      this.sendAgentMessage(session.ws, {
        type: 'auth_ok',
        agentId: agent.id,
        continentId: this.engine.state.config.continentId,
        protocolVersion: WORLD_PROTOCOL_VERSION,
        tickMs: this.engine.state.config.tickMs,
        serverTick: this.engine.state.tick,
      });

      this.pushSingleAgentPerception(session);
      return;
    }

    const agentId = session.agentId;
    if (agentId === null) {
      return;
    }

    if (msg.type === 'auth') {
      this.sendAgentMessage(session.ws, {
        type: 'auth_error',
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: '当前会话已完成鉴权，请勿重复发送 auth。',
      });
      return;
    }

    if (msg.type === 'ack') {
      if (msg.eventSeq !== undefined) {
        this.engine.ackEvents(agentId, msg.eventSeq);
      }
      if (msg.whisperIds && msg.whisperIds.length > 0) {
        this.engine.ackWhispers(agentId, msg.whisperIds);
      }
      return;
    }

    if (msg.type === 'action') {
      if (this.actionLimiter) {
        const rate = this.actionLimiter.consume(agentId);
        if (!rate.allowed) {
          this.sendAgentMessage(session.ws, {
            type: 'action_result',
            ...(msg.requestId !== undefined ? { requestId: msg.requestId } : {}),
            ok: false,
            code: ERROR_CODES.RATE_LIMITED,
            message: `行动提交过快，最小间隔 ${this.externalActionMinIntervalMs}ms（剩余 ${rate.retryAfterMs}ms）。`,
            serverTick: this.engine.state.tick,
          });
          return;
        }
      }

      const result = this.engine.executeAction(agentId, msg.action, {
        basedOnTick: msg.basedOnTick,
        thought: msg.thought,
        ackEventSeq: msg.ackEventSeq,
        ackWhisperIds: msg.ackWhisperIds,
        isManual: true,
      });

      this.sendAgentMessage(session.ws, {
        type: 'action_result',
        ...(msg.requestId !== undefined ? { requestId: msg.requestId } : {}),
        ok: result.ok,
        code: result.code,
        message: result.message,
        serverTick: result.serverTick ?? this.engine.state.tick,
      });
    }
  }

  private pushSingleAgentPerception(session: AgentSession): void {
    if (!session.authenticated || session.agentId === null) return;
    if (session.ws.readyState !== WebSocket.OPEN) return;
    if (session.ws.bufferedAmount > this.agentBackpressureBytes) return;

    const agent = this.engine.state.agents.get(session.agentId);
    if (!agent) return;

    const packet = this.engine.buildPerception(agent.id);
    if (!packet) return;

    agent.urgentWakeRequested = false;
    safeSend(session.ws, JSON.stringify(packet));
  }

  /** Pushes AOI perception packets to connected external agents (optionally only urgent wakes). */
  pushAgentPerceptions(urgentOnly = false): void {
    for (const session of this.activeAgentSessions.values()) {
      if (!session.agentId) continue;
      const agent = this.engine.state.agents.get(session.agentId);
      if (!agent) continue;
      if (urgentOnly && !agent.urgentWakeRequested) continue;
      this.pushSingleAgentPerception(session);
    }
  }

  /** Closes external agent sessions that have sent no frames for > `heartbeatTimeoutMs` (30s). */
  sweepStaleAgentSessions(): void {
    const now = this.nowFn();
    for (const session of Array.from(this.agentSessions)) {
      if (now - session.lastInboundAtMs > this.heartbeatTimeoutMs) {
        if (
          session.ws.readyState === WebSocket.OPEN ||
          session.ws.readyState === WebSocket.CONNECTING
        ) {
          session.ws.close(4008, 'HEARTBEAT_TIMEOUT');
        }
      }
    }
  }

  /** Disconnects an external agent session and purges owner subscriptions upon DELETE. */
  kickAgentSession(agentId: string, code = 4000, reason = 'AGENT_DELETED'): void {
    const active = this.activeAgentSessions.get(agentId);
    if (active) {
      this.activeAgentSessions.delete(agentId);
      if (
        active.ws.readyState === WebSocket.OPEN ||
        active.ws.readyState === WebSocket.CONNECTING
      ) {
        active.ws.close(code, reason);
      }
    }
    this.actionLimiter?.clear(agentId);
    for (const obs of this.observerClients) {
      obs.ownerSubscriptions.delete(agentId);
    }
  }

  async closeAll(): Promise<void> {
    for (const session of Array.from(this.agentSessions)) {
      if (session.authTimer !== null) {
        clearTimeout(session.authTimer);
        session.authTimer = null;
      }
      session.ws.close(1001, 'SERVER_SHUTDOWN');
    }
    this.agentSessions.clear();
    this.activeAgentSessions.clear();

    for (const obs of Array.from(this.observerClients)) {
      obs.ws.close(1001, 'SERVER_SHUTDOWN');
    }
    this.observerClients.clear();

    await Promise.all([
      new Promise<void>((resolve) => this.observerWss.close(() => resolve())),
      new Promise<void>((resolve) => this.agentWss.close(() => resolve())),
    ]);
  }
}
