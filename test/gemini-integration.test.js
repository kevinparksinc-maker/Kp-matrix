import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTeamGames } from '../src/matchup.js';
import {
  clearModelCooldowns,
  FALLBACK_GEMINI_MODELS,
  generateReasoning,
  isAccessCodeRequired,
  reasoningStatus,
  verifyReasoningConnection
} from '../src/reasoning.js';

const unit = (p = 70, m = 20) => ({
  possessions: p,
  twoPointFieldGoals: { made: m, attempted: 40 },
  threePointFieldGoals: { made: 8, attempted: 24 },
  freeThrows: { made: 12, attempted: 16 },
  rebounds: { offensive: 10, defensive: 25 },
  turnovers: { total: 12 }
});

const games = (prefix, m = 20) =>
  [0, 1, 2, 3].map((i) => ({
    gameId: `${prefix}${i}`,
    date: `2026-11-0${i + 1}T00:00:00Z`,
    status: 'completed',
    qualifiesTop200: true,
    opponentRank: 80 + i,
    points: 76,
    opponentPoints: 72,
    stats: unit(70 + i, m),
    againstStats: unit(70 + i, 18)
  }));

const matchup = () =>
  compareTeamGames({
    sport: 'basketball',
    teamA: { teamId: '1', teamName: 'Alpha', games: games('a') },
    teamB: { teamId: '2', teamName: 'Beta', games: games('b') },
    retrievedAt: '2026-11-20T00:00:00Z'
  });

const keys = ['conclusion', 'matchupDynamics', 'conflictingEvidence', 'reversalConditions', 'limitations'];
const validReport = () =>
  Object.fromEntries(
    keys.map((key) => [key, { text: 'Verified Relational Matrix explanation.', evidenceIds: ['season.coverage', 'season.midpoint'] }])
  );

test('access policy enables Gemini when GEMINI_API_KEY is set without AI_ACCESS_TOKEN and locks down when configured', () => {
  const open = reasoningStatus({ GEMINI_API_KEY: 'AIzaSyFakeTestKey1234567890abcdef' });
  assert.equal(open.configured, true);
  assert.equal(open.accessCodeRequired, false);
  assert.equal(open.ready, true);
  assert.equal(JSON.stringify(open).includes('AIzaSyFake'), false);

  const locked = reasoningStatus({
    GEMINI_API_KEY: 'AIzaSyFakeTestKey1234567890abcdef',
    AI_ACCESS_TOKEN: 'private-passcode'
  });
  assert.equal(locked.accessCodeRequired, true);
  assert.equal(locked.accessCodeConfigured, true);
  assert.equal(locked.ready, true);

  const denied = reasoningStatus({
    GEMINI_API_KEY: 'AIzaSyFakeTestKey1234567890abcdef',
    AI_ALLOW_PUBLIC: 'false'
  });
  assert.equal(isAccessCodeRequired({ AI_ALLOW_PUBLIC: 'false' }), true);
  assert.equal(denied.accessCodeRequired, true);
  assert.equal(denied.accessCodeConfigured, false);
  assert.equal(denied.ready, false);
});

test('verifyReasoningConnection checks live connectivity, falls back on 404/503, and sanitizes errors', async () => {
  clearModelCooldowns();
  const secret = 'AIzaSySecretLeakCheck1234567890XYZ';
  const env = { GEMINI_API_KEY: secret };

  const ok = await verifyReasoningConnection({
    env,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) })
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.reachable, true);
  assert.equal(ok.fallbackUsed, false);
  assert.equal(JSON.stringify(ok).includes(secret), false);

  clearModelCooldowns();
  const tried = [];
  const fallback = await verifyReasoningConnection({
    env,
    fetchImpl: async (_url, opts) => {
      const m = JSON.parse(opts.body).model;
      tried.push(m);
      if (tried.length === 1) return { ok: false, status: 503, json: async () => ({ error: { message: 'High demand' } }) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }) };
    }
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.fallbackUsed, true);
  assert.equal(fallback.model, FALLBACK_GEMINI_MODELS[0]);

  clearModelCooldowns();
  const badKey = await verifyReasoningConnection({
    env,
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: `Invalid key ${secret}` } })
    })
  });
  assert.equal(badKey.ok, false);
  assert.equal(badKey.reachable, false);
  assert.match(badKey.error, /403/);
  assert.equal(badKey.error.includes(secret), false);

  clearModelCooldowns();
  const notFound = await verifyReasoningConnection({
    env,
    fetchImpl: async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: { message: 'Model not found' } })
    })
  });
  assert.equal(notFound.ok, false);
  assert.match(notFound.error, /404/);
  clearModelCooldowns();
});

test('generateReasoning falls back on 503 overload, preserves Relational Matrix, and rejects fabricated evidenceIds', async () => {
  clearModelCooldowns();
  const result = matchup();
  const beforeBaseline = structuredClone(result.windows.season.midpointBaseline);
  const modelsCalled = [];
  const secret = 'AIzaSyAnotherFakeSecret9876543210';

  const report = await generateReasoning(result, 'season', {
    env: { GEMINI_API_KEY: secret },
    question: 'What explains the 50/50 baseline?',
    fetchImpl: async (_url, opts) => {
      const model = JSON.parse(opts.body).model;
      modelsCalled.push(model);
      if (modelsCalled.length === 1) {
        return { ok: false, status: 503, json: async () => ({ error: { message: 'temporarily unavailable' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: '```json\n' + JSON.stringify(validReport()) + '\n```' } }]
        })
      };
    }
  });

  assert.equal(modelsCalled.length, 2);
  assert.equal(report.fallbackUsed, true);
  assert.equal(report.model, FALLBACK_GEMINI_MODELS[0]);
  assert.equal(report.status, 'available');
  assert.deepEqual(result.windows.season.midpointBaseline, beforeBaseline);
  assert.equal(JSON.stringify(report).includes(secret), false);
  assert.ok(Object.keys(report.report).length === 5);

  clearModelCooldowns();
  const badEvidence = validReport();
  badEvidence.conclusion.evidenceIds = ['made_up_stat'];
  await assert.rejects(
    generateReasoning(result, 'season', {
      env: { GEMINI_API_KEY: secret, AI_ENABLE_FALLBACK: 'false' },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(badEvidence) } }] })
      })
    }),
    /validation/
  );
  clearModelCooldowns();
});
