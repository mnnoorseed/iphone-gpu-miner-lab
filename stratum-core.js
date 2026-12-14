// Stratum V1 protocol primitives for the Mini Miner project.
// This module intentionally does not open sockets or assume a pool-specific header byte order.
export class StratumProtocolError extends Error {
  constructor(message) { super(message); this.name = "StratumProtocolError"; }
}
export function decodeHex(value, label = "hex value", expectedBytes = null) {
  if (typeof value !== "string" || value.length % 2 || !/^[0-9a-f]*$/i.test(value)) {
    throw new StratumProtocolError(label + " must be an even-length hexadecimal string");
  }
  if (expectedBytes !== null && value.length !== expectedBytes * 2) {
    throw new StratumProtocolError(label + " must contain exactly " + expectedBytes + " bytes");
  }
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function parseStratumMessage(raw) {
  let message;
  try { message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); }
  catch { throw new StratumProtocolError("Invalid JSON from Stratum server"); }
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new StratumProtocolError("Stratum message must be a JSON object");
  }
  if (Object.hasOwn(message, "method")) {
    if (typeof message.method !== "string" || !Array.isArray(message.params)) {
      throw new StratumProtocolError("Malformed Stratum notification");
    }
    return { kind: "notification", method: message.method, params: message.params };
  }
  if (Object.hasOwn(message, "id")) {
    return { kind: "response", id: message.id, result: message.result ?? null, error: message.error ?? null };
  }
  throw new StratumProtocolError("Unrecognized Stratum message shape");
}
export function parseDifficulty(params) {
  const value = params?.[0];
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new StratumProtocolError("mining.set_difficulty requires a positive finite number");
  }
  return value;
}
export function parseExtranonce(params) {
  if (!Array.isArray(params) || params.length !== 2) throw new StratumProtocolError("mining.set_extranonce expects two parameters");
  const extranonce1 = String(params[0] ?? "");
  decodeHex(extranonce1, "extranonce1");
  const extranonce2Size = params[1];
  if (!Number.isInteger(extranonce2Size) || extranonce2Size < 1 || extranonce2Size > 16) {
    throw new StratumProtocolError("Unsupported extranonce2 size");
  }
  return { extranonce1: extranonce1.toLowerCase(), extranonce2Size };
}
export function parseNotify(params) {
  if (!Array.isArray(params) || params.length < 9) throw new StratumProtocolError("mining.notify requires at least nine parameters");
  const [jobId, prevhash, coinbase1, coinbase2, branches, version, nbits, ntime, cleanJobs] = params;
  if (typeof jobId !== "string" || !jobId.length) throw new StratumProtocolError("Invalid job ID");
  decodeHex(prevhash, "previous block hash", 32);
  decodeHex(coinbase1, "coinbase1");
  decodeHex(coinbase2, "coinbase2");
  if (!Array.isArray(branches) || branches.length > 64) throw new StratumProtocolError("Invalid merkle branch list");
  branches.forEach((branch, i) => decodeHex(branch, "merkle branch " + i, 32));
  decodeHex(version, "version", 4);
  decodeHex(nbits, "nBits", 4);
  decodeHex(ntime, "nTime", 4);
  if (typeof cleanJobs !== "boolean") throw new StratumProtocolError("clean_jobs must be boolean");
  return {
    jobId, prevhash: prevhash.toLowerCase(), coinbase1: coinbase1.toLowerCase(),
    coinbase2: coinbase2.toLowerCase(), merkleBranches: branches.map(x => x.toLowerCase()),
    version: version.toLowerCase(), nbits: nbits.toLowerCase(), ntime: ntime.toLowerCase(), cleanJobs
  };
}
export function createSubmitRequest(id, workerName, jobId, extranonce2, ntime, nonce, versionBits = null) {
  for (const [name, value, bytes] of [
    ["extranonce2", extranonce2, null], ["nTime", ntime, 4], ["nonce", nonce, 4]
  ]) decodeHex(value, name, bytes);
  if (typeof workerName !== "string" || !workerName.trim()) throw new StratumProtocolError("Worker name is required");
  if (typeof jobId !== "string" || !jobId) throw new StratumProtocolError("Job ID is required");
  const params = [workerName, jobId, extranonce2.toLowerCase(), ntime.toLowerCase(), nonce.toLowerCase()];
  if (versionBits !== null) { decodeHex(versionBits, "version bits", 4); params.push(versionBits.toLowerCase()); }
  return { id, method: "mining.submit", params };
}
export function serializeRequest(request) { return JSON.stringify(request) + "\n"; }
export class NonceAllocator {
  constructor(start = 0, endExclusive = 0x100000000) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive) || start < 0 || endExclusive > 0x100000000 || endExclusive <= start) {
      throw new RangeError("Nonce range must be within [0, 2^32) and non-empty");
    }
    this.next = start; this.endExclusive = endExclusive;
  }
  allocate(count) {
    if (!Number.isSafeInteger(count) || count < 1) throw new RangeError("Nonce batch size must be a positive integer");
    if (this.next >= this.endExclusive) return null;
    const start = this.next, size = Math.min(count, this.endExclusive - start);
    this.next += size;
    return { start: start >>> 0, count: size, endExclusive: this.next };
  }
  reset(start = 0, endExclusive = 0x100000000) {
    const fresh = new NonceAllocator(start, endExclusive);
    this.next = fresh.next; this.endExclusive = fresh.endExclusive;
  }
}
const DIFF1_TARGET = 0xffffn << (8n * (0x1dn - 3n));
export function targetHexFromDifficulty(difficulty) {
  if (typeof difficulty !== "number" || !Number.isFinite(difficulty) || difficulty <= 0) {
    throw new RangeError("Difficulty must be a positive finite number");
  }
  const scaled = BigInt(Math.max(1, Math.floor(difficulty * 1_000_000_000)));
  let target = (DIFF1_TARGET * 1_000_000_000n) / scaled;
  const max = (1n << 256n) - 1n;
  if (target > max) target = max;
  return target.toString(16).padStart(64, "0");
}
