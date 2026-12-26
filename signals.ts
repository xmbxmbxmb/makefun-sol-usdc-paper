/** OHLCV data for one hourly candle. */
export interface HourlyBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Supported market-state labels for exposure scaling. */
export type MarketRegime = "trend" | "range" | "high-volatility" | "unknown";

/** Direction of an open position for stop checks. */
export type PositionSide = "long" | "short";

function validClose(bar: HourlyBar): boolean {
  return Number.isFinite(bar.close) && bar.close > 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function logReturns(bars: readonly HourlyBar[], count: number): number[] {
  if (!Number.isInteger(count) || count <= 0 || bars.length < count + 1) {
    return [];
  }

  const start = bars.length - count - 1;
  const returns: number[] = [];
  for (let index = start + 1; index < bars.length; index += 1) {
    const previous = bars[index - 1];
    const current = bars[index];
    if (!validClose(previous) || !validClose(current)) return [];
    returns.push(Math.log(current.close / previous.close));
  }
  return returns;
}

/** Returns a bounded directional price-change score over the requested hours. */
export function momentumScore(
  bars: readonly HourlyBar[],
  lookback = 24,
): number {
  const returns = logReturns(bars, lookback);
  if (returns.length === 0) return 0;

  const cumulativeReturn = returns.reduce((total, value) => total + value, 0);
  return cumulativeReturn / (1 + Math.abs(cumulativeReturn));
}

/** Measures directional consistency, from -1 (down) to 1 (up). */
export function trendScore(
  bars: readonly HourlyBar[],
  lookback = 24,
): number {
  const returns = logReturns(bars, lookback);
  if (returns.length === 0) return 0;

  const netMove = returns.reduce((total, value) => total + value, 0);
  const totalTravel = returns.reduce((total, value) => total + Math.abs(value), 0);
  return totalTravel === 0 ? 0 : clamp(netMove / totalTravel, -1, 1);
}

/** Dampens exposure as realized hourly volatility rises above the target. */
export function volatilityDamp(
  bars: readonly HourlyBar[],
  lookback = 24,
  targetHourlyVolatility = 0.02,
): number {
  if (!Number.isFinite(targetHourlyVolatility) || targetHourlyVolatility <= 0) {
    return 0;
  }

  const returns = logReturns(bars, lookback);
  if (returns.length === 0) return 1;

  const mean = returns.reduce((total, value) => total + value, 0) / returns.length;
  const variance = returns.reduce(
    (total, value) => total + (value - mean) ** 2,
    0,
  ) / returns.length;
  const realizedVolatility = Math.sqrt(variance);
  return 1 / (1 + realizedVolatility / targetHourlyVolatility);
}

/** Builds normalized rank weights with rank zero receiving the most weight. */
export function rankDecayWeights(count: number, halfLife = 5): number[] {
  if (!Number.isInteger(count) || count <= 0) return [];
  if (!Number.isFinite(halfLife) || halfLife <= 0) {
    throw new RangeError("halfLife must be a positive finite number");
  }

  const rawWeights = Array.from(
    { length: count },
    (_, rank) => Math.pow(0.5, rank / halfLife),
  );
  const total = rawWeights.reduce((sum, weight) => sum + weight, 0);
  return rawWeights.map((weight) => weight / total);
}

/** Converts a market regime into a non-negative fraction of maximum exposure. */
export function regimeExposure(
  regime: MarketRegime,
  maxExposure = 1,
): number {
  if (!Number.isFinite(maxExposure) || maxExposure <= 0) return 0;

  const regimeFactor: Record<MarketRegime, number> = {
    trend: 1,
    range: 0.5,
    "high-volatility": 0.25,
    unknown: 0.5,
  };
  return maxExposure * regimeFactor[regime];
}

/** Checks whether an hourly candle's range touched a position's stop price. */
export function stopLossTriggered(
  bar: HourlyBar,
  side: PositionSide,
  stopPrice: number,
): boolean {
  if (!Number.isFinite(stopPrice) || stopPrice <= 0) return false;
  if (!Number.isFinite(bar.high) || !Number.isFinite(bar.low)) return false;
  if (bar.low > bar.high) return false;

  if (side === "long") return bar.low <= stopPrice;
  return side === "short" && bar.high >= stopPrice;
}
