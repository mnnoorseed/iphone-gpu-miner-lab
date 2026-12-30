import test from "node:test";
import assert from "node:assert/strict";
import {DurableNonceCoordinator} from "../v3/deep-core/durable-nonce-coordinator.js";
class MemoryStorage{
 constructor(){this.values=new Map();this.tail=Promise.resolve();}
 async get(key){return this.values.get(key);}
 async put(key,value){this.values.set(key,structuredClone(value));}
 async list({prefix=""}={}){return new Map([...this.values.entries()].filter(([key])=>key.startsWith(prefix)).map(([key,value])=>[key,structuredClone(value)]));}
 async delete(key){this.values.delete(key);}
 async transaction(fn){
  let release;const previous=this.tail;this.tail=new Promise(resolve=>{release=resolve;});
  await previous;
  const tx={get:async key=>structuredClone(this.values.get(key)),put:async(key,value)=>this.put(key,value),list:async options=>this.list(options),delete:async key=>this.delete(key)};
  try{return await fn(tx);}finally{release();}
 }
}
function setup(storage=new MemoryStorage()){
 const ctx={storage};
 const env={COORDINATOR_TOKEN:"test-secret-0123456789"};
 const coordinator=new DurableNonceCoordinator(ctx,env);
 const request=async(path,body,method="POST",token="test-secret-0123456789")=>coordinator.fetch(new Request("https://coordinator.invalid"+path,{
  method,headers:{"authorization":"Bearer "+token,"content-type":"application/json"},body:method==="POST"?JSON.stringify(body):undefined
 }));
 return {storage,coordinator,request};
}
const WORK="a".repeat(64);
test("rejects unauthenticated access and malformed epoch input",async()=>{
 const {request}=setup();
 const denied=await request("/status",null,"GET","wrong");
 assert.equal(denied.status,401);
 const invalid=await request("/epoch/start",{workId:"bad"});
 assert.equal(invalid.status,400);
});
test("allocates 100 persistent non-overlapping 65,536-nonce leases",async()=>{
 const {storage,request}=setup();
 const started=await request("/epoch/start",{workId:WORK});
 const {epoch}=await started.json();
 assert.equal(epoch.generation,1);
 const responses=await Promise.all(Array.from({length:100},(_,i)=>request("/lease",{
  workId:WORK,generation:1,batchSize:65536,owner:"device-"+i,clientRequestId:"request-"+String(i).padStart(8,"0")
 })));
 const leases=await Promise.all(responses.map(async response=>{assert.equal(response.status,200);return (await response.json()).lease;}));
 const ordered=leases.slice().sort((a,b)=>a.startNonce-b.startNonce);
 for(let i=0;i<ordered.length;i++){
  assert.equal(ordered[i].startNonce,i*65536);
  assert.equal(ordered[i].endExclusive,(i+1)*65536);
  if(i)assert.ok(ordered[i-1].endExclusive<=ordered[i].startNonce);
 }
 const restarted=setup(storage);
 const next=await restarted.request("/lease",{workId:WORK,generation:1,batchSize:65536,owner:"device-100",clientRequestId:"request-00000100"});
 const lease=(await next.json()).lease;
 assert.equal(lease.startNonce,100*65536);
});
test("makes a retried request idempotent and rejects conflicting reuse",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK});
 const body={workId:WORK,generation:1,batchSize:1024,owner:"iphone-11-pro",clientRequestId:"retry-key-0001"};
 const first=await request("/lease",body);const a=(await first.json()).lease;
 const retry=await request("/lease",body);const b=(await retry.json()).lease;
 assert.deepEqual(b,a);
 const conflict=await request("/lease",{...body,batchSize:2048});
 assert.equal(conflict.status,400);
 const status=await request("/status",null,"GET");
 assert.equal((await status.json()).epoch.nextNonce,1024);
});
test("invalidates stale epochs and never reuses their nonce range",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK});
 const lease=(await (await request("/lease",{workId:WORK,generation:1,batchSize:256,owner:"device-a",clientRequestId:"epoch-one-req"})).json()).lease;
 const invalidated=await request("/epoch/invalidate",{workId:WORK,generation:1});
 assert.equal((await invalidated.json()).invalidated,true);
 const stale=await request("/lease",{workId:WORK,generation:1,batchSize:256,owner:"device-b",clientRequestId:"epoch-one-next"});
 assert.equal(stale.status,400);
 const newWork="b".repeat(64);
 const next=await request("/epoch/start",{workId:newWork});
 assert.equal((await next.json()).epoch.generation,2);
 const newLease=(await (await request("/lease",{workId:newWork,generation:2,batchSize:256,owner:"device-a",clientRequestId:"epoch-two-req"})).json()).lease;
 assert.equal(newLease.startNonce,0);
 assert.notEqual(newLease.leaseId,lease.leaseId);
});
test("accepts device-sized batches above 65,536 but rejects nonce-space overflow",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK});
 const larger=await request("/lease",{workId:WORK,generation:1,batchSize:1000000,owner:"device-a",clientRequestId:"large-batch-req"});
 assert.equal(larger.status,200);
 assert.equal((await larger.json()).lease.batchSize,1000000);
 const edge=setup();
 await edge.request("/epoch/start",{workId:WORK,startNonce:0xfffffff0,endExclusive:0x100000000});
 const overflow=await edge.request("/lease",{workId:WORK,generation:1,batchSize:32,owner:"device-b",clientRequestId:"overflow-req-2"});
 assert.equal(overflow.status,200);
 assert.equal((await overflow.json()).lease.batchSize,16);
});

