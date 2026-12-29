---
title: 'MCP — Agent Control of Telegram Bots'
---

> **Status: implemented.** Verified live 2026-12-12. The 42 tools below are registered and callable.

xbotz exposes an MCP (Model Context Protocol) server so an agent can control the owner's Telegram bots — send and read messages, list chats, and update webhook config — without holding the MTProto session. The webhook is the ears (push); MCP is the hands (control). Together they give the agent the same effective control as holding the account.

## Connect

The endpoint is streamable HTTP at `/mcp` on your xbotz server's host — the full URL is shown in the `/mcp` menu in the bot:

```text
https://<your-xbotz-host>/mcp
```

Authenticate every request with the API key from the `/mcp` menu (🔑 API Keys) as a bearer token. Example client configuration (any MCP client that supports streamable HTTP + headers):

```json
{
  "mcpServers": {
    "xbotz": {
      "url": "https://<your-xbotz-host>/mcp",
      "headers": { "Authorization": "Bearer <your-api-key>" }
    }
  }
}
```

Keep the key in your client's secret store, never in a committed config file. First call after connecting: `list_bots` — it proves the key, the endpoint, and which bots the key may drive.

## Naming — tools mirror Kurigram

Tool names are the same as the Kurigram Client method names, so using MCP is calling the same function you would call in Kurigram code. This is deliberate: anyone who knows Pyrogram/Kurigram already knows the MCP surface.

| MCP tool | Kurigram method it calls |
|----------|--------------------------|
| `send_message` | `Client.send_message` |
| `get_messages` | `Client.get_messages` |
| `get_chat_history` | `Client.get_chat_history` |
| `list_chats` | `Client.get_dialogs` |
| `get_chat_info` | `Client.get_chat` |
| `get_bot_info` | client identity + webhook status (no Telegram call) |
| `list_bots` | xbotz ownership (no Telegram call) |
| `bot_config_get` / `bot_config_update` | xbotz owner config (no Telegram call) |
| `edit_message_text` | `Client.edit_message_text` |
| `edit_message_caption` | `Client.edit_message_caption` |
| `edit_message_reply_markup` | `Client.edit_message_reply_markup` |
| `delete_messages` | `Client.delete_messages` |
| `forward_messages` | `Client.forward_messages` |
| `copy_message` | `Client.copy_message` |
| `pin_chat_message` | `Client.pin_chat_message` |
| `unpin_chat_message` | `Client.unpin_chat_message` |
| `get_chat_member` | `Client.get_chat_member` |
| `get_chat_members_count` | `Client.get_chat_members_count` |
| `send_chat_action` | `Client.send_chat_action` |
| `send_photo` | `Client.send_photo` |
| `send_document` | `Client.send_document` |
| `send_video` | `Client.send_video` |
| `send_audio` | `Client.send_audio` |
| `send_animation` | `Client.send_animation` |
| `send_voice` | `Client.send_voice` |
| `send_video_note` | `Client.send_video_note` |
| `send_sticker` | `Client.send_sticker` |
| `send_poll` | `Client.send_poll` |
| `send_location` | `Client.send_location` |
| `send_venue` | `Client.send_venue` |
| `send_contact` | `Client.send_contact` |
| `send_dice` | `Client.send_dice` |
| `ban_chat_member` | `Client.ban_chat_member` |
| `unban_chat_member` | `Client.unban_chat_member` |
| `restrict_chat_member` | `Client.restrict_chat_member` |
| `promote_chat_member` | `Client.promote_chat_member` |
| `set_chat_title` | `Client.set_chat_title` |
| `set_chat_description` | `Client.set_chat_description` |
| `set_chat_photo` | `Client.set_chat_photo` |
| `set_chat_permissions` | `Client.set_chat_permissions` |
| `delete_chat_photo` | `Client.delete_chat_photo` |

