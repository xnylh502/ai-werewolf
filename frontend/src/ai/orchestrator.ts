// AI 编排器：把 game/* 的确定性状态机与 ai/agent 串联起来。
// 核心改进：
// 1. 支持开局初临圆桌（day_intro）
// 2. 投票、警长参选、警长投票均为真正的“同时暗投并行执行”，既公平又大幅提速
// 3. 彻底消除死亡女巫/不存在角色时的死锁与脏记录
// 4. 移除打断节奏的 @插话三连审与暴力踢人处决机制

import type { GameState, Player } from '../game/types';
import { findPlayer } from '../game/rules';
import {
  advanceNightPhase,
  demonHunterHunt,
  guardProtect,
  seerCheck,
  witchAct,
  wolfDecideKill,
  wolfDiscuss,
} from '../game/night';
import {
  afterAnnounceDeath,
  computeSpeechOrder,
  getEligibleVoters,
  hunterShoot,
  recordIntroSpeech,
  recordLastWords,
  recordSheriffAssign,
  recordSheriffDecisionsBatch,
  recordSheriffSpeech,
  recordSheriffVotesBatch,
  recordSpeech,
  recordVotesBatch,
  startSpeechPhase,
} from '../game/day';
import { pushPrivate, pushPublic, transitionPhase } from '../game/engine';
import {
  askDemonHunter,
  askGuardProtect,
  askHunterShoot,
  askIntroSpeech,
  askLastWords,
  askSeerCheck,
  askSheriffAssign,
  askSheriffChooseOrder,
  askSheriffDecide,
  askSheriffSpeech,
  askSheriffVote,
  askSpeech,
  askVote,
  askWitchAct,
  askWolfDecide,
  askWolfDiscuss,
  type AgentContext,
  type StreamEvent,
  type ValidationFailure,
} from './agent';
import type { LLMConfig } from './llm';

export type LLMResolver = (playerId: number) => LLMConfig | null;
export type ProgressCallback = (state: GameState) => void;
export type StreamCallback = (ev: StreamEvent) => void;
export type ParallelStatusCallback = (info: { label: string; completed: number; total: number } | null) => void;

export interface RunOptions {
  onProgress?: ProgressCallback;
  onStream?: StreamCallback;
  onParallelStatus?: ParallelStatusCallback;
}

function buildCtx(
  state: GameState,
  self: Player,
  resolve: LLMResolver,
  failures: ValidationFailure[],
  opts: RunOptions,
  enableStream = true,
): AgentContext {
  return {
    state,
    self,
    llm: resolve(self.id),
    onValidationFail: (f) => failures.push(f),
    onStream: enableStream ? opts.onStream : undefined,
  };
}

