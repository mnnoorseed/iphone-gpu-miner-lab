import test from "node:test";
import assert from "node:assert/strict";
import { serializeBlockHeader,parseBlockHeader,compactBitsToTarget,verifyBlockHeader } from "./bitcoin-work.mjs";

const GENESIS_HASH="000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";
const GENESIS_MERKLE="4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127a7fedeffb3a";
const GENESIS_HEADER="01000000"+"00".repeat(32)+"3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a"+"29ab5f49"+"ffff001d"+"1dac2b7c";

test("serializes the canonical genesis header byte-for-byte",()=>{
  const header=serializeBlockHeader({
    version:1,previousBlockHash:"00".repeat(32),merkleRoot:GENESIS_MERKLE,
    time:1231006505,bits:0x1d00ffff,nonce:2083236893
  });
  assert.equal(Buffer.from(header).toString("hex"),GENESIS_HEADER);
});

test("parses genesis fields and reconstructs its block hash",()=>{
  const header=Uint8Array.from(GENESIS_HEADER.match(/../g),b=>parseInt(b,16));
  const parsed=parseBlockHeader(header);
  assert.equal(parsed.version,1);
  assert.equal(parsed.previousBlockHash,"00".repeat(32));
  assert.equal(parsed.merkleRoot,GENESIS_MERKLE);
  assert.equal(parsed.time,1231006505);
  assert.equal(parsed.bits,0x1d00ffff);
  assert.equal(parsed.nonce,2083236893);
  const verified=verifyBlockHeader(header);
  assert.equal(verified.hash,GENESIS_HASH);
  assert.equal(verified.valid,true);
});

test("decodes compact nBits to the expected genesis target",()=>{
  assert.equal(compactBitsToTarget(0x1d00ffff),0xffffn<<208n);
});

test("rejects negative, zero, and overflowing compact targets",()=>{
  assert.throws(()=>compactBitsToTarget(0x1d80ffff),/negative/);
  assert.throws(()=>compactBitsToTarget(0x1d000000),/zero/);
  assert.throws(()=>compactBitsToTarget(0x23010000),/overflows/);
});

test("rejects invalid header fields",()=>{
  assert.throws(()=>serializeBlockHeader({version:1,previousBlockHash:"00",merkleRoot:GENESIS_MERKLE,time:1,bits:0x1d00ffff}),/32 bytes/);
  assert.throws(()=>serializeBlockHeader({version:1,previousBlockHash:"00".repeat(32),merkleRoot:GENESIS_MERKLE,time:-1,bits:0x1d00ffff}),/Timestamp/);
});
