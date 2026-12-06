import {
  MAX_CARRY_WEIGHT,
  PRICE_BOARD_VISION_RADIUS,
  WHISPER_COOLDOWN_SECONDS,
  WORLD_PROTOCOL_VERSION,
  canAccessStructure,
  canAccessVaultStructure,
  distance2D,
  getBlueprint,
  quantizeCoord,
  resolveCitizenCivicProfile,
  worldToGrid,
  type CaravanEntity,
  type MarketQuoteView,
  type NearbyAgentView,
  type NearbyCaravanView,
  type NearbyLootView,
  type NearbyResourceView,
  type NearbyStructureView,
  type OwnerAgentDetail,
  type PerceptionPacket,
  type PublicAgentSummary,
  type PublicLootBagSummary,
  type PublicMarketTick,
  type PublicStructureSummary,
  type StructureEntity,
  type VisibleLawView,
  type WitnessedCrimeView,
  type WorldInitPayload,
  type WorldTickPayload,
  type WorldTimeState,
} from '@world/shared';
import { cloneSlot, countMatchingItems, getCarryWeight } from './inventory.js';
import { computeAgentVisionRadius, isAggressor } from './survival.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

export function computeVisionRadius(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  worldTime: WorldTimeState,
): number {
  return computeAgentVisionRadius(state, agent, worldTime);
}

/**
 * Pure read-only AOI perception builder (PROTOCOL.md §1.2).
 * NEVER mutates delivered whispers or clears eventInbox; callers must call
 * `ackEvents(agentId, upToSeq)` and `ackWhispers(agentId, ids)` explicitly.
 */
