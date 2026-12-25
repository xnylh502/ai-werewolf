// 单个 AI 玩家的 Agent。
// 核心改进：
// 1. 彻底移除误杀神职报信息的 LEAK_PATTERNS，不再强行篡改预言家/女巫/守卫发言
// 2. 向 AI 提供结构化、零剧透的场上信息（遵守 revealRoleOnDeath 开关）
// 3. 狼人真实共享 state.records.wolfChat 密谈；神职准确拿到查验/药剂/守护/狩猎清单
// 4. 保留原生思维链（reasoning_content），零多余表演指令

import type { GameState, Phase, Player } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import { chatStream, parseJsonLoose, type LLMConfig } from './llm';
import { buildPhaseHint, buildSystemPrompt, SCHEMA } from './prompts';
import {
  validateDemonHunter,
  validateGuard,
  validateHunterShoot,
  validateLastWords,
  validateSeer,
  validateSheriffAssign,
  validateSheriffDecide,
  validateSheriffOrder,
  validateSheriffVote,
  validateSpeech,
  validateVote,
  validateWitch,
  validateWolfDecide,
  validateWolfDiscuss,
  type GuardValidateExtra,
  type SheriffVoteValidateExtra,
  type Validation,
  type VoteValidateExtra,
  type WitchValidateExtra,
} from './validators';

const MAX_VALIDATION_RETRIES = 2;
const TOKEN_CEILING = 12000;

export interface ValidationFailure {
  playerId: number;
  phase: GameState['phase'];
  attempt: number;
  reason: string;
  rawOutput?: string;
}

export type StreamEvent =
  | { type: 'start'; playerId: number; phase: Phase }
  | { type: 'reasoning'; playerId: number; delta: string }
  | { type: 'content'; playerId: number; delta: string }
  | { type: 'end'; playerId: number; success: boolean };

export interface AgentContext {
  state: GameState;
  self: Player;
  llm: LLMConfig | null;
  onValidationFail?: (fail: ValidationFailure) => void;
  onStream?: (ev: StreamEvent) => void;
}

// ============================================================
// 1. 场上公开状态（严格遵守暗牌/明牌规则，绝不泄露未公开身份或死因）
// ============================================================
function renderTableStatus(state: GameState, self: Player): string {
  const total = state.players.length;
  const leftId = ((self.id - 2 + total) % total) + 1;
  const rightId = (self.id % total) + 1;

  const alive = state.players
    .filter((p) => p.alive)
    .map((p) => {
      const tags: string[] = [];
      if (p.id === state.sheriffId) tags.push('警长');
      if (p.idiotRevealed) tags.push('白痴已翻牌·无投票权');
      return tags.length > 0 ? `${p.id} 号（${tags.join('，')}）` : `${p.id} 号`;
    });

  const dead = state.players
    .filter((p) => !p.alive)
    .map((p) =>
      state.options.revealRoleOnDeath
        ? `${p.id} 号（${ROLE_LABEL[p.role]}）`
        : `${p.id} 号`,
    );

  const lines = [
    `你的位置：${self.id} 号（左边相邻 ${leftId} 号，右边相邻 ${rightId} 号）`,
    `目前在场：${alive.join('、') || '无'}`,
    `已经出局：${dead.join('、') || '暂无'}`,
  ];
  return lines.join('\n');
}

