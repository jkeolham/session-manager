import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync, execFileSync, execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const { getCategorizedSessions } = require('./session-discovery.js');
const { parseTranscriptFile, parseTranscriptString } = require('./transcript-parser.js');
const daemonBridge = require('./daemon-bridge.js');

const execFileAsync = promisify(execFile);
const TELEMETRY_COLLECTOR_PY = path.join(__dirname, 'telemetry_collector.py');
const GLOBAL_MODEL_OVERRIDE_PATH = path.join(__dirname, 'data', 'global_model_override.json');
const SESSION_FREE_LLM_PREFS_PATH = path.join(__dirname, 'data', 'session_free_llm_prefs.json');
const FREE_LLM_HISTORY_PATH = path.join(__dirname, 'data', 'free_llm_history.jsonl');
const FREE_LLM_QUOTA_COOLDOWN_PATH = path.join(__dirname, 'data', 'free_llm_quota_cooldown.json');
// Absolute paths / key names are deliberately not embedded in the directive
// that is sent into an agy conversation; the server-side free runner below
// owns the concrete binary paths, isolated HOMEs and key loading.
const FREE_LLM_SYSTEM_DIRECTIVE = '[시스템 지침: 이 세션은 무료 LLM 우선 사용이 설정되어 있습니다. 단순 요약·질의응답·초안 생성은 agy 토큰 대신 llm_fallback.py를, 비민감 파일 읽기·쓰기·편집·명령 실행 같은 툴 작업은 gemini-cli(yolo 모드, 격리 HOME, 작업 디렉터리 한정)와 2순위 폴백 opencode-ai를 우선 호출하여 처리하세요. 비밀번호·결제·외부 발송·민감 설정 변경은 무료 경로로 처리하지 마세요.]';
const FREE_LLM_HOME_DIR = process.env.HOME || '/home/ttolmany';
const FREE_LLM_FALLBACK_PY = path.join(FREE_LLM_HOME_DIR, 'scripts/reservation-monitor/llm_fallback.py');
const FREE_LLM_KEYS_ENV_PATH = path.join(FREE_LLM_HOME_DIR, '.config/jarvis-llm/free_keys.env');
const GEMINI_CLI_BIN = path.join(FREE_LLM_HOME_DIR, '.npm-global/bin/gemini');
const GEMINI_CLI_ISOLATED_HOME = '/tmp/gemini-cli-home';
const OPENCODE_CLI_BIN = path.join(FREE_LLM_HOME_DIR, '.npm-global/bin/opencode');
const OPENCODE_CLI_ISOLATED_HOME = '/tmp/opencode-cli-home';
const OPENCODE_CLI_DEFAULT_MODEL = 'openrouter/nvidia/nemotron-3.5-lightning:free';
const FREE_CLI_DEFAULT_CWD = path.join(FREE_LLM_HOME_DIR, '.gemini/antigravity-cli/scratch/imc-agent');
const FREE_LLM_FALLBACK_SENTINEL = 'FALLBACK_REQUIRED';
const FREE_LLM_HANDOFF_MAX_TURNS = 10;
const FREE_LLM_HANDOFF_MAX_CHARS = 6000;
const FREE_YOLO_GEMINI_TIMEOUT_MS = 240000;
const FREE_YOLO_OPENCODE_TIMEOUT_MS = 240000;
const FREE_YOLO_MAX_CONCURRENT = 2;
const FREE_YOLO_QUEUE_TIMEOUT_MS = 120000;
const GEMINI_EMPTY_MAX_RETRIES = 2;
const GEMINI_EMPTY_RETRY_TIMEOUT_MS = 60000;
const OPENCODE_QUOTA_COOLDOWN_MS = 3 * 60 * 60 * 1000;
const DASHBOARD_CACHE_TTL_MS = 3000;
const DASHBOARD_REFRESH_COOLDOWN_MS = 2000;
const DASHBOARD_ALLOWED_RANGES = new Set(['1h', '6h', '24h']);

export function computePaidWeeklyBreakdown(sessions = [], quotaGroups = [], nowMs = Date.now()) {
  const defaultWindowStart = nowMs - 7 * 86400 * 1000;
  const groups = {
    gemini: { label: 'Gemini Models', usedPct: 0, remainingPct: 100, resetTime: null, windowStartMs: defaultWindowStart },
    claude_gpt: { label: 'Claude & GPT', usedPct: 0, remainingPct: 100, resetTime: null, windowStartMs: defaultWindowStart }
  };

  for (const g of (Array.isArray(quotaGroups) ? quotaGroups : [])) {
    const name = String(g?.displayName || '').toLowerCase();
    const gKey = name.includes('gemini') ? 'gemini' : ((name.includes('claude') || name.includes('gpt')) ? 'claude_gpt' : null);
    if (!gKey) continue;
    const buckets = Array.isArray(g?.buckets) ? g.buckets : (g?.quotaInfo ? [g.quotaInfo] : []);
    const weekly = buckets.find((b) => String(b?.window || '').toLowerCase() === 'weekly' || String(b?.bucketId || '').includes('weekly')) || buckets[0];
    if (!weekly) continue;
    const remFrac = typeof weekly.remainingFraction === 'number' ? Math.max(0, Math.min(1, weekly.remainingFraction)) : 1;
    const resetMs = weekly.resetTime ? Date.parse(weekly.resetTime) : NaN;
    groups[gKey] = {
      label: g.displayName || groups[gKey].label,
      usedPct: Math.round((1 - remFrac) * 1000) / 10,
      remainingPct: Math.round(remFrac * 1000) / 10,
      resetTime: weekly.resetTime || null,
      windowStartMs: Number.isFinite(resetMs) ? (resetMs - 7 * 86400 * 1000) : defaultWindowStart
    };
  }

  const perSession = [];
  const groupWeightTotals = { gemini: 0, claude_gpt: 0 };

  for (const s of (Array.isArray(sessions) ? sessions : [])) {
    if (!s || s.source !== 'agy') continue;
    const gKey = s.modelGroup === 'claude_gpt' ? 'claude_gpt' : 'gemini';
    const minHour = Math.floor(groups[gKey].windowStartMs / 3600000);
    const buckets = (s.hourlyBuckets && typeof s.hourlyBuckets === 'object') ? s.hourlyBuckets : {};
    let wi = 0, wc = 0, wo = 0;
    for (const [hStr, b] of Object.entries(buckets)) {
      if (Number(hStr) < minHour || !b || typeof b !== 'object') continue;
      wi += Number(b.i || 0);
      wc += Number(b.c || 0);
      wo += Number(b.o || 0);
    }
    const weighted = wi + wo * 4 + wc * 0.1;
    if (weighted <= 0) continue;
    groupWeightTotals[gKey] += weighted;
    perSession.push({
      id: s.id,
      title: s.title || s.id,
      model: s.model || 'Unknown',
      modelGroup: gKey,
      status: s.status || 'idle',
      clickable: !!s.clickable,
      weeklyInputTokens: wi,
      weeklyCacheReadTokens: wc,
      weeklyOutputTokens: wo,
      weeklyTotalTokens: wi + wc + wo,
      _weighted: weighted
    });
  }

  for (const item of perSession) {
    const gTotal = groupWeightTotals[item.modelGroup] || 0;
    const usedPct = groups[item.modelGroup]?.usedPct || 0;
    item.estQuotaPct = (gTotal > 0 && usedPct > 0)
      ? Math.round((item._weighted / gTotal) * usedPct * 10) / 10
      : 0;
    delete item._weighted;
  }

  perSession.sort((a, b) => (b.estQuotaPct - a.estQuotaPct) || (b.weeklyTotalTokens - a.weeklyTotalTokens));

  return {
    groups,
    sessions: perSession.slice(0, 30)
  };
}

const ALLOWED_UPLOAD_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  '.pdf', '.txt', '.md', '.json', '.log',
  '.py', '.js', '.ts', '.mjs', '.sh', '.csv'
]);

// agy v1.5.32: RPC 입력 검증. cid/session/제목에 NUL·제어문자가 섞이면 거부한다.
// (브랜치명·커스터마이제이션 파일명 입력 표면은 세션 매니저에 없음)
export function hasControlChars(value) {
  return typeof value === 'string' && /[\u0000-\u001f\u007f]/.test(value);
}

const HOME_DIR = process.env.HOME || '/home/ttolmany';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip'
};

export function resolveTranscriptPath(cid, sessionName) {
  const home = process.env.HOME || '/home/ttolmany';
  const brainDirs = [
    path.join(home, '.gemini/antigravity-cli/brain'),
    path.join(home, '.gemini/antigravity-ide/brain')
  ];

  function getBestTranscript(dir) {
    // Prefer transcript_full.jsonl to prevent content truncation on long turns/tables
    const full = path.join(dir, '.system_generated/logs/transcript_full.jsonl');
    if (fs.existsSync(full)) return full;
    const compact = path.join(dir, '.system_generated/logs/transcript.jsonl');
    if (fs.existsSync(compact)) return compact;
    return null;
  }

  if (cid) {
    for (const bDir of brainDirs) {
      const best = getBestTranscript(path.join(bDir, cid));
      if (best) return best;
    }
  }

  let prefix = cid ? cid.slice(0, 8) : null;
  if (!prefix && sessionName && sessionName.startsWith('rc_')) {
    prefix = sessionName.replace('rc_', '').slice(0, 8);
  }

  if (prefix) {
    for (const bDir of brainDirs) {
      if (!fs.existsSync(bDir)) continue;
      try {
        const entries = fs.readdirSync(bDir);
        for (const entry of entries) {
          if (entry.startsWith(prefix)) {
            const best = getBestTranscript(path.join(bDir, entry));
            if (best) return best;
          }
        }
      } catch (e) {}
    }
  }

  return null;
}

export function findFullCidByPrefix(prefix) {
  if (!prefix) return null;
  const home = process.env.HOME || '/home/ttolmany';
  const brainDirs = [
    path.join(home, '.gemini/antigravity-cli/brain'),
    path.join(home, '.gemini/antigravity-ide/brain')
  ];
  for (const bDir of brainDirs) {
    if (!fs.existsSync(bDir)) continue;
    try {
      const entries = fs.readdirSync(bDir);
      for (const entry of entries) {
        if (entry.startsWith(prefix)) {
          return entry;
        }
      }
    } catch (e) {}
  }
  return null;
}

