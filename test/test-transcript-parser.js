const assert = require('assert');
const { parseTranscriptString, cleanUserMessage } = require('../transcript-parser');

// 1. Test cleanUserMessage with raw XML envelopes
const dirty = `<USER_REQUEST>
진행 현황을 알려줘.
</USER_REQUEST>
<ADDITIONAL_METADATA>
The current local time is: 2026-10-18T19:34:53+09:00.
</ADDITIONAL_METADATA>`;
assert.strictEqual(cleanUserMessage(dirty), '진행 현황을 알려줘.');
assert.strictEqual(cleanUserMessage('단순 텍스트'), '단순 텍스트');

// 2. Test JSONL parsing
const sampleJsonl = [
  JSON.stringify({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "안녕하세요! 테스트 질문입니다." }),
  JSON.stringify({
    step_index: 2,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    content: "안녕하세요! 답변입니다.\n```python\nprint('hello')\n```",
    tool_calls: [{ tool_name: "run_command", args: { CommandLine: "echo test" }, toolSummary: "Run echo test" }],
    thinking: "생각 중..."
  }),
  JSON.stringify({
    step_index: 3,
    source: "USER_EXPLICIT",
    type: "USER_INPUT",
    status: "DONE",
    content: dirty
  }),
  "{ corrupted json line"
].join('\n');

const result = parseTranscriptString(sampleJsonl, 10);
assert.strictEqual(result.turns.length, 3, 'Should parse exactly 3 valid turns');
assert.strictEqual(result.turns[0].role, 'user');
assert.strictEqual(result.turns[0].content, '안녕하세요! 테스트 질문입니다.');
assert.strictEqual(result.turns[1].role, 'assistant');
assert.strictEqual(result.turns[1].toolCalls.length, 1);
assert.strictEqual(result.turns[1].toolCalls[0].label, 'Run echo test');
assert.strictEqual(result.turns[1].thinking, '생각 중...');
assert.strictEqual(result.turns[2].role, 'user');
assert.strictEqual(result.turns[2].content, '진행 현황을 알려줘.');

// 3. Test user-turn aligned slicing when tool steps exceed limit
const singlePromptManySteps = [
  JSON.stringify({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "작업을 시작해줘." })
];
for (let i = 2; i <= 60; i++) {
  singlePromptManySteps.push(JSON.stringify({
    step_index: i,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    content: `단계 ${i} 완료`,
    tool_calls: [{ tool_name: "run_command", args: { CommandLine: `step ${i}` }, toolSummary: `Step ${i}` }]
  }));
}
const longResult = parseTranscriptString(singlePromptManySteps.join('\n'), 20);
assert.strictEqual(longResult.totalCount, 60, 'Total turns should be 60');
assert.strictEqual(longResult.turns[0].role, 'user', 'First turn must remain user prompt even if tool steps exceed limit');
assert.strictEqual(longResult.turns[0].content, '작업을 시작해줘.');
assert.strictEqual(longResult.turns.length, 60, 'Should preserve full exchange with user turn');
assert.strictEqual(longResult.hasEarlier, false, 'hasEarlier should be false since it started from index 0');

// 4. Test multi-exchange user turn alignment
const multiExchange = [
  JSON.stringify({ step_index: 1, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "질문 1" }),
  JSON.stringify({ step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "답변 1" }),
  JSON.stringify({ step_index: 3, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "질문 2" }),
  JSON.stringify({ step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "답변 2 - step 1" }),
  JSON.stringify({ step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "답변 2 - step 2" }),
  JSON.stringify({ step_index: 6, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "답변 2 - step 3" })
];
// Total 6 turns. Limit = 3. candidateStart = 6 - 3 = 3 (index 3 is "답변 2 - step 1").
// Nearest user turn <= 3 is index 2 ("질문 2").
// Should slice from index 2, keeping turns [2, 3, 4, 5], so turns[0] is "질문 2".
const multiResult = parseTranscriptString(multiExchange.join('\n'), 3);
assert.strictEqual(multiResult.totalCount, 6);
assert.strictEqual(multiResult.turns[0].role, 'user');
assert.strictEqual(multiResult.turns[0].content, '질문 2');
assert.strictEqual(multiResult.turns.length, 4);
assert.strictEqual(multiResult.hasEarlier, true);
assert.strictEqual(multiResult.earliestIndex, 3);
assert.strictEqual(multiResult.latestIndex, 6);

// 5. Test pagination with beforeIndex
const earlierResult = parseTranscriptString(multiExchange.join('\n'), 3, multiResult.earliestIndex);
assert.strictEqual(earlierResult.totalCount, 6);
assert.strictEqual(earlierResult.turns.length, 2, 'Should return earlier 2 turns');
assert.strictEqual(earlierResult.turns[0].content, '질문 1');
assert.strictEqual(earlierResult.turns[1].content, '답변 1');
assert.strictEqual(earlierResult.hasEarlier, false, 'No earlier turns left');
assert.strictEqual(earlierResult.earliestIndex, 1);
assert.strictEqual(earlierResult.latestIndex, 2);

