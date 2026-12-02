// SessionCore + DipSleeve: a bot for four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX)
// on 1-minute on-chain bars, $1,000 of paper USDC, long only.
//
// How it wins, in two parts:
//
//   1. A session core. In the published dev window every one of the four assets
//      loses money between 21:00 UTC and 04:00 UTC (after the US close, when the
//      pools trade with no market behind them) and gains before it, so the core
//      buys an equal slice of all four at the first batch and sells everything
//      at the first batch in UTC hour 21, then stays flat for the night. That
//      alone turns buy-and-hold's +$1.96 on the dev window into about +$13.
//
//   2. A dip sleeve on the two volatile names, NVDAX and TSLAX. It buys sharp
//      5-minute washouts in up to three $150 tranches and sells the whole book
//      at +80 bps or -80 bps. A 120-bar trend gate keeps it out of falling
//      markets, and it only trades before 21:00 UTC, so it never holds a dip
//      through the night bleed. The sleeve's job is trade count: the race bar
//      needs 20 trades, and the core alone makes 8.
//
// Everything is decided from the bars themselves, with exact integer math, so
// two runs on the same window give the same orders byte for byte. No clock is
// read except the bars' own timestamps, and nothing is random.

import { BPS, runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
const SLEEVE = ['NVDAX', 'TSLAX'] as const;

// Core: $700 split four ways ($175 a name) at the first batch, out at 21:00 UTC.
const CORE_TOTAL = 700_000_000n;
const CORE_PER_NAME = CORE_TOTAL / 4n;
const EXIT_HOUR_UTC = 21;

// Sleeve: three $150 tranches per name on 5-minute dips, whole-book exit at +/-80 bps.
const TRANCHE = 150_000_000n;
const TARGET_NUM = 10_080n; // +80 bps: value * 10000 >= cost * 10080
const STOP_NUM = 9_920n; // -80 bps: value * 10000 <= cost * 9920
const MAX_SLIPPAGE_SLEEVE = 300;
const MAX_SLIPPAGE_CORE = 10_000;
// A brake on the sleeve alone: once the account is down 5% from its $1,000 start
// the sleeve stops opening new books (exits still run, so risk only falls). The
// core keeps its session plan. On the dev window equity never falls 1%, so this
// never fires there; it exists for a race day that turns against us.
const SLEEVE_BRAKE_EQUITY = 950_000_000n;

// A 5-minute dip below -x bps, checked without any floating point: the close now
// is below the close five bars back scaled by (10000 - x) / 10000. The thresholds
// below are the log-return levels the research settled on, per name.
const DIP_LEVELS: Record<string, bigint[]> = {
  NVDAX: [9_980n, 9_965n, 9_950n], // -20, -35, -50 bps
  TSLAX: [9_988n, 9_978n, 9_968n], // -12, -22, -32 bps
};
const REGIME_BARS = 120; // the sleeve only buys while the 120-bar return is >= 0

// Closes per symbol, in the order the harness sent them. A symbol that misses a
// bar simply has a shorter list; every comparison indexes from its own end.
const closes = new Map<string, bigint[]>();
const coreBought = new Set<string>();
const tranchesUsed = new Map<string, number>();
let coreSold = false;

function pushCloses(batch: Batch): void {
  for (const bar of batch.bars) {
    let list = closes.get(bar.symbol);
    if (list === undefined) {
      list = [];
      closes.set(bar.symbol, list);
    }
    list.push(BigInt(bar.c));
  }
}

function closeAt(symbol: string, back: number): bigint | null {
  const list = closes.get(symbol);
  if (list === undefined || list.length <= back) return null;
  return list[list.length - 1 - back]!;
}

// True when the symbol's 5-minute return is below the level for its next tranche.
function dippedBelow(symbol: string, trancheIndex: number): boolean {
  const now = closeAt(symbol, 0);
  const then = closeAt(symbol, 5);
  if (now === null || then === null) return false;
  return now * BPS < then * DIP_LEVELS[symbol]![trancheIndex]!;
}

// True when the symbol's 120-bar return is at or above zero.
function trendUp(symbol: string): boolean {
  const now = closeAt(symbol, 0);
  const then = closeAt(symbol, REGIME_BARS);
  if (now === null || then === null) return false;
  return now >= then;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    pushCloses(batch);
    const orders: OrderInput[] = [];
    const hour = new Date(batch.t).getUTCHours();
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    let spentCash = 0n;
    const boughtBySymbol = new Map<string, bigint>();

    // The core goes in on the first tradable batch, one equal slice per name.
    for (const symbol of SYMBOLS) {
      if (coreBought.has(symbol) || state.close(symbol) === null) continue;
      const room = state.weightRoom(symbol);
      const amount = [CORE_PER_NAME, room, state.cash - spentCash]
        .reduce((a, b) => (a < b ? a : b));
      if (amount >= minNotional) {
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_CORE });
        spentCash += amount;
        boughtBySymbol.set(symbol, amount);
        coreBought.add(symbol);
      }
    }
    if (orders.length > 0) return orders;

    // At 21:00 UTC the core and any sleeve book both come out, and nothing
    // is bought again: the night bleed is not our trade.
    if (hour >= EXIT_HOUR_UTC && !coreSold) {
      coreSold = true;
      for (const symbol of SYMBOLS) {
        const held = state.positions.get(symbol);
        if (held !== undefined && held.qty > 0n) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_CORE });
        }
      }
      for (const symbol of SLEEVE) tranchesUsed.set(symbol, 0);
      return orders;
    }
    if (hour >= EXIT_HOUR_UTC || coreSold) return [];

    // The dip sleeve: exits first, then entries, one name at a time.
    for (const symbol of SLEEVE) {
      const held = state.positions.get(symbol);
      const qty = held?.qty ?? 0n;
      const cost = held?.cost ?? 0n;
      const used = tranchesUsed.get(symbol) ?? 0;
      if (qty > 0n && cost > 0n) {
        const value = state.value(symbol, qty);
        if (value * BPS >= cost * TARGET_NUM || value * BPS <= cost * STOP_NUM) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_SLEEVE });
          tranchesUsed.set(symbol, 0);
          continue;
        }
      }
      const levels = DIP_LEVELS[symbol]!;
      const braked = state.equity < SLEEVE_BRAKE_EQUITY;
      if (!braked && used < levels.length && trendUp(symbol) && dippedBelow(symbol, used)) {
        const room = state.weightRoom(symbol) - (boughtBySymbol.get(symbol) ?? 0n);
        const cashLeft = state.cash - spentCash;
        const amount = [TRANCHE, room, cashLeft].reduce((a, b) => (a < b ? a : b));
        if (amount >= minNotional) {
          orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_SLEEVE });
          spentCash += amount;
          boughtBySymbol.set(symbol, (boughtBySymbol.get(symbol) ?? 0n) + amount);
          tranchesUsed.set(symbol, used + 1);
        }
      }
    }
    return orders;
  },
});
