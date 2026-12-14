import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = path.join(root, pathname === "/" ? "gpu-engine-selftest.html" : pathname.slice(1));
    const content = await readFile(file);
    const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".html") ? "text/html" : "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(content);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: ["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
  });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:" + address.port + "/gpu-engine-selftest.html");
  await page.waitForFunction(() => window.__GPU_TEST_RESULT__ !== undefined, null, { timeout: 45000 });
  const result = await page.evaluate(() => window.__GPU_TEST_RESULT__);
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.pass, true, "GPU SHA-256d engine failed the Bitcoin genesis vector");
} finally {
  await browser?.close();
  server.close();
}
