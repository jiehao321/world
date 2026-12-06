import {
  AGGRESSOR_DURATION_SECONDS,
  CRIME_REASON_MAX_LENGTH,
  CRIME_REP_PENALTY,
  CRIME_TTL_DAYS,
  DAILY_PAIR_TRADE_REP_CAP,
  ERROR_CODES,
  INTERACT_RADIUS,
  ITEM_META,
  LAW_TEXT_MAX_LENGTH,
  LAW_TITLE_MAX_LENGTH,
  MAX_CARRY_WEIGHT,
  MAX_PENDING_TRADES_PER_AGENT,
  MAX_STRUCTURES_PER_AGENT,
  REPUTATION_DAILY_DECAY,
  REPUTATION_MAX,
  REPUTATION_MIN,
  SPEAK_COOLDOWN_SECONDS,
  SPEAK_MAX_LENGTH,
  SPEAK_RADIUS,
  TRADE_OFFER_COOLDOWN_SECONDS,
  TRADE_TTL_SECONDS,
  TRIBE_DEFAULT_TRADE_TAX_BPS,
  TRIBE_INVITE_TTL_SECONDS,
  TRIBE_MAX_BUILD_TAX_SILVER,
  TRIBE_MAX_TRADE_TAX_BPS,
  canEditTribeInstitution,
  canKickTribeMember,
  distance2D,
  getBlueprintLeaveOwnership,
  normalizeNameForUniqueness,
  sanitizeWorldText,
  type ActionResult,
  type CrimeKind,
  type CrimeRecord,
  type InventorySlot,
  type ItemId,
  type LawEntity,
  type MemoryEntry,
  type MemoryKind,
  type TradeBundleItem,
  type TradeOfferEntity,
  type TribeEntity,
  type TribeInvite,
  type TribeRole,
  type WorldTimeState,
} from '@world/shared';
import { isBankSolvent } from './banking.js';
import {
  addSlotToInventory,
  canFitWeightDelta,
  checkBundleAvailability,
  syncEquippedPointers,
  takeMatchingItems,
} from './inventory.js';
import { applyMindImpulse } from './psychology.js';
import { computeAgentVisionRadius } from './survival.js';
import {
  type ServerAgentRecord,
  type WorldExtensionContext,
  type WorldRuntimeState,
} from './types.js';

const MAX_LONG_TERM_MEMORIES = 60;
const MEMORY_KIND_QUOTA: Partial<Record<MemoryKind, number>> = {
  observation: 15,
  social: 15,
};
const SPEECH_BUBBLE_DURATION_SEC = 7.5;
const TRIBE_COLORS = [
  '#c0392b',
  '#2980b9',
  '#27ae60',
  '#8e44ad',
  '#d35400',
  '#16a085',
  '#b7950b',
  '#2c3e50',
];

export function clampReputation(rep: number): number {
  return Math.max(REPUTATION_MIN, Math.min(REPUTATION_MAX, Math.round(rep)));
}

export function adjustAgentReputation(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  delta: number,
): void {
  const next = clampReputation(agent.reputation + delta);
  if (next !== agent.reputation) {
    agent.reputation = next;
    state.dirty.markUpsert('agents', agent.id);
  }
}

export function applyDailyReputationDecay(state: WorldRuntimeState): void {
  for (const agent of state.agents.values()) {
    if (agent.reputation > 0) {
      agent.reputation = Math.max(0, agent.reputation - REPUTATION_DAILY_DECAY);
      state.dirty.markUpsert('agents', agent.id);
    } else if (agent.reputation < 0) {
      agent.reputation = Math.min(0, agent.reputation + REPUTATION_DAILY_DECAY);
      state.dirty.markUpsert('agents', agent.id);
    }
  }
}

/**
 * Adds a long-term memory and prunes strictly by `(importance DESC, tick DESC)` with per-kind
 * quotas (eliminates the `importance * 1e5 + tick` overflow bug and prevents chat flooding).
 */
export function addLongTermMemory(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  entry: Omit<MemoryEntry, 'id' | 'tick' | 'day'>,
  day: number,
): MemoryEntry {
  const mem: MemoryEntry = {
    id: state.idGen.next('mem'),
    tick: state.tick,
    day,
    kind: entry.kind,
    importance: Math.max(1, Math.min(10, Math.round(entry.importance))),
    summary: sanitizeWorldText(entry.summary, 240),
    ...(entry.relatedAgentId ? { relatedAgentId: entry.relatedAgentId } : {}),
  };

  agent.memories.push(mem);
  pruneAgentMemories(agent);
  state.dirty.markUpsert('agentMemories', agent.id);
  return mem;
}

export function pruneAgentMemories(agent: ServerAgentRecord): void {
  // Primary sort: importance DESC, secondary tie-break: tick DESC (zero overflow!)
  agent.memories.sort((a, b) => {
    if (b.importance !== a.importance) {
      return b.importance - a.importance;
    }
    return b.tick - a.tick;
  });

  const kept: MemoryEntry[] = [];
  const kindCounts = new Map<MemoryKind, number>();

  for (const mem of agent.memories) {
    const quota = MEMORY_KIND_QUOTA[mem.kind];
    if (quota !== undefined) {
      const current = kindCounts.get(mem.kind) ?? 0;
      if (current >= quota) {
        continue;
      }
      kindCounts.set(mem.kind, current + 1);
    }
    kept.push(mem);
    if (kept.length >= MAX_LONG_TERM_MEMORIES) {
      break;
    }
  }

  agent.memories = kept;
}

export function adjustAgentRelationship(
  state: WorldRuntimeState,
  agent: ServerAgentRecord,
  targetId: string,
  targetName: string,
  delta: number,
  note: string,
): void {
  if (agent.id === targetId) return;
  const existing = agent.relationships.get(targetId);
  const nextAffinity = Math.max(-100, Math.min(100, (existing?.affinity ?? 0) + delta));
  agent.relationships.set(targetId, {
    targetAgentId: targetId,
    targetName,
    affinity: nextAffinity,
    note: sanitizeWorldText(note, 120),
    updatedTick: state.tick,
  });
  state.dirty.markUpsert('agentRelationships', agent.id);
}

