// End-to-end test: real headless Chrome (via the DevTools protocol, no npm
// dependencies) against the mock Brightspace server in mock-server.mjs.
//
//   node test/e2e.mjs                 run all scenarios
//   node test/e2e.mjs --screenshots   also write docs/*.png
//
// Set CHROME_PATH if Chrome is not in a standard location.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SHOTS = process.argv.includes('--screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const c = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const hit = c.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('Chrome not found; set CHROME_PATH');
  return hit;
}

// ------------------------------------------------------------ tiny CDP client
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

async function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bska-chrome-'));
  const proc = spawn(findChrome(), [
    '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-features=IntensiveWakeUpThrottling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--lang=en-US', '--window-size=1280,800', 'about:blank',
  ], { stdio: 'ignore' });
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
  const ws = new WebSocket('ws://127.0.0.1:' + port + wsPath);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  const cdp = new CDP(ws);
  return {
    cdp,
    async close() {
      try { await cdp.send('Browser.close'); } catch (e) { /* ignore */ }
      ws.close();
      await sleep(500);
      try { proc.kill(); } catch (e) { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    },
  };
}

async function newTab(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  const tab = {
    targetId, sessionId,
    async eval(expr) {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async go(u) {
      await cdp.send('Page.navigate', { url: u }, sessionId);
      await tab.waitFor('document.readyState === "complete" && location.href !== "about:blank"', 10000);
    },
    async waitFor(expr, timeout = 15000, label = expr) {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { last = await tab.eval(expr); if (last) return last; } catch (e) { last = e.message; }
        await sleep(200);
      }
      throw new Error('timeout waiting for: ' + label + ' (last: ' + JSON.stringify(last) + ')');
    },
    status: () => tab.eval('document.getElementById("bska-host") && document.getElementById("bska-host").getAttribute("data-status")'),
    leader: () => tab.eval('document.getElementById("bska-host") && document.getElementById("bska-host").getAttribute("data-leader")'),
    close: () => cdp.send('Target.closeTarget', { targetId }),
  };
  if (url) await tab.go(url);
  return tab;
}

const shadow = (sel) => 'document.getElementById("bska-host").shadowRoot.querySelector(' + JSON.stringify(sel) + ')';

