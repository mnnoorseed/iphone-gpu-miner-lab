import { StratumWebSocketClient } from "../../stratum-ws-client.js";

export function createV3PoolWebSocketClient({
  url, deviceId, credential, onNotification, onState, requestTimeoutMs = 15000,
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
    url, onNotification, onState, requestTimeoutMs, WebSocketImpl: AuthenticatedWebSocket
  });
  // Give mining.submit a longer response window without slowing subscribe/authorize.
  const submit = client.submit.bind(client);
  client.submit = (...args) => {
    const previousTimeout = client.requestTimeoutMs;
    client.requestTimeoutMs = submitTimeoutMs;
    try { return submit(...args); }
    finally { client.requestTimeoutMs = previousTimeout; }
  };
  return client;
}
