import { memo } from 'react';
import type { CSSProperties } from 'react';
import type { Player, PrivateThought } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import { Avatar } from './Avatar';
import { RoleIcon } from './RoleIcon';
import './PlayerSeat.css';

interface Props {
  player: Player;
  latestThought?: PrivateThought;
  godMode: boolean;
  revealRoleOnDeath: boolean;
  showBubble: boolean;
  compact?: boolean;
  speaking: boolean;
  thinking: boolean;
  marked: boolean; // 上帝视角：当晚被狼人锁定
  voteTargetId?: number;
  voteCount?: number; // 支持 1.5 警长票权
  presetLabel?: string;
  style?: CSSProperties;
  onClick?: (playerId: number) => void;
}

export const PlayerSeat = memo(function PlayerSeat({
  player,
  latestThought,
  godMode,
  revealRoleOnDeath,
  showBubble,
  compact = false,
  speaking,
  thinking,
  marked,
  voteTargetId,
  voteCount,
  presetLabel,
  style,
  onClick,
}: Props) {
  const roleRevealed =
    godMode || (!player.alive && revealRoleOnDeath) || Boolean(player.idiotRevealed);
  const avatarSize = compact ? 58 : 72;

  return (
    <div
      className={[
        'seat',
        compact ? 'seat--compact' : '',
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
      aria-label={`${player.id} 号玩家${player.alive ? '' : '（已出局）'}`}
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
      <div className="seat__token-wrap">
        <div className={`seat__medallion ${!player.alive ? 'seat__medallion--flipped' : ''}`}>
          {/* 正面：精雕座位徽章 */}
          <div className="seat__face seat__face--front">
            <Avatar seatId={player.id} size={avatarSize} dim={false} />
            {roleRevealed && player.alive && (
              <div className="seat__role-emblem" title={ROLE_LABEL[player.role]}>
                <RoleIcon role={player.role} size={compact ? 22 : 26} />
              </div>
            )}
            {marked && player.alive && (
              <span className="seat__wolf-mark" title="今夜狼人目标" />
            )}
          </div>

          {/* 背面：出局覆面（暗牌模式下仅显示已出局，明牌/上帝模式下翻出身份纹章） */}
          <div className={`seat__face seat__face--back ${roleRevealed ? `role-${player.role}` : ''}`}>
            {roleRevealed ? (
              <>
                <RoleIcon role={player.role} size={compact ? 30 : 36} />
                <span className="seat__back-role">{ROLE_LABEL[player.role]}</span>
              </>
            ) : (
              <>
                <span className="seat__back-num">{player.id}</span>
                <span className="seat__back-out">已出局</span>
              </>
            )}
          </div>
        </div>

        {/* 柔和的发言 / 思考呼吸环 */}
        {speaking && <span className="seat__halo seat__halo--speaking" />}
        {thinking && player.alive && <span className="seat__halo seat__halo--thinking" />}

        {/* 警长印记 */}
        {player.isSheriff && player.alive && (
          <span className="seat__sheriff" title="现任警长（1.5 票）">
            警
          </span>
        )}

        {/* 白痴翻牌免死印记 */}
        {player.idiotRevealed && player.alive && (
          <span className="seat__idiot-tag" title="白痴已翻牌，无投票权">
            免
          </span>
        )}

        {/* 本轮得票计数 */}
        {voteCount !== undefined && voteCount > 0 && (
          <span className="seat__vote-count" title={`当前收到 ${voteCount} 票`}>
            {Number.isInteger(voteCount) ? voteCount : voteCount.toFixed(1)}
          </span>
        )}
      </div>

      {/* 底部名牌 */}
      <div className="seat__plate">
        <span className="seat__label">{player.id} 号</span>
        {roleRevealed && (
          <span className={`seat__role-text role-${player.role}`}>
            {ROLE_LABEL[player.role]}
          </span>
        )}
      </div>

      {/* 驱动模型名（简洁弱化展示） */}
      {presetLabel && (
        <div className="seat__model" title={presetLabel}>
          {presetLabel}
        </div>
      )}

      {/* 女巫药剂状态（仅上帝视角可见） */}
      {godMode && player.role === 'witch' && player.alive && (
        <div className="seat__potions" title="女巫药剂剩余状态">
          <span className={`seat__potion ${player.witchHealUsed ? 'is-used' : 'is-heal'}`}>
            解
          </span>
          <span className={`seat__potion ${player.witchPoisonUsed ? 'is-used' : 'is-poison'}`}>
            毒
          </span>
        </div>
      )}

      {/* 本轮投票指向 */}
      {voteTargetId !== undefined && player.alive && (
        <div className="seat__vote-arrow">→ {voteTargetId} 号</div>
      )}

      {/* 可选：上帝视角思考摘要小签 */}
      {godMode && showBubble && latestThought && player.alive && (
        <div className="seat__note">
          {latestThought.action && <div className="seat__note-act">{latestThought.action}</div>}
          <div className="seat__note-body">{latestThought.thinking}</div>
        </div>
      )}
    </div>
  );
});
