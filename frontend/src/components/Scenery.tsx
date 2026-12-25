// 圆桌光影氛围背景：
// 白昼 / 初临：暖调油灯与晨光洒在胡桃木圆桌上，带细微纸纹与悬浮尘光
// 深夜：沉静深松木与冷月银光，清晰分辨昼夜交替，同时保持极高视觉质感与克制感

import type { Phase } from '../game/types';
import './Scenery.css';

interface Props {
  phase: Phase;
}

export function Scenery({ phase }: Props) {
  const isNight = phase.startsWith('night');
  const isIntro = phase === 'lobby' || phase === 'day_intro';
  const modeClass = isNight
    ? 'scenery--night'
    : isIntro
      ? 'scenery--intro'
      : 'scenery--day';

  return (
    <div className={`scenery ${modeClass}`} aria-hidden>
      {/* 顶灯 / 月光主光池 */}
      <div className="scenery__lamp" />
      <div className="scenery__ambient-glow" />

      {/* 实木圆桌与细黄铜镶边装饰环 */}
      <div className="scenery__table-surface">
        <div className="scenery__table-ring scenery__table-ring--outer" />
        <div className="scenery__table-ring scenery__table-ring--mid" />
        <div className="scenery__table-ring scenery__table-ring--inner" />
        <svg className="scenery__compass" viewBox="0 0 400 400" fill="none">
          <circle cx="200" cy="200" r="196" stroke="currentColor" strokeWidth="0.6" strokeDasharray="2 6" opacity="0.45" />
          <line x1="200" y1="8" x2="200" y2="24" stroke="currentColor" strokeWidth="0.8" opacity="0.5" />
          <line x1="200" y1="376" x2="200" y2="392" stroke="currentColor" strokeWidth="0.8" opacity="0.5" />
          <line x1="8" y1="200" x2="24" y2="200" stroke="currentColor" strokeWidth="0.8" opacity="0.5" />
          <line x1="376" y1="200" x2="392" y2="200" stroke="currentColor" strokeWidth="0.8" opacity="0.5" />
        </svg>
      </div>

      {/* 极轻微的有机光尘 */}
      <div className="scenery__motes">
        {Array.from({ length: 12 }).map((_, i) => (
          <span
            key={i}
            className="scenery__mote"
            style={{
              left: `${12 + ((i * 37) % 76)}%`,
              top: `${14 + ((i * 29) % 72)}%`,
              animationDelay: `${(i % 6) * 1.1}s`,
              animationDuration: `${9 + (i % 5) * 2}s`,
            }}
          />
        ))}
      </div>

      {/* 极细腻的有机胶片肌理，消除塑料感 */}
      <div className="scenery__grain" />
      <div className="scenery__vignette" />
    </div>
  );
}
