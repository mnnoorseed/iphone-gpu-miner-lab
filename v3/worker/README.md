# Mini Miner V3 Worker boundary

This Worker is isolated from the V1 and V2 deployments. An isolated V3 test deployment has been provisioned manually in Cloudflare; this repository branch contains the reproducible Worker configuration and source.

## What is implemented

- Owner-admin bearer authentication for provisioning and revoking V3 devices, with an atomic ceiling of 100 active devices; revoked slots can be reused.
- Per-device 256-bit credentials generated with Web Crypto; only SHA-256 credential hashes are stored in V3 D1. The raw credential is returned once at provisioning.
- Device authentication uses the device ID header plus the bearer credential. Device identity and lease owner are derived from the authenticated D1 row; a device cannot choose another owner in its JSON body.
- Device capability registration, per-device dispatch ceilings, measured-hashrate EMA persistence, thermal adjustment, and server-side adaptive lease sizing. There is no project-wide 65,536 nonce cap.
- Server-side calls to the V3 Durable Object coordinator for persistent, disjoint leases. The coordinator secret is never returned to a device.
- Fleet scheduling: the Worker builds a live fleet snapshot from benchmarked devices that requested a nonce lease in the last 90 seconds; idle devices that only poll for work do not reserve a quota. The durable coordinator uses weighted round-robin turns based on measured/thermally-adjusted throughput and per-epoch nonce progress, skips devices at their two-lease cap, and does not reserve fixed quotas for stale/offline devices. Because benchmark telemetry is self-reported, the Worker clamps each device's scheduling weight to 0.25–4× the active-fleet median so one inflated sample cannot dominate fleet allocation.
- Lease-abuse bounds: at most two outstanding leases per device in a work epoch, plus a 100-million-nonce server-side ceiling per lease. Completion or five-minute expiry releases the outstanding slot.
- Admin-triggered Bitcoin Core work creation. The node must report `chain=main` and must not be in initial block download.
- Server-side reconstruction and independent verification of a submitted nonce candidate, durable fleet-epoch invalidation before `submitblock`, and node-side final consensus validation.
- Strict request-body size bounds, exact configured browser-origin checks, per-device endpoint rate limits (work 120/min, profile 30/min, lease and completion 60/min, candidate submission 10/min), structured error logging, and Workers Logs/Traces configuration.
- Authenticated PPLNS-only configuration preflight at `/api/v3/device/pool/config` plus WebSocket-to-TCP/TLS Stratum relay at `/api/v3/device/pool/socket`. The preflight confirms the fixed PPLNS endpoint before a native device may connect. Device credentials are carried in negotiated WebSocket subprotocols (not URL query strings); the relay validates mainnet payout configuration, pins the upstream to `public-pool.io:14333` with TLS, fixes the pool worker name to `<central-payout-address>.<device-id>`, and permits only subscribe/authorize/submit/difficulty/extranonce-subscribe methods. Authorize and submit usernames are overwritten server-side; per-device relay connection attempts are rate-limited to 4/min.
- Template start, stop, and alarm lifecycle operations share a Durable Object serialization gate so a delayed template response cannot reactivate work after an administrator stops the watcher.

## Files

- `index.js`: authenticated Worker gateway and exported Durable Object classes.
- `pool-relay-socket.js`: fixed-destination Cloudflare TCP/TLS connector for Public Pool, loaded only when a device opens the pool WebSocket.
- `pool-relay-session.js`: per-device Durable Object that owns the WebSocket/TCP bridge, enforces one active session per device, and rotates the outbound TCP session every 14 minutes before Cloudflare's 15-minute keep-alive ceiling.
- `template-service.js`: alarm-driven Durable Object that maintains Bitcoin Core long-poll template state, detects changed templates, publishes new work epochs, rolls exhausted nonce ranges with fresh coinbase extranonces, and invalidates active work when stopped or when the node leaves mainnet.
- `../device/index.html` and `../device/client.js`: standalone Safari/WebGL2 device client. The credential is kept in page memory by default; optional browser storage is explicitly user-controlled.
- `../admin/index.html` and `../admin/client.js`: separate owner console for device provisioning/revocation, template watcher control, and work status.
- `../pool/`: authenticated WSS client, fixed-destination TLS relay policy, Stratum job manager, one-shot share submitter, and GPU pool-mining session used by the optional Public Pool mode. The admin token is memory-only.
- `schema.sql`: readable schema source, including bounded per-device rate-limit counters.
- `migrations/0001_v3_core.sql` and `migrations/0002_v3_pool_share_stats.sql`: ordered D1 migrations.
- `wrangler.jsonc`: isolated Worker configuration. Its D1 binding points to the separately provisioned `mini-miner-v3` database; V1/V2 databases are not referenced.

## Required bindings and secrets

