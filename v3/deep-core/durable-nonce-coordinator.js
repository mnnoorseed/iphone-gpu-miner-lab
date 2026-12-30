// Cloudflare Durable Object coordinator for restart-safe, fleet-wide nonce leases.
// The caller must authenticate at the Worker boundary; this class also checks a bearer token.
const MAX_NONCE=0x100000000;
const MAX_LEASE_REQUESTS_PER_EPOCH=10000;
const MAX_LEASE_AGE_MS=5*60*1000;
const MAX_ACTIVE_LEASES_PER_OWNER=2;
const hex64=/^[0-9a-f]{64}$/i;
function leaseIndexKey(workId,generation,leaseId){return "lease:"+workId+":"+generation+":"+leaseId;}
function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});}
function bad(message,status=400){return json({ok:false,error:message},status);}
function uint(value,label,max=MAX_NONCE){if(!Number.isSafeInteger(value)||value<0||value>max)throw new TypeError(label+" must be an unsigned integer");return value;}
async function tokenMatches(request,expected){
 const header=request.headers.get("authorization")||"";
 const prefix="Bearer ";
 if(typeof expected!=="string"||expected.length<16||!header.startsWith(prefix))return false;
 const supplied=header.slice(prefix.length);
 const encoder=new TextEncoder();
 const [actualDigest,expectedDigest]=await Promise.all([
  crypto.subtle.digest("SHA-256",encoder.encode(supplied)),
  crypto.subtle.digest("SHA-256",encoder.encode(expected))
 ]);
 const actual=new Uint8Array(actualDigest),wanted=new Uint8Array(expectedDigest);
 let difference=0;
 for(let i=0;i<wanted.length;i++)difference|=actual[i]^wanted[i];
 return difference===0&&supplied.length===expected.length;
}
export class DurableNonceCoordinator{
 constructor(ctx,env){this.ctx=ctx;this.env=env;}
 async fetch(request){
  if(!await tokenMatches(request,this.env.COORDINATOR_TOKEN))return bad("Unauthorized",401);
  if(request.method==="GET"&&new URL(request.url).pathname==="/status")return this.status();
  if(request.method!=="POST")return bad("Method not allowed",405);
  const path=new URL(request.url).pathname;
  let body;
  try{body=await request.json();}catch{return bad("Request body must be valid JSON");}
  try{
   if(path==="/epoch/start")return await this.startEpoch(body);
   if(path==="/lease")return await this.allocateLease(body);
   if(path==="/lease/complete")return await this.completeLease(body);
   if(path==="/lease/validate")return await this.validateLease(body);
   if(path==="/lease/claim-candidate")return await this.claimCandidate(body);
   if(path==="/epoch/invalidate")return await this.invalidateEpoch(body);
   return bad("Not found",404);
  }catch(error){return bad(error?.message||"Invalid request",Number.isInteger(error?.status)?error.status:400);}
 }
 async status(){
  const epoch=await this.ctx.storage.transaction(async tx=>{
   const current=await tx.get("epoch");
   if(!current)return null;
   const now=Date.now();
   if(now-(current.lastLeaseSweepAt||0)>=30000){
    current.activeLeases ||= {};
    let expiredLeaseCount=0;
    for(const [leaseId,active] of Object.entries(current.activeLeases)){
     if(now-(active.issuedAt||now)<=MAX_LEASE_AGE_MS)continue;
     const record=await tx.get(active.requestKey);
     if(record&&!record.completedAt){
      record.completedAt=now;record.expiredAt=now;
      await tx.put(active.requestKey,record);
      await tx.put(leaseIndexKey(current.workId,current.generation,leaseId),{owner:active.owner,requestKey:active.requestKey,completed:true,expired:true});
      current.activeLeaseCountByOwner ||= {};
      current.activeLeaseCountByOwner[active.owner]=Math.max(0,(current.activeLeaseCountByOwner[active.owner]||0)-1);
      expiredLeaseCount++;
     }
     delete current.activeLeases[leaseId];
    }
    current.activeLeaseCount=Math.max(0,(current.activeLeaseCount||0)-expiredLeaseCount);
    current.completedLeaseCount=(current.completedLeaseCount||0)+expiredLeaseCount;
    current.expiredLeaseCount=(current.expiredLeaseCount||0)+expiredLeaseCount;
    current.lastLeaseSweepAt=now;
    await tx.put("epoch",current);
   }
   return current;
  });
  return json({ok:true,epoch:epoch||null});
 }
 async startEpoch(body){
  if(!body||typeof body!=="object"||!hex64.test(body.workId||""))return bad("workId must be 32-byte hex");
  const startNonce=uint(body.startNonce??0,"startNonce",MAX_NONCE-1);
  const endExclusive=uint(body.endExclusive??MAX_NONCE,"endExclusive");
  if(endExclusive<=startNonce)return bad("endExclusive must exceed startNonce");
  const result=await this.ctx.storage.transaction(async tx=>{
   const previous=await tx.get("epoch");
   const requestedWorkId=body.workId.toLowerCase();
   if(previous?.workId===requestedWorkId){
    if(previous.active&&previous.startNonce===startNonce&&previous.endExclusive===endExclusive&&previous.nextNonce<previous.endExclusive)return previous;
    throw new Error("A new nonce epoch requires a different workId; change the coinbase extranonce, valid block time, version, or template so the 76-byte header prefix changes");
   }
   if(previous){
    const oldPrefix="request:"+previous.workId+":"+previous.generation+":";
    const oldRequests=await tx.list({prefix:oldPrefix});
    for(const key of oldRequests.keys())await tx.delete(key);
    const oldLeasePrefix="lease:"+previous.workId+":"+previous.generation+":";
    const oldLeaseIndexes=await tx.list({prefix:oldLeasePrefix});
    for(const key of oldLeaseIndexes.keys())await tx.delete(key);
   }
   const epoch={workId:requestedWorkId,generation:(previous?.generation||0)+1,startNonce,endExclusive,nextNonce:startNonce,leaseRequestCount:0,activeLeaseCount:0,activeLeaseCountByOwner:{},activeLeases:{},allocatedNoncesByOwner:{},completedLeaseCount:0,expiredLeaseCount:0,lastLeaseSweepAt:0,active:true,createdAt:Date.now()};
   await tx.put("epoch",epoch);
   return epoch;
  });
  return json({ok:true,epoch:result});
 }
 async allocateLease(body){
  if(!body||typeof body!=="object")return bad("Lease request is required");
  const workId=String(body.workId||"").toLowerCase();
  if(!hex64.test(workId))return bad("workId must be 32-byte hex");
  const generation=uint(body.generation,"generation",Number.MAX_SAFE_INTEGER);
  const batchSize=uint(body.batchSize,"batchSize",MAX_NONCE);
  if(batchSize<1)return bad("batchSize must be a positive integer no larger than the remaining uint32 nonce space");
  const owner=String(body.owner||"");
  if(owner.length<1||owner.length>128)return bad("owner must be 1–128 characters");
  const clientRequestId=String(body.clientRequestId||"");
  if(!/^[a-zA-Z0-9_-]{8,128}$/.test(clientRequestId))return bad("clientRequestId must be 8–128 safe characters");
  const suppliedFleet=Array.isArray(body.fleet)?body.fleet:[{owner,weight:1}];
  if(suppliedFleet.length>100)return bad("fleet must contain no more than 100 active devices");
  const fleetByOwner=new Map();
  for(const entry of suppliedFleet){
   const fleetOwner=String(entry?.owner||"");
   const weight=entry?.weight;
   if(fleetOwner.length<1||fleetOwner.length>128||!Number.isFinite(weight)||weight<=0||weight>1e12)
    return bad("fleet entries require a valid owner and positive finite weight");
   if(fleetByOwner.has(fleetOwner))return bad("fleet contains duplicate device owners");
   fleetByOwner.set(fleetOwner,weight);
  }
  if(!fleetByOwner.has(owner)){
   if(fleetByOwner.size>=100)return bad("fleet must include the requesting device within the 100-device limit");
   fleetByOwner.set(owner,1);
  }
  const fleet=[...fleetByOwner.entries()].map(([fleetOwner,weight])=>({owner:fleetOwner,weight}))
   .sort((a,b)=>a.owner.localeCompare(b.owner));
  const result=await this.ctx.storage.transaction(async tx=>{
   const requestKey="request:"+workId+":"+generation+":"+encodeURIComponent(owner)+":"+clientRequestId;
   const prior=await tx.get(requestKey);
   if(prior?.clientRequestId===clientRequestId){
    if(prior.workId!==workId||prior.generation!==generation||prior.batchSize!==batchSize)throw new Error("clientRequestId was already used for a different lease request");
    return prior.lease;
   }
   const epoch=await tx.get("epoch");
   if(!epoch||!epoch.active||epoch.workId!==workId||epoch.generation!==generation)throw new Error("Work epoch is stale or inactive");
   if((epoch.leaseRequestCount??0)>=MAX_LEASE_REQUESTS_PER_EPOCH)throw new Error("Lease request limit reached for this epoch; create a new workId before issuing more leases");
   epoch.activeLeaseCountByOwner ||= {};
   if((epoch.activeLeaseCountByOwner[owner]||0)>=MAX_ACTIVE_LEASES_PER_OWNER)throw Object.assign(new Error("Device has reached its outstanding lease limit; complete or allow an existing lease to expire before requesting more work"),{status:409});
   epoch.allocatedNoncesByOwner ||= {};
   const totalEpochNonces=epoch.endExclusive-epoch.startNonce;
   const totalWeight=fleet.reduce((sum,entry)=>sum+entry.weight,0);
   const quotas=fleet.map(entry=>{
    const exact=totalEpochNonces*(entry.weight/totalWeight);
    const allocation=Math.floor(exact);
    return {...entry,quota:allocation,remainder:exact-allocation};
   });
   let unallocated=totalEpochNonces-quotas.reduce((sum,entry)=>sum+entry.quota,0);
   const remainderOrder=[...quotas].sort((a,b)=>b.remainder-a.remainder||a.owner.localeCompare(b.owner));
   for(let i=0;i<unallocated;i++)remainderOrder[i%remainderOrder.length].quota++;
   const quotaByOwner=new Map(quotas.map(entry=>[entry.owner,entry.quota]));
   const allocatedByOwner=epoch.allocatedNoncesByOwner;
   const ownerQuota=quotaByOwner.get(owner)||0;
   const ownerAllocated=allocatedByOwner[owner]||0;
   const quotaRemaining=Math.max(0,ownerQuota-ownerAllocated);
   if(quotaRemaining<1)throw Object.assign(new Error("This device has consumed its current weighted fleet allocation; retry when the active fleet changes"),{status:409});
   const eligible=fleet.filter(entry=>
    (epoch.activeLeaseCountByOwner[entry.owner]||0)<MAX_ACTIVE_LEASES_PER_OWNER &&
    (quotaByOwner.get(entry.owner)||0)>(allocatedByOwner[entry.owner]||0)
   );
   eligible.sort((a,b)=>{
    const aProgress=(allocatedByOwner[a.owner]||0)/a.weight;
    const bProgress=(allocatedByOwner[b.owner]||0)/b.weight;
    return aProgress-bProgress||a.owner.localeCompare(b.owner);
   });
   if(eligible[0]?.owner!==owner)throw Object.assign(new Error("Waiting for the next weighted fleet lease turn; retry shortly"),{status:409});
   const grantedBatchSize=Math.min(batchSize,quotaRemaining,epoch.endExclusive-epoch.nextNonce);
   if(grantedBatchSize<1)throw new Error("Nonce space exhausted for this work epoch");
   const endExclusive=epoch.nextNonce+grantedBatchSize;
   const lease={leaseId:crypto.randomUUID(),workId,generation,owner,startNonce:epoch.nextNonce,endExclusive,batchSize:grantedBatchSize,issuedAt:Date.now()};
   epoch.nextNonce=endExclusive;
   epoch.leaseRequestCount=(epoch.leaseRequestCount??0)+1;
   epoch.activeLeaseCount=(epoch.activeLeaseCount||0)+1;
   epoch.activeLeaseCountByOwner[owner]=(epoch.activeLeaseCountByOwner[owner]||0)+1;
   epoch.allocatedNoncesByOwner[owner]=(epoch.allocatedNoncesByOwner[owner]||0)+grantedBatchSize;
   epoch.activeLeases ||= {};
   epoch.activeLeases[lease.leaseId]={owner,issuedAt:lease.issuedAt,requestKey};
   await tx.put("epoch",epoch);
   await tx.put(requestKey,{clientRequestId,workId,generation,batchSize,owner,lease,completedAt:null});
   await tx.put(leaseIndexKey(workId,generation,lease.leaseId),{owner,requestKey,completed:false,expired:false});
   return lease;
  });
  return json({ok:true,lease:result});
 }
 async validateLease(body){
  if(!body||typeof body!=="object")return bad("Lease validation is required");
  const workId=String(body.workId||"").toLowerCase();
  if(!hex64.test(workId))return bad("workId must be 32-byte hex");
  const generation=uint(body.generation,"generation",Number.MAX_SAFE_INTEGER);
  const owner=String(body.owner||"");
  if(owner.length<1||owner.length>128)return bad("owner must be 1–128 characters");
  const leaseId=String(body.leaseId||"");
  if(leaseId.length<8||leaseId.length>128)return bad("leaseId must be 8–128 characters");
  const result=await this.ctx.storage.transaction(async tx=>{
   const epoch=await tx.get("epoch");
   if(!epoch||epoch.active!==true||epoch.workId!==workId||epoch.generation!==generation)return {valid:false,stale:true};
   const indexKey=leaseIndexKey(workId,generation,leaseId);
   const index=await tx.get(indexKey);
   if(!index)return {valid:false,notFound:true};
   if(index.owner!==owner)return {valid:false,notFound:true};
   if(index.expired)return {valid:false,expired:true};
   if(index.completed)return {valid:false,completed:true};
   const record=await tx.get(index.requestKey);
   if(!record||record.completedAt)return {valid:false,completed:true};
   const now=Date.now();
   if(now-(record.lease?.issuedAt||now)>MAX_LEASE_AGE_MS){
    record.completedAt=now;record.expiredAt=now;
    await tx.put(index.requestKey,record);
    await tx.put(indexKey,{...index,completed:true,expired:true});
    epoch.activeLeaseCountByOwner ||= {};
    epoch.activeLeaseCountByOwner[owner]=Math.max(0,(epoch.activeLeaseCountByOwner[owner]||0)-1);
    epoch.activeLeases ||= {};
    delete epoch.activeLeases[leaseId];
    epoch.activeLeaseCount=Math.max(0,(epoch.activeLeaseCount||0)-1);
    epoch.completedLeaseCount=(epoch.completedLeaseCount||0)+1;
    epoch.expiredLeaseCount=(epoch.expiredLeaseCount||0)+1;
    await tx.put("epoch",epoch);
    return {valid:false,expired:true};
   }
   return {valid:true,lease:record.lease};
  });
  return json({ok:true,...result});
 }
 async completeLease(body){
  if(!body||typeof body!=="object")return bad("Lease completion is required");
  const workId=String(body.workId||"").toLowerCase();
  if(!hex64.test(workId))return bad("workId must be 32-byte hex");
  const generation=uint(body.generation,"generation",Number.MAX_SAFE_INTEGER);
  const owner=String(body.owner||"");
  if(owner.length<1||owner.length>128)return bad("owner must be 1–128 characters");
  const leaseId=String(body.leaseId||"");
  if(leaseId.length<8||leaseId.length>128)return bad("leaseId must be 8–128 characters");
  const result=await this.ctx.storage.transaction(async tx=>{
   const epoch=await tx.get("epoch");
   if(!epoch||epoch.workId!==workId||epoch.generation!==generation)return {completed:false,stale:true};
   const indexKey=leaseIndexKey(workId,generation,leaseId);
   const index=await tx.get(indexKey);
   if(!index||index.owner!==owner)return {completed:false,notFound:true};
   if(index.completed)return {completed:true,replayed:true,expired:index.expired===true,activeLeaseCount:epoch.activeLeaseCount||0};
   const record=await tx.get(index.requestKey);
   if(!record)return {completed:false,notFound:true};
   const now=Date.now();
   const expired=now-(record.lease?.issuedAt||now)>MAX_LEASE_AGE_MS;
   record.completedAt=now;
   if(expired)record.expiredAt=now;
   epoch.activeLeaseCountByOwner ||= {};
   epoch.activeLeaseCountByOwner[owner]=Math.max(0,(epoch.activeLeaseCountByOwner[owner]||0)-1);
   epoch.activeLeases ||= {};
   delete epoch.activeLeases[leaseId];
   await tx.put(index.requestKey,record);
   await tx.put(indexKey,{...index,completed:true,expired});
   epoch.activeLeaseCount=Math.max(0,(epoch.activeLeaseCount||0)-1);
   if(expired)epoch.expiredLeaseCount=(epoch.expiredLeaseCount||0)+1;
   else epoch.completedLeaseCount=(epoch.completedLeaseCount||0)+1;
   await tx.put("epoch",epoch);
   return expired
    ? {completed:false,expired:true,activeLeaseCount:epoch.activeLeaseCount}
    : {completed:true,replayed:false,activeLeaseCount:epoch.activeLeaseCount};
  });
  return json({ok:true,...result});
 }
 async claimCandidate(body){
  if(!body||typeof body!=="object")return bad("Candidate claim is required");
  const workId=String(body.workId||"").toLowerCase();
  if(!hex64.test(workId))return bad("workId must be 32-byte hex");
  const generation=uint(body.generation,"generation",Number.MAX_SAFE_INTEGER);
  const owner=String(body.owner||"");
  if(owner.length<1||owner.length>128)return bad("owner must be 1–128 characters");
  const leaseId=String(body.leaseId||"");
  if(leaseId.length<8||leaseId.length>128)return bad("leaseId must be 8–128 characters");
  const result=await this.ctx.storage.transaction(async tx=>{
   const epoch=await tx.get("epoch");
   if(!epoch||epoch.active!==true||epoch.workId!==workId||epoch.generation!==generation)return {claimed:false,stale:true};
   const indexKey=leaseIndexKey(workId,generation,leaseId);
   const index=await tx.get(indexKey);
   if(!index||index.owner!==owner)return {claimed:false,notFound:true};
   if(index.expired)return {claimed:false,expired:true};
   if(index.completed)return {claimed:false,completed:true};
   const record=await tx.get(index.requestKey);
   if(!record||record.completedAt)return {claimed:false,completed:true};
   const now=Date.now();
   if(now-(record.lease?.issuedAt||now)>MAX_LEASE_AGE_MS){
    record.completedAt=now;record.expiredAt=now;
    await tx.put(index.requestKey,record);
    await tx.put(indexKey,{...index,completed:true,expired:true});
    epoch.activeLeaseCountByOwner ||= {};
    epoch.activeLeaseCountByOwner[owner]=Math.max(0,(epoch.activeLeaseCountByOwner[owner]||0)-1);
    epoch.activeLeases ||= {};
    delete epoch.activeLeases[leaseId];
    epoch.activeLeaseCount=Math.max(0,(epoch.activeLeaseCount||0)-1);
    epoch.completedLeaseCount=(epoch.completedLeaseCount||0)+1;
    epoch.expiredLeaseCount=(epoch.expiredLeaseCount||0)+1;
    await tx.put("epoch",epoch);
    return {claimed:false,expired:true};
   }
   // Candidate selection and fleet-wide fencing are one atomic operation:
   // only one active lease can win, and expired/completed leases cannot submit.
   epoch.active=false;
   epoch.invalidatedAt=now;
   epoch.candidateLeaseId=leaseId;
   epoch.candidateOwner=owner;
   record.completedAt=now;
   await tx.put(index.requestKey,record);
   await tx.put(indexKey,{...index,completed:true,expired:false,candidateClaimed:true});
   // Fence every other outstanding lease in the same transaction. No stale
   // device may retain an active slot after the epoch has been claimed.
   epoch.activeLeases ||= {};
   let invalidatedLeaseCount=0;
   for(const [otherLeaseId,active] of Object.entries(epoch.activeLeases)){
    if(otherLeaseId===leaseId)continue;
    const otherRecord=await tx.get(active.requestKey);
    if(otherRecord&&!otherRecord.completedAt){
     otherRecord.completedAt=now;
     otherRecord.invalidatedAt=now;
     await tx.put(active.requestKey,otherRecord);
     const otherIndexKey=leaseIndexKey(workId,generation,otherLeaseId);
     const otherIndex=await tx.get(otherIndexKey);
     if(otherIndex)await tx.put(otherIndexKey,{...otherIndex,completed:true,expired:false,invalidated:true});
     invalidatedLeaseCount++;
    }
   }
   epoch.activeLeaseCountByOwner={};
   epoch.activeLeases={};
   epoch.activeLeaseCount=0;
   epoch.completedLeaseCount=(epoch.completedLeaseCount||0)+1;
   epoch.invalidatedLeaseCount=(epoch.invalidatedLeaseCount||0)+invalidatedLeaseCount;
   await tx.put("epoch",epoch);
   return {claimed:true,claimedAt:now,leaseId,owner};
  });
  return json({ok:true,...result});
 }
 async invalidateEpoch(body){
  const workId=String(body?.workId||"").toLowerCase();
  const generation=uint(body?.generation,"generation",Number.MAX_SAFE_INTEGER);
  const result=await this.ctx.storage.transaction(async tx=>{
   const epoch=await tx.get("epoch");
   if(!epoch||epoch.workId!==workId||epoch.generation!==generation)return false;
   epoch.active=false;epoch.invalidatedAt=Date.now();
   await tx.put("epoch",epoch);
   return true;
  });
  return json({ok:true,invalidated:result});
 }
}
