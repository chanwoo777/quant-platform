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

## Part 2, the hold-out (run once, 26 December 2026)
Test years: 2018-01-01 to 2026-12-24. The chosen rule came **19 of 19**.

| Place | Method | Sharpe 2008-2017 | Sharpe 2018-2026 | Return a year | Swing | Deepest fall |
|---|---|---|---|---|---|---|
| 1 | 60/40 | 0.78 | 0.58 | 8.8% | 11.3% | -21% |
| 2 | Equal weight | 0.50 | 0.39 | 6.1% | 10.0% | -21% |
| 3 | Equal weight + trend | 0.56 | 0.34 | 4.5% | 6.0% | -10% |
| 4 | Inverse volatility (trailing) | 0.74 | 0.24 | 4.1% | 7.6% | -20% |
| 5 | Inverse volatility (forecast) | 0.84 | 0.22 | 4.0% | 7.5% | -20% |
| 6 | Equal risk (trailing) | 0.80 | 0.18 | 3.6% | 7.3% | -20% |
| 7 | Equal risk (forecast) | 0.90 | 0.17 | 3.6% | 7.2% | -20% |
| 8 | Inverse volatility (forecast) + trend | 0.85 | 0.16 | 3.3% | 4.7% | -9% |
| 9 | Inverse volatility (trailing) + trend | 0.86 | 0.16 | 3.3% | 4.8% | -10% |
| 10 | Equal risk (forecast) + trend | 0.82 | 0.15 | 3.2% | 4.6% | -8% |
| 11 | Equal risk (trailing) + trend | 0.84 | 0.15 | 3.2% | 4.7% | -8% |
| 12 | HRP (trailing) | 0.76 | 0.05 | 2.7% | 6.2% | -19% |
| 13 | HRP (forecast) | 0.85 | 0.04 | 2.6% | 6.2% | -19% |
| 14 | HRP (forecast) + trend | 0.86 | 0.02 | 2.6% | 4.2% | -11% |
| 15 | HRP (trailing) + trend | 1.01 | -0.01 | 2.5% | 4.2% | -11% |
| 16 | Minimum variance (forecast) | 0.83 | -0.08 | 2.0% | 5.3% | -18% |
| 17 | Minimum variance (trailing) | 0.72 | -0.11 | 1.9% | 5.3% | -18% |
| 18 | Minimum variance (forecast) + trend | 0.90 | -0.11 | 2.1% | 3.6% | -10% |
| 19 | Minimum variance (trailing) + trend | 1.06 | -0.15 | 2.0% | 3.6% | -10% |

- Sharpe of the chosen rule minus equal weight: -0.53 (95% range -1.03 to -0.01); minus 60/40: -0.72 (95% range -1.26 to -0.16).
- Treasury bills returned 2.6% a year over the same dates, more than the rule.
- **Why:** on average it held 63% bonds, 32% Treasury bills and 2% shares. Falling rates made that a good place to be before 2018;
  rising rates made it a poor one after. In 2022 it did lose less: -1.7% against -16.6% for 60/40.
- The volatility forecast hardly changed the portfolios: pairs of rules that differ only in the risk source did about the same.
- 60/40 coming first is a result seen afterwards, not a finding: the period was unusually good for US shares.

## Amendment 5 (written after the results were seen)
- The protocol said the winning rule becomes the platform's model portfolio. It failed, so the site does not present it as one.
  The page is a "Portfolio lab" that shows the rule, equal weight and 60/40 side by side, with the failure stated first, and
  records all three forward from here. 60/40 is listed first because nothing tested beat it, which is hindsight.
- Disclosure: `short_history.py`, which checks the one-year version of log-HAR used on stock pages, had already been run on 60
  stocks after 2018 before Part 1 was scored. It compared log-HAR with simple averages only, never with Chronos-3, and the
  choice in Part 1 was made from development years alone by the written rule, so it did not change the decision.

---

# Part 3: does the risk dial do what it says? (written 26 December 2026, 01:58 KST, before it was run)
The Portfolio lab lets a visitor hold a portfolio's forecast swing to a limit by moving money to Treasury bills. This checks that tool.
The years are not unseen any more, so this is a check of a mechanism, not a search for a better portfolio, and nothing is chosen from it.