Reference for the full method surface: [Kurigram API methods](https://docs.kurigram.dev/api/methods/) (Client methods) and [Kurigram bound methods](https://docs.kurigram.dev/api/bound-methods/) (operations on a Message/Chat you already hold — reply, edit, delete, forward, react, pin — which take explicit IDs and are the model for future tools).

## Identity binding — the API key IS the user, plus a scope

Each user creates **API keys** — one per agent/use-case — in the `/mcp` menu (🔑 API Keys), choosing the scopes each key carries (`full` = every tool, chosen consciously like any other scope). The agent installs the MCP with whichever key it was given; a narrow key leaked is revoked without touching the others. A user with no keys yet is prompted to create the first one — nothing is auto-generated.

- The server authenticates the key on every request (`Authorization: Bearer <key>`) and resolves it server-side to exactly one user plus that key's scope and optional bot allowlist.
- Every tool except `list_bots` takes a `bot_id` selector: the agent picks one of the key owner's bots per call. The selector is ownership-checked per call — a caller can never drive a bot another user owns. A key may additionally carry a **bot allowlist**: bots outside it are "unknown" to that key, and `list_bots` only lists allowed bots.
- **Always pass `bot_id` explicitly** — even when the key can drive only one bot. There is no default bot and no fan-out: one call, one bot. Missing or unknown `bot_id` is an error listing the available bots, never a guess. `list_bots` is the discovery tool (bot_id, username if present, MCP-enabled, connected).
- **Per-bot kill switch:** each bot has a switch in the `/mcp` menu (a bot never toggled is enabled). A bot whose switch is off cannot be driven by any of the owner's keys — the call errors naming the disabled bot, not a blind 401. The owner switch (**MCP access** in the `/mcp` menu header) disables **all** of the user's keys at once; each key also has its own enable/disable and can be revoked individually without touching the others.

### Scopes

Scope is per key, not per bot. Creating a key is a **multi-select**: toggle any combination of scopes, then confirm. Tiers are cumulative (messaging includes the read-only tools, moderation includes messaging; `config` stands alone; `full` includes everything, making other scopes next to it redundant), and the union is enforced at tool dispatch — a tool outside the key's scopes returns a clear error naming the tool and the key's scope. Scopes of an existing key can be edited in its detail view:

| Preset | Grants |
|--------|--------|
| `read-only` | `list_bots`, `get_*`, `list_chats` — nothing that changes Telegram state |
| `messaging` | read-only + send/edit/forward/copy/pin/delete messages and media sends |
| `moderation` | messaging + ban/unban/restrict/promote and chat settings |
| `config` | `bot_config_get`/`bot_config_update` only (combinable, e.g. `messaging` + `config`) |
| `full` | every tool, including `bot_config_get`/`bot_config_update` |

`bot_config_get` is deliberately not in read-only: it can read the webhook secret. Only the SHA-256 hash of each key is stored; the plaintext is shown once at creation and cannot be recovered later — a lost key is revoked and replaced.
- **The MCP key is NOT the bot_token.** It is a separate, independent secret per user (a generated random token, stored hashed). bot_token authenticates the bot to Telegram (full Bot API access); the MCP key authenticates the agent to xbotz's MCP server (only the tools below, bound to the key owner's bots). If they were the same, the agent could bypass xbotz and talk to Telegram directly, and rotating one would force rotating the other.

## Menus — `/mcp` and `/webhook`

Both are standalone commands — the owner-level config surface:

- **`/mcp`** — the MCP-access owner switch, 🔑 API Keys (create keys by multi-selecting scopes + label, per-key detail summary with 🎯 Scopes and 🤖 Bots submenus, last-used/tool calls, enable/disable, revoke, and ☑ Select Mode with staged bulk enable/disable/revoke), the server endpoint, observability, rate-limit status, and the bot list with per-bot kill switches. Every key is shown once at creation.
- **`/webhook`** — the owner-level events webhook URL, HMAC secret (set via message input or regenerate), the master toggle, per-bot kill switches, and delivery/failure status. One URL for all the owner's bots; the receiver routes by `bot_id` from the envelope.

## What works for a bot — live matrix (2026-12-11)

Telegram restricts some methods to user accounts. That is not an xbotz bug — the same call fails the same way in Kurigram. The matrix is the behaviour; the agent adapts to it.

| Tool | Bot account | UserBot | Notes |
|------|-------------|---------|-------|
| `send_message` | works | works | verified live (message_id 241) |
| `get_bot_info` | works | works | |
| `get_chat_info` | works | works | |
| `bot_config_get` | works | works | no Telegram call |
| `bot_config_update` | untested | untested | write op, not live-tested yet |
| `list_bots` | works | works | no Telegram call |
| `list_chats` | `BOT_METHOD_INVALID` | works | `messages.GetDialogs` is user-only per official Telegram |
| `get_messages` | works | works | by message ID, bot-safe per Kurigram docs |
| `get_chat_history` | `BOT_METHOD_INVALID` | works | `messages.GetHistory` is user-only per official Telegram |
| Message ops (`edit_message_text`, `edit_message_caption`, `edit_message_reply_markup`, `delete_messages`, `forward_messages`, `copy_message`, `pin_chat_message`, `unpin_chat_message`, `get_chat_member`, `get_chat_members_count`, `send_chat_action`) | works | works | verified live 2026-12-12 (edit/pin/unpin/forward/copy/member/count/action/delete) |
| Media sends (`send_photo` … `send_dice`) | works | works | verified live 2026-12-12; media by URL/file_id only |
| Moderation (`ban_chat_member` … `delete_chat_photo`) | works with admin rights | works with admin rights | verified live 2026-12-12 (description/permissions/unban; ban/restrict/promote refused `USER_ADMIN_INVALID` because every member is admin — the refusal surfaces intact) |

