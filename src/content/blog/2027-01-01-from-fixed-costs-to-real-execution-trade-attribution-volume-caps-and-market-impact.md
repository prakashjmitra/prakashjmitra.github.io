---
title: "From Fixed Costs to Real Execution: Trade Attribution, Volume Caps, and Market Impact"
description: "Adding FIFO round-trip trade logging, volume-participation partial fills with rollover, and square-root market-impact slippage to event-backtester."
pubDate: 2027-01-01
tags: ["devlog"]
kind: "devlog"
---
A backtest that assumes infinite liquidity at the next bar's `open` can hide two major flaws: how individual trades actually make or lose money, and what happens when an order is too large for the bar's volume.

In this update to `event-backtester`, I added three layers of execution and attribution realism while keeping the single canonical fill stream and `gross_equity == net_equity + cumulative_cost_drag` invariant intact.

## 1. Round-Trip Trade Attribution (`run_backtest_with_trades`)

Portfolio-level Sharpe and CAGR don't tell you whether a strategy wins often with small gains or relies on a few big winners. I extended `src/backtester/engine.py` with FIFO open-lot tracking (`open_lots`) that matches every `SELL` against the earliest `BUY` lot and emits a `trades_df` DataFrame recording `entry_date`, `exit_date`, `holding_bars`, `shares`, `gross_pnl`, `net_pnl`, `cost_drag`, and `return_pct`.

In `src/backtester/metrics.py`, `summarize_trades` and `print_trade_summary` compute:

- **Win rate:** fraction of closed round-trips with `net_pnl > 0`.
- **Profit factor:** `gross_wins / abs(gross_losses)` (returning `inf` when there are winning trades and zero losses).
- **Average holding period:** mean `holding_bars` across closed trades.

To keep existing callers and tests unchanged, `run_backtest(...)` still returns only the equity `DataFrame` by delegating to `run_backtest_with_trades(...)`.

## 2. Volume-Participation Caps & Partial-Fill Rollover

I added an optional `volume: float | None = None` field to `Bar` and a `max_participation: float | None = None` parameter to the engine. When set (e.g., `0.05` for 5% of bar volume):

- Each bar's fill is capped at `floor(bar.volume * max_participation)`.
- Zero-volume bars hold the order in `pending_order` instead of dropping it.
- Partial fills execute what liquidity allows and roll the remaining `qty - fill_qty` shares to the next bar's `open`.
- `SIGNAL` and `ORDER` emission are guarded by `pending_order is None` so a new crossover never overwrites an unfinished multi-bar fill.

## 3. Square-Root Market-Impact Slippage

Flat basis-point slippage treats a 10-share order the same as a 10,000-share order. I added `_effective_slippage` with an optional `impact_bps: float = 0.0` parameter:

$$\text{effective\_slip} = \frac{\text{slippage\_bps} + \text{impact\_bps} \cdot \sqrt{\frac{\text{fill\_qty}}{\text{bar\_volume}}}}{10{,}000}$$

When `impact_bps == 0.0` or volume data is absent, execution falls back cleanly to the fixed `slippage_bps` model. On `BUY` fills, if the impact term nudges total cost slightly above available `cash`, a small step-down loop trims `fill_qty` until `cash >= notional + fee`.

```python
def _effective_slippage(
    slippage_bps: float,
    impact_bps: float,
    fill_qty: int,
    bar_volume: float | None,
) -> float:
    """Return fractional slippage combining fixed bps and optional sqrt market impact."""
    base = slippage_bps
    if impact_bps > 0.0 and bar_volume is not None and bar_volume > 0.0 and fill_qty > 0:
        base += impact_bps * math.sqrt(fill_qty / bar_volume)
    return base / 10_000.0
```

## Verification

I added two new test modules alongside the existing lookahead and edge-case suites:

- **`tests/test_trades.py`:** verifies round-trip trade metrics on `SPY`, checks that closed-trade cost drag reconciles against `cumulative_cost_drag`, and tests empty-trades edge cases.
- **`tests/test_participation.py`:** verifies multi-bar partial fills at `5%` volume participation, zero-volume rollover, invalid `max_participation` bounds, strictly higher `cumulative_cost_drag` when `impact_bps > 0`, and the `gross_equity == net_equity + cumulative_cost_drag` invariant across strategies and slippage regimes.
## Shipped
- FIFO round-trip trade logging (`run_backtest_with_trades`) plus `summarize_trades` / `print_trade_summary` (`win_rate`, `profit_factor`, `avg_holding_bars`).
- Optional `Bar.volume`, `max_participation` volume caps, partial fills, and `pending_qty` rollover tracking.
- Optional square-root market-impact slippage (`impact_bps`) integrated into both `BUY` and `SELL` fills.
- New `tests/test_trades.py` and `tests/test_participation.py` test suites preserving the canonical gross/net accounting invariant.

## Bottleneck / Bug
-**Unresolved push history:** `git push` still requires rebasing local commits onto `origin/main` (`git pull --rebase origin main`) before pushing to GitHub.
- **Buy-side cash coupling with impact:** Because impact slippage depends on `fill_qty`, computing `max_affordable` from base slippage alone can slightly overestimate affordable shares, requiring the post-impact step-down loop to keep `cash >= notional + fee`.
- **Single-asset daily scope:** Execution realism is now stronger, but the engine still evaluates long-only daily bars on one symbol at a time without shorting or borrow costs.

## Next
-Push the refactored package, trade attribution, volume caps, and market-impact updates to `origin/main`.
- Add a GitHub Actions CI workflow (`.github/workflows/ci.yml`) to run `pytest -v` automatically on every push and pull request.
- Add a rolling walk-forward evaluation harness comparing `ma_crossover` vs. `mean_reversion` out of sample.

## Recent commits
- Add round-trip trade attribution, volume participation caps, and sqrt market-impact slippage (1115904)
