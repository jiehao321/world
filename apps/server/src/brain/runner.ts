import {
  AFK_ASSIST_SECONDS,
  AFK_AUTO_SLEEP_SECONDS,
  CITY_BUILDINGS,
  LLM_GLOBAL_MAX_CONCURRENCY,
  LLM_INFERENCE_TIMEOUT_MS,
  LLM_PER_KEY_CONCURRENCY,
  getCityBuildingById,
  type ActionResult,
  type MemoryEntry,
  type PerceptionPacket,
  type WeatherType,
} from '@world/shared';
import { type SeedLlmConfig } from '../config.js';
import { hashSecret, type SecretCipher } from '../security/crypto.js';
import { type DnsResolverFn } from '../security/ssrf.js';
import { getDistrictNameByCoords } from '../world/cityPulse.js';
import { type WorldEngine } from '../world/engine.js';
import { countMatchingItems } from '../world/inventory.js';
import { applyMindImpulse } from '../world/psychology.js';
import { type ServerAgentRecord, type WorldPersister } from '../world/types.js';
import { spawnAutonomousImmigrantBatch } from './autonomous-immigration.js';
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
  type PromptUrbanDirectory,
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
const IMMIGRATION_RETRY_BACKOFF_MS = 12_000;

export interface BrainRunnerOptions {
  engine: WorldEngine;
  cipher?: SecretCipher;
  persister?: WorldPersister;
  allowPrivateHosts?: boolean;
  perKeyConcurrency?: number;
  globalMaxConcurrency?: number;
  heuristicIntervalMs?: number;
  llmTimeoutMs?: number;
  circuitBreakerBackoffMs?: readonly number[];
  seedLlm?: SeedLlmConfig;
  autonomousTargetCitizens?: number;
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
 * Dual-layer (System 2 LLM + pgvector Semantic Memory + System 1 10Hz Deterministic Execution)
 * scheduler for autonomous citizens and external-agent safety nets.
 */
export class BrainRunner {
  private readonly engine: WorldEngine;
  private readonly cipher: SecretCipher | null;
  private readonly persister: WorldPersister | null;
  private readonly allowPrivateHosts: boolean;
  private readonly perKeyConcurrency: number;
  private readonly globalMaxConcurrency: number;
  private readonly heuristicIntervalMs: number;
  private readonly llmTimeoutMs: number;
  private readonly circuitBreakerBackoffMs: readonly number[];
  private readonly seedLlm?: SeedLlmConfig;
  private readonly autonomousTargetCitizens: number;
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
  private readonly lastMomentAtMs = new Map<string, number>();

  private immigrationInFlight = false;
  private nextImmigrationAttemptAtMs = 0;

  private globalInFlight = 0;
  private totalLlmCalls = 0;
  private totalLlmFailures = 0;
  private totalHeuristicCalls = 0;
  private lastObservedWeather: WeatherType;
  private stopped = false;

  constructor(options: BrainRunnerOptions) {
    this.engine = options.engine;
    this.cipher = options.cipher ?? null;
    this.persister = options.persister ?? null;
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
    this.seedLlm = options.seedLlm;
    this.autonomousTargetCitizens = Math.max(0, Math.floor(options.autonomousTargetCitizens ?? 0));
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
    this.lastMomentAtMs.delete(agentId);
  }

  stop(): void {
    this.stopped = true;
  }

  private isHomingForManualSleep(agent: ServerAgentRecord): boolean {
    return (
      (agent.manualSleepRequested || agent.autoWakeAtTick !== null) &&
      this.engine.state.tick >= agent.inCombatUntilTick
    );
  }

  private maybeSpawnAutonomousImmigrants(now: number): void {
    if (
      this.autonomousTargetCitizens <= 0 ||
      !this.seedLlm ||
      this.immigrationInFlight ||
      now < this.nextImmigrationAttemptAtMs
    ) {
      return;
    }

    const currentPop = this.engine.state.agents.size;
    if (currentPop >= this.autonomousTargetCitizens) {
      return;
    }

    const needed = Math.min(3, this.autonomousTargetCitizens - currentPop);
    this.immigrationInFlight = true;
    void spawnAutonomousImmigrantBatch({
      engine: this.engine,
      seedLlm: this.seedLlm,
      batchSize: needed,
      allowPrivateHosts: this.allowPrivateHosts,
      ssrfLookup: this.ssrfLookup,
    })
      .then((spawned) => {
        if (this.stopped) return;
        const baseNow = this.nowFn();
        spawned.forEach((ag, idx) => {
          this.nextThinkAtMs.set(ag.id, baseNow + 400 + idx * 1200);
        });
        this.nextImmigrationAttemptAtMs =
          spawned.length > 0 ? baseNow + 2000 : baseNow + IMMIGRATION_RETRY_BACKOFF_MS;
      })
      .catch((err: unknown) => {
        console.warn('[BrainRunner] Autonomous immigration batch failed:', err);
        this.nextImmigrationAttemptAtMs = this.nowFn() + IMMIGRATION_RETRY_BACKOFF_MS;
      })
      .finally(() => {
        this.immigrationInFlight = false;
      });
  }

