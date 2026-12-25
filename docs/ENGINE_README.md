# RAW NUMBERS — standalone core v0.1.0

A dependency-free Node 20+ statistical matchup engine for football (NFL / college) and basketball (NBA / college). No astrology, no special treatment for favorite teams, no LLM calculation. This is a runnable prototype with synthetic test data, not a live sports-data product or a validated forecasting system. Do not claim predictive accuracy from the fixtures.

## Run

```
npm test
npm run demo
npm start
```

Server listens at `http://127.0.0.1:3000` only. `GET /demo` returns a synthetic example. `examples/football.json` and `examples/basketball.json` are complete sample inputs. For example:

```
curl -H 'Content-Type: application/json' -d @examples/football.json http://127.0.0.1:3000/analyze
```

## Source map

- `src/config.js`: sport-specific metric definitions, normalization scales and 100-point category weights.
- `src/engine.js`: timestamp validation, windows, offense-defense confrontation, trend detection, category scoring, baseline, quality and contradictions.
- `src/ledger.js`: append-only application API, event hash chain, locked forecasts, human notes, actual scores, replay and evaluation.
- `src/server.js`: minimal local REST API. Not authenticated; do not expose publicly.
- `src/fixture.js`, `src/demo.js`, `test/core.test.js`: completely synthetic data and unit tests.
- `MANUS_HANDOFF.md`: product specification and integration checklist.

## Input contract

An analysis request contains `gameId`, `seasonId`, `sport` (`football` or `basketball`), ISO offset-aware `asOf` and `startsAt`, `venue` (`A`, `B`, `neutral`), and `teamA` / `teamB` with `id`, `name` and season `games`. Each game requires a unique ID within team, same season ID, ISO startsAt/endedAt, final status, home/away/neutral venue, and source `{url,retrievedAt}` with timestamp after game end and before or at analysis cutoff. Each final game has `for` and `against` objects containing points and optional metrics (see config). Only paired values contribute to a metric; missing values are null, never zero. Percentages are 0–100, not fractions; use consistent definitions across providers. Use complete schedule snapshots from the provider; this engine cannot verify omitted games or source authenticity. Per-game efficiency and percentage summaries are arithmetic means of game rates, not attempt-weighted aggregate rates; label this correctly. Manus should add raw numerator/denominator fields and aggregate rates by attempts, version the model when changing formulas. Opponent rating is optional, but if included it needs `opponentRatingAsOf` and `opponentRatingSource` before the historical game's start. Never mix rating systems. `personnel` optionally contains `{status:'confirmed'|'uncertain',availabilityIndex:0..100|null,criticalAbsence:boolean,notes,source}`. Availability index must be separately documented and defensible, not invented by AI. `context` is a map of `{notes,source}` items e.g. `weather`, `scheduleStrength`, `fatigue`. These are descriptive only. Fixture URLs are deliberately non-resolving; real sources must be verified by the future adapter.

## Formulas

Sort final games by end time descending. Season = all supplied games for that season as of cutoff. Last5 = latest five; last3 = latest three; prior = season excluding latest three. Blended per-metric offense/defense = 0.5 * season + 0.5 * last5, at least 3 paired observations in each; eligible directional output requires five games per team and at least 70% category weight coverage. Venue category needs 3 games each. Trend comparison needs 3 recent and at least 3 earlier observations.

For metric m, let OA, OB represent blended productions; DA, DB represent blended defensive allowances. Gap A = OA - DB; gap B = OB - DA; NOD = gap A - gap B. NOD is a descriptor, not a signed prediction. Baseline A = (OA + DB)/2; baseline B = (OB + DA)/2. Directional difference = (baseline A - baseline B) times metric direction (+1 for higher-is-better, -1 for lower-is-better). Points baselines give score, total, and margin; not a calibrated forecast, and not adjusted for schedule or injuries. Stronger defense is lower points allowed. Raw metric values and all category rows are exported.

Each category raw difference is A relative to B with favorable direction positive. Normalized = clip(raw / configured scale, -1, 1). Weighted contribution = category weight times normalized. Weighted index = 100 * sum available contributions / sum available weights; range -100..100, not probability. Missing categories remain missing. Direction is A/B if coverage is sufficient and absolute index >=5, otherwise no_clear_edge or insufficient_data. Initial thresholds and weights are heuristic.

