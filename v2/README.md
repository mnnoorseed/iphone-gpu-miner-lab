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

## Current capabilities

- Owner bootstrap and password login.
- Owner-only dashboard API using a bearer session token.
- Single-use invitation codes with expiry (1–168 hours).
- Participant disclosure and explicit consent before enrollment.
- Device credential issued once and stored hashed in D1.
- New devices enter pending state and require owner approval.
- Owner can approve or revoke devices; participants can self-revoke from the device page.
- Device verification distinguishes pending owner approval from invalid or revoked credentials.
- Server-side owner logout invalidates the session in D1.
- Owner login is rate-limited by IP and email; email and IP values are hashed before storage.
- Enrollment enforces a hard maximum of 100 active or pending devices.
- Device heartbeat and client-reported telemetry endpoints.
- V2 Stratum relay on the API Worker using one Durable Object session per approved device.
- Device credentials are exchanged for hashed, one-time, 60-second relay tickets; tickets are consumed once and query strings are redacted from Worker observability.
- Relay rewrites `mining.authorize` to the owner-configured central payout address and fixed pool password; participant devices cannot select a different payout address.
- Pool `mining.submit` responses are correlated and persisted as `pool-response` share events; these are distinct from client-reported share claims.
- Owner can configure the central Bitcoin mainnet payout address in the dashboard; changing it closes active relay sessions.
- Audit records for owner setup, invitation creation, approval, revocation and payout changes.

## Not yet implemented

- No GPU mining agent is connected to the V2 enrollment flow.
- The V2 participant device page is deployed with the existing WebGL2 SHA-256d engine, genesis self-test, manual pool connection, explicit start/stop, and self-revocation.
- The V2 relay records pool-confirmed share accept/reject responses. A live end-to-end mining pilot on a physical iPhone is still required before relying on it.
- Owner login rate limits are enforced per hashed IP and email bucket (15-minute windows); MFA, account recovery, and session management UI are not implemented yet.
- A valid central payout address must be saved by the owner before the relay will issue connection tickets.
- No 100-device concurrency/load test has been completed.
- No automatic compensation or reward splitting. The payout remains central.

The device page imports the unchanged V1 GPU/protocol modules from the existing GitHub Pages deployment. V1 source and its live settings remain untouched.

Treat this as a private development foundation, not a production mining fleet. Keep V1 in use until V2 passes security, pool, load and device testing.
