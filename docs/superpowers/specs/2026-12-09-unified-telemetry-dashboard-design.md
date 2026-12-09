# N100 통합 관제 대시보드 설계 스펙 (`Unified Telemetry Dashboard`)

- **작성일**: 2026-12-09
- **대상 프로젝트**: `session-manager` (`/home/ttolmany/.local/share/session-manager`, 포트 `8789`)
- **상태**: 설계 확정 대기 (User Review Gate)

---

## 1. 목적 및 범위 (Scope & Goals)

기존 N100 `Session Manager` 웹앱(포트 `8789`) 내부에 **통합 관제 대시보드 뷰**를 추가하여, N100 호스트에서 동작 중인 모든 AI 세션의 토큰 소비·컨텍스트 크기·메모리 점유 현황, 머신 및 서비스 건강상태, 연결된 API·MCP·모델 쿼터, 협업 중인 외부 AI 및 IMC 채널 현황을 한눈에 실시간 모니터링할 수 있게 한다.

### 핵심 제약 및 운영 원칙
1. **진입 방식**: 기존 홈 화면(`#empty-state`)에 `📊 통합 관제 대시보드` 진입 버튼을 추가하고, 기존 채팅 및 홈 UX를 훼손하지 않는 독립 뷰(`#dashboard-view`)로 전환한다.
2. **제어 범위**: 안전한 읽기 전용 관제, 수동 새로고침/헬스체크, 클릭 시 해당 `agy` 세션 채팅 이동 위주로 구성한다(임의의 서비스 재시작/세션 강제 종료 버튼은 포함하지 않는다).
3. **무의존성 원칙**: 기존 `package.json`의 런타임 의존성(`dompurify`, `katex`, `marked`) 외에 추가 npm 네이티브 패키지나 별도 상주 데몬 프로세스를 두지 않는다. 백엔드는 Node.js 내장 모듈 + Python 3 표준 라이브러리(`sqlite3`, `json`, `os`, `glob`, `urllib`)로 구현하고, 프론트엔드 차트는 인라인 SVG로 렌더링한다.
4. **보안 및 프라이버시 원칙**: 접근 권한 `600` 파일(`.env`, OAuth 토큰, `.claude.json` 내 민감 키 등), 텔레그램 Chat ID, 대화 본문 원문 및 IMC 아웃박스 본문은 수집·반환하지 않으며, 오직 수치·상태·메타데이터(세션 ID/제목, 토큰 수, 포트 헬스, 최근 활동 시각)만 제공한다.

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
│  - 기존 /api/usage (daemon-bridge) 모델 쿼터 병합                     │
└───────────────────────────┬──────────────────────────────────────────┘
                            │ execFile('python3', ['telemetry_collector.py', ...])
┌───────────────────────────▼──────────────────────────────────────────┐
│ Python Telemetry Collector (telemetry_collector.py)                  │
│  - 증분 캐시: data/transcript_cache.json (파일별 byte_offset/mtime)   │
│  - 24시간 시계열: data/telemetry.db (SQLite 링버퍼, >24h 자동 삭제)    │
│  - 수집원: agy(메인+가족), Claude, Codex, /proc, systemd, MCP, 외부AI │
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
- **CPU & 온도**: `/proc/stat` 2회 샘플링(또는 직전 60초 스냅샷 대비 델타) 기반 CPU 사용률(%), `/proc/loadavg` (1m/5m/15m), `/sys/class/thermal/thermal_zone*/temp` 중 `x86_pkg_temp` 기준 CPU 패키지 온도(°C).
- **메모리 & 스왑**: `/proc/meminfo` 기반 `MemTotal`, `MemAvailable`, `SwapTotal`, `SwapFree` (MB 및 점유 %).
- **디스크 & 마운트**: `df -k` 기반 루트(`/`) 사용량 및 rclone 마운트(`/home/ttolmany/gdrive`, `/home/ttolmany/nohmi_llmwiki`) 접근 가능 여부(`os.path.ismount` + `stat` 타임아웃 보호).
- **상위 메모리 프로세스**: `ps -eo pid,comm,rss,%cpu --sort=-rss` 상위 10개 프로세스(명령어 요약 + RSS MB + CPU%).
- **핵심 서비스 상태**: `systemctl --user list-units`로 `session-manager-web`, `antigravity-cli-daemon`, `antigravity-cli-family-daemon`, `rag-mcp`, `imc-notify`, `voice-server-agy`, `jukgap-log`, `rdp-bridge`, `rclone-gdrive`, `nohmi-wiki-mount` 등의 `active/sub` 상태 수집.

### 3.3 연결된 API · MCP · 모델 쿼터 · 협업 외부 AI
- **모델 쿼터**: `server.mjs`가 기존 `daemon-bridge.js`(`/api/usage`) 결과를 병합하여 모델별 잔여율(%) 및 리셋 시각 제공.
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
`server.mjs`의 백그라운드 타이머(60초 주기)가 `telemetry_collector.py --snapshot`을 호출해 아래 두 테이블에 기록하고, `ts < now - 86400` 행을 정리한다.
- `system_metrics (ts INTEGER PRIMARY KEY, cpu_pct REAL, mem_used_mb REAL, mem_total_mb REAL, temp_c REAL, load_1m REAL)`
- `token_metrics (ts INTEGER PRIMARY KEY, total_input INTEGER, total_cache_read INTEGER, total_output INTEGER, active_sessions INTEGER)`

