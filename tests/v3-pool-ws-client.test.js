import test from "node:test";
import assert from "node:assert/strict";
import { createV3PoolWebSocketClient } from "../v3/pool/v3-pool-ws-client.js";
import { parseV3PoolWebSocketCredentials } from "../v3/pool/stratum-relay-policy.js";

const deviceId = "123e4567-e89b-12d3-a456-426614174000";
const credential = "a".repeat(64);

test("V3 browser client carries device credentials in negotiated subprotocols, not URL query strings", async () => {
  class FakeWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static last = null;
    constructor(url, protocols) {
      super();
      this.url = url;
      this.protocols = protocols;
      this.readyState = FakeWebSocket.CONNECTING;
      FakeWebSocket.last = this;
    }
    close() { this.readyState = FakeWebSocket.CLOSED; this.dispatchEvent(new Event("close")); }
    send() {}
  }
  const client = createV3PoolWebSocketClient({
    url: "wss://v3.example.test/api/v3/device/pool/socket",
    deviceId, credential, WebSocketImpl: FakeWebSocket
  });
  const connecting = client.connect();
  assert.deepEqual(FakeWebSocket.last.protocols, [
    "mini-miner-v3", "mini-miner-v3-auth." + deviceId + "." + credential
  ]);
  assert.equal(new URL(FakeWebSocket.last.url).search, "");
  FakeWebSocket.last.readyState = FakeWebSocket.OPEN;
  FakeWebSocket.last.dispatchEvent(new Event("open"));
  await connecting;
  client.close();
});

test("V3 WebSocket relay parses exactly one valid device credential subprotocol", () => {
  const parsed = parseV3PoolWebSocketCredentials(
    "mini-miner-v3, mini-miner-v3-auth." + deviceId + "." + credential
  );
  assert.deepEqual(parsed, { deviceId, token: credential, acceptedProtocol: "mini-miner-v3" });
  assert.throws(() => parseV3PoolWebSocketCredentials("mini-miner-v3"), /Exactly one/);
  assert.throws(() => parseV3PoolWebSocketCredentials(
    "mini-miner-v3, mini-miner-v3-auth." + deviceId + ".bad"
  ), /format/);
  assert.throws(() => parseV3PoolWebSocketCredentials(
    "mini-miner-v3, mini-miner-v3-auth." + deviceId + "." + credential +
    ", mini-miner-v3-auth." + deviceId + "." + credential
  ), /Exactly one/);
});