// --------------------------------------------------------------- test runner
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log('PASS  ' + name + '  (' + (Date.now() - t0) + ' ms)');
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log('FAIL  ' + name + '\n      ' + e.message);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function main() {
  const mock = await startMock({ serverTimeoutMs: 8000, frontTimeoutMs: 9000, frontBufferMs: 3000 });
  const O = mock.origin;
  const admin = (a) => fetch(O + '/mock/admin?action=' + a, { method: 'POST' });
  const stats = async () => (await fetch(O + '/mock/stats')).json();
  const browser = await launch();
  const { cdp } = browser;
  let A, B, C;

  try {
    await step('login page shows "logged out"; logging in turns the pill green', async () => {
      A = await newTab(cdp, O + '/d2l/login');
      // 3-second interval for the test (the UI only offers whole minutes).
      await A.eval('localStorage.setItem("gm.intervalMin", "0.05"); true');
      await A.waitFor('document.getElementById("bska-host")', 5000, 'pill host');
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "loggedOut"', 8000, 'loggedOut on login page');
      const menu = await A.eval('window.__gmMenu.map(m => m.name)');
      assert(menu.includes('Show status pill') && menu.includes('Hide status pill'), 'menu commands registered: ' + menu);
      await A.eval('document.getElementById("login").click(); true');
      await A.waitFor('location.pathname === "/d2l/home"', 8000);
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000, 'alive after login');
    });

    await step('session survives well past server and frontend timeouts with no user activity', async () => {
      await admin('reset');
      await sleep(20000); // server timeout 8 s, frontend prompt at 6 s, logout at 9 s
      const s = await stats();
      assert(s.sessions === 1, 'server session still alive (sessions=' + s.sessions + ')');
      assert(s.timerLogouts === 0 && s.logouts === 0, 'no logout happened: ' + JSON.stringify(s));
      assert(s.extendOk >= 5 && s.extendOk <= 8, 'about one extend per 3 s: ' + s.extendOk);
      assert(await A.eval('location.pathname') === '/d2l/home', 'still on the course page');
      assert(await A.eval('window.__mockStats.warningsShown') === 0, 'inactivity prompt never appeared');
      assert(await A.status() === 'alive', 'pill alive');
    });

    await step('three tabs elect one leader and do not multiply the pings', async () => {
      B = await newTab(cdp, O + '/d2l/le/content/1/Home');
      C = await newTab(cdp, O + '/d2l/le/content/2/Home');
      await sleep(3000);
      await admin('reset');
      await sleep(12000);
      const s = await stats();
      const leaders = [await A.leader(), await B.leader(), await C.leader()].filter((x) => x === '1').length;
      assert(leaders === 1, 'exactly one leader, got ' + leaders);
      assert(s.extendOk >= 3 && s.extendOk <= 5, 'one ping per interval across 3 tabs (12 s / 3 s), got ' + s.extendOk);
      for (const t of [A, B, C]) assert(await t.status() === 'alive', 'every tab shows alive');
      const warns = await Promise.all([A, B, C].map((t) => t.eval('window.__mockStats.warningsShown')));
      assert(warns.every((w) => w === 0), 'no prompt in any tab: ' + warns);
    });

    await step('closing the leader tab hands over to another tab', async () => {
      const tabs = [A, B, C];
      const leaderIdx = (await Promise.all(tabs.map((t) => t.leader()))).indexOf('1');
      const old = tabs[leaderIdx];
      await old.close();
      const rest = tabs.filter((_, i) => i !== leaderIdx);
      await sleep(4000);
      const lead = await Promise.all(rest.map((t) => t.leader()));
      assert(lead.filter((x) => x === '1').length === 1, 'a new leader took over: ' + lead);
      await admin('reset');
      await sleep(7000);
      assert((await stats()).extendOk >= 2, 'pings continue after hand-over');
      [A, B] = rest;
      C = await newTab(cdp, O + '/d2l/le/content/3/Home');
    });

    await step('panel opens; "Pause" turns every tab grey and stops pings; "Resume" restarts', async () => {
      await A.eval(shadow('.pill') + '.click(); true');
      assert(await A.eval('!' + shadow('.panel') + '.hidden'), 'panel open');
      await A.eval(shadow('[data-act="pause"]') + '.click(); true');
      for (const t of [A, B, C]) await t.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "paused"', 3000, 'paused everywhere');
      await admin('reset');
      await sleep(7000);
      assert((await stats()).extendOk === 0, 'no extend while paused');
      await A.eval(shadow('[data-act="pause"]') + '.click(); true');
      for (const t of [A, B, C]) await t.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 5000, 'alive after resume');
      assert((await stats()).extendOk >= 1, 'resume pings at once');
    });

    await step('"Ping now" sends a request and adds a history row', async () => {
      await admin('reset');
      const before = await A.eval(shadow('ol') + '.children.length');
      await A.eval(shadow('[data-act="ping"]') + '.click(); true');
      await sleep(1500);
      assert((await stats()).extendOk >= 1, 'extend sent');
      const rows = await A.eval(shadow('ol') + '.children.length');
      assert(rows >= Math.min(before + 1, 8), 'history rows ' + before + ' -> ' + rows);
      const first = await A.eval(shadow('ol li') + '.textContent');
      assert(/HTTP 200/.test(first) && /alive/.test(first), 'latest row: ' + first);
    });

    await step('stale XSRF token: confirmed via whoami, token refreshed, still alive', async () => {
      await A.eval('localStorage.setItem("XSRF.Token", "stale-token"); true');
      await admin('reset');
      await A.eval(shadow('[data-act="ping"]') + '.click(); true');
      await sleep(2000);
      const s = await stats();
      assert(s.extendBadToken >= 1 && s.whoami >= 1 && s.xsrf >= 1 && s.extendOk >= 1, 'bad token -> whoami -> new token -> extend ok: ' + JSON.stringify(s));
      assert(await A.eval('localStorage.getItem("XSRF.Token") !== "stale-token"'), 'token refreshed');
      assert(await A.status() === 'alive', 'still alive');
    });

    await step('extend endpoint gone (404): falls back to whoami, stays alive', async () => {
      await admin('breakExtend');
      await A.eval(shadow('[data-act="ping"]') + '.click(); true');
      await sleep(2000);
      assert(await A.status() === 'alive', 'alive via fallback');
      const method = await A.eval(shadow('[data-v="method"]') + '.textContent');
      assert(/whoami/.test(method), 'method shows whoami fallback: ' + method);
      await admin('fixExtend');
      await A.eval(shadow('[data-act="ping"]') + '.click(); true');
      await sleep(1500);
    });

    await step('server down (503): yellow "retrying", then green again', async () => {
      await admin('down');
      await A.eval(shadow('[data-act="ping"]') + '.click(); true');
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "retrying"', 5000, 'retrying');
      await admin('up');
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000, 'alive again');
    });

    await step('session killed on the server: every tab goes red and pings stop', async () => {
      await admin('expire');
      for (const t of [A, B, C]) await t.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "loggedOut"', 8000, 'loggedOut');
      await admin('reset');
      await sleep(8000);
      const s = await stats();
      assert(s.extendOk === 0 && s.extendAnon === 0, 'no extend while logged out: ' + JSON.stringify(s));
      assert(s.whoami >= 1, 'cheap whoami re-check runs: ' + s.whoami);
      const hint = await A.eval(shadow('.hint') + '.textContent');
      assert(/Log in again/.test(hint), 'panel says how to recover: ' + hint);
    });

    await step('logging in again in one tab turns every tab green by itself', async () => {
      await B.go(O + '/d2l/login');
      await B.eval('document.getElementById("login").click(); true');
      await B.waitFor('location.pathname === "/d2l/home"', 8000);
      for (const t of [A, B, C]) await t.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000, 'alive after re-login');
    });

    await step('control: with the script paused the mock prompt appears and logs the user out', async () => {
      // Tabs may still be on the login page from the logout step; use a course page.
      await A.go(O + '/d2l/home');
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000, 'alive');
      await A.eval(shadow('[data-act="pause"]') + '.click(); true');
      await admin('reset');
      await A.waitFor('window.__mockStats && window.__mockStats.warningsShown > 0', 15000, 'prompt shown');
      const end = Date.now() + 10000;
      let s;
      while (Date.now() < end) { s = await stats(); if (s.timerLogouts >= 1) break; await sleep(300); }
      assert(s.timerLogouts >= 1, 'mock frontend timer logged out: ' + JSON.stringify(s));
      await A.waitFor('location.pathname === "/d2l/login"', 8000, 'on login page');
      await A.eval(shadow('[data-act="pause"]') + '.click(); true'); // resume for the next steps
      await A.eval('document.getElementById("login").click(); true');
      await A.waitFor('location.pathname === "/d2l/home"', 8000);
      await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000, 'alive');
    });

    await step('prompt already open: the script answers it through FraUserEvent', async () => {
      await cdp.send('Page.bringToFront', {}, A.sessionId);
      await A.eval('window.D2L.PT.Auth.SessionTimeout.InitData.WarningIsVisible = true; document.getElementById("d2l-session-warning").style.display = "block"; true');
      await A.waitFor('window.__mockStats.promptExtends > 0', 8000, 'prompt extended by Brightspace handler');
      await A.waitFor('!window.D2L.PT.Auth.SessionTimeout.InitData.WarningIsVisible', 5000, 'prompt closed');
    });

    await step('drag the pill to the top-left corner; corner persists after reload', async () => {
      const r = await A.eval('(() => { const b = ' + shadow('.pill') + '.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()');
      await A.eval(shadow('[data-act="close"]') + '.click(); true');
      await cdp.send('Page.bringToFront', {}, A.sessionId);
      const mouse = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, A.sessionId);
      await mouse('mousePressed', r.x, r.y);
      for (let i = 1; i <= 10; i++) await mouse('mouseMoved', r.x - (r.x - 60) * i / 10, r.y - (r.y - 40) * i / 10);
      await mouse('mouseReleased', 60, 40);
      await sleep(300);
      assert(await A.eval('localStorage.getItem("gm.corner")') === '"tl"', 'corner saved as tl');
      assert(await A.eval('!!' + shadow('.panel') + '.hidden'), 'drag did not open the panel');
      await A.go(O + '/d2l/home');
      await A.waitFor('document.getElementById("bska-host")', 5000);
      const box = await A.eval('(() => { const b = document.getElementById("bska-host").getBoundingClientRect(); return { x: b.x, y: b.y }; })()');
      assert(box.x < 50 && box.y < 50, 'pill at top-left after reload: ' + JSON.stringify(box));
      await A.eval('localStorage.setItem("gm.corner", JSON.stringify("br")); true');
      await A.go(O + '/d2l/home');
      await A.waitFor('document.getElementById("bska-host")', 5000);
    });

    await step('menu commands hide and show the pill', async () => {
      await A.eval('window.__gmMenu.find(m => m.name === "Hide status pill").fn(); true');
      assert(await A.eval('document.getElementById("bska-host").style.display') === 'none', 'hidden');
      await A.eval('window.__gmMenu.find(m => m.name === "Show status pill").fn(); true');
      assert(await A.eval('document.getElementById("bska-host").style.display') === '', 'shown');
    });

    if (SHOTS) {
      await step('screenshots for the README', async () => {
        await cdp.send('Page.bringToFront', {}, A.sessionId);
        await A.eval('localStorage.setItem("gm.intervalMin", "5"); true');
        await admin('reset');
        await A.go(O + '/d2l/home');
        await A.waitFor('document.getElementById("bska-host").getAttribute("data-status") === "alive"', 8000);
        // fill a realistic history, then let the clock move a bit
        await A.eval('(() => { const s = JSON.parse(localStorage.getItem("bska.state")); const now = Date.now(); s.history = [0,1,2,3,4].map(i => ({ t: now - i * 300000, http: 200, result: "alive", mode: "extend", reason: "timer" })); s.lastOk = now - 95000; s.nextAt = now + 205000; localStorage.setItem("bska.state", JSON.stringify(s)); return true; })()');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 700, deviceScaleFactor: 2, mobile: false }, A.sessionId);
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, A.sessionId);
        await sleep(1200);
        const shot = async (file) => {
          const b = await A.eval('(() => { const r = document.getElementById("bska-host").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
          const pad = 18;
          const clip = { x: Math.max(0, b.x - pad), y: Math.max(0, b.y - pad), width: b.w + pad * 2, height: b.h + pad * 2, scale: 1 };
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false }, A.sessionId);
          fs.writeFileSync(path.join(ROOT, 'docs', file), Buffer.from(data, 'base64'));
        };
        fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
        await shot('pill.png');
        await A.eval(shadow('.pill') + '.click(); true');
        await sleep(300);
        await shot('panel-light.png');
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, A.sessionId);
        await sleep(300);
        await shot('panel-dark.png');
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, A.sessionId);
        // status variants of the pill
        const states = { retrying: { status: 'retrying', nextAt: Date.now() + 28000 }, loggedOut: { status: 'loggedOut' }, paused: { paused: true } };
        await A.eval(shadow('[data-act="close"]') + '.click(); true');
        for (const [name, patch] of Object.entries(states)) {
          await A.eval('(() => { const s = JSON.parse(localStorage.getItem("bska.state")); Object.assign(s, ' + JSON.stringify(patch) + '); localStorage.setItem("bska.state", JSON.stringify(s)); return true; })()');
          await sleep(1200);
          await shot('pill-' + name + '.png');
          await A.eval('(() => { const s = JSON.parse(localStorage.getItem("bska.state")); s.status = "alive"; s.paused = false; localStorage.setItem("bska.state", JSON.stringify(s)); return true; })()');
        }
      });
    }
  } finally {
    await browser.close();
    await mock.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
