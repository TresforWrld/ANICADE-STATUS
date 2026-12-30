# ANICADE STATUS

Zero-dependency uptime / status page for ANICADE TECH services, built in Zambia.

It polls a list of URLs, records every check, and serves a glass status page
plus a small JSON API. No npm install, no database, no build step.

## What works (v1)

- Polls every service in `config.json` with `fetch` and a per-check timeout.
- A service is **up** when it answers with HTTP 200–399, otherwise **down**
  (including timeouts and network errors, with the error recorded).
- History kept in memory and persisted to `data/history.json`
  (capped at the latest 500 checks per service; the file is git-ignored).
- Glass status page at `/` in ANICADE TECH colours
  (navy `#0B1C2D`, cyan `#00BFFF`, gold `#C6A85C`, Orbitron/Rajdhani with
  system-font fallback), auto-refreshing every 30 seconds.
- JSON API: `/api/status`, `/api/history`, `/healthz`.
- Uptime percentage per service, calculated from recorded checks.
- Tests (`node --test`) that run the real server against a local stub target.

## Not built yet (roadmap)

- Alerts (WhatsApp / email / Telegram) when a service goes down or recovers.
- Database storage (SQLite/Postgres) instead of the JSON history file.
- Incident notes / maintenance windows, response-time charts, public
  uptime badges, and per-service detail pages.
- Authentication for an admin view. Do not expose anything sensitive
  through this server — the status data is public by design.

## Run

Requires Node.js 18 or newer (uses the built-in `fetch`).

```bash
node server.js
# or
npm start
```

Then open <http://localhost:3000>.

Environment variables:

| Variable      | Default       | Meaning                          |
| ------------- | ------------- | -------------------------------- |
| `PORT`        | `3000`        | Port to listen on                |
| `CONFIG_PATH` | `./config.json` | Path to an alternative config  |

Example: `PORT=8080 node server.js`

## Configure

Edit `config.json`:

```json
{
  "title": "ANICADE STATUS",
  "checkIntervalMs": 60000,
  "timeoutMs": 10000,
  "services": [
    { "name": "ANICADE TECH", "url": "https://anicadetech.xyz", "description": "Main ANICADE TECH website" },
    { "name": "APK Store", "url": "https://anicadetech.xyz/apk", "description": "ANICADE APK Store" },
    { "name": "Anime Anicade", "url": "https://animeani.web.app", "description": "Anime Anicade streaming site" },
    { "name": "Bots", "url": "https://anicadetech.xyz/bots", "description": "ANICADE TECH bots page" }
  ]
}
```

- `checkIntervalMs` — how often to poll (default 60s). The first check runs
  immediately at startup.
- `timeoutMs` — per-request timeout.
- Add or remove services freely; each needs a `name` and a valid `url`.

Note: uptime % is calculated only from checks this process has recorded.
A fresh start (or a deleted `data/history.json`) starts counting from zero —
it is not a long-term SLA measurement.

## API

### `GET /api/status`

```json
{
  "title": "ANICADE STATUS",
  "overall": "operational",
  "generatedAt": "2026-12-30T11:45:00.000Z",
  "checkIntervalMs": 60000,
  "services": [
    {
      "name": "ANICADE TECH",
      "url": "https://anicadetech.xyz",
      "description": "Main ANICADE TECH website",
      "status": "up",
      "statusCode": 200,
      "responseMs": 412,
      "error": null,
      "lastCheckedAt": "2026-12-30T11:44:58.000Z",
      "checks": 120,
      "uptimePercent": 99.17
    }
  ]
}
```

`overall` is `operational` (all up), `degraded` (at least one down), or
`unknown` (no checks recorded yet). `uptimePercent` is `null` before the
first check.

### `GET /api/history`

Latest checks, newest last. Optional query parameters:

- `?service=APK%20Store` — only that service
- `?limit=50` — how many entries (default 100, max 2000)

### `GET /healthz`

`{ "ok": true }` — for hosting platforms and load balancers.

## Test

```bash
npm test
# or
node --test
```

The tests start the server on an ephemeral port with a local stub target
(one endpoint returning 200, one returning 500) and verify `/`,
`/api/status`, `/api/history`, history persistence, and the uptime maths.
They never poll the real ANICADE TECH URLs.

## Project layout

```
server.js          server, checker, page renderer (single file, zero deps)
config.json        services to check + poll settings
data/history.json  recorded checks (created at runtime, git-ignored)
test/              node --test suite
```

## Licence

MIT — Copyright (c) 2026 Tresfor / ANICADE TECH. See [LICENSE](LICENSE).
