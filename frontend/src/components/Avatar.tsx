// 确定性头像:同一个 seatId 永远生成同一张脸。
// 用 SVG 拼:渐变底 + 头部轮廓 + 五官 + 装饰(帽子/胡子/眼镜),全部由 seedId 决定。

interface Props {
  seatId: number;
  size?: number;
  dim?: boolean;
}

export function Avatar({ seatId, size = 88, dim = false }: Props) {
  const hue = ((seatId * 53) % 360 + 360) % 360;
  const hue2 = (hue + 40) % 360;
  const skin = `oklch(${72 + (seatId % 3) * 5}% 0.08 ${30 + (seatId * 23) % 30})`;
  const hairHue = (seatId * 71) % 360;
  const hair = `oklch(${25 + (seatId % 4) * 5}% 0.07 ${hairHue})`;

  const hasGlasses = seatId % 3 === 0;
  const hasBeard = seatId % 4 === 1;
  const hasHat = seatId % 5 === 2;

  const gradId = `g-${seatId}`;

  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ opacity: dim ? 0.45 : 1, transition: 'opacity 220ms' }}
      aria-hidden
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="40%" r="70%">
          <stop offset="0%" stopColor={`oklch(72% 0.18 ${hue})`} />
          <stop offset="100%" stopColor={`oklch(38% 0.14 ${hue2})`} />
        </radialGradient>
      </defs>

      {/* 圆形底 */}
      <circle cx="50" cy="50" r="48" fill={`url(#${gradId})`} />

      {/* 头部 */}
      <ellipse cx="50" cy="50" rx="22" ry="26" fill={skin} />

      {/* 头发 */}
      <path
        d={`M 28 44 Q 50 22 72 44 Q 70 36 50 30 Q 30 36 28 44 Z`}
        fill={hair}
      />

      {/* 眼睛 */}
      <circle cx="42" cy="52" r="2.2" fill="oklch(18% 0.01 270)" />
      <circle cx="58" cy="52" r="2.2" fill="oklch(18% 0.01 270)" />

      {/* 嘴 */}
      <path
        d="M 44 64 Q 50 68 56 64"
        stroke="oklch(28% 0.06 30)"
        strokeWidth="1.6"
        strokeLinecap="round"
        fill="none"
      />

      {/* 胡子 */}
      {hasBeard && (
        <path
          d="M 40 65 Q 50 78 60 65 L 58 72 Q 50 76 42 72 Z"
          fill={hair}
          opacity="0.85"
        />
      )}

      {/* 眼镜 */}
      {hasGlasses && (
        <g
          stroke="oklch(20% 0.01 270)"
          strokeWidth="1.5"
          fill="none"
        >
          <circle cx="42" cy="52" r="5" />
          <circle cx="58" cy="52" r="5" />
          <line x1="47" y1="52" x2="53" y2="52" />
        </g>
      )}

      {/* 帽子 */}
      {hasHat && (
        <g>
          <rect x="32" y="26" width="36" height="4" rx="1" fill="oklch(28% 0.08 30)" />
          <rect x="38" y="14" width="24" height="14" rx="2" fill="oklch(28% 0.08 30)" />
        </g>
      )}
    </svg>
  );
}
