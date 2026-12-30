import test from "node:test";
import assert from "node:assert/strict";
import { probeStratumEndpoint } from "../v3/worker/pool-network-diagnostic.js";

function fakeSocket(response = '{"id":1,"result":[[], "abcd", 4],"error":null}\\n') {
  let controller;
  let written = "";
  const readable = new ReadableStream({ start(value) { controller = value; } });
  const writable = new WritableStream({
    write(chunk) {
      written += new TextDecoder().decode(chunk);
      controller.enqueue(new TextEncoder().encode(response));
    }
  });
  return {
    socket: { opened: Promise.resolve(), readable, writable, close() {} },
    written: () => written
  };
}

test("Stratum probe sends mining.subscribe and captures first response", async () => {
  const fake = fakeSocket();
  const result = await probeStratumEndpoint({
    hostname: "public-pool.io", port: 14333, tls: true,
    connectSocket: (address, options) => {
      assert.deepEqual(address, { hostname: "public-pool.io", port: 14333 });
      assert.deepEqual(options, { secureTransport: "on", allowHalfOpen: true });
      return fake.socket;
    }
  });
  assert.equal(result.connected, true);
  assert.equal(result.subscribeSent, true);
  assert.equal(result.responseReceived, true);
  assert.match(fake.written(), /"method":"mining.subscribe"/);
  assert.match(result.responsePreview, /"result"/);
});

test("Stratum probe reports a response timeout separately from socket-open success", async () => {
  const readable = new ReadableStream({ start() {} });
  const writable = new WritableStream();
  const result = await probeStratumEndpoint({
    hostname: "public-pool.io", port: 13333, tls: false, responseTimeoutMs: 20,
    connectSocket: () => ({ opened: Promise.resolve(), readable, writable, close() {} })
  });
  assert.equal(result.connected, true);
  assert.equal(result.subscribeSent, true);
  assert.equal(result.responseReceived, false);
  assert.match(result.error, /No Stratum response/);
});
