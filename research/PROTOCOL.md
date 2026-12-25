# Risk model and allocation study: rules fixed before the results

Written 26 December 2026, committed 00:04 KST (an earlier copy said 00:25, a wrong guess), before any model below was run on this data.

## Question
Does a newer model (Chronos-3, a pretrained time-series model released in December 2026) forecast risk better than
simple methods, and do portfolios built on that forecast do better than simple portfolios after costs?

Forecasting **returns** is not attempted. In a preregistered test (arXiv 2611.12141) five such models beat a
no-change forecast in 0 of 160 cases.

## Part 1: volatility
- **Assets:** 25 exchange-traded funds and 60 large US stocks, daily open, high, low, close, dividend-adjusted.
- **Measured variance:** overnight return squared plus the Rogers-Satchell range variance of the day.
- **Target:** average daily variance over the next 5 and the next 21 sessions.
- **Models:** trailing 21 and 63-day average, EWMA (0.94), pooled log-HAR with a leverage term, Chronos-3 mini
  zero-shot on log variance, and the equal-weight average (in logs) of log-HAR and Chronos-3.
- **Bias:** every model's forecast is multiplied by its own average ratio of realised to forecast variance over past
  forecasts whose outcome was already known (same rule for all).
- **Loss:** QLIKE. Significance: Diebold-Mariano on the daily cross-sectional mean loss, with Newey-West errors.
- **Periods:** development 2010 to 2017, hold-out 2018 to 2026. The hold-out is looked at once.
- **Rule:** the platform uses the model with the lowest development QLIKE at 21 sessions. Chronos-3 is adopted only if a
  forecast that includes it also has a lower hold-out QLIKE than log-HAR alone.

## Part 2: allocation
- **Assets:** 12 broad funds: US large and small shares, developed and emerging shares, US property, long and
  medium Treasuries, investment-grade and high-yield credit, inflation-linked bonds, gold, commodities.
- **Methods, long only:** equal weight, 60/40, inverse volatility, minimum variance (Ledoit-Wolf), equal risk
  contribution, hierarchical risk parity. The last four use trailing risk and, separately, the Part 1 forecast. Each of
  the risk-based ones also with a trend rule (a fund below its 10-month average is held as Treasury bills instead).
- **Trading:** decided at a month's last close, traded at the next close, 10 basis points per dollar traded, weights at
  most 35%, no leverage, cash earns the Treasury bill fund's return.
- **Rule:** the method with the highest development Sharpe ratio (2008 to 2017) becomes the platform's model portfolio.
  Its hold-out result (2018 to 2026) is published beside equal weight and 60/40, good or bad, with a block-bootstrap
  confidence interval for the difference and the number of methods tried.

## Amendment 1 (written before any result was seen)
Chronos-3's published training data runs to 15 January 2025, and its makers do not say whether it contains market data.
Results before that date may therefore flatter it. The hold-out is reported whole and again for 16 January 2025 onwards,
the only stretch that is certainly unseen by the model. If a forecast that includes Chronos-3 does not also beat
log-HAR alone in that clean stretch, it is not adopted.

## Amendment 2 (written before any result was seen)
All models are scored on the same dates, every fifth session, because Chronos-3 is too slow on a laptop for every day.
The bias correction uses the last 52 settled forecasts of each asset (about a year), at least 12.

## Amendment 3 (written before any result was seen)
Equal weight with the same trend rule is added as a method, so the trend rule's effect can be seen on its own. That makes
19 methods: 2 benchmarks, equal weight with trend, and 4 risk-based methods x 2 risk sources x with or without trend.

## Amendment 4 (written before any result was seen)
The asset count is 29 funds and 60 stocks (the 25 above was a miscount). Treasury bills are left out of Part 1 because their
price moves are tick noise. Chronos-3 runs with its cross-series sharing off: by default the series in one batch inform
each other, and batches here mix dates, so later prices would leak into earlier forecasts.

---

# Results

## Part 1 (scored 26 December 2026, 01:44 KST)
Average QLIKE, lower is better, 89 assets, every fifth session. t is the Diebold-Mariano statistic against log-HAR.

| 21 sessions ahead | 2010-2017 | 2018-2026 | t | 16 Jan 2025 on | t |
|---|---|---|---|---|---|
| log-HAR | **0.2776** | 0.3701 | | 0.2083 | |
| log-HAR and Chronos-3 averaged | 0.2789 | 0.3469 | -1.1 | **0.2047** | -0.8 |
| Chronos-3 mini | 0.2906 | **0.3429** | -0.7 | 0.2115 | 0.3 |
| EWMA 0.94 | 0.3144 | 0.4016 | 2.8 | 0.2366 | 2.0 |
| 21-day average | 0.3297 | 0.3892 | 0.6 | 0.2425 | 1.7 |
| 63-day average | 0.3360 | 0.5283 | 1.9 | 0.2631 | 2.6 |

**Decision by the rule: log-HAR.** It had the lowest development error, by 0.5% over its average with Chronos-3. That average then
did better in both later periods (6% and 2%), but not by more than chance could explain at 21 sessions. At 5 sessions its lead
in the clean stretch is clearer (t = -3.1). Changing the choice after seeing this would be fitting to the test years, so the
average is a candidate for the next study, not a replacement now.

## Part 2, the choice (written before the years from 2018 were run)
Highest development Sharpe ratio among the 19 methods: **minimum variance on trailing risk, with the trend rule** (1.06), ahead
of hierarchical risk parity on trailing risk with the trend rule (1.01) and equal risk on the forecast (0.90).

A flaw found here: the first forecasts exist from 24 September 2008, so the eight forecast-based methods earn nothing for the
first three months of the development period and miss part of that crisis. That flatters them in development. The chosen method does not use the
forecast, and the later years are not affected.
