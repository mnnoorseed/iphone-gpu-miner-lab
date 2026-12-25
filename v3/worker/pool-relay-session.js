// Per-device Durable Object for a long-lived Public Pool Stratum TCP/TLS session.
// Cloudflare keeps active outbound sockets alive for at most 15 minutes; rotate at 14 minutes.
import { rewritePoolRelayRequest, splitStratumFrames, PoolRelayFrameLimiter } from "../pool/stratum-relay-policy.js";

const ROTATE_AFTER_MS = 14 * 60 * 1000;
const MAX_FRAME_CHARS = 65536;

function fail(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

export class V3PoolRelaySession {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.session = null;
    this.openGeneration = 0;
  }

  async recordPoolSharePending(deviceId) {
    if (!this.env.DB) throw new Error("V3 D1 database binding is unavailable");
    const now = Date.now();
    await this.env.DB.prepare(`
      INSERT INTO v3_pool_device_stats
        (device_id, accepted_shares, rejected_shares, unknown_shares, pending_shares, last_share_at, last_share_status, updated_at)
      VALUES (?, 0, 0, 0, 1, ?, 'pending', ?)
      ON CONFLICT(device_id) DO UPDATE SET
        pending_shares = pending_shares + 1,
        last_share_at = excluded.last_share_at,
        last_share_status = 'pending',
        updated_at = excluded.updated_at
    `).bind(deviceId, now, now).run();
  }

  async recordPoolShareOutcome(deviceId, status) {
    if (!this.env.DB) throw new Error("V3 D1 database binding is unavailable");
    if (!["accepted", "rejected", "unknown"].includes(status)) throw new TypeError("Invalid pool share outcome");
    const now = Date.now();
    const accepted = status === "accepted" ? 1 : 0;
    const rejected = status === "rejected" ? 1 : 0;
    const unknown = status === "unknown" ? 1 : 0;
    await this.env.DB.prepare(`
      INSERT INTO v3_pool_device_stats
        (device_id, accepted_shares, rejected_shares, unknown_shares, pending_shares, last_share_at, last_share_status, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        accepted_shares = accepted_shares + excluded.accepted_shares,
        rejected_shares = rejected_shares + excluded.rejected_shares,
        unknown_shares = unknown_shares + excluded.unknown_shares,
        pending_shares = CASE WHEN pending_shares > 0 THEN pending_shares - 1 ELSE 0 END,
        last_share_at = excluded.last_share_at,
        last_share_status = excluded.last_share_status,
        updated_at = excluded.updated_at
    `).bind(deviceId, accepted, rejected, unknown, now, status, now).run();
  }

  async markPendingPoolSharesUnknown(deviceId) {
    if (!this.env.DB) return;
    const now = Date.now();
    await this.env.DB.prepare(`
      UPDATE v3_pool_device_stats
      SET unknown_shares = unknown_shares + pending_shares,
          pending_shares = 0,
          last_share_at = ?,
          last_share_status = 'unknown',
          updated_at = ?
      WHERE device_id = ? AND pending_shares > 0
    `).bind(now, now, deviceId).run();
  }

  async fetch(request) {
    if (typeof request.url === "string" && request.url.endsWith("/diagnostic") && request.method === "GET") {
      if (request.headers.get("x-v3-internal-admin") !== "network-diagnostic") return fail("Unauthorized", 401);
      const { testPublicPoolSocket } = await import("./pool-network-diagnostic.js");
      return json(await testPublicPoolSocket(this.env));
    }
    if (typeof request.url === "string" && request.url.endsWith("/status") && request.method === "GET") {
      if (request.headers.get("x-v3-internal-admin") !== "owner-console") return fail("Unauthorized", 401);
      const deviceId = request.headers.get("x-v3-device-id") || "";
      if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return fail("Internal device identity is invalid", 401);
      let session = this.session;
      if (session?.closePromise) await session.closePromise;
      session = this.session;
      if (session?.persistenceTasks?.size) {
        await Promise.allSettled([...session.persistenceTasks]);
      }
      session = this.session;
      if (session?.closePromise) await session.closePromise;
      session = this.session;
      if (!session || session.closed) {
        try { await this.markPendingPoolSharesUnknown(deviceId); } catch {}
      }
      return json({
        ok: true,
        active: !!session && !session.closed,
        deviceId: session?.deviceId ?? null,
        workerName: session?.workerName ?? null,
        startedAt: session?.startedAt ?? null,
        rotateAt: session?.rotateAt ?? null,
        inFlightSubmissions: session?.pendingSubmissions?.size ?? 0
      });
    }
    if (request.method !== "GET") return fail("Pool relay requires GET", 405);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return fail("WebSocket upgrade required", 426);
    }
    const deviceId = request.headers.get("x-v3-device-id") || "";
    const workerName = request.headers.get("x-v3-pool-worker") || "";
    if (!/^[0-9a-f-]{36}$/i.test(deviceId) || !workerName || workerName.length > 128 ||
        !workerName.endsWith("." + deviceId)) {
      return fail("Internal pool relay identity is invalid", 401);
    }
    const generation = ++this.openGeneration;
    if (this.session) await this.closeSession(this.session, 1012, "Replaced by a newer device session");
    return this.openSession(request, deviceId, workerName, generation);
  }

  async openSession(request, deviceId, workerName, generation = this.openGeneration) {
    const { connectPublicPoolTls } = await import("./pool-relay-socket.js");
    const upstream = connectPublicPoolTls(this.env);
    let openTimer;
    try {
      await Promise.race([
        upstream.opened,
        new Promise((_, reject) => {
          openTimer = setTimeout(() => reject(new Error("Public Pool TLS connection timed out")), 30000);
        })
      ]);
    }
    catch (error) {
      try { upstream.close(); } catch {}
      const { resolvePublicPoolDns } = await import("./pool-network-diagnostic.js");
      const dns = await resolvePublicPoolDns(String(this.env?.POOL_HOST || "public-pool.io"));
      console.error(JSON.stringify({
        message: "V3 Public Pool TLS connection failed", deviceId,
        error: error instanceof Error ? error.message : String(error),
        dns
      }));
      return fail("Could not establish a secure connection to Public Pool", 502);
    } finally {
      if (openTimer) clearTimeout(openTimer);
    }

    if (generation !== this.openGeneration) {
      try { upstream.close(); } catch {}
      return fail("Pool relay connection was superseded by a newer session", 409);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    try { await this.markPendingPoolSharesUnknown(deviceId); }
    catch (error) {
      console.error(JSON.stringify({ message: "Could not recover prior pool share counters", deviceId,
        error: error instanceof Error ? error.message : String(error) }));
    }
    if (generation !== this.openGeneration) {
      try { server.close(1012, "Pool relay connection superseded during recovery"); } catch {}
      try { upstream.close(); } catch {}
      return fail("Pool relay connection was superseded by a newer session", 409);
    }
    const session = {
      deviceId, workerName, server, upstream,
      pendingSubmissions: new Map(),
      persistenceTasks: new Set(),
      reader: upstream.readable.getReader(),
      writer: upstream.writable.getWriter(),
      encoder: new TextEncoder(),
      decoder: new TextDecoder(),
      writeQueue: Promise.resolve(),
      rateLimiter: new PoolRelayFrameLimiter(),
      startedAt: Date.now(),
      rotateAt: Date.now() + ROTATE_AFTER_MS,
      closed: false
    };
    this.session = session;

    server.addEventListener("message", event => {
      if (typeof event.data !== "string" || event.data.length > MAX_FRAME_CHARS) {
        void this.closeSession(session, 1008, "Only bounded text Stratum requests are accepted");
        return;
      }
      const lines = event.data.split(String.fromCharCode(10))
        .map(line => line.endsWith(String.fromCharCode(13)) ? line.slice(0, -1) : line)
        .filter(line => line.trim());
      if (!lines.length) {
        void this.closeSession(session, 1008, "Empty Stratum request");
        return;
      }
      if (!session.rateLimiter.beginFrame(lines.length)) {
        void this.closeSession(session, 1008, "Stratum relay message rate exceeded");
        return;
      }
      session.writeQueue = session.writeQueue.then(async () => {
        if (session.closed) return;
        for (const line of lines) {
          const forwarded = rewritePoolRelayRequest(line, workerName);
          const message = JSON.parse(forwarded);
          if (message.method === "mining.submit") {
            if (session.pendingSubmissions.size >= 64 || session.pendingSubmissions.has(message.id)) {
              throw new Error("Pool share request ledger is full or has a duplicate request ID");
            }
            const pending = { jobId: message.params[1], submittedAt: Date.now(), statsRecorded: false };
            session.pendingSubmissions.set(message.id, pending);
            try {
              await this.recordPoolSharePending(deviceId);
              pending.statsRecorded = true;
            } catch (error) {
              console.error(JSON.stringify({ message: "Could not persist pending pool share", deviceId,
                error: error instanceof Error ? error.message : String(error) }));
            }
          }
          if (session.closed) break;
          await session.writer.write(session.encoder.encode(forwarded));
        }
      }).catch(error => {
        console.error(JSON.stringify({
          message: "V3 pool relay rejected a device frame", deviceId,
          error: error instanceof Error ? error.message : String(error)
        }));
        void this.closeSession(session, 1008, "Invalid Stratum request");
      }).finally(() => session.rateLimiter.finishFrame());
    });
    server.addEventListener("close", () => { void this.closeSession(session, 1000, "Device disconnected"); });
    server.addEventListener("error", () => { void this.closeSession(session, 1011, "Pool relay transport error"); });

    try {
      await this.state.storage.setAlarm(Date.now() + ROTATE_AFTER_MS);
    } catch (error) {
      await this.closeSession(session, 1011, "Could not schedule pool session rotation");
      return fail("Could not schedule secure pool session rotation", 503);
    }

    // The active WebSocket and pending socket read keep this Durable Object alive.
    // Do not use waitUntil for the normal lifetime of the relay connection.
    void this.pumpUpstream(session);
    if (generation !== this.openGeneration || session.closed) {
      await this.closeSession(session, 1012, "Pool relay connection was superseded");
      return fail("Pool relay connection was superseded by a newer session", 409);
    }
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "mini-miner-v3" }
    });
  }

  async pumpUpstream(session) {
    let pending = "";
    try {
      while (!session.closed) {
        const { value, done } = await session.reader.read();
        if (done) break;
        pending += session.decoder.decode(value, { stream: true });
        const split = splitStratumFrames(pending, "");
        pending = split.remainder;
        for (const frame of split.frames) {
          if (session.closed) break;
          let response;
          try { response = JSON.parse(frame); } catch {}
          if (response && Number.isSafeInteger(response.id) && session.pendingSubmissions.has(response.id)) {
            const pending = session.pendingSubmissions.get(response.id);
            session.pendingSubmissions.delete(response.id);
            if (pending.statsRecorded) {
              const status = response.error ? "rejected" :
                response.result === true ? "accepted" :
                response.result === false ? "rejected" : "unknown";
              const persist = this.recordPoolShareOutcome(session.deviceId, status).catch(error => {
                console.error(JSON.stringify({ message: "Could not persist pool share outcome",
                  deviceId: session.deviceId, status,
                  error: error instanceof Error ? error.message : String(error) }));
              });
              const tracked = persist.finally(() => session.persistenceTasks.delete(tracked));
              session.persistenceTasks.add(tracked);
              this.state.waitUntil?.(tracked);
            }
          }
          session.server.send(frame);
        }
      }
      pending += session.decoder.decode();
      if (!session.closed && pending.trim()) session.server.send(pending);
      await this.closeSession(session, 1000, "Public Pool disconnected");
    } catch (error) {
      console.error(JSON.stringify({
        message: "V3 pool relay upstream stream failed", deviceId: session.deviceId,
        error: error instanceof Error ? error.message : String(error)
      }));
      await this.closeSession(session, 1011, "Pool upstream stream failed");
    } finally {
      try { session.reader.releaseLock(); } catch {}
      try { session.writer.releaseLock(); } catch {}
    }
  }

  async closeSession(session, code = 1000, reason = "Pool session closed") {
    if (!session) return;
    if (session.closePromise) return session.closePromise;
    session.closed = true;
    session.closePromise = (async () => {
      try { session.server.close(code, reason.slice(0, 120)); } catch {}
      try { session.upstream.close(); } catch {}
      try { await session.writeQueue; } catch {}
      if (session.persistenceTasks?.size) {
        await Promise.allSettled([...session.persistenceTasks]);
      }
      try { await this.markPendingPoolSharesUnknown(session.deviceId); }
      catch (error) {
        console.error(JSON.stringify({ message: "Could not mark pending pool shares unknown",
          deviceId: session.deviceId, count: session.pendingSubmissions?.size ?? 0,
          error: error instanceof Error ? error.message : String(error) }));
      }
      session.pendingSubmissions?.clear();
      if (this.session === session) {
        try { await this.state.storage.deleteAlarm(); } catch {}
        if (this.session === session) this.session = null;
      }
    })();
    return session.closePromise;
  }

  async alarm() {
    this.openGeneration++;
    const session = this.session;
    if (!session) return;
    // A previous alarm can race with a replacement session's newly scheduled alarm.
    if (Date.now() + 1000 < session.rotateAt) {
      await this.state.storage.setAlarm(session.rotateAt);
      return;
    }
    await this.closeSession(session, 1012, "Scheduled 14-minute pool relay rotation");
  }
}
