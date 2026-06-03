// 右侧可折叠抽屉:Tab 切换公开日志 / 上帝思考流。

import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameState, PrivateThought, PublicEvent } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import './Sidebar.css';

interface Props {
  state: GameState;
  godMode: boolean;
  open: boolean;
  onToggle: () => void;
}

type Tab = 'public' | 'speech' | 'wolf' | 'thoughts';

export function Sidebar({ state, godMode, open, onToggle }: Props) {
  const [tab, setTab] = useState<Tab>('public');

  const visibleThoughts = useMemo(() => {
    return state.privateLog.filter(
      (t) => !t.action?.includes('礼物') && !t.action?.includes('态度')
    );
  }, [state.privateLog]);

  return (
    <aside className={`sidebar ${open ? 'sidebar--open' : 'sidebar--closed'}`}>
      <button className="sidebar__toggle" onClick={onToggle} title={open ? '收起' : '展开'}>
        {open ? '›' : '‹'}
      </button>

      {open && (
        <>
          <div className="sidebar__tabs">
            <button
              className={`sidebar__tab ${tab === 'public' ? 'active' : ''}`}
              onClick={() => setTab('public')}
            >
              公开日志
              <span className="sidebar__count">{visiblePublicCount(state)}</span>
            </button>
            <button
              className={`sidebar__tab ${tab === 'speech' ? 'active' : ''}`}
              onClick={() => setTab('speech')}
            >
              公共发言
              <span className="sidebar__count">{visibleSpeechCount(state)}</span>
            </button>
            {godMode && (
              <>
                <button
                  className={`sidebar__tab ${tab === 'wolf' ? 'active' : ''}`}
                  onClick={() => setTab('wolf')}
                >
                  狼人夜话
                  <span className="sidebar__count">{visibleWolfCount(state)}</span>
                </button>
                <button
                  className={`sidebar__tab ${tab === 'thoughts' ? 'active' : ''}`}
                  onClick={() => setTab('thoughts')}
                >
                  上帝思考流
                  <span className="sidebar__count">{visibleThoughts.length}</span>
                </button>
              </>
            )}
          </div>

          <div className="sidebar__body">
            {tab === 'public' && (
              <PublicList
                events={state.publicLog.filter(
                  (e) => e.kind !== 'speech' && e.kind !== 'last_words' && e.kind !== 'hunter_shot'
                )}
              />
            )}
            {tab === 'speech' && (
              <SpeechList
                events={state.publicLog.filter(
                  (e) => e.kind === 'speech' || e.kind === 'last_words' || e.kind === 'hunter_shot'
                )}
              />
            )}
            {tab === 'wolf' && (
              <WolfTalkList
                thoughts={state.privateLog.filter((t) => t.action?.startsWith('狼人讨论:'))}
                state={state}
              />
            )}
            {tab === 'thoughts' && (
              <ThoughtList thoughts={visibleThoughts} state={state} />
            )}
          </div>
        </>
      )}
    </aside>
  );
}

function visiblePublicCount(state: GameState) {
  return state.publicLog.filter(
    (e) => e.kind !== 'phase_change' && e.kind !== 'speech' && e.kind !== 'last_words' && e.kind !== 'hunter_shot'
  ).length;
}

function visibleSpeechCount(state: GameState) {
  return state.publicLog.filter(
    (e) => e.kind === 'speech' || e.kind === 'last_words' || e.kind === 'hunter_shot'
  ).length;
}

function visibleWolfCount(state: GameState) {
  return state.privateLog.filter((t) => t.action?.startsWith('狼人讨论:')).length;
}

