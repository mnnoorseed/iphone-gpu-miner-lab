# Mini Miner Deep Core — Phase 1

This is an isolated research and implementation track. It does not replace or modify the live V1 or V2 mining engines, their deployments, pool configuration, or payout settings.

## Objective

Establish an independently testable SHA-256d reference implementation and a GPU shader path that reuses the Bitcoin header midstate.

For an 80-byte Bitcoin block header, bytes 0–63 are invariant across nonce attempts. Their first SHA-256 compression can be calculated once per job/header prefix. The old V2 shader recomputed that same compression for every nonce. The new midstate shader removes those 64 SHA-256 rounds from each nonce attempt.

## Phase 1 files

- `sha256d.mjs`: readable SHA-256d reference implementation with `prepareHeader()`, `hashNonce()`, `hashHeader()`, digest formatting, and Bitcoin target comparison.
- `sha256d.test.mjs`: independent Node crypto comparison, canonical Bitcoin genesis block hash, target comparison, and invalid-input tests.
- `gpu-sha256d-midstate.frag.glsl`: WebGL2 fragment shader that begins from a precomputed midstate and processes only the nonce-dependent SHA-256 block plus the second SHA-256.
- `gpu-header.mjs`: converts a serialized 76-byte header prefix into the exact midstate and three big-endian tail words expected by the shader.
- `gpu-header.test.mjs`: checks the GPU uniform byte ordering.
- `bitcoin-work.mjs`: serializes/parses 80-byte Bitcoin block headers, decodes compact `nBits` targets with sign/overflow checks, and verifies a header against its network target.
- `bitcoin-work.test.mjs`: validates header bytes and block hash against the canonical Bitcoin genesis block.
- `block-template.mjs`: validates and normalizes the structural fields returned by Bitcoin Core `getblocktemplate`, including compact network target and transaction metadata.
- `block-template.test.mjs`: tests valid template normalization and rejects malformed targets, ancestry, transaction data, and dependencies.

## Run tests

```sh
node --test deep-core/*.test.mjs
```

## GPU uniform contract

For each new Stratum job/header prefix:
1. Call `prepareGpuHeader(prefix76)`.
2. Upload `midstate` to uniform `uMidstate[0]` with `gl.uniform1uiv`.
3. Upload `tailWords` to uniform `uTail[0]`.
4. Set the current pool share target or network target separately in `uTarget[0]`.
5. Dispatch nonce ranges. The shader adds the linear fragment index to the base nonce and byte-swaps the numeric nonce into Bitcoin's serialized little-endian field.

The first 64 header bytes must be recomputed whenever the header prefix changes. A new nonce alone does not require recomputing the midstate. A changed coinbase extranonce/Merkle root does.

## Correctness constraints

- Header length is exactly 80 bytes; the nonce is serialized little-endian.
- The first 64 bytes are compressed once into the midstate.
- The final 12 bytes of the header prefix plus the 4-byte nonce form the next 64-byte SHA-256 block, with the 640-bit message length.
- The second SHA-256 hashes the 32-byte first digest with a 256-bit length field.
- Bitcoin interprets the SHA-256d digest as a little-endian uint256. Displayed block hash text is the reverse of the raw SHA-256 digest bytes.
- Pool share targets and Bitcoin network targets remain distinct. A pool share is not necessarily a valid network block.
- This shader is not yet wired into the active V2 page. It must pass GPU/CPU differential tests before integration.

## Protocol boundary

The template validator is not a full block builder and does not prove transaction consensus validity. Coinbase transaction construction, transaction selection, witness commitment, Merkle-root construction from the selected transaction set, and final consensus validation still require a trusted Bitcoin Core `getblocktemplate` source and a full transaction/consensus implementation. PPLNS Stratum jobs remain pool-generated work and are not self-generated templates.

## Next engineering phases

1. Run the Node tests in CI and add more known Bitcoin header vectors.
2. Build a WebGL2 adapter that compiles this shader, uploads the midstate/tail uniforms, and handles context loss and safe disposal.
3. Add deterministic GPU/CPU differential tests over many nonce values, including values near uint32 wraparound.
4. Verify target comparison against independently calculated share and network targets.
5. Benchmark old versus midstate shader on the iPhone 11 Pro and older supported devices, including sustained thermal runs.
6. Only then offer this as an opt-in V2 engine. Do not replace the active engine until correctness and device tests pass.
