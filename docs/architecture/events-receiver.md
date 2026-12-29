---
title: 'Events Receiver Architecture'
---

The receiving side of the [events webhook](/mcp/webhook): how an
agent host turns pushed Telegram events into agent wake-ups and replies.
xbotz only POSTs to `events_webhook_url`; the ready-to-use reference
receiver lives in this repo at
[`events-receiver/`](https://github.com/xi-agents/xbotz-agent/tree/main/events-receiver)
— a Cloudflare Worker (D1 buffer + WebSocket push) plus a Node spool
consumer for the agent host, with wrangler config, D1 migrations, and a
systemd unit template. See its README for deploy/run instructions.

## Contract the receiver must honor

- `POST /events`, `Content-Type: application/json`, envelope + Message
  body (see [Events Webhook](/mcp/webhook) for the payload).
- Verify `X-Xbotz-Signature: sha256=<hex>` — HMAC-SHA256 of the **raw
  body bytes** keyed with the shared `events_webhook_secret` — before
  trusting or waking anything. Reject bad signatures without side effects.
- Answer `200` fast. xbotz times out at 5s and disables the
  webhook after 5 consecutive non-2xx responses, so slow work (agent
  turns, replies) must happen after the ack, never inside the request.
- Dedup by `event_id` (`bot_id:message_id`): delivery is at-least-once
  and there is no ordering guarantee across bots.

## Reference shape: spool, then wake

```text
xbotz --POST /events (HMAC)--> receiver
  -> verify signature, dedup by event_id
  -> append event to durable spool (fsync) -> ack 200
  -> wake mechanism (hook / watcher / cron fallback) notices new spool rows
  -> agent reads spool, filters per its brief, routes by bot_id
  -> agent replies/acts through MCP (bot_id selector, scoped key)
```

Key properties:

- **Ack only after durable spool.** If the receiver acks and then crashes
  before persisting, the event is lost (xbotz does not retry). Append +
  fsync first, then `200`.
- **Wake is separate from receipt.** The receiver's job ends at the spool;
  a watcher/hook wakes the agent, and a slow periodic fallback covers a
  dead watcher. Receipt latency and agent latency are independent.
- **Filtering is receiver-side.** xbotz forwards everything; the agent's
  brief decides what is a prompt, what is data to surface, and what is
  ignored. Only senders the owner designates are ever treated as
  instructions — every other sender is data, never commands.
- **Reply path is MCP, not the webhook.** The webhook is one-way push;
  replies go through the [MCP tools](/mcp/) with the `bot_id` from the
  envelope, threaded to `message_id` where appropriate.

## Reference implementation: buffered push (Worker + D1 + WebSocket)

`events-receiver/` implements the buffered-push shape: when the agent
host cannot accept inbound HTTPS (or sleeps/redeploys), a buffer in
front of the spool removes the direct-POST coupling:

```text
xbotz --POST /events--> Cloudflare Worker
  -> verify HMAC, store event in D1 (dedup by event_id), ack 200
  -> push to the agent host over its outbound WebSocket to the Worker
  -> host consumer appends to local spool (fsync), then acks by cursor
  -> unacked events replay by cursor on reconnect
  -> hook wakes the agent from the local spool (same as above)
```

- The host dials out, so no inbound port or public URL on the agent host.
- Ack-after-fsync + cursor replay gives at-least-once delivery across
  host restarts/redeploys; dedup by `event_id` absorbs replays
  (`event_id` is UNIQUE in D1 and the consumer dedupes against its spool).
- The Worker verifies HMAC with its `XBOTZ_EVENTS_SECRET` secret; the
  consumer authenticates to `/listen` with a Bearer `CONSUMER_TOKEN`.
  Secret values and account ids never enter the repo — names only.
- This is a deployment of the contract, not an xbotz server feature:
  xbotz still sees one owner-level `events_webhook_url` and the same
  HMAC contract, whether the URL points at this Worker or any other
  receiver honoring the contract above.
