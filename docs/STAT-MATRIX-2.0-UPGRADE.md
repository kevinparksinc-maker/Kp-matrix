# Stat Matrix 2.0: coordinated upgrade plan

## Design rule

Keep the existing RAW NUMBERS calculation baseline, provider provenance, durable forecast records, and missing-data rules intact. New intelligence is additive and must expose its sample size, source, method, and limitations. In particular, do not change `opposing-stat-50-50-v1` or relabel Monte Carlo frequencies as calibrated probabilities.

## Existing foundation (verified in the repository)

- Game Day Center and live scoreboard persistence.
- Over/Under Hub with regulation PPM scenarios.
- Historical box-score aggregation with possession and efficiency calculations.
- Monte Carlo Simulation Lab with 10,000 regulation trials, score/total/margin distributions, and ten chronological segments.
- Loss-pattern and positional matchup intelligence.
- Historical forecast validation and durable evidence records.
- Japan B.League and Korea KBL scoreboard/box-score adapters.

## Upgrade sequence

### Phase 1 — Game Intelligence presentation (this branch)

- Add a pure, testable intelligence summarizer over the existing Monte Carlo joint outcomes.
- Present projected score, total range, sportsbook-line comparison, model-frequency Over/Under split, winning-margin bands (1–3, 4–6, 7–9, 10–14, 15+), ties, and two regulation-half summaries.
- Enforce distribution completeness and sample-size warnings.
- Keep the original 50/50 baseline unchanged.

### Phase 2 — Wire live intelligence and comeback radar (in progress)

- Added shared per-team full-game PPM, rolling 2/3/5-minute PPM (only where snapshot spacing supports it), combined PPM, PPM differential, observed scoreless intervals, and deficit-closure rate.
- Added throttled 30-second live score snapshots between five-minute checkpoints so short rolling windows can become measurable from observed game-clock movement.
- Live detail now displays both teams' rolling PPM and a comeback-rate scenario without inventing win probabilities.
- Live Intelligence can launch the existing streaming AI Analyst with a structured evidence packet covering score, clock, PPM, rolling windows, deficit closure, scoring drought, total projection, unknowns, and counter-signals.
- Historical score snapshots are passed with separate home/away scores so team-level rates can be measured.

- Extend Game Day detail with score differential, period/clock, possession/pace evidence, and persisted snapshot trend.
- Build comeback scenarios only when live score, clock, and sufficient historical/live context are present.
- Show current margin, projected final margin, required scoring rate, and explicit scenario assumptions.
- Do not invent player availability, possession counts, foul context, or live win probabilities when provider data is absent.
- Clearly distinguish observed facts, pace extrapolations, and model scenarios.

### Phase 3 — Half-by-half observed scoring intelligence

- Aggregate actual quarter/half box-score splits for last 5, last 10, and season samples where providers expose them.
- Compare first-half and second-half scoring, opponent points allowed, and pace.
- Keep simulated segment-derived halves separate from observed historical halves.

### Phase 4 — Australian NBL support

- Add a dedicated league configuration, official/authorized scoreboard adapter, box-score normalizer, schedule-date handling, tests, and capability registry.
- Do not reuse NBA/B.League assumptions for NBL endpoints or claim coverage before verifying provider fields and endpoint behavior.
- Keep unsupported odds and injury fields explicitly unavailable.

### Phase 5 — Model validation and calibration

- Extend the existing locked-forecast evaluation ledger to score total error, team-score error, margin error, and line-relative error.
- Report MAE, median absolute error, bias, sample count, and performance by league/window/market.
- Evaluate probability calibration only after sufficient out-of-sample forecasts exist (reliability bins, Brier score, calibration curve).
- Never tune on the same games used for reported validation.

## User-facing layout

1. **Game breakdown:** form, pace, possessions, offense, defense, schedule, home/away, and data coverage.
2. **Score & total projection:** expected score, total range, market line, difference, model frequency, and warnings.
3. **Winning-margin map:** both teams' margin bands plus tie frequency.
4. **Half-by-half:** observed historical splits separately from simulated regulation segments.
5. **Live comeback radar:** live snapshots, current score/clock, momentum evidence, and conditional scenarios.
6. **Prediction audit:** locked pregame forecast versus final score, total, margin, and line outcome.

## Data and deployment constraints

- SportsDataIO live features require authorized credentials and explicit configuration; this repository currently documents that authorization is not configured.
- ESPN public scoreboard coverage is not equivalent to detailed live-stat coverage.
- The NBL adapter requires source verification before implementation.
- Pushes to `main` trigger the existing Render auto-deploy. This work is isolated on a feature branch for review; do not deploy the feature branch or alter production service configuration as part of this change.
