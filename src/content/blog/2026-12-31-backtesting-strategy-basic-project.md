---
title: "Backtesting strategy basic project"
description: "Moving from a single-file prototype to an installable src/backtester package, unifying gross and net fill streams, and adding edge-case and accounting-invariant pytest checks."
pubDate: 2026-12-31
tags: ["devlog"]
kind: "devlog"
---
Once a prototype passes its first round of lookahead checks, the next risk isn't usually a missing strategy—it's quiet structural drift. Running `pytest` with `PYTHONPATH=.` gets brittle fast, and maintaining two separate `gross` and `net` ledgers opens the door to subtle divergence whenever a fee or slippage check rejects an order on one side.

In this pass, I refactored `event-backtester` from a single `prototype.py` into an installable `src/backtester` package, unified gross and net equity onto a single canonical fill stream, and expanded the test suite to lock down edge cases and accounting invariants.

## Moving to a `src/` Package Layout

Instead of keeping data bars, signal rules, benchmarking, metrics, and the FIFO event loop in one script, I split them into cohesive modules under `src/backtester/` backed by `pyproject.toml`:

```text
event-backtester/
├── pyproject.toml
├── run_backtest.py
├── src/
│   └── backtester/
│       ├── __init__.py
│       ├── types.py
│       ├── strategies.py
│       ├── metrics.py
│       ├── benchmark.py
│       └── engine.py
└── tests/
    ├── test_no_lookahead.py
    └── test_edge_cases.py
```

With an editable install (`pip install -e ".[dev]"`), `pytest -v` now discovers `configfile: pyproject.toml` and resolves `backtester` directly—no `PYTHONPATH=.` overrides required.

## One Canonical Fill Stream for Gross and Net Equity

Previously, the engine tracked `gross_cash`/`gross_shares` separately from `cash`/`shares`. That works on happy paths, but if cash is tight near an order boundary, a commission or slippage charge can reject the net fill while the gross ledger quietly takes the trade—meaning the two curves no longer represent the same trade sequence.

The fix in `src/backtester/engine.py` is to run **one canonical position/cash ledger** and accumulate realized slippage and commission drag on every executed fill:

```python
slip_cost = (fill_price - raw_price) * qty
trade_drag = slip_cost + fee
cumulative_cost_drag += trade_drag
bar_cost_drag += trade_drag
bar_notional += notional
fills += 1
```

At the end of each bar:

```python
net_equity = cash + shares * bar.close
gross_equity = net_equity + cumulative_cost_drag
```

Gross and net equity are now derived from the exact same fills, and I also surface `turnover` (`traded_notional.sum() / avg_equity`) directly in the run summary.

## Locking Down Edge Cases and Accounting Invariants

Alongside the four parametrized no-lookahead checks in `tests/test_no_lookahead.py`, I added `tests/test_edge_cases.py` to cover:

- **Insufficient cash:** verifies that a valid upward MA crossover is safely rejected when `initial_cash` can't cover `100` shares plus fees.
- **Flat-position sells:** verifies that downward crossovers while `shares == 0` don't create negative positions or phantom fees.
- **Degenerate equity curves:** confirms `sharpe_ratio`, `annualized_return`, and `max_drawdown` return `0.0` for flat, single-bar, empty, or non-positive series.
- **Gross-vs.-net invariant:** checks across both `ma_crossover` and `mean_reversion` and all slippage levels (`0.0`, `2.0`, `10.0`, `25.0 bps`) that `gross_equity == net_equity + cumulative_cost_drag` on every bar, with monotonically non-decreasing `cumulative_cost_drag`.

