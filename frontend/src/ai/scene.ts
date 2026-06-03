// AI 感知层(scene description / 文字"眼睛")
//
// 大多数 LLM 没视觉能力(opencode.ai 提供的 DeepSeek/GLM/Kimi/MiMo/Qwen 全是纯文字)。
// 但他们能"听懂"对场景的语言描写。
//
// 这一层把"AI 此刻应该能感知到的东西"翻译成自然语言文字,塞进 user prompt 里
// 当作他的"环视一周"。包括:
//   - 圆桌座位几何(谁是我的左邻右舍)
//   - 天气(下雨/晴天)
//   - 雨伞状态(谁撑伞了)
//   - 礼物互动(谁朝我扔了花 / 朝我扔了臭鸡蛋,以及全场气氛分)
//   - 当前投票形势(投票阶段才出现)
//   - 谁正在游走(漫游脱离自己座位的)

import type { Player } from '../game/types';

/** 上层(App.tsx)把这些 ephemeral 状态打包传给 AI 层 */
export interface AmbientSnapshot {
  weather?: 'sunny' | 'rainy';
  umbrellaStates?: Record<number, boolean>;
  roamingDecisions?: Record<number, boolean>;
  giftStats?: Record<number, { flowers: number; eggs: number }>;
  /** 每个玩家最近收到的礼物历史(已包含送礼人) */
  recentGiftsReceived?: Record<number, { fromId: number; type: 'flower' | 'egg' }[]>;
  /** 当前投票阶段每个目标的得票数(non-vote 阶段可不传) */
  voteCounts?: Record<number, number>;
}

/** 圆桌左邻右舍(N 人圆桌,1 -> 2 -> ... -> N -> 1) */
function neighbors(selfId: number, total: number): { leftId: number; rightId: number } {
  const leftId = ((selfId - 2 + total) % total) + 1;
  const rightId = (selfId % total) + 1;
  return { leftId, rightId };
}

function describePlayer(p: Player | undefined): string {
  if (!p) return '空座位';
  if (!p.alive) return `${p.id} 号(已阵亡,翻牌身份为 ${p.role})`;
  return `${p.id} 号(存活)`;
}

/**
 * 从玩家自己的视角渲染一段"环视所见所感"。
 * 没有 ambient 也会输出座位几何,所以最少永远有 1~2 句。
 */
