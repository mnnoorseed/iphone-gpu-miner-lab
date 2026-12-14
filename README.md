# iPhone GPU Miner Lab

An experimental, browser-based mining research project for legacy iPhones. The goal is to establish whether the devices can execute a correct SHA-256d proof-of-work kernel, then determine whether a legitimate pool can accept low-difficulty shares from a browser client.

## Project pages

- [Original GPU shader benchmark](./) — synthetic graphics workload, not cryptocurrency hashing.
- [SHA-256d Web Crypto reference](./sha256d-reference.html) — sequential CPU/browser baseline.
- [WebGL2 integer capability preflight](./gpu-capability.html) — checks WebGL2 integer shader and framebuffer support.
- [GPU SHA-256d lab](./gpu-sha256d-lab.html) — experimental GPU SHA-256d kernel, CPU digest cross-check, canonical Bitcoin genesis vector, target-comparison boundary test, device diagnostics, and short throughput benchmark.
- [GPU engine self-test](./gpu-engine-selftest.html) — canonical Bitcoin genesis header vector for WebGL2 runtime verification.
- [Miner console](./miner-console.html) — integrated GPU validation, WSS Stratum connection, job assembly, share-target scanning, CPU verification of candidate shares, and pool submission.
- [Stratum core tests](./stratum-core-tests.html) — browser unit tests for protocol parsing, share formatting, nonce allocation, and target conversion. GitHub Actions runs Node unit tests, syntax checks, a headless WebGL2 genesis-vector test, and an end-to-end mock-pool accepted-share test on every push.
- [Cloudflare relay source](./cloudflare-relay/) — optional fixed-upstream WSS-to-Stratum TCP/TLS bridge for browser-only devices; requires a Cloudflare Durable Object deployment and a verified pool endpoint.

## Current implementation

- Generic GPU workload benchmark: user-run test completed.
- Web Crypto SHA-256d reference: implemented.
- WebGL2 integer capability preflight: implemented; one submitted device result passed.
- Physical iPhone 11 Pro (iOS 18.7) SHA-256d result: 158,634.7 hashes/s over 3 seconds; GPU/CPU digest comparisons, Bitcoin genesis vector, and target boundary checks passed. See [`benchmarks/iphone-11-pro-ios-18.7.json`](./benchmarks/iphone-11-pro-ios-18.7.json).
- WebGL2 GPU SHA-256d kernel: implemented experimentally; headless Chromium/SwiftShader CI passes the canonical Bitcoin genesis block vector and target-boundary tests. CI also completes a mock-pool end-to-end test from GPU hashing through CPU verification to an accepted simulated Stratum share. **The iPhone 11 Pro has passed physical digest and target-boundary tests; the iPhone 6s Plus and iPhone 7 still need testing**.
- GPU-side 256-bit target comparison: implemented with equality and one-below boundary checks.
- Stratum V1 primitives: message parser, job notification validation, difficulty/extranonce parsing, share formatting, nonce allocator, Bitcoin-style coinbase/Merkle/header assembly, compact nBits target decoding, and CPU target verification implemented. Header assembly is checked against the canonical Bitcoin genesis block vector; a selected pool's exact job encoding still needs live confirmation.
- Browser WSS transport and miner console: implemented. The console can subscribe, authorize, assemble Bitcoin-style jobs, scan nonces, CPU-verify GPU candidates, discard candidates from superseded jobs, and submit shares. WebSocket connection and request timeouts are enforced. It stops when the page is backgrounded or the WebGL context is lost, and each mining session has a five-minute hard limit. Automated CI verifies this flow against a mock pool; live pool compatibility and accepted shares from an actual pool remain outstanding.
- Live pool selection, pool connection, accepted-share verification against a real server, and payout confirmation: not complete.

## Candidate live pool (not yet connected)

The current candidate is BCMonster Bitcoin Cash (BCH), using its documented Stratum V1 pool-mode lottery port:

- Host: `bcmonster.com`
- Port: `9984` (BCH pool mode; `9994` is the corresponding solo port)
- Advertised difficulty tier: ESP32 / lottery low-difficulty lane; the pool documents a starting difficulty of 0.001 for its lottery ports.
- At the iPhone 11 Pro's measured 158,634.7 H/s, difficulty 0.001 implies about 27 seconds per share on average (4,294,967 expected hashes), or about 11 expected shares in a five-minute session. This is a statistical expectation, not a guaranteed share count; the pool must actually assign and accept this difficulty.
- Worker username: a BCH CashAddr payout address, optionally followed by `.iphone6s` or `.iphone7`.
- Password: `x` for pool mode.
- Published pool fee: 1.5%; published BCH minimum payout: 0.001 BCH.
- The pool documents TLS only for BCH Pro/Elite ports, not the low-difficulty lottery port. The relay would therefore need an explicitly approved plaintext upstream for port 9984. Browser-to-relay remains WSS, but relay-to-pool traffic would not be encrypted; this is a hashrate-redirection/tampering risk, not a reason to ever disclose a wallet private key.

This is a documented candidate, **not a verified live connection**. The pool endpoint, port availability, regional restrictions, current pool operation, and its actual job/share compatibility must be checked before use. Its website and FAQ are the source of the port, mode, difficulty, fee, payout and TLS details:
- https://bcmonster.com/bitcoin-cash-mining-pool.html
- https://bcmonster.com/nerdminer-pool.html
- https://bcmonster.com/faq.html

Do not configure the relay until the physical-device benchmark establishes that the share interval is practical and the operator accepts the plaintext-upstream limitation.

## Critical browser limitation

Safari cannot open a conventional Stratum TCP socket. A browser miner therefore needs a pool that explicitly supports WSS or a trusted TCP-to-WebSocket relay. Do not assume an ordinary `stratum+tcp://` pool URL will work in a browser. Any relay introduces another service and trust boundary.

## Safety and economics

- No real pool has been configured or verified yet; the hosted project is not currently earning cryptocurrency. The CI mock pool is simulated and does not produce payouts.
- SHA-256d mining on old iPhones is not expected to be economically competitive with dedicated ASIC hardware. A pool may reject or be unable to accept extremely low hashrates.
- Never enter a wallet seed phrase or private key. A payout address is not a signing secret, but should only be entered after the pool and payout terms are verified.
- Run short tests with cooling intervals. The miner pauses automatically when Safari is backgrounded and stops on GPU context loss; it does not restart itself. Stop if a phone becomes unusually hot, displays a temperature warning, swells, or shuts down.

## Test instructions

Open pages through GitHub Pages over HTTPS. Run the GPU SHA-256d lab on each iPhone separately, allow its three-second benchmark to finish, then use the Copy diagnostic JSON button to copy the complete output. The output includes browser/device diagnostics; label each result with the phone model manually if Safari does not expose it. Run the Stratum core tests independently; they do not contact a pool.
