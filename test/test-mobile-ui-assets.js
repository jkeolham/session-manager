const fs = require('fs');
const path = require('path');
const assert = require('assert');

function run() {
  console.log('Starting test-mobile-ui-assets...');
  const htmlPath = path.join(__dirname, '../public/index.html');
  const cssPath = path.join(__dirname, '../public/mobile.css');
  const jsPath = path.join(__dirname, '../public/mobile.js');

  assert(fs.existsSync(htmlPath), 'index.html should exist');
  assert(fs.existsSync(cssPath), 'mobile.css should exist');
  assert(fs.existsSync(jsPath), 'mobile.js should exist');

  // Verify JavaScript syntax of mobile.js
  const { execFileSync } = require('child_process');
  assert.doesNotThrow(() => {
    execFileSync('node', ['-c', jsPath]);
  }, 'mobile.js should have valid JavaScript syntax');

  const html = fs.readFileSync(htmlPath, 'utf8');
  assert(html.includes('viewport'), 'index.html must include viewport meta tag');
  assert(html.includes('interactive-widget=resizes-content'), 'index.html should specify interactive-widget=resizes-content');
  assert(html.includes('drawer'), 'index.html must include drawer for sessions');
  assert(html.includes('chat-container'), 'index.html must include chat container');
  assert(html.includes('composer'), 'index.html must include message composer');
  assert(html.includes('queued-messages-container'), 'index.html must include queued-messages-container');
  assert(html.includes('review-modal'), 'index.html must include review-modal');
  assert(html.includes('pull-refresh-indicator'), 'index.html must include pull-refresh-indicator');
  assert(html.includes('chat-search-bar'), 'index.html must include chat-search-bar');
  assert(html.includes('chat-search-input'), 'index.html must include chat-search-input');
  assert(html.includes('btn-model-picker'), 'index.html must include btn-model-picker');
  assert(html.includes('model-picker-sheet'), 'index.html must include model-picker-sheet');
  assert(html.includes('model-effort-group'), 'index.html must include model-effort-group');
  assert(html.includes('usage-modal-sheet'), 'index.html must include usage-modal-sheet');
  assert(html.includes('btn-voice'), 'index.html must include btn-voice');
  assert(html.includes('voice-recording-bar'), 'index.html must include voice-recording-bar');
  assert(html.includes('session-action-menu'), 'index.html must include session-action-menu');
  assert(html.includes('global-toast'), 'index.html must include global-toast');
  assert(html.includes('drawer-composer'), 'index.html must include drawer-composer');
  assert(html.includes('btn-drawer-new'), 'index.html must include btn-drawer-new');
  assert(html.includes('btn-home'), 'index.html must include btn-home');
  assert(html.includes('composer-quick-chips'), 'index.html must include composer-quick-chips');
  assert(html.includes('btn-toggle-quick-chips'), 'index.html must include btn-toggle-quick-chips');
  assert(html.includes('reply-preview-bar'), 'index.html must include reply-preview-bar');
  assert(html.includes('message-context-menu'), 'index.html must include message-context-menu');
  assert(html.includes('message-context-backdrop'), 'index.html must include message-context-backdrop');
  assert(html.includes('welcome-version-badge-group'), 'index.html must include welcome-version-badge-group');
  assert(html.includes('btn-open-changelog'), 'index.html must include btn-open-changelog');
  assert(html.includes('changelog-modal'), 'index.html must include changelog-modal');
  assert(html.includes('slash-action-menu'), 'index.html must include slash-action-menu');
  assert(html.includes('slash-menu-list'), 'index.html must include slash-menu-list');
  assert(html.includes('scroll-bottom-badge'), 'index.html must include scroll-bottom-badge');
  assert(html.includes('msg-action-rewind'), 'index.html must include msg-action-rewind');
  assert(html.includes('data-effort="xhigh"'), 'index.html must include xhigh effort button');
  assert(html.includes('data-effort="max"'), 'index.html must include max effort button');
  assert(html.includes('btn-close-model-picker'), 'index.html must include btn-close-model-picker');
  assert(html.includes('btn-history-prev'), 'index.html must include btn-history-prev');
  assert(html.includes('btn-history-next'), 'index.html must include btn-history-next');
  assert(html.includes('btn-open-dashboard'), 'index.html must include btn-open-dashboard');
  const headerActionsMatch = html.match(/id="header-actions"[\s\S]*?<\/header>/);
  assert(headerActionsMatch && headerActionsMatch[0].includes('id="btn-open-dashboard"'), 'btn-open-dashboard must be placed inside #header-actions');
  const emptyStateMatch = html.match(/id="empty-state"[\s\S]*?id="dashboard-view"/);
  assert(emptyStateMatch && !emptyStateMatch[0].includes('id="btn-open-dashboard"'), 'btn-open-dashboard should be moved out of #empty-state');
  assert(html.includes('dashboard-view'), 'index.html must include dashboard-view');
  assert(html.includes('dashboard.css'), 'index.html must include dashboard.css');
  assert(html.includes('dashboard.js'), 'index.html must include dashboard.js');

  const dashCssPath = path.join(__dirname, '../public/dashboard.css');
  const dashJsPath = path.join(__dirname, '../public/dashboard.js');
  assert(fs.existsSync(dashCssPath), 'dashboard.css should exist');
  assert(fs.existsSync(dashJsPath), 'dashboard.js should exist');
  assert.doesNotThrow(() => {
    execFileSync('node', ['-c', dashJsPath]);
  }, 'dashboard.js should have valid JavaScript syntax');
  const dashJs = fs.readFileSync(dashJsPath, 'utf8');
  assert(dashJs.includes('SessionManagerDashboard'), 'dashboard.js should expose SessionManagerDashboard');
  assert(dashJs.includes('/api/dashboard'), 'dashboard.js should query /api/dashboard');
  assert(dashJs.includes('freeLlm'), 'dashboard.js should render freeLlm section');
  assert(dashJs.includes('paidWeeklyBreakdown'), 'dashboard.js should render paidWeeklyBreakdown section');
  assert(dashJs.includes('gemini_cli') && dashJs.includes('opencode'), 'dashboard.js should include gemini_cli and opencode filters');
  assert(dashJs.includes('dash-sessions-tbody-slot'), 'dashboard.js should patch session tbody without destroying search input IME');

  const css = fs.readFileSync(cssPath, 'utf8');
  assert(css.includes('--safe-area-inset') || css.includes('env(safe-area-inset'), 'mobile.css should handle safe area');
  assert(css.includes('bubble'), 'mobile.css should style chat bubbles');
  assert(css.includes('drawer-composer'), 'mobile.css should style drawer-composer');
  assert(css.includes('live-thinking-card'), 'mobile.css should style live-thinking-card');
  assert(css.includes('load-earlier-btn'), 'mobile.css should style load-earlier-btn');
  assert(css.includes('turn-review-btn'), 'mobile.css should style turn-review-btn');
  assert(css.includes('turn-copy-btn'), 'mobile.css should style turn-copy-btn');
  assert(css.includes('user-turn-meta') || css.includes('user-turn-footer'), 'mobile.css should style user message meta');
  assert(css.includes('session-status-spinner'), 'mobile.css should style session-status-spinner');
  assert(css.includes('session-status-dot'), 'mobile.css should style session-status-dot');
  assert(css.includes('session-status-time'), 'mobile.css should style session-status-time');
  assert(css.includes('session-more-btn'), 'mobile.css should style session-more-btn');
  assert(css.includes('session-action-menu'), 'mobile.css should style session-action-menu');
  assert(css.includes('global-toast'), 'mobile.css should style global-toast');
  assert(css.includes('btn-toggle-tools'), 'mobile.css should style btn-toggle-tools');
  assert(css.includes('user-processing-indicator'), 'mobile.css should style user-processing-indicator');
  assert(css.includes('queued-card'), 'mobile.css should style queued-card');
  assert(css.includes('btn-queue-order'), 'mobile.css should style btn-queue-order');
  assert(css.includes('keyboard-active'), 'mobile.css should handle keyboard-active');
  assert(css.includes('review-modal'), 'mobile.css should style review-modal');
  assert(css.includes('chat-search-bar'), 'mobile.css should style chat-search-bar');
  assert(css.includes('reply-preview-bar'), 'mobile.css should style reply-preview-bar');
  assert(css.includes('message-context-menu'), 'mobile.css should style message-context-menu');
  assert(css.includes('turn-reply-btn'), 'mobile.css should style turn-reply-btn');
  assert(css.includes('search-highlight'), 'mobile.css should style search-highlight');
  assert(css.includes('model-picker-chip'), 'mobile.css should style model-picker-chip');
  assert(css.includes('model-picker-sheet'), 'mobile.css should style model-picker-sheet');
  assert(css.includes('effort-segmented-control'), 'mobile.css should style effort-segmented-control');
  assert(css.includes('usage-modal-sheet'), 'mobile.css should style usage-modal-sheet');
  assert(css.includes('voice-recording-bar'), 'mobile.css should style voice-recording-bar');
  assert(css.includes('composer-quick-chips'), 'mobile.css should style composer-quick-chips');
  assert(css.includes('quick-chip-btn'), 'mobile.css should style quick-chip-btn');
  assert(css.includes('toggle-chips-btn'), 'mobile.css should style toggle-chips-btn');
  assert(css.includes('voice-btn.recording') || css.includes('.voice-btn.recording'), 'mobile.css should style voice-btn recording state');
  assert(css.includes('msg-attach-card'), 'mobile.css should style msg-attach-card');
  assert(css.includes('attach-link-disclosure'), 'mobile.css should style attach-link-disclosure');
  assert(css.includes('question-card'), 'mobile.css should style question-card');
  assert(css.includes('question-btn-submit'), 'mobile.css should style question-btn-submit');
  assert(css.includes('question-option-item.selected'), 'mobile.css should style selected question option item');
  assert(css.includes('question-section'), 'mobile.css should style multi-question sections');
  assert(css.includes('question-multi-badge'), 'mobile.css should style multi-choice badges');
  assert(css.includes('welcome-version-badge-group'), 'mobile.css should style welcome-version-badge-group');
  assert(css.includes('btn-changelog'), 'mobile.css should style btn-changelog');
  assert(css.includes('changelog-modal'), 'mobile.css should style changelog-modal');
  assert(css.includes('modal-sheet'), 'mobile.css should style modal-sheet');
  assert(css.includes('slash-action-menu'), 'mobile.css should style slash-action-menu');
  assert(css.includes('slash-menu-item'), 'mobile.css should style slash-menu-item');
  assert(css.includes('modal-backdrop.visible'), 'mobile.css should handle modal-backdrop.visible');
  assert(css.includes('conv-link-chip'), 'mobile.css should style conv-link-chip');
  assert(css.includes('diff-clean-copy-btn'), 'mobile.css should style diff-clean-copy-btn');
  assert(css.includes('history-nav-btn'), 'mobile.css should style history-nav-btn');
  assert(css.includes('diff-show-more-btn'), 'mobile.css should style diff-show-more-btn');
  assert(css.includes('scroll-bottom-badge'), 'mobile.css should style scroll-bottom-badge');

  const js = fs.readFileSync(jsPath, 'utf8');
  assert(js.includes('SessionManagerDashboard.isOpen()') || js.includes('SessionManagerDashboard?.isOpen()'), 'mobile.js must guard scroll/touch/title handlers when dashboard is open');
  assert(js.includes('renderQuestionCardHtml'), 'mobile.js should include renderQuestionCardHtml');
  assert(js.includes('syncQuestionOptionStates'), 'mobile.js should include syncQuestionOptionStates');
  assert(js.includes('initChangelogModal'), 'mobile.js should include initChangelogModal');
  assert(js.includes('initSlashActionMenu'), 'mobile.js should include initSlashActionMenu');
  assert(js.includes('SLASH_ACTIONS'), 'mobile.js should include SLASH_ACTIONS');
  assert(js.includes('getSlashTriggerInfo'), 'mobile.js should include getSlashTriggerInfo');
  assert(js.includes('unreadMessagesCount'), 'mobile.js should include unreadMessagesCount');
  assert(js.includes('promptNewConversationTitle'), 'mobile.js should include promptNewConversationTitle');
  assert(js.includes('pendingInitialTitle'), 'mobile.js should include pendingInitialTitle');
  assert(js.includes('loadChangelogData'), 'mobile.js should include loadChangelogData');
  assert(js.includes('initSessionActionMenu'), 'mobile.js should include initSessionActionMenu');
  assert(js.includes('openSessionActionMenu'), 'mobile.js should include openSessionActionMenu');
  assert(js.includes('closeSessionActionMenu'), 'mobile.js should include closeSessionActionMenu');
  assert(js.includes('renameSession'), 'mobile.js should include renameSession');
  assert(!js.includes('loadSessions('), 'mobile.js should not call non-existent loadSessions; use fetchSessions');
  assert(js.includes('startNewConversation'), 'mobile.js should include startNewConversation');
  assert(js.includes('initDrawerComposer'), 'mobile.js should include initDrawerComposer');
  assert(js.includes('showToast'), 'mobile.js should include showToast');
  assert(js.includes('extractUserTurnAttachments'), 'mobile.js should include extractUserTurnAttachments');
  assert(js.includes('loadAttachmentText'), 'mobile.js should include loadAttachmentText');
  assert(js.includes('initModelPicker'), 'mobile.js should include initModelPicker');
  assert(js.includes('showWelcomeDashboard'), 'mobile.js should include showWelcomeDashboard');
  assert(js.includes('setQuickChipsVisibility'), 'mobile.js should include setQuickChipsVisibility');
  assert(js.includes('setEffort'), 'mobile.js should include setEffort');
  assert(js.includes('openUsageModal'), 'mobile.js should include openUsageModal');
  assert(js.includes('initVoiceRecognition'), 'mobile.js should include initVoiceRecognition');
  assert(js.includes('startVoiceRecording'), 'mobile.js should include startVoiceRecording');
  assert(js.includes('stopVoiceRecording'), 'mobile.js should include stopVoiceRecording');
  assert(js.includes('performChatSearch'), 'mobile.js should include performChatSearch');
  assert(js.includes('showChatSearchBar'), 'mobile.js should include showChatSearchBar');
  assert(js.includes('hideChatSearchBar'), 'mobile.js should include hideChatSearchBar');
  assert(js.includes('btn-toggle-tools'), 'mobile.js should include tool toggle logic');
  assert(js.includes('btn-google-web'), 'mobile.js should bind current session url to google web button');
  assert(js.includes('user-processing-indicator'), 'mobile.js should render user processing indicator');
  assert(js.includes('minAllowedTop'), 'mobile.js should clamp composer top position');
  assert(js.includes('renderQueuedMessages'), 'mobile.js should render queued messages');
  assert(js.includes('btn-queue-up'), 'mobile.js should handle queue reordering');
  assert(js.includes('checkAndProcessQueue'), 'mobile.js should support auto-dequeue');
  assert(js.includes('EventSource'), 'mobile.js should subscribe via EventSource');
  assert(js.includes('/api/sessions'), 'mobile.js should fetch sessions');
  assert(js.includes('/api/send'), 'mobile.js should post messages');
  assert(js.includes('loadEarlierMessages'), 'mobile.js should support loading earlier messages');
  assert(js.includes('live-thinking-card'), 'mobile.js should render live thinking card');
  assert(js.includes('formatMessageTime'), 'mobile.js should format message time');
  assert(js.includes('openReviewModal'), 'mobile.js should handle review modal');
  assert(js.includes('triggerPullRefresh'), 'mobile.js should handle pull to refresh');
  assert(js.includes('syncActiveSession'), 'mobile.js should sync active session on resume');
  assert(js.includes('requestFullscreen'), 'mobile.js should support fullscreen request');
  assert(js.includes('serviceWorker'), 'mobile.js should register service worker');
  assert(js.includes('beforeinstallprompt'), 'mobile.js should handle PWA install prompt');
  assert(js.includes('startReply'), 'mobile.js should include startReply');
  assert(js.includes('initMessageContextMenu'), 'mobile.js should include initMessageContextMenu');
  assert(js.includes('initMessageLongPress'), 'mobile.js should include initMessageLongPress');
  assert(js.includes('copyToClipboard'), 'mobile.js should include copyToClipboard helper');
  assert(js.includes('copyCodeBlock'), 'mobile.js should include copyCodeBlock handler');
  assert(js.includes('triggerFileDownload'), 'mobile.js should include triggerFileDownload handler');
  assert(js.includes("cmd: '/config'"), 'mobile.js should include /config slash action');
  assert(js.includes("'XHigh'"), 'mobile.js should map XHigh effort label');
  assert(js.includes("'Max'"), 'mobile.js should map Max effort label');
  assert(js.includes('btnCloseModelPicker'), 'mobile.js should bind btnCloseModelPicker');
  assert(js.includes('finalizeVoiceStop'), 'mobile.js should include finalizeVoiceStop to prevent dictation cutoff');
  assert(js.includes('extractCleanCodeFromDiff'), 'mobile.js should include extractCleanCodeFromDiff');
  assert(js.includes('conv-link-chip'), 'mobile.js should render conversation:// links as conv-link-chip');
  assert(js.includes('composerInput.scrollTop = composerInput.scrollHeight'), 'mobile.js should auto-scroll composer during voice dictation');
  assert(js.includes('navigatePromptHistory'), 'mobile.js should include navigatePromptHistory');
  assert(js.includes('isCursorOnFirstLine'), 'mobile.js should include isCursorOnFirstLine');
  assert(js.includes('btn-diff-show-more'), 'mobile.js should include btn-diff-show-more for large diffs');
  assert(js.includes('isVoiceStarting'), 'mobile.js should guard pending voice startup');
  assert(js.includes('isDictationShortcutAllowed'), 'mobile.js should guard Ctrl+M dictation shortcut');
  assert(js.includes('resetModalScroll'), 'mobile.js should reset modal scroll position on open');
  assert(js.includes('task-in-progress-badge'), 'mobile.js should render [/] task markers as task-in-progress-badge');
  assert(js.includes('wrapTrailingLinkArrow'), 'mobile.js should wrap trailing external link arrows to prevent orphan line wraps');
  assert(css.includes('.link-tail-nowrap'), 'mobile.css should style .link-tail-nowrap');
  assert(css.includes('.task-in-progress-badge'), 'mobile.css should style .task-in-progress-badge');
  assert(css.includes('flex: 1 1 0%;') && css.includes('min-width: 0;'), 'mobile.css should constrain .toolbar-left to prevent send button overflow');
  assert(js.includes('%%MATH_TOKEN_(\\d+)%%'), 'mobile.js should restore math tokens in single pass to avoid 11+ block collisions');
  assert(js.includes("card.getAttribute('data-cid')"), 'mobile.js should isolate AskQuestion responses by conversation cid');
  assert(js.includes('할당량 정보 없음'), 'mobile.js should handle missing quota remainingFraction without showing 0% or 100%');
  assert(js.includes("errCode === 'audio-capture'"), 'mobile.js should distinguish voice audio-capture and network errors');
  assert(js.includes('getModelBaseId') && js.includes('findModelVariantForEffort'), 'mobile.js should group model families and map effort variants');
  assert(!js.includes('Gemini 3.8 Flash'), 'mobile.js should not contain legacy Gemini 3.8 Flash preset');
  assert(js.includes('MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024'), 'mobile.js should enforce 8 MiB attachment limit aligned with agy v1.5.29');
  assert(js.includes('bucket.remainingAmount'), 'mobile.js should display count-based remainingAmount quotas');
  assert(js.includes('turn-error-card') && js.includes('error-retry-btn'), 'mobile.js should render error cards with retry buttons');
  assert(css.includes('.turn-error-card') && css.includes('.error-retry-btn'), 'mobile.css should style error cards and retry buttons');
  assert(js.includes("DEFAULT_MODEL_ID = 'gemini-4-hydrogen-medium'") && js.includes("DEFAULT_EFFORT = 'mid'"), 'mobile.js should set Gemini 4 Hydrogen (Mid) as N100 default policy');
  assert(js.includes('free-llm-banner') && js.includes('usedFreeLlm'), 'mobile.js should highlight external free LLM work responses');
  assert(css.includes('.message.assistant.free-llm .bubble'), 'mobile.css should style .message.assistant.free-llm .bubble');
  assert(js.includes('syncSessionModel') && js.includes('data.activeModel'), 'mobile.js should sync model picker with session activeModel from server');
  assert(html.includes('bulk-model-select') && html.includes('btn-apply-all-models'), 'index.html should include home bulk model switch controls');
  assert(js.includes('initBulkModelApply') && js.includes('/api/models/apply-all'), 'mobile.js should wire home bulk model switch');
  assert(css.includes('.bulk-model-card'), 'mobile.css should style .bulk-model-card');
  assert(js.includes('ensureLiveThinkingIndicator'), 'mobile.js should resume thinking indicator and auto-scroll after answering AskQuestion');
  assert(html.includes('data-action="toggle-free-llm"'), 'index.html should include per-session free LLM toggle action');
  assert(js.includes('toggleSessionFreeLlm') && js.includes('/api/sessions/free-llm') && js.includes('session-free-llm-badge'), 'mobile.js should wire per-session free LLM toggle and badge');
  assert(css.includes('.session-free-llm-badge') && css.includes('.user-free-llm-pill'), 'mobile.css should style free LLM session badge and user directive pill');

  // PWA checks
  const manifestPath = path.join(__dirname, '../public/manifest.json');
  const swPath = path.join(__dirname, '../public/sw.js');
  const icon192Path = path.join(__dirname, '../public/icons/icon-192.png');
  const icon512Path = path.join(__dirname, '../public/icons/icon-512.png');

  assert(fs.existsSync(manifestPath), 'manifest.json should exist');
  assert(fs.existsSync(swPath), 'sw.js should exist');
  assert(fs.existsSync(icon192Path), 'icon-192.png should exist');
  assert(fs.existsSync(icon512Path), 'icon-512.png should exist');

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert(manifest.display === 'fullscreen' || manifest.display === 'standalone', 'PWA display should be fullscreen or standalone');
  assert(manifest.icons && manifest.icons.length >= 2, 'manifest should have multiple icons');
  assert(html.includes('manifest.json'), 'index.html must link to manifest.json');

  const sw = fs.readFileSync(swPath, 'utf8');
  assert(sw.includes('install'), 'sw.js must handle install');
  assert(sw.includes('fetch'), 'sw.js must handle fetch');
  assert(sw.includes('/dashboard.css'), 'sw.js must cache /dashboard.css');
  assert(sw.includes('/dashboard.js'), 'sw.js must cache /dashboard.js');

  // agy v1.5.31 sync (v1.3.83)
  assert(js.includes('Preparing tool calls') && js.includes('pendingToolCount'), 'mobile.js should show queued tool call count');
  assert(js.includes('lastUsageData') && js.includes('AbortController'), 'mobile.js should keep previous usage data on refresh failure with timeout');
  assert(js.includes('probeVideoDurationSeconds') && js.includes('빈 파일은 첨부할 수 없습니다'), 'mobile.js should block empty files and zero-duration videos');
  assert(css.includes('overflow-wrap: anywhere'), 'mobile.css should not truncate long ask_question choices');

  // agy v1.5.32 sync (v1.3.84)
  assert(js.includes('MAX_IMAGE_DIMENSION = 2000') && js.includes('3.75 * 1024 * 1024'), 'mobile.js should cap image attachments at 2000px / 3.75MiB');
  assert(js.includes('prepareImageAttachment') && js.includes("'image/jpeg'"), 'mobile.js should transcode oversized images to JPEG with refreshed MIME');
  assert(js.includes('colgroup') && js.includes('Math.round((w / total) * 100 / 5) * 5'), 'mobile.js should bucket table column widths to reduce streaming jitter');
  assert(js.includes("name === 'send_message'") && js.includes('subagent'), 'mobile.js should hide raw subagent UUIDs in tool summaries');
  assert(js.includes('prevListScrollTop') && js.includes('maxListScrollTop'), 'mobile.js should clamp session list scroll on shrink re-render');
  const { renderMarkdown } = require('../media/chat');
  const linkHtml = renderMarkdown('[a](https://x.test/p "제목") [b](<https://x.test/a b> \'t2\') [c](https://x.test/f(1))');
  assert(linkHtml.includes('href="https://x.test/p"') && linkHtml.includes('title="제목"'), 'chat.js should split CommonMark link titles from destinations');
  assert(linkHtml.includes('href="https://x.test/a%20b"') && linkHtml.includes('title="t2"'), 'chat.js should handle angle-bracket destinations with titles');
  assert(linkHtml.includes('href="https://x.test/f(1)"'), 'chat.js should handle balanced parentheses in destinations');
  const tableHtml = renderMarkdown('| a | 긴설명열 |\n|---|---|\n| 1 | 설명입니다 설명입니다 |');
  assert(tableHtml.includes('<colgroup>'), 'chat.js tables should carry bucketed colgroup widths');

  // agy v1.6.0 sync (v1.3.85)
  assert(js.includes('classifyMarkdownImageHref') && js.includes('markdown-image-blocked'), 'mobile.js should block remote-host/control-char file:// markdown images');
  assert(js.includes("type: 'text', raw: '~'"), 'mobile.js should keep single tildes literal, only ~~strikethrough~~');
  assert(js.includes('modelPickerRefreshTimer') && js.includes('setInterval(fetchServerModels, 30000)'), 'model picker should auto-refresh while open');
  assert(js.includes('usageRefreshTimer') && js.includes('usageLoadInFlight'), 'usage sheet should auto-refresh while open without overlap');
  assert(js.includes('모델 적용 저장이 15초'), 'bulk model apply save should time out after 15s');
  assert(js.includes('quotaGuidanceText') && js.includes('모델 쿼터 도달'), 'quota errors should show guidance card instead of raw error');
  assert(js.includes('fetchSessionsSeq') && js.includes('fetchServerModelsSeq'), 'session/model list refreshes should ignore stale responses');
  assert(css.includes('.markdown-image'), 'mobile.css should style markdown images');
  const tildeHtml = renderMarkdown('약 ~5K/d, 경로 ~/config/app.yaml, ~~취소~~, ~하나~');
  assert(!tildeHtml.includes('<del>5K') && tildeHtml.includes('~5K/d') && tildeHtml.includes('~/config/app.yaml'), 'chat.js should keep single tildes literal');
  assert(tildeHtml.includes('<del>취소</del>') && tildeHtml.includes('~하나~'), 'chat.js should render only double-tilde strikethrough');
  const imgHtml = renderMarkdown('![원격](file://evil.example/a.png) ![로컬](file:///home/a/b.png) ![웹](https://x.test/a.png) ![제어](file:///home/a%00b.png)');
  assert(imgHtml.includes('chat-image-blocked') && !imgHtml.includes('evil.example'), 'chat.js should block remote-host file:// images');
  assert(!imgHtml.includes('%00'), 'chat.js should block control-char file:// images');
  assert(imgHtml.includes('data-url="file:///home/a/b.png"'), 'chat.js should turn local file images into links');
  assert(imgHtml.includes('<img class="chat-image" src="https://x.test/a.png"'), 'chat.js should render web images as img');

  // agy v1.6.1 sync (v1.3.86)
  assert(js.includes('classifyMarkdownLinkHref') && js.includes('markdown-link-blocked'), 'mobile.js should block dangerous-scheme/loopback markdown links');
  assert(js.includes('(첨부 미디어)'), 'mobile.js should label media-only queued/reply/rewind turns');
  assert(js.includes('isLoopbackHost') && js.includes('markdownUrlHost'), 'mobile.js should validate link/image hosts');
  const serverSrc = fs.readFileSync(path.join(__dirname, '../server.mjs'), 'utf8');
  assert(serverSrc.includes("img-src 'self' https: data: blob:"), 'server should serve img-src CSP on HTML');
  const chatSrc = fs.readFileSync(path.join(__dirname, '../media/chat.js'), 'utf8');
  assert(chatSrc.includes('classifyChatLinkHref') && chatSrc.includes('codeEl.textContent'), 'chat.js should validate links and copy via textContent');
  const linkSecHtml = renderMarkdown('[ok](https://x.test/p) [js](javascript:alert(1)) [local](http://127.0.0.1:8789/) [data](data:text/html,hi) [mail](mailto:a@b.test)');
  assert(linkSecHtml.includes('href="https://x.test/p"') && linkSecHtml.includes('title="https://x.test/p"'), 'chat.js should keep https links with hover destination title');
  assert(!linkSecHtml.includes('href="javascript:') && linkSecHtml.includes('chat-link-blocked'), 'chat.js should block javascript: links');
  assert(!linkSecHtml.includes('href="http://127.0.0.1:8789/"'), 'chat.js should block loopback links');
  assert(!linkSecHtml.includes('href="data:text/html'), 'chat.js should block data: links');
  assert(linkSecHtml.includes('href="mailto:a@b.test"'), 'chat.js should keep mailto links');
  const httpImgHtml = renderMarkdown('![평문](http://x.test/a.png) ![보안](https://x.test/a.png) ![로컬](http://127.0.0.1:8789/a.png)');
  assert(httpImgHtml.includes('chat-image-blocked') && !httpImgHtml.includes('src="http://x.test/a.png"'), 'chat.js should block cleartext non-loopback http images');
  assert(httpImgHtml.includes('src="https://x.test/a.png"') && httpImgHtml.includes('src="http://127.0.0.1:8789/a.png"'), 'chat.js should keep https and loopback http images');
  const shellHtml = renderMarkdown('경로 $HOME/bin 과 $host:8789/path 그리고 수식 $x+1$');
  assert(shellHtml.includes('$HOME/bin') && shellHtml.includes('$host:8789/path'), 'chat.js should not treat shell vars/URLs as math');
  assert(shellHtml.includes('inline-math') || shellHtml.includes('katex'), 'chat.js should still render real inline math');
  const codeHtml = renderMarkdown('```js\nconst a = 1;\n\n\nconst b = 2;\n```');
  assert(codeHtml.includes('const a = 1;\n\n\nconst b = 2;'), 'chat.js should preserve consecutive blank lines in code blocks');

  // agy v1.6.2 sync (v1.3.87)
  assert(js.includes('encodeMarkdownHref'), 'mobile.js should percent-encode markdown hrefs with spaces/non-ASCII');
  const { renderQuestionCardHtml } = require('../media/chat');
  const qHtml = renderQuestionCardHtml({ isPending: true, questions: [
    { question: '첫째?', options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }] },
    { question: '둘째?', is_multi_select: true, options: [{ id: 'c', text: 'C' }] }
  ] }, 7);
  assert((qHtml.match(/class="question-card /g) || []).length === 1, 'chat.js should group related questions into one card');
  assert((qHtml.match(/class="question-section"/g) || []).length === 2, 'chat.js grouped card should carry one section per question');
  assert(qHtml.includes('질문 (2개)') && qHtml.includes('question-other-input'), 'chat.js grouped card should label count and offer write-in');
  assert(chatSrc.includes("querySelectorAll('.question-section')"), 'chat.js should submit all grouped responses at once');
  const encHtml = renderMarkdown('[문서](<https://x.test/한글 파일.pdf>) ![그림](<https://x.test/그림 1.png>) [기존](https://x.test/a%20b)');
  assert(encHtml.includes('href="https://x.test/%ED%95%9C%EA%B8%80%20%ED%8C%8C%EC%9D%BC.pdf"'), 'chat.js should encode non-ASCII/space link destinations');
  assert(encHtml.includes('src="https://x.test/%EA%B7%B8%EB%A6%BC%201.png"'), 'chat.js should encode non-ASCII/space image destinations');
  assert(encHtml.includes('href="https://x.test/a%20b"') && !encHtml.includes('%2520'), 'chat.js should not double-encode existing %XX');
  const chatCss = fs.readFileSync(path.join(__dirname, '../media/chat.css'), 'utf8');
  assert(chatCss.includes('overflow-wrap: anywhere'), 'chat.css should not overflow long ask_question choices');

  // agy v1.6.3 sync (v1.3.88)
  assert(js.includes('latestErrorMessage') && js.includes('turn failed'), 'mobile.js should show latest error instead of generic turn failed');
  assert(js.includes('capturePendingQuestionState') && js.includes('restorePendingQuestionState'), 'mobile.js should preserve pending question selection/write-in across re-renders');
  assert(js.includes('modelListScrollTop') && js.includes('usageScrollTops'), 'mobile.js should keep model/usage position when quota data finishes loading');
  assert(js.includes('dismissedSlashQuery') && js.includes('lastSlashEscapeAt'), 'mobile.js Esc should not reopen dismissed slash menu and double-Esc clears slash token');
  assert(chatSrc.includes('capturePendingQuestionState'), 'chat.js should preserve pending question state across re-renders');
  const { groupConsecutiveTurns } = require('../media/chat');
  const working = groupConsecutiveTurns([
    { role: 'user', content: '해줘', index: 1 },
    { role: 'assistant', thinking: '생각', content: '중간 답글', index: 2 },
    { role: 'assistant', toolCalls: [{ name: 'run_command', args: { CommandLine: 'ls' } }], index: 3 }
  ]);
  const workingItems = working[working.length - 1].items;
  assert(workingItems.some(it => it.type === 'interim' && it.content === '중간 답글'), 'chat.js should keep interim reply when a tool call follows thinking+reply');
  assert(workingItems.some(it => it.type === 'working_indicator'), 'chat.js working state should still show working indicator');
  const thoughtOnly = groupConsecutiveTurns([
    { role: 'user', content: '해줘', index: 1 },
    { role: 'assistant', thinking: '짧음', content: '', index: 2, timestamp: '2026-12-24T00:00:00Z' },
    { role: 'assistant', thinking: '짧음2', content: '답', index: 3, timestamp: '2026-12-24T00:10:00Z' }
  ]);
  const thoughtGroup = thoughtOnly[thoughtOnly.length - 1].items.find(it => it.type === 'thought_group');
  assert(thoughtGroup && thoughtGroup.duration === '4s', 'chat.js Thought for total should sum thought steps only, not reply elapsed time');
  const errTurns = groupConsecutiveTurns([
    { role: 'user', content: '해줘', index: 1 },
    { role: 'assistant', isError: true, content: 'turn failed', shortError: '최신 오류 메시지', index: 2 }
  ]);
  const errItems = errTurns[errTurns.length - 1].items;
  assert(errItems.some(it => it.type === 'content' && it.content === '최신 오류 메시지'), 'chat.js should replace generic turn failed with latest error');

  // agy v1.6.4 sync (v1.3.89)
  assert(js.includes('quotaInfoLink') && js.includes('자세히 보기'), 'mobile.js should keep quota info/upgrade link with query params');
  assert(js.includes('quotaGuidanceText(errMsg, false)'), 'mobile.js quota card should not repeat headline in body');
  assert(js.includes('hasOtherSelectableModelFamily'), 'mobile.js should hide switch-model when no other model family is selectable');
  assert(js.includes('cleanUsageText') && js.includes('cleanUsageText(group.description)'), 'mobile.js should strip control chars from /usage descriptions');
  assert(js.includes('autoSubmitted') && js.includes('isSingleQuestion'), 'mobile.js single-select question click should submit immediately');
  assert((css.match(/overflow-wrap: anywhere/g) || []).length >= 4, 'mobile.css should wrap long /usage descriptions');
  assert(chatSrc.includes('shouldAutoSubmitQuestionClick'), 'chat.js should auto-submit single-select question clicks');
  const { shouldAutoSubmitQuestionClick } = require('../media/chat');
  assert(shouldAutoSubmitQuestionClick({ questionCount: 1, isMulti: false, isOther: false, selectionText: '' }) === true, 'single question single-select click submits');
  assert(shouldAutoSubmitQuestionClick({ questionCount: 1, isMulti: true, isOther: false, selectionText: '' }) === false, 'multi-select click only toggles');
  assert(shouldAutoSubmitQuestionClick({ questionCount: 1, isMulti: false, isOther: true, selectionText: '' }) === false, 'write-in click does not submit');
  assert(shouldAutoSubmitQuestionClick({ questionCount: 2, isMulti: false, isOther: false, selectionText: '' }) === false, 'grouped questions submit via button');
  assert(shouldAutoSubmitQuestionClick({ questionCount: 1, isMulti: false, isOther: false, selectionText: '드래그' }) === false, 'drag text selection does not submit');

  console.log('✅ test-mobile-ui-assets passed!');
}

run();
