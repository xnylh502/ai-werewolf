// 游戏状态机骨架。
// 不在这层做 AI 调用,只负责"给定一个动作 → 输出下一个状态"。
// AI 层在外面把动作灌进来即可。

import type {
  GameState,
  Phase,
  Player,
  PrivateThought,
  PublicEvent,
  Role,
} from './types';
import { assignRoles, checkWinner, findPlayer } from './rules';

export function createInitialState(
  roles?: Role[],
  personalityMap?: Record<number, string>,
): GameState {
  return {
    day: 0,
    phase: 'lobby',
    players: assignRoles(roles, personalityMap),
    publicLog: [],
    privateLog: [],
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

// ============================================================
// 不可变更新辅助函数
// ============================================================
export function pushPublic(state: GameState, event: Omit<PublicEvent, 'day' | 'phase'>): GameState {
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

export function setPhase(state: GameState, phase: Phase): GameState {
  // 如果当前存在警长，并且该警长已死，且我们即将转移到一个不是 sheriff_assign 的非终结阶段，我们需要拦截
  const deadSheriff = state.sheriffId !== undefined && !findPlayer(state.players, state.sheriffId)?.alive;

  if (deadSheriff && phase !== 'day_sheriff_assign' && phase !== 'game_over' && phase !== 'lobby') {
    let next = {
      ...state,
      phase: 'day_sheriff_assign' as Phase,
      day_state: {
        ...state.day_state,
        pendingSheriffRecoverPhase: phase,
      },
    };
    return pushPublic(next, {
      kind: 'phase_change',
      text: `📢 警徽交接：原警长 ${state.sheriffId} 号玩家已出局，请移交或撕毁警徽！`,
    });
  }

  return pushPublic({ ...state, phase }, {
    kind: 'phase_change',
    text: `进入阶段:${phase}`,
  });
}

// ============================================================
// 启动游戏 -> 进入第一夜
// ============================================================
export function startGame(state: GameState): GameState {
  if (state.phase !== 'lobby') return state;
  return {
    ...state,
    phase: 'night_wolf',
    publicLog: [
      ...state.publicLog,
      {
        day: 0,
        phase: 'night_wolf',
        kind: 'phase_change',
        text: '🌑 天黑请闭眼。第一晚开始。',
      },
    ],
  };
}

// ============================================================
// 胜负 tick:每次状态变化后调一下
// ============================================================
export function checkAndApplyWinner(state: GameState): GameState {
  if (state.winner) return state;
  const winner = checkWinner(state.players);
  if (!winner) return state;
  return pushPublic({ ...state, winner, phase: 'game_over' }, {
    kind: 'game_over',
    text: winner === 'wolf' ? '🐺 狼人阵营获胜' : '🌅 好人阵营获胜',
  });
}

// ============================================================
// 处死一名玩家(不触发胜负 / 不触发猎人开枪,纯标记)
// ============================================================
export function killPlayer(
  state: GameState,
  playerId: number,
  reason: Player['deathReason'],
): GameState {
  const target = findPlayer(state.players, playerId);
  if (!target || !target.alive) return state;
  const next = updatePlayer(state, playerId, {
    alive: false,
    deathReason: reason,
    deathDay: state.day,
    // 被毒死的猎人不能开枪
    hunterCanShoot:
      target.role === 'hunter' && reason !== 'witch_poison' ? true : target.role === 'hunter' ? false : undefined,
  });
  return next;
}
