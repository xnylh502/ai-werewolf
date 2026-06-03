// 夜晚阶段的动作处理函数。AI 层调用这些把决策灌进状态。

import { checkAndApplyWinner, killPlayer, pushPrivate, pushPublic, setPhase, updatePlayer } from './engine';
import { findPlayer } from './rules';
import type { GameState, DeathReason } from './types';

// ------------------------------------------------------------
// 狼人:首夜讨论 + 最终决定刀谁
// ------------------------------------------------------------
export function wolfDiscuss(
  state: GameState,
  wolfId: number,
  thinking: string,
  proposal: string,
): GameState {
  return pushPrivate(state, {
    playerId: wolfId,
    thinking,
    action: `狼人讨论:${proposal}`,
  });
}

export function wolfDecideKill(state: GameState, targetId: number | null): GameState {
  const target = targetId !== null ? findPlayer(state.players, targetId) : undefined;
  const next: GameState = {
    ...state,
    night: {
      ...state.night,
      wolfKillTargetId: (target && target.alive && targetId !== null) ? targetId : undefined,
    },
  };
  return setPhase(next, 'night_seer');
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
  if (!target) return state;
  const isWolf = target.role === 'wolf';
  let next: GameState = {
    ...state,
    night: { ...state.night, seerCheckedId: targetId, seerCheckedIsWolf: isWolf },
  };
  next = pushPrivate(next, {
    playerId: seerId,
    thinking,
    action: `查验 ${targetId} 号 -> ${isWolf ? '狼人' : '好人'}`,
  });
  return setPhase(next, 'night_guard');
}

// ------------------------------------------------------------
// 女巫决策:救 / 毒 / 都不用
// 规则:同一晚不能既救又毒;女巫首夜可以自救,之后不能自救
// ------------------------------------------------------------
export interface WitchDecision {
  heal: boolean; // 是否对今夜被刀的目标使用解药
  poisonTargetId?: number; // 毒杀目标(若有)
  thinking: string;
}

export function witchAct(state: GameState, witchId: number, decision: WitchDecision): GameState {
  const witch = findPlayer(state.players, witchId);
  if (!witch) return state;

  let next = state;
  let actionSummary = '空过';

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
    actionSummary = `用解药救 ${killedId} 号`;
  }

  // 同晚不能既救又毒
  if (!healAllowed && decision.poisonTargetId && !witch.witchPoisonUsed) {
    next = updatePlayer(next, witchId, { witchPoisonUsed: true });
    next = {
      ...next,
      night: { ...next.night, witchPoisonTargetId: decision.poisonTargetId },
    };
    actionSummary = `用毒药毒 ${decision.poisonTargetId} 号`;
  }

  next = pushPrivate(next, {
    playerId: witchId,
    thinking: decision.thinking,
    action: `女巫:${actionSummary}`,
  });

  // 流转到猎魔人阶段
  return setPhase(next, 'night_demon_hunter');
}

// ------------------------------------------------------------
// 守卫行动
// ------------------------------------------------------------
export function guardProtect(
  state: GameState,
  guardId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  const next: GameState = {
    ...state,
    night: { ...state.night, guardTargetId: targetId ?? undefined },
  };
  // 更新守卫的 lastGuardedTargetId，作为下一次的历史依据
  const updated = updatePlayer(next, guardId, { lastGuardedTargetId: targetId });
  
  const summary = targetId === null ? '空过不守' : `守护 ${targetId} 号`;
  const stateWithThought = pushPrivate(updated, {
    playerId: guardId,
    thinking,
    action: `守卫:${summary}`,
  });

  // 守护完毕，流转到女巫阶段
  return setPhase(stateWithThought, 'night_witch');
}

