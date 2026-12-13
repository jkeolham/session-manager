# N100 통합 관제 대시보드 설계 스펙 (`Unified Telemetry Dashboard`)

- **작성일**: 2026-12-09 (개정: 2026-12-13 — 무료 LLM 사용량·잔여량 관제 추가)
- **대상 프로젝트**: `session-manager` (`/home/ttolmany/.local/share/session-manager`, 포트 `8789`)
- **연동 스크립트**: `/home/ttolmany/scripts/reservation-monitor/llm_fallback.py` (무료 LLM 사용량·레이트리밋 계측)
- **상태**: 설계 확정 대기 (User Review Gate)

---

## 1. 목적 및 범위 (Scope & Goals)

기존 N100 `Session Manager` 웹앱(포트 `8789`) 내부에 **통합 관제 대시보드 뷰**를 추가하여, N100 호스트에서 동작 중인 모든 AI 세션의 토큰 소비·컨텍스트 크기·메모리 점유 현황, 머신 및 서비스 건강상태, 연결된 API·MCP, **유료 모델 쿼터 및 무료 LLM 풀(Gemini·Groq·OpenRouter·NVIDIA NIM) 사용량·잔여량**, 협업 중인 외부 AI 및 `IMC` 채널 현황을 한눈에 실시간 모니터링할 수 있게 한다.

### 핵심 제약 및 운영 원칙
1. **진입 방식**: 기존 홈 화면(`#empty-state`)에 `📊 통합 관제 대시보드` 진입 버튼을 추가하고, 기존 채팅 및 홈 UX를 훼손하지 않는 독립 뷰(`#dashboard-view`)로 전환한다.
2. **제어 범위**: 안전한 읽기 전용 관제, 수동 새로고침/헬스체크, 클릭 시 해당 `agy` 세션 채팅 이동 위주로 구성한다(임의의 서비스 재시작/세션 강제 종료 버튼은 포함하지 않는다).
3. **무의존성 원칙**: 기존 `package.json`의 런타임 의존성(`dompurify`, `katex`, `marked`) 외에 추가 npm 네이티브 패키지나 별도 상주 데몬 프로세스를 두지 않는다. 백엔드는 Node.js 내장 모듈 + Python 3 표준 라이브러리(`sqlite3`, `json`, `os`, `glob`, `socket`, `subprocess`, `urllib`)로 구현하고, 프론트엔드 차트는 인라인 SVG로 렌더링한다.
4. **보안 및 프라이버시 원칙 (Iron Rule 8 준수)**: 접근 권한 `600` 파일(`~/.config/jarvis-llm/free_keys.env`, OAuth 토큰, `.claude.json` 내 민감 키 등), API 키 원문/일부, 텔레그램 Chat ID, 대화 본문 원문 및 `IMC` 아웃박스 본문은 절대 수집·캐싱·반환하지 않는다. `free_keys.env`는 키 존재 여부(`configured: boolean`), 활성화 여부(`USE_FREE_LLM`), 모델명(`*_MODEL`)만 메모리에서 판별하며 외부 조회 시에도 헤더에만 임시 사용한다.

---

## 2. 시스템 아키텍처 (System Architecture)

