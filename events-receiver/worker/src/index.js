// xbotz events receiver — Cloudflare Worker: D1 buffer + WebSocket push.
//
//   POST /events              xbotz forwarder -> here. HMAC-verified
//                             (X-Xbotz-Signature: sha256=<hex>, keyed with
//                             XBOTZ_EVENTS_SECRET), deduped by event_id,
//                             inserted into D1, then pushed to live sockets.
//   GET  /listen?after=<id>   Agent-box consumer. Bearer CONSUMER_TOKEN,
//                             WebSocket upgrade. Unacked rows after the
//                             cursor replay from D1, then live push.
//                             The client sends {type:"ack",ids:[...]} only
//                             after spool fsync; acked rows are deleted.
//                             {type:"ping"} -> {type:"pong"}.
//   POST /ack {ids:[...]}     Bearer CONSUMER_TOKEN. HTTP ack fallback.
//   GET  /health              Liveness probe.
//
// No polling anywhere: the consumer dials out and holds the socket open,
// so the agent box needs no inbound port or public URL. Delivery is
// at-least-once — unacked rows replay on reconnect and the consumer
// dedupes by event_id.

export class EventHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);

    // Internal: the Worker POSTs each newly stored event here and the
    // Durable Object fans it out to every connected consumer socket.
    if (url.pathname === "/push" && request.method === "POST") {
      const msg = await request.text();
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(msg);
        } catch {
          // Dead socket; hibernation cleanup will reap it.
        }
      }
      return Response.json({ ok: true, sockets: this.ctx.getWebSockets().length });
    }

    if (url.pathname === "/listen") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);

      // Replay everything still unacked after the consumer's cursor,
      // then mark the socket live. Rows acked during replay are deleted
      // by webSocketMessage; the consumer dedupes any overlap.
      let after = Number(url.searchParams.get("after") || 0);
      let replayed = 0;
      for (;;) {
        const { results } = await this.env.DB.prepare(
          "SELECT id, event_id, payload FROM events WHERE id > ? ORDER BY id LIMIT 500",
        )
          .bind(after)
          .all();
        for (const row of results) {
          server.send(
            JSON.stringify({
              id: row.id,
              event_id: row.event_id,
              payload: JSON.parse(row.payload),
            }),
          );
          after = row.id;
        }
        replayed += results.length;
        if (results.length < 500) break;
      }
      server.send(JSON.stringify({ type: "ready", replayed }));
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws, message) {
    let m;
    try {
      m = JSON.parse(message);
    } catch {
      return;
    }
    if (m.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (m.type === "ack" && Array.isArray(m.ids) && m.ids.length) {
      await deleteEvents(this.env.DB, m.ids);
    }
  }

  async webSocketClose() {}
  async webSocketError() {}
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "ok", storage: "d1", push: "websocket" });
    }

    if (request.method === "POST" && url.pathname === "/events") {
      if (!env.XBOTZ_EVENTS_SECRET) {
        return Response.json({ ok: false, error: "no secret" }, { status: 503 });
      }
      // Verify against the raw body bytes, before parsing or trusting it.
      const body = await request.arrayBuffer();
      const signature = request.headers.get("X-Xbotz-Signature") || "";
      if (!(await verifySignature(env.XBOTZ_EVENTS_SECRET, body, signature))) {
        return Response.json({ ok: false, error: "bad signature" }, { status: 401 });
      }
      let envelope;
      try {
        envelope = JSON.parse(new TextDecoder().decode(body));
      } catch {
        return Response.json({ ok: false, error: "bad json" }, { status: 400 });
      }

      // event_id is UNIQUE in D1, so a redelivery inserts nothing and
      // is reported as a duplicate instead of pushing twice.
      const eventId = String(envelope.event_id || crypto.randomUUID());
      const inserted = await env.DB.prepare(
        "INSERT OR IGNORE INTO events (event_id, payload, created_at) VALUES (?, ?, ?)",
      )
        .bind(eventId, JSON.stringify(envelope), Date.now())
        .run();

      if (inserted.meta.changes > 0) {
        const row = await env.DB.prepare("SELECT id FROM events WHERE event_id = ?")
          .bind(eventId)
          .first();
        const stub = env.HUB.get(env.HUB.idFromName("main"));
        await stub.fetch("https://hub/push", {
          method: "POST",
          body: JSON.stringify({ id: row.id, event_id: eventId, payload: envelope }),
        });
      }
      return Response.json({
        ok: true,
        event_id: eventId,
        duplicate: inserted.meta.changes === 0,
      });
    }

    // Everything below is consumer-facing and Bearer-authenticated.
    if (!authorized(request, env)) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
    }

    if (url.pathname === "/listen") {
      const stub = env.HUB.get(env.HUB.idFromName("main"));
      return stub.fetch(request);
    }

    if (request.method === "POST" && url.pathname === "/ack") {
      const { ids } = await request.json().catch(() => ({ ids: [] }));
      if (Array.isArray(ids) && ids.length) {
        await deleteEvents(env.DB, ids);
      }
      return Response.json({ ok: true, acked: (ids || []).length });
    }

    return Response.json({ ok: false, error: "not found" }, { status: 404 });
  },
};

async function deleteEvents(db, ids) {
  const placeholders = ids.map(() => "?").join(",");
  await db
    .prepare(`DELETE FROM events WHERE id IN (${placeholders})`)
    .bind(...ids)
    .run();
}

function authorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  return Boolean(env.CONSUMER_TOKEN) && header === `Bearer ${env.CONSUMER_TOKEN}`;
}

async function verifySignature(secret, body, header) {
  if (!header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, body);
  const expected =
    "sha256=" +
    [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== header.length) return false;
  // Constant-time compare.
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
  }
  return diff === 0;
}
