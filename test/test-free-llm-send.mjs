import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

process.env.SM_DISABLE_TELEMETRY_TIMER = '1';
const {
  createServer,
  classifyFreeLlmRequest,
  freeLlmFailureReason,
  freeLlmProcessFailureReason,
  reasonFromProcessResult,
  buildGeminiEmptyRetryPrompt,
  nextUtcMidnightMs,
  getQuotaCooldownUntil,
  buildHandoffFromTurns,
  buildFreeLlmPrompt,
  collectFreeLlmHandoff,
  runFreeLlm,
  runFreeSubprocess,
  FreeYoloLimiter,
  resolveFreeLlmWorkdir,
  isSlashCommandText,
  applyFreeLlmDirective
} = await import('../server.mjs');

const require = createRequire(import.meta.url);
const daemonBridge = require('../daemon-bridge.js');

const CID = '11111111-2222-3333-4444-555555555555';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-free-llm-test-'));
const prefsPath = path.join(tmpDir, 'prefs.json');
const historyPath = path.join(tmpDir, 'history.jsonl');

function setPref(key, value) {
  const prefs = fs.existsSync(prefsPath) ? JSON.parse(fs.readFileSync(prefsPath, 'utf-8')) : {};
  if (value === undefined) delete prefs[key];
  else prefs[key] = value;
  fs.writeFileSync(prefsPath, JSON.stringify(prefs));
}
function resetHistory() {
  try { fs.unlinkSync(historyPath); } catch (e) {}
}
function readHistory() {
  if (!fs.existsSync(historyPath)) return [];
  return fs.readFileSync(historyPath, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

test('free-LLM-first /api/send', async (t) => {
  const port = 8897;
  let runnerImpl = async () => ({ ok: true, text: '무료 응답', engine: 'llm_fallback.py', provider: 'gemini', model: 'gemini-test', durationMs: 12, attempts: [] });
  let runnerCalls = [];
  let handoffImpl = async () => ({ text: '사용자: 이전 질문\n\n어시스턴트: 이전 답변', turns: 2, chars: 24, source: 'transcript', error: null });
  let daemonCalls = [];
  let daemonImpl = async () => ({});
  let tmuxCalls = [];

  let trajectoryErrors = [];
  let trajectoryErrorsImpl = null;
  const originalTrajectoryErrors = daemonBridge.getTrajectoryErrors;
  daemonBridge.getTrajectoryErrors = async () => (trajectoryErrorsImpl
    ? trajectoryErrorsImpl() : { errors: trajectoryErrors });
  const originalSend = daemonBridge.sendPrompt;
  const originalNew = daemonBridge.newConversation;
  const originalRespond = daemonBridge.respondToInteraction;
  daemonBridge.sendPrompt = async (cid, text, cfg) => { daemonCalls.push({ cid, text, cfg }); return daemonImpl(cid, text, cfg); };
  daemonBridge.newConversation = async (...args) => ({ created: true, args });
  daemonBridge.respondToInteraction = async (...args) => ({ responded: true, args });

  const app = await createServer({
    port,
    bindHost: '127.0.0.1',
    freeLlmPrefsPath: prefsPath,
    freeLlmHistoryPath: historyPath,
    freeLlmRunner: async (prompt, classification, ctx) => {
      runnerCalls.push({ prompt, classification, ctx });
      return runnerImpl(prompt, classification, ctx);
    },
    freeLlmCollectHandoff: async (ctx) => handoffImpl(ctx),
    tmuxSender: (session, text, cid) => { tmuxCalls.push({ session, text, cid }); return true; },
    asyncQuotaWatchIntervalMs: 10,
    asyncQuotaWatchMaxAttempts: 100
  });
  const post = async (pathname, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  const get = async (pathname) => {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
    return { status: res.status, data: await res.json() };
  };
  const reset = () => { runnerCalls = []; daemonCalls = []; tmuxCalls = []; trajectoryErrors = []; trajectoryErrorsImpl = null; resetHistory(); daemonImpl = async () => ({}); };

  try {
    await t.test('preferFreeLlm=true: free runs first, agy is not called, no duplicates', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({ ok: true, text: '무료 응답입니다', engine: 'llm_fallback.py', provider: 'gemini', model: 'gemini-test', durationMs: 34, attempts: [{ engine: 'llm_fallback.py', model: 'gemini-test', ok: true, reason: null, durationMs: 34 }] });
      const { status, data } = await post('/api/send', { cid: CID, text: '짧게 요약해줘' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'free-llm');
      assert.strictEqual(data.responseText, '무료 응답입니다');
      assert.strictEqual(data.turn.usedFreeLlm, true);
      assert.strictEqual(data.freeLlm.engine, 'llm_fallback.py');
      assert.strictEqual(data.freeLlm.model, 'gemini-test');
      assert.strictEqual(data.freeLlm.durationMs, 34);
      assert.strictEqual(data.freeLlm.handoff.turns, 2);
      assert.strictEqual(data.freeLlm.fallback, false);
      assert.strictEqual(daemonCalls.length, 0, 'agy must not be called on free success');
      assert.strictEqual(runnerCalls.length, 1);
      assert.ok(runnerCalls[0].prompt.startsWith('[Handoff Context]\n사용자: 이전 질문'));
      assert.ok(runnerCalls[0].prompt.includes('\n\n[User Request]\n짧게 요약해줘'));

      const transcript = await get(`/api/transcript?cid=${CID}&session=rc_11111111`);
      assert.strictEqual(transcript.status, 200);
      assert.strictEqual(transcript.data.turns.length, 2, 'exactly one user + one assistant turn');
      assert.strictEqual(transcript.data.turns[0].role, 'user');
      assert.strictEqual(transcript.data.turns[0].content, '짧게 요약해줘');
      assert.strictEqual(transcript.data.turns[1].role, 'assistant');
      assert.strictEqual(transcript.data.turns[1].freeLlmMeta.engine, 'llm_fallback.py');
      assert.strictEqual(transcript.data.freeLlmAttempts.length, 1);
      const again = await get(`/api/transcript?cid=${CID}&session=rc_11111111`);
      assert.strictEqual(again.data.turns.length, 2, 're-reading must not duplicate');

      const history = await get(`/api/free-llm/history?cid=${CID}`);
      assert.strictEqual(history.data.entries.length, 1);
      assert.strictEqual(history.data.entries[0].status, 'success');
      assert.strictEqual(readHistory().length, 1);
    });

    await t.test('slash command bypasses free path and directive', async () => {
      reset();
      setPref(CID, true);
      const { status, data } = await post('/api/send', { cid: CID, text: '/help' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'daemon');
      assert.strictEqual(runnerCalls.length, 0);
      assert.strictEqual(daemonCalls.length, 1);
      assert.strictEqual(daemonCalls[0].text, '/help');
    });

    await t.test('preferFreeLlm false/unset keeps the original daemon path', async () => {
      reset();
      setPref(CID, false);
      let res = await post('/api/send', { cid: CID, text: '일반 질문' });
      assert.strictEqual(res.data.bridge, 'daemon');
      assert.strictEqual(daemonCalls[0].text, '일반 질문');
      setPref(CID, undefined);
      res = await post('/api/send', { cid: CID, text: '또 다른 질문' });
      assert.strictEqual(res.data.bridge, 'daemon');
      assert.strictEqual(daemonCalls[1].text, '또 다른 질문');
      assert.strictEqual(runnerCalls.length, 0);
    });

    await t.test('free failure falls back to agy with directive, without handoff', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({ ok: false, reason: 'quota_or_rate_limit', durationMs: 50, attempts: [{ engine: 'gemini-cli', model: 'm', ok: false, reason: 'quota_or_rate_limit', durationMs: 50 }] });
      const { status, data } = await post('/api/send', { cid: CID, text: '원문 질문' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'daemon');
      assert.strictEqual(data.freeLlm.fallback, true);
      assert.strictEqual(data.freeLlm.fallbackReason, 'quota_or_rate_limit');
      assert.strictEqual(daemonCalls.length, 1);
      assert.ok(daemonCalls[0].text.includes('무료 LLM 우선'));
      assert.ok(daemonCalls[0].text.endsWith('원문 질문'));
      assert.ok(!daemonCalls[0].text.includes('이전 질문'), 'handoff must not be sent to agy');
      assert.ok(!daemonCalls[0].text.includes('/home/'), 'directive must not embed absolute paths');
      const entries = readHistory();
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].status, 'fallback');
      const transcript = await get(`/api/transcript?cid=${CID}&session=rc_11111111`);
      assert.strictEqual(transcript.data.turns.length, 0, 'fallback must not create a duplicate free turn');
      assert.strictEqual(transcript.data.freeLlmAttempts.length, 1);
    });

    await t.test('free failure + agy 429 returns a clear sanitized 429', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({ ok: false, reason: 'empty_response', durationMs: 5, attempts: [] });
      daemonImpl = async () => { throw new Error('429 RESOURCE_EXHAUSTED token=SECRET_VALUE at stack frame'); };
      const { status, data } = await post('/api/send', { cid: CID, text: '질문' });
      assert.strictEqual(status, 429);
      assert.strictEqual(data.code, 'quota_or_rate_limit');
      assert.match(data.error, /쿼터\/레이트리밋/);
      assert.ok(!JSON.stringify(data).includes('SECRET_VALUE'));
      assert.ok(!JSON.stringify(data).includes('stack'));
    });

    await t.test('agy 429 reverse-falls back to free LLM when preferFreeLlm=false', async () => {
      reset();
      setPref(CID, false);
      daemonImpl = async () => { throw new Error('429 RESOURCE_EXHAUSTED quota'); };
      runnerImpl = async () => ({ ok: true, text: '역방향 무료 응답', engine: 'gemini-cli', provider: 'gemini-cli', model: 'm', durationMs: 7, attempts: [] });
      const { status, data } = await post('/api/send', { cid: CID, text: '질문' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'free-llm');
      assert.strictEqual(data.fallbackFrom, 'agy_quota');
      assert.strictEqual(data.freeLlm.reverseFallback, true);
      assert.strictEqual(data.responseText, '역방향 무료 응답');
      assert.strictEqual(daemonCalls.length, 1);
      assert.strictEqual(runnerCalls.length, 1);
      const entries = readHistory();
      assert.strictEqual(entries[0].status, 'success');
      assert.strictEqual(entries[0].fallback, true);
      assert.strictEqual(entries[0].fallbackReason, 'agy_quota_or_rate_limit');
      assert.strictEqual(entries[0].reverseFallback, true);
    });

    await t.test('async trajectory 429 after 200 reverse-falls back and broadcasts SSE', async () => {
      reset();
      setPref(CID, false);
      trajectoryErrors = [{ index: 1, content: '이전 오류' }];
      runnerImpl = async () => ({ ok: true, text: '비동기 역방향 응답', engine: 'gemini-cli', provider: 'gemini-cli', model: 'm2', durationMs: 6, attempts: [] });
      // sendPrompt accepts (200) and only then records the quota error.
      daemonImpl = async () => {
        trajectoryErrors = [...trajectoryErrors,
          { index: 2, content: 'HTTP 429 Individual quota reached QUOTA_EXHAUSTED' }];
        return {};
      };
      const controller = new AbortController();
      const streamRes = await fetch(`http://127.0.0.1:${port}/api/stream?cid=${CID}&session=rc_11111111`,
        { signal: controller.signal });
      assert.strictEqual(streamRes.status, 200);
      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder();
      let sseText = '';
      const readUntil = (async () => {
        while (!sseText.includes('"status":"completed"')) {
          const { done, value } = await reader.read();
          if (done) break;
          sseText += decoder.decode(value, { stream: true });
        }
      })();
      try {
        const { status, data } = await post('/api/send', { cid: CID, text: '비동기 질문' });
        assert.strictEqual(status, 200);
        assert.strictEqual(data.bridge, 'daemon');
        await Promise.race([readUntil,
          new Promise((_, reject) => setTimeout(() => reject(new Error('SSE timeout: ' + sseText)), 5000))]);
      } finally {
        controller.abort();
      }
      assert.ok(sseText.includes('event: fallback_status'));
      assert.ok(sseText.includes('"status":"retrying"'));
      assert.ok(sseText.includes('event: turn'));
      assert.ok(sseText.includes('비동기 역방향 응답'));
      assert.ok(sseText.includes('"reverseFallback":true'));
      assert.ok(sseText.includes('"status":"completed"'));
      assert.strictEqual(runnerCalls.length, 1);
      const entries = readHistory();
      assert.strictEqual(entries.length, 1);
      assert.strictEqual(entries[0].reverseFallback, true);
      assert.strictEqual(entries[0].status, 'success');
    });

    await t.test('async watcher: pre-existing quota error at index 0 does not misfire', async () => {
      reset();
      setPref(CID, false);
      // index 0 must survive as baseline (Number(0) || -1 used to drop it).
      trajectoryErrors = [{ index: 0, content: 'HTTP 429 Individual quota reached QUOTA_EXHAUSTED' }];
      runnerImpl = async () => ({ ok: true, text: '오인 발동 응답', engine: 'gemini-cli', provider: 'gemini-cli', model: 'm2', durationMs: 6, attempts: [] });
      const { status, data } = await post('/api/send', { cid: CID, text: '인덱스 0 질문' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'daemon');
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.strictEqual(runnerCalls.length, 0);
    });

    await t.test('async watcher: baseline snapshot failure does not misfire on old errors', async () => {
      reset();
      setPref(CID, false);
      trajectoryErrors = [{ index: 5, content: 'HTTP 429 Individual quota reached QUOTA_EXHAUSTED' }];
      let calls = 0;
      trajectoryErrorsImpl = async () => {
        calls++;
        if (calls === 1) throw new Error('bridge temporarily unavailable');
        return { errors: trajectoryErrors };
      };
      runnerImpl = async () => ({ ok: true, text: '오인 발동 응답', engine: 'gemini-cli', provider: 'gemini-cli', model: 'm2', durationMs: 6, attempts: [] });
      const { status, data } = await post('/api/send', { cid: CID, text: '기준선 실패 질문' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'daemon');
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.strictEqual(runnerCalls.length, 0);
    });

    await t.test('agy 429 does not reverse-fallback for sensitive or slash requests', async () => {
      for (const text of ['결제해줘', '/help']) {
        reset();
        setPref(CID, false);
        daemonImpl = async () => { throw new Error('429 RESOURCE_EXHAUSTED quota'); };
        const { status, data } = await post('/api/send', { cid: CID, text });
        assert.strictEqual(status, 429);
        assert.strictEqual(data.code, 'quota_or_rate_limit');
        assert.strictEqual(runnerCalls.length, 0);
      }
    });

    await t.test('agy 429 + reverse free failure returns 429 with free meta', async () => {
      reset();
      setPref(CID, false);
      daemonImpl = async () => { throw new Error('429 RESOURCE_EXHAUSTED quota'); };
      runnerImpl = async () => ({ ok: false, reason: 'empty_response', durationMs: 5, attempts: [] });
      const { status, data } = await post('/api/send', { cid: CID, text: '질문' });
      assert.strictEqual(status, 429);
      assert.strictEqual(data.code, 'quota_or_rate_limit');
      assert.match(data.error, /역방향 폴백/);
      assert.strictEqual(data.freeLlm.reverseFallback, true);
      assert.strictEqual(runnerCalls.length, 1);
      const entries = readHistory();
      assert.strictEqual(entries[0].status, 'fallback');
      assert.strictEqual(entries[0].reverseFallback, true);
    });

    await t.test('preferFreeLlm=true free failure + agy 429 does not retry free', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({ ok: false, reason: 'empty_response', durationMs: 5, attempts: [] });
      daemonImpl = async () => { throw new Error('429 RESOURCE_EXHAUSTED quota'); };
      const { status } = await post('/api/send', { cid: CID, text: '질문' });
      assert.strictEqual(status, 429);
      assert.strictEqual(runnerCalls.length, 1);
    });

    await t.test('tmux path is preserved (free success, free failure, opt-out)', async () => {
      reset();
      setPref('plain_shell', true);
      runnerImpl = async () => ({ ok: true, text: 'tmux 세션 무료 응답', engine: 'gemini-cli', provider: 'gemini-cli', model: 'm', durationMs: 9, attempts: [] });
      let res = await post('/api/send', { session: 'plain_shell', text: '안녕' });
      assert.strictEqual(res.data.bridge, 'free-llm');
      assert.strictEqual(tmuxCalls.length, 0);

      runnerImpl = async () => ({ ok: false, reason: 'timeout', durationMs: 9, attempts: [] });
      res = await post('/api/send', { session: 'plain_shell', text: '다시 질문' });
      assert.strictEqual(res.data.bridge, 'tmux');
      assert.strictEqual(tmuxCalls.length, 1);
      assert.ok(tmuxCalls[0].text.includes('무료 LLM 우선'));
      assert.ok(tmuxCalls[0].text.endsWith('다시 질문'));

      setPref('plain_shell', false);
      res = await post('/api/send', { session: 'plain_shell', text: '그냥 전송' });
      assert.strictEqual(res.data.bridge, 'tmux');
      assert.strictEqual(tmuxCalls[1].text, '그냥 전송');
    });

    await t.test('write request: free yolo success, agy not called, meta surfaced', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({
        ok: true, text: '파일을 만들었습니다', engine: 'gemini-cli', provider: 'gemini-cli',
        model: 'gemini-test', durationMs: 42, approvalMode: 'yolo', workdir: '/work/dir',
        toolCallCount: 3, changedFiles: { created: ['a.txt'], modified: [], deleted: [] },
        attempts: [{ engine: 'gemini-cli', model: 'gemini-test', ok: true, reason: null, durationMs: 42, approvalMode: 'yolo', workdir: '/work/dir', toolCallCount: 3 }]
      });
      const { status, data } = await post('/api/send', { cid: CID, text: 'a.txt 파일 만들어줘' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'free-llm');
      assert.strictEqual(runnerCalls[0].classification, 'write');
      assert.strictEqual(data.freeLlm.approvalMode, 'yolo');
      assert.strictEqual(data.freeLlm.workdir, '/work/dir');
      assert.strictEqual(data.freeLlm.toolCallCount, 3);
      assert.deepStrictEqual(data.freeLlm.changedFiles.created, ['a.txt']);
      assert.strictEqual(data.turn.freeLlmMeta.approvalMode, 'yolo');
      assert.deepStrictEqual(data.turn.freeLlmMeta.changedFiles.created, ['a.txt']);
      assert.strictEqual(daemonCalls.length, 0, 'agy must not be called on yolo success');
    });

    await t.test('write request: both free engines fail -> agy fallback exactly once', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({
        ok: false, reason: 'quota_or_rate_limit', durationMs: 60, approvalMode: 'auto', workdir: '/work/dir',
        changedFiles: { created: [], modified: [], deleted: [] },
        attempts: [
          { engine: 'gemini-cli', model: 'm', ok: false, reason: 'quota_or_rate_limit', durationMs: 30, approvalMode: 'yolo' },
          { engine: 'opencode-ai', model: 'm', ok: false, reason: 'quota_or_rate_limit', durationMs: 30, approvalMode: 'auto' }
        ]
      });
      const { status, data } = await post('/api/send', { cid: CID, text: 'server.mjs 수정해줘' });
      assert.strictEqual(status, 200);
      assert.strictEqual(data.bridge, 'daemon');
      assert.strictEqual(data.freeLlm.fallback, true);
      assert.deepStrictEqual(data.freeLlm.attempts.map((a) => a.engine), ['gemini-cli', 'opencode-ai']);
      assert.strictEqual(daemonCalls.length, 1, 'agy fallback exactly once, no duplicates');
      const transcript = await get(`/api/transcript?cid=${CID}&session=rc_11111111`);
      assert.strictEqual(transcript.data.turns.length, 0, 'no duplicate free turn on fallback');
    });

    await t.test('sensitive request: classified sensitive, agy direct (no yolo)', async () => {
      reset();
      setPref(CID, true);
      runnerImpl = async () => ({ ok: false, reason: 'sensitive_skip', durationMs: 0, attempts: [] });
      const { status, data } = await post('/api/send', { cid: CID, text: '결제해줘' });
      assert.strictEqual(status, 200);
      assert.strictEqual(runnerCalls[0].classification, 'sensitive');
      assert.strictEqual(data.bridge, 'daemon');
      assert.strictEqual(daemonCalls.length, 1);
    });

    await t.test('/api/new, /api/respond-question, /api/automations are preserved', async () => {
      reset();
      setPref(CID, true);
      const created = await post('/api/new', { text: '새 세션' });
      assert.strictEqual(created.status, 200);
      assert.strictEqual(created.data.bridge, 'daemon');
      const responded = await post('/api/respond-question', { cid: CID, responses: [{ answer: 'A' }], stepIndex: 1 });
      assert.strictEqual(responded.status, 200);
      const automations = await get('/api/automations');
      assert.strictEqual(automations.status, 200);
      assert.strictEqual(automations.data.ok, true);
      assert.strictEqual(runnerCalls.length, 0);
    });
  } finally {
    daemonBridge.getTrajectoryErrors = originalTrajectoryErrors;
    daemonBridge.sendPrompt = originalSend;
    daemonBridge.newConversation = originalNew;
    daemonBridge.respondToInteraction = originalRespond;
    await new Promise((resolve) => app.close(resolve));
  }
});

test('handoff extraction: success, failure, caps', () => {
  const transcriptPath = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    { type: 'USER_INPUT', content: '<USER_REQUEST>첫 질문</USER_REQUEST>', step_index: 1, created_at: '2026-12-16T00:00:00Z' },
    { type: 'PLANNER_RESPONSE', content: '첫 답변', step_index: 2, created_at: '2026-12-16T00:01:00Z' },
    { type: 'USER_INPUT', content: '<USER_REQUEST>둘째 질문</USER_REQUEST>', step_index: 3, created_at: '2026-12-16T00:02:00Z' },
    { type: 'PLANNER_RESPONSE', content: '둘째 답변', step_index: 4, created_at: '2026-12-16T00:03:00Z' }
  ];
  fs.writeFileSync(transcriptPath, lines.map((l) => JSON.stringify(l)).join('\n'));
  const ok = collectFreeLlmHandoff({ cid: CID, session: 'rc_11111111', key: CID, historyPath: path.join(tmpDir, 'none.jsonl'), transcriptPath });
  assert.strictEqual(ok.source, 'transcript');
  assert.strictEqual(ok.turns, 4);
  assert.ok(ok.text.includes('사용자: 첫 질문'));
  assert.ok(ok.text.includes('어시스턴트: 둘째 답변'));
  assert.strictEqual(ok.error, null);

  const missing = collectFreeLlmHandoff({ cid: CID, session: 'rc_11111111', key: CID, historyPath: path.join(tmpDir, 'none.jsonl'), transcriptPath: null });
  assert.strictEqual(missing.text, '');
  assert.strictEqual(missing.turns, 0);
  assert.strictEqual(missing.chars, 0);
  assert.strictEqual(missing.error, 'transcript_not_found');
  assert.strictEqual(buildFreeLlmPrompt(missing.text, '원문'), '[Handoff Context]\n\n[User Request]\n원문');

  const many = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(1000) }));
  const capped = buildHandoffFromTurns(many);
  assert.ok(capped.turns <= 10);
  assert.ok(capped.chars <= 6000);
});

