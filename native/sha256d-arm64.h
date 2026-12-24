#ifndef MINI_MINER_SHA256D_ARM64_H
#define MINI_MINER_SHA256D_ARM64_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// Compute the first 64-byte SHA-256 compression once per immutable header prefix.
// midstate8 contains eight host-endian SHA-256 state words.
int mini_miner_sha256d_midstate(const uint8_t prefix64[64],uint32_t midstate8[8]);
// Hash one nonce using the cached midstate and serialized header bytes [64, 76).
int mini_miner_sha256d_header_with_midstate(const uint32_t midstate8[8],const uint8_t tail12[12],uint32_t nonce,uint8_t out32[32]);
// Convenience/reference API for one-off checks; mining loops should reuse the midstate API.
int mini_miner_sha256d_header(const uint8_t prefix76[76],uint32_t nonce,uint8_t out32[32]);
// Returns 1 when compiled with ARMv8 SHA-2 crypto instructions, otherwise 0.
int mini_miner_sha256d_uses_arm_sha2(void);
#ifdef __cplusplus
}
#endif
#endif
