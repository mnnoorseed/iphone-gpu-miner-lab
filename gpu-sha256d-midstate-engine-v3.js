// Mini Miner V3: WebGL2 SHA-256d engine using a reusable first-block midstate.
import { computeSha256Midstate } from "./v3/deep-core/sha256d-midstate.js";
const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
const shaderK=K.map(v=>'0x'+v.toString(16)+'u').join(',');
const FRAGMENT = `#version 300 es
precision highp float; precision highp int;
uniform uint uMidstate[8]; uniform uint uTail[3]; uniform uint uBaseNonce; uniform uint uWidth; uniform uint uTarget[8];
layout(location=0) out uvec4 out0; layout(location=1) out uvec4 out1; layout(location=2) out uvec4 out2;
const uint K[64]=uint[64](${shaderK});
uint rr(uint x,uint n){return (x>>n)|(x<<(32u-n));}
void compress(inout uint h[8],uint block[16]){
 uint w[64]; for(int i=0;i<16;i++)w[i]=block[i];
 for(int i=16;i<64;i++){uint s0=rr(w[i-15],7u)^rr(w[i-15],18u)^(w[i-15]>>3u);uint s1=rr(w[i-2],17u)^rr(w[i-2],19u)^(w[i-2]>>10u);w[i]=w[i-16]+s0+w[i-7]+s1;}
 uint a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],z=h[7];
 for(int i=0;i<64;i++){uint s1=rr(e,6u)^rr(e,11u)^rr(e,25u);uint ch=(e&f)^((~e)&g);uint t1=z+s1+ch+K[i]+w[i];uint s0=rr(a,2u)^rr(a,13u)^rr(a,22u);uint maj=(a&b)^(a&c)^(b&c);uint t2=s0+maj;z=g;g=f;f=e;e=d+t1;d=c;c=b;b=a;a=t1+t2;}
 h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;h[4]+=e;h[5]+=f;h[6]+=g;h[7]+=z;
}
const ROLLING_FRAGMENT = FRAGMENT.replace("void compress(inout uint h[8],uint block[16]){\n uint w[64]; for(int i=0;i<16;i++)w[i]=block[i];\n for(int i=16;i<64;i++){uint s0=rr(w[i-15],7u)^rr(w[i-15],18u)^(w[i-15]>>3u);uint s1=rr(w[i-2],17u)^rr(w[i-2],19u)^(w[i-2]>>10u);w[i]=w[i-16]+s0+w[i-7]+s1;}\n uint a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],z=h[7];\n for(int i=0;i<64;i++){uint s1=rr(e,6u)^rr(e,11u)^rr(e,25u);uint ch=(e&f)^((~e)&g);uint t1=z+s1+ch+K[i]+w[i];uint s0=rr(a,2u)^rr(a,13u)^rr(a,22u);uint maj=(a&b)^(a&c)^(b&c);uint t2=s0+maj;z=g;g=f;f=e;e=d+t1;d=c;c=b;b=a;a=t1+t2;}\n h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;h[4]+=e;h[5]+=f;h[6]+=g;h[7]+=z;\n}", "void compress(inout uint h[8],uint block[16]){\n uint w[16];for(int i=0;i<16;i++)w[i]=block[i];\n uint a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],z=h[7];\n for(int i=0;i<64;i++){\n  int j=i&15;\n  if(i>=16){\n   uint x=w[(j+1)&15],y=w[(j+9)&15],q=w[(j+14)&15];\n   uint s0=rr(x,7u)^rr(x,18u)^(x>>3u);\n   uint s1=rr(q,17u)^rr(q,19u)^(q>>10u);\n   w[j]=w[j]+s0+y+s1;\n  }\n  uint wt=w[j];\n  uint s1=rr(e,6u)^rr(e,11u)^rr(e,25u);uint ch=(e&f)^((~e)&g);uint t1=z+s1+ch+K[i]+wt;\n  uint s0=rr(a,2u)^rr(a,13u)^rr(a,22u);uint maj=(a&b)^(a&c)^(b&c);uint t2=s0+maj;\n  z=g;g=f;f=e;e=d+t1;d=c;c=b;b=a;a=t1+t2;\n }\n h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;h[4]+=e;h[5]+=f;h[6]+=g;h[7]+=z;\n}");
const ROLLING_COMPACT_FRAGMENT = ROLLING_FRAGMENT.replace('layout(location=0) out uvec4 out0; layout(location=1) out uvec4 out1; layout(location=2) out uvec4 out2;','layout(location=0) out uvec4 out2;').replace(' out0=uvec4(digest[0],digest[1],digest[2],digest[3]);\n out1=uvec4(digest[4],digest[5],digest[6],digest[7]);','');
void main(){
 uint idx=uint(gl_FragCoord.y)*uWidth+uint(gl_FragCoord.x);uint nonce=uBaseNonce+idx;
 uint h[8];for(int i=0;i<8;i++)h[i]=uMidstate[i];
 uint second[16];second[0]=uTail[0];second[1]=uTail[1];second[2]=uTail[2];
 second[3]=((nonce&0x000000ffu)<<24u)|((nonce&0x0000ff00u)<<8u)|((nonce&0x00ff0000u)>>8u)|((nonce&0xff000000u)>>24u);
 second[4]=0x80000000u;for(int i=5;i<15;i++)second[i]=0u;second[15]=640u;compress(h,second);
 uint third[16];for(int i=0;i<8;i++)third[i]=h[i];third[8]=0x80000000u;for(int i=9;i<15;i++)third[i]=0u;third[15]=256u;
 uint digest[8]=uint[8](0x6a09e667u,0xbb67ae85u,0x3c6ef372u,0xa54ff53au,0x510e527fu,0x9b05688cu,0x1f83d9abu,0x5be0cd19u);compress(digest,third);
 // Bitcoin interprets the displayed SHA-256d digest as a little-endian uint256.
 // Compare its most-significant numeric word first against the big-endian target.
 bool hit=true;
 for(int i=0;i<8;i++){
   uint word=digest[7-i];
   uint hashWord=((word&0x000000ffu)<<24u)|((word&0x0000ff00u)<<8u)|
                 ((word&0x00ff0000u)>>8u)|((word&0xff000000u)>>24u);
   uint targetWord=uTarget[i];
   if(hashWord<targetWord){hit=true;break;}
   if(hashWord>targetWord){hit=false;break;}
 }
 out0=uvec4(digest[0],digest[1],digest[2],digest[3]);
 out1=uvec4(digest[4],digest[5],digest[6],digest[7]);
 out2=uvec4(hit?1u:0u,nonce,0u,0u);
}`;
const COMPACT_FRAGMENT = FRAGMENT.replace('layout(location=0) out uvec4 out0; layout(location=1) out uvec4 out1; layout(location=2) out uvec4 out2;','layout(location=0) out uvec4 out2;').replace(' out0=uvec4(digest[0],digest[1],digest[2],digest[3]);\n out1=uvec4(digest[4],digest[5],digest[6],digest[7]);','');
const VERTEX = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;

