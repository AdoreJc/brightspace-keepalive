# Brightspace Session Keep-Alive

A Tampermonkey userscript that keeps your Brightspace (D2L) session alive by periodically pinging a lightweight API endpoint.

[Install from Greasy Fork](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)

## Why

Brightspace sessions expire after a period of inactivity, which can be annoying when you're reading course materials or working on assignments. This script sends a small request every 5 minutes to keep the session from timing out — no page refresh needed.

## Installation

[![Install from Greasy Fork](https://img.shields.io/badge/Install-Greasy%20Fork-690000?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIi8+PC9zdmc+)](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser
2. Click the badge above or go to [Greasy Fork](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)
3. Click **Install this script**

## Browser Setup (Keep the Page Active)

The script only runs while a Brightspace tab is **open and loaded**. Modern browsers put inactive tabs to sleep to save memory. A sleeping tab runs no scripts, so no ping is sent and the session expires. Add Brightspace to your browser's "keep active" list:

- **Chrome**: Settings → **Performance** → **Memory Saver** → *Always keep these sites active* → **Add** → `brightspace.com` (or your school's domain, e.g. `yourschool.brightspace.com`)
- **Edge**: Settings → **System and performance** → **Sleeping tabs** → *Never put these sites to sleep* → **Add** → `brightspace.com`
- **Firefox**: open `about:config` and set `browser.tabs.unloadOnLowMemory` to `false`

Also make sure that:

- At least one Brightspace tab stays open. You can minimize it or switch to other tabs, but don't close it.
- Tampermonkey is enabled for the site. On Chrome/Edge 138+, open the Tampermonkey extension details page and turn on **Allow User Scripts**, or no userscript will run.
- Your computer doesn't go to sleep. Scripts stop while the system is asleep.

## How It Works

- Every **5 minutes**, fetches `/d2l/api/versions/` (a lightweight JSON endpoint)
- Includes session cookies to reset the server-side timeout

## Note

Brightspace may still show an inactivity popup reminder — that popup is driven by a **purely frontend timer** and is not tied to the actual server-side session. You can safely ignore it; the keep-alive ping prevents real session expiration regardless of whether you dismiss the popup.

## Configuration

Edit the constants at the top of the script:

```js
const INTERVAL_MIN = 5; // Change polling interval (minutes)
```

## License

[MIT](LICENSE)
