import {
  ERROR_CODES,
  type ActionResult,
  type AgentAction,
  type StructureEntity,
} from '@world/shared';
import { executeBankDeposit, executeBankRedeem, onBankStructureDestroyed } from './banking.js';
import {
  executeContractClaimCollateral,
  executeContractCreate,
  executeContractFulfill,
  executeContractSign,
  onAgentDeletedContractsCleanup,
  onLienStructureDestroyed,
  stepContractPayouts,
  stepDailyContracts,
} from './contracts.js';
import { type ServerAgentRecord, type WorldExtensionContext } from './types.js';

export interface FinanceInstallTarget {
  registerActionHandler(
    actionType: AgentAction['type'],
    handler: (
      ctx: WorldExtensionContext,
      agent: ServerAgentRecord,
      action: AgentAction,
    ) => ActionResult,
  ): void;
  registerTickHook(hook: (ctx: WorldExtensionContext) => void): void;
  registerNewDayHook(hook: (ctx: WorldExtensionContext, newDay: number) => void): void;
  registerStructureDestroyedHook(
    hook: (
      ctx: WorldExtensionContext,
      structure: StructureEntity,
      attackerId: string | null,
    ) => void,
  ): void;
  registerAgentDeletedHook(
    hook: (ctx: WorldExtensionContext, agent: ServerAgentRecord) => void,
  ): void;
}

/**
 * Installs all Step 3c Finance subsystems onto a `WorldEngine` via clean extension hooks:
 * - Banking & Banknotes (`bank_deposit`, `bank_redeem`, fractional-reserve bank runs, R5 insolvency)
 * - Engine-registered Written Contracts (`contract_create`, `contract_sign`, `contract_fulfill`,
 *   `contract_claim_collateral`, daily overdue default hook, #11 P2 lien destruction fairness,
 *   and deleted-agent escrow/lien settlement)
 */
export function installFinanceSubsystem(engine: FinanceInstallTarget): void {
  engine.registerActionHandler('bank_deposit', (ctx, agent, action) => {
    if (action.type !== 'bank_deposit') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeBankDeposit(ctx, agent, action.structureId, action.coinItem, action.qty);
  });

  engine.registerActionHandler('bank_redeem', (ctx, agent, action) => {
    if (action.type !== 'bank_redeem') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeBankRedeem(ctx, agent, action.structureId, action.denomination, action.amount);
  });

  engine.registerActionHandler('contract_create', (ctx, agent, action) => {
    if (action.type !== 'contract_create') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeContractCreate(ctx, agent, {
      counterpartyId: action.counterpartyId,
      kind: action.kind,
      termsText: action.termsText,
      principalItem: action.principalItem,
      principalQty: action.principalQty,
      obligationItem: action.obligationItem,
      obligationQty: action.obligationQty,
      dueDay: action.dueDay,
      collateral: action.collateral,
    });
  });

  engine.registerActionHandler('contract_sign', (ctx, agent, action) => {
    if (action.type !== 'contract_sign') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeContractSign(ctx, agent, action.contractId);
  });

  engine.registerActionHandler('contract_fulfill', (ctx, agent, action) => {
    if (action.type !== 'contract_fulfill') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeContractFulfill(ctx, agent, action.contractId, action.payQty);
  });

  engine.registerActionHandler('contract_claim_collateral', (ctx, agent, action) => {
    if (action.type !== 'contract_claim_collateral') {
      return { ok: false, code: ERROR_CODES.INVALID_PAYLOAD, message: '动作类型不匹配。' };
    }
    return executeContractClaimCollateral(ctx, agent, action.contractId);
  });

  engine.registerTickHook((ctx) => {
    stepContractPayouts(ctx);
  });

  engine.registerNewDayHook((ctx, newDay) => {
    stepDailyContracts(ctx, newDay);
  });

  engine.registerStructureDestroyedHook((ctx, structure, attackerId) => {
    onBankStructureDestroyed(ctx, structure, attackerId);
    onLienStructureDestroyed(ctx, structure, attackerId);
  });

  engine.registerAgentDeletedHook((ctx, agent) => {
    onAgentDeletedContractsCleanup(ctx, agent);
  });
}
