// 设置弹窗:LLM 预设库(CRUD) + 玩家分配 + 游戏控制 + 规则速查。

import { useState } from 'react';
import type { AppSettings } from '../state/settings';
import { MOCK_ASSIGNMENT, PERSONALITY_NONE, PERSONALITY_RANDOM } from '../state/settings';
import { PERSONALITIES } from '../game/rules';
import type { LLMPreset, PresetsApi } from '../state/presets';
import { RULES, SEVEN_PLAYER_ROLES, NINE_PLAYER_ROLES, TWELVE_PLAYER_ROLES } from '../game/rules';
import type { Role } from '../game/types';
import { ROLE_LABEL } from '../game/types';
import './SettingsModal.css';

const AVAILABLE_ROLES: Role[] = ['wolf', 'villager', 'seer', 'witch', 'hunter', 'guard', 'idiot', 'demon_hunter'];

type TabId = 'ai' | 'game' | 'control' | 'av' | 'rules';
const TABS: { id: TabId; icon: string; label: string }[] = [
  { id: 'ai', icon: '🤖', label: 'AI 配置' },
  { id: 'game', icon: '🎮', label: '对局 / 性格' },
  { id: 'control', icon: '⚙️', label: '游戏控制' },
  { id: 'av', icon: '🔊', label: '音效 / 画面' },
  { id: 'rules', icon: '📖', label: '规则速查' },
];

