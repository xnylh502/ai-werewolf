// 圆桌中心:展示当前阶段叙述 + 最新的公开发言/动作。
// 这是用户视线第一焦点 —— AI 的"嘴"在这里。
//
// 文本支持打字机效果:每条新 quote 出现时,文字逐字浮出。

import { useEffect, useRef, useState } from 'react';
import type { GameState, PublicEvent } from '../game/types';
import { PHASE_LABEL } from '../game/types';
import './CenterStage.css';

interface Props {
  state: GameState;
  running: boolean;
  /** 正在流式输出的 AI 的脑内独白(reasoning_content),实时逐字累积 */
  streaming?: {
    playerId: number;
    reasoning: string;
    content: string;
    startedAt: number;
  } | null;
}

// 用 quote 的 day+phase+kind+speakerId+text 末 8 字 拼一个简单 key,
// 用于判断"是不是换了一条新发言"。
function quoteKey(q?: PublicEvent): string {
  if (!q) return 'none';
  return `${q.day}-${q.phase}-${q.kind}-${q.speakerId ?? 'x'}-${q.text.slice(-8)}`;
}

const CHAR_INTERVAL_MS = 28;
const MAX_TYPEWRITER_MS = 5000; // 兜底:再长的字也最多 5 秒打完

// 这里只显示模型"真实吐出来的字节"。绝不改写/猜译它的内容 —— 你要的就是看到它
// 实实在在在想什么,以此确认它"还活着、没死机"。只做几处无损的术语美化(英文角色名/
// 阶段名 → 中文),并且只在词边界替换,不动其余任何字符。
function cleanReasoningText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\bVillager\b/g, '平民')
    .replace(/\bWolf\b/g, '狼人')
    .replace(/\bWerewolf\b/g, '狼人')
    .replace(/\bSeer\b/g, '预言家')
    .replace(/\bWitch\b/g, '女巫')
    .replace(/\bHunter\b/g, '猎人')
    .replace(/\bGuard\b/g, '守卫')
    .replace(/\bIdiot\b/g, '白痴');
}

