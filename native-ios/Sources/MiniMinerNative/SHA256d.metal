#include <metal_stdlib>
using namespace metal;

constant uint K[64] = {
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
};

inline uint rr(uint x, uint n) { return (x >> n) | (x << (32 - n)); }
inline uint bswap32(uint x) { return ((x & 0x000000ffu) << 24) | ((x & 0x0000ff00u) << 8) | ((x & 0x00ff0000u) >> 8) | ((x & 0xff000000u) >> 24); }

inline void compressSHA256(thread const uint* state, thread const uint* block, thread uint* result) {
    uint w[64];
    for (uint i = 0; i < 16; ++i) w[i] = block[i];
    for (uint i = 16; i < 64; ++i) {
        uint x = w[i - 15], y = w[i - 2];
        uint s0 = rr(x,7) ^ rr(x,18) ^ (x >> 3);
        uint s1 = rr(y,17) ^ rr(y,19) ^ (y >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint a=state[0], b=state[1], c=state[2], d=state[3];
    uint e=state[4], f=state[5], g=state[6], h=state[7];
    for (uint i = 0; i < 64; ++i) {
        uint s1 = rr(e,6) ^ rr(e,11) ^ rr(e,25);
        uint ch = (e & f) ^ ((~e) & g);
        uint t1 = h + s1 + ch + K[i] + w[i];
        uint s0 = rr(a,2) ^ rr(a,13) ^ rr(a,22);
        uint maj = (a & b) ^ (a & c) ^ (b & c);
        uint t2 = s0 + maj;
        h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
    }
    result[0]=state[0]+a; result[1]=state[1]+b; result[2]=state[2]+c; result[3]=state[3]+d;
    result[4]=state[4]+e; result[5]=state[5]+f; result[6]=state[6]+g; result[7]=state[7]+h;
}

inline bool meetsTarget(thread const uint* digest, device const uint* target) {
    for (uint i = 0; i < 8; ++i) {
        uint hashPart = bswap32(digest[7 - i]);
        if (hashPart < target[i]) return true;
        if (hashPart > target[i]) return false;
    }
    return true;
}

// headerWords contains the first three big-endian words of the 16-byte header tail.
// midstate is the SHA-256 state after the first 64 header bytes.
// targetWords is the displayed Bitcoin target as eight big-endian words.
kernel void sha256d_nonce_scan(
    device const uint* midstate [[buffer(0)]],
    device const uint* headerWords [[buffer(1)]],
    device const uint* targetWords [[buffer(2)]],
    device atomic_uint* output [[buffer(3)]],
    constant uint& nonceStart [[buffer(4)]],
    constant uint& nonceCount [[buffer(5)]],
    uint gid [[thread_position_in_grid]]
) {
    if (gid >= nonceCount) return;

    uint firstBlock[16] = {
        headerWords[0], headerWords[1], headerWords[2], bswap32(nonceStart + gid),
        0x80000000u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 640u
    };
    uint firstDigest[8];
    compressSHA256(midstate, firstBlock, firstDigest);

    uint secondBlock[16] = {
        firstDigest[0], firstDigest[1], firstDigest[2], firstDigest[3],
        firstDigest[4], firstDigest[5], firstDigest[6], firstDigest[7],
        0x80000000u, 0u, 0u, 0u, 0u, 0u, 0u, 256u
    };
    const uint iv[8] = {
        0x6a09e667u,0xbb67ae85u,0x3c6ef372u,0xa54ff53au,
        0x510e527fu,0x9b05688cu,0x1f83d9abu,0x5be0cd19u
    };
    uint finalDigest[8];
    compressSHA256(iv, secondBlock, finalDigest);

    if (meetsTarget(finalDigest, targetWords)) {
        uint slot = atomic_fetch_add_explicit(&output[0], 1u, memory_order_relaxed);
        if (slot < 255u) output[slot + 1u] = nonceStart + gid;
    }
}