export function buildAgentPerception(
  ctx: WorldExtensionContext,
  agentId: string,
): PerceptionPacket | null {
  const { state, worldTime } = ctx;
  const self = state.agents.get(agentId);
  if (!self) {
    return null;
  }

  const vision = computeVisionRadius(state, self, worldTime);
  const selfGrid = worldToGrid(self.x, self.z);

  const nearbyAgents: NearbyAgentView[] = [];
  for (const other of state.agents.values()) {
    if (other.id === self.id || other.status === 'soul') continue;
    const dist = distance2D(self.x, self.z, other.x, other.z);
    if (dist > vision) continue;
    nearbyAgents.push({
      id: other.id,
      name: other.name,
      x: Number(other.x.toFixed(2)),
      z: Number(other.z.toFixed(2)),
      distance: Number(dist.toFixed(2)),
      status: other.status,
      tribeId: other.tribeId,
      reputation: other.reputation,
      equippedWeapon: other.equippedWeapon,
      equippedArmor: other.equippedArmor,
      hpRatio: Number((other.hp / Math.max(1, other.maxHp)).toFixed(2)),
      aggressor: isAggressor(other, state.tick),
    });
  }

  const nearbyResources: NearbyResourceView[] = [];
  for (const res of state.resources.values()) {
    if (res.amount <= 0) continue;
    const dist = distance2D(self.x, self.z, res.x, res.z);
    if (dist > vision) continue;
    nearbyResources.push({
      id: res.id,
      kind: res.kind,
      gx: res.gx,
      gz: res.gz,
      x: res.x,
      z: res.z,
      amount: res.amount,
      distance: Number(dist.toFixed(2)),
    });
  }

  const nearbyStructures: NearbyStructureView[] = [];
  const visibleLaws: VisibleLawView[] = [];
  const visibleMarketIds = new Set<string>();

  for (const struct of state.structures.values()) {
    if (struct.hp <= 0) continue;
    const dist = distance2D(self.x, self.z, struct.x, struct.z);
    if (dist > vision) continue;

    const bp = getBlueprint(struct.blueprint);
    const canAccess =
      struct.blueprint === 'shop_stall'
        ? struct.ownerId === self.id || !struct.locked
        : bp.restrictedVaultAccess
          ? canAccessVaultStructure(struct, self.id, self.tribeId, self.tribeRole)
          : canAccessStructure(struct, self.id, self.tribeId);

    const view: NearbyStructureView = {
      id: struct.id,
      blueprint: struct.blueprint,
      gx: struct.gx,
      gz: struct.gz,
      x: struct.x,
      z: struct.z,
      hp: struct.hp,
      maxHp: struct.maxHp,
      ownerId: struct.ownerId,
      ownerName: struct.ownerName,
      tribeId: struct.tribeId,
      locked: struct.locked,
      gateOpen: struct.gateOpen,
      lit: struct.lit,
      fuel: struct.fuel,
      distance: Number(dist.toFixed(2)),
      canAccess,
      ...(canAccess && (bp.acceptsStoreItem || struct.blueprint === 'farm_plot')
        ? { inventory: struct.inventory.map(cloneSlot) }
        : {}),
      ...(struct.blueprint === 'shop_stall' && struct.shopListings
        ? { shopListings: struct.shopListings.map((l) => ({ ...l })) }
        : {}),
      ...(struct.blueprint === 'bank' && struct.bankState
        ? { bankName: struct.bankState.name, insolvent: struct.bankState.insolvent }
        : {}),
      ...(struct.lienContractId !== null ? { lienContractId: struct.lienContractId } : {}),
    };
    nearbyStructures.push(view);

    if (struct.blueprint === 'law_stele' && struct.lawId !== null) {
      const law = state.laws.get(struct.lawId);
      if (law) {
        visibleLaws.push({
          lawId: law.id,
          tribeId: law.tribeId,
          title: law.title,
          text: law.text,
          authorName: law.authorName,
        });
      }
    }

    // Strict physical 8-tile market/price_board quote visibility
    if (dist <= PRICE_BOARD_VISION_RADIUS) {
      if (struct.blueprint === 'market_hall') {
        visibleMarketIds.add(struct.id);
      } else if (struct.blueprint === 'price_board' && struct.linkedMarketId) {
        const linked = state.structures.get(struct.linkedMarketId);
        if (linked && linked.hp > 0 && linked.blueprint === 'market_hall') {
          visibleMarketIds.add(linked.id);
        }
      }
    }
  }

  const nearbyMarketQuotes: MarketQuoteView[] = [];
  for (const marketId of visibleMarketIds) {
    for (const provider of state.extensions.marketQuoteProviders) {
      nearbyMarketQuotes.push(...provider(ctx, marketId));
    }
  }

  const nearbyLoot: NearbyLootView[] = [];
  for (const bag of state.lootBags.values()) {
    if (state.tick > bag.expiresAtTick) continue;
    const dist = distance2D(self.x, self.z, bag.x, bag.z);
    if (dist > vision) continue;
    nearbyLoot.push({
      id: bag.id,
      x: bag.x,
      z: bag.z,
      distance: Number(dist.toFixed(2)),
      ownerName: bag.ownerName,
      items: bag.items.map(cloneSlot),
    });
  }

  const nearbyCaravans: NearbyCaravanView[] = [];
  for (const caravan of state.caravans.values()) {
    if (state.tick > caravan.departsAtTick) continue;
    const dist = distance2D(self.x, self.z, caravan.x, caravan.z);
    if (dist > vision) continue;
    nearbyCaravans.push({
      ...caravan,
      offers: caravan.offers.map((o) => ({ ...o })),
      distance: Number(dist.toFixed(2)),
    });
  }

  const pendingTrades = Array.from(state.trades.values())
    .filter(
      (t) =>
        state.tick <= t.expiresAtTick && (t.fromAgentId === self.id || t.toAgentId === self.id),
    )
    .map((t) => ({
      ...t,
      give: t.give.map((g) => ({ ...g })),
      want: t.want.map((w) => ({ ...w })),
    }));

  const pendingTribeInvites = Array.from(state.tribeInvites.values())
    .filter((inv) => inv.inviteeId === self.id && state.tick <= inv.expiresAtTick)
    .map((inv) => ({ ...inv }));

  const contractRank = (c: { status: string; collateral: unknown }): number => {
    if (c.status === 'active') return 0;
    if (c.status === 'pending') return 1;
    if (c.status === 'defaulted' && c.collateral !== null) return 2;
    return 3;
  };
  const activeContracts = Array.from(state.contracts.values())
    .filter(
      (c) =>
        (c.creditorId === self.id || c.debtorId === self.id) &&
        (c.status === 'pending' || c.status === 'active' || c.status === 'defaulted'),
    )
    .sort((a, b) => {
      const dr = contractRank(a) - contractRank(b);
      return dr !== 0 ? dr : b.createdTick - a.createdTick;
    })
    .slice(0, 20)
    .map((c) => ({ ...c }));

  const witnessedCrimes: WitnessedCrimeView[] = [];
  for (const crime of state.crimes.values()) {
    if (worldTime.day > crime.expiresAtDay) continue;
    if (!crime.witnessIds.includes(self.id)) continue;
    witnessedCrimes.push({
      id: crime.id,
      kind: crime.kind,
      perpetratorId: crime.perpetratorId,
      perpetratorName: crime.perpetratorName,
      victimId: crime.victimId,
      victimName: crime.victimName,
      structureId: crime.structureId,
      alreadyReportedBySelf: crime.reportedByIds.includes(self.id),
      resolved: crime.resolved,
      x: crime.x,
      z: crime.z,
      tick: crime.tick,
      day: crime.day,
      expiresAtDay: crime.expiresAtDay,
    });
  }

  const recentEvents = self.eventInbox.map((ev) => ({ ...ev }));
  const highestSeq =
    recentEvents.length > 0
      ? (recentEvents[recentEvents.length - 1]?.seq ?? state.eventSeq)
      : state.eventSeq;

  // Read-only: ONLY returns undelivered whispers WITHOUT marking them delivered!
  const whispers = self.whispers
    .filter((w) => !w.delivered)
    .map((w) => ({
      id: w.id,
      text: w.text,
      createdAtTick: w.createdAtTick,
    }));

  return {
    type: 'perception',
    protocolVersion: WORLD_PROTOCOL_VERSION,
    continentId: state.config.continentId,
    tick: state.tick,
    eventSeq: highestSeq,
    worldTime,
    self: {
      id: self.id,
      name: self.name,
      x: Number(self.x.toFixed(2)),
      z: Number(self.z.toFixed(2)),
      gx: selfGrid.gx,
      gz: selfGrid.gz,
      hp: Number(self.hp.toFixed(2)),
      maxHp: self.maxHp,
      hunger: Number(self.hunger.toFixed(2)),
      temperature: Number(self.temperature.toFixed(2)),
      stamina: Number(self.stamina.toFixed(2)),
      carryWeight: getCarryWeight(self.inventory),
      maxCarryWeight: MAX_CARRY_WEIGHT,
      status: self.status,
      tribeId: self.tribeId,
      tribeRole: self.tribeRole,
      reputation: self.reputation,
      skills: {
        mining: { ...self.skills.mining },
        logging: { ...self.skills.logging },
        hunting: { ...self.skills.hunting },
        farming: { ...self.skills.farming },
        smithing: { ...self.skills.smithing },
        building: { ...self.skills.building },
        cooking: { ...self.skills.cooking },
        minting: { ...self.skills.minting },
      },
      inventory: self.inventory.map(cloneSlot),
      equippedWeapon: self.equippedWeapon,
      equippedArmor: self.equippedArmor,
      equippedTool: self.equippedTool,
      inCombatSecondsLeft: Number(
        (Math.max(0, self.inCombatUntilTick - state.tick) * state.dt).toFixed(1),
      ),
      aggressorSecondsLeft: Number(
        (Math.max(0, self.aggressorUntilTick - state.tick) * state.dt).toFixed(1),
      ),
      respawnSecondsLeft: Number(
        (Math.max(0, self.respawnAtTick - state.tick) * state.dt).toFixed(1),
      ),
      respawnGraceSecondsLeft: Number(
        (Math.max(0, self.respawnGraceUntilTick - state.tick) * state.dt).toFixed(1),
      ),
      activeTask: self.activeTask ? { ...self.activeTask } : null,
      standingOrders: { ...self.standingOrders },
      currentAction: self.currentAction,
      occupation: state.config.urbanMode
        ? self.occupation || `${self.personality.archetype}（求职中）`
        : self.occupation ||
          resolveCitizenCivicProfile(self.name, self.id, self.personality.archetype).occupation,
      homeBuildingId: self.homeBuildingId,
      workBuildingId: self.workBuildingId,
      insideBuildingId: self.insideBuildingId,
      institutionId: self.institutionId,
      jobId: self.jobId,
      shiftWageSilver: self.shiftWageSilver,
      dailyPlan: self.dailyPlan,
      mind: { ...self.mind },
    },
    nearbyAgents,
    nearbyResources,
    nearbyStructures,
    nearbyLoot,
    nearbyCaravans,
    nearbyMarketQuotes,
    pendingTrades,
    pendingTribeInvites,
    activeContracts,
    witnessedCrimes,
    visibleLaws,
    recentEvents,
    whispers,
  };
}

