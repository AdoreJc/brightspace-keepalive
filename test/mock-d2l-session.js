// Mock of Brightspace's client-side inactivity timer, modelled on
// D2L.PT.Auth.SessionTimeout in D2L.LP.Web.Desktop.js:
//   - restarts when localStorage['Session.LastAccessed'] changes (storage event)
//   - shows a warning WarningBuffer before SessionTimeout
//   - while the warning is open, a click, key press or 'FraUserEvent' runs the
//     extend handler (POST /d2l/lp/auth/session/extend)
//   - Session.Expired '1' -> logout handler, '2' -> "expired" banner
// Harsher than what we could confirm: when the warning countdown runs out it
// sets Session.Expired = '1' and navigates to /d2l/logout.
(function () {
  'use strict';
  const cfg = window.__MOCK;
  const warnEl = document.getElementById('d2l-session-warning');
  const expEl = document.getElementById('d2l-session-expired');
  const InitData = { WarningIsVisible: false, Extending: false };
  const sm = { InitData: InitData };
  window.D2L = { PT: { Auth: { SessionTimeout: { SessionManager: sm, InitData: InitData } } } };
  window.__mockStats = { warningsShown: 0, promptExtends: 0 };

  let warnTimer = null;
  let countdown = null;
  const isExpired = () => { const v = localStorage.getItem('Session.Expired'); return v === '1' || v === '2'; };

  function hideWarning() {
    InitData.WarningIsVisible = false;
    InitData.Extending = false;
    clearInterval(countdown);
    warnEl.style.display = 'none';
  }
  function resetTimer() {
    hideWarning();
    clearTimeout(warnTimer);
    warnTimer = setTimeout(showWarning, cfg.timeoutMs - cfg.bufferMs);
  }
  function showWarning() {
    if (InitData.WarningIsVisible || isExpired()) return;
    InitData.WarningIsVisible = true;
    window.__mockStats.warningsShown++;
    let left = Math.ceil(cfg.bufferMs / 1000);
    warnEl.textContent = 'Your session is about to expire (' + left + 's). Click anywhere to stay signed in.';
    warnEl.style.display = 'block';
    countdown = setInterval(function () {
      left--;
      warnEl.textContent = 'Your session is about to expire (' + left + 's). Click anywhere to stay signed in.';
      if (left <= 0) {
        clearInterval(countdown);
        localStorage.setItem('Session.Expired', '1');
        location.href = '/d2l/logout?src=timer';
      }
    }, 1000);
  }
  function extendFromPrompt() {
    if (!InitData.WarningIsVisible || InitData.Extending) return;
    InitData.Extending = true;
    window.__mockStats.promptExtends++;
    fetch('/d2l/lp/auth/session/extend', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'isXhr=true&requestId=1&d2l_referrer=' + encodeURIComponent(localStorage.getItem('XSRF.Token') || ''),
    }).then(function (r) { return r.text(); }).then(function (t) {
      const j = JSON.parse(t.substr(9));
      if (j.Data.session.HasExpired) localStorage.setItem('Session.Expired', '2');
      else { localStorage.setItem('Session.LastAccessed', String(Date.now())); resetTimer(); }
    }).catch(function () { InitData.Extending = false; });
  }

  window.addEventListener('storage', function (e) {
    if (e.key === 'Session.LastAccessed') resetTimer();
    else if (e.key === 'Session.Expired') {
      if (e.newValue === '1') location.href = '/d2l/logout?src=timer';
      else if (e.newValue === '2') { hideWarning(); expEl.style.display = 'block'; }
    }
  });
  document.addEventListener('click', extendFromPrompt);
  document.addEventListener('keypress', extendFromPrompt);
  window.addEventListener('FraUserEvent', extendFromPrompt);

  localStorage.setItem('XSRF.Token', cfg.xsrf);
  localStorage.setItem('Session.Expired', '0');
  localStorage.setItem('Session.UserId', cfg.userId);
  localStorage.setItem('Session.LastAccessed', String(Date.now()));
  resetTimer();
})();
