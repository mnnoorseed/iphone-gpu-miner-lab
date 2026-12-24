import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {parseBitcoinCoreTemplate,computeTemplateMerkleRoot,buildHeaderPrefixFromTemplate,assembleBlockCandidate,verifyBlockCandidate} from "../v3/deep-core/bitcoin-core-template.js";
import {digestHex,buildHeaderWithNonce,sha256dHeader} from "../v3/deep-core/sha256d-midstate.js";
const GENESIS_COINBASE_TXID="4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b";
const GENESIS_MERKLE_INTERNAL="3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a";
const template=()=>({version:1,height:1,curtime:1231006505,mintime:1231006505,previousblockhash:"00".repeat(32),bits:"1d00ffff",target:"00000000ffff0000000000000000000000000000000000000000000000000000",transactions:[],rules:[],coinbasevalue:5000000000,coinbaseaux:{flags:""}});
test("GBT parser checks block target against nBits and normalizes template fields",()=>{
 const parsed=parseBitcoinCoreTemplate(template());
 assert.equal(parsed.height,1);assert.equal(parsed.bits,"1d00ffff");assert.equal(parsed.transactions.length,0);
 assert.equal(parsed.coinbasevalue,5000000000);assert.equal(parsed.target,template().target);
});
test("GBT parser rejects target mismatch, malformed txids, and missing coinbase construction data",()=>{
 const badTarget=template();badTarget.target="f".repeat(64);assert.throws(()=>parseBitcoinCoreTemplate(badTarget),/does not match/);
 const badTx=template();badTx.transactions=[{data:"00",txid:"abc",depends:[]}];assert.throws(()=>parseBitcoinCoreTemplate(badTx),/txid/);
 const noCoinbase=template();delete noCoinbase.coinbasevalue;assert.throws(()=>parseBitcoinCoreTemplate(noCoinbase),/coinbasevalue or coinbasetxn/);
});
test("GBT Merkle-root routine reproduces the Bitcoin genesis coinbase Merkle root",async()=>{
 const root=await computeTemplateMerkleRoot([GENESIS_COINBASE_TXID]);
 assert.equal(digestHex(root),GENESIS_MERKLE_INTERNAL);
});
test("GBT header-prefix builder reproduces the first 76 bytes of Bitcoin genesis header",async()=>{
 const parsed=parseBitcoinCoreTemplate({...template(),version:1,curtime:1231006505,mintime:1231006505});
 const merkle=await computeTemplateMerkleRoot([GENESIS_COINBASE_TXID]);
 const prefix=buildHeaderPrefixFromTemplate(parsed,merkle);
 const expected="01000000"+"00".repeat(32)+GENESIS_MERKLE_INTERNAL+"29ab5f49ffff001d";
 assert.equal(Buffer.from(prefix).toString("hex"),expected);
 const header=buildHeaderWithNonce(prefix,0x7c2bac1d);
 assert.equal(digestHex(sha256dHeader(header)),"6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000");
});
test("GBT dependency indexes are range checked",()=>{
 const t=template();t.transactions=[{data:"00",txid:"11".repeat(32),depends:[2]}];assert.throws(()=>parseBitcoinCoreTemplate(t),/invalid depends/);
});

const GENESIS_COINBASE_RAW="0100000001"+"00".repeat(32)+"ffffffff4d"+
"04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73"+
"ffffffff01"+"00f2052a01000000"+"43"+
"4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac"+
"00000000";
test("V3 complete block serializer reconstructs the canonical Bitcoin genesis block",async()=>{
 const t={...parseBitcoinCoreTemplate({...template(),coinbasevalue:undefined,coinbasetxn:{data:GENESIS_COINBASE_RAW,txid:GENESIS_COINBASE_TXID}}),coinbasevalue:null};
 const candidate=await assembleBlockCandidate(t,{nonce:0x7c2bac1d});
 const expectedHeader="01000000"+"00".repeat(32)+GENESIS_MERKLE_INTERNAL+"29ab5f49ffff001d1dac2b7c";
 assert.equal(candidate.headerHex,expectedHeader);
 assert.equal(candidate.coinbaseTxid,GENESIS_COINBASE_TXID);
 assert.equal(candidate.transactionCount,1);
 assert.equal(candidate.blockHex,expectedHeader+"01"+GENESIS_COINBASE_RAW);
 assert.equal(candidate.blockBytes,candidate.blockHex.length/2);
});

