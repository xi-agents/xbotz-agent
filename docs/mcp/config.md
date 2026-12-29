---
title: 'Bot Config — `bot_config_get` / `bot_config_update`'
---

> **Status: implemented.** Verified live 2026-12-12.

One generic representative for config — no tool per field. Adding a field never needs a new tool.

The config is owner-level — the `bot_id` selector only proves the caller owns a bot; the value read or written is the owner's. No running bot client is needed to read or update it.

## Tools

- `bot_config_get(field_name, bot_id)` — read one config field by name.
- `bot_config_update(field_name, value, bot_id)` — update one config field by name.

Example — re-enable a webhook the guard disabled:

```
bot_config_update("events_webhook_enabled", true, bot_id=123456789)
```

Re-enabling resets the failure counter to 0.

## Allowlist

Only explicitly allowlisted fields can be read or updated via MCP. Allowlisted now:

| Field | Type |
|-------|------|
| `events_webhook_url` | string (URL) or null |
| `events_webhook_secret` | string |
| `events_webhook_enabled` | boolean |

NOT allowlisted (rejected with an error): `bot_token`, `api_id`, `api_hash`, session strings, database credentials, internal state, and the per-bot kill switches (managed via the `/webhook` menu).

## Validation

The server validates the value against the field's declared type (including URL validity for `events_webhook_url`). A value that does not match fails with an error and nothing is written. The tool's own input schema validates only the call shape (`field_name` is a string, `value` is present).
