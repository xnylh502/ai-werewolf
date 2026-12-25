import type { CSSProperties } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createInitialState, startGame } from './game/engine';
import { NINE_PLAYER_ROLES, SEVEN_PLAYER_ROLES, TWELVE_PLAYER_ROLES } from './game/rules';
import type { GameState, Phase, PrivateThought, PublicEvent } from './game/types';
import { PHASE_LABEL } from './game/types';
import { advanceOneStep, type LLMResolver } from './ai/orchestrator';
import { PlayerSeat } from './components/PlayerSeat';
import { CenterStage } from './components/CenterStage';
import { Sidebar } from './components/Sidebar';
import { SettingsModal } from './components/SettingsModal';
import { HistoryModal } from './components/HistoryModal';
import { PlayerProfile } from './components/PlayerProfile';
import { Scenery } from './components/Scenery';
import { ActionLayer } from './components/ActionLayer';
import { loadSettings, MOCK_ASSIGNMENT, useSettings, type AppSettings } from './state/settings';
import { usePresets } from './state/presets';
import { buildSummary, saveReplay } from './state/replays';
import { playSfx, preloadSfx, setSfxEnabled, setSfxVolume, type SfxName } from './audio/sfx';
import './App.css';

function buildInitialGameFromSettings(s: AppSettings): GameState {
  const roles =
    s.useCustomRoles && s.customRoles.length >= 3
      ? s.customRoles
      : s.gameSize === 9
        ? NINE_PLAYER_ROLES
        : s.gameSize === 12
          ? TWELVE_PLAYER_ROLES
          : SEVEN_PLAYER_ROLES;

  return createInitialState(roles, s.personalityAssignments, {
    enableFirstMeet: s.enableFirstMeet,
    enableSheriff: s.enableSheriff,
    revealRoleOnDeath: s.revealRoleOnDeath,
  });
}