function useTypewriter(text: string, key: string): string {
  const [shown, setShown] = useState(text);
  const timerRef = useRef<number | null>(null);
  const lastKey = useRef(key);

  useEffect(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    // 同一条 key,直接显示完整文本
    if (lastKey.current === key) {
      setShown(text);
      return;
    }
    lastKey.current = key;

    if (!text) {
      setShown('');
      return;
    }
    const interval = Math.max(8, Math.min(CHAR_INTERVAL_MS, MAX_TYPEWRITER_MS / text.length));
    let i = 0;
    setShown('');
    timerRef.current = window.setInterval(() => {
      i += 1;
      setShown(text.slice(0, i));
      if (i >= text.length && timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }, interval);

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [key, text]);

  return shown;
}

export function CenterStage({ state, running, streaming }: Props) {
  const narration = computeNarration(state, running);
  const latest = latestVisibleEvent(state);
  const ref = useRef<HTMLDivElement>(null);
  const reasoningRef = useRef<HTMLDivElement>(null);

  // 推理在流式增长时,始终把滚动条钉到底部,让你永远看到最新吐出来的字节
  useEffect(() => {
    const el = reasoningRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [streaming?.reasoning]);

  // 心跳:只要有连接在跑,就每 500ms 触发一次重渲染,让"已等待 N 秒"实时跳动。
  // 这样哪怕模型还没吐第一个字,你也能看到计时在走、连接还活着 —— 永远不会黑屏死寂。
  const [, forceTick] = useState(0);
  const isStreaming = !!streaming;
  useEffect(() => {
    if (!isStreaming) return;
    const id = window.setInterval(() => forceTick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [isStreaming]);

  const streamChars = streaming ? streaming.reasoning.length + streaming.content.length : 0;
  const streamElapsedSec = streaming ? Math.max(0, Math.floor((Date.now() - streaming.startedAt) / 1000)) : 0;

  const typedKey = quoteKey(latest);
  const [showQuote, setShowQuote] = useState(true);

  // 只对发言/遗言走打字机,其他事件直接显示
  const shouldTypewriter =
    latest && (latest.kind === 'speech' || latest.kind === 'last_words');
  const typedText = useTypewriter(shouldTypewriter ? latest.text : '', typedKey);
  const displayText = shouldTypewriter ? typedText : latest?.text ?? '';
  const stillTyping = shouldTypewriter && typedText.length < (latest?.text.length ?? 0);

  useEffect(() => {
    setShowQuote(true);
    const isSpeechEvent =
      latest &&
      (latest.kind === 'speech' ||
        latest.kind === 'last_words' ||
        latest.kind === 'hunter_shot');

    if (isSpeechEvent) {
      const timer = setTimeout(() => {
        setShowQuote(false);
      }, 8000);
      return () => clearTimeout(timer);
    }
  }, [typedKey, latest]);

  useEffect(() => {
    if (!ref.current) return;
    ref.current.classList.remove('pulse');
    void ref.current.offsetWidth;
    ref.current.classList.add('pulse');
  }, [typedKey]);

  const isNight = state.phase.startsWith('night');

  return (
    <div className={`stage ${isNight ? 'stage--night' : 'stage--day'}`} ref={ref}>
      <div className="stage__phase-pill">
        <span className="stage__day-tag">第 {state.day} 天</span>
        <span className="stage__phase-label">{PHASE_LABEL[state.phase]}</span>
      </div>

      <div className="stage__narration">{narration}</div>

      {/* 实时脱口:只要连接建立就显示(哪怕还没吐字),优先级高于历史 quote */}
      {streaming ? (
        <div className="stage__stream" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          <div className="stage__stream-head">
            <span className="stage__stream-id">{streaming.playerId}</span>
            <span className="stage__stream-label">号 · 正在爆肝大脑信号 🧠</span>
          </div>

          {/* 心跳条:已等待秒数 + 已收到字数。永远显示,确保你知道连接活着 */}
          <div className="stage__stream-heartbeat" style={{
            display: 'flex', alignItems: 'center', gap: '0.5rem',
            fontSize: '0.72rem', color: 'var(--text-mute)', textAlign: 'left',
          }}>
            <span style={{
              width: 7, height: 7, borderRadius: '50%',
              background: 'oklch(72% 0.18 150)',
              animation: 'pulse 1s infinite', flexShrink: 0,
            }} />
            <span>🔗 已连接 · 已等待 {streamElapsedSec}s · 已收到 {streamChars} 字</span>
          </div>

          {/* 还没吐第一个字 → 明确告诉你正在等模型,不是卡死 */}
          {streamChars === 0 && (
            <div style={{ fontSize: '0.8rem', color: 'var(--accent)', textAlign: 'left' }}>
              ⏳ 模型已收到提示,正在酝酿第一个字…(深度推理模型可能要想十几秒到几分钟,只要这里秒数在跳,它就活着)
            </div>
          )}

          {streaming.reasoning && (
            <div ref={reasoningRef} className="stage__stream-thinking-block" style={{
              background: 'oklch(0% 0 0 / 0.3)',
              padding: '0.6rem 0.8rem',
              borderRadius: 'var(--radius-sm)',
              borderLeft: '2px solid var(--accent)',
              fontSize: '0.78rem',
              color: 'var(--text-mute)',
              fontStyle: 'italic',
              maxHeight: '220px',
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              textAlign: 'left'
            }}>
              <strong style={{ color: 'var(--accent)', fontStyle: 'normal', display: 'block', marginBottom: '0.2rem' }}>⚡ 实时思维链 (Reasoning):</strong>
              {cleanReasoningText(streaming.reasoning)}
              <span className="stage__quote-caret">▌</span>
            </div>
          )}
          
          {streaming.content && (
            <div className="stage__stream-text" style={{ fontSize: '0.95rem', color: 'var(--text)', fontWeight: 500 }}>
              <strong style={{ color: 'oklch(70% 0.15 150)', display: 'block', fontSize: '0.75rem', marginBottom: '0.2rem', textAlign: 'left' }}>🗣 拟人化实时公开发言 (Speech):</strong>
              {streaming.content}
              <span className="stage__quote-caret">▌</span>
            </div>
          )}
          
          {!streaming.content && streaming.reasoning && (
            <div style={{ fontSize: '0.75rem', color: 'var(--accent)', animation: 'pulse 1s infinite', textAlign: 'left' }}>
              正在火速整理战术发言思路... ✍️
            </div>
          )}
        </div>
      ) : (
        latest && showQuote && (
          <div className="stage__quote">
            {latest.speakerId !== undefined && (
              <div className="stage__quote-speaker">
                <span className="stage__quote-id">{latest.speakerId}</span>
                <span className="stage__quote-id-label">号</span>
              </div>
            )}
            <div className="stage__quote-text">
              {displayText}
              {stillTyping && <span className="stage__quote-caret">▌</span>}
            </div>
            <div className="stage__quote-kind">{kindLabel(latest.kind)}</div>
          </div>
        )
      )}

      {state.winner && (
        <div className={`stage__winner stage__winner--${state.winner}`}>
          {state.winner === 'wolf' ? '🐺 狼人阵营获胜' : '🌅 好人阵营获胜'}
        </div>
      )}
    </div>
  );
}

function computeNarration(state: GameState, running: boolean): string {
  if (state.winner) return '游戏结束';
  if (state.phase === 'lobby') return '准备就绪,等待开始';

  if (running) {
    switch (state.phase) {
      case 'night_wolf':
        return '🌑 狼人正在密谋…';
      case 'night_seer':
        return '🔮 预言家正在查验身份…';
      case 'night_witch':
        return '🧪 女巫正在决定用药…';
      case 'day_speech': {
        const id = state.day_state.speechOrder[0];
        return id ? `🗣 ${id} 号正在发言…` : '准备发言';
      }
      case 'day_pk_speech': {
        const id = state.day_state.speechOrder[0];
        return id ? `⚔️ PK 候选人 ${id} 号正在辩护…` : '进入 PK 投票';
      }
      case 'day_vote':
        return '🗳 全体玩家正在投票…';
      case 'day_vote_pk':
        return '⚔️ PK 投票中…';
      case 'day_last_words_night':
      case 'day_last_words_vote':
        return '🕯 死者正在留下遗言…';
      case 'day_hunter_shoot':
        return '🔫 猎人正在瞄准…';
      default:
        return '';
    }
  }

  switch (state.phase) {
    case 'night_wolf':
      return '🌑 天黑请闭眼。狼人请睁眼。';
    case 'day_announce':
      return '🌅 天亮了。';
    case 'day_speech':
      return '🗣 自由发言阶段';
    case 'day_vote':
      return '🗳 投票阶段';
    default:
      return PHASE_LABEL[state.phase];
  }
}

function latestVisibleEvent(state: GameState): PublicEvent | undefined {
  // 找最近一条"有内容"的事件 —— 优先发言/遗言/死讯/投票结果/猎人开枪
  for (let i = state.publicLog.length - 1; i >= 0; i--) {
    const e = state.publicLog[i];
    if (
      e.kind === 'speech' ||
      e.kind === 'last_words' ||
      e.kind === 'announce_death' ||
      e.kind === 'no_death' ||
      e.kind === 'vote_result' ||
      e.kind === 'hunter_shot' ||
      e.kind === 'game_over'
    ) {
      return e;
    }
  }
  return undefined;
}

function kindLabel(kind: PublicEvent['kind']): string {
  switch (kind) {
    case 'speech':
      return '发言';
    case 'last_words':
      return '遗言';
    case 'announce_death':
      return '死讯';
    case 'no_death':
      return '平安夜';
    case 'vote_result':
      return '投票结果';
    case 'hunter_shot':
      return '猎人开枪';
    case 'game_over':
      return '终局';
    default:
      return '';
  }
}