  /**
   * Evaluates all awake agents and triggers dynamic LLM immigration, due heuristic steps,
   * System-2 LLM turns, disconnected combat-lock defense, and AFK safety actions.
   */
  tick(): void {
    if (this.stopped) return;
    const now = this.nowFn();

    this.maybeSpawnAutonomousImmigrants(now);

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

    if (result.ok) {
      this.engine.ackEvents(agent.id, perception.eventSeq);
      if (decision.handledWhisperIds && decision.handledWhisperIds.length > 0) {
        this.engine.ackWhispers(agent.id, decision.handledWhisperIds);
      }
    }

    this.nextThinkAtMs.set(agent.id, now + this.heuristicIntervalMs);
  }

  private maybeRunHostedLlm(agent: ServerAgentRecord, now: number): void {
    if (this.inFlightAgents.has(agent.id)) {
      return;
    }

    if (!agent.llmConfig) {
      this.maybeRunHeuristic(agent, now);
      return;
    }

    // System 1 / System 2 Separation: let 10Hz System 1 finish active channeling OR active sidewalk commute
    // without burning LLM tokens mid-walk, unless urgently woken, in combat, or hypothermic!
    if (
      (agent.activeTask !== null || agent.path.length > 0) &&
      !agent.urgentWakeRequested &&
      this.engine.state.tick >= agent.inCombatUntilTick &&
      agent.temperature >= 34.5
    ) {
      return;
    }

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

    if (this.globalInFlight >= this.globalMaxConcurrency) {
      return;
    }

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

    const bulkheadKey = hashSecret(`${agent.llmConfig.baseUrl}|${apiKey}`);
    const keyActive = this.keyInFlight.get(bulkheadKey) ?? 0;
    if (keyActive >= this.perKeyConcurrency) {
      return;
    }

    const perception = this.engine.buildPerception(agent.id);
    if (!perception) return;

    agent.urgentWakeRequested = false;
    const fallbackModel =
      this.seedLlm && this.seedLlm.baseUrl === agent.llmConfig.baseUrl
        ? this.seedLlm.fallbackModel
        : undefined;
    const fallbackEndpoint =
      this.seedLlm?.secondary && this.seedLlm.baseUrl === agent.llmConfig.baseUrl
        ? this.seedLlm.secondary
        : this.seedLlm &&
            this.seedLlm.secondary &&
            this.seedLlm.secondary.baseUrl === agent.llmConfig.baseUrl
          ? {
              baseUrl: this.seedLlm.baseUrl,
              apiKey: this.seedLlm.apiKey,
              model: this.seedLlm.model,
            }
          : undefined;
    const endpoint = {
      baseUrl: agent.llmConfig.baseUrl,
      apiKey,
      model: agent.llmConfig.model,
      ...(fallbackModel !== undefined ? { fallbackModel } : {}),
      ...(fallbackEndpoint !== undefined ? { fallbackEndpoint } : {}),
    };

    this.inFlightAgents.add(agent.id);
    this.globalInFlight += 1;
    this.keyInFlight.set(bulkheadKey, keyActive + 1);
    this.totalLlmCalls += 1;

    void this.executeLlmTurn(agent, endpoint, bulkheadKey, perception).catch((err: unknown) => {
      console.error('[BrainRunner] Unexpected error in executeLlmTurn:', err);
    });
  }

