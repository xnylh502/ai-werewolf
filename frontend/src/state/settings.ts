import { useEffect, useState } from 'react';
import type { Role } from '../game/types';

export const MOCK_ASSIGNMENT = 'mock';
export const PERSONALITY_NONE = '';
export const PERSONALITY_RANDOM = '__random__';

export interface AppSettings {
  godMode: boolean;
  autoPlaySpeedMs: number;
  showThoughtBubbles: boolean;
  gameSize: number;
  useCustomRoles: boolean;
  customRoles: Role[];
  /** 第一夜前开启“初临圆桌”破冰发言（默认开启，强化新人探索感） */
  enableFirstMeet: boolean;
  /** 第 1 天是否开启警长竞选（默认 9 人及以上自动开启，也可手动切换） */
  enableSheriff: boolean;
  /** 玩家出局后是否公开真实身份（默认 false，标准暗牌推理） */
  revealRoleOnDeath: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  /** 各座位绑定的 LLM 预设 ID 或 'mock' */
  playerAssignments: Record<number, string>;
  /** 各座位可选风格倾向（默认全空 = 原生本色） */
  personalityAssignments: Record<number, string>;
}

const DEFAULTS: AppSettings = {
  godMode: true,
  autoPlaySpeedMs: 1800,
  showThoughtBubbles: false,
  gameSize: 7,
  useCustomRoles: false,
  customRoles: [],
  enableFirstMeet: true,
  enableSheriff: false,
  revealRoleOnDeath: false,
  soundEnabled: true,
  soundVolume: 0.55,
  playerAssignments: {},
  personalityAssignments: {},
};

const KEY = 'ai-werewolf.settings.v4';
const LEGACY_KEY = 'ai-werewolf.settings.v3';

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw);
    const gameSize = typeof parsed?.gameSize === 'number' ? parsed.gameSize : DEFAULTS.gameSize;
    return {
      ...DEFAULTS,
      ...parsed,
      gameSize,
      enableFirstMeet:
        typeof parsed?.enableFirstMeet === 'boolean'
          ? parsed.enableFirstMeet
          : DEFAULTS.enableFirstMeet,
      enableSheriff:
        typeof parsed?.enableSheriff === 'boolean'
          ? parsed.enableSheriff
          : gameSize >= 9,
      revealRoleOnDeath:
        typeof parsed?.revealRoleOnDeath === 'boolean'
          ? parsed.revealRoleOnDeath
          : DEFAULTS.revealRoleOnDeath,
      playerAssignments: { ...(parsed?.playerAssignments ?? {}) },
      personalityAssignments: { ...(parsed?.personalityAssignments ?? {}) },
    };
  } catch {
    return DEFAULTS;
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<AppSettings>(loadSettings);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch {
      /* ignore quota errors */
    }
  }, [settings]);

  function patch(p: Partial<AppSettings>) {
    setSettings((s) => ({ ...s, ...p }));
  }

  return [settings, patch] as const;
}
