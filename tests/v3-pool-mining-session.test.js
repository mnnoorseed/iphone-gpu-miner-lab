import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveGpuBatchController, PoolMiningSession } from "../v3/pool/pool-mining-session.js";
import { StratumPoolWorkManager } from "../v3/pool/stratum-pool-work-manager.js";

function makeFixture({ holdVerify = false, allocationLimit = Number.MAX_SAFE_INTEGER } = {}) {
  const events = [];
  const calls = [];
  let releaseVerify, markVerifyStarted;
  const verifyGate = new Promise(resolve => { releaseVerify = resolve; });
  const verifyStarted = new Promise(resolve => { markVerifyStarted = resolve; });
  const digest = new Uint8Array(32);
  const client = {
    async connect() { calls.push("connect"); },
    async subscribe() { calls.push("subscribe"); return [[], "aabb", 4]; },
    async authorize(worker, password) { calls.push(["authorize", worker, password]); return true; },
    async submit(...args) { calls.push(["submit", ...args]); return true; },
    close() { calls.push("close"); }
  };
  const job = { jobId: "job-1", generation: 1, extranonceGeneration: 1, shareTargetHex: "f".repeat(64) };
  const workManager = {
    job, jobs: new Map([["job-1", job]]),
    acceptSubscribe(value) { calls.push(["accepted-subscribe", value]); },
    acceptNotification(method, params) {
      calls.push(["notification", method]);
      if (method === "mining.notify") {
        const next = { jobId: params[0], generation: job.generation + 1, extranonceGeneration: 1,
          shareTargetHex: "f".repeat(64) };
        this.job = next; this.jobs.set(next.jobId, next);
        if (params[1] === true) for (const key of [...this.jobs.keys()]) if (key !== next.jobId) this.jobs.delete(key);
        return { type: "job", jobId: next.jobId };
      }
      return { type: "difficulty" };
    },
    async buildWork(counter, jobId) {
      const current = this.jobs.get(jobId);
      if (!current) throw new Error("No active Stratum job");
      return {
        mode: "pool", jobId, generation: current.generation, extranonceGeneration: current.extranonceGeneration,
        extranonce2: counter.toString(16).padStart(8, "0"), ntime: "65a0bc00",
        headerPrefix: (() => {
          const prefix = new Uint8Array(76);
          prefix[0] = counter & 255;
          prefix[1] = (counter >>> 8) & 255;
          return prefix;
        })(), shareTargetHex: current.shareTargetHex,
        networkTargetHex: "0".repeat(64), shareDifficulty: 1
      };
    }
  };
  let engineInstances = 0, emittedOnce = false;
  const engineFactory = ({ batchSize }) => {
    engineInstances++;
    let start = 0;
    return {
      count: Math.min(batchSize, allocationLimit),
      setHeaderPrefix() {},
      setTarget() {},
      dispatch(nonce) { start = nonce; },
      readbackHits() {},
      getHits() {
        if (emittedOnce) return [];
        emittedOnce = true;
        return [{ index: 0, nonce: start, digest }];
      },
      async verifyNonce() {
        if (holdVerify) {
          markVerifyStarted();
          await verifyGate;
        }
        return digest;
      },
      dispose() {}
    };
  };
  const session = new PoolMiningSession({
    client, workManager, workerName: "test.worker", engineFactory, batchSize: 4,
    onEvent: event => events.push(event)
  });
  return { session, events, calls, workManager, releaseVerify, verifyStarted, get engineInstances() { return engineInstances; } };
}

test("connects, subscribes, authorizes, scans, CPU-verifies and submits a share once", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  assert.equal(fixture.session.connected, true);
  const mining = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "share-result"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await mining;
  assert.deepEqual(fixture.calls.slice(0, 4), [
    "connect", "subscribe", ["accepted-subscribe", [[], "aabb", 4]], ["authorize", "test.worker", "x"]
  ]);
  assert.equal(fixture.calls.filter(call => Array.isArray(call) && call[0] === "submit").length, 1);
  assert.equal(fixture.events.find(event => event.type === "share-result").status, "accepted");
  assert.equal(fixture.session.snapshot().acceptedShares, 1);
});

