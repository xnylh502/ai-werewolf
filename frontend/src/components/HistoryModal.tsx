// 历史对局回放弹窗：支持按天筛选回看，并在「实况剧本」与「上帝内心流」间清晰切换。

import { useEffect, useMemo, useState } from 'react';
import {
  deleteReplay,
  fetchReplay,
  useReplayList,
  type FullReplay,
  type ReplaySummary,
} from '../state/replays';
import { PHASE_LABEL, ROLE_LABEL } from '../game/types';
import './HistoryModal.css';

interface Props {
  open: boolean;
  onClose: () => void;
}

export function HistoryModal({ open, onClose }: Props) {
  const { list, loading, refresh } = useReplayList();
  const [active, setActive] = useState<FullReplay | null>(null);
  const [activeLoading, setActiveLoading] = useState(false);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  if (!open) return null;

  async function openReplay(id: string) {
    setActiveLoading(true);
    try {
      const r = await fetchReplay(id);
      setActive(r);
    } finally {
      setActiveLoading(false);
    }
  }

  async function removeReplay(id: string) {
    if (!confirm('确认删除这局录像？')) return;
    await deleteReplay(id);
    if (active?.summary.id === id) setActive(null);
    void refresh();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="history" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="历史对局复盘">
        <header className="history__header">
          <h2>历史对局复盘</h2>
          <div className="history__header-right">
            <button type="button" onClick={refresh}>
              刷新
            </button>
            <button type="button" className="ghost history__close" onClick={onClose} aria-label="关闭">
              ✕
            </button>
          </div>
        </header>

        <div className="history__body">
          <div className="history__list">
            {loading && <div className="history__hint">正在读取录像…</div>}
            {!loading && list.length === 0 && (
              <div className="history__hint">尚无存档对局。完成一局或重开中断局后会自动保存。</div>
            )}
            {list.map((s) => (
              <ReplayRow
                key={s.id}
                summary={s}
                active={active?.summary.id === s.id}
                onOpen={() => openReplay(s.id)}
                onDelete={() => removeReplay(s.id)}
              />
            ))}
          </div>

          <div className="history__detail">
            {!active && !activeLoading && (
              <div className="history__hint">从左侧选择一局，回看完整发言与思考轨迹。</div>
            )}
            {activeLoading && <div className="history__hint">正在加载对局…</div>}
            {active && !activeLoading && <ReplayDetail data={active} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function ReplayRow({
  summary,
  active,
  onOpen,
  onDelete,
}: {
  summary: ReplaySummary;
  active: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const date = new Date(summary.endedAt);
  const dateStr = `${date.getMonth() + 1}/${date.getDate()} ${date
    .getHours()
    .toString()
    .padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;

  const winnerText =
    summary.winner === 'wolf'
      ? '狼人胜'
      : summary.winner === 'good'
        ? '好人胜'
        : summary.winner === 'interrupted'
          ? '中途存档'
          : '未完结';

  return (
    <div className={`replay-row ${active ? 'active' : ''}`} onClick={onOpen}>
      <div className="replay-row__main">
        <div className="replay-row__title">
          <span className={`winner-tag winner-${summary.winner}`}>{winnerText}</span>
          <span className="replay-row__days">
            {summary.roles.length} 人 · {summary.totalDays} 天
          </span>
        </div>
        <div className="replay-row__date">{dateStr}</div>
      </div>
      <button
        type="button"
        className="ghost replay-row__delete"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        title="删除"
      >
        ✕
      </button>
    </div>
  );
}

function ReplayDetail({ data }: { data: FullReplay }) {
  const { summary, state } = data;
  const [view, setView] = useState<'public' | 'thoughts'>('public');
  const [dayFilter, setDayFilter] = useState<number | 'all'>('all');

  const days = useMemo(() => {
    const s = new Set<number>();
    state.publicLog.forEach((e) => s.add(e.day));
    state.privateLog.forEach((t) => s.add(t.day));
    return Array.from(s).sort((a, b) => a - b);
  }, [state]);

  const filteredPublic = useMemo(
    () =>
      state.publicLog.filter(
        (e) => e.kind !== 'phase_change' && (dayFilter === 'all' || e.day === dayFilter),
      ),
    [state.publicLog, dayFilter],
  );

  const filteredThoughts = useMemo(
    () => state.privateLog.filter((t) => dayFilter === 'all' || t.day === dayFilter),
    [state.privateLog, dayFilter],
  );

  return (
    <div className="replay-detail">
      <div className="replay-detail__roles">
        <div className="replay-detail__section-title">本局身份揭晓</div>
        <div className="replay-detail__roles-grid">
          {summary.roles.map((r) => (
            <div key={r.id} className={`replay-role ${!r.survived ? 'is-dead' : ''}`}>
              <span className="replay-role__id">{r.id} 号</span>
              <span className={`replay-role__label role-${r.role}`}>
                {ROLE_LABEL[r.role as keyof typeof ROLE_LABEL] ?? r.role}
              </span>
              <span className="replay-role__status">{r.survived ? '存活' : '出局'}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="replay-detail__toolbar">
        <div className="replay-detail__mode-tabs">
          <button
            type="button"
            className={view === 'public' ? 'active' : ''}
            onClick={() => setView('public')}
          >
            公开实况（{filteredPublic.length}）
          </button>
          <button
            type="button"
            className={view === 'thoughts' ? 'active' : ''}
            onClick={() => setView('thoughts')}
          >
            上帝内心流（{filteredThoughts.length}）
          </button>
        </div>

        <div className="replay-detail__days">
          <button
            type="button"
            className={dayFilter === 'all' ? 'active' : ''}
            onClick={() => setDayFilter('all')}
          >
            全部
          </button>
          {days.map((d) => (
            <button
              type="button"
              key={d}
              className={dayFilter === d ? 'active' : ''}
              onClick={() => setDayFilter(d)}
            >
              {d === 0 ? '序幕' : `第 ${d} 天`}
            </button>
          ))}
        </div>
      </div>

      {view === 'public' ? (
        <div className="replay-detail__stream">
          {filteredPublic.length === 0 && <div className="history__hint">该时段暂无公开记录。</div>}
          {filteredPublic.map((e, i) => (
            <div key={i} className={`replay-item replay-item--${e.kind}`}>
              <span className="replay-item__tag">
                {e.day === 0 ? '序幕' : `D${e.day}`}
                {e.speakerId !== undefined ? ` · ${e.speakerId}号` : ''}
              </span>
              <span className="replay-item__text">{e.text}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="replay-detail__stream">
          {filteredThoughts.length === 0 && <div className="history__hint">该时段暂无思考记录。</div>}
          {filteredThoughts.map((t, i) => (
            <div key={i} className="replay-thought">
              <div className="replay-thought__head">
                <span className="replay-thought__id">{t.playerId} 号</span>
                <span className="replay-thought__phase">
                  {t.day === 0 ? '序幕' : `第 ${t.day} 天`} · {PHASE_LABEL[t.phase] ?? t.phase}
                </span>
              </div>
              {t.action && <div className="replay-thought__act">{t.action}</div>}
              <div className="replay-thought__body">{t.thinking}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
