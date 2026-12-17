# Mini Miner V2 — development deployment

## Live development URL

- Owner dashboard: https://mini-miner-v2-api.noor-dood.workers.dev/
- Participant invitation page: https://mini-miner-v2-api.noor-dood.workers.dev/enroll
- Participant device miner: https://mini-miner-v2-api.noor-dood.workers.dev/device
- Health endpoint: https://mini-miner-v2-api.noor-dood.workers.dev/health

The dashboard is hosted by the dedicated V2 Worker. It is not the V1 GitHub Pages miner and does not change the existing miner URL.

## Cloudflare resources

- Worker: `mini-miner-v2-api`
- D1 database: `mini-miner-v2`
- D1 database ID is kept in Cloudflare Worker bindings, not in browser code.
- Existing `mini-miner-stratum-relay` was not modified.

## First-time owner setup

1. Open the dashboard URL.
2. Use the one-time bootstrap code provided privately by the project owner/developer.
3. Create the owner email and a password of at least 14 characters.
4. Sign in. The setup endpoint permanently closes after the first owner is created.

The bootstrap code is intentionally not stored in this repository. Do not paste it into issues, commits, or public messages.

## Implemented capabilities

- Owner bootstrap and password login.
- Owner-only dashboard API using a bearer session token; server-side logout invalidates the session.
- Owner login rate limits by hashed IP and email buckets (15-minute windows).
- Single-use invitation codes with expiry (1–168 hours), participant disclosure and explicit consent.
- Device credentials issued once and stored hashed in D1; new devices remain pending until owner approval.
- Owner approval/revocation and participant self-revocation.
- Enrollment enforces a hard maximum of 100 active or pending devices.
- Device heartbeat and client-reported telemetry endpoints. Client-reported hashrate is not independently verified.
- V2 participant page imports the unchanged V1 WebGL2 SHA-256d engine and Stratum protocol modules; it runs the Bitcoin genesis GPU/CPU self-test and requires explicit user start/stop.
- V2 Stratum relay uses one Durable Object session per approved device.
- Device credentials are exchanged for hashed, one-time, 60-second relay tickets; tickets are consumed once and query strings are redacted from Worker observability.
- Relay rewrites `mining.authorize` to the owner-configured central payout address and fixed pool password; participant devices cannot select a different payout address.
- Pool `mining.submit` responses are correlated and persisted as `pool-response` share events. These are separate from client-reported share claims.
- Owner can configure the central Bitcoin mainnet payout address in the dashboard; changing it closes active relay sessions.
- Audit records cover owner setup, invitation creation, approval, revocation and payout changes.

## Validation status and remaining limits

- The V2 GPU miner, relay and pool-response attribution are implemented and deployed to the dedicated development Worker. A successful automated smoke test is not a substitute for a live physical-device end-to-end pilot.
- The next required acceptance gate is a live iPhone test: verify device, pass genesis self-test, connect through the V2 relay, submit a share, and confirm the matching pool-response event appears in the owner dashboard.
- MFA, account recovery and session-management UI are not implemented.
- A valid central payout address must be saved by the owner before the relay will issue connection tickets.
- No 2-device simultaneous pilot or 10/25/50/100-device concurrency/load test has been completed. The 100-device figure is an enrollment cap/target, not a verified concurrency guarantee.
- Cloudflare plan limits, Durable Object capacity, storage usage and billing must be checked during staged load testing.
- No automatic compensation or reward splitting exists. All accepted mining rewards go to the single central payout address.
- Browser mining is foreground-only by design and may be suspended by mobile Safari. Thermal throttling, battery wear and device-specific GPU limits apply.

The device page imports the unchanged V1 GPU/protocol modules from the existing GitHub Pages deployment. V1 source, relay and live settings remain untouched.

Treat this as a private development system, not a production mining fleet. Keep V1 in use until V2 passes physical-device, pool, security and progressive load testing.
