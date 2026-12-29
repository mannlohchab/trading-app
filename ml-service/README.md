# Titan V1

Titan is a standalone market research model. It uses three LightGBM models to classify market regimes, forecast returns and evaluate long trades on one spot pair. Each prediction uses the last 200 closed hourly candles. The CLI runs offline and returns JSON.

## Run the BTC/USDT example

From this directory, use Python 3.12 and uv. The fetch step downloads 33 monthly Binance spot archives for April 2023 through December 2025, verifies each SHA-256 checksum and converts timestamps to milliseconds. Run it once per checkout. [Binance archive format](https://github.com/binance/binance-public-data)

```sh
uv sync --locked --python 3.12
uv run --locked python fetch_btc.py
uv run --locked python -m trading_ml train --candles data/BTCUSDT-1h.csv --symbol BTCUSDT --out artifacts/btc-1h
uv run --locked python -m trading_ml predict --candles data/BTCUSDT-1h.csv --symbol BTCUSDT --model artifacts/btc-1h
uv run --locked python -m unittest discover -s tests
```

Training requires a new output directory. Each run contains `models.json` with native LightGBM model strings and `report.json` with the data fingerprint, settings, time boundaries, validation and holdout scores. Both datasets and trained artifacts stay local.

For historical replay, add `--as-of-ms 1751328000000` to the prediction command to score the close at July 1, 2025 00:00 UTC. The default cutoff is the current time. Check `decision_ms` for the actual close boundary of the last available bar. Predictions must come after the saved model's final training outcome.

## Bring your own candles

Use a CSV header of `time,open,high,low,close,volume` or equivalent NDJSON objects. The reader accepts `openTime` in place of `time`. Use seconds, milliseconds or ISO-8601 timestamps for the hour's start. Timestamps without offsets are UTC. If included, `closeTime` must be the final millisecond of the hour. Explicitly open candles are excluded.

Provide one continuous UTC hourly series with at least 2,000 closed candles for training or 200 for inference. Use the same symbol throughout. When training data includes `exchange` or `instrumentId`, supply matching fields at inference. The downloaded example uses `exchange=BINANCE`. Missing bars, duplicates, mixed markets and invalid price ranges raise errors.

## Read the predictions

All returns are decimal fractions. A return of `0.01` means 1%.

| Output | Meaning |
| --- | --- |
| `observed_regime_24h` | Rule-based description of the last 24 hours. |
| `next_24h_regime_probabilities` | Model probabilities of range, uptrend, downtrend and high volatility over the next day. |
| `return_quantiles` | Estimated 10th, 50th and 90th percentiles of gross close-to-close returns over 1, 4 and 24 hours. |
| `long_opportunity` | Probability that the target fills first within 24 hours and estimated net return of the entire setup including stops and timeouts. |

The regime definition uses the square root of the sum of squared hourly log returns over 24 hours. Volatility above the training period's 80th percentile takes precedence. Otherwise a cumulative log return above one realized volatility unit marks an uptrend, below minus one marks a downtrend, and the rest are ranges.

The long setup enters at the next open and sets a 2% take-profit limit and 1% stop from the entry fill. A gap through the stop exits at the open with adverse slippage. If both levels trade inside a bar and the open resolves neither, the stop takes precedence. Remaining positions exit at the 24th close. Fees are 10 basis points per fill. Market orders incur 5 basis points of adverse slippage. Resting limits fill at the target. This candle simulation omits spread, tick rounding, queue depth and latency.

## Evaluation

After warm-up, the first 60% of observations train a validation model and the next 20% evaluate it. Training then expands to 80% and the final 20% evaluate the saved model. Each segment drops its last 24 decisions so every outcome stays within its segment. The volatility cutoff and baseline estimates use only the corresponding training window.

Lower log loss, quantile (pinball) loss, Brier score and root mean squared error are better. The reference models use historical class frequencies, return quantiles, target frequency and mean trade return. The nominal 10th–90th percentile interval should cover about 80% of returns. Opportunity metrics score each candidate independently. Candidates can overlap, so their average return measures selection quality and cannot be compounded into portfolio performance.

## Audit the frozen checkpoint

Use the original data and model directory from the example above. Run the extension step once to download January through November 2026 to a separate CSV. The audit verifies the original history against the saved fingerprint. It scores the saved checkpoint without fitting any models.

```sh
uv run --locked python fetch_btc.py --extend
uv run --locked python -m trading_ml audit --candles data/BTCUSDT-1h-through-2026-11.csv --symbol BTCUSDT --model artifacts/btc-1h
```

The audit reports per-class recall, Spearman rank correlation of the median forecasts, target-hit AUC and observed hit rates. The one-hour cost check assumes the next open equals the decision close and both fills are market orders. It compares the forecast median with the break-even price move. Mean profit also depends on the tails of the return distribution.

The entry benchmark accepts the first eligible signal and reserves the full 24-hour label window even after an early exit. It reports summed returns at fixed notional and compounded returns with full reinvestment. The main rule requires positive expected net return. The second rule uses the 90th percentile of target-hit scores from the original holdout. Its original result is exploratory because that period informed the rule. The forward test freezes the numerical threshold and includes only decisions whose full outcome falls in the extension.

Each rule is compared with 5,000 uniformly sampled schedules with the same trade count and minimum spacing. The reported fraction measures how often random schedules on this price path matched or exceeded the rule's mean return. It does not adjust for trying multiple rules or matching time in market.
