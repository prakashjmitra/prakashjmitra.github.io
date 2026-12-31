---
title: "Backtesting strategy basic project"
description: "How I built a deterministic MARKET/SIGNAL/ORDER/FILL loop with next-bar execution, slippage sweeps, and automated pytest perturbation tests—and why a 20/50 MA crossover still lagged SPY."
pubDate: 2026-12-30
tags: ["devlog"]
kind: "devlog"
---
Vectorized backtests are fast, right up until they quietly lie to you. One misplaced `.shift()`, a rolling statistic computed before a split, or an accidental same-bar fill can turn a mediocre rule into a "promising" equity curve.

To keep alpha evaluation honest, I built a compact event-driven backtester (`event-backtester`) in Python with explicit point-in-time (PIT) slicing, next-bar open execution, separate gross and net ledgers, and automated no-lookahead tests.

## Event Loop and Point-in-Time Guardrails

The core engine in `prototype.py` processes `MARKET`, `SIGNAL`, `ORDER`, and `FILL` events deterministically through a FIFO `collections.deque`, marking portfolios to market on bar `close` after queued events for that bar settle.

Two structural constraints do most of the heavy lifting:

1. **Strict PIT history slicing:** Signal functions (`ma_crossover_signal` and `zscore_mean_reversion_signal`) only see `bars[: idx + 1]`.
2. **Next-bar open fills:** Orders emitted on bar `t` queue as `pending_order` and execute on bar `t + 1`'s `open` price with adverse basis-point slippage and per-share commissions (`max($1.00, shares * $0.005)`).

```python
signal = ma_crossover_signal(
    bars[: idx + 1],
    fast=fast_window,
    slow=slow_window,
)
if signal == "BUY" and shares == 0:
    events.append(("SIGNAL", idx, "BUY"))
elif signal == "SELL" and shares > 0:
    events.append(("SIGNAL", idx, "SELL"))
```

I also track `gross_cash`/`gross_shares` alongside `cash`/`shares` so transaction costs never alter pre-cost signal eligibility or mask gross-to-net Sharpe decay. For apples-to-apples comparisons, `compute_benchmark_equity` mirrors the same `$100,000` starting cash, `100`-share sizing, next-bar fill rule, and cost model on `SPY`.

## Proving Zero Lookahead with `pytest`

Code reviews catch obvious leaks; perturbation tests catch subtle ones. In `tests/test_no_lookahead.py`, I copy `data/SPY.csv` to a temporary file, sharply perturb `open` (`* 1.50`) and `close` (`* 0.50`) **after index 200**, and assert that the backtest output up to index `200` is bit-for-bit identical while the post-cutoff tail actually changes.

```python
@pytest.mark.parametrize("strategy", ["ma_crossover", "mean_reversion"])
def test_no_lookahead_after_index_200(tmp_path: Path, strategy: str) -> None:
    perturbed_df = base_df.copy()
    perturbed_df.loc[cutoff + 1 :, "open"] *= 1.50
    perturbed_df.loc[cutoff + 1 :, "close"] *= 0.50
    perturbed_df.to_csv(perturbed_csv, index=False)

    base_out = run_backtest(csv_path=str(source_csv), strategy=strategy, verbose=False)
    pert_out = run_backtest(csv_path=str(perturbed_csv), strategy=strategy, verbose=False)

    pd.testing.assert_frame_equal(
        base_out.iloc[: cutoff + 1].reset_index(drop=True),
        pert_out.iloc[: cutoff + 1].reset_index(drop=True),
        check_exact=True,
    )
```

Running `PYTHONPATH=. pytest -v` inside `.venv` passes all four parametrized checks (`2` end-to-end strategy runs and `2` isolated signal checks):

```text
tests/test_no_lookahead.py::test_no_lookahead_after_index_200[ma_crossover] PASSED
tests/test_no_lookahead.py::test_no_lookahead_after_index_200[mean_reversion] PASSED
tests/test_no_lookahead.py::test_signal_function_ignores_future_bars[ma_crossover_signal-59] PASSED
tests/test_no_lookahead.py::test_signal_function_ignores_future_bars[zscore_mean_reversion_signal-59] PASSED
4 passed in 0.52s
```