Wrangler bindings:
- `DB`: a new D1 database for V3 only.
- `NONCE_COORDINATOR`: the `DurableNonceCoordinator` Durable Object binding.
- `TEMPLATE_SERVICE`: the `V3TemplateService` Durable Object binding.
- `POOL_RELAY`: the `V3PoolRelaySession` Durable Object binding for the authenticated Public Pool TLS relay.

Set these secrets on the V3 Worker (never put them in source control or `vars`):
- `V3_ADMIN_TOKEN`: at least 32 random characters. Used for device provisioning/revocation and template watcher start/stop/status requests.
- `COORDINATOR_TOKEN`: at least 32 random characters. Shared only between the Worker gateway and nonce coordinator.
- `BITCOIN_RPC_URL`: required only when enabling Bitcoin Core block-template mode; use a trusted HTTPS endpoint. HTTP is allowed only for loopback tests.
- `BITCOIN_RPC_USERNAME` and `BITCOIN_RPC_PASSWORD`: dedicated Bitcoin Core RPC credentials, required only for block-template mode, with minimum required RPC permissions.

The Public Pool PPLNS mode does not require Bitcoin Core RPC configuration.

Worker configuration bindings:
- `V3_PAYOUT_ADDRESS`: a V3-specific valid Bitcoin mainnet payout address. It is required for central-payout Public Pool mode and Bitcoin Core coinbase construction. It is configured on the isolated V3 Worker as a `secret_text` binding; its value is intentionally not committed to this repository.
- `V3_ALLOWED_ORIGIN`: exact browser origin allowed by CORS. The current isolated UI origin is `https://mini-miner-v3-ui.pages.dev`.

Do not reuse the V2 D1 database, V2 Worker secrets, V2 coordinator token, or V2 Durable Object namespace.

## Isolated Cloudflare test environment status

1. A new isolated D1 database named `mini-miner-v3` has been provisioned in the Cloudflare account (APAC region); its UUID is recorded in `wrangler.jsonc`. It is separate from the V2 database.
2. Both V3 D1 schema migrations (`0001_v3_core.sql` and `0002_v3_pool_share_stats.sql`) have been applied to the isolated V3 database and the resulting tables/indexes verified. They use `IF NOT EXISTS`; they were applied directly through the D1 API, so Wrangler's `d1_migrations` history table has not been populated. Running `wrangler d1 migrations apply` from `v3/worker` is safe: Wrangler will re-run the idempotent DDL and then record both migrations. Do not manually fabricate migration-history rows. The isolated Worker upload applied the Durable Object migration steps; Cloudflare confirms all three Durable Object classes are bound to the V3 Worker.
3. `V3_ADMIN_TOKEN` and `COORDINATOR_TOKEN` have been generated and configured as Worker secrets. They are not committed to source control or exposed to devices. `V3_PAYOUT_ADDRESS` is configured on the isolated V3 Worker as a secret binding; its value is not committed. Bitcoin Core RPC secrets are not configured because no trusted mainnet RPC endpoint has been supplied.
4. The isolated V3 Worker is deployed as `mini-miner-v3-worker` at `https://mini-miner-v3-worker.noor-dood.workers.dev`; its `workers.dev` subdomain is enabled. The separate V3 Pages UI is deployed at `https://mini-miner-v3-ui.pages.dev` with device and owner-console pages. The Worker CORS configuration is restricted to that Pages origin. Cloudflare confirms the D1 and three Durable Object bindings. These are isolated V3 test resources and do not modify V1, V2, or the older `mini-miner-v3-lab` preview.
5. Open the owner console at `https://mini-miner-v3-ui.pages.dev/v3/admin/`. Before using the owner console, replace the generated `V3_ADMIN_TOKEN` secret in Cloudflare Worker settings with an owner-controlled value (the existing secret is intentionally not retrievable from this project session). Use the same value as the console bearer token. Provision devices with an owner ID; save each returned device credential securely because it is displayed only once. The device page is `https://mini-miner-v3-ui.pages.dev/v3/device/`.
6. Device sends its credential as `Authorization: Bearer ...` and its assigned ID in `X-Mini-Miner-Device`. Submit a capability profile before requesting leases.
7. Start work with `POST /api/v3/admin/work/start`. This obtains a fresh GBT template, verifies the node is synced to mainnet, constructs the coinbase/header prefix, starts a durable nonce epoch, and starts the template watcher.
8. Submit a device profile to `POST /api/v3/device/profile`, for example:
   ```json
   {
     "maxBatchSize": 131072,
     "backend": "webgl2",
     "hardwareConcurrency": 6,
     "thermalState": "nominal",
     "benchmark": { "hashes": 10000000, "elapsedMs": 2000 }
   }
   ```
   The Worker persists raw throughput and a smoothed EMA, then applies thermal adjustment when planning work. Treat the sample as a scheduling hint, not attested hardware telemetry.