export function renderSceneFromPOV(
  self: Player,
  allPlayers: Player[],
  ambient?: AmbientSnapshot,
): string {
  const lines: string[] = [];
  const total = allPlayers.length;

  // ── 1. 圆桌几何:左右邻居 ──
  const { leftId, rightId } = neighbors(self.id, total);
  const left = allPlayers.find((p) => p.id === leftId);
  const right = allPlayers.find((p) => p.id === rightId);
  lines.push(`你坐在 ${self.id} 号位置上。左边坐着 ${describePlayer(left)},右边坐着 ${describePlayer(right)}。`);

  // 死者也列出来给 AI 一种"空椅子在那"的感受
  const dead = allPlayers.filter((p) => !p.alive);
  if (dead.length > 0) {
    lines.push(
      `场上有 ${dead.length} 个空椅子:` +
        dead
          .map((p) => `${p.id} 号 (${p.role}, ${p.deathReason ?? '未知死因'})`)
          .join('、'),
    );
  }

  // ── 2. 天气 ──
  if (ambient?.weather === 'rainy') {
    lines.push('天空下着大雨,雨水嗒嗒地敲在圆桌的木板上,你能感觉到肩膀有些湿冷。');
  } else if (ambient?.weather === 'sunny') {
    lines.push('天气晴好,阳光斜斜地洒在桌面上,空气干燥而温暖。');
  }

  // ── 3. 雨伞:谁撑伞了 ──
  if (ambient?.umbrellaStates) {
    const umbrellaSeats = Object.entries(ambient.umbrellaStates)
      .filter(([, holding]) => holding)
      .map(([id]) => Number(id))
      .filter((id) => allPlayers.find((p) => p.id === id)?.alive);
    if (umbrellaSeats.length > 0) {
      const selfHas = umbrellaSeats.includes(self.id);
      const others = umbrellaSeats.filter((id) => id !== self.id);
      const parts: string[] = [];
      if (selfHas) parts.push('你已经撑起了雨伞遮着头顶');
      if (others.length > 0) parts.push(`你看到 ${others.join('、')} 号也撑着伞`);
      lines.push(parts.join(',') + '。');
    }
  }

  // ── 4. 正在游走的人(脱离自己椅子) ──
  if (ambient?.roamingDecisions) {
    const roamers = Object.entries(ambient.roamingDecisions)
      .filter(([, want]) => want)
      .map(([id]) => Number(id))
      .filter((id) => id !== self.id && allPlayers.find((p) => p.id === id)?.alive);
    if (roamers.length > 0) {
      lines.push(`${roamers.join('、')} 号没坐在自己椅子上,在桌边来回踱步。`);
    }
  }

  // ── 5. 别人最近朝"我"扔的礼物(直接情绪触发) ──
  const myRecent = ambient?.recentGiftsReceived?.[self.id] ?? [];
  if (myRecent.length > 0) {
    const recent = myRecent.slice(-5); // 只看最近 5 个
    const flowers = recent.filter((g) => g.type === 'flower');
    const eggs = recent.filter((g) => g.type === 'egg');
    const segs: string[] = [];
    if (flowers.length > 0) {
      const senders = [...new Set(flowers.map((g) => g.fromId))];
      segs.push(`${senders.join('、')} 号给你扔了 🌹 鲜花(共 ${flowers.length} 朵)`);
    }
    if (eggs.length > 0) {
      const senders = [...new Set(eggs.map((g) => g.fromId))];
      segs.push(`${senders.join('、')} 号朝你砸了 🥚 臭鸡蛋(共 ${eggs.length} 颗)`);
    }
    if (segs.length > 0) {
      lines.push(`最近你身上发生的事:${segs.join(' / ')}。你可以在 thinking 里嘀咕你的真实感受,然后看着要不要在公开发言里回应。`);
    }
  }

  // ── 6. 全场态度气氛(谁受欢迎、谁被针对) ──
  if (ambient?.giftStats) {
    const summaries: string[] = [];
    for (const p of allPlayers) {
      if (!p.alive) continue;
      const s = ambient.giftStats[p.id];
      if (!s || s.flowers + s.eggs === 0) continue;
      const net = s.flowers - s.eggs;
      let tag = '中性';
      if (net >= 2) tag = '🌹 受欢迎';
      else if (net <= -2) tag = '🥚 被针对';
      summaries.push(`${p.id} 号:🌹${s.flowers}/🥚${s.eggs} (${tag})`);
    }
    if (summaries.length > 0) {
      lines.push(`场上态度气氛:${summaries.join(' · ')}`);
    }
  }

  // ── 7. 当前投票形势(只在 vote 阶段有数据) ──
  if (ambient?.voteCounts && Object.keys(ambient.voteCounts).length > 0) {
    const sorted = Object.entries(ambient.voteCounts)
      .map(([id, n]) => [Number(id), n] as const)
      .filter(([, n]) => n > 0)
      .sort(([, a], [, b]) => b - a);
    if (sorted.length > 0) {
      const segs = sorted.map(([id, n]) => `${id} 号 ${n} 票`).join(',');
      const top = sorted[0];
      let momentum = '';
      if (sorted.length === 1) {
        momentum = ` 目前只有 ${top[0]} 号被投。`;
      } else if (top[1] > sorted[1][1]) {
        momentum = ` ${top[0]} 号目前票数最高。`;
      } else {
        const topIds = sorted.filter(([, n]) => n === top[1]).map(([id]) => id);
        momentum = ` ${topIds.join('、')} 号目前平票。`;
      }
      lines.push(`📊 目前投票形势:${segs}。${momentum}`);
    }
  }

  return lines.join('\n');
}
