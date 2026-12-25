import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assembleFinalReport,
  buildConvergenceAnalysis,
  clearIndependentIntelligenceCache,
  collectStatisticalEvidence,
  independentIntelligenceStatus,
  runIndependentMatchupIntelligence,
  analyzeRelationalMatchup
} from '../src/intelligence/independent-matchup.js';
import { compareTeamGames } from '../src/matchup.js';

const makeStats = ({
  poss = 70,
  twoM = 20, twoA = 40,
  threeM = 8, threeA = 24,
  ftM = 12, ftA = 16,
  orb = 10, drb = 25,
  to = 12, ast = 14, pot = 12,
  fouls = 16, steals = 7, blocks = 3,
  fastBreak = 10, paint = 32
} = {}) => ({
  possessions: poss,
  twoPointFieldGoals: { made: twoM, attempted: twoA },
  threePointFieldGoals: { made: threeM, attempted: threeA },
  freeThrows: { made: ftM, attempted: ftA },
  rebounds: { offensive: orb, defensive: drb, total: orb + drb },
  turnovers: { total: to },
  assists: ast,
  pointsOffTurnovers: pot,
  fouls,
  steals,
  blocks,
  fastBreakPoints: fastBreak,
  pointsInPaint: paint
});

function buildFixtureMatchup({
  pointsA = 78, oppPointsA = 68,
  pointsB = 72, oppPointsB = 74,
  orbA = 10, oppOrbA = 9,
  orbB = 10, oppOrbB = 9,
  toA = 12, oppToA = 12,
  toB = 12, oppToB = 12,
  threeMA = 8, threeAA = 24,
  threeMB = 8, threeAB = 24,
  omitLastGames = false,
  omitStatsOnA = false,
  reverseRecent = false,
  sosA = { record: '10-4', winPct: 71.4, sosRank: 45, sorRank: 30, powerRank: 25, ratingSystem: 'BPI' },
  sosB = { record: '10-4', winPct: 71.4, sosRank: 195, sorRank: 120, powerRank: 140, ratingSystem: 'BPI' },
  offRankOppA = 35, defRankOppA = 25,
  offRankOppB = 260, defRankOppB = 285
} = {}) {
  const gameCount = reverseRecent ? 10 : 5;
  const gamesA = Array.from({ length: gameCount }, (_, i) => {
    const isRecent = i >= gameCount - 3;
    const pts = reverseRecent && isRecent ? 60 : pointsA;
    const oppPts = reverseRecent && isRecent ? 82 : oppPointsA;
    return {
      gameId: `a${i}`,
      date: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      status: 'completed',
      opponent: `OppA-${i}`,
      opponentId: `10${i}`,
      opponentPowerRank: 40 + i * 10,
      opponentOffenseRank: offRankOppA,
      opponentDefenseRank: defRankOppA,
      opponentOffenseRating: 3.5,
      opponentDefenseRating: 4.0,
      points: pts,
      opponentPoints: oppPts,
      stats: omitStatsOnA ? { possessions: null, freeThrows: { made: 10, attempted: 14 } } : makeStats({ orb: orbA, to: toA, threeM: threeMA, threeA: threeAA }),
      againstStats: omitStatsOnA ? { possessions: null, freeThrows: { made: 10, attempted: 14 } } : makeStats({ orb: oppOrbA, to: oppToA, threeM: 7, threeA: 22 })
    };
  });

  const gamesB = Array.from({ length: gameCount }, (_, i) => {
    const isRecent = i >= gameCount - 3;
    const pts = reverseRecent && isRecent ? 86 : pointsB;
    const oppPts = reverseRecent && isRecent ? 64 : oppPointsB;
    return {
      gameId: `b${i}`,
      date: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
      status: 'completed',
      opponent: `OppB-${i}`,
      opponentId: `20${i}`,
      opponentPowerRank: 190 + i * 10,
      opponentOffenseRank: offRankOppB,
      opponentDefenseRank: defRankOppB,
      opponentOffenseRating: -3.2,
      opponentDefenseRating: -3.8,
      points: pts,
      opponentPoints: oppPts,
      stats: makeStats({ orb: orbB, to: toB, threeM: threeMB, threeA: threeAB }),
      againstStats: makeStats({ orb: oppOrbB, to: oppToB, threeM: 7, threeA: 22 })
    };
  });

  return compareTeamGames({
    sport: 'basketball',
    teamA: {
      teamId: '1',
      teamName: 'Alpha Lions',
      games: omitLastGames ? gamesA.slice(0, 2) : gamesA,
      sos: sosA,
      sosLeagueContext: { totalTeams: 365, offenseRatingMean: 0, defenseRatingMean: 0, ratingSystem: 'BPI', unitRatingLabel: 'ESPN BPI' }
    },
    teamB: {
      teamId: '2',
      teamName: 'Beta Hawks',
      games: omitLastGames ? gamesB.slice(0, 2) : gamesB,
      sos: sosB,
      sosLeagueContext: { totalTeams: 365, offenseRatingMean: 0, defenseRatingMean: 0, ratingSystem: 'BPI', unitRatingLabel: 'ESPN BPI' }
    },
    retrievedAt: '2026-11-20T00:00:00Z'
  });
}

