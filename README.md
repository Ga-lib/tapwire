# Tapwire

[![Tapwire checks](https://github.com/Ga-lib/tapwire/actions/workflows/checks.yml/badge.svg)](https://github.com/Ga-lib/tapwire/actions/workflows/checks.yml)

A webhook inbox, API tester and uptime monitor for developers. No sign-up needed.

**Live:** <https://tapwire.pages.dev> (press **Create my webhook URL**, then **Send a sample**) · [example status page](https://tapwire.pages.dev/status/demo)

![Tapwire showing a list of webhooks next to a signed Stripe event](docs/screenshot.png)

## What it does

| Tool | What you get |
| --- | --- |
| **Inbox** | A URL that records every request and shows it live. Search by text, method or signature. Replay a request to any URL, or forward each one with up to five attempts. |
| **Debugging** | Events that were sent twice are marked, any two requests can be compared line by line, and one request can be shared through a link that hides secret headers. The whole inbox exports to JSON. |
| **Signature checks** | GitHub, Stripe, Shopify, Slack, Standard Webhooks and plain HMAC-SHA256. A failed check says why: wrong secret, missing header or old timestamp. Tapwire also gives you tested Node.js and Python code to make the same check on your own server. |
| **Tester** | Paste a cURL command or fill in the form, then send a request and check its status, speed, headers, body or a JSON value. |
| **Monitors** | The same checks every 5, 15 or 60 minutes, with p50 and p95 speed, incidents, Slack or Discord alerts and a public status page. |
| **Command line** | Live webhooks on your own machine, without a tunnel. |

```bash
export TAPWIRE_KEY=tw_your_key
npx github:Ga-lib/tapwire listen https://tapwire.pages.dev/h/your_endpoint --to http://localhost:3000/webhooks
```

## How it works

```mermaid
flowchart LR
  S[Stripe, GitHub, your service] -->|webhook| P[Pages: API in Hono]
  U[Browser or command line] -->|REST| P
  P -->|store| E[(Durable Object<br/>one per webhook URL)]
  E -.->|WebSocket| U
  E -->|forward and retry| T[Your server]
  P --> D[(D1 database)]
  C[Cron, every minute] --> M[Engine: run due monitors] --> D
```

- **One Durable Object per webhook URL.** It keeps the settings in memory and the requests in its own SQLite database, so receiving a webhook never waits for the shared database. It also holds the live connections and sets an alarm for each retry.
- **D1** holds what is shared: workspaces, monitors, checks and incidents.
- **Pages** serves the interface and the API. **The engine** is a second Worker with no public address. It holds the Durable Objects, the schedule and the rate limits, which Pages cannot hold itself.

| Folder | Purpose |
| --- | --- |
| `src/core/` | Signatures, assertions, the outgoing HTTP client and its URL guard |
| `src/api/` | Routes, input schemas and the OpenAPI document |
| `src/engine/` | The Durable Object, the schedule and the rate limits |
| `web/` | Interface in React |
| `cli/` | The command-line tool, one file with no dependencies |

## Caching

| What | How |
| --- | --- |
| Endpoint settings | Kept in the memory of the Durable Object and written through on change |
| Status pages | Cached at the edge for 60 seconds. `X-Cache` shows `HIT` or `MISS`, and query strings cannot skip the cache. |
| Monitor list | `ETag` with `304 Not Modified` |
| Interface files | Hashed names, cached for a year |

## API

Every feature is available over REST. Send the workspace key as a Bearer token.

```bash
curl https://tapwire.pages.dev/api/v1/endpoints \
  -H "Authorization: Bearer $TAPWIRE_KEY" -H "Content-Type: application/json" \
  -d '{"name":"Payments","provider":"stripe","secret":"whsec_…"}'
```

The routes are listed at [/docs](https://tapwire.pages.dev/docs) and described in [/openapi.json](https://tapwire.pages.dev/openapi.json), which is generated from the same schemas that check the input.

## Security

- Workspace keys are random and stored only as SHA-256 hashes. A lost key cannot be recovered, and a leaked one can be replaced at once.
- Signing secrets can be set but are never returned by the API.
- Outgoing requests cannot reach private addresses or Tapwire itself, use only common web ports, stop after 10 seconds, and never follow redirects.
- Replies from a webhook URL can only be JSON or plain text and are sandboxed, so the URL cannot host a web page.
- The interface runs under a strict Content Security Policy with no inline scripts.
- Share links are off until someone makes one, last 7 days, and hide headers and query values that look secret.
- Rate limits apply to each address and each endpoint.

Anyone who knows a webhook URL can send to it. Turn on signature checks if that matters, and do not send real customer data to a shared demo server.

## Tests

```bash
npm ci
npm run lint && npm run typecheck
npm test
```

The tests run inside the real Workers runtime with a real D1 database and real Durable Objects. Only the internet is replaced by a stand-in. They cover the published GitHub and Standard Webhooks signature examples, blocked addresses, access between workspaces on every route, overlapping schedule ticks, the full retry sequence, upgrades of endpoints made by an older version, and cache behaviour. The Node.js and Python code that the interface offers is run against genuine, changed, unsigned and expired requests.

After each push, GitHub Actions waits for the new version to go live and then runs `scripts/live-check.mjs` in Chrome: it creates a workspace, receives a signed webhook over the live connection, compares, shares and replays requests, tests an API, starts a monitor and deletes everything again. The same check runs every day.

## Run it locally

```bash
npm ci
npm run dev    # http://localhost:8787
```

This runs the app and the engine as one Worker with local data. No Cloudflare account is needed.

## Deploy to your own account (free plan)

```bash
npx wrangler login
npx wrangler d1 create tapwire      # put the ID in wrangler.jsonc and engine/wrangler.jsonc
npm run migrate
npm run deploy:engine
npm run deploy:app
```

Set `APP_HOST` in both files to your own address. Tapwire uses it to avoid calling itself.

After that you can connect the repository in Cloudflare Pages, with the build command `npm run build` and the output folder `dist`, so each push updates the app. Changes in `src/engine/` or `src/core/` also need `npm run deploy:engine`.

## Free limits

Everything runs on Cloudflare's free plan. When a daily allowance is used up, requests fail until the next day and nothing is charged. To stay inside it:

- A workspace can have 10 endpoints and 5 monitors. The whole server runs at most 50 monitors.
- Each endpoint keeps its latest 200 requests for up to 7 days.
- Tapwire cannot call other Workers on the same Cloudflare account through their `workers.dev` address. Cloudflare answers those with 404.
- Workspaces that nobody opens for 30 days are deleted.

## License

[MIT](LICENSE)
