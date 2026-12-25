// Server-side V3 orchestrator: template lifecycle + adaptive scheduler + durable nonce leases.
// Do not expose the coordinator client or its token to browser/device code.
export class V3WorkOrchestrator {
  constructor({ templateManager, scheduler, coordinatorClient, onWork = null, onError = null } = {}) {
    if (!templateManager || typeof templateManager.start !== "function" || typeof templateManager.stop !== "function") throw new TypeError("BitcoinTemplateManager is required");
    if (!scheduler || typeof scheduler.planLease !== "function" || typeof scheduler.registerDevice !== "function") throw new TypeError("AdaptiveDeviceScheduler is required");
    if (!coordinatorClient || typeof coordinatorClient.startEpoch !== "function" || typeof coordinatorClient.lease !== "function" || typeof coordinatorClient.invalidateEpoch !== "function") throw new TypeError("Durable nonce coordinator client is required");
    if (onWork !== null && typeof onWork !== "function") throw new TypeError("onWork must be a function");
    if (onError !== null && typeof onError !== "function") throw new TypeError("onError must be a function");
    this.templateManager = templateManager;
    this.scheduler = scheduler;
    this.coordinatorClient = coordinatorClient;
    this.onWork = onWork;
    this.onError = onError;
    this.currentWork = null;
    this.generation = null;
    this.submitting = false;
    this.previousOnWork = templateManager.onWork;
    templateManager.onWork = async (work, template, previousWork) => {
      let activatedEpoch = null;
      try {
        const epoch = await this.coordinatorClient.startEpoch({ workId: work.workId });
        activatedEpoch = epoch;
        if (!Number.isSafeInteger(epoch?.generation) || epoch.workId !== work.workId || epoch.active !== true) {
          throw new Error("Coordinator returned an invalid or inactive work epoch");
        }
        this.currentWork = work;
        this.generation = epoch.generation;
        if (this.previousOnWork) await this.previousOnWork(work, template, previousWork);
        if (this.onWork) await this.onWork(work, template, previousWork, epoch);
      } catch (error) {
        if (activatedEpoch?.workId === work.workId && Number.isSafeInteger(activatedEpoch.generation)) {
          try { await this.coordinatorClient.invalidateEpoch({ workId: work.workId, generation: activatedEpoch.generation }); } catch { /* Fail closed locally if coordinator cleanup also fails. */ }
        }
        work.invalidate("coordinator failed to activate this work epoch");
        if (this.templateManager.currentWork === work) {
          this.templateManager.currentWork = null;
          this.templateManager.currentTemplate = null;
        }
        this.currentWork = null;
        this.generation = null;
        if (this.onError) {
          try { await this.onError(error); } catch { /* Error reporting must not mask coordinator failure. */ }
        }
        throw error;
      }
    };
  }

  registerDevice(deviceId, capabilities) {
    return this.scheduler.registerDevice(deviceId, capabilities);
  }

  recordBenchmark(deviceId, sample) {
    return this.scheduler.recordBenchmark(deviceId, sample);
  }

  async start() {
    return this.templateManager.start();
  }

  async leaseForDevice(deviceId, clientRequestId = crypto.randomUUID()) {
    const work = this.currentWork;
    const generation = this.generation;
    if (!work || !Number.isSafeInteger(generation)) throw new Error("No coordinator-backed V3 work epoch is active");
    if (this.submitting) throw new Error("Block candidate submission is in progress; refusing new nonce leases");
    if (typeof clientRequestId !== "string" || !/^[a-zA-Z0-9_-]{8,128}$/.test(clientRequestId)) throw new TypeError("clientRequestId must be 8–128 safe characters");
    const snapshot = work.snapshot();
    if (snapshot.closed) throw new Error("Current work epoch is closed");
    const plan = this.scheduler.planLease(deviceId, snapshot.remainingNonces);
    if (!plan || plan.batchSize < 1) return Object.freeze({ lease: null, plan });
    const lease = await this.coordinatorClient.lease({
      workId: work.workId,
      generation,
      batchSize: plan.batchSize,
      owner: deviceId,
      clientRequestId
    });
    if (this.currentWork !== work || this.generation !== generation) throw new Error("Work changed while the durable lease request was in flight");
    const adopted = work.adoptLease(lease);
    return Object.freeze({ lease: adopted, plan });
  }

  async submitCandidate(lease, nonce, rpcClient) {
    const work = this.currentWork;
    const generation = this.generation;
    if (!work || !Number.isSafeInteger(generation)) throw new Error("No active V3 work epoch");
    if (!rpcClient || typeof rpcClient.submitBlock !== "function") throw new TypeError("Bitcoin Core RPC client is required");
    if (this.submitting) throw new Error("A block candidate submission is already in progress");
    this.submitting = true;
    try {
      const result = await work.buildCandidate(lease, nonce);
      if (!result.found) return Object.freeze({ submitted: false, accepted: false, reason: "Candidate does not meet the Bitcoin network target", verification: result.verification });
      if (this.currentWork !== work || this.generation !== generation) throw new Error("Work changed before candidate submission");
      const invalidated = await this.coordinatorClient.invalidateEpoch({ workId: work.workId, generation });
      if (!invalidated) throw new Error("Durable coordinator rejected epoch invalidation; candidate submission blocked");
      if (this.currentWork !== work || this.generation !== generation) throw new Error("Work changed while the fleet epoch was being fenced; stale candidate submission blocked");
      work.invalidate("network-target candidate found; all fleet leases fenced before submitblock");
      const submission = await rpcClient.submitBlock(result.candidate.blockHex, work.template.workid ?? null);
      if (this.currentWork === work && this.generation === generation) {
        this.currentWork = null;
        this.generation = null;
      }
      return Object.freeze({
        submitted: true,
        accepted: submission.accepted,
        reason: submission.reason,
        blockHash: result.independent.blockHash,
        verification: result.independent
      });
    } finally {
      this.submitting = false;
    }
  }

  async stop(reason = "V3 orchestrator stopped") {
    const work = this.currentWork;
    const generation = this.generation;
    this.templateManager.stop(reason);
    this.currentWork = null;
    this.generation = null;
    if (!work || !Number.isSafeInteger(generation)) return false;
    return this.coordinatorClient.invalidateEpoch({ workId: work.workId, generation });
  }

  snapshot() {
    return Object.freeze({
      workId: this.currentWork?.workId ?? null,
      generation: this.generation,
      submitting: this.submitting,
      work: this.currentWork?.snapshot?.() ?? null,
      devices: this.scheduler.listDevices?.() ?? []
    });
  }
}
