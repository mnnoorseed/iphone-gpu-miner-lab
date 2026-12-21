import test from "node:test";
import assert from "node:assert/strict";
import { StratumWebSocketClient } from "../stratum-ws-client.js";
import { buildPoolWorkerUsername } from "../public-pool-identity.js";
import {
  decodeHex, parseStratumMessage, parseDifficulty, parseExtranonce,
  parseNotify, createSubmitRequest, serializeRequest, NonceAllocator,
  targetHexFromDifficulty, stratumPrevhashToHeader, stratumU32ToLittleEndian,
  buildBitcoinHeaderPrefix, appendNonceLE, reverseBytes, sha256dBytes,
  compactBitsToTargetHex, hashMeetsTarget
} from "../stratum-core.js";

test("Public Pool worker identity keeps payout address and device name distinct", () => {
  assert.equal(buildPoolWorkerUsername("bc1qexampleaddress", "iphone11pro"), "bc1qexampleaddress.iphone11pro");
  assert.equal(buildPoolWorkerUsername("  bc1qexampleaddress  ", "iphone-11_pro"), "bc1qexampleaddress.iphone-11_pro");
  assert.throws(() => buildPoolWorkerUsername("", "iphone11pro"), /payout address is required/);
  assert.throws(() => buildPoolWorkerUsername("bc1qexampleaddress", "bad.worker"), /Worker name/);
  assert.throws(() => buildPoolWorkerUsername("bc1qexampleaddress", "two words"), /Worker name/);
});

test("hex decoder accepts valid input and enforces byte count", () => {
  assert.deepEqual([...decodeHex("00aF", "sample", 2)], [0, 175]);
  assert.throws(() => decodeHex("0xz"), /hexadecimal/);
  assert.throws(() => decodeHex("aabb", "sample", 1), /exactly 1 bytes/);
});

test("Stratum parser distinguishes notifications and responses", () => {
  assert.deepEqual(parseStratumMessage('{"method":"mining.set_difficulty","params":[2]}'),
    { kind: "notification", method: "mining.set_difficulty", params: [2] });
  assert.deepEqual(parseStratumMessage('{"id":3,"result":true,"error":null}'),
    { kind: "response", id: 3, result: true, error: null });
  assert.throws(() => parseStratumMessage("{"), /Invalid JSON/);
});

test("difficulty and extranonce validation", () => {
  assert.equal(parseDifficulty([4]), 4);
  assert.throws(() => parseDifficulty([0]), /positive finite/);
  assert.deepEqual(parseExtranonce(["aabb", 4]), { extranonce1: "aabb", extranonce2Size: 4 });
  assert.throws(() => parseExtranonce(["zz", 4]), /hexadecimal/);
});

test("mining.notify validates all required job fields", () => {
  const job = parseNotify(["job-1", "00".repeat(32), "aa", "bb", ["11".repeat(32)],
    "20000000", "1d00ffff", "65abcdef", true]);
  assert.equal(job.jobId, "job-1");
  assert.equal(job.merkleBranches.length, 1);
  assert.equal(job.cleanJobs, true);
  assert.throws(() => parseNotify(["job", "bad"]), /nine parameters/);
});

test("share submission is formatted as Stratum V1", () => {
  const req = createSubmitRequest(9, "worker", "job", "01020304", "65abcdef", "00000001");
  assert.deepEqual(req, { id: 9, method: "mining.submit",
    params: ["worker", "job", "01020304", "65abcdef", "00000001"] });
  assert.equal(serializeRequest(req).endsWith("\n"), true);
});

test("nonce allocator creates disjoint batches and exhausts", () => {
  const a = new NonceAllocator(10, 15);
  assert.deepEqual(a.allocate(3), { start: 10, count: 3, endExclusive: 13 });
  assert.deepEqual(a.allocate(4), { start: 13, count: 2, endExclusive: 15 });
  assert.equal(a.allocate(1), null);
  assert.throws(() => new NonceAllocator(4, 4), /non-empty/);
});

test("difficulty one maps to the canonical Bitcoin difficulty-one target", () => {
  assert.equal(targetHexFromDifficulty(1),
    "00000000ffff0000000000000000000000000000000000000000000000000000");
  assert.ok(BigInt("0x" + targetHexFromDifficulty(2)) < BigInt("0x" + targetHexFromDifficulty(1)));
  assert.throws(() => targetHexFromDifficulty(0), /positive finite/);
  assert.equal(targetHexFromDifficulty(0.5), (BigInt("0x" + "00000000ffff0000000000000000000000000000000000000000000000000000") * 2n).toString(16).padStart(64, "0"));
  assert.equal(targetHexFromDifficulty(0.001), (BigInt("0x00000000ffff0000000000000000000000000000000000000000000000000000") * 1000n).toString(16).padStart(64, "0"), "BCMonster-style 0.001 share difficulty must be represented exactly");
  assert.equal(targetHexFromDifficulty(1e-12), "f".repeat(64), "very low difficulty must clamp to uint256 max without underflow");
  assert.equal(targetHexFromDifficulty(1e300), "0".repeat(63) + "1", "very high difficulty must clamp to the minimum positive target");
});

test("Stratum Bitcoin header field byte-order helpers", () => {
  assert.deepEqual([...stratumU32ToLittleEndian("20000000")], [0, 0, 0, 32]);
  const input = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join("");
  const expected = [];
  for (let i = 0; i < 32; i += 4) expected.push(i + 3, i + 2, i + 1, i);
  assert.deepEqual([...stratumPrevhashToHeader(input)], expected);
});

