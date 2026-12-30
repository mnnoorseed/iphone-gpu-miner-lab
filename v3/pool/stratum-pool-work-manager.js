import {
  parseNotify, parseDifficulty, parseExtranonce, targetHexFromDifficulty,
  compactBitsToTargetHex, buildBitcoinHeaderPrefix, decodeHex, StratumProtocolError
} from "../../stratum-core.js";

// Transport-independent Stratum V1 job state. A transport (WSS or trusted server relay)
// feeds subscribe responses and notifications into this class.
export class StratumPoolWorkManager {
  constructor({ workerName, password = "x", maxRetainedJobs = 64 } = {}) {
    if (typeof workerName !== "string" || !workerName.trim()) throw new TypeError("workerName is required");
    if (!Number.isSafeInteger(maxRetainedJobs) || maxRetainedJobs < 1 || maxRetainedJobs > 1024) {
      throw new RangeError("maxRetainedJobs must be an integer between 1 and 1024");
    }
    this.workerName = workerName.trim();
    this.password = password;
    this.maxRetainedJobs = maxRetainedJobs;
    this.extranonce1 = null;
    this.extranonce2Size = null;
    this.extranonceGeneration = 0;
    this.shareDifficulty = null;
    this.shareTargetHex = null;
    this.job = null;
    this.jobs = new Map();
    this.generation = 0;
    this.lastCleanJobAt = null;
  }

  beginSession() {
    this.extranonce1 = null;
    this.extranonce2Size = null;
    this.extranonceGeneration++;
    this.generation++;
    this.shareDifficulty = null;
    this.shareTargetHex = null;
    this.jobs.clear();
    this.job = null;
    return this.snapshot();
  }

  acceptSubscribe(result) {
    if (!Array.isArray(result) || result.length < 3 || !Array.isArray(result[0])) {
      throw new StratumProtocolError("Invalid mining.subscribe result");
    }
    const extra = parseExtranonce([result[1], result[2]]);
    this.extranonce1 = extra.extranonce1;
    this.extranonce2Size = extra.extranonce2Size;
    this.extranonceGeneration++;
    this.jobs.clear();
    this.job = null;
    return this.snapshot();
  }

  acceptNotification(method, params) {
    if (method === "mining.set_difficulty") {
      this.shareDifficulty = parseDifficulty(params);
      this.shareTargetHex = targetHexFromDifficulty(this.shareDifficulty);
      return { type: "difficulty", difficulty: this.shareDifficulty, shareTargetHex: this.shareTargetHex };
    }
    if (method === "mining.set_extranonce") {
      const extra = parseExtranonce(params);
      this.extranonce1 = extra.extranonce1;
      this.extranonce2Size = extra.extranonce2Size;
      this.extranonceGeneration++;
      this.generation++;
      this.jobs.clear();
      this.job = null;
      return { type: "extranonce", generation: this.generation, workInvalidated: true };
    }
    if (method === "mining.notify") {
      if (this.extranonce1 === null || this.extranonce2Size === null) {
        throw new StratumProtocolError("Cannot accept a job before mining.subscribe establishes extranonce");
      }
      const next = parseNotify(params);
      const networkTargetHex = compactBitsToTargetHex(next.nbits);
      const previousJobId = this.job?.jobId ?? null;
      if (next.cleanJobs) {
        this.jobs.clear();
        this.lastCleanJobAt = Date.now();
      }
      this.generation++;
      const job = {
        ...next,
        generation: this.generation,
        extranonceGeneration: this.extranonceGeneration,
        shareDifficulty: this.shareDifficulty,
        shareTargetHex: this.shareTargetHex
      };
      this.jobs.set(job.jobId, job);
      this.job = job;
      // clean_jobs=false preserves prior jobs, but retention is deliberately bounded.
      while (this.jobs.size > this.maxRetainedJobs) {
        const oldestJobId = this.jobs.keys().next().value;
        this.jobs.delete(oldestJobId);
      }
      return {
        type: "job",
        jobId: next.jobId,
        previousJobId,
        generation: this.generation,
        cleanJobs: next.cleanJobs,
        retainedJobs: this.jobs.size,
        networkTargetHex,
        shareTargetHex: this.shareTargetHex
      };
    }
    return { type: "ignored", method };
  }

  async buildWork(extranonce2Counter = 0, jobId = this.job?.jobId) {
    if (typeof jobId !== "string" || !this.jobs.has(jobId)) {
      throw new StratumProtocolError("No active Stratum job");
    }
    if (this.extranonce1 === null || this.extranonce2Size === null) throw new StratumProtocolError("Subscription is incomplete");
    if (!Number.isSafeInteger(extranonce2Counter) || extranonce2Counter < 0) throw new RangeError("Invalid extranonce2 counter");
    const extraGeneration = this.extranonceGeneration;
    const extranonce1 = this.extranonce1;
    const extranonce2Size = this.extranonce2Size;
    const limit = 1n << BigInt(extranonce2Size * 8);
    if (BigInt(extranonce2Counter) >= limit) throw new RangeError("Extranonce2 space exhausted");
    const extranonce2 = BigInt(extranonce2Counter).toString(16).padStart(extranonce2Size * 2, "0");
    decodeHex(extranonce2, "extranonce2", extranonce2Size);
    const job = this.jobs.get(jobId);
    if (job.shareTargetHex === null) throw new StratumProtocolError("Pool share difficulty has not been set for this job");
    const headerPrefix = await buildBitcoinHeaderPrefix(job, extranonce1, extranonce2);
    // A clean job, extranonce change, or bounded-retention eviction invalidates this assembly.
    if (this.jobs.get(job.jobId) !== job || this.extranonceGeneration !== extraGeneration ||
        job.extranonceGeneration !== extraGeneration) {
      throw new StratumProtocolError("Job became stale while assembling work");
    }
    return Object.freeze({
      mode: "pool",
      workerName: this.workerName,
      jobId: job.jobId,
      generation: job.generation,
      extranonceGeneration: job.extranonceGeneration,
      cleanJobs: job.cleanJobs,
      extranonce1,
      extranonce2,
      headerPrefix,
      headerPrefixHex: Array.from(headerPrefix, b => b.toString(16).padStart(2, "0")).join(""),
      ntime: job.ntime,
      nbits: job.nbits,
      version: job.version,
      shareDifficulty: job.shareDifficulty,
      shareTargetHex: job.shareTargetHex,
      networkTargetHex: compactBitsToTargetHex(job.nbits)
    });
  }

  snapshot() {
    return Object.freeze({
      workerName: this.workerName,
      subscribed: this.extranonce1 !== null,
      extranonce1: this.extranonce1,
      extranonce2Size: this.extranonce2Size,
      shareDifficulty: this.shareDifficulty,
      shareTargetHex: this.shareTargetHex,
      jobId: this.job?.jobId ?? null,
      generation: this.generation,
      retainedJobs: this.jobs.size,
      maxRetainedJobs: this.maxRetainedJobs
    });
  }
}
