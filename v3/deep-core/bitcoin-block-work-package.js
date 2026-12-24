// V3 end-to-end Bitcoin work package: immutable header prefix, nonce leases,
// independent CPU candidate verification, full block assembly, and guarded submitblock.
import {sha256dBytes,decodeHex,hashMeetsTarget} from "../../stratum-core.js";
import {NonceWorkEpoch} from "./nonce-work-epoch.js";
import {computeSha256Midstate,sha256dHeaderWithMidstate,buildHeaderWithNonce,digestHex} from "./sha256d-midstate.js";
import {assembleBlockCandidate,verifyBlockCandidate} from "./bitcoin-core-template.js";
function bytesHex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
export class BitcoinBlockWorkPackage{
 static async create(template,coinbaseOptions={},{
  nonceStart=0,nonceEndExclusive=0x100000000
 }={}){
  if(!template||typeof template!=="object")throw new TypeError("Validated Bitcoin Core template is required");
  const seed=await assembleBlockCandidate(template,{...coinbaseOptions,nonce:0});
  const header=decodeHex(seed.headerHex,"seed block header",80);
  const headerPrefix=header.slice(0,76);
  const workId=bytesHex(await sha256dBytes(headerPrefix));
  const epoch=new NonceWorkEpoch({workId,startNonce:nonceStart,endExclusive:nonceEndExclusive});
  return new BitcoinBlockWorkPackage(template,coinbaseOptions,headerPrefix,epoch);
 }
 constructor(template,coinbaseOptions,headerPrefix,epoch){
  this.template=template;
  this.coinbaseOptions=Object.freeze({...coinbaseOptions});
  this.headerPrefix=headerPrefix.slice();
  this.midstate=computeSha256Midstate(this.headerPrefix);
  this.target=template.target;
  this.epoch=epoch;
  this.workId=epoch.workId;
  Object.freeze(this.coinbaseOptions);
 }
 get headerPrefixHex(){return bytesHex(this.headerPrefix);}
 lease(owner,batchSize){return this.epoch.allocate(owner,batchSize);}
 adoptLease(lease){return this.epoch.adoptLease(lease);}
 isLeaseCurrent(lease){return this.epoch.isLeaseCurrent(lease);}
 verifyNonce(lease,nonce){
  if(!this.epoch.isLeaseCurrent(lease))throw new Error("Nonce lease is stale or belongs to another work epoch");
  if(!Number.isInteger(nonce)||nonce<lease.startNonce||nonce>=lease.endExclusive)throw new RangeError("Nonce is outside the supplied lease");
  const header=buildHeaderWithNonce(this.headerPrefix,nonce);
  const digest=sha256dHeaderWithMidstate(header,this.midstate);
  return Object.freeze({workId:this.workId,nonce,digestHex:digestHex(digest),meetsNetworkTarget:hashMeetsTarget(digest,this.target)});
 }
 async buildCandidate(lease,nonce){
  const local=this.verifyNonce(lease,nonce);
  if(!local.meetsNetworkTarget)return Object.freeze({found:false,verification:local,candidate:null});
  const candidate=await assembleBlockCandidate(this.template,{...this.coinbaseOptions,nonce});
  if(!this.epoch.isLeaseCurrent(lease))throw new Error("Nonce lease became stale during block assembly");
  const independent=await verifyBlockCandidate(candidate);
  if(!this.epoch.isLeaseCurrent(lease))throw new Error("Nonce lease became stale during independent verification");
  if(!independent.meetsNetworkTarget||independent.blockHash!==bytesHex(Uint8Array.from(decodeHex(local.digestHex,"local digest")).reverse())){
   throw new Error("Independent block candidate verification disagrees with the CPU midstate reference");
  }
  return Object.freeze({found:true,verification:local,independent,candidate});
 }
 async submitCandidate(lease,nonce,rpcClient){
  if(!rpcClient||typeof rpcClient.submitBlock!=="function")throw new TypeError("A Bitcoin Core RPC client is required");
  const result=await this.buildCandidate(lease,nonce);
  if(!result.found)return Object.freeze({submitted:false,accepted:false,reason:"Candidate does not meet the Bitcoin network target",verification:result.verification});
  if(!this.epoch.isLeaseCurrent(lease))throw new Error("Nonce lease became stale before block submission");
  this.invalidate("network block candidate found; submission pending");
  const submission=await rpcClient.submitBlock(result.candidate.blockHex,this.template.workid??null);
  return Object.freeze({submitted:true,accepted:submission.accepted,reason:submission.reason,blockHash:result.independent.blockHash,verification:result.independent});
 }
 invalidate(reason="template changed"){return this.epoch.invalidate(reason);}
 snapshot(){return this.epoch.snapshot();}
}
