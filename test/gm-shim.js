// Minimal Tampermonkey API shim for the mock pages. GM values live in
// localStorage under "gm." so tests can seed and read them.
(function () {
  'use strict';
  window.unsafeWindow = window;
  window.GM_getValue = function (k, d) {
    const v = localStorage.getItem('gm.' + k);
    if (v === null) return d;
    try { return JSON.parse(v); } catch (e) { return d; }
  };
  window.GM_setValue = function (k, v) { localStorage.setItem('gm.' + k, JSON.stringify(v)); };
  window.__gmMenu = [];
  window.GM_registerMenuCommand = function (name, fn) { window.__gmMenu.push({ name: name, fn: fn }); return window.__gmMenu.length; };
})();
