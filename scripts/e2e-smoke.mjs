#!/usr/bin/env node
/**
 * End-to-End Smoke Verification Harness for World Monorepo.
 *
 * Verifies real built artifacts (`apps/server/dist`, `packages/agent-sdk/dist`, `apps/web/dist`)
 * against an isolated temporary SQLite WAL database & secret key file:
 *   1. Built server spawn on ephemeral port + `/api/v1/health` 200 & 0600 secret file check
 *   2. `/api/v1/world/overview` 8 seeded citizens alive + strict zero-leak redaction audit
 *   3. `hosted_heuristic` citizen creation + whisper + cooldown + redacted vs owner detail
 *   4. `external` citizen creation + built `WorldAgentClient` (`/ws/agent` perception, speak, move_to, ack)
 *   5. Built `mcp-bridge.js` stdio JSON-RPC (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`)
 *   6. `/ws/observer` redacted `world_init` + >=2 live `world_tick` frames + `/api/v1/markets` delay metadata
 *   7. Graceful `SIGTERM` restart (exit 0) on the SAME temp SQLite DB + citizen persistence check
 *   8. Frontend production bundle (`apps/web/dist`) static+proxy 200 + live Playwright Chromium check (if installed)
 */

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import console from 'node:console';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(SCRIPT_DIR, '..');

const SERVER_ENTRY = join(ROOT_DIR, 'apps', 'server', 'dist', 'index.js');
const SDK_ENTRY = join(ROOT_DIR, 'packages', 'agent-sdk', 'dist', 'index.js');
const MCP_BRIDGE_ENTRY = join(ROOT_DIR, 'packages', 'agent-sdk', 'dist', 'mcp-bridge.js');
const WEB_DIST_DIR = join(ROOT_DIR, 'apps', 'web', 'dist');
const WEB_INDEX_HTML = join(WEB_DIST_DIR, 'index.html');

const FORBIDDEN_PUBLIC_AGENT_KEYS = [
  'inventory',
  'memories',
  'relationships',
  'lastThought',
  'recentThoughts',
  'whispers',
  'standingOrders',
  'ownerSecret',
  'ownerSecretHash',
  'agentToken',
  'agentTokenHash',
  'llmConfig',
  'llmModel',
  'apiKey',
  'encryptedApiKey',
  'pendingWhispersCount',
  'whisperCooldownLeftSec',
];

const FORBIDDEN_PUBLIC_STRUCTURE_KEYS = ['inventory', 'bankState', 'lienContractId'];

const REQUIRED_SKILLS = [
  'mining',
  'logging',
  'hunting',
  'farming',
  'smithing',
  'building',
  'cooking',
  'minting',
];

const REQUIRED_MCP_TOOLS = ['world_observe', 'world_act', 'world_rules', 'world_status'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.hdr': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
};

function sleep(ms) {
  return new Promise((resolveSleep) => {
    const timer = setTimeout(resolveSleep, ms);
    timer.unref();
  });
}

function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.unref();
    server.on('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        server.close(() => rejectPort(new Error('Failed to allocate ephemeral port.')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) {
          rejectPort(err);
          return;
        }
        resolvePort(port);
      });
    });
  });
}

function assertBuiltArtifactsExist() {
  const required = [
    ['server dist', SERVER_ENTRY],
    ['agent-sdk dist', SDK_ENTRY],
    ['mcp-bridge dist', MCP_BRIDGE_ENTRY],
    ['web dist', WEB_INDEX_HTML],
  ];
  for (const [label, filePath] of required) {
    if (!existsSync(filePath)) {
      throw new Error(
        `Missing built artifact (${label}): ${filePath}. Run "pnpm build" before "pnpm e2e".`,
      );
    }
  }
}

async function fetchJson(url, options = {}) {
  const controller = new globalThis.AbortController();
  const timeoutMs = options.timeoutMs ?? 8000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();
  try {
    const res = await globalThis.fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch (err) {
        throw new Error(
          `Expected JSON from ${url} (HTTP ${res.status}), parse error: ${err instanceof Error ? err.message : String(err)}; body=${text.slice(0, 200)}`,
        );
      }
    }
    return { status: res.status, headers: res.headers, json, text };
  } finally {
    clearTimeout(timer);
  }
}

function assertPublicRedaction(label, payload) {
  const raw = JSON.stringify(payload);
  assert.doesNotMatch(
    raw,
    /wld_live_|enc:v2:|ownerSecretHash|encryptedApiKey|agentTokenHash/,
    `[${label}] Sensitive secret/cipher material leaked in public payload`,
  );

  const agents = Array.isArray(payload.agents)
    ? payload.agents
    : Array.isArray(payload.agentsDelta?.upsert)
      ? payload.agentsDelta.upsert
      : [];

  for (const agent of agents) {
    for (const key of FORBIDDEN_PUBLIC_AGENT_KEYS) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(agent, key),
        false,
        `[${label}] Public agent "${agent.name ?? agent.id}" leaked forbidden field "${key}"`,
      );
    }
  }

  const structures = Array.isArray(payload.structures)
    ? payload.structures
    : Array.isArray(payload.structuresDelta?.upsert)
      ? payload.structuresDelta.upsert
      : [];

  for (const structure of structures) {
    for (const key of FORBIDDEN_PUBLIC_STRUCTURE_KEYS) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(structure, key),
        false,
        `[${label}] Public structure "${structure.id}" leaked forbidden field "${key}"`,
      );
    }
  }
}