export function App() {
  const [settings, patchSettings] = useSettings();
  const presetsApi = usePresets();

  const [state, setState] = useState<GameState>(() => buildInitialGameFromSettings(loadSettings()));
  const [running, setRunning] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const [gameStartedAt, setGameStartedAt] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [streaming, setStreaming] = useState<{
    playerId: number;
    reasoning: string;
    content: string;
    startedAt: number;
  } | null>(null);

  const [parallelStatus, setParallelStatus] = useState<{
    label: string;
    completed: number;
    total: number;
  } | null>(null);

  const savedReplayRef = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const speakingId = currentSpeakerId(state, running);
  const thinkingIds = currentThinkingIds(state, running);
  const voteMap = state.day_state.votes ?? {};

  // 准确计算每名玩家收到的票数（含警长 1.5 票权）
  const voteCountMap = useMemo(() => {
    const m: Record<number, number> = {};
    const showVotes =
      state.phase === 'day_vote' ||
      state.phase === 'day_vote_pk' ||
      state.phase === 'day_last_words_vote';
    if (showVotes) {
      for (const [voterStr, targetId] of Object.entries(voteMap)) {
        if (targetId == null) continue;
        const weight = state.sheriffId === Number(voterStr) ? 1.5 : 1;
        m[targetId] = (m[targetId] ?? 0) + weight;
      }
    }
    return m;
  }, [voteMap, state.phase, state.sheriffId]);

  const resolve: LLMResolver = useCallback(
    (playerId: number) => {
      const presetId = settings.playerAssignments[playerId];
      if (!presetId || presetId === MOCK_ASSIGNMENT) return null;
      const p = presetsApi.presets.find((pp) => pp.id === presetId);
      if (!p || !p.apiKey || !p.baseURL || !p.model) return null;
      return { baseURL: p.baseURL, apiKey: p.apiKey, model: p.model };
    },
    [settings.playerAssignments, presetsApi.presets],
  );

  const presetLabelOf = useCallback(
    (playerId: number): string | undefined => {
      const presetId = settings.playerAssignments[playerId];
      if (!presetId || presetId === MOCK_ASSIGNMENT) return 'Mock';
      const p = presetsApi.presets.find((pp) => pp.id === presetId);
      return p?.name ?? '未配置';
    },
    [settings.playerAssignments, presetsApi.presets],
  );

  const step = useCallback(async () => {
    if (running) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const next = await advanceOneStep(stateRef.current, resolve, {
        onProgress: (partial) => setState(partial),
        onParallelStatus: (info) => setParallelStatus(info),
        onStream: (ev) => {
          if (ev.type === 'start') {
            setStreaming({
              playerId: ev.playerId,
              reasoning: '',
              content: '',
              startedAt: Date.now(),
            });
          } else if (ev.type === 'reasoning') {
            setStreaming((s) =>
              s && s.playerId === ev.playerId
                ? { ...s, reasoning: s.reasoning + ev.delta }
                : {
                    playerId: ev.playerId,
                    reasoning: ev.delta,
                    content: '',
                    startedAt: s?.startedAt ?? Date.now(),
                  },
            );
          } else if (ev.type === 'content') {
            setStreaming((s) =>
              s && s.playerId === ev.playerId
                ? { ...s, content: s.content + ev.delta }
                : {
                    playerId: ev.playerId,
                    reasoning: '',
                    content: ev.delta,
                    startedAt: s?.startedAt ?? Date.now(),
                  },
            );
          } else if (ev.type === 'end') {
            setStreaming((s) => (s && s.playerId === ev.playerId ? null : s));
          }
        },
      });
      setState(next);
    } catch (err) {
      console.error(err);
      setAutoPlay(false);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      setStreaming(null);
      setParallelStatus(null);
    }
  }, [running, resolve]);

  // 自动推进
  useEffect(() => {
    if (!autoPlay || running) return;
    if (state.phase === 'lobby' || state.phase === 'game_over') return;
    const id = window.setTimeout(() => {
      void step();
    }, settings.autoPlaySpeedMs);
    return () => window.clearTimeout(id);
  }, [autoPlay, running, state, settings.autoPlaySpeedMs, step]);

  function saveInterruptedGame(keepAlive = false) {
    const s = stateRef.current;
    if (gameStartedAt && s.phase !== 'lobby' && !s.winner && !savedReplayRef.current) {
      savedReplayRef.current = true;
      const summary = buildSummary(s, gameStartedAt, true);
      void saveReplay(summary, s, keepAlive);
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }

  function begin() {
    setErrorMsg(null);
    setState((s) => startGame(s));
    setGameStartedAt(Date.now());
    savedReplayRef.current = false;
  }

  function restart() {
    setAutoPlay(false);
    setErrorMsg(null);
    saveInterruptedGame();
    setState(buildInitialGameFromSettings(settings));
    setGameStartedAt(null);
    savedReplayRef.current = false;
    setSettingsOpen(false);
    setSelectedPlayerId(null);
  }

  // 对局结束自动存档
  useEffect(() => {
    if (state.winner && !savedReplayRef.current && gameStartedAt) {
      savedReplayRef.current = true;
      const summary = buildSummary(state, gameStartedAt);
      void saveReplay(summary, state);
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }, [state, gameStartedAt]);

  // 崩溃/刷新中断补档
  useEffect(() => {
    const raw = localStorage.getItem('ai-werewolf.active-game');
    if (!raw) return;
    try {
      const { state: savedState, gameStartedAt: savedStartedAt } = JSON.parse(raw);
      if (savedState && savedStartedAt) {
        const summary = buildSummary(savedState, savedStartedAt, true);
        void saveReplay(summary, savedState).then((ok) => {
          if (ok) localStorage.removeItem('ai-werewolf.active-game');
        });
      }
    } catch {
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }, []);

  useEffect(() => {
    if (gameStartedAt && state.phase !== 'lobby' && !state.winner) {
      try {
        localStorage.setItem('ai-werewolf.active-game', JSON.stringify({ state, gameStartedAt }));
      } catch {
        /* ignore */
      }
    } else if (state.winner) {
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }, [state, gameStartedAt]);

  useEffect(() => {
    function handleBeforeUnload() {
      saveInterruptedGame(true);
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameStartedAt]);

  // 音效同步与事件音
  useEffect(() => {
    setSfxEnabled(settings.soundEnabled);
    setSfxVolume(settings.soundVolume);
  }, [settings.soundEnabled, settings.soundVolume]);

  const sfxPreloadedRef = useRef(false);
  useEffect(() => {
    const unlock = () => {
      if (sfxPreloadedRef.current) return;
      sfxPreloadedRef.current = true;
      preloadSfx();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const lastPhaseRef = useRef<Phase>(state.phase);
  useEffect(() => {
    if (state.phase === lastPhaseRef.current) return;
    lastPhaseRef.current = state.phase;
    const s = phaseToSfx(state.phase);
    if (s) playSfx(s);
  }, [state.phase]);

  const lastLogLenRef = useRef(state.publicLog.length);
  useEffect(() => {
    const log = state.publicLog;
    if (log.length <= lastLogLenRef.current) {
      lastLogLenRef.current = log.length;
      return;
    }
    const fresh = log.slice(lastLogLenRef.current);
    lastLogLenRef.current = log.length;
    const played = new Set<SfxName>();
    for (const e of fresh) {
      const s = eventToSfx(e);
      if (s && !played.has(s)) {
        played.add(s);
        playSfx(s);
      }
    }
  }, [state.publicLog]);

  const latestThoughtByPlayer = useMemo(() => {
    const m = new Map<number, PrivateThought>();
    for (const t of state.privateLog) {
      if (t.action?.startsWith('⚠️')) continue;
      m.set(t.playerId, t);
    }
    return m;
  }, [state.privateLog]);

  const isCompactTable = state.players.length >= 10;
  const aliveCount = state.players.filter((p) => p.alive).length;

  return (
    <div className={`app phase-${state.phase}`}>
      <header className="topbar">
        <div className="topbar__brand">
          <span className="topbar__mark" aria-hidden>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="12" cy="12" r="4.5" stroke="currentColor" strokeWidth="1.2" opacity="0.65" />
              <circle cx="12" cy="12" r="1.4" fill="currentColor" />
            </svg>
          </span>
          <div>
            <h1 className="topbar__title">圆桌 · AI 狼人杀</h1>
            <div className="topbar__meta">
              <span>{state.players.length} 人局</span>
              <span>·</span>
              <span>在场 {aliveCount} 人</span>
              <span>·</span>
              <span>{settings.godMode ? '上帝视角' : '盲看推理'}</span>
            </div>
          </div>
        </div>

        <div className="topbar__status">
          <span className={`topbar__dot ${running ? 'is-active' : ''}`} />
          <span className="topbar__phase">
            {state.day === 0 ? '序幕' : `第 ${state.day} 天`} · {PHASE_LABEL[state.phase]}
          </span>
        </div>

        <div className="topbar__controls">
          {state.phase === 'lobby' ? (
            <button type="button" className="primary" onClick={begin}>
              开始对局
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void step()}
                disabled={running || state.phase === 'game_over'}
              >
                推进一步
              </button>
              <button
                type="button"
                className={autoPlay ? 'primary' : ''}
                disabled={state.phase === 'game_over'}
                onClick={() => setAutoPlay((a) => !a)}
              >
                {autoPlay ? '暂停自动' : '自动推进'}
              </button>
            </>
          )}

          <div className="topbar__divider" />

          <button
            type="button"
            className={`ghost topbar__pill ${settings.godMode ? 'is-on' : ''}`}
            title="切换上帝视角 / 盲看视角"
            onClick={() => patchSettings({ godMode: !settings.godMode })}
          >
            {settings.godMode ? '上帝视角' : '盲看模式'}
          </button>

          <button
            type="button"
            className="ghost topbar__icon"
            title={settings.soundEnabled ? '关闭音效' : '开启音效'}
            aria-label={settings.soundEnabled ? '关闭音效' : '开启音效'}
            onClick={() => patchSettings({ soundEnabled: !settings.soundEnabled })}
          >
            {settings.soundEnabled ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="ghost topbar__icon"
            title="历史对局复盘"
            aria-label="历史对局复盘"
            onClick={() => setHistoryOpen(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
          </button>

          <button
            type="button"
            className="ghost topbar__icon"
            title="圆桌设置"
            aria-label="圆桌设置"
            onClick={() => setSettingsOpen(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z" />
            </svg>
          </button>
        </div>
      </header>

      {errorMsg && (
        <div className="error-toast" role="alert">
          <span className="error-toast__msg">{errorMsg}</span>
          <div className="error-toast__actions">
            <button type="button" className="primary" onClick={() => void step()}>
              重试当前步
            </button>
            <button type="button" className="ghost" onClick={() => setErrorMsg(null)}>
              关闭
            </button>
          </div>
        </div>
      )}

      <main className="app__main">
        <section className="table-stage" aria-label="狼人杀圆桌">
          <Scenery phase={state.phase} />
          <div className={`table-ring ${isCompactTable ? 'table-ring--compact' : ''}`}>
            <ActionLayer state={state} godMode={settings.godMode} />
            <CenterStage
              state={state}
              running={running}
              godMode={settings.godMode}
              streaming={streaming}
              parallelStatus={parallelStatus}
              onStart={begin}
              onRestart={restart}
            />

            {state.players.map((p, i) => {
              const angle = (i / state.players.length) * Math.PI * 2 - Math.PI / 2;
              const radiusPct = 41;
              const leftPct = 50 + Math.cos(angle) * radiusPct;
              const topPct = 50 + Math.sin(angle) * radiusPct;
              const seatStyle: CSSProperties = {
                left: `${leftPct}%`,
                top: `${topPct}%`,
              };
              const showVoteArrow =
                state.phase === 'day_vote' ||
                state.phase === 'day_vote_pk' ||
                state.phase === 'day_last_words_vote';
              return (
                <PlayerSeat
                  key={p.id}
                  player={p}
                  latestThought={latestThoughtByPlayer.get(p.id)}
                  godMode={settings.godMode}
                  revealRoleOnDeath={state.options.revealRoleOnDeath}
                  showBubble={settings.showThoughtBubbles}
                  compact={isCompactTable}
                  speaking={speakingId === p.id}
                  thinking={thinkingIds.has(p.id)}
                  marked={settings.godMode && state.phase.startsWith('night') && state.night.wolfKillTargetId === p.id}
                  voteTargetId={showVoteArrow ? (voteMap[p.id] ?? undefined) : undefined}
                  voteCount={voteCountMap[p.id]}
                  presetLabel={presetLabelOf(p.id)}
                  style={seatStyle}
                  onClick={setSelectedPlayerId}
                />
              );
            })}
          </div>
        </section>

        <Sidebar
          state={state}
          godMode={settings.godMode}
          open={sidebarOpen}
          onToggle={() => setSidebarOpen((o) => !o)}
          onSelectPlayer={setSelectedPlayerId}
        />
      </main>

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        presetsApi={presetsApi}
        onChange={patchSettings}
        onClose={() => setSettingsOpen(false)}
        onRestart={restart}
      />

      <HistoryModal open={historyOpen} onClose={() => setHistoryOpen(false)} />

      <PlayerProfile
        state={state}
        selectedId={selectedPlayerId}
        godMode={settings.godMode}
        presetLabel={selectedPlayerId !== null ? presetLabelOf(selectedPlayerId) : undefined}
        onClose={() => setSelectedPlayerId(null)}
      />
    </div>
  );
}

// ============================================================
// 音效映射与当前活跃座位推导
// ============================================================
function phaseToSfx(phase: Phase): SfxName | null {
  switch (phase) {
    case 'night_wolf':
      return 'wolf';
    case 'night_seer':
      return 'seer';
    case 'night_guard':
      return 'guard';
    case 'night_witch':
      return 'witch';
    case 'night_demon_hunter':
      return 'demonhunter';
    case 'day_announce':
      return 'day';
    case 'day_sheriff_decide':
      return 'sheriff';
    default:
      return null;
  }
}

function eventToSfx(e: PublicEvent): SfxName | null {
  switch (e.kind) {
    case 'announce_death':
      return 'death';
    case 'no_death':
      return 'safe';
    case 'vote_result':
      return 'voteresult';
    case 'hunter_shot':
      return 'hunter';
    case 'last_words':
      return 'lastwords';
    case 'speech':
      return 'speech';
    case 'game_over':
      return e.text.includes('狼') ? 'lose' : 'win';
    default:
      return null;
  }
}

function currentSpeakerId(state: GameState, running: boolean): number | undefined {
  if (state.phase === 'day_last_words_vote') {
    return state.day_state.pendingExecuteId ?? state.day_state.pendingHunterShooterId;
  }
  if (state.phase === 'day_hunter_shoot') {
    return state.day_state.pendingHunterShooterId;
  }
  if (state.phase === 'day_sheriff_assign') {
    return state.sheriffId;
  }

  const speakingPhases: Phase[] = [
    'day_intro',
    'day_speech',
    'day_pk_speech',
    'day_sheriff_speech',
    'day_last_words_night',
  ];
  if (!speakingPhases.includes(state.phase)) {
    return undefined;
  }

  if (running) {
    if (state.phase === 'day_last_words_night') {
      const fresh = state.players.filter((p) => !p.alive && p.deathDay === state.day);
      const said = new Set(
        state.publicLog
          .filter((e) => e.kind === 'last_words' && e.day === state.day)
          .map((e) => e.speakerId),
      );
      return fresh.find((p) => !said.has(p.id))?.id;
    }
    return state.day_state.speechOrder[0];
  }

  // 非运行态仅高亮当前阶段内刚刚发完言的那一位，绝不把上一阶段的高亮残留到夜晚或投票
  for (let i = state.publicLog.length - 1; i >= 0; i--) {
    const e = state.publicLog[i];
    if (e.day !== state.day || e.phase !== state.phase) break;
    if ((e.kind === 'speech' || e.kind === 'last_words') && e.speakerId !== undefined) {
      return e.speakerId;
    }
  }
  return undefined;
}

function currentThinkingIds(state: GameState, running: boolean): Set<number> {
  const s = new Set<number>();
  if (!running) return s;

  switch (state.phase) {
    case 'night_wolf':
      state.players.filter((p) => p.alive && p.role === 'wolf').forEach((p) => s.add(p.id));
      break;
    case 'night_seer':
      state.players.filter((p) => p.alive && p.role === 'seer').forEach((p) => s.add(p.id));
      break;
    case 'night_guard':
      state.players.filter((p) => p.alive && p.role === 'guard').forEach((p) => s.add(p.id));
      break;
    case 'night_witch':
      state.players.filter((p) => p.alive && p.role === 'witch').forEach((p) => s.add(p.id));
      break;
    case 'night_demon_hunter':
      state.players.filter((p) => p.alive && p.role === 'demon_hunter').forEach((p) => s.add(p.id));
      break;
    case 'day_vote':
    case 'day_vote_pk':
    case 'day_sheriff_decide':
    case 'day_sheriff_vote':
      state.players.filter((p) => p.alive).forEach((p) => s.add(p.id));
      break;
    default:
      break;
  }
  return s;
}
