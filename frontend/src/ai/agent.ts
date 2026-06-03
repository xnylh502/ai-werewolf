// 单个 AI 玩家的 Agent。负责拼装 prompt、调 LLM、校验+重试。
//
// 关键变化:
//   - 每次 ask 都走 validated 路径:LLM 输出 → 解析 JSON → 跑 validator → 不合规则重试
//   - 重试时把"上一次为什么不对"塞进 user prompt,让 AI 改
//   - 校验失败/重试都会 push 进 ctx.validationLog,上帝视角可以看到 AI 翻车了几次
//   - mock 模式仍然走 mock 返回,不校验

import type { GameState, Phase, Player, PublicEvent } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import { chat, chatStream, parseJsonLoose, type LLMConfig } from './llm';
import { buildSystemPrompt, buildPhaseHint, SCHEMA } from './prompts';
import { renderSceneFromPOV } from './scene';
import { aliveIds } from '../game/rules';
import {
  validateWolfDiscuss,
  validateWolfDecide,
  validateSeer,
  validateWitch,
  validateSpeech,
  validateVote,
  validateLastWords,
  validateHunterShoot,
  validateGuard,
  validateReplyDecide,
  validateReplyVote,
  validateDemonHunter,
  validateSheriffDecide,
  validateSheriffSpeech,
  validateSheriffVote,
  validateSheriffAssign,
  validateSheriffOrder,
  type Validation,
  type WitchValidateExtra,
  type VoteValidateExtra,
  type GuardValidateExtra,
  type SheriffVoteValidateExtra,
} from './validators';

const MAX_RETRIES = 2;

// 不限制 AI 的思考和发言长度 —— 给一个极宽松的上限,基本等于"想多久想多久、吐多长吐多长"。
// (单回合再深的推理 + 再长的发言也远用不到 16000;这个值只是兜底防止极端无限生成。)
const TOKEN_CEILING = 16000;

export interface ValidationFailure {
  playerId: number;
  phase: GameState['phase'];
  attempt: number;
  reason: string;
  rawOutput?: string;
}

/** 流式回调里的事件类型 */
export type StreamEvent =
  | { type: 'start'; playerId: number; phase: Phase }
  | { type: 'reasoning'; playerId: number; delta: string }
  | { type: 'content'; playerId: number; delta: string }
  | { type: 'end'; playerId: number; success: boolean };

export interface AgentContext {
  state: GameState;
  self: Player;
  llm: LLMConfig | null; // null 时走 mock
  /** 可选:校验失败时回调,orchestrator 可以记录到 game state 里给 god view 看 */
  onValidationFail?: (fail: ValidationFailure) => void;
  /** 可选:流式输出每一帧都通过这个回调出来 — 用于"实时脱口"显示 */
  onStream?: (ev: StreamEvent) => void;
  /**
   * 可选:文字"感知层"快照(天气/礼物/邻居/投票形势)。
   * 由 App.tsx 在调 advanceOneStep 时拼装好传下来。
   * 让纯文字 LLM 也能"看见"游戏世界。
   */
  ambient?: import('./scene').AmbientSnapshot;
}

// ============================================================
// 公开历史(AI 视角看到的)
// ============================================================
// 公开日志只保留最近 RECENT_PUBLIC_LIMIT 条;更早的折叠成一行摘要。
// 这是"输入侧"的裁剪 —— 只裁 AI 读到的历史长度,不影响 AI 输出多长(那个不限制)。
// 目的是防止后期上下文撑爆模型窗口导致报错。给得很宽松(约覆盖 3~4 个完整白天)。
const RECENT_PUBLIC_LIMIT = 50;

function renderPublicLog(state: GameState): string {
  const lines: string[] = [];
  for (const e of state.publicLog) {
    if (e.kind === 'phase_change') continue;
    const tag = `[第${e.day}天]`;
    if (e.kind === 'speech' && e.speakerId !== undefined) {
      lines.push(`${tag} ${e.speakerId} 号发言:${e.text}`);
    } else if (e.kind === 'vote') {
      lines.push(`${tag} ${e.text}`);
    } else if (e.kind === 'vote_result') {
      lines.push(`${tag} 投票结果:${e.text}`);
    } else if (e.kind === 'announce_death' || e.kind === 'no_death') {
      lines.push(`${tag} ${e.text}`);
    } else if (e.kind === 'last_words' && e.speakerId !== undefined) {
      lines.push(`${tag} ${e.speakerId} 号遗言:${e.text}`);
    } else if (e.kind === 'hunter_shot') {
      lines.push(`${tag} ${e.text}`);
    }
  }
  if (lines.length === 0) return '(暂无公开发言)';
  if (lines.length <= RECENT_PUBLIC_LIMIT) return lines.join('\n');

  // 早期记录只折叠一行,把注意力(和 token)留给最近的发言
  const dropped = lines.length - RECENT_PUBLIC_LIMIT;
  const recent = lines.slice(-RECENT_PUBLIC_LIMIT);
  return `(……前面 ${dropped} 条更早的公开记录已省略,关键死讯/投票结果已在你脑内记忆里……)\n${recent.join('\n')}`;
}

