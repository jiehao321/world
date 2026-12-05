import {
  AgentActionSchema,
  LLM_INFERENCE_TIMEOUT_MS,
  LLM_MAX_RESPONSE_BYTES,
  LLM_TEST_TIMEOUT_MS,
  THOUGHT_MAX_LENGTH,
  sanitizeWorldText,
} from '@world/shared';
import { z } from 'zod';
import { SsrfFetchError, ssrfPinnedFetch, type DnsResolverFn } from '../security/ssrf.js';
import { type BrainDecision } from './prompt-guard.js';

export type LlmErrorCode =
  | 'OK'
  | 'INVALID_URL'
  | 'SSRF_BLOCKED'
  | 'DNS_FAILED'
  | 'REDIRECT_BLOCKED'
  | 'TIMEOUT'
  | 'RESPONSE_TOO_LARGE'
  | 'NETWORK_ERROR'
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'INVALID_JSON'
  | 'INVALID_ACTION_SCHEMA';

export class LlmClientError extends Error {
  readonly code: LlmErrorCode;

  constructor(code: LlmErrorCode, message: string) {
    super(message);
    this.name = 'LlmClientError';
    this.code = code;
  }
}

export interface LlmEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface LlmClientOptions {
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  lookup?: DnsResolverFn;
}

export interface LlmTestResult {
  ok: boolean;
  latencyMs: number;
  code: LlmErrorCode;
  message: string;
}

const LlmDecisionEnvelopeSchema = z.object({
  thought: z.string().optional(),
  action: AgentActionSchema,
  memoryNote: z.string().optional(),
});

const OpenAiChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.union([
              z.string(),
              z.array(
                z.object({
                  type: z.string().optional(),
                  text: z.string().optional(),
                }),
              ),
              z.null(),
            ]),
          })
          .optional(),
      }),
    )
    .min(1),
});

/**
 * Builds the OpenAI-compatible `/chat/completions` URL cleanly:
 * - Bare origins (`https://api.openai.com`, `http://127.0.0.1:11434`) -> `/v1/chat/completions`
 * - Paths already ending in `/chat/completions` -> preserved as-is
 * - Versioned prefixes (`/v1`, `/openai/deployments/...`) -> `<prefix>/chat/completions`
 * - Preserves query string (e.g. Azure `api-version`) and strips fragments.
 */
export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (cleanPath === '') {
      parsed.pathname = '/v1/chat/completions';
    } else if (cleanPath.endsWith('/chat/completions')) {
      parsed.pathname = cleanPath;
    } else {
      parsed.pathname = `${cleanPath}/chat/completions`;
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const stripped = trimmed.replace(/\/+$/, '');
    return stripped.endsWith('/chat/completions') ? stripped : `${stripped}/chat/completions`;
  }
}

/** Strips CR/LF/control chars and validates ASCII-safe Bearer token header characters. */
function sanitizeApiKeyHeaderValue(rawKey: string): string {
  const stripped = rawKey.trim().replace(/[\r\n\0]/g, '');
  if (stripped.length === 0) {
    return '';
  }
  for (let i = 0; i < stripped.length; i += 1) {
    const code = stripped.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      throw new LlmClientError('AUTH_FAILED', 'API Key 包含非法不可见字符或非 ASCII 字符。');
    }
  }
  return stripped;
}

function mapHttpStatusToError(status: number): LlmClientError {
  if (status === 401 || status === 403) {
    return new LlmClientError('AUTH_FAILED', '上游大模型鉴权失败，请检查 API Key 或权限配置。');
  }
  if (status === 429) {
    return new LlmClientError('RATE_LIMITED', '上游大模型触发限流或配额不足。');
  }
  return new LlmClientError('UPSTREAM_ERROR', `上游大模型返回异常状态码 (${status})。`);
}

