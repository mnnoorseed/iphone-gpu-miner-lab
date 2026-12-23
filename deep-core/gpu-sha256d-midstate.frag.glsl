#version 300 es
precision highp float;
precision highp int;

uniform uint uMidstate[8];
uniform uint uTail[3];
uniform uint uBaseNonce;
uniform uint uWidth;
uniform uint uTarget[8];

layout(location=0) out uvec4 out0;
layout(location=1) out uvec4 out1;
layout(location=2) out uvec4 out2;

const uint K[64]=uint[64](
0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u
);

uint rr(uint x,uint n){return (x>>n)|(x<<(32u-n));}

void compress(inout uint h[8],uint block[16]){
  uint w[64];
  for(int i=0;i<16;i++)w[i]=block[i];
  for(int i=16;i<64;i++){
    uint s0=rr(w[i-15],7u)^rr(w[i-15],18u)^(w[i-15]>>3u);
    uint s1=rr(w[i-2],17u)^rr(w[i-2],19u)^(w[i-2]>>10u);
    w[i]=w[i-16]+s0+w[i-7]+s1;
  }
  uint a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],z=h[7];
  for(int i=0;i<64;i++){
    uint s1=rr(e,6u)^rr(e,11u)^rr(e,25u);
    uint ch=(e&f)^((~e)&g);
    uint t1=z+s1+ch+K[i]+w[i];
    uint s0=rr(a,2u)^rr(a,13u)^rr(a,22u);
    uint maj=(a&b)^(a&c)^(b&c);
    uint t2=s0+maj;
    z=g;g=f;f=e;e=d+t1;d=c;c=b;b=a;a=t1+t2;
  }
  h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;
  h[4]+=e;h[5]+=f;h[6]+=g;h[7]+=z;
}

void main(){
  uint idx=uint(gl_FragCoord.y)*uWidth+uint(gl_FragCoord.x);
  uint nonce=uBaseNonce+idx;

  // The invariant first 64 header bytes were already compressed on the CPU.
  uint h[8];
  for(int i=0;i<8;i++)h[i]=uMidstate[i];

  // SHA-256 block 2: final 12 prefix bytes, little-endian nonce, padding, bit length 640.
  uint second[16];
  second[0]=uTail[0];second[1]=uTail[1];second[2]=uTail[2];
  second[3]=((nonce&0x000000ffu)<<24u)|((nonce&0x0000ff00u)<<8u)|
            ((nonce&0x00ff0000u)>>8u)|((nonce&0xff000000u)>>24u);
  second[4]=0x80000000u;
  for(int i=5;i<15;i++)second[i]=0u;
  second[15]=640u;
  compress(h,second);

  // SHA-256 of the first 32-byte digest.
  uint third[16];
  for(int i=0;i<8;i++)third[i]=h[i];
  third[8]=0x80000000u;
  for(int i=9;i<15;i++)third[i]=0u;
  third[15]=256u;
  uint digest[8]=uint[8](0x6a09e667u,0xbb67ae85u,0x3c6ef372u,0xa54ff53au,
                         0x510e527fu,0x9b05688cu,0x1f83d9abu,0x5be0cd19u);
  compress(digest,third);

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
}
