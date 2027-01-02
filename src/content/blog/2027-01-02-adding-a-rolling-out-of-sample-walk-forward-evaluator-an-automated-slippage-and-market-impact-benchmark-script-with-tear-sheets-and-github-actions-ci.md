---
title: "Adding a rolling out-of-sample walk-forward evaluator, an automated slippage and market-impact benchmark script with tear sheets, and GitHub Actions CI."
description: "Short takeaway from today's work."
pubDate: 2027-01-02
tags: ["devlog"]
kind: "devlog"
---
Passing unit tests on a single in-sample run tells you the ledger doesn't leak or drift—it doesn't tell you whether parameter choices survive out-of-sample or how quickly a strategy decays under execution friction.

In this pass on `event-backtester`, I wired up three research-infrastructure pieces on top of the canonical fill stream: a rolling walk-forward helper in `src/backtester/walk_forward.py`, a multi-regime benchmark script (`compare_strategies.py`) that emits CSVs, Markdown, and a four-panel chart under `artifacts/`, and a GitHub Actions workflow (`.github/workflows/ci.yml`).

## Rolling Walk-Forward Evaluation (`src/backtester/walk_forward.py`)

`run_walk_forward` and `compare_walk_forward` slice the sorted OHLCV table into rolling `[train_start : train_end)` and `[test_start : test_end)` windows, pick candidate parameters on the training slice by in-sample Sharpe (with CAGR as a deterministic tie-breaker), and evaluate strictly out-of-sample via `run_backtest_with_trades`.

Two details keep the stitched evaluation honest:

- **Isolated windows:** Each fold materializes temporary train/test CSVs so parameter selection never touches future bars.
- **Ledger continuity:** Each fold carries forward `initial_cash` from the prior fold's ending `net_equity` and offsets `cumulative_cost_drag`, preserving `gross_equity == net_equity + cumulative_cost_drag` across the stitched OOS curve.

```python
res = run_walk_forward(
    csv_path="data/SPY.csv",
    strategy="ma_crossover",
    train_bars=504,
    test_bars=126,
    slippage_bps=2.0,
    impact_bps=0.0,
    max_participation=0.05,
)
```

## Multi-Regime Benchmarks & Tear Sheets (`compare_strategies.py`)

Rather than tuning one-off CLI flags by hand, `compare_strategies.py` benchmarks `ma_crossover` against `mean_reversion` both in-sample and walk-forward across configurable `slippage_bps:impact_bps` regimes (defaulting to `0:0`, `2:0`, `10:0`, `25:0`, and `2:25`).

```bash
python compare_strategies.py --csv data/SPY.csv --max-participation 0.05
```

It writes four reproducible outputs into `artifacts/`:

- `in_sample_benchmark.csv` and `walk_forward_benchmark.csv`
- `comparison_report.md` (side-by-side Sharpe, CAGR, drawdown, turnover, win rate, profit factor, and holding period)
- `comparison_tear_sheet.png` (stitched OOS equity vs. benchmark, slippage Sharpe decay, regime bar totals, and OOS Sharpe by regime)

## GitHub Actions CI (`.github/workflows/ci.yml`)

To stop regressions from slipping in between commits, `.github/workflows/ci.yml` runs `pytest -v` on every push to `main` and every pull request across a Python `3.11` and `3.13` matrix. It pre-installs `setuptools` and `wheel` before `pip install --no-build-isolation -e ".[dev]"`, matching the local `.venv` workaround and leaving `SPY`-backed tests to skip cleanly when `data/SPY.csv` isn't present in the runner.
## Shipped
-`src/backtester/walk_forward.py` (`WalkForwardResult`, `run_walk_forward`, `compare_walk_forward`) exported from `backtester`.
- `compare_strategies.py` generating CSV, Markdown, and 4-panel Matplotlib tear-sheet outputs under `artifacts/`.
- `.github/workflows/ci.yml` running editable install + `pytest -v` across Python `3.11` and `3.13`.

## Bottleneck / Bug
-**Loop-variable & slice typos during integration:** Wiring the new modules hit a `NameError` in `benchmark_walk_forward` (`slippage_bps` vs. `slip_bps`) and a missing `test_start = train_end` assignment inside `run_walk_forward`'s fold loop before the first clean tear-sheet run.
- **Plot dependency coupling:** `save_chart` requires `matplotlib`, so headless or minimal test environments without plotting packages need the CSV/Markdown path to remain usable independently.
- **Artifact noise:** Generated `artifacts/` outputs are useful for posts, but need clear `.gitignore` rules so routine commits stay focused on source and tests.

## Next
-Rebase and push the package, tests, `compare_strategies.py`, and `.github/workflows/ci.yml` to `origin/main` and verify the first green Actions run.
- Add optional `max_order_age_bars` expiry to `src/backtester/engine.py` so rolled partial orders can time out instead of waiting indefinitely.
- Add unit tests for `run_walk_forward` fold slicing, parameter selection, and `compare_strategies.py` report generation.

## Recent commits
- Add walk-forward evaluation, strategy benchmark script, and CI workflow (51a897f)