test("never reopens an exhausted nonce range for an identical header workId",async()=>{
 const {request}=setup();
 const first=await request("/epoch/start",{workId:WORK,endExclusive:256});
 assert.equal((await first.json()).epoch.generation,1);
 await request("/lease",{workId:WORK,generation:1,batchSize:256,owner:"device-a",clientRequestId:"exhausted-epoch-1"});
 const restarted=await request("/epoch/start",{workId:WORK,endExclusive:256});
 assert.equal(restarted.status,400);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.generation,1);
 assert.equal(epoch.nextNonce,256);
 const newWork="c".repeat(64);
 const next=await request("/epoch/start",{workId:newWork,endExclusive:256});
 const nextEpoch=(await next.json()).epoch;
 assert.equal(nextEpoch.generation,2);
 assert.equal(nextEpoch.nextNonce,0);
});

test("preserves idempotency for delayed retries after later leases by the same device", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK});
 const firstBody={workId:WORK,generation:1,batchSize:256,owner:"device-a",clientRequestId:"delayed-request-1"};
 const first=(await (await request("/lease",firstBody)).json()).lease;
 const second=(await (await request("/lease",{...firstBody,clientRequestId:"later-request-02"})).json()).lease;
 assert.notEqual(first.leaseId,second.leaseId);
 const delayed=(await (await request("/lease",firstBody)).json()).lease;
 assert.deepEqual(delayed,first);
 const status=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(status.nextNonce,512);
});

test("bounds idempotency storage growth within one epoch", async () => {
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK});
 const epoch=await storage.get("epoch");
 epoch.leaseRequestCount=10000;
 await storage.put("epoch",epoch);
 const denied=await request("/lease",{workId:WORK,generation:1,batchSize:1,owner:"device-a",clientRequestId:"limit-request-1"});
 assert.equal(denied.status,400);
 assert.match((await denied.json()).error,/request limit reached/);
 const status=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(status.nextNonce,0);
});

test("fails closed for missing or weak coordinator secrets and malformed authorization", async () => {
 const storage=new MemoryStorage();
 for (const token of [undefined,"too-short"]) {
  const coordinator=new DurableNonceCoordinator({storage},{COORDINATOR_TOKEN:token});
  const response=await coordinator.fetch(new Request("https://coordinator.invalid/status"));
  assert.equal(response.status,401);
 }
 const coordinator=new DurableNonceCoordinator({storage},{COORDINATOR_TOKEN:"test-secret-0123456789"});
 for (const authorization of [null,"Basic dGVzdA==","Bearer wrong","Bearer "]) {
  const headers=authorization?{authorization}:{};
  const response=await coordinator.fetch(new Request("https://coordinator.invalid/status",{headers}));
  assert.equal(response.status,401);
 }
 const authorized=await coordinator.fetch(new Request("https://coordinator.invalid/status",{headers:{authorization:"Bearer test-secret-0123456789"}}));
 assert.equal(authorized.status,200);
});

