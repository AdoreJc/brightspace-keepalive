// ==UserScript==
// @name         Brightspace Session Keep-Alive
// @namespace    https://github.com/AdoreJc/brightspace-keepalive
// @version      2.0.0
// @description  Keep your Brightspace (D2L) session alive with the same request Brightspace's own "stay signed in" prompt sends, and show the session state in a small status pill.
// @supportURL   https://github.com/AdoreJc/brightspace-keepalive/issues
// @match        https://*.brightspace.com/d2l/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // How Brightspace keeps a session (read from D2L.PT.Auth.SessionTimeout and
  // D2L.LP.Web.UI.Rpc in Brightspace's public D2L.LP.Web.Desktop.js bundle):
  //  - The server session is extended by authenticated requests. The prompt's
  //    "stay signed in" action POSTs /d2l/lp/auth/session/extend as an RPC call
  //    (form body: isXhr, requestId, d2l_referrer = localStorage['XSRF.Token']).
  //    The reply is `while(1);{"Data":{"session":{"HasExpired":..,"KeepAlive":..}}}`.
  //  - The client-side inactivity prompt is a timer in every tab that restarts
  //    whenever localStorage['Session.LastAccessed'] changes.
  //  - localStorage['Session.Expired'] = '1' makes every tab run the logout
  //    handler, '2' shows the "session expired" state.
  // /d2l/api/versions/ (used by v1) is an anonymous endpoint: it answers 200 even
  // without cookies, so it can neither prove nor extend a login.
  // ---------------------------------------------------------------------------

  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  // Requests go through the page's own fetch, so they carry the page's cookies,
  // origin and referrer exactly like Brightspace's requests. Firefox sandboxes
  // need the init object cloned into the page; if the page fetch can't be
  // called at all, fall back to the sandbox fetch (same origin, same cookies).
  function pageFetch(url, init) {
    try {
      const pageInit = typeof cloneInto === 'function' && PAGE !== window ? cloneInto(init, PAGE) : init;
      return PAGE.fetch(url, pageInit);
    } catch (e) {
      return window.fetch(url, init);
    }
  }

  const PATH = {
    EXTEND: '/d2l/lp/auth/session/extend',
    XSRF: '/d2l/lp/auth/xsrf-tokens',
    VERSIONS: '/d2l/api/versions/',
    WHOAMI: (v) => '/d2l/api/lp/' + v + '/users/whoami',
  };
  const D2L_KEY = {
    XSRF: 'XSRF.Token',
    LAST: 'Session.LastAccessed',
    EXPIRED: 'Session.Expired',
    USER: 'Session.UserId',
  };
  const KEY = {
    STATE: 'bska.state', // shared runtime state (per origin, all tabs)
    LEADER: 'bska.leader', // which tab sends the pings
    LOCK: 'bska.lock', // short lock around one ping
    REV: 'bska.rev', // bumped when settings change, so other tabs reload them
  };
  const DEFAULTS = { intervalMin: 5, pillVisible: true, corner: 'br', notify: false };
  const LEADER_TTL = 75 * 1000; // > 1 min: background tabs may only wake once a minute
  const LOCK_TTL = 30 * 1000;
  const RETRY_MS = [30 * 1000, 60 * 1000, 120 * 1000];
  const LOGGED_OUT_RECHECK_MAX = 2 * 60 * 1000;
  const HISTORY_MAX = 20;
  const HISTORY_SHOWN = 8;
  const TAB_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

  // ----------------------------------------------------------------- i18n
  const ZH = /^zh\b/i.test(navigator.language || '');
  const T = ZH ? {
    title: 'Brightspace 保活',
    status: { alive: '会话正常', retrying: '重试中', checking: '检查中…', loggedOut: '已登出', paused: '已暂停' },
    lastOk: '上次成功', nextPing: '下次保活', sender: '发送请求的标签页', thisTab: '本标签页', otherTab: '其他标签页',
    method: '方式', methodExtend: '延长会话', methodWhoami: 'whoami（备用）',
    pingNow: '立即保活', pause: '暂停', resume: '继续', hide: '隐藏', close: '收起',
    interval: '间隔（分钟）', notify: '会话丢失时通知', history: '最近记录', noHistory: '暂无记录',
    never: '从未', justNow: '刚刚', minAgo: (m) => m + ' 分钟前', hAgo: (h, m) => h + ' 小时 ' + m + ' 分前',
    relogin: '重新登录后会自动恢复。', pausedHint: '已暂停：不会发送保活请求。',
    result: { alive: '正常', loggedOut: '已登出', error: '失败' },
    menuShow: '显示状态浮标', menuHide: '隐藏状态浮标', menuPing: '立即保活',
    notifyTitle: 'Brightspace 会话已失效', notifyBody: '请重新登录，登录后会自动恢复保活。',
    dragHint: '拖动可移到其他角落',
  } : {
    title: 'Brightspace Keep-Alive',
    status: { alive: 'Session alive', retrying: 'Retrying', checking: 'Checking…', loggedOut: 'Logged out', paused: 'Paused' },
    lastOk: 'Last success', nextPing: 'Next ping', sender: 'Pinging from', thisTab: 'this tab', otherTab: 'another tab',
    method: 'Method', methodExtend: 'session extend', methodWhoami: 'whoami (fallback)',
    pingNow: 'Ping now', pause: 'Pause', resume: 'Resume', hide: 'Hide', close: 'Collapse',
    interval: 'Interval (min)', notify: 'Notify me when the session is lost', history: 'Recent pings', noHistory: 'No pings yet',
    never: 'never', justNow: 'just now', minAgo: (m) => m + 'm ago', hAgo: (h, m) => h + 'h ' + m + 'm ago',
    relogin: 'Log in again; keep-alive resumes by itself.', pausedHint: 'Paused: no keep-alive requests are sent.',
    result: { alive: 'alive', loggedOut: 'logged out', error: 'failed' },
    menuShow: 'Show status pill', menuHide: 'Hide status pill', menuPing: 'Ping now',
    notifyTitle: 'Brightspace session lost', notifyBody: 'Log in again; keep-alive resumes automatically.',
    dragHint: 'Drag to move to another corner',
  };

  // ------------------------------------------------------------- storage
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* storage blocked */ } };
  const lsJson = (k) => { try { return JSON.parse(lsGet(k) || 'null'); } catch (e) { return null; } };

  function getSetting(k) {
    try {
      const v = GM_getValue(k);
      return v === undefined ? DEFAULTS[k] : v;
    } catch (e) { return DEFAULTS[k]; }
  }
  function setSetting(k, v) {
    try { GM_setValue(k, v); } catch (e) { /* ignore */ }
    lsSet(KEY.REV, String(Date.now()) + TAB_ID);
  }
  function intervalMs() {
    const n = Number(getSetting('intervalMin'));
    const min = Number.isFinite(n) ? Math.min(60, Math.max(0.05, n)) : DEFAULTS.intervalMin;
    return Math.round(min * 60 * 1000);
  }

  function defaultState() {
    return { status: 'checking', paused: false, lastOk: 0, lastAttempt: 0, nextAt: 0, fails: 0, mode: '', history: [] };
  }
  function readState() { return Object.assign(defaultState(), lsJson(KEY.STATE) || {}); }
  function writeState(patch) {
    const s = Object.assign(readState(), patch);
    lsSet(KEY.STATE, JSON.stringify(s));
    render();
    return s;
  }

  // ------------------------------------------------------ leader election
  // Every tab heartbeats; the tab named in bska.leader sends the pings. A tab
  // that is closed hands over at once (pagehide); a frozen one after LEADER_TTL.
  function readLeader() { return lsJson(KEY.LEADER); }
  function isLeader() {
    const l = readLeader();
    return !!l && l.id === TAB_ID && Date.now() - l.ts < LEADER_TTL;
  }
  function heartbeat() {
    const l = readLeader();
    const now = Date.now();
    if (!l || l.id === TAB_ID || now - l.ts > LEADER_TTL) {
      lsSet(KEY.LEADER, JSON.stringify({ id: TAB_ID, ts: now }));
    }
  }
  function acquireLock() {
    const l = lsJson(KEY.LOCK);
    if (l && l.id !== TAB_ID && Date.now() - l.ts < LOCK_TTL) return false;
    lsSet(KEY.LOCK, JSON.stringify({ id: TAB_ID, ts: Date.now() }));
    const check = lsJson(KEY.LOCK);
    return !!check && check.id === TAB_ID;
  }
  function releaseLock() {
    const l = lsJson(KEY.LOCK);
    if (l && l.id === TAB_ID) lsDel(KEY.LOCK);
  }

  // ------------------------------------------------------------ requests
  let reqCounter = 1;
  let lpVersion = null;

  function isLoginPath(path) { return /\/d2l\/(login|lp\/auth\/login|logout)/i.test(path || ''); }

  function parseRpc(text) {
    try {
      const json = JSON.parse(String(text).replace(/^\s*while\s*\(\s*1\s*\)\s*;?/, ''));
      const data = (json && json.Data) || {};
      const session = data.session || null;
      const redirect = json.RedirectLocation || (json.Redirect ? json.Location : null) || null;
      return { session, redirect };
    } catch (e) { return null; }
  }

  async function getLpVersion() {
    if (lpVersion) return lpVersion;
    try {
      const res = await pageFetch(PATH.VERSIONS, { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) {
        const list = await res.json();
        const lp = Array.isArray(list) && list.find((p) => p && p.ProductCode === 'lp');
        if (lp && lp.LatestVersion) lpVersion = lp.LatestVersion;
      }
    } catch (e) { /* fall through */ }
    return lpVersion || '1.0';
  }

  // Cheap authenticated GET. Never sends a token, so it also works when the
  // XSRF token is stale. 200 + JSON = logged in, 401/403 or HTML = logged out.
  async function whoami() {
    const v = await getLpVersion();
    let res;
    try {
      res = await pageFetch(PATH.WHOAMI(v), { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
    } catch (e) { return { result: 'error', http: 0, mode: 'whoami' }; }
    if (res.type === 'opaqueredirect') return { result: 'loggedOut', http: 302, mode: 'whoami' };
    if (res.status === 401 || res.status === 403) return { result: 'loggedOut', http: res.status, mode: 'whoami' };
    if (res.ok) {
      try {
        const j = await res.json();
        if (j && (j.Identifier !== undefined || j.UniqueName !== undefined)) return { result: 'alive', http: res.status, mode: 'whoami' };
      } catch (e) { /* login page HTML */ }
      return { result: 'loggedOut', http: res.status, mode: 'whoami' };
    }
    return { result: 'error', http: res.status, mode: 'whoami' };
  }

  async function fetchXsrfToken() {
    try {
      const res = await pageFetch(PATH.XSRF, { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
      if (!res.ok) return null;
      const j = await res.json();
      if (j && j.referrerToken) {
        lsSet(D2L_KEY.XSRF, j.referrerToken);
        return j.referrerToken;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  async function postExtend(token) {
    const body = 'isXhr=true&requestId=' + (++reqCounter) + '&d2l_referrer=' + encodeURIComponent(token || '');
    let res;
    try {
      res = await pageFetch(PATH.EXTEND, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body,
      });
    } catch (e) { return { result: 'error', http: 0, mode: 'extend', conclusive: false }; }
    const http = res.type === 'opaqueredirect' ? 302 : res.status;
    if (res.type === 'opaqueredirect') return { result: 'loggedOut', http, mode: 'extend', conclusive: false };
    if (res.status === 401 || res.status === 403) return { result: 'loggedOut', http, mode: 'extend', conclusive: false };
    if (res.ok) {
      const parsed = parseRpc(await res.text());
      if (parsed && parsed.session && typeof parsed.session.HasExpired === 'boolean') {
        if (parsed.session.HasExpired) return { result: 'loggedOut', http, mode: 'extend', conclusive: true };
        return { result: 'alive', http, mode: 'extend', conclusive: true };
      }
      if (parsed && parsed.redirect && isLoginPath(parsed.redirect)) return { result: 'loggedOut', http, mode: 'extend', conclusive: true };
    }
    return { result: 'error', http, mode: 'extend', conclusive: false };
  }

  // One keep-alive round. Primary: Brightspace's own extend request. Anything
  // that is not a clear answer is double-checked with whoami, so a stale token,
  // a moved endpoint or an SSO redirect cannot be mistaken for a logout.
  async function keepAliveRound() {
    let token = lsGet(D2L_KEY.XSRF);
    if (!token) token = await fetchXsrfToken();
    const first = await postExtend(token);
    if (first.conclusive) return first;

    const who = await whoami();
    if (who.result !== 'alive') {
      // whoami failing too: either really logged out, or the network is down.
      if (who.result === 'loggedOut') return who;
      return first.result === 'loggedOut' ? first : { result: 'error', http: first.http || who.http, mode: first.mode };
    }
    // Logged in, but extend did not answer cleanly. Refresh the token and retry once.
    if (first.http === 401 || first.http === 403 || !token) {
      const fresh = await fetchXsrfToken();
      if (fresh) {
        const retry = await postExtend(fresh);
        if (retry.conclusive) return retry;
      }
    }
    return who; // alive via the fallback (authenticated GET also counts as activity)
  }

  // Restart the inactivity prompt in every tab the way Brightspace does after a
  // successful extend: write Session.LastAccessed. Other tabs get a native
  // storage event; this tab needs a synthetic one. FraUserEvent is the event
  // Brightspace treats like a click: if its prompt is open, it runs its own
  // "stay signed in" handler; if not, it does nothing.
  function refreshFrontendTimer() {
    const expired = lsGet(D2L_KEY.EXPIRED);
    if (expired === '1' || expired === '2') return; // Brightspace's own rule: leave an expired session alone
    const old = lsGet(D2L_KEY.LAST);
    const value = String(Date.now());
    lsSet(D2L_KEY.LAST, value);
    let evt;
    try {
      evt = new StorageEvent('storage', { key: D2L_KEY.LAST, oldValue: old, newValue: value, url: location.href, storageArea: localStorage });
    } catch (e) {
      try { evt = new StorageEvent('storage', { key: D2L_KEY.LAST, oldValue: old, newValue: value, url: location.href }); } catch (e2) { evt = null; }
    }
    try { if (evt) PAGE.dispatchEvent(evt); } catch (e) { /* ignore */ }
    try { PAGE.dispatchEvent(new Event('FraUserEvent')); } catch (e) { /* ignore */ }
  }

  function warningVisible() {
    try {
      const st = PAGE.D2L && PAGE.D2L.PT && PAGE.D2L.PT.Auth && PAGE.D2L.PT.Auth.SessionTimeout;
      const sm = st && (st.SessionManager || st);
      return !!(sm && sm.InitData && sm.InitData.WarningIsVisible);
    } catch (e) { return false; }
  }

  // ---------------------------------------------------------- ping logic
  let inflight = false;

  async function ping(reason, probeOnly) {
    if (inflight) return;
    if (!acquireLock()) return;
    inflight = true;
    render();
    let r;
    try {
      r = probeOnly ? await whoami() : await keepAliveRound();
      if (probeOnly && r.result === 'alive') r = await keepAliveRound(); // logged back in: extend right away
    } catch (e) {
      r = { result: 'error', http: 0, mode: '' };
    } finally {
      inflight = false;
      releaseLock();
    }
    applyResult(r, reason);
  }

  function applyResult(r, reason) {
    const s = readState();
    const now = Date.now();
    const iv = intervalMs();
    const history = [{ t: now, http: r.http, result: r.result, mode: r.mode, reason }].concat(s.history || []).slice(0, HISTORY_MAX);
    const patch = { lastAttempt: now, history };
    if (r.result === 'alive') {
      Object.assign(patch, { status: 'alive', lastOk: now, fails: 0, nextAt: now + iv, mode: r.mode });
      refreshFrontendTimer();
    } else if (r.result === 'loggedOut') {
      Object.assign(patch, { status: 'loggedOut', fails: 0, nextAt: 0, mode: r.mode });
      if (s.status !== 'loggedOut') notifyLost();
    } else {
      const fails = (s.fails || 0) + 1;
      const wait = Math.min(RETRY_MS[Math.min(fails, RETRY_MS.length) - 1], iv);
      Object.assign(patch, { status: s.status === 'loggedOut' ? 'loggedOut' : 'retrying', fails, nextAt: now + wait });
    }
    writeState(patch);
  }

  function loggedOutRecheckMs() { return Math.min(LOGGED_OUT_RECHECK_MAX, Math.max(intervalMs(), 3000)); }

  function tick() {
    heartbeat();
    if (!host.isConnected && (document.body || document.documentElement)) (document.body || document.documentElement).appendChild(host);
    const s = readState();
    const now = Date.now();
    if (!s.paused && !inflight && isLeader()) {
      if (s.status === 'loggedOut') {
        if (now - s.lastAttempt >= loggedOutRecheckMs()) ping('recheck', true);
      } else if (now >= s.nextAt) {
        ping('timer');
      }
    }
    // Defensive: if Brightspace's prompt is open in this tab while we believe
    // the session is alive, answer it with Brightspace's own handler.
    if (!s.paused && s.status === 'alive' && warningVisible()) {
      try { PAGE.dispatchEvent(new Event('FraUserEvent')); } catch (e) { /* ignore */ }
      if (!inflight && now - s.lastAttempt > 10 * 1000) ping('prompt');
    }
    render();
  }

  function notifyLost() {
    if (!getSetting('notify')) return;
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      new Notification(T.notifyTitle, { body: T.notifyBody, tag: 'bska-session-lost' });
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ UI
  const host = document.createElement('div');
  host.id = 'bska-host';
  host.setAttribute('data-bska', '');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>' + [
    ':host{all:initial;position:fixed;z-index:2147483000;font:12px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans SC","Microsoft YaHei",sans-serif;',
    '--bg:#ffffff;--fg:#1f2328;--muted:#656d76;--line:#d0d7de;--btn:#f6f8fa;--btnh:#eaeef2;--shadow:0 4px 14px rgba(0,0,0,.14);',
    '--ok:#1a7f37;--warn:#bf8700;--bad:#cf222e;--off:#8c959f;color-scheme:light;}',
    '@media (prefers-color-scheme:dark){:host{--bg:#1c2128;--fg:#e6edf3;--muted:#9198a1;--line:#3d444d;--btn:#262c36;--btnh:#2f3742;--shadow:0 4px 14px rgba(0,0,0,.5);',
    '--ok:#3fb950;--warn:#d29922;--bad:#f85149;--off:#768390;color-scheme:dark;}}',
    '.wrap{display:flex;gap:6px;align-items:flex-end}',
    ':host([data-corner^="b"]) .wrap{flex-direction:column-reverse}',
    ':host([data-corner^="t"]) .wrap{flex-direction:column}',
    ':host([data-corner$="l"]) .wrap{align-items:flex-start}',
    '.pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 8px;border-radius:999px;border:1px solid var(--line);',
    'background:var(--bg);color:var(--fg);box-shadow:var(--shadow);cursor:pointer;user-select:none;touch-action:none;font:inherit;opacity:.92}',
    '.pill:hover,.pill:focus-visible{opacity:1}',
    '.pill:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #0969da;outline-offset:1px}',
    '.dot{width:9px;height:9px;border-radius:50%;background:var(--off);flex:none}',
    '.dot.alive{background:var(--ok)}.dot.retrying,.dot.checking{background:var(--warn)}.dot.loggedOut{background:var(--bad)}.dot.paused{background:var(--off)}',
    '.dot.busy{animation:pulse 1s ease-in-out infinite}',
    '@keyframes pulse{50%{opacity:.35}}',
    '@media (prefers-reduced-motion:reduce){.dot.busy{animation:none}}',
    '.ptext{font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.panel{width:270px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--fg);box-shadow:var(--shadow)}',
    '.panel[hidden]{display:none}',
    '.head{display:flex;align-items:center;gap:6px;margin-bottom:6px}',
    '.head .title{font-weight:600;flex:1}',
    '.x{border:0;background:transparent;color:var(--muted);cursor:pointer;font-size:14px;padding:0 2px;line-height:1}',
    '.status{display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px}',
    '.hint{color:var(--muted);margin:2px 0 6px}',
    'dl{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:6px 0}',
    'dt{color:var(--muted)}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}',
    '.btns{display:flex;gap:6px;margin:8px 0}',
    'button.b{flex:1;padding:4px 6px;border:1px solid var(--line);border-radius:6px;background:var(--btn);color:var(--fg);cursor:pointer;font:inherit}',
    'button.b:hover{background:var(--btnh)}',
    'button.b:disabled{opacity:.5;cursor:default}',
    '.row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0}',
    '.row input[type=number]{width:56px;padding:2px 4px;border:1px solid var(--line);border-radius:4px;background:var(--btn);color:var(--fg);font:inherit}',
    'label.chk{display:flex;align-items:center;gap:6px;margin:4px 0;cursor:pointer}',
    '.hist-title{color:var(--muted);margin-top:8px;border-top:1px solid var(--line);padding-top:6px}',
    'ol{list-style:none;margin:4px 0 0;padding:0;max-height:150px;overflow:auto}',
    'li{display:grid;grid-template-columns:auto auto 1fr;gap:8px;padding:1px 0;font-variant-numeric:tabular-nums}',
    'li .code{color:var(--muted)}li .res{text-align:right}',
    'li .res.alive{color:var(--ok)}li .res.loggedOut{color:var(--bad)}li .res.error{color:var(--warn)}',
  ].join('') + '</style>' +
    '<div class="wrap">' +
    '<button class="pill" part="pill" type="button" aria-expanded="false"><span class="dot"></span><span class="ptext"></span></button>' +
    '<div class="panel" role="dialog" hidden>' +
    '<div class="head"><span class="title"></span><button class="x" type="button" data-act="close">&#x2715;</button></div>' +
    '<div class="status"><span class="dot"></span><span class="stext"></span></div>' +
    '<div class="hint"></div>' +
    '<dl><dt data-l="lastOk"></dt><dd data-v="lastOk"></dd><dt data-l="nextPing"></dt><dd data-v="nextPing"></dd>' +
    '<dt data-l="method"></dt><dd data-v="method"></dd><dt data-l="sender"></dt><dd data-v="sender"></dd></dl>' +
    '<div class="btns"><button class="b" type="button" data-act="ping"></button><button class="b" type="button" data-act="pause"></button><button class="b" type="button" data-act="hide"></button></div>' +
    '<div class="row"><span data-l="interval"></span><input type="number" min="1" max="60" step="1" data-in="interval"></div>' +
    '<label class="chk"><input type="checkbox" data-in="notify"><span data-l="notify"></span></label>' +
    '<div class="hist-title" data-l="history"></div><ol></ol>' +
    '</div></div>';

  const $ = (sel) => root.querySelector(sel);
  const pill = $('.pill');
  const panel = $('.panel');
  const pillDot = pill.querySelector('.dot');
  const pillText = $('.ptext');
  const stDot = $('.status .dot');
  const stText = $('.stext');
  const hintEl = $('.hint');
  const histEl = $('ol');
  const inInterval = $('[data-in="interval"]');
  const inNotify = $('[data-in="notify"]');
  const btnPing = $('[data-act="ping"]');
  const btnPause = $('[data-act="pause"]');
  const btnHide = $('[data-act="hide"]');

  $('.title').textContent = T.title;
  root.querySelectorAll('[data-l]').forEach((el) => { el.textContent = T[el.getAttribute('data-l')]; });
  btnPing.textContent = T.pingNow;
  btnHide.textContent = T.hide;
  $('[data-act="close"]').setAttribute('aria-label', T.close);
  pill.title = T.title + ' - ' + T.dragHint;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtCountdown(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(sec / 60) + ':' + pad(sec % 60);
  }
  function fmtAgo(t) {
    if (!t) return T.never;
    const ms = Date.now() - t;
    if (ms < 60 * 1000) return T.justNow;
    const m = Math.floor(ms / 60000);
    if (m < 60) return T.minAgo(m);
    return T.hAgo(Math.floor(m / 60), m % 60);
  }
  function fmtClock(t) { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }

  function viewStatus(s) { return s.paused ? 'paused' : s.status; }

  let lastHistKey = '';
  function render() {
    if (!root) return;
    const s = readState();
    const v = viewStatus(s);
    const now = Date.now();
    const leader = isLeader();
    host.setAttribute('data-status', v);
    host.setAttribute('data-leader', leader ? '1' : '0');
    host.style.display = getSetting('pillVisible') ? '' : 'none';

    for (const d of [pillDot, stDot]) {
      d.className = 'dot ' + v + (inflight ? ' busy' : '');
    }
    let ptext;
    if (v === 'alive') ptext = fmtAgo(s.lastOk) + ' · ' + fmtCountdown(s.nextAt - now);
    else if (v === 'retrying') ptext = T.status.retrying + ' · ' + fmtCountdown(s.nextAt - now);
    else ptext = T.status[v] || v;
    pillText.textContent = ptext;
    pill.setAttribute('aria-label', T.title + ': ' + (T.status[v] || v));

    stText.textContent = T.status[v] || v;
    hintEl.textContent = v === 'loggedOut' ? T.relogin : v === 'paused' ? T.pausedHint : '';
    hintEl.hidden = !hintEl.textContent;
    $('[data-v="lastOk"]').textContent = s.lastOk ? fmtAgo(s.lastOk) + ' (' + fmtClock(s.lastOk) + ')' : T.never;
    $('[data-v="nextPing"]').textContent = v === 'alive' || v === 'retrying' ? fmtCountdown(s.nextAt - now) : '-';
    $('[data-v="method"]').textContent = s.mode === 'whoami' ? T.methodWhoami : s.mode === 'extend' ? T.methodExtend : '-';
    $('[data-v="sender"]').textContent = leader ? T.thisTab : T.otherTab;
    btnPause.textContent = s.paused ? T.resume : T.pause;
    btnPing.disabled = inflight;
    if (root.activeElement !== inInterval) inInterval.value = String(Math.max(1, Math.round(intervalMs() / 60000)));
    inNotify.checked = !!getSetting('notify');

    const hist = (s.history || []).slice(0, HISTORY_SHOWN);
    const key = hist.map((h) => h.t).join(',');
    if (key !== lastHistKey) {
      lastHistKey = key;
      histEl.textContent = '';
      if (!hist.length) {
        const li = document.createElement('li');
        li.textContent = T.noHistory;
        histEl.appendChild(li);
      }
      for (const h of hist) {
        const li = document.createElement('li');
        const a = document.createElement('span'); a.textContent = fmtClock(h.t);
        const b = document.createElement('span'); b.className = 'code'; b.textContent = h.http ? 'HTTP ' + h.http : 'net';
        const c = document.createElement('span'); c.className = 'res ' + h.result;
        c.textContent = (T.result[h.result] || h.result) + (h.mode === 'whoami' ? ' (whoami)' : '');
        li.append(a, b, c);
        histEl.appendChild(li);
      }
    }
  }

  function applyCorner() {
    const c = /^[tb][lr]$/.test(getSetting('corner')) ? getSetting('corner') : 'br';
    host.setAttribute('data-corner', c);
    host.style.top = c[0] === 't' ? '12px' : 'auto';
    host.style.bottom = c[0] === 'b' ? '12px' : 'auto';
    host.style.left = c[1] === 'l' ? '12px' : 'auto';
    host.style.right = c[1] === 'r' ? '12px' : 'auto';
  }

  function togglePanel(open) {
    const show = open === undefined ? panel.hidden : open;
    panel.hidden = !show;
    pill.setAttribute('aria-expanded', show ? 'true' : 'false');
    render();
  }

  // Drag the pill; on release it snaps to the nearest corner (persisted).
  let drag = null;
  pill.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = host.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    try { pill.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true;
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
    host.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
  });
  pill.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    const corner = (e.clientY < window.innerHeight / 2 ? 't' : 'b') + (e.clientX < window.innerWidth / 2 ? 'l' : 'r');
    setSetting('corner', corner);
    applyCorner();
    pill.dataset.justDragged = '1';
  });
  pill.addEventListener('pointercancel', () => { drag = null; applyCorner(); });
  pill.addEventListener('click', () => {
    if (pill.dataset.justDragged) { delete pill.dataset.justDragged; return; }
    togglePanel();
  });

  root.addEventListener('click', (e) => {
    const act = e.target && e.target.closest && e.target.closest('[data-act]');
    if (!act) return;
    const a = act.getAttribute('data-act');
    if (a === 'close') togglePanel(false);
    else if (a === 'ping') { writeState({ nextAt: 0 }); ping('manual'); }
    else if (a === 'pause') {
      const s = readState();
      writeState(s.paused ? { paused: false, nextAt: 0 } : { paused: true });
    } else if (a === 'hide') { togglePanel(false); setSetting('pillVisible', false); render(); }
  });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') togglePanel(false); });
  inInterval.addEventListener('change', () => {
    const n = Math.round(Number(inInterval.value));
    if (!Number.isFinite(n) || n < 1 || n > 60) { inInterval.value = String(Math.round(intervalMs() / 60000)); return; }
    setSetting('intervalMin', n);
    const s = readState();
    if (s.status === 'alive' && s.lastOk) writeState({ nextAt: s.lastOk + intervalMs() });
  });
  inNotify.addEventListener('change', async () => {
    if (!inNotify.checked) { setSetting('notify', false); return; }
    let perm = 'denied';
    try {
      if ('Notification' in window) perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    } catch (e) { /* ignore */ }
    setSetting('notify', perm === 'granted');
    render();
  });

  // ------------------------------------------------------- cross-tab events
  window.addEventListener('storage', (e) => {
    if (e.key === KEY.STATE || e.key === KEY.LEADER) { render(); return; }
    if (e.key === KEY.REV) { applyCorner(); render(); return; }
    if (e.key === D2L_KEY.EXPIRED || e.key === D2L_KEY.USER || e.key === D2L_KEY.XSRF) {
      const s = readState();
      if (s.paused || !isLeader()) return;
      const expiredNow = e.key === D2L_KEY.EXPIRED && (e.newValue === '1' || e.newValue === '2');
      if (expiredNow && s.status !== 'loggedOut') ping('d2l-expired');
      else if (!expiredNow && s.status !== 'alive') ping('d2l-login', true);
    }
  });
  window.addEventListener('pagehide', () => {
    const l = readLeader();
    if (l && l.id === TAB_ID) lsDel(KEY.LEADER);
    releaseLock();
  });

  // ------------------------------------------------------------ menu
  try {
    GM_registerMenuCommand(T.menuShow, () => { setSetting('pillVisible', true); render(); });
    GM_registerMenuCommand(T.menuHide, () => { togglePanel(false); setSetting('pillVisible', false); render(); });
    GM_registerMenuCommand(T.menuPing, () => { writeState({ nextAt: 0 }); ping('manual'); });
  } catch (e) { /* menu not available */ }

  // ------------------------------------------------------------ start
  applyCorner();
  (document.body || document.documentElement).appendChild(host);
  heartbeat();
  render();
  {
    // A page load right after logging in (or a long gap such as sleep) should
    // not wait for the next scheduled ping: check from this tab right away.
    const s = readState();
    const stale = Date.now() - (s.lastAttempt || 0) > intervalMs();
    if (!s.paused && (s.status !== 'alive' || stale)) ping('page-load', s.status === 'loggedOut');
  }
  setInterval(tick, 1000);
})();
