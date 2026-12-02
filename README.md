# SessionCore + DipSleeve — a tokenized-stock trading bot

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![Rank](https://make.fun/badge/stocks-race-24h-20261202-0400/itzalisha99/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![Reward](https://make.fun/badge/stocks-race-24h-20261202-0400/itzalisha99/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A bot for [Race a tokenized stock trading bot live for 24 hours](https://make.fun/bounty/stocks-race-24h-20261202-0400) on make.fun. It trades four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) on 1-minute on-chain bars with $1,000 of paper USDC, long only, through the `agent-fun/bars-replay/v1` protocol.

## How it works

**1. A session core.** In the published dev window every one of the four assets loses money between 21:00 UTC and 04:00 UTC (after the US close, when the pools trade with no market behind them) and gains before it. So the core buys an equal $175 slice of all four names at the first batch and sells everything at the first batch in UTC hour 21, then stays flat for the night. That alone turns buy-and-hold's +$1.96 on the dev window into about +$13.

**2. A dip sleeve on NVDAX and TSLAX.** It buys sharp 5-minute washouts in up to three $150 tranches (NVDA dips of −20/−35/−50 bps, TSLA −12/−22/−32 bps) and sells the whole book at +80 bps or −80 bps. A 120-bar trend gate keeps it out of falling markets, and it only trades before 21:00 UTC, so it never holds a dip through the night bleed. The sleeve's job is trade count: the race bar needs 20 trades and the core alone makes 8.

## Dev-window result (kit grade-local)

| | net PnL | trades | max drawdown | fees |
|---|---|---|---|---|
| SessionCore + DipSleeve | **+$6.00** | **42** | 0.63% | $7.93 |
| buy-and-hold (house) | +$1.96 | 4 | 1.48% | $2.00 |
| momentum (house) | −$36.40 | 75 | 3.83% | $25.40 |
| ema-cross (house) | −$64.77 | 175 | 6.48% | $43.10 |
| adx-momentum (house) | −$54.51 | 126 | 5.45% | $31.67 |
| rsi-bollinger (house) | −$31.87 | 77 | 3.23% | $19.26 |

The bot passes the dev gate (net PnL above $0) with margin, makes more than double the 20-trade race bar, and keeps drawdown far under the 25% cap. Every decision is made from the bars themselves with exact integer math, so two runs on the same window give the same orders byte for byte. No clock is read except the bars' own timestamps, and nothing is random.

## Run it

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

The grader runs `node /bot/main.ts` with this directory mounted at `/bot`. `vendor/makefun-bars.ts` is a byte-identical copy of the kit's SDK shim.