// ============================================================
// 2. 专属角色结构化记忆（让狼人真正互通消息、神职不再失忆）
// ============================================================
function renderRoleRecords(ctx: AgentContext): string {
  const { state, self } = ctx;
  const records = state.records;
  const lines: string[] = [];

  if (self.role === 'wolf') {
    if (records.wolfChat.length > 0) {
      lines.push('【狼人夜晚内部商议记录】');
      for (const entry of records.wolfChat) {
        const nightNum = entry.day + 1;
        const who = entry.wolfId === self.id ? `${entry.wolfId} 号（你）` : `${entry.wolfId} 号（队友）`;
        lines.push(`- 第 ${nightNum} 夜 · ${who}：${entry.text}`);
      }
    } else {
      lines.push('【狼人夜晚内部商议记录】暂无。');
    }
  }

  if (self.role === 'seer') {
    if (records.seerChecks.length > 0) {
      lines.push('【你的查验记录】');
      for (const c of records.seerChecks) {
        lines.push(`- 第 ${c.day + 1} 夜：查验 ${c.targetId} 号 → ${c.isWolf ? '狼人' : '好人'}`);
      }
    } else {
      lines.push('【你的查验记录】尚未查验任何人。');
    }
  }

  if (self.role === 'witch') {
    lines.push(
      `【你的药剂状态】解药：${self.witchHealUsed ? '已用完' : '可用'}；毒药：${
        self.witchPoisonUsed ? '已用完' : '可用'
      }`,
    );
    if (records.witchActions.length > 0) {
      lines.push('【你的历史用药记录】');
      for (const a of records.witchActions) {
        const desc =
          a.action === 'heal'
            ? `用解药救了 ${a.targetId} 号`
            : a.action === 'poison'
              ? `用毒药毒了 ${a.targetId} 号`
              : '未用药';
        lines.push(`- 第 ${a.day + 1} 夜：${desc}`);
      }
    }
  }

  if (self.role === 'guard') {
    lines.push(
      `【你的守护记录】上一晚守护：${
        self.lastGuardedTargetId != null ? `${self.lastGuardedTargetId} 号（今晚不可连续守护）` : '无'
      }`,
    );
    if (records.guardActions.length > 0) {
      for (const g of records.guardActions) {
        lines.push(`- 第 ${g.day + 1} 夜：${g.targetId != null ? `守护 ${g.targetId} 号` : '空守'}`);
      }
    }
  }

  if (self.role === 'demon_hunter') {
    if (records.demonHunterActions.length > 0) {
      lines.push('【你的狩猎记录】');
      for (const d of records.demonHunterActions) {
        lines.push(
          `- 第 ${d.day + 1} 夜：${d.targetId != null ? `狩猎 ${d.targetId} 号` : '放弃狩猎'}`,
        );
      }
    }
  }

  // 附带最近 10 条自己之前的思考笔记，保持思路连贯又不撑爆上下文
  const myThoughts = state.privateLog
    .filter((t) => t.playerId === self.id && !t.action?.startsWith('⚠️'))
    .slice(-10);

  if (myThoughts.length > 0) {
    lines.push('【你此前的想法片段】');
    for (const t of myThoughts) {
      const dayLabel = t.day === 0 ? '开局/第1夜' : `第${t.day}天`;
      const act = t.action ? `（${t.action}）` : '';
      const brief = t.thinking.length > 160 ? `${t.thinking.slice(0, 160)}…` : t.thinking;
      lines.push(`- [${dayLabel}]${act} ${brief}`);
    }
  }

  return lines.length > 0 ? lines.join('\n') : '暂无记录。';
}

// ============================================================
// 3. 公开时间线（按天组织，保留关键事实，超长时只折叠更早闲聊）
// ============================================================
const MAX_PUBLIC_EVENTS = 70;

function renderPublicLog(state: GameState): string {
  const relevant = state.publicLog.filter((e) => e.kind !== 'phase_change');
  if (relevant.length === 0) return '场上目前还没有公开记录。';

  let list = relevant;
  let omitted = 0;
  if (relevant.length > MAX_PUBLIC_EVENTS) {
    const keepKey = relevant.slice(0, -MAX_PUBLIC_EVENTS).filter(
      (e) =>
        e.kind === 'announce_death' ||
        e.kind === 'no_death' ||
        e.kind === 'vote_result' ||
        e.kind === 'hunter_shot',
    );
    const tail = relevant.slice(-MAX_PUBLIC_EVENTS);
    omitted = relevant.length - MAX_PUBLIC_EVENTS - keepKey.length;
    list = [...keepKey, ...tail];
  }

  const lines: string[] = [];
  if (omitted > 0) {
    lines.push(`（更早的 ${omitted} 条普通发言已略去，重要死讯与投票结果已保留）`);
  }

  let currentDay = -1;
  for (const e of list) {
    if (e.day !== currentDay) {
      currentDay = e.day;
      lines.push(currentDay === 0 ? '\n### 初临圆桌' : `\n### 第 ${currentDay} 天`);
    }
    if (e.kind === 'speech' && e.speakerId !== undefined) {
      lines.push(`- ${e.speakerId} 号：${e.text}`);
    } else if (e.kind === 'last_words' && e.speakerId !== undefined) {
      lines.push(`- ${e.speakerId} 号（遗言）：${e.text}`);
    } else {
      lines.push(`- ${e.text}`);
    }
  }

  return lines.join('\n').trim();
}

