import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REPORT_SECTIONS,
  assessMatchupComplexity,
  compareWithRawNumbers,
  discoverAndTestHypotheses,
  investigateQuestions,
  runStrategicSimulation,
  runTier1Intelligence
} from '../src/intelligence/analyst.js';
import {
  buildTierRoutes,
  intelligenceRouterStatus,
  registerProviderAdapter,
  resetRouterState,
  runStrategicAnalysis
} from '../src/intelligence/router.js';
import { compareTeamGames } from '../src/matchup.js';

const makeStats = ({ poss = 70, twoM = 20, twoA = 40, threeM = 8, threeA = 24, ftM = 12, ftA = 16, orb = 10, drb = 25, to = 12, ast = 14, pot = 12 } = {}) => ({
  possessions: poss,
  twoPointFieldGoals: { made: twoM, attempted: twoA },
  threePointFieldGoals: { made: threeM, attempted: threeA },
  freeThrows: { made: ftM, attempted: ftA },
  rebounds: { offensive: orb, defensive: drb, total: orb + drb },
  turnovers: { total: to },
  assists: ast,
  pointsOffTurnovers: pot
});

function buildFixtureMatchup({
  pointsA = 76, oppPointsA = 70,
  pointsB = 76, oppPointsB = 70,
  orbA = 10, toA = 12, oppToA = 12,
  orbB = 10, toB = 12, oppToB = 12,
  threeMA = 8, threeMB = 8,
  sosA = null, sosB = null,
  offRankOppA = 150, defRankOppA = 150,
  offRankOppB = 150, defRankOppB = 150
} = {}) {
  const gamesA = [0, 1, 2, 3].map(i => ({
    gameId: `a${i}`, date: `2026-11-0${i + 1}T00:00:00Z`, status: 'completed',
    opponent: `OppA-${i}`, opponentId: `10${i}`,
    opponentPowerRank: 50 + i * 10, opponentOffenseRank: offRankOppA, opponentDefenseRank: defRankOppA,
    opponentOffenseRating: 2, opponentDefenseRating: 2,
    points: pointsA, opponentPoints: oppPointsA,
    stats: makeStats({ orb: orbA, to: toA, threeM: threeMA }),
    againstStats: makeStats({ orb: 9, to: oppToA, threeM: 7 })
  }));
  const gamesB = [0, 1, 2, 3].map(i => ({
    gameId: `b${i}`, date: `2026-11-0${i + 1}T00:00:00Z`, status: 'completed',
    opponent: `OppB-${i}`, opponentId: `20${i}`,
    opponentPowerRank: 180 + i * 10, opponentOffenseRank: offRankOppB, opponentDefenseRank: defRankOppB,
    opponentOffenseRating: -3, opponentDefenseRating: -3,
    points: pointsB, opponentPoints: oppPointsB,
    stats: makeStats({ orb: orbB, to: toB, threeM: threeMB }),
    againstStats: makeStats({ orb: 9, to: oppToB, threeM: 7 })
  }));

  return compareTeamGames({
    sport: 'basketball',
    teamA: { teamId: '1', teamName: 'Alpha Lions', games: gamesA, sos: sosA, sosLeagueContext: { totalTeams: 365, offenseRatingMean: 0, defenseRatingMean: 0, ratingSystem: 'BPI', unitRatingLabel: 'ESPN BPI' } },
    teamB: { teamId: '2', teamName: 'Beta Hawks', games: gamesB, sos: sosB, sosLeagueContext: { totalTeams: 365, offenseRatingMean: 0, defenseRatingMean: 0, ratingSystem: 'BPI', unitRatingLabel: 'ESPN BPI' } },
    retrievedAt: '2026-11-20T00:00:00Z'
  });
}

