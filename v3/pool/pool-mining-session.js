import { hashMeetsTarget } from "../../stratum-core.js";
import { PoolShareSubmitter } from "./pool-share-submitter.js";

const UINT32_SPACE = 0x100000000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function headerPrefixKey(prefix) {
  if (!(prefix instanceof Uint8Array) || prefix.length !== 76) {
    throw new TypeError("Pool work header prefix must be exactly 76 bytes");
  }
  return Array.from(prefix, byte => byte.toString(16).padStart(2, "0")).join("");
}

function equalBytes(a, b) {
  return a instanceof Uint8Array && b instanceof Uint8Array &&
    a.length === b.length && a.every((value, index) => value === b[index]);
}

export class PoolMiningSession {
  constructor({
    client, workManager, workerName, engineFactory, batchSize = 4096,
    maxShareRecords = 10000, maxHeaderPrefixes = 10000, onEvent = () => {}
  } = {}) {
    if (!client || typeof client.connect !== "function" || typeof client.subscribe !== "function" ||
        typeof client.authorize !== "function" || typeof client.submit !== "function") {
      throw new TypeError("A Stratum pool client is required");
    }
    if (!workManager || typeof workManager.acceptSubscribe !== "function" ||
        typeof workManager.acceptNotification !== "function" || typeof workManager.buildWork !== "function") {
      throw new TypeError("A Stratum pool work manager is required");
    }
    if (typeof engineFactory !== "function") throw new TypeError("A GPU engine factory is required");
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > UINT32_SPACE) {
      throw new RangeError("batchSize must be within the uint32 nonce space");
    }
    this.client = client;
    this.workManager = workManager;
    this.workerName = workerName || "v3-device";
    this.engineFactory = engineFactory;
    this.batchSize = batchSize;
    if (!Number.isSafeInteger(maxHeaderPrefixes) || maxHeaderPrefixes < 1 || maxHeaderPrefixes > 100000) {
      throw new RangeError("maxHeaderPrefixes must be between 1 and 100000");
    }
    this.submitter = new PoolShareSubmitter({ client, workerName: this.workerName, maxRecords: maxShareRecords });
    this.maxHeaderPrefixes = maxHeaderPrefixes;
    this.usedHeaderPrefixes = new Set();
    this.onEvent = onEvent;
    this.connected = false;
    this.subscriptionReady = false;
    this.pendingNotifications = [];
    this.maxPendingNotifications = 128;
    this.running = false;
    this.totalHashes = 0;
    this.acceptedShares = 0;
    this.rejectedShares = 0;
    this.unknownShares = 0;
  }

  emit(type, detail = {}) {
    try { this.onEvent(Object.freeze({ type, ...detail })); } catch {}
  }

  handleNotification(message) {
    if (!message || message.type !== "notification") return;
    if (!this.subscriptionReady) {
      if (this.pendingNotifications.length >= this.maxPendingNotifications) {
        this.pendingNotifications.length = 0;
        this.emit("protocol-error", { message: "Pool sent too many notifications before subscription completed" });
        this.client.close?.();
        this.stop();
        return;
      }
      this.pendingNotifications.push(message);
      return;
    }
    if (!this.applyNotification(message)) {
      this.connected = false;
      this.client.close?.();
      this.stop();
    }
  }

  applyNotification(message) {
    try {
      const result = this.workManager.acceptNotification(message.method, message.params);
      this.emit(result.type, result);
      return true;
    } catch (error) {
      this.emit("protocol-error", { message: error instanceof Error ? error.message : String(error) });
      this.stop();
      return false;
    }
  }

  async connect() {
    if (this.connected) return;
    this.subscriptionReady = false;
    this.pendingNotifications.length = 0;
    this.workManager.beginSession?.();
    await this.client.connect();
    const subscription = await this.client.subscribe();
    this.workManager.acceptSubscribe(subscription);
    this.subscriptionReady = true;
    const pending = this.pendingNotifications.splice(0);
    for (const message of pending) {
      if (!this.applyNotification(message)) {
        this.client.close?.();
        throw new Error("Public Pool sent an invalid notification during subscription");
      }
    }
    const authorized = await this.client.authorize(this.workerName, "x");
    if (authorized !== true) {
      this.client.close?.();
      throw new Error("Public Pool rejected V3 worker authorization");
    }
    this.connected = true;
    this.emit("connected", { workerName: this.workerName });
  }

  handleTransportState(status) {
    if (status === "disconnected" || status === "error" || status === "protocol-error") {
      const wasRunning = this.running;
      this.connected = false;
      this.subscriptionReady = false;
      this.pendingNotifications.length = 0;
      this.stop();
      this.client.close?.();
      this.emit("transport-lost", { status, wasRunning });
    }
  }

  stop() {
    this.running = false;
  }

  disconnect() {
    this.stop();
    this.connected = false;
    this.subscriptionReady = false;
    this.pendingNotifications.length = 0;
    this.client.close?.();
    this.emit("disconnected");
  }

  async buildUniqueWork(startCounter, jobId) {
    let counter = startCounter;
    while (Number.isSafeInteger(counter) && counter >= 0) {
      const work = await this.workManager.buildWork(counter, jobId);
      const key = headerPrefixKey(work.headerPrefix);
      if (!this.usedHeaderPrefixes.has(key)) {
        if (this.usedHeaderPrefixes.size >= this.maxHeaderPrefixes) {
          throw new Error("Pool header-prefix ledger is full; refusing to reuse a nonce prefix");
        }
        this.usedHeaderPrefixes.add(key);
        return { work, counter };
      }
      counter++;
    }
    throw new Error("Pool extranonce2 counter cannot advance safely");
  }

  isWorkRetained(work) {
    const current = this.workManager.jobs?.get(work.jobId);
    return !!current && current.generation === work.generation &&
      current.extranonceGeneration === work.extranonceGeneration;
  }

  snapshot() {
    return Object.freeze({
      connected: this.connected,
      running: this.running,
      totalHashes: this.totalHashes,
      acceptedShares: this.acceptedShares,
      rejectedShares: this.rejectedShares,
      unknownShares: this.unknownShares,
      submissionLedger: this.submitter.snapshot(),
      usedHeaderPrefixes: this.usedHeaderPrefixes.size
    });
  }

  async start() {
    if (!this.connected) throw new Error("Connect and authorize with Public Pool before starting pool mining");
    if (this.running) return;
    this.running = true;
    this.emit("mining-started");
    let jobId = null;
    let jobGeneration = null;
    let extranonceGeneration = -1;
    let extranonce2Counter = 0;
    let nonce = 0;
    let work = null;
    let engine = null;
    const startedAt = Date.now();

    const disposeEngine = () => {
      if (engine) {
        try { engine.dispose(); } catch {}
        engine = null;
      }
    };
    const prepareWork = async (nextWork, requestedBatchSize = this.batchSize) => {
      disposeEngine();
      engine = this.engineFactory({ work: nextWork, batchSize: requestedBatchSize });
      if (!engine || !Number.isSafeInteger(engine.count) || engine.count < 1 ||
          engine.count > requestedBatchSize || engine.count > UINT32_SPACE) {
        disposeEngine();
        throw new Error("GPU engine factory returned an invalid nonce batch");
      }
      engine.setHeaderPrefix(nextWork.headerPrefix);
      engine.setTarget(nextWork.shareTargetHex);
      work = nextWork;
    };

    try {
      while (this.running) {
        const latest = this.workManager.job;
        if (!latest || !latest.shareTargetHex) {
          await sleep(50);
          continue;
        }
        if (latest.jobId !== jobId || latest.generation !== jobGeneration ||
            latest.extranonceGeneration !== extranonceGeneration) {
          jobId = latest.jobId;
          jobGeneration = latest.generation;
          extranonceGeneration = latest.extranonceGeneration;
          extranonce2Counter = 0;
          nonce = 0;
          let built;
          try { built = await this.buildUniqueWork(extranonce2Counter, jobId); }
          catch (error) {
            if (this.workManager.job?.jobId !== jobId ||
                this.workManager.job?.generation !== jobGeneration) continue;
            throw error;
          }
          extranonce2Counter = built.counter;
          const nextWork = built.work;
          await prepareWork(nextWork);
          this.emit("work-ready", {
            jobId, generation: jobGeneration, extranonce2: nextWork.extranonce2,
            shareDifficulty: nextWork.shareDifficulty,
            shareTargetHex: nextWork.shareTargetHex, networkTargetHex: nextWork.networkTargetHex
          });
        }

        if (nonce >= UINT32_SPACE) {
          extranonce2Counter++;
          nonce = 0;
          let built;
          try { built = await this.buildUniqueWork(extranonce2Counter, jobId); }
          catch (error) {
            if (this.workManager.job?.jobId !== jobId ||
                this.workManager.job?.generation !== jobGeneration) continue;
            throw error;
          }
          extranonce2Counter = built.counter;
          const nextWork = built.work;
          await prepareWork(nextWork);
          this.emit("extranonce-rollover", { jobId, generation: jobGeneration, extranonce2: nextWork.extranonce2 });
        }

        let validCount = Math.min(engine.count, UINT32_SPACE - nonce);
        if (validCount < engine.count) {
          const nextWork = work;
          await prepareWork(nextWork, validCount);
          validCount = engine.count;
        }
        engine.dispatch(nonce);
        engine.gl?.finish?.();
        engine.readbackHits();
        const hits = engine.getHits();
        this.totalHashes += validCount;

        for (const hit of hits) {
          if (!this.running) break;
          if (!Number.isSafeInteger(hit.index) || hit.index < 0 || hit.index >= validCount ||
              !Number.isSafeInteger(hit.nonce) || hit.nonce < nonce || hit.nonce >= nonce + validCount) continue;
          if (!this.isWorkRetained(work)) {
            this.emit("stale-share-skipped", { jobId, generation: jobGeneration, nonce: hit.nonce });
            continue;
          }
          const digest = await engine.verifyNonce(work.headerPrefix, hit.nonce);
          if (hit.digest && !equalBytes(hit.digest, digest)) {
            throw new Error("GPU share candidate failed independent CPU SHA-256d verification");
          }
          if (!hashMeetsTarget(digest, work.shareTargetHex)) {
            this.emit("gpu-false-positive", { jobId, nonce: hit.nonce });
            continue;
          }
          if (!this.isWorkRetained(work)) {
            this.emit("stale-share-skipped", { jobId, generation: jobGeneration, nonce: hit.nonce });
            continue;
          }
          const share = {
            jobGeneration: work.generation,
            jobId: work.jobId,
            extranonce2: work.extranonce2,
            ntime: work.ntime,
            nonce: hit.nonce.toString(16).padStart(8, "0")
          };
          const result = await this.submitter.submit(share);
          if (result.status === "accepted") this.acceptedShares++;
          else if (result.status === "rejected") this.rejectedShares++;
          else if (result.status === "unknown") this.unknownShares++;
          this.emit("share-result", {
            status: result.status, jobId: work.jobId, nonce: share.nonce,
            duplicateAttempt: result.duplicateAttempt, error: result.error
          });
        }

        nonce += validCount;
        this.emit("progress", {
          hashes: this.totalHashes,
          elapsedMs: Date.now() - startedAt,
          hashrate: this.totalHashes / Math.max(0.001, (Date.now() - startedAt) / 1000),
          nonce, extranonce2Counter
        });
        await sleep(0);
      }
    } finally {
      disposeEngine();
      this.running = false;
      this.emit("mining-stopped", this.snapshot());
    }
  }
}