function buildUserPrompt(ctx: AgentContext, scenario: string, schemaHint: string): string {
  const phaseHint = buildPhaseHint(ctx.state.phase);
  const dayTitle = ctx.state.day === 0 ? '开局 / 第 1 夜' : `第 ${ctx.state.day} 天`;

  return `${phaseHint ? `${phaseHint}\n\n` : ''}## 当前桌面情况（${dayTitle}）
${renderTableStatus(ctx.state, ctx.self)}

## 仅你可见的私密记录
${renderRoleRecords(ctx)}

## 公开记录（所有人都听到的）
${renderPublicLog(ctx.state)}

---

## 现在轮到你
${scenario}

${schemaHint}`;
}

// ============================================================
// 极轻量文本清理（绝不篡改神职或玩家的正常发言内容！）
// ============================================================
function stripFieldPrefix(text: string): string {
  return text
    .trim()
    .replace(/^(?:speech|words|thinking|proposal|公开发言|发言|遗言)\s*[:：]\s*/i, '')
    .trim();
}

function cleanAgentOutput(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json;
  const obj = json as Record<string, unknown>;

  if (typeof obj.thinking === 'string') {
    obj.thinking = stripFieldPrefix(obj.thinking);
  }
  if (typeof obj.speech === 'string') {
    obj.speech = stripFieldPrefix(obj.speech);
  }
  if (typeof obj.words === 'string') {
    obj.words = stripFieldPrefix(obj.words);
  }
  if (typeof obj.proposal === 'string') {
    obj.proposal = stripFieldPrefix(obj.proposal);
  }
  return obj;
}

// ============================================================
// 单次 LLM 调用（指数退避网络重连 + 流式透传）
// ============================================================
async function callLLMOnce(
  ctx: AgentContext,
  userPrompt: string,
  maxTokens = TOKEN_CEILING,
): Promise<{ json: unknown; raw: string }> {
  if (!ctx.llm) throw new Error('Mock 模式不应调用 LLM');
  const sys = buildSystemPrompt(ctx.self, ctx.state);

  const MAX_NET_RETRIES = 3;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= MAX_NET_RETRIES; attempt++) {
    ctx.onStream?.({ type: 'start', playerId: ctx.self.id, phase: ctx.state.phase });
    let success = false;
    try {
      const { content, reasoning } = await chatStream(
        ctx.llm,
        [
          { role: 'system', content: sys },
          { role: 'user', content: userPrompt },
        ],
        { jsonMode: true, temperature: 0.85, maxTokens },
        (chunk) => {
          if (chunk.reasoningDelta) {
            ctx.onStream?.({
              type: 'reasoning',
              playerId: ctx.self.id,
              delta: chunk.reasoningDelta,
            });
          }
          if (chunk.contentDelta) {
            ctx.onStream?.({
              type: 'content',
              playerId: ctx.self.id,
              delta: chunk.contentDelta,
            });
          }
        },
      );

      const raw = content || reasoning;
      if (!raw) throw new Error('模型返回为空');

      const parsed = cleanAgentOutput(parseJsonLoose<unknown>(raw)) as Record<string, unknown>;
      // 若模型输出了原生推理链，优先保留其真实 thinking（若 JSON 内也有简短 thinking 则合并展示）
      if (reasoning && parsed && typeof parsed === 'object') {
        const jsonThinking = typeof parsed.thinking === 'string' ? parsed.thinking.trim() : '';
        parsed.thinking = jsonThinking && jsonThinking !== reasoning.trim()
          ? `${reasoning.trim()}\n\n${jsonThinking}`
          : reasoning.trim();
      }
      success = true;
      return { json: parsed, raw };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isFormatError =
        msg.includes('JSON') || msg.includes('模型返回为空') || msg.includes('未找到 JSON');
      if (isFormatError) throw err;

      if (attempt < MAX_NET_RETRIES) {
        const delayMs = 1200 * attempt;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    } finally {
      ctx.onStream?.({ type: 'end', playerId: ctx.self.id, success });
    }
  }

  const reason = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`${ctx.self.id} 号模型请求失败（已重试 ${MAX_NET_RETRIES} 次）：${reason}`);
}

