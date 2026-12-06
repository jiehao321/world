import { useEffect, useRef, useState } from 'react';
import { Footprints, MapPin, MessageCircle, Send, Sparkles, Users, X } from 'lucide-react';
import { getAgentPortraitUrl, VISITOR_PORTRAIT_URL } from '../engine/PixelAssetStore.js';
import { type VisitorTelemetry } from '../engine/WorldScene.js';
import { type VisitorContactRecord } from '../store/observerExtras.js';

export interface VisitorChatEntry {
  id: string;
  speaker: string;
  isSelf: boolean;
  text: string;
  archetype?: string;
  gossipHint?: string;
}

export interface VisitorChatBarProps {
  visitor: VisitorTelemetry;
  visitorName: string;
  onChangeVisitorName: (name: string) => void;
  lockedTargetName: string | null;
  lockedTargetId: string | null;
  busy: boolean;
  recentLogs: readonly VisitorChatEntry[];
  contacts: readonly VisitorContactRecord[];
  onWalkToAgent: (agentId: string) => void;
  onSendChat: (message: string, targetAgentId?: string) => void;
  onExitVisitor: () => void;
}

const QUICK_PROMPTS = [
  '你好！今天在忙什么？',
  '最近城里有什么八卦传闻？',
  '星城今天行情怎么样？',
  '城里今天有什么头条新闻？',
] as const;

const MOOD_LABELS: Record<VisitorContactRecord['mood'], { label: string; tone: string }> = {
  warm: { label: '热络', tone: 'warm' },
  neutral: { label: '平和', tone: 'neutral' },
  guarded: { label: '谨慎', tone: 'guarded' },
  hostile: { label: '冷峻', tone: 'hostile' },
};