function renderAliveStatus(state: GameState): string {
  const alive = state.players.filter((p) => p.alive).map((p) => `${p.id} 号`).join('、');
  const dead = state.players
    .filter((p) => !p.alive)
    .map((p) => `${p.id} 号(${ROLE_LABEL[p.role]})`)
    .join('、');
  return `存活:${alive || '无'}\n已死:${dead || '无'}`;
}

// 私密记忆只保留最近 RECENT_MEMORY_LIMIT 条思考。
// 对预言家/女巫/守卫这种"关键行动记录"(查验结果、用药、守护)单独保底全留,
// 因为这些信息丢了会让 AI 失忆乱跳。
const RECENT_MEMORY_LIMIT = 28;

function renderPrivateMemory(ctx: AgentContext): string {
  const myThoughts = ctx.state.privateLog.filter((t) => t.playerId === ctx.self.id);
  if (myThoughts.length === 0) return '(暂无私密记忆)';

  const fmt = (t: (typeof myThoughts)[number]) => {
    const phaseStr = t.phase.startsWith('night') ? '夜晚' : '白天';
    const actionStr = t.action ? ` 你的实际行动:【${t.action}】` : '';
    return `* [第${t.day}天 · ${phaseStr}]${actionStr}\n    脑内嘀咕: ${t.thinking}`;
  };

  if (myThoughts.length <= RECENT_MEMORY_LIMIT) {
    return myThoughts.map(fmt).join('\n');
  }

  // 关键行动记录(查验/守护/用药/开枪等)永远全留 —— 丢了会让神职失忆
  const isKeyAction = (t: (typeof myThoughts)[number]) =>
    !!t.action &&
    /查验|守护|守卫|解药|毒|救|开枪|刀杀|狩猎/.test(t.action);

  const keyThoughts = myThoughts.filter(isKeyAction);
  const recent = myThoughts.slice(-RECENT_MEMORY_LIMIT);
  // 合并 key + recent,去重并保持时间顺序
  const merged = myThoughts.filter((t) => keyThoughts.includes(t) || recent.includes(t));
  const dropped = myThoughts.length - merged.length;

  const head = dropped > 0 ? `(……省略 ${dropped} 条较早的闲杂思考,关键行动记录已保留……)\n` : '';
  return head + merged.map(fmt).join('\n');
}

function buildUserPrompt(ctx: AgentContext, scenario: string, schemaHint: string): string {
  const phaseHint = buildPhaseHint(ctx.state.phase);
  
  // 寻找上一位除自己外的发言者的座位号和发言文本
  let prevSpeakerId: number | undefined;
  let prevSpeakerText: string | undefined;
  for (let i = ctx.state.publicLog.length - 1; i >= 0; i--) {
    const log = ctx.state.publicLog[i];
    if (
      (log.kind === 'speech' || log.kind === 'last_words') &&
      log.speakerId !== undefined &&
      log.speakerId !== ctx.self.id
    ) {
      prevSpeakerId = log.speakerId;
      prevSpeakerText = log.text;
      break;
    }
  }

  let contextThreadingPrompt = '';
  if (prevSpeakerId !== undefined && prevSpeakerText !== undefined) {
    const isSpeechOrVote = [
      'day_speech',
      'day_pk_speech',
      'day_vote',
      'day_vote_pk',
    ].includes(ctx.state.phase);
    if (isSpeechOrVote) {
      contextThreadingPrompt = `\n\n# 🔥 现场对线焦点 (重要)
前一个在白天公开发言的人是 **${prevSpeakerId} 号玩家**，他的发言原文如下：
> “${prevSpeakerText}”

**请在当前行动中遵守以下对线和思考规范：**
1. **绝不假装听不到对方的话**！如果他踩了你、怀疑你、或污蔑你，你必须在 \`thinking\` 里火速分析他的真实动机，并在你的公开表态（\`speech\` 或 \`target\` 投票）中毫不留情地怼回去、反驳他，或者指出他的逻辑破绽！
2. 如果他给你发了金水、信任你或帮你打掩护，你也应该自然地在发言中向大家表达你对他的态度（拉拢、怀疑他是倒钩、或者顺着他的台阶下）。
3. 狼人杀是连续的辩论，请务必顺着上一位玩家的话题或当前正在讨论的焦点继续往下聊，严禁发表毫无上下文互动的、“各说各的”平铺式演讲。
4. 每次思考不仅要看这一轮，还要结合你脑子里的“历史怀疑账本”，重新评估当前场上每个人的真实身份。`;
    }
  }

  const privateMemory = renderPrivateMemory(ctx);

  // 感知层(文字"眼睛"):把座位邻居、天气、礼物、雨伞、投票形势翻成自然语言喂给 AI。
  // 没有 ambient 也至少给座位几何,让纯文字模型也有"环境感"。
  const sceneText = renderSceneFromPOV(ctx.self, ctx.state.players, ctx.ambient);
  const sceneSection = sceneText
    ? `# 👀 你现在环视一周看到/感觉到的(感知层)

${sceneText}

`
    : '';

  return `${phaseHint ? phaseHint + '\n\n---\n\n' : ''}# 当前场上情况

**今天**:第 ${ctx.state.day} 天
**存活/死亡名单**:
${renderAliveStatus(ctx.state)}

${sceneSection}# 🔒 你个人的历史行动与私密记忆 (仅你自己可见，这对于预言家查验/守卫守护/女巫解毒极其重要！)

${privateMemory}

# 公开历史(所有玩家都听到的)

${renderPublicLog(ctx.state)}${contextThreadingPrompt}

---

# 具体任务

${scenario}

${schemaHint}`;
}