// 6. Test attachment extraction from user input
const withAttachment = JSON.stringify({
  step_index: 7,
  source: "USER_EXPLICIT",
  type: "USER_INPUT",
  status: "DONE",
  content: "스크롤 다운 기능을 고쳐줘.\n\n[첨부 파일]\n- /home/ttolmany/.local/share/session-manager/uploads/test.txt"
});
const attachResult = parseTranscriptString(withAttachment, 1);
assert.strictEqual(attachResult.turns[0].content, '스크롤 다운 기능을 고쳐줘.');
assert(Array.isArray(attachResult.turns[0].attachments), 'attachments should be an array');
assert.strictEqual(attachResult.turns[0].attachments.length, 1);
assert.strictEqual(attachResult.turns[0].attachments[0].name, 'test.txt');
assert.strictEqual(attachResult.turns[0].attachments[0].url, '/uploads/test.txt');

// 7. Test ask_question pending and answered extraction
const questionJsonl = [
  JSON.stringify({
    step_index: 10,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    tool_calls: [{
      name: "ask_question",
      args: {
        questions: [{
          question: "어느 방향으로 개발할까요?",
          is_multi_select: false,
          options: ["옵션 A", "옵션 B"]
        }]
      }
    }]
  })
].join('\n');

const pendingResult = parseTranscriptString(questionJsonl, 10);
assert.strictEqual(pendingResult.turns.length, 1);
assert(pendingResult.turns[0].questionData, 'Turn should have questionData');
assert.strictEqual(pendingResult.turns[0].questionData.isPending, true, 'Question should be pending');
assert.strictEqual(pendingResult.turns[0].questionData.isAnswered, false);
assert.strictEqual(pendingResult.turns[0].questionData.questions[0].question, '어느 방향으로 개발할까요?');
assert.strictEqual(pendingResult.turns[0].questionData.questions[0].options.length, 2);

// Answered test
const answeredJsonl = [
  JSON.stringify({
    step_index: 10,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    tool_calls: [{
      name: "ask_question",
      args: {
        questions: [{
          question: "어느 방향으로 개발할까요?",
          is_multi_select: false,
          options: ["옵션 A", "옵션 B"]
        }]
      }
    }]
  }),
  JSON.stringify({
    step_index: 11,
    source: "MODEL",
    type: "GENERIC",
    status: "DONE",
    content: "Created At: ...\nCompleted At: ...\nA1: 옵션 A"
  })
].join('\n');

const answeredResult = parseTranscriptString(answeredJsonl, 10);
assert.strictEqual(answeredResult.turns.length, 1);
assert(answeredResult.turns[0].questionData, 'Turn should have questionData');
assert.strictEqual(answeredResult.turns[0].questionData.isPending, false, 'Question should not be pending');
assert.strictEqual(answeredResult.turns[0].questionData.isAnswered, true);
assert.strictEqual(answeredResult.turns[0].questionData.answer, '옵션 A');

// 7.1 Test default_api:ask_question and multi-question support
const multiQuestionJsonl = [
  JSON.stringify({
    step_index: 20,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    tool_calls: [{
      name: "default_api:ask_question",
      args: {
        questions: [
          {
            question: "첫 번째 질문입니다?",
            is_multi_select: false,
            options: ["(추천) 옵션 1", "옵션 2"]
          },
          {
            question: "두 번째 질문입니다?",
            is_multi_select: true,
            options: ["항목 A", "항목 B", "항목 C"]
          }
        ]
      }
    }]
  })
].join('\n');

const multiQResult = parseTranscriptString(multiQuestionJsonl, 10);
assert.strictEqual(multiQResult.turns.length, 1);
assert(multiQResult.turns[0].questionData, 'Turn should have questionData from default_api:ask_question');
assert.strictEqual(multiQResult.turns[0].questionData.isPending, true);
assert.strictEqual(multiQResult.turns[0].questionData.questions.length, 2);
assert.strictEqual(multiQResult.turns[0].questionData.questions[0].question, '첫 번째 질문입니다?');
assert.strictEqual(multiQResult.turns[0].questionData.questions[1].is_multi_select, true);
assert.strictEqual(multiQResult.turns[0].questionData.questions[1].options.length, 3);

// 8. Test groupTurnsForDisplay merging preserves questionData
function simulateGroupTurnsForDisplay(rawTurns) {
  const grouped = [];
  for (const turn of rawTurns) {
    if (turn.role === 'user') {
      grouped.push({ ...turn });
    } else if (turn.role === 'assistant') {
      const prev = grouped[grouped.length - 1];
      if (prev && prev.role === 'assistant') {
        if (turn.thinking && typeof turn.thinking === 'string' && turn.thinking.trim()) {
          prev.thinkings = prev.thinkings || (prev.thinking ? [prev.thinking] : []);
          prev.thinkings.push(turn.thinking.trim());
          prev.thinking = turn.thinking.trim();
        }
        if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
          prev.toolCalls = (prev.toolCalls || []).concat(turn.toolCalls);
        }
        if (turn.content && typeof turn.content === 'string' && turn.content.trim()) {
          prev.content = (prev.content ? prev.content + '\n\n' : '') + turn.content.trim();
        }
        if (turn.questionData) {
          prev.questionData = turn.questionData;
        }
        prev.index = turn.index || prev.index;
        prev.timestamp = turn.timestamp || prev.timestamp;
      } else {
        grouped.push({
          ...turn,
          thinkings: turn.thinking ? [turn.thinking.trim()] : [],
          toolCalls: Array.isArray(turn.toolCalls) ? [...turn.toolCalls] : [],
          questionData: turn.questionData || null
        });
      }
    }
  }
  return grouped;
}