test("tracks outstanding leases and idempotently completes them", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1024});
 const body={workId:WORK,generation:1,batchSize:256,owner:"device-complete",clientRequestId:"complete-request-1"};
 const lease=(await (await request("/lease",body)).json()).lease;
 let epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCount,1);
 const valid=await request("/lease/validate",{workId:WORK,generation:1,owner:"device-complete",leaseId:lease.leaseId});
 assert.equal((await valid.json()).valid,true);
 const completed=await request("/lease/complete",{workId:WORK,generation:1,owner:"device-complete",leaseId:lease.leaseId});
 assert.equal(completed.status,200);
 const result=await completed.json();
 assert.equal(result.completed,true);
 assert.equal(result.replayed,false);
 assert.equal(result.activeLeaseCount,0);
 const replay=await request("/lease/complete",{workId:WORK,generation:1,owner:"device-complete",leaseId:lease.leaseId});
 assert.equal((await replay.json()).replayed,true);
 epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(epoch.completedLeaseCount,1);
 const invalid=await request("/lease/validate",{workId:WORK,generation:1,owner:"device-complete",leaseId:lease.leaseId});
 assert.equal((await invalid.json()).completed,true);
 const wrongOwner=await request("/lease/complete",{workId:WORK,generation:1,owner:"other-device",leaseId:lease.leaseId});
 assert.equal((await wrongOwner.json()).notFound,true);
});


test("bounds outstanding leases per device without reserving unused fleet quotas", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:2048});
 const leaseBody={workId:WORK,generation:1,batchSize:256,owner:"device-a"};
 const first=(await (await request("/lease",{...leaseBody,clientRequestId:"device-a-lease-01"})).json()).lease;
 const second=(await (await request("/lease",{...leaseBody,clientRequestId:"device-a-lease-02"})).json()).lease;
 assert.equal(first.startNonce,0);
 assert.equal(second.startNonce,256);
 const blocked=await request("/lease",{...leaseBody,clientRequestId:"device-a-lease-03"});
 assert.equal(blocked.status,409);
 const other=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:256,owner:"device-b",clientRequestId:"device-b-lease-01"
 })).json()).lease;
 assert.equal(other.startNonce,512);
 const completed=await request("/lease/complete",{
  workId:WORK,generation:1,owner:"device-a",leaseId:first.leaseId
 });
 assert.equal((await completed.json()).completed,true);
 const third=(await (await request("/lease",{...leaseBody,clientRequestId:"device-a-lease-03"})).json()).lease;
 assert.equal(third.startNonce,768);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCountByOwner["device-a"],2);
 assert.equal(epoch.activeLeaseCountByOwner["device-b"],1);
});





test("allocates weighted, disjoint leases fairly across a 100-device active fleet", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:100000});
 const fleet=Array.from({length:100},(_,i)=>({
  owner:"device-"+String(i).padStart(3,"0"),weight:1
 }));
 const leases=[];
 for(let i=0;i<fleet.length;i++){
  const owner=fleet[i].owner;
  const response=await request("/lease",{
   workId:WORK,generation:1,batchSize:2000,owner,
   clientRequestId:"fleet-lease-"+String(i).padStart(5,"0"),fleet
  });
  assert.equal(response.status,200);
  leases.push((await response.json()).lease);
 }
 for(let i=0;i<leases.length;i++){
  assert.equal(leases[i].startNonce,i*1000);
  assert.equal(leases[i].endExclusive,(i+1)*1000);
  assert.equal(leases[i].batchSize,1000);
 }
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.nextNonce,100000);
 assert.equal(epoch.activeLeaseCount,100);
});

