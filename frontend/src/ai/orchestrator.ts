// 把 game/* 的状态机和 ai/agent 串起来:
// 给 UI 提供"前进一步"的接口。每一步会推动一个或多个 AI 行动,然后状态进入下一个阶段。
//
// 关键回调:
//   - onProgress(state):每个 AI 动作完成、state 推进了一截时立即喂给 UI(逐个狼讲完、
//                       每张票出来、每个发言落地都会触发)
//   - onStream(event):每个 AI 输出的每一帧 SSE 流块 — reasoning 和 content 的增量
//                     都通过这个回调出来,UI 拿来做"实时脱口"显示

import type { GameState, Player } from '../game/types';
import { findPlayer } from '../game/rules';
import {
  wolfDiscuss,
  wolfDecideKill,
  seerCheck,
  witchAct,
  guardProtect,
  demonHunterHunt,
} from '../game/night';
import {
  startSpeechPhase,
  recordSpeech,
  recordVote,
  recordLastWords,
  hunterShoot,
  afterAnnounceDeath,
  enterNextNight,
  recordSheriffDecide,
  recordSheriffSpeech,
  recordSheriffVote,
  resolveSheriffVote,
  recordSheriffAssign,
} from '../game/day';
import { pushPrivate, pushPublic, setPhase, killPlayer, checkAndApplyWinner } from '../game/engine';
import {
  askWolfDiscuss,
  askWolfDecide,
  askSeerCheck,
  askWitchAct,
  askSpeech,
  askVote,
  askLastWords,
  askHunterShoot,
  askGuardProtect,
  askWhetherToReply,
  askVoteToReply,
  askPublicReply,
  askDemonHunter,
  askSheriffDecide,
  askSheriffSpeech,
  askSheriffVote,
  askSheriffAssign,
  askSheriffChooseOrder,
  type AgentContext,
  type StreamEvent,
  type ValidationFailure,
} from './agent';
import type { LLMConfig } from './llm';
import type { AmbientSnapshot } from './scene';

export type LLMResolver = (playerId: number) => LLMConfig | null;
export type ProgressCallback = (state: GameState) => void;
export type StreamCallback = (ev: StreamEvent) => void;

export interface RunOptions {
  onProgress?: ProgressCallback;
  onStream?: StreamCallback;
  /** 感知层快照(天气、礼物、雨伞等),会通过 AgentContext 喂给每个 AI */
  ambient?: AmbientSnapshot;
}

function buildCtx(
  state: GameState,
  self: Player | undefined,
  resolve: LLMResolver,
  failures: ValidationFailure[],
  opts: RunOptions,
): AgentContext {
  return {
    state,
    self: self || {} as Player,
    llm: self ? resolve(self.id) : null,
    onValidationFail: (f) => failures.push(f),
    onStream: opts.onStream,
    ambient: opts.ambient,
  };
}

function applyFailures(state: GameState, failures: ValidationFailure[]): GameState {
  let next = state;
  for (const f of failures) {
    next = pushPrivate(next, {
      playerId: f.playerId,
      thinking: `输出无效: ${f.reason}${f.rawOutput ? `\n[raw: ${f.rawOutput.slice(0, 120)}…]` : ''}`,
      action: `⚠️ 校验失败(第 ${f.attempt} 次尝试)`,
    });
  }
  return next;
}

export async function advanceOneStep(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions = {},
): Promise<GameState> {
  if (state.winner) return state;

  try {
    return await advanceOneStepInternal(state, resolve, opts);
  } catch (error: any) {
    const msg = error?.message || String(error);
    if (msg.startsWith('AI_DISCONNECTED:')) {
      const match = msg.match(/AI\s*(\d+)\s*号/);
      if (match) {
        const playerId = parseInt(match[1], 10);
        const nextState = kickPlayerAndRecover(state, playerId, msg);
        opts.onProgress?.(nextState);
        return nextState;
      }
    }
    throw error;
  }
}

