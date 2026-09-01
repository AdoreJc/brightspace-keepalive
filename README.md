# Brightspace Session Keep-Alive

A Tampermonkey userscript that keeps your Brightspace (D2L) session alive by periodically pinging a lightweight API endpoint.

## Why

Brightspace sessions expire after a period of inactivity, which can be annoying when you're reading course materials or working on assignments. This script sends a small request every 10 minutes to keep the session from timing out — no page refresh needed.

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser
2. Open the raw [`brightspace-keepalive.user.js`](brightspace-keepalive.user.js) file
3. Tampermonkey will prompt you to install the script — click **Install**

## How It Works

- Every **5 minutes**, fetches `/d2l/api/versions/` (a lightweight JSON endpoint)
- Includes session cookies to reset the server-side timeout

## Configuration

Edit the constants at the top of the script:

```js
const INTERVAL_MIN = 5; // Change polling interval (minutes)
```

## License

[MIT](LICENSE)
