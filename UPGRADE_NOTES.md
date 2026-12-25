# Raw Numbers 0.5.0 — source upgrade

This package is an edited copy of the supplied 0.4.0 project, not a deployed build. The existing stylesheet, 26-stat matrix, football midpoint model, provider APIs and research modules are retained. See `TEST_RESULTS.txt` for the actual local run. All new tests use synthetic fixtures or mocked provider responses; no real game result or live credential was available to validate forecasts.

## Active basketball scoring

`src/reconstruction.js` builds complete joint offensive/defensive game profiles from qualified final box scores. Rates use actual attempts/makes rather than ambiguous provider percent scaling. For both sides each rate is the original 50/50 opposing-stat midpoint. A single matchup pace averages both teams' game profiles; known overtime minutes are normalized to 40 minutes. Turnover rate, two-/three-point conversion, three-point share, free-throw rate and conversion, and offensive rebound share (own offensive rebounds / own offensive rebounds plus opponent defensive rebounds) feed the reconstructed score.

Using the approximate identity `P = FGA - ORB + TOV + 0.475*FTA`, with `FTA = FGA*FT_rate` and `ORB = FGA*(1-FG%)*ORB_rate`, solve `FGA = (P-TOV)/(1+0.475*FT_rate-(1-FG%)*ORB_rate)`. Then compute 2PA, 3PA, FTA, expected makes and points. This estimates scoring, not a literal play sequence. Free-throw rate incorporates observed foul-related opportunities; foul counts are not used as a separate multiplier, to avoid double counting. Offensive rebounds from free-throw misses and non-possession free throws are approximated. The 0.475 factor is a fixed modeling choice, not fitted against results. At least three complete paired profiles per team are required; legitimate zero-attempt games cannot supply their corresponding conversion rate and are excluded from this complete-case model. Coverage and small-sample warnings are explicit.

`windows.*.projection` and `activeProjection` now report reconstructed basketball scores. `midpointBaseline` retains the original points-average model. If reconstruction is unavailable, the active score abstains; the baseline remains visible separately. Football continues to use the midpoint baseline. Margin is signed A minus B. The live Game Day baseline consumer prefers the active projection; its DB suite remains unverified.

## Empirical scenario engine

Each complete historical game contributes a joint offensive/allowance rate vector. Enumerate the exact cross-product of team A and B observed profiles with equal weights, excluding identical game IDs across teams. Reconstruct both sides in each scenario, with shared pace. This preserves within-game variable relationships and is deterministic. Output mean, median, min, max, 10th/90th percentiles and win/tie frequencies for score, total and margin. These are descriptive empirical scenario ranges, not calibrated forecast probabilities or validated prediction intervals. It uses all qualified complete box scores in the selected window, not the comparable PBP subset. No manual boosts or market inputs.

## Data integrity and national context

- Null, blank and nonnumeric stats no longer coerce to zero in the calculator and main UI. Unknown points do not produce a zero PPP.
- Only verified final games with an explicit integer rank 1–200 and positive qualification are admitted. Duplicate IDs and dates at/after the calculation cutoff are excluded. The basketball provider joins `/games/teams` with `/games?status=final` because its documented box-score schema does not guarantee a status field.
- Rank and opponent strength are recomputed per selected window. Unfiltered completed-game averages remain separate references. Live qualification uses current provider SRS, not archived rankings.
- Tempo uses documented `/stats/team/season` pace and current D-I directory, with existing `unitRating()` from `src/normalized.js`. Full national rank is labeled only when the directory is completely covered; otherwise available-team rank is explicit. Season tempo context is unfiltered, while scoring uses the top-200 filter. Provider errors show unavailable, never invented ranks.
- Category cards use selected dimensionless relative differences, not mixed-unit sums. These are descriptive scores, not league-wide half-star ratings. A same-window, top-200-filtered national reference dataset is still needed to integrate the complete normalized population engine.

## Comparable behavior

`src/behavior.js` selects up to three finalized top-200 opponents within 50 SRS rank positions of the upcoming opponent (experimental conservative threshold; stronger wins distance ties). Insufficient samples are not padded. `getBasketballBehavior()` fetches `/plays/game/{gameId}` automatically and checks game IDs, final clock, score continuity and final score before reporting scoring runs, droughts and period-level event counts/estimated possessions. No complete exact possession-transition parser, event-type taxonomy validation, or PBP-driven simulation is claimed. Missing/inconsistent feeds are reported as unavailable/incomplete. Provider access tiers, clock conventions, and event completeness need live verification.

## Historical replay

`src/replay.js` compares both models on identical archived test cases, using explicit pre-tip cutoffs, game/stat availability timestamps, ranking availability timestamps and target-game exclusion. It reports score, margin and total MAE, not just winner accuracy. Archive timestamps are caller assertions; authenticate them independently. The supplied ZIP does not contain real immutable pregame snapshots; no real historical backtest was performed. Current rankings and tempo are not silently reused for replay. Current provider documentation indicates historical daily rating access may require a paid tier.

## Run and deploy

Use Node 20+ and `npm ci`, set `CFBD_API_KEY` in the deployment environment, then `npm test` and `npm start`. No API key is embedded. MySQL dependencies could not be installed in the editing environment (registry DNS failure and incomplete offline cache); one existing test file could not load. Re-run the complete suite with dependencies installed and verify real Siena/Seton Hall or a current matchup before deploying. This source was not pushed, published or production-tested.

Provider schema references checked during implementation:
- https://api.collegebasketballdata.com/api/games
- https://api.collegebasketballdata.com/api/stats
- https://api.collegebasketballdata.com/api/plays
- https://api.collegebasketballdata.com/data-availability
