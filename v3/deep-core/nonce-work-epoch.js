// Mini Miner V3 — monotonic nonce leases for one immutable 76-byte header prefix.
// Leases are never recycled within an epoch, even if a device disconnects.
const NONCE_SPACE_END = 0x100000000;
export class NonceLeaseError extends Error {
  constructor(message){super(message);this.name="NonceLeaseError";}
}
export class NonceWorkEpoch {
  constructor({workId,startNonce=0,endExclusive=NONCE_SPACE_END}={}){
    if(typeof workId!=="string"||!workId.trim())throw new NonceLeaseError("A stable workId is required");
    if(!Number.isSafeInteger(startNonce)||!Number.isSafeInteger(endExclusive)||startNonce<0||endExclusive>NONCE_SPACE_END||endExclusive<=startNonce)throw new RangeError("Nonce range must be a non-empty subset of uint32 space");
    this.workId=workId;
    this.nextNonce=startNonce;
    this.endExclusive=endExclusive;
    this.nextLeaseId=1;
    this.leases=[];
    this.closed=false;
    this.closeReason=null;
  }
  allocate(owner,batchSize){
    if(this.closed)throw new NonceLeaseError("Work epoch is closed: "+this.closeReason);
    if(typeof owner!=="string"||!owner.trim())throw new NonceLeaseError("Lease owner is required");
    if(!Number.isSafeInteger(batchSize)||batchSize<1)throw new RangeError("Batch size must be a positive safe integer");
    if(this.nextNonce>=this.endExclusive)return null;
    const start=this.nextNonce,count=Math.min(batchSize,this.endExclusive-start),endExclusive=start+count;
    const lease=Object.freeze({leaseId:this.nextLeaseId++,workId:this.workId,owner,startNonce:start>>>0,count,endExclusive});
    this.nextNonce=endExclusive;
    this.leases.push(lease);
    return lease;
  }
  isLeaseCurrent(lease){
    return !this.closed&&!!lease&&lease.workId===this.workId&&this.leases.some(item=>item.leaseId===lease.leaseId);
  }
  invalidate(reason="work changed"){
    if(this.closed)return false;
    this.closed=true;
    this.closeReason=String(reason);
    return true;
  }
  snapshot(){
    return Object.freeze({workId:this.workId,closed:this.closed,closeReason:this.closeReason,nextNonce:this.nextNonce,endExclusive:this.endExclusive,leasedNonces:this.nextNonce-(this.leases[0]?.startNonce??this.nextNonce),leaseCount:this.leases.length,remainingNonces:this.endExclusive-this.nextNonce});
  }
}
