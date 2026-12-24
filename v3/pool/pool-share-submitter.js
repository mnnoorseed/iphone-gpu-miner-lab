// One-shot V3 pool share submission guard.
// A timeout or disconnect after send is ambiguous: never automatically resubmit it.
export class PoolShareSubmitter {
  constructor({ client, workerName } = {}) {
    if (!client || typeof client.submit !== "function") throw new TypeError("A Stratum submit client is required");
    if (typeof workerName !== "string" || !workerName.trim()) throw new TypeError("workerName is required");
    this.client = client;
    this.workerName = workerName.trim();
    this.records = new Map();
  }

  async submit(share) {
    const required = ["jobId", "extranonce2", "ntime", "nonce"];
    for (const key of required) {
      if (typeof share?.[key] !== "string" || !share[key]) throw new TypeError(key + " is required");
    }
    const key = [share.jobGeneration, share.jobId, share.extranonce2, share.ntime, share.nonce].join(":");
    const previous = this.records.get(key);
    if (previous) return Object.freeze({ ...previous, duplicateAttempt: true });

    const record = {
      key, status: "submitting", requestId: null, accepted: null,
      error: null, submittedAt: Date.now(), duplicateAttempt: false
    };
    this.records.set(key, record);
    try {
      const result = await this.client.submit(
        undefined, this.workerName, share.jobId, share.extranonce2, share.ntime, share.nonce,
        share.versionBits ?? null
      );
      record.status = result === true ? "accepted" : "rejected";
      record.accepted = result === true;
      return Object.freeze({ ...record });
    } catch (error) {
      // A transport error cannot prove whether the pool processed the share.
      record.status = "unknown";
      record.accepted = null;
      record.error = error instanceof Error ? error.message : String(error);
      return Object.freeze({ ...record });
    }
  }

  get(share) {
    const key = [share.jobGeneration, share.jobId, share.extranonce2, share.ntime, share.nonce].join(":");
    const record = this.records.get(key);
    return record ? Object.freeze({ ...record }) : null;
  }

  snapshot() {
    const counts = { submitting: 0, accepted: 0, rejected: 0, unknown: 0 };
    for (const record of this.records.values()) counts[record.status]++;
    return Object.freeze({ total: this.records.size, ...counts });
  }
}