test("caps each device at its weighted epoch quota and reallocates stale fleet share", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1000});
 const fullFleet=[{owner:"device-a",weight:1},{owner:"device-b",weight:1}];
 const first=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:800,owner:"device-a",
  clientRequestId:"quota-a-first",fleet:fullFleet
 })).json()).lease;
 assert.equal(first.batchSize,500);
 const aOverQuota=await request("/lease",{
  workId:WORK,generation:1,batchSize:100,owner:"device-a",
  clientRequestId:"quota-a-over",fleet:fullFleet
 });
 assert.equal(aOverQuota.status,409);
 const b=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:800,owner:"device-b",
  clientRequestId:"quota-b-first",fleet:fullFleet
 })).json()).lease;
 assert.equal(b.batchSize,500);
 assert.equal(first.endExclusive,b.startNonce);
 const nextWork="d".repeat(64);
 await request("/epoch/start",{workId:nextWork,endExclusive:1000});
 const firstA=(await (await request("/lease",{
  workId:nextWork,generation:2,batchSize:800,owner:"device-a",
  clientRequestId:"offline-a-first",fleet:fullFleet
 })).json()).lease;
 assert.equal(firstA.batchSize,500);
 const aAfterBOffline=(await request("/lease",{
  workId:nextWork,generation:2,batchSize:800,owner:"device-a",
  clientRequestId:"offline-a-second",fleet:[{owner:"device-a",weight:1}]
 }));
 assert.equal(aAfterBOffline.status,200);
 assert.equal((await aAfterBOffline.json()).lease.batchSize,500);
});

test("schedules equal-weight devices in weighted round-robin lease order", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:4096});
 const fleet=[{owner:"device-a",weight:1},{owner:"device-b",weight:1}];
 const blocked=await request("/lease",{
  workId:WORK,generation:1,batchSize:100,owner:"device-b",
  clientRequestId:"turn-b-before-a",fleet
 });
 assert.equal(blocked.status,409);
 const sequence=[];
 for(let i=0;i<4;i++){
  const owner=i%2===0?"device-a":"device-b";
  const lease=(await (await request("/lease",{
   workId:WORK,generation:1,batchSize:100,owner,
   clientRequestId:"fair-turn-"+String(i).padStart(8,"0"),fleet
  })).json()).lease;
  sequence.push(owner);
  await request("/lease/complete",{workId:WORK,generation:1,owner,leaseId:lease.leaseId});
 }
 assert.deepEqual(sequence,["device-a","device-b","device-a","device-b"]);
});

test("weights fleet turns by measured throughput and skips offline devices", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:4096});
 const weighted=[{owner:"device-a",weight:2},{owner:"device-b",weight:1}];
 const sequence=[];
 const owners=["device-a","device-b","device-a","device-a","device-b","device-a"];
 for(let i=0;i<owners.length;i++){
  const owner=owners[i];
  const lease=(await (await request("/lease",{
   workId:WORK,generation:1,batchSize:100,owner,
   clientRequestId:"weighted-turn-"+String(i).padStart(8,"0"),fleet:weighted
  })).json()).lease;
  sequence.push(owner);
  await request("/lease/complete",{workId:WORK,generation:1,owner,leaseId:lease.leaseId});
 }
 assert.deepEqual(sequence,["device-a","device-b","device-a","device-a","device-b","device-a"]);
 const offlineOnly=[{owner:"device-a",weight:2}];
 const resumed=await request("/lease",{
  workId:WORK,generation:1,batchSize:100,owner:"device-a",
  clientRequestId:"offline-reallocation",fleet:offlineOnly
 });
 assert.equal(resumed.status,200);
});

test("serializes concurrent lease requests against each device's outstanding limit", async () => {
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:4096});
 const responses=await Promise.all(Array.from({length:12},(_,i)=>request("/lease",{
  workId:WORK,generation:1,batchSize:128,owner:"contending-device",
  clientRequestId:"concurrent-"+String(i).padStart(8,"0")
 })));
 assert.equal(responses.filter(response=>response.status===200).length,2);
 assert.equal(responses.filter(response=>response.status===409).length,10);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.nextNonce,256);
 assert.equal(epoch.activeLeaseCount,2);
 assert.equal(epoch.activeLeaseCountByOwner["contending-device"],2);
});

