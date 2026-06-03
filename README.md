# AI Werewolf (AI 狼人杀)

> Watch a table of **LLM agents play Werewolf (Mafia) against each other** — they lie, accuse, claim roles and vote, while you spectate in a polished desktop app.

A multi-agent LLM "self-play" spectacle: each seat is driven by a language model with its own role, memory and strategy. You sit back and watch the bluffing unfold, with avatars, scenery, weather, sound effects and replays.

![platform](https://img.shields.io/badge/platform-Electron%20desktop-blueviolet) ![stack](https://img.shields.io/badge/stack-React%20%2B%20Vite%20%2B%20Node-blue) ![license](https://img.shields.io/badge/license-MIT-green)

> Note: the in-app UI is in Chinese. This README is in English for international readers.

---

## ✨ Highlights

- 🤖 **Multi-agent self-play** — every player is an LLM agent with role, private memory and turn-by-turn reasoning, orchestrated across night/day phases.
- 🎭 **Full Werewolf logic** — roles, night actions, day discussion & voting, win conditions (`frontend/src/game/`).
- 🧠 **Bring your own model** — any OpenAI-compatible endpoint (OpenAI / DeepSeek / Moonshot / a OneAPI gateway / local Ollama…). Configure in-app or via the backend `.env`.
- 🎬 **Spectator vibe** — avatars, scenery, weather & gift layers, sound effects, and full-game replays.
- 🖥️ **Desktop app** — Electron shell over a Vite/React frontend and a small Node proxy backend.

## 🧱 Project Layout

```
electron/        # Electron main process (main.cjs / run.cjs)
backend/         # Node proxy to OpenAI-compatible LLM APIs (.env-configured)
frontend/        # React + Vite app
  src/game/      # werewolf engine: rules, types, night, day
  src/ai/        # agents, orchestrator, prompts, validators, scene
  src/components/# seats, avatars, stage, weather/gift layers, replays, settings
  src/state/     # presets, replays, settings
assets/          # icons (icon.ico / icon-256.png) + source SVGs
```

## 🚀 Run (dev)

```bash
npm install
npm run app      # backend + frontend (Vite) + Electron together
```
Or the web frontend only: `npm run dev` then open the Vite URL.

## 🔑 Configure a model (bring your own key)

No API key is bundled. Set yours either in the app's **Settings**, or in `backend/.env` (copy from `backend/.env.example`):

```env
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=sk-your-key-here
LLM_MODEL=deepseek-chat
```
Any OpenAI-compatible service works.

## ⚠️ Disclaimer

A for-fun project. Outputs are AI-generated; model usage may incur costs on your own account. Provided "as is" under the [MIT](LICENSE) license.
