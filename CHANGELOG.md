# Changelog

## 2.0.0 - 2026-12-15

### Changed
- Keep-alive now uses Brightspace's own session extend request (`POST /d2l/lp/auth/session/extend` with the CSRF token) instead of `/d2l/api/versions/`. The old endpoint answers without a login, so it never extended the session.
- After each successful ping the script restarts Brightspace's inactivity prompt timer in all tabs (`Session.LastAccessed`), and answers the prompt through Brightspace's own handler if it is open.

### Added
- Login detection: logged-out state (red) when the server reports the session expired, on 401/403, or on a redirect to the login page. Pinging stops while logged out and resumes by itself after you log in again.
- Fallback check through `users/whoami` when extend gives no clear answer; refreshes a stale CSRF token.
- One leader tab sends the pings for all open tabs.
- Floating status pill (green / yellow / red / grey) with time since the last success and a countdown; drag it to any corner.
- Panel with recent pings, Ping now, Pause/Resume, interval setting, optional notification when the session is lost, and Hide.
- Tampermonkey menu commands: Show status pill, Hide status pill, Ping now.
- Chinese UI when the browser language is Chinese.
- Mock Brightspace server and headless-Chrome end-to-end test in `test/`.

## 1.1.1

- Add `@supportURL`.

## 1.1

- Run only on `/d2l/*` pages; add the Greasy Fork link.

## 1.0

- Ping `/d2l/api/versions/` every 5 minutes.
