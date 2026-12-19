const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAppServer } = require('../server');
const { isProbeAllowed, classifyHttpStatus } = require('../lib/health');

async function startTestServer(extraOpts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'danmin-apps-test-'));
  const { server, store, healthMonitor } = createAppServer({
    dataDir: tmpDir,
    adminPin: 'testpin123',
    healthTtlMs: 60_000,
    ...extraOpts,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  };
  return { baseUrl, store, healthMonitor, close };
}

test('healthz, version, PWA manifest/sw headers and OWASP security headers', async () => {
  const ctx = await startTestServer();
  try {
    const hz = await fetch(`${ctx.baseUrl}/api/healthz`);
    assert.equal(hz.status, 200);
    assert.equal(hz.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(hz.headers.get('x-frame-options'), 'DENY');
    assert.match(hz.headers.get('content-security-policy') || '', /script-src 'self'/);
    const hzJson = await hz.json();
    assert.equal(hzJson.status, 'ok');
    assert.match(hzJson.kst, /KST$/);
    assert.ok(hzJson.customCount >= 15);
    assert.ok(hzJson.infraCount >= 18);

    const ver = await fetch(`${ctx.baseUrl}/api/version`);
    assert.equal(ver.status, 200);
    assert.match(ver.headers.get('cache-control') || '', /no-store/);
    const verJson = await ver.json();
    assert.equal(verJson.version, '1.3.10');
    assert.ok(Array.isArray(verJson.features) && verJson.features.length >= 3);

    for (const method of ['GET', 'HEAD']) {
      const m = await fetch(`${ctx.baseUrl}/manifest.json`, { method });
      assert.equal(m.status, 200);
      assert.match(m.headers.get('cache-control') || '', /no-store/);

      const s = await fetch(`${ctx.baseUrl}/sw.js`, { method });
      assert.equal(s.status, 200);
      assert.match(s.headers.get('cache-control') || '', /no-store/);
      assert.equal(s.headers.get('service-worker-allowed'), '/');
    }

    const icon = await fetch(`${ctx.baseUrl}/static/icons/icon-192.png`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
  } finally {
    await ctx.close();
  }
});

test('apps catalog includes both DS1019+ and DS920+ custom and infra apps', async () => {
  const ctx = await startTestServer();
  try {
    // 1) Unauthenticated request to /api/apps is denied with 401
    const unauth = await fetch(`${ctx.baseUrl}/api/apps`);
    assert.equal(unauth.status, 401);

    // 2) Authenticated request returns apps catalog
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mvkotinet', password: 'Ljhrose22!!!' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    const res = await fetch(`${ctx.baseUrl}/api/apps`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.summary.ds1019 >= 15);
    assert.ok(data.summary.ds920 >= 15);
    assert.ok(data.summary.vercel >= 2);
    const ids = new Set(data.apps.map((a) => a.id));
    for (const reqId of [
      'spec-smart-viewer',
      'drawing-smart-viewer',
      'weekreport',
      'family-care',
      'haru',
      'haruelec',
      'field-eng-toolkit',
      'law-finder',
      'danmin-apps',
    ]) {
      assert.ok(ids.has(reqId), `Missing expected app ${reqId}`);
    }
  } finally {
    await ctx.close();
  }
});

test('SSRF allowlist and HTTP status classification', () => {
  assert.equal(isProbeAllowed('https://spec.danminlove.com/api/healthz'), true);
  assert.equal(isProbeAllowed('https://spec-nrdk2.vercel.app/'), true);
  assert.equal(isProbeAllowed('http://192.168.0.44:8089/api/version'), true);
  assert.equal(isProbeAllowed('http://192.168.0.96:3096/api/healthz'), true);
  assert.equal(isProbeAllowed('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isProbeAllowed('https://evil.example.com/'), false);
  assert.equal(isProbeAllowed('http://127.0.0.1:9000/'), false);
  assert.equal(isProbeAllowed('file:///etc/passwd'), false);

  assert.equal(classifyHttpStatus(200), 'online');
  assert.equal(classifyHttpStatus(302), 'online');
  assert.equal(classifyHttpStatus(401), 'online');
  assert.equal(classifyHttpStatus(404), 'degraded');
  assert.equal(classifyHttpStatus(502), 'offline');
});

test('live status probe uses mocked fetch, caches results, and handles self app', async () => {
  let probeCalls = 0;
  const mockFetch = async (url) => {
    probeCalls++;
    if (String(url).includes(':8501')) {
      return { status: 502, body: { cancel: async () => {} } };
    }
    if (String(url).includes(':6800/jsonrpc')) {
      return { status: 400, body: { cancel: async () => {} } };
    }
    return { status: 200, body: { cancel: async () => {} } };
  };

  const ctx = await startTestServer({ fetchImpl: mockFetch });
  try {
    // 1) Unauthenticated request to /api/status is denied with 401
    const unauth = await fetch(`${ctx.baseUrl}/api/status`);
    assert.equal(unauth.status, 401);

    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mvkotinet', password: 'Ljhrose22!!!' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    const r1 = await fetch(`${ctx.baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.equal(d1.statuses['danmin-apps'].via, 'self');
    assert.equal(d1.statuses['danmin-apps'].status, 'online');
    assert.equal(d1.statuses['spec-smart-viewer'].status, 'online');
    assert.equal(d1.statuses['pid-analyzer'].status, 'offline');
    assert.equal(d1.statuses['spec-sync-worker'].status, 'daemon');
    assert.equal(d1.statuses['tokidownloader'].status, 'daemon');
    assert.equal(d1.statuses['aria2-pro-1019'].status, 'online');

    const callsAfterFirst = probeCalls;
    const r2 = await fetch(`${ctx.baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r2.status, 200);
    assert.equal(probeCalls, callsAfterFirst, 'Cached response should not re-probe');
  } finally {
    await ctx.close();
  }
});

test('admin CRUD requires valid PIN, validates URLs, persists and writes audit logs', async () => {
  const ctx = await startTestServer();
  try {
    // 1) Unauthorized create
    const unauth = await fetch(`${ctx.baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test App', url: 'https://test.danminlove.com' }),
    });
    assert.equal(unauth.status, 401);

    // 2) Invalid URL
    const badUrl = await fetch(`${ctx.baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Pin': 'testpin123' },
      body: JSON.stringify({ name: 'Bad', url: 'javascript:alert(1)' }),
    });
    assert.equal(badUrl.status, 400);

    // 3) Create valid app
    const createdRes = await fetch(`${ctx.baseUrl}/api/apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Pin': 'testpin123' },
      body: JSON.stringify({
        id: 'new-test-app',
        name: '신규 테스트 앱',
        nas: 'DS920+',
        group: 'custom',
        url: 'https://newtest.danminlove.com',
        vercelUrl: 'https://newtest-nrdk2.vercel.app',
        internalHost: '192.168.0.96',
        internalPort: 3099,
      }),
    });
    assert.equal(createdRes.status, 201);
    const { app } = await createdRes.json();
    assert.equal(app.id, 'new-test-app');

    // 4) Update
    const updRes = await fetch(`${ctx.baseUrl}/api/apps/new-test-app`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Pin': 'testpin123' },
      body: JSON.stringify({ name: '수정된 테스트 앱', url: 'https://newtest2.danminlove.com' }),
    });
    assert.equal(updRes.status, 200);
    const updJson = await updRes.json();
    assert.equal(updJson.app.name, '수정된 테스트 앱');

    // 5) Delete
    const delRes = await fetch(`${ctx.baseUrl}/api/apps/new-test-app`, {
      method: 'DELETE',
      headers: { 'X-Admin-Pin': 'testpin123' },
    });
    assert.equal(delRes.status, 200);

    // 6) Audit logs
    const auditRes = await fetch(`${ctx.baseUrl}/api/admin/audit`, {
      headers: { 'X-Admin-Pin': 'testpin123' },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.ok(auditJson.logs.some((l) => l.action === 'APP_CREATED'));
    assert.ok(auditJson.logs.some((l) => l.action === 'APP_DELETED'));
  } finally {
    await ctx.close();
  }
});

test('user registration, login, profile me, and logout APIs', async () => {
  const ctx = await startTestServer();
  try {
    // 1) 회원가입
    const regRes = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'testuser',
        password: 'password123',
        nickname: '테스트유저',
        avatar: '🌸',
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = await regRes.json();
    assert.equal(regJson.ok, true);
    assert.equal(regJson.user.username, 'testuser');
    assert.equal(regJson.user.role, 'user');
    assert.ok(regJson.token);

    // 2) 프로필 조회
    const meRes = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.user.username, 'testuser');

    // 3) 일반 유저는 관리자 CRUD 불가 (401/403)
    const denyRes = await fetch(`${ctx.baseUrl}/api/apps`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regJson.token}`,
      },
      body: JSON.stringify({ name: 'Hacker App', url: 'https://hacker.danminlove.com' }),
    });
    assert.equal(denyRes.status, 401);

    // 4) 로그아웃
    const logoutRes = await fetch(`${ctx.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    assert.equal(logoutRes.status, 200);

    // 5) 로그아웃 후 프로필 조회 401
    const meAfterLogout = await fetch(`${ctx.baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regJson.token}` },
    });
    assert.equal(meAfterLogout.status, 401);
  } finally {
    await ctx.close();
  }
});

test('admin \'mvkotinet\' can login with weekreport password (Ljhrose22!!!) or PIN fallback and perform CRUD via Bearer token', async () => {
  const ctx = await startTestServer({ adminPin: 'danmin2026' });
  try {
    // 1) 'mvkotinet' 최고관리자 로그인 (weekreport.danminlove.com 비밀번호 Ljhrose22!!!)
    const loginRes = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'mvkotinet',
        password: 'Ljhrose22!!!',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.user.username, 'mvkotinet');
    assert.equal(loginJson.user.role, 'admin');
    assert.ok(loginJson.token);

    // 2) Bearer 토큰으로 관리자 앱 등록 성공
    const createRes = await fetch(`${ctx.baseUrl}/api/apps`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginJson.token}`,
      },
      body: JSON.stringify({
        id: 'admin-created-app',
        name: '관리자 생성 앱',
        nas: 'DS1019+',
        group: 'custom',
        category: '엔지니어링',
        url: 'https://adminapp.danminlove.com',
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson = await createRes.json();
    assert.equal(createJson.app.id, 'admin-created-app');

    // 3) Bearer 토큰으로 감사 로그 조회 성공
    const auditRes = await fetch(`${ctx.baseUrl}/api/admin/audit`, {
      headers: { Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(auditRes.status, 200);
    const auditJson = await auditRes.json();
    assert.ok(auditJson.logs.some((l) => l.action === 'LOGIN_SUCCESS' && l.target === 'mvkotinet'));
    assert.ok(auditJson.logs.some((l) => l.action === 'APP_CREATED' && l.target === 'admin-created-app'));

    // 4) Bearer 토큰으로 앱 삭제 성공
    const delRes = await fetch(`${ctx.baseUrl}/api/apps/admin-created-app`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(delRes.status, 200);

    // 5) 소문자 ljhrose22!!! 및 danmin2026 PIN 폴백 로그인 검증
    const fallbackRes1 = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mvkotinet', password: 'ljhrose22!!!' }),
    });
    assert.equal(fallbackRes1.status, 200);

    const fallbackRes2 = await fetch(`${ctx.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'mvkotinet', password: 'danmin2026' }),
    });
    assert.equal(fallbackRes2.status, 200);
  } finally {
    await ctx.close();
  }
});

