import { hashMeetsTarget } from "../../stratum-core.js";
import { PoolShareSubmitter } from "./pool-share-submitter.js";

const UINT32_SPACE = 0x100000000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Adjust GPU dispatches to a bounded wall-clock budget. Larger batches are useful only
// while they keep Safari responsive and avoid sustained long GPU stalls.
export class AdaptiveGpuBatchController {
  constructor({ targetDispatchMs = 180, minBatchSize = 256, maxBatchSize = 0xffffffff,
    emaAlpha = 0.25, slowFactor = 1.25, fastFactor = 0.65,
    slowSamples = 2, fastSamples = 4 } = {}) {
    if (!Number.isFinite(targetDispatchMs) || targetDispatchMs < 20 || targetDispatchMs > 2000) throw new RangeError("targetDispatchMs must be between 20 and 2000");
    if (!Number.isSafeInteger(minBatchSize) || minBatchSize < 1 || !Number.isSafeInteger(maxBatchSize) || maxBatchSize < minBatchSize || maxBatchSize > UINT32_SPACE) throw new RangeError("Invalid adaptive batch bounds");
    if (!Number.isFinite(emaAlpha) || emaAlpha <= 0 || emaAlpha > 1) throw new RangeError("emaAlpha must be in (0, 1]");
    if (!Number.isSafeInteger(slowSamples) || slowSamples < 1 || !Number.isSafeInteger(fastSamples) || fastSamples < 1) throw new RangeError("Sample thresholds must be positive integers");
    this.targetDispatchMs = targetDispatchMs;
    this.minBatchSize = minBatchSize;
    this.maxBatchSize = maxBatchSize;
    this.emaAlpha = emaAlpha;
    this.slowFactor = slowFactor;
    this.fastFactor = fastFactor;
    this.slowSamples = slowSamples;
    this.fastSamples = fastSamples;
    this.emaMs = null;
    this.slowCount = 0;
    this.fastCount = 0;
  }
  observe(elapsedMs, currentBatchSize) {
    if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) throw new RangeError("elapsedMs must be finite and positive");
    if (!Number.isSafeInteger(currentBatchSize) || currentBatchSize < 1) throw new RangeError("currentBatchSize must be a positive safe integer");
    this.emaMs = this.emaMs === null ? elapsedMs : this.emaAlpha * elapsedMs + (1 - this.emaAlpha) * this.emaMs;
    let next = currentBatchSize, direction = "hold";
    if (this.emaMs > this.targetDispatchMs * this.slowFactor) {
      this.slowCount++; this.fastCount = 0;
      if (this.slowCount >= this.slowSamples && currentBatchSize > this.minBatchSize) {
        const ratio = Math.max(0.5, this.targetDispatchMs / this.emaMs * 0.85);
        next = Math.max(this.minBatchSize, Math.floor(currentBatchSize * ratio));
        direction = next < currentBatchSize ? "down" : "hold";
        this.slowCount = 0;
      }
    } else if (this.emaMs < this.targetDispatchMs * this.fastFactor) {
      this.fastCount++; this.slowCount = 0;
      if (this.fastCount >= this.fastSamples && currentBatchSize < this.maxBatchSize) {
        const ratio = Math.min(1.5, this.targetDispatchMs / this.emaMs * 0.9);
        next = Math.min(this.maxBatchSize, Math.max(currentBatchSize + 1, Math.ceil(currentBatchSize * ratio)));
        direction = next > currentBatchSize ? "up" : "hold";
        this.fastCount = 0;
      }
    } else {
      this.slowCount = 0; this.fastCount = 0;
    }
    return Object.freeze({ batchSize: next, changed: next !== currentBatchSize,
      direction, dispatchMs: elapsedMs, emaDispatchMs: this.emaMs, targetDispatchMs: this.targetDispatchMs });
  }
  capAt(batchSize) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError("Invalid adaptive batch cap");
    // A real allocation result is authoritative. If the GPU can allocate less
    // than the configured minimum, lower both bounds rather than retrying an
    // impossible size on every later adaptation cycle.
    this.minBatchSize = Math.min(this.minBatchSize, batchSize);
    this.maxBatchSize = Math.min(this.maxBatchSize, batchSize);
    this.fastCount = 0;
    this.slowCount = 0;
  }
}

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
    client, workManager, workerName, engineFactory, batchSize = 4096, maxBatchSize = batchSize,
    targetDispatchMs = 180, minBatchSize = 256, clock = () => performance.now(),
    maxShareRecords = 10000, maxHeaderPrefixes = 10000, maxJobRecords = 512, onEvent = () => {}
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
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > UINT32_SPACE ||
        !Number.isSafeInteger(maxBatchSize) || maxBatchSize < batchSize || maxBatchSize > UINT32_SPACE) {
      throw new RangeError("GPU batch bounds must be within the uint32 nonce space");
    }
    if (typeof clock !== "function") throw new TypeError("clock must be a function");
    this.client = client;
    this.workManager = workManager;
    this.workerName = workerName || "v3-device";
    this.engineFactory = engineFactory;
    this.batchSize = batchSize;
    this.currentBatchSize = batchSize;
    this.maxBatchSize = maxBatchSize;
    this.clock = clock;
    this.batchController = new AdaptiveGpuBatchController({ targetDispatchMs, minBatchSize: Math.min(minBatchSize, batchSize), maxBatchSize });
    if (!Number.isSafeInteger(maxHeaderPrefixes) || maxHeaderPrefixes < 1 || maxHeaderPrefixes > 100000) {
      throw new RangeError("maxHeaderPrefixes must be between 1 and 100000");
    }
    this.submitter = new PoolShareSubmitter({ client, workerName: this.workerName, maxRecords: maxShareRecords });
    if (!Number.isSafeInteger(maxJobRecords) || maxJobRecords < 16 || maxJobRecords > 10000) {
      throw new RangeError("maxJobRecords must be between 16 and 10000");
    }
    this.maxJobRecords = maxJobRecords;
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
    // Job lifecycle telemetry is deliberately updated once per notification/batch,
    // never inside the SHA-256d shader or per-nonce hot path.
    this.jobsReceived = 0;
    this.jobsActivated = 0;
    this.batchesStarted = 0;
    this.batchesCompleted = 0;
    this.hashesProcessed = 0;
    this.nonceSpacesExhausted = 0;
    this.jobStats = new Map();
    this.activeJobKey = null;
  }

  jobKey(jobId, generation) { return String(generation) + ":" + String(jobId); }

  getJobStats(jobId, generation) {
    const key = this.jobKey(jobId, generation);
    let stats = this.jobStats.get(key);
    if (!stats) {
      if (this.jobStats.size >= this.maxJobRecords) {
        const removable = [...this.jobStats].find(([candidateKey, candidate]) =>
          candidateKey !== this.activeJobKey && candidate.status !== "active");
        const fallback = removable ?? [...this.jobStats].find(([candidateKey]) => candidateKey !== this.activeJobKey);
        if (!fallback) throw new Error("Pool job telemetry ledger is full; refusing unbounded growth");
        this.jobStats.delete(fallback[0]);
      }
      stats = { jobId, generation, status: "received", batchesStarted: 0, batchesCompleted: 0,
        hashesProcessed: 0, nonceSpacesExhausted: 0, lastNonceExclusive: 0 };
      this.jobStats.set(key, stats);
    }
    return stats;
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
      if (result.type === "job") {
        this.jobsReceived++;
        const receivedGeneration = Number.isSafeInteger(result.generation)
          ? result.generation : (this.workManager.job?.generation ?? 0);
        const stats = this.getJobStats(result.jobId, receivedGeneration);
        stats.status = "received";
        for (const [key, prior] of this.jobStats) {
          const retained = this.workManager.jobs?.get(prior.jobId);
          if (retained && retained.generation === prior.generation) {
            if (prior.status === "active") prior.status = "retained";
          } else if (prior.status !== "completed") {
            prior.status = "superseded";
          }
        }
        this.emit("job-counter", { jobsReceived: this.jobsReceived, jobId: result.jobId, generation: result.generation });
      }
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
      usedHeaderPrefixes: this.usedHeaderPrefixes.size,
      jobsReceived: this.jobsReceived,
      jobsActivated: this.jobsActivated,
      batchesStarted: this.batchesStarted,
      batchesCompleted: this.batchesCompleted,
      hashesProcessed: this.hashesProcessed,
      nonceSpacesExhausted: this.nonceSpacesExhausted,
      activeJob: this.activeJobKey ? { ...this.jobStats.get(this.activeJobKey) } : null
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
    // Keep the cumulative lifetime counter separate from the per-start rate window.
    // A stop/restart must never divide old hashes by the new session's short elapsed time.
    const startedAt = this.clock();
    let sessionHashes = 0;

    const disposeEngine = () => {
      if (engine) {
        try { engine.dispose(); } catch {}
        engine = null;
      }
    };
    const prepareWork = async (nextWork, requestedBatchSize = this.currentBatchSize) => {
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
      this.currentBatchSize = engine.count;
      if (engine.count < requestedBatchSize) {
        this.batchController.capAt(engine.count);
        this.emit("batch-cap-detected", {
          requestedBatchSize, allocatedBatchSize: engine.count,
          reason: "GPU engine allocated fewer nonces than requested; adaptive ceiling reduced"
        });
      }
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
          const activated = this.getJobStats(jobId, jobGeneration);
          if (this.activeJobKey !== this.jobKey(jobId, jobGeneration)) {
            this.activeJobKey = this.jobKey(jobId, jobGeneration);
            if (activated.status !== "active") this.jobsActivated++;
          }
          activated.status = "active";
          this.emit("work-ready", {
            jobId, generation: jobGeneration, extranonce2: nextWork.extranonce2,
            shareDifficulty: nextWork.shareDifficulty,
            shareTargetHex: nextWork.shareTargetHex, networkTargetHex: nextWork.networkTargetHex
          });
        }

        if (nonce >= UINT32_SPACE) {
          const exhausted = this.getJobStats(jobId, jobGeneration);
          exhausted.nonceSpacesExhausted++;
          this.nonceSpacesExhausted++;
          this.emit("nonce-space-exhausted", { jobId, generation: jobGeneration, extranonce2Counter });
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
        const dispatchStarted = this.clock();
        const jobProgress = this.getJobStats(jobId, jobGeneration);
        this.batchesStarted++;
        jobProgress.batchesStarted++;
        engine.dispatch(nonce);
        engine.gl?.finish?.();
        engine.readbackHits();
        const dispatchElapsedMs = Math.max(0.01, this.clock() - dispatchStarted);
        const hits = engine.getHits();
        // A batch counts as completed only after GPU finish + hit readback succeeded.
        this.batchesCompleted++;
        jobProgress.batchesCompleted++;
        jobProgress.hashesProcessed += validCount;
        jobProgress.lastNonceExclusive = nonce + validCount;
        this.hashesProcessed += validCount;
        this.totalHashes += validCount;
        sessionHashes += validCount;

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
        const adaptation = this.batchController.observe(dispatchElapsedMs, engine.count);
        if (adaptation.changed) {
          const previousBatchSize = engine.count;
          try {
            // Rebuild only at a completed batch boundary. If the new allocation fails,
            // restore the previous working size and stop scaling upward.
            await prepareWork(work, adaptation.batchSize);
            this.emit("batch-adjusted", { previousBatchSize, batchSize: engine.count,
              direction: adaptation.direction, dispatchMs: dispatchElapsedMs,
              emaDispatchMs: adaptation.emaDispatchMs, targetDispatchMs: adaptation.targetDispatchMs });
          } catch (resizeError) {
            this.batchController.capAt(previousBatchSize);
            try { await prepareWork(work, previousBatchSize); }
            catch (restoreError) { throw new Error("Adaptive GPU resize failed and the previous batch could not be restored: " + restoreError.message, { cause: resizeError }); }
            this.emit("batch-adjust-failed", { attemptedBatchSize: adaptation.batchSize,
              retainedBatchSize: engine.count, error: resizeError instanceof Error ? resizeError.message : String(resizeError) });
          }
        }
        this.emit("progress", {
          // hashes/hashrate are scoped to this start() invocation; totalHashes is lifetime cumulative.
          hashes: sessionHashes,
          totalHashes: this.totalHashes,
          elapsedMs: Math.max(0, this.clock() - startedAt),
          hashrate: sessionHashes / Math.max(0.001, (this.clock() - startedAt) / 1000),
          nonce, extranonce2Counter, batchSize: engine.count,
          jobId, jobGeneration,
          jobsReceived: this.jobsReceived, jobsActivated: this.jobsActivated,
          batchesStarted: this.batchesStarted, batchesCompleted: this.batchesCompleted,
          hashesProcessed: this.hashesProcessed,
          jobBatchesCompleted: jobProgress.batchesCompleted,
          jobHashesProcessed: jobProgress.hashesProcessed,
          jobNonceExclusive: jobProgress.lastNonceExclusive,
          dispatchMs: dispatchElapsedMs, dispatchEmaMs: adaptation.emaDispatchMs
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
