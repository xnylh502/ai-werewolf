// 历史对局列表 + 单局回放查看。
// 列表显示:开始时间、获胜方、天数、最终存活情况。
// 点开某局 → 加载完整 GameState → 把 publicLog 和 privateLog 全部呈现。

import { useEffect, useState } from 'react';
import {
  deleteReplay,
  fetchReplay,
  useReplayList,
  type FullReplay,
  type ReplaySummary,
} from '../state/replays';
import { ROLE_LABEL } from '../game/types';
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
    if (!confirm('确认删除这局录像?')) return;
    await deleteReplay(id);
    if (active?.summary.id === id) setActive(null);
    void refresh();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="history" onClick={(e) => e.stopPropagation()}>
        <header className="history__header">
          <h2>历史对局</h2>
          <div className="history__header-right">
            <button onClick={refresh}>刷新</button>
            <button className="modal__close" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        <div className="history__body">
          <div className="history__list">
            {loading && <div className="history__hint">加载中…</div>}
            {!loading && list.length === 0 && (
              <div className="history__hint">还没有录像。结束一局游戏后会自动存档。</div>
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
              <div className="history__hint">从左边选一局开始回看。</div>
            )}
            {activeLoading && <div className="history__hint">加载录像中…</div>}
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
  return (
    <div className={`replay-row ${active ? 'active' : ''}`} onClick={onOpen}>
      <div className="replay-row__main">
        <div className="replay-row__title">
          <span className={`winner-tag winner-${summary.winner}`}>
            {summary.winner === 'wolf'
              ? '🐺 狼胜'
              : summary.winner === 'good'
                ? '🌅 好人胜'
                : summary.winner === 'interrupted'
                  ? '⏸ 中断'
                  : '— 未结束'}
          </span>
          <span className="replay-row__days">{summary.totalDays} 天</span>
        </div>
        <div className="replay-row__date">{dateStr}</div>
      </div>
      <button
        className="replay-row__delete"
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
  return (
    <div className="replay-detail">
      <div className="replay-detail__roles">
        <div className="replay-detail__roles-title">最终身份</div>
        <div className="replay-detail__roles-grid">
          {summary.roles.map((r) => (
            <div key={r.id} className={`replay-role role-${r.role}`}>
              <span className="replay-role__id">{r.id}号</span>
              <span className="replay-role__label">{ROLE_LABEL[r.role as keyof typeof ROLE_LABEL]}</span>
              <span className={`replay-role__status ${r.survived ? 'alive' : 'dead'}`}>
                {r.survived ? '存活' : '阵亡'}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="replay-detail__log">
        <div className="replay-detail__log-title">公开日志</div>
        {state.publicLog.map((e, i) => (
          <div key={i} className={`replay-log replay-log--${e.kind}`}>
            {e.kind === 'phase_change' ? (
              <span className="replay-log__phase">第{e.day}天 · {e.text}</span>
            ) : (
              <>
                {e.speakerId !== undefined && (
                  <span className="replay-log__id">{e.speakerId}号</span>
                )}
                <span className="replay-log__text">{e.text}</span>
              </>
            )}
          </div>
        ))}
      </div>

      <div className="replay-detail__log">
        <div className="replay-detail__log-title">上帝视角思考流</div>
        {state.privateLog.map((t, i) => (
          <div key={i} className="replay-thought">
            <div className="replay-thought__head">
              <span className="replay-thought__id">{t.playerId}号</span>
              <span className="replay-thought__phase">第{t.day}天 · {t.phase}</span>
            </div>
            {t.action && <div className="replay-thought__action">{t.action}</div>}
            <div className="replay-thought__body">{t.thinking}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
