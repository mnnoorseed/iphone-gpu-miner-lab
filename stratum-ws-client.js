import { parseStratumMessage, createSubmitRequest, StratumProtocolError } from "./stratum-core.js";

// Browser WebSocket transport. Standard Stratum TCP endpoints cannot be used directly
// from Safari; the selected pool must explicitly offer secure WebSocket (WSS) access.
export class StratumWebSocketClient {
  constructor({ url, onNotification = () => {}, onState = () => {}, requestTimeoutMs = 15000, connectionTimeoutMs = requestTimeoutMs, WebSocketImpl = globalThis.WebSocket }) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new StratumProtocolError("A valid WSS pool URL is required"); }
    if (parsed.protocol !== "wss:") throw new StratumProtocolError("Only secure WebSocket (wss://) pool endpoints are accepted");
    if (typeof WebSocketImpl !== "function") throw new StratumProtocolError("WebSocket is unavailable in this browser");
    this.url = parsed.href;
    this.WebSocketImpl = WebSocketImpl;
    this.onNotification = onNotification;
    this.onState = onState;
    this.requestTimeoutMs = requestTimeoutMs;
    if (!Number.isSafeInteger(connectionTimeoutMs) || connectionTimeoutMs < requestTimeoutMs || connectionTimeoutMs > 120000) throw new RangeError("connectionTimeoutMs must be between requestTimeoutMs and 120000");
    this.connectionTimeoutMs = connectionTimeoutMs;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
  }
  connect() {
    if (this.socket && this.socket.readyState === this.WebSocketImpl.OPEN) return Promise.resolve();
    if (this.socket && this.socket.readyState === this.WebSocketImpl.CONNECTING) {
      return new Promise((resolve, reject) => {
        const poll = () => this.socket?.readyState === this.WebSocketImpl.OPEN ? resolve() :
          this.socket?.readyState === this.WebSocketImpl.CLOSED ? reject(new Error("WebSocket connection closed")) : setTimeout(poll, 50);
        poll();
      });
    }
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(this.url);
      this.socket = ws;
      let settled = false;
      const connectTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.onState("error");
        try { ws.close(); } catch {}
        reject(new Error("WebSocket connection timed out"));
      }, this.connectionTimeoutMs);
      this.onState("connecting");
      ws.addEventListener("open", () => {
        clearTimeout(connectTimer);
        this.onState("connected");
        if (!settled) { settled = true; resolve(); }
      });
      ws.addEventListener("message", event => this.#handleMessage(event.data));
      ws.addEventListener("error", () => {
        clearTimeout(connectTimer);
        this.onState("error");
        if (!settled) { settled = true; reject(new Error("WebSocket connection failed")); }
      });
      ws.addEventListener("close", event => {
        clearTimeout(connectTimer);
        this.onState("disconnected", { code: event.code, reason: event.reason, wasClean: event.wasClean });
        this.#rejectAll(new Error("WebSocket connection closed"));
        if (!settled) { settled = true; reject(new Error("WebSocket closed before opening")); }
      });
    });
  }
  #handleMessage(raw) {
    const payloads = typeof raw === "string" ? raw.split(/\r?\n/).filter(line => line.trim()) : [raw];
    for (const payload of payloads) {
      let message;
      try { message = parseStratumMessage(payload); }
      catch (error) { this.onState("protocol-error"); this.onNotification({ type: "protocol-error", error }); continue; }
      if (message.kind === "notification") {
        this.onNotification({ type: "notification", method: message.method, params: message.params });
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) { this.onNotification({ type: "unmatched-response", message }); continue; }
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error("Stratum error: " + JSON.stringify(message.error)));
      else pending.resolve(message.result);
    }
  }
  request(method, params = []) {
    if (!this.socket || this.socket.readyState !== this.WebSocketImpl.OPEN) return Promise.reject(new Error("Pool socket is not connected"));
    if (typeof method !== "string" || !method || !Array.isArray(params)) return Promise.reject(new StratumProtocolError("Invalid JSON-RPC request"));
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Pool request timed out: " + method));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.send(payload); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  subscribe(agent = "mini-miner/0.1") { return this.request("mining.subscribe", [agent]); }
  authorize(workerName, password = "x") {
    if (typeof workerName !== "string" || !workerName.trim()) return Promise.reject(new StratumProtocolError("Pool worker name is required"));
    return this.request("mining.authorize", [workerName, password]);
  }
  suggestDifficulty(difficulty = 1) {
    if (typeof difficulty !== "number" || !Number.isFinite(difficulty) || difficulty <= 0) {
      return Promise.reject(new StratumProtocolError("Suggested share difficulty must be a positive finite number"));
    }
    return this.request("mining.suggest_difficulty", [difficulty]);
  }
  submit(id, workerName, jobId, extranonce2, ntime, nonce, versionBits = null) {
    const request = createSubmitRequest(id, workerName, jobId, extranonce2, ntime, nonce, versionBits);
    return this.request(request.method, request.params);
  }
  #rejectAll(error) {
    for (const [id, pending] of this.pending) { clearTimeout(pending.timer); pending.reject(error); this.pending.delete(id); }
  }
  close() {
    this.#rejectAll(new Error("Client closed"));
    if (this.socket && this.socket.readyState < this.WebSocketImpl.CLOSING) this.socket.close(1000, "Client closed");
    this.socket = null;
  }
}
