import type { CSSProperties } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createInitialState, startGame, pushPrivate } from './game/engine';
import { SEVEN_PLAYER_ROLES, NINE_PLAYER_ROLES, TWELVE_PLAYER_ROLES } from './game/rules';
import type { GameState, PrivateThought, Player } from './game/types';
import { advanceOneStep, type LLMResolver } from './ai/orchestrator';
import { buildSystemPrompt, SCHEMA } from './ai/prompts';
import { PlayerSeat } from './components/PlayerSeat';
import { CenterStage } from './components/CenterStage';
import { Sidebar } from './components/Sidebar';
import { SettingsModal } from './components/SettingsModal';
import { HistoryModal } from './components/HistoryModal';
import { PlayerProfile } from './components/PlayerProfile';
import { Scenery } from './components/Scenery';
import { ActionLayer } from './components/ActionLayer';
import { WeatherLayer } from './components/WeatherLayer';
import { GiftLayer, type FlyingGift } from './components/GiftLayer';
import { useSettings, MOCK_ASSIGNMENT } from './state/settings';
import { usePresets } from './state/presets';
import { buildSummary, saveReplay } from './state/replays';
import { playSfx, preloadSfx, setSfxEnabled, setSfxVolume, type SfxName } from './audio/sfx';
import type { Phase, PublicEvent } from './game/types';
import './App.css';

