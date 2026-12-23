import test from "node:test";
import assert from "node:assert/strict";
import { prepareGpuHeader } from "./gpu-header.mjs";

test("GPU header uniforms preserve SHA-256 midstate and final 12 prefix bytes",()=>{
  const prefix=Uint8Array.from({length:76},(_,i)=>i);
  const {midstate,tailWords}=prepareGpuHeader(prefix);
  assert.equal(midstate.length,8);
  assert.deepEqual(Array.from(tailWords),[0x40414243,0x44454647,0x48494a4b]);
  assert.ok(midstate.every(Number.isInteger));
});
