// AI 输出校验层（干净、严格、无 search_query 劫持黑魔法）

import type { AgentContext } from './agent';

export interface Validation<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

function expectObject(raw: unknown): Record<string, unknown> | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return '需要返回一个 JSON 对象，字段放在花括号里。';
  }
  return raw as Record<string, unknown>;
}

function expectString(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'string') {
    return `字段 "${field}" 必须是字符串，你给的是 ${typeof obj[field]}`;
  }
  return null;
}

function expectNumber(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'number' || !Number.isFinite(obj[field])) {
    return `字段 "${field}" 必须是数字，你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

function expectNumberOrNull(obj: Record<string, unknown>, field: string): string | null {
  if (obj[field] === null) return null;
  if (typeof obj[field] !== 'number' || !Number.isFinite(obj[field])) {
    return `字段 "${field}" 必须是数字或 null，你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

function expectBoolean(obj: Record<string, unknown>, field: string): string | null {
  if (typeof obj[field] !== 'boolean') {
    return `字段 "${field}" 必须是 true 或 false，你给的是 ${JSON.stringify(obj[field])}`;
  }
  return null;
}

interface TargetOpts {
  allowSelf?: boolean;
  allowDead?: boolean;
  forbidWolfTeammate?: boolean;
  mustBeInList?: number[];
}

function checkTarget(targetId: number, ctx: AgentContext, opts: TargetOpts = {}): string | null {
  const t = ctx.state.players.find((p) => p.id === targetId);
  if (!t) {
    return `${targetId} 号座位不存在（有效座位：${ctx.state.players.map((p) => p.id).join('、')}）`;
  }
  if (!opts.allowDead && !t.alive) return `${targetId} 号已经出局，不能选择`;
  if (!opts.allowSelf && t.id === ctx.self.id) return `不能选择自己（${ctx.self.id} 号）`;
  if (opts.forbidWolfTeammate && t.role === 'wolf') {
    return `${targetId} 号是你的狼人同伴，不能袭击狼人`;
  }
  if (opts.mustBeInList && !opts.mustBeInList.includes(targetId)) {
    return `${targetId} 号不在可选名单中，可选：${opts.mustBeInList.join('、')} 号`;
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
  const proposal = (obj.proposal as string).trim();
  if (!proposal) return { ok: false, error: 'proposal 不能为空' };
  return { ok: true, value: { thinking: obj.thinking as string, proposal } };
}

export type WolfDecideOut = { thinking: string; target: number };
export function validateWolfDecide(raw: unknown, ctx: AgentContext): Validation<WolfDecideOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumber(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number;
  const err = checkTarget(target, ctx, { allowSelf: false, forbidWolfTeammate: true });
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
      return {
        ok: false,
        error: `不能连续两晚守护同一名玩家（${target} 号），请改选他人或填 null 空守`,
      };
    }
  }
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

  if (heal && poisonTarget !== null) {
    return { ok: false, error: '同一晚不能既用解药又用毒药，只能二选一或都不用' };
  }
  if (heal) {
    if (extra.healUsed) {
      return { ok: false, error: '你的解药已经用完，请将 heal 设为 false' };
    }
    if (extra.killedTonightId === undefined) {
      return { ok: false, error: '今晚无人遇袭，不能使用解药，请将 heal 设为 false' };
    }
    if (extra.killedTonightId === ctx.self.id && !extra.isFirstNight) {
      return { ok: false, error: '第二晚及之后不能用解药自救，请将 heal 设为 false' };
    }
  }
  if (poisonTarget !== null) {
    if (extra.poisonUsed) {
      return { ok: false, error: '你的毒药已经用完，请将 poisonTarget 设为 null' };
    }
    const err = checkTarget(poisonTarget, ctx, { allowSelf: false });
    if (err) return { ok: false, error: err };
  }
  return { ok: true, value: { thinking: obj.thinking as string, heal, poisonTarget } };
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

export type SpeechOut = { thinking: string; speech: string };
export function validateSpeech(raw: unknown): Validation<SpeechOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'speech')]) {
    if (err) return { ok: false, error: err };
  }
  const speech = (obj.speech as string).trim();
  if (!speech) return { ok: false, error: 'speech 不能为空字符串' };
  return { ok: true, value: { thinking: obj.thinking as string, speech } };
}

export type VoteOut = { thinking: string; target: number | null; vote_speech?: string };
export interface VoteValidateExtra {
  mustBeInList?: number[];
}
export function validateVote(
  raw: unknown,
  ctx: AgentContext,
  extra: VoteValidateExtra = {},
): Validation<VoteOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, {
      allowSelf: false,
      mustBeInList: extra.mustBeInList,
    });
    if (err) return { ok: false, error: err };
  }
  const vote_speech =
    typeof obj.vote_speech === 'string' && obj.vote_speech.trim().length > 0
      ? obj.vote_speech.trim()
      : undefined;
  return { ok: true, value: { thinking: obj.thinking as string, target, vote_speech } };
}

export type LastWordsOut = { thinking: string; words: string };
export function validateLastWords(raw: unknown): Validation<LastWordsOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectString(obj, 'words')]) {
    if (err) return { ok: false, error: err };
  }
  const words = (obj.words as string).trim();
  if (!words) return { ok: false, error: 'words 不能为空字符串' };
  return { ok: true, value: { thinking: obj.thinking as string, words } };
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

export type SheriffDecideOut = { thinking: string; wantToRun: boolean };
export function validateSheriffDecide(raw: unknown): Validation<SheriffDecideOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  const errThinking = expectString(obj, 'thinking');
  if (errThinking) return { ok: false, error: errThinking };
  // 容错：接受 run 或 wantToRun
  const flag = typeof obj.run === 'boolean' ? obj.run : obj.wantToRun;
  if (typeof flag !== 'boolean') {
    return { ok: false, error: `字段 "run" 必须是 true 或 false` };
  }
  return { ok: true, value: { thinking: obj.thinking as string, wantToRun: flag } };
}

export type SheriffVoteOut = { thinking: string; target: number | null };
export interface SheriffVoteValidateExtra {
  candidates: number[];
}
export function validateSheriffVote(
  raw: unknown,
  ctx: AgentContext,
  extra: SheriffVoteValidateExtra,
): Validation<SheriffVoteOut> {
  const obj = expectObject(raw);
  if (typeof obj === 'string') return { ok: false, error: obj };
  for (const err of [expectString(obj, 'thinking'), expectNumberOrNull(obj, 'target')]) {
    if (err) return { ok: false, error: err };
  }
  const target = obj.target as number | null;
  if (target !== null) {
    const err = checkTarget(target, ctx, {
      allowSelf: false,
      mustBeInList: extra.candidates,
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
    return { ok: false, error: 'order 必须是 "clockwise" 或 "counter"' };
  }
  return { ok: true, value: { thinking: obj.thinking as string, order } };
}
