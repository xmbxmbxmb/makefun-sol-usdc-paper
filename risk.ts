/** Constrains a number to the inclusive interval [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    throw new RangeError("min must be less than or equal to max");
  }

  return Math.min(max, Math.max(min, value));
}

/** Returns the middle value, or the mean of the two middle values. */
export function median(values: readonly number[]): number {
  if (values.length === 0) {
    return Number.NaN;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }

  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Computes population standard deviation; an empty input returns NaN. */
export function stdev(values: readonly number[]): number {
  if (values.length === 0) {
    return Number.NaN;
  }

  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;

  return Math.sqrt(variance);
}

/** Returns the EMA series, seeded with the first value; alpha must be in [0, 1]. */
export function ema(values: readonly number[], alpha: number): number[] {
  if (alpha < 0 || alpha > 1) {
    throw new RangeError("alpha must be between 0 and 1");
  }
  if (values.length === 0) {
    return [];
  }

  const result = [values[0]];
  for (let index = 1; index < values.length; index += 1) {
    const previous = result[index - 1];
    result.push(alpha * values[index] + (1 - alpha) * previous);
  }

  return result;
}

/** Returns fractional change (0.1 means 10%); zero baseline returns NaN. */
export function pctChange(previous: number, current: number): number {
  if (previous === 0) {
    return Number.NaN;
  }

  return (current - previous) / Math.abs(previous);
}

/** Returns the largest peak-to-trough decline as a positive fraction. */
export function drawdown(values: readonly number[]): number {
  if (values.length < 2) {
    return 0;
  }

  let peak = values[0];
  let maximumDrawdown = 0;

  for (let index = 1; index < values.length; index += 1) {
    const value = values[index];
    if (value > peak) {
      peak = value;
    }
    if (peak > 0) {
      maximumDrawdown = Math.max(maximumDrawdown, (peak - value) / peak);
    }
  }

  return maximumDrawdown;
}

/** Computes mean excess return divided by population deviation, without annualizing. */
export function sharpeLike(
  returns: readonly number[],
  riskFreePerPeriod = 0,
): number {
  if (returns.length === 0) {
    return Number.NaN;
  }

  const excessReturns = returns.map((value) => value - riskFreePerPeriod);
  const volatility = stdev(excessReturns);
  if (volatility === 0) {
    return Number.NaN;
  }

  const meanExcessReturn =
    excessReturns.reduce((sum, value) => sum + value, 0) / excessReturns.length;
  return meanExcessReturn / volatility;
}

/** Returns risk-budget-limited units for an entry and stop price. */
export function positionCap(
  equity: number,
  riskFraction: number,
  entryPrice: number,
  stopPrice: number,
): number {
  if (equity < 0) {
    throw new RangeError("equity must not be negative");
  }
  if (riskFraction < 0 || riskFraction > 1) {
    throw new RangeError("riskFraction must be between 0 and 1");
  }
  if (entryPrice <= 0 || stopPrice < 0) {
    throw new RangeError("prices must be non-negative and entryPrice must be positive");
  }

  const riskPerUnit = Math.abs(entryPrice - stopPrice);
  if (riskPerUnit === 0) {
    return 0;
  }

  return (equity * riskFraction) / riskPerUnit;
}
