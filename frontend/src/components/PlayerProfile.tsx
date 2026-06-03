// 玩家档案抽屉:点座位打开,从右侧滑入。
// 显示这个玩家从开局到现在的全部:思考流、公开发言/投票/遗言、状态变化、AI 校验失败记录。

import type { GameState, PublicEvent, PrivateThought } from '../game/types';
import { ROLE_LABEL, PHASE_LABEL } from '../game/types';
import { Avatar } from './Avatar';
import { RoleIcon } from './RoleIcon';
import './PlayerProfile.css';

interface Props {
  state: GameState;
  selectedId: number | null;
  godMode: boolean;
  presetLabel?: string;
  onClose: () => void;
}

export function PlayerProfile({ state, selectedId, godMode, presetLabel, onClose }: Props) {
  if (selectedId === null) return null;
  const player = state.players.find((p) => p.id === selectedId);
  if (!player) return null;

  const roleVisible = !player.alive || godMode;

  const myThoughts: PrivateThought[] = state.privateLog.filter((t) => t.playerId === selectedId);
  const myPublic: PublicEvent[] = state.publicLog.filter(
    (e) => e.speakerId === selectedId && e.kind !== 'phase_change',
  );
  const votesGiven = state.publicLog.filter(
    (e) => e.kind === 'vote' && e.speakerId === selectedId,
  );
  const votesReceived = state.publicLog.filter(
    (e) => e.kind === 'vote' && e.targetId === selectedId,
  );
  const failures = myThoughts.filter((t) => t.action?.startsWith('⚠️'));

  return (
    <>
      <div className="profile-backdrop" onClick={onClose} />
      <aside className="profile" role="dialog">
        <header className="profile__header">
          <div className="profile__head-main">
            <Avatar seatId={player.id} size={56} dim={!player.alive} />
            <div className="profile__head-text">
              <div className="profile__name">{player.id} 号玩家</div>
              <div className="profile__sub">
                {roleVisible ? ROLE_LABEL[player.role] : '身份未公开'} ·{' '}
                {player.alive ? '存活' : `已阵亡(${deathLabel(player.deathReason)})`}
              </div>
              {presetLabel && (
                <div className="profile__model">
                  {player.alive ? `🤖 ${presetLabel}` : `🤖 ${presetLabel} · 已离线`}
                </div>
              )}
            </div>
          </div>
          <div className="profile__head-actions">
            {roleVisible && <RoleIcon role={player.role} size={48} />}
            <button className="profile__close" onClick={onClose}>
              ✕
            </button>
          </div>
        </header>

        <div className="profile__body">
          {/* ────── 思考流(仅上帝可见) ────── */}
          {godMode && (
            <section className="profile__section">
              <h3>
                思考流
                <span className="profile__count">{myThoughts.length}</span>
                {failures.length > 0 && (
                  <span className="profile__count profile__count--warn">
                    {failures.length} 次校验失败
                  </span>
                )}
              </h3>
              {myThoughts.length === 0 ? (
                <div className="profile__empty">还没有任何思考记录</div>
              ) : (
                <div className="profile__timeline">
                  {myThoughts.map((t, i) => (
                    <div
                      key={i}
                      className={`profile-thought ${
                        t.action?.startsWith('⚠️') ? 'profile-thought--fail' : ''
                      }`}
                    >
                      <div className="profile-thought__head">
                        <span className="profile-thought__day">
                          第 {t.day} 天 · {PHASE_LABEL[t.phase]}
                        </span>
                        {t.action && (
                          <span className="profile-thought__action">{t.action}</span>
                        )}
                      </div>
                      <div className="profile-thought__body">{t.thinking}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* ────── 公开行为 ────── */}
          <section className="profile__section">
            <h3>
              公开行为
              <span className="profile__count">{myPublic.length}</span>
            </h3>
            {myPublic.length === 0 ? (
              <div className="profile__empty">还没有公开行为</div>
            ) : (
              <div className="profile__timeline">
                {myPublic.map((e, i) => (
                  <div key={i} className={`profile-event profile-event--${e.kind}`}>
                    <div className="profile-event__head">
                      <span className="profile-event__day">第 {e.day} 天</span>
                      <span className="profile-event__kind">{kindLabel(e.kind)}</span>
                    </div>
                    <div className="profile-event__body">{e.text}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* ────── 投票记录 ────── */}
          <section className="profile__section">
            <h3>投票记录</h3>
            <div className="profile__vote-grid">
              <div className="profile__vote-col">
                <div className="profile__vote-label">投出</div>
                {votesGiven.length === 0 && <div className="profile__empty">无</div>}
                {votesGiven.map((v, i) => (
                  <div key={i} className="profile__vote-row">
                    <span className="profile__vote-day">D{v.day}</span>
                    <span>{v.text.replace(`${selectedId} 号 → `, '→ ')}</span>
                  </div>
                ))}
              </div>
              <div className="profile__vote-col">
                <div className="profile__vote-label">收到</div>
                {votesReceived.length === 0 && <div className="profile__empty">无</div>}
                {votesReceived.map((v, i) => (
                  <div key={i} className="profile__vote-row">
                    <span className="profile__vote-day">D{v.day}</span>
                    <span>{v.text.split(' → ')[0]}</span>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* ────── 状态汇总 ────── */}
          {godMode && (
            <section className="profile__section">
              <h3>能力状态</h3>
              <div className="profile__status-grid">
                {player.role === 'witch' && (
                  <>
                    <div className="profile__status-row">
                      <span>解药</span>
                      <span className={player.witchHealUsed ? 'used' : 'available'}>
                        {player.witchHealUsed ? '已用' : '可用'}
                      </span>
                    </div>
                    <div className="profile__status-row">
                      <span>毒药</span>
                      <span className={player.witchPoisonUsed ? 'used' : 'available'}>
                        {player.witchPoisonUsed ? '已用' : '可用'}
                      </span>
                    </div>
                  </>
                )}
                {player.role === 'hunter' && (
                  <div className="profile__status-row">
                    <span>开枪能力</span>
                    <span className={player.hunterCanShoot === false ? 'used' : 'available'}>
                      {player.hunterCanShoot === false ? '被封(毒)' : '可开枪'}
                    </span>
                  </div>
                )}
                {(player.role === 'villager' ||
                  player.role === 'seer' ||
                  player.role === 'wolf') && (
                  <div className="profile__status-row">
                    <span>特殊能力</span>
                    <span>—</span>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}

function deathLabel(reason: string | undefined): string {
  switch (reason) {
    case 'wolf_kill':
      return '被狼刀';
    case 'witch_poison':
      return '被女巫毒';
    case 'vote_out':
      return '被投票出局';
    case 'hunter_shot':
      return '被猎人开枪';
    case 'disconnect':
      return '连接中断被踢';
    default:
      return '原因不明';
  }
}

function kindLabel(kind: PublicEvent['kind']): string {
  switch (kind) {
    case 'speech':
      return '发言';
    case 'last_words':
      return '遗言';
    case 'vote':
      return '投票';
    case 'hunter_shot':
      return '开枪';
    case 'announce_death':
      return '死讯';
    case 'no_death':
      return '平安';
    case 'vote_result':
      return '投票结果';
    case 'game_over':
      return '终局';
    default:
      return '';
  }
}
