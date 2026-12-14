# Mini Miner Stratum Relay

This optional Cloudflare Worker + SQLite Durable Object bridges browser WSS to one fixed Stratum V1 TCP/TLS endpoint. It is not an open proxy: the upstream host and port are configured by the operator, not accepted from the browser.

## Required Worker variables

Set these in Cloudflare Workers & Pages → the Worker → Settings → Variables:

- `POOL_HOST`: exact hostname of the selected pool.
- `POOL_PORT`: its documented Stratum port.
- `POOL_TLS`: `true` for a documented TLS port, otherwise `false`.
- `ALLOW_PLAINTEXT_POOL`: set to `true` only after reviewing the upstream plaintext warning below; omit or set `false` for TLS.
- `ALLOWED_ORIGIN`: `https://mnnoorseed.github.io`.
- `RELAY_TOKEN`: a long random secret. Store it as a Worker secret, not in source control.

The browser connects to `wss://YOUR-WORKER.workers.dev/stratum?token=YOUR_TOKEN`. The token is checked by the Worker and is not sent to the mining pool.

### Current BCH test candidate (only after device benchmark)

If the low-difficulty BCMonster BCH pool is still accepting connections when you are ready to test, its published pool-mode lottery port is configured as:

```text
POOL_HOST=bcmonster.com
POOL_PORT=9984
POOL_TLS=false
ALLOW_PLAINTEXT_POOL=true
ALLOWED_ORIGIN=https://mnnoorseed.github.io
RELAY_TOKEN=<your own long random secret>
```

This port is not TLS-enabled in the pool's published documentation. The explicit plaintext opt-in is therefore required. The pool's corresponding `9994` port is solo mode; do not use it for this PPLNS pool test. Verify the pool's current status and port details again before deployment.

## Upstream encryption

Use a pool's TLS port whenever one exists. Some pools expose ultra-low-difficulty hobby ports only over plaintext TCP. In that case, the Worker-to-pool leg is not encrypted, even though browser-to-Worker is WSS. The pool username is a public payout address and the standard pool password is normally not a signing secret, but a network attacker could redirect your hashrate or tamper with jobs. Only enable `ALLOW_PLAINTEXT_POOL=true` if you accept that risk. Never enter a wallet seed phrase, private key, wallet PIN, or exchange credentials.

## Deployment outline

1. Create a Cloudflare account and Worker.
2. Deploy `src/index.js` with the Durable Object binding and SQLite migration from `wrangler.toml`.
3. Configure the variables above after independently checking the pool's official documentation and current operating status.
4. Use the deployed Worker URL with path `/stratum` and the secret query token as the miner's WSS endpoint.
5. Keep the Worker private; do not publish the token or paste it into screenshots.

The relay limits each Durable Object to four concurrent sessions, caps queued client data at 64 KiB per session, and closes sessions after six minutes. The upstream endpoint is fixed in Worker configuration. The Free plan has finite daily request and duration quotas; verify current Cloudflare limits before relying on it for long sessions.

The relay does not store wallet credentials or payout addresses. It forwards Stratum traffic only.
