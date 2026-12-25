import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { compareTeamGames } from '../src/matchup.js';
import { selectComparable } from '../src/behavior.js';
import { liveIntelligence, scoringTrend, evaluateForecasts, liveCheckpoint } from '../src/gameday/calculations.js';
import { normalizeEspnBasketballStats, normalizeEspnFootballStats } from '../src/providers/espn.js';
import {
  ensureGameDaySchema,
  closeGameDayStore,
  storageBackend,
  saveGames,
  lockPrediction,
  predictionForGame,
  saveSnapshot,
  snapshotsForGame,
  settleFinal,
  validationRows,
  createExperiment,
  getExperimentById,
  recordExperimentEvaluation,
  listExperiments
} from '../src/gameday/store.js';

function makeBballGame(id, dayOffset, pts, oppPts, { orb = 10, oppTo = 14, to = 12, turnoverPts = 16, fbp = 11, pip = 34, opponentRank = 50 } = {}) {
  return {
    gameId: id,
    date: `2026-11-${String(10 + dayOffset).padStart(2, '0')}T20:00:00Z`,
    status: 'completed',
    opponentRank,
    points: pts,
    opponentPoints: oppPts,
    stats: {
      fieldGoals: { made: 28, attempted: 60 },
      twoPointFieldGoals: { made: 20, attempted: 38 },
      threePointFieldGoals: { made: 8, attempted: 22 },
      freeThrows: { made: 16, attempted: 20 },
      rebounds: { offensive: orb, defensive: 24, total: orb + 24 },
      assists: 15,
      turnovers: { total: to },
      steals: 7,
      blocks: 3,
      fouls: { total: 16 },
      pointsOffTurnovers: turnoverPts,
      fastBreakPoints: fbp,
      pointsInPaint: pip,
      possessions: 71.5
    },
    againstStats: {
      fieldGoals: { made: 25, attempted: 58 },
      twoPointFieldGoals: { made: 18, attempted: 36 },
      threePointFieldGoals: { made: 7, attempted: 22 },
      freeThrows: { made: 13, attempted: 18 },
      rebounds: { offensive: 9, defensive: 22, total: 31 },
      assists: 12,
      turnovers: { total: oppTo },
      steals: 6,
      blocks: 2,
      fouls: { total: 19 },
      pointsOffTurnovers: 12,
      fastBreakPoints: 8,
      pointsInPaint: 28,
      possessions: 70.5
    }
  };
}

test('v0.8 matrix preserves two-way 50/50 baseline, exact makes/attempts, new rows, and all windows', () => {
  const gamesA = Array.from({ length: 6 }, (_, i) => makeBballGame(`a${i}`, i, 80, 70, { orb: 12, oppTo: 15, turnoverPts: 18 }));
  const gamesB = Array.from({ length: 6 }, (_, i) => makeBballGame(`b${i}`, i, 76, 74, { orb: 8, oppTo: 11, turnoverPts: 12 }));
  const result = compareTeamGames({
    sport: 'basketball',
    teamA: { provider: 'ESPN Public Data', league: 'D-I', season: '2027', teamId: '1', teamName: 'Alpha', games: gamesA },
    teamB: { provider: 'ESPN Public Data', league: 'D-I', season: '2027', teamId: '2', teamName: 'Beta', games: gamesB },
    retrievedAt: '2026-12-20T00:00:00Z'
  });

  // All 3 windows
  assert.equal(result.windows.season.gameCounts.A, 6);
  assert.equal(result.windows.last5.gameCounts.A, 5);
  assert.equal(result.windows.last3.gameCounts.A, 3);

  // Two-way 50/50 baseline: A = (80 + 74) / 2 = 77; B = (76 + 70) / 2 = 73
  assert.equal(result.windows.season.midpointBaseline.A, 77);
  assert.equal(result.windows.season.midpointBaseline.B, 73);
  assert.equal(result.windows.season.midpointBaseline.margin, 4);
  assert.equal(result.windows.season.midpointBaseline.total, 150);

  // Makes & attempts preserved explicitly
  const keys = new Set(result.windows.season.rows.map(r => r.key));
  for (const requiredKey of [
    'fieldGoalsMade', 'fieldGoalsAttempted',
    'twoPointMade', 'twoPointAttempted',
    'threePointMade', 'threePointAttempted',
    'freeThrowsMade', 'freeThrowsAttempted',
    'offensiveRebounds', 'defensiveRebounds',
    'assists', 'turnovers', 'fouls',
    'pointsOffTurnovers', 'fastBreakPoints', 'pointsInPaint',
    'extraScoringOpportunities'
  ]) {
    assert.ok(keys.has(requiredKey), `missing matrix row: ${requiredKey}`);
  }

  const extra = result.windows.season.rows.find(r => r.key === 'extraScoringOpportunities');
  // A offensive extra opp = 12 (ORB) + 15 (opp TO) = 27
  assert.equal(extra.offenseA, 27);
  // Missing stat stays null, never converted to zero
  gamesA[0].stats.pointsOffTurnovers = null;
  gamesA.forEach(g => { g.stats.fastBreakPoints = null; });
  const partial = compareTeamGames({
    sport: 'basketball',
    teamA: { provider: 'ESPN Public Data', league: 'D-I', season: '2027', teamId: '1', teamName: 'Alpha', games: gamesA },
    teamB: { provider: 'ESPN Public Data', league: 'D-I', season: '2027', teamId: '2', teamName: 'Beta', games: gamesB },
    retrievedAt: '2026-12-20T00:00:00Z'
  });
  const fbpRow = partial.windows.season.rows.find(r => r.key === 'fastBreakPoints');
  assert.equal(fbpRow.offenseA, null);
  assert.equal(fbpRow.projectionA, null);
  assert.equal(fbpRow.coverage.offA, 0);
});