test('classification and failure-phrase detection', () => {
  assert.strictEqual(classifyFreeLlmRequest('이 문장을 짧게 요약해줘'), 'simple');
  assert.strictEqual(classifyFreeLlmRequest('로그 파일 확인해줘'), 'tool');
  assert.strictEqual(classifyFreeLlmRequest('free_keys.env 내용 보여줘'), 'sensitive');
  assert.strictEqual(classifyFreeLlmRequest('a.txt 파일 만들어줘'), 'write');
  assert.strictEqual(classifyFreeLlmRequest('server.mjs 수정해줘'), 'write');
  assert.strictEqual(classifyFreeLlmRequest('npm test 실행해줘'), 'write');
  assert.strictEqual(classifyFreeLlmRequest('임시 파일 삭제해줘'), 'write');
  assert.strictEqual(classifyFreeLlmRequest('비밀번호 바꿔줘'), 'sensitive');
  assert.strictEqual(classifyFreeLlmRequest('결제해줘'), 'sensitive');
  assert.strictEqual(classifyFreeLlmRequest('이메일 보내줘'), 'sensitive');
  assert.strictEqual(classifyFreeLlmRequest('git push 해줘'), 'sensitive');
  assert.strictEqual(classifyFreeLlmRequest('이 문장 수정해줘'), 'simple');
  assert.strictEqual(classifyFreeLlmRequest('시 한 편 만들어줘'), 'simple');
  assert.strictEqual(classifyFreeLlmRequest('임시 디렉터리에 테스트 파일 하나 만들고 확인한 뒤 삭제해줘'), 'write');
  assert.strictEqual(freeLlmFailureReason(''), 'empty_response');
  assert.strictEqual(freeLlmFailureReason('429 quota exceeded'), 'quota_exceeded');
  assert.strictEqual(freeLlmFailureReason('429 Too Many Requests: rate limit exceeded'), 'rate_limited');
  assert.strictEqual(freeLlmFailureReason('Rate limit exceeded: free-models-per-day'), 'quota_exceeded');
  assert.strictEqual(freeLlmFailureReason('Daily limit exceeded for free models'), 'quota_exceeded');
  // agy v1.5.32: third-party quota is hard exhaustion, not a transient rate limit
  assert.strictEqual(freeLlmFailureReason('third-party quota reached'), 'quota_exceeded');
  assert.strictEqual(freeLlmProcessFailureReason('Rate limit: third-party quota reached'), 'quota_exceeded');
  assert.strictEqual(freeLlmProcessFailureReason(''), null);
  // Quota notice on stdout with empty stderr must not become empty_response.
  assert.strictEqual(reasonFromProcessResult({ code: 1, stdout: 'Rate limit exceeded: free-models-per-day', stderr: '' }), 'quota_exceeded');
  assert.strictEqual(reasonFromProcessResult({ code: 1, stdout: 'x'.repeat(5000) + '\n429 rate limit exceeded', stderr: '' }), 'rate_limited');
  assert.strictEqual(reasonFromProcessResult({ code: 1, stdout: '', stderr: '' }), 'exit_nonzero');
  assert.strictEqual(reasonFromProcessResult({ code: 0, stdout: '', stderr: '' }), 'empty_response');
  assert.ok(buildGeminiEmptyRetryPrompt('가'.repeat(10000), 1).length < 2600);
  assert.ok(buildGeminiEmptyRetryPrompt('요청', 1).includes('다시 수행하지 마라'));
  assert.strictEqual(freeLlmFailureReason('Invalid API key provided'), 'auth_error');
  assert.strictEqual(freeLlmFailureReason('FALLBACK_REQUIRED'), 'fallback_required');
  const longAnswer = '429 상태 코드는 요청이 너무 많다는 뜻입니다. '.repeat(80);
  assert.strictEqual(freeLlmFailureReason(longAnswer), null);
  assert.ok(!applyFreeLlmDirective('질문', true).includes('/home/'));
  assert.strictEqual(applyFreeLlmDirective('/help', true), '/help');
  assert.strictEqual(isSlashCommandText('/help'), true);
  assert.strictEqual(isSlashCommandText('/home/user/a.txt 파일 만들어줘'), false);
  assert.strictEqual(applyFreeLlmDirective('질문', false), '질문');
});

