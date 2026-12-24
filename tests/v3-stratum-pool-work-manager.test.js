import test from "node:test";
import assert from "node:assert/strict";
import { StratumPoolWorkManager } from "../v3/pool/stratum-pool-work-manager.js";

const jobParams = (jobId = "job-1", cleanJobs = true) => [
  jobId,
  "0000000000000000000000000000000000000000000000000000000000000000",
  "01000000", "02",
  [],
  "20000000", "207fffff", "65a0bc00", cleanJobs
];

function manager() {
  const value = new StratumPoolWorkManager({ workerName: "test.worker" });
  value.acceptSubscribe([[], "aabb", 4]);
  value.acceptNotification("mining.set_difficulty", [1]);
  value.acceptNotification("mining.notify", jobParams());
  return value;
}

test("builds pool work while keeping share and network targets separate", async () => {
  const pool = manager();
  const work = await pool.buildWork(7);
  assert.equal(work.mode, "pool");
  assert.equal(work.workerName, "test.worker");
  assert.equal(work.extranonce1, "aabb");
  assert.equal(work.extranonce2, "00000007");
  assert.equal(work.headerPrefix.length, 76);
  assert.equal(work.shareTargetHex.length, 64);
  assert.equal(work.networkTargetHex, "7fffff" + "00".repeat(29));
  assert.notEqual(work.shareTargetHex, work.networkTargetHex);
});

test("clean jobs and extranonce changes invalidate prior work generations", async () => {
  const pool = manager();
  const first = await pool.buildWork(0);
  const firstGeneration = first.generation;
  pool.acceptNotification("mining.notify", jobParams("job-2", true));
  const second = await pool.buildWork(0);
  assert.ok(second.generation > firstGeneration);
  pool.acceptNotification("mining.set_extranonce", ["ccdd", 4]);
  assert.equal(pool.snapshot().jobId, null);
  assert.equal(pool.snapshot().extranonce1, "ccdd");
  await assert.rejects(pool.buildWork(0), /No active Stratum job/);
});

test("rejects work before subscription, difficulty, or valid extranonce allocation", async () => {
  const pool = new StratumPoolWorkManager({ workerName: "worker" });
  assert.throws(() => pool.acceptNotification("mining.notify", jobParams()), /before mining.subscribe/);
  pool.acceptSubscribe([[], "aabb", 1]);
  pool.acceptNotification("mining.notify", jobParams());
  await assert.rejects(pool.buildWork(0), /difficulty has not been set/);
  pool.acceptNotification("mining.set_difficulty", [1]);
  await assert.rejects(pool.buildWork(256), /space exhausted/);
  assert.throws(() => pool.acceptSubscribe([[], "zz", 1]));
});

test("rejects malformed worker names and difficulty notifications", () => {
  assert.throws(() => new StratumPoolWorkManager({ workerName: " " }), /workerName/);
  const pool = manager();
  assert.throws(() => pool.acceptNotification("mining.set_difficulty", [0]), /positive finite/);
});
