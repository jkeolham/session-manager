import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync, execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import { createRequire } from 'node:module';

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
const FREE_LLM_SYSTEM_DIRECTIVE = '[시스템 지침: 이 세션은 무료 LLM 우선 사용이 설정되어 있습니다. 단순 요약·질의응답·초안 생성은 agy 토큰 대신 /home/ttolmany/scripts/reservation-monitor/llm_fallback.py를, 비민감 파일·로그 읽기·상태 조회 같은 툴 작업은 gemini-cli(/home/ttolmany/.npm-global/bin/gemini, --approval-mode plan, HOME=/tmp/gemini-cli-home, free_keys.env GEMINI_API_KEY)와 2순위 폴백 opencode-ai(/home/ttolmany/.npm-global/bin/opencode, --pure --format json, HOME=/tmp/opencode-cli-home, OPENROUTER_API_KEY)를 우선 호출하여 처리하세요.]';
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
  const publicDir = path.join(__dirname, 'public');
  const uploadsDir = path.join(__dirname, 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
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
            const prefs = readSessionFreeLlmPrefs();
            if (preferFreeLlm) {
              prefs[key] = true;
            } else {
              delete prefs[key];
            }
            writeSessionFreeLlmPrefs(prefs);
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
        let targetPath = rawPath.trim();
        if (targetPath.startsWith('file://')) {
          targetPath = targetPath.slice(7);
        }
        try {
          targetPath = decodeURIComponent(targetPath);
        } catch (e) {
          // fallback to original targetPath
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
          /\.zsh_history$/i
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

        const freeLlmPrefs = readSessionFreeLlmPrefs();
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

function readSessionFreeLlmPrefs() {
  try {
    if (fs.existsSync(SESSION_FREE_LLM_PREFS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SESSION_FREE_LLM_PREFS_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {}
  return {};
}

function writeSessionFreeLlmPrefs(prefs) {
  fs.mkdirSync(path.dirname(SESSION_FREE_LLM_PREFS_PATH), { recursive: true });
  const tmpPath = `${SESSION_FREE_LLM_PREFS_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(prefs, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, SESSION_FREE_LLM_PREFS_PATH);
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

function isSessionFreeLlmPreferred(cid, session, prefs = null) {
  const key = resolveSessionPrefKey(cid, session);
  if (!key) return false;
  const map = prefs || readSessionFreeLlmPrefs();
  return map[key] === true;
}

function applyFreeLlmDirective(text, preferFreeLlm) {
  if (!preferFreeLlm || !text) return text;
  if (text.startsWith('/')) return text;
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

        const rawId = cid || (session && (session.startsWith('rc_') || session.startsWith('agy_'))
          ? session.replace(/^(rc_|agy_)/, '')
          : '');
        const resolvedCid = (rawId && rawId.length > 10) ? rawId : (rawId ? findFullCidByPrefix(rawId) : null);

        const tPath = resolveTranscriptPath(cid, session);
        if (tPath && fs.existsSync(tPath)) {
          let parsed = parseTranscriptFile(tPath, limit, before);
          if (resolvedCid && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(resolvedCid)) {
            try {
              const errRes = await daemonBridge.getTrajectoryErrors(resolvedCid);
              if (errRes && Array.isArray(errRes.errors) && errRes.errors.length > 0) {
                parsed = mergeTrajectoryErrors(parsed, errRes.errors, limit, before);
              }
            } catch (e) {}
          }
          if (parsed.turns && parsed.turns.length > 0) {
            const activeModel = resolvedCid ? getSessionActiveModel(resolvedCid) : null;
            sendJson(res, 200, {
              session,
              cid,
              activeModel,
              turns: parsed.turns,
              totalCount: parsed.totalCount,
              hasEarlier: parsed.hasEarlier,
              earliestIndex: parsed.earliestIndex,
              latestIndex: parsed.latestIndex
            });
            return;
          }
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
            terminalOutput: termOutput
          });
          return;
        }

        sendJson(res, 200, {
          session,
          cid,
          turns: [],
          totalCount: 0,
          hasEarlier: false,
          notFound: true
        });
        return;
      }

      // 3. GET /api/stream (Server-Sent Events)
      if (req.method === 'GET' && pathname === '/api/stream') {
        const cid = urlObj.searchParams.get('cid');
        const session = urlObj.searchParams.get('session');

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Access-Control-Allow-Origin': '*'
        });

        const sendEvent = (event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        sendEvent('connected', { cid, session, timestamp: Date.now() });

        // Emit relay-url with canonical dashboard URL for this conversation
        const resolvedCid = (cid && cid.length > 10) ? cid : findFullCidByPrefix(cid || (session ? session.replace(/^(rc_|agy_)/, '') : null));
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

              let base64 = f.data || '';
              if (base64.includes(';base64,')) {
                base64 = base64.split(';base64,')[1];
              }

              const buffer = Buffer.from(base64, 'base64');
              fs.writeFileSync(destPath, buffer);

              savedFiles.push({
                name: origName,
                safeName,
                destPath,
                path: destPath,
                url: `/uploads/${safeName}`,
                size: buffer.length,
                type: f.type || 'application/octet-stream'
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
            const preferFreeLlm = isSessionFreeLlmPreferred(cid, resolvedSession);
            const promptText = applyFreeLlmDirective(text, preferFreeLlm);
            if (cid && /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(cid)) {
              try {
                let plannerConfig = data.plannerConfig || null;
                if (!plannerConfig && data.model) {
                  plannerConfig = {
                    planModel: data.model,
                    requestedModel: { model: data.model }
                  };
                }
                await daemonBridge.sendPrompt(cid, promptText, plannerConfig);
                sendJson(res, 200, { ok: true, bridge: 'daemon', session: resolvedSession, cid, model: data.model, preferFreeLlm });
              } catch (err) {
                sendError(res, 503, err.message);
              }
              return;
            }

            // Claude Code, Codex and plain shells still live in tmux.

            sendTextToTmux(resolvedSession, promptText, cid);
            sendJson(res, 200, { ok: true, bridge: 'tmux', session: resolvedSession, cid, preferFreeLlm });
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
          res.writeHead(200, {
            'Content-Type': mime,
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            'Access-Control-Allow-Origin': '*'
          });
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
            'Expires': '0'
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