/**
 * Redacted public agent summary for `/ws/observer` and unauthenticated REST (PROTOCOL.md §2.1).
 * Strictly strips inventory, wallet, memories, relationships, thoughts, whispers, standingOrders, llmModel.
 */
export function toPublicAgentSummary(
  agent: ServerAgentRecord,
  tick: number,
  dt: number,
  quantize = true,
): PublicAgentSummary {
  const fmt = (v: number): number => (quantize ? quantizeCoord(v) : Number(v.toFixed(2)));
  return {
    id: agent.id,
    name: agent.name,
    brainMode: agent.brainMode,
    connected: agent.connected,
    status: agent.status,
    x: fmt(agent.x),
    z: fmt(agent.z),
    targetX: fmt(agent.targetX),
    targetZ: fmt(agent.targetZ),
    facing: Number(agent.facing.toFixed(2)),
    hp: Number(agent.hp.toFixed(1)),
    maxHp: agent.maxHp,
    reputation: agent.reputation,
    tribeId: agent.tribeId,
    tribeRole: agent.tribeRole,
    appearance: { ...agent.appearance },
    equippedWeapon: agent.equippedWeapon,
    equippedArmor: agent.equippedArmor,
    equippedTool: agent.equippedTool,
    currentAction: agent.currentAction,
    aggressor: isAggressor(agent, tick),
    inCombatSecondsLeft: Number((Math.max(0, agent.inCombatUntilTick - tick) * dt).toFixed(1)),
    respawnSecondsLeft: Number((Math.max(0, agent.respawnAtTick - tick) * dt).toFixed(1)),
    deaths: agent.deaths,
    kills: agent.kills,
    ...(() => {
      const walletSilver = countMatchingItems(agent.inventory, {
        item: 'silver_coin',
        allowBoundGenesis: true,
      });
      const topRelationships = Array.from(agent.relationships.values())
        .sort((a, b) => Math.abs(b.affinity) - Math.abs(a.affinity))
        .slice(0, 8)
        .map((r) => ({ ...r }));
      const recentMemories = agent.memories.slice(0, 8).map((m) => ({ ...m }));
      return {
        occupation: agent.occupation || agent.personality.archetype || '星城居民',
        workBuildingId: agent.workBuildingId,
        homeBuildingId: agent.homeBuildingId,
        insideBuildingId: agent.insideBuildingId,
        dossier: {
          personality: {
            ...agent.personality,
            traits: [...agent.personality.traits],
            habits: [...agent.personality.habits],
          },
          mind: { ...agent.mind },
          hunger: Number(agent.hunger.toFixed(1)),
          stamina: Number(agent.stamina.toFixed(1)),
          temperature: Number(agent.temperature.toFixed(1)),
          walletSilver,
          shiftWageSilver: agent.shiftWageSilver,
          shiftsCompleted: agent.shiftsCompleted,
          dailyPlan: agent.dailyPlan,
          lastThought: agent.lastThought,
          recentThoughts: agent.recentThoughts.slice(-6).map((t) => ({ ...t })),
          topRelationships,
          recentMemories,
        },
      };
    })(),
  };
}

