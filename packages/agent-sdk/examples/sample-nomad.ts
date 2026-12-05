/**
 * Sample external nomad agent powered by `@world/agent-sdk`.
 *
 * Usage:
 *   WORLD_WS_URL=ws://127.0.0.1:8787/ws/agent \
 *   WORLD_AGENT_TOKEN=wld_live_... \
 *   pnpm exec tsx packages/agent-sdk/examples/sample-nomad.ts
 */
import {
  INTERACT_RADIUS,
  SPEAK_RADIUS,
  type AgentAction,
  type ItemId,
  type PerceptionPacket,
} from '@world/shared';
import { WorldAgentClient } from '../src/index.js';

function countItem(packet: PerceptionPacket, item: ItemId): number {
  let qty = 0;
  for (const slot of packet.self.inventory) {
    if (slot.item === item) qty += slot.qty;
  }
  return qty;
}

function decideNomadAction(
  packet: PerceptionPacket,
  step: number,
): { action: AgentAction; thought: string } {
  const { self } = packet;

  if (self.status !== 'awake') {
    return { action: { type: 'idle', reason: '静候复苏' }, thought: '目前尚未苏醒。' };
  }

  if (self.activeTask !== null) {
    return { action: { type: 'idle', reason: '专注采集' }, thought: '等待当前引导动作完成。' };
  }

  // 1. Eat when hungry
  if (self.hunger < 50) {
    const foods: readonly ItemId[] = ['spiced_ration', 'cooked_meat', 'bread', 'berry'];
    for (const food of foods) {
      if (countItem(packet, food) > 0) {
        return { action: { type: 'eat', item: food }, thought: '先填饱肚子再赶路。' };
      }
    }
  }

  // 2. Seek warmth during night/blizzard
  if (self.temperature < 35.5 || packet.worldTime.weather === 'blizzard') {
    const fire = packet.nearbyStructures.find(
      (s) =>
        (s.blueprint === 'campfire' && s.lit && s.fuel > 0) ||
        (s.blueprint === 'shelter' && s.canAccess),
    );
    if (fire && fire.distance > 3) {
      return {
        action: { type: 'move_to', x: fire.x, z: fire.z },
        thought: '寒风刺骨，先靠火堆暖暖身子。',
      };
    }
  }

  // 3. Greet nearby travelers occasionally
  const neighbor = packet.nearbyAgents.find(
    (a) => a.status === 'awake' && a.distance <= SPEAK_RADIUS,
  );
  if (neighbor && step % 6 === 0) {
    return {
      action: {
        type: 'speak',
        targetAgentId: neighbor.id,
        message: `${neighbor.name}，荒野相逢即是缘，祝你满载而归！`,
      },
      thought: `与路过的 ${neighbor.name} 寒暄。`,
    };
  }

  // 4. Gather nearest berry bush, tree, or stone vein
  const resource = [...packet.nearbyResources]
    .filter((r) => r.amount > 0)
    .sort((a, b) => a.distance - b.distance)[0];
  if (resource && self.carryWeight < 90 && self.stamina >= 15) {
    if (resource.distance <= INTERACT_RADIUS) {
      return {
        action: { type: 'gather', resourceId: resource.id },
        thought: `采集附近的 ${resource.kind}。`,
      };
    }
    return {
      action: { type: 'move_to', x: resource.x, z: resource.z },
      thought: `向 ${resource.kind} 靠拢。`,
    };
  }

  // 5. Roam across the wilderness
  const angle = (step * 0.9) % (Math.PI * 2);
  const nextX = Math.max(-55, Math.min(55, Number((self.x + Math.cos(angle) * 10).toFixed(2))));
  const nextZ = Math.max(-55, Math.min(55, Number((self.z + Math.sin(angle) * 10).toFixed(2))));
  return {
    action: { type: 'move_to', x: nextX, z: nextZ },
    thought: '继续游历荒野寻找新的资源和营地。',
  };
}

async function main(): Promise<void> {
  const wsUrl = process.env.WORLD_WS_URL?.trim() || 'ws://127.0.0.1:8787/ws/agent';
  const token = process.env.WORLD_AGENT_TOKEN?.trim() || '';
  if (!token) {
    console.error('Please set WORLD_AGENT_TOKEN before running sample-nomad.ts');
    process.exit(1);
  }

  const client = new WorldAgentClient({ wsUrl, token });
  let step = 0;
  let acting = false;

  client.on('connected', (info) => {
    console.info(`[SampleNomad] Connected as ${info.agentId} on ${info.continentId}`);
  });

  client.on('perception', (packet) => {
    if (acting) return;
    acting = true;
    step += 1;
    const { action, thought } = decideNomadAction(packet, step);
    void client
      .act(action, thought)
      .then((res) => {
        console.info(
          `[SampleNomad] tick=${packet.tick} ${action.type} -> ${res.code} (${res.message})`,
        );
      })
      .catch((err: unknown) => {
        console.warn(
          '[SampleNomad] Action failed:',
          err instanceof Error ? err.message : String(err),
        );
      })
      .finally(() => {
        setTimeout(() => {
          acting = false;
        }, 2100);
      });
  });

  client.on('disconnected', ({ code, reason }) => {
    console.warn(`[SampleNomad] Disconnected (code=${code}, reason=${reason})`);
  });

  await client.connect();

  const stop = (): void => {
    void client.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main().catch((err: unknown) => {
  console.error('[SampleNomad] Fatal error:', err);
  process.exit(1);
});
