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
function decimalNumberToFraction(value) {
  const text = value.toString().toLowerCase();
  const match = /^([0-9]+)(?:\\.([0-9]+))?(?:e([+-]?[0-9]+))?$/.exec(text);
  if (!match) throw new RangeError("Difficulty cannot be represented as a decimal");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0) - fraction.length;
  let numerator = BigInt(match[1] + fraction);
  let denominator = 1n;
  if (exponent >= 0) numerator *= 10n ** BigInt(exponent);
  else denominator = 10n ** BigInt(-exponent);
  return { numerator, denominator };
}
export function targetHexFromDifficulty(difficulty) {
  if (typeof difficulty !== "number" || !Number.isFinite(difficulty) || difficulty <= 0) {
    throw new RangeError("Difficulty must be a positive finite number");
  }
  const { numerator, denominator } = decimalNumberToFraction(difficulty);
  let target = (DIFF1_TARGET * denominator) / numerator;
  const max = (1n << 256n) - 1n;
  if (target > max) target = max;
  if (target < 1n) target = 1n;
  return target.toString(16).padStart(64, "0");
}


export function reverseBytes(input) {
  return Uint8Array.from(input).reverse();
}
export function stratumU32ToLittleEndian(hex, label = "Stratum uint32") {
  return reverseBytes(decodeHex(hex, label, 4));
}
// Bitcoin Stratum V1 commonly sends prevhash with each 32-bit word byte-swapped.
// This converts that wire representation to the 32-byte block-header field.
export function stratumPrevhashToHeader(hex) {
  const bytes = decodeHex(hex, "Stratum previous hash", 32);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 4) {
    out[i] = bytes[i + 3]; out[i + 1] = bytes[i + 2];
    out[i + 2] = bytes[i + 1]; out[i + 3] = bytes[i];
  }
  return out;
}
export function concatBytes(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const array of arrays) { out.set(array, offset); offset += array.length; }
  return out;
}
export async function sha256dBytes(bytes, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new StratumProtocolError("Web Crypto SHA-256 is unavailable");
  const first = await subtle.digest("SHA-256", bytes);
  return new Uint8Array(await subtle.digest("SHA-256", first));
}
export async function buildBitcoinHeaderPrefix(job, extranonce1, extranonce2, options = {}) {
  const prevhashFormat = options.prevhashFormat ?? "stratum-word-swapped";
  const merkleBranchFormat = options.merkleBranchFormat ?? "internal-le";
  if (prevhashFormat !== "stratum-word-swapped") {
    throw new StratumProtocolError("Unsupported prevhash byte-order profile");
  }
  if (merkleBranchFormat !== "internal-le") {
    throw new StratumProtocolError("Unsupported merkle-branch byte-order profile");
  }
  const coinbase = concatBytes(
    decodeHex(job.coinbase1, "coinbase1"),
    decodeHex(extranonce1, "extranonce1"),
    decodeHex(extranonce2, "extranonce2"),
    decodeHex(job.coinbase2, "coinbase2")
  );
  // SHA-256d's raw 32-byte digest is the internal byte order used by Bitcoin's Merkle tree and header.
  let merkle = await sha256dBytes(coinbase);
  for (const branchHex of job.merkleBranches) {
    const branch = decodeHex(branchHex, "merkle branch", 32);
    merkle = await sha256dBytes(concatBytes(merkle, branch));
  }
  const prefix = concatBytes(
    stratumU32ToLittleEndian(job.version, "version"),
    stratumPrevhashToHeader(job.prevhash),
    merkle,
    stratumU32ToLittleEndian(job.ntime, "nTime"),
    stratumU32ToLittleEndian(job.nbits, "nBits")
  );
  if (prefix.length !== 76) throw new StratumProtocolError("Assembled Bitcoin header prefix is not 76 bytes");
  return prefix;
}
export function appendNonceLE(prefix, nonce) {
  if (!(prefix instanceof Uint8Array) || prefix.length !== 76) {
    throw new StratumProtocolError("Header prefix must be exactly 76 bytes");
  }
  if (!Number.isInteger(nonce) || nonce < 0 || nonce > 0xffffffff) {
    throw new RangeError("Nonce must be an unsigned 32-bit integer");
  }
  const header = new Uint8Array(80);
  header.set(prefix);
  new DataView(header.buffer).setUint32(76, nonce, true);
  return header;
}

export function compactBitsToTargetHex(bitsHex) {
  const bytes = decodeHex(bitsHex, "compact nBits", 4);
  const compact = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const exponent = compact >>> 24;
  const mantissa = compact & 0x007fffff;
  const negative = (compact & 0x00800000) !== 0;
  if (negative || mantissa === 0 || exponent === 0 || exponent > 34) {
    throw new StratumProtocolError("Invalid or negative compact target");
  }
  let target = BigInt(mantissa);
  if (exponent <= 3) target >>= 8n * BigInt(3 - exponent);
  else target <<= 8n * BigInt(exponent - 3);
  const max = (1n << 256n) - 1n;
  if (target <= 0n || target > max) throw new StratumProtocolError("Compact target exceeds 256-bit range");
  return target.toString(16).padStart(64, "0");
}
export function hashMeetsTarget(digestBytes, targetHex) {
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length !== 32) {
    throw new StratumProtocolError("SHA-256d digest must be 32 bytes");
  }
  if (typeof targetHex !== "string" || !/^[0-9a-f]{64}$/i.test(targetHex)) {
    throw new StratumProtocolError("Target must be a 32-byte big-endian hex integer");
  }
  const hashValue = BigInt("0x" + [...digestBytes].reverse().map(b => b.toString(16).padStart(2, "0")).join(""));
  return hashValue <= BigInt("0x" + targetHex);
}
