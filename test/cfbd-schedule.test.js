import test from 'node:test';
import assert from 'node:assert/strict';
import { getCollegeSchedule, normalizeScheduledGame } from '../src/providers/cfbd.js';
import { getGameDay } from '../src/gameday/service.js';

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

test.afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});

test('normalizes a verified schedule record without score or live fields', () => {
  const game = normalizeScheduledGame('basketball', {
    id: 42,
    startDate: '2027-01-12T19:00:00Z',
    homeTeamId: 10,
    homeTeam: 'Home University',
    awayTeamId: 20,
    awayTeam: 'Away University',
    venue: 'Main Arena'
  }, '2026-12-01T00:00:00Z');
  assert.equal(game.id, '42');
  assert.equal(game.status, 'upcoming');
  assert.equal(game.scheduleOnly, true);
  assert.equal(game.homeTeam.score, null);
  assert.equal(game.awayTeam.score, null);
  assert.equal(game.period, null);
  assert.equal(game.clock, null);
  assert.equal(game.venue, 'Main Arena');
});

test('filters schedule responses to the requested UTC date', async () => {
  process.env.CFBD_API_KEY = 'test-key';
  globalThis.fetch = async url => {
    assert.match(String(url), /startDateRange=2027-01-12/);
    return new Response(JSON.stringify([
      { id: 1, startDate: '2027-01-12T01:00:00Z', homeTeam: 'Home A', awayTeam: 'Away A' },
      { id: 2, startDate: '2027-01-13T01:00:00Z', homeTeam: 'Home B', awayTeam: 'Away B' }
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await getCollegeSchedule('basketball', '2027-01-12');
  assert.deepEqual(result.games.map(game => game.id), ['1']);
});

test('Game Day uses schedule-only NCAA fallback when live SportsDataIO is disabled', async () => {
  process.env.CFBD_API_KEY = 'test-key';
  delete process.env.SPORTSDATAIO_API_KEY;
  delete process.env.SPORTSDATAIO_LIVE_AUTHORIZED;
  delete process.env.SPORTSDATAIO_MODE;
  delete process.env.SPORTSDATAIO_LICENSE_SCOPE;
  globalThis.fetch = async () => new Response(JSON.stringify([
    { id: 99, startDate: '2027-01-12T19:00:00Z', homeTeam: 'Home University', awayTeam: 'Away University' }
  ]), { status: 200, headers: { 'content-type': 'application/json' } });
  const board = await getGameDay('basketball', '2027-01-12');
  assert.equal(board.liveAuthorized, false);
  assert.equal(board.scheduleAvailable, true);
  assert.equal(board.scheduleSource, 'CollegeBasketballData');
  assert.equal(board.groups.upcoming.length, 1);
  assert.equal(board.groups.live.length, 0);
  assert.equal(board.groups.final.length, 0);
  assert.equal(board.groups.upcoming[0].homeTeam.score, null);
  assert.equal(board.groups.upcoming[0].status, 'upcoming');
});

test('unsupported professional sports remain unavailable without live authorization', async () => {
  process.env.CFBD_API_KEY = 'test-key';
  delete process.env.SPORTSDATAIO_API_KEY;
  const board = await getGameDay('nba', '2027-01-12');
  assert.equal(board.liveAuthorized, false);
  assert.equal(board.scheduleAvailable, false);
  assert.equal(board.groups.upcoming.length, 0);
});