export function App() {
  const [state, setState] = useState<GameState>(() => {
    try {
      const raw = localStorage.getItem('ai-werewolf.settings.v3');
      if (raw) {
        const parsed = JSON.parse(raw);
        const personalityMap = parsed?.personalityAssignments;
        if (parsed?.useCustomRoles && parsed?.customRoles && parsed?.customRoles.length > 0) {
          return createInitialState(parsed.customRoles, personalityMap);
        }
        if (parsed?.gameSize === 9) return createInitialState(NINE_PLAYER_ROLES, personalityMap);
        if (parsed?.gameSize === 12) return createInitialState(TWELVE_PLAYER_ROLES, personalityMap);
        return createInitialState(SEVEN_PLAYER_ROLES, personalityMap);
      }
    } catch {}
    return createInitialState(SEVEN_PLAYER_ROLES);
  });
  const [running, setRunning] = useState(false);
  const [autoPlay, setAutoPlay] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const [gameStartedAt, setGameStartedAt] = useState<number | null>(null);

  // 流式"脱口"状态:当前哪个 AI 正在输出、已累积的 reasoning 文本
  // startedAt:这次连接建立的时刻,用于在 UI 上显示"已等待 N 秒"的心跳,
  // 即使模型还没吐第一个字,你也能看到计时在走、连接还活着。
  const [streaming, setStreaming] = useState<{
    playerId: number;
    reasoning: string;
    content: string;
    startedAt: number;
  } | null>(null);
  const [errorBanner, setErrorBanner] = useState<{ message: string; visible: boolean } | null>(null);
  const savedReplayRef = useRef(false);
  const [settings, patchSettings] = useSettings();
  const presetsApi = usePresets();

  const [roamingOffsets, setRoamingOffsets] = useState<Record<number, { x: number; y: number }>>({});
  const [umbrellaStates, setUmbrellaStates] = useState<Record<number, boolean>>({});
  const [ambientWhispers, setAmbientWhispers] = useState<Record<number, { text: string; thinking: string }>>({});
  const [roamDecisions, setRoamDecisions] = useState<Record<number, boolean>>({});
  const [flyingGifts, setFlyingGifts] = useState<FlyingGift[]>([]);
  const [giftStats, setGiftStats] = useState<Record<number, { flowers: number; eggs: number }>>({});
  const [recentGiftsReceived, setRecentGiftsReceived] = useState<Record<number, { fromId: number; type: 'flower' | 'egg' }[]>>({});
  const [hitEffects, setHitEffects] = useState<Record<number, 'flower' | 'egg' | null>>({});

  const speakingId = currentSpeakerId(state, running);
  const thinkingIds = currentThinkingIds(state, running);
  const voteMap = state.day_state.votes ?? {};

  // 票数统计:目标 -> 收到几票
  const voteCountMap = useMemo(() => {
    const m: Record<number, number> = {};
    if (state.phase === 'day_vote' || state.phase === 'day_vote_pk') {
      for (const t of Object.values(voteMap)) {
        if (t != null) m[t] = (m[t] ?? 0) + 1;
      }
    }
    return m;
  }, [voteMap, state.phase]);

  const stateRef = useRef(state);
  stateRef.current = state;

  // 把"座位号 -> LLM 配置"包成 resolver,传给 orchestrator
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

  // 把"座位号 -> 显示名"也准备好,用于座位徽章
  const presetLabelOf = useCallback(
    (playerId: number): string | undefined => {
      const presetId = settings.playerAssignments[playerId];
      if (!presetId || presetId === MOCK_ASSIGNMENT) return 'Mock';
      const p = presetsApi.presets.find((pp) => pp.id === presetId);
      return p?.name ?? '?';
    },
    [settings.playerAssignments, presetsApi.presets],
  );

  async function step() {
    if (running) return;
    setRunning(true);
    try {
      // 拼装感知层快照:把天气/雨伞/礼物/漫游/投票计数都打包给 AI,让他能"看见"
      const ambient = {
        weather: settingsRef.current.weather,
        umbrellaStates,
        roamingDecisions: roamDecisionsRef.current,
        giftStats,
        recentGiftsReceived: recentGiftsReceivedRef.current,
        voteCounts: voteCountMap,
      };
      const next = await advanceOneStep(stateRef.current, resolve, {
        ambient,
        onProgress: (partial) => setState(partial),
        onStream: (ev) => {
          // 把每个 SSE 块拼进当前"脱口"缓冲,UI 就能逐字看到 AI 的思考
          if (ev.type === 'start') {
            setStreaming({ playerId: ev.playerId, reasoning: '', content: '', startedAt: Date.now() });
          } else if (ev.type === 'reasoning') {
            setStreaming((s) =>
              s && s.playerId === ev.playerId
                ? { ...s, reasoning: s.reasoning + ev.delta }
                : { playerId: ev.playerId, reasoning: ev.delta, content: '', startedAt: s?.startedAt ?? Date.now() },
            );
          } else if (ev.type === 'content') {
            setStreaming((s) =>
              s && s.playerId === ev.playerId
                ? { ...s, content: s.content + ev.delta }
                : { playerId: ev.playerId, reasoning: '', content: ev.delta, startedAt: s?.startedAt ?? Date.now() },
            );
          } else if (ev.type === 'end') {
            // 短延迟保留一下,让用户看到最后几个字,再清掉
            setTimeout(() => {
              setStreaming((s) => (s && s.playerId === ev.playerId ? null : s));
            }, 350);
          }
        },
      });
      setState(next);
    } catch (err) {
      console.error(err);
      setErrorBanner({
        message: err instanceof Error ? err.message : String(err),
        visible: true,
      });
      setAutoPlay(false);
      // 5秒后彻底完全卸载消失，不留任何 DOM 残余！
      setTimeout(() => {
        setErrorBanner(null);
      }, 5000);
    } finally {
      setRunning(false);
      setStreaming(null);
    }
  }

  // 自动推进
  useEffect(() => {
    if (!autoPlay || running) return;
    if (state.phase === 'lobby' || state.phase === 'game_over') return;
    const id = setTimeout(step, settings.autoPlaySpeedMs);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlay, running, state, settings.autoPlaySpeedMs]);

  // 保存中断对局的通用逻辑
  function saveInterruptedGame(keepAlive = false) {
    const s = stateRef.current;
    // 只有已经开始且未结束且未存过的对局才保存
    if (gameStartedAt && s.phase !== 'lobby' && !s.winner && !savedReplayRef.current) {
      savedReplayRef.current = true;
      const summary = buildSummary(s, gameStartedAt, true);
      void saveReplay(summary, s, keepAlive);
      // 清空本地暂存
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }

  function restart() {
    setAutoPlay(false);
    // 中断存档：重新开局前保存当前未完成的对局
    saveInterruptedGame();
    
    let roles;
    if (settings.useCustomRoles && settings.customRoles && settings.customRoles.length > 0) {
      roles = settings.customRoles;
    } else {
      const size = settings.gameSize ?? 7;
      roles = size === 9 ? NINE_PLAYER_ROLES : size === 12 ? TWELVE_PLAYER_ROLES : SEVEN_PLAYER_ROLES;
    }

    setState(createInitialState(roles, settings.personalityAssignments));
    setGameStartedAt(null);
    savedReplayRef.current = false;
    setSettingsOpen(false);

    // 主动清空天气与漫游相关状态
    setRoamingOffsets({});
    setRoamDecisions({});
    setUmbrellaStates({});
    setAmbientWhispers({});
    setFlyingGifts([]);
    setGiftStats({});
    setRecentGiftsReceived({});
    setHitEffects({});
  }

  function begin() {
    setState((s) => startGame(s));
    setGameStartedAt(Date.now());
    savedReplayRef.current = false;
  }

  // 游戏结束 → 自动存档(只存一次)
  useEffect(() => {
    if (state.winner && !savedReplayRef.current && gameStartedAt) {
      savedReplayRef.current = true;
      const summary = buildSummary(state, gameStartedAt);
      void saveReplay(summary, state);
      // 成功结束，删除暂存
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }, [state, gameStartedAt]);

  // 组件加载时补发上次由于强制关闭/崩溃未被成功发往后端的对局
  useEffect(() => {
    const raw = localStorage.getItem('ai-werewolf.active-game');
    if (raw) {
      try {
        const { state: savedState, gameStartedAt: savedStartedAt } = JSON.parse(raw);
        if (savedState && savedStartedAt) {
          const summary = buildSummary(savedState, savedStartedAt, true);
          saveReplay(summary, savedState).then((ok) => {
            if (ok) {
              localStorage.removeItem('ai-werewolf.active-game');
            }
          });
        }
      } catch (e) {
        console.error('Failed to parse active game cache:', e);
      }
    }
  }, []);

  // 当 state 或 gameStartedAt 改变时，在本地暂存活跃中的游戏进程（双保险）
  useEffect(() => {
    if (gameStartedAt && state.phase !== 'lobby' && !state.winner) {
      localStorage.setItem(
        'ai-werewolf.active-game',
        JSON.stringify({
          state,
          gameStartedAt,
        })
      );
    } else if (state.winner) {
      localStorage.removeItem('ai-werewolf.active-game');
    }
  }, [state, gameStartedAt]);

  // 页面关闭/刷新时保存中断对局
  useEffect(() => {
    function handleBeforeUnload() {
      saveInterruptedGame(true);
    }
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameStartedAt]);

  const speakingIdRef = useRef(speakingId);
  speakingIdRef.current = speakingId;
  const thinkingIdsRef = useRef(thinkingIds);
  thinkingIdsRef.current = thinkingIds;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const roamDecisionsRef = useRef(roamDecisions);
  roamDecisionsRef.current = roamDecisions;
  const recentGiftsReceivedRef = useRef(recentGiftsReceived);
  recentGiftsReceivedRef.current = recentGiftsReceived;
  const schedulerIndexRef = useRef(0);

  const handleGiftFinished = useCallback((giftId: string, toId: number, type: 'flower' | 'egg') => {
    setFlyingGifts((prevGifts) => {
      const gift = prevGifts.find((g) => g.id === giftId);
      if (!gift) return prevGifts;
      const { fromId, message } = gift;

      // 1. 累计数据增加
      setGiftStats((prev) => {
        const stats = prev[toId] || { flowers: 0, eggs: 0 };
        return {
          ...prev,
          [toId]: {
            flowers: stats.flowers + (type === 'flower' ? 1 : 0),
            eggs: stats.eggs + (type === 'egg' ? 1 : 0),
          },
        };
      });

      // 2. 录入被砸者态度历史
      setRecentGiftsReceived((prev) => {
        const history = prev[toId] || [];
        return {
          ...prev,
          [toId]: [...history, { fromId, type }],
        };
      });

      // 2.5 将态度互动留言写入 AI 的私密记忆中，让其在以后的发言/投票中能产生反应
      setState((prevState) => {
        const giftMsg = message ? `，并留言对你说：“${message}”` : '，但没有留下多余赠言。';
        const displayType = type === 'flower' ? '送了鲜花 🌹' : '砸了臭鸡蛋 🥚';
        return pushPrivate(prevState, {
          playerId: toId,
          thinking: `玩家 ${fromId} 号给你${displayType}${giftMsg}请在接下来的发言和思考中对此留言和互动表态，或采取信任/反击的战术反应。`,
          action: `🎁 收到来自 ${fromId} 号的态度互动`,
        });
      });

      // 3. 触发击中效果
      setHitEffects((prev) => ({
        ...prev,
        [toId]: type,
      }));

      setTimeout(() => {
        setHitEffects((prev) => {
          if (prev[toId] === type) {
            return { ...prev, [toId]: null };
          }
          return prev;
        });
      }, 3500);

      return prevGifts.filter((g) => g.id !== giftId);
    });
  }, []);

  // 天气切回晴天时，自动收伞
  useEffect(() => {
    if (settings.weather === 'sunny') {
      setUmbrellaStates({});
    }
  }, [settings.weather]);

  // 漫游定时器: 每 6 秒对存活、闲置的 AI 玩家随机计算漫游坐标
  useEffect(() => {
    if (settings.roamingEnabled === false || state.phase === 'lobby') {
      setRoamingOffsets({});
      return;
    }

    const interval = setInterval(() => {
      const currentSpeakingId = speakingIdRef.current;
      const currentThinkingIds = thinkingIdsRef.current;
      const currentPlayers = stateRef.current.players;
      const currentRoamDecisions = roamDecisionsRef.current;

      setRoamingOffsets((prev) => {
        const next = { ...prev };
        currentPlayers.forEach((p) => {
          const isIdle = p.alive && currentSpeakingId !== p.id && !currentThinkingIds.has(p.id);
          const wantsToRoam = currentRoamDecisions[p.id];
          if (isIdle && wantsToRoam) {
            // 限制游走范围在 [-120, 120] 像素
            const x = Math.floor((Math.random() - 0.5) * 240);
            const y = Math.floor((Math.random() - 0.5) * 240);
            next[p.id] = { x, y };
          } else {
            next[p.id] = { x: 0, y: 0 };
          }
        });
        return next;
      });
    }, 6000);

    return () => clearInterval(interval);
  }, [settings.roamingEnabled, state.phase]);

  // 当玩家开始发言、思考或死亡时，立刻重置偏移量归位并取消漫游状态
  useEffect(() => {
    if (state.phase === 'lobby') {
      setRoamingOffsets({});
      setRoamDecisions({});
      return;
    }

    let offsetChanged = false;
    let decisionChanged = false;

    setRoamingOffsets((prev) => {
      const next = { ...prev };
      state.players.forEach((p) => {
        const isIdle = p.alive && speakingId !== p.id && !thinkingIds.has(p.id);
        if (!isIdle && (next[p.id]?.x !== 0 || next[p.id]?.y !== 0)) {
          next[p.id] = { x: 0, y: 0 };
          offsetChanged = true;
        }
      });
      return offsetChanged ? next : prev;
    });

    setRoamDecisions((prev) => {
      const next = { ...prev };
      state.players.forEach((p) => {
        const isIdle = p.alive && speakingId !== p.id && !thinkingIds.has(p.id);
        if (!isIdle && next[p.id]) {
          next[p.id] = false;
          decisionChanged = true;
        }
      });
      return decisionChanged ? next : prev;
    });
  }, [state.players, speakingId, thinkingIds, state.phase]);

  // 后台实时对局监测心跳调度器 (每 2.5 秒)
  useEffect(() => {
    if (state.phase === 'lobby' || state.phase === 'game_over') {
      return;
    }

    const interval = setInterval(async () => {
      const currentSpeakingId = speakingIdRef.current;
      const currentThinkingIds = thinkingIdsRef.current;
      const currentPlayers = stateRef.current.players;
      const currentPhase = stateRef.current.phase;

      if (currentPhase === 'lobby' || currentPhase === 'game_over') {
        return;
      }

      // 找出当前所有存活且闲置的 AI 玩家，并按 ID 排序以稳定轮询队列
      const idlePlayers = currentPlayers
        .filter((p) => p.alive && p.id !== currentSpeakingId && !currentThinkingIds.has(p.id))
        .sort((a, b) => a.id - b.id);

      if (idlePlayers.length === 0) return;

      // 递增游标选取一个 AI 玩家
      const targetIdx = schedulerIndexRef.current % idlePlayers.length;
      const targetPlayer = idlePlayers[targetIdx];
      schedulerIndexRef.current = (schedulerIndexRef.current + 1) % idlePlayers.length;

      const resolver = resolve(targetPlayer.id);
      let result: { 
        thinking: string; 
        whisper: string; 
        open_umbrella: boolean; 
        roam_around: boolean;
        action: 'gift' | 'none';
        action_target: number | null;
        action_type: 'flower' | 'egg' | null;
        gift_message: string;
      } | null = null;

      // 获取该 AI 最近收到的鲜花或臭鸡蛋（用于喂给 Prompt 进行情绪反应）
      const recentGifts = recentGiftsReceivedRef.current[targetPlayer.id] || [];
      const giftLogsText = recentGifts.length > 0 
        ? recentGifts
            .slice(-3)
            .map((g) => `- 玩家 ${g.fromId} 号给你${g.type === 'flower' ? '送了鲜花 🌹(欣赏你/向你示好)' : '砸了臭鸡蛋 🥚(怀疑你/讨厌你)'}`)
            .join('\n')
        : '(最近没有任何玩家对你表态)';

      if (resolver) {
        try {
          const systemPrompt = buildSystemPrompt(targetPlayer, currentPlayers);
          // PublicEvent 上的真实文本字段是 text(不是 speech / words —— 那是 AI 返回的 JSON 字段,
          // 持久化时已经塞进 text 里了)。之前读错字段导致 ambient 看到的全部是 undefined,
          // AI 完全收不到上下文。
          const recentSpeeches = stateRef.current.publicLog
            .filter((log) => log.kind === 'speech' || log.kind === 'last_words')
            .slice(-5)
            .map((log) => `${log.speakerId ?? '?'}号发言: ${log.text}`)
            .join('\n');

          const userPrompt = `【后台实时对局监听更新】
当前游戏阶段: ${currentPhase}
当前天气: ${settingsRef.current.weather === 'rainy' ? '🌧️ 暴雨倾盆(淋雨会感觉不舒服，甚至感冒)' : '☀️ 晴空万里'}
最近白天的 5 条发言记录:
${recentSpeeches || '(暂无白天发言记录)'}

【你收到的互动反馈】
最近其他玩家对你的态度表达：
${giftLogsText}

【⚠️ 动作交互理智警告(最高优先级)】
请你在台下默默盘算逻辑。只有当你心脑中真的理清了逻辑动机、有极强的证据/心证（例如认定他是铁狼想砸臭鸡蛋 🥚，或者感激他是好人拉票想送鲜花 🌹）时，才可以执行 "gift" 动作。
严禁没有任何理由、或仅为了互相刷存在感而盲目送花/砸蛋！
如果你决定执行 "gift"，你必须在 "thinking" 里给出非常充分、像真人玩家一样的逻辑动机自证！
平时 90% 的心跳中，请保持理智，将 "action" 填为 "none"。

请严格按照以下输出格式生成您的碎碎念和行为决策：
${SCHEMA.ambientWhisper}`;

          const resp = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              baseURL: resolver.baseURL.trim(),
              apiKey: resolver.apiKey.trim(),
              model: resolver.model.trim(),
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.7,
            }),
          });

          if (resp.ok) {
            const text = await resp.text();
            const data = JSON.parse(text);
            const reply = data.choices?.[0]?.message?.content;
            if (reply) {
              const clean = reply.replace(/```json/g, '').replace(/```/g, '').trim();
              const parsed = JSON.parse(clean);
              if (parsed.whisper) {
                result = {
                  thinking: parsed.thinking || '他在嘀咕些什么...',
                  whisper: parsed.whisper,
                  open_umbrella: !!parsed.open_umbrella,
                  roam_around: !!parsed.roam_around,
                  action: parsed.action || 'none',
                  action_target: parsed.action_target != null ? Number(parsed.action_target) : null,
                  action_type: parsed.action_type || null,
                  gift_message: parsed.gift_message || '',
                };
              }
            }
          }
        } catch (e) {
          console.error('Ambient whisper LLM request failed:', e);
        }
      }

      // 如果没有配置 LLM，或者调用失败，用本地 Mock 话术兜底
      if (!result) {
        const others = currentPlayers.filter((p) => p.id !== targetPlayer.id && p.alive);
        const randomOtherId = others.length > 0 ? others[Math.floor(Math.random() * others.length)].id : 1;

        // Mock AI 也有极罕见(约3%)的概率产生丢鸡蛋/送花动作，作为戏剧化点缀，不允许频繁刷存在感
        const willInteract = Math.random() > 0.97;
        const mockAction = willInteract ? 'gift' : 'none';
        const mockTarget = willInteract && others.length > 0 ? others[Math.floor(Math.random() * others.length)].id : null;
        const mockType = willInteract ? (Math.random() > 0.5 ? 'flower' : 'egg') : null;
        const mockMessage = mockAction === 'gift'
          ? (mockType === 'flower'
              ? (Math.random() > 0.5 ? '我觉得你发言很正，送朵花表示信任 🌹' : '看你像个好人，给你送花支持一下 🌸')
              : (Math.random() > 0.5 ? '你的发言太滑水了，砸个鸡蛋警告下 🥚' : '我感觉你像铁狼，吃我一记臭鸡蛋 🍳'))
          : '';

        const mockWhisperData = generateMockWhisper(
          targetPlayer,
          settingsRef.current.weather || 'sunny',
          recentGifts,
          randomOtherId
        );

        result = {
          thinking: mockWhisperData.thinking,
          whisper: mockWhisperData.whisper,
          open_umbrella: settingsRef.current.weather === 'rainy' ? Math.random() > 0.15 : false,
          roam_around: settingsRef.current.weather === 'rainy' ? Math.random() > 0.65 : Math.random() > 0.75,
          action: mockAction,
          action_target: mockTarget,
          action_type: mockType,
          gift_message: mockMessage,
        };
      }

      if (result) {
        const pid = targetPlayer.id;

        // 降频机制：仅有 20% 的心跳判定允许展示碎碎念文本，80% 的概率清空文本，从而极大地净化画面，增加沉浸感
        const showWhisper = Math.random() < 0.20;
        const finalWhisperText = showWhisper ? result.whisper : '';

        // 1. 更新碎碎念气泡
        setAmbientWhispers((prev) => ({
          ...prev,
          [pid]: { text: finalWhisperText, thinking: result!.thinking },
        }));

        // 2. 更新漫游决策
        setRoamDecisions((prev) => ({
          ...prev,
          [pid]: result!.roam_around,
        }));

        if (!result.roam_around) {
          setRoamingOffsets((prev) => ({
            ...prev,
            [pid]: { x: 0, y: 0 },
          }));
        }

        // 3. 更新下雨打伞
        if (settingsRef.current.weather === 'rainy' && result.open_umbrella) {
          setUmbrellaStates((prev) => ({
            ...prev,
            [pid]: true,
          }));
        }

        // 4. 处理投掷鲜花或鸡蛋
        if (result.action === 'gift' && result.action_target != null && result.action_type) {
          // 只有当游戏处于自动播放(autoPlay)或主流程推进思考中(running)时才允许掷礼，防卡住/暂停时疯狂送礼
          const isGameAdvancing = autoPlay || running;
          if (isGameAdvancing) {
            const tid = result.action_target;
            const giftType = result.action_type;

            // 确认目标玩家是否活着，且非自己，只向活人送礼/砸蛋
            const targetIsAlive = currentPlayers.some((p) => p.id === tid && p.alive);
            if (targetIsAlive && tid !== pid) {
              // 生成礼物飞行动效事件
              const giftId = `${pid}-to-${tid}-${Date.now()}`;
              const newGift: FlyingGift = {
                id: giftId,
                fromId: pid,
                toId: tid,
                type: giftType,
                message: result.gift_message || '',
              };

              setFlyingGifts((prev) => [...prev, newGift]);
            }
          }
        }

        // 8 秒后淡出气泡
        setTimeout(() => {
          setAmbientWhispers((prev) => {
            const next = { ...prev };
            delete next[pid];
            return next;
          });
        }, 8000);
      }
    }, 2500);

    return () => clearInterval(interval);
  }, [state.phase, resolve]);

  const latestThoughtByPlayer = useMemo(() => {
    const m = new Map<number, PrivateThought>();
    for (const t of state.privateLog) {
      if (t.action?.includes('礼物') || t.action?.includes('互动')) continue;
      m.set(t.playerId, t);
    }
    return m;
  }, [state.privateLog]);

  // ── 音效:开关/音量 同步到播放器 ──
  useEffect(() => {
    setSfxEnabled(settings.soundEnabled !== false);
    setSfxVolume(settings.soundVolume ?? 0.6);
  }, [settings.soundEnabled, settings.soundVolume]);

  // 首次用户交互后预加载音效(顺便解锁浏览器 autoplay 限制)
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

  // 阶段切换 → 播职位/阶段音
  const lastPhaseRef = useRef<Phase>(state.phase);
  useEffect(() => {
    if (state.phase === lastPhaseRef.current) return;
    lastPhaseRef.current = state.phase;
    const s = phaseToSfx(state.phase);
    if (s) playSfx(s);
  }, [state.phase]);

  // publicLog 新增事件 → 播事件音(死讯/投票/开枪/遗言/终局)
  const lastLogLenRef = useRef(state.publicLog.length);
  useEffect(() => {
    const log = state.publicLog;
    if (log.length <= lastLogLenRef.current) {
      lastLogLenRef.current = log.length; // 重开/回退时同步
      return;
    }
    const fresh = log.slice(lastLogLenRef.current);
    lastLogLenRef.current = log.length;
    // 同批里相同音效只播一次,避免一次推进塞入多条事件时炸响
    const played = new Set<SfxName>();
    for (const e of fresh) {
      const s = eventToSfx(e);
      if (s && !played.has(s)) {
        played.add(s);
        playSfx(s);
      }
    }
  }, [state.publicLog]);


  return (
    <div className={`app phase-${state.phase}`}>
      {errorBanner && (
        <div className={`app__hud-alert ${errorBanner.visible ? 'visible' : 'fade-out'}`}>
          <span className="hud-alert__icon">⚠️</span>
          <div className="hud-alert__content">
            <div className="hud-alert__title">上帝监控系统 · 通信警报</div>
            <div className="hud-alert__message">{errorBanner.message}</div>
          </div>
          <button className="hud-alert__close" onClick={() => setErrorBanner(null)}>
            ×
          </button>
        </div>
      )}
      <header className="app__bar">
        <div className="app__brand">
          <span className="app__logo">🐺</span>
          <div>
            <div className="app__title">AI 狼人杀</div>
            <div className="app__subtitle">
              上帝视角 · {state.players.length}人
              {settings.useCustomRoles
                ? '自定义'
                : state.players.length === 7
                ? '标准'
                : state.players.length === 9
                ? '标准'
                : state.players.length === 12
                ? '巅峰'
                : '自定义'}局
            </div>
          </div>
        </div>

        <div className="app__center-info">
          <span className="day-tag">第 {state.day} 天</span>
          <span className={`status-dot ${running ? 'thinking' : 'idle'}`} />
          <span className="status-text">
            {running ? 'AI 思考中…' : autoPlay ? '自动推进中' : '等待操作'}
          </span>
        </div>

        <div className="app__actions">
          {state.phase === 'lobby' ? (
            <button className="primary big" onClick={begin}>
              开始游戏
            </button>
          ) : (
            <>
              <button
                onClick={step}
                disabled={running || state.phase === 'game_over'}
                className="big"
              >
                ⏭ 推进一步
              </button>
              <button
                onClick={() => setAutoPlay((a) => !a)}
                disabled={state.phase === 'game_over'}
                className={`big ${autoPlay ? 'primary' : ''}`}
              >
                {autoPlay ? '⏸ 暂停' : '▶ 自动'}
              </button>
            </>
          )}
          <button
            className="icon-btn"
            title={settings.soundEnabled !== false ? '音效开(点击静音)' : '已静音(点击开启)'}
            onClick={() => patchSettings({ soundEnabled: settings.soundEnabled === false })}
          >
            {settings.soundEnabled !== false ? '🔊' : '🔇'}
          </button>
          <button
            className="icon-btn"
            title="历史对局"
            onClick={() => setHistoryOpen(true)}
          >
            🕘
          </button>
          <button className="icon-btn" title="设置" onClick={() => setSettingsOpen(true)}>
            ⚙
          </button>
        </div>
      </header>

      <main className="app__main">
        <div className="table-area">
          <Scenery phase={state.phase} />
          <WeatherLayer weather={settings.weather ?? 'sunny'} />
          <GiftLayer
            flyingGifts={flyingGifts}
            totalPlayers={state.players.length}
            onFinished={handleGiftFinished}
          />
          <div className="table-ring">
            <CenterStage state={state} running={running} streaming={streaming} />
            <ActionLayer state={state} godMode={settings.godMode} />
            {state.players.map((p, i) => {
              const angle = (i / state.players.length) * 360 - 90;
              const offset = roamingOffsets[p.id] || { x: 0, y: 0 };
              const seatStyle: CSSProperties = {
                top: `calc(50% + sin(${angle}deg) * var(--ring-r))`,
                left: `calc(50% + cos(${angle}deg) * var(--ring-r))`,
                transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
                transition: speakingId === p.id || thinkingIds.has(p.id) || !p.alive
                  ? 'transform 2.0s cubic-bezier(0.25, 0.8, 0.25, 1)'
                  : 'transform 6.0s ease-in-out',
              };
              return (
                <PlayerSeat
                  key={p.id}
                  player={p}
                  latestThought={latestThoughtByPlayer.get(p.id)}
                  godMode={settings.godMode}
                  showBubble={settings.showThoughtBubbles}
                  speaking={speakingId === p.id}
                  thinking={thinkingIds.has(p.id)}
                  marked={settings.godMode && state.night.wolfKillTargetId === p.id}
                  voteTargetId={
                    state.phase === 'day_vote' || state.phase === 'day_vote_pk'
                      ? voteMap[p.id] ?? undefined
                      : undefined
                  }
                  voteCount={voteCountMap[p.id]}
                  presetLabel={presetLabelOf(p.id)}
                  style={seatStyle}
                  onClick={setSelectedPlayerId}
                  isHoldingUmbrella={umbrellaStates[p.id]}
                  weather={settings.weather}
                  whisper={ambientWhispers[p.id]}
                  flowerCount={giftStats[p.id]?.flowers}
                  eggCount={giftStats[p.id]?.eggs}
                  hitEffect={hitEffects[p.id]}
                />
              );
            })}
          </div>
        </div>

        <Sidebar
          state={state}
          godMode={settings.godMode}
          open={sidebarOpen}
          onToggle={() => setSidebarOpen((o) => !o)}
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
        presetLabel={
          selectedPlayerId !== null ? presetLabelOf(selectedPlayerId) : undefined
        }
        onClose={() => setSelectedPlayerId(null)}
      />
    </div>
  );
}