## Errors are signals

A Telegram RPC error is surfaced to the agent as an `is_error` result carrying the Telegram message, e.g.:

```
Error executing tool list_chats: Telegram says: [400 BOT_METHOD_INVALID] - The specified method cannot be used by bots. (caused by "messages.GetDialogs")
```

The agent learns from the error that the controlled bot does not support that method. Do not "fix" a `BOT_METHOD_INVALID` by working around it inside the tool — the method is user-only per official Telegram, and the error is the correct answer. The Telegram error text is preserved end to end, not flattened into a generic tool failure.

**FloodWait is the agent's to handle.** When a method called from MCP hits `FloodWait`/`FloodPremiumWait`, xbotz does not sleep-and-retry server-side; the exception surfaces immediately as the tool error, carrying the wait seconds (`[420 FLOOD_WAIT_X] Please wait 87 seconds...`). The agent owns retry timing — it knows whether the call is worth re-issuing after the wait. Over-long text still becomes a document attachment, as in normal bot use.

## Rate limit — token bucket per user

Each user has a token bucket, shared across all of their bots **and all of their keys** (a scoped key is not a way around the limit). Defaults: **burst 60, refill 1 token/second** — up to 60 requests at once, sustained 60/minute. It is not a rigid 1-per-second cap: an idle bucket refills to full (never above burst), so bursts after quiet periods pass; only sustained traffic above the refill rate is throttled.

- **Defaults** can be raised by the server operator; a change applies live, no restart. Pace by the response headers below rather than assuming a fixed rate.
- **Every authenticated response** carries `X-RateLimit-Limit` (burst capacity) and `X-RateLimit-Remaining` (tokens left), so the agent can pace itself.
- **Empty bucket → HTTP 429** with a `Retry-After` header (seconds until the next token) and a JSON body carrying `retry_after`. The agent owns retry timing, same as FloodWait.
- Every authenticated HTTP request consumes a token, including MCP `initialize`/`tools/list` — the burst absorbs normal session setup. There is no per-IP limit, no per-tool weighting, and no bypass; ask the operator to raise the limit if a key legitimately needs more.

## Observability — what the `/mcp` menu shows

- **Last used** — when a key last authenticated, tracked **per key**. Recorded in batches (at most once per 5 minutes), not per request.
- **Tool calls** — cumulative per-tool counters per key. The main menu aggregates all keys; the API Keys submenu shows each key's own total/top tools.
- **Rate limit** — configured rate, burst, tokens remaining, and the owner's 429 count.
- **Audit log** — key create/revoke/scope edits and kill-switch toggles are logged server-side, never with key material.

## How the agent works with a bot

Because a bot cannot enumerate dialogs or history, the agent learns chats and messages from the [events webhook](/mcp/webhook): every incoming message arrives as a full Message JSON carrying `chat_id` + `message_id`. The agent then acts on those known IDs through the bot-safe MCP tools (`send_message`, `get_chat_info`). Enumerating dialogs and history (`list_chats`, `get_chat_history`) is a UserBot capability; fetching specific messages by ID (`get_messages`) works for bot accounts too (see the matrix above).

## Tools

No tool per field — one generic representative for config, so adding a field never needs a new tool.

