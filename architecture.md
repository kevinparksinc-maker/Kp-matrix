# Raw Numbers architecture

## Existing system

Raw Numbers is a Node.js ES-module HTTP server with vanilla HTML/CSS/JavaScript frontend, managed MySQL persistence, public ESPN fallback feeds, optional licensed provider feeds, Gemini reasoning, evidence packets, a relational opposing-stat-50-50-v1 matrix, reconstruction, and Monte Carlo simulation.

## Positional intelligence extension

`src/intelligence/positional-matchup.js` is a pure, side-effect-free analysis module. It consumes the already retrieved completed team-game records and returns a separate `positionalMatchupIntelligence` object. `src/matchup.js` attaches this object to each research window after computing the existing baseline and projections. No existing calculation is imported into or changed by the scoring logic.

The engine uses normalized pairwise comparisons, excludes missing values, reports observation coverage, confidence, completeness, explanations, and limitations. The current provider payload has no dependable player participation schema, so player-level claims are explicitly unavailable. Team-game aggregate proxies are labeled contextual only.

The frontend renders the object in a dedicated result panel. Existing result tables, AI reports, SOS/OSOS/DSOS, simulation output, Game Day, and persistence remain separate.

## Design direction

- Design movement: editorial sports research desk.
- Core principles: evidence first, side-by-side comparison, additive context, mobile clarity.
- Color philosophy: the existing blue/white analytical palette stays intact; green and amber identify contextual advantage and uncertainty, never certainty.
- Layout paradigm: a flowing research brief with compact matchup cards followed by drill-down tables.
- Brand essence: a transparent sports intelligence desk for users who want the math and the evidence.
