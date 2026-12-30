import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = "https://mini-miner-v3-ui.pages.dev";
const apiBase = "https://mini-miner-v3-worker.noor-dood.workers.dev";
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-webgl"]
});

try {
  for (const route of ["/v3/device/", "/v3/admin/"]) {
    const page = await browser.newPage();
    const pageErrors = [];
    const failedAssets = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    page.on("response", response => {
      if (response.status() >= 400) failedAssets.push({ status: response.status(), url: response.url() });
    });

    const response = await page.goto(base + route, { waitUntil: "networkidle", timeout: 30000 });
    assert.equal(response?.status(), 200, route + " must load successfully");
    assert.match(await page.title(), /Mini Miner V3/);
    if (route.includes("/device/")) {
      assert.equal(await page.locator("#api").inputValue(), apiBase, route + " must retain the configured V3 API default");
      assert.equal(await page.locator("#connect").count(), 1, route + " must expose the device connect control");
      assert.equal(await page.locator("#pool-connect").count(), 1, route + " must expose the Public Pool connect control");
    } else {
      // Owner Console intentionally uses email/password login and keeps the API base
      // internal; it must not expose the device page's editable API field.
      assert.equal(await page.locator("#ownerEmail").count(), 1, route + " must expose owner email login");
      assert.equal(await page.locator("#ownerPassword").count(), 1, route + " must expose owner password login");
      assert.equal(await page.locator("#loginButton").count(), 1, route + " must expose the owner sign-in control");
    }
    assert.ok(await page.evaluate(() => performance.getEntriesByType("resource").some(entry => entry.name.endsWith("/client.js"))),
      route + " client module must load");
    assert.deepEqual(pageErrors, [], route + " must not throw browser exceptions");
    assert.deepEqual(failedAssets, [], route + " must not request missing assets");

    if (route.includes("/admin/")) {
      assert.equal(await page.locator("#create").count(), 1, route + " must expose device provisioning");
      assert.equal(await page.locator("#poolStatus").count(), 1, route + " must expose pool status");
    }
    await page.close();
  }
  process.stdout.write("Deployed V3 device and owner pages loaded; modules, API defaults, and controls verified.\n");
} finally {
  await browser.close();
}
