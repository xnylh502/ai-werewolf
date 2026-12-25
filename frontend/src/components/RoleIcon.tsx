// 全部 8 种身份的统一精雕线条纹章 SVG 图标
// 覆盖：wolf / villager / seer / witch / hunter / guard / idiot / demon_hunter

import type { Role } from '../game/types';
import './RoleIcon.css';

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
      <circle cx="16" cy="16" r="14.5" className="role-icon__disc" />
      <circle cx="16" cy="16" r="12" className="role-icon__ring" />
      {renderEmblem(role)}
    </svg>
  );
}

function renderEmblem(role: Role) {
  switch (role) {
    case 'wolf':
      // 狼首与弯月尖耳
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M 10 13 L 9 7.5 L 13.5 11 L 16 10 L 18.5 11 L 23 7.5 L 22 13 L 23 18 L 16 24 L 9 18 Z" />
          <line x1="13" y1="15.5" x2="14.4" y2="16.2" />
          <line x1="19" y1="15.5" x2="17.6" y2="16.2" />
          <path d="M 14.5 19.5 L 16 21 L 17.5 19.5" />
        </g>
      );
    case 'seer':
      // 洞察之眼与星芒
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M 7.5 16.5 Q 16 9.5 24.5 16.5 Q 16 23.5 7.5 16.5 Z" />
          <circle cx="16" cy="16.5" r="2.8" fill="currentColor" stroke="none" />
          <line x1="16" y1="7.5" x2="16" y2="9.8" />
          <line x1="10.2" y1="9.5" x2="11.6" y2="11.2" />
          <line x1="21.8" y1="9.5" x2="20.4" y2="11.2" />
        </g>
      );
    case 'witch':
      // 炼金细颈药瓶与星点
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="13" y1="8.5" x2="19" y2="8.5" />
          <path d="M 14 8.5 L 14 12.5 L 9.5 20.5 Q 9 23.5 12 23.5 L 20 23.5 Q 23 23.5 22.5 20.5 L 18 12.5 L 18 8.5" />
          <path d="M 11.2 18.5 Q 16 17 20.8 18.5" />
          <circle cx="16" cy="21" r="1" fill="currentColor" stroke="none" />
        </g>
      );
    case 'hunter':
      // 十字准星与羽箭
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="16" cy="16" r="6.5" />
          <circle cx="16" cy="16" r="1.5" fill="currentColor" stroke="none" />
          <line x1="16" y1="7" x2="16" y2="11.5" />
          <line x1="16" y1="20.5" x2="16" y2="25" />
          <line x1="7" y1="16" x2="11.5" y2="16" />
          <line x1="20.5" y1="16" x2="25" y2="16" />
        </g>
      );
    case 'guard':
      // 徽盾与中脊
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M 16 7.5 L 23 10.5 L 23 16.5 Q 23 21.8 16 24.5 Q 9 21.8 9 16.5 L 9 10.5 Z" />
          <line x1="16" y1="8.5" x2="16" y2="23.5" opacity="0.6" />
          <line x1="10" y1="15" x2="22" y2="15" opacity="0.6" />
        </g>
      );
    case 'idiot':
      // 三铃弄臣冠
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M 9.5 21 L 22.5 21 L 23.5 13.5 L 18.5 16.5 L 16 10.5 L 13.5 16.5 L 8.5 13.5 Z" />
          <circle cx="8.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="16" cy="9" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="23.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
        </g>
      );
    case 'demon_hunter':
      // 交叉双刃
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="10" y1="9" x2="22" y2="23" />
          <line x1="22" y1="9" x2="10" y2="23" />
          <line x1="10" y1="19" x2="14" y2="23" />
          <line x1="22" y1="19" x2="18" y2="23" />
          <circle cx="16" cy="10" r="1.3" fill="currentColor" stroke="none" />
        </g>
      );
    case 'villager':
    default:
      // 麦穗
      return (
        <g className="role-icon__fg" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="16" y1="8.5" x2="16" y2="24" />
          <path d="M 16 11.5 Q 11.5 11.5 11 14.5 Q 14.5 14.5 16 13" />
          <path d="M 16 11.5 Q 20.5 11.5 21 14.5 Q 17.5 14.5 16 13" />
          <path d="M 16 16 Q 11.5 16 11 19 Q 14.5 19 16 17.5" />
          <path d="M 16 16 Q 20.5 16 21 19 Q 17.5 19 16 17.5" />
        </g>
      );
  }
}