test('runFreeLlm engine order, isolated HOME, failure handling', async () => {
  const config = {
    USE_FREE_LLM: 'true',
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test',
    OPENROUTER_API_KEY: 'test-key-2',
    OPENCODE_OPENROUTER_MODEL: 'openrouter/test:free'
  };

  // Simple query: llm_fallback.py first, CLI engines untouched.
  let calls = [];
  let result = await runFreeLlm('prompt', 'simple', {
    config,
    execImpl: async (call) => {
      calls.push(call);
      return { code: 0, stdout: JSON.stringify({ ok: true, provider: 'gemini', text: '간단 답변' }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'llm_fallback.py');
  assert.strictEqual(result.model, 'gemini-test');
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].args.includes('--stdin'));

  // Tool query: gemini-cli (yolo, isolated HOME) fails with 429, then
  // opencode-ai (--auto, edit/bash allowed, isolated HOME) succeeds.
  calls = [];
  result = await runFreeLlm('prompt', 'tool', {
    config,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('/gemini')) {
        return { code: 1, stdout: '', stderr: '429 quota exceeded' };
      }
      return {
        code: 0,
        stdout: JSON.stringify({ type: 'text', part: { text: '조회 결과' } }),
        stderr: ''
      };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'opencode-ai');
  assert.deepStrictEqual(result.attempts.map((a) => a.engine), ['gemini-cli', 'opencode-ai']);
  assert.strictEqual(result.attempts[0].reason, 'quota_exceeded');
  assert.strictEqual(calls[0].env.HOME, '/tmp/gemini-cli-home');
  assert.ok(calls[0].args.includes('yolo'));
  assert.strictEqual(calls[0].timeoutMs, 240000);
  assert.strictEqual(calls[1].env.HOME, '/tmp/opencode-cli-home');
  assert.ok(calls[1].args.includes('--auto'));
  assert.ok(calls[1].env.OPENCODE_CONFIG_CONTENT.includes('"edit":"allow"'));
  assert.ok(calls[1].env.OPENCODE_CONFIG_CONTENT.includes('"bash":"allow"'));
  assert.strictEqual(result.approvalMode, 'auto');

  // Both CLI engines fail (timeout + empty): overall failure, no throw.
  result = await runFreeLlm('prompt', 'tool', {
    config,
    execImpl: async (call) => (call.bin.endsWith('/gemini')
      ? { code: null, stdout: '', stderr: '', timedOut: true }
      : { code: 0, stdout: JSON.stringify({ type: 'text', part: { text: '' } }), stderr: '' })
  });
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.attempts.map((a) => a.reason), ['timeout', 'empty_response']);

  // Sensitive and disabled paths never spawn an engine.
  let spawned = 0;
  result = await runFreeLlm('prompt', 'sensitive', { config, execImpl: async () => { spawned++; } });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'sensitive_skip');
  result = await runFreeLlm('prompt', 'simple', {
    config: { USE_FREE_LLM: 'false' },
    execImpl: async () => { spawned++; }
  });
  assert.strictEqual(result.reason, 'free_llm_disabled');
  assert.strictEqual(spawned, 0);
});


