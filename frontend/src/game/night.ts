// 夜晚阶段动作与结算逻辑。
// 核心改进：
// 1. 狼人讨论写入 state.records.wolfChat，所有狼队友真实共享彼此提议
// 2. 自动跳过不存在或已死亡（或无可用技能）的夜间角色，根治女巫死后死锁与 -1 脏记录
// 3. 第 1 天开启警长时先暂存昨夜死亡名单，警长竞选结束后再统一结算并公布死讯

import {
  checkAndApplyWinner,
  killPlayer,
  pushPrivate,
  pushPublic,
  transitionPhase,
  updatePlayer,
} from './engine';
import { aliveIds, findPlayer } from './rules';
import type { DeathReason, GameState, Phase } from './types';
import { ROLE_LABEL } from './types';

const NIGHT_SEQUENCE: Phase[] = [
  'night_wolf',
  'night_seer',
  'night_guard',
  'night_witch',
  'night_demon_hunter',
];

function shouldRunNightPhase(state: GameState, phase: Phase): boolean {
  switch (phase) {
    case 'night_seer':
      return state.players.some((p) => p.alive && p.role === 'seer');
    case 'night_guard':
      return state.players.some((p) => p.alive && p.role === 'guard');
    case 'night_witch': {
      const witch = state.players.find((p) => p.alive && p.role === 'witch');
      if (!witch) return false;
      // 两瓶药全用完后不再浪费一次无意义的唤醒
      return !witch.witchHealUsed || !witch.witchPoisonUsed;
    }
    case 'night_demon_hunter':
      // 猎魔人从第二夜（day >= 1）开始才能行动
      return state.day >= 1 && state.players.some((p) => p.alive && p.role === 'demon_hunter');
    default:
      return false;
  }
}

/** 从指定夜晚阶段推进到下一个有存活角色可行动的夜晚阶段，若夜晚结束则结算入昼 */
export function advanceNightPhase(state: GameState, completedPhase: Phase): GameState {
  const idx = NIGHT_SEQUENCE.indexOf(completedPhase);
  for (let i = idx + 1; i < NIGHT_SEQUENCE.length; i++) {
    const candidate = NIGHT_SEQUENCE[i];
    if (shouldRunNightPhase(state, candidate)) {
      return transitionPhase(state, candidate);
    }
  }
  return resolveNight(state);
}

// ------------------------------------------------------------
// 狼人：讨论（队友可见）+ 拍板刀人
// ------------------------------------------------------------
export function wolfDiscuss(
  state: GameState,
  wolfId: number,
  thinking: string,
  proposal: string,
): GameState {
  const withRecord: GameState = {
    ...state,
    records: {
      ...state.records,
      wolfChat: [
        ...state.records.wolfChat,
        { day: state.day, wolfId, text: proposal },
      ],
    },
  };
  return pushPrivate(withRecord, {
    playerId: wolfId,
    thinking,
    action: `狼队密谈：${proposal}`,
  });
}

export function wolfDecideKill(
  state: GameState,
  targetId: number | null,
  leaderId?: number,
  thinking?: string,
): GameState {
  const target = targetId !== null ? findPlayer(state.players, targetId) : undefined;
  let next: GameState = {
    ...state,
    night: {
      ...state.night,
      wolfKillTargetId: target && target.alive && targetId !== null ? targetId : undefined,
    },
  };
  if (leaderId !== undefined && thinking !== undefined) {
    next = pushPrivate(next, {
      playerId: leaderId,
      thinking,
      action:
        next.night.wolfKillTargetId !== undefined
          ? `狼队拍板：袭击 ${next.night.wolfKillTargetId} 号`
          : '狼队拍板：今夜空过',
    });
  }
  return advanceNightPhase(next, 'night_wolf');
}

// ------------------------------------------------------------
// 预言家查验
// ------------------------------------------------------------
export function seerCheck(
  state: GameState,
  seerId: number,
  targetId: number,
  thinking: string,
): GameState {
  const target = findPlayer(state.players, targetId);
  if (!target) return advanceNightPhase(state, 'night_seer');
  const isWolf = target.role === 'wolf';
  let next: GameState = {
    ...state,
    night: {
      ...state.night,
      seerCheckedId: targetId,
      seerCheckedIsWolf: isWolf,
    },
    records: {
      ...state.records,
      seerChecks: [
        ...state.records.seerChecks,
        { day: state.day, targetId, isWolf },
      ],
    },
  };
  next = pushPrivate(next, {
    playerId: seerId,
    thinking,
    action: `查验 ${targetId} 号 → ${isWolf ? '狼人' : '好人'}`,
  });
  return advanceNightPhase(next, 'night_seer');
}

