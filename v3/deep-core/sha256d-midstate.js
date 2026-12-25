// Mini Miner V3 Deep Core — SHA-256d midstate reference engine.
// Correctness-first CPU reference; this is not the GPU production kernel.
const K = new Uint32Array([
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const IV = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
const rotr=(x,n)=>(x>>>n)|(x<<(32-n));
function readWordsBE(bytes,offset=0){const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),w=new Uint32Array(16);for(let i=0;i<16;i++)w[i]=v.getUint32(offset+i*4,false);return w;}
function compress(state,block){
 const w=new Uint32Array(64);w.set(block);
 for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2],s0=rotr(x,7)^rotr(x,18)^(x>>>3),s1=rotr(y,17)^rotr(y,19)^(y>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}
 let a=state[0],b=state[1],c=state[2],d=state[3],e=state[4],f=state[5],g=state[6],h=state[7];
 for(let i=0;i<64;i++){const s1=rotr(e,6)^rotr(e,11)^rotr(e,25),ch=(e&f)^(~e&g),t1=(h+s1+ch+K[i]+w[i])>>>0,s0=rotr(a,2)^rotr(a,13)^rotr(a,22),maj=(a&b)^(a&c)^(b&c),t2=(s0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}
 return new Uint32Array([(state[0]+a)>>>0,(state[1]+b)>>>0,(state[2]+c)>>>0,(state[3]+d)>>>0,(state[4]+e)>>>0,(state[5]+f)>>>0,(state[6]+g)>>>0,(state[7]+h)>>>0]);
}
function assertBytes(v,n,label){if(!(v instanceof Uint8Array)||v.length!==n)throw new TypeError(label+" must be a Uint8Array of exactly "+n+" bytes");}
function stateToBytes(state){const out=new Uint8Array(32),v=new DataView(out.buffer);for(let i=0;i<8;i++)v.setUint32(i*4,state[i],false);return out;}
function headerTailBlock(header){const b=new Uint32Array(16),v=new DataView(header.buffer,header.byteOffset,header.byteLength);for(let i=0;i<4;i++)b[i]=v.getUint32(64+i*4,false);b[4]=0x80000000;b[15]=640;return b;}
function secondHashBlock(state){const b=new Uint32Array(16);b.set(state,0);b[8]=0x80000000;b[15]=256;return b;}
export function computeSha256Midstate(headerOrPrefix){if(!(headerOrPrefix instanceof Uint8Array)||headerOrPrefix.length<64)throw new TypeError("Header input must contain at least 64 bytes");return compress(IV,readWordsBE(headerOrPrefix,0));}
export function sha256dHeaderWithMidstate(header,midstate){assertBytes(header,80,"Bitcoin header");if(!(midstate instanceof Uint32Array)||midstate.length!==8)throw new TypeError("SHA-256 midstate must be a Uint32Array of eight words");const first=compress(midstate,headerTailBlock(header));return stateToBytes(compress(IV,secondHashBlock(first)));}
export function sha256dHeader(header){assertBytes(header,80,"Bitcoin header");return sha256dHeaderWithMidstate(header,computeSha256Midstate(header));}
export function buildHeaderWithNonce(prefix,nonce){assertBytes(prefix,76,"Bitcoin header prefix");if(!Number.isInteger(nonce)||nonce<0||nonce>0xffffffff)throw new RangeError("Nonce must be an unsigned 32-bit integer");const h=new Uint8Array(80);h.set(prefix);new DataView(h.buffer).setUint32(76,nonce>>>0,true);return h;}
export function sha256dHeaderNonce(prefix,nonce,reusableMidstate=null){const h=buildHeaderWithNonce(prefix,nonce),m=reusableMidstate??computeSha256Midstate(h);return sha256dHeaderWithMidstate(h,m);}
export function digestHex(bytes){assertBytes(bytes,32,"SHA-256d digest");return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