async function askValidated<T>(
  ctx: AgentContext,
  scenario: string,
  schemaHint: string,
  validate: (raw: unknown) => Validation<T>,
  mockResult: T,
): Promise<T> {
  if (!ctx.llm) {
    // Mock 模式下给极短的自然停顿，避免同步刷屏过快
    await new Promise((r) => setTimeout(r, 120));
    return mockResult;
  }

  const basePrompt = buildUserPrompt(ctx, scenario, schemaHint);
  let lastError = '';
  let lastRaw: string | undefined;

  for (let attempt = 0; attempt <= MAX_VALIDATION_RETRIES; attempt++) {
    const prompt =
      attempt === 0
        ? basePrompt
        : `${basePrompt}\n\n---\n上一次输出不符合格式或规则要求：${lastError}\n请修正后重新输出一个合法的 JSON 对象。`;

    try {
      const { json, raw } = await callLLMOnce(ctx, prompt);
      lastRaw = raw;
      const result = validate(json);
      if (result.ok && result.value !== undefined) {
        return result.value;
      }
      lastError = result.error ?? '输出校验未通过';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('模型请求失败')) throw e;
      lastError = msg;
    }

    ctx.onValidationFail?.({
      playerId: ctx.self.id,
      phase: ctx.state.phase,
      attempt: attempt + 1,
      reason: lastError,
      rawOutput: lastRaw?.slice(0, 400),
    });
  }

  throw new Error(`${ctx.self.id} 号连续 ${MAX_VALIDATION_RETRIES + 1} 次输出无效：${lastError}`);
}

// ============================================================
// 高层阶段询问 API
// ============================================================
export async function askIntroSpeech(
  ctx: AgentContext,
): Promise<{ thinking: string; speech: string }> {
  return askValidated(
    ctx,
    '大家刚围坐到圆桌旁，夜晚还没开始，还没有任何线索。请随意向大家打个招呼，或者聊聊你刚坐下来的感觉——自然简短就好。',
    SCHEMA.introSpeech,
    validateSpeech,
    mockResponse(ctx, 'introSpeech'),
  );
}

export async function askWolfDiscuss(
  ctx: AgentContext,
): Promise<{ thinking: string; proposal: string }> {
  return askValidated(
    ctx,
    '现在是夜晚，你可以和狼人同伴低声商议今晚要袭击哪位玩家。请说出你的想法或建议。',
    SCHEMA.wolfDiscuss,
    validateWolfDiscuss,
    mockResponse(ctx, 'wolfDiscuss'),
  );
}

export async function askWolfDecide(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number }> {
  return askValidated(
    ctx,
    '狼人商议结束，请结合刚才所有同伴的提议，最终确定今晚要袭击的存活玩家座位号（不能选自己或狼队友）。',
    SCHEMA.wolfDecide,
    (raw) => validateWolfDecide(raw, ctx),
    mockResponse(ctx, 'wolfDecide'),
  );
}

export async function askSeerCheck(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number }> {
  return askValidated(
    ctx,
    '现在轮到你查验身份。请选择一名存活玩家（不能选自己）查看他是否是狼人。',
    SCHEMA.seer,
    (raw) => validateSeer(raw, ctx),
    mockResponse(ctx, 'seer'),
  );
}

export async function askGuardProtect(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  const extra: GuardValidateExtra = {
    lastGuardedTargetId: ctx.self.lastGuardedTargetId,
  };
  const lastHint =
    ctx.self.lastGuardedTargetId != null
      ? `你上一晚守护的是 ${ctx.self.lastGuardedTargetId} 号，今晚不能连续守护他。`
      : '你上一晚没有守护任何人。';
  return askValidated(
    ctx,
    `现在轮到你守护。${lastHint}请选择今晚要守护的存活玩家座位号（可以守自己），或填 null 表示今晚不守。`,
    SCHEMA.guard,
    (raw) => validateGuard(raw, ctx, extra),
    mockResponse(ctx, 'guard'),
  );
}