export function VisitorChatBar({
  visitor,
  visitorName,
  onChangeVisitorName,
  lockedTargetName,
  lockedTargetId,
  busy,
  recentLogs,
  contacts,
  onWalkToAgent,
  onSendChat,
  onExitVisitor,
}: VisitorChatBarProps) {
  const [text, setText] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const activeTargetName = lockedTargetName ?? visitor.nearestAgentName;
  const activeTargetId = lockedTargetId ?? visitor.nearestAgentId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && document.activeElement !== inputRef.current) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const submit = (msg: string): void => {
    const trimmed = msg.trim();
    if (!trimmed || busy) return;
    onSendChat(trimmed, activeTargetId ?? undefined);
    setText('');
  };

  return (
    <section className="visitor-chat-shell ink-panel" aria-label="访客街区对话栏">
      {/* Floating Contact Book Drawer */}
      {contactsOpen && (
        <aside className="visitor-contacts-drawer ink-panel" aria-label="星城熟人名片册">
          <div className="visitor-contacts-head">
            <div className="visitor-contacts-title">
              <Users size={13} color="#facc15" />
              <span>熟人名片册 · 已结识 {contacts.length} 位星城居民</span>
            </div>
            <button
              type="button"
              className="btn-brass-icon"
              onClick={() => setContactsOpen(false)}
              aria-label="收起名片册"
            >
              <X size={12} />
            </button>
          </div>

          {contacts.length === 0 ? (
            <div className="visitor-contacts-empty">
              走近任意像素居民搭讪聊天，即可解锁 TA 的人设标签、近期心声与星城街头传闻！
            </div>
          ) : (
            <div className="visitor-contacts-list">
              {contacts.map((c) => {
                const moodMeta = MOOD_LABELS[c.mood];
                return (
                  <div key={c.agentId} className="visitor-contact-card">
                    <div className="visitor-contact-top">
                      <div className="visitor-contact-id">
                        <img
                          src={getAgentPortraitUrl(c.name, c.agentId)}
                          alt={c.name}
                          className="visitor-contact-avatar"
                          loading="lazy"
                        />
                        <strong>{c.name}</strong>
                        <span className="visitor-contact-arch">{c.archetype}</span>
                        <span className={`visitor-mood-pill ${moodMeta.tone}`}>
                          {moodMeta.label}
                        </span>
                        <span className="visitor-contact-meta mono">
                          {c.lastDistrict} · 聊过 {c.chatCount} 次
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn-imperial"
                        onClick={() => {
                          onWalkToAgent(c.agentId);
                          setContactsOpen(false);
                        }}
                      >
                        <Footprints size={11} />
                        <span>走去聊</span>
                      </button>
                    </div>

                    {c.traits.length > 0 && (
                      <div className="visitor-contact-traits">
                        {c.traits.map((trait) => (
                          <span key={trait} className="visitor-trait-tag">
                            {trait}
                          </span>
                        ))}
                      </div>
                    )}

                    {c.gossipHints.length > 0 && (
                      <div className="visitor-contact-gossip">
                        {c.gossipHints.slice(0, 2).map((hint, idx) => (
                          <div key={idx} className="visitor-gossip-item">
                            <Sparkles size={10} color="#facc15" />
                            <span>{hint}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </aside>
      )}

      <div className="visitor-chat-head">
        <div className="visitor-chat-meta">
          <img src={VISITOR_PORTRAIT_URL} alt="星城访客" className="visitor-self-avatar" />
          <span className="visitor-badge">
            <Footprints size={11} />
            <span>化身逛街中</span>
          </span>

          {editingName ? (
            <input
              type="text"
              className="visitor-name-input"
              maxLength={14}
              value={visitorName}
              onChange={(e) => onChangeVisitorName(e.target.value)}
              onBlur={() => setEditingName(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setEditingName(false);
              }}
              autoFocus
            />
          ) : (
            <button
              type="button"
              className="visitor-name-pill"
              onClick={() => setEditingName(true)}
              title="点击修改你的访客昵称"
            >
              <span>{visitorName || '星城访客'}</span>
            </button>
          )}

          <span className="visitor-loc">
            <MapPin size={11} />
            <span>{visitor.districtName}</span>
          </span>

          {activeTargetName ? (
            <span className="visitor-target-pill active">
              <MessageCircle size={11} />
              <span>对话对象：{activeTargetName}</span>
            </span>
          ) : (
            <span className="visitor-target-pill">WASD / 点击路面走近任意居民即可搭讪</span>
          )}
        </div>

        <div className="visitor-head-actions">
          <button
            type="button"
            className={`visitor-contacts-btn ${contactsOpen ? 'active' : ''}`}
            onClick={() => setContactsOpen((v) => !v)}
            title="打开已结识的星城居民名片与解锁传闻"
          >
            <Users size={11} />
            <span>熟人名片 ({contacts.length})</span>
          </button>

          <button
            type="button"
            className="visitor-exit-btn"
            onClick={onExitVisitor}
            title="退出访客模式，恢复自由观察视角"
          >
            <X size={12} />
            <span>退出逛街</span>
          </button>
        </div>
      </div>

      {recentLogs.length > 0 && (
        <div className="visitor-chat-log">
          {recentLogs.slice(-2).map((entry) => (
            <div
              key={entry.id}
              className={`visitor-log-line ${entry.isSelf ? 'self' : 'resident'}`}
            >
              <div>
                <span className="visitor-log-speaker">
                  {entry.speaker}
                  {entry.archetype ? ` (${entry.archetype})` : ''}：
                </span>
                <span className="visitor-log-text">{entry.text}</span>
              </div>
              {entry.gossipHint && (
                <div className="visitor-log-gossip">
                  <Sparkles size={10} color="#facc15" />
                  <span>情报解锁：{entry.gossipHint}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="visitor-quick-row">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            className="visitor-quick-chip"
            disabled={busy}
            onClick={() => submit(q)}
          >
            <Sparkles size={10} />
            <span>{q}</span>
          </button>
        ))}
      </div>

      <form
        className="visitor-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <input
          ref={inputRef}
          type="text"
          className="visitor-chat-input"
          maxLength={120}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            activeTargetName
              ? `对「${activeTargetName}」说点什么…（按 Enter 发送）`
              : '走近任意 AI 居民或点击居民，输入你想聊的话…'
          }
        />
        <button
          type="submit"
          className="btn-imperial-gold visitor-send-btn"
          disabled={busy || text.trim().length === 0}
        >
          <Send size={12} />
          <span>{busy ? '回应中…' : '搭讪'}</span>
        </button>
      </form>
    </section>
  );
}
