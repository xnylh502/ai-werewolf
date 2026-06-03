// 7 人狼人杀核心类型定义。
// 状态都是不可变的:engine 的 step 函数永远返回新 GameState,UI 直接订阅最新快照。

export type Role = 'wolf' | 'villager' | 'seer' | 'witch' | 'hunter' | 'guard' | 'idiot' | 'demon_hunter';

export type Side = 'wolf' | 'good';

export type DeathReason = 'wolf_kill' | 'witch_poison' | 'vote_out' | 'hunter_shot' | 'disconnect' | 'demon_hunter_hunt' | 'demon_hunter_backfire';

export interface Personality {
  /** 显示用的标签,例如 "暴躁老哥" */
  name: string;
  /** 一两句话描述,会塞进 system prompt */
  desc: string;
}

export interface Player {
  id: number; // 1..N,即"几号位"
  role: Role;
  alive: boolean;
  deathReason?: DeathReason;
  deathDay?: number; // 在第几天死的(0 = 第一晚)

  /** 随机分配的性格,影响 AI 的语气和发言风格(不影响游戏机制) */
  personality?: Personality;

  // 女巫专属
  witchHealUsed?: boolean;
  witchPoisonUsed?: boolean;

  // 猎人专属:被女巫毒死时无法开枪
  hunterCanShoot?: boolean;

  // 守卫专属:记录前一晚守护的目标(不能连续两晚守护同一个人)
  lastGuardedTargetId?: number | null;

  // 白痴专属:记录是否已经翻牌免死，失去投票权
  idiotRevealed?: boolean;

  // 警长专属
  isSheriff?: boolean;
}

export type Phase =
  | 'lobby' // 还没开始
  | 'night_wolf' // 狼人讨论 + 刀人
  | 'night_seer' // 预言家查验
  | 'night_guard' // 新增: 守卫守护
  | 'night_witch' // 女巫决策
  | 'night_demon_hunter' // 新增: 猎魔人行动
  | 'day_announce' // 公布昨夜死讯
  | 'day_last_words_night' // 昨夜死者遗言
  | 'day_sheriff_decide' // 警长竞选意愿表态
  | 'day_sheriff_speech' // 警长竞选人发言
  | 'day_sheriff_vote' // 警长竞选公投
  | 'day_sheriff_assign' // 已死警长移交/撕毁警徽
  | 'day_speech' // 白天自由发言(轮流)
  | 'day_vote' // 白天投票
  | 'day_pk_speech' // 平票 PK 候选人再发言
  | 'day_vote_pk' // 平票 PK 再投票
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
  text: string; // 给所有 AI 共享的公开台词
  speakerId?: number;
  targetId?: number;
  meta?: Record<string, unknown>;
}

export interface PrivateThought {
  day: number;
  phase: Phase;
  playerId: number;
  thinking: string; // AI 的私密思考
  action?: string; // 这次动作摘要(如 "投票 3 号" / "刀杀 5 号")
}

export interface GameState {
  day: number; // 第几个白天(0 表示还没到第一天白天)
  phase: Phase;
  players: Player[];
  publicLog: PublicEvent[];
  privateLog: PrivateThought[]; // 上帝视角才看得见
  sheriffId?: number; // 当前警长玩家ID

  // 当前夜晚的临时状态(进入白天会被结算掉)
  night: {
    wolfKillTargetId?: number;
    witchSavedTonight: boolean;
    witchPoisonTargetId?: number;
    seerCheckedId?: number;
    seerCheckedIsWolf?: boolean;
    guardTargetId?: number; // 新增: 守卫当晚守护的目标
    
    // 猎魔人当晚临时状态
    demonHunterTargetId?: number; // 猎魔人当晚狩猎的目标ID
    demonHunterImmune?: boolean;  // 猎魔人当晚是否成功触发免刀护盾
  };

  // 当前白天的临时状态
  day_state: {
    speechOrder: number[]; // 还没发言的玩家(按顺序)
    speeches: Record<number, string>; // playerId -> 公开发言内容
    votes: Record<number, number | null>; // voter -> target(null = 弃票)
    pkCandidates?: number[]; // 平票 PK 的候选人
    pendingHunterShooterId?: number; // 即将开枪的猎人 id
    pendingHunterContext?: 'night' | 'vote'; // 猎人开枪是因为夜里死还是被投出
    
    // 艾特插话表决机制状态定义
    replyCountToday?: number; // 今天已用艾特插话回复额度 (上限3)
    pendingReplyId?: number;  // 当前被艾特的玩家 ID
    pendingReplyStep?: 'decide' | 'vote' | 'speech'; // 插话子步骤
    replyVotes?: Record<number, boolean>; // 各玩家表决票记录 (voter -> approve)

    // 警长选举与指定发言顺序状态定义
    sheriffCandidates?: number[]; // 上警参选者列表
    sheriffVotes?: Record<number, number | null>; // 警徽选举投票记录 (voter -> candidate)
    sheriffDecidedOrder?: 'clockwise' | 'counter'; // 警长决定的发言顺序：顺时针/逆时针
    pendingSheriffRecoverPhase?: Phase; // 警徽交接完毕后恢复的阶段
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
  lobby: '准备中',
  night_wolf: '夜晚 · 狼人行动',
  night_seer: '夜晚 · 预言家查验',
  night_guard: '夜晚 · 守卫守护',
  night_witch: '夜晚 · 女巫决策',
  night_demon_hunter: '夜晚 · 猎魔人行动',
  day_announce: '白天 · 公布死讯',
  day_last_words_night: '白天 · 昨夜遗言',
  day_sheriff_decide: '白天 · 竞选警长表态',
  day_sheriff_speech: '白天 · 警长竞选宣言',
  day_sheriff_vote: '白天 · 警徽选举投票',
  day_sheriff_assign: '白天 · 警徽交接',
  day_speech: '白天 · 自由发言',
  day_vote: '白天 · 投票',
  day_pk_speech: '白天 · PK 发言',
  day_vote_pk: '白天 · 平票 PK',
  day_last_words_vote: '白天 · 放逐遗言',
  day_hunter_shoot: '白天 · 猎人开枪',
  game_over: '游戏结束',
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