export async function askWitchAct(
  ctx: AgentContext,
  killedTonightId: number | undefined,
): Promise<{ thinking: string; heal: boolean; poisonTarget: number | null }> {
  const healAvail = !ctx.self.witchHealUsed;
  const poisonAvail = !ctx.self.witchPoisonUsed;
  const isFirstNight = ctx.state.day === 0;

  let nightInfo: string;
  if (!healAvail) {
    nightInfo = '你的解药已经用完，因此无法得知今晚是谁遇袭。';
  } else if (killedTonightId !== undefined) {
    const selfNote =
      killedTonightId === ctx.self.id
        ? isFirstNight
          ? '（这是第一晚，你可以选择用解药救自己）'
          : '（已过第一晚，你不能用解药自救）'
        : '';
    nightInfo = `今晚被狼人袭击的是 ${killedTonightId} 号${selfNote}。`;
  } else {
    nightInfo = '今晚没有人被狼人袭击。';
  }

  const extra: WitchValidateExtra = {
    killedTonightId: healAvail ? killedTonightId : undefined,
    healUsed: !healAvail,
    poisonUsed: !poisonAvail,
    isFirstNight,
  };

  return askValidated(
    ctx,
    `${nightInfo}\n你目前${healAvail ? '有解药' : '无解药'}、${
      poisonAvail ? '有毒药' : '无毒药'
    }。请决定是否使用解药或毒药（同一晚不能同时使用两瓶，也可以都不用）。`,
    SCHEMA.witch,
    (raw) => validateWitch(raw, ctx, extra),
    mockResponse(ctx, 'witch'),
  );
}

export async function askDemonHunter(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '现在轮到你行动。你可以选择狩猎一名存活玩家（不能选自己），也可以填 null 放弃今晚的狩猎。',
    SCHEMA.demonHunter,
    (raw) => validateDemonHunter(raw, ctx),
    mockResponse(ctx, 'demonHunter'),
  );
}

export async function askSpeech(
  ctx: AgentContext,
  pkRound = false,
): Promise<{ thinking: string; speech: string }> {
  const scenario = pkRound
    ? '你进入了平票再次申辩环节。请结合前面的讨论再向大家说几句，为自己澄清或表达判断。'
    : '现在轮到你在白天公开发言。请结合你目前听到的和想到的，自然地和大家聊聊你的看法。';
  return askValidated(ctx, scenario, SCHEMA.speech, validateSpeech, mockResponse(ctx, 'speech'));
}

export async function askVote(
  ctx: AgentContext,
  pkCandidates?: number[],
): Promise<{ thinking: string; target: number | null; vote_speech?: string }> {
  const scenario = pkCandidates
    ? `现在是平票后的再次暗投，你只能在以下平票人选中投给一人：${pkCandidates.join('、')} 号，或者填 null 弃票。`
    : '现在所有人同时暗投。请选出一名你认为最应该被放逐的存活玩家座位号（不能投自己），或者填 null 弃票。';
  const extra: VoteValidateExtra = pkCandidates ? { mustBeInList: pkCandidates } : {};
  return askValidated(
    ctx,
    scenario,
    SCHEMA.vote,
    (raw) => validateVote(raw, ctx, extra),
    mockResponse(ctx, 'vote', pkCandidates),
  );
}

export async function askLastWords(
  ctx: AgentContext,
): Promise<{ thinking: string; words: string }> {
  return askValidated(
    ctx,
    '你即将离开牌桌，现在可以向留下来的人说最后一段话。',
    SCHEMA.lastWords,
    validateLastWords,
    mockResponse(ctx, 'lastWords'),
  );
}

export async function askHunterShoot(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '你是猎人，现在可以开枪带走一名存活玩家（填其座位号），也可以选择不开枪（填 null）。',
    SCHEMA.hunterShoot,
    (raw) => validateHunterShoot(raw, ctx),
    mockResponse(ctx, 'hunterShoot'),
  );
}

export async function askSheriffDecide(
  ctx: AgentContext,
): Promise<{ thinking: string; wantToRun: boolean }> {
  return askValidated(
    ctx,
    '现在开始第 1 天的警长竞选（此时尚未公布昨夜情况）。请决定你是否参选警长。',
    SCHEMA.sheriffDecide,
    validateSheriffDecide,
    mockResponse(ctx, 'sheriffDecide'),
  );
}

