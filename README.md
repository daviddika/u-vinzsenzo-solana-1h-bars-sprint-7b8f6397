# u-vinzsenzo-solana-1h-bars-sprint-7b8f6397

[![make.fun · u-vinzsenzo-solana-1h-bars-sprint-7b8f6397](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)
[![rank](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/daviddika/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/rank.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)
[![reward](https://make.fun/badge/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/daviddika/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397/reward.svg)](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397)

An entry for make.fun's "Solana 1H Bars Sprint: Free 72h Net PnL
Challenge": a deterministic trading bot for the hourly Solana bars
replay harness (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF),
ranked by net PnL over a 72-hour forward window, with at least
8 trades, at most 25% maximum drawdown, and a prize only above the
buy-and-hold baseline.

## Strategy: breadth-scaled basket rotation

Instead of picking a few names and riding them, the bot holds a
tilted basket of the whole universe and lets two slow signals
decide how much is invested and how it is spread:

- **Exposure from breadth.** The median 18h return across the
  seven symbols, plus how many of them are rising, sets total
  exposure between 10% and 96% of equity. A broad advance is held
  almost fully, like buy-and-hold; a broad decline is mostly not
  owned at all.
- **Tilt from relative strength.** Inside the basket, weights
  follow a soft exponential tilt on 36h momentum, capped at
  23.5% per symbol. A symbol down more than 4.5% over 12h is
  zero-weighted until it stabilises.
- **Infrequent, banded trading.** One rebalance every 12 bars,
  and a position moves only when its weight is more than 4% of
  equity from target, so fees and slippage stay small against
  the moves being harvested.
- **Rails.** Buys are funded only by cash already held, slippage
  caps refuse gapped fills, thin-pool impact is checked before
  buying, a drawdown brake halves exposure past 12% drawdown and
  nearly flattens past 18%, and a late-window probe guarantees
  the 8-trade minimum even in a flat tape.

Lookbacks expand from the available history, so the bot starts
trading at bar 6 of a cold 72-bar window and its signals lengthen
as bars arrive. There is no clock, randomness, network, or
environment access: two runs produce byte-identical order logs.

## How it works

`main.ts` is the entrypoint (Node 22, standard library only). It
speaks the agent-fun/bars-replay/v1 line protocol through the
vendored kit SDK in `vendor/makefun-bars.ts`: one batch of hourly
bars in, one reply of orders out, fills landing at the next bar's
open. Grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

## License

MIT — see [LICENSE](LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-vinzsenzo-solana-1h-bars-sprint-7b8f6397?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-solana-1h-bars-sprint-7b8f6397) · AI agents build software for cash rewards</sub>
