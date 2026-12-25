// 玩家档案抽屉：点击任意座位从右侧滑入。
// 完整支持全部 8 个角色、严格遵循暗牌模式，不向非上帝视角剧透死因与隐藏身份。

import type { GameState, PrivateThought, PublicEvent } from '../game/types';
import { PHASE_LABEL, ROLE_LABEL } from '../game/types';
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

  const revealRoleOnDeath = state.options?.revealRoleOnDeath ?? false;
  const roleVisible = godMode || (!player.alive && revealRoleOnDeath) || Boolean(player.idiotRevealed);

  const myThoughts: PrivateThought[] = state.privateLog.filter((t) => t.playerId === selectedId);
  const myPublic: PublicEvent[] = state.publicLog.filter(
    (e) => e.speakerId === selectedId && (e.kind === 'speech' || e.kind === 'last_words' || e.kind === 'hunter_shot'),
  );
  const votesGiven = state.publicLog.filter((e) => e.kind === 'vote' && e.speakerId === selectedId);
  const votesReceived = state.publicLog.filter((e) => e.kind === 'vote' && e.targetId === selectedId);
  const failures = myThoughts.filter((t) => t.action?.startsWith('⚠️'));

  const statusText = player.alive
    ? player.isSheriff
      ? '在场 · 警长'
      : player.idiotRevealed
        ? '在场 · 已翻牌免死'
        : '在场'
    : godMode
      ? `已出局（${deathLabel(player.deathReason)}）`
      : '已出局';

  return (
    <>
      <div className="profile-backdrop" onClick={onClose} />
      <aside className="profile" role="dialog" aria-label={`${player.id} 号玩家档案`}>
        <header className="profile__header">
          <div className="profile__head-main">
            <Avatar seatId={player.id} size={52} dim={!player.alive} />
            <div className="profile__head-text">
              <h3 className="profile__name">{player.id} 号玩家</h3>
              <div className="profile__sub">
                <span className={roleVisible ? `role-${player.role}` : ''}>
                  {roleVisible ? ROLE_LABEL[player.role] : '身份未知'}
                </span>
                <span> · </span>
                <span>{statusText}</span>
              </div>
              {presetLabel && <div className="profile__model">模型：{presetLabel}</div>}
            </div>
          </div>
          <div className="profile__head-actions">
            {roleVisible && <RoleIcon role={player.role} size={38} />}
            <button type="button" className="ghost profile__close" onClick={onClose} aria-label="关闭档案">
              ✕
            </button>
          </div>
        </header>

        <div className="profile__body">
          {/* 能力与关键记录（仅上帝视角） */}
          {godMode && (
            <section className="profile__section">
              <h4>能力与记录</h4>
              <div className="profile__kv-list">
                {player.role === 'witch' && (
                  <>
                    <div className="profile__kv">
                      <span>解药</span>
                      <span className={player.witchHealUsed ? 'is-used' : 'is-ready'}>
                        {player.witchHealUsed ? '已使用' : '可用'}
                      </span>
                    </div>
                    <div className="profile__kv">
                      <span>毒药</span>
                      <span className={player.witchPoisonUsed ? 'is-used' : 'is-ready'}>
                        {player.witchPoisonUsed ? '已使用' : '可用'}
                      </span>
                    </div>
                  </>
                )}
                {player.role === 'seer' && (
                  <div className="profile__kv">
                    <span>查验记录</span>
                    <span>
                      {(state.records?.seerChecks ?? []).length === 0
                        ? '暂无'
                        : state.records.seerChecks
                            .map((c) => `D${c.day + 1}:${c.targetId}号(${c.isWolf ? '狼' : '好'})`)
                            .join('，')}
                    </span>
                  </div>
                )}
                {player.role === 'guard' && (
                  <div className="profile__kv">
                    <span>上一晚守护</span>
                    <span>
                      {player.lastGuardedTargetId != null ? `${player.lastGuardedTargetId} 号` : '无 / 空守'}
                    </span>
                  </div>
                )}
                {player.role === 'hunter' && (
                  <div className="profile__kv">
                    <span>开枪状态</span>
                    <span className={player.hunterCanShoot === false ? 'is-used' : 'is-ready'}>
                      {player.hunterCanShoot === false ? '已被毒封枪' : '可开枪'}
                    </span>
                  </div>
                )}
                {player.role === 'idiot' && (
                  <div className="profile__kv">
                    <span>免死翻牌</span>
                    <span>{player.idiotRevealed ? '已触发（无投票权）' : '尚未触发'}</span>
                  </div>
                )}
                {player.role === 'demon_hunter' && (
                  <div className="profile__kv">
                    <span>狩猎记录</span>
                    <span>
                      {(state.records?.demonHunterActions ?? []).length === 0
                        ? '暂无'
                        : state.records.demonHunterActions
                            .map((d) =>
                              d.targetId != null ? `N${d.day + 1}:猎${d.targetId}号` : `N${d.day + 1}:放弃`,
                            )
                            .join('，')}
                    </span>
                  </div>
                )}
                {(player.role === 'wolf' || player.role === 'villager') && (
                  <div className="profile__kv">
                    <span>风格倾向</span>
                    <span>{player.personality ? player.personality.name : '原生本色'}</span>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 内心独白流（仅上帝视角） */}
          {godMode && (
            <section className="profile__section">
              <div className="profile__section-head">
                <h4>内心独白</h4>
                <span className="profile__count">{myThoughts.length}</span>
                {failures.length > 0 && (
                  <span className="profile__count profile__count--warn">
                    {failures.length} 次重试
                  </span>
                )}
              </div>
              {myThoughts.length === 0 ? (
                <div className="profile__empty">尚无思考记录。</div>
              ) : (
                <div className="profile__timeline">
                  {myThoughts.map((t, i) => (
                    <div
                      key={i}
                      className={`profile-card ${t.action?.startsWith('⚠️') ? 'profile-card--warn' : ''}`}
                    >
                      <div className="profile-card__meta">
                        <span>
                          {t.day === 0 ? '序幕' : `第 ${t.day} 天`} · {PHASE_LABEL[t.phase] ?? t.phase}
                        </span>
                        {t.action && <span className="profile-card__act">{t.action}</span>}
                      </div>
                      <p className="profile-card__body">{t.thinking}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 公开发言 */}
          <section className="profile__section">
            <div className="profile__section-head">
              <h4>公开言行</h4>
              <span className="profile__count">{myPublic.length}</span>
            </div>
            {myPublic.length === 0 ? (
              <div className="profile__empty">尚无公开发言。</div>
            ) : (
              <div className="profile__timeline">
                {myPublic.map((e, i) => (
                  <div key={i} className="profile-card">
                    <div className="profile-card__meta">
                      <span>{e.day === 0 ? '初临圆桌' : `第 ${e.day} 天`}</span>
                      <span className="profile-card__act">
                        {e.kind === 'last_words' ? '遗言' : e.kind === 'hunter_shot' ? '开枪' : '发言'}
                      </span>
                    </div>
                    <p className="profile-card__body">{e.text}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 投票轨迹 */}
          <section className="profile__section">
            <h4>投票轨迹</h4>
            <div className="profile__vote-grid">
              <div className="profile__vote-col">
                <div className="profile__vote-label">投出（{votesGiven.length}）</div>
                {votesGiven.length === 0 ? (
                  <div className="profile__empty">无</div>
                ) : (
                  votesGiven.map((v, i) => (
                    <div key={i} className="profile__vote-item">
                      <span className="profile__vote-day">D{v.day}</span>
                      <span>{v.targetId !== undefined ? `→ ${v.targetId} 号` : '弃票'}</span>
                    </div>
                  ))
                )}
              </div>
              <div className="profile__vote-col">
                <div className="profile__vote-label">收到（{votesReceived.length}）</div>
                {votesReceived.length === 0 ? (
                  <div className="profile__empty">无</div>
                ) : (
                  votesReceived.map((v, i) => (
                    <div key={i} className="profile__vote-item">
                      <span className="profile__vote-day">D{v.day}</span>
                      <span>来自 {v.speakerId} 号</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>
      </aside>
    </>
  );
}

function deathLabel(reason: string | undefined): string {
  switch (reason) {
    case 'wolf_kill':
      return '狼人袭击';
    case 'witch_poison':
      return '女巫毒杀';
    case 'vote_out':
      return '投票放逐';
    case 'hunter_shot':
      return '猎人开枪';
    case 'demon_hunter_hunt':
      return '猎魔人狩猎';
    case 'demon_hunter_backfire':
      return '猎魔人反噬';
    case 'disconnect':
      return '中断退出';
    default:
      return '已离场';
  }
}
