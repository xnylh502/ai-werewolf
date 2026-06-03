// 白天阶段的动作处理。

import {
  checkAndApplyWinner,
  killPlayer,
  pushPrivate,
  pushPublic,
  setPhase,
  updatePlayer,
} from './engine';
import { aliveIds, findPlayer } from './rules';
import type { GameState } from './types';

// ============================================================
// 公告完死讯后 → 检查是否有人需要遗言;否则直接进发言
// ============================================================
export function afterAnnounceDeath(state: GameState): GameState {
  const fresh = state.players.filter((p) => !p.alive && p.deathDay === state.day);
  if (fresh.length === 0) return startSpeechPhase(state);
  return setPhase(state, 'day_last_words_night');
}

// ============================================================
// 准备发言顺序(普通白天发言)
// ============================================================
export function startSpeechPhase(state: GameState): GameState {
  const order = computeSpeechOrder(state);
  return {
    ...setPhase(state, 'day_speech'),
    day_state: {
      ...state.day_state,
      speechOrder: order,
      speeches: {},
      votes: {},
      pkCandidates: undefined,
      pendingHunterShooterId: undefined,
      pendingHunterContext: undefined,
    },
  };
}

// 从昨夜死者的下一位开始,按座位顺序;若无人死,从 1 号开始
function computeSpeechOrder(state: GameState): number[] {
  const total = state.players.length;
  const alivePlayers = state.players.filter((p) => p.alive);
  if (alivePlayers.length === 0) return [];

  const sheriff = state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;
  
  // 警长顺/逆时针决定
  if (sheriff && sheriff.alive && state.day_state.sheriffDecidedOrder) {
    const order: number[] = [];
    const sid = sheriff.id;
    const clockwise = state.day_state.sheriffDecidedOrder === 'clockwise';
    
    if (clockwise) {
      // 从警长加1开始顺时针
      for (let i = 1; i < total; i++) {
        const id = ((sid + i - 1) % total) + 1;
        const p = findPlayer(state.players, id);
        if (p?.alive && id !== sid) order.push(id);
      }
    } else {
      // 从警长减1开始逆时针
      for (let i = 1; i < total; i++) {
        const id = ((sid - i - 1 + total * 2) % total) + 1;
        const p = findPlayer(state.players, id);
        if (p?.alive && id !== sid) order.push(id);
      }
    }
    // 警长自己最后一个归票发言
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
// 每个 AI 发言(白天主轮)
// ============================================================
export function recordSpeech(
  state: GameState,
  playerId: number,
  thinking: string,
  speech: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '发言' });
  next = pushPublic(next, { kind: 'speech', text: speech, speakerId: playerId });
  
  // 检测是否被 @ —— 仅在普通白天发言阶段触发,PK / 警长发言阶段不要乱插。
  // 上限大幅放宽:从全场 3 次 改为 单日 10 次(enterNextNight 已重置 replyCountToday)。
  let pendingReplyId: number | undefined = undefined;
  let pendingReplyStep: 'decide' | 'vote' | 'speech' | undefined = undefined;

  if (state.phase === 'day_speech') {
    const match = speech.match(/(?:@|@\s*)(\d+)/);
    if (match) {
      const taggedId = parseInt(match[1], 10);
      const taggedPlayer = state.players.find((p) => p.id === taggedId && p.alive);
      const replyCount = state.day_state.replyCountToday ?? 0;

      if (taggedId !== playerId && taggedPlayer && replyCount < 10) {
        pendingReplyId = taggedId;
        pendingReplyStep = 'decide';
      }
    }
  }

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speeches: { ...next.day_state.speeches, [playerId]: speech },
      speechOrder: next.day_state.speechOrder.filter((id) => id !== playerId),
      ...(pendingReplyId !== undefined ? {
        pendingReplyId,
        pendingReplyStep,
        replyVotes: {},
      } : {}),
    },
  };

  if (next.day_state.speechOrder.length === 0 && pendingReplyId === undefined) {
    // 普通发言阶段说完 → 进投票;PK 发言阶段说完 → 进 PK 投票
    const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
    next = {
      ...setPhase(next, nextPhase),
      day_state: { ...next.day_state, votes: {} }, // 进投票前清空票
    };
  }
  return next;
}

