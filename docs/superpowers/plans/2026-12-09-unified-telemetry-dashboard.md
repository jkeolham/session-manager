# Unified Telemetry Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 기존 `session-manager` (포트 `8789`) 홈 화면에 대시보드 진입 버튼을 추가하고, 전체 AI 세션(agy 메인·가족·Claude Code·Codex)의 토큰·컨텍스트·메모리 점유, N100 머신 건강상태, 연결된 API·MCP·유료 모델 쿼터, **무료 LLM 풀(Gemini·Groq·OpenRouter·NVIDIA NIM) 사용량·잔여량 및 카카오 자비스 일일 쿼터**, 협업 외부 AI·`IMC` 채널을 4초 주기 실시간 + 24시간 추이 차트로 관제하는 통합 웹 대시보드를 구현한다.

**Architecture:** `llm_fallback.py`가 무료 LLM 호출 시 토큰·`x-ratelimit-*` 헤더를 `~/.config/jarvis-llm/usage.jsonl`에 비과금 기록하고, `server.mjs`가 60초 주기 백그라운드 타이머로 `telemetry_collector.py --snapshot`을 실행해 `data/telemetry.db`에 24시간 롤링 시계열을 저장한다. `GET /api/dashboard` 요청 시 3초 TTL 캐시(무료 LLM 원격 비과금 프로브는 별도 60초 TTL 캐시)로 `telemetry_collector.py --live`와 `/api/usage` 유료 쿼터를 병합 반환하며, 프론트엔드는 `public/dashboard.js`·`public/dashboard.css`에서 인라인 SVG 차트와 반응형 6단 그리드로 렌더링한다.

**Tech Stack:** Node.js (내장 `http`, `child_process`), Python 3 (표준 라이브러리 `sqlite3`, `json`, `os`, `glob`, `socket`, `subprocess`, `urllib`), Vanilla JS/CSS + Inline SVG, SQLite.

