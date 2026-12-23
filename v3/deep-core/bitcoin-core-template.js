// Mini Miner V3 — strict Bitcoin Core getblocktemplate adapter.
// It validates template metadata and constructs the canonical 76-byte header prefix.
// Coinbase transaction construction and consensus validation are separate later stages.
import {compactBitsToTargetHex,decodeHex,sha256dBytes,concatBytes} from "../../stratum-core.js";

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
  const depends=tx.depends??[];
  if(!Array.isArray(depends)||depends.some((n,i)=>!Number.isInteger(n)||n<1||n>index||(i>0&&n<=depends[i-1])))throw new TypeError("transaction "+index+" has invalid depends indexes (must reference earlier transactions in ascending order)");
  const fee=tx.fee===undefined?null:requireUInt(tx.fee,"transaction "+index+" fee",Number.MAX_SAFE_INTEGER);
  const weight=tx.weight===undefined?null:requireUInt(tx.weight,"transaction "+index+" weight",Number.MAX_SAFE_INTEGER);
  return Object.freeze({data,txid,depends:Object.freeze([...depends]),fee,weight});
 });
 if(!Array.isArray(input.rules)||input.rules.some(rule=>typeof rule!=="string"))throw new TypeError("rules must be an array of strings");
 const coinbasevalue=input.coinbasevalue===undefined?null:requireUInt(input.coinbasevalue,"coinbasevalue",Number.MAX_SAFE_INTEGER);
 let coinbasetxn=null;
 if(input.coinbasetxn!==undefined){
  const tx=input.coinbasetxn;
  if(!tx||typeof tx!=="object"||Array.isArray(tx))throw new TypeError("coinbasetxn must be an object");
  coinbasetxn=Object.freeze({data:String(tx.data??"").toLowerCase(),txid:requireHex(tx.txid,32,"coinbasetxn txid")});
  if(!coinbasetxn.data.length||coinbasetxn.data.length%2||!HEX.test(coinbasetxn.data))throw new TypeError("coinbasetxn data must be non-empty hex");
 }
 if(coinbasevalue===null&&coinbasetxn===null)throw new TypeError("Template must provide coinbasevalue or coinbasetxn");
 const defaultWitnessCommitment=input.default_witness_commitment===undefined?null:String(input.default_witness_commitment).toLowerCase();
 if(defaultWitnessCommitment!==null&&(!defaultWitnessCommitment.length||defaultWitnessCommitment.length%2||!HEX.test(defaultWitnessCommitment)))throw new TypeError("default_witness_commitment must be hex");
 const coinbaseaux=input.coinbaseaux??{};
 if(!coinbaseaux||typeof coinbaseaux!=="object"||Array.isArray(coinbaseaux))throw new TypeError("coinbaseaux must be an object");
 if(coinbaseaux.flags!==undefined&&(!/^(?:[0-9a-f]{2})*$/i.test(coinbaseaux.flags)))throw new TypeError("coinbaseaux.flags must be hex bytes");
 return Object.freeze({
  version,height,curtime,mintime,previousblockhash,bits,target,transactions:Object.freeze(transactions),
  rules:Object.freeze([...input.rules]),coinbasevalue,coinbasetxn,defaultWitnessCommitment,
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
