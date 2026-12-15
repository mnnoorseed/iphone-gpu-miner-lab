import { connect } from "cloudflare:sockets";
import { DurableObject } from "cloudflare:workers";

const MAX_SESSIONS = 4;
const MAX_CLIENT_MESSAGE_BYTES = 16 * 1024;
const MAX_UPSTREAM_BUFFER_CHARS = 64 * 1024;
const MAX_QUEUED_CLIENT_BYTES = 64 * 1024;
const MAX_SESSION_MS = 12 * 60 * 60 * 1000;

export class StratumRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sessions = new Map();
    this.pendingSessions = 0;
    this.nextSessionId = 1;
  }

  async fetch(request) {
    const origin = request.headers.get("Origin");
    if (!this.env.ALLOWED_ORIGIN || origin !== this.env.ALLOWED_ORIGIN) {
      return new Response("Origin not allowed", { status: 403 });
    }
    const requestUrl = new URL(request.url);
    if (!this.env.RELAY_TOKEN || requestUrl.searchParams.get("token") !== this.env.RELAY_TOKEN) {
      return new Response("Relay token required", { status: 401 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }
    if (this.sessions.size + this.pendingSessions >= MAX_SESSIONS) {
      return new Response("Relay is at session capacity", { status: 429 });
    }
    const host = this.env.POOL_HOST;
    const port = Number(this.env.POOL_PORT);
    const useTls = this.env.POOL_TLS === "true";
    if (!useTls && this.env.ALLOW_PLAINTEXT_POOL !== "true") {
      return new Response("Plaintext upstream requires explicit ALLOW_PLAINTEXT_POOL=true", { status: 503 });
    }
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      return new Response("Pool endpoint is not configured", { status: 503 });
    }

    this.pendingSessions++;
    let upstream;
    try {
      upstream = connect(
        { hostname: host, port },
        { secureTransport: useTls ? "on" : "off", allowHalfOpen: true }
      );
      await upstream.opened;
    } catch (error) {
      console.error("[stratum-relay] upstream connect failed", {
        host,
        port,
        tls: useTls,
        errorName: error?.name ?? "Error",
        errorMessage: String(error?.message ?? error)
      });
      this.pendingSessions--;
      try { await upstream?.close(); } catch {}
      return new Response("Could not connect to configured pool", { status: 502 });
    }
    this.pendingSessions--;

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    const id = this.nextSessionId++;
    const session = {
      id, server, upstream, reader: upstream.readable.getReader(),
      writer: upstream.writable.getWriter(), closed: false, writeChain: Promise.resolve(),
      queuedClientBytes: 0
    };
    session.maxAgeTimer = setTimeout(
      () => this.closeSession(session, 1001, "Session time limit reached"),
      MAX_SESSION_MS
    );
    this.sessions.set(id, session);

    server.addEventListener("message", event => {
      this.handleClientMessage(session, event).catch(() => this.closeSession(session, 1011, "Relay write failed"));
    });
    server.addEventListener("close", () => this.closeSession(session, 1000, "Client disconnected"));
    server.addEventListener("error", () => this.closeSession(session, 1011, "Client socket error"));

    // The Durable Object remains active while its accepted WebSocket and upstream I/O are active.
    session.pumpPromise = this.pumpUpstream(session);
    this.ctx.waitUntil(session.pumpPromise);
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleClientMessage(session, event) {
    if (session.closed) return;
    if (typeof event.data !== "string") {
      await this.closeSession(session, 1003, "Text JSON frames only");
      return;
    }
    if (new TextEncoder().encode(event.data).byteLength > MAX_CLIENT_MESSAGE_BYTES) {
      await this.closeSession(session, 1009, "Message too large");
      return;
    }
    let parsed;
    try { parsed = JSON.parse(event.data); } catch {
      await this.closeSession(session, 1003, "Only JSON Stratum messages are accepted");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      await this.closeSession(session, 1003, "Invalid Stratum message");
      return;
    }
    const line = event.data.endsWith("\n") ? event.data : event.data + "\n";
    const byteLength = new TextEncoder().encode(line).byteLength;
    if (session.queuedClientBytes + byteLength > MAX_QUEUED_CLIENT_BYTES) {
      await this.closeSession(session, 1008, "Client send queue limit exceeded");
      return;
    }
    session.queuedClientBytes += byteLength;
    session.writeChain = session.writeChain.then(async () => {
      if (!session.closed) await session.writer.write(new TextEncoder().encode(line));
    }).finally(() => {
      session.queuedClientBytes = Math.max(0, session.queuedClientBytes - byteLength);
    });
    await session.writeChain;
  }

  async pumpUpstream(session) {
    const decoder = new TextDecoder();
    let pending = "";
    try {
      while (!session.closed) {
        const { value, done } = await session.reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        if (pending.length > MAX_UPSTREAM_BUFFER_CHARS) throw new Error("Upstream line buffer exceeded limit");
        let newline;
        while ((newline = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, newline).trim();
          pending = pending.slice(newline + 1);
          if (line && session.server.readyState === WebSocket.OPEN) session.server.send(line);
        }
      }
      if (pending.trim() && session.server.readyState === WebSocket.OPEN) session.server.send(pending.trim());
      await this.closeSession(session, 1011, "Pool connection ended");
    } catch {
      await this.closeSession(session, 1011, "Pool connection failed");
    }
  }

  async closeSession(session, code = 1000, reason = "Closed") {
    if (session.closed) return;
    session.closed = true;
    clearTimeout(session.maxAgeTimer);
    this.sessions.delete(session.id);
    try { if (session.server.readyState < WebSocket.CLOSING) session.server.close(code, reason); } catch {}
    try { await session.reader.cancel(); } catch {}
    try { await session.writer.close(); } catch {}
    try { await session.upstream.close(); } catch {}
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/stratum") return new Response("Not found", { status: 404 });
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const id = env.STRATUM_RELAY.idFromName("mini-miner-shared-relay");
    return env.STRATUM_RELAY.get(id).fetch(request);
  }
};
