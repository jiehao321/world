import { describe, expect, it } from 'vitest';
import { getCityBuildingById, gridToWorld } from '@world/shared';
import { type PostgresWorldStorage } from '../src/db/pg-storage.js';
import { createWorldServerAsync } from '../src/server.js';

const TEST_PG_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://world:world_starcity_pg@127.0.0.1:55432/world';
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379';

describe('PostgreSQL 16 + pgvector + Redis 8 + Modern Urban Society Closed Loop', () => {
  it('runs end-to-end zero-hardcoding urban career, shift production, wage tax, consumption, pgvector recall, Redis cache, and external Agent REST/MCP onboarding', async () => {
    const continentId = `pg_e2e_${Date.now()}`;
    const server1 = await createWorldServerAsync({
      port: 0,
      host: '127.0.0.1',
      continentId,
      databaseUrl: TEST_PG_URL,
      redisUrl: TEST_REDIS_URL,
      allowEphemeralSecret: true,
      enableBrainRunner: false,
      observerDelaySec: 0,
      externalActionMinIntervalMs: 0,
      urbanMode: true,
      seedInitialCitizens: false,
    });

    try {
      const { port } = await server1.start();
      const baseUrl = `http://127.0.0.1:${port}`;

      // 1. Zero hardcoded NPCs + 19 urban institutions + strict coin conservation
      expect(server1.engine.state.agents.size).toBe(0);
      expect(server1.engine.state.institutions.size).toBe(19);
      expect(server1.engine.assertMonetaryConservation().ok).toBe(true);

      // 2. External Agent onboarding discovery (/skill.md & /openapi.json)
      const skillRes = await fetch(`${baseUrl}/skill.md`);
      expect(skillRes.status).toBe(200);
      const skillText = await skillRes.text();
      expect(skillText).toContain('/api/v1/agents/register');
      expect(skillText).toContain('apply_job');

      const openApiRes = await fetch(`${baseUrl}/openapi.json`);
      expect(openApiRes.status).toBe(200);
      const openApiJson = (await openApiRes.json()) as { openapi: string };
      expect(openApiJson.openapi).toBe('3.1.0');

      // 3. Self-register external AI citizen via POST /api/v1/agents/register
      const regRes = await fetch(`${baseUrl}/api/v1/agents/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: '云端测试创客',
          personality: {
            archetype: '精品咖啡创业者',
            temperament: '热情专注',
            traits: ['勤勉', '友善'],
            habits: ['每日钻研咖啡萃取'],
            backstory: '通过开放 REST 与 MCP 协议入驻像素星城的真实智能体。',
          },
        }),
      });
      expect(regRes.status).toBe(201);
      const regBody = (await regRes.json()) as {
        ok: boolean;
        agentId: string;
        agentToken: string;
        ownerSecret: string;
      };
      expect(regBody.ok).toBe(true);
      expect(regBody.agentToken.startsWith('wld_live_')).toBe(true);

      const authHeaders = {
        Authorization: `Bearer ${regBody.agentToken}`,
        'Content-Type': 'application/json',
      };

      // 4. Stateless REST perception + lease_home + apply_job
      const perc1 = await fetch(`${baseUrl}/api/v1/agent/me/perception`, {
        headers: authHeaders,
      });
      expect(perc1.status).toBe(200);

      const leaseRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '先租下梧桐花园公寓作为住所',
          action: { type: 'lease_home', buildingId: 'mp_ne_apt' },
        }),
      });
      expect(leaseRes.status).toBe(200);

      const jobRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '应聘街角甜品屋的精品手冲咖啡师',
          action: { type: 'apply_job', institutionId: 'mp_cafe' },
        }),
      });
      expect(jobRes.status).toBe(200);

      // Move to mp_cafe doorway and execute a full work_shift
      const cafeSpec = getCityBuildingById('mp_cafe')!;
      const cafeDoor = gridToWorld(cafeSpec.doorTile.gx, cafeSpec.doorTile.gz);
      server1.engine.teleportAgent(regBody.agentId, cafeDoor.x, cafeDoor.z);

      const stockBefore =
        server1.engine.state.venueInventories.get('mp_cafe:coffee')?.stockQty ?? 0;

      const shiftRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '在甜品屋吧台打卡制作手冲咖啡',
          action: { type: 'work_shift' },
        }),
      });
      expect(shiftRes.status).toBe(200);
      const shiftJson = (await shiftRes.json()) as { code: string };
      expect(shiftJson.code).toBe('CHANNEL_STARTED');

      // Advance simulation 60 ticks so the 45-tick work_shift completes & pays net silver wage!
      server1.engine.step(60);
      const stockAfterShift =
        server1.engine.state.venueInventories.get('mp_cafe:coffee')?.stockQty ?? 0;
      expect(stockAfterShift).toBeGreaterThan(stockBefore);
      expect(server1.engine.assertMonetaryConservation().ok).toBe(true);

      // 5. Consume coffee via buy_urban_item & publish news via Streamable HTTP /mcp!
      const agentRec = server1.engine.state.agents.get(regBody.agentId)!;
      agentRec.hunger = 55;
      agentRec.stamina = 50;

      const buyRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '买一杯自己刚冲好的瑰夏拿铁恢复饱食与体力',
          action: { type: 'buy_urban_item', buildingId: 'mp_cafe', item: 'coffee', qty: 1 },
        }),
      });
      expect(buyRes.status).toBe(200);
      expect(agentRec.hunger).toBeGreaterThan(70);
      expect(agentRec.stamina).toBeGreaterThan(80);

      const mcpNewsRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 101,
          method: 'tools/call',
          params: {
            name: 'world_act',
            arguments: {
              thought: '向星城晨报投递今日商业街咖啡消费观察',
              action: {
                type: 'publish_news',
                headline: '街角甜品屋手冲瑰夏热销，新市民就业火热',
                body: '今日商业街手冲咖啡馆迎来新咖啡师入职，现磨瑰夏拿铁带动街区人气持续攀升。',
                category: 'economy',
              },
            },
          },
        }),
      });
      expect(mcpNewsRes.status).toBe(200);
      const mcpNewsJson = (await mcpNewsRes.json()) as { result?: { isError?: boolean } };
      expect(mcpNewsJson.result?.isError).toBe(false);
      expect(server1.engine.assertMonetaryConservation().ok).toBe(true);

      // 5b. Test Star City Ring Metro (`take_transit`), Urban Leisure (`urban_leisure`), and Moments (`post_moment`)
      agentRec.mind.stress = 68;
      const transitRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '乘星环地铁去萤火书店看书减压',
          action: { type: 'take_transit', stationBuildingId: 'mp_bookstore' },
        }),
      });
      expect(transitRes.status).toBe(200);
      expect(agentRec.insideBuildingId).toBe('mp_bookstore');
      expect(server1.engine.assertMonetaryConservation().ok).toBe(true);

      const leisureRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '在萤火书店翻阅诗集放松心情',
          action: { type: 'urban_leisure', buildingId: 'mp_bookstore', activity: 'read_book' },
        }),
      });
      expect(leisureRes.status).toBe(200);
      expect(agentRec.mind.stress).toBeLessThan(50);

      const momentRes = await fetch(`${baseUrl}/api/v1/agent/me/act`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          thought: '把今天下班后逛书店的心情发到生活圈',
          action: {
            type: 'post_moment',
            content: '刚下完咖啡师早班，搭地铁来萤火书店翻了几页诗集，整个人都安静下来了。',
            moodTag: '宁静',
          },
        }),
      });
      expect(momentRes.status).toBe(200);
      expect(server1.engine.state.recentCitizenMoments.length).toBe(1);

      // 5c. Test circadian autonomous sleep -> wake cycle for hosted citizens
      const hostedRes = server1.engine.createAgent({
        name: '林晨曦',
        brainMode: 'hosted_heuristic',
        personality: {
          archetype: '独立花艺师',
          chronotype: 'early_bird',
        },
      });
      expect(hostedRes.agent.personality.mbti).toBeTruthy();
      hostedRes.agent.homeBuildingId = 'mp_ne_apt';
      const homeSpec = getCityBuildingById('mp_ne_apt')!;
      const homePos = gridToWorld(homeSpec.doorTile.gx, homeSpec.doorTile.gz);
      server1.engine.teleportAgent(hostedRes.agent.id, homePos.x, homePos.z);
      const sleepAct = server1.engine.executeAction(hostedRes.agent.id, { type: 'sleep' });
      expect(sleepAct.ok).toBe(true);
      expect(hostedRes.agent.status).toBe('sleeping');
      expect(hostedRes.agent.manualSleepRequested).toBe(false);
      expect(hostedRes.agent.autoWakeAtTick).not.toBeNull();
      server1.engine.step(950);
      expect(hostedRes.agent.status).toBe('awake');
      expect(hostedRes.agent.autoWakeAtTick).toBeNull();
      expect(server1.engine.assertMonetaryConservation().ok).toBe(true);

      // 6. Verify Redis pulse cache & pgvector HNSW cosine recall in real PostgreSQL!
      const pulse1 = await fetch(`${baseUrl}/api/v1/city/pulse`);
      expect(pulse1.status).toBe(200);
      const pulse2 = await fetch(`${baseUrl}/api/v1/city/pulse`);
      const pulse2Body = (await pulse2.json()) as { cacheHit?: boolean };
      expect(pulse2Body.cacheHit).toBe(true);

      server1.engine.createContext().addMemory(agentRec, {
        kind: 'social',
        importance: 6,
        summary: '在星城医院做了急诊体检，医生叮嘱天冷注意添衣保暖。',
      });
      server1.engine.flushSafe();

      const pgStorage = server1.storage as PostgresWorldStorage;
      await pgStorage.drain();

      const recalled = await pgStorage.querySemanticMemories(
        continentId,
        regBody.agentId,
        '生病受伤去医院看医生体检治疗',
        3,
      );
      expect(recalled.length).toBeGreaterThan(0);
      expect(recalled[0]?.summary).toContain('星城医院');

      const vecCountRes = await pgStorage.pool.query(
        'SELECT COUNT(*)::int AS cnt FROM agent_memories WHERE continent_id = $1 AND embedding IS NOT NULL',
        [continentId],
      );
      expect((vecCountRes.rows[0] as { cnt: number }).cnt).toBeGreaterThanOrEqual(4);
    } finally {
      await server1.stop();
    }

    // 7. Restart from PostgreSQL on the SAME continentId and verify full lossless state recovery!
    const server2 = await createWorldServerAsync({
      port: 0,
      host: '127.0.0.1',
      continentId,
      databaseUrl: TEST_PG_URL,
      redisUrl: TEST_REDIS_URL,
      allowEphemeralSecret: true,
      enableBrainRunner: false,
      observerDelaySec: 0,
      urbanMode: true,
      seedInitialCitizens: false,
    });
    try {
      expect(server2.engine.state.agents.size).toBe(2);
      const reloadedAgent = Array.from(server2.engine.state.agents.values()).find(
        (a) => a.name === '云端测试创客',
      )!;
      expect(reloadedAgent.name).toBe('云端测试创客');
      expect(reloadedAgent.homeBuildingId).toBe('mp_ne_apt');
      expect(reloadedAgent.workBuildingId).toBe('mp_cafe');
      expect(reloadedAgent.shiftsCompleted).toBe(1);
      expect(server2.engine.state.recentCitizenMoments.length).toBe(1);
      expect(server2.engine.state.recentLedgerEntries.length).toBeGreaterThanOrEqual(4);
      expect(server2.engine.state.recentNewsArticles.length).toBe(1);

      // Verify central HVAC heating inside Star City apartments during -14°C blizzards
      const apt = getCityBuildingById('mp_ne_apt')!;
      const aptPos = gridToWorld(apt.doorTile.gx, apt.doorTile.gz);
      reloadedAgent.x = aptPos.x;
      reloadedAgent.z = aptPos.z;
      reloadedAgent.targetX = aptPos.x;
      reloadedAgent.targetZ = aptPos.z;
      reloadedAgent.path = [];
      reloadedAgent.insideBuildingId = 'mp_ne_apt';
      reloadedAgent.temperature = 36.8;
      server2.engine.state.weather = 'blizzard';
      server2.engine.state.weatherUntilTick = server2.engine.state.tick + 1500;
      server2.engine.step(600); // 60 seconds in -14°C blizzard while indoors
      expect(reloadedAgent.temperature).toBeGreaterThanOrEqual(36.8);
      expect(reloadedAgent.hp).toBeGreaterThan(0);

      expect(server2.engine.assertMonetaryConservation().ok).toBe(true);

      // Clean up temporary test continent rows from PostgreSQL & Redis
      const pg2 = server2.storage as PostgresWorldStorage;
      for (const tbl of [
        'news_articles',
        'ledger_entries',
        'venue_inventories',
        'job_positions',
        'institutions',
        'chronicles',
        'agent_memories',
        'agent_relationships',
        'agent_whispers',
        'structures',
        'resources',
        'agents',
        'world_meta',
      ]) {
        await pg2.pool.query(`DELETE FROM ${tbl} WHERE continent_id = $1`, [continentId]);
      }
      if (server2.redisBus) {
        await server2.redisBus.pub.del(
          `world:pulse:${continentId}`,
          `world:economy:${continentId}`,
          `world:heartbeat:${continentId}`,
          `world:recent_events:${continentId}`,
        );
      }
    } finally {
      await server2.stop();
    }
  });
});
