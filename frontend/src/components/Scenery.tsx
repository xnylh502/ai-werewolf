// 桌子下面那张背景图。
// 夜晚:深蓝渐变 + 月亮 + 飘动星点 + 远处烛火;白天:暖色 + 太阳 + 远景树影 + 晨雾飘动。
// 全 CSS + SVG,纯 GPU 合成,不画到 canvas。

import type { Phase } from '../game/types';
import './Scenery.css';

interface Props {
  phase: Phase;
}

export function Scenery({ phase }: Props) {
  const isNight = phase.startsWith('night');
  return (
    <div className={`scenery ${isNight ? 'scenery--night' : 'scenery--day'}`} aria-hidden>
      {/* 天空渐变(由 CSS 背景给出) */}

      {/* 太阳 / 月亮 */}
      <div className="scenery__sun" />
      <div className="scenery__moon">
        <span className="scenery__moon-crater" style={{ top: '32%', left: '40%' }} />
        <span className="scenery__moon-crater" style={{ top: '55%', left: '55%' }} />
        <span className="scenery__moon-crater" style={{ top: '40%', left: '65%' }} />
      </div>

      {/* 星空(夜晚) */}
      <div className="scenery__stars">
        {Array.from({ length: 60 }).map((_, i) => (
          <span
            key={i}
            className="scenery__star"
            style={
              {
                top: `${(i * 37) % 90}%`,
                left: `${(i * 53) % 100}%`,
                animationDelay: `${(i % 8) * 0.4}s`,
                '--star-size': `${(i % 3) + 1}px`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      {/* 飘动云雾 / 晨雾(白天) */}
      <div className="scenery__mist scenery__mist--a" />
      <div className="scenery__mist scenery__mist--b" />

      {/* 远景树影(白天黑夜各一种) */}
      <svg className="scenery__trees" viewBox="0 0 1000 200" preserveAspectRatio="none">
        <path
          d="M0 200 L0 130 L40 110 L80 140 L120 120 L160 150 L200 100 L240 130 L280 115 L320 145 L360 110 L400 135 L440 120 L480 150 L520 105 L560 130 L600 115 L640 145 L680 120 L720 100 L760 130 L800 110 L840 140 L880 120 L920 145 L960 110 L1000 130 L1000 200 Z"
          fill="currentColor"
        />
      </svg>

      {/* 萤火虫粒子(夜晚) */}
      <div className="scenery__fireflies">
        {Array.from({ length: 14 }).map((_, i) => (
          <span
            key={i}
            className="scenery__firefly"
            style={
              {
                left: `${(i * 73) % 95}%`,
                top: `${30 + ((i * 41) % 60)}%`,
                animationDelay: `${(i % 5) * 0.7}s`,
                animationDuration: `${5 + (i % 4)}s`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>
    </div>
  );
}
