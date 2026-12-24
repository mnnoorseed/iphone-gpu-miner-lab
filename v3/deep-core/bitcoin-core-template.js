// Mini Miner V3 — strict Bitcoin Core getblocktemplate adapter.
// It validates template metadata and constructs the canonical 76-byte header prefix.
// Coinbase transaction construction and consensus validation are separate later stages.
import {compactBitsToTargetHex,decodeHex,sha256dBytes,concatBytes,hashMeetsTarget} from "../../stratum-core.js";
import {buildCoinbaseTransaction} from "./coinbase-transaction.js";
import {getTransactionIdentifiers} from "./transaction-identifiers.js";

const HEX=/^[0-9a-f]+$/i;
function requireHex(value,bytes,label){if(typeof value!=="string"||value.length!==bytes*2||!HEX.test(value))throw new TypeError(label+" must be "+bytes+" bytes of hex");return value.toLowerCase();}
function requireUInt(value,label,max=0xffffffff){if(!Number.isSafeInteger(value)||value<0||value>max)throw new RangeError(label+" must be an unsigned integer");return value;}
function reverse(bytes){return Uint8Array.from(bytes).reverse();}
function u32le(value){const out=new Uint8Array(4);new DataView(out.buffer).setUint32(0,value>>>0,true);return out;}

export function parseBitcoinCoreTemplate(input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw new TypeError("getblocktemplate result must be an object");
 const version=requireUInt(input.version,"version");
 const height=requireUInt(input.height,"height");
 const curtime=requireUInt(input.curtime,"curtime");
 const mintime=requireUInt(input.mintime,"mintime");
 if(curtime<mintime)throw new RangeError("curtime must not be earlier than mintime");
 const previousblockhash=requireHex(input.previousblockhash,32,"previousblockhash");
 const bits=requireHex(input.bits,4,"bits");
 const target=requireHex(input.target,32,"target");
 const decodedTarget=compactBitsToTargetHex(bits);
 if(decodedTarget!==target)throw new Error("GBT target does not match compact nBits target");
 if(!Array.isArray(input.transactions))throw new TypeError("transactions must be an array");
 const transactions=input.transactions.map((tx,index)=>{
  if(!tx||typeof tx!=="object"||Array.isArray(tx))throw new TypeError("transaction "+index+" must be an object");
  const data=String(tx.data??"").toLowerCase();
  if(!data.length||data.length%2||!HEX.test(data))throw new TypeError("transaction "+index+" data must be non-empty hex");
  const txid=requireHex(tx.txid,32,"transaction "+index+" txid");
  const wtxid=tx.hash===undefined?null:requireHex(tx.hash,32,"transaction "+index+" wtxid");
  const depends=tx.depends??[];
  if(!Array.isArray(depends)||depends.some((n,i)=>!Number.isInteger(n)||n<1||n>index||(i>0&&n<=depends[i-1])))throw new TypeError("transaction "+index+" has invalid depends indexes (must reference earlier transactions in ascending order)");
  const fee=tx.fee===undefined?null:requireUInt(tx.fee,"transaction "+index+" fee",Number.MAX_SAFE_INTEGER);
  const weight=tx.weight===undefined?null:requireUInt(tx.weight,"transaction "+index+" weight",Number.MAX_SAFE_INTEGER);
  return Object.freeze({data,txid,wtxid,depends:Object.freeze([...depends]),fee,weight});
 });
 if(!Array.isArray(input.rules)||input.rules.some(rule=>typeof rule!=="string"))throw new TypeError("rules must be an array of strings");
 const coinbasevalue=input.coinbasevalue===undefined?null:requireUInt(input.coinbasevalue,"coinbasevalue",Number.MAX_SAFE_INTEGER);
 let coinbasetxn=null;
 if(input.coinbasetxn!==undefined){
  const tx=input.coinbasetxn;
  if(!tx||typeof tx!=="object"||Array.isArray(tx))throw new TypeError("coinbasetxn must be an object");
  coinbasetxn=Object.freeze({data:String(tx.data??"").toLowerCase(),txid:requireHex(tx.txid,32,"coinbasetxn txid"),wtxid:tx.hash===undefined?null:requireHex(tx.hash,32,"coinbasetxn wtxid")});
  if(!coinbasetxn.data.length||coinbasetxn.data.length%2||!HEX.test(coinbasetxn.data))throw new TypeError("coinbasetxn data must be non-empty hex");
 }
 if(coinbasevalue===null&&coinbasetxn===null)throw new TypeError("Template must provide coinbasevalue or coinbasetxn");
 const workid=input.workid===undefined?null:(typeof input.workid==="string"&&input.workid.length?input.workid:(()=>{throw new TypeError("workid must be a non-empty string");})());
 const defaultWitnessCommitment=input.default_witness_commitment===undefined?null:String(input.default_witness_commitment).toLowerCase();
 if(defaultWitnessCommitment!==null&&(!defaultWitnessCommitment.length||defaultWitnessCommitment.length%2||!HEX.test(defaultWitnessCommitment)))throw new TypeError("default_witness_commitment must be hex");
 const coinbaseaux=input.coinbaseaux??{};
 if(!coinbaseaux||typeof coinbaseaux!=="object"||Array.isArray(coinbaseaux))throw new TypeError("coinbaseaux must be an object");
 if(coinbaseaux.flags!==undefined&&(!/^(?:[0-9a-f]{2})*$/i.test(coinbaseaux.flags)))throw new TypeError("coinbaseaux.flags must be hex bytes");
 return Object.freeze({
  version,height,curtime,mintime,previousblockhash,bits,target,transactions:Object.freeze(transactions),
  rules:Object.freeze([...input.rules]),coinbasevalue,coinbasetxn,workid,defaultWitnessCommitment,
  coinbaseFlags:String(coinbaseaux.flags??"").toLowerCase()
 });
}

