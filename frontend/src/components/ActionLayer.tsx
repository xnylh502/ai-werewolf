// 桌面动作特效层。
// 叠在 table-ring 上方,根据当前 phase / state 渲染连线和粒子。
//   - 白天投票:每个投票者 → 目标的箭头
//   - 夜晚狼刀(god view):狼 → 目标的红色血迹连线
//   - 夜晚女巫(god view):女巫 → 救/毒目标的光晕
//   - 夜晚预言家(god view):预言家 → 查验目标的蓝色光线
//   - 猎人开枪:猎人 → 目标的子弹轨迹

import { useMemo } from 'react';
import type { GameState } from '../game/types';
import './ActionLayer.css';

interface Props {
  state: GameState;
  /** 容器尺寸,因为 SVG viewBox 用相对坐标计算 */
  godMode: boolean;
}

interface SeatPos {
  id: number;
  // 相对中心,单位 % (50% 中心,座位在 ring-r 半径上)
  // viewBox 是 100×100,所以中心在 (50, 50),座位距中心约 40 单位(对应 ring-r)
  x: number;
  y: number;
}

const SEAT_RADIUS = 40; // viewBox 单位

function computeSeats(playerCount: number): SeatPos[] {
  return Array.from({ length: playerCount }, (_, i) => {
    const angle = (i / playerCount) * Math.PI * 2 - Math.PI / 2;
    return {
      id: i + 1,
      x: 50 + Math.cos(angle) * SEAT_RADIUS,
      y: 50 + Math.sin(angle) * SEAT_RADIUS,
    };
  });
}

