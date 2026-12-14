import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeHex, parseStratumMessage, parseDifficulty, parseExtranonce,
  parseNotify, createSubmitRequest, serializeRequest, NonceAllocator,
  targetHexFromDifficulty
} from "../stratum-core.js";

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
});
