import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import {
  basketballCheckpoint,
  elapsedRegulationMinutes,
  evaluateOverUnder,
  liveCheckpoint,
  liveIntelligence,
  scoringTrend
} from '../src/gameday/calculations.js';
import { closeGameDayStore, ensureGameDaySchema, saveSnapshot } from '../src/gameday/store.js';
import { monteCarloMatchup } from '../src/montecarlo.js';
import { buildEvidence, generateReasoning, verifyReportClaims } from '../src/reasoning.js';

const makeUnit = (p = 70, twoMade = 20, threeMade = 8, ftMade = 12) => ({
  possessions: p,
  twoPointFieldGoals: { made: twoMade, attempted: 40 },
  threePointFieldGoals: { made: threeMade, attempted: 24 },
  freeThrows: { made: ftMade, attempted: 18 },
  rebounds: { offensive: 10, defensive: 25 },
  turnovers: { total: 12 }
});

function makePairedGames(twoMade, oppTwoMade, count = 4, prefix = 'g') {
  return Array.from({ length: count }, (_, i) => ({
    gameId: `${prefix}-${i + 1}`,
    date: `2026-01-0${i + 1}T00:00:00Z`,
    status: 'completed',
    points: 76,
    opponentPoints: 72,
    stats: makeUnit(68 + (i % 3), twoMade + (i % 2), 8 + (i % 2), 12 + (i % 3)),
    againstStats: makeUnit(68 + (i % 3), oppTwoMade + (i % 2), 7 + (i % 2), 11 + (i % 3))
  }));
}

function makeEvidenceFixture() {
  const gamesA = makePairedGames(18, 20, 4, 'gtwn');
  const gamesB = makePairedGames(21, 18, 4, 'conn');
  const mc = monteCarloMatchup(gamesA, gamesB);
  assert.equal(mc.status, 'available');
  const result = {
    sport: 'basketball',
    season: '2025-26',
    asOf: '2026-02-01T00:00:00.000Z',
    provider: 'test',
    league: 'NCAA',
    teams: { A: { name: 'Georgetown Hoyas' }, B: { name: 'UConn Huskies' } },
    windows: {
      season: {
        sample: { A: 5, B: 5 },
        rankingSource: 'test',
        midpointBaseline: { A: 73.5, B: 75.5, total: 149.0, margin: -2.0 },
        categories: [],
        rows: [],
        monteCarlo: {
          ...mc,
          trials: 10000,
          counts: { A: 4350, B: 5600, tie: 50 },
          frequencies: { A: 43.5, B: 56.0, tie: 0.5 },
          margin: { mean: -3.0, median: -3, p10: -19, p90: 13, min: -42, max: 68, standardDeviation: 12.1 }
        }
      }
    }
  };
  return buildEvidence(result, 'season');
}

function makeReport(overrides = {}) {
  const base = {
    conclusion: {
      text: 'Georgetown Hoyas win in 43.5% of simulations while UConn Huskies win in 56.0% of simulations.',
      evidenceIds: ['season.monteCarlo']
    },
    matchupDynamics: {
      text: 'The 50/50 baseline projects 73.5 to 75.5 for a total of 149.0.',
      evidenceIds: ['season.midpoint']
    },
    conflictingEvidence: {
      text: 'Historical model variance creates wide individual outcomes ranging up to a 68-point extreme.',
      evidenceIds: ['season.monteCarlo']
    },
    reversalConditions: {
      text: 'Changes in turnover and three-point volume could swing the margin.',
      evidenceIds: ['season.monteCarlo']
    },
    limitations: {
      text: 'Player availability is unavailable in this sample.',
      evidenceIds: ['availability']
    }
  };
  return { ...base, ...overrides };
}

