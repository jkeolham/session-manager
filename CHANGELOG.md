# Session Manager Changelog

## [v1.3.89] - 2026-12-25
### 🔄 기준 agy 버전: v1.6.4 (UI/대시보드 관련 26건 점검·반영)
- **질문 카드 클릭 즉시 제출** (`public/mobile.js`, `media/chat.js`): 단일 질문·단일 선택은 선택지 클릭으로 바로 제출하고, 복수 선택은 토글만 함. 직접 입력(Other)·다중 질문(기본 체크 오제출 방지)은 제출 버튼으로 보내며, 텍스트 드래그 선택 시에는 제출하지 않음
- **쿼터 안내 중복·링크·모델 변경 숨김** (`public/mobile.js`): 오류 카드 제목과 본문의 쿼터 문구 중복 제거, 원문의 안내/업그레이드 링크를 쿼리 파라미터까지 그대로 "자세히 보기"로 표시, 바꿀 수 있는 다른 모델 계열이 없으면 모델 변경 버튼 숨김
- **`/usage` 긴 설명 줄바꿈** (`public/mobile.js`, `public/mobile.css`): 그룹·버킷·정책 설명의 제어문자를 제거하고 좁은 화면에서 `overflow-wrap: anywhere`로 줄바꿈해 오른쪽 잘림 방지
- 점검·유지: 질문 카드 상태 보존·다중 질문 묶음 제출, 모델/사용량 새로고침 위치 유지, 마크다운·KaTeX 가드와 코드 블록 `textContent` 복사는 기존 적용 확인
- 미적용: headless 세션 표시 설정·Remote Control 목록/검색 제외(세션 목록 원본에 headless 구분 표면 없음), 기본 모델 settings.json 동기화(세션 매니저 자체 모델 선택·일괄 적용 표면과 별개), `/plugin` 훅 확인 키, `/fork`·`/swarm` 상태, Vim/Kitty/붙여넣기·프롬프트 히스토리·셸 모드, diff 들여쓰기·전체화면 transcript, `/usage` alternate screen, 종료 escape 누출, MCP 인증 헤더·도구 스키마·`toolSummary`, Windows 레지스트리 등 터미널·agy 내부 항목은 세션 매니저 표면이 없어 미적용

## [v1.3.88] - 2026-12-24
### 🔄 기준 agy 버전: v1.6.3 (UI/대시보드 관련 10건 점검·반영)
- **오류 카드 최신 메시지** (`public/mobile.js`, `media/chat.js`): 일반적인 `turn failed` 대신 턴의 최신 오류(`shortError` 등)를 보여주고, 단계/토큰 한도 사유 뒤에는 최신 오류를 덧붙임. 본문 없는 오류 턴도 chat.js에서 표시
- **쿼터/모델 새로고침 시 위치·선택 유지** (`public/mobile.js`): 모델 목록·사용량 창이 뒤늦은 로딩/30초 새로고침으로 다시 그려져도 스크롤 위치를 유지하고, 선택은 기존 `selectedModelId`·일괄 선택 값 보존을 확인
- **중간 답글·질문 유지** (`media/chat.js`): 사고+답글 뒤 도구 호출이 이어지는 작업 중 상태에서도 중간 답글과 대기 중 질문 카드가 도구 그룹 병합으로 사라지지 않음
- **질문 카드 상태 보존** (`public/mobile.js`, `media/chat.js`): 스트림 병합·동기화 재렌더링이 진행 중 질문의 선택과 직접 입력 내용을 지우지 않음. 턴·질문 문구가 바뀌면 낡은 상태를 새 카드로 넘기지 않음
- **Esc 슬래시 메뉴** (`public/mobile.js`): Esc로 닫은 슬래시 메뉴는 같은 쿼리에서 다시 열리지 않고, 곧바로 Esc를 한 번 더 누르면 슬래시 토큰만 지움
- **Thought for 합계** (`media/chat.js`): 합계는 사고 단계만 합산해 답글/도구 단계 시간과 0·음수 구간이 부풀리거나 줄이지 않음
- 미적용: 파일 편집 승인 Tab amend·인라인 코멘트·diff(승인 카드 표면 없음, 질문 카드 상태 보존으로 대응), `/resume` 패널, Kitty 프로토콜 Alt 구두점 단축키, `/config`·`/theme` 패널 낡은 텍스트 프롬프트, OSC 7501·MCP OAuth 패널 등 터미널 전용 항목은 세션 매니저 표면이 없어 미적용

## [v1.3.87] - 2026-12-23
### 🔄 기준 agy 버전: v1.6.2 (UI/대시보드 관련 29건 점검·반영)
- **다중 질문 카드 묶음 제출** (`media/chat.js`): 관련 질문을 한 카드의 섹션으로 묶어 한 번에 제출하고(mobile.js와 동일), 질문별 기타(직접 입력) 응답을 함께 전송. 이전에는 질문마다 카드가 따로 생겨 제출 시 한 건만 전송되고 나머지가 유실됐음
- **마크다운 링크·이미지 경로 인코딩** (`public/mobile.js` marked·폴백 파서, `media/chat.js`): 공백·비ASCII 문자가 든 목적지를 퍼센트 인코딩해 깨지지 않게 하고, 기존 %XX와 로컬 파일 미리보기 원본 경로는 유지
- **긴 선택지 줄바꿈** (`media/chat.css`): 길거나 많은 질문 선택지가 카드 밖으로 넘치지 않게 `overflow-wrap: anywhere`와 flex `min-width: 0` 적용
- 점검·유지: 질문 카드 모바일 동기화, 마크다운·KaTeX 셸 변수/URL 오인 방지, 코드 블록 연속 빈 줄 보존과 `textContent` 복사는 기존 적용 확인
- 미적용: `/rewind`·`/undo`·double-Esc, `/plugin` 훅 검토, 서브에이전트 모델 선택·병렬 도구 호출·대기 상태, 권한 ask/allow 우선순위와 거부 힌트, 음성 받아쓰기, MCP elicitation·로딩 동결, `/swarm`, Remote Control 헤드리스 기동·로그인·댓글·계정 선택 등 agy 내부 동작은 세션 매니저 표면이 없어 미적용

