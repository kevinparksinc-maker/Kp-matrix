import test from 'node:test';
import assert from 'node:assert/strict';
import { liveIntelligence, elapsedRegulationMinutes, basketballCheckpoint, evaluateForecasts, normalizeExperimentalFeatures, pointsPerMinute, evaluateOverUnder } from '../src/gameday/calculations.js';
import { getGameDay, gameDayStatus, matchForecastProjection } from '../src/gameday/service.js';
import { dateOnlyInTimeZone } from '../src/providers/cfbd.js';

const game = (overrides = {}) => ({ sport: 'basketball', status: 'live', period: 1, clockSeconds: 600,
  homeTeam: { score: 30 }, awayTeam: { score: 25 }, ...overrides });

test('Game Day rejects impossible calendar dates before cache or provider access', async () => {
  await assert.rejects(getGameDay('basketball', '2026-02-30'), { status: 400 });
});

test('Game Day status distinguishes supported capabilities from live features currently available', () => {
  const status = gameDayStatus({});
  assert.equal(status.capabilities.scores, true);
  assert.equal(status.features.scores, false);
  assert.equal(status.features.boxScores, false);
  assert.equal(status.features.liveAuthorized, false);
});

test('schedule date filtering uses the user timezone instead of UTC calendar dates', () => {
  assert.equal(dateOnlyInTimeZone('2026-12-01T00:00:00.000Z', 'America/Los_Angeles'), '2026-11-30');
  assert.equal(dateOnlyInTimeZone('2026-12-01T00:00:00.000Z', 'America/New_York'), '2026-11-30');
  assert.equal(dateOnlyInTimeZone('2026-12-01T00:00:00.000Z', 'UTC'), '2026-12-01');
});

test('forecast projection maps provider team IDs even when team names are aliases', () => {
  const game = { homeTeam: { id: '101', name: 'Home Alias' }, awayTeam: { id: '202', name: 'Road Alias' } };
  const calculation = { teams: { A: { id: '202', name: 'Different Road Name' }, B: { id: '101', name: 'Different Home Name' } }, windows: { season: { projection: { A: 91, B: 84 } } } };
  assert.deepEqual(matchForecastProjection(game, calculation), { homeScore: 84, awayScore: 91 });
});


test('team points-per-minute uses each team score divided by elapsed regulation minutes', () => {
  assert.equal(pointsPerMinute(30, 10), 3);
  assert.equal(pointsPerMinute(25, 10), 2.5);
  assert.equal(pointsPerMinute(55, 10), 5.5);
  assert.equal(pointsPerMinute(0, 10), 0);
  assert.equal(pointsPerMinute(30, 0), null);
  assert.equal(pointsPerMinute(null, 10), null);
  assert.equal(pointsPerMinute(30, null), null);
});

test('Over/Under calculation uses the same separate team PPM formula', () => {
  const result = evaluateOverUnder({ homeScore: 30, awayScore: 25, elapsedMinutes: 10, regulationMinutes: 40, line: 220, status: 'live' });
  assert.equal(result.homePPM, 3);
  assert.equal(result.awayPPM, 2.5);
  assert.equal(result.currentPPM, 5.5);
});

test('live intelligence exposes separate home, away and combined team scoring rates', () => {
  const result = liveIntelligence({ game: game(), pregame: { homeScore: 75, awayScore: 70 } });
  assert.deepEqual(result.teamPointsPerMinute, { home: 3, away: 2.5, combined: 5.5 });
});

test('team points-per-minute is suppressed during overtime', () => {
  const result = liveIntelligence({ game: game({ period: 3, clockSeconds: 240, homeTeam: { score: 80 }, awayTeam: { score: 80 } }), pregame: null });
  assert.deepEqual(result.teamPointsPerMinute, { home: null, away: null, combined: null });
});

test('basketball live pace uses regulation minutes, actual score and separate required remaining pace', () => {
  const result = liveIntelligence({ game: game(), pregame: { homeScore: 75, awayScore: 70 } });
  assert.equal(result.elapsedRegulationMinutes, 10);
  assert.equal(result.remainingRegulationMinutes, 30);
  assert.equal(result.actualScoringPace, 5.5);
  assert.equal(result.pregameProjectedScoringPace, 3.625);
  assert.equal(result.pointsRemainingToPregameTotal, 90);
  assert.equal(result.requiredRemainingPace, 3);
  assert.equal(result.projectedFinal.home, 120);
  assert.equal(result.projectedFinal.away, 100);
  assert.equal(result.projectedFinal.total, 220);
  assert.equal(result.projectionType, 'simple_regulation_pace_extrapolation');
});

test('zero elapsed time abstains from per-minute projections and required pace', () => {
  const result = liveIntelligence({ game: game({ clockSeconds: 1200, homeTeam: { score: 0 }, awayTeam: { score: 0 } }), pregame: { homeScore: 70, awayScore: 70 } });
  assert.equal(result.elapsedRegulationMinutes, 0);
  assert.equal(result.actualScoringPace, null);
  assert.equal(result.projectedFinal.home, null);
  assert.equal(result.requiredRemainingPace, 3.5);
});

