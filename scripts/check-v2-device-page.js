import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const source=readFileSync("v2/worker/src/device-page.js","utf8");
const marker="String.raw`";
const start=source.indexOf(marker);
const end=source.lastIndexOf("`;");
assert.ok(start>=0&&end>start,"DEVICE_HTML template must be present");
const html=source.slice(start+marker.length,end);
const open="<script type=\"module\">",close="</script>";
const scriptStart=html.indexOf(open),scriptEnd=html.indexOf(close,scriptStart+open.length);
assert.ok(scriptStart>=0&&scriptEnd>scriptStart,"Device module script must be present");
const script=html.slice(scriptStart+open.length,scriptEnd);
const result=spawnSync(process.execPath,["--check","--input-type=module"],{input:script,encoding:"utf8"});
if(result.status!==0){process.stderr.write(result.stderr||"Device page script syntax failed\n");process.exit(result.status||1)}
console.log("V2 device page JavaScript syntax passed.");
