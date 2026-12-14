# iPhone GPU Miner Lab

An educational benchmarking project for testing legacy iPhone browser and GPU capabilities.

## Benchmarks

- [GPU shader benchmark](./) — open the GitHub Pages homepage.
- [SHA-256d reference benchmark](./sha256d-reference.html) — sequential double-SHA-256 using the browser Web Crypto API.

## Important scope notes

- The SHA-256d reference test is a browser cryptography baseline. It does not directly measure GPU throughput, and browser implementations may use platform acceleration internally.
- Neither benchmark connects to a mining pool, submits proof-of-work shares, or earns cryptocurrency.
- The next engineering stage is a separate WebGL2 SHA-256 kernel experiment, followed by correctness checks against known SHA-256 test vectors before any performance claims.
- Keep test sessions short, monitor device heat, and stop if the phone becomes unusually hot or displays a temperature warning.

## Run

Open the project through GitHub Pages over HTTPS. On the SHA-256d page, run the 20-second test three times with cooling intervals, save each result, then export the JSON file for analysis.
