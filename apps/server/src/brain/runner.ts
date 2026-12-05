import {
  AFK_ASSIST_SECONDS,
  AFK_AUTO_SLEEP_SECONDS,
  LLM_GLOBAL_MAX_CONCURRENCY,
  LLM_INFERENCE_TIMEOUT_MS,
  LLM_PER_KEY_CONCURRENCY,
  type ActionResult,
  type PerceptionPacket,
  type WeatherType,
} from '@world/shared';
import { hashSecret, type SecretCipher } from '../security/crypto.js';
import { type DnsResolverFn } from '../security/ssrf.js';
import { type WorldEngine } from '../world/engine.js';
import { type ServerAgentRecord } from '../world/types.js';
import {
  decideAfkSafetyAction,
  decideEmergencyDefenseAction,
  decideHeuristicAction,
} from './heuristic.js';
import { requestLlmDecision } from './llm-client.js';
import {
  buildBrainSystemPrompt,
  buildBrainUserPrompt,
  generatePromptNonce,
} from './prompt-guard.js';

const CIRCUIT_BREAKER_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_BACKOFF_MS: readonly number[] = [
  5 * 60 * 1000, // 5m
  15 * 60 * 1000, // 15m
  60 * 60 * 1000, // 60m
];
const MASS_WEATHER_MAX_JITTER_MS = 1500;
const EMERGENCY_DEFENSE_INTERVAL_MS = 1500;
const AFK_SAFETY_INTERVAL_MS = 4000;

export interface BrainRunnerOptions {
  engine: WorldEngine;
  cipher?: SecretCipher;
  allowPrivateHosts?: boolean;
  perKeyConcurrency?: number;
  globalMaxConcurrency?: number;
  heuristicIntervalMs?: number;
  llmTimeoutMs?: number;
  circuitBreakerBackoffMs?: readonly number[];
  ssrfLookup?: DnsResolverFn;
  now?: () => number;
  random?: () => number;
}

export interface BrainRunnerStats {
  globalInFlight: number;
  inFlightAgents: number;
  keyBucketsActive: number;
  totalLlmCalls: number;
  totalLlmFailures: number;
  totalHeuristicCalls: number;
}

/**
 * Event-driven & dynamic-cooldown scheduler for hosted AI brains and external-agent safety nets
 * (ARCHITECTURE.md §4.2 & PROTOCOL.md §1.5).
 *
 * Key invariants:
 * - Global concurrency cap (64) + per-(baseUrl, apiKey) bulkhead (2) + max 1 in-flight per agent
 * - `sleeping` / `dead` / `soul` / out-of-combat `manualSleepRequested` agents make ZERO LLM calls
 * - Failed LLM calls and rejected actions NEVER drop `eventInbox` or `whispers`
 * - Urgent wakes arriving mid-flight are preserved for immediate post-flight scheduling
 * - 3 consecutive LLM failures trip circuit breaker -> heuristic fallback + memory notice + 5m->15m->60m probe
 * - Emergency combat-lock defense for disconnected external agents & AFK safety for idle connected agents
 */
export class BrainRunner {
  private readonly engine: WorldEngine;
  private readonly cipher: SecretCipher | null;
  private readonly allowPrivateHosts: boolean;
  private readonly perKeyConcurrency: number;
  private readonly globalMaxConcurrency: number;
  private readonly heuristicIntervalMs: number;
  private readonly llmTimeoutMs: number;
  private readonly circuitBreakerBackoffMs: readonly number[];
  private readonly ssrfLookup?: DnsResolverFn;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private readonly inFlightAgents = new Set<string>();
  private readonly keyInFlight = new Map<string, number>();
  private readonly nextThinkAtMs = new Map<string, number>();
  private readonly lastExternalAssistAtMs = new Map<string, number>();
  private readonly consecutiveFailures = new Map<string, number>();
  private readonly circuitProbeAtMs = new Map<string, number>();
  private readonly circuitBackoffIndex = new Map<string, number>();
  private readonly lastActionResults = new Map<string, ActionResult>();
  private readonly agentStepCounts = new Map<string, number>();

