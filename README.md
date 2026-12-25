# RAW NUMBERS Matrix

RAW NUMBERS is a Node.js sports-intelligence application with a browser dashboard, transparent matchup calculations, Gemini reasoning, evidence/provenance packets, Monte Carlo Simulation Lab, Game Day, Over/Under analysis, durable MySQL/SQLite persistence, and an additive positional matchup intelligence layer.

This repository is the complete current source export of the working Manus application. It is not a documentation-only handoff.

## Current capability coverage

| Area | Current status | Source boundary |
| --- | --- | --- |
| NCAA FBS football team matchup matrix | Implemented | CFBD when configured, ESPN public fallback for schedule/team data |
| NCAA Division I men's basketball matchup matrix | Implemented | CBBD when configured, ESPN public fallback for schedule/team data |
| NBA Game Day, box scores, lines, injuries, Over/Under | Implemented | ESPN public data and persisted box scores |
| NCAA women's basketball, EuroLeague, EuroCup, KBL, B.League box-score and Over/Under support | Implemented in the league-specific Stage 2 paths | Official public league adapters; coverage varies by endpoint |
| NFL and NHL Game Day scoreboard pathways | Implemented where the configured provider or public scoreboard supplies the event | Detailed licensed provider features require authorization |
| Positional matchup intelligence | Implemented as an additive football context layer | Team-game aggregate proxies are scored; player participation/coverage data remain explicitly unavailable when not supplied |
| Loss-pattern and shared-opponent analysis | Implemented as an additive matchup evidence layer | Compares each team's losses with its wins and surfaces shared-opponent margins; raw comparisons are not schedule-adjusted |
| Game-total PPM scenario ladder | Implemented in the Over/Under Hub | Required combined points/minute and 3.0 / 3.5 / 4.0 / 4.5 PPM total projections for 40-minute and 48-minute games |
| Tennis matchup matrix | **Not implemented in this source version** | No tennis provider, schema, sport-specific metrics, or calculation route is included; do not enable it by assuming football/basketball formulas apply |

The main opposing-stat-50-50 baseline remains separate from reconstruction, SOS/OSOS/DSOS, simulations, Gemini reasoning, positional context, and loss-pattern evidence. The Over/Under Hub includes a transparent game-total PPM ladder; these scenarios are descriptive pace calculations, not calibrated probabilities. Missing data remains unavailable rather than being converted to zero or invented.

## Requirements

- Node.js 22 or newer. Node 22 is required by the deployed Docker image because the project uses the built-in `node:sqlite` runtime path.
- npm.
- Optional provider credentials for richer data. The public ESPN paths can serve supported scoreboard and selected data flows without a SportsDataIO key.
- MySQL is recommended for durable deployment. SQLite is available for local/test fallback paths.

## Local setup

```bash
cp .env.example .env
npm install --legacy-peer-deps
npm test
npm run lint
npm start
```

The application listens on `PORT` or port `3000` by default. Open `http://localhost:3000`.

For a production-style container build:

```bash
docker build -t raw-numbers .
docker run --rm -p 3000:3000 --env-file .env raw-numbers
```

The Dockerfile installs production dependencies with the same legacy peer-resolution requirement and starts `npm start`.

## Environment and secrets

Use `.env.example` as the variable inventory. Never commit `.env`, provider keys, Gemini keys, access tokens, database passwords, or private URLs. The server accepts the existing Gemini naming conventions used by the deployed project, including `AI_API_KEY` and `GEMINI_API_KEY`; Analyst Chat supports both aliases.

Important variables include `AI_API_KEY` or `GEMINI_API_KEY`, `AI_MODEL`/`GEMINI_MODEL`, `AI_BASE_URL` when using a compatible endpoint, `AI_ALLOW_PUBLIC` or `AI_ACCESS_TOKEN`, `CFBD_API_KEY`, `SPORTSDATAIO_API_KEY` with its explicit authorization flags, and `DATABASE_URL`. Credentials are read server-side only and are never emitted to browser bundles.

## Verification and maintenance

Run the complete suite with `npm test`. Run syntax verification with `npm run lint`. The tests cover the baseline matrix, normalized/population engine, matchup calculations, SOS/OSOS/DSOS, Gemini/evidence validation, Monte Carlo transparency, Game Day and persistence, ESPN public feeds, Over/Under, Analyst Chat, and positional matchup intelligence.

Database migrations live in `db/migrations/`. The server entry point is `src/server.js`. The main calculation path is `src/matchup.js`; providers are under `src/providers/`; frontend assets are under `public/`; domain engines are under `src/engine/`, `src/intelligence/`, `src/boxscores/`, and `src/gameday/`.

Do not change the `opposing-stat-50-50-v1` formula or treat it as a calibrated probability model without a separately versioned, validated change. New analytical layers must remain additive and must disclose source, sample window, completeness, and limitations.

## Important source and data limitations

SportsDataIO live features require an authorized licensed credential and explicit configuration. The ESPN public scoreboard path is a separate public-feed fallback and does not prove detailed live-stat coverage. Provider quotas, endpoint availability, missing fields, and league-specific coverage can reduce available metrics.

The positional engine currently receives team-game aggregates. It cannot claim an individual quarterback, running back, receiver, defender, offensive-line assignment, snap share, route, coverage, or pressure matchup unless a provider supplies those fields. Tennis requires a dedicated provider and sport-specific model before it can be added safely.

## Repository contents

The export includes the working frontend and backend, `Dockerfile`, `package.json`, `package-lock.json`, `.env.example`, `app.config.ts`, migrations, public assets, source modules, tests, scripts, examples, architecture and requirements records, and historical implementation notes. `node_modules`, local runtime data, `.env` files, credentials, and generated private artifacts are intentionally excluded.