### 4.2 HTTP API (`server.mjs`)
1. **`GET /api/dashboard?range=1h|6h|24h`**
   - 3초 TTL 인메모리 캐시가 유효하면 즉시 반환, 만료 시 `telemetry_collector.py --live --range <range>` 실행 결과와 `/api/usage` 결과를 병합해 반환.
   - 응답 JSON 구조:
     - `generatedAt`: ISO 타임스탬프
     - `kpis`: `{ totalSessions, activeSessions, totalInputTokens, totalCacheReadTokens, totalOutputTokens, cpuPct, tempC, memUsedMb, memTotalMb, servicesHealthy, servicesTotal }`
     - `history`: `{ range, system: [...], tokens: [...] }`
     - `sessions`: `[ { id, source, title, status, model, inputTokens, cacheReadTokens, outputTokens, contextTokens, contextLimit, diskMb, rssMb, updatedAt } ]`
     - `system`: `{ cpuPct, loadAvg, tempC, mem, swap, disks, services, topProcesses }`
     - `integrations`: `{ quotas, mcps, externalAi, imcChannels, infra }`
     - `errors`: `[ { section, message } ]` (부분 실패 격리용)
2. **`POST /api/dashboard/refresh`**
   - 최근 수동 새로고침 후 2초 이내 재호출 시 `429` 또는 기존 캐시 반환(쿨다운 보호). 정상 시 캐시 무효화 후 즉시 최신 스냅샷 반환.

---

## 5. 프론트엔드 UI/UX 설계 (`public/dashboard.js`, `public/dashboard.css`)

### 5.1 진입 및 네비게이션
- `public/index.html`의 `#empty-state`에 **`📊 통합 관제 대시보드`** 버튼을 추가한다.
- `#dashboard-view` 활성화 시 `#empty-state`와 `#chat-history`를 숨기고 대시보드 컨테이너를 표시한다.
- 대시보드 상단 바 구성:
  - `← 홈으로` 버튼 (대시보드 종료 및 폴링 중지)
  - 시간 범위 세그먼트 버튼 (`1h` / `6h` / `24h`)
  - 자동 갱신(`4s`) 상태 토글 & `⟳ 새로고침` 버튼 & 마지막 업데이트 시각

### 5.2 반응형 5단 패널 레이아웃
- **데스크톱 (`>= 960px`)**: 2~3열 CSS Grid / **모바일 (`< 960px`)**: 1열 세로 스택
1. **KPI 요약 바 (4카드)**: 활성/전체 세션 수, 누적 토큰(Input / Cache / Output), N100 CPU % & 온도, RAM 점유율.
2. **24시간 추이 차트 (인라인 SVG)**:
   - 시스템 차트: CPU % / RAM % 듀얼 라인 + 호버 툴팁.
   - 토큰 차트: 시간대별 누적/증분 토큰 추이 라인.
3. **전체 세션 모니터링 패널**:
   - 소스 필터 탭(`전체`, `agy`, `가족`, `Claude`, `Codex`) + 정렬(`최근순`, `토큰순`, `컨텍스트순`, `메모리순`) + 검색 입력.
   - 컨텍스트 크기 프로그레스 바(사용량/한도 % 색상 구분: `<70%` 정상, `70~90%` 주의, `>90%` 경고).
   - `agy` 메인 세션 행 클릭 시 `selectSession(id)`를 호출해 해당 채팅으로 즉시 이동.
4. **N100 머신 건강상태 & 프로세스/서비스 패널**:
   - Load Average, Swap, 디스크/마운트 바, `systemd --user` 서비스 배지 그리드, 메모리 Top 프로세스 테이블.
5. **연결된 API · MCP · 모델 쿼터 · 협업 외부 AI 패널**:
   - 모델별 잔여 쿼터 게이지, MCP 서버 헬스 배지, 외부 AI 서비스(`voice-server`, `voice-server-agy`, `codex-session-bridge`) 상태, `IMC` 비서 채널(`iu`, `woni`, `miseon`, `handon`, `may` 등) 활동 현황, `Tailscale`·`NAS`·`rclone` 상태.

### 5.3 장애 격리 (Graceful Degradation)
- 특정 수집 섹션(예: `systemctl` 타임아웃, 외부 포트 미응답, `bridge` 오프라인)에 오류가 발생해도 `errors[]` 배열에 사유만 기록하고 나머지 대시보드 카드와 차트는 정상 렌더링한다.

---

## 6. 테스트 및 배포 기준
1. **단위/통합 테스트**:
   - `test/test-telemetry-collector.py`: 임시 JSONL/SQLite 픽스처 기반 증분 캐시(`offset` tail) 검증, 24시간 이전 시계열 자동 삭제 검증, Claude/Codex 토큰 파싱 검증.
   - `test/test-dashboard-api.mjs`: `GET /api/dashboard` 스키마 및 3초 캐시 동작, `POST /api/dashboard/refresh` 쿨다운 검증, 민감 정보 미노출 검증.
   - 기존 `npm test` 전체 스위트 100% 통과 확인.
2. **PWA 캐시 갱신**:
   - `public/sw.js` 캐시 버전 증분 및 `public/index.html`의 `dashboard.css?v=...`, `dashboard.js?v=...` 등록.
3. **감사 및 배포**:
   - `Rule 6`에 따라 구현 및 테스트 완료 후 감사 세션(`0627caa5-1a0c-43ec-a254-75f5a7e4576b`)의 `[최종 승인]` 확인 후 커밋 및 `systemctl --user restart session-manager-web.service` 수행.