## [v1.3.86] - 2026-12-20
### 🔄 기준 agy 버전: v1.6.1 (UI/대시보드 관련 16건 점검·반영)
- **마크다운 링크 보안** (`public/mobile.js` marked·폴백 파서, `media/chat.js`): http/https(비루프백)·상대경로·mailto만 열고 `javascript:`·`data:` 등 위험 스킴, 루프백·미지정 주소(`localhost`·`127.*`·`0.0.0.0`·`[::]`), 원격 호스트 `file://`는 클릭 불가 텍스트로 표시. 제목이 없으면 목적지를 title로 보여 호버에서 확인 가능
- **평문 이미지 차단 + img-src CSP** (`public/mobile.js`, `media/chat.js`, `server.mjs`): 비루프백 `http://` 이미지를 렌더링에서 차단하고(https·data·blob·상대경로·루프백 http 유지), HTML 응답에 `img-src 'self' https: data: blob: http://localhost:* http://*.localhost:* http://127.0.0.1:*` CSP 적용
- **첨부 전용(미디어만) 턴 표시·복원** (`public/mobile.js`): 텍스트 없는 대기열 카드·답장 미리보기에 `(첨부 미디어)` 표시, 되돌리기 메뉴를 첨부 전용 턴에도 열고 텍스트와 첨부 파일을 입력창으로 함께 복원
- **chat.js 수식 가드·코드 복사** (`media/chat.js`): 셸 변수(`$HOME/bin`)·URL(`$host:8789/path`)을 수식으로 오인하지 않게 mobile.js와 같은 가드 적용, 코드 블록 연속 빈 줄 보존 및 `textContent` 기반 복사
- 미적용: `Shift+Backspace`(브라우저 textarea 기본 삭제 동작과 동일), `read_file` 줄번호·멀티모달 옵션, 서브에이전트 `type: role` 라벨·`/agents`, 대화 목록 캐시(목록 API 구조상 해당 표면 없음), `/upgrade`·PLAN 요금제 표면, 플러그인 마켓플레이스 로고, OAuth/MCP 인증·WIF SSO, rxvt 마우스, 계정 상태 새로고침 크래시(모델·사용량 창 경합 가드 기존 적용) 등 agy 내부 동작은 세션 매니저 표면이 없어 미적용. 대기열 후속 메시지는 전송 시점의 선택 모델을 읽으므로 모델 변경 반영은 기존 동작 유지

## [v1.3.85] - 2026-12-18
### 🔄 기준 agy 버전: v1.6.0 (UI/대시보드 관련 32건 점검·반영)
- **단일 물결표 리터럴 유지** (`public/mobile.js` marked 토크나이저, 폴백 파서, `media/chat.js`): `~5K/d`·`~/경로`·`~하나~`는 취소선이 되지 않고 `~~취소선~~`만 인정
- **마크다운 이미지 `file://` 보안** (`public/mobile.js`, `media/chat.js`, CSS): 원격 호스트·제어문자(`%00` 등) `file://` 이미지 차단(alt만 표시), 로컬 `file://` 이미지는 파일 미리보기 링크로 전환, 웹 이미지는 정상 렌더링
- **모델/사용량 창 자동 새로고침** (`public/mobile.js`): 모델 선택창·사용량 창이 열려 있는 동안 30초 주기로 모델/쿼터 재조회, 닫으면 중단, 겹침·낡은 응답 가드(`fetchServerModelsSeq`, `usageLoadInFlight`)
- **모델 적용 저장 15초 타임아웃** (`public/mobile.js`): 일괄 모델 적용(`apply-all`) 저장이 멈춰도 15초 뒤 중단해 다음 설정을 막지 않음
- **쿼터 오류 안내 카드** (`public/mobile.js`): 리셋 시각이 없어도 원시 오류 대신 "모델 쿼터 도달" 안내와 모델 변경 버튼 표시, 리셋 시각이 있으면 함께 표기, 원본 오류는 접힌 상세로 유지. 전송 실패 토스트도 같은 안내 문구 사용
- **세션 목록 갱신 경합 가드** (`public/mobile.js`): 겹친 `fetchSessions` 응답 중 최신 것만 목록에 반영해 낡은 응답이 덮어쓰지 않음
- **자격증명 파일 차단 확대** (`server.mjs` `/api/file`): Antigravity OAuth·Remote Control 자격증명(`oauth_creds.json`, `.config/antigravity`, `.antigravity`, `credentials.json` 등)을 미리보기/다운로드에서 403 차단
- 미적용: Agent View·`--hub`·`/btw`·Business 음성 딕테이션·서브에이전트 비대화형·headless RC 목록 제외·Auto MCP 승인·`/mcp` 정렬/MCP 이름 검증·paused cloud 환경·`/diff`·unread 재등장·URL 와일드카드·WebRTC 재등록·cloud 대화 생성/로그인 모드·`/swarm`·플러그인 중복·`--hub` 플랜 등 agy 내부 동작은 세션 매니저 표면 없음. 브라우저 Notification 승인 프롬프트 키잉은 Notification 표면 자체가 없어 미적용, needs-you 카운터는 목록 API에 질문 대기 데이터가 없어 미적용, 긴 대화 스트리밍은 이미 마지막 턴만 병합·증분 렌더링이라 기존 동작 유지, Review diff는 단일 조회라 동시성 제한 표면 없음, 음성 오류는 브라우저 Web Speech 분류 안내가 이미 있음

## [v1.3.84] - 2026-12-17
### 🔄 기준 agy 버전: v1.5.32 (UI/대시보드 관련 22건 점검·반영)
- **이미지 첨부 압축 2000px·3.75MiB** (`public/mobile.js`): 예산 내 PNG는 재인코딩 생략, 초과 시 2000px로 축소해 JPEG로 변환하고 파일명·MIME(`image/jpeg`) 갱신
- **마크다운 링크 title** (`media/chat.js`, `public/mobile.js` 폴백 파서): CommonMark title이 목적지에 섞이지 않음, 꺾쇠 목적지·균형 괄호·이스케이프 대괄호 처리 (marked 경로는 기존 token.title 유지)
- **스트리밍 표 열 너비 안정화** (`public/mobile.js`, `media/chat.js`): 헤더·완성 행 기준 열 너비를 5% 단위로 양자화한 colgroup 적용해 토큰 도착 시 가로 흔들림 완화
- **서브에이전트 UUID 숨김** (`public/mobile.js`): `send_message` 요약의 원시 UUID 수신자를 숨기고 도구 요약 내 UUID도 마스킹
- **업로드 미디어 검증** (`server.mjs`): 빈·깨진 base64와 확장자-MIME 불일치 이미지 거부, `image/jpg`를 `image/jpeg`로 정규화
- **RPC 입력 검증** (`server.mjs`): transcript/stream/send/rename의 cid·session·제목에 NUL·제어문자 포함 시 400
- **명령 출력 버퍼링** (`server.mjs`): 무료 LLM 서브프로세스 stdout/stderr를 청크 버퍼로 모아 종료 시 1회 디코딩하고 해제
- **쿼터 분류** (`server.mjs`): `third-party quota reached`를 일시 레이트리밋이 아닌 하드 쿼터 소진으로 명시 분류
- **세션 목록 스크롤 보존** (`public/mobile.js`): 목록이 줄어들며 다시 그려져도 스크롤 위치를 유효 범위로 클램프해 유지
- 나머지 항목(WebRTC grace·SDP, `/btw`, `--prompt-interactive`, 마우스 드래그, bracketed paste 배너, `/swarm`, remote-control 정책 문구, 기업 쿼터 엔드포인트, JSON 스키마 정규화, 권한 와일드카드, 아티팩트 카드, 쿼터 시 Send 비활성 등)은 세션 매니저에 해당 표면이 없거나 이미 올바른 동작이라 미적용