export function kickPlayerAndRecover(
  state: GameState,
  playerId: number,
  reason: string,
): GameState {
  console.log(`[Offline Kick] Kicking player ${playerId} from the game. Reason:`, reason);

  // 1. 判定玩家死亡，原因为 'disconnect' (离线被踢)
  let next = killPlayer(state, playerId, 'disconnect');

  // 2. 向公开日志中追加广播，并通知全玩家 (文案对齐 3 次重试)
  next = pushPublic(next, {
    kind: 'speech',
    text: `⚠️ 系统广播：${playerId} 号玩家因神经连接彻底中断（已尝试 3 次重连未响应）被强制踢出游戏并判定死亡出局！`,
  });

  // 3. 处理当前各个阶段受影响的进度
  
  // A. 白天发言处理
  if (next.day_state.speechOrder.includes(playerId)) {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        speechOrder: next.day_state.speechOrder.filter((id) => id !== playerId),
      },
    };
    
    // 如果发言列表空了，推进到投票阶段
    if (next.day_state.speechOrder.length === 0 && (next.phase === 'day_speech' || next.phase === 'day_pk_speech')) {
      const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
      next = {
        ...setPhase(next, nextPhase),
        day_state: { ...next.day_state, votes: {} },
      };
    }
  }

  // B. 被艾特插话流程处理
  if (next.day_state.pendingReplyId === playerId) {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        pendingReplyId: undefined,
        pendingReplyStep: undefined,
        replyVotes: undefined,
      },
    };
    // 如果发言完了，同样推进到投票
    if (next.day_state.speechOrder.length === 0 && (next.phase === 'day_speech' || next.phase === 'day_pk_speech')) {
      const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
      next = {
        ...setPhase(next, nextPhase),
        day_state: { ...next.day_state, votes: {} },
      };
    }
  }

  // C. 如果在被投出遗言阶段被踢
  if (next.day_state.pendingHunterShooterId === playerId && next.phase === 'day_last_words_vote') {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        pendingHunterShooterId: undefined,
      },
    };
    // 遗言中断，直接进入下一夜
    next = enterNextNight(next);
  }

  // D. 如果是在猎人开枪阶段被踢
  if (next.phase === 'day_hunter_shoot' && next.day_state.pendingHunterShooterId === playerId) {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        pendingHunterShooterId: undefined,
      },
    };
    // 猎人开枪失败，直接进下一夜
    next = enterNextNight(next);
  }

  // E. 如果昨晚死者发表遗言时被踢
  if (next.phase === 'day_last_words_night') {
    // 写入遗言占位符以正常结算
    next = pushPublic(next, {
      kind: 'last_words',
      text: `（该玩家已离线断联，遗言环节跳过）`,
      speakerId: playerId,
    });
    
    // 重新检测是否所有的死亡遗言已经完毕
    const fresh = next.players.filter((p) => !p.alive && p.deathDay === next.day);
    const said = new Set(
      next.publicLog
        .filter((e) => e.kind === 'last_words' && e.day === next.day)
        .map((e) => e.speakerId),
    );
    const remaining = fresh.filter((p) => !said.has(p.id));
    if (remaining.length === 0) {
      // 检查是否有要开枪的猎人
      const hunters = fresh.filter((p) => p.role === 'hunter' && p.hunterCanShoot);
      if (hunters.length > 0) {
        next = {
          ...setPhase(next, 'day_hunter_shoot'),
          day_state: {
            ...next.day_state,
            pendingHunterShooterId: hunters[0].id,
            pendingHunterContext: 'night',
          },
        };
      } else {
        next = startSpeechPhase(next);
      }
    }
  }

  // 4. 重查胜负条件
  next = checkAndApplyWinner(next);

  return next;
}