test("releases a device outstanding-lease slot when an abandoned lease expires", async () => {
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1024});
 const body={workId:WORK,generation:1,batchSize:256,owner:"device-expire",clientRequestId:"expire-slot-req1"};
 const lease=(await (await request("/lease",body)).json()).lease;
 const entries=await storage.list({prefix:"request:"+WORK+":1:"});
 const [key,record]=[...entries.entries()][0];
 record.lease.issuedAt=Date.now()-6*60*1000;
 const indexedEpoch=await storage.get("epoch");
 indexedEpoch.activeLeases[record.lease.leaseId].issuedAt=record.lease.issuedAt;
 await storage.put("epoch",indexedEpoch);
 await storage.put(key,record);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCountByOwner["device-expire"],0);
 const replacement=await request("/lease",{...body,clientRequestId:"expire-slot-req2"});
 assert.equal(replacement.status,200);
 assert.equal((await replacement.json()).lease.startNonce,256);
});

test("expires abandoned leases after the safety window", async () => {
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1024});
 await request("/lease",{workId:WORK,generation:1,batchSize:256,owner:"device-abandoned",clientRequestId:"abandoned-req1"});
 const entries=await storage.list({prefix:"request:"+WORK+":1:"});
 const [key,record]=[...entries.entries()][0];
 record.lease.issuedAt=Date.now()-6*60*1000;
 const indexedEpoch=await storage.get("epoch");
 indexedEpoch.activeLeases[record.lease.leaseId].issuedAt=record.lease.issuedAt;
 await storage.put("epoch",indexedEpoch);
 await storage.put(key,record);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(epoch.completedLeaseCount,1);
 assert.equal(epoch.expiredLeaseCount,1);
 const invalid=await request("/lease/validate",{workId:WORK,generation:1,owner:"device-abandoned",leaseId:record.lease.leaseId});
 assert.equal((await invalid.json()).expired,true);
});


test("expires a full 100-device fleet using the bounded active-lease index", async () => {
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1000});
 const fleet=Array.from({length:100},(_,i)=>({owner:"fleet-"+String(i).padStart(3,"0"),weight:1}));
 for(let round=0;round<2;round++){
  for(const entry of fleet){
   const response=await request("/lease",{
    workId:WORK,generation:1,batchSize:1,owner:entry.owner,
    clientRequestId:"expiry-"+round+"-"+entry.owner.padEnd(16,"x"),fleet
   });
   assert.equal(response.status,200);
  }
 }
 const before=await storage.get("epoch");
 assert.equal(Object.keys(before.activeLeases).length,200);
 for(const [leaseId,active] of Object.entries(before.activeLeases)){
  active.issuedAt=Date.now()-6*60*1000;
  before.activeLeases[leaseId]=active;
  const record=await storage.get(active.requestKey);
  record.lease.issuedAt=active.issuedAt;
  await storage.put(active.requestKey,record);
 }
 await storage.put("epoch",before);
 const status=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(status.activeLeaseCount,0);
 assert.equal(status.expiredLeaseCount,200);
 assert.equal(Object.keys(status.activeLeases).length,0);
});


test("validates and completes leases by direct index without scanning request history",async()=>{
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1024});
 const leases=[];
 for(let i=0;i<20;i++){
  const response=await request("/lease",{
   workId:WORK,generation:1,batchSize:16,owner:"indexed-device-"+i,
   clientRequestId:"indexed-req-"+String(i).padStart(8,"0")
  });
  assert.equal(response.status,200);
  leases.push((await response.json()).lease);
 }
 let listCalls=0;
 const originalList=storage.list.bind(storage);
 storage.list=async options=>{listCalls++;return originalList(options);};
 const target=leases[7];
 const valid=await request("/lease/validate",{
  workId:WORK,generation:1,owner:target.owner,leaseId:target.leaseId
 });
 assert.equal((await valid.json()).valid,true);
 const completed=await request("/lease/complete",{
  workId:WORK,generation:1,owner:target.owner,leaseId:target.leaseId
 });
 assert.equal((await completed.json()).replayed,false);
 const replay=await request("/lease/complete",{
  workId:WORK,generation:1,owner:target.owner,leaseId:target.leaseId
 });
 assert.equal((await replay.json()).replayed,true);
 assert.equal(listCalls,0);
});


