import type { Personality, Player, Role, Side } from './types';
import { ROLE_SIDE } from './types';

// ============================================================
// 7 人局身份配置:2 狼 / 2 民 / 1 预言家 / 1 女巫 / 1 猎人
// ============================================================
export const SEVEN_PLAYER_ROLES: Role[] = [
  'wolf',
  'wolf',
  'villager',
  'villager',
  'seer',
  'witch',
  'hunter',
];

// 新增 9人标准局角色分配: 3狼 / 3民 / 3神(预女猎)
export const NINE_PLAYER_ROLES: Role[] = [
  'wolf',
  'wolf',
  'wolf',
  'villager',
  'villager',
  'villager',
  'seer',
  'witch',
  'hunter',
];

// 新增 12人局角色分配: 4狼 / 4民 / 4神(预女猎魔)
export const TWELVE_PLAYER_ROLES: Role[] = [
  'wolf',
  'wolf',
  'wolf',
  'wolf',
  'villager',
  'villager',
  'villager',
  'villager',
  'seer',
  'witch',
  'hunter',
  'demon_hunter',
];

export const RULES = {
  witchCanSelfHealFirstNight: true, // 女巫首夜可以自救
  witchCanHealAndPoisonSameNight: false, // 同晚不能既救又毒
  pkOnTie: true, // 平票进 PK 再投一次
  forceWolfKillFirstNight: true, // 首夜禁止空刀
  hunterCannotShootIfPoisoned: true, // 被毒死的猎人不能开枪
  maxSpeechChars: 220, // 每人发言最大字符数
  wolfDiscussionRounds: 1, // 狼人夜晚讨论轮数
} as const;

// ============================================================
// 性格池:开局每个座位随机抽一个,让 7 个 AI 听起来不像一个人
// 这只影响发言/思考的语气,不影响游戏机制
// ============================================================
export const PERSONALITIES: Personality[] = [
  {
    name: '暴躁老哥',
    desc: '说话冲、直接、不耐烦。爱爆粗(妈的/卧槽/我去/操),爱怼人。打牌输了能气半天。',
  },
  {
    name: '老猫派',
    desc: '老玩家,谨慎多疑,什么都先怀疑一下。爱说"我先看看""再等等""我心证 X 有点不对劲"。语气偏冷静但话密。',
  },
  {
    name: '戏精',
    desc: '情绪化、夸张、动作大。一惊一乍("我擦!""卧槽!""完蛋了!"),爱用感叹号。死了也能哭丧两句。',
  },
  {
    name: '嘴皮子',
    desc: '话密、爱嘲讽、爱怼人,经常带点阴阳怪气。喜欢主动跳脸怀疑,语气挑衅。',
  },
  {
    name: '闷葫芦',
    desc: '话少,但说出来的每句都直接戳痛点。喜欢用短句,不爱解释。被问急了才补几句。',
  },
  {
    name: '自嘲咖',
    desc: '爱拿自己开玩笑。"我又又又当狼了""又是我抽到神""完蛋我又要被冤了"。语气轻松,带点丧。',
  },
  {
    name: '唠唠叨叨',
    desc: '想啥说啥,前后矛盾很常见。"刀5号——不,刀7号——等等,5号好像更可疑——算了刀3号吧"。长串自言自语。',
  },
  {
    name: '理性派',
    desc: '冷静克制,逻辑清晰但不冷冰冰,偶尔会蹦出一两句感慨。语气像在跟自己对话,不太用感叹号。',
  },
  {
    name: '抬杠王',
    desc: '别人说啥都先反驳一句再想想。"不对吧""我觉得不是""你这个推理站不住"。喜欢挑刺。',
  },
  {
    name: '老好人',
    desc: '不爱主动指责别人,被冲也比较温和地辩解。"我觉得 X 号也未必是坏人""我不想冤枉好人"。略软。',
  },
];

// ============================================================
// 洗牌发身份
// ============================================================
export function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 通过性格名取出 Personality 对象,找不到返回 undefined */
export function findPersonality(name: string | undefined): Personality | undefined {
  if (!name) return undefined;
  return PERSONALITIES.find((p) => p.name === name);
}

/**
 * 按"座位号 -> 性格名"映射给每个座位决定性格。
 *   - 没列入 map 的座位 = 无性格
 *   - map 值是空字符串 = 无性格
 *   - map 值是 '__random__' = 从池子里随机抽一个
 *   - map 值是具体性格名 = 用这个
 *
 * 注意:不再"开局所有座位自动抽性格"。如果调用方不传 personalityMap,
 * 那么所有座位都不会有性格 —— 由用户在设置里显式分配。
 */
function resolvePersonalityForSeat(
  seatId: number,
  personalityMap: Record<number, string> | undefined,
): Personality | undefined {
  if (!personalityMap) return undefined;
  const raw = personalityMap[seatId];
  if (raw === undefined || raw === '') return undefined;
  if (raw === '__random__') {
    return PERSONALITIES[Math.floor(Math.random() * PERSONALITIES.length)];
  }
  return findPersonality(raw);
}

export function assignRoles(
  seed?: Role[],
  personalityMap?: Record<number, string>,
): Player[] {
  const roles = shuffle(seed ?? SEVEN_PLAYER_ROLES);
  return roles.map((role, i) => {
    const seatId = i + 1;
    return {
      id: seatId,
      role,
      alive: true,
      personality: resolvePersonalityForSeat(seatId, personalityMap),
      witchHealUsed: role === 'witch' ? false : undefined,
      witchPoisonUsed: role === 'witch' ? false : undefined,
      hunterCanShoot: role === 'hunter' ? true : undefined,
      lastGuardedTargetId: role === 'guard' ? null : undefined,
      idiotRevealed: role === 'idiot' ? false : undefined,
    };
  });
}

// ============================================================
// 胜负判定(屠边规则)
// 好人赢:所有狼死光
// 狼人赢:所有平民死光  或  所有神职死光
// ============================================================
export function checkWinner(players: Player[]): Side | undefined {
  const alive = players.filter((p) => p.alive);
  const aliveWolves = alive.filter((p) => p.role === 'wolf').length;
  const aliveVillagers = alive.filter((p) => p.role === 'villager').length;
  
  // 动态匹配所有的神职人员，自适应 7/9/12 人局！
  const aliveGods = alive.filter(
    (p) =>
      p.role === 'seer' ||
      p.role === 'witch' ||
      p.role === 'hunter' ||
      p.role === 'guard' ||
      p.role === 'idiot' ||
      p.role === 'demon_hunter',
  ).length;

  if (aliveWolves === 0) return 'good';
  if (aliveVillagers === 0) return 'wolf'; // 屠民
  if (aliveGods === 0) return 'wolf'; // 屠神
  return undefined;
}

export function sideOf(role: Role): Side {
  return ROLE_SIDE[role];
}

export function aliveIds(players: Player[]): number[] {
  return players.filter((p) => p.alive).map((p) => p.id);
}

export function findPlayer(players: Player[], id: number): Player | undefined {
  return players.find((p) => p.id === id);
}