## [v1.3.83] - 2026-12-16
### 🔄 기준 agy 버전: v1.5.31 (UI/대시보드 관련 18건 점검·반영)
- **`/usage` 새로고침 실패 시 기존 표시 유지 + 15초 타임아웃** (`public/mobile.js`): 일시적 조회 실패로 로딩 화면에 갇히거나 기존 할당량이 사라지지 않음
- **첨부 사전 검증** (`public/mobile.js`): 빈 파일과 0초 MP4/MOV 차단, BMP/TIFF/HEIC/HEIF는 모델별 플레이스홀더 대체 가능성 안내
- **도구 호출 대기 표시** (`public/mobile.js`): 대기 중 도구 3개 이상이면 `Preparing tool calls (N queued)` 라이브 라벨 표시
- **긴 `ask_question` 선택지 전체 표시** (`public/mobile.css`): `overflow-wrap: anywhere`로 터치 기기 잘림·넘침 방지
- **`file://` 경로 정규화** (`public/mobile.js`, `server.mjs`): Windows 드라이브 URI(`file://C:/`, `file:///C:/`) 정규화, 리터럴 `%XX` 파일명은 실존 경로 우선 판정
- 나머지 18건 중 agy 내부 동작(ACP `/usage`·`/swarm`, SQLite, 권한 와일드카드, WebRTC, MCP elicitation 등)은 세션 매니저에 해당 표면이 없어 미적용. 본문(content)은 작업 요약(Worked) 밖에 렌더링되어 schedule 응답 접힘도 해당 없음

## [v1.3.82] - 2026-12-16
- 무료 LLM 한도 사유 정확 기록(stdout 429/rate limit/free-models-per-day 감지, quota_exceeded/rate_limited 구분), gemini-cli 빈 최종 응답 시 짧은 요약 재요청 최대 2회, opencode-ai 일일 한도 초과 시 다음 UTC 자정까지 쿨다운 건너뛰기(`server.mjs`, `test/test-free-llm-send.mjs`)

## [v1.3.81] - 2026-12-16
### 🧭 대시보드 무료 LLM 실행 경로 패널 추가 (`telemetry_collector.py`, `public/dashboard.js`, `public/dashboard.css`)
- `data/free_llm_history.jsonl`을 구간(1h/6h/24h)별로 집계해 `/api/dashboard` 응답 `freeLlmRouting` 키로 제공(분류·엔진·approvalMode·폴백률·소요시간·변경 파일 메타·최근 20건, 요청/응답 원문 미노출)

## [v1.3.80] - 2026-12-13
### ✨ 세션 리스트별 무료 LLM 우선 사용 지침 설정 기능 추가 (`server.mjs`, `public/index.html`, `public/mobile.js`, `public/mobile.css`)
- 세션 리스트 케밥 메뉴(`⋮`)에 **무료 LLM 우선: 켜짐/꺼짐** 토글(`POST /api/sessions/free-llm`)을 추가하고 `data/session_free_llm_prefs.json`에 영구 저장하도록 구현
- 설정이 켜진 세션은 세션 리스트 우측에 `🆓 무료` 배지를 표시하고, `POST /api/send`로 일반 프롬프트 전송 시 `llm_fallback.py` 무료 LLM 풀 우선 사용 시스템 지침을 자동 주입
- 사용자 말풍선 렌더링 시 해당 시스템 지침 프리픽스를 깔끔하게 분리해 `🆓 무료 LLM 우선 지침 적용` 태그로 표시

## [v1.3.79] - 2026-12-13
### 🐛 질문지(`AskQuestion`) 제출 후 진행 상태·자동 스크롤 미추적 버그 수정 (`public/mobile.js`)
- `markQuestionCardAnswered()` 호출 시 `currentSession.isRunning = true`, `ensureLiveThinkingIndicator()`(`● Thinking...`), `isAutoScroll = true`, `scrollToBottom(true)`, `updateUserProcessingState()` 및 1.2초 후 `syncActiveSession(false)`를 실행해 질문 선택 직후부터 후속 대화·도구 실행 출력이 실시간으로 자동 스크롤되며 표시되도록 수정

## [v1.3.78] - 2026-12-13
### 🐛 `POST /api/models/apply-all` TDZ 초기화 오류 긴급 핫픽스 (`server.mjs`)
- `GLOBAL_MODEL_OVERRIDE_PATH` 상수 선언을 `server.mjs` 최상단으로 이동해 `/api/models/apply-all` 호출 시 발생하던 `Cannot access 'GLOBAL_MODEL_OVERRIDE_PATH' before initialization` 오류 해결
- `test/test-server-api.js`에 `/api/models/apply-all` 유효 페이로드 `200 OK` 회귀 테스트 추가

## [v1.3.77] - 2026-12-13
### 🤖 홈 화면: 모든 세션 모델 일괄 교체 기능 추가 (`public/index.html`, `public/mobile.js`, `public/mobile.css`, `server.mjs`, `bridge/bridge.py`, `remote-sessions.py`)
- **홈 화면 일괄 교체 UI (`#empty-state`)**:
  - `.bulk-model-card` (`#bulk-model-select`, `#btn-apply-all-models`) 추가: 홈 화면에서 원하는 모델을 선택해 `전체 적용`을 누르면 모든 세션의 실행·기본 모델을 한 번에 교체
- **타임스탬프 기반 무손실 전역 모델 오버라이드 (`data/global_model_override.json`)**:
  - `POST /api/models/apply-all`: 선택된 모델과 `updatedAt` 타임스탬프를 원자적으로 저장
  - `bridge.py` (`last_model`, `get_live_default_model`, `new_conversation`), `remote-sessions.py` (`_extract_active_model`), `server.mjs` (`getSessionActiveModel`, `GET /api/models`, `POST /api/new`)에서 데몬 DB 락·손상 없이 일괄 교체 시점(`updatedAt`) 이전의 모든 세션을 새 모델로 즉시 동기화(이후 개별 세션에서 변경 시 해당 세션 변경 우선)

## [v1.3.76] - 2026-12-13
### 🔄 세션별 실제 적용 모델 자동 동기화 (`remote-sessions.py`, `server.mjs`, `public/mobile.js`)
- **백엔드 세션 실제 모델(`activeModel`) 조회 연동**:
  - `remote-sessions.py` (`_extract_active_model`) 및 `server.mjs` (`getSessionActiveModel` via `node:sqlite`)에서 각 대화 DB(`gen_metadata`)에 기록된 실제 모델 enum(`MODEL_PLACEHOLDER_M...`)을 조회해 `/api/sessions` 및 `/api/transcript` 응답(`activeModel`)에 포함
- **프론트엔드 모델 피커 & Effort 자동 동기화 (`public/mobile.js`)**:
  - `syncSessionModel()`, `inferEffortFromModelId()` 도입: 세션을 열거나 동기화할 때(`selectSession`, `syncActiveSession`, `fetchServerModels`) 해당 세션에 실제로 적용된 모델과 추론 강도(`Low`/`Mid`/`High`/`XHigh`/`Max`)로 하단 모델 칩과 모델 선택창 체크 상태를 즉시 일치시킴
  - 사용자가 세션 매니저에서 직접 모델을 변경한 경우에는 `userOverrodeModelForCid` 가드로 전송 전까지 사용자 선택을 보존하고, 전송 후 다시 서버 상태와 동기화