test('Layer 1 collects real Relational Matrix stats across season/last5/last3, makes/attempts, OSOS/DSOS, and compact Monte Carlo', () => {
  const result = buildFixtureMatchup({ threeMA: 11, threeAA: 29, threeMB: 6, threeAB: 19 });
  const l1 = collectStatisticalEvidence(result, 'season');

  assert.equal(l1.layer, 'layer1_statistical_evidence');
  assert.ok(l1.windows.season);
  assert.ok(l1.windows.last5);
  assert.ok(l1.windows.last3);

  // Prefers exact makes/attempts over percentages
  const keys = l1.selectedStats.map(s => s.key);
  assert.ok(keys.includes('threePointMade'));
  assert.ok(keys.includes('threePointAttempted'));
  assert.ok(keys.includes('twoPointMade'));
  assert.ok(keys.includes('twoPointAttempted'));
  assert.ok(keys.includes('freeThrowsMade'));
  assert.ok(keys.includes('freeThrowsAttempted'));

  // OSOS and DSOS present
  assert.ok(l1.sosContext);
  assert.equal(l1.sosContext.A.sosRank, 45);
  assert.equal(l1.sosContext.B.sosRank, 195);
  assert.ok(l1.sosContext.A.osos && Number.isFinite(l1.sosContext.A.osos.score));
  assert.ok(l1.sosContext.A.dsos && Number.isFinite(l1.sosContext.A.dsos.score));

  // Monte Carlo summary present and excludes bulky jointOutcomes
  assert.equal(l1.monteCarloSummary.status, 'available');
  assert.ok(l1.monteCarloSummary.trials > 0);
  assert.equal(l1.monteCarloSummary.jointOutcomes, undefined);
});

test('Layer 2 detects bidirectional Kryptonite Statistics with reverseRelationship and limitations, plus turnover defense polarity', () => {
  const result = buildFixtureMatchup({
    pointsA: 74, oppPointsA: 70,
    pointsB: 74, oppPointsB: 70,
    // Alpha crushes ORB & forces lots of turnovers; Beta gives up tons of ORB and turns it over constantly
    orbA: 15, oppOrbA: 7, toA: 9, oppToA: 17,
    orbB: 7, oppOrbB: 16, toB: 17, oppToB: 9
  });

  const l1 = collectStatisticalEvidence(result, 'season');
  const l2 = analyzeRelationalMatchup(l1);

  assert.equal(l2.hasKryptonite, true);
  const orbKrypt = l2.kryptoniteStatistics.find(k => k.metricKey === 'offensiveRebounds' && k.attackerSide === 'A');
  const extraKrypt = l2.kryptoniteStatistics.find(k => k.metricKey === 'extraScoringOpportunities' && k.attackerSide === 'A');
  assert.ok(orbKrypt, 'Expected offensiveRebounds Kryptonite for Alpha');
  assert.ok(extraKrypt, 'Expected extraScoringOpportunities Kryptonite for Alpha');
  assert.match(orbKrypt.reverseRelationship, /Reverse check:/i);
  assert.match(orbKrypt.limitations, /NOT an automatic win guarantee/i);
  assert.ok(orbKrypt.supportingEvidence.length >= 3);

  // Verify defensive advantage polarity: Alpha forces more turnovers (17 vs 9), so Alpha leads turnovers defense.
  const toDefA = l2.defensiveAdvantages.A.find(d => d.key === 'turnovers');
  const toDefB = l2.defensiveAdvantages.B.find(d => d.key === 'turnovers');
  assert.ok(toDefA, 'Alpha forcing 17 turnovers vs Beta forcing 9 should be a defensive advantage for Alpha');
  assert.equal(toDefB, undefined);
});

