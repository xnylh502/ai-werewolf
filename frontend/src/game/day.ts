// 白天阶段动作处理。
// 核心改进：
// 1. 支持开局“初临圆桌”破冰发言（day_intro -> night_wolf）
// 2. 全面使用 transitionPhase，根治警长死亡交接覆盖 pendingSheriffRecoverPhase 导致的死锁
// 3. 真正的暗投同时结算（支持批量录入投票、PK 阶段自动排除 PK 候选人投票权）
// 4. 白痴被投票出局时直接翻牌免死，不再先留遗言再复活
// 5. 仅第一夜死者留遗言，后续夜晚无遗言，节奏更干净紧凑

import {
  checkAndApplyWinner,
  killPlayer,
  pushPrivate,
  pushPublic,
  transitionPhase,
  updatePlayer,
} from './engine';
import { applyNightDeathsAndAnnounce } from './night';
import { findPlayer, RULES } from './rules';
import type { GameState } from './types';
import { ROLE_LABEL } from './types';

// ============================================================
// 开局破冰：每位玩家在第一夜前简单打个招呼
// ============================================================
export function recordIntroSpeech(
  state: GameState,
  playerId: number,
  thinking: string,
  speech: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '初见发言' });
  next = pushPublic(next, { kind: 'speech', text: speech, speakerId: playerId });
  const remaining = next.day_state.speechOrder.filter((id) => id !== playerId);
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speeches: { ...next.day_state.speeches, [playerId]: speech },
      speechOrder: remaining,
    },
  };
  if (remaining.length === 0) {
    return transitionPhase(next, 'night_wolf');
  }
  return next;
}

// ============================================================
// 公布死讯后 → 检查遗言 / 猎人开枪 / 警徽交接 → 进入白天发言
// ============================================================
export function afterAnnounceDeath(state: GameState): GameState {
  if (state.winner) return state;
  const fresh = state.players.filter((p) => !p.alive && p.deathDay === state.day);

  // 仅第一天早晨（第一夜出局）留遗言；后续夜晚出局无遗言
  const allowNightLastWords = !RULES.firstNightOnlyLastWords || state.day === 1;
  if (fresh.length > 0 && allowNightLastWords) {
    return transitionPhase(state, 'day_last_words_night');
  }

  // 无遗言时直接检查昨夜是否有可开枪的猎人
  const hunters = fresh.filter((p) => p.role === 'hunter' && p.hunterCanShoot);
  if (hunters.length > 0) {
    return transitionPhase(state, 'day_hunter_shoot', {
      pendingHunterShooterId: hunters[0].id,
      pendingHunterContext: 'night',
    });
  }

  return startSpeechPhase(state);
}

// ============================================================
// 准备白天发言顺序
// ============================================================
export function startSpeechPhase(state: GameState): GameState {
  const order = computeSpeechOrder(state);
  return transitionPhase(state, 'day_speech', {
    speechOrder: order,
    speeches: {},
    votes: {},
    pkCandidates: undefined,
    pendingExecuteId: undefined,
    pendingHunterShooterId: undefined,
    pendingHunterContext: undefined,
  });
}

export function computeSpeechOrder(state: GameState): number[] {
  const total = state.players.length;
  const alivePlayers = state.players.filter((p) => p.alive);
  if (alivePlayers.length === 0) return [];

  const sheriff =
    state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;

  if (sheriff && sheriff.alive && state.day_state.sheriffDecidedOrder) {
    const order: number[] = [];
    const sid = sheriff.id;
    const clockwise = state.day_state.sheriffDecidedOrder === 'clockwise';
    for (let i = 1; i < total; i++) {
      const id = clockwise
        ? ((sid + i - 1) % total) + 1
        : ((sid - i - 1 + total * 2) % total) + 1;
      const p = findPlayer(state.players, id);
      if (p?.alive && id !== sid) order.push(id);
    }
    // 警长最后归票发言
    order.push(sid);
    return order;
  }

  const lastDeaths = state.publicLog
    .filter((e) => e.kind === 'announce_death' && e.day === state.day)
    .flatMap((e) => (e.meta?.deaths as number[]) ?? []);
  const startAfter = lastDeaths.length > 0 ? Math.min(...lastDeaths) : 0;

  const order: number[] = [];
  for (let i = 1; i <= total; i++) {
    const id = ((startAfter + i - 1) % total) + 1;
    const p = findPlayer(state.players, id);
    if (p?.alive) order.push(id);
  }
  return order;
}

