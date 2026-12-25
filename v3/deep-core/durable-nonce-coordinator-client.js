// Server-only client for the V3 Durable Object nonce coordinator.
// Keep the bearer token in Worker secrets; never import this module into device/browser bundles.
export class DurableNonceCoordinatorClient {
  constructor({ fetchImpl, token, url = "https://v3-coordinator.internal" } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("A Durable Object stub-compatible fetch function is required");
    if (typeof token !== "string" || token.length < 16) throw new TypeError("Coordinator token must be at least 16 characters");
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") throw new TypeError("Coordinator client URL must use HTTPS");
    this.fetchImpl = fetchImpl;
    this.token = token;
    this.url = parsed.origin;
  }

  async request(path, body = null, method = "POST") {
    const response = await this.fetchImpl(this.url + path, {
      method,
      headers: {
        authorization: "Bearer " + this.token,
        ...(method === "POST" ? { "content-type": "application/json" } : {})
      },
      ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {})
    });
    let payload;
    try { payload = await response.json(); }
    catch { throw new Error("Nonce coordinator returned invalid JSON (HTTP " + response.status + ")"); }
    if (!response.ok || !payload?.ok) throw new Error(payload?.error || "Nonce coordinator request failed (HTTP " + response.status + ")");
    return payload;
  }

  async startEpoch({ workId, startNonce = 0, endExclusive = 0x100000000 } = {}) {
    const result = await this.request("/epoch/start", { workId, startNonce, endExclusive });
    return result.epoch;
  }

  async lease({ workId, generation, batchSize, owner, clientRequestId } = {}) {
    const result = await this.request("/lease", { workId, generation, batchSize, owner, clientRequestId });
    return result.lease;
  }

  async invalidateEpoch({ workId, generation } = {}) {
    const result = await this.request("/epoch/invalidate", { workId, generation });
    return result.invalidated;
  }
}