function mapSsrfError(err: SsrfFetchError): LlmClientError {
  switch (err.code) {
    case 'INVALID_URL':
      return new LlmClientError('INVALID_URL', '大模型 Base URL 或请求头格式不合法。');
    case 'SSRF_BLOCKED':
      return new LlmClientError('SSRF_BLOCKED', '目标地址被 SSRF 安全策略拦截。');
    case 'DNS_FAILED':
      return new LlmClientError('DNS_FAILED', '无法解析目标大模型域名。');
    case 'REDIRECT_BLOCKED':
      return new LlmClientError('REDIRECT_BLOCKED', '上游端点触发重定向，已按安全策略拒绝。');
    case 'TIMEOUT':
      return new LlmClientError('TIMEOUT', '上游大模型请求超时。');
    case 'RESPONSE_TOO_LARGE':
      return new LlmClientError('RESPONSE_TOO_LARGE', '上游响应体积超过 256KB 安全上限。');
    case 'NETWORK_ERROR':
      return new LlmClientError('NETWORK_ERROR', '连接上游大模型端点失败。');
  }
}

function extractMessageContent(rawBody: string): string {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    throw new LlmClientError('INVALID_JSON', '上游大模型未返回合法 JSON 响应。');
  }

  const parsedEnvelope = OpenAiChatResponseSchema.safeParse(parsedJson);
  if (!parsedEnvelope.success) {
    throw new LlmClientError('INVALID_JSON', '上游响应不符合 OpenAI Chat Completions 格式。');
  }

  const content = parsedEnvelope.data.choices[0]?.message?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

/**
 * Linear-time ($O(N)$) markdown code-fence extractor (replaces backtracking regex to prevent ReDoS).
 */
function stripFirstCodeFenceLinear(text: string): string {
  const openIdx = text.indexOf('```');
  if (openIdx === -1) {
    return text;
  }
  const afterTicks = openIdx + 3;
  const closeIdx = text.indexOf('```', afterTicks);
  if (closeIdx === -1) {
    return text;
  }

  let bodyStart = afterTicks;
  // Skip optional language identifier (e.g. "json") up to newline or whitespace
  const nlIdx = text.indexOf('\n', afterTicks);
  if (nlIdx !== -1 && nlIdx < closeIdx) {
    const header = text.slice(afterTicks, nlIdx).trim();
    if (/^[a-zA-Z0-9_-]{0,20}$/.test(header)) {
      bodyStart = nlIdx + 1;
    }
  } else {
    const maybeLang = text.slice(afterTicks, closeIdx).trimStart();
    if (maybeLang.toLowerCase().startsWith('json') && /\s/.test(maybeLang[4] ?? '')) {
      const langPos = text.toLowerCase().indexOf('json', afterTicks);
      if (langPos !== -1 && langPos + 4 < closeIdx) {
        bodyStart = langPos + 4;
      }
    }
  }

  return text.slice(bodyStart, closeIdx).trim();
}

/**
 * Extracts a JSON object from raw model output in guaranteed $O(N)$ linear time
 * (handles plain JSON, fenced ```json blocks, or prose-wrapped balanced `{...}` objects).
 */
export function extractJsonObjectFromModelText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    throw new LlmClientError('INVALID_JSON', '大模型返回内容为空。');
  }

  const candidate = stripFirstCodeFenceLinear(trimmed);

  try {
    return JSON.parse(candidate);
  } catch {
    // Scan for first balanced JSON object ignoring braces inside JSON string literals
    const start = candidate.indexOf('{');
    if (start < 0) {
      throw new LlmClientError('INVALID_JSON', '大模型输出中未包含 JSON 对象。');
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < candidate.length; i += 1) {
      const ch = candidate[i]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const slice = candidate.slice(start, i + 1);
          try {
            return JSON.parse(slice);
          } catch {
            throw new LlmClientError('INVALID_JSON', '大模型 JSON 片段解析失败。');
          }
        }
      }
    }

    throw new LlmClientError('INVALID_JSON', '大模型 JSON 括号未闭合。');
  }
}

/**
 * Requests a single autonomous agent decision from an OpenAI-compatible chat completions endpoint.
 * Enforces SSRF DNS validation + IP pinning, 20s timeout, 256KB max response, and strict Zod validation.
 */
