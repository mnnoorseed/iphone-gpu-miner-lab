// Mini Miner V3 — Bitcoin Core template lifecycle manager.
// Long-poll updates replace work only when the immutable 76-byte header prefix changes.
import { BitcoinBlockWorkPackage } from "./bitcoin-block-work-package.js";

export class BitcoinTemplateManager {
  constructor({ rpcClient, coinbaseOptions = {}, onWork = null, onError = null, retryMs = 2000,
    createWorkPackage = (template, options) => BitcoinBlockWorkPackage.create(template, options), nextCoinbaseOptions = null } = {}) {
    if (!rpcClient || typeof rpcClient.getBlockTemplate !== "function") throw new TypeError("Bitcoin Core RPC client is required");
    if (typeof createWorkPackage !== "function") throw new TypeError("createWorkPackage must be a function");
    if (!Number.isInteger(retryMs) || retryMs < 100 || retryMs > 60000) throw new RangeError("retryMs must be between 100 and 60000");
    if (onWork !== null && typeof onWork !== "function") throw new TypeError("onWork must be a function");
    if (onError !== null && typeof onError !== "function") throw new TypeError("onError must be a function");
    this.rpcClient = rpcClient;
    this.coinbaseOptions = Object.freeze({ ...coinbaseOptions });
    this.nextCoinbaseOptions = nextCoinbaseOptions ?? (options => {
      const current = String(options.extranonce2Hex ?? "").toLowerCase();
      if (current && (!/^(?:[0-9a-f]{2})+$/.test(current) || current.length > 64)) throw new TypeError("extranonce2Hex must be at most 32 bytes of hex");
      let width = current.length || 8;
      let value = BigInt("0x" + (current || "00000000")) + 1n;
      const max = (1n << BigInt(width * 4)) - 1n;
      if (value > max) {
        if (width >= 64) throw new RangeError("Coinbase extranonce2 reached its 32-byte limit; change the template or coinbase script layout");
        width += 2;
        value = 1n;
      }
      return { ...options, extranonce2Hex: value.toString(16).padStart(width, "0") };
    });
    if (typeof this.nextCoinbaseOptions !== "function") throw new TypeError("nextCoinbaseOptions must be a function");
    this.onWork = onWork;
    this.onError = onError;
    this.retryMs = retryMs;
    this.createWorkPackage = createWorkPackage;
    this.longpollid = null;
    this.currentWork = null;
    this.currentTemplate = null;
    this.running = false;
    this.stopped = true;
    this.loopPromise = null;
    this.stopGeneration = 0;
    this.requestControllers = new Set();
  }

  async refresh() {
    const stopGeneration = this.stopGeneration;
    const requestController = new AbortController();
    this.requestControllers.add(requestController);
    let response;
    try {
      response = await this.rpcClient.getBlockTemplate({
        rules: ["segwit"],
        ...(this.longpollid ? { longpollid: this.longpollid } : {}),
        signal: requestController.signal
      });
    } finally {
      this.requestControllers.delete(requestController);
    }
    if (stopGeneration !== this.stopGeneration) return Object.freeze({ changed: false, stopped: true, workId: null });
    if (!response || !response.template || typeof response.template !== "object") {
      throw new Error("Bitcoin Core returned no validated block template");
    }
    const nextLongpoll = response.raw?.longpollid;
    if (typeof nextLongpoll === "string" && nextLongpoll.length) this.longpollid = nextLongpoll;
    const candidate = await this.createWorkPackage(response.template, this.coinbaseOptions);
    if (stopGeneration !== this.stopGeneration) {
      if (candidate && typeof candidate.invalidate === "function") candidate.invalidate("manager stopped while work package was being created");
      return Object.freeze({ changed: false, stopped: true, workId: null });
    }
    if (!candidate || typeof candidate.workId !== "string" || typeof candidate.invalidate !== "function") {
      throw new Error("Work-package factory returned an invalid work package");
    }
    if (this.currentWork && candidate.workId === this.currentWork.workId) {
      candidate.invalidate("duplicate header prefix; existing epoch retained");
      return Object.freeze({ changed: false, workId: this.currentWork.workId, template: this.currentTemplate });
    }
    const previousWork = this.currentWork;
    if (previousWork) previousWork.invalidate("Bitcoin Core template changed");
    this.currentWork = candidate;
    this.currentTemplate = response.template;
    if (this.onWork) await this.onWork(candidate, response.template, previousWork);
    return Object.freeze({ changed: true, workId: candidate.workId, template: response.template });
  }

  async rollover() {
    if (!this.currentWork || !this.currentTemplate) throw new Error("No active Bitcoin Core template to roll over");
    const snapshot = this.currentWork.snapshot?.();
    if (!snapshot || snapshot.remainingNonces !== 0) throw new Error("Nonce range is not exhausted; refusing to create overlapping work");
    const previousWork = this.currentWork;
    const nextOptions = await this.nextCoinbaseOptions(this.coinbaseOptions, this.currentTemplate, previousWork);
    if (!nextOptions || typeof nextOptions !== "object") throw new Error("nextCoinbaseOptions returned invalid options");
    const candidate = await this.createWorkPackage(this.currentTemplate, nextOptions);
    if (!candidate || typeof candidate.workId !== "string" || typeof candidate.invalidate !== "function") {
      throw new Error("Work-package factory returned an invalid rollover package");
    }
    if (candidate.workId === previousWork.workId) {
      candidate.invalidate("rollover did not change the immutable header prefix");
      throw new Error("Coinbase rollover must change the 76-byte header prefix and workId");
    }
    previousWork.invalidate("nonce space exhausted; new coinbase extranonce epoch created");
    this.coinbaseOptions = Object.freeze({ ...nextOptions });
    this.currentWork = candidate;
    if (this.onWork) await this.onWork(candidate, this.currentTemplate, previousWork);
    return Object.freeze({ changed: true, workId: candidate.workId, previousWorkId: previousWork.workId, coinbaseOptions: this.coinbaseOptions });
  }

  async start() {
    if (this.running) return this.loopPromise;
    this.running = true;
    this.stopped = false;
    this.loopPromise = this.runLoop();
    return this.loopPromise;
  }

  async runLoop() {
    while (!this.stopped) {
      try {
        await this.refresh();
      } catch (error) {
        if (this.stopped) break;
        if (this.onError) {
          try { await this.onError(error); } catch { /* Error reporting must not stop template polling. */ }
        }
        if (this.stopped) break;
        await new Promise(resolve => setTimeout(resolve, this.retryMs));
      }
    }
    this.running = false;
    return this.currentWork;
  }

  stop(reason = "template manager stopped") {
    this.stopGeneration++;
    this.stopped = true;
    for (const controller of this.requestControllers) controller.abort(new Error(reason));
    this.requestControllers.clear();
    if (this.currentWork) this.currentWork.invalidate(reason);
    this.currentWork = null;
    this.currentTemplate = null;
  }

  snapshot() {
    return Object.freeze({
      running: this.running,
      stopped: this.stopped,
      longpollid: this.longpollid,
      workId: this.currentWork?.workId ?? null,
      work: this.currentWork?.snapshot?.() ?? null
    });
  }
}