Controller uses turnover margin (opponent turnovers minus own), third-down and possession margins for football; turnover, rebounds, offensive rebounds for basketball. It averages normalized differences with 50/30/20 subweights (at least half total subweight present). Per-metric trend flags compare last-three averages against the preceding season games: changes >= half the normalization scale are flagged, with direction handled for both offense and defense. Flags are threshold-based, not statistical significance.

## API

- `GET /healthz`, `GET /demo`, `GET /ledger/report`
- `POST /analyze`: analysis input, pure computation.
- `POST /lock`: same input; actual server capture time must be after snapshot and before kickoff. One lock per game ID; result includes original input and model version.
- `POST /note`: `{gameId,notes}` human disagreement; cannot replace calculation.
- `POST /settle`: `{gameId,teamAId,teamBId,status:'final',A,B,endedAt,source:{url,retrievedAt}}`; one settlement per locked game.
- `POST /backtest`: `{cases:[{input,actual}]}` timestamp-validated historical replay (not a live lock). Use genuine point-in-time archives.

Ledger uses one process, local atomic replacement, and a hash chain to detect accidental editing; not cryptographic proof against a privileged attacker who recomputes all hashes. Production needs authenticated server operations, transactions, immutable DB policies, idempotency, backup, external digest anchoring and provider provenance. Accuracy excludes abstentions, with denominator shown; margin/total mean absolute error (MAE) uses all available projections. No real-world accuracy measured yet.

## v0.2 — Normalized Opposing Differential (primary research model)

`src/normalized.js` is the new deterministic model. The original `/analyze`, ledger and `/backtest` remain available as legacy comparison tools, not as replacements for the NOD research model. Production UI should use `/normalized` for primary matchup analysis and `/normalized/backtest` for historical evaluation. The new model accepts archived pregame aggregate snapshots; the legacy model accepts game histories. A production data adapter must connect these two inputs without silently substituting their calculations.

For each compatible metric, define `offA`, `defA`, `offB`, `defB` in the same units and window. Defensive entries are opponent production allowed (or opponent turnovers/sacks conceded when scoring lower-is-better events). `L` is a positive pregame league-average reference. Direction `d` is +1 for high-is-good offense, -1 for low-is-good offense.

```
rawA = offA - defB
rawB = offB - defA
producerA = 100 + d * 100 * (offA-L)/L
enforcerB = 100 - d * 100 * (defB-L)/L
NOD_A = producerA - enforcerB
NOD_B = producerB - enforcerA
relative = NOD_A - NOD_B
```

Positive relative favors A; negative B. No false zeros when data are missing. The signed raw gap is descriptive, especially for lower-is-better metrics. A 100 index is league average; indices are not probabilities and need not lie in 0–200. The two-way relative index is algebraically equivalent to a difference of each team's net production rate scaled by league mean. It is not independently a nonlinear interaction model. Future opponent adjustment and interactions must beat this baseline on held-out data.

The fixed initial football synthesis uses equal weights on scoring, passing yards and rushing yards. Total offense is display-only to avoid directly counting passing and rushing yards twice. Basketball initial synthesis uses points per 100 possessions and two/three-point percentages; correlations still need testing. No missing required metric is substituted or reweighted; abstain instead. Do not interpret the normalized index as a scoring margin. Optional directional NOD reference distributions turn values into 0.5–5 stars by decile (midrank for ties); missing distribution means no rating. Reference must be available by the cutoff and use the same metric definitions, league, and window. A directional matchup rating is distinct from an isolated team ranking.

### Input and outputs

POST `/normalized` with `sport`, `league`, `seasonId`, `gameId`, `teamA:{id,name}`, `teamB:{id,name}`, `asOf`, `startsAt`, `window`, `source:{url,availableAt}`, `metrics:{points:{offA,defA,offB,defB},...}`, `baseline:{league,sport,window,referenceSeason,source,metrics:{points:{mean,nodDistribution?,distributionSource?},...}}`. See `examples/normalized-elite-synthetic.json`. `availableAt` means the original publication/archival availability date, not the later date of download; citations and archival versions must be verified by the provider adapter. No future data allowed. Optional `meta` carries pregame rankings (both ranks, ranking system, source), postseason flag/source, equivalent strength ratings and a predeclared close threshold/source. Output contains raw values, indices, directional NODs, optional stars, relative differences, synthesis, coverage and overlapping cohort labels.