// ------------------------------------------------------------
// 守卫守护
// ------------------------------------------------------------
export function guardProtect(
  state: GameState,
  guardId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  const guard = findPlayer(state.players, guardId);
  if (!guard || !guard.alive) return advanceNightPhase(state, 'night_guard');

  let next: GameState = {
    ...state,
    night: { ...state.night, guardTargetId: targetId ?? undefined },
    records: {
      ...state.records,
      guardActions: [...state.records.guardActions, { day: state.day, targetId }],
    },
  };
  next = updatePlayer(next, guardId, { lastGuardedTargetId: targetId });
  next = pushPrivate(next, {
    playerId: guardId,
    thinking,
    action: targetId === null ? '守卫：今夜空守' : `守卫：守护 ${targetId} 号`,
  });
  return advanceNightPhase(next, 'night_guard');
}

// ------------------------------------------------------------
// 女巫决策
// ------------------------------------------------------------
export interface WitchDecision {
  heal: boolean;
  poisonTargetId?: number;
  thinking: string;
}

export function witchAct(
  state: GameState,
  witchId: number,
  decision: WitchDecision,
): GameState {
  const witch = findPlayer(state.players, witchId);
  if (!witch || !witch.alive) return advanceNightPhase(state, 'night_witch');

  let next = state;
  let actionSummary = '今夜不用药';
  let recordAction: 'heal' | 'poison' | 'pass' = 'pass';
  let recordTarget: number | undefined = undefined;

  const killedId = state.night.wolfKillTargetId;
  const canHeal = decision.heal && !witch.witchHealUsed && killedId !== undefined;
  const isSelfSave = killedId === witchId;
  const allowSelfSave = state.day === 0; // 仅第一晚可自救
  const healAllowed = canHeal && (!isSelfSave || allowSelfSave);

  if (healAllowed) {
    next = updatePlayer(next, witchId, { witchHealUsed: true });
    next = {
      ...next,
      night: { ...next.night, witchSavedTonight: true },
    };
    actionSummary = `使用解药救 ${killedId} 号`;
    recordAction = 'heal';
    recordTarget = killedId;
  } else if (decision.poisonTargetId && !witch.witchPoisonUsed) {
    const target = findPlayer(next.players, decision.poisonTargetId);
    if (target && target.alive && target.id !== witchId) {
      next = updatePlayer(next, witchId, { witchPoisonUsed: true });
      next = {
        ...next,
        night: { ...next.night, witchPoisonTargetId: decision.poisonTargetId },
      };
      actionSummary = `使用毒药毒 ${decision.poisonTargetId} 号`;
      recordAction = 'poison';
      recordTarget = decision.poisonTargetId;
    }
  }

  next = {
    ...next,
    records: {
      ...next.records,
      witchActions: [
        ...next.records.witchActions,
        { day: state.day, action: recordAction, targetId: recordTarget },
      ],
    },
  };

  next = pushPrivate(next, {
    playerId: witchId,
    thinking: decision.thinking,
    action: `女巫：${actionSummary}`,
  });

  return advanceNightPhase(next, 'night_witch');
}

// ------------------------------------------------------------
// 猎魔人行动
// ------------------------------------------------------------
export function demonHunterHunt(
  state: GameState,
  hunterId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  const hunter = findPlayer(state.players, hunterId);
  if (!hunter || !hunter.alive || state.day === 0) {
    return advanceNightPhase(state, 'night_demon_hunter');
  }

  const target = targetId !== null ? findPlayer(state.players, targetId) : undefined;
  const outcome: 'killed_wolf' | 'backfire' | 'pass' =
    target && target.alive
      ? target.role === 'wolf'
        ? 'killed_wolf'
        : 'backfire'
      : 'pass';

  let next: GameState = {
    ...state,
    night: { ...state.night, demonHunterTargetId: target && target.alive ? targetId! : undefined },
    records: {
      ...state.records,
      demonHunterActions: [
        ...state.records.demonHunterActions,
        { day: state.day, targetId: target && target.alive ? targetId : null, outcome },
      ],
    },
  };
  next = pushPrivate(next, {
    playerId: hunterId,
    thinking,
    action: targetId === null ? '猎魔人：今夜放弃狩猎' : `猎魔人：狩猎 ${targetId} 号`,
  });
  return advanceNightPhase(next, 'night_demon_hunter');
}