test("recovers active lease indexes after coordinator object reconstruction",async()=>{
 const first=setup();
 await first.request("/epoch/start",{workId:WORK,endExclusive:512});
 const allocated=await first.request("/lease",{
  workId:WORK,generation:1,batchSize:128,owner:"restart-device",
  clientRequestId:"restart-index-0001"
 });
 const lease=(await allocated.json()).lease;
 const restarted=setup(first.storage);
 const validation=await restarted.request("/lease/validate",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 });
 assert.equal((await validation.json()).valid,true);
 const completion=await restarted.request("/lease/complete",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 });
 assert.equal((await completion.json()).completed,true);
 const status=(await (await restarted.request("/status",null,"GET")).json()).epoch;
 assert.equal(status.activeLeaseCount,0);
 assert.equal(status.completedLeaseCount,1);
});


test("atomically allows only one verified lease to claim candidate submission",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:1024});
 const body={workId:WORK,generation:1,batchSize:128,owner:"candidate-device"};
 const firstResponse=await request("/lease",{...body,clientRequestId:"candidate-claim-01"});
 assert.equal(firstResponse.status,200);
 const first=(await firstResponse.json()).lease;
 const secondResponse=await request("/lease",{...body,clientRequestId:"candidate-claim-02"});
 assert.equal(secondResponse.status,200);
 const second=(await secondResponse.json()).lease;
 const allocatedEpoch=await (await request("/status",null,"GET")).json();
 assert.equal(allocatedEpoch.epoch.activeLeaseCount,2);
 const claims=await Promise.all([first,second].map(lease=>request("/lease/claim-candidate",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 })));
 const results=await Promise.all(claims.map(response=>response.json()));
 assert.equal(results.filter(result=>result.claimed===true).length,1);
 assert.equal(results.filter(result=>result.stale===true).length,1);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.active,false);
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(epoch.invalidatedLeaseCount,1);
 assert.equal(Object.keys(epoch.activeLeases).length,0);
});

test("atomic candidate claim rejects expired leases without fencing valid work",async()=>{
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:512});
 const lease=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:128,owner:"expired-candidate",
  clientRequestId:"expired-candidate-01"
 })).json()).lease;
 const indexKey="lease:"+WORK+":1:"+lease.leaseId;
 const index=await storage.get(indexKey);
 const record=await storage.get(index.requestKey);
 record.lease.issuedAt=Date.now()-6*60*1000;
 index.issuedAt=record.lease.issuedAt;
 const epoch=await storage.get("epoch");
 epoch.activeLeases[lease.leaseId].issuedAt=record.lease.issuedAt;
 await storage.put(indexKey,index);
 await storage.put(index.requestKey,record);
 await storage.put("epoch",epoch);
 const response=await request("/lease/claim-candidate",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 });
 assert.equal((await response.json()).expired,true);
 const status=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(status.active,true);
 assert.equal(status.activeLeaseCount,0);
 assert.equal(status.expiredLeaseCount,1);
});