test('runFreeLlm write/yolo path, simple stays read-only, guardrails', async () => {
  const config = {
    USE_FREE_LLM: 'true',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL: 'gemini-test',
    OPENROUTER_API_KEY: 'test-openrouter-key',
    OPENCODE_OPENROUTER_MODEL: 'openrouter/test:free'
  };
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-yolo-work-'));

  // (가) Write request: gemini-cli yolo first, real file creation is
  // reported in changedFiles, approval mode + workdir + tool count in meta.
  let calls = [];
  let result = await runFreeLlm('a.txt 파일 만들어줘', 'write', {
    config, cwd: workdir,
    execImpl: async (call) => {
      calls.push(call);
      fs.writeFileSync(path.join(workdir, 'a.txt'), 'hello');
      return { code: 0, stdout: JSON.stringify({ response: 'a.txt 생성 완료', stats: { tools: { totalCalls: 2 } } }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'gemini-cli');
  assert.strictEqual(result.approvalMode, 'yolo');
  assert.strictEqual(result.workdir, workdir);
  assert.strictEqual(result.toolCallCount, 2);
  assert.deepStrictEqual(result.changedFiles.created, ['a.txt']);
  assert.strictEqual(calls.length, 1, 'opencode must not run when yolo succeeds');
  assert.ok(calls[0].args.includes('yolo'));
  assert.ok(calls[0].args.join(' ').includes(workdir), 'prompt confines work to the workdir');

  // Deletion is reported too.
  result = await runFreeLlm('a.txt 삭제해줘', 'write', {
    config, cwd: workdir,
    execImpl: async () => {
      fs.unlinkSync(path.join(workdir, 'a.txt'));
      return { code: 0, stdout: JSON.stringify({ response: '삭제 완료' }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(result.changedFiles.deleted, ['a.txt']);

  // (나) yolo fails -> opencode-ai write mode second.
  calls = [];
  result = await runFreeLlm('파일 수정해줘', 'write', {
    config, cwd: workdir,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('/gemini')) return { code: 1, stdout: '', stderr: '429 quota exceeded' };
      return { code: 0, stdout: JSON.stringify({ type: 'text', part: { text: '수정 완료' } }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'opencode-ai');
  assert.deepStrictEqual(result.attempts.map((a) => [a.engine, a.approvalMode]), [['gemini-cli', 'yolo'], ['opencode-ai', 'auto']]);

  // (다) Both fail -> overall failure (caller falls back to agy once).
  result = await runFreeLlm('파일 수정해줘', 'write', {
    config, cwd: workdir,
    execImpl: async () => ({ code: 1, stdout: '', stderr: '429 quota exceeded' })
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.attempts.length, 2);

  // (마) Simple query never escalates to yolo: llm_fallback fails, then
  // gemini-cli runs in plan mode.
  calls = [];
  result = await runFreeLlm('요약해줘', 'simple', {
    config, cwd: workdir,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('python3')) {
        return { code: 0, stdout: JSON.stringify({ ok: false, errors: ['429 quota exceeded'] }), stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify({ response: '요약 결과' }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'gemini-cli');
  assert.ok(calls[1].args.includes('plan'));
  assert.ok(!calls[1].args.includes('yolo'));
  assert.strictEqual(calls[1].timeoutMs, 45000);

  // (라) Sensitive: no engine spawned at all.
  let spawned = 0;
  result = await runFreeLlm('결제해줘', 'sensitive', { config, cwd: workdir, execImpl: async () => { spawned++; } });
  assert.strictEqual(result.reason, 'sensitive_skip');
  assert.strictEqual(spawned, 0);

  // Guardrail: explicit path outside home / traversal -> no yolo, agy fallback.
  spawned = 0;
  result = await runFreeLlm('/etc/some.conf 파일 삭제해줘', 'write', {
    config, homeDir: workdir, execImpl: async () => { spawned++; }
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'outside_workdir');
  assert.strictEqual(spawned, 0);
  result = await runFreeLlm('../secret.txt 삭제해줘', 'write', {
    config, homeDir: workdir, execImpl: async () => { spawned++; }
  });
  assert.strictEqual(result.reason, 'path_traversal');
  assert.strictEqual(spawned, 0);
  const resolved = resolveFreeLlmWorkdir(`${workdir}/sub/a.txt 수정해줘`, '/default', os.tmpdir());
  assert.strictEqual(resolved.outside, false);
  assert.strictEqual(resolved.cwd, workdir);

  // (바) Concurrency cap: second yolo waits, queue timeout -> fallback reason.
  const limiter = new FreeYoloLimiter(1, 50);
  let releaseFirst;
  const first = runFreeLlm('파일 만들어줘', 'write', {
    config, cwd: workdir, yoloLimiter: limiter,
    execImpl: () => new Promise((resolve) => {
      releaseFirst = () => resolve({ code: 0, stdout: JSON.stringify({ response: '완료' }), stderr: '' });
    })
  });
  const second = await runFreeLlm('파일 만들어줘', 'write', {
    config, cwd: workdir, yoloLimiter: limiter, yoloQueueTimeoutMs: 50,
    execImpl: async () => { throw new Error('must not spawn while queued out'); }
  });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.reason, 'yolo_queue_timeout');
  releaseFirst();
  assert.strictEqual((await first).ok, true);
});

test('runFreeSubprocess hard timeout kills the process group', async () => {
  const started = Date.now();
  const result = await runFreeSubprocess({
    bin: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 30000)'],
    cwd: os.tmpdir(), env: { PATH: process.env.PATH }, timeoutMs: 150
  });
  assert.strictEqual(result.timedOut, true);
  assert.ok(Date.now() - started < 5000, 'timeout must not wait for the child');
});

test('gemini-cli empty final answer: short summary re-ask, bounded retries', async () => {
  const config = {
    USE_FREE_LLM: 'true',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL: 'gemini-test',
    OPENROUTER_API_KEY: 'test-openrouter-key',
    OPENCODE_OPENROUTER_MODEL: 'openrouter/test:free'
  };
  const longPrompt = '긴 글 '.repeat(2000) + '위 내용을 요약해줘';

  // Empty once, then the short re-ask succeeds; opencode never runs.
  let calls = [];
  let geminiCalls = 0;
  let result = await runFreeLlm(longPrompt, 'tool', {
    config,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('/gemini')) {
        geminiCalls++;
        return geminiCalls === 1
          ? { code: 0, stdout: JSON.stringify({ response: '', stats: { tools: { totalCalls: 3 } } }), stderr: '' }
          : { code: 0, stdout: JSON.stringify({ response: '짧은 요약 결과' }), stderr: '' };
      }
      throw new Error('opencode must not run when the gemini re-ask succeeds');
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'gemini-cli');
  assert.strictEqual(result.text, '짧은 요약 결과');
  assert.strictEqual(result.attempts[0].emptyRetryCount, 1);
  assert.strictEqual(calls.length, 2);
  const retryPrompt = calls[1].args[1];
  assert.ok(retryPrompt.includes('이전 응답이 비어 있었다'));
  assert.ok(retryPrompt.includes('다시 수행하지 마라'));
  assert.ok(retryPrompt.length < calls[0].args[1].length, 're-ask must be shorter than the original');
  assert.ok(calls[1].timeoutMs <= 60000);

  // Empty every time: exactly 1 + 2 gemini calls (no loop), then opencode.
  calls = [];
  result = await runFreeLlm(longPrompt, 'tool', {
    config,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('/gemini')) {
        return { code: 0, stdout: JSON.stringify({ response: '  ' }), stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify({ type: 'text', part: { text: '대체 결과' } }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'opencode-ai');
  assert.strictEqual(calls.filter((c) => c.bin.endsWith('/gemini')).length, 3);
  assert.deepStrictEqual(result.attempts.map((a) => a.reason), ['empty_response', null]);
  assert.strictEqual(result.attempts[0].emptyRetryCount, 2);

  // Quota notice on stdout (empty stderr) is recorded precisely and is
  // not retried as an empty response.
  calls = [];
  result = await runFreeLlm('조회해줘', 'tool', {
    config,
    execImpl: async (call) => {
      calls.push(call);
      if (call.bin.endsWith('/gemini')) {
        return { code: 1, stdout: 'Rate limit exceeded: free-models-per-day', stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify({ type: 'text', part: { text: '조회 결과' } }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(calls.filter((c) => c.bin.endsWith('/gemini')).length, 1);
  assert.strictEqual(result.attempts[0].reason, 'quota_exceeded');
});

test('opencode-ai daily-limit cooldown: persisted, skipped, expires', async () => {
  const config = {
    USE_FREE_LLM: 'true',
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_MODEL: 'gemini-test',
    OPENROUTER_API_KEY: 'test-openrouter-key',
    OPENCODE_OPENROUTER_MODEL: 'openrouter/test:free'
  };
  const cooldownPath = path.join(tmpDir, 'quota-cooldown.json');
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);
  const until = nextUtcMidnightMs(now);
  assert.strictEqual(until, Date.UTC(2026, 11, 17, 0, 0, 0));

  // Daily-limit notice on opencode stdout (empty stderr) -> cooldown file.
  let opencodeCalls = 0;
  const failingExec = async (call) => {
    if (call.bin.endsWith('/gemini')) return { code: 1, stdout: '', stderr: '429 quota exceeded' };
    opencodeCalls++;
    return { code: 1, stdout: 'Rate limit exceeded: free-models-per-day. Add credits to unlock more.', stderr: '' };
  };
  let result = await runFreeLlm('조회해줘', 'tool', {
    config, execImpl: failingExec, quotaCooldownPath: cooldownPath, nowMs: now
  });
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.attempts.map((a) => a.reason), ['quota_exceeded', 'quota_exceeded']);
  assert.strictEqual(opencodeCalls, 1);
  assert.strictEqual(getQuotaCooldownUntil(cooldownPath, 'opencode-ai', now), until);
  const saved = JSON.parse(fs.readFileSync(cooldownPath, 'utf-8'));
  assert.strictEqual(saved['opencode-ai'].until, until);
  assert.strictEqual(saved['opencode-ai'].reason, 'quota_exceeded');

  // Same instant: opencode is skipped without spawning, reason recorded.
  result = await runFreeLlm('조회해줘', 'tool', {
    config, execImpl: failingExec, quotaCooldownPath: cooldownPath, nowMs: now + 1000
  });
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.attempts.map((a) => a.reason), ['quota_exceeded', 'quota_cooldown']);
  assert.strictEqual(result.attempts[1].cooldownUntil, until);
  assert.strictEqual(opencodeCalls, 1, 'opencode must not spawn during cooldown');

  // After expiry it runs again and a success clears the cooldown.
  result = await runFreeLlm('조회해줘', 'tool', {
    config,
    quotaCooldownPath: cooldownPath,
    nowMs: until + 1000,
    execImpl: async (call) => {
      if (call.bin.endsWith('/gemini')) return { code: 1, stdout: '', stderr: '429 quota exceeded' };
      opencodeCalls++;
      return { code: 0, stdout: JSON.stringify({ type: 'text', part: { text: '복구 결과' } }), stderr: '' };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.engine, 'opencode-ai');
  assert.strictEqual(opencodeCalls, 2);
  assert.strictEqual(getQuotaCooldownUntil(cooldownPath, 'opencode-ai', until + 2000), 0);

  // A plain per-minute rate limit gets no cooldown: next call retries.
  const rateCooldownPath = path.join(tmpDir, 'quota-cooldown-rate.json');
  let rateCalls = 0;
  const rateExec = async (call) => {
    if (call.bin.endsWith('/gemini')) return { code: 1, stdout: '', stderr: '429 quota exceeded' };
    rateCalls++;
    return { code: 1, stdout: '429 Too Many Requests: rate limit exceeded', stderr: '' };
  };
  result = await runFreeLlm('조회해줘', 'tool', {
    config, execImpl: rateExec, quotaCooldownPath: rateCooldownPath, nowMs: now
  });
  assert.strictEqual(result.attempts[1].reason, 'rate_limited');
  result = await runFreeLlm('조회해줘', 'tool', {
    config, execImpl: rateExec, quotaCooldownPath: rateCooldownPath, nowMs: now + 1000
  });
  assert.strictEqual(result.attempts[1].reason, 'rate_limited');
  assert.strictEqual(rateCalls, 2, 'plain rate limit must not be cooled down');
});