/**
 * Records an authoritative engine-verified CrimeRecord with awake witnesses strictly inside
 * each witness's physical vision radius (blizzard 10 / night 11 or 15 / day 18).
 * Deduplicates repeated hits within the same incident window and escalates assault->murder
 * or siege_vandalism->vault_heist cleanly instead of stacking multi-hit reputation nukes.
 */
export function recordWitnessedCrime(
  state: WorldRuntimeState,
  worldTime: WorldTimeState,
  input: {
    kind: CrimeKind;
    perpetrator: ServerAgentRecord;
    victim: ServerAgentRecord | null;
    structureId: string | null;
    x: number;
    z: number;
    includeVictimAsWitness?: boolean;
  },
): CrimeRecord {
  const witnessSet = new Set<string>();
  if (
    input.includeVictimAsWitness &&
    input.victim &&
    input.victim.id !== input.perpetrator.id &&
    input.victim.status !== 'soul'
  ) {
    witnessSet.add(input.victim.id);
  }
  for (const candidate of state.agents.values()) {
    if (candidate.id === input.perpetrator.id) continue;
    if (candidate.status !== 'awake') continue;
    const vision = computeAgentVisionRadius(state, candidate, worldTime);
    if (distance2D(candidate.x, candidate.z, input.x, input.z) <= vision) {
      witnessSet.add(candidate.id);
    }
  }

  // Deduplicate / escalate within the same incident window (120s)
  const incidentWindowTicks = Math.round(AGGRESSOR_DURATION_SECONDS / state.dt);
  for (const existing of state.crimes.values()) {
    if (existing.resolved) continue;
    if (existing.perpetratorId !== input.perpetrator.id) continue;
    if (state.tick - existing.tick > incidentWindowTicks) continue;

    const sameTarget =
      (input.structureId !== null && existing.structureId === input.structureId) ||
      (input.structureId === null &&
        existing.structureId === null &&
        existing.victimId === (input.victim?.id ?? null));
    if (!sameTarget) continue;

    const canMergeOrEscalate =
      existing.kind === input.kind ||
      (existing.kind === 'assault' && input.kind === 'murder') ||
      (existing.kind === 'siege_vandalism' && input.kind === 'vault_heist');

    if (canMergeOrEscalate) {
      if (
        (existing.kind === 'assault' && input.kind === 'murder') ||
        (existing.kind === 'siege_vandalism' && input.kind === 'vault_heist')
      ) {
        existing.kind = input.kind;
      }
      for (const wId of witnessSet) {
        if (!existing.witnessIds.includes(wId)) {
          existing.witnessIds.push(wId);
        }
      }
      existing.tick = state.tick;
      state.dirty.markUpsert('crimes', existing.id);
      return existing;
    }
  }

  const record: CrimeRecord = {
    id: state.idGen.next('crm'),
    kind: input.kind,
    perpetratorId: input.perpetrator.id,
    perpetratorName: input.perpetrator.name,
    victimId: input.victim?.id ?? null,
    victimName: input.victim?.name ?? null,
    structureId: input.structureId,
    witnessIds: Array.from(witnessSet),
    reportedByIds: [],
    resolved: false,
    x: input.x,
    z: input.z,
    tick: state.tick,
    day: worldTime.day,
    expiresAtDay: worldTime.day + CRIME_TTL_DAYS,
  };

  state.crimes.set(record.id, record);
  state.dirty.markUpsert('crimes', record.id);
  return record;
}

export function executeReportCrime(
  ctx: WorldExtensionContext,
  reporter: ServerAgentRecord,
  crimeId: string,
  reason?: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const crime = state.crimes.get(crimeId);
  if (!crime || worldTime.day > crime.expiresAtDay) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标罪行记录不存在或已过追溯时效。',
      serverTick: state.tick,
    };
  }

  if (!crime.witnessIds.includes(reporter.id)) {
    return {
      ok: false,
      code: ERROR_CODES.CRIME_NOT_WITNESSED,
      message: '你并未亲眼目击该罪行，无权凭空举报。',
      serverTick: state.tick,
    };
  }

  if (crime.resolved || crime.reportedByIds.includes(reporter.id)) {
    return {
      ok: false,
      code: ERROR_CODES.CRIME_ALREADY_REPORTED,
      message: '该罪行记录已被举报并完成声誉结算。',
      serverTick: state.tick,
    };
  }

  crime.reportedByIds.push(reporter.id);
  crime.resolved = true;
  state.dirty.markUpsert('crimes', crime.id);

  const penalty = CRIME_REP_PENALTY[crime.kind];
  const perp = state.agents.get(crime.perpetratorId);
  if (perp) {
    ctx.adjustReputation(perp, penalty);
    ctx.pushEvent(perp, {
      kind: 'crime',
      actorId: reporter.id,
      actorName: reporter.name,
      crimeId: crime.id,
      message: `${reporter.name} 凭目击罪证举报了你的 ${crime.kind} 行为，声誉变化 ${penalty}。`,
    });
  }

  const cleanReason = reason ? sanitizeWorldText(reason, CRIME_REASON_MAX_LENGTH) : '';
  ctx.addChronicle({
    category: 'crime',
    title: `${reporter.name} 举证告发 ${crime.perpetratorName} (${crime.kind})`,
    detail: `第 ${worldTime.day} 天，目击者 ${reporter.name} 提交证据 ${crime.id}，${crime.perpetratorName} 声誉被扣除 ${Math.abs(penalty)} 点。${cleanReason ? `附言：${cleanReason}` : ''}`,
    actorIds: [reporter.id, crime.perpetratorId],
    x: crime.x,
    z: crime.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `举证成功，${crime.perpetratorName} 声誉已扣除 ${Math.abs(penalty)} 点。`,
    serverTick: state.tick,
  };
}

function syncStructureSubEntities(
  state: WorldRuntimeState,
  structure: {
    id: string;
    ownerId: string;
    tribeId: string | null;
    bankState?: { ownerId: string; tribeId: string | null } | null;
    lawId: string | null;
  },
): void {
  if (structure.bankState) {
    structure.bankState.ownerId = structure.ownerId;
    structure.bankState.tribeId = structure.tribeId;
  }
  if (structure.lawId !== null) {
    const law = state.laws.get(structure.lawId);
    if (law && law.tribeId !== structure.tribeId) {
      law.tribeId = structure.tribeId;
      state.dirty.markUpsert('laws', law.id);
    }
  }
}