test("Bitcoin Stratum job assembler creates an 80-byte header", async () => {
  const job = {
    coinbase1: "aa", coinbase2: "bb",
    prevhash: Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, "0")).join(""),
    merkleBranches: [], version: "20000000", ntime: "65abcdef", nbits: "1d00ffff"
  };
  const prefix = await buildBitcoinHeaderPrefix(job, "cc", "dd");
  assert.equal(prefix.length, 76);
  assert.deepEqual([...prefix.slice(0, 4)], [0, 0, 0, 32]);
  assert.deepEqual([...prefix.slice(4, 8)], [3, 2, 1, 0]);
  assert.deepEqual([...prefix.slice(68, 72)], [0xef, 0xcd, 0xab, 0x65]);
  assert.deepEqual([...prefix.slice(72, 76)], [0xff, 0xff, 0, 0x1d]);
  const expectedMerkle = await sha256dBytes(Uint8Array.from([0xaa, 0xcc, 0xdd, 0xbb]));
  assert.deepEqual([...prefix.slice(36, 68)], [...expectedMerkle]);
  const header = appendNonceLE(prefix, 0x12345678);
  assert.equal(header.length, 80);
  assert.equal(new DataView(header.buffer).getUint32(76, true), 0x12345678);
});

test("compact nBits decodes the Bitcoin difficulty-one block target", () => {
  assert.equal(compactBitsToTargetHex("1d00ffff"),
    "00000000ffff0000000000000000000000000000000000000000000000000000");
  assert.throws(() => compactBitsToTargetHex("1d80ffff"), /negative/);
});

test("CPU target check uses Bitcoin's little-endian uint256 hash interpretation", () => {
  const digest = new Uint8Array(32); digest[0] = 1;
  assert.equal(hashMeetsTarget(digest, "00".repeat(31) + "01"), true);
  assert.equal(hashMeetsTarget(digest, "00".repeat(32)), false);
});

test("Bitcoin genesis block vector validates coinbase, Merkle root, header endianness, and SHA-256d", async () => {
  const coinbase =
    "01000000" + "01" + "00".repeat(32) + "ffffffff" +
    "4d" +
    "04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73" +
    "ffffffff" + "01" + "00f2052a01000000" +
    "43" +
    "4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac" +
    "00000000";
  const job = {
    coinbase1: coinbase, coinbase2: "", prevhash: "00".repeat(32),
    merkleBranches: [], version: "00000001", ntime: "495fab29", nbits: "1d00ffff"
  };
  const prefix = await buildBitcoinHeaderPrefix(job, "", "");
  assert.equal([...prefix].map(x => x.toString(16).padStart(2, "0")).join(""),
    "01000000" + "00".repeat(32) +
    "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a" +
    "29ab5f49ffff001d");
  const header = appendNonceLE(prefix, 0x7c2bac1d);
  assert.equal([...header.slice(76)].map(x => x.toString(16).padStart(2, "0")).join(""), "1dac2b7c");
  const blockHash = await sha256dBytes(header);
  assert.equal([...blockHash].map(x => x.toString(16).padStart(2, "0")).join(""),
    "6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000");
});

test("WSS Stratum client handles subscribe, authorize, and batched notifications", async () => {
  class MockWebSocket {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) { this.url = url; this.readyState = 0; this.listeners = new Map(); queueMicrotask(() => { this.readyState = 1; this.emit("open", {}); }); }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    emit(type, event) { for (const fn of this.listeners.get(type) || []) fn(event); }
    send(raw) {
      const request = JSON.parse(raw);
      const result = request.method === "mining.subscribe" ? [[], "aabb", 4] :
        request.method === "mining.authorize" ? true :
        request.method === "mining.suggest_difficulty" ? true :
        request.method === "mining.submit" ? true : null;
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({ id: request.id, result, error: null }) }));
    }
    close() { this.readyState = 3; this.emit("close", {}); }
  }
  const notifications = [];
  const client = new StratumWebSocketClient({
    url: "wss://pool.example/stratum",
    WebSocketImpl: MockWebSocket,
    onNotification: event => notifications.push(event)
  });
  await client.connect();
  const subscription = await client.subscribe();
  assert.equal(subscription[1], "aabb");
  assert.equal(await client.authorize("wallet.worker", "x"), true);
  assert.equal(await client.suggestDifficulty(1), true);
  const batched = [
    { method: "mining.set_difficulty", params: [1] },
    { method: "mining.notify", params: ["j", "00".repeat(32), "aa", "bb", [], "20000000", "1d00ffff", "65abcdef", true] }
  ].map(x => JSON.stringify(x)).join("\n");
  client.socket.emit("message", { data: batched });
  assert.equal(notifications.length, 2);
  assert.equal(notifications[0].method, "mining.set_difficulty");
  assert.equal(notifications[1].method, "mining.notify");
  client.close();
});

test("WSS client rejects plaintext WebSocket pool URLs", () => {
  assert.throws(() => new StratumWebSocketClient({ url: "ws://pool.example/stratum" }), /secure WebSocket/);
});

test("Merkle branch chaining uses raw SHA-256d digest bytes", async () => {
  const coinbase = Uint8Array.from([0xaa, 0xcc, 0xdd, 0xbb]);
  const branch = new Uint8Array(32).fill(0x11);
  const first = await sha256dBytes(coinbase);
  const expected = await sha256dBytes(new Uint8Array([...first, ...branch]));
  const job = {
    coinbase1: "aa", coinbase2: "bb", prevhash: "00".repeat(32),
    merkleBranches: ["11".repeat(32)], version: "20000000", ntime: "65abcdef", nbits: "1d00ffff"
  };
  const prefix = await buildBitcoinHeaderPrefix(job, "cc", "dd");
  assert.deepEqual([...prefix.slice(36, 68)], [...expected]);
});
