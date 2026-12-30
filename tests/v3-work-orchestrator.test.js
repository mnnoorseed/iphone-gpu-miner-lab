import test from "node:test";
import assert from "node:assert/strict";
import { V3WorkOrchestrator } from "../v3/deep-core/v3-work-orchestrator.js";
import { AdaptiveDeviceScheduler } from "../v3/deep-core/adaptive-device-scheduler.js";

function fakeWork(workId, remaining = 1000000) {
  const leases = [];
  return {
    workId, template: { workid: "node-work-id" }, closed: false,
    snapshot() { return { closed: this.closed, remainingNonces: remaining, leaseCount: leases.length }; },
    adoptLease(lease) { leases.push(lease); remaining -= lease.batchSize; return lease; },
    invalidate(reason) { this.closed = true; this.reason = reason; },
    async buildCandidate(lease, nonce) {
      if (this.closed) throw new Error("closed");
      return { found: true, verification: { nonce }, independent: { blockHash: "ab".repeat(32) }, candidate: { blockHex: "0102" } };
    },
    leases
  };
}
function setup(overrides = {}) {
  const events = [];
  const manager = { currentWork: null, currentTemplate: null, onWork: null, async start() { return "started"; }, stop(reason) { events.push(["stop", reason]); this.currentWork?.invalidate(reason); this.currentWork = null; } };
  const scheduler = new AdaptiveDeviceScheduler({ minLeaseNonces: 1, targetLeaseSeconds: 1 });
  scheduler.registerDevice("device-a", { maxBatchSize: 100000 });
  scheduler.recordBenchmark("device-a", { hashes: 10000, elapsedMs: 1000, thermalState: "nominal" });
  const coordinator = {
    async startEpoch({ workId }) { events.push(["startEpoch", workId]); return { workId, generation: 7, active: true }; },
    async lease(args) { events.push(["lease", args]); return { leaseId: "lease-0001", ...args, startNonce: 0, endExclusive: args.batchSize, issuedAt: 1 }; },
    async invalidateEpoch(args) { events.push(["invalidateEpoch", args]); return true; },
    ...overrides.coordinator
  };
  const orchestrator = new V3WorkOrchestrator({ templateManager: manager, scheduler, coordinatorClient: coordinator, onWork: overrides.onWork });
  return { manager, scheduler, coordinator, orchestrator, events };
}

test("activates coordinator epoch when template manager publishes work", async () => {
  const { manager, orchestrator, events } = setup();
  const work = fakeWork("a".repeat(64));
  await manager.onWork(work, { height: 1 }, null);
  assert.equal(orchestrator.currentWork, work);
  assert.equal(orchestrator.generation, 7);
  assert.deepEqual(events[0], ["startEpoch", work.workId]);
});

test("obtains durable device lease and adopts it into the local block work package", async () => {
  const { manager, orchestrator, events } = setup();
  const work = fakeWork("b".repeat(64));
  await manager.onWork(work, {}, null);
  const result = await orchestrator.leaseForDevice("device-a", "request-0000001");
  assert.equal(result.lease.owner, "device-a");
  assert.equal(result.lease.workId, work.workId);
  assert.equal(work.leases.length, 1);
  assert.equal(events[1][0], "lease");
});

test("fences all fleet leases before submitting an independently verified block candidate", async () => {
  const { manager, orchestrator, events } = setup();
  const work = fakeWork("c".repeat(64));
  await manager.onWork(work, {}, null);
  const lease = { leaseId: "lease-1", owner: "device-a", workId: work.workId, startNonce: 0, endExclusive: 10, batchSize: 10 };
  work.adoptLease(lease);
  const rpcCalls = [];
  const result = await orchestrator.submitCandidate(lease, 3, { async submitBlock(blockHex, workid) { rpcCalls.push([blockHex, workid]); return { accepted: true, reason: null }; } });
  assert.equal(result.accepted, true);
  assert.equal(events.at(-1)[0], "invalidateEpoch");
  assert.deepEqual(rpcCalls, [["0102", "node-work-id"]]);
  assert.equal(work.closed, true);
  assert.equal(orchestrator.currentWork, null);
});

test("refuses candidate submission if durable epoch invalidation fails", async () => {
  const { manager, orchestrator } = setup({ coordinator: { async invalidateEpoch() { return false; } } });
  const work = fakeWork("d".repeat(64));
  await manager.onWork(work, {}, null);
  const lease = { leaseId: "lease-2", owner: "device-a", workId: work.workId, startNonce: 0, endExclusive: 10, batchSize: 10 };
  work.adoptLease(lease);
  let submitted = false;
  await assert.rejects(orchestrator.submitCandidate(lease, 1, { async submitBlock() { submitted = true; } }), /invalidation/);
  assert.equal(submitted, false);
});

test("invalidates the coordinator epoch on orchestrator stop", async () => {
  const { manager, orchestrator, events } = setup();
  const work = fakeWork("e".repeat(64));
  manager.currentWork = work;
  await manager.onWork(work, {}, null);
  const result = await orchestrator.stop("test stop");
  assert.equal(result, true);
  assert.equal(work.closed, true);
  assert.equal(events.at(-1)[0], "invalidateEpoch");
  assert.equal(orchestrator.currentWork, null);
});

test("rejects a lease response if the template changes while allocation is pending", async () => {
  let resolveLease;
  const { manager, orchestrator } = setup({ coordinator: { lease: () => new Promise(resolve => { resolveLease = resolve; }) } });
  const oldWork = fakeWork("f".repeat(64));
  await manager.onWork(oldWork, {}, null);
  const pending = orchestrator.leaseForDevice("device-a", "request-0000002");
  const newWork = fakeWork("1".repeat(64));
  await manager.onWork(newWork, {}, oldWork);
  resolveLease({ leaseId: "late-lease", workId: oldWork.workId, owner: "device-a", startNonce: 0, endExclusive: 10000, batchSize: 10000 });
  await assert.rejects(pending, /Work changed/);
  assert.equal(oldWork.leases.length, 0);
});

test("invalidates the newly started durable epoch if a publication callback fails", async () => {
  const { manager, coordinator, events } = setup({ onWork: async () => { throw new Error("consumer failed"); } });
  const work = fakeWork("2".repeat(64));
  await assert.rejects(manager.onWork(work, {}, null), /consumer failed/);
  assert.equal(work.closed, true);
  assert.deepEqual(events.map(event => event[0]), ["startEpoch", "invalidateEpoch"]);
});

test("blocks a candidate if a new template arrives while the old epoch is being fenced", async () => {
  let resolveInvalidation;
  const { manager, orchestrator } = setup({ coordinator: {
    invalidateEpoch: () => new Promise(resolve => { resolveInvalidation = resolve; })
  } });
  const oldWork = fakeWork("3".repeat(64));
  await manager.onWork(oldWork, {}, null);
  const lease = { leaseId: "lease-old", owner: "device-a", workId: oldWork.workId, startNonce: 0, endExclusive: 10, batchSize: 10 };
  oldWork.adoptLease(lease);
  let submitted = false;
  const pending = orchestrator.submitCandidate(lease, 1, { async submitBlock() { submitted = true; return { accepted: true, reason: null }; } });
  await Promise.resolve();
  const newWork = fakeWork("4".repeat(64));
  await manager.onWork(newWork, {}, oldWork);
  resolveInvalidation(true);
  await assert.rejects(pending, /Work changed while the fleet epoch was being fenced/);
  assert.equal(submitted, false);
  assert.equal(orchestrator.currentWork, newWork);
});