const unmergedTurns = [
  { role: 'user', content: '시작' },
  { role: 'assistant', index: 1, toolCalls: [{ name: 'read_file' }] },
  { role: 'assistant', index: 2, toolCalls: [{ name: 'read_file' }] },
  { role: 'assistant', index: 3, toolCalls: [{ name: 'ask_question' }], questionData: { isPending: true, questions: [{ question: 'Q?' }] } }
];

const merged = simulateGroupTurnsForDisplay(unmergedTurns);
assert.strictEqual(merged.length, 2, 'Should group into 1 user turn and 1 assistant turn');
assert.strictEqual(merged[1].role, 'assistant');
assert.strictEqual(merged[1].toolCalls.length, 3);
assert(merged[1].questionData, 'Merged assistant turn MUST retain questionData');
assert.strictEqual(merged[1].questionData.isPending, true);
assert.strictEqual(merged[1].index, 3, 'Merged assistant turn should have latest index 3');

// 7. Test /compact CHECKPOINT step parsing (prevents infinite processing spinner)
const compactJsonl = [
  JSON.stringify({ step_index: 100, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' }),
  JSON.stringify({ step_index: 101, source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', content: '# Resuming from a compaction\nSummary body' })
].join('\n');

const compactParsed = parseTranscriptString(compactJsonl, 10);
assert.strictEqual(compactParsed.turns.length, 2, 'CHECKPOINT after /compact should produce an assistant completion turn');
assert.strictEqual(compactParsed.turns[0].role, 'user');
assert.strictEqual(compactParsed.turns[1].role, 'assistant');
assert.strictEqual(compactParsed.turns[1].isCompactionCheckpoint, true);
assert(compactParsed.turns[1].content.includes('압축'), 'CHECKPOINT turn should contain Korean compaction message');
assert.strictEqual(compactParsed.turns[1].thinking, '# Resuming from a compaction\nSummary body');

// 8. Test 64 KiB inline display cap on huge tool args & thinking (agy v1.5.27)
const hugeStr = '가'.repeat(30000); // 90,000 bytes (> 64 KiB)
const hugeJsonl = JSON.stringify({
  step_index: 200,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  content: '요약 완료',
  thinking: hugeStr,
  tool_calls: [{ tool_name: 'write_file', args: { Content: hugeStr } }]
});
const hugeParsed = parseTranscriptString(hugeJsonl, 10);
assert.strictEqual(hugeParsed.turns.length, 1);
assert(hugeParsed.turns[0].thinking.includes('64 KiB 표시 상한'), 'Huge thinking should be capped at 64 KiB');
assert(Buffer.byteLength(hugeParsed.turns[0].toolCalls[0].args.Content, 'utf8') < 66000, 'Huge tool arg should be capped near 64 KiB');

// 9. Test external free LLM detection (positive invocation & false-positive guard on grep)
const freeLlmJsonl = [
  JSON.stringify({
    step_index: 300,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    content: '무료 LLM으로 요약 완료했습니다.',
    tool_calls: [
      {
        tool_name: 'run_command',
        args: { CommandLine: 'python3 /home/ttolmany/scripts/reservation-monitor/llm_fallback.py --prompt "요약해줘" --json' }
      }
    ]
  }),
  JSON.stringify({
    step_index: 301,
    source: 'SYSTEM',
    type: 'GENERIC',
    status: 'DONE',
    content: 'Command output:\n{"ok": true, "provider": "groq", "text": "요약 결과"}'
  }),
  JSON.stringify({
    step_index: 302,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    content: '소스 grep해줘'
  }),
  JSON.stringify({
    step_index: 303,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    content: 'grep 결과입니다.',
    tool_calls: [
      {
        tool_name: 'run_command',
        args: { CommandLine: 'grep -rn "llm_fallback" /home/ttolmany/scripts' }
      }
    ]
  })
].join('\n');

const freeLlmParsed = parseTranscriptString(freeLlmJsonl, 10);
assert.strictEqual(freeLlmParsed.turns[0].usedFreeLlm, true, 'Free LLM invocation turn should be marked usedFreeLlm');
assert.strictEqual(freeLlmParsed.turns[0].freeLlmProvider, 'groq', 'Free LLM provider should be extracted from output');
assert(!freeLlmParsed.turns[2].usedFreeLlm, 'Simple grep mentioning llm_fallback.py must NOT be flagged as usedFreeLlm');

console.log('✅ test-transcript-parser passed!');