  private globalInFlight = 0;
  private totalLlmCalls = 0;
  private totalLlmFailures = 0;
  private totalHeuristicCalls = 0;
  private lastObservedWeather: WeatherType;
  private stopped = false;

  constructor(options: BrainRunnerOptions) {
    this.engine = options.engine;
    this.cipher = options.cipher ?? null;
    this.allowPrivateHosts = options.allowPrivateHosts === true;
    this.perKeyConcurrency = Math.max(
      1,
      Math.floor(options.perKeyConcurrency ?? LLM_PER_KEY_CONCURRENCY),
    );
    this.globalMaxConcurrency = Math.max(
      1,
      Math.floor(options.globalMaxConcurrency ?? LLM_GLOBAL_MAX_CONCURRENCY),
    );
    this.heuristicIntervalMs = Math.max(100, Math.floor(options.heuristicIntervalMs ?? 2500));
    this.llmTimeoutMs = Math.max(200, Math.floor(options.llmTimeoutMs ?? LLM_INFERENCE_TIMEOUT_MS));
    this.circuitBreakerBackoffMs =
      options.circuitBreakerBackoffMs && options.circuitBreakerBackoffMs.length > 0
        ? options.circuitBreakerBackoffMs
        : DEFAULT_CIRCUIT_BACKOFF_MS;
    this.ssrfLookup = options.ssrfLookup;
    this.nowFn = options.now ?? (() => Date.now());
    this.randomFn = options.random ?? (() => Math.random());
    this.lastObservedWeather = this.engine.state.weather;
  }

  getStats(): BrainRunnerStats {
    return {
      globalInFlight: this.globalInFlight,
      inFlightAgents: this.inFlightAgents.size,
      keyBucketsActive: this.keyInFlight.size,
      totalLlmCalls: this.totalLlmCalls,
      totalLlmFailures: this.totalLlmFailures,
      totalHeuristicCalls: this.totalHeuristicCalls,
    };
  }

  onAgentDeleted(agentId: string): void {
    this.nextThinkAtMs.delete(agentId);
    this.lastExternalAssistAtMs.delete(agentId);
    this.consecutiveFailures.delete(agentId);
    this.circuitProbeAtMs.delete(agentId);
    this.circuitBackoffIndex.delete(agentId);
    this.lastActionResults.delete(agentId);
    this.agentStepCounts.delete(agentId);
  }

  stop(): void {
    this.stopped = true;
  }

  private isHomingForManualSleep(agent: ServerAgentRecord): boolean {
    return agent.manualSleepRequested && this.engine.state.tick >= agent.inCombatUntilTick;
  }

  /**
   * Evaluates all awake agents and triggers due heuristic steps, LLM turns,
   * disconnected combat-lock defense, and AFK safety actions.
   */
  tick(): void {
    if (this.stopped) return;
    const now = this.nowFn();

    // Detect mass weather transition into blizzard -> jitter hosted LLM wakes (0..1500ms) to avoid thundering herd
    const currentWeather = this.engine.state.weather;
    if (currentWeather === 'blizzard' && this.lastObservedWeather !== 'blizzard') {
      for (const agent of this.engine.state.agents.values()) {
        if (
          agent.status === 'awake' &&
          agent.brainMode === 'hosted_llm' &&
          !this.isHomingForManualSleep(agent)
        ) {
          const jitter = Math.floor(this.randomFn() * MASS_WEATHER_MAX_JITTER_MS);
          const targetWake = now + jitter;
          const prev = this.nextThinkAtMs.get(agent.id) ?? Infinity;
          if (targetWake < prev) {
            this.nextThinkAtMs.set(agent.id, targetWake);
          }
        }
      }
    }
    this.lastObservedWeather = currentWeather;

    for (const agent of this.engine.state.agents.values()) {
      // Sleeping, dead, soul, and out-of-combat manual-sleep homing agents make ZERO brain calls
      if (agent.status !== 'awake' || this.isHomingForManualSleep(agent)) {
        continue;
      }

      if (agent.brainMode === 'external') {
        this.stepExternalSafetyNet(agent, now);
        continue;
      }

      if (agent.brainMode === 'hosted_heuristic') {
        this.maybeRunHeuristic(agent, now);
        continue;
      }

      if (agent.brainMode === 'hosted_llm') {
        this.maybeRunHostedLlm(agent, now);
      }
    }
  }