## [v1.3.75] - 2026-12-13
### 🤖 N100 시스템 기본 모델 정책 통일(`Gemini 4 Hydrogen (Mid)`) & 외부 무료 LLM 답변 배경색 구분
- **백엔드·브릿지·텔레메트리 기본 모델 전환 (`bridge/bridge.py`, `daemon-bridge.js`, `server.mjs`, `telemetry_collector.py`)**:
  - `bridge.py`: `DEFAULT_MODEL = "MODEL_PLACEHOLDER_M526"`, `DEFAULT_MODEL_ID = "gemini-4-hydrogen-medium"`으로 변경 및 `get_live_default_model()` / `new_conversation()`에서 구체적 모델 ID(`gemini-4-hydrogen-medium`) 최우선 적용
  - `daemon-bridge.js`: `FALLBACK_MODELS` 및 `getAvailableModels()`의 `isDefault` 기본 모델을 `gemini-4-hydrogen-medium`으로 지정
  - `server.mjs` & `telemetry_collector.py`: `POST /api/new` 및 세션 모델 fallback 기본값을 `gemini-4-hydrogen-medium` / `MODEL_PLACEHOLDER_M526`으로 통일
- **프론트엔드 기본 모델 및 `localStorage` 정책 동기화 (`public/mobile.js`, `public/index.html`)**:
  - 초기 표시 모델 및 기본 선택값을 `Gemini 4 Hydrogen (Mid)` (`gemini-4-hydrogen-medium`, `effort: 'mid'`)로 통일
  - `MODEL_POLICY_VERSION = '2026-12-13-hydrogen-mid'` 1회 마이그레이션 적용으로 기존 브라우저 `localStorage`를 새 기본 정책에 맞게 일괄 동기화 (이후 사용자의 수동 모델 변경은 보존)
  - `startNewConversation()`에서 tier 추정 대신 실제 모델 ID(`gemini-4-hydrogen-medium` 등)를 직접 전달
- **외부 무료 LLM 풀(`llm_fallback.py`) 사용 작업 답변 시각적 구분 (`transcript-parser.js`, `public/mobile.js`, `public/mobile.css`)**:
  - `extractFreeLlmInfo()`로 `llm_fallback.py` 추론 호출 및 출력 JSON(`provider`)을 정밀 감지(단순 `grep`/`read_file` 오탐 방지)
  - 무료 LLM으로 수행한 어시스턴트 답변 말풍선(`.message.assistant.free-llm .bubble`)에 에메랄드/청록 틴트 배경·좌측 포인트 보더 및 상단 `🆓 외부 무료 LLM 사용 작업` 배지(`.free-llm-banner`) 표시

## [v1.3.74] - 2026-12-13
### ✨ 에이전트 실행 오류(Error) 카드 표시 및 재실행(Retry) 버튼 추가 (`bridge/bridge.py`, `daemon-bridge.js`, `server.mjs`, `public/mobile.js`, `public/mobile.css`)
- **누락된 데몬 오류 스텝(`CORTEX_STEP_TYPE_ERROR_MESSAGE`) 연동**:
  - `transcript.jsonl`에 기록되지 않고 Language Server 트래젝토리에만 저장되던 `CORTEX_STEP_TYPE_ERROR_MESSAGE` 스텝을 `bridge/bridge.py` (`get_trajectory_errors`, `GET /trajectory-errors`) 및 `daemon-bridge.js` (`getTrajectoryErrors`)를 통해 조회
  - `server.mjs`의 `GET /api/transcript` (`mergeTrajectoryErrors`) 및 `GET /api/stream` SSE 스트림에서 오류 스텝을 실시간·트랜스크립트 조회 시 자동 병합하여 오류 발생 시 무한 스피너가 멈추도록 해결
- **대시보드 스타일 오류 카드 & 원클릭 재실행 / 모델 변경 UX**:
  - 오류 메시지, HTTP 에러 코드 배지, `Error ID`, 상세 로그(`<details>`)를 `.turn-error-card`로 표시
  - 직전 사용자 프롬프트를 현재 선택한 모델로 즉시 다시 실행하는 `🔄 재실행` 버튼(`.error-retry-btn`)과 429/쿼터/모델 오류 시 모델 선택창을 바로 여는 `🤖 모델 변경` 버튼(`.error-switch-model-btn`) 추가

## [v1.3.73] - 2026-12-13
### 📊 N100 통합 관제 대시보드 (`Unified Telemetry Dashboard`) 추가
- **증분 텔레메트리 수집기 & 24시간 SQLite 링버퍼 (`telemetry_collector.py`)**:
  - `agy`(메인·가족), `Claude Code`, `Codex` 세션별 누적 토큰·최근 컨텍스트 크기·프로세스 RSS/디스크 용량 증분 수집
  - N100 CPU·온도·Load·RAM/Swap·디스크/마운트·`systemd --user` 서비스·Top 프로세스 및 MCP·외부 AI·`IMC` 채널 현황 수집
  - 무료 LLM 풀(`Google Gemini`, `Groq`, `OpenRouter :free`, `NVIDIA NIM`) 비과금 프로브(60초 TTL)·`usage.jsonl` 계측 및 카카오 자비스 일일 쿼터(`casual_quota.json`) 통합 표시
- **대시보드 API & 프론트엔드 (`server.mjs`, `public/dashboard.js`, `public/dashboard.css`, `public/index.html`, `public/mobile.js`, `public/sw.js`)**:
  - `GET /api/dashboard` (3초 TTL 캐시), `POST /api/dashboard/refresh` (2초 쿨다운), 60초 백그라운드 스냅샷 타이머 추가
  - 홈 화면(`#empty-state`)에 `📊 통합 관제 대시보드` 진입 버튼 추가, 인라인 SVG 24시간 추이 차트 및 4초 자동 폴링 UI 구현

## [v1.3.72] - 2026-12-13
### ⚡ 기준 agy 버전: v1.5.30 (v1.5.29 ~ v1.5.30 Web UI & 쿼터·첨부파일 개선사항 동기화)
- **클라이언트 첨부파일 크기 상한 `8 MiB` 일치화 (`public/mobile.js`)**:
  - `agy v1.5.29`의 `8 MiB` 첨부 상한 동기화 (오디오 클립 제외, 초과 시 파일 읽기 전 즉시 차단 및 토스트 안내)
- **`/usage` 개수 기반 잔량(`remainingAmount`) 및 정보성 그룹 표기 개선 (`public/mobile.js`)**:
  - `agy v1.5.29 ~ v1.5.30`의 쿼터 표시 개선 동기화
  - `remainingFraction` 없이 `remainingAmount`만 있는 버킷은 `"<N> 남음"`으로 표기하고, 버킷이 없는 정보성 그룹도 설명을 그대로 노출하도록 보완