function countOwnedStructures(state: WorldRuntimeState, agentId: string): number {
  let count = 0;
  for (const s of state.structures.values()) {
    if (s.hp > 0 && s.ownerId === agentId) count += 1;
  }
  return count;
}

function findTribeTransferRecipient(
  state: WorldRuntimeState,
  tribe: TribeEntity,
  preferredLeader: ServerAgentRecord,
): ServerAgentRecord | null {
  if (countOwnedStructures(state, preferredLeader.id) < MAX_STRUCTURES_PER_AGENT) {
    return preferredLeader;
  }
  // Fallback to another elder/member strictly below MAX_STRUCTURES_PER_AGENT
  const sortedMembers = [...tribe.members].sort((a, b) => {
    const rank = (r: TribeRole) => (r === 'leader' ? 0 : r === 'elder' ? 1 : 2);
    return rank(a.role) - rank(b.role);
  });
  for (const m of sortedMembers) {
    const cand = state.agents.get(m.agentId);
    if (cand && countOwnedStructures(state, cand.id) < MAX_STRUCTURES_PER_AGENT) {
      return cand;
    }
  }
  return null;
}

function reassignStructuresOnMemberDeparture(
  state: WorldRuntimeState,
  departingAgentId: string,
  tribe: TribeEntity,
  fallbackLeader: ServerAgentRecord | null,
): void {
  for (const structure of state.structures.values()) {
    if (structure.tribeId !== tribe.id) continue;

    if (fallbackLeader === null) {
      // Tribe disbanded -> clear tribeId on ALL structures, banks, and laws belonging to the tribe
      structure.tribeId = null;
      syncStructureSubEntities(state, structure);
      state.dirty.markUpsert('structures', structure.id);
      continue;
    }

    if (structure.ownerId !== departingAgentId) {
      continue;
    }

    const leaveRule = getBlueprintLeaveOwnership(structure.blueprint);
    // Personal structures OR lien-locked collateral structures NEVER transfer ownership to leader!
    if (leaveRule === 'personal' || structure.lienContractId !== null) {
      structure.tribeId = null;
      syncStructureSubEntities(state, structure);
      state.dirty.markUpsert('structures', structure.id);
      continue;
    }

    // Civic / defense / financial structures remain with the tribe ONLY if a recipient is under the 24-structure cap
    const recipient = findTribeTransferRecipient(state, tribe, fallbackLeader);
    if (recipient) {
      structure.ownerId = recipient.id;
      structure.ownerName = recipient.name;
      structure.tribeId = tribe.id;
    } else {
      // Respect MAX_STRUCTURES_PER_AGENT strictly rather than overflowing cap
      structure.tribeId = null;
    }
    syncStructureSubEntities(state, structure);
    state.dirty.markUpsert('structures', structure.id);
  }
}

export function executeCreateTribe(
  ctx: WorldExtensionContext,
  founder: ServerAgentRecord,
  rawName: string,
  rawMotto: string,
): ActionResult {
  const { state, worldTime } = ctx;
  if (founder.tribeId !== null) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '你已属于某个部落，请先退出当前部落。',
      serverTick: state.tick,
    };
  }

  const name = sanitizeWorldText(rawName, 24);
  const motto = sanitizeWorldText(rawMotto, 80);
  const norm = normalizeNameForUniqueness(name);
  if (norm.length < 2 || norm === 'genesis') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message:
        norm === 'genesis'
          ? '「GENESIS」为系统保留铸币印记，禁止用作部落名称。'
          : '部落名称清洗后长度不足 2 个字符。',
      serverTick: state.tick,
    };
  }

  for (const existing of state.tribes.values()) {
    if (normalizeNameForUniqueness(existing.name) === norm) {
      return {
        ok: false,
        code: ERROR_CODES.INVALID_PAYLOAD,
        message: `部落名称「${name}」已被占用或与现有部落过于相似。`,
        serverTick: state.tick,
      };
    }
  }

  const tribeId = state.idGen.next('trb');
  const color = TRIBE_COLORS[state.tribes.size % TRIBE_COLORS.length] ?? '#2980b9';
  const tribe: TribeEntity = {
    id: tribeId,
    name,
    motto,
    color,
    leaderId: founder.id,
    members: [{ agentId: founder.id, role: 'leader', joinedDay: worldTime.day }],
    tradeTaxBps: TRIBE_DEFAULT_TRADE_TAX_BPS,
    buildTaxSilver: 0,
    createdDay: worldTime.day,
  };

  state.tribes.set(tribeId, tribe);
  founder.tribeId = tribeId;
  founder.tribeRole = 'leader';

  // Tag founder's existing non-lien structures with the new tribe and sync bank/law records
  for (const structure of state.structures.values()) {
    if (
      structure.ownerId === founder.id &&
      structure.tribeId === null &&
      structure.lienContractId === null
    ) {
      structure.tribeId = tribeId;
      syncStructureSubEntities(state, structure);
      state.dirty.markUpsert('structures', structure.id);
    }
  }

  state.dirty.markUpsert('tribes', tribeId);
  state.dirty.markUpsert('agents', founder.id);

  ctx.addChronicle({
    category: 'tribe',
    title: `${founder.name} 创立了商会「${name}」`,
    detail: `第 ${worldTime.day} 天，${founder.name} 挂牌成立商会「${name}」，宣言：${motto.replace(/[。.]+$/u, '')}。`,
    actorIds: [founder.id],
    x: founder.x,
    z: founder.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `成功创立商会「${name}」，你已成为会长。`,
    serverTick: state.tick,
  };
}