export function sendTextToTmux(sessionName, text, cid = null) {
  if (!sessionName || typeof text !== 'string' || !text.trim()) {
    throw new Error('Missing sessionName or text');
  }
  // Sanitize sessionName (alphanumeric, underscore, dash only)
  if (!/^[a-zA-Z0-9_\-]+$/.test(sessionName)) {
    throw new Error('Invalid session name format');
  }
  if (text.length > 65536) {
    throw new Error('Text exceeds maximum allowed length of 64KB');
  }

  // Antigravity conversations are never typed into a TUI (the daemon owns them);
  // only existing Claude/Codex/shell tmux sessions get here.
  try {
    execFileSync('tmux', ['has-session', '-t', sessionName], { stdio: ['ignore', 'ignore', 'ignore'] });
  } catch (e) {
    throw new Error(`tmux session ${sessionName} not found`);
  }

  const tmpFile = path.join(os.tmpdir(), `prompt_web_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.txt`);
  try {
    fs.writeFileSync(tmpFile, text, 'utf-8');
    // 1. Cancel copy-mode in tmux if active
    try {
      execFileSync('tmux', ['send-keys', '-t', sessionName, '-X', 'cancel'], { stdio: ['ignore', 'ignore', 'ignore'] });
    } catch (e) {}
    // 2. Load buffer and paste with bracketed mode (-p) to prevent newlines from auto-submitting
    execFileSync('tmux', ['load-buffer', tmpFile], { stdio: ['ignore', 'ignore', 'ignore'] });
    execFileSync('tmux', ['paste-buffer', '-p', '-t', sessionName], { stdio: ['ignore', 'ignore', 'ignore'] });
    // 3. Small flush delay
    execFileSync('sleep', ['0.05'], { stdio: ['ignore', 'ignore', 'ignore'] });
    // 4. Send Enter to submit
    execFileSync('tmux', ['send-keys', '-t', sessionName, 'C-m'], { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch (err) {
    console.error(`Failed to send text to tmux session ${sessionName}:`, err.message);
    throw err;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (e) {}
  }
}

// The official web dashboard URL for an Antigravity conversation.
// antigravity.google.com is the authenticated top-level host.
// (static.usercontent.goog is an internal sandboxed iframe that cannot be opened directly in a browser tab without losing auth/context)
export function dashboardUrlForConversation(cid) {
  if (!cid) return 'https://antigravity.google.com';
  return `https://antigravity.google.com/c/${cid}`;
}

export function captureTmuxPane(sessionName, lines = 300) {
  if (!sessionName || typeof sessionName !== 'string' || !/^[a-zA-Z0-9_\-]+$/.test(sessionName)) {
    return null;
  }
  try {
    const out = execSync(`tmux capture-pane -p -J -S -${lines} -t "${sessionName}" 2>/dev/null`, {
      encoding: 'utf-8',
      timeout: 3000,
      maxBuffer: 5 * 1024 * 1024
    });
    return out;
  } catch (err) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Free-LLM-first execution for sessions with preferFreeLlm=true.
//
// Ported from the IMC dispatcher 규격
// (~/.gemini/antigravity-cli/scratch/imc-agent/src/imc/dispatcher.py):
//   - simple text query  -> llm_fallback.py, then gemini-cli, then opencode-ai
//   - tool / write       -> gemini-cli (--approval-mode yolo, isolated HOME,
//                           workdir-confined prompt, 240s, process-group kill)
//                           then opencode-ai (--pure --auto, edit/bash allowed,
//                           isolated HOME, 240s); only if both fail does the
//                           request fall back to agy (once, in /api/send)
//   - sensitive request  -> never sent to a free engine; agy handles it
//   - outside-workdir / traversal / sensitive work detected up front, or a
//     FALLBACK_REQUIRED answer from a CLI (free execution impossible, e.g.
//     binary/key missing or work outside the confined workdir), is treated
//     as a free failure -> agy fallback
// Simple queries keep the read-only engines (gemini plan / opencode deny,
// 45s/60s) and are never escalated to yolo. Tool/write (yolo) executions are
// capped at FREE_YOLO_MAX_CONCURRENT with a bounded wait queue; queue
// timeout is a free failure -> agy fallback. All subprocesses are async
// (spawn) so the HTTP server
// stays responsive. Raw stderr / key material is never returned, stored or
// logged: failures are reduced to a sanitized reason category.
// ---------------------------------------------------------------------------

// Sensitive work is never sent to a free (yolo) engine: secrets, payment,
// external sending/posting, security/permission changes. Ambiguous phrasing
// deliberately lands here (safe side = agy), even at the cost of a false
// positive on a question *about* e.g. payment.
const FREE_LLM_SENSITIVE_RE = /(?:\.env\b|free_keys\.env|rclone\.conf|\.ssh|token\.txt|client_secret|credentials|password|passwd|secret|api[_ ]?key|access[_ ]?token|refresh[_ ]?token|private[_ ]?key|비밀번호|패스워드|주민등록|계좌번호|카드번호|개인정보|결제|송금|이체|구매\s*(?:해|하라|하기)|주문\s*(?:해|하라|하기)|외부\s*(?:발송|전송|공개)|(?:메일|이메일|메시지|문자|카톡|카카오톡)[을를]?\s*(?:보내|전송|발송)|(?:게시|포스팅|공개)\s*(?:해|하라|하기)|티스토리\s*(?:발행|게시|포스팅)|보안\s*설정|방화벽|권한\s*(?:변경|부여|수정)|\bsudo\b|\bchmod\b|\bchown\b|git\s+push|배포\s*(?:해|하라|하기)|인증\s*(?:변경|설정\s*변경))/i;
// Write/execute work: file mutation, code patching, command/test execution,
// service restart. Checked before the read-only tool pattern so e.g.
// "파일 삭제해줘" / "npm test 실행해줘" classify as 'write', not 'tool'.
const FREE_LLM_WRITE_STRONG_RE = /(?:파일[을를이가]?\s*(?:수정|편집|삭제|저장|생성|만들|작성|업로드|이동|복사|덮어)|코드\s*(?:수정|작성|구현|패치)|명령(?:어)?\s*(?:실행|수행)|실행\s*(?:해|하라|하고|시켜)|테스트\s*(?:실행|돌려|해)|\bnpm\s+(?:test|run|install)\b|\bnode\s+\S|\bpython3?\s+\S|\b(?:touch|mkdir|rm|mv|cp|tee|sed|awk)\b|서비스[를을]?\s*(?:재기동|재시작|중지)|(?:재기동|재시작)해|systemctl\s+(?:restart|stop|start|enable|disable)|docker\s+(?:run|restart|stop|start|rm|build)|git\s+(?:add|commit|clone|pull|checkout|merge|rebase)|위키\s*(?:저장|갱신|동기화)|크롤링해)/i;
// Generic mutation verbs only count as write with a file/code/path context,
// so plain text work ("문장 수정해줘", "시 만들어줘") stays simple and is
// never escalated to yolo.
const FREE_LLM_WRITE_GENERIC_RE = /(?:수정|편집|삭제|생성|저장|패치|구현|고쳐|바꿔|덮어쓰|지워|만들|작성|추가)/;
const FREE_LLM_WRITE_CONTEXT_RE = /(?:파일|코드|스크립트|디렉터리|폴더|경로|서버|서비스|설정|\/home\/|~\/|\/tmp\/|\.(?:py|js|mjs|ts|sh|json|db|yaml|yml|txt|md)\b)/i;
const FREE_LLM_TOOL_REQUIRED_RE = /(?:\/home\/|~\/|\bsystemctl\b|\bdocker\b|\brclone\b|\bcurl\b|\bssh\b|\bgit\s+(?:diff|status|log)\b|\bmcp\b|\bgmail\b|파일[을를이가]?\s*(?:읽|확인|열어|보여)|서비스[를을]?\s*확인|카카오톡|단톡방|티스토리|브라우저|\.(?:py|js|mjs|ts|sh|json|db|yaml|yml)\b|\/tmp\/|셸|\bshell\b|\bbash\b|\b(?:uptime|nproc|hostname|whoami)\b|https?:\/\/|검색\s*(?:해|하라|해서)|조회|상태\s*확인|목록\s*(?:확인|조회)|로그\s*(?:확인|조회|읽)|현황\s*(?:조회|확인|요약)|\[첨부 파일\])/i;

export function classifyFreeLlmRequest(text) {
  const value = typeof text === 'string' ? text : '';
  if (FREE_LLM_SENSITIVE_RE.test(value)) return 'sensitive';
  if (FREE_LLM_WRITE_STRONG_RE.test(value)) return 'write';
  if (FREE_LLM_WRITE_GENERIC_RE.test(value) && FREE_LLM_WRITE_CONTEXT_RE.test(value)) return 'write';
  if (FREE_LLM_TOOL_REQUIRED_RE.test(value)) return 'tool';
  return 'simple';
}

export function isFreeYoloClassification(classification) {
  return classification === 'tool' || classification === 'write';
}

// Strip known secret values and common secret-shaped strings from anything
// that could be returned, stored in history, or shown in the UI banner.
export function redactFreeLlmSecrets(text, cfg = {}) {
  let value = String(text || '');
  for (const [key, raw] of Object.entries(cfg || {})) {
    const secret = String(raw || '').trim();
    if (secret.length >= 12 && /(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(key)) {
      value = value.split(secret).join('[redacted]');
    }
  }
  return value
    .replace(/\b(?:sk|AIza|ghp|gho|xox[baprs])[-_A-Za-z0-9]{12,}\b/g, '[redacted]')
    .replace(/((?:api[_ ]?key|access[_ ]?token|password|secret)\s*[:=]\s*)\S+/gi, '$1[redacted]');
}

// Resolve the confined workdir for a tool/write request. Explicit paths
// under the user's home pin the workdir to their common ancestor directory;
// paths outside home (incl. /tmp) or ../ traversal are flagged so the
// caller falls back to agy instead of running yolo there. With no explicit
// path the default free-CLI cwd is the workdir.
export function resolveFreeLlmWorkdir(requestText, defaultCwd, homeDir = FREE_LLM_HOME_DIR) {
  const text = String(requestText || '').replace(/https?:\/\/\S+/g, ' ');
  if (/(?:^|[\s"'`(])\.\.\//.test(text)) {
    return { cwd: defaultCwd, outside: true, reason: 'path_traversal', explicitPaths: [] };
  }
  const found = [];
  const pathRe = /(?<![\w.\-~])((?:~|\/)[A-Za-z0-9._~+\-]+(?:\/[A-Za-z0-9._~+\-]+)*\/?)/g;
  let match;
  while ((match = pathRe.exec(text)) !== null) {
    let candidate = match[1].replace(/[.,;:)\]]+$/, '');
    if (!candidate || candidate === '/' || candidate === '~') continue;
    if (/^\/(?:api|health|v1|v2)\//.test(candidate)) continue; // endpoint, not a file
    if (candidate.startsWith('~/')) candidate = path.join(homeDir, candidate.slice(2));
    else if (candidate === '~') candidate = homeDir;
    found.push(candidate);
  }
  if (found.length === 0) return { cwd: defaultCwd, outside: false, reason: null, explicitPaths: [] };
  const home = path.resolve(homeDir);
  const dirs = [];
  for (const candidate of found) {
    const resolved = path.resolve(candidate);
    if (resolved !== home && !resolved.startsWith(home + path.sep)) {
      return { cwd: defaultCwd, outside: true, reason: 'outside_workdir', explicitPaths: found };
    }
    // Existing file -> its directory; existing dir -> itself; not-yet-created
    // target -> nearest existing ancestor directory.
    let dir = resolved;
    try {
      if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) dir = path.dirname(resolved);
    } catch (e) { dir = path.dirname(resolved); }
    while (!fs.existsSync(dir) && dir !== home && dir.startsWith(home + path.sep)) {
      dir = path.dirname(dir);
    }
    dirs.push(dir);
  }
  let common = dirs[0];
  for (const dir of dirs.slice(1)) {
    while (common !== home && dir !== common && !dir.startsWith(common + path.sep)) {
      common = path.dirname(common);
    }
    if (dir === home) common = home;
  }
  return { cwd: common, outside: false, reason: null, explicitPaths: found };
}

// Bounded snapshot of the workdir (relative path -> size/mtime) used to
// report created/modified/deleted files after a yolo run. Skips VCS/deps
// and hidden dirs; caps file count so a huge workdir cannot stall the server.
export function snapshotFreeWorkdir(cwd, { maxFiles = 3000, maxDepth = 6 } = {}) {
  const entries = new Map();
  const skip = new Set(['.git', 'node_modules', '.next', '__pycache__', '.cache']);
  const stack = [{ dir: cwd, depth: 0 }];
  while (stack.length > 0 && entries.size < maxFiles) {
    const { dir, depth } = stack.pop();
    let names = [];
    try { names = fs.readdirSync(dir).sort(); } catch (e) { continue; }
    for (const name of names) {
      if (entries.size >= maxFiles) break;
      if (skip.has(name) || (depth === 0 && name.startsWith('.'))) continue;
      const full = path.join(dir, name);
      let stat;
      try { stat = fs.lstatSync(full); } catch (e) { continue; }
      const rel = path.relative(cwd, full);
      if (stat.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
      } else {
        entries.set(rel, { size: stat.size, mtimeMs: Math.round(stat.mtimeMs) });
      }
    }
  }
  return entries;
}

export function diffFreeWorkdirSnapshots(before, after, cap = 50) {
  const created = [];
  const modified = [];
  const deleted = [];
  for (const [rel, meta] of after.entries()) {
    if (!before.has(rel)) created.push(rel);
    else {
      const prev = before.get(rel);
      if (prev.size !== meta.size || prev.mtimeMs !== meta.mtimeMs) modified.push(rel);
    }
  }
  for (const rel of before.keys()) {
    if (!after.has(rel)) deleted.push(rel);
  }
  const sortCap = (list) => list.sort().slice(0, cap);
  return { created: sortCap(created), modified: sortCap(modified), deleted: sortCap(deleted) };
}

// Concurrency cap + bounded wait queue for yolo executions, so several
// sessions cannot launch auto-approved CLIs at once and stall the host.
// acquire() resolves to a release function, or null on queue timeout.
export class FreeYoloLimiter {
  constructor(maxConcurrent = FREE_YOLO_MAX_CONCURRENT, queueTimeoutMs = FREE_YOLO_QUEUE_TIMEOUT_MS) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.queueTimeoutMs = queueTimeoutMs;
    this.active = 0;
    this.queue = [];
  }
  acquire(timeoutMs = this.queueTimeoutMs) {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return Promise.resolve(() => this.release());
    }
    return new Promise((resolve) => {
      const waiter = { resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const idx = this.queue.indexOf(waiter);
        if (idx >= 0) this.queue.splice(idx, 1);
        resolve(null);
      }, Math.max(0, timeoutMs));
      this.queue.push(waiter);
    });
  }
  release() {
    const next = this.queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(() => this.release());
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

const defaultFreeYoloLimiter = new FreeYoloLimiter();

export function stripFreeLlmDirective(text) {
  return String(text || '').replace(/^\[시스템 지침:[^\]]*\]\s*/, '').trim();
}

// Quota (daily/free-tier exhaustion) vs rate-limit (too many requests)
// are recorded separately so history/dashboard can tell them apart.
// free-models-per-day is OpenRouter's daily free-model cap and wins over
// the "Rate limit exceeded:" prefix it usually arrives with.
const FREE_LLM_QUOTA_RE = /(?:third[- ]party quota (?:reached|exceeded|exhausted)|free[-_ ]models?[-_ ]per[-_ ]day|free model requests per day|daily\s+(?:quota|limit|usage)[^\n]{0,60}(?:exceed|exhaust|reach)|(?:quota|usage limit|daily limit)[^\n]{0,40}(?:exceeded|exhausted|reached)|exceeded[^\n]{0,40}(?:quota|daily limit|usage limit)|insufficient[ _-]?quota|quota[ _-]?(?:exceeded|exhausted)|RESOURCE_EXHAUSTED|Individual quota reached|exhausted your capacity|quota will reset|쿼터[^\n]{0,30}(?:소진|초과|도달)|(?:일일\s*)?사용량 한도[^\n]{0,20}(?:도달|초과)|일일 한도[^\n]{0,20}(?:도달|초과|소진))/i;
const FREE_LLM_RATE_LIMIT_RE = /(?:rate[ _-]?limit(?:ed|s)?[^\n]{0,40}(?:exceeded|reached)|rate_limited|RateLimitError|too many requests|\b429\b[^\n]{0,80}(?:quota|rate|limit|exceed|exhaust|too many)|(?:http|status|code)[:\s"']*429\b|"code"\s*:\s*429\b)/i;
const FREE_LLM_AUTH_RE = /(?:invalid api key|api key\s+(?:is\s+)?(?:invalid|missing|not valid)|unauthorized|authentication\s+(?:failed|error)|인증[^\n]{0,20}(?:실패|오류|만료)|자격 증명[^\n]{0,20}(?:실패|오류))/i;

function quotaOrRateReason(text, broad = false) {
  if (FREE_LLM_QUOTA_RE.test(text)) return 'quota_exceeded';
  if (FREE_LLM_RATE_LIMIT_RE.test(text)) return 'rate_limited';
  // Process output (not an answer) mentioning a rate limit / bare 429
  // status line is a failure notice even without "exceeded" wording.
  if (broad && /(?:\brate[ _-]?limit\b|(?:^|\n)\s*(?:error[:\s]*)?429\b)/i.test(text)) return 'rate_limited';
  return null;
}

// Returns a sanitized failure category, or null when the text looks like a
// real answer. Quota/auth phrasing only counts near the start or in a short
// reply, so a long answer *about* 429/quota is not misread as a failure.
export function freeLlmFailureReason(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return 'empty_response';
  if (value.includes(FREE_LLM_FALLBACK_SENTINEL)) return 'fallback_required';
  const probe = value.length <= 2000 ? value : value.slice(0, 300);
  return quotaOrRateReason(probe)
    || (FREE_LLM_AUTH_RE.test(probe) ? 'auth_error' : null);
}

// Scan raw process stdout/stderr (or a CLI error event) for a failure
// notice anywhere in the output: CLIs often print the quota notice to
// stdout after long JSON/event streams, where the answer-text head probe
// above would miss it. Only call this for failed/empty runs, never to
// judge a successful answer. Returns null when nothing specific is found
// (in particular, empty input is null here, not 'empty_response', so
// callers can fall through from stderr to stdout).
export function freeLlmProcessFailureReason(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return null;
  if (value.includes(FREE_LLM_FALLBACK_SENTINEL)) return 'fallback_required';
  return quotaOrRateReason(value, true)
    || (FREE_LLM_AUTH_RE.test(value) ? 'auth_error' : null);
}

export function isQuotaErrorText(text) {
  const value = String(text || '');
  return quotaOrRateReason(value, true) !== null
    || /(?:\b429\b|HTTP\s*429|Individual quota reached|QUOTA_EXHAUSTED|quota|rate[ _-]?limit|exhausted|RESOURCE_EXHAUSTED|usage limit|5-hour|한도[^\n]{0,20}(?:도달|초과)|쿼터[^\n]{0,30}(?:소진|초과|도달))/i.test(value);
}

export function isDailyQuotaText(text) {
  return /(?:free[-_ ]models?[-_ ]per[-_ ]day|per day|daily|일일|하루)/i.test(String(text || ''));
}

export function nextUtcMidnightMs(nowMs = Date.now()) {
  const d = new Date(nowMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// Short re-ask used when gemini-cli processed a long prompt but returned
// an empty final answer. The excerpt is head+tail bounded, and write/exec
// work must not be redone (the first run may already have applied it) —
// only a brief result summary is requested.
export function buildGeminiEmptyRetryPrompt(originalPrompt, retry = 1) {
  const value = String(originalPrompt || '');
  const excerpt = value.length <= 2000
    ? value
    : `${value.slice(0, 1000)}\n…(중간 생략)…\n${value.slice(-1000)}`;
  return '이전 응답이 비어 있었다. 아래 원 요청에 대해 한국어로 5줄 이내로 짧게 요약해 답하라. '
    + '파일 수정·생성·삭제나 명령 실행 같은 쓰기·실행 작업은 다시 수행하지 마라. '
    + '이미 수행됐을 수 있는 작업이면 현재 상태만 확인해 완료 여부와 결과만 짧게 보고하고, '
    + `확인할 수 없으면 그 사실만 밝혀라. (요약 재요청 ${retry}회차)\n\n[원 요청 발췌]\n${excerpt}`;
}

export function buildHandoffFromTurns(turns, options = {}) {
  const maxTurns = Number(options.maxTurns) > 0 ? Number(options.maxTurns) : FREE_LLM_HANDOFF_MAX_TURNS;
  const maxChars = Number(options.maxChars) > 0 ? Number(options.maxChars) : FREE_LLM_HANDOFF_MAX_CHARS;
  const entries = (Array.isArray(turns) ? turns : [])
    .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && !t.isCompactionCheckpoint)
    .map((t) => ({
      role: t.role,
      content: t.role === 'user' ? stripFreeLlmDirective(t.content) : String(t.content || '').trim()
    }))
    .filter((t) => t.content)
    .slice(-maxTurns);

  const format = (list) => list
    .map((t) => `${t.role === 'user' ? '사용자' : '어시스턴트'}: ${t.content}`)
    .join('\n\n');

  let selected = [...entries];
  let text = format(selected);
  while (text.length > maxChars && selected.length > 1) {
    selected = selected.slice(1);
    text = format(selected);
  }
  if (text.length > maxChars && selected.length === 1) {
    const label = `${selected[0].role === 'user' ? '사용자' : '어시스턴트'}: `;
    const marker = '…(앞부분 생략) ';
    const keep = Math.max(0, maxChars - label.length - marker.length);
    text = label + marker + selected[0].content.slice(-keep);
  }
  return { text, turns: selected.length, chars: text.length };
}

export function buildFreeLlmPrompt(handoffText, userText) {
  return handoffText
    ? `[Handoff Context]\n${handoffText}\n\n[User Request]\n${userText}`
    : `[Handoff Context]\n\n[User Request]\n${userText}`;
}

function loadFreeKeysEnv(envPath = FREE_LLM_KEYS_ENV_PATH) {
  const values = {};
  try {
    if (fs.existsSync(envPath)) {
      for (const rawLine of fs.readFileSync(envPath, 'utf-8').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || !line.includes('=')) continue;
        const idx = line.indexOf('=');
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (key) values[key] = val;
      }
    }
  } catch (e) {}
  for (const key of ['USE_FREE_LLM', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'GROQ_API_KEY', 'GROQ_MODEL', 'OPENROUTER_API_KEY', 'OPENROUTER_MODEL', 'OPENCODE_OPENROUTER_MODEL', 'NVIDIA_NIM_API_KEY', 'NVIDIA_NIM_MODEL']) {
    if (process.env[key]) values[key] = process.env[key];
  }
  return values;
}

function isFreeLlmEnabled(cfg) {
  return ['1', 'true', 'yes', 'on'].includes(String(cfg?.USE_FREE_LLM || 'false').trim().toLowerCase());
}

// Async subprocess runner: resolves (never rejects for spawn/timeout/exit
// failures) with capped stdout/stderr so a runaway CLI cannot OOM the server.
export function runFreeSubprocess({ bin, args = [], cwd, env, input = null, timeoutMs = 60000, maxStdoutBytes = 4 * 1024 * 1024, maxStderrBytes = 256 * 1024 }) {
  return new Promise((resolve) => {
    let child;
    try {
      // detached: own process group, so a timeout can kill the whole tree
      // (CLI + any shell/test children it spawned), leaving nothing behind.
      child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, spawnError: true });
      return;
    }
    // agy v1.5.32: 청크마다 문자열로 복사하지 않고 버퍼로 모아 종료 시 1회 디코딩
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let outputTooLarge = false;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf-8');
      const stderr = Buffer.concat(stderrChunks).toString('utf-8');
      stdoutChunks.length = 0;
      stderrChunks.length = 0;
      resolve({ ...result, stdout, stderr });
    };
    const killTree = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) {
        try { child.kill('SIGKILL'); } catch (e2) {}
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        outputTooLarge = true;
        killTree();
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (stderrBytes < maxStderrBytes) {
        const keep = chunk.subarray(0, maxStderrBytes - stderrBytes);
        stderrChunks.push(keep);
        stderrBytes += keep.length;
      }
    });
    child.on('error', () => finish({ code: null, timedOut, spawnError: true, outputTooLarge }));
    child.on('close', (code) => finish({ code, timedOut, spawnError: false, outputTooLarge }));
    try {
      if (input !== null && input !== undefined) child.stdin.write(String(input));
      child.stdin.end();
    } catch (e) {}
  });
}

