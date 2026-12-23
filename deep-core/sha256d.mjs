// Mini Miner Deep Core — independent SHA-256d reference engine.
// This module is deliberately separate from the live V1/V2 engines.
// It precomputes the invariant first 64 bytes of an 80-byte Bitcoin header once,
// then evaluates each nonce from that midstate.

const K = Uint32Array.from([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const IV = Uint32Array.from([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);

const rotr = (x,n) => (x >>> n) | (x << (32-n));
const add = (...xs) => xs.reduce((a,b)=>(a+b)>>>0,0);

function blockWords(block) {
  if (!(block instanceof Uint8Array) || block.length !== 64) throw new TypeError("SHA-256 block must be 64 bytes");
  const w = new Uint32Array(64);
  for (let i=0;i<16;i++) {
    const p=i*4;
    w[i]=((block[p]<<24)|(block[p+1]<<16)|(block[p+2]<<8)|block[p+3])>>>0;
  }
  for (let i=16;i<64;i++) {
    const x=w[i-15], y=w[i-2];
    const s0=rotr(x,7)^rotr(x,18)^(x>>>3);
    const s1=rotr(y,17)^rotr(y,19)^(y>>>10);
    w[i]=add(w[i-16],s0,w[i-7],s1);
  }
  return w;
}

export function sha256Compress(state, block) {
  if (!(state instanceof Uint32Array) || state.length !== 8) throw new TypeError("SHA-256 state must contain 8 words");
  const w=blockWords(block);
  let [a,b,c,d,e,f,g,h]=state;
  for(let i=0;i<64;i++) {
    const s1=rotr(e,6)^rotr(e,11)^rotr(e,25);
    const ch=(e&f)^((~e)&g);
    const t1=add(h,s1,ch,K[i],w[i]);
    const s0=rotr(a,2)^rotr(a,13)^rotr(a,22);
    const maj=(a&b)^(a&c)^(b&c);
    const t2=add(s0,maj);
    h=g;g=f;f=e;e=add(d,t1);d=c;c=b;b=a;a=add(t1,t2);
  }
  return Uint32Array.from([
    add(state[0],a),add(state[1],b),add(state[2],c),add(state[3],d),
    add(state[4],e),add(state[5],f),add(state[6],g),add(state[7],h)
  ]);
}

function stateToBytes(state) {
  const out=new Uint8Array(32);
  for(let i=0;i<8;i++) {
    const v=state[i],p=i*4;
    out[p]=v>>>24;out[p+1]=v>>>16;out[p+2]=v>>>8;out[p+3]=v;
  }
  return out;
}

function paddedSingleBlock(data, bitLength) {
  if (!(data instanceof Uint8Array) || data.length>55) throw new RangeError("Single-block SHA-256 payload must be at most 55 bytes");
  const block=new Uint8Array(64);
  block.set(data);block[data.length]=0x80;
  new DataView(block.buffer).setBigUint64(56,BigInt(bitLength),false);
  return block;
}

export function prepareHeader(prefix76) {
  if (!(prefix76 instanceof Uint8Array) || prefix76.length!==76) throw new TypeError("Bitcoin header prefix must be exactly 76 bytes");
  const firstBlock=prefix76.slice(0,64);
  const midstate=sha256Compress(IV,firstBlock);
  return Object.freeze({midstate,tail:prefix76.slice(64,76)});
}

export function hashNonce(prepared, nonce) {
  if (!prepared || !(prepared.midstate instanceof Uint32Array) || prepared.midstate.length!==8 ||
      !(prepared.tail instanceof Uint8Array) || prepared.tail.length!==12) throw new TypeError("Invalid prepared Bitcoin header");
  if (!Number.isInteger(nonce) || nonce<0 || nonce>0xffffffff) throw new RangeError("Nonce must be uint32");
  const block=new Uint8Array(64);
  block.set(prepared.tail,0);
  new DataView(block.buffer).setUint32(12,nonce>>>0,true);
  block[16]=0x80;
  new DataView(block.buffer).setBigUint64(56,640n,false);
  const firstDigestState=sha256Compress(prepared.midstate,block);
  const firstDigest=stateToBytes(firstDigestState);
  const secondDigestState=sha256Compress(IV,paddedSingleBlock(firstDigest,256));
  return stateToBytes(secondDigestState);
}

export function hashHeader(header80) {
  if (!(header80 instanceof Uint8Array) || header80.length!==80) throw new TypeError("Bitcoin block header must be exactly 80 bytes");
  const nonce=new DataView(header80.buffer,header80.byteOffset,header80.byteLength).getUint32(76,true);
  return hashNonce(prepareHeader(header80.slice(0,76)),nonce);
}

export function digestToHex(digest) {
  if (!(digest instanceof Uint8Array) || digest.length!==32) throw new TypeError("Digest must be 32 bytes");
  return Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("");
}

export function digestToBitcoinHash(digest) {
  if (!(digest instanceof Uint8Array) || digest.length!==32) throw new TypeError("Digest must be 32 bytes");
  return Array.from(digest).reverse().map(b=>b.toString(16).padStart(2,"0")).join("");
}

export function meetsBitcoinTarget(digest,targetHex) {
  if (!(digest instanceof Uint8Array) || digest.length!==32) throw new TypeError("Digest must be 32 bytes");
  if (typeof targetHex!=="string" || !/^[0-9a-f]{64}$/i.test(targetHex)) throw new TypeError("Target must be 64 hexadecimal characters");
  // SHA-256 digest bytes are interpreted as a little-endian uint256 by Bitcoin;
  // conventional target notation is big-endian. Compare reversed digest bytes.
  for(let i=0;i<32;i++) {
    const hashByte=digest[31-i],targetByte=parseInt(targetHex.slice(i*2,i*2+2),16);
    if(hashByte<targetByte)return true;
    if(hashByte>targetByte)return false;
  }
  return true;
}
