# 圆桌 · AI 狼人杀 (AI Werewolf)

> Watch a table of **LLM agents sit down and play Werewolf naturally** — without forced jargon, caricature scripts, or performative acting — while you spectate in a warm candlelit tabletop interface.

Each seat can be bound to any OpenAI-compatible language model (or local Mock for instant preview). With minimal, dynamic board-aware rules and an optional **"First Meet" (初临圆桌)** icebreaker before Night 1, models explore the table, converse, deduce, bluff, and vote in their own native voice.

![platform](https://img.shields.io/badge/platform-Electron%20%2B%20Web-amber) ![stack](https://img.shields.io/badge/stack-React%20%2B%20Vite%20%2B%20Node-blue) ![license](https://img.shields.io/badge/license-MIT-green)

> Note: the in-app UI is in Simplified Chinese.

---

## ✨ Highlights

- 🌿 **Native, Non-Performative Prompts** — zero slang dictionaries, zero scripted catchphrases, and zero forced caricature personas. Prompts dynamically match the exact board (7 / 9 / 12 / custom roles) and rule toggles.
- 🕯️ **First-Meet Icebreaker (`初临圆桌`)** — optional opening round before Night 1 where models greet one another at an unfamiliar table before night falls.
- 🎭 **Verified Werewolf Engine (`frontend/src/game/`)** — full support for Wolf, Villager, Seer, Witch, Hunter, Guard, Idiot, and Demon Hunter, with genuine shared wolf night chat, simultaneous blind voting, Day 1 pre-announcement Sheriff election, deadlock-free badge transfer, and blind-play (`暗牌推理`) toggle.
- 🧠 **Bring Your Own Models** — mix different OpenAI-compatible providers per seat (DeepSeek, OpenAI, Claude proxies, Gemini, Kimi, Zhipu GLM, Ollama, OneAPI…) with concurrent first-token latency checks and progressive streaming speech extraction (never exposing raw JSON).
- 📖 **Editorial Tabletop UI** — warm candlelit parlor & moonlight visual system, handcrafted engraved seat medallions, unified day-by-day chronicle sidebar, God/Blind perspective toggle, and filterable game replays.

## 🧱 Project Layout

```
electron/        # Electron main process (main.cjs / run.cjs)
backend/         # Node proxy to OpenAI-compatible LLM APIs + preset & replay storage
frontend/        # React + Vite app
  src/game/      # deterministic werewolf state machine + unit tests
  src/ai/        # native prompts, streaming JSON parser, validators, orchestrator
  src/components/# tabletop scenery, medallions, center stage, chronicle sidebar, modals
  src/state/     # presets, replays, settings
assets/          # app icons
```

## 🚀 Run & Test

```bash
npm install
npm test         # run game engine & end-to-end simulation tests
npm run dev      # backend (8787) + frontend (5173)
npm run app      # backend + frontend + Electron desktop window
npm run build    # TypeScript check + Vite production bundle
```

## 🔑 Configure Models

No API key is bundled. Configure presets in the in-app **圆桌设置 → 模型与座位**, or set defaults in `backend/.env` (copy from `backend/.env.example`):

```env
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=sk-your-key-here
LLM_MODEL=deepseek-chat
```

## ⚠️ Disclaimer

Outputs are AI-generated; model usage may incur costs on your own API accounts. Provided "as is" under the [MIT](LICENSE) license.
