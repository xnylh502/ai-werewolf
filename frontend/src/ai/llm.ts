// 通过后端代理调用 OpenAI 兼容的 LLM。
// 提供：
// - chat()：非流式调用
// - chatStream()：SSE 流式调用，兼容 reasoning_content 与 reasoning 字段
// - parseJsonLoose()：鲁棒 JSON 解析与残缺自愈
// - extractStreamingJsonFields()：流式阶段实时解析 JSON 字符串字段，UI 永不裸露 JSON 源码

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
  maxTokens?: number;
}

interface ChoiceMessage {
  content?: string;
  reasoning_content?: string;
  reasoning?: string;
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
        temperature: options.temperature ?? 0.85,
        response_format: options.jsonMode ? { type: 'json_object' } : undefined,
        max_tokens: options.maxTokens,
      }),
    });

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`LLM HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }

    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`LLM 返回非 JSON: ${text.slice(0, 200)}`);
    }

    const msg = (data as { choices?: { message?: ChoiceMessage }[] }).choices?.[0]?.message;
    const content = (msg?.content ?? '').trim();
    const reasoning = (msg?.reasoning_content ?? msg?.reasoning ?? '').trim();
    return { content, reasoning };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM 响应超时');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ============================================================
// 流式
// ============================================================
export interface StreamChunk {
  contentDelta?: string;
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

  const SILENCE_TIMEOUT = 90_000;
  const HARD_CEILING = 15 * 60_000;

  const hardCeilingId = setTimeout(() => controller.abort(), HARD_CEILING);
  let activityTimeoutId: ReturnType<typeof setTimeout> | null = null;
  const resetActivityTimeout = () => {
    if (activityTimeoutId) clearTimeout(activityTimeoutId);
    activityTimeoutId = setTimeout(() => controller.abort(), SILENCE_TIMEOUT);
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
        temperature: options.temperature ?? 0.85,
        response_format: options.jsonMode ? { type: 'json_object' } : undefined,
        max_tokens: options.maxTokens,
        stream: true,
      }),
    });

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`LLM HTTP ${resp.status}: ${text.slice(0, 300)}`);
    }
    if (!resp.body) {
      throw new Error('LLM 流式响应没有响应体');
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
        resetActivityTimeout();
        buf += decoder.decode(value, { stream: true });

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
            continue;
          }

          const delta = event.choices?.[0]?.delta ?? {};
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            onChunk({ contentDelta: delta.content });
          }
          const rDelta =
            typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
              ? delta.reasoning_content
              : typeof delta.reasoning === 'string' && delta.reasoning.length > 0
                ? delta.reasoning
                : undefined;
          if (rDelta) {
            reasoning += rDelta;
            onChunk({ reasoningDelta: rDelta });
          }
        }
      }
    } finally {
      reader.releaseLock?.();
    }

    return { content: content.trim(), reasoning: reasoning.trim() };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('LLM 连接静默超时（90 秒无输出）');
    }
    throw err;
  } finally {
    clearTimeout(hardCeilingId);
    if (activityTimeoutId) clearTimeout(activityTimeoutId);
  }
}

// ============================================================
// 流式 JSON 字符串字段渐进提取器
// 让前端在流式接收 {"thinking":"...","speech":"..."} 时只呈现干净的自然中文，
// 绝不会把大括号、双引号、字段名直接印到舞台上。
// ============================================================
export function extractStreamingJsonFields(partial: string): {
  thinking: string;
  publicText: string;
} {
  const thinking = extractPartialStringField(partial, 'thinking');
  const publicText =
    extractPartialStringField(partial, 'speech') ||
    extractPartialStringField(partial, 'words') ||
    extractPartialStringField(partial, 'proposal') ||
    extractPartialStringField(partial, 'vote_speech');
  return { thinking, publicText };
}

function extractPartialStringField(src: string, key: string): string {
  const re = new RegExp(`"${key}"\\s*:\\s*"`);
  const m = re.exec(src);
  if (!m) return '';

  let out = '';
  let i = m.index + m[0].length;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      if (i + 1 >= src.length) break; // 末尾未完成的转义
      const next = src[i + 1];
      switch (next) {
        case 'n':
          out += '\n';
          break;
        case 'r':
          break;
        case 't':
          out += '  ';
          break;
        case '"':
          out += '"';
          break;
        case '\\':
          out += '\\';
          break;
        case 'u': {
          const hex = src.slice(i + 2, i + 6);
          if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
          }
          break;
        }
        default:
          out += next;
      }
      i += 2;
      continue;
    }
    if (ch === '"') break; // 字符串正常闭合
    out += ch;
    i += 1;
  }
  return out;
}

// ============================================================
// 宽松 JSON 解析器（支持 ```json 围栏、残缺括号修补、正则兜底）
// ============================================================
export function parseJsonLoose<T = unknown>(raw: string): T {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  let body = fence ? fence[1] : trimmed;
  const start = body.indexOf('{');

  if (start === -1) {
    throw new Error(`未找到 JSON 对象：${raw.slice(0, 160)}`);
  }

  body = body.slice(start);

  // 尝试定位与第一个 { 匹配的最后一个 }
  let openBrackets = 0;
  let inString = false;
  let escaped = false;
  let endIndex = -1;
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
        if (openBrackets === 0) {
          endIndex = i;
          break;
        }
      }
    }
  }

  if (endIndex !== -1) {
    cleanBody = body.slice(0, endIndex + 1);
  } else {
    if (inString) cleanBody += '"';
    while (openBrackets > 0) {
      cleanBody += '}';
      openBrackets--;
    }
  }

  try {
    return JSON.parse(cleanBody) as T;
  } catch (e) {
    const fallback = parseJsonRegexFallback(cleanBody);
    if (Object.keys(fallback).length > 0) {
      return fallback as unknown as T;
    }
    throw new Error(`JSON 解析失败：${(e as Error).message}`);
  }
}

function parseJsonRegexFallback(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  const thinking = extractPartialStringField(text, 'thinking');
  if (thinking) result.thinking = thinking;

  const speech = extractPartialStringField(text, 'speech');
  if (speech) result.speech = speech;

  const words = extractPartialStringField(text, 'words');
  if (words) result.words = words;

  const proposal = extractPartialStringField(text, 'proposal');
  if (proposal) result.proposal = proposal;

  const voteSpeech = extractPartialStringField(text, 'vote_speech');
  if (voteSpeech) result.vote_speech = voteSpeech;

  const targetMatch = text.match(/"target"\s*:\s*(null|\d+)/);
  if (targetMatch) {
    result.target = targetMatch[1] === 'null' ? null : parseInt(targetMatch[1], 10);
  }

  const healMatch = text.match(/"heal"\s*:\s*(true|false)/);
  if (healMatch) result.heal = healMatch[1] === 'true';

  const poisonMatch = text.match(/"poisonTarget"\s*:\s*(null|\d+)/);
  if (poisonMatch) {
    result.poisonTarget = poisonMatch[1] === 'null' ? null : parseInt(poisonMatch[1], 10);
  }

  const runMatch = text.match(/"run"\s*:\s*(true|false)/);
  if (runMatch) result.run = runMatch[1] === 'true';

  const orderMatch = text.match(/"order"\s*:\s*"(clockwise|counter)"/);
  if (orderMatch) result.order = orderMatch[1];

  return result;
}
