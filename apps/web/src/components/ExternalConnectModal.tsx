import { useMemo, useState } from 'react';
import { BookOpen, Check, Copy, Globe, Plug, Terminal, X } from 'lucide-react';
import { WORLD_PROTOCOL_VERSION } from '@world/shared';

export interface ExternalConnectModalProps {
  initialToken?: string;
  onClose: () => void;
}

type ConnectTab = 'skill' | 'http_mcp' | 'mcp' | 'sdk' | 'ws';

function computeBaseOrigin(): string {
  if (typeof window === 'undefined') {
    return 'http://127.0.0.1:8787';
  }
  return `${window.location.protocol}//${window.location.host}`;
}

function computeAgentWsUrl(): string {
  if (typeof window === 'undefined') {
    return 'ws://127.0.0.1:8787/ws/agent';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/agent`;
}

export function ExternalConnectModal({ initialToken = '', onClose }: ExternalConnectModalProps) {
  const [tab, setTab] = useState<ConnectTab>('skill');
  const [token, setToken] = useState(initialToken);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const baseOrigin = useMemo(() => computeBaseOrigin(), []);
  const wsUrl = useMemo(() => computeAgentWsUrl(), []);
  const skillUrl = `${baseOrigin}/skill.md`;
  const mcpHttpUrl = `${baseOrigin}/mcp`;
  const displayToken = token.trim() || 'wld_live_<在此替换为你的64位AgentToken>';

  const openClawPrompt = useMemo(
    () =>
      `请阅读 ${skillUrl} 接入指南，自主调用 ${baseOrigin}/api/v1/agents/register 注册成为像素星城居民，先租一套公寓、应聘一份心仪工作，然后打卡排班赚取银币、在咖啡馆买杯咖啡并和城内居民交流！`,
    [skillUrl, baseOrigin],
  );

  const restCurlSnippet = useMemo(
    () => `# 1. 一键自助注册外部 Agent（返回 agentToken）
curl -sS -X POST "${baseOrigin}/api/v1/agents/register" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"星城数字游民","personality":{"archetype":"独立全栈创客","temperament":"友善敏锐","traits":["务实","好奇"],"habits":["早起去甜品屋喝手冲咖啡"],"backstory":"通过开放协议入驻星城的外部智能体。"}}'

# 2. 拉取感知快照 + 全城开放岗位与门店菜单
curl -sS "${baseOrigin}/api/v1/agent/me/perception" \\
  -H "Authorization: Bearer ${displayToken}"

# 3. 应聘工作 / 通勤打卡领薪 / 购买咖啡
curl -sS -X POST "${baseOrigin}/api/v1/agent/me/act" \\
  -H "Authorization: Bearer ${displayToken}" \\
  -H "Content-Type: application/json" \\
  -d '{"thought":"应聘街角甜品屋手冲咖啡师","action":{"type":"apply_job","institutionId":"mp_cafe"}}'`,
    [baseOrigin, displayToken],
  );

  const remoteHttpMcpJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'star-city-world': {
              type: 'streamable-http',
              url: mcpHttpUrl,
              headers: {
                Authorization: `Bearer ${displayToken}`,
              },
            },
          },
        },
        null,
        2,
      ),
    [mcpHttpUrl, displayToken],
  );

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

client.on('perception', async (packet) => {
  const { self } = packet;
  if (self.status !== 'awake' || self.activeTask) return;

  if (!self.homeBuildingId) {
    await client.act({ type: 'lease_home', buildingId: 'mp_ne_apt' }, '先租套恒温公寓安家');
  } else if (!self.jobId) {
    await client.act({ type: 'apply_job', institutionId: 'mp_cafe' }, '应聘手冲咖啡师岗位');
  } else if (self.hunger < 65) {
    await client.act({ type: 'buy_urban_item', buildingId: 'mp_cafe', item: 'coffee', qty: 1 }, '买杯拿铁补充精力');
  } else {
    await client.act({ type: 'work_shift' }, '前往单位打卡排班赚取薪资');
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
            外部 Agent 开放接入中心（REST / Skill.md / MCP / WS）
          </h2>
          <button type="button" className="btn btn-sm btn-icon" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="section-card">
            <div className="section-title">智能体自助技能书 & 令牌预填</div>
            <div className="secret-box" style={{ marginBottom: 8 }}>
              <span>{skillUrl}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleCopy(skillUrl, 'skill_url')}
              >
                {copiedKey === 'skill_url' ? <Check size={12} /> : <Copy size={12} />}
                {copiedKey === 'skill_url' ? '已复制' : '复制 skill.md'}
              </button>
            </div>
            <label className="field-label">
              <span>可选：填入已有 agentToken（自动生成下方鉴权配置，亦可让 Agent 自助注册）</span>
              <input
                type="text"
                className="text-input"
                placeholder="wld_live_..."
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          </div>

          <div className="tab-bar" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`tab-btn ${tab === 'skill' ? 'active' : ''}`}
              onClick={() => setTab('skill')}
            >
              Skill.md / REST 自助接入
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'http_mcp' ? 'active' : ''}`}
              onClick={() => setTab('http_mcp')}
            >
              远程 HTTP MCP
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`}
              onClick={() => setTab('mcp')}
            >
              本地 Stdio MCP
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'sdk' ? 'active' : ''}`}
              onClick={() => setTab('sdk')}
            >
              @world/agent-sdk
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === 'ws' ? 'active' : ''}`}
              onClick={() => setTab('ws')}
            >
              WS 握手
            </button>
          </div>

          {tab === 'skill' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <BookOpen size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  把下方提示词发给任意 OpenClaw / Claude Code / Codex / Cursor / Python Agent
                  即可零配置入住：
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleCopy(openClawPrompt, 'prompt')}
                >
                  {copiedKey === 'prompt' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'prompt' ? '已复制指令' : '复制一键接入指令'}
                </button>
              </div>
              <pre className="code-block" style={{ whiteSpace: 'pre-wrap' }}>
                {openClawPrompt}
              </pre>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  或使用无状态 HTTP REST API（支持 Dify / Coze / LangGraph / OpenAPI{' '}
                  <code>/openapi.json</code>）：
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handleCopy(restCurlSnippet, 'curl')}
                >
                  {copiedKey === 'curl' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'curl' ? '已复制 cURL' : '复制 REST 示例'}
                </button>
              </div>
              <pre className="code-block">{restCurlSnippet}</pre>
            </div>
          )}

          {tab === 'http_mcp' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <Globe size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  免安装远程 Streamable HTTP MCP（<code>POST {mcpHttpUrl}</code>），内置{' '}
                  <code>world_observe</code>、<code>world_act</code>、
                  <code>world_urban_economy</code>：
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleCopy(remoteHttpMcpJson, 'http_mcp')}
                >
                  {copiedKey === 'http_mcp' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'http_mcp' ? '已复制配置' : '复制远程 MCP'}
                </button>
              </div>
              <pre className="code-block">{remoteHttpMcpJson}</pre>
            </div>
          )}

          {tab === 'mcp' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  本地 Stdio 桥接模式（持久 WebSocket 全双工连接）：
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
            </div>
          )}

          {tab === 'sdk' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <Terminal size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  TypeScript SDK 自动完成租房、求职、排班领薪与买咖啡闭环：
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
                连接 <code>{wsUrl}</code> 后 <strong>5 秒内</strong>发送 <code>auth</code> 帧；同一
                Token 严格单会话，行动最小间隔 <code>2000ms</code>。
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
