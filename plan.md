# RAW NUMBERS — Implementation Plan

## Scope and approach
Upgrade the existing app into a modular pregame, live-game and historical sports analytics platform without replacing or simplifying the existing v0.4 engine, 50/50 offense-versus-allowance calculations, opposing-stat differentials, normalized projections, ratings, team comparisons or forecast ledger. Treat the supplied Game Day specification as the accepted product brief and deliver it in safe, verifiable increments.

Build a Game Day Center for NCAA men's basketball first, then NCAA football, NFL, NBA and NHL. Use official SportsDataIO server-side endpoints behind an explicit license-authorization gate; the configured SportsDataIO key alone is not proof of a live-data license because free trial data can be scrambled. No purchased feed, plan upgrade, or public data display is authorized by this work. When a verified live feed is not enabled, serve a clear unavailable state and an empty slate, never a simulated score. Retain CFBD/CBBD for existing completed-game data and formula tests.

Use the already-enabled managed MySQL database for additive, migration-tracked durable storage of game records, immutable pregame forecast snapshots, live snapshots, final results and evaluation metadata. Avoid destructive schema operations. Keep the original locked pregame calculation immutable; live projections and experimental formulas are separate versioned outputs. Every live indicator must declare its inputs, units, assumptions and source timestamp. Pace extrapolation is explicitly not a statistically adjusted prediction.

## Implementation architecture
- `src/gameday/`: event normalization, game-state transitions, live pace and remaining-time calculations, checkpoint scheduling, snapshot capture and aggregate validation.
- `src/providers/`: retain CFBD/CBBD completed-game provider and extend SportsDataIO as a provider-neutral, server-only adapter for schedules, live/final scores, supported box scores and supported play-by-play. Gate any real feed access by explicit authorization; centralize refresh/caching and retry policy.
- `src/storage/` and `db/migrations/`: managed-MySQL connection, additive migrations, parameterized repositories for games, immutable forecast locks, snapshots, results and formula experiments. Preserve UTC timestamps and provider/model provenance.
- `src/server.js`: input-validated routes for game-day lists, selected-game details, saved predictions, live intelligence, snapshots, historical validation, and isolated formula experiments. The server owns provider keys and all provider polling.
- `public/`: navigation and responsive Game Day, pregame analysis, live intelligence, historical validation and formula-lab screens. Show source, retrieval time, stale/unavailable state, clock/period when supplied, and explicit no-data conditions; do not fabricate team logos, stats or game states.
- `test/`: pure arithmetic, lifecycle, stale-data, provider adapter, storage contract, interval, checkpoint and evaluation tests using fixtures clearly marked as test data.

## Formulas and data boundaries
Preserve the 50/50 opposing-stat projection for every mapped compatible stat: `P_A=(A_offense+B_allowed)/2`, `P_B=(B_offense+A_allowed)/2`, with raw signed differential `P_A-P_B` and direction-aware favorable-team labels. For points, this is equivalent to `B points allowed + (A scoring average − B points allowed)/2` for Team A, and independently for Team B. Projected total and margin use only those two point projections. The historical v0.4 population engine remains intact as its own baseline.

Live basketball arithmetic uses the supplied regulation-minutes equations only when period/clock data supports the elapsed and remaining time. Guard zero elapsed time, completion and overtime; do not treat overtime minutes as regulation. Separate points needed to reach the original total from actual pace and from any live adjusted model. Any live adjusted estimate must be separately named, versioned and empirically validated.

Capture only genuinely observed provider records. Pregame forecasts are locked before start and never overwritten. A missing original forecast, unlicensed source, missing stat, unresolved game state or stale feed must remain unavailable rather than falling back to synthetic/demo values. Provider polling is centralized, cache-aware and bounded by provider call intervals/quotas. Snapshot persistence is idempotent by game, model version, checkpoint and source event.

## Data/provider constraints
Official SportsDataIO documentation advertises live NCAA men's basketball scores/state and live box-score endpoints, as well as live schedules/scores and play-by-play for supported leagues; the exact feed access, clock fields, frequency, rate limits and data rights depend on the licensed subscription. The current SportsDataIO key is not sufficient proof of authorization. Until the owner confirms personal versus commercial use and an authorized live-data plan is configured, the adapter must remain disabled for actual live data. Do not purchase anything. Unsupported sports or endpoints return explicit unavailability.

The managed database feature is already enabled. Add only new tables/indexes through versioned migrations. The same managed database is shared by development and publication, so do not seed synthetic records or modify/delete existing user data. Do not publish unless separately requested.

## Product design
Reuse the existing monochrome scouting-ledger visual system: high contrast, tabular numeric alignment, explicit source/time labels, semantically restrained colors, accessible contrast and responsive layouts for desktop, Chromebook and Android. Keep metric names and whether each item is offensive, defensive or possession-related visible. Mobile matrices can expand rows or scroll with sticky metric labels. Charts must display actual stored observations only and distinguish actual progression, expected progression and projections.

Primary navigation: Game Day, Pregame Analysis, Live Intelligence, Historical Validation and Formula Lab. Game Day has Live Now, Upcoming Games and Final Results. A game opens a detail view with supported box score and play-by-play. The game list prioritizes NCAA men's basketball, with the other specified sports available as distinct scopes.

## Project structure and responsibilities
- `src/`: current Node.js 20+ dependency-free HTTP application, authoritative model, provider adapters, game-day service, storage, API and versioned migrations.
- `public/`: current vanilla-JavaScript PWA shell, responsive dashboard, UI assets, manifest and route manifest.
- `test/`: Node test-runner coverage for current calculation engines plus new game-day, persistence and historical-evaluation behavior.
- `docs/`: operator setup, provider scope/licensing notes, migration/schema documentation and final implementation report.

## Delivery boundaries
Preserve all existing automated checks and add focused tests for all implemented behaviors. Work in tested slices. The first slice delivers a functional Game Day shell/API with honest unavailable states and the provider/license boundary; later slices add real-data feed access only after required authorization, durable snapshots/forecasts, live intelligence and historical/formula labs. Do not claim full production readiness, live scores, validated prediction accuracy, completed provider coverage or publication until directly verified. Report files changed, implemented features/formulas, tests, provider requirements and unresolved limitations.
