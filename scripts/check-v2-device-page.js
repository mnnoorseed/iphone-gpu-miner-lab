import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const source=readFileSync("v2/worker/src/device-page.js","utf8");
const match=source.match(/String\\.raw\`([\\s\\S]*)\`;\\s*$/);
assert.ok(match,"DEVICE_HTML template must be present");
const script=match[1].match(/<script type="module">([\\s\\S]*?)<\\/script>/);
assert.ok(script,"Device module script must be present");
const result=spawnSync(process.execPath,["--check","--input-type=module"],{input:script[1],encoding:"utf8"});
if(result.status!==0){process.stderr.write(result.stderr||"Device page script syntax failed\\n");process.exit(result.status||1)}
console.log("V2 device page JavaScript syntax passed.");
