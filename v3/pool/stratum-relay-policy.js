import { decodeHex, StratumProtocolError } from "../../stratum-core.js";

const MAX_FRAME_CHARS = 65536;

export function rewritePoolRelayRequest(raw, workerName) {
  if (typeof workerName !== "string" || !workerName.trim() || workerName.length > 128) {
    throw new StratumProtocolError("Server-assigned pool worker name is invalid");
  }
  if (typeof raw !== "string" || raw.length < 2 || raw.length > MAX_FRAME_CHARS ||
      raw.includes("\n") || raw.includes("\r")) {
    throw new StratumProtocolError("Pool relay accepts one bounded JSON-RPC request per WebSocket message");
  }
  let message;
  try { message = JSON.parse(raw); }
  catch { throw new StratumProtocolError("Pool relay request is not valid JSON"); }
  if (!message || typeof message !== "object" || Array.isArray(message) ||
      !Number.isSafeInteger(message.id) || message.id < 1 ||
      typeof message.method !== "string" || !Array.isArray(message.params)) {
    throw new StratumProtocolError("Pool relay request has an invalid JSON-RPC shape");
  }

  let params;
  switch (message.method) {
    case "mining.subscribe":
      if (message.params.length > 2 ||
          (message.params.length > 0 && typeof message.params[0] !== "string")) {
        throw new StratumProtocolError("Invalid mining.subscribe parameters");
      }
      params = message.params;
      break;
    case "mining.authorize":
      if (message.params.length !== 2) throw new StratumProtocolError("Invalid mining.authorize parameters");
      // The device cannot redirect shares to another payout address or pool worker.
      params = [workerName, "x"];
      break;
    case "mining.submit": {
      if (message.params.length !== 5 && message.params.length !== 6) {
        throw new StratumProtocolError("Invalid mining.submit parameters");
      }
      const [, jobId, extranonce2, ntime, nonce, versionBits] = message.params;
      if (typeof jobId !== "string" || !jobId || jobId.length > 256) {
        throw new StratumProtocolError("Invalid mining.submit job ID");
      }
      if (typeof extranonce2 !== "string" || extranonce2.length < 2 || extranonce2.length > 32) {
        throw new StratumProtocolError("Invalid mining.submit extranonce2");
      }
      decodeHex(extranonce2, "extranonce2");
      decodeHex(ntime, "nTime", 4);
      decodeHex(nonce, "nonce", 4);
      if (message.params.length === 6) decodeHex(versionBits, "version bits", 4);
      params = [workerName, jobId, extranonce2.toLowerCase(), ntime.toLowerCase(), nonce.toLowerCase()];
      if (message.params.length === 6) params.push(versionBits.toLowerCase());
      break;
    }
    case "mining.extranonce.subscribe":
      if (message.params.length !== 0) throw new StratumProtocolError("Invalid mining.extranonce.subscribe parameters");
      params = [];
      break;
    case "mining.suggest_difficulty":
      if (message.params.length !== 1 || typeof message.params[0] !== "number" ||
          !Number.isFinite(message.params[0]) || message.params[0] <= 0) {
        throw new StratumProtocolError("Invalid mining.suggest_difficulty parameters");
      }
      params = message.params;
      break;
    default:
      throw new StratumProtocolError("Stratum method is not allowed through the V3 pool relay");
  }
  return JSON.stringify({ id: message.id, method: message.method, params }) + "\n";
}

export function splitStratumFrames(buffer, chunk, maxFrameChars = MAX_FRAME_CHARS) {
  const combined = buffer + chunk;
  const frames = [];
  let start = 0;
  for (let i = 0; i < combined.length; i++) {
    if (combined.charCodeAt(i) !== 10) continue;
    let frame = combined.slice(start, i);
    if (frame.endsWith("\r")) frame = frame.slice(0, -1);
    if (frame.length > maxFrameChars) throw new StratumProtocolError("Upstream Stratum frame exceeds 64 KiB");
    if (frame.trim()) frames.push(frame + "\n");
    start = i + 1;
  }
  const remainder = combined.slice(start);
  if (remainder.length > maxFrameChars) throw new StratumProtocolError("Upstream Stratum frame exceeds 64 KiB");
  return { frames, remainder };
}

export function parseV3PoolWebSocketCredentials(header) {
  if (typeof header !== "string" || header.length > 1024) {
    throw new StratumProtocolError("V3 pool WebSocket authentication protocols are missing");
  }
  const protocols = header.split(",").map(value => value.trim()).filter(Boolean);
  if (!protocols.includes("mini-miner-v3")) {
    throw new StratumProtocolError("V3 pool WebSocket protocol negotiation is invalid");
  }
  const credentials = protocols.filter(value => value.startsWith("mini-miner-v3-auth."));
  if (credentials.length !== 1) {
    throw new StratumProtocolError("Exactly one V3 pool authentication protocol is required");
  }
  if (protocols.length !== 2) {
    throw new StratumProtocolError("V3 pool WebSocket protocol negotiation is invalid");
  }
  const match = /^mini-miner-v3-auth\.([0-9a-f-]{36})\.([0-9a-f]{64})$/i.exec(credentials[0]);
  if (!match) throw new StratumProtocolError("V3 pool WebSocket credential format is invalid");
  return Object.freeze({ deviceId: match[1], token: match[2], acceptedProtocol: "mini-miner-v3" });
}
export class PoolRelayFrameLimiter {
  constructor({ maxRequestsPerMinute = 120, maxPendingFrames = 64, windowMs = 60000 } = {}) {
    if (!Number.isSafeInteger(maxRequestsPerMinute) || maxRequestsPerMinute < 1 ||
        !Number.isSafeInteger(maxPendingFrames) || maxPendingFrames < 1 ||
        !Number.isSafeInteger(windowMs) || windowMs < 1000) {
      throw new RangeError("Invalid pool relay frame limiter configuration");
    }
    this.maxRequestsPerMinute = maxRequestsPerMinute;
    this.maxPendingFrames = maxPendingFrames;
    this.windowMs = windowMs;
    this.windowStartedAt = 0;
    this.requestCount = 0;
    this.pendingFrames = 0;
  }

  beginFrame(lineCount = 1, now = Date.now()) {
    if (!Number.isSafeInteger(lineCount) || lineCount < 1 || !Number.isFinite(now)) return false;
    if (now < this.windowStartedAt || now - this.windowStartedAt >= this.windowMs) {
      this.windowStartedAt = now;
      this.requestCount = 0;
    }
    if (this.pendingFrames >= this.maxPendingFrames ||
        this.requestCount + lineCount > this.maxRequestsPerMinute) return false;
    this.requestCount += lineCount;
    this.pendingFrames++;
    return true;
  }

  finishFrame() {
    if (this.pendingFrames > 0) this.pendingFrames--;
  }

  snapshot() {
    return Object.freeze({
      requestCount: this.requestCount,
      pendingFrames: this.pendingFrames,
      maxRequestsPerMinute: this.maxRequestsPerMinute,
      maxPendingFrames: this.maxPendingFrames
    });
  }
}