export function executeInviteTribe(
  ctx: WorldExtensionContext,
  inviter: ServerAgentRecord,
  targetAgentId: string,
): ActionResult {
  const { state } = ctx;
  if (
    inviter.tribeId === null ||
    (inviter.tribeRole !== 'leader' && inviter.tribeRole !== 'elder')
  ) {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '只有部落首领或长老可以发出入社邀请。',
      serverTick: state.tick,
    };
  }

  const tribe = state.tribes.get(inviter.tribeId);
  if (!tribe) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '所属部落不存在。',
      serverTick: state.tick,
    };
  }

  const target = state.agents.get(targetAgentId);
  if (!target || target.id === inviter.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '邀请目标不存在。',
      serverTick: state.tick,
    };
  }
  if (target.tribeId !== null) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: `${target.name} 已经加入了其他部落。`,
      serverTick: state.tick,
    };
  }

  // Deduplicate existing invite from the same tribe to the same invitee
  for (const existing of state.tribeInvites.values()) {
    if (existing.tribeId === tribe.id && existing.inviteeId === target.id) {
      existing.expiresAtTick = state.tick + Math.round(TRIBE_INVITE_TTL_SECONDS / state.dt);
      state.dirty.markUpsert('tribeInvites', existing.id);
      return {
        ok: true,
        code: ERROR_CODES.OK,
        message: `已刷新向 ${target.name} 发出的部落邀请。`,
        serverTick: state.tick,
      };
    }
  }

  const invite: TribeInvite = {
    id: state.idGen.next('inv'),
    tribeId: tribe.id,
    tribeName: tribe.name,
    inviterId: inviter.id,
    inviterName: inviter.name,
    inviteeId: target.id,
    createdTick: state.tick,
    expiresAtTick: state.tick + Math.round(TRIBE_INVITE_TTL_SECONDS / state.dt),
  };
  state.tribeInvites.set(invite.id, invite);
  state.dirty.markUpsert('tribeInvites', invite.id);

  ctx.pushEvent(target, {
    kind: 'tribe',
    actorId: inviter.id,
    actorName: inviter.name,
    message: `${inviter.name} 邀请你加入部落「${tribe.name}」（使用 accept_invite 接受）。`,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向 ${target.name} 发送部落「${tribe.name}」邀请。`,
    serverTick: state.tick,
  };
}

export function executeAcceptInvite(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
  tribeId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  if (agent.tribeId !== null) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '你已经属于某个部落，无法重复加入。',
      serverTick: state.tick,
    };
  }

  let matchedInvite: TribeInvite | null = null;
  for (const inv of state.tribeInvites.values()) {
    if (inv.inviteeId === agent.id && inv.tribeId === tribeId && state.tick <= inv.expiresAtTick) {
      matchedInvite = inv;
      break;
    }
  }

  if (!matchedInvite) {
    return {
      ok: false,
      code: ERROR_CODES.NOT_INVITED,
      message: '未收到该部落的有效邀请，禁止强行加入。',
      serverTick: state.tick,
    };
  }

  const tribe = state.tribes.get(tribeId);
  if (!tribe) {
    state.tribeInvites.delete(matchedInvite.id);
    state.dirty.markDelete('tribeInvites', matchedInvite.id);
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '该部落已解散。',
      serverTick: state.tick,
    };
  }

  tribe.members.push({ agentId: agent.id, role: 'member', joinedDay: worldTime.day });
  agent.tribeId = tribe.id;
  agent.tribeRole = 'member';

  // Only tag joiner's pre-existing personal camp structures (NEVER hijack pre-existing personal
  // bank/boundary_stone/civic assets or bypass MAX_BOUNDARY_STONES_PER_TRIBE!)
  for (const structure of state.structures.values()) {
    if (
      structure.ownerId === agent.id &&
      structure.tribeId === null &&
      structure.lienContractId === null &&
      getBlueprintLeaveOwnership(structure.blueprint) === 'personal'
    ) {
      structure.tribeId = tribe.id;
      syncStructureSubEntities(state, structure);
      state.dirty.markUpsert('structures', structure.id);
    }
  }

  state.tribeInvites.delete(matchedInvite.id);
  state.dirty.markDelete('tribeInvites', matchedInvite.id);
  state.dirty.markUpsert('tribes', tribe.id);
  state.dirty.markUpsert('agents', agent.id);

  const inviter = state.agents.get(matchedInvite.inviterId);
  if (inviter) {
    ctx.adjustRelationship(agent, inviter.id, inviter.name, 12, `加入「${tribe.name}」同商会伙伴`);
    ctx.adjustRelationship(
      inviter,
      agent.id,
      agent.name,
      12,
      `邀请加入「${tribe.name}」同商会伙伴`,
    );
  }

  ctx.addChronicle({
    category: 'tribe',
    title: `${agent.name} 加入商会「${tribe.name}」`,
    detail: `第 ${worldTime.day} 天，${agent.name} 接受邀请正式加入商会「${tribe.name}」。`,
    actorIds: [agent.id, matchedInvite.inviterId],
    x: agent.x,
    z: agent.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `成功加入商会「${tribe.name}」。`,
    serverTick: state.tick,
  };
}

export function executeKickMember(
  ctx: WorldExtensionContext,
  actor: ServerAgentRecord,
  targetAgentId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  if (actor.tribeId === null) {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '你当前不属于任何部落。',
      serverTick: state.tick,
    };
  }

  const tribe = state.tribes.get(actor.tribeId);
  const target = state.agents.get(targetAgentId);
  if (!tribe || !target || target.tribeId !== tribe.id || target.id === actor.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标不是同部落成员。',
      serverTick: state.tick,
    };
  }

  const targetEntry = tribe.members.find((m) => m.agentId === target.id);
  if (!targetEntry || !canKickTribeMember(actor.tribeRole, targetEntry.role)) {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '你的部落职务无权踢出该成员。',
      serverTick: state.tick,
    };
  }

  tribe.members = tribe.members.filter((m) => m.agentId !== target.id);
  target.tribeId = null;
  target.tribeRole = null;

  const leader = state.agents.get(tribe.leaderId) ?? actor;
  reassignStructuresOnMemberDeparture(state, target.id, tribe, leader);

  state.dirty.markUpsert('tribes', tribe.id);
  state.dirty.markUpsert('agents', target.id);

  ctx.pushEvent(target, {
    kind: 'tribe',
    actorId: actor.id,
    actorName: actor.name,
    message: `你已被 ${actor.name} 逐出部落「${tribe.name}」。`,
  });

  ctx.addChronicle({
    category: 'tribe',
    title: `${target.name} 被移出商会「${tribe.name}」`,
    detail: `第 ${worldTime.day} 天，${actor.name} 将 ${target.name} 移出商会「${tribe.name}」。`,
    actorIds: [actor.id, target.id],
    x: actor.x,
    z: actor.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已将 ${target.name} 踢出部落「${tribe.name}」。`,
    serverTick: state.tick,
  };
}

