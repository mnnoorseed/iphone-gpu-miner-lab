// Native ARMv8 SHA-2 backend for Mini Miner V3.
// This backend is for a native iOS/ARM64 host, not Safari WebGL.
#include <stdint.h>
#include <stddef.h>
#if defined(__aarch64__) && defined(__ARM_FEATURE_SHA2)
#include <arm_neon.h>
#endif

static const uint32_t SHA256_K[64]={
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
};
static const uint32_t SHA256_IV[8]={
0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19
};
static uint32_t rotr32(uint32_t x,unsigned n){return (x>>n)|(x<<(32-n));}
static uint32_t load_be32(const uint8_t *p){return ((uint32_t)p[0]<<24)|((uint32_t)p[1]<<16)|((uint32_t)p[2]<<8)|(uint32_t)p[3];}
static void store_be32(uint8_t *p,uint32_t x){p[0]=(uint8_t)(x>>24);p[1]=(uint8_t)(x>>16);p[2]=(uint8_t)(x>>8);p[3]=(uint8_t)x;}

static void sha256_compress_portable(uint32_t state[8],const uint8_t block[64]){
 uint32_t w[64];
 for(unsigned i=0;i<16;i++)w[i]=load_be32(block+4*i);
 for(unsigned i=16;i<64;i++){
  uint32_t x=w[i-15],y=w[i-2];
  uint32_t s0=rotr32(x,7)^rotr32(x,18)^(x>>3);
  uint32_t s1=rotr32(y,17)^rotr32(y,19)^(y>>10);
  w[i]=w[i-16]+s0+w[i-7]+s1;
 }
 uint32_t a=state[0],b=state[1],c=state[2],d=state[3];
 uint32_t e=state[4],f=state[5],g=state[6],h=state[7];
 for(unsigned i=0;i<64;i++){
  uint32_t s1=rotr32(e,6)^rotr32(e,11)^rotr32(e,25);
  uint32_t ch=(e&f)^(~e&g);
  uint32_t t1=h+s1+ch+SHA256_K[i]+w[i];
  uint32_t s0=rotr32(a,2)^rotr32(a,13)^rotr32(a,22);
  uint32_t maj=(a&b)^(a&c)^(b&c);
  uint32_t t2=s0+maj;
  h=g;g=f;f=e;e=d+t1;d=c;c=b;b=a;a=t1+t2;
 }
 state[0]+=a;state[1]+=b;state[2]+=c;state[3]+=d;
 state[4]+=e;state[5]+=f;state[6]+=g;state[7]+=h;
}

#if defined(__aarch64__) && defined(__ARM_FEATURE_SHA2)
static void sha256_compress_arm_sha2(uint32_t state[8],const uint8_t block[64]){
 uint32x4_t abcd=vld1q_u32(state),efgh=vld1q_u32(state+4);
 const uint32x4_t abcd0=abcd,efgh0=efgh;
 uint32x4_t msg0=vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(block+0)));
 uint32x4_t msg1=vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(block+16)));
 uint32x4_t msg2=vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(block+32)));
 uint32x4_t msg3=vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(block+48)));
 for(unsigned i=0;i<64;i+=4){
  if(i>=16){
   switch((i>>2)&3u){
    case 0: msg0=vsha256su0q_u32(msg0,msg1);msg0=vsha256su1q_u32(msg0,msg2,msg3);break;
    case 1: msg1=vsha256su0q_u32(msg1,msg2);msg1=vsha256su1q_u32(msg1,msg3,msg0);break;
    case 2: msg2=vsha256su0q_u32(msg2,msg3);msg2=vsha256su1q_u32(msg2,msg0,msg1);break;
    default:msg3=vsha256su0q_u32(msg3,msg0);msg3=vsha256su1q_u32(msg3,msg1,msg2);break;
   }
  }
  const uint32x4_t msg=(i>>2&3u)==0?msg0:((i>>2&3u)==1?msg1:((i>>2&3u)==2?msg2:msg3));
  const uint32x4_t wk=vaddq_u32(msg,vld1q_u32(SHA256_K+i));
  abcd=vsha256hq_u32(abcd,efgh,wk);
  efgh=vsha256h2q_u32(efgh,abcd,wk);
 }
 vst1q_u32(state,vaddq_u32(abcd,abcd0));
 vst1q_u32(state+4,vaddq_u32(efgh,efgh0));
}
#endif

static void sha256_compress(uint32_t state[8],const uint8_t block[64]){
#if defined(__aarch64__) && defined(__ARM_FEATURE_SHA2)
 sha256_compress_arm_sha2(state,block);
#else
 sha256_compress_portable(state,block);
#endif
}
static void state_to_bytes(uint8_t out[32],const uint32_t state[8]){
 for(unsigned i=0;i<8;i++)store_be32(out+4*i,state[i]);
}

// Compute once per immutable 80-byte header prefix; the returned state is eight host-endian words.
int mini_miner_sha256d_midstate(const uint8_t prefix64[64],uint32_t midstate8[8]){
 if(prefix64==NULL||midstate8==NULL){return -1;}
 uint32_t state[8];
 for(unsigned i=0;i<8;i++)state[i]=SHA256_IV[i];
 sha256_compress(state,prefix64);
 for(unsigned i=0;i<8;i++)midstate8[i]=state[i];
 return 0;
}

// Hash one nonce using a precomputed first-block midstate and the fixed 12-byte header tail.
int mini_miner_sha256d_header_with_midstate(const uint32_t midstate8[8],const uint8_t tail12[12],uint32_t nonce,uint8_t out32[32]){
 if(midstate8==NULL||tail12==NULL||out32==NULL){return -1;}
 uint32_t state[8];
 for(unsigned i=0;i<8;i++)state[i]=midstate8[i];
 uint8_t block[64]={0};
 for(unsigned i=0;i<12;i++)block[i]=tail12[i];
 block[12]=(uint8_t)nonce;block[13]=(uint8_t)(nonce>>8);
 block[14]=(uint8_t)(nonce>>16);block[15]=(uint8_t)(nonce>>24);
 block[16]=0x80;block[62]=0x02;block[63]=0x80; // 80-byte header = 640 bits.
 sha256_compress(state,block);
 uint8_t firstDigest[32];
 state_to_bytes(firstDigest,state);
 for(unsigned i=0;i<8;i++)state[i]=SHA256_IV[i];
 for(unsigned i=0;i<32;i++)block[i]=firstDigest[i];
 for(unsigned i=32;i<64;i++)block[i]=0;
 block[32]=0x80;block[62]=0x01;block[63]=0x00; // 32-byte digest = 256 bits.
 sha256_compress(state,block);
 state_to_bytes(out32,state);
 return 0;
}

// Convenience/reference API; production nonce loops should reuse mini_miner_sha256d_midstate().
int mini_miner_sha256d_header(const uint8_t prefix76[76],uint32_t nonce,uint8_t out32[32]){
 if(prefix76==NULL||out32==NULL){return -1;}
 uint32_t midstate[8];
 if(mini_miner_sha256d_midstate(prefix76,midstate)!=0)return -1;
 return mini_miner_sha256d_header_with_midstate(midstate,prefix76+64,nonce,out32);
}
int mini_miner_sha256d_uses_arm_sha2(void){
#if defined(__aarch64__) && defined(__ARM_FEATURE_SHA2)
 return 1;
#else
 return 0;
#endif
}
