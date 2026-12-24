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
    this.startNonce=startNonce;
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
  adoptLease(lease){
    if(this.closed)throw new NonceLeaseError("Work epoch is closed: "+this.closeReason);
    if(!lease||typeof lease!=="object"||lease.workId!==this.workId)throw new NonceLeaseError("Remote lease belongs to another work epoch");
    if((typeof lease.leaseId!=="string"&& !Number.isSafeInteger(lease.leaseId))||!lease.leaseId)throw new NonceLeaseError("Remote lease ID is invalid");
    if(typeof lease.owner!=="string"||!lease.owner.trim())throw new NonceLeaseError("Remote lease owner is required");
    const start=lease.startNonce,end=lease.endExclusive,count=lease.batchSize??lease.count;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||!Number.isSafeInteger(count)||start<0||end<=start||end>this.endExclusive||end-start!==count)throw new NonceLeaseError("Remote lease range is invalid");
    if(start<this.startNonce)throw new NonceLeaseError("Remote lease starts before the epoch range");
    const existing=this.leases.find(item=>item.leaseId===lease.leaseId);
    if(existing){
      if(existing.owner!==lease.owner||existing.startNonce!==start||existing.endExclusive!==end)throw new NonceLeaseError("Remote lease ID was reused with different range data");
      return existing;
    }
    if(this.leases.some(item=>start<item.endExclusive&&end>item.startNonce))throw new NonceLeaseError("Remote lease overlaps an already registered nonce range");
    const adopted=Object.freeze({...lease,count});
    this.leases.push(adopted);
    this.nextNonce=Math.max(this.nextNonce,end);
    return adopted;
  }
  isLeaseCurrent(lease){
    if(this.closed||!lease||lease.workId!==this.workId)return false;
    const item=this.leases.find(entry=>entry.leaseId===lease.leaseId);
    if(!item)return false;
    const count=lease.batchSize??lease.count;
    const itemCount=item.batchSize??item.count;
    return item.owner===lease.owner&&item.startNonce===lease.startNonce&&item.endExclusive===lease.endExclusive&&itemCount===count;
  }
  invalidate(reason="work changed"){
    if(this.closed)return false;
    this.closed=true;
    this.closeReason=String(reason);
    return true;
  }
  snapshot(){
    return Object.freeze({workId:this.workId,closed:this.closed,closeReason:this.closeReason,nextNonce:this.nextNonce,endExclusive:this.endExclusive,leasedNonces:this.leases.reduce((sum,lease)=>sum+(lease.count??lease.batchSize??0),0),leaseCount:this.leases.length,remainingNonces:this.endExclusive-this.nextNonce});
  }
}