test('overtime suppresses regulation-only pace formulas', () => {
  const result = liveIntelligence({ game: game({ period: 3, clockSeconds: 240, homeTeam: { score: 80 }, awayTeam: { score: 80 } }), pregame: { homeScore: 75, awayScore: 75 } });
  assert.equal(result.elapsedRegulationMinutes, 40);
  assert.equal(result.remainingRegulationMinutes, 0);
  assert.equal(result.actualScoringPace, null);
  assert.equal(result.projectedFinal.home, null);
  assert.equal(result.requiredRemainingPace, null);
  assert.equal(result.projectionType, 'regulation_pace_projection_unavailable_during_overtime');
});

test('explicit overtime status suppresses regulation pace when the provider omits period', () => {
  const result = liveIntelligence({ game: game({ period: null, clockSeconds: null, statusText: 'Overtime', homeTeam: { score: 80 }, awayTeam: { score: 80 } }), pregame: { homeScore: 75, awayScore: 75 } });
  assert.equal(result.actualScoringPace, null);
  assert.equal(result.projectedFinal.total, null);
  assert.equal(result.requiredRemainingPace, null);
  assert.equal(result.projectionType, 'regulation_pace_projection_unavailable_during_overtime');
});

test('final games show actual results instead of extrapolating and have no remaining pace', () => {
  const result = liveIntelligence({ game: game({ status: 'final', period: 2, clockSeconds: 0, homeTeam: { score: 82 }, awayTeam: { score: 79 } }), pregame: { homeScore: 75, awayScore: 70 } });
  assert.equal(result.elapsedRegulationMinutes, 40);
  assert.equal(result.projectedFinal.home, 82);
  assert.equal(result.projectedFinal.total, 161);
  assert.equal(result.requiredRemainingPace, null);
  assert.equal(result.projectionType, 'completed_actual_score');
});

test('missing clock/score data stays missing rather than becoming zero', () => {
  const result = liveIntelligence({ game: game({ clockSeconds: null, homeTeam: { score: null } }), pregame: null });
  assert.equal(result.elapsedRegulationMinutes, null);
  assert.equal(result.actual.home, null);
  assert.equal(result.projectedFinal.total, null);
});

test('basketball snapshots use distinct half and five-minute checkpoint keys', () => {
  assert.deepEqual(basketballCheckpoint(game({ clockSeconds: 900 })), { key: 'reg-5-minutes', targetElapsedMinutes: 5, observedElapsedMinutes: 5 });
  const halftime = game({ statusDetail: 'Halftime', period: 2, clockSeconds: 0 });
  assert.equal(elapsedRegulationMinutes(halftime), 20);
  assert.equal(basketballCheckpoint(halftime).key, 'halftime');
  assert.equal(basketballCheckpoint(game({ status: 'final', period: 2 })).key, 'end-regulation');
  assert.equal(basketballCheckpoint(game({ status: 'final', period: 3 })), null);
  assert.equal(basketballCheckpoint({ sport: 'football', status: 'live', period: 1, clockSeconds: 500 }), null);
});

test('history evaluation reports accuracy, MAE, directional bias and categories over settled fixtures', () => {
  const rows = [{ sport: 'basketball', conference: 'A', matchupCategory: 'conference', prediction: { homeScore: 80, awayScore: 70 }, actual: { homeScore: 78, awayScore: 74 } },
    { sport: 'basketball', conference: 'B', matchupCategory: 'nonconference', prediction: { homeScore: 60, awayScore: 70 }, actual: { homeScore: 65, awayScore: 75 } }];
  const result = evaluateForecasts(rows, 10);
  assert.equal(result.settledGames, 2);
  assert.equal(result.correctWinners, 2);
  assert.equal(result.winnerAccuracy, 1);
  assert.equal(result.meanAbsoluteScoreError, 4);
  assert.equal(result.marginMAE, 3);
  assert.equal(result.totalMAE, 6);
  assert.equal(result.marginDirectionalBias, 3);
  assert.equal(result.byConference.A.sampleSize, 1);
});

test('history evaluation accepts only the requested supported windows', () => {
  assert.throws(() => evaluateForecasts([], 25), /10, 50, 100, 500, or 1,000/);
});

test('experimental variables require verified historical standardization and normalized weights', () => {
  const result = normalizeExperimentalFeatures({ possessions: { enabled: true, weight: 2 }, rest: { enabled: true, weight: -1 } }, {
    possessions: { mean: 70, stddev: 5 }, rest: { mean: 2, stddev: 1 }
  });
  assert.equal(result.coefficients.possessions, 2 / 3);
  assert.equal(result.coefficients.rest, -1 / 3);
  assert.throws(() => normalizeExperimentalFeatures({ possessions: { enabled: true, weight: 1 } }, {}), /reference distribution is missing/);
});