```
┌──────────────────────────────────────────────────────────────────────┐
│ Browser / PWA (public/index.html, mobile.js, dashboard.js, .css)    │
│  - #empty-state ("📊 통합 관제 대시보드" 버튼)                        │
│  - #dashboard-view (4초 주기 폴링, 뷰 비활성 시 일시정지)             │
└───────────────────────────┬──────────────────────────────────────────┘
                            │ GET /api/dashboard?range=1h|6h|24h
                            │ POST /api/dashboard/refresh
┌───────────────────────────▼──────────────────────────────────────────┐
│ Node.js Server (server.mjs)                                          │
│  - 3초 TTL 인메모리 스냅샷 캐시 + 2초 수동 새로고침 쿨다운              │
│  - 60초 주기 백그라운드 타이머 -> telemetry_collector.py --snapshot    │
│  - 기존 /api/usage (daemon-bridge) 유료 모델 쿼터 병합                │
└───────────────────────────┬──────────────────────────────────────────┘
                            │ execFile('python3', ['telemetry_collector.py', ...])
┌───────────────────────────▼──────────────────────────────────────────┐
│ Python Telemetry Collector (telemetry_collector.py)                  │
│  - 증분 캐시: data/transcript_cache.json (파일별 byte_offset/mtime)   │
│  - 외부 프로바이더 캐시: data/free_llm_probe_cache.json (60초 TTL)    │
│  - 24시간 시계열: data/telemetry.db (SQLite 링버퍼, >24h 자동 삭제)    │
│  - 수집원: agy(메인+가족), Claude, Codex, /proc, systemd, MCP,       │
│            무료 LLM 풀(Gemini/Groq/OpenRouter/NIM + usage.jsonl),    │
│            외부 AI & IMC 채널                                         │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 3. 백엔드 데이터 수집 상세 (`telemetry_collector.py`)

### 3.1 전체 세션 토큰 · 컨텍스트 · 메모리 점유
| 소스 | 데이터 경로 | 수집 항목 |
| :--- | :--- | :--- |
| **agy 메인** | `~/.gemini/antigravity-cli/conversation_summaries.db`<br>`~/.gemini/antigravity-cli/brain/<cid>/.system_generated/logs/transcript.jsonl`<br>`~/.gemini/antigravity-cli/conversations/<cid>.db` | - 제목, 상태(`RUNNING`/`IDLE`), 스텝 수, 수정 시각<br>- `PLANNER_RESPONSE` 기준 `input_tokens`, `cache_read_tokens`, `output_tokens` 누적 합계<br>- 최근 `PLANNER_RESPONSE`의 `input_tokens + cache_read_tokens` 기반 **현재 컨텍스트 크기**<br>- `.db` + `transcript.jsonl` 디스크 점유 크기(MB)<br>- `conversations/<cid>.db` 내 최근 모델 enum 추출 |
| **agy 가족 데몬** | `~/family-env/.gemini/antigravity-cli/...` | - 메인과 동일 스키마로 가족 격리 세션 별도 집계(`source: "family"`) |
| **Claude Code** | `~/.claude/projects/*/*.jsonl` | - 세션 파일별 `usage`(`input_tokens`, `cache_read_input_tokens`, `output_tokens`) 및 모델명 증분 집계<br>- 파일 크기 및 최근 수정 시각 |
| **Codex** | `~/.codex/sessions/**/*.jsonl` | - `event_msg` (`payload.type == "token_count"`)의 `total_token_usage` 및 `last_token_usage`, `model_context_window` 추출 |
| **프로세스 RSS** | `/proc` / `ps` (`agy`, `node`, `python3`, `claude`, `codex`) | - 실행 중인 세션/에이전트 프로세스의 RSS 메모리(MB) 및 CPU% 매핑 |

#### 대용량 트랜스크립트 증분 캐싱 (`data/transcript_cache.json`)
- 수 MB~수십 MB에 달하는 `transcript.jsonl`을 매번 처음부터 파싱하지 않기 위해, 파일 경로별로 `{ inode, size, mtime, offset, totals, last_context }`를 `data/transcript_cache.json`에 저장한다.
- 조회 시 `inode`와 `size >= offset`이 일치하면 `offset` 위치부터 EOF까지만 읽어 델타를 누적한다. 파일이 교체/축소되었을 때만 처음부터 재파싱한다.

### 3.2 N100 머신 건강상태
- **CPU & 온도**: `/proc/stat` 샘플링(또는 직전 스냅샷 대비 델타) 기반 CPU 사용률(%), `/proc/loadavg` (1m/5m/15m), `/sys/class/thermal/thermal_zone*/temp` 중 `x86_pkg_temp` 기준 CPU 패키지 온도(°C).
- **메모리 & 스왑**: `/proc/meminfo` 기반 `MemTotal`, `MemAvailable`, `SwapTotal`, `SwapFree` (MB 및 점유 %).
- **디스크 & 마운트**: `df -k` 기반 루트(`/`) 사용량 및 rclone 마운트(`/home/ttolmany/gdrive`, `/home/ttolmany/nohmi_llmwiki`) 접근 가능 여부(`os.path.ismount` + `stat` 타임아웃 보호).
- **상위 메모리 프로세스**: `ps -eo pid,comm,rss,%cpu --sort=-rss` 상위 10개 프로세스(명령어 요약 + RSS MB + CPU%).
- **핵심 서비스 상태**: `systemctl --user list-units`로 `session-manager-web`, `antigravity-cli-daemon`, `antigravity-cli-family-daemon`, `rag-mcp`, `imc-notify`, `voice-server-agy`, `jukgap-log`, `rdp-bridge`, `rclone-gdrive`, `nohmi-wiki-mount` 등의 `active/sub` 상태 수집.

### 3.3 무료 LLM 사용량 및 잔여량 (`jarvis-llm` 풀 & 앱 일일 쿼터)

N100 백그라운드 배치에서 사용하는 4대 무료 LLM 폴백 풀(`~/.config/jarvis-llm/free_keys.env`, `/home/ttolmany/scripts/reservation-monitor/llm_fallback.py`)과 앱 일일 쿼터의 사용량·잔여량을 수집한다.

#### (1) 무료 LLM 호출 계측 로그 (`~/.config/jarvis-llm/usage.jsonl`)
- `llm_fallback.py`가 프로바이더 호출 성공/실패(`429` 등) 시 토큰을 추가 소비하지 않고 응답 JSON의 `usage`/`usageMetadata`와 HTTP 응답 헤더(`x-ratelimit-*`)를 읽어 `~/.config/jarvis-llm/usage.jsonl`에 1줄씩 기록한다(기록 실패 시에도 본 LLM 호출은 중단되지 않도록 non-fatal 처리).
- 기록 스키마:
  `{ ts, provider, model, ok, httpStatus, inputTokens, outputTokens, totalTokens, rateLimit: { limitRequests, remainingRequests, resetRequests, limitTokens, remainingTokens, resetTokens } }`

#### (2) 프로바이더별 사용량 및 잔여량 산출 방식
4초 대시보드 폴링이 외부 API를 과도하게 두드리지 않도록 외부 비과금 프로브는 **60초 TTL 캐시(`data/free_llm_probe_cache.json`)** 를 적용하고(수동 새로고침 시에만 즉시 재조회), 토큰을 소비하는 추론(`generateContent` / `chat/completions`) 테스트 호출은 절대 수행하지 않는다.

| 프로바이더 | 비과금 원격 상태/잔여 조회 | 로컬 사용량·잔여량 계산 (`usage.jsonl` + 응답 헤더) | 표시 지표 |
| :--- | :--- | :--- | :--- |
| **Google Gemini**<br>(AI Studio Free) | `GET /v1beta/models` (키/모델 유효성 확인) | 무료 티어는 공식 잔여량 GET API 미제공 → `usage.jsonl` 기준 오늘(KST) 호출 수·토큰 합산 + 무료 티어 기준 한도 대비 **추정 잔여량** 표시 | 키 상태, 모델명, 금일 호출·토큰, 추정 잔여 %, 마지막 429 시각 |
| **Groq** | `GET /openai/v1/models` (키/모델 유효성 확인) | 최근 호출 응답 헤더(`x-ratelimit-remaining-requests`, `x-ratelimit-remaining-tokens`, `x-ratelimit-reset-*`) 기반 **실측 레이트리밋 잔여량** + 금일(KST) 누적 호출·토큰 | 키 상태, 모델명, RPM/RPD/TPM 잔여량 및 리셋 카운트다운, 금일 누적 |
| **OpenRouter**<br>(`:free`) | `GET https://openrouter.ai/api/v1/key` (0원 조회 API) | 원격 API 실측 `usage`, `usage_daily`, `usage_monthly`, `limit`, `limit_remaining`, `is_free_tier`, `rate_limit` 직접 반영 + `usage.jsonl` 금일 호출 수 | 키 상태, 모델명, 일/월 사용량, 잔여 한도/크레딧 실측치, 무료 티어 한도 |
| **NVIDIA NIM** | `GET https://integrate.api.nvidia.com/v1/models` (키 유효성 확인) | 응답 헤더 레이트리밋(존재 시) + `usage.jsonl` 기준 누적 호출·토큰 및 429/오류 상태 추적 | 키 상태, 모델명, 누적 호출·토큰, 잔여 상태(헤더/추정) |