// ------------------------------------------------------------
// 夜晚结算 -> 进入白天 announce 阶段
// 关键:必须"先把 day 加 1"再 killPlayer,这样 deathDay = 死讯被宣布的那一天,
// 后续"找今天死的人"才能匹配上(否则连遗言阶段都进不去)。
// ------------------------------------------------------------
export function demonHunterHunt(
  state: GameState,
  hunterId: number,
  targetId: number | null,
  thinking: string,
): GameState {
  const next: GameState = {
    ...state,
    night: { ...state.night, demonHunterTargetId: targetId ?? undefined },
  };
  const summary = targetId === null ? '放弃狩猎' : `选择狩猎 ${targetId} 号`;
  const stateWithThought = pushPrivate(next, {
    playerId: hunterId,
    thinking,
    action: `猎魔人:${summary}`,
  });
  // 猎魔人行动完毕，进行夜晚结算进入白天
  return resolveNight(stateWithThought);
}

// ------------------------------------------------------------
// 夜晚结算 -> 进入白天 announce 阶段
// 关键:必须"先把 day 加 1"再 killPlayer,这样 deathDay = 死讯被宣布的那一天,
// 后续"找今天死的人"才能匹配上(否则连遗言阶段都进不去)。
// ------------------------------------------------------------
function resolveNight(state: GameState): GameState {
  const { wolfKillTargetId, witchSavedTonight, witchPoisonTargetId, guardTargetId, demonHunterTargetId } = state.night;

  const deaths: Record<number, DeathReason> = {};

  // 1. 寻找场上存活的猎魔人
  const demonHunter = state.players.find((p) => p.alive && p.role === 'demon_hunter');
  
  let finalWolfKillTargetId = wolfKillTargetId;
  let hunterBackfire = false;
  let demonHunterImmune = false;

  // 2. 结算猎魔人狩猎
  if (demonHunter && demonHunterTargetId !== undefined) {
    const targetPlayer = findPlayer(state.players, demonHunterTargetId);
    if (targetPlayer) {
      if (targetPlayer.role === 'wolf') {
        // 成功猎狼：该狼人必死，且今晚狼刀失效（被封锁）
        deaths[demonHunterTargetId] = 'demon_hunter_hunt';
        finalWolfKillTargetId = undefined;
      } else {
        // 猎错好人：猎魔人自己被反噬而死，好人无事
        hunterBackfire = true;
        deaths[demonHunter.id] = 'demon_hunter_backfire';
      }
    }
  }

  // 3. 结算狼人刀杀
  if (finalWolfKillTargetId !== undefined) {
    const isTargetHunter = demonHunter && finalWolfKillTargetId === demonHunter.id;
    if (isTargetHunter && !hunterBackfire) {
      // 猎魔人免疫狼刀
      demonHunterImmune = true;
    } else {
      // 正常玩家，按照同守同救奶穿规则
      const isGuarded = guardTargetId === finalWolfKillTargetId;
      const isSaved = witchSavedTonight;

      if (isGuarded && isSaved) {
        deaths[finalWolfKillTargetId] = 'wolf_kill';
      } else if (!isGuarded && !isSaved) {
        deaths[finalWolfKillTargetId] = 'wolf_kill';
      }
    }
  }

  // 4. 结算女巫毒药（免刀、同守均无法防毒）
  if (witchPoisonTargetId !== undefined) {
    deaths[witchPoisonTargetId] = 'witch_poison';
  }

  // 5. 天亮，day++
  let next: GameState = {
    ...state,
    day: state.day + 1,
    phase: 'day_announce',
    night: {
      witchSavedTonight: false,
      demonHunterImmune,
    },
  };

  // 第一天白天开始前，如果还没有警长，拦截进入警长竞选意愿表态
  if (next.day === 1 && next.sheriffId === undefined) {
    next.phase = 'day_sheriff_decide';
  }

  // 执行死亡结算
  const deadIds = Object.keys(deaths).map(Number);
  for (const id of deadIds) {
    next = killPlayer(next, id, deaths[id]);
  }

  // 公布死讯
  if (deadIds.length === 0) {
    next = pushPublic(next, {
      kind: 'no_death',
      text: `第 ${next.day} 天:昨夜平安夜,无人死亡。`,
    });
  } else {
    next = pushPublic(next, {
      kind: 'announce_death',
      text: `第 ${next.day} 天:昨夜 ${deadIds.map((d) => `${d} 号`).join('、')} 死亡。`,
      meta: { deaths: deadIds },
    });
  }

  next = checkAndApplyWinner(next);
  return next;
}