test('autonomous questioning investigates core chess questions and discovers 3PT dependency anomalies', () => {
  const result = buildFixtureMatchup({
    threeMA: 13, // Heavy perimeter scoring share (>36%)
    sosA: { record: '10-4', winPct: 71.4, sosRank: 45, sorRank: 30, powerRank: 25, ratingSystem: 'BPI' },
    sosB: { record: '10-4', winPct: 71.4, sosRank: 195, sorRank: 120, powerRank: 140, ratingSystem: 'BPI' }
  });
  const qs = investigateQuestions(result, 'season');
  assert.ok(qs.length >= 6);
  assert.ok(qs.some(q => q.id === 'q_attack_weakness'));
  assert.ok(qs.some(q => q.id === 'q_sos_meaning' && q.priority === 'high'));
  assert.ok(qs.some(q => q.id === 'q_discovered_3pt_dependency'));
  assert.ok(qs.some(q => q.id === 'q_failure_conditions'));
});

test('hypothesis discovery tests extra possessions, OSOS distortion, and marks verdicts without claiming causation', () => {
  const result = buildFixtureMatchup({
    pointsA: 72, oppPointsA: 72,
    pointsB: 75, oppPointsB: 72,
    orbA: 15, oppToA: 16, orbB: 7, oppToB: 9, // Huge extra-chance edge for underdog Alpha!
    defRankOppA: 20, offRankOppA: 40,
    defRankOppB: 300, offRankOppB: 280,
    sosA: { record: '10-4', winPct: 71.4, sosRank: 50, sorRank: 28, powerRank: 22, ratingSystem: 'BPI' },
    sosB: { record: '10-4', winPct: 71.4, sosRank: 220, sorRank: 130, powerRank: 145, ratingSystem: 'BPI' }
  });
  const hyps = discoverAndTestHypotheses(result, 'season');
  const hExtra = hyps.find(h => h.id === 'h_extra_possessions');
  assert.ok(hExtra);
  assert.equal(hExtra.verdict, 'supported');
  assert.match(hExtra.matrixComparison, /underdog leverage/i);
  assert.match(hExtra.causationNote, /correlation|variance/i);
});

test('independent chess simulation detects analytical tension when underdog flips the 50/50 matrix and leaves production untouched', () => {
  const result = buildFixtureMatchup({
    // Raw 50/50 baseline slightly favors Beta (73.5 vs 72.0 → margin -1.5 for Alpha)
    pointsA: 72, oppPointsA: 72,
    pointsB: 75, oppPointsB: 72,
    // Underdog Alpha crushes ORB + opp TO AND faced much tougher OSOS defenses!
    orbA: 16, toA: 9, oppToA: 17,
    orbB: 6, toB: 16, oppToB: 9,
    defRankOppA: 15, offRankOppA: 20,
    defRankOppB: 310, offRankOppB: 300,
    sosA: { record: '10-4', winPct: 71.4, sosRank: 40, sorRank: 25, powerRank: 18, ratingSystem: 'BPI' },
    sosB: { record: '10-4', winPct: 71.4, sosRank: 240, sorRank: 140, powerRank: 150, ratingSystem: 'BPI' }
  });

  // Snapshot original production values before running strategic intelligence.
  const origBaseline = structuredClone(result.windows.season.midpointBaseline);
  const origSos = structuredClone(result.strengthOfSchedule);

  const sim = runStrategicSimulation(result, 'season');
  assert.equal(sim.status, 'available');
  assert.equal(sim.scenarios.length, 7);
  assert.ok(sim.overUnderImplications.fastTotal > sim.overUnderImplications.slowTotal);

  const dis = compareWithRawNumbers(result, 'season', sim);
  assert.equal(dis.status, 'analytical_tension');
  assert.equal(dis.winnerDisagreesWithMatrix, true);
  assert.equal(dis.models.relationalMatrix50_50.winner, 'B');
  assert.equal(dis.models.independentStrategicAI.winner, 'A');
  assert.equal(dis.productionModified, false);

  // Confirm complexity scorer automatically recommends Tier 3 deep reasoning on tension!
  const complexity = assessMatchupComplexity(result, 'season', { strategicSim: sim, disagreement: dis, hypotheses: [] });
  assert.equal(complexity.recommendedTier, 'tier3_deep');
  assert.equal(complexity.warrantsDeepReasoning, true);

  // Original Relational Matrix and SOS/OSOS/DSOS are byte-for-byte unchanged!
  assert.deepEqual(result.windows.season.midpointBaseline, origBaseline);
  assert.deepEqual(result.strengthOfSchedule, origSos);
});