// ============================================================
// 白天发言（含普通发言 & 平票 PK 发言）
// ============================================================
export function recordSpeech(
  state: GameState,
  playerId: number,
  thinking: string,
  speech: string,
): GameState {
  let next = pushPrivate(state, {
    playerId,
    thinking,
    action: state.phase === 'day_pk_speech' ? 'PK 发言' : '白天发言',
  });
  next = pushPublic(next, { kind: 'speech', text: speech, speakerId: playerId });

  const remaining = next.day_state.speechOrder.filter((id) => id !== playerId);
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speeches: { ...next.day_state.speeches, [playerId]: speech },
      speechOrder: remaining,
    },
  };

  if (remaining.length === 0) {
    const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
    return transitionPhase(next, nextPhase, { votes: {} });
  }
  return next;
}

// ============================================================
// 白天投票：支持暗投批量结算 & 单人记录
// ============================================================
export function getEligibleVoters(state: GameState): number[] {
  const isPk = state.phase === 'day_vote_pk';
  const pkSet = new Set(isPk ? (state.day_state.pkCandidates ?? []) : []);
  return state.players
    .filter((p) => p.alive && !p.idiotRevealed && !pkSet.has(p.id))
    .map((p) => p.id);
}

export interface VoteEntry {
  voterId: number;
  targetId: number | null;
  thinking: string;
  voteSpeech?: string;
}

/** 一次性录入本轮全部暗投并立即亮票结算 */
export function recordVotesBatch(state: GameState, entries: VoteEntry[]): GameState {
  let next = state;
  const votes: Record<number, number | null> = { ...state.day_state.votes };

  for (const e of entries) {
    next = pushPrivate(next, {
      playerId: e.voterId,
      thinking: e.thinking,
      action: e.targetId === null ? '弃票' : `投票给 ${e.targetId} 号`,
    });
    const speechPart = e.voteSpeech ? `（${e.voteSpeech}）` : '';
    next = pushPublic(next, {
      kind: 'vote',
      text:
        e.targetId === null
          ? `${e.voterId} 号弃票${speechPart}`
          : `${e.voterId} 号投给 ${e.targetId} 号${speechPart}`,
      speakerId: e.voterId,
      targetId: e.targetId ?? undefined,
    });
    votes[e.voterId] = e.targetId;
  }

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      votes,
    },
  };

  return resolveVote(next);
}

/** 单人投票接口（保留以方便测试或手动逐步推进） */
export function recordVote(
  state: GameState,
  voterId: number,
  targetId: number | null,
  thinking: string,
  voteSpeech?: string,
): GameState {
  let next = pushPrivate(state, {
    playerId: voterId,
    thinking,
    action: targetId === null ? '弃票' : `投票给 ${targetId} 号`,
  });
  const speechPart = voteSpeech ? `（${voteSpeech}）` : '';
  next = pushPublic(next, {
    kind: 'vote',
    text:
      targetId === null
        ? `${voterId} 号弃票${speechPart}`
        : `${voterId} 号投给 ${targetId} 号${speechPart}`,
    speakerId: voterId,
    targetId: targetId ?? undefined,
  });
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      votes: { ...next.day_state.votes, [voterId]: targetId },
    },
  };

  const eligible = getEligibleVoters(next);
  const votedCount = eligible.filter((id) => id in next.day_state.votes).length;
  if (votedCount >= eligible.length) {
    return resolveVote(next);
  }
  return next;
}

