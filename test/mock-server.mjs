// Mock Brightspace (D2L) server for testing brightspace-keepalive.user.js
// without a real login. It emulates only what the userscript touches:
//
//   POST /d2l/lp/auth/session/extend   RPC reply `while(1);{"Data":{"session":{...}}}`
//   GET  /d2l/lp/auth/xsrf-tokens      {"referrerToken": "..."}
//   GET  /d2l/api/versions/            anonymous product versions list
//   GET  /d2l/api/lp/:v/users/whoami   200 when logged in, 403 when not
//   GET  /d2l/login, POST .../login.d2l, GET /d2l/logout
//   GET  /d2l/home, /d2l/le/...        a page with a mock of Brightspace's
//                                       client-side inactivity timer (mock/d2l-session.js)
//
// Behaviour that matters for the tests:
//   - The server session expires after `serverTimeoutMs` without activity.
//     Page loads and a valid extend count as activity. whoami and versions do
//     NOT (we could not confirm they do on real Brightspace, so the mock
//     assumes the worst).
//   - The mock frontend timer shows a warning at (frontTimeoutMs - frontBufferMs)
//     after the last change of localStorage['Session.LastAccessed'] and, when the
//     countdown runs out, sets Session.Expired = '1' and goes to /d2l/logout.
//     That is deliberately harsher than what we could confirm about the real one.
//
// Run standalone:  node test/mock-server.mjs [port]
// Admin:           GET /mock/stats, POST /mock/admin?action=expire|breakExtend|fixExtend|down|up|reset

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