9. Request a lease with `POST /api/v3/device/lease` and body `{"workId":"<64-hex>","generation":1,"clientRequestId":"unique-request-key"}`. The server selects lease size from the device profile and remaining nonce budget; the client cannot choose another owner. Repeating the same request ID returns the same persisted lease.
10. In parallel, the durable template watcher long-polls Bitcoin Core, detects changed transaction/block templates, invalidates stale nonce epochs, and publishes fresh work. Check its state from the owner console; stopping it also invalidates the active work epoch.
11. When a device finishes its full lease without finding a candidate, it reports completion with `POST /api/v3/device/lease/complete` and the work ID, generation, and lease ID. Abandoned leases expire after five minutes. The template watcher does not roll an exhausted nonce range while any lease remains active.
12. Submit a candidate with `POST /api/v3/device/candidate` and body `{"workId":"<64-hex>","generation":1,"leaseId":"<lease-id>","nonce":123}`. The Worker first confirms the lease is still active in the coordinator, then reconstructs and independently verifies the complete block before it can call `submitblock`.

## Public Pool relay

The V3 Worker exposes an authenticated WSS endpoint at `/api/v3/device/pool/socket` and routes each device to its own Durable Object session. The private owner console can query `/api/v3/admin/pool/status` to inspect active relay sessions and their scheduled rotation times across the provisioned fleet. It also reports relay-observed accepted, rejected, unknown, and pending share counters from D1. Pending submissions are reconciled to unknown on disconnect, rotation, or recovery after an interrupted session. These are Stratum share acknowledgements only; they are not pool PPLNS earnings, settled BTC, or payout confirmations. The browser client helper is `v3/pool/v3-pool-ws-client.js`; it sends the device ID and 256-bit credential as WebSocket subprotocols, never as URL parameters. The server returns only the public `mini-miner-v3` subprotocol after authenticating the credential against V3 D1.

The relay accepts only `public-pool.io:14333` using Cloudflare Workers outbound TCP with TLS enabled. Solo ports (`3333`/`4333`) and plaintext PPLNS (`13333`) are rejected by `resolvePoolTransport`; the worker's startup configuration defaults to PPLNS TLS. Authenticated devices can query the pool-config preflight, which returns only the approved PPLNS endpoint metadata. It does not accept a device-supplied host, port, TLS setting, payout address, or worker name. The pool username is derived on the server as `<V3_PAYOUT_ADDRESS>.<device-id>`; both `mining.authorize` and `mining.submit` are rewritten to that identity. Each device is limited to four relay connection attempts per minute and one active relay session at a time. The Durable Object rotates the upstream TCP/TLS connection every 14 minutes and the device client reconnects while preserving its nonce-prefix and submission ledgers. Requests are bounded to 64 KiB per frame, 120 Stratum requests per minute, and 64 queued frames per session, and are restricted to the required Stratum V1 methods.

The transport relay, authentication policy, framing, browser wrapper, Stratum work manager, one-shot share submitter, and GPU-backed `PoolMiningSession` are implemented and covered by automated tests. The browser suite exercises GPU candidate generation, independent CPU verification, share submission, and a mocked accepted response. This does **not** prove live Public Pool connectivity: the isolated V3 Worker is deployed, but its central payout address is not configured and no live pool acknowledgement has been reconciled against the pool dashboard. The isolated V3 D1 database, its two schema migrations, and all three Durable Object bindings are provisioned and verified. A live TLS/Stratum handshake and accepted-share test remain release gates.

## Important limits / next work

- The owner action starts the durable template watcher. It uses bounded Bitcoin Core long-poll requests and Durable Object alarms to recover after Worker restarts, publish changed templates, and roll exhausted nonce space only after all issued leases complete or expire after five minutes. This is implemented and unit-tested but has not been exercised in a live Cloudflare Durable Object or against a real node.
- Device capability and benchmark samples are device-reported, persisted in V3 D1, and used by the V3 adaptive scheduler to select lease duration/size and dispatch ceilings. Treat these measurements as scheduling hints, not proof of device performance. Fleet weights are median-clamped; benchmark telemetry is still not cryptographically attested.
- Device credential issuance is currently an admin operation; a user-facing invite/enrollment flow and credential rotation endpoint remain future work.
- The isolated V3 D1 database exists and both SQL migrations have been applied and schema-verified. Wrangler migration history is not yet reconciled. The V3 Worker and Pages UI are deployed with admin/coordinator secrets, the V3 payout-address binding, and Durable Object classes. The owner must rotate the generated admin secret before using the console. A Bitcoin Core RPC endpoint is not configured. No live node request, candidate submission, pool TLS handshake, accepted pool share, or payout has occurred.
- Bitcoin Core `submitblock` remains the final consensus authority. A GPU result or local candidate verification alone is not proof of a valid block.
- Ambiguous `submitblock` transport timeouts must not be retried automatically. Check node state/logs before any manual retry.