export function resolveVote(state: GameState): GameState {
  const tally: Record<number, number> = {};
  for (const [voterStr, target] of Object.entries(state.day_state.votes)) {
    if (target == null) continue;
    const voterId = Number(voterStr);
    const weight = state.sheriffId === voterId ? 1.5 : 1.0;
    tally[target] = (tally[target] ?? 0) + weight;
  }
  const entries = Object.entries(tally).map(([id, n]) => [Number(id), n] as const);

  if (entries.length === 0) {
    const next = pushPublic(state, {
      kind: 'vote_result',
      text: '全员弃票，今日无人出局。',
    });
    return enterNextNight(next);
  }

  const maxVotes = Math.max(...entries.map(([, n]) => n));
  const top = entries
    .filter(([, n]) => n === maxVotes)
    .map(([id]) => id)
    .sort((a, b) => a - b);

  // 首次平票 -> 检查是否有非候选人可参与 PK 投票
  if (top.length > 1 && state.phase !== 'day_vote_pk') {
    const nonPkVoters = state.players.filter(
      (p) => p.alive && !p.idiotRevealed && !top.includes(p.id),
    );
    if (nonPkVoters.length === 0) {
      const next = pushPublic(state, {
        kind: 'vote_result',
        text: `平票（${top.map((i) => `${i} 号`).join('、')}），场上无其余投票人，今日无人出局。`,
      });
      return enterNextNight(next);
    }

    const next = pushPublic(state, {
      kind: 'vote_result',
      text: `平票：${top.map((i) => `${i} 号`).join('、')} 各得 ${maxVotes} 票，进入再次申辩。`,
      meta: { pk: top, tally },
    });
    return transitionPhase(next, 'day_pk_speech', {
      pkCandidates: top,
      speechOrder: [...top],
      speeches: {},
      votes: {},
    });
  }

  if (top.length > 1 && state.phase === 'day_vote_pk') {
    const next = pushPublic(state, {
      kind: 'vote_result',
      text: '再次平票，今日无人出局。',
      meta: { tally },
    });
    return enterNextNight(next);
  }

  const outId = top[0];
  const next = pushPublic(state, {
    kind: 'vote_result',
    text: `${outId} 号得票最高（${maxVotes} 票），被投票放逐。`,
    targetId: outId,
    meta: { tally },
  });
  return prepareExecute(next, outId);
}

// ============================================================
// 警长竞选流程（第 1 天死讯公布前）
// ============================================================
export function recordSheriffDecisionsBatch(
  state: GameState,
  decisions: { playerId: number; wantToRun: boolean; thinking: string }[],
): GameState {
  let next = state;
  const candidates: number[] = [];

  for (const d of decisions) {
    next = pushPrivate(next, {
      playerId: d.playerId,
      thinking: d.thinking,
      action: d.wantToRun ? '警长竞选：参选' : '警长竞选：不参选',
    });
    if (d.wantToRun) candidates.push(d.playerId);
  }

  candidates.sort((a, b) => a - b);
  const aliveCount = next.players.filter((p) => p.alive).length;

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffCandidates: candidates,
      speechOrder: [],
    },
  };

  if (candidates.length === 0) {
    next = pushPublic(next, {
      kind: 'vote_result',
      text: '无人参选警长，本局无警长。',
    });
    return finishSheriffElection(next);
  }

  if (candidates.length >= aliveCount) {
    next = pushPublic(next, {
      kind: 'vote_result',
      text: '全员参选，无人投票，警徽流失。',
    });
    return finishSheriffElection(next);
  }

  if (candidates.length === 1) {
    const sole = candidates[0];
    next = updatePlayer(next, sole, { isSheriff: true });
    next = { ...next, sheriffId: sole };
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `仅 ${sole} 号参选警长，自动当选警长。`,
      targetId: sole,
    });
    return finishSheriffElection(next);
  }

  next = pushPublic(next, {
    kind: 'phase_change',
    text: `参选警长名单：${candidates.map((id) => `${id} 号`).join('、')}，开始依次发言。`,
  });

  return transitionPhase(next, 'day_sheriff_speech', {
    sheriffCandidates: candidates,
    speechOrder: [...candidates],
  });
}

export function recordSheriffSpeech(
  state: GameState,
  playerId: number,
  speech: string,
  thinking: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '警长竞选发言' });
  next = pushPublic(next, {
    kind: 'speech',
    text: `【竞选警长】${speech}`,
    speakerId: playerId,
  });

  const remaining = next.day_state.speechOrder.filter((id) => id !== playerId);
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speechOrder: remaining,
    },
  };

  if (remaining.length === 0) {
    const candidates = next.day_state.sheriffCandidates ?? [];
    const voters = next.players
      .filter((p) => p.alive && !candidates.includes(p.id))
      .map((p) => p.id);
    return transitionPhase(next, 'day_sheriff_vote', {
      speechOrder: voters,
      sheriffVotes: {},
    });
  }
  return next;
}