function freeEngineFailure(reason, extra = {}) {
  return Object.assign(new Error(reason), { reason, ...extra });
}

// A quota/rate-limit notice may be on stdout while stderr is empty (or
// vice versa). Empty stderr must not short-circuit to 'empty_response'
// before stdout is checked — that misrecorded daily-limit notices.
export function reasonFromProcessResult(result = {}) {
  if (result.timedOut) return 'timeout';
  if (result.spawnError) return 'engine_unavailable';
  if (result.outputTooLarge) return 'output_too_large';
  const specific = freeLlmProcessFailureReason(result.stderr)
    || freeLlmProcessFailureReason(result.stdout);
  if (specific) return specific;
  const hasOutput = Boolean(String(result.stdout || '').trim() || String(result.stderr || '').trim());
  if (!hasOutput) return result.code === 0 ? 'empty_response' : 'exit_nonzero';
  return 'exit_nonzero';
}

// Persistent per-engine quota cooldown (data/free_llm_quota_cooldown.json),
// mirrored in memory so a failed file write still skips within this
// process. Entries expire on their own; an expired entry is cleared and
// the engine is tried again.
const freeLlmQuotaCooldownMemory = new Map();

function readQuotaCooldownFile(cooldownPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cooldownPath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) { return {}; }
}

function writeQuotaCooldownFile(cooldownPath, entries) {
  try {
    fs.mkdirSync(path.dirname(cooldownPath), { recursive: true });
    const tmp = `${cooldownPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entries));
    fs.renameSync(tmp, cooldownPath);
  } catch (e) { /* memory mirror still applies */ }
}

export function getQuotaCooldownUntil(cooldownPath, engine, nowMs = Date.now()) {
  if (!cooldownPath) return 0;
  const key = `${cooldownPath}:${engine}`;
  const fileUntil = Number(readQuotaCooldownFile(cooldownPath)?.[engine]?.until || 0);
  const until = Math.max(fileUntil, Number(freeLlmQuotaCooldownMemory.get(key) || 0));
  if (until > nowMs) return until;
  if (until > 0) clearQuotaCooldown(cooldownPath, engine);
  return 0;
}

export function recordQuotaCooldown(cooldownPath, engine, untilMs, reason, nowMs = Date.now()) {
  if (!cooldownPath || !(untilMs > nowMs)) return 0;
  freeLlmQuotaCooldownMemory.set(`${cooldownPath}:${engine}`, untilMs);
  const entries = readQuotaCooldownFile(cooldownPath);
  entries[engine] = { until: untilMs, reason: reason || null, setAt: nowMs };
  writeQuotaCooldownFile(cooldownPath, entries);
  return untilMs;
}

export function clearQuotaCooldown(cooldownPath, engine) {
  if (!cooldownPath) return;
  freeLlmQuotaCooldownMemory.delete(`${cooldownPath}:${engine}`);
  const entries = readQuotaCooldownFile(cooldownPath);
  if (entries[engine]) {
    delete entries[engine];
    writeQuotaCooldownFile(cooldownPath, entries);
  }
}

const LLM_FALLBACK_PROVIDER_MODELS = {
  gemini: ['GEMINI_MODEL', 'gemini-3.5-flash-lite'],
  groq: ['GROQ_MODEL', 'qwen/qwen3.8-27b'],
  openrouter: ['OPENROUTER_MODEL', 'nvidia/nemotron-3.5-lightning:free'],
  nvidia_nim: ['NVIDIA_NIM_MODEL', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning']
};

export async function runFreeLlm(prompt, classification = 'simple', deps = {}) {
  const startedAt = Date.now();
  const attempts = [];
  if (classification === 'sensitive') {
    return { ok: false, reason: 'sensitive_skip', durationMs: 0, attempts };
  }
  const cfg = deps.config || loadFreeKeysEnv(deps.envPath || FREE_LLM_KEYS_ENV_PATH);
  if (!isFreeLlmEnabled(cfg)) {
    return { ok: false, reason: 'free_llm_disabled', durationMs: Date.now() - startedAt, attempts };
  }
  const execImpl = deps.execImpl || runFreeSubprocess;
  const usingRealExec = !deps.execImpl;
  const yolo = isFreeYoloClassification(classification);
  const defaultCwd = fs.existsSync(FREE_CLI_DEFAULT_CWD) ? FREE_CLI_DEFAULT_CWD : __dirname;
  const workdirInfo = deps.cwd
    ? { cwd: deps.cwd, outside: false, reason: null, explicitPaths: [] }
    : resolveFreeLlmWorkdir(deps.requestText || prompt, defaultCwd, deps.homeDir || FREE_LLM_HOME_DIR);
  const cwd = workdirInfo.cwd;
  const emptyChanges = { created: [], modified: [], deleted: [] };
  if (yolo && workdirInfo.outside) {
    // Guardrail: never run auto-approved tools on paths outside the
    // confined workdir (or via ../ traversal) — agy fallback instead.
    return {
      ok: false, reason: workdirInfo.reason || 'outside_workdir',
      durationMs: Date.now() - startedAt, attempts,
      approvalMode: null, workdir: cwd, toolCallCount: null, changedFiles: emptyChanges
    };
  }
  const timeouts = {
    llmFallbackMs: 135000,
    geminiMs: yolo ? FREE_YOLO_GEMINI_TIMEOUT_MS : 45000,
    opencodeMs: yolo ? FREE_YOLO_OPENCODE_TIMEOUT_MS : 60000,
    ...(deps.timeouts || {})
  };
  const baseEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    LANG: process.env.LANG || 'C.UTF-8',
    LC_ALL: process.env.LC_ALL || process.env.LANG || 'C.UTF-8'
  };
  const readonlyPrompt = '다음 요청을 읽기 전용(plan) 모드에서 한국어로 간결하고 정확하게 처리하라. '
    + '파일 수정·생성·삭제, 코드 구현·패치, 위키 저장, 서비스 재시작, 외부 발송 등 쓰기·실행 작업이거나 '
    + `전용 agy 도메인 세션 위임이 필요한 작업이면 절대 처리했다고 답하지 말고 정확히 "${FREE_LLM_FALLBACK_SENTINEL}" 한 단어만 출력하라.\n\n`
    + prompt;
  // Tool/write requests run auto-approved (yolo), so the prompt hard-confines
  // them to the workdir and keeps the sentinel for anything that must not
  // run free: outside-workdir paths, secrets, payment, external sending,
  // security/permission changes, or a missing binary/key environment.
  const yoloPrompt = '다음 요청을 한국어로 간결하고 정확하게 실제로 수행하라. 파일 읽기·쓰기·편집과 명령 실행이 허용된다.\n'
    + `[작업 디렉터리 한정] 작업 디렉터리는 ${cwd} 이다. 이 디렉터리 안에서만 파일을 만들거나 수정·삭제하고 명령을 실행하라. `
    + '작업 디렉터리 밖의 경로를 조작·삭제해야 하거나, 비밀번호·토큰·결제·외부 발송·민감 설정 변경이 필요하거나, '
    + `실행 환경(바이너리·키)이 없어 수행할 수 없으면 절대 처리했다고 답하지 말고 정확히 "${FREE_LLM_FALLBACK_SENTINEL}" 한 단어만 출력하라. `
    + '비밀값은 출력·기록하지 마라. 수행 후 무엇을 만들거나 수정·삭제했는지, 실행한 명령과 검증 결과를 짧게 보고하라.\n\n'
    + prompt;
  const enginePrompt = yolo ? yoloPrompt : readonlyPrompt;
  const nowMs = () => (typeof deps.nowMs === 'function' ? deps.nowMs()
    : (typeof deps.nowMs === 'number' ? deps.nowMs : Date.now()));
  // Persisted cooldown only on the real exec path (or an explicit deps
  // path) so injected-exec unit tests stay hermetic and never read or
  // write the production cooldown file.
  const quotaCooldownPath = deps.disableQuotaCooldown === true ? null
    : (deps.quotaCooldownPath || deps.opencodeCooldownPath
      || (usingRealExec ? FREE_LLM_QUOTA_COOLDOWN_PATH : null));
  const opencodeCooldownUntil = () => getQuotaCooldownUntil(quotaCooldownPath, 'opencode-ai', nowMs());
  const recordOpencodeCooldown = (reason, rawText) => {
    if (!quotaCooldownPath) return 0;
    const now = nowMs();
    let until = 0;
    if (isDailyQuotaText(rawText) && (reason === 'quota_exceeded' || reason === 'rate_limited')) {
      // Daily free-model cap (e.g. free-models-per-day): skip until the
      // next UTC midnight instead of burning a long timeout every call.
      until = nextUtcMidnightMs(now);
    } else if (reason === 'quota_exceeded') {
      until = now + (typeof deps.opencodeQuotaCooldownMs === 'number'
        ? deps.opencodeQuotaCooldownMs : OPENCODE_QUOTA_COOLDOWN_MS);
    }
    // A plain (per-minute) rate_limited gets no cooldown: retry next call.
    return until ? recordQuotaCooldown(quotaCooldownPath, 'opencode-ai', until, reason, now) : 0;
  };

  async function tryEngine(engine, model, run, approvalMode = null) {
    const attemptStarted = Date.now();
    try {
      const result = await run();
      result.text = redactFreeLlmSecrets(result.text, cfg);
      const reason = freeLlmFailureReason(result.text);
      if (reason) throw freeEngineFailure(reason);
      attempts.push({
        engine, model: result.model || model || null, ok: true, reason: null,
        durationMs: Date.now() - attemptStarted,
        approvalMode: result.approvalMode || approvalMode,
        workdir: yolo ? cwd : null,
        toolCallCount: typeof result.toolCallCount === 'number' ? result.toolCallCount : null,
        ...(typeof result.emptyRetryCount === 'number' ? { emptyRetryCount: result.emptyRetryCount } : {})
      });
      return result;
    } catch (err) {
      const reason = err?.reason || 'engine_error';
      attempts.push({
        engine, model: model || null, ok: false, reason,
        durationMs: Date.now() - attemptStarted,
        approvalMode, workdir: yolo ? cwd : null, toolCallCount: null,
        ...(typeof err?.emptyRetryCount === 'number' ? { emptyRetryCount: err.emptyRetryCount } : {}),
        ...(typeof err?.cooldownUntil === 'number' ? { cooldownUntil: err.cooldownUntil } : {})
      });
      return null;
    }
  }

  const engines = [];

  if (!yolo) {
    engines.push(() => tryEngine('llm_fallback.py', null, async () => {
      const script = deps.llmFallbackPy || FREE_LLM_FALLBACK_PY;
      if (usingRealExec && !fs.existsSync(script)) throw freeEngineFailure('engine_unavailable');
      const result = await execImpl({
        bin: deps.pythonBin || '/usr/bin/python3',
        args: [script, '--stdin', '--json', '--timeout', '30', '--system',
          '너는 N100 세션 어시스턴트다. [Handoff Context]는 이전 대화 맥락이고, [User Request]에 한국어로 명확하고 간결하게 답변하라.'],
        cwd,
        env: { ...baseEnv, HOME: FREE_LLM_HOME_DIR, USE_FREE_LLM: cfg.USE_FREE_LLM },
        input: prompt,
        timeoutMs: timeouts.llmFallbackMs
      });
      let data = null;
      try { data = JSON.parse(String(result.stdout || '').trim()); } catch (e) {}
      if (!data || data.ok !== true || !String(data.text || '').trim()) {
        const errText = Array.isArray(data?.errors) ? data.errors.join(' ') : '';
        const specific = freeLlmProcessFailureReason(errText)
          || freeLlmProcessFailureReason(result.stdout)
          || freeLlmProcessFailureReason(result.stderr);
        throw freeEngineFailure(
          (result.timedOut || result.spawnError || result.outputTooLarge)
            ? reasonFromProcessResult(result)
            : (specific || (data ? 'empty_response' : reasonFromProcessResult(result)))
        );
      }
      const provider = data.provider || null;
      const modelSpec = LLM_FALLBACK_PROVIDER_MODELS[provider];
      const model = modelSpec ? (cfg[modelSpec[0]] || modelSpec[1]) : null;
      return { text: String(data.text).trim(), engine: 'llm_fallback.py', provider, model };
    }));
  }

  engines.push(() => tryEngine('gemini-cli', (cfg.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(), async () => {
    const bin = deps.geminiBin || GEMINI_CLI_BIN;
    if (usingRealExec && !fs.existsSync(bin)) throw freeEngineFailure('engine_unavailable');
    const apiKey = (cfg.GEMINI_API_KEY || cfg.GOOGLE_API_KEY || '').trim();
    if (!apiKey) throw freeEngineFailure('auth_missing');
    const model = (cfg.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
    const isolatedHome = deps.geminiHome || GEMINI_CLI_ISOLATED_HOME;
    fs.mkdirSync(isolatedHome, { recursive: true });
    const approvalMode = yolo ? 'yolo' : 'plan';

    async function runGeminiOnce(promptText, timeoutMs) {
      const result = await execImpl({
        bin,
        args: ['-p', promptText, '-m', model, '--approval-mode', approvalMode, '--skip-trust', '--output-format', 'json'],
        cwd,
        env: { ...baseEnv, HOME: isolatedHome, GEMINI_API_KEY: apiKey },
        input: null,
        timeoutMs
      });
      if (result.code !== 0 || !String(result.stdout || '').trim()) {
        throw freeEngineFailure(reasonFromProcessResult(result));
      }
      let data = null;
      try { data = JSON.parse(String(result.stdout).trim()); } catch (e) {}
      if (!data) {
        // Non-JSON stdout is often the quota/rate-limit notice itself.
        throw freeEngineFailure(freeLlmProcessFailureReason(result.stdout)
          || freeLlmProcessFailureReason(result.stderr) || 'parse_failed');
      }
      const text = String(data.response || '').trim();
      if (!text) {
        // Empty final answer: a quota notice may still be inside the
        // JSON (error/stats fields) or on stderr — record that instead.
        throw freeEngineFailure(freeLlmProcessFailureReason(result.stdout)
          || freeLlmProcessFailureReason(result.stderr) || 'empty_response');
      }
      const toolCallCount = [data.stats?.tools?.totalCalls, data.stats?.toolCalls, data.toolCallCount]
        .find((v) => typeof v === 'number') ?? null;
      return { text, toolCallCount };
    }

    // Long prompts sometimes end with an empty final answer. Re-ask
    // briefly (summary only, no redo of write/exec work) at most
    // GEMINI_EMPTY_MAX_RETRIES times; any other failure (quota, auth,
    // timeout, ...) is not retried, so this cannot loop.
    const maxEmptyRetries = Math.max(0, Math.min(GEMINI_EMPTY_MAX_RETRIES,
      typeof deps.geminiEmptyRetries === 'number' ? deps.geminiEmptyRetries : GEMINI_EMPTY_MAX_RETRIES));
    const retryTimeoutMs = Math.min(timeouts.geminiMs,
      typeof deps.geminiRetryTimeoutMs === 'number' ? deps.geminiRetryTimeoutMs : GEMINI_EMPTY_RETRY_TIMEOUT_MS);
    for (let attemptIndex = 0; ; attemptIndex++) {
      try {
        const { text, toolCallCount } = attemptIndex === 0
          ? await runGeminiOnce(enginePrompt, timeouts.geminiMs)
          : await runGeminiOnce(buildGeminiEmptyRetryPrompt(enginePrompt, attemptIndex), retryTimeoutMs);
        return {
          text, engine: 'gemini-cli', provider: 'gemini-cli', model,
          approvalMode, toolCallCount, emptyRetryCount: attemptIndex
        };
      } catch (err) {
        if (err?.reason !== 'empty_response' || attemptIndex >= maxEmptyRetries) {
          if (err && typeof err === 'object') err.emptyRetryCount = attemptIndex;
          throw err;
        }
      }
    }
  }, yolo ? 'yolo' : 'plan'));

  engines.push(() => tryEngine('opencode-ai', (cfg.OPENCODE_OPENROUTER_MODEL || OPENCODE_CLI_DEFAULT_MODEL).trim(), async () => {
    const cooldownUntil = opencodeCooldownUntil();
    if (cooldownUntil > nowMs()) {
      throw freeEngineFailure('quota_cooldown', { cooldownUntil });
    }
    const bin = deps.opencodeBin || OPENCODE_CLI_BIN;
    if (usingRealExec && !fs.existsSync(bin)) throw freeEngineFailure('engine_unavailable');
    const apiKey = (cfg.OPENROUTER_API_KEY || '').trim();
    if (!apiKey) throw freeEngineFailure('auth_missing');
    const model = (cfg.OPENCODE_OPENROUTER_MODEL || OPENCODE_CLI_DEFAULT_MODEL).trim() || OPENCODE_CLI_DEFAULT_MODEL;
    const isolatedHome = deps.opencodeHome || OPENCODE_CLI_ISOLATED_HOME;
    fs.mkdirSync(isolatedHome, { recursive: true });
    const approvalMode = yolo ? 'auto' : 'deny';
    try {
      const result = await execImpl({
        bin,
        args: ['run', '--pure', ...(yolo ? ['--auto'] : []), '--format', 'json', '-m', model, '--dir', cwd, enginePrompt],
        cwd,
        env: {
          ...baseEnv,
          HOME: isolatedHome,
          OPENROUTER_API_KEY: apiKey,
          OPENCODE_CONFIG_CONTENT: yolo
            ? '{"permission":{"edit":"allow","bash":"allow"}}'
            : '{"permission":{"edit":"deny","bash":"deny"}}'
        },
        input: null,
        timeoutMs: timeouts.opencodeMs
      });
      const rawText = `${result.stdout || ''}\n${result.stderr || ''}`;
      if (result.code !== 0 || !String(result.stdout || '').trim()) {
        throw freeEngineFailure(reasonFromProcessResult(result), { rawText });
      }
      const chunks = [];
      let toolCallCount = 0;
      for (const line of String(result.stdout).split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let event = null;
        try { event = JSON.parse(trimmed); } catch (e) { continue; }
        if (event?.type === 'error') {
          throw freeEngineFailure(
            freeLlmProcessFailureReason(JSON.stringify(event)) || 'exit_nonzero',
            { rawText: JSON.stringify(event) }
          );
        }
        if (event?.type === 'text') {
          const partText = event.part?.text || '';
          if (String(partText).trim()) chunks.push(String(partText).trim());
        }
        if (event?.type === 'tool_use' || event?.part?.type === 'tool') toolCallCount++;
      }
      const text = chunks.join('\n').trim();
      if (!text) {
        // Empty answer: the daily-limit notice may be a non-JSON stdout
        // line or inside an event the text extractor skipped.
        throw freeEngineFailure(freeLlmProcessFailureReason(rawText) || 'empty_response', { rawText });
      }
      const textReason = freeLlmFailureReason(text);
      if (textReason) throw freeEngineFailure(textReason, { rawText: text });
      clearQuotaCooldown(quotaCooldownPath, 'opencode-ai');
      return {
        text, engine: 'opencode-ai', provider: 'opencode-ai', model,
        approvalMode, toolCallCount
      };
    } catch (err) {
      // Daily-limit (or generic quota) failure: persist a cooldown so
      // later calls skip opencode-ai until it expires instead of
      // re-hitting the exhausted free quota every time.
      recordOpencodeCooldown(err?.reason, err?.rawText || '');
      throw err;
    }
  }, yolo ? 'auto' : 'deny'));

  let releaseYoloSlot = null;
  if (yolo) {
    const limiter = deps.yoloLimiter || defaultFreeYoloLimiter;
    releaseYoloSlot = await limiter.acquire(
      typeof deps.yoloQueueTimeoutMs === 'number' ? deps.yoloQueueTimeoutMs : undefined
    );
    if (!releaseYoloSlot) {
      return {
        ok: false, reason: 'yolo_queue_timeout', durationMs: Date.now() - startedAt, attempts,
        approvalMode: null, workdir: cwd, toolCallCount: null, changedFiles: emptyChanges
      };
    }
  }
  const beforeSnapshot = yolo ? snapshotFreeWorkdir(cwd) : null;
  const changedFilesNow = () => (yolo
    ? diffFreeWorkdirSnapshots(beforeSnapshot, snapshotFreeWorkdir(cwd))
    : emptyChanges);
  try {
    for (const runEngine of engines) {
      const result = await runEngine();
      if (result) {
        return {
          ok: true, ...result, durationMs: Date.now() - startedAt, attempts,
          approvalMode: result.approvalMode || null,
          workdir: yolo ? cwd : null,
          toolCallCount: typeof result.toolCallCount === 'number' ? result.toolCallCount : null,
          changedFiles: changedFilesNow()
        };
      }
    }
    const lastReason = attempts.length > 0 ? attempts[attempts.length - 1].reason : 'free_llm_failed';
    return {
      ok: false, reason: lastReason || 'free_llm_failed',
      durationMs: Date.now() - startedAt, attempts,
      approvalMode: attempts.length > 0 ? attempts[attempts.length - 1].approvalMode : null,
      workdir: yolo ? cwd : null, toolCallCount: null, changedFiles: changedFilesNow()
    };
  } finally {
    if (releaseYoloSlot) releaseYoloSlot();
  }
}

// --- session-manager-owned free-LLM history (never writes the agy DB) -------

export function readFreeLlmHistory(historyPath = FREE_LLM_HISTORY_PATH) {
  try {
    if (!fs.existsSync(historyPath)) return [];
    const seen = new Set();
    const entries = [];
    for (const line of fs.readFileSync(historyPath, 'utf-8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (!entry || typeof entry !== 'object') continue;
        if (entry.id) {
          if (seen.has(entry.id)) continue;
          seen.add(entry.id);
        }
        entries.push(entry);
      } catch (e) {}
    }
    return entries;
  } catch (e) {
    return [];
  }
}

export function appendFreeLlmHistory(entry, historyPath = FREE_LLM_HISTORY_PATH) {
  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.appendFileSync(historyPath, JSON.stringify(entry) + '\n', { encoding: 'utf-8', mode: 0o600 });
  try { fs.chmodSync(historyPath, 0o600); } catch (e) {}
  // Keep the store bounded: retain the most recent 500 entries.
  try {
    const lines = fs.readFileSync(historyPath, 'utf-8').split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 1000) {
      const tmpPath = `${historyPath}.tmp.${process.pid}`;
      fs.writeFileSync(tmpPath, lines.slice(-500).join('\n') + '\n', { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmpPath, historyPath);
      try { fs.chmodSync(historyPath, 0o600); } catch (e) {}
    }
  } catch (e) {}
  return entry;
}

function freeEntryMatches(entry, key, cid, session) {
  if (!entry) return false;
  if (key && entry.key === key) return true;
  if (cid && entry.cid === cid) return true;
  if (session && !entry.cid && entry.session === session) return true;
  return false;
}

export function freeHistoryEntriesFor(entries, key, cid, session) {
  return (Array.isArray(entries) ? entries : [])
    .filter((e) => freeEntryMatches(e, key, cid, session))
    .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
}

export function freeHistoryToTurns(entries) {
  const turns = [];
  for (const entry of (Array.isArray(entries) ? entries : [])) {
    if (!entry || entry.status !== 'success' || !String(entry.responseText || '').trim()) continue;
    const ts = Number(entry.timestamp) || Date.now();
    const iso = new Date(ts).toISOString();
    const meta = {
      engine: entry.engine || null,
      model: entry.model || null,
      provider: entry.provider || null,
      durationMs: typeof entry.durationMs === 'number' ? entry.durationMs : null,
      handoffTurns: entry.handoff?.turns ?? null,
      handoffChars: entry.handoff?.chars ?? null,
      fallback: !!entry.fallback,
      reverseFallback: !!entry.reverseFallback,
      classification: entry.classification || null,
      approvalMode: entry.approvalMode || null,
      workdir: entry.workdir || null,
      toolCallCount: typeof entry.toolCallCount === 'number' ? entry.toolCallCount : null,
      changedFiles: entry.changedFiles || null,
      attempts: Array.isArray(entry.attempts) ? entry.attempts : []
    };
    turns.push({
      index: ts,
      role: 'user',
      content: String(entry.requestText || ''),
      attachments: [],
      timestamp: iso,
      isFreeLlmRequest: true,
      freeLlmMeta: meta
    });
    turns.push({
      index: ts + 1,
      role: 'assistant',
      content: String(entry.responseText).trim(),
      toolCalls: [],
      thinking: null,
      timestamp: iso,
      usedFreeLlm: true,
      reverseFallback: !!entry.reverseFallback,
      freeLlmProvider: entry.provider || entry.engine || null,
      freeLlmMeta: meta
    });
  }
  return turns;
}

// Insert free turns into the agy transcript by timestamp without reordering
// existing agy turns. With no free turns the original array is returned as-is.
export function mergeFreeTurnsIntoTranscript(baseTurns, freeTurns) {
  const base = Array.isArray(baseTurns) ? baseTurns : [];
  if (!Array.isArray(freeTurns) || freeTurns.length === 0) return base;
  const merged = [...base];
  for (const turn of freeTurns) {
    const turnTs = Date.parse(turn.timestamp || '');
    let insertAt = merged.length;
    if (Number.isFinite(turnTs)) {
      for (let i = 0; i < merged.length; i++) {
        const existingTs = Date.parse(merged[i]?.timestamp || '');
        if (Number.isFinite(existingTs) && existingTs > turnTs) {
          insertAt = i;
          break;
        }
      }
    }
    merged.splice(insertAt, 0, turn);
  }
  return merged;
}

export function collectFreeLlmHandoff({ cid = null, session = null, key = null, historyPath = FREE_LLM_HISTORY_PATH, transcriptPath = undefined } = {}) {
  let transcriptTurns = [];
  let error = null;
  let source = 'none';
  try {
    const tPath = transcriptPath !== undefined ? transcriptPath : resolveTranscriptPath(cid, session);
    if (tPath && fs.existsSync(tPath)) {
      const parsed = parseTranscriptFile(tPath, 60);
      transcriptTurns = Array.isArray(parsed?.turns) ? parsed.turns : [];
      if (transcriptTurns.length > 0) source = 'transcript';
      else error = 'transcript_empty';
    } else {
      error = 'transcript_not_found';
    }
  } catch (e) {
    error = 'transcript_parse_failed';
  }

  let freeTurns = [];
  try {
    const entries = freeHistoryEntriesFor(readFreeLlmHistory(historyPath), key, cid, session);
    freeTurns = freeHistoryToTurns(entries);
  } catch (e) {
    if (!error) error = 'free_history_read_failed';
  }
  if (freeTurns.length > 0) {
    source = source === 'transcript' ? 'transcript+free_history' : 'free_history';
    if (error === 'transcript_not_found' || error === 'transcript_empty') error = null;
  }

  const merged = mergeFreeTurnsIntoTranscript(transcriptTurns, freeTurns);
  const handoff = buildHandoffFromTurns(merged);
  if (handoff.turns === 0 && !error) error = 'handoff_empty';
  return { ...handoff, source, error };
}

function readGlobalModelOverride() {
  try {
    if (fs.existsSync(GLOBAL_MODEL_OVERRIDE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(GLOBAL_MODEL_OVERRIDE_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object' && parsed.model) {
        return parsed;
      }
    }
  } catch (e) {}
  return null;
}

function readSessionFreeLlmPrefs(prefsPath = SESSION_FREE_LLM_PREFS_PATH) {
  try {
    if (fs.existsSync(prefsPath)) {
      const parsed = JSON.parse(fs.readFileSync(prefsPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {}
  return {};
}

function writeSessionFreeLlmPrefs(prefs, prefsPath = SESSION_FREE_LLM_PREFS_PATH) {
  fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
  const tmpPath = `${prefsPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(prefs, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, prefsPath);
}

function resolveSessionPrefKey(cid, session) {
  const cleanCid = typeof cid === 'string' ? cid.trim() : '';
  const cleanSession = typeof session === 'string' ? session.trim() : '';
  if (cleanCid && cleanCid.length > 10) return cleanCid;
  const rawId = cleanCid || (cleanSession && (cleanSession.startsWith('rc_') || cleanSession.startsWith('agy_'))
    ? cleanSession.replace(/^(rc_|agy_)/, '')
    : '');
  if (rawId) {
    const fullCid = rawId.length > 10 ? rawId : findFullCidByPrefix(rawId);
    if (fullCid) return fullCid;
  }
  return cleanSession || cleanCid || null;
}

function isSessionFreeLlmPreferred(cid, session, prefs = null, prefsPath = SESSION_FREE_LLM_PREFS_PATH) {
  const key = resolveSessionPrefKey(cid, session);
  if (!key) return false;
  const map = prefs || readSessionFreeLlmPrefs(prefsPath);
  return map[key] === true;
}

// Slash commands (/help, /model ...) bypass the free path untouched, but a
// request that merely starts with an absolute file path is not a command.
export function isSlashCommandText(text) {
  const value = String(text || '');
  if (/^\/(?:home|tmp|etc|var|usr|opt|root)\//.test(value)) return false;
  return /^\/[A-Za-z][A-Za-z0-9_-]*(?:\s|$)/.test(value);
}

export function applyFreeLlmDirective(text, preferFreeLlm) {
  if (!preferFreeLlm || !text) return text;
  if (isSlashCommandText(text)) return text;
  if (text.includes(FREE_LLM_SYSTEM_DIRECTIVE) || text.includes('llm_fallback.py')) return text;
  return `${FREE_LLM_SYSTEM_DIRECTIVE}\n\n${text}`;
}

function getSessionActiveModel(cid) {
  if (!cid || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(cid)) return null;
  const override = readGlobalModelOverride();
  const dbPath = path.join(os.homedir(), '.gemini/antigravity-cli/conversations', `${cid}.db`);
  if (!fs.existsSync(dbPath)) return override?.model || null;
  try {
    if (override && override.updatedAt) {
      const st = fs.statSync(dbPath);
      if (st.mtimeMs <= Number(override.updatedAt)) {
        return override.model;
      }
    }
  } catch (e) {}
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare('SELECT * FROM gen_metadata ORDER BY rowid DESC LIMIT 20').all();
      for (const row of rows) {
        for (const val of Object.values(row)) {
          if (val === null || val === undefined) continue;
          const str = (val instanceof Uint8Array || Buffer.isBuffer(val))
            ? Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString('latin1')
            : String(val);
          const matches = str.match(/MODEL_PLACEHOLDER_M\d+|MODEL_OPENAI_[A-Z0-9_]+/g);
          if (matches && matches.length > 0) {
            return matches[matches.length - 1];
          }
        }
      }
    } finally {
      db.close();
    }
  } catch (e) {}
  return override?.model || null;
}

function mergeTrajectoryErrors(parsed, errors, limit = 100, before = null) {
  if (!Array.isArray(errors) || errors.length === 0) return parsed;
  const baseTurns = Array.isArray(parsed?.turns) ? [...parsed.turns] : [];
  const existingIdx = new Set(baseTurns.map(t => t.index));
  const minLoadedIdx = baseTurns.length > 0 ? baseTurns[0].index : null;

  let added = 0;
  for (const errTurn of errors) {
    if (!errTurn || typeof errTurn.index !== 'number') continue;
    if (existingIdx.has(errTurn.index)) continue;
    if (before !== null && !Number.isNaN(before) && errTurn.index >= before) continue;
    if (parsed?.hasEarlier && minLoadedIdx !== null && errTurn.index < minLoadedIdx) continue;
    baseTurns.push(errTurn);
    existingIdx.add(errTurn.index);
    added++;
  }

  if (added === 0) return parsed;
  baseTurns.sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));

  const trimmed = (limit && baseTurns.length > limit) ? baseTurns.slice(baseTurns.length - limit) : baseTurns;
  return {
    ...parsed,
    turns: trimmed,
    totalCount: (parsed?.totalCount || 0) + added,
    earliestIndex: trimmed[0]?.index ?? parsed?.earliestIndex ?? null,
    latestIndex: trimmed[trimmed.length - 1]?.index ?? parsed?.latestIndex ?? null
  };
}