## [v1.3.71] - 2026-12-11
### 🎨 모델 선택창 최신 모델 라인업 동기화 및 패밀리별 그룹화 (`public/mobile.js`, `daemon-bridge.js`, `public/index.html`)
- **구버전 하드코딩 프리셋 제거**:
  - `Gemini 3.8 Flash`, `Claude Sonnet 4.6`, `Claude Opus 4.6`, `GPT-OSS 120B`, `Gemini 4 Argon` 구버전 프리셋을 최신 라인업(`Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 4 Hydrogen`, `Claude Opus 5.5`, `Claude Sonnet 5.5`)으로 전면 교체
  - `localStorage`에 구버전 `selectedModelId`가 남아있을 경우 `/api/models` 응답의 기본 모델(`gemini-4-neon-high`)로 자동 마이그레이션
- **범용 모델 패밀리 그룹화 및 Effort 변종 매핑**:
  - `getModelBaseId()`, `findModelVariantForEffort()` 도입으로 `Low`/`Mid`/`High`/`XHigh`/`Max` 강도 선택에 맞춰 패밀리별 대표 1행만 깔끔하게 표시하고 실제 변종 ID를 자동 매칭
  - `openModelPicker()` 오픈 시 `fetchServerModels()`를 호출해 항상 최신 데몬 모델 목록을 동기화

## [v1.3.70] - 2026-12-11
### ⚡ 기준 agy 버전: v1.5.28 (Web UI & 모델 쿼터·음성 딕테이션 개선사항 동기화)
- **음성 딕테이션 이중 공백 방지 및 오류 분류 개선 (`public/mobile.js`)**:
  - `agy v1.5.28`의 딕테이션 휴지 후 이중 공백 삽입 방지 및 오류 분류 개선 동기화
  - `onresult` 세그먼트별 `.trim()` 병합 및 `\s{2,}` 정규화로 이중 공백 제거, `onerror`에서 `not-allowed` / `audio-capture` / `network` 오류 구분 안내
- **쿼터 잔량 누락 시 오표기 방지 (`public/mobile.js`)**:
  - `agy v1.5.28`의 `remainingFraction` 누락 시 `"quota info unavailable"` 표기 동기화
  - `renderUsageContent()`에서 `remainingFraction` 누락 시 `100%`/`0%` 대신 `"할당량 정보 없음"`으로 명확히 표기
- **장식 기호 복사 제외 (`public/mobile.css`)**:
  - `.external-link-arrow` 및 `.task-in-progress-badge`에 `user-select: none` 적용으로 본문 드래그 복사 시 장식 기호 혼입 방지

## [v1.3.69] - 2026-12-10
### ⚡ 기준 agy 버전: v1.5.27 (CLI 업데이트 및 Web UI/안정성 동기화)
- **`agy` CLI 업데이트**: `1.5.23` → `1.5.27` 바이너리 업데이트 완료
- **인라인 도구 출력 및 사고과정 64 KiB 표시 상한 (`transcript-parser.js`)**:
  - `agy v1.5.27`의 Remote Control 브라우저 뷰 64 KiB 표시 상한 동기화
  - UTF-8 경계를 보존하는 `capInlineText()` 및 `capToolArgs()` 적용으로 수 MB짜리 도구 인자/출력으로 인한 모바일 브라우저 프리즈 방지(원본 트랜스크립트 무손실 유지)
- **`/usage` 모달 리셋 시각 누락/비정상 포맷 방어 (`public/mobile.js`)**:
  - `renderUsageContent()`에서 `displayName`, `buckets`, `remainingFraction`, `resetTime` 유효성 검사 및 안전한 fallback 표시
- **권장 조치 가이드 3개 항목 점검 완료 (`public/mobile.js`)**:
  - `AskQuestion`: 모바일 탭 상태 동기화(`syncQuestionOptionStates`) 및 다중 질문 배열·`data-cid` 세션 격리 정상 동작 확인
  - 마크다운/KaTeX: 셸 변수(`$var/...`) 및 URL 오인 방지 정규식, `%%MATH_TOKEN_(\d+)%%` 단일 패스 치환 정상 유지 확인
  - 코드 블록·클립보드: `copyCodeBlock`의 `codeEl.textContent` 기반 연속 빈 줄 및 들여쓰기 보존 정상 유지 확인

## [v1.3.68] - 2026-12-09
### ⚡ 기준 agy 버전: v1.5.26 (UI/인터랙션 개선사항 동기화)
- **마크다운/수식 11개 이상 블록 치환 안전성 강화 (`public/mobile.js`)**:
  - `agy v1.5.26`의 11+ 수식/다이어그램 블록 치환 오류 수정 동기화
  - `%%MATH_TOKEN_(\d+)%%` 단일 패스 매핑 치환으로 인덱스 충돌 및 중첩 재치환 가능성 원천 차단
- **`AskQuestion` 지연 응답 세션 격리 (`public/mobile.js`)**:
  - `agy v1.5.26`의 대화 전환 후 지연 질문 응답의 타 세션 오적용 방지 동기화
  - `.question-card`에 `data-cid`를 기록하고 제출/건너뛰기 시 현재 활성 세션과 불일치하면 차단

## [v1.3.67] - 2026-12-07
### 🎨 모바일 컴포저 툴바 전송 버튼 우측 잘림/정렬 오류 수정 (`public/mobile.css`)
- **Flex 수축 및 오버플로우 방어**:
  - `.toolbar-left`에 `flex: 1 1 0%; min-width: 0; overflow: hidden;` 적용, `.toolbar-right`에 `flex: 0 0 auto; flex-shrink: 0;` 적용
  - `.model-picker-chip` 및 `.model-name-text`에 `min-width: 0; max-width: 100%;`를 지정해 좁은 모바일 화면에서도 모델명만 자연스럽게 줄어들고 우측 히스토리·음성·전송(`→`) 버튼이 화면 밖으로 밀려 잘리지 않도록 수정
  - 480px 이하 모바일 화면용 컴팩트 간격/버튼 크기(`@media (max-width: 480px)`) 최적화

## [v1.3.66] - 2026-12-07
### 🐛 삭제된 세션 및 서브에이전트 `Unnamed Session` 잔류 버그 수정
- **서브에이전트 및 고아 `.db` 파일 필터링 (`remote-sessions.py`)**:
  - `parent_conversation_id` 또는 `nesting_depth > 0`인 서브에이전트 세션과 `conversation_summaries.db`에서 이미 삭제된 고아 `.db` 파일이 500KB 이상일 때 `Unnamed Session`으로 세션 목록에 남아있던 문제 해결
- **고아 세션 삭제 시 로컬 정리 fallback (`server.mjs`)**:
  - `POST /api/delete` 호출 시 데몬에 이미 해당 대화가 없어 `not found` 에러가 반환되더라도 `delete-session.py`로 잔여 로컬 파일을 정상 정리하도록 개선