POST `/normalized/backtest` with `{cases:[{input,actual}]}`; actual requires `gameId`, `teamAId`, `teamBId`, `status:'final'`, integer `A`, `B`, `endedAt`, `source:{url,availableAt}`. Reports calls, abstentions, correct, accuracy by league-season and elite/postseason cohorts. These are retrospective replays, not prospective predictions. The source adapter and full historical results are not supplied. The legacy live ledger does not yet lock normalized snapshots; Manus must implement that integration and version-specific reporting before public deployment.

### Required validation protocol

Freeze `nod-1.0.0`. Research recent five completed seasons, separately by league, postseason and regular season. Primary difficult cohort: closest pregame opponent-adjusted power ratings, using fixed sport-specific thresholds or predeclared quantiles selected on training data. Secondary cohorts: #1 versus #2, both top 5/10/25, postseason. Use one archived poll system consistently per league/season; cohorts overlap. Include all eligible games, not just compelling examples; deduplicate. Use chronological splits (development seasons, then later untouched seasons); don't tune on held-out games. Compare with simple pregame scoring margin, higher rank, and opponent-adjusted efficiency difference. Report coverage, accuracy with uncertainty, and season breakdowns. Build calibrated margin/probability models separately, only after validating on untouched data. Test recent efficiency, personnel and opponent quality as incremental features, not hardcoded certainties. Preserve raw opposing values and each source. Do not infer historical data from final season tables unless correctly reconstructed without future information.


## v0.3 — Independent league-relative unit ratings

For every comparable statistic and each team, display separate Producer (offense) and Enforcer (defense) half-stars, alongside the original values and two directional normalized NODs. The optional `baseline.metrics[key].offenseDistribution` and `defenseDistribution` each contain one raw observation per eligible team in the SAME league, season and window, with `offenseDistributionSource` / `defenseDistributionSource` (URL and pregame availableAt). The adapter must verify complete league coverage and matching definitions. Higher offense and lower defensive allowance are ranked better for production metrics; reverse orientation for lower-is-better offensive metrics such as turnovers. Output `rows[].unitRatings.A/B.offense/defense` contains rank (competition rank, ties share rank), percentile, stars (0.5–5.0 in ten midrank percentile bands), and sample size n, or null if unavailable. Show rank out of n and stars independently for each metric, e.g. passing offense 5.0 and rushing offense 3.5; show corresponding opposing defense alongside. Do not confuse these unit ratings with the optional matchup NOD stars (`rows[].A/B.rating`). Stars are presentation, not replacement inputs to the differential formula. Require actual league reference data; do not fabricate ranks or stars. Keep the existing normalized synthesis unchanged. Source distributions must be independently verified by the data adapter.

## v0.4 — authoritative calculation path (supersedes earlier primary scoring)

`src/population.js` now computes the full pipeline from canonical pregame game histories across an explicitly supplied eligible league roster. No hand-entered league means, ranks or precomputed star distributions are needed. The older `analyze` and `normalizedStudy` functions remain compatibility/research paths only. Production UI must call `populationStudy` or POST `/population`. `GET /population/demo` is explicitly synthetic. Run `npm run demo:population -- football` or `npm run demo:population -- basketball`.

### Input and calculation contract

See `examples/population-football-synthetic.json` and `examples/population-basketball-synthetic.json`. Supply sport (`football` or `basketball`), league, seasonId, gameId, asOf, startsAt, source (url, availableAt), teamAId, teamBId, and population (same sport/league/seasonId, source, eligibleTeamIds, teams). Each team has id, name and games; each historical game has id, matching seasonId, status `final`, startsAt, endedAt, source, `for` and `against`. All source availability timestamps must precede the target cutoff and historical box scores must not predate their own games. A data adapter must verify dates and the roster independently; syntactic checks cannot prove provenance or completeness. Use one record per team/game; against is opponent production allowed, not a differently defined defensive statistic. College divisions/subdivisions and pro leagues are separate populations. `src/metrics.js` is the canonical list of supported metrics and units. Do not combine incomparable leagues or definitions.