test('Fix #1: basketballCheckpoint and liveCheckpoint reject late checkpoint drift', () => {
  // 29.8 min elapsed (2nd half, 10:12 left) must snap to 30m, NOT 25m.
  const at29_8 = basketballCheckpoint({ sport: 'basketball', status: 'live', period: 2, clockSeconds: 612 });
  assert.equal(at29_8.key, 'reg-30-minutes');
  assert.equal(at29_8.targetElapsedMinutes, 30);

  // 27.5 min elapsed is >1.0m from both 25m and 30m -> must return null.
  const midGap = basketballCheckpoint({ sport: 'basketball', status: 'live', period: 2, clockSeconds: 750 });
  assert.equal(midGap, null);

  // 25.0m exact -> reg-25-minutes.
  const exact25 = basketballCheckpoint({ sport: 'basketball', status: 'live', period: 2, clockSeconds: 900 });
  assert.equal(exact25.key, 'reg-25-minutes');

  // Overtime / regulation-complete basketball must NEVER fall through to 2-minute buckets.
  const ot = liveCheckpoint({ sport: 'basketball', status: 'live', period: 3, clockSeconds: 180 });
  assert.equal(ot, null);

  // Final game returns end-regulation checkpoint.
  const fin = liveCheckpoint({ sport: 'basketball', status: 'final', period: 2, clockSeconds: 0 });
  assert.equal(fin.key, 'end-regulation');
});

test('Fix #1: store.saveSnapshot refuses mislabeled reg-25-minutes snapshot captured at 30.0m', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-snap-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const prevDbUrl = process.env.DATABASE_URL;
  const prevSqlite = process.env.SQLITE_DB_PATH;
  delete process.env.DATABASE_URL;
  process.env.SQLITE_DB_PATH = dbPath;
  await closeGameDayStore();
  try {
    await ensureGameDaySchema();
    const game = {
      id: '401999999',
      sport: 'basketball',
      provider: 'ESPN Public Scoreboard',
      retrievedAt: new Date().toISOString(),
      awayTeam: { score: 55 },
      homeTeam: { score: 60 }
    };
    const rejected = await saveSnapshot({
      game,
      checkpoint: { key: 'reg-25-minutes', targetElapsedMinutes: 25, observedElapsedMinutes: 30.0 }
    });
    assert.equal(rejected.saved, false);
    assert.equal(rejected.reason, 'checkpoint-drift-too-large');

    const accepted = await saveSnapshot({
      game: { ...game, awayTeam: { score: 48 }, homeTeam: { score: 51 } },
      checkpoint: { key: 'reg-25-minutes', targetElapsedMinutes: 25, observedElapsedMinutes: 25.4 }
    });
    assert.equal(accepted.saved, true);
  } finally {
    await closeGameDayStore();
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDbUrl;
    if (prevSqlite === undefined) delete process.env.SQLITE_DB_PATH; else process.env.SQLITE_DB_PATH = prevSqlite;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Fix #1: scoringTrend blocks acceleration from intervals under 2 game minutes', () => {
  const tooClose = scoringTrend([
    { elapsedMinutes: 10.0, combinedScore: 36 },
    { elapsedMinutes: 10.5, combinedScore: 39 },
    { elapsedMinutes: 11.1, combinedScore: 41 }
  ]);
  assert.equal(tooClose.rateChange, null);
  assert.equal(tooClose.direction, null);
  assert.match(tooClose.message, /2\.0/);

  const properlySpaced = scoringTrend([
    { elapsedMinutes: 10.0, combinedScore: 30 },
    { elapsedMinutes: 15.0, combinedScore: 45 },
    { elapsedMinutes: 15.4, combinedScore: 48 }, // latest picks 15.4 (4.6m gap >= 2.0), prior skips 15.0 to 10.0 (5.4m gap >= 2.0)
    { elapsedMinutes: 20.0, combinedScore: 65 }
  ]);
  const expectedLatest = (65 - 48) / (20.0 - 15.4);
  const expectedPrior = (48 - 30) / (15.4 - 10.0);
  assert.equal(properlySpaced.direction, 'accelerating');
  assert.ok(Math.abs(properlySpaced.rateChange - (expectedLatest - expectedPrior)) < 1e-9);
  assert.ok(Math.abs(properlySpaced.latestIntervalMinutes - 4.6) < 1e-9);
  assert.ok(Math.abs(properlySpaced.priorIntervalMinutes - 5.4) < 1e-9);
});

test('Audit: elapsedRegulationMinutes handles Halftime across all 2-half and 4-quarter leagues', () => {
  assert.equal(elapsedRegulationMinutes({ sport: 'basketball', status: 'live', statusText: 'Halftime' }), 20);
  assert.equal(elapsedRegulationMinutes({ sport: 'nba', status: 'live', statusText: 'Halftime' }), 24);
  assert.equal(elapsedRegulationMinutes({ sport: 'wcb', status: 'live', statusText: 'Halftime' }), 20);
  assert.equal(elapsedRegulationMinutes({ sport: 'euroleague', status: 'live', statusText: 'Halftime' }), 20);
  assert.equal(elapsedRegulationMinutes({ sport: 'kbl', status: 'live', statusText: 'Halftime' }), 20);
  assert.equal(elapsedRegulationMinutes({ sport: 'bleague', status: 'live', statusText: 'Halftime' }), 20);
  assert.equal(elapsedRegulationMinutes({ sport: 'nfl', status: 'live', statusText: 'Halftime' }), 30);
});