## Results: 20/50 MA Crossover on `SPY`

With `$100,000` initial cash, `100` shares per order, `$0.005`/share commission (`$1.00` minimum), and `28` fills at `2.0 bps` slippage, the 20/50 MA crossover lagged the matched buy-and-hold benchmark on every headline metric:

| Series | Final Equity | CAGR | Sharpe | Max Drawdown | vs. Benchmark |
| :--- | ---: | ---: | ---: | ---: | :--- |
| **Gross (20/50 MA)** | `$122,716.01` | `3.02%` | `0.59` | `-12.62%` | `-17.99%` rel. return, `-0.11` excess Sharpe |
| **Net (20/50 MA)** | `$122,419.57` | `2.98%` | `0.58` | `-12.72%` | `-18.29%` rel. return, `-0.11` excess Sharpe |
| **Benchmark (Buy & Hold)** | `$140,708.58` | `5.09%` | `0.69` | `-11.34%` | `40.71%` total return under matching rules |

### Slippage Sensitivity Sweep

Sweeping slippage from `0.0` to `25.0 bps` shows how quickly execution friction compounds even on a modest trade count:

| Slippage | Final Net Equity | Net CAGR | Gross Sharpe | Net Sharpe | Net Max Drawdown |
| ---: | ---: | ---: | ---: | ---: | ---: |
| `0.0 bps` | `$122,688.01` | `3.01%` | `0.59` | `0.59` | `-12.63%` |
| `2.0 bps` | `$122,419.57` | `2.98%` | `0.59` | `0.58` | `-12.72%` |
| `10.0 bps` | `$121,345.84` | `2.85%` | `0.59` | `0.56` | `-13.07%` |
| `25.0 bps` | `$119,332.59` | `2.60%` | `0.59` | `0.51` | `-13.73%` |

Even at `0.0 bps`, final net equity (`$122,688.01`) trailed buy-and-hold (`$140,708.58`), and moving to `25.0 bps` shaved `$3,355.42` off final net equity and dropped Net Sharpe from `0.59` to `0.51`.
## Shipped
-- Deterministic `MARKET` / `SIGNAL` / `ORDER` / `FILL` queue with strict `bars[: idx + 1]` slicing and next-bar `open` fills.
- Adverse basis-point slippage, per-share commissions (`max($1.00, shares * $0.005)`), separate gross/net ledgers, and per-bar `traded_notional` turnover tracking.
- Matched `SPY` buy-and-hold benchmark comparison, `0.0–25.0 bps` slippage sensitivity sweep, and `zscore_mean_reversion_signal` support.
- Parametrized `pytest` perturbation suite (`4/4` passing in `0.52s`) verifying zero lookahead leakage after index `200`.

### Bottleneck / Bug

## Bottleneck / Bug
-- **Signal/alpha deficit:** On `SPY`, the 20/50 MA crossover lagged buy-and-hold even at `0.0 bps` (`$122,688.01` vs. `$140,708.58`), and higher slippage accelerated decay (`$3,355.42` lost from `0.0` to `25.0 bps`).
- **Environment & CLI ergonomics:** Typing Python calls directly into `zsh` raised `zsh: number expected`, a `history` vs. `hisotry` typo broke initial logging, and `pytest` had to be invoked from `.venv` with `PYTHONPATH=.`.
- **Single-file scope:** `prototype.py` still holds data loading, signals, execution, metrics, and reporting in one file without liquidity/volume caps.

## Next
-- Run a head-to-head `compare_strategies.py` sweep comparing `ma_crossover` vs. `mean_reversion` turnover and Sharpe decay.
- Split `prototype.py` into modular files (`fetch_data.py`, strategy modules, execution/ledger, metrics) with a packaged test path so `PYTHONPATH=.` isn't required.
- Add walk-forward validation, position sizing rules, and volume-participation constraints before testing any multi-asset universe.

