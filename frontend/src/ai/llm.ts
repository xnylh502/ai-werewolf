// 通过后端代理调用 OpenAI 兼容的 LLM。
// 提供两种调用方式:
//   - chat(): 一把读完,返回 content 字符串
//   - chatStream(): SSE 流式,逐字回调 onChunk(),最后返回完整 content + reasoning

export interface LLMConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  temperature?: number;
  jsonMode?: boolean;
  /** 上游 max_tokens 预算。决策类动作给小预算(快),发言类给大预算。 */
  maxTokens?: number;
}

interface ChoiceMessage {
  content?: string;
  reasoning_content?: string;
}

// ============================================================
// 非流式
// ============================================================
export async function chat(
  config: LLMConfig,
  messages: ChatMessage[],
  options: ChatOptions = {},
): Promise<{ content: string; reasoning: string }> {
  const controller = new AbortController();
  // 非流式没法逐字看活跃度,只能给硬上限。但推理模型动辄想 1~3 分钟,
  // 给到 8 分钟,别因为"想得久"误杀。
  const timeoutId = setTimeout(() => controller.abort(), 8 * 60_000);

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        baseURL: config.baseURL,
        apiKey: config.apiKey,
        model: config.model,
        messages,
        temperature: options.temperature ?? 0.8,
        response_format: options.jsonMode ? { type: 'json_object' } : undefined,
        max_tokens: options.maxTokens,
      }),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`LLM ${resp.status}: ${text.slice(0, 300)}`);
    }

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`LLM 返回非 JSON: ${text.slice(0, 200)}`);
    }

    const msg = (data as { choices?: { message?: ChoiceMessage }[] }).choices?.[0]?.message;
    const content = (msg?.content ?? '').trim();
    const reasoning = (msg?.reasoning_content ?? '').trim();
    return { content, reasoning };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM 响应超时，正在重试自愈 ⏳');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ============================================================
// 流式:每来一段 delta 就 onChunk 一次
// ============================================================
export interface StreamChunk {
  /** content 增量(用于 JSON action,通常较短) */
  contentDelta?: string;
  /** reasoning 增量(模型的思考过程,通常较长,逐字流出) */
  reasoningDelta?: string;
}

export interface StreamResult {
  content: string;
  reasoning: string;
}

export async function chatStream(
  config: LLMConfig,
  messages: ChatMessage[],
  options: ChatOptions = {},
  onChunk: (c: StreamChunk) => void,
): Promise<StreamResult> {
  const controller = new AbortController();

  // ⚠️ 不再用"总时长"硬切 AI 的思考。
  // 推理模型(DeepSeek V4 Pro / GLM / Kimi K2)经常要思考 1~3 分钟,只要它还在
  // 持续吐 reasoning / content 字节,就说明它活着,绝不能因为"想得久"就杀掉
  // —— 之前 60 秒全局硬切就是断联的元凶。
  //
  // 真正"死了"的判据只有一个:连续 SILENCE_TIMEOUT 毫秒一个字节都没流出来
  //(连接卡死 / 上游挂了)。只要有任意字节进来,这个计时器立刻重置续命。
  // 另留一个 15 分钟终极保险,防止极端情况下永久挂起。
  const SILENCE_TIMEOUT = 90_000; // 90 秒完全静默 = 连接死亡
  const HARD_CEILING = 15 * 60_000; // 终极保险:单次调用最长 15 分钟

  const hardCeilingId = setTimeout(() => controller.abort(), HARD_CEILING);

  let activityTimeoutId: any = null;
  const resetActivityTimeout = () => {
    if (activityTimeoutId) clearTimeout(activityTimeoutId);
    activityTimeoutId = setTimeout(() => {
      controller.abort();
    }, SILENCE_TIMEOUT);
  };

  resetActivityTimeout();

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        baseURL: config.baseURL,
        apiKey: config.apiKey,
        model: config.model,
        messages,
        temperature: options.temperature ?? 0.8,
        response_format: options.jsonMode ? { type: 'json_object' } : undefined,
        max_tokens: options.maxTokens,
        stream: true,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`LLM ${resp.status}: ${text.slice(0, 300)}`);
    }
    if (!resp.body) {
      throw new Error('LLM 流式响应没有 body');
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let content = '';
    let reasoning = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // 每次只要收到数据，立即重置20秒超时，开始新一轮续命！
        resetActivityTimeout();

        buf += decoder.decode(value, { stream: true });

        // 按 SSE 行边界切分,每个事件一行 "data: ..."
        let lineEnd: number;
        while ((lineEnd = buf.indexOf('\n')) !== -1) {
          const rawLine = buf.slice(0, lineEnd);
          buf = buf.slice(lineEnd + 1);
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '' || data === '[DONE]') continue;

          let event: { choices?: { delta?: ChoiceMessage }[] };
          try {
            event = JSON.parse(data);
          } catch {
            continue; // 忽略残片
          }

          const delta = event.choices?.[0]?.delta ?? {};
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            onChunk({ contentDelta: delta.content });
          }
          if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
            reasoning += delta.reasoning_content;
            onChunk({ reasoningDelta: delta.reasoning_content });
          }
        }
      }
    } finally {
      reader.releaseLock?.();
    }

    return { content: content.trim(), reasoning: reasoning.trim() };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM 连接卡死(90 秒无任何字节流出)或超过 15 分钟上限，正在重试自愈 ⏳');
    }
    throw err;
  } finally {
    clearTimeout(hardCeilingId);
    if (activityTimeoutId) clearTimeout(activityTimeoutId);
  }
}

