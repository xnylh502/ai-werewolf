import express, { Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config();

// 全局连接池:仅在 Node 22+ 启用 undici@8 连接池(Electron 33 内置 Node 20,自带 fetch 连接池)。
async function configureDispatcher() {
  const major = Number(process.versions.node.split('.')[0] ?? 0);
  if (major < 22) return;
  try {
    const { Agent, setGlobalDispatcher } = await import('undici');
    setGlobalDispatcher(
      new Agent({
        keepAliveTimeout: 60_000, // 连接保活 60 秒
        keepAliveMaxTimeout: 10 * 60_000,
        connections: 64, // 每个 origin 最多 64 条并发连接(够 7~12 个 AI 并行)
        pipelining: 1,
      }),
    );
  } catch (err) {
    console.warn('[backend] skip undici dispatcher:', err instanceof Error ? err.message : err);
  }
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
let DATA_DIR = process.env.DATA_DIR || path.join(moduleDir, '..', 'data');
let PRESETS_FILE = path.join(DATA_DIR, 'llm-presets.json');
let REPLAYS_DIR = path.join(DATA_DIR, 'replays');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const DEFAULT_PORT = Number(process.env.PORT ?? 8787);

// ============================================================
// 持久化:LLM 预设存到 backend/data/llm-presets.json
// 每个预设包含 id / name / baseURL / apiKey / model
// 前端发整张列表过来,后端原子覆盖文件
// ============================================================

interface PresetWire {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  model: string;
}

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function readPresets(): Promise<PresetWire[]> {
  try {
    const text = await fs.readFile(PRESETS_FILE, 'utf-8');
    const data = JSON.parse(text);
    const arr = Array.isArray(data?.presets) ? data.presets : [];
    return arr.filter(
      (p: unknown): p is PresetWire =>
        typeof p === 'object' &&
        p !== null &&
        typeof (p as PresetWire).id === 'string' &&
        typeof (p as PresetWire).name === 'string' &&
        typeof (p as PresetWire).baseURL === 'string' &&
        typeof (p as PresetWire).model === 'string',
    );
  } catch {
    return [];
  }
}

async function writePresets(presets: PresetWire[]): Promise<void> {
  await ensureDataDir();
  // 写到临时文件然后 rename,避免半截写入损坏 JSON
  const tmp = PRESETS_FILE + '.tmp';
  await fs.writeFile(tmp, JSON.stringify({ presets }, null, 2), 'utf-8');
  await fs.rename(tmp, PRESETS_FILE);
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

app.get('/api/presets', async (_req, res) => {
  const presets = await readPresets();
  res.json({ presets });
});

// ============================================================
// 对局录像:每盘游戏结束自动落盘到 backend/data/replays/<id>.json
// ============================================================
async function ensureReplaysDir() {
  await fs.mkdir(REPLAYS_DIR, { recursive: true });
}

interface ReplaySummary {
  id: string;
  startedAt: number;
  endedAt: number;
  winner: string;
  totalDays: number;
  roles: { id: number; role: string; survived: boolean }[];
}

app.get('/api/replays', async (_req, res) => {
  try {
    await ensureReplaysDir();
    const files = await fs.readdir(REPLAYS_DIR);
    const summaries: ReplaySummary[] = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const text = await fs.readFile(path.join(REPLAYS_DIR, f), 'utf-8');
        const data = JSON.parse(text);
        if (data?.summary) summaries.push(data.summary as ReplaySummary);
      } catch {
        // 单个文件坏掉不影响整体列表
      }
    }
    summaries.sort((a, b) => b.endedAt - a.endedAt);
    res.json({ replays: summaries });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get('/api/replays/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const text = await fs.readFile(path.join(REPLAYS_DIR, `${id}.json`), 'utf-8');
    res.type('application/json').send(text);
  } catch {
    res.status(404).json({ error: 'replay not found' });
  }
});

app.post('/api/replays', async (req: Request, res: Response) => {
  try {
    const body = req.body as { summary?: ReplaySummary; state?: unknown };
    if (!body?.summary?.id) {
      return res.status(400).json({ error: '需要 summary.id 字段' });
    }
    const id = body.summary.id.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) return res.status(400).json({ error: 'id 不能为空或非法字符' });
    await ensureReplaysDir();
    const file = path.join(REPLAYS_DIR, `${id}.json`);
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(body, null, 2), 'utf-8');
    await fs.rename(tmp, file);
    res.json({ ok: true, id });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.delete('/api/replays/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) return res.status(400).json({ error: 'invalid id' });
    await fs.unlink(path.join(REPLAYS_DIR, `${id}.json`)).catch(() => null);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/presets', async (req: Request, res: Response) => {
  const body = req.body as { presets?: unknown };
  if (!Array.isArray(body?.presets)) {
    return res.status(400).json({ error: '请求体格式应为 { "presets": [...] }' });
  }
  const sanitized: PresetWire[] = [];
  for (const raw of body.presets) {
    if (!raw || typeof raw !== 'object') {
      return res.status(400).json({ error: '预设项必须是对象' });
    }
    const p = raw as Record<string, unknown>;
    if (
      typeof p.id !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.baseURL !== 'string' ||
      typeof p.model !== 'string'
    ) {
      return res.status(400).json({ error: '每个预设至少需要 id / name / baseURL / model' });
    }
    sanitized.push({
      id: p.id,
      name: p.name,
      baseURL: p.baseURL,
      apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
      model: p.model,
    });
  }
  await writePresets(sanitized);
  res.json({ ok: true, count: sanitized.length });
});

// ============================================================
// LLM 转发代理
// ============================================================

interface ChatRequest {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  temperature?: number;
  response_format?: { type: 'json_object' } | { type: 'text' };
  max_tokens?: number;
  stream?: boolean;
}

// 推理模型(DeepSeek V4 / GLM / Kimi K2 等)会先输出几百~上千 reasoning_tokens
// 才到真正的 content。不限制 AI 思考/发言长度,给一个很高的默认值,确保任何长推理 +
// 长发言都不会被截断。前端通常会显式传 max_tokens(也是个很高的值)。
const DEFAULT_MAX_TOKENS = 16000;

// 上游 LLM "连接静默"超时(毫秒)。注意:这不是"总时长"上限。
// 流式时每收到一段字节就重置它 —— 只要模型还在持续吐字节(哪怕思考 3 分钟)就不杀,
// 只有连续 90 秒一个字节都收不到才判定连接死亡。非流式时它是一次性的硬上限。
const UPSTREAM_TIMEOUT_MS = 90_000;

app.post('/api/chat', async (req: Request, res: Response) => {
  const body = req.body as ChatRequest;

  let baseURL = (body.baseURL || process.env.LLM_BASE_URL || '').replace(/\/$/, '');
  const apiKey = body.apiKey || process.env.LLM_API_KEY || '';
  const model = body.model || process.env.LLM_MODEL || '';
  const wantStream = body.stream === true;

  if (!baseURL || !apiKey || !model) {
    return res.status(400).json({
      error: '缺少 LLM 配置: baseURL / apiKey / model 至少有一个为空',
    });
  }

  // 智能拼接 chat/completions：兼容 /v1、/v4（智谱）、/v1beta/openai（Gemini）及已含 /chat/completions 的地址
  let url: string;
  if (baseURL.endsWith('/chat/completions')) {
    url = baseURL;
  } else if (/\/v\d+(?:beta)?(?:\/openai)?$/i.test(baseURL)) {
    url = `${baseURL}/chat/completions`;
  } else {
    url = `${baseURL}/v1/chat/completions`;
  }
  const controller = new AbortController();
  // 静默计时器:收到字节就重置,90 秒无字节才中断。流式管道里每块都会调 resetTimer()。
  let timer: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  };

  try {
    const upstream = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: body.messages,
        temperature: body.temperature ?? 0.8,
        response_format: body.response_format,
        max_tokens: body.max_tokens ?? DEFAULT_MAX_TOKENS,
        stream: wantStream,
      }),
      signal: controller.signal,
    });

    // ─── 非流式:一把读完原样转发 ───
    if (!wantStream) {
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
      return;
    }

    // ─── 流式:把上游 SSE 字节流直接 pipe 给前端 ───
    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text();
      res.status(upstream.status).type('application/json').send(errText);
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // 反向代理别缓冲

    const reader = upstream.body.getReader();
    let completed = false;

    // 客户端(前端)中途挂断时,立刻中断上游 fetch。
    // ⚠️ 不这么做的后果:前端抢到首字节就 reader.cancel() 提前关闭(比如"一键测速"),
    // 上游这条 SSE 才读了一半,undici 会把这条"半截"keep-alive 连接当好连接放回池子,
    // 下一个请求复用它 → fetch 直接抛错 → 502。16 个模型连测就会把整个连接池全毒死,
    // 表现就是"所有模型一起 HTTP 502"。abort 会让 undici 直接销毁这条脏连接,不回池。
    res.on('close', () => {
      if (!completed) controller.abort();
    });

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          break;
        }
        if (value && value.length > 0) {
          resetTimer(); // 模型还在吐字节 → 续命,绝不因"想得久"切断长推理
          res.write(Buffer.from(value));
        }
      }
    } catch (e) {
      // 客户端断开连接 / 上游中断都到这里,不抛错
      console.warn('[stream] pipe interrupted:', e instanceof Error ? e.message : e);
    } finally {
      // 没正常读完就提前退出(客户端挂断/超时/出错)→ 主动拆掉上游连接,
      // 绝不把半截连接留回 keep-alive 池毒害后续请求。
      if (!completed) {
        await reader.cancel().catch(() => {});
        controller.abort();
      }
      if (!res.writableEnded) res.end();
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const msg = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      res.status(isAbort ? 504 : 502).json({
        error: isAbort
          ? `上游 LLM 请求超时(${UPSTREAM_TIMEOUT_MS / 1000}s) — 模型可能在长推理,或者网络慢`
          : '上游 LLM 请求失败',
        detail: msg,
      });
    } else {
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
});

export interface StartServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  staticDir?: string;
}

export async function startServer(options: StartServerOptions = {}): Promise<{
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}> {
  await configureDispatcher();

  if (options.dataDir) {
    DATA_DIR = options.dataDir;
    PRESETS_FILE = path.join(DATA_DIR, 'llm-presets.json');
    REPLAYS_DIR = path.join(DATA_DIR, 'replays');
  }

  if (options.staticDir) {
    const staticDir = options.staticDir;
    app.use(express.static(staticDir));
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? '127.0.0.1';

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`[backend] LLM proxy listening on http://${host}:${actualPort}`);
      console.log(`[backend] presets file: ${PRESETS_FILE}`);
      resolve({
        server,
        port: actualPort,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
    server.on('error', reject);
  });
}

if (process.env.WEREWOLF_EMBEDDED !== '1') {
  startServer().catch((err) => {
    console.error('[backend] failed to start:', err);
    process.exit(1);
  });
}
