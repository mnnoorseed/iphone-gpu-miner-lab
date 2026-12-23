import test from "node:test";
import assert from "node:assert/strict";
import {NonceWorkEpoch,NonceLeaseError} from "../v3/deep-core/nonce-work-epoch.js";

test("100 V3 devices receive disjoint nonce leases for one immutable work epoch",()=>{
 const epoch=new NonceWorkEpoch({workId:"job:merkle-root-A"});
 const leases=Array.from({length:100},(_,i)=>epoch.allocate("device-"+i,65536));
 assert.equal(leases.length,100);
 assert.equal(new Set(leases.map(x=>x.leaseId)).size,100);
 const sorted=[...leases].sort((a,b)=>a.startNonce-b.startNonce);
 for(let i=0;i<sorted.length;i++){
  assert.equal(sorted[i].count,65536);
  if(i)assert.equal(sorted[i-1].endExclusive,sorted[i].startNonce,"nonce ranges must be contiguous and non-overlapping");
 }
 assert.equal(sorted[0].startNonce,0);
 assert.equal(sorted.at(-1).endExclusive,6553600);
 assert.equal(epoch.snapshot().leaseCount,100);
});

test("nonce allocator clips the final lease and never wraps uint32",()=>{
 const epoch=new NonceWorkEpoch({workId:"tiny",startNonce:0xffffff00,endExclusive:0x100000000});
 const lease=epoch.allocate("last-device",1024);
 assert.deepEqual({start:lease.startNonce,count:lease.count,end:lease.endExclusive},{start:0xffffff00,count:256,end:0x100000000});
 assert.equal(epoch.allocate("next-device",1),null);
 assert.equal(epoch.snapshot().remainingNonces,0);
});

test("closed work epochs reject new work and invalidate outstanding leases",()=>{
 const epoch=new NonceWorkEpoch({workId:"job-A"});
 const lease=epoch.allocate("phone-A",65536);
 assert.equal(epoch.isLeaseCurrent(lease),true);
 assert.equal(epoch.invalidate("clean_jobs=true"),true);
 assert.equal(epoch.invalidate("duplicate close"),false);
 assert.equal(epoch.isLeaseCurrent(lease),false);
 assert.throws(()=>epoch.allocate("phone-B",65536),NonceLeaseError);
});

test("nonce leases validate owner, work identity, and batch size",()=>{
 const epoch=new NonceWorkEpoch({workId:"job-A"});
 assert.throws(()=>epoch.allocate("",10),/owner is required/);
 assert.throws(()=>epoch.allocate("phone-A",0),/positive safe integer/);
 assert.throws(()=>new NonceWorkEpoch({workId:""}),/stable workId/);
});
