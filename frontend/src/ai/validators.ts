// AI 输出的校验层。
//
// AI 返回的 JSON 不能直接信。可能:
//   - 字段缺失/类型错(thinking 不是字符串、target 不是数字)
//   - 选了不存在的座位
//   - 选了已死的人
//   - 狼刀了队友
//   - 预言家查了自己
//   - 女巫同晚既救又毒
//   - PK 投票投了非 PK 候选人
//
// 每个 ask 配一个 validator。失败会带着具体原因再问 AI 一次(askValidated 里实现)。

import type { AgentContext } from './agent';
import type { GameState } from '../game/types';

export interface Validation<T> {
  ok: boolean;
  value?: T;
  /** 出错时,给 AI 看的人话错误信息,会拼到下一次重试的 prompt 里 */
  error?: string;
}

function expectObject(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return '需要返回一个 JSON 对象,字段在花括号里。';
  }
  return raw as Record<string, unknown>;
}

function expectString(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'string') {
    return `字段 "${field}" 必须是字符串(用双引号包起来),你给的是 ${typeof obj[field]}`;
  }
  return null;
}

function expectNumber(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'number' || !Number.isFinite(obj[field])) {
    return `字段 "${field}" 必须是数字(直接写数字不要带引号),你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

function expectNumberOrNull(obj: Record<string, unknown>, field: string): string | null {
  if (obj[field] === null) return null;
  if (typeof obj[field] !== 'number' || !Number.isFinite(obj[field])) {
    return `字段 "${field}" 必须是数字或 null,你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

function expectBoolean(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'boolean') {
    return `字段 "${field}" 必须是 true 或 false,你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

// ============================================================
// 公共:目标座位合法性
// ============================================================
interface TargetOpts {
  allowSelf?: boolean;
  allowDead?: boolean;
  forbidWolfTeammate?: boolean; // 狼不能刀队友
  mustBeInList?: number[]; // 只能在某个列表里(例如 PK 候选人)
}

function checkTarget(
  targetId: number,
  ctx: AgentContext,
  opts: TargetOpts = {},
): string | null {
  const t = ctx.state.players.find((p) => p.id === targetId);
  if (!t) return `${targetId} 号座位不存在(全场座位号是 ${ctx.state.players.map((p) => p.id).join('、')})`;
  if (!opts.allowDead && !t.alive) return `${targetId} 号已经死亡,不能再选`;
  if (!opts.allowSelf && t.id === ctx.self.id) return `不能选自己(${ctx.self.id} 号)`;
  if (opts.forbidWolfTeammate && t.role === 'wolf') {
    return `${targetId} 号是你的狼队友,狼不能刀队友`;
  }
  if (opts.mustBeInList && !opts.mustBeInList.includes(targetId)) {
    return `${targetId} 号不在可选列表中,可选的是:${opts.mustBeInList.join('、')} 号`;
  }
  return null;
}

// ============================================================
// 各阶段 validator
// ============================================================

export type WolfDiscussOut = { thinking: string; proposal: string };
export function validateWolfDiscuss(raw: unknown): Validation<WolfDiscussOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'proposal')]) {
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, proposal: obj.proposal as string } };
}

export type WolfDecideOut = { thinking: string; target: number };
export function validateWolfDecide(raw: unknown, ctx: AgentContext): Validation<WolfDecideOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumber(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number;
  const err = checkTarget(target, ctx, { allowSelf: true, forbidWolfTeammate: true });
  if (err) return { ok: false, error: err };
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type SeerOut = { thinking: string; target: number };
export function validateSeer(raw: unknown, ctx: AgentContext): Validation<SeerOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumber(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number;
  const err = checkTarget(target, ctx, { allowSelf: false });
  if (err) return { ok: false, error: err };
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type WitchOut = { thinking: string; heal: boolean; poisonTarget: number | null };
export interface WitchValidateExtra {
  killedTonightId?: number;
  healUsed: boolean;
  poisonUsed: boolean;
  isFirstNight: boolean;
}
export function validateWitch(
  raw: unknown,
  ctx: AgentContext,
  extra: WitchValidateExtra,
): Validation<WitchOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [
    expectString(obj, 'thinking'),
    expectBoolean(obj, 'heal'),
    expectNumberOrNull(obj, 'poisonTarget'),
  ]) {
    if (err) return { ok: false, error: err };
  }
  const heal = obj.heal as boolean;
  const poisonTarget = obj.poisonTarget as number | null;

  // 同晚不能既救又毒
  if (heal && poisonTarget !== null) {
    return { ok: false, error: '同一晚不能既用解药又用毒药,只能二选一(或都不用)' };
  }

  // 解药使用条件
  if (heal) {
    if (extra.healUsed) {
      return { ok: false, error: '你的解药已经用完了,不能再救人(请改成 heal=false)' };
    }
    if (extra.killedTonightId === undefined) {
      return { ok: false, error: '今晚没有人被刀(平安夜),不能用解药(请改成 heal=false)' };
    }
    // 首夜自救允许,之后不能自救
    if (extra.killedTonightId === ctx.self.id && !extra.isFirstNight) {
      return { ok: false, error: '从第二晚起,如果你自己被刀,不能用解药自救(请改成 heal=false)' };
    }
  }

  // 毒药使用条件
  if (poisonTarget !== null) {
    if (extra.poisonUsed) {
      return { ok: false, error: '你的毒药已经用完了,不能再毒人(请改成 poisonTarget=null)' };
    }
    const err = checkTarget(poisonTarget, ctx, { allowSelf: false });
    if (err) return { ok: false, error: err };
  }

  return { ok: true, value: { thinking: obj.thinking as string, heal, poisonTarget } };
}

function searchPublicHistory(state: GameState, query: string): string {
  if (!query || query.trim() === '') return '未提供检索词。';
  const q = query.toLowerCase().trim();
  const results: string[] = [];
  
  for (const e of state.publicLog) {
    if (e.kind === 'phase_change') continue;
    let match = false;
    
    // 如果查询的是数字（如 "3" 或 "3号"）
    const numMatch = q.match(/(\d+)/);
    if (numMatch) {
      const targetNum = parseInt(numMatch[1], 10);
      if (
        e.speakerId === targetNum || 
        e.targetId === targetNum || 
        (e.meta?.deaths as number[])?.includes(targetNum)
      ) {
        match = true;
      }
    }
    
    // 全文本模糊匹配
    if (e.text.toLowerCase().includes(q)) {
      match = true;
    }
    
    if (match) {
      const tag = `[第${e.day}天]`;
      if (e.kind === 'speech' && e.speakerId !== undefined) {
        results.push(`${tag} ${e.speakerId} 号发言: “${e.text}”`);
      } else if (e.kind === 'last_words' && e.speakerId !== undefined) {
        results.push(`${tag} ${e.speakerId} 号遗言: “${e.text}”`);
      } else {
        results.push(`${tag} ${e.text}`);
      }
    }
  }
  
  return results.length === 0 
    ? `未找到与 “${query}” 相关的任何公开事件或发言细节记录。` 
    : results.join('\n');
}

export type SpeechOut = { thinking: string; speech: string };
export function validateSpeech(raw: unknown, ctx: AgentContext): Validation<SpeechOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'speech')]) {
    if (err) return { ok: false, error: err };
  }

  // 检查是否发起了心智历史检索
  if (typeof obj.search_query === 'string' && obj.search_query.trim().length > 0) {
    const historyText = searchPublicHistory(ctx.state, obj.search_query);
    return {
      ok: false,
      error: `【心智检索服务响应成功】您刚才在 "search_query" 中输入了 "${obj.search_query}"，为您检索到以下公开对线细节：\n${historyText}\n\n请以此为背景资料，重新组织您的 thinking 和 speech 发言并输出 JSON！`
    };
  }

  const speech = (obj.speech as string).trim();
  if (speech.length === 0) {
    return { ok: false, error: 'speech 字段不能为空字符串' };
  }
  return { ok: true, value: { thinking: obj.thinking as string, speech } };
}

export type VoteOut = { thinking: string; target: number | null; vote_speech?: string };
export interface VoteValidateExtra {
  mustBeInList?: number[]; // PK 阶段限定
}
export function validateVote(
  raw: unknown,
  ctx: AgentContext,
  extra: VoteValidateExtra = {},
): Validation<VoteOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [
    expectString(obj, 'thinking'),
    expectNumberOrNull(obj, 'target'),
    expectString(obj, 'vote_speech'),
  ]) {
    if (err) return { ok: false, error: err };
  }

  // 检查是否发起了心智历史检索
  if (typeof obj.search_query === 'string' && obj.search_query.trim().length > 0) {
    const historyText = searchPublicHistory(ctx.state, obj.search_query);
    return {
      ok: false,
      error: `【心智检索服务响应成功】您刚才在 "search_query" 中输入了 "${obj.search_query}"，为您检索到以下公开对线细节：\n${historyText}\n\n请以此为背景资料，重新组织并完成您的投票表态发言并输出 JSON！`
    };
  }

  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, {
      allowSelf: true,
      mustBeInList: extra.mustBeInList,
    });
    if (err) return { ok: false, error: err };
  }

  const vote_speech = (obj.vote_speech as string).trim();
  if (vote_speech.length === 0) {
    return { ok: false, error: 'vote_speech 字段不能为空字符串，请说出您决定投票或弃票的公开发言理由！' };
  }

  return { ok: true, value: { thinking: obj.thinking as string, target, vote_speech } };
}

export type ReplyDecideOut = { thinking: string; wantReply: boolean };
export function validateReplyDecide(raw: unknown): Validation<ReplyDecideOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectBoolean(obj, 'wantReply')]) {
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, wantReply: obj.wantReply as boolean } };
}

export type ReplyVoteOut = { thinking: string; approve: boolean };
export function validateReplyVote(raw: unknown): Validation<ReplyVoteOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectBoolean(obj, 'approve')]) {
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, approve: obj.approve as boolean } };
}

export type LastWordsOut = { thinking: string; words: string };
export function validateLastWords(raw: unknown): Validation<LastWordsOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'words')]) {
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, words: obj.words as string } };
}

export type HunterShootOut = { thinking: string; target: number | null };
export function validateHunterShoot(raw: unknown, ctx: AgentContext): Validation<HunterShootOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, { allowSelf: false });
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type GuardOut = { thinking: string; target: number | null };
export interface GuardValidateExtra {
  lastGuardedTargetId: number | null | undefined;
}
export function validateGuard(
  raw: unknown,
  ctx: AgentContext,
  extra: GuardValidateExtra,
): Validation<GuardOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, { allowSelf: true });
    if (err) return { ok: false, error: err };
    if (
      extra.lastGuardedTargetId !== undefined &&
      extra.lastGuardedTargetId !== null &&
      target === extra.lastGuardedTargetId
    ) {
      return { ok: false, error: `不能连续两晚守护同一个人(${target} 号),请选择其他人或空守(target = null)` };
    }
  }
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type DemonHunterOut = { thinking: string; target: number | null };
export function validateDemonHunter(raw: unknown, ctx: AgentContext): Validation<DemonHunterOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, { allowSelf: false });
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type SheriffDecideOut = { thinking: string; wantToRun: boolean };
export function validateSheriffDecide(raw: unknown): Validation<SheriffDecideOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectBoolean(obj, 'run')]) {
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, wantToRun: obj.run as boolean } };
}

export type SheriffSpeechOut = { thinking: string; speech: string };
export function validateSheriffSpeech(raw: unknown, ctx: AgentContext): Validation<SheriffSpeechOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'speech')]) {
    if (err) return { ok: false, error: err };
  }
  
  if (typeof obj.search_query === 'string' && obj.search_query.trim().length > 0) {
    const historyText = searchPublicHistory(ctx.state, obj.search_query);
    return {
      ok: false,
      error: `【心智检索服务响应成功】您刚才在 "search_query" 中输入了 "${obj.search_query}"，为您检索到以下公开对线细节：\n${historyText}\n\n请以此为背景资料，重新组织您的竞选拉票宣言并输出 JSON！`
    };
  }

  const speech = (obj.speech as string).trim();
  if (speech.length === 0) {
    return { ok: false, error: 'speech 字段不能为空字符串，请输出您的竞选拉票宣言发言！' };
  }
  return { ok: true, value: { thinking: obj.thinking as string, speech } };
}

export type SheriffVoteOut = { thinking: string; target: number | null };
export interface SheriffVoteValidateExtra {
  candidates: number[];
}
export function validateSheriffVote(
  raw: unknown,
  ctx: AgentContext,
  extra: SheriffVoteValidateExtra
): Validation<SheriffVoteOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }

  if (typeof obj.search_query === 'string' && obj.search_query.trim().length > 0) {
    const historyText = searchPublicHistory(ctx.state, obj.search_query);
    return {
      ok: false,
      error: `【心智检索服务响应成功】您刚才在 "search_query" 中输入了 "${obj.search_query}"，为您检索到以下公开对线细节：\n${historyText}\n\n请以此为背景资料，重新组织您的投票决定并输出 JSON！`
    };
  }

  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, {
      allowSelf: false,
      mustBeInList: extra.candidates
    });
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type SheriffAssignOut = { thinking: string; target: number | null };
export function validateSheriffAssign(raw: unknown, ctx: AgentContext): Validation<SheriffAssignOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, { allowSelf: false });
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, target } };
}

export type SheriffOrderOut = { thinking: string; order: 'clockwise' | 'counter' };
export function validateSheriffOrder(raw: unknown): Validation<SheriffOrderOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'order')]) {
    if (err) return { ok: false, error: err };
  }
  const order = obj.order as string;
  if (order !== 'clockwise' && order !== 'counter') {
    return { ok: false, error: `order 字段必须是 "clockwise" (顺时针) 或 "counter" (逆时针)` };
  }
  return { ok: true, value: { thinking: obj.thinking as string, order } };
}
