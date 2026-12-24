import test from "node:test";
import assert from "node:assert/strict";
import { BitcoinTemplateManager } from "../v3/deep-core/bitcoin-template-manager.js";

function fakeWork(workId) {
  return { workId, closed: false, invalidate(reason) { this.closed = true; this.reason = reason; }, snapshot() { return { closed: this.closed }; } };
}
function setup(responses) {
  const calls = [];
  const rpcClient = { async getBlockTemplate(args) { calls.push(args); return responses.shift(); } };
  const created = [];
  const manager = new BitcoinTemplateManager({
    rpcClient,
    createWorkPackage: async template => {
      const work = fakeWork(template.workId);
      created.push(work);
      return work;
    }
  });
  return { manager, calls, created };
}
test("creates initial work and forwards Bitcoin Core longpollid on the next refresh", async () => {
  const { manager, calls } = setup([
    { raw: { longpollid: "lp-1" }, template: { workId: "header-a" } },
    { raw: { longpollid: "lp-2" }, template: { workId: "header-b" } }
  ]);
  const first = await manager.refresh();
  assert.equal(first.changed, true);
  assert.equal(manager.snapshot().longpollid, "lp-1");
  const second = await manager.refresh();
  assert.equal(second.changed, true);
  assert.equal(calls[1].longpollid, "lp-1");
  assert.equal(manager.snapshot().longpollid, "lp-2");
});
test("retains an existing epoch when a template update has the same immutable header prefix", async () => {
  const { manager, created } = setup([
    { raw: { longpollid: "lp-1" }, template: { workId: "same-header" } },
    { raw: { longpollid: "lp-2" }, template: { workId: "same-header" } }
  ]);
  await manager.refresh();
  const original = manager.currentWork;
  const result = await manager.refresh();
  assert.equal(result.changed, false);
  assert.equal(manager.currentWork, original);
  assert.equal(original.closed, false);
  assert.equal(created[1].closed, true);
});
test("invalidates old work before publishing a changed template and on stop", async () => {
  const { manager, created } = setup([
    { raw: {}, template: { workId: "header-a" } },
    { raw: {}, template: { workId: "header-b" } }
  ]);
  await manager.refresh();
  await manager.refresh();
  assert.equal(created[0].closed, true);
  assert.match(created[0].reason, /template changed/);
  const current = manager.currentWork;
  manager.stop("operator stop");
  assert.equal(current.closed, true);
  assert.equal(manager.snapshot().workId, null);
});
test("rejects invalid RPC responses and invalid work-package factories", async () => {
  const { manager } = setup([{ raw: {}, template: null }]);
  await assert.rejects(manager.refresh(), /no validated block template/);
  const bad = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: async () => ({ raw: {}, template: {} }) },
    createWorkPackage: async () => ({ workId: "x" })
  });
  await assert.rejects(bad.refresh(), /invalid work package/);
});

test("does not publish a template returned after the manager is stopped", async () => {
  let resolveTemplate;
  const created = [];
  const manager = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: () => new Promise(resolve => { resolveTemplate = resolve; }) },
    createWorkPackage: async template => {
      const work = fakeWork(template.workId);
      created.push(work);
      return work;
    }
  });
  const running = manager.start();
  manager.stop("shutdown during long poll");
  resolveTemplate({ raw: { longpollid: "late" }, template: { workId: "late-header" } });
  await running;
  assert.equal(created.length, 0);
  assert.equal(manager.snapshot().workId, null);
});

test("invalidates a package created after stop occurs during asynchronous package construction", async () => {
  let resolvePackage;
  let resolveTemplate;
  const created = [];
  const manager = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: () => new Promise(resolve => { resolveTemplate = resolve; }) },
    createWorkPackage: template => new Promise(resolve => {
      resolvePackage = () => {
        const work = fakeWork(template.workId);
        created.push(work);
        resolve(work);
      };
    })
  });
  const refresh = manager.refresh();
  resolveTemplate({ raw: {}, template: { workId: "late-package" } });
  await Promise.resolve();
  manager.stop("stop during package construction");
  resolvePackage();
  const result = await refresh;
  assert.equal(result.stopped, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].closed, true);
  assert.equal(manager.snapshot().workId, null);
});

test("rolls exhausted nonce space into a new coinbase extranonce and immutable workId", async () => {
  let remaining = 100;
  const created = [];
  const manager = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: async () => ({ raw: {}, template: { workId: "template-a" } }) },
    createWorkPackage: async (_template, options) => {
      const id = options.extranonce2Hex || "initial";
      const work = fakeWork(id);
      work.snapshot = () => ({ remainingNonces: remaining });
      created.push(work);
      return work;
    }
  });
  await manager.refresh();
  const original = manager.currentWork;
  await assert.rejects(manager.rollover(), /not exhausted/);
  assert.equal(manager.currentWork, original);
  remaining = 0;
  const result = await manager.rollover();
  assert.equal(result.changed, true);
  assert.equal(result.previousWorkId, "initial");
  assert.equal(result.workId, "00000001");
  assert.equal(manager.coinbaseOptions.extranonce2Hex, "00000001");
  assert.equal(original.closed, true);
  remaining = 0;
  const second = await manager.rollover();
  assert.equal(second.workId, "00000002");
});
test("refuses a rollover that does not change the immutable header prefix", async () => {
  const manager = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: async () => ({ raw: {}, template: { workId: "template-a" } }) },
    createWorkPackage: async () => {
      const work = fakeWork("unchanged");
      work.snapshot = () => ({ remainingNonces: 0 });
      return work;
    },
    nextCoinbaseOptions: async options => options
  });
  await manager.refresh();
  const original = manager.currentWork;
  await assert.rejects(manager.rollover(), /must change/);
  assert.equal(original.closed, false);
  assert.equal(manager.currentWork, original);
});

test("expands extranonce2 by one byte when its current counter width is exhausted", async () => {
  let remaining = 0;
  const manager = new BitcoinTemplateManager({
    rpcClient: { getBlockTemplate: async () => ({ raw: {}, template: { workId: "template-a" } }) },
    coinbaseOptions: { extranonce2Hex: "ffffffff" },
    createWorkPackage: async (_template, options) => {
      const work = fakeWork(options.extranonce2Hex);
      work.snapshot = () => ({ remainingNonces: remaining });
      return work;
    }
  });
  await manager.refresh();
  const result = await manager.rollover();
  assert.equal(result.coinbaseOptions.extranonce2Hex, "0000000001");
  assert.equal(result.workId, "0000000001");
});

test("aborts an in-flight Bitcoin Core long poll when stopped", async () => {
  let capturedSignal;
  const manager = new BitcoinTemplateManager({
    rpcClient: {
      getBlockTemplate: ({ signal }) => new Promise((_resolve, reject) => {
        capturedSignal = signal;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })
    }
  });
  const running = manager.start();
  assert.ok(capturedSignal);
  manager.stop("operator shutdown");
  await running;
  assert.equal(capturedSignal.aborted, true);
  assert.equal(manager.snapshot().running, false);
  assert.equal(manager.snapshot().workId, null);
});
