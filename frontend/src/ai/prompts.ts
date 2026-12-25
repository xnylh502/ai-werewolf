// 原生感提示词设计：
// 1. 零表演指令、零黑话词典、零台词范例、零强加刻板人设 —— 把表达权和性格还给模型本身
// 2. 动态根据当前真实板子（人数、角色配比、警长/翻牌开关）生成客观简洁的规则说明
// 3. 用平实、有留白的日常语言建立“刚来到桌旁、素不相识、一起摸索游玩”的临场感

import type { GameState, Phase, Player, Role } from '../game/types';
import { GOD_ROLES, ROLE_LABEL } from '../game/types';

// 每个角色的简明客观说明（仅当该角色实际存在于本局板子中时才展示）
const ROLE_BRIEF: Record<Role, string> = {
  wolf: '狼人：与狼队友互知身份；每天夜里一起商量并选出一名其他人淘汰。',
  villager: '平民：没有夜晚特殊能力，白天通过倾听、交流和投票找出狼人。',
  seer: '预言家：每晚可以查验一名存活玩家的阵营（确认对方是狼人还是好人）。',
  witch: '女巫：拥有一瓶解药（可救下当晚被狼人袭击的人，仅第一晚可自救）和一瓶毒药（可毒杀一名存活玩家）；每瓶限用一次，同一晚不能同时使用两瓶。',
  hunter: '猎人：被狼人袭击或被白天投票放逐出局时，可以开枪带走一名存活玩家（若被女巫毒死则无法开枪）。',
  guard: '守卫：每晚可守护一名存活玩家（含自己）免受狼人袭击，但不能连续两晚守护同一人；若守护的目标恰好同时被女巫解药所救，该目标仍会出局。',
  idiot: '白痴：首次在白天被投票放逐时会翻牌免死，继续留在场上发言，但失去后续投票权。',
  demon_hunter: '猎魔人：自身免疫狼人袭击；从第二夜起每晚可选择狩猎一人——若对方是狼人则对方出局，若对方是好人则自己反噬出局。',
};

const ROLE_PRIVATE_NOTES: Record<Role, string> = {
  wolf: `你是狼人阵营的一员。你知道自己的狼队友是谁，但不知道其他人的具体身份。
白天你可以自由发言、伪装或引导讨论，但一旦被大家怀疑并投票放逐就会出局。`,
  villager: `你是一名普通平民，属于好人阵营。你在夜晚没有行动，也不知道其他人的真实身份，需要靠白天的交流、观察和直觉去判断谁可信、谁在说谎。`,
  seer: `你是预言家，属于好人阵营。每晚你能确认一名存活玩家是好人还是狼人，查验结果一定真实。你可以在白天自行决定是否公开身份与查验信息，也可以暂时保密。`,
  witch: `你是女巫，属于好人阵营。你手里有一瓶解药和一瓶毒药，各只能用一次，且同一晚不能同时使用。第一晚若自己被袭击可以自救，从第二晚起不能自救。`,
  hunter: `你是猎人，属于好人阵营。你在夜晚没有行动；如果你被狼人袭击或被白天投票放逐，可以在离开时选择带走一名存活玩家，也可以选择不开枪。但若被女巫毒死，则无法开枪。`,
  guard: `你是守卫，属于好人阵营。每晚可以选择守护一名存活玩家（包括自己）挡下狼人的袭击，也可以不守；但不能连续两晚守护同一个人。注意：如果女巫同一晚也对你的守护目标用了解药，两人力量冲突反而会导致目标出局。`,
  idiot: `你是白痴，属于好人阵营。你在夜晚没有行动；如果你在白天被大家投票放逐，你会翻开身份牌免于出局，之后仍可参与讨论，但不再拥有投票权。`,
  demon_hunter: `你是猎魔人，属于好人阵营。你自身不受狼人夜间袭击影响。第一夜无法狩猎；从第二夜起每晚可选择狩猎一名玩家（也可放弃）——猎中狼人则狼人出局，猎错好人则你自己反噬出局。`,
};