- 각 프로바이더 항목에는 `sourceType: "measured" | "header_cached" | "local_estimated"` 플래그를 명시하여 UI에서 **원격 실측치**와 **로컬 추적 추정치**를 투명하게 구분한다.
- 아울러 **카카오 자비스 일반 대화 일일 쿼터**(`/home/ttolmany/scripts/kakao-jarvis-watcher/casual_quota.json`, 일일 10회 한도)의 `date`, `used`, `remaining`을 함께 수집한다.

### 3.4 연결된 API · MCP · 유료 모델 쿼터 · 협업 외부 AI
- **유료 Antigravity 모델 쿼터**: `server.mjs`가 기존 `daemon-bridge.js`(`/api/usage`) 결과를 병합하여 모델별 잔여율(%) 및 리셋 시각 제공.
- **MCP 서버**:
  - `~/.gemini/antigravity-cli/mcp/` 하위 디렉터리(`rag`, `law-apt`, `retail`, `sm-bridge` 등) 정의 스캔.
  - `rag-mcp` (`http://127.0.0.1:8791`) 등 TCP/HTTP 포트 응답 및 관련 프로세스 생존 확인(타임아웃 1초).
- **협업 중인 외부 AI & 채널**:
  - `voice-server` (`100.88.152.120:8787` / 로컬 프로세스 확인), `voice-server-agy` (`:8788` / `systemd` 및 헬스 엔드포인트 확인).
  - `codex-session-bridge` (`/opt/codex-session-bridge/server.mjs` 프로세스/포트 확인).
  - `IMC` 채널 현황: `/home/ttolmany/gdrive/IMCv2/outbox/{sender}`(`iu`, `woni`, `miseon`, `handon`, `may`, `euni`, `gemini`) 디렉터리의 최근 파일 수정 시각 및 24시간 내 발송 건수(파일 목록 메타데이터만 조회, 내용 미열람).
