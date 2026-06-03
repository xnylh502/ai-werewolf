// 5 种身份的 SVG 图标。
// 风格统一:盾形底 + 内部专属图形 + 角色色。
// 在已知身份时叠在头像右下角,死亡翻牌时也用。

import type { Role } from '../game/types';

interface Props {
  role: Role;
  size?: number;
  className?: string;
}

export function RoleIcon({ role, size = 28, className }: Props) {
  return (
    <svg
      viewBox="0 0 32 32"
      width={size}
      height={size}
      className={`role-icon role-icon--${role} ${className ?? ''}`}
      aria-hidden
    >
      {/* 盾形底 */}
      <path
        d="M 16 1 L 30 5 L 30 17 Q 30 27 16 31 Q 2 27 2 17 L 2 5 Z"
        className="role-icon__shield"
      />
      {renderInner(role)}
    </svg>
  );
}

function renderInner(role: Role) {
  switch (role) {
    case 'wolf':
      // 狼头剪影 + 獠牙
      return (
        <g className="role-icon__fg">
          <path d="M 10 11 L 8 7 L 12 10 L 16 8 L 20 10 L 24 7 L 22 11 Q 24 14 24 17 Q 24 23 16 25 Q 8 23 8 17 Q 8 14 10 11 Z" />
          <circle cx="13" cy="16" r="1.3" fill="currentColor" opacity="0.9" />
          <circle cx="19" cy="16" r="1.3" fill="currentColor" opacity="0.9" />
          <path
            d="M 14 19 L 13 22 L 15 21 L 16 22 L 17 21 L 19 22 L 18 19 Z"
            fill="#fff"
          />
        </g>
      );
    case 'seer':
      // 眼睛 + 光晕(预言之眼)
      return (
        <g className="role-icon__fg">
          <ellipse cx="16" cy="17" rx="9" ry="5" fill="none" strokeWidth="1.8" />
          <circle cx="16" cy="17" r="3.2" fill="currentColor" />
          <circle cx="16" cy="17" r="1.3" fill="#fff" />
          {/* 射线 */}
          <line x1="16" y1="6" x2="16" y2="9" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="6" y1="9" x2="8" y2="11" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="26" y1="9" x2="24" y2="11" strokeWidth="1.4" strokeLinecap="round" />
        </g>
      );
    case 'witch':
      // 魔药瓶 + 尖帽
      return (
        <g className="role-icon__fg">
          {/* 尖帽 */}
          <path d="M 11 12 L 16 5 L 21 12 Z" fill="currentColor" />
          <rect x="10" y="12" width="12" height="2" fill="currentColor" />
          {/* 药瓶 */}
          <rect x="13" y="16" width="6" height="3" fill="currentColor" opacity="0.7" />
          <path
            d="M 12 19 Q 12 26 16 27 Q 20 26 20 19 Z"
            fill="currentColor"
          />
          <circle cx="16" cy="22" r="1.2" fill="#fff" opacity="0.85" />
        </g>
      );
    case 'hunter':
      // 帽子 + 步枪剪影
      return (
        <g className="role-icon__fg">
          {/* 帽子 */}
          <path d="M 8 12 L 24 12 L 22 8 L 10 8 Z" fill="currentColor" />
          <rect x="6" y="12" width="20" height="2" fill="currentColor" />
          {/* 步枪 */}
          <rect x="9" y="18" width="14" height="1.6" fill="currentColor" />
          <rect x="9" y="19.6" width="3" height="2.4" fill="currentColor" />
          <rect x="14" y="17" width="1.5" height="1.5" fill="currentColor" />
          <circle cx="22" cy="19" r="1.6" fill="currentColor" />
        </g>
      );
    case 'villager':
      // 麦穗 / 朴素图案
      return (
        <g className="role-icon__fg">
          <path
            d="M 16 7 L 16 25"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d="M 16 10 Q 12 11 11 14 Q 14 13 16 14 Z" fill="currentColor" />
          <path d="M 16 10 Q 20 11 21 14 Q 18 13 16 14 Z" fill="currentColor" />
          <path d="M 16 14 Q 12 15 11 18 Q 14 17 16 18 Z" fill="currentColor" />
          <path d="M 16 14 Q 20 15 21 18 Q 18 17 16 18 Z" fill="currentColor" />
          <path d="M 16 18 Q 12 19 11 22 Q 14 21 16 22 Z" fill="currentColor" />
          <path d="M 16 18 Q 20 19 21 22 Q 18 21 16 22 Z" fill="currentColor" />
        </g>
      );
  }
}
