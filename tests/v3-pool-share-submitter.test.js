import test from "node:test";
import assert from "node:assert/strict";
import { PoolShareSubmitter } from "../v3/pool/pool-share-submitter.js";

const share = {
  jobGeneration: 4, jobId: "job-a", extranonce2: "00000001",
  ntime: "65a0bc00", nonce: "01000000"
};

test("records accepted and rejected pool responses distinctly", async () => {
  const responses = [true, false];
  const client = { async submit() { return responses.shift(); } };
  const submitter = new PoolShareSubmitter({ client, workerName: "device.1" });
  assert.equal((await submitter.submit(share)).status, "accepted");
  assert.equal((await submitter.submit({ ...share, nonce: "02000000" })).status, "rejected");
  assert.deepEqual(submitter.snapshot(), { total: 2, submitting: 0, accepted: 1, rejected: 1, unknown: 0 });
});

test("ambiguous timeout is marked unknown and never automatically retried", async () => {
  let calls = 0;
  const client = { async submit() { calls++; throw new Error("Pool request timed out: mining.submit"); } };
  const submitter = new PoolShareSubmitter({ client, workerName: "device.1" });
  const first = await submitter.submit(share);
  const second = await submitter.submit(share);
  assert.equal(first.status, "unknown");
  assert.equal(second.status, "unknown");
  assert.equal(second.duplicateAttempt, true);
  assert.equal(calls, 1);
  assert.equal(submitter.snapshot().unknown, 1);
});

test("invalid share fields are rejected before transport", async () => {
  let calls = 0;
  const submitter = new PoolShareSubmitter({
    client: { async submit() { calls++; return true; } }, workerName: "device.1"
  });
  await assert.rejects(submitter.submit({ ...share, nonce: "" }), /nonce is required/);
  assert.equal(calls, 0);
});