| Tool | Description |
|------|-------------|
| `send_message(chat_id, text, bot_id, reply_to_message_id)` | Send a message (over-long text becomes a .txt document). |
| `get_messages(chat_id, message_ids, bot_id)` | Fetch specific messages by ID. |
| `get_chat_history(chat_id, limit, bot_id)` | Read recent messages (UserBot; bots get BOT_METHOD_INVALID). |
| `list_chats(bot_id)` | List chats the bot is in. |
| `get_chat_info(chat_id, bot_id)` | Info about a chat. |
| `get_bot_info(bot_id)` | Info about one of the user's bots, including webhook status (enabled, URL set?, consecutive failures, last error). |
| `list_bots()` | List all bots the key owner owns (bot_id, username, MCP-enabled, connected). |
| `bot_config_get(field_name, bot_id)` | Read one config field by name. |
| `bot_config_update(field_name, value, bot_id)` | Update one config field by name. |
| `edit_message_text(chat_id, message_id, text, bot_id)` | Edit a message the bot sent. |
| `edit_message_caption(chat_id, message_id, caption, bot_id)` | Edit a media caption. |
| `edit_message_reply_markup(chat_id, message_id, reply_markup, bot_id)` | Replace/remove inline keyboard (webhook JSON shape). |
| `delete_messages(chat_id, message_ids, bot_id)` | Delete one or more messages. |
| `forward_messages(chat_id, from_chat_id, message_ids, bot_id)` | Forward with header. |
| `copy_message(chat_id, from_chat_id, message_id, caption, bot_id)` | Copy without header. |
| `pin_chat_message(chat_id, message_id, disable_notification, bot_id)` | Pin a message. |
| `unpin_chat_message(chat_id, message_id, bot_id)` | Unpin (0 = most recent). |
| `get_chat_member(chat_id, user_id, bot_id)` | Member status/permissions. |
| `get_chat_members_count(chat_id, bot_id)` | Member count. |
| `send_chat_action(chat_id, action, bot_id)` | Typing/upload indicator (ChatAction name). |
| `send_photo(chat_id, photo, caption, bot_id)` | Send a photo by URL/file_id. |
| `send_document(chat_id, document, caption, file_name, bot_id)` | Send a document by URL/file_id. |
| `send_video(chat_id, video, caption, bot_id)` | Send a video by URL/file_id. |
| `send_audio(chat_id, audio, caption, performer, title, bot_id)` | Send audio by URL/file_id. |
| `send_animation(chat_id, animation, caption, bot_id)` | Send an animation/GIF by URL/file_id. |
| `send_voice(chat_id, voice, caption, bot_id)` | Send a voice message by URL/file_id. |
| `send_video_note(chat_id, video_note, bot_id)` | Send a video note by URL/file_id. |
| `send_sticker(chat_id, sticker, bot_id)` | Send a sticker by URL/file_id. |
| `send_poll(chat_id, question, options, is_anonymous, allows_multiple_answers, bot_id)` | Send a poll. |
| `send_location(chat_id, latitude, longitude, bot_id)` | Send a location. |
| `send_venue(chat_id, latitude, longitude, title, address, bot_id)` | Send a venue. |
| `send_contact(chat_id, phone_number, first_name, last_name, bot_id)` | Send a contact card. |
| `send_dice(chat_id, emoji, bot_id)` | Send a dice (🎲 default). |
| `ban_chat_member(chat_id, user_id, until_ts, revoke_messages, bot_id)` | Ban a member (admin). |
| `unban_chat_member(chat_id, user_id, bot_id)` | Unban a member (admin). |
| `restrict_chat_member(chat_id, user_id, permissions, until_ts, bot_id)` | Restrict a member (admin; permissions = ChatPermissions fields). |
| `promote_chat_member(chat_id, user_id, privileges, bot_id)` | Promote/demote admin (privileges = ChatAdministratorRights fields). |
| `set_chat_title(chat_id, title, bot_id)` | Set chat title (admin). |
| `set_chat_description(chat_id, description, bot_id)` | Set chat description (admin). |
| `set_chat_photo(chat_id, photo, bot_id)` | Set chat photo by URL/file_id (admin). |
| `set_chat_permissions(chat_id, permissions, bot_id)` | Set default member permissions (admin). |
| `delete_chat_photo(chat_id, bot_id)` | Delete chat photo (admin). |

`chat_id` is a destination, not an identity — the bot can only act in chats it already participates in, so it is safe as a parameter. `bot_id` is the selector: it picks which of the key owner's bots a call drives, and is ownership-checked per call.

## Transport

- **Transport:** streamable HTTP at `/mcp` with `Authorization: Bearer <key>`.
- **What MCP does NOT do:** it does not push new-message events. That is the [events webhook](/mcp/webhook). MCP notifications cover only resource/capability changes.

## Media sends

Media tools take an http(s) URL or a Telegram `file_id` — never file bytes
(MCP is JSON; base64 through an agent cannot carry large files). The server streams the URL from its source to Telegram; it does not download the file first. The guard: the host must resolve exclusively
to public IPs — loopback, link-local/cloud-metadata, RFC1918 and
CGNAT/tailnet are refused, so no URL can point at local or server-internal addresses. URL credentials are refused.

## Moderation

`ban_chat_member`, `unban_chat_member`, `restrict_chat_member`,
`promote_chat_member`, `set_chat_title`, `set_chat_description`,
`set_chat_photo`, `set_chat_permissions`, `delete_chat_photo` — 42 tools
total. The bot needs the matching admin rights in that chat
(`can_restrict_members` for ban/restrict/permissions,
`can_promote_members` for promote, `can_change_info` for
title/description/photo); Telegram's refusal surfaces as the tool error.
`permissions`/`privileges` are dicts of Kurigram `ChatPermissions` /
`ChatAdministratorRights` field names, validated before use.
`set_chat_photo` takes URL/file_id under the same media guard.

