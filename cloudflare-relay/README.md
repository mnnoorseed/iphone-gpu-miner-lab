# Mini Miner Stratum Relay

This optional Cloudflare Worker + SQLite Durable Object bridges browser WSS to one fixed Stratum TCP/TLS endpoint. It is not an open proxy: the upstream host and port are configured by the operator, not accepted from the browser.

## Required Worker variables

Set these in Cloudflare Workers & Pages → the Worker → Settings → Variables:

- \`POOL_HOST\`: exact hostname of the selected pool.
- \`POOL_PORT\`: its documented Stratum TLS TCP port.
- \`POOL_TLS\`: \`true\` when the pool endpoint uses TLS.
- \`ALLOWED_ORIGIN\`: \`https://mnnoorseed.github.io\`.

Do not configure a plaintext pool endpoint for a real payout worker. The browser-to-Worker leg is WSS; the Worker-to-pool leg should use TLS.

## Deployment outline

1. Create a Cloudflare account on the Free plan.
2. Create a Worker and deploy the contents of \`src/index.js\`.
3. Add a SQLite-backed Durable Object binding named \`STRATUM_RELAY\`, class \`StratumRelay\`, and apply the \`v1\` migration from \`wrangler.toml\`.
4. Set the four variables above after a pool has been independently verified.
5. Use the deployed Worker URL with path \`/stratum\` as the browser miner's WSS endpoint.

The Durable Object allows the TCP connection and WebSocket session to remain associated. The Free plan has finite daily request and duration quotas; this relay is intended for a small personal experiment, not public multi-user service.

No wallet seed phrase or private key is used or required. The relay forwards Stratum traffic and does not store worker credentials or payout addresses.