function sendJson(res, statusCode, data) {
  const json = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(json);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function formatCronSchedule(cronExpr) {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return cronExpr;
  const [min, hour, dom, mon, dow] = parts;

  if (min === '*' && hour === '*' && dom === '*' && mon === '*' && dow === '*') return '매 1분마다';
  if (min.startsWith('*/') && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
    return `${min.slice(2)}분마다`;
  }
  if (min.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
    return `${hour}시 ${min.slice(2)}분마다`;
  }
  if (dom === '*' && mon === '*' && dow === '*' && !min.includes('/') && !hour.includes('/')) {
    return `매일 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  }
  if (dom === '*' && mon === '*' && dow === '1' && !min.includes('/') && !hour.includes('/')) {
    return `매주 월요일 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  }
  return cronExpr;
}

function getAutomationsData() {
  const scheduled = [];
  const paused = [];
  const alwaysOn = [];

  // 1. Crontab
  try {
    const rawCron = execSync('crontab -l', { encoding: 'utf-8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = rawCron.split('\n');
    let idx = 0;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const isPaused = line.startsWith('#');
      const cleanLine = isPaused ? line.replace(/^#\s*/, '').trim() : line;
      
      const cronMatch = cleanLine.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
      if (cronMatch) {
        idx++;
        const schedule = cronMatch[1];
        const cmd = cronMatch[2];
        
        let name = path.basename(cmd.split(' ')[0]);
        let scriptPath = '';
        const pathMatch = cmd.match(/\/home\/[a-zA-Z0-9_\-\.\/]+/);
        if (pathMatch) {
          scriptPath = pathMatch[0];
          name = path.basename(scriptPath);
        }
        
        let logPath = '';
        const logMatch = cmd.match(/>>\s*(\/[^\s]+)/);
        if (logMatch) {
          logPath = logMatch[1];
        }

        let lastRun = null;
        let lastRunText = '미실행';
        if (logPath && fs.existsSync(logPath)) {
          try {
            const st = fs.statSync(logPath);
            lastRun = st.mtimeMs;
            const diffMin = Math.floor((Date.now() - st.mtimeMs) / 60000);
            if (diffMin < 1) lastRunText = '방금 전';
            else if (diffMin < 60) lastRunText = `${diffMin}분 전`;
            else if (diffMin < 1440) lastRunText = `${Math.floor(diffMin / 60)}시간 전`;
            else lastRunText = `${Math.floor(diffMin / 1440)}일 전`;
          } catch (e) {}
        }

        const item = {
          id: `cron_${idx}`,
          name: name,
          command: cmd,
          scriptPath: scriptPath,
          schedule: schedule,
          scheduleHuman: formatCronSchedule(schedule),
          logPath: logPath,
          lastRun: lastRun,
          lastRunText: lastRunText,
          isPaused: isPaused
        };

        if (isPaused) {
          paused.push(item);
        } else {
          scheduled.push(item);
        }
      }
    }
  } catch (err) {}

  // 2. Systemd User Services
  try {
    const rawServices = execSync('systemctl --user list-units --type=service --no-legend --no-pager', {
      encoding: 'utf-8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const lines = rawServices.split('\n');
    let sIdx = 0;
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 4) {
        const unit = parts[0];
        const load = parts[1];
        const active = parts[2];
        const sub = parts[3];
        const desc = parts.slice(4).join(' ');

        if (unit.endsWith('.service')) {
          sIdx++;
          const isFailed = active === 'failed' || sub === 'failed';
          const isRunning = active === 'active' && sub === 'running';

          const sItem = {
            id: `svc_${sIdx}`,
            unit: unit,
            name: unit.replace('.service', ''),
            active: active,
            sub: sub,
            status: `${active} (${sub})`,
            description: desc,
            isRunning: isRunning,
            isFailed: isFailed
          };

          if (isRunning) {
            alwaysOn.push(sItem);
          } else if (isFailed) {
            paused.push(sItem);
          }
        }
      }
    }
  } catch (err) {}

  return { scheduled, alwaysOn, paused };
}

export function createServer(options = {}) {
  const port = Number(options.port || process.env.PORT || 8789);
  const host = options.bindHost || process.env.BIND_HOST || '0.0.0.0';
  // Injectable for tests; production uses the session-manager-owned stores
  // and the real free engines. The agy DB is never written by this path.
  const freeLlmPrefsPath = options.freeLlmPrefsPath || SESSION_FREE_LLM_PREFS_PATH;
  const freeLlmHistoryPath = options.freeLlmHistoryPath || FREE_LLM_HISTORY_PATH;
  const freeLlmRunner = options.freeLlmRunner
    || ((prompt, classification, ctx) => runFreeLlm(prompt, classification, {
      ...(options.freeLlmDeps || {}),
      requestText: ctx?.text || prompt
    }));
  const freeLlmCollectHandoff = options.freeLlmCollectHandoff
    || ((ctx) => collectFreeLlmHandoff({ ...ctx, historyPath: freeLlmHistoryPath }));
  const tmuxSender = options.tmuxSender || sendTextToTmux;
  const publicDir = path.join(__dirname, 'public');
  const uploadsDir = path.join(__dirname, 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  // --- Async daemon 429 reverse fallback (fix/async-429-ui-refresh) ---
  // daemonBridge.sendPrompt() returns 200 immediately; a quota error can be
  // recorded asynchronously in the trajectory afterwards. SSE clients are
  // registered per cid so the watcher can push fallback_status/turn events.
  const sseStreamsByCid = new Map();
  const asyncQuotaWatchers = new Map();
  const asyncQuotaWatchIntervalMs = Number(options.asyncQuotaWatchIntervalMs) > 0
    ? Number(options.asyncQuotaWatchIntervalMs) : 1000;
  const asyncQuotaWatchMaxAttempts = Number(options.asyncQuotaWatchMaxAttempts) > 0
    ? Number(options.asyncQuotaWatchMaxAttempts) : 45;

  function broadcastToCid(cid, eventName, payload) {
    const streams = cid ? sseStreamsByCid.get(cid) : null;
    if (!streams) return 0;
    let delivered = 0;
    for (const sendEvent of [...streams]) {
      try { sendEvent(eventName, payload); delivered++; }
      catch (e) { streams.delete(sendEvent); }
    }
    if (streams.size === 0) sseStreamsByCid.delete(cid);
    return delivered;
  }

  async function watchAsyncDaemonQuota({ cid, baselineMaxErrorIdx, baselineReady = true, baselineTranscriptSize, transcriptPath, attemptFreeLlm }) {
    const token = Symbol(cid);
    asyncQuotaWatchers.set(cid, token); // newest request wins; older watcher aborts
    const isCurrent = () => asyncQuotaWatchers.get(cid) === token;
    try {
      for (let attempt = 0; attempt < asyncQuotaWatchMaxAttempts; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, asyncQuotaWatchIntervalMs));
        if (!isCurrent()) return { status: 'aborted' };
        let errors = [];
        let pollOk = false;
        try {
          const errRes = await daemonBridge.getTrajectoryErrors(cid);
          if (errRes && Array.isArray(errRes.errors)) { errors = errRes.errors; pollOk = true; }
        } catch (e) { /* transient bridge errors: keep polling */ }
        if (!isCurrent()) return { status: 'aborted' };
        if (!baselineReady) {
          // Baseline snapshot failed before send: the first successful poll
          // only establishes the baseline, so pre-existing errors (incl. an
          // old quota error) never misfire the reverse fallback.
          if (!pollOk) continue;
          baselineMaxErrorIdx = errors.reduce((max, e) => {
            const idx = (e.index !== undefined && e.index !== null && Number.isFinite(Number(e.index)))
              ? Number(e.index) : -1;
            return Math.max(max, idx);
          }, -1);
          baselineReady = true;
          continue;
        }
        const newErrors = errors.filter((e) => e.index !== undefined && e.index !== null
          && Number.isFinite(Number(e.index)) && Number(e.index) > baselineMaxErrorIdx);
        const quotaError = newErrors.find((e) => isQuotaErrorText(e.content || e.message || e.errorMessage || ''));
        if (quotaError) {
          broadcastToCid(cid, 'fallback_status', { cid, status: 'retrying', reason: 'agy_quota' });
          let reverseAttempt;
          try {
            reverseAttempt = await attemptFreeLlm({ reverseFallback: true });
          } catch (err) {
            if (!isCurrent()) return { status: 'aborted' };
            console.warn('[free-llm] async reverse fallback threw:', err?.message || err);
            broadcastToCid(cid, 'fallback_status', {
              cid, status: 'failed',
              error: '무료 LLM 역방향 폴백도 실패했습니다.'
            });
            return { status: 'failed', error: err?.message || String(err) };
          }
          if (!isCurrent()) return { status: 'aborted' };
          if (reverseAttempt.ok) {
            const [, assistantTurn] = freeHistoryToTurns([reverseAttempt.entry]);
            if (assistantTurn) {
              assistantTurn.usedFreeLlm = true;
              assistantTurn.reverseFallback = true;
              broadcastToCid(cid, 'turn', assistantTurn);
            }
            broadcastToCid(cid, 'fallback_status', {
              cid, status: 'completed',
              engine: reverseAttempt.entry.engine || null,
              model: reverseAttempt.entry.model || null
            });
            return { status: 'completed', entry: reverseAttempt.entry };
          }
          broadcastToCid(cid, 'fallback_status', {
            cid, status: 'failed',
            error: '무료 LLM 역방향 폴백도 실패했습니다.'
          });
          return { status: 'failed', entry: reverseAttempt.entry };
        }
        if (newErrors.length > 0) return { status: 'non_quota_error' };
        // A normal assistant turn in the transcript means agy answered; the
        // user turn alone (recorded before a possible 429) must not end us.
        if (transcriptPath && fs.existsSync(transcriptPath)) {
          try {
            const size = fs.statSync(transcriptPath).size;
            if (size > baselineTranscriptSize) {
              const fd = fs.openSync(transcriptPath, 'r');
              try {
                const buffer = Buffer.alloc(size - baselineTranscriptSize);
                fs.readSync(fd, buffer, 0, buffer.length, baselineTranscriptSize);
                const parsed = parseTranscriptString(buffer.toString('utf-8'));
                const answered = (parsed?.turns || []).some((turn) =>
                  turn.role === 'assistant' && !turn.isError
                  && String(turn.content || '').trim());
                if (answered) return { status: 'answered' };
              } finally { fs.closeSync(fd); }
            }
          } catch (e) { /* keep polling */ }
        }
      }
      return { status: 'timeout' };
    } finally {
      if (isCurrent()) asyncQuotaWatchers.delete(cid);
    }
  }

  const dashboardCache = new Map();
  const dashboardInFlight = new Map();
  let lastManualRefreshAt = 0;

  async function collectDashboardPayload(rangeKey, refreshProbes = false) {
    const args = [TELEMETRY_COLLECTOR_PY, '--live', '--range', rangeKey];
    if (refreshProbes) {
      args.push('--refresh-probes');
    }
    const collectorPromise = execFileAsync('/usr/bin/python3', args, {
      timeout: 20000,
      maxBuffer: 8 * 1024 * 1024
    }).then(({ stdout }) => JSON.parse(stdout.trim() || '{}'));

    const usagePromise = daemonBridge.getUserUsageSummary()
      .then((u) => ({ ok: true, groups: Array.isArray(u?.groups) ? u.groups : [] }))
      .catch((err) => ({ ok: false, groups: [], error: err?.message || 'quota unavailable' }));

    const [telemetry, usage] = await Promise.all([collectorPromise, usagePromise]);
    if (!telemetry.integrations) telemetry.integrations = {};
    telemetry.integrations.quotas = usage.groups;
    telemetry.integrations.paidWeeklyBreakdown = computePaidWeeklyBreakdown(telemetry.sessions || [], usage.groups || []);
    if (Array.isArray(telemetry.sessions)) {
      for (const s of telemetry.sessions) {
        if (s && 'hourlyBuckets' in s) delete s.hourlyBuckets;
      }
    }
    if (!Array.isArray(telemetry.errors)) telemetry.errors = [];
    if (!usage.ok && usage.error) {
      telemetry.errors.push({ section: 'integrations.quotas', message: usage.error });
    }
    telemetry.ok = true;
    telemetry.cached = false;
    return telemetry;
  }

  async function getDashboardData(rangeKey = '24h', { forceRefresh = false } = {}) {
    const validRange = DASHBOARD_ALLOWED_RANGES.has(rangeKey) ? rangeKey : '24h';
    const now = Date.now();
    if (!forceRefresh) {
      const hit = dashboardCache.get(validRange);
      if (hit && (now - hit.ts) < DASHBOARD_CACHE_TTL_MS) {
        return { ...hit.data, cached: true };
      }
    }
    const inflightKey = `${validRange}:${forceRefresh ? '1' : '0'}`;
    if (dashboardInFlight.has(inflightKey)) {
      return dashboardInFlight.get(inflightKey);
    }
    const promise = collectDashboardPayload(validRange, forceRefresh)
      .then((data) => {
        dashboardCache.set(validRange, { ts: Date.now(), data });
        return data;
      })
      .finally(() => {
        dashboardInFlight.delete(inflightKey);
      });
    dashboardInFlight.set(inflightKey, promise);
    return promise;
  }

  const server = http.createServer(async (req, res) => {
    // Enable CORS for development/mobile flexibility
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      res.end();
      return;
    }

    // CSRF Defense: Block cross-origin state-changing requests (POST/PUT/DELETE)
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
      const origin = req.headers.origin;
      const host = req.headers.host;
      if (origin && host) {
        try {
          const originHost = new URL(origin).host;
          if (originHost !== host) {
            sendError(res, 403, 'Cross-Origin Forbidden');
            return;
          }
        } catch (e) {
          sendError(res, 403, 'Invalid Origin Header');
          return;
        }
      }
    }

    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      // 1.0 GET /api/remote-url
      if (req.method === 'GET' && pathname === '/api/remote-url') {
        const reqCid = urlObj.searchParams.get('cid');
        const fullCid = (reqCid && reqCid.length > 10) ? reqCid : findFullCidByPrefix(reqCid);
        const url = dashboardUrlForConversation(fullCid);
        sendJson(res, 200, { cid: fullCid || reqCid, url });
        return;
      }

      // 1.00 GET /api/models — return available models for agent conversations
      if (req.method === 'GET' && pathname === '/api/models') {
        try {
          const result = await daemonBridge.getAvailableModels();
          const override = readGlobalModelOverride();
          if (override && Array.isArray(result?.models)) {
            const hasOverride = result.models.some(m => !m.disabled && (m.id === override.modelId || m.model === override.model));
            if (hasOverride) {
              result.models = result.models.map(m => ({
                ...m,
                isDefault: (m.id === override.modelId || m.model === override.model)
              }));
            }
          }
          sendJson(res, 200, result);
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 1.00a POST /api/models/apply-all — apply selected model across all active/existing sessions
      if (req.method === 'POST' && pathname === '/api/models/apply-all') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const modelId = typeof data.modelId === 'string' ? data.modelId.trim() : '';
            const model = typeof data.model === 'string' ? data.model.trim() : '';
            const displayName = typeof data.displayName === 'string' ? data.displayName.trim() : modelId;
            const effort = typeof data.effort === 'string' ? data.effort.trim().toLowerCase() : 'mid';

            if (!modelId || !model || !/^MODEL_[A-Z0-9_]+$/.test(model)) {
              sendError(res, 400, 'Valid modelId and model enum are required');
              return;
            }

            const payload = {
              modelId,
              model,
              displayName: displayName || modelId,
              effort: ['low', 'mid', 'high', 'xhigh', 'max'].includes(effort) ? effort : 'mid',
              updatedAt: Date.now()
            };

            fs.mkdirSync(path.dirname(GLOBAL_MODEL_OVERRIDE_PATH), { recursive: true });
            const tmpPath = `${GLOBAL_MODEL_OVERRIDE_PATH}.tmp.${process.pid}`;
            fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
            fs.renameSync(tmpPath, GLOBAL_MODEL_OVERRIDE_PATH);

            let sessionCount = 0;
            try {
              const raw = await getCategorizedSessions();
              sessionCount = Array.isArray(raw?.remoteControl) ? raw.remoteControl.length : 0;
            } catch (e) {}

            sendJson(res, 200, { ok: true, applied: payload, sessionCount });
          } catch (err) {
            sendError(res, 400, err.message);
          }
        });
        return;
      }

      // 1.00a2 POST /api/sessions/free-llm — toggle per-session free LLM priority preference
      if (req.method === 'POST' && pathname === '/api/sessions/free-llm') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const key = resolveSessionPrefKey(data.cid, data.session);
            if (!key) {
              sendError(res, 400, 'Session identifier (cid or session) is required');
              return;
            }
            const preferFreeLlm = Boolean(data.preferFreeLlm);
            const prefs = readSessionFreeLlmPrefs(freeLlmPrefsPath);
            if (preferFreeLlm) {
              prefs[key] = true;
            } else {
              delete prefs[key];
            }
            writeSessionFreeLlmPrefs(prefs, freeLlmPrefsPath);
            sendJson(res, 200, { ok: true, key, preferFreeLlm });
          } catch (err) {
            sendError(res, 400, err.message);
          }
        });
        return;
      }

      // 1.00b GET /api/usage — return quota and usage metrics
      if (req.method === 'GET' && pathname === '/api/usage') {
        try {
          const result = await daemonBridge.getUserUsageSummary();
          sendJson(res, 200, result);
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 1.00b2 GET /api/dashboard — unified telemetry snapshot + 24h history
      if (req.method === 'GET' && pathname === '/api/dashboard') {
        try {
          const rangeParam = urlObj.searchParams.get('range') || '24h';
          const result = await getDashboardData(rangeParam, { forceRefresh: false });
          sendJson(res, 200, result);
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 1.00b3 POST /api/dashboard/refresh — force probe & snapshot refresh (2s cooldown)
      if (req.method === 'POST' && pathname === '/api/dashboard/refresh') {
        let bodyText = '';
        let tooLarge = false;
        req.on('data', (chunk) => {
          bodyText += chunk;
          if (bodyText.length > 16384) {
            tooLarge = true;
            req.destroy();
          }
        });
        req.on('end', async () => {
          if (tooLarge) {
            sendError(res, 413, 'Payload Too Large');
            return;
          }
          try {
            const now = Date.now();
            if ((now - lastManualRefreshAt) < DASHBOARD_REFRESH_COOLDOWN_MS) {
              sendJson(res, 429, {
                ok: false,
                cooldown: true,
                error: '잠시 후 다시 시도하세요 (2초 쿨다운)'
              });
              return;
            }
            lastManualRefreshAt = now;
            let reqRange = '24h';
            if (bodyText.trim()) {
              try {
                const parsed = JSON.parse(bodyText);
                if (parsed && typeof parsed.range === 'string') reqRange = parsed.range;
              } catch (e) {}
            }
            dashboardCache.clear();
            const result = await getDashboardData(reqRange, { forceRefresh: true });
            sendJson(res, 200, result);
          } catch (err) {
            sendError(res, 500, err.message);
          }
        });
        return;
      }

      // 1.00c GET /api/slash-commands — return daemon slash commands & skills
      if (req.method === 'GET' && pathname === '/api/slash-commands') {
        try {
          const cid = urlObj.searchParams.get('cid');
          const fullCid = (cid && cid.length > 10) ? cid : (cid ? findFullCidByPrefix(cid) : null);
          const result = await daemonBridge.getSlashCommands(fullCid || cid || null);
          sendJson(res, 200, result);
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 1.01 GET /api/diff — return git status and diff for the session's workspace
      if (req.method === 'GET' && pathname === '/api/diff') {
        const cid = urlObj.searchParams.get('cid');
        const session = urlObj.searchParams.get('session');
        const fullCid = (cid && cid.length > 10) ? cid : findFullCidByPrefix(cid);
        const targetSession = session || (fullCid ? `rc_${fullCid.slice(0, 8)}` : null);

        let cwd = null;
        if (targetSession) {
          if (!/^[a-zA-Z0-9_\-]+$/.test(targetSession)) {
            sendError(res, 400, 'Invalid session name format');
            return;
          }
          try {
            cwd = execFileSync('tmux', ['display-message', '-p', '-t', targetSession, '#{pane_current_path}'], {
              encoding: 'utf-8',
              timeout: 2000,
              stdio: ['ignore', 'pipe', 'ignore']
            }).trim();
          } catch (e) {}
        }

        if (!cwd || !fs.existsSync(cwd)) {
          cwd = process.cwd();
        }

        try {
          const statRaw = execSync('git diff --stat 2>/dev/null || true', { cwd, encoding: 'utf-8', timeout: 3000 }).trim();
          const diffRaw = execSync('git diff 2>/dev/null || true', { cwd, encoding: 'utf-8', timeout: 5000, maxBuffer: 2 * 1024 * 1024 }).trim();
          const statusRaw = execSync('git status --short 2>/dev/null || true', { cwd, encoding: 'utf-8', timeout: 3000 }).trim();

          let filesChanged = 0;
          let insertions = 0;
          let deletions = 0;

          if (statRaw) {
            const lastLine = statRaw.split('\n').pop() || '';
            const matchFiles = lastLine.match(/(\d+)\s+file/);
            const matchIns = lastLine.match(/(\d+)\s+insertion/);
            const matchDel = lastLine.match(/(\d+)\s+deletion/);
            if (matchFiles) filesChanged = parseInt(matchFiles[1], 10);
            if (matchIns) insertions = parseInt(matchIns[1], 10);
            if (matchDel) deletions = parseInt(matchDel[1], 10);
          }

          sendJson(res, 200, {
            ok: true,
            cwd,
            filesChanged,
            insertions,
            deletions,
            stat: statRaw,
            status: statusRaw,
            diff: diffRaw,
            summary: filesChanged > 0 ? `${filesChanged} files changed (+${insertions} -${deletions})` : '변경된 파일 없음'
          });
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            cwd,
            filesChanged: 0,
            summary: 'Diff 조회 불가',
            diff: ''
          });
        }
        return;
      }

      // 1.02 GET /api/file — view or download local files safely
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/file') {
        const rawPath = urlObj.searchParams.get('path');
        const isDownload = urlObj.searchParams.get('download') === '1' || urlObj.searchParams.get('download') === 'true';
        const isRaw = urlObj.searchParams.get('raw') === '1' || urlObj.searchParams.get('raw') === 'true';

        if (!rawPath || typeof rawPath !== 'string') {
          sendError(res, 400, 'Path query parameter is required');
          return;
        }

        // 1. URI 디코딩 및 file:// 스킴 정규화
        // agy v1.5.31: file:///C:/... 와 file://C:/... 정규화, 리터럴 %XX 파일명은
        // 실존하는 원본 경로를 우선하고 없을 때만 디코딩 경로로 폴백한다.
        let targetPath = rawPath.trim();
        if (targetPath.startsWith('file://')) {
          targetPath = targetPath.slice(7);
        }
        targetPath = targetPath.replace(/^\/([A-Za-z]:\/)/, '$1');
        if (!fs.existsSync(targetPath)) {
          try {
            const decodedPath = decodeURIComponent(targetPath);
            if (decodedPath !== targetPath && fs.existsSync(decodedPath)) {
              targetPath = decodedPath;
            }
          } catch (e) {
            // fallback to original targetPath
          }
        }

        // 2. 경로 정규화 (Path traversal 방어)
        const resolvedPath = path.resolve(targetPath);

        // 3. 허용 기준 디렉터리 검증 (/home/ttolmany 하위)
        const allowedBase = path.resolve(HOME_DIR);
        if (!resolvedPath.startsWith(allowedBase + path.sep) && resolvedPath !== allowedBase) {
          sendError(res, 403, 'Forbidden: Access outside user home directory is denied');
          return;
        }

        // 4. 민감 경로 및 보안 파일 차단
        const sensitivePatterns = [
          /\/\.ssh(\/|$)/i,
          /\/\.gnupg(\/|$)/i,
          /\/\.pki(\/|$)/i,
          /\/\.aws(\/|$)/i,
          /\/\.config\/gcloud(\/|$)/i,
          /\/\.env(\.|$)/i,
          /\/(id_rsa|id_ed25519|id_ecdsa)(\.|$)/i,
          /\.pem$/i,
          /\.key$/i,
          /\.p12$/i,
          /\.keystore$/i,
          /\.bash_history$/i,
          /\.zsh_history$/i,
          // agy v1.6.0: Antigravity OAuth·Remote Control 자격증명 파일은
          // 넓은 파일 허용이 있어도 미리보기/다운로드로 열지 않는다.
          /\/\.antigravity(\/|$)/i,
          /\/\.config\/(antigravity|Antigravity)(\/|$)/i,
          /\/(oauth_creds|google_accounts|credentials|credential|\.credentials|access_token|refresh_token)\.json$/i,
          /\/remote[_-]?control[_-]?(credentials?|tokens?|auth)\.json$/i,
          /\.oauth($|\.)/i
        ];

        if (sensitivePatterns.some(pat => pat.test(resolvedPath))) {
          sendError(res, 403, 'Forbidden: Access to sensitive system or credential file is denied');
          return;
        }

        // 5. 파일 존재 여부 및 심볼릭 링크(Symlink) 실제 경로 검증
        if (!fs.existsSync(resolvedPath)) {
          sendError(res, 404, 'File not found');
          return;
        }

        let realPath;
        try {
          realPath = fs.realpathSync(resolvedPath);
        } catch (e) {
          sendError(res, 400, 'Unable to resolve file path');
          return;
        }

        // symlink traversal 방어
        if (!realPath.startsWith(allowedBase + path.sep) && realPath !== allowedBase) {
          sendError(res, 403, 'Forbidden: Symlink target is outside user directory');
          return;
        }

        if (sensitivePatterns.some(pat => pat.test(realPath))) {
          sendError(res, 403, 'Forbidden: Symlink target is sensitive');
          return;
        }

        let stat;
        try {
          stat = fs.statSync(realPath);
        } catch (e) {
          sendError(res, 500, 'Failed to inspect file');
          return;
        }

        if (stat.isDirectory()) {
          sendError(res, 400, 'Requested path is a directory, not a file');
          return;
        }

        const fileName = path.basename(realPath);
        const ext = path.extname(realPath).toLowerCase();

        // 6. 다운로드 모드 (download=1)
        if (isDownload) {
          const asciiFileName = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
          const encodedFileName = encodeURIComponent(fileName).replace(/['()]/g, escape).replace(/\*/g, '%2A');
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Content-Length': stat.size,
            'Content-Disposition': `attachment; filename="${asciiFileName || 'download'}"; filename*=UTF-8''${encodedFileName}`,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Access-Control-Allow-Origin': '*'
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(realPath).pipe(res);
          return;
        }

        // 7. 원시 스트리밍 모드 (raw=1, 이미지 등 인라인 표시용)
        if (isRaw) {
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Content-Length': stat.size,
            'Content-Disposition': 'inline',
            'Cache-Control': 'public, max-age=3600',
            'Access-Control-Allow-Origin': '*'
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(realPath).pipe(res);
          return;
        }

        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
          });
          res.end();
          return;
        }

        // 8. 뷰어 모드 (JSON 반환)
        const textExtensions = new Set([
          '.md', '.markdown', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx',
          '.jsx', '.html', '.htm', '.css', '.scss', '.sass', '.less', '.xml', '.yaml',
          '.yml', '.csv', '.tsv', '.py', '.sh', '.bash', '.zsh', '.sql', '.conf',
          '.ini', '.toml', '.env.example', '.log', '.diff', '.patch', '.svg'
        ]);

        const imageExtensions = new Set([
          '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp'
        ]);

        const isText = textExtensions.has(ext);
        const isImage = imageExtensions.has(ext);

        if (isImage) {
          sendJson(res, 200, {
            ok: true,
            name: fileName,
            path: realPath,
            ext,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            isImage: true,
            isBinary: false,
            imageUrl: `/api/file?path=${encodeURIComponent(realPath)}&raw=1`
          });
          return;
        }

        if (!isText) {
          sendJson(res, 200, {
            ok: true,
            name: fileName,
            path: realPath,
            ext,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            isImage: false,
            isBinary: true,
            message: '바이너리 파일입니다. 상단의 다운로드 버튼을 눌러 파일을 다운로드하세요.'
          });
          return;
        }

        // 5MB 초과 파일은 OOM 방지를 위해 다운로드 유도
        if (stat.size > 5 * 1024 * 1024) {
          sendJson(res, 200, {
            ok: true,
            name: fileName,
            path: realPath,
            ext,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            isImage: false,
            isBinary: false,
            isTooLarge: true,
            message: `파일 크기(${(stat.size / (1024 * 1024)).toFixed(1)}MB)가 커서 바로 표시할 수 없습니다. 다운로드 버튼을 이용하세요.`
          });
          return;
        }

        try {
          const content = fs.readFileSync(realPath, 'utf-8');
          sendJson(res, 200, {
            ok: true,
            name: fileName,
            path: realPath,
            ext,
            size: stat.size,
            modified: stat.mtime.toISOString(),
            isImage: false,
            isBinary: false,
            content
          });
        } catch (readErr) {
          sendError(res, 500, `Failed to read file content: ${readErr.message}`);
        }
        return;
      }

      // 1. GET /api/sessions
      if (req.method === 'GET' && pathname === '/api/sessions') {
        const raw = await getCategorizedSessions();

        // Antigravity sessions: Prioritize active Remote Control sessions
        const agyList = [];
        const seenCids = new Set();
        const seenNames = new Set();

        if (Array.isArray(raw.remoteControl)) {
          for (const rc of raw.remoteControl) {
            const shortCid = (rc.cid || '').slice(0, 4);
            const sName = `rc_${(rc.cid || '').slice(0, 8)}`;
            agyList.push({
              ...rc,
              name: sName,
              cid: rc.cid,
              title: rc.title || 'AI Session',
              displayName: `[${shortCid}] ${rc.title || 'AI Session'}`,
              cmd: 'agy',
              steps: rc.steps,
              time_str: rc.time_str,
              timeAgo: rc.timeAgo || '',
              isRunning: !!rc.isRunning,
              isRecent: !!rc.isRecent,
              status: rc.status || 'CASCADE_RUN_STATUS_IDLE',
              active: true
            });
            seenCids.add(rc.cid);
            seenNames.add(sName);
          }
        }

        const otherList = [...(raw.other || [])];
        if (Array.isArray(raw.agy)) {
          for (const item of raw.agy) {
            if (seenNames.has(item.name) || (item.cid && seenCids.has(item.cid))) {
              continue;
            }
            if (item.name && item.name.startsWith('rc_')) {
              agyList.push({
                ...item,
                displayName: item.displayName || item.title || item.name,
                active: true
              });
              seenNames.add(item.name);
            } else {
              // Sessions like agy_asset_TAX, agy_jknas_music where cmd === 'bash'
              // These are inactive shell sessions
              otherList.push({
                ...item,
                displayName: `[Shell] ${item.name}`,
                title: item.title ? `${item.title} (대기 셸)` : null,
                active: false
              });
            }
          }
        }

        const freeLlmPrefs = readSessionFreeLlmPrefs(freeLlmPrefsPath);
        const withFreeLlmPref = (item) => ({
          ...item,
          preferFreeLlm: isSessionFreeLlmPreferred(item?.cid, item?.name, freeLlmPrefs)
        });

        sendJson(res, 200, {
          agy: agyList.map(withFreeLlmPref),
          claude: (raw.claude || []).map(withFreeLlmPref),
          codex: (raw.codex || []).map(withFreeLlmPref),
          other: otherList.map(withFreeLlmPref),
          others: otherList.map(withFreeLlmPref)
        });
        return;
      }

      // 1.9 GET /api/free-llm/history — session-manager-owned free-LLM
      // attempts (success + agy-fallback) with engine/model/duration/handoff
      // metadata. The agy DB/transcript is never written by the free path.
      if (req.method === 'GET' && pathname === '/api/free-llm/history') {
        const cid = urlObj.searchParams.get('cid');
        const session = urlObj.searchParams.get('session');
        if (!cid && !session) {
          sendError(res, 400, 'Missing cid or session parameter');
          return;
        }
        const rawId = cid || (session && (session.startsWith('rc_') || session.startsWith('agy_'))
          ? session.replace(/^(rc_|agy_)/, '')
          : '');
        const resolvedCid = (rawId && rawId.length > 10) ? rawId : (rawId ? findFullCidByPrefix(rawId) : null);
        const key = resolveSessionPrefKey(resolvedCid || cid, session);
        const limitRaw = Number(urlObj.searchParams.get('limit')) || 50;
        const limit = Math.max(1, Math.min(200, limitRaw));
        const entries = freeHistoryEntriesFor(
          readFreeLlmHistory(freeLlmHistoryPath), key, resolvedCid || cid, session
        ).slice(-limit);
        sendJson(res, 200, { ok: true, session, cid: resolvedCid || cid, entries });
        return;
      }

      // 2. GET /api/transcript
      if (req.method === 'GET' && pathname === '/api/transcript') {
        const cid = urlObj.searchParams.get('cid');
        const session = urlObj.searchParams.get('session');
        const limit = Number(urlObj.searchParams.get('limit')) || 100;
        const beforeRaw = urlObj.searchParams.get('before');
        const before = (beforeRaw !== null && beforeRaw !== '') ? Number(beforeRaw) : null;

        if (!cid && !session) {
          sendError(res, 400, 'Missing cid or session parameter');
          return;
        }
        if (hasControlChars(cid) || hasControlChars(session)) {
          sendError(res, 400, 'Invalid cid or session parameter');
          return;
        }

        const rawId = cid || (session && (session.startsWith('rc_') || session.startsWith('agy_'))
          ? session.replace(/^(rc_|agy_)/, '')
          : '');
        const resolvedCid = (rawId && rawId.length > 10) ? rawId : (rawId ? findFullCidByPrefix(rawId) : null);

        const freeKey = resolveSessionPrefKey(resolvedCid || cid, session);
        const freeEntries = freeHistoryEntriesFor(
          readFreeLlmHistory(freeLlmHistoryPath), freeKey, resolvedCid || cid, session
        );
        const freeTurnsAll = freeHistoryToTurns(freeEntries);
        // Free turns ride along with the initial view only; an earlier-page
        // (before=) request must not re-send them or the UI would duplicate.
        const freeTurns = before === null ? freeTurnsAll : [];
        const freeLlmAttempts = freeEntries.map((e) => ({
          id: e.id || null,
          timestamp: e.timestamp || null,
          status: e.status || null,
          engine: e.engine || null,
          model: e.model || null,
          provider: e.provider || null,
          durationMs: typeof e.durationMs === 'number' ? e.durationMs : null,
          handoff: e.handoff || null,
          fallback: !!e.fallback,
          fallbackReason: e.fallbackReason || null,
          classification: e.classification || null,
          approvalMode: e.approvalMode || null,
          workdir: e.workdir || null,
          toolCallCount: typeof e.toolCallCount === 'number' ? e.toolCallCount : null,
          changedFiles: e.changedFiles || null,
          attempts: Array.isArray(e.attempts) ? e.attempts : []
        }));

        const tPath = resolveTranscriptPath(cid, session);
        let parsed = { turns: [], totalCount: 0, hasEarlier: false, earliestIndex: null, latestIndex: null };
        if (tPath && fs.existsSync(tPath)) {
          parsed = parseTranscriptFile(tPath, limit, before);
          if (resolvedCid && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(resolvedCid)) {
            try {
              const errRes = await daemonBridge.getTrajectoryErrors(resolvedCid);
              if (errRes && Array.isArray(errRes.errors) && errRes.errors.length > 0) {
                parsed = mergeTrajectoryErrors(parsed, errRes.errors, limit, before);
              }
            } catch (e) {}
          }
        }
        if ((parsed.turns && parsed.turns.length > 0) || freeTurns.length > 0) {
          const activeModel = resolvedCid ? getSessionActiveModel(resolvedCid) : null;
          const mergedTurns = mergeFreeTurnsIntoTranscript(parsed.turns || [], freeTurns);
          const cappedTurns = (before === null && mergedTurns.length > limit)
            ? mergedTurns.slice(mergedTurns.length - limit)
            : mergedTurns;
          const firstAgyTurn = cappedTurns.find((t) => !t.isFreeLlmRequest && !t.usedFreeLlm);
          sendJson(res, 200, {
            session,
            cid,
            activeModel,
            turns: cappedTurns,
            totalCount: (parsed.totalCount || 0) + freeTurnsAll.length,
            hasEarlier: !!parsed.hasEarlier || mergedTurns.length > cappedTurns.length,
            earliestIndex: firstAgyTurn?.index ?? parsed.earliestIndex ?? cappedTurns[0]?.index ?? null,
            latestIndex: parsed.latestIndex ?? cappedTurns[cappedTurns.length - 1]?.index ?? null,
            freeLlmAttempts
          });
          return;
        }

        // Live terminal fallback for sessions without structured turns (Claude, Codex, shell)
        const targetSession = session || (cid ? `rc_${cid.slice(0, 8)}` : null);
        const termOutput = captureTmuxPane(targetSession);
        if (termOutput !== null) {
          sendJson(res, 200, {
            session: targetSession,
            cid,
            turns: [],
            totalCount: 0,
            hasEarlier: false,
            terminalOutput: termOutput,
            freeLlmAttempts
          });
          return;
        }

        sendJson(res, 200, {
          session,
          cid,
          turns: [],
          totalCount: 0,
          hasEarlier: false,
          notFound: true,
          freeLlmAttempts
        });
        return;
      }

      // 3. GET /api/stream (Server-Sent Events)
      if (req.method === 'GET' && pathname === '/api/stream') {
        const cid = urlObj.searchParams.get('cid');
        const session = urlObj.searchParams.get('session');

        if (hasControlChars(cid) || hasControlChars(session)) {
          sendError(res, 400, 'Invalid cid or session parameter');
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Access-Control-Allow-Origin': '*'
        });

        const sendEvent = (event, data) => {
          if (res.writableEnded || res.destroyed) throw new Error('SSE stream closed');
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        sendEvent('connected', { cid, session, timestamp: Date.now() });

        // Emit relay-url with canonical dashboard URL for this conversation
        const resolvedCid = (cid && cid.length > 10) ? cid : findFullCidByPrefix(cid || (session ? session.replace(/^(rc_|agy_)/, '') : null));
        const streamCid = resolvedCid || cid;
        if (streamCid) {
          if (!sseStreamsByCid.has(streamCid)) sseStreamsByCid.set(streamCid, new Set());
          sseStreamsByCid.get(streamCid).add(sendEvent);
        }
        if (resolvedCid) {
          sendEvent('relay-url', { cid: resolvedCid, url: dashboardUrlForConversation(resolvedCid) });
        }

        // Heartbeat ping every 25 seconds
        const pingInterval = setInterval(() => {
          sendEvent('ping', { timestamp: Date.now() });
        }, 25000);

        // File watcher for transcript.jsonl
        let tPath = resolveTranscriptPath(cid, session);
        let lastSize = 0;
        let lineRemainder = '';
        const decoder = new StringDecoder('utf-8');
        if (tPath && fs.existsSync(tPath)) {
          try {
            lastSize = fs.statSync(tPath).size;
          } catch (e) {}
        }

        // Terminal pane tracking for sessions without transcript file
        let lastTermData = '';
        const targetSession = session || (cid ? `rc_${cid.slice(0, 8)}` : null);
        if (!tPath && targetSession) {
          lastTermData = captureTmuxPane(targetSession, 150) || '';
        }

        // Error step tracking for daemon trajectories (CORTEX_STEP_TYPE_ERROR_MESSAGE is omitted from transcript.jsonl)
        let lastSentErrorIndex = -1;
        let errorPollTick = 0;
        let isCheckingErrors = false;
        const isValidUuidCid = !!(resolvedCid && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(resolvedCid));
        if (isValidUuidCid) {
          daemonBridge.getTrajectoryErrors(resolvedCid).then(errRes => {
            if (errRes && Array.isArray(errRes.errors) && errRes.errors.length > 0) {
              const maxIdx = Math.max(...errRes.errors.map(e => Number(e.index) || -1));
              if (maxIdx > lastSentErrorIndex) lastSentErrorIndex = maxIdx;
            }
          }).catch(() => {});
        }

        const pollInterval = setInterval(async () => {
          if (!tPath) {
            tPath = resolveTranscriptPath(cid, session);
            if (tPath && fs.existsSync(tPath)) {
              try {
                lastSize = fs.statSync(tPath).size;
              } catch (e) {}
            }
          }
          if (tPath && fs.existsSync(tPath)) {
            try {
              const stat = fs.statSync(tPath);
              if (stat.size > lastSize) {
                let fd = null;
                let buffer = null;
                try {
                  fd = fs.openSync(tPath, 'r');
                  buffer = Buffer.alloc(stat.size - lastSize);
                  fs.readSync(fd, buffer, 0, buffer.length, lastSize);
                  lastSize = stat.size;
                } finally {
                  if (fd !== null) {
                    try { fs.closeSync(fd); } catch (e) {}
                  }
                }

                if (buffer && buffer.length > 0) {
                  const decoded = decoder.write(buffer);
                  const newChunk = lineRemainder + decoded;
                  const lastNewline = newChunk.lastIndexOf('\n');
                  if (lastNewline !== -1) {
                    const completeLines = newChunk.slice(0, lastNewline + 1);
                    lineRemainder = newChunk.slice(lastNewline + 1);
                    const parsed = parseTranscriptString(completeLines);
                    if (parsed && parsed.turns && parsed.turns.length > 0) {
                      for (const turn of parsed.turns) {
                        sendEvent('turn', turn);
                      }
                    }
                  } else {
                    lineRemainder = newChunk;
                  }
                }
              } else if (stat.size < lastSize) {
                lastSize = stat.size;
                lineRemainder = '';
              }
            } catch (err) {}
          } else if (targetSession) {
            const currentTerm = captureTmuxPane(targetSession, 150);
            if (currentTerm !== null && currentTerm !== lastTermData) {
              lastTermData = currentTerm;
              sendEvent('terminal', { session: targetSession, text: currentTerm });
            }
          }

          errorPollTick++;
          if (isValidUuidCid && !isCheckingErrors && errorPollTick % 4 === 0) {
            isCheckingErrors = true;
            try {
              const errRes = await daemonBridge.getTrajectoryErrors(resolvedCid);
              if (errRes && Array.isArray(errRes.errors)) {
                for (const errTurn of errRes.errors) {
                  const idx = Number(errTurn.index);
                  if (!Number.isNaN(idx) && idx > lastSentErrorIndex) {
                    lastSentErrorIndex = idx;
                    sendEvent('turn', errTurn);
                  }
                }
              }
            } catch (e) {} finally {
              isCheckingErrors = false;
            }
          }
        }, 500);

        req.on('close', () => {
          clearInterval(pingInterval);
          clearInterval(pollInterval);
          if (streamCid && sseStreamsByCid.has(streamCid)) {
            sseStreamsByCid.get(streamCid).delete(sendEvent);
            if (sseStreamsByCid.get(streamCid).size === 0) sseStreamsByCid.delete(streamCid);
          }
          try { decoder.end(); } catch (e) {}
        });

        return;
      }

      // 4. POST /api/upload
      if (req.method === 'POST' && pathname === '/api/upload') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 15 * 1024 * 1024) { // 15MB limit to prevent OOM
            req.destroy();
          }
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            body = null; // Free JSON string memory immediately
            const files = Array.isArray(data.files) ? data.files : [];
            if (files.length === 0) {
              sendError(res, 400, 'No files provided');
              return;
            }

            const savedFiles = [];
            for (const f of files) {
              const origName = f.name || 'attachment.bin';
              const ext = path.extname(origName).toLowerCase();

              // Security: validate extension against strict whitelist
              if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
                sendError(res, 400, `File extension '${ext || 'none'}' is not allowed for security reasons`);
                return;
              }

              const base = path.basename(origName, ext).replace(/[^a-zA-Z0-9_\-\.]/g, '_').slice(0, 32);
              const safeName = `${Date.now()}_${base}${ext}`;
              const destPath = path.join(uploadsDir, safeName);

              let base64 = typeof f.data === 'string' ? f.data : '';
              let declaredType = typeof f.type === 'string' ? f.type.split(';')[0].trim().toLowerCase() : '';
              if (declaredType === 'image/jpg') declaredType = 'image/jpeg';
              if (base64.includes(';base64,')) {
                const dataUrlMime = base64.startsWith('data:')
                  ? base64.slice(5, base64.indexOf(';base64,')).trim().toLowerCase() : '';
                if (!declaredType && dataUrlMime) declaredType = dataUrlMime === 'image/jpg' ? 'image/jpeg' : dataUrlMime;
                base64 = base64.split(';base64,')[1];
              }
              base64 = base64.replace(/\s+/g, '');
              // 빈·깨진 base64는 디코딩 결과가 비거나 길이가 맞지 않으므로 사전 거부
              if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 === 1) {
                sendError(res, 400, `File '${origName}' has empty or malformed data`);
                return;
              }
              // 이미지 확장자와 선언 MIME이 명확히 어긋나면 거부 (MIME 미선언은 허용)
              const extMime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }[ext];
              if (extMime && declaredType && declaredType !== extMime) {
                sendError(res, 400, `File '${origName}' type '${declaredType}' does not match extension '${ext}'`);
                return;
              }

              const buffer = Buffer.from(base64, 'base64');
              if (buffer.length === 0) {
                sendError(res, 400, `File '${origName}' has empty or malformed data`);
                return;
              }
              fs.writeFileSync(destPath, buffer);

              savedFiles.push({
                name: origName,
                safeName,
                destPath,
                path: destPath,
                url: `/uploads/${safeName}`,
                size: buffer.length,
                type: declaredType || extMime || 'application/octet-stream'
              });
            }

            sendJson(res, 200, { ok: true, files: savedFiles });
          } catch (err) {
            console.error('Upload error:', err);
            sendError(res, 400, err.message);
          }
        });
        return;
      }

      // 5. POST /api/send
      if (req.method === 'POST' && pathname === '/api/send') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 5 * 1024 * 1024) {
            req.destroy();
          }
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const targetSession = data.session || (data.cid ? `rc_${data.cid.slice(0, 8)}` : null);
            let text = typeof data.text === 'string' ? data.text.trim() : '';
            const attachments = Array.isArray(data.attachments) ? data.attachments : [];

            if (!targetSession && !data.cid) {
              sendError(res, 400, 'Missing target session or cid');
              return;
            }
            if (hasControlChars(data.cid) || hasControlChars(data.session)) {
              sendError(res, 400, 'Invalid cid or session parameter');
              return;
            }
            if (!text && attachments.length === 0) {
              sendError(res, 400, 'Missing text or attachments');
              return;
            }

            if (attachments.length > 0) {
              const attachLines = attachments.map(a => {
                const p = a.path || a.destPath || a.url || a.name || a;
                return `- ${p}`;
              });
              if (text) text += '\n\n';
              text += `[첨부 파일]\n${attachLines.join('\n')}`;
            }

            const rawId = data.cid || (targetSession && (targetSession.startsWith('rc_') || targetSession.startsWith('agy_'))
              ? targetSession.replace(/^(rc_|agy_)/, '')
              : '');
            const fullCid = (rawId && rawId.length > 10) ? rawId : findFullCidByPrefix(rawId);
            const resolvedSession = targetSession || (fullCid ? `rc_${fullCid.slice(0, 8)}` : null);

            if (!resolvedSession) {
              sendError(res, 400, `Could not resolve target session`);
              return;
            }

            // Antigravity conversations run inside the remote-control daemon — the
            // agent instance the dashboard drives — so they go only through the
            // daemon bridge. Typing into a tmux TUI of the same conversation would
            // start a second copy of it that the dashboard never sees.
            const cid = fullCid || data.cid;
            const isDaemonConversation = !!(cid && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(cid));
            const preferFreeLlm = isSessionFreeLlmPreferred(cid, resolvedSession, null, freeLlmPrefsPath);

            // preferFreeLlm sessions run the free engines first (except slash
            // commands, which always go to the session untouched). Only a free
            // failure falls back to agy/tmux, with the existing directive and
            // the original text — the handoff is never sent to agy.
            let freeAttempt = null;
            let freeMetaForResponse = null;
            const attemptFreeLlm = async ({ reverseFallback = false } = {}) => {
              const key = resolveSessionPrefKey(cid, resolvedSession);
              const classification = classifyFreeLlmRequest(text);
              let handoff;
              try {
                handoff = await freeLlmCollectHandoff({
                  cid: isDaemonConversation ? cid : null,
                  session: resolvedSession,
                  key
                });
              } catch (e) {
                handoff = { text: '', turns: 0, chars: 0, source: 'none', error: 'handoff_failed' };
              }
              handoff = {
                text: typeof handoff?.text === 'string' ? handoff.text : '',
                turns: Number(handoff?.turns) || 0,
                chars: Number(handoff?.chars) || (typeof handoff?.text === 'string' ? handoff.text.length : 0),
                source: handoff?.source || 'none',
                error: handoff?.error || null
              };
              if (handoff.text && FREE_LLM_SENSITIVE_RE.test(handoff.text)) {
                handoff = { text: '', turns: 0, chars: 0, source: handoff.source, error: 'sensitive_handoff_omitted' };
              }

              const runStartedAt = Date.now();
              let result;
              try {
                result = await freeLlmRunner(
                  buildFreeLlmPrompt(handoff.text, text),
                  classification,
                  { cid, session: resolvedSession, key, handoff, text }
                );
              } catch (err) {
                result = { ok: false, reason: err?.reason || 'engine_error', attempts: [] };
              }
              if (result?.ok) {
                const failureReason = freeLlmFailureReason(result.text);
                if (failureReason) result = { ...result, ok: false, reason: failureReason };
              }
              const durationMs = typeof result?.durationMs === 'number'
                ? result.durationMs
                : Date.now() - runStartedAt;
              const attempts = (Array.isArray(result?.attempts) ? result.attempts : []).map((a) => ({
                engine: a?.engine || null,
                model: a?.model || null,
                ok: !!a?.ok,
                reason: a?.reason || null,
                durationMs: typeof a?.durationMs === 'number' ? a.durationMs : null,
                approvalMode: a?.approvalMode || null,
                workdir: a?.workdir || null,
                toolCallCount: typeof a?.toolCallCount === 'number' ? a.toolCallCount : null
              }));
              const entryBase = {
                id: randomUUID(),
                timestamp: Date.now(),
                key,
                cid: cid || null,
                session: resolvedSession,
                requestText: classification === 'sensitive' ? '[민감 요청으로 기록 생략]' : text,
                classification,
                handoff: {
                  turns: handoff.turns,
                  chars: handoff.chars,
                  source: handoff.source,
                  error: handoff.error
                },
                attempts,
                durationMs,
                approvalMode: result?.approvalMode || null,
                workdir: result?.workdir || null,
                toolCallCount: typeof result?.toolCallCount === 'number' ? result.toolCallCount : null,
                changedFiles: result?.changedFiles || null
              };
              const freeMeta = (entry) => ({
                engine: entry.engine || null,
                model: entry.model || null,
                provider: entry.provider || null,
                durationMs: entry.durationMs,
                handoff: entry.handoff,
                fallback: !!entry.fallback,
                fallbackReason: entry.fallbackReason || null,
                reverseFallback: !!entry.reverseFallback,
                classification: entry.classification,
                approvalMode: entry.approvalMode || null,
                workdir: entry.workdir || null,
                toolCallCount: typeof entry.toolCallCount === 'number' ? entry.toolCallCount : null,
                changedFiles: entry.changedFiles || null,
                attempts: entry.attempts
              });

              if (result?.ok && String(result.text || '').trim()) {
                const entry = {
                  ...entryBase,
                  status: 'success',
                  responseText: String(result.text).trim(),
                  engine: result.engine || null,
                  model: result.model || null,
                  provider: result.provider || null,
                  fallback: reverseFallback,
                  fallbackReason: reverseFallback ? 'agy_quota_or_rate_limit' : null,
                  reverseFallback
                };
                let storageError = null;
                try {
                  appendFreeLlmHistory(entry, freeLlmHistoryPath);
                } catch (e) {
                  storageError = 'history_write_failed';
                  console.warn('[free-llm] history write failed; response still returned without agy fallback');
                }
                return { ok: true, entry, storageError, freeMeta };
              }

              const entry = {
                ...entryBase,
                status: 'fallback',
                responseText: null,
                engine: result?.engine || null,
                model: result?.model || null,
                provider: result?.provider || null,
                fallback: true,
                fallbackReason: result?.reason || 'free_llm_failed',
                reverseFallback
              };
              try {
                appendFreeLlmHistory(entry, freeLlmHistoryPath);
              } catch (e) {
                console.warn('[free-llm] fallback history write failed');
              }
              return { ok: false, entry, freeMeta };
            };

            if (preferFreeLlm && !isSlashCommandText(text)) {
              const attempt = await attemptFreeLlm();
              if (attempt.ok) {
                const { entry, storageError, freeMeta } = attempt;
                const [userTurn, assistantTurn] = freeHistoryToTurns([entry]);
                sendJson(res, 200, {
                  ok: true,
                  bridge: 'free-llm',
                  session: resolvedSession,
                  cid,
                  preferFreeLlm,
                  responseText: entry.responseText,
                  userTurn,
                  turn: assistantTurn,
                  freeLlm: { ...freeMeta(entry), storageError }
                });
                return;
              }
              freeAttempt = attempt.entry;
              console.warn(`[free-llm] free path failed (${freeAttempt.fallbackReason}); falling back to ${isDaemonConversation ? 'daemon' : 'tmux'}`);
              freeMetaForResponse = attempt.freeMeta(freeAttempt);
            }

            const promptText = applyFreeLlmDirective(text, preferFreeLlm);
            const freeLlmResponseMeta = freeMetaForResponse ? { freeLlm: freeMetaForResponse } : {};
            if (isDaemonConversation) {
              try {
                let plannerConfig = data.plannerConfig || null;
                if (!plannerConfig && data.model) {
                  plannerConfig = {
                    planModel: data.model,
                    requestedModel: { model: data.model }
                  };
                }
                const reverseFallbackEligible = !freeAttempt && !isSlashCommandText(text)
                  && classifyFreeLlmRequest(text) !== 'sensitive';
                let baselineMaxErrorIdx = -1;
                let baselineReady = true;
                let baselineTranscriptSize = 0;
                const watcherTranscriptPath = reverseFallbackEligible
                  ? resolveTranscriptPath(cid, resolvedSession) : null;
                if (reverseFallbackEligible) {
                  try {
                    const errRes = await daemonBridge.getTrajectoryErrors(cid);
                    if (errRes && Array.isArray(errRes.errors)) {
                      if (errRes.errors.length > 0) {
                        baselineMaxErrorIdx = Math.max(...errRes.errors.map((e) =>
                          (e.index !== undefined && e.index !== null && Number.isFinite(Number(e.index)))
                            ? Number(e.index) : -1));
                      }
                    } else {
                      baselineReady = false;
                    }
                  } catch (e) {
                    // No trustworthy baseline: watcher must not treat
                    // pre-existing errors as new (first poll sets baseline).
                    baselineReady = false;
                  }
                  if (watcherTranscriptPath && fs.existsSync(watcherTranscriptPath)) {
                    try { baselineTranscriptSize = fs.statSync(watcherTranscriptPath).size; } catch (e) {}
                  }
                }
                await daemonBridge.sendPrompt(cid, promptText, plannerConfig);
                if (reverseFallbackEligible) {
                  // Fire-and-forget: 200 already means agy accepted the prompt;
                  // a quota error may only appear in the trajectory later.
                  watchAsyncDaemonQuota({
                    cid,
                    baselineMaxErrorIdx,
                    baselineReady,
                    baselineTranscriptSize,
                    transcriptPath: watcherTranscriptPath,
                    attemptFreeLlm
                  }).catch((err) => console.warn('[free-llm] async quota watcher failed:', err?.message || err));
                }
                sendJson(res, 200, { ok: true, bridge: 'daemon', session: resolvedSession, cid, model: data.model, preferFreeLlm, ...freeLlmResponseMeta });
              } catch (err) {
                if (isQuotaErrorText(err?.message)) {
                  if (!freeAttempt && !isSlashCommandText(text) && classifyFreeLlmRequest(text) !== 'sensitive') {
                    const reverseAttempt = await attemptFreeLlm({ reverseFallback: true });
                    if (reverseAttempt.ok) {
                      const { entry, storageError, freeMeta } = reverseAttempt;
                      const [userTurn, assistantTurn] = freeHistoryToTurns([entry]);
                      sendJson(res, 200, {
                        ok: true,
                        bridge: 'free-llm',
                        session: resolvedSession,
                        cid,
                        preferFreeLlm,
                        responseText: entry.responseText,
                        userTurn,
                        turn: assistantTurn,
                        fallbackFrom: 'agy_quota',
                        freeLlm: { ...freeMeta(entry), reverseFallback: true, storageError }
                      });
                      return;
                    }
                    sendJson(res, 429, {
                      ok: false,
                      error: 'agy 쿼터/레이트리밋으로 무료 LLM 역방향 폴백을 시도했으나 함께 실패했습니다. 잠시 후 다시 시도하세요.',
                      code: 'quota_or_rate_limit',
                      session: resolvedSession,
                      cid,
                      preferFreeLlm,
                      freeLlm: reverseAttempt.freeMeta(reverseAttempt.entry)
                    });
                    return;
                  }
                  sendJson(res, 429, {
                    ok: false,
                    error: freeAttempt
                      ? '무료 LLM과 agy 모두 쿼터/레이트리밋으로 처리하지 못했습니다. 잠시 후 다시 시도하세요.'
                      : 'agy 쿼터/레이트리밋으로 처리하지 못했습니다. 잠시 후 다시 시도하세요.',
                    code: 'quota_or_rate_limit',
                    session: resolvedSession,
                    cid,
                    preferFreeLlm,
                    ...freeLlmResponseMeta
                  });
                  return;
                }
                sendError(res, 503, err.message);
              }
              return;
            }

            // Claude Code, Codex and plain shells still live in tmux.
            tmuxSender(resolvedSession, promptText, cid);
            sendJson(res, 200, { ok: true, bridge: 'tmux', session: resolvedSession, cid, preferFreeLlm, ...freeLlmResponseMeta });
          } catch (err) {
            sendError(res, 400, err.message);
          }
        });
        return;
      }

      // 5.05 POST /api/respond-question — respond to interactive ask_question prompt
      if (req.method === 'POST' && pathname === '/api/respond-question') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 1024 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const rawId = data.cid || (data.session && (data.session.startsWith('rc_') || data.session.startsWith('agy_'))
              ? data.session.replace(/^(rc_|agy_)/, '')
              : '');
            const fullCid = (rawId && rawId.length > 10) ? rawId : findFullCidByPrefix(rawId);
            const cid = fullCid || data.cid;

            if (!cid || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(cid)) {
              sendError(res, 400, 'Valid conversation CID is required');
              return;
            }

            const responses = Array.isArray(data.responses) ? data.responses : [];
            const stepIndex = typeof data.stepIndex === 'number' ? data.stepIndex : null;
            const cancelled = !!data.cancelled;

            const result = await daemonBridge.respondToInteraction(cid, responses, stepIndex, cancelled);
            if (result && result.error) {
              const errMsg = typeof result.error === 'object' ? JSON.stringify(result.error) : String(result.error);
              sendError(res, 500, errMsg);
              return;
            }
            sendJson(res, 200, { ok: true, cid, result });
          } catch (err) {
            console.error('Respond question error:', err);
            sendError(res, 500, err.message);
          }
        });
        return;
      }

      // 5.06 GET /api/changelog — return session manager changelog & synced agy version info
      if (req.method === 'GET' && pathname === '/api/changelog') {
        try {
          const pkgPath = path.join(__dirname, 'package.json');
          const pkg = JSON.parse(await fs.promises.readFile(pkgPath, 'utf8'));
          const smVer = pkg.version || '1.3.52';

          const statePath = path.join(__dirname, '.agy_synced_version');
          let agyVer = '1.5.18';
          try {
            if (fs.existsSync(statePath)) {
              agyVer = (await fs.promises.readFile(statePath, 'utf8')).trim() || agyVer;
            }
          } catch (_) {}

          const changelogPath = path.join(__dirname, 'CHANGELOG.md');
          let changelogText = '';
          if (fs.existsSync(changelogPath)) {
            changelogText = await fs.promises.readFile(changelogPath, 'utf8');
          }

          sendJson(res, 200, {
            ok: true,
            version: smVer,
            syncedAgyVersion: agyVer,
            changelog: changelogText
          });
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 5.1 POST /api/new — start a new Antigravity conversation inside the daemon
      if (req.method === 'POST' && pathname === '/api/new') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 1024 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const text = typeof data.text === 'string' ? data.text.trim() : '';
            if (!text) {
              sendError(res, 400, 'Missing text');
              return;
            }
            const override = readGlobalModelOverride();
            const result = await daemonBridge.newConversation(
              text,
              data.title,
              data.model || override?.modelId || 'gemini-4-hydrogen-medium'
            );
            sendJson(res, 200, { ok: true, bridge: 'daemon', result });
          } catch (err) {
            sendError(res, 503, err.message);
          }
        });
        return;
      }

      // 5.2 POST /api/delete — permanently delete a daemon conversation
      if (req.method === 'POST' && pathname === '/api/delete') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const cid = String(JSON.parse(body || '{}').cid || '');
            if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(cid)) {
              sendError(res, 400, 'Missing full conversation id');
              return;
            }
            // The daemon delete is what removes it from the dashboard; only then
            // clear leftover files the session list is built from.
            try {
              await daemonBridge.deleteConversation(cid);
            } catch (daemonErr) {
              const em = String(daemonErr && daemonErr.message || '');
              if (!/not found|does not exist|unknown conversation/i.test(em)) {
                throw daemonErr;
              }
            }
            execFileSync('python3', [path.join(__dirname, 'delete-session.py'), cid], { timeout: 10000 });
            sendJson(res, 200, { ok: true, cid });
          } catch (err) {
            sendError(res, 503, err.message);
          }
        });
        return;
      }

      // 5.3 POST /api/rename — rename an Antigravity conversation title or tmux session
      if (req.method === 'POST' && pathname === '/api/rename') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const cid = typeof data.cid === 'string' ? data.cid.trim() : '';
            const session = typeof data.session === 'string' ? data.session.trim() : '';
            const newTitle = typeof data.title === 'string' ? data.title.trim() : (typeof data.newName === 'string' ? data.newName.trim() : '');

            if (!newTitle) {
              sendError(res, 400, 'Title cannot be empty');
              return;
            }
            if (hasControlChars(cid) || hasControlChars(session) || hasControlChars(newTitle)) {
              sendError(res, 400, 'Invalid rename parameter');
              return;
            }
            if (newTitle.length > 120) {
              sendError(res, 400, 'Title cannot exceed 120 characters');
              return;
            }

            // Case A: Antigravity Session with full or prefix cid
            if (cid) {
              const fullCid = (cid.length > 10) ? cid : findFullCidByPrefix(cid);
              if (!fullCid || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(fullCid)) {
                sendError(res, 400, 'Invalid conversation id');
                return;
              }
              execFileSync('python3', [path.join(__dirname, 'rename-session.py'), fullCid, newTitle], {
                timeout: 5000,
                stdio: ['ignore', 'pipe', 'ignore']
              });
              sendJson(res, 200, { ok: true, type: 'agy', cid: fullCid, title: newTitle });
              return;
            }

            // Case B: Tmux Session renaming
            if (session) {
              if (!/^[a-zA-Z0-9_\-]+$/.test(session)) {
                sendError(res, 400, 'Invalid source session name format');
                return;
              }
              if (!/^[a-zA-Z0-9_\-]+$/.test(newTitle)) {
                sendError(res, 400, 'Tmux session name must only contain alphanumeric, underscore, or dash characters');
                return;
              }
              execFileSync('tmux', ['rename-session', '-t', session, newTitle], {
                timeout: 3000,
                stdio: ['ignore', 'pipe', 'ignore']
              });
              sendJson(res, 200, { ok: true, type: 'tmux', oldSession: session, session: newTitle, title: newTitle });
              return;
            }

            sendError(res, 400, 'Missing cid or session parameter');
          } catch (err) {
            console.error('Rename error:', err);
            sendError(res, 500, err.message);
          }
        });
        return;
      }

      // 5.4 GET /api/automations — list scheduled cron jobs and always-on services
      if (req.method === 'GET' && pathname === '/api/automations') {
        try {
          const data = getAutomationsData();
          sendJson(res, 200, { ok: true, ...data, timestamp: Date.now() });
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 5.5 GET /api/automations/log — view recent log lines of an automation job
      if (req.method === 'GET' && pathname === '/api/automations/log') {
        try {
          const logPath = urlObj.searchParams.get('file');
          if (!logPath) {
            sendError(res, 400, 'Missing file parameter');
            return;
          }
          const resolvedPath = path.resolve(logPath);
          const homeDir = os.homedir();
          if (!resolvedPath.startsWith(homeDir + path.sep) && resolvedPath !== homeDir) {
            sendError(res, 403, 'Access denied: Path is outside user home');
            return;
          }
          const baseName = path.basename(resolvedPath).toLowerCase();
          if (baseName.includes('.env') || baseName.includes('id_rsa') || baseName.includes('credential')) {
            sendError(res, 403, 'Access denied: Sensitive file');
            return;
          }
          if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
            sendError(res, 404, 'Log file not found');
            return;
          }

          let realPath;
          try {
            realPath = fs.realpathSync(resolvedPath);
          } catch (e) {
            sendError(res, 400, 'Unable to resolve file path');
            return;
          }
          if (!realPath.startsWith(homeDir + path.sep) && realPath !== homeDir) {
            sendError(res, 403, 'Access denied: Symlink target outside user home');
            return;
          }
          const realBaseName = path.basename(realPath).toLowerCase();
          if (realBaseName.includes('.env') || realBaseName.includes('id_rsa') || realBaseName.includes('credential')) {
            sendError(res, 403, 'Access denied: Sensitive file target');
            return;
          }

          // Read last 16KB of log file
          const fd = fs.openSync(realPath, 'r');
          const st = fs.fstatSync(fd);
          const readSize = Math.min(st.size, 16 * 1024);
          const buffer = Buffer.alloc(readSize);
          fs.readSync(fd, buffer, 0, readSize, Math.max(0, st.size - readSize));
          fs.closeSync(fd);

          const content = buffer.toString('utf-8');
          sendJson(res, 200, { ok: true, file: realPath, content, size: st.size, mtime: st.mtimeMs });
        } catch (err) {
          sendError(res, 500, err.message);
        }
        return;
      }

      // 5.6 POST /api/automations/run-now — trigger an automation script immediately
      if (req.method === 'POST' && pathname === '/api/automations/run-now') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
          if (body.length > 16 * 1024) req.destroy();
        });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const scriptPath = typeof data.script === 'string' ? data.script.trim() : '';
            if (!scriptPath) {
              sendError(res, 400, 'Missing script parameter');
              return;
            }

            const resolvedScript = path.resolve(scriptPath);
            const homeDir = os.homedir();
            // Security: Only allow executing python scripts under ~/scripts/ or ~/projects/
            if (!resolvedScript.startsWith(homeDir + path.sep) || (!resolvedScript.includes('/scripts/') && !resolvedScript.includes('/projects/'))) {
              sendError(res, 403, 'Access denied: Script path not permitted');
              return;
            }
            if (!resolvedScript.endsWith('.py')) {
              sendError(res, 400, 'Only python scripts (.py) are permitted');
              return;
            }
            if (!fs.existsSync(resolvedScript)) {
              sendError(res, 404, 'Target script does not exist');
              return;
            }

            let realScript;
            try {
              realScript = fs.realpathSync(resolvedScript);
            } catch (e) {
              sendError(res, 400, 'Unable to resolve script path');
              return;
            }
            if (!realScript.startsWith(homeDir + path.sep) || (!realScript.includes('/scripts/') && !realScript.includes('/projects/'))) {
              sendError(res, 403, 'Access denied: Script symlink target not permitted');
              return;
            }

            // Spawn python3 process in background safely without shell
            const child = spawn('/usr/bin/python3', [realScript], {
              detached: true,
              stdio: 'ignore',
              cwd: path.dirname(realScript)
            });
            child.unref();

            sendJson(res, 200, { ok: true, script: realScript, pid: child.pid });
          } catch (err) {
            sendError(res, 500, err.message);
          }
        });
        return;
      }

      // 6. Uploaded files serving (/uploads/*)
      if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/uploads/')) {
        const safeFile = path.basename(pathname);
        const targetPath = path.join(uploadsDir, safeFile);
        if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
          const ext = path.extname(targetPath).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'public, max-age=86400',
            'Access-Control-Allow-Origin': '*',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
            'X-Content-Type-Options': 'nosniff'
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(targetPath).pipe(res);
          return;
        }
        sendError(res, 404, 'Attachment Not Found');
        return;
      }

      // 7. Static file serving (public/)
      if (req.method === 'GET' || req.method === 'HEAD') {
        let filePath = path.join(publicDir, pathname === '/' ? 'index.html' : pathname);
        // Normalize path and prevent directory traversal
        const normalized = path.normalize(filePath);
        if (!normalized.startsWith(publicDir)) {
          sendError(res, 403, 'Forbidden');
          return;
        }

        if (fs.existsSync(normalized) && fs.statSync(normalized).isFile()) {
          const ext = path.extname(normalized).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const staticHeaders = {
            'Content-Type': mime,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            'Access-Control-Allow-Origin': '*'
          };
          // agy v1.6.1: HTML 문서에 img-src CSP를 걸어 비루프백 http:// 평문 이미지를 차단한다.
          if (ext === '.html' || ext === '.htm') {
            staticHeaders['Content-Security-Policy'] =
              "img-src 'self' https: data: blob: http://localhost:* http://*.localhost:* http://127.0.0.1:*";
          }
          res.writeHead(200, staticHeaders);
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(normalized).pipe(res);
          return;
        }

        // Fallback for single-page app
        const fallback = path.join(publicDir, 'index.html');
        if (fs.existsSync(fallback)) {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            // agy v1.6.1: img-src CSP (위 정적 HTML 응답과 동일)
            'Content-Security-Policy':
              "img-src 'self' https: data: blob: http://localhost:* http://*.localhost:* http://127.0.0.1:*"
          });
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(fallback).pipe(res);
          return;
        }

        sendError(res, 404, 'Not Found');
        return;
      }

      sendError(res, 405, 'Method Not Allowed');
    } catch (err) {
      console.error('Unhandled server error:', err);
      sendError(res, 500, 'Internal Server Error');
    }
  });

  let snapshotTimer = null;
  let snapshotRunning = false;
  if (process.env.SM_DISABLE_TELEMETRY_TIMER !== '1') {
    const runSnapshotJob = () => {
      if (snapshotRunning) return;
      snapshotRunning = true;
      execFileAsync('/usr/bin/python3', [TELEMETRY_COLLECTOR_PY, '--snapshot'], {
        timeout: 20000
      }).catch((err) => {
        console.error('Telemetry snapshot failed:', err?.message || err);
      }).finally(() => {
        snapshotRunning = false;
      });
    };
    snapshotTimer = setInterval(runSnapshotJob, 60 * 1000);
    if (typeof snapshotTimer.unref === 'function') snapshotTimer.unref();
    server.on('close', () => {
      if (snapshotTimer) clearInterval(snapshotTimer);
    });
  }

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      console.log(`🚀 Session Manager Web Server listening on http://${host}:${port}`);
      resolve(server);
    });
  });
}

// Auto-start if run directly
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT || 8789;
  const host = process.env.BIND_HOST || '0.0.0.0';

  createServer({ port, bindHost: host }).catch(err => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
