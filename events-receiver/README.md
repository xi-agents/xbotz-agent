# xbotz events receiver

Reference receiving side for the xbotz owner **events webhook**: a
Cloudflare Worker buffers pushed Telegram events in D1 and pushes them
over an outbound WebSocket to a small Node consumer on your agent's
host, which spools them durably for the agent. No polling anywhere,
and the agent host needs no inbound port or public URL.

```text
xbotz ──POST /events (HMAC)──▶ CF Worker ──▶ D1 (events, cursor)
                                              │ WebSocket push
agent host: consumer (outbound WSS) ──▶ spool JSONL (fsync) ──▶ hook wake ──▶ agent
                                              └── ack only after spool fsync
```

This is a standalone reference implementation you deploy yourself —
it is not part of the xbotz server. It implements the receiver
contract in [`docs/architecture/events-receiver.md`](../docs/architecture/events-receiver.md); xbotz itself only POSTs
to the owner's `events_webhook_url`. Any HTTPS endpoint that
verifies the HMAC signature and answers `200` fast can replace it.

## Layout

```text
events-receiver/
├── README.md
├── package.json                  # wrangler + check/consumer scripts
├── .env.example                  # configuration names only, no values
├── worker/
│   ├── src/index.js              # Worker + EventHub Durable Object
│   ├── wrangler.jsonc            # D1 + DO bindings (fill in database_id)
│   └── migrations/
│       └── 0001_events.sql       # events(id, event_id UNIQUE, payload, created_at)
└── consumer/
    ├── ws-cf-events.mjs          # Node WSS consumer -> spool JSONL
    ├── xbotz-events-receiver.service   # systemd user-unit template
    └── hooks/
        └── xbotz-events-watch.sh # example spool-watch wake hook
```

## How it works

### Worker (`worker/src/index.js`)

| Route | Auth | Behaviour |
|---|---|---|
| `POST /events` | `X-Xbotz-Signature: sha256=<hex>` HMAC-SHA256 of the raw body, keyed with `XBOTZ_EVENTS_SECRET` | Verify → dedup insert into D1 (`event_id` UNIQUE, `INSERT OR IGNORE`) → push to connected sockets via the `EventHub` Durable Object → `200 {ok, event_id, duplicate}` |
| `GET /listen?after=<cursor>` | `Authorization: Bearer <CONSUMER_TOKEN>`, WebSocket upgrade | Replay unacked D1 rows with `id > cursor` (in 500-row batches), send `{type:"ready", replayed}`, then live-push each new event as `{id, event_id, payload}` |
| `POST /ack` `{ids:[...]}` | Bearer `CONSUMER_TOKEN` | HTTP ack fallback: delete those rows |
| `GET /health` | — | `{status:"ok", storage:"d1", push:"websocket"}` |

Over the socket the consumer sends `{type:"ack", ids:[...]}` (acked
rows are deleted from D1) and `{type:"ping"}` every 30s, answered with
`{type:"pong"}`.

### Consumer (`consumer/ws-cf-events.mjs`)

- Dials `XBOTZ_EVENTS_WS_URL?after=<cursor>` with the Bearer token and
  holds the socket open; reconnects with exponential backoff
  (1s → 60s cap) and reconnects if pongs stop for 90s.
- For each event: append the payload to `events.jsonl` in the state
  dir, **fsync**, persist the cursor (`consumer-state.json`), then ack.
  Ack-after-fsync + cursor replay = at-least-once delivery across
  consumer/box restarts; dedup by `event_id` (rebuilt from the spool at
  startup) absorbs replays.
- Wake is separate from receipt: a watcher/hook notices new spool
  lines and wakes the agent (see `consumer/hooks/` for an example);
  filtering (whose messages are prompts vs. data) is the agent's
  brief, never the receiver's. Replies go back through the xbotz MCP
  surface with the envelope's `bot_id`, not through this receiver.

## Deploy the Worker

Prereqs: a Cloudflare account, Node ≥ 22, `npm install` (or pnpm) in
this directory for wrangler.

```bash
cd events-receiver
npm install

# 1. Create the D1 database; paste the printed database_id into
#    worker/wrangler.jsonc (account-specific — keep your filled-in
#    value out of shared commits).
npx wrangler d1 create xbotz-events

# 2. Apply the schema.
npm run db:migrate:remote

# 3. Set the two secrets (values never enter git or this README):
#    XBOTZ_EVENTS_SECRET = the owner's events_webhook_secret in xbotz
#    CONSUMER_TOKEN      = a fresh random token for the consumer
npx wrangler secret put XBOTZ_EVENTS_SECRET --config worker/wrangler.jsonc
npx wrangler secret put CONSUMER_TOKEN --config worker/wrangler.jsonc

# 4. Deploy.
npm run worker:deploy
```

Then, in xbotz (owner `/webhook` menu), set `events_webhook_url` to
`https://<worker-host>/events` and `events_webhook_secret` to the same
value as `XBOTZ_EVENTS_SECRET`. xbotz times out at 5s and
disables the webhook after 5 consecutive non-2xx responses — the
Worker answers as soon as the row is in D1, so this stays fast.

Local dev: `npm run db:migrate:local` + `npm run worker:dev`, with
`XBOTZ_EVENTS_SECRET` / `CONSUMER_TOKEN` in `worker/.dev.vars`
(gitignored).

## Run the consumer

Configuration is environment-only (see `.env.example`):

| Variable | Meaning |
|---|---|
| `XBOTZ_EVENTS_WS_URL` | `wss://<worker-host>/listen` (required) |
| `CONSUMER_TOKEN` | Bearer token matching the Worker secret, **or** |
| `XBOTZ_EVENTS_TOKEN_FILE` | 0600 file holding the token (bare or `KEY=value`) |
| `XBOTZ_EVENTS_STATE_DIR` | Spool + cursor dir (default `~/.local/state/xbotz-events`) |

```bash
XBOTZ_EVENTS_WS_URL=wss://<worker-host>/listen \
XBOTZ_EVENTS_TOKEN_FILE=~/.config/secrets/xbotz-events.env \
node consumer/ws-cf-events.mjs
```

For a supervised install, copy
`consumer/xbotz-events-receiver.service` to
`~/.config/systemd/user/`, edit the URL/paths, then
`systemctl --user enable --now xbotz-events-receiver.service`.
If the host requires an egress proxy for outbound WSS, uncomment the
proxy lines in the unit (`NODE_USE_ENV_PROXY=1` + `https_proxy`).

Verify end to end: send a message to one of the owner's bots → a line
lands in `events.jsonl` → the wake hook fires → the agent replies via
MCP from the originating `bot_id`.

## Guarantees and limits

- **At-least-once, deduped.** xbotz redeliveries dedupe on the D1
  `event_id` UNIQUE constraint; consumer replays dedupe against the
  spool. No ordering guarantee across bots.
- **Ack = spooled.** Rows are deleted from D1 only after the consumer
  fsynced them locally. A down consumer just accumulates rows in D1.
- **Replay batches.** Reconnect replay pages through unacked rows
  500 at a time until the backlog is drained, then the socket is live.
- **Secrets by name only.** This repo carries secret *names*
  (`XBOTZ_EVENTS_SECRET`, `CONSUMER_TOKEN`) and a placeholder
  `database_id` — never values, tokens, or account ids.

## Check

```bash
npm run check   # node --check on worker + consumer
```