## [v1.3.65] - 2026-12-06
### ⚡ 기준 agy 버전: v1.5.25 (Remote Control Web UI 개선사항 동기화)
- **진행 중 `[/]` 태스크 마커 렌더링 개선 (`public/mobile.js`, `public/mobile.css`)**:
  - `agy v1.5.25`의 loose 마크다운 리스트 및 `<details>` 블록 내 `[/]` 리터럴 노출 버그 수정 동기화
  - `<li>` 및 `<li><p>` 시작부의 `[/]`를 `.task-in-progress-badge` (`◐`) 배지로 변환해 일관된 진행 중 태스크 표시
- **래핑된 마크다운 링크 아이콘/화살표 고립 방지 (`public/mobile.js`, `public/mobile.css`)**:
  - `agy v1.5.25`의 웹 링크 선행 아이콘 및 후행 화살표 줄바꿈 고립 방지 동기화
  - `wrapTrailingLinkArrow()` 및 `.link-icon-nowrap`, `.link-tail-nowrap` 적용으로 긴 링크 줄바꿈 시 아이콘/화살표(`↗`)만 별도 줄에 남지 않도록 개선
- **세션 전환 시 컴포저 안전 초기화 및 사용량 한도 모델 전환 유도 (`public/mobile.js`)**:
  - `selectSession()` 진입 시 `isVoiceStarting` 포함 녹음 중단 및 컴포저 초안/첨부파일 안전 초기화(`try-catch` 방어)
  - `executeDirectSend()`에서 5시간 사용량 한도 초과 오류 감지 시 안내 토스트와 함께 모델 피커(`openModelPicker`) 자동 오픈

## [v1.3.64] - 2026-12-05
### ⚡ 기준 agy 버전: v1.5.24 (Remote Control Web UI 개선사항 동기화)
- **음성 딕테이션 시작 대기 중 레이스 컨디션 및 단축키 가드 (`public/mobile.js`)**:
  - `agy v1.5.24`의 음성 딕테이션 트랙 누수·전송 레이스·`Ctrl+M` 오작동 방지 동기화
  - 마이크 시작 대기 중(`isVoiceStarting`) 취소 또는 메시지 전송(`sendMessage`) 시 즉시 중단(`voiceStartCanceled`)해 비워진 입력창에 녹음이 이어지는 문제 차단
  - 컴포저가 비활성/숨김 상태이거나 모달이 열려 있을 때 `Ctrl+M` 딕테이션 단축키 실행 차단(`isDictationShortcutAllowed`)
- **모달 화면 열기 시 스크롤 최상단 초기화 (`public/mobile.js`)**:
  - `agy v1.5.24`의 설정/모달 스크롤 오프셋 잔류 방지 동기화
  - 사용량·자동화·변경이력 모달 오픈 시 이전 스크롤 위치가 남지 않도록 `resetModalScroll()` 적용

## [v1.3.63] - 2026-12-04
### 🐛 `/compact` 실행 후 처리 중 스피너 무한 회전 버그 수정
- **`CHECKPOINT` 스텝 파싱 지원 (`transcript-parser.js`)**:
  - `/compact` 단독 실행 시 `PLANNER_RESPONSE` 대신 `type: "CHECKPOINT"` 스텝만 기록되어 마지막 턴이 사용자 턴(`/compact`)으로 남아 처리 중 스피너(`.user-processing-indicator`)가 멈추지 않던 문제 해결
  - `CHECKPOINT` 스텝을 완료된 어시스턴트 턴(`isCompactionCheckpoint: true`, `"🗜️ 대화 컨텍스트가 요약·압축되었습니다."`, 요약 본문은 `thinking` 블록에 보존)으로 파싱
- **SSE `turn` 이벤트 수신 시 실행 상태 즉시 해제 (`public/mobile.js`)**:
  - `connectStream`의 `turn` 핸들러에서 어시스턴트 완료 턴(체크포인트 포함) 수신 시 `currentSession.isRunning = false`, `status = 'CASCADE_RUN_STATUS_IDLE'` 및 `updateUserProcessingState()` 즉시 갱신

## [v1.3.62] - 2026-12-04
### 🐛 슬래시(`/`) 커맨드 및 스킬 인식 오류 수정
- **데몬 네이티브 `slashCommand` 구조 전송 (`bridge/bridge.py`)**:
  - 기존 `SendUserCascadeMessage` 호출 시 `/compact`, `/plan`, `/goal` 등 슬래시 명령어가 단순 일반 텍스트(`{"text": "..."}`)로 전달되어 시스템 명령으로 동작하지 않던 문제 해결
  - Language Server의 `GetSlashCommands` RPC로 활성 커맨드/스킬 목록을 조회해 선행 `/command`를 네이티브 `{"item": {"slashCommand": {"info": ...}}}` 스코프 아이템으로 변환 전송 (`build_message_items`)
  - 일반 파일 경로(`/usr/bin/...` 등)처럼 등록된 커맨드가 아닌 경우는 기존처럼 일반 텍스트로 유지
- **동적 슬래시 커맨드/스킬 자동완성 연동 및 로컬 액션 직접 실행**:
  - `GET /api/slash-commands` 엔드포인트 신설 (`server.mjs`, `daemon-bridge.js`, `bridge/bridge.py`)
  - 프론트엔드(`public/mobile.js`) 초기화 시 설치된 스킬/워크플로우를 자동완성 메뉴에 병합(`loadDynamicSlashCommands`)
  - `/model`, `/usage`, `/diff`, `/automations`, `/changelog`, `/rename` 등 로컬 모달/액션 커맨드를 직접 입력 후 전송해도 즉시 실행되도록 개선

## [v1.3.61] - 2026-12-04
### ⚡ 기준 agy 버전: v1.5.23 (Remote Control Web UI 개선사항 동기화)
- **파일 뷰어 긴 URL/경로 줄바꿈 개선**:
  - `agy v1.5.23`의 파일 뷰어 내 연속 토큰 가로 잘림 버그 수정 동기화
  - `.file-viewer-body` 및 내부 `pre`, `code`, `a`에 `overflow-wrap: anywhere` 적용
- **Diff / Review 모달 대용량 변경 내역 점진적 렌더링 (`더 보기`)**:
  - `agy v1.5.23`의 Review 패널 프리징 방지 동기화
  - Diff 뷰어 초기 렌더링을 200줄로 제한하고, 초과분은 `더 보기 (N줄 남음)` 버튼(`#btn-diff-show-more`)으로 400줄씩 점진적 로드
- **터치 기기 컴포저 포커스 중 모델 피커 탭 무반응 방지 및 터치 타겟 확대**:
  - `agy v1.5.23`의 터치 기기 피커 탭 누락 방지 및 푸터 타겟 확대 동기화
  - `.model-picker-chip` 최소 높이(34px) 및 `touch-action: manipulation` 적용, `pointerdown` 포커스 유지로 키보드 레이아웃 점프에 의한 `click` 누락 차단

