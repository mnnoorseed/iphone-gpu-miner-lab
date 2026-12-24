import test from "node:test";
import assert from "node:assert/strict";
import {parseBitcoinCoreTemplate} from "../v3/deep-core/bitcoin-core-template.js";
import {BitcoinBlockWorkPackage} from "../v3/deep-core/bitcoin-block-work-package.js";
const GENESIS_COINBASE_TXID="4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b";
const GENESIS_COINBASE_RAW="0100000001"+"00".repeat(32)+"ffffffff4d"+
"04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73"+
"ffffffff01"+"00f2052a01000000"+"43"+
"4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac"+
"00000000";
const template=()=>parseBitcoinCoreTemplate({
 version:1,height:1,curtime:1231006505,mintime:1231006505,
 previousblockhash:"00".repeat(32),bits:"1d00ffff",
 target:"00000000ffff0000000000000000000000000000000000000000000000000000",
 transactions:[],rules:[],coinbasetxn:{data:GENESIS_COINBASE_RAW,txid:GENESIS_COINBASE_TXID},workid:"genesis-test-work"
});
test("V3 work package leases, CPU-verifies and submits a network-valid Genesis candidate",async()=>{
 const work=await BitcoinBlockWorkPackage.create(template(),{}, {nonceStart:0x7c2bac1d,nonceEndExclusive:0x7c2bac1e});
 const lease=work.lease("device-1",1);
 assert.ok(lease);
 const local=work.verifyNonce(lease,0x7c2bac1d);
 assert.equal(local.meetsNetworkTarget,true);
 const calls=[];
 const rpc={submitBlock:async(blockHex,workid)=>{calls.push({blockHex,workid});return {accepted:true,reason:null};}};
 const result=await work.submitCandidate(lease,0x7c2bac1d,rpc);
 assert.equal(result.submitted,true);
 assert.equal(result.accepted,true);
 assert.equal(result.blockHash,"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f");
 assert.equal(calls.length,1);
 assert.equal(calls[0].workid,"genesis-test-work");
 assert.equal(calls[0].blockHex.length/2,285);
 assert.equal(work.snapshot().closed,true);
 assert.throws(()=>work.lease("device-2",1),/closed/);
});
test("V3 work package never submits a candidate that misses the network target",async()=>{
 const work=await BitcoinBlockWorkPackage.create(template(),{}, {nonceStart:0,nonceEndExclusive:1});
 const lease=work.lease("device-1",1);
 assert.equal(work.verifyNonce(lease,0).meetsNetworkTarget,false);
 let calls=0;
 const result=await work.submitCandidate(lease,0,{submitBlock:async()=>{calls++;return {accepted:true,reason:null};}});
 assert.equal(result.submitted,false);
 assert.equal(result.accepted,false);
 assert.equal(calls,0);
});
test("V3 work package rejects stale leases and nonce values outside a lease",async()=>{
 const work=await BitcoinBlockWorkPackage.create(template(),{}, {nonceStart:10,nonceEndExclusive:20});
 const lease=work.lease("device-1",5);
 assert.throws(()=>work.verifyNonce(lease,15),/outside the supplied lease/);
 work.invalidate("new template");
 assert.throws(()=>work.verifyNonce(lease,10),/stale/);
});

test("V3 block work package adopts a durable coordinator lease and verifies its nonce",async()=>{
 const nonce=0x7c2bac1d;
 const work=await BitcoinBlockWorkPackage.create(template(),{}, {nonceStart:nonce,nonceEndExclusive:nonce+1});
 const remote={leaseId:"durable-lease-0001",workId:work.workId,generation:2,owner:"device-a",startNonce:nonce,endExclusive:nonce+1,batchSize:1};
 const adopted=work.adoptLease(remote);
 assert.equal(work.isLeaseCurrent(remote),true);
 assert.equal(work.verifyNonce(adopted,nonce).meetsNetworkTarget,true);
 assert.equal(work.isLeaseCurrent({...remote,startNonce:nonce+1}),false);
});