const ROLE_ICONS: Record<Role, string> = {
  wolf: '🐺',
  villager: '🧑',
  seer: '🔮',
  witch: '🧪',
  hunter: '🔫',
  guard: '🛡️',
  idiot: '🤡',
  demon_hunter: '🎖️',
};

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

  async function testPresetSpeed(preset: LLMPreset) {
    setBenchmarkResults((prev) => ({
      ...prev,
      [preset.id]: { testing: true },
    }));
    const startTime = Date.now();
    const controller = new AbortController();

    // 这是"连通性 + 首字节延迟"测试,不是"等模型说完"测试。
    // 推理模型(DeepSeek V4 / GLM / Kimi)首字节可能要十几~几十秒,之前 8 秒硬超时 +
    // max_tokens:5 + 只认 content 字段,会把这些健康模型全误判成失败(它们那几个 token
    // 都花在 reasoning_content 上,content 是空的)。
    // 现在改成:流式请求,一收到任意字节(思考 reasoning 或正文 content)就算"活着、连通",
    // 立刻记录首字节耗时并掐断连接(省额度)。只有 60 秒内一个字节都没有才算真失败。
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
          max_tokens: 50,
          stream: true,
        }),
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        clearTimeout(timer);
        setBenchmarkResults((prev) => ({
          ...prev,
          [preset.id]: { testing: false, error: `HTTP ${resp.status}: ${text.slice(0, 40)}` },
        }));
        return;
      }
      if (!resp.body) {
        clearTimeout(timer);
        setBenchmarkResults((prev) => ({
          ...prev,
          [preset.id]: { testing: false, error: '无响应体' },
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
              (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0)
            ) {
              gotByte = true;
              break;
            }
          } catch {
            /* SSE 残片,忽略 */
          }
        }
        if (gotByte) break;
      }

      clearTimeout(timer);
      const duration = Date.now() - startTime;
      // 已确认活着,优雅关闭流,不再继续吐字浪费额度
      await reader.cancel().catch(() => {});

      if (gotByte) {
        setBenchmarkResults((prev) => ({
          ...prev,
          [preset.id]: { testing: false, latency: duration },
        }));
      } else {
        setBenchmarkResults((prev) => ({
          ...prev,
          [preset.id]: { testing: false, error: '流已结束但无任何字节' },
        }));
      }
    } catch (err: any) {
      clearTimeout(timer);
      // reader.cancel() / 成功后掐断也可能走到这里,但那时 gotByte 已 true 且结果已写好,
      // 别用错误覆盖成功结果。
      if (gotByte) return;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setBenchmarkResults((prev) => ({
        ...prev,
        [preset.id]: { testing: false, error: isAbort ? '超时(60s 无任何响应)' : err?.message || '异常' },
      }));
    }
  }

  async function handleBenchmarkAll() {
    if (benchmarking) return;
    setBenchmarking(true);
    // 一次性并发测所有预设。串行版本耗时 = ∑(每个首字节延迟),N 个模型几十秒起步;
    // 并发版本耗时 ≈ 最慢那个那一份。后端 undici 池子有 64 路连接,16~20 个模型同时
    // 探活完全够用;testPresetSpeed 内部各自管理自己的 timer/controller,互不干扰。
    // 用 allSettled:任意一个 reject 不影响其它结果(理论上 testPresetSpeed 不会抛,
    // 错误都写进了 benchmarkResults,这里只是双保险)。
    await Promise.allSettled(presetsApi.presets.map((p) => testPresetSpeed(p)));
    setBenchmarking(false);
  }

  if (!open) return null;

  const gameSize = settings.gameSize ?? 7;
  const seatCount = gameSize;
  const seatIds = Array.from({ length: seatCount }, (_, i) => i + 1);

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
    if (roleCounts[r] !== undefined) {
      roleCounts[r]++;
    }
  }

  function handleAddRole(role: Role) {
    const nextRoles = [...customRoles, role];
    onChange({
      customRoles: nextRoles,
      gameSize: nextRoles.length,
    });
  }

  function handleRemoveRole(role: Role) {
    const idx = customRoles.indexOf(role);
    if (idx !== -1) {
      const nextRoles = [...customRoles];
      nextRoles.splice(idx, 1);
      onChange({
        customRoles: nextRoles,
        gameSize: nextRoles.length,
      });
    }
  }

  const validationErrors: string[] = [];
  if (roleCounts.wolf === 0) {
    validationErrors.push('必须配置至少一名狼人！');
  }
  const godCount = roleCounts.seer + roleCounts.witch + roleCounts.hunter + roleCounts.guard + roleCounts.idiot + roleCounts.demon_hunter;
  if (godCount + roleCounts.villager === 0) {
    validationErrors.push('必须配置至少一名好人！');
  } else {
    if (godCount === 0 || roleCounts.villager === 0) {
      validationErrors.push('建议神职与平民都至少配置一名，防开局直接屠边结束！');
    }
  }
  if (customRoles.length < 3) {
    validationErrors.push('总人数不能少于 3 人！');
  }
  if (customRoles.length > 18) {
    validationErrors.push('人数超过 18 人可能会造成座位严重拥挤！');
  }

  function assignAll(presetId: string) {
    const next: Record<number, string> = {};
    for (const id of seatIds) next[id] = presetId;
    onChange({ playerAssignments: next });
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal__header">
          <h2>设置</h2>
          <button className="modal__close" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="modal__layout">
          <nav className="modal__tabnav">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`modal__tab ${activeTab === t.id ? 'active' : ''}`}
                onClick={() => setActiveTab(t.id)}
              >
                <span className="modal__tab-icon">{t.icon}</span>
                <span className="modal__tab-label">{t.label}</span>
              </button>
            ))}
          </nav>

          <div className="modal__panes">

        {/* ────── AI 配置库 ────── */}
        {activeTab === 'ai' && (
        <section className="modal__section">
          <div className="modal__section-head">
            <h3>AI 配置库</h3>
            {presetsApi.syncing && <span className="modal__syncing">同步中…</span>}
          </div>
          <p className="modal__hint">
            保存多套 OpenAI 兼容配置(DeepSeek / Moonshot / OneAPI / Ollama …)。
            存到 <code>backend/data/llm-presets.json</code>,清浏览器缓存也不会丢。
          </p>

          <div className="preset-benchmark-bar">
            <button 
              type="button" 
              className={`preset-benchmark-btn ${benchmarking ? 'loading' : ''}`}
              disabled={benchmarking || presetsApi.presets.length === 0}
              onClick={handleBenchmarkAll}
            >
              {benchmarking ? '⚡ 正在跑数测试所有模型...' : '⚡ 一键所有模型跑数测速'}
            </button>
            <span className="preset-benchmark-hint">（串行测试每个模型的网络连通状态与响应耗时）</span>
          </div>

          <div className="preset-list">
            {presetsApi.presets.length === 0 && !creating && (
              <div className="preset-empty">
                还没有任何配置 —— 点下面"添加新配置"先建一个。
              </div>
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
                  inUseCount={countSeatsUsing(settings.playerAssignments, p.id)}
                  benchmark={benchmarkResults[p.id]}
                  onEdit={() => setEditingId(p.id)}
                  onDelete={() => {
                    if (confirm(`确认删除配置「${p.name}」?`)) presetsApi.remove(p.id);
                  }}
                />
              ),
            )}
            {creating ? (
              <PresetForm
                onSave={(p) => {
                  const created = presetsApi.add(p);
                  // 首次添加自动把所有座位都分给它
                  if (presetsApi.presets.length === 0) assignAll(created.id);
                  setCreating(false);
                }}
                onCancel={() => setCreating(false)}
              />
            ) : (
              <button className="preset-add" onClick={() => setCreating(true)}>
                + 添加新配置
              </button>
            )}
          </div>
        </section>

        )}

        {/* ────── 游戏人数配置 ────── */}
        {activeTab === 'game' && (
        <section className="modal__section">
          <h3>对局板子与身份配置</h3>
          <p className="modal__hint">
            切换不同人数的经典板子，或自由自定义身份与配比。修改后点击下方的“重新开局”生效。
          </p>
          
          <div className="board-config">
            <div className="board-config__tabs">
              <button
                type="button"
                className={`board-config__tab ${!settings.useCustomRoles ? 'active' : ''}`}
                onClick={() => onChange({ useCustomRoles: false })}
              >
                经典板子
              </button>
              <button
                type="button"
                className={`board-config__tab ${settings.useCustomRoles ? 'active' : ''}`}
                onClick={() => {
                  if (!settings.customRoles || settings.customRoles.length === 0) {
                    const currentRoles = settings.gameSize === 9 
                      ? NINE_PLAYER_ROLES 
                      : settings.gameSize === 12 
                      ? TWELVE_PLAYER_ROLES 
                      : SEVEN_PLAYER_ROLES;
                    onChange({
                      useCustomRoles: true,
                      customRoles: [...currentRoles],
                      gameSize: currentRoles.length,
                    });
                  } else {
                    onChange({ useCustomRoles: true });
                  }
                }}
              >
                🛠️ 完全自定义
              </button>
            </div>

            {!settings.useCustomRoles ? (
              <div style={{ marginTop: '0.4rem' }}>
                <select
                  value={settings.gameSize ?? 7}
                  onChange={(e) => {
                    const newSize = Number(e.target.value);
                    onChange({ gameSize: newSize });
                  }}
                  className="board-config__select"
                >
                  <option value={7}>7 人标准局 (2狼 / 2民 / 3神职[预、女、猎])</option>
                  <option value={9}>9 人标准局 (3狼 / 3民 / 3神职[预、女、猎])</option>
                  <option value={12}>12 人巅峰局 (4狼 / 4民 / 4神职[预、女、猎、魔])</option>
                </select>
              </div>
            ) : (
              <div className="custom-board">
                <div className="custom-board__roles-grid">
                  {AVAILABLE_ROLES.map((role) => {
                    const count = roleCounts[role];
                    const label = ROLE_LABEL[role];
                    const icon = ROLE_ICONS[role];
                    return (
                      <div key={role} className="custom-role-row">
                        <div className="custom-role-row__info">
                          <span className="custom-role-row__icon">{icon}</span>
                          <span className="custom-role-row__label">{label}</span>
                        </div>
                        <div className="custom-role-row__actions">
                          <button
                            type="button"
                            disabled={count <= 0}
                            onClick={() => handleRemoveRole(role)}
                            className="custom-role-btn"
                          >
                            -
                          </button>
                          <span className="custom-role-count">{count}</span>
                          <button
                            type="button"
                            onClick={() => handleAddRole(role)}
                            className="custom-role-btn"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 仪表盘 */}
                <div className="custom-dashboard">
                  <div className="custom-dashboard__title">📊 当前身份配比报告</div>
                  <div className="custom-dashboard__stats">
                    <div className="custom-stat-card wolf">
                      <div className="custom-stat-card__val">{roleCounts.wolf}</div>
                      <div className="custom-stat-card__lbl">狼人</div>
                    </div>
                    <div className="custom-stat-card villager">
                      <div className="custom-stat-card__val">{roleCounts.villager}</div>
                      <div className="custom-stat-card__lbl">平民</div>
                    </div>
                    <div className="custom-stat-card god">
                      <div className="custom-stat-card__val">
                        {roleCounts.seer + roleCounts.witch + roleCounts.hunter + roleCounts.guard + roleCounts.idiot + roleCounts.demon_hunter}
                      </div>
                      <div className="custom-stat-card__lbl">神职</div>
                    </div>
                    <div className="custom-stat-card total">
                      <div className="custom-stat-card__val">{customRoles.length}</div>
                      <div className="custom-stat-card__lbl">总人数</div>
                    </div>
                  </div>

                  {/* 校验警告 */}
                  {validationErrors.length > 0 && (
                    <div className="custom-dashboard__warnings">
                      {validationErrors.map((err, idx) => (
                        <div key={idx} className="custom-warning-item">
                          ⚠️ {err}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        )}

        {/* ────── 性格分配(导演手动控盘) ────── */}
        {activeTab === 'game' && (
        <section className="modal__section">
          <h3>性格分配(可选 · 由你决定)</h3>
          <p className="modal__hint">
            这一局**导演的你**决定谁有什么性格、谁完全没性格。
            <br />
            • <strong>「无」</strong> = 该座位本局没有性格设定,AI 按它自己的默认状态发挥
            <br />
            • <strong>「🎲 随机」</strong> = 开局从池子里随机抽一个塞给他
            <br />
            • <strong>具体性格名</strong> = 直接指定。同一性格可以重复用到多个座位。
            <br />
            性格只影响 AI 的语气和表演方式,不改变游戏规则。**改动需要重新开局才生效。**
          </p>

          <div className="quick-assign">
            <span className="quick-assign__label">快捷:</span>
            <button
              onClick={() => {
                const next: Record<number, string> = {};
                for (const id of seatIds) next[id] = PERSONALITY_NONE;
                onChange({ personalityAssignments: next });
              }}
            >
              全部清空(无性格)
            </button>
            <button
              onClick={() => {
                const next: Record<number, string> = {};
                for (const id of seatIds) next[id] = PERSONALITY_RANDOM;
                onChange({ personalityAssignments: next });
              }}
            >
              全部随机
            </button>
          </div>

          <div className="assign-grid">
            {seatIds.map((id) => {
              const current = settings.personalityAssignments?.[id] ?? PERSONALITY_NONE;
              return (
                <div key={`pers-${id}`} className="assign-row">
                  <span className="assign-row__seat">{id} 号</span>
                  <select
                    value={current}
                    onChange={(e) =>
                      onChange({
                        personalityAssignments: {
                          ...(settings.personalityAssignments ?? {}),
                          [id]: e.target.value,
                        },
                      })
                    }
                  >
                    <option value={PERSONALITY_NONE}>— 无(默认) —</option>
                    <option value={PERSONALITY_RANDOM}>🎲 随机</option>
                    {PERSONALITIES.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>

          {(() => {
            const current = settings.personalityAssignments ?? {};
            const focusedName = seatIds
              .map((id) => current[id])
              .find((v) => v && v !== PERSONALITY_NONE && v !== PERSONALITY_RANDOM);
            const focused = focusedName ? PERSONALITIES.find((p) => p.name === focusedName) : undefined;
            if (!focused) return null;
            return (
              <div className="modal__hint" style={{ marginTop: '0.5rem' }}>
                <strong>性格预览 · {focused.name}</strong>:{focused.desc}
              </div>
            );
          })()}
        </section>

        )}

        {/* ────── 玩家分配 ────── */}
        {activeTab === 'ai' && (
        <section className="modal__section">
          <h3>玩家分配</h3>
          <p className="modal__hint">
            给各座位分配 LLM 配置。选 Mock 表示走本地假数据，不调 LLM。当前板子有 {settings.gameSize ?? 7} 个座位。
          </p>

          {presetsApi.presets.length > 0 && (
            <div className="quick-assign">
              <span className="quick-assign__label">快速分配:</span>
              {presetsApi.presets.map((p) => (
                <button key={p.id} onClick={() => assignAll(p.id)}>
                  全部用「{p.name}」
                </button>
              ))}
              <button onClick={() => assignAll(MOCK_ASSIGNMENT)}>全部 Mock</button>
            </div>
          )}

          <div className="assign-grid">
            {seatIds.map((id) => {
              const current = settings.playerAssignments[id] ?? MOCK_ASSIGNMENT;
              const preset = presetsApi.presets.find((p) => p.id === current);
              const isMissing = current !== MOCK_ASSIGNMENT && !preset;
              return (
                <div key={id} className="assign-row">
                  <span className="assign-row__seat">{id} 号</span>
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
                    <option value={MOCK_ASSIGNMENT}>🎭 Mock(无 AI)</option>
                    {presetsApi.presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.model}
                      </option>
                    ))}
                    {isMissing && (
                      <option value={current}>(已删除的配置)</option>
                    )}
                  </select>
                </div>
              );
            })}
          </div>
        </section>

        )}

        {/* ────── 游戏控制 ────── */}
        {activeTab === 'control' && (
        <section className="modal__section">
          <h3>游戏控制</h3>
          <label className="modal__field">
            <span>自动推进速度</span>
            <div className="modal__slider">
              <input
                type="range"
                min={300}
                max={4000}
                step={100}
                value={settings.autoPlaySpeedMs}
                onChange={(e) => onChange({ autoPlaySpeedMs: Number(e.target.value) })}
              />
              <span className="modal__slider-value">{settings.autoPlaySpeedMs} ms</span>
            </div>
          </label>
          <label className="modal__toggle-row">
            <span>上帝视角(显示身份 + 私密思考)</span>
            <input
              type="checkbox"
              checked={settings.godMode}
              onChange={(e) => onChange({ godMode: e.target.checked })}
            />
          </label>
          <label className="modal__toggle-row">
            <span>座位下方显示思考气泡</span>
            <input
              type="checkbox"
              checked={settings.showThoughtBubbles}
              onChange={(e) => onChange({ showThoughtBubbles: e.target.checked })}
            />
          </label>
        </section>
        )}

        {/* ────── 音效 / 画面 ────── */}
        {activeTab === 'av' && (
        <section className="modal__section">
          <h3>音效 / 画面</h3>
          <label className="modal__toggle-row">
            <span>🔊 游戏音效(职位音 / 投票 / 死讯 / 终局)</span>
            <input
              type="checkbox"
              checked={settings.soundEnabled !== false}
              onChange={(e) => onChange({ soundEnabled: e.target.checked })}
            />
          </label>
          <label className="modal__field">
            <span>音效音量</span>
            <div className="modal__slider">
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round((settings.soundVolume ?? 0.6) * 100)}
                onChange={(e) => onChange({ soundVolume: Number(e.target.value) / 100 })}
              />
              <span className="modal__slider-value">
                {Math.round((settings.soundVolume ?? 0.6) * 100)}%
              </span>
            </div>
          </label>
          <label className="modal__toggle-row">
            <span>头像漫游巡游（闲置时离席随风飘移）</span>
            <input
              type="checkbox"
              checked={settings.roamingEnabled ?? true}
              onChange={(e) => onChange({ roamingEnabled: e.target.checked })}
            />
          </label>
          <div className="modal__field" style={{ gap: '0.15rem' }}>
            <span>控制天气（AI 会感知下雨并进行打伞）</span>
            <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.2rem' }}>
              <button
                type="button"
                className={settings.weather === 'sunny' ? 'primary' : ''}
                onClick={() => onChange({ weather: 'sunny' })}
                style={{ flex: 1, fontSize: '0.78rem', padding: '0.45rem' }}
              >
                ☀️ 晴空万里
              </button>
              <button
                type="button"
                className={settings.weather === 'rainy' ? 'primary' : ''}
                onClick={() => onChange({ weather: 'rainy' })}
                style={{ flex: 1, fontSize: '0.78rem', padding: '0.45rem' }}
              >
                🌧️ 暴雨倾盆
              </button>
            </div>
          </div>
        </section>
        )}

        {/* ────── 规则速查 ────── */}
        {activeTab === 'rules' && (
        <section className="modal__section">
          <h3>规则速查</h3>
          <ul className="modal__rules">
            <li>
              身份配置:{settings.useCustomRoles
                ? Object.entries(roleCounts)
                    .filter(([, c]) => c > 0)
                    .map(([r, c]) => `${c} 个${ROLE_LABEL[r as Role]}`)
                    .join(' / ')
                : gameSize === 7
                ? '2 狼人 / 2 平民 / 1 预言家 / 1 女巫 / 1 猎人'
                : gameSize === 9
                ? '3 狼人 / 3 平民 / 1 预言家 / 1 女巫 / 1 猎人'
                : '4 狼人 / 4 平民 / 1 预言家 / 1 女巫 / 1 猎人 / 1 猎魔人'}
            </li>
            <li>胜负:屠边 — 杀光所有狼 / 杀光所有平民 / 杀光所有神职</li>
            {(settings.useCustomRoles ? roleCounts.guard > 0 : false) && (
              <li>守卫规则:不能连续两晚守同一个人;与解药撞车将奶穿致死</li>
            )}
            <li>女巫首夜可自救:{RULES.witchCanSelfHealFirstNight ? '是' : '否'}</li>
            <li>同晚可救+毒:{RULES.witchCanHealAndPoisonSameNight ? '是' : '否'}</li>
            <li>被毒死的猎人不能开枪:{RULES.hunterCannotShootIfPoisoned ? '是' : '否'}</li>
            <li>平票进 PK:{RULES.pkOnTie ? '是' : '否'},再平则都不死</li>
            <li>每人发言上限约 {RULES.maxSpeechChars} 字</li>
          </ul>
        </section>
        )}

          </div>{/* .modal__panes */}
        </div>{/* .modal__layout */}

        <footer className="modal__footer">
          <span className="modal__footer-hint">改了板子 / 身份 / 性格后,需要重新开局才生效</span>
          <button className="primary" onClick={onRestart}>
            🔄 重新开局(打乱身份)
          </button>
        </footer>
      </div>
    </div>
  );
}

function countSeatsUsing(assignments: Record<number, string>, presetId: string): number {
  return Object.values(assignments).filter((v) => v === presetId).length;
}

// ============================================================
// 子组件:单个预设的展示行
// ============================================================
interface PresetRowProps {
  preset: LLMPreset;
  inUseCount: number;
  onEdit: () => void;
  onDelete: () => void;
  benchmark?: { testing: boolean; latency?: number; error?: string };
}

function PresetRow({ preset, inUseCount, onEdit, onDelete, benchmark }: PresetRowProps) {
  let speedIndicator = null;
  if (benchmark) {
    if (benchmark.testing) {
      speedIndicator = <span className="preset-benchmark-status testing">⚡ 测速中...</span>;
    } else if (benchmark.error) {
      speedIndicator = (
        <span className="preset-benchmark-status error" title={benchmark.error}>
          🔴 失败: {benchmark.error}
        </span>
      );
    } else if (benchmark.latency !== undefined) {
      // 这里的 ms 是"首字节延迟":从发请求到模型吐出第一个字。
      // 推理模型这个值天然偏大(几秒很正常),只要绿了就代表连通可用。
      const lat = benchmark.latency;
      let cls = 'good';
      let text = '极速';
      if (lat > 12000) {
        cls = 'slow';
        text = '很慢但可用';
      } else if (lat > 5000) {
        cls = 'fair';
        text = '偏慢';
      } else if (lat > 2000) {
        cls = 'fair';
        text = '流畅';
      }
      speedIndicator = (
        <span className={`preset-benchmark-status ${cls}`} title="首字节延迟:从发请求到吐出第一个字">
          🟢 {text} (首字 {lat}ms)
        </span>
      );
    }
  }

  return (
    <div className="preset-row">
      <div className="preset-row__main">
        <div className="preset-row__name">
          {preset.name}
          {inUseCount > 0 && <span className="preset-row__usage">{inUseCount} 座使用中</span>}
          {speedIndicator}
        </div>
        <div className="preset-row__meta">
          <span className="preset-row__model">{preset.model}</span>
          <span className="preset-row__url">{preset.baseURL}</span>
        </div>
      </div>
      <div className="preset-row__actions">
        <button onClick={onEdit}>编辑</button>
        <button className="danger" onClick={onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 子组件:新增/编辑表单(可测试连接)
// ============================================================
interface PresetFormProps {
  initial?: LLMPreset;
  onSave: (p: Omit<LLMPreset, 'id'>) => void;
  onCancel: () => void;
}

function PresetForm({ initial, onSave, onCancel }: PresetFormProps) {
  const [name, setName] = useState(initial?.name ?? '');
  const [baseURL, setBaseURL] = useState(initial?.baseURL ?? 'https://api.deepseek.com');
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '');
  const [model, setModel] = useState(initial?.model ?? 'deepseek-chat');
  const [testing, setTesting] = useState<null | { ok: boolean; msg: string }>(null);

  function save() {
    if (!name.trim()) {
      alert('请填写配置名称');
      return;
    }
    if (!baseURL.trim() || !model.trim()) {
      alert('Base URL 和 Model 都不能为空');
      return;
    }
    onSave({ name, baseURL, apiKey, model });
  }

  async function test() {
    setTesting({ ok: false, msg: '测试中…' });
    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseURL: baseURL.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          messages: [{ role: 'user', content: '只回复:OK' }],
          temperature: 0,
        }),
      });
      const text = await resp.text();
      if (!resp.ok) {
        setTesting({ ok: false, msg: `失败 (${resp.status}): ${text.slice(0, 200)}` });
        return;
      }
      const data = JSON.parse(text);
      const out = data.choices?.[0]?.message?.content ?? '(空回复)';
      setTesting({ ok: true, msg: `成功 · 回复:"${String(out).slice(0, 40)}"` });
    } catch (err) {
      setTesting({ ok: false, msg: `异常:${err instanceof Error ? err.message : String(err)}` });
    }
  }

  return (
    <div className="preset-form">
      <div className="preset-form__title">
        {initial ? `编辑「${initial.name}」` : '新建配置'}
      </div>
      <label>
        <span>配置名称</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如:DeepSeek 主号 / Claude via OneAPI"
          autoFocus
        />
      </label>
      <label>
        <span>Base URL</span>
        <input value={baseURL} onChange={(e) => setBaseURL(e.target.value)} />
      </label>
      <label>
        <span>API Key</span>
        <input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder="sk-..."
        />
      </label>
      <label>
        <span>Model</span>
        <input value={model} onChange={(e) => setModel(e.target.value)} />
      </label>
      <div className="preset-form__actions">
        <button className="primary" onClick={save}>
          保存
        </button>
        <button onClick={test}>测试连接</button>
        <button onClick={onCancel}>取消</button>
      </div>
      {testing && (
        <div className={`modal__test ${testing.ok ? 'ok' : 'err'}`}>{testing.msg}</div>
      )}
    </div>
  );
}
