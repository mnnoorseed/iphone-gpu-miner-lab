# Mini Miner V2 — development deployment

## Live development URL

- Owner dashboard: https://mini-miner-v2-api.noor-dood.workers.dev/
- Participant invitation page: https://mini-miner-v2-api.noor-dood.workers.dev/enroll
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
- Owner can approve or revoke devices.
- Server-side owner logout invalidates the session in D1.
- Owner login is rate-limited by IP and email; email and IP values are hashed before storage.
- Enrollment enforces a hard maximum of 100 active or pending devices.
- Device heartbeat and client-reported telemetry endpoints.
- Audit records for owner setup, invitation creation, approval and revocation.

## Not yet implemented

- No GPU mining agent is connected to the V2 enrollment flow.
- No V2 Stratum relay or per-device pool worker sessions yet.
- Share-event API currently records device-reported outcomes only; these are not independently pool-verified.
- Owner login rate limits are enforced per hashed IP and email bucket (15-minute windows); MFA, account recovery, and session management UI are not implemented yet.
- No 100-device concurrency/load test has been completed.
- No automatic compensation or reward splitting. The payout remains central.

Treat this as a private development foundation, not a production mining fleet. Keep V1 in use until V2 passes security, pool, load and device testing.