export async function requestLlmDecision(
  endpoint: LlmEndpointConfig,
  systemPrompt: string,
  userPrompt: string,
  options: LlmClientOptions = {},
): Promise<BrainDecision> {
  const targetUrl = buildChatCompletionsUrl(endpoint.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const safeApiKey = sanitizeApiKeyHeaderValue(endpoint.apiKey);
  if (safeApiKey.length > 0) {
    headers.Authorization = `Bearer ${safeApiKey}`;
  }

  const requestBody = JSON.stringify({
    model: endpoint.model,
    temperature: 0.7,
    max_tokens: 450,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });

  let response;
  try {
    response = await ssrfPinnedFetch(targetUrl, {
      method: 'POST',
      headers,
      body: requestBody,
      allowPrivateHosts: options.allowPrivateHosts,
      timeoutMs: options.timeoutMs ?? LLM_INFERENCE_TIMEOUT_MS,
      maxResponseBytes: options.maxResponseBytes ?? LLM_MAX_RESPONSE_BYTES,
      lookup: options.lookup,
    });
  } catch (err: unknown) {
    if (err instanceof SsrfFetchError) {
      throw mapSsrfError(err);
    }
    throw new LlmClientError('NETWORK_ERROR', '请求上游大模型发生未知网络异常。');
  }

  if (response.status < 200 || response.status >= 300) {
    throw mapHttpStatusToError(response.status);
  }

  const contentText = extractMessageContent(response.body);
  const extracted = extractJsonObjectFromModelText(contentText);
  const validated = LlmDecisionEnvelopeSchema.safeParse(extracted);
  if (!validated.success) {
    throw new LlmClientError('INVALID_ACTION_SCHEMA', '大模型返回的 action 不符合协议规范。');
  }

  const cleanThought = sanitizeWorldText(validated.data.thought ?? '', THOUGHT_MAX_LENGTH);
  const cleanMemory =
    validated.data.memoryNote !== undefined
      ? sanitizeWorldText(validated.data.memoryNote, 200)
      : '';

  return {
    action: validated.data.action,
    thought: cleanThought,
    ...(cleanMemory.length > 0 ? { memoryNote: cleanMemory } : {}),
  };
}

/**
 * Connectivity test for user-supplied LLM endpoints (`POST /api/v1/agents/test-llm`).
 * Returns strictly sanitized generic status — NEVER echoes raw upstream bodies or API keys.
 */
export async function testLlmConnection(
  endpoint: LlmEndpointConfig,
  options: LlmClientOptions = {},
): Promise<LlmTestResult> {
  const startedAt = Date.now();
  const targetUrl = buildChatCompletionsUrl(endpoint.baseUrl);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const safeApiKey = sanitizeApiKeyHeaderValue(endpoint.apiKey);
    if (safeApiKey.length > 0) {
      headers.Authorization = `Bearer ${safeApiKey}`;
    }

    const requestBody = JSON.stringify({
      model: endpoint.model,
      temperature: 0,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
    });

    const response = await ssrfPinnedFetch(targetUrl, {
      method: 'POST',
      headers,
      body: requestBody,
      allowPrivateHosts: options.allowPrivateHosts,
      timeoutMs: options.timeoutMs ?? LLM_TEST_TIMEOUT_MS,
      maxResponseBytes: options.maxResponseBytes ?? LLM_MAX_RESPONSE_BYTES,
      lookup: options.lookup,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);

    if (response.status < 200 || response.status >= 300) {
      const mapped = mapHttpStatusToError(response.status);
      return {
        ok: false,
        latencyMs,
        code: mapped.code,
        message: mapped.message,
      };
    }

    extractMessageContent(response.body);
    return {
      ok: true,
      latencyMs,
      code: 'OK',
      message: '大模型端点连通测试成功。',
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (err instanceof SsrfFetchError) {
      const mapped = mapSsrfError(err);
      return { ok: false, latencyMs, code: mapped.code, message: mapped.message };
    }
    if (err instanceof LlmClientError) {
      return { ok: false, latencyMs, code: err.code, message: err.message };
    }
    return {
      ok: false,
      latencyMs,
      code: 'NETWORK_ERROR',
      message: '连接上游大模型端点失败。',
    };
  }
}