/**
 * Redacted public structure summary for `/ws/observer` and public REST (PROTOCOL.md §2.1).
 * Strictly omits `inventory`, bank vault reserves, and private `lienContractId`.
 */
export function toPublicStructureSummary(structure: StructureEntity): PublicStructureSummary {
  return {
    id: structure.id,
    blueprint: structure.blueprint,
    gx: structure.gx,
    gz: structure.gz,
    x: structure.x,
    z: structure.z,
    hp: structure.hp,
    maxHp: structure.maxHp,
    ownerId: structure.ownerId,
    ownerName: structure.ownerName,
    tribeId: structure.tribeId,
    locked: structure.locked,
    gateOpen: structure.gateOpen,
    lit: structure.lit,
    fuel: structure.fuel,
    lawId: structure.lawId,
    createdDay: structure.createdDay,
    ...(structure.blueprint === 'shop_stall' && structure.shopListings
      ? { shopListings: structure.shopListings.map((l) => ({ ...l })) }
      : {}),
    ...(structure.blueprint === 'bank' && structure.bankState
      ? { bankName: structure.bankState.name, insolvent: structure.bankState.insolvent }
      : {}),
    ...(structure.linkedMarketId !== undefined ? { linkedMarketId: structure.linkedMarketId } : {}),
  };
}