// 强制把模型输出解析成 JSON 对象。模型偶尔会包 ```json 代码块,这里做容错。
// 强制把模型输出解析成 JSON 对象。模型偶尔会包 ```json 代码块,这里做容错。
// 加入了高阶自愈功能：大括号与双引号自动修补器，以及正则 Fallback 提取器。
export function parseJsonLoose<T = unknown>(raw: string): T {
  const trimmed = raw.trim();
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  let body = fence ? fence[1] : trimmed;
  const start = body.indexOf('{');
  if (start === -1) {
    // 针对大模型彻底抛弃大括号、直接吐出纯文本的终极降级自愈算法！
    const result: Record<string, any> = {};
    
    // 1. 尝试匹配 proposal:
    const propMatch = body.match(/(?:proposal|建议|建议刀|刀)\s*[:：]?\s*([0-9a-zA-Z号\s\u4e00-\u9fa5，。？！,.!?]*)(?:$|\n)/i);
    if (propMatch) {
      result.proposal = propMatch[1].trim();
    }
    
    // 2. 尝试匹配 target: 
    const targetMatch = body.match(/(?:target|投票给?|查验|守护|带走|投)\s*[:：]?\s*(null|\d+)/i);
    if (targetMatch) {
      result.target = targetMatch[1].toLowerCase() === 'null' ? null : parseInt(targetMatch[1], 10);
    } else {
      // 极端自愈：如果文本里提到了 "先刀4号" 或者是孤立的 "X号" 并且是针对性动作
      const numMatch = body.match(/(?:先刀|刀|查|验|守|投)\s*(\d+)\s*号/);
      const generalNumMatch = body.match(/(?:^|\D)(\d+)\s*号/);
      if (numMatch) {
        result.target = parseInt(numMatch[1], 10);
      } else if (generalNumMatch) {
        result.target = parseInt(generalNumMatch[1], 10);
      }
    }
    
    // 3. 尝试匹配 speech / words:
    const speechMatch = body.match(/(?:speech|words|发言|遗言)\s*[:：]\s*([\s\S]+)$/i);
    if (speechMatch) {
      result.speech = speechMatch[1].trim();
      result.words = speechMatch[1].trim();
    } else {
      let cleanText = body;
      if (propMatch) cleanText = cleanText.replace(propMatch[0], '');
      result.speech = cleanText.trim();
      result.words = cleanText.trim();
    }
    
    // 4. 尝试匹配 heal:
    const healMatch = body.match(/(?:heal|救|解药)\s*[:：]?\s*(true|false|用|不用)/i);
    if (healMatch) {
      result.heal = ['true', '用'].includes(healMatch[1].toLowerCase());
    }
    
    // 5. 尝试匹配 poisonTarget:
    const poisonMatch = body.match(/(?:poisonTarget|毒药|毒)\s*[:：]?\s*(null|\d+)/i);
    if (poisonMatch) {
      result.poisonTarget = poisonMatch[1].toLowerCase() === 'null' ? null : parseInt(poisonMatch[1], 10);
    }
    
    // 提取思考心流
    let thinkingVal = body;
    if (propMatch) thinkingVal = thinkingVal.replace(propMatch[0], '');
    if (speechMatch) thinkingVal = thinkingVal.replace(speechMatch[0], '');
    result.thinking = thinkingVal.trim() || body;
    
    if (
      result.proposal !== undefined ||
      result.speech !== undefined ||
      result.target !== undefined ||
      result.heal !== undefined ||
      result.poisonTarget !== undefined
    ) {
      return result as unknown as T;
    }
    
    throw new Error(`无法解析 JSON: ${raw.slice(0, 200)}`);
  }

  body = body.slice(start);

  // 简易残缺 JSON 自动修补算法 (处理网络截短或大模型中途断联)
  let openBrackets = 0;
  let inString = false;
  let escaped = false;
  let cleanBody = '';

  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    cleanBody += char;

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === '\\') {
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (char === '{') {
        openBrackets++;
      } else if (char === '}') {
        openBrackets--;
      }
    }
  }

  // 如果网络中断，或者模型没吐完，导致在字符串中被突然截断
  if (inString) {
    cleanBody += '"'; // 强制闭合双引号
  }

  // 如果大括号没闭合，依次补全大括号
  while (openBrackets > 0) {
    cleanBody += '}';
    openBrackets--;
  }

  try {
    return JSON.parse(cleanBody) as T;
  } catch (e) {
    // 补全后若依然解析失败（比如有致命的逗号残留等），使用正则表达式强行提取属性进行 Fallback 自愈
    try {
      return parseJsonRegexFallback(cleanBody) as unknown as T;
    } catch {
      throw new Error(`JSON 解析失败且无法正则兜底: ${(e as Error).message}. 原始文本: ${raw.slice(0, 300)}`);
    }
  }
}