function applyFailures(state: GameState, failures: ValidationFailure[]): GameState {
  let next = state;
  for (const f of failures) {
    next = pushPrivate(next, {
      playerId: f.playerId,
      thinking: `输出校验未通过：${f.reason}${f.rawOutput ? `\n[原始输出片段：${f.rawOutput.slice(0, 120)}…]` : ''}`,
      action: `⚠️ 第 ${f.attempt} 次格式重试`,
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

  switch (state.phase) {
    case 'lobby':
    case 'game_over':
      return state;

    case 'day_intro':
      return runIntroSpeech(state, resolve, opts);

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

    case 'day_sheriff_decide':
      return runSheriffDecide(state, resolve, opts);

    case 'day_sheriff_speech':
      return runSheriffSpeech(state, resolve, opts);

    case 'day_sheriff_vote':
      return runSheriffVote(state, resolve, opts);

    case 'day_announce':
      return afterAnnounceDeath(state);

    case 'day_last_words_night':
      return runLastWordsNight(state, resolve, opts);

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
  }
}

// ============================================================
// 开局破冰发言
// ============================================================
async function runIntroSpeech(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const nextId = state.day_state.speechOrder[0];
  if (!nextId) return transitionPhase(state, 'night_wolf');
  const speaker = findPlayer(state.players, nextId);
  if (!speaker) return transitionPhase(state, 'night_wolf');

  const failures: ValidationFailure[] = [];
  const r = await askIntroSpeech(buildCtx(state, speaker, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordIntroSpeech(next, nextId, r.thinking, r.speech);
}

// ============================================================
// 夜晚：狼人依次协商（后说者与拍板者都能看见前面队友的提议）
// ============================================================
async function runNightWolf(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  let next = state;
  const wolves = next.players.filter((p) => p.alive && p.role === 'wolf');
  if (wolves.length === 0) {
    return wolfDecideKill(next, null);
  }

  // 若有多名存活狼人，先逐个商议并将提议写入 records.wolfChat，让下一位队友实时看到
  if (wolves.length > 1) {
    for (const w of wolves) {
      const failures: ValidationFailure[] = [];
      const r = await askWolfDiscuss(buildCtx(next, w, resolve, failures, opts));
      next = applyFailures(next, failures);
      next = wolfDiscuss(next, w.id, r.thinking, r.proposal);
      opts.onProgress?.(next);
    }
  }

  const leader = wolves[0];
  const failures: ValidationFailure[] = [];
  const decide = await askWolfDecide(buildCtx(next, leader, resolve, failures, opts));
  next = applyFailures(next, failures);
  return wolfDecideKill(next, decide.target, leader.id, decide.thinking);
}

// ============================================================
// 夜晚：预言家 / 守卫 / 女巫 / 猎魔人（均带安全跳过兜底）
// ============================================================
async function runNightSeer(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const seer = state.players.find((p) => p.alive && p.role === 'seer');
  if (!seer) return advanceNightPhase(state, 'night_seer');
  const failures: ValidationFailure[] = [];
  const r = await askSeerCheck(buildCtx(state, seer, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return seerCheck(next, seer.id, r.target, r.thinking);
}

async function runNightGuard(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const guard = state.players.find((p) => p.alive && p.role === 'guard');
  if (!guard) return advanceNightPhase(state, 'night_guard');
  const failures: ValidationFailure[] = [];
  const r = await askGuardProtect(buildCtx(state, guard, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return guardProtect(next, guard.id, r.target, r.thinking);
}

async function runNightWitch(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const witch = state.players.find((p) => p.alive && p.role === 'witch');
  if (!witch || (witch.witchHealUsed && witch.witchPoisonUsed)) {
    return advanceNightPhase(state, 'night_witch');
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

async function runNightDemonHunter(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  if (state.day === 0) return advanceNightPhase(state, 'night_demon_hunter');
  const hunter = state.players.find((p) => p.alive && p.role === 'demon_hunter');
  if (!hunter) return advanceNightPhase(state, 'night_demon_hunter');
  const failures: ValidationFailure[] = [];
  const r = await askDemonHunter(buildCtx(state, hunter, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return demonHunterHunt(next, hunter.id, r.target, r.thinking);
}

// ============================================================
// 白天：警长竞选（参选与投票均为并行同时决策）
// ============================================================
async function runSheriffDecide(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const alivePlayers = state.players.filter((p) => p.alive);
  let completed = 0;
  opts.onParallelStatus?.({ label: '全员表态是否参选警长', completed: 0, total: alivePlayers.length });

  const allFailures: ValidationFailure[] = [];
  try {
    const decisions = await Promise.all(
      alivePlayers.map(async (p) => {
        const localFailures: ValidationFailure[] = [];
        const r = await askSheriffDecide(buildCtx(state, p, resolve, localFailures, opts, false));
        allFailures.push(...localFailures);
        completed += 1;
        opts.onParallelStatus?.({
          label: '全员表态是否参选警长',
          completed,
          total: alivePlayers.length,
        });
        return { playerId: p.id, wantToRun: r.wantToRun, thinking: r.thinking };
      }),
    );

    const withFailures = applyFailures(state, allFailures);
    return recordSheriffDecisionsBatch(withFailures, decisions);
  } finally {
    opts.onParallelStatus?.(null);
  }
}

async function runSheriffSpeech(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const nextId = state.day_state.speechOrder[0];
  if (!nextId) {
    const candidates = state.day_state.sheriffCandidates ?? [];
    const voters = state.players
      .filter((p) => p.alive && !candidates.includes(p.id))
      .map((p) => p.id);
    return transitionPhase(state, 'day_sheriff_vote', {
      speechOrder: voters,
      sheriffVotes: {},
    });
  }
  const speaker = findPlayer(state.players, nextId);
  if (!speaker) return state;

  const failures: ValidationFailure[] = [];
  const r = await askSheriffSpeech(buildCtx(state, speaker, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordSheriffSpeech(next, nextId, r.speech, r.thinking);
}

async function runSheriffVote(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const candidates = state.day_state.sheriffCandidates ?? [];
  const voters = state.players.filter((p) => p.alive && !candidates.includes(p.id));
  let completed = 0;
  opts.onParallelStatus?.({ label: '警下玩家同时投票', completed: 0, total: voters.length });

  const allFailures: ValidationFailure[] = [];
  try {
    const votes = await Promise.all(
      voters.map(async (v) => {
        const localFailures: ValidationFailure[] = [];
        const r = await askSheriffVote(
          buildCtx(state, v, resolve, localFailures, opts, false),
          candidates,
        );
        allFailures.push(...localFailures);
        completed += 1;
        opts.onParallelStatus?.({
          label: '警下玩家同时投票',
          completed,
          total: voters.length,
        });
        return { voterId: v.id, targetId: r.target, thinking: r.thinking };
      }),
    );

    const withFailures = applyFailures(state, allFailures);
    return recordSheriffVotesBatch(withFailures, votes);
  } finally {
    opts.onParallelStatus?.(null);
  }
}

async function runSheriffAssign(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const sheriffId = state.sheriffId;
  const recover = state.day_state.pendingSheriffRecoverPhase ?? 'night_wolf';
  if (sheriffId === undefined) {
    return transitionPhase(state, recover, { pendingSheriffRecoverPhase: undefined });
  }
  const exSheriff = findPlayer(state.players, sheriffId);
  if (!exSheriff) {
    return transitionPhase(state, recover, { pendingSheriffRecoverPhase: undefined });
  }

  const failures: ValidationFailure[] = [];
  const r = await askSheriffAssign(buildCtx(state, exSheriff, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordSheriffAssign(next, sheriffId, r.target, r.thinking);
}

async function runSheriffChooseOrder(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const sheriff =
    state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;
  if (!sheriff || !sheriff.alive) return state;

  const failures: ValidationFailure[] = [];
  const r = await askSheriffChooseOrder(buildCtx(state, sheriff, resolve, failures, opts));
  let next = applyFailures(state, failures);

  next = pushPrivate(next, {
    playerId: sheriff.id,
    thinking: r.thinking,
    action: `警长指定方向：${r.order === 'clockwise' ? '顺时针' : '逆时针'}`,
  });
  next = pushPublic(next, {
    kind: 'phase_change',
    text: `警长 ${sheriff.id} 号指定今日按${r.order === 'clockwise' ? '顺时针' : '逆时针'}方向依次发言。`,
  });

  const withDirection: GameState = {
    ...next,
    day_state: {
      ...next.day_state,
      sheriffDecidedOrder: r.order,
    },
  };
  const order = computeSpeechOrder(withDirection);
  return {
    ...withDirection,
    day_state: {
      ...withDirection.day_state,
      speechOrder: order,
    },
  };
}

// ============================================================
// 白天：遗言 / 发言 / 并行暗投 / 猎人开枪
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

async function runOneSpeech(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const sheriff =
    state.sheriffId !== undefined ? findPlayer(state.players, state.sheriffId) : undefined;
  if (
    sheriff &&
    sheriff.alive &&
    !state.day_state.sheriffDecidedOrder &&
    state.phase === 'day_speech'
  ) {
    return runSheriffChooseOrder(state, resolve, opts);
  }

  const nextId = state.day_state.speechOrder[0];
  if (!nextId) {
    const nextPhase = state.phase === 'day_pk_speech' ? 'day_vote_pk' : 'day_vote';
    return transitionPhase(state, nextPhase, { votes: {} });
  }
  const speaker = findPlayer(state.players, nextId);
  if (!speaker) return state;

  const isPk = state.phase === 'day_pk_speech';
  const failures: ValidationFailure[] = [];
  const r = await askSpeech(buildCtx(state, speaker, resolve, failures, opts), isPk);
  const next = applyFailures(state, failures);
  return recordSpeech(next, nextId, r.thinking, r.speech);
}

async function runVoteRound(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const eligibleIds = getEligibleVoters(state);
  const voters = eligibleIds
    .map((id) => findPlayer(state.players, id))
    .filter((p): p is Player => Boolean(p));

  const pkCandidates = state.phase === 'day_vote_pk' ? state.day_state.pkCandidates : undefined;
  const label = pkCandidates ? '平票再次同时暗投' : '全员同时暗投';

  let completed = 0;
  opts.onParallelStatus?.({ label, completed: 0, total: voters.length });

  const allFailures: ValidationFailure[] = [];
  try {
    const entries = await Promise.all(
      voters.map(async (v) => {
        const localFailures: ValidationFailure[] = [];
        const r = await askVote(
          buildCtx(state, v, resolve, localFailures, opts, false),
          pkCandidates,
        );
        allFailures.push(...localFailures);
        completed += 1;
        opts.onParallelStatus?.({ label, completed, total: voters.length });
        return {
          voterId: v.id,
          targetId: r.target,
          thinking: r.thinking,
          voteSpeech: r.vote_speech,
        };
      }),
    );

    const withFailures = applyFailures(state, allFailures);
    return recordVotesBatch(withFailures, entries);
  } finally {
    opts.onParallelStatus?.(null);
  }
}

async function runLastWordsVote(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const outId = state.day_state.pendingExecuteId ?? state.day_state.pendingHunterShooterId;
  if (!outId) return transitionPhase(state, 'night_wolf');
  const player = findPlayer(state.players, outId);
  if (!player) return transitionPhase(state, 'night_wolf');

  const failures: ValidationFailure[] = [];
  const r = await askLastWords(buildCtx(state, player, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return recordLastWords(next, outId, r.thinking, r.words);
}

async function runHunterShoot(
  state: GameState,
  resolve: LLMResolver,
  opts: RunOptions,
): Promise<GameState> {
  const id = state.day_state.pendingHunterShooterId;
  const hunter = id ? findPlayer(state.players, id) : undefined;
  if (!hunter) return transitionPhase(state, 'night_wolf');

  const failures: ValidationFailure[] = [];
  const r = await askHunterShoot(buildCtx(state, hunter, resolve, failures, opts));
  const next = applyFailures(state, failures);
  return hunterShoot(next, hunter.id, r.target, r.thinking);
}
