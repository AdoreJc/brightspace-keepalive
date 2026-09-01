// ==UserScript==
// @name         Brightspace Session Keep-Alive
// @namespace    https://github.com/AdoreJc/brightspace-keepalive
// @version      1.1.1
// @description  Keep Brightspace session alive with periodic lightweight requests
// @supportURL   https://github.com/AdoreJc/brightspace-keepalive/issues
// @match        https://*.brightspace.com/d2l/*
// @grant        none
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

// Polling interval in minutes
const INTERVAL_MIN = 5;

setInterval(() => {
  fetch('/d2l/api/versions/', { credentials: 'include' });
}, INTERVAL_MIN * 60 * 1000);
