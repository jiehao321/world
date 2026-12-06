import { useEffect, useRef, useState } from 'react';
import { Footprints, MapPin, MessageCircle, Send, Sparkles, X } from 'lucide-react';
import { type VisitorTelemetry } from '../engine/WorldScene.js';

export interface VisitorChatEntry {
  id: string;
  speaker: string;
  isSelf: boolean;
  text: string;
  archetype?: string;
}

export interface VisitorChatBarProps {
  visitor: VisitorTelemetry;
  visitorName: string;
  onChangeVisitorName: (name: string) => void;
  lockedTargetName: string | null;
  lockedTargetId: string | null;
  busy: boolean;
  recentLogs: readonly VisitorChatEntry[];
  onSendChat: (message: string, targetAgentId?: string) => void;
  onExitVisitor: () => void;
}

const QUICK_PROMPTS = [
  '你好！今天在忙什么？',
  '星城今天行情怎么样？',
  '推荐附近好吃的！',
  '城里今天有什么头条新闻？',
] as const;

export function VisitorChatBar({
  visitor,
  visitorName,
  onChangeVisitorName,
  lockedTargetName,
  lockedTargetId,
  busy,
  recentLogs,
  onSendChat,
  onExitVisitor,
}: VisitorChatBarProps) {
  const [text, setText] = useState('');
  const [editingName, setEditingName] = useState(false);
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
      <div className="visitor-chat-head">
        <div className="visitor-chat-meta">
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

      {recentLogs.length > 0 && (
        <div className="visitor-chat-log">
          {recentLogs.slice(-2).map((entry) => (
            <div
              key={entry.id}
              className={`visitor-log-line ${entry.isSelf ? 'self' : 'resident'}`}
            >
              <span className="visitor-log-speaker">
                {entry.speaker}
                {entry.archetype ? ` (${entry.archetype})` : ''}：
              </span>
              <span className="visitor-log-text">{entry.text}</span>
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