function summarizeBoard(state: GameState): {
  compositionLine: string;
  presentRoles: Role[];
  winConditionText: string;
} {
  const counts = new Map<Role, number>();
  for (const p of state.players) {
    counts.set(p.role, (counts.get(p.role) ?? 0) + 1);
  }

  const orderedRoles: Role[] = [
    'wolf',
    'villager',
    'seer',
    'witch',
    'hunter',
    'guard',
    'idiot',
    'demon_hunter',
  ];
  const presentRoles = orderedRoles.filter((r) => (counts.get(r) ?? 0) > 0);
  const compositionLine = presentRoles
    .map((r) => `${ROLE_LABEL[r]} ${counts.get(r)} 人`)
    .join('、');

  const wolfCount = counts.get('wolf') ?? 0;
  const villagerCount = counts.get('villager') ?? 0;
  const godCount = presentRoles
    .filter((r) => GOD_ROLES.has(r))
    .reduce((acc, r) => acc + (counts.get(r) ?? 0), 0);

  const wolfWinParts: string[] = [];
  if (villagerCount > 0) wolfWinParts.push(`全部 ${villagerCount} 名平民出局`);
  if (godCount > 0) wolfWinParts.push(`全部 ${godCount} 名神职出局`);

  const winConditionText = [
    `- 好人阵营获胜：全部 ${wolfCount} 名狼人出局。`,
    `- 狼人阵营获胜：${wolfWinParts.join('，或 ')}。`,
  ].join('\n');

  return { compositionLine, presentRoles, winConditionText };
}

export function buildSystemPrompt(self: Player, state: GameState): string {
  const { compositionLine, presentRoles, winConditionText } = summarizeBoard(state);
  const total = state.players.length;
  const seatIds = state.players.map((p) => `${p.id} 号`).join('、');

  const roleListText = presentRoles.map((r) => `- ${ROLE_BRIEF[r]}`).join('\n');

  const ruleNotes: string[] = [
    '- 游戏按「夜晚 → 白天」交替进行。夜晚只有对应身份的人睁眼行动；白天大家轮流公开发言，然后所有人同时暗投，得票最多者被放逐。',
    '- 若投票出现平票，平票的人会再各说一段话，由其余有投票权的存活玩家再次投票；若再次平票，则当天无人出局。',
    state.options.enableSheriff
      ? '- 第 1 天天亮后、公布昨夜消息前，会先进行一次警长竞选。警长投票计为 1.5 票，并决定每天的发言方向；警长出局时可将警徽移交他人或撕毁。'
      : '- 本局没有警长机制，每人投票权重均为 1 票。',
    state.options.revealRoleOnDeath
      ? '- 玩家出局后会公开其真实身份。'
      : '- 玩家出局后不会公开真实身份，也不会公布具体死因。',
    '- 第一夜出局的玩家和白天被放逐的玩家有一次留下遗言的机会；第二夜及之后夜里出局不再留遗言。',
  ];

  const sections: string[] = [
    `你刚刚坐在一张圆桌旁，身边还有另外 ${total - 1} 位彼此素不相识的参与者。你们面前各自扣着一张身份牌，接下来要一起玩一场轮流交谈、推理和投票的桌游。

关于你如何思考和说话：
- 请全程使用简体中文思考与发言。
- 你不需要模仿某种套路，也不需要背诵专业黑话或强装老手；就用你平时最自然、最真实的思维方式去理解规则、听别人说话、表达你的想法、疑惑、直觉或判断。
- 刚开局信息很少、拿不准主意、甚至还在慢慢适应和摸索，都是很自然的事，如实面对即可。
- 每次回复请只输出一个合法的 JSON 对象，不要包含额外解释或代码块标记。`,

    `## 本局基本信息
- 参与座位：${seatIds}（共 ${total} 人）
- 身份构成：${compositionLine}
- 你的座位：**${self.id} 号**
- 你的身份：**${ROLE_LABEL[self.role]}**

## 你的身份说明
${ROLE_PRIVATE_NOTES[self.role]}`,

    `## 本局包含的身份与规则
${roleListText}

### 基本流程
${ruleNotes.join('\n')}

### 胜负条件
${winConditionText}`,
  ];

  if (self.role === 'wolf') {
    const teammates = state.players.filter((p) => p.role === 'wolf' && p.id !== self.id);
    if (teammates.length > 0) {
      sections.push(
        `## 你的同伴\n与你同属狼人阵营的是：${teammates
          .map((p) => `${p.id} 号${p.alive ? '' : '（已出局）'}`)
          .join('、')}。`,
      );
    } else {
      sections.push('## 你的同伴\n本局只有你一名狼人。');
    }
  }

  if (self.personality) {
    sections.push(
      `## 表达风格参考（可选倾向）\n${self.personality.name}：${self.personality.desc}（自然融入即可，不要刻意提及或生硬表演。）`,
    );
  }

  return sections.join('\n\n');
}