test("V3 block Merkle construction uses SegWit txid, not witness-inclusive wtxid",async()=>{
 const rawHex="02000000"+"0001"+"01"+"00".repeat(32)+"00000000"+"00"+"ffffffff"+
  "01"+"e803000000000000"+"01"+"51"+"01"+"02"+"aabb"+"00000000";
 const strippedHex="02000000"+"01"+"00".repeat(32)+"00000000"+"00"+"ffffffff"+
  "01"+"e803000000000000"+"01"+"51"+"00000000";
 const digest=hex=>createHash("sha256").update(createHash("sha256").update(Buffer.from(hex,"hex")).digest()).digest();
 const reverseHex=buf=>Buffer.from(buf).reverse().toString("hex");
 const txid=reverseHex(digest(strippedHex)),wtxid=reverseHex(digest(rawHex));
 const witnessRoot=await computeTemplateMerkleRoot(["00".repeat(32),wtxid]);
 const witnessCommitment=createHash("sha256").update(createHash("sha256").update(Buffer.concat([Buffer.from(witnessRoot),Buffer.alloc(32)])).digest()).digest().toString("hex");
 const t=parseBitcoinCoreTemplate({...template(),default_witness_commitment:"6a24aa21a9ed"+witnessCommitment,
  transactions:[{data:rawHex,txid,hash:wtxid,depends:[]}]
 });
 const candidate=await assembleBlockCandidate(t,{nonce:0x7c2bac1d,payoutScriptHex:"51",extranonce1Hex:"00"});
 assert.equal(candidate.transactionCount,2);
 assert.equal(candidate.blockHex.slice(160,162),"02");
 assert.ok(candidate.blockHex.endsWith(rawHex));
 await assert.rejects(()=>assembleBlockCandidate(parseBitcoinCoreTemplate({...template(),
  transactions:[{data:rawHex,txid,hash:wtxid,depends:[]}]}),{nonce:0x7c2bac1d,payoutScriptHex:"51",extranonce1Hex:"00"}),/no default witness commitment/);
 await assert.rejects(()=>assembleBlockCandidate(parseBitcoinCoreTemplate({...template(),default_witness_commitment:"6a24aa21a9ed"+"00".repeat(32),
  transactions:[{data:rawHex,txid,hash:wtxid,depends:[]}]}),{nonce:0x7c2bac1d,payoutScriptHex:"51",extranonce1Hex:"00"}),/does not match/);
});

test("V3 independently verifies the full block hash against the Bitcoin network target",async()=>{
 const t={...parseBitcoinCoreTemplate({...template(),coinbasevalue:undefined,coinbasetxn:{data:GENESIS_COINBASE_RAW,txid:GENESIS_COINBASE_TXID}}),coinbasevalue:null};
 const candidate=await assembleBlockCandidate(t,{nonce:0x7c2bac1d});
 const verified=await verifyBlockCandidate(candidate);
 assert.equal(verified.blockHash,"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f");
 assert.equal(verified.meetsNetworkTarget,true);
 const exact={...candidate,target:verified.blockHash};
 const oneBelow={...candidate,target:(BigInt("0x"+verified.blockHash)-1n).toString(16).padStart(64,"0")};
 assert.equal((await verifyBlockCandidate(exact)).meetsNetworkTarget,true);
 assert.equal((await verifyBlockCandidate(oneBelow)).meetsNetworkTarget,false);
});
