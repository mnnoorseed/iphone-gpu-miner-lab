// Mini Miner V3 — Bitcoin Core template lifecycle manager.
// Long-poll updates replace work only when the immutable 76-byte header prefix changes.
import { BitcoinBlockWorkPackage } from "./bitcoin-block-work-package.js";

export class BitcoinTemplateManager {
  constructor({ rpcClient, coinbaseOptions = {}, onWork = null, onError = null, retryMs = 2000,
    createWorkPackage = (template, options) => BitcoinBlockWorkPackage.create(template, options) } = {}) {
    if (!rpcClient || typeof rpcClient.getBlockTemplate !== "function") throw new TypeError("Bitcoin Core RPC client is required");
    if (typeof createWorkPackage !== "function") throw new TypeError("createWorkPackage must be a function");
    if (!Number.isInteger(retryMs) || retryMs < 100 || retryMs > 60000) throw new RangeError("retryMs must be between 100 and 60000");
    if (onWork !== null && typeof onWork !== "function") throw new TypeError("onWork must be a function");
    if (onError !== null && typeof onError !== "function") throw new TypeError("onError must be a function");
    this.rpcClient = rpcClient;
    this.coinbaseOptions = Object.freeze({ ...coinbaseOptions });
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
  }

  async refresh() {
    const stopGeneration = this.stopGeneration;
    const response = await this.rpcClient.getBlockTemplate({
      rules: ["segwit"],
      ...(this.longpollid ? { longpollid: this.longpollid } : {})
    });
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
