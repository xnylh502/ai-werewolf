import { memo, useState, useEffect } from 'react';
import type { CSSProperties } from 'react';
import type { Player, PrivateThought } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import { Avatar } from './Avatar';
import { RoleIcon } from './RoleIcon';
import './PlayerSeat.css';
import './RoleIcon.css';

interface Props {
  player: Player;
  latestThought?: PrivateThought;
  godMode: boolean;
  showBubble: boolean;
  speaking: boolean;
  thinking: boolean;
  marked: boolean; // 上帝视角:被狼人锁定但还没宣告
  voteTargetId?: number; // 这一轮投了谁(用于显示连线 / 标签)
  voteCount?: number; // 本轮被投了几票(用于头上显示)
  presetLabel?: string; // 该座位当前挂的 LLM 预设名(没有 = Mock)
  style?: CSSProperties;
  onClick?: (playerId: number) => void;
  isHoldingUmbrella?: boolean;
  weather?: 'sunny' | 'rainy';
  whisper?: { text: string; thinking: string };
  flowerCount?: number;
  eggCount?: number;
  hitEffect?: 'flower' | 'egg' | null;
}

export const PlayerSeat = memo(function PlayerSeat({
  player,
  latestThought,
  godMode,
  showBubble,
  speaking,
  thinking,
  marked,
  voteTargetId,
  voteCount,
  presetLabel,
  style,
  onClick,
  isHoldingUmbrella,
  weather,
  whisper,
  flowerCount,
  eggCount,
  hitEffect,
}: Props) {
  // 是否公开角色:死亡了所有人都能看,活着只有上帝能看
  const roleRevealed = !player.alive || godMode;
  const roleClass = `seat--${player.role}`;

  const [thoughtVisible, setThoughtVisible] = useState(false);
  useEffect(() => {
    if (latestThought) {
      setThoughtVisible(true);
      const timer = setTimeout(() => {
        setThoughtVisible(false);
      }, 10000); // 10秒后自动淡出消失
      return () => clearTimeout(timer);
    } else {
      setThoughtVisible(false);
    }
  }, [latestThought]);

  return (
    <div
      className={[
        'seat',
        roleClass,
        player.alive ? '' : 'seat--dead',
        speaking ? 'seat--speaking' : '',
        thinking ? 'seat--thinking' : '',
        onClick ? 'seat--clickable' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick ? () => onClick(player.id) : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick(player.id);
              }
            }
          : undefined
      }
    >
      <div className={`seat__avatar-wrap ${!player.alive ? 'seat__avatar-wrap--flipped' : ''}`}>
        {/* 正面:玩家头像 */}
        <div className="seat__face seat__face--front">
          {thinking && player.alive && <div className="seat__thinking-glow" />}
          <Avatar seatId={player.id} size={84} dim={false} />
          <div className="seat__id">{player.id}</div>
          {godMode && player.alive && (
            <div className="seat__role-badge">
              <RoleIcon role={player.role} size={28} />
            </div>
          )}
          {marked && player.alive && (
            <div className="seat__marked" title="今晚被狼人锁定">🩸</div>
          )}
        </div>

        {/* 背面:身份卡(死亡时翻出) */}
        <div className={`seat__face seat__face--back role-${player.role}`}>
          <RoleIcon role={player.role} size={56} />
          <div className="seat__back-label">{ROLE_LABEL[player.role]}</div>
          <div className="seat__back-id">{player.id} 号</div>
        </div>

        {speaking && <div className="seat__pulse" />}
        {thinking && player.alive && <div className="seat__thinking-pulse" />}
      </div>

      {player.isSheriff && (
        <div className="seat__sheriff-badge" title="本局警长">🎖️</div>
      )}

      {weather === 'rainy' && player.alive && isHoldingUmbrella && (
        <div className="seat__umbrella" title="已撑伞挡雨">🌂</div>
      )}

      {/* 鲜花 / 鸡蛋 累计角标 */}
      {flowerCount !== undefined && flowerCount > 0 && (
        <div className="seat__gift-badge seat__gift-badge--flower" title={`收到了 ${flowerCount} 朵鲜花`}>
          🌹 <span className="seat__gift-count">{flowerCount}</span>
        </div>
      )}
      {eggCount !== undefined && eggCount > 0 && (
        <div className="seat__gift-badge seat__gift-badge--egg" title={`被砸了 ${eggCount} 个臭鸡蛋`}>
          🥚 <span className="seat__gift-count">{eggCount}</span>
        </div>
      )}

      {/* 被击中的特效叠加图层 */}
      {hitEffect === 'egg' && (
        <div className="seat__hit-egg-overlay">
          <div className="egg-splat">🍳</div>
          <div className="egg-drip" />
        </div>
      )}
      {hitEffect === 'flower' && (
        <div className="seat__hit-flower-overlay">
          <div className="flower-petal petal-1">🌸</div>
          <div className="flower-petal petal-2">🌸</div>
          <div className="flower-petal petal-3">🌸</div>
        </div>
      )}

      <div className="seat__plate">
        <span className="seat__name">{player.id} 号</span>
        {roleRevealed && (
          <span className={`seat__role role-${player.role}`}>
            {ROLE_LABEL[player.role]}
          </span>
        )}
      </div>

      {presetLabel && (
        <div
          className={`seat__preset ${!player.alive ? 'seat__preset--offline' : ''}`}
          title={!player.alive ? 'AI 已离线' : `由 ${presetLabel} 驱动`}
        >
          {!player.alive ? '已离线' : presetLabel}
        </div>
      )}

      {godMode && player.role === 'witch' && player.alive && (
        <div className="seat__witch-badges">
          <span className={`witch-badge ${player.witchHealUsed ? 'used' : ''}`}>解</span>
          <span className={`witch-badge ${player.witchPoisonUsed ? 'used' : ''}`}>毒</span>
        </div>
      )}

      {voteTargetId !== undefined && player.alive && (
        <div className="seat__vote-tag">→ {voteTargetId}</div>
      )}

      {voteCount !== undefined && voteCount > 0 && (
        <div className="seat__vote-count" title={`收到 ${voteCount} 票`}>
          {voteCount}
        </div>
      )}

      {godMode && showBubble && latestThought && thoughtVisible && (
        <div className="seat__thought">
          <div className="seat__thought-action">{latestThought.action}</div>
          <div className="seat__thought-text">{latestThought.thinking}</div>
        </div>
      )}

      {whisper && whisper.text && player.alive && (
        <div className="seat__whisper" title={godMode ? `脑中嘀咕: ${whisper.thinking}` : undefined}>
          <span className="seat__whisper-dot">💬</span>
          <span className="seat__whisper-text">{whisper.text}</span>
        </div>
      )}
    </div>
  );
});
