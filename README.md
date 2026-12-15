# Brightspace Session Keep-Alive

A Tampermonkey userscript that keeps your Brightspace (D2L) session alive and shows the session state in a small status pill.

[Install from Greasy Fork](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)

## Why

Brightspace logs you out after a period of inactivity (the school sets how long). Reading course material or writing in another app doesn't count as activity, so you come back to the login page. This script sends the same request Brightspace's own "stay signed in" prompt sends, every few minutes, and tells you when the session is lost.

Version 1.x pinged `/d2l/api/versions/`. That endpoint answers even without a login, so it never touched your session and could not tell you whether you were still logged in. Version 2 fixes both.

## Features

- **Real keep-alive.** Calls Brightspace's session extend request (`POST /d2l/lp/auth/session/extend`) every 5 minutes by default.
- **No inactivity prompt.** After each successful ping it restarts Brightspace's inactivity timer in all open tabs, and answers the prompt if it does appear.
- **Login detection.** When the session is gone (server says so, 401/403, or a redirect to the login page), the pill turns red and the script stops pinging. Log in again in any tab and it resumes by itself.
- **One ping for all tabs.** Open tabs elect one tab to send the requests, so ten open tabs still mean one request per interval.
- **Status pill.** A small pill in a screen corner:
  - green: session alive, with time since the last successful ping and a countdown to the next one
  - yellow: a ping failed (network or server error), retrying
  - red: logged out
  - grey: paused
- **Panel.** Click the pill for session status, the last pings (time, HTTP status, result), **Ping now**, **Pause/Resume**, the interval, an optional notification, and **Hide**.
- Drag the pill to any corner; the corner is remembered.
- Light and dark mode follow your system. The UI is in Chinese if your browser language is Chinese, English otherwise.
- No external resources, no tracking. The UI lives in a Shadow DOM so it doesn't clash with Brightspace styles.

## Screenshots

| Pill | Panel (light) | Panel (dark) |
|---|---|---|
| ![Pill](docs/pill.png) | ![Panel, light mode](docs/panel-light.png) | ![Panel, dark mode](docs/panel-dark.png) |

Other states: ![retrying](docs/pill-retrying.png) ![logged out](docs/pill-loggedOut.png) ![paused](docs/pill-paused.png)

## Installation

[![Install from Greasy Fork](https://img.shields.io/badge/Install-Greasy%20Fork-690000?logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0id2hpdGUiPjxjaXJjbGUgY3g9IjEyIiBjeT0iMTIiIHI9IjEwIi8+PC9zdmc+)](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser
2. Click the badge above or go to [Greasy Fork](https://greasyfork.org/en/scripts/593924-brightspace-session-keep-alive)
3. Click **Install this script**

### Your school uses its own domain

The script runs on `https://*.brightspace.com/d2l/*`. If your Brightspace is at another address (for example `https://learn.example.edu/d2l/home`), add a match for it: in Tampermonkey open the script, go to **Settings** → **Includes/Excludes** → **User matches** → **Add…**, and enter `https://learn.example.edu/d2l/*`. Tampermonkey keeps user matches when the script updates.

## Browser Setup (Keep the Page Active)

The script only runs while a Brightspace tab is **open and loaded**. Modern browsers put inactive tabs to sleep to save memory. A sleeping tab runs no scripts, so no ping is sent and the session expires. Turn off tab sleeping in your browser:

- **Chrome**: Settings → **Performance** → **Memory** → turn **Memory Saver** off
- **Edge**: Settings → **System and performance** → **Performance** → **Memory** → turn **Automatically put tabs to sleep** off
- **Firefox**: open `about:config` and set `browser.tabs.unloadOnLowMemory` to `false`

Also make sure that:

- At least one Brightspace tab stays open. You can minimize it or switch to other tabs, but don't close it.
- Tampermonkey is enabled for the site. On Chrome/Edge 138+, open the Tampermonkey extension details page and turn on **Allow User Scripts**, or no userscript will run.
- Your computer doesn't go to sleep. Scripts stop while the system is asleep. After it wakes up, the script pings at once; if the session ran out in the meantime, the pill turns red.

## How It Works

These details come from Brightspace's public front-end bundle (`D2L.LP.Web.Desktop.js`, objects `D2L.PT.Auth.SessionTimeout` and `D2L.LP.Web.UI.Rpc`) and from requests against a Brightspace site without logging in.

1. **Extending the session.** Brightspace's "stay signed in" prompt sends an RPC request: `POST /d2l/lp/auth/session/extend` with the form fields `isXhr=true`, `requestId`, and `d2l_referrer` set to the CSRF token Brightspace keeps in `localStorage['XSRF.Token']`. The reply looks like `while(1);{"Data":{"session":{"HasExpired":false,"KeepAlive":true}}, ...}`. The script sends the same request. `HasExpired: true` means the session is gone.
2. **The inactivity prompt.** Every Brightspace tab runs a timer that opens the "your session is about to expire" prompt shortly before the timeout. The timer restarts whenever `localStorage['Session.LastAccessed']` changes, in any tab. After a successful ping the script writes that key, as Brightspace itself does after an extend, so the prompt never opens. If it is open anyway, the script fires Brightspace's own `FraUserEvent`, which Brightspace treats like a click on the prompt.
3. **Detecting a logout.** If extend doesn't give a clear answer (an error, a redirect, an unexpected reply), the script checks `GET /d2l/api/lp/<version>/users/whoami`, which needs a login: 200 means logged in, 401/403 or a login page means logged out. If whoami says you are logged in but extend refused the CSRF token, the script fetches a fresh token from `/d2l/lp/auth/xsrf-tokens` and retries. While logged out, the script only re-checks whoami every 2 minutes, and immediately when Brightspace signals a new login in another tab.
4. **Tabs.** Tabs share their state through `localStorage` keys starting with `bska.`. One tab is the leader and sends the pings; when it closes, another tab takes over.

### About the inactivity prompt

Earlier versions of this README said the prompt was frontend-only and could be ignored. That was only half right. The prompt itself is a client-side timer, but when the server session really expires, Brightspace marks the session expired in every tab and sends you to the login page. With v1, nothing kept the server session alive, so the prompt was a real warning. With v2 the server session is extended and the prompt timer is restarted after every ping.

What this script cannot do: keep you logged in past a hard limit your school sets on total session length, or survive the browser discarding or freezing every Brightspace tab.

## Configuration

Use the panel (click the pill):

- **Interval (min)**: 1 to 60 minutes, default 5. Pick a value well below your school's inactivity timeout.
- **Notify me when the session is lost**: off by default. Turning it on asks for browser notification permission.
- **Hide**: hides the pill. Bring it back from the Tampermonkey menu: **Show status pill**. The menu also has **Hide status pill** and **Ping now**.

Settings are stored by Tampermonkey and shared by all your Brightspace tabs.

## Testing

`test/` contains a mock Brightspace server and an end-to-end test that drives headless Chrome over the DevTools protocol (Node 22+ and Chrome/Edge; no npm packages):

```sh
node test/e2e.mjs                # run the scenarios
node test/e2e.mjs --screenshots  # also refresh docs/*.png
node test/mock-server.mjs 8642   # run the mock by hand: http://localhost:8642/d2l/login
```

The mock emulates the endpoints above, a server session that expires without activity, and a client-side inactivity timer that logs you out when its prompt is ignored. It is a model of Brightspace, not Brightspace itself.

## License

[MIT](LICENSE)
