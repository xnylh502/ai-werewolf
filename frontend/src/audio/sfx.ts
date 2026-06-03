// 音效播放器。
// 音频文件放在 public/sfx/(Kenney CC0 素材,可商用免署名)。Vite 把 public/ 映射到根路径,
// 所以引用 /sfx/xxx.ogg 即可。
//
// 用 HTMLAudioElement 池播放:每个音效预创建几个副本,允许同名音效叠播(比如连续投票 tick)。

export type SfxName =
  | 'night'
  | 'day'
  | 'wolf'
  | 'seer'
  | 'witch'
  | 'guard'
  | 'demonhunter'
  | 'hunter'
  | 'death'
  | 'safe'
  | 'vote'
  | 'voteresult'
  | 'speech'
  | 'sheriff'
  | 'win'
  | 'lose'
  | 'lastwords';

const FILES: Record<SfxName, string> = {
  night: '/sfx/night.ogg',
  day: '/sfx/day.ogg',
  wolf: '/sfx/wolf.ogg',
  seer: '/sfx/seer.ogg',
  witch: '/sfx/witch.ogg',
  guard: '/sfx/guard.ogg',
  demonhunter: '/sfx/demonhunter.ogg',
  hunter: '/sfx/hunter.ogg',
  death: '/sfx/death.wav',
  safe: '/sfx/safe.wav',
  vote: '/sfx/vote.wav',
  voteresult: '/sfx/voteresult.wav',
  speech: '/sfx/speech.wav',
  sheriff: '/sfx/sheriff.wav',
  win: '/sfx/win.wav',
  lose: '/sfx/lose.wav',
  lastwords: '/sfx/lastwords.wav',
};

// 每个音效的相对音量微调(素材本身响度不一致,手调平衡一下)
const GAIN: Partial<Record<SfxName, number>> = {
  death: 0.9,
  win: 0.9,
  vote: 0.7,
  speech: 0.45, // 发言提示音很频繁,压低别吵
  night: 0.8,
  day: 0.8,
  wolf: 0.85,
};

const POOL_SIZE = 3;

let enabled = true;
let masterVolume = 0.6;
const pools = new Map<SfxName, HTMLAudioElement[]>();
const cursors = new Map<SfxName, number>();

function getPool(name: SfxName): HTMLAudioElement[] {
  let pool = pools.get(name);
  if (!pool) {
    pool = [];
    for (let i = 0; i < POOL_SIZE; i++) {
      const a = new Audio(FILES[name]);
      a.preload = 'auto';
      pool.push(a);
    }
    pools.set(name, pool);
    cursors.set(name, 0);
  }
  return pool;
}

/** 预加载所有音效(在用户首次交互后调一次,避免首次播放卡顿) */
export function preloadSfx(): void {
  (Object.keys(FILES) as SfxName[]).forEach((name) => {
    const pool = getPool(name);
    pool.forEach((a) => {
      // 触发浏览器去 fetch
      a.load();
    });
  });
}

export function setSfxEnabled(v: boolean): void {
  enabled = v;
}

export function setSfxVolume(v: number): void {
  masterVolume = Math.max(0, Math.min(1, v));
}

/** 播放一个音效。enabled=false 时静默忽略。 */
export function playSfx(name: SfxName): void {
  if (!enabled) return;
  if (typeof window === 'undefined') return;
  const file = FILES[name];
  if (!file) return;

  const pool = getPool(name);
  const idx = cursors.get(name) ?? 0;
  const audio = pool[idx];
  cursors.set(name, (idx + 1) % pool.length);

  try {
    audio.currentTime = 0;
    audio.volume = masterVolume * (GAIN[name] ?? 0.7);
    // play() 返回 Promise,自动播放被拦截时静默吞掉
    const p = audio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    /* ignore */
  }
}
