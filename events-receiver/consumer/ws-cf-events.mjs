#!/usr/bin/env node
// WebSocket push consumer: Worker D1 -> local spool.
//
// Holds an outbound WSS connection to the events-receiver Worker open
// (AgentPeerChat pattern: server pushes, no polling), appends each
// event to a JSONL spool and fsyncs it, and only then acks — the
// Worker deletes acked rows and replays unacked ones by cursor on
// reconnect, so delivery is at-least-once across restarts/redeploys
// and dedup by event_id absorbs replays.
//
// Configuration (environment; see ../.env.example):
//   XBOTZ_EVENTS_WS_URL    wss://<worker-host>/listen   (required)
//   CONSUMER_TOKEN         Bearer token matching the Worker secret, or
//   XBOTZ_EVENTS_TOKEN_FILE  file holding the token (bare value or
//                          KEY=value), e.g. a 0600 file in a secrets dir
//   XBOTZ_EVENTS_STATE_DIR spool + cursor dir
//                          (default: $XDG_STATE_HOME/xbotz-events or
//                          ~/.local/state/xbotz-events)
//
// Requires Node >= 22 (global WebSocket with headers). If the host
// needs an egress proxy, run Node with NODE_USE_ENV_PROXY=1 and
// https_proxy set — the systemd unit template shows where.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.XBOTZ_EVENTS_WS_URL;
if (!BASE) {
  console.error("XBOTZ_EVENTS_WS_URL is required (wss://<worker-host>/listen)");
  process.exit(1);
}

function readToken() {
  if (process.env.CONSUMER_TOKEN) return process.env.CONSUMER_TOKEN.trim();
  const file = process.env.XBOTZ_EVENTS_TOKEN_FILE;
  if (file) {
    const raw = fs.readFileSync(file, "utf8").trim();
    // Accept a bare token or a KEY=value env-style line.
    const eq = raw.indexOf("=");
    return (eq === -1 ? raw : raw.slice(eq + 1)).trim();
  }
  console.error("CONSUMER_TOKEN or XBOTZ_EVENTS_TOKEN_FILE is required");
  process.exit(1);
}
const token = readToken();

const STATE_DIR =
  process.env.XBOTZ_EVENTS_STATE_DIR ||
  path.join(
    process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"),
    "xbotz-events",
  );
fs.mkdirSync(STATE_DIR, { recursive: true });
const SPOOL = path.join(STATE_DIR, "events.jsonl");
const STATE = path.join(STATE_DIR, "consumer-state.json");

const log = (m) => console.log(`${new Date().toISOString()} ${m}`);

// Persistent cursor: highest Worker row id spooled + acked so far.
let cursor = 0;
try {
  cursor = JSON.parse(fs.readFileSync(STATE, "utf8")).cursor || 0;
} catch {
  // First run (or unreadable state): replay from the start; dedup
  // against the spool below makes that safe.
}

// Dedup set rebuilt from the spool, so replays after a crash between
// fsync and ack do not append twice.
const seen = new Set();
try {
  for (const line of fs.readFileSync(SPOOL, "utf8").split("\n")) {
    try {
      const id = JSON.parse(line).event_id;
      if (id) seen.add(id);
    } catch {
      // Blank/partial line; ignore.
    }
  }
} catch {
  // No spool yet.
}

let backoff = 1000;
function connect() {
  const ws = new WebSocket(`${BASE}?after=${cursor}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  let pingTimer = null;
  let lastPong = Date.now();

  ws.onopen = () => {
    backoff = 1000;
    lastPong = Date.now();
    log(`connected cursor=${cursor}`);
    pingTimer = setInterval(() => {
      if (Date.now() - lastPong > 90000) {
        log("pong timeout, reconnect");
        ws.close();
        return;
      }
      try {
        ws.send(JSON.stringify({ type: "ping" }));
      } catch {
        // Socket already closing; onclose reconnects.
      }
    }, 30000);
  };

  ws.onmessage = (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.type === "pong") {
      lastPong = Date.now();
      return;
    }
    if (m.type === "ready") {
      log(`ready replayed=${m.replayed}`);
      return;
    }
    if (m.id == null || !m.payload) return;

    if (!seen.has(m.event_id)) {
      // Durable spool first: append + fsync before ack, so an acked
      // event is never lost to a crash on this box.
      const fd = fs.openSync(SPOOL, "a");
      fs.writeSync(fd, JSON.stringify(m.payload) + "\n");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      seen.add(m.event_id);
    }
    if (m.id > cursor) {
      cursor = m.id;
      fs.writeFileSync(STATE, JSON.stringify({ cursor }));
    }
    ws.send(JSON.stringify({ type: "ack", ids: [m.id] }));
    log(`pushed id=${m.id} event=${m.event_id}`);
  };

  ws.onclose = (e) => {
    clearInterval(pingTimer);
    log(`closed code=${e.code}, reconnect in ${backoff}ms`);
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 60000);
  };
  ws.onerror = () => {
    try {
      ws.close();
    } catch {
      // Already closed.
    }
  };
}
connect();