function PublicList({ events }: { events: PublicEvent[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [events.length]);
  return (
    <div className="log-list" ref={ref}>
      {events.length === 0 && <div className="log-empty">点击"开始游戏"看 AI 上场。</div>}
      {events.map((e, i) => (
        <PublicRow key={i} e={e} />
      ))}
    </div>
  );
}

function PublicRow({ e }: { e: PublicEvent }) {
  if (e.kind === 'phase_change') {
    return (
      <div className="log-row log-row--phase">
        <span>第 {e.day} 天 · {e.text}</span>
      </div>
    );
  }
  const speaker = e.speakerId !== undefined ? `${e.speakerId}号` : null;
  return (
    <div className={`log-row log-row--${e.kind}`}>
      {speaker && <span className="log-row__pill">{speaker}</span>}
      <span className="log-row__text">{e.text}</span>
    </div>
  );
}

function SpeechList({ events }: { events: PublicEvent[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [events.length]);
  return (
    <div className="log-list" ref={ref}>
      {events.length === 0 && <div className="log-empty">白天暂无玩家公开发言。</div>}
      {events.map((e, i) => (
        <SpeechRow key={i} e={e} />
      ))}
    </div>
  );
}

function SpeechRow({ e }: { e: PublicEvent }) {
  const label = e.kind === 'last_words' ? '遗言' : e.kind === 'hunter_shot' ? '开枪' : '发言';
  const labelClass = e.kind === 'last_words' ? 'badge--last-words' : e.kind === 'hunter_shot' ? 'badge--hunter-shot' : 'badge--speech';
  
  return (
    <div className={`speech-row speech-row--${e.kind}`}>
      <div className="speech-row__head">
        <span className="speech-row__speaker">{e.speakerId}号玩家</span>
        <span className={`speech-row__badge ${labelClass}`}>{label}</span>
        <span className="speech-row__time">第 {e.day} 天</span>
      </div>
      <div className="speech-row__body">“{e.text}”</div>
    </div>
  );
}

function WolfTalkList({ thoughts, state }: { thoughts: PrivateThought[]; state: GameState }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [thoughts.length]);
  return (
    <div className="log-list" ref={ref}>
      {thoughts.length === 0 && <div className="log-empty">入夜后，狼人同伴的秘密交流将呈现在此。</div>}
      {thoughts.map((t, i) => (
        <WolfTalkRow key={i} t={t} state={state} />
      ))}
    </div>
  );
}

function WolfTalkRow({ t, state }: { t: PrivateThought; state: GameState }) {
  const proposal = t.action ? t.action.replace(/^狼人讨论:/, '') : '';
  return (
    <div className="wolf-row">
      <div className="wolf-row__head">
        <span className="wolf-row__speaker">{t.playerId} 号狼人</span>
        <span className="wolf-row__time">第 {t.day} 晚</span>
      </div>
      {t.thinking && (
        <div className="wolf-row__thinking" title="内心战术算盘">
          <span className="wolf-row__thinking-label">心智:</span>
          {t.thinking}
        </div>
      )}
      <div className="wolf-row__proposal">
        <span className="wolf-row__proposal-label">密谈:</span>
        “{proposal}”
      </div>
    </div>
  );
}

function ThoughtList({ thoughts, state }: { thoughts: PrivateThought[]; state: GameState }) {
  const [filterId, setFilterId] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  // 过滤出符合座位筛选条件的心理记录
  const filteredThoughts = useMemo(() => {
    if (filterId === null) return thoughts;
    return thoughts.filter((t) => t.playerId === filterId);
  }, [thoughts, filterId]);

  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' });
  }, [filteredThoughts.length]);

  return (
    <div className="thought-archive">
      {/* AI 脑电波信号专属座位号筛选器 */}
      <div className="thought-archive__filter">
        <button
          className={`filter-btn ${filterId === null ? 'active' : ''}`}
          onClick={() => setFilterId(null)}
        >
          全部
        </button>
        {state.players.map((p) => (
          <button
            key={p.id}
            className={`filter-btn filter-btn--seat ${filterId === p.id ? 'active' : ''} ${!p.alive ? 'dead' : ''}`}
            onClick={() => setFilterId(p.id)}
            title={!p.alive ? '该 AI 玩家已出局 (查看遗志)' : `调取 ${p.id} 号大脑心智信号`}
          >
            {p.id}
          </button>
        ))}
      </div>

      <div className="log-list" ref={ref}>
        {filteredThoughts.length === 0 && (
          <div className="log-empty">
            {filterId === null
              ? '所有 AI 的私密心理活动会在这里实时出现。'
              : `暂无 ${filterId} 号玩家的大脑信号档案记录。`}
          </div>
        )}
        {filteredThoughts.map((t, i) => {
          const p = state.players.find((pp) => pp.id === t.playerId);
          const role = p ? ROLE_LABEL[p.role] : '';
          const roleCls = p ? `role-${p.role}` : '';
          return (
            <div key={i} className={`thought-row thought-row--${p?.role}`}>
              <div className="thought-row__head">
                <span className={`thought-row__id ${roleCls}`}>
                  {t.playerId} 号 · {role}
                </span>
                <span className="thought-row__phase">第 {t.day} 天 · {t.phase}</span>
              </div>
              {t.action && <div className="thought-row__action">{t.action}</div>}
              <div className="thought-row__body">{t.thinking}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