export function startMock(opts = {}) {
  const cfg = {
    port: opts.port ?? 0,
    serverTimeoutMs: opts.serverTimeoutMs ?? 8000,
    frontTimeoutMs: opts.frontTimeoutMs ?? 7000,
    frontBufferMs: opts.frontBufferMs ?? 3000,
  };
  const sessions = new Map(); // sid -> { xsrf, userId, last }
  const flags = { extendBroken: false, down: false };
  const stats = freshStats();

  function freshStats() {
    return { extendOk: 0, extendAnon: 0, extendBadToken: 0, whoami: 0, versions: 0, xsrf: 0, logins: 0, logouts: 0, timerLogouts: 0, pageLoads: 0, extendTimes: [] };
  }

  function sidOf(req) {
    const m = /(?:^|;\s*)d2lSessionVal=([^;]+)/.exec(req.headers.cookie || '');
    return m ? m[1] : null;
  }
  function liveSession(req) {
    const sid = sidOf(req);
    const s = sid && sessions.get(sid);
    if (!s) return null;
    if (Date.now() - s.last > cfg.serverTimeoutMs) { sessions.delete(sid); return null; }
    return s;
  }
  function readBody(req) {
    return new Promise((resolve) => {
      let d = '';
      req.on('data', (c) => { d += c; });
      req.on('end', () => resolve(d));
    });
  }
  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Cache-Control': 'no-cache, no-store', ...headers });
    res.end(body);
  }
  const rpc = (session) => 'while(1);' + JSON.stringify({
    _type: 'D2L.LP.Web.UI.Html.JavaScript.Default.JsonActionResultPayload',
    Data: { _type: 'D2L.LP.Util.Dictionary', session: { _type: 'D2L.LP.Auth.Web.Desktop.SessionExpiry.RpcPiggybackResponse', ...session }, OR: { _type: 'D2L.LP.Util.Dictionary' } },
    Payload: false,
    RedirectLocation: null,
  });

  const scripts = '<script src="/harness/gm-shim.js"></script><script src="/userscript.js"></script>';
  const pageCss = '<style>body{margin:0;font:14px system-ui,sans-serif;background:#f5f6f8;color:#202122}' +
    'header{background:#fff;border-bottom:1px solid #d3d9e3;padding:12px 24px;font-weight:600;color:#006fbf}' +
    'main{padding:24px;max-width:880px}.card{background:#fff;border:1px solid #d3d9e3;border-radius:6px;padding:16px;margin-bottom:12px}' +
    '.line{height:10px;background:#e3e7ee;border-radius:4px;margin:10px 0}' +
    '@media (prefers-color-scheme:dark){body{background:#16181d;color:#d6d9de}header,.card{background:#1f2228;border-color:#30343c}.line{background:#2b2f37}}' +
    '#d2l-session-warning{position:fixed;top:0;left:0;right:0;background:#fff3cd;color:#664d03;padding:10px 24px;border-bottom:1px solid #e0c36b;display:none}' +
    '#d2l-session-expired{position:fixed;top:0;left:0;right:0;background:#f8d7da;color:#58151c;padding:10px 24px;display:none}</style>';

  function coursePage(s) {
    const mock = { timeoutMs: cfg.frontTimeoutMs, bufferMs: cfg.frontBufferMs, userId: s.userId, xsrf: s.xsrf };
    return '<!doctype html><html><head><meta charset="utf-8"><title>Course Home - Mock Brightspace</title>' + pageCss + '</head><body>' +
      '<header>Brightspace (mock)</header><div id="d2l-session-warning"></div><div id="d2l-session-expired">Your session has expired.</div>' +
      '<main><div class="card"><b>Course Home</b><div class="line"></div><div class="line" style="width:70%"></div><div class="line" style="width:85%"></div></div>' +
      '<div class="card"><b>Announcements</b><div class="line"></div><div class="line" style="width:60%"></div></div></main>' +
      '<script>window.__MOCK=' + JSON.stringify(mock) + '</script><script src="/mock/d2l-session.js"></script>' + scripts + '</body></html>';
  }
  function loginPage() {
    return '<!doctype html><html><head><meta charset="utf-8"><title>Login - Mock Brightspace</title>' + pageCss + '</head><body>' +
      '<header>Brightspace (mock) - Login</header><main><div class="card"><form method="post" action="/d2l/lp/auth/login/login.d2l">' +
      '<button id="login" type="submit">Log In</button></form></div></main>' + scripts + '</body></html>';
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      // ---- harness and admin
      if (p === '/userscript.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'brightspace-keepalive.user.js')), { 'Content-Type': 'text/javascript' });
      if (p === '/harness/gm-shim.js') return send(res, 200, fs.readFileSync(path.join(HERE, 'gm-shim.js')), { 'Content-Type': 'text/javascript' });
      if (p === '/mock/d2l-session.js') return send(res, 200, fs.readFileSync(path.join(HERE, 'mock-d2l-session.js')), { 'Content-Type': 'text/javascript' });
      if (p === '/mock/stats') return send(res, 200, JSON.stringify({ ...stats, sessions: sessions.size, flags }), { 'Content-Type': 'application/json' });
      if (p === '/mock/admin' && req.method === 'POST') {
        const a = url.searchParams.get('action');
        if (a === 'expire') sessions.clear();
        else if (a === 'breakExtend') flags.extendBroken = true;
        else if (a === 'fixExtend') flags.extendBroken = false;
        else if (a === 'down') flags.down = true;
        else if (a === 'up') flags.down = false;
        else if (a === 'reset') { Object.assign(stats, freshStats()); }
        else return send(res, 400, 'unknown action');
        return send(res, 200, 'ok');
      }
      if (flags.down && p.startsWith('/d2l/')) return send(res, 503, 'Service Unavailable');

      // ---- auth flow
      if (p === '/d2l/login') return send(res, 200, loginPage(), { 'Content-Type': 'text/html; charset=utf-8' });
      if (p === '/d2l/lp/auth/login/login.d2l' && req.method === 'POST') {
        await readBody(req);
        const sid = crypto.randomBytes(12).toString('hex');
        sessions.set(sid, { xsrf: crypto.randomBytes(12).toString('hex'), userId: '12345', last: Date.now() });
        stats.logins++;
        return send(res, 302, '', { Location: '/d2l/home', 'Set-Cookie': 'd2lSessionVal=' + sid + '; Path=/; HttpOnly; SameSite=Lax' });
      }
      if (p === '/d2l/logout') {
        const sid = sidOf(req);
        if (sid) sessions.delete(sid);
        stats.logouts++;
        if (url.searchParams.get('src') === 'timer') stats.timerLogouts++;
        return send(res, 302, '', { Location: '/d2l/login?logout=1', 'Set-Cookie': 'd2lSessionVal=; Path=/; Max-Age=0' });
      }

      // ---- endpoints used by the userscript
      if (p === '/d2l/lp/auth/session/extend' && req.method === 'POST') {
        const body = new URLSearchParams(await readBody(req));
        if (flags.extendBroken) return send(res, 404, 'Not Found');
        const s = liveSession(req);
        if (!s) { stats.extendAnon++; return send(res, 200, rpc({ HasExpired: true, KeepAlive: true }), { 'Content-Type': 'application/json; charset=UTF-8' }); }
        if (body.get('d2l_referrer') !== s.xsrf) { stats.extendBadToken++; return send(res, 403, 'Not authenticated.'); }
        s.last = Date.now();
        stats.extendOk++;
        stats.extendTimes.push(Date.now());
        return send(res, 200, rpc({ HasExpired: false, KeepAlive: true }), { 'Content-Type': 'application/json; charset=UTF-8' });
      }
      if (p === '/d2l/lp/auth/xsrf-tokens') {
        stats.xsrf++;
        const s = liveSession(req);
        if (!s) return send(res, 403, 'Not authenticated.');
        return send(res, 200, JSON.stringify({ referrerToken: s.xsrf, hitCodeSeed: '0' }), { 'Content-Type': 'application/json' });
      }
      if (p === '/d2l/api/versions/') {
        stats.versions++;
        return send(res, 200, JSON.stringify([{ ProductCode: 'lp', LatestVersion: '1.64', SupportedVersions: ['1.0', '1.64'] }]), { 'Content-Type': 'application/json' });
      }
      if (/^\/d2l\/api\/lp\/[\d.]+\/users\/whoami$/.test(p)) {
        stats.whoami++;
        const s = liveSession(req);
        if (!s) return send(res, 403, '{ Errors: [ {Message: "Forbidden"} ] }', { 'Content-Type': 'text/html; charset=utf-8' });
        return send(res, 200, JSON.stringify({ Identifier: s.userId, FirstName: 'Test', LastName: 'Student', UniqueName: 'student' }), { 'Content-Type': 'application/json' });
      }

      // ---- pages that need a login
      if (p === '/d2l/home' || p.startsWith('/d2l/le/')) {
        const s = liveSession(req);
        if (!s) return send(res, 302, '', { Location: '/d2l/login?sessionExpired=1&target=' + encodeURIComponent(p) });
        s.last = Date.now();
        stats.pageLoads++;
        return send(res, 200, coursePage(s), { 'Content-Type': 'text/html; charset=utf-8' });
      }
      return send(res, 404, 'Not Found');
    } catch (e) {
      return send(res, 500, String(e && e.stack || e));
    }
  });

  return new Promise((resolve) => {
    server.listen(cfg.port, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ port, origin: 'http://localhost:' + port, stats, flags, sessions, cfg, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 8642);
  startMock({ port, serverTimeoutMs: 20 * 60 * 1000, frontTimeoutMs: 3 * 60 * 1000, frontBufferMs: 60 * 1000 }).then((m) => {
    console.log('Mock Brightspace on ' + m.origin + '/d2l/login');
  });
}