```python
@pytest.mark.parametrize("strategy", ["ma_crossover", "mean_reversion"])
@pytest.mark.parametrize("slippage_bps", [0.0, 2.0, 10.0, 25.0])
def test_gross_equals_net_plus_cumulative_cost_drag(
    strategy: str,
    slippage_bps: float,
) -> None:
    out = run_backtest(
        csv_path=str(source_csv),
        strategy=strategy,
        slippage_bps=slippage_bps,
        verbose=False,
    )
    pd.testing.assert_series_equal(
        out["gross_equity"],
        out["net_equity"] + out["cumulative_cost_drag"],
        check_names=False,
        rtol=1e-12,
        atol=1e-9,
    )
    assert (out["cumulative_cost_drag"].diff().fillna(0.0) >= 0.0).all()
```

## Verification Output

Running `pytest -v` and `python run_backtest.py` after the refactor confirmed everything stayed bit-for-bit consistent with the earlier baseline (`4` lookahead tests passing in `0.77s`), while adding `12.08x` turnover reporting:

```text
=== Baseline Run (20/50 MA Crossover, 2.0 bps Slippage) ===
[ma_crossover] Fills: 28 | Turnover: 12.08x | Final Gross: $122,716.01 | Final Net: $122,419.57 | Final Bench: $140,708.58
Gross | CAGR:   3.02% | Sharpe:   0.59 | Max DD: -12.62%
Net   | CAGR:   2.98% | Sharpe:   0.58 | Max DD: -12.72%
Bench | Total:  40.71% | CAGR:   5.09% | Sharpe:   0.69 | Max DD: -11.34%
Gross vs Bench | Rel Ret: -17.99% | CAGR Diff:  -2.07% | Excess Sharpe:  -0.11 | DD Diff (Strat - Bench):  -1.28%
Net   vs Bench | Rel Ret: -18.29% | CAGR Diff:  -2.10% | Excess Sharpe:  -0.11 | DD Diff (Strat - Bench):  -1.38%
```

| Slippage | Final Net Equity | Net CAGR | Gross Sharpe | Net Sharpe | Net Max Drawdown |
| ---: | ---: | ---: | ---: | ---: | ---: |
| `0.0 bps` | `$122,688.01` | `3.01%` | `0.59` | `0.59` | `-12.63%` |
| `2.0 bps` | `$122,419.57` | `2.98%` | `0.59` | `0.58` | `-12.72%` |
| `10.0 bps` | `$121,345.84` | `2.85%` | `0.59` | `0.56` | `-13.07%` |
| `25.0 bps` | `$119,332.59` | `2.60%` | `0.59` | `0.51` | `-13.73%` |
## Shipped
-- - Modular `src/backtester/` package (`types.py`, `strategies.py`, `metrics.py`, `benchmark.py`, `engine.py`) with `pyproject.toml` editable installation.
- Canonical single-ledger fill stream computing `gross_equity = net_equity + cumulative_cost_drag` so gross and net curves never drift onto different trades.
- Per-run turnover reporting (`12.08x` across `28` fills on the `SPY` 20/50 MA baseline).
- New `tests/test_edge_cases.py` suite covering insufficient cash buy rejection, flat sell rejection, degenerate equity metrics, and the parametrized `gross_equity == net_equity + cumulative_cost_drag` invariant.

## Bottleneck / Bug
-- **Editable install friction (`BackendUnavailable`):** Running `pip install --no-build-isolation -e ".[dev]"` failed in `.venv` because `setuptools.build_meta` wasn't pre-installed in that virtual environment. Fixed by installing `setuptools`/`wheel` or allowing standard build isolation.
- **Git push rejection:** `git push` was rejected because `origin/main` already had remote commits not yet integrated locally (`git pull --rebase origin main`).
- **Execution realism limits:** Orders still assume infinite liquidity at the next bar's `open` without volume-participation caps or partial fills.

## Next
-- Rebase onto `origin/main` (`git pull --rebase origin main`) and push the refactored `src/backtester` package and test suite.
- Add volume-participation caps with partial fills so illiquid or oversized orders roll realistically across bars.
- Run a rolling walk-forward evaluation comparing `ma_crossover` vs. `mean_reversion` turnover and net Sharpe decay out of sample.

