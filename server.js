/**
 * 단민 앱 포털 (Danmin Apps Hub) — Zero-Dependency Node.js 20 HTTP 서버.
 * DS1019+ · DS920+ 통합 앱 주소 런처 + 실시간 헬스체크 + PWA + 버전 롤오버 + 관리자 CRUD.
 */
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { AppStore, getKstNowString, getKstDateString } = require('./lib/store');
const { HealthMonitor } = require('./lib/health');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) return realIp.trim();
  return req.socket?.remoteAddress || 'unknown';
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  setSecurityHeaders(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function timingSafeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

class SlidingRateLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 1000) {
      for (const [k, v] of this.hits) {
        if (!v.some((t) => t > cutoff)) this.hits.delete(k);
      }
    }
    return true;
  }
}

function createAppServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const publicDir = path.join(rootDir, 'public');
  const seedPath = options.seedPath || path.join(rootDir, 'data', 'apps.seed.json');
  const versionPath = options.versionPath || path.join(rootDir, 'version.json');
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(rootDir, 'data');
  const adminPin = options.adminPin ?? process.env.ADMIN_PIN ?? 'danmin2026';

  const store = new AppStore({ dataDir, seedPath });
  store.init();

  const healthMonitor = new HealthMonitor({
    ttlMs: options.healthTtlMs ?? 25_000,
    fetchImpl: options.fetchImpl || globalThis.fetch,
  });

  const adminLimiter = new SlidingRateLimiter(20, 60_000);
  const authLimiter = new SlidingRateLimiter(30, 60_000);
  const forceProbeLimiter = new SlidingRateLimiter(12, 60_000);

  function loadVersion() {
    try {
      return JSON.parse(fs.readFileSync(versionPath, 'utf8'));
    } catch {
      return { version: '1.1.0', build: 'unknown', name: '단민 앱 포털', features: [] };
    }
  }

  function extractToken(req, urlObj) {
    const authHeader = req.headers['authorization'] || '';
    if (authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    const tokenParam = urlObj?.searchParams?.get('token');
    if (tokenParam) return tokenParam.trim();
    return '';
  }

  function getAuthenticatedUser(req, urlObj) {
    const token = extractToken(req, urlObj);
    if (!token) return null;
    return store.getUserByToken(token);
  }

  function verifyAdmin(req, urlObj) {
    // 1) Bearer 토큰 검증: 'admin' 역할 또는 'mvkotinet' / '단민러브' 최고관리자
    const user = getAuthenticatedUser(req, urlObj);
    if (user && (user.role === 'admin' || user.username === 'mvkotinet' || user.username === '단민러브')) {
      return true;
    }
    // 2) 레거시 X-Admin-Pin 헤더 검증
    const provided = req.headers['x-admin-pin'] || '';
    return Boolean(adminPin) && timingSafeCompare(provided, adminPin);
  }

  async function serveStaticFile(req, res, filePath, extraHeaders = {}) {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(path.resolve(publicDir))) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }
    try {
      const stat = await fsp.stat(resolved);
      if (!stat.isFile()) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        ...extraHeaders,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(resolved).pipe(res);
    } catch {
      sendJson(res, 404, { error: 'Not Found' });
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://localhost');
      const pathname = urlObj.pathname;
      const method = (req.method || 'GET').toUpperCase();
      const ip = getClientIp(req);
      const ua = req.headers['user-agent'] || '';

      // 1) Health & Version
      if (pathname === '/api/healthz' && (method === 'GET' || method === 'HEAD')) {
        const apps = store.listApps();
        const customCount = apps.filter((a) => a.group === 'custom').length;
        const infraCount = apps.filter((a) => a.group === 'infra').length;
        if (method === 'HEAD') {
          setSecurityHeaders(res);
          res.writeHead(200, { 'Cache-Control': 'no-cache, no-store, must-revalidate' });
          res.end();
          return;
        }
        sendJson(res, 200, {
          status: 'ok',
          kst: getKstNowString(),
          kstDate: getKstDateString(),
          appsTotal: apps.length,
          customCount,
          infraCount,
        });
        return;
      }

      if ((pathname === '/api/version' || pathname === '/version.json') && (method === 'GET' || method === 'HEAD')) {
        if (method === 'HEAD') {
          setSecurityHeaders(res);
          res.writeHead(200, { 'Cache-Control': 'no-cache, no-store, must-revalidate' });
          res.end();
          return;
        }
        sendJson(res, 200, loadVersion());
        return;
      }

      // 2) PWA Core Assets (Strict no-store + Service-Worker-Allowed)
      if (pathname === '/manifest.json' && (method === 'GET' || method === 'HEAD')) {
        await serveStaticFile(req, res, path.join(publicDir, 'manifest.json'), {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        return;
      }

      if (pathname === '/sw.js' && (method === 'GET' || method === 'HEAD')) {
        await serveStaticFile(req, res, path.join(publicDir, 'sw.js'), {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Service-Worker-Allowed': '/',
        });
        return;
      }

      // 3) Apps Catalog API (Protected Gate: Login or Admin Required)
      if (pathname === '/api/apps' && method === 'GET') {
        const user = getAuthenticatedUser(req, urlObj);
        const hasPin = Boolean(adminPin) && timingSafeCompare(req.headers['x-admin-pin'] || '', adminPin);
        if (!user && !hasPin) {
          sendJson(res, 401, { error: '로그인이 필요한 비공개 서비스입니다. 먼저 로그인해 주세요.' });
          return;
        }
        const apps = store.listApps();
        sendJson(res, 200, {
          kst: getKstNowString(),
          kstDate: getKstDateString(),
          total: apps.length,
          summary: {
            custom: apps.filter((a) => a.group === 'custom').length,
            infra: apps.filter((a) => a.group === 'infra').length,
            ds1019: apps.filter((a) => a.nas === 'DS1019+').length,
            ds920: apps.filter((a) => a.nas === 'DS920+').length,
            vercel: apps.filter((a) => Boolean(a.vercelUrl)).length,
          },
          apps,
        });
        return;
      }

      // 4) Live Status Probe API (Protected Gate: Login or Admin Required)
      if (pathname === '/api/status' && method === 'GET') {
        const user = getAuthenticatedUser(req, urlObj);
        const hasPin = Boolean(adminPin) && timingSafeCompare(req.headers['x-admin-pin'] || '', adminPin);
        if (!user && !hasPin) {
          sendJson(res, 401, { error: '로그인이 필요한 비공개 서비스입니다. 먼저 로그인해 주세요.' });
          return;
        }
        const force = urlObj.searchParams.get('force') === '1';
        if (force && !forceProbeLimiter.allow(ip)) {
          sendJson(res, 429, { error: '상태 새로고침 요청이 너무 많습니다. 잠시 후 다시 시도하세요.' });
          return;
        }
        const statusData = await healthMonitor.checkAll(store.listApps(), { force });
        sendJson(res, 200, statusData);
        return;
      }

      // 5) User Authentication & Session APIs
      if (pathname === '/api/auth/register' && method === 'POST') {
        if (!authLimiter.allow(ip)) {
          sendJson(res, 429, { error: '회원가입 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const data = await store.registerUser(body);
          await store.recordAudit({
            action: 'REGISTER_SUCCESS',
            target: data.user.username,
            ip,
            ua,
            detail: `Role: ${data.user.role}`,
          });
          sendJson(res, 201, { ok: true, ...data });
        } catch (err) {
          sendJson(res, 400, { error: err.message });
        }
        return;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        if (!authLimiter.allow(ip)) {
          sendJson(res, 429, { error: '로그인 시도 횟수를 초과했습니다. 1분 후 다시 시도해 주세요.' });
          return;
        }
        const body = await readJsonBody(req);
        try {
          const data = await store.authenticateUser(body?.username, body?.password, adminPin);
          await store.recordAudit({
            action: 'LOGIN_SUCCESS',
            target: data.user.username,
            ip,
            ua,
            detail: `Role: ${data.user.role}`,
          });
          sendJson(res, 200, { ok: true, ...data });
        } catch (err) {
          await store.recordAudit({
            action: 'LOGIN_FAIL',
            target: body?.username || 'unknown',
            ip,
            ua,
            status: 'DENIED',
            detail: err.message,
          });
          sendJson(res, 401, { error: err.message });
        }
        return;
      }

      if (pathname === '/api/auth/me' && method === 'GET') {
        const user = getAuthenticatedUser(req, urlObj);
        if (!user) {
          sendJson(res, 401, { error: '로그인이 필요합니다.' });
          return;
        }
        sendJson(res, 200, { ok: true, user });
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        const token = extractToken(req, urlObj);
        await store.invalidateToken(token);
        sendJson(res, 200, { ok: true, message: '성공적으로 로그아웃되었습니다.' });
        return;
      }

      // 6) Admin Auth Verify & Audit Logs
      if (pathname === '/api/admin/verify' && method === 'POST') {
        if (!adminLimiter.allow(ip)) {
          sendJson(res, 429, { error: '시도 횟수를 초과했습니다. 1분 후 다시 시도하세요.' });
          return;
        }
        const body = await readJsonBody(req);
        const ok = timingSafeCompare(body?.pin || '', adminPin) || verifyAdmin(req, urlObj);
        await store.recordAudit({
          action: ok ? 'ADMIN_VERIFY_OK' : 'ADMIN_VERIFY_FAIL',
          target: 'admin',
          ip,
          ua,
          status: ok ? 'OK' : 'DENIED',
        });
        if (!ok) {
          sendJson(res, 401, { error: '관리자 PIN이 일치하지 않습니다.' });
          return;
        }
        sendJson(res, 200, { ok: true, kst: getKstNowString() });
        return;
      }

      if (pathname === '/api/admin/audit' && method === 'GET') {
        if (!verifyAdmin(req, urlObj)) {
          sendJson(res, 401, { error: '관리자 인증이 필요합니다.' });
          return;
        }
        sendJson(res, 200, { logs: store.listAudit(80), kst: getKstNowString() });
        return;
      }

      // 7) Admin CRUD on /api/apps
      if (pathname === '/api/apps' && method === 'POST') {
        if (!adminLimiter.allow(ip)) {
          sendJson(res, 429, { error: '요청이 너무 많습니다.' });
          return;
        }
        if (!verifyAdmin(req, urlObj)) {
          await store.recordAudit({ action: 'APP_CREATE_DENIED', target: 'apps', ip, ua, status: 'DENIED' });
          sendJson(res, 401, { error: '관리자 인증(로그인 또는 PIN)이 필요합니다.' });
          return;
        }
        const body = await readJsonBody(req);
        const created = await store.addApp(body);
        healthMonitor.invalidate();
        await store.recordAudit({ action: 'APP_CREATED', target: created.id, ip, ua, detail: created.url });
        sendJson(res, 201, { app: created });
        return;
      }

      if (pathname === '/api/apps/reset' && method === 'POST') {
        if (!verifyAdmin(req, urlObj)) {
          sendJson(res, 401, { error: '관리자 인증(로그인 또는 PIN)이 필요합니다.' });
          return;
        }
        const apps = await store.resetToSeed();
        healthMonitor.invalidate();
        await store.recordAudit({ action: 'APPS_RESET_SEED', target: 'all', ip, ua });
        sendJson(res, 200, { apps });
        return;
      }

      const appIdMatch = pathname.match(/^\/api\/apps\/([a-zA-Z0-9_-]{1,64})$/);
      if (appIdMatch) {
        const appId = appIdMatch[1];
        if (method === 'PUT') {
          if (!verifyAdmin(req, urlObj)) {
            await store.recordAudit({ action: 'APP_UPDATE_DENIED', target: appId, ip, ua, status: 'DENIED' });
            sendJson(res, 401, { error: '관리자 인증(로그인 또는 PIN)이 필요합니다.' });
            return;
          }
          const body = await readJsonBody(req);
          const updated = await store.updateApp(appId, body);
          if (!updated) {
            sendJson(res, 404, { error: '대상 앱을 찾을 수 없습니다.' });
            return;
          }
          healthMonitor.invalidate();
          await store.recordAudit({ action: 'APP_UPDATED', target: appId, ip, ua, detail: updated.url });
          sendJson(res, 200, { app: updated });
          return;
        }
        if (method === 'DELETE') {
          if (!verifyAdmin(req, urlObj)) {
            await store.recordAudit({ action: 'APP_DELETE_DENIED', target: appId, ip, ua, status: 'DENIED' });
            sendJson(res, 401, { error: '관리자 인증(로그인 또는 PIN)이 필요합니다.' });
            return;
          }
          const removed = await store.deleteApp(appId);
          if (!removed) {
            sendJson(res, 404, { error: '대상 앱을 찾을 수 없습니다.' });
            return;
          }
          healthMonitor.invalidate();
          await store.recordAudit({ action: 'APP_DELETED', target: appId, ip, ua, detail: removed.name });
          sendJson(res, 200, { deleted: removed });
          return;
        }
      }

      // 7) Static Frontend Assets
      if (pathname === '/' || pathname === '/index.html') {
        await serveStaticFile(req, res, path.join(publicDir, 'index.html'), {
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        return;
      }

      if (pathname.startsWith('/static/')) {
        const rel = decodeURIComponent(pathname.slice(1));
        const isIcon = rel.endsWith('.png') || rel.endsWith('.ico');
        await serveStaticFile(req, res, path.join(publicDir, rel), {
          'Cache-Control': isIcon ? 'public, max-age=604800' : 'no-cache, must-revalidate',
        });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const code = err?.statusCode || (err?.message?.includes('필수') || err?.message?.includes('형식') || err?.message?.includes('주소') ? 400 : 500);
      sendJson(res, code, { error: err?.message || 'Internal Server Error' });
    }
  });

  return { server, store, healthMonitor };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8096);
  const { server } = createAppServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`[DanminApps ${getKstNowString()}] Server listening on 0.0.0.0:${port}`);
  });
}

module.exports = { createAppServer };
