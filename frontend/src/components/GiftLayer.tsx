import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import './GiftLayer.css';

export interface FlyingGift {
  id: string;
  fromId: number;
  toId: number;
  type: 'flower' | 'egg';
  message?: string;
}

interface Props {
  flyingGifts: FlyingGift[];
  totalPlayers: number;
  onFinished: (giftId: string, toId: number, type: 'flower' | 'egg') => void;
}

export function GiftLayer({ flyingGifts, totalPlayers, onFinished }: Props) {
  // 根据座位号计算 calc 定位表达式
  function getSeatCoords(seatId: number): { top: string; left: string } {
    const i = seatId - 1; // 0-indexed
    const angle = (i / totalPlayers) * Math.PI * 2 - Math.PI / 2; // -90度开始
    return {
      top: `calc(50% + ${Math.sin(angle)} * var(--ring-r))`,
      left: `calc(50% + ${Math.cos(angle)} * var(--ring-r))`,
    };
  }

  return (
    <div className="gift-layer">
      {flyingGifts.map((gift) => {
        const start = getSeatCoords(gift.fromId);
        const end = getSeatCoords(gift.toId);

        const style = {
          '--start-left': start.left,
          '--end-left': end.left,
          '--start-top': start.top,
          '--end-top': end.top,
        } as CSSProperties;

        return (
          <div
            key={gift.id}
            className="gift-container"
            style={style}
            onAnimationEnd={(e) => {
              // 只需要在 container (X 轴) 动画结束时触发一次回调
              if (e.animationName === 'giftFlyX') {
                onFinished(gift.id, gift.toId, gift.type);
              }
            }}
          >
            <div className="gift-body">
              {gift.type === 'flower' ? '🌹' : '🥚'}
            </div>
          </div>
        );
      })}
    </div>
  );
}