**Spec:** [2026-12-09-unified-telemetry-dashboard-design.md](file:///home/ttolmany/.local/share/session-manager/docs/superpowers/specs/2026-12-09-unified-telemetry-dashboard-design.md)

## Global Constraints

- 기존 `package.json` 런타임 의존성(`dompurify`, `katex`, `marked`) 외에 추가 npm 패키지나 별도 상주 데몬 프로세스를 두지 않는다.
- 접근 권한 `600` 파일(`~/.config/jarvis-llm/free_keys.env`, OAuth 토큰 등), API 키 원문/일부, 텔레그램 Chat ID, 대화/`IMC` 본문 원문은 절대 수집·캐싱·노출하지 않는다(키 존재 여부·모델명·수치·상태 메타데이터만 반환).
- 토큰을 소모하는 무료 LLM 추론 테스트 호출(`generateContent` / `chat/completions`)은 대시보드 프로브에서 절대 수행하지 않는다(비과금 `/models` 및 OpenRouter `/api/v1/key`만 60초 TTL 캐시 조회).
- 안전한 관제(모니터링·차트·헬스체크·세션 채팅 이동) 위주로 구성하며, 임의의 서비스 재시작/세션 강제 종료 버튼은 넣지 않는다.
- `IMC` 명칭 통합 원칙을 준수한다(UI/문서 표기는 `IMC`, 실제 경로 `/home/ttolmany/gdrive/IMCv2/outbox/{sender}/` 유지).
- 배포/커밋/서비스 재기동 전 `npm test` 100% 통과 및 감사 세션(`0627caa5-1a0c-43ec-a254-75f5a7e4576b`) 최종 승인을 필수로 거친다.

## Review Focus

- **대용량/손상 JSONL 내성**: 10MB+ `transcript.jsonl` 또는 `usage.jsonl` 증분 파싱 중 불완전한 마지막 줄이나 깨진 JSON 라인이 있어도 예외로 중단되지 않고 해당 라인만 건너뛰어야 한다.
- **파일 교체/축소 시 오프셋 초기화**: `transcript.jsonl`이 재생성되거나 크기가 `offset`보다 작아지면 캐시된 `offset`을 `0`으로 리셋해 처음부터 안전하게 재집계해야 한다.
- **무료 LLM 프로브 TTL 보호 및 키 비노출**: 4초 폴링 시 외부 API(`/models`, OpenRouter `/key`)를 매번 치지 않고 60초 TTL 캐시를 사용하며, 오류 메시지에도 `free_keys.env` 키 문자열이 절대 포함되지 않아야 한다.
- **부분 수집 실패 격리(Graceful Degradation)**: `systemctl --user`, 외부 포트(`8787`, `8788`, `8791`), OpenRouter/Groq 프로브가 타임아웃 나도 `errors[]`에만 기록하고 나머지 섹션은 정상 반환해야 한다.
- **`llm_fallback.py` 기존 테스트 호환성 & 비차단 로깅**: `_call_gemini`/`_call_openai_compat`를 문자열 반환으로 mock하는 기존 `test_llm_fallback.py` 테스트가 그대로 통과해야 하며, `usage.jsonl` 쓰기 권한/디스크 오류가 나도 본 LLM 호출은 실패하지 않아야 한다.

---

### Task 1: `llm_fallback.py` 무료 LLM 사용량·헤더 계측 로거 추가

**Files:**
- Modify: `/home/ttolmany/scripts/reservation-monitor/llm_fallback.py`
- Modify: `/home/ttolmany/scripts/reservation-monitor/test_llm_fallback.py`

**Interfaces:**
- Produces in `llm_fallback.py`:
  - `DEFAULT_USAGE_LOG_PATH = Path.home() / ".config" / "jarvis-llm" / "usage.jsonl"`
  - `extract_ratelimit_headers(headers) -> dict`
  - `append_usage_event(event: dict, usage_log_path: Optional[Path] = None) -> None` (non-fatal)
  - `generate_text(prompt, timeout=30, env_path=None, usage_log_path=None) -> Tuple[Optional[str], Optional[str], List[str]]` (하위 호환 유지; `_call_*`가 `str` 또는 `(str, dict)` 반환 모두 수용하거나 thread-local/ctx 메타데이터로 토큰·헤더 캡처)

- [ ] **Step 1: Write failing tests in `test_llm_fallback.py`**

Add tests checking:
1. Successful provider call appends a valid JSON line to `usage_log_path` with `provider`, `model`, `ok=True`, `inputTokens`, `outputTokens`, `rateLimit`.
2. HTTP 429 error appends `ok=False`, `httpStatus=429`, `rateLimit` headers to `usage_log_path` before falling back.
3. Unwritable `usage_log_path` does NOT break `generate_text()` return value (non-fatal).
4. Existing `test_llm_fallback.py` tests where `_call_gemini`/`_call_openai_compat` return plain `str` still pass unchanged.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/ttolmany/scripts/reservation-monitor && python3 -m unittest test_llm_fallback.py -v`
Expected: FAIL because `usage_log_path` parameter / `append_usage_event` does not exist yet.

- [ ] **Step 3: Implement usage/header logging in `llm_fallback.py`**

- Add `_post_json_with_headers(url, payload, headers, timeout) -> Tuple[dict, dict]` and keep `_post_json(...)` delegating for compatibility.
- Capture `usageMetadata` (Gemini: `promptTokenCount`, `candidatesTokenCount`, `totalTokenCount`) and OpenAI-compat `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`) plus `x-ratelimit-*` response headers (both on `200` and `HTTPError.headers`) into a lightweight context dict passed or stored per-call, while keeping `_call_gemini` and `_call_openai_compat` returning `str` so existing tests patching them work without changes.
- Append 1 JSON line per provider attempt to `usage_log_path` (default `~/.config/jarvis-llm/usage.jsonl`, wrapped in `try/except Exception` so logging never breaks LLM calls).

- [ ] **Step 4: Run test suite to verify it passes**

Run: `cd /home/ttolmany/scripts/reservation-monitor && python3 -m unittest test_llm_fallback.py -v`
Expected: PASS (all existing 7 tests + new usage logging tests).

---

### Task 2: Python 증분 텔레메트리 수집기, 무료 LLM 프로브 및 24시간 SQLite 링버퍼 (`telemetry_collector.py`)

**Files:**
- Create: `/home/ttolmany/.local/share/session-manager/telemetry_collector.py`
- Test: `/home/ttolmany/.local/share/session-manager/test/test-telemetry-collector.py`

**Interfaces:**
- Produces CLI:
  - `python3 telemetry_collector.py --live --range <1h|6h|24h> [--refresh-probes]` -> stdout JSON (`generatedAt`, `kpis`, `history`, `sessions`, `system`, `integrations`, `errors`)
  - `python3 telemetry_collector.py --snapshot` -> records 1 row each into `system_metrics`, `token_metrics`, `free_llm_metrics` in `data/telemetry.db` and prunes rows older than 86400s.
- Produces functions (unit-testable with custom paths):
  - `parse_agy_transcript_incremental(path, cache_entry) -> (updated_entry, metrics)`
  - `parse_claude_jsonl_incremental(path, cache_entry) -> (updated_entry, metrics)`
  - `parse_codex_jsonl_incremental(path, cache_entry) -> (updated_entry, metrics)`
  - `collect_free_llm_status(env_path, usage_log_path, probe_cache_path, casual_quota_path, refresh_probes=False, http_get_fn=None) -> dict`
  - `record_snapshot(db_path, now_ts, system_row, token_row, free_llm_row=None)`
  - `query_history(db_path, range_key, now_ts) -> {"system": [...], "tokens": [...], "freeLlm": [...]}`

- [ ] **Step 1: Write the failing unit tests** (`test/test-telemetry-collector.py`)

Write tests covering:
1. `test_incremental_agy_transcript_and_truncation_reset`: incremental offset tailing, broken trailing JSON line tolerance, file truncation offset reset.
2. `test_claude_and_codex_parsers`: token usage and `model_context_window` extraction.
3. `test_free_llm_status_aggregation_and_secret_redaction`:
   - Reads mock `free_keys.env` (`USE_FREE_LLM=true`, keys `SECRET_KEY_VALUE_DO_NOT_LEAK`), mock `usage.jsonl` (today KST calls/tokens + Groq `x-ratelimit-*` headers + 429 timestamp), mock `casual_quota.json`, and mocked `http_get_fn` (returning OpenRouter `/api/v1/key` payload and `/models` 200 OK).
   - Verifies 60s probe cache skips duplicate `http_get_fn` calls when `refresh_probes=False`, refreshes when `refresh_probes=True`.
   - Asserts serialized JSON output NEVER contains any API key string (`SECRET_KEY_VALUE_DO_NOT_LEAK`).
4. `test_snapshot_retention_24h`: verifies `system_metrics`, `token_metrics`, and `free_llm_metrics` prune rows older than 86400s.

- [ ] **Step 2: Run test to verify it fails**

Run: `python3 /home/ttolmany/.local/share/session-manager/test/test-telemetry-collector.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'telemetry_collector'`

- [ ] **Step 3: Implement `telemetry_collector.py`**

Implement:
- Incremental JSONL parsers with `st_ino`, `st_size`, `byte_offset`, and malformed line skipping.
- `collect_sessions()` for `agy` main, `~/family-env` family daemon, Claude Code, Codex, and `ps` RSS/disk MB mapping.
- `collect_system_health()` for `/proc/stat` CPU %, `/proc/loadavg`, `/proc/meminfo`, `/sys/class/thermal` (`x86_pkg_temp`), `df -k` + `rclone` mount check, `ps` Top 10 RSS, and `systemctl --user` service status.
- `collect_free_llm_status()` reading `free_keys.env` in memory only (never outputting key values), querying non-inference probes (`OpenRouter /api/v1/key`, `Gemini/Groq/NIM /models`) with 60s TTL cache (`data/free_llm_probe_cache.json`), aggregating `usage.jsonl` KST daily stats & header limits, and reading `casual_quota.json`.
- `collect_integrations()` for MCP dirs (`~/.gemini/antigravity-cli/mcp`), `rag-mcp(:8791)`, `voice-server(:8787)`, `voice-server-agy(:8788)`, `codex-session-bridge`, `IMCv2/outbox/{sender}` recent mtime/count (metadata only), and `Tailscale`/`rclone`.
- `record_snapshot()` & `query_history()` in `data/telemetry.db`.

- [ ] **Step 4: Run unit tests and live smoke check**

Run: `python3 /home/ttolmany/.local/share/session-manager/test/test-telemetry-collector.py -v`
Run: `python3 /home/ttolmany/.local/share/session-manager/telemetry_collector.py --live --range 24h | head -c 600`
Expected: All unit tests PASS, live JSON prints cleanly with `freeLlm` and zero secrets.

- [ ] **Step 5: Commit**

```bash
cd /home/ttolmany/.local/share/session-manager
git add telemetry_collector.py test/test-telemetry-collector.py
git commit -m "feat: add incremental telemetry collector with free LLM quota tracking"
```

---

### Task 3: Node.js 대시보드 API, 3초 캐시 및 60초 스냅샷 스케줄러 (`server.mjs`)

**Files:**
- Modify: `/home/ttolmany/.local/share/session-manager/server.mjs`
- Test: `/home/ttolmany/.local/share/session-manager/test/test-dashboard-api.mjs`

**Interfaces:**
- Consumes: `telemetry_collector.py` (`--live --range ...`, `--live --range ... --refresh-probes`, `--snapshot`), `daemonBridge.request('GET', '/usage')`
- Produces HTTP endpoints:
  - `GET /api/dashboard?range=1h|6h|24h` -> `200 OK` JSON (3s TTL cache + merged `integrations.quotas`)
  - `POST /api/dashboard/refresh` -> `200 OK` JSON (2s cooldown; invalidates 3s cache and invokes `--refresh-probes`)

- [ ] **Step 1: Write the failing API test** (`test/test-dashboard-api.mjs`)

Test against an ephemeral HTTP server or `server.mjs` helper verifying:
1. `GET /api/dashboard?range=1h` returns `200` with `kpis`, `history`, `sessions`, `system`, `integrations.freeLlm`, `integrations.quotas`, `errors`.
2. Rapid second `GET /api/dashboard?range=1h` within 3s returns cached snapshot (`cached: true` / identical `generatedAt`).
3. `POST /api/dashboard/refresh` invalidates cache and refreshes; immediate second `POST /api/dashboard/refresh` within 2s returns `429` with `{ error, cooldown: true }`.
4. Response JSON contains no secret env key patterns (`AIza`, `gsk_`, `sk-or-`, `nvapi-`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node /home/ttolmany/.local/share/session-manager/test/test-dashboard-api.mjs`
Expected: FAIL with 404 or missing endpoint.

- [ ] **Step 3: Implement dashboard endpoints and 60s snapshot scheduler in `server.mjs`**

- Add `getDashboardData(range, { forceRefresh })` with 3s TTL cache, in-flight promise deduplication, 2s refresh cooldown, and `/api/usage` quota merge.
- Register `GET /api/dashboard` and `POST /api/dashboard/refresh`.
- Run `telemetry_collector.py --snapshot` every 60s when `server.listen` starts (guarded against overlapping executions and skipped under test flag `SM_DISABLE_TELEMETRY_TIMER=1`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node /home/ttolmany/.local/share/session-manager/test/test-dashboard-api.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
cd /home/ttolmany/.local/share/session-manager
git add server.mjs test/test-dashboard-api.mjs
git commit -m "feat: add /api/dashboard routes, TTL cache, and 60s snapshot timer"
```

---

### Task 4: 프론트엔드 대시보드 UI/UX & 무료 LLM 패널 (`public/dashboard.js`, `public/dashboard.css`, `index.html`, `mobile.js`, `sw.js`)

**Files:**
- Create: `/home/ttolmany/.local/share/session-manager/public/dashboard.js`
- Create: `/home/ttolmany/.local/share/session-manager/public/dashboard.css`
- Modify: `/home/ttolmany/.local/share/session-manager/public/index.html`
- Modify: `/home/ttolmany/.local/share/session-manager/public/mobile.js`
- Modify: `/home/ttolmany/.local/share/session-manager/public/sw.js`
- Modify: `/home/ttolmany/.local/share/session-manager/test/test-mobile-ui-assets.js`

**Interfaces:**
- Consumes: `GET /api/dashboard?range=...`, `POST /api/dashboard/refresh`
- Exposes `window.SessionManagerDashboard = { openDashboard, closeDashboard, isOpen }`; `mobile.js` wires `#btn-open-dashboard` -> `openDashboard()`, and `#btn-home` / `selectSession()` -> `closeDashboard()`.

- [ ] **Step 1: Add failing asset checks in `test/test-mobile-ui-assets.js`**

Assert `public/index.html` includes `id="btn-open-dashboard"`, `id="dashboard-view"`, `dashboard.css`, `dashboard.js`, and `public/sw.js` includes `/dashboard.css` and `/dashboard.js`.

- [ ] **Step 2: Run asset test to verify it fails**

Run: `node /home/ttolmany/.local/share/session-manager/test/test-mobile-ui-assets.js`
Expected: FAIL on missing dashboard assets/IDs.

- [ ] **Step 3: Implement `public/dashboard.css` and `public/dashboard.js`**

- Responsive 6-section layout matching Session Manager dark theme:
  1. KPI summary bar (5 cards: sessions, session tokens, CPU/Temp, RAM, Free LLM pool readiness & today calls)
  2. Inline SVG 24h charts (`1h | 6h | 24h` tabs): System CPU/RAM + Token/Free-LLM trends
  3. All Sessions panel (`전체 | agy | 가족 | Claude | Codex` tabs, sort/search, context window bars, click `agy` row to open chat via `selectSession`)
  4. **Free LLM Usage & Quota + Paid Model Quotas panel**: `USE_FREE_LLM` badge, fallback chain `Gemini → Groq → OpenRouter → NVIDIA NIM`, 4 provider cards with `실측 / 헤더 / 로컬추정` source badges & remaining bars, Kakao Jarvis daily casual quota (`used / 10`), and Antigravity `/api/usage` paid quotas
  5. N100 Machine Health (Load, Swap, Disk/Mounts, `systemd --user` badges, Top RSS processes)
  6. APIs, MCPs (`rag-mcp`, `law-apt`, `retail`, `sm-bridge`), External AIs (`voice-server`, `voice-server-agy`, `codex-session-bridge`), `IMC` channels, and Infra (`Tailscale`, `rclone`)
- 4s auto-refresh timer active ONLY while `#dashboard-view` is open; stops immediately on `closeDashboard()`.
- Graceful `errors[]` banner when partial sections fail.

- [ ] **Step 4: Wire HTML, `mobile.js`, and `sw.js`**

- Add `📊 통합 관제 대시보드` button in `#empty-state` and `#dashboard-view` mount point in `public/index.html`.
- Update `public/mobile.js` event handlers and `public/sw.js` (`CACHE_NAME` bump + static assets).

- [ ] **Step 5: Run UI asset tests & commit**

Run: `node /home/ttolmany/.local/share/session-manager/test/test-mobile-ui-assets.js`
Expected: PASS

```bash
cd /home/ttolmany/.local/share/session-manager
git add public/dashboard.js public/dashboard.css public/index.html public/mobile.js public/sw.js test/test-mobile-ui-assets.js
git commit -m "feat: add unified telemetry dashboard UI with free LLM quota panel"
```

---

### Task 5: 전체 테스트 스위트 통합 검증 및 감사 세션 리뷰 요청

**Files:**
- Modify: `/home/ttolmany/.local/share/session-manager/package.json` (`scripts.test`)

- [ ] **Step 1: Register new tests in `package.json`**

Add `node test/test-dashboard-api.mjs` and `python3 test/test-telemetry-collector.py` to `scripts.test` in `package.json`.

- [ ] **Step 2: Run full test suites (`session-manager` + `reservation-monitor`)**

Run: `cd /home/ttolmany/.local/share/session-manager && npm test`
Run: `cd /home/ttolmany/scripts/reservation-monitor && python3 -m unittest test_llm_fallback.py -v`
Expected: 100% PASS on all suites.

- [ ] **Step 3: Commit `package.json` and update `CHANGELOG.md` / version**

```bash
cd /home/ttolmany/.local/share/session-manager
git add package.json
git commit -m "test: include telemetry collector and dashboard API tests in npm test"
```

- [ ] **Step 4: Request Pre-Deployment Audit Review (`0627caa5-1a0c-43ec-a254-75f5a7e4576b`)**

Send full change summary, diff stats, and test outputs for both `session-manager` and `reservation-monitor/llm_fallback.py` to audit session `0627caa5-1a0c-43ec-a254-75f5a7e4576b` via `send_message`. Wait for `[최종 승인]` before restarting `session-manager-web.service`.
