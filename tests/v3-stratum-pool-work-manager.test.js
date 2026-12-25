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
  assert.equal(work.extranonceGeneration, pool.extranonceGeneration);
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

test("clean_jobs=false preserves earlier jobs while clean_jobs=true clears them", async () => {
  const pool = manager();
  const oldWork = await pool.buildWork(1);
  pool.acceptNotification("mining.notify", jobParams("job-2", false));
  const currentWork = await pool.buildWork(2);
  const retainedOldWork = await pool.buildWork(3, "job-1");
  assert.equal(currentWork.jobId, "job-2");
  assert.equal(retainedOldWork.jobId, "job-1");
  assert.equal(retainedOldWork.generation, oldWork.generation);
  pool.acceptNotification("mining.notify", jobParams("job-3", true));
  await assert.rejects(pool.buildWork(4, "job-1"), /No active Stratum job/);
  await assert.rejects(pool.buildWork(5, "job-2"), /No active Stratum job/);
  assert.equal((await pool.buildWork(6)).jobId, "job-3");
});

test("retained Stratum job history is bounded and evicted jobs cannot be rebuilt", async () => {
  const pool = new StratumPoolWorkManager({ workerName: "bounded.worker", maxRetainedJobs: 2 });
  pool.acceptSubscribe([[], "aabb", 4]);
  pool.acceptNotification("mining.set_difficulty", [1]);
  pool.acceptNotification("mining.notify", jobParams("job-a", true));
  pool.acceptNotification("mining.notify", jobParams("job-b", false));
  pool.acceptNotification("mining.notify", jobParams("job-c", false));
  assert.equal(pool.snapshot().retainedJobs, 2);
  await assert.rejects(pool.buildWork(0, "job-a"), /No active Stratum job/);
  assert.equal((await pool.buildWork(0, "job-b")).jobId, "job-b");
  assert.equal((await pool.buildWork(0, "job-c")).jobId, "job-c");
});

test("difficulty changes apply to newly announced jobs without mutating retained jobs", async () => {
  const pool = manager();
  const original = await pool.buildWork(0, "job-1");
  pool.acceptNotification("mining.set_difficulty", [2]);
  const retained = await pool.buildWork(1, "job-1");
  assert.equal(retained.shareDifficulty, 1);
  assert.equal(retained.shareTargetHex, original.shareTargetHex);
  pool.acceptNotification("mining.notify", jobParams("job-2", false));
  const next = await pool.buildWork(2, "job-2");
  assert.equal(next.shareDifficulty, 2);
  assert.notEqual(next.shareTargetHex, original.shareTargetHex);
  const oldAgain = await pool.buildWork(3, "job-1");
  assert.equal(oldAgain.shareTargetHex, original.shareTargetHex);
});

test("a difficulty announced after a job applies only to the next job", async () => {
  const pool = new StratumPoolWorkManager({ workerName: "late-difficulty.worker" });
  pool.acceptSubscribe([[], "aabb", 4]);
  pool.acceptNotification("mining.notify", jobParams("job-before-difficulty", true));
  pool.acceptNotification("mining.set_difficulty", [1]);
  await assert.rejects(pool.buildWork(0), /difficulty has not been set for this job/);
  pool.acceptNotification("mining.notify", jobParams("job-after-difficulty", false));
  const work = await pool.buildWork(1);
  assert.equal(work.shareDifficulty, 1);
});

test("resubscription clears prior session difficulty so it cannot leak into new jobs", async () => {
  const pool = manager();
  assert.equal(pool.snapshot().shareDifficulty, 1);
  pool.beginSession();
  assert.equal(pool.snapshot().shareDifficulty, null);
  pool.acceptSubscribe([[], "ccdd", 4]);
  pool.acceptNotification("mining.notify", jobParams("new-session-job", true));
  await assert.rejects(pool.buildWork(0), /difficulty has not been set for this job/);
  pool.acceptNotification("mining.set_difficulty", [4]);
  pool.acceptNotification("mining.notify", jobParams("new-session-job-2", true));
  const work = await pool.buildWork(0);
  assert.equal(work.shareDifficulty, 4);
});

test("difficulty notification received before subscribe response is preserved by the new session", async () => {
  const pool = new StratumPoolWorkManager({ workerName: "early-difficulty.worker" });
  pool.beginSession();
  pool.acceptNotification("mining.set_difficulty", [2]);
  pool.acceptSubscribe([[], "aabb", 4]);
  pool.acceptNotification("mining.notify", jobParams("early-difficulty-job", true));
  const work = await pool.buildWork(0);
  assert.equal(work.shareDifficulty, 2);
});