// ============================================================
// 投票:每个活人投一票
// ============================================================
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
    action: targetId === null ? '弃票' : `投票 ${targetId} 号`,
  });
  
  const textSpeech = voteSpeech ? `，并表态：“${voteSpeech}”` : '';
  next = pushPublic(next, {
    kind: 'vote',
    text: targetId === null 
      ? `${voterId} 号弃票${textSpeech}` 
      : `${voterId} 号投给 ${targetId} 号${textSpeech}`,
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

  const voterCount = next.players.filter((p) => p.alive && !p.idiotRevealed).length;
  if (Object.keys(next.day_state.votes).length >= voterCount) {
    next = resolveVote(next);
  }
  return next;
}

function resolveVote(state: GameState): GameState {
  const tally: Record<number, number> = {};
  for (const [voterStr, target] of Object.entries(state.day_state.votes)) {
    if (target == null) continue;
    const voterId = Number(voterStr);
    const isSheriffVote = state.sheriffId === voterId;
    const weight = isSheriffVote ? 1.5 : 1.0;
    tally[target] = (tally[target] ?? 0) + weight;
  }
  const entries = Object.entries(tally).map(([id, n]) => [Number(id), n] as const);

  if (entries.length === 0) {
    const next = pushPublic(state, {
      kind: 'vote_result',
      text: '全员弃票,今日无人出局。',
    });
    return enterNextNight(next);
  }

  const maxVotes = Math.max(...entries.map(([, n]) => n));
  const top = entries.filter(([, n]) => n === maxVotes).map(([id]) => id);

  // 平票:第一轮 → PK 发言;PK 之后再平 → 都不死
  if (top.length > 1 && state.phase !== 'day_vote_pk') {
    let next = pushPublic(state, {
      kind: 'vote_result',
      text: `平票:${top.map((i) => `${i} 号`).join('、')} 进入 PK,候选人先发言。`,
      meta: { pk: top },
    });
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        pkCandidates: top,
        speechOrder: [...top], // PK 候选人按号顺序发言
        speeches: {},
        votes: {},
      },
    };
    return setPhase(next, 'day_pk_speech');
  }

  if (top.length > 1 && state.phase === 'day_vote_pk') {
    const next = pushPublic(state, {
      kind: 'vote_result',
      text: `PK 后再次平票,今日无人出局。`,
    });
    return enterNextNight(next);
  }

  const outId = top[0];
  let next = pushPublic(state, {
    kind: 'vote_result',
    text: `${outId} 号被投票出局（得票 ${maxVotes} 票）。`,
    targetId: outId,
  });
  return prepareExecute(next, outId);
}

// ------------------------------------------------------------
// 警长系统核心动作记录器与决策处理器
// ------------------------------------------------------------
export function recordSheriffDecide(
  state: GameState,
  playerId: number,
  wantToRun: boolean,
  thinking: string,
): GameState {
  let next = pushPrivate(state, {
    playerId,
    thinking,
    action: wantToRun ? '上警参选' : '退水不参选',
  });

  const candidates = next.day_state.sheriffCandidates ?? [];
  const nextCandidates = wantToRun ? [...candidates, playerId] : candidates;

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffCandidates: nextCandidates,
    },
  };
  return next;
}

export function recordSheriffSpeech(
  state: GameState,
  playerId: number,
  speech: string,
  thinking: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '警徽竞选发言' });
  next = pushPublic(next, {
    kind: 'speech',
    text: `【警长宣言】${speech}`,
    speakerId: playerId,
  });
  return next;
}

export function recordSheriffVote(
  state: GameState,
  voterId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  let next = pushPrivate(state, {
    playerId: voterId,
    thinking,
    action: targetId === null ? '弃票' : `投给候选人 ${targetId} 号`,
  });

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffVotes: { ...next.day_state.sheriffVotes, [voterId]: targetId },
    },
  };
  return next;
}

export function resolveSheriffVote(state: GameState): GameState {
  const votes = state.day_state.sheriffVotes ?? {};
  const tally: Record<number, number> = {};
  for (const target of Object.values(votes)) {
    if (target === null) continue;
    tally[target] = (tally[target] ?? 0) + 1;
  }

  const entries = Object.entries(tally).map(([id, n]) => [Number(id), n] as const);

  if (entries.length === 0) {
    let next = pushPublic(state, {
      kind: 'vote_result',
      text: '警长选举全体弃票，本局无警长。',
    });
    // 无人参选/全弃票，恢复到天亮宣布阶段
    return setPhase(next, 'day_announce');
  }

  const maxVotes = Math.max(...entries.map(([, n]) => n));
  const top = entries.filter(([, n]) => n === maxVotes).map(([id]) => id);

  let winnerId: number;
  if (top.length === 1) {
    winnerId = top[0];
  } else {
    // 平票：选择号码小的当选，防止死循环
    winnerId = Math.min(...top);
  }

  let next = updatePlayer(state, winnerId, { isSheriff: true });
  next.sheriffId = winnerId;
  next = pushPublic(next, {
    kind: 'vote_result',
    text: `🎖️ 警徽公投揭晓：${winnerId} 号玩家得票最高（${maxVotes} 票）荣登警长宝座！`,
    targetId: winnerId,
  });

  return next;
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

  // 清除前警长
  next = updatePlayer(next, fromId, { isSheriff: false });

  if (targetId !== null) {
    next = updatePlayer(next, targetId, { isSheriff: true });
    next.sheriffId = targetId;
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `🎖️ 警徽传承：已出局的警长 ${fromId} 号决定将警徽移交给 ${targetId} 号！`,
      targetId,
    });
  } else {
    next.sheriffId = undefined;
    next = pushPublic(next, {
      kind: 'vote_result',
      text: `💥 警徽崩毁：已出局的警长 ${fromId} 号决定撕毁警徽，场上此后无警长！`,
    });
  }

  // 交接完毕，恢复到挂起阶段
  const recover = next.day_state.pendingSheriffRecoverPhase;
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      pendingSheriffRecoverPhase: undefined,
    },
  };
  if (recover) {
    next = setPhase(next, recover);
  }
  return next;
}