// 阶段 → 职位/阶段音效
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

// 公开事件 → 事件音效
function eventToSfx(e: PublicEvent): SfxName | null {
  switch (e.kind) {
    case 'announce_death':
      return 'death';
    case 'no_death':
      return 'safe';
    case 'vote':
      return 'vote';
    case 'vote_result':
      return 'voteresult';
    case 'hunter_shot':
      return 'hunter';
    case 'last_words':
      return 'lastwords';
    case 'speech':
      return 'speech';
    case 'game_over':
      // 狼胜偏暗、好人胜偏亮
      return e.text.includes('狼') ? 'lose' : 'win';
    default:
      return null;
  }
}

function currentSpeakerId(state: GameState, running: boolean): number | undefined {
  if (running && state.phase === 'day_speech') {
    return state.day_state.speechOrder[0];
  }
  if (
    running &&
    (state.phase === 'day_last_words_vote' || state.phase === 'day_hunter_shoot')
  ) {
    return state.day_state.pendingHunterShooterId;
  }
  for (let i = state.publicLog.length - 1; i >= 0; i--) {
    const e = state.publicLog[i];
    if ((e.kind === 'speech' || e.kind === 'last_words') && e.speakerId !== undefined) {
      return e.speakerId;
    }
  }
  return undefined;
}

