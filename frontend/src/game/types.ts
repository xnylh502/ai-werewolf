// 狼人杀核心类型定义。
// 所有状态均为不可变快照：engine / night / day 的转换函数只返回新 GameState。

export type Role =
  | 'wolf'
  | 'villager'
  | 'seer'
  | 'witch'
  | 'hunter'
  | 'guard'
  | 'idiot'
  | 'demon_hunter';

export type Side = 'wolf' | 'good';

export type DeathReason =
  | 'wolf_kill'
  | 'witch_poison'
  | 'vote_out'
  | 'hunter_shot'
  | 'disconnect'
  | 'demon_hunter_hunt'
  | 'demon_hunter_backfire';

export interface Personality {
  /** 可选风格倾向名（默认不启用，让模型以原生状态参与） */
  name: string;
  /** 极克制的倾向说明 */
  desc: string;
}

export interface GameOptions {
  /** 第一夜前是否开启“初临圆桌”破冰环节（让素不相识的玩家先自然认识一下） */
  enableFirstMeet: boolean;
  /** 是否开启第一天警长竞选 */
  enableSheriff: boolean;
  /** 玩家出局后是否向全场公开其真实身份（默认 false，标准暗牌推理） */
  revealRoleOnDeath: boolean;
}

export interface Player {
  id: number; // 1..N，即座位号
  role: Role;
  alive: boolean;
  deathReason?: DeathReason;
  deathDay?: number; // 死讯公布所在的天数（第 1 天早晨 = 1）

  /** 可选性格倾向，默认 undefined（保持模型原生本色） */
  personality?: Personality;

  // 女巫专属
  witchHealUsed?: boolean;
  witchPoisonUsed?: boolean;

  // 猎人专属：被女巫毒死时无法开枪
  hunterCanShoot?: boolean;

  // 守卫专属：上一晚守护的目标（不能连续两晚守同一人）
  lastGuardedTargetId?: number | null;

  // 白痴专属：翻牌免死后失去投票权但保留发言权
  idiotRevealed?: boolean;

  // 警长专属
  isSheriff?: boolean;
}

export type Phase =
  | 'lobby'
  | 'day_intro' // 开局初临圆桌破冰
  | 'night_wolf' // 夜晚：狼人密谈 + 确认目标
  | 'night_seer' // 夜晚：预言家查验
  | 'night_guard' // 夜晚：守卫守护
  | 'night_witch' // 夜晚：女巫决策
  | 'night_demon_hunter' // 夜晚：猎魔人行动
  | 'day_sheriff_decide' // 第一天公布死讯前：警长竞选表态
  | 'day_sheriff_speech' // 警长竞选发言
  | 'day_sheriff_vote' // 警徽公投
  | 'day_announce' // 公布昨夜结果
  | 'day_last_words_night' // 首夜死者遗言
  | 'day_sheriff_assign' // 已出局警长移交/撕毁警徽
  | 'day_speech' // 白天自由发言
  | 'day_vote' // 白天放逐投票（同时暗投）
  | 'day_pk_speech' // 平票 PK 发言
  | 'day_vote_pk' // 平票 PK 投票
  | 'day_last_words_vote' // 被投出者遗言
  | 'day_hunter_shoot' // 猎人开枪
  | 'game_over';

export interface PublicEvent {
  day: number;
  phase: Phase;
  kind:
    | 'phase_change'
    | 'announce_death'
    | 'no_death'
    | 'speech'
    | 'vote'
    | 'vote_result'
    | 'last_words'
    | 'hunter_shot'
    | 'game_over';
  text: string;
  speakerId?: number;
  targetId?: number;
  meta?: Record<string, unknown>;
}

export interface PrivateThought {
  day: number;
  phase: Phase;
  playerId: number;
  thinking: string;
  action?: string;
}

export interface WolfChatEntry {
  day: number; // 第几夜（0 = 第一晚）
  wolfId: number;
  text: string;
}

export interface SeerCheckEntry {
  day: number;
  targetId: number;
  isWolf: boolean;
}

