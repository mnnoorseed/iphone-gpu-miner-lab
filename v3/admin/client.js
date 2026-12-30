const $ = id => document.getElementById(id);
let ownerSessionToken = "";
const API = "https://mini-miner-v3-worker.noor-dood.workers.dev";
let lastCredential = "";
let lastPoolStatus = null;

function connection() {
  if (!ownerSessionToken) throw new Error("Sign in with your owner email and password first.");
  return { api: API, token: ownerSessionToken };
}
async function request(path, { method, body } = {}) {
  const { api, token } = connection();
  const verb = method || (body === undefined ? "GET" : "POST");
  const headers = { authorization: "Bearer " + token };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(api + path, {
    method: verb, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store"
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("Worker returned invalid JSON (HTTP " + response.status + ")."); }
  if (!response.ok || payload?.ok === false) {
    throw new Error(payload?.error || payload?.message || "Request failed (HTTP " + response.status + ").");
  }
  return payload;
}
function setConnection(ok, message) {
  $("connectionDot").className = "dot " + (ok ? "good" : "bad");
  $("connectionText").textContent = message;
}
function show(id, value) {
  $(id).textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
function number(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toLocaleString() : "—";
}
function date(value) {
  if (!value) return "No share recorded";
  const parsed = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* Use the Safari fallback below. */ }
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.left = "-9999px";
  field.style.top = "0";
  field.style.opacity = "0";
  document.body.append(field);
  field.focus();
  field.select();
  field.setSelectionRange(0, field.value.length);
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { copied = false; }
  field.remove();
  if (!copied) {
    window.prompt("Copy this device ID:", text);
    return false;
  }
  return true;
}
async function revokeDevice(deviceId, button) {
  if (!deviceId) throw new Error("This device has no valid ID.");
  if (!confirm("Revoke device " + deviceId + "? It will immediately lose permission to authenticate.")) return;
  const original = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "Revoking…"; }
  try {
    const result = await request("/api/v3/admin/devices/revoke", { method: "POST", body: { deviceId } });
    if (!result.revoked) throw new Error("No active device was revoked. It may already be revoked or the ID may be incorrect.");
    show("revokeResult", { ok: true, revoked: true, deviceId });
    if ($("revokeId")) $("revokeId").value = "";
    if ($("credentialBox") && $("credentialBox").hidden === false) {
      lastCredential = "";
      $("credentialBox").hidden = true;
      $("credentialValue").textContent = "";
    }
    await refreshDevices();
    return result;
  } finally {
    if (button) { button.disabled = false; button.textContent = original || "Revoke"; }
  }
}
function renderDeviceList(devices) {
  const list = $("deviceList");
  list.replaceChildren();
  if (!devices.length) {
    list.append(node("div", "empty", "No approved devices yet. Use Add a device to approve the first miner."));
  } else {
    for (const device of devices) {
      const card = node("article", "device-card");
      const top = node("div", "device-top");
      const identityWrap = node("div", "device-identity");
      identityWrap.append(node("div", "device-meta", "DEVICE ID"));
      identityWrap.append(node("div", "device-id", device.deviceId || "Unknown device"));
      const approved = node("span", "status-pill", "Approved");
      const relay = node("span", "status-pill " + (device.active ? "" : "off"), device.active ? "Relay connected" : "Relay offline");
      const states = node("div", "device-states");
      states.append(approved, relay);
      top.append(identityWrap, states);
      const stats = device.shareStats || {};
      const meta = node("div", "device-meta",
        "Owner: " + (device.ownerId || "—") +
        " · Approved: " + date(device.createdAt) +
        " · Last seen: " + date(device.lastSeenAt) +
        " · Accepted " + number(stats.accepted) +
        " · Rejected " + number(stats.rejected) +
        " · Pending " + number(stats.pending) +
        " · Unknown " + number(stats.unknown) +
        "\\nLast share: " + date(stats.lastShareAt) +
        (device.error ? "\\nRelay note: " + device.error : ""));
      const actions = node("div", "inline-actions");
      const copyButton = node("button", "btn secondary small", "Copy Device ID");
      copyButton.type = "button";
      copyButton.addEventListener("click", async () => {
        const id = device.deviceId || "";
        if (!id) { show("revokeResult", { ok: false, error: "Device ID is missing." }); return; }
        const original = "Copy Device ID";
        copyButton.disabled = true;
        try {
          const copied = await copyText(id);
          copyButton.textContent = copied ? "Copied" : "Select ID to copy";
          if (!copied) show("revokeResult", { ok: true, message: "If the copy prompt did not appear, select the device ID shown on the card and copy it manually.", deviceId: id });
        } catch (error) {
          show("revokeResult", { ok: false, error: error.message, deviceId: id });
        } finally {
          setTimeout(() => { copyButton.textContent = original; copyButton.disabled = false; }, 1800);
        }
      });
      const revokeButton = node("button", "btn danger small", "Revoke");
      revokeButton.type = "button";
      revokeButton.addEventListener("click", async () => {
        try { await revokeDevice(device.deviceId, revokeButton); }
        catch (error) { show("revokeResult", { ok: false, error: error.message, deviceId: device.deviceId }); }
      });
      actions.append(copyButton, revokeButton);
      card.append(top, meta, actions);
      list.append(card);
    }
  }
}
function renderPool(payload) {
  lastPoolStatus = payload;
  const devices = Array.isArray(payload.devices) ? payload.devices : [];
  $("metricDevices").textContent = number(payload.deviceCount ?? devices.length);
  $("metricRelays").textContent = number(payload.activeRelayCount ?? devices.filter(d => d.active).length);
  $("metricAccepted").textContent = number(payload.acceptedShares);
  $("metricPending").textContent = number(payload.pendingShares);
  $("fleetCount").textContent = (payload.deviceCount ?? devices.length) + " / 100";
  // Device inventory is sourced only from the authenticated D1 inventory endpoint.
  // Pool/relay status may contain worker telemetry without canonical device IDs;
  // never let this concurrent refresh overwrite the authoritative device cards.
  show("poolResult", payload);
}
async function withButton(id, task) {
  const button = $(id);
  button.disabled = true;
  const original = button.textContent;
  button.textContent = "Working…";
  try { return await task(); }
  catch (error) {
    setConnection(false, "Needs attention");
    show("connectionResult", { ok: false, error: error.message });
    throw error;
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}
async function refreshPool() {
  const result = await request("/api/v3/admin/pool/status");
  renderPool(result);
  setConnection(true, "Connected");
  setConnection(true, "Owner signed in");
  return result;
}
async function refreshDevices() {
  const result = await request("/api/v3/admin/devices");
  renderDeviceList(Array.isArray(result.devices) ? result.devices : []);
  $("fleetCount").textContent = (result.deviceCount ?? result.devices?.length ?? 0) + " / 100";
  return result;
}
async function refreshWork() {
  const result = await request("/api/v3/admin/work/status");
  show("workResult", result);
  return result;
}
async function refreshAll() {
  const results = await Promise.allSettled([refreshPool(), refreshDevices(), refreshWork()]);
  const failed = results.filter(item => item.status === "rejected");
  if (failed.length === results.length) throw failed[0].reason;
  if (failed.length) show("connectionResult", { ok: true, warning: "Connected, but one dashboard section could not refresh.", detail: failed[0].reason.message });
  return results;
}

$("loginForm").addEventListener("submit", async event => {
  event.preventDefault();
  const button = $("loginButton");
  button.disabled = true;
  button.textContent = "Signing in…";
  try {
    const response = await fetch(API + "/api/v3/admin/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: $("ownerEmail").value.trim(), password: $("ownerPassword").value }),
      cache: "no-store"
    });
    const payload = await response.json();
    if (!response.ok || !payload?.ok || !payload.token) throw new Error(payload?.error || "Sign in failed.");
    ownerSessionToken = payload.token;
    $("ownerPassword").value = "";
    $("loginPanel").hidden = true;
    $("dashboard").hidden = false;
    $("refreshAll").hidden = false;
    $("logout").hidden = false;
    setConnection(true, "Owner signed in");
    show("connectionResult", { ok: true, expiresAt: new Date(payload.expiresAt).toISOString() });
    await refreshAll().catch(error => {
      show("connectionResult", { ok: true, warning: "Signed in, but dashboard data could not fully refresh.", detail: error.message });
    });
  } catch (error) {
    ownerSessionToken = "";
    $("loginPanel").hidden = false;
    $("dashboard").hidden = true;
    setConnection(false, "Sign in failed");
    show("connectionResult", { ok: false, error: error.message });
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
});
$("logout").addEventListener("click", () => {
  ownerSessionToken = "";
  lastCredential = "";
  $("credentialBox").hidden = true;
  $("dashboard").hidden = true;
  $("loginPanel").hidden = false;
  $("refreshAll").hidden = true;
  $("logout").hidden = true;
  $("ownerPassword").value = "";
  setConnection(false, "Signed out");
  show("connectionResult", "Sign in to access the owner dashboard.");
});
$("refreshAll").addEventListener("click", async () => {
  await withButton("refreshAll", refreshAll).catch(() => {});
});
$("poolStatus").addEventListener("click", async () => {
  await withButton("poolStatus", refreshPool).catch(error => show("poolResult", { ok: false, error: error.message }));
});
$("poolDiagnostic").addEventListener("click", async () => {
  await withButton("poolDiagnostic", async () => {
    const result = await request("/api/v3/admin/pool/diagnostic");
    show("diagnosticResult", result);
    return result;
  }).catch(error => show("diagnosticResult", { ok: false, error: error.message }));
});
$("status").addEventListener("click", async () => {
  await withButton("status", refreshWork).catch(error => show("workResult", { ok: false, error: error.message }));
});
$("start").addEventListener("click", async () => {
  if (!confirm("Start the Bitcoin Core template watcher? Confirm that mainnet RPC and payout configuration are correct.")) return;
  await withButton("start", async () => {
    const result = await request("/api/v3/admin/work/start", { method: "POST", body: {} });
    show("workResult", result);
    return result;
  }).catch(error => show("workResult", { ok: false, error: error.message }));
});
$("stop").addEventListener("click", async () => {
  if (!confirm("Stop the Bitcoin Core watcher and invalidate its active work?")) return;
  await withButton("stop", async () => {
    const result = await request("/api/v3/admin/work/stop", { method: "POST", body: {} });
    show("workResult", result);
    return result;
  }).catch(error => show("workResult", { ok: false, error: error.message }));
});
$("create").addEventListener("click", async () => {
  await withButton("create", async () => {
    const ownerId = $("owner").value.trim();
    if (!ownerId) throw new Error("Enter an Owner ID first.");
    const result = await request("/api/v3/admin/devices", { method: "POST", body: { ownerId } });
    if (!result.device?.deviceId || !result.credential) throw new Error("Provisioning response was incomplete. Check Worker logs before retrying.");
    $("revokeId").value = result.device.deviceId;
    lastCredential = result.credential;
    $("credentialValue").textContent = lastCredential;
    $("credentialBox").hidden = false;
    show("deviceResult", { ok: true, device: result.device, credential: "Shown separately once below." });
    $("credentialBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
    try { await refreshPool(); } catch { /* Provisioning succeeded; refresh can be retried separately. */ }
    return result;
  }).catch(error => show("deviceResult", { ok: false, error: error.message }));
});
$("copyCredential").addEventListener("click", async () => {
  if (!lastCredential) return;
  const button = $("copyCredential");
  try {
    await navigator.clipboard.writeText(lastCredential);
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = "Copy credential"; }, 1800);
  } catch {
    show("deviceResult", { ok: false, error: "Clipboard access was blocked. Select and copy the credential manually." });
  }
});
$("revoke").addEventListener("click", async () => {
  const deviceId = $("revokeId").value.trim();
  if (!deviceId) { show("revokeResult", { ok: false, error: "Enter a Device ID first." }); return; }
  await withButton("revoke", () => revokeDevice(deviceId, $("revoke"))).catch(error => show("revokeResult", { ok: false, error: error.message }));
});
$("jumpProvision").addEventListener("click", () => {
  $("provision").scrollIntoView({ behavior: "smooth", block: "center" });
  $("owner").focus();
});
$("jumpPool").addEventListener("click", () => $("pool").scrollIntoView({ behavior: "smooth", block: "start" }));
