// Mini Miner V3 — per-device adaptive execution and lease planning.
// GPU dispatch size, durable nonce lease size, and total nonce space are distinct.
const MAX_NONCE_SPACE = 0x100000000;
const DEFAULTS = Object.freeze({
  targetDispatchMs: 180,
  minDispatchNonces: 256,
  maxDispatchNonces: 0x100000000,
  targetLeaseSeconds: 20,
  minLeaseNonces: 4096,
  maxLeaseNonces: 0x100000000,
  emaAlpha: 0.25
});
function finitePositive(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(label + " must be a finite positive number");
  }
  return value;
}
function safePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(label + " must be a positive safe integer");
  return value;
}
function safeNonNegativeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(label + " must be a non-negative safe integer");
  return value;
}

export class AdaptiveDeviceScheduler {
  constructor(options = {}) {
    this.options = Object.freeze({ ...DEFAULTS, ...options });
    if (!Number.isFinite(this.options.emaAlpha) || this.options.emaAlpha <= 0 || this.options.emaAlpha > 1) {
      throw new RangeError("emaAlpha must be in (0, 1]");
    }
    this.devices = new Map();
  }

  registerDevice(deviceId, capabilities = {}) {
    if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 128) {
      throw new TypeError("deviceId must be a non-empty string of at most 128 characters");
    }
    const backend = capabilities.backend ?? "webgl2";
    if (!["webgl2", "native-arm64", "cpu"].includes(backend)) throw new TypeError("Unsupported execution backend");
    const maxBatchSize = safePositiveInteger(capabilities.maxBatchSize ?? 65536, "maxBatchSize");
    const maxTextureSize = capabilities.maxTextureSize === undefined ? null : safePositiveInteger(capabilities.maxTextureSize, "maxTextureSize");
    const maxWorkgroupSize = capabilities.maxWorkgroupSize === undefined ? null : safePositiveInteger(capabilities.maxWorkgroupSize, "maxWorkgroupSize");
    const profile = {
      deviceId, backend, maxBatchSize: Math.min(maxBatchSize, MAX_NONCE_SPACE),
      maxTextureSize, maxWorkgroupSize,
      hardwareConcurrency: capabilities.hardwareConcurrency == null ? null : safePositiveInteger(capabilities.hardwareConcurrency, "hardwareConcurrency"),
      measuredHps: null, emaHps: null, thermalState: "unknown",
      throttleFactor: 1, samples: 0, updatedAt: Date.now(), enabled: true
    };
    this.devices.set(deviceId, profile);
    return this.snapshot(deviceId);
  }

  recordBenchmark(deviceId, sample = {}) {
    const profile = this.devices.get(deviceId);
    if (!profile) throw new Error("Device must be registered before benchmarking");
    const hashes = safePositiveInteger(sample.hashes, "hashes");
    const elapsedMs = finitePositive(sample.elapsedMs, "elapsedMs");
    const rawHps = hashes * 1000 / elapsedMs;
    const thermalState = sample.thermalState ?? "unknown";
    if (!["unknown", "nominal", "fair", "serious", "critical"].includes(thermalState)) {
      throw new TypeError("Invalid thermalState");
    }
    const thermalFactors = { unknown: 1, nominal: 1, fair: 0.82, serious: 0.55, critical: 0.25 };
    const adjustedHps = rawHps * thermalFactors[thermalState];
    profile.measuredHps = rawHps;
    profile.emaHps = profile.emaHps === null
      ? adjustedHps
      : this.options.emaAlpha * adjustedHps + (1 - this.options.emaAlpha) * profile.emaHps;
    profile.thermalState = thermalState;
    profile.throttleFactor = thermalFactors[thermalState];
    profile.samples++;
    profile.updatedAt = Date.now();
    return this.snapshot(deviceId);
  }

  setEnabled(deviceId, enabled) {
    const profile = this.devices.get(deviceId);
    if (!profile) throw new Error("Unknown device");
    profile.enabled = Boolean(enabled);
    return this.snapshot(deviceId);
  }

  planDispatch(deviceId, remainingNonces = MAX_NONCE_SPACE) {
    const p = this.devices.get(deviceId);
    if (!p) throw new Error("Unknown device");
    safeNonNegativeInteger(remainingNonces, "remainingNonces");
    if (remainingNonces === 0) return Object.freeze({ deviceId, backend: p.backend, batchSize: 0, targetDispatchMs: this.options.targetDispatchMs, estimatedDispatchMs: 0, measuredHps: p.measuredHps, sustainableHps: p.emaHps, thermalState: p.thermalState });
    const ceiling = Math.min(p.maxBatchSize, this.options.maxDispatchNonces, remainingNonces);
    const estimated = p.emaHps === null
      ? Math.min(ceiling, p.maxBatchSize)
      : Math.floor(p.emaHps * this.options.targetDispatchMs / 1000);
    const batchSize = Math.max(1, Math.min(ceiling,
      Math.max(Math.min(this.options.minDispatchNonces, ceiling), estimated)));
    return Object.freeze({
      deviceId, backend: p.backend, batchSize,
      targetDispatchMs: this.options.targetDispatchMs,
      estimatedDispatchMs: p.emaHps === null ? null : batchSize / p.emaHps * 1000,
      measuredHps: p.measuredHps, sustainableHps: p.emaHps,
      thermalState: p.thermalState
    });
  }

  planLease(deviceId, remainingNonces = MAX_NONCE_SPACE) {
    const p = this.devices.get(deviceId);
    if (!p) throw new Error("Unknown device");
    safeNonNegativeInteger(remainingNonces, "remainingNonces");
    if (remainingNonces === 0) return Object.freeze({ deviceId, batchSize: 0, reason: "nonce-space-exhausted" });
    if (!p.enabled) return Object.freeze({ deviceId, batchSize: 0, reason: "device-disabled" });
    const dispatch = this.planDispatch(deviceId, remainingNonces);
    const projected = p.emaHps === null
      ? this.options.minLeaseNonces
      : Math.ceil(p.emaHps * this.options.targetLeaseSeconds);
    const batchSize = Math.min(remainingNonces, this.options.maxLeaseNonces,
      Math.max(Math.min(this.options.minLeaseNonces, remainingNonces), projected));
    return Object.freeze({
      deviceId, workIdRequired: true, batchSize,
      dispatchBatchSize: dispatch.batchSize,
      estimatedLeaseSeconds: p.emaHps === null ? null : batchSize / p.emaHps,
      sustainableHps: p.emaHps, backend: p.backend
    });
  }

  planFleet(remainingNonces = MAX_NONCE_SPACE) {
    safeNonNegativeInteger(remainingNonces, "remainingNonces");
    if (remainingNonces === 0) return Object.freeze([]);
    const active = [...this.devices.values()].filter(p => p.enabled);
    if (active.length === 0) return Object.freeze([]);
    const weighted = active.map(p => ({ profile: p, weight: p.emaHps ?? 1 }));
    const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0);
    const quotas = weighted.map(item => {
      const exact = remainingNonces * item.weight / totalWeight;
      return { ...item, allocation: Math.floor(exact), remainder: exact - Math.floor(exact) };
    });
    let unallocated = remainingNonces - quotas.reduce((sum, item) => sum + item.allocation, 0);
    const priority = [...quotas].sort((a, b) => b.remainder - a.remainder || a.profile.deviceId.localeCompare(b.profile.deviceId));
    for (let i = 0; i < unallocated; i++) priority[i % priority.length].allocation++;
    const allocations = new Map(quotas.map(item => [item.profile.deviceId, item.allocation]));
    return Object.freeze(active.map(p => {
      const allocation = allocations.get(p.deviceId);
      const lease = this.planLease(p.deviceId, allocation);
      return Object.freeze({
        ...lease,
        fleetShare: allocation / remainingNonces,
        allocatedNonces: allocation
      });
    }));
  }

  snapshot(deviceId) {
    const p = this.devices.get(deviceId);
    if (!p) return null;
    return Object.freeze({ ...p });
  }

  listDevices() {
    return Object.freeze([...this.devices.keys()].map(id => this.snapshot(id)));
  }
}