test('Layer 2 identifies conflicting evidence (volume vs makes and season vs last3 reversal)', () => {
  const result = buildFixtureMatchup({
    pointsA: 84, oppPointsA: 65,
    pointsB: 68, oppPointsB: 78,
    threeMA: 7, threeAA: 30, // Alpha shoots more threes...
    threeMB: 11, threeAB: 22, // ...Beta makes more threes!
    reverseRecent: true // Last 3 flips strongly toward Beta
  });
  const l1 = collectStatisticalEvidence(result, 'season');
  const l2 = analyzeRelationalMatchup(l1);

  assert.equal(l2.hasConflicts, true);
  assert.ok(l2.conflictingEvidence.some(c => c.title.includes('3PT volume vs made threes')));
  assert.ok(l2.conflictingEvidence.some(c => c.type === 'window_reversal'));
});

test('Incomplete statistical data stays null and is recorded in missingFields without zero-filling', () => {
  const result = buildFixtureMatchup({ omitStatsOnA: true });
  const l1 = collectStatisticalEvidence(result, 'season');

  assert.equal(l1.dataComplete, false);
  assert.ok(l1.missingFields.length > 0);
  const orb = l1.selectedStats.find(s => s.key === 'offensiveRebounds');
  assert.equal(orb.offenseA, null);
  assert.equal(orb.defenseAllowedA, null);
  assert.notEqual(orb.offenseA, 0);
  assert.notEqual(orb.defenseAllowedA, 0);
});

test('Layer 3 Gemini investigation receives OSOS/DSOS, detects disagreement with matrix, keeps production untouched, and assembles all 11 report parts', async () => {
  clearIndependentIntelligenceCache();
  const result = buildFixtureMatchup({
    pointsA: 82, oppPointsA: 68,
    pointsB: 70, oppPointsB: 78
  });

  const origBaseline = structuredClone(result.windows.season.midpointBaseline);
  const origSos = structuredClone(result.strengthOfSchedule);
  const origMc = structuredClone(result.windows.season.monteCarlo);

  let sentPayload = null;
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    sentPayload = JSON.parse(body.messages[1].content);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            independentWinner: 'B',
            independentLeanReason: 'Challenging the baseline projection for test verification.',
            verifiedFacts: [{ text: 'Alpha leads points baseline.', evidenceIds: ['season.midpoint', 'fake.nonexistent.id'] }],
            interpretations: [{ text: 'Pace dynamics could compress the gap.', evidenceIds: ['season.metric.points'] }],
            hypothesesOrSpeculation: [{ text: 'If Beta wins the turnover battle sharply, it can flip the result.', evidenceIds: ['season.metric.turnovers'] }],
            hiddenAdvantages: ['Beta variance upside'],
            contradictionsAndTraps: ['High margin expectation ignores shooting volatility'],
            gameChangingConditions: ['Turnover swing of 6+', 'Free-throw discrepancy'],
            disagreementWithMatrix: 'Intentionally leans Beta despite Alpha holding the raw 50/50 edge.',
            finalAssessment: 'Independent test leans Beta while keeping mathematical outputs intact.'
          })
        }
      }]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const env = { GEMINI_API_KEY: 'AIzaTestFakeSecretKey1234567890' };
  const out = await runIndependentMatchupIntelligence(result, 'season', { env, fetchImpl: mockFetch });

  // Verify OSOS/DSOS and Monte Carlo were passed into Layer 3 prompt
  assert.ok(sentPayload.sosOsosDsos?.A?.osos);
  assert.ok(sentPayload.sosOsosDsos?.B?.dsos);
  assert.equal(sentPayload.monteCarloSummary?.status, 'available');

  // Verify strict separation & evidenceId filtering
  assert.equal(out.layer3.source, 'gemini_independent_ai');
  assert.equal(out.layer3.llmInvoked, true);
  assert.deepEqual(out.layer3.verifiedFacts[0].evidenceIds, ['season.midpoint']);
  assert.ok(out.layer3.interpretations.length === 1);
  assert.ok(out.layer3.hypothesesOrSpeculation.length === 1);

  // Verify Layer 4 flags disagreement & never overwrites math
  assert.equal(out.layer4.status, 'disagreement');
  assert.equal(out.layer4.statisticalCalculationsOverwritten, false);

  // Verify all 11 final report sections exist
  const r = out.layer5;
  for (const field of [
    'overallMatchup', 'offensiveAdvantages', 'defensiveAdvantages',
    'kryptoniteStatistics', 'keyRelationships', 'sosContext',
    'independentAiFindings', 'monteCarloComparison',
    'convergenceAndDisagreement', 'gameChangingConditions', 'finalAssessment'
  ]) {
    assert.ok(r[field] !== undefined, `Missing final report field: ${field}`);
  }

  // Verify integrity flags and byte-for-byte immutability
  assert.equal(out.integrity.relationalMatrixModified, false);
  assert.equal(out.integrity.monteCarloModified, false);
  assert.equal(out.integrity.sosModified, false);
  assert.equal(out.integrity.existingAiModified, false);
  assert.deepEqual(result.windows.season.midpointBaseline, origBaseline);
  assert.deepEqual(result.strengthOfSchedule, origSos);
  assert.deepEqual(result.windows.season.monteCarlo, origMc);
});

