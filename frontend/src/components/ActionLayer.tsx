// 桌面轨迹层：投票指向、上帝视角夜间行动轨迹（狼刀/预言查验/守卫/女巫/猎魔人）、猎人开枪。

import { useMemo } from 'react';
import type { GameState } from '../game/types';
import './ActionLayer.css';

interface Props {
  state: GameState;
  godMode: boolean;
}

interface SeatPos {
  id: number;
  x: number;
  y: number;
}

const SEAT_RADIUS = 41;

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

  const phase = state.phase;
  const isNight = phase.startsWith('night');
  const isVotePhase =
    phase === 'day_vote' || phase === 'day_vote_pk' || phase === 'day_last_words_vote';

  // 投票指向线（亮票后保留在放逐遗言阶段让观战者看清票型）
  const voteLines = useMemo(() => {
    if (!isVotePhase) return [];
    const out: { from: SeatPos; to: SeatPos; voterId: number; isSheriff: boolean }[] = [];
    for (const [voterStr, targetId] of Object.entries(state.day_state.votes)) {
      if (targetId == null) continue;
      const voterId = Number(voterStr);
      out.push({
        from: seatPos(voterId),
        to: seatPos(targetId),
        voterId,
        isSheriff: state.sheriffId === voterId,
      });
    }
    return out;
  }, [state.day_state.votes, state.sheriffId, isVotePhase, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // 夜晚狼刀（上帝视角）
  const wolfLine = useMemo(() => {
    if (!godMode || !isNight || state.night.wolfKillTargetId === undefined) return null;
    const wolves = state.players.filter((p) => p.alive && p.role === 'wolf');
    if (wolves.length === 0) return null;
    return {
      from: wolves.map((w) => seatPos(w.id)),
      to: seatPos(state.night.wolfKillTargetId),
    };
  }, [state.night.wolfKillTargetId, isNight, godMode, state.players, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // 夜晚预言家（上帝视角）
  const seerLine = useMemo(() => {
    if (!godMode || !isNight || state.night.seerCheckedId === undefined) return null;
    const seer = state.players.find((p) => p.alive && p.role === 'seer');
    if (!seer) return null;
    return {
      from: seatPos(seer.id),
      to: seatPos(state.night.seerCheckedId),
      isWolf: state.night.seerCheckedIsWolf,
    };
  }, [state.night.seerCheckedId, state.night.seerCheckedIsWolf, isNight, godMode, state.players, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // 夜晚守卫（上帝视角）
  const guardPos = useMemo(() => {
    if (!godMode || !isNight || state.night.guardTargetId === undefined) return null;
    return seatPos(state.night.guardTargetId);
  }, [state.night.guardTargetId, isNight, godMode, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // 夜晚女巫救/毒（上帝视角）
  const witchHealPos = useMemo(() => {
    if (!godMode || !isNight || !state.night.witchSavedTonight || state.night.wolfKillTargetId === undefined) {
      return null;
    }
    return seatPos(state.night.wolfKillTargetId);
  }, [state.night.witchSavedTonight, state.night.wolfKillTargetId, isNight, godMode, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  const witchPoisonPos = useMemo(() => {
    if (!godMode || !isNight || state.night.witchPoisonTargetId === undefined) return null;
    return seatPos(state.night.witchPoisonTargetId);
  }, [state.night.witchPoisonTargetId, isNight, godMode, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  // 猎人开枪轨迹
  const hunterShot = useMemo(() => {
    if (phase !== 'day_hunter_shoot' && phase !== 'game_over' && phase !== 'night_wolf') return null;
    for (let i = state.publicLog.length - 1; i >= 0; i--) {
      const e = state.publicLog[i];
      if (e.kind === 'hunter_shot' && e.speakerId !== undefined && e.targetId !== undefined) {
        if (e.day < state.day - 1) return null;
        return { from: seatPos(e.speakerId), to: seatPos(e.targetId), key: i };
      }
    }
    return null;
  }, [state.publicLog, state.day, phase, seats]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <svg className="action-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
      <defs>
        <marker id="arrow-vote" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="hsl(36 62% 60%)" />
        </marker>
        <marker id="arrow-wolf" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.2" markerHeight="4.2" orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="hsl(8 58% 55%)" />
        </marker>
        <marker id="arrow-bullet" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 1 L 9 5 L 0 9 z" fill="hsl(32 72% 62%)" />
        </marker>
      </defs>

      {voteLines.map((v, i) => (
        <line
          key={`vote-${v.voterId}-${i}`}
          className={`action-vote-line ${v.isSheriff ? 'action-vote-line--sheriff' : ''}`}
          x1={v.from.x}
          y1={v.from.y}
          x2={v.to.x}
          y2={v.to.y}
          markerEnd="url(#arrow-vote)"
        />
      ))}

      {wolfLine?.from.map((f, i) => (
        <line
          key={`wolf-${i}`}
          className="action-wolf-line"
          x1={f.x}
          y1={f.y}
          x2={wolfLine.to.x}
          y2={wolfLine.to.y}
          markerEnd="url(#arrow-wolf)"
        />
      ))}
      {wolfLine && (
        <circle className="action-wolf-target" cx={wolfLine.to.x} cy={wolfLine.to.y} r="5.5" />
      )}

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
            r="4.2"
          />
        </>
      )}

      {guardPos && (
        <circle className="action-guard-ring" cx={guardPos.x} cy={guardPos.y} r="6.4" />
      )}

      {witchHealPos && (
        <circle className="action-witch-heal" cx={witchHealPos.x} cy={witchHealPos.y} r="6" />
      )}

      {witchPoisonPos && (
        <circle className="action-witch-poison" cx={witchPoisonPos.x} cy={witchPoisonPos.y} r="6" />
      )}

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
