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
  const selfTestErrors = [];
  page.on("pageerror", error => selfTestErrors.push(error.message));
  await page.goto("http://127.0.0.1:" + address.port + "/gpu-engine-selftest.html");
  await page.waitForFunction(() => window.__GPU_TEST_RESULT__ !== undefined, null, { timeout: 45000 });
  const result = await page.evaluate(() => window.__GPU_TEST_RESULT__);
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.pass, true, "GPU SHA-256d engine failed the Bitcoin genesis vector");
  assert.deepEqual(selfTestErrors, [], "GPU self-test page raised browser runtime errors");
  await page.close(); // Release the first WebGL context before the next GPU test.

  const v3Page = await browser.newPage();
  const v3Errors = [];
  v3Page.on("pageerror", error => v3Errors.push(error.message));
  await v3Page.goto("http://127.0.0.1:" + address.port + "/v3/deep-core/gpu-selftest.html");
  await v3Page.waitForFunction(() => window.__V3_GPU_TEST_RESULT__ !== undefined, null, { timeout: 45000 });
  const v3Result = await v3Page.evaluate(() => window.__V3_GPU_TEST_RESULT__);
  console.log("V3 GPU midstate self-test:", JSON.stringify(v3Result, null, 2));
  assert.equal(v3Result.pass, true, "V3 midstate GPU engine failed the Bitcoin genesis vector, target-boundary checks, or expanded-batch validation");
  assert.equal(v3Result.largeBatchSupported, true, "V3 GPU engine still enforces a fixed 65,536-nonce ceiling");
  assert.ok(v3Result.largeBatchCount > 65536, "V3 expanded GPU batch did not exceed 65,536 nonces");
  assert.deepEqual(v3Errors, [], "V3 GPU self-test page raised browser runtime errors");
  await v3Page.close(); // Release V3 context before existing GPU lab/console tests.

  const devicePage = await browser.newPage();
  const deviceErrors = [];
  const deviceApiCalls = [];
  devicePage.on("pageerror", error => deviceErrors.push(error.message));
  await devicePage.route("https://mock-v3.invalid/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const origin = "http://127.0.0.1:" + address.port;
    const headers = {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, x-mini-miner-device",
      "content-type": "application/json"
    };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { ...headers, "access-control-max-age": "600" } });
      return;
    }
    const body = request.postDataJSON?.() ?? null;
    deviceApiCalls.push({ method: request.method(), path: url.pathname, body, device: request.headers()["x-mini-miner-device"] });
    let payload;
    if (url.pathname === "/api/v3/device/work" && request.method() === "GET") {
      payload = { ok: true, work: {
        workId: "a".repeat(64), generation: 1, height: 1, bits: "1d00ffff",
        target: "00000000ffff0000000000000000000000000000000000000000000000000000",
        headerPrefix: "01000000" + "00".repeat(32) +
          "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a" +
          "29ab5f49ffff001d",
        remainingNonces: 100
      } };
    } else if (url.pathname === "/api/v3/device/profile") {
      payload = { ok: true };
    } else if (url.pathname === "/api/v3/device/lease") {
      const nonce = 0x7c2bac1d;
      payload = { ok: true, lease: {
        leaseId: "browser-genesis-lease", workId: body.workId, generation: body.generation,
        owner: "browser-device", startNonce: nonce, endExclusive: nonce + 1,
        batchSize: 1, issuedAt: 1
      }, plan: { dispatchBatchSize: 1 } };
    } else if (url.pathname === "/api/v3/device/candidate") {
      payload = { ok: true, submitted: true, accepted: true, blockHash: "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f" };
    } else {
      payload = { ok: false, error: "unexpected device API route" };
      await route.fulfill({ status: 404, headers, body: JSON.stringify(payload) });
      return;
    }
    await route.fulfill({ status: 200, headers, body: JSON.stringify(payload) });
  });
  await devicePage.addInitScript(() => {
    window.__poolWsConnections = []; window.__poolSubmits = [];
    class MockPoolWebSocket extends EventTarget {
      static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
      constructor(url, protocols) {
        super(); this.url = url; this.protocols = protocols; this.readyState = MockPoolWebSocket.CONNECTING;
        window.__poolWsConnections.push({ url, protocols });
        queueMicrotask(() => { this.readyState = MockPoolWebSocket.OPEN; this.dispatchEvent(new Event("open")); });
      }
      send(raw) {
        const request = JSON.parse(raw);
        const sendMessage = payload => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) }));
        if (request.method === "mining.subscribe") {
          // Exercise a difficulty notification arriving before the subscribe response.
          sendMessage({ method: "mining.set_difficulty", params: [0.000001] });
          sendMessage({ id: request.id, result: [[], "aabb", 4], error: null });
          sendMessage({ method: "mining.notify", params: [
            "browser-pool-job", "00".repeat(32), "01000000", "02", [],
            "20000000", "207fffff", "65a0bc00", true
          ] });
        } else if (request.method === "mining.authorize") {
          sendMessage({ id: request.id, result: true, error: null });
        } else if (request.method === "mining.submit") {
          window.__poolSubmits.push(request);
          sendMessage({ id: request.id, result: true, error: null });
        }
      }
      close() {
        if (this.readyState === MockPoolWebSocket.CLOSED) return;
        this.readyState = MockPoolWebSocket.CLOSED;
        this.dispatchEvent(new Event("close"));
      }
    }
    Object.defineProperty(window, "WebSocket", { configurable: true, writable: true, value: MockPoolWebSocket });
  });
  await devicePage.goto("http://127.0.0.1:" + address.port + "/v3/device/index.html");
  await devicePage.locator("#api").fill("https://mock-v3.invalid");
  await devicePage.locator("#device").fill("browser-device");
  await devicePage.locator("#credential").fill("browser-device-secret");
  await devicePage.click("#connect");
  await devicePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("GPU benchmark recorded"), null, { timeout: 30000 });
  await devicePage.click("#start");
  await devicePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("Bitcoin Core accepted the candidate block"), null, { timeout: 30000 });
  assert.ok(deviceApiCalls.some(call => call.path === "/api/v3/device/profile" && call.body?.benchmark?.hashes > 0),
    "V3 device client did not upload a real GPU benchmark");
  assert.ok(deviceApiCalls.some(call => call.path === "/api/v3/device/lease" && call.body?.owner === undefined),
    "Device must not choose the nonce lease owner");
  assert.ok(deviceApiCalls.some(call => call.path === "/api/v3/device/candidate" && call.body?.nonce === 0x7c2bac1d),
    "V3 device client did not submit the independently CPU-verified Genesis nonce");
  assert.ok(deviceApiCalls.every(call => call.device === "browser-device"), "Device ID header missing from an authenticated API request");
  assert.deepEqual(deviceErrors, [], "V3 device client raised browser runtime errors");
  console.log("V3 Safari device client mock-Worker end-to-end test: PASS (GPU benchmark → adaptive lease → GPU hit → CPU verification → candidate submit)");

  await devicePage.waitForFunction(() => document.getElementById("stop")?.disabled === true,
    null, { timeout: 15000 });
  await devicePage.locator("#device").fill("123e4567-e89b-12d3-a456-426614174000");
  await devicePage.locator("#credential").fill("a".repeat(64));
  await devicePage.click("#pool-connect");
  await devicePage.waitForFunction(() => document.getElementById("pool-state")?.textContent === "Authorized", null, { timeout: 15000 });
  assert.equal(await devicePage.locator("#pool-difficulty").textContent(), "0.000001",
    "V3 pool client did not apply the early Stratum difficulty notification");
  assert.ok((await devicePage.locator("#log").textContent()).includes("Pool job browser-pool-job received"),
    "V3 pool client did not process the Stratum job notification");
  const poolSocket = await devicePage.evaluate(() => window.__poolWsConnections[0]);
  assert.match(poolSocket.url, /^wss:\/\/mock-v3\.invalid\/api\/v3\/device\/pool\/socket$/);
  assert.equal(poolSocket.protocols[0], "mini-miner-v3");
  assert.match(poolSocket.protocols[1], /^mini-miner-v3-auth\.123e4567-e89b-12d3-a456-426614174000\.[a-f0-9]{64}$/);
  await devicePage.click("#pool-start");
  try {
    await devicePage.waitForFunction(() => Number(document.getElementById("pool-accepted")?.textContent || 0) > 0,
      null, { timeout: 30000 });
  } catch (error) {
    const diagnostic = await devicePage.evaluate(() => ({
      poolState: document.getElementById("pool-state")?.textContent,
      difficulty: document.getElementById("pool-difficulty")?.textContent,
      accepted: document.getElementById("pool-accepted")?.textContent,
      otherShares: document.getElementById("pool-other-shares")?.textContent,
      log: document.getElementById("log")?.textContent,
      submitted: window.__poolSubmits?.length,
      startDisabled: document.getElementById("pool-start")?.disabled,
      stopDisabled: document.getElementById("pool-stop")?.disabled
    }));
    throw new Error("V3 pool GPU share diagnostic: " + JSON.stringify(diagnostic) + "; " + error.message);
  }
  const submittedPoolShares = await devicePage.evaluate(() => window.__poolSubmits.length);
  assert.ok(submittedPoolShares > 0, "V3 pool GPU loop did not submit a CPU-verified share");
  await devicePage.click("#pool-stop");
  assert.deepEqual(deviceErrors, [], "V3 Public Pool device mode raised browser runtime errors");
  console.log("V3 Public Pool Safari GPU integration: PASS (authenticated WSS → Stratum job → GPU search → CPU verification → accepted share)");
  await devicePage.close(); // Release the device client's WebGL context.

  const labPage = await browser.newPage();
  const labErrors = [];
  labPage.on("pageerror", error => labErrors.push(error.message));
  await labPage.goto("http://127.0.0.1:" + address.port + "/gpu-sha256d-lab.html");
  await labPage.waitForFunction(() => document.getElementById("status")?.textContent.includes("shader compiled"), null, { timeout: 45000 });
  await labPage.click("#run");
  await labPage.waitForFunction(() => document.getElementById("output")?.textContent.includes('"benchmark"'), null, { timeout: 45000 });
  const labOutput = JSON.parse(await labPage.locator("#output").textContent());
  assert.equal(labOutput.genesis.pass, true, "Physical-device lab genesis vector did not pass");
  assert.equal(labOutput.targetComparator.pass, true, "GPU target comparator sweep did not pass");
  assert.equal(labOutput.targetComparator.targetSweep.cases, 48, "GPU target sweep did not exercise all 48 target changes");
  assert.equal(labOutput.targetComparator.targetSweep.comparisons, 768, "GPU target sweep did not verify all 768 nonce/target combinations");
  assert.deepEqual(labOutput.targetComparator.targetSweep.failures, [], "GPU target sweep found mismatched hit flags or nonce indices");
  assert.ok(labOutput.device && labOutput.gpuCapabilities, "Device diagnostics missing from lab output");
  assert.deepEqual(labErrors, [], "GPU lab raised browser runtime errors");
  console.log("GPU lab full validation + benchmark test: PASS");
  await labPage.close(); // Release the WebGL context before the independent console test.

  const consolePage = await browser.newPage();
  const pageErrors = [];
  consolePage.on("pageerror", error => pageErrors.push(error.message));
  await consolePage.addInitScript(() => {
    // Simulate a previously persisted GPU safety fault; bypass must not unlock mining.
    localStorage.setItem("miniMiner.gpuSafetyFault.v1","1");
    window.__stratumAuthUsernames=[];
    window.__stratumSubmitUsernames=[];
    class MockWebSocket {
      static CONNECTING=0; static OPEN=1; static CLOSING=2; static CLOSED=3;
      constructor(url){this.url=url;this.readyState=0;this.listeners={};queueMicrotask(()=>{this.readyState=1;this.emit("open",{});});}
      addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
      emit(type,event){for(const fn of this.listeners[type]??[])fn(event);}
      send(raw){
        const req=JSON.parse(raw);
        let result=null;
        if(req.method==="mining.subscribe")result=[[],"aabb",4];
        else if(req.method==="mining.authorize"){window.__stratumAuthUsernames.push(req.params[0]);result=true;}
        else if(req.method==="mining.suggest_difficulty"){window.__suggestedDifficulties=(window.__suggestedDifficulties||[]).concat(req.params[0]);result=true;}
        else if(req.method==="mining.submit"){window.__stratumSubmitUsernames.push(req.params[0]);result=true;}
        queueMicrotask(()=>{
          this.emit("message",{data:JSON.stringify({id:req.id,result,error:null})});
          if(req.method==="mining.subscribe"){
            this.emit("message",{data:JSON.stringify({method:"mining.set_difficulty",params:[1000000000000]})});
            this.emit("message",{data:JSON.stringify({method:"mining.notify",params:["ci-job","00".repeat(32),"01000000","",[],"20000000","1f7fffff","65abcdef",true]})});
            this.emit("message",{data:JSON.stringify({method:"mining.set_difficulty",params:[100000000000]})});
            this.emit("message",{data:JSON.stringify({method:"mining.notify",params:["ci-job-2","00".repeat(32),"01000000","",[],"20000000","1f7fffff","65abcdf0",false]})});
            this.emit("message",{data:JSON.stringify({method:"mining.notify",params:["ci-job-3","00".repeat(32),"01000000","",[],"20000000","1f7fffff","65abcdf1",true]})});
          }
        });
      }
      close(){this.readyState=3;this.emit("close",{});}
    }
    Object.defineProperty(window,"WebSocket",{configurable:true,writable:true,value:MockWebSocket});
    const nativeFetch=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const url=typeof input==="string"?input:input?.url||"";
      if(url.includes("public-pool.io:40557/api/client/")){
        const payload=url.endsWith("/chart")?[]:url.endsWith("/worker")?{name:"worker",bestDifficulty:1,chartData:[]}:{bestDifficulty:1,workers:[],workersCount:0};
        return Promise.resolve(new Response(JSON.stringify(payload),{
          status:200,headers:{"Content-Type":"application/json"}
        }));
      }
      return nativeFetch(input,init);
    };
  });
  const failedRequests = [];
  const consoleErrors = [];
  consolePage.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  consolePage.on("requestfailed", request => failedRequests.push(request.url() + ": " + (request.failure()?.errorText || "unknown")));
  consolePage.on("response", response => {
    if (response.status() >= 400) consoleErrors.push("HTTP " + response.status() + " " + response.url());
  });
  await consolePage.goto("http://127.0.0.1:" + address.port + "/miner-console-lab.html");
  // Wait briefly for module loading/GPU initialization, then report the actual failure instead of timing out opaquely.
  await consolePage.waitForTimeout(3000);
  const engineStatus = (await consolePage.locator("#engine").textContent())?.trim() || "(missing #engine)";
  assert.match(engineStatus, /shader ready/i,
    "Miner GPU engine did not initialize: " + engineStatus +
    " | page errors: " + pageErrors.join(" | ") +
    " | console errors: " + consoleErrors.join(" | ") +
    " | failed requests: " + failedRequests.join(" | "));
  await consolePage.locator("#url").fill("wss://mock-pool.invalid/stratum");
  await consolePage.locator("#worker").fill("test-payout-address");
  await consolePage.locator("#skipValidation").check();
  assert.equal(await consolePage.locator("#connect").isEnabled(), false, "Optional validation bypass must not override a persisted GPU safety fault");
  await consolePage.click("#validate");
  await consolePage.waitForFunction(() => document.getElementById("validation")?.textContent.includes("PASS"), null, { timeout: 45000 });
  assert.equal(await consolePage.evaluate(() => localStorage.getItem("miniMiner.gpuSafetyFault.v1")), null, "Successful GPU validation did not clear the persisted safety fault");
  assert.equal(await consolePage.locator("#connect").isEnabled(), true, "Miner console did not unlock connection after successful GPU validation");
  await consolePage.click("#connect");
  try {
    await consolePage.waitForFunction(() => document.getElementById("conn")?.textContent.includes("authorized"), null, { timeout: 10000 });
  } catch (error) {
    const diagnostics = await consolePage.evaluate(() => ({
      connection: document.getElementById("conn")?.textContent,
      log: document.getElementById("log")?.textContent,
      validation: document.getElementById("validation")?.textContent
    }));
    throw new Error("Mock-pool authorization did not complete: " + JSON.stringify(diagnostics) +
      " | page errors: " + pageErrors.join(" | ") +
      " | console errors: " + consoleErrors.join(" | ") +
      " | failed requests: " + failedRequests.join(" | ") +
      " | original: " + error.message);
  }
  await consolePage.waitForFunction(() => document.getElementById("start")?.disabled === false, null, { timeout: 10000 });
  await consolePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("mining.suggest_difficulty response: true"), null, { timeout: 10000 });
  assert.deepEqual(await consolePage.evaluate(() => window.__suggestedDifficulties), [1], "Experimental miner must send the selected advisory difficulty after authorization");
  assert.match(await consolePage.locator("#log").textContent(), /POOL ANNOUNCED SHARE DIFFICULTY 1000000000000/, "Pool notification, not the suggestion response, must remain authoritative");
  assert.match(await consolePage.locator("#log").textContent(), /New job ci-job; effective share difficulty=1000000000000/, "First job must retain the first assigned difficulty");
  assert.match(await consolePage.locator("#log").textContent(), /New job ci-job-2; effective share difficulty=100000000000/, "A later set_difficulty must apply to the next job, not retroactively to the previous job");
  assert.equal(await consolePage.locator("#nonceBatch option[value=\"32768\"]").count(), 1, "Experimental 32,768-nonce batch option missing");
  assert.equal(await consolePage.locator("#intensity option[value=\"128\"]").count(), 1, "Experimental 128-batch intensity option missing");
  await consolePage.waitForFunction(() => document.getElementById("poolStatsStatus")?.textContent.includes("Stratum authorized"), null, { timeout: 10000 });
  // Verify API diagnostics before mining generates high-volume candidate logs.
  await consolePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("Public Pool address API diagnostic: address=test-payout-address"), null, { timeout: 15000 });
  const apiDiagnostic = await consolePage.locator("#log").textContent();
  assert.match(apiDiagnostic || "", /Public Pool address API diagnostic: address=test-payout-address.*bestDifficulty=1/,
    "Pool API diagnostic must use payout-address identity only");
  assert.match(apiDiagnostic || "", /active-worker pool-reported rate=unavailable/, "An empty active-worker list must not be presented as a measured 0 H/s pool rate");
  assert.match(apiDiagnostic || "", /addressChart=points=0/, "Address chart endpoint must be queried and diagnosed");
  assert.match(apiDiagnostic || "", /defaultWorkerGroup=\{name=iphone11pro, bestDifficulty=1, chartPoints=0\}/, "Public Pool default worker group must match the current default worker identity");
  const stratumIdentity = await consolePage.evaluate(() => ({authorized:window.__stratumAuthUsernames,submitted:window.__stratumSubmitUsernames}));
  assert.ok(stratumIdentity.authorized.includes("test-payout-address.iphone11pro"), "Stratum authorization must use the current payout-address.worker identity");
  assert.ok(stratumIdentity.submitted.length===0, "No share should be submitted before mining starts");
  assert.doesNotMatch(apiDiagnostic || "", /worker=worker|workerChartPoints|worker probe/i, "Address-only diagnostics must not invent or query a worker name");
  await consolePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("JOB INVALIDATED: ci-job-2 by clean_jobs=true"), null, { timeout: 10000 });
  const lifecycleLog = await consolePage.locator("#log").textContent();
  assert.match(lifecycleLog || "", /New job ci-job-2; effective share difficulty=100000000000; clean_jobs=false; previous jobs remain valid/,
    "clean_jobs=false must preserve previous jobs as candidate-valid");
  assert.match(lifecycleLog || "", /New job ci-job-3; effective share difficulty=100000000000; clean_jobs=true; previous jobs invalidated/,
    "clean_jobs=true must invalidate previous jobs");
  assert.equal(await consolePage.locator("#poolRate").textContent(), "Not yet indexed", "An authorized Stratum session with no accepted shares must not be mislabeled as an offline worker or a zero pool hashrate");
  await consolePage.locator("#start").click({noWaitAfter:true});
  await consolePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("POOL ACCEPTED share #"), null, { timeout: 30000 });
  await consolePage.waitForFunction(() => document.getElementById("poolStatsStatus")?.textContent.includes("Stratum accepted shares"), null, { timeout: 10000 });
  const stratumIdentityAfterMining = await consolePage.evaluate(() => ({submitted:window.__stratumSubmitUsernames}));
  assert.ok(stratumIdentityAfterMining.submitted.length>0 && stratumIdentityAfterMining.submitted.every(name=>name==="test-payout-address.iphone11pro"), "Every Stratum share submission must use the same payout-address.worker identity");
  await consolePage.waitForFunction(() => document.getElementById("log")?.textContent.includes("BITCOIN BLOCK-TARGET CANDIDATE"), null, { timeout: 30000 });
  const beforeHide = await consolePage.locator("#stop").isDisabled();
  assert.equal(beforeHide, false, "Mining was not active before the hidden-page safety check");
  assert.equal(await consolePage.locator("#validate").isDisabled(), true, "GPU validation must not run while mining is active");
  await consolePage.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    await consolePage.waitForFunction(() => document.getElementById("stop")?.disabled === true, null, { timeout: 5000 });
    const safetyLog = await consolePage.locator("#log").textContent();
    assert.match(safetyLog || "", /Page hidden; mining paused/, "Hidden-page stop occurred without the expected safety log");
    assert.equal(await consolePage.locator("#validate").isDisabled(), false, "GPU validation should be available again after mining stops");
  } catch (error) {
    const diagnostics = await consolePage.evaluate(() => ({
      hidden: document.hidden,
      visibilityState: document.visibilityState,
      connection: document.getElementById("conn")?.textContent,
      stopDisabled: document.getElementById("stop")?.disabled,
      startDisabled: document.getElementById("start")?.disabled,
      log: document.getElementById("log")?.textContent?.slice(-5000)
    }));
    throw new Error("Hidden-page safety check failed: " + JSON.stringify(diagnostics) +
      " | page errors: " + pageErrors.join(" | ") +
      " | console errors: " + consoleErrors.join(" | ") +
      " | original: " + error.message);
  }
  assert.deepEqual(pageErrors, [], "Miner console raised browser runtime errors");
  console.log("Miner console end-to-end mock-pool + background safety test: PASS (GPU hash → CPU verification → accepted Stratum share → hidden-page stop)");
} finally {
  await browser?.close();
  server.close();
}