test("clean-job notification prevents an in-flight stale candidate from being submitted", async () => {
  const fixture = makeFixture({ holdVerify: true });
  await fixture.session.connect();
  const mining = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "work-ready"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await fixture.verifyStarted;
  fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: ["job-2", true] });
  assert.equal(fixture.workManager.jobs.has("job-1"), false);
  fixture.releaseVerify();
  await new Promise(resolve => setTimeout(resolve, 20));
  fixture.session.stop();
  await mining;
  assert.equal(fixture.calls.filter(call => Array.isArray(call) && call[0] === "submit").length, 0);
  assert.ok(fixture.events.some(event => event.type === "stale-share-skipped"));
});

test("does not start before successful pool authorization", async () => {
  const fixture = makeFixture();
  fixture.session.connected = false;
  await assert.rejects(fixture.session.start(), /Connect and authorize/);
});

test("same job ID with a new generation cannot authorize an old in-flight candidate", async () => {
  const fixture = makeFixture({ holdVerify: true });
  await fixture.session.connect();
  const mining = fixture.session.start();
  await fixture.verifyStarted;
  fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: ["job-1", false] });
  assert.equal(fixture.workManager.jobs.get("job-1").generation, 2);
  fixture.releaseVerify();
  await new Promise(resolve => setTimeout(resolve, 20));
  fixture.session.stop();
  await mining;
  assert.equal(fixture.calls.filter(call => Array.isArray(call) && call[0] === "submit").length, 0);
  assert.ok(fixture.events.some(event => event.type === "stale-share-skipped"));
});

test("new job generations never reuse an identical 76-byte header prefix", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  const mining = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "work-ready"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: ["job-2", false] });
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "work-ready" && event.jobId === "job-2"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await mining;
  const workEvents = fixture.events.filter(event => event.type === "work-ready");
  assert.deepEqual(workEvents.map(event => event.extranonce2), ["00000000", "00000001"]);
  assert.equal(fixture.session.snapshot().usedHeaderPrefixes, 2);
});

test("relay loss stops mining and allows a clean resubscribe on the same session object", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  fixture.session.running = true;
  fixture.session.handleTransportState("disconnected");
  assert.equal(fixture.session.connected, false);
  assert.equal(fixture.session.running, false);
  await fixture.session.connect();
  assert.equal(fixture.session.connected, true);
  assert.equal(fixture.calls.filter(call => call === "subscribe").length, 2);
  assert.equal(fixture.session.snapshot().usedHeaderPrefixes, 0);
});

test("stop and restart advances extranonce instead of reusing the previous header prefix", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  const firstRun = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "work-ready"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await firstRun;
  const secondRun = fixture.session.start();
  for (let i = 0; i < 50 && fixture.events.filter(event => event.type === "work-ready").length < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await secondRun;
  assert.deepEqual(fixture.events.filter(event => event.type === "work-ready").map(event => event.extranonce2),
    ["00000000", "00000001"]);
});

test("pool hashrate window resets on stop and restart while lifetime hashes remain cumulative", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();

  const firstRun = fixture.session.start();
  for (let i = 0; i < 100 && fixture.events.filter(event => event.type === "progress").length < 1; i++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  fixture.session.stop();
  await firstRun;
  const progressAfterFirstRun = fixture.events.filter(event => event.type === "progress").length;
  const lifetimeHashesAfterFirstRun = fixture.session.snapshot().totalHashes;

  const secondRun = fixture.session.start();
  for (let i = 0; i < 100 && fixture.events.filter(event => event.type === "progress").length <= progressAfterFirstRun; i++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  fixture.session.stop();
  await secondRun;

  const progress = fixture.events.filter(event => event.type === "progress");
  assert.ok(progressAfterFirstRun >= 1);
  assert.ok(progress.length > progressAfterFirstRun);
  const secondRunFirstProgress = progress[progressAfterFirstRun];
  assert.equal(secondRunFirstProgress.hashes, 4);
  assert.equal(secondRunFirstProgress.totalHashes, lifetimeHashesAfterFirstRun + 4);
  assert.ok(Number.isFinite(secondRunFirstProgress.hashrate) && secondRunFirstProgress.hashrate > 0);
});

test("transport loss clears authorization and permits a fresh subscribe/authorize cycle", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  fixture.session.handleTransportState("disconnected");
  assert.equal(fixture.session.connected, false);
  assert.equal(fixture.session.running, false);
  assert.equal(fixture.calls.filter(call => call === "close").length, 1);
  await fixture.session.connect();
  assert.equal(fixture.session.connected, true);
  assert.equal(fixture.calls.filter(call => call === "connect").length, 2);
  assert.equal(fixture.calls.filter(call => call === "subscribe").length, 2);
  assert.equal(fixture.calls.filter(call => Array.isArray(call) && call[0] === "authorize").length, 2);
});