- Separate full season, exactly last five, exactly last three. Minimum three games for season. Per-window metric coverage requires observations from all selected games. Missing is null, not zero. Mean stats use average per game. Rate fields require `{numerator, denominator}` and use sum(numerator)/sum(denominator), multiplied by 100 for percentages or per-100 possessions. eFG numerator is FGM + 0.5*3PM; FTR numerator and denominator must use one fixed documented convention. Zero attempts can have zero numerator and contribute no denominator; no aggregate denominator means null.
- For each comparable metric and window, derive a common league mean M from all eligible teams' offensive and allowance window averages, equally weighted across teams and sides. This is a team-average baseline, not an attempt-weighted league-wide pooled rate. A metric requires full population coverage and positive M for normalization. For each team, retain numeric raw inputs, actual game counts and rate totals. Do not mix windows; current-season baseline is now default in this path, whereas earlier Ohio State arithmetic used previous-season reference via `/normalized`.
- Let s=+1 for higher-is-better production (yards, points, conversion), s=-1 for lower-is-better production (turnovers committed, sacks conceded, interception rate). P=100+s*100*(offense-M)/M. E=100-s*100*(allowance-M)/M. Both have league average 100. E may exceed 100 for stronger resistance. Raw gap A = OA-DB; raw gap B = OB-DA. NOD A=P_A-E_B, NOD B=P_B-E_A. Relative NOD=NOD A-NOD B. Algebraically NOD A=s*100*(OA+DB-2M)/M; the difference of NODs is a difference in team net rates, not a separately proven interaction effect. Positive relative means A's index is greater; negative means B's is greater. Raw gaps alone do not determine who is stronger. Indices can be negative for extreme values; do not clamp or interpret as probabilities.
- Unit stars and ranks use same-window league population distributions, independently for each team's offense and defense, using directional midrank percentiles and ten half-star tiers (0.5–5). Ties keep same rank/tier. At least 10 values needed. Matchup stars use the distribution of all distinct ordered league-team pairs for that metric and window, not a distribution of observed game outcomes. Stars never affect the equation. Missing reference data produces null.
- Baseline synthesis uses equal weights for points, pass yards, rush yards (football), or points per 100 possessions, 2P%, 3P% (basketball). Additional rows are visible, not silently double counted. Model is uncalibrated. Synthesis includes separate Producer and Enforcer components. The arithmetic score baseline is separately reported; not derived by treating normalized index points as game points. Controller/special teams stats without valid opposing units remain descriptive; their direction is not universally favorable. Legacy controller, injury/venue/context calculations are still available only as separately labeled earlier research, not a hidden fallback.
- Historical research: POST `/population/research` `{cases:[{input,actual}],holdoutStart}` tests 7 predeclared offense/defense mixes across 3 windows (21 candidates). Selection is discovery-only, per sport/league, subject to at least 20 directional calls and 80% coverage. Holdout is chronological, no tuning on it; report selected model and equal-weight baseline, plus elite/postseason cohort results. These thresholds are experimental, not proof of significance. Controller, opponent adjustments, travel, weather, injuries and advanced nonlinear interactions are not calibrated by this routine.
- Immutable local prediction events: POST `/population/lock` input, `/population/settle` actual (same shape as legacy settle with `source.retrievedAt`), `/population/note` `{gameId,notes}`, GET `/population/ledger/report`. Separate file from legacy. Live locking uses current server time and only pregame data; historical replay separate. Local JSON ledger is hash-chained but not externally tamper-proof; production database/authentication required.

Not included: licensed live sports feeds or a verified complete historical dataset, production PWA/database or deployment, empirically established weights, injury/fatigue/weather numeric corrections, opponent-adjusted strength estimation, profitability or calibrated probability. No validated win rates are asserted. Extend canonical fields only with their correct matched definitions and tests. Production adapter must check membership and coverage, deduplicate canonical games, reconcile paired team records, handle neutral and nonleague games consistently, and preserve frozen snapshots. The local reference implementation is for development; for large populations cache reusable league snapshots and replace all-pairs reference materialization with an equivalent efficient algorithm if needed.
