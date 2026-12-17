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
  ["/api/device/ticket", "POST"],
  ["/api/device/verify", "POST"],
  ["/api/device/revoke", "POST"]
]) {
  const response = await fetch(base + path, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : {},
    body: method === "POST" ? "{}" : undefined,
    cache: "no-store"
  });
  assert.equal(response.status, 401, path + " must reject unauthenticated requests");
}

const devicePage = await fetch(base + "/device", { cache: "no-store" });
assert.equal(devicePage.status, 200, "V2 device page must be served");
assert.match(devicePage.headers.get("content-type") || "", /text\/html/);
const pageText = await devicePage.text();
assert.match(pageText, /Verify device/);
for (const file of ["gpu-sha256d-engine.js", "stratum-ws-client.js", "stratum-core.js"]) {
  const url = "https://mnnoorseed.github.io/iphone-gpu-miner-lab/" + file;
  const moduleResponse = await fetch(url, { cache: "no-store" });
  assert.equal(moduleResponse.status, 200, file + " must be available from V1 static hosting");
  assert.match(moduleResponse.headers.get("content-type") || "", /javascript/i, file + " must have a JavaScript MIME type");
  const allowOrigin = moduleResponse.headers.get("access-control-allow-origin");
  assert.ok(allowOrigin === "*" || allowOrigin === base, file + " must allow cross-origin module import");
}
console.log("V2 API and device module smoke tests passed.");