  private stepExternalSafetyNet(agent: ServerAgentRecord, now: number): void {
    const state = this.engine.state;
    const lastAssist = this.lastExternalAssistAtMs.get(agent.id) ?? 0;

    // 1. Disconnected external agent while in combat lock -> free self-defense brain
    if (!agent.connected && state.tick < agent.inCombatUntilTick) {
      if (now - lastAssist < EMERGENCY_DEFENSE_INTERVAL_MS) return;
      const perception = this.engine.buildPerception(agent.id);
      if (!perception) return;
      const decision = decideEmergencyDefenseAction(perception, agent.personality);
      this.engine.executeAction(agent.id, decision.action, {
        basedOnTick: perception.tick,
        thought: decision.thought,
        isManual: false,
      });
      this.lastExternalAssistAtMs.set(agent.id, now);
      return;
    }

    // 2. Connected external agent idle >= 60s and < 180s -> AFK safety (isManual: false preserves 180s auto-sleep!)
    if (agent.connected) {
      const idleSec = (state.tick - agent.lastManualActionTick) * state.dt;
      if (idleSec >= AFK_ASSIST_SECONDS && idleSec < AFK_AUTO_SLEEP_SECONDS) {
        if (now - lastAssist < AFK_SAFETY_INTERVAL_MS) return;
        const perception = this.engine.buildPerception(agent.id);
        if (!perception) return;
        const decision = decideAfkSafetyAction(perception);
        if (decision) {
          this.engine.executeAction(agent.id, decision.action, {
            basedOnTick: perception.tick,
            thought: decision.thought,
            isManual: false,
          });
        }
        this.lastExternalAssistAtMs.set(agent.id, now);
      }
    }
  }

  private maybeRunHeuristic(agent: ServerAgentRecord, now: number): void {
    const dueAt = this.nextThinkAtMs.get(agent.id) ?? 0;
    const urgent = agent.urgentWakeRequested;
    if (!urgent && now < dueAt) {
      return;
    }
    agent.urgentWakeRequested = false;

    const perception = this.engine.buildPerception(agent.id);
    if (!perception) return;

    const stepCount = (this.agentStepCounts.get(agent.id) ?? 0) + 1;
    this.agentStepCounts.set(agent.id, stepCount);
    this.totalHeuristicCalls += 1;

    const decision = decideHeuristicAction(
      perception,
      agent.personality,
      agent.memories,
      agent.relationships,
      {
        stepCount,
        lastActionResult: this.lastActionResults.get(agent.id) ?? null,
      },
    );

    const result = this.engine.executeAction(agent.id, decision.action, {
      basedOnTick: perception.tick,
      thought: decision.thought,
    });
    this.lastActionResults.set(agent.id, result);

    // Acknowledge events & explicitly handled whispers ONLY when the decision succeeded cleanly
    if (result.ok) {
      this.engine.ackEvents(agent.id, perception.eventSeq);
      if (decision.handledWhisperIds && decision.handledWhisperIds.length > 0) {
        this.engine.ackWhispers(agent.id, decision.handledWhisperIds);
      }
    }

    this.nextThinkAtMs.set(agent.id, now + this.heuristicIntervalMs);
  }

