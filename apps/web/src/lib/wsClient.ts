import {
  WS_HEARTBEAT_INTERVAL_MS,
  type ObserverClientMessage,
  type ObserverServerMessage,
  type OwnerAgentDetail,
  type WorldInitPayload,
  type WorldTickPayload,
} from '@world/shared';
import {
  applyOwnerDetail,
  applyWorldInit,
  applyWorldTick,
  createInitialWorldState,
  type WorldState,
} from '../store/worldStore.js';

export type WsConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

export interface ObserverWsCallbacks {
  /** Called immediately at full WS cadence (~5 Hz) for the Three.js 3D engine. */
  onEngineInit?: (payload: WorldInitPayload, state: WorldState) => void;
  /** Called immediately at full WS cadence (~5 Hz) for the Three.js 3D engine. */
  onEngineTick?: (payload: WorldTickPayload, state: WorldState) => void;
  /** Called throttled at <= 4 Hz (250ms) for React HUD state updates. */
  onHudState?: (state: WorldState) => void;
  onStatusChange?: (status: WsConnectionStatus) => void;
  onOwnerError?: (code: string, message: string) => void;
}

const HUD_THROTTLE_MS = 250; // Strict <= 4 Hz ceiling for React UI updates (CODING_STANDARDS.md §2)
const INITIAL_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 15000;

