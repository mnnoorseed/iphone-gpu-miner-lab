// Mini Miner V3 — transparent, input-driven mining economics.
// This is an expected-value estimator, not a payout forecast or guarantee.
// PPLNS variance, pool luck, stale/rejected shares, payout thresholds and fees beyond
// the configured pool fee are not modeled; use observed accepted-share data for audits.

function finite(value, name, { min = 0, exclusive = false, max = Infinity } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value) ||
      (exclusive ? value <= min : value < min) || value > max) {
    throw new RangeError(name + " is outside its permitted numeric range");
  }
  return value;
}

export function estimateMiningEconomics(input = {}) {
  const deviceHps = finite(input.deviceHps, "deviceHps", { min: 0, exclusive: true });
  const networkHps = finite(input.networkHps, "networkHps", { min: 0, exclusive: true });
  const blockRewardBtc = finite(input.blockRewardBtc, "blockRewardBtc", { min: 0, exclusive: true });
  const blocksPerDay = finite(input.blocksPerDay ?? 144, "blocksPerDay", { min: 0, exclusive: true });
  const poolFeeFraction = finite(input.poolFeeFraction ?? 0, "poolFeeFraction", { min: 0, max: 1 });
  const uptimeFraction = finite(input.uptimeFraction ?? 1, "uptimeFraction", { min: 0, max: 1 });
  const btcPriceFiat = finite(input.btcPriceFiat, "btcPriceFiat", { min: 0, exclusive: true });
  const powerWatts = finite(input.powerWatts ?? 0, "powerWatts");
  const electricityPricePerKwh = finite(input.electricityPricePerKwh ?? 0, "electricityPricePerKwh");
  const hardwareDailyCostFiat = finite(input.hardwareDailyCostFiat ?? 0, "hardwareDailyCostFiat");

  const expectedBtcPerDay = (deviceHps / networkHps) * blockRewardBtc *
    blocksPerDay * uptimeFraction * (1 - poolFeeFraction);
  const grossFiatPerDay = expectedBtcPerDay * btcPriceFiat;
  const electricityKwhPerDay = (powerWatts / 1000) * 24 * uptimeFraction;
  const electricityCostFiatPerDay = electricityKwhPerDay * electricityPricePerKwh;
  const totalCostFiatPerDay = electricityCostFiatPerDay + hardwareDailyCostFiat;
  const netFiatPerDay = grossFiatPerDay - totalCostFiatPerDay;

  return Object.freeze({
    basis: "expected-value; not a payout guarantee",
    expectedBtcPerDay,
    expectedBtcPer30Days: expectedBtcPerDay * 30,
    grossFiatPerDay,
    electricityKwhPerDay,
    electricityCostFiatPerDay,
    hardwareDailyCostFiat,
    totalCostFiatPerDay,
    netFiatPerDay,
    breakEvenBtcPriceFiat: expectedBtcPerDay > 0 ? totalCostFiatPerDay / expectedBtcPerDay : null,
    assumptions: Object.freeze({
      deviceHps, networkHps, blockRewardBtc, blocksPerDay, poolFeeFraction,
      uptimeFraction, btcPriceFiat, powerWatts, electricityPricePerKwh
    })
  });
}
