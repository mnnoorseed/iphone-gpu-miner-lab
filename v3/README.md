# Mini Miner V3 — Deep Core

V3 is a separate research and implementation line. V1 remains unchanged. V2 remains the operational PPLNS miner and is not replaced by this branch.

## Objective
Combine two independently testable capabilities:
1. Machine/hardware execution: SHA-256d compression optimized around the Bitcoin header layout, GPU execution, nonce scheduling, and CPU verification.
2. Bitcoin protocol work: construct and validate block candidates from real transaction sets and coinbase/Merkle data, rather than treating a pool notification as the source of truth.

## First optimization: SHA-256 midstate
An 80-byte Bitcoin header spans two 64-byte SHA-256 message blocks. The first 64 bytes do not include the nonce. For a fixed header prefix, the chaining state after the first compression can be computed once and reused for every nonce.

The current V2 WebGL shader recomputes that first compression for every fragment. V3's first reference engine exposes the reusable midstate and verifies SHA-256d output against Node's independent SHA-256 implementation and the Bitcoin genesis vector.

This reduces the repeated per-nonce path from three SHA-256 compression calls to two. It does not guarantee a proportional speed increase; GPU occupancy, shader compiler behavior, readback, and Safari scheduling still need measurement.

## Architecture stages
### Stage 0 — Correctness reference
- Pure JavaScript SHA-256 compression reference.
- Reusable first-block midstate.
- Canonical Genesis hash test.
- Independent Node crypto cross-checks across multiple nonce values.

### Stage 1 — GPU midstate kernel
- Upload the 8-word midstate once per header prefix.
- Keep nonce-dependent second-header-block words in the GPU path.
- Retain CPU verification of every GPU candidate.
- Compare old and new kernels with identical headers, nonce ranges, batch dimensions, and runtime.

### Stage 2 — Work construction and nonce leases
- Validate Stratum jobs, extranonce, coinbase, Merkle branches, version, nTime, nBits, and target.
- Validate Bitcoin Core getblocktemplate metadata, compact target consistency, transaction IDs/dependencies, and assemble the canonical 76-byte header prefix once a coinbase Merkle root is available.
- Maintain a canonical internal block-header representation.
- Track clean-job invalidation and nonce/extranonce coverage.
- Use monotonic nonce leases so multiple devices cannot overlap ranges within one immutable work epoch. A V3 adaptive scheduler now profiles each device independently, tracks measured and thermally adjusted throughput, tunes GPU dispatch size separately from lease size, and plans fleet shares proportional to measured sustainable hashrate while enforcing a strict aggregate nonce budget (including fleets with more devices than remaining nonces). Device batch ceilings are local capabilities, not project-wide constants. The in-memory allocator is retained as a local reference. A separate Durable Object coordinator prototype now provides transactional, restart-persistent device-sized nonce leases, per-device idempotency, epoch generations, and stale-epoch invalidation. A per-lease key index also makes candidate validation and completion direct lookups instead of scanning the epoch's idempotency history. A server-only coordinator client and V3WorkOrchestrator connect template publication, adaptive per-device lease sizing, durable lease allocation, local lease adoption/identity checks, and fleet-wide epoch invalidation before block submission. The coordinator is deployed only in the isolated V3 test Worker and is not connected to V2.
- A server-only Bitcoin Core JSON-RPC adapter now requests getblocktemplate and supports submitblock. A long-poll template lifecycle manager tracks longpollid, retains identical header-prefix epochs, invalidates old work before publishing a changed header prefix, and fences shutdown races across outstanding RPC and asynchronous package-construction operations, and rolls exhausted uint32 nonce space into a fresh coinbase-extranonce/header-prefix epoch. Live node credentials and a trusted node endpoint remain unconfigured.

### Stage 3 — Independent block candidate pipeline
- Build a complete coinbase transaction and transaction list.
- Construct the Merkle root and 80-byte header.
- Decode compact nBits and independently verify the network target.
- Validate the full candidate block with a Bitcoin consensus implementation before submission.
- Verify the coinbase witness reserved value and recompute the BIP141 witness commitment from transaction wtxids.
- Submit only a CPU-verified network-target candidate through a trusted node's submitblock interface. A pool share is not a substitute for a network-valid block.

### Stage 4 — Native execution research
Safari WebGL2 runs GPU shaders; it does not expose native GPU machine code, arbitrary instruction-set control, or direct ASIC control. V3 can optimize GLSL/WebGL execution in Safari. A separate native C backend now exposes reusable SHA-256 midstate and an ARMv8 SHA-2 intrinsic path, with a portable reference fallback. It cross-compiles to SHA256H/H2/SU0/SU1 instructions, but has not yet been executed on iPhone hardware. Metal or ASIC-specific tuning remains separate work.

