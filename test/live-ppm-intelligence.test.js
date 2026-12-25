import test from "node:test";
import assert from "node:assert/strict";
import { buildTeamPpmIntelligence } from "../src/gameday/calculations.js";

test("calculates separate team PPM and combined PPM from game-clock minutes", () => {
  const result = buildTeamPpmIntelligence({
    homeScore: 84, awayScore: 80, elapsedMinutes: 10,
    snapshots: [{ elapsedMinutes: 5, homeScore: 40, awayScore: 36 }]
  });
  assert.equal(result.fullGame.home, 8.4);
  assert.equal(result.fullGame.away, 8);
  assert.equal(result.fullGame.combined, 16.4);
});

test("uses observed rolling windows and does not relabel a five-minute interval as two or three minutes", () => {
  const result = buildTeamPpmIntelligence({
    homeScore: 84, awayScore: 80, elapsedMinutes: 10,
    snapshots: [{ elapsedMinutes: 5, homeScore: 40, awayScore: 36 }]
  });
  assert.equal(result.rolling[5].home, 8.8);
  assert.equal(result.rolling[5].away, 8.8);
  assert.equal(result.rolling[5].combined, 17.6);
  assert.equal(result.rolling[5].observedMinutes, 5);
  assert.equal(result.rolling[2].home, null);
  assert.equal(result.rolling[3].away, null);
});

test("measures deficit closure only when the same team remains behind", () => {
  const result = buildTeamPpmIntelligence({
    homeScore: 84, awayScore: 80, elapsedMinutes: 10, remainingMinutes: 6,
    snapshots: [{ elapsedMinutes: 5, homeScore: 80, awayScore: 72 }]
  });
  assert.equal(result.deficitClosure.trailingTeam, "away");
  assert.equal(result.deficitClosure.deficit, 4);
  assert.equal(result.deficitClosure.pointsPerMinute, 0.8);
  assert.equal(result.deficitClosure.estimatedMinutesToTie, 5);
  assert.equal(result.deficitClosure.status, "closing_at_observed_rate");
});

test("does not turn missing scores into zero-point observations", () => {
  const result = buildTeamPpmIntelligence({
    homeScore: null, awayScore: 12, elapsedMinutes: 5,
    snapshots: [{ elapsedMinutes: 2, homeScore: null, awayScore: 5 }]
  });
  assert.equal(result.fullGame.home, null);
  assert.equal(result.fullGame.away, null);
  assert.equal(result.snapshotCount, 0);
  assert.equal(result.deficitClosure.status, "unavailable");
});