export async function askSheriffSpeech(
  ctx: AgentContext,
): Promise<{ thinking: string; speech: string }> {
  return askValidated(
    ctx,
    '你选择了参选警长。请向大家发表你的竞选发言。',
    SCHEMA.sheriffSpeech,
    validateSpeech,
    mockResponse(ctx, 'sheriffSpeech'),
  );
}

export async function askSheriffVote(
  ctx: AgentContext,
  candidates: number[],
): Promise<{ thinking: string; target: number | null }> {
  const extra: SheriffVoteValidateExtra = { candidates };
  return askValidated(
    ctx,
    `警长竞选发言已结束，请从以下候选人中投出你的一票：${candidates.join('、')} 号（也可填 null 弃票）。`,
    SCHEMA.sheriffVote,
    (raw) => validateSheriffVote(raw, ctx, extra),
    mockResponse(ctx, 'sheriffVote', candidates),
  );
}

export async function askSheriffAssign(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '你作为警长已出局。请决定将警徽移交给哪位存活玩家（填其座位号），或选择撕毁警徽（填 null）。',
    SCHEMA.sheriffAssign,
    (raw) => validateSheriffAssign(raw, ctx),
    mockResponse(ctx, 'sheriffAssign'),
  );
}

export async function askSheriffChooseOrder(
  ctx: AgentContext,
): Promise<{ thinking: string; order: 'clockwise' | 'counter' }> {
  return askValidated(
    ctx,
    '你是警长，请决定今天白天的发言方向："clockwise"（顺时针）或 "counter"（逆时针），你将作为最后一位发言。',
    SCHEMA.sheriffOrder,
    validateSheriffOrder,
    mockResponse(ctx, 'sheriffOrder'),
  );
}

// ============================================================
// 自然口吻的 Mock 响应（便于无 Key 时直接预览完整对局体验）
// ============================================================
type MockKind =
  | 'introSpeech'
  | 'wolfDiscuss'
  | 'wolfDecide'
  | 'seer'
  | 'guard'
  | 'witch'
  | 'demonHunter'
  | 'speech'
  | 'vote'
  | 'lastWords'
  | 'hunterShoot'
  | 'sheriffDecide'
  | 'sheriffSpeech'
  | 'sheriffVote'
  | 'sheriffAssign'
  | 'sheriffOrder';

function pickMockTarget(
  ctx: AgentContext,
  opts: { forbidWolfTeammate?: boolean; mustBeInList?: number[] } = {},
): number | null {
  const candidates = ctx.state.players.filter((p) => {
    if (!p.alive) return false;
    if (p.id === ctx.self.id) return false;
    if (opts.forbidWolfTeammate && ctx.self.role === 'wolf' && p.role === 'wolf') return false;
    if (opts.mustBeInList && !opts.mustBeInList.includes(p.id)) return false;
    return true;
  });
  if (candidates.length === 0) return null;
  return candidates[Math.floor(Math.random() * candidates.length)].id;
}

