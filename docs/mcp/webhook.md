---
title: 'Events Webhook'
---

> **Status: implemented.** Owner-level config (one URL per user, demux by `bot_id`), receiver-side filtering, 5-failure guard — live and verified 2026-12-12. There is deliberately no per-event-type selection menu: xbotz forwards all incoming messages and the receiver filters.

Each user can push incoming Telegram events from all their bots to one receiver (an agent VM) via an owner-level events webhook. The agent is woken by the push, filters per its brief, and replies through MCP. No polling.

## Fields

Owner-level fields (one config per user):

| Field | Type | Description |
|-------|------|-------------|
| `events_webhook_url` | string, optional | Receiver URL. Empty = no push. |
| `events_webhook_secret` | string, optional | HMAC signing secret (not a bearer token — it is never sent; xbotz signs each push with it and the receiver verifies the signature). |
| `events_webhook_enabled` | boolean, default `true` when the URL is set | Forwarding happens only when the URL is set AND this is `true`. The guard flips it to `false` after N consecutive failures; the agent re-enables it via MCP (or the owner via the `/webhook` menu). |
| per-bot switches (menu only) | on/off per bot | Managed in the `/webhook` menu, not via MCP config. A bot never toggled is enabled. |
| failure counter (status) | integer | Consecutive delivery failures, shown in the `/webhook` menu and `get_bot_info`. |

Scope is per owner, not per bot — one URL for all the owner's bots, and the receiver routes by `bot_id` from the envelope. The `events_` prefix is deliberate: this is a general bot-event channel, not only notifications.

## How delivery works

For every incoming message, xbotz checks the owner's webhook config:

1. If forwarding is disabled, no URL is set, or the per-bot switch for this bot is off — the event is dropped immediately. No POST, no network call.
2. Otherwise the message is serialized into a JSON event and POSTed to `events_webhook_url`.
3. **Fire-and-forget:** the POST runs in the background with a short timeout (5s). A slow or dead receiver never blocks the bot's Telegram handling, and excess events are dropped rather than queued.

**No event-selection menu.** xbotz forwards all incoming messages; the receiver (agent) filters per its brief. xbotz stays a dumb pipe; the agent is the brain.

## Payload

JSON — envelope + full Message. The envelope is the stable, minimal contract (flat, for routing/dedup without deep parsing); `message` carries the full Message object so the agent has everything without xbotz having to guess which fields it needs.

```json
{
  "event_id": "123456789:12345",
  "bot_id": 123456789,
  "bot_username": "example_bot",
  "event_type": "message",
  "chat_id": -1001234567890,
  "chat_title": "Group A",
  "message_id": 12345,
  "sender_id": 987654321,
  "sender_name": "Sender",
  "text": "hello",
  "timestamp": "2026-12-10T17:00:00Z",
  "message": {
    "id": 12345,
    "date": "2026-12-10T17:00:00Z",
    "chat": { "id": -1001234567890, "type": "supergroup", "title": "Group A" },
    "from_user": { "id": 987654321, "first_name": "User" },
    "text": "hello",
    "entities": [],
    "reply_to_message": null
  }
}
```

- `event_id` is `bot_id:message_id`, for receiver deduplication.
- `bot_username` is the bot's username when the client is connected, `null` otherwise — a convenience for the receiver; `bot_id` is the routing key.
- `message` is the full Telegram Message object serialized as JSON (all fields — entities, `reply_to_message`, media metadata, caption, etc.). No media bytes — only metadata (including `file_id`, which the agent can re-send through the MCP media tools).
- The envelope fields are the stable contract; the `message` object is the detail and may carry fields beyond the envelope.
- The payload carries the message, so the agent can act without fetching it again.
- Only messages for now: only Message objects are forwarded. Other Telegram Update types (callback_query, inline_query, edited_message, channel_post) are not forwarded yet.
- **Auth:** HMAC-SHA256 signature over the raw body, keyed with `events_webhook_secret`, sent as `X-Xbotz-Signature: sha256=<hex>`. The secret itself is never transmitted and there is no `Authorization` header on the push — it is not a bearer token. (The reference receiver's `CONSUMER_TOKEN` bearer is a separate credential, only between its Worker and its consumer.) The receiver verifies the signature before waking anything.
- **Delivery:** at-least-once is acceptable; the receiver deduplicates by `event_id` / `message_id`. No retry on the POST — if the receiver is briefly down, events may be lost, but the agent can pull history via MCP.

## Thin guard — disable after N consecutive failures

A circuit breaker:

- Track consecutive POST failures per owner. Success resets the counter to 0.
- On N consecutive failures (default N=5, configurable), set `events_webhook_enabled=false` and log clearly. The bot keeps working on Telegram; only forwarding stops.
- When disabled, xbotz drops every event immediately — a boolean check, no POST. A dead receiver costs ~nothing per event.
- A failure is a timeout, a connection error, or a non-2xx (including 4xx — a 401/404 will never succeed, so it counts and disables quickly).
- **Re-enable via MCP or the `/webhook` menu:** when the agent is up again, it calls `bot_config_update("events_webhook_enabled", true)`. Re-enabling resets the failure counter to 0. The agent can check status first with `bot_config_get("events_webhook_enabled")` and `get_bot_info()`.
- Per-owner isolation: one owner's dead webhook does not affect another owner or Telegram handling. All of one owner's bots share the guard — they share the URL.

## Reference receiver

A receiver is any HTTPS endpoint that verifies the HMAC signature, deduplicates by `event_id`, and answers `200` fast (xbotz times out at 5s and disables the webhook after 5 consecutive non-2xx). The protocol:

- `POST /events`, `Content-Type: application/json`
- Header `X-Xbotz-Event: <event_type>` (default `message`)
- Header `X-Xbotz-Signature: sha256=<hex>` — HMAC-SHA256 of the **raw body bytes**, keyed with `events_webhook_secret`
- Body: the envelope above

A ready-to-use reference implementation lives in this repo at **[`events-receiver/`](https://github.com/xi-agents/xbotz-agent/tree/main/events-receiver)** — a Cloudflare Worker (HMAC verify, D1 buffer with `event_id` dedup, WebSocket push) plus a Node consumer on the agent host that spools events (fsync) and acks by cursor, with a systemd unit template. Set the same secret in the `/webhook` menu and in the Worker's secret store, then set `events_webhook_url` to the Worker's `/events` URL.

See also: [Events Receiver](/architecture/events-receiver).