- **What runs:** 60/40 and equal weight; limits of 6%, 8% and 10% a year; all six are reported. At each month's last close the
  share in the portfolio is the limit divided by its forecast swing, at most 1; the rest is Treasury bills. Traded at the next close, 0.1%.
- **Forecast:** the stock-page model (one-year log-HAR), its coefficients refitted every 63 sessions on earlier years only, with two-year shrunk
  correlations, as on the page. The same dial driven by the plain average of the last 21 days runs beside it.
- **Compared with:** no limit, and a fixed share in Treasury bills equal to the dial's own average. The fixed share is the fair
  comparison: it takes the same average risk without any forecast.
- **Question 1, does it hold?** Real swing over the whole period and by calendar quarter, against the limit.
- **Question 2, does timing help?** Sharpe ratio and deepest fall against the fixed share, with the block-bootstrap range.
- **Reported for** July 2008 to 2017 and 2018 to 2026 separately. The page will say what is found, including if a fixed share does as well.

## Part 3, the results (26 December 2026)
Test years 2018 to 2026; the fixed share is the dial's own average share. Gap: Sharpe of the dial minus the fixed share, 95% range.

| Portfolio | Limit | Real swing, dial | Swing, fixed share | Quarters over 1.25x the limit (dial / none, of 36) | Return: dial / fixed | Deepest fall: dial / fixed | Gap |
|---|---|---|---|---|---|---|---|
| 60/40 | 6% | 6.2% | 7.0% | 6 / 27 | 4.9% / 6.6% | -12% / -13% | -0.19 (-0.42 to 0.03) |
| 60/40 | 8% | 7.9% | 8.8% | 6 / 12 | 5.9% / 7.6% | -15% / -17% | -0.13 (-0.33 to 0.05) |
| 60/40 | 10% | 9.1% | 10.0% | 4 / 9 | 6.7% / 8.2% | -18% / -19% | -0.10 (-0.25 to 0.04) |
| Equal weight | 6% | 6.0% | 6.7% | 4 / 21 | 3.7% / 5.1% | -13% / -14% | -0.18 (-0.36 to -0.01) |
| Equal weight | 8% | 7.7% | 8.3% | 2 / 8 | 4.1% / 5.6% | -16% / -17% | -0.16 (-0.31 to -0.03) |
| Equal weight | 10% | 9.0% | 9.3% | 2 / 6 | 4.6% / 5.9% | -19% / -19% | -0.13 (-0.25 to -0.03) |

- **It holds:** real swings landed between 1 point under and 0.2 points over the limit. The one-month average, used instead of the
  model, ran 0.4 to 0.7 points higher at the 6% and 8% limits.
- **Timing did not pay in these years:** the fixed share had the better Sharpe ratio every time, clearly so for equal weight. In 2008
  to 2017 the order was the other way round, by amounts that could be luck.
- **What the page says:** the dial controls risk, and is not a way to earn more.

---

# Part 4: the newer model on trial, live (written 26 December 2026, 02:19 KST, before the first forecast)
Averaging Chronos-3 with the formula did better after the choice was made, too late to use fairly. So both now run every night and
are scored on days that had not happened yet.

- **Contenders:** the site's formula (one-year log-HAR, `quant/universe/risk.py`), Chronos-3 mini at one fixed version, and their
  geometric average. The model is run as in Part 1: 512 days of log variance, one series at a time.
- **Assets and horizons:** the same 29 funds and 60 stocks; 5 and 21 sessions ahead.
- **Same bias correction for all:** each forecast is multiplied by the average of actual over forecast in that asset's settled forecasts of
  the last 300 sessions (each ratio capped at 20). Forecasts made in the study fill that window at the start; they are never scored.
- **Recording:** one forecast a night, dated by the last finished US session, stored when it is made. A missed night is left out,
  never filled in later.
- **Score:** QLIKE against the variance that followed, averaged over assets, then nights; Diebold-Mariano t with the horizon as lags.
- **Decision, once:** when 250 nights of 5-session forecasts have settled (early 2028 if none is missed). The average replaces the
  formula on the site if its loss is lower at both horizons and t at 5 sessions is below -2. If not, the formula stays. The running
  score is public from the first settled night, and nothing is decided early.

---

