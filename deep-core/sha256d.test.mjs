import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  prepareHeader,hashNonce,hashHeader,digestToHex,digestToBitcoinHash,meetsBitcoinTarget
} from "./sha256d.mjs";

const GENESIS_HEADER_HEX =
  "01000000" +
  "00".repeat(32) +
  "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a" +
  "29ab5f49" +
  "ffff001d" +
  "1dac2b7c";
const fromHex = value => Uint8Array.from(value.match(/../g),b=>parseInt(b,16));
const doubleSha256 = bytes => createHash("sha256").update(createHash("sha256").update(bytes).digest()).digest();

test("matches the Bitcoin genesis block hash",()=>{
  const header=fromHex(GENESIS_HEADER_HEX);
  const digest=hashHeader(header);
  assert.equal(digestToHex(digest),doubleSha256(header).toString("hex"));
  assert.equal(digestToBitcoinHash(digest),"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f");
});

test("midstate nonce path matches independent Node crypto",()=>{
  const header=fromHex(GENESIS_HEADER_HEX);
  const prepared=prepareHeader(header.slice(0,76));
  const nonce=new DataView(header.buffer).getUint32(76,true);
  const optimized=hashNonce(prepared,nonce);
  assert.equal(digestToHex(optimized),doubleSha256(header).toString("hex"));
});

test("genesis header meets its compact network target",()=>{
  const digest=hashHeader(fromHex(GENESIS_HEADER_HEX));
  assert.equal(meetsBitcoinTarget(digest,"00000000ffff0000000000000000000000000000000000000000000000000000"),true);
});

test("rejects malformed headers, prefixes, and nonces",()=>{
  assert.throws(()=>prepareHeader(new Uint8Array(75)),/76 bytes/);
  assert.throws(()=>hashHeader(new Uint8Array(79)),/80 bytes/);
  assert.throws(()=>hashNonce(prepareHeader(new Uint8Array(76)),-1),/uint32/);
  assert.throws(()=>hashNonce(prepareHeader(new Uint8Array(76)),0x100000000),/uint32/);
});

test("target comparison is strict and treats equality as valid",()=>{
  const digest=new Uint8Array(32);
  assert.equal(meetsBitcoinTarget(digest,"00".repeat(32)),true);
  digest[31]=1;
  assert.equal(meetsBitcoinTarget(digest,"00".repeat(32)),false);
});