  private buildUrbanDirectory(agent: ServerAgentRecord): PromptUrbanDirectory | undefined {
    const state = this.engine.state;
    if (!state.config.urbanMode || state.institutions.size === 0) {
      return undefined;
    }

    const walletSilver = countMatchingItems(agent.inventory, {
      item: 'silver_coin',
      allowBoundGenesis: true,
    });
    const currentBuildingName = agent.insideBuildingId
      ? (getCityBuildingById(agent.insideBuildingId)?.name ?? null)
      : null;

    const openJobs = Array.from(state.jobPositions.values())
      .map((j) => ({
        institutionId: j.institutionId,
        institutionName: j.institutionName,
        buildingId: j.buildingId,
        roleTitle: j.roleTitle,
        shiftWageSilver: j.shiftWageSilver,
        openSlots: Math.max(0, j.maxHeadcount - j.activeAgentIds.length),
        activeCount: j.activeAgentIds.length,
      }))
      .filter((j) => j.openSlots > 0)
      .sort((a, b) => a.activeCount - b.activeCount || b.shiftWageSilver - a.shiftWageSilver)
      .map(({ activeCount: _ac, ...rest }) => rest);

    const shopMenus = Array.from(state.venueInventories.values())
      .filter((inv) => inv.stockQty > 0)
      .map((inv) => ({
        buildingId: inv.buildingId,
        venueName: state.institutions.get(inv.institutionId)?.name ?? inv.buildingId,
        item: inv.item,
        label: inv.label,
        priceSilver: inv.unitPriceSilver,
        stockQty: inv.stockQty,
        hungerRestore: inv.hungerRestore,
        staminaRestore: inv.staminaRestore,
        hpRestore: inv.hpRestore,
      }));

    const leasedSet = new Set<string>();
    for (const other of state.agents.values()) {
      if (other.homeBuildingId) leasedSet.add(other.homeBuildingId);
    }
    const allHomes = CITY_BUILDINGS.filter(
      (b) => b.category === 'residence' || b.category === 'hotel',
    );
    const availableHomes = [
      ...allHomes.filter((b) => !leasedSet.has(b.id)),
      ...allHomes.filter((b) => leasedSet.has(b.id)),
    ]
      .slice(0, 8)
      .map((b) => ({ buildingId: b.id, name: b.name }));

    return {
      walletSilver,
      currentBuildingName,
      openJobs,
      shopMenus,
      availableHomes,
      leisureVenues: [
        {
          buildingId: 'mp_gym',
          name: '星城健身会所',
          activity: 'workout',
          vibe: '力量与有氧暴汗训练，大幅缓解工作压力并充盈体力',
        },
        {
          buildingId: 'mp_cinema',
          name: '星城霓虹影院',
          activity: 'watch_movie',
          vibe: '胶片巨幕观影，沉浸式放松身心提升幸福感',
        },
        {
          buildingId: 'mp_bookstore',
          name: '萤火书店',
          activity: 'read_book',
          vibe: '挑高木书架与黑胶角落，内向居民静心充电首选',
        },
        {
          buildingId: 'mp_library',
          name: '星城图书馆',
          activity: 'read_book',
          vibe: '免费公共阅览室，沉淀思考与整理城市观察',
        },
        {
          buildingId: 'mp_gazebo_lake',
          name: '镜湖观景茶亭',
          activity: 'lake_tea',
          vibe: '中央公园樱花湖畔品茗散步，惬意吹风聊天',
        },
        {
          buildingId: 'mp_night_bar',
          name: '蓝调地下清吧',
          activity: 'night_lounge',
          vibe: '萨克斯爵士乐与微醺夜聊，夜猫子与外向社交圣地',
        },
      ],
      transitStations: [
        { buildingId: 'mp_metro_station', name: '星城地铁总站', district: '商业步行街' },
        { buildingId: 'mp_city_hall', name: '市政厅快线站', district: '市政医疗区' },
        { buildingId: 'mp_grand_bank', name: '金融中心快线站', district: '金融中心' },
        { buildingId: 'mp_gazebo_lake', name: '中央公园镜湖站', district: '中央公园' },
        { buildingId: 'mp_gym', name: '西环健身社区站', district: '梧桐住宅区' },
        { buildingId: 'mp_library', name: '北环图书馆站', district: '北苑文化区' },
      ],
    };
  }

  private async recallSemanticMemories(
    agent: ServerAgentRecord,
    perception: PerceptionPacket,
  ): Promise<MemoryEntry[]> {
    if (!this.persister?.querySemanticMemories || agent.memories.length === 0) {
      return agent.memories.slice(0, 10);
    }

    const speechContext = agent.shortTermSpeech
      .slice(-3)
      .map((s) => `${s.actorName ?? ''} ${s.message ?? ''}`)
      .join(' ');
    const nearbyNames = perception.nearbyAgents
      .slice(0, 4)
      .map((a) => a.name)
      .join(' ');
    const queryText = [
      agent.occupation,
      agent.currentAction,
      agent.dailyPlan,
      agent.insideBuildingId ?? '',
      nearbyNames,
      speechContext,
      perception.self.hunger < 65 ? '饥饿 食物 咖啡 拉面 可颂' : '',
      agent.jobId === null ? '求职 工作 应聘 薪资' : '上班 排班 工资',
    ]
      .filter(Boolean)
      .join(' ');

    try {
      const semantic = await this.persister.querySemanticMemories(
        this.engine.state.config.continentId,
        agent.id,
        queryText,
        7,
      );
      const recent = [...agent.memories].sort((a, b) => b.tick - a.tick).slice(0, 3);
      const merged = new Map<string, MemoryEntry>();
      for (const m of semantic) merged.set(m.id, m);
      for (const m of recent) if (!merged.has(m.id)) merged.set(m.id, m);
      return Array.from(merged.values()).slice(0, 10);
    } catch {
      return agent.memories.slice(0, 10);
    }
  }

