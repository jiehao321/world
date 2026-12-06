import {
  type ActionResult,
  type BlueprintDefinition,
  type CityPulseSnapshot,
  type CraftRecipe,
  type CreateAgentRequest,
  type ChronicleEntry,
  type ItemMetadata,
  type LawEntity,
  type OwnerAgentDetail,
  type PublicAgentSummary,
  type PublicMarketTick,
  type SkillId,
  type TestLlmRequest,
  type TribeEntity,
  type UrbanEconomySnapshot,
  type VisitorChatRequest,
  type VisitorChatResponse,
  type WorldInitPayload,
  type WorldMetrics,
  type WorldTimeState,
} from '@world/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;

  constructor(status: number, code: string, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface WorldOverviewResponse extends Omit<WorldInitPayload, 'type'> {
  ok: true;
  metrics: WorldMetrics;
}

export type AgentDetailResponse =
  | { ok: true; access: 'owner'; agent: OwnerAgentDetail }
  | { ok: true; access: 'public'; agent: PublicAgentSummary };

export interface CreateAgentResponse {
  ok: true;
  agent: OwnerAgentDetail;
  ownerSecret: string;
  agentToken?: string;
}

export interface TestLlmResponse {
  ok: boolean;
  latencyMs: number;
  code: string;
  message: string;
  retryAfterMs?: number;
}

export interface ChroniclesResponse {
  ok: true;
  chronicles: ChronicleEntry[];
  nextCursor: string | null;
}

export interface MarketsResponse {
  ok: true;
  delaySec: number;
  worldTime: WorldTimeState;
  marketTicks: PublicMarketTick[];
}

export interface TribesResponse {
  ok: true;
  tribes: TribeEntity[];
}

export interface LawsResponse {
  ok: true;
  laws: LawEntity[];
}

export interface RulesResponse {
  ok: true;
  protocolVersion: string;
  blueprints: BlueprintDefinition[];
  recipes: CraftRecipe[];
  items: ItemMetadata[];
  skills: SkillId[];
  actionTypes: string[];
  errorCodes: Record<string, string>;
  constants: Record<string, unknown>;
}

export interface CityPulseResponse {
  ok: true;
  pulse: CityPulseSnapshot;
}

export interface CityEconomyResponse {
  ok: true;
  economy: UrbanEconomySnapshot;
  cacheHit?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err: unknown) {
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      err instanceof Error ? `网络请求失败：${err.message}` : '无法连接到世界服务端。',
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new ApiError(
      response.status,
      'INVALID_RESPONSE',
      `服务端返回了非 JSON 响应 (${response.status})。`,
    );
  }

  if (!response.ok) {
    const code = isRecord(parsed) && typeof parsed.code === 'string' ? parsed.code : 'HTTP_ERROR';
    const message =
      isRecord(parsed) && typeof parsed.message === 'string'
        ? parsed.message
        : `请求失败 (${response.status})`;
    const retryAfterMs =
      isRecord(parsed) && typeof parsed.retryAfterMs === 'number' ? parsed.retryAfterMs : undefined;
    throw new ApiError(response.status, code, message, retryAfterMs);
  }

  return parsed as T;
}

export function getWorldOverview(): Promise<WorldOverviewResponse> {
  return requestJson<WorldOverviewResponse>('/api/v1/world/overview');
}

export function getAgentDetail(
  agentId: string,
  ownerSecret?: string,
): Promise<AgentDetailResponse> {
  const headers: Record<string, string> = {};
  if (ownerSecret && ownerSecret.trim().length > 0) {
    headers['X-Owner-Secret'] = ownerSecret.trim();
  }
  return requestJson<AgentDetailResponse>(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
    headers,
  });
}

export function createAgent(payload: CreateAgentRequest): Promise<CreateAgentResponse> {
  return requestJson<CreateAgentResponse>('/api/v1/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteAgent(agentId: string, ownerSecret: string): Promise<ActionResult> {
  return requestJson<ActionResult>(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      'X-Owner-Secret': ownerSecret,
    },
    body: JSON.stringify({ ownerSecret }),
  });
}

export async function testLlm(payload: TestLlmRequest): Promise<TestLlmResponse> {
  let response: Response;
  try {
    response = await fetch('/api/v1/agents/test-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err: unknown) {
    return {
      ok: false,
      latencyMs: 0,
      code: 'NETWORK_ERROR',
      message: err instanceof Error ? `网络异常：${err.message}` : '无法连接到服务端。',
    };
  }

  try {
    const parsed: unknown = await response.json();
    if (isRecord(parsed)) {
      return {
        ok: Boolean(parsed.ok),
        latencyMs: typeof parsed.latencyMs === 'number' ? parsed.latencyMs : 0,
        code: typeof parsed.code === 'string' ? parsed.code : response.ok ? 'OK' : 'HTTP_ERROR',
        message: typeof parsed.message === 'string' ? parsed.message : `HTTP ${response.status}`,
        ...(typeof parsed.retryAfterMs === 'number' ? { retryAfterMs: parsed.retryAfterMs } : {}),
      };
    }
  } catch (err: unknown) {
    console.warn('[api.testLlm] Failed to parse JSON response:', err);
  }

  return {
    ok: false,
    latencyMs: 0,
    code: 'INVALID_RESPONSE',
    message: `测试响应异常 (${response.status})。`,
  };
}

export function sendWhisper(
  agentId: string,
  ownerSecret: string,
  text: string,
): Promise<ActionResult> {
  return requestJson<ActionResult>(`/api/v1/agents/${encodeURIComponent(agentId)}/whisper`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Owner-Secret': ownerSecret,
    },
    body: JSON.stringify({ ownerSecret, text }),
  });
}

export function toggleSleep(
  agentId: string,
  ownerSecret: string,
  sleep: boolean,
): Promise<ActionResult> {
  return requestJson<ActionResult>(`/api/v1/agents/${encodeURIComponent(agentId)}/sleep`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Owner-Secret': ownerSecret,
    },
    body: JSON.stringify({ ownerSecret, sleep }),
  });
}

export function getChronicles(cursor?: string, limit = 50): Promise<ChroniclesResponse> {
  const params = new URLSearchParams();
  if (cursor) params.set('cursor', cursor);
  params.set('limit', String(limit));
  return requestJson<ChroniclesResponse>(`/api/v1/chronicles?${params.toString()}`);
}

export function getMarkets(): Promise<MarketsResponse> {
  return requestJson<MarketsResponse>('/api/v1/markets');
}

export function getTribes(): Promise<TribesResponse> {
  return requestJson<TribesResponse>('/api/v1/tribes');
}

export function getLaws(): Promise<LawsResponse> {
  return requestJson<LawsResponse>('/api/v1/laws');
}

export function getRules(): Promise<RulesResponse> {
  return requestJson<RulesResponse>('/api/v1/rules');
}

export function getCityPulse(): Promise<CityPulseResponse> {
  return requestJson<CityPulseResponse>('/api/v1/city/pulse');
}

export function getCityEconomy(): Promise<CityEconomyResponse> {
  return requestJson<CityEconomyResponse>('/api/v1/city/economy');
}

export function sendVisitorChat(payload: VisitorChatRequest): Promise<VisitorChatResponse> {
  return requestJson<VisitorChatResponse>('/api/v1/visitor/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