// ------------------------------------------------------------
// 夜晚结算 -> 计算死亡名单 -> 进警长竞选（第1天开启时）或直接公布死讯
// ------------------------------------------------------------
function computeNightDeaths(state: GameState): {
  deaths: Record<number, DeathReason>;
  demonHunterImmune: boolean;
} {
  const {
    wolfKillTargetId,
    witchSavedTonight,
    witchPoisonTargetId,
    guardTargetId,
    demonHunterTargetId,
  } = state.night;

  const deaths: Record<number, DeathReason> = {};
  const demonHunter = state.players.find((p) => p.alive && p.role === 'demon_hunter');
  let hunterBackfire = false;
  let demonHunterImmune = false;

  // 1. 猎魔人狩猎结算（猎狼则狼死，猎好人则自身反噬）
  if (demonHunter && demonHunterTargetId !== undefined) {
    const targetPlayer = findPlayer(state.players, demonHunterTargetId);
    if (targetPlayer && targetPlayer.alive) {
      if (targetPlayer.role === 'wolf') {
        deaths[demonHunterTargetId] = 'demon_hunter_hunt';
      } else {
        hunterBackfire = true;
        deaths[demonHunter.id] = 'demon_hunter_backfire';
      }
    }
  }

  // 2. 狼人袭击结算（猎魔人自身免疫狼刀；普通目标遵循同守同救冲突）
  if (wolfKillTargetId !== undefined) {
    const isTargetHunter = demonHunter && wolfKillTargetId === demonHunter.id;
    if (isTargetHunter && !hunterBackfire) {
      demonHunterImmune = true;
    } else {
      const isGuarded = guardTargetId === wolfKillTargetId;
      const isSaved = witchSavedTonight;
      if ((isGuarded && isSaved) || (!isGuarded && !isSaved)) {
        deaths[wolfKillTargetId] = 'wolf_kill';
      }
    }
  }

  // 3. 女巫毒药结算（无视守护与免疫）
  if (witchPoisonTargetId !== undefined) {
    deaths[witchPoisonTargetId] = 'witch_poison';
  }

  return { deaths, demonHunterImmune };
}

export function applyNightDeathsAndAnnounce(
  state: GameState,
  deaths: Record<number, DeathReason>,
  demonHunterImmune = false,
): GameState {
  let next: GameState = {
    ...state,
    phase: 'day_announce',
    night: {
      witchSavedTonight: false,
      demonHunterImmune,
      pendingDeaths: undefined,
    },
  };

  const deadIds = Object.keys(deaths)
    .map(Number)
    .sort((a, b) => a - b);

  for (const id of deadIds) {
    next = killPlayer(next, id, deaths[id]);
  }

  if (deadIds.length === 0) {
    next = pushPublic(next, {
      kind: 'no_death',
      text: `第 ${next.day} 天破晓：昨夜风平浪静，无人出局。`,
    });
  } else {
    const labelList = deadIds.map((id) => {
      if (next.options.revealRoleOnDeath) {
        const p = findPlayer(next.players, id);
        return p ? `${id} 号（${ROLE_LABEL[p.role]}）` : `${id} 号`;
      }
      return `${id} 号`;
    });
    next = pushPublic(next, {
      kind: 'announce_death',
      text: `第 ${next.day} 天破晓：昨夜 ${labelList.join('、')} 出局。`,
      meta: { deaths: deadIds },
    });
  }

  next = checkAndApplyWinner(next);
  return next;
}

export function resolveNight(state: GameState): GameState {
  const { deaths, demonHunterImmune } = computeNightDeaths(state);
  const nextDay = state.day + 1;

  // 第一天且开启警长竞选：先进入竞选流程，暂不公布昨夜死讯，让首夜死者同样能参与竞选
  if (nextDay === 1 && state.options.enableSheriff && state.sheriffId === undefined) {
    const alive = aliveIds(state.players);
    let next: GameState = {
      ...state,
      day: nextDay,
      phase: 'day_sheriff_decide',
      night: {
        witchSavedTonight: false,
        demonHunterImmune,
        pendingDeaths: deaths,
      },
      day_state: {
        speechOrder: alive,
        speeches: {},
        votes: {},
        sheriffCandidates: [],
        sheriffVotes: {},
      },
    };
    next = pushPublic(next, {
      kind: 'phase_change',
      text: '第 1 天破晓：公布昨夜消息前，先进行警长竞选。',
    });
    return next;
  }

  const nextWithDay: GameState = {
    ...state,
    day: nextDay,
  };
  return applyNightDeathsAndAnnounce(nextWithDay, deaths, demonHunterImmune);
}