export interface WitchActionEntry {
  day: number;
  action: 'heal' | 'poison' | 'pass';
  targetId?: number;
}

export interface GuardActionEntry {
  day: number;
  targetId: number | null;
}

export interface DemonHunterEntry {
  day: number;
  targetId: number | null;
  outcome: 'killed_wolf' | 'backfire' | 'pass';
}

export interface RoleRecords {
  wolfChat: WolfChatEntry[];
  seerChecks: SeerCheckEntry[];
  witchActions: WitchActionEntry[];
  guardActions: GuardActionEntry[];
  demonHunterActions: DemonHunterEntry[];
}

export interface GameState {
  day: number; // 第几天（0 = 开局/第一夜，1 = 第一天白天）
  phase: Phase;
  options: GameOptions;
  players: Player[];
  publicLog: PublicEvent[];
  privateLog: PrivateThought[];
  records: RoleRecords;
  sheriffId?: number;

  // 当前夜晚临时状态
  night: {
    wolfKillTargetId?: number;
    witchSavedTonight: boolean;
    witchPoisonTargetId?: number;
    seerCheckedId?: number;
    seerCheckedIsWolf?: boolean;
    guardTargetId?: number;
    demonHunterTargetId?: number;
    demonHunterImmune?: boolean;
    /** 第一天警长竞选期间暂存昨夜死亡结算结果，竞选结束后统一公布 */
    pendingDeaths?: Record<number, DeathReason>;
  };

  // 当前白天临时状态
  day_state: {
    speechOrder: number[];
    speeches: Record<number, string>;
    votes: Record<number, number | null>;
    pkCandidates?: number[];
    pendingExecuteId?: number; // 等待遗言的被放逐玩家
    pendingHunterShooterId?: number;
    pendingHunterContext?: 'night' | 'vote';

    // 警长流程状态
    sheriffCandidates?: number[];
    sheriffVotes?: Record<number, number | null>;
    sheriffDecidedOrder?: 'clockwise' | 'counter';
    pendingSheriffRecoverPhase?: Phase;
  };

  winner?: Side;
}

export const ROLE_LABEL: Record<Role, string> = {
  wolf: '狼人',
  villager: '平民',
  seer: '预言家',
  witch: '女巫',
  hunter: '猎人',
  guard: '守卫',
  idiot: '白痴',
  demon_hunter: '猎魔人',
};

export const PHASE_LABEL: Record<Phase, string> = {
  lobby: '入座准备',
  day_intro: '初临圆桌',
  night_wolf: '深夜 · 狼人低语',
  night_seer: '深夜 · 预言家查验',
  night_guard: '深夜 · 守卫守护',
  night_witch: '深夜 · 女巫抉择',
  night_demon_hunter: '深夜 · 猎魔人行动',
  day_sheriff_decide: '晨间 · 警长参选',
  day_sheriff_speech: '晨间 · 竞选发言',
  day_sheriff_vote: '晨间 · 警徽投票',
  day_announce: '破晓 · 昨夜消息',
  day_last_words_night: '破晓 · 昨夜遗言',
  day_sheriff_assign: '警徽交接',
  day_speech: '白昼 · 轮流讨论',
  day_vote: '白昼 · 放逐投票',
  day_pk_speech: '平票 · 再次申辩',
  day_vote_pk: '平票 · 再次投票',
  day_last_words_vote: '放逐 · 最后的话',
  day_hunter_shoot: '猎人开枪',
  game_over: '终局落幕',
};

export const ROLE_SIDE: Record<Role, Side> = {
  wolf: 'wolf',
  villager: 'good',
  seer: 'good',
  witch: 'good',
  hunter: 'good',
  guard: 'good',
  idiot: 'good',
  demon_hunter: 'good',
};

export const GOD_ROLES: ReadonlySet<Role> = new Set([
  'seer',
  'witch',
  'hunter',
  'guard',
  'idiot',
  'demon_hunter',
]);