// GBT txids are displayed big-endian hex; Merkle nodes are serialized in Bitcoin's
// internal byte order. SHA-256d returns those raw internal bytes.
export async function computeTemplateMerkleRoot(txids){
 if(!Array.isArray(txids)||txids.length<1)throw new TypeError("At least the coinbase txid is required");
 let layer=txids.map((txid,index)=>reverse(decodeHex(requireHex(txid,32,"txid "+index),"txid")));
 while(layer.length>1){
  const next=[];
  for(let i=0;i<layer.length;i+=2){
   const right=layer[i+1]??layer[i];
   next.push(await sha256dBytes(concatBytes(layer[i],right)));
  }
  layer=next;
 }
 return layer[0];
}

export function buildHeaderPrefixFromTemplate(template,merkleRootInternal){
 if(!template||typeof template!=="object")throw new TypeError("Validated block template is required");
 if(!(merkleRootInternal instanceof Uint8Array)||merkleRootInternal.length!==32)throw new TypeError("Merkle root must be 32 internal-order bytes");
 return concatBytes(
  u32le(requireUInt(template.version,"version")),
  reverse(decodeHex(requireHex(template.previousblockhash,32,"previousblockhash"))),
  merkleRootInternal,
  u32le(requireUInt(template.curtime,"curtime")),
  reverse(decodeHex(requireHex(template.bits,4,"bits")))
 );
}

function compactSize(n){
 if(!Number.isSafeInteger(n)||n<0)throw new RangeError("Transaction count must be a non-negative safe integer");
 if(n<0xfd)return Uint8Array.of(n);
 if(n<=0xffff){const b=new Uint8Array(3);b[0]=0xfd;new DataView(b.buffer).setUint16(1,n,true);return b;}
 if(n<=0xffffffff){const b=new Uint8Array(5);b[0]=0xfe;new DataView(b.buffer).setUint32(1,n,true);return b;}
 throw new RangeError("Transaction count exceeds supported CompactSize range");
}
function bytesHex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function reverseBytes(bytes){return Uint8Array.from(bytes).reverse();}