function resolveObserverWsUrl(customUrl?: string): string {
  if (customUrl) return customUrl;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/observer`;
}

function isObserverMessage(value: unknown): value is ObserverServerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type: unknown }).type === 'string'
  );
}

/**
 * Auto-reconnecting `/ws/observer` client with dual-speed fanout:
 * - Full-rate delta frames directly feed `WorldScene` interpolation without React overhead.
 * - Throttled (`<= 4 Hz`) snapshots feed React HUD components.
 */
export class ObserverWsClient {
  private readonly url: string;
  private readonly callbacks: ObserverWsCallbacks;
  private readonly ownerSubscriptions = new Map<string, string>();

  private ws: WebSocket | null = null;
  private state: WorldState = createInitialWorldState();
  private status: WsConnectionStatus = 'disconnected';
  private disposed = false;
  private reconnectDelayMs = INITIAL_RECONNECT_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private hudFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastHudNotifyAt = 0;
  private hudDirty = false;

  constructor(callbacks: ObserverWsCallbacks, customUrl?: string) {
    this.callbacks = callbacks;
    this.url = resolveObserverWsUrl(customUrl);
  }

  getState(): WorldState {
    return this.state;
  }

  getStatus(): WsConnectionStatus {
    return this.status;
  }

  start(): void {
    if (this.disposed) return;
    this.connect('connecting');
  }

  subscribeOwner(agentId: string, ownerSecret: string): void {
    if (!agentId || !ownerSecret) return;
    this.ownerSubscriptions.set(agentId, ownerSecret);
    this.send({ type: 'subscribe_owner', agentId, ownerSecret });
  }

  unsubscribeOwner(agentId?: string): void {
    if (agentId) {
      this.ownerSubscriptions.delete(agentId);
      this.send({ type: 'unsubscribe_owner', agentId });
    } else {
      this.ownerSubscriptions.clear();
      this.send({ type: 'unsubscribe_owner' });
    }
  }

  /**
   * Hydrates the unified client state from an initial snapshot (e.g. REST `/api/v1/world/overview`
   * fallback before `/ws/observer` delivers `world_init`), keeping `this.state`, 3D scene, and HUD
   * strictly synchronized so later `ingestOwnerDetail` calls never overwrite the map with empty state.
   */
  ingestWorldInit(payload: WorldInitPayload): void {
    if (this.disposed) return;
    this.state = applyWorldInit(this.state, payload);
    this.callbacks.onEngineInit?.(payload, this.state);
    this.notifyHud(true);
  }

  /** Allows REST owner polls to hydrate the unified store immediately. */
  ingestOwnerDetail(detail: OwnerAgentDetail, ownerTick?: number): void {
    this.state = applyOwnerDetail(this.state, detail, ownerTick);
    this.notifyHud(true);
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close(1000, 'CLIENT_UNMOUNT');
      } catch (err: unknown) {
        console.warn('[ObserverWsClient] Error closing websocket:', err);
      }
      this.ws = null;
    }
    this.setStatus('disconnected');
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      globalThis.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.hudFlushTimer !== null) {
      globalThis.clearTimeout(this.hudFlushTimer);
      this.hudFlushTimer = null;
    }
  }

  private connect(nextStatus: WsConnectionStatus): void {
    if (this.disposed) return;
    this.clearTimers();
    this.setStatus(nextStatus);

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (err: unknown) {
      console.warn('[ObserverWsClient] Failed to construct WebSocket:', err);
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) return;
      this.reconnectDelayMs = INITIAL_RECONNECT_MS;
      this.setStatus('connected');

      for (const [agentId, ownerSecret] of this.ownerSubscriptions.entries()) {
        this.send({ type: 'subscribe_owner', agentId, ownerSecret });
      }

      this.heartbeatTimer = globalThis.setInterval(() => {
        this.send({ type: 'ping', ts: Date.now() });
      }, WS_HEARTBEAT_INTERVAL_MS);
    };

    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (this.disposed || this.ws !== socket) return;
      if (typeof event.data !== 'string') return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch (err: unknown) {
        console.warn('[ObserverWsClient] Invalid JSON frame:', err);
        return;
      }
      if (!isObserverMessage(parsed)) return;

      if (parsed.type === 'world_init') {
        this.state = applyWorldInit(this.state, parsed);
        this.callbacks.onEngineInit?.(parsed, this.state);
        this.notifyHud(true);
        return;
      }

      if (parsed.type === 'world_tick') {
        this.state = applyWorldTick(this.state, parsed);
        this.callbacks.onEngineTick?.(parsed, this.state);
        this.notifyHud(false);
        return;
      }

      if (parsed.type === 'owner_update') {
        this.state = applyOwnerDetail(this.state, parsed.agent, parsed.tick);
        this.notifyHud(false);
        return;
      }

      if (parsed.type === 'owner_error') {
        this.callbacks.onOwnerError?.(parsed.code, parsed.message);
      }
    };

    socket.onerror = () => {
      // Browser fires onclose immediately after onerror; let onclose trigger reconnect.
    };

    socket.onclose = () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.heartbeatTimer !== null) {
        globalThis.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (!this.disposed) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.setStatus('reconnecting');
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(MAX_RECONNECT_MS, Math.round(this.reconnectDelayMs * 1.7));
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect('reconnecting');
    }, delay);
  }

  private send(msg: ObserverClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch (err: unknown) {
      console.warn('[ObserverWsClient] Failed to send WS frame:', err);
    }
  }

  private notifyHud(immediate: boolean): void {
    const now = performance.now();
    const elapsed = now - this.lastHudNotifyAt;
    if (immediate || elapsed >= HUD_THROTTLE_MS) {
      this.hudDirty = false;
      this.lastHudNotifyAt = now;
      if (this.hudFlushTimer !== null) {
        globalThis.clearTimeout(this.hudFlushTimer);
        this.hudFlushTimer = null;
      }
      this.callbacks.onHudState?.(this.state);
      return;
    }

    this.hudDirty = true;
    if (this.hudFlushTimer === null) {
      const waitMs = Math.max(16, HUD_THROTTLE_MS - elapsed);
      this.hudFlushTimer = globalThis.setTimeout(() => {
        this.hudFlushTimer = null;
        if (this.hudDirty && !this.disposed) {
          this.hudDirty = false;
          this.lastHudNotifyAt = performance.now();
          this.callbacks.onHudState?.(this.state);
        }
      }, waitMs);
    }
  }
}
