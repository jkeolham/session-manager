const http = require('http');
const assert = require('assert');
const fs = require('fs');
const nodePath = require('path');

// test-server-api.js

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: 8799,
      path,
      ...options,
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function run() {
  console.log('Starting test-server-api...');
  const { createServer } = await import('../server.mjs');
  const server = await createServer({ port: 8799, bindHost: '127.0.0.1' });
  try {
    // 1. GET /api/sessions
    const resSessions = await request('/api/sessions');
    assert.strictEqual(resSessions.status, 200, 'GET /api/sessions should return 200');
    const sessions = JSON.parse(resSessions.body);
    assert(Array.isArray(sessions.agy), 'sessions.agy should be an array');
    assert(sessions.agy.length > 0, 'sessions.agy should have sessions');
    assert(sessions.agy[0].displayName, 'sessions.agy items should have displayName');
    assert(Array.isArray(sessions.claude), 'sessions.claude should be an array');
    assert(Array.isArray(sessions.codex), 'sessions.codex should be an array');
    assert(Array.isArray(sessions.other || sessions.others), 'sessions.other should be an array');

    // 1b. GET /api/models
    const resModels = await request('/api/models');
    assert.strictEqual(resModels.status, 200, 'GET /api/models should return 200');
    const modelsData = JSON.parse(resModels.body);
    assert(modelsData.ok, 'modelsData.ok should be true');
    assert(Array.isArray(modelsData.models), 'modelsData.models should be an array');
    assert(modelsData.models.length >= 3, 'modelsData.models should have at least 3 models');
    assert(modelsData.models.some(m => m.id && m.displayName && m.model), 'each model should have id, displayName, and model fields');

    // 1c. GET /api/usage
    const resUsage = await request('/api/usage');
    assert.strictEqual(resUsage.status, 200, 'GET /api/usage should return 200');
    const usageData = JSON.parse(resUsage.body);
    assert(usageData.ok, 'usageData.ok should be true');
    assert(Array.isArray(usageData.groups), 'usageData.groups should be an array');
    assert(usageData.groups.length >= 1, 'usageData.groups should have at least 1 group');

    // 1d. GET /api/changelog
    const resChangelog = await request('/api/changelog');
    assert.strictEqual(resChangelog.status, 200, 'GET /api/changelog should return 200');
    const clData = JSON.parse(resChangelog.body);
    assert(clData.ok, 'clData.ok should be true');
    assert(clData.version, 'clData should have version');
    assert(clData.syncedAgyVersion, 'clData should have syncedAgyVersion');
    assert(clData.changelog.includes('Session Manager Changelog'), 'clData.changelog should contain header');

    // 1e. GET /api/slash-commands
    const resSlash = await request('/api/slash-commands');
    assert.strictEqual(resSlash.status, 200, 'GET /api/slash-commands should return 200');
    const slashData = JSON.parse(resSlash.body);
    assert(Array.isArray(slashData.commands), 'slashData.commands should be an array');

    // 1f. POST /api/models/apply-all validation (invalid model -> 400) & valid 200
    const resApplyInvalid = await request('/api/models/apply-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: '', model: 'invalid' }),
    });
    assert.strictEqual(resApplyInvalid.status, 400, 'POST /api/models/apply-all with invalid model should return 400');

    const overrideFile = nodePath.join(__dirname, '../data/global_model_override.json');
    const prevOverrideRaw = fs.existsSync(overrideFile) ? fs.readFileSync(overrideFile, 'utf-8') : null;
    try {
      const resApplyValid = await request('/api/models/apply-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId: 'gemini-4-hydrogen-medium',
          model: 'MODEL_PLACEHOLDER_M526',
          displayName: 'Gemini 4 Hydrogen (Medium)',
          effort: 'mid'
        }),
      });
      assert.strictEqual(resApplyValid.status, 200, 'POST /api/models/apply-all with valid model should return 200');
      const applyData = JSON.parse(resApplyValid.body);
      assert(applyData.ok, 'applyData.ok should be true');
      assert.strictEqual(applyData.applied.model, 'MODEL_PLACEHOLDER_M526');
    } finally {
      if (prevOverrideRaw !== null) {
        fs.writeFileSync(overrideFile, prevOverrideRaw, 'utf-8');
      } else if (fs.existsSync(overrideFile)) {
        fs.unlinkSync(overrideFile);
      }
    }

    // 2. GET /api/transcript with missing query params -> 400
    const resInvalid = await request('/api/transcript');
    assert.strictEqual(resInvalid.status, 400, 'GET /api/transcript without params should return 400');

    // 2b. GET /api/transcript with terminal session -> terminalOutput
    const resTerm = await request('/api/transcript?session=shopping_monitoring');
    assert.strictEqual(resTerm.status, 200);
    const termData = JSON.parse(resTerm.body);
    assert(typeof termData.terminalOutput === 'string', 'terminal session should return terminalOutput');

    // 3. POST /api/send with missing fields -> 400
    const resSendInvalid = await request('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.strictEqual(resSendInvalid.status, 400, 'POST /api/send without fields should return 400');

    // 4. POST /api/upload
    const resUpload = await request('/api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [{ name: 'test.txt', type: 'text/plain', data: Buffer.from('hello attachment').toString('base64') }]
      })
    });
    assert.strictEqual(resUpload.status, 200, 'POST /api/upload should return 200');
    const uploadData = JSON.parse(resUpload.body);
    assert(uploadData.ok && uploadData.files.length === 1);
    assert(uploadData.files[0].url.startsWith('/uploads/'));

    // 5. GET /uploads/<safeName>
    const resUploadedFile = await request(uploadData.files[0].url);
    assert.strictEqual(resUploadedFile.status, 200);
    assert.strictEqual(resUploadedFile.body, 'hello attachment');

    // 6. Check static asset Cache-Control is no-cache, no-store
    const resJs = await request('/mobile.js');
    assert.strictEqual(resJs.status, 200);
    assert(resJs.headers['cache-control'].includes('no-cache'), 'Static files should disable caching');

    // 7. POST /api/sessions/free-llm validation & toggle persistence (cleanup after)
    const resFreeInvalid = await request('/api/sessions/free-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.strictEqual(resFreeInvalid.status, 400, 'POST /api/sessions/free-llm without identifier should return 400');

    const testPrefSession = '__test_free_llm_session__';
    const resFreeOn = await request('/api/sessions/free-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: testPrefSession, preferFreeLlm: true })
    });
    assert.strictEqual(resFreeOn.status, 200);
    const freeOnData = JSON.parse(resFreeOn.body);
    assert.strictEqual(freeOnData.ok, true);
    assert.strictEqual(freeOnData.preferFreeLlm, true);

    const resFreeOff = await request('/api/sessions/free-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: testPrefSession, preferFreeLlm: false })
    });
    assert.strictEqual(resFreeOff.status, 200);
    const freeOffData = JSON.parse(resFreeOff.body);
    assert.strictEqual(freeOffData.ok, true);
    assert.strictEqual(freeOffData.preferFreeLlm, false);

    console.log('✅ test-server-api passed!');
  } finally {
    server.close();
  }
}

run().catch(err => {
  console.error('❌ test-server-api failed:', err);
  process.exit(1);
});