export function ActionLayer({ state, godMode }: Props) {
  const seats = useMemo(() => computeSeats(state.players.length), [state.players.length]);
  const seatPos = (id: number) => seats[id - 1] ?? { id, x: 50, y: 50 };

  // 决定渲染哪种特效
  const phase = state.phase;
  const isNight = phase.startsWith('night');
  const isVotePhase = phase === 'day_vote' || phase === 'day_vote_pk';

  // ────── 投票连线 ──────
  const voteLines = useMemo(() => {
    if (!isVotePhase) return [];
    const out: { from: SeatPos; to: SeatPos; voterId: number }[] = [];
    for (const [voterStr, targetId] of Object.entries(state.day_state.votes)) {
      if (targetId == null) continue;
      const voterId = Number(voterStr);
      out.push({ from: seatPos(voterId), to: seatPos(targetId), voterId });
    }
    return out;
  }, [state.day_state.votes, isVotePhase, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // ────── 夜晚 god view 特效 ──────
  const wolfTargetLine = useMemo(() => {
    if (!godMode || !isNight) return null;
    const target = state.night.wolfKillTargetId;
    if (target === undefined) return null;
    const wolves = state.players.filter((p) => p.alive && p.role === 'wolf');
    if (wolves.length === 0) return null;
    return { from: wolves.map((w) => seatPos(w.id)), to: seatPos(target) };
  }, [state.night.wolfKillTargetId, isNight, godMode, state.players, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  const seerLine = useMemo(() => {
    if (!godMode || !isNight) return null;
    const target = state.night.seerCheckedId;
    if (target === undefined) return null;
    const seer = state.players.find((p) => p.alive && p.role === 'seer');
    if (!seer) return null;
    return {
      from: seatPos(seer.id),
      to: seatPos(target),
      isWolf: state.night.seerCheckedIsWolf,
    };
  }, [state.night.seerCheckedId, state.night.seerCheckedIsWolf, isNight, godMode, state.players, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  const witchHealPos = useMemo(() => {
    if (!godMode || !isNight) return null;
    if (!state.night.witchSavedTonight) return null;
    const target = state.night.wolfKillTargetId;
    if (target === undefined) return null;
    return seatPos(target);
  }, [state.night.witchSavedTonight, state.night.wolfKillTargetId, isNight, godMode, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  const witchPoisonPos = useMemo(() => {
    if (!godMode || !isNight) return null;
    const target = state.night.witchPoisonTargetId;
    if (target === undefined) return null;
    return seatPos(target);
  }, [state.night.witchPoisonTargetId, isNight, godMode, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // ────── 猎人开枪轨迹(取最近一条 hunter_shot 事件) ──────
  const hunterShot = useMemo(() => {
    if (phase !== 'day_hunter_shoot' && phase !== 'game_over' && phase !== 'night_wolf')
      return null;
    for (let i = state.publicLog.length - 1; i >= 0; i--) {
      const e = state.publicLog[i];
      if (e.kind === 'hunter_shot' && e.speakerId !== undefined && e.targetId !== undefined) {
        // 只展示最近 1 天内的
        if (e.day < state.day - 1) return null;
        return { from: seatPos(e.speakerId), to: seatPos(e.targetId), key: i };
      }
    }
    return null;
  }, [state.publicLog, state.day, phase, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <svg
      className="action-layer"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        {/* 箭头标记 */}
        <marker
          id="arrow-vote"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="oklch(80% 0.16 60)" />
        </marker>
        <marker
          id="arrow-wolf"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="4"
          markerHeight="4"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="oklch(70% 0.22 25)" />
        </marker>
        <marker
          id="arrow-bullet"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="oklch(85% 0.16 60)" />
        </marker>
        <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="0.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* 投票箭头 */}
      {voteLines.map((v, i) => (
        <line
          key={`vote-${v.voterId}-${i}`}
          className="action-vote-line"
          x1={v.from.x}
          y1={v.from.y}
          x2={v.to.x}
          y2={v.to.y}
          markerEnd="url(#arrow-vote)"
        />
      ))}

      {/* 夜晚:狼刀连线(god view) */}
      {wolfTargetLine?.from.map((f, i) => (
        <line
          key={`wolf-${i}`}
          className="action-wolf-line"
          x1={f.x}
          y1={f.y}
          x2={wolfTargetLine.to.x}
          y2={wolfTargetLine.to.y}
          markerEnd="url(#arrow-wolf)"
        />
      ))}
      {wolfTargetLine && (
        <circle
          className="action-wolf-target"
          cx={wolfTargetLine.to.x}
          cy={wolfTargetLine.to.y}
          r="6"
        />
      )}

      {/* 夜晚:预言家查验(god view) */}
      {seerLine && (
        <>
          <line
            className={`action-seer-line ${seerLine.isWolf ? 'is-wolf' : 'is-good'}`}
            x1={seerLine.from.x}
            y1={seerLine.from.y}
            x2={seerLine.to.x}
            y2={seerLine.to.y}
          />
          <circle
            className={`action-seer-eye ${seerLine.isWolf ? 'is-wolf' : 'is-good'}`}
            cx={seerLine.to.x}
            cy={seerLine.to.y}
            r="4"
            filter="url(#glow)"
          />
        </>
      )}

      {/* 夜晚:女巫救人(god view) */}
      {witchHealPos && (
        <g className="action-witch-heal" transform={`translate(${witchHealPos.x},${witchHealPos.y})`}>
          <circle r="6" filter="url(#glow)" />
          <text textAnchor="middle" y="1.6">＋</text>
        </g>
      )}

      {/* 夜晚:女巫毒人(god view) */}
      {witchPoisonPos && (
        <g className="action-witch-poison" transform={`translate(${witchPoisonPos.x},${witchPoisonPos.y})`}>
          <circle r="6" filter="url(#glow)" />
          <text textAnchor="middle" y="1.8">☠</text>
        </g>
      )}

      {/* 猎人开枪轨迹 */}
      {hunterShot && (
        <line
          key={`hunter-${hunterShot.key}`}
          className="action-hunter-line"
          x1={hunterShot.from.x}
          y1={hunterShot.from.y}
          x2={hunterShot.to.x}
          y2={hunterShot.to.y}
          markerEnd="url(#arrow-bullet)"
        />
      )}
    </svg>
  );
}
