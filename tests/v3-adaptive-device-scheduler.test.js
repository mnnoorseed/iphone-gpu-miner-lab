import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveDeviceScheduler } from "../v3/deep-core/adaptive-device-scheduler.js";

test("profiles devices independently and never applies one device's batch ceiling to another", () => {
  const scheduler = new AdaptiveDeviceScheduler();
  scheduler.registerDevice("iphone", { backend: "webgl2", maxBatchSize: 65536, maxTextureSize: 16384 });
  scheduler.registerDevice("desktop-gpu", { backend: "webgl2", maxBatchSize: 1048576, maxTextureSize: 32768 });
  assert.equal(scheduler.planDispatch("iphone").batchSize, 65536);
  assert.equal(scheduler.planDispatch("desktop-gpu").batchSize, 1048576);
});

test("uses measured sustainable throughput to tune dispatch and lease independently", () => {
  const scheduler = new AdaptiveDeviceScheduler({ targetDispatchMs: 200, targetLeaseSeconds: 30 });
  scheduler.registerDevice("fast", { maxBatchSize: 2000000 });
  scheduler.recordBenchmark("fast", { hashes: 1000000, elapsedMs: 1000, thermalState: "nominal" });
  const dispatch = scheduler.planDispatch("fast");
  const lease = scheduler.planLease("fast");
  assert.equal(dispatch.batchSize, 200000);
  assert.equal(lease.batchSize, 30000000);
  assert.ok(lease.batchSize > dispatch.batchSize);
});

test("thermal state reduces sustainable allocation without erasing raw benchmark", () => {
  const scheduler = new AdaptiveDeviceScheduler({ targetDispatchMs: 1000, targetLeaseSeconds: 10 });
  scheduler.registerDevice("phone", { maxBatchSize: 1000000 });
  const nominal = scheduler.recordBenchmark("phone", { hashes: 1000000, elapsedMs: 1000, thermalState: "nominal" });
  const critical = scheduler.recordBenchmark("phone", { hashes: 1000000, elapsedMs: 1000, thermalState: "critical" });
  assert.equal(nominal.emaHps, 1000000);
  assert.equal(critical.measuredHps, 1000000);
  assert.equal(critical.emaHps, 812500);
  assert.equal(critical.thermalState, "critical");
});

test("caps dispatch and lease plans to remaining nonce space and disables offline devices", () => {
  const scheduler = new AdaptiveDeviceScheduler();
  scheduler.registerDevice("device-a", { maxBatchSize: 900000 });
  scheduler.recordBenchmark("device-a", { hashes: 500000, elapsedMs: 1000 });
  assert.equal(scheduler.planDispatch("device-a", 1234).batchSize, 1234);
  assert.equal(scheduler.planLease("device-a", 1234).batchSize, 1234);
  scheduler.setEnabled("device-a", false);
  assert.equal(scheduler.planLease("device-a").batchSize, 0);
  assert.equal(scheduler.planFleet().length, 0);
});

test("fleet plan weights work by measured throughput and keeps devices separate", () => {
  const scheduler = new AdaptiveDeviceScheduler({ minLeaseNonces: 1, targetLeaseSeconds: 10 });
  scheduler.registerDevice("slow", { maxBatchSize: 100000 });
  scheduler.registerDevice("fast", { maxBatchSize: 1000000 });
  scheduler.recordBenchmark("slow", { hashes: 100000, elapsedMs: 1000 });
  scheduler.recordBenchmark("fast", { hashes: 900000, elapsedMs: 1000 });
  const plans = scheduler.planFleet(10000000);
  assert.equal(plans.length, 2);
  assert.equal(plans[0].batchSize, 1000000);
  assert.equal(plans[1].batchSize, 9000000);
});

test("returns no work when the current nonce range is exhausted", () => {
  const scheduler = new AdaptiveDeviceScheduler();
  scheduler.registerDevice("device-a", { maxBatchSize: 65536 });
  assert.equal(scheduler.planDispatch("device-a", 0).batchSize, 0);
  assert.equal(scheduler.planLease("device-a", 0).batchSize, 0);
  assert.deepEqual(scheduler.planFleet(0), []);
});

test("fleet allocation never exceeds the remaining nonce budget, including more devices than nonces", () => {
  const scheduler = new AdaptiveDeviceScheduler({ minLeaseNonces: 1 });
  for (const id of ["a", "b", "c", "d"]) {
    scheduler.registerDevice(id, { maxBatchSize: 100000 });
    scheduler.recordBenchmark(id, { hashes: 100000, elapsedMs: 1000 });
  }
  const tiny = scheduler.planFleet(2);
  assert.equal(tiny.reduce((sum, plan) => sum + plan.allocatedNonces, 0), 2);
  assert.equal(tiny.filter(plan => plan.allocatedNonces > 0).length, 2);
  const larger = scheduler.planFleet(1000000);
  assert.equal(larger.reduce((sum, plan) => sum + plan.allocatedNonces, 0), 1000000);
});
