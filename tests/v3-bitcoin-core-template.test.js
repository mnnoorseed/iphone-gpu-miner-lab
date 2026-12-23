import test from "node:test";
import assert from "node:assert/strict";
import {parseBitcoinCoreTemplate,computeTemplateMerkleRoot,buildHeaderPrefixFromTemplate} from "../v3/deep-core/bitcoin-core-template.js";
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