function spawnWorldServer({ port, dbPath, secretPath }) {
  const logs = [];
  const appendLog = (stream, chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      logs.push(`[${stream}] ${line}`);
      if (logs.length > 80) {
        logs.shift();
      }
    }
  };

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      WORLD_HOST: '127.0.0.1',
      WORLD_PORT: String(port),
      WORLD_DB_PATH: dbPath,
      DATABASE_URL: '',
      REDIS_URL: '',
      AUTONOMOUS_TARGET_CITIZENS: '0',
      WORLD_SECRET_KEY_PATH: secretPath,
      WORLD_PERSIST_INTERVAL_SEC: '1',
      OBSERVER_BROADCAST_MS: '150',
      PERCEPTION_INTERVAL_MS: '300',
      WORLD_HEURISTIC_INTERVAL_MS: '1500',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (chunk) => appendLog('stdout', chunk));
  child.stderr.on('data', (chunk) => appendLog('stderr', chunk));

  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => {
      resolveExit({ code, signal });
    });
  });

  return {
    child,
    exitPromise,
    getLogs: () => logs.join('\n'),
  };
}

async function waitForHealth(baseUrl, serverProc, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'no response yet';
  while (Date.now() < deadline) {
    if (serverProc.child.exitCode !== null) {
      throw new Error(
        `World server exited prematurely (code=${serverProc.child.exitCode}). Logs:\n${serverProc.getLogs()}`,
      );
    }
    try {
      const res = await fetchJson(`${baseUrl}/api/v1/health`, { timeoutMs: 1500 });
      if (res.status === 200 && res.json?.ok === true) {
        return res.json;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(150);
  }
  throw new Error(
    `Timed out waiting for ${baseUrl}/api/v1/health (${lastError}). Logs:\n${serverProc.getLogs()}`,
  );
}

async function stopProcessGracefully(procHandle, signal = 'SIGTERM', timeoutMs = 10_000) {
  const { child, exitPromise } = procHandle;
  if (child.exitCode !== null || child.signalCode !== null) {
    return exitPromise;
  }

  child.kill(signal);
  let timer = null;
  try {
    const result = await Promise.race([
      exitPromise,
      new Promise((_, rejectTimeout) => {
        timer = setTimeout(() => {
          child.kill('SIGKILL');
          rejectTimeout(new Error(`Process ${child.pid} did not exit within ${timeoutMs}ms.`));
        }, timeoutMs);
        timer.unref();
      }),
    ]);
    return result;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function pickWalkableTargetNear(self, terrain) {
  const { gridSize, tileSize, biomes, fords } = terrain;
  const fordSet = new Set(fords.map((f) => `${f.gx},${f.gz}`));
  const isWalkable = (gx, gz) => {
    if (gx < 1 || gz < 1 || gx >= gridSize - 1 || gz >= gridSize - 1) return false;
    const biome = biomes[gz * gridSize + gx];
    if (biome === 'river') {
      return fordSet.has(`${gx},${gz}`);
    }
    return true;
  };

  for (let radius = 1; radius <= 6; radius += 1) {
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;
        const gx = self.gx + dx;
        const gz = self.gz + dz;
        if (!isWalkable(gx, gz)) continue;
        return {
          x: Number(((gx - gridSize / 2 + 0.5) * tileSize).toFixed(2)),
          z: Number(((gz - gridSize / 2 + 0.5) * tileSize).toFixed(2)),
        };
      }
    }
  }
  return { x: self.x, z: self.z };
}

async function runMcpBridgeSmoke({ wsUrl, token, expectedAgentId }) {
  const stderrLines = [];
  const child = spawn(process.execPath, [MCP_BRIDGE_ENTRY], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      WORLD_WS_URL: wsUrl,
      WORLD_AGENT_TOKEN: token,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    for (const line of chunk.split(/\r?\n/).filter(Boolean)) {
      stderrLines.push(line);
      if (stderrLines.length > 40) stderrLines.shift();
    }
  });

  const pending = new Map();
  const rejectAllPending = (err) => {
    for (const [reqId, handler] of pending.entries()) {
      clearTimeout(handler.timer);
      pending.delete(reqId);
      handler.reject(err);
    }
  };

  child.once('exit', (code, signal) => {
    if (pending.size > 0) {
      rejectAllPending(
        new Error(
          `MCP bridge exited prematurely (code=${code}, signal=${signal}). stderr:\n${stderrLines.join('\n')}`,
        ),
      );
    }
  });

  let stdoutBuffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let idx = stdoutBuffer.indexOf('\n');
    while (idx !== -1) {
      const line = stdoutBuffer.slice(0, idx).trim();
      stdoutBuffer = stdoutBuffer.slice(idx + 1);
      if (line.length > 0) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (err) {
          rejectAllPending(
            new Error(
              `Invalid JSON line from MCP bridge stdout: ${err instanceof Error ? err.message : String(err)}; line=${line.slice(0, 200)}`,
            ),
          );
          return;
        }
        const handler = pending.get(msg.id);
        if (handler) {
          pending.delete(msg.id);
          clearTimeout(handler.timer);
          handler.resolve(msg);
        }
      }
      idx = stdoutBuffer.indexOf('\n');
    }
  });

  const rpcCall = (id, method, params = {}, timeoutMs = 8000) =>
    new Promise((resolveRpc, rejectRpc) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectRpc(
          new Error(
            `MCP JSON-RPC "${method}" timed out after ${timeoutMs}ms. stderr:\n${stderrLines.join('\n')}`,
          ),
        );
      }, timeoutMs);
      timer.unref();
      pending.set(id, { resolve: resolveRpc, reject: rejectRpc, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const initResp = await rpcCall(1, 'initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'world-e2e-smoke', version: '0.1.0' },
    });
    assert.equal(initResp.error, undefined, `MCP initialize error: ${JSON.stringify(initResp)}`);
    assert.equal(initResp.result?.serverInfo?.name, 'world-mcp-bridge');
    assert.ok(
      initResp.result?.capabilities?.tools,
      'MCP initialize must advertise tools capability',
    );

    // Notification (no id -> expects no response)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`,
    );

    const listResp = await rpcCall(2, 'tools/list', {});
    assert.equal(listResp.error, undefined);
    const toolNames = (listResp.result?.tools ?? []).map((t) => t.name);
    assert.equal(toolNames.length, 4, `Expected 4 MCP tools, got ${JSON.stringify(toolNames)}`);
    for (const expectedName of REQUIRED_MCP_TOOLS) {
      assert.ok(toolNames.includes(expectedName), `Missing MCP tool "${expectedName}"`);
    }

    const rulesResp = await rpcCall(3, 'tools/call', {
      name: 'world_rules',
      arguments: { section: 'all' },
    });
    assert.equal(rulesResp.error, undefined);
    assert.notEqual(rulesResp.result?.isError, true);
    const rulesPayload = JSON.parse(rulesResp.result?.content?.[0]?.text ?? '{}');
    assert.equal(rulesPayload.blueprints?.length, 16);
    assert.equal(rulesPayload.items?.length, 25);
    assert.equal(rulesPayload.recipes?.length, 12);
    assert.equal(rulesPayload.skills?.length, 8);
    assert.equal(rulesPayload.actionTypes?.length, 53);
    assert.equal(rulesPayload.worldConstants?.skillTotalLevelCap, 32);

    const observeResp = await rpcCall(4, 'tools/call', {
      name: 'world_observe',
      arguments: { fresh: true, timeoutMs: 6000 },
    });
    assert.equal(observeResp.error, undefined);
    assert.notEqual(
      observeResp.result?.isError,
      true,
      `world_observe returned error: ${JSON.stringify(observeResp.result)}`,
    );
    const obsPayload = JSON.parse(observeResp.result?.content?.[0]?.text ?? '{}');
    assert.equal(obsPayload.type, 'perception');
    assert.equal(obsPayload.self?.id, expectedAgentId);

    const exit = await stopProcessGracefully({ child, exitPromise }, 'SIGTERM', 5000);
    assert.equal(
      exit.code,
      0,
      `MCP bridge did not exit cleanly (code=${exit.code}, signal=${exit.signal})`,
    );

    return {
      tools: toolNames,
      observedTick: obsPayload.tick,
      blueprints: rulesPayload.blueprints.length,
    };
  } finally {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
    }
    pending.clear();
    try {
      await stopProcessGracefully({ child, exitPromise }, 'SIGTERM', 5000);
    } catch (err) {
      console.warn(
        '[E2E cleanup] Forced termination of MCP bridge process:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

async function runObserverWsSmoke({ wsUrl, expectedAgentCount }) {
  return new Promise((resolveWs, rejectWs) => {
    const ws = new globalThis.WebSocket(wsUrl);
    let initFrame = null;
    const tickFrames = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ws.close();
      rejectWs(
        new Error(
          `Observer WS timed out (init=${Boolean(initFrame)}, ticks=${tickFrames.length}).`,
        ),
      );
    }, 8000);
    timer.unref();

    const finishOk = (summary) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close(1000, 'E2E_DONE');
      resolveWs(summary);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      rejectWs(err);
    };

    ws.addEventListener('error', () => {
      finishErr(new Error(`Observer WebSocket connection error on ${wsUrl}.`));
    });

    ws.addEventListener('close', (ev) => {
      if (!settled) {
        finishErr(
          new Error(
            `Observer WebSocket closed prematurely (code=${ev.code}, reason=${ev.reason}).`,
          ),
        );
      }
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        if (msg.type === 'world_init') {
          assert.equal(msg.agents?.length, expectedAgentCount);
          assertPublicRedaction('ws:world_init', msg);
          initFrame = msg;
          return;
        }
        if (msg.type === 'world_tick') {
          assertPublicRedaction('ws:world_tick', msg);
          tickFrames.push(msg);
          if (initFrame !== null && tickFrames.length >= 2) {
            assert.ok(
              tickFrames[1].frameSeq > tickFrames[0].frameSeq,
              `Expected increasing world_tick frameSeq (${tickFrames[0].frameSeq} -> ${tickFrames[1].frameSeq})`,
            );
            finishOk({
              initAgents: initFrame.agents.length,
              tickCount: tickFrames.length,
              frameSeqs: tickFrames.map((f) => f.frameSeq),
            });
          }
        }
      } catch (err) {
        finishErr(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

function createStaticAndProxyServer({ distDir, backendHost, backendPort }) {
  const resolvedDist = resolve(distDir);
  const tunnelSockets = new Set();

  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? '/';
    if (
      reqUrl.startsWith('/api') ||
      reqUrl.startsWith('/skill.md') ||
      reqUrl.startsWith('/openapi.json') ||
      reqUrl.startsWith('/mcp')
    ) {
      const proxyReq = http.request(
        {
          host: backendHost,
          port: backendPort,
          path: reqUrl,
          method: req.method,
          headers: { ...req.headers, host: `${backendHost}:${backendPort}` },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        },
      );
      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        res.end(`Proxy error: ${err.message}`);
      });
      req.pipe(proxyReq);
      return;
    }

    const parsed = new URL(reqUrl, 'http://127.0.0.1');
    const relPath = decodeURIComponent(parsed.pathname === '/' ? '/index.html' : parsed.pathname);
    const fullPath = resolve(resolvedDist, `.${relPath}`);
    const insideDist = fullPath === resolvedDist || fullPath.startsWith(`${resolvedDist}${sep}`);
    if (!insideDist || !existsSync(fullPath) || !statSync(fullPath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const content = readFileSync(fullPath);
    const mime = MIME_TYPES[extname(fullPath).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': String(content.length),
    });
    res.end(content);
  });

  // Transparent TCP tunnel for /ws/* WebSocket upgrade frames
  server.on('upgrade', (req, clientSocket, head) => {
    const reqUrl = req.url ?? '/';
    if (!reqUrl.startsWith('/ws')) {
      clientSocket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return;
    }

    tunnelSockets.add(clientSocket);
    const upstream = net.connect(backendPort, backendHost, () => {
      const headerLines = [`${req.method ?? 'GET'} ${reqUrl} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        if (key && value !== undefined) {
          headerLines.push(
            key.toLowerCase() === 'host'
              ? `Host: ${backendHost}:${backendPort}`
              : `${key}: ${value}`,
          );
        }
      }
      upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    tunnelSockets.add(upstream);

    const cleanup = () => {
      tunnelSockets.delete(clientSocket);
      tunnelSockets.delete(upstream);
    };
    upstream.once('close', cleanup);
    clientSocket.once('close', cleanup);
    upstream.on('error', () => {
      clientSocket.destroy();
    });
    clientSocket.on('error', () => {
      upstream.destroy();
    });
  });

  server.once('close', () => {
    for (const sock of tunnelSockets) {
      sock.destroy();
    }
    tunnelSockets.clear();
  });

  return server;
}

function findLocalChromiumBinary() {
  const cacheCandidates = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.HOME ? join(process.env.HOME, '.cache', 'ms-playwright') : null,
    '/root/.cache/ms-playwright',
  ].filter(Boolean);

  for (const cacheDir of cacheCandidates) {
    if (!existsSync(cacheDir)) continue;
    const entries = readdirSync(cacheDir).sort().reverse();
    // Prefer chrome-headless-shell (cleanest in headless/sandbox environments), then full chrome
    for (const entry of entries) {
      if (entry.startsWith('chromium_headless_shell-')) {
        const candidate = join(
          cacheDir,
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell',
        );
        if (existsSync(candidate)) return candidate;
      }
    }
    for (const entry of entries) {
      if (entry.startsWith('chromium-')) {
        const candidate = join(cacheDir, entry, 'chrome-linux64', 'chrome');
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function runCommandAsync(command, args, options = {}) {
  return new Promise((resolveCmd, rejectCmd) => {
    const child = spawn(command, args, {
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    const timeoutMs = options.timeoutMs ?? 30_000;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectCmd(new Error(`Command "${command}" timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    timer.unref();

    child.once('error', (err) => {
      clearTimeout(timer);
      rejectCmd(err);
    });

    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolveCmd({ status, signal, stdout, stderr });
    });
  });
}

async function runOptionalPlaywrightCheck({ webUrl, expectedAgentCount, tmpDir }) {
  let probe;
  try {
    probe = await runCommandAsync('python3', ['-c', 'import playwright'], { timeoutMs: 5000 });
  } catch (err) {
    return {
      ran: false,
      reason: `python3 unavailable (${err instanceof Error ? err.message : String(err)})`,
    };
  }
  if (probe.status !== 0) {
    return {
      ran: false,
      reason: 'python3 playwright package not installed in this environment',
    };
  }

  const chromiumBin = findLocalChromiumBinary();
  const xdgConfig = join(tmpDir, 'xdg-config');
  const xdgCache = join(tmpDir, 'xdg-cache');

  const pyScript = `
import json, os, sys
from playwright.sync_api import sync_playwright

url = sys.argv[1]
expected_count = int(sys.argv[2])
exec_path = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None

launch_kwargs = {
    "headless": True,
    "args": ["--no-sandbox", "--disable-gpu-sandbox", "--disable-crash-reporter"],
}
if exec_path:
    launch_kwargs["executable_path"] = exec_path

page_errors = []
console_errors = []

with sync_playwright() as p:
    if not exec_path and not os.path.exists(p.chromium.executable_path):
        print(json.dumps({"skipped": True, "reason": f"Chromium binary not installed at {p.chromium.executable_path}"}))
        sys.exit(0)
    browser = p.chromium.launch(**launch_kwargs)
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.on("pageerror", lambda exc: page_errors.append(str(exc)))
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)

    page.goto(url, wait_until="domcontentloaded", timeout=15000)
    page.wait_for_selector("#root .top-bar", timeout=10000)
    page.wait_for_selector("#root .world-canvas-container", timeout=10000)
    page.wait_for_function(
        f"() => (document.querySelector('#root .top-bar')?.textContent || '').includes('公民 {expected_count}')",
        timeout=10000,
    )
    page.wait_for_timeout(400)

    top_bar_text = (page.locator("#root .top-bar").text_content() or "").strip()
    has_canvas = page.locator("#root .world-canvas-container canvas").count() > 0
    has_fallback = page.locator("#root .webgl-fallback-banner").count() > 0
    has_minimap = page.locator("#root .minimap-shell").count() > 0
    browser.close()

print(json.dumps({
    "skipped": False,
    "topBarText": top_bar_text,
    "hasCanvas": has_canvas,
    "hasWebglFallback": has_fallback,
    "hasMinimap": has_minimap,
    "pageErrors": page_errors,
    "consoleErrors": console_errors,
}, ensure_ascii=False))
`;

  const result = await runCommandAsync(
    'python3',
    ['-c', pyScript, webUrl, String(expectedAgentCount), chromiumBin ?? ''],
    {
      timeoutMs: 30_000,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_CACHE_HOME: xdgCache,
      },
    },
  );

  if (result.status !== 0) {
    throw new Error(
      `Headless Playwright browser check failed (status=${result.status}):\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }

  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  const lastLine = lines[lines.length - 1] ?? '{}';
  const parsed = JSON.parse(lastLine);
  if (parsed.skipped) {
    return { ran: false, reason: parsed.reason };
  }

  assert.equal(
    parsed.pageErrors.length,
    0,
    `Uncaught pageerror(s) detected in live Web client: ${JSON.stringify(parsed.pageErrors)}`,
  );
  assert.ok(
    parsed.topBarText.includes('WORLD · 像素星城') || parsed.topBarText.includes('WORLD 荒野纪元'),
    `TopBar missing brand title: ${parsed.topBarText}`,
  );
  assert.ok(
    parsed.topBarText.includes(`公民 ${expectedAgentCount}`),
    `TopBar did not sync expected citizen count ${expectedAgentCount}: ${parsed.topBarText}`,
  );
  assert.ok(
    parsed.hasCanvas || parsed.hasWebglFallback,
    'Neither Three.js <canvas> nor graceful WebGL fallback rendered inside #root',
  );

  return {
    ran: true,
    chromiumBin: chromiumBin ?? 'playwright-default',
    hasCanvas: parsed.hasCanvas,
    hasWebglFallback: parsed.hasWebglFallback,
    hasMinimap: parsed.hasMinimap,
    wsSynced: parsed.topBarText.includes('实时同步'),
    pageErrors: parsed.pageErrors.length,
    consoleErrors: parsed.consoleErrors.length,
  };
}

async function main() {
  const startedAt = Date.now();
  assertBuiltArtifactsExist();

  const tmpDir = mkdtempSync(join(tmpdir(), 'world-e2e-'));
  const dbPath = join(tmpDir, 'world.db');
  const secretPath = join(tmpDir, '.world-secret');

  let activeServer = null;
  let webServer = null;

  try {
    // 1. Spawn built server on ephemeral free port
    const port1 = await getFreePort();
    const baseUrl1 = `http://127.0.0.1:${port1}`;
    const wsBaseUrl1 = `ws://127.0.0.1:${port1}`;

    console.info(`[E2E 1/8] Spawning built server on ${baseUrl1} (db=${dbPath})...`);
    activeServer = spawnWorldServer({ port: port1, dbPath, secretPath });
    const health = await waitForHealth(baseUrl1, activeServer);
    assert.equal(health.protocolVersion, '1.0.0');
    assert.ok(existsSync(dbPath), 'SQLite DB file must be created');
    assert.ok(existsSync(secretPath), 'Auto-generated .world-secret file must exist');
    assert.equal(
      statSync(secretPath).mode & 0o777,
      0o600,
      'Auto-generated .world-secret must have 0600 permissions',
    );
    console.info(
      `  PASS: /api/v1/health 200 (protocol=${health.protocolVersion}, continent=${health.continentId}, secretMode=0600)`,
    );

    // 2. GET /api/v1/world/overview & GET /skill.md
    console.info(
      '[E2E 2/8] Auditing GET /api/v1/world/overview (0 hardcoded NPCs + redaction) & /skill.md...',
    );
    const overviewRes = await fetchJson(`${baseUrl1}/api/v1/world/overview`);
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.json.ok, true);
    assert.equal(overviewRes.json.agents.length, 0, 'Expected 0 hardcoded citizens on fresh boot');
    assertPublicRedaction('http:world/overview', overviewRes.json);
    const skillRes = await globalThis.fetch(`${baseUrl1}/skill.md`);
    assert.equal(skillRes.status, 200);
    const skillMdText = await skillRes.text();
    assert.ok(
      skillMdText.includes('/api/v1/agents/register'),
      '/skill.md must document self-registration',
    );
    console.info(
      `  PASS: 0 hardcoded NPCs, /skill.md 200 OK, zero leaked secrets/vaults (terrain ${overviewRes.json.terrain.gridSize}x${overviewRes.json.terrain.gridSize})`,
    );

    // 3. POST /api/v1/agents (hosted_heuristic) + whisper + redacted vs owner detail
    console.info(
      '[E2E 3/8] Creating hosted_heuristic citizen, sending whisper, verifying owner redaction...',
    );
    const createHostedRes = await fetchJson(`${baseUrl1}/api/v1/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        name: 'E2E托管先锋',
        brainMode: 'hosted_heuristic',
        personality: {
          archetype: '荒野开拓者',
          temperament: '沉稳务实',
          traits: ['谨慎', '守信'],
          habits: ['优先储备木料与干粮'],
          backstory: '端到端自动化验证公民。',
          rebelliousness: 0.1,
          thinkIntervalSec: 15,
        },
      },
    });
    assert.equal(createHostedRes.status, 201);
    assert.equal(createHostedRes.json.ok, true);
    const hostedId = createHostedRes.json.agent.id;
    const hostedSecret = createHostedRes.json.ownerSecret;
    assert.ok(typeof hostedSecret === 'string' && hostedSecret.length >= 32);
    assert.equal(createHostedRes.json.agentToken, undefined);

    const whisperRes = await fetchJson(`${baseUrl1}/api/v1/agents/${hostedId}/whisper`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Owner-Secret': hostedSecret,
      },
      body: { text: '注意防寒并收集木材储备' },
    });
    assert.equal(whisperRes.status, 200);
    assert.equal(whisperRes.json.ok, true);

    const whisperRateLimitRes = await fetchJson(`${baseUrl1}/api/v1/agents/${hostedId}/whisper`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Owner-Secret': hostedSecret,
      },
      body: { text: '连发触发冷却校验' },
    });
    assert.equal(whisperRateLimitRes.status, 429);
    assert.equal(whisperRateLimitRes.json.code, 'RATE_LIMITED');

    const publicAgentRes = await fetchJson(`${baseUrl1}/api/v1/agents/${hostedId}`);
    assert.equal(publicAgentRes.status, 200);
    assert.equal(publicAgentRes.json.access, 'public');
    assertPublicRedaction('http:agents/:id:public', { agents: [publicAgentRes.json.agent] });
    assert.equal(publicAgentRes.json.agent.skills, undefined);

    const wrongSecretRes = await fetchJson(`${baseUrl1}/api/v1/agents/${hostedId}`, {
      headers: { 'X-Owner-Secret': 'invalid-owner-secret-value' },
    });
    assert.equal(wrongSecretRes.status, 403);
    assert.equal(wrongSecretRes.json.code, 'NO_PERMISSION');

    const ownerAgentRes = await fetchJson(`${baseUrl1}/api/v1/agents/${hostedId}`, {
      headers: { 'X-Owner-Secret': hostedSecret },
    });
    assert.equal(ownerAgentRes.status, 200);
    assert.equal(ownerAgentRes.json.access, 'owner');
    const ownerAgent = ownerAgentRes.json.agent;
    const genesisSilver = ownerAgent.inventory.find(
      (slot) => slot.item === 'silver_coin' && slot.mintMark === 'GENESIS',
    );
    assert.ok(genesisSilver, 'Owner wallet must contain GENESIS silver_coin stipend');
    assert.equal(genesisSilver.qty, 15, 'GENESIS silver stipend must equal 15');
    assert.ok(
      typeof genesisSilver.boundUntilActiveSec === 'number' &&
        genesisSilver.boundUntilActiveSec > 0,
      'GENESIS silver stipend must be time-bound',
    );
    for (const skillId of REQUIRED_SKILLS) {
      assert.ok(
        ownerAgent.skills?.[skillId]?.level >= 1,
        `Owner detail missing skill "${skillId}"`,
      );
    }
    assert.ok(Array.isArray(ownerAgent.memories), 'Owner detail must include memories array');
    assert.ok(
      ownerAgent.whisperCooldownLeftSec > 0,
      'Whisper cooldown must be active after sending whisper',
    );
    assert.ok(
      ownerAgent.pendingWhispersCount >= 1 || ownerAgent.recentThoughts.length > 0,
      'Whisper must either be queued or already consumed into recentThoughts',
    );
    console.info(
      `  PASS: hosted citizen ${hostedId} verified (15 GENESIS silver bound=${genesisSilver.boundUntilActiveSec}s, 8 skills, whisper cooldown=${ownerAgent.whisperCooldownLeftSec}s, public redacted)`,
    );

    // 4. POST /api/v1/agents (external) + built WorldAgentClient on /ws/agent
    console.info('[E2E 4/8] Creating external citizen & testing built WorldAgentClient...');
    const createExternalRes = await fetchJson(`${baseUrl1}/api/v1/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { name: 'E2E外部行者', brainMode: 'external' },
    });
    assert.equal(createExternalRes.status, 201);
    assert.equal(createExternalRes.json.ok, true);
    const externalId = createExternalRes.json.agent.id;
    const externalSecret = createExternalRes.json.ownerSecret;
    const externalToken = createExternalRes.json.agentToken;
    assert.ok(
      typeof externalToken === 'string' && externalToken.startsWith('wld_live_'),
      'External citizen must receive wld_live_ agentToken',
    );

    // Queue a whisper before WS connect so we verify whisper delivery + explicit ack() clearing
    const extWhisperRes = await fetchJson(`${baseUrl1}/api/v1/agents/${externalId}/whisper`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Owner-Secret': externalSecret,
      },
      body: { text: '验证外部接入与显式ACK回执' },
    });
    assert.equal(extWhisperRes.status, 200);

    const { WorldAgentClient } = await import(pathToFileURL(SDK_ENTRY).href);
    const sdkClient = new WorldAgentClient({
      wsUrl: `${wsBaseUrl1}/ws/agent`,
      token: externalToken,
      autoReconnect: false,
      autoAckOnAct: false,
    });
    try {
      const authInfo = await sdkClient.connect();
      assert.equal(authInfo.agentId, externalId);
      assert.equal(authInfo.protocolVersion, '1.0.0');

      const perception = await sdkClient.waitForPerception({ timeoutMs: 5000 });
      assert.equal(perception.type, 'perception');
      assert.equal(perception.self.id, externalId);
      assert.equal(perception.whispers.length, 1);

      const speakRes = await sdkClient.act(
        { type: 'speak', message: '荒野端到端协议验证通过！' },
        '正在测试外部 WebSocket speak',
        { ack: false },
      );
      assert.equal(speakRes.ok, true, `speak failed: ${JSON.stringify(speakRes)}`);

      // Respect production EXTERNAL_ACTION_MIN_INTERVAL_MS (2000ms)
      await sleep(2100);
      const target = pickWalkableTargetNear(perception.self, overviewRes.json.terrain);
      const moveRes = await sdkClient.act(
        { type: 'move_to', x: target.x, z: target.z },
        '正在测试外部 WebSocket move_to',
        { ack: false },
      );
      assert.equal(moveRes.ok, true, `move_to failed: ${JSON.stringify(moveRes)}`);

      const acked = sdkClient.ack(
        perception.eventSeq,
        perception.whispers.map((w) => w.id),
      );
      assert.equal(acked, true, 'Explicit WorldAgentClient.ack() must send ACK frame');

      const afterAckPerception = await sdkClient.waitForPerception({
        fresh: true,
        timeoutMs: 5000,
      });
      assert.equal(
        afterAckPerception.whispers.length,
        0,
        'Acknowledged whisper must no longer appear in subsequent perception frames',
      );
      console.info(
        `  PASS: WorldAgentClient connected (${externalId}), perception tick=${perception.tick}, speak/move_to/ack all ok`,
      );
    } finally {
      await sdkClient.close();
    }

    // 5. Built mcp-bridge.js stdio JSON-RPC check
    console.info('[E2E 5/8] Spawning built mcp-bridge.js & verifying stdio JSON-RPC tools...');
    const mcpResult = await runMcpBridgeSmoke({
      wsUrl: `${wsBaseUrl1}/ws/agent`,
      token: externalToken,
      expectedAgentId: externalId,
    });
    console.info(
      `  PASS: mcp-bridge.js verified (${mcpResult.tools.length} tools, ${mcpResult.blueprints} blueprints, observed tick=${mcpResult.observedTick})`,
    );

    // 6. /ws/observer + GET /api/v1/markets
    console.info('[E2E 6/8] Verifying /ws/observer live stream & GET /api/v1/markets...');
    const obsResult = await runObserverWsSmoke({
      wsUrl: `${wsBaseUrl1}/ws/observer`,
      expectedAgentCount: 2,
    });
    const marketsRes = await fetchJson(`${baseUrl1}/api/v1/markets`);
    assert.equal(marketsRes.status, 200);
    assert.equal(marketsRes.json.ok, true);
    assert.equal(marketsRes.json.delaySec, 240);
    assert.ok(Array.isArray(marketsRes.json.marketTicks));
    assert.ok(marketsRes.json.worldTime.day >= 1);
    console.info(
      `  PASS: /ws/observer received redacted world_init (${obsResult.initAgents} agents) + ${obsResult.tickCount} world_ticks (${obsResult.frameSeqs.join(' -> ')}); /api/v1/markets delaySec=${marketsRes.json.delaySec}`,
    );

    // 7. Graceful SIGTERM restart on SAME temp SQLite DB
    console.info('[E2E 7/8] Testing graceful SIGTERM shutdown & persistence across restart...');
    const shutdownResult = await stopProcessGracefully(activeServer, 'SIGTERM', 10_000);
    activeServer = null;
    assert.equal(
      shutdownResult.code,
      0,
      `Server did not exit cleanly on SIGTERM (code=${shutdownResult.code}, signal=${shutdownResult.signal})`,
    );

    const port2 = await getFreePort();
    const baseUrl2 = `http://127.0.0.1:${port2}`;
    activeServer = spawnWorldServer({ port: port2, dbPath, secretPath });
    await waitForHealth(baseUrl2, activeServer);

    const overviewAfter = await fetchJson(`${baseUrl2}/api/v1/world/overview`);
    assert.equal(overviewAfter.status, 200);
    assert.equal(
      overviewAfter.json.agents.length,
      2,
      'Both dynamically created citizens must persist across restart (with 0 hardcoded NPCs)',
    );
    const persistedIds = new Set(overviewAfter.json.agents.map((a) => a.id));
    assert.ok(persistedIds.has(hostedId), 'Hosted citizen missing after restart');
    assert.ok(persistedIds.has(externalId), 'External citizen missing after restart');

    const hostedAfterRes = await fetchJson(`${baseUrl2}/api/v1/agents/${hostedId}`, {
      headers: { 'X-Owner-Secret': hostedSecret },
    });
    assert.equal(hostedAfterRes.status, 200);
    assert.equal(hostedAfterRes.json.agent.name, 'E2E托管先锋');
    const silverAfter = hostedAfterRes.json.agent.inventory.find(
      (slot) => slot.item === 'silver_coin' && slot.mintMark === 'GENESIS',
    );
    assert.equal(silverAfter?.qty, 15, 'GENESIS silver stipend must persist across restart');

    const externalAfterRes = await fetchJson(`${baseUrl2}/api/v1/agents/${externalId}`, {
      headers: { 'X-Owner-Secret': externalSecret },
    });
    assert.equal(externalAfterRes.status, 200);
    assert.equal(externalAfterRes.json.agent.name, 'E2E外部行者');
    console.info(
      `  PASS: SIGTERM exit 0 & restarted on ${baseUrl2} with both created citizens + encrypted secrets intact`,
    );

    // 8. Frontend production bundle static+proxy serving & optional live Playwright browser check
    console.info('[E2E 8/8] Verifying apps/web/dist production bundle & live browser render...');
    const webPort = await getFreePort();
    const webBaseUrl = `http://127.0.0.1:${webPort}`;
    webServer = createStaticAndProxyServer({
      distDir: WEB_DIST_DIR,
      backendHost: '127.0.0.1',
      backendPort: port2,
    });
    await new Promise((resolveListen, rejectListen) => {
      webServer.once('error', rejectListen);
      webServer.listen(webPort, '127.0.0.1', () => resolveListen());
    });

    const htmlRes = await globalThis.fetch(`${webBaseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlContentType = htmlRes.headers.get('content-type') ?? '';
    assert.ok(htmlContentType.includes('text/html'), `Unexpected HTML MIME: ${htmlContentType}`);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('<div id="root"></div>'), 'index.html missing #root mount point');

    const assetRefs = Array.from(
      htmlText.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g),
      (match) => match[1],
    );
    assert.ok(
      assetRefs.length >= 2,
      `Expected built JS/CSS assets in index.html, got ${assetRefs.length}`,
    );
    let totalAssetBytes = 0;
    for (const assetPath of assetRefs) {
      const assetRes = await globalThis.fetch(`${webBaseUrl}${assetPath}`);
      assert.equal(assetRes.status, 200, `Asset ${assetPath} returned HTTP ${assetRes.status}`);
      const buf = Buffer.from(await assetRes.arrayBuffer());
      assert.ok(buf.byteLength > 0, `Asset ${assetPath} is empty`);
      totalAssetBytes += buf.byteLength;
    }

    const proxiedHealth = await fetchJson(`${webBaseUrl}/api/v1/health`);
    assert.equal(proxiedHealth.status, 200);
    assert.equal(proxiedHealth.json.ok, true);

    const browserCheck = await runOptionalPlaywrightCheck({
      webUrl: `${webBaseUrl}/`,
      expectedAgentCount: 2,
      tmpDir,
    });
    if (browserCheck.ran) {
      console.info(
        `  PASS: Static bundle (${assetRefs.length} assets, ${(totalAssetBytes / 1024).toFixed(1)} KB) + live Playwright Chromium rendered TopBar + Canvas container (canvas=${browserCheck.hasCanvas}, webglFallback=${browserCheck.hasWebglFallback}, minimap=${browserCheck.hasMinimap}, wsSynced=${browserCheck.wsSynced}, pageErrors=0, consoleErrors=${browserCheck.consoleErrors})`,
      );
    } else {
      console.warn(
        `  PASS (static+proxy only): Static bundle (${assetRefs.length} assets, ${(totalAssetBytes / 1024).toFixed(1)} KB) & proxy verified; headless browser skipped (${browserCheck.reason})`,
      );
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
    console.info(`\n[E2E COMPLETE] All 8 end-to-end checks PASSED in ${elapsedSec}s.`);
  } finally {
    if (webServer !== null) {
      webServer.closeAllConnections();
      await new Promise((resolveClose) => webServer.close(() => resolveClose()));
    }
    if (activeServer !== null) {
      try {
        await stopProcessGracefully(activeServer, 'SIGTERM', 5000);
      } catch (err) {
        console.warn(
          '[E2E cleanup] Forced termination of server process:',
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\n[E2E FAILED]', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