test("buffers early pool notifications until the subscribe response installs extranonce state", async () => {
  const fixture = makeFixture();
  const subscribe = fixture.session.client.subscribe.bind(fixture.session.client);
  fixture.session.client.subscribe = async () => {
    fixture.session.handleNotification({ type: "notification", method: "mining.set_difficulty", params: [1] });
    fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: ["early-job", false] });
    return subscribe();
  };
  await fixture.session.connect();
  assert.equal(fixture.session.subscriptionReady, true);
  assert.equal(fixture.session.pendingNotifications.length, 0);
  assert.equal(fixture.workManager.job.jobId, "early-job");
  assert.ok(fixture.events.some(event => event.type === "job" && event.jobId === "early-job"));
});

test("bounds notifications received before the pool subscription completes", () => {
  const fixture = makeFixture();
  for (let i = 0; i < fixture.session.maxPendingNotifications + 1; i++) {
    fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: ["early-" + i, false] });
  }
  assert.equal(fixture.session.pendingNotifications.length, 0);
  assert.ok(fixture.events.some(event => event.type === "protocol-error"));
  assert.ok(fixture.calls.includes("close"));
});

test("preserves prefix history and can mine again after transport reauthorization", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  const firstRun = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "work-ready"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.handleTransportState("disconnected");
  await firstRun;
  await fixture.session.connect();
  fixture.session.handleNotification({
    type: "notification", method: "mining.notify", params: ["job-after-reconnect", true]
  });
  const secondRun = fixture.session.start();
  for (let i = 0; i < 50 && fixture.events.filter(event => event.type === "work-ready").length < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await secondRun;
  assert.deepEqual(fixture.events.filter(event => event.type === "work-ready").map(event => event.extranonce2),
    ["00000000", "00000001"]);
  assert.equal(fixture.session.snapshot().usedHeaderPrefixes, 2);
});

test("notifications arriving before subscribe response are applied after subscription", async () => {
  const fixture = makeFixture();
  const subscribe = fixture.session.client.subscribe.bind(fixture.session.client);
  fixture.session.client.subscribe = async () => {
    const result = await subscribe();
    fixture.session.handleNotification({ type: "notification", method: "mining.set_difficulty", params: [2] });
    return result;
  };
  await fixture.session.connect();
  const subscribeIndex = fixture.calls.findIndex(call => Array.isArray(call) && call[0] === "accepted-subscribe");
  const difficultyIndex = fixture.calls.findIndex(call => Array.isArray(call) && call[0] === "notification");
  assert.ok(subscribeIndex >= 0);
  assert.ok(difficultyIndex > subscribeIndex);
  assert.equal(fixture.session.connected, true);
});

test("malformed live pool notification closes the transport and stops mining", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  fixture.workManager.acceptNotification = () => { throw new Error("Invalid mining.notify job"); };
  fixture.session.handleNotification({ type: "notification", method: "mining.notify", params: [] });
  assert.equal(fixture.session.connected, false);
  assert.equal(fixture.session.running, false);
  assert.ok(fixture.events.some(event => event.type === "protocol-error"));
  assert.ok(fixture.calls.includes("close"));
});

test("retained-work fence accepts current pool work and rejects a clean-job replacement", async () => {
  const manager = new StratumPoolWorkManager({ workerName: "test.worker" });
  manager.acceptSubscribe([[], "aabb", 4]);
  manager.acceptNotification("mining.set_difficulty", [1]);
  const firstJob = [
    "job-a", "00".repeat(32), "01000000", "02", [],
    "20000000", "207fffff", "65a0bc00", true
  ];
  manager.acceptNotification("mining.notify", firstJob);
  const work = await manager.buildWork(0);
  const session = Object.create(PoolMiningSession.prototype);
  session.workManager = manager;
  assert.equal(session.isWorkRetained(work), true);
  manager.acceptNotification("mining.notify", [
    "job-b", "00".repeat(32), "01000000", "02", [],
    "20000000", "207fffff", "65a0bc01", true
  ]);
  assert.equal(session.isWorkRetained(work), false);
});


