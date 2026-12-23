# Mini Miner Deep Core — Phase 1

This directory is an isolated research and implementation track. It does not replace or modify the live V1 or V2 mining engines.

## Phase 1 objective

Establish an independently testable SHA-256d reference implementation that exposes the Bitcoin header midstate. For an 80-byte Bitcoin block header, bytes 0–63 are invariant across nonce attempts. The first SHA-256 compression of those 64 bytes is therefore computed once per header prefix, not once per nonce.

The remaining nonce-dependent work is:
1. Compress the final 16 header bytes plus the 32-bit little-endian nonce and SHA-256 padding from the precomputed midstate.
2. Hash the resulting 32-byte first digest with the second SHA-256 operation.
3. Compare the digest against the Bitcoin target using Bitcoin's uint256 byte order.

## Files

- `sha256d.mjs`: small, readable reference implementation with `prepareHeader()`, `hashNonce()`, `hashHeader()`, and target comparison.
- `sha256d.test.mjs`: tests against Node's independent crypto implementation and the canonical Bitcoin genesis block hash.

## Run tests

```sh
node --test deep-core/sha256d.test.mjs
```

## Correctness constraints

- The header is exactly 80 bytes; the nonce is serialized little-endian.
- The first 64 bytes are compressed once into the midstate.
- The final 16 bytes of the header prefix and nonce form the next 64-byte SHA-256 block.
- The first SHA-256 result is 32 bytes; the second SHA-256 hashes those bytes with a 256-bit length field.
- Bitcoin interprets the SHA-256d digest as a little-endian uint256. The displayed block hash is the reverse of the raw SHA-256 digest bytes.
- Pool share targets and Bitcoin network targets must remain separate. A pool share is not necessarily a valid network block.

## Next phases

1. Validate this reference implementation against additional real block-header vectors.
2. Port midstate preparation into the WebGL2 GPU engine as a per-job uniform, removing the redundant first compression from every fragment invocation.
3. Add a GPU/CPU differential test harness that compares exact 32-byte digests over deterministic nonce ranges.
4. Benchmark throughput and energy/thermal stability against the existing engine on each supported device.
5. Only then consider making this engine an opt-in V2 backend. Do not replace the active engine until correctness and device tests pass.
