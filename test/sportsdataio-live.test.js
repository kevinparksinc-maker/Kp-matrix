import test from 'node:test';
import assert from 'node:assert/strict';
import { liveFeedStatus, normalizeGame, getLiveScoreboard } from '../src/providers/sportsdataio.js';

test('live provider access is denied without explicit license authorization', () => {
  assert.equal(liveFeedStatus({ SPORTSDATAIO_API_KEY: 'set' }).liveReady, false);
  assert.equal(liveFeedStatus({ SPORTSDATAIO_API_KEY: 'set', SPORTSDATAIO_LIVE_AUTHORIZED: 'true', SPORTSDATAIO_LICENSE_SCOPE: 'personal', SPORTSDATAIO_MODE: 'trial' }).liveReady, false);
  assert.equal(liveFeedStatus({ SPORTSDATAIO_API_KEY: 'set', SPORTSDATAIO_LIVE_AUTHORIZED: 'true', SPORTSDATAIO_LICENSE_SCOPE: 'commercial', SPORTSDATAIO_MODE: 'licensed' }).liveReady, true);
});

test('live scoreboard never calls provider or returns simulated scores without authorization', async () => {
  await assert.rejects(getLiveScoreboard('basketball', '2026-11-25'), { status: 503 });
  assert.equal(liveFeedStatus({}).liveReady, false);
});

test('simultaneous licensed scoreboard refreshes share one server-side in-flight request', async () => {
  const names = ['SPORTSDATAIO_API_KEY', 'SPORTSDATAIO_MODE', 'SPORTSDATAIO_LIVE_AUTHORIZED', 'SPORTSDATAIO_LICENSE_SCOPE'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    process.env.SPORTSDATAIO_API_KEY = 'test-only-fixture-key';
    process.env.SPORTSDATAIO_MODE = 'licensed';
    process.env.SPORTSDATAIO_LIVE_AUTHORIZED = 'true';
    process.env.SPORTSDATAIO_LICENSE_SCOPE = 'personal';
    globalThis.fetch = async () => {
      calls += 1;
      await new Promise(resolve => setTimeout(resolve, 10));
      const fixture = [{ GameID: 998877, DateTimeUTC: '2099-11-25T18:00:00Z', Status: 'Scheduled', HomeTeam: 'Test Home', AwayTeam: 'Test Away' }];
      return new Response(JSON.stringify(fixture), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const [first, second] = await Promise.all([getLiveScoreboard('basketball', '2099-11-25'), getLiveScoreboard('basketball', '2099-11-25')]);
    assert.equal(calls, 1);
    assert.equal(first.games.length, 1);
    assert.equal(second.games.length, 1);
    assert.equal([first.cached, second.cached].filter(Boolean).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('normalizes a scheduled game with provider source, names and nullable scores', () => {
  const row = { GameID: 123, DateTimeUTC: '2026-11-26T01:00:00Z', Status: 'Scheduled', HomeTeam: 'Home U', AwayTeam: 'Away U', HomeTeamScore: null, AwayTeamScore: null, HomeTeamID: 1, AwayTeamID: 2 };
  const event = normalizeGame('basketball', row, '2026-11-25T20:00:00Z');
  assert.equal(event.id, '123');
  assert.equal(event.status, 'upcoming');
  assert.equal(event.homeTeam.name, 'Home U');
  assert.equal(event.homeTeam.score, null);
  assert.equal(event.awayTeam.score, null);
  assert.equal(event.retrievedAt, '2026-11-25T20:00:00Z');
});

test('normalizes live period, clock and score without inventing values', () => {
  const event = normalizeGame('nfl', { GameID: 55, Status: 'InProgress', Period: 2, TimeRemaining: '07:13', HomeTeam: 'H', AwayTeam: 'A', HomeTeamScore: 14, AwayTeamScore: 10 });
  assert.equal(event.status, 'live');
  assert.equal(event.period, 2);
  assert.equal(event.clockSeconds, 433);
  assert.equal(event.awayTeam.score, 10);
  assert.equal(event.homeTeam.logo, null);
});

test('normalizes halftime state and descriptive text without treating the game as final', () => {
  const event = normalizeGame('basketball', { GameID: 66, Status: 'Half Time', StatusDescription: 'Halftime', Period: 2, TimeRemaining: '0:00', HomeTeamScore: 31, AwayTeamScore: 29 });
  assert.equal(event.status, 'live');
  assert.equal(event.statusDetail, 'Halftime');
  assert.equal(event.period, 2);
});

test('unknown or postponed statuses are not misclassified as final/upcoming', () => {
  assert.equal(normalizeGame('nhl', { GameID: 1, Status: 'Postponed' }).status, 'unavailable');
  assert.equal(normalizeGame('nba', { GameID: 2, Status: '' }).status, 'unknown');
});

test('malformed provider IDs and dates are rejected', async () => {
  assert.throws(() => normalizeGame('basketball', { Status: 'Scheduled' }), /game ID/);
  await assert.rejects(getLiveScoreboard('basketball', '2026-02-30'), { status: 400 });
});
