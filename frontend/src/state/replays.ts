// 对局录像:每局结束时自动调一次 saveReplay,落盘到 backend/data/replays/<id>.json。
// 历史列表只需要 summary,点开某局再 fetch 完整 GameState。

import { useCallback, useEffect, useState } from 'react';
import type { GameState, Side } from '../game/types';

export interface ReplaySummary {
  id: string;
  startedAt: number;
  endedAt: number;
  winner: Side | 'unknown' | 'interrupted';
  totalDays: number;
  roles: { id: number; role: string; survived: boolean }[];
}

export interface FullReplay {
  summary: ReplaySummary;
  state: GameState;
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 8);
  }
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

export function buildSummary(state: GameState, startedAt: number, interrupted = false): ReplaySummary {
  return {
    id: `${new Date(startedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${newId()}`,
    startedAt,
    endedAt: Date.now(),
    winner: interrupted ? 'interrupted' : (state.winner ?? 'unknown'),
    totalDays: state.day,
    roles: state.players.map((p) => ({ id: p.id, role: p.role, survived: p.alive })),
  };
}

export async function saveReplay(summary: ReplaySummary, state: GameState, keepAlive = false): Promise<boolean> {
  try {
    const r = await fetch('/api/replays', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary, state }),
      keepalive: keepAlive,
    });
    return r.ok;
  } catch {
    return false;
  }
}

export async function fetchReplay(id: string): Promise<FullReplay | null> {
  try {
    const r = await fetch(`/api/replays/${encodeURIComponent(id)}`);
    if (!r.ok) return null;
    return (await r.json()) as FullReplay;
  } catch {
    return null;
  }
}

export async function deleteReplay(id: string): Promise<boolean> {
  try {
    const r = await fetch(`/api/replays/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return r.ok;
  } catch {
    return false;
  }
}

export function useReplayList() {
  const [list, setList] = useState<ReplaySummary[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/replays');
      if (r.ok) {
        const data = (await r.json()) as { replays: ReplaySummary[] };
        setList(data.replays ?? []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { list, loading, refresh };
}