  private maybeRunHostedLlm(agent: ServerAgentRecord, now: number): void {
    // At most 1 in-flight LLM call per agent; NEVER clear `urgentWakeRequested` here so mid-flight wakes survive!
    if (this.inFlightAgents.has(agent.id)) {
      return;
    }

    if (!agent.llmConfig) {
      this.maybeRunHeuristic(agent, now);
      return;
    }

    // Avoid wasting LLM tokens mid-channel unless urgently woken, in combat, or hypothermic
    if (
      agent.activeTask !== null &&
      !agent.urgentWakeRequested &&
      this.engine.state.tick >= agent.inCombatUntilTick &&
      agent.temperature >= 34.5
    ) {
      return;
    }

    // Circuit breaker: fall back to heuristic until next recovery probe timestamp
    if (agent.circuitBreakerActive) {
      const probeAt = this.circuitProbeAtMs.get(agent.id) ?? 0;
      if (now < probeAt) {
        this.maybeRunHeuristic(agent, now);
        return;
      }
    } else {
      const dueAt = this.nextThinkAtMs.get(agent.id) ?? 0;
      const urgent = agent.urgentWakeRequested;
      if (!urgent && now < dueAt) {
        return;
      }
    }

    // Enforce global concurrency cap
    if (this.globalInFlight >= this.globalMaxConcurrency) {
      return;
    }

    // Decrypt API key (empty string allowed for local keyless endpoints when allowPrivateHosts=true)
    let apiKey = '';
    if (agent.llmConfig.encryptedApiKey.length > 0) {
      if (!this.cipher) {
        this.recordLlmFailure(agent, now);
        return;
      }
      try {
        apiKey = this.cipher.decrypt(agent.llmConfig.encryptedApiKey, agent.id);
      } catch {
        this.recordLlmFailure(agent, now);
        return;
      }
    }

    // Enforce per-key bulkhead concurrency keyed by hash(baseUrl + apiKey)
    const bulkheadKey = hashSecret(`${agent.llmConfig.baseUrl}|${apiKey}`);
    const keyActive = this.keyInFlight.get(bulkheadKey) ?? 0;
    if (keyActive >= this.perKeyConcurrency) {
      return;
    }

    const perception = this.engine.buildPerception(agent.id);
    if (!perception) return;

    agent.urgentWakeRequested = false;
    const endpoint = {
      baseUrl: agent.llmConfig.baseUrl,
      apiKey,
      model: agent.llmConfig.model,
    };

    // Reserve bulkhead slots inside executeLlmTurn's try/finally so synchronous errors cannot leak slots
    this.inFlightAgents.add(agent.id);
    this.globalInFlight += 1;
    this.keyInFlight.set(bulkheadKey, keyActive + 1);
    this.totalLlmCalls += 1;

    void this.executeLlmTurn(agent, endpoint, bulkheadKey, perception).catch((err: unknown) => {
      console.error('[BrainRunner] Unexpected error in executeLlmTurn:', err);
    });
  }