## [v1.3.60] - 2026-12-03
### ⚡ CLI 스타일 입력 히스토리 탐색 (↑/↓ 방향키 & 모바일 전용 버튼)
- **키보드 ↑/↓ 방향키 기반 이전 프롬프트 불러오기**:
  - 현재 세션에서 내가 보낸 이전 메시지들을 시간순으로 탐색(`navigatePromptHistory`)
  - 여러 줄 입력 시 줄 이동과 충돌하지 않도록 커서가 첫 줄(`↑`) 또는 마지막 줄(`↓`)에 있거나 입력창이 비어 있을 때만 히스토리 전환
  - 탐색 시작 시 작성 중이던 초안(`promptHistoryDraft`)을 보존하여 `↓`로 끝까지 돌아오면 원래 입력 내용 자동 복원
  - 슬래시(`/`) 커맨드 메뉴가 열려 있을 때는 슬래시 메뉴 내비게이션을 우선 유지
- **모바일 터치 화면용 `↑`/`↓` 히스토리 버튼 신설**:
  - 가상 키보드에 방향키가 없는 모바일 환경을 위해 컴포저 툴바에 컴팩트한 `#btn-history-prev` / `#btn-history-next` 버튼 추가

## [v1.3.59] - 2026-12-03
### ⚡ 기준 agy 버전: v1.5.22 (Remote Control Web UI 음성 딕테이션 안정화 동기화)
- **세션/화면 전환 시 마이크 자동 종료 (리소스 누수 방지)**:
  - `agy v1.5.22`의 대화 전환 시 마이크 활성 고착 버그 수정 동기화
  - `selectSession()` 및 `showWelcomeDashboard()` 진입 시 녹음 중(`isRecording`)이면 즉시 `stopVoiceRecording(false)`로 마이크를 안전 종료
- **하이라이트 텍스트 보호 및 다중 줄 자동 스크롤**:
  - `agy v1.5.22`의 선택 텍스트 덮어쓰기 및 스크롤 누락 수정 동기화
  - 음성 녹음 시작 시 선택 영역이 있으면 커서를 끝으로 이동시켜 기존 텍스트를 보존
  - 긴 여러 줄 음성 인식 결과 입력 시 `composerInput.scrollTop = composerInput.scrollHeight`로 자동 스크롤 유지
- **비차단(Non-blocking) 음성 인식 오류 토스트 안내**:
  - 마이크 캡처/권한 오류 시 화면을 막는 `alert` 대신 토스트 알림(`showToast`)으로 변경

## [v1.3.58] - 2026-12-02
### ⚡ 기준 agy 버전: v1.5.21 (UI/UX 개선사항 선제 동기화)
- **음성 딕테이션(Voice Dictation) 마지막 단어 잘림 방지**:
  - `agy v1.5.21`의 Remote Control 브라우저 음성 입력 종료 시 마지막 단어 유실 버그 해결 동기화
  - 음성 녹음 중 전송(`Send`) 또는 완료(`Stop`) 버튼 클릭 시 `recognition.stop()` 직후 비동기로 도착하는 최종 `onresult` 버퍼를 `onend`(및 안전 타이머)까지 대기 후 전송(`finalizeVoiceStop`)하여 마지막 단어 누락 원천 차단
