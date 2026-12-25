import type { GameOptions, Personality, Player, Role, Side } from './types';
import { GOD_ROLES, ROLE_SIDE } from './types';

// ============================================================
// 经典板子预设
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
  witchCanSelfHealFirstNight: true,
  witchCanHealAndPoisonSameNight: false,
  pkOnTie: true,
  forceWolfKillFirstNight: true,
  hunterCannotShootIfPoisoned: true,
  firstNightOnlyLastWords: true,
} as const;

export function defaultGameOptions(playerCount: number): GameOptions {
  return {
    enableFirstMeet: true,
    enableSheriff: playerCount >= 9,
    revealRoleOnDeath: false,
  };
}

// ============================================================
// 可选风格倾向（默认全部留空，让大模型以原生本色参与）
// 相比旧版的脸谱化小品人设，这里极其克制，仅作为微调说话偏好。
// ============================================================
export const PERSONALITIES: Personality[] = [
  {
    name: '谨慎观察型',
    desc: '倾向先听别人说、习惯记细节，不太急着下结论。',
  },
  {
    name: '直觉敏锐型',
    desc: '容易注意别人语气里的停顿和前后变化，想到什么常直接问出来。',
  },
  {
    name: '温和商量型',
    desc: '语气平和，倾向把大家拉到一起慢慢梳理，不太喜欢激烈指责。',
  },
  {
    name: '干脆直接型',
    desc: '说话简短直白，有怀疑会直接挑明，不太绕弯子。',
  },
  {
    name: '好奇提问型',
    desc: '喜欢向别人追问原因，对局势变化保持好奇心和探索欲。',
  },
  {
    name: '冷静条理型',
    desc: '习惯把已知事实和猜测分开说，遇事不易慌张。',
  },
];

export function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function findPersonality(name: string | undefined): Personality | undefined {
  if (!name) return undefined;
  return PERSONALITIES.find((p) => p.name === name);
}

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
  skipShuffle = false,
): Player[] {
  const base = seed ?? SEVEN_PLAYER_ROLES;
  const roles = skipShuffle ? [...base] : shuffle(base);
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
// 胜负判定（屠边规则，自适应自定义板子）
// 好人赢：所有狼人出局
// 狼人赢：所有平民出局 或 所有神职出局（仅统计开局实际存在的阵营边）
// ============================================================
export function checkWinner(players: Player[]): Side | undefined {
  const alive = players.filter((p) => p.alive);
  const aliveWolves = alive.filter((p) => p.role === 'wolf').length;
  if (aliveWolves === 0) return 'good';

  const hasVillagersAtStart = players.some((p) => p.role === 'villager');
  const hasGodsAtStart = players.some((p) => GOD_ROLES.has(p.role));

  const aliveVillagers = alive.filter((p) => p.role === 'villager').length;
  const aliveGods = alive.filter((p) => GOD_ROLES.has(p.role)).length;

  if (hasVillagersAtStart && aliveVillagers === 0) return 'wolf';
  if (hasGodsAtStart && aliveGods === 0) return 'wolf';
  if (!hasVillagersAtStart && !hasGodsAtStart) return 'wolf';
  return undefined;
}

export function sideOf(role: Role): Side {
  return ROLE_SIDE[role];
}

export function isGodRole(role: Role): boolean {
  return GOD_ROLES.has(role);
}

export function aliveIds(players: Player[]): number[] {
  return players.filter((p) => p.alive).map((p) => p.id);
}

export function findPlayer(players: Player[], id: number): Player | undefined {
  return players.find((p) => p.id === id);
}