// ============================================================
// 阶段简明说明（按具体任务区分，消除讨论与拍板格式冲突）
// ============================================================
export type TaskPromptKind =
  | 'day_intro'
  | 'night_wolf_discuss'
  | 'night_wolf_decide'
  | 'night_seer'
  | 'night_guard'
  | 'night_witch'
  | 'night_demon_hunter'
  | 'day_sheriff_decide'
  | 'day_sheriff_speech'
  | 'day_sheriff_vote'
  | 'day_sheriff_assign'
  | 'day_sheriff_order'
  | 'day_last_words_night'
  | 'day_last_words_vote'
  | 'day_speech'
  | 'day_pk_speech'
  | 'day_vote'
  | 'day_vote_pk'
  | 'day_hunter_shoot';

export function buildPhaseHint(phase: Phase): string {
  const map: Partial<Record<Phase, string>> = {
    day_intro: '现在是初临圆桌的破冰时刻，第一个夜晚尚未开始。',
    night_wolf: '现在是深夜，狼人睁眼行动。',
    night_seer: '现在是深夜，轮到预言家查验。',
    night_guard: '现在是深夜，轮到守卫决定是否守护。',
    night_witch: '现在是深夜，轮到女巫决定是否用药。',
    night_demon_hunter: '现在是深夜，轮到猎魔人决定是否狩猎。',
    day_sheriff_decide: '现在是第 1 天晨间，公布昨夜情况前，决定是否参选警长。',
    day_sheriff_speech: '现在是警长竞选发言阶段。',
    day_sheriff_vote: '现在是警长投票阶段（同时暗投）。',
    day_sheriff_assign: '你已出局，请决定如何处置你的警徽。',
    day_last_words_night: '你在昨夜出局，现在可以留下一段公开遗言。',
    day_last_words_vote: '你在白天投票中被放逐，现在可以留下一段公开遗言。',
    day_speech: '现在是白天自由讨论阶段，轮到你发言。',
    day_pk_speech: '你进入了平票再次申辩阶段，轮到你发言。',
    day_vote: '白天讨论结束，现在进入全体同时暗投阶段。',
    day_vote_pk: '平票申辩结束，现在进入再次同时暗投阶段。',
    day_hunter_shoot: '你已出局并触发猎人开枪，可以带走一名存活玩家或选择不开枪。',
  };
  return map[phase] ?? '';
}

export const SCHEMA = {
  introSpeech:
    '请仅输出 JSON：{ "thinking": "你此刻真实的想法（仅观察者可见）", "speech": "你想对大家说的第一句话（自然简洁即可）" }',
  wolfDiscuss:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "proposal": "你给狼队友的简短提议（队友能看到）" }',
  wolfDecide:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <最终袭击的存活非狼玩家座位号，数字> }',
  seer:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要查验的存活玩家座位号，数字，不能选自己> }',
  guard:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要守护的存活玩家座位号数字，或 null 表示今晚不守> }',
  witch:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "heal": <true 或 false>, "poisonTarget": <要毒的存活玩家座位号数字，不毒填 null> }',
  demonHunter:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要狩猎的存活玩家座位号数字，不狩猎填 null> }',
  speech:
    '请仅输出 JSON：{ "thinking": "你的真实想法（仅观察者可见）", "speech": "你的公开发言（所有玩家都能听到）" }',
  vote:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要投的存活玩家座位号数字，弃票填 null>, "vote_speech": "一句简短的投票说明（可选，可为空字符串）" }',
  lastWords:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "words": "你想留给场上所有人的最后的话" }',
  hunterShoot:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要带走的存活玩家座位号数字，不开枪填 null> }',
  sheriffDecide:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "run": <true 表示参选警长，false 表示不参选> }',
  sheriffSpeech:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "speech": "你的警长竞选发言" }',
  sheriffVote:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <要投的候选人座位号数字，弃票填 null> }',
  sheriffAssign:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "target": <移交警徽的存活玩家座位号数字，撕毁填 null> }',
  sheriffOrder:
    '请仅输出 JSON：{ "thinking": "你的真实想法", "order": <"clockwise" 表示顺时针，"counter" 表示逆时针> }',
} as const;