// ============================================================
// 调一次 LLM(流式),边收边把 reasoning/content 增量喂给 ctx.onStream
// 最后把累计的 content 解析成 JSON 返回。
// 推理模型 (DeepSeek V4 / Kimi / GLM) 的真正"思考脱口"在 reasoning_content 流里。
// ============================================================
function getCommonPrefix(a: string, b: string): string {
  let common = '';
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    if (a[i] === b[i]) {
      common += a[i];
    } else {
      break;
    }
  }
  return common;
}

// ============================================================
// 公开文本穿帮自审过滤器（speech / words 共用）
// 思路：真人玩家绝对不会把脑内战术规划直接念出来，
// 所以这里兜底过滤"AI 把 thinking 直接当 speech 输出"的各种变体。
// ============================================================

/** 匹配所有可能导致穿帮的敏感模式 */
const LEAK_PATTERNS: { regex: RegExp; replace: string }[] = [
  // ── 狼人穿帮 ──
  { regex: /我是狼[，,。]?\s*\d+号是[我的]*队友/gi, replace: '' },
  { regex: /我是狼人?/g, replace: '我感觉局势很复杂' },
  { regex: /我其实是狼/g, replace: '我感觉局势很复杂' },
  { regex: /(?:我们|咱们?)(?:今晚|昨晚|昨天晚上)(?:刀了?|杀了?|砍了?)\s*\d+\s*号/g, replace: '昨天晚上有人倒牌' },
  { regex: /我的?狼队友是?\s*\d+\s*号/g, replace: '' },
  { regex: /(?:我|我们)(?:狼人|狼队)(?:阵营|这边)/g, replace: '我们这边' },
  // ── 预言家私密泄漏（非起跳语境下的错误泄漏） ──
  { regex: /我(?:昨晚|今晚|第\d+晚?)查验?了?\s*\d+\s*号.*?(?:是狼|是好人|是狼人|查杀|金水)/g, replace: '我对某些玩家有自己的判断' },
  // ── 女巫私密泄漏 ──
  { regex: /我(?:昨晚|今晚)用了?(?:毒药|解药)(?:毒|救)了?\s*\d+\s*号/g, replace: '昨晚我有自己的行动' },
  { regex: /我的?(?:毒药|解药)已经用(?:完|过|掉)了/g, replace: '我手里的牌不多了' },
  // ── 守卫私密泄漏 ──
  { regex: /我(?:昨晚|今晚)守护了?\s*\d+\s*号/g, replace: '我有自己的判断' },
  // ── thinking 标签残留 ──
  { regex: /^(?:thinking|speech|words|内心独白|公开发言|发言|遗言)\s*[:：]\s*/i, replace: '' },
];

/** 安全降级：被净化得太干净时的兜底发言 */
const FALLBACK_SPEECH = '我暂时信息不多，先听听其他人的发言再做判断，先过了。';

/**
 * 对公开文本进行穿帮自审过滤
 * @param text - speech 或 words 原始文本
 * @param thinking - 对应的 thinking 文本（用于检测溢出）
 * @returns 过滤后的安全文本
 */