const INTRO_LINES = [
  '大家好，刚坐下来还有点没进入状态，先听听各位怎么说吧。',
  '嗨，初次见面。说实话我还没太摸清大家说话的习惯，慢慢熟悉一下。',
  '各位好，我拿到牌的时候心里还有点紧张，希望第一晚能平平安安的。',
  '打个招呼，看着桌上一圈陌生人还挺奇妙的，先互相认识一下吧。',
  '你好呀，我平时玩这种推理游戏不算熟练，待会儿要是想慢了别介意。',
  '大家好，先记一下各位的座位号，等天亮了再一起慢慢聊。',
  '刚刚坐定，脑子里还空空的，大家随意聊，我先多听多记。',
  '初次见面，感觉每个人看起来都挺沉着的，真好奇等会儿会发生什么。',
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mockResponse(ctx: AgentContext, kind: MockKind, list?: number[]): any {
  const pick = pickMockTarget(ctx, { forbidWolfTeammate: true, mustBeInList: list });
  const anyAlive = pickMockTarget(ctx, { mustBeInList: list });
  const fallbackTarget = pick ?? anyAlive ?? 1;

  switch (kind) {
    case 'introSpeech': {
      const line = INTRO_LINES[(ctx.self.id - 1) % INTRO_LINES.length];
      return {
        thinking: `刚拿到 ${ROLE_LABEL[ctx.self.role]} 牌，周围几个人都还不认识，先自然打个招呼观察一下氛围。`,
        speech: line,
      };
    }
    case 'wolfDiscuss':
      return {
        thinking: `现在信息不多，先跟队友商量一下，感觉 ${fallbackTarget} 号可以先留意。`,
        proposal: `我倾向今晚看看 ${fallbackTarget} 号，你觉得呢？`,
      };
    case 'wolfDecide':
      return {
        thinking: `综合刚才的讨论，今晚就选 ${fallbackTarget} 号吧。`,
        target: fallbackTarget,
      };
    case 'seer':
      return {
        thinking: `对 ${fallbackTarget} 号有点好奇，今晚先查验一下他的身份。`,
        target: fallbackTarget,
      };
    case 'guard': {
      const gTarget =
        ctx.self.lastGuardedTargetId === fallbackTarget ? null : fallbackTarget;
      return {
        thinking:
          gTarget !== null
            ? `直觉觉得 ${gTarget} 号今晚可能会被盯上，先护一下。`
            : '上一晚刚守过同一位，今晚先空守观察一下。',
        target: gTarget,
      };
    }
    case 'witch': {
      const killed = ctx.state.night.wolfKillTargetId;
      const canHeal = !ctx.self.witchHealUsed && killed !== undefined && (killed !== ctx.self.id || ctx.state.day === 0);
      if (canHeal && ctx.state.day === 0) {
        return {
          thinking: `第一晚就有人遇袭（${killed} 号），我手上有解药，先救下来看看情况吧。`,
          heal: true,
          poisonTarget: null,
        };
      }
      return {
        thinking: '局势还不算明朗，药先留着比较稳妥。',
        heal: false,
        poisonTarget: null,
      };
    }
    case 'demonHunter':
      return {
        thinking: '把握还不够大，今晚先放弃狩猎，免得误伤。',
        target: null,
      };
    case 'speech':
      return {
        thinking: `听了一圈下来信息还比较零散，对 ${fallbackTarget} 号的态度稍微有点拿不准。`,
        speech: `我把前面几位的发言顺了一遍，暂时还没完全理清，不过 ${fallbackTarget} 号刚才的说法让我有点在意，想再听听大家的看法。`,
      };
    case 'vote':
      return {
        thinking: `结合刚才大家的发言，这一轮我倾向投给 ${fallbackTarget} 号。`,
        target: pick ?? anyAlive,
        vote_speech: anyAlive !== null ? `目前觉得 ${pick ?? anyAlive} 号疑点稍多一点。` : '暂时弃票。',
      };
    case 'lastWords':
      return {
        thinking: '要离开桌边了，把我之前的怀疑如实留给剩下的人参考吧。',
        words: `没想到这么快就出局了。我走之前最拿不准的还是 ${fallbackTarget} 号，大家后面可以多留意一下他的发言。`,
      };
    case 'hunterShoot':
      return {
        thinking: `作为猎人，临走前还是觉得 ${fallbackTarget} 号最可疑。`,
        target: anyAlive,
      };
    case 'sheriffDecide': {
      // 约 35% 玩家参选，避免全员上警或无人上警
      const wantToRun = ctx.self.id % 3 === 1;
      return {
        thinking: wantToRun
          ? '试着竞选一下警长，看看能不能帮大家理一理节奏。'
          : '刚开局我还不太摸得清局势，先在台下听听大家怎么说吧。',
        wantToRun,
      };
    }
    case 'sheriffSpeech':
      return {
        thinking: '自然表达一下想法，争取大家的信任。',
        speech: '我参选是想多记一下大家的发言顺序，方便一起把线索理顺，如果大家愿意信任我可以把票投给我。',
      };
    case 'sheriffVote':
      return {
        thinking: `刚才几位候选人里，觉得 ${fallbackTarget} 号听起来比较坦诚。`,
        target: anyAlive,
      };
    case 'sheriffAssign':
      return {
        thinking: `警徽交给看起来相对稳重的 ${fallbackTarget} 号吧。`,
        target: anyAlive,
      };
    case 'sheriffOrder':
      return {
        thinking: '按顺时针顺序依次听大家说说吧。',
        order: 'clockwise',
      };
  }
}