function currentThinkingIds(state: GameState, running: boolean): Set<number> {
  if (!running) return new Set();
  const s = new Set<number>();
  if (state.phase === 'night_wolf') {
    state.players.filter((p) => p.alive && p.role === 'wolf').forEach((p) => s.add(p.id));
  } else if (state.phase === 'night_seer') {
    state.players.filter((p) => p.alive && p.role === 'seer').forEach((p) => s.add(p.id));
  } else if (state.phase === 'night_guard') {
    state.players.filter((p) => p.alive && p.role === 'guard').forEach((p) => s.add(p.id));
  } else if (state.phase === 'night_witch') {
    state.players.filter((p) => p.alive && p.role === 'witch').forEach((p) => s.add(p.id));
  } else if (state.phase === 'day_vote' || state.phase === 'day_vote_pk') {
    state.players.filter((p) => p.alive).forEach((p) => s.add(p.id));
  }
  return s;
}

// 根据不同性格特质、天气及交互动作，动态生成地道、接地气、口头化的 Mock 碎碎念
function generateMockWhisper(
  player: Player,
  weather: string,
  recentGifts: any[],
  randomOtherId: number
): { whisper: string; thinking: string } {
  const name = player.personality?.name || '老好人';

  const rainyMap: Record<string, string[]> = {
    '暴躁老哥': [
      '这破天怎么又下雨了，真tm晦气 🤬',
      '雨大得要把我发型冲毁了，打伞打伞 🌂',
      '浑身淋湿了烦死了，狼人杀还搞气象灾害？ 😡'
    ],
    '老猫派': [
      '水滴落在毛毛上，喵！本喵极度不爽 😿',
      '讨厌水！讨厌雨！赶紧躲在雨伞底下 🌂',
      '甩甩爪子上的雨水，喵呜，天怎么漏了 💧'
    ],
    '戏精': [
      '冷冷的冰雨在脸上胡乱地拍，我这悲情的主角 😭',
      '这倾盆大雨，是为了我凄美离场的预演吗？ 🌂',
      '在雨中，没有人能看到我高傲而心碎的泪水 🌧️'
    ],
    '嘴皮子': [
      '下这大雨，待会我的发言不会也脑子进水吧 🤪',
      '伞一撑，谁也不爱，圆桌淋成落汤鸡派对啦 ☔',
      '这雨大得能直接洗个澡，有谁带沐浴露了吗 🧼'
    ],
    '闷葫芦': [
      '下雨了，烦。撑伞。 🌂',
      '湿透了，不想动。 💧',
      '雨声真吵。 ☔'
    ],
    '自嘲咖': [
      '淋雨倒挺好，反正我本来脑子就容易进水 🤪',
      '这雨下得，把我的霉运和智商一起冲走吧 🤷‍♂️',
      '人傻还淋雨，这下彻底成了落汤鸡了 🌧️'
    ],
    '唠唠叨叨': [
      '天啊这雨也太大了吧，大家小心感冒啊，赶紧撑伞 🌂',
      '下雨天路滑，待会发言别滑水了，赶紧把伞拿出来 ☔',
      '哎哟喂，衣服都湿了，这可咋整，这局还能不能好好玩了 😰'
    ],
    '理性派': [
      '下雨导致的潮湿度为 100%，必须打伞减少体能消耗 🌂',
      '根据物理常识，这雨会阻碍听视线，撑伞防干扰 🧐',
      '降水概率是 100%，打伞是目前最合理的规避路径 ☔'
    ],
    '抬杠王': [
      '下个破雨怎么了？你们个个打伞装什么娇贵呢 😒',
      '这鬼天气真让人恶心，是不是狼人偷偷求的雨？ 😤',
      '雨滴砸在头上挺清醒的，打伞的都是胆小鬼 🌂'
    ],
    '老好人': [
      '哎呀，下雨啦，大家别着凉了，都赶紧把伞撑起来 🌂',
      '这场雨挺好看的，就是衣服湿了有点不好受 ☔',
      '希望雨过天晴，大家都能高高兴兴地玩完这局 🌸'
    ]
  };

  const eggedMap: Record<string, string[]> = {
    '暴躁老哥': [
      '哪个混蛋砸老子蛋？是不是输不起？ 🤬',
      '有本事待会白天直接对跳，偷偷扔蛋算什么好汉 👿',
      '气死我了，砸我的那个绝对是个铁狼，没跑了 😡'
    ],
    '老猫派': [
      '喵呜！浑身一股臭蛋味！本喵要哈气了 🐾',
      '是谁把脏兮兮的臭鸡蛋丢在我高贵的猫毛上 😾',
      '哈——！哪个坏家伙用臭蛋砸我，等死吧 😿'
    ],
    '戏精': [
      '噢！这颗臭鸡蛋，狠狠地击碎了我纯洁高尚的灵魂 💔',
      '居然对我砸蛋？这世界终究是错付了，呜呜呜 😭',
      '如此粗鄙的行径，简直是对我绝美气质的亵渎！ 🥀'
    ],
    '嘴皮子': [
      '哎哟，谁给我送的早餐煎蛋？就是这味儿有点冲 🍳',
      '砸得挺准啊，待会别被我反手回一个流星锤 🤪',
      '砸鸡蛋的铁子，你是不是看上我的帅气了，直说嘛 😉'
    ],
    '闷葫芦': [
      '砸我？记小本本上了。 😤',
      '无聊。砸我也没用。 😒',
      '谁砸的，心虚了吧。 🤷‍♂️'
    ],
    '自嘲咖': [
      '砸得好！我这水平确实配得上这颗极品臭鸭蛋 🤪',
      '看来我招人嫌的体质是改不掉了，又收获一颗蛋 🥚',
      '正好饿了，这蛋要是熟的就更好了，谢谢昂 🤷‍♂️'
    ],
    '唠唠叨叨': [
      '哎呀，怎么能砸我臭鸡蛋呢，我真的真的是个好人 😭',
      '砸错人了呀朋友，你这样会帮狼人做事的，真是急死我了 😰',
      '谁扔的啊，大家都是文明人，别这样冲动好不好 😤'
    ],
    '理性派': [
      '砸蛋行为代表了对方的情绪化失控，毫无建设性 🧐',
      '对我砸蛋只可能是狼人抗推，或者好人判断严重失误 🧠',
      '根据目前的仇恨反馈，砸我的人概率在狼人坑里 🔍'
    ],
    '抬杠王': [
      '砸你爹呢？你那逻辑跟狗啃过一样还敢砸我？ 😤',
      '用鸡蛋砸我的，估计脑子里装的也是蛋黄，纯纯弱智 😒',
      '随便你砸，反正你这轮暴露了你智商的底线 👿'
    ],
    '老好人': [
      '呜呜，别砸啦，我是好人啊，咱们有话好好说嘛 🌸',
      '收到鸡蛋有点小伤心，不过可能是我刚才没解释清楚 🥺',
      '没关系，大家可能对我有点误会，希望天亮了能说清楚 😇'
    ]
  };

  const normalMap: Record<string, string[]> = {
    '暴躁老哥': [
      `我看着那个 ${randomOtherId} 号就不像好人，想抽他 👿`,
      '这局大家发言真墨迹，能不能快点爆刀或者投票 😡',
      '狼人有本事来找我，看我不一枪崩了你们 🤬'
    ],
    '老猫派': [
      `喵，圆桌上的人看起来都在各怀鬼胎，嗅嗅 🐱`,
      `那个 ${randomOtherId} 号身上有股狼人味，本喵闻到了 🐾`,
      '舔舔毛，静观其变，你们人类玩的套路真深 🐈'
    ],
    '戏精': [
      '真相永远隐藏在阴影中，而我将是揭开黑幕的使者 🕵️‍♂️',
      `噢！那个 ${randomOtherId} 号闪烁的眼神，已经出卖了灵魂 💔`,
      '命运的齿轮开始转动，我的直觉告诉我，今晚不简单 🎭'
    ],
    '嘴皮子': [
      `那个 ${randomOtherId} 号刚才的发言，逻辑漏得像个筛子 🤪`,
      '我装民装得这么像，狼人要是刀我那就是睁眼瞎了 😉',
      '别看我，我就是个边缘吃瓜群众，保命第一 🤷‍♂️'
    ],
    '闷葫芦': [
      '默默盘算。 🧐',
      '静观其变。 🤫',
      `感觉那个 ${randomOtherId} 号有古怪。 🤨`
    ],
    '自嘲咖': [
      '反正我这智商也盘不明白，跟着大部队走得了 🤪',
      '狼人可千万别刀我，我就是来凑数的，没啥油水 🤷‍♂️',
      '等下要是站错边，大家别笑话我这个小菜鸡 🤷‍♂️'
    ],
    '唠唠叨叨': [
      `那个 ${randomOtherId} 号刚才说话结结巴巴的，好可疑啊 😰`,
      '天亮了之后我得先发言，把我的狼坑思路跟大家好好唠唠 🧐',
      '大家一定要抱团啊，千万别被狼人给各个击破了 🤷‍♂️'
    ],
    '理性派': [
      `根据排除法，${randomOtherId} 号的嫌疑度目前是上升的 🧐`,
      '在当前局势下，控底牌并合理排坑是好人唯一的胜算 🧠',
      '这轮发言的整体逻辑线偏弱，信息熵明显不足 🔍'
    ],
    '抬杠王': [
      `那个 ${randomOtherId} 号说得全是废话，建议直接出局 😒`,
      '你们盘的狼坑笑死人了，没一个对的，全是在闭眼瞎猜 😤',
      '这局的节奏被带偏成这样，好人基本上可以交牌了 😒'
    ],
    '老好人': [
      '大家发言都挺好的，我有点分不清谁在说谎了 🥺',
      `那个 ${randomOtherId} 号说话挺诚恳的，应该是个好人吧 😇`,
      '千万别投错好人啊，大家多交流交流，和平第一 🌸'
    ]
  };

  const hasBeenEggged = recentGifts.some((g) => g.type === 'egg');

  let list: string[] = [];
  let scenario = 'normal';
  if (weather === 'rainy') {
    list = rainyMap[name] || rainyMap['老好人'];
    scenario = 'rainy';
  } else if (hasBeenEggged && Math.random() > 0.5) {
    list = eggedMap[name] || eggedMap['老好人'];
    scenario = 'egged';
  } else {
    list = normalMap[name] || normalMap['老好人'];
    scenario = 'normal';
  }

  const whisper = list[Math.floor(Math.random() * list.length)];
  const thinking = `[${name}] 结合当前${scenario === 'rainy' ? '下雨天气' : scenario === 'egged' ? '被砸蛋反馈' : '晴天局势'}进行的心理思考。`;

  return { whisper, thinking };
}
