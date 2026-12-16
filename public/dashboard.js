(function () {
  'use strict';

  const POLL_INTERVAL_MS = 4000;
  let pollTimer = null;
  let isDashboardOpen = false;
  let autoRefreshEnabled = true;
  let currentRange = '24h';
  let sessionFilter = 'all';
  let sessionSort = 'recent';
  let sessionSearch = '';
  let weeklyGroupFilter = 'all';
  let weeklyBreakdownOpen = true;
  let lastPayload = null;
  let isFetching = false;
  let shellMounted = false;
  let onNavigateHome = null;
  let onSelectSessionId = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTokens(n) {
    const val = Number(n || 0);
    if (val >= 1e9) return (val / 1e9).toFixed(2) + 'B';
    if (val >= 1e6) return (val / 1e6).toFixed(1) + 'M';
    if (val >= 1e3) return (val / 1e3).toFixed(1) + 'K';
    return String(Math.round(val));
  }

  function formatTimeKst(isoOrEpoch) {
    if (!isoOrEpoch) return '-';
    try {
      const d = typeof isoOrEpoch === 'number'
        ? new Date(isoOrEpoch * 1000)
        : new Date(isoOrEpoch);
      if (Number.isNaN(d.getTime())) return String(isoOrEpoch);
      return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } catch (e) {
      return '-';
    }
  }

  function formatShortTime(epochSec) {
    const d = new Date(Number(epochSec) * 1000);
    return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function pctClass(pct, invertHighIsGood) {
    const v = Number(pct || 0);
    if (invertHighIsGood) {
      if (v >= 40) return 'ok';
      if (v >= 15) return 'warn';
      return 'err';
    }
    if (v >= 90) return 'err';
    if (v >= 70) return 'warn';
    return 'ok';
  }

  function renderLineChartSvg(seriesList, emptyMsg) {
    const valid = seriesList.some((s) => s.points && s.points.length >= 2);
    if (!valid) {
      return `<div style="height:150px;display:flex;align-items:center;justify-content:center;color:var(--text-secondary);font-size:12px;">${escapeHtml(emptyMsg || '이력 데이터 수집 중 (60초마다 자동 기록)')}</div>`;
    }
    const w = 520;
    const h = 150;
    const padL = 36;
    const padR = 10;
    const padT = 10;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    let minTs = Infinity;
    let maxTs = -Infinity;
    let maxVal = 1;
    for (const s of seriesList) {
      for (const pt of s.points) {
        if (pt.ts < minTs) minTs = pt.ts;
        if (pt.ts > maxTs) maxTs = pt.ts;
        if (pt.val > maxVal) maxVal = pt.val;
      }
    }
    if (seriesList[0] && seriesList[0].fixedMax != null) {
      maxVal = seriesList[0].fixedMax;
    }
    const spanTs = Math.max(1, maxTs - minTs);

    const gridLines = [0, 0.5, 1].map((frac) => {
      const y = (padT + plotH * (1 - frac)).toFixed(1);
      const labelVal = seriesList[0]?.formatVal ? seriesList[0].formatVal(maxVal * frac) : Math.round(maxVal * frac);
      return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>` +
             `<text x="${padL - 4}" y="${Number(y) + 3}" fill="#9aa0a6" font-size="9.5" text-anchor="end">${escapeHtml(labelVal)}</text>`;
    }).join('');

    const paths = seriesList.map((s) => {
      if (!s.points || s.points.length === 0) return '';
      const d = s.points.map((pt, idx) => {
        const x = padL + ((pt.ts - minTs) / spanTs) * plotW;
        const y = padT + (1 - Math.min(1, Math.max(0, pt.val / maxVal))) * plotH;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join('');

    const xLabels = `
      <text x="${padL}" y="${h - 4}" fill="#9aa0a6" font-size="9.5" text-anchor="start">${escapeHtml(formatShortTime(minTs))}</text>
      <text x="${w - padR}" y="${h - 4}" fill="#9aa0a6" font-size="9.5" text-anchor="end">${escapeHtml(formatShortTime(maxTs))}</text>
    `;

    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet">${gridLines}${paths}${xLabels}</svg>`;
  }

  function renderWeeklyBreakdownHtml(paidWeeklyBreakdown) {
    const bd = paidWeeklyBreakdown || {};
    const groups = bd.groups || {};
    const allItems = Array.isArray(bd.sessions) ? bd.sessions : [];
    const items = weeklyGroupFilter === 'all'
      ? allItems
      : allItems.filter((item) => item.modelGroup === weeklyGroupFilter);

    const gGem = groups.gemini || { usedPct: 0 };
    const gCla = groups.claude_gpt || { usedPct: 0 };

    const groupTabs = [
      ['all', `전체 (${allItems.length})`],
      ['gemini', `Gemini (${gGem.usedPct || 0}% 소모)`],
      ['claude_gpt', `Claude·GPT (${gCla.usedPct || 0}% 소모)`],
    ].map(([k, label]) =>
      `<button type="button" class="dash-seg-btn ${weeklyGroupFilter === k ? 'active' : ''}" data-weekly-group="${k}">${escapeHtml(label)}</button>`
    ).join('');

    const rows = items.slice(0, 20).map((item, idx) => {
      const pct = Number(item.estQuotaPct || 0);
      const barWidth = Math.min(100, Math.max(2, pct));
      const cls = pct >= 30 ? 'err' : (pct >= 10 ? 'warn' : 'info');
      const gLabel = item.modelGroup === 'claude_gpt' ? 'Claude·GPT' : 'Gemini';
      return `
        <tr class="dash-session-row ${item.clickable ? 'clickable' : ''}" data-weekly-cid="${escapeHtml(item.id)}" data-clickable="${item.clickable ? '1' : '0'}">
          <td><strong>#${idx + 1}</strong></td>
          <td><div class="dash-session-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div></td>
          <td><span class="dash-badge dash-badge-info">${escapeHtml(gLabel)}</span> <span style="font-size:11px;color:var(--text-secondary);">${escapeHtml(item.model)}</span></td>
          <td style="min-width:130px;">
            <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:3px;">
              <strong>${pct.toFixed(1)}%p</strong>
              <span style="color:var(--text-secondary);">주간 추정</span>
            </div>
            <div class="dash-progress-bar"><div class="dash-progress-fill dash-fill-${cls}" style="width:${barWidth}%"></div></div>
          </td>
          <td>
            <div><strong>${formatTokens(item.weeklyTotalTokens)}</strong></div>
            <div style="font-size:10.5px;color:var(--text-secondary);">In ${formatTokens(item.weeklyInputTokens)} · Out ${formatTokens(item.weeklyOutputTokens)}</div>
          </td>
        </tr>
      `;
    }).join('');

    return `
      <details id="dash-weekly-details" class="dash-weekly-details" ${weeklyBreakdownOpen ? 'open' : ''}>
        <summary class="dash-weekly-summary">
          <span>🔥 유료 모델 주간 쿼터 소모 세션 순위 (소모량순)</span>
          <span class="dash-badge dash-badge-info">${items.length}개 세션</span>
        </summary>
        <div class="dash-weekly-body">
          <div class="dash-toolbar" style="margin-bottom:8px;">
            <div class="dash-segmented">${groupTabs}</div>
            <span style="font-size:11px;color:var(--text-secondary);">주간 윈도우(resetTime - 7일) 내 실측 토큰 비중 기반 추정 기여도(%p)</span>
          </div>
          <div class="dash-table-wrap">
            <table class="dash-table">
              <thead>
                <tr><th>순위</th><th>세션</th><th>모델 / 그룹</th><th>추정 쿼터 소모</th><th>주간 소모 토큰</th></tr>
              </thead>
              <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);padding:14px;">현재 주간 윈도우 내 유료 모델 소모 세션이 없습니다.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </details>
    `;
  }

  function renderFreeLlmHtml(freeLlm, quotas, paidWeeklyBreakdown) {
    const providers = (freeLlm && freeLlm.providers) || [];
    const casual = (freeLlm && freeLlm.casualQuota) || { used: 0, limit: 10, remaining: 10, date: '-' };
    const enabled = !!(freeLlm && freeLlm.enabled);

    const statusBadge = (st) => {
      if (st === 'ready') return '<span class="dash-badge dash-badge-ok">정상</span>';
      if (st === 'rate_limited') return '<span class="dash-badge dash-badge-warn">429 제한</span>';
      if (st === 'unconfigured') return '<span class="dash-badge dash-badge-muted">키 없음</span>';
      return '<span class="dash-badge dash-badge-err">오류</span>';
    };

    const sourceBadge = (src) => {
      if (src === 'measured') return '<span class="dash-badge dash-badge-info">실측</span>';
      if (src === 'header_cached') return '<span class="dash-badge dash-badge-info">헤더</span>';
      return '<span class="dash-badge dash-badge-muted">로컬추정</span>';
    };

    const providerCards = providers.map((p) => {
      const remPct = Number(p.remainingPct != null ? p.remainingPct : 0);
      const cls = pctClass(remPct, true);
      let remText = `${remPct}%`;
      if (p.sourceType === 'measured' && p.limitTotal != null && p.remainingLimit != null) {
        remText = `${p.remainingLimit} / ${p.limitTotal} (${remPct}%)`;
      } else if (p.sourceType === 'header_cached' && p.rateLimit) {
        const rr = p.rateLimit.remainingRequests;
        const lr = p.rateLimit.limitRequests;
        if (rr != null && lr != null) remText = `${rr}/${lr} req`;
      } else {
        remText = `~${Math.max(0, p.estimatedDailyLimit - p.callsToday)}/${p.estimatedDailyLimit} (${remPct}%)`;
      }

      return `
        <div class="dash-subcard">
          <div class="dash-subcard-head">
            <div>
              <div class="dash-subcard-title">${escapeHtml(p.name)}</div>
              <div class="dash-subcard-model">${escapeHtml(p.model)}</div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;">
              ${statusBadge(p.status)}
              ${sourceBadge(p.sourceType)}
            </div>
          </div>
          <div class="dash-progress-bar">
            <div class="dash-progress-fill dash-fill-${cls}" style="width:${Math.min(100, Math.max(0, remPct))}%"></div>
          </div>
          <div class="dash-metric-row"><span>잔여량</span><strong>${escapeHtml(remText)}</strong></div>
          <div class="dash-metric-row"><span>금일 사용</span><strong>${p.callsToday}회 · ${formatTokens(p.tokensToday)} tok</strong></div>
          ${p.rateLimit && p.rateLimit.resetRequests ? `<div class="dash-metric-row"><span>리셋</span><span>${escapeHtml(p.rateLimit.resetRequests)}</span></div>` : ''}
        </div>
      `;
    }).join('');

    const casualUsedPct = Math.min(100, Math.round((casual.used / Math.max(1, casual.limit)) * 100));
    const casualCls = pctClass(100 - casualUsedPct, true);

    const paidQuotaHtml = (Array.isArray(quotas) && quotas.length > 0)
      ? quotas.map((g) => {
          const buckets = g.buckets || (g.quotaInfo ? [g.quotaInfo] : []);
          const bucketLine = buckets.map((b) => {
            if (typeof b.remainingFraction === 'number') {
              const label = b.window === 'five_hour' ? '5h' : (b.window === 'weekly' ? '주간' : (b.displayName || ''));
              return `${label ? label + ' ' : ''}${Math.round(b.remainingFraction * 100)}%`;
            }
            if (b.remainingAmount != null) return `${b.remainingAmount}건`;
            return '정보 없음';
          }).join(' · ') || '정보 없음';
          const first = buckets[0] || {};
          const frac = typeof first.remainingFraction === 'number' ? Math.round(first.remainingFraction * 100) : null;
          const label = g.label || g.displayName || g.modelId || 'Model';
          const pct = frac != null ? frac : 0;
          return `
            <div class="dash-pill-item">
              <div class="dash-pill-main">
                <div class="dash-pill-name">${escapeHtml(label)}</div>
                <div class="dash-progress-bar" style="margin-top:4px;">
                  <div class="dash-progress-fill dash-fill-${pctClass(pct, true)}" style="width:${pct}%"></div>
                </div>
              </div>
              <strong style="font-size:11px;">${escapeHtml(bucketLine)}</strong>
            </div>
          `;
        }).join('')
      : '<div style="font-size:12px;color:var(--text-secondary);">유료 모델 쿼터 브릿지 미연결 또는 정보 없음</div>';

    return `
      <div class="dash-card">
        <div class="dash-card-header">
          <div class="dash-card-title">
            🆓 무료 LLM 사용량 &amp; 잔여량 + 유료 쿼터
            <span class="dash-badge ${enabled ? 'dash-badge-ok' : 'dash-badge-muted'}">USE_FREE_LLM: ${enabled ? 'ON' : 'OFF'}</span>
          </div>
          <span style="font-size:11.5px;color:var(--text-secondary);">폴백 순서: Gemini → Groq → OpenRouter → NVIDIA NIM</span>
        </div>
        <div class="dash-free-llm-grid">${providerCards}</div>
        <div class="dash-subcard" style="padding:10px 12px;">
          <div class="dash-metric-row">
            <span>💬 카카오 자비스 일반 대화 일일 쿼터 (${escapeHtml(casual.date)})</span>
            <strong>${casual.used} / ${casual.limit}회 (잔여 ${casual.remaining}회)</strong>
          </div>
          <div class="dash-progress-bar">
            <div class="dash-progress-fill dash-fill-${casualCls}" style="width:${100 - casualUsedPct}%"></div>
          </div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;font-weight:600;">⚡ Antigravity 유료 모델 쿼터</div>
          <div class="dash-pill-grid">${paidQuotaHtml}</div>
          ${renderWeeklyBreakdownHtml(paidWeeklyBreakdown)}
        </div>
      </div>
    `;
  }


  function formatDurationMs(ms) {
    const v = Number(ms || 0);
    if (!v) return '0s';
    if (v < 1000) return `${Math.round(v)}ms`;
    return `${(v / 1000).toFixed(1)}s`;
  }

  function renderFreeLlmRoutingHtml(routing) {
    const r = routing || {};
    const total = Number(r.total || 0);
    const rangeLabel = escapeHtml(r.range || currentRange);
    if (!total) {
      return `
        <div class="dash-card dash-routing-card">
          <div class="dash-card-header">
            <div class="dash-card-title">🧭 무료 LLM 실행 경로 <span class="dash-badge dash-badge-muted">${rangeLabel}</span></div>
          </div>
          <div class="dash-routing-empty">데이터 없음</div>
        </div>
      `;
    }
    const bucketRows = (obj, labelFn) => Object.entries(obj || {})
      .sort((a, b) => Number((b[1] || {}).total ?? (b[1] || {}).attempts ?? 0) - Number((a[1] || {}).total ?? (a[1] || {}).attempts ?? 0))
      .map(([name, v]) => `
        <div class="dash-routing-bucket">
          <span class="dash-routing-bucket-name" title="${escapeHtml(name)}">${escapeHtml(labelFn ? labelFn(name, v) : name)}</span>
          <strong>${Number(v.total ?? v.attempts ?? 0)}건</strong>
          <span>성공 ${Number(v.success || 0)} · 실패/폴백 ${Number(v.fallback ?? v.failure ?? 0)}${v.fallbackRatePct != null ? ` (${Number(v.fallbackRatePct).toFixed(1)}%)` : ''}</span>
          <span>평균 ${formatDurationMs(v.avgDurationMs)}</span>
        </div>
      `).join('') || '<div class="dash-routing-empty">데이터 없음</div>';

    const reasonText = Object.entries(r.byFallbackReason || {})
      .map(([k, v]) => `${k} ${v}건`).join(' · ') || '-';
    const cf = r.changedFiles || {};
    const recentRows = (Array.isArray(r.recent) ? r.recent : []).slice(0, 20).map((item) => {
      const attempts = (Array.isArray(item.attempts) ? item.attempts : []).map((a) =>
        `${a.engine || '-'}${a.approvalMode ? `/${a.approvalMode}` : ''} ${a.ok ? '성공' : `실패(${a.reason || '-'})`} ${formatDurationMs(a.durationMs)}`
      ).join(' → ') || '-';
      const icf = item.changedFiles || {};
      const cfNames = [...(icf.created || []), ...(icf.modified || []), ...(icf.deleted || [])];
      const cfText = `+${Number(icf.createdCount || 0)} ~${Number(icf.modifiedCount || 0)} -${Number(icf.deletedCount || 0)}`;
      const statusBadge = item.fallback
        ? `<span class="dash-badge dash-badge-warn">폴백${item.fallbackReason ? ` · ${escapeHtml(item.fallbackReason)}` : ''}</span>`
        : '<span class="dash-badge dash-badge-ok">성공</span>';
      return `
        <tr>
          <td>${escapeHtml(formatTimeKst(item.timestamp))}</td>
          <td><span class="dash-badge dash-badge-info">${escapeHtml(item.classification || '-')}</span></td>
          <td>${statusBadge}</td>
          <td class="dash-routing-attempts" title="${escapeHtml(attempts)}">${escapeHtml(attempts)}</td>
          <td>${escapeHtml(item.approvalMode || '-')}</td>
          <td>${formatDurationMs(item.durationMs)}</td>
          <td class="dash-routing-files" title="${escapeHtml(cfNames.join(', '))}">${escapeHtml(cfText)}${cfNames.length ? `<div class="dash-routing-files-names">${escapeHtml(cfNames.slice(0, 3).join(', '))}${cfNames.length > 3 ? ' 외' : ''}</div>` : ''}</td>
        </tr>
      `;
    }).join('');

    return `
      <div class="dash-card dash-routing-card">
        <div class="dash-card-header">
          <div class="dash-card-title">🧭 무료 LLM 실행 경로 <span class="dash-badge dash-badge-info">${rangeLabel}</span></div>
          <span style="font-size:11.5px;color:var(--text-secondary);">폴백 사유: ${escapeHtml(reasonText)}</span>
        </div>
        <div class="dash-routing-summary">
          <div class="dash-subcard"><div class="dash-metric-row"><span>전체</span><strong>${total}건</strong></div>
            <div class="dash-metric-row"><span>성공 / 폴백</span><strong>${Number(r.success || 0)} / ${Number(r.fallback || 0)}</strong></div></div>
          <div class="dash-subcard"><div class="dash-metric-row"><span>폴백률</span><strong>${Number(r.fallbackRatePct || 0).toFixed(1)}%</strong></div>
            <div class="dash-progress-bar"><div class="dash-progress-fill dash-fill-${Number(r.fallbackRatePct || 0) >= 50 ? 'err' : (Number(r.fallbackRatePct || 0) > 0 ? 'warn' : 'ok')}" style="width:${Math.min(100, Math.max(0, Number(r.fallbackRatePct || 0)))}%"></div></div></div>
          <div class="dash-subcard"><div class="dash-metric-row"><span>평균 소요</span><strong>${formatDurationMs(r.avgDurationMs)}</strong></div>
            <div class="dash-metric-row"><span>최대 소요</span><strong>${formatDurationMs(r.maxDurationMs)}</strong></div></div>
          <div class="dash-subcard"><div class="dash-metric-row"><span>변경 파일</span><strong>+${Number(cf.created || 0)} ~${Number(cf.modified || 0)} -${Number(cf.deleted || 0)}</strong></div>
            <div class="dash-metric-row"><span>최근 표시</span><strong>${Math.min(20, (r.recent || []).length)}건</strong></div></div>
        </div>
        <div class="dash-routing-buckets">
          <div><div class="dash-routing-bucket-title">분류별</div>${bucketRows(r.byClassification)}</div>
          <div><div class="dash-routing-bucket-title">엔진별 시도</div>${bucketRows(r.byEngine, (name, v) => {
            const models = Object.keys(v.models || {});
            return models.length ? `${name} (${models.join(', ')})` : name;
          })}</div>
          <div><div class="dash-routing-bucket-title">approvalMode별 시도</div>${bucketRows(r.byApprovalMode)}</div>
        </div>
        <div class="dash-table-wrap dash-routing-table-wrap">
          <table class="dash-table dash-routing-table">
            <thead><tr><th>시각</th><th>분류</th><th>결과</th><th>엔진 시도</th><th>approvalMode</th><th>소요</th><th>변경 파일</th></tr></thead>
            <tbody>${recentRows || '<tr><td colspan="7" class="dash-routing-empty">데이터 없음</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function getFilteredSessions(sessions) {
    let list = Array.isArray(sessions) ? sessions.slice() : [];
    if (sessionFilter !== 'all') {
      list = list.filter((s) => s.source === sessionFilter);
    }
    if (sessionSearch.trim()) {
      const q = sessionSearch.trim().toLowerCase();
      list = list.filter((s) =>
        (s.title || '').toLowerCase().includes(q) ||
        (s.id || '').toLowerCase().includes(q) ||
        (s.model || '').toLowerCase().includes(q)
      );
    }
    if (sessionSort === 'tokens') {
      list.sort((a, b) => (b.inputTokens + b.cacheReadTokens + b.outputTokens) - (a.inputTokens + a.cacheReadTokens + a.outputTokens));
    } else if (sessionSort === 'context') {
      list.sort((a, b) => (b.contextTokens || 0) - (a.contextTokens || 0));
    } else if (sessionSort === 'memory') {
      list.sort((a, b) => ((b.rssMb || 0) + (b.diskMb || 0)) - ((a.rssMb || 0) + (a.diskMb || 0)));
    }
    return list;
  }

  function updateSessionsTableOnly(sessions) {
    const tbody = document.getElementById('dash-sessions-tbody-slot');
    const countBadge = document.getElementById('dash-sessions-count-badge');
    if (!tbody) return;
    const list = getFilteredSessions(sessions);
    if (countBadge) countBadge.textContent = `${list.length}개`;

    tbody.innerHTML = list.slice(0, 40).map((s) => {
      const totalTok = (s.inputTokens || 0) + (s.cacheReadTokens || 0) + (s.outputTokens || 0);
      const ctxLimit = Math.max(1, s.contextLimit || 200000);
      const ctxPct = Math.min(100, Math.round(((s.contextTokens || 0) / ctxLimit) * 100));
      const ctxCls = pctClass(ctxPct, false);
      const stBadge = s.status === 'running'
        ? '<span class="dash-badge dash-badge-ok">실행중</span>'
        : '<span class="dash-badge dash-badge-muted">대기</span>';
      return `
        <tr class="dash-session-row ${s.clickable ? 'clickable' : ''}" data-cid="${escapeHtml(s.id)}" data-clickable="${s.clickable ? '1' : '0'}">
          <td>${stBadge}</td>
          <td><span class="dash-badge dash-badge-info">${escapeHtml(s.source)}</span></td>
          <td><div class="dash-session-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div></td>
          <td>${escapeHtml(s.model)}</td>
          <td>
            <div><strong>${formatTokens(totalTok)}</strong></div>
            <div style="font-size:10.5px;color:var(--text-secondary);">In ${formatTokens(s.inputTokens)} · Out ${formatTokens(s.outputTokens)}</div>
          </td>
          <td style="min-width:125px;">
            <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;">
              <span>${formatTokens(s.contextTokens)}</span>
              <span>${ctxPct}%</span>
            </div>
            <div class="dash-progress-bar"><div class="dash-progress-fill dash-fill-${ctxCls}" style="width:${ctxPct}%"></div></div>
          </td>
          <td>
            <div>${s.rssMb ? s.rssMb + ' MB' : '-'}</div>
            <div style="font-size:10.5px;color:var(--text-secondary);">파일 ${s.diskMb} MB</div>
          </td>
        </tr>
      `;
    }).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--text-secondary);padding:18px;">일치하는 세션이 없습니다.</td></tr>';
  }

  function ensureShellMounted(view) {
    if (shellMounted && view.querySelector('#dash-sessions-tbody-slot')) return;

    const rangeBtns = ['1h', '6h', '24h'].map((r) =>
      `<button type="button" class="dash-seg-btn ${currentRange === r ? 'active' : ''}" data-range="${r}">${r}</button>`
    ).join('');

    const filterBtns = [
      ['all', '전체'],
      ['agy', 'agy'],
      ['family', '가족'],
      ['claude', 'Claude'],
      ['codex', 'Codex'],
      ['gemini_cli', 'Gemini CLI'],
      ['opencode', 'OpenCode'],
    ].map(([k, label]) =>
      `<button type="button" class="dash-seg-btn ${sessionFilter === k ? 'active' : ''}" data-sess-filter="${k}">${label}</button>`
    ).join('');

    view.innerHTML = `
      <div class="dash-topbar">
        <div class="dash-topbar-left">
          <button id="btn-dash-back" type="button" class="dash-btn">← 홈으로</button>
          <span class="dash-title">📊 N100 통합 관제 대시보드</span>
        </div>
        <div class="dash-topbar-right">
          <div class="dash-segmented" id="dash-range-group">${rangeBtns}</div>
          <button id="btn-dash-autopoll" type="button" class="dash-btn ${autoRefreshEnabled ? 'active' : ''}">자동갱신(4s): ${autoRefreshEnabled ? 'ON' : 'OFF'}</button>
          <button id="btn-dash-refresh" type="button" class="dash-btn">⟳ 새로고침</button>
          <span id="dash-updated-meta" class="dash-updated-meta">갱신: -</span>
        </div>
      </div>

      <div id="dash-errors-slot"></div>
      <div id="dash-kpi-slot" class="dash-kpi-grid"></div>
      <div id="dash-charts-slot" class="dash-grid-2"></div>
      <div id="dash-freellm-slot"></div>
      <div id="dash-freellm-routing-slot"></div>

      <div class="dash-card">
        <div class="dash-card-header">
          <div class="dash-card-title">🧠 전체 세션 토큰 · 컨텍스트 · 메모리 점유 <span id="dash-sessions-count-badge" class="dash-badge dash-badge-muted">0개</span></div>
          <div class="dash-toolbar" id="dash-sessions-toolbar">
            <div class="dash-segmented" id="dash-sess-filter-group">${filterBtns}</div>
            <select id="dash-session-sort" class="dash-select" aria-label="세션 정렬">
              <option value="recent">최근 활동순</option>
              <option value="tokens">누적 토큰순</option>
              <option value="context">컨텍스트순</option>
              <option value="memory">메모리/용량순</option>
            </select>
            <input id="dash-session-search" class="dash-input" type="text" placeholder="세션/모델 검색..." autocomplete="off">
          </div>
        </div>
        <div class="dash-table-wrap">
          <table class="dash-table">
            <thead>
              <tr>
                <th>상태</th><th>소스</th><th>세션</th><th>모델</th><th>누적 토큰</th><th>컨텍스트</th><th>RSS / 파일</th>
              </tr>
            </thead>
            <tbody id="dash-sessions-tbody-slot"></tbody>
          </table>
        </div>
      </div>

      <div id="dash-infra-slot" class="dash-grid-2"></div>
    `;

    shellMounted = true;

    view.querySelector('#btn-dash-back')?.addEventListener('click', () => {
      closeDashboard();
      if (typeof onNavigateHome === 'function') onNavigateHome();
    });

    view.querySelector('#btn-dash-autopoll')?.addEventListener('click', (e) => {
      autoRefreshEnabled = !autoRefreshEnabled;
      e.currentTarget.classList.toggle('active', autoRefreshEnabled);
      e.currentTarget.textContent = `자동갱신(4s): ${autoRefreshEnabled ? 'ON' : 'OFF'}`;
      restartPollTimer();
    });

    view.querySelector('#btn-dash-refresh')?.addEventListener('click', () => forceRefresh());

    view.querySelectorAll('#dash-range-group [data-range]').forEach((btn) => {
      btn.addEventListener('click', () => {
        currentRange = btn.getAttribute('data-range') || '24h';
        view.querySelectorAll('#dash-range-group [data-range]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-range') === currentRange)
        );
        fetchDashboard();
      });
    });

    view.querySelectorAll('#dash-sess-filter-group [data-sess-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sessionFilter = btn.getAttribute('data-sess-filter') || 'all';
        view.querySelectorAll('#dash-sess-filter-group [data-sess-filter]').forEach((b) =>
          b.classList.toggle('active', b.getAttribute('data-sess-filter') === sessionFilter)
        );
        if (lastPayload) updateSessionsTableOnly(lastPayload.sessions);
      });
    });

    const sortEl = view.querySelector('#dash-session-sort');
    if (sortEl) {
      sortEl.value = sessionSort;
      sortEl.addEventListener('change', (e) => {
        sessionSort = e.target.value;
        if (lastPayload) updateSessionsTableOnly(lastPayload.sessions);
      });
    }

    const searchEl = view.querySelector('#dash-session-search');
    if (searchEl) {
      searchEl.value = sessionSearch;
      searchEl.addEventListener('input', (e) => {
        sessionSearch = e.target.value;
        if (lastPayload) updateSessionsTableOnly(lastPayload.sessions);
      });
    }

    const tbody = view.querySelector('#dash-sessions-tbody-slot');
    if (tbody) {
      tbody.addEventListener('click', (e) => {
        const row = e.target.closest('.dash-session-row[data-clickable="1"]');
        if (!row) return;
        const cid = row.getAttribute('data-cid');
        if (cid && typeof onSelectSessionId === 'function') {
          closeDashboard();
          onSelectSessionId(cid);
        }
      });
    }

    const freeSlot = view.querySelector('#dash-freellm-slot');
    if (freeSlot) {
      freeSlot.addEventListener('click', (e) => {
        const grpBtn = e.target.closest('[data-weekly-group]');
        if (grpBtn) {
          weeklyGroupFilter = grpBtn.getAttribute('data-weekly-group') || 'all';
          if (lastPayload) {
            const integ = lastPayload.integrations || {};
            freeSlot.innerHTML = renderFreeLlmHtml(integ.freeLlm, integ.quotas, integ.paidWeeklyBreakdown);
          }
          return;
        }
        const row = e.target.closest('.dash-session-row[data-weekly-cid][data-clickable="1"]');
        if (row) {
          const cid = row.getAttribute('data-weekly-cid');
          if (cid && typeof onSelectSessionId === 'function') {
            closeDashboard();
            onSelectSessionId(cid);
          }
        }
      });
      freeSlot.addEventListener('toggle', (e) => {
        if (e.target && e.target.id === 'dash-weekly-details') {
          weeklyBreakdownOpen = !!e.target.open;
        }
      }, true);
    }
  }

  function render(data) {
    const view = document.getElementById('dashboard-view');
    if (!view) return;
    lastPayload = data;
    ensureShellMounted(view);

    const k = data.kpis || {};
    const sys = data.system || {};
    const integ = data.integrations || {};
    const hist = data.history || {};
    const memPct = k.memTotalMb ? Math.round((k.memUsedMb / k.memTotalMb) * 100) : 0;
    const totalAllTokens = (k.totalInputTokens || 0) + (k.totalCacheReadTokens || 0) + (k.totalOutputTokens || 0);

    const metaEl = document.getElementById('dash-updated-meta');
    if (metaEl) metaEl.textContent = `갱신: ${formatTimeKst(data.generatedAt)}`;

    const errSlot = document.getElementById('dash-errors-slot');
    if (errSlot) {
      errSlot.innerHTML = (Array.isArray(data.errors) && data.errors.length > 0)
        ? `<div class="dash-error-banner">⚠️ 일부 수집 항목 주의: ${data.errors.map((e) => `${escapeHtml(e.section)}(${escapeHtml(e.message)})`).join(' · ')}</div>`
        : '';
    }

    const kpiSlot = document.getElementById('dash-kpi-slot');
    if (kpiSlot) {
      kpiSlot.innerHTML = `
        <div class="dash-kpi-card">
          <div class="dash-kpi-label"><span>활성 / 전체 세션</span><span>🤖</span></div>
          <div class="dash-kpi-value">${k.activeSessions || 0} / ${k.totalSessions || 0}</div>
          <div class="dash-kpi-sub">agy · 가족 · Claude · Codex · Gemini CLI · OpenCode</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label"><span>누적 세션 토큰</span><span>🔢</span></div>
          <div class="dash-kpi-value">${formatTokens(totalAllTokens)}</div>
          <div class="dash-kpi-sub">In ${formatTokens(k.totalInputTokens)} · Out ${formatTokens(k.totalOutputTokens)}</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label"><span>N100 CPU · 온도</span><span>🌡️</span></div>
          <div class="dash-kpi-value">${k.cpuPct ?? 0}% · ${k.tempC != null ? `${k.tempC}°C` : '-'}</div>
          <div class="dash-kpi-sub">Load ${(sys.loadAvg || [0, 0, 0]).join(' / ')}</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label"><span>메모리 (RAM)</span><span>💾</span></div>
          <div class="dash-kpi-value">${memPct}%</div>
          <div class="dash-kpi-sub">${((k.memUsedMb || 0) / 1024).toFixed(1)} / ${((k.memTotalMb || 0) / 1024).toFixed(1)} GB</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label"><span>무료 LLM 풀</span><span>🆓</span></div>
          <div class="dash-kpi-value">${k.freeLlmReadyCount || 0} / ${k.freeLlmTotalCount || 4} Ready</div>
          <div class="dash-kpi-sub">금일 ${k.freeLlmCallsToday || 0}회 · 서비스 ${k.servicesHealthy || 0}/${k.servicesTotal || 0}</div>
        </div>
      `;
    }

    const chartsSlot = document.getElementById('dash-charts-slot');
    if (chartsSlot) {
      const sysPts = (hist.system || []).map((r) => ({ ts: r.ts, val: Number(r.cpu_pct || 0) }));
      const memPts = (hist.system || []).map((r) => ({
        ts: r.ts,
        val: r.mem_total_mb ? (Number(r.mem_used_mb || 0) / Number(r.mem_total_mb)) * 100 : 0,
      }));
      const tokPts = (hist.tokens || []).map((r) => ({
        ts: r.ts,
        val: Number(r.total_input || 0) + Number(r.total_output || 0),
      }));
      const sysSvg = renderLineChartSvg([
        { name: 'CPU%', color: '#a8c7fa', points: sysPts, fixedMax: 100, formatVal: (v) => `${Math.round(v)}%` },
        { name: 'RAM%', color: '#81c995', points: memPts, fixedMax: 100 },
      ], '시스템 시계열 수집 대기 중 (60초 주기)');
      const tokSvg = renderLineChartSvg([
        { name: 'Session In+Out', color: '#fdd663', points: tokPts, formatVal: (v) => formatTokens(v) },
      ], '토큰 시계열 수집 대기 중 (60초 주기)');

      chartsSlot.innerHTML = `
        <div class="dash-card">
          <div class="dash-card-header">
            <div class="dash-card-title">📈 N100 시스템 추이 (${escapeHtml(currentRange)})</div>
            <div class="dash-chart-legend">
              <span><span class="dash-legend-dot" style="background:#a8c7fa;"></span>CPU %</span>
              <span><span class="dash-legend-dot" style="background:#81c995;"></span>RAM %</span>
            </div>
          </div>
          <div class="dash-chart-box">${sysSvg}</div>
        </div>
        <div class="dash-card">
          <div class="dash-card-header">
            <div class="dash-card-title">🪙 토큰 추이 (${escapeHtml(currentRange)})</div>
            <div class="dash-chart-legend">
              <span><span class="dash-legend-dot" style="background:#fdd663;"></span>누적 In+Out 토큰</span>
            </div>
          </div>
          <div class="dash-chart-box">${tokSvg}</div>
        </div>
      `;
    }

    const freeSlot = document.getElementById('dash-freellm-slot');
    if (freeSlot) {
      freeSlot.innerHTML = renderFreeLlmHtml(integ.freeLlm, integ.quotas, integ.paidWeeklyBreakdown);
    }

    const routingSlot = document.getElementById('dash-freellm-routing-slot');
    if (routingSlot) {
      routingSlot.innerHTML = renderFreeLlmRoutingHtml(data.freeLlmRouting);
    }

    updateSessionsTableOnly(data.sessions);

    const infraSlot = document.getElementById('dash-infra-slot');
    if (infraSlot) {
      const disksHtml = (sys.disks || []).map((d) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">${escapeHtml(d.mount)}</div>
            <div class="dash-pill-sub">${d.healthy ? `${d.usedGb} / ${d.totalGb} GB (${d.usedPct}%)` : '응답 없음'}</div>
          </div>
          <span class="dash-badge ${d.healthy ? (d.usedPct > 85 ? 'dash-badge-warn' : 'dash-badge-ok') : 'dash-badge-err'}">${d.healthy ? `${d.usedPct}%` : '오류'}</span>
        </div>
      `).join('');

      const servicesHtml = (sys.services || []).map((s) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">${escapeHtml(s.name)}</div>
            <div class="dash-pill-sub">${escapeHtml(s.active)} (${escapeHtml(s.sub)})</div>
          </div>
          <span class="dash-badge ${s.healthy ? 'dash-badge-ok' : 'dash-badge-err'}">${s.healthy ? 'Running' : 'Down'}</span>
        </div>
      `).join('');

      const procsHtml = (sys.topProcesses || []).slice(0, 6).map((p) => `
        <tr>
          <td>${p.pid}</td>
          <td><strong>${escapeHtml(p.comm)}</strong></td>
          <td>${p.rssMb} MB</td>
          <td>${p.cpuPct}%</td>
        </tr>
      `).join('');

      const mcpsHtml = (integ.mcps || []).map((m) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">${escapeHtml(m.name)}</div>
            <div class="dash-pill-sub">${escapeHtml(m.detail)}</div>
          </div>
          <span class="dash-badge ${m.healthy ? 'dash-badge-ok' : 'dash-badge-err'}">${m.healthy ? '연결됨' : '미응답'}</span>
        </div>
      `).join('');

      const extAiHtml = (integ.externalAi || []).map((a) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">${escapeHtml(a.name)}</div>
            <div class="dash-pill-sub">${escapeHtml(a.endpoint)}</div>
          </div>
          <span class="dash-badge ${a.healthy ? 'dash-badge-ok' : 'dash-badge-err'}">${a.healthy ? '활성' : '중지'}</span>
        </div>
      `).join('');

      const imcHtml = (integ.imcChannels || []).map((c) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">IMC: ${escapeHtml(c.sender)}</div>
            <div class="dash-pill-sub">최근: ${escapeHtml(formatTimeKst(c.lastActivityAt))}</div>
          </div>
          <span class="dash-badge dash-badge-info">24h ${c.count24h}건</span>
        </div>
      `).join('');

      const infraHtml = (integ.infra || []).map((i) => `
        <div class="dash-pill-item">
          <div class="dash-pill-main">
            <div class="dash-pill-name">${escapeHtml(i.name)}</div>
            <div class="dash-pill-sub">${escapeHtml(i.detail)}</div>
          </div>
          <span class="dash-badge ${i.healthy ? 'dash-badge-ok' : 'dash-badge-err'}">${i.healthy ? '정상' : '확인필요'}</span>
        </div>
      `).join('');

      infraSlot.innerHTML = `
        <div class="dash-card">
          <div class="dash-card-header">
            <div class="dash-card-title">🖥️ N100 건강상태 · 서비스 · 프로세스</div>
            <span class="dash-badge ${k.servicesHealthy === k.servicesTotal ? 'dash-badge-ok' : 'dash-badge-warn'}">${k.servicesHealthy}/${k.servicesTotal} 정상</span>
          </div>
          <div class="dash-pill-grid">${disksHtml}</div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">systemd --user 서비스</div>
          <div class="dash-pill-grid">${servicesHtml}</div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">메모리 Top 프로세스</div>
          <div class="dash-table-wrap">
            <table class="dash-table">
              <thead><tr><th>PID</th><th>프로세스</th><th>RSS</th><th>CPU</th></tr></thead>
              <tbody>${procsHtml}</tbody>
            </table>
          </div>
        </div>

        <div class="dash-card">
          <div class="dash-card-header">
            <div class="dash-card-title">🔌 연결된 API · MCP · 협업 외부 AI · IMC</div>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">MCP 서버</div>
          <div class="dash-pill-grid">${mcpsHtml}</div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">협업 외부 AI &amp; 브릿지</div>
          <div class="dash-pill-grid">${extAiHtml}</div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">IMC 비서 채널 (24h 활동)</div>
          <div class="dash-pill-grid">${imcHtml || '<div style="font-size:12px;color:var(--text-secondary);">채널 정보 없음</div>'}</div>
          <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">네트워크 · 스토리지 인프라</div>
          <div class="dash-pill-grid">${infraHtml}</div>
        </div>
      `;
    }
  }

  async function fetchDashboard() {
    if (!isDashboardOpen || isFetching) return;
    isFetching = true;
    try {
      const res = await fetch(`/api/dashboard?range=${encodeURIComponent(currentRange)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (isDashboardOpen) render(data);
    } catch (err) {
      const view = document.getElementById('dashboard-view');
      if (view && !lastPayload) {
        shellMounted = false;
        view.innerHTML = `<div class="dash-error-banner">대시보드 로드 실패: ${escapeHtml(err.message)} <button id="btn-dash-retry" class="dash-btn" style="margin-left:8px;">다시 시도</button></div>`;
        view.querySelector('#btn-dash-retry')?.addEventListener('click', fetchDashboard);
      }
    } finally {
      isFetching = false;
    }
  }

  async function forceRefresh() {
    const btnRef = document.getElementById('btn-dash-refresh');
    if (btnRef) btnRef.disabled = true;
    try {
      const res = await fetch('/api/dashboard/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ range: currentRange }),
      });
      const data = await res.json();
      if (res.ok && isDashboardOpen) {
        render(data);
      }
    } catch (err) {
      // keep existing view
    } finally {
      if (btnRef) btnRef.disabled = false;
    }
  }

  function stopPollTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function restartPollTimer() {
    stopPollTimer();
    if (isDashboardOpen && autoRefreshEnabled && !document.hidden) {
      pollTimer = setInterval(fetchDashboard, POLL_INTERVAL_MS);
    }
  }

  function openDashboard(opts) {
    if (opts) {
      if (typeof opts.onNavigateHome === 'function') onNavigateHome = opts.onNavigateHome;
      if (typeof opts.onSelectSessionId === 'function') onSelectSessionId = opts.onSelectSessionId;
    }
    const emptyState = document.getElementById('empty-state');
    const chatHistory = document.getElementById('chat-history');
    const composer = document.getElementById('composer');
    const view = document.getElementById('dashboard-view');
    const headerTitle = document.getElementById('current-session-title');
    const headerSubtitle = document.getElementById('current-session-subtitle');
    const headerBadge = document.getElementById('current-session-badge');
    const chatSearchBar = document.getElementById('chat-search-bar');
    const btnScrollBottom = document.getElementById('btn-scroll-bottom');
    const btnOpenDash = document.getElementById('btn-open-dashboard');

    if (emptyState) emptyState.style.display = 'none';
    if (chatHistory) chatHistory.style.display = 'none';
    if (composer) composer.style.display = 'none';
    if (chatSearchBar) chatSearchBar.classList.remove('visible');
    if (btnScrollBottom) btnScrollBottom.classList.remove('visible');
    if (btnOpenDash) btnOpenDash.classList.add('active');
    if (view) {
      view.style.display = 'flex';
      if (lastPayload) {
        render(lastPayload);
      } else {
        shellMounted = false;
        view.innerHTML = '<div class="dash-card" style="text-align:center;padding:32px;">📊 N100 통합 관제 데이터를 불러오는 중...</div>';
      }
    }
    if (headerTitle) headerTitle.innerText = '통합 관제 대시보드';
    if (headerSubtitle) headerSubtitle.innerText = 'N100 · Sessions · Free LLM · MCP';
    if (headerBadge) {
      headerBadge.innerText = 'LIVE';
      headerBadge.className = 'badge';
    }

    isDashboardOpen = true;
    fetchDashboard();
    restartPollTimer();
  }

  function closeDashboard() {
    isDashboardOpen = false;
    stopPollTimer();
    const view = document.getElementById('dashboard-view');
    const chatHistory = document.getElementById('chat-history');
    const composer = document.getElementById('composer');
    const btnOpenDash = document.getElementById('btn-open-dashboard');
    if (view) view.style.display = 'none';
    if (chatHistory) chatHistory.style.display = '';
    if (composer) composer.style.display = '';
    if (btnOpenDash) btnOpenDash.classList.remove('active');
  }

  document.addEventListener('visibilitychange', () => {
    if (!isDashboardOpen) return;
    if (document.hidden) {
      stopPollTimer();
    } else {
      fetchDashboard();
      restartPollTimer();
    }
  });

  window.SessionManagerDashboard = {
    openDashboard,
    closeDashboard,
    refresh: forceRefresh,
    isOpen: () => isDashboardOpen,
  };
})();