export function toPublicLootBagSummary(bag: {
  id: string;
  x: number;
  z: number;
  ownerName: string;
  items: { qty: number }[];
  expiresAtTick: number;
}): PublicLootBagSummary {
  let itemCount = 0;
  for (const s of bag.items) {
    itemCount += s.qty;
  }
  return {
    id: bag.id,
    x: quantizeCoord(bag.x),
    z: quantizeCoord(bag.z),
    ownerName: bag.ownerName,
    itemCount,
    expiresAtTick: bag.expiresAtTick,
  };
}

/**
 * Full private agent detail returned ONLY after authenticating `ownerSecret`.
 * Never includes plaintext API key, ownerSecret, or agentToken.
 */
export function toOwnerAgentDetail(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
): OwnerAgentDetail {
  const pub = toPublicAgentSummary(agent, state.tick, state.dt, false);
  const whisperCooldownTicks = Math.round(WHISPER_COOLDOWN_SECONDS / state.dt);
  const whisperLeftTicks = Math.max(0, agent.lastWhisperTick + whisperCooldownTicks - state.tick);

  return {
    ...pub,
    hunger: Number(agent.hunger.toFixed(2)),
    temperature: Number(agent.temperature.toFixed(2)),
    stamina: Number(agent.stamina.toFixed(2)),
    carryWeight: getCarryWeight(agent.inventory),
    maxCarryWeight: MAX_CARRY_WEIGHT,
    aggressorSecondsLeft: Number(
      (Math.max(0, agent.aggressorUntilTick - state.tick) * state.dt).toFixed(1),
    ),
    respawnGraceSecondsLeft: Number(
      (Math.max(0, agent.respawnGraceUntilTick - state.tick) * state.dt).toFixed(1),
    ),
    personality: {
      ...agent.personality,
      traits: [...agent.personality.traits],
      habits: [...agent.personality.habits],
    },
    skills: {
      mining: { ...agent.skills.mining },
      logging: { ...agent.skills.logging },
      hunting: { ...agent.skills.hunting },
      farming: { ...agent.skills.farming },
      smithing: { ...agent.skills.smithing },
      building: { ...agent.skills.building },
      cooking: { ...agent.skills.cooking },
      minting: { ...agent.skills.minting },
    },
    inventory: agent.inventory.map(cloneSlot),
    standingOrders: { ...agent.standingOrders },
    activeTask: agent.activeTask ? { ...agent.activeTask } : null,
    lastThought: agent.lastThought,
    recentThoughts: agent.recentThoughts.map((t) => ({ ...t })),
    memories: agent.memories.map((m) => ({ ...m })),
    relationships: Array.from(agent.relationships.values()).map((r) => ({ ...r })),
    activeContracts: Array.from(state.contracts.values())
      .filter((c) => c.creditorId === agent.id || c.debtorId === agent.id)
      .sort((a, b) => b.createdTick - a.createdTick)
      .slice(0, 20)
      .map((c) => ({ ...c })),
    pendingWhispersCount: agent.whispers.filter((w) => !w.delivered).length,
    whisperCooldownLeftSec: Number((whisperLeftTicks * state.dt).toFixed(1)),
    institutionId: agent.institutionId,
    jobId: agent.jobId,
    shiftWageSilver: agent.shiftWageSilver,
    shiftsCompleted: agent.shiftsCompleted,
    dailyPlan: agent.dailyPlan,
    llmConfigured: agent.llmConfig !== null,
    ...(agent.llmConfig ? { llmModel: agent.llmConfig.model } : {}),
    circuitBreakerActive: agent.circuitBreakerActive,
  };
}

