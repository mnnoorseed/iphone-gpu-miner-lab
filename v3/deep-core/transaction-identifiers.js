// Bitcoin transaction identifier parser: txid excludes witness; wtxid includes it.
import {sha256dBytes,concatBytes,decodeHex} from "../../stratum-core.js";
function reverse(bytes){return Uint8Array.from(bytes).reverse();}
function hex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function requireRange(bytes,offset,length,label){
 if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||offset+length>bytes.length)throw new RangeError("Truncated transaction while reading "+label);
}
function readCompactSize(bytes,offset,label){
 requireRange(bytes,offset,1,label+" CompactSize");
 const marker=bytes[offset];
 if(marker<0xfd)return {value:marker,next:offset+1};
 const width=marker===0xfd?2:marker===0xfe?4:8;
 requireRange(bytes,offset+1,width,label+" CompactSize payload");
 const view=new DataView(bytes.buffer,bytes.byteOffset+offset+1,width);
 let value;
 if(width===2)value=view.getUint16(0,true);
 else if(width===4)value=view.getUint32(0,true);
 else{const big=view.getBigUint64(0,true);if(big>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError(label+" CompactSize exceeds safe integer range");value=Number(big);}
 if((marker===0xfd&&value<0xfd)||(marker===0xfe&&value<=0xffff)||(marker===0xff&&value<=0xffffffff))throw new TypeError("Non-canonical "+label+" CompactSize");
 return {value,next:offset+1+width};
}
function readVarBytes(bytes,offset,label){
 const size=readCompactSize(bytes,offset,label);
 requireRange(bytes,size.next,size.value,label+" bytes");
 return {next:size.next+size.value};
}
export function stripWitnessTransaction(raw){
 if(!(raw instanceof Uint8Array)||raw.length<10)throw new TypeError("Raw transaction must be a Uint8Array of at least 10 bytes");
 requireRange(raw,0,4,"version");
 let offset=4,hasWitness=false;
 if(raw[offset]===0){
  requireRange(raw,offset,2,"witness marker and flag");
  if(raw[offset+1]===0)throw new TypeError("Transaction has a zero witness flag");
  if(raw[offset+1]!==1)throw new TypeError("Unsupported transaction witness flag");
  hasWitness=true;offset+=2;
 }
 const inputCountStart=offset;
 const inputCount=readCompactSize(raw,offset,"input count");offset=inputCount.next;
 if(inputCount.value<1||inputCount.value>100000)throw new RangeError("Transaction input count is outside supported bounds");
 for(let i=0;i<inputCount.value;i++){
  requireRange(raw,offset,36,"input "+i+" outpoint");offset+=36;
  const script=readVarBytes(raw,offset,"input "+i+" scriptSig");offset=script.next;
  requireRange(raw,offset,4,"input "+i+" sequence");offset+=4;
 }
 const outputsStart=offset;
 const outputCount=readCompactSize(raw,offset,"output count");offset=outputCount.next;
 if(outputCount.value<1||outputCount.value>100000)throw new RangeError("Transaction output count is outside supported bounds");
 for(let i=0;i<outputCount.value;i++){
  requireRange(raw,offset,8,"output "+i+" value");offset+=8;
  const script=readVarBytes(raw,offset,"output "+i+" scriptPubKey");offset=script.next;
 }
 const outputsEnd=offset;
 let witnessItems=0;const witnessStacks=[];
 if(hasWitness){
  for(let i=0;i<inputCount.value;i++){
   const stack=readCompactSize(raw,offset,"input "+i+" witness item count");offset=stack.next;
   if(stack.value>100000)throw new RangeError("Witness stack item count is outside supported bounds");
   if(stack.value>0)witnessItems++;
   const items=[];
   for(let j=0;j<stack.value;j++){
    const item=readCompactSize(raw,offset,"input "+i+" witness item "+j);
    requireRange(raw,item.next,item.value,"input "+i+" witness item "+j);
    items.push(raw.slice(item.next,item.next+item.value));offset=item.next+item.value;
   }
   witnessStacks.push(Object.freeze(items));
  }
  if(witnessItems===0)throw new TypeError("Witness marker/flag present but every input witness is empty");
 }
 const lockTimeStart=offset;requireRange(raw,offset,4,"locktime");offset+=4;
 if(offset!==raw.length)throw new TypeError("Raw transaction has trailing bytes");
 const stripped=hasWitness?concatBytes(raw.subarray(0,4),raw.subarray(inputCountStart,outputsEnd),raw.subarray(lockTimeStart,lockTimeStart+4)):raw.slice();
 return Object.freeze({strippedBytes:stripped,hasWitness,witnessStacks:Object.freeze(witnessStacks)});
}
export async function getTransactionIdentifiers(raw){
 const parsed=stripWitnessTransaction(raw);
 const txid=hex(reverse(await sha256dBytes(parsed.strippedBytes)));
 const wtxid=hex(reverse(await sha256dBytes(raw)));
 return Object.freeze({...parsed,txid,wtxid});
}
export function transactionFromHex(value,label="transaction"){
 return decodeHex(value,label);
}
