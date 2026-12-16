const fs = require('fs');

const MAX_INLINE_DISPLAY_BYTES = 65536; // 64 KiB cap aligned with agy v1.5.27

/**
 * Truncate overly large inline display payloads at a valid UTF-8 boundary
 * so multi-megabyte tool/checkpoint outputs do not freeze the mobile browser.
 */
function capInlineText(str, maxBytes = MAX_INLINE_DISPLAY_BYTES) {
  if (typeof str !== 'string') return str;
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to avoid splitting a codepoint
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end--;
  }
  return buf.slice(0, end).toString('utf8') + '\n... [64 KiB 표시 상한으로 일부 생략됨]';
}

function extractFreeLlmInfo(toolCalls, subsequentItems, obj) {
  if (obj && (obj.usedFreeLlm || obj.isFreeLlm || obj.freeLlmProvider)) {
    return { usedFreeLlm: true, provider: obj.freeLlmProvider || null };
  }

  let detected = false;
  let provider = null;

  if (Array.isArray(toolCalls)) {
    for (const tc of toolCalls) {
      if (!tc || tc.name !== 'run_command') continue;
      const rawCmd = cleanString(tc.args && tc.args.CommandLine);
      if (!rawCmd) continue;
      // Exclude read-only search/inspect/test commands to avoid false positives when editing llm_fallback.py
      if (/^(grep|rg|ls|cat|head|tail|sed|awk|diff|git)\b/i.test(rawCmd)) continue;
      if (/\b(unittest|pytest|py_compile|test_llm_fallback)\b/i.test(rawCmd)) continue;

      const runsFallbackScript = /\bllm_fallback\.py\b/.test(rawCmd) &&
        !(/\b(grep|rg|cat|head|tail|ls|sed|awk|git)\b[^|;&]*\bllm_fallback\.py\b/i.test(rawCmd));
      const callsGenerateText = /llm_fallback\.generate_text\s*\(|from\s+llm_fallback\s+import\s+generate_text/.test(rawCmd);

      if (runsFallbackScript || callsGenerateText) {
        detected = true;
        break;
      }
    }
  }

  if (Array.isArray(subsequentItems)) {
    for (const item of subsequentItems) {
      if (!item || item.type === 'USER_INPUT' || item.type === 'PLANNER_RESPONSE') break;
      if (item.type === 'GENERIC' && item.content) {
        const text = String(item.content);
        const jsonMatch = text.match(/"ok"\s*:\s*true\s*,\s*"provider"\s*:\s*"([a-z0-9_.-]+)"/i);
        if (jsonMatch) {
          detected = true;
          provider = jsonMatch[1].toLowerCase();
          break;
        }
      }
    }
  }

  return detected ? { usedFreeLlm: true, provider } : null;
}

function capToolArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === 'string' ? capInlineText(v) : v;
  }
  return out;
}

function cleanUserMessage(raw) {
  if (!raw) return '';
  let text = String(raw);

  // 1. Extract <USER_REQUEST>...</USER_REQUEST> if present
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) {
    text = reqMatch[1];
  }

  // 2. Strip XML system envelopes
  text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  text = text.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '');
  text = text.replace(/<[^>]+>/g, '');

  return text.trim();
}

