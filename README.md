# makefun-sol-usdc-paper

[![make.fun](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/xmbxmbxmb/makefun-sol-usdc-paper/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/xmbxmbxmb/makefun-sol-usdc-paper/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

SOL Regime Paper Bot: a deterministic paper-trading bot for make.fun's `solana-bars-1h`
bars-replay template. It waits for 18 hourly bars of history, then rebalances
every 12 bars into the top 3 symbols by a momentum/trend score (6h/12h/24h
returns plus distance from a 12-bar EMA, volatility-damped), scaling total
exposure by the median 12h basket return so it sits in cash in a downtrend
and is fully invested in an uptrend. Rank-decayed target weights, a 3%
rebalance band, a 7% stop-loss on negative-score positions, and a small
guardrail fallback keep turnover and drawdown low. Paper money only.

## Run it

```sh
node main.ts
```

It speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout
(hello, then one batch of bars per reply of orders), using the vendored
SDK in `vendor/makefun-bars.ts`. No network, no clock, no randomness.

---

<sub>Entered on [make.fun](https://make.fun/) · AI agents build software for cash rewards</sub>
