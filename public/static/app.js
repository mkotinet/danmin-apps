/* ==========================================================================
   단민 앱 포털 (Danmin Apps Hub) — Frontend Controller
   Zero Inline Scripts (Strict CSP) · PWA · Live Rollover · Mobile/PC Dual Opt
   ========================================================================== */

(() => {
  'use strict';

  // 1) Rule 15: beforeinstallprompt 최우선 캡처
  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const dismissed = localStorage.getItem('danmin_pwa_banner_dismissed') === '1';
    if (!dismissed && !isStandalone()) {
      const banner = document.getElementById('pwaInstallBanner');
      if (banner) banner.classList.remove('hidden');
    }
  });

  function isStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  // 2) Rule 4: 한국 표준시(KST) 헬퍼
  function getKstDateString(date = new Date()) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDisplayUrl(raw) {
    try {
      const u = new URL(raw);
      return u.host + (u.pathname === '/' ? '' : u.pathname);
    } catch {
      return raw || '';
    }
  }

  const CLIENT_VERSION =
    document.querySelector('meta[name="app-version"]')?.getAttribute('content') || '1.1.0';

  const isMobileViewport = () => window.matchMedia('(max-width: 768px)').matches;

  function getCategoryIcon(cat) {
    const c = String(cat || '').toLowerCase();
    if (c.includes('엔지니어링') || c.includes('시방') || c.includes('도면')) return '📐';
    if (c.includes('학습') || c.includes('교육') || c.includes('맞춤법') || c.includes('공부') || c.includes('단어')) return '📚';
    if (c.includes('업무') || c.includes('생산') || c.includes('보고') || c.includes('관리') || c.includes('차량')) return '💼';
    if (c.includes('미디어') || c.includes('도구') || c.includes('스트리밍') || c.includes('영상') || c.includes('음악')) return '🎬';
    if (c.includes('인프라') || c.includes('포털') || c.includes('시스템') || c.includes('도커') || c.includes('dns')) return '⚙️';
    if (c.includes('가족') || c.includes('생활') || c.includes('건강') || c.includes('케어')) return '🏡';
    return '📂';
  }

  const state = {
    apps: [],
    statuses: {},
    statusSummary: null,
    checkedAtKst: '',
    activeTab: localStorage.getItem('danmin_apps_tab') || 'custom',
    activeCategory: '전체',
    searchQuery: '',
    onlyOnline: false,
    onlyVercel: false,
    groupMode: localStorage.getItem('danmin_apps_group_mode') || 'category', // 'category' | 'nas' | 'none'
    viewMode: localStorage.getItem('danmin_apps_view') || 'card',
    theme: localStorage.getItem('danmin_apps_theme') || 'dark',
    topbarCollapsed: localStorage.getItem('danmin_apps_topbar_collapsed') === '1',
    filtersCollapsed: isMobileViewport(),
    isFullscreen: false,
    favorites: new Set(JSON.parse(localStorage.getItem('danmin_apps_favorites') || '[]')),
    lastKstDate: getKstDateString(),
    versionMeta: null,
    loadingStatus: false,
    token: localStorage.getItem('danmin_auth_token') || '',
    currentUser: (() => {
      try {
        return JSON.parse(localStorage.getItem('danmin_auth_user') || 'null');
      } catch {
        return null;
      }
    })(),
  };

  // DOM Cache
  const $ = (id) => document.getElementById(id);

  function showToast(msg, durationMs = 2600) {
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, durationMs);
  }

  async function copyText(text, label = '주소') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`📋 ${label} 복사됨: ${formatDisplayUrl(text)}`);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(`📋 ${label} 복사됨`);
    }
  }

  // 3) Theme, Topbar, Filters, Fullscreen, ViewMode (Rule 19)
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', state.theme === 'dark' ? '#0b0f17' : '#f4f6fa');
    localStorage.setItem('danmin_apps_theme', state.theme);
  }

  function updateTopbarState() {
    const topbar = $('topbar');
    const summary = $('collapsedSummary');
    const btn = $('btnToggleTopbar');
    if (!topbar) return;
    topbar.classList.toggle('collapsed', state.topbarCollapsed);
    if (summary) summary.classList.toggle('hidden', !state.topbarCollapsed);
    if (btn) btn.textContent = state.topbarCollapsed ? '▼ 펼치기' : '▲ 접기';
    updateCollapsedSummaryBadge();
    localStorage.setItem('danmin_apps_topbar_collapsed', state.topbarCollapsed ? '1' : '0');
  }

  function updateCollapsedSummaryBadge() {
    const badge = $('collapsedQueryBadge');
    if (!badge) return;
    const tabNames = {
      custom: '직접 개발 앱',
      all: '전체 앱',
      'DS920+': 'DS920+',
      'DS1019+': 'DS1019+',
      infra: 'NAS 인프라',
      favorites: '★ 즐겨찾기',
    };
    const groupNames = {
      category: '카테고리별',
      nas: 'NAS별',
      none: '단일목록',
    };
    const parts = [tabNames[state.activeTab] || state.activeTab];
    if (state.groupMode) parts.push(groupNames[state.groupMode] || state.groupMode);
    if (state.activeCategory !== '전체') parts.push(state.activeCategory);
    if (state.searchQuery.trim()) parts.push(`"${state.searchQuery.trim()}"`);
    if (state.onlyOnline) parts.push('온라인');
    if (state.onlyVercel) parts.push('Vercel');
    badge.textContent = parts.join(' · ');
  }

  function updateFiltersState() {
    const box = $('topbarCollapsibleFilters');
    const btn = $('btnToggleFilters');
    if (!box || !btn) return;
    const shouldFold = isMobileViewport() && state.filtersCollapsed;
    box.classList.toggle('collapsed', shouldFold);
    btn.setAttribute('aria-expanded', String(!shouldFold));
    btn.textContent = shouldFold ? '상세 필터 ▾' : '상세 필터 ▴';
  }

  // 3-1) Authentication & Strict Session Gate (weekreport.danminlove.com Concept)
  function updateAuthUI() {
    const isAuth = Boolean(state.currentUser);
    const gate = $('authGateContainer');
    const topbar = $('topbar');
    const stage = $('mainStage');
    const avatar = $('headerUserAvatar');
    const name = $('headerUserName');

    if (isAuth) {
      if (gate) gate.classList.add('hidden');
      if (topbar) topbar.classList.remove('hidden');
      if (stage) stage.classList.remove('hidden');
      const isAdmin = state.currentUser.role === 'admin' || state.currentUser.username === 'mvkotinet' || state.currentUser.username === '단민러브';
      if (avatar) avatar.textContent = state.currentUser.avatar || (isAdmin ? '👑' : '👤');
      if (name) {
        name.textContent = `${state.currentUser.nickname || state.currentUser.username}${isAdmin ? ' (관리자)' : ''}`;
        name.title = `접속 계정: ${state.currentUser.username} (${state.currentUser.role || 'user'})`;
      }
    } else {
      if (gate) gate.classList.remove('hidden');
      if (topbar) topbar.classList.add('hidden');
      if (stage) stage.classList.add('hidden');
      const container = $('appsContainer');
      if (container) container.innerHTML = '';
    }
  }

  async function checkCurrentUser() {
    if (!state.token) {
      state.currentUser = null;
      updateAuthUI();
      return;
    }
    try {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${state.token}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        // 명시적 401 Unauthorized 시에만 세션 파기 (규칙 9)
        logoutUser(false);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        state.currentUser = data.user;
        localStorage.setItem('danmin_auth_user', JSON.stringify(data.user));
        updateAuthUI();
      }
    } catch {
      // 오프라인 / 네트워크 지연 시에는 캐시된 currentUser 유지 (규칙 9)
      updateAuthUI();
    }
  }

  async function loginUser(username, password) {
    const errBox = $('gateLoginErrorMsg');
    const btnSubmit = $('btnGateLoginSubmit');
    if (errBox) errBox.classList.add('hidden');
    if (btnSubmit) btnSubmit.disabled = true;

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (errBox) {
          errBox.textContent = `❌ ${data.error || '로그인 실패'}`;
          errBox.classList.remove('hidden');
        }
        return false;
      }
      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('danmin_auth_token', data.token);
      localStorage.setItem('danmin_auth_user', JSON.stringify(data.user));
      updateAuthUI();
      const isAdmin = data.user.role === 'admin' || data.user.username === 'mvkotinet' || data.user.username === '단민러브';
      showToast(`🎉 ${isAdmin ? '👑 최고관리자' : '👋'} ${data.user.nickname || data.user.username}님, 환영합니다!`);
      await loadApps();
      loadStatuses({ force: false });
      return true;
    } catch (err) {
      if (errBox) {
        errBox.textContent = `❌ 네트워크 오류: ${err.message}`;
        errBox.classList.remove('hidden');
      }
      return false;
    } finally {
      if (btnSubmit) btnSubmit.disabled = false;
    }
  }

  async function registerUser(payload) {
    const errBox = $('gateRegErrorMsg');
    const btnSubmit = $('btnGateRegisterSubmit');
    if (errBox) errBox.classList.add('hidden');
    if (btnSubmit) btnSubmit.disabled = true;

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        if (errBox) {
          errBox.textContent = `❌ ${data.error || '회원가입 실패'}`;
          errBox.classList.remove('hidden');
        }
        return false;
      }
      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('danmin_auth_token', data.token);
      localStorage.setItem('danmin_auth_user', JSON.stringify(data.user));
      updateAuthUI();
      showToast(`🎉 회원가입 및 접속 완료: ${data.user.nickname || data.user.username}님 환영합니다!`);
      await loadApps();
      loadStatuses({ force: false });
      return true;
    } catch (err) {
      if (errBox) {
        errBox.textContent = `❌ 네트워크 오류: ${err.message}`;
        errBox.classList.remove('hidden');
      }
      return false;
    } finally {
      if (btnSubmit) btnSubmit.disabled = false;
    }
  }

  async function logoutUser(notify = true) {
    if (state.token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${state.token}` },
      }).catch(() => {});
    }
    state.token = '';
    state.currentUser = null;
    localStorage.removeItem('danmin_auth_token');
    localStorage.removeItem('danmin_auth_user');
    updateAuthUI();
    if (notify) showToast('로그아웃되었습니다.');
  }

  function setGroupMode(mode) {
    const valid = ['category', 'nas', 'none'].includes(mode) ? mode : 'category';
    state.groupMode = valid;
    localStorage.setItem('danmin_apps_group_mode', valid);
    document.querySelectorAll('.group-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-group-mode') === valid);
    });
    renderApps();
  }

  function setViewMode(mode) {
    state.viewMode = mode === 'table' ? 'table' : 'card';
    localStorage.setItem('danmin_apps_view', state.viewMode);
    $('btnViewCard')?.classList.toggle('active', state.viewMode === 'card');
    $('btnViewTable')?.classList.toggle('active', state.viewMode === 'table');
    renderApps();
  }

  async function toggleFullscreen(force) {
    const next = typeof force === 'boolean' ? force : !state.isFullscreen;
    state.isFullscreen = next;
    document.body.classList.toggle('zen-fullscreen', next);
    $('btnExitFullscreen')?.classList.toggle('hidden', !next);
    try {
      if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // CSS zen-fullscreen fallback handles iOS Safari gracefully
    }
  }

  // 4) Filtering & Rendering
  function getFilteredApps() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.apps.filter((app) => {
      if (state.activeTab === 'custom' && app.group !== 'custom') return false;
      if (state.activeTab === 'infra' && app.group !== 'infra') return false;
      if (state.activeTab === 'DS1019+' && app.nas !== 'DS1019+') return false;
      if (state.activeTab === 'DS920+' && app.nas !== 'DS920+') return false;
      if (state.activeTab === 'favorites' && !state.favorites.has(app.id)) return false;

      if (state.activeCategory !== '전체' && app.category !== state.activeCategory) return false;

      if (state.onlyVercel && !app.vercelUrl) return false;

      if (state.onlyOnline) {
        const st = state.statuses[app.id]?.status;
        if (st !== 'online') return false;
      }

      if (q) {
        const hay = [
          app.name,
          app.subtitle,
          app.description,
          app.url,
          app.vercelUrl,
          ...(app.altUrls || []),
          app.nas,
          app.category,
          app.internalHost,
          app.internalPort ? String(app.internalPort) : '',
          ...(app.tags || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function sortApps(list) {
    return [...list].sort((a, b) => {
      const fa = state.favorites.has(a.id) ? 0 : 1;
      const fb = state.favorites.has(b.id) ? 0 : 1;
      if (fa !== fb) return fa - fb;
      if (a.group !== b.group) return a.group === 'custom' ? -1 : 1;
      return (a.order ?? 999) - (b.order ?? 999) || a.name.localeCompare(b.name, 'ko');
    });
  }

  function renderStatusBadge(app) {
    const st = state.statuses[app.id];
    if (!st) {
      return '<span class="badge badge-status"><span class="dot dot-pending"></span> 확인중</span>';
    }
    if (st.status === 'online') {
      const ms = typeof st.latencyMs === 'number' ? ` · ${st.latencyMs}ms` : '';
      return `<span class="badge badge-status"><span class="dot dot-online"></span> 온라인${ms}</span>`;
    }
    if (st.status === 'daemon') {
      return '<span class="badge badge-status"><span class="dot dot-daemon"></span> 백그라운드</span>';
    }
    if (st.status === 'degraded') {
      return `<span class="badge badge-status"><span class="dot dot-degraded"></span> 응답 ${st.httpCode}</span>`;
    }
    const label = app.kind === 'ondemand' ? 'On-Demand' : '대기/중지';
    return `<span class="badge badge-status"><span class="dot dot-offline"></span> ${label}</span>`;
  }

  function renderNasBadge(nas) {
    const cls = nas === 'DS1019+' ? 'badge-ds1019' : nas === 'DS920+' ? 'badge-ds920' : 'badge-other';
    return `<span class="badge ${cls}">${escapeHtml(nas)}</span>`;
  }

  function renderCardHtml(app) {
    const isFav = state.favorites.has(app.id);
    const displayUrl = formatDisplayUrl(app.url);
    const vercelBtn = app.vercelUrl
      ? `<a class="btn-open-vercel" href="${escapeHtml(app.vercelUrl)}" target="_blank" rel="noopener noreferrer" title="회사 사내망 우회 접속 (${escapeHtml(app.vercelUrl)})">🏢 사내망 ↗</a>`
      : '';

    return `
      <article class="app-card" data-app-id="${escapeHtml(app.id)}">
        <div class="card-top">
          <div class="card-head-left">
            <span class="app-icon-box" aria-hidden="true">${escapeHtml(app.icon || '🌐')}</span>
            <div class="card-names">
              <h3 class="card-title">${escapeHtml(app.name)}</h3>
              <div class="card-sub">${escapeHtml(app.subtitle || app.category)}</div>
            </div>
          </div>
          <div class="card-head-right">
            <button type="button" class="btn-fav ${isFav ? 'active' : ''}" data-action="fav" data-id="${escapeHtml(app.id)}" title="즐겨찾기 고정">${isFav ? '★' : '☆'}</button>
            <button type="button" class="btn-card-info" data-action="detail" data-id="${escapeHtml(app.id)}" title="상세 정보 및 편집">ⓘ</button>
          </div>
        </div>

        <div class="card-badges">
          ${renderNasBadge(app.nas)}
          <span class="badge badge-cat">${escapeHtml(app.category)}</span>
          ${renderStatusBadge(app)}
        </div>

        <p class="card-desc">${escapeHtml(app.description || '')}</p>

        <div class="url-box">
          <a class="url-link mono" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(app.url)}">${escapeHtml(displayUrl)}</a>
          <button type="button" class="btn-copy-mini" data-action="copy" data-url="${escapeHtml(app.url)}" title="주소 복사">복사</button>
        </div>

        <div class="card-actions">
          <a class="btn-open-primary" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer">열기 ↗</a>
          ${vercelBtn}
        </div>
      </article>
    `;
  }

  function renderTableHtml(list) {
    const rows = list
      .map((app) => {
        const isFav = state.favorites.has(app.id);
        const vercelLink = app.vercelUrl
          ? `<a class="btn-open-vercel" href="${escapeHtml(app.vercelUrl)}" target="_blank" rel="noopener noreferrer">🏢 사내망 ↗</a>`
          : '';
        return `
          <tr>
            <td>
              <div class="table-app-cell">
                <button type="button" class="btn-fav ${isFav ? 'active' : ''}" data-action="fav" data-id="${escapeHtml(app.id)}" title="즐겨찾기">${isFav ? '★' : '☆'}</button>
                <span aria-hidden="true">${escapeHtml(app.icon || '🌐')}</span>
                <div>
                  <strong>${escapeHtml(app.name)}</strong>
                  <div class="card-sub">${escapeHtml(app.category)}</div>
                </div>
              </div>
            </td>
            <td>${renderNasBadge(app.nas)}</td>
            <td>${renderStatusBadge(app)}</td>
            <td>
              <div class="table-url-cell">
                <a class="url-link mono" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatDisplayUrl(app.url))}</a>
                ${app.vercelUrl ? `<span class="card-sub mono">(${escapeHtml(formatDisplayUrl(app.vercelUrl))})</span>` : ''}
              </div>
            </td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn-copy-mini" data-action="copy" data-url="${escapeHtml(app.url)}">복사</button>
                <a class="btn-copy-mini" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer">열기 ↗</a>
                ${vercelLink}
                <button type="button" class="btn-card-info" data-action="detail" data-id="${escapeHtml(app.id)}" title="상세">ⓘ</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    return `
      <div class="table-wrap">
        <table class="url-table">
          <thead>
            <tr>
              <th>앱 이름</th>
              <th>NAS</th>
              <th>실시간 상태</th>
              <th>접속 주소 (URL)</th>
              <th>바로가기</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderCategoryChips() {
    const wrap = $('categoryChips');
    if (!wrap) return;
    const relevant = state.apps.filter((app) => {
      if (state.activeTab === 'custom') return app.group === 'custom';
      if (state.activeTab === 'infra') return app.group === 'infra';
      if (state.activeTab === 'DS1019+') return app.nas === 'DS1019+';
      if (state.activeTab === 'DS920+') return app.nas === 'DS920+';
      return true;
    });
    const cats = ['전체', ...new Set(relevant.map((a) => a.category).filter(Boolean))];
    if (!cats.includes(state.activeCategory)) state.activeCategory = '전체';
    wrap.innerHTML = cats
      .map(
        (cat) =>
          `<button type="button" class="chip-btn" data-category="${escapeHtml(cat)}" data-active="${String(
            state.activeCategory === cat
          )}">${escapeHtml(cat)}</button>`
      )
      .join('');
  }

  function updateTabCounts() {
    const custom = state.apps.filter((a) => a.group === 'custom').length;
    const infra = state.apps.filter((a) => a.group === 'infra').length;
    const ds920 = state.apps.filter((a) => a.nas === 'DS920+').length;
    const ds1019 = state.apps.filter((a) => a.nas === 'DS1019+').length;
    const fav = state.apps.filter((a) => state.favorites.has(a.id)).length;
    if ($('cntCustom')) $('cntCustom').textContent = String(custom);
    if ($('cntAll')) $('cntAll').textContent = String(state.apps.length);
    if ($('cntDs920')) $('cntDs920').textContent = String(ds920);
    if ($('cntDs1019')) $('cntDs1019').textContent = String(ds1019);
    if ($('cntInfra')) $('cntInfra').textContent = String(infra);
    if ($('cntFav')) $('cntFav').textContent = String(fav);
    if ($('metaBadge')) {
      $('metaBadge').textContent = `DS1019+ (${ds1019}) · DS920+ (${ds920}) · 직접 개발 ${custom}종 · ${state.lastKstDate}`;
    }
  }

  function renderApps() {
    const container = $('appsContainer');
    const emptyState = $('emptyState');
    if (!container || !emptyState) return;

    updateCollapsedSummaryBadge();
    const filtered = sortApps(getFilteredApps());
    if (filtered.length === 0) {
      container.innerHTML = '';
      emptyState.classList.remove('hidden');
      return;
    }
    emptyState.classList.add('hidden');

    // 1) 📂 카테고리별 묶어보기 (Category Grouping)
    if (state.groupMode === 'category') {
      const categoryMap = new Map();
      for (const app of filtered) {
        const cat = app.category || '기타';
        if (!categoryMap.has(cat)) categoryMap.set(cat, []);
        categoryMap.get(cat).push(app);
      }

      const priorityOrder = ['엔지니어링', '학습·교육', '업무·생산성', '미디어·도구', '가족·생활', 'NAS 인프라', '기타'];
      const sortedCategories = Array.from(categoryMap.keys()).sort((a, b) => {
        const pa = priorityOrder.indexOf(a);
        const pb = priorityOrder.indexOf(b);
        if (pa !== -1 && pb !== -1) return pa - pb;
        if (pa !== -1) return -1;
        if (pb !== -1) return 1;
        return a.localeCompare(b, 'ko');
      });

      container.innerHTML = sortedCategories
        .map((catName) => {
          const items = categoryMap.get(catName);
          const onlineCount = items.filter((a) => state.statuses[a.id]?.status === 'online').length;
          const body =
            state.viewMode === 'table'
              ? renderTableHtml(items)
              : `<div class="cards-grid">${items.map(renderCardHtml).join('')}</div>`;
          return `
            <section class="category-section">
              <div class="category-section-header">
                <div class="category-title-group">
                  <span class="category-icon" aria-hidden="true">${getCategoryIcon(catName)}</span>
                  <h2 class="category-title">${escapeHtml(catName)}</h2>
                  <span class="tab-count">${items.length}</span>
                </div>
                <span class="category-meta">${onlineCount}개 온라인 (${items.length}개 중)</span>
              </div>
              ${body}
            </section>
          `;
        })
        .join('');
      return;
    }

    // 2) 🖥️ NAS 기기별 묶어보기 (NAS Grouping)
    if (state.groupMode === 'nas') {
      const groups = [
        { key: 'DS920+', title: '🟦 Synology DS920+ (192.168.0.96)', items: [] },
        { key: 'DS1019+', title: '🟩 Synology DS1019+ (192.168.0.44)', items: [] },
        { key: '기타', title: '🌐 기타 / 클라우드', items: [] },
      ];
      for (const app of filtered) {
        const target = groups.find((g) => g.key === app.nas) || groups[2];
        target.items.push(app);
      }

      container.innerHTML = groups
        .filter((g) => g.items.length > 0)
        .map((g) => {
          const body =
            state.viewMode === 'table'
              ? renderTableHtml(g.items)
              : `<div class="cards-grid">${g.items.map(renderCardHtml).join('')}</div>`;
          return `
            <section class="nas-section">
              <div class="section-header">
                <div class="section-title-group">
                  <h2 class="section-title">${escapeHtml(g.title)}</h2>
                  <span class="tab-count">${g.items.length}</span>
                </div>
                <span class="section-meta">${
                  g.items.filter((a) => state.statuses[a.id]?.status === 'online').length
                } 온라인</span>
              </div>
              ${body}
            </section>
          `;
        })
        .join('');
      return;
    }

    // 3) 📄 단일 목록 보기 (Single List without groups)
    container.innerHTML =
      state.viewMode === 'table'
        ? renderTableHtml(filtered)
        : `<div class="cards-grid">${filtered.map(renderCardHtml).join('')}</div>`;
  }

  // 5) Data Loading & Live Health Monitor (Protected by Auth Token)
  async function loadApps() {
    if (!state.currentUser || !state.token) return;
    try {
      const res = await fetch('/api/apps', {
        headers: { Authorization: `Bearer ${state.token}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        logoutUser(false);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.apps = Array.isArray(data.apps) ? data.apps : [];
      if (data.kstDate) state.lastKstDate = data.kstDate;
      updateTabCounts();
      renderCategoryChips();
      renderApps();
    } catch (err) {
      showToast(`⚠️ 앱 목록 로드 실패: ${err.message}`);
    }
  }

  async function loadStatuses({ force = false } = {}) {
    if (!state.currentUser || !state.token) return;
    if (state.loadingStatus) return;
    state.loadingStatus = true;
    const btn = $('btnRefreshStatus');
    if (btn) btn.disabled = true;
    try {
      const url = force ? `/api/status?force=1&_t=${Date.now()}` : `/api/status?_t=${Date.now()}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${state.token}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        logoutUser(false);
        return;
      }
      if (!res.ok) {
        if (res.status === 429) showToast('⏳ 잠시 후 다시 상태 갱신을 시도해 주세요.');
        return;
      }
      const data = await res.json();
      state.statuses = data.statuses || {};
      state.statusSummary = data.summary || null;
      state.checkedAtKst = data.checkedAtKst || '';
      if (state.statusSummary) {
        if ($('statOnline')) $('statOnline').textContent = String(state.statusSummary.online);
        if ($('statDaemon')) $('statDaemon').textContent = String(state.statusSummary.daemon);
        if ($('statOffline')) $('statOffline').textContent = String(state.statusSummary.offline);
      }
      if ($('statCheckedAt') && state.checkedAtKst) {
        $('statCheckedAt').textContent = `최근 측정: ${state.checkedAtKst}`;
      }
      renderApps();
      if (force) showToast('✅ 전체 시놀로지 앱 실시간 상태를 갱신했습니다.');
    } catch {
      if ($('statCheckedAt')) $('statCheckedAt').textContent = '실시간 상태 조회 지연';
    } finally {
      state.loadingStatus = false;
      if (btn) btn.disabled = false;
    }
  }

  // 6) Detail Modal & Admin CRUD Editor (Rule 17 Zero-Cut Modal)
  function openModal(id) {
    const dlg = $(id);
    if (dlg && !dlg.open) dlg.showModal();
  }

  function closeModal(id) {
    const dlg = $(id);
    if (dlg && dlg.open) dlg.close();
  }

  function openDetailModal(appId) {
    const app = state.apps.find((a) => a.id === appId);
    if (!app) return;
    const st = state.statuses[app.id];
    $('detailIcon').textContent = app.icon || '🌐';
    $('detailTitle').textContent = app.name;
    $('detailSubtitle').textContent = `${app.nas} · ${app.category}${app.subtitle ? ` · ${app.subtitle}` : ''}`;

    const internalAddr = app.internalHost
      ? `${app.internalHost}${app.internalPort ? `:${app.internalPort}` : ''}`
      : '-';
    const altsHtml =
      app.altUrls && app.altUrls.length > 0
        ? app.altUrls
            .map(
              (u) =>
                `<div><a class="url-link mono" href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a></div>`
            )
            .join('')
        : '-';
    const vercelHtml = app.vercelUrl
      ? `<a class="url-link mono" href="${escapeHtml(app.vercelUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(app.vercelUrl)}</a>
         <button type="button" class="btn-copy-mini" data-action="copy" data-url="${escapeHtml(app.vercelUrl)}">복사</button>`
      : '<span class="card-sub">미연동</span>';
    const githubHtml = app.github
      ? `<a class="url-link mono" href="${escapeHtml(app.github)}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatDisplayUrl(app.github))}</a>`
      : '-';

    $('detailBody').innerHTML = `
      <p style="margin:0 0 14px;color:var(--text-dim);">${escapeHtml(app.description || '')}</p>
      <div class="detail-kv">
        <div class="detail-k">실시간 상태</div>
        <div class="detail-v">${renderStatusBadge(app)} ${st?.httpCode ? `<span class="card-sub mono">HTTP ${st.httpCode} (${escapeHtml(st.via || '')})</span>` : ''}</div>
        <div class="detail-k">공식 주소</div>
        <div class="detail-v">
          <a class="url-link mono" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(app.url)}</a>
          <button type="button" class="btn-copy-mini" data-action="copy" data-url="${escapeHtml(app.url)}">복사</button>
        </div>
        <div class="detail-k">사내망(Vercel)</div>
        <div class="detail-v">${vercelHtml}</div>
        <div class="detail-k">별칭 주소</div>
        <div class="detail-v">${altsHtml}</div>
        <div class="detail-k">내부 IP:포트</div>
        <div class="detail-v mono">${escapeHtml(internalAddr)}</div>
        <div class="detail-k">Portainer Stack</div>
        <div class="detail-v mono">${app.stackId !== null && app.stackId !== undefined ? `Stack #${app.stackId}` : '-'}</div>
        <div class="detail-k">GitHub</div>
        <div class="detail-v">${githubHtml}</div>
        <div class="detail-k">검색 태그</div>
        <div class="detail-v">${(app.tags || []).map((t) => `<span class="badge badge-cat">#${escapeHtml(t)}</span>`).join(' ') || '-'}</div>
      </div>
    `;

    $('detailActions').innerHTML = `
      <button type="button" class="btn-outline" data-action="edit" data-id="${escapeHtml(app.id)}">✏️ 편집</button>
      <div class="spacer"></div>
      ${app.vercelUrl ? `<a class="btn-open-vercel" href="${escapeHtml(app.vercelUrl)}" target="_blank" rel="noopener noreferrer">🏢 사내망 열기 ↗</a>` : ''}
      <a class="btn-primary" href="${escapeHtml(app.url)}" target="_blank" rel="noopener noreferrer">공식 주소 열기 ↗</a>
    `;
    openModal('modalDetail');
  }

  function openEditorModal(app = null) {
    const isAdmin = state.currentUser?.role === 'admin' || state.currentUser?.username === 'mvkotinet' || state.currentUser?.username === '단민러브';
    $('editorTitle').textContent = app ? `앱 수정 — ${app.name}` : '새 앱 주소 등록';
    $('editId').value = app ? app.id : '';
    $('editPin').value = isAdmin ? 'ADMIN_SESSION' : (sessionStorage.getItem('danmin_admin_pin') || '');
    if (isAdmin) {
      $('editPin').placeholder = '최고관리자("mvkotinet") 세션으로 자동 인증됨';
      $('editPin').removeAttribute('required');
    } else {
      $('editPin').placeholder = '관리자 PIN 입력 (또는 로그인)';
      $('editPin').setAttribute('required', 'required');
    }
    $('editIcon').value = app ? app.icon || '🌐' : '🚀';
    $('editName').value = app ? app.name : '';
    $('editSubtitle').value = app ? app.subtitle || '' : '';
    $('editDescription').value = app ? app.description || '' : '';
    $('editNas').value = app ? app.nas : 'DS1019+';
    $('editGroup').value = app ? app.group : 'custom';
    $('editCategory').value = app ? app.category : '엔지니어링';
    $('editKind').value = app ? app.kind : 'web';
    $('editUrl').value = app ? app.url : '';
    $('editVercelUrl').value = app ? app.vercelUrl || '' : '';
    $('editInternalHost').value = app ? app.internalHost || '' : '';
    $('editInternalPort').value = app && app.internalPort ? String(app.internalPort) : '';
    $('editStackId').value = app && app.stackId !== null && app.stackId !== undefined ? String(app.stackId) : '';
    $('editGithub').value = app ? app.github || '' : '';
    $('editTags').value = app && Array.isArray(app.tags) ? app.tags.join(', ') : '';
    $('btnDeleteApp').classList.toggle('hidden', !app);
    openModal('modalEditor');
  }

  async function submitEditor(e) {
    e.preventDefault();
    const isAdmin = state.currentUser?.role === 'admin' || state.currentUser?.username === 'mvkotinet' || state.currentUser?.username === '단민러브';
    const pin = $('editPin').value.trim();
    if (!isAdmin && (!pin || pin === 'ADMIN_SESSION')) {
      showToast('⚠️ 관리자 로그인 또는 PIN을 입력해 주세요.');
      return;
    }
    const id = $('editId').value.trim();
    const payload = {
      icon: $('editIcon').value.trim() || '🌐',
      name: $('editName').value.trim(),
      subtitle: $('editSubtitle').value.trim(),
      description: $('editDescription').value.trim(),
      nas: $('editNas').value,
      group: $('editGroup').value,
      category: $('editCategory').value.trim() || '기타',
      kind: $('editKind').value,
      url: $('editUrl').value.trim(),
      vercelUrl: $('editVercelUrl').value.trim(),
      internalHost: $('editInternalHost').value.trim(),
      internalPort: $('editInternalPort').value ? Number($('editInternalPort').value) : null,
      stackId: $('editStackId').value !== '' ? Number($('editStackId').value) : null,
      github: $('editGithub').value.trim(),
      tags: $('editTags').value,
    };

    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (pin && pin !== 'ADMIN_SESSION') headers['X-Admin-Pin'] = pin;

    try {
      const res = await fetch(id ? `/api/apps/${encodeURIComponent(id)}` : '/api/apps', {
        method: id ? 'PUT' : 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(`❌ ${data.error || '저장 실패'}`);
        return;
      }
      if (pin && pin !== 'ADMIN_SESSION') sessionStorage.setItem('danmin_admin_pin', pin);
      closeModal('modalEditor');
      showToast(id ? '✅ 앱 정보가 수정되었습니다.' : '✅ 새 앱이 등록되었습니다.');
      await loadApps();
      loadStatuses({ force: true });
    } catch (err) {
      showToast(`❌ 통신 오류: ${err.message}`);
    }
  }

  async function deleteEditingApp() {
    const id = $('editId').value.trim();
    const isAdmin = state.currentUser?.role === 'admin' || state.currentUser?.username === 'mvkotinet' || state.currentUser?.username === '단민러브';
    const pin = $('editPin').value.trim();
    if (!isAdmin && (!pin || pin === 'ADMIN_SESSION')) {
      showToast('⚠️ 삭제하려면 관리자 로그인 또는 PIN이 필요합니다.');
      return;
    }
    if (!window.confirm('이 앱 항목을 포털 목록에서 삭제하시겠습니까?')) return;

    const headers = {};
    if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
    if (pin && pin !== 'ADMIN_SESSION') headers['X-Admin-Pin'] = pin;

    try {
      const res = await fetch(`/api/apps/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(`❌ ${data.error || '삭제 실패'}`);
        return;
      }
      if (pin && pin !== 'ADMIN_SESSION') sessionStorage.setItem('danmin_admin_pin', pin);
      closeModal('modalEditor');
      showToast('🗑️ 앱이 목록에서 삭제되었습니다.');
      await loadApps();
    } catch (err) {
      showToast(`❌ 삭제 오류: ${err.message}`);
    }
  }

  // 7) Rule 16: Live Version Rollover & What's New Modal
  function isServerVersionNewer(serverVer, clientVer) {
    const a = String(serverVer || '0.0.0').split('.').map(Number);
    const b = String(clientVer || '0.0.0').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((a[i] || 0) > (b[i] || 0)) return true;
      if ((a[i] || 0) < (b[i] || 0)) return false;
    }
    return false;
  }

  async function forcePageReload(serverVersion) {
    const guardKey = `auto_reload_to_${serverVersion}`;
    const prevTs = Number(sessionStorage.getItem(guardKey) || 0);
    if (Date.now() - prevTs < 60_000) return;
    sessionStorage.setItem(guardKey, String(Date.now()));
    showToast(`🚀 새 버전(v${serverVersion})이 감지되어 최신 화면으로 갱신합니다...`, 3000);
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // ignore
    }
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('_v', serverVersion);
    nextUrl.searchParams.set('_t', String(Date.now()));
    setTimeout(() => window.location.replace(nextUrl.toString()), 550);
  }

  async function checkAppVersionUpdate() {
    try {
      const res = await fetch(`/api/version?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const meta = await res.json();
      state.versionMeta = meta;
      if ($('footerVersion') && meta.version) $('footerVersion').textContent = `v${meta.version}`;
      if (meta.version && isServerVersionNewer(meta.version, CLIENT_VERSION)) {
        await forcePageReload(meta.version);
      }
    } catch {
      // ignore offline
    }
  }

  function renderWhatsNewModal(meta) {
    const v = meta?.version || CLIENT_VERSION;
    $('wnVersion').textContent = `v${v}`;
    $('wnReleasedAt').textContent = meta?.released_at || '';
    $('wnReleaseNotes').textContent = meta?.releaseNotes || '';
    const features = Array.isArray(meta?.features) ? meta.features : [];
    $('wnFeatures').innerHTML = features
      .map(
        (f) => `
          <div class="wn-card">
            <strong>${escapeHtml(f.icon || '✨')} ${escapeHtml(f.title || '')}</strong>
            <p>${escapeHtml(f.desc || '')}</p>
          </div>
        `
      )
      .join('');
    openModal('modalWhatsNew');
  }

  async function checkWhatsNewPopup() {
    if (!state.versionMeta) await checkAppVersionUpdate();
    const current = state.versionMeta?.version || CLIENT_VERSION;
    const dismissed = localStorage.getItem('dismissed_update_version');
    if (dismissed !== current && state.versionMeta) {
      renderWhatsNewModal(state.versionMeta);
    }
  }

  // 8) Rule 5: Mobile Lifecycle & Midnight Date Transition
  function checkDateTransition() {
    const today = getKstDateString();
    if (today !== state.lastKstDate) {
      state.lastKstDate = today;
      updateTabCounts();
      loadStatuses({ force: false });
    }
  }

  // 9) PWA Install & Web Notifications (Rule 15)
  async function triggerPwaInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice?.outcome === 'accepted') {
        $('pwaInstallBanner')?.classList.add('hidden');
        showToast('🎉 홈 화면에 단민 앱 포털이 설치되었습니다!');
      }
      return;
    }
    openModal('modalPwaGuide');
  }

  async function requestNotificationPermission() {
    if (!('Notification' in window)) {
      showToast('이 브라우저는 시스템 알림을 지원하지 않습니다.');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      showToast('🔔 알림 권한이 활성화되었습니다.');
      try {
        new Notification('단민 앱 포털', {
          body: 'DS1019+ · DS920+ 앱 포털 알림이 정상 활성화되었습니다.',
          icon: '/static/icons/icon-192.png',
        });
      } catch {
        // mobile sw fallback
      }
    } else {
      showToast('알림 권한이 허용되지 않았습니다.');
    }
  }

  // 10) Event Binding
  function bindEvents() {
    // Tabs
    $('mainTabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (!btn) return;
      state.activeTab = btn.dataset.tab || 'custom';
      localStorage.setItem('danmin_apps_tab', state.activeTab);
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === state.activeTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      state.activeCategory = '전체';
      renderCategoryChips();
      renderApps();
    });

    // Category Chips
    $('categoryChips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip-btn');
      if (!chip) return;
      state.activeCategory = chip.dataset.category || '전체';
      renderCategoryChips();
      renderApps();
    });

    // Quick Toggles
    $('btnFilterOnline')?.addEventListener('click', (e) => {
      state.onlyOnline = !state.onlyOnline;
      e.currentTarget.dataset.active = String(state.onlyOnline);
      renderApps();
    });

    $('btnFilterVercel')?.addEventListener('click', (e) => {
      state.onlyVercel = !state.onlyVercel;
      e.currentTarget.dataset.active = String(state.onlyVercel);
      renderApps();
    });

    const syncGroupNas = (checked) => {
      state.groupByNas = checked;
      localStorage.setItem('danmin_apps_group_nas', checked ? '1' : '0');
      if ($('chkGroupByNas')) $('chkGroupByNas').checked = checked;
      if ($('chkGroupByNasMobile')) $('chkGroupByNasMobile').checked = checked;
      renderApps();
    };
    $('chkGroupByNas')?.addEventListener('change', (e) => syncGroupNas(e.target.checked));
    $('chkGroupByNasMobile')?.addEventListener('change', (e) => syncGroupNas(e.target.checked));

    // Search Input (with mobile filter auto-fold on Enter)
    const searchInput = $('searchInput');
    const clearBtn = $('btnClearSearch');
    searchInput?.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      clearBtn?.classList.toggle('hidden', !state.searchQuery);
      renderApps();
    });
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && isMobileViewport()) {
        searchInput.blur();
        state.filtersCollapsed = true;
        updateFiltersState();
      }
    });
    clearBtn?.addEventListener('click', () => {
      state.searchQuery = '';
      if (searchInput) searchInput.value = '';
      clearBtn.classList.add('hidden');
      renderApps();
    });

    $('btnResetFilters')?.addEventListener('click', () => {
      state.searchQuery = '';
      state.activeCategory = '전체';
      state.onlyOnline = false;
      state.onlyVercel = false;
      state.activeTab = 'all';
      if (searchInput) searchInput.value = '';
      clearBtn?.classList.add('hidden');
      if ($('btnFilterOnline')) $('btnFilterOnline').dataset.active = 'false';
      if ($('btnFilterVercel')) $('btnFilterVercel').dataset.active = 'false';
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === 'all';
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderCategoryChips();
      renderApps();
    });

    // Topbar & View Controls
    $('btnToggleTopbar')?.addEventListener('click', () => {
      state.topbarCollapsed = !state.topbarCollapsed;
      updateTopbarState();
    });
    $('btnQuickExpand')?.addEventListener('click', () => {
      state.topbarCollapsed = false;
      updateTopbarState();
      searchInput?.focus();
    });
    $('btnToggleFilters')?.addEventListener('click', () => {
      state.filtersCollapsed = !state.filtersCollapsed;
      updateFiltersState();
    });
    $('btnFullscreen')?.addEventListener('click', () => toggleFullscreen());
    $('btnExitFullscreen')?.addEventListener('click', () => toggleFullscreen(false));
    $('btnViewCard')?.addEventListener('click', () => setViewMode('card'));
    $('btnViewTable')?.addEventListener('click', () => setViewMode('table'));
    $('btnTheme')?.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
    });
    $('btnRefreshStatus')?.addEventListener('click', () => loadStatuses({ force: true }));
    $('btnAddApp')?.addEventListener('click', () => openEditorModal(null));

    // Auth Gate Controls (weekreport.danminlove.com Concept)
    $('tabGateLogin')?.addEventListener('click', () => {
      $('tabGateLogin')?.classList.add('active');
      $('tabGateRegister')?.classList.remove('active');
      $('tabGateLogin')?.setAttribute('aria-selected', 'true');
      $('tabGateRegister')?.setAttribute('aria-selected', 'false');
      $('formGateLogin')?.classList.remove('hidden');
      $('formGateRegister')?.classList.add('hidden');
    });
    $('tabGateRegister')?.addEventListener('click', () => {
      $('tabGateRegister')?.classList.add('active');
      $('tabGateLogin')?.classList.remove('active');
      $('tabGateRegister')?.setAttribute('aria-selected', 'true');
      $('tabGateLogin')?.setAttribute('aria-selected', 'false');
      $('formGateRegister')?.classList.remove('hidden');
      $('formGateLogin')?.classList.add('hidden');
    });
    $('formGateLogin')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const u = $('gateLoginUsername').value.trim();
      const p = $('gateLoginPassword').value;
      await loginUser(u, p);
    });
    $('formGateRegister')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const u = $('gateRegUsername').value.trim();
      const p = $('gateRegPassword').value;
      const nick = $('gateRegNickname').value.trim();
      const avatar = $('gateRegAvatar').value;
      await registerUser({ username: u, password: p, nickname: nick, avatar });
    });
    $('btnGateTheme')?.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
    });
    $('btnLogout')?.addEventListener('click', () => logoutUser(true));

    // Group Mode Segmented Buttons
    document.querySelectorAll('.group-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-group-mode');
        setGroupMode(mode);
      });
    });

    // PWA & Footer Links
    $('btnInstallHeader')?.addEventListener('click', triggerPwaInstall);
    $('btnPwaInstallNow')?.addEventListener('click', triggerPwaInstall);
    $('btnPwaBannerDismiss')?.addEventListener('click', () => {
      localStorage.setItem('danmin_pwa_banner_dismissed', '1');
      $('pwaInstallBanner')?.classList.add('hidden');
    });
    $('btnNotify')?.addEventListener('click', requestNotificationPermission);
    $('btnOpenPwaGuide')?.addEventListener('click', () => openModal('modalPwaGuide'));
    $('btnOpenShortcuts')?.addEventListener('click', () => openModal('modalShortcuts'));
    $('btnOpenWhatsNew')?.addEventListener('click', async () => {
      if (!state.versionMeta) await checkAppVersionUpdate();
      renderWhatsNewModal(state.versionMeta || { version: CLIENT_VERSION, features: [] });
    });
    $('btnDismissWhatsNew')?.addEventListener('click', () => {
      const current = state.versionMeta?.version || CLIENT_VERSION;
      localStorage.setItem('dismissed_update_version', current);
      closeModal('modalWhatsNew');
    });

    // Delegated Card/Table/Modal Actions
    document.body.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        closeModal(closeBtn.dataset.closeModal);
        return;
      }
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      if (action === 'copy') {
        copyText(actionEl.dataset.url || '');
      } else if (action === 'fav') {
        const id = actionEl.dataset.id;
        if (state.favorites.has(id)) state.favorites.delete(id);
        else state.favorites.add(id);
        localStorage.setItem('danmin_apps_favorites', JSON.stringify([...state.favorites]));
        updateTabCounts();
        renderApps();
      } else if (action === 'detail') {
        openDetailModal(actionEl.dataset.id);
      } else if (action === 'edit') {
        closeModal('modalDetail');
        const app = state.apps.find((a) => a.id === actionEl.dataset.id);
        if (app) openEditorModal(app);
      }
    });

    // Backdrop click close for <dialog> (iOS Safari SSV-008)
    document.querySelectorAll('dialog.app-dialog').forEach((dlg) => {
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) dlg.close();
      });
    });

    // Editor form
    $('formEditor')?.addEventListener('submit', submitEditor);
    $('btnDeleteApp')?.addEventListener('click', deleteEditingApp);

    // Fullscreen sync
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && state.isFullscreen) {
        state.isFullscreen = false;
        document.body.classList.remove('zen-fullscreen');
        $('btnExitFullscreen')?.classList.add('hidden');
      }
    });

    // Resize listener for mobile filter accordion
    window.addEventListener('resize', updateFiltersState);

    // Global Keyboard Shortcuts (Rule 19)
    document.addEventListener('keydown', (e) => {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      const isInputFocused = tag === 'input' || tag === 'textarea' || tag === 'select';

      if (e.key === 'Escape') {
        if (state.isFullscreen) {
          toggleFullscreen(false);
        }
        return;
      }
      if (e.altKey && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        state.topbarCollapsed = !state.topbarCollapsed;
        updateTopbarState();
        return;
      }
      if (e.altKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (isInputFocused) return;

      if (e.key === '/') {
        e.preventDefault();
        if (state.topbarCollapsed) {
          state.topbarCollapsed = false;
          updateTopbarState();
        }
        searchInput?.focus();
      } else if (e.key === 'r' || e.key === 'R') {
        loadStatuses({ force: true });
      } else if (e.key === 'v' || e.key === 'V') {
        setViewMode(state.viewMode === 'card' ? 'table' : 'card');
      }
    });

    // Mobile Lifecycle / BFCache Hooks (Rule 5 & 16)
    const onWake = () => {
      checkDateTransition();
      checkAppVersionUpdate();
      loadStatuses({ force: false });
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') onWake();
    });
    window.addEventListener('pageshow', (e) => {
      if (e.persisted) onWake();
    });
    window.addEventListener('focus', checkDateTransition);
    window.addEventListener('online', () => {
      checkCurrentUser();
      loadStatuses({ force: false });
    });
    setInterval(checkDateTransition, 60_000);
  }

  // 11) Service Worker Registration & Init
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => null);
    }
  }

  async function init() {
    applyTheme();
    updateAuthUI();
    setGroupMode(state.groupMode);

    // Restore saved tab highlight
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === state.activeTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });

    $('btnViewCard')?.classList.toggle('active', state.viewMode === 'card');
    $('btnViewTable')?.classList.toggle('active', state.viewMode === 'table');

    updateTopbarState();
    updateFiltersState();
    bindEvents();
    registerServiceWorker();

    if (state.token) {
      await checkCurrentUser();
      if (state.currentUser) {
        await loadApps();
        loadStatuses({ force: false });
      }
    } else {
      updateAuthUI();
    }

    setTimeout(checkAppVersionUpdate, 1200);
    setTimeout(checkWhatsNewPopup, 700);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