// 基于正则表达式的万能 Fallback 提取器
function parseJsonRegexFallback(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  // 1. 匹配 "thinking": "..."
  const thinkingMatch = text.match(/"thinking"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (thinkingMatch) {
    result.thinking = thinkingMatch[1].replace(/\\"/g, '"').replace(/\\n/g, '\n');
  } else {
    result.thinking = '思考信息收集受阻，但逻辑仍在自愈运转中。';
  }

  // 2. 匹配 "speech": "...", "words": "...", "proposal": "..."
  const speechMatch = text.match(/"speech"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const wordsMatch = text.match(/"words"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const proposalMatch = text.match(/"proposal"\s*:\s*"((?:[^"\\]|\\.)*)"/);

  if (speechMatch) result.speech = speechMatch[1].replace(/\\"/g, '"');
  if (wordsMatch) result.words = wordsMatch[1].replace(/\\"/g, '"');
  if (proposalMatch) result.proposal = proposalMatch[1].replace(/\\"/g, '"');

  // 3. 匹配 "target": 5 或 "target": null
  const targetMatch = text.match(/"target"\s*:\s*(null|\d+)/);
  if (targetMatch) {
    result.target = targetMatch[1] === 'null' ? null : parseInt(targetMatch[1], 10);
  }

  // 4. 匹配 "heal": true/false
  const healMatch = text.match(/"heal"\s*:\s*(true|false)/);
  if (healMatch) {
    result.heal = healMatch[1] === 'true';
  }

  // 5. 匹配 "poisonTarget": 5 或 "poisonTarget": null
  const poisonMatch = text.match(/"poisonTarget"\s*:\s*(null|\d+)/);
  if (poisonMatch) {
    result.poisonTarget = poisonMatch[1] === 'null' ? null : parseInt(poisonMatch[1], 10);
  }

  return result;
}