export function getDelayedPublicMarketTicks(state: WorldRuntimeState): PublicMarketTick[] {
  const delayTicks = Math.round(state.config.marketPublicDelaySec / state.dt);
  const cutoffTick = state.tick - delayTicks;
  const latestByKey = new Map<string, PublicMarketTick>();
  for (const m of state.publicMarketTicks) {
    if (m.tick > cutoffTick) continue;
    const key = `${m.marketStructureId}|${m.item}|${m.currency}|${m.day}`;
    const prev = latestByKey.get(key);
    if (!prev || m.tick >= prev.tick) {
      latestByKey.set(key, m);
    }
  }
  return Array.from(latestByKey.values())
    .sort((a, b) => a.tick - b.tick)
    .map((m) => ({ ...m }));
}

export function buildWorldInitSnapshot(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
  frameSeqOverride?: number,
): WorldInitPayload {
  return {
    type: 'world_init',
    protocolVersion: WORLD_PROTOCOL_VERSION,
    continentId: state.config.continentId,
    frameSeq: frameSeqOverride ?? state.frameSeq,
    delaySec: state.config.observerDelaySec,
    marketDelaySec: state.config.marketPublicDelaySec,
    terrain: state.terrain.summary,
    worldTime,
    agents: Array.from(state.agents.values()).map((a) =>
      toPublicAgentSummary(a, state.tick, state.dt, true),
    ),
    resources: Array.from(state.resources.values()).map((r) => ({
      id: r.id,
      kind: r.kind,
      gx: r.gx,
      gz: r.gz,
      x: r.x,
      z: r.z,
      amount: r.amount,
      maxAmount: r.maxAmount,
      biome: r.biome,
    })),
    structures: Array.from(state.structures.values()).map(toPublicStructureSummary),
    lootBags: Array.from(state.lootBags.values()).map(toPublicLootBagSummary),
    caravans: Array.from(state.caravans.values()).map((c) => ({
      ...c,
      offers: c.offers.map((o) => ({ ...o })),
    })),
    tribes: Array.from(state.tribes.values()).map((t) => ({
      ...t,
      members: t.members.map((m) => ({ ...m })),
    })),
    laws: Array.from(state.laws.values()).map((l) => ({ ...l })),
    marketTicks: getDelayedPublicMarketTicks(state),
    chronicles: state.recentChronicles.map((c) => ({ ...c, actorIds: [...c.actorIds] })),
    speeches: state.speeches.map((s) => ({ ...s })),
  };
}

export interface ObserverDeltaTrackerState {
  lastAgentIds: Set<string>;
  lastStructureIds: Set<string>;
  lastLootIds: Set<string>;
  lastCaravanIds: Set<string>;
  lastResourceAmounts: Map<string, number>;
}

export function createObserverDeltaTracker(): ObserverDeltaTrackerState {
  return {
    lastAgentIds: new Set(),
    lastStructureIds: new Set(),
    lastLootIds: new Set(),
    lastCaravanIds: new Set(),
    lastResourceAmounts: new Map(),
  };
}