- **인프라 연결성**: `Tailscale` 인터페이스(`100.x` IP 존재 여부) 및 `rclone` 마운트 상태.

---

## 4. 24시간 시계열 저장소 & API 명세

### 4.1 SQLite 링버퍼 (`data/telemetry.db`)
`server.mjs`의 백그라운드 타이머(60초 주기)가 `telemetry_collector.py --snapshot`을 호출해 아래 세 테이블에 기록하고, `ts < now - 86400` 행을 정리한다.
- `system_metrics (ts INTEGER PRIMARY KEY, cpu_pct REAL, mem_used_mb REAL, mem_total_mb REAL, temp_c REAL, load_1m REAL)`
- `token_metrics (ts INTEGER PRIMARY KEY, total_input INTEGER, total_cache_read INTEGER, total_output INTEGER, active_sessions INTEGER)`
- `free_llm_metrics (ts INTEGER PRIMARY KEY, total_calls_today INTEGER, total_tokens_today INTEGER, ok_providers INTEGER, limited_providers INTEGER)`

### 4.2 HTTP API (`server.mjs`)
1. **`GET /api/dashboard?range=1h|6h|24h`**
   - 3초 TTL 인메모리 캐시가 유효하면 즉시 반환, 만료 시 `telemetry_collector.py --live --range <range>` 실행 결과와 `/api/usage` 결과를 병합해 반환.
   - 응답 JSON 구조:
     - `generatedAt`: ISO 타임스탬프
     - `kpis`: `{ totalSessions, activeSessions, totalInputTokens, totalCacheReadTokens, totalOutputTokens, cpuPct, tempC, memUsedMb, memTotalMb, servicesHealthy, servicesTotal, freeLlmEnabled, freeLlmReadyCount, freeLlmTotalCount, freeLlmCallsToday, freeLlmTokensToday }`
     - `history`: `{ range, system: [...], tokens: [...], freeLlm: [...] }`
     - `sessions`: `[ { id, source, title, status, model, inputTokens, cacheReadTokens, outputTokens, contextTokens, contextLimit, diskMb, rssMb, updatedAt } ]`
     - `system`: `{ cpuPct, loadAvg, tempC, mem, swap, disks, services, topProcesses }`
     - `integrations`: `{ quotas, freeLlm: { enabled, envPathExists, fallbackOrder, providers: [...], casualQuota }, mcps, externalAi, imcChannels, infra }`
     - `errors`: `[ { section, message } ]` (부분 실패 격리용)
2. **`POST /api/dashboard/refresh`**
   - 최근 수동 새로고침 후 2초 이내 재호출 시 `429`(`cooldown: true`) 반환. 정상 시 3초 대시보드 캐시와 60초 무료 LLM 프로브 캐시를 모두 무효화한 뒤 즉시 최신 스냅샷을 반환한다.

---

## 5. 프론트엔드 UI/UX 설계 (`public/dashboard.js`, `public/dashboard.css`)

### 5.1 진입 및 네비게이션
- `public/index.html`의 `#empty-state`에 **`📊 통합 관제 대시보드`** 버튼을 추가한다.
- `#dashboard-view` 활성화 시 `#empty-state`와 `#chat-history`를 숨기고 대시보드 컨테이너를 표시한다.
- 대시보드 상단 바 구성:
  - `← 홈으로` 버튼 (대시보드 종료 및 폴링 중지)
  - 시간 범위 세그먼트 버튼 (`1h` / `6h` / `24h`)
  - 자동 갱신(`4s`) 상태 토글 & `⟳ 새로고침` 버튼 & 마지막 업데이트 시각

### 5.2 반응형 6단 패널 레이아웃
- **데스크톱 (`>= 960px`)**: 2~3열 CSS Grid / **모바일 (`< 960px`)**: 1열 세로 스택
1. **KPI 요약 바 (4~5카드)**:
   - 활성/전체 세션 수 · 누적 세션 토큰(Input / Cache / Output) · N100 CPU % & 온도 · RAM 점유율 · **무료 LLM 풀 가용 상태(예: `4/4 Ready · 금일 N회`)**
