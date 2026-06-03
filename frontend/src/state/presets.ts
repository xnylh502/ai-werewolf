// LLM 预设库:多套配置共存,主存后端文件,前端 localStorage 做兜底。
// 增删改都会把整张表同步到后端 `backend/data/llm-presets.json`。

import { useCallback, useEffect, useRef, useState } from 'react';

export interface LLMPreset {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  model: string;
}

const STORAGE_KEY = 'ai-werewolf.presets.v1';

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadLocal(): LLMPreset[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveLocal(list: LLMPreset[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* quota or private mode — fine, backend is source of truth */
  }
}

async function fetchRemote(): Promise<LLMPreset[] | null> {
  try {
    const r = await fetch('/api/presets');
    if (!r.ok) return null;
    const data = (await r.json()) as { presets?: LLMPreset[] };
    return Array.isArray(data.presets) ? data.presets : [];
  } catch {
    return null;
  }
}

async function pushRemote(list: LLMPreset[]): Promise<boolean> {
  try {
    const r = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets: list }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export interface PresetsApi {
  presets: LLMPreset[];
  loaded: boolean;
  syncing: boolean;
  add(p: Omit<LLMPreset, 'id'>): LLMPreset;
  update(id: string, patch: Partial<Omit<LLMPreset, 'id'>>): void;
  remove(id: string): void;
}

export function usePresets(): PresetsApi {
  const [presets, setPresets] = useState<LLMPreset[]>(() => loadLocal());
  const [loaded, setLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const latestRef = useRef(presets);
  latestRef.current = presets;

  // 启动时尝试从后端读取真值
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const remote = await fetchRemote();
      if (cancelled) return;
      if (remote !== null) {
        setPresets(remote);
        saveLocal(remote);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback(async (next: LLMPreset[]) => {
    setPresets(next);
    saveLocal(next);
    setSyncing(true);
    await pushRemote(next);
    setSyncing(false);
  }, []);

  const add = useCallback(
    (p: Omit<LLMPreset, 'id'>): LLMPreset => {
      const created: LLMPreset = {
        ...p,
        id: newId(),
        name: p.name.trim(),
        baseURL: p.baseURL.trim().replace(/\/$/, ''),
        apiKey: p.apiKey.trim(),
        model: p.model.trim(),
      };
      void persist([...latestRef.current, created]);
      return created;
    },
    [persist],
  );

  const update = useCallback(
    (id: string, patch: Partial<Omit<LLMPreset, 'id'>>) => {
      const next = latestRef.current.map((p) =>
        p.id === id
          ? {
              ...p,
              ...patch,
              ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
              ...(patch.baseURL !== undefined
                ? { baseURL: patch.baseURL.trim().replace(/\/$/, '') }
                : {}),
              ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey.trim() } : {}),
              ...(patch.model !== undefined ? { model: patch.model.trim() } : {}),
            }
          : p,
      );
      void persist(next);
    },
    [persist],
  );

  const remove = useCallback(
    (id: string) => {
      void persist(latestRef.current.filter((p) => p.id !== id));
    },
    [persist],
  );

  return { presets, loaded, syncing, add, update, remove };
}
