import assert from 'node:assert';
import { createServer } from '../server.mjs';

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
    assert(Array.isArray(data1.integrations.freeLlm.providers), 'integrations.freeLlm.providers must be an array');
    assert(Array.isArray(data1.errors), 'errors must be an array');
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

    console.log('\n🎉 ALL DASHBOARD API TESTS PASSED!');
  } finally {
    server.close();
  }
}

runDashboardApiTests().catch((err) => {
  console.error('❌ Dashboard API test failed:', err);
  process.exit(1);
});