test('v0.8 comparable-team selection ranks by nearest national rank context', () => {
  const games = [
    makeBballGame('g1', 1, 70, 68, { opponentRank: 100 }),
    makeBballGame('g2', 2, 70, 68, { opponentRank: 15 }),
    makeBballGame('g3', 3, 70, 68, { opponentRank: 18 }),
    makeBballGame('g4', 4, 70, 68, { opponentRank: null })
  ];
  const selected = selectComparable(games, 16, 2);
  assert.deepEqual(selected.map(g => g.gameId), ['g2', 'g3']);
});

test('v0.8 ESPN box-score normalizers preserve exact makes/attempts and derive 2PT accurately', () => {
  const stats = normalizeEspnBasketballStats([
    { name: 'fieldGoalsMade-fieldGoalsAttempted', displayValue: '23-62' },
    { name: 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', displayValue: '6-23' },
    { name: 'freeThrowsMade-freeThrowsAttempted', displayValue: '11-15' },
    { name: 'offensiveRebounds', displayValue: '12' },
    { name: 'defensiveRebounds', displayValue: '19' },
    { name: 'assists', displayValue: '10' },
    { name: 'totalTurnovers', displayValue: '17' },
    { name: 'turnoverPoints', displayValue: '13' },
    { name: 'fastBreakPoints', displayValue: '5' },
    { name: 'pointsInPaint', displayValue: '30' },
    { name: 'fouls', displayValue: '17' }
  ], [{ name: 'defensiveRebounds', displayValue: '25' }]);

  assert.equal(stats.fieldGoals.made, 23);
  assert.equal(stats.fieldGoals.attempted, 62);
  assert.equal(stats.threePointFieldGoals.made, 6);
  assert.equal(stats.threePointFieldGoals.attempted, 23);
  assert.equal(stats.twoPointFieldGoals.made, 17);
  assert.equal(stats.twoPointFieldGoals.attempted, 39);
  assert.equal(stats.freeThrows.made, 11);
  assert.equal(stats.freeThrows.attempted, 15);
  assert.equal(stats.pointsOffTurnovers, 13);
  assert.equal(stats.fastBreakPoints, 5);
  assert.equal(stats.pointsInPaint, 30);
  // Possessions ≈ 62 - 12 + 17 + 0.475 * 15 = 74.125 -> 74.13
  assert.equal(stats.possessions, 74.13);

  const fb = normalizeEspnFootballStats([
    { name: 'netPassingYards', displayValue: '245' },
    { name: 'rushingYards', displayValue: '160' },
    { name: 'totalYards', displayValue: '405' },
    { name: 'thirdDownEff', displayValue: '6-12' },
    { name: 'turnovers', displayValue: '1' }
  ]);
  assert.equal(fb.netpassingyards, 245);
  assert.equal(fb.rushingyards, 160);
  assert.equal(fb.sacks, null); // missing stays null
});

test('v0.8 Live Intelligence calculates Over/Under line gap, required PPM, and requires 3 snapshots for acceleration', () => {
  const game = {
    sport: 'basketball',
    status: 'live',
    period: 1,
    clockSeconds: 600, // 10 min elapsed, 30 min remaining
    homeTeam: { score: 24 },
    awayTeam: { score: 21 },
    retrievedAt: '2026-12-23T01:00:00Z'
  };
  const oneSnap = [{ elapsedMinutes: 10, combinedScore: 45 }];
  const intel1 = liveIntelligence({ game, pregame: null, snapshots: oneSnap, sportsbookLine: 150 });
  assert.equal(intel1.actualScoringPace, 4.5);
  assert.equal(intel1.sportsbookLine, 150);
  assert.equal(intel1.pointsRemainingToLine, 105);
  assert.equal(intel1.requiredRemainingPaceForLine, 3.5); // 105 / 30
  assert.equal(intel1.projectedFinal.total, 180); // 4.5 * 40
  assert.equal(intel1.projectionDiffFromLine, 30); // 180 - 150
  assert.equal(intel1.statisticallyAdjustedProjection, null);
  assert.equal(intel1.scoringTrend.direction, null);

  // Three snapshots showing clear acceleration (2.0 ppm -> 4.0 ppm)
  const threeSnaps = [
    { elapsedMinutes: 5, combinedScore: 10 },
    { elapsedMinutes: 10, combinedScore: 20 },
    { elapsedMinutes: 15, combinedScore: 40 }
  ];
  const trend = scoringTrend(threeSnaps);
  assert.equal(trend.direction, 'accelerating');
  assert.equal(trend.latestRate, 4);
  assert.equal(trend.previousRate, 2);
  assert.equal(trend.rateChange, 2);

  // Multi-sport checkpoint
  assert.equal(liveCheckpoint({ sport: 'nba', status: 'live', period: 2, clockSeconds: 300 }).key, 'reg-18-minutes');
  assert.equal(liveCheckpoint({ sport: 'nhl', status: 'final', period: 3, clockSeconds: 0 }).key, 'final-score');
});

test('v0.8 durable SQLite store enforces snapshot persistence, immutable pregame forecasts, final settlement, and isolated experiments', async t => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevSqlite = process.env.SQLITE_DB_PATH;
  const tmpDir = path.join(os.tmpdir(), `rn-v08-test-${Date.now()}`);
  const dbFile = path.join(tmpDir, 'test.sqlite');
  delete process.env.DATABASE_URL;
  process.env.SQLITE_DB_PATH = dbFile;

  t.after(async () => {
    await closeGameDayStore();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDbUrl;
    if (prevSqlite === undefined) delete process.env.SQLITE_DB_PATH; else process.env.SQLITE_DB_PATH = prevSqlite;
    await rm(tmpDir, { recursive: true, force: true });
  });

  await ensureGameDaySchema();
  assert.equal(storageBackend(), 'sqlite');

  const futureStart = '2026-12-25T20:00:00.000Z';
  const beforeStart = new Date('2026-12-24T12:00:00.000Z');
  const afterStart = new Date('2026-12-25T21:00:00.000Z');
  const game = {
    provider: 'ESPN Public Scoreboard',
    id: '900001',
    sport: 'basketball',
    league: 'NCAA Basketball · D-I Men',
    requestedDate: '2026-12-25',
    startsAt: futureStart,
    status: 'upcoming',
    homeTeam: { id: '30', name: 'USC Trojans', score: null },
    awayTeam: { id: '12', name: 'Arizona Wildcats', score: null },
    retrievedAt: beforeStart.toISOString()
  };

  await saveGames([game]);

  // Reject locking after start time
  await assert.rejects(() => lockPrediction({
    game,
    modelVersion: 'opposing-stat-50-50-v1',
    prediction: { homeScore: 78, awayScore: 74, method: '50/50 baseline' },
    now: afterStart
  }), { status: 409 });

  // Lock immutable forecast before start
  const locked = await lockPrediction({
    game,
    modelVersion: 'opposing-stat-50-50-v1',
    prediction: { homeScore: 78, awayScore: 74, method: '50/50 baseline', window: 'season' },
    now: beforeStart
  });
  assert.equal(locked.prediction.homeScore, 78);
  assert.equal(locked.prediction.awayScore, 74);

  // Reject overwriting the locked forecast
  await assert.rejects(() => lockPrediction({
    game,
    modelVersion: 'opposing-stat-50-50-v1',
    prediction: { homeScore: 99, awayScore: 50, method: 'attempt overwrite' },
    now: beforeStart
  }), { status: 409 });

  // Persist live snapshots across game progression
  const snap1 = await saveSnapshot({
    game: { ...game, status: 'live', period: 1, clockSeconds: 900, homeTeam: { id: '30', name: 'USC Trojans', score: 12 }, awayTeam: { id: '12', name: 'Arizona Wildcats', score: 10 } },
    checkpoint: { key: 'reg-5-minutes', targetElapsedMinutes: 5, observedElapsedMinutes: 5 }
  });
  const snap2 = await saveSnapshot({
    game: { ...game, status: 'live', period: 1, clockSeconds: 600, homeTeam: { id: '30', name: 'USC Trojans', score: 26 }, awayTeam: { id: '12', name: 'Arizona Wildcats', score: 20 } },
    checkpoint: { key: 'reg-10-minutes', targetElapsedMinutes: 10, observedElapsedMinutes: 10 }
  });
  assert.equal(snap1.saved, true);
  assert.equal(snap2.saved, true);

  // Verify snapshots persist cleanly
  const snaps = await snapshotsForGame('ESPN Public Scoreboard', '900001');
  assert.equal(snaps.length, 2);
  assert.equal(snaps[0].combinedScore, 22);
  assert.equal(snaps[1].combinedScore, 46);

  // Settle verified final score — original forecast must remain unchanged!
  const finalGame = {
    ...game,
    status: 'final',
    period: 2,
    clockSeconds: 0,
    homeTeam: { id: '30', name: 'USC Trojans', score: 80 },
    awayTeam: { id: '12', name: 'Arizona Wildcats', score: 72 }
  };
  const settled = await settleFinal(finalGame, new Date('2026-12-25T22:30:00.000Z'));
  assert.equal(settled.settled, true);
  assert.equal(settled.newlySettled, 1);

  const original = await predictionForGame('ESPN Public Scoreboard', '900001');
  assert.equal(original.homeScore, 78);
  assert.equal(original.awayScore, 74);

  const valRows = await validationRows({ sport: 'basketball', limit: 10 });
  assert.equal(valRows.length, 1);
  assert.equal(valRows[0].modelVersion, 'opposing-stat-50-50-v1');
  assert.equal(valRows[0].window, 'season');
  const report = evaluateForecasts(valRows, 10);
  assert.equal(report.settledGames, 1);
  assert.equal(report.winnerAccuracy, 1);
  assert.equal(report.meanAbsoluteScoreError, 2); // (|78-80| + |74-72|) / 2 = 2
  assert.equal(report.totalMAE, 0); // 152 vs 152

  // Formula Lab isolated experiment persistence & evaluation
  const exp = await createExperiment({
    name: 'Turnover-weight draft',
    baselineVersion: 'opposing-stat-50-50-v1',
    candidate: { features: { offensiveEfficiency: { enabled: true, weight: 0.4, justification: 'Testing pre-cutoff efficiency signal' } } }
  });
  const evalRes = await recordExperimentEvaluation(exp.id, {
    sampleSize: valRows.length,
    isolatedFromProduction: true,
    promoted: false,
    baselineMetrics: { scoreMAE: report.meanAbsoluteScoreError }
  });
  assert.equal(evalRes.promoted, false);
  assert.equal(evalRes.status, 'evaluated-not-promoted');

  const storedExp = await getExperimentById(exp.id);
  assert.equal(storedExp.name, 'Turnover-weight draft');
  assert.equal(storedExp.status, 'evaluated-not-promoted');
  assert.equal(storedExp.sampleSize, 1);
  assert.equal((await listExperiments()).length, 1);
});
