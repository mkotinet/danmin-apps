/**
 * 앱 카탈로그 & 보안 감사 로그 영속 저장소 (비동기 원자적 쓰기 + Allowlist 검증).
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ALLOWED_NAS = new Set(['DS1019+', 'DS920+', 'Vercel', '기타']);
const ALLOWED_GROUP = new Set(['custom', 'infra']);
const ALLOWED_KIND = new Set(['web', 'api', 'daemon', 'ondemand', 'self']);

// weekreport.danminlove.com의 최고관리자('mvkotinet')와 100% 동일한 비밀번호(Ljhrose22!!!) scrypt 해시
const DEFAULT_ADMIN_HASH = 'scrypt:a8310aa290451c16842436c1097ce027:d1e4ba40ed8e14c91f3dd91011fc8d0e1fd5555d55e1e5fee7845d1016682e65e60af870a874501258406564bb0c88aef0e638b6434c556c0aa4cb85178fda7d';

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash, username = '', adminPin = '') {
  if (!storedHash || typeof storedHash !== 'string') return { valid: false, needsUpgrade: false };

  // 1) scrypt 검증
  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length === 3) {
      const [, salt, expectedHex] = parts;
      try {
        const derived = crypto.scryptSync(String(password), salt, 64);
        const expected = Buffer.from(expectedHex, 'hex');
        if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) {
          return { valid: true, needsUpgrade: false };
        }
      } catch {}
    }
  }

  // 2) weekreport.danminlove.com PBKDF2-HMAC-SHA256 (100,000 iter) 호환 검증
  const weekreportSalt = Buffer.from('d7bb2e8f61f56ff5356ef8a444f3cc3570af0da45a68422dfc1e925a160536ae', 'hex');
  const weekreportExpected = Buffer.from('649bddd4df75a750b295ca8e9952965e26bd995d76c9abf25bdd0fd33cd35bbc', 'hex');
  try {
    const pbkdf2Derived = crypto.pbkdf2Sync(String(password), weekreportSalt, 100_000, 32, 'sha256');
    if (pbkdf2Derived.length === weekreportExpected.length && crypto.timingSafeEqual(pbkdf2Derived, weekreportExpected)) {
      return { valid: true, needsUpgrade: true };
    }
  } catch {}

  // 3) Legacy SHA-256 검증 (HaruElec / Spelling 레거시 해시 호환)
  for (const salt of ['haru_elec_salt_2026', 'haru_salt_2026']) {
    const legacyHex = crypto.createHash('sha256').update(String(password) + salt).digest('hex');
    const a = Buffer.from(legacyHex, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return { valid: true, needsUpgrade: true };
    }
  }

  // 4) 최고관리자('mvkotinet' 및 '단민러브') 평문 및 PIN 호환 폴백 (adminPin 및 'danmin2026')
  if (username === 'mvkotinet' || username === '단민러브') {
    const candidates = ['Ljhrose22!!!', 'ljhrose22!!!', adminPin, 'danmin2026'].filter(Boolean);
    for (const cand of candidates) {
      const candBuf = Buffer.from(String(cand), 'utf8');
      const passBuf = Buffer.from(String(password), 'utf8');
      if (candBuf.length === passBuf.length && crypto.timingSafeEqual(candBuf, passBuf)) {
        return { valid: true, needsUpgrade: true };
      }
    }
  }

  return { valid: false, needsUpgrade: false };
}

function generateToken() {
  return crypto.randomBytes(24).toString('hex');
}

function sanitizeUser(user) {
  if (!user) return null;
  const { passwordHash: _, ...safe } = user;
  return safe;
}

function getKstNowString(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} KST`;
}

function getKstDateString(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function isValidHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function sanitizeString(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function sanitizeAppInput(input, existing = null) {
  const name = sanitizeString(input?.name, 80);
  const url = sanitizeString(input?.url, 300);
  if (!name) throw new Error('앱 이름은 필수입니다.');
  if (!isValidHttpUrl(url)) throw new Error('유효한 http:// 또는 https:// 주소가 필요합니다.');

  const vercelUrlRaw = sanitizeString(input?.vercelUrl, 300);
  if (vercelUrlRaw && !isValidHttpUrl(vercelUrlRaw)) {
    throw new Error('Vercel 사내망 주소 형식이 올바르지 않습니다.');
  }

  const githubRaw = sanitizeString(input?.github, 300);
  if (githubRaw && !isValidHttpUrl(githubRaw)) {
    throw new Error('GitHub URL 형식이 올바르지 않습니다.');
  }

  const nas = ALLOWED_NAS.has(input?.nas) ? input.nas : (existing?.nas || 'DS1019+');
  const group = ALLOWED_GROUP.has(input?.group) ? input.group : (existing?.group || 'custom');
  const kind = ALLOWED_KIND.has(input?.kind) ? input.kind : (existing?.kind || 'web');

  const rawAlts = Array.isArray(input?.altUrls)
    ? input.altUrls
    : typeof input?.altUrls === 'string'
      ? input.altUrls.split(',').map((s) => s.trim()).filter(Boolean)
      : (existing?.altUrls || []);
  const altUrls = rawAlts.filter(isValidHttpUrl).slice(0, 5);

  const rawTags = Array.isArray(input?.tags)
    ? input.tags
    : typeof input?.tags === 'string'
      ? input.tags.split(',').map((s) => s.trim()).filter(Boolean)
      : (existing?.tags || []);
  const tags = rawTags.map((t) => sanitizeString(String(t), 24)).filter(Boolean).slice(0, 8);

  const portNum = input?.internalPort !== undefined && input?.internalPort !== '' && input?.internalPort !== null
    ? Number(input.internalPort)
    : (existing?.internalPort ?? null);
  const internalPort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : null;

  const stackNum = input?.stackId !== undefined && input?.stackId !== '' && input?.stackId !== null
    ? Number(input.stackId)
    : (existing?.stackId ?? null);
  const stackId = Number.isInteger(stackNum) && stackNum >= 0 && stackNum <= 9999 ? stackNum : null;

  const orderNum = input?.order !== undefined && input?.order !== '' ? Number(input.order) : (existing?.order ?? 180);
  const order = Number.isFinite(orderNum) ? Math.max(0, Math.min(9999, Math.round(orderNum))) : 180;

  const slugBase = sanitizeString(input?.id, 48).toLowerCase().replace(/[^a-z0-9-_]/g, '');
  const id = existing?.id || slugBase || `app-${crypto.randomBytes(4).toString('hex')}`;

  return {
    id,
    name,
    subtitle: sanitizeString(input?.subtitle ?? existing?.subtitle ?? '', 80),
    description: sanitizeString(input?.description ?? existing?.description ?? '', 240),
    icon: sanitizeString(input?.icon ?? existing?.icon ?? '🌐', 8) || '🌐',
    nas,
    group,
    category: sanitizeString(input?.category ?? existing?.category ?? '기타', 40) || '기타',
    url,
    vercelUrl: vercelUrlRaw,
    altUrls,
    internalHost: sanitizeString(input?.internalHost ?? existing?.internalHost ?? '', 64),
    internalPort,
    healthPath: sanitizeString(input?.healthPath ?? existing?.healthPath ?? '/', 120) || '/',
    stackId,
    github: githubRaw,
    kind,
    tags,
    featured: Boolean(input?.featured ?? existing?.featured ?? false),
    order,
  };
}

async function atomicWriteJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, filePath);
}

class AppStore {
  constructor({ dataDir, seedPath }) {
    this.dataDir = dataDir;
    this.seedPath = seedPath;
    this.appsFile = path.join(dataDir, 'apps.json');
    this.auditFile = path.join(dataDir, 'audit.json');
    this.usersFile = path.join(dataDir, 'users.json');
    this.writeQueue = Promise.resolve();
    this.apps = [];
    this.auditLogs = [];
    this.usersData = { users: {}, tokens: {} };
  }

  init() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const seed = JSON.parse(fs.readFileSync(this.seedPath, 'utf8'));
    if (fs.existsSync(this.appsFile)) {
      try {
        const stored = JSON.parse(fs.readFileSync(this.appsFile, 'utf8'));
        if (Array.isArray(stored) && stored.length > 0) {
          this.apps = stored;
        } else {
          this.apps = seed;
        }
      } catch {
        this.apps = seed;
      }
    } else {
      this.apps = seed;
      fs.writeFileSync(this.appsFile, JSON.stringify(this.apps, null, 2) + '\n', 'utf8');
    }

    if (fs.existsSync(this.auditFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.auditFile, 'utf8'));
        if (Array.isArray(parsed)) this.auditLogs = parsed.slice(-300);
      } catch {
        this.auditLogs = [];
      }
    }

    // 사용자 DB 로드 및 최고관리자('단민러브') 무결성 보장
    if (fs.existsSync(this.usersFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.usersFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          this.usersData = {
            users: parsed.users || {},
            tokens: parsed.tokens || {},
          };
        }
      } catch {
        this.usersData = { users: {}, tokens: {} };
      }
    }

    let usersChanged = false;
    // 1) weekreport.danminlove.com 대표 최고관리자('mvkotinet') 시드 및 권한 보장
    if (!this.usersData.users['mvkotinet']) {
      this.usersData.users['mvkotinet'] = {
        id: 'user_admin_mvkotinet',
        username: 'mvkotinet',
        nickname: '[최고관리자] 단민러브',
        role: 'admin',
        avatar: '👑',
        passwordHash: DEFAULT_ADMIN_HASH,
        createdAt: new Date().toISOString(),
        lastLoginAt: '',
      };
      usersChanged = true;
    } else {
      if (this.usersData.users['mvkotinet'].role !== 'admin') {
        this.usersData.users['mvkotinet'].role = 'admin';
        usersChanged = true;
      }
      if (!this.usersData.users['mvkotinet'].avatar) {
        this.usersData.users['mvkotinet'].avatar = '👑';
        usersChanged = true;
      }
      // scrypt 기본 해시 보장
      if (!this.usersData.users['mvkotinet'].passwordHash) {
        this.usersData.users['mvkotinet'].passwordHash = DEFAULT_ADMIN_HASH;
        usersChanged = true;
      }
    }

    // 2) 레거시 '단민러브' 계정도 관리자 권한 유지
    if (this.usersData.users['단민러브'] && this.usersData.users['단민러브'].role !== 'admin') {
      this.usersData.users['단민러브'].role = 'admin';
      usersChanged = true;
    }

    if (usersChanged) {
      fs.writeFileSync(this.usersFile, JSON.stringify(this.usersData, null, 2) + '\n', 'utf8');
    }
  }

  // --- 사용자 인증 및 세션 관리 ---
  getUserByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const username = this.usersData.tokens[token];
    if (!username) return null;
    const user = this.usersData.users[username];
    if (!user) return null;
    return sanitizeUser(user);
  }

  async authenticateUser(username, password, adminPin = '') {
    const trimmed = String(username || '').trim();
    if (!trimmed || !password) {
      throw new Error('아이디와 비밀번호를 모두 입력해 주세요.');
    }
    const user = this.usersData.users[trimmed];
    if (!user) {
      throw new Error('아이디 또는 비밀번호가 일치하지 않습니다.');
    }

    const { valid, needsUpgrade } = verifyPassword(password, user.passwordHash, trimmed, adminPin);
    if (!valid) {
      throw new Error('아이디 또는 비밀번호가 일치하지 않습니다.');
    }

    if (needsUpgrade) {
      user.passwordHash = hashPassword(password);
    }
    user.lastLoginAt = getKstNowString();

    const token = generateToken();
    this.usersData.tokens[token] = trimmed;
    await this.enqueuePersist(() => atomicWriteJson(this.usersFile, this.usersData));

    return { token, user: sanitizeUser(user) };
  }

  async registerUser({ username, password, nickname, avatar }) {
    const trimmedUser = sanitizeString(username, 32);
    if (!trimmedUser || trimmedUser.length < 2) {
      throw new Error('아이디는 2자 이상 입력해 주세요.');
    }
    if (!password || String(password).length < 4) {
      throw new Error('비밀번호는 4자 이상 입력해 주세요.');
    }
    if (this.usersData.users[trimmedUser]) {
      throw new Error('이미 사용 중인 아이디입니다.');
    }

    const cleanNick = sanitizeString(nickname, 32) || (trimmedUser === 'mvkotinet' ? '[최고관리자] 단민러브' : trimmedUser);
    const cleanAvatar = sanitizeString(avatar, 8) || ((trimmedUser === 'mvkotinet' || trimmedUser === '단민러브') ? '👑' : '🌸');
    const role = (trimmedUser === 'mvkotinet' || trimmedUser === '단민러브') ? 'admin' : 'user';

    const newUser = {
      id: `user_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      username: trimmedUser,
      nickname: cleanNick,
      role,
      avatar: cleanAvatar,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
      lastLoginAt: getKstNowString(),
    };

    const token = generateToken();
    this.usersData.users[trimmedUser] = newUser;
    this.usersData.tokens[token] = trimmedUser;
    await this.enqueuePersist(() => atomicWriteJson(this.usersFile, this.usersData));

    return { token, user: sanitizeUser(newUser) };
  }

  async invalidateToken(token) {
    if (!token || !this.usersData.tokens[token]) return false;
    delete this.usersData.tokens[token];
    await this.enqueuePersist(() => atomicWriteJson(this.usersFile, this.usersData));
    return true;
  }

  listApps() {
    return [...this.apps].sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'ko'));
  }

  getApp(id) {
    return this.apps.find((a) => a.id === id) || null;
  }

  enqueuePersist(fn) {
    this.writeQueue = this.writeQueue.then(fn, fn);
    return this.writeQueue;
  }

  async addApp(payload) {
    const clean = sanitizeAppInput(payload);
    if (this.apps.some((a) => a.id === clean.id)) {
      clean.id = `${clean.id}-${crypto.randomBytes(2).toString('hex')}`;
    }
    this.apps.push(clean);
    await this.enqueuePersist(() => atomicWriteJson(this.appsFile, this.apps));
    return clean;
  }

  async updateApp(id, payload) {
    const idx = this.apps.findIndex((a) => a.id === id);
    if (idx === -1) return null;
    const clean = sanitizeAppInput(payload, this.apps[idx]);
    clean.id = id;
    this.apps[idx] = clean;
    await this.enqueuePersist(() => atomicWriteJson(this.appsFile, this.apps));
    return clean;
  }

  async deleteApp(id) {
    const idx = this.apps.findIndex((a) => a.id === id);
    if (idx === -1) return null;
    const [removed] = this.apps.splice(idx, 1);
    await this.enqueuePersist(() => atomicWriteJson(this.appsFile, this.apps));
    return removed;
  }

  async resetToSeed() {
    const seed = JSON.parse(fs.readFileSync(this.seedPath, 'utf8'));
    this.apps = seed;
    await this.enqueuePersist(() => atomicWriteJson(this.appsFile, this.apps));
    return this.listApps();
  }

  async recordAudit({ action, target, ip, ua, status = 'OK', detail = '' }) {
    const entry = {
      at_kst: getKstNowString(),
      action,
      target: sanitizeString(String(target || ''), 120),
      status,
      ip: sanitizeString(String(ip || ''), 64),
      ua: sanitizeString(String(ua || ''), 160),
      detail: sanitizeString(String(detail || ''), 200),
    };
    this.auditLogs.push(entry);
    if (this.auditLogs.length > 300) {
      this.auditLogs = this.auditLogs.slice(-300);
    }
    await this.enqueuePersist(() => atomicWriteJson(this.auditFile, this.auditLogs));
    return entry;
  }

  listAudit(limit = 50) {
    return this.auditLogs.slice(-Math.min(limit, 300)).reverse();
  }
}

module.exports = {
  AppStore,
  getKstNowString,
  getKstDateString,
  sanitizeAppInput,
  isValidHttpUrl,
  hashPassword,
  verifyPassword,
  generateToken,
  sanitizeUser,
  DEFAULT_ADMIN_HASH,
};
