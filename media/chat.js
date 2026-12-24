
const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : { postMessage: () => {} };
if (isBrowser) {
  window.vscode = vscode;
}

const messagesContainer = isBrowser ? document.getElementById('messages-container') : null;
const emptyState = isBrowser ? document.getElementById('empty-state') : null;
const composerInput = isBrowser ? document.getElementById('composer-input') : null;
const enterToggle = isBrowser ? document.getElementById('enter-send-toggle') : null;
const btnSend = isBrowser ? document.getElementById('btn-send') : null;
const btnClear = isBrowser ? document.getElementById('btn-clear') : null;
const btnSync = isBrowser ? document.getElementById('btn-sync') : null;
const btnCopy = isBrowser ? document.getElementById('btn-copy') : null;
const btnCopyCid = isBrowser ? document.getElementById('btn-copy-cid') : null;

const tabChat = isBrowser ? document.getElementById('tab-chat') : null;
const tabTerm = isBrowser ? document.getElementById('tab-term') : null;
const viewChat = isBrowser ? document.getElementById('view-chat') : null;
const viewTerm = isBrowser ? document.getElementById('view-term') : null;

let currentSession = null;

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

function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function cleanUserMessageText(raw) {
  if (!raw) return '';
  let text = String(raw);
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) {
    text = reqMatch[1];
  }
  text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  text = text.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '');
  text = text.replace(/<[^>]+>/g, '');
  return text.trim();
}

function parseMarkdownAlerts(text, alertBlocks) {
  const alertRegex = /^>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\r?\n((?:^>[ \t]?.*(?:\r?\n|$))*)/gim;

  return text.replace(alertRegex, (match, type, body) => {
    const rawLines = body.split(/\r?\n/).map(line => line.replace(/^>[ \t]?/, '')).join('\n').trim();
    const alertType = type.toUpperCase();
    const id = `__ALERT_BLOCK_${alertBlocks.length}__`;
    alertBlocks.push({ type: alertType, raw: rawLines });
    return `\n\n${id}\n\n`;
  });
}

function parseMarkdownBlockquotes(text, quoteBlocks) {
  const bqRegex = /((?:^>[ \t]?.*(?:\r?\n|$))+)/gm;
  return text.replace(bqRegex, (match) => {
    const lines = match.split(/\r?\n/).map(line => line.replace(/^>[ \t]?/, '')).join('\n').trim();
    if (!lines) return '';
    const id = `__QUOTE_BLOCK_${quoteBlocks.length}__`;
    quoteBlocks.push(lines);
    return `\n\n${id}\n\n`;
  });
}