  private async executeLlmTurn(
    agentSnapshot: ServerAgentRecord,
    endpoint: { baseUrl: string; apiKey: string; model: string; fallbackModel?: string },
    bulkheadKey: string,
    perception: PerceptionPacket,
  ): Promise<void> {
    const agentId = agentSnapshot.id;
    const basedOnTick = perception.tick;
    const eventSeq = perception.eventSeq;
    const whisperIds = perception.whispers.map((w) => w.id);

    try {
      const recalledMemories = await this.recallSemanticMemories(agentSnapshot, perception);
      const urbanDirectory = this.buildUrbanDirectory(agentSnapshot);
      const nonce = generatePromptNonce();
      const systemPrompt = buildBrainSystemPrompt(nonce, agentSnapshot.personality);
      const userPrompt = buildBrainUserPrompt({
        perception,
        nonce,
        personality: agentSnapshot.personality,
        memories: recalledMemories,
        relationships: agentSnapshot.relationships,
        shortTermSpeech: agentSnapshot.shortTermSpeech,
        ...(urbanDirectory ? { urbanDirectory } : {}),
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

      if (decision.emotion) {
        applyMindImpulse(agent, { emotion: decision.emotion });
        this.engine.state.dirty.markUpsert('agents', agent.id);
      }

      if (decision.dailyPlan) {
        agent.dailyPlan = decision.dailyPlan;
        this.engine.state.dirty.markUpsert('agents', agent.id);
      }

      const result = this.engine.executeAction(agentId, decision.action, {
        basedOnTick,
        thought: decision.thought,
      });
      this.lastActionResults.set(agentId, result);

      const ctx = this.engine.createContext();

      if (decision.socialImpression) {
        const target = this.engine.state.agents.get(decision.socialImpression.targetAgentId);
        if (target && target.id !== agent.id) {
          ctx.adjustRelationship(
            agent,
            target.id,
            target.name,
            decision.socialImpression.deltaAffinity ?? 2,
            decision.socialImpression.impression,
          );
        }
      }

      const nowAfterTurn = this.nowFn();
      if (
        decision.momentPost &&
        decision.action.type !== 'post_moment' &&
        nowAfterTurn - (this.lastMomentAtMs.get(agent.id) ?? 0) >= 90_000
      ) {
        this.lastMomentAtMs.set(agent.id, nowAfterTurn);
        const district = getDistrictNameByCoords(agent.x, agent.z);
        this.engine.state.recentCitizenMoments.push({
          id: this.engine.state.idGen.next('mmt'),
          agentId: agent.id,
          agentName: agent.name,
          occupation: agent.occupation || agent.personality.archetype,
          content: decision.momentPost,
          moodTag: decision.emotion || agent.mind.currentEmotion || '日常',
          districtName: district.name,
          tick: this.engine.state.tick,
          day: ctx.worldTime.day,
          hour: ctx.worldTime.hour,
        });
        if (this.engine.state.recentCitizenMoments.length > 60) {
          this.engine.state.recentCitizenMoments.splice(
            0,
            this.engine.state.recentCitizenMoments.length - 60,
          );
        }
        this.engine.state.dirty.markMeta();
      }

      if (result.ok) {
        this.engine.ackEvents(agentId, eventSeq);
        if (whisperIds.length > 0) {
          this.engine.ackWhispers(agentId, whisperIds);
        }
      }

      const turnNum = (this.agentStepCounts.get(agent.id) ?? 0) + 1;
      this.agentStepCounts.set(agent.id, turnNum);

      if (decision.memoryNote) {
        ctx.addMemory(agent, {
          kind: 'reflection',
          importance: turnNum % 6 === 0 ? 8 : 6,
          summary: decision.memoryNote,
        });
      } else if (turnNum % 6 === 0 && decision.thought.length >= 12) {
        ctx.addMemory(agent, {
          kind: 'reflection',
          importance: 7,
          summary: `阶段自我反思（${agent.mind.moodLabel}）：${decision.thought.slice(0, 140)}`,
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

    const retryDelayMs = Math.min(5000, Math.max(1000, agent.personality.thinkIntervalSec * 500));
    this.nextThinkAtMs.set(agent.id, now + retryDelayMs);
  }
}