## Separate V3 pool-work path (protocol layer)

A V3 Stratum V1 work manager exists under `v3/pool/`. It accepts the result of `mining.subscribe` and the `mining.set_difficulty`, `mining.set_extranonce`, and `mining.notify` notifications. It assembles the canonical 76-byte header prefix for a pool job, binds each share difficulty to the correct job generation, and tracks clean-job/extranonce generations so work assembled against a superseded job is rejected.

Pool share target and Bitcoin network target are carried as separate fields. A share meeting the pool target is a pool submission candidate; it is not evidence of a network-valid block. The one-shot share submitter records accepted, rejected, and ambiguous outcomes; a timeout is unknown and duplicate attempts are blocked rather than retried. Its per-session ledger is bounded (10,000 records by default) and fails closed at capacity without evicting history. `PoolMiningSession` now connects this manager and submitter to the WebGL2 GPU engine: it CPU-verifies candidate digests, applies the job's share target, submits shares once with a 60-second response window, fences stale job generations, and rolls extranonce2 after exhausting the uint32 nonce space. A bounded 10,000-entry per-session header-prefix ledger prevents reuse of an identical 76-byte prefix across job changes or stop/restart cycles and fails closed rather than evicting history. The V3 Worker also has an authenticated WSS-to-TCP/TLS relay fixed to `public-pool.io:13333` over plain TCP (the optional TLS endpoint is `public-pool.io:14333`); it validates device credentials through WebSocket subprotocols and enforces the server-configured central payout identity. The per-device Durable Object rotates the outbound socket before Cloudflare's connection lifetime limit; the browser reauthorizes and resumes a previously running pool session with bounded exponential backoff (up to eight reconnect attempts). Each device gets a dedicated Durable Object with one active relay session; the upstream socket is rotated after 14 minutes, before Cloudflare's 15-minute outbound-connection keep-alive ceiling, and the browser reconnects with its in-memory nonce-prefix and submission ledgers preserved. The V3 device page now exposes a separate Public Pool mode. The private owner console also exposes per-device relay status and the next scheduled upstream rotation time. The relay records pool share responses directly in D1, distinguishing accepted, rejected, pending, and unknown outcomes; pending submissions become unknown on session loss or recovery. These are pool share acknowledgements, not PPLNS earnings or settled payouts. The page prevents the block-template and pool loops from running simultaneously because they share one WebGL GPU context. These components have automated tests, but no live pool handshake, accepted V3 share, or payout has been verified.

## Commercial feasibility and payout truth

V3 retains its independent Bitcoin Core block-template and block-candidate path. Its optional Stratum PPLNS path is separate: a valid pool share is not a block, and a pool share target must never be confused with Bitcoin's network target. V2 remains the operational, live-tested PPLNS miner. V3 now has an isolated Cloudflare test Worker and Pages UI, but its PPLNS path remains unvalidated against a live pool until TLS/Stratum, accepted-share reconciliation, sustained device stability, and payout verification are completed.

A transparent expected-value estimator is available in `deep-core/profitability-model.js`. It accepts measured device hashrate, network hashrate, block reward, expected blocks per day, pool fee, uptime, BTC/fiat price, device power, electricity tariff, and daily hardware depreciation. It reports expected BTC and fiat revenue, operating costs, net expected fiat value, and break-even BTC price.

The estimator is deliberately input-driven: it does not fetch or invent current network hashrate, BTC price, power draw, uptime, pool fee, or block reward. Its result is an expectation, not a payout guarantee. It does not model PPLNS variance, pool luck, stale/rejected shares, payout thresholds, payout delays, taxes, device replacement risk, or other operating costs. Production profitability reporting must reconcile estimates against actual accepted shares and settled pool payouts over a sustained observation window.

A commercially credible release therefore needs two separate proofs:
- **Technical proof:** real node or pool connection, accepted work/results, stale-work behavior, device stability, and security under real deployment conditions.
- **Economic proof:** measured sustainable fleet hashrate and uptime, observed accepted/rejected shares and settled payouts, full operating costs, and positive net results over a representative period.

Do not infer profitability from GPU hashrate, a simulated candidate, a theoretical network-share ratio, or CI success.

## Non-negotiable correctness rules
- Never count a GPU hit as a valid share until CPU verification reproduces the digest and target comparison.
- Keep pool share target and Bitcoin network target distinct.
- Never retry an ambiguous mining.submit automatically; a timeout is not a rejection.
- Never reuse a nonce range for the same exact 76-byte prefix.
- A changed coinbase extranonce changes the Merkle root and invalidates the previous midstate.
- A Stratum V1 pool job is pool-authoritative work. Independent block construction requires a trusted block-template source and full consensus validation.
- Do not claim block discovery or payout from local hashrate estimates.

