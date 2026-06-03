import { useEffect, useState } from 'react';
import type { Role } from '../game/types';

// 玩家分配:座位号 -> 预设 id 或 'mock'
// 'mock' 表示该座位走本地假数据,不调任何 LLM
export const MOCK_ASSIGNMENT = 'mock';

/** 性格分配值的特殊语义 */
export const PERSONALITY_NONE = ''; // 不指定 — 该座位本局没有性格
export const PERSONALITY_RANDOM = '__random__'; // 让系统随机抽一个

export interface AppSettings {
  godMode: boolean;
  autoPlaySpeedMs: number;
  showThoughtBubbles: boolean;
  gameSize: number;
  useCustomRoles?: boolean;
  customRoles?: Role[];
  weather?: 'sunny' | 'rainy';
  roamingEnabled?: boolean;
  /** 音效开关 + 音量(0~1) */
  soundEnabled?: boolean;
  soundVolume?: number;
  /** 各个座位各自绑定哪个 LLM 预设(presetId 或 'mock') */
  playerAssignments: Record<number, string>;
  /**
   * 各座位指定的性格名:
   *   - 缺省/空字符串/PERSONALITY_NONE → 该座位本局无性格
   *   - PERSONALITY_RANDOM            → 开局随机抽一个性格塞给他
   *   - 具体的性格名(例如 "暴躁老哥")  → 直接用这个性格
   * 没列在这个 map 里的座位号 = 无性格(默认行为)
   */
  personalityAssignments?: Record<number, string>;
}

const DEFAULTS: AppSettings = {
  godMode: true,
  autoPlaySpeedMs: 1200,
  showThoughtBubbles: true,
  gameSize: 7,
  useCustomRoles: false,
  customRoles: [],
  weather: 'sunny',
  roamingEnabled: true,
  soundEnabled: true,
  soundVolume: 0.6,
  playerAssignments: {},
  personalityAssignments: {},
};

const KEY = 'ai-werewolf.settings.v3';

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULTS,
      ...parsed,
      playerAssignments: { ...DEFAULTS.playerAssignments, ...(parsed?.playerAssignments ?? {}) },
    };
  } catch {
    return DEFAULTS;
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(load);

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(settings));
  }, [settings]);

  function patch(p: Partial<AppSettings>) {
    setSettings((s) => ({ ...s, ...p }));
  }

  return [settings, patch] as const;
}
