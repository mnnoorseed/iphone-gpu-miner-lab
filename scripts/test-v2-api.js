import assert from "node:assert/strict";

const base = process.env.V2_API_URL || "https://mini-miner-v2-api.noor-dood.workers.dev";
const health = await fetch(base + "/health", { cache: "no-store" });
assert.equal(health.status, 200, "V2 health endpoint must return HTTP 200");
const status = await health.json();
assert.equal(status.ok, true);
assert.equal(status.service, "mini-miner-v2-api");

for (const [path, method] of [
  ["/api/dashboard", "GET"],
  ["/api/config", "GET"],
  ["/api/device/ticket", "POST"]
]) {
  const response = await fetch(base + path, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : {},
    body: method === "POST" ? "{}" : undefined,
    cache: "no-store"
  });
  assert.equal(response.status, 401, path + " must reject unauthenticated requests");
}
console.log("V2 API smoke tests passed.");