async function advanceOneStepInternal(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions = {},
): Promise<GameState> {
  if (state.winner) return state;

  // 艾特插话回复流拦截
  if (state.day_state.pendingReplyId !== undefined) {
    return runPendingReplyFlow(state, resolve, opts);
  }

  switch (state.phase) {
    case 'lobby':
      return state;

    case 'night_wolf':
      return runNightWolf(state, resolve, opts);

    case 'night_seer':
      return runNightSeer(state, resolve, opts);

    case 'night_guard':
      return runNightGuard(state, resolve, opts);

    case 'night_witch':
      return runNightWitch(state, resolve, opts);

    case 'night_demon_hunter':
      return runNightDemonHunter(state, resolve, opts);

    case 'day_announce':
      return afterAnnounceDeath(state);

    case 'day_last_words_night':
      return runLastWordsNight(state, resolve, opts);

    case 'day_sheriff_decide':
      return runSheriffDecide(state, resolve, opts);

    case 'day_sheriff_speech':
      return runSheriffSpeech(state, resolve, opts);

    case 'day_sheriff_vote':
      return runSheriffVote(state, resolve, opts);

    case 'day_sheriff_assign':
      return runSheriffAssign(state, resolve, opts);

    case 'day_speech':
    case 'day_pk_speech':
      return runOneSpeech(state, resolve, opts);

    case 'day_vote':
    case 'day_vote_pk':
      return runVoteRound(state, resolve, opts);

    case 'day_last_words_vote':
      return runLastWordsVote(state, resolve, opts);

    case 'day_hunter_shoot':
      return runHunterShoot(state, resolve, opts);

    case 'game_over':
      return state;
  }
}

// ============================================================
// 夜晚:狼人 → 讨论(逐个 push) + 拍板
// ============================================================
async function runNightWolf(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  let next = state;
  const wolves = next.players.filter((p) => p.alive && p.role === 'wolf');

  // 若场上已无存活狼人（例如全部掉线），直接作为平安夜处理推进
  if (wolves.length === 0) {
    return wolfDecideKill(next, null);
  }

  for (const w of wolves) {
    const failures: ValidationFailure[] = [];
    const r = await askWolfDiscuss(buildCtx(next, w, resolve, failures, opts));
    next = applyFailures(next, failures);
    next = wolfDiscuss(next, w.id, r.thinking, r.proposal);
    opts.onProgress?.(next);
  }

  const leader = wolves[0];
  const failures: ValidationFailure[] = [];
  const decide = await askWolfDecide(buildCtx(next, leader, resolve, failures, opts));
  next = applyFailures(next, failures);
  next = wolfDecideKill(next, decide.target);
  return next;
}

