(function () {
  'use strict';

  // Elements
  const headerTitle = document.getElementById('current-session-title');
  const headerBadge = document.getElementById('current-session-badge');
  const headerSubtitle = document.getElementById('current-session-subtitle');
  const btnHome = document.getElementById('btn-home');
  const drawer = document.getElementById('drawer');
  const drawerBackdrop = document.getElementById('drawer-backdrop');
  const sessionListEl = document.getElementById('session-list');
  const sessionCountBadge = document.getElementById('session-count-badge');
  const sessionSearchInput = document.getElementById('session-search');
  const chatContainer = document.getElementById('chat-container');
  const chatHistory = document.getElementById('chat-history');
  const emptyState = document.getElementById('empty-state');
  const composerInput = document.getElementById('composer-input');
  const btnSend = document.getElementById('btn-send');
  const btnScrollBottom = document.getElementById('btn-scroll-bottom');
  const scrollBottomBadge = document.getElementById('scroll-bottom-badge');
  let unreadMessagesCount = 0;
  let pendingInitialTitle = null;
  const filePicker = document.getElementById('file-picker');
  const btnAttach = document.getElementById('btn-attach');
  const btnToggleQuickChips = document.getElementById('btn-toggle-quick-chips');
  const composerQuickChips = document.getElementById('composer-quick-chips');
  const attachmentPreviewBar = document.getElementById('attachment-preview-bar');

  // Reply Context Elements
  const replyPreviewBar = document.getElementById('reply-preview-bar');
  const replyPreviewAuthor = document.getElementById('reply-preview-author');
  const replyPreviewText = document.getElementById('reply-preview-text');
  const btnCancelReply = document.getElementById('btn-cancel-reply');
  let activeReplyTarget = null;

  // Message Bubble Context Menu Elements (Long-press & Reply)
  const messageContextMenu = document.getElementById('message-context-menu');
  const messageContextBackdrop = document.getElementById('message-context-backdrop');
  const msgActionRewind = document.getElementById('msg-action-rewind');
  const msgActionReview = document.getElementById('msg-action-review');
  const msgActionSpeakText = document.getElementById('msg-action-speak-text');
  let activeContextMenuTurn = null;

  // In-chat Search Elements
  const chatSearchBar = document.getElementById('chat-search-bar');
  const chatSearchInput = document.getElementById('chat-search-input');
  const chatSearchCount = document.getElementById('chat-search-count');
  const chatSearchNav = document.getElementById('chat-search-nav');
  const btnSearchPrev = document.getElementById('btn-search-prev');
  const btnSearchNext = document.getElementById('btn-search-next');
  const btnSearchClose = document.getElementById('btn-search-close');

  // Model Picker Elements
  const btnModelPicker = document.getElementById('btn-model-picker');
  const btnCloseModelPicker = document.getElementById('btn-close-model-picker');
  const modelPickerName = document.getElementById('model-picker-name');
  const modelPickerSheet = document.getElementById('model-picker-sheet');
  const modelPickerBackdrop = document.getElementById('model-picker-backdrop');
  const modelSheetList = document.getElementById('model-sheet-list');
  const btnViewUsage = document.getElementById('btn-view-usage');
  const modelEffortGroup = document.getElementById('model-effort-group');

  // Usage & Quotas Elements
  const usageModalSheet = document.getElementById('usage-modal-sheet');
  const usageModalBackdrop = document.getElementById('usage-modal-backdrop');
  const usageSheetContent = document.getElementById('usage-sheet-content');
  const btnCloseUsage = document.getElementById('btn-close-usage');

  // Voice Recording Elements
  const btnVoice = document.getElementById('btn-voice');
  const voiceRecordingBar = document.getElementById('voice-recording-bar');
  const voiceRecTimer = document.getElementById('voice-rec-timer');
  const btnVoiceStop = document.getElementById('btn-voice-stop');
  const btnVoiceCancel = document.getElementById('btn-voice-cancel');

  // Drawer New Conversation Elements
  const drawerComposerInput = document.getElementById('drawer-composer-input');
  const btnDrawerSend = document.getElementById('btn-drawer-send');
  const btnDrawerNew = document.getElementById('btn-drawer-new');
  const btnDrawerModelPicker = document.getElementById('btn-drawer-model-picker');
  const drawerModelName = document.getElementById('drawer-model-name');

  let allSessions = { agy: [], claude: [], codex: [], other: [] };
  let currentSession = null;
  let activeEventSource = null;
  let isAutoScroll = true;
  let pendingAttachments = [];

  let searchHideTimer = null;
  let matchedMarks = [];
  let currentMatchIndex = -1;

  // --- Utility Functions ---

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // agy v1.6.0: 마크다운 이미지 file:// 원격 호스트·제어문자 차단.
  // 로컬 file 이미지는 브라우저가 직접 못 여므로 파일 미리보기 링크로 바꾼다.
  // agy v1.6.1: 비루프백 http:// 평문 이미지도 차단한다(https·data·blob·상대경로·루프백 http는 유지).
  function markdownUrlHost(raw) {
    const m = String(raw || '').trim().match(/^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]+)/i);
    if (!m) return '';
    let authority = m[1];
    const at = authority.lastIndexOf('@');
    if (at >= 0) authority = authority.slice(at + 1);
    if (authority.startsWith('[')) {
      const end = authority.indexOf(']');
      return (end > 0 ? authority.slice(1, end) : authority).toLowerCase();
    }
    return authority.split(':')[0].toLowerCase();
  }
  function isLoopbackHost(host) {
    const h = String(host || '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost')
      || /^127(?:\.\d{1,3}){3}$/.test(h)
      || h === '0.0.0.0' || h === '::1' || h === '::';
  }
  function classifyMarkdownImageHref(href) {
    const raw = String(href || '');
    if (/[\u0000-\u001f\u007f]/.test(raw) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(raw)) return 'blocked';
    if (/^(?:javascript|vbscript):/i.test(raw.trim())) return 'blocked';
    const fileHost = raw.match(/^file:\/\/([^/]*)/i);
    if (fileHost) {
      const host = fileHost[1].toLowerCase();
      return (host === '' || host === 'localhost') ? 'local-file' : 'blocked';
    }
    if (/^file:/i.test(raw)) return 'local-file';
    if (/^http:\/\//i.test(raw.trim()) && !isLoopbackHost(markdownUrlHost(raw))) return 'blocked';
    return 'remote';
  }
  // agy v1.6.1: 마크다운 링크는 http/https(비루프백)·상대경로·mailto만 열고,
  // javascript/data 등 위험 스킴과 루프백·미지정 주소는 클릭 불가 텍스트로 둔다.
  // 보는 기기의 루프백은 N100이 아니므로 원격 화면에서 여는 것은 오작동·오인 대상이다.
  // agy v1.6.2: 공백·비ASCII 문자가 든 마크다운 링크/이미지 목적지를
  // 퍼센트 인코딩한다(기존 %XX는 그대로 둔다). 파일 미리보기 경로는 원본 유지.
  function encodeMarkdownHref(href) {
    return String(href || '').replace(/%[0-9A-Fa-f]{2}|[\s<>"`^\\{|}\u007f-\u{10FFFF}]/gu,
      (m) => (m.startsWith('%') ? m : encodeURIComponent(m)));
  }
  function classifyMarkdownLinkHref(href) {
    const raw = String(href || '').trim();
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(raw)) return 'blocked';
    if (/^(?:#|\/|\.\/|\.\.\/|\?)/.test(raw)) return 'internal';
    if (/^mailto:/i.test(raw)) return 'external';
    if (/^(?:https?:)?\/\//i.test(raw)) {
      return isLoopbackHost(markdownUrlHost(raw)) ? 'blocked' : 'external';
    }
    return 'blocked';
  }

  // agy v1.6.0: 쿼터 오류 원문에서 리셋 시각만 뽑아 안내 문구에 붙인다.
  function quotaResetLabel(msg) {
    const m = String(msg || '').match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/);
    if (!m) return '';
    const d = new Date(m[0].replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function isQuotaErrorText(msg) {
    return /429|Individual quota reached|QUOTA_EXHAUSTED|quota|rate[ _-]?limit|exhausted|usage limit|쿼터/i.test(String(msg || ''));
  }
  // agy v1.6.4: 쿼터 안내에서 같은 말을 반복하지 않고(카드 제목과 본문),
  // 원문에 안내/업그레이드 링크가 있으면 쿼리 파라미터까지 그대로 살린다.
  function quotaInfoLink(msg) {
    const m = String(msg || '').match(/https:\/\/[^\s<>"')\]]+/);
    if (!m) return '';
    return m[0].replace(/[.,;]+$/, '');
  }
  function quotaGuidanceText(msg, includeHeadline = true) {
    const reset = quotaResetLabel(msg);
    const headline = includeHeadline ? '모델 쿼터에 도달했습니다. ' : '';
    return headline + '다른 모델을 선택하거나 초기화를 기다려 주세요.'
      + (reset ? ` (초기화 예정: ${reset})` : '');
  }
  // agy v1.6.4: 바꿀 수 있는 다른 모델 계열이 없으면 '모델 변경'을 숨긴다.
  // 모델 목록을 아직 못 받았으면(빈 목록) 기존처럼 보여준다.
  function hasOtherSelectableModelFamily() {
    try {
      if (!Array.isArray(availableModels) || availableModels.length === 0) return true;
      const bases = new Set(availableModels.filter(m => m && !m.disabled)
        .map(m => String(m.id || '').replace(/-(low|medium|high|xhigh|max|thinking|disabled)$/i, '')));
      return bases.size > 1;
    } catch (e) { return true; }
  }
  // agy v1.6.4: /usage 긴 설명의 제어문자를 지워 줄바꿈이 깨지지 않게 한다.
  function cleanUsageText(text) {
    return String(text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  }

  // agy v1.6.3: 오류 행에는 일반적인 'turn failed' 대신 턴의 최신 오류
  // 메시지를 보여주고, 단계/토큰 한도 사유 뒤에는 최신 오류를 덧붙인다.
  function latestErrorMessage(turn, fallback) {
    const primary = String(turn?.errorMessage || fallback || '').trim();
    const detail = String(turn?.shortError || '').trim()
      || String(turn?.fullError || '').trim().split('\n')[0].trim();
    if (!detail || detail === primary) return primary;
    if (!primary || /^turn failed\.?$/i.test(primary)) return detail;
    if (/(step|token)[ -]?limit/i.test(primary) && !primary.includes(detail)) {
      return `${primary} — ${detail}`;
    }
    return primary;
  }

  // --- Markdown Parser with Marked.js & GFM Support (Dashboard Grade) ---
  if (typeof marked !== 'undefined' && marked.use) {
    const defaultTable = marked.Renderer.prototype.table;
    marked.use({
      gfm: true,
      breaks: true,
      tokenizer: {
        // agy v1.6.0: 단일 물결표(~5K/d, ~/경로)는 리터럴로 두고 ~~취소선~~만 인정한다.
        del(src) {
          const m = /^~~(?=[^\s~])((?:\\[\s\S]|[^\\])*?(?:\\[\s\S]|[^\s~\\]))~~(?=[^~]|$)/.exec(src);
          if (m) return { type: 'del', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
          if (src.startsWith('~')) return { type: 'text', raw: '~', text: '~' };
          return false;
        }
      },
      renderer: {
        image(token) {
          const href = token.href || '';
          const alt = token.text || '';
          const kind = classifyMarkdownImageHref(href);
          if (kind === 'blocked') {
            return `<span class="markdown-image-blocked">${escapeHtml(alt)}</span>`;
          }
          if (kind === 'local-file') {
            return `<a class="markdown-link file-preview-link" href="#" data-file-path="${escapeHtml(href)}"><span class="link-icon-nowrap"><span class="file-icon">🖼️</span>&nbsp;</span>${escapeHtml(alt || '이미지')}</a>`;
          }
          const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
          return `<img class="markdown-image" src="${escapeHtml(encodeMarkdownHref(href))}" alt="${escapeHtml(alt)}"${title} loading="lazy">`;
        },
        table(token) {
          const html = defaultTable.call(this, token);
          // agy v1.5.32: 헤더·완성 행 기준 열 너비를 5% 단위로 양자화해
          // 스트리밍 토큰 도착 시 표가 가로로 흔들리는 것을 완화한다.
          const header = Array.isArray(token.header) ? token.header : [];
          const rows = Array.isArray(token.rows) ? token.rows : [];
          if (header.length === 0) return `<div class="table-container">${html}</div>`;
          const weights = header.map((cell, i) => {
            let maxLen = String(cell?.text || '').length;
            for (const row of rows) maxLen = Math.max(maxLen, String(row?.[i]?.text || '').length);
            return Math.min(40, Math.max(4, maxLen));
          });
          const total = weights.reduce((a, b) => a + b, 0) || 1;
          const colgroup = '<colgroup>' + weights.map(w =>
            `<col width="${Math.max(10, Math.round((w / total) * 100 / 5) * 5)}%">`).join('') + '</colgroup>';
          return `<div class="table-container">${html.replace(/<table([^>]*)>/, `<table$1>${colgroup}`)}</div>`;
        },
        code(token) {
          const lang = token.lang ? token.lang.trim() : 'code';
          const cleanCode = token.text || '';
          return `
            <div class="code-block">
              <div class="code-header">
                <span>${escapeHtml(lang)}</span>
                <button class="copy-btn" type="button" title="코드 복사" aria-label="코드 복사">복사</button>
              </div>
              <pre><code>${escapeHtml(cleanCode)}</code></pre>
            </div>
          `;
        },
        link(token) {
          const href = token.href || '#';
          const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
          const text = this.parser.parseInline(token.tokens);

          // Local file link detection (file:// scheme or local filesystem paths)
          // agy v1.6.1: 원격 호스트 file://는 미리보기로 열지 않는다.
          const fileHostMatch = href.match(/^file:\/\/([^/]*)/i);
          if (fileHostMatch && fileHostMatch[1] && fileHostMatch[1].toLowerCase() !== 'localhost') {
            return `<span class="markdown-link-blocked" title="${escapeHtml(href)}">${text}</span>`;
          }
          const isFile = href.startsWith('file://') || href.startsWith('/home/') || href.startsWith('/tmp/');
          if (isFile) {
            return `<a class="markdown-link file-preview-link" href="#" data-file-path="${escapeHtml(href)}"${title}><span class="link-icon-nowrap"><span class="file-icon">📄</span>&nbsp;</span>${text}</a>`;
          }

          if (href.startsWith('conversation://')) {
            const cid = href.slice('conversation://'.length);
            return `<button type="button" class="conv-link-chip" data-conv-id="${escapeHtml(cid)}" title="클릭하여 세션 열기 또는 ID 복사">💬 ${text}</button>`;
          }

          const linkKind = classifyMarkdownLinkHref(href);
          if (linkKind === 'blocked') {
            return `<span class="markdown-link-blocked" title="${escapeHtml(href)}">${text}</span>`;
          }
          // agy v1.6.1: 제목이 없으면 목적지를 title로 보여 호버에서 확인하게 한다.
          const hoverTitle = token.title ? title : ` title="${escapeHtml(href)}"`;
          if (linkKind === 'internal') {
            return `<a class="markdown-link" href="${escapeHtml(encodeMarkdownHref(href))}"${hoverTitle}>${text}</a>`;
          }
          const wrappedText = typeof wrapTrailingLinkArrow === 'function'
            ? wrapTrailingLinkArrow(text)
            : `${text}<span class="external-link-arrow" aria-hidden="true">&nbsp;↗</span>`;
          return `<a class="markdown-link external-web-link" href="${escapeHtml(encodeMarkdownHref(href))}"${hoverTitle} target="_blank" rel="noopener">${wrappedText}</a>`;
        }
      }
    });
  }

  // --- LaTeX / Math Symbol Map for Robust Fallback & Direct Replacements ---
  const LATEX_SYMBOLS = {
    '\\rightarrow': '→', '\\to': '→',
    '\\leftarrow': '←', '\\gets': '←',
    '\\Rightarrow': '⇒', '\\Leftarrow': '⇐',
    '\\leftrightarrow': '↔', '\\Leftrightarrow': '⇔',
    '\\uparrow': '↑', '\\downarrow': '↓',
    '\\nearrow': '↗', '\\searrow': '↘', '\\swarrow': '↙', '\\nwarrow': '↖',
    '\\pm': '±', '\\mp': '∓',
    '\\times': '×', '\\div': '÷', '\\cdot': '·', '\\bullet': '•',
    '\\neq': '≠', '\\ne': '≠',
    '\\le': '≤', '\\leq': '≤',
    '\\ge': '≥', '\\geq': '≥',
    '\\approx': '≈', '\\sim': '∼', '\\equiv': '≡',
    '\\ll': '≪', '\\gg': '≫',
    '\\in': '∈', '\\notin': '∉',
    '\\subset': '⊂', '\\subseteq': '⊆',
    '\\supset': '⊃', '\\supseteq': '⊇',
    '\\cup': '∪', '\\cap': '∩', '\\emptyset': '∅',
    '\\forall': '∀', '\\exists': '∃', '\\nexists': '∄',
    '\\neg': '¬', '\\land': '∧', '\\lor': '∨',
    '\\infty': '∞', '\\sum': '∑', '\\prod': '∏', '\\int': '∫',
    '\\partial': '∂', '\\nabla': '∇',
    '\\degree': '°', '\\circ': '°', '\\ast': '∗', '\\star': '⋆',
    '\\alpha': 'α', '\\beta': 'β', '\\gamma': 'γ', '\\delta': 'δ',
    '\\epsilon': 'ε', '\\zeta': 'ζ', '\\eta': 'η', '\\theta': 'θ',
    '\\iota': 'ι', '\\kappa': 'κ', '\\lambda': 'λ', '\\mu': 'μ',
    '\\nu': 'ν', '\\xi': 'ξ', '\\pi': 'π', '\\rho': 'ρ',
    '\\sigma': 'σ', '\\tau': 'τ', '\\upsilon': 'υ', '\\phi': 'φ',
    '\\chi': 'χ', '\\psi': 'ψ', '\\omega': 'ω',
    '\\Gamma': 'Γ', '\\Delta': 'Δ', '\\Theta': 'Θ', '\\Lambda': 'Λ',
    '\\Xi': 'Ξ', '\\Pi': 'Π', '\\Sigma': 'Σ', '\\Phi': 'Φ',
    '\\Psi': 'Ψ', '\\Omega': 'Ω',
    '\\dots': '…', '\\ldots': '…', '\\cdots': '⋯'
  };

  function replaceLatexSymbols(str) {
    if (!str) return '';
    let res = str;
    for (const [cmd, sym] of Object.entries(LATEX_SYMBOLS)) {
      const esc = cmd.replace(/\\/g, '\\\\');
      const reg = new RegExp(esc + '(?![a-zA-Z])', 'g');
      res = res.replace(reg, sym);
    }
    return res;
  }

  function renderMathExpression(expr, isDisplay = false) {
    const trimmed = (expr || '').trim();
    if (!trimmed) return '';

    // 1. KaTeX 사용 가능 시 완전한 KaTeX 렌더링
    if (typeof katex !== 'undefined' && typeof katex.renderToString === 'function') {
      try {
        return katex.renderToString(trimmed, {
          displayMode: isDisplay,
          throwOnError: false
        });
      } catch (err) {
        console.warn('KaTeX render error:', err);
      }
    }

    // 2. Fallback: LaTeX 심볼 변환 + 인라인/블록 태그
    const replaced = replaceLatexSymbols(escapeHtml(trimmed));
    return isDisplay
      ? `<div class="math-block">${replaced}</div>`
      : `<span class="inline-math">${replaced}</span>`;
  }

  function fallbackParseMarkdown(text) {
    let parsed = text;
    // 1. Code blocks
    const codeBlocks = [];
    parsed = parsed.replace(/```([a-zA-Z0-9_\-\.]*)\n([\s\S]*?)```/g, (match, lang, code) => {
      const idx = codeBlocks.length;
      const cleanLang = lang.trim() || 'code';
      const cleanCode = code.replace(/\n$/, '');
      const blockHtml = `
        <div class="code-block">
          <div class="code-header">
            <span>${escapeHtml(cleanLang)}</span>
            <button class="copy-btn" type="button" title="코드 복사" aria-label="코드 복사">복사</button>
          </div>
          <pre><code>${escapeHtml(cleanCode)}</code></pre>
        </div>
      `;
      codeBlocks.push(blockHtml);
      return `__CODE_BLOCK_${idx}__`;
    });

    // 2. Tables
    parsed = parsed.replace(/^\|(.+)\|\r?\n\|([-: |]+)\|\r?\n((?:\|.*\|\r?\n?)*)/gm, (match, headerLine, alignLine, bodyLines) => {
      const formatCell = (c) => {
        let t = escapeHtml(c);
        t = t.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
        t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
        t = t.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
        t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>');
        return t;
      };
      const headers = headerLine.split('|').map(h => h.trim()).filter(h => h.length > 0);
      const rows = bodyLines.trim().split('\n').map(row => row.split('|').map(c => c.trim()).filter(c => c.length > 0));
      let ths = headers.map(h => `<th>${formatCell(h)}</th>`).join('');
      let trs = rows.map(r => `<tr>${r.map(c => `<td>${formatCell(c)}</td>`).join('')}</tr>`).join('');
      return `<div class="table-container"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
    });

    // 3. Headings
    parsed = parsed.replace(/^### (.*$)/gim, '<h3>$1</h3>');
    parsed = parsed.replace(/^## (.*$)/gim, '<h2>$1</h2>');
    parsed = parsed.replace(/^# (.*$)/gim, '<h1>$1</h1>');
    parsed = parsed.replace(/^---$/gim, '<hr>');

    // 4. Inline formatting
    // agy v1.6.0: 폴백 파서도 이미지 file:// 원격 호스트·제어문자를 차단하고,
    // 단일 물결표는 리터럴로 두며 ~~취소선~~만 인정한다.
    parsed = parsed.replace(/!\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^()\s]|\([^()\s]*\))+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g,
      (m, label, angleHref, bareHref) => {
        const href = (angleHref || bareHref || '').replace(/\\([()\[\]])/g, '$1');
        const kind = classifyMarkdownImageHref(href);
        if (kind === 'blocked') return `<span class="markdown-image-blocked">${escapeHtml(label)}</span>`;
        if (kind === 'local-file') return `<a class="markdown-link file-preview-link" href="#" data-file-path="${escapeHtml(href)}">${escapeHtml(label || '이미지')}</a>`;
        return `<img class="markdown-image" src="${escapeHtml(encodeMarkdownHref(href))}" alt="${escapeHtml(label)}" loading="lazy">`;
      });
    parsed = parsed.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    parsed = parsed.replace(/`([^`\n]+)`/g, (m, c) => `<code>${escapeHtml(c)}</code>`);
    parsed = parsed.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    parsed = parsed.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    // agy v1.5.32: CommonMark title이 목적지에 섞이지 않게 분리 (marked 경로는 token.title 기존 처리)
    parsed = parsed.replace(/\[((?:\\.|[^\]\\])+)\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^()\s]|\([^()\s]*\))+))(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'|\(([^)\n]*)\)))?\s*\)/g,
      (m, label, angleHref, bareHref, dqTitle, sqTitle, parenTitle) => {
        const href = (angleHref || bareHref || '').replace(/\\([()\[\]])/g, '$1');
        const title = dqTitle || sqTitle || parenTitle || '';
        const cleanLabel = label.replace(/\\([\[\]])/g, '$1');
        const titleAttr = ` title="${escapeHtml(title || href)}"`;
        // agy v1.6.1: 폴백 파서도 링크 스킴·루프백 검증을 marked 경로와 맞춘다.
        const fbFileHost = href.match(/^file:\/\/([^/]*)/i);
        if (fbFileHost && fbFileHost[1] && fbFileHost[1].toLowerCase() !== 'localhost') {
          return `<span class="markdown-link-blocked"${titleAttr}>${escapeHtml(cleanLabel)}</span>`;
        }
        if (href.startsWith('file://') || href.startsWith('/home/') || href.startsWith('/tmp/')) {
          return `<a class="markdown-link file-preview-link" href="#" data-file-path="${escapeHtml(href)}"${titleAttr}>${escapeHtml(cleanLabel)}</a>`;
        }
        const fbKind = classifyMarkdownLinkHref(href);
        if (fbKind === 'blocked') {
          return `<span class="markdown-link-blocked"${titleAttr}>${escapeHtml(cleanLabel)}</span>`;
        }
        if (fbKind === 'internal') {
          return `<a class="markdown-link" href="${escapeHtml(encodeMarkdownHref(href))}"${titleAttr}>${escapeHtml(cleanLabel)}</a>`;
        }
        return `<a class="markdown-link" href="${escapeHtml(encodeMarkdownHref(href))}"${titleAttr} target="_blank" rel="noopener">${escapeHtml(cleanLabel)}</a>`;
      });
    parsed = parsed.replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>');
    parsed = parsed.replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');

    // Paragraphs
    const paragraphs = parsed.split(/\n{2,}/);
    parsed = paragraphs
      .map(p => {
        p = p.trim();
        if (!p) return '';
        if (p.startsWith('__CODE_BLOCK_') || p.startsWith('<ul>') || p.startsWith('<details') || p.startsWith('<div') || p.startsWith('<h') || p.startsWith('<hr')) {
          return p;
        }
        return `<p>${p.replace(/\n/g, '<br>')}</p>`;
      })
      .join('');

    codeBlocks.forEach((block, idx) => {
      parsed = parsed.replace(`__CODE_BLOCK_${idx}__`, block);
    });

    return parsed;
  }

  function renderMarkdown(rawText) {
    if (!rawText) return '';
    let text = String(rawText);

    // 1. 코드 블록 및 인라인 코드 임시 보호 (코드 안의 $나 \를 수식 변환으로부터 보호)
    const codeProtections = [];
    text = text.replace(/```[a-zA-Z0-9_\-\.]*\n[\s\S]*?```/g, (m) => {
      const idx = codeProtections.length;
      codeProtections.push(m);
      return `%%PROTECTED_CODE_${idx}%%`;
    });
    text = text.replace(/`[^`\n]+`/g, (m) => {
      const idx = codeProtections.length;
      codeProtections.push(m);
      return `%%PROTECTED_CODE_${idx}%%`;
    });

    // 2. 수식 및 기호 추출 (블록 수식 $$...$$ 및 인라인 수식 $...$)
    const mathTokens = [];

    // 2-1. 블록 수식 $$ ... $$
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (m, expr) => {
      const idx = mathTokens.length;
      const html = `<div class="math-block">${renderMathExpression(expr, true)}</div>`;
      mathTokens.push(html);
      return `%%MATH_TOKEN_${idx}%%`;
    });

    // 2-2. 인라인 수식 $ ... $
    text = text.replace(/(?<!\$)\$(?!\$)([^\$\n]+?)(?<!\$)\$(?!\$)/g, (m, expr) => {
      const trimmed = expr.trim();
      // 단순 금액 기호 ($10, $50.00 등)는 수식 치환 제외
      if (/^\d+(?:\.\d+)?$/.test(trimmed)) return m;
      // 셸 변수 및 URL/경로 패턴 ($var/..., $host:$port 등)은 수식 치환 제외
      if (/^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z0-9_\-\.]+)+$/.test(trimmed)) return m;
      if (/^[A-Za-z_][A-Za-z0-9_]*:[0-9]+(?:\/[A-Za-z0-9_\-\.]+)*$/.test(trimmed)) return m;
      if (expr.includes('://') || (expr.includes('/') && !expr.includes('\\'))) {
        return m;
      }

      const idx = mathTokens.length;
      const html = renderMathExpression(trimmed, false);
      mathTokens.push(html);
      return `%%MATH_TOKEN_${idx}%%`;
    });

    // 2-3. $ 기호 없이 본문에 노출된 일반 LaTeX 기호 치환 (\rightarrow 등)
    text = replaceLatexSymbols(text);

    // 2-3.5. conversation:// 마크다운 링크 및 오토링크를 세션 배지 토큰으로 치환 (코드 블록은 이미 보호됨)
    text = text.replace(/\[([^\]]+)\]\(conversation:\/\/([a-zA-Z0-9\-]+)\)/g, (m, label, cid) => {
      const idx = mathTokens.length;
      const shortId = cid.slice(0, 8);
      const safeLabel = escapeHtml(label.trim());
      const display = safeLabel.includes(shortId) ? safeLabel : `${safeLabel} (${escapeHtml(shortId)})`;
      mathTokens.push(`<button type="button" class="conv-link-chip" data-conv-id="${escapeHtml(cid)}" title="클릭하여 세션 열기 또는 ID 복사">💬 ${display}</button>`);
      return `%%MATH_TOKEN_${idx}%%`;
    });
    text = text.replace(/<conversation:\/\/([a-zA-Z0-9\-]+)>|(?<![a-zA-Z0-9_])conversation:\/\/([a-zA-Z0-9\-]+)/g, (m, cid1, cid2) => {
      const cid = cid1 || cid2;
      const idx = mathTokens.length;
      const shortId = cid.slice(0, 8);
      mathTokens.push(`<button type="button" class="conv-link-chip" data-conv-id="${escapeHtml(cid)}" title="클릭하여 세션 열기 또는 ID 복사">💬 ${escapeHtml(shortId)}</button>`);
      return `%%MATH_TOKEN_${idx}%%`;
    });

    // 2-4. 마크다운 파서 전에 코드 블록 복원 (함수형 콜백으로 $1, $& 등 특수 패턴 해석 방지)
    codeProtections.forEach((codeStr, idx) => {
      text = text.replace(`%%PROTECTED_CODE_${idx}%%`, () => codeStr);
    });

    // 3. Marked GFM 파싱 실행
    let parsed = '';
    if (typeof marked !== 'undefined' && typeof marked.parse === 'function') {
      try {
        parsed = marked.parse(text);
      } catch (err) {
        console.warn('Marked parse error, falling back:', err);
        parsed = fallbackParseMarkdown(text);
      }
    } else {
      parsed = fallbackParseMarkdown(text);
    }

    // 3-1. 진행 중 태스크 마커([/])를 loose 리스트 및 <details> 내부에서도 진행 중 배지로 변환
    parsed = parsed.replace(/<li>(\s*(?:<p>\s*)?)\[\/\]\s+/gi, '<li>$1<span class="task-in-progress-badge" title="진행 중" aria-label="진행 중">◐</span> ');

    // 4. 수식 토큰 복원 (단일 패스 매핑으로 11개 이상 블록에서도 인덱스 충돌/재치환 방지)
    parsed = parsed.replace(/<p>\s*%%MATH_TOKEN_(\d+)%%\s*<\/p>/g, (m, idx) => {
      const i = Number(idx);
      return i < mathTokens.length ? mathTokens[i] : m;
    });
    parsed = parsed.replace(/%%MATH_TOKEN_(\d+)%%/g, (m, idx) => {
      const i = Number(idx);
      return i < mathTokens.length ? mathTokens[i] : m;
    });

    // 5. XSS 방어: DOMPurify로 최종 소독 (KaTeX MathML 태그 및 SVG 보존)
    return sanitizeHtml(parsed);
  }

  function wrapTrailingLinkArrow(linkInnerHtml) {
    const arrowHtml = '<span class="external-link-arrow" aria-hidden="true">↗</span>';
    if (!linkInnerHtml || typeof linkInnerHtml !== 'string') return arrowHtml;
    const m = linkInnerHtml.match(/^(.*\s+)([^\s<>]+)$/);
    if (m) {
      return `${m[1]}<span class="link-tail-nowrap">${m[2]}&nbsp;${arrowHtml}</span>`;
    }
    if (!/<[^>]+>/.test(linkInnerHtml)) {
      return `<span class="link-tail-nowrap">${linkInnerHtml}&nbsp;${arrowHtml}</span>`;
    }
    return `${linkInnerHtml}<span class="link-tail-nowrap">&nbsp;${arrowHtml}</span>`;
  }

  function sanitizeHtml(dirtyHtml) {
    if (!dirtyHtml) return '';
    if (typeof DOMPurify !== 'undefined' && typeof DOMPurify.sanitize === 'function') {
      try {
        return DOMPurify.sanitize(dirtyHtml, {
          ADD_TAGS: [
            'math', 'semantics', 'annotation', 'annotation-xml',
            'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'msubsup',
            'mfrac', 'msqrt', 'mroot', 'mtable', 'mtr', 'mtd',
            'mtext', 'mspace', 'munder', 'mover', 'munderover',
            'mpadded', 'mphantom', 'menclose'
          ],
          ADD_ATTR: ['target', 'rel', 'display', 'xmlns', 'encoding', 'data-file-path', 'data-conv-id']
        });
      } catch (err) {
        console.warn('DOMPurify error, returning dirtyHtml:', err);
      }
    }
    return dirtyHtml;
  }

  async function copyToClipboard(text) {
    if (!text) return false;
    // 1. Modern Clipboard API
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (err) {
        console.warn('navigator.clipboard.writeText failed, trying execCommand fallback:', err);
      }
    }
    // 2. Fallback: invisible textarea with execCommand('copy')
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.top = '-9999px';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      textarea.setAttribute('readonly', '');
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const success = document.execCommand('copy');
      document.body.removeChild(textarea);
      return success;
    } catch (err) {
      console.error('execCommand copy fallback failed:', err);
      return false;
    }
  }

  async function copyCodeBlock(btn) {
    if (!btn) return;
    const codeBlock = btn.closest('.code-block');
    const codeEl = codeBlock ? codeBlock.querySelector('pre code') : null;
    if (!codeEl) return;
    // textContent 우선 사용하여 브라우저 innerText의 연속 빈 줄 축소 버그 방지 및 원본 공백/들여쓰기 보존
    const text = (codeEl.textContent || codeEl.innerText || '').replace(/^\n+|\s+$/g, '');
    if (!text) return;

    const ok = await copyToClipboard(text);
    if (ok) {
      if (navigator.vibrate) {
        try { navigator.vibrate(25); } catch (_) {}
      }
      const orig = btn.innerText;
      btn.innerText = '완료!';
      btn.classList.add('copied');
      showToast('코드가 클립보드에 복사되었습니다.');
      setTimeout(() => {
        btn.innerText = orig;
        btn.classList.remove('copied');
      }, 1500);
    } else {
      showToast('코드 복사에 실패했습니다.');
    }
  }

  window.copyCodeBlock = copyCodeBlock;

  function scrollToBottom(force = false) {
    if (force || isAutoScroll) {
      chatContainer.scrollTop = chatContainer.scrollHeight;
      unreadMessagesCount = 0;
      if (scrollBottomBadge) scrollBottomBadge.classList.add('hidden');
    } else {
      unreadMessagesCount++;
      updateScrollBadge();
    }
  }

  function updateScrollBadge() {
    if (!scrollBottomBadge) return;
    if (unreadMessagesCount > 0) {
      scrollBottomBadge.textContent = unreadMessagesCount > 99 ? '99+' : String(unreadMessagesCount);
      scrollBottomBadge.classList.remove('hidden');
      if (btnScrollBottom) btnScrollBottom.classList.add('visible');
    } else {
      scrollBottomBadge.classList.add('hidden');
    }
  }

  // --- Drawer & Session Management ---

  function openDrawer() {
    drawer.classList.add('open');
    drawerBackdrop.classList.add('active');
    fetchSessions(); // Refresh session states in background
  }

  function closeDrawer() {
    closeSessionActionMenu();
    drawer.classList.remove('open');
    drawerBackdrop.classList.remove('active');
  }

  let fetchSessionsSeq = 0; // agy v1.6.0: 목록 갱신 경합 시 최신 응답만 반영
  async function fetchSessions() {
    const seq = ++fetchSessionsSeq;
    try {
      const res = await fetch('/api/sessions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== fetchSessionsSeq) return; // 더 새 요청이 진행 중이면 낡은 응답 폐기
      allSessions = {
        agy: data.agy || [],
        claude: data.claude || [],
        codex: data.codex || [],
        other: data.other || data.others || []
      };

      const total = (allSessions.agy.length + allSessions.claude.length + allSessions.codex.length + allSessions.other.length);
      sessionCountBadge.innerText = total;

      if (currentSession) {
        const allList = [...allSessions.agy, ...allSessions.claude, ...allSessions.codex, ...allSessions.other];
        const updated = allList.find(s => (s.cid && s.cid === currentSession.cid) || (s.name && s.name === currentSession.name));
        if (updated) {
          currentSession = { ...currentSession, ...updated };
        }
      }

      renderSessionList();
    } catch (err) {
      if (seq !== fetchSessionsSeq) return;
      console.error('Failed to load sessions:', err);
      sessionListEl.innerHTML = `<div class="empty-state"><p>세션을 불러오지 못했습니다.</p></div>`;
    }
  }

  function renderSessionList(filter = '') {
    const lowerFilter = filter.toLowerCase().trim();
    let html = '';

    const categories = [
      { key: 'agy', label: 'Antigravity CLI', badgeClass: 'agy', items: allSessions.agy },
      { key: 'claude', label: 'Claude Code', badgeClass: 'claude', items: allSessions.claude },
      { key: 'codex', label: 'Codex', badgeClass: 'codex', items: allSessions.codex },
      { key: 'other', label: '기타 셸/서비스', badgeClass: 'other', items: allSessions.other }
    ];

    let hasMatches = false;

    categories.forEach(cat => {
      const filteredItems = cat.items.filter(item => {
        if (!lowerFilter) return true;
        const nameMatch = (item.name || '').toLowerCase().includes(lowerFilter);
        const titleMatch = (item.title || '').toLowerCase().includes(lowerFilter);
        return nameMatch || titleMatch;
      });

      if (filteredItems.length === 0) return;
      hasMatches = true;

      html += `<div class="session-category">`;
      html += `<div class="category-header">${escapeHtml(cat.label)} (${filteredItems.length})</div>`;

      filteredItems.forEach(item => {
        const isSelected = currentSession && (
          (currentSession.cid && currentSession.cid === item.cid) ||
          (currentSession.name && currentSession.name === item.name)
        );
        const activeClass = isSelected ? 'active' : '';
        const freeLlmClass = item.preferFreeLlm ? 'has-free-llm' : '';
        const displayName = item.title || item.name;
        const subName = item.title ? item.name : (item.cid ? `cid: ${item.cid.slice(0, 8)}` : '');

        const isRunning = !!item.isRunning;
        const isRecent = !!item.isRecent;
        const timeAgo = item.timeAgo || '';

        let statusHtml = '';
        if (isRunning) {
          statusHtml = `<span class="session-status-spinner" title="동작 중 (생각/실행)"></span>`;
        } else if (isRecent) {
          statusHtml = `<span class="session-status-dot" title="동작 완료 / 최근 대화"></span>${timeAgo ? `<span class="session-status-time">${escapeHtml(timeAgo)}</span>` : ''}`;
        } else if (timeAgo) {
          statusHtml = `<span class="session-status-time">${escapeHtml(timeAgo)}</span>`;
        }

        const freeLlmBadge = item.preferFreeLlm
          ? `<span class="session-free-llm-badge" title="무료 LLM 우선 사용 지침 활성화됨">🆓 무료</span>`
          : '';

        html += `
          <div class="session-item ${activeClass} ${freeLlmClass}" data-session="${escapeHtml(JSON.stringify(item))}" data-category="${escapeHtml(cat.key)}">
            <div class="session-item-info">
              <div class="session-item-name">${escapeHtml(displayName)}</div>
              ${subName ? `<div class="session-item-title">${escapeHtml(subName)}</div>` : ''}
            </div>
            <div class="session-item-right">
              ${freeLlmBadge}
              ${statusHtml ? `<div class="session-status-indicator">${statusHtml}</div>` : ''}
              <button class="session-more-btn" type="button" aria-label="추가 옵션" title="추가 옵션">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="12" cy="5" r="2.2"></circle>
                  <circle cx="12" cy="12" r="2.2"></circle>
                  <circle cx="12" cy="19" r="2.2"></circle>
                </svg>
              </button>
            </div>
          </div>
        `;
      });

      html += `</div>`;
    });

    if (!hasMatches) {
      html = `<div class="empty-state"><p>일치하는 세션이 없습니다.</p></div>`;
    }

    // agy v1.5.32: 목록이 줄어들며 다시 그려져도 스크롤 위치를 유효 범위로 클램프해 유지
    const prevListScrollTop = sessionListEl.scrollTop;
    sessionListEl.innerHTML = html;
    const maxListScrollTop = Math.max(0, sessionListEl.scrollHeight - sessionListEl.clientHeight);
    sessionListEl.scrollTop = Math.min(prevListScrollTop, maxListScrollTop);

    // Attach click listeners
    sessionListEl.querySelectorAll('.session-more-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openSessionActionMenu(btn);
      });
    });

    sessionListEl.querySelectorAll('.session-item').forEach(el => {
      el.addEventListener('click', () => {
        closeSessionActionMenu();
        const dataStr = el.getAttribute('data-session');
        if (dataStr) {
          const session = JSON.parse(dataStr);
          selectSession(session);
          closeDrawer();
        }
      });
    });
  }

  // --- Global Toast Notification ---
  let toastTimer = null;
  function showToast(message) {
    const toast = document.getElementById('global-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('hidden');
    // Force DOM reflow for CSS transition
    void toast.offsetWidth;
    toast.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => {
        if (!toast.classList.contains('visible')) {
          toast.classList.add('hidden');
        }
      }, 200);
    }, 2000);
  }

  // --- Session Item Action Menu (Kebab Dropdown) ---
  const sessionActionMenu = document.getElementById('session-action-menu');

  function openSessionActionMenu(btn) {
    if (!sessionActionMenu) return;

    // Toggle: if clicking the active button again, close menu
    if (sessionActionMenu.__targetBtn === btn && !sessionActionMenu.classList.contains('hidden')) {
      closeSessionActionMenu();
      return;
    }

    closeSessionActionMenu();

    const itemEl = btn.closest('.session-item');
    if (!itemEl) return;
    const sessionDataStr = itemEl.getAttribute('data-session');
    if (!sessionDataStr) return;
    const sessionData = JSON.parse(sessionDataStr);
    const catKey = itemEl.getAttribute('data-category') || '';

    // Configure action visibility
    const copyId = sessionData.cid || sessionData.name || '';
    const copyBtn = sessionActionMenu.querySelector('[data-action="copy-id"]');
    const freeLlmBtn = sessionActionMenu.querySelector('[data-action="toggle-free-llm"]');
    const deleteBtn = sessionActionMenu.querySelector('[data-action="delete"]');

    if (copyBtn) {
      copyBtn.style.display = copyId ? 'flex' : 'none';
      copyBtn.setAttribute('data-copy-id', copyId);
    }

    if (freeLlmBtn) {
      const isFree = !!sessionData.preferFreeLlm;
      const labelEl = freeLlmBtn.querySelector('.session-action-label');
      if (labelEl) {
        labelEl.textContent = isFree ? '무료 LLM 우선: 켜짐 ✓' : '무료 LLM 우선: 꺼짐';
      }
      freeLlmBtn.classList.toggle('is-active', isFree);
      freeLlmBtn.style.display = (sessionData.cid || sessionData.name) ? 'flex' : 'none';
    }

    if (deleteBtn) {
      deleteBtn.style.display = (catKey === 'agy' && sessionData.cid) ? 'flex' : 'none';
    }

    sessionActionMenu.__targetSession = sessionData;
    sessionActionMenu.__targetItemEl = itemEl;
    sessionActionMenu.__targetBtn = btn;
    btn.classList.add('active');

    sessionActionMenu.classList.remove('hidden');
    sessionActionMenu.setAttribute('aria-hidden', 'false');

    // Position menu relative to button
    const rect = btn.getBoundingClientRect();
    const menuWidth = sessionActionMenu.offsetWidth || 154;
    const menuHeight = sessionActionMenu.offsetHeight || 110;

    let top = rect.bottom + 6;
    let left = rect.right - menuWidth;

    // Flip up if bottom overflows viewport
    if (top + menuHeight > window.innerHeight - 10) {
      top = rect.top - menuHeight - 6;
    }
    // Prevent left edge overflow
    if (left < 10) {
      left = 10;
    }

    sessionActionMenu.style.top = `${Math.round(top)}px`;
    sessionActionMenu.style.left = `${Math.round(left)}px`;
  }

  function closeSessionActionMenu() {
    if (!sessionActionMenu || sessionActionMenu.classList.contains('hidden')) return;
    if (sessionActionMenu.__targetBtn) {
      sessionActionMenu.__targetBtn.classList.remove('active');
    }
    sessionActionMenu.classList.add('hidden');
    sessionActionMenu.setAttribute('aria-hidden', 'true');
    sessionActionMenu.__targetSession = null;
    sessionActionMenu.__targetItemEl = null;
    sessionActionMenu.__targetBtn = null;
  }

  // --- Reply & Message Context Menu Handlers ---
  function startReply(turn) {
    if (!turn) return;
    const isUser = turn.role === 'user';
    const authorLabel = isUser ? '👤 나에게 답장' : '🤖 어시스턴트에게 답장';
    let contentText = '';
    if (isUser) {
      const extracted = extractUserTurnAttachments(turn.content, turn.attachments);
      contentText = (extracted.cleanText || '').trim();
    } else {
      contentText = (turn.content || turn.text || '').trim();
    }
    if (!contentText && Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
      contentText = `[도구 실행 ${turn.toolCalls.length}건]`;
    }
    // agy v1.6.1: 텍스트 없는 첨부 전용 턴은 "(첨부 미디어)"로 표시한다.
    if (!contentText && isUser) {
      const atts = extractUserTurnAttachments(turn.content, turn.attachments).attachments;
      if (atts.length > 0) contentText = '(첨부 미디어)';
    }

    activeReplyTarget = {
      role: turn.role,
      authorLabel: authorLabel,
      snippet: contentText.slice(0, 100),
      fullContent: contentText,
      timestamp: turn.timestamp
    };

    if (replyPreviewAuthor) replyPreviewAuthor.textContent = authorLabel;
    if (replyPreviewText) replyPreviewText.textContent = contentText || '(내용 없음)';
    if (replyPreviewBar) {
      replyPreviewBar.style.display = 'flex';
    }

    if (composerInput) {
      composerInput.focus();
    }
    scrollToBottom();
  }

  function cancelReply() {
    activeReplyTarget = null;
    if (replyPreviewBar) {
      replyPreviewBar.style.display = 'none';
    }
  }

  function openMessageContextMenu(turn, clientX, clientY, targetEl) {
    if (!turn || !messageContextMenu) return;
    activeContextMenuTurn = turn;

    const hasWork = (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) || !!turn.thinking;
    if (msgActionReview) {
      msgActionReview.style.display = (turn.role === 'assistant' && hasWork) ? 'flex' : 'none';
    }

    const textContent = (turn.content || turn.text || '').trim();
    if (msgActionRewind) {
      // agy v1.6.1: 첨부 전용 턴도 되돌리기(입력창 복원) 대상에 포함한다.
      const hasAttachments = turn.role === 'user'
        && extractUserTurnAttachments(turn.content, turn.attachments).attachments.length > 0;
      msgActionRewind.style.display = (textContent || hasAttachments) ? 'flex' : 'none';
    }

    if (msgActionSpeakText) {
      msgActionSpeakText.textContent = isSpeaking ? '음성 중지' : '음성으로 듣기';
    }

    messageContextMenu.classList.remove('hidden');
    if (messageContextBackdrop) messageContextBackdrop.classList.remove('hidden');

    const menuWidth = 180;
    const menuHeight = 150;
    let posX = clientX;
    let posY = clientY;

    if (!posX || !posY) {
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect();
        posX = rect.left + rect.width / 2;
        posY = rect.top + rect.height / 2;
      } else {
        posX = window.innerWidth / 2;
        posY = window.innerHeight / 2;
      }
    }

    const safeMargin = 12;
    posX = Math.max(safeMargin, Math.min(window.innerWidth - menuWidth - safeMargin, posX - menuWidth / 2));
    posY = Math.max(safeMargin, Math.min(window.innerHeight - menuHeight - safeMargin, posY - menuHeight / 2));

    messageContextMenu.style.left = `${posX}px`;
    messageContextMenu.style.top = `${posY}px`;
  }

  function closeMessageContextMenu() {
    activeContextMenuTurn = null;
    if (messageContextMenu) messageContextMenu.classList.add('hidden');
    if (messageContextBackdrop) messageContextBackdrop.classList.add('hidden');
  }

  function initMessageContextMenu() {
    if (btnCancelReply) {
      btnCancelReply.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cancelReply();
      });
    }

    if (messageContextMenu) {
      messageContextMenu.addEventListener('click', async (e) => {
        const actionBtn = e.target.closest('.msg-action-item');
        if (!actionBtn) return;
        e.stopPropagation();
        const action = actionBtn.dataset.action;
        const turn = activeContextMenuTurn;
        closeMessageContextMenu();
        if (!turn) return;

        if (action === 'rewind') {
          // agy v1.6.1: 텍스트와 함께 첨부 미디어도 입력창으로 복원한다.
          const extracted = turn.role === 'user'
            ? extractUserTurnAttachments(turn.content, turn.attachments)
            : { cleanText: (turn.content || turn.text || ''), attachments: [] };
          const text = (extracted.cleanText || '').trim();
          let restored = [];
          for (const att of (extracted.attachments || [])) {
            try {
              const fileName = att.name || (att.path ? att.path.split('/').pop() : '') || 'attachment';
              const fetchUrl = att.dataUrl || att.url
                || (att.path ? `/api/file?path=${encodeURIComponent(att.path)}&raw=1` : '');
              if (!fetchUrl) continue;
              if (fetchUrl.startsWith('data:')) {
                restored.push({ name: fileName, type: att.type || '', dataUrl: fetchUrl });
                continue;
              }
              const res = await fetch(fetchUrl);
              if (!res.ok) continue;
              const blob = await res.blob();
              const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
              });
              restored.push({ name: fileName, type: att.type || blob.type || '', dataUrl });
            } catch (e) { /* 복원 실패한 첨부는 건너뛴다 */ }
          }
          if (text || restored.length > 0) {
            composerInput.value = text;
            composerInput.style.height = 'auto';
            composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
            if (restored.length > 0) {
              pendingAttachments = restored;
              renderAttachmentPreviews();
            }
            updateSendButtonState();
            composerInput.focus();
            composerInput.setSelectionRange(text.length, text.length);
            scrollToBottom(true);
            showToast(restored.length > 0 && !text
              ? '첨부 미디어를 입력창에 불러왔습니다.'
              : '프롬프트를 입력창에 불러왔습니다.');
          } else if ((extracted.attachments || []).length > 0) {
            showToast('첨부 미디어를 불러오지 못했습니다.');
          }
        } else if (action === 'reply') {
          startReply(turn);
        } else if (action === 'copy') {
          const text = (turn.content || turn.text || '').trim();
          if (text) {
            const ok = await copyToClipboard(text);
            if (ok) {
              showToast('메시지가 복사되었습니다.');
            } else {
              showToast('복사에 실패했습니다.');
            }
          }
        } else if (action === 'speak') {
          const text = (turn.content || turn.text || '').trim();
          if (text) {
            speakText(text);
          }
        } else if (action === 'review') {
          openReviewModal();
        }
      });
    }

    if (messageContextBackdrop) {
      messageContextBackdrop.addEventListener('click', closeMessageContextMenu);
    }
  }

  function initMessageLongPress() {
    if (!chatHistory) return;

    let longPressTimer = null;
    let startX = 0;
    let startY = 0;
    let touchTargetTurn = null;
    let touchTargetEl = null;
    let isLongPressTriggered = false;

    const cancelLongPress = () => {
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    chatHistory.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) {
        cancelLongPress();
        return;
      }

      // Ignore interactive elements
      const interactiveEl = e.target.closest('button, a, summary, input, textarea, select, .claude-work-card, .voice-audio-player');
      if (interactiveEl) {
        cancelLongPress();
        return;
      }

      const msgEl = e.target.closest('.message');
      if (!msgEl || !msgEl.__turnData) {
        cancelLongPress();
        return;
      }

      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      touchTargetTurn = msgEl.__turnData;
      touchTargetEl = msgEl.querySelector('.bubble') || msgEl;
      isLongPressTriggered = false;

      cancelLongPress();
      longPressTimer = setTimeout(() => {
        isLongPressTriggered = true;
        if (navigator.vibrate) {
          try { navigator.vibrate(35); } catch (_) {}
        }
        openMessageContextMenu(touchTargetTurn, startX, startY, touchTargetEl);
      }, 450);
    }, { passive: true });

    chatHistory.addEventListener('touchmove', (e) => {
      if (!longPressTimer) return;
      const touch = e.touches[0];
      const dx = Math.abs(touch.clientX - startX);
      const dy = Math.abs(touch.clientY - startY);
      if (dx > 10 || dy > 10) {
        cancelLongPress();
      }
    }, { passive: true });

    chatHistory.addEventListener('touchend', (e) => {
      cancelLongPress();
      if (isLongPressTriggered) {
        if (e.cancelable) e.preventDefault();
        isLongPressTriggered = false;
      }
    });

    chatHistory.addEventListener('touchcancel', () => {
      cancelLongPress();
      isLongPressTriggered = false;
    });

    // Desktop right-click (contextmenu) fallback
    chatHistory.addEventListener('contextmenu', (e) => {
      const interactiveEl = e.target.closest('button, a, summary, input, textarea, select');
      if (interactiveEl) return;

      const msgEl = e.target.closest('.message');
      if (!msgEl || !msgEl.__turnData) return;

      e.preventDefault();
      openMessageContextMenu(msgEl.__turnData, e.clientX, e.clientY, msgEl.querySelector('.bubble') || msgEl);
    });
  }

  function initSessionActionMenu() {
    if (!sessionActionMenu) return;

    // Handle menu item actions
    sessionActionMenu.addEventListener('click', async (e) => {
      const itemBtn = e.target.closest('.session-action-item');
      if (!itemBtn) return;
      e.stopPropagation();

      const action = itemBtn.getAttribute('data-action');
      const session = sessionActionMenu.__targetSession;
      const itemEl = sessionActionMenu.__targetItemEl;

      closeSessionActionMenu();

      if (!session) return;

      if (action === 'copy-id') {
        const copyText = session.cid || session.name || '';
        if (copyText) {
          try {
            await navigator.clipboard.writeText(copyText);
            showToast('세션 ID가 복사되었습니다.');
          } catch (err) {
            console.error('Failed to copy session id:', err);
            prompt('세션 ID를 복사하세요:', copyText);
          }
        }
      } else if (action === 'rename') {
        renameSession(session, itemEl);
      } else if (action === 'toggle-free-llm') {
        toggleSessionFreeLlm(session, itemEl);
      } else if (action === 'delete') {
        deleteSession(session);
      }
    });

    // Close when clicking outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#session-action-menu') && !e.target.closest('.session-more-btn')) {
        closeSessionActionMenu();
      }
    });

    // Close on drawer scroll
    const drawerContent = document.getElementById('drawer-content');
    if (drawerContent) {
      drawerContent.addEventListener('scroll', closeSessionActionMenu, { passive: true });
    }

    // Close on window resize & ESC key
    window.addEventListener('resize', closeSessionActionMenu);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSessionActionMenu();
    });
  }

  async function toggleSessionFreeLlm(session, itemEl) {
    if (!session) return;
    const nextPref = !session.preferFreeLlm;
    try {
      const res = await fetch('/api/sessions/free-llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cid: session.cid || '',
          session: session.name || '',
          preferFreeLlm: nextPref
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      session.preferFreeLlm = !!data.preferFreeLlm;
      if (currentSession && ((currentSession.cid && currentSession.cid === session.cid) || (currentSession.name && currentSession.name === session.name))) {
        currentSession.preferFreeLlm = session.preferFreeLlm;
      }
      if (itemEl) {
        itemEl.setAttribute('data-session', JSON.stringify(session));
      }
      showToast(session.preferFreeLlm
        ? '무료 LLM 우선 사용 지침이 설정되었습니다.'
        : '무료 LLM 우선 사용 지침이 해제되었습니다.');
      fetchSessions();
    } catch (err) {
      console.error('Failed to toggle free LLM preference:', err);
      showToast(`설정 실패: ${err.message}`);
    }
  }

  // Rename session (Antigravity conversation title or tmux session)
  async function renameSession(session, itemEl) {
    const currentTitle = session.title || session.name || '';
    const newTitle = prompt('새 세션 이름을 입력하세요:', currentTitle);
    if (!newTitle || !newTitle.trim() || newTitle.trim() === currentTitle) {
      return;
    }

    const trimmed = newTitle.trim();
    try {
      const payload = session.cid
        ? { cid: session.cid, title: trimmed }
        : { session: session.name, newName: trimmed };

      const res = await fetch('/api/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        alert(`세션 이름 변경 실패: ${data.error || '알 수 없는 오류'}`);
        return;
      }

      // Update session object
      session.title = trimmed;
      if (data.type === 'tmux') {
        session.name = trimmed;
      }
      if (itemEl) {
        itemEl.setAttribute('data-session', JSON.stringify(session));
        const nameEl = itemEl.querySelector('.session-item-name');
        if (nameEl) {
          nameEl.innerText = trimmed;
        }
      }

      // If active session, update header title
      if (currentSession && (
        (currentSession.cid && currentSession.cid === session.cid) ||
        (currentSession.name && currentSession.name === session.name)
      )) {
        currentSession.title = trimmed;
        if (data.type === 'tmux') currentSession.name = trimmed;
        const headerTitleEl = document.getElementById('current-session-title');
        if (headerTitleEl) {
          headerTitleEl.innerText = trimmed;
        }
        try {
          localStorage.setItem('active_session', JSON.stringify(currentSession));
        } catch (e) {}
      }

      // Refresh session list in background
      await fetchSessions();
      showToast('세션 이름이 변경되었습니다.');
    } catch (err) {
      console.error('Failed to rename session:', err);
      alert(`세션 이름 변경 중 오류가 발생했습니다: ${err.message}`);
    }
  }

  // Permanent: removes the conversation from the daemon and antigravity.google.com too.
  async function deleteSession(session) {
    const label = `${session.title || session.name} [${session.cid.slice(0, 8)}]`;
    if (!confirm(`"${label}" 대화를 영구 삭제합니다.\n대시보드에서도 사라지며 되돌릴 수 없습니다. 계속할까요?`)) return;
    try {
      const res = await fetch('/api/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cid: session.cid })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (currentSession && currentSession.cid === session.cid) {
        currentSession = null;
        localStorage.removeItem('active_session');
        chatHistory.innerHTML = '<div class="empty-state"><p>삭제된 대화입니다. 목록에서 다른 세션을 선택하세요.</p></div>';
      }
      await fetchSessions();
    } catch (err) {
      alert(`삭제 실패: ${err.message}`);
    }
  }

  // --- Select & Load Session ---

  let earliestLoadedTurnIndex = null;
  let hasEarlierMessages = false;
  let isLoadingEarlier = false;

  function renderLoadEarlierButton(remainingCount = 0) {
    let container = document.getElementById('loadEarlierContainer');
    if (!container) {
      container = document.createElement('div');
      container.className = 'load-earlier-container';
      container.id = 'loadEarlierContainer';
      if (chatHistory.firstChild) {
        chatHistory.insertBefore(container, chatHistory.firstChild);
      } else {
        chatHistory.appendChild(container);
      }
    }
    const countText = remainingCount > 0 ? ` (${remainingCount}개 남음)` : '';
    container.innerHTML = `<button type="button" class="load-earlier-btn" id="btnLoadEarlier">⬆️ 이전 대화 불러오기${countText}</button>`;
    const btn = document.getElementById('btnLoadEarlier');
    if (btn) {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        loadEarlierMessages();
      });
    }
  }

  async function loadEarlierMessages() {
    if (isLoadingEarlier || !hasEarlierMessages || earliestLoadedTurnIndex === null || !currentSession) return;
    isLoadingEarlier = true;
    const btn = document.getElementById('btnLoadEarlier');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="thinking-spinner" style="width:14px;height:14px;border-width:2px;display:inline-block;vertical-align:middle;margin-right:6px;"></span>이전 대화 불러오는 중...`;
    }

    const cid = currentSession.cid || '';
    const sessionName = currentSession.name || (cid ? `rc_${cid.slice(0, 8)}` : '');

    try {
      const res = await fetch(`/api/transcript?cid=${encodeURIComponent(cid)}&session=${encodeURIComponent(sessionName)}&limit=60&before=${earliestLoadedTurnIndex}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      if (data.turns && data.turns.length > 0) {
        // 1. Find the first visible message element in viewport as anchoring reference
        const containerRect = chatContainer.getBoundingClientRect();
        const existingMessages = chatHistory.querySelectorAll('.message');
        let anchorEl = null;
        let anchorOffset = 0;

        for (let i = 0; i < existingMessages.length; i++) {
          const rect = existingMessages[i].getBoundingClientRect();
          if (rect.bottom > containerRect.top) {
            anchorEl = existingMessages[i];
            anchorOffset = rect.top - containerRect.top;
            break;
          }
        }

        const prevScrollHeight = chatContainer.scrollHeight;
        const prevScrollTop = chatContainer.scrollTop;

        // 2. Build and prepend turns cleanly
        const grouped = groupTurnsForDisplay(data.turns);
        const fragment = document.createDocumentFragment();
        grouped.forEach(t => {
          fragment.appendChild(createTurnElement(t));
        });

        const container = document.getElementById('loadEarlierContainer');
        if (container && container.nextSibling) {
          chatHistory.insertBefore(fragment, container.nextSibling);
        } else if (chatHistory.firstChild) {
          chatHistory.insertBefore(fragment, chatHistory.firstChild);
        } else {
          chatHistory.appendChild(fragment);
        }

        earliestLoadedTurnIndex = data.earliestIndex || (data.turns[0] ? data.turns[0].index : earliestLoadedTurnIndex);
        hasEarlierMessages = !!data.hasEarlier;

        // 3. Pixel-perfect scroll restoration using the anchor element
        if (anchorEl) {
          const newRect = anchorEl.getBoundingClientRect();
          const delta = (newRect.top - containerRect.top) - anchorOffset;
          chatContainer.scrollTop += delta;
        } else {
          const newScrollHeight = chatContainer.scrollHeight;
          chatContainer.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
        }
      } else {
        hasEarlierMessages = false;
      }

      const container = document.getElementById('loadEarlierContainer');
      if (!hasEarlierMessages) {
        if (container) {
          container.outerHTML = '<div class="transcript-beginning-marker">🌱 대화의 시작입니다</div>';
        }
      } else if (btn) {
        btn.disabled = false;
        const remaining = Math.max(0, (data.totalCount || 0) - chatHistory.querySelectorAll('.message').length);
        const countText = remaining > 0 ? ` (${remaining}개 남음)` : '';
        btn.innerHTML = `⬆️ 이전 대화 불러오기${countText}`;
      }
    } catch (err) {
      console.error('Failed to load earlier messages:', err);
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `⚠️ 재시도: 이전 대화 불러오기`;
      }
    } finally {
      isLoadingEarlier = false;
    }
  }

  async function selectSession(session) {
    if (!session) return;
    if (window.SessionManagerDashboard) {
      window.SessionManagerDashboard.closeDashboard();
    }
    if (isRecording || isVoiceStarting) {
      stopVoiceRecording(false);
    }
    if (typeof resetPromptHistoryNavigation === 'function') {
      resetPromptHistoryNavigation();
    }
    try {
      if (composerInput) {
        composerInput.value = '';
        composerInput.style.height = 'auto';
      }
      pendingAttachments = [];
      if (typeof renderAttachmentPreviews === 'function') {
        renderAttachmentPreviews();
      }
      updateSendButtonState();
    } catch (e) {
      console.warn('Composer reset error:', e);
    }
    currentSession = session;
    userOverrodeModelForCid = null;
    if (session.activeModel && session.cid) {
      syncSessionModel(session.activeModel, session.cid);
    }
    localStorage.setItem('active_session', JSON.stringify(session));

    // Reset pagination state
    earliestLoadedTurnIndex = null;
    hasEarlierMessages = false;
    isLoadingEarlier = false;

    // Update Header
    headerTitle.innerText = session.title || session.name;
    headerSubtitle.innerText = session.name || (session.cid ? `cid: ${session.cid.slice(0, 8)}` : '');
    headerBadge.innerText = (session.type || 'active').toUpperCase();
    headerBadge.className = `badge ${session.type || ''}`;

    // Ensure Google Web Link always connects directly to https://antigravity.google.com/
    const btnGoogleWeb = document.getElementById('btn-google-web');
    if (btnGoogleWeb) {
      btnGoogleWeb.href = 'https://antigravity.google.com/';
      btnGoogleWeb.title = 'antigravity.google.com 열기';
      btnGoogleWeb.style.display = 'inline-flex';
    }

    // Show Chat, Hide Empty State
    emptyState.style.display = 'none';
    setQuickChipsVisibility(false);
    cancelReply();
    closeMessageContextMenu();
    chatHistory.innerHTML = '<div class="loading-spinner">대화 내역을 불러오는 중...</div>';
    renderQueuedMessages();

    // Reset in-chat search
    if (chatSearchInput) chatSearchInput.value = '';
    clearSearchHighlights();
    hideChatSearchBar();

    // Disconnect old SSE
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }

    // Load initial transcript
    const cid = session.cid || '';
    const sessionName = session.name || (cid ? `rc_${cid.slice(0, 8)}` : '');

    try {
      const res = await fetch(`/api/transcript?cid=${encodeURIComponent(cid)}&session=${encodeURIComponent(sessionName)}&limit=100`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      chatHistory.innerHTML = '';
      hasEarlierMessages = !!data.hasEarlier;
      earliestLoadedTurnIndex = data.earliestIndex || (data.turns && data.turns[0] ? data.turns[0].index : null);

      if (data.turns && data.turns.length > 0) {
        if (hasEarlierMessages) {
          const remaining = Math.max(0, (data.totalCount || 0) - data.turns.length);
          renderLoadEarlierButton(remaining);
        }
        const grouped = groupTurnsForDisplay(data.turns);
        grouped.forEach(turn => appendTurn(turn));
      } else if (data.terminalOutput) {
        renderTerminalScreen(data.terminalOutput, sessionName);
      } else {
        chatHistory.innerHTML = '<div class="empty-state"><p>대화 기록 및 터미널 출력이 없습니다.</p></div>';
      }
      scrollToBottom(true);
    } catch (err) {
      console.error('Failed to load transcript:', err);
      chatHistory.innerHTML = `<div class="empty-state"><p>대화 내역 로드 실패: ${escapeHtml(err.message)}</p></div>`;
    }

    // Connect SSE stream
    connectStream(cid, sessionName);
    renderQueuedMessages();
    checkAndProcessQueue();
    updateUserProcessingState();
  }

  function groupTurnsForDisplay(rawTurns) {
    if (!Array.isArray(rawTurns)) return [];
    const grouped = [];

    for (const turn of rawTurns) {
      if (turn.role === 'user') {
        grouped.push({ ...turn });
      } else if (turn.role === 'assistant') {
        const prev = grouped[grouped.length - 1];
        if (prev && prev.role === 'assistant' && !prev.isError && !turn.isError) {
          // Merge with previous assistant turn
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
          if (turn.usedFreeLlm) {
            prev.usedFreeLlm = true;
            if (turn.freeLlmProvider) {
              prev.freeLlmProvider = turn.freeLlmProvider;
            }
            if (turn.freeLlmMeta) {
              prev.freeLlmMeta = turn.freeLlmMeta;
            }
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
      } else {
        grouped.push({ ...turn });
      }
    }

    return grouped;
  }

  function renderTerminalScreen(text, sessionName) {
    chatHistory.innerHTML = `
      <div class="terminal-container">
        <div class="terminal-topbar">
          <span class="terminal-tag">🖥️ LIVE CONSOLE</span>
          <span class="terminal-session-name">${escapeHtml(sessionName)}</span>
          <button class="terminal-refresh-btn" type="button" id="termRefreshBtn">🔄 새로고침</button>
        </div>
        <pre class="terminal-screen" id="terminalScreen">${escapeHtml(text || '(터미널 출력이 없습니다)')}</pre>
      </div>
    `;
    const btn = document.getElementById('termRefreshBtn');
    if (btn) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (currentSession) selectSession(currentSession);
      });
    }
  }

  function formatClaudeTool(tc) {
    const name = tc.name || 'tool';
    const args = tc.args || {};
    let type = 'Tool';
    let target = tc.label || tc.summary || '';

    if (name === 'run_command' || name === 'bash' || name === 'terminal') {
      type = 'Bash';
      target = args.CommandLine || target || 'command';
      if (target.length > 55) target = target.slice(0, 52) + '...';
    } else if (name === 'read_file') {
      type = 'Read';
      const p = args.Path || args.path || target;
      target = p.split('/').pop() || p;
    } else if (name === 'edit_file') {
      type = 'Edit';
      const p = args.Path || args.path || target;
      target = p.split('/').pop() || p;
    } else if (name === 'write_file') {
      type = 'Write';
      const p = args.Path || args.path || target;
      target = p.split('/').pop() || p;
    } else if (name === 'search_web' || name === 'web_search') {
      type = 'Search';
      target = args.query || target || 'web';
    } else if (name === 'send_message') {
      // agy v1.5.32: 서브에이전트 수신자의 원시 UUID를 요약에 노출하지 않음
      type = 'Message';
      const recipient = args.recipient || args.Recipient || args.to || args.target || '';
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(recipient));
      target = recipient && !isUuid ? String(recipient) : 'subagent';
    } else {
      type = name;
      if (!target && Object.keys(args).length > 0) {
        target = Object.values(args)[0];
        if (typeof target !== 'string') target = JSON.stringify(target);
      }
    }
    // agy v1.5.32: 요약 문자열에 섞인 원시 UUID도 마스킹
    if (typeof target === 'string') {
      target = target.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'subagent');
    }
    return { type, target, raw: tc };
  }

  function renderQuestionCardHtml(qData, turnIndex) {
    if (!qData || !Array.isArray(qData.questions) || qData.questions.length === 0) return '';
    const isPending = !!qData.isPending;
    const isAnswered = !!qData.isAnswered;
    const qCount = qData.questions.length;

    const sectionsHtml = qData.questions.map((q, qIdx) => {
      const isMulti = !!q.is_multi_select;
      const inputType = isMulti ? 'checkbox' : 'radio';
      const inputName = `q_${turnIndex || 'latest'}_${qIdx}`;

      // 추천 옵션 인덱스 탐색
      const recIdx = (q.options || []).findIndex(opt => {
        const t = typeof opt === 'object' && opt !== null ? (opt.text || '') : String(opt);
        return t.includes('(Recommended)') || t.includes('(추천)');
      });
      const defaultCheckedIdx = recIdx >= 0 ? recIdx : 0;

      const optionsHtml = (q.options || []).map((opt, optIdx) => {
        const optText = typeof opt === 'object' && opt !== null ? (opt.text || '') : String(opt);
        const optId = typeof opt === 'object' && opt !== null ? String(opt.id || optIdx + 1) : String(optIdx + 1);
        const isRec = optText.includes('(Recommended)') || optText.includes('(추천)');
        const cleanOpt = optText.replace(/^\((?:Recommended|추천)\)\s*/i, '').trim();
        // 단일 선택의 경우 정확히 하나만 기본 체크
        const isChecked = isPending && (optIdx === defaultCheckedIdx);

        return `
          <label class="question-option-item ${isChecked ? 'selected' : ''} ${isRec ? 'recommended' : ''}" data-q-idx="${qIdx}" data-opt-id="${escapeHtml(optId)}">
            <input type="${inputType}" name="${inputName}" value="${escapeHtml(optText)}" data-opt-id="${escapeHtml(optId)}" ${isChecked ? 'checked' : ''} ${!isPending ? 'disabled' : ''}>
            <div class="option-content">
              <span class="option-num">${optIdx + 1}</span>
              <div class="option-text-wrap">
                ${isRec ? '<span class="question-rec-badge">Recommended</span>' : ''}
                <span class="option-text">${escapeHtml(cleanOpt)}</span>
              </div>
            </div>
          </label>
        `;
      }).join('');

      const otherOptionHtml = `
        <label class="question-option-item other-option" data-q-idx="${qIdx}" data-opt-id="__OTHER__">
          <input type="${inputType}" name="${inputName}" value="__OTHER__" data-opt-id="__OTHER__" ${!isPending ? 'disabled' : ''}>
          <div class="option-content">
            <span class="option-num">${(q.options || []).length + 1}</span>
            <span class="option-text">Other (직접 입력)</span>
          </div>
        </label>
        <div class="question-other-input-wrap hidden">
          <input type="text" class="question-other-input" placeholder="답변을 직접 입력하세요..." ${!isPending ? 'disabled' : ''}>
        </div>
      `;

      return `
        <div class="question-section" data-q-idx="${qIdx}" data-question-text="${escapeHtml(q.question)}" data-multi="${isMulti ? 'true' : 'false'}">
          ${qCount > 1 ? `
            <div class="question-sub-title">
              <span class="question-sub-num">Q${qIdx + 1}.</span>
              <span class="question-sub-text">${escapeHtml(q.question)}</span>
              ${isMulti ? '<span class="question-multi-badge">복수 선택 가능</span>' : ''}
            </div>
          ` : (isMulti ? '<div class="question-multi-badge">복수 선택 가능</div>' : '')}

          <div class="question-options-list">
            ${optionsHtml}
            ${otherOptionHtml}
          </div>
        </div>
      `;
    }).join('');

    const mainTitle = qCount > 1 ? `질문 (${qCount}개)` : (qData.questions[0]?.question || '질문');

    return `
      <div class="question-card ${isPending ? 'pending' : 'answered'}" data-turn-index="${turnIndex || ''}" data-questions-count="${qCount}" data-cid="${escapeHtml(currentSession?.cid || '')}">
        <div class="question-card-header">
          <div class="question-header-left">
            <span class="question-badge-icon">❓</span>
            <span class="question-main-title">${escapeHtml(mainTitle)}</span>
          </div>
          ${isPending ? '<span class="question-status-badge pending">선택 필요</span>' : '<span class="question-status-badge done">완료</span>'}
        </div>

        <div class="question-sections-wrap">
          ${sectionsHtml}
        </div>

        ${isPending ? `
          <div class="question-card-footer">
            <button type="button" class="question-btn-skip">건너뛰기 (Skip)</button>
            <button type="button" class="question-btn-submit">
              <span>답변 제출 (Submit)</span>
              <span class="btn-enter-icon">↵</span>
            </button>
          </div>
        ` : `
          <div class="question-answered-box">
            <span class="answered-check-icon">✓</span>
            <span class="answered-label">제출된 답변:</span>
            <span class="answered-value">${escapeHtml(qData.answer || '선택 완료')}</span>
          </div>
        `}
      </div>
    `;
  }

  function syncQuestionOptionStates(card, options = {}) {
    if (!card) return;
    const items = card.querySelectorAll('.question-option-item');
    items.forEach(item => {
      const inp = item.querySelector('input');
      if (inp) {
        if (inp.checked) {
          item.classList.add('selected');
        } else {
          item.classList.remove('selected');
        }
      }
    });

    const sections = card.querySelectorAll('.question-section');
    sections.forEach(sec => {
      const otherInp = sec.querySelector('input[value="__OTHER__"]');
      const otherWrap = sec.querySelector('.question-other-input-wrap');
      if (otherInp && otherWrap) {
        if (otherInp.checked) {
          otherWrap.classList.remove('hidden');
          const txt = otherWrap.querySelector('.question-other-input');
          if (txt && options.focusOther !== false && document.activeElement !== txt) {
            txt.focus();
          }
        } else {
          otherWrap.classList.add('hidden');
        }
      }
    });
  }

  // agy v1.6.3: 재렌더링(스트림 병합·동기화)이 진행 중 질문 카드의 선택과
  // 직접 입력 내용을 지우지 않게 보존한다. 키에 턴·질문 문구를 넣어
  // 프롬프트가 바뀌면 낡은 상태가 새 카드로 넘어가지 않는다.
  function capturePendingQuestionState(root) {
    const state = new Map();
    if (!root || !root.querySelectorAll) return state;
    root.querySelectorAll('.question-card.pending').forEach(card => {
      const turnIndex = card.getAttribute('data-turn-index') || '';
      card.querySelectorAll('.question-section').forEach(sec => {
        const key = `${turnIndex}|${sec.getAttribute('data-q-idx') || ''}|${sec.getAttribute('data-question-text') || ''}`;
        state.set(key, {
          checked: Array.from(sec.querySelectorAll('input:checked'))
            .map(inp => inp.getAttribute('data-opt-id') || inp.value),
          other: sec.querySelector('.question-other-input')?.value || ''
        });
      });
    });
    return state;
  }

  function restorePendingQuestionState(root, state) {
    if (!root || !root.querySelectorAll || !state || state.size === 0) return;
    root.querySelectorAll('.question-card.pending').forEach(card => {
      const turnIndex = card.getAttribute('data-turn-index') || '';
      let touched = false;
      card.querySelectorAll('.question-section').forEach(sec => {
        const key = `${turnIndex}|${sec.getAttribute('data-q-idx') || ''}|${sec.getAttribute('data-question-text') || ''}`;
        const saved = state.get(key);
        if (!saved) return;
        sec.querySelectorAll('input[type="radio"], input[type="checkbox"]').forEach(inp => {
          inp.checked = saved.checked.includes(inp.getAttribute('data-opt-id') || inp.value);
        });
        const other = sec.querySelector('.question-other-input');
        if (other) other.value = saved.other;
        touched = true;
      });
      if (touched) syncQuestionOptionStates(card, { focusOther: false });
    });
  }

  function ensureLiveThinkingIndicator(label) {
    if (!chatHistory) return null;
    let typingEl = chatHistory.querySelector('.typing-msg');
    if (!typingEl) {
      typingEl = document.createElement('div');
      typingEl.className = 'message assistant typing-msg';
      typingEl.innerHTML = `
        <div class="bubble">
          <div class="claude-live-pill live-thinking-chip live-thinking-card">
            <span class="claude-live-spinner thinking-spinner-mini"></span>
            <span class="claude-live-text thinking-chip-text">● Thinking...</span>
          </div>
        </div>
      `;
      chatHistory.appendChild(typingEl);
    }
    if (label) {
      const textEl = typingEl.querySelector('.thinking-chip-text');
      if (textEl) textEl.textContent = label;
    }
    return typingEl;
  }

  function markQuestionCardAnswered(card, answerText) {
    if (!card) return;
    card.classList.remove('pending');
    card.classList.add('answered');
    const badge = card.querySelector('.question-status-badge');
    if (badge) {
      badge.className = 'question-status-badge done';
      badge.textContent = '완료';
    }
    card.querySelectorAll('input').forEach(i => { i.disabled = true; });
    const footer = card.querySelector('.question-card-footer');
    if (footer) {
      footer.outerHTML = `
        <div class="question-answered-box">
          <span class="answered-check-icon">✓</span>
          <span class="answered-label">제출된 답변:</span>
          <span class="answered-value">${escapeHtml(answerText || '선택 완료')}</span>
        </div>
      `;
    }

    // 질문 제출/건너뛰기 직후 에이전트 재개 상태 표시 및 자동 스크롤 추적 활성화
    if (currentSession) {
      currentSession.isRunning = true;
      currentSession.status = 'CASCADE_RUN_STATUS_RUNNING';
    }
    ensureLiveThinkingIndicator();
    isAutoScroll = true;
    scrollToBottom(true);
    updateUserProcessingState();
    setTimeout(() => {
      if (currentSession) syncActiveSession(false);
    }, 1200);
  }

  function formatFreeLlmProviderLabel(provider) {
    const p = String(provider || '').toLowerCase();
    if (p === 'gemini') return 'Google Gemini Free';
    if (p === 'groq') return 'Groq';
    if (p === 'openrouter') return 'OpenRouter :free';
    if (p === 'nvidia_nim') return 'NVIDIA NIM';
    if (p === 'gemini-cli') return 'gemini-cli (무료)';
    if (p === 'opencode-ai') return 'opencode-ai (무료)';
    if (p === 'llm_fallback.py') return '무료 LLM 풀';
    return '무료 LLM 풀';
  }

  function buildAssistantTurnBody(turn, forceOpen = false) {
    let bodyHtml = '';

    if (turn.usedFreeLlm) {
      const meta = turn.freeLlmMeta || {};
      const providerLabel = formatFreeLlmProviderLabel(turn.freeLlmProvider || meta.provider || meta.engine);
      const metaParts = [];
      if (meta.engine) metaParts.push(meta.engine);
      if (meta.model) metaParts.push(meta.model);
      if (typeof meta.durationMs === 'number') metaParts.push(`${(meta.durationMs / 1000).toFixed(1)}초`);
      if (typeof meta.handoffTurns === 'number') metaParts.push(`맥락 ${meta.handoffTurns}턴/${meta.handoffChars || 0}자`);
      if (meta.approvalMode) metaParts.push(`승인 ${meta.approvalMode}`);
      if (typeof meta.toolCallCount === 'number') metaParts.push(`툴 ${meta.toolCallCount}회`);
      if (meta.changedFiles) {
        const cf = meta.changedFiles;
        const names = [
          ...(cf.created || []).map((f) => `생성 ${f}`),
          ...(cf.modified || []).map((f) => `수정 ${f}`),
          ...(cf.deleted || []).map((f) => `삭제 ${f}`)
        ];
        if (names.length) metaParts.push(names.slice(0, 5).join(', ') + (names.length > 5 ? ` 외 ${names.length - 5}건` : ''));
      }
      if (meta.fallback) metaParts.push('agy 폴백');
      bodyHtml += `
        <div class="free-llm-banner" title="무료 LLM 경로로 처리한 작업입니다 (agy 미호출).">
          <span class="free-llm-icon">🆓</span>
          <span class="free-llm-label">무료 LLM 응답</span>
          <span class="free-llm-provider">${escapeHtml(providerLabel)}${metaParts.length ? ` · ${escapeHtml(metaParts.join(' · '))}` : ''}</span>
        </div>
      `;
    }

    // 중복 사고 과정 필터링 (동일 문장 반복 누적 방지)
    const uniqueThinkings = [];
    if (turn.thinkings && Array.isArray(turn.thinkings)) {
      turn.thinkings.forEach(t => {
        const trimmed = String(t).trim();
        if (trimmed && !uniqueThinkings.includes(trimmed)) {
          uniqueThinkings.push(trimmed);
        }
      });
    } else if (turn.thinking && typeof turn.thinking === 'string' && turn.thinking.trim()) {
      uniqueThinkings.push(turn.thinking.trim());
    }

    const hasThinkings = uniqueThinkings.length > 0;
    const toolList = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    const toolCount = toolList.length;
    const hasWorkProcess = hasThinkings || toolCount > 0;
    const content = (turn.content || turn.text || '').trim();

    const qData = turn.questionData || null;
    const hasPendingQuestion = !!(qData && qData.isPending);
    const hasAnsweredQuestion = !!(qData && qData.isAnswered);
    const hasQuestion = !!(qData && qData.questions && qData.questions.length > 0);

    const isGenerating = !content && !hasPendingQuestion;

    // Claude 앱 스타일 1줄 라이브 상태 텍스트
    let liveLabel = '● Thinking...';
    if (hasPendingQuestion) {
      liveLabel = '❓ 질문 선택 대기 중 (Waiting for choice)...';
    } else if (toolCount > 0) {
      const lastToolInfo = formatClaudeTool(toolList[toolList.length - 1]);
      const pendingToolCount = toolList.filter(tc => ['RUNNING', 'IN_PROGRESS', 'PENDING', 'QUEUED'].includes(tc.status)).length;
      liveLabel = pendingToolCount >= 3
        ? `⚡ Preparing tool calls (${pendingToolCount} queued) · Running ${lastToolInfo.type}: ${lastToolInfo.target}...`
        : `⚡ Running ${lastToolInfo.type}: ${lastToolInfo.target}...`;
    }

    if (hasWorkProcess) {
      // Claude 앱 스타일 완료 요약 라벨
      let workedLabel = '';
      if (hasPendingQuestion) {
        workedLabel = `Worked (${toolCount} tool${toolCount > 1 ? 's' : ''}) · 질문 대기 중`;
      } else if (toolCount > 0) {
        workedLabel = `Worked (${toolCount} tool${toolCount > 1 ? 's' : ''})`;
      } else {
        workedLabel = 'Thought';
      }

      let innerHtml = '';
      if (hasThinkings) {
        const fullThinking = uniqueThinkings.join('\n\n---\n\n');
        innerHtml += `
          <details class="claude-tree-item thinking" ${forceOpen || isGenerating ? 'open' : ''}>
            <summary class="claude-item-head">
              <span class="claude-check-icon">💭</span>
              <span class="claude-item-title">사고 과정 (Extended Thinking)</span>
              ${isGenerating ? '<span class="thinking-pulse-dot"></span>' : ''}
              <span class="claude-item-arrow">›</span>
            </summary>
            <div class="claude-item-body thinking-body">
              ${escapeHtml(fullThinking)}
            </div>
          </details>
        `;
      }

      if (toolCount > 0) {
        const renderClaudeToolItem = (tc, idx) => {
          const info = formatClaudeTool(tc);
          let cmdStr = '';
          if (tc.args && typeof tc.args === 'object') {
            if (tc.args.CommandLine) cmdStr = tc.args.CommandLine;
            else if (tc.args.AbsolutePath) cmdStr = tc.args.AbsolutePath;
            else if (tc.args.query) cmdStr = tc.args.query;
            else if (Object.keys(tc.args).length > 0) cmdStr = JSON.stringify(tc.args, null, 2);
          }
          return `
            <details class="claude-tree-item tool" ${idx === toolCount - 1 && !isGenerating && !hasPendingQuestion ? 'open' : ''}>
              <summary class="claude-item-head">
                <span class="claude-check-icon">✓</span>
                <span class="claude-tool-badge">${escapeHtml(info.type)}</span>
                <span class="claude-tool-target">${escapeHtml(info.target)}</span>
                <span class="claude-item-arrow">›</span>
              </summary>
              <div class="claude-item-body tool-body">
                ${cmdStr ? `<div class="claude-log-block"><div class="claude-log-title">Input</div><pre class="claude-log-pre">${escapeHtml(cmdStr)}</pre></div>` : ''}
                ${tc.output ? `<div class="claude-log-block"><div class="claude-log-title">Output</div><pre class="claude-log-pre output">${escapeHtml(tc.output)}</pre></div>` : ''}
              </div>
            </details>
          `;
        };

        const toolsHtml = toolList.map(renderClaudeToolItem).join('');
        innerHtml += `
          <div class="claude-tools-container">
            ${toolsHtml}
          </div>
        `;
      }

      const statusIconHtml = hasPendingQuestion
        ? '<span class="claude-pill-icon question-waiting-icon">❓</span>'
        : (isGenerating ? '<span class="claude-live-spinner"></span>' : '<span class="claude-pill-icon">⚙️</span>');
      const pillLabelText = hasPendingQuestion
        ? '질문 선택 대기 중 (Waiting for choice)'
        : (isGenerating ? liveLabel : workedLabel);

      bodyHtml += `
        <details class="claude-work-pill work-process-block ${isGenerating ? 'running' : ''} ${hasPendingQuestion ? 'waiting-question' : ''}" ${forceOpen || hasPendingQuestion ? 'open' : ''}>
          <summary class="claude-pill-summary work-process-summary">
            <div class="claude-pill-left">
              ${statusIconHtml}
              <span class="claude-pill-text work-process-label">${escapeHtml(pillLabelText)}</span>
            </div>
            <span class="claude-pill-arrow">›</span>
          </summary>
          <div class="claude-execution-tree work-process-body">
            ${innerHtml}
          </div>
        </details>
      `;
    } else if (isGenerating) {
      bodyHtml += `
        <div class="claude-live-pill live-thinking-chip live-thinking-card">
          <span class="claude-live-spinner thinking-spinner-mini"></span>
          <span class="claude-live-text thinking-chip-text">${escapeHtml(liveLabel)}</span>
        </div>
      `;
    }

    if (hasQuestion) {
      bodyHtml += renderQuestionCardHtml(qData, turn.index);
    }

    if (turn.isError) {
      const errMsg = latestErrorMessage(turn, content) || '요청 처리 중 오류가 발생했습니다.';
      const errCodeLabel = turn.errorCode ? `HTTP ${turn.errorCode}` : 'ERROR';
      const isQuotaOrModelErr = /429|quota|limit|switch to gemini|exhausted|model/i.test(errMsg + ' ' + (turn.shortError || ''));
      // agy v1.6.0: 리셋 시각 없는 쿼터 오류는 원시 오류 대신 안내 카드로 보여준다.
      const isQuotaErr = /429|quota|exhausted|usage limit|쿼터/i.test(errMsg + ' ' + (turn.shortError || ''));
      bodyHtml += `
        <div class="turn-error-card${isQuotaErr ? ' quota-error-card' : ''}" data-step-index="${turn.index || ''}">
          <div class="turn-error-header">
            <span class="turn-error-icon">⚠️</span>
            <span class="turn-error-title">${isQuotaErr ? '모델 쿼터 도달' : '실행 오류'}</span>
            <span class="turn-error-badge">${escapeHtml(errCodeLabel)}</span>
          </div>
          <div class="turn-error-msg">${escapeHtml(isQuotaErr ? quotaGuidanceText(errMsg, false) : errMsg)}${isQuotaErr && quotaInfoLink(errMsg) ? ` <a class="turn-error-link" href="${escapeHtml(quotaInfoLink(errMsg))}" target="_blank" rel="noopener noreferrer">자세히 보기</a>` : ''}</div>
          ${isQuotaErr ? `
          <details class="turn-error-details">
            <summary>원본 오류 보기</summary>
            <pre class="turn-error-pre">${escapeHtml(errMsg)}</pre>
          </details>
          ` : ''}
          ${turn.errorId ? `<div class="turn-error-id">Error ID: ${escapeHtml(turn.errorId)}</div>` : ''}
          ${turn.fullError ? `
          <details class="turn-error-details">
            <summary>상세 오류 로그 보기</summary>
            <pre class="turn-error-pre">${escapeHtml(turn.fullError)}</pre>
          </details>
          ` : ''}
          <div class="turn-error-actions">
            <button class="error-retry-btn" type="button" data-retry-text="${escapeHtml(turn.retryText || '')}">
              <span>🔄</span><span>재실행</span>
            </button>
            ${isQuotaOrModelErr && hasOtherSelectableModelFamily() ? `
            <button class="error-switch-model-btn" type="button">
              <span>🤖</span><span>모델 변경</span>
            </button>
            ` : ''}
          </div>
        </div>
      `;
    } else if (content) {
      bodyHtml += `<div class="turn-markdown">${renderMarkdown(content)}</div>`;
    } else if (!hasWorkProcess && !isGenerating && !hasQuestion) {
      bodyHtml += `<div class="turn-markdown empty-content">(내용 없음)</div>`;
    }

    // Assistant Turn Footer: Review & Copy Buttons
    if (!isGenerating && (content || hasWorkProcess || turn.isError)) {
      bodyHtml += `
        <div class="turn-footer">
          <div class="turn-footer-left">
            <button class="turn-reply-btn" type="button" title="답장 (Reply)" aria-label="답장">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 17 4 12 9 7"></polyline>
                <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
              </svg>
              <span>답장</span>
            </button>
            <button class="turn-review-btn" type="button" title="코드 변경 사항 리뷰">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                <polyline points="14 2 14 8 20 8"></polyline>
                <line x1="16" y1="13" x2="8" y2="13"></line>
                <line x1="16" y1="17" x2="8" y2="17"></line>
              </svg>
              <span>Review</span>
            </button>
            ${content ? `
            <button class="turn-action-tts-btn" type="button" title="음성으로 듣기">
              <span>🔊</span>
              <span>음성 듣기</span>
            </button>
            ` : ''}
          </div>
          <div class="turn-footer-right">
            ${turn.timestamp ? `<span class="turn-time">${formatTimeAgo(turn.timestamp)}</span>` : ''}
            <button class="turn-copy-btn" type="button" title="답변 복사" aria-label="답변 복사">
              <svg class="icon-copy" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
              <svg class="icon-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:none;">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            </button>
          </div>
        </div>
      `;
    }

    return bodyHtml;
  }

  function formatTimeAgo(timestamp) {
    if (!timestamp) return '';
    try {
      const date = new Date(timestamp);
      const now = new Date();
      const diffSec = Math.floor((now - date) / 1000);
      if (isNaN(diffSec) || diffSec < 0) return '';
      if (diffSec < 60) return '방금 전';
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return `${diffMin}m ago`;
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return `${diffHour}h ago`;
      const diffDays = Math.floor(diffHour / 24);
      return `${diffDays}d ago`;
    } catch (e) {
      return '';
    }
  }

  function formatMessageTime(timestamp) {
    if (!timestamp) {
      const d = new Date();
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    try {
      const d = new Date(timestamp);
      if (isNaN(d.getTime())) return '';
      const hours = String(d.getHours()).padStart(2, '0');
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const now = new Date();
      const isToday = d.toDateString() === now.toDateString();
      if (isToday) {
        return `${hours}:${minutes}`;
      }
      const month = d.getMonth() + 1;
      const date = d.getDate();
      return `${month}/${date} ${hours}:${minutes}`;
    } catch (e) {
      return '';
    }
  }

  const attachmentContentCache = new Map();

  function loadAttachmentText(url, codeElement) {
    if (!url || !codeElement) return;
    if (attachmentContentCache.has(url)) {
      codeElement.textContent = attachmentContentCache.get(url);
      return;
    }
    fetch(url)
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then(txt => {
        attachmentContentCache.set(url, txt);
        codeElement.textContent = txt;
      })
      .catch(err => {
        codeElement.textContent = `(파일 내용 로드 실패: ${err.message})`;
      });
  }

  function extractUserTurnAttachments(rawContent, initialAttachments = []) {
    let cleanText = String(rawContent || '');
    const list = [...(initialAttachments || [])];
    let hasFreeLlmDirective = false;

    const directiveRegex = /^\[시스템 지침: 이 세션은 무료 LLM 우선 사용이 설정되어 있습니다\.[^\]]*\]\s*/;
    const dirMatch = cleanText.match(directiveRegex);
    if (dirMatch) {
      hasFreeLlmDirective = true;
      cleanText = cleanText.slice(dirMatch[0].length).trimStart();
    }

    const attachBlockRegex = /(?:\n\s*)?\[(?:첨부 파일|Attached Files)\]\s*([\s\S]*)$/i;
    const match = cleanText.match(attachBlockRegex);

    if (match) {
      const listPart = match[1];
      cleanText = cleanText.slice(0, match.index).trim();
      const lines = listPart.split('\n');
      for (const line of lines) {
        const trimmed = line.replace(/^[\s\-\*•]+/, '').trim();
        if (!trimmed) continue;
        const fileName = trimmed.split('/').pop() || 'attachment';
        const already = list.some(a => (a.name === fileName) || (a.path === trimmed) || (a.url && a.url.includes(fileName)));
        if (!already) {
          const isUpload = trimmed.includes('/uploads/');
          const url = isUpload ? `/uploads/${fileName}` : trimmed;
          list.push({
            name: fileName,
            path: trimmed,
            url: url
          });
        }
      }
    }

    return { cleanText, attachments: list, hasFreeLlmDirective };
  }

  function createTurnElement(turn) {
    const msgEl = document.createElement('div');
    msgEl.className = `message ${turn.role || 'assistant'}${turn.usedFreeLlm ? ' free-llm' : ''}`;
    msgEl.__turnData = turn;

    if (turn.role === 'user') {
      const { cleanText, attachments, hasFreeLlmDirective } = extractUserTurnAttachments(turn.content, turn.attachments);
      let userHtml = '';
      if (hasFreeLlmDirective) {
        userHtml += `<div class="user-free-llm-pill">🆓 무료 LLM 우선 지침 적용</div>`;
      }
      if (cleanText) {
        userHtml += `<div class="user-content-text">${escapeHtml(cleanText)}</div>`;
      }

      const textLoadQueue = [];

      if (attachments && attachments.length > 0) {
        userHtml += `<div class="message-attachments">`;
        attachments.forEach((att, idx) => {
          const fileName = att.name || (att.path ? att.path.split('/').pop() : '') || 'attachment';
          const fileUrl = att.url || (att.path && att.path.includes('/uploads/') ? `/uploads/${fileName}` : att.path) || '';
          const displayPath = att.path || att.url || fileName;
          const extMatch = fileName.match(/\.([a-zA-Z0-9]+)$/);
          const ext = extMatch ? extMatch[1].toLowerCase() : '';

          const isImg = (att.type && att.type.startsWith('image/')) || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext);
          const isText = (att.type && (att.type.startsWith('text/') || att.type.includes('json') || att.type.includes('javascript') || att.type.includes('xml'))) ||
            ['txt', 'md', 'json', 'js', 'mjs', 'ts', 'py', 'sh', 'bash', 'css', 'html', 'log', 'csv', 'yaml', 'yml', 'xml', 'sql', 'diff'].includes(ext);

          userHtml += `<div class="msg-attach-card">`;
          userHtml += `
            <div class="msg-attach-card-header">
              <span class="msg-attach-header-title">
                <span>${isImg ? '🖼️' : (isText ? '📄' : '📦')}</span>
                <span>${escapeHtml(fileName)}</span>
              </span>
              ${ext ? `<span class="msg-attach-ext-badge">${escapeHtml(ext)}</span>` : ''}
            </div>
          `;

          // 1. 컨텐츠 렌더링
          if (isImg && fileUrl) {
            userHtml += `<img src="${escapeHtml(fileUrl)}" class="msg-attach-img" alt="${escapeHtml(fileName)}" loading="lazy">`;
          } else if (isText && fileUrl) {
            const codeId = `attach-code-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
            let directContent = att.content || null;
            if (!directContent && att.dataUrl && att.dataUrl.includes(';base64,')) {
              try {
                directContent = atob(att.dataUrl.split(';base64,')[1]);
              } catch (e) {}
            }

            if (directContent) {
              userHtml += `<pre class="msg-attach-code"><code>${escapeHtml(directContent)}</code></pre>`;
            } else {
              userHtml += `<pre class="msg-attach-code"><code id="${codeId}">텍스트 내용 불러오는 중...</code></pre>`;
              textLoadQueue.push({ url: fileUrl, elementId: codeId });
            }
          } else {
            userHtml += `<div class="msg-attach-file"><span>📦 ${escapeHtml(fileName)}</span></div>`;
          }

          // 2. 링크 주소 디폴트 접힘 아코디언 (클릭 시 펼침)
          userHtml += `
            <details class="attach-link-disclosure">
              <summary class="attach-link-summary">
                <svg class="attach-link-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
                  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
                </svg>
                <span>첨부 파일 링크 / 경로 보기</span>
                <span class="attach-caret">▾</span>
              </summary>
              <div class="attach-link-body">
                <a href="${escapeHtml(fileUrl)}" target="_blank" rel="noopener noreferrer" class="attach-link-anchor" title="새 창에서 원본 열기">${escapeHtml(displayPath)}</a>
              </div>
            </details>
          `;

          userHtml += `</div>`; // .msg-attach-card
        });
        userHtml += `</div>`; // .message-attachments
      }

      const timeText = formatMessageTime(turn.timestamp);
      const isProcessing = !!turn.isProcessing;
      const metaHtml = `
        <div class="user-turn-meta">
          ${isProcessing ? '<span class="user-processing-indicator" title="에이전트가 처리 중입니다..."><span class="user-spinner-dot"></span></span>' : ''}
          ${timeText ? `<span class="turn-time user-turn-time">${escapeHtml(timeText)}</span>` : ''}
          <button class="turn-reply-btn user-reply-btn" type="button" title="답장 (Reply)" aria-label="답장">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 17 4 12 9 7"></polyline>
              <path d="M20 18v-2a4 4 0 0 0-4-4H4"></path>
            </svg>
          </button>
          <button class="turn-copy-btn user-copy-btn" type="button" title="메시지 복사" aria-label="메시지 복사">
            <svg class="icon-copy" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
            <svg class="icon-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:none;">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </button>
        </div>
      `;

      msgEl.innerHTML = `
        <div class="user-message-row">
          ${metaHtml}
          <div class="bubble">${userHtml}</div>
        </div>
      `;

      if (textLoadQueue.length > 0) {
        setTimeout(() => {
          textLoadQueue.forEach(item => {
            const el = document.getElementById(item.elementId);
            if (el) loadAttachmentText(item.url, el);
          });
        }, 10);
      }
    } else {
      msgEl.innerHTML = `<div class="bubble">${buildAssistantTurnBody(turn)}</div>`;
    }

    return msgEl;
  }

  function appendTurn(turn) {
    const msgEl = createTurnElement(turn);
    chatHistory.appendChild(msgEl);
    scrollToBottom();
    updateUserProcessingState();
  }

  function updateUserProcessingState() {
    if (!chatHistory) return;
    const userMsgs = chatHistory.querySelectorAll('.message.user');
    if (userMsgs.length === 0) return;

    // 모든 사용자 메시지에서 기존 스피너 제거
    chatHistory.querySelectorAll('.user-processing-indicator').forEach(el => el.remove());

    // 현재 세션이 busy(생각 중, 도구 실행 중, 또는 typing-msg 존재) 상태라면
    // 가장 최근 사용자 메시지 메타 영역(가장 앞)에 움직이는 스피너 추가
    if (isSessionBusy()) {
      const lastUserMsg = userMsgs[userMsgs.length - 1];
      const meta = lastUserMsg.querySelector('.user-turn-meta');
      if (meta && !meta.querySelector('.user-processing-indicator')) {
        const spinner = document.createElement('span');
        spinner.className = 'user-processing-indicator';
        spinner.title = '에이전트가 처리 중입니다...';
        spinner.innerHTML = '<span class="user-spinner-dot"></span>';
        meta.insertBefore(spinner, meta.firstChild);
      }
    }
  }

  function updateAssistantTurnElement(msgEl, turn) {
    const pendingQuestionState = capturePendingQuestionState(msgEl);
    msgEl.__turnData = turn;
    msgEl.classList.toggle('free-llm', !!turn.usedFreeLlm);
    const wasOpen = msgEl.querySelector('.work-process-block')?.open;
    const isGenerating = !turn.content || !turn.content.trim();
    const shouldOpen = (wasOpen !== false) || isGenerating;
    msgEl.innerHTML = `<div class="bubble">${buildAssistantTurnBody(turn, shouldOpen)}</div>`;
    restorePendingQuestionState(msgEl, pendingQuestionState);
    if (shouldOpen) {
      const block = msgEl.querySelector('.work-process-block');
      if (block) block.open = true;
    }
    updateUserProcessingState();
  }

  let isSyncingSession = false;
  let lastSyncTime = 0;

  async function syncActiveSession(forceReconnect = true) {
    if (!currentSession || isSyncingSession) return;
    const now = Date.now();
    // 1초 이내 빈번한 중복 sync 호출 방지 (알림창 열고 닫을 때 focus/visibilitychange 연쇄 호출 방어)
    if (now - lastSyncTime < 1000 && !forceReconnect) return;
    lastSyncTime = now;

    const cid = currentSession.cid || '';
    const sessionName = currentSession.name || (cid ? `rc_${cid.slice(0, 8)}` : '');
    if (!cid && !sessionName) return;

    isSyncingSession = true;
    try {
      const res = await fetch(`/api/transcript?cid=${encodeURIComponent(cid)}&session=${encodeURIComponent(sessionName)}&limit=100`);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.turns)) {
          const typingEl = chatHistory.querySelector('.typing-msg');

          if (data.turns.length > 0) {
            const existingMessages = chatHistory.querySelectorAll('.message:not(.typing-msg)');
            const grouped = groupTurnsForDisplay(data.turns);

            if (existingMessages.length === 0) {
              chatHistory.innerHTML = '';
              grouped.forEach(t => appendTurn(t));
              if (isAutoScroll) {
                scrollToBottom(true);
              }
            } else {
              const latestServerTurn = grouped[grouped.length - 1];
              const lastRenderedEl = chatHistory.querySelector('.message:last-of-type:not(.typing-msg)');
              const lastRenderedTurn = lastRenderedEl ? lastRenderedEl.__turnData : null;

              const isDifferentLastTurn = !lastRenderedTurn ||
                latestServerTurn.index !== lastRenderedTurn.index ||
                latestServerTurn.role !== lastRenderedTurn.role ||
                (latestServerTurn.content || '') !== (lastRenderedTurn.content || '') ||
                ((latestServerTurn.toolCalls || []).length !== (lastRenderedTurn.toolCalls || []).length);

              // 마지막 턴만 내용/도구가 갱신된 경우 (경량 증분 업데이트로 전체 DOM 재생성 방지)
              const isOnlyLastTurnUpdated = lastRenderedTurn &&
                lastRenderedEl &&
                grouped.length === existingMessages.length &&
                latestServerTurn.index === lastRenderedTurn.index &&
                latestServerTurn.role === lastRenderedTurn.role &&
                isDifferentLastTurn;

              // 사용자가 이전 메시지를 로드한 상태(existingMessages.length > grouped.length)에서는
              // 단순 길이 비교로 전체 DOM을 날리지 않음!
              const hasLoadedEarlier = earliestLoadedTurnIndex !== null && existingMessages.length >= grouped.length;
              const needsFullRerender = !isOnlyLastTurnUpdated && (isDifferentLastTurn || (!hasLoadedEarlier && grouped.length !== existingMessages.length));

              if (isOnlyLastTurnUpdated) {
                // 경량 업데이트: 전체 대화를 날리지 않고 마지막 턴 엘리먼트만 갱신
                const prevScrollTop = chatContainer.scrollTop;
                const wasNearBottom = isAutoScroll && ((chatContainer.scrollHeight - chatContainer.scrollTop - chatContainer.clientHeight) < 180);

                const pendingQuestionState = capturePendingQuestionState(lastRenderedEl);
                const newLastEl = createTurnElement(latestServerTurn);
                if (newLastEl) {
                  restorePendingQuestionState(newLastEl, pendingQuestionState);
                  chatHistory.replaceChild(newLastEl, lastRenderedEl);
                  updateUserProcessingState();
                  if (wasNearBottom) {
                    scrollToBottom(true);
                  } else {
                    chatContainer.scrollTop = prevScrollTop;
                  }
                }
              } else if (needsFullRerender) {
                // 현재 스크롤 위치 및 바닥 여부 정밀 보존
                const prevScrollTop = chatContainer.scrollTop;
                const wasNearBottom = isAutoScroll && ((chatContainer.scrollHeight - chatContainer.scrollTop - chatContainer.clientHeight) < 180);

                const pendingQuestionState = capturePendingQuestionState(chatHistory);
                chatHistory.innerHTML = '';
                hasEarlierMessages = !!data.hasEarlier;
                earliestLoadedTurnIndex = data.earliestIndex || (data.turns && data.turns[0] ? data.turns[0].index : null);

                if (hasEarlierMessages) {
                  const remaining = Math.max(0, (data.totalCount || 0) - data.turns.length);
                  renderLoadEarlierButton(remaining);
                }
                grouped.forEach(t => appendTurn(t));
                restorePendingQuestionState(chatHistory, pendingQuestionState);

                if (wasNearBottom) {
                  scrollToBottom(true);
                } else {
                  // 사용자가 중간 대화를 읽거나 캡처하려고 터치 중이었다면 원래 스크롤 위치 완벽 복원
                  chatContainer.scrollTop = prevScrollTop;
                }
              }
            }

            if (data.activeModel && cid) {
              if (currentSession) currentSession.activeModel = data.activeModel;
              syncSessionModel(data.activeModel, cid);
            }

            // Ensure typing indicator is removed if assistant turn is present
            const hasAssistantTurn = data.turns.some(t => t.role === 'assistant');
            if (hasAssistantTurn && typingEl) {
              typingEl.remove();
            }

            // 마지막 턴이 완결된 어시스턴트 턴(본문 내용 존재)이면 실행 플래그 해제
            const latestTurn = data.turns[data.turns.length - 1];
            if (latestTurn && latestTurn.role === 'assistant' && latestTurn.content && latestTurn.content.trim()) {
              if (currentSession) {
                currentSession.isRunning = false;
                currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('Sync active session error:', err);
    } finally {
      isSyncingSession = false;
      checkAndProcessQueue();
      updateUserProcessingState();
    }

    // Reconnect SSE if requested or if dead
    if (forceReconnect || !activeEventSource || activeEventSource.readyState === EventSource.CLOSED) {
      if (activeEventSource) {
        try { activeEventSource.close(); } catch (e) {}
        activeEventSource = null;
      }
      connectStream(cid, sessionName);
    }
  }

  function connectStream(cid, sessionName) {
    if (!cid && !sessionName) return;
    const url = `/api/stream?cid=${encodeURIComponent(cid)}&session=${encodeURIComponent(sessionName)}`;
    activeEventSource = new EventSource(url);

    activeEventSource.addEventListener('connected', () => {
      console.log('SSE Stream connected for', cid || sessionName);
    });

    activeEventSource.addEventListener('turn', (e) => {
      try {
        const turn = JSON.parse(e.data);
        // Remove empty state notice or terminal container if present
        const notice = chatHistory.querySelector('.empty-state');
        if (notice) notice.remove();

        const term = chatHistory.querySelector('.terminal-container');
        if (term) term.remove();

        // Remove typing indicator if present
        const typingEl = chatHistory.querySelector('.typing-msg');
        if (typingEl) typingEl.remove();

        const lastMsg = chatHistory.lastElementChild;

        // 1. Deduplicate user turn if already rendered optimistically
        if (turn.role === 'user') {
          const incomingText = (turn.content || '').trim();
          const recentUserMsgs = Array.from(chatHistory.querySelectorAll('.message.user')).slice(-3);
          let matched = false;
          for (const uMsg of recentUserMsgs) {
            const uTurn = uMsg.__turnData || {};
            const uText = (uTurn.content || uMsg.querySelector('.bubble')?.innerText || '').trim();
            if (uText === incomingText || (uText && incomingText && (uText.includes(incomingText) || incomingText.includes(uText)))) {
              uMsg.__turnData = turn;
              matched = true;
              break;
            }
          }
          if (matched) return;
        }

        // 2. Merge with last message if it is an assistant turn
        if (lastMsg && lastMsg.classList.contains('assistant') && turn.role === 'assistant' && !lastMsg.__turnData?.isError && !turn.isError) {
          const prevTurn = lastMsg.__turnData;
          if (prevTurn) {
            if (turn.thinking && typeof turn.thinking === 'string' && turn.thinking.trim()) {
              prevTurn.thinkings = prevTurn.thinkings || (prevTurn.thinking ? [prevTurn.thinking] : []);
              prevTurn.thinkings.push(turn.thinking.trim());
              prevTurn.thinking = turn.thinking.trim();
            }
            if (Array.isArray(turn.toolCalls) && turn.toolCalls.length > 0) {
              prevTurn.toolCalls = (prevTurn.toolCalls || []).concat(turn.toolCalls);
            }
            if (turn.content && typeof turn.content === 'string' && turn.content.trim()) {
              prevTurn.content = (prevTurn.content ? prevTurn.content + '\n\n' : '') + turn.content.trim();
            }
            if (turn.questionData) {
              prevTurn.questionData = turn.questionData;
            }
            if (turn.usedFreeLlm) {
              prevTurn.usedFreeLlm = true;
              if (turn.reverseFallback) prevTurn.reverseFallback = true;
              if (turn.freeLlmProvider) {
                prevTurn.freeLlmProvider = turn.freeLlmProvider;
              }
              if (turn.freeLlmMeta) {
                prevTurn.freeLlmMeta = turn.freeLlmMeta;
              }
            }
            prevTurn.index = turn.index || prevTurn.index;
            prevTurn.timestamp = turn.timestamp || prevTurn.timestamp;
            updateAssistantTurnElement(lastMsg, prevTurn);
            scrollToBottom();
            if (prevTurn.content || prevTurn.questionData) {
              if (currentSession && prevTurn.content && prevTurn.content.trim()) {
                currentSession.isRunning = false;
                currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
                updateUserProcessingState();
              }
              checkAndProcessQueue();
            }
            return;
          }
        }

        if (turn.role === 'assistant' && turn.content && turn.content.trim() && currentSession) {
          currentSession.isRunning = false;
          currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
        }
        if (turn.isError && currentSession) {
          // An error turn ends the run (a quota error may still be followed
          // by fallback_status: retrying + a free-LLM turn). Never leave the
          // session marked running, or the next question gets queued forever.
          currentSession.isRunning = false;
          currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
          updateUserProcessingState();
        }
        appendTurn(turn);
        if (turn.reverseFallback) scrollToBottom(true);
        if (turn.role === 'assistant' && (turn.content || turn.isError)) {
          checkAndProcessQueue();
        }
      } catch (err) {
        console.error('Failed to parse turn event:', err);
      }
    });

    activeEventSource.addEventListener('fallback_status', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.status === 'retrying') {
          ensureLiveThinkingIndicator('● agy 쿼터 초과 — 무료 LLM으로 자동 전환 중...');
          if (currentSession) {
            currentSession.isRunning = true;
            currentSession.status = 'CASCADE_RUN_STATUS_RUNNING';
          }
          scrollToBottom(true);
        } else if (data.status === 'completed') {
          // Defensive cleanup in case the turn event was lost: never leave
          // the typing spinner / busy state stuck after completion.
          const typingEl = chatHistory ? chatHistory.querySelector('.typing-msg') : null;
          if (typingEl) typingEl.remove();
          if (currentSession) {
            currentSession.isRunning = false;
            currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
          }
          updateUserProcessingState();
          showToast(`무료 LLM(${data.engine || 'free'})으로 자동 전환되어 응답했습니다.`);
          checkAndProcessQueue();
        } else if (data.status === 'failed') {
          const typingEl = chatHistory ? chatHistory.querySelector('.typing-msg') : null;
          if (typingEl) typingEl.remove();
          if (currentSession) {
            currentSession.isRunning = false;
            currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
          }
          updateUserProcessingState();
          showToast(data.error || '무료 LLM 역방향 폴백도 실패했습니다.');
          checkAndProcessQueue();
        }
      } catch (err) {
        console.error('Failed to parse fallback_status event:', err);
      }
    });

    activeEventSource.addEventListener('terminal', (e) => {
      try {
        const data = JSON.parse(e.data);
        const termScreen = document.getElementById('terminalScreen');
        if (termScreen && data.text) {
          termScreen.innerText = data.text;
          scrollToBottom(true);
        } else if (!termScreen && data.text) {
          renderTerminalScreen(data.text, sessionName);
          scrollToBottom(true);
        }
      } catch (err) {
        console.error('Failed to parse terminal event:', err);
      }
    });

    activeEventSource.addEventListener('relay-url', (e) => {
      // Intentionally keep fixed direct link to https://antigravity.google.com/
    });

    activeEventSource.addEventListener('ping', () => {
      // Keepalive received
    });

    activeEventSource.onerror = (err) => {
      console.warn('SSE disconnected, retrying...', err);
    };
  }

  // --- File Attachments ---

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function renderAttachmentPreviews() {
    if (!attachmentPreviewBar) return;
    if (pendingAttachments.length === 0) {
      attachmentPreviewBar.style.display = 'none';
      attachmentPreviewBar.innerHTML = '';
      return;
    }

    attachmentPreviewBar.style.display = 'flex';
    attachmentPreviewBar.innerHTML = '';

    pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('div');
      chip.className = 'attachment-chip';

      const isImg = (att.type && att.type.startsWith('image/')) || /\.(png|jpe?g|gif|webp|svg)$/i.test(att.name || '');
      let thumbHtml = '';
      if (isImg && att.dataUrl) {
        thumbHtml = `<img src="${att.dataUrl}" class="attachment-thumb" alt="미리보기">`;
      } else {
        thumbHtml = `<span>📄</span>`;
      }

      chip.innerHTML = `
        ${thumbHtml}
        <span class="attachment-name">${escapeHtml(att.name)}</span>
        <button type="button" class="attachment-remove" aria-label="제거">✕</button>
      `;

      chip.querySelector('.attachment-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        pendingAttachments.splice(idx, 1);
        renderAttachmentPreviews();
        updateSendButtonState();
      });

      attachmentPreviewBar.appendChild(chip);
    });
  }

  function updateSendButtonState() {
    const hasText = !!composerInput.value.trim();
    const hasAttachments = pendingAttachments.length > 0;
    btnSend.disabled = (!hasText && !hasAttachments);
  }

  if (btnAttach && filePicker) {
    btnAttach.addEventListener('click', () => {
      filePicker.value = '';
      filePicker.click();
    });

    // agy v1.5.31: 빈(0초) MP4/MOV 사전 차단용 길이 프로브. 판정 불가 시 null(허용).
    function probeVideoDurationSeconds(file) {
      return new Promise((resolve) => {
        let url = '';
        try { url = URL.createObjectURL(file); } catch (_) { resolve(null); return; }
        const video = document.createElement('video');
        let settled = false;
        const done = (v) => { if (!settled) { settled = true; try { URL.revokeObjectURL(url); } catch (_) {} resolve(v); } };
        const timer = setTimeout(() => done(null), 3000);
        video.preload = 'metadata';
        video.onloadedmetadata = () => { clearTimeout(timer); done(Number.isFinite(video.duration) ? video.duration : null); };
        video.onerror = () => { clearTimeout(timer); done(null); };
        video.src = url;
      });
    }

    // agy v1.5.32: 이미지 첨부 압축 상한 2000px·3.75MiB raw.
    // 예산 내 PNG는 재인코딩을 생략하고, 초과 시 JPEG로 변환해 파일명·MIME을 갱신한다.
    const MAX_IMAGE_DIMENSION = 2000;
    const MAX_IMAGE_RAW_BYTES = 3.75 * 1024 * 1024;
    async function prepareImageAttachment(file) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type || '')) return null;
      let bitmap = null;
      let objectUrl = '';
      try {
        if (typeof createImageBitmap === 'function') {
          bitmap = await createImageBitmap(file);
        } else {
          objectUrl = URL.createObjectURL(file);
          bitmap = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = objectUrl;
          });
        }
        const width = bitmap.width || bitmap.naturalWidth || 0;
        const height = bitmap.height || bitmap.naturalHeight || 0;
        if (!width || !height) return null;
        if (Math.max(width, height) <= MAX_IMAGE_DIMENSION && file.size <= MAX_IMAGE_RAW_BYTES) {
          return null; // 예산 내 원본 유지 (PNG 재인코딩 생략)
        }
        const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
        if (!blob) return null;
        return {
          name: (file.name || 'image').replace(/\.[^.]+$/, '') + '.jpg',
          size: blob.size,
          type: 'image/jpeg',
          dataUrl: await readFileAsDataURL(blob)
        };
      } catch (_) {
        return null;
      } finally {
        if (bitmap && typeof bitmap.close === 'function') bitmap.close();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
    }

    filePicker.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;

      const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // agy v1.5.29: 8 MiB client-side cap
      for (const f of files) {
        const isAudioClip = (f.type || '').startsWith('audio/');
        if (f.size === 0) {
          showToast(`빈 파일은 첨부할 수 없습니다: ${f.name}`);
          continue;
        }
        const isCompressibleImage = ['image/png', 'image/jpeg', 'image/webp'].includes(f.type || '');
        if (!isAudioClip && !isCompressibleImage && f.size > MAX_ATTACHMENT_BYTES) {
          showToast(`첨부 파일 크기가 8 MiB 제한을 초과했습니다: ${f.name}`);
          continue;
        }
        // agy v1.5.31: 0초 MP4/MOV는 모델 턴 실패 전에 차단, 미지원 이미지는 플레이스홀더 대체 가능성 안내
        if (/\.(mp4|mov)$/i.test(f.name || '') || ['video/mp4', 'video/quicktime'].includes(f.type || '')) {
          const durationSec = await probeVideoDurationSeconds(f);
          if (durationSec === 0) {
            showToast(`길이가 0초인 영상은 첨부할 수 없습니다: ${f.name}`);
            continue;
          }
        }
        if (/\.(bmp|tiff?|heic|heif)$/i.test(f.name || '')) {
          showToast(`모델에 따라 이미지 대신 설명 플레이스홀더로 대체될 수 있습니다: ${f.name}`);
        }
        try {
          const prepared = await prepareImageAttachment(f);
          const attachment = prepared || {
            name: f.name,
            size: f.size,
            type: f.type,
            dataUrl: await readFileAsDataURL(f)
          };
          if (!isAudioClip && attachment.size > MAX_ATTACHMENT_BYTES) {
            showToast(`첨부 파일 크기가 8 MiB 제한을 초과했습니다: ${f.name}`);
            continue;
          }
          pendingAttachments.push(attachment);
        } catch (err) {
          console.error('Failed to read file:', f.name, err);
        }
      }
      renderAttachmentPreviews();
      updateSendButtonState();
    });
  }

  // --- Message Queue (대기열) System ---

  const queuedContainer = document.getElementById('queued-messages-container');

  function getActiveQueue() {
    const cid = currentSession ? (currentSession.cid || currentSession.name || 'default') : 'default';
    try {
      const raw = localStorage.getItem('sm_queue_' + cid);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function saveActiveQueue(queue) {
    const cid = currentSession ? (currentSession.cid || currentSession.name || 'default') : 'default';
    try {
      if (queue && queue.length > 0) {
        localStorage.setItem('sm_queue_' + cid, JSON.stringify(queue));
      } else {
        localStorage.removeItem('sm_queue_' + cid);
      }
    } catch (e) {}
  }

  function isSessionBusy() {
    // 1. 질문 카드가 대기 중이면(Pending question) 사용자가 직접 선택/입력해야 하므로 busy가 아님!
    const pendingCard = chatHistory ? chatHistory.querySelector('.question-card.pending') : null;
    if (pendingCard) return false;

    const lastAssistantEl = chatHistory ? chatHistory.querySelector('.message.assistant:last-of-type') : null;
    if (lastAssistantEl && lastAssistantEl.__turnData && lastAssistantEl.__turnData.questionData && lastAssistantEl.__turnData.questionData.isPending) {
      return false;
    }

    // 1-1. 직전 어시스턴트 턴이 에러로 끝났으면 잔여 isRunning 플래그 때문에
    // 새 질문이 큐에 갇히지 않게 한다. 단, 폴백 진행 스피너가 떠 있으면 busy.
    if (lastAssistantEl && lastAssistantEl.__turnData && lastAssistantEl.__turnData.isError
      && !(chatHistory && chatHistory.querySelector('.typing-msg')) && !isSending) {
      if (currentSession && (currentSession.isRunning || currentSession.status === 'CASCADE_RUN_STATUS_RUNNING')) {
        currentSession.isRunning = false;
        currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
      }
      return false;
    }

    // 2. 현재 전송 중이거나 타이핑 스피너가 표시 중인 경우 확실히 busy
    if (isSending) return true;
    if (chatHistory && chatHistory.querySelector('.typing-msg')) return true;

    // 3. 마지막 대화 요소가 사용자 턴이고 아직 어시스턴트 응답이 도착하지 않은 대기 상태라면 busy
    const lastChild = chatHistory ? chatHistory.lastElementChild : null;
    if (lastChild && lastChild.classList.contains('user')) {
      return true;
    }

    // 4. 세션 레벨 실행 상태 확인: 백엔드에서 에이전트 프로세스가 활성 작업 중인 경우
    if (currentSession && (currentSession.isRunning || currentSession.status === 'CASCADE_RUN_STATUS_RUNNING')) {
      return true;
    }

    // 5. 마지막 어시스턴트 턴이 아직 생성 중(본문 텍스트 부재 또는 도구 실행 중)인 경우
    if (lastAssistantEl && lastAssistantEl.__turnData) {
      const t = lastAssistantEl.__turnData;
      const isGenerating = !t.content || !t.content.trim();
      if (isGenerating && (t.thinking || (t.toolCalls && t.toolCalls.length > 0))) {
        return true;
      }
      if (t.toolCalls && t.toolCalls.some(tc => tc.status === 'RUNNING' || tc.status === 'IN_PROGRESS')) {
        return true;
      }
    }

    // 6. UI 상에 활성 처리 스피너가 돌고 있는 경우
    if (chatHistory && chatHistory.querySelector('.user-processing-indicator, .thinking-spinner-mini')) {
      return true;
    }

    // 그 외 어시스턴트 최종 응답이 완료된 상태(또는 대화 없음)는 한가한(IDLE) 상태임
    return false;
  }

  function renderQueuedMessages() {
    if (!queuedContainer) return;
    const queue = getActiveQueue();
    if (!queue || queue.length === 0) {
      queuedContainer.style.display = 'none';
      queuedContainer.innerHTML = '';
      return;
    }

    queuedContainer.style.display = 'flex';
    const total = queue.length;
    queuedContainer.innerHTML = queue.map((item, idx) => {
      const timeStr = item.timeStr || (item.createdAt ? formatMessageTime(new Date(item.createdAt).toISOString()) : '방금');
      const attachInfo = item.attachments && item.attachments.length > 0
        ? `<div class="queued-attachments">📎 첨부파일 ${item.attachments.length}개 (${escapeHtml(item.attachments.map(a => a.name).join(', '))})</div>`
        : '';
      return `
        <div class="queued-card" data-qid="${item.id}">
          <div class="queued-card-header">
            <div class="queued-badge-wrap">
              <span class="queued-badge">대기 중 ${idx + 1}/${total}</span>
              <span class="queued-time">${escapeHtml(timeStr)}</span>
            </div>
            ${total > 1 ? `
              <div class="queued-reorder-actions">
                <button type="button" class="btn-queue-order btn-queue-up" data-idx="${idx}" title="위로 이동" ${idx === 0 ? 'disabled' : ''}>▲</button>
                <button type="button" class="btn-queue-order btn-queue-down" data-idx="${idx}" title="아래로 이동" ${idx === total - 1 ? 'disabled' : ''}>▼</button>
              </div>
            ` : ''}
          </div>
          <div class="queued-card-body">
            <div class="queued-text">${escapeHtml(item.text || (item.attachments && item.attachments.length > 0 ? '(첨부 미디어)' : ''))}</div>
            ${attachInfo}
          </div>
          <div class="queued-card-actions">
            <button type="button" class="btn-queue-action btn-queue-send" data-idx="${idx}" title="현재 대기 없이 바로 보내기">
              ⚡ 바로 보내기
            </button>
            <button type="button" class="btn-queue-action btn-queue-edit" data-idx="${idx}" title="입력창으로 불러와 수정">
              ✏️ 수정
            </button>
            <button type="button" class="btn-queue-action btn-queue-discard" data-idx="${idx}" title="대기열에서 삭제">
              🗑️ 폐기
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  if (queuedContainer) {
    queuedContainer.addEventListener('click', (e) => {
      const queue = getActiveQueue();
      if (!queue || queue.length === 0) return;

      // 1. 위로 이동
      const upBtn = e.target.closest('.btn-queue-up');
      if (upBtn) {
        e.stopPropagation();
        const idx = parseInt(upBtn.getAttribute('data-idx'), 10);
        if (idx > 0 && idx < queue.length) {
          const temp = queue[idx - 1];
          queue[idx - 1] = queue[idx];
          queue[idx] = temp;
          saveActiveQueue(queue);
          renderQueuedMessages();
        }
        return;
      }

      // 2. 아래로 이동
      const downBtn = e.target.closest('.btn-queue-down');
      if (downBtn) {
        e.stopPropagation();
        const idx = parseInt(downBtn.getAttribute('data-idx'), 10);
        if (idx >= 0 && idx < queue.length - 1) {
          const temp = queue[idx + 1];
          queue[idx + 1] = queue[idx];
          queue[idx] = temp;
          saveActiveQueue(queue);
          renderQueuedMessages();
        }
        return;
      }

      // 3. 바로 보내기
      const sendBtn = e.target.closest('.btn-queue-send');
      if (sendBtn) {
        e.stopPropagation();
        const idx = parseInt(sendBtn.getAttribute('data-idx'), 10);
        if (idx >= 0 && idx < queue.length) {
          const item = queue.splice(idx, 1)[0];
          saveActiveQueue(queue);
          renderQueuedMessages();
          executeDirectSend(item.text, item.attachments || []);
        }
        return;
      }

      // 4. 수정하기
      const editBtn = e.target.closest('.btn-queue-edit');
      if (editBtn) {
        e.stopPropagation();
        const idx = parseInt(editBtn.getAttribute('data-idx'), 10);
        if (idx >= 0 && idx < queue.length) {
          const item = queue.splice(idx, 1)[0];
          saveActiveQueue(queue);
          renderQueuedMessages();
          composerInput.value = item.text || '';
          composerInput.style.height = 'auto';
          composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
          pendingAttachments = (item.attachments || []).map(a => ({
            name: a.name,
            type: a.type,
            dataUrl: a.dataUrl || a.url
          }));
          renderAttachmentPreviews();
          updateSendButtonState();
          composerInput.focus();
        }
        return;
      }

      // 5. 폐기하기
      const discardBtn = e.target.closest('.btn-queue-discard');
      if (discardBtn) {
        e.stopPropagation();
        const idx = parseInt(discardBtn.getAttribute('data-idx'), 10);
        if (idx >= 0 && idx < queue.length) {
          queue.splice(idx, 1);
          saveActiveQueue(queue);
          renderQueuedMessages();
        }
        return;
      }
    });
  }

  function checkAndProcessQueue() {
    if (!currentSession || isSending || isSessionBusy()) return;
    const queue = getActiveQueue();
    if (queue && queue.length > 0) {
      const nextItem = queue.shift();
      saveActiveQueue(queue);
      renderQueuedMessages();
      setTimeout(() => {
        executeDirectSend(nextItem.text, nextItem.attachments || []);
      }, 300);
    }
  }

  // --- Send Message ---

  let isSending = false;

  async function startNewConversation(text, requestedModel = null) {
    if (!text || !text.trim() || isSending) return;
    isSending = true;
    if (btnSend) btnSend.disabled = true;
    if (btnDrawerSend) btnDrawerSend.disabled = true;
    if (composerInput) composerInput.disabled = true;
    if (drawerComposerInput) drawerComposerInput.disabled = true;

    showToast('새 대화를 시작하는 중...');

    try {
      const modelObj = getSelectedModel();
      const targetModelId = requestedModel || modelObj?.id || DEFAULT_MODEL_ID;

      const res = await fetch('/api/new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: text.trim(),
          model: targetModelId
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || '새 대화 생성 실패');
      }

      const newConv = data.result?.response?.newConversation;
      const cid = newConv?.conversationId;

      await fetchSessions();

      if (cid) {
        const customTitle = pendingInitialTitle || text.trim().slice(0, 40);
        const newSessionObj = {
          cid: cid,
          name: `rc_${cid.slice(0, 8)}`,
          title: customTitle,
          status: 'running',
          type: 'daemon'
        };
        selectSession(newSessionObj);
        closeDrawer();

        if (pendingInitialTitle) {
          const titleToSet = pendingInitialTitle;
          pendingInitialTitle = null;
          fetch('/api/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cid, title: titleToSet })
          }).then(() => fetchSessions()).catch(e => console.warn('Pre-rename failed:', e));
        }

        showToast('새 대화가 시작되었습니다.');
      } else {
        closeDrawer();
        showToast('새 대화가 생성되었습니다.');
      }
    } catch (err) {
      console.error('Failed to start new conversation:', err);
      alert(`새 대화 시작 오류: ${err.message}`);
    } finally {
      isSending = false;
      if (composerInput) {
        composerInput.disabled = false;
        composerInput.value = '';
        composerInput.style.height = 'auto';
      }
      if (drawerComposerInput) {
        drawerComposerInput.disabled = false;
        drawerComposerInput.value = '';
        drawerComposerInput.style.height = 'auto';
      }
      updateSendButtonState();
      if (btnDrawerSend) btnDrawerSend.disabled = true;
      if (btnAttach) btnAttach.disabled = false;
    }
  }

  async function sendMessage() {
    if (isRecording || isVoiceStarting) {
      stopVoiceRecording(true, true);
      return;
    }
    if (isSending) return;
    const rawText = composerInput.value.trim();
    const hasAttachments = pendingAttachments.length > 0;
    if (!rawText && !hasAttachments) return;

    // 로컬 모달/액션 슬래시 커맨드를 직접 입력 후 전송한 경우 서버로 보내지 않고 즉시 실행
    if (!hasAttachments && !activeReplyTarget && rawText.startsWith('/')) {
      const localActionItem = (typeof SLASH_ACTIONS !== 'undefined' ? SLASH_ACTIONS : []).find(
        item => item.action && item.cmd.toLowerCase() === rawText.toLowerCase()
      );
      if (localActionItem) {
        composerInput.value = '';
        composerInput.style.height = 'auto';
        if (typeof hideSlashMenu === 'function') hideSlashMenu();
        updateSendButtonState();
        localActionItem.action();
        return;
      }
    }

    let text = rawText;
    if (activeReplyTarget) {
      const snippet = (activeReplyTarget.snippet || '').replace(/\r?\n+/g, ' ').slice(0, 120);
      const quoteBlock = `> ↩️ **[인용 - ${activeReplyTarget.authorLabel}]**: ${snippet}\n\n`;
      text = quoteBlock + (rawText || '');
      cancelReply();
    }

    // 만약 세션이 선택되지 않은 상태라면 자동으로 새 대화 시작!
    if (!currentSession) {
      if (text) {
        await startNewConversation(text);
      }
      return;
    }

    const queue = getActiveQueue();

    // 대기열에 이미 이전 대기 메시지가 있거나, 현재 에이전트가 처리 중(isSessionBusy)인 경우에만 큐에 추가
    if ((queue && queue.length > 0) || isSessionBusy()) {
      queue.push({
        id: 'q_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        text: text,
        attachments: [...pendingAttachments],
        createdAt: Date.now(),
        timeStr: new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
      });
      saveActiveQueue(queue);
      composerInput.value = '';
      composerInput.style.height = 'auto';
      pendingAttachments = [];
      renderAttachmentPreviews();
      updateSendButtonState();
      renderQueuedMessages();
      return;
    }

    const attachmentsToUpload = [...pendingAttachments];
    pendingAttachments = [];
    renderAttachmentPreviews();
    composerInput.value = '';
    composerInput.style.height = 'auto';

    await executeDirectSend(text, attachmentsToUpload);
  }

  async function executeDirectSend(text, attachmentsToUpload = []) {
    if (isSending || !currentSession) return;
    isSending = true;
    btnSend.disabled = true;
    composerInput.disabled = true;
    if (btnAttach) btnAttach.disabled = true;

    const cid = currentSession.cid || '';
    const sessionName = currentSession.name || (cid ? `rc_${cid.slice(0, 8)}` : '');
    const isTerminalActive = !!document.getElementById('terminalScreen');

    // Mark current session as running immediately
    currentSession.isRunning = true;
    currentSession.status = 'CASCADE_RUN_STATUS_RUNNING';

    // Optimistic user turn if in chat turn mode
    if (!isTerminalActive) {
      const staleTypingEl = chatHistory ? chatHistory.querySelector('.typing-msg') : null;
      if (staleTypingEl) staleTypingEl.remove();
      appendTurn({
        role: 'user',
        content: text,
        isProcessing: true,
        attachments: (attachmentsToUpload || []).map(a => ({
          name: a.name,
          type: a.type,
          url: a.dataUrl || a.url
        })),
        timestamp: new Date().toISOString()
      });

      // Show live thinking indicator (Claude Style Live Pill)
      ensureLiveThinkingIndicator('● 응답 대기 중...');
      scrollToBottom(true);
    }

    try {
      let uploadedFiles = [];
      if (attachmentsToUpload && attachmentsToUpload.length > 0) {
        const uploadRes = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: attachmentsToUpload.map(a => ({
              name: a.name,
              type: a.type,
              data: a.dataUrl || a.url
            })),
            session: sessionName,
            cid: cid
          })
        });

        if (!uploadRes.ok) {
          const errData = await uploadRes.json();
          throw new Error(errData.error || '파일 업로드 실패');
        }

        const uploadData = await uploadRes.json();
        uploadedFiles = uploadData.files || [];
      }

      const selectedModelObj = typeof getSelectedModel === 'function' ? getSelectedModel() : null;
      const sendPayload = {
        session: sessionName,
        cid: cid,
        text: text,
        attachments: uploadedFiles
      };
      if (selectedModelObj && selectedModelObj.model) {
        sendPayload.model = selectedModelObj.model;
        const budget = typeof selectedEffort !== 'undefined'
          ? (selectedEffort === 'low' ? 1000 : (selectedEffort === 'mid' ? 4000 : -1))
          : -1;
        sendPayload.effort = typeof selectedEffort !== 'undefined' ? selectedEffort : 'high';
        sendPayload.plannerConfig = {
          planModel: selectedModelObj.model,
          requestedModel: { model: selectedModelObj.model },
          thinkingBudget: budget
        };
      }

      const res = await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sendPayload)
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const sendData = await res.json().catch(() => ({}));
      userOverrodeModelForCid = null;
      if (sendData.bridge === 'free-llm' && sendData.turn) {
        // Free-path replies never enter the agy transcript, so no SSE turn
        // will arrive: render the returned turn directly (the optimistic
        // user turn is already on screen, so only the assistant is added).
        const typingEl = chatHistory.querySelector('.typing-msg');
        if (typingEl) typingEl.remove();
        if (currentSession) {
          currentSession.isRunning = false;
          currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
        }
        appendTurn(sendData.turn);
        scrollToBottom(true);
      } else if (sendData.freeLlm && sendData.freeLlm.fallback) {
        showToast('무료 LLM 실패로 agy에 전달했습니다.');
      }
    } catch (err) {
      const msg = err && err.message ? err.message : '';
      if (msg && (msg.includes('not found') || msg.includes('No conversation'))) {
        alert(`세션을 찾을 수 없습니다: ${msg}\n세션 목록을 새로고침합니다.`);
        fetchSessions();
      } else if (msg && /5-hour|usage limit|quota|rate limit|exhausted|쿼터|레이트리밋/i.test(msg)) {
        const typingEl = chatHistory.querySelector('.typing-msg');
        if (typingEl) typingEl.remove();
        if (currentSession) {
          currentSession.isRunning = false;
          currentSession.status = 'CASCADE_RUN_STATUS_IDLE';
        }
        showToast(quotaGuidanceText(msg));
        if (typeof openModelPicker === 'function') {
          openModelPicker();
        }
      } else {
        alert(`전송 실패: ${msg}`);
      }
    } finally {
      isSending = false;
      composerInput.disabled = false;
      if (btnAttach) btnAttach.disabled = false;
      updateSendButtonState();
      composerInput.focus();
      scrollToBottom(true);
      checkAndProcessQueue();
      updateUserProcessingState();
    }
  }

  // --- Event Listeners ---

  document.getElementById('btn-drawer-toggle').addEventListener('click', openDrawer);
  document.getElementById('btn-open-drawer-action').addEventListener('click', openDrawer);
  document.getElementById('btn-drawer-close').addEventListener('click', closeDrawer);
  drawerBackdrop.addEventListener('click', closeDrawer);

  document.getElementById('btn-refresh').addEventListener('click', () => {
    fetchSessions();
    if (currentSession) {
      selectSession(currentSession);
    }
  });

  sessionSearchInput.addEventListener('input', (e) => {
    renderSessionList(e.target.value);
  });

  const btnGoogleWebEl = document.getElementById('btn-google-web');
  if (btnGoogleWebEl) {
    btnGoogleWebEl.addEventListener('click', (e) => {
      btnGoogleWebEl.href = 'https://antigravity.google.com/';
    });
  }

  let isComposing = false;
  composerInput.addEventListener('compositionstart', () => {
    isComposing = true;
  });
  composerInput.addEventListener('compositionend', () => {
    isComposing = false;
  });

  // --- CLI-style Prompt History Navigation (ArrowUp / ArrowDown & Mobile Buttons) ---
  let promptHistoryIndex = -1;
  let promptHistoryDraft = '';

  function resetPromptHistoryNavigation() {
    promptHistoryIndex = -1;
    promptHistoryDraft = '';
  }

  function getSessionPromptHistory() {
    if (!chatHistory) return [];
    const userMsgEls = chatHistory.querySelectorAll('.message.user');
    const history = [];
    userMsgEls.forEach((el) => {
      const turn = el.__turnData;
      const text = turn ? (turn.content || turn.text || '').trim() : '';
      if (text && history[history.length - 1] !== text) {
        history.push(text);
      }
    });
    return history;
  }

  function isCursorOnFirstLine(textarea) {
    if (!textarea) return false;
    if (!textarea.value) return true;
    if (textarea.selectionStart !== textarea.selectionEnd) return false;
    return textarea.value.slice(0, textarea.selectionStart).indexOf('\n') === -1;
  }

  function isCursorOnLastLine(textarea) {
    if (!textarea) return false;
    if (!textarea.value) return true;
    if (textarea.selectionStart !== textarea.selectionEnd) return false;
    return textarea.value.slice(textarea.selectionStart).indexOf('\n') === -1;
  }

  function applyComposerHistoryValue(val) {
    if (!composerInput) return;
    composerInput.value = val;
    composerInput.style.height = 'auto';
    composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
    composerInput.scrollTop = composerInput.scrollHeight;
    updateSendButtonState();
    const len = val.length;
    composerInput.setSelectionRange(len, len);
  }

  function navigatePromptHistory(direction) {
    const history = getSessionPromptHistory();
    if (history.length === 0) return false;

    if (direction === 'prev') {
      if (promptHistoryIndex === -1) {
        promptHistoryDraft = composerInput.value;
        promptHistoryIndex = history.length - 1;
      } else if (promptHistoryIndex > 0) {
        promptHistoryIndex--;
      } else {
        return true;
      }
      applyComposerHistoryValue(history[promptHistoryIndex]);
      return true;
    }

    if (direction === 'next') {
      if (promptHistoryIndex === -1) return false;
      if (promptHistoryIndex < history.length - 1) {
        promptHistoryIndex++;
        applyComposerHistoryValue(history[promptHistoryIndex]);
      } else {
        const draft = promptHistoryDraft;
        resetPromptHistoryNavigation();
        applyComposerHistoryValue(draft);
      }
      return true;
    }
    return false;
  }

  const btnHistoryPrev = document.getElementById('btn-history-prev');
  const btnHistoryNext = document.getElementById('btn-history-next');
  if (btnHistoryPrev) {
    btnHistoryPrev.addEventListener('click', (e) => {
      e.preventDefault();
      navigatePromptHistory('prev');
      if (composerInput) composerInput.focus();
    });
  }
  if (btnHistoryNext) {
    btnHistoryNext.addEventListener('click', (e) => {
      e.preventDefault();
      navigatePromptHistory('next');
      if (composerInput) composerInput.focus();
    });
  }

  composerInput.addEventListener('input', () => {
    // 사용자가 직접 입력/편집 시 히스토리 탐색 상태 초기화
    promptHistoryIndex = -1;
    // Autogrow up to 160px
    composerInput.style.height = 'auto';
    composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
    updateSendButtonState();
  });

  composerInput.addEventListener('keydown', (e) => {
    if (isComposing || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      resetPromptHistoryNavigation();
      sendMessage();
      return;
    }

    // 슬래시 커맨드 메뉴가 열려 있을 때는 슬래시 메뉴 내비게이션 우선
    if (slashActionMenu && !slashActionMenu.classList.contains('hidden')) return;

    if (e.key === 'ArrowUp' && isCursorOnFirstLine(composerInput)) {
      if (navigatePromptHistory('prev')) {
        e.preventDefault();
      }
    } else if (e.key === 'ArrowDown' && isCursorOnLastLine(composerInput)) {
      if (navigatePromptHistory('next')) {
        e.preventDefault();
      }
    }
  });

  btnSend.addEventListener('click', () => {
    resetPromptHistoryNavigation();
    sendMessage();
  });

  // Soft keyboard positioning with visualViewport API
  if (window.visualViewport) {
    const onViewportResize = () => {
      const composer = document.getElementById('composer');
      if (!composer) return;

      const vv = window.visualViewport;
      // 1. 임시로 transform을 해제하여 CSS 기본 레이아웃 상의 바닥 좌표 측정
      composer.style.transform = 'none';
      const rect = composer.getBoundingClientRect();

      // 2. 가시 뷰포트의 실제 바닥 좌표 (visualViewport 높이 + 상단 오프셋)
      const viewportBottom = vv.height + (vv.offsetTop || 0);

      // 3. 브라우저가 레이아웃을 줄이지 않아 키보드에 가려진 실제 오버랩(overlap)만 계산
      // 키보드 상단 윗선에 빈 공간(여백) 없이 0px 오차로 완벽 밀착
      const overlap = Math.max(0, Math.round(rect.bottom - viewportBottom));

      // 4. 상단 헤더 아래 안전선(Clamp): 최소 top 좌표를 상단 헤더 바로 아래로 제한하여 주소창 침범 방지
      const headerEl = document.getElementById('header');
      const headerH = headerEl ? headerEl.offsetHeight : 56;
      const minAllowedTop = headerH + 8;
      const maxAllowedOffset = Math.max(0, Math.round(rect.top - minAllowedTop));
      const finalOffset = Math.min(overlap, maxAllowedOffset);

      const isKeyboardOpen = finalOffset > 0;
      if (isKeyboardOpen) {
        composer.style.transform = `translateY(-${finalOffset}px)`;
        composer.classList.add('keyboard-active');
      } else {
        composer.style.transform = 'none';
        composer.classList.remove('keyboard-active');
      }

      if (chatContainer) {
        chatContainer.style.paddingBottom = isKeyboardOpen ? `${finalOffset + 16}px` : '16px';
      }

      // 오직 입력창에 직접 포커스가 가 있고 사용자가 원래 맨 바닥을 보고 있었을 때만 맨 아래로 정렬!
      // (중간 대화를 보거나 캡처하려고 터치/툴바 제스처를 취할 때는 스크롤 위치를 절대 건드리지 않음)
      if (isKeyboardOpen && document.activeElement === composerInput && isAutoScroll) {
        scrollToBottom(false);
      }
    };
    window.visualViewport.addEventListener('resize', onViewportResize);
    // 주의: visualViewport 'scroll' 리스너는 화면 터치/스크롤 제스처 시 발화하여 오작동을 유발하므로 등록하지 않음!
  }

  // --- In-chat Search Functionality (Reveals on Scroll-Up) ---

  function showChatSearchBar() {
    if (!chatSearchBar) return;
    chatSearchBar.classList.add('visible');
    resetSearchHideTimer();
  }

  function hideChatSearchBar() {
    if (!chatSearchBar) return;
    chatSearchBar.classList.remove('visible');
    clearTimeout(searchHideTimer);
    searchHideTimer = null;
    if (chatSearchInput && document.activeElement === chatSearchInput) {
      chatSearchInput.blur();
    }
    if (chatSearchInput && !chatSearchInput.value.trim()) {
      clearSearchHighlights();
    }
  }

  function resetSearchHideTimer() {
    clearTimeout(searchHideTimer);
    searchHideTimer = null;
    if (chatSearchInput && !chatSearchInput.value.trim()) {
      searchHideTimer = setTimeout(() => {
        if (!chatSearchInput.value.trim() && document.activeElement !== chatSearchInput) {
          hideChatSearchBar();
        }
      }, 3000);
    }
  }

  function clearSearchHighlights() {
    matchedMarks = [];
    currentMatchIndex = -1;
    if (chatSearchCount) chatSearchCount.style.display = 'none';
    if (chatSearchNav) chatSearchNav.style.display = 'none';

    if (!chatHistory) return;
    const existingMarks = chatHistory.querySelectorAll('mark.search-highlight');
    existingMarks.forEach(mark => {
      const parent = mark.parentNode;
      if (!parent) return;
      const textNode = document.createTextNode(mark.textContent);
      parent.replaceChild(textNode, mark);
      parent.normalize();
    });
  }

  function buildSearchRegex(query) {
    if (!query) return null;
    const trimmed = query.trim();
    if (!trimmed) return null;
    let escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Normalize dashes (hyphen, en-dash, em-dash, minus)
    escaped = escaped.replace(/[-—–−]+/g, '[-—–−]+');
    // Normalize whitespace (standard space, NBSP \u00A0, multiple spaces)
    escaped = escaped.replace(/\s+/g, '[\\s\\u00A0]+');
    return new RegExp(`(${escaped})`, 'gi');
  }

  function collectTextNodes(element) {
    const textNodes = [];
    function recurse(el) {
      if (!el) return;
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          if (child.nodeValue && child.nodeValue.trim().length > 0) {
            textNodes.push(child);
          }
        } else if (child.nodeType === 1) {
          const tag = child.tagName;
          if (tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'MARK') {
            recurse(child);
          }
        }
      }
    }
    recurse(element);
    return textNodes;
  }

  function highlightTextNode(node, regex) {
    if (!node || !node.nodeValue) return [];
    const val = node.nodeValue;
    regex.lastIndex = 0;
    if (!regex.test(val)) return [];

    regex.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    const createdMarks = [];
    let lastIdx = 0;
    let match;

    while ((match = regex.exec(val)) !== null) {
      const matchIndex = match.index;
      const matchText = match[0];

      if (matchIndex > lastIdx) {
        fragment.appendChild(document.createTextNode(val.slice(lastIdx, matchIndex)));
      }

      const mark = document.createElement('mark');
      mark.className = 'search-highlight';
      mark.textContent = matchText;
      fragment.appendChild(mark);
      createdMarks.push(mark);

      lastIdx = matchIndex + matchText.length;
      if (matchText.length === 0) {
        regex.lastIndex++;
      }
    }

    if (lastIdx < val.length) {
      fragment.appendChild(document.createTextNode(val.slice(lastIdx)));
    }

    if (node.parentNode) {
      node.parentNode.replaceChild(fragment, node);
    }
    return createdMarks;
  }

  function performChatSearch(query) {
    clearSearchHighlights();
    const regex = buildSearchRegex(query);
    if (!regex || !chatHistory) {
      resetSearchHideTimer();
      return;
    }

    clearTimeout(searchHideTimer);
    searchHideTimer = null;

    // Search all turn contents including user text, assistant markdown, thinking/tools, code blocks
    const targetBlocks = chatHistory.querySelectorAll('.user-content-text, .turn-markdown, .work-process-body, .code-block pre code');
    matchedMarks = [];

    targetBlocks.forEach(block => {
      const textNodes = collectTextNodes(block);
      textNodes.forEach(node => {
        const marks = highlightTextNode(node, regex);
        if (marks.length > 0) {
          matchedMarks.push(...marks);
        }
      });
    });

    const total = matchedMarks.length;

    if (total === 0) {
      if (chatSearchCount) {
        chatSearchCount.textContent = '0/0';
        chatSearchCount.style.display = 'inline-block';
      }
      if (chatSearchNav) chatSearchNav.style.display = 'none';
      currentMatchIndex = -1;
    } else {
      currentMatchIndex = 0;
      updateSearchNavDisplay();
      highlightCurrentMatch(0);
    }
  }

  function updateSearchNavDisplay() {
    const total = matchedMarks.length;
    if (total === 0) {
      if (chatSearchCount) {
        chatSearchCount.textContent = '0/0';
        chatSearchCount.style.display = 'inline-block';
      }
      if (chatSearchNav) chatSearchNav.style.display = 'none';
    } else {
      if (chatSearchCount) {
        chatSearchCount.textContent = `${currentMatchIndex + 1}/${total}`;
        chatSearchCount.style.display = 'inline-block';
      }
      if (chatSearchNav) chatSearchNav.style.display = 'inline-flex';
    }
  }

  function highlightCurrentMatch(index) {
    if (matchedMarks.length === 0) return;
    matchedMarks.forEach(m => m.classList.remove('search-highlight-current'));
    const target = matchedMarks[index];
    if (!target) return;

    target.classList.add('search-highlight-current');

    const parentDetails = target.closest('details');
    if (parentDetails && !parentDetails.open) {
      parentDetails.open = true;
    }

    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateSearchNavDisplay();
  }

  function navigateSearch(direction) {
    const total = matchedMarks.length;
    if (total === 0) return;
    if (direction === 'next') {
      currentMatchIndex = (currentMatchIndex + 1) % total;
    } else {
      currentMatchIndex = (currentMatchIndex - 1 + total) % total;
    }
    highlightCurrentMatch(currentMatchIndex);
  }

  if (chatSearchInput) {
    let searchDebounceTimer = null;
    chatSearchInput.addEventListener('input', (e) => {
      clearTimeout(searchDebounceTimer);
      const val = e.target.value;
      if (!val.trim()) {
        clearSearchHighlights();
        resetSearchHideTimer();
      } else {
        clearTimeout(searchHideTimer);
        searchDebounceTimer = setTimeout(() => {
          performChatSearch(val);
        }, 150);
      }
    });

    chatSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          navigateSearch('prev');
        } else {
          navigateSearch('next');
        }
      } else if (e.key === 'Escape') {
        hideChatSearchBar();
      }
    });

    chatSearchInput.addEventListener('focus', () => {
      clearTimeout(searchHideTimer);
    });

    chatSearchInput.addEventListener('blur', () => {
      resetSearchHideTimer();
    });
  }

  if (btnSearchPrev) {
    btnSearchPrev.addEventListener('click', () => navigateSearch('prev'));
  }
  if (btnSearchNext) {
    btnSearchNext.addEventListener('click', () => navigateSearch('next'));
  }
  if (btnSearchClose) {
    btnSearchClose.addEventListener('click', () => {
      if (chatSearchInput) chatSearchInput.value = '';
      clearSearchHighlights();
      hideChatSearchBar();
    });
  }

  let lastScrollTop = 0;
  chatContainer.addEventListener('scroll', () => {
    if (window.SessionManagerDashboard?.isOpen()) return;
    const currentScrollTop = chatContainer.scrollTop;
    const scrollDelta = lastScrollTop - currentScrollTop;
    const isScrollingUp = scrollDelta > 6;
    const isScrollingDown = scrollDelta < -6;
    lastScrollTop = currentScrollTop;

    // 대화 내용 검색창: 스크롤 업 하면 나타남 (상단 20px 이상에서)
    if (isScrollingUp && currentScrollTop > 20) {
      showChatSearchBar();
    } else if (isScrollingDown) {
      // 아무 입력없이 스크롤 다운 시 즉시 사라짐
      if (chatSearchInput && !chatSearchInput.value.trim() && document.activeElement !== chatSearchInput) {
        hideChatSearchBar();
      }
    }

    const isAtBottom = chatContainer.scrollHeight - currentScrollTop - chatContainer.clientHeight < 45;
    isAutoScroll = isAtBottom;
    if (isAtBottom) {
      btnScrollBottom.classList.remove('visible');
    } else {
      const composerEl = document.getElementById('composer');
      if (composerEl && btnScrollBottom) {
        const composerHeight = composerEl.offsetHeight || 74;
        btnScrollBottom.style.bottom = (composerHeight + 12) + 'px';
      }
      btnScrollBottom.classList.add('visible');
    }

    // Check top for infinite scroll loading of earlier messages only when scrolling upwards
    if (isScrollingUp && currentScrollTop < 120 && hasEarlierMessages && !isLoadingEarlier) {
      loadEarlierMessages();
    }
  }, { passive: true });

  btnScrollBottom.addEventListener('click', () => {
    isAutoScroll = true;
    chatContainer.scrollTo({ top: chatContainer.scrollHeight, behavior: 'smooth' });
    btnScrollBottom.classList.remove('visible');
  });

  // Auto-sync & reconnect when returning from another app or waking up
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncActiveSession(true);
    }
  });

  window.addEventListener('pageshow', () => {
    // Fired on page restore from BFCache or app resume
    syncActiveSession(true);
  });

  window.addEventListener('focus', () => {
    syncActiveSession(false);
  });

  // Safety poll: While waiting for agent response or thinking, poll every 3.5s to ensure no dropped events and auto-process queue
  setInterval(() => {
    if (document.visibilityState === 'visible' && currentSession) {
      const isAgentThinking = !!(chatHistory && chatHistory.querySelector('.typing-msg'));
      if (isAgentThinking || isSending) {
        syncActiveSession(false);
      } else {
        const queue = getActiveQueue();
        if (queue && queue.length > 0 && !isSessionBusy()) {
          checkAndProcessQueue();
        }
      }
    }
  }, 3500);

  // --- PWA Service Worker Registration & Install Prompt ---
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then((reg) => {
          console.log('[PWA] ServiceWorker registered with scope:', reg.scope);
        })
        .catch((err) => {
          console.warn('[PWA] ServiceWorker registration failed:', err);
        });
    });
  }

  let deferredInstallPrompt = null;
  const btnInstallPwa = document.getElementById('btn-install-pwa');
  const drawerInstallBanner = document.getElementById('drawer-install-banner');
  const btnDrawerInstallPwa = document.getElementById('btn-drawer-install-pwa');

  const setupInstallButtons = () => {
    const handleInstallClick = async () => {
      if (!deferredInstallPrompt) return;
      if (btnInstallPwa) btnInstallPwa.style.display = 'none';
      if (drawerInstallBanner) drawerInstallBanner.style.display = 'none';
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        console.log('[PWA] User choice:', choice.outcome);
      } catch (err) {
        console.error('[PWA] Error during prompt:', err);
      } finally {
        deferredInstallPrompt = null;
      }
    };

    if (btnInstallPwa) {
      btnInstallPwa.style.display = 'inline-flex';
      btnInstallPwa.onclick = handleInstallClick;
    }
    if (drawerInstallBanner && btnDrawerInstallPwa) {
      drawerInstallBanner.style.display = 'block';
      btnDrawerInstallPwa.onclick = handleInstallClick;
    }
  };

  window.addEventListener('beforeinstallprompt', (e) => {
    // Prevent default mini-infobar and save event for user action
    e.preventDefault();
    deferredInstallPrompt = e;
    setupInstallButtons();
  });

  window.addEventListener('appinstalled', () => {
    console.log('[PWA] App successfully installed');
    deferredInstallPrompt = null;
    if (btnInstallPwa) btnInstallPwa.style.display = 'none';
    if (drawerInstallBanner) drawerInstallBanner.style.display = 'none';
  });

  // --- Fullscreen Toggle ---
  const btnFullscreen = document.getElementById('btn-fullscreen');
  if (btnFullscreen) {
    const isFullscreenActive = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    const updateFsBtnText = () => {
      const active = isFullscreenActive();
      btnFullscreen.innerHTML = active
        ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"></path></svg> <span class="btn-text">창모드</span>`
        : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg> <span class="btn-text">전체화면</span>`;
    };

    btnFullscreen.addEventListener('click', async () => {
      try {
        if (!isFullscreenActive()) {
          const docEl = document.documentElement;
          if (docEl.requestFullscreen) {
            await docEl.requestFullscreen();
          } else if (docEl.webkitRequestFullscreen) {
            docEl.webkitRequestFullscreen();
          }
        } else {
          if (document.exitFullscreen) {
            await document.exitFullscreen();
          } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen();
          }
        }
      } catch (err) {
        console.warn('Fullscreen toggle failed:', err);
      }
    });

    document.addEventListener('fullscreenchange', updateFsBtnText);
    document.addEventListener('webkitfullscreenchange', updateFsBtnText);
  }

  // --- Copy & Review Action Handlers ---
  chatHistory.addEventListener('click', async (e) => {
    // -1. Conversation link chip (navigate to session or copy ID)
    const convChip = e.target.closest('.conv-link-chip');
    if (convChip) {
      e.preventDefault();
      e.stopPropagation();
      const convId = convChip.getAttribute('data-conv-id') || '';
      if (convId) {
        const target = (typeof sessions !== 'undefined' && Array.isArray(sessions))
          ? sessions.find(s => s.cid === convId || (s.cid && s.cid.startsWith(convId)))
          : null;
        if (target && typeof selectSession === 'function') {
          selectSession(target);
          showToast(`세션으로 이동: ${target.title || convId.slice(0, 8)}`);
        } else {
          await copyToClipboard(convId);
          showToast(`세션 ID 복사됨: ${convId.slice(0, 8)}`);
        }
      }
      return;
    }

    // 0. Local file preview & download link
    const fileLink = e.target.closest('.file-preview-link') || (e.target.closest('a') && ((e.target.closest('a').getAttribute('href') || '').startsWith('file://') || (e.target.closest('a').getAttribute('data-file-path') || '')) ? e.target.closest('a') : null);
    if (fileLink) {
      e.preventDefault();
      e.stopPropagation();
      const rawPath = fileLink.getAttribute('data-file-path') || fileLink.getAttribute('href');
      if (rawPath && rawPath !== '#') {
        openFileViewer(rawPath);
      }
      return;
    }

    // 0.5 TTS Speak button
    const ttsBtn = e.target.closest('.turn-action-tts-btn');
    if (ttsBtn) {
      e.stopPropagation();
      const msgEl = ttsBtn.closest('.message');
      const turn = msgEl?.__turnData;
      const textToSpeak = (turn?.content || msgEl?.querySelector('.turn-markdown')?.innerText || '').trim();
      if (textToSpeak) {
        speakText(textToSpeak, ttsBtn);
      }
      return;
    }

    // 0.8 Code block copy button (.copy-btn)
    const codeCopyBtn = e.target.closest('.copy-btn');
    if (codeCopyBtn && !codeCopyBtn.classList.contains('turn-copy-btn')) {
      e.preventDefault();
      e.stopPropagation();
      await copyCodeBlock(codeCopyBtn);
      return;
    }

    // 1. Message Copy button
    const copyBtn = e.target.closest('.turn-copy-btn');
    if (copyBtn) {
      e.stopPropagation();
      const msgEl = copyBtn.closest('.message');
      const turn = msgEl?.__turnData;
      const textToCopy = (turn?.content || msgEl?.querySelector('.turn-markdown')?.innerText || msgEl?.querySelector('.user-content-text')?.innerText || '').trim();
      if (textToCopy) {
        const ok = await copyToClipboard(textToCopy);
        if (ok) {
          const iconCopy = copyBtn.querySelector('.icon-copy');
          const iconCheck = copyBtn.querySelector('.icon-check');
          copyBtn.classList.add('copied');
          if (iconCopy) iconCopy.style.display = 'none';
          if (iconCheck) iconCheck.style.display = 'inline-block';
          setTimeout(() => {
            copyBtn.classList.remove('copied');
            if (iconCopy) iconCopy.style.display = 'inline-block';
            if (iconCheck) iconCheck.style.display = 'none';
          }, 1500);
        }
      }
      return;
    }

    // 1.5 Reply button
    const replyBtn = e.target.closest('.turn-reply-btn');
    if (replyBtn) {
      e.stopPropagation();
      const msgEl = replyBtn.closest('.message');
      const turn = msgEl?.__turnData;
      if (turn) {
        startReply(turn);
      }
      return;
    }

    // 1.5 Error card Retry / Switch Model buttons
    const errorRetryBtn = e.target.closest('.error-retry-btn');
    if (errorRetryBtn) {
      e.stopPropagation();
      if (errorRetryBtn.disabled || isSending) return;
      let retryText = (errorRetryBtn.getAttribute('data-retry-text') || '').trim();
      if (!retryText) {
        // Fallback: find the preceding user message turn in DOM
        let prevEl = errorRetryBtn.closest('.message')?.previousElementSibling;
        while (prevEl) {
          if (prevEl.classList.contains('user')) {
            retryText = (prevEl.__turnData?.content || prevEl.querySelector('.bubble')?.innerText || '').trim();
            if (retryText) break;
          }
          prevEl = prevEl.previousElementSibling;
        }
      }
      if (!retryText) {
        showToast('재실행할 이전 프롬프트를 찾을 수 없습니다.');
        return;
      }
      errorRetryBtn.disabled = true;
      const origHtml = errorRetryBtn.innerHTML;
      errorRetryBtn.innerHTML = '<span>⏳</span><span>재실행 중...</span>';
      executeDirectSend(retryText).finally(() => {
        if (document.body.contains(errorRetryBtn)) {
          errorRetryBtn.disabled = false;
          errorRetryBtn.innerHTML = origHtml;
        }
      });
      return;
    }

    const switchModelBtn = e.target.closest('.error-switch-model-btn');
    if (switchModelBtn) {
      e.stopPropagation();
      if (typeof openModelPicker === 'function') {
        openModelPicker();
      }
      return;
    }

    // 2. Review button
    const reviewBtn = e.target.closest('.turn-review-btn');
    if (reviewBtn) {
      e.stopPropagation();
      openReviewModal();
      return;
    }

    // 3. Toggle earlier tools button
    const toggleBtn = e.target.closest('.btn-toggle-tools');
    if (toggleBtn) {
      e.stopPropagation();
      const wrap = toggleBtn.nextElementSibling;
      if (wrap && wrap.classList.contains('earlier-tools-wrap')) {
        const isHidden = wrap.style.display === 'none';
        wrap.style.display = isHidden ? 'flex' : 'none';
        const count = toggleBtn.getAttribute('data-count') || '';
        toggleBtn.innerText = isHidden
          ? `▲ 도구 실행 내역 접기 (최신 2건만 보기)`
          : `▼ 이전 도구 실행 내역 ${count}건 더보기`;
      }
      return;
    }

    // 3.5 Question Option Item click/tap handler (ensures instant visual & input toggle on mobile)
    const optionItem = e.target.closest('.question-option-item');
    if (optionItem) {
      const card = optionItem.closest('.question-card');
      if (card && card.classList.contains('pending')) {
        const input = optionItem.querySelector('input');
        if (input && !input.disabled) {
          if (e.target !== input) {
            if (input.type === 'radio') {
              input.checked = true;
            } else if (input.type === 'checkbox') {
              input.checked = !input.checked;
            }
            input.dispatchEvent(new Event('change', { bubbles: true }));
          }
          syncQuestionOptionStates(card);
          // agy v1.6.4: 단일 질문·단일 선택은 클릭 즉시 제출한다(숫자키와 동일).
          // 복수 선택은 토글만, 직접 입력(Other)은 입력 후 제출, 다중 질문은
          // 기본 체크 때문에 오제출되지 않게 제출 버튼으로 묶어 보낸다.
          // 텍스트를 드래그로 선택한 경우(선택 영역 있음)는 제출하지 않는다.
          const section = optionItem.closest('.question-section');
          const isSingleQuestion = card.querySelectorAll('.question-section').length === 1;
          const selectionText = (typeof window !== 'undefined' && window.getSelection)
            ? String(window.getSelection() || '') : '';
          if (isSingleQuestion && input.type === 'radio' && input.value !== '__OTHER__'
              && section?.getAttribute('data-multi') !== 'true'
              && !selectionText && !card.dataset.autoSubmitted) {
            card.dataset.autoSubmitted = '1';
            card.querySelector('.question-btn-submit')?.click();
          }
        }
      }
    }

    // 4. Question interactive Submit button
    const submitBtn = e.target.closest('.question-btn-submit');
    if (submitBtn) {
      e.stopPropagation();
      const card = submitBtn.closest('.question-card');
      if (!card) return;

      const sections = Array.from(card.querySelectorAll('.question-section'));
      if (sections.length === 0) return;

      const responses = [];
      const summaryTexts = [];

      for (let sIdx = 0; sIdx < sections.length; sIdx++) {
        const sec = sections[sIdx];
        const qText = sec.getAttribute('data-question-text') || '';
        const checkedInputs = Array.from(sec.querySelectorAll('input:checked'));

        if (checkedInputs.length === 0) {
          alert(`질문 ${sIdx + 1}의 선택지를 선택하거나 답변을 직접 입력해주세요.`);
          sec.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }

        const selectedOptionIds = [];
        const selectedTexts = [];
        let writeInResponse = '';

        for (const inp of checkedInputs) {
          if (inp.value === '__OTHER__') {
            const otherInput = sec.querySelector('.question-other-input');
            const customText = otherInput?.value.trim();
            if (!customText) {
              alert(`질문 ${sIdx + 1}의 직접 입력란에 내용을 작성해주세요.`);
              otherInput?.focus();
              return;
            }
            selectedTexts.push(customText);
            writeInResponse = customText;
          } else {
            selectedTexts.push(inp.value);
            const optId = inp.getAttribute('data-opt-id') || inp.value;
            selectedOptionIds.push(optId);
          }
        }

        responses.push({
          question: qText,
          selectedOptionIds,
          writeInResponse,
          skipped: false
        });

        summaryTexts.push(sections.length > 1 ? `Q${sIdx + 1}: ${selectedTexts.join(', ')}` : selectedTexts.join(', '));
      }

      const cardCid = card.getAttribute('data-cid') || '';
      if (cardCid && currentSession?.cid && cardCid !== currentSession.cid) {
        showToast('세션이 전환되어 이전 대화의 질문 응답이 차단되었습니다.');
        return;
      }

      const turnIndex = Number(card.getAttribute('data-turn-index')) || null;
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<span>전송 중...</span>';

      const isDaemon = currentSession && (currentSession.cid || (currentSession.name && (currentSession.name.startsWith('rc_') || currentSession.name.startsWith('agy_'))));
      const targetCid = cardCid || currentSession?.cid || (currentSession?.name ? currentSession.name.replace(/^(rc_|agy_)/, '') : '');

      if (isDaemon && targetCid) {
        try {
          const res = await fetch('/api/respond-question', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cid: targetCid,
              session: currentSession.name,
              stepIndex: turnIndex,
              responses: responses,
              cancelled: false
            })
          });
          const json = await res.json();
          if (!res.ok || json.error) throw new Error(json.error || `HTTP ${res.status}`);
          showToast('답변이 성공적으로 전송되었습니다.');
          markQuestionCardAnswered(card, summaryTexts.join('\n'));
        } catch (err) {
          console.error('Failed to submit question via RPC:', err);
          alert(`전송 중 오류 발생: ${err.message}`);
          submitBtn.disabled = false;
          submitBtn.innerHTML = '<span>답변 제출 (Submit)</span><span class="btn-enter-icon">↵</span>';
        }
      } else {
        try {
          const fallbackText = summaryTexts.map((st, i) => `A${i + 1}: ${st}`).join('\n');
          await executeDirectSend(fallbackText);
          showToast('답변이 전송되었습니다.');
          markQuestionCardAnswered(card, summaryTexts.join('\n'));
        } catch (err) {
          console.error('Failed to send question answer:', err);
          alert(`전송 중 오류 발생: ${err.message}`);
          submitBtn.disabled = false;
          submitBtn.innerHTML = '<span>답변 제출 (Submit)</span><span class="btn-enter-icon">↵</span>';
        }
      }
      return;
    }

    // 5. Question interactive Skip button
    const skipBtn = e.target.closest('.question-btn-skip');
    if (skipBtn) {
      e.stopPropagation();
      const card = skipBtn.closest('.question-card');
      if (!card) return;

      const sections = Array.from(card.querySelectorAll('.question-section'));
      const responses = sections.map((sec) => ({
        question: sec.getAttribute('data-question-text') || '',
        selectedOptionIds: [],
        writeInResponse: '',
        skipped: true
      }));

      const cardCid = card.getAttribute('data-cid') || '';
      if (cardCid && currentSession?.cid && cardCid !== currentSession.cid) {
        showToast('세션이 전환되어 이전 대화의 질문 건너뛰기가 차단되었습니다.');
        return;
      }

      skipBtn.disabled = true;
      skipBtn.innerText = '건너뛰는 중...';

      const isDaemon = currentSession && (currentSession.cid || (currentSession.name && (currentSession.name.startsWith('rc_') || currentSession.name.startsWith('agy_'))));
      const targetCid = cardCid || currentSession?.cid || (currentSession?.name ? currentSession.name.replace(/^(rc_|agy_)/, '') : '');
      const turnIndex = Number(card.getAttribute('data-turn-index')) || null;

      if (isDaemon && targetCid) {
        try {
          const res = await fetch('/api/respond-question', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cid: targetCid,
              session: currentSession.name,
              stepIndex: turnIndex,
              responses: responses,
              cancelled: false
            })
          });
          const json = await res.json();
          if (!res.ok || json.error) throw new Error(json.error || `HTTP ${res.status}`);
          showToast('질문을 건너뛰었습니다.');
          markQuestionCardAnswered(card, '건너뜀 (Skip)');
        } catch (err) {
          console.error('Failed to skip question via RPC:', err);
          alert(`Skip 처리 중 오류 발생: ${err.message}`);
          skipBtn.disabled = false;
          skipBtn.innerText = '건너뛰기 (Skip)';
        }
      } else {
        try {
          await executeDirectSend('A1: Skip');
          showToast('질문을 건너뛰었습니다.');
          markQuestionCardAnswered(card, 'Skip');
        } catch (err) {
          console.error('Failed to skip question:', err);
          skipBtn.disabled = false;
          skipBtn.innerText = '건너뛰기 (Skip)';
        }
      }
      return;
    }
  });

  // Handle radio / checkbox changes for question interactive cards
  chatHistory.addEventListener('change', (e) => {
    const input = e.target;
    if (!input.matches('.question-option-item input')) return;
    const card = input.closest('.question-card');
    if (card) {
      syncQuestionOptionStates(card);
    }
  });

  // --- Code Review / Diff Modal ---
  const reviewModal = document.getElementById('review-modal');
  const reviewBackdrop = document.getElementById('review-modal-backdrop');
  const reviewSubtitle = document.getElementById('review-modal-subtitle');
  const reviewBody = document.getElementById('review-modal-body');
  const reviewWebLink = document.getElementById('btn-review-web-link');
  const btnCloseReview = document.getElementById('btn-close-review');

  function extractCleanCodeFromDiff(diffText) {
    if (!diffText) return '';
    return diffText
      .split('\n')
      .filter(line => {
        if (
          line.startsWith('diff --git ') ||
          line.startsWith('index ') ||
          line.startsWith('--- ') ||
          line.startsWith('+++ ') ||
          line.startsWith('@@ ') ||
          line.startsWith('new file mode ') ||
          line.startsWith('deleted file mode ') ||
          line.startsWith('\\ No newline at end of file')
        ) {
          return false;
        }
        // 삭제(-) 라인은 제외하여 적용 후 순수 코드만 추출
        if (line.startsWith('-')) return false;
        return true;
      })
      .map(line => (line.startsWith('+') || line.startsWith(' ')) ? line.slice(1) : line)
      .join('\n')
      .trim();
  }

  function openReviewModal() {
    if (!reviewModal || !currentSession) return;
    reviewModal.classList.add('open');
    if (reviewBackdrop) reviewBackdrop.classList.add('open');

    const cid = currentSession.cid || '';
    const sessionName = currentSession.name || (cid ? `rc_${cid.slice(0, 8)}` : '');

    // Configure Web remote link
    if (reviewWebLink) {
      if (cid) {
        reviewWebLink.style.display = 'inline-flex';
        fetch(`/api/remote-url?cid=${encodeURIComponent(cid)}`)
          .then(r => r.json())
          .then(d => { if (d && d.url) reviewWebLink.href = d.url; })
          .catch(() => {});
      } else {
        reviewWebLink.style.display = 'none';
      }
    }

    if (reviewSubtitle) reviewSubtitle.innerText = `${sessionName} 변경 내역 조회 중...`;
    if (reviewBody) reviewBody.innerHTML = '<div class="loading-spinner">변경 사항을 불러오는 중...</div>';

    fetch(`/api/diff?cid=${encodeURIComponent(cid)}&session=${encodeURIComponent(sessionName)}`)
      .then(r => r.json())
      .then(data => {
        if (!data || !data.ok || !data.diff) {
          if (reviewSubtitle) reviewSubtitle.innerText = '변경된 파일이 없습니다';
          if (reviewBody) {
            reviewBody.innerHTML = `
              <div class="empty-state" style="padding: 24px 0;">
                <div style="font-size: 32px; margin-bottom: 8px;">✅</div>
                <div style="font-weight: 600; color: #f0f6fc; margin-bottom: 4px;">작업 트리에 변경 사항이 없습니다</div>
                <div style="color: #8b949e; font-size: 12px;">모든 변경 사항이 커밋되었거나 깨끗한 상태입니다.</div>
              </div>
            `;
          }
          return;
        }

        if (reviewSubtitle) {
          reviewSubtitle.innerText = data.summary || `${data.filesChanged}개 파일 변경`;
        }

        let statHtml = '';
        if (data.stat) {
          statHtml = `<div class="diff-stat-badge">📊 ${escapeHtml(data.stat.trim())}</div>`;
        }

        // Colorize diff lines with incremental rendering (prevents UI freeze on large repos)
        const DIFF_INITIAL_LIMIT = 200;
        const lines = data.diff.split('\n');
        let renderedCount = Math.min(lines.length, DIFF_INITIAL_LIMIT);

        function formatDiffLinesHtml(slice) {
          let html = '';
          slice.forEach(line => {
            if (line.startsWith('+') && !line.startsWith('+++')) {
              html += `<span class="diff-line-add">${escapeHtml(line)}</span>`;
            } else if (line.startsWith('-') && !line.startsWith('---')) {
              html += `<span class="diff-line-del">${escapeHtml(line)}</span>`;
            } else if (line.startsWith('diff --git') || line.startsWith('@@')) {
              html += `<span class="diff-line-header">${escapeHtml(line)}</span>`;
            } else {
              html += `${escapeHtml(line)}\n`;
            }
          });
          return html;
        }

        const initialHtml = formatDiffLinesHtml(lines.slice(0, renderedCount));
        const remaining = lines.length - renderedCount;
        const showMoreHtml = remaining > 0
          ? `<button type="button" id="btn-diff-show-more" class="diff-show-more-btn">더 보기 (${remaining.toLocaleString()}줄 남음)</button>`
          : '';

        if (reviewBody) {
          reviewBody.innerHTML = `
            <div class="diff-stat-row">
              ${statHtml}
              <button type="button" id="btn-diff-clean-copy" class="diff-clean-copy-btn">📋 코드 복사 (마커 제외)</button>
            </div>
            <div id="diff-content-block" class="diff-content-block">${initialHtml}</div>
            ${showMoreHtml}
          `;
          const btnShowMore = document.getElementById('btn-diff-show-more');
          const diffContentBlock = document.getElementById('diff-content-block');
          if (btnShowMore && diffContentBlock) {
            btnShowMore.addEventListener('click', () => {
              const nextLimit = Math.min(lines.length, renderedCount + 400);
              diffContentBlock.insertAdjacentHTML('beforeend', formatDiffLinesHtml(lines.slice(renderedCount, nextLimit)));
              renderedCount = nextLimit;
              const left = lines.length - renderedCount;
              if (left > 0) {
                btnShowMore.innerText = `더 보기 (${left.toLocaleString()}줄 남음)`;
              } else {
                btnShowMore.remove();
              }
            });
          }
          const btnCleanCopy = document.getElementById('btn-diff-clean-copy');
          if (btnCleanCopy) {
            btnCleanCopy.addEventListener('click', async () => {
              const cleanCode = extractCleanCodeFromDiff(data.diff);
              const ok = await copyToClipboard(cleanCode);
              if (ok) {
                btnCleanCopy.innerText = '✅ 복사됨';
                showToast('diff 마커가 제거된 순수 코드가 복사되었습니다');
                setTimeout(() => { btnCleanCopy.innerText = '📋 코드 복사 (마커 제외)'; }, 1800);
              }
            });
          }
        }
      })
      .catch(err => {
        if (reviewSubtitle) reviewSubtitle.innerText = 'Diff 조회 실패';
        if (reviewBody) reviewBody.innerHTML = `<div class="empty-state"><p>조회 실패: ${escapeHtml(err.message)}</p></div>`;
      });
  }

  function closeReviewModal() {
    if (reviewModal) reviewModal.classList.remove('open');
    if (reviewBackdrop) reviewBackdrop.classList.remove('open');
  }

  if (btnCloseReview) btnCloseReview.addEventListener('click', closeReviewModal);
  if (reviewBackdrop) reviewBackdrop.addEventListener('click', closeReviewModal);

  // --- Local File Viewer & Downloader Modal ---
  const fileViewerModal = document.getElementById('file-viewer-modal');
  const fileViewerBackdrop = document.getElementById('file-viewer-backdrop');
  const fileViewerTitle = document.getElementById('file-viewer-title');
  const fileViewerSubtitle = document.getElementById('file-viewer-subtitle');
  const fileViewerBody = document.getElementById('file-viewer-body');
  const btnFileDownload = document.getElementById('btn-file-download');
  const btnCloseFileViewer = document.getElementById('btn-close-file-viewer');

  function openFileViewer(rawFilePath) {
    if (!fileViewerModal || !rawFilePath) return;

    let cleanPath = rawFilePath.trim();
    if (cleanPath.startsWith('file://')) {
      cleanPath = cleanPath.slice(7);
    }
    // agy v1.5.31: file:///C:/... 와 file://C:/... 를 C:/... 로 정규화.
    // %XX는 여기서 풀지 않는다. 리터럴 %XX 파일명과 인코딩된 경로 구분은 서버가 실존 여부로 판정한다.
    cleanPath = cleanPath.replace(/^\/([A-Za-z]:\/)/, '$1');

    const fileName = cleanPath.split('/').pop() || '문서';

    fileViewerModal.classList.add('open');
    if (fileViewerBackdrop) fileViewerBackdrop.classList.add('open');

    if (fileViewerTitle) fileViewerTitle.innerText = fileName;
    if (fileViewerSubtitle) fileViewerSubtitle.innerText = cleanPath;
    if (btnFileDownload) {
      btnFileDownload.href = `/api/file?path=${encodeURIComponent(cleanPath)}&download=1`;
      btnFileDownload.setAttribute('download', fileName);
      btnFileDownload.setAttribute('target', '_blank');
      btnFileDownload.setAttribute('rel', 'noopener noreferrer');
    }

    if (fileViewerBody) {
      fileViewerBody.innerHTML = '<div class="loading-spinner">문서를 불러오는 중...</div>';
    }

    fetch(`/api/file?path=${encodeURIComponent(cleanPath)}`)
      .then(r => {
        if (!r.ok) {
          return r.json().then(errData => {
            throw new Error(errData.error || `HTTP error ${r.status}`);
          });
        }
        return r.json();
      })
      .then(data => {
        if (!data || !data.ok) {
          throw new Error(data?.error || '문서 조회에 실패했습니다.');
        }

        if (fileViewerTitle) fileViewerTitle.innerText = data.name || fileName;
        if (fileViewerSubtitle) {
          const sizeKb = (data.size / 1024).toFixed(1);
          fileViewerSubtitle.innerText = `${data.path || cleanPath} (${sizeKb} KB)`;
        }

        if (data.isImage && data.imageUrl) {
          fileViewerBody.innerHTML = `
            <div class="file-image-preview">
              <img src="${escapeHtml(data.imageUrl)}" alt="${escapeHtml(data.name || 'image')}" />
            </div>
          `;
          return;
        }

        if (data.isBinary) {
          fileViewerBody.innerHTML = `
            <div class="empty-state" style="padding: 32px 0;">
              <div style="font-size: 36px; margin-bottom: 8px;">📦</div>
              <div style="font-weight: 600; color: #f0f6fc; margin-bottom: 6px;">바이너리 파일입니다</div>
              <div style="color: #8b949e; font-size: 13px; margin-bottom: 16px;">
                ${escapeHtml(data.message || '상단의 다운로드 버튼을 눌러 스마트폰에 직접 저장하세요.')}
              </div>
              <a href="/api/file?path=${encodeURIComponent(cleanPath)}&download=1" download="${escapeHtml(data.name || fileName)}" class="file-action-btn file-download-btn" style="display: inline-flex; margin: 0 auto;">
                ⬇️ 다운로드 (${(data.size / 1024).toFixed(1)} KB)
              </a>
            </div>
          `;
          return;
        }

        if (data.isTooLarge) {
          fileViewerBody.innerHTML = `
            <div class="empty-state" style="padding: 32px 0;">
              <div style="font-size: 36px; margin-bottom: 8px;">⚠️</div>
              <div style="font-weight: 600; color: #f0f6fc; margin-bottom: 6px;">파일 크기가 큽니다</div>
              <div style="color: #8b949e; font-size: 13px; margin-bottom: 16px;">
                ${escapeHtml(data.message || '다운로드 버튼을 통해 전체 파일을 다운로드하세요.')}
              </div>
              <a href="/api/file?path=${encodeURIComponent(cleanPath)}&download=1" download="${escapeHtml(data.name || fileName)}" class="file-action-btn file-download-btn" style="display: inline-flex; margin: 0 auto;">
                ⬇️ 다운로드 (${(data.size / (1024 * 1024)).toFixed(1)} MB)
              </a>
            </div>
          `;
          return;
        }

        // 마크다운 vs 일반 코드/텍스트 렌더링
        const ext = (data.ext || '').toLowerCase();
        if (ext === '.md' || ext === '.markdown') {
          let rendered = '';
          if (typeof marked !== 'undefined' && marked.parse) {
            rendered = marked.parse(data.content || '');
            if (typeof sanitizeHtml === 'function') {
              rendered = sanitizeHtml(rendered);
            }
          } else {
            rendered = `<pre><code>${escapeHtml(data.content || '')}</code></pre>`;
          }
          fileViewerBody.innerHTML = `<div class="file-markdown-view">${rendered}</div>`;
        } else {
          fileViewerBody.innerHTML = `<pre class="file-code-block"><code>${escapeHtml(data.content || '')}</code></pre>`;
        }
      })
      .catch(err => {
        if (fileViewerBody) {
          fileViewerBody.innerHTML = `
            <div class="empty-state" style="padding: 24px 0;">
              <div style="font-size: 32px; margin-bottom: 8px;">❌</div>
              <div style="font-weight: 600; color: #f85149; margin-bottom: 4px;">파일 열람 실패</div>
              <div style="color: #8b949e; font-size: 12px;">${escapeHtml(err.message)}</div>
            </div>
          `;
        }
      });
  }

  async function triggerFileDownload(url, filename) {
    if (!url || url === '#' || url === 'about:blank') return;
    const cleanFilename = (filename || 'download').trim();
    showToast(`'${cleanFilename}' 다운로드를 시작합니다...`);

    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const tempLink = document.createElement('a');
      tempLink.href = blobUrl;
      tempLink.download = cleanFilename;
      tempLink.style.display = 'none';
      document.body.appendChild(tempLink);
      tempLink.click();
      setTimeout(() => {
        document.body.removeChild(tempLink);
        URL.revokeObjectURL(blobUrl);
      }, 1500);
      showToast(`'${cleanFilename}' 다운로드가 완료되었습니다.`);
    } catch (err) {
      console.warn('Blob download fallback to direct window.open:', err);
      window.open(url, '_blank');
    }
  }

  function closeFileViewer() {
    if (fileViewerModal) fileViewerModal.classList.remove('open');
    if (fileViewerBackdrop) fileViewerBackdrop.classList.remove('open');
  }

  if (btnCloseFileViewer) btnCloseFileViewer.addEventListener('click', closeFileViewer);
  if (fileViewerBackdrop) fileViewerBackdrop.addEventListener('click', closeFileViewer);

  if (btnFileDownload) {
    btnFileDownload.addEventListener('click', (e) => {
      e.preventDefault();
      const href = btnFileDownload.getAttribute('href');
      const filename = btnFileDownload.getAttribute('download') || fileViewerTitle?.innerText || 'download';
      triggerFileDownload(href, filename);
    });
  }

  if (fileViewerModal) {
    fileViewerModal.addEventListener('click', (e) => {
      const dlBtn = e.target.closest('.file-download-btn');
      if (dlBtn && dlBtn !== btnFileDownload) {
        e.preventDefault();
        const href = dlBtn.getAttribute('href');
        const filename = dlBtn.getAttribute('download') || fileViewerTitle?.innerText || 'download';
        triggerFileDownload(href, filename);
      }
    });
  }

  // --- Pull-to-Refresh & Down-scroll at End Refresh ---
  const pullRefreshIndicator = document.getElementById('pull-refresh-indicator');
  let touchStartY = 0;
  let touchStartX = 0;
  let isTouching = false;
  let isRefreshing = false;

  async function triggerPullRefresh() {
    if (isRefreshing) return;
    isRefreshing = true;

    if (pullRefreshIndicator) {
      pullRefreshIndicator.classList.add('visible');
      const textEl = pullRefreshIndicator.querySelector('.pull-refresh-text');
      if (textEl) textEl.innerText = '대화 새로고침 중...';
    }

    try {
      if (currentSession) {
        await selectSession(currentSession);
      }
      await fetchSessions();
    } catch (err) {
      console.warn('Refresh failed:', err);
    } finally {
      setTimeout(() => {
        if (pullRefreshIndicator) {
          pullRefreshIndicator.classList.remove('visible');
          const textEl = pullRefreshIndicator.querySelector('.pull-refresh-text');
          if (textEl) textEl.innerText = '당겨서 새로고침';
        }
        isRefreshing = false;
      }, 500);
    }
  }

  chatContainer.addEventListener('touchstart', (e) => {
    if (window.SessionManagerDashboard?.isOpen()) {
      isTouching = false;
      return;
    }
    if (e.touches.length === 1) {
      touchStartY = e.touches[0].clientY;
      touchStartX = e.touches[0].clientX;
      isTouching = true;
    }
  }, { passive: true });

  chatContainer.addEventListener('touchmove', (e) => {
    if (!isTouching || isRefreshing || e.touches.length !== 1) return;
    const currentY = e.touches[0].clientY;
    const currentX = e.touches[0].clientX;
    const deltaY = currentY - touchStartY;
    const deltaX = currentX - touchStartX;

    // 수평 스와이프 제스처(손날 캡처, 뒤로가기 제스처 등) 중에는 pull-to-refresh 무시
    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      if (pullRefreshIndicator) pullRefreshIndicator.classList.remove('visible');
      return;
    }

    const isAtTop = chatContainer.scrollTop <= 5;

    // Trigger feedback only when user drags downwards from top edge (pull-to-refresh)
    if (deltaY > 0 && isAtTop) {
      const pullDist = Math.min(deltaY * 0.45, 90);
      if (pullDist > 15 && pullRefreshIndicator) {
        pullRefreshIndicator.classList.add('visible');
        const textEl = pullRefreshIndicator.querySelector('.pull-refresh-text');
        if (textEl) {
          textEl.innerText = pullDist > 55 ? '놓으면 새로고침' : '당겨서 새로고침';
        }
      }
    }
  }, { passive: true });

  chatContainer.addEventListener('touchend', (e) => {
    if (!isTouching || isRefreshing) {
      isTouching = false;
      return;
    }
    isTouching = false;
    const currentY = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientY : touchStartY;
    const currentX = (e.changedTouches && e.changedTouches[0]) ? e.changedTouches[0].clientX : touchStartX;
    const deltaY = currentY - touchStartY;
    const deltaX = currentX - touchStartX;

    // 수평 제스처였던 경우 새로고침 무시
    if (Math.abs(deltaX) > Math.abs(deltaY)) {
      if (pullRefreshIndicator) pullRefreshIndicator.classList.remove('visible');
      return;
    }

    const isAtTop = chatContainer.scrollTop <= 10;

    // Only refresh when pulled down from top edge (prevent bottom scroll jitter)
    if (deltaY > 60 && isAtTop) {
      triggerPullRefresh();
    } else if (pullRefreshIndicator) {
      pullRefreshIndicator.classList.remove('visible');
    }
  }, { passive: true });

  // ============================================================================
  // Model Picker & Voice Recognition (Antigravity 2.0 Feature Set)
  // ============================================================================

  const MODEL_STORAGE_KEY = 'agy_selected_model_id';
  const EFFORT_STORAGE_KEY = 'agy_selected_effort';
  const MODEL_POLICY_STORAGE_KEY = 'agy_model_policy_version';
  const MODEL_POLICY_VERSION = '2026-12-13-hydrogen-mid';
  const DEFAULT_MODEL_ID = 'gemini-4-hydrogen-medium';
  const DEFAULT_EFFORT = 'mid';

  // N100 시스템 기본 모델 정책(Gemini 4 Hydrogen Mid) 일괄 동기화 (1회 마이그레이션 후 사용자 변경은 유지)
  if (localStorage.getItem(MODEL_POLICY_STORAGE_KEY) !== MODEL_POLICY_VERSION) {
    localStorage.setItem(MODEL_STORAGE_KEY, DEFAULT_MODEL_ID);
    localStorage.setItem(EFFORT_STORAGE_KEY, DEFAULT_EFFORT);
    localStorage.setItem(MODEL_POLICY_STORAGE_KEY, MODEL_POLICY_VERSION);
  }

  let selectedEffort = localStorage.getItem(EFFORT_STORAGE_KEY) || DEFAULT_EFFORT; // 'low' | 'mid' | 'high' | 'xhigh' | 'max'

  let availableModels = [
    {
      id: 'gemini-4-hydrogen-medium',
      displayName: 'Gemini 4 Hydrogen (Medium)',
      subLabel: 'Medium',
      chipLabel: 'Gemini 4 Hydrogen (Mid)',
      model: 'MODEL_PLACEHOLDER_M526',
      isDefault: true,
      disabled: false
    },
    {
      id: 'gemini-4-neon-high',
      displayName: 'Gemini 4 Neon (High)',
      subLabel: 'New ⓘ',
      chipLabel: 'Gemini 4 Neon (High)',
      model: 'MODEL_PLACEHOLDER_M532',
      isDefault: false,
      disabled: false
    },
    {
      id: 'gemini-4-carbon-high',
      displayName: 'Gemini 4 Carbon (High)',
      subLabel: 'High',
      chipLabel: 'Gemini 4 Carbon (High)',
      model: 'MODEL_PLACEHOLDER_M427',
      disabled: false
    },
    {
      id: 'claude-opus-5-5-high',
      displayName: 'Claude Opus 5.5 (High)',
      subLabel: 'High',
      chipLabel: 'Claude Opus 5.5 (High)',
      model: 'MODEL_PLACEHOLDER_M402',
      disabled: false
    },
    {
      id: 'claude-sonnet-5-5-high',
      displayName: 'Claude Sonnet 5.5 (High)',
      subLabel: 'High',
      chipLabel: 'Claude Sonnet 5.5 (High)',
      model: 'MODEL_PLACEHOLDER_M405',
      disabled: false
    }
  ];

  let selectedModelId = localStorage.getItem(MODEL_STORAGE_KEY) || DEFAULT_MODEL_ID;
  let userOverrodeModelForCid = null;

  function inferEffortFromModelId(id) {
    const s = String(id || '').toLowerCase();
    if (s.endsWith('-low')) return 'low';
    if (s.endsWith('-medium') || s.endsWith('-mid')) return 'mid';
    if (s.endsWith('-xhigh')) return 'xhigh';
    if (s.endsWith('-max')) return 'max';
    if (s.endsWith('-high')) return 'high';
    return DEFAULT_EFFORT;
  }

  function syncSessionModel(activeModelEnum, targetCid) {
    if (!activeModelEnum || !targetCid) return;
    if (userOverrodeModelForCid === targetCid) return;
    const matched = availableModels.find(m => !m.disabled && m.model === activeModelEnum);
    if (!matched) return;
    const nextEffort = inferEffortFromModelId(matched.id);
    if (selectedModelId === matched.id && selectedEffort === nextEffort) return;
    selectedModelId = matched.id;
    selectedEffort = nextEffort;
    updateEffortControlUI();
    updateModelChipDisplay();
    renderModelList();
  }

  function getModelBaseId(id) {
    return String(id || '').replace(/-(low|medium|high|xhigh|max|thinking|disabled)$/i, '');
  }

  function findModelVariantForEffort(baseId, effort) {
    const suffixMap = {
      low: ['low'],
      mid: ['medium', 'mid'],
      high: ['high'],
      xhigh: ['xhigh', 'high'],
      max: ['max', 'xhigh', 'high']
    };
    const candidates = suffixMap[effort] || ['high'];
    for (const suf of candidates) {
      const found = availableModels.find(m => !m.disabled && m.id === `${baseId}-${suf}`);
      if (found) return found;
    }
    return availableModels.find(m => !m.disabled && getModelBaseId(m.id) === baseId) || null;
  }

  function getSelectedModel() {
    return availableModels.find(m => m.id === selectedModelId)
      || availableModels.find(m => m.isDefault && !m.disabled)
      || availableModels[0];
  }

  function getEffortLabel(effort) {
    if (effort === 'low') return 'Low';
    if (effort === 'mid') return 'Mid';
    if (effort === 'xhigh') return 'XHigh';
    if (effort === 'max') return 'Max';
    return 'High';
  }

  function updateEffortControlUI() {
    if (!modelEffortGroup) return;
    const buttons = modelEffortGroup.querySelectorAll('.effort-btn');
    buttons.forEach(btn => {
      if (btn.dataset.effort === selectedEffort) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  function setEffort(effort) {
    selectedEffort = effort;
    localStorage.setItem(EFFORT_STORAGE_KEY, selectedEffort);
    if (currentSession && currentSession.cid) {
      userOverrodeModelForCid = currentSession.cid;
    }
    updateEffortControlUI();

    const current = getSelectedModel();
    if (current) {
      const baseId = getModelBaseId(current.id);
      const variant = findModelVariantForEffort(baseId, effort);
      if (variant) {
        selectedModelId = variant.id;
        localStorage.setItem(MODEL_STORAGE_KEY, selectedModelId);
      }
    }

    updateModelChipDisplay();
    renderModelList();
  }

  function updateModelChipDisplay() {
    const current = getSelectedModel();
    if (!modelPickerName || !current) return;

    const effortLabel = getEffortLabel(selectedEffort);
    const cleanName = current.displayName.replace(/ \((Low|Medium|High|XHigh|Max|Thinking)\)/gi, '').trim();
    const displayText = `${cleanName} (${effortLabel})`;
    modelPickerName.innerText = displayText;
    if (drawerModelName) {
      drawerModelName.innerText = displayText;
    }
  }

  let modelPickerRefreshTimer = null;
  function openModelPicker() {
    updateEffortControlUI();
    renderModelList();
    fetchServerModels();
    // agy v1.6.0: 선택창이 열려 있는 동안 모델/쿼터 정보를 주기적으로 새로고침한다.
    if (modelPickerRefreshTimer) clearInterval(modelPickerRefreshTimer);
    modelPickerRefreshTimer = setInterval(fetchServerModels, 30000);
    if (modelPickerSheet) {
      modelPickerSheet.classList.add('visible');
      modelPickerSheet.classList.add('open');
    }
    if (modelPickerBackdrop) {
      modelPickerBackdrop.classList.add('visible');
      modelPickerBackdrop.classList.add('open');
    }
  }

  function closeModelPicker() {
    if (modelPickerRefreshTimer) { clearInterval(modelPickerRefreshTimer); modelPickerRefreshTimer = null; }
    if (modelPickerSheet) {
      modelPickerSheet.classList.remove('visible');
      modelPickerSheet.classList.remove('open');
    }
    if (modelPickerBackdrop) {
      modelPickerBackdrop.classList.remove('visible');
      modelPickerBackdrop.classList.remove('open');
    }
  }

  function renderModelList() {
    if (!modelSheetList) return;
    // agy v1.6.3: 쿼터/모델 정보가 뒤늦게 로딩·새로고침돼 목록을 다시
    // 그려도 보고 있던 위치와 선택(selectedModelId 기준)이 밀리지 않게 한다.
    const modelListScrollTop = modelSheetList.scrollTop;
    modelSheetList.innerHTML = '';

    const currentActiveBase = getModelBaseId(selectedModelId);
    const seenBases = new Set();

    availableModels.forEach(m => {
      const baseId = getModelBaseId(m.id);
      if (seenBases.has(baseId)) return;
      seenBases.add(baseId);

      const isCurrentActive = baseId === currentActiveBase;
      const effectiveModel = findModelVariantForEffort(baseId, selectedEffort) || m;

      const itemEl = document.createElement('div');
      itemEl.className = `model-item ${isCurrentActive ? 'active' : ''} ${effectiveModel.disabled ? 'disabled' : ''}`;

      let badgeHtml = '';
      if (effectiveModel.tagTitle) {
        badgeHtml = `<span class="model-item-badge">${escapeHtml(effectiveModel.subLabel || effectiveModel.tagTitle)}</span>`;
      } else {
        badgeHtml = `<span class="model-item-sub">${getEffortLabel(selectedEffort)}</span>`;
      }

      const cleanTitle = effectiveModel.displayName.replace(/ \((Low|Medium|High|XHigh|Max|Thinking)\)/gi, '').trim();
      itemEl.innerHTML = `
        <div class="model-item-main">
          <span class="model-item-name">${escapeHtml(cleanTitle)}</span>
          ${badgeHtml}
        </div>
        <div class="model-item-actions">
          <svg class="model-check-svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
          <svg class="model-chevron-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
        </div>
      `;

      if (!effectiveModel.disabled) {
        itemEl.addEventListener('click', () => {
          selectedModelId = effectiveModel.id;
          localStorage.setItem(MODEL_STORAGE_KEY, selectedModelId);
          if (currentSession && currentSession.cid) {
            userOverrodeModelForCid = currentSession.cid;
          }
          if (currentSession && currentSession.activeModel && currentSession.cid) {
            syncSessionModel(currentSession.activeModel, currentSession.cid);
          }
          updateEffortControlUI();
          updateModelChipDisplay();
          renderModelList();
          closeModelPicker();
        });
      }

      modelSheetList.appendChild(itemEl);
    });
    modelSheetList.scrollTop = modelListScrollTop;
  }

  let fetchServerModelsSeq = 0;
  async function fetchServerModels() {
    const seq = ++fetchServerModelsSeq;
    try {
      const res = await fetch('/api/models');
      if (seq !== fetchServerModelsSeq) return;
      if (res.ok) {
        const data = await res.json();
        if (seq !== fetchServerModelsSeq) return;
        if (data && Array.isArray(data.models) && data.models.length > 0) {
          availableModels = data.models.map(m => ({
            ...m,
            chipLabel: m.chipLabel || `${m.displayName} ${m.subLabel || ''}`.trim()
          }));
          if (!availableModels.some(m => m.id === selectedModelId)) {
            const def = availableModels.find(m => m.isDefault && !m.disabled) || availableModels[0];
            if (def) {
              selectedModelId = def.id;
              localStorage.setItem(MODEL_STORAGE_KEY, selectedModelId);
            }
          }
          if (currentSession && currentSession.activeModel && currentSession.cid) {
            syncSessionModel(currentSession.activeModel, currentSession.cid);
          }
          updateEffortControlUI();
          updateModelChipDisplay();
          renderModelList();
          populateBulkModelSelect();
        }
      }
    } catch (e) {
      // Keep presets
    }
  }

  function populateBulkModelSelect() {
    const sel = document.getElementById('bulk-model-select');
    if (!sel) return;
    const prevVal = sel.value;
    const enabledModels = availableModels.filter(m => !m.disabled);
    sel.innerHTML = enabledModels.map(m =>
      `<option value="${escapeHtml(m.id)}">${escapeHtml(m.displayName)}</option>`
    ).join('');
    const defModel = enabledModels.find(m => m.isDefault) || enabledModels.find(m => m.id === selectedModelId) || enabledModels[0];
    if (prevVal && enabledModels.some(m => m.id === prevVal)) {
      sel.value = prevVal;
    } else if (defModel) {
      sel.value = defModel.id;
    }
  }

  function initBulkModelApply() {
    const sel = document.getElementById('bulk-model-select');
    const btn = document.getElementById('btn-apply-all-models');
    if (!sel || !btn) return;
    populateBulkModelSelect();

    btn.addEventListener('click', async () => {
      const targetId = sel.value;
      const targetModel = availableModels.find(m => m.id === targetId && !m.disabled);
      if (!targetModel) {
        showToast('적용할 유효한 모델을 선택해 주세요.');
        return;
      }
      if (!confirm(`N100의 모든 세션 및 기본 모델을 "${targetModel.displayName}"(으)로 일괄 교체할까요?`)) {
        return;
      }

      const effort = inferEffortFromModelId(targetModel.id);
      btn.disabled = true;
      const origText = btn.textContent;
      btn.textContent = '적용 중...';
      try {
        // agy v1.6.0: 모델 적용 저장이 멈춰도 15초 뒤 풀려 다음 설정을 막지 않는다.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let res;
        try {
          res = await fetch('/api/models/apply-all', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              modelId: targetModel.id,
              model: targetModel.model,
              displayName: targetModel.displayName,
              effort
            })
          });
        } catch (fetchErr) {
          if (fetchErr && fetchErr.name === 'AbortError') {
            throw new Error('모델 적용 저장이 15초 안에 끝나지 않아 중단했습니다. 다시 시도해 주세요.');
          }
          throw fetchErr;
        } finally {
          clearTimeout(timer);
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);

        selectedModelId = targetModel.id;
        selectedEffort = effort;
        userOverrodeModelForCid = null;
        localStorage.setItem(MODEL_STORAGE_KEY, selectedModelId);
        localStorage.setItem(EFFORT_STORAGE_KEY, selectedEffort);

        updateEffortControlUI();
        updateModelChipDisplay();
        renderModelList();
        await fetchSessions();
        const cntText = data.sessionCount ? ` (${data.sessionCount}개 세션)` : '';
        showToast(`✅ 모든 세션${cntText}의 모델이 ${targetModel.displayName}(으)로 교체되었습니다.`);
      } catch (err) {
        alert(`일괄 변경 실패: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
      }
    });
  }

  let selectedAgentRole = localStorage.getItem('session_manager_agent_role') || 'full';

  function initAgentRoles() {
    const roleItems = document.querySelectorAll('.agent-role-item');
    roleItems.forEach(item => {
      if (item.dataset.role === selectedAgentRole) {
        item.classList.add('active');
      } else {
        item.classList.remove('active');
      }

      item.addEventListener('click', () => {
        roleItems.forEach(r => r.classList.remove('active'));
        item.classList.add('active');
        selectedAgentRole = item.dataset.role || 'full';
        localStorage.setItem('session_manager_agent_role', selectedAgentRole);
        const roleName = item.querySelector('.agent-role-name')?.textContent || selectedAgentRole;
        showToast(`${roleName} 모드가 설정되었습니다.`);
      });
    });

    const sheetTabs = document.querySelectorAll('.model-sheet-tabs .sheet-tab-btn');
    const tabModels = document.getElementById('tab-content-models');
    const tabAgentRoles = document.getElementById('tab-content-agent-roles');

    sheetTabs.forEach(btn => {
      btn.addEventListener('click', () => {
        sheetTabs.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const tab = btn.dataset.tab;
        if (tab === 'models') {
          if (tabModels) tabModels.style.display = 'flex';
          if (tabAgentRoles) tabAgentRoles.style.display = 'none';
        } else if (tab === 'agent-roles') {
          if (tabModels) tabModels.style.display = 'none';
          if (tabAgentRoles) tabAgentRoles.style.display = 'flex';
        }
      });
    });
  }

  function setQuickChipsVisibility(visible) {
    if (composerQuickChips) {
      composerQuickChips.classList.toggle('visible', !!visible);
    }
    if (btnToggleQuickChips) {
      btnToggleQuickChips.classList.toggle('active', !!visible);
      btnToggleQuickChips.setAttribute('aria-expanded', visible ? 'true' : 'false');
    }
  }

  function showWelcomeDashboard() {
    if (window.SessionManagerDashboard) {
      window.SessionManagerDashboard.closeDashboard();
    }
    if (isRecording) {
      stopVoiceRecording(false);
    }
    if (typeof resetPromptHistoryNavigation === 'function') {
      resetPromptHistoryNavigation();
    }
    currentSession = null;
    userOverrodeModelForCid = null;
    selectedModelId = localStorage.getItem(MODEL_STORAGE_KEY) || DEFAULT_MODEL_ID;
    selectedEffort = localStorage.getItem(EFFORT_STORAGE_KEY) || DEFAULT_EFFORT;
    updateEffortControlUI();
    updateModelChipDisplay();
    localStorage.removeItem('active_session');

    // Disconnect active SSE stream
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }

    // Reset pagination state
    earliestLoadedTurnIndex = null;
    hasEarlierMessages = false;
    isLoadingEarlier = false;

    // Reset Header
    headerTitle.innerText = '세션을 선택하세요';
    headerSubtitle.innerText = '';
    headerBadge.innerText = 'Offline';
    headerBadge.className = 'badge';

    const branchBadge = document.getElementById('current-session-branch');
    if (branchBadge) branchBadge.style.display = 'none';

    // Show Welcome Empty State, clear chat
    chatHistory.innerHTML = '';
    if (emptyState) emptyState.style.display = 'flex';
    setQuickChipsVisibility(true);
    cancelReply();
    closeMessageContextMenu();

    // Reset Composer
    composerInput.value = '';
    composerInput.style.height = 'auto';
    updateSendButtonState();

    // Close in-chat search if open
    hideChatSearchBar();

    // Close drawer
    closeDrawer();
  }

  function initQuickPrompts() {
    const quickCards = document.querySelectorAll('.quick-prompt-card');
    quickCards.forEach(card => {
      card.addEventListener('click', () => {
        const promptText = card.dataset.prompt;
        if (promptText && composerInput) {
          composerInput.value = promptText;
          composerInput.style.height = 'auto';
          composerInput.style.height = Math.min(composerInput.scrollHeight, 160) + 'px';
          updateSendButtonState();
          composerInput.focus();
          try {
            composerInput.setSelectionRange(promptText.length, promptText.length);
          } catch (e) {}
        }
      });
    });

    const quickChips = document.querySelectorAll('.quick-chip-btn');
    quickChips.forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        const promptText = chip.dataset.prompt;
        if (promptText && composerInput) {
          composerInput.value = promptText;
          composerInput.style.height = 'auto';
          composerInput.style.height = Math.min(composerInput.scrollHeight, 160) + 'px';
          updateSendButtonState();
          composerInput.focus();
          try {
            composerInput.setSelectionRange(promptText.length, promptText.length);
          } catch (e) {}
          if (currentSession) {
            setQuickChipsVisibility(false);
          }
        }
      });
    });

    if (btnToggleQuickChips) {
      btnToggleQuickChips.addEventListener('click', (e) => {
        e.preventDefault();
        const isVisible = composerQuickChips && composerQuickChips.classList.contains('visible');
        setQuickChipsVisibility(!isVisible);
      });
    }

    if (btnHome) {
      btnHome.addEventListener('click', () => {
        showWelcomeDashboard();
      });
    }

    const btnOpenDashboard = document.getElementById('btn-open-dashboard');
    if (btnOpenDashboard) {
      btnOpenDashboard.addEventListener('click', () => {
        if (!window.SessionManagerDashboard) return;
        if (window.SessionManagerDashboard.isOpen()) {
          if (currentSession) {
            selectSession(currentSession);
          } else {
            showWelcomeDashboard();
          }
          return;
        }
        window.SessionManagerDashboard.openDashboard({
          onNavigateHome: () => showWelcomeDashboard(),
          onSelectSessionId: (cid) => {
            const flat = [
              ...(allSessions.remoteControl || []),
              ...(allSessions.agy || []),
              ...(allSessions.claude || []),
              ...(allSessions.codex || []),
              ...(allSessions.other || [])
            ];
            const target = flat.find((s) => s.cid === cid || s.id === cid) || {
              cid,
              name: `rc_${cid.slice(0, 8)}`,
              title: cid.slice(0, 8),
              type: 'remote'
            };
            selectSession(target);
          }
        });
      });
    }
  }

  function initModelPicker() {
    updateEffortControlUI();
    updateModelChipDisplay();
    initAgentRoles();
    initQuickPrompts();

    if (btnModelPicker) {
      // 터치 기기에서 컴포저 포커스 중 피커 탭 시 키보드 닫힘으로 인한 click 누락 방지
      btnModelPicker.addEventListener('pointerdown', (e) => {
        if (composerInput && document.activeElement === composerInput) {
          e.preventDefault();
        }
      });
      btnModelPicker.addEventListener('click', () => {
        if (composerInput && document.activeElement === composerInput) {
          composerInput.blur();
        }
        openModelPicker();
      });
    }
    if (btnCloseModelPicker) {
      btnCloseModelPicker.addEventListener('click', closeModelPicker);
    }
    if (modelPickerBackdrop) {
      modelPickerBackdrop.addEventListener('click', closeModelPicker);
    }
    const handle = modelPickerSheet ? modelPickerSheet.querySelector('.sheet-drag-handle') : null;
    if (handle) {
      handle.addEventListener('click', closeModelPicker);
    }

    if (modelEffortGroup) {
      modelEffortGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.effort-btn');
        if (btn && btn.dataset.effort) {
          setEffort(btn.dataset.effort);
        }
      });
    }

    if (btnViewUsage) {
      btnViewUsage.addEventListener('click', () => {
        openUsageModal();
      });
    }

    initUsageModal();
    initBulkModelApply();
    fetchServerModels();
  }

  // ============================================================================
  // Plan Usage & Quotas Bottom Sheet Modal Logic
  // ============================================================================

  function resetModalScroll(container) {
    if (!container) return;
    const scrollTarget = container.querySelector('.sheet-body, .modal-body, .changelog-body, .usage-modal-body, .automations-modal-body') || container;
    if (scrollTarget) scrollTarget.scrollTop = 0;
  }

  function openUsageModal() {
    closeModelPicker();
    if (usageModalSheet) {
      usageModalSheet.classList.add('visible');
      usageModalSheet.classList.add('open');
      resetModalScroll(usageModalSheet);
    }
    if (usageModalBackdrop) {
      usageModalBackdrop.classList.add('visible');
      usageModalBackdrop.classList.add('open');
    }
    loadUsageData();
    // agy v1.6.0: 사용량 창이 열려 있는 동안 쿼터를 주기적으로 새로고침한다.
    if (usageRefreshTimer) clearInterval(usageRefreshTimer);
    usageRefreshTimer = setInterval(loadUsageData, 30000);
  }

  let usageRefreshTimer = null;
  function closeUsageModal() {
    if (usageRefreshTimer) { clearInterval(usageRefreshTimer); usageRefreshTimer = null; }
    if (usageModalSheet) {
      usageModalSheet.classList.remove('visible');
      usageModalSheet.classList.remove('open');
    }
    if (usageModalBackdrop) {
      usageModalBackdrop.classList.remove('visible');
      usageModalBackdrop.classList.remove('open');
    }
  }

  let lastUsageData = null; // agy v1.5.31: 새로고침 실패 시 기존 사용량 표시 유지

  let usageLoadInFlight = false;
  async function loadUsageData() {
    if (!usageSheetContent || usageLoadInFlight) return;
    usageLoadInFlight = true;
    try {
      await loadUsageDataInner();
    } finally {
      usageLoadInFlight = false;
    }
  }

  async function loadUsageDataInner() {
    if (!usageSheetContent) return;
    if (!lastUsageData) {
      usageSheetContent.innerHTML = `
      <div style="padding: 24px 0; text-align: center; color: #9aa0a6;">
        <div class="thinking-spinner" style="margin: 0 auto 10px auto;"></div>
        <div>사용량 및 할당량 정보를 조회하는 중...</div>
      </div>
    `;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let res;
      try {
        res = await fetch('/api/usage', { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      lastUsageData = data;
      renderUsageContent(data);
    } catch (err) {
      if (lastUsageData) {
        renderUsageContent(lastUsageData, err);
        return;
      }
      usageSheetContent.innerHTML = `
        <div style="padding: 20px 10px; text-align: center; color: #f28b82;">
          <div style="font-size: 14px; font-weight: 600; margin-bottom: 6px;">사용량 정보를 불러오지 못했습니다.</div>
          <div style="font-size: 12px; color: #9aa0a6; margin-bottom: 14px;">${escapeHtml(err.message)}</div>
          <button class="usage-refresh-btn" id="btn-retry-usage">다시 시도</button>
        </div>
      `;
      const retryBtn = document.getElementById('btn-retry-usage');
      if (retryBtn) retryBtn.addEventListener('click', loadUsageData);
    }
  }

  function renderUsageContent(data, refreshError) {
    if (!usageSheetContent) return;
    // agy v1.6.3: 사용량 새로고침이 끝나 다시 그려도 스크롤 위치 유지.
    const usageScrollEls = [usageSheetContent,
      usageModalSheet?.querySelector('.sheet-body, .usage-modal-body')].filter(Boolean);
    const usageScrollTops = usageScrollEls.map(el => el.scrollTop);
    const groups = data.groups || [];

    if (groups.length === 0 && !refreshError) {
      usageSheetContent.innerHTML = '<div style="padding: 20px; text-align: center; color: #9aa0a6;">사용량 데이터가 없습니다.</div>';
      return;
    }

    let html = '';
    if (refreshError) {
      html += `
        <div style="padding: 12px 10px; text-align: center; color: #f28b82;">
          <div style="font-size: 13px; font-weight: 600; margin-bottom: 4px;">사용량 새로고침에 실패해 이전 정보를 표시합니다.</div>
          <div style="font-size: 12px; color: #9aa0a6;">${escapeHtml(refreshError.message || String(refreshError))}</div>
        </div>
      `;
    }
    groups.forEach(group => {
      html += `
        <div class="usage-group-card">
          <div class="usage-group-header">
            <span class="usage-group-title">${escapeHtml(group.displayName || '모델 그룹')}</span>
            <span class="usage-group-desc">${escapeHtml(cleanUsageText(group.description))}</span>
          </div>
      `;

      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      if (buckets.length === 0 && group.description) {
        html += `<div class="usage-bucket-desc" style="padding-top: 4px;">${escapeHtml(cleanUsageText(group.description))}</div>`;
      }
      buckets.forEach(bucket => {
        if (!bucket || typeof bucket !== 'object') return;
        const hasFraction = typeof bucket.remainingFraction === 'number' && !Number.isNaN(bucket.remainingFraction);
        const hasAmount = typeof bucket.remainingAmount === 'number' && !Number.isNaN(bucket.remainingAmount);
        const percent = hasFraction ? Math.max(0, Math.min(100, Math.round(bucket.remainingFraction * 100))) : null;
        const levelClass = percent === null ? 'mid' : (percent >= 50 ? 'high' : (percent >= 20 ? 'mid' : 'low'));
        const percentLabel = percent !== null
          ? `${percent}% 남음`
          : (hasAmount ? `${bucket.remainingAmount} 남음` : '할당량 정보 없음');
        let resetInfo = '';
        if (bucket.resetTime && !Number.isNaN(Date.parse(bucket.resetTime))) {
          resetInfo = ` · 초기화: ${new Date(bucket.resetTime).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`;
        }

        html += `
          <div class="usage-bucket-item">
            <div class="usage-bucket-row">
              <span class="usage-bucket-name">${escapeHtml(bucket.displayName || '할당량')}</span>
              <span class="usage-bucket-percent ${levelClass}">${percentLabel}</span>
            </div>
            ${percent !== null ? `
            <div class="usage-bar-track">
              <div class="usage-bar-fill ${levelClass}" style="width: ${percent}%;"></div>
            </div>` : ''}
            <div class="usage-bucket-desc">${escapeHtml(cleanUsageText(bucket.description) + resetInfo)}</div>
          </div>
        `;
      });

      html += `</div>`;
    });

    if (data.description) {
      html += `
        <div class="usage-policy-box">
          <div class="usage-policy-text">${escapeHtml(cleanUsageText(data.description))}</div>
        </div>
      `;
    }

    html += `
      <div class="usage-refresh-btn-wrap">
        <button class="usage-refresh-btn" id="btn-refresh-usage">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"></polyline>
            <polyline points="1 20 1 14 7 14"></polyline>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path>
          </svg>
          <span>새로고침</span>
        </button>
      </div>
    `;

    usageSheetContent.innerHTML = html;

    const refreshBtn = document.getElementById('btn-refresh-usage');
    if (refreshBtn) refreshBtn.addEventListener('click', loadUsageData);
    usageScrollEls.forEach((el, i) => { el.scrollTop = usageScrollTops[i]; });
  }

  function initUsageModal() {
    if (btnCloseUsage) {
      btnCloseUsage.addEventListener('click', closeUsageModal);
    }
    if (usageModalBackdrop) {
      usageModalBackdrop.addEventListener('click', closeUsageModal);
    }
    const handle = usageModalSheet ? usageModalSheet.querySelector('.sheet-drag-handle') : null;
    if (handle) {
      handle.addEventListener('click', closeUsageModal);
    }
  }

  // --- Voice Recognition & Live Voice Mode (STT + TTS) ---
  let recognition = null;
  let isRecording = false;
  let isVoiceStarting = false;
  let voiceStartCanceled = false;
  let pendingVoiceAutoSend = false;
  let voiceStopTimer = null;
  let recordingSeconds = 0;
  let recordingTimerInterval = null;
  let textBeforeRecording = '';
  let currentVoiceSpeed = parseFloat(localStorage.getItem('session_manager_voice_speed') || '1.0');
  let isAutoTtsEnabled = localStorage.getItem('session_manager_auto_tts') === 'true';
  let currentSpeakingUtterance = null;
  let currentSpeakingBtn = null;

  function formatRecordingTimer(secs) {
    const mins = Math.floor(secs / 60);
    const s = secs % 60;
    return `${mins}:${s < 10 ? '0' : ''}${s}`;
  }

  function cleanMarkdownForTTS(md) {
    if (!md) return '';
    return md
      .replace(/```[\s\S]*?```/g, '코드 블록 생략.')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[.*?\]\(.*?\)/g, '')
      .replace(/\[([^\]]+)\]\(.*?\)/g, '$1')
      .replace(/[#*_~>\-]/g, '')
      .replace(/<[^>]*>/g, '')
      .trim();
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (currentSpeakingBtn) {
      currentSpeakingBtn.classList.remove('speaking');
      currentSpeakingBtn.innerHTML = '🔊 음성 듣기';
      currentSpeakingBtn = null;
    }
    currentSpeakingUtterance = null;
  }

  function speakText(text, btnElement = null) {
    if (!('speechSynthesis' in window)) {
      alert('사용하시는 브라우저가 음성 합성(Text-to-Speech)을 지원하지 않습니다.');
      return;
    }

    if (currentSpeakingBtn === btnElement && window.speechSynthesis.speaking) {
      stopSpeaking();
      return;
    }

    stopSpeaking();

    const cleanText = cleanMarkdownForTTS(text);
    if (!cleanText) return;

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = currentVoiceSpeed;
    utterance.lang = 'ko-KR';

    // 한국어 음성 우선 선택
    const voices = window.speechSynthesis.getVoices();
    const koVoice = voices.find(v => v.lang.startsWith('ko') || v.lang.includes('KR'));
    if (koVoice) {
      utterance.voice = koVoice;
    }

    if (btnElement) {
      currentSpeakingBtn = btnElement;
      btnElement.classList.add('speaking');
      btnElement.innerHTML = '⏹️ 중지';
    }

    utterance.onend = () => {
      stopSpeaking();
    };

    utterance.onerror = () => {
      stopSpeaking();
    };

    currentSpeakingUtterance = utterance;
    window.speechSynthesis.speak(utterance);
  }

  function startVoiceRecording() {
    if (isRecording || isVoiceStarting) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert('사용하시는 브라우저가 음성 인식(Web Speech API)을 지원하지 않습니다.');
      return;
    }

    // 재생 중인 TTS가 있다면 즉시 중지 (마이크 간섭 방지)
    stopSpeaking();

    try {
      isVoiceStarting = true;
      voiceStartCanceled = false;
      recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'ko-KR';

      if (composerInput && composerInput.selectionStart !== composerInput.selectionEnd) {
        const len = composerInput.value.length;
        composerInput.setSelectionRange(len, len);
      }
      textBeforeRecording = composerInput.value;
      let finalTranscript = '';

      recognition.onstart = () => {
        isVoiceStarting = false;
        if (voiceStartCanceled || !recognition) {
          try { recognition && recognition.abort(); } catch (e) {}
          recognition = null;
          isRecording = false;
          return;
        }
        isRecording = true;
        recordingSeconds = 0;
        if (voiceRecTimer) voiceRecTimer.innerText = '0:00';
        if (voiceRecordingBar) voiceRecordingBar.style.display = 'flex';
        if (btnVoice) btnVoice.classList.add('recording');

        clearInterval(recordingTimerInterval);
        recordingTimerInterval = setInterval(() => {
          recordingSeconds++;
          if (voiceRecTimer) voiceRecTimer.innerText = formatRecordingTimer(recordingSeconds);
        }, 1000);
      };

      recognition.onresult = (event) => {
        const finalParts = [];
        const interimParts = [];
        for (let i = 0; i < event.results.length; ++i) {
          const seg = (event.results[i][0]?.transcript || '').trim();
          if (!seg) continue;
          if (event.results[i].isFinal) {
            finalParts.push(seg);
          } else {
            interimParts.push(seg);
          }
        }
        finalTranscript = finalParts.join(' ');
        const interim = interimParts.join(' ');
        const currentSpoken = [finalTranscript, interim].filter(Boolean).join(' ').replace(/\s{2,}/g, ' ').trim();
        const separator = (textBeforeRecording && currentSpoken && !/\s$/.test(textBeforeRecording)) ? ' ' : '';
        composerInput.value = textBeforeRecording ? (textBeforeRecording + separator + currentSpoken) : currentSpoken;
        composerInput.style.height = 'auto';
        composerInput.style.height = Math.min(composerInput.scrollHeight, 160) + 'px';
        composerInput.scrollTop = composerInput.scrollHeight;
        updateSendButtonState();
      };

      recognition.onerror = (event) => {
        const errCode = event && event.error ? String(event.error) : '';
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          showToast('음성 인식 오류: 브라우저 마이크 접근 권한이 거부되었습니다.');
        } else if (errCode === 'audio-capture') {
          showToast('음성 인식 오류: 연결된 마이크 장치를 찾을 수 없습니다.');
        } else if (errCode === 'network') {
          showToast('음성 인식 오류: 네트워크 연결을 확인해 주세요.');
        } else if (errCode && errCode !== 'aborted' && errCode !== 'no-speech') {
          showToast(`음성 인식 오류: ${errCode}`);
        }
        stopVoiceRecording(true);
      };

      recognition.onend = () => {
        isVoiceStarting = false;
        if (voiceStopTimer) {
          clearTimeout(voiceStopTimer);
          voiceStopTimer = null;
        }
        if (isRecording) {
          stopVoiceRecording(true);
        } else {
          finalizeVoiceStop();
        }
      };

      recognition.start();
    } catch (err) {
      console.error('음성 인식 시작 오류:', err);
      isVoiceStarting = false;
      stopVoiceRecording(true);
    }
  }

  function finalizeVoiceStop() {
    isVoiceStarting = false;
    if (voiceStopTimer) {
      clearTimeout(voiceStopTimer);
      voiceStopTimer = null;
    }
    recognition = null;
    if (pendingVoiceAutoSend) {
      pendingVoiceAutoSend = false;
      if (composerInput && composerInput.value.trim()) {
        sendMessage();
      }
    }
  }

  function stopVoiceRecording(commitText = true, autoSend = false) {
    const wasStarting = isVoiceStarting && !isRecording;
    isRecording = false;
    isVoiceStarting = false;
    clearInterval(recordingTimerInterval);
    recordingTimerInterval = null;

    if (voiceRecordingBar) voiceRecordingBar.style.display = 'none';
    if (btnVoice) btnVoice.classList.remove('recording');

    // 마이크 시작 대기 중 취소되거나 전송이 눌린 경우 즉시 중단하여 트랙/상태 누수 차단
    if (wasStarting) {
      voiceStartCanceled = true;
      pendingVoiceAutoSend = false;
      if (recognition) {
        try { recognition.abort(); } catch (e) {}
        recognition = null;
      }
      if (!commitText && composerInput) {
        composerInput.value = textBeforeRecording;
        composerInput.style.height = 'auto';
        composerInput.style.height = Math.min(composerInput.scrollHeight, 160) + 'px';
        updateSendButtonState();
      } else if (autoSend && composerInput && composerInput.value.trim()) {
        sendMessage();
      }
      return;
    }

    if (!commitText) {
      pendingVoiceAutoSend = false;
      if (voiceStopTimer) {
        clearTimeout(voiceStopTimer);
        voiceStopTimer = null;
      }
      if (recognition) {
        try { recognition.abort(); } catch (e) {}
        recognition = null;
      }
      composerInput.value = textBeforeRecording;
      composerInput.style.height = 'auto';
      composerInput.style.height = Math.min(composerInput.scrollHeight, 160) + 'px';
      updateSendButtonState();
      return;
    }

    if (recognition) {
      // recognition.stop() 이후 비동기로 도착하는 마지막 onresult(최종 단어)가 반영된 뒤 전송되도록 대기
      pendingVoiceAutoSend = !!autoSend;
      try {
        recognition.stop();
        if (voiceStopTimer) clearTimeout(voiceStopTimer);
        voiceStopTimer = setTimeout(finalizeVoiceStop, 350);
      } catch (e) {
        finalizeVoiceStop();
      }
    } else if (autoSend && composerInput.value.trim()) {
      sendMessage();
    }
  }

  function initVoiceRecognition() {
    // 음성 속도 칩 초기화
    const speedChips = document.querySelectorAll('.voice-speed-chip');
    speedChips.forEach(chip => {
      if (parseFloat(chip.dataset.speed) === currentVoiceSpeed) {
        chip.classList.add('active');
      } else {
        chip.classList.remove('active');
      }
      chip.addEventListener('click', () => {
        speedChips.forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        currentVoiceSpeed = parseFloat(chip.dataset.speed || '1.0');
        localStorage.setItem('session_manager_voice_speed', currentVoiceSpeed);
        if (currentSpeakingUtterance) {
          currentSpeakingUtterance.rate = currentVoiceSpeed;
        }
      });
    });

    // 자동 낭독 토글 버튼 초기화
    const btnToggleAutoTts = document.getElementById('btn-toggle-auto-tts');
    if (btnToggleAutoTts) {
      if (isAutoTtsEnabled) btnToggleAutoTts.classList.add('active');
      else btnToggleAutoTts.classList.remove('active');

      btnToggleAutoTts.addEventListener('click', () => {
        isAutoTtsEnabled = !isAutoTtsEnabled;
        localStorage.setItem('session_manager_auto_tts', isAutoTtsEnabled);
        if (isAutoTtsEnabled) {
          btnToggleAutoTts.classList.add('active');
          showToast('답변 자동 낭독이 켜졌습니다.');
        } else {
          btnToggleAutoTts.classList.remove('active');
          stopSpeaking();
          showToast('답변 자동 낭독이 꺼졌습니다.');
        }
      });
    }

    if (btnVoice) {
      btnVoice.addEventListener('click', (e) => {
        e.preventDefault();
        if (isRecording) {
          stopVoiceRecording(true);
        } else {
          startVoiceRecording();
        }
      });
    }
    if (btnVoiceStop) {
      btnVoiceStop.addEventListener('click', (e) => {
        e.preventDefault();
        stopVoiceRecording(true, true); // 완료 및 즉시 전송
      });
    }
    if (btnVoiceCancel) {
      btnVoiceCancel.addEventListener('click', (e) => {
        e.preventDefault();
        stopVoiceRecording(false);
      });
    }

    // Ctrl+M 딕테이션 단축키 (컴포저가 숨김/비활성 상태이거나 모달에 가려진 경우 차단)
    function isDictationShortcutAllowed() {
      if (!composerInput || composerInput.disabled || composerInput.offsetParent === null) return false;
      if (document.activeElement !== composerInput) return false;
      const hasOpenModal = !!document.querySelector(
        '.bottom-sheet.open, .bottom-sheet.visible, .modal-backdrop.visible, .modal-overlay.open, .modal-sheet.open, .changelog-modal.open'
      );
      return !hasOpenModal;
    }

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key || '').toLowerCase() === 'm') {
        if (!isDictationShortcutAllowed()) return;
        e.preventDefault();
        if (isRecording || isVoiceStarting) {
          stopVoiceRecording(true);
        } else {
          startVoiceRecording();
        }
      }
    });
  }

  function initDrawerComposer() {
    if (drawerComposerInput && btnDrawerSend) {
      drawerComposerInput.addEventListener('input', () => {
        drawerComposerInput.style.height = 'auto';
        drawerComposerInput.style.height = Math.min(drawerComposerInput.scrollHeight, 100) + 'px';
        btnDrawerSend.disabled = !drawerComposerInput.value.trim() || isSending;
      });

      drawerComposerInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          const text = drawerComposerInput.value.trim();
          if (text && !isSending) {
            startNewConversation(text);
          }
        }
      });

      btnDrawerSend.addEventListener('click', () => {
        const text = drawerComposerInput.value.trim();
        if (text && !isSending) {
          startNewConversation(text);
        }
      });
    }

    if (btnDrawerNew && drawerComposerInput) {
      btnDrawerNew.addEventListener('click', (e) => {
        e.stopPropagation();
        drawerComposerInput.focus();
      });
    }

    if (btnDrawerModelPicker) {
      btnDrawerModelPicker.addEventListener('click', (e) => {
        e.stopPropagation();
        openModelPicker();
      });
    }
  }

  // ============================================================================
  // N100 Automations Dashboard Logic
  // ============================================================================

  const btnDrawerAutomations = document.getElementById('btn-drawer-automations');
  const automationsModalSheet = document.getElementById('automations-modal-sheet');
  const automationsModalBackdrop = document.getElementById('automations-modal-backdrop');
  const automationsSheetContent = document.getElementById('automations-sheet-content');
  const btnCloseAutomations = document.getElementById('btn-close-automations');
  const btnRefreshAutomations = document.getElementById('btn-refresh-automations');
  const autoLogSheet = document.getElementById('auto-log-sheet');
  const autoLogBackdrop = document.getElementById('auto-log-backdrop');
  const autoLogTitle = document.getElementById('auto-log-title');
  const autoLogSubtitle = document.getElementById('auto-log-subtitle');
  const autoLogBody = document.getElementById('auto-log-body');
  const btnCloseAutoLog = document.getElementById('btn-close-auto-log');

  let automationsData = { scheduled: [], alwaysOn: [], paused: [] };
  let currentAutoTab = 'scheduled';

  function openAutomationsModal() {
    closeDrawer();
    if (automationsModalSheet) {
      automationsModalSheet.classList.add('visible');
      automationsModalSheet.classList.add('open');
      resetModalScroll(automationsModalSheet);
    }
    if (automationsModalBackdrop) {
      automationsModalBackdrop.classList.add('visible');
      automationsModalBackdrop.classList.add('open');
    }
    loadAutomationsData();
  }

  function closeAutomationsModal() {
    if (automationsModalSheet) {
      automationsModalSheet.classList.remove('visible');
      automationsModalSheet.classList.remove('open');
    }
    if (automationsModalBackdrop) {
      automationsModalBackdrop.classList.remove('visible');
      automationsModalBackdrop.classList.remove('open');
    }
  }

  function openAutoLogModal(title, subtitle, content) {
    if (autoLogTitle) autoLogTitle.textContent = title;
    if (autoLogSubtitle) autoLogSubtitle.textContent = subtitle;
    if (autoLogBody) autoLogBody.textContent = content || '(로그 내용이 없습니다)';
    if (autoLogSheet) {
      autoLogSheet.classList.add('visible');
      autoLogSheet.classList.add('open');
    }
    if (autoLogBackdrop) {
      autoLogBackdrop.classList.add('visible');
      autoLogBackdrop.classList.add('open');
    }
  }

  function closeAutoLogModal() {
    if (autoLogSheet) {
      autoLogSheet.classList.remove('visible');
      autoLogSheet.classList.remove('open');
    }
    if (autoLogBackdrop) {
      autoLogBackdrop.classList.remove('visible');
      autoLogBackdrop.classList.remove('open');
    }
  }

  async function loadAutomationsData() {
    if (!automationsSheetContent) return;
    automationsSheetContent.innerHTML = `
      <div style="padding: 32px 0; text-align: center; color: var(--text-secondary);">
        <div class="thinking-spinner" style="margin: 0 auto 12px auto;"></div>
        <div>N100 크론 및 상시 서비스 현황을 불러오는 중...</div>
      </div>
    `;

    try {
      const res = await fetch('/api/automations');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      automationsData = {
        scheduled: Array.isArray(data.scheduled) ? data.scheduled : [],
        alwaysOn: Array.isArray(data.alwaysOn) ? data.alwaysOn : [],
        paused: Array.isArray(data.paused) ? data.paused : []
      };

      const countScheduled = document.getElementById('auto-count-scheduled');
      const countAlwaysOn = document.getElementById('auto-count-always-on');
      const countPaused = document.getElementById('auto-count-paused');
      if (countScheduled) countScheduled.textContent = automationsData.scheduled.length;
      if (countAlwaysOn) countAlwaysOn.textContent = automationsData.alwaysOn.length;
      if (countPaused) countPaused.textContent = automationsData.paused.length;

      renderAutomationsTab(currentAutoTab);
    } catch (err) {
      automationsSheetContent.innerHTML = `
        <div style="padding: 24px 10px; text-align: center; color: #f87171;">
          <div style="font-weight: 600; margin-bottom: 6px;">자동화 현황을 불러오지 못했습니다.</div>
          <div style="font-size: 12px; color: var(--text-muted);">${escapeHtml(err.message)}</div>
        </div>
      `;
    }
  }

  function renderAutomationsTab(tab) {
    if (!automationsSheetContent) return;
    const items = automationsData[tab === 'always-on' ? 'alwaysOn' : tab] || [];

    if (items.length === 0) {
      automationsSheetContent.innerHTML = `
        <div style="padding: 40px 16px; text-align: center; color: var(--text-muted); font-size: 13.5px;">
          등록된 항목이 없습니다.
        </div>
      `;
      return;
    }

    let html = '';
    items.forEach(item => {
      if (tab === 'always-on') {
        html += `
          <div class="automation-card">
            <div class="auto-card-top">
              <div class="auto-card-info">
                <span class="auto-card-name">${escapeHtml(item.name)}</span>
                <span class="auto-card-command">${escapeHtml(item.unit)}</span>
              </div>
              <span class="auto-card-badge running">Running</span>
            </div>
            <div class="auto-card-meta">
              <span>${escapeHtml(item.description || item.status || 'Active')}</span>
            </div>
          </div>
        `;
      } else {
        const isPaused = !!item.isPaused;
        html += `
          <div class="automation-card" data-script="${escapeHtml(item.scriptPath || '')}" data-log="${escapeHtml(item.logPath || '')}">
            <div class="auto-card-top">
              <div class="auto-card-info">
                <span class="auto-card-name">${escapeHtml(item.name)}</span>
                <span class="auto-card-command">${escapeHtml(item.command)}</span>
              </div>
              <span class="auto-card-badge ${isPaused ? 'paused' : 'scheduled'}">${escapeHtml(item.scheduleHuman || item.schedule)}</span>
            </div>
            <div class="auto-card-meta">
              <span>최근 실행: <strong>${escapeHtml(item.lastRunText || '확인 중')}</strong></span>
              <div class="auto-card-actions">
                ${item.logPath ? `
                  <button type="button" class="auto-btn-log" data-log-path="${escapeHtml(item.logPath)}" data-name="${escapeHtml(item.name)}">
                    📄 로그
                  </button>
                ` : ''}
                ${item.scriptPath ? `
                  <button type="button" class="auto-btn-run" data-script-path="${escapeHtml(item.scriptPath)}">
                    ⚡ 지금 실행
                  </button>
                ` : ''}
              </div>
            </div>
          </div>
        `;
      }
    });

    automationsSheetContent.innerHTML = html;

    // Attach click listeners to Run and Log buttons
    automationsSheetContent.querySelectorAll('.auto-btn-run').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const scriptPath = btn.dataset.scriptPath;
        if (!scriptPath) return;
        btn.disabled = true;
        btn.innerHTML = '⏳ 실행 중...';
        try {
          const res = await fetch('/api/automations/run-now', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ script: scriptPath })
          });
          const result = await res.json();
          if (res.ok && result.ok) {
            showToast(`스크립트가 실행되었습니다 (PID: ${result.pid})`);
            btn.innerHTML = '✓ 완료';
          } else {
            alert(`실행 오류: ${result.error || '실패'}`);
            btn.innerHTML = '⚡ 지금 실행';
          }
        } catch (err) {
          alert(`실행 오류: ${err.message}`);
          btn.innerHTML = '⚡ 지금 실행';
        } finally {
          setTimeout(() => {
            btn.disabled = false;
            btn.innerHTML = '⚡ 지금 실행';
          }, 2500);
        }
      });
    });

    automationsSheetContent.querySelectorAll('.auto-btn-log').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const logPath = btn.dataset.logPath;
        const name = btn.dataset.name;
        if (!logPath) return;
        btn.disabled = true;
        try {
          const res = await fetch(`/api/automations/log?file=${encodeURIComponent(logPath)}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const logData = await res.json();
          openAutoLogModal(`로그: ${name}`, logPath, logData.content);
        } catch (err) {
          alert(`로그 조회 실패: ${err.message}`);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function initAutomationsDashboard() {
    if (btnDrawerAutomations) {
      btnDrawerAutomations.addEventListener('click', openAutomationsModal);
    }
    if (btnCloseAutomations) {
      btnCloseAutomations.addEventListener('click', closeAutomationsModal);
    }
    if (automationsModalBackdrop) {
      automationsModalBackdrop.addEventListener('click', closeAutomationsModal);
    }
    if (btnRefreshAutomations) {
      btnRefreshAutomations.addEventListener('click', loadAutomationsData);
    }

    const autoTabs = document.querySelectorAll('.automations-tabs .auto-tab-btn');
    autoTabs.forEach(tabBtn => {
      tabBtn.addEventListener('click', () => {
        autoTabs.forEach(b => b.classList.remove('active'));
        tabBtn.classList.add('active');
        currentAutoTab = tabBtn.dataset.tab || 'scheduled';
        renderAutomationsTab(currentAutoTab);
      });
    });

    if (btnCloseAutoLog) {
      btnCloseAutoLog.addEventListener('click', closeAutoLogModal);
    }
    if (autoLogBackdrop) {
      autoLogBackdrop.addEventListener('click', closeAutoLogModal);
    }
  }

  // --- Changelog Modal ---
  const changelogModal = document.getElementById('changelog-modal');
  const changelogBackdrop = document.getElementById('changelog-modal-backdrop');
  const changelogBody = document.getElementById('changelog-modal-body');
  const btnOpenChangelog = document.getElementById('btn-open-changelog');
  const btnCloseChangelog = document.getElementById('btn-close-changelog');
  const smVersionText = document.getElementById('sm-version-text');
  const agyVersionText = document.getElementById('agy-version-text');

  let cachedChangelogData = null;

  async function loadChangelogData(force = false) {
    if (cachedChangelogData && !force) {
      renderChangelogContent(cachedChangelogData);
      return;
    }
    try {
      const res = await fetch('/api/changelog');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      cachedChangelogData = data;

      if (smVersionText && data.version) {
        smVersionText.textContent = `v${data.version}`;
      }
      if (agyVersionText && data.syncedAgyVersion) {
        agyVersionText.textContent = `v${data.syncedAgyVersion}`;
      }

      renderChangelogContent(data);
    } catch (err) {
      console.warn('Failed to load changelog:', err);
      if (changelogBody) {
        changelogBody.innerHTML = `<div class="empty-state">변경 이력을 불러오지 못했습니다: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  function renderChangelogContent(data) {
    if (!changelogBody) return;
    const smVer = data.version || '1.3.52';
    const agyVer = data.syncedAgyVersion || '1.5.18';
    const text = data.changelog || '';

    let html = `
      <div class="changelog-meta-banner">
        <div class="meta-left">
          <span>🚀 Session Manager <strong>v${escapeHtml(smVer)}</strong></span>
        </div>
        <div class="meta-right">
          <span>기준 agy <strong>v${escapeHtml(agyVer)}</strong></span>
        </div>
      </div>
    `;

    if (text) {
      html += `<div class="turn-markdown">${renderMarkdown(text)}</div>`;
    } else {
      html += `<div class="empty-state">등록된 변경 이력이 없습니다.</div>`;
    }

    changelogBody.innerHTML = html;
  }

  function openChangelogModal() {
    if (!changelogModal) return;
    changelogModal.classList.add('open');
    resetModalScroll(changelogModal);
    if (changelogBackdrop) changelogBackdrop.classList.add('open');
    loadChangelogData();
  }

  function closeChangelogModal() {
    if (!changelogModal) return;
    changelogModal.classList.remove('open');
    if (changelogBackdrop) changelogBackdrop.classList.remove('open');
  }

  function initChangelogModal() {
    if (btnOpenChangelog) {
      btnOpenChangelog.addEventListener('click', (e) => {
        e.preventDefault();
        openChangelogModal();
      });
    }
    if (btnCloseChangelog) {
      btnCloseChangelog.addEventListener('click', closeChangelogModal);
    }
    if (changelogBackdrop) {
      changelogBackdrop.addEventListener('click', closeChangelogModal);
    }
    const handle = changelogModal ? changelogModal.querySelector('.sheet-drag-handle') : null;
    if (handle) {
      handle.addEventListener('click', closeChangelogModal);
    }
    // 초기 로드 시 백그라운드로 버전 정보 사전 캐시
    loadChangelogData();
  }

  // --- Slash Command Action Autocomplete (agy Remote Control & CLI style) ---
  const slashActionMenu = document.getElementById('slash-action-menu');
  const slashMenuList = document.getElementById('slash-menu-list');

  const SLASH_ACTIONS = [
    {
      cmd: '/goal',
      label: '장시간 자율 완결 태스크',
      desc: '과업이 완료될 때까지 에이전트가 중단 없이 깊이 있게 자율 수행',
      icon: '🎯',
      badge: 'Slash',
      snippet: '/goal '
    },
    {
      cmd: '/plan',
      label: '단계별 구현 계획 수립',
      desc: '코드 변경 전 요구사항 분석 및 구조적 실행 계획(Spec & Plan) 작성',
      icon: '📋',
      badge: 'Superpower',
      snippet: '/plan '
    },
    {
      cmd: '/compact',
      label: '대화 컨텍스트 압축',
      desc: '대화 내용을 핵심만 요약 압축하여 컨텍스트 윈도우 여유 확보',
      icon: '🗜️',
      badge: 'Context',
      snippet: '/compact'
    },
    {
      cmd: '/browser',
      label: '웹 브라우징 및 조사',
      desc: '웹 페이지를 직접 탐색하고 웹 기반 애플리케이션 상호작용 수행',
      icon: '🌐',
      badge: 'Browser',
      snippet: '/browser '
    },
    {
      cmd: '/schedule',
      label: '스케줄 및 타이머 예약',
      desc: '일회성 알림 타이머 또는 정기 반복(cron) 스케줄 등록 실행',
      icon: '⏰',
      badge: 'Schedule',
      snippet: '/schedule '
    },
    {
      cmd: '/grill-me',
      label: '인터랙티브 인터뷰 (설계 정렬)',
      desc: '심층 질문을 통해 모호한 요구사항 및 아키텍처 설계를 정밀 조율',
      icon: '🔥',
      badge: 'Superpower',
      snippet: '/grill-me '
    },
    {
      cmd: '/teamwork-preview',
      label: '다중 자율 에이전트 협업',
      desc: '대규모 복합 프로젝트를 여러 자율 에이전트 팀으로 분업 실행',
      icon: '👥',
      badge: 'Multi-Agent',
      snippet: '/teamwork-preview '
    },
    {
      cmd: '/learn',
      label: '피드백 및 행동 양식 지속 학습',
      desc: '사용자 교정 및 선호 사항을 영구 규칙/지식으로 저장하여 반영',
      icon: '🧠',
      badge: 'Knowledge',
      snippet: '/learn '
    },
    {
      cmd: '/boost',
      label: '심층 추론 및 엄격 검증',
      desc: '복잡한 코딩/리서치 과제를 다각도 비판적 분석 및 엄격한 검증으로 해결',
      icon: '🚀',
      badge: 'Boost',
      snippet: '/boost '
    },
    {
      cmd: '/model',
      label: '모델 및 추론 강도(Effort) 설정',
      desc: 'Gemini/Claude 모델 변경 및 Thinking Effort (high/medium/low) 설정',
      icon: '🤖',
      badge: 'Modal',
      action: () => openModelPicker()
    },
    {
      cmd: '/usage',
      label: '모델 쿼터 및 사용량 확인',
      desc: '5시간/주간 모델 사용량, 남은 쿼터 및 리셋 카운트다운 조회',
      icon: '📊',
      badge: 'Modal',
      action: () => openUsageModal()
    },
    {
      cmd: '/diff',
      label: 'Git 코드 변경 사항(Diff) 검토',
      desc: '현재 세션 및 저장소의 코드 변경 내역을 사이드바이사이드로 검토',
      icon: '🔍',
      badge: 'Modal',
      action: () => openReviewModal()
    },
    {
      cmd: '/automations',
      label: 'N100 백그라운드 자동화 점검',
      desc: '서버의 cron 및 systemd 자동화 작업들의 상태 모니터링',
      icon: '⚡',
      badge: 'Modal',
      action: () => openAutomationsModal()
    },
    {
      cmd: '/changelog',
      label: '적용된 변경 이력 (Changelog)',
      desc: '세션 매니저 및 agy 대시보드 동기화 릴리즈 노트 확인',
      icon: '📋',
      badge: 'Modal',
      action: () => openChangelogModal()
    },
    {
      cmd: '/help',
      label: '도움말 및 기능 안내',
      desc: '사용 가능한 슬래시 커맨드, 단축키 및 기능 가이드',
      icon: '💡',
      badge: 'Guide',
      snippet: '/help'
    },
    {
      cmd: '/clear',
      label: '대화 화면 정리',
      desc: '현재 뷰의 메시지 목록을 깔끔하게 리셋 (데이터는 보존됨)',
      icon: '🧹',
      badge: 'View',
      snippet: '/clear'
    },
    {
      cmd: '/config',
      label: '환경 설정 (Settings & Sub-pages)',
      desc: '에디터 모드, 음성 등 중첩 설정 그룹 탐색 및 agy 환경설정',
      icon: '⚙️',
      badge: 'Config',
      snippet: '/config'
    },
    {
      cmd: '/rename',
      label: '세션 이름 변경',
      desc: '현재 세션 또는 새 대화의 제목을 설정 및 변경',
      icon: '✏️',
      badge: 'Action',
      action: () => {
        if (currentSession) {
          renameSession(currentSession, null);
        } else {
          promptNewConversationTitle();
        }
      }
    }
  ];

  let activeSlashIndex = 0;
  let filteredSlashActions = [...SLASH_ACTIONS];
  // agy v1.6.3: Esc로 닫은 슬래시 메뉴는 같은 쿼리에서 다시 열리지 않고,
  // 곧바로 Esc를 한 번 더 누르면 슬래시 토큰만 지운다(double-Esc).
  let dismissedSlashQuery = null;
  let lastSlashEscapeAt = 0;

  function getSlashTriggerInfo() {
    if (!composerInput) return null;
    const text = composerInput.value;
    const selEnd = composerInput.selectionEnd;
    const textBeforeCursor = text.slice(0, selEnd);
    // 문장의 시작이거나 공백 바로 뒤에 있는 / 로 시작하는 단어 매칭
    const match = /(?:^|\s)\/([a-zA-Z0-9_\-]*)$/.exec(textBeforeCursor);
    if (!match) return null;
    return {
      query: match[1].toLowerCase(),
      matchStart: textBeforeCursor.length - match[1].length - 1,
      matchEnd: selEnd
    };
  }

  function renderSlashMenu(items) {
    if (!slashMenuList) return;
    if (!items || items.length === 0) {
      slashMenuList.innerHTML = '<div class="slash-menu-empty">일치하는 슬래시 액션이 없습니다.</div>';
      return;
    }

    const html = items.map((item, idx) => {
      const isSelected = idx === activeSlashIndex;
      return `
        <div class="slash-menu-item ${isSelected ? 'active' : ''}" data-index="${idx}" role="option" aria-selected="${isSelected}">
          <span class="slash-item-icon">${escapeHtml(item.icon)}</span>
          <div class="slash-item-content">
            <div class="slash-item-top">
              <span class="slash-item-cmd">${escapeHtml(item.cmd)}</span>
              <span class="slash-item-label">${escapeHtml(item.label)}</span>
            </div>
            <div class="slash-item-desc">${escapeHtml(item.desc)}</div>
          </div>
          <span class="slash-item-badge">${escapeHtml(item.badge)}</span>
        </div>
      `;
    }).join('');

    slashMenuList.innerHTML = html;
    updateSlashScroll();
  }

  function updateSlashActiveItem() {
    if (!slashMenuList) return;
    const items = slashMenuList.querySelectorAll('.slash-menu-item');
    items.forEach((el, idx) => {
      const isSelected = idx === activeSlashIndex;
      el.classList.toggle('active', isSelected);
      el.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    });
    updateSlashScroll();
  }

  function updateSlashScroll() {
    if (!slashMenuList) return;
    const activeEl = slashMenuList.querySelector('.slash-menu-item.active');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function showSlashMenu() {
    if (!slashActionMenu) return;
    slashActionMenu.classList.remove('hidden');
  }

  function hideSlashMenu() {
    if (!slashActionMenu) return;
    slashActionMenu.classList.add('hidden');
    activeSlashIndex = 0;
    dismissedSlashQuery = null;
  }

  function applySlashAction(item) {
    if (!item || !composerInput) return;
    const trigger = getSlashTriggerInfo();

    if (item.action) {
      if (trigger) {
        const before = composerInput.value.slice(0, trigger.matchStart);
        const after = composerInput.value.slice(trigger.matchEnd);
        composerInput.value = (before + after).trim();
      }
      hideSlashMenu();
      composerInput.focus();
      item.action();
      return;
    }

    const snippet = item.snippet || (item.cmd + ' ');
    if (trigger) {
      const before = composerInput.value.slice(0, trigger.matchStart);
      const after = composerInput.value.slice(trigger.matchEnd);
      composerInput.value = before + snippet + after;
      const newPos = before.length + snippet.length;
      composerInput.setSelectionRange(newPos, newPos);
    } else {
      composerInput.value = snippet;
    }

    composerInput.style.height = 'auto';
    composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
    updateSendButtonState();
    composerInput.focus();
    hideSlashMenu();
  }

  function handleSlashInput() {
    const trigger = getSlashTriggerInfo();
    if (!trigger) {
      hideSlashMenu();
      return;
    }
    if (dismissedSlashQuery !== null) {
      if (trigger.query === dismissedSlashQuery) {
        if (slashActionMenu) slashActionMenu.classList.add('hidden');
        return;
      }
      dismissedSlashQuery = null;
    }

    const q = trigger.query;
    if (!q) {
      filteredSlashActions = [...SLASH_ACTIONS];
    } else {
      filteredSlashActions = SLASH_ACTIONS.filter(item => {
        const cmdClean = item.cmd.replace(/^\//, '').toLowerCase();
        return cmdClean.includes(q) ||
               item.label.toLowerCase().includes(q) ||
               item.desc.toLowerCase().includes(q);
      });
    }

    activeSlashIndex = 0;
    renderSlashMenu(filteredSlashActions);
    showSlashMenu();
  }

  async function loadDynamicSlashCommands(cid = null) {
    try {
      const qs = cid ? `?cid=${encodeURIComponent(cid)}` : '';
      const res = await fetch(`/api/slash-commands${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      const cmds = Array.isArray(data?.commands) ? data.commands : [];
      if (cmds.length === 0) return;

      const existingCmds = new Set(SLASH_ACTIONS.map(item => item.cmd.toLowerCase()));
      for (const c of cmds) {
        const info = c?.info || {};
        const name = (info.name || '').trim();
        if (!name) continue;
        const cmdStr = `/${name}`;
        if (existingCmds.has(cmdStr.toLowerCase())) continue;
        existingCmds.add(cmdStr.toLowerCase());

        const isSkill = info.type === 'SLASH_COMMAND_TYPE_SKILL';
        const isWorkflow = info.type === 'SLASH_COMMAND_TYPE_WORKFLOW';
        SLASH_ACTIONS.push({
          cmd: cmdStr,
          label: c.title || name,
          desc: c.description || (isSkill ? '설치된 에이전트 스킬' : '데몬 슬래시 커맨드'),
          icon: isSkill ? '🧩' : (isWorkflow ? '🔄' : '⚡'),
          badge: isSkill ? 'Skill' : (isWorkflow ? 'Workflow' : 'Slash'),
          snippet: name === 'compact' ? cmdStr : `${cmdStr} `
        });
      }
    } catch (e) {
      // 동적 슬래시 커맨드 조회 실패 시 기본 정적 목록 유지
    }
  }

  function initSlashActionMenu() {
    if (!composerInput || !slashActionMenu || !slashMenuList) return;
    loadDynamicSlashCommands();

    composerInput.addEventListener('input', handleSlashInput);

    composerInput.addEventListener('keydown', (e) => {
      if (slashActionMenu.classList.contains('hidden')) {
        if (e.key === 'Escape' && dismissedSlashQuery !== null
            && Date.now() - lastSlashEscapeAt < 1500) {
          const trigger = getSlashTriggerInfo();
          if (trigger && trigger.query === dismissedSlashQuery) {
            e.preventDefault();
            const before = composerInput.value.slice(0, trigger.matchStart);
            const after = composerInput.value.slice(trigger.matchEnd);
            composerInput.value = before + after;
            composerInput.setSelectionRange(before.length, before.length);
            composerInput.style.height = 'auto';
            composerInput.style.height = `${Math.min(composerInput.scrollHeight, 160)}px`;
            dismissedSlashQuery = null;
            updateSendButtonState();
          }
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filteredSlashActions.length > 0) {
          activeSlashIndex = (activeSlashIndex + 1) % filteredSlashActions.length;
          updateSlashActiveItem();
        }
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filteredSlashActions.length > 0) {
          activeSlashIndex = (activeSlashIndex - 1 + filteredSlashActions.length) % filteredSlashActions.length;
          updateSlashActiveItem();
        }
        return;
      }

      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        if (isComposing || e.isComposing || e.keyCode === 229) return;
        if (filteredSlashActions.length > 0 && activeSlashIndex >= 0 && activeSlashIndex < filteredSlashActions.length) {
          e.preventDefault();
          e.stopPropagation();
          applySlashAction(filteredSlashActions[activeSlashIndex]);
          return;
        }
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        const trigger = getSlashTriggerInfo();
        hideSlashMenu();
        dismissedSlashQuery = trigger ? trigger.query : '';
        lastSlashEscapeAt = Date.now();
        return;
      }
    }, true);

    slashMenuList.addEventListener('click', (e) => {
      const itemEl = e.target.closest('.slash-menu-item');
      if (!itemEl) return;
      const idx = parseInt(itemEl.dataset.index, 10);
      if (!isNaN(idx) && filteredSlashActions[idx]) {
        e.preventDefault();
        applySlashAction(filteredSlashActions[idx]);
      }
    });

    document.addEventListener('pointerdown', (e) => {
      if (!slashActionMenu.contains(e.target) && e.target !== composerInput) {
        hideSlashMenu();
      }
    });
  }

  // --- Initial Load ---
  initModelPicker();
  initVoiceRecognition();
  initSessionActionMenu();
  initMessageContextMenu();
  initMessageLongPress();
  initDrawerComposer();
  initAutomationsDashboard();
  initChangelogModal();
  initSlashActionMenu();

  function promptNewConversationTitle() {
    const title = prompt('시작할 새 대화의 제목을 미리 입력하세요:', pendingInitialTitle || '');
    if (title && title.trim()) {
      pendingInitialTitle = title.trim();
      const currentTitleEl = document.getElementById('current-session-title');
      if (currentTitleEl) {
        currentTitleEl.textContent = `📝 ${pendingInitialTitle}`;
      }
      showToast(`새 대화 제목이 "${pendingInitialTitle}"(으)로 예약되었습니다.`);
    }
  }

  const currentSessionTitleEl = document.getElementById('current-session-title');
  if (currentSessionTitleEl) {
    currentSessionTitleEl.addEventListener('click', () => {
      if (window.SessionManagerDashboard?.isOpen()) return;
      if (currentSession) {
        renameSession(currentSession, null);
      } else {
        promptNewConversationTitle();
      }
    });
    currentSessionTitleEl.style.cursor = 'pointer';
    currentSessionTitleEl.title = '클릭하여 세션 이름 변경';
  }

  fetchSessions().then(() => {
    const saved = localStorage.getItem('active_session');
    let restored = false;
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && (parsed.cid || parsed.name)) {
          selectSession(parsed);
          restored = true;
        }
      } catch (e) {}
    }
    if (!restored) {
      showWelcomeDashboard();
    }
  });

})();
