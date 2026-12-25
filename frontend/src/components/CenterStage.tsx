// 圆桌中心主舞台：
// 1. 实时流式解析 JSON 字段，永远只显示自然中文正文与（上帝视角）内心独白，绝不露裸 JSON
// 2. 发言稳定停留直到下一位发言，取消 8 秒自动消失，保障阅读体验
// 3. 完整支持开局大厅、初临破冰、并行投票进度、昼夜流转与终局落幕

import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameState, PublicEvent, Role } from '../game/types';
import { GOD_ROLES, PHASE_LABEL, ROLE_LABEL } from '../game/types';
import { extractStreamingJsonFields } from '../ai/llm';
import './CenterStage.css';

interface Props {
  state: GameState;
  running: boolean;
  godMode: boolean;
  streaming: {
    playerId: number;
    reasoning: string;
    content: string;
    startedAt: number;
  } | null;
  parallelStatus: {
    label: string;
    completed: number;
    total: number;
  } | null;
  onStart?: () => void;
  onRestart?: () => void;
}

export function CenterStage({
  state,
  running,
  godMode,
  streaming,
  parallelStatus,
  onStart,
  onRestart,
}: Props) {
  const latest = useMemo(() => latestVisibleEvent(state), [state]);
  const thoughtScrollRef = useRef<HTMLDivElement>(null);

  // 流式等待秒表心跳
  const [, tick] = useState(0);
  const isStreaming = Boolean(streaming);
  useEffect(() => {
    if (!isStreaming) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, [isStreaming]);

  // 实时从流式 JSON 中抽取干净中文（绝不展示大括号或字段名）
  const parsedStream = useMemo(() => {
    if (!streaming) return null;
    const extracted = extractStreamingJsonFields(streaming.content);
    const thought = streaming.reasoning.trim() || extracted.thinking.trim();
    const speech = extracted.publicText.trim();
    return { thought, speech };
  }, [streaming]);

  useEffect(() => {
    const el = thoughtScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [parsedStream?.thought]);

  const elapsedSec = streaming
    ? Math.max(0, Math.floor((Date.now() - streaming.startedAt) / 1000))
    : 0;

  const isNight = state.phase.startsWith('night');
  const dayLabel = state.day === 0 ? '序幕' : `第 ${state.day} 天`;
  const narration = computeNarration(state, running);

  // ── 1. 大厅准备卡片 ──
  if (state.phase === 'lobby') {
    const summary = summarizeRoles(state);
    return (
      <div className="stage stage--lobby">
        <div className="stage__ornament">圆桌剧场</div>
        <h2 className="stage__lobby-title">等待入座开局</h2>
        <p className="stage__lobby-desc">
          {state.players.length} 位参与者 · {summary}
        </p>
        <div className="stage__lobby-tags">
          <span>{state.options.revealRoleOnDeath ? '出局明牌' : '暗牌推理'}</span>
          {state.options.enableFirstMeet && <span>初临破冰</span>}
          {state.options.enableSheriff && <span>警长竞选</span>}
        </div>
        {onStart && (
          <button type="button" className="primary stage__cta" onClick={onStart}>
            点亮桌灯，开始对局
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={`stage ${isNight ? 'stage--night' : 'stage--day'}`}>
      <div className="stage__act">
        <span className="stage__act-day">{dayLabel}</span>
        <span className="stage__act-sep">·</span>
        <span className="stage__act-phase">{PHASE_LABEL[state.phase]}</span>
      </div>

      {/* ── 2. 终局卡片 ── */}
      {state.winner ? (
        <div className={`stage__finale stage__finale--${state.winner}`}>
          <div className="stage__finale-eyebrow">终局落幕</div>
          <h2 className="stage__finale-title">
            {state.winner === 'wolf' ? '狼人阵营获胜' : '好人阵营获胜'}
          </h2>
          <p className="stage__finale-sub">
            共经历 {Math.max(1, state.day)} 个昼夜 · 存活{' '}
            {state.players.filter((p) => p.alive).length} / {state.players.length} 人
          </p>
          {onRestart && (
            <button type="button" className="primary stage__cta" onClick={onRestart}>
              重新洗牌开局
            </button>
          )}
        </div>
      ) : parallelStatus ? (
        /* ── 3. 并行暗投 / 竞选进度 ── */
        <div className="stage__parallel">
          <div className="stage__parallel-label">{parallelStatus.label}</div>
          <div className="stage__parallel-bar">
            <div
              className="stage__parallel-fill"
              style={{
                width: `${
                  parallelStatus.total > 0
                    ? Math.round((parallelStatus.completed / parallelStatus.total) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
          <div className="stage__parallel-meta">
            已完成 {parallelStatus.completed} / {parallelStatus.total} 位
          </div>
        </div>
      ) : streaming && parsedStream ? (
        /* ── 4. 单人实时流式输出（纯自然语言，零裸 JSON） ── */
        <div className="stage__stream">
          <div className="stage__stream-head">
            <span className="stage__speaker-badge">{streaming.playerId} 号</span>
            <span className="stage__stream-status">
              {parsedStream.speech ? '正在开口…' : '正在斟酌…'}
            </span>
            <span className="stage__stream-timer">{elapsedSec}s</span>
          </div>

          {godMode && parsedStream.thought && (
            <div className="stage__thought-box" ref={thoughtScrollRef}>
              <div className="stage__thought-label">内心独白</div>
              <div className="stage__thought-text">
                {parsedStream.thought}
                {!parsedStream.speech && <span className="stage__caret" />}
              </div>
            </div>
          )}

          {parsedStream.speech ? (
            <div className="stage__speech-live">
              “{parsedStream.speech}
              <span className="stage__caret" />”
            </div>
          ) : (
            !godMode && (
              <div className="stage__waiting-note">
                正在思索如何表达，请稍候…
              </div>
            )
          )}
        </div>
      ) : isNight ? (
        /* ── 5a. 深夜专属状态卡（不再残留白天的过时发言） ── */
        <div className="stage__settled">
          <div className="stage__card stage__card--night">
            <div className="stage__card-head">
              <span className="stage__event-dot" />
              <span className="stage__card-kind">第 {state.day + 1} 夜 · 静默进行中</span>
            </div>
            <div className="stage__card-body stage__card-body--night">
              {nightStageSummary(state, running, godMode)}
            </div>
          </div>
        </div>
      ) : (
        /* ── 5b. 稳定呈现最新公开事件（绝不自动消失） ── */
        <div className="stage__settled">
          {narration && <div className="stage__narration">{narration}</div>}

          {latest && (
            <div className={`stage__card stage__card--${latest.kind}`}>
              <div className="stage__card-head">
                {latest.speakerId !== undefined ? (
                  <span className="stage__speaker-badge">{latest.speakerId} 号</span>
                ) : (
                  <span className="stage__event-dot" />
                )}
                <span className="stage__card-kind">{kindLabel(latest)}</span>
              </div>
              <div className="stage__card-body">
                {latest.kind === 'speech' || latest.kind === 'last_words'
                  ? `“${latest.text}”`
                  : latest.text}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function summarizeRoles(state: GameState): string {
  const wolves = state.players.filter((p) => p.role === 'wolf').length;
  const villagers = state.players.filter((p) => p.role === 'villager').length;
  const gods = state.players.filter((p) => GOD_ROLES.has(p.role)).length;
  const specialNames = Array.from(
    new Set(state.players.filter((p) => GOD_ROLES.has(p.role)).map((p) => ROLE_LABEL[p.role as Role])),
  );
  const parts = [`${wolves} 狼`, `${villagers} 民`];
  if (gods > 0) parts.push(`${gods} 神（${specialNames.join('·')}）`);
  return parts.join(' / ');
}

function computeNarration(state: GameState, running: boolean): string {
  if (running) {
    switch (state.phase) {
      case 'day_intro': {
        const id = state.day_state.speechOrder[0];
        return id ? `${id} 号准备向大家打招呼…` : '初临破冰中…';
      }
      case 'night_wolf':
        return '夜色已深，狼人正在低声商议…';
      case 'night_seer':
        return '预言家睁眼查验中…';
      case 'night_guard':
        return '守卫正在选择今晚的守护目标…';
      case 'night_witch':
        return '女巫正在权衡是否用药…';
      case 'night_demon_hunter':
        return '猎魔人正在观察夜色…';
      case 'day_sheriff_decide':
        return '等待全员决定是否参选警长…';
      case 'day_sheriff_speech': {
        const id = state.day_state.speechOrder[0];
        return id ? `候选人 ${id} 号正在发表竞选陈述…` : '警长竞选发言中…';
      }
      case 'day_sheriff_vote':
        return '警下玩家正在同时投票…';
      case 'day_sheriff_assign':
        return `出局警长 ${state.sheriffId ?? ''} 号正在决定警徽去向…`;
      case 'day_speech': {
        const id = state.day_state.speechOrder[0];
        return id ? `轮到 ${id} 号发言…` : '白昼讨论中…';
      }
      case 'day_pk_speech': {
        const id = state.day_state.speechOrder[0];
        return id ? `平票候选人 ${id} 号正在再次申辩…` : '平票申辩中…';
      }
      case 'day_vote':
        return '全体玩家正在同时暗投…';
      case 'day_vote_pk':
        return '正在进行平票再次暗投…';
      case 'day_last_words_night':
      case 'day_last_words_vote':
        return '出局者正在留下最后的话…';
      case 'day_hunter_shoot':
        return '猎人正在决定是否扣动扳机…';
      default:
        return '';
    }
  }

  switch (state.phase) {
    case 'day_intro': {
      const id = state.day_state.speechOrder[0];
      return id ? `下一位打招呼：${id} 号` : '初见即将结束，夜幕将至';
    }
    case 'day_speech': {
      const id = state.day_state.speechOrder[0];
      return id ? `下一位发言：${id} 号` : '发言结束，即将进入投票';
    }
    case 'day_pk_speech': {
      const id = state.day_state.speechOrder[0];
      return id ? `下一位申辩：${id} 号` : '即将再次投票';
    }
    case 'day_vote':
      return '点击「推进一步」开启全员同时暗投';
    case 'day_vote_pk':
      return '点击「推进一步」开启平票再次暗投';
    default:
      return '';
  }
}

function latestVisibleEvent(state: GameState): PublicEvent | undefined {
  for (let i = state.publicLog.length - 1; i >= 0; i--) {
    const e = state.publicLog[i];
    if (
      e.kind === 'speech' ||
      e.kind === 'last_words' ||
      e.kind === 'announce_death' ||
      e.kind === 'no_death' ||
      e.kind === 'vote_result' ||
      e.kind === 'hunter_shot'
    ) {
      return e;
    }
  }
  return undefined;
}

function kindLabel(e: PublicEvent): string {
  if (e.phase === 'day_intro' && e.kind === 'speech') return '初见';
  switch (e.kind) {
    case 'speech':
      return e.phase === 'day_pk_speech'
        ? '平票申辩'
        : e.phase === 'day_sheriff_speech'
          ? '竞选发言'
          : '白昼发言';
    case 'last_words':
      return '遗言';
    case 'announce_death':
      return '破晓消息';
    case 'no_death':
      return '平安夜';
    case 'vote_result':
      return '表决结果';
    case 'hunter_shot':
      return '猎人开枪';
    default:
      return '';
  }
}

function nightStageSummary(state: GameState, running: boolean, godMode: boolean): string {
  const stepText: Partial<Record<GameState['phase'], string>> = {
    night_wolf: running ? '狼人正在低声商议今晚目标…' : '夜色已深，等待狼人睁眼商议。',
    night_seer: running ? '预言家正在静默查验…' : '轮到预言家睁眼查验。',
    night_guard: running ? '守卫正在决定今晚的守护目标…' : '轮到守卫决定守护目标。',
    night_witch: running ? '女巫正在凝视手中双药…' : '轮到女巫决定是否用药。',
    night_demon_hunter: running ? '猎魔人正在夜色中审视众人…' : '轮到猎魔人决定是否狩猎。',
  };

  const base = stepText[state.phase] ?? '夜幕低垂，众人闭眼。';
  if (!godMode) return base;

  const hints: string[] = [];
  if (state.night.wolfKillTargetId !== undefined) {
    hints.push(`狼队已锁定 ${state.night.wolfKillTargetId} 号`);
  }
  if (state.night.seerCheckedId !== undefined) {
    hints.push(
      `预言家查验 ${state.night.seerCheckedId} 号（${state.night.seerCheckedIsWolf ? '狼人' : '好人'}）`,
    );
  }
  if (state.night.guardTargetId !== undefined) {
    hints.push(`守卫守护了 ${state.night.guardTargetId} 号`);
  }
  if (state.night.witchSavedTonight) {
    hints.push('女巫使用了解药');
  } else if (state.night.witchPoisonTargetId !== undefined) {
    hints.push(`女巫毒杀了 ${state.night.witchPoisonTargetId} 号`);
  }

  return hints.length > 0 ? `${base}\n${hints.join(' · ')}` : base;
}
