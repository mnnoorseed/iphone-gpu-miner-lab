// Public Pool identifies a device with the payout address plus a dot-separated worker name.
// Keep worker names simple and portable across Stratum clients and the pool dashboard.
export function buildPoolWorkerUsername(address, workerName) {
  if (typeof address !== "string" || !address.trim()) throw new TypeError("Bitcoin payout address is required");
  const normalizedAddress = address.trim();
  if (/\\s|\\./.test(normalizedAddress)) throw new TypeError("Bitcoin payout address must not contain whitespace or a worker-name separator");
  if (typeof workerName !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(workerName.trim())) {
    throw new TypeError("Worker name must contain 1–32 letters, numbers, hyphens or underscores");
  }
  return normalizedAddress + "." + workerName.trim();
}