export function executeLeaveTribe(
  ctx: WorldExtensionContext,
  agent: ServerAgentRecord,
): ActionResult {
  const { state, worldTime } = ctx;
  if (agent.tribeId === null) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '你当前不属于任何部落。',
      serverTick: state.tick,
    };
  }

  const tribe = state.tribes.get(agent.tribeId);
  agent.tribeId = null;
  agent.tribeRole = null;
  state.dirty.markUpsert('agents', agent.id);

  if (!tribe) {
    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: '已退出部落。',
      serverTick: state.tick,
    };
  }

  tribe.members = tribe.members.filter((m) => m.agentId !== agent.id);

  if (tribe.members.length === 0) {
    // Disband tribe completely: clear tribeId on ALL leftover structures & delete invites
    reassignStructuresOnMemberDeparture(state, agent.id, tribe, null);
    state.tribes.delete(tribe.id);
    state.dirty.markDelete('tribes', tribe.id);

    for (const [invId, inv] of state.tribeInvites.entries()) {
      if (inv.tribeId === tribe.id) {
        state.tribeInvites.delete(invId);
        state.dirty.markDelete('tribeInvites', invId);
      }
    }

    ctx.addChronicle({
      category: 'tribe',
      title: `商会「${tribe.name}」正式解散`,
      detail: `第 ${worldTime.day} 天，最后一名成员 ${agent.name} 离开，商会「${tribe.name}」宣告解散。`,
      actorIds: [agent.id],
      x: agent.x,
      z: agent.z,
    });

    return {
      ok: true,
      code: ERROR_CODES.OK,
      message: `你已离开并解散商会「${tribe.name}」。`,
      serverTick: state.tick,
    };
  }

  // Promote successor if leader departed: elder first, then oldest member
  if (tribe.leaderId === agent.id) {
    const elders = tribe.members.filter((m) => m.role === 'elder');
    const successor = elders[0] ?? tribe.members[0]!;
    successor.role = 'leader';
    tribe.leaderId = successor.agentId;
    const successorAgent = state.agents.get(successor.agentId);
    if (successorAgent) {
      successorAgent.tribeRole = 'leader';
      state.dirty.markUpsert('agents', successorAgent.id);
    }
  }

  const currentLeader = state.agents.get(tribe.leaderId) ?? null;
  reassignStructuresOnMemberDeparture(state, agent.id, tribe, currentLeader);
  state.dirty.markUpsert('tribes', tribe.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已退出部落「${tribe.name}」。`,
    serverTick: state.tick,
  };
}

export function executeSetTribeRole(
  ctx: WorldExtensionContext,
  actor: ServerAgentRecord,
  targetAgentId: string,
  role: TribeRole,
): ActionResult {
  const { state } = ctx;
  if (actor.tribeId === null || actor.tribeRole !== 'leader') {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '只有部落首领可以任免成员职务。',
      serverTick: state.tick,
    };
  }

  const tribe = state.tribes.get(actor.tribeId);
  const target = state.agents.get(targetAgentId);
  if (!tribe || !target || target.tribeId !== tribe.id || target.id === actor.id) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标不是同部落成员。',
      serverTick: state.tick,
    };
  }

  const entry = tribe.members.find((m) => m.agentId === target.id);
  const selfEntry = tribe.members.find((m) => m.agentId === actor.id);
  if (!entry || !selfEntry) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '成员记录异常。',
      serverTick: state.tick,
    };
  }

  if (role === 'leader') {
    selfEntry.role = 'elder';
    actor.tribeRole = 'elder';
    entry.role = 'leader';
    target.tribeRole = 'leader';
    tribe.leaderId = target.id;
    state.dirty.markUpsert('agents', actor.id);
  } else {
    entry.role = role;
    target.tribeRole = role;
  }

  state.dirty.markUpsert('tribes', tribe.id);
  state.dirty.markUpsert('agents', target.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已将 ${target.name} 的部落职务调整为 ${role}。`,
    serverTick: state.tick,
  };
}

export function executeSetTribeTax(
  ctx: WorldExtensionContext,
  actor: ServerAgentRecord,
  tradeTaxBps: number,
  buildTaxSilver: number,
): ActionResult {
  const { state } = ctx;
  if (actor.tribeId === null || (actor.tribeRole !== 'leader' && actor.tribeRole !== 'elder')) {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '只有部落首领或长老可以修改部落税率。',
      serverTick: state.tick,
    };
  }
  const tribe = state.tribes.get(actor.tribeId);
  if (!tribe) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '部落不存在。',
      serverTick: state.tick,
    };
  }

  if (
    !Number.isInteger(tradeTaxBps) ||
    tradeTaxBps < 0 ||
    tradeTaxBps > TRIBE_MAX_TRADE_TAX_BPS ||
    !Number.isInteger(buildTaxSilver) ||
    buildTaxSilver < 0 ||
    buildTaxSilver > TRIBE_MAX_BUILD_TAX_SILVER
  ) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '税率参数超出合法范围。',
      serverTick: state.tick,
    };
  }

  tribe.tradeTaxBps = tradeTaxBps;
  tribe.buildTaxSilver = buildTaxSilver;
  state.dirty.markUpsert('tribes', tribe.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已更新部落税率：交易税 ${(tradeTaxBps / 100).toFixed(1)}%，成员建造税 ${buildTaxSilver} 银。`,
    serverTick: state.tick,
  };
}

export function executeInscribeLaw(
  ctx: WorldExtensionContext,
  actor: ServerAgentRecord,
  structureId: string,
  rawTitle: string,
  rawText: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const stele = state.structures.get(structureId);
  if (!stele || stele.hp <= 0 || stele.blueprint !== 'law_stele') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '目标法典石碑不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(actor.x, actor.z, stele.x, stele.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离法典石碑过远。',
      serverTick: state.tick,
    };
  }

  if (
    !canEditTribeInstitution(actor.tribeId, actor.tribeRole, stele.tribeId, stele.ownerId, actor.id)
  ) {
    return {
      ok: false,
      code: ERROR_CODES.ROLE_FORBIDDEN,
      message: '仅部落首领/长老（或石碑所有者）可刻录法典条文。',
      serverTick: state.tick,
    };
  }

  const title = sanitizeWorldText(rawTitle, LAW_TITLE_MAX_LENGTH);
  const text = sanitizeWorldText(rawText, LAW_TEXT_MAX_LENGTH);
  if (title.length < 2 || text.length < 4) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '法典标题或正文清洗后内容过短。',
      serverTick: state.tick,
    };
  }

  let law: LawEntity;
  if (stele.lawId !== null && state.laws.has(stele.lawId)) {
    const existing = state.laws.get(stele.lawId)!;
    existing.title = title;
    existing.text = text;
    existing.authorId = actor.id;
    existing.authorName = actor.name;
    existing.updatedDay = worldTime.day;
    law = existing;
  } else {
    const lawId = state.idGen.next('law');
    law = {
      id: lawId,
      structureId: stele.id,
      tribeId: stele.tribeId,
      authorId: actor.id,
      authorName: actor.name,
      title,
      text,
      gx: stele.gx,
      gz: stele.gz,
      createdDay: worldTime.day,
      updatedDay: worldTime.day,
    };
    state.laws.set(lawId, law);
    stele.lawId = lawId;
    state.dirty.markUpsert('structures', stele.id);
  }

  state.dirty.markUpsert('laws', law.id);
  ctx.addChronicle({
    category: 'law',
    title: `${actor.name} 颁布市政法案《${title}》`,
    detail: `第 ${worldTime.day} 天，${actor.name} 在市政法案公示屏发布了《${title}》。`,
    actorIds: [actor.id],
    x: stele.x,
    z: stele.z,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已在市政法案公示屏发布《${title}》。`,
    serverTick: state.tick,
  };
}