  private async executeLlmTurn(
    agentSnapshot: ServerAgentRecord,
    endpoint: { baseUrl: string; apiKey: string; model: string },
    bulkheadKey: string,
    perception: PerceptionPacket,
  ): Promise<void> {
    const agentId = agentSnapshot.id;
    const basedOnTick = perception.tick;
    const eventSeq = perception.eventSeq;
    const whisperIds = perception.whispers.map((w) => w.id);

    try {
      const nonce = generatePromptNonce();
      const systemPrompt = buildBrainSystemPrompt(nonce, agentSnapshot.personality);
      const userPrompt = buildBrainUserPrompt({
        perception,
        nonce,
        personality: agentSnapshot.personality,
        memories: agentSnapshot.memories,
        relationships: agentSnapshot.relationships,
        shortTermSpeech: agentSnapshot.shortTermSpeech,
        lastActionResult: this.lastActionResults.get(agentId) ?? null,
      });

      const decision = await requestLlmDecision(endpoint, systemPrompt, userPrompt, {
        allowPrivateHosts: this.allowPrivateHosts,
        timeoutMs: this.llmTimeoutMs,
        lookup: this.ssrfLookup,
      });

      if (this.stopped) return;
      const agent = this.engine.state.agents.get(agentId);
      if (
        !agent ||
        agent.status !== 'awake' ||
        agent.brainMode !== 'hosted_llm' ||
        this.isHomingForManualSleep(agent)
      ) {
        return;
      }

      // Reset failure counter & recover circuit breaker if it was open
      this.consecutiveFailures.set(agentId, 0);
      this.circuitBackoffIndex.set(agentId, 0);
      if (agent.circuitBreakerActive) {
        agent.circuitBreakerActive = false;
        this.engine.state.dirty.markUpsert('agents', agent.id);
        this.engine.createContext().addMemory(agent, {
          kind: 'reflection',
          importance: 6,
          summary: '托管大模型连接已恢复正常，重新接管自主思考。',
        });
      }

      const result = this.engine.executeAction(agentId, decision.action, {
        basedOnTick,
        thought: decision.thought,
      });
      this.lastActionResults.set(agentId, result);

      // Acknowledge events & whispers ONLY when the engine accepted the action (result.ok === true),
      // so failed/rejected turns (e.g. BUSY_CHANNELING / LOW_STAMINA / STALE_TICK) NEVER lose whispers!
      if (result.ok) {
        this.engine.ackEvents(agentId, eventSeq);
        if (whisperIds.length > 0) {
          this.engine.ackWhispers(agentId, whisperIds);
        }
      }

      if (decision.memoryNote) {
        this.engine.createContext().addMemory(agent, {
          kind: 'reflection',
          importance: 5,
          summary: decision.memoryNote,
        });
      }

      const thinkIntervalMs = Math.max(5000, agent.personality.thinkIntervalSec * 1000);
      this.nextThinkAtMs.set(agentId, this.nowFn() + thinkIntervalMs);
    } catch {
      if (!this.stopped) {
        const agent = this.engine.state.agents.get(agentId);
        if (agent && agent.brainMode === 'hosted_llm') {
          this.recordLlmFailure(agent, this.nowFn());
        }
      }
    } finally {
      this.inFlightAgents.delete(agentId);
      this.globalInFlight = Math.max(0, this.globalInFlight - 1);
      const prevKeyCount = (this.keyInFlight.get(bulkheadKey) ?? 1) - 1;
      if (prevKeyCount <= 0) {
        this.keyInFlight.delete(bulkheadKey);
      } else {
        this.keyInFlight.set(bulkheadKey, prevKeyCount);
      }
    }
  }

  private recordLlmFailure(agent: ServerAgentRecord, now: number): void {
    this.totalLlmFailures += 1;
    const failures = (this.consecutiveFailures.get(agent.id) ?? 0) + 1;
    this.consecutiveFailures.set(agent.id, failures);

    if (agent.circuitBreakerActive) {
      // Probe failed: escalate exponential backoff (5m -> 15m -> 60m)
      const nextStep = Math.min(
        this.circuitBreakerBackoffMs.length - 1,
        (this.circuitBackoffIndex.get(agent.id) ?? 0) + 1,
      );
      this.circuitBackoffIndex.set(agent.id, nextStep);
      const delayMs = this.circuitBreakerBackoffMs[nextStep] ?? DEFAULT_CIRCUIT_BACKOFF_MS[0]!;
      this.circuitProbeAtMs.set(agent.id, now + delayMs);
      this.nextThinkAtMs.set(agent.id, now + this.heuristicIntervalMs);
      return;
    }

    if (failures >= CIRCUIT_BREAKER_FAILURE_THRESHOLD) {
      agent.circuitBreakerActive = true;
      this.engine.state.dirty.markUpsert('agents', agent.id);
      this.engine.createContext().addMemory(agent, {
        kind: 'reflection',
        importance: 7,
        summary: '托管大模型连续 3 次调用失败，已触发熔断并暂切本能效用脑保障生存。',
      });
      this.circuitBackoffIndex.set(agent.id, 0);
      const delayMs = this.circuitBreakerBackoffMs[0] ?? DEFAULT_CIRCUIT_BACKOFF_MS[0]!;
      this.circuitProbeAtMs.set(agent.id, now + delayMs);
      this.nextThinkAtMs.set(agent.id, now + this.heuristicIntervalMs);
      return;
    }

    // Retry sooner on transient failure without losing any unacked events/whispers
    const retryDelayMs = Math.min(5000, Math.max(1000, agent.personality.thinkIntervalSec * 500));
    this.nextThinkAtMs.set(agent.id, now + retryDelayMs);
  }
}
