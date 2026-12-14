# iPhone GPU Miner Lab

An educational experiment for measuring legacy iPhone browser, cryptographic, and GPU capabilities.

## Project pages

- [GPU shader benchmark](./)
- [SHA-256d Web Crypto reference](./sha256d-reference.html) — sequential double-SHA-256 baseline.
- [WebGL2 integer capability preflight](./gpu-capability.html) — checks WebGL2, 32-bit integer shader operations, and integer framebuffer readback.

## Current status

- Generic shader benchmark: completed by user.
- SHA-256d Web Crypto reference: implemented; awaiting device measurements.
- WebGL2 integer preflight: implemented; awaiting device test.
- Full GPU SHA-256d kernel: not yet implemented or validated.
- Pool protocol, job handling, share submission, and accepted-share verification: not implemented.

## Important limitations

No current page connects to a mining pool, submits proof-of-work shares, or earns cryptocurrency. A browser benchmark is not a miner. A mining-ready release requires a validated algorithm implementation, correct target comparison, safe pool protocol handling, and verified accepted shares. Never enter a wallet seed phrase or private key into this project.

## Test instructions

Open pages through GitHub Pages over HTTPS. Run short tests with cooling intervals. Stop if a phone becomes unusually hot, displays a temperature warning, or behaves abnormally. Export JSON results and retain them with device model and iOS version when known.


### GPU SHA-256d kernel (experimental; awaiting device validation)
- `gpu-sha256d-lab.html` implements a WebGL2 integer-shader SHA-256d path for an 80-byte Bitcoin-style header and parallel nonce batches.
- GPU digest output is checked against Web Crypto for four nonce values.
- GPU-side 256-bit target comparison is included and has exact-target / one-below boundary tests.
- Benchmark queues GPU draws and waits for completion; it does not perform per-batch CPU readback during the timed loop.
- This is still not a production miner: no live job subscription, pool connection, share submission, accepted-share accounting, or payout handling is implemented.
- Device validation is required before this kernel can be treated as correct or useful.
- Never enter a wallet seed phrase or private key.

- `gpu-sha256d-lab.html` implements a WebGL2 integer-shader SHA-256d path for an 80-byte Bitcoin-style header and parallel nonce batches.
- It compares four GPU digests against the browser Web Crypto implementation before reporting a short throughput benchmark.
- This is not yet a production miner: no target filtering, real block/job parsing, pool connection, share submission, or payout handling is implemented.
- Do not treat the benchmark as mining profitability or connect a wallet/private key.