2. **24시간 추이 차트 (인라인 SVG)**:
   - 시스템 차트: CPU % / RAM % 듀얼 라인 + 호버 툴팁.
   - 토큰 차트: 시간대별 누적/증분 세션 토큰 & 무료 LLM 호출 추이 라인.
3. **전체 세션 모니터링 패널**:
   - 소스 필터 탭(`전체`, `agy`, `가족`, `Claude`, `Codex`) + 정렬(`최근순`, `토큰순`, `컨텍스트순`, `메모리순`) + 검색 입력.
   - 컨텍스트 크기 프로그레스 바(사용량/한도 % 색상 구분: `<70%` 정상, `70~90%` 주의, `>90%` 경고).
   - `agy` 메인 세션 행 클릭 시 `selectSession(id)`를 호출해 해당 채팅으로 즉시 이동.
4. **무료 LLM 사용량 & 잔여량 + 유료 모델 쿼터 패널**:
   - **무료 LLM 풀 헤더**: `USE_FREE_LLM` ON/OFF 배지, 폴백 순서(`Gemini → Groq → OpenRouter → NVIDIA NIM`).
   - **프로바이더별 카드 (4종)**: 키 설정 상태, 헬스 배지(`정상 / 429 제한 / 키 없음 / 오류`), 활성 모델명, 금일 호출 횟수 & 토큰 사용량, **잔여량 프로그레스 바 & 수치**(OpenRouter 실측 크레딧/한도, Groq 헤더 잔여 RPM/TPM 및 리셋 타이머, Gemini/NIM 로컬 집계 추정 잔여 %), 측정 기준 배지(`실측` / `헤더` / `로컬추정`).
   - **카카오 자비스 일반 대화 쿼터 미니 바**: `used / 10회` 및 남은 횟수 표시.
   - **유료 Antigravity 모델 쿼터**: `/api/usage` 모델별 잔여율(%) 및 리셋 시각.
5. **N100 머신 건강상태 & 프로세스/서비스 패널**:
   - Load Average, Swap, 디스크/마운트 바, `systemd --user` 핵심 서비스 배지 그리드, 메모리 Top 프로세스 테이블.
6. **연결된 API · MCP · 협업 외부 AI 패널**:
   - MCP 서버 헬스 배지(`rag-mcp`, `law-apt`, `retail`, `sm-bridge`), 외부 AI 서비스(`voice-server`, `voice-server-agy`, `codex-session-bridge`) 상태, `IMC` 비서 채널(`iu`, `woni`, `miseon`, `handon`, `may` 등) 활동 현황, `Tailscale`·`NAS`·`rclone` 상태.

### 5.3 장애 격리 (Graceful Degradation)
- 특정 수집 섹션(예: `systemctl` 타임아웃, OpenRouter API 일시 오류, `bridge` 오프라인)에 오류가 발생해도 `errors[]` 배열에 사유만 기록하고 나머지 대시보드 카드와 차트는 정상 렌더링한다.

---

## 6. 테스트 및 배포 기준
1. **단위/통합 테스트**:
   - `reservation-monitor/test_llm_fallback.py`: `llm_fallback.py`의 `usage.jsonl` 비과금 기록 및 헤더 추출(성공/429/기록실패 non-fatal) 검증 추가.
   - `test/test-telemetry-collector.py`: 임시 JSONL/SQLite 픽스처 기반 증분 캐시(`offset` tail) 검증, 24시간 이전 시계열 자동 삭제 검증, Claude/Codex 토큰 파싱 검증, **무료 LLM `usage.jsonl` + OpenRouter/Groq 캐시 + `casual_quota.json` 파싱 및 API 키 비노출 검증**.
   - `test/test-dashboard-api.mjs`: `GET /api/dashboard` 스키마(`freeLlm` 포함) 및 3초 캐시 동작, `POST /api/dashboard/refresh` 쿨다운 검증, 민감 정보(API 키/토큰) 미노출 검증.
   - 기존 `npm test` 전체 스위트 100% 통과 확인.
2. **PWA 캐시 갱신**:
   - `public/sw.js` 캐시 버전 증분 및 `public/index.html`의 `dashboard.css?v=...`, `dashboard.js?v=...` 등록.
3. **감사 및 배포**:
   - `Rule 6`에 따라 구현 및 테스트 완료 후 감사 세션(`0627caa5-1a0c-43ec-a254-75f5a7e4576b`)의 `[최종 승인]` 확인 후 커밋 및 `systemctl --user restart session-manager-web.service` 수행.
