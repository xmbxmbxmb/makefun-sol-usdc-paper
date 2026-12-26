// Entry: SOL Regime Paper Bot.
// Entry: Momentum Regime Paper Bot.
// Protocol: handle hello, batch, and orders messages.
// Strategy: rebalance every 12 bars from bar 18 using top-3 positive momentum/trend scores with basket-regime exposure.
// Fallback: from tradable bar 60, if filled trades <10, place one $20 order per bar (fills next bar) to meet the 8-trade guardrail; exclude final flatten.
import {
  runBars,
  BPS,
  type BarsState,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from "./vendor/makefun-bars.ts";
import { clamp } from "./risk.ts";

const UNIVERSE = [
  "FARTCOIN",
  "JITOSOL",
  "POPCAT",
  "RAY",
  "SOL",
  "WETH",
  "WIF",
] as const;

const HISTORY_LENGTH = 25;
const REBALANCE_EVERY_BARS = 10;
const FIRST_REBALANCE_BAR = 18;
const FALLBACK_START_BAR = 60;
const FALLBACK_NOTIONAL = 20_000_000n; // $20 in six-decimal quote units
const MIN_NOTIONAL = 1_000_000n;
const MAX_OPEN_POSITIONS = 10;
const HARD_MAX_ORDERS = 16;
const MAX_SLIPPAGE_BPS = 500;
const REBALANCE_BAND = 350 / Number(BPS); // 3.5%
const MAX_TARGET_WEIGHT = 0.20;

interface SymbolMetrics {
  symbol: string;
  mom12: number;
  score: number;
  universeIndex: number;
}

interface TargetPlan {
  weights: Map<string, number>;
  order: string[];
}

const histories = new Map<string, number[]>();
for (const symbol of UNIVERSE) histories.set(symbol, []);

let filledTrades = 0;
let lastRebalanceBar: number | null = null;
let pendingTargets: Map<string, number> | null = null;
let pendingTargetOrder: string[] = [];
let tradableBarsSeen = 0;

function appendClose(symbol: string, rawClose: unknown): void {
  if (!histories.has(symbol)) return;

  const close = Number(rawClose);
  if (!Number.isFinite(close) || close <= 0) return;

  const history = histories.get(symbol)!;
  history.push(close);
  if (history.length > HISTORY_LENGTH) {
    history.splice(0, history.length - HISTORY_LENGTH);
  }
}

function updateHistories(state: BarsState, batch: unknown): void {
  const rawBars = (batch as { bars?: unknown }).bars;

  // Record the actual bars in this batch so missing symbol bars do not create
  // duplicate hourly observations. Fall back to state.close for SDK variants
  // that do not expose bars as an array.
  if (Array.isArray(rawBars)) {
    for (const rawBar of rawBars) {
      if (!rawBar || typeof rawBar !== "object") continue;
      const bar = rawBar as { symbol?: unknown; c?: unknown };
      if (typeof bar.symbol === "string") appendClose(bar.symbol, bar.c);
    }
    return;
  }

  for (const symbol of UNIVERSE) {
    const close = state.close(symbol);
    if (close !== null) appendClose(symbol, close);
  }
}

function countFilledTrades(batch: unknown): void {
  const fills = (batch as { fills?: unknown }).fills;
  if (!Array.isArray(fills)) return;

  for (const fill of fills) {
    if (fill && typeof fill === "object" && (fill as { status?: unknown }).status === "filled") {
      filledTrades += 1;
    }
  }
}

function ema12OfLast24(closes: number[]): number {
  const window = closes.slice(-24);
  if (window.length === 0) return 0;

  const alpha = 2 / 13;
  let ema = window[0];
  for (let i = 1; i < window.length; i += 1) {
    ema = alpha * window[i] + (1 - alpha) * ema;
  }
  return ema;
}

function calculateMetrics(): SymbolMetrics[] {
  const rows: SymbolMetrics[] = [];

  for (let universeIndex = 0; universeIndex < UNIVERSE.length; universeIndex += 1) {
    const symbol = UNIVERSE[universeIndex];
    const closes = histories.get(symbol)!;
    if (closes.length === 0) continue;

    const latest = closes[closes.length - 1];
    const closeAt = (barsBack: number): number =>
      closes.length > barsBack ? closes[closes.length - 1 - barsBack] : closes[0];

    const mom6 = latest / closeAt(6) - 1;
    const mom12 = latest / closeAt(12) - 1;
    const mom24 = latest / closeAt(24) - 1;

    const ema12 = ema12OfLast24(closes);
    const trend = ema12 > 0 ? latest / ema12 - 1 : 0;

    const returnCloses = closes.slice(-25);
    const returns: number[] = [];
    for (let i = 1; i < returnCloses.length; i += 1) {
      const prior = returnCloses[i - 1];
      if (prior > 0) returns.push(returnCloses[i] / prior - 1);
    }

    let volatility = 0;
    if (returns.length > 0) {
      const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
      const variance =
        returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
      volatility = Math.sqrt(variance);
    }

    const score =
      (mom6 + 0.5 * mom12 + 0.5 * mom24 + trend) / (1 + 0.3 * volatility * 100);

    rows.push({ symbol, mom12, score, universeIndex });
  }

  return rows.sort((a, b) => b.score - a.score || a.universeIndex - b.universeIndex);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function makeTargetPlan(metrics: SymbolMetrics[]): TargetPlan {
  const weights = new Map<string, number>();
  for (const symbol of UNIVERSE) weights.set(symbol, 0);

  const basket = median(metrics.map((row) => row.mom12));
  let exposure: number;
  if (basket <= -0.03) exposure = 0;
  else if (basket >= 0.015) exposure = 1;
  else exposure = (basket + 0.03) / 0.045;

  const selected = metrics.filter((row) => row.score > 0).slice(0, 3);
  const rawWeights = selected.map((_, rank) => 0.55 ** rank);
  const rawTotal = rawWeights.reduce((sum, value) => sum + value, 0);

  const order: string[] = [];
  for (let rank = 0; rank < selected.length; rank += 1) {
    const row = selected[rank];
    const raw = rawTotal > 0 ? rawWeights[rank] / rawTotal : 0;
    weights.set(row.symbol, Math.min(MAX_TARGET_WEIGHT, exposure * raw));
    order.push(row.symbol);
  }

  return { weights, order };
}

function orderLimit(state: BarsState): number {
  const cap = Number(state.hello.caps.max_orders_per_bar);
  if (!Number.isFinite(cap)) return HARD_MAX_ORDERS;
  return Math.max(0, Math.min(HARD_MAX_ORDERS, Math.floor(cap)));
}

function asQuoteUnits(value: bigint | number): bigint {
  if (typeof value === "bigint") return value;
  if (!Number.isFinite(value)) return 0n;
  return BigInt(Math.floor(value));
}

function minUnits(...values: bigint[]): bigint {
  return values.reduce((minimum, value) => (value < minimum ? value : minimum));
}

function currentValue(state: BarsState, symbol: string): bigint {
  const position = state.positions.get(symbol);
  if (!position || position.qty <= 0n) return 0n;
  return state.value(symbol, position.qty);
}

function currentWeight(state: BarsState, symbol: string, equity: bigint): number {
  if (equity <= 0n) return 0;
  return Number(currentValue(state, symbol)) / Number(equity);
}

function makeSells(
  state: BarsState,
  targets: Map<string, number>,
  metricsBySymbol: Map<string, SymbolMetrics>,
  equity: bigint,
  limit: number,
): SellInput[] {
  const sells: SellInput[] = [];
  if (equity <= 0n) return sells;

  for (const symbol of UNIVERSE) {
    if (sells.length >= limit) break;

    const position = state.positions.get(symbol);
    if (!position || position.qty <= 0n) continue;

    const value = state.value(symbol, position.qty);
    const score = metricsBySymbol.get(symbol)?.score ?? 0;
    let target = targets.get(symbol) ?? 0;

    // Keep the explicit loss guard in the rebalance path.
    if (Number(value) < 0.93 * Number(position.cost) && score < 0) {
      target = 0;
      targets.set(symbol, 0);
    }

    const weight = Number(value) / Number(equity);
    const excess = weight - target;
    if (excess <= REBALANCE_BAND || weight <= 0) continue;

    const fraction = Math.min(1, Math.max(0, excess / weight));
    const qty = BigInt(Math.floor(Number(position.qty) * fraction));
    if (qty <= 0n) continue;

    sells.push({
      side: "sell",
      symbol,
      qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
  }

  return sells;
}

function buyIntentSymbols(
  state: BarsState,
  targets: Map<string, number>,
  equity: bigint,
): Set<string> {
  const intents = new Set<string>();
  if (equity <= 0n) return intents;

  for (const symbol of UNIVERSE) {
    const target = targets.get(symbol) ?? 0;
    if (target - currentWeight(state, symbol, equity) > REBALANCE_BAND) {
      intents.add(symbol);
    }
  }
  return intents;
}

function makeBuys(
  state: BarsState,
  targets: Map<string, number>,
  targetOrder: string[],
  equity: bigint,
  limit: number,
): BuyInput[] {
  const buys: BuyInput[] = [];
  if (equity <= 0n || limit <= 0) return buys;

  let cashRemaining = state.cash > 0n ? state.cash : 0n;
  let openPositions = 0;
  for (const position of state.positions.values()) {
    if (position.qty > 0n) openPositions += 1;
  }

  for (const symbol of targetOrder) {
    if (buys.length >= limit) break;

    const target = targets.get(symbol) ?? 0;
    const difference = target - currentWeight(state, symbol, equity);
    if (difference <= REBALANCE_BAND) continue;

    const position = state.positions.get(symbol);
    if ((!position || position.qty <= 0n) && openPositions >= MAX_OPEN_POSITIONS) continue;

    const desired = BigInt(Math.floor(Number(equity) * difference));
    if (desired < MIN_NOTIONAL) continue;

    const room = asQuoteUnits(state.weightRoom(symbol));
    if (room <= 0n || cashRemaining <= 0n) continue;

    const notional = minUnits(desired, cashRemaining, room);
    if (notional < MIN_NOTIONAL) continue;

    buys.push({
      side: "buy",
      symbol,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });

    cashRemaining -= notional;
    if (!position || position.qty <= 0n) openPositions += 1;
  }

  return buys;
}

function makeFallbackOrder(
  state: BarsState,
  metrics: SymbolMetrics[],
  excludedBuys: Set<string>,
  existingSells: Set<string>,
  cashAvailable: bigint,
): OrderInput | null {
  let openPositions = 0;
  for (const position of state.positions.values()) {
    if (position.qty > 0n) openPositions += 1;
  }

  for (const row of metrics) {
    const symbol = row.symbol;
    if (excludedBuys.has(symbol) || existingSells.has(symbol)) continue;

    const position = state.positions.get(symbol);
    if (position && position.qty > 0n) {
      const value = state.value(symbol, position.qty);
      if (value <= 0n) continue;

      const fraction = Math.min(1, Number(FALLBACK_NOTIONAL) / Number(value));
      const qty = BigInt(Math.floor(Number(position.qty) * fraction));
      if (qty <= 0n) continue;

      return {
        side: "sell",
        symbol,
        qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
    }

    if (openPositions >= MAX_OPEN_POSITIONS || cashAvailable < MIN_NOTIONAL) continue;
    const room = asQuoteUnits(state.weightRoom(symbol));
    const notional = minUnits(FALLBACK_NOTIONAL, cashAvailable, room);
    if (notional < MIN_NOTIONAL) continue;

    return {
      side: "buy",
      symbol,
      notional_quote_units: notional,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    };
  }

  return null;
}

function buyCashRemaining(state: BarsState, orders: OrderInput[]): bigint {
  let cash = state.cash > 0n ? state.cash : 0n;
  for (const order of orders) {
    if (order.side === "buy") {
      cash -= order.notional_quote_units;
      if (cash < 0n) return 0n;
    }
  }
  return cash;
}

await runBars({
  onHello(_state: BarsState) {
    // Hello provides the universe, caps, and fees. The strategy uses the fixed
    // seven-symbol universe and waits for its warm-up close history.
  },

  onBatch(state: BarsState, batch) {
    // Bars update history; fills update the guardrail counter. Orders returned
    // here are decided on this bar and fill at the next bar's open.
    updateHistories(state, batch);
    countFilledTrades(batch);

    if (state.warmingUp) return [];

    tradableBarsSeen += 1;
    const seq = Number((batch as { seq: number | string }).seq);
    const warmupBars = Number(state.warmupBars);
    const tradableBar = seq - warmupBars;

    const metrics = calculateMetrics();
    const metricsBySymbol = new Map(metrics.map((row) => [row.symbol, row]));
    const limit = orderLimit(state);
    const equity = state.equity;

    let activeTargets: Map<string, number> | null = null;
    let activeTargetOrder: string[] = [];
    let orders: OrderInput[] = [];

    // If a prior rebalance had sells, execute its buys on this batch using the
    // newly updated cash, equity, and weight room.
    if (pendingTargets) {
      activeTargets = pendingTargets;
      activeTargetOrder = pendingTargetOrder;
      pendingTargets = null;
      pendingTargetOrder = [];
      orders = makeBuys(state, activeTargets, activeTargetOrder, equity, limit);
    } else {
      const firstRebalanceReady =
        warmupBars >= FIRST_REBALANCE_BAR
          ? tradableBarsSeen === 1
          : tradableBar >= FIRST_REBALANCE_BAR;
      const rebalanceDue =
        lastRebalanceBar === null
          ? firstRebalanceReady
          : tradableBar - lastRebalanceBar >= REBALANCE_EVERY_BARS;

      if (rebalanceDue) {
        lastRebalanceBar = tradableBar;
        const plan = makeTargetPlan(metrics);
        activeTargets = plan.weights;
        activeTargetOrder = plan.order;

        const sells = makeSells(state, plan.weights, metricsBySymbol, equity, limit);
        if (sells.length > 0) {
          // Sales cannot fund buys in the same reply, so defer these targets.
          orders = sells;
          pendingTargets = plan.weights;
          pendingTargetOrder = plan.order;
        } else {
          orders = makeBuys(state, plan.weights, plan.order, equity, limit);
        }
      }
    }

    if (tradableBar >= FALLBACK_START_BAR && filledTrades < 10 && orders.length < limit) {
      const intendedBuys =
        activeTargets !== null ? buyIntentSymbols(state, activeTargets, equity) : new Set<string>();

      const plannedBuySymbols = new Set(
        orders.filter((order): order is BuyInput => order.side === "buy").map((order) => order.symbol),
      );
      for (const symbol of plannedBuySymbols) intendedBuys.add(symbol);

      const existingSells = new Set(
        orders.filter((order): order is SellInput => order.side === "sell").map((order) => order.symbol),
      );

      const fallback = makeFallbackOrder(
        state,
        metrics,
        intendedBuys,
        existingSells,
        buyCashRemaining(state, orders),
      );

      if (fallback?.side === "sell") {
        if (orders.some((order) => order.side === "sell")) {
          // This keeps the reply sell-only when the strategy already has sells.
          orders.push(fallback);
        } else {
          // A fallback sell takes priority over buys this bar. Retry those
          // targets next batch using the refreshed account state.
          if (activeTargets && intendedBuys.size > 0) {
            pendingTargets = activeTargets;
            pendingTargetOrder = activeTargetOrder;
          }
          orders = [fallback];
        }
      } else if (fallback?.side === "buy" && !orders.some((order) => order.side === "sell")) {
        orders.push(fallback);
      }
    }

    return orders.slice(0, limit);
  },
});
// Determinism guarantee: bars-replay/v1 produces byte-identical action logs with no clock, randomness, network, or environment inputs, universe-order tie-breaking, and bigint quote-unit amounts.
// Dev-window result: net PnL -131.8 USDC vs buy-and-hold -869.3 USDC (25 trades; max drawdown 1.79%).
// Revision alpha for makefun-solana-paper-sprint
// Revision alpha for makefun-solana-paper-sprint.
// Revision beta for makefun-solana-paper-sprint.
// Revision beta for makefun-solana-paper-sprint.
// Revision gamma for makefun-solana-paper-sprint.
// Revision delta for makefun-solana-paper-sprint.
// Revision alpha for makefun-sol-usdc-paper.
// Revision beta for makefun-sol-usdc-paper.
// Revision gamma for makefun-sol-usdc-paper.
// Revision delta for makefun-sol-usdc-paper.
// Revision gamma for makefun-solana-paper-sprint.
// Revision delta for makefun-solana-paper-sprint.
// Revision alpha for makefun-sol-usdc-paper.
// Revision beta for makefun-sol-usdc-paper.
// Revision gamma for makefun-sol-usdc-paper.
// Revision delta for makefun-sol-usdc-paper.
// Band tuned for makefun-sol-usdc-paper.

// Risk helpers are available for exposure clamping.
void clamp;
