import test from "node:test";
import assert from "node:assert/strict";
import { buildGameIntelligence } from "../src/intelligence/game-intelligence.js";

const mc = {
  status: "available", trials: 100,
  coverage: { A: 12, B: 11 },
  scoreA: { mean: 88 }, scoreB: { mean: 82 },
  margin: { mean: 6 },
  total: { mean: 170, p10: 150, p90: 190 },
  jointOutcomes: [
    { total: 170, margin: 2, count: 20 },
    { total: 180, margin: 5, count: 30 },
    { total: 160, margin: -8, count: 25 },
    { total: 150, margin: -15, count: 15 },
    { total: 170, margin: 0, count: 10 }
  ],
  segments: Array.from({ length: 10 }, (_, i) => ({ A: 8, B: 7 }))
};

test("builds score, margin bands, totals and regulation-half summaries", () => {
  const result = buildGameIntelligence(mc, { totalLine: 165.5 });
  assert.equal(result.status, "available");
  assert.equal(result.score.teamA, 88);
  assert.equal(result.marginBands.find(x => x.band === "1–3").teamAPct, 20);
  assert.equal(result.marginBands.find(x => x.band === "4–6").teamAPct, 30);
  assert.equal(result.tiePct, 10);
  assert.equal(result.total.overPct, 60);
  assert.equal(result.total.underPct, 40);
  assert.deepEqual(result.halves.first, { teamA: 40, teamB: 35, total: 75 });
  assert.deepEqual(result.halves.second, { teamA: 40, teamB: 35, total: 75 });
});

test("refuses incomplete distributions instead of manufacturing probabilities", () => {
  const result = buildGameIntelligence({ ...mc, jointOutcomes: [{ total: 170, margin: 1, count: 50 }] });
  assert.equal(result.status, "insufficient_data");
  assert.match(result.reason, /incomplete/);
});

test("flags sparse historical samples", () => {
  const result = buildGameIntelligence({ ...mc, coverage: { A: 4, B: 11 } });
  assert.equal(result.dataQuality, "limited_sample");
  assert.ok(result.warnings.some(w => w.includes("Fewer than ten")));
});

test("works without a sportsbook total line", () => {
  const result = buildGameIntelligence(mc);
  assert.equal(result.total.projected, 170);
  assert.equal(result.total.overPct, null);
  assert.equal(result.total.underPct, null);
});