function cleanString(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/^["'\s]+|["'\s]+$/g, '').trim();
}

function extractUserAttachments(rawText) {
  let text = String(rawText || '');
  const attachments = [];

  const attachBlockRegex = /(?:\n\s*)?\[(?:첨부 파일|Attached Files)\]\s*([\s\S]*)$/i;
  const match = text.match(attachBlockRegex);

  if (match) {
    const listPart = match[1];
    text = text.slice(0, match.index).trim();
    const lines = listPart.split('\n');
    for (const line of lines) {
      const trimmed = line.replace(/^[\s\-\*•]+/, '').trim();
      if (!trimmed) continue;
      const fileName = trimmed.split('/').pop() || 'attachment';
      const isUpload = trimmed.includes('/uploads/');
      const url = isUpload ? `/uploads/${fileName}` : trimmed;
      attachments.push({
        name: fileName,
        path: trimmed,
        url: url
      });
    }
  }

  return { text, attachments };
}

function extractQuestionData(toolCalls, subsequentItems) {
  const askCall = toolCalls.find(tc => {
    const n = tc.name || tc.tool_name || '';
    return n === 'ask_question' || n.endsWith(':ask_question') || n.endsWith('/ask_question');
  });
  if (!askCall) return null;

  let args = askCall.args;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch (e) {}
  }
  let rawQuestions = args?.questions;
  if (typeof rawQuestions === 'string') {
    try {
      rawQuestions = JSON.parse(rawQuestions);
    } catch (e) {}
  }

  const list = [];
  if (Array.isArray(rawQuestions)) {
    for (const q of rawQuestions) {
      if (!q) continue;
      const rawOptions = Array.isArray(q.options) ? q.options : [];
      const options = rawOptions.map((opt, optIdx) => {
        if (typeof opt === 'object' && opt !== null) {
          return { id: String(opt.id || optIdx + 1), text: String(opt.text || '') };
        }
        return { id: String(optIdx + 1), text: String(opt || '') };
      });
      list.push({
        question: q.question || '',
        is_multi_select: !!q.is_multi_select,
        options
      });
    }
  } else if (rawQuestions && typeof rawQuestions === 'object') {
    const rawOptions = Array.isArray(rawQuestions.options) ? rawQuestions.options : [];
    const options = rawOptions.map((opt, optIdx) => {
      if (typeof opt === 'object' && opt !== null) {
        return { id: String(opt.id || optIdx + 1), text: String(opt.text || '') };
      }
      return { id: String(optIdx + 1), text: String(opt || '') };
    });
    list.push({
      question: rawQuestions.question || '',
      is_multi_select: !!rawQuestions.is_multi_select,
      options
    });
  }

  if (list.length === 0) return null;

  // Determine if question has already been answered
  let isAnswered = false;
  let answer = null;

  if (Array.isArray(subsequentItems)) {
    for (const item of subsequentItems) {
      if (item.type === 'GENERIC' && item.content) {
        const text = String(item.content);
        const match = text.match(/A\d+:\s*([^\r\n]+)/i);
        if (match) {
          isAnswered = true;
          answer = match[1].trim();
          break;
        } else if (text.includes('Completed At:')) {
          isAnswered = true;
          answer = text.split('\n').pop()?.trim() || null;
          break;
        }
      } else if (item.type === 'PLANNER_RESPONSE' || item.type === 'USER_INPUT') {
        isAnswered = true;
        break;
      }
    }
  }

  return {
    isPending: !isAnswered,
    isAnswered: isAnswered,
    answer: answer,
    questions: list
  };
}