test('frontend HTML/JS has zero inline event handlers for strict CSP compliance', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'static', 'app.js'), 'utf8');
  assert.equal(/\bon(click|change|input|submit|keydown|load)\s*=/i.test(html), false);
  assert.equal(/\bon(click|change|input|submit|keydown|load)\s*=/i.test(js), false);
});

test('PWA version consistency and 8-category active catalog integrity', () => {
  const versionJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'version.json'), 'utf8'));
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'apps.seed.json'), 'utf8'));

  assert.match(html, new RegExp(`<meta name="app-version" content="${versionJson.version}">`));
  assert.match(sw, new RegExp(`CACHE_VERSION = '${versionJson.version}'`));

  const allowedCategories = new Set([
    '엔지니어링',
    '가족·생활',
    '학습·법률',
    '포털·정보·API',
    '파일·미디어·다운로드',
    '자동화·모니터링',
    '네트워크·보안·프록시',
    'NAS 관리·개발',
  ]);
  for (const app of seed) {
    assert.ok(allowedCategories.has(app.category), `Unexpected category "${app.category}" on ${app.id}`);
  }
  const ids = new Set(seed.map((a) => a.id));
  for (const activeId of [
    'spec-sync-worker',
    'drawing-sync-worker',
    'aria2-pro-1019',
    'mitmproxy-920',
  ]) {
    assert.ok(ids.has(activeId), `Missing synced active container ${activeId}`);
  }
  for (const deletedId of [
    'bazarr-1019',
    'flaresolverr-1019',
    'homepage-sync-1019',
    'gluetun-920',
    'kax-hub',
  ]) {
    assert.equal(ids.has(deletedId), false, `Deleted app ${deletedId} should not remain in seed`);
  }
});