// Assemble a complete serialized block candidate. Bitcoin Core's submitblock
// remains the final consensus validator; this function does not claim consensus validation.
export async function assembleBlockCandidate(template,{
 payoutScriptHex=null,payoutAddress=null,extranonce1Hex="",extranonce2Hex="",witnessReservedValueHex="00".repeat(32),coinbaseVersion=2,nonce=0
}={}){
 if(!template||typeof template!=="object"||!Array.isArray(template.transactions))throw new TypeError("Validated block template is required");
 if(!Number.isInteger(nonce)||nonce<0||nonce>0xffffffff)throw new RangeError("Block nonce must be uint32");
 let coinbaseRaw,coinbaseTxid,coinbaseIds;
 if(template.coinbasetxn){
  if(template.coinbasevalue!==null)throw new TypeError("Template must not contain both coinbasevalue and coinbasetxn");
  coinbaseRaw=decodeHex(template.coinbasetxn.data,"coinbase transaction");
  coinbaseIds=await getTransactionIdentifiers(coinbaseRaw);
  coinbaseTxid=coinbaseIds.txid;
  if(coinbaseTxid!==template.coinbasetxn.txid)throw new Error("Supplied coinbasetxn txid does not match its serialized bytes");
  if(template.coinbasetxn.wtxid&&coinbaseIds.wtxid!==template.coinbasetxn.wtxid)throw new Error("Supplied coinbasetxn wtxid does not match its serialized bytes");
 }else{
  const coinbase=await buildCoinbaseTransaction(template,{payoutScriptHex,payoutAddress,extranonce1Hex,extranonce2Hex,witnessReservedValueHex,version:coinbaseVersion});
  coinbaseRaw=decodeHex(coinbase.rawHex,"constructed coinbase transaction");
  coinbaseIds=await getTransactionIdentifiers(coinbaseRaw);
  coinbaseTxid=coinbase.txid;
  if(coinbaseIds.txid!==coinbaseTxid)throw new Error("Constructed coinbase txid mismatch");
 }
 if(template.defaultWitnessCommitment!==null){
  const reserved=coinbaseIds.witnessStacks?.[0];
  if(!coinbaseIds.hasWitness||!reserved||reserved.length!==1||reserved[0].length!==32||reserved[0].some(byte=>byte!==0))throw new Error("Coinbase witness must contain exactly one zeroed 32-byte reserved value");
 }else if(coinbaseIds.hasWitness){
  throw new Error("Coinbase has witness data but the template has no witness commitment");
 }
 const transactionBytes=[],transactionTxids=[],transactionWtxids=[];let hasWitnessTransactions=false;
 for(let i=0;i<template.transactions.length;i++){
  const tx=template.transactions[i];
  const raw=decodeHex(tx.data,"template transaction "+i);
  const ids=await getTransactionIdentifiers(raw);
  if(ids.txid!==tx.txid)throw new Error("Template transaction "+i+" txid does not match its serialized bytes");
  if(tx.wtxid&&ids.wtxid!==tx.wtxid)throw new Error("Template transaction "+i+" wtxid does not match its serialized bytes");
  transactionBytes.push(raw);transactionTxids.push(tx.txid);transactionWtxids.push(ids.wtxid);hasWitnessTransactions=hasWitnessTransactions||ids.hasWitness;
 }
 if(template.defaultWitnessCommitment!==null){
  const commitmentScript=decodeHex(template.defaultWitnessCommitment,"default witness commitment");
  const prefix=Uint8Array.of(0x6a,0x24,0xaa,0x21,0xa9,0xed);
  if(commitmentScript.length<38||prefix.some((v,i)=>commitmentScript[i]!==v))throw new TypeError("Default witness commitment script has an invalid BIP141 prefix");
  const witnessRoot=await computeTemplateMerkleRoot(["00".repeat(32),...transactionWtxids]);
  const expectedCommitment=await sha256dBytes(concatBytes(witnessRoot,new Uint8Array(32)));
  if(expectedCommitment.some((v,i)=>v!==commitmentScript[6+i]))throw new Error("Default witness commitment does not match the template transaction witness Merkle root");
 }else if(hasWitnessTransactions){
  throw new Error("Template contains SegWit transactions but no default witness commitment");
 }
 const merkleRoot=await computeTemplateMerkleRoot([coinbaseTxid,...transactionTxids]);
 const prefix=buildHeaderPrefixFromTemplate(template,merkleRoot);
 const header=new Uint8Array(80);header.set(prefix);new DataView(header.buffer).setUint32(76,nonce,true);
 const block=concatBytes(header,compactSize(1+transactionBytes.length),coinbaseRaw,...transactionBytes);
 return Object.freeze({
  headerHex:bytesHex(header),merkleRootHex:bytesHex(merkleRoot),coinbaseTxid,
  transactionCount:1+transactionBytes.length,nonce,target:template.target,bits:template.bits,
  blockHex:bytesHex(block),blockBytes:block.length
 });
}

export async function verifyBlockCandidate(candidate){
 if(!candidate||typeof candidate!=="object")throw new TypeError("Block candidate is required");
 const header=decodeHex(candidate.headerHex,"candidate block header",80);
 const target=requireHex(candidate.target,32,"candidate network target");
 const digest=await sha256dBytes(header);
 return Object.freeze({
  meetsNetworkTarget:hashMeetsTarget(digest,target),
  blockHash:bytesHex(reverseBytes(digest)),
  target,
  headerHex:bytesHex(header)
 });
}