function sanitizePublicText(text: string, thinking?: string): string {
  let result = text.trim();

  // ── Phase 1: 标签前缀清理 ──
  result = result.replace(/^(?:speech|thinking|words|内心独白|公开发言|发言|遗言)\s*[:：]\s*/i, '').trim();

  // ── Phase 2: thinking 溢出检测（AI 把内心独白直接当发言输出） ──
  if (thinking && thinking.trim().length > 10) {
    const tTrim = thinking.trim();
    if (result.startsWith(tTrim)) {
      result = result.slice(tTrim.length).trim();
    } else {
      const commonPrefix = getCommonPrefix(tTrim, result);
      if (commonPrefix.length > 12) {
        result = result.slice(commonPrefix.length).trim();
      }
    }
    // 二次检测：如果 speech 与 thinking 高度相似（>70% 重叠），判定为溢出
    if (result.length > 20 && tTrim.length > 20) {
      const overlap = computeOverlapRatio(tTrim, result);
      if (overlap > 0.7) {
        // 整段都是 thinking 溢出，直接丢弃换兜底
        result = FALLBACK_SPEECH;
      }
    }
  }

  // ── Phase 3: 敏感模式匹配替换 ──
  for (const { regex, replace } of LEAK_PATTERNS) {
    result = result.replace(regex, replace);
  }

  // ── Phase 4: 清理多余空白与标点 ──
  result = result.replace(/\s{2,}/g, ' ').replace(/^[，,。、\s]+/, '').trim();

  // ── Phase 5: 安全兜底 ──
  if (result.length < 4) {
    result = FALLBACK_SPEECH;
  }

  return result;
}