// ============================================================
// 夜晚:预言家
// ============================================================
async function runNightSeer(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const seer = state.players.find((p) => p.alive && p.role === 'seer');
  if (!seer) return setPhase(state, 'night_guard');
  const failures: ValidationFailure[] = [];
  const r = await askSeerCheck(buildCtx(state, seer, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return seerCheck(next, seer.id, r.target, r.thinking);
}

// ============================================================
// 夜晚:守卫
// ============================================================
async function runNightGuard(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const guard = state.players.find((p) => p.alive && p.role === 'guard');
  if (!guard) {
    // 守卫已死或不存在，直接空守并流转到女巫阶段
    const next = {
      ...state,
      night: { ...state.night, guardTargetId: undefined },
    };
    return setPhase(next, 'night_witch');
  }
  const failures: ValidationFailure[] = [];
  const r = await askGuardProtect(buildCtx(state, guard, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return guardProtect(next, guard.id, r.target, r.thinking);
}

// ============================================================
// 夜晚:女巫
// ============================================================
async function runNightWitch(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const witch = state.players.find((p) => p.alive && p.role === 'witch');
  if (!witch) {
    return witchAct(state, -1, { heal: false, thinking: '(女巫已死)' });
  }
  const failures: ValidationFailure[] = [];
  const r = await askWitchAct(
    buildCtx(state, witch, resolve, failures, opts),
    state.night.wolfKillTargetId,
  );
  const next = applyFailures(state, failures);
  return witchAct(next, witch.id, {
    heal: r.heal,
    poisonTargetId: r.poisonTarget ?? undefined,
    thinking: r.thinking,
  });
}

// ============================================================
// 白天:昨夜死者遗言
// ============================================================
async function runLastWordsNight(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const fresh = state.players.filter((p) => !p.alive && p.deathDay === state.day);
  const said = new Set(
    state.publicLog
      .filter((e) => e.kind === 'last_words' && e.day === state.day)
      .map((e) => e.speakerId),
  );
  const nextSpeaker = fresh.find((p) => !said.has(p.id));
  if (!nextSpeaker) return startSpeechPhase(state);
  const failures: ValidationFailure[] = [];
  const r = await askLastWords(buildCtx(state, nextSpeaker, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordLastWords(next, nextSpeaker.id, r.thinking, r.words);
}

// ============================================================
// 白天:一名玩家发言
// ============================================================
async function runOneSpeech(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  // 如果有警长存活，且还没有决定发言顺序，先在此处强行问警长决定发言顺序！
  const sheriff = state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;
  if (sheriff && sheriff.alive && !state.day_state.sheriffDecidedOrder && state.phase === 'day_speech') {
    return runSheriffChooseOrder(state, resolve, opts);
  }

  const nextId = state.day_state.speechOrder[0];
  if (!nextId) return state;
  const speaker = findPlayer(state.players, nextId);
  if (!speaker) return state;
  const isPk = state.phase === 'day_pk_speech';
  const failures: ValidationFailure[] = [];
  const r = await askSpeech(buildCtx(state, speaker, resolve, failures, opts), isPk);
  const next = applyFailures(state, failures);
  return recordSpeech(next, nextId, r.thinking, r.speech);
}

// ============================================================
// 白天:一轮投票
// 并行发起 ask,谁先回先合并进 state(串行化合并避免竞态)。
// ============================================================
async function runVoteRound(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const voters = state.players.filter((p) => p.alive && !p.idiotRevealed);
  const votedIds = new Set(Object.keys(state.day_state.votes).map(Number));
  
  // 串行：找到第一个还没投过票的存活玩家
  const nextVoter = voters.find((v) => !votedIds.has(v.id));
  if (!nextVoter) return state;

  const pkCandidates = state.phase === 'day_vote_pk' ? state.day_state.pkCandidates : undefined;
  const failures: ValidationFailure[] = [];
  
  // 每次 advance 仅叫这一位玩家进行思考与投票，并在公开日志中输出他的投票发言表态
  const r = await askVote(buildCtx(state, nextVoter, resolve, failures, opts), pkCandidates);
  let next = applyFailures(state, failures);
  next = recordVote(next, nextVoter.id, r.target, r.thinking, r.vote_speech);
  
  return next;
}

// ============================================================
// 白天:被投出者遗言
// ============================================================
async function runLastWordsVote(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const outId = state.day_state.pendingHunterShooterId;
  if (!outId) return state;
  const player = findPlayer(state.players, outId);
  if (!player) return state;
  const failures: ValidationFailure[] = [];
  const r = await askLastWords(buildCtx(state, player, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordLastWords(next, outId, r.thinking, r.words);
}

// ============================================================
// 白天:猎人开枪
// ============================================================
async function runHunterShoot(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const id = state.day_state.pendingHunterShooterId;
  const hunter = id ? findPlayer(state.players, id) : undefined;
  if (!hunter) return state;
  const failures: ValidationFailure[] = [];
  const r = await askHunterShoot(buildCtx(state, hunter, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return hunterShoot(next, hunter.id, r.target, r.thinking);
}

// ============================================================
// 艾特插话子流程流转逻辑 (decide -> vote -> speech)
// ============================================================
async function runPendingReplyFlow(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const replyId = state.day_state.pendingReplyId!;
  const step = state.day_state.pendingReplyStep!;
  const p = findPlayer(state.players, replyId);

  if (!p || !p.alive) {
    // 保护：如果目标死了，清空子流
    return {
      ...state,
      day_state: {
        ...state.day_state,
        pendingReplyId: undefined,
        pendingReplyStep: undefined,
        replyVotes: undefined,
      },
    };
  }

  const failures: ValidationFailure[] = [];
  const ctx = buildCtx(state, p, resolve, failures, opts);

  if (step === 'decide') {
    const r = await askWhetherToReply(ctx);
    let next = applyFailures(state, failures);

    if (r.wantReply) {
      next = pushPrivate(next, {
        playerId: replyId,
        thinking: r.thinking,
        action: `艾特回复意愿: 申请公开插话回复`,
      });
      next = {
        ...next,
        day_state: {
          ...next.day_state,
          pendingReplyStep: 'vote',
        },
      };
      opts.onProgress?.(next);
      return next;
    } else {
      next = pushPrivate(next, {
        playerId: replyId,
        thinking: r.thinking,
        action: `艾特回复意愿: 选择拒绝回应`,
      });
      next = pushPublic(next, {
        kind: 'speech',
        text: `（${replyId} 号玩家被 @ 喊话，但他在脑中分析后选择当场不予公开理会）`,
      });
      next = {
        ...next,
        day_state: {
          ...next.day_state,
          pendingReplyId: undefined,
          pendingReplyStep: undefined,
          replyVotes: undefined,
        },
      };

      // 插话结束后，如果白天发言已全部说完，则推进到白天投票
      if (next.day_state.speechOrder.length === 0) {
        const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
        next = {
          ...setPhase(next, nextPhase),
          day_state: { ...next.day_state, votes: {} },
        };
      }
      opts.onProgress?.(next);
      return next;
    }
  }

  if (step === 'vote') {
    const voters = state.players.filter((pp) => pp.alive);
    let current = state;
    let pending = Promise.resolve<void>(undefined);
    const votes: Record<number, boolean> = {};

    // 串行询问每个活着的人，表决是否同意其抢白插话
    await Promise.all(
      voters.map(async (v) => {
        const localFailures: ValidationFailure[] = [];
        const vCtx = buildCtx(current, v, resolve, localFailures, opts);
        const vr = await askVoteToReply(vCtx, replyId);
        pending = pending.then(() => {
          current = applyFailures(current, localFailures);
          current = pushPrivate(current, {
            playerId: v.id,
            thinking: vr.thinking,
            action: `艾特插话表决: ${vr.approve ? '赞成' : '反对'} ${replyId}号发言`,
          });
          votes[v.id] = vr.approve;
        });
        await pending;
      }),
    );

    const approves = Object.values(votes).filter(Boolean).length;
    const voterCount = voters.length;
    const passed = approves / voterCount >= 0.5; // 过半数同意 (>= 50%)

    let next = current;
    const voteDetailText = Object.entries(votes)
      .map(([vid, approve]) => `${vid}号:${approve ? '同意' : '反对'}`)
      .join('，');

    next = pushPublic(next, {
      kind: 'vote_result',
      text: `插话表决结束（${voteDetailText}）。${approves} 票赞成，共 ${voterCount} 人。表决结果：${passed ? '【表决通过】' : '【表决未通过】'}。`,
    });

    if (passed) {
      next = {
        ...next,
        day_state: {
          ...next.day_state,
          pendingReplyStep: 'speech',
          replyVotes: votes,
        },
      };
    } else {
      next = {
        ...next,
        day_state: {
          ...next.day_state,
          pendingReplyId: undefined,
          pendingReplyStep: undefined,
          replyVotes: undefined,
        },
      };

      if (next.day_state.speechOrder.length === 0) {
        const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
        next = {
          ...setPhase(next, nextPhase),
          day_state: { ...next.day_state, votes: {} },
        };
      }
    }

    opts.onProgress?.(next);
    return next;
  }

  if (step === 'speech') {
    const r = await askPublicReply(ctx);
    let next = applyFailures(state, failures);

    next = pushPrivate(next, {
      playerId: replyId,
      thinking: r.thinking,
      action: `艾特回复`,
    });

    next = pushPublic(next, {
      kind: 'speech',
      text: `【艾特回复】${r.speech}`,
      speakerId: replyId,
    });

    const count = (next.day_state.replyCountToday ?? 0) + 1;

    next = {
      ...next,
      day_state: {
        ...next.day_state,
        replyCountToday: count,
        pendingReplyId: undefined,
        pendingReplyStep: undefined,
        replyVotes: undefined,
      },
    };

    if (next.day_state.speechOrder.length === 0) {
      const nextPhase = next.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
      next = {
        ...setPhase(next, nextPhase),
        day_state: { ...next.day_state, votes: {} },
      };
    }

    opts.onProgress?.(next);
    return next;
  }

  return state;
}

// ============================================================
// 新增阶段运行函数
// ============================================================

async function runNightDemonHunter(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  if (state.day === 0) {
    return demonHunterHunt(state, -1, null, '(首夜猎魔人无法自证与狩猎，空过)');
  }

  const hunter = state.players.find((p) => p.alive && p.role === 'demon_hunter');
  if (!hunter) {
    return demonHunterHunt(state, -1, null, '(猎魔人已死或未参与本局，空过)');
  }

  const failures: ValidationFailure[] = [];
  const r = await askDemonHunter(buildCtx(state, hunter, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return demonHunterHunt(next, hunter.id, r.target, r.thinking);
}

async function runSheriffDecide(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  let next = state;
  const alivePlayers = state.players.filter((p) => p.alive);
  
  if (
    (!state.day_state.speechOrder || state.day_state.speechOrder.length === 0) &&
    state.day_state.sheriffCandidates === undefined
  ) {
    next = {
      ...state,
      day_state: {
        ...state.day_state,
        speechOrder: alivePlayers.map((p) => p.id),
        sheriffCandidates: [],
      },
    };
  }

  const nextId = next.day_state.speechOrder[0];
  if (!nextId) {
    const candidates = next.day_state.sheriffCandidates ?? [];
    const aliveCount = alivePlayers.length;

    if (candidates.length === 0) {
      next = pushPublic(next, {
        kind: 'vote_result',
        text: '📢 上警公决：由于无人选择上警参选，本局警徽流失，场上将无警长！',
      });
      return setPhase(next, 'day_announce');
    }

    if (candidates.length === aliveCount) {
      next = pushPublic(next, {
        kind: 'vote_result',
        text: `📢 上警公决：全员上警参选（共 ${aliveCount} 人），警下无投票人，本局警徽流失，场上将无警长！`,
      });
      return setPhase(next, 'day_announce');
    }

    next = {
      ...next,
      day_state: {
        ...next.day_state,
        speechOrder: [...candidates].sort((a, b) => a - b),
      },
    };
    return setPhase(next, 'day_sheriff_speech');
  }

  const player = findPlayer(next.players, nextId);
  if (!player || !player.alive) {
    next = {
      ...next,
      day_state: {
        ...next.day_state,
        speechOrder: next.day_state.speechOrder.filter((id) => id !== nextId),
      },
    };
    return next;
  }

  const failures: ValidationFailure[] = [];
  const r = await askSheriffDecide(buildCtx(next, player, resolve, failures, opts));
  next = applyFailures(next, failures);
  next = recordSheriffDecide(next, nextId, r.wantToRun, r.thinking);
  
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speechOrder: next.day_state.speechOrder.filter((id) => id !== nextId),
    },
  };
  
  opts.onProgress?.(next);
  return next;
}

async function runSheriffSpeech(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const nextId = state.day_state.speechOrder[0];
  if (!nextId) {
    const candidates = state.day_state.sheriffCandidates ?? [];
    const voters = state.players.filter(
      (p) => p.alive && !candidates.includes(p.id),
    );

    let next = {
      ...state,
      day_state: {
        ...state.day_state,
        speechOrder: voters.map((p) => p.id),
        sheriffVotes: {},
      },
    };
    return setPhase(next, 'day_sheriff_vote');
  }

  const speaker = findPlayer(state.players, nextId);
  if (!speaker || !speaker.alive) {
    let next = {
      ...state,
      day_state: {
        ...state.day_state,
        speechOrder: state.day_state.speechOrder.filter((id) => id !== nextId),
      },
    };
    return next;
  }

  const failures: ValidationFailure[] = [];
  const r = await askSheriffSpeech(buildCtx(state, speaker, resolve, failures, opts));
  let next = applyFailures(state, failures);
  next = recordSheriffSpeech(next, nextId, r.speech, r.thinking);
  
  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speechOrder: next.day_state.speechOrder.filter((id) => id !== nextId),
    },
  };
  
  opts.onProgress?.(next);
  return next;
}

async function runSheriffVote(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const nextId = state.day_state.speechOrder[0];
  if (!nextId) {
    let next = resolveSheriffVote(state);
    return setPhase(next, 'day_announce');
  }

  const voter = findPlayer(state.players, nextId);
  if (!voter || !voter.alive) {
    let next = {
      ...state,
      day_state: {
        ...state.day_state,
        speechOrder: state.day_state.speechOrder.filter((id) => id !== nextId),
      },
    };
    return next;
  }

  const candidates = state.day_state.sheriffCandidates ?? [];
  const failures: ValidationFailure[] = [];
  const r = await askSheriffVote(buildCtx(state, voter, resolve, failures, opts), candidates);
  let next = applyFailures(state, failures);
  next = recordSheriffVote(next, nextId, r.target, r.thinking);

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      speechOrder: next.day_state.speechOrder.filter((id) => id !== nextId),
    },
  };

  opts.onProgress?.(next);
  return next;
}

async function runSheriffAssign(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const sheriffId = state.sheriffId;
  if (sheriffId === undefined) {
    return setPhase(state, state.day_state.pendingSheriffRecoverPhase ?? 'day_announce');
  }

  const exSheriff = findPlayer(state.players, sheriffId);
  if (!exSheriff) {
    return setPhase(state, state.day_state.pendingSheriffRecoverPhase ?? 'day_announce');
  }

  const failures: ValidationFailure[] = [];
  const r = await askSheriffAssign(buildCtx(state, exSheriff, resolve, failures, opts));
  let next = applyFailures(state, failures);
  return recordSheriffAssign(next, sheriffId, r.target, r.thinking);
}

async function runSheriffChooseOrder(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const sheriff = state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;
  if (!sheriff || !sheriff.alive) return state;

  const failures: ValidationFailure[] = [];
  const r = await askSheriffChooseOrder(buildCtx(state, sheriff, resolve, failures, opts));
  let next = applyFailures(state, failures);
  
  next = pushPrivate(next, {
    playerId: sheriff.id,
    thinking: r.thinking,
    action: `警长指定顺序: ${r.order === 'clockwise' ? '顺时针发言' : '逆时针发言'}`,
  });
  
  next = pushPublic(next, {
    kind: 'speech',
    text: `🎖️ 警长 ${sheriff.id} 号指定今日发言顺序为：${r.order === 'clockwise' ? '顺时针发言（由其右手边死者/下一位开始）' : '逆时针发言（由其左手边死者/下一位开始）'}。`,
  });

  next = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffDecidedOrder: r.order,
    },
  };

  const total = next.players.length;
  const clockwise = r.order === 'clockwise';
  const order: number[] = [];
  const sid = sheriff.id;

  if (clockwise) {
    for (let i = 1; i < total; i++) {
      const id = ((sid + i - 1) % total) + 1;
      const p = findPlayer(next.players, id);
      if (p?.alive && id !== sid) order.push(id);
    }
  } else {
    for (let i = 1; i < total; i++) {
      const id = ((sid - i - 1 + total * 2) % total) + 1;
      const p = findPlayer(next.players, id);
      if (p?.alive && id !== sid) order.push(id);
    }
  }
  order.push(sid);

  next.day_state.speechOrder = order;

  opts.onProgress?.(next);
  return next;
}

