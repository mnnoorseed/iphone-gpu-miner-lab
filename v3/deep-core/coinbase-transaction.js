// Mini Miner V3 — deterministic coinbase serialization for Bitcoin Core templates.
// This builds a coinbase only from a validated template with coinbasevalue; it never
// imports a pool-supplied coinbasetxn or handles private keys.
import {decodeHex,concatBytes,sha256dBytes} from "../../stratum-core.js";
import {decodeBitcoinAddress} from "./bitcoin-address.js";

function compactSize(n){
  if(!Number.isSafeInteger(n)||n<0)throw new RangeError("CompactSize value must be a non-negative safe integer");
  if(n<0xfd)return Uint8Array.of(n);
  if(n<=0xffff){const b=new Uint8Array(3);b[0]=0xfd;new DataView(b.buffer).setUint16(1,n,true);return b;}
  if(n<=0xffffffff){const b=new Uint8Array(5);b[0]=0xfe;new DataView(b.buffer).setUint32(1,n,true);return b;}
  const b=new Uint8Array(9);b[0]=0xff;new DataView(b.buffer).setBigUint64(1,BigInt(n),true);return b;
}
function u32le(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n>>>0,true);return b;}
function u64le(n){if(typeof n!=="bigint"||n<0n||n>0xffffffffffffffffn)throw new RangeError("Output value must fit uint64");const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,n,true);return b;}
function pushData(bytes){
  if(bytes.length===0)return Uint8Array.of(0);
  if(bytes.length<=75)return concatBytes(Uint8Array.of(bytes.length),bytes);
  if(bytes.length<=255)return concatBytes(Uint8Array.of(0x4c,bytes.length),bytes);
  if(bytes.length<=65535)return concatBytes(Uint8Array.of(0x4d,bytes.length&255,bytes.length>>>8),bytes);
  throw new RangeError("Coinbase script push is too large");
}
function encodeScriptNumber(n){
  if(!Number.isSafeInteger(n)||n<0)throw new RangeError("Block height must be a non-negative safe integer");
  if(n===0)return new Uint8Array();
  const out=[];let x=BigInt(n);
  while(x>0n){out.push(Number(x&255n));x>>=8n;}
  if(out[out.length-1]&0x80)out.push(0);
  return Uint8Array.from(out);
}
function reverse(bytes){return Uint8Array.from(bytes).reverse();}
function hex(bytes){return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
function requireHexBytes(value,label,maxBytes=10000){
  if(typeof value!=="string"||value.length%2||!/^[0-9a-f]*$/i.test(value)||value.length/2>maxBytes)throw new TypeError(label+" must be valid bounded hex");
  return decodeHex(value,label);
}
function serializeOutputs(outputs){
  return concatBytes(compactSize(outputs.length),...outputs.flatMap(o=>[u64le(o.value),compactSize(o.script.length),o.script]));
}
function serializeInput(scriptSig){
  return concatBytes(new Uint8Array(32),Uint8Array.of(0xff,0xff,0xff,0xff),compactSize(scriptSig.length),scriptSig,Uint8Array.of(0xff,0xff,0xff,0xff));
}
function serializeBase(version,input,outputs,lockTime){
  return concatBytes(u32le(version),compactSize(1),input,serializeOutputs(outputs),u32le(lockTime));
}

export async function buildCoinbaseTransaction(template,{
  payoutScriptHex=null,payoutAddress=null,extranonce1Hex="",extranonce2Hex="",witnessReservedValueHex="00".repeat(32),version=2
}={}){
  if(!template||typeof template!=="object"||!Number.isSafeInteger(template.height)||template.height<0)throw new TypeError("A validated Bitcoin Core template is required");
  if(template.coinbasevalue===null||template.coinbasevalue===undefined)throw new TypeError("Custom coinbase construction requires template.coinbasevalue");
  if(template.coinbasetxn)throw new TypeError("Template supplied coinbasetxn; custom coinbase construction is not applicable");
  if(!Number.isInteger(version)||version<1||version>0xffffffff)throw new RangeError("Coinbase transaction version must be uint32");
  if((payoutScriptHex===null)===(payoutAddress===null))throw new TypeError("Provide exactly one of payoutScriptHex or payoutAddress");
  const payoutScript=payoutAddress!==null?decodeHex((await decodeBitcoinAddress(payoutAddress)).scriptPubKeyHex,"decoded payout scriptPubKey"):requireHexBytes(payoutScriptHex,"payout scriptPubKey");
  if(!payoutScript.length)throw new TypeError("Payout scriptPubKey cannot be empty");
  const extranonce1=requireHexBytes(extranonce1Hex,"extranonce1",32);
  const extranonce2=requireHexBytes(extranonce2Hex,"extranonce2",32);
  const flags=requireHexBytes(template.coinbaseFlags??"","coinbase flags",64);
  const height=template.height;
  const heightScript=height>=1&&height<=16?Uint8Array.of(0x50+height):pushData(encodeScriptNumber(height));
  const scriptSig=concatBytes(heightScript,flags,extranonce1,extranonce2);
  if(scriptSig.length<2||scriptSig.length>100)throw new RangeError("Coinbase scriptSig must be 2–100 bytes");
  const coinbaseValue=BigInt(template.coinbasevalue);
  if(coinbaseValue<0n||coinbaseValue>21000000n*100000000n)throw new RangeError("Coinbase value exceeds Bitcoin's 21-million-BTC monetary bound");
  const outputs=[{value:coinbaseValue,script:payoutScript}];
  const commitmentHex=template.defaultWitnessCommitment??null;
  let witnessReserved=null;
  if(commitmentHex!==null){
    const commitment=requireHexBytes(commitmentHex,"default witness commitment",10000);
    const prefix=Uint8Array.of(0x6a,0x24,0xaa,0x21,0xa9,0xed);
    if(commitment.length<38||prefix.some((v,i)=>commitment[i]!==v))throw new TypeError("default witness commitment has an invalid BIP141 commitment prefix");
    outputs.push({value:0n,script:commitment});
    witnessReserved=decodeHex(witnessReservedValueHex,"witness reserved value",32);
    if(witnessReserved.some(byte=>byte!==0))throw new TypeError("Bitcoin Core default witness commitment requires the zeroed 32-byte reserved value");
  }
  const input=serializeInput(scriptSig);
  const stripped=serializeBase(version,input,outputs,0);
  let full=stripped;
  if(witnessReserved){
    // Insert marker/flag after version, then serialize the single input witness stack.
    const witness=concatBytes(compactSize(1),compactSize(32),witnessReserved);
    full=concatBytes(stripped.subarray(0,4),Uint8Array.of(0x00,0x01),compactSize(1),input,serializeOutputs(outputs),witness,u32le(0));
  }
  const txid=hex(reverse(await sha256dBytes(stripped)));
  const wtxid=witnessReserved?hex(reverse(await sha256dBytes(full))):txid;
  return Object.freeze({
    version,scriptSigHex:hex(scriptSig),txid,wtxid,rawHex:hex(full),strippedHex:hex(stripped),
    outputValue:coinbaseValue.toString(),hasWitnessCommitment:!!witnessReserved,
    witnessReservedValueHex:witnessReserved?hex(witnessReserved):null
  });
}
