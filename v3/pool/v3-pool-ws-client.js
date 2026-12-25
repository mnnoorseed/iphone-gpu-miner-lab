import { StratumWebSocketClient } from "../../stratum-ws-client.js";

export class PoolShareRejectedError extends Error {
  constructor(message) {
    super(message);
    this.name = "PoolShareRejectedError";
    this.poolRejected = true;
  }
}

function explicitStratumRejection(error) {
  if (!(error instanceof Error)) return null;
  try {
    const raw = error.message.startsWith("Stratum error: ")
      ? error.message.slice("Stratum error: ".length) : error.message;
    const payload = JSON.parse(raw);
    if (Array.isArray(payload) && typeof payload[0] === "number") {
      return new PoolShareRejectedError(payload[1] ? String(payload[1]) : "Pool rejected share");
    }
    if (payload && typeof payload === "object" && typeof payload.code === "number") {
      return new PoolShareRejectedError(payload.message ? String(payload.message) : "Pool rejected share");
    }
  } catch {}
  return null;
}

export function createV3PoolWebSocketClient({
  url, deviceId, credential, onNotification, onState, requestTimeoutMs = 15000, connectionTimeoutMs = 40000,
  submitTimeoutMs = 60000, WebSocketImpl = globalThis.WebSocket
} = {}) {
  if (typeof deviceId !== "string" || !/^[0-9a-f-]{36}$/i.test(deviceId)) {
    throw new TypeError("A valid V3 device ID is required");
  }
  if (typeof credential !== "string" || !/^[0-9a-f]{64}$/i.test(credential)) {
    throw new TypeError("A 256-bit V3 device credential is required");
  }
  if (!Number.isSafeInteger(submitTimeoutMs) || submitTimeoutMs < requestTimeoutMs || submitTimeoutMs > 120000) {
    throw new RangeError("submitTimeoutMs must be between requestTimeoutMs and 120000");
  }
  if (typeof WebSocketImpl !== "function") throw new TypeError("WebSocket is unavailable");
  const protocols = [
    "mini-miner-v3",
    "mini-miner-v3-auth." + deviceId + "." + credential.toLowerCase()
  ];
  class AuthenticatedWebSocket extends WebSocketImpl {
    constructor(target) { super(target, protocols); }
  }
  const client = new StratumWebSocketClient({
    url, onNotification, onState, requestTimeoutMs, connectionTimeoutMs, WebSocketImpl: AuthenticatedWebSocket
  });
  // Give mining.submit a longer response window without slowing subscribe/authorize.
  const submit = client.submit.bind(client);
  client.submit = (...args) => {
    const previousTimeout = client.requestTimeoutMs;
    client.requestTimeoutMs = submitTimeoutMs;
    let pending;
    try { pending = Promise.resolve(submit(...args)); }
    catch (error) { pending = Promise.reject(error); }
    finally { client.requestTimeoutMs = previousTimeout; }
    return pending.catch(error => {
      const rejection = explicitStratumRejection(error);
      if (rejection) throw rejection;
      throw error;
    });
  };
  return client;
}