/** 计算两段文本的重叠比率（简单的 Jaccard 相似度近似） */
function computeOverlapRatio(a: string, b: string): number {
  const setA = new Set(a.split(''));
  const setB = new Set(b.split(''));
  let intersection = 0;
  for (const ch of setA) {
    if (setB.has(ch)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// 清理与纠正 AI 输出
function cleanAgentOutput(json: unknown): unknown {
  if (json && typeof json === 'object') {
    const obj = json as Record<string, any>;
    
    // 1. 净化思维日志
    if (typeof obj.thinking === 'string') {
      let thinkingStr: string = obj.thinking;
      thinkingStr = thinkingStr
        .replace(
          /^(?:my thinking|thinking|as the [a-z]+|as [a-z]+|seer thinking|witch thinking|wolf thinking|villager thinking|hunter thinking|guard thinking)\s*[:：]\s*/i,
          '',
        )
        .trim();

      if (/^[a-zA-Z\s\.,!\?'"\(\)\-\d#@]+$/.test(thinkingStr) && thinkingStr.length > 12) {
        thinkingStr = `【脑电波翻译】正在极速权衡局势：${thinkingStr.slice(0, 75)}... (大模型产生了英文底层碎碎念，但其求生演戏战术已在脑中打好 🤔)`;
      }
      obj.thinking = thinkingStr;
    }

    // 2. 发言防自爆、防思考溢出泄漏 —— 走统一的穿帮自审过滤器
    if (typeof obj.speech === 'string' && obj.speech.trim().length > 0) {
      obj.speech = sanitizePublicText(obj.speech, obj.thinking);
    }

    // 3. 遗言防自爆与溢出净化 —— 同样走穿帮自审过滤器
    if (typeof obj.words === 'string' && obj.words.trim().length > 0) {
      obj.words = sanitizePublicText(obj.words, obj.thinking);
    }
  }
  return json;
}

async function callLLMOnce(
  ctx: AgentContext,
  userPrompt: string,
  useNonStream = false,
  maxTokens?: number,
): Promise<{ json: unknown; raw: string }> {
  if (!ctx.llm) throw new Error('mock 模式不应走 LLM');
  const sys = buildSystemPrompt(ctx.self, ctx.state.players);

  const MAX_NET_RETRIES = 3;
  let lastNetError: any = null;

  for (let attempt = 1; attempt <= MAX_NET_RETRIES; attempt++) {
    try {
      // 降级兜底: 如果是非流式模式，直接调用稳定的普通 HTTP POST 接口，大幅减少网络卡顿中断率
      if (useNonStream) {
        const { content, reasoning } = await chat(
          ctx.llm,
          [
            { role: 'system', content: sys },
            { role: 'user', content: userPrompt },
          ],
          { jsonMode: true, temperature: 0.85, maxTokens },
        );
        const raw = content || reasoning;
        if (!raw) {
          throw new Error('非流式模型返回为空');
        }
        let json: any;
        try {
          json = cleanAgentOutput(parseJsonLoose<unknown>(raw));
          if (reasoning && json && typeof json === 'object') {
            json.thinking = reasoning.trim();
          }
        } catch (e) {
          throw new Error(`JSON 解析失败:${(e as Error).message}`);
        }
        return { json, raw };
      }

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

        // 优先用 content;如果 content 是空(纯推理模型偶尔会这样)就 fallback 到 reasoning
        const raw = content || reasoning;
        if (!raw) {
          throw new Error('模型返回为空(既无 content 也无 reasoning)');
        }
        let json: any;
        try {
          json = cleanAgentOutput(parseJsonLoose<unknown>(raw));
          if (reasoning && json && typeof json === 'object') {
            json.thinking = reasoning.trim();
          }
        } catch (e) {
          throw new Error(`JSON 解析失败:${(e as Error).message}`);
        }
        success = true;
        return { json, raw };
      } finally {
        ctx.onStream?.({ type: 'end', playerId: ctx.self.id, success });
      }
    } catch (err: any) {
      lastNetError = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      
      // 判断是否是内容类错误（不需要网络重连，直接抛出交给 SCHEMA 校验机制）
      const isContentError = 
        errMsg.includes('JSON 解析') || 
        errMsg.includes('模型返回为空') || 
        errMsg.includes('JSON 校验') || 
        errMsg.includes('输出无效');

      if (isContentError) {
        throw err;
      }

      console.warn(`[Network Retry] AI ${ctx.self.id} 号网络出错，进行第 ${attempt}/${MAX_NET_RETRIES} 次重连。错误:`, errMsg);

      if (attempt === MAX_NET_RETRIES) {
        break;
      }
      // 网络错误，每次等待 1.5 秒后重试
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }

  throw new Error(`AI_DISCONNECTED: AI ${ctx.self.id} 号网络连接彻底中断，经过 3 次重连仍未响应。原因: ${lastNetError instanceof Error ? lastNetError.message : String(lastNetError)}`);
}

// ============================================================
// validated ask:跑 validator,失败带 feedback 重试
// ============================================================
async function askValidated<T>(
  ctx: AgentContext,
  scenario: string,
  schemaHint: string,
  validate: (raw: unknown) => Validation<T>,
  mockResult: T,
  maxTokens?: number,
): Promise<T> {
  if (!ctx.llm) {
    return mockResult;
  }
  const basePrompt = buildUserPrompt(ctx, scenario, schemaHint);
  let lastError: string = '';
  let lastRaw: string | undefined;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const prompt =
      attempt === 0
        ? basePrompt
        : `${basePrompt}\n\n---\n\n# ⚠️ 你上一次的输出无效\n**原因**:${lastError}\n\n请严格按要求重新输出 JSON,**只输出 JSON 本身,不要带任何解释**。`;
    try {
      // 永远走流式 —— 让你在每一次尝试(包括校验失败后的重试)都能实时看到 AI 在吐字节,
      // 这样你随时知道它"还活着、没摆烂"。网络抖动由 callLLMOnce 内部的 3 次重连兜底,
      // 长推理由 90 秒静默判死兜底,都不再需要切到看不见的非流式。
      const { json, raw } = await callLLMOnce(ctx, prompt, false, maxTokens);
      lastRaw = raw;
      const result = validate(json);
      if (result.ok && result.value !== undefined) {
        return result.value;
      }
      lastError = result.error ?? '未知错误';
    } catch (e: any) {
      const errMsg = e instanceof Error ? e.message : String(e);
      if (errMsg.startsWith('AI_DISCONNECTED:')) {
        throw e; // 直接抛出致命断联错误，不做 SCHEMA 尝试
      }
      lastError = errMsg;
    }
    ctx.onValidationFail?.({
      playerId: ctx.self.id,
      phase: ctx.state.phase,
      attempt: attempt + 1,
      reason: lastError,
      rawOutput: lastRaw?.slice(0, 500),
    });
  }
  throw new Error(`AI ${ctx.self.id} 号 ${MAX_RETRIES + 1} 次输出都无效:${lastError}`);
}

// ============================================================
// 各阶段的高层 API
// ============================================================
export async function askWolfDiscuss(ctx: AgentContext): Promise<{ thinking: string; proposal: string }> {
  return askValidated(
    ctx,
    '现在是夜晚,你和狼队友讨论今晚刀谁。请说出你的建议。',
    SCHEMA.wolfDiscuss,
    validateWolfDiscuss,
    mockResponse(ctx, 'wolfDiscuss'),
    TOKEN_CEILING,
  );
}

export async function askWolfDecide(ctx: AgentContext): Promise<{ thinking: string; target: number }> {
  return askValidated(
    ctx,
    '狼队讨论完毕,请由你最终决定今晚刀谁(必须在存活玩家中选,不能选狼队友)。',
    SCHEMA.wolfDecide,
    (raw) => validateWolfDecide(raw, ctx),
    mockResponse(ctx, 'wolfDecide'),
    TOKEN_CEILING,
  );
}

export async function askSeerCheck(ctx: AgentContext): Promise<{ thinking: string; target: number }> {
  return askValidated(
    ctx,
    '现在轮到你查验。请选择一名存活玩家(不能是你自己)。',
    SCHEMA.seer,
    (raw) => validateSeer(raw, ctx),
    mockResponse(ctx, 'seer'),
    TOKEN_CEILING,
  );
}

export async function askWitchAct(
  ctx: AgentContext,
  killedTonightId: number | undefined,
): Promise<{ thinking: string; heal: boolean; poisonTarget: number | null }> {
  const info =
    killedTonightId !== undefined
      ? `今晚被狼刀的是 ${killedTonightId} 号。`
      : `今晚平安夜(没有人被狼刀)。`;
  const extra: WitchValidateExtra = {
    killedTonightId,
    healUsed: ctx.self.witchHealUsed === true,
    poisonUsed: ctx.self.witchPoisonUsed === true,
    isFirstNight: ctx.state.day === 0,
  };
  return askValidated(
    ctx,
    `现在轮到你。${info}\n你可以选择:1) 用解药救人 2) 用毒药毒一人 3) 都不用。同一晚不能既救又毒。`,
    SCHEMA.witch,
    (raw) => validateWitch(raw, ctx, extra),
    mockResponse(ctx, 'witch'),
    TOKEN_CEILING,
  );
}

export async function askSpeech(
  ctx: AgentContext,
  pkRound = false,
): Promise<{ thinking: string; speech: string }> {
  const scenario = pkRound
    ? '现在是 PK 阶段。你和另外的 PK 候选人都需要再次发言,为自己辩护、争取其他玩家的票。请简短有力。'
    : '现在轮到你白天发言。';
  return askValidated(ctx, scenario, SCHEMA.speech, (raw) => validateSpeech(raw, ctx), mockResponse(ctx, 'speech'), TOKEN_CEILING);
}

export async function askVote(
  ctx: AgentContext,
  pkCandidates?: number[],
): Promise<{ thinking: string; target: number | null; vote_speech?: string }> {
  const scenario = pkCandidates
    ? `现在是 PK 投票。**你只能投以下候选人之一**:${pkCandidates.join('、')} 号(也可以弃票)。`
    : '现在请投票。';
  const extra: VoteValidateExtra = pkCandidates ? { mustBeInList: pkCandidates } : {};
  return askValidated(
    ctx,
    scenario,
    SCHEMA.vote,
    (raw) => validateVote(raw, ctx, extra),
    mockResponse(ctx, 'vote'),
    TOKEN_CEILING,
  );
}

export async function askLastWords(ctx: AgentContext): Promise<{ thinking: string; words: string }> {
  return askValidated(
    ctx,
    '你即将出局,请说遗言。',
    SCHEMA.lastWords,
    validateLastWords,
    mockResponse(ctx, 'lastWords'),
    TOKEN_CEILING,
  );
}

export async function askHunterShoot(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '你是猎人,死亡触发,你可以开一枪带走一名存活玩家(也可以选择不开)。',
    SCHEMA.hunterShoot,
    (raw) => validateHunterShoot(raw, ctx),
    mockResponse(ctx, 'hunterShoot'),
    TOKEN_CEILING,
  );
}

export async function askGuardProtect(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  const extra: GuardValidateExtra = {
    lastGuardedTargetId: ctx.self.lastGuardedTargetId,
  };
  return askValidated(
    ctx,
    `现在是夜晚，轮到你守护。请选择你要守护的玩家ID（可以是自己，但不能是昨晚守护过的目标 [${ctx.self.lastGuardedTargetId ?? '无'}]）。你也可以选择空守（不守护任何人，输入 null）。`,
    SCHEMA.guard,
    (raw) => validateGuard(raw, ctx, extra),
    mockResponse(ctx, 'guard'),
    TOKEN_CEILING,
  );
}

// ── 新增：被@时的对线插话意愿决策 ──
export async function askWhetherToReply(
  ctx: AgentContext,
): Promise<{ thinking: string; wantReply: boolean }> {
  return askValidated(
    ctx,
    '您刚才在场上被其他玩家公开 @ 喊话/对线了。你想不想当场公开插话回复他？(注意：一天白天全场最多只有 3 次机会，且需要过半数活着的玩家同意你才能获得发言权)',
    SCHEMA.replyDecide,
    validateReplyDecide,
    mockResponse(ctx, 'replyDecide'),
    TOKEN_CEILING,
  );
}

// ── 新增：征集场上玩家对该艾特插话的表决意见 ──
export async function askVoteToReply(
  ctx: AgentContext,
  targetId: number,
): Promise<{ thinking: string; approve: boolean }> {
  return askValidated(
    ctx,
    `玩家 ${targetId} 号刚才被 @ 喊话，现在申请在白天中场公开插话回复对方。请问你是否同意该玩家获得此次发言权？`,
    SCHEMA.replyVote,
    validateReplyVote,
    mockResponse(ctx, 'replyVote'),
    TOKEN_CEILING,
  );
}

// ── 新增：执行艾特回复公开发言 ──
export async function askPublicReply(
  ctx: AgentContext,
): Promise<{ thinking: string; speech: string }> {
  return askValidated(
    ctx,
    '投票表决通过！你已成功获得当场公开插话回复的发言权。请大声发表你的对线反驳或回应发言！',
    SCHEMA.speech,
    (raw) => validateSpeech(raw, ctx),
    mockResponse(ctx, 'replySpeech'),
    TOKEN_CEILING,
  );
}

// ── 新增：猎魔人夜晚行动 ──
export async function askDemonHunter(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '现在是夜晚，轮到你猎魔人行动。请选择你今晚要狩猎的目标玩家ID（可以是任何人，但不能是你自己）。如果你今晚不想狩猎，请填 null（放弃狩猎）。\n提示：第一晚禁止行动。',
    SCHEMA.demonHunter,
    (raw) => validateDemonHunter(raw, ctx),
    mockResponse(ctx, 'demonHunter'),
    TOKEN_CEILING,
  );
}

// ── 新增：警长竞选表态 ──
export async function askSheriffDecide(
  ctx: AgentContext,
): Promise<{ thinking: string; wantToRun: boolean }> {
  return askValidated(
    ctx,
    '现在竞选警长。请表态是否参选上警争夺警徽。警长拥有 1.5 票权并能指定发言顺序。',
    SCHEMA.sheriffDecide,
    validateSheriffDecide,
    mockResponse(ctx, 'sheriffDecide'),
    TOKEN_CEILING,
  );
}

// ── 新增：警长竞选发言 ──
export async function askSheriffSpeech(
  ctx: AgentContext,
): Promise<{ thinking: string; speech: string }> {
  return askValidated(
    ctx,
    '你已成功参选警长。现在是你的竞选拉票发言阶段，请对全场发表你的公开宣言，为自己争取警徽。',
    SCHEMA.sheriffSpeech,
    (raw) => validateSheriffSpeech(raw, ctx),
    mockResponse(ctx, 'sheriffSpeech'),
    TOKEN_CEILING,
  );
}

// ── 新增：警徽投票 ──
export async function askSheriffVote(
  ctx: AgentContext,
  candidates: number[],
): Promise<{ thinking: string; target: number | null }> {
  const extra: SheriffVoteValidateExtra = { candidates };
  return askValidated(
    ctx,
    `目前上警候选人发言完毕，进入警徽公投阶段。**你只能投给以下候选人之一**（不能投给自己，也可以填 null 弃票）:${candidates.join('、')} 号。`,
    SCHEMA.sheriffVote,
    (raw) => validateSheriffVote(raw, ctx, extra),
    mockResponse(ctx, 'sheriffVote'),
    TOKEN_CEILING,
  );
}

// ── 新增：已死警长移交/撕毁警徽 ──
export async function askSheriffAssign(
  ctx: AgentContext,
): Promise<{ thinking: string; target: number | null }> {
  return askValidated(
    ctx,
    '你已出局，请决定将警徽移交给哪位活着的其他玩家（输入其座位号，他将成为新警长），或者你选择当场撕毁警徽（输入 null），撕毁后本局此后无警长。',
    SCHEMA.sheriffAssign,
    (raw) => validateSheriffAssign(raw, ctx),
    mockResponse(ctx, 'sheriffAssign'),
    TOKEN_CEILING,
  );
}

// ── 新增：警长指定今日发言顺序 ──
export async function askSheriffChooseOrder(
  ctx: AgentContext,
): Promise<{ thinking: string; order: 'clockwise' | 'counter' }> {
  return askValidated(
    ctx,
    '你是本局警长。在今天白天轮流发言开始前，你必须指定发言的方向。请输入 "clockwise" 代表从你的右手边（顺时针）开始发言；输入 "counter" 代表从你的左手边（逆时针）开始发言。你将作为最后一个归票人发言。',
    SCHEMA.sheriffOrder,
    validateSheriffOrder,
    mockResponse(ctx, 'sheriffOrder'),
    TOKEN_CEILING,
  );
}

// ============================================================
// Mock 实现:LLM 没配置时用
// ============================================================
type MockKind =
  | 'wolfDiscuss'
  | 'wolfDecide'
  | 'seer'
  | 'witch'
  | 'speech'
  | 'vote'
  | 'lastWords'
  | 'hunterShoot'
  | 'guard'
  | 'replyDecide'
  | 'replyVote'
  | 'replySpeech'
  | 'demonHunter'
  | 'sheriffDecide'
  | 'sheriffSpeech'
  | 'sheriffVote'
  | 'sheriffAssign'
  | 'sheriffOrder';

function pickMockTarget(ctx: AgentContext, opts: { forbidWolfTeammate?: boolean } = {}): number {
  const candidates = ctx.state.players.filter((p) => {
    if (!p.alive) return false;
    if (p.id === ctx.self.id) return false;
    if (opts.forbidWolfTeammate && ctx.self.role === 'wolf' && p.role === 'wolf') return false;
    return true;
  });
  if (candidates.length === 0) return ctx.self.id;
  return candidates[Math.floor(Math.random() * candidates.length)].id;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mockResponse(ctx: AgentContext, kind: MockKind): any {
  const pick = pickMockTarget(ctx, { forbidWolfTeammate: true });
  const tag = `[mock:${ctx.self.id}号${ROLE_LABEL[ctx.self.role]}]`;

  switch (kind) {
    case 'wolfDiscuss':
      return { thinking: `${tag} 觉得 ${pick} 号像神,建议刀。`, proposal: `刀 ${pick} 号` };
    case 'wolfDecide':
      return { thinking: `${tag} 拍板刀 ${pick}。`, target: pick };
    case 'seer':
      return { thinking: `${tag} 想看看 ${pick} 是不是狼。`, target: pick };
    case 'witch':
      return { thinking: `${tag} 先攒药观察。`, heal: false, poisonTarget: null };
    case 'speech':
      return {
        thinking: `${tag} 怀疑 ${pick} 号。`,
        speech: `我观察了一晚,我觉得 ${pick} 号发言有问题,先归一票看看。`,
      };
    case 'vote':
      return { thinking: `${tag} 投 ${pick}。`, target: pick, vote_speech: `我这一票一定要给 ${pick} 号，他很可疑！` };
    case 'lastWords':
      return {
        thinking: `${tag} 留点信息。`,
        words: `我是 ${ROLE_LABEL[ctx.self.role]},怀疑 ${pick} 号。`,
      };
    case 'hunterShoot':
      return { thinking: `${tag} 带 ${pick}。`, target: pick };
    case 'guard':
      return { thinking: `${tag} 决定今晚守护 ${pick} 号。`, target: pick };
    case 'replyDecide':
      return { thinking: `${tag} 既然被艾特了，那我就顺坡公开回怼。`, wantReply: true };
    case 'replyVote':
      return { thinking: `${tag} 他既然想插话，那就让他说，多说多错嘛。`, approve: true };
    case 'replySpeech':
      return { thinking: `${tag} 发言回怼。`, speech: `你艾特我干啥？我觉得你的嫌疑比我大多了！` };
    case 'demonHunter':
      return { thinking: `${tag} 决定今晚狩猎 ${pick} 号。`, target: pick };
    case 'sheriffDecide':
      return { thinking: `${tag} 想要竞选警长。`, run: true };
    case 'sheriffSpeech':
      return { thinking: `${tag} 发竞选拉票宣言。`, speech: `我是好人，请大家把警徽投给我，我会积极带队！` };
    case 'sheriffVote': {
      const candidates = ctx.state.day_state.sheriffCandidates ?? [];
      const validCandidates = candidates.filter((id) => id !== ctx.self.id);
      const chosen = validCandidates.length > 0 ? validCandidates[Math.floor(Math.random() * validCandidates.length)] : null;
      return { thinking: `${tag} 决定把警徽投给候选人 ${chosen}。`, target: chosen };
    }
    case 'sheriffAssign':
      return { thinking: `${tag} 决定把警徽传给好人 ${pick}。`, target: pick };
    case 'sheriffOrder':
      return { thinking: `${tag} 指定顺时针发言。`, order: 'clockwise' };
  }
}

// 让 unused PublicEvent 不被 TS 抱怨
export type _unused = PublicEvent;

// 供其他模块计算"应该看到的活着的非自身座位"用(暂留)
export function _aliveTargets(ctx: AgentContext): number[] {
  return aliveIds(ctx.state.players).filter((id) => id !== ctx.self.id);
}
