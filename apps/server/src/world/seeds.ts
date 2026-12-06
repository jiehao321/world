import {
  type AgentAppearance,
  type AgentPersonality,
  type InventorySlot,
  type StandingOrders,
} from '@world/shared';

export interface SeedCitizenSpec {
  name: string;
  appearance: AgentAppearance;
  personality: AgentPersonality;
  standingOrders: StandingOrders;
  starterItems: InventorySlot[];
  homeGx: number;
  homeGz: number;
}

/**
 * Hardcoded NPC seeding is permanently removed in v0.13.0+.
 * All Star City citizens are real autonomous LLM immigrants (`hosted_llm`) or external Agents (`external`).
 */
export const SEED_CITIZENS: readonly SeedCitizenSpec[] = [];
