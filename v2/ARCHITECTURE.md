# Mini Miner V2 — Fleet foundation

## Product decisions

- Mining mode: Bitcoin Solo through the existing selected pool.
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
3. **Device agent** — browser client with stable generated device ID, explicit start/stop controls, heartbeat, local GPU validation, and reconnect with backoff. No background mining claim: mobile Safari must remain foregrounded and can suspend execution.
4. **Credential broker** — short-lived, single-use enrollment/connection tickets exchanged for scoped per-device credentials. The long-lived relay secret must never be sent to browsers or participants.
5. **Stratum relay** — a one-use 60-second ticket is exchanged for one per-device Durable Object WebSocket session. The relay validates active device status, enforces one session per device, rewrites pool authorization to the central payout address, bounds queues, monitors revocation, and correlates pool responses to submitted shares. Capacity is validated progressively; 100 sessions is a target, not an assumed Cloudflare entitlement.
6. **Telemetry store** — device heartbeat and client-reported hashrate kept distinct from pool-confirmed accepted/rejected share events. Never label a client-reported share as accepted without a pool response.
7. **Pool adapter** — Solo pool endpoint and payout address remain owner-controlled. Worker names are unique per device where supported. A common payout address does not create an automatic participant reward-sharing agreement.

## Security and privacy

- Owner dashboard requires authentication; no public device inventory.
- Invitation codes are random, single-use, short-lived, and stored hashed server-side.
- Participants see the mining purpose, expected resource/battery/thermal/network use, central payout arrangement, and data collected before consenting.
- Per-device credentials are scoped, revocable, and never equal to the relay master secret.
- Do not collect precise location, contacts, unrelated browsing data, or device identifiers beyond what is necessary.
- Audit owner actions: invitation create/revoke, device approve/suspend/revoke, config publish.
- Rate-limit owner login by hashed IP and email buckets; rate-limit enrollment and relay handshakes; enforce origin checks, message-size limits, and session quotas.
- Enforce the 100-device limit in the enrollment transaction, not only in the dashboard or invitation UI.
- No remote start without participant's explicit action. Participants can stop and revoke locally.

## Data model (initial)

- `Owner`: auth subject, createdAt.
- `Invitation`: tokenHash, createdBy, expiresAt, maxUses=1, status.
- `Device`: deviceId, label, ownerGroup (local/remote), model (optional), appVersion, consentAt, status, credentialId, createdAt, lastSeenAt.
- `DeviceTelemetry`: deviceId, timestamp, reportedHashrate, gpuValidation, sessionState, appVersion.
- `ShareEvent`: deviceId, timestamp, poolJobId, difficulty, outcome (accepted/rejected/error), poolResponseId.
- `AuditEvent`: actor, action, targetId, timestamp, minimal metadata.

Avoid storing payout private keys or seed phrases. Only the public payout address is needed.

## Deployed backend foundation (development only)

- Cloudflare D1 database: `mini-miner-v2` (APAC primary).
- Cloudflare Worker API: `mini-miner-v2-api`, served on the account's workers.dev subdomain.
- The existing `mini-miner-stratum-relay` Worker was not modified.
- API endpoints cover owner setup/login, rate limiting, invitation/enrollment, owner approval/revocation, device heartbeat, device-reported share events, central payout configuration, one-use relay ticket issuance, WebSocket relay, and private dashboard reads.
- Bootstrap is one-time and guarded by a high-entropy code hash in the Worker. The plaintext code is not committed to the repository.
- Owner sessions are bearer tokens stored as hashes in D1. Device credentials are also stored as hashes.
- Device enrollment is pending until the owner approves it. Heartbeats are accepted only for approved active devices.
- Device heartbeat and hashrate telemetry remain client-reported. Pool share outcomes are separately recorded only after the upstream Stratum response is received by the V2 relay.
- V2 owner dashboard, enrollment page, and participant device miner are served by the dedicated V2 Worker. The device page imports the unchanged V1 GPU/protocol modules from the existing GitHub Pages deployment; V1 files are not modified.

## Rollout and acceptance gates

1. **Foundation (this branch):** isolated V2 docs and dashboard shell; no production changes.
2. **Owner authentication and storage:** verify private access and durable persistence before issuing invitations.
3. **Invitation/enrollment:** one-time expiry, consent, approval, credential revocation tests.
4. **Two-device pilot:** distinct identities, simultaneous sessions, accurate pool-confirmed share attribution.
5. **10-device load test:** reconnect storms, rate limiting, session accounting, resource usage.
6. **25/50/100:** progressive sustained tests. Do not increase limits until the previous stage passes.

Each stage must pass security checks, automated tests, and a manual review. Do not merge into `main` or deploy V2 publicly without explicit owner approval.

## Current limitations / open implementation requirements

- The current V1 relay has a shared-token gate and a four-session limit in one Durable Object. It is not suitable for the target fleet as-is.
- The browser GPU mining page and relay are deployed, but they have not yet completed a live physical-device end-to-end pilot. Do not treat V2 as production-ready.
- Cloudflare plan limits, Durable Object architecture, storage choice, and billing must be verified before promising 100 concurrent long-lived upstream sessions.
- Public Pool authorization, share acceptance, and per-device attribution still require an end-to-end live pilot.
- The owner must set and verify the central payout address before any device can obtain a relay ticket.
- Browser mining is subject to thermal throttling, battery wear, foreground restrictions, and device-specific GPU limits.

## V1 preservation check

Before any V2 merge/deploy, compare `main` against its recorded baseline and confirm no V1 files, relay secrets, or Pages deployment settings were modified.