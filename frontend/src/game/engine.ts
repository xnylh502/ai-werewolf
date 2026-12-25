// 游戏状态机核心转换函数。
// 严格不可变更新，集中管理阶段流转与警长死亡交接拦截，彻底消除状态机死锁。

import type {
  GameOptions,
  GameState,
  Phase,
  Player,
  PrivateThought,
  PublicEvent,
  Role,
} from './types';
import { PHASE_LABEL } from './types';
import { assignRoles, checkWinner, defaultGameOptions, findPlayer } from './rules';

export function createInitialState(
  roles?: Role[],
  personalityMap?: Record<number, string>,
  optionsOverride?: Partial<GameOptions>,
  skipShuffle = false,
): GameState {
  const players = assignRoles(roles, personalityMap, skipShuffle);
  const options: GameOptions = {
    ...defaultGameOptions(players.length),
    ...optionsOverride,
  };
  return {
    day: 0,
    phase: 'lobby',
    options,
    players,
    publicLog: [],
    privateLog: [],
    records: {
      wolfChat: [],
      seerChecks: [],
      witchActions: [],
      guardActions: [],
      demonHunterActions: [],
    },
    night: {
      witchSavedTonight: false,
    },
    day_state: {
      speechOrder: [],
      speeches: {},
      votes: {},
    },
  };
}

export function pushPublic(
  state: GameState,
  event: Omit<PublicEvent, 'day' | 'phase'>,
): GameState {
  return {
    ...state,
    publicLog: [...state.publicLog, { ...event, day: state.day, phase: state.phase }],
  };
}

export function pushPrivate(
  state: GameState,
  thought: Omit<PrivateThought, 'day' | 'phase'>,
): GameState {
  return {
    ...state,
    privateLog: [
      ...state.privateLog,
      { ...thought, day: state.day, phase: state.phase },
    ],
  };
}

export function updatePlayer(
  state: GameState,
  playerId: number,
  patch: Partial<Player>,
): GameState {
  return {
    ...state,
    players: state.players.map((p) => (p.id === playerId ? { ...p, ...patch } : p)),
  };
}

const SKIP_SHERIFF_INTERCEPT: ReadonlySet<Phase> = new Set([
  'day_sheriff_assign',
  'day_last_words_night',
  'day_last_words_vote',
  'game_over',
  'lobby',
]);

/**
 * 统一的阶段切换入口。
 * - 先合并可选的 dayStatePatch，绝不会像旧版那样覆盖掉 pendingSheriffRecoverPhase
 * - 若当前警长已出局且目标阶段需要交接警徽，则安全切入 day_sheriff_assign 并保存恢复阶段
 * - 真正切入 night_wolf 时统一清理日间与夜间临时字段
 */
export function transitionPhase(
  state: GameState,
  targetPhase: Phase,
  dayStatePatch?: Partial<GameState['day_state']>,
): GameState {
  const base: GameState = dayStatePatch
    ? {
        ...state,
        day_state: {
          ...state.day_state,
          ...dayStatePatch,
        },
      }
    : state;

  const deadSheriff =
    base.sheriffId !== undefined && !findPlayer(base.players, base.sheriffId)?.alive;

  if (deadSheriff && !SKIP_SHERIFF_INTERCEPT.has(targetPhase)) {
    const intercepted: GameState = {
      ...base,
      phase: 'day_sheriff_assign',
      day_state: {
        ...base.day_state,
        pendingSheriffRecoverPhase: targetPhase,
      },
    };
    return pushPublic(intercepted, {
      kind: 'phase_change',
      text: `警长 ${base.sheriffId} 号已出局，正在决定警徽归属。`,
    });
  }

  if (targetPhase === 'night_wolf') {
    const nextNight: GameState = {
      ...base,
      phase: 'night_wolf',
      night: {
        witchSavedTonight: false,
      },
      day_state: {
        speechOrder: [],
        speeches: {},
        votes: {},
        pendingSheriffRecoverPhase: undefined,
      },
    };
    return pushPublic(nextNight, {
      kind: 'phase_change',
      text: `夜幕降临，第 ${nextNight.day + 1} 夜开始。`,
    });
  }

  return pushPublic(
    { ...base, phase: targetPhase },
    {
      kind: 'phase_change',
      text: PHASE_LABEL[targetPhase],
    },
  );
}

/** 兼容旧调用签名 */
export function setPhase(state: GameState, phase: Phase): GameState {
  return transitionPhase(state, phase);
}

// ============================================================
// 启动游戏 -> 进入“初临圆桌”破冰或直接进入第一夜
// ============================================================
export function startGame(state: GameState): GameState {
  if (state.phase !== 'lobby') return state;

  if (state.options.enableFirstMeet) {
    const order = state.players.map((p) => p.id);
    return {
      ...state,
      phase: 'day_intro',
      day_state: {
        ...state.day_state,
        speechOrder: order,
        speeches: {},
        votes: {},
      },
      publicLog: [
        ...state.publicLog,
        {
          day: 0,
          phase: 'day_intro',
          kind: 'phase_change',
          text: '桌灯亮起，大家围坐在圆桌旁。在第一个夜晚降临前，先彼此简单打个招呼吧。',
        },
      ],
    };
  }

  return {
    ...state,
    phase: 'night_wolf',
    publicLog: [
      ...state.publicLog,
      {
        day: 0,
        phase: 'night_wolf',
        kind: 'phase_change',
        text: '夜幕降临，第 1 夜开始。',
      },
    ],
  };
}

// ============================================================
// 胜负判定
// ============================================================
export function checkAndApplyWinner(state: GameState): GameState {
  if (state.winner) return state;
  const winner = checkWinner(state.players);
  if (!winner) return state;
  return pushPublic(
    { ...state, winner, phase: 'game_over' },
    {
      kind: 'game_over',
      text: winner === 'wolf' ? '狼人阵营获胜，游戏结束。' : '好人阵营获胜，游戏结束。',
    },
  );
}

// ============================================================
// 标记玩家出局（纯标记，不触发胜负或猎人开枪）
// ============================================================
export function killPlayer(
  state: GameState,
  playerId: number,
  reason: Player['deathReason'],
): GameState {
  const target = findPlayer(state.players, playerId);
  if (!target || !target.alive) return state;
  return updatePlayer(state, playerId, {
    alive: false,
    deathReason: reason,
    deathDay: state.day,
    hunterCanShoot:
      target.role === 'hunter'
        ? reason !== 'witch_poison'
        : undefined,
  });
}