test("concurrent completion and candidate claim preserve a single terminal lease state",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:512});
 const lease=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:128,owner:"terminal-race-device",
  clientRequestId:"terminal-race-0001"
 })).json()).lease;
 const [completion,claim]=await Promise.all([
  request("/lease/complete",{
   workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
  }),
  request("/lease/claim-candidate",{
   workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
  })
 ]);
 const completed=await completion.json();
 const claimed=await claim.json();
 assert.equal(completed.completed,true);
 assert.equal(claimed.claimed===true||claimed.completed===true,true);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(Object.keys(epoch.activeLeases).length,0);
 assert.equal(epoch.activeLeaseCountByOwner[lease.owner]||0,0);
 assert.equal(epoch.completedLeaseCount,1);
 if(claimed.claimed){
  assert.equal(epoch.active,false);
  assert.equal(epoch.candidateLeaseId,lease.leaseId);
 }else{
  assert.equal(epoch.active,true);
  assert.equal(epoch.candidateLeaseId,undefined);
 }
});

test("idempotent allocation replay after completion never resurrects an active lease",async()=>{
 const {request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:512});
 const body={
  workId:WORK,generation:1,batchSize:128,owner:"completed-replay-device",
  clientRequestId:"completed-replay-01"
 };
 const original=(await (await request("/lease",body)).json()).lease;
 await request("/lease/complete",{
  workId:WORK,generation:1,owner:body.owner,leaseId:original.leaseId
 });
 const replay=(await (await request("/lease",body)).json()).lease;
 assert.deepEqual(replay,original);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.nextNonce,128);
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(epoch.activeLeaseCountByOwner[body.owner],0);
});


test("late lease completion is recorded as expiry rather than normal completion",async()=>{
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:512});
 const lease=(await (await request("/lease",{
  workId:WORK,generation:1,batchSize:128,owner:"late-completion-device",
  clientRequestId:"late-completion-01"
 })).json()).lease;
 const indexKey="lease:"+WORK+":1:"+lease.leaseId;
 const index=await storage.get(indexKey);
 const record=await storage.get(index.requestKey);
 record.lease.issuedAt=Date.now()-6*60*1000;
 await storage.put(index.requestKey,record);
 const first=await request("/lease/complete",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 });
 const result=await first.json();
 assert.equal(result.completed,false);
 assert.equal(result.expired,true);
 const replay=await request("/lease/complete",{
  workId:WORK,generation:1,owner:lease.owner,leaseId:lease.leaseId
 });
 const replayResult=await replay.json();
 assert.equal(replayResult.completed,true);
 assert.equal(replayResult.replayed,true);
 assert.equal(replayResult.expired,true);
 const epoch=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(epoch.activeLeaseCount,0);
 assert.equal(epoch.expiredLeaseCount,1);
 assert.equal(epoch.completedLeaseCount,0);
 assert.equal(epoch.activeLeaseCountByOwner[lease.owner],0);
});


test("atomically fences the maximum 200 outstanding leases across a 100-device fleet",async()=>{
 const {storage,request}=setup();
 await request("/epoch/start",{workId:WORK,endExclusive:200});
 const fleet=Array.from({length:100},(_,i)=>({
  owner:"claim-fleet-"+String(i).padStart(3,"0"),weight:1
 }));
 const leases=[];
 for(let round=0;round<2;round++){
  for(const entry of fleet){
   const response=await request("/lease",{
    workId:WORK,generation:1,batchSize:1,owner:entry.owner,
    clientRequestId:"max-claim-"+round+"-"+entry.owner.padEnd(16,"x"),fleet
   });
   assert.equal(response.status,200);
   leases.push((await response.json()).lease);
  }
 }
 const before=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(before.activeLeaseCount,200);
 const winner=leases[73];
 const claim=await request("/lease/claim-candidate",{
  workId:WORK,generation:1,owner:winner.owner,leaseId:winner.leaseId
 });
 assert.equal((await claim.json()).claimed,true);
 const after=(await (await request("/status",null,"GET")).json()).epoch;
 assert.equal(after.activeLeaseCount,0);
 assert.equal(Object.keys(after.activeLeases).length,0);
 assert.equal(after.completedLeaseCount,1);
 assert.equal(after.invalidatedLeaseCount,199);
 for(const lease of leases){
  const index=await storage.get("lease:"+WORK+":1:"+lease.leaseId);
  assert.equal(index.completed,true);
  if(lease.leaseId!==winner.leaseId)assert.equal(index.invalidated,true);
 }
});