export function recordSheriffVotesBatch(
  state: GameState,
  votes: { voterId: number; targetId: number | null; thinking: string }[],
): GameState {
  let next = state;
  const voteMap: Record<number, number | null> = { ...(state.day_state.sheriffVotes ?? {}) };

  for (const v of votes) {
    next = pushPrivate(next, {
      playerId: v.voterId,
      thinking: v.thinking,
      action: v.targetId === null ? '警徽投票：弃票' : `警徽投票：投给 ${v.targetId} 号`,
    });
    next = pushPublic(next, {
      kind: 'vote',
      text:
        v.targetId === null
          ? `${v.voterId} 号在警长投票中弃票`
          : `${v.voterId} 号把警徽投给 ${v.targetId} 号`,
      speakerId: v.voterId,
      targetId: v.targetId ?? undefined,
    });
    voteMap[v.voterId] = v.targetId;
  }

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffVotes: voteMap,
      speechOrder: [],
    },
  };

  const tally: Record<number, number> = {};
  for (const target of Object.values(voteMap)) {
    if (target === null) continue;
    tally[target] = (tally[target] ?? 0) + 1;
  }

  const entries = Object.entries(tally).map(([id, n]) => [Number(id), n] as const);
  if (entries.length === 0) {
    next = pushPublic(next, {
      kind: 'vote_result',
      text: '警长选举全员弃票，本局无警长。',
    });
    return finishSheriffElection(next);
  }

  const maxVotes = Math.max(...entries.map(([, n]) => n));
  const top = entries
    .filter(([, n]) => n === maxVotes)
    .map(([id]) => id)
    .sort((a, b) => a - b);

  if (top.length > 1) {
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `警长选举平票（${top.map((id) => `${id} 号`).join('、')} 各得 ${maxVotes} 票），本局警徽流失。`,
    });
    return finishSheriffElection(next);
  }

  const winnerId = top[0];
  next = updatePlayer(next, winnerId, { isSheriff: true });
  next = { ...next, sheriffId: winnerId };
  next = pushPublic(next, {
    kind: 'vote_result',
    text: `${winnerId} 号以 ${maxVotes} 票当选警长。`,
    targetId: winnerId,
  });

  return finishSheriffElection(next);
}

/** 警长竞选收尾：正式结算并公布第 1 天昨夜死讯 */
function finishSheriffElection(state: GameState): GameState {
  const pendingDeaths = state.night.pendingDeaths ?? {};
  const immune = state.night.demonHunterImmune ?? false;
  return applyNightDeathsAndAnnounce(state, pendingDeaths, immune);
}

export function recordSheriffAssign(
  state: GameState,
  fromId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  let next = pushPrivate(state, {
    playerId: fromId,
    thinking,
    action: targetId === null ? '撕毁警徽' : `移交警徽给 ${targetId} 号`,
  });

  next = updatePlayer(next, fromId, { isSheriff: false });

  const validTarget = targetId !== null ? findPlayer(next.players, targetId) : undefined;
  if (validTarget && validTarget.alive) {
    next = updatePlayer(next, validTarget.id, { isSheriff: true });
    next = { ...next, sheriffId: validTarget.id };
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `出局警长 ${fromId} 号将警徽移交给了 ${validTarget.id} 号。`,
      targetId: validTarget.id,
    });
  } else {
    next = { ...next, sheriffId: undefined };
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `出局警长 ${fromId} 号选择撕毁警徽，本局此后无警长。`,
    });
  }

  const recover = next.day_state.pendingSheriffRecoverPhase ?? 'night_wolf';
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      pendingSheriffRecoverPhase: undefined,
    },
  };

  // 如果恢复阶段是白天发言且现在有了新警长，清空旧的发言方向让新警长决定
  if (recover === 'day_speech') {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        sheriffDecidedOrder: undefined,
        speechOrder: computeSpeechOrder(next),
      },
    };
  }

  return transitionPhase(next, recover);
}