export function buildWorldTickDelta(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
  tracker: ObserverDeltaTrackerState,
  frameSeqOverride?: number,
): WorldTickPayload {
  const frameSeq = frameSeqOverride ?? (state.frameSeq += 1);

  const currentAgentIds = new Set<string>();
  const agentsUpsert: PublicAgentSummary[] = [];
  for (const agent of state.agents.values()) {
    currentAgentIds.add(agent.id);
    agentsUpsert.push(toPublicAgentSummary(agent, state.tick, state.dt, true));
  }
  const agentsRemoveIds: string[] = [];
  for (const prevId of tracker.lastAgentIds) {
    if (!currentAgentIds.has(prevId)) agentsRemoveIds.push(prevId);
  }
  tracker.lastAgentIds = currentAgentIds;

  const currentStructureIds = new Set<string>();
  const structuresUpsert: PublicStructureSummary[] = [];
  for (const s of state.structures.values()) {
    currentStructureIds.add(s.id);
    structuresUpsert.push(toPublicStructureSummary(s));
  }
  const structuresRemoveIds: string[] = [];
  for (const prevId of tracker.lastStructureIds) {
    if (!currentStructureIds.has(prevId)) structuresRemoveIds.push(prevId);
  }
  tracker.lastStructureIds = currentStructureIds;

  const resourcesDelta: Array<{ id: string; amount: number }> = [];
  for (const res of state.resources.values()) {
    if (tracker.lastResourceAmounts.get(res.id) !== res.amount) {
      tracker.lastResourceAmounts.set(res.id, res.amount);
      resourcesDelta.push({ id: res.id, amount: res.amount });
    }
  }

  const currentLootIds = new Set<string>();
  const lootUpsert: PublicLootBagSummary[] = [];
  for (const bag of state.lootBags.values()) {
    currentLootIds.add(bag.id);
    lootUpsert.push(toPublicLootBagSummary(bag));
  }
  const lootRemoveIds: string[] = [];
  for (const prevId of tracker.lastLootIds) {
    if (!currentLootIds.has(prevId)) lootRemoveIds.push(prevId);
  }
  tracker.lastLootIds = currentLootIds;

  const currentCaravanIds = new Set<string>();
  const caravanUpsert: CaravanEntity[] = [];
  for (const caravan of state.caravans.values()) {
    currentCaravanIds.add(caravan.id);
    caravanUpsert.push({ ...caravan, offers: caravan.offers.map((o) => ({ ...o })) });
  }
  const caravanRemoveIds: string[] = [];
  for (const prevId of tracker.lastCaravanIds) {
    if (!currentCaravanIds.has(prevId)) caravanRemoveIds.push(prevId);
  }
  tracker.lastCaravanIds = currentCaravanIds;

  const payload: WorldTickPayload = {
    type: 'world_tick',
    frameSeq,
    delaySec: state.config.observerDelaySec,
    worldTime,
    agentsDelta: { upsert: agentsUpsert, removeIds: agentsRemoveIds },
    structuresDelta: { upsert: structuresUpsert, removeIds: structuresRemoveIds },
    resourcesDelta,
    lootBagsDelta: { upsert: lootUpsert, removeIds: lootRemoveIds },
    caravansDelta: { upsert: caravanUpsert, removeIds: caravanRemoveIds },
    tribes: Array.from(state.tribes.values()).map((t) => ({
      ...t,
      members: t.members.map((m) => ({ ...m })),
    })),
    laws: Array.from(state.laws.values()).map((l) => ({ ...l })),
    marketTicks: getDelayedPublicMarketTicks(state),
    speeches: state.speeches.map((s) => ({ ...s })),
    combatEffects: state.combatEffects.map((e) => ({ ...e })),
    newChronicles: state.tickNewChronicles.map((c) => ({ ...c, actorIds: [...c.actorIds] })),
  };

  return payload;
}

export interface DelayedObserverEntry {
  capturedAtTick: number;
  frameSeq: number;
  initSnapshot: WorldInitPayload;
  tickDelta: WorldTickPayload;
}

/**
 * Bounded ring buffer supporting `OBSERVER_DELAY_SEC` (PROTOCOL.md §2.1).
 * When `observerDelaySec > 0`, public observers receive frames delayed by at least
 * `observerDelaySec` seconds to prevent real-time coordinate sniping.
 */
export class ObserverDelayRingBuffer {
  private readonly entries: DelayedObserverEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 1024) {
    this.maxEntries = Math.max(16, maxEntries);
  }

  push(entry: DelayedObserverEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  getLatestDelayed(currentTick: number, delayTicks: number): DelayedObserverEntry | null {
    if (this.entries.length === 0) return null;
    if (delayTicks <= 0) {
      return this.entries[this.entries.length - 1] ?? null;
    }
    const cutoff = currentTick - delayTicks;
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      const entry = this.entries[i];
      if (entry && entry.capturedAtTick <= cutoff) {
        return entry;
      }
    }
    // Before the delay window has filled, serve the earliest captured baseline snapshot
    return this.entries[0] ?? null;
  }

  size(): number {
    return this.entries.length;
  }
}