test('Prevents duplicate concurrent API calls, serves cache hits, and redacts secrets on provider failure', async () => {
  clearIndependentIntelligenceCache();
  const result = buildFixtureMatchup({ pointsA: 80, oppPointsA: 72, pointsB: 74, oppPointsB: 76 });
  const env = { GEMINI_API_KEY: 'AIzaSecretTokenDoNotLeak987654321' };

  let calls = 0;
  const slowFetch = async () => {
    calls++;
    await new Promise(r => setTimeout(r, 30));
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            independentWinner: 'A',
            independentLeanReason: 'Alpha holds broad category edges.',
            verifiedFacts: [],
            interpretations: [],
            hypothesesOrSpeculation: [],
            hiddenAdvantages: [],
            contradictionsAndTraps: [],
            gameChangingConditions: ['Foul trouble', 'Cold shooting'],
            disagreementWithMatrix: 'Agrees with baseline direction.',
            finalAssessment: 'Alpha favored across verified categories.'
          })
        }
      }]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  // Fire two identical requests concurrently -> only 1 external API call
  const [r1, r2] = await Promise.all([
    runIndependentMatchupIntelligence(result, 'season', { env, fetchImpl: slowFetch }),
    runIndependentMatchupIntelligence(result, 'season', { env, fetchImpl: slowFetch })
  ]);
  assert.equal(calls, 1);
  assert.ok(r1.deduplicated || r2.deduplicated);

  // Subsequent identical call hits cache -> still 1 API call
  const r3 = await runIndependentMatchupIntelligence(result, 'season', { env, fetchImpl: slowFetch });
  assert.equal(calls, 1);
  assert.equal(r3.cacheHit, true);

  // Secret redaction on error + status never leaks API key
  const failFetch = async () => new Response(JSON.stringify({
    error: { message: `Invalid key ${env.GEMINI_API_KEY}` }
  }), { status: 401, headers: { 'content-type': 'application/json' } });

  const failed = await runIndependentMatchupIntelligence(result, 'season', {
    env, fetchImpl: failFetch, force: true, question: 'force error check'
  });
  assert.equal(failed.layer3.source, 'local_structured_fallback');
  assert.equal(failed.layer3.llmInvoked, false);
  assert.ok(!JSON.stringify(failed).includes(env.GEMINI_API_KEY));
  assert.ok(!JSON.stringify(independentIntelligenceStatus(env)).includes(env.GEMINI_API_KEY));

  // Sanity check exported Layer 4 / Layer 5 helpers work directly
  const conv = buildConvergenceAnalysis(result, failed.layer1, failed.layer2, failed.layer3);
  const rep = assembleFinalReport(failed.layer1, failed.layer2, failed.layer3, conv);
  assert.ok(typeof rep.overallMatchup === 'string' && rep.overallMatchup.length > 0);
});

test('Independent Matchup Intelligence UI is mounted inside visible #pregame-analysis (not hidden inside #result)', async () => {
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/independent-intelligence.js', import.meta.url), 'utf8');

  const pregameStart = html.indexOf('id="pregame-analysis"');
  const resultStart = html.indexOf('id="result"');
  const imiStart = html.indexOf('id="independent-matchup-intelligence"');

  assert.ok(pregameStart !== -1 && resultStart !== -1 && imiStart !== -1);
  assert.ok(imiStart > pregameStart && imiStart < resultStart, 'IMI section must sit inside always-visible #pregame-analysis, not hidden #result');
  assert.match(html, /href="#independent-matchup-intelligence"/);
  assert.match(html, /<script src="\/independent-intelligence\.js" type="module"><\/script>/);

  for (const id of ['imi-provider-status', 'imi-output', 'imi-status', 'imi-run', 'result-window', 'imi-question', 'imi-use-ai', 'ai-code']) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `Missing required element #${id}`);
  }
  assert.match(js, /\/api\/independent-intelligence\/status/);
  assert.match(js, /\/api\/independent-intelligence\/analyze/);
});