// ============================================================
// 处决流程：先检查白痴翻牌免死 → 否则遗言 → 死亡 → 猎人开枪? → 下一夜
// ============================================================
function prepareExecute(state: GameState, outId: number): GameState {
  const out = findPlayer(state.players, outId);

  // 白痴首次被放逐时直接翻牌免死，不留遗言、不出局
  if (out?.role === 'idiot' && !out.idiotRevealed) {
    let next = updatePlayer(state, outId, { idiotRevealed: true });
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `${outId} 号翻开身份牌：他是【白痴】，免于本次放逐！此后他将继续留在场上发言，但失去投票权。`,
      speakerId: outId,
    });
    return enterNextNight(next);
  }

  return transitionPhase(state, 'day_last_words_vote', {
    pendingExecuteId: outId,
    pendingHunterShooterId: outId,
  });
}

export function recordLastWords(
  state: GameState,
  playerId: number,
  thinking: string,
  words: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '遗言' });
  next = pushPublic(next, { kind: 'last_words', text: words, speakerId: playerId });

  // ── 投票放逐者的遗言 ──
  if (next.phase === 'day_last_words_vote') {
    const outId = next.day_state.pendingExecuteId ?? playerId;
    const out = findPlayer(next.players, outId);
    next = killPlayer(next, outId, 'vote_out');

    if (next.options.revealRoleOnDeath && out) {
      next = pushPublic(next, {
        kind: 'announce_death',
        text: `${outId} 号出局，翻牌身份为【${ROLE_LABEL[out.role]}】。`,
        speakerId: outId,
      });
    }

    next = checkAndApplyWinner(next);
    if (next.winner) return next;

    if (out?.role === 'hunter' && out.hunterCanShoot) {
      return transitionPhase(next, 'day_hunter_shoot', {
        pendingHunterShooterId: outId,
        pendingHunterContext: 'vote',
      });
    }
    return enterNextNight(next);
  }

  // ── 昨夜死者的遗言 ──
  if (next.phase === 'day_last_words_night') {
    const fresh = next.players.filter((p) => !p.alive && p.deathDay === next.day);
    const said = new Set(
      next.publicLog
        .filter((e) => e.kind === 'last_words' && e.day === next.day)
        .map((e) => e.speakerId),
    );
    const remaining = fresh.filter((p) => !said.has(p.id));
    if (remaining.length > 0) {
      return next;
    }

    const hunters = fresh.filter((p) => p.role === 'hunter' && p.hunterCanShoot);
    if (hunters.length > 0) {
      return transitionPhase(next, 'day_hunter_shoot', {
        pendingHunterShooterId: hunters[0].id,
        pendingHunterContext: 'night',
      });
    }
    return startSpeechPhase(next);
  }

  return next;
}

// ============================================================
// 猎人开枪
// ============================================================
export function hunterShoot(
  state: GameState,
  hunterId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  let next = pushPrivate(state, {
    playerId: hunterId,
    thinking,
    action: targetId === null ? '猎人选择不开枪' : `猎人开枪带走 ${targetId} 号`,
  });

  if (targetId !== null) {
    const target = findPlayer(next.players, targetId);
    next = killPlayer(next, targetId, 'hunter_shot');
    const roleHint =
      next.options.revealRoleOnDeath && target ? `（${ROLE_LABEL[target.role]}）` : '';
    next = pushPublic(next, {
      kind: 'hunter_shot',
      text: `${hunterId} 号亮出猎人身份，开枪带走了 ${targetId} 号${roleHint}。`,
      speakerId: hunterId,
      targetId,
    });
  } else {
    next = pushPublic(next, {
      kind: 'hunter_shot',
      text: `${hunterId} 号亮出猎人身份，选择收枪不带人。`,
      speakerId: hunterId,
    });
  }

  next = checkAndApplyWinner(next);
  if (next.winner) return next;

  const context = next.day_state.pendingHunterContext;
  if (context === 'night') {
    return startSpeechPhase(next);
  }
  return enterNextNight(next);
}

// ============================================================
// 进入下一夜（由 transitionPhase 统一拦截死警长并重置临时状态）
// ============================================================
export function enterNextNight(state: GameState): GameState {
  return transitionPhase(state, 'night_wolf');
}
