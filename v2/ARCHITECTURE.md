# Mini Miner V2 — Fleet foundation

## Product decisions

- Mining mode: Bitcoin Solo through the selected Public Pool endpoint.
- Fleet target: up to 100 independently operated browser devices.
- Enrollment: owner-issued invitation, explicit participant consent, owner approval.
- Payout: one centrally configured Bitcoin payout address.
- Dashboard: private owner-only access.
- Ownership: mixed local and remote devices.
- V1: remains on `main` and its current deployment. V2 work is isolated on `v2/fleet-foundation`.

## Non-negotiable compatibility boundary

V2 must not alter V1's GPU shader, device batch defaults, pool endpoint, payout identity, relay token, Cloudflare secrets, or deployed Pages application. V2 is developed in a separate directory and branch. No production relay migration is part of this foundation milestone.

## Architecture

1. **Owner control plane** — authenticated owner dashboard, invitation issuance/revocation, device inventory, audit trail and fleet telemetry.
2. **Enrollment service** — one-time, expiring invitation codes; participant-facing disclosure and consent; pending device approval; credential issuance and revocation.
3. **Device agent** — browser client with explicit start/stop controls, heartbeat, local GPU validation and foreground-only mining. Mobile Safari may suspend execution; the app does not claim background mining.
4. **Credential broker** — per-device credentials are stored hashed. A device exchanges its credential for a single-use 60-second relay ticket. The long-lived relay secret is never sent to browsers or participants.
5. **Stratum relay** — a one-use ticket is exchanged for one per-device Durable Object WebSocket session. The relay validates active device status, enforces one session per device, rewrites pool authorization to the central payout address, bounds queues, monitors revocation, and correlates pool responses to submitted shares. Capacity is validated progressively; 100 sessions is a target, not an assumed Cloudflare entitlement.
6. **Telemetry store** — device heartbeat and client-reported hashrate remain explicitly unverified. Pool-confirmed accepted/rejected share events are recorded only after the upstream Stratum response.
7. **Pool adapter** — Solo pool endpoint and payout address remain owner-controlled. A common payout address does not create an automatic participant reward-sharing agreement.

## Security and privacy

- Owner dashboard requires authentication; no public device inventory.
- Invitation codes are random, single-use, short-lived, and stored hashed server-side.
- Participants see the mining purpose, expected resource/battery/thermal/network use, central payout arrangement, and data collected before consenting.
- Per-device credentials are scoped, revocable, and never equal to a relay master secret.
- Do not collect precise location, contacts, unrelated browsing data, or device identifiers beyond what is necessary.
- Audit owner actions: invitation create/revoke, device approve/suspend/revoke, config publish.
- Rate-limit owner login by hashed IP and email buckets; rate-limit enrollment and relay handshakes; enforce origin checks, message-size limits, and session quotas.
- Enforce the 100-device limit during enrollment, not only in the dashboard or invitation UI.
- No remote start without participant's explicit action. Participants can stop and revoke locally.

## Data model (initial)

- `Owner`: auth subject, createdAt.
- `Invitation`: tokenHash, createdBy, expiresAt, maxUses=1, status.
- `Device`: deviceId, label, ownerGroup (local/remote), model (optional), appVersion, consentAt, status, credentialId, createdAt, lastSeenAt.
- `DeviceTelemetry`: deviceId, timestamp, reportedHashrate, gpuValidation, sessionState, appVersion.
- `ShareEvent`: deviceId, timestamp, poolJobId, difficulty, outcome (accepted/rejected/error), poolResponseId.
- `AuditEvent`: actor, action, targetId, timestamp, minimal metadata.

Avoid storing payout private keys or seed phrases. Only the public payout address is needed.

## Deployed backend and device miner (development only)

- Cloudflare D1 database: `mini-miner-v2`.
- Cloudflare Worker API: `mini-miner-v2-api`, served on the account's workers.dev subdomain.
- The existing `mini-miner-stratum-relay` Worker was not modified.
- API endpoints cover owner setup/login, rate limiting, invitation/enrollment, owner approval/revocation, device heartbeat, central payout configuration, one-use relay ticket issuance, WebSocket relay and private dashboard reads.
- Bootstrap is one-time and guarded by a high-entropy code hash in the Worker. The plaintext code is not committed to the repository.
- Owner sessions and device credentials are stored as hashes in D1.
- Device enrollment is pending until the owner approves it. Heartbeats are accepted only for approved active devices.
- The V2 participant page runs the WebGL2 SHA-256d engine imported from unchanged V1 static modules, checks the Bitcoin genesis vector, and provides manual pool connection and start/stop controls.
- The V2 relay records pool share outcomes only after the upstream Stratum response. These are distinct from client-reported telemetry.
- The V2 dashboard, enrollment page and participant miner are served by the dedicated V2 Worker. V1 files and deployment remain untouched.

## Rollout and acceptance gates

1. **Foundation and control plane:** isolated V2 branch, owner authentication, D1 persistence, invitation and approval flows.
2. **Device and relay integration:** deployed GPU miner, one-use relay tickets, central payout enforcement, and pool-response attribution.
3. **One-device physical pilot:** verify enrollment/approval, GPU genesis self-test, pool authorization, share submission, and matching pool-response event in the dashboard.
4. **Two-device pilot:** distinct identities, simultaneous sessions, accurate per-device share attribution and revocation isolation.
5. **10-device load test:** reconnect storms, rate limiting, session accounting and resource usage.
6. **25/50/100:** progressive sustained tests. Do not increase limits until the previous stage passes.

Each stage must pass security checks, automated tests and manual review. Do not merge into `main` or deploy V2 publicly without explicit owner approval.

## Current limitations / open requirements

- The current V1 relay has a shared-token gate and a four-session limit in one Durable Object. It is not suitable for the target fleet as-is.
- V2's device miner and relay are deployed, but a live physical iPhone end-to-end pilot has not yet been completed. Do not treat V2 as production-ready.
- Cloudflare plan limits, Durable Object architecture, storage choice and billing must be verified before promising 100 concurrent long-lived upstream sessions.
- Public Pool authorization, share acceptance and per-device attribution still require an end-to-end live pilot.
- The owner must set and verify the central payout address before any device can obtain a relay ticket.
- Browser mining is subject to thermal throttling, battery wear, foreground restrictions and device-specific GPU limits.
- MFA, account recovery and session-management UI are not implemented.

## V1 preservation check

Before any V2 merge/deploy, compare `main` against its recorded baseline and confirm no V1 files, relay secrets or Pages deployment settings were modified.