## Current status
- Separate branch created from main.
- V3 SHA-256d midstate reference and independent test suite added.
- WebGL2 midstate GPU kernel implemented; Genesis digest and target-boundary checks pass in Chromium/SwiftShader CI.
- Monotonic nonce-work epoch allocator implemented; automated test allocates 100 disjoint 65,536-nonce leases without overlap.
- V2-versus-V3 on-device benchmark page added at v3/deep-core/gpu-benchmark.html; physical iPhone comparison has not yet been run.
- A separate V3 Safari device client is added at v3/device/index.html with WebGL2 capability probing, optional local credential storage, device profile/benchmark upload, adaptive durable lease requests, nonce-range-safe GPU dispatch, device-side SHA-256d and network-target checks, and server-side candidate submission. A separate owner console at v3/admin/index.html provisions/revokes devices and starts mainnet work. Both pages are published on the separate V3 Pages project at `https://mini-miner-v3-ui.pages.dev`; the Worker API is `https://mini-miner-v3-worker.noor-dood.workers.dev`. The central V3 payout address is configured on the isolated Worker; live pool connectivity, accepted shares, and payout remain unverified.
- The V3 device page also includes an optional Public Pool mode. Its default GPU batch is 65,536 nonces when the probed texture and memory budget allow it; smaller devices are bounded by their actual limits. It uses the authenticated WebSocket subprotocol client and fixed-destination TLS relay, a Stratum job manager with per-job difficulty semantics, and a GPU pool-mining session with CPU share verification and one-shot share submission. Automated tests cover protocol policy, framing, authorization, stale jobs, and share outcomes; live Public Pool connectivity and payout remain unverified.
- Durable nonce leases track outstanding/completed/expired work through a bounded active-lease index. With a 100-device cap and two outstanding leases per device, expiry sweeps inspect at most 200 active leases instead of scanning the growing idempotency-request history; validation and completion use direct lease-ID lookups, with completed/expired tombstones retained only for the current bounded epoch. Devices report completed leases; abandoned leases expire after five minutes, and a late completion is classified as expiry rather than normal completion. The template watcher waits for all active leases before rolling an exhausted uint32 nonce range. Candidate submission revalidates the lease, then atomically claims one candidate and fences all other outstanding leases before the one-shot submitblock call.
- The owner console starts/stops an isolated V3TemplateService Durable Object. It long-polls Bitcoin Core with bounded timeouts, detects transaction/block-template changes, publishes fresh work epochs, rolls exhausted nonce space with a new coinbase extranonce, and invalidates active work on stop or when the node leaves mainnet. Alarm lifecycle tests pass in CI; live Cloudflare Durable Object behavior remains unverified.
- A strict getblocktemplate result parser, transaction Merkle-root calculator, and 76-byte header-prefix builder are implemented and tested against the Genesis header.
- Deterministic custom coinbase construction is implemented for templates that provide `coinbasevalue`, including BIP34 height encoding, BIP141 witness commitment output/witness serialization, and scriptPubKey derivation for mainnet P2PKH, P2SH, SegWit v0, and Taproot v1 addresses.
- Complete block-candidate serialization is implemented: verify every template transaction txid/wtxid against raw bytes, construct/verify coinbase, independently recompute the BIP141 witness commitment, calculate the txid Merkle root, assemble the 80-byte header, and serialize the full block. Genesis reconstruction and SegWit commitment tests cover these paths.
- A BitcoinBlockWorkPackage joins template construction, nonce leasing, CPU target verification, full candidate serialization, stale-lease invalidation, and guarded submitblock calls. The RPC adapter supports getblocktemplate and submitblock; live node integration and actual block submission remain untested.
- Native ARM64 C backend provides a reusable SHA-256 midstate API and SHA-2 intrinsic path. Native CI checks compare 64 deterministic vectors against Node crypto, run the Genesis vector, and verify AArch64 SHA256H/H2/SU0/SU1 code generation. This validates the portable backend on the CI host; the ARM intrinsic path is not yet executed on iPhone hardware.
- The isolated V3 Worker and Pages UI are deployed separately; no V3 deployment is made to V1 or V2. V3 D1 schema and all three Durable Object classes are provisioned. The central payout address is configured on the isolated Worker, while the Bitcoin Core RPC endpoint remains unconfigured. No live pool handshake, accepted share, block submission, or payout has been verified.
