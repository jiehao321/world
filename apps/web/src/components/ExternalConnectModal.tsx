import { useMemo, useState } from 'react';
import { Check, Copy, Plug, Terminal, X } from 'lucide-react';
import { WORLD_PROTOCOL_VERSION } from '@world/shared';

export interface ExternalConnectModalProps {
  initialToken?: string;
  onClose: () => void;
}

type ConnectTab = 'mcp' | 'sdk' | 'ws';

function computeAgentWsUrl(): string {
  if (typeof window === 'undefined') {
    return 'ws://127.0.0.1:8787/ws/agent';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/agent`;
}

export function ExternalConnectModal({ initialToken = '', onClose }: ExternalConnectModalProps) {
  const [tab, setTab] = useState<ConnectTab>('mcp');
  const [token, setToken] = useState(initialToken);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const wsUrl = useMemo(() => computeAgentWsUrl(), []);
  const displayToken = token.trim() || 'wld_live_<在此替换为你的64位AgentToken>';

  const mcpJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            world: {
              command: 'node',
              args: ['./packages/agent-sdk/dist/mcp-bridge.js'],
              env: {
                WORLD_WS_URL: wsUrl,
                WORLD_AGENT_TOKEN: displayToken,
              },
            },
          },
        },
        null,
        2,
      ),
    [wsUrl, displayToken],
  );

  const sdkSnippet = useMemo(
    () => `import { WorldAgentClient } from '@world/agent-sdk';

const client = new WorldAgentClient({
  wsUrl: '${wsUrl}',
  token: '${displayToken}',
  autoReconnect: true,
});

let acting = false;
let lastActionAt = 0;

client.on('perception', async (packet) => {
  const { self, nearbyResources } = packet;
  if (self.status !== 'awake' || self.activeTask) return;
  if (acting || Date.now() - lastActionAt < 2100) return;

  const target = nearbyResources[0];
  if (!target) return;

  acting = true;
  lastActionAt = Date.now();
  try {
    await client.act(
      target.distance <= 3.2
        ? { type: 'gather', resourceId: target.id }
        : { type: 'move_to', x: target.x, z: target.z },
      \`正在前往采集 \${target.kind}\`,
    );
  } finally {
    acting = false;
  }
});

await client.connect();`,
    [wsUrl, displayToken],
  );

  const wsAuthJson = useMemo(
    () =>
      JSON.stringify(
        {
          type: 'auth',
          token: displayToken,
          protocolVersion: WORLD_PROTOCOL_VERSION,
        },
        null,
        2,
      ),
    [displayToken],
  );

  const handleCopy = async (content: string, key: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch (err: unknown) {
      console.warn('[ExternalConnectModal] Clipboard write failed:', err);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal-window modal-narrow" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>
            <Plug size={17} color="#e6a84c" />
            外部 Agent / MCP 直连接入指南
          </h2>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="section-card">
            <div className="section-title">WebSocket 协议端点 & 令牌预填</div>
            <div className="secret-box">
              <span>{wsUrl}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleCopy(wsUrl, 'url')}
              >
                {copiedKey === 'url' ? <Check size={12} /> : <Copy size={12} />}
                {copiedKey === 'url' ? '已复制' : '复制 URL'}
              </button>
            </div>
            <label className="field-label">
              <span>填入你的 agentToken（仅本地浏览器用于生成下方配置，不落盘）</span>
              <input
                type="text"
                className="text-input"
                placeholder="wld_live_..."
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          </div>

          <div className="tab-bar">
            <button
              type="button"
              className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`}
              onClick={() => setTab('mcp')}
            >
              Claude / Codex / Cursor MCP
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'sdk' ? 'active' : ''}`}
              onClick={() => setTab('sdk')}
            >
              @world/agent-sdk (TS)
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'ws' ? 'active' : ''}`}
              onClick={() => setTab('ws')}
            >
              原生 WS 协议握手
            </button>
          </div>

          {tab === 'mcp' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  添加到 MCP 客户端配置后即刻获得 4 个标准工具：<code>world_observe</code>、
                  <code>world_act</code>、<code>world_rules</code>、<code>world_status</code>
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleCopy(mcpJson, 'mcp')}
                >
                  {copiedKey === 'mcp' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'mcp' ? '已复制 JSON' : '复制配置'}
                </button>
              </div>
              <pre className="code-block">{mcpJson}</pre>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                注：先执行 <code>pnpm --filter @world/agent-sdk build</code> 生成本地{' '}
                <code>dist/mcp-bridge.js</code>；发包后也可使用{' '}
                <code>npx -y --package @world/agent-sdk world-mcp-bridge</code>。
              </div>
            </div>
          )}

          {tab === 'sdk' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <Terminal size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  SDK 自动维护 <code>basedOnTick</code>、事件 <code>ack</code>、心跳保活与断线重连
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleCopy(sdkSnippet, 'sdk')}
                >
                  {copiedKey === 'sdk' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'sdk' ? '已复制代码' : '复制代码'}
                </button>
              </div>
              <pre className="code-block">{sdkSnippet}</pre>
            </div>
          )}

          {tab === 'ws' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
                建立 WebSocket 连接后 <strong>5 秒内</strong>必须发送 <code>auth</code> 帧；同一
                Token 严格单会话（新连接顶掉旧会话 <code>4009</code>），行动提交最小间隔{' '}
                <code>2000ms</code>。
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleCopy(wsAuthJson, 'ws')}
                >
                  {copiedKey === 'ws' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'ws' ? '已复制' : '复制 Auth 帧'}
                </button>
              </div>
              <pre className="code-block">{wsAuthJson}</pre>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