# Part 5: how much do your holdings move together? (written 26 December 2026, before running it)
The Portfolio tracker shows the highest risk possible, as if every holding moved together. Risk systems at large investors use a
factor model instead. This tests whether a small one is right often enough to replace that ceiling.

- **Data:** two years of daily closes for the site's 11,154 stocks, funds and coins, each in its own currency. Exchange rates are left out.
- **What is on trial:** only the correlations. Every method is given the volatility each holding really had in the test window, so a
  better or worse volatility forecast can't decide it.
- **Methods:** all move together (today's ceiling); one average correlation for every pair; and factor models with 1, 3, 5 or 10
  factors from 2-day or 5-day returns, fitted on the 250 sessions before each date. Eight factor versions, so ten methods in all.
- **Portfolios:** at each date 500 random ones of each kind, 4 to 12 holdings, random weights: large US stocks, Korean stocks, one US
  sector, and a mix of US and Korean stocks, funds and coins.
- **Truth:** the portfolio's real swing over the next 63 sessions, from overlapping 5-day returns.
- **Score:** QLIKE on the variance, averaged over the four kinds equally.
- **Choosing:** five dates; the factor version with the lowest score is picked. **Judging:** six later dates whose test windows start after
  every choosing window has ended; the pick is run once beside the two simple methods.
- **Use it if:** in the judging dates its score beats both simple methods, and in each of the four kinds the middle ratio of its
  estimate to the real swing is between 0.85 and 1.15. Otherwise the ceiling stays. The ceiling stays on the page either way.
- **Known limits:** two years holds few crashes, and in a crash holdings move together more than any average says. Today's list of
  companies leaves out those that were delisted.

## Part 5, the results (26 December 2026)
Lower is better. The ratio is the method's estimate over the real swing, the middle one of 500 portfolios at each date.

| Method | Choosing score | Judging score | US stocks | Korean stocks | One US sector | Mixed |
|---|---|---|---|---|---|---|
| 10 factors, 5-day returns (picked) | 0.0640 | **0.0668** | 0.97 | 0.90 | 0.86 | 1.00 |
| One average correlation | 0.0634 | 0.1194 | 1.04 | 0.79 | 0.81 | 0.99 |
| All move together (the ceiling) | 0.4528 | 0.4025 | 1.89 | 1.44 | 1.48 | 1.73 |

- **Passed:** the lowest score overall and on each of the six judging dates, and every ratio inside 0.85 to 1.15. The tracker now uses it.
- **Worth knowing:** on the choosing dates one average correlation did as well. The factors won later, mostly on Korean and one-sector portfolios.
- **It leans low where holdings are alike:** 14% under for one US sector, 10% under for Korean stocks. The page says so and keeps the ceiling.
- **The old ceiling was 44% to 89% too high** for ordinary portfolios of 4 to 12 holdings.

---

# Part 6: does the risk formula work for coins? (written 26 December 2026, before running it)
Coins have no risk forecast on the site, so the tracker leaves them out. The formula was fitted on funds and stocks only.

- **On trial:** the site's formula exactly as it is (`quant/universe/risk_har.json`, nothing refitted), with a year of 365 days.
- **Coins:** the 40 largest in the site's list today with at least three years of Yahoo candles, leaving out any whose price moved
  less than 1% a day on average (coins tied to the dollar or to gold).
- **Truth and grid:** realised daily variance of the next 21 days, from every fifth day of 2019 to 2026.
- **Compared with:** the plain averages of the last 21 and 63 days.
- **Use it if all hold:** lower QLIKE than both averages; Diebold-Mariano t against the 21-day average below -2; total actual variance over
  total forecast variance between 0.8 and 1.25 for the middle coin; and its 90% ranges hold between 85% and 95% of the outcomes 21 days later.
- One run, nothing to choose. If it fails, coins stay without a forecast. Today's largest coins are survivors, which flatters returns
  more than it flatters risk, but it is still a bias.

## Results, part 6 (26 December 2026): failed, so coins stay without a forecast
40 coins, 18,056 forecasts, 2019 to November 2026.

| Rule | Result | Met? |
|---|---|---|
| Lower QLIKE than both averages | 2.34 against 164.6 (21 days) and 33.2 (63 days) | yes |
| Diebold-Mariano t against the 21-day average below -2 | -1.87 | **no** |
| Actual over forecast variance, 0.8 to 1.25 | 0.90 | yes |
| 90% ranges hold 85% to 95% | 88.8% | yes |

The errors are huge because Yahoo rounds the prices of coins worth a fraction of a cent: SHIB, PEPE and a few others show hundreds of
days with no movement at all, and any method that averages them fails badly. Leaving those coins out now would be choosing the
sample after seeing the result, so the verdict stands. A new test on coins with whole prices would need its own rules first.

Disclosure: the first run counted missing outcomes as misses and gave 69% for the last rule. The count was corrected (this version of
pandas keeps missing cells when stacking) and the run repeated; the other three figures, and the verdict, did not change. The
same fix in `short_history.py` led to a correction: the stock pages' one-month range held 92% of outcomes, not 91%, which was the
one-week figure.

---

# Part 7: do the ranges hold for small companies? (written 26 December 2026, before running it)
Every stock page shows a 90% range for the next month, but Part 1 tested only 60 large companies and 29 funds. The nightly price store now
holds about 330 sessions of roughly 14,000 stocks, enough to check the formula once on all of them.

- **On trial:** `quant/universe/risk.py` as it is, with its own filters. Forecasts from every fifth session that has a year before it and 21 sessions after it.
- **Groups:** US large (over $10 billion), US middle ($2 to $10 billion), US small (under $2 billion), US penny (last price under $5 on the forecast date, whatever
  the size, taken out of the other groups), Korea, Japan, other markets, funds.
- **Reported for each group:** the share of prices inside the 90% range 21 sessions later, the middle stock's actual over forecast variance, and QLIKE against
  the last 21 days' average.
- **What the site then does, fixed now:** a group whose range held 85% to 95% is called tested. A group outside that gets its real figure and a warning beside
  the range on its stock pages. The formula itself is not refitted to this period.
- **Limits known before running:** one stretch of a few months, so all stocks share the same market weather; companies delisted since are missing.
- **Added before running (the screener records no size below about $1 billion):** US stocks missing from the screener form their own group, "US, size not recorded"
  (mostly small companies), and US preferred shares (tickers with `-P`) form another. Size is today's, so a stock that fell a lot counts as smaller than it was.

## Results, part 7 (26 December 2026)
14,207 listings, 114,852 forecasts made on 11 dates from 17 September to 26 November 2026 (`research/small.json`).

| Group | Listings | 90% range held | On its worst date | Actual / forecast variance | Error below the 21-day average |
|---|---|---|---|---|---|
| US large | 820 | 91.9% | 81.8% | 0.94 | 43% |
| US middle | 987 | 92.6% | 87.1% | 0.91 | 41% |
| US small | 434 | 90.0% | 79.9% | 0.96 | 69% |
| US, size not recorded | 2,107 | 88.7% | 79.4% | 1.01 | 35% |
| US penny | 2,013 | 87.3% | 77.9% | 1.13 | 43% |
| US preferred shares | 278 | 94.2% | 85.5% | 1.23 | 16% |
| Korea | 240 | **98.1%** | 95.8% | 0.86 | 60% |
| Japan | 728 | 93.9% | 85.1% | 1.02 | 60% |
| Other markets | 4,698 | 94.0% | 89.2% | 0.84 | 38% |
| Funds | 2,337 | 85.3% | 57.4% | 1.15 | 41% |

- By the rule set beforehand every group counts as tested except Korea, whose ranges are too wide. Korean stock pages say so. The formula is not refitted.
- The model had the lower error in all ten groups, for the middle forecast as well as on average.
- Funds only just passed, and on their worst date (the S&P 500 fell about 7% over the next month) only 57% stayed inside. When everything falls
  together many ranges break at once, so "9 times in 10" is a long-run average, not a promise for a bad month.
- Correction to a label: "size not recorded" is not only small companies. It also holds US listings of large foreign companies (Novartis, HSBC, Toyota), which
  the screener covers on their home markets, and closed-end funds. The site calls the group "other US listings".
- One autumn is one stretch of weather. Repeating this check each year would show whether it lasts.

# Part 8: narrower ranges for Korean stocks? (written 26 December 2026, before downloading or running anything)
Part 7 found that the 90% ranges held 98% of prices for 240 Korean stocks, over one autumn. Narrowing them to fit that autumn would be fitting to
one stretch of weather, so this part asks the question on earlier years, and does not use the autumn dates at all.

- **Data:** daily candles from Yahoo since 2010 for every Korean stock in the screener on 26 December 2026. A stock needs 300 whole sessions; days without
  trading (high equals low) in more than a tenth of the last 60 sessions rule a forecast out, as on the site.
- **Forecasts:** the last session of every month, 21 sessions ahead, so the outcomes barely overlap.
- **Years for choosing:** forecasts made 2011 to 2018. **Years for judging:** forecasts made January 2019 to July 2026, run once, after the choice is written down.
- **On trial:**
  - A, the site's formula and its 90% range (1.645 times the forecast swing).
  - B, the same forecast with the range's width set by the 90th percentile of what Korean prices did in the choosing years.
  - C, the formula refitted on Korean stocks, with the usual 1.645.
  - D, the refitted formula with the width set as in B.
- **Choice:** the lowest interval score (width plus 20 times any overshoot, on log prices; Gneiting and Raftery 2007), each choosing year scored with
  coefficients and widths fitted on the other seven.
- **Pass:** in the judging years the choice must (1) hold 87% to 93% of prices, and (2) have a lower interval score than A, with a t-statistic below -2 over the
  monthly differences. Then Korean ranges on the site use it, refitted on all years, and the warning goes.
- **If A is chosen, or the choice fails:** the ranges stay as they are. The page then shows A's figure for the judging years beside the autumn one, and
  the "Too wide" badge stays only if A held more than 95% there too.
- **Known limits:** companies that were delisted are missing, and today's screener holds the companies that grew, so past swings are of survivors.

## Part 8, the choice (written before the years from 2019 were scored)
193 stocks, 15,770 forecasts, 96 months, each year scored with the other seven years' coefficients (`research/korea.json`).
Interval score: A 0.4995, B 0.4830, C 0.4910, **D 0.4813**. A held 94.0% of prices in these years, not 98%, so the autumn overstated the problem.
D, the refitted formula with a width of 1.45, goes to the judging years.

## Part 8, the results (26 December 2026): failed, so the ranges stay as they are
Judging years, January 2019 to July 2026: 241 stocks, 19,113 forecasts, 91 months, run once.

| | 90% range held | Worst month | Middle width (log, each side) | Interval score | t against A |
|---|---|---|---|---|---|
| A, on the site | **91.8%** | 59% | 0.223 | 0.6385 | |
| B, narrower | 87.5% | 48% | 0.188 | 0.6374 | -0.33 |
| C, refitted | 90.8% | 50% | 0.213 | 0.6322 | -2.36 |
| D, refitted and narrower (chosen) | 87.4% | 43% | 0.188 | 0.6354 | -0.57 |

- D held 87.4%, inside the limit, but its score was not clearly better than A's. It fails, and by the rule nothing changes.
- A held close to 9 in 10 in every year from 2019 (89% to 94%). Autumn 2026, at 98%, was an unusually still stretch, not a fault in the formula. By the rule the
  "Too wide" badge goes, and Korean pages show both figures.
- C did pass the score test, but it was not the choice. Adopting it now would be picking the winner after the race. It can be tried on years still to come.

# Part 9: what would a past fall have done to a holding that did not exist yet? (written 26 December 2026, before downloading or running anything)
The Portfolio tracker is to show what each of the six falls of 15% or more in US shares since 2008 (the same dates as on the Portfolio lab page) would have done to the
visitor's own holdings. Where a holding was trading, its own return is used, dividends included. Many were not listed yet, so a stand-in is needed.

- **Data:** adjusted closes from Yahoo at the first and last day of each fall, for every stock, fund and coin in the screener; the last close at most seven days old. A
  return above +300% is treated as a data error and dropped.
- **Stand-ins on trial,** each estimating a holding from the others:
  - peers: the middle return in that fall of the listings from the same market and sector (for funds, the same category), at least five of them, itself left out.
  - beta: today's beta to SPY (last 250 sessions, five-day returns) times SPY's return in the fall.
  - half and half: the average of the two.
  - Baseline: SPY's own return for everything.
- **Score:** the middle absolute error over listings that did trade, averaged over stocks and funds equally, then over the falls.
- **Choose** on 2008-09, 2011 and 2018. **Judge** once on 2020, 2022 and 2025.
- **Pass:** a lower error than the baseline in the judging falls. Then the site uses it, marks every such holding as an estimate, and gives its usual error. **If it fails,**
  holdings that were not listed are left out and the page says how much of the portfolio is covered.
- **Known limit:** the listings are today's survivors, so the falls of companies that failed are missing and the figures are too kind.

# Part 10: exchange-rate risk (written 26 December 2026, before downloading or running anything)
The tracker's forecast swing is in each holding's own currency. A person who counts in won and holds US shares also carries the dollar.

- **On trial:** every currency becomes one more asset in the ten-factor model of Part 5 (it does not help define the factors), with a volatility from its own last 21, 63
  or 250 sessions (five-day returns). A portfolio counted in currency H holds each stock plus the same amount of its currency, minus one unit of H.
- **Against it:** the tracker as it is, which ignores currencies.
- **Portfolios:** 500 random ones for each date and kind: US stocks counted in won, Korean stocks counted in dollars, and a mix from every market counted in won, dollars, euros
  and yen in turn. As in Part 5 the holdings' own volatility is the test window's, so only the currency part and the links are on trial.
- **Dates:** the choosing and judging dates of Part 5. The volatility window is chosen on the first, by QLIKE averaged over the kinds; the second are run once.
- **Pass:** in the judging dates, a lower average QLIKE than ignoring currencies, and a middle ratio of forecast to actual swing between 0.85 and 1.15 for every kind. If it
  fails, the tracker shows the currency split and what a 10% move would do, without a forecast.

## Part 10, the choice (written before the judging dates were run)
A first run stopped without a score, because a filter meant for shares nobody trades had removed the yuan. Currencies are now exempt from it. On the five choosing dates
(`research/fx.json`) QLIKE was 0.0828 with 21 sessions, 0.0854 with 63, 0.0876 with 250 and 0.0999 when currencies are ignored. **21 sessions** goes to the judging dates.
Counting currencies helped mostly for Korean stocks counted in dollars; for the world mix it was slightly worse than ignoring them.

## Part 10, the results (26 December 2026): passed
Six judging dates, 24 September 2026 the last, 9,000 random portfolios, run once.

| | QLIKE | US stocks in won, forecast / actual | Korean stocks in dollars | World mix |
|---|---|---|---|---|
| Currencies counted | **0.056** | 0.95 | 0.94 | 1.00 |
| Currencies ignored | 0.098 | 0.88 | 0.86 | 0.95 |

- The error was 43% lower, and every kind is inside the 0.85 to 1.15 limit. The tracker counts currencies.
- The six dates share one half-year, and the currencies were calm by the standards of 2008. In the choosing dates the world mix came out 10% too high.

## Part 9, the choice (written before the falls of 2020, 2022 and 2025 were scored)
Middle error on the falls of 2008-09, 2011 and 2018 (`research/falls.json`): SPY's own return 10.8 points, **peers 9.1**, beta 15.4, half and half 11.1.
**Peers** goes to the judging falls. Today's beta was the worst guide of all: how a stock moves now says little about how it fell years ago.

## Part 9, the results (26 December 2026): passed
Middle error on the falls of 2020, 2022 and 2025, run once: SPY's own return 11.1 points, **peers 8.3**, beta 12.2, half and half 8.8. Peers beat the baseline in each fall,
for stocks and for funds, so the tracker uses them and marks them with ≈ (`quant/universe/past_falls.json`).

- 8.3 points is the middle error for one listing. Errors partly cancel across a portfolio, but not when many holdings are of one kind.
- After scoring, two returns were removed as data errors (Persol 2008-09 and Hongkong Land 2011: a price a hundredfold or more out on one of the two days). They were in the scores; two
  among thousands do not move a middle error.
- Yahoo has no exchange rates for the won, Hong Kong dollar, rupee, Taiwan dollar, krona and Norwegian krone in August 2008. The Federal Reserve's published rates (H.10) fill that
  gap. Where both sources exist they agree to within 1.5 points, except the Norwegian krone in March 2020 (2.8 points, on a day it moved wildly).