function bytesToWords(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 76) throw new TypeError("Header prefix must be 76 bytes");
  const words = new Uint32Array(19);
  for (let i=0;i<19;i++) words[i]=((bytes[i*4]<<24)|(bytes[i*4+1]<<16)|(bytes[i*4+2]<<8)|bytes[i*4+3])>>>0;
  return words;
}
function targetToWords(targetHex) {
  if (typeof targetHex !== "string" || !/^[0-9a-f]{64}$/i.test(targetHex)) throw new TypeError("Target must be 64 hex characters");
  const words = new Uint32Array(8);
  for (let i=0;i<8;i++) words[i]=parseInt(targetHex.slice(i*8,i*8+8),16)>>>0;
  return words;
}
function bytesToHex(bytes) { return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join(""); }

export class GpuSha256dEngine {
  constructor({width=64,height=64,canvas=null,memoryBudgetBytes=128*1024*1024,captureDigests=true,rollingSchedule=false}={}) { this.captureDigests=!!captureDigests; this.rollingSchedule=!!rollingSchedule;
    this.width=width;this.height=height;this.count=width*height;this.memoryBudgetBytes=memoryBudgetBytes;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||!Number.isSafeInteger(this.count)||this.count>0x100000000)throw new RangeError("Invalid GPU batch dimensions for uint32 nonce space");
    const bytesPerNonce=this.captureDigests?96:32;
    if(!Number.isSafeInteger(memoryBudgetBytes)||memoryBudgetBytes<bytesPerNonce*this.count)throw new RangeError("GPU batch exceeds the configured memory budget ("+bytesPerNonce+" bytes per nonce including GPU attachments and CPU readback buffers)");
    this.canvas=canvas||document.createElement("canvas");
    this.gl=this.canvas.getContext("webgl2",{antialias:false,alpha:false,depth:false,stencil:false});
    if(!this.gl)throw new Error("WebGL2 unavailable");
    this.glContext=this.gl;
    this.#initialize();
  }
  #compile(type,source){
    const gl=this.gl,s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s)||"Shader compilation failed");
    return s;
  }
  #initialize(){
    const gl=this.gl;
    const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if(this.width>maxTexture||this.height>maxTexture)throw new Error("GPU batch dimensions exceed MAX_TEXTURE_SIZE ("+maxTexture+")");
    if(this.captureDigests&&(gl.getParameter(gl.MAX_DRAW_BUFFERS)<3||gl.getParameter(gl.MAX_COLOR_ATTACHMENTS)<3))throw new Error("GPU digest-capture mode requires three color draw buffers and attachments");
    const vs=this.#compile(gl.VERTEX_SHADER,VERTEX),shader=this.rollingSchedule?(this.captureDigests?ROLLING_FRAGMENT:ROLLING_COMPACT_FRAGMENT):(this.captureDigests?FRAGMENT:COMPACT_FRAGMENT),fs=this.#compile(gl.FRAGMENT_SHADER,shader);
    this.program=gl.createProgram();gl.attachShader(this.program,vs);gl.attachShader(this.program,fs);gl.linkProgram(this.program);
    if(!gl.getProgramParameter(this.program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(this.program)||"Program link failed");
    gl.deleteShader(vs);gl.deleteShader(fs);
    this.vao=gl.createVertexArray();gl.bindVertexArray(this.vao);
    this.framebuffer=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
    const makeTexture=()=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32UI,this.width,this.height);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);return t;};
    this.textures=this.captureDigests?[makeTexture(),makeTexture(),makeTexture()]:[makeTexture()];
    if(this.captureDigests){for(let i=0;i<3;i++)gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0+i,gl.TEXTURE_2D,this.textures[i],0);gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]);}
    else{gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.textures[0],0);gl.drawBuffers([gl.COLOR_ATTACHMENT0]);}
    const fb=gl.checkFramebufferStatus(gl.FRAMEBUFFER);if(fb!==gl.FRAMEBUFFER_COMPLETE)throw new Error("Integer framebuffer incomplete: 0x"+fb.toString(16));
    gl.useProgram(this.program);
    this.locBase=gl.getUniformLocation(this.program,"uBaseNonce");
    this.locWidth=gl.getUniformLocation(this.program,"uWidth");
    this.locMidstate=gl.getUniformLocation(this.program,"uMidstate[0]");
    this.locTail=gl.getUniformLocation(this.program,"uTail[0]");
    this.locTarget=gl.getUniformLocation(this.program,"uTarget[0]");
    gl.uniform1ui(this.locWidth,this.width);
    this.pixels=this.captureDigests?[new Uint32Array(this.count*4),new Uint32Array(this.count*4),new Uint32Array(this.count*4)]:[null,null,new Uint32Array(this.count*4)];
    gl.viewport(0,0,this.width,this.height);
    this.renderer=gl.getParameter(gl.RENDERER);
  }
  setHeaderPrefix(prefix){
    if(!(prefix instanceof Uint8Array)||prefix.length!==76)throw new TypeError("Header prefix must be 76 bytes");
    const gl=this.gl,words=bytesToWords(prefix),midstate=computeSha256Midstate(prefix);
    gl.useProgram(this.program);
    gl.uniform1uiv(this.locMidstate,midstate);
    gl.uniform1uiv(this.locTail,words.subarray(16,19));
    const err=gl.getError();
    if(err!==gl.NO_ERROR)throw new Error("GPU midstate upload error 0x"+err.toString(16));
  }
  setTarget(targetHex){
    const gl=this.gl,expected=targetToWords(targetHex);
    gl.useProgram(this.program);
    gl.uniform1uiv(this.locTarget,expected);
    // Verify every element. WebGL implementations differ in whether getUniform()
    // returns a scalar or a typed array for an array-element location.
    for(let index=0;index<8;index++){
      const location=gl.getUniformLocation(this.program,"uTarget["+index+"]");
      if(location===null)throw new Error("GPU target uniform element "+index+" is inactive; mining is unsafe");
      const value=gl.getUniform(this.program,location);
      const actualWord=typeof value==="number"?value:
        (value&&typeof value.length==="number"?(value.length===1?value[0]:value[index]):NaN);
      if(actualWord!==expected[index]){
        throw new Error("GPU target uniform upload mismatch at word "+index+
          " (expected 0x"+expected[index].toString(16)+", received "+String(actualWord)+
          ", raw="+String(value)+"); mining is unsafe");
      }
    }
    const err=gl.getError();
    if(err!==gl.NO_ERROR)throw new Error("GPU target uniform upload error 0x"+err.toString(16));
  }
  dispatch(startNonce){
    if(!Number.isInteger(startNonce)||startNonce<0||startNonce>0xffffffff)throw new RangeError("Nonce must be uint32");
    if(startNonce+this.count>0x100000000)throw new RangeError("GPU batch crosses the uint32 nonce boundary");
    const gl=this.gl;gl.useProgram(this.program);gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);gl.bindVertexArray(this.vao);
    gl.uniform1ui(this.locBase,startNonce>>>0);gl.drawArrays(gl.TRIANGLES,0,3);
  }
  readbackHits(){
    const gl=this.gl;gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
    gl.readBuffer(this.captureDigests?gl.COLOR_ATTACHMENT2:gl.COLOR_ATTACHMENT0);
    gl.readPixels(0,0,this.width,this.height,gl.RGBA_INTEGER,gl.UNSIGNED_INT,this.pixels[2]);
    const err=gl.getError();if(err!==gl.NO_ERROR)throw new Error("GPU hit readback error 0x"+err.toString(16));
    return this.pixels[2];
  }
  readbackDigests(){
    if(!this.captureDigests)throw new Error("Digest readback is disabled in compact mining mode");
    const gl=this.gl;gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);
    for(let i=0;i<2;i++){gl.readBuffer(gl.COLOR_ATTACHMENT0+i);gl.readPixels(0,0,this.width,this.height,gl.RGBA_INTEGER,gl.UNSIGNED_INT,this.pixels[i]);}
    const err=gl.getError();if(err!==gl.NO_ERROR)throw new Error("GPU digest readback error 0x"+err.toString(16));
    return this.pixels;
  }
  readback(){
    this.readbackHits();
    if(this.captureDigests)this.readbackDigests();
    return this.pixels;
  }
  getDigest(index){
    if(!this.captureDigests)throw new Error("Digest capture is disabled; verify candidates with verifyNonce()");
    if(!Number.isInteger(index)||index<0||index>=this.count)throw new RangeError("Hash index out of range");
    const words=[...this.pixels[0].slice(index*4,index*4+4),...this.pixels[1].slice(index*4,index*4+4)];
    const bytes=new Uint8Array(32);
    for(let i=0;i<8;i++){bytes[i*4]=words[i]>>>24;bytes[i*4+1]=words[i]>>>16;bytes[i*4+2]=words[i]>>>8;bytes[i*4+3]=words[i];}
    return bytes;
  }
  getHit(index){return this.pixels[2][index*4]===1;}
  getNonce(index){return this.pixels[2][index*4+1]>>>0;}
  getHits(){
    const candidates=[];
    for(let i=0;i<this.count;i++)if(this.getHit(i))candidates.push({index:i,nonce:this.getNonce(i)});
    if(candidates.length&&this.captureDigests)this.readbackDigests();
    return this.captureDigests?candidates.map(hit=>({...hit,digest:this.getDigest(hit.index)})):candidates;
  }
  async verifyNonce(prefix,nonce){
    const header=new Uint8Array(80);header.set(prefix);new DataView(header.buffer).setUint32(76,nonce>>>0,true);
    const first=await crypto.subtle.digest("SHA-256",header);
    return new Uint8Array(await crypto.subtle.digest("SHA-256",first));
  }
  async benchmark(durationMs=10000,yieldEvery=64){
    if(!Number.isFinite(durationMs)||durationMs<1000)throw new RangeError("Benchmark duration must be at least 1 second");
    if(!Number.isInteger(yieldEvery)||yieldEvery<1)throw new RangeError("Yield interval must be a positive integer");
    const start=performance.now();let hashes=0,batches=0,nonce=0x50000000,batchesSinceYield=0;
    while(performance.now()-start<durationMs){
      if(nonce+this.count>0x100000000)nonce=0x50000000;
      this.dispatch(nonce);
      this.readbackHits();
      hashes+=this.count;batches++;
      nonce=(nonce+this.count)>>>0;
      if(++batchesSinceYield>=yieldEvery){batchesSinceYield=0;await new Promise(resolve=>setTimeout(resolve,0));}
    }
    const seconds=(performance.now()-start)/1000;
    return {hashes,seconds,hashesPerSecond:hashes/seconds,batchSize:this.count,batches,yieldEvery};
  }
  dispose(){
    const gl=this.gl;if(!gl)return;
    for(const t of this.textures||[])gl.deleteTexture(t);
    if(this.framebuffer)gl.deleteFramebuffer(this.framebuffer);
    if(this.program)gl.deleteProgram(this.program);
    if(this.vao)gl.deleteVertexArray(this.vao);
    this.gl=null;
  }
}
