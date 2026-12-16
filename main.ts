// Breadth-scaled basket rotation for the solana-bars-1h replay harness.
//
// Idea, and why it differs from a plain trend/momentum bot: instead of
// picking a few names and riding them, this bot holds a tilted basket of
// the whole universe and lets two slow, separate signals decide (a) how
// much of the account is invested at all and (b) how that exposure is
// spread. Exposure follows market breadth: the median 18h return across
// the seven symbols plus how many of them are rising. In a broad advance
// exposure rises toward 96% of equity, close to buy-and-hold, so a rising
// window is not surrendered to cash drag; in a broad decline it falls
// toward 10%, so most of a falling window is simply not owned. The spread
// inside the basket tilts by 36h momentum through a soft exponential
// weighting, so relative strength is expressed without binary in/out
// decisions, and any symbol down more than 4.5% over 12h is zero-weighted
// until it stabilises.
//
// Trading is deliberately infrequent: one rebalance every 12 bars, and a
// position is only adjusted when its weight is more than 4% of equity away
// from target. That no-trade band keeps turnover, and therefore the 10 bps
// fee plus 5 bps slippage charged on every fill, small compared with the
// moves being harvested. Lookbacks expand from the available history, so
// the bot can start at traded bar 6 of a cold 72-bar window and its
// signals simply lengthen as bars arrive; warm-up bars, when a contest
// provides them, only lengthen the history.
//
// Safety rails: per-symbol target weight is capped at 23.5% (under the
// 25% harness cap), buys never exceed the cash already in hand (sell
// proceeds from the same reply do not fund buys), slippage caps refuse a
// gapped fill, a drawdown brake halves exposure past 12% and nearly
// flattens past 18% (the guardrail is 25%), and a late-window probe
// guarantees the 8-trade minimum even in a perfectly flat tape.
//
// Deterministic: no clock, no randomness, no network, no environment.
// Orders decided on a bar fill at the next bar's open, per the harness.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- strategy constants (fractions are of equity unless noted) ---
const FIRST_REBALANCE = 6; // first traded bar index that may trade
const REBALANCE_EVERY = 12; // bars between rebalances
const TILT_LOOKBACK = 36; // hours of momentum behind the basket tilt
const REGIME_LOOKBACK = 18; // hours behind the breadth/exposure signal
const TILT_TEMPERATURE = 0.05; // softness of the exponential tilt
const NO_TRADE_BAND = 0.04; // ignore weight gaps smaller than this
const MAX_TARGET_WEIGHT = 0.235; // per-symbol cap, under the 25% harness cap
const BASE_EXPOSURE = 0.47; // exposure when the median 18h return is zero
const EXPOSURE_SLOPE = 17; // exposure change per unit of median return
const MIN_EXPOSURE = 0.1;
const MAX_EXPOSURE = 0.96;
const CRASH_ZERO_WEIGHT = -0.045; // 12h return below this zeroes a symbol
const BUY_SLIPPAGE_BPS = 120;
const SELL_SLIPPAGE_BPS = 200;
const MIN_ORDER_USDC = 2; // comfortably above the 1 USDC harness minimum

const closes = new Map<string, number[]>();
let symbols: string[] = [];
let fillsSeen = 0;
let peakEquity = 0;
let nextRebalance = FIRST_REBALANCE;

function priceOf(state: BarsState, symbol: string, rawClose: bigint): number {
  const meta = state.symbols.get(symbol);
  const scale = meta === undefined ? 0 : meta.price_scale;
  return Number(rawClose) / 10 ** scale;
}