- **`conversation://` 마크다운 링크 & 오토링크 인터랙티브 칩 변환**:
  - `agy v1.5.21`의 죽은 `conversation://` 하이퍼링크 개선 및 8자리 단축 ID 표기 동기화
  - 코드 블록(` ``` `) 내부는 원문 그대로 보존하면서, 본문 내 `conversation://<cid>` 및 `[라벨](conversation://<cid>)`를 8자리 단축 ID가 포함된 클릭 가능한 칩(`.conv-link-chip`)으로 렌더링
  - 칩 클릭 시 해당 세션이 존재하면 즉시 세션 전환, 미존재 시 세션 ID 클립보드 복사 및 토스트 안내 제공
- **`/diff` 모달 마커 제외 깔끔한 코드 복사 (`📋 코드 복사 (마커 제외)`) 탑재**:
  - `agy v1.5.21`의 `/diff` 순수 코드 복사 기능 동기화
  - Diff 뷰어 상단에 `diff --git`, `@@`, `+`/`-` 마커와 삭제 줄을 제외한 적용 후 순수 코드만 클립보드에 복사하는 버튼 신설

## [v1.3.57] - 2026-12-01
### ⚡ 긴급 핫픽스: 모델 선택 바텀시트 숨김 및 닫기 버그 해결
- **모델 선택 바텀시트 기본 숨김 속성 (`visibility: hidden; pointer-events: none;`) 강화**:
  - 모바일 브라우저/PWA에서 페이지 로드 시 `transform: translateY(100%)`만으로는 시트가 화면 하단에 고착 노출되던 문제 원천 해결
  - `usage-modal-sheet`, `automations-modal-sheet`, `auto-log-sheet` 등 전체 바텀시트에 동일 방어 적용
- **백드롭(Backdrop) 인터랙션 정상화**:
  - `.modal-backdrop.visible` 스타일 추가 및 `z-index: 995` 지정으로 배경 터치 시 `closeModelPicker()`가 즉각 작동하도록 수정
- **상단 헤더 닫기 버튼 (`✕`) 신설**:
  - 모바일 사용자가 언제든지 명시적으로 모달을 닫을 수 있도록 `#btn-close-model-picker` 버튼 탑재
- **Reasoning Effort 5단계 전면 풀 너비 (100% Flex) 레이아웃 개편**:
  - 가로 스크롤 및 우측 잘림 현상 방지를 위해 타이틀을 상단에 배치하고, 5개 버튼(`Low`/`Mid`/`High`/`XHigh`/`Max`)을 균등 분할(`flex: 1`)하여 모바일에서 한눈에 100% 보이도록 개선

## [v1.3.56] - 2026-12-01
### ⚡ 기준 agy 버전: v1.5.20
- **Reasoning Effort 5단계 확장 (Low / Mid / High / XHigh / Max)**:
  - `agy v1.5.20`의 커스텀 모델 및 추론 레벨 확장 지원 동기화
  - 모바일 바텀시트 모델 피커 내에 `XHigh` 및 `Max` 버튼 추가 (총 5단계 세그먼트 컨트롤)
  - 모바일 화면 폭에 최적화된 패딩 및 가로 스크롤 레이아웃 적용
  - 메시지 전송 페이로드에 `xhigh` / `max` 추론 레벨 정상 전달
- **슬래시 커맨드 `/config` (환경설정 & 서브페이지 가이드) 추가**:
  - `agy v1.5.20`의 그룹형 설정(`Editor Mode`, `Voice`) 서브페이지 탐색 UX 동기화
  - 모바일 컴포저 자동완성에 `/config` 등록 및 빠른 입력 지원
- **미존재 세션(Unknown Conversation ID) 예외 방어 강화**:
  - `agy v1.5.20`의 headless 세션 존재하지 않는 conversation ID 즉시 오류 반환 동작에 맞춰, 클라이언트 전송 시 `conversation "<id>" not found` 에러 감지 시 세션 목록 자동 새로고침 및 사용자 안내 제공

## [v1.3.55] - 2026-11-29
### ⚡ 기준 agy 버전: v1.5.19
- **메시지 컨텍스트 메뉴 내 [✏️ 편집 후 재전송 (Rewind & Resend)] 탑재**:
  - `agy v1.5.19` 대화 되돌리기(Rewind) 기능의 모바일 웹 이식
  - 말풍선 롱프레스 시 `[편집 후 재전송]` 액션을 제공하여 이전 프롬프트 텍스트를 컴포저 입력창에 즉시 불러오고 자동 포커스
- **새 대화 사전 세션 제목 지정 (Pre-naming) & 슬래시 커맨드 `/rename` 추가**:
  - `agy v1.5.19`의 "첫 메시지 전 세션 이름 명명 지원"과 연계
  - 대화 시작 전 상단 타이틀 클릭 또는 `/rename` 실행 시 시작할 새 대화의 제목을 미리 입력 예약(`pendingInitialTitle`)하여 첫 메시지 전송 시 자동 명명
  - 슬래시 커맨드 팝업 드롭다운에 `/rename` 액션 공식 등록
- **맨 아래로 스크롤 버튼 미확인 메시지 카운트 뱃지 연동 (`↓ N` 스크롤 인디케이터)**:
  - `agy v1.5.19`의 "↓ N lines scroll indicator" 클릭 동작 동기화
  - 과거 대화 열람 중 새 메시지 도착 시 플로팅 버튼에 미확인 메시지 수 뱃지(`.scroll-bottom-badge`) 표시 및 클릭 시 즉시 최하단 점프

## [v1.3.54] - 2026-11-27
### ⚡ 기준 agy 버전: v1.5.18
- **Changelog 모달 숨김 버그 수정**:
  - 홈 화면(Welcome Dashboard) 진입 시 Changelog 팝업이 바닥에 정적으로 펼쳐져 노출되던 버그 해결
  - `.modal-sheet`에 `transform: translateY(100%)`, `visibility: hidden`, `pointer-events: none` 기본 적용
  - 상단 `[Changelog]` 버튼 클릭 시에만 부드러운 슬라이드 업 바텀시트로 노출되며, 닫기 버튼 및 배경 터치 시 완벽히 수납
- **대화창 슬래시(`/`) 커맨드 Action Autocomplete 팝업 탑재 (agy 대시보드 동기화)**:
  - 대화창(`composerInput`)에서 `/`를 입력할 때 사용 가능한 액션 및 슬래시 커맨드 목록이 입력창 상단에 인터랙티브 드롭다운으로 표시
  - 실시간 검색어 필터링(대소문자 무관 커맨드/라벨/설명 부분 매칭)
  - 키보드 위/아래 방향키(`↑`/`↓`) 네비게이션, `Enter`/`Tab` 자동완성, `Escape` 닫기
  - 한글 IME 조합(`isComposing`) 충돌 방지 및 모바일 터치 최적화
  - 주요 지원 커맨드:
    - 태스크 및 기획: `/goal`, `/plan`, `/compact`, `/browser`, `/schedule`, `/grill-me`, `/teamwork-preview`, `/learn`, `/boost`
    - 대시보드 및 모달 연동: `/model`, `/usage`, `/diff`, `/automations`, `/changelog`
    - 유틸리티: `/help`, `/clear`

## [v1.3.53] - 2026-11-27
### ⚡ 기준 agy 버전: v1.5.18
- **홈 화면 버전 배지 및 Changelog 팝업 모달 탑재**:
  - 세션 매니저 현재 버전 및 기준 agy 동기화 버전 배지 표시
  - `[Changelog]` 버튼으로 릴리즈 노트 확인 지원
  - 백엔드 `GET /api/changelog` 엔드포인트 제공

## [v1.3.52] - 2026-11-27
### ⚡ 기준 agy 버전: v1.5.18
- **질문 선택지(Ask Question) 모바일 탭 인터랙션 전면 개편**:
  - CSS `:has` 단독 의존에서 탈피, JS 클릭/탭 레벨에서 input checked 및 `.selected` 명시적 클래스 동기화(`syncQuestionOptionStates`)로 모바일에서 즉각적인 파란색 테두리 및 발광 하이라이트 보장
  - 단일 선택 라디오 시 `(Recommended)` 인덱스 우선 판정으로 다중 체크 충돌 원천 차단
- **다중 질문(Multi-question) 단일 카드 통합 지원**:
  - `ask_question`의 questions가 2개 이상일 때 개별 카드로 쪼개지지 않고 단일 카드 내 질문별 섹션(`.question-section`, `Q1.`, `Q2.`)으로 묶어 배치
  - 하단 단일 `[Submit]` 버튼으로 모든 질문의 응답 배열(`responses: [...]`) 일괄 취합 제출
- **LaTeX 수식 렌더러 내 셸 변수 및 URL 예외 처리**:
  - `$src_dir/$name`, `http://$host:$port` 등 셸 변수/경로 패턴이 LaTeX 수식으로 오인 변환되어 깨지던 현상 방지
- **코드 블록 복사 시 공백 및 빈 줄 보존**:
  - `copyCodeBlock`에서 `codeEl.textContent`를 우선 사용하여 브라우저 innerText의 연속 빈 줄 축소 버그 방지
- **agy 대시보드 자동 동기화 스킬(`sync-agy-dashboard`) 탑재**:
  - 최신 agy changelog를 파싱하여 UI/대시보드 관련 변경점을 자동 분류하고 세션 매니저 패치 가이드를 제공하는 스킬 및 도구 구축

## [v1.3.51] - 2026-11-26
- **한글 파일명 다운로드 500 오류 해결**:
  - Node.js HTTP 헤더 `TypeError [ERR_INVALID_CHAR]` 예외 방지
  - RFC 6266 / RFC 5987 표준 규격 준수: `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...`
- **모바일 Blob 다운로드 엔진 구축**:
  - `fetch` -> `Blob` -> `URL.createObjectURL` 가상 다운로드 트리거로 모바일 브라우저 및 PWA 환경에서 파일명 보존 100% 보장

## [v1.3.50] - 2026-11-25
- **코드 블록 원클릭 복사 기능 강화**:
  - 모바일 터치 시 코드 블록 우측 상단 `[복사]` 버튼 클릭 이벤트 연동 및 fallback 클립보드 복사 엔진 탑재

## [v1.3.49] - 2026-11-24
- **메시지 롱프레스 컨텍스트 메뉴 및 인용 답장(Reply)**:
  - 모바일 터치 롱프레스 제스처로 복사, 답장, TTS 메뉴 팝업 노출
  - 이전 어시스턴트 답변을 인용하여 이어서 대화할 수 있는 Reply 바 제공

## [v1.3.48] - 2026-11-22
- **원터치 퀵 칩 바 (Quick Chips Bar)**:
  - 컴포저 상단에 자주 사용하는 한국어 명령 칩(점검, 요약, 파일찾기 등) 토글 바 제공

## [v1.3.46] - 2026-11-21
- **대시보드 v2.31 리디자인 & 음성 모드 (Voice Mode) & N100 자동화 센터**:
  - 음성 마이크 딕테이션 기능 탑재
  - N100 호스트 crontab 및 서비스 자동화 모니터링 센터 모달 연동
