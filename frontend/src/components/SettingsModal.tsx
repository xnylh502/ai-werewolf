// 设置弹窗：模型与座位分配 + 板子与核心规则 + 观战与音效 + 当前规则速览。

import { useState } from 'react';
import type { AppSettings } from '../state/settings';
import { MOCK_ASSIGNMENT, PERSONALITY_NONE, PERSONALITY_RANDOM } from '../state/settings';
import {
  NINE_PLAYER_ROLES,
  PERSONALITIES,
  SEVEN_PLAYER_ROLES,
  TWELVE_PLAYER_ROLES,
} from '../game/rules';
import type { LLMPreset, PresetsApi } from '../state/presets';
import type { Role } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import { RoleIcon } from './RoleIcon';
import './SettingsModal.css';

const AVAILABLE_ROLES: Role[] = [
  'wolf',
  'villager',
  'seer',
  'witch',
  'hunter',
  'guard',
  'idiot',
  'demon_hunter',
];

type TabId = 'ai' | 'board' | 'view' | 'rules';
const TABS: { id: TabId; label: string }[] = [
  { id: 'ai', label: '模型与座位' },
  { id: 'board', label: '板子与规则' },
  { id: 'view', label: '观战与音效' },
  { id: 'rules', label: '当前规则' },
];

interface Props {
  open: boolean;
  settings: AppSettings;
  presetsApi: PresetsApi;
  onChange: (patch: Partial<AppSettings>) => void;
  onClose: () => void;
  onRestart: () => void;
}