function momentum(symbol: string, lookback: number): number {
  const series = closes.get(symbol) ?? [];
  const n = Math.min(lookback, series.length - 1);
  if (n < 1) return 0;
  const past = series[series.length - 1 - n];
  const now = series[series.length - 1];
  if (past === undefined || now === undefined || past <= 0) return 0;
  return now / past - 1;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

// Target weight per symbol for this rebalance, before the no-trade band.
function targetWeights(state: BarsState): Map<string, number> {
  const regimeReturns = symbols.map((s) => momentum(s, REGIME_LOOKBACK));
  const med = median(regimeReturns);
  const breadth = regimeReturns.filter((r) => r > 0).length;
  let exposure = clamp(
    BASE_EXPOSURE + EXPOSURE_SLOPE * med + (breadth - symbols.length / 2) * 0.03,
    MIN_EXPOSURE,
    MAX_EXPOSURE,
  );
  // Drawdown brake: protect the 25% guardrail with room to spare.
  const equity = Number(state.equity) / 1e6;
  if (peakEquity > 0) {
    const drawdown = 1 - equity / peakEquity;
    if (drawdown > 0.18) exposure = Math.min(exposure, 0.05);
    else if (drawdown > 0.12) exposure *= 0.5;
  }
  const raw = new Map<string, number>();
  let total = 0;
  for (const symbol of symbols) {
    let weight = Math.exp(clamp(momentum(symbol, TILT_LOOKBACK) / TILT_TEMPERATURE, -3, 3));
    if (momentum(symbol, 12) < CRASH_ZERO_WEIGHT) weight = 0;
    raw.set(symbol, weight);
    total += weight;
  }
  const targets = new Map<string, number>();
  for (const symbol of symbols) {
    const share = total > 0 ? (raw.get(symbol) ?? 0) / total : 1 / symbols.length;
    targets.set(symbol, Math.min(MAX_TARGET_WEIGHT, exposure * share));
  }
  return targets;
}

function currentWeight(state: BarsState, symbol: string): number {
  const position = state.positions.get(symbol);
  if (position === undefined || state.equity === 0n) return 0;
  return Number(state.value(symbol, position.qty)) / Number(state.equity);
}

function rebalanceOrders(state: BarsState): OrderInput[] {
  const targets = targetWeights(state);
  const equityUsdc = Number(state.equity) / 1e6;
  const sells: OrderInput[] = [];
  const buys: { symbol: string; usdc: number }[] = [];
  for (const symbol of symbols) {
    const target = targets.get(symbol) ?? 0;
    const current = currentWeight(state, symbol);
    const gap = target - current;
    if (gap > NO_TRADE_BAND) {
      buys.push({ symbol, usdc: gap * equityUsdc });
    } else if (gap < -NO_TRADE_BAND) {
      const position = state.positions.get(symbol);
      if (position !== undefined && current > 0) {
        const fraction = Math.min(1, -gap / current);
        const qty = (position.qty * BigInt(Math.floor(fraction * 1e6))) / 1_000_000n;
        if (qty > 0n && Number(state.value(symbol, qty)) / 1e6 >= MIN_ORDER_USDC) {
          sells.push({ side: 'sell', symbol, qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
        }
      }
    }
  }
  // Buys are funded only by cash already held; scale them down together
  // if the cash on hand cannot cover the full set.
  const cashUsdc = (Number(state.cash) / 1e6) * 0.985;
  const wanted = buys.reduce((sum, b) => sum + b.usdc, 0);
  const scale = wanted > cashUsdc && wanted > 0 ? cashUsdc / wanted : 1;
  const orders: OrderInput[] = [...sells];
  for (const buy of buys) {
    let usdc = buy.usdc * scale;
    const roomUsdc = Number(state.weightRoom(buy.symbol)) / 1e6;
    usdc = Math.min(usdc, roomUsdc * 0.99);
    if (usdc < MIN_ORDER_USDC) continue;
    // A modelled pool impact above ~40 bps means the pool is too thin
    // for this size; skip rather than pay it.
    const notional = BigInt(Math.floor(usdc * 1e6));
    const impact = state.impactBps(buy.symbol, notional);
    if (impact !== null && impact > 40n) continue;
    orders.push({
      side: 'buy',
      symbol: buy.symbol,
      notional_quote_units: notional,
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
  }
  return orders;
}

// Late-window guardrail probe: if fills are somehow still short of the
// 8-trade minimum (a dead-flat tape can leave the basket untouched for
// long stretches), make one small rotation trade in the strongest name.
function probeOrder(state: BarsState, tradedBar: number): OrderInput[] {
  if (fillsSeen >= 8 || tradedBar < 52) return [];
  const ranked = [...symbols].sort(
    (a, b) => momentum(b, REGIME_LOOKBACK) - momentum(a, REGIME_LOOKBACK),
  );
  const equityUsdc = Number(state.equity) / 1e6;
  for (const symbol of ranked) {
    if (currentWeight(state, symbol) > 0.2) continue;
    const usdc = Math.min(equityUsdc * 0.03, (Number(state.cash) / 1e6) * 0.9);
    if (usdc < MIN_ORDER_USDC) break;
    return [
      {
        side: 'buy',
        symbol,
        notional_quote_units: BigInt(Math.floor(usdc * 1e6)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      },
    ];
  }
  // No cash or no room to buy: trim the weakest held name instead, so
  // the trade count still moves toward the minimum.
  for (const symbol of [...ranked].reverse()) {
    const position = state.positions.get(symbol);
    if (position === undefined) continue;
    const qty = position.qty / 4n;
    if (qty > 0n && Number(state.value(symbol, qty)) / 1e6 >= MIN_ORDER_USDC) {
      return [{ side: 'sell', symbol, qty, max_slippage_bps: SELL_SLIPPAGE_BPS }];
    }
  }
  return [];
}

await runBars({
  onHello(state: BarsState) {
    symbols = state.hello.symbols.map((s) => s.symbol);
    for (const symbol of symbols) closes.set(symbol, []);
    peakEquity = Number(state.equity) / 1e6;
  },
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') fillsSeen += 1;
    }
    for (const bar of batch.bars) {
      const series = closes.get(bar.symbol);
      if (series !== undefined) series.push(priceOf(state, bar.symbol, BigInt(bar.c)));
    }
    const equityUsdc = Number(state.equity) / 1e6;
    if (equityUsdc > peakEquity) peakEquity = equityUsdc;
    if (state.warmingUp) return [];
    const tradedBar = state.seq - state.warmupBars;
    if (tradedBar >= nextRebalance) {
      nextRebalance = tradedBar + REBALANCE_EVERY;
      const orders = rebalanceOrders(state);
      if (orders.length > 0) return orders;
    }
    return probeOrder(state, tradedBar);
  },
});