test('multi-API router handles caching, deduplication, budget cap, provider fallback, and honest depthReduced reporting', async () => {
  resetRouterState();
  const result = buildFixtureMatchup({ pointsA: 82, oppPointsA: 68, pointsB: 70, oppPointsB: 78 });

  // 1. Local Tier 1 works with zero API keys and zero spend.
  const localRes = await runStrategicAnalysis(result, 'season', { depth: 'local', env: {} });
  assert.equal(localRes.executedTier, 'tier1_prep');
  assert.equal(localRes.usage.estimatedUsd, 0);
  for (const sec of REPORT_SECTIONS) assert.ok(localRes.report[sec]?.text?.length > 10);

  // 2. When no external provider key is configured for auto/deep, returns honest depthReduced notice.
  const noKeyRes = await runStrategicAnalysis(result, 'season', { depth: 'deep', env: {} });
  assert.equal(noKeyRes.depthReduced, true);
  assert.match(noKeyRes.depthNotice, /No external AI provider configured/i);

  // 3. Mock Gemini returning HTTP 429 → OpenAI fallback succeeds cleanly!
  const validJson = Object.fromEntries(REPORT_SECTIONS.map(k => [k, {
    text: `Traceable analysis for ${k}: Alpha Lions lead Beta Hawks on verified computed statistics.`,
    evidenceIds: ['season.midpoint', 'season.coverage'],
    evidenceType: 'final_analytical_conclusion'
  }]));

  let geminiCalls = 0;
  let openaiCalls = 0;
  const mockFetch = async url => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      geminiCalls++;
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded SECRET_KEY_123456' } }), { status: 429, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('api.openai.com')) {
      openaiCalls++;
      return new Response(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(validJson) } }],
        usage: { prompt_tokens: 600, completion_tokens: 400 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const env = { GEMINI_API_KEY: 'SECRET_KEY_123456', OPENAI_API_KEY: 'sk-test-openai-key-999999', AI_DAILY_LIMIT: '10', AI_DAILY_BUDGET_USD: '1.00' };
  const routed = await runStrategicAnalysis(result, 'season', { depth: 'deep', env, fetchImpl: mockFetch, force: true });
  assert.equal(routed.synthesisSource, 'llm_tier4_synthesis');
  assert.equal(routed.provider, 'OpenAI');
  assert.equal(routed.depthReduced, true);
  assert.ok(geminiCalls >= 1 && openaiCalls === 1);
  // Secret MUST be redacted in fallbackTrail!
  assert.ok(!JSON.stringify(routed.fallbackTrail).includes('SECRET_KEY_123456'));
  assert.ok(routed.usage.estimatedUsd > 0);

  // 4. Subsequent identical call hits cache with zero extra API calls.
  const cached = await runStrategicAnalysis(result, 'season', { depth: 'deep', env, fetchImpl: mockFetch });
  assert.equal(cached.cacheHit, true);
  assert.equal(openaiCalls, 1);

  // 5. Budget cap blocks additional external spend and falls back transparently to local Tier 1.
  const capped = await runStrategicAnalysis(result, 'season', {
    depth: 'standard',
    question: 'Check budget guard',
    env: { ...env, AI_DAILY_BUDGET_USD: '0.0001' },
    fetchImpl: mockFetch,
    force: true
  });
  assert.equal(capped.executedTier, 'tier1_prep');
  assert.equal(capped.depthReduced, true);
  assert.match(capped.depthNotice, /budget/i);

  // 6. Router status exposes routes without leaking API keys.
  const st = intelligenceRouterStatus(env);
  assert.ok(buildTierRoutes('tier3_deep', env).length >= 2);
  assert.ok(!JSON.stringify(st).includes('SECRET_KEY_123456'));
  assert.ok(!JSON.stringify(st).includes('sk-test-openai-key-999999'));

  // 7. Custom provider adapter can be registered cleanly without changing router internals.
  registerProviderAdapter('custom_test', { name: 'Custom Test', isConfigured: () => false, invoke: async () => ({}) });
  const tier1Check = runTier1Intelligence(result, 'season');
  assert.ok(tier1Check.strategicSim.scenarios.length === 7);
});
