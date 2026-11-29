/**
 * SSRF 방어 기반 실시간 앱 상태 측정기 (내부 LAN 우선 ➔ 공인 HTTPS 폴백, TTL 캐시).
 */
const { getKstNowString } = require('./store');

const ALLOWED_PUBLIC_SUFFIXES = ['.danminlove.com', '.vercel.app'];
const ALLOWED_LAN_HOSTS = new Set(['192.168.0.44', '192.168.0.96', '192.168.0.1']);

function isProbeAllowed(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol === 'https:') {
      const host = u.hostname.toLowerCase();
      return host === 'danminlove.com' || ALLOWED_PUBLIC_SUFFIXES.some((s) => host.endsWith(s));
    }
    if (u.protocol === 'http:') {
      return ALLOWED_LAN_HOSTS.has(u.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

function classifyHttpStatus(code) {
  if (code >= 200 && code < 400) return 'online';
  if (code === 401 || code === 403 || code === 405) return 'online';
  if (code === 404) return 'degraded';
  return 'offline';
}

async function fetchWithTimeout(fetchImpl, targetUrl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = Date.now();
  try {
    const res = await fetchImpl(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': 'DanminAppsHub/1.0 HealthProbe' },
    });
    const latencyMs = Date.now() - start;
    // Consume/cancel body to prevent socket leaks
    if (res.body && typeof res.body.cancel === 'function') {
      res.body.cancel().catch(() => {});
    }
    return { ok: true, httpCode: res.status, latencyMs };
  } catch (err) {
    return { ok: false, httpCode: 0, latencyMs: Date.now() - start, error: err?.name || 'ERR' };
  } finally {
    clearTimeout(timer);
  }
}

async function probeSingleApp(app, fetchImpl = globalThis.fetch) {
  if (app.kind === 'self') {
    return {
      id: app.id,
      status: 'online',
      httpCode: 200,
      latencyMs: 1,
      via: 'self',
      checkedAtKst: getKstNowString(),
    };
  }

  // 웹 포트가 없는 순수 백그라운드 데몬(동기화 워커, VPN, 파일 감시 워커 등)은 타 앱 URL 오프로브 방지
  if (app.kind === 'daemon' && !app.internalPort) {
    return {
      id: app.id,
      status: 'daemon',
      httpCode: 0,
      latencyMs: null,
      via: 'daemon',
      checkedAtKst: getKstNowString(),
    };
  }

  const healthPath = app.healthPath && app.healthPath.startsWith('/') ? app.healthPath : '/';
  const candidates = [];

  // 1) NAS 내부 HTTP LAN 주소 우선 (Hairpin NAT 회피 & 초저지연 <5ms)
  if (app.internalHost && app.internalPort && app.internalPort !== 9443 && app.internalPort !== 443) {
    const lanUrl = `http://${app.internalHost}:${app.internalPort}${healthPath}`;
    if (isProbeAllowed(lanUrl)) {
      candidates.push({ url: lanUrl, via: 'lan', timeout: 1400 });
    }
  }

  // 2) 공인 HTTPS 도메인 폴백
  if (app.url && isProbeAllowed(app.url)) {
    let pubUrl = app.url;
    try {
      const parsed = new URL(app.url);
      if (parsed.pathname === '/' && healthPath !== '/') {
        pubUrl = `${parsed.origin}${healthPath}`;
      }
    } catch {
      // keep raw app.url
    }
    candidates.push({ url: pubUrl, via: 'https', timeout: 2800 });
  }

  if (candidates.length === 0) {
    return {
      id: app.id,
      status: app.kind === 'daemon' ? 'daemon' : 'unknown',
      httpCode: 0,
      latencyMs: null,
      via: 'none',
      checkedAtKst: getKstNowString(),
    };
  }

  let lastResult = null;
  for (const c of candidates) {
    const res = await fetchWithTimeout(fetchImpl, c.url, c.timeout);
    if (res.ok) {
      let status;
      if (app.kind === 'daemon' && res.httpCode >= 500) {
        status = 'daemon';
      } else if (app.kind === 'api' && res.httpCode === 400) {
        // JSON-RPC / POST 전용 API 엔드포인트(예: Aria2 :6800/jsonrpc)의 GET 400 응답은 서버 정상 가동 판정
        status = 'online';
      } else {
        status = classifyHttpStatus(res.httpCode);
      }
      // If LAN got 502/503 or bad status, no need to retry public unless network failed
      return {
        id: app.id,
        status,
        httpCode: res.httpCode,
        latencyMs: res.latencyMs,
        via: c.via,
        checkedAtKst: getKstNowString(),
      };
    }
    lastResult = { ...res, via: c.via };
  }

  return {
    id: app.id,
    status: app.kind === 'daemon' ? 'daemon' : 'offline',
    httpCode: lastResult?.httpCode || 0,
    latencyMs: lastResult?.latencyMs ?? null,
    via: lastResult?.via || 'none',
    checkedAtKst: getKstNowString(),
  };
}

class HealthMonitor {
  constructor({ ttlMs = 25_000, fetchImpl = globalThis.fetch } = {}) {
    this.ttlMs = ttlMs;
    this.fetchImpl = fetchImpl;
    this.cache = null;
    this.cacheAt = 0;
    this.inflight = null;
  }

  async checkAll(apps, { force = false } = {}) {
    const now = Date.now();
    if (!force && this.cache && now - this.cacheAt < this.ttlMs) {
      return this.cache;
    }
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      const results = await Promise.all(apps.map((app) => probeSingleApp(app, this.fetchImpl)));
      const byId = {};
      let online = 0;
      let offline = 0;
      let daemon = 0;
      for (const r of results) {
        byId[r.id] = r;
        if (r.status === 'online') online++;
        else if (r.status === 'daemon') daemon++;
        else offline++;
      }
      const payload = {
        checkedAtKst: getKstNowString(),
        ttlSeconds: Math.round(this.ttlMs / 1000),
        summary: { total: results.length, online, daemon, offline },
        statuses: byId,
      };
      this.cache = payload;
      this.cacheAt = Date.now();
      return payload;
    })().finally(() => {
      this.inflight = null;
    });

    return this.inflight;
  }

  invalidate() {
    this.cache = null;
    this.cacheAt = 0;
  }
}

module.exports = {
  HealthMonitor,
  isProbeAllowed,
  classifyHttpStatus,
  probeSingleApp,
};
