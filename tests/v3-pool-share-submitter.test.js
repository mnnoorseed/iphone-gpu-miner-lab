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
  assert.deepEqual(submitter.snapshot(), {
    total: 2, maxRecords: 10000, submitting: 0, accepted: 1, rejected: 1, unknown: 0
  });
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

test("concurrent duplicate attempts share one in-flight submission", async () => {
  let calls = 0;
  let resolveSubmit;
  const client = { submit() { calls++; return new Promise(resolve => { resolveSubmit = resolve; }); } };
  const submitter = new PoolShareSubmitter({ client, workerName: "device.1" });
  const first = submitter.submit(share);
  const duplicate = await submitter.submit(share);
  assert.equal(duplicate.status, "submitting");
  assert.equal(duplicate.duplicateAttempt, true);
  assert.equal(calls, 1);
  resolveSubmit(true);
  assert.equal((await first).status, "accepted");
});

test("invalid share fields are rejected before transport", async () => {
  let calls = 0;
  const submitter = new PoolShareSubmitter({
    client: { async submit() { calls++; return true; } }, workerName: "device.1"
  });
  await assert.rejects(submitter.submit({ ...share, nonce: "" }), /nonce/);
  await assert.rejects(submitter.submit({ ...share, jobGeneration: -1 }), /jobGeneration/);
  await assert.rejects(submitter.submit({ ...share, jobGeneration: 1.5 }), /jobGeneration/);
  await assert.rejects(submitter.submit({ ...share, ntime: "1234" }), /nTime/);
  await assert.rejects(submitter.submit({ ...share, versionBits: "xyz" }), /version bits/);
  assert.equal(calls, 0);
});

test("full ledger fails closed without evicting ambiguous submission history", async () => {
  let calls = 0;
  const submitter = new PoolShareSubmitter({
    client: { async submit() { calls++; throw new Error("connection lost"); } },
    workerName: "device.1", maxRecords: 1
  });
  assert.equal((await submitter.submit(share)).status, "unknown");
  await assert.rejects(
    submitter.submit({ ...share, nonce: "02000000" }),
    /ledger is full/
  );
  assert.equal(calls, 1);
  assert.equal(submitter.snapshot().total, 1);
  assert.equal(submitter.snapshot().unknown, 1);
  assert.equal((await submitter.submit(share)).duplicateAttempt, true);
});

test("rejects unsafe ledger capacity configuration", () => {
  const client = { async submit() { return true; } };
  assert.throws(() => new PoolShareSubmitter({ client, workerName: "device.1", maxRecords: 0 }), /maxRecords/);
  assert.throws(() => new PoolShareSubmitter({ client, workerName: "device.1", maxRecords: 1.5 }), /maxRecords/);
});

test("version-rolling bits are part of the duplicate-share identity", async () => {
  const sent = [];
  const submitter = new PoolShareSubmitter({
    client: { async submit(...args) { sent.push(args); return true; } },
    workerName: "device.1"
  });
  assert.equal((await submitter.submit({ ...share, versionBits: "00000001" })).status, "accepted");
  assert.equal((await submitter.submit({ ...share, versionBits: "00000002" })).status, "accepted");
  assert.equal(sent.length, 2);
});

test("explicit Stratum JSON-RPC share rejection is not classified as an unknown timeout", async () => {
  let calls = 0;
  const rejection = new Error('[23,"Low difficulty share",null]');
  rejection.poolRejected = true;
  const submitter = new PoolShareSubmitter({
    client: { async submit() { calls++; throw rejection; } }, workerName: "device.1"
  });
  const result = await submitter.submit(share);
  assert.equal(result.status, "rejected");
  assert.equal(result.accepted, false);
  assert.match(result.error, /Low difficulty share/);
  assert.equal(calls, 1);
  assert.equal((await submitter.submit(share)).duplicateAttempt, true);
  assert.equal(calls, 1);
});

test("non-boolean pool acknowledgement is unknown, not a confirmed rejection", async () => {
  const submitter = new PoolShareSubmitter({
    client: { async submit() { return null; } }, workerName: "device.1"
  });
  const result = await submitter.submit(share);
  assert.equal(result.status, "unknown");
  assert.equal(result.accepted, null);
  assert.match(result.error, /non-boolean/);
  assert.deepEqual(submitter.snapshot(), {
    total: 1, maxRecords: 10000, submitting: 0, accepted: 0, rejected: 0, unknown: 1
  });
});
