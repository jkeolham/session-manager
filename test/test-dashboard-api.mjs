import assert from 'node:assert';
import { createServer, computePaidWeeklyBreakdown } from '../server.mjs';

process.env.SM_DISABLE_TELEMETRY_TIMER = '1';

async function runDashboardApiTests() {
  const PORT = 8896;
  const server = await createServer({ port: PORT, bindHost: '127.0.0.1' });

  try {
    // 1. GET /api/dashboard?range=1h returns 200 with required top-level structure
    const res1 = await fetch(`http://127.0.0.1:${PORT}/api/dashboard?range=1h`);
    assert.strictEqual(res1.status, 200);
    const data1 = await res1.json();
    assert.strictEqual(data1.ok, true);
    assert(data1.kpis && typeof data1.kpis.totalSessions === 'number', 'kpis.totalSessions must be a number');
    assert(data1.history && Array.isArray(data1.history.system), 'history.system must be an array');
    assert(Array.isArray(data1.sessions), 'sessions must be an array');
    assert(data1.system && typeof data1.system.cpuPct === 'number', 'system.cpuPct must be a number');
    assert(data1.integrations && data1.integrations.freeLlm, 'integrations.freeLlm must be present');
    assert(data1.integrations.paidWeeklyBreakdown && Array.isArray(data1.integrations.paidWeeklyBreakdown.sessions), 'integrations.paidWeeklyBreakdown.sessions must be an array');
    assert(Array.isArray(data1.integrations.freeLlm.providers), 'integrations.freeLlm.providers must be an array');
    assert(Array.isArray(data1.errors), 'errors must be an array');
    assert(data1.freeLlmRouting && typeof data1.freeLlmRouting.total === 'number', 'freeLlmRouting.total must be a number');
    assert(Array.isArray(data1.freeLlmRouting.recent), 'freeLlmRouting.recent must be an array');
    assert(data1.freeLlmRouting.byClassification && data1.freeLlmRouting.byEngine && data1.freeLlmRouting.byApprovalMode, 'freeLlmRouting buckets must be present');
    assert(!JSON.stringify(data1.freeLlmRouting).includes('requestText'), 'freeLlmRouting must not expose requestText');
    assert(!JSON.stringify(data1.freeLlmRouting).includes('responseText'), 'freeLlmRouting must not expose responseText');
    console.log('✅ GET /api/dashboard?range=1h schema passed');

    // 2. Secret redaction check
    const rawJson = JSON.stringify(data1);
    for (const prefix of ['AIza', 'gsk_', 'sk-or-', 'nvapi-']) {
      assert(!rawJson.includes(prefix), `Response must not contain secret prefix ${prefix}`);
    }
    console.log('✅ Secret redaction check passed');

    // 3. Second GET within 3s hits cache
    const res2 = await fetch(`http://127.0.0.1:${PORT}/api/dashboard?range=1h`);
    assert.strictEqual(res2.status, 200);
    const data2 = await res2.json();
    assert.strictEqual(data2.cached, true, 'Second request within 3s should be served from cache');
    assert.strictEqual(data2.generatedAt, data1.generatedAt, 'Cached generatedAt must match');
    console.log('✅ 3s TTL cache hit passed');

    // 4. POST /api/dashboard/refresh invalidates cache, and immediate repeat hits 429 cooldown
    const ref1 = await fetch(`http://127.0.0.1:${PORT}/api/dashboard/refresh`, {
      method: 'POST',
      headers: { 'Origin': `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: '1h' })
    });
    assert.strictEqual(ref1.status, 200);
    const refData1 = await ref1.json();
    assert.strictEqual(refData1.ok, true);
    assert.strictEqual(refData1.cached, false);

    const ref2 = await fetch(`http://127.0.0.1:${PORT}/api/dashboard/refresh`, {
      method: 'POST',
      headers: { 'Origin': `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: '1h' })
    });
    assert.strictEqual(ref2.status, 429);
    const refData2 = await ref2.json();
    assert.strictEqual(refData2.cooldown, true);
    console.log('✅ POST /api/dashboard/refresh + 2s cooldown passed');

    // 5. Unit test computePaidWeeklyBreakdown proportional allocation and sorting
    const nowMs = Date.parse('2026-12-13T06:00:00Z');
    const hRecent = String(Math.floor(Date.parse('2026-12-13T05:00:00Z') / 3600000));
    const hOld = String(Math.floor(Date.parse('2026-12-01T00:00:00Z') / 3600000));
    const mockSessions = [
      {
        id: 's1', source: 'agy', title: 'Heavy Gemini', model: 'Gemini 4 Neon', modelGroup: 'gemini', status: 'running', clickable: true,
        hourlyBuckets: { [hRecent]: { i: 3000, c: 0, o: 0 }, [hOld]: { i: 999999, c: 0, o: 0 } }
      },
      {
        id: 's2', source: 'agy', title: 'Light Gemini', model: 'Gemini 4 Hydrogen', modelGroup: 'gemini', status: 'idle', clickable: true,
        hourlyBuckets: { [hRecent]: { i: 1000, c: 0, o: 0 } }
      },
      {
        id: 's3', source: 'agy', title: 'Claude Heavy', model: 'Claude Opus 5.5', modelGroup: 'claude_gpt', status: 'idle', clickable: true,
        hourlyBuckets: { [hRecent]: { i: 500, c: 0, o: 100 } }
      }
    ];
    const mockQuotas = [
      {
        displayName: 'Gemini Models',
        buckets: [{ window: 'weekly', remainingFraction: 0.6, resetTime: '2026-12-20T00:00:00Z' }]
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [{ window: 'weekly', remainingFraction: 0.0, resetTime: '2026-12-19T00:00:00Z' }]
      }
    ];
    const bd = computePaidWeeklyBreakdown(mockSessions, mockQuotas, nowMs);
    assert.strictEqual(bd.groups.gemini.usedPct, 40.0);
    assert.strictEqual(bd.groups.claude_gpt.usedPct, 100.0);
    assert.strictEqual(bd.sessions[0].id, 's3');
    assert.strictEqual(bd.sessions[0].estQuotaPct, 100.0);
    assert.strictEqual(bd.sessions[1].id, 's1');
    assert.strictEqual(bd.sessions[1].estQuotaPct, 30.0);
    assert.strictEqual(bd.sessions[2].id, 's2');
    assert.strictEqual(bd.sessions[2].estQuotaPct, 10.0);
    console.log('✅ computePaidWeeklyBreakdown allocation & sorting passed');

    console.log('\n🎉 ALL DASHBOARD API TESTS PASSED!');
  } finally {
    server.close();
  }
}

runDashboardApiTests().catch((err) => {
  console.error('❌ Dashboard API test failed:', err);
  process.exit(1);
});
