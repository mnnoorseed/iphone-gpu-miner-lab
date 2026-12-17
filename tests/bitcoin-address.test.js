import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { isValidBitcoinMainnetAddress } from "../v2/worker/src/bitcoin-address.js";

test("accepts a valid Bitcoin mainnet Base58Check address", async () => {
  assert.equal(await isValidBitcoinMainnetAddress("1GJno7dN8qmyaWV8wGEqP7t7nFNgb5W9BF", webcrypto.subtle), true);
});

test("rejects an address with a damaged checksum", async () => {
  assert.equal(await isValidBitcoinMainnetAddress("1GJno7dN8qmyaWV8wGEqP7t7nFNgb5W9B1", webcrypto.subtle), false);
});

test("rejects non-mainnet and malformed addresses", async () => {
  assert.equal(await isValidBitcoinMainnetAddress("mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn", webcrypto.subtle), false);
  assert.equal(await isValidBitcoinMainnetAddress("not-a-bitcoin-address", webcrypto.subtle), false);
});

test("accepts valid native SegWit Bech32 and Bech32m addresses", async () => {
  assert.equal(await isValidBitcoinMainnetAddress("bc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq9e75rs", webcrypto.subtle), true);
  assert.equal(await isValidBitcoinMainnetAddress("bc1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpqqenm", webcrypto.subtle), true);
});
