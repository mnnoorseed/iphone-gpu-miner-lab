import test from "node:test";
import assert from "node:assert/strict";
import { estimateMiningEconomics } from "../v3/deep-core/profitability-model.js";

test("estimates expected pool revenue and subtracts electricity and hardware costs", () => {
  const result = estimateMiningEconomics({
    deviceHps: 100, networkHps: 10000, blockRewardBtc: 3.125,
    blocksPerDay: 144, poolFeeFraction: 0.02, uptimeFraction: 0.5,
    btcPriceFiat: 60000, powerWatts: 20, electricityPricePerKwh: 0.3,
    hardwareDailyCostFiat: 1
  });
  assert.equal(result.expectedBtcPerDay, 0.002205);
  assert.equal(result.expectedBtcPer30Days, 0.06615);
  assert.equal(result.electricityKwhPerDay, 0.24);
  assert.equal(result.electricityCostFiatPerDay, 0.072);
  assert.equal(result.totalCostFiatPerDay, 1.072);
  assert.equal(result.grossFiatPerDay, 132.3);
  assert.equal(result.netFiatPerDay, 131.228);
  assert.equal(result.breakEvenBtcPriceFiat, 1.072 / 0.002205);
  assert.match(result.basis, /not a payout guarantee/);
});

test("zero uptime yields zero expected revenue and electricity use", () => {
  const result = estimateMiningEconomics({
    deviceHps: 1, networkHps: 100, blockRewardBtc: 3.125,
    btcPriceFiat: 50000, uptimeFraction: 0, powerWatts: 10,
    electricityPricePerKwh: 1
  });
  assert.equal(result.expectedBtcPerDay, 0);
  assert.equal(result.electricityKwhPerDay, 0);
  assert.equal(result.netFiatPerDay, -0);
  assert.equal(result.breakEvenBtcPriceFiat, null);
});

test("rejects missing, non-finite, negative, and out-of-range assumptions", () => {
  const base = { deviceHps: 1, networkHps: 100, blockRewardBtc: 3.125, btcPriceFiat: 50000 };
  for (const patch of [
    { deviceHps: 0 }, { networkHps: -1 }, { blockRewardBtc: NaN },
    { btcPriceFiat: Infinity }, { poolFeeFraction: 1.1 },
    { uptimeFraction: -0.1 }, { powerWatts: -1 },
    { electricityPricePerKwh: -0.01 }, { hardwareDailyCostFiat: -1 }
  ]) {
    assert.throws(() => estimateMiningEconomics({ ...base, ...patch }), RangeError);
  }
  assert.throws(() => estimateMiningEconomics({ ...base, btcPriceFiat: undefined }), RangeError);
});
