// 右侧「对局手记」抽屉：
// 1. 实况手记：按天组织的一体化剧场时间线（死讯、初见、发言、暗投亮票、遗言、开枪），阅读连贯
// 2. 内心独白（上帝视角）：按座位筛选，全中文阶段标签，绝不裸露英文内部名
// 3. 狼队密谈（上帝视角）：直接呈现 state.records.wolfChat 的真实队友协商

import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameState, PrivateThought, PublicEvent, WolfChatEntry } from '../game/types';
import { PHASE_LABEL, ROLE_LABEL } from '../game/types';
import './Sidebar.css';

interface Props {
  state: GameState;
  godMode: boolean;
  open: boolean;
  onToggle: () => void;
  onSelectPlayer?: (playerId: number) => void;
}

type Tab = 'chronicle' | 'thoughts' | 'wolf';

export function Sidebar({ state, godMode, open, onToggle, onSelectPlayer }: Props) {
  const [tab, setTab] = useState<Tab>('chronicle');

  // 关闭上帝视角时自动退回实况手记
  useEffect(() => {
    if (!godMode && tab !== 'chronicle') {
      setTab('chronicle');
    }
  }, [godMode, tab]);

  const chronicleEvents = useMemo(
    () => state.publicLog.filter((e) => e.kind !== 'phase_change' || e.text.includes('：') || e.text.includes('夜幕') || e.text.includes('桌灯') || e.text.includes('警长')),
    [state.publicLog],
  );

  const wolfChats = useMemo<WolfChatEntry[]>(() => {
    if (state.records?.wolfChat && state.records.wolfChat.length > 0) {
      return state.records.wolfChat;
    }
    // 兼容旧版存档
    return state.privateLog
      .filter((t) => t.action?.startsWith('狼人讨论:'))
      .map((t) => ({
        day: t.day,
        wolfId: t.playerId,
        text: (t.action ?? '').replace(/^狼人讨论:/, ''),
      }));
  }, [state.records?.wolfChat, state.privateLog]);

  const visibleThoughts = state.privateLog;

  return (
    <aside className={`sidebar ${open ? 'sidebar--open' : 'sidebar--closed'}`}>
      <button
        type="button"
        className="sidebar__toggle"
        onClick={onToggle}
        title={open ? '收起手记' : '展开手记'}
        aria-label={open ? '收起对局手记' : '展开对局手记'}
      >
        {open ? '›' : '‹'}
      </button>

      {open && (
        <div className="sidebar__inner">
          <div className="sidebar__header">
            <div className="sidebar__tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'chronicle'}
                className={`sidebar__tab ${tab === 'chronicle' ? 'active' : ''}`}
                onClick={() => setTab('chronicle')}
              >
                实况手记
                <span className="sidebar__count">
                  {state.publicLog.filter((e) => e.kind !== 'phase_change').length}
                </span>
              </button>

              {godMode && (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'thoughts'}
                    className={`sidebar__tab ${tab === 'thoughts' ? 'active' : ''}`}
                    onClick={() => setTab('thoughts')}
                  >
                    内心独白
                    <span className="sidebar__count">{visibleThoughts.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'wolf'}
                    className={`sidebar__tab ${tab === 'wolf' ? 'active' : ''}`}
                    onClick={() => setTab('wolf')}
                  >
                    狼队密谈
                    <span className="sidebar__count">{wolfChats.length}</span>
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="sidebar__body">
            {tab === 'chronicle' && (
              <ChronicleList events={chronicleEvents} onSelectPlayer={onSelectPlayer} />
            )}
            {tab === 'thoughts' && godMode && (
              <ThoughtList
                thoughts={visibleThoughts}
                state={state}
                onSelectPlayer={onSelectPlayer}
              />
            )}
            {tab === 'wolf' && godMode && (
              <WolfChatList entries={wolfChats} onSelectPlayer={onSelectPlayer} />
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

// ── 1. 一体化实况手记 ──
function ChronicleList({
  events,
  onSelectPlayer,
}: {
  events: PublicEvent[];
  onSelectPlayer?: (id: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [events.length]);

  if (events.length === 0) {
    return (
      <div className="chronicle-empty">
        <p>桌灯尚未点亮。</p>
        <p className="chronicle-empty__sub">点击「开始对局」，这里将实时记录每一轮的对话、投票与夜色动向。</p>
      </div>
    );
  }

  // 按天插入小节分隔
  let lastDay = -1;

  return (
    <div className="chronicle-list" ref={ref}>
      {events.map((e, i) => {
        const showDayBanner = e.day !== lastDay;
        lastDay = e.day;
        return (
          <div key={i}>
            {showDayBanner && (
              <div className="chronicle-day-divider">
                <span>{e.day === 0 ? '序幕 · 初临圆桌' : `第 ${e.day} 天`}</span>
              </div>
            )}
            <ChronicleRow e={e} onSelectPlayer={onSelectPlayer} />
          </div>
        );
      })}
    </div>
  );
}

function ChronicleRow({
  e,
  onSelectPlayer,
}: {
  e: PublicEvent;
  onSelectPlayer?: (id: number) => void;
}) {
  if (e.kind === 'phase_change') {
    return <div className="entry-phase">{e.text}</div>;
  }

  if (e.kind === 'speech' || e.kind === 'last_words') {
    const badge =
      e.kind === 'last_words'
        ? '遗言'
        : e.phase === 'day_intro'
          ? '初见'
          : e.phase === 'day_pk_speech'
            ? '申辩'
            : e.phase === 'day_sheriff_speech'
              ? '竞选'
              : '发言';
    return (
      <article className={`entry-speech entry-speech--${e.kind}`}>
        <div className="entry-speech__head">
          {e.speakerId !== undefined && (
            <button
              type="button"
              className="entry-speaker-link"
              onClick={() => onSelectPlayer?.(e.speakerId!)}
            >
              {e.speakerId} 号
            </button>
          )}
          <span className="entry-badge">{badge}</span>
        </div>
        <p className="entry-speech__text">{e.text}</p>
      </article>
    );
  }

  if (e.kind === 'vote') {
    return (
      <div className="entry-vote">
        <span className="entry-vote__dot" />
        <span>{e.text}</span>
      </div>
    );
  }

  return (
    <div className={`entry-notice entry-notice--${e.kind}`}>
      {e.text}
    </div>
  );
}

// ── 2. 内心独白流（上帝视角） ──
function ThoughtList({
  thoughts,
  state,
  onSelectPlayer,
}: {
  thoughts: PrivateThought[];
  state: GameState;
  onSelectPlayer?: (id: number) => void;
}) {
  const [filterId, setFilterId] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (filterId === null) return thoughts;
    return thoughts.filter((t) => t.playerId === filterId);
  }, [thoughts, filterId]);

  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [filtered.length]);

  return (
    <div className="thoughts-pane">
      <div className="seat-filter">
        <button
          type="button"
          className={`seat-filter__btn ${filterId === null ? 'active' : ''}`}
          onClick={() => setFilterId(null)}
        >
          全部
        </button>
        {state.players.map((p) => (
          <button
            type="button"
            key={p.id}
            className={`seat-filter__btn ${filterId === p.id ? 'active' : ''} ${!p.alive ? 'is-dead' : ''}`}
            onClick={() => setFilterId(p.id)}
            title={`${p.id} 号 · ${ROLE_LABEL[p.role]}`}
          >
            {p.id}
          </button>
        ))}
      </div>

      <div className="chronicle-list" ref={ref}>
        {filtered.length === 0 ? (
          <div className="chronicle-empty">
            <p>暂无内心独白记录。</p>
          </div>
        ) : (
          filtered.map((t, i) => {
            const p = state.players.find((pp) => pp.id === t.playerId);
            const roleLabel = p ? ROLE_LABEL[p.role] : '';
            const phaseLabel = PHASE_LABEL[t.phase] ?? t.phase;
            const isWarn = t.action?.startsWith('⚠️');
            return (
              <article
                key={i}
                className={`entry-thought ${isWarn ? 'entry-thought--warn' : ''}`}
              >
                <div className="entry-thought__head">
                  <button
                    type="button"
                    className={`entry-speaker-link ${p ? `role-${p.role}` : ''}`}
                    onClick={() => onSelectPlayer?.(t.playerId)}
                  >
                    {t.playerId} 号 · {roleLabel}
                  </button>
                  <span className="entry-thought__phase">
                    {t.day === 0 ? '序幕' : `D${t.day}`} · {phaseLabel}
                  </span>
                </div>
                {t.action && <div className="entry-thought__act">{t.action}</div>}
                <p className="entry-thought__body">{t.thinking}</p>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}

// ── 3. 狼队密谈 ──
function WolfChatList({
  entries,
  onSelectPlayer,
}: {
  entries: WolfChatEntry[];
  onSelectPlayer?: (id: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length]);

  if (entries.length === 0) {
    return (
      <div className="chronicle-empty">
        <p>入夜后，狼人之间的商议记录会呈现在这里。</p>
      </div>
    );
  }

  return (
    <div className="chronicle-list" ref={ref}>
      {entries.map((item, i) => (
        <article key={i} className="entry-wolf">
          <div className="entry-wolf__head">
            <button
              type="button"
              className="entry-speaker-link role-wolf"
              onClick={() => onSelectPlayer?.(item.wolfId)}
            >
              {item.wolfId} 号狼人
            </button>
            <span className="entry-thought__phase">第 {item.day + 1} 夜</span>
          </div>
          <p className="entry-wolf__text">{item.text}</p>
        </article>
      ))}
    </div>
  );
}