// agy v1.5.32: CommonMark 링크 title("..." / '...' / (...))이 목적지에 섞이지 않게 분리.
// 입력은 escapeHtml을 거친 텍스트라 구분자가 &quot; / &#039; / &lt; &gt; 형태다.
// 꺾쇠 목적지(공백 포함 경로), 균형 괄호, 이스케이프된 대괄호도 처리한다.
// agy v1.6.0: 마크다운 이미지 file:// 원격 호스트·제어문자 차단.
// 입력은 escapeHtml을 거친 텍스트다. 로컬 file 이미지는 링크로, 차단은 alt 텍스트만 남긴다.
function replaceMarkdownImages(escapedText) {
  const imageRegex = /!\[((?:\\.|[^\]\\])*)\]\(\s*(?:&lt;(.+?)&gt;|((?:\\.|[^()\s]|\([^()\s]*\))+))(?:\s+(?:&quot;.+?&quot;|&#039;.+?&#039;|\([^)]*\)))?\s*\)/g;
  return escapedText.replace(imageRegex, (match, label, angleHref, bareHref) => {
    const href = (angleHref || bareHref || '').replace(/\\([()\[\]])/g, '$1');
    const decoded = href.replace(/&amp;/g, '&');
    if (/[\u0000-\u001f\u007f]/.test(decoded) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(decoded)
        || /^(?:javascript|vbscript):/i.test(decoded.trim())) {
      return `<span class="chat-image-blocked">${label}</span>`;
    }
    const fileHost = decoded.match(/^file:\/\/([^/]*)/i);
    if (fileHost) {
      const host = fileHost[1].toLowerCase();
      if (host !== '' && host !== 'localhost') return `<span class="chat-image-blocked">${label}</span>`;
      return `<a href="${href}" class="chat-link" data-url="${href}">${label || '이미지'}</a>`;
    }
    if (/^file:/i.test(decoded)) {
      return `<a href="${href}" class="chat-link" data-url="${href}">${label || '이미지'}</a>`;
    }
    // agy v1.6.1: 비루프백 http:// 평문 이미지는 차단한다.
    if (/^http:\/\//i.test(decoded.trim()) && !isLoopbackChatHost(chatUrlHost(decoded))) {
      return `<span class="chat-image-blocked">${label}</span>`;
    }
    return `<img class="chat-image" src="${encodeChatMarkdownHref(href)}" alt="${label}" loading="lazy" />`;
  });
}

// agy v1.6.1: 링크·이미지 목적지 검증용 호스트 판정 (mobile.js와 같은 기준).
function chatUrlHost(raw) {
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
function isLoopbackChatHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost')
    || /^127(?:\.\d{1,3}){3}$/.test(h)
    || h === '0.0.0.0' || h === '::1' || h === '::';
}
// agy v1.6.2: 공백·비ASCII 문자가 든 마크다운 링크/이미지 목적지를
// 퍼센트 인코딩해 Remote Control Web UI에서도 깨지지 않게 한다.
// 기존 %XX와 HTML 엔터티(&amp; 등)는 그대로 둔다.
function encodeChatMarkdownHref(href) {
  return String(href || '').replace(/%[0-9A-Fa-f]{2}|[\s<>"`^\\{|}\u007f-\u{10FFFF}]/gu,
    (m) => (m.startsWith('%') ? m : encodeURIComponent(m)));
}
function classifyChatLinkHref(href) {
  const raw = String(href || '').trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(raw)) return 'blocked';
  const fileHost = raw.match(/^file:\/\/([^/]*)/i);
  if (fileHost) {
    const host = fileHost[1].toLowerCase();
    return (host === '' || host === 'localhost') ? 'file' : 'blocked';
  }
  if (/^file:/i.test(raw) || raw.startsWith('/home/') || raw.startsWith('/tmp/')) return 'file';
  if (/^(?:#|\/|\.\/|\.\.\/|\?)/.test(raw)) return 'internal';
  if (/^mailto:/i.test(raw)) return 'external';
  if (/^(?:https?:)?\/\//i.test(raw)) {
    return isLoopbackChatHost(chatUrlHost(raw)) ? 'blocked' : 'external';
  }
  return 'blocked';
}

function replaceMarkdownLinks(escapedText) {
  const linkRegex = /\[((?:\\.|[^\]\\])+)\]\(\s*(?:&lt;(.+?)&gt;|((?:\\.|[^()\s]|\([^()\s]*\))+))(?:\s+(?:&quot;(.+?)&quot;|&#039;(.+?)&#039;|\(([^)\n]*)\)))?\s*\)/g;
  return escapedText.replace(linkRegex, (match, label, angleHref, bareHref, dqTitle, sqTitle, parenTitle) => {
    const href = (angleHref || bareHref || '').replace(/\\([()\[\]])/g, '$1');
    const title = dqTitle || sqTitle || parenTitle || '';
    const cleanLabel = label.replace(/\\([\[\]])/g, '$1');
    // agy v1.6.1: 위험 스킴·루프백 링크는 클릭 불가로 두고, 목적지를 title로 보여준다.
    const titleAttr = ` title="${title || href}"`;
    const linkKind = classifyChatLinkHref(href.replace(/&amp;/g, '&'));
    if (linkKind === 'blocked') {
      return `<span class="chat-link-blocked"${titleAttr}>${cleanLabel}</span>`;
    }
    // 로컬 파일 경로는 여는 쪽이 원본 경로를 필요로 하므로 인코딩하지 않는다.
    const outHref = linkKind === 'file' ? href : encodeChatMarkdownHref(href);
    return `<a href="${outHref}" class="chat-link" data-url="${outHref}"${titleAttr}>${cleanLabel}</a>`;
  });
}

// agy v1.5.32: 스트리밍 표 가로 흔들림 완화. 헤더·완성 행 기준 열 너비를
// 5% 단위로 양자화(히스테리시스)한 colgroup을 만든다.
function tableColgroupHtml(headerCols, rowsData) {
  const weights = headerCols.map((h, i) => {
    let maxLen = String(h || '').length;
    for (const row of rowsData) maxLen = Math.max(maxLen, String(row[i] || '').length);
    return Math.min(40, Math.max(4, maxLen));
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const cols = weights.map(w => {
    const pct = Math.max(10, Math.round((w / total) * 100 / 5) * 5);
    return `<col width="${pct}%">`;
  }).join('');
  return `<colgroup>${cols}</colgroup>`;
}

function parseMarkdownTables(text, tableBlocks) {
  const tableRegex = /((?:^[ \t]*\|.+?\|[ \t]*\r?\n)+(?:^[ \t]*\|[\s\-:|]+?\|[ \t]*\r?\n)(?:^[ \t]*\|.+?\|[ \t]*(?:\r?\n|$))+)/gm;

  return text.replace(tableRegex, (match) => {
    const rawLines = match.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (rawLines.length < 2) return match;

    const parseRow = (line) => {
      let trimmed = line.replace(/^\||\|$/g, '');
      return trimmed.split('|').map(c => c.trim());
    };

    const headerCols = parseRow(rawLines[0]);
    const alignRow = parseRow(rawLines[1]);

    const isValidSep = alignRow.every(c => /^:?-+:?$/.test(c));
    if (!isValidSep) return match;

    const rowsData = [];
    for (let r = 2; r < rawLines.length; r++) {
      rowsData.push(parseRow(rawLines[r]));
    }

    const alignments = alignRow.map((c, colIdx) => {
      if (c.startsWith(':') && c.endsWith(':')) return 'center';
      if (c.endsWith(':')) return 'right';
      const colVals = rowsData.map(r => r[colIdx] || '');
      const maxLen = Math.max(0, ...colVals.map(v => v.length));
      const hasNarrative = colVals.some(v => v.includes(',') || v.length > 22);
      if (!hasNarrative && maxLen > 0 && maxLen <= 22) {
        return 'center';
      }
      return 'left';
    });

    const formatCell = (str) => {
      let s = escapeHtml(str);
      // Unescape <br> or <br/> so line breaks inside cells render as actual HTML line breaks!
      s = s.replace(/&lt;br\s*\/?&gt;/gi, '<br/>');
      s = s.replace(/`([^`]+)`/g, '<code class="code-pill">$1</code>');
      s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/(?<!\*)\*([^\*\n]+)\*(?!\*)/g, '<em>$1</em>');
      s = replaceMarkdownImages(s);
      s = replaceMarkdownLinks(s);
      return s;
    };

    let html = '<div class="table-container"><table class="chat-table">' + tableColgroupHtml(headerCols, rowsData) + '<thead><tr>';
    for (let c = 0; c < headerCols.length; c++) {
      const align = alignments[c] || 'left';
      html += `<th style="text-align:${align};">${formatCell(headerCols[c])}</th>`;
    }
    html += '</tr></thead><tbody>';

    for (let r = 0; r < rowsData.length; r++) {
      const cols = rowsData[r];
      html += '<tr>';
      for (let c = 0; c < headerCols.length; c++) {
        const align = alignments[c] || 'left';
        const val = cols[c] !== undefined ? cols[c] : '';
        html += `<td style="text-align:${align};">${formatCell(val)}</td>`;
      }
      html += '</tr>';
    }

    html += '</tbody></table></div>';
    const id = `__TABLE_BLOCK_${tableBlocks.length}__`;
    tableBlocks.push(html);
    return `\n\n${id}\n\n`;
  });
}

function renderMarkdown(rawText) {
  if (!rawText) return '';

  // 1. Extract code blocks
  const codeBlocks = [];
  let text = rawText.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (match, lang, code) => {
    const id = `__CODE_BLOCK_${codeBlocks.length}__`;
    // agy v1.6.1: 코드 블록 앞뒤·연속 빈 줄을 보존한다(말미 개행 1개만 제거).
    codeBlocks.push({ lang: lang || 'text', code: escapeHtml(code.replace(/\n$/, '')) });
    return `\n\n${id}\n\n`;
  });

  // 1-1. Extract Math expressions ($$...$$ and $...$)
  const mathBlocks = [];
  // Block math: $$ ... $$
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (m, expr) => {
    const id = `__MATH_BLOCK_${mathBlocks.length}__`;
    mathBlocks.push(`<div class="math-block">${renderMathExpression(expr, true)}</div>`);
    return `\n\n${id}\n\n`;
  });
  // Inline math: $ ... $ (exclude bare currency amounts like $10 or $50.00)
  text = text.replace(/(?<!\$)\$(?!\$)([^\$\n]+?)(?<!\$)\$(?!\$)/g, (m, expr) => {
    const trimmed = expr.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return m;
    // agy v1.6.1: 셸 변수·URL/경로 패턴은 수식으로 오인하지 않는다(mobile.js와 같은 가드).
    if (/^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z0-9_\-\.]+)+$/.test(trimmed)) return m;
    if (/^[A-Za-z_][A-Za-z0-9_]*:[0-9]+(?:\/[A-Za-z0-9_\-\.]+)*$/.test(trimmed)) return m;
    if (expr.includes('://') || (expr.includes('/') && !expr.includes('\\'))) return m;
    const id = `__MATH_BLOCK_${mathBlocks.length}__`;
    mathBlocks.push(renderMathExpression(trimmed, false));
    return id;
  });
  text = replaceLatexSymbols(text);

  // 2. Extract GitHub Alerts (> [!TIP])
  const alertBlocks = [];
  text = parseMarkdownAlerts(text, alertBlocks);

  // 3. Extract standard blockquotes (> quote)
  const quoteBlocks = [];
  text = parseMarkdownBlockquotes(text, quoteBlocks);

  // 4. Extract markdown tables
  const tableBlocks = [];
  text = parseMarkdownTables(text, tableBlocks);

  // 5. Escape HTML on remaining text
  text = escapeHtml(text);

  // 6. Headings
  text = text.replace(/^### (.*$)/gim, '<h3 class="chat-h3">$1</h3>');
  text = text.replace(/^## (.*$)/gim, '<h2 class="chat-h2">$1</h2>');
  text = text.replace(/^# (.*$)/gim, '<h1 class="chat-h1">$1</h1>');

  // 7. Dividers
  text = text.replace(/^(?:---|[*]{3}|_{3})\s*$/gim, '<hr class="chat-divider" />');

  // 8. Links & pills (이미지 먼저: ![alt](url)이 링크로 새지 않게)
  text = replaceMarkdownImages(text);
  text = replaceMarkdownLinks(text);
  text = text.replace(/`([^`]+)`/g, '<code class="code-pill">$1</code>');

  // 9. Bullet lists
  text = text.replace(/^\s*[-*]\s+(.*)$/gim, '<li class="chat-li">$1</li>');
  text = text.replace(/(<li class="chat-li">[\s\S]*?<\/li>)/gim, '<ul class="chat-ul">$1</ul>');
  text = text.replace(/<\/ul>\s*<ul class="chat-ul">/gim, '');

  // 10. Bold & Italic (agy v1.6.0: 단일 물결표는 리터럴, ~~취소선~~만 인정)
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(?<!\*)\*([^\*\n]+)\*(?!\*)/g, '<em>$1</em>');

  // 11. Paragraph handling
  const blocks = text.split(/\n\n+/).map(b => b.trim()).filter(Boolean);
  const processed = blocks.map(b => {
    if (/^(?:<h[1-3]|<hr|<ul|__ALERT_BLOCK_|__QUOTE_BLOCK_|__TABLE_BLOCK_|__CODE_BLOCK_)/.test(b)) {
      return b;
    }
    return '<p class="chat-p">' + b.replace(/\n/g, '<br/>') + '</p>';
  });
  text = processed.join('\n');

  // 12. Restore Alert Blocks (Antigravity Style)
  for (let i = 0; i < alertBlocks.length; i++) {
    const { type, raw } = alertBlocks[i];
    const typeClass = type.toLowerCase();
    const renderedBody = renderMarkdown(raw);
    const alertHtml = `
      <div class="chat-alert alert-${typeClass}">
        <div class="alert-type">${type}</div>
        <div class="alert-content">${renderedBody}</div>
      </div>`;
    text = text.replace(`__ALERT_BLOCK_${i}__`, alertHtml);
  }

  // 13. Restore Standard Blockquotes (Enclosed Callout Card)
  for (let i = 0; i < quoteBlocks.length; i++) {
    const raw = quoteBlocks[i];
    const renderedBody = renderMarkdown(raw);
    const bqHtml = `<blockquote class="chat-quote">${renderedBody}</blockquote>`;
    text = text.replace(`__QUOTE_BLOCK_${i}__`, bqHtml);
  }

  // 14. Restore Tables
  for (let i = 0; i < tableBlocks.length; i++) {
    text = text.replace(`__TABLE_BLOCK_${i}__`, tableBlocks[i]);
  }

  // 15. Restore Code Blocks
  for (let i = 0; i < codeBlocks.length; i++) {
    const { lang, code } = codeBlocks[i];
    const blockHtml = `
      <div class="code-block-wrap">
        <div class="code-block-header">
          <span class="code-lang">${lang}</span>
          <button class="copy-code-btn" type="button">복사</button>
        </div>
        <pre><code class="language-${lang}">${code}</code></pre>
      </div>`;
    text = text.replace(`__CODE_BLOCK_${i}__`, blockHtml);
  }

  // 16. Restore Math Blocks
  for (let i = 0; i < mathBlocks.length; i++) {
    text = text.replace(new RegExp(`__MATH_BLOCK_${i}__`, 'g'), () => mathBlocks[i]);
  }

  return text;
}

function formatDuration(sec) {
  if (sec >= 180) {
    const m = Math.round(sec / 60);
    return `${m}m`;
  }
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  return `${sec}s`;
}

function formatToolStep(tc) {
  const isFailed = tc.status === 'ERROR' || tc.status === 'FAILED';
  const args = tc.args || {};
  const toolName = tc.name || tc.tool_name || 'tool';

  if (toolName === 'view_file' && args.AbsolutePath) {
    const pathStr = String(args.AbsolutePath).replace(/["']/g, '');
    const filename = pathStr.split('/').pop() || 'file';
    const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
    let lineRange = '';
    if (args.StartLine && args.EndLine) {
      lineRange = `#L${args.StartLine}-${args.EndLine}`;
    } else if (args.StartLine) {
      lineRange = `#L${args.StartLine}`;
    }
    return {
      type: 'analyzed',
      ext,
      filename,
      lineRange,
      args,
      isFailed
    };
  }

  let label = tc.label || tc.toolSummary || tc.toolAction;
  if (!label) {
    if (toolName === 'run_command' && args.CommandLine) {
      label = 'Run command: ' + String(args.CommandLine).slice(0, 50).replace(/["']/g, '');
    } else {
      label = toolName;
    }
  }

  return {
    type: 'tool_action',
    label,
    args,
    isFailed
  };
}

function renderSubStepHtml(step) {
  if (step.type === 'analyzed') {
    return `
      <details class="sub-step-indicator ${step.isFailed ? 'failed' : ''}">
        <summary class="sub-step-summary">
          <span class="sub-step-label">
            Analyzed <span class="file-ext-badge ext-${escapeHtml(step.ext)}">${escapeHtml(step.ext.toUpperCase())}</span>
            <span class="analyzed-filename">${escapeHtml(step.filename)}</span>
            <span class="analyzed-range">${escapeHtml(step.lineRange)}</span>
          </span>
          <span class="step-chevron">›</span>
        </summary>
        <div class="sub-step-body"><pre><code>${escapeHtml(JSON.stringify(step.args, null, 2))}</code></pre></div>
      </details>`;
  } else if (step.type === 'tool_action') {
    const argsDisplay = typeof step.args === 'object' ? JSON.stringify(step.args, null, 2) : String(step.args || '');
    return `
      <details class="sub-step-indicator ${step.isFailed ? 'failed' : ''}">
        <summary class="sub-step-summary">
          <span class="sub-step-label">${escapeHtml(step.label)}</span>
          ${step.isFailed ? '<span class="step-status-failed">실패</span>' : ''}
          <span class="step-chevron">›</span>
        </summary>
        <div class="sub-step-body"><pre><code>${escapeHtml(argsDisplay)}</code></pre></div>
      </details>`;
  } else if (step.type === 'thought') {
    return `
      <details class="sub-step-indicator thinking">
        <summary class="sub-step-summary">
          <span class="sub-step-label">Thought for ${escapeHtml(step.duration)}</span>
          <span class="step-chevron">›</span>
        </summary>
        <div class="sub-step-body thinking-body">${escapeHtml(step.thinking).replace(/\n/g, '<br/>')}</div>
      </details>`;
  }
  return '';
}

function groupConsecutiveTurns(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return [];

  const partitions = [];
  let currentGroup = null;

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    if (t.role === 'user') {
      if (currentGroup) partitions.push(currentGroup);
      partitions.push({ role: 'user', turn: t });
      currentGroup = null;
    } else {
      if (!currentGroup) {
        currentGroup = { role: 'assistant', turns: [] };
      }
      currentGroup.turns.push(t);
    }
  }
  if (currentGroup) partitions.push(currentGroup);

  const result = [];

  for (let pIdx = 0; pIdx < partitions.length; pIdx++) {
    const p = partitions[pIdx];
    if (p.role === 'user') {
      result.push(p.turn);
      continue;
    }

    const assistantTurns = p.turns;
    const isLastPartition = (pIdx === partitions.length - 1);

    const steps = [];
    let finalContent = null;
    let interimNotes = [];
    let questionData = null;
    let questionTurnIndex = null;
    let startTime = null;
    let endTime = null;

    for (let i = 0; i < assistantTurns.length; i++) {
      const at = assistantTurns[i];
      if (at.questionData) {
        questionData = at.questionData;
        questionTurnIndex = at.index;
      }
      const ts = at.timestamp || at.createdAt;
      if (ts) {
        const d = new Date(ts);
        if (!isNaN(d.getTime())) {
          if (!startTime) startTime = d;
          endTime = d;
        }
      }

      if (at.thinking && at.thinking.trim().length > 0) {
        const sec = Math.max(2, Math.round(at.thinking.length / 125));
        steps.push({
          type: 'thought',
          duration: `${sec}s`,
          durationSec: sec,
          thinking: at.thinking
        });
      }

      if (Array.isArray(at.toolCalls) && at.toolCalls.length > 0) {
        for (const tc of at.toolCalls) {
          steps.push(formatToolStep(tc));
        }
      }

      // agy v1.6.3: 오류 턴은 본문이 없어도 최신 오류 메시지를 보여주고,
      // 일반적인 'turn failed'는 구체적인 오류로 바꾼다.
      const rawContent = (at.content && at.content.trim().length > 0)
        ? at.content
        : (at.isError ? (at.errorMessage || at.shortError || '') : '');
      const errorDetail = String(at.shortError || '').trim();
      const turnContent = (/^turn failed\.?$/i.test(String(rawContent).trim()) && errorDetail)
        ? errorDetail : String(rawContent || "");
      if (turnContent && turnContent.trim().length > 0) {
        if (i === assistantTurns.length - 1) {
          finalContent = turnContent;
        } else {
          interimNotes.push(turnContent);
        }
      }
    }

    let durationSec = 0;
    if (startTime && endTime) {
      durationSec = Math.max(0, Math.round((endTime.getTime() - startTime.getTime()) / 1000));
    }
    if (durationSec <= 0) {
      const toolCount = steps.filter(s => s.type !== 'thought').length;
      durationSec = Math.max(6, toolCount * 7);
    }
    const durationFormatted = formatDuration(durationSec);

    const hasCompletedAnswer = !!finalContent;
    const isWorking = !hasCompletedAnswer && isLastPartition;

    const assistantResult = {
      role: 'assistant',
      index: assistantTurns[0] ? assistantTurns[0].index : 0,
      isWorking,
      items: []
    };

    if (isWorking) {
      // STATE B: Active / In progress (동작 중 - Image 1)
      for (const step of steps) {
        assistantResult.items.push(step);
      }
      // agy v1.6.3: 사고+답글 뒤에 도구 호출이 이어져도 중간 답글과
      // 대기 중 질문이 도구 그룹에 병합되며 사라지지 않게 유지한다.
      for (const note of interimNotes) {
        assistantResult.items.push({ type: 'interim', content: note });
      }
      if (questionData) {
        assistantResult.items.push({
          type: 'question',
          questionData: questionData,
          turnIndex: questionTurnIndex
        });
      }
      assistantResult.items.push({ type: 'working_indicator' });
    } else {
      // STATE A: Completed / Answered (답변 완료 시 - Image 3)
      if (steps.length > 0) {
        const hasTools = steps.some(s => s.type !== 'thought');
        if (hasTools) {
          assistantResult.items.push({
            type: 'worked_group',
            duration: durationFormatted,
            steps: steps
          });
        } else {
          // agy v1.6.3: Thought for 합계는 사고 단계만 합산한다.
          // 답글/도구 단계 시간이나 0·음수 구간이 합계를 부풀리거나 줄이지 않는다.
          const thoughtSec = steps
            .filter(s => s.type === 'thought')
            .reduce((sum, s) => sum + Math.max(0, s.durationSec || 0), 0);
          assistantResult.items.push({
            type: 'thought_group',
            duration: formatDuration(thoughtSec),
            thinking: steps.map(s => s.thinking).filter(Boolean).join('\n\n')
          });
        }
      }

      for (const note of interimNotes) {
        assistantResult.items.push({
          type: 'interim',
          content: note
        });
      }

      if (finalContent) {
        assistantResult.items.push({
          type: 'content',
          content: finalContent
        });
      }

      if (questionData) {
        assistantResult.items.push({
          type: 'question',
          questionData: questionData,
          turnIndex: questionTurnIndex
        });
      }
    }

    result.push(assistantResult);
  }

  return result;
}

// agy v1.6.4: 단일 질문·단일 선택 클릭은 즉시 제출, 복수 선택은 토글만,
// 직접 입력(Other)과 다중 질문, 텍스트 드래그 선택은 제출하지 않는다.
function shouldAutoSubmitQuestionClick({ questionCount, isMulti, isOther, selectionText } = {}) {
  return questionCount === 1 && !isMulti && !isOther && !String(selectionText || '');
}

function renderQuestionCardHtml(qData, turnIndex) {
  if (!qData || !Array.isArray(qData.questions) || qData.questions.length === 0) return '';
  const isPending = !!qData.isPending;
  const qCount = qData.questions.length;

  // agy v1.6.2: 관련 질문은 한 카드에 묶어 한 번에 제출한다(mobile.js와 동일).
  // 이전에는 질문마다 카드가 따로 생겨 제출 시 한 건만 전송되고 나머지가 유실됐다.
  const sectionsHtml = qData.questions.map((q, qIdx) => {
    const isMulti = !!q.is_multi_select;
    const inputType = isMulti ? 'checkbox' : 'radio';
    const inputName = `ide_q_${turnIndex || 'latest'}_${qIdx}`;

    const optionsHtml = (q.options || []).map((opt, optIdx) => {
      const optText = typeof opt === 'object' && opt !== null ? (opt.text || '') : String(opt);
      const optId = typeof opt === 'object' && opt !== null ? String(opt.id || optIdx + 1) : String(optIdx + 1);
      const isRec = optText.includes('(Recommended)');
      const cleanOpt = optText.replace(/^\(Recommended\)\s*/i, '').trim();
      const isChecked = isPending && (isRec || optIdx === 0);

      return `
        <label class="question-option-item ${isRec ? 'recommended' : ''}">
          <input type="${inputType}" name="${inputName}" value="${escapeHtml(optText)}" data-opt-id="${escapeHtml(optId)}" ${isChecked ? 'checked' : ''} ${!isPending ? 'disabled' : ''}>
          <div class="option-content">
            <span class="option-num">${optIdx + 1}</span>
            <div class="option-text-wrap">
              ${isRec ? '<span class="question-rec-badge">Recommended</span>' : ''}
              <span class="option-text">${escapeHtml(cleanOpt)}</span>
            </div>
          </div>
        </label>`;
    }).join('');

    const otherHtml = `
        <label class="question-option-item other-option">
          <input type="${inputType}" name="${inputName}" value="__OTHER__" data-opt-id="__OTHER__" ${!isPending ? 'disabled' : ''}>
          <div class="option-content">
            <span class="option-num">${(q.options || []).length + 1}</span>
            <div class="option-text-wrap">
              <span class="option-text">기타 (직접 입력)</span>
            </div>
          </div>
        </label>
        <input type="text" class="question-other-input" placeholder="답변을 직접 입력하세요..." ${!isPending ? 'disabled' : ''}>`;

    return `
      <div class="question-section" data-q-idx="${qIdx}" data-question-text="${escapeHtml(q.question)}" data-multi="${isMulti ? 'true' : 'false'}">
        ${qCount > 1 ? `<div class="question-sub-title"><span class="question-sub-num">Q${qIdx + 1}.</span> <span class="question-sub-text">${escapeHtml(q.question)}</span>${isMulti ? ' <span class="question-multi-badge">복수 선택 가능</span>' : ''}</div>` : (isMulti ? '<div class="question-multi-badge">복수 선택 가능</div>' : '')}
        <div class="question-options-list">
          ${optionsHtml}
          ${otherHtml}
        </div>
      </div>`;
  }).join('');

  const mainTitle = qCount > 1 ? `질문 (${qCount}개)` : (qData.questions[0]?.question || '질문');
  return `
      <div class="question-card ${isPending ? 'pending' : 'answered'}" data-turn-index="${turnIndex || ''}" data-questions-count="${qCount}">
        <div class="question-card-header">
          <div class="question-header-left">
            <span class="question-badge-icon">💬</span>
            <span class="question-title">${escapeHtml(mainTitle)}</span>
          </div>
          ${isPending ? '<span class="question-status-badge">선택 필요</span>' : '<span class="question-status-badge done">완료</span>'}
        </div>
        <div class="question-sections-wrap">
          ${sectionsHtml}
        </div>
        ${isPending ? `
          <div class="question-card-footer">
            <button type="button" class="question-btn-skip">Skip</button>
            <button type="button" class="question-btn-submit">
              <span>Submit</span>
            </button>
          </div>
        ` : ''}
      </div>`;
}

// agy v1.6.3: 전체 재렌더링이 진행 중 질문 카드의 선택과 직접 입력을
// 지우지 않게 보존한다. 키에 턴·질문 문구를 넣어 프롬프트가 바뀌면
// 낡은 상태가 새 카드로 넘어가지 않는다.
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
    card.querySelectorAll('.question-section').forEach(sec => {
      const key = `${turnIndex}|${sec.getAttribute('data-q-idx') || ''}|${sec.getAttribute('data-question-text') || ''}`;
      const saved = state.get(key);
      if (!saved) return;
      sec.querySelectorAll('input[type="radio"], input[type="checkbox"]').forEach(inp => {
        inp.checked = saved.checked.includes(inp.getAttribute('data-opt-id') || inp.value);
      });
      const other = sec.querySelector('.question-other-input');
      if (other) other.value = saved.other;
    });
  });
}

function renderTurn(turn) {
  if (turn.role === 'user') {
    const cleanContent = cleanUserMessageText(turn.content);
    if (!cleanContent) return null;

    if (typeof document === 'undefined') {
      return `<div class="turn-item user"><div class="user-bubble"><div class="user-content">${escapeHtml(cleanContent).replace(/\n/g, '<br/>')}</div></div></div>`;
    }

    const div = document.createElement('div');
    div.className = 'turn-item user';
    div.innerHTML = `<div class="user-bubble"><div class="user-content">${escapeHtml(cleanContent).replace(/\n/g, '<br/>')}</div></div>`;
    return div;
  }

  // Assistant turn
  const normalized = turn.items ? turn : (groupConsecutiveTurns([turn])[0] || turn);
  if (!normalized || !normalized.items || normalized.items.length === 0) {
    return null;
  }

  let inner = '';

  for (const item of normalized.items) {
    if (item.type === 'worked_group') {
      inner += `
        <details class="step-indicator worked-group">
          <summary class="step-summary">
            <span class="step-label">Worked for ${escapeHtml(item.duration)}</span>
            <span class="step-chevron">›</span>
          </summary>
          <div class="step-body worked-steps-list">
            ${item.steps.map(renderSubStepHtml).join('')}
          </div>
        </details>`;
    } else if (item.type === 'thought_group') {
      inner += `
        <details class="step-indicator thinking">
          <summary class="step-summary">
            <span class="step-label">Thought for ${escapeHtml(item.duration)}</span>
            <span class="step-chevron">›</span>
          </summary>
          <div class="step-body thinking-body">${escapeHtml(item.thinking).replace(/\n/g, '<br/>')}</div>
        </details>`;
    } else if (item.type === 'working_indicator') {
      inner += `
        <div class="working-indicator">
          <span class="working-spinner"></span>
          <span>Working</span>
        </div>`;
    } else if (item.type === 'interim') {
      inner += `<div class="assistant-interim-text">${escapeHtml(item.content)}</div>`;
    } else if (item.type === 'content') {
      inner += `<div class="markdown-body">${renderMarkdown(item.content)}</div>`;
    } else if (item.type === 'question') {
      inner += renderQuestionCardHtml(item.questionData, item.turnIndex);
    } else {
      inner += renderSubStepHtml(item);
    }
  }

  if (typeof document === 'undefined') {
    return `<div class="turn-item assistant">${inner}</div>`;
  }

  const div = document.createElement('div');
  div.className = 'turn-item assistant';
  div.innerHTML = inner;
  return div;
}

function scrollToBottom() {
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function doSend() {
  const text = composerInput.value.trim();
  if (!text) return;

  const userDiv = renderTurn({ role: 'user', content: text });
  if (userDiv) {
    messagesContainer.appendChild(userDiv);
    scrollToBottom();
  }

  const existingPending = document.getElementById('turn-pending-indicator');
  if (existingPending) existingPending.remove();

  const pendingDiv = document.createElement('div');
  pendingDiv.id = 'turn-pending-indicator';
  pendingDiv.className = 'turn-item assistant';
  pendingDiv.innerHTML = '<div class="working-indicator"><span class="working-spinner"></span> <span>Working</span></div>';
  messagesContainer.appendChild(pendingDiv);
  scrollToBottom();

  const sessionSelect = document.getElementById('session-select');
  const target = sessionSelect ? sessionSelect.value : null;

  vscode.postMessage({
    command: 'sendPrompt',
    text: text,
    target: target
  });

  composerInput.value = '';
}

if (btnSend) btnSend.onclick = doSend;
if (btnClear) btnClear.onclick = () => { composerInput.value = ''; };

if (composerInput) {
  composerInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (enterToggle && enterToggle.checked) {
        if (!e.shiftKey) {
          e.preventDefault();
          doSend();
        }
      } else {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          doSend();
        }
      }
    }
  });
}

const tabNativeTerm = isBrowser ? document.getElementById('tab-native-term') : null;
const viewNativeTerm = isBrowser ? document.getElementById('view-native-term') : null;
const btnOpenPanelTerm = isBrowser ? document.getElementById('btn-open-panel-term') : null;
const btnOpenEditorTerm = isBrowser ? document.getElementById('btn-open-editor-term') : null;

if (tabChat && tabTerm) {
  tabChat.onclick = () => {
    tabChat.classList.add('active');
    tabTerm.classList.remove('active');
    if (tabNativeTerm) tabNativeTerm.classList.remove('active');
    viewChat.classList.add('active');
    viewTerm.classList.remove('active');
    if (viewNativeTerm) viewNativeTerm.classList.remove('active');
    vscode.postMessage({ command: 'termDeactivate' });
  };

  tabTerm.onclick = () => {
    tabTerm.classList.add('active');
    tabChat.classList.remove('active');
    if (tabNativeTerm) tabNativeTerm.classList.remove('active');
    viewTerm.classList.add('active');
    viewChat.classList.remove('active');
    if (viewNativeTerm) viewNativeTerm.classList.remove('active');
    vscode.postMessage({ command: 'termActivate' });
  };

  if (tabNativeTerm) {
    tabNativeTerm.onclick = () => {
      tabNativeTerm.classList.add('active');
      tabChat.classList.remove('active');
      tabTerm.classList.remove('active');
      if (viewNativeTerm) viewNativeTerm.classList.add('active');
      viewChat.classList.remove('active');
      viewTerm.classList.remove('active');
      vscode.postMessage({ command: 'termActivate' });
      const nativeInput = isBrowser ? document.getElementById('native-term-cmd-input') : null;
      if (nativeInput) nativeInput.focus();
    };
  }
}

if (btnOpenPanelTerm) {
  btnOpenPanelTerm.onclick = () => {
    vscode.postMessage({ command: 'openNativeTerminal', location: 'panel' });
  };
}

if (btnOpenEditorTerm) {
  btnOpenEditorTerm.onclick = () => {
    vscode.postMessage({ command: 'openNativeTerminal', location: 'editor' });
  };
}

if (btnSync) {
  btnSync.onclick = () => {
    vscode.postMessage({ command: 'syncTurns' });
  };
}

if (btnCopyCid) {
  btnCopyCid.onclick = () => {
    const cid = (currentSession && currentSession.cid) ? currentSession.cid : '';
    if (cid) {
      vscode.postMessage({ command: 'copySessionId', cid: cid });
      const original = btnCopyCid.textContent;
      btnCopyCid.textContent = '✓';
      setTimeout(() => { btnCopyCid.textContent = original; }, 1500);
    }
  };
}

if (btnCopy) {
  btnCopy.onclick = () => {
    let fullText = '';
    const turns = messagesContainer.querySelectorAll('.turn-item');
    turns.forEach(t => {
      const isUser = t.classList.contains('user');
      fullText += `### ${isUser ? 'User' : 'Assistant'}\n${t.innerText}\n\n`;
    });
    navigator.clipboard.writeText(fullText.trim());
    const original = btnCopy.textContent;
    btnCopy.textContent = '✓';
    setTimeout(() => { btnCopy.textContent = original; }, 1500);
  };
}

// Global click delegation for links and copy buttons
if (isBrowser) {
  document.addEventListener('click', (e) => {
    const link = e.target.closest('.chat-link');
    if (link) {
      e.preventDefault();
      const url = link.getAttribute('data-url') || link.getAttribute('href');
      if (url && window.vscode) {
        window.vscode.postMessage({ command: 'openLink', url });
      }
      return;
    }

    const copyBtn = e.target.closest('.copy-code-btn');
    if (copyBtn) {
      const wrap = copyBtn.closest('.code-block-wrap');
      if (wrap) {
        const codeEl = wrap.querySelector('code');
        if (codeEl) {
          // agy v1.6.1: innerText의 연속 빈 줄 축소를 피해 textContent로 복사한다.
          navigator.clipboard.writeText((codeEl.textContent || '').replace(/\n$/, ''));
          const original = copyBtn.textContent;
          copyBtn.textContent = '✓ 복사됨';
          setTimeout(() => { copyBtn.textContent = original; }, 1500);
        }
      }
      return;
    }

    // agy v1.6.4: ask_question 단일 선택 클릭 즉시 제출 (mobile.js와 동일 규칙)
    const optionItem = e.target.closest('.question-option-item');
    if (optionItem) {
      const card = optionItem.closest('.question-card.pending');
      const input = optionItem.querySelector('input');
      // label 클릭의 합성 input 클릭에서만 판단해 체크 상태가 확정된 뒤 제출한다.
      if (card && input && e.target === input && !input.disabled) {
        const section = optionItem.closest('.question-section');
        if (shouldAutoSubmitQuestionClick({
          questionCount: card.querySelectorAll('.question-section').length,
          isMulti: section?.getAttribute('data-multi') === 'true' || input.type === 'checkbox',
          isOther: input.value === '__OTHER__',
          selectionText: String(window.getSelection?.() || '')
        }) && !card.dataset.autoSubmitted) {
          card.dataset.autoSubmitted = '1';
          card.querySelector('.question-btn-submit')?.click();
          return;
        }
      }
    }

    const submitBtn = e.target.closest('.question-btn-submit');
    if (submitBtn) {
      const card = submitBtn.closest('.question-card');
      if (!card) return;
      const turnIndex = Number(card.getAttribute('data-turn-index')) || null;
      // agy v1.6.2: 묶인 질문 전체를 한 번에 제출한다.
      const responses = Array.from(card.querySelectorAll('.question-section')).map(sec => {
        const checkedInputs = Array.from(sec.querySelectorAll('input:checked'));
        const otherChecked = checkedInputs.some(input => input.getAttribute('data-opt-id') === '__OTHER__');
        const otherInput = sec.querySelector('.question-other-input');
        return {
          question: sec.getAttribute('data-question-text') || '',
          selectedOptionIds: checkedInputs.map(input => input.getAttribute('data-opt-id')).filter(id => id && id !== '__OTHER__'),
          writeInResponse: otherChecked && otherInput ? otherInput.value.trim() : '',
          skipped: false
        };
      });

      if (window.vscode) {
        window.vscode.postMessage({
          command: 'respondQuestion',
          stepIndex: turnIndex,
          responses: responses,
          cancelled: false
        });
      }
      submitBtn.disabled = true;
      submitBtn.innerText = '전송 중...';
      return;
    }

    const skipBtn = e.target.closest('.question-btn-skip');
    if (skipBtn) {
      const card = skipBtn.closest('.question-card');
      if (!card) return;
      const turnIndex = Number(card.getAttribute('data-turn-index')) || null;
      const responses = Array.from(card.querySelectorAll('.question-section')).map(sec => ({
        question: sec.getAttribute('data-question-text') || '',
        selectedOptionIds: [],
        writeInResponse: '',
        skipped: true
      }));

      if (window.vscode) {
        window.vscode.postMessage({
          command: 'respondQuestion',
          stepIndex: turnIndex,
          responses: responses,
          cancelled: false
        });
      }
      skipBtn.disabled = true;
      skipBtn.innerText = '건너뛰는 중...';
      return;
    }
  });

  // Seamless Reverse Infinite Scroll (스크롤 업 시 자동 추가 로딩, 화면 리프레시 없음)
  let hasEarlierTurns = false;
  let isLoadingEarlier = false;

  messagesContainer.addEventListener('scroll', () => {
    if (messagesContainer.scrollTop < 120 && hasEarlierTurns && !isLoadingEarlier) {
      isLoadingEarlier = true;
      const loader = document.getElementById('loading-earlier-indicator');
      if (loader) loader.style.display = 'flex';
      vscode.postMessage({ command: 'loadMoreTurns' });
    }
  });

  function applyTurns(msg, isInitial) {
    currentSession = msg.session;
    hasEarlierTurns = !!msg.hasEarlier;
    isLoadingEarlier = false;

    const isNearBottom = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 120;
    const pendingQuestionState = capturePendingQuestionState(messagesContainer);
    messagesContainer.innerHTML = '';

    if (!msg.turns || msg.turns.length === 0) {
      messagesContainer.innerHTML = '<div class="empty-state">대화 기록이 없습니다. 첫 메시지를 전송해 보세요!</div>';
      return;
    }

    if (hasEarlierTurns) {
      const topBar = document.createElement('div');
      topBar.id = 'loading-earlier-indicator';
      topBar.className = 'loading-earlier-bar';
      topBar.innerHTML = '<span class="working-spinner"></span> 과거 대화 불러오는 중...';
      messagesContainer.appendChild(topBar);
    }

    const groupedTurns = groupConsecutiveTurns(msg.turns);
    for (const t of groupedTurns) {
      const el = renderTurn(t);
      if (el) messagesContainer.appendChild(el);
    }
    restorePendingQuestionState(messagesContainer, pendingQuestionState);

    if (isInitial || isNearBottom) {
      scrollToBottom();
    }
  }

  function applyMoreTurns(msg) {
    hasEarlierTurns = !!msg.hasEarlier;
    isLoadingEarlier = false;

    const loader = document.getElementById('loading-earlier-indicator');
    if (loader) loader.style.display = 'none';

    const prevScrollHeight = messagesContainer.scrollHeight;
    const prevScrollTop = messagesContainer.scrollTop;

    const pendingQuestionState = capturePendingQuestionState(messagesContainer);
    messagesContainer.innerHTML = '';

    if (hasEarlierTurns) {
      const topBar = document.createElement('div');
      topBar.id = 'loading-earlier-indicator';
      topBar.className = 'loading-earlier-bar';
      topBar.innerHTML = '<span class="working-spinner"></span> 과거 대화 불러오는 중...';
      messagesContainer.appendChild(topBar);
    }

    const groupedTurns = groupConsecutiveTurns(msg.turns);
    for (const t of groupedTurns) {
      const el = renderTurn(t);
      if (el) messagesContainer.appendChild(el);
    }
    restorePendingQuestionState(messagesContainer, pendingQuestionState);

    // Anchor-preserved seamless scroll: keep viewport completely stationary!
    const heightDiff = messagesContainer.scrollHeight - prevScrollHeight;
    messagesContainer.scrollTop = prevScrollTop + heightDiff;
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'initTurns') {
      applyTurns(msg, true);
    } else if (msg.type === 'updateTurns') {
      applyTurns(msg, false);
    } else if (msg.type === 'moreTurnsLoaded') {
      applyMoreTurns(msg);
    }
  });

  vscode.postMessage({ command: 'ready' });
  vscode.postMessage({ command: 'syncTurns' });
}

if (typeof module !== 'undefined') {
  module.exports = {
    escapeHtml,
    cleanUserMessageText,
    parseMarkdownTables,
    renderMarkdown,
    renderQuestionCardHtml,
    shouldAutoSubmitQuestionClick,
    capturePendingQuestionState,
    restorePendingQuestionState,
    renderTurn,
    formatDuration,
    formatToolStep,
    renderSubStepHtml,
    groupConsecutiveTurns,
    renderMathExpression,
    replaceLatexSymbols
  };
}