export function SettingsModal({
  open,
  settings,
  presetsApi,
  onChange,
  onClose,
  onRestart,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('ai');
  const [benchmarkResults, setBenchmarkResults] = useState<
    Record<string, { testing: boolean; latency?: number; error?: string }>
  >({});
  const [benchmarking, setBenchmarking] = useState(false);

  if (!open) return null;

  const gameSize = settings.useCustomRoles
    ? Math.max(3, settings.customRoles.length)
    : settings.gameSize ?? 7;
  const seatIds = Array.from({ length: gameSize }, (_, i) => i + 1);

  const customRoles = settings.customRoles ?? [];
  const roleCounts: Record<Role, number> = {
    wolf: 0,
    villager: 0,
    seer: 0,
    witch: 0,
    hunter: 0,
    guard: 0,
    idiot: 0,
    demon_hunter: 0,
  };
  for (const r of customRoles) {
    if (roleCounts[r] !== undefined) roleCounts[r] += 1;
  }

  const godCount =
    roleCounts.seer +
    roleCounts.witch +
    roleCounts.hunter +
    roleCounts.guard +
    roleCounts.idiot +
    roleCounts.demon_hunter;

  const validationErrors: string[] = [];
  if (settings.useCustomRoles) {
    if (roleCounts.wolf === 0) validationErrors.push('至少需要配置 1 名狼人');
    if (godCount + roleCounts.villager === 0) validationErrors.push('至少需要配置 1 名好人');
    if (customRoles.length < 3) validationErrors.push('总人数不能少于 3 人');
    if (customRoles.length > 16) validationErrors.push('建议总人数不超过 16 人以保持桌面清晰');
  }

  function handleAddRole(role: Role) {
    const nextRoles = [...customRoles, role];
    onChange({ customRoles: nextRoles, gameSize: nextRoles.length });
  }

  function handleRemoveRole(role: Role) {
    const idx = customRoles.indexOf(role);
    if (idx === -1) return;
    const nextRoles = [...customRoles];
    nextRoles.splice(idx, 1);
    onChange({ customRoles: nextRoles, gameSize: nextRoles.length });
  }

  function assignAll(presetId: string) {
    const next: Record<number, string> = {};
    for (const id of seatIds) next[id] = presetId;
    onChange({ playerAssignments: next });
  }

  async function testPresetSpeed(preset: LLMPreset) {
    setBenchmarkResults((prev) => ({ ...prev, [preset.id]: { testing: true } }));
    const startTime = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    let gotByte = false;

    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          baseURL: preset.baseURL.trim(),
          apiKey: preset.apiKey.trim(),
          model: preset.model.trim(),
          messages: [{ role: 'user', content: '你好' }],
          temperature: 0.1,
          max_tokens: 40,
          stream: true,
        }),
      });

      if (!resp.ok || !resp.body) {
        const text = await resp.text().catch(() => '');
        clearTimeout(timer);
        setBenchmarkResults((prev) => ({
          ...prev,
          [preset.id]: { testing: false, error: `HTTP ${resp.status}: ${text.slice(0, 48)}` },
        }));
        return;
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let lineEnd: number;
        while ((lineEnd = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, lineEnd).trim();
          buf = buf.slice(lineEnd + 1);
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const ev = JSON.parse(dataStr);
            const delta = ev.choices?.[0]?.delta ?? {};
            if (
              (typeof delta.content === 'string' && delta.content.length > 0) ||
              (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) ||
              (typeof delta.reasoning === 'string' && delta.reasoning.length > 0)
            ) {
              gotByte = true;
              break;
            }
          } catch {
            /* ignore partial chunk */
          }
        }
        if (gotByte) break;
      }

      clearTimeout(timer);
      const duration = Date.now() - startTime;
      await reader.cancel().catch(() => {});

      setBenchmarkResults((prev) => ({
        ...prev,
        [preset.id]: gotByte
          ? { testing: false, latency: duration }
          : { testing: false, error: '连接结束但未收到输出' },
      }));
    } catch (err) {
      clearTimeout(timer);
      if (gotByte) return;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setBenchmarkResults((prev) => ({
        ...prev,
        [preset.id]: {
          testing: false,
          error: isAbort ? '超时（60s 无响应）' : err instanceof Error ? err.message : '请求异常',
        },
      }));
    }
  }

  async function handleBenchmarkAll() {
    if (benchmarking) return;
    setBenchmarking(true);
    await Promise.allSettled(presetsApi.presets.map((p) => testPresetSpeed(p)));
    setBenchmarking(false);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="对局设置">
        <header className="settings-modal__header">
          <h2>圆桌设置</h2>
          <button type="button" className="ghost settings-modal__close" onClick={onClose} aria-label="关闭设置">
            ✕
          </button>
        </header>

        <div className="settings-modal__body">
          <nav className="settings-modal__nav">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`settings-modal__nav-item ${activeTab === t.id ? 'active' : ''}`}
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="settings-modal__content">
            {/* ── 1. 模型与座位 ── */}
            {activeTab === 'ai' && (
              <>
                <section className="settings-section">
                  <div className="settings-section__head">
                    <h3>模型预设库</h3>
                    {presetsApi.syncing && <span className="settings-badge">同步中…</span>}
                    <button
                      type="button"
                      className="settings-sm-btn"
                      disabled={benchmarking || presetsApi.presets.length === 0}
                      onClick={handleBenchmarkAll}
                    >
                      {benchmarking ? '并发测速中…' : '并发检测首字延迟'}
                    </button>
                  </div>
                  <p className="settings-hint">
                    支持任何 OpenAI 兼容接口（DeepSeek / OpenAI / Claude 代理 / Kimi / Ollama 等），持久保存在本地{' '}
                    <code>backend/data/llm-presets.json</code>。
                  </p>

                  <div className="preset-list">
                    {presetsApi.presets.length === 0 && !creating && (
                      <div className="preset-empty">暂未添加模型配置，当前将使用内置 Mock 演示。</div>
                    )}
                    {presetsApi.presets.map((p) =>
                      editingId === p.id ? (
                        <PresetForm
                          key={p.id}
                          initial={p}
                          onSave={(patch) => {
                            presetsApi.update(p.id, patch);
                            setEditingId(null);
                          }}
                          onCancel={() => setEditingId(null)}
                        />
                      ) : (
                        <PresetRow
                          key={p.id}
                          preset={p}
                          inUseCount={Object.values(settings.playerAssignments).filter((v) => v === p.id).length}
                          benchmark={benchmarkResults[p.id]}
                          onEdit={() => setEditingId(p.id)}
                          onDelete={() => {
                            if (confirm(`确认删除预设「${p.name}」？`)) presetsApi.remove(p.id);
                          }}
                        />
                      ),
                    )}

                    {creating ? (
                      <PresetForm
                        onSave={(p) => {
                          const created = presetsApi.add(p);
                          if (presetsApi.presets.length === 0) assignAll(created.id);
                          setCreating(false);
                        }}
                        onCancel={() => setCreating(false)}
                      />
                    ) : (
                      <button type="button" className="preset-add-btn" onClick={() => setCreating(true)}>
                        + 添加模型预设
                      </button>
                    )}
                  </div>
                </section>

                <section className="settings-section">
                  <h3>座位模型分配（共 {gameSize} 座）</h3>
                  <p className="settings-hint">
                    为不同座位指派不同模型，可以观察它们在不加人设约束下的原生推理与风格碰撞。
                  </p>
                  {presetsApi.presets.length > 0 && (
                    <div className="quick-row">
                      <span>一键填充：</span>
                      {presetsApi.presets.map((p) => (
                        <button key={p.id} type="button" className="settings-sm-btn" onClick={() => assignAll(p.id)}>
                          全座用「{p.name}」
                        </button>
                      ))}
                      <button type="button" className="settings-sm-btn" onClick={() => assignAll(MOCK_ASSIGNMENT)}>
                        全座 Mock
                      </button>
                    </div>
                  )}

                  <div className="seat-grid">
                    {seatIds.map((id) => {
                      const current = settings.playerAssignments[id] ?? MOCK_ASSIGNMENT;
                      return (
                        <div key={id} className="seat-assign-row">
                          <span className="seat-assign-row__id">{id} 号</span>
                          <select
                            value={current}
                            onChange={(e) =>
                              onChange({
                                playerAssignments: {
                                  ...settings.playerAssignments,
                                  [id]: e.target.value,
                                },
                              })
                            }
                          >
                            <option value={MOCK_ASSIGNMENT}>Mock（本地演示）</option>
                            {presetsApi.presets.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} · {p.model}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </>
            )}

            {/* ── 2. 板子与规则 ── */}
            {activeTab === 'board' && (
              <>
                <section className="settings-section">
                  <h3>人数与身份配置</h3>
                  <div className="seg-tabs">
                    <button
                      type="button"
                      className={!settings.useCustomRoles ? 'active' : ''}
                      onClick={() => onChange({ useCustomRoles: false })}
                    >
                      标准板子
                    </button>
                    <button
                      type="button"
                      className={settings.useCustomRoles ? 'active' : ''}
                      onClick={() => {
                        if (!settings.customRoles || settings.customRoles.length === 0) {
                          const base =
                            settings.gameSize === 9
                              ? NINE_PLAYER_ROLES
                              : settings.gameSize === 12
                                ? TWELVE_PLAYER_ROLES
                                : SEVEN_PLAYER_ROLES;
                          onChange({
                            useCustomRoles: true,
                            customRoles: [...base],
                            gameSize: base.length,
                          });
                        } else {
                          onChange({ useCustomRoles: true });
                        }
                      }}
                    >
                      自定义配比
                    </button>
                  </div>

                  {!settings.useCustomRoles ? (
                    <select
                      value={settings.gameSize}
                      onChange={(e) => {
                        const nextSize = Number(e.target.value);
                        onChange({
                          gameSize: nextSize,
                          enableSheriff: nextSize >= 9,
                        });
                      }}
                    >
                      <option value={7}>7 人标准局（2 狼 / 2 民 / 预言家·女巫·猎人）</option>
                      <option value={9}>9 人标准局（3 狼 / 3 民 / 预言家·女巫·猎人）</option>
                      <option value={12}>12 人标准局（4 狼 / 4 民 / 预言家·女巫·猎人·猎魔人）</option>
                    </select>
                  ) : (
                    <div className="custom-roles">
                      <div className="custom-roles__grid">
                        {AVAILABLE_ROLES.map((role) => (
                          <div key={role} className="custom-role-item">
                            <div className="custom-role-item__name">
                              <RoleIcon role={role} size={22} />
                              <span>{ROLE_LABEL[role]}</span>
                            </div>
                            <div className="custom-role-item__ctrl">
                              <button
                                type="button"
                                disabled={roleCounts[role] <= 0}
                                onClick={() => handleRemoveRole(role)}
                              >
                                −
                              </button>
                              <span className="custom-role-item__cnt">{roleCounts[role]}</span>
                              <button type="button" onClick={() => handleAddRole(role)}>
                                +
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="custom-roles__summary">
                        狼人 {roleCounts.wolf} · 平民 {roleCounts.villager} · 神职 {godCount} · 共 {customRoles.length} 人
                      </div>
                      {validationErrors.length > 0 && (
                        <div className="custom-roles__err">
                          {validationErrors.map((e, i) => (
                            <div key={i}>{e}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </section>

                <section className="settings-section">
                  <h3>对局体验开关</h3>
                  <label className="toggle-row">
                    <div>
                      <div className="toggle-row__title">开局「初临圆桌」破冰环节</div>
                      <div className="toggle-row__desc">
                        第一夜前每人自然打一声招呼，增强刚坐上陌生圆桌的初见与探索感
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.enableFirstMeet}
                      onChange={(e) => onChange({ enableFirstMeet: e.target.checked })}
                    />
                  </label>

                  <label className="toggle-row">
                    <div>
                      <div className="toggle-row__title">第 1 天警长竞选（1.5 票权）</div>
                      <div className="toggle-row__desc">
                        在公布第一夜死讯之前进行警长竞选与投票，警长可决定发言顺序
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.enableSheriff}
                      onChange={(e) => onChange({ enableSheriff: e.target.checked })}
                    />
                  </label>

                  <label className="toggle-row">
                    <div>
                      <div className="toggle-row__title">出局后向全场翻牌公开身份</div>
                      <div className="toggle-row__desc">
                        默认关闭（标准暗牌推理，AI 与非上帝视角均无法从出局者身上直接看到身份）
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.revealRoleOnDeath}
                      onChange={(e) => onChange({ revealRoleOnDeath: e.target.checked })}
                    />
                  </label>
                </section>

                <section className="settings-section">
                  <h3>表达倾向（默认原生本色，建议保持空白）</h3>
                  <p className="settings-hint">
                    默认不附加任何性格标签，避免 AI 刻意表演。如需微调某座位的表达偏好，可在此单独指定。
                  </p>
                  <div className="quick-row">
                    <button
                      type="button"
                      className="settings-sm-btn"
                      onClick={() => {
                        const next: Record<number, string> = {};
                        for (const id of seatIds) next[id] = PERSONALITY_NONE;
                        onChange({ personalityAssignments: next });
                      }}
                    >
                      全座恢复原生本色
                    </button>
                    <button
                      type="button"
                      className="settings-sm-btn"
                      onClick={() => {
                        const next: Record<number, string> = {};
                        for (const id of seatIds) next[id] = PERSONALITY_RANDOM;
                        onChange({ personalityAssignments: next });
                      }}
                    >
                      全座随机轻微倾向
                    </button>
                  </div>
                  <div className="seat-grid">
                    {seatIds.map((id) => (
                      <div key={`p-${id}`} className="seat-assign-row">
                        <span className="seat-assign-row__id">{id} 号</span>
                        <select
                          value={settings.personalityAssignments[id] ?? PERSONALITY_NONE}
                          onChange={(e) =>
                            onChange({
                              personalityAssignments: {
                                ...settings.personalityAssignments,
                                [id]: e.target.value,
                              },
                            })
                          }
                        >
                          <option value={PERSONALITY_NONE}>原生本色（推荐）</option>
                          <option value={PERSONALITY_RANDOM}>随机轻微倾向</option>
                          {PERSONALITIES.map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}

            {/* ── 3. 观战与音效 ── */}
            {activeTab === 'view' && (
              <section className="settings-section">
                <h3>观战与音效</h3>
                <label className="slider-field">
                  <div className="slider-field__head">
                    <span>自动推进步间停顿</span>
                    <span className="slider-field__val">{(settings.autoPlaySpeedMs / 1000).toFixed(1)} 秒</span>
                  </div>
                  <input
                    type="range"
                    min={600}
                    max={5000}
                    step={200}
                    value={settings.autoPlaySpeedMs}
                    onChange={(e) => onChange({ autoPlaySpeedMs: Number(e.target.value) })}
                  />
                </label>

                <label className="toggle-row">
                  <div>
                    <div className="toggle-row__title">上帝视角</div>
                    <div className="toggle-row__desc">显示全部真实身份、夜间连线与内心独白流</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.godMode}
                    onChange={(e) => onChange({ godMode: e.target.checked })}
                  />
                </label>

                <label className="toggle-row">
                  <div>
                    <div className="toggle-row__title">座位下方常驻思考摘要小签</div>
                    <div className="toggle-row__desc">仅在上帝视角生效，开启后会在座位下方叠一层简短内心备注</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.showThoughtBubbles}
                    onChange={(e) => onChange({ showThoughtBubbles: e.target.checked })}
                  />
                </label>

                <label className="toggle-row">
                  <div>
                    <div className="toggle-row__title">对局音效</div>
                    <div className="toggle-row__desc">昼夜交替、投票、出局与终局轻提示音</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.soundEnabled}
                    onChange={(e) => onChange({ soundEnabled: e.target.checked })}
                  />
                </label>

                <label className="slider-field">
                  <div className="slider-field__head">
                    <span>音效音量</span>
                    <span className="slider-field__val">{Math.round(settings.soundVolume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(settings.soundVolume * 100)}
                    onChange={(e) => onChange({ soundVolume: Number(e.target.value) / 100 })}
                  />
                </label>
              </section>
            )}

            {/* ── 4. 当前规则速览 ── */}
            {activeTab === 'rules' && (
              <section className="settings-section">
                <h3>当前板子规则说明</h3>
                <ul className="rules-list">
                  <li>
                    <strong>胜负判定（屠边）</strong>：杀光全部狼人则好人获胜；杀光全部平民或全部神职则狼人获胜。
                  </li>
                  <li>
                    <strong>同时暗投</strong>：白天发言结束后所有有投票权的存活玩家独立暗投，同时亮票结算；平票后仅平票候选人再次申辩，其余有票玩家再投，再次平票则无人出局。
                  </li>
                  <li>
                    <strong>女巫规则</strong>：解药与毒药各一次，同晚不可同时使用；仅第一夜可自救，解药用完后不再知晓当晚遇袭目标。
                  </li>
                  <li>
                    <strong>猎人与守卫</strong>：被女巫毒死的猎人不能开枪；守卫不可连续两晚守护同一人，若同守同救同一目标则冲突出局。
                  </li>
                  <li>
                    <strong>白痴与猎魔人</strong>：白痴首次被投票放逐直接翻牌免死并失去投票权；猎魔人免疫狼刀，第二夜起可狩猎，猎狼则狼死，猎好人则自噬。
                  </li>
                  <li>
                    <strong>原生态对话</strong>：系统只向 AI 告知客观板子规则与场上公开事实，不注入黑话词典或表演指令，也绝不篡改神职或玩家的正常发言。
                  </li>
                </ul>
              </section>
            )}
          </div>
        </div>

        <footer className="settings-modal__footer">
          <span className="settings-hint">修改板子、规则开关或风格倾向后，点击重新洗牌开局生效。</span>
          <button
            type="button"
            className="primary"
            disabled={validationErrors.length > 0}
            onClick={onRestart}
          >
            应用并重新洗牌开局
          </button>
        </footer>
      </div>
    </div>
  );
}

// ── 子组件：预设条目与编辑表单 ──
function PresetRow({
  preset,
  inUseCount,
  benchmark,
  onEdit,
  onDelete,
}: {
  preset: LLMPreset;
  inUseCount: number;
  benchmark?: { testing: boolean; latency?: number; error?: string };
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="preset-row">
      <div className="preset-row__info">
        <div className="preset-row__title">
          <strong>{preset.name}</strong>
          {inUseCount > 0 && <span className="settings-badge">{inUseCount} 座</span>}
          {benchmark?.testing && <span className="bench-tag">测速中…</span>}
          {benchmark?.error && (
            <span className="bench-tag bench-tag--err" title={benchmark.error}>
              失败：{benchmark.error}
            </span>
          )}
          {benchmark?.latency !== undefined && (
            <span className="bench-tag bench-tag--ok">首字 {benchmark.latency}ms</span>
          )}
        </div>
        <div className="preset-row__meta">
          <span>{preset.model}</span>
          <span>·</span>
          <span>{preset.baseURL}</span>
        </div>
      </div>
      <div className="preset-row__actions">
        <button type="button" className="settings-sm-btn" onClick={onEdit}>
          编辑
        </button>
        <button type="button" className="settings-sm-btn danger" onClick={onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}

function PresetForm({
  initial,
  onSave,
  onCancel,
}: {
  initial?: LLMPreset;
  onSave: (p: Omit<LLMPreset, 'id'>) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [baseURL, setBaseURL] = useState(initial?.baseURL ?? 'https://api.deepseek.com');
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '');
  const [model, setModel] = useState(initial?.model ?? 'deepseek-chat');
  const [testing, setTesting] = useState<null | { ok: boolean; msg: string }>(null);

  function save() {
    if (!name.trim() || !baseURL.trim() || !model.trim()) {
      alert('请填写完整的配置名称、Base URL 与 Model');
      return;
    }
    onSave({ name, baseURL, apiKey, model });
  }

  async function test() {
    setTesting({ ok: false, msg: '正在测试连通性…' });
    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseURL: baseURL.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          messages: [{ role: 'user', content: '只回复：OK' }],
          temperature: 0,
        }),
      });
      const text = await resp.text();
      if (!resp.ok) {
        setTesting({ ok: false, msg: `失败（HTTP ${resp.status}）：${text.slice(0, 140)}` });
        return;
      }
      const data = JSON.parse(text);
      const out = data.choices?.[0]?.message?.content ?? '(空回复)';
      setTesting({ ok: true, msg: `连通成功 · 回复：“${String(out).slice(0, 36)}”` });
    } catch (err) {
      setTesting({ ok: false, msg: `异常：${err instanceof Error ? err.message : String(err)}` });
    }
  }

  return (
    <div className="preset-form">
      <div className="preset-form__grid">
        <label>
          <span>预设名称</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如 DeepSeek / Claude" autoFocus />
        </label>
        <label>
          <span>Model</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-chat" />
        </label>
        <label className="preset-form__full">
          <span>Base URL</span>
          <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} placeholder="https://api.deepseek.com" />
        </label>
        <label className="preset-form__full">
          <span>API Key</span>
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
        </label>
      </div>
      <div className="preset-form__actions">
        <button type="button" className="primary" onClick={save}>
          保存预设
        </button>
        <button type="button" onClick={test}>
          测试连通
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          取消
        </button>
      </div>
      {testing && <div className={`preset-form__test ${testing.ok ? 'is-ok' : 'is-err'}`}>{testing.msg}</div>}
    </div>
  );
}
