// One-shot V3 pool share submission guard.
// A timeout or disconnect after send is ambiguous: never automatically resubmit it.
import { decodeHex } from "../../stratum-core.js";

export class PoolShareSubmitter {
  constructor({ client, workerName, maxRecords = 10000 } = {}) {
    if (!client || typeof client.submit !== "function") throw new TypeError("A Stratum submit client is required");
    if (typeof workerName !== "string" || !workerName.trim()) throw new TypeError("workerName is required");
    if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 100000) {
      throw new RangeError("maxRecords must be an integer between 1 and 100000");
    }
    this.client = client;
    this.workerName = workerName.trim();
    this.maxRecords = maxRecords;
    this.records = new Map();
  }

  #key(share) {
    if (!Number.isSafeInteger(share?.jobGeneration) || share.jobGeneration < 0) {
      throw new TypeError("jobGeneration must be a non-negative safe integer");
    }
    if (typeof share.jobId !== "string" || !share.jobId || share.jobId.length > 256) {
      throw new TypeError("jobId must be a non-empty string of at most 256 characters");
    }
    if (typeof share.extranonce2 !== "string" || share.extranonce2.length < 2 || share.extranonce2.length > 32) {
      throw new TypeError("extranonce2 must contain between 1 and 16 bytes");
    }
    decodeHex(share.extranonce2, "extranonce2");
    decodeHex(share.ntime, "nTime", 4);
    decodeHex(share.nonce, "nonce", 4);
    if (share.versionBits !== undefined && share.versionBits !== null) {
      decodeHex(share.versionBits, "version bits", 4);
    }
    // JSON tuple encoding avoids delimiter collisions in opaque pool job IDs.
    return JSON.stringify([share.jobGeneration, share.jobId, share.extranonce2.toLowerCase(),
      share.ntime.toLowerCase(), share.nonce.toLowerCase(),
      share.versionBits == null ? null : share.versionBits.toLowerCase()]);
  }

  async submit(share) {
    const key = this.#key(share);
    const previous = this.records.get(key);
    if (previous) return Object.freeze({ ...previous, duplicateAttempt: true });

    // Never evict records: forgetting an ambiguous submission could permit a duplicate send.
    if (this.records.size >= this.maxRecords) {
      throw new Error("Pool submission ledger is full; refusing new shares until the session is safely rotated");
    }

    const record = {
      key, status: "submitting", requestId: null, accepted: null,
      error: null, submittedAt: Date.now(), duplicateAttempt: false
    };
    this.records.set(key, record);
    try {
      const result = await this.client.submit(
        undefined, this.workerName, share.jobId, share.extranonce2.toLowerCase(),
        share.ntime.toLowerCase(), share.nonce.toLowerCase(), share.versionBits ?? null
      );
      if (result === true) {
        record.status = "accepted";
        record.accepted = true;
      } else if (result === false) {
        record.status = "rejected";
        record.accepted = false;
      } else {
        // A malformed/non-boolean response is not proof of pool rejection.
        record.status = "unknown";
        record.accepted = null;
        record.error = "Pool returned a non-boolean mining.submit result";
      }
      return Object.freeze({ ...record });
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
      if (error?.poolRejected === true) {
        // An explicit Stratum JSON-RPC error is a confirmed pool rejection.
        record.status = "rejected";
        record.accepted = false;
      } else {
        // A timeout or transport error cannot prove whether the pool processed the share.
        record.status = "unknown";
        record.accepted = null;
      }
      return Object.freeze({ ...record });
    }
  }

  get(share) {
    const key = this.#key(share);
    const record = this.records.get(key);
    return record ? Object.freeze({ ...record }) : null;
  }

  snapshot() {
    const counts = { submitting: 0, accepted: 0, rejected: 0, unknown: 0 };
    for (const record of this.records.values()) counts[record.status]++;
    return Object.freeze({ total: this.records.size, maxRecords: this.maxRecords, ...counts });
  }
}
