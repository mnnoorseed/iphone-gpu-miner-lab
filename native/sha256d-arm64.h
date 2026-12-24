#ifndef MINI_MINER_SHA256D_ARM64_H
#define MINI_MINER_SHA256D_ARM64_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
// prefix76 is the serialized header bytes [0, 76); nonce is serialized little-endian.
int mini_miner_sha256d_header(const uint8_t prefix76[76],uint32_t nonce,uint8_t out32[32]);
// Returns 1 when compiled with ARMv8 SHA-2 crypto instructions, otherwise 0.
int mini_miner_sha256d_uses_arm_sha2(void);
#ifdef __cplusplus
}
#endif
#endif