test('Fix #2: RawNumbersLineStore unifies canonical keys across tabs and labels Custom vs Sportsbook', () => {
  const code = fs.readFileSync(new URL('../public/ou-line-store.js', import.meta.url), 'utf8');
  const storage = new Map();
  storage.set('rn_ou_custom_lines_v1', JSON.stringify({ 'COLLEGE-401234567': 152.5 }));
  const events = [];
  const context = {
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v))
    },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    window: null
  };
  context.window = { dispatchEvent: evt => events.push(evt) };
  vm.runInNewContext(code, context);
  const store = context.window.RawNumbersLineStore;

  // Auto-migrated legacy Hub key matches Game Day raw ID + sport hint.
  assert.equal(store.canonicalKey('COLLEGE-401234567'), 'cbb:401234567');
  assert.equal(store.canonicalKey('401234567', 'basketball'), 'cbb:401234567');

  const resolvedCustom = store.resolveLine({ id: '401234567', sport: 'basketball', odds: { overUnder: 149.5, provider: 'DraftKings' } });
  assert.equal(resolvedCustom.line, 152.5);
  assert.equal(resolvedCustom.source, 'Custom');

  // Clearing falls back cleanly to Sportsbook.
  store.setCustomLine({ id: 'COLLEGE-401234567', sport: 'basketball' }, null);
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.key, 'cbb:401234567');
  const resolvedBook = store.resolveLine({ id: '401234567', sport: 'basketball', odds: { overUnder: 149.5, provider: 'DraftKings' } });
  assert.equal(resolvedBook.line, 149.5);
  assert.equal(resolvedBook.source, 'Sportsbook');
  assert.equal(resolvedBook.provider, 'DraftKings');
});

test('Fix #3: Exact unrounded clock keeps Over/Under Hub and Live Intelligence projections identical', () => {
  // 2nd half, 11:32 remaining -> exact elapsed = 20 + (20 - 692/60) = 28.4666666667 min
  // Rounded to 28.5m changes 90 / 28.4667 * 40 = 126.4637 vs 90 / 28.5 * 40 = 126.3158!
  const game = {
    sport: 'basketball',
    status: 'live',
    period: 2,
    clockSeconds: 692,
    awayTeam: { score: 44 },
    homeTeam: { score: 46 }
  };
  const intel = liveIntelligence({ game, sportsbookLine: 130.5 });
  const ou = evaluateOverUnder({
    awayScore: 44,
    homeScore: 46,
    elapsedMinutes: intel.elapsedRegulationMinutes,
    regulationMinutes: 40,
    line: 130.5,
    status: 'live'
  });

  // Exact projection matches to full float precision across both calculators.
  assert.equal(intel.projectedFinal.total, ou.paceProjection);
  assert.equal(intel.actualScoringPace, ou.currentPPM);
  assert.equal(intel.requiredRemainingPaceForLine, ou.requiredRemainingPPM);
  assert.equal(intel.projectionDiffFromLine, ou.diffFromLine);

  // Confirm rounding elapsed to 1 decimal would have produced the wrong 126.3 value instead of 126.5.
  const wrongRounded = evaluateOverUnder({
    awayScore: 44,
    homeScore: 46,
    elapsedMinutes: Number(intel.elapsedRegulationMinutes.toFixed(1)),
    regulationMinutes: 40,
    line: 130.5,
    status: 'live'
  });
  assert.notEqual(intel.projectedFinal.total.toFixed(1), wrongRounded.paceProjection.toFixed(1));
});

