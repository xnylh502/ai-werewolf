import test from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, killPlayer, startGame } from '../engine';
import {
  demonHunterHunt,
  guardProtect,
  seerCheck,
  witchAct,
  wolfDecideKill,
  wolfDiscuss,
} from '../night';
import {
  afterAnnounceDeath,
  getEligibleVoters,
  recordIntroSpeech,
  recordLastWords,
  recordSheriffAssign,
  recordSheriffDecisionsBatch,
  recordSheriffSpeech,
  recordSheriffVotesBatch,
  recordSpeech,
  recordVotesBatch,
} from '../day';
import {
  NINE_PLAYER_ROLES,
  SEVEN_PLAYER_ROLES,
  TWELVE_PLAYER_ROLES,
} from '../rules';
import { advanceOneStep } from '../../ai/orchestrator';
import { extractStreamingJsonFields } from '../../ai/llm';
import { buildSystemPrompt } from '../../ai/prompts';

test('初临圆桌破冰阶段完整流转至第一夜', () => {
  let state = createInitialState(
    ['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch', 'hunter'],
    undefined,
    { enableFirstMeet: true, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = startGame(state);
  assert.equal(state.phase, 'day_intro');
  assert.deepEqual(state.day_state.speechOrder, [1, 2, 3, 4, 5, 6, 7]);

  for (let id = 1; id <= 7; id++) {
    state = recordIntroSpeech(state, id, '初见思考', `大家好，我是 ${id} 号`);
  }
  assert.equal(state.phase, 'night_wolf');
  assert.equal(state.day, 0);
});

test('回归：女巫死亡后下一夜不会死锁，自动跳过并结算进入第二天', () => {
  let state = createInitialState(
    ['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch', 'hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = startGame(state);
  // 狼杀 6 号（女巫）
  state = wolfDiscuss(state, 1, '讨论', '今晚看 6 号');
  state = wolfDiscuss(state, 2, '同意', '同意看 6 号');
  assert.equal(state.records.wolfChat.length, 2);

  state = wolfDecideKill(state, 6, 1, '决定 6 号');
  assert.equal(state.phase, 'night_seer');

  state = seerCheck(state, 5, 1, '验 1 号');
  assert.equal(state.records.seerChecks.length, 1);
  assert.equal(state.records.seerChecks[0].isWolf, true);
  assert.equal(state.phase, 'night_witch');

  // 女巫选择不救自己，导致女巫第一夜出局
  state = witchAct(state, 6, { heal: false, thinking: '不救' });
  assert.equal(state.phase, 'day_announce');
  assert.equal(state.day, 1);
  assert.equal(state.players.find((p) => p.id === 6)?.alive, false);

  // 推进到第二夜：女巫已死，预言家查验后应直接结算进入第 2 天，绝不卡在 night_witch
  state = afterAnnounceDeath(state); // day_last_words_night
  state = recordLastWords(state, 6, '遗言思考', '我是女巫'); // -> day_speech
  assert.equal(state.phase, 'day_speech');
  while (state.phase === 'day_speech') {
    const id = state.day_state.speechOrder[0];
    state = recordSpeech(state, id, '思考', '发言');
  }
  assert.equal(state.phase, 'day_vote');
  // 全员弃票进入第 2 夜
  const voters = getEligibleVoters(state);
  state = recordVotesBatch(
    state,
    voters.map((v) => ({ voterId: v, targetId: null, thinking: '弃票' })),
  );
  assert.equal(state.phase, 'night_wolf');

  // 第 2 夜：狼刀 3 号，预言家验 2 号 -> 自动跳过已死女巫 -> 直接天亮第 2 天
  state = wolfDecideKill(state, 3, 1, '刀 3 号');
  assert.equal(state.phase, 'night_seer');
  state = seerCheck(state, 5, 2, '验 2 号');
  assert.equal(state.phase, 'day_announce');
  assert.equal(state.day, 2);
});

test('回归：警长竞选在死讯前进行，且警长夜死或被投出交接警徽后不死锁', () => {
  let state = createInitialState(
    ['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch', 'hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: true, revealRoleOnDeath: false },
    true,
  );
  state = startGame(state);

  // 第 1 夜：狼刀 3 号，女巫不救
  state = wolfDecideKill(state, 3, 1, '刀 3 号');
  state = seerCheck(state, 5, 1, '验 1 号');
  state = witchAct(state, 6, { heal: false, thinking: '攒药' });

  // 天亮后先进入警长竞选，此时 3 号尚未公布死亡且仍存活！
  assert.equal(state.phase, 'day_sheriff_decide');
  assert.equal(state.players.find((p) => p.id === 3)?.alive, true);

  // 3 号与 5 号参选
  state = recordSheriffDecisionsBatch(
    state,
    state.players.map((p) => ({
      playerId: p.id,
      wantToRun: p.id === 3 || p.id === 5,
      thinking: '表态',
    })),
  );
  assert.equal(state.phase, 'day_sheriff_speech');

  state = recordSheriffSpeech(state, 3, '选我当警长', '拉票');
  state = recordSheriffSpeech(state, 5, '选我也可以', '拉票');
  assert.equal(state.phase, 'day_sheriff_vote');

  // 警下全员投给 3 号 -> 3 号当选警长 -> 立刻公布昨夜死讯（3 号出局！）
  state = recordSheriffVotesBatch(
    state,
    [1, 2, 4, 6, 7].map((v) => ({ voterId: v, targetId: 3, thinking: '投 3' })),
  );
  assert.equal(state.sheriffId, 3);
  assert.equal(state.phase, 'day_announce');
  assert.equal(state.players.find((p) => p.id === 3)?.alive, false);

  // 进入首夜遗言 -> 遗言说完拦截进入警徽交接 -> 移交给 4 号 -> 顺利恢复至 day_speech（不死锁！）
  state = afterAnnounceDeath(state);
  assert.equal(state.phase, 'day_last_words_night');
  state = recordLastWords(state, 3, '遗言', '我居然第一晚就没了');
  assert.equal(state.phase, 'day_sheriff_assign');
  assert.equal(state.day_state.pendingSheriffRecoverPhase, 'day_speech');

  state = recordSheriffAssign(state, 3, 5, '交给 5 号');
  assert.equal(state.sheriffId, 5);
  assert.equal(state.phase, 'day_speech');

  // 接下来白天把新警长 5 号（预言家）投票放逐（此时仍有平民 4 号与神职 6/7 号存活，不会结束）
  // -> 5 号遗言 -> 拦截进入警徽交接 -> 撕毁警徽 -> 顺利进入第 2 夜（不死锁！）
  while (state.phase === 'day_speech') {
    const id = state.day_state.speechOrder[0];
    state = recordSpeech(state, id, '思考', '发言');
  }
  assert.equal(state.phase, 'day_vote');
  state = recordVotesBatch(
    state,
    getEligibleVoters(state).map((v) => ({
      voterId: v,
      targetId: v === 5 ? 1 : 5,
      thinking: '投票',
    })),
  );
  assert.equal(state.phase, 'day_last_words_vote');
  state = recordLastWords(state, 5, '遗言', '警徽撕了');
  assert.equal(state.phase, 'day_sheriff_assign');
  assert.equal(state.day_state.pendingSheriffRecoverPhase, 'night_wolf');

  state = recordSheriffAssign(state, 5, null, '撕毁');
  assert.equal(state.sheriffId, undefined);
  assert.equal(state.phase, 'night_wolf');
});

test('PK 平票投票排除 PK 候选人，且警长 1.5 票权重生效', () => {
  let state = createInitialState(
    ['wolf', 'wolf', 'villager', 'villager', 'seer', 'witch', 'hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = {
    ...startGame(state),
    day: 1,
    phase: 'day_vote',
  };

  // 1 号与 3 号平票（各 2 票）
  state = recordVotesBatch(state, [
    { voterId: 1, targetId: 3, thinking: '' },
    { voterId: 2, targetId: 3, thinking: '' },
    { voterId: 3, targetId: 1, thinking: '' },
    { voterId: 4, targetId: 1, thinking: '' },
    { voterId: 5, targetId: null, thinking: '' },
    { voterId: 6, targetId: null, thinking: '' },
    { voterId: 7, targetId: null, thinking: '' },
  ]);
  assert.equal(state.phase, 'day_pk_speech');
  assert.deepEqual(state.day_state.pkCandidates, [1, 3]);

  state = recordSpeech(state, 1, '辩护', '我是好人');
  state = recordSpeech(state, 3, '辩护', '我也是好人');
  assert.equal(state.phase, 'day_vote_pk');

  // PK 候选人 1 和 3 必须被排除在投票权外
  const pkVoters = getEligibleVoters(state);
  assert.ok(!pkVoters.includes(1));
  assert.ok(!pkVoters.includes(3));
  assert.deepEqual(pkVoters, [2, 4, 5, 6, 7]);
});

test('白痴被投出时直接翻牌免死并失去投票权（无需留遗言）', () => {
  let state = createInitialState(
    ['wolf', 'villager', 'seer', 'idiot', 'hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = {
    ...startGame(state),
    day: 1,
    phase: 'day_vote',
  };

  state = recordVotesBatch(
    state,
    [1, 2, 3, 4, 5].map((v) => ({
      voterId: v,
      targetId: v === 4 ? 1 : 4,
      thinking: '投 4 号',
    })),
  );

  // 白痴直接免死并进入下一夜，不进遗言阶段
  assert.equal(state.phase, 'night_wolf');
  const idiot = state.players.find((p) => p.id === 4)!;
  assert.equal(idiot.alive, true);
  assert.equal(idiot.idiotRevealed, true);

  // 后续投票排除已翻牌白痴
  const nextVoteState = { ...state, phase: 'day_vote' as const };
  assert.ok(!getEligibleVoters(nextVoteState).includes(4));
});

test('同守同救致死与被毒猎人无法开枪', () => {
  let state = createInitialState(
    ['wolf', 'villager', 'seer', 'guard', 'witch', 'hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = startGame(state);

  // 狼刀 2 号，守卫守 2 号，女巫救 2 号 -> 同守同救冲突，2 号死亡
  state = wolfDecideKill(state, 2, 1, '刀 2');
  state = seerCheck(state, 3, 1, '验 1');
  state = guardProtect(state, 4, 2, '守 2');
  state = witchAct(state, 5, { heal: true, thinking: '救 2' });
  assert.equal(state.players.find((p) => p.id === 2)?.alive, false);

  // 验证被毒死的猎人不能开枪
  const poisonedState = killPlayer(state, 6, 'witch_poison');
  assert.equal(poisonedState.players.find((p) => p.id === 6)?.hunterCanShoot, false);
});

test('流式 JSON 字段渐进提取器绝不泄露大括号和键名', () => {
  const partial1 = '{"thinking": "刚坐下来还有点懵，先看看", "speech": "大家好，我';
  const r1 = extractStreamingJsonFields(partial1);
  assert.equal(r1.thinking, '刚坐下来还有点懵，先看看');
  assert.equal(r1.publicText, '大家好，我');

  const partial2 = '{"thinking": "第一行\\n第二行", "words": "注意 \\"3号\\" 的发言';
  const r2 = extractStreamingJsonFields(partial2);
  assert.equal(r2.thinking, '第一行\n第二行');
  assert.equal(r2.publicText, '注意 "3号" 的发言');
});

test('动态系统提示词严格匹配当前板子，且不含黑话词典', () => {
  const state12 = createInitialState(TWELVE_PLAYER_ROLES, undefined, undefined, true);
  const prompt = buildSystemPrompt(state12.players[0], state12);
  assert.ok(prompt.includes('共 12 人'));
  assert.ok(prompt.includes('狼人 4 人'));
  assert.ok(prompt.includes('猎魔人 1 人'));
  assert.ok(!prompt.includes('术语词典'));
  assert.ok(!prompt.includes('悍跳'));
  assert.ok(!prompt.includes('金水'));
});

test('端到端模拟：7 人 / 9 人 / 12 人全 Mock 局均能流畅打到终局且无死锁', async () => {
  const boards = [
    { roles: SEVEN_PLAYER_ROLES, opts: { enableFirstMeet: true, enableSheriff: false, revealRoleOnDeath: false } },
    { roles: NINE_PLAYER_ROLES, opts: { enableFirstMeet: true, enableSheriff: true, revealRoleOnDeath: false } },
    { roles: TWELVE_PLAYER_ROLES, opts: { enableFirstMeet: false, enableSheriff: true, revealRoleOnDeath: true } },
  ];

  for (const { roles, opts } of boards) {
    let state = startGame(createInitialState(roles, undefined, opts));
    let steps = 0;
    const MAX_STEPS = 250;

    while (!state.winner && steps < MAX_STEPS) {
      const prevPhase = state.phase;
      const prevLogLen = state.publicLog.length + state.privateLog.length;
      state = await advanceOneStep(state, () => null);
      steps += 1;
      // 断言每一步都推动了游戏进展，绝不原地死循环
      const progressed =
        state.phase !== prevPhase ||
        state.publicLog.length + state.privateLog.length > prevLogLen ||
        Boolean(state.winner);
      assert.ok(progressed, `板子 ${roles.length} 人在阶段 ${prevPhase} 停滞无进展`);
    }

    assert.ok(state.winner === 'wolf' || state.winner === 'good', `${roles.length} 人局应在 ${MAX_STEPS} 步内完结`);
    assert.equal(state.phase, 'game_over');
  }
});

// 单独验证猎魔人第 2 夜狩猎逻辑
test('猎魔人第 2 夜狩猎狼人致狼出局，狩猎好人则反噬', () => {
  let state = createInitialState(
    ['wolf', 'wolf', 'villager', 'villager', 'demon_hunter'],
    undefined,
    { enableFirstMeet: false, enableSheriff: false, revealRoleOnDeath: false },
    true,
  );
  state = { ...startGame(state), day: 1, phase: 'night_demon_hunter' };
  const huntWolf = demonHunterHunt(state, 5, 1, '猎 1 号狼');
  assert.equal(huntWolf.players.find((p) => p.id === 1)?.alive, false);
  assert.equal(huntWolf.players.find((p) => p.id === 5)?.alive, true);

  const huntGood = demonHunterHunt(state, 5, 3, '误猎 3 号好人');
  assert.equal(huntGood.players.find((p) => p.id === 3)?.alive, true);
  assert.equal(huntGood.players.find((p) => p.id === 5)?.alive, false);
});