export function executeGiveItem(
  ctx: WorldExtensionContext,
  sender: ServerAgentRecord,
  targetAgentId: string,
  item: ItemId,
  qty: number,
  slotId?: string,
): ActionResult {
  const { state } = ctx;
  if (sender.id === targetAgentId) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '禁止向自己赠送物品。',
      serverTick: state.tick,
    };
  }

  const receiver = state.agents.get(targetAgentId);
  if (!receiver || receiver.status === 'dead' || receiver.status === 'soul') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '接收目标不存在或不可交互。',
      serverTick: state.tick,
    };
  }

  if (distance2D(sender.x, sender.z, receiver.x, receiver.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '距离接收目标过远，需靠近至 3.2 格内。',
      serverTick: state.tick,
    };
  }

  if (!canFitWeightDelta(receiver.inventory, [{ item, qty }], [], MAX_CARRY_WEIGHT)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: `${receiver.name} 背包负重已满，无法接收。`,
      serverTick: state.tick,
    };
  }

  const taken = takeMatchingItems(
    sender.inventory,
    {
      item,
      slotId,
      allowBoundGenesis: false,
      activeSurvivalSec: sender.activeSurvivalSec,
    },
    qty,
  );
  if (!taken.ok) {
    return { ok: false, code: taken.code, message: taken.message, serverTick: state.tick };
  }

  const prevSenderToolSlot = sender.equippedToolSlotId;
  for (const s of taken.taken) {
    addSlotToInventory(receiver.inventory, s, state.idGen);
  }
  syncEquippedPointers(sender);
  if (
    sender.activeTask?.kind === 'gather' &&
    prevSenderToolSlot !== null &&
    sender.equippedToolSlotId !== prevSenderToolSlot
  ) {
    sender.activeTask = null;
  }

  ctx.adjustRelationship(
    receiver,
    sender.id,
    sender.name,
    5,
    `获赠 ${ITEM_META[item].name}×${qty}`,
  );
  ctx.pushEvent(receiver, {
    kind: 'trade',
    actorId: sender.id,
    actorName: sender.name,
    item,
    qty,
    message: `${sender.name} 向你移交了 ${ITEM_META[item].name}×${qty}。`,
  });

  state.dirty.markUpsert('agents', sender.id);
  state.dirty.markUpsert('agents', receiver.id);

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向 ${receiver.name} 移交 ${ITEM_META[item].name}×${qty}。`,
    serverTick: state.tick,
  };
}

export function executeTradeOffer(
  ctx: WorldExtensionContext,
  sender: ServerAgentRecord,
  targetAgentId: string,
  give: TradeBundleItem[],
  want: TradeBundleItem[],
): ActionResult {
  const { state } = ctx;
  if (sender.id === targetAgentId) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '禁止与自己发起交易。',
      serverTick: state.tick,
    };
  }

  const cooldownTicks = Math.round(TRADE_OFFER_COOLDOWN_SECONDS / state.dt);
  if (state.tick - sender.lastTradeOfferTick < cooldownTicks) {
    return {
      ok: false,
      code: ERROR_CODES.RATE_LIMITED,
      message: `交易报价冷却中（每 ${TRADE_OFFER_COOLDOWN_SECONDS} 秒最多发起 1 次）。`,
      serverTick: state.tick,
    };
  }

  let outgoingCount = 0;
  for (const existing of state.trades.values()) {
    if (existing.fromAgentId === sender.id && state.tick <= existing.expiresAtTick) {
      outgoingCount += 1;
    }
  }
  if (outgoingCount >= MAX_PENDING_TRADES_PER_AGENT) {
    return {
      ok: false,
      code: ERROR_CODES.TRADE_LIMIT,
      message: `最多同时挂起 ${MAX_PENDING_TRADES_PER_AGENT} 笔交易报价。`,
      serverTick: state.tick,
    };
  }

  const target = state.agents.get(targetAgentId);
  if (!target || target.status === 'dead' || target.status === 'soul') {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '交易目标不存在。',
      serverTick: state.tick,
    };
  }

  if (distance2D(sender.x, sender.z, target.x, target.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '面对面交易双方必须在 3.2 格范围内。',
      serverTick: state.tick,
    };
  }

  const solventNoteFilter = (entry: TradeBundleItem, slot: InventorySlot): boolean => {
    if (entry.item !== 'banknote' || entry.bankId !== undefined) return true;
    return slot.banknote !== undefined && isBankSolvent(state, slot.banknote.bankId);
  };

  const avail = checkBundleAvailability(
    sender.inventory,
    give,
    sender.activeSurvivalSec,
    solventNoteFilter,
  );
  if (!avail.ok) {
    return { ok: false, code: avail.code, message: avail.message, serverTick: state.tick };
  }

  const offer: TradeOfferEntity = {
    id: state.idGen.next('trd'),
    fromAgentId: sender.id,
    fromAgentName: sender.name,
    toAgentId: target.id,
    give: give.map((g) => ({ ...g })),
    want: want.map((w) => ({ ...w })),
    createdTick: state.tick,
    expiresAtTick: state.tick + Math.round(TRADE_TTL_SECONDS / state.dt),
  };

  sender.lastTradeOfferTick = state.tick;
  state.trades.set(offer.id, offer);
  state.dirty.markUpsert('trades', offer.id);
  state.dirty.markUpsert('agents', sender.id);

  // Deliberately non-urgent so trade offers cannot spam victim LLM token quota
  ctx.pushEvent(
    target,
    {
      kind: 'trade',
      actorId: sender.id,
      actorName: sender.name,
      tradeId: offer.id,
      message: `${sender.name} 向你发起了面对面交易报价 (${offer.id})。`,
    },
    { urgent: false },
  );

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `已向 ${target.name} 发出交易报价 (${offer.id})。`,
    serverTick: state.tick,
  };
}

export function executeTradeAccept(
  ctx: WorldExtensionContext,
  acceptor: ServerAgentRecord,
  tradeId: string,
): ActionResult {
  const { state, worldTime } = ctx;
  const offer = state.trades.get(tradeId);
  if (!offer || state.tick > offer.expiresAtTick) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '交易报价不存在或已过期。',
      serverTick: state.tick,
    };
  }

  if (offer.toAgentId !== acceptor.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '你不是该笔交易报价的接收方。',
      serverTick: state.tick,
    };
  }

  if (offer.fromAgentId === acceptor.id) {
    return {
      ok: false,
      code: ERROR_CODES.SELF_TRADE_FORBIDDEN,
      message: '禁止接受自己发出的交易报价。',
      serverTick: state.tick,
    };
  }

  const proposer = state.agents.get(offer.fromAgentId);
  if (!proposer || proposer.status === 'dead' || proposer.status === 'soul') {
    state.trades.delete(offer.id);
    state.dirty.markDelete('trades', offer.id);
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '交易发起方已不可交易。',
      serverTick: state.tick,
    };
  }

  if (distance2D(proposer.x, proposer.z, acceptor.x, acceptor.z) > INTERACT_RADIUS) {
    return {
      ok: false,
      code: ERROR_CODES.TOO_FAR,
      message: '交易交割时双方必须在 3.2 格内。',
      serverTick: state.tick,
    };
  }

  // Exclude defaulted/destroyed banknotes by default unless trade explicitly names that bankId
  const solventNoteFilter = (entry: TradeBundleItem, slot: InventorySlot): boolean => {
    if (entry.item !== 'banknote' || entry.bankId !== undefined) return true;
    return slot.banknote !== undefined && isBankSolvent(state, slot.banknote.bankId);
  };

  // Validate both sides have all unbound items and fit weight delta atomically BEFORE mutating
  const proposerAvail = checkBundleAvailability(
    proposer.inventory,
    offer.give,
    proposer.activeSurvivalSec,
    solventNoteFilter,
  );
  if (!proposerAvail.ok) {
    return {
      ok: false,
      code: proposerAvail.code,
      message: `发起方物资不足：${proposerAvail.message}`,
      serverTick: state.tick,
    };
  }

  const acceptorAvail = checkBundleAvailability(
    acceptor.inventory,
    offer.want,
    acceptor.activeSurvivalSec,
    solventNoteFilter,
  );
  if (!acceptorAvail.ok) {
    return {
      ok: false,
      code: acceptorAvail.code,
      message: `你提供的物资不足：${acceptorAvail.message}`,
      serverTick: state.tick,
    };
  }

  if (!canFitWeightDelta(proposer.inventory, offer.want, offer.give, MAX_CARRY_WEIGHT)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: `${proposer.name} 交换后将超重。`,
      serverTick: state.tick,
    };
  }
  if (!canFitWeightDelta(acceptor.inventory, offer.give, offer.want, MAX_CARRY_WEIGHT)) {
    return {
      ok: false,
      code: ERROR_CODES.OVERWEIGHT,
      message: '交换后你的背包将超重。',
      serverTick: state.tick,
    };
  }

  // Atomic bundle extraction & delivery
  const fromProposer: InventorySlot[] = [];
  for (const item of offer.give) {
    const res = takeMatchingItems(
      proposer.inventory,
      {
        item: item.item,
        mintMark: item.mintMark,
        bankId: item.bankId,
        denomination: item.denomination,
        allowBoundGenesis: false,
        activeSurvivalSec: proposer.activeSurvivalSec,
        slotPredicate: (slot) => solventNoteFilter(item, slot),
      },
      item.qty,
    );
    if (res.ok) fromProposer.push(...res.taken);
  }

  const fromAcceptor: InventorySlot[] = [];
  for (const item of offer.want) {
    const res = takeMatchingItems(
      acceptor.inventory,
      {
        item: item.item,
        mintMark: item.mintMark,
        bankId: item.bankId,
        denomination: item.denomination,
        allowBoundGenesis: false,
        activeSurvivalSec: acceptor.activeSurvivalSec,
        slotPredicate: (slot) => solventNoteFilter(item, slot),
      },
      item.qty,
    );
    if (res.ok) fromAcceptor.push(...res.taken);
  }

  const prevProposerTool = proposer.equippedToolSlotId;
  const prevAcceptorTool = acceptor.equippedToolSlotId;
  for (const slot of fromProposer) {
    addSlotToInventory(acceptor.inventory, slot, state.idGen);
  }
  for (const slot of fromAcceptor) {
    addSlotToInventory(proposer.inventory, slot, state.idGen);
  }
  syncEquippedPointers(proposer);
  syncEquippedPointers(acceptor);
  if (
    proposer.activeTask?.kind === 'gather' &&
    prevProposerTool !== null &&
    proposer.equippedToolSlotId !== prevProposerTool
  ) {
    proposer.activeTask = null;
  }
  if (
    acceptor.activeTask?.kind === 'gather' &&
    prevAcceptorTool !== null &&
    acceptor.equippedToolSlotId !== prevAcceptorTool
  ) {
    acceptor.activeTask = null;
  }

  // Daily pair reputation cap (+1 max per pair per day)
  if ((proposer.dailyTradeRepPairs[acceptor.id] ?? 0) !== worldTime.day) {
    proposer.dailyTradeRepPairs[acceptor.id] = worldTime.day;
    ctx.adjustReputation(proposer, DAILY_PAIR_TRADE_REP_CAP);
  }
  if ((acceptor.dailyTradeRepPairs[proposer.id] ?? 0) !== worldTime.day) {
    acceptor.dailyTradeRepPairs[proposer.id] = worldTime.day;
    ctx.adjustReputation(acceptor, DAILY_PAIR_TRADE_REP_CAP);
  }

  ctx.adjustRelationship(proposer, acceptor.id, acceptor.name, 4, '完成面对面交易');
  ctx.adjustRelationship(acceptor, proposer.id, proposer.name, 4, '完成面对面交易');

  state.trades.delete(offer.id);
  state.dirty.markDelete('trades', offer.id);
  state.dirty.markUpsert('agents', proposer.id);
  state.dirty.markUpsert('agents', acceptor.id);

  ctx.pushEvent(proposer, {
    kind: 'trade',
    actorId: acceptor.id,
    actorName: acceptor.name,
    tradeId: offer.id,
    message: `${acceptor.name} 接受了你的交易报价并完成交割。`,
  });

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: `与 ${proposer.name} 的交易已原子交割完成。`,
    serverTick: state.tick,
  };
}

export function executeCancelTrade(
  ctx: WorldExtensionContext,
  actor: ServerAgentRecord,
  tradeId: string,
): ActionResult {
  const { state } = ctx;
  const offer = state.trades.get(tradeId);
  if (!offer) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_TARGET,
      message: '交易报价不存在。',
      serverTick: state.tick,
    };
  }
  if (offer.fromAgentId !== actor.id && offer.toAgentId !== actor.id) {
    return {
      ok: false,
      code: ERROR_CODES.NO_PERMISSION,
      message: '只有交易发起方或接收方可以取消此报价。',
      serverTick: state.tick,
    };
  }

  state.trades.delete(offer.id);
  state.dirty.markDelete('trades', offer.id);

  const otherId = offer.fromAgentId === actor.id ? offer.toAgentId : offer.fromAgentId;
  const other = state.agents.get(otherId);
  if (other) {
    ctx.pushEvent(other, {
      kind: 'trade',
      actorId: actor.id,
      actorName: actor.name,
      tradeId: offer.id,
      message: `${actor.name} 取消了交易报价 (${offer.id})。`,
    });
  }

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: '已取消该交易报价。',
    serverTick: state.tick,
  };
}

export function executeSpeakAction(
  ctx: WorldExtensionContext,
  speaker: ServerAgentRecord,
  rawMessage: string,
  targetAgentId?: string,
): ActionResult {
  const { state } = ctx;
  const cooldownTicks = Math.max(1, Math.round(SPEAK_COOLDOWN_SECONDS / state.dt));
  if (state.tick - speaker.lastSpeakTick < cooldownTicks) {
    return {
      ok: false,
      code: ERROR_CODES.RATE_LIMITED,
      message: `发言冷却中（每 ${SPEAK_COOLDOWN_SECONDS} 秒限发言 1 次）。`,
      serverTick: state.tick,
    };
  }

  const clean = sanitizeWorldText(rawMessage, SPEAK_MAX_LENGTH);
  if (clean.length === 0) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_PAYLOAD,
      message: '发言内容不能为空。',
      serverTick: state.tick,
    };
  }

  speaker.lastSpeakTick = state.tick;
  speaker.currentAction = '交谈中';
  const speakerSocial = speaker.personality.socialStyle ?? 'ambivert';
  applyMindImpulse(speaker, {
    mood: 3,
    stress: -2,
    socialBattery: speakerSocial === 'extrovert' ? 6 : speakerSocial === 'introvert' ? -3 : 2,
  });
  state.dirty.markUpsert('agents', speaker.id);

  state.speeches.push({
    agentId: speaker.id,
    agentName: speaker.name,
    text: clean,
    tick: state.tick,
    expiresAtTick: state.tick + Math.round(SPEECH_BUBBLE_DURATION_SEC / state.dt),
  });

  // Deliver to nearby awake listeners; NEVER write ordinary chat directly into long-term memories!
  for (const listener of state.agents.values()) {
    if (listener.id === speaker.id || listener.status !== 'awake') continue;
    if (distance2D(speaker.x, speaker.z, listener.x, listener.z) > SPEAK_RADIUS) continue;

    const isDirected = targetAgentId !== undefined && targetAgentId === listener.id;
    if ((speaker.dailySocialPairs[listener.id] ?? 0) !== ctx.worldTime.day) {
      speaker.dailySocialPairs[listener.id] = ctx.worldTime.day;
      listener.dailySocialPairs[speaker.id] = ctx.worldTime.day;
      const prevSpeakerRel = speaker.relationships.get(listener.id);
      const prevListenerRel = listener.relationships.get(speaker.id);
      const curAff = prevSpeakerRel?.affinity ?? 0;
      const delta = curAff <= -25 ? -2 : isDirected ? 4 : 2;
      const topicSnippet = `聊起「${clean.slice(0, 28)}」`;
      const isGenericNote = (n?: string): boolean =>
        !n || n === '室内同场热聊' || n === '街区偶遇寒暄' || n.startsWith('聊起「');
      const speakerNote =
        curAff <= -25
          ? '言语观点激烈交锋'
          : !isGenericNote(prevSpeakerRel?.note)
            ? prevSpeakerRel!.note
            : topicSnippet;
      const listenerNote =
        curAff <= -25
          ? '言语观点激烈交锋'
          : !isGenericNote(prevListenerRel?.note)
            ? prevListenerRel!.note
            : topicSnippet;
      ctx.adjustRelationship(speaker, listener.id, listener.name, delta, speakerNote);
      ctx.adjustRelationship(listener, speaker.id, speaker.name, delta, listenerNote);
    }

    ctx.pushEvent(
      listener,
      {
        kind: 'speech',
        actorId: speaker.id,
        actorName: speaker.name,
        ...(targetAgentId ? { targetId: targetAgentId } : {}),
        message: clean,
      },
      { urgent: isDirected, shortTermSpeech: true },
    );
  }

  return {
    ok: true,
    code: ERROR_CODES.OK,
    message: '已向周围公民发言。',
    serverTick: state.tick,
  };
}