test('Fix #5: verifyReportClaims blocks Georgetown-style margin/win-rate conflation and swapped teams', async () => {
  const evidence = makeEvidenceFixture();

  // Exact user-reported error: conflating 43.5% win rate with margins up to 68.
  const badMarginReport = makeReport({
    conclusion: {
      text: 'Margins up to 68 occur in 43.5% of simulations.',
      evidenceIds: ['season.monteCarlo']
    }
  });
  const check1 = verifyReportClaims(badMarginReport, evidence);
  assert.equal(check1.ok, false);
  assert.equal(check1.status, 'failed');
  assert.ok(check1.errors.some(e => e.code === 'margin_winrate_conflation'));

  // Swapped win rate attribution.
  const badTeamReport = makeReport({
    conclusion: {
      text: 'Georgetown Hoyas win 56.0% of simulations.',
      evidenceIds: ['season.monteCarlo']
    }
  });
  const check2 = verifyReportClaims(badTeamReport, evidence);
  assert.equal(check2.ok, false);
  assert.ok(check2.errors.some(e => e.code === 'swapped_winrate'));

  // Clean accurate report passes with ok: true.
  const goodReport = makeReport();
  const check3 = verifyReportClaims(goodReport, evidence);
  assert.equal(check3.ok, true);
  assert.equal(check3.status, 'verified');

  // generateReasoning retries once on claim error and succeeds if fixed.
  const mcResult = {
    sport: 'basketball',
    season: '2025-26',
    asOf: '2026-02-01T00:00:00.000Z',
    provider: 'test',
    league: 'NCAA',
    teams: { A: { name: 'Georgetown Hoyas' }, B: { name: 'UConn Huskies' } },
    windows: {
      season: {
        sample: { A: 5, B: 5 },
        rankingSource: 'test',
        midpointBaseline: { A: 73.5, B: 75.5, total: 149.0, margin: -2.0 },
        categories: [],
        rows: [],
        monteCarlo: evidence.items['season.monteCarlo']
      }
    }
  };
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    const payload = calls === 1 ? badMarginReport : goodReport;
    return {
      ok: true,
      json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }] })
    };
  };
  const out = await generateReasoning(mcResult, 'season', {
    env: { GEMINI_API_KEY: 'test-key-123456', GEMINI_MODEL: 'gemini-3-flash-preview', AI_ENABLE_FALLBACK: 'false' },
    fetchImpl: mockFetch
  });
  assert.equal(calls, 2);
  assert.equal(out.verification.ok, true);
});

test('Fix #6: monteCarloMatchup runs ONE unified pass so segment means sum to game means (rounding only)', () => {
  const gamesA = makePairedGames(18, 20, 4, 'teamA');
  const gamesB = makePairedGames(21, 18, 4, 'teamB');
  const run1 = monteCarloMatchup(gamesA, gamesB);
  const run2 = monteCarloMatchup(gamesA, gamesB);

  assert.equal(run1.status, 'available');
  assert.equal(run1.transparency.audit.singleRunUnified, true);

  const sumSegA = run1.transparency.segments.reduce((acc, s) => acc + s.A.points.mean, 0);
  const sumSegB = run1.transparency.segments.reduce((acc, s) => acc + s.B.points.mean, 0);

  // Every segment in run1.segments matches transparency.segments to exact equality (same single run).
  for (let i = 0; i < run1.segments.length; i++) {
    assert.equal(run1.segments[i].A, run1.transparency.segments[i].A.points.mean);
    assert.equal(run1.segments[i].B, run1.transparency.segments[i].B.points.mean);
  }
  // Each of 10 segments is rounded to 2 decimals by round() (max accumulated rounding = 10 * 0.005 = 0.05).
  assert.ok(Math.abs(sumSegA - run1.scoreA.mean) <= 0.055, `Segment A sum ${sumSegA} !== scoreA.mean ${run1.scoreA.mean}`);
  assert.ok(Math.abs(sumSegB - run1.scoreB.mean) <= 0.055, `Segment B sum ${sumSegB} !== scoreB.mean ${run1.scoreB.mean}`);
  assert.ok(Math.abs((run1.scoreA.mean + run1.scoreB.mean) - run1.total.mean) <= 0.025);
  assert.ok(Math.abs((run1.scoreA.mean - run1.scoreB.mean) - run1.margin.mean) <= 0.025);
  assert.ok(Math.abs((run1.frequencies.A + run1.frequencies.B + run1.frequencies.tie) - 100) <= 0.03);

  // Determinism check.
  assert.equal(run1.scoreA.mean, run2.scoreA.mean);
  assert.equal(run1.scoreB.mean, run2.scoreB.mean);
  assert.equal(run1.seed, run2.seed);
});
