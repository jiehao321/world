import { EventEmitter } from 'node:events';
import {
  AgentActionSchema,
  ERROR_CODES,
  WORLD_PROTOCOL_VERSION,
  WS_CLOSE_SESSION_REPLACED,
  WS_HEARTBEAT_INTERVAL_MS,
  type ActionResult,
  type AgentAction,
  type AgentServerMessage,
  type ErrorCode,
  type PerceptionPacket,
} from '@world/shared';
import WebSocket, { type RawData } from 'ws';

export interface WorldAgentClientOptions {
  wsUrl: string;
  token: string;
  protocolVersion?: string;
  autoReconnect?: boolean;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  heartbeatIntervalMs?: number;
  actionTimeoutMs?: number;
  authTimeoutMs?: number;
  autoAckOnAct?: boolean;
}

export interface AuthOkInfo {
  agentId: string;
  continentId: string;
  protocolVersion: string;
  tickMs: number;
  serverTick: number;
}

export interface DisconnectedInfo {
  code: number;
  reason: string;
}

export interface ActionResultEvent extends ActionResult {
  requestId?: string;
}

export interface ActOptions {
  basedOnTick?: number;
  ack?: boolean;
  timeoutMs?: number;
}

export interface WorldAgentStatus {
  connected: boolean;
  authenticated: boolean;
  agentId: string | null;
  continentId: string | null;
  protocolVersion: string;
  serverTick: number;
  latestPerception: PerceptionPacket | null;
  lastActionResult: ActionResult | null;
}