test("adaptive GPU batch controller scales up only after sustained headroom", () => {
  const controller = new AdaptiveGpuBatchController({
    targetDispatchMs: 180, minBatchSize: 1024, maxBatchSize: 1000000,
    emaAlpha: 1, fastSamples: 4
  });
  let result;
  for (let i = 0; i < 3; i++) {
    result = controller.observe(50, 65536);
    assert.equal(result.changed, false);
  }
  result = controller.observe(50, 65536);
  assert.equal(result.changed, true);
  assert.equal(result.direction, "up");
  assert.equal(result.batchSize, 98304);
});

test("adaptive GPU batch controller scales down after repeated long dispatches", () => {
  const controller = new AdaptiveGpuBatchController({
    targetDispatchMs: 180, minBatchSize: 1024, maxBatchSize: 1000000,
    emaAlpha: 1, slowSamples: 2
  });
  assert.equal(controller.observe(300, 200000).changed, false);
  const result = controller.observe(300, 200000);
  assert.equal(result.changed, true);
  assert.equal(result.direction, "down");
  assert.equal(result.batchSize, 102000);
});

test("adaptive GPU batch controller respects hardware bounds and can be capped after allocation failure", () => {
  const controller = new AdaptiveGpuBatchController({
    targetDispatchMs: 180, minBatchSize: 512, maxBatchSize: 65536,
    emaAlpha: 1, fastSamples: 1
  });
  assert.equal(controller.observe(20, 65536).changed, false);
  controller.capAt(16384);
  assert.equal(controller.observe(20, 8192).batchSize, 12288);
  assert.throws(() => new AdaptiveGpuBatchController({ minBatchSize: 2048, maxBatchSize: 1024 }), /bounds/);
  assert.throws(() => controller.observe(0, 8192), /elapsedMs/);
});

test("actual GPU allocation becomes the adaptive ceiling when the engine returns a smaller batch", async () => {
  const fixture = makeFixture({ allocationLimit: 2 });
  await fixture.session.connect();
  const mining = fixture.session.start();
  for (let i = 0; i < 50 && !fixture.events.some(event => event.type === "batch-cap-detected"); i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  fixture.session.stop();
  await mining;
  const capped = fixture.events.find(event => event.type === "batch-cap-detected");
  assert.ok(capped);
  assert.equal(capped.requestedBatchSize, 4);
  assert.equal(capped.allocatedBatchSize, 2);
  assert.equal(fixture.session.batchController.maxBatchSize, 2);
  assert.equal(fixture.session.batchController.minBatchSize, 2);
});


test("job lifecycle telemetry distinguishes activation from completed GPU work", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  const mining = fixture.session.start();
  for (let i = 0; i < 100 && !fixture.events.some(event => event.type === "progress"); i++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  fixture.session.stop();
  await mining;
  const stats = fixture.session.snapshot();
  assert.equal(stats.jobsReceived, 0, "fixture's initial job was not a live notification");
  assert.equal(stats.jobsActivated, 1);
  assert.ok(stats.batchesStarted >= 1);
  assert.ok(stats.batchesCompleted >= 1);
  assert.equal(stats.batchesCompleted, stats.batchesStarted);
  assert.equal(stats.hashesProcessed, stats.totalHashes);
  assert.equal(stats.activeJob.status, "active");
  assert.ok(fixture.events.some(event => event.type === "progress" &&
    event.jobId === "job-1" && event.jobBatchesCompleted >= 1 && event.jobHashesProcessed >= 4));
});


test("live Stratum notifications increment received jobs before GPU activation", async () => {
  const fixture = makeFixture();
  await fixture.session.connect();
  fixture.session.handleNotification({
    type: "notification", method: "mining.notify", params: ["job-2", false]
  });
  const stats = fixture.session.snapshot();
  assert.equal(stats.jobsReceived, 1);
  assert.ok(fixture.events.some(event => event.type === "job-counter" &&
    event.jobsReceived === 1 && event.jobId === "job-2"));
  assert.equal(stats.jobsActivated, 0);
  const mining = fixture.session.start();
  for (let i = 0; i < 100 && !fixture.events.some(event => event.type === "work-ready" && event.jobId === "job-2"); i++) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  fixture.session.stop();
  await mining;
  assert.equal(fixture.session.snapshot().jobsActivated, 1);
});
