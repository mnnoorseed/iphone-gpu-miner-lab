import { hashHeader, meetsBitcoinTarget } from "./sha256d.mjs";

const U32_MAX=0xffffffffn;
const bytesToHex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const hexToBytes=value=>{
  if(typeof value!=="string"||!/^[0-9a-f]{64}$/i.test(value))throw new TypeError("Hash must be exactly 32 bytes of hexadecimal");
  return Uint8Array.from(value.match(/../g),b=>parseInt(b,16));
};

// RPC/display hashes are big-endian human notation; header hash fields are wire-order bytes.
export function displayHashToWireBytes(displayHex){return Uint8Array.from(hexToBytes(displayHex)).reverse();}
export function wireHashToDisplayHex(wireBytes){
  if(!(wireBytes instanceof Uint8Array)||wireBytes.length!==32)throw new TypeError("Wire hash must be 32 bytes");
  return bytesToHex(Uint8Array.from(wireBytes).reverse());
}

export function compactBitsToTarget(bits){
  if(!Number.isInteger(bits)||bits<0||bits>0xffffffff)throw new RangeError("nBits must be uint32");
  const size=bits>>>24;
  const word=bits&0x007fffff;
  const negative=word!==0&&(bits&0x00800000)!==0;
  const overflow=word!==0&&(size>34||(word>0xff&&size>33)||(word>0xffff&&size>32));
  if(negative)throw new RangeError("Compact target is negative");
  if(overflow)throw new RangeError("Compact target overflows 256 bits");
  if(word===0)throw new RangeError("Compact target is zero");
  const target=size<=3?BigInt(word>>> (8*(3-size))):(BigInt(word)<<(8n*BigInt(size-3)));
  if(target<=0n||target>U32_MAX*(1n<<224n)+(1n<<224n)-1n)throw new RangeError("Compact target is outside uint256");
  return target;
}

function writeU32LE(view,offset,value,label){
  if(!Number.isInteger(value)||value<0||value>0xffffffff)throw new RangeError(label+" must be uint32");
  view.setUint32(offset,value,true);
}

export function serializeBlockHeader({version,previousBlockHash,merkleRoot,time,bits,nonce=0}){
  if(!Number.isInteger(version)||version< -0x80000000||version>0x7fffffff)throw new RangeError("Block version must be int32");
  compactBitsToTarget(bits); // reject malformed compact targets before constructing work
  const header=new Uint8Array(80),view=new DataView(header.buffer);
  writeU32LE(view,0,version>>>0,"Version");
  header.set(displayHashToWireBytes(previousBlockHash),4);
  header.set(displayHashToWireBytes(merkleRoot),36);
  writeU32LE(view,68,time,"Timestamp");
  writeU32LE(view,72,bits,"nBits");
  writeU32LE(view,76,nonce,"Nonce");
  return header;
}

export function parseBlockHeader(header){
  if(!(header instanceof Uint8Array)||header.length!==80)throw new TypeError("Bitcoin block header must be exactly 80 bytes");
  const view=new DataView(header.buffer,header.byteOffset,header.byteLength);
  const bits=view.getUint32(72,true);
  return {
    version:view.getInt32(0,true),
    previousBlockHash:wireHashToDisplayHex(header.slice(4,36)),
    merkleRoot:wireHashToDisplayHex(header.slice(36,68)),
    time:view.getUint32(68,true),
    bits,
    target:compactBitsToTarget(bits),
    nonce:view.getUint32(76,true)
  };
}

export function verifyBlockHeader(header){
  const fields=parseBlockHeader(header);
  const digest=hashHeader(header);
  const targetHex=fields.target.toString(16).padStart(64,"0");
  return {valid:meetsBitcoinTarget(digest,targetHex),hash:wireHashToDisplayHex(digest),target:targetHex,fields};
}
