import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {parseBitcoinCoreTemplate} from "../v3/deep-core/bitcoin-core-template.js";
import {buildCoinbaseTransaction} from "../v3/deep-core/coinbase-transaction.js";
const fromHex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16));
const doubleSha=b=>createHash("sha256").update(createHash("sha256").update(b).digest()).digest();
const template=()=>parseBitcoinCoreTemplate({
 version:0x20000000,height:840000,curtime:1710000000,mintime:1709999900,
 previousblockhash:"11".repeat(32),bits:"17034219",
 target:"0000000000000000000342190000000000000000000000000000000000000000",
 transactions:[],rules:["segwit"],coinbasevalue:625000000,
 coinbaseaux:{flags:"062f503253482f"},
 default_witness_commitment:"6a24aa21a9ed"+"ab".repeat(32)
});
test("V3 custom coinbase serializes BIP34 height, payout and BIP141 witness commitment",async()=>{
 const tx=await buildCoinbaseTransaction(template(),{
  payoutScriptHex:"0014"+"22".repeat(20),extranonce1Hex:"aabbccdd",extranonce2Hex:"01020304"
 });
 assert.match(tx.rawHex,/^02000000000101/);
 assert.match(tx.strippedHex,/^0200000001/);
 assert.equal(tx.hasWitnessCommitment,true);
 assert.equal(tx.outputValue,"625000000");
 assert.equal(tx.witnessReservedValueHex,"00".repeat(32));
 assert.equal(tx.txid,Buffer.from(doubleSha(fromHex(tx.strippedHex))).reverse().toString("hex"));
 assert.equal(tx.wtxid,Buffer.from(doubleSha(fromHex(tx.rawHex))).reverse().toString("hex"));
 const script=fromHex(tx.scriptSigHex);
 assert.equal(script[0],3,"height 840000 should use a 3-byte minimally encoded BIP34 script number");
 assert.deepEqual([...script.slice(1,4)],[0x40,0xd1,0x0c]);
 assert.ok(tx.rawHex.includes("6a24aa21a9ed"+"ab".repeat(32)));
});
test("V3 coinbase without witness commitment uses legacy serialization",async()=>{
 const t={...template(),defaultWitnessCommitment:null};
 const tx=await buildCoinbaseTransaction(t,{payoutScriptHex:"0014"+"33".repeat(20)});
 assert.equal(tx.hasWitnessCommitment,false);
 assert.match(tx.rawHex,/^0200000001/);
 assert.equal(tx.txid,tx.wtxid);
});
test("V3 coinbase rejects supplied coinbasetxn, invalid commitments and oversized scriptSig",async()=>{
 const t=template();
 await assert.rejects(()=>buildCoinbaseTransaction({...t,coinbasetxn:{data:"00",txid:"00".repeat(32)}},{payoutScriptHex:"51"}),/coinbasetxn/);
 await assert.rejects(()=>buildCoinbaseTransaction({...t,defaultWitnessCommitment:"51"},{payoutScriptHex:"51"}),/BIP141/);
 await assert.rejects(()=>buildCoinbaseTransaction(t,{payoutScriptHex:"51",witnessReservedValueHex:"11".repeat(32)}),/zeroed 32-byte reserved value/);
 await assert.rejects(()=>buildCoinbaseTransaction({...t,coinbaseFlags:"aa".repeat(64)},{payoutScriptHex:"51",extranonce1Hex:"aa".repeat(32),extranonce2Hex:"bb".repeat(32)}),/2–100 bytes/);
});