// ============================================================
// 处决流程:遗言 → 死亡 → 猎人开枪? → 胜负? → 下一夜
// ============================================================
function prepareExecute(state: GameState, outId: number): GameState {
  return {
    ...setPhase(state, 'day_last_words_vote'),
    day_state: { ...state.day_state, pendingHunterShooterId: outId },
  };
}

export function recordLastWords(
  state: GameState,
  playerId: number,
  thinking: string,
  words: string,
): GameState {
  let next = pushPrivate(state, { playerId, thinking, action: '遗言' });
  next = pushPublic(next, { kind: 'last_words', text: words, speakerId: playerId });

  // ────── 投票出局者的遗言 ──────
  if (next.phase === 'day_last_words_vote') {
    const outId = next.day_state.pendingHunterShooterId!;
    const out = findPlayer(next.players, outId);
    if (out?.role === 'idiot' && !out.idiotRevealed) {
      next = updatePlayer(next, outId, { idiotRevealed: true });
      next = pushPublic(next, {
        kind: 'last_words',
        text: `🛡️ ${outId} 号翻牌自证身份为【白痴】，免于本次放逐！他将继续存活，但失去后续投票权。`,
        speakerId: outId,
      });
      return enterNextNight(next);
    } else {
      next = killPlayer(next, outId, 'vote_out');
      next = checkAndApplyWinner(next);
      if (next.winner) return next;
      if (out?.role === 'hunter' && out.hunterCanShoot) {
        return {
          ...setPhase(next, 'day_hunter_shoot'),
          day_state: { ...next.day_state, pendingHunterContext: 'vote' },
        };
      }
      return enterNextNight(next);
    }
  }

  // ────── 昨夜死者的遗言 ──────
  // 关键:必须等所有夜里死的人都说完遗言,再触发猎人开枪
  if (next.phase === 'day_last_words_night') {
    const fresh = next.players.filter((p) => !p.alive && p.deathDay === next.day);
    const said = new Set(
      next.publicLog
        .filter((e) => e.kind === 'last_words' && e.day === next.day)
        .map((e) => e.speakerId),
    );
    const remaining = fresh.filter((p) => !said.has(p.id));
    if (remaining.length > 0) {
      // 还有死者没说完遗言,继续待在这个阶段
      return next;
    }
    // 全部说完 → 检查是否有要开枪的猎人
    const hunters = fresh.filter((p) => p.role === 'hunter' && p.hunterCanShoot);
    if (hunters.length > 0) {
      return {
        ...setPhase(next, 'day_hunter_shoot'),
        day_state: {
          ...next.day_state,
          pendingHunterShooterId: hunters[0].id,
          pendingHunterContext: 'night',
        },
      };
    }
    return startSpeechPhase(next);
  }

  return next;
}

// ============================================================
// 猎人开枪
// 关键:开完枪后要不要进白天还是进下一夜,取决于上下文
//   - 'night': 猎人是夜里被刀死的 → 开完枪进白天发言
//   - 'vote' : 猎人是投票出局的 → 开完枪进下一夜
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
    next = killPlayer(next, targetId, 'hunter_shot');
    next = pushPublic(next, {
      kind: 'hunter_shot',
      text: `🔫 ${hunterId} 号(猎人)开枪带走 ${targetId} 号`,
      speakerId: hunterId,
      targetId,
    });
  } else {
    next = pushPublic(next, {
      kind: 'hunter_shot',
      text: `🔫 ${hunterId} 号(猎人)选择不开枪`,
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
// 进入下一夜
// ============================================================
export function enterNextNight(state: GameState): GameState {
  return {
    ...setPhase(state, 'night_wolf'),
    night: { witchSavedTonight: false },
    day_state: {
      speechOrder: [],
      speeches: {},
      votes: {},
      // 跨日把所有 day_state 临时字段清干净,避免上一日的残留污染下一日
      // (替换式重置,所有可选字段都重新归零)
      replyCountToday: 0,
      pendingReplyId: undefined,
      pendingReplyStep: undefined,
      replyVotes: undefined,
      sheriffCandidates: undefined,
      sheriffVotes: undefined,
      sheriffDecidedOrder: undefined,
      pendingSheriffRecoverPhase: undefined,
    },
  };
}