function parseTranscriptString(rawText, limit = 50, beforeIndex = null) {
  if (!rawText || !rawText.trim()) {
    return { turns: [], totalCount: 0, hasEarlier: false, earliestIndex: null, latestIndex: null };
  }

  const lines = rawText.trim().split('\n');
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      items.push(JSON.parse(line));
    } catch (e) {}
  }

  const allTurns = [];

  for (let i = 0; i < items.length; i++) {
    const obj = items[i];
    try {
      if (obj.type === 'USER_INPUT') {
        const cleaned = cleanUserMessage(obj.content);
        if (!cleaned) continue;
        const { text: contentText, attachments } = extractUserAttachments(cleaned);
        allTurns.push({
          index: obj.step_index || allTurns.length + 1,
          role: 'user',
          content: contentText,
          attachments: attachments,
          timestamp: obj.timestamp || obj.created_at || null
        });
      } else if (obj.type === 'PLANNER_RESPONSE') {
        const toolCalls = [];
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            let summary = tc.toolSummary || null;
            let action = tc.toolAction || null;
            let args = tc.args || {};

            if (typeof args === 'string') {
              try { args = JSON.parse(args); } catch (e) {}
            }

            // Clean up surrounding quotes
            summary = cleanString(summary);
            action = cleanString(action);

            // Determine friendly label
            let label = summary || action;
            const toolName = tc.tool_name || tc.name || 'tool';
            if (!label) {
              if (toolName === 'run_command' && args.CommandLine) {
                label = 'Run command: ' + cleanString(args.CommandLine).slice(0, 50);
              } else if (toolName === 'view_file' && args.AbsolutePath) {
                const parts = cleanString(args.AbsolutePath).split('/');
                label = 'View ' + parts[parts.length - 1];
              } else if (toolName === 'search_web' && args.query) {
                label = 'Search web: ' + cleanString(args.query);
              } else if (toolName === 'ask_question' || toolName.endsWith(':ask_question') || toolName.endsWith('/ask_question')) {
                label = '질문 (선택지 제시)';
              } else {
                label = toolName;
              }
            }

            toolCalls.push({
              name: toolName,
              label,
              args: capToolArgs(args),
              status: tc.status || obj.status || 'DONE'
            });
          }
        }

        const content = obj.content || '';
        const thinking = obj.thinking ? capInlineText(obj.thinking) : null;

        // Extract interactive question data if present
        const subsequentItems = items.slice(i + 1);
        const questionData = extractQuestionData(toolCalls, subsequentItems);
        const freeLlmInfo = extractFreeLlmInfo(toolCalls, subsequentItems, obj);

        // Skip completely empty turns (unless it has questionData)
        if (!content.trim() && !thinking && toolCalls.length === 0 && !questionData) {
          continue;
        }

        const turnObj = {
          index: obj.step_index || allTurns.length + 1,
          role: 'assistant',
          content,
          toolCalls,
          thinking,
          timestamp: obj.timestamp || obj.created_at || null
        };

        if (questionData) {
          turnObj.questionData = questionData;
        }
        if (freeLlmInfo && freeLlmInfo.usedFreeLlm) {
          turnObj.usedFreeLlm = true;
          if (freeLlmInfo.provider) {
            turnObj.freeLlmProvider = freeLlmInfo.provider;
          }
        }

        allTurns.push(turnObj);
      } else if (obj.type === 'CHECKPOINT') {
        const rawCheckpoint = typeof obj.content === 'string' ? obj.content.trim() : '';
        allTurns.push({
          index: obj.step_index || allTurns.length + 1,
          role: 'assistant',
          content: '🗜️ 대화 컨텍스트가 요약·압축되었습니다.',
          toolCalls: [],
          thinking: rawCheckpoint ? capInlineText(rawCheckpoint) : null,
          isCompactionCheckpoint: true,
          timestamp: obj.timestamp || obj.created_at || null
        });
      }
    } catch (e) {
      // Ignore corrupted lines safely
    }
  }

  const totalCount = allTurns.length;
  let candidateTurns = allTurns;

  if (beforeIndex !== null && beforeIndex !== undefined && !isNaN(beforeIndex)) {
    const beforeIdxNum = Number(beforeIndex);
    candidateTurns = allTurns.filter(t => t.index < beforeIdxNum);
  }

  let turns = candidateTurns;
  let hasEarlier = false;

  if (limit && candidateTurns.length > limit) {
    const candidateStart = candidateTurns.length - limit;
    const userIndices = [];
    for (let i = 0; i < candidateTurns.length; i++) {
      if (candidateTurns[i].role === 'user') {
        userIndices.push(i);
      }
    }

    let startIndex = candidateStart;
    if (userIndices.length > 0) {
      // Find the user turn at or immediately preceding candidateStart
      // so turns[0] always begins cleanly with a user conversational prompt
      let bestUserIdx = -1;
      for (let i = userIndices.length - 1; i >= 0; i--) {
        if (userIndices[i] <= candidateStart) {
          bestUserIdx = userIndices[i];
          break;
        }
      }

      if (bestUserIdx !== -1) {
        startIndex = bestUserIdx;
      } else {
        // All user turns are after candidateStart, start at first user turn
        startIndex = userIndices[0];
      }
    }

    if (startIndex > 0) {
      turns = candidateTurns.slice(startIndex);
      hasEarlier = true;
    } else {
      turns = candidateTurns;
      hasEarlier = false;
    }
  }

  return {
    turns,
    totalCount,
    hasEarlier,
    earliestIndex: turns.length > 0 ? turns[0].index : null,
    latestIndex: turns.length > 0 ? turns[turns.length - 1].index : null
  };
}

function parseTranscriptFile(filePath, limit = 50, beforeIndex = null) {
  if (!fs.existsSync(filePath)) {
    return { turns: [], totalCount: 0, hasEarlier: false, earliestIndex: null, latestIndex: null };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return parseTranscriptString(raw, limit, beforeIndex);
  } catch (err) {
    console.error(`Failed to read transcript file ${filePath}:`, err);
    return { turns: [], totalCount: 0, hasEarlier: false, earliestIndex: null, latestIndex: null };
  }
}

module.exports = {
  cleanUserMessage,
  parseTranscriptString,
  parseTranscriptFile
};