interface PendingAction {
  resolve: (result: ActionResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const FATAL_CLOSE_CODES = new Set<number>([
  4000, // AGENT_DELETED
  4002, // PROTOCOL_MISMATCH
  4003, // NO_PERMISSION
  WS_CLOSE_SESSION_REPLACED, // 4009 SESSION_REPLACED
]);
const MAX_ACKED_WHISPER_CACHE = 500;

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

export interface WorldAgentClientEvents {
  connected: (info: AuthOkInfo) => void;
  perception: (packet: PerceptionPacket) => void;
  action_result: (result: ActionResultEvent) => void;
  disconnected: (info: DisconnectedInfo) => void;
  error: (error: Error) => void;
}

/**
 * Official TypeScript WebSocket SDK for external World AI Agents (PROTOCOL.md §1).
 * Handles versioned `auth` handshake, automatic heartbeats, exponential-backoff reconnects,
 * `basedOnTick` & event/whisper `ack` bookkeeping, and `requestId`-correlated `act()` promises.
 */
export class WorldAgentClient {
  private readonly wsUrl: string;
  private readonly token: string;
  private readonly protocolVersion: string;
  private readonly autoReconnect: boolean;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly actionTimeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly autoAckOnAct: boolean;

  private readonly emitter = new EventEmitter();
  private readonly pendingActions = new Map<string, PendingAction>();
  private readonly ackedWhisperIds = new Set<string>();

  private ws: WebSocket | null = null;
  private connectPromise: Promise<AuthOkInfo> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manuallyClosed = false;

  private authenticated = false;
  private agentId: string | null = null;
  private continentId: string | null = null;
  private tickMs = 100;
  private serverTick = 0;
  private latestPerception: PerceptionPacket | null = null;
  private lastActionResult: ActionResult | null = null;
  private lastAckedEventSeq = 0;
  private requestSeq = 0;

  constructor(options: WorldAgentClientOptions) {
    this.wsUrl = options.wsUrl;
    this.token = options.token;
    this.protocolVersion = options.protocolVersion ?? WORLD_PROTOCOL_VERSION;
    this.autoReconnect = options.autoReconnect ?? true;
    this.reconnectBaseMs = Math.max(100, Math.floor(options.reconnectBaseMs ?? 1000));
    this.reconnectMaxMs = Math.max(
      this.reconnectBaseMs,
      Math.floor(options.reconnectMaxMs ?? 30_000),
    );
    this.heartbeatIntervalMs = Math.max(
      500,
      Math.floor(options.heartbeatIntervalMs ?? WS_HEARTBEAT_INTERVAL_MS),
    );
    this.actionTimeoutMs = Math.max(500, Math.floor(options.actionTimeoutMs ?? 15_000));
    this.authTimeoutMs = Math.max(500, Math.floor(options.authTimeoutMs ?? 8000));
    this.autoAckOnAct = options.autoAckOnAct ?? true;
  }

  on<K extends keyof WorldAgentClientEvents>(event: K, listener: WorldAgentClientEvents[K]): this {
    this.emitter.on(event, listener);
    return this;
  }

  once<K extends keyof WorldAgentClientEvents>(
    event: K,
    listener: WorldAgentClientEvents[K],
  ): this {
    this.emitter.once(event, listener);
    return this;
  }

  off<K extends keyof WorldAgentClientEvents>(event: K, listener: WorldAgentClientEvents[K]): this {
    this.emitter.off(event, listener);
    return this;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN && this.authenticated;
  }

  getLatestPerception(): PerceptionPacket | null {
    return this.latestPerception;
  }

  getStatus(): WorldAgentStatus {
    return {
      connected: this.ws !== null && this.ws.readyState === WebSocket.OPEN,
      authenticated: this.authenticated,
      agentId: this.agentId,
      continentId: this.continentId,
      protocolVersion: this.protocolVersion,
      serverTick: this.serverTick,
      latestPerception: this.latestPerception,
      lastActionResult: this.lastActionResult,
    };
  }

  /** Connects to `/ws/agent` and completes the `auth` handshake (reuses in-flight connect). */
  async connect(): Promise<AuthOkInfo> {
    this.manuallyClosed = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated && this.agentId) {
      return {
        agentId: this.agentId,
        continentId: this.continentId ?? '',
        protocolVersion: this.protocolVersion,
        tickMs: this.tickMs,
        serverTick: this.serverTick,
      };
    }

    if (this.connectPromise !== null) {
      return this.connectPromise;
    }

    const pending = this.openSocketAndAuth().finally(() => {
      if (this.connectPromise === pending) {
        this.connectPromise = null;
      }
    });
    this.connectPromise = pending;
    return pending;
  }

  private recordAckedWhispers(ids: readonly string[]): void {
    for (const wid of ids) {
      this.ackedWhisperIds.add(wid);
    }
    while (this.ackedWhisperIds.size > MAX_ACKED_WHISPER_CACHE) {
      const oldest = this.ackedWhisperIds.values().next().value;
      if (oldest === undefined) break;
      this.ackedWhisperIds.delete(oldest);
    }
  }

  private openSocketAndAuth(): Promise<AuthOkInfo> {
    return new Promise<AuthOkInfo>((resolve, reject) => {
      let settled = false;

      // Cleanly detach any superseded socket before creating a new one
      const previousWs = this.ws;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      this.authenticated = false;
      if (
        previousWs &&
        previousWs !== ws &&
        (previousWs.readyState === WebSocket.OPEN || previousWs.readyState === WebSocket.CONNECTING)
      ) {
        previousWs.close(1000, 'CLIENT_RECONNECT');
      }

      const authTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close(4001, 'CLIENT_AUTH_TIMEOUT');
        reject(new Error(`WorldAgentClient auth timed out after ${this.authTimeoutMs}ms.`));
      }, this.authTimeoutMs);
      authTimer.unref();

      const finishReject = (err: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(authTimer);
        reject(err);
      };

      const finishResolve = (info: AuthOkInfo): void => {
        if (settled) return;
        settled = true;
        clearTimeout(authTimer);
        resolve(info);
      };

      ws.on('open', () => {
        if (this.ws !== ws) return;
        ws.send(
          JSON.stringify({
            type: 'auth',
            token: this.token,
            protocolVersion: this.protocolVersion,
          }),
        );
      });

      ws.on('message', (raw) => {
        // Strictly ignore messages from obsolete sockets
        if (this.ws !== ws) return;

        let parsed: AgentServerMessage;
        try {
          parsed = JSON.parse(rawDataToString(raw)) as AgentServerMessage;
        } catch {
          return;
        }

        if (parsed.type === 'auth_ok') {
          const serverReset =
            (this.continentId !== null && parsed.continentId !== this.continentId) ||
            parsed.serverTick < this.serverTick;
          if (serverReset) {
            this.lastAckedEventSeq = 0;
            this.ackedWhisperIds.clear();
            this.latestPerception = null;
          }

          this.authenticated = true;
          this.agentId = parsed.agentId;
          this.continentId = parsed.continentId;
          this.tickMs = parsed.tickMs;
          this.serverTick = parsed.serverTick;
          this.reconnectAttempts = 0;
          this.startHeartbeat();

          const info: AuthOkInfo = {
            agentId: parsed.agentId,
            continentId: parsed.continentId,
            protocolVersion: parsed.protocolVersion,
            tickMs: parsed.tickMs,
            serverTick: parsed.serverTick,
          };
          this.emitter.emit('connected', info);
          finishResolve(info);
          return;
        }

        if (parsed.type === 'auth_error') {
          const err = new Error(`Auth failed (${parsed.code}): ${parsed.message}`);
          this.emitErrorIfObserved(err);
          finishReject(err);
          return;
        }

        if (parsed.type === 'perception') {
          this.serverTick = parsed.tick;
          this.latestPerception = parsed;
          this.emitter.emit('perception', parsed);
          return;
        }

        if (parsed.type === 'action_result') {
          this.serverTick = parsed.serverTick;
          const result: ActionResult = {
            ok: parsed.ok,
            code: parsed.code,
            message: parsed.message,
            serverTick: parsed.serverTick,
          };
          this.lastActionResult = result;
          this.emitter.emit('action_result', {
            ...result,
            ...(parsed.requestId !== undefined ? { requestId: parsed.requestId } : {}),
          });

          if (parsed.requestId !== undefined) {
            const pending = this.pendingActions.get(parsed.requestId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingActions.delete(parsed.requestId);
              pending.resolve(result);
            }
          }
          return;
        }

        if (parsed.type === 'pong') {
          this.serverTick = parsed.serverTick;
        }
      });

      ws.on('close', (code, reasonBuf) => {
        const reason = reasonBuf.toString('utf8');
        const isCurrent = this.ws === ws;

        if (!settled) {
          finishReject(new Error(`WebSocket closed during auth (code=${code}, reason=${reason}).`));
        }

        // Obsolete socket close MUST NEVER stop the current socket's heartbeat, reject active actions, or reconnect!
        if (!isCurrent) {
          return;
        }

        this.stopHeartbeat();
        this.authenticated = false;
        this.ws = null;

        this.rejectAllPending(
          new Error(`WebSocket closed before action completed (code=${code}, reason=${reason}).`),
        );

        this.emitter.emit('disconnected', { code, reason });

        if (!this.manuallyClosed && this.autoReconnect && !FATAL_CLOSE_CODES.has(code)) {
          this.scheduleReconnect();
        }
      });

      ws.on('error', (err) => {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        if (!settled) {
          finishReject(errorObj);
        }
        if (this.ws !== ws) return;
        this.emitErrorIfObserved(errorObj);
      });
    });
  }

  private emitErrorIfObserved(err: Error): void {
    if (this.emitter.listenerCount('error') > 0) {
      this.emitter.emit('error', err);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // Close handler manages reconnect
        }
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer !== null) return;
    const exp = Math.min(6, this.reconnectAttempts);
    this.reconnectAttempts += 1;
    const baseDelay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** exp);
    const jitter = Math.floor(Math.random() * Math.min(500, baseDelay * 0.25));
    const delayMs = baseDelay + jitter;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manuallyClosed) return;
      void this.connect().catch((err: unknown) => {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        this.emitErrorIfObserved(errorObj);
      });
    }, delayMs);
    this.reconnectTimer.unref();
  }

  private rejectAllPending(err: Error): void {
    for (const [reqId, pending] of this.pendingActions.entries()) {
      clearTimeout(pending.timer);
      this.pendingActions.delete(reqId);
      pending.reject(err);
    }
  }

  /** Waits for the latest perception packet (or the next fresh frame when `fresh === true`). */
  async waitForPerception(
    options: { timeoutMs?: number; fresh?: boolean } = {},
  ): Promise<PerceptionPacket> {
    if (!options.fresh && this.latestPerception !== null) {
      return this.latestPerception;
    }
    const timeoutMs = Math.max(100, Math.floor(options.timeoutMs ?? 5000));
    return new Promise<PerceptionPacket>((resolve, reject) => {
      const onPerception = (packet: PerceptionPacket): void => {
        clearTimeout(timer);
        resolve(packet);
      };
      const timer = setTimeout(() => {
        this.off('perception', onPerception);
        reject(new Error(`Timed out waiting for perception packet after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref();
      this.once('perception', onPerception);
    });
  }

  /** Submits an authoritative `AgentAction` and resolves with its correlated `ActionResult`. */
  async act(
    action: AgentAction,
    thought?: string,
    options: ActOptions = {},
  ): Promise<ActionResult> {
    const validated = AgentActionSchema.safeParse(action);
    if (!validated.success) {
      const msg = validated.error.issues[0]?.message ?? 'Invalid AgentAction payload.';
      const localResult: ActionResult = {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD as ErrorCode,
        message: msg,
        serverTick: this.serverTick,
      };
      this.lastActionResult = localResult;
      return localResult;
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) {
      throw new Error('WorldAgentClient is not connected and authenticated.');
    }

    const requestId = `req_${++this.requestSeq}`;
    const basedOnTick = options.basedOnTick ?? this.latestPerception?.tick;
    const shouldAck = options.ack ?? this.autoAckOnAct;

    let ackEventSeq: number | undefined;
    let ackWhisperIds: string[] | undefined;

    if (shouldAck && this.latestPerception) {
      if (this.latestPerception.eventSeq > this.lastAckedEventSeq) {
        ackEventSeq = this.latestPerception.eventSeq;
      }
      const unackedWhispers = this.latestPerception.whispers
        .map((w) => w.id)
        .filter((id) => !this.ackedWhisperIds.has(id));
      if (unackedWhispers.length > 0) {
        ackWhisperIds = unackedWhispers;
      }
    }

    const timeoutMs = Math.max(200, Math.floor(options.timeoutMs ?? this.actionTimeoutMs));

    return new Promise<ActionResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingActions.delete(requestId);
        reject(
          new Error(`Action ${validated.data.type} (${requestId}) timed out after ${timeoutMs}ms.`),
        );
      }, timeoutMs);
      timer.unref();

      this.pendingActions.set(requestId, {
        resolve: (res) => {
          // Do not mark events/whispers acked if server rejected early due to RATE_LIMITED
          if (res.code !== ERROR_CODES.RATE_LIMITED) {
            if (ackEventSeq !== undefined) {
              this.lastAckedEventSeq = Math.max(this.lastAckedEventSeq, ackEventSeq);
            }
            if (ackWhisperIds) {
              this.recordAckedWhispers(ackWhisperIds);
            }
          }
          resolve(res);
        },
        reject,
        timer,
      });

      const payload = {
        type: 'action',
        requestId,
        ...(basedOnTick !== undefined ? { basedOnTick } : {}),
        ...(ackEventSeq !== undefined ? { ackEventSeq } : {}),
        ...(ackWhisperIds !== undefined ? { ackWhisperIds } : {}),
        ...(thought !== undefined && thought.trim().length > 0 ? { thought: thought.trim() } : {}),
        action: validated.data,
      };

      try {
        this.ws!.send(JSON.stringify(payload));
      } catch (err: unknown) {
        clearTimeout(timer);
        this.pendingActions.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /** Explicitly acknowledges received perception events and/or owner whispers. */
  ack(eventSeq?: number, whisperIds?: readonly string[]): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) {
      return false;
    }
    const seq = eventSeq ?? this.latestPerception?.eventSeq;
    const whispers =
      whisperIds !== undefined
        ? [...whisperIds]
        : (this.latestPerception?.whispers
            .map((w) => w.id)
            .filter((id) => !this.ackedWhisperIds.has(id)) ?? []);

    if (seq === undefined && whispers.length === 0) {
      return false;
    }

    this.ws.send(
      JSON.stringify({
        type: 'ack',
        ...(seq !== undefined ? { eventSeq: seq } : {}),
        ...(whispers.length > 0 ? { whisperIds: whispers } : {}),
      }),
    );

    if (seq !== undefined) {
      this.lastAckedEventSeq = Math.max(this.lastAckedEventSeq, seq);
    }
    this.recordAckedWhispers(whispers);
    return true;
  }

  /** Cleanly closes the WebSocket connection and disables auto-reconnect. */
  async close(): Promise<void> {
    this.manuallyClosed = true;
    this.connectPromise = null;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.rejectAllPending(new Error('WorldAgentClient closed.'));

    const ws = this.ws;
    this.ws = null;
    this.authenticated = false;
    if (!ws) return;

    if (ws.readyState === WebSocket.CLOSED) {
      return;
    }

    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(fallbackTimer);
        resolve();
      };
      const fallbackTimer = setTimeout(done, 1500);
      fallbackTimer.unref();
      ws.once('close', done);
      ws.close(1000, 'CLIENT_CLOSE');
    });
  }
}
