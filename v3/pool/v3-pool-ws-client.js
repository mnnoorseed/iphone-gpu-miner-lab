import { StratumWebSocketClient } from "../../stratum-ws-client.js";

export function createV3PoolWebSocketClient({
  url, deviceId, credential, onNotification, onState, requestTimeoutMs = 15000,
  WebSocketImpl = globalThis.WebSocket
} = {}) {
  if (typeof deviceId !== "string" || !/^[0-9a-f-]{36}$/i.test(deviceId)) {
    throw new TypeError("A valid V3 device ID is required");
  }
  if (typeof credential !== "string" || !/^[0-9a-f]{64}$/i.test(credential)) {
    throw new TypeError("A 256-bit V3 device credential is required");
  }
  if (typeof WebSocketImpl !== "function") throw new TypeError("WebSocket is unavailable");
  const protocols = [
    "mini-miner-v3",
    "mini-miner-v3-auth." + deviceId + "." + credential.toLowerCase()
  ];
  class AuthenticatedWebSocket extends WebSocketImpl {
    constructor(target) { super(target, protocols); }
  }
  return new StratumWebSocketClient({
    url, onNotification, onState, requestTimeoutMs, WebSocketImpl: AuthenticatedWebSocket
  });
}
